/**
 * playqst_bot — игровой Telegram-бот (Node.js 22+, node:sqlite, zero npm dependencies).
 * Читает каталог игр из games/catalog.json, хранит сохранения игроков в data/sessions.sqlite
 * и запускает квесты через headless WASM-ядро из deploy/wasm/.
 */

import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import {
  createCatalogCache,
  createUploadManager,
  formatBytes,
  isArchiveExt,
  loadBotConfig,
  sha256Hex,
  toVirtualQuestName,
} from "./bot_uploads.mjs";
import {
  buildQszZip,
  convertArchiveToQuestBytes,
  extractQuestLinksFromHtml,
  fetchSafeUrl,
  needsArchiveConversion,
} from "./bot_import.mjs";
import { createAuditManager, resolveAdminIds } from "./bot_audit.mjs";

const ROOT_DIR = process.env.BOT_ROOT_DIR || "/srv/bots/playqst_bot";
const GAMES_DIR = process.env.GAMES_DIR || path.join(ROOT_DIR, "games");
const DATA_DIR = process.env.DATA_DIR || path.join(ROOT_DIR, "data");
const UPLOADS_DIR = process.env.UPLOADS_DIR || path.join(DATA_DIR, "uploads");
const CATALOG_CACHE_DIR = process.env.CATALOG_CACHE_DIR || path.join(DATA_DIR, "catalog_cache");
const AUDIT_DIR = process.env.AUDIT_DIR || path.join(DATA_DIR, "audit");
const CONFIG_PATH = process.env.BOT_CONFIG_PATH || path.join(ROOT_DIR, "config.json");
const WASM_DIR = process.env.DEPLOY_WASM_DIR || path.join(ROOT_DIR, "deploy", "wasm");
const DB_PATH = path.join(DATA_DIR, "sessions.sqlite");

fs.mkdirSync(DATA_DIR, { recursive: true });

function getBotConfig() {
  return loadBotConfig(CONFIG_PATH);
}

/* ===================== SQLite хранилище сессий ===================== */

const db = new DatabaseSync(DB_PATH);
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA synchronous = NORMAL;
  CREATE TABLE IF NOT EXISTS user_active (
    chat_id INTEGER PRIMARY KEY,
    quest_id TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS user_saves (
    chat_id INTEGER NOT NULL,
    quest_id TEXT NOT NULL,
    state_blob BLOB,
    gss_blob BLOB,
    screen_json TEXT,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (chat_id, quest_id)
  );
  CREATE TABLE IF NOT EXISTS user_slots (
    chat_id INTEGER NOT NULL,
    quest_id TEXT NOT NULL,
    slot INTEGER NOT NULL,
    slot_blob BLOB NOT NULL,
    PRIMARY KEY (chat_id, quest_id, slot)
  );
  CREATE TABLE IF NOT EXISTS user_settings (
    chat_id INTEGER PRIMARY KEY,
    prefs_json TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  );
`);

const stGetActive = db.prepare("SELECT quest_id FROM user_active WHERE chat_id = ?");
const stSetActive = db.prepare(
  "INSERT INTO user_active (chat_id, quest_id, updated_at) VALUES (?, ?, ?) " +
  "ON CONFLICT(chat_id) DO UPDATE SET quest_id = excluded.quest_id, updated_at = excluded.updated_at"
);
try {
  db.exec("ALTER TABLE user_saves ADD COLUMN turn INTEGER NOT NULL DEFAULT 0");
} catch {
  /* column already exists */
}
try {
  db.exec("ALTER TABLE user_saves ADD COLUMN last_msg_id INTEGER NOT NULL DEFAULT 0");
} catch {
  /* column already exists */
}
try {
  db.exec("ALTER TABLE user_saves ADD COLUMN audit_run_id INTEGER NOT NULL DEFAULT 0");
} catch {
  /* column already exists */
}
try {
  db.exec("ALTER TABLE user_saves ADD COLUMN quest_sha256 TEXT NOT NULL DEFAULT ''");
} catch {
  /* column already exists */
}
try {
  db.exec("ALTER TABLE user_saves ADD COLUMN completed INTEGER NOT NULL DEFAULT 0");
} catch {
  /* column already exists */
}

const uploads = createUploadManager(db, UPLOADS_DIR);
const catalogCache = createCatalogCache(CATALOG_CACHE_DIR);
const audit = createAuditManager(AUDIT_DIR, getBotConfig);
const chatInMenu = new Set();

export function flushAudit() {
  audit.flush();
}

const stClearActive = db.prepare("DELETE FROM user_active WHERE chat_id = ? AND quest_id = ?");
const stGetSave = db.prepare(
  "SELECT state_blob, gss_blob, screen_json, turn, last_msg_id, audit_run_id, quest_sha256, completed FROM user_saves WHERE chat_id = ? AND quest_id = ?"
);
const stSetLastMsgId = db.prepare(
  "UPDATE user_saves SET last_msg_id = ? WHERE chat_id = ? AND quest_id = ?"
);
const stUpsertSave = db.prepare(
  "INSERT INTO user_saves (chat_id, quest_id, state_blob, gss_blob, screen_json, turn, updated_at, audit_run_id, quest_sha256, completed) " +
  "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) " +
  "ON CONFLICT(chat_id, quest_id) DO UPDATE SET " +
  "state_blob = excluded.state_blob, gss_blob = excluded.gss_blob, " +
  "screen_json = excluded.screen_json, turn = excluded.turn, updated_at = excluded.updated_at, " +
  "audit_run_id = excluded.audit_run_id, quest_sha256 = excluded.quest_sha256, " +
  "completed = MAX(user_saves.completed, excluded.completed)"
);
const stDeleteSave = db.prepare(
  "DELETE FROM user_saves WHERE chat_id = ? AND quest_id = ?"
);
const stGetSlots = db.prepare(
  "SELECT slot, slot_blob FROM user_slots WHERE chat_id = ? AND quest_id = ?"
);
const stUpsertSlot = db.prepare(
  "INSERT INTO user_slots (chat_id, quest_id, slot, slot_blob) VALUES (?, ?, ?, ?) " +
  "ON CONFLICT(chat_id, quest_id, slot) DO UPDATE SET slot_blob = excluded.slot_blob"
);
const stDeleteSlots = db.prepare(
  "DELETE FROM user_slots WHERE chat_id = ? AND quest_id = ?"
);
const stListPlayedSaves = db.prepare(
  "SELECT quest_id, turn, updated_at, screen_json, audit_run_id, quest_sha256, completed FROM user_saves WHERE chat_id = ? AND state_blob IS NOT NULL ORDER BY updated_at DESC"
);
const stGetUserSettings = db.prepare(
  "SELECT prefs_json FROM user_settings WHERE chat_id = ?"
);
const stUpsertUserSettings = db.prepare(
  "INSERT INTO user_settings (chat_id, prefs_json, updated_at) VALUES (?, ?, ?) " +
  "ON CONFLICT(chat_id) DO UPDATE SET prefs_json = excluded.prefs_json, updated_at = excluded.updated_at"
);

const userPrefsCache = new Map();

function getUserPrefs(chatId) {
  if (!chatId) return {};
  if (userPrefsCache.has(chatId)) return userPrefsCache.get(chatId);
  const row = stGetUserSettings.get(chatId);
  let prefs = {};
  if (row?.prefs_json) {
    try {
      const parsed = JSON.parse(row.prefs_json);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        prefs = parsed;
      }
    } catch {
      prefs = {};
    }
  }
  userPrefsCache.set(chatId, prefs);
  return prefs;
}

function saveUserPrefs(chatId, prefs) {
  const clean = { ...prefs };
  userPrefsCache.set(chatId, clean);
  stUpsertUserSettings.run(chatId, JSON.stringify(clean), Date.now());
}

function getUserConfig(chatId) {
  const base = getBotConfig();
  if (!chatId) return base;
  const p = getUserPrefs(chatId);
  if (!p || Object.keys(p).length === 0) return base;
  const showMode = (p.showTitleMode === "start" || p.showTitleMode === "always" || p.showTitleMode === "never")
    ? p.showTitleMode
    : base.ui.showTitleMode;
  const editMode = (p.editMode === "cls" || p.editMode === "always" || p.editMode === "off")
    ? p.editMode
    : (typeof p.editOnCls === "boolean" ? (p.editOnCls ? "cls" : "off") : base.ui.editMode);
  return {
    ...base,
    ui: {
      ...base.ui,
      useEmoji: typeof p.useEmoji === "boolean" ? p.useEmoji : base.ui.useEmoji,
      showTitleMode: showMode,
      editMode,
      sendImagesFromQsz: typeof p.sendImagesFromQsz === "boolean" ? p.sendImagesFromQsz : base.ui.sendImagesFromQsz,
      endingCard: typeof p.endingCard === "boolean" ? p.endingCard : base.ui.endingCard,
    },
    pause: {
      ...base.pause,
      enabled: typeof p.livePause === "boolean" ? p.livePause : base.pause.enabled,
    },
  };
}

function toggleUserSetting(chatId, key) {
  const cfg = getUserConfig(chatId);
  const prefs = { ...getUserPrefs(chatId) };
  if (key === "emoji") {
    prefs.useEmoji = !cfg.ui.useEmoji;
  } else if (key === "title") {
    const order = ["start", "always", "never"];
    const idx = order.indexOf(cfg.ui.showTitleMode);
    prefs.showTitleMode = order[(idx + 1) % order.length];
  } else if (key === "cls") {
    const order = ["cls", "always", "off"];
    const idx = order.indexOf(cfg.ui.editMode);
    prefs.editMode = order[(idx + 1) % order.length];
    delete prefs.editOnCls;
  } else if (key === "pause") {
    prefs.livePause = !cfg.pause.enabled;
  } else if (key === "img") {
    prefs.sendImagesFromQsz = !cfg.ui.sendImagesFromQsz;
  } else if (key === "endcard") {
    prefs.endingCard = !cfg.ui.endingCard;
  } else {
    return false;
  }
  saveUserPrefs(chatId, prefs);
  return true;
}

/* ===================== Загрузка каталога и файлов игр ===================== */

let cachedCatalog = null;
let cachedCatalogMtime = -1;
const questBytesCache = new Map();

function normalizeGameHooks(rawHooks) {
  const hooks = {};
  const hooksByLower = new Map();
  if (!rawHooks || typeof rawHooks !== "object" || Array.isArray(rawHooks)) {
    return { hooks, hooksByLower };
  }
  for (const [rawKey, rawVal] of Object.entries(rawHooks)) {
    const key = String(rawKey || "").trim();
    if (!key || !rawVal) continue;
    let entry = null;
    if (rawVal === true) {
      entry = { ending: true, message: "", next: undefined, effects: [] };
    } else if (typeof rawVal === "string") {
      if (rawVal.trim()) entry = { ending: true, message: "", next: undefined, effects: [] };
    } else if (typeof rawVal === "object" && !Array.isArray(rawVal)) {
      const ending = typeof rawVal.ending === "string"
        ? Boolean(rawVal.ending.trim())
        : Boolean(rawVal.ending);
      entry = {
        ending,
        message: typeof rawVal.message === "string" ? rawVal.message.trim() : "",
        next: rawVal.next === null
          ? null
          : (typeof rawVal.next === "string" ? rawVal.next.trim() : undefined),
        effects: Array.isArray(rawVal.effects) ? rawVal.effects : [],
      };
    }
    if (!entry) continue;
    hooks[key] = entry;
    hooksByLower.set(key.toLowerCase(), { label: key, ...entry });
  }
  return { hooks, hooksByLower };
}

export function loadCatalog() {
  const catPath = path.join(GAMES_DIR, "catalog.json");
  if (!fs.existsSync(catPath)) {
    return {
      title: "Текстовые квесты",
      greeting: "Каталог игр пока пуст.",
      footer: null,
      links: [],
      categories: [],
      useCategories: false,
      games: [],
    };
  }
  const st = fs.statSync(catPath);
  if (cachedCatalog && st.mtimeMs === cachedCatalogMtime) {
    return cachedCatalog;
  }
  const parsed = JSON.parse(fs.readFileSync(catPath, "utf8"));
  const rawGames = Array.isArray(parsed.games)
    ? parsed.games.filter((g) => g && g.id && !g.disabled && (g.file || g.url))
    : [];
  const rawCats = Array.isArray(parsed.categories) ? parsed.categories : [];
  const rawLinks = Array.isArray(parsed.links) ? parsed.links : [];

  const links = rawLinks
    .filter((l) => l && typeof l.url === "string" && /^https?:\/\//i.test(l.url.trim()))
    .map((l) => ({
      title: String(l.title || l.url).trim(),
      url: l.url.trim(),
    }));

  const categories = [];
  const catById = new Map();
  for (const c of rawCats) {
    if (!c || !c.id) continue;
    const id = String(c.id).trim();
    if (!id || catById.has(id)) continue;
    const entry = {
      id,
      title: String(c.title || id).trim(),
      icon: String(c.icon || "").trim(),
      description: String(c.description || "").trim(),
      cycle: Boolean(c.cycle),
      chat: c.chat !== false,
      footer: typeof c.footer === "string" ? c.footer.trim() : null,
      emptyText: typeof c.emptyText === "string" ? c.emptyText.trim() : "",
    };
    categories.push(entry);
    catById.set(id, entry);
  }

  const games = rawGames.map((g) => {
    const rawTags = Array.isArray(g.categories) ? g.categories : [];
    const tagIds = [];
    for (const rt of rawTags) {
      const tag = String(rt || "").trim();
      if (!tag) continue;
      let resolvedId = tag;
      if (!catById.has(tag)) {
        const byTitle = categories.find((c) => c.title.toLowerCase() === tag.toLowerCase());
        if (byTitle) {
          resolvedId = byTitle.id;
        } else {
          const autoEntry = { id: tag, title: tag, icon: "", description: "", cycle: false, chat: true, footer: null, emptyText: "" };
          categories.push(autoEntry);
          catById.set(tag, autoEntry);
        }
      }
      if (!tagIds.includes(resolvedId)) tagIds.push(resolvedId);
    }
    const { hooks, hooksByLower } = normalizeGameHooks(g.hooks);
    const nextId = g.next === null
      ? null
      : (typeof g.next === "string" ? g.next.trim() : undefined);
    const yearNum = Number.parseInt(String(g.year ?? ""), 10);
    const year = Number.isInteger(yearNum) && yearNum >= 1980 && yearNum <= 2100 ? yearNum : null;
    const overflow = g.overflow === true
      ? true
      : (Array.isArray(g.overflow)
        ? g.overflow.map((x) => String(x || "").trim()).filter(Boolean)
        : false);
    return {
      ...g,
      id: String(g.id).trim(),
      title: String(g.title || "").trim(),
      author: String(g.author || "").trim(),
      year,
      description: String(g.description || "").trim(),
      file: typeof g.file === "string" ? g.file.trim() : "",
      url: typeof g.url === "string" ? g.url.trim() : "",
      entry: typeof g.entry === "string" ? g.entry.trim() : "",
      sha256: typeof g.sha256 === "string" ? g.sha256.trim().toLowerCase() : "",
      categories: tagIds,
      chat: g.chat !== false,
      theme: typeof g.theme === "string" ? g.theme.trim() : "",
      monospace: Boolean(g.monospace),
      overflow,
      features: Array.isArray(g.features) ? g.features.map((f) => String(f || "").trim()).filter(Boolean) : [],
      next: nextId,
      hooks,
      hooksByLower,
    };
  });

  const mainCategories = categories.filter((c) => c.chat !== false);
  const chatGames = games.filter((g) => g.chat);
  const hasUncategorized = chatGames.some((g) => g.categories.length === 0);
  const useCategories = mainCategories.length >= 2 || (mainCategories.length === 1 && hasUncategorized);

  cachedCatalog = {
    title: parsed.title || "Текстовые квесты",
    greeting: parsed.greeting || "Выбирай историю и играй прямо в чате.",
    footer: typeof parsed.footer === "string" ? parsed.footer.trim() : null,
    links,
    categories,
    useCategories,
    games,
  };
  cachedCatalogMtime = st.mtimeMs;
  return cachedCatalog;
}

function findCategory(catId) {
  const cat = loadCatalog();
  return cat.categories.find((c) => c.id === catId) || null;
}

function findGame(questId) {
  const cat = loadCatalog();
  return cat.games.find((g) => g.id === questId) || null;
}

function resolveGame(chatId, questId) {
  if (!questId) return null;
  if (String(questId).startsWith("u:")) {
    return uploads.getUserQuest(chatId, questId);
  }
  return findGame(questId);
}

const SKIP_GAME_FILES = new Set([".ds_store", "thumbs.db", "catalog.json"]);

function collectDirFiles(rootDir) {
  const out = [];
  function walk(dir, prefix) {
    const names = fs.readdirSync(dir).sort();
    for (const name of names) {
      const low = name.toLowerCase();
      if (SKIP_GAME_FILES.has(low) || low.endsWith(".bak") || low.endsWith(".tmp")) continue;
      const full = path.join(dir, name);
      const st = fs.lstatSync(full);
      if (st.isSymbolicLink()) continue;
      const rel = prefix ? `${prefix}/${name}` : name;
      if (st.isDirectory()) {
        walk(full, rel);
      } else if (st.isFile()) {
        out.push({ rel, full, size: st.size, mtimeMs: st.mtimeMs });
      }
    }
  }
  walk(rootDir, "");
  return out;
}

function isDedicatedGameDir(game, gameDir) {
  const gamesRoot = path.resolve(GAMES_DIR);
  const resolvedDir = path.resolve(gameDir);
  if (resolvedDir === gamesRoot) return false;
  const cat = loadCatalog();
  for (const other of cat.games) {
    if (other.id === game.id || !other.file) continue;
    const otherDir = path.resolve(path.dirname(path.join(GAMES_DIR, other.file)));
    if (otherDir === resolvedDir) return false;
  }
  return true;
}

function loadQuestPackage(game) {
  const fullPath = path.join(GAMES_DIR, game.file);
  const gameDir = path.dirname(fullPath);
  const ext = path.extname(fullPath).toLowerCase();

  if (!isArchiveExt(ext) && isDedicatedGameDir(game, gameDir)) {
    const files = collectDirFiles(gameDir);
    if (files.length > 1) {
      const sig = files.map((f) => `${f.rel}:${f.size}:${f.mtimeMs}`).join("|");
      const cached = questBytesCache.get(game.id);
      if (cached && cached.sig === sig && cached.file === game.file) {
        return { bytes: cached.bytes, virtualFile: cached.virtualFile };
      }
      const entryRel = path.relative(gameDir, fullPath).replace(/\\/g, "/");
      const ordered = [
        ...files.filter((f) => f.rel.toLowerCase() === entryRel.toLowerCase()),
        ...files.filter((f) => f.rel.toLowerCase() !== entryRel.toLowerCase()),
      ];
      const bytes = buildQszZip(ordered.map((f) => ({ name: f.rel, data: fs.readFileSync(f.full) })));
      const virtualFile = `${path.basename(gameDir)}.qsz`;
      questBytesCache.set(game.id, { file: game.file, sig, bytes, virtualFile });
      return { bytes, virtualFile };
    }
  }

  const st = fs.statSync(fullPath);
  const sig = `single:${st.size}:${st.mtimeMs}`;
  const cached = questBytesCache.get(game.id);
  if (cached && cached.sig === sig && cached.file === game.file) {
    return { bytes: cached.bytes, virtualFile: cached.virtualFile };
  }
  const bytes = new Uint8Array(fs.readFileSync(fullPath));
  const virtualFile = path.basename(game.file);
  questBytesCache.set(game.id, { file: game.file, sig, bytes, virtualFile });
  return { bytes, virtualFile };
}

async function refetchUrlQuestBytes(sourceUrl, game, cfg) {
  const fetched = await fetchSafeUrl(sourceUrl, cfg.urlImport);
  if (fetched.isHtml) {
    throw new Error("По сохранённой ссылке больше не отдаётся файл квеста.");
  }
  const fext = fetched.detectedExt || path.extname(fetched.filename || "").toLowerCase();
  if (needsArchiveConversion(fext) || (fext === ".zip" && game.ext !== ".zip")) {
    const conv = await convertArchiveToQuestBytes(fetched.bytes, fetched.filename, fext, cfg);
    return conv.bytes;
  }
  return fetched.bytes;
}

async function loadCatalogUrlPackage(game, cfg, rawUrlCache = null) {
  const cached = catalogCache.get(game.id, game.url, game.entry || "", game.sha256 || "");
  if (cached) {
    return { bytes: cached.bytes, virtualFile: cached.virtualFile, sha256: cached.sha256, fromCache: true };
  }

  let fetched = rawUrlCache ? rawUrlCache.get(game.url) : null;
  if (!fetched) {
    fetched = await fetchSafeUrl(game.url, cfg.urlImport);
    if (fetched.isHtml) {
      throw new Error(`Ссылка каталога для «${game.id}» вернула HTML вместо файла квеста.`);
    }
    if (rawUrlCache) rawUrlCache.set(game.url, fetched);
  }

  const fext = (fetched.detectedExt || path.extname(fetched.filename || "") || ".qst").toLowerCase();
  let bytes = fetched.bytes;
  let ext = fext;
  let virtualFile = path.basename(fetched.filename || `${game.id}${fext}`);

  if (needsArchiveConversion(fext) || (fext === ".zip" && game.entry)) {
    const conv = await convertArchiveToQuestBytes(fetched.bytes, fetched.filename, fext, cfg, {
      entry: game.entry || "",
    });
    bytes = conv.bytes;
    ext = conv.ext;
    virtualFile = conv.virtualName;
  } else if (fext === ".zip") {
    virtualFile = toVirtualQuestName(fetched.filename, ".zip");
  }

  const actualSha = sha256Hex(bytes);
  if (game.sha256 && actualSha !== game.sha256) {
    throw new Error(`Несовпадение SHA-256 для «${game.id}»: ожидалось ${game.sha256.slice(0, 12)}, получено ${actualSha.slice(0, 12)}`);
  }

  const stored = catalogCache.put({
    questId: game.id,
    sourceUrl: game.url,
    entryName: game.entry || "",
    bytes,
    ext,
    virtualFile,
  });
  return { bytes: stored.bytes, virtualFile: stored.virtualFile, sha256: stored.sha256, fromCache: false };
}

async function loadQuestPackageForGame(api, game, cfg, rawUrlCache = null) {
  if (game?.isUserUpload) {
    const bytes = await uploads.loadUserQuestBytes(api, game, cfg, refetchUrlQuestBytes);
    return { bytes, virtualFile: path.basename(game.file), sha256: game.sha256 || sha256Hex(bytes) };
  }
  if (game?.url && !game?.file) {
    return loadCatalogUrlPackage(game, cfg, rawUrlCache);
  }
  const pkg = loadQuestPackage(game);
  const actualSha = sha256Hex(pkg.bytes);
  if (game?.sha256 && actualSha !== game.sha256) {
    throw new Error(`Несовпадение SHA-256 локального файла «${game.id}»`);
  }
  return { ...pkg, sha256: actualSha };
}

/* ===================== Инициализация движка ===================== */

let corePromise = null;

async function getCore() {
  if (!corePromise) {
    corePromise = (async () => {
      const clientMod = await import(pathToFileURL(path.join(WASM_DIR, "fireurq_client.js")).href);
      const engineMod = await import(pathToFileURL(path.join(WASM_DIR, "fireurq_core_tgcloud.js")).href);
      return clientMod.FireURQCore.create(engineMod.default);
    })();
  }
  return corePromise;
}

/* ===================== Блокировка ходов по chat_id ===================== */

const chatLocks = new Map();

function withChatLock(chatId, fn) {
  const prev = chatLocks.get(chatId) || Promise.resolve();
  const next = prev.then(fn, fn);
  chatLocks.set(chatId, next);
  next.finally(() => {
    if (chatLocks.get(chatId) === next) {
      chatLocks.delete(chatId);
    }
  });
  return next;
}

/* ===================== Форматирование для Telegram ===================== */

function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function escapeHtmlAttr(str) {
  return escapeHtml(str).replace(/"/g, "&quot;");
}

function fmtText(tpl, vars = {}) {
  return String(tpl || "").replace(/\{(\w+)\}/g, (_m, k) => (vars[k] !== undefined ? String(vars[k]) : ""));
}

function withIcon(icon, text, cfg) {
  const cleanText = String(text || "").trim();
  if (cfg?.ui?.useEmoji && icon) {
    return cleanText ? `${icon} ${cleanText}` : icon;
  }
  return cleanText;
}

function sysBtnText(icon, text, cfg) {
  const cleanText = String(text || "").trim();
  if (cfg?.ui?.useEmoji && icon) {
    return cleanText ? `${icon} ${cleanText}` : icon;
  }
  return cleanText ? `[${cleanText}]` : "";
}

const FMT_BITS = Object.freeze({
  BOLD: 1,
  ITALIC: 2,
  UNDERLINE: 4,
  STRIKE: 8,
  CODE: 16,
  SUP: 32,
  SUB: 64,
});

const SUP_MAP = {
  "0": "\u2070", "1": "\u00B9", "2": "\u00B2", "3": "\u00B3", "4": "\u2074",
  "5": "\u2075", "6": "\u2076", "7": "\u2077", "8": "\u2078", "9": "\u2079",
  "+": "\u207A", "-": "\u207B", "=": "\u207C", "(": "\u207D", ")": "\u207E",
  "n": "\u207F", "i": "\u2071",
};

const SUB_MAP = {
  "0": "\u2080", "1": "\u2081", "2": "\u2082", "3": "\u2083", "4": "\u2084",
  "5": "\u2085", "6": "\u2086", "7": "\u2087", "8": "\u2088", "9": "\u2089",
  "+": "\u208A", "-": "\u208B", "=": "\u208C", "(": "\u208D", ")": "\u208E",
};

function mapScriptChars(str, tbl) {
  let out = "";
  for (const ch of String(str || "")) {
    out += tbl[ch] || ch;
  }
  return out;
}

function formatSegmentInnerHtml(sg, skipUnderline = false) {
  const fmt = Number(sg?.fmt) || 0;
  let raw = String(sg?.text || "");
  if (fmt & FMT_BITS.SUP) raw = mapScriptChars(raw, SUP_MAP);
  else if (fmt & FMT_BITS.SUB) raw = mapScriptChars(raw, SUB_MAP);
  let html = escapeHtml(raw);
  if (!html) return "";
  if (fmt & FMT_BITS.CODE) html = `<code>${html}</code>`;
  if ((fmt & FMT_BITS.UNDERLINE) && !skipUnderline) html = `<u>${html}</u>`;
  if (fmt & FMT_BITS.STRIKE) html = `<s>${html}</s>`;
  if (fmt & FMT_BITS.ITALIC) html = `<i>${html}</i>`;
  if (fmt & FMT_BITS.BOLD) html = `<b>${html}</b>`;
  if (sg?.url && /^https?:\/\//i.test(String(sg.url))) {
    html = `<a href="${escapeHtmlAttr(sg.url)}">${html}</a>`;
  }
  return html;
}

function getGameDisplayName(game) {
  return String(game?.displayName || game?.title || game?.origName || game?.id || "Квест").trim();
}

function getGameMetaTitle(game, screen) {
  if (game && !game.isUserUpload && game.title) {
    return String(game.title).trim();
  }
  const scrTitle = String(screen?.title || "").trim();
  if (scrTitle) return scrTitle;
  return String(game?.title || "").trim();
}

export function renderScreenHtml(metaTitle, screen, cfg, showTitle = true) {
  const t = cfg?.texts || {};
  const cleanTitle = showTitle ? String(metaTitle || "").trim() : "";
  const heading = cleanTitle ? `<b>${escapeHtml(cleanTitle)}</b>` : "";
  if (!screen) {
    const empty = `<i>${escapeHtml(t.emptyScreen || "(пустой экран)")}</i>`;
    return heading ? `${heading}\n\n${empty}` : empty;
  }

  const segs = Array.isArray(screen.segments) ? screen.segments : [];
  let body = "";
  if (segs.length > 0) {
    let i = 0;
    while (i < segs.length) {
      const sg = segs[i];
      if (sg.is_link && sg.link_index >= 0) {
        const lidx = sg.link_index;
        let inner = "";
        while (i < segs.length && segs[i].is_link && segs[i].link_index === lidx) {
          inner += formatSegmentInnerHtml(segs[i], true);
          i++;
        }
        body += `<u>${inner}</u> <b>[${lidx + 1}]</b>`;
      } else {
        body += formatSegmentInnerHtml(sg, false);
        i++;
      }
    }
    body = body.trim();
  } else {
    body = escapeHtml((screen.text || screen.location_text || "").trim());
  }

  let suffix = "";
  if (screen.state === "input") {
    const hint = screen.input_hint ? ` (${escapeHtml(screen.input_hint)})` : "";
    const promptText = fmtText(t.inputPrompt || "Введите ответ сообщением в чат{hint}", { hint });
    const prefix = cfg?.ui?.useEmoji ? "✏️ " : "";
    suffix = `\n\n${prefix}<i>${promptText}</i>`;
  } else if (screen.state === "quit" && !body) {
    const prefix = cfg?.ui?.useEmoji ? "\u{1F3C1} " : "";
    suffix = `\n\n${prefix}<i>${escapeHtml(t.questFinished || "История завершена.")}</i>`;
  }

  if (screen.truncated) {
    suffix += `\n\n<i>${escapeHtml(t.textTruncated || "(Текст хода сокращён из-за большого объёма.)")}</i>`;
  }

  const parts = [];
  if (heading) parts.push(heading);
  if (body) parts.push(body);
  let out = parts.join("\n\n");
  if (suffix) {
    out = out ? `${out}${suffix}` : suffix.replace(/^\n+/, "");
  }
  return out || "…";
}

const CLOCK_FRAMES = ["🕛", "🕑", "🕓", "🕕", "🕗", "🕙"];

export function buildGameKeyboard(screen, hasInventory, turn = 0, clockFrame = "🕛", cfg = getBotConfig(), nextGame = null, opts = {}) {
  const t = cfg?.texts || {};
  const useEmoji = Boolean(cfg?.ui?.useEmoji);
  const rows = [];
  const state = screen?.state || "end";

  if (state === "menu") {
    const items = Array.isArray(screen.menu_items) ? screen.menu_items : [];
    for (let i = 0; i < items.length; ++i) {
      if (items[i].is_phantom) continue;
      rows.push([{ text: String(items[i].text), callback_data: `g:m:${turn}:${i}` }]);
    }
    rows.push([{ text: sysBtnText("\u21A9", t.btnCancel || "Отмена", cfg), callback_data: `g:mc:${turn}` }]);
  } else if (state === "anykey") {
    const anykeyLabel = useEmoji ? "\u2328\uFE0F" : sysBtnText("", t.btnAnykey || "Продолжить", cfg);
    rows.push([{ text: anykeyLabel, callback_data: `g:ak:${turn}` }]);
  } else if (state === "input") {
    if (screen.input_default) {
      const defLabel = String(screen.input_default).slice(0, 32);
      rows.push([{ text: withIcon("✔", defLabel, cfg), callback_data: `g:id:${turn}` }]);
    }
  } else if (state !== "quit") {
    const links = Array.isArray(screen?.links) ? screen.links : [];
    if (links.length > 0) {
      let row = [];
      for (let i = 0; i < links.length; ++i) {
        if (links[i].is_phantom) continue;
        const aid = String(links[i].action_id || "");
        const cb = aid && aid.length <= 56 ? `g:a:${aid}` : `g:l:${turn}:${i}`;
        row.push({ text: `[${i + 1}] ${links[i].text}`, callback_data: cb });
        if (row.length === 2) {
          rows.push(row);
          row = [];
        }
      }
      if (row.length > 0) rows.push(row);
    }

    const btns = Array.isArray(screen?.buttons) ? screen.buttons : [];
    for (let i = 0; i < btns.length; ++i) {
      if (btns[i].is_phantom) continue;
      rows.push([{ text: btns[i].text, callback_data: `g:b:${turn}:${i}` }]);
    }

    if (state === "pause") {
      const pauseLabel = useEmoji ? (clockFrame || "\u{1F55B}") : sysBtnText("", t.btnPause || "Подождите...", cfg);
      rows.push([{ text: pauseLabel, callback_data: `g:p:${turn}` }]);
    }
  }

  if (opts?.omitNav) {
    return rows.length > 0 ? { inline_keyboard: rows } : undefined;
  }

  const navRow = [];
  if (hasInventory && state !== "quit" && state !== "menu") {
    navRow.push({ text: sysBtnText("\u{1F392}", t.btnInventory || "Инвентарь", cfg), callback_data: "g:inv" });
  }
  navRow.push({ text: sysBtnText("\u{1F504}", t.btnRestart || "Заново", cfg), callback_data: restartCallbackFor(opts?.restartGameId) });
  navRow.push({ text: sysBtnText("\u{1F4DA}", t.btnGames || "Игры", cfg), callback_data: "g:menu" });
  rows.push(navRow);

  const nextRow = buildNextCycleRow(nextGame, cfg);
  if (nextRow) rows.push(nextRow);

  return { inline_keyboard: rows };
}

function restartCallbackFor(gameId) {
  return gameId && `g:urest:${gameId}`.length <= 64 ? `g:urest:${gameId}` : "g:restart";
}

function buildNextCycleRow(nextGame, cfg) {
  if (!nextGame) return null;
  const t = cfg?.texts || {};
  const nextTitle = getGameDisplayName(nextGame).slice(0, 48);
  const nextLabel = fmtText(t.btnNextInCycle || "Далее: {title}", { title: nextTitle });
  return [{ text: sysBtnText("\u27A1", nextLabel, cfg), callback_data: `g:play:${nextGame.id}` }];
}

export function buildEndingCard(game, ending, nextGame, cfg) {
  const t = cfg?.texts || {};
  const titleText = ending?.hook?.message || t.questFinished || "История завершена.";
  const prefix = cfg?.ui?.useEmoji ? "\u{1F3C1} " : "";
  const lines = [`${prefix}<b>${escapeHtml(titleText)}</b>`];
  if (t.endingFeedbackHint) {
    lines.push("", `<i>${escapeHtml(t.endingFeedbackHint)}</i>`);
  }
  const rows = [
    [
      { text: sysBtnText("\u{1F504}", t.btnRestart || "Заново", cfg), callback_data: restartCallbackFor(game?.id) },
      { text: sysBtnText("\u{1F4DA}", t.btnGames || "Игры", cfg), callback_data: "g:menu" },
    ],
  ];
  const nextRow = buildNextCycleRow(nextGame, cfg);
  if (nextRow) rows.push(nextRow);
  return { html: lines.join("\n"), replyMarkup: { inline_keyboard: rows } };
}

function cutHtmlSafeIndex(str, maxLen) {
  if (str.length <= maxLen) return str.length;
  let cut = maxLen;
  const sp = str.lastIndexOf(" ", cut);
  if (sp > Math.floor(maxLen * 0.5)) cut = sp;
  const openLt = str.lastIndexOf("<", cut - 1);
  const closeGt = str.lastIndexOf(">", cut - 1);
  if (openLt > closeGt && openLt > 0) cut = openLt;
  const openAmp = str.lastIndexOf("&", cut - 1);
  const closeSemi = str.lastIndexOf(";", cut - 1);
  if (openAmp > closeSemi && openAmp >= cut - 8 && openAmp > 0) cut = openAmp;
  return cut > 0 ? cut : maxLen;
}

function splitLongLineSafe(line, maxLen) {
  if (line.length <= maxLen) return [line];
  const out = [];
  let rest = line;
  while (rest.length > maxLen) {
    const idx = cutHtmlSafeIndex(rest, maxLen);
    out.push(rest.slice(0, idx).trimEnd());
    rest = rest.slice(idx).trimStart();
  }
  if (rest.length > 0) out.push(rest);
  return out;
}

const HTML_TAG_RE = /<(\/?)(b|i|u|s|code|a)\b[^>]*>/gi;

function updateHtmlTagStack(str, stack) {
  HTML_TAG_RE.lastIndex = 0;
  let m;
  while ((m = HTML_TAG_RE.exec(str)) !== null) {
    const isClose = m[1] === "/";
    const name = m[2].toLowerCase();
    if (!isClose) {
      stack.push({ name, openTag: m[0] });
    } else {
      for (let i = stack.length - 1; i >= 0; --i) {
        if (stack[i].name === name) {
          stack.splice(i, 1);
          break;
        }
      }
    }
  }
}

function splitHtmlChunks(html, maxLen = 3850, maxChunks = 0, truncatedSuffix = "") {
  const src = String(html || "");
  if (src.length <= maxLen) return { chunks: [src], clamped: false };
  const sliceMax = maxLen > 320 ? maxLen - 120 : maxLen;
  const rawParts = [];
  const paragraphs = src.split("\n\n");
  let current = "";
  for (const para of paragraphs) {
    if (current.length === 0) {
      if (para.length <= sliceMax) {
        current = para;
      } else {
        for (const rawLn of para.split("\n")) {
          for (const ln of splitLongLineSafe(rawLn, sliceMax)) {
            if (current.length + ln.length + 1 > sliceMax && current.length > 0) {
              rawParts.push(current);
              current = ln;
            } else {
              current = current ? `${current}\n${ln}` : ln;
            }
          }
        }
      }
    } else if (current.length + para.length + 2 <= sliceMax) {
      current = `${current}\n\n${para}`;
    } else {
      rawParts.push(current);
      if (para.length <= sliceMax) {
        current = para;
      } else {
        current = "";
        for (const rawLn of para.split("\n")) {
          for (const ln of splitLongLineSafe(rawLn, sliceMax)) {
            if (current.length + ln.length + 1 > sliceMax && current.length > 0) {
              rawParts.push(current);
              current = ln;
            } else {
              current = current ? `${current}\n${ln}` : ln;
            }
          }
        }
      }
    }
  }
  if (current.length > 0) rawParts.push(current);
  if (rawParts.length === 0) rawParts.push(src.slice(0, sliceMax));

  const limit = Number.isInteger(maxChunks) && maxChunks > 0 ? maxChunks : 0;
  const clamped = limit > 0 && rawParts.length > limit;
  const kept = clamped ? rawParts.slice(0, limit) : rawParts;

  const stack = [];
  const chunks = [];
  for (let i = 0; i < kept.length; ++i) {
    const prefix = stack.map((t) => t.openTag).join("");
    let body = kept[i];
    if (clamped && i === kept.length - 1) {
      const suffixBlock = truncatedSuffix ? `\n\n${truncatedSuffix}` : "";
      const closeReserve = stack.length * 8 + 64;
      const room = Math.max(64, maxLen - prefix.length - suffixBlock.length - closeReserve);
      if (body.length > room) {
        body = body.slice(0, cutHtmlSafeIndex(body, room)).trimEnd() + "…";
      }
    }
    updateHtmlTagStack(body, stack);
    const closing = [...stack].reverse().map((t) => `</${t.name}>`).join("");
    let chunk = prefix + body + closing;
    if (clamped && i === kept.length - 1 && truncatedSuffix) {
      chunk += `\n\n${truncatedSuffix}`;
    }
    chunks.push(chunk);
  }
  return { chunks, clamped };
}

export function splitHtmlSafely(html, maxLen = 3850, maxChunks = 0, truncatedSuffix = "") {
  return splitHtmlChunks(html, maxLen, maxChunks, truncatedSuffix).chunks;
}

const chatRateLimitUntil = new Map();
const chatLastActionAt = new Map();

function markChatRateLimited(chatId, retryAfterSec = 5) {
  const sec = Math.max(1, Number(retryAfterSec) || 5);
  chatRateLimitUntil.set(chatId, Date.now() + sec * 1000);
}

function isChatRateLimited(chatId) {
  const until = chatRateLimitUntil.get(chatId) || 0;
  if (until <= 0) return false;
  if (Date.now() >= until) {
    chatRateLimitUntil.delete(chatId);
    return false;
  }
  return true;
}

function isFloodingChat(chatId, minIntervalMs) {
  const gap = Number(minIntervalMs) || 0;
  if (gap <= 0) return false;
  const now = Date.now();
  const prev = chatLastActionAt.get(chatId) || 0;
  if (now - prev < gap) return true;
  chatLastActionAt.set(chatId, now);
  return false;
}

function isRateLimitErr(err) {
  return err?.status === 429 || err?.errorCode === 429;
}

function isNotModifiedErr(err) {
  return String(err?.description || err?.message || "").toLowerCase().includes("message is not modified");
}

async function sendHtmlWithKeyboard(api, chatId, html, replyMarkup, opts = {}) {
  const cfg = getUserConfig(chatId);
  const maxMsgs = opts.maxMessages !== undefined ? opts.maxMessages : cfg.ui.maxMessagesPerTurn;
  const chunks = Array.isArray(opts.chunks)
    ? opts.chunks
    : splitHtmlSafely(html, cfg.ui.maxMessageChars, maxMsgs, opts.truncatedSuffix || "");
  const previewOpts = opts.disablePreview ? { is_disabled: true } : undefined;
  let lastMsgId = 0;
  for (let i = 0; i < chunks.length; ++i) {
    const isLast = i === chunks.length - 1;
    try {
      const sent = await api.sendMessage({
        chat_id: chatId,
        text: chunks[i],
        parse_mode: "HTML",
        link_preview_options: previewOpts,
        reply_markup: isLast ? replyMarkup : undefined,
      });
      if (sent?.message_id) lastMsgId = sent.message_id;
    } catch (err) {
      if (isRateLimitErr(err)) markChatRateLimited(chatId, err.retryAfter);
      throw err;
    }
  }
  return lastMsgId;
}

async function editOrSendHtmlWithKeyboard(api, chatId, html, replyMarkup, editMsgId, opts = {}) {
  const cfg = getUserConfig(chatId);
  const maxMsgs = opts.maxMessages !== undefined ? opts.maxMessages : cfg.ui.maxMessagesPerTurn;
  const chunks = Array.isArray(opts.chunks)
    ? opts.chunks
    : splitHtmlSafely(html, cfg.ui.maxMessageChars, maxMsgs, opts.truncatedSuffix || "");
  const previewOpts = opts.disablePreview ? { is_disabled: true } : undefined;
  if (editMsgId > 0 && chunks.length === 1) {
    try {
      await api.editMessageText({
        chat_id: chatId,
        message_id: editMsgId,
        text: chunks[0],
        parse_mode: "HTML",
        link_preview_options: previewOpts,
        reply_markup: replyMarkup ?? { inline_keyboard: [] },
      });
      return editMsgId;
    } catch (err) {
      if (isNotModifiedErr(err)) {
        return editMsgId;
      }
      if (isRateLimitErr(err)) {
        markChatRateLimited(chatId, err.retryAfter);
        throw err;
      }
      /* fallback to sendMessage if message was deleted or too old to edit */
    }
  }
  return sendHtmlWithKeyboard(api, chatId, html, replyMarkup, opts);
}

/* ===================== Стартовый экран и каталог ===================== */

function parseScreenJson(raw) {
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export function detectScreenEnding(game, screen) {
  if (!screen) return null;
  const settled = screen.state === "end" || screen.state === "quit";

  if (settled && game?.hooksByLower instanceof Map && game.hooksByLower.size > 0) {
    const visited = Array.isArray(screen.visited_locs) ? screen.visited_locs : [];
    const seen = new Set();
    for (let i = visited.length - 1; i >= 0; --i) {
      const low = String(visited[i] || "").trim().toLowerCase();
      if (!low || seen.has(low)) continue;
      seen.add(low);
      const hit = game.hooksByLower.get(low);
      if (hit && hit.ending) {
        return { source: "hook", label: hit.label, hook: hit };
      }
    }
    const curLow = String(screen.current_loc || "").trim().toLowerCase();
    if (curLow && !seen.has(curLow)) {
      const hit = game.hooksByLower.get(curLow);
      if (hit && hit.ending) {
        return { source: "hook", label: hit.label, hook: hit };
      }
    }
  }

  if (screen.state === "quit") {
    return { source: "quit", label: "", hook: null };
  }
  if (screen.state === "end") {
    const btns = Array.isArray(screen.buttons) ? screen.buttons.filter((b) => !b.is_phantom) : [];
    const lnks = Array.isArray(screen.links) ? screen.links.filter((l) => !l.is_phantom) : [];
    const hasInvActions = typeof screen.has_inventory_actions === "boolean"
      ? screen.has_inventory_actions
      : Boolean(screen.has_inventory);
    if (btns.length === 0 && lnks.length === 0 && !hasInvActions) {
      return { source: "deadend", label: "", hook: null };
    }
  }
  return null;
}

export function resolveNextCycleGame(game, ending) {
  if (!game || game.isUserUpload || !ending) return null;

  let nextId;
  if (ending.hook && ending.hook.next !== undefined) {
    nextId = ending.hook.next;
  } else if (game.next !== undefined) {
    nextId = game.next;
  } else {
    const cat = loadCatalog();
    const gameCats = Array.isArray(game.categories) ? game.categories : [];
    const cycleCat = cat.categories.find((c) => c.cycle && gameCats.includes(c.id));
    if (cycleCat) {
      const cycleGames = cat.games.filter((g) => g.chat && g.categories.includes(cycleCat.id));
      const idx = cycleGames.findIndex((g) => g.id === game.id);
      if (idx >= 0 && idx + 1 < cycleGames.length) {
        nextId = cycleGames[idx + 1].id;
      }
    }
  }

  if (!nextId) return null;
  const nextGame = findGame(nextId);
  if (!nextGame || !nextGame.chat || nextGame.id === game.id) return null;
  return nextGame;
}

function isScreenFinished(screen, game = null) {
  return Boolean(detectScreenEnding(game, screen));
}

function listPlayedGames(chatId) {
  const rows = stListPlayedSaves.all(chatId);
  const out = [];
  const seen = new Set();
  for (const r of rows) {
    if (!r?.quest_id || seen.has(r.quest_id)) continue;
    const game = resolveGame(chatId, r.quest_id);
    if (!game) continue;
    if (!game.isUserUpload && game.chat === false) continue;
    seen.add(r.quest_id);
    const finished = isScreenFinished(parseScreenJson(r.screen_json), game);
    const completed = Boolean(r.completed) || finished;
    out.push({ game, turn: Number(r.turn) || 0, updatedAt: Number(r.updated_at) || 0, finished, completed });
  }
  return out;
}

function getLatestPlayedGame(chatId, playedList = null) {
  const activeRow = stGetActive.get(chatId);
  if (activeRow?.quest_id) {
    const candidate = resolveGame(chatId, activeRow.quest_id);
    if (candidate && (candidate.isUserUpload || candidate.chat !== false)) {
      const saveRow = stGetSave.get(chatId, candidate.id);
      if (saveRow?.state_blob && !isScreenFinished(parseScreenJson(saveRow.screen_json), candidate)) {
        return candidate;
      }
    }
  }
  const list = playedList || listPlayedGames(chatId);
  const activeItem = list.find((item) => !item.finished);
  return activeItem ? activeItem.game : null;
}

async function sendMenuHtml(api, chatId, lines, rows, editMsgId = 0) {
  const html = lines.join("\n");
  const kb = { inline_keyboard: rows };
  if (editMsgId > 0) {
    await editOrSendHtmlWithKeyboard(api, chatId, html, kb, editMsgId, { disablePreview: true, maxMessages: 0 });
  } else {
    await sendHtmlWithKeyboard(api, chatId, html, kb, { disablePreview: true, maxMessages: 0 });
  }
}

function miniAppUrlFor(cfg, gameId = "") {
  if (!cfg?.miniApp?.enabled || !cfg?.miniApp?.baseUrl) return "";
  try {
    const u = new URL(cfg.miniApp.baseUrl);
    if (gameId) u.searchParams.set("game", String(gameId));
    return u.toString();
  } catch {
    return "";
  }
}

function appendCatalogGamesList(games, completedIds, cfg, lines, rows, sepBeforeFirst = false) {
  for (let i = 0; i < games.length; ++i) {
    const g = games[i];
    const mark = completedIds.has(g.id) ? " \u2713" : "";
    const author = g.author ? ` <i>(${escapeHtml(g.author)})</i>` : "";
    if (sepBeforeFirst || i > 0) lines.push("");
    lines.push(`<b>${escapeHtml(g.title)}</b>${mark}${author}`);
    if (g.description) lines.push(escapeHtml(g.description));
    if (!g.chat) {
      const appUrl = miniAppUrlFor(cfg, g.id);
      if (appUrl) {
        rows.push([{ text: withIcon("\u{1F3AE}", `${g.title}${mark}`, cfg), web_app: { url: appUrl } }]);
      }
    } else {
      rows.push([{ text: withIcon("\u{1F4D6}", `${g.title}${mark}`, cfg), callback_data: `g:play:${g.id}` }]);
    }
  }
}

async function sendMainMenu(api, chatId, editMsgId = 0) {
  chatInMenu.add(chatId);
  const cat = loadCatalog();
  const cfg = getUserConfig(chatId);
  const t = cfg.texts;
  const chatGames = cfg.miniApp?.enabled ? cat.games : cat.games.filter((g) => g.chat);
  const userQuests = uploads.listUserQuests(chatId);
  const played = listPlayedGames(chatId);
  const completedIds = new Set(played.filter((p) => p.completed).map((p) => p.game.id));
  const latestGame = getLatestPlayedGame(chatId, played);

  const headPrefix = cfg.ui.useEmoji ? "\u{1F4DA} " : "";
  const lines = [
    `${headPrefix}<b>${escapeHtml(cat.title)}</b>`,
    "",
    escapeHtml(cat.greeting),
  ];

  const rows = [];
  if (latestGame) {
    const contText = fmtText(t.btnContinue, { title: getGameDisplayName(latestGame) });
    rows.push([{ text: sysBtnText("\u25B6", contText, cfg), callback_data: "g:cont" }]);
  }

  if (cat.useCategories) {
    lines.push("");
    let catIdx = 0;
    if (played.length > 0) {
      const pTitle = t.catPlayedTitle || "Недавние";
      lines.push(`<b>${escapeHtml(pTitle)}</b> (${played.length})`);
      if (t.catPlayedDesc) lines.push(escapeHtml(t.catPlayedDesc));
      rows.push([{ text: withIcon("\u{1F552}", `${pTitle} (${played.length})`, cfg), callback_data: "g:played" }]);
      catIdx++;
    }
    const mainCategories = cat.categories.filter((c) => c.chat !== false);
    for (let i = 0; i < mainCategories.length; ++i) {
      const c = mainCategories[i];
      const count = chatGames.filter((g) => g.categories.includes(c.id)).length;
      const catIcon = c.icon || "\u{1F4C2}";
      if (catIdx > 0) lines.push("");
      lines.push(`<b>${escapeHtml(c.title)}</b> (${count})`);
      if (c.description) lines.push(escapeHtml(c.description));
      rows.push([{ text: withIcon(catIcon, `${c.title} (${count})`, cfg), callback_data: `g:cat:${c.id}` }]);
      catIdx++;
    }
    const uncat = chatGames.filter((g) => g.categories.length === 0);
    appendCatalogGamesList(uncat, completedIds, cfg, lines, rows, true);
  } else {
    if (played.length > 0) {
      const pTitle = t.catPlayedTitle || "Недавние";
      rows.push([{ text: withIcon("\u{1F552}", `${pTitle} (${played.length})`, cfg), callback_data: "g:played" }]);
    }
    lines.push("");
    appendCatalogGamesList(chatGames, completedIds, cfg, lines, rows, false);
  }

  if (userQuests.length > 0) {
    const myText = fmtText(t.btnMyGames, { count: userQuests.length });
    rows.push([{ text: withIcon("\u{1F4C1}", myText, cfg), callback_data: "g:uploads" }]);
  }
  const mainAppUrl = miniAppUrlFor(cfg);
  if (mainAppUrl) {
    rows.push([{ text: sysBtnText("\u{1F3AE}", t.btnOpenMiniApp || "Веб-плеер", cfg), web_app: { url: mainAppUrl } }]);
  }
  rows.push([{ text: sysBtnText("\u2699", t.btnSettings || "Настройки", cfg), callback_data: "g:settings" }]);

  const defaultFooter = (cfg.uploads.enabled || cfg.urlImport.enabled) ? t.defaultFooter : "";
  const footerText = cat.footer !== null ? cat.footer : defaultFooter;
  if (footerText) {
    lines.push("", `<i>${escapeHtml(footerText)}</i>`);
  }

  if (cat.links.length > 0) {
    const linkHtml = cat.links
      .map((l) => `<a href="${escapeHtmlAttr(l.url)}">${escapeHtml(l.title)}</a>`)
      .join(" · ");
    const lbl = t.catalogLinksLabel ? `${escapeHtml(t.catalogLinksLabel)} ` : "";
    lines.push(`${lbl}${linkHtml}`);
  }

  await sendMenuHtml(api, chatId, lines, rows, editMsgId);
}

async function sendPlayedMenu(api, chatId, editMsgId = 0) {
  chatInMenu.add(chatId);
  const cfg = getUserConfig(chatId);
  const t = cfg.texts;
  const played = listPlayedGames(chatId);
  const pTitle = t.catPlayedTitle || "Недавние";
  const headPrefix = cfg.ui.useEmoji ? "\u{1F552} " : "";
  const lines = [`${headPrefix}<b>${escapeHtml(pTitle)}</b>`];
  if (t.catPlayedDesc) {
    lines.push("", escapeHtml(t.catPlayedDesc));
  }
  lines.push("");

  const rows = [];
  if (played.length === 0) {
    lines.push(`<i>${escapeHtml(t.catPlayedEmpty || "Вы ещё не запускали ни одной игры.")}</i>`);
  } else {
    const doneMark = t.gameFinishedMark || "завершена";
    for (let i = 0; i < played.length; ++i) {
      const { game, finished, completed } = played[i];
      const disp = getGameDisplayName(game);
      const mark = completed ? " \u2713" : "";
      const author = game.author ? ` <i>(${escapeHtml(game.author)})</i>` : "";
      const status = finished ? ` — <i>${escapeHtml(doneMark)}</i>` : "";
      if (i > 0) lines.push("");
      lines.push(`<b>${escapeHtml(disp)}</b>${mark}${author}${status}`);
      if (game.description) {
        lines.push(escapeHtml(game.description));
      } else if (game.isUserUpload) {
        lines.push(`<i>${escapeHtml(formatQuestSourceMeta(game))}</i>`);
      }
      const btnLabel = mark ? `${disp.slice(0, 50)}${mark}` : disp.slice(0, 52);
      rows.push([{ text: withIcon("\u{1F4D6}", btnLabel, cfg), callback_data: `g:play:${game.id}` }]);
    }
  }
  rows.push([{ text: sysBtnText("\u21A9", t.btnBackToCategories, cfg), callback_data: "g:mback" }]);

  await sendMenuHtml(api, chatId, lines, rows, editMsgId);
}

async function sendSettingsMenu(api, chatId, editMsgId = 0) {
  chatInMenu.add(chatId);
  const cfg = getUserConfig(chatId);
  const t = cfg.texts;
  const onLbl = t.optOn || "Вкл";
  const offLbl = t.optOff || "Выкл";
  const titleModeLbl =
    cfg.ui.showTitleMode === "always"
      ? (t.optTitleAlways || "Всегда")
      : cfg.ui.showTitleMode === "never"
        ? (t.optTitleNever || "Выкл")
        : (t.optTitleStart || "При старте");
  const editModeLbl =
    cfg.ui.editMode === "always"
      ? (t.optEditAlways || "По переходу")
      : cfg.ui.editMode === "off"
        ? (t.optEditOff || "Выкл")
        : (t.optEditCls || "По cls");

  const headPrefix = cfg.ui.useEmoji ? "⚙ " : "";
  const lines = [`${headPrefix}<b>${escapeHtml(t.settingsTitle || "Настройки")}</b>`];
  if (t.settingsDesc) {
    lines.push("", escapeHtml(t.settingsDesc));
  }

  const rows = [
    [{ text: `${t.optEmoji || "Эмодзи"}: ${cfg.ui.useEmoji ? onLbl : offLbl}`, callback_data: "g:set:emoji" }],
    [{ text: `${t.optTitleMode || "Название игры"}: ${titleModeLbl}`, callback_data: "g:set:title" }],
    [{ text: `${t.optEditMode || "Обновлять экран"}: ${editModeLbl}`, callback_data: "g:set:cls" }],
    [{ text: `${t.optLivePause || "Паузы по таймеру"}: ${cfg.pause.enabled ? onLbl : offLbl}`, callback_data: "g:set:pause" }],
    [{ text: `${t.optSendImages || "Картинки"}: ${cfg.ui.sendImagesFromQsz ? onLbl : offLbl}`, callback_data: "g:set:img" }],
    [{ text: `${t.optEndingCard || "Сообщение о конце игры"}: ${cfg.ui.endingCard ? onLbl : offLbl}`, callback_data: "g:set:endcard" }],
    [{ text: sysBtnText("\u21A9", t.btnBackToCategories, cfg), callback_data: "g:mback" }],
  ];

  await sendMenuHtml(api, chatId, lines, rows, editMsgId);
}

async function sendCategoryMenu(api, chatId, catId, editMsgId = 0) {
  chatInMenu.add(chatId);
  const cat = loadCatalog();
  const cfg = getUserConfig(chatId);
  const t = cfg.texts;
  const category = cat.categories.find((c) => c.id === catId);
  if (!category) {
    await sendMainMenu(api, chatId, editMsgId);
    return;
  }
  const completedIds = new Set(listPlayedGames(chatId).filter((p) => p.completed).map((p) => p.game.id));
  const list = cat.games.filter((g) => (g.chat || cfg.miniApp?.enabled) && g.categories.includes(category.id));
  const headPrefix = cfg.ui.useEmoji ? `${category.icon || "\u{1F4C2}"} ` : "";
  const lines = [`${headPrefix}<b>${escapeHtml(category.title)}</b>`];
  if (category.description) {
    lines.push("", escapeHtml(category.description));
  }
  lines.push("");

  const rows = [];
  if (list.length === 0) {
    const emptyMsg = category.emptyText || t.categoryEmpty;
    lines.push(`<i>${escapeHtml(emptyMsg)}</i>`);
  } else {
    appendCatalogGamesList(list, completedIds, cfg, lines, rows, false);
  }
  if (category.footer) {
    lines.push("", `<i>${escapeHtml(category.footer)}</i>`);
  }
  rows.push([{ text: sysBtnText("\u21A9", t.btnBackToCategories, cfg), callback_data: "g:mback" }]);

  await sendMenuHtml(api, chatId, lines, rows, editMsgId);
}

/* ===================== Выполнение хода квеста ===================== */

function normalizeInventory(invRaw) {
  if (!invRaw) return { items: [], globalActions: [] };
  if (Array.isArray(invRaw)) return { items: invRaw, globalActions: [] };
  const items = Array.isArray(invRaw.items) ? invRaw.items : [];
  const globalActions = Array.isArray(invRaw.global_actions) ? invRaw.global_actions : [];
  return { items, globalActions };
}

function hasAnyInventory(inv) {
  return inv.items.length > 0 || inv.globalActions.length > 0;
}

const IMAGE_EXTS = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif"]);

function extractTurnPhotos(sess, virtualFile, qBytes, screen, cfg) {
  if (!cfg?.ui?.sendImagesFromQsz || !isArchiveExt(path.extname(virtualFile || ""))) {
    return [];
  }
  const imgs = Array.isArray(screen?.images) ? screen.images : [];
  if (imgs.length === 0 || cfg.ui.maxImagesPerTurn <= 0) return [];
  const photos = [];
  for (const imgPath of imgs) {
    if (photos.length >= cfg.ui.maxImagesPerTurn) break;
    const ext = path.extname(String(imgPath || "")).toLowerCase();
    if (!IMAGE_EXTS.has(ext)) continue;
    try {
      const bytes = sess.extractQszAsset(qBytes, imgPath);
      if (bytes && bytes.length > 0 && bytes.length <= cfg.ui.maxPhotoBytes) {
        photos.push({ name: path.basename(imgPath), bytes });
      }
    } catch {
      /* ignore missing/unreadable image */
    }
  }
  return photos;
}

function primaryScreenLoc(screen) {
  if (!screen) return "";
  const v = Array.isArray(screen.visited_locs) ? screen.visited_locs : [];
  if (v.length > 0 && v[v.length - 1]) return String(v[v.length - 1]);
  return String(screen.current_loc || "");
}

function questSourceKind(game) {
  if (game?.isUserUpload) return game.sourceUrl ? "url" : "upload";
  return "catalog";
}

async function runQuestStep(api, chatId, game, op, user = null) {
  const tStart = Date.now();
  const cfg = getUserConfig(chatId);
  const core = await getCore();
  const pkg = await loadQuestPackageForGame(api, game, cfg);
  const qBytes = pkg.bytes;
  const virtualFile = pkg.virtualFile;
  const questSha = pkg.sha256 || sha256Hex(qBytes);
  const saveRow = stGetSave.get(chatId, game.id);
  const curTurn = Number(saveRow?.turn) || 0;
  const prevSavedScreen = parseScreenJson(saveRow?.screen_json);
  const locFrom = primaryScreenLoc(prevSavedScreen);
  let runId = Number(saveRow?.audit_run_id) || 0;
  const slots = op.kind === "restart" ? [] : stGetSlots.all(chatId, game.id);

  const stepSeed = (Date.now() ^ (chatId & 0x7fffffff)) >>> 0;
  const wantLivePause = Boolean(cfg.pause.enabled && !cfg.engine.autoSkipPause);
  const sess = core.createSession({
    maxSteps: cfg.engine.maxSteps,
    autoSkipPause: !wantLivePause,
    seed: stepSeed,
  });

  const recordStale = (reason, arg = "") => {
    if (runId > 0) {
      audit.recordStep({
        chatId,
        user,
        game,
        runId,
        questSha256: questSha,
        turn: curTurn,
        eventType: "stale",
        locFrom,
        locTo: locFrom,
        actionText: reason,
        actionArg: String(arg || op.kind || ""),
        vmState: prevSavedScreen?.state || "",
        latencyMs: Date.now() - tStart,
      });
    }
  };

  try {
    const loaded = sess.loadQuest(virtualFile, qBytes);
    if (!loaded.ok) {
      throw new Error(`Не удалось загрузить квест ${game.file}: ${loaded.error}`);
    }

    if (saveRow?.gss_blob && saveRow.gss_blob.length > 0) {
      sess.loadGss(saveRow.gss_blob);
    }
    for (const s of slots) {
      if (s.slot_blob && s.slot_blob.length > 0) {
        sess.setSlot(s.slot, s.slot_blob);
      }
    }

    let screen = null;
    let nextTurn = curTurn;
    const needFreshStart = op.kind === "restart" || !saveRow?.state_blob;

    let isFreshStart = false;
    let evType = op.kind;
    let actionText = "";
    let actionArg = "";
    const t = cfg.texts;

    if (needFreshStart) {
      isFreshStart = true;
      evType = op.kind === "restart" ? "restart" : "start";
      if (op.kind === "restart") {
        stDeleteSlots.run(chatId, game.id);
      }
      const startRes = sess.start();
      if (!startRes.ok) throw new Error("Не удалось запустить квест");
      screen = startRes.screen;
      nextTurn = curTurn + 1;
    } else {
      if (typeof op.turn === "number" && op.turn !== curTurn) {
        recordStale("stale_turn", `${op.kind}:${op.turn}!=${curTurn}`);
        return { staleAction: true, message: t.staleButton };
      }
      const restored = sess.loadState(saveRow.state_blob, true);
      if (!restored.ok) {
        isFreshStart = true;
        evType = "restart";
        actionText = "state_restore_fallback";
        const startRes = sess.start();
        if (!startRes.ok) throw new Error("Не удалось перезапустить квест");
        screen = startRes.screen;
        nextTurn = curTurn + 1;
      } else {
        screen = restored.screen;
        if (op.kind === "a") {
          const hitLnk = (screen?.links || []).find((l) => l.action_id === op.actionId);
          actionText = hitLnk?.text || "";
          actionArg = op.actionId || "";
          evType = "link";
          const actRes = sess.action(op.actionId, actionText);
          if (!actRes.ok) {
            recordStale("stale_link", op.actionId);
            return { staleAction: true, message: t.staleLink };
          }
          screen = actRes.screen;
          nextTurn = curTurn + 1;
        } else if (op.kind === "b") {
          const btn = screen?.buttons?.[op.idx];
          if (!btn || !btn.action_id) {
            recordStale("stale_btn", op.idx);
            return { staleAction: true, message: t.staleButton };
          }
          actionText = btn.text || "";
          actionArg = String(op.idx);
          evType = "btn";
          const actRes = sess.action(btn.action_id, btn.text);
          if (!actRes.ok) {
            recordStale("btn_unavail", op.idx);
            return { staleAction: true, message: t.actionUnavailable };
          }
          screen = actRes.screen;
          nextTurn = curTurn + 1;
        } else if (op.kind === "l") {
          const lnk = screen?.links?.[op.idx];
          if (!lnk || !lnk.action_id) {
            recordStale("stale_link_idx", op.idx);
            return { staleAction: true, message: t.staleLink };
          }
          actionText = lnk.text || "";
          actionArg = String(op.idx);
          evType = "link";
          const actRes = sess.action(lnk.action_id, lnk.text);
          if (!actRes.ok) {
            recordStale("link_unavail", op.idx);
            return { staleAction: true, message: t.staleLink };
          }
          screen = actRes.screen;
          nextTurn = curTurn + 1;
        } else if (op.kind === "m") {
          const item = screen?.menu_items?.[op.idx];
          if (!item || !item.action_id) {
            recordStale("stale_menu", op.idx);
            return { staleAction: true, message: t.staleMenuItem };
          }
          actionText = item.text || "";
          actionArg = String(op.idx);
          evType = "menu";
          const actRes = sess.action(item.action_id, item.text);
          if (!actRes.ok) {
            recordStale("menu_unavail", op.idx);
            return { staleAction: true, message: t.menuItemUnavailable };
          }
          screen = actRes.screen;
          nextTurn = curTurn + 1;
        } else if (op.kind === "mcancel") {
          evType = "mcancel";
          screen = sess.cancelMenu().screen;
          nextTurn = curTurn + 1;
        } else if (op.kind === "continue") {
          if (screen?.state !== "pause") {
            recordStale("pause_finished");
            return { staleAction: true, message: t.pauseFinished };
          }
          let prevScr = screen;
          try {
            if (saveRow?.screen_json) prevScr = JSON.parse(saveRow.screen_json) || screen;
          } catch {
            /* fallback to restored screen */
          }
          const contRes = sess.continuePause();
          if (!contRes.ok || !contRes.screen) {
            recordStale("pause_finished");
            return { staleAction: true, message: t.pauseFinished };
          }
          evType = "pause";
          screen = mergeScreenAfterPause(prevScr, contRes.screen);
          nextTurn = curTurn + 1;
        } else if (op.kind === "anykey") {
          const kc = typeof op.keyCode === "number" && op.keyCode > 0 ? op.keyCode : 13;
          evType = "anykey";
          actionArg = String(kc);
          screen = sess.anykey(kc).screen;
          nextTurn = curTurn + 1;
        } else if (op.kind === "input") {
          evType = "input";
          const rawIn = String(op.text || "");
          const logIn = cfg.audit?.logInputText !== false && !game.isUserUpload;
          actionText = logIn ? rawIn : "";
          actionArg = logIn ? rawIn : `[len:${rawIn.length}]`;
          screen = sess.input(rawIn, true).screen;
          nextTurn = curTurn + 1;
        } else if (op.kind === "invuse") {
          evType = "inv";
          actionArg = String(op.labelIdx);
          const invRes = sess.invUse(op.labelIdx);
          if (!invRes.ok) {
            recordStale("inv_unavail", op.labelIdx);
            return { staleAction: true, message: t.invUnavailable };
          }
          screen = invRes.screen;
          nextTurn = curTurn + 1;
        } else if (op.kind === "inventory") {
          const inv = normalizeInventory(sess.inventory());
          return { screen, inv, turn: curTurn, onlyInventory: true };
        }
      }
    }

    if (wantLivePause && op.kind !== "resume") {
      screen = skipShortPausesInSession(sess, screen, cfg.pause.minPauseMs);
    }

    const inv = normalizeInventory(sess.inventory());
    const photos = op.kind === "resume" ? [] : extractTurnPhotos(sess, virtualFile, qBytes, screen, cfg);
    const newState = sess.saveState("");
    const newGss = sess.saveGss();
    const dirtySlots = sess.getDirtySlots();
    const now = Date.now();
    const screenJsonStr = JSON.stringify(screen || null);
    const ending = detectScreenEnding(game, screen);

    if (isFreshStart || runId <= 0) {
      runId = audit.startRun({
        chatId,
        user,
        game,
        questSha256: questSha,
        virtualFile,
        bytes: qBytes,
        source: questSourceKind(game),
        engineVer: typeof core.version === "function" ? core.version() : "",
        seed: stepSeed,
        ts: now,
      });
    } else {
      audit.ensureVersion(game, questSha, virtualFile, qBytes);
    }

    if (ending) {
      stClearActive.run(chatId, game.id);
    } else {
      stSetActive.run(chatId, game.id, now);
    }
    if (game.isUserUpload) {
      uploads.touchUserQuest(chatId, game.id);
    }
    stUpsertSave.run(
      chatId,
      game.id,
      newState ? Buffer.from(newState) : null,
      newGss ? Buffer.from(newGss) : (saveRow?.gss_blob || null),
      screenJsonStr,
      nextTurn,
      now,
      runId,
      questSha,
      ending ? 1 : 0
    );
    for (const ds of dirtySlots) {
      stUpsertSlot.run(chatId, game.id, ds.slot, Buffer.from(ds.data));
    }

    const vmError = Array.isArray(screen?.errors) && screen.errors.length > 0
      ? screen.errors.join(" | ").slice(0, 500)
      : "";
    const locTo = primaryScreenLoc(screen);
    if (op.kind !== "resume" || isFreshStart) {
      audit.recordStep({
        ts: now,
        chatId,
        user,
        game,
        runId,
        questSha256: questSha,
        turn: nextTurn,
        eventType: evType,
        locFrom: isFreshStart ? "" : locFrom,
        locTo,
        visitedLocs: Array.isArray(screen?.visited_locs) ? screen.visited_locs : [],
        actionText,
        actionArg,
        vmState: screen?.state || "",
        vmError,
        endingKind: ending?.source || "",
        endingLoc: ending?.label || (ending ? locTo : ""),
        latencyMs: Date.now() - tStart,
        snapshot: vmError
          ? { reason: "vm_error", stateBlob: newState, gssBlob: newGss || saveRow?.gss_blob || null, screenJson: screenJsonStr }
          : null,
      });
    }

    return {
      screen,
      inv,
      turn: nextTurn,
      photos,
      ending,
      prevMsgId: Number(saveRow?.last_msg_id) || 0,
      isFreshStart,
      onlyInventory: false,
      staleAction: false,
    };
  } finally {
    sess.destroy();
  }
}

function mergeScreenAfterPause(prevScr, nextScr) {
  if (!nextScr || nextScr.cleared || !prevScr) return nextScr;
  const prevSegs = Array.isArray(prevScr.segments) ? prevScr.segments : [];
  const nextSegs = Array.isArray(nextScr.segments) ? nextScr.segments : [];
  nextScr.segments = prevSegs.length > 0 ? [...prevSegs, ...nextSegs] : nextSegs;
  nextScr.text = String(prevScr.text || "") + String(nextScr.text || "");
  if (prevScr.cleared) nextScr.cleared = true;
  if (prevScr.truncated) nextScr.truncated = true;
  return nextScr;
}

function skipShortPausesInSession(sess, screen, minPauseMs) {
  let cur = screen;
  const threshold = Math.max(0, Number(minPauseMs) || 0);
  for (let i = 0; i < 32 && cur?.state === "pause"; ++i) {
    const pms = Number(cur.pause_ms) || 0;
    if (pms >= threshold) break;
    const contRes = sess.continuePause();
    if (!contRes.ok || !contRes.screen) break;
    cur = mergeScreenAfterPause(cur, contRes.screen);
  }
  return cur;
}

async function sendInventoryView(api, chatId, game, inv, editMsgId = 0) {
  const cfg = getUserConfig(chatId);
  const t = cfg.texts;
  const invMeta = getGameMetaTitle(game, null);
  const invHeading = invMeta
    ? fmtText(t.inventoryTitle, { title: invMeta })
    : (t.inventoryTitlePlain || "Инвентарь");
  const headPrefix = cfg.ui.useEmoji ? "🎒 " : "";
  const lines = [`${headPrefix}<b>${escapeHtml(invHeading)}</b>`, ""];
  const rows = [];

  if (inv.items.length === 0) {
    lines.push(`<i>${escapeHtml(t.inventoryEmpty)}</i>`);
  } else {
    for (const it of inv.items) {
      const disp = it.display_name || it.name || "Предмет";
      const name = escapeHtml(disp);
      const amt = Number(it.amount ?? it.count ?? 1);
      const showQty = amt > 1 && !String(disp).includes(`(${amt})`);
      const qty = showQty ? ` ×${amt}` : "";
      lines.push(`${name}${qty}`);
      const acts = Array.isArray(it.actions) ? it.actions : [];
      for (const a of acts) {
        if (typeof a.label_idx === "number" && a.label_idx >= 0) {
          const actLabel = a.name || a.caption || "";
          const label = actLabel ? `${disp}: ${actLabel}` : `${disp}`;
          rows.push([{ text: label.slice(0, 60), callback_data: `g:invuse:${a.label_idx}` }]);
        }
      }
    }
  }

  for (const ga of inv.globalActions) {
    if (typeof ga.label_idx === "number" && ga.label_idx >= 0) {
      const gaLabel = ga.name || ga.caption || "Действие";
      rows.push([{ text: String(gaLabel).slice(0, 60), callback_data: `g:invuse:${ga.label_idx}` }]);
    }
  }

  rows.push([{ text: sysBtnText("\u21A9", t.btnBackToGame, cfg), callback_data: "g:back" }]);
  const html = lines.join("\n");
  const kb = { inline_keyboard: rows };
  if (editMsgId > 0) {
    await editOrSendHtmlWithKeyboard(api, chatId, html, kb, editMsgId, { disablePreview: true });
  } else {
    await sendHtmlWithKeyboard(api, chatId, html, kb, { disablePreview: true });
  }
}

const activePauses = new Map();
const pendingEndingCards = new Map();

function cancelChatPause(chatId) {
  const entry = activePauses.get(chatId);
  if (!entry) return;
  if (entry.animTimer) clearInterval(entry.animTimer);
  if (entry.endTimer) clearTimeout(entry.endTimer);
  activePauses.delete(chatId);
}

function cancelChatEndingCard(chatId) {
  const entry = pendingEndingCards.get(chatId);
  if (!entry) return;
  if (entry.timer) clearTimeout(entry.timer);
  pendingEndingCards.delete(chatId);
}

async function scheduleEndingCardIfNeeded(api, chatId, game, turn, ending, immediate = false) {
  cancelChatEndingCard(chatId);
  if (!game || !ending) return;
  const cfg = getUserConfig(chatId);
  if (!cfg?.ui?.endingCard) return;

  const sendCard = async () => {
    const freshCfg = getUserConfig(chatId);
    if (!freshCfg?.ui?.endingCard || chatInMenu.has(chatId) || isChatRateLimited(chatId)) return;
    const saveRow = stGetSave.get(chatId, game.id);
    if (!saveRow || Number(saveRow.turn) !== turn) return;
    const nextGame = resolveNextCycleGame(game, ending);
    const card = buildEndingCard(game, ending, nextGame, freshCfg);
    await sendHtmlWithKeyboard(api, chatId, card.html, card.replyMarkup, { disablePreview: true });
  };

  const delayMs = immediate ? 0 : Math.max(0, Number(cfg.ui.endingCardDelayMs) || 0);
  if (delayMs <= 0) {
    await sendCard();
    return;
  }

  const entry = { questId: game.id, turn, timer: null };
  pendingEndingCards.set(chatId, entry);
  entry.timer = setTimeout(() => {
    withChatLock(chatId, async () => {
      if (pendingEndingCards.get(chatId) !== entry) return;
      pendingEndingCards.delete(chatId);
      try {
        await sendCard();
      } catch (err) {
        if (!isRateLimitErr(err)) {
          console.error("[playqst-bot] ending card error:", err?.message || err);
        }
      }
    });
  }, delayMs);
  if (typeof entry.timer.unref === "function") entry.timer.unref();
}

function schedulePauseIfNeeded(api, chatId, game, screen, turn, msgId, autoPauseDepth = 0, hasInventory = false) {
  cancelChatPause(chatId);
  const cfg = getUserConfig(chatId);
  if (!cfg.pause.enabled || cfg.engine.autoSkipPause) return;
  if (screen?.state !== "pause" || !msgId || msgId <= 0) return;
  if (autoPauseDepth >= cfg.pause.maxAutoPausesPerTurn) return;
  if (isChatRateLimited(chatId)) return;

  const rawMs = Number(screen.pause_ms) || 0;
  const delayMs = Math.max(cfg.pause.minPauseMs, Math.min(rawMs, cfg.pause.maxPauseMs));

  const entry = {
    questId: game.id,
    turn,
    msgId,
    frameIdx: 0,
    animTimer: null,
    endTimer: null,
  };
  activePauses.set(chatId, entry);

  const animStep = Math.max(1000, cfg.pause.animIntervalMs);
  if (cfg.pause.animateClock && cfg.ui.useEmoji && delayMs >= animStep + 500) {
    entry.animTimer = setInterval(() => {
      if (activePauses.get(chatId) !== entry || isChatRateLimited(chatId)) {
        if (entry.animTimer) {
          clearInterval(entry.animTimer);
          entry.animTimer = null;
        }
        return;
      }
      entry.frameIdx = (entry.frameIdx + 1) % CLOCK_FRAMES.length;
      const kb = buildGameKeyboard(screen, hasInventory, turn, CLOCK_FRAMES[entry.frameIdx], getUserConfig(chatId));
      api.editMessageReplyMarkup({
        chat_id: chatId,
        message_id: msgId,
        reply_markup: kb,
      }).catch((err) => {
        if (isNotModifiedErr(err)) return;
        if (isRateLimitErr(err)) markChatRateLimited(chatId, err.retryAfter);
        if (entry.animTimer) {
          clearInterval(entry.animTimer);
          entry.animTimer = null;
        }
      });
    }, animStep);
    if (typeof entry.animTimer.unref === "function") entry.animTimer.unref();
  }

  entry.endTimer = setTimeout(() => {
    withChatLock(chatId, async () => {
      if (activePauses.get(chatId) !== entry) return;
      cancelChatPause(chatId);
      if (isChatRateLimited(chatId)) return;

      const activeRow = stGetActive.get(chatId);
      if (!activeRow || activeRow.quest_id !== entry.questId) return;
      const saveRow = stGetSave.get(chatId, entry.questId);
      if (!saveRow || Number(saveRow.turn) !== entry.turn) return;
      const curGame = resolveGame(chatId, entry.questId);
      if (!curGame) return;

      try {
        await executeAndReply(
          api,
          chatId,
          curGame,
          { kind: "continue", turn: entry.turn },
          { editMsgId: entry.msgId, forceEdit: true, autoPauseDepth: autoPauseDepth + 1 }
        );
      } catch (err) {
        if (!isRateLimitErr(err)) {
          console.error("[playqst-bot] pause timer error:", err?.message || err);
        }
      }
    });
  }, delayMs);
  if (typeof entry.endTimer.unref === "function") entry.endTimer.unref();
}

function shouldShowGameTitle(cfg, isStartScreen) {
  const mode = cfg?.ui?.showTitleMode || "start";
  if (mode === "always") return true;
  if (mode === "never") return false;
  return Boolean(isStartScreen);
}

async function sendScreenOutput(api, chatId, metaTitle, screen, inv, turn, photos = [], editMsgId = 0, showTitle = true, game = null, knownEnding = undefined) {
  const cfg = getUserConfig(chatId);
  const hasPhotos = Array.isArray(photos) && photos.length > 0;
  for (const p of photos || []) {
    try {
      if (typeof api.sendPhotoBytes === "function") {
        await api.sendPhotoBytes(chatId, p.name, p.bytes);
      }
    } catch (err) {
      console.warn("[playqst-bot] sendPhotoBytes failed:", err?.message || err);
    }
  }
  const ending = knownEnding !== undefined ? knownEnding : detectScreenEnding(game, screen);
  const useEndingCard = Boolean(ending && cfg.ui.endingCard);
  const nextGame = useEndingCard ? null : resolveNextCycleGame(game, ending);
  const html = renderScreenHtml(metaTitle, screen, cfg, showTitle);
  const truncText = cfg.texts.chatMessagesTruncated || "(Показана часть текста — полный экран доступен в веб-плеере.)";
  const splitRes = splitHtmlChunks(html, cfg.ui.maxMessageChars, cfg.ui.maxMessagesPerTurn, `<i>${escapeHtml(truncText)}</i>`);
  let kb = buildGameKeyboard(screen, !ending && hasAnyInventory(inv), turn, CLOCK_FRAMES[0], cfg, nextGame, {
    omitNav: useEndingCard,
    restartGameId: ending && game?.id ? game.id : "",
  });
  if (splitRes.clamped) {
    const appUrl = miniAppUrlFor(cfg, game?.id || "");
    if (appUrl) {
      const appBtn = [{ text: sysBtnText("\u{1F3AE}", cfg.texts.btnOpenMiniApp || "Веб-плеер", cfg), web_app: { url: appUrl } }];
      if (kb?.inline_keyboard) kb.inline_keyboard.push(appBtn);
      else kb = { inline_keyboard: [appBtn] };
    }
  }
  const hasExtUrl = Array.isArray(screen?.segments) && screen.segments.some((sg) => Boolean(sg?.url));
  const sendOpts = {
    ...(hasExtUrl ? { disablePreview: true } : {}),
    chunks: splitRes.chunks,
  };
  if (!hasPhotos && editMsgId > 0) {
    return editOrSendHtmlWithKeyboard(api, chatId, html, kb, editMsgId, sendOpts);
  }
  return sendHtmlWithKeyboard(api, chatId, html, kb, sendOpts);
}

async function executeAndReply(api, chatId, game, op, opts = {}) {
  const cfg = getUserConfig(chatId);
  const res = await runQuestStep(api, chatId, game, op, opts.user || null);
  if (res.staleAction) {
    if (typeof opts.answerCb === "function") {
      await opts.answerCb(res.message || cfg.texts.staleButton);
    }
    return res;
  }
  chatInMenu.delete(chatId);
  cancelChatEndingCard(chatId);
  if (typeof opts.answerCb === "function") {
    void opts.answerCb();
  }
  if (res.onlyInventory) {
    const invEditId = cfg.ui.editMode === "always" ? (opts.editMsgId || 0) : 0;
    await sendInventoryView(api, chatId, game, res.inv, invEditId);
    return res;
  }
  const hasEditId = (opts.editMsgId || 0) > 0;
  const wantEdit = Boolean(
    opts.forceEdit ||
    (hasEditId && (cfg.ui.editMode === "always" || (cfg.ui.editMode === "cls" && res.screen?.cleared)))
  );
  const targetMsgId = wantEdit ? (opts.editMsgId || res.prevMsgId || 0) : 0;
  const isStartScreen = Boolean(op.kind === "restart" || op.kind === "resume" || res.isFreshStart);
  const metaTitle = getGameMetaTitle(game, res.screen);
  const showTitle = shouldShowGameTitle(cfg, isStartScreen);
  const sentMsgId = await sendScreenOutput(
    api,
    chatId,
    metaTitle,
    res.screen,
    res.inv,
    res.turn,
    res.photos,
    targetMsgId,
    showTitle,
    game,
    res.ending
  );
  if (sentMsgId > 0) {
    stSetLastMsgId.run(sentMsgId, chatId, game.id);
  }
  if (res.screen?.state === "pause") {
    schedulePauseIfNeeded(api, chatId, game, res.screen, res.turn, sentMsgId, opts.autoPauseDepth || 0, hasAnyInventory(res.inv));
  } else if (res.ending) {
    await scheduleEndingCardIfNeeded(api, chatId, game, res.turn, res.ending, op.kind === "resume");
  }
  return res;
}

const pendingUrlChoices = new Map();
const URL_PICKER_TTL_MS = 15 * 60 * 1000;

function setPendingUrlChoices(chatId, pageHost, items) {
  pendingUrlChoices.set(chatId, {
    pageHost,
    items,
    expiresAt: Date.now() + URL_PICKER_TTL_MS,
  });
}

function getPendingUrlChoices(chatId) {
  const rec = pendingUrlChoices.get(chatId);
  if (!rec) return null;
  if (Date.now() > rec.expiresAt) {
    pendingUrlChoices.delete(chatId);
    return null;
  }
  return rec;
}

function formatQuestSourceMeta(q) {
  const parts = [];
  if (q.sourceUrl) {
    try {
      parts.push(new URL(q.sourceUrl).hostname);
    } catch {
      parts.push(q.origName);
    }
  } else if (q.origName) {
    parts.push(q.origName);
  }
  parts.push(formatBytes(q.sizeBytes));
  return parts.join(" · ");
}

async function sendUserUploadsMenu(api, chatId, editMsgId = 0) {
  chatInMenu.add(chatId);
  const cfg = getUserConfig(chatId);
  const t = cfg.texts;
  const list = uploads.listUserQuests(chatId);
  const headPrefix = cfg.ui.useEmoji ? "📁 " : "";
  const titleText = fmtText(t.myGamesTitle, { count: list.length, max: cfg.uploads.maxFilesPerUser });
  const lines = [`${headPrefix}<b>${escapeHtml(titleText)}</b>`, ""];
  const rows = [];
  if (list.length === 0) {
    lines.push(`<i>${escapeHtml(t.myGamesEmpty)}</i>`);
  } else {
    const delBtnText = cfg.ui.useEmoji ? "\u{1F5D1}" : sysBtnText("", t.btnDelete || "Удалить", cfg);
    for (let i = 0; i < list.length; ++i) {
      const q = list[i];
      const disp = getGameDisplayName(q);
      if (i > 0) lines.push("");
      lines.push(`<b>${escapeHtml(disp)}</b>`);
      lines.push(`<i>${escapeHtml(formatQuestSourceMeta(q))}</i>`);
      rows.push([
        { text: withIcon("\u{1F4D6}", disp.slice(0, 42), cfg), callback_data: `g:play:${q.id}` },
        { text: delBtnText, callback_data: `g:udel:${q.id}` },
      ]);
    }
    lines.push("", `<i>${escapeHtml(t.myGamesFooter)}</i>`);
  }
  rows.push([{ text: sysBtnText("\u21A9", t.btnBackToCategories, cfg), callback_data: "g:mback" }]);
  await sendMenuHtml(api, chatId, lines, rows, editMsgId);
}

async function importQuestBytes(api, chatId, { origName, ext, rawBytes, tgFileId = "", sourceUrl = "", resumeIfUnchanged = false, user = null }) {
  const cfg = getUserConfig(chatId);
  const t = cfg.texts;
  const cleanName = path.basename(String(origName || "quest.qst"));
  const rawExt = String(ext || path.extname(cleanName) || ".qst").toLowerCase();

  const existing = uploads.findUserQuestByName(chatId, cleanName);
  const quota = uploads.getUserQuotaStats(chatId, existing?.id || null);
  if (!existing && quota.count >= cfg.uploads.maxFilesPerUser) {
    await api.sendMessage({
      chat_id: chatId,
      text: fmtText(t.maxFilesReached, { max: cfg.uploads.maxFilesPerUser }),
      reply_markup: {
        inline_keyboard: [[{ text: withIcon("📁", fmtText(t.btnMyGames, { count: quota.count }), cfg), callback_data: "g:uploads" }]],
      },
    });
    return;
  }

  let questBytes = rawBytes;
  let storeExt = rawExt;
  let virtualName = toVirtualQuestName(cleanName, rawExt);

  if (needsArchiveConversion(rawExt)) {
    const conv = await convertArchiveToQuestBytes(rawBytes, cleanName, rawExt, cfg);
    questBytes = conv.bytes;
    storeExt = conv.ext;
    virtualName = conv.virtualName;
  }

  if (resumeIfUnchanged && existing && existing.sha256 === sha256Hex(questBytes)) {
    const existingSave = stGetSave.get(chatId, existing.id);
    if (existingSave?.state_blob) {
      await executeAndReply(api, chatId, existing, { kind: "resume" }, { editMsgId: 0 });
      return;
    }
  }

  if (cfg.uploads.maxTotalBytesPerUser > 0 &&
      quota.totalBytes + questBytes.length > cfg.uploads.maxTotalBytesPerUser) {
    await api.sendMessage({
      chat_id: chatId,
      text: fmtText(t.maxTotalBytesReached, { max: formatBytes(cfg.uploads.maxTotalBytesPerUser) }),
      reply_markup: {
        inline_keyboard: [[{ text: withIcon("📁", fmtText(t.btnMyGames, { count: quota.count }), cfg), callback_data: "g:uploads" }]],
      },
    });
    return;
  }

  const core = await getCore();
  let startScreen = null;
  let initInv = { items: [], globalActions: [] };
  let initPhotos = [];
  let initState = null;
  let initGss = null;
  let initDirtySlots = [];

  async function tryDryRun(vName, bytesBuf) {
    const wantLivePause = Boolean(cfg.pause.enabled && !cfg.engine.autoSkipPause);
    const drySeed = (Date.now() ^ (chatId & 0x7fffffff)) >>> 0;
    const sess = core.createSession({
      maxSteps: cfg.engine.maxSteps,
      autoSkipPause: !wantLivePause,
      seed: drySeed,
    });
    try {
      const ld = sess.loadQuest(vName, bytesBuf);
      if (!ld.ok) return { ok: false, error: ld.error || "файл повреждён или не является квестом URQL" };
      const st = sess.start();
      if (!st.ok || !st.screen) return { ok: false, error: "квест не удалось запустить" };
      const scr = wantLivePause
        ? skipShortPausesInSession(sess, st.screen, cfg.pause.minPauseMs)
        : st.screen;
      return {
        ok: true,
        seed: drySeed,
        screen: scr,
        inv: normalizeInventory(sess.inventory()),
        photos: extractTurnPhotos(sess, vName, bytesBuf, scr, cfg),
        state: sess.saveState(""),
        gss: sess.saveGss(),
        dirtySlots: sess.getDirtySlots(),
      };
    } finally {
      sess.destroy();
    }
  }

  let dry = await tryDryRun(virtualName, questBytes);
  if (!dry.ok && rawExt === ".zip") {
    try {
      const conv = await convertArchiveToQuestBytes(rawBytes, cleanName, ".zip", cfg);
      const retry = await tryDryRun(conv.virtualName, conv.bytes);
      if (retry.ok) {
        questBytes = conv.bytes;
        storeExt = conv.ext;
        virtualName = conv.virtualName;
        dry = retry;
      }
    } catch {
      /* keep original dry-run error */
    }
  }

  if (!dry.ok) {
    const warnMsg = fmtText(t.questUnreadable, { name: cleanName, error: dry.error });
    await api.sendMessage({
      chat_id: chatId,
      text: withIcon("⚠️", warnMsg, cfg),
    });
    return;
  }

  startScreen = dry.screen;
  initInv = dry.inv;
  initPhotos = dry.photos;
  initState = dry.state;
  initGss = dry.gss;
  initDirtySlots = dry.dirtySlots;

  const metaTitle = (startScreen?.title || "").trim();
  const savedGame = uploads.saveUploadedQuest({
    chatId,
    origName: cleanName,
    title: metaTitle,
    ext: storeExt,
    bytes: questBytes,
    tgFileId,
    sourceUrl,
    existingQuest: existing,
    cfg,
  });

  const existingSave = existing ? stGetSave.get(chatId, existing.id) : null;
  if (existing && existingSave?.state_blob) {
    const updText = fmtText(t.gameUpdated, {
      title: `<b>${escapeHtml(getGameDisplayName(savedGame))}</b>`,
      size: formatBytes(questBytes.length),
    });
    const docPrefix = cfg.ui.useEmoji ? "📄 " : "";
    await api.sendMessage({
      chat_id: chatId,
      text: `${docPrefix}${updText}`,
      parse_mode: "HTML",
      reply_markup: {
        inline_keyboard: [
          [{ text: sysBtnText("\u25B6", t.btnContinueSave, cfg), callback_data: `g:play:${savedGame.id}` }],
          [{ text: sysBtnText("\u{1F504}", t.btnStartOver, cfg), callback_data: `g:urest:${savedGame.id}` }],
        ],
      },
    });
    return;
  }

  const now = Date.now();
  const initialTurn = 1;
  const initScreenJson = JSON.stringify(startScreen || null);
  const initEnding = detectScreenEnding(savedGame, startScreen);
  const initRunId = audit.startRun({
    chatId,
    user,
    game: savedGame,
    questSha256: savedGame.sha256,
    virtualFile: virtualName,
    bytes: questBytes,
    source: sourceUrl ? "url" : "upload",
    engineVer: typeof core.version === "function" ? core.version() : "",
    seed: dry.seed || ((now ^ (chatId & 0x7fffffff)) >>> 0),
    ts: now,
  });
  chatInMenu.delete(chatId);
  stDeleteSlots.run(chatId, savedGame.id);
  if (initEnding) {
    stClearActive.run(chatId, savedGame.id);
  } else {
    stSetActive.run(chatId, savedGame.id, now);
  }
  stUpsertSave.run(
    chatId,
    savedGame.id,
    initState ? Buffer.from(initState) : null,
    initGss ? Buffer.from(initGss) : null,
    initScreenJson,
    initialTurn,
    now,
    initRunId,
    savedGame.sha256 || "",
    initEnding ? 1 : 0
  );
  for (const ds of initDirtySlots) {
    stUpsertSlot.run(chatId, savedGame.id, ds.slot, Buffer.from(ds.data));
  }
  const initVmErr = Array.isArray(startScreen?.errors) && startScreen.errors.length > 0
    ? startScreen.errors.join(" | ").slice(0, 500)
    : "";
  const initLoc = primaryScreenLoc(startScreen);
  audit.recordStep({
    ts: now,
    chatId,
    user,
    game: savedGame,
    runId: initRunId,
    questSha256: savedGame.sha256 || "",
    turn: initialTurn,
    eventType: "start",
    locFrom: "",
    locTo: initLoc,
    visitedLocs: Array.isArray(startScreen?.visited_locs) ? startScreen.visited_locs : [],
    vmState: startScreen?.state || "",
    vmError: initVmErr,
    endingKind: initEnding?.source || "",
    endingLoc: initEnding?.label || (initEnding ? initLoc : ""),
    snapshot: initVmErr
      ? { reason: "vm_error", stateBlob: initState, gssBlob: initGss, screenJson: initScreenJson }
      : null,
  });

  const showTitle = shouldShowGameTitle(cfg, true);
  const sentMsgId = await sendScreenOutput(api, chatId, metaTitle, startScreen, initInv, initialTurn, initPhotos, 0, showTitle, savedGame, initEnding);
  if (sentMsgId > 0) {
    stSetLastMsgId.run(sentMsgId, chatId, savedGame.id);
  }
  if (startScreen?.state === "pause") {
    schedulePauseIfNeeded(api, chatId, savedGame, startScreen, initialTurn, sentMsgId, 0, hasAnyInventory(initInv));
  } else if (initEnding) {
    await scheduleEndingCardIfNeeded(api, chatId, savedGame, initialTurn, initEnding, false);
  }
}

async function handleDocumentUpload(api, chatId, doc, user = null) {
  const cfg = getUserConfig(chatId);
  const t = cfg.texts;
  if (!cfg.uploads.enabled) {
    await api.sendMessage({ chat_id: chatId, text: t.uploadsDisabled });
    return;
  }

  const origName = path.basename(String(doc.file_name || "quest.qst"));
  const ext = path.extname(origName).toLowerCase();
  if (!cfg.uploads.allowedExtensions.includes(ext)) {
    const allowedStr = cfg.uploads.allowedExtensions.join(", ");
    await api.sendMessage({
      chat_id: chatId,
      text: fmtText(t.unsupportedFormat, { ext: ext || "без расширения", allowed: allowedStr }),
    });
    return;
  }

  if (typeof doc.file_size === "number" && doc.file_size > cfg.uploads.maxFileBytes) {
    await api.sendMessage({
      chat_id: chatId,
      text: fmtText(t.fileTooLarge, { size: formatBytes(doc.file_size), max: formatBytes(cfg.uploads.maxFileBytes) }),
    });
    return;
  }

  let dl;
  try {
    dl = await api.downloadFile(doc.file_id, cfg.uploads.maxFileBytes);
  } catch (err) {
    if (err?.code === "FILE_TOO_LARGE") {
      await api.sendMessage({
        chat_id: chatId,
        text: fmtText(t.fileExceedsLimit, { max: formatBytes(cfg.uploads.maxFileBytes) }),
      });
      return;
    }
    throw err;
  }

  if (!dl?.bytes || dl.bytes.length === 0) {
    await api.sendMessage({ chat_id: chatId, text: t.fileEmpty });
    return;
  }

  await importQuestBytes(api, chatId, {
    origName,
    ext,
    rawBytes: dl.bytes,
    tgFileId: doc.file_id,
    sourceUrl: "",
    user,
  });
}

async function handleUrlImport(api, chatId, rawUrl, allowPageScan = true, opts = {}) {
  const cfg = getUserConfig(chatId);
  const t = cfg.texts;
  if (!cfg.urlImport.enabled) {
    await api.sendMessage({ chat_id: chatId, text: t.urlImportDisabled });
    return;
  }

  const fetched = await fetchSafeUrl(rawUrl, cfg.urlImport);
  if (!fetched.bytes || fetched.bytes.length === 0) {
    await api.sendMessage({ chat_id: chatId, text: t.emptyUrlResponse });
    return;
  }

  if (fetched.isHtml) {
    if (!allowPageScan) {
      await api.sendMessage({ chat_id: chatId, text: t.htmlInsteadOfFile });
      return;
    }
    const links = extractQuestLinksFromHtml(
      fetched.bytes,
      fetched.finalUrl,
      cfg.uploads.allowedExtensions,
      cfg.urlImport.maxPageChoices
    );
    if (links.length === 0) {
      await api.sendMessage({ chat_id: chatId, text: t.noLinksOnPage });
      return;
    }
    if (links.length === 1) {
      await handleUrlImport(api, chatId, links[0].url, false, opts);
      return;
    }
    setPendingUrlChoices(chatId, fetched.host, links);
    const linkPrefix = cfg.ui.useEmoji ? "🔗 " : "";
    const foundTitle = fmtText(t.foundFilesOnHost, { host: fetched.host, count: links.length });
    const lines = [
      `${linkPrefix}<b>${escapeHtml(foundTitle)}</b>`,
      "",
      escapeHtml(t.chooseFileToRun),
    ];
    const rows = links.map((it, idx) => [
      { text: withIcon("📖", String(it.label).slice(0, 52), cfg), callback_data: `g:upick:${idx}` },
    ]);
    rows.push([{ text: sysBtnText("\u21A9", t.btnCancel, cfg), callback_data: "g:menu" }]);
    await api.sendMessage({
      chat_id: chatId,
      text: lines.join("\n"),
      parse_mode: "HTML",
      reply_markup: { inline_keyboard: rows },
    });
    return;
  }

  const ext = (fetched.detectedExt || path.extname(fetched.filename || "").toLowerCase() || ".qst").toLowerCase();
  if (!cfg.uploads.allowedExtensions.includes(ext)) {
    const allowedStr = cfg.uploads.allowedExtensions.join(", ");
    await api.sendMessage({
      chat_id: chatId,
      text: fmtText(t.unsupportedUrlFormat, { ext, allowed: allowedStr }),
    });
    return;
  }

  const origName = path.extname(fetched.filename || "") ? fetched.filename : `${fetched.filename || "quest"}${ext}`;
  await importQuestBytes(api, chatId, {
    origName,
    ext,
    rawBytes: fetched.bytes,
    tgFileId: "",
    sourceUrl: fetched.finalUrl,
    resumeIfUnchanged: Boolean(opts?.resumeIfUnchanged),
    user: opts?.user || null,
  });
}

function resolveSiteRelativePath(baseUrlStr, b64Token) {
  if (!baseUrlStr || !/^[A-Za-z0-9_-]{1,64}$/.test(b64Token || "")) {
    return null;
  }
  let relPath;
  try {
    relPath = Buffer.from(b64Token, "base64url").toString("utf8").trim();
  } catch {
    return null;
  }
  if (!relPath || /[\x00-\x1f\x7f\\]/.test(relPath)) return null;
  if (relPath.startsWith("//") || /^[a-z][a-z0-9+.-]*:/i.test(relPath)) return null;
  const cleanRel = relPath.replace(/^\/+/, "");
  if (cleanRel.split("/").some((seg) => seg === "..")) return null;
  try {
    const baseObj = new URL(baseUrlStr);
    const fullObj = new URL(cleanRel, baseObj);
    if (fullObj.origin !== baseObj.origin) return null;
    return fullObj.href;
  } catch {
    return null;
  }
}

export function resolveDeepLink(payload, cfg = getBotConfig()) {
  const raw = String(payload || "").trim();
  if (!raw) return null;

  if (raw.startsWith("play_")) {
    const g = findGame(raw.slice(5));
    if (g) return { kind: "game", game: g };
  }
  if (raw.startsWith("cat_")) {
    const c = findCategory(raw.slice(4));
    if (c) return { kind: "category", catId: c.id };
  }
  const directGame = findGame(raw);
  if (directGame) return { kind: "game", game: directGame };

  const dl = cfg?.deepLinks;
  if (!dl?.enabled) return null;

  if (dl.aliases && typeof dl.aliases[raw] === "string" && dl.aliases[raw]) {
    return { kind: "url", url: dl.aliases[raw] };
  }

  if (raw.startsWith("u_")) {
    const url = resolveSiteRelativePath(dl.defaultSiteBaseUrl, raw.slice(2));
    if (url) return { kind: "url", url };
  }

  if (raw.startsWith("s_")) {
    const rest = raw.slice(2);
    const us = rest.indexOf("_");
    if (us > 0) {
      const siteKey = rest.slice(0, us);
      const token = rest.slice(us + 1);
      const base = dl.allowedSites?.[siteKey];
      const url = resolveSiteRelativePath(base, token);
      if (url) return { kind: "url", url };
    }
  }

  return null;
}

/* ===================== API-хелперы для Mini App ===================== */

export async function syncMiniAppMenuButton(api) {
  const cfg = getBotConfig();
  if (cfg?.miniApp?.enabled && cfg?.miniApp?.baseUrl) {
    await api.setChatMenuButton({
      menu_button: {
        type: "web_app",
        text: cfg.miniApp.menuButtonText || "Играть",
        web_app: { url: cfg.miniApp.baseUrl },
      },
    });
    return { type: "web_app", url: cfg.miniApp.baseUrl };
  }
  await api.setChatMenuButton({ menu_button: { type: "default" } });
  return { type: "default" };
}

export function getMiniAppCatalog(chatId = 0) {
  const cat = loadCatalog();
  const playedMap = new Map();
  let userQuests = [];
  if (chatId) {
    for (const r of stListPlayedSaves.all(chatId)) {
      if (!r?.quest_id) continue;
      const g = resolveGame(chatId, r.quest_id);
      const finished = g ? isScreenFinished(parseScreenJson(r.screen_json), g) : false;
      const completed = Boolean(r.completed) || finished;
      playedMap.set(r.quest_id, {
        id: r.quest_id,
        turn: Number(r.turn) || 0,
        updatedAt: Number(r.updated_at) || 0,
        finished,
        completed,
      });
    }
    userQuests = uploads.listUserQuests(chatId).map((q) => ({
      id: q.id,
      title: getGameDisplayName(q),
      origName: q.origName || "",
      isUserUpload: true,
      completed: Boolean(playedMap.get(q.id)?.completed),
    }));
  }
  return {
    title: cat.title,
    categories: cat.categories.map((c) => ({
      id: c.id,
      title: c.title,
      cycle: Boolean(c.cycle),
      chat: c.chat !== false,
    })),
    games: cat.games.map((g) => ({
      id: g.id,
      title: g.title,
      author: g.author,
      year: g.year || null,
      description: g.description,
      categories: g.categories,
      chat: g.chat,
      theme: g.theme,
      monospace: g.monospace,
      overflow: g.overflow || false,
      features: g.features,
      next: g.next,
      hooks: g.hooks,
      hasFile: Boolean(g.file),
      hasUrl: Boolean(g.url),
      completed: Boolean(playedMap.get(g.id)?.completed),
    })),
    played: Array.from(playedMap.values()),
    userQuests,
  };
}

export async function getMiniAppQuestBytes(api, chatId, questId) {
  const id = String(questId || "").trim();
  if (!id) throw Object.assign(new Error("Missing quest id"), { statusCode: 400 });
  if (id.startsWith("u:") && !chatId) {
    throw Object.assign(new Error("Unauthorized"), { statusCode: 401 });
  }
  const game = resolveGame(chatId || 0, id);
  if (!game) throw Object.assign(new Error("Quest not found"), { statusCode: 404 });
  const cfg = getBotConfig();
  const pkg = await loadQuestPackageForGame(api, game, cfg);
  return {
    bytes: pkg.bytes,
    virtualFile: pkg.virtualFile || `${game.id}.qst`,
    sha256: pkg.sha256 || sha256Hex(pkg.bytes),
    game,
  };
}

export function getMiniAppSave(chatId, questId) {
  if (!chatId || !questId) return null;
  const row = stGetSave.get(chatId, questId);
  if (!row || !row.state_blob) return null;
  const slotRows = stGetSlots.all(chatId, questId);
  const slots = {};
  for (const s of slotRows) {
    if (s.slot_blob && s.slot_blob.length > 0) {
      slots[String(s.slot)] = Buffer.from(s.slot_blob).toString("base64");
    }
  }
  return {
    state_b64: Buffer.from(row.state_blob).toString("base64"),
    gss_b64: row.gss_blob && row.gss_blob.length > 0 ? Buffer.from(row.gss_blob).toString("base64") : "",
    screen_json: row.screen_json || "",
    turn: Number(row.turn) || 0,
    completed: Boolean(row.completed),
    slots,
  };
}

export function putMiniAppSave(chatId, questId, body, user = null) {
  if (!chatId || !questId) throw Object.assign(new Error("Missing chat/quest"), { statusCode: 400 });
  const game = resolveGame(chatId, questId);
  if (!game) throw Object.assign(new Error("Quest not found"), { statusCode: 404 });
  const stateB64 = typeof body?.state_b64 === "string" ? body.state_b64 : "";
  if (!stateB64) throw Object.assign(new Error("Missing state_b64"), { statusCode: 400 });
  const stateBuf = Buffer.from(stateB64, "base64");
  if (stateBuf.length === 0 || stateBuf.length > 4 * 1024 * 1024) {
    throw Object.assign(new Error("Invalid state_blob size"), { statusCode: 400 });
  }
  const prev = stGetSave.get(chatId, questId);
  let gssBuf = prev?.gss_blob || null;
  if (typeof body?.gss_b64 === "string" && body.gss_b64.length > 0) {
    const decoded = Buffer.from(body.gss_b64, "base64");
    if (decoded.length <= 1024 * 1024) gssBuf = decoded;
  }
  const screenJson = typeof body?.screen_json === "string" ? body.screen_json.slice(0, 512 * 1024) : (prev?.screen_json || "");
  const turn = Math.max(0, Number.parseInt(body?.turn ?? prev?.turn ?? 1, 10) || 0);
  const completed = body?.completed ? 1 : 0;
  const finished = Boolean(body?.finished);
  const questSha = typeof body?.quest_sha256 === "string" ? body.quest_sha256.slice(0, 64) : (prev?.quest_sha256 || "");
  const now = Date.now();

  audit.ensurePlayer(chatId, user);
  if (body?.resetSlots) {
    stDeleteSlots.run(chatId, questId);
  }
  if (finished) {
    stClearActive.run(chatId, questId);
  } else {
    stSetActive.run(chatId, questId, now);
  }
  if (game.isUserUpload) {
    uploads.touchUserQuest(chatId, questId);
  }
  stUpsertSave.run(
    chatId,
    questId,
    stateBuf,
    gssBuf,
    screenJson,
    turn,
    now,
    Number(prev?.audit_run_id) || 0,
    questSha,
    completed
  );
  if (body?.slots && typeof body.slots === "object" && !Array.isArray(body.slots)) {
    for (const [k, v] of Object.entries(body.slots)) {
      const slotNum = Number.parseInt(k, 10);
      if (!Number.isInteger(slotNum) || slotNum < 0 || slotNum > 99 || typeof v !== "string" || !v) continue;
      const sb = Buffer.from(v, "base64");
      if (sb.length > 0 && sb.length <= 4 * 1024 * 1024) {
        stUpsertSlot.run(chatId, questId, slotNum, sb);
      }
    }
  }
  return { ok: true, turn, completed: Boolean(completed) };
}

export async function postMiniAppFeedback(api, chatId, body, user = null) {
  if (!chatId) throw Object.assign(new Error("Unauthorized"), { statusCode: 401 });
  const questId = String(body?.questId || "").trim();
  const game = questId ? resolveGame(chatId, questId) : null;
  if (!game) throw Object.assign(new Error("Quest not found"), { statusCode: 404 });
  const rawKind = String(body?.kind || "comment").trim().toLowerCase();
  const kind = (rawKind === "bug" || rawKind === "typo") ? rawKind : "comment";
  const text = String(body?.text || "").trim().slice(0, 2000);
  if (!text) throw Object.assign(new Error("Текст сообщения пуст"), { statusCode: 400 });

  const cfg = getUserConfig(chatId);
  const saveRow = stGetSave.get(chatId, game.id);
  const savedScr = parseScreenJson(saveRow?.screen_json);
  const loc = String(body?.loc || primaryScreenLoc(savedScr) || "").trim().slice(0, 128);
  const turn = Math.max(0, Number.parseInt(String(body?.turn ?? saveRow?.turn ?? 0), 10) || 0);
  const visitedLocs = Array.isArray(body?.visitedLocs)
    ? body.visitedLocs.map((x) => String(x || "").trim()).filter(Boolean).slice(0, 64)
    : (Array.isArray(savedScr?.visited_locs) ? savedScr.visited_locs : []);
  const screenJson = typeof body?.screen_json === "string" && body.screen_json.length > 0
    ? body.screen_json.slice(0, 512 * 1024)
    : (saveRow?.screen_json || "");
  const taggedText = kind === "bug"
    ? `[Баг] ${text}`
    : (kind === "typo" ? `[Опечатка] ${text}` : text);

  const commentRes = audit.recordComment({
    chatId,
    user,
    game,
    runId: Number(saveRow?.audit_run_id) || 0,
    questSha256: String(body?.quest_sha256 || saveRow?.quest_sha256 || ""),
    turn,
    loc,
    visitedLocs,
    text: taggedText,
    stateBlob: saveRow?.state_blob || null,
    gssBlob: saveRow?.gss_blob || null,
    screenJson,
  });

  let adminId = 0;
  if (kind === "bug") {
    const adm = audit.recordAdminMessage({
      chatId,
      user,
      kind: "bug",
      questId: game.id,
      turn,
      loc,
      text: `[Mini App] ${text}`,
    });
    adminId = adm.id || 0;
    await notifyAdmins(api, cfg, {
      id: adminId,
      kind: "bug",
      playerId: adm.playerId || commentRes.playerId,
      chatId,
      user,
      game,
      turn,
      loc,
      text: `[Mini App] ${text}`,
    });
  }

  return { ok: true, id: commentRes.id || adminId, kind };
}

/* ===================== Реакции, заметки игроков и /admin /bug ===================== */

async function reactToMessage(api, chatId, messageId, fallbackText = "") {
  if (messageId > 0) {
    try {
      await api.setMessageReaction({
        chat_id: chatId,
        message_id: messageId,
        reaction: [{ type: "emoji", emoji: "\u270D" }],
      });
      return true;
    } catch {
      /* fallback below if chat does not allow reactions */
    }
  }
  if (fallbackText) {
    try {
      await api.sendMessage({ chat_id: chatId, text: fallbackText });
    } catch {
      /* ignore */
    }
  }
  return false;
}

function getContextGameForComment(chatId, cfg) {
  const activeRow = stGetActive.get(chatId);
  if (activeRow?.quest_id) {
    const g = resolveGame(chatId, activeRow.quest_id);
    if (g) {
      const saveRow = stGetSave.get(chatId, g.id);
      return { game: g, saveRow };
    }
  }
  if (chatInMenu.has(chatId)) return null;
  const windowMs = Number(cfg?.audit?.postEndCommentWindowMs) || 0;
  if (windowMs <= 0) return null;
  const recent = stListPlayedSaves.all(chatId)[0];
  if (!recent?.quest_id) return null;
  if (Date.now() - (Number(recent.updated_at) || 0) > windowMs) return null;
  const g = resolveGame(chatId, recent.quest_id);
  if (!g) return null;
  const saveRow = stGetSave.get(chatId, g.id);
  return { game: g, saveRow };
}

async function notifyAdmins(api, cfg, { id, kind, playerId, chatId, user, game, turn, loc, text }) {
  const admins = resolveAdminIds(cfg);
  if (admins.length === 0) return;
  const tag = kind === "bug" ? "/bug" : "/admin";
  const whoParts = [`#${playerId || 0}`];
  if (user?.username) whoParts.push(`@${user.username}`);
  else if (user?.first_name) whoParts.push(user.first_name);
  whoParts.push(`chat:${chatId}`);
  const lines = [
    `<b>${escapeHtml(tag)} #${id || 0}</b> (${escapeHtml(whoParts.join(" · "))})`,
  ];
  if (game) {
    const locPart = loc ? `, :${loc}` : "";
    lines.push(`<i>${escapeHtml(getGameDisplayName(game))} (${escapeHtml(game.id)}, ход ${turn || 0}${escapeHtml(locPart)})</i>`);
  }
  lines.push("", escapeHtml(text));
  const html = lines.join("\n");
  for (const adminId of admins) {
    try {
      await api.sendMessage({ chat_id: adminId, text: html, parse_mode: "HTML" });
    } catch (err) {
      console.warn(`[playqst-bot] notifyAdmin(${adminId}) failed:`, err?.message || err);
    }
  }
}

/* ===================== Публичные обработчики ===================== */

export async function handleStartOrText(api, message) {
  const chatId = message?.chat?.id;
  if (!chatId) return;
  const user = message?.from || null;
  const msgId = Number(message?.message_id) || 0;

  if (message.document) {
    await withChatLock(chatId, async () => {
      cancelChatPause(chatId);
      cancelChatEndingCard(chatId);
      audit.ensurePlayer(chatId, user);
      try {
        await handleDocumentUpload(api, chatId, message.document, user);
      } catch (err) {
        const cfg = getBotConfig();
        console.error("[playqst-bot] upload error:", err?.stack || err);
        if (!err?.userError) audit.recordBotError({ chatId, user, scope: "upload", err });
        const msg = err?.userError
          ? withIcon("⚠️", err.message, cfg)
          : cfg.texts.uploadError;
        await api.sendMessage({ chat_id: chatId, text: msg });
      }
    });
    return;
  }

  const txt = String(message.text || "").trim();
  if (!txt) return;

  await withChatLock(chatId, async () => {
    cancelChatPause(chatId);
    audit.ensurePlayer(chatId, user);
    try {
      const cfg = getUserConfig(chatId);
      const firstToken = txt.split(/\s+/)[0];
      const cmd = firstToken.toLowerCase().replace(/@\w+$/, "");
      if (cmd === "/start") {
        cancelChatEndingCard(chatId);
        const startPayload = txt.slice(firstToken.length).trim();
        if (startPayload) {
          const target = resolveDeepLink(startPayload, getBotConfig());
          if (target?.kind === "game") {
            await executeAndReply(api, chatId, target.game, { kind: "resume" }, { editMsgId: 0, user });
            return;
          }
          if (target?.kind === "category") {
            await sendCategoryMenu(api, chatId, target.catId, 0);
            return;
          }
          if (target?.kind === "url") {
            await handleUrlImport(api, chatId, target.url, true, { resumeIfUnchanged: true, user });
            return;
          }
        }
        await sendMainMenu(api, chatId);
        return;
      }
      if (cmd === "/games" || cmd === "/menu" || cmd === "/help") {
        cancelChatEndingCard(chatId);
        await sendMainMenu(api, chatId);
        return;
      }
      if (cmd === "/files" || cmd === "/my") {
        cancelChatEndingCard(chatId);
        await sendUserUploadsMenu(api, chatId);
        return;
      }
      if (cmd === "/settings") {
        cancelChatEndingCard(chatId);
        await sendSettingsMenu(api, chatId, 0);
        return;
      }
      if (cmd === "/app") {
        cancelChatEndingCard(chatId);
        const activeRowApp = stGetActive.get(chatId);
        const targetId = activeRowApp?.quest_id || "";
        const appUrl = miniAppUrlFor(cfg, targetId);
        if (!appUrl) {
          await sendMainMenu(api, chatId);
          return;
        }
        const gObj = targetId ? resolveGame(chatId, targetId) : null;
        const btnTxt = gObj
          ? `${cfg.texts.btnOpenMiniApp || "Веб-плеер"}: ${getGameDisplayName(gObj)}`
          : (cfg.texts.btnOpenMiniApp || "Веб-плеер");
        await api.sendMessage({
          chat_id: chatId,
          text: cfg.texts.openMiniAppPrompt || "Открыть в веб-плеере:",
          reply_markup: {
            inline_keyboard: [[{ text: sysBtnText("\u{1F3AE}", btnTxt, cfg), web_app: { url: appUrl } }]],
          },
        });
        return;
      }

      if (cmd === "/admin" || cmd === "/bug") {
        const body = txt.slice(firstToken.length).trim();
        if (!body) {
          await api.sendMessage({
            chat_id: chatId,
            text: cfg.texts.adminPrompt || "Напишите сообщение для администратора после команды, например:\n/bug Нашёл ошибку в игре",
          });
          return;
        }
        const ctxGame = getContextGameForComment(chatId, cfg);
        const ctxScreen = parseScreenJson(ctxGame?.saveRow?.screen_json);
        const ctxLoc = primaryScreenLoc(ctxScreen);
        const ctxTurn = Number(ctxGame?.saveRow?.turn) || 0;
        const kind = cmd === "/bug" ? "bug" : "admin";
        const saved = audit.recordAdminMessage({
          chatId,
          user,
          kind,
          questId: ctxGame?.game?.id || "",
          turn: ctxTurn,
          loc: ctxLoc,
          text: body,
        });
        await reactToMessage(api, chatId, msgId, cfg.texts.adminSaved || "Сообщение отправлено администратору.");
        await notifyAdmins(api, cfg, {
          id: saved.id,
          kind,
          playerId: saved.playerId,
          chatId,
          user,
          game: ctxGame?.game || null,
          turn: ctxTurn,
          loc: ctxLoc,
          text: body,
        });
        return;
      }

      if (cmd === "/url") {
        cancelChatEndingCard(chatId);
        const argUrl = txt.slice(firstToken.length).trim();
        if (!argUrl) {
          await api.sendMessage({
            chat_id: chatId,
            text: cfg.texts.urlPrompt,
          });
          return;
        }
        await handleUrlImport(api, chatId, argUrl, true, { user });
        return;
      }

      const activeRow = stGetActive.get(chatId);
      const activeGame = activeRow?.quest_id ? resolveGame(chatId, activeRow.quest_id) : null;

      if (cmd === "/restart") {
        cancelChatEndingCard(chatId);
        const restartTarget = activeGame || getContextGameForComment(chatId, cfg)?.game || null;
        if (!restartTarget) {
          await sendMainMenu(api, chatId);
          return;
        }
        await executeAndReply(api, chatId, restartTarget, { kind: "restart" }, { user });
        return;
      }

      if (cmd === "/inv") {
        cancelChatEndingCard(chatId);
        if (!activeGame) {
          await sendMainMenu(api, chatId);
          return;
        }
        await executeAndReply(api, chatId, activeGame, { kind: "inventory" }, { user });
        return;
      }

      if (activeGame) {
        const saveRow = stGetSave.get(chatId, activeGame.id);
        const prevScreen = parseScreenJson(saveRow?.screen_json);
        if (prevScreen?.state === "input") {
          cancelChatEndingCard(chatId);
          await executeAndReply(api, chatId, activeGame, { kind: "input", text: txt }, { user });
          return;
        }
        if (prevScreen?.state === "anykey" && !/^https?:\/\//i.test(txt) && [...txt].length === 1) {
          cancelChatEndingCard(chatId);
          const cp = txt.codePointAt(0) || 13;
          await executeAndReply(api, chatId, activeGame, { kind: "anykey", keyCode: cp }, { user });
          return;
        }
      }

      const urlMatch = /https?:\/\/\S+/i.exec(txt);
      if (urlMatch) {
        cancelChatEndingCard(chatId);
        const cleanUrl = urlMatch[0].replace(/[),.;!?]+$/, "");
        await handleUrlImport(api, chatId, cleanUrl, true, { user });
        return;
      }

      if (!txt.startsWith("/")) {
        const ctxGame = getContextGameForComment(chatId, cfg);
        if (ctxGame?.game) {
          const scr = parseScreenJson(ctxGame.saveRow?.screen_json);
          audit.recordComment({
            chatId,
            user,
            game: ctxGame.game,
            runId: Number(ctxGame.saveRow?.audit_run_id) || 0,
            questSha256: String(ctxGame.saveRow?.quest_sha256 || ""),
            turn: Number(ctxGame.saveRow?.turn) || 0,
            loc: primaryScreenLoc(scr),
            visitedLocs: Array.isArray(scr?.visited_locs) ? scr.visited_locs : [],
            text: txt,
            stateBlob: ctxGame.saveRow?.state_blob || null,
            gssBlob: ctxGame.saveRow?.gss_blob || null,
            screenJson: ctxGame.saveRow?.screen_json || "",
          });
          await reactToMessage(api, chatId, msgId, cfg.texts.commentSaved || "Заметка записана.");
          return;
        }
      }

      cancelChatEndingCard(chatId);
      await sendMainMenu(api, chatId);
    } catch (err) {
      const cfg = getUserConfig(chatId);
      console.error("[playqst-bot] message error:", err?.stack || err);
      if (!err?.userError) audit.recordBotError({ chatId, user, scope: "message", err });
      const msg = err?.userError
        ? withIcon("⚠️", err.message, cfg)
        : cfg.texts.genericError;
      await api.sendMessage({ chat_id: chatId, text: msg });
    }
  });
}

export async function handleCallback(api, query) {
  let answered = false;
  async function answerCb(text = "") {
    if (answered) return;
    answered = true;
    try {
      const payload = { callback_query_id: query.id };
      if (text) {
        payload.text = text;
        payload.show_alert = false;
      }
      await api.answerCallbackQuery(payload);
    } catch {
      /* ignore expired callback query */
    }
  }

  const chatId = query?.message?.chat?.id;
  if (!chatId) {
    await answerCb();
    return;
  }
  const user = query?.from || null;
  const data = String(query.data || "");

  const cbMsgId = Number(query?.message?.message_id) || 0;

  await withChatLock(chatId, async () => {
    const cfg = getUserConfig(chatId);
    const t = cfg.texts;
    if (isChatRateLimited(chatId)) {
      await answerCb(t.rateLimited);
      return;
    }
    cancelChatPause(chatId);
    cancelChatEndingCard(chatId);
    audit.ensurePlayer(chatId, user);
    try {
      if (data === "g:menu") {
        void answerCb();
        await sendMainMenu(api, chatId, 0);
        return;
      }

      if (data === "g:mback") {
        void answerCb();
        await sendMainMenu(api, chatId, cbMsgId);
        return;
      }

      if (data === "g:played") {
        void answerCb();
        await sendPlayedMenu(api, chatId, cbMsgId);
        return;
      }

      if (data === "g:settings") {
        void answerCb();
        await sendSettingsMenu(api, chatId, cbMsgId);
        return;
      }

      if (data.startsWith("g:set:")) {
        const key = data.slice("g:set:".length);
        toggleUserSetting(chatId, key);
        void answerCb();
        await sendSettingsMenu(api, chatId, cbMsgId);
        return;
      }

      if (data.startsWith("g:cat:")) {
        const catId = data.slice("g:cat:".length);
        void answerCb();
        await sendCategoryMenu(api, chatId, catId, cbMsgId);
        return;
      }

      if (data === "g:uploads") {
        void answerCb();
        await sendUserUploadsMenu(api, chatId, cbMsgId);
        return;
      }

      if (data.startsWith("g:upick:")) {
        const idx = Number.parseInt(data.slice("g:upick:".length), 10);
        const rec = getPendingUrlChoices(chatId);
        if (!rec || Number.isNaN(idx) || idx < 0 || idx >= rec.items.length) {
          await answerCb(t.urlChoicesExpired);
          return;
        }
        const chosen = rec.items[idx];
        pendingUrlChoices.delete(chatId);
        void answerCb(fmtText(t.loadingFile, { name: chosen.filename }));
        await handleUrlImport(api, chatId, chosen.url, false, { user });
        return;
      }

      if (data.startsWith("g:udel:")) {
        const questId = data.slice("g:udel:".length);
        const removed = uploads.deleteUserQuest(chatId, questId);
        if (removed) {
          stDeleteSave.run(chatId, questId);
          stDeleteSlots.run(chatId, questId);
          stClearActive.run(chatId, questId);
          void answerCb(fmtText(t.deletedQuest, { title: getGameDisplayName(removed) }));
        } else {
          void answerCb(t.alreadyDeleted);
        }
        const rest = uploads.listUserQuests(chatId);
        if (rest.length > 0) {
          await sendUserUploadsMenu(api, chatId, cbMsgId);
        } else {
          await sendMainMenu(api, chatId, cbMsgId);
        }
        return;
      }

      if (data.startsWith("g:urest:")) {
        const questId = data.slice("g:urest:".length);
        const game = resolveGame(chatId, questId);
        void answerCb();
        if (!game) {
          await sendMainMenu(api, chatId);
          return;
        }
        const restEditId = cfg.ui.editMode === "always" ? cbMsgId : 0;
        await executeAndReply(api, chatId, game, { kind: "restart" }, { editMsgId: restEditId, user });
        return;
      }

      if (data.startsWith("g:play:")) {
        const questId = data.slice("g:play:".length);
        const game = resolveGame(chatId, questId);
        void answerCb();
        if (!game) {
          await sendMainMenu(api, chatId);
          return;
        }
        await executeAndReply(api, chatId, game, { kind: "resume" }, { user });
        return;
      }

      const activeRow = stGetActive.get(chatId);
      let activeGame = activeRow?.quest_id ? resolveGame(chatId, activeRow.quest_id) : null;
      if (!activeGame && (data === "g:cont" || data === "g:back")) {
        activeGame = getLatestPlayedGame(chatId);
      }
      if (!activeGame) {
        void answerCb();
        await sendMainMenu(api, chatId);
        return;
      }

      const isStepAction =
        data === "g:restart" || data === "g:anykey" || data === "g:mcancel" || data === "g:indef" ||
        data.startsWith("g:a:") || data.startsWith("g:ak:") || data.startsWith("g:p:") ||
        data.startsWith("g:mc:") || data.startsWith("g:id:") || data.startsWith("g:invuse:") ||
        data.startsWith("g:b:") || data.startsWith("g:l:") || data.startsWith("g:m:");
      if (isStepAction && isFloodingChat(chatId, cfg.ui.minActionIntervalMs)) {
        await answerCb(t.tooFast);
        return;
      }

      const replyOpts = { editMsgId: cbMsgId, user, answerCb };
      let res = null;
      if (data === "g:cont") {
        void answerCb();
        res = await executeAndReply(api, chatId, activeGame, { kind: "resume" }, { editMsgId: 0, user });
      } else if (data === "g:back") {
        void answerCb();
        const backEditId = cfg.ui.editMode === "always" ? cbMsgId : 0;
        res = await executeAndReply(api, chatId, activeGame, { kind: "resume" }, { editMsgId: backEditId, user });
      } else if (data === "g:restart") {
        void answerCb();
        res = await executeAndReply(api, chatId, activeGame, { kind: "restart" }, { editMsgId: cbMsgId, user });
      } else if (data === "g:inv") {
        void answerCb();
        res = await executeAndReply(api, chatId, activeGame, { kind: "inventory" }, { editMsgId: cbMsgId, user });
      } else if (data.startsWith("g:p:")) {
        const turn = Number.parseInt(data.slice("g:p:".length), 10);
        res = await executeAndReply(
          api,
          chatId,
          activeGame,
          { kind: "continue", turn: Number.isNaN(turn) ? undefined : turn },
          { editMsgId: cbMsgId, forceEdit: true, autoPauseDepth: 0, user, answerCb }
        );
      } else if (data.startsWith("g:a:")) {
        const actionId = data.slice("g:a:".length);
        res = await executeAndReply(api, chatId, activeGame, { kind: "a", actionId }, replyOpts);
      } else if (data === "g:anykey" || data.startsWith("g:ak:")) {
        const turn = data.startsWith("g:ak:") ? Number.parseInt(data.slice("g:ak:".length), 10) : undefined;
        res = await executeAndReply(api, chatId, activeGame, {
          kind: "anykey",
          turn: Number.isNaN(turn) ? undefined : turn,
        }, replyOpts);
      } else if (data === "g:mcancel" || data.startsWith("g:mc:")) {
        const turn = data.startsWith("g:mc:") ? Number.parseInt(data.slice("g:mc:".length), 10) : undefined;
        res = await executeAndReply(api, chatId, activeGame, {
          kind: "mcancel",
          turn: Number.isNaN(turn) ? undefined : turn,
        }, replyOpts);
      } else if (data === "g:indef" || data.startsWith("g:id:")) {
        const turn = data.startsWith("g:id:") ? Number.parseInt(data.slice("g:id:".length), 10) : undefined;
        res = await executeAndReply(api, chatId, activeGame, {
          kind: "input",
          text: "",
          turn: Number.isNaN(turn) ? undefined : turn,
        }, replyOpts);
      } else if (data.startsWith("g:invuse:")) {
        const idx = Number.parseInt(data.slice("g:invuse:".length), 10);
        if (!Number.isNaN(idx) && idx >= 0) {
          const useEditId = cfg.ui.editMode === "always" ? cbMsgId : 0;
          res = await executeAndReply(api, chatId, activeGame, { kind: "invuse", labelIdx: idx }, { editMsgId: useEditId, user, answerCb });
        }
      } else if (data.startsWith("g:b:") || data.startsWith("g:l:") || data.startsWith("g:m:")) {
        const parts = data.split(":");
        let turn;
        let idx;
        if (parts.length >= 4) {
          turn = Number.parseInt(parts[2], 10);
          idx = Number.parseInt(parts[3], 10);
        } else {
          idx = Number.parseInt(parts[2], 10);
        }
        if (!Number.isNaN(idx) && idx >= 0) {
          res = await executeAndReply(api, chatId, activeGame, {
            kind: parts[1],
            idx,
            turn: Number.isNaN(turn) ? undefined : turn,
          }, replyOpts);
        }
      } else {
        void answerCb();
        await sendMainMenu(api, chatId);
      }

      if (res?.staleAction) {
        await answerCb(res.message || t.staleButton);
      } else {
        void answerCb();
      }
    } catch (err) {
      void answerCb();
      console.error("[playqst-bot] callback error:", err?.stack || err);
      if (!err?.userError) audit.recordBotError({ chatId, user, scope: "callback", err });
      const msg = err?.userError
        ? withIcon("⚠️", err.message, cfg)
        : t.callbackError;
      await api.sendMessage({ chat_id: chatId, text: msg });
    } finally {
      await answerCb();
    }
  });
}

function detectGameWarnings(rawBytes, virtualFile, screen, screenNoSkipPause) {
  const warnings = [];
  if (!isArchiveExt(path.extname(virtualFile || ""))) {
    const srcSample = Buffer.from(rawBytes.subarray(0, Math.min(rawBytes.length, 262144))).toString("latin1");
    if (/\bdecoradd\b/i.test(srcSample)) warnings.push("decoradd");
  }
  const text = String(screen?.text || screen?.location_text || "");
  if (/[═║╔╗╚╝─│┌┐└┘]{4,}|\/={4,}\\|\|[-=+|]{4,}\|/.test(text)) {
    warnings.push("ascii");
  }
  if (/<(?:center|h[1-6]|i|b|a\b|font|br)\b/i.test(text)) {
    warnings.push("html");
  }
  if (screenNoSkipPause?.state === "pause") {
    warnings.push("starts_pause");
  }
  if (Array.isArray(screen?.errors) && screen.errors.length > 0) {
    warnings.push(`vm_err:${screen.errors[0].slice(0, 80)}`);
  }
  return warnings;
}

export async function smokeTestAllGames() {
  const cat = loadCatalog();
  const cfg = getBotConfig();
  const core = await getCore();
  const rawUrlCache = new Map();
  const results = [];
  for (const g of cat.games) {
    const pkg = await loadQuestPackageForGame(null, g, cfg, rawUrlCache);
    const sess = core.createSession({ maxSteps: cfg.engine.maxSteps, autoSkipPause: true, seed: 42 });
    const sessP = core.createSession({ maxSteps: cfg.engine.maxSteps, autoSkipPause: false, seed: 42 });
    try {
      const ld = sess.loadQuest(pkg.virtualFile, pkg.bytes);
      if (!ld.ok) throw new Error(`loadQuest(${g.id}) failed: ${ld.error}`);
      const st = sess.start();
      if (!st.ok || !st.screen) throw new Error(`start(${g.id}) failed`);
      const sav = sess.saveState("");
      if (!sav || sav.length === 0) throw new Error(`saveState(${g.id}) failed`);

      let stPause = null;
      if (sessP.loadQuest(pkg.virtualFile, pkg.bytes).ok) {
        stPause = sessP.start()?.screen || null;
      }

      const warnings = detectGameWarnings(pkg.bytes, pkg.virtualFile, st.screen, stPause);
      results.push({
        id: g.id,
        chat: g.chat,
        title: g.title,
        gametitle: st.screen.title || "",
        sha256: (pkg.sha256 || "").slice(0, 12),
        size: pkg.bytes.length,
        state: st.screen.state,
        buttons: (st.screen.buttons || []).length,
        links: (st.screen.links || []).length,
        images: (st.screen.images || []).length,
        warnings,
      });
    } finally {
      sess.destroy();
      sessP.destroy();
    }
  }
  return results;
}
