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

const ROOT_DIR = process.env.BOT_ROOT_DIR || "/srv/bots/playqst_bot";
const GAMES_DIR = process.env.GAMES_DIR || path.join(ROOT_DIR, "games");
const DATA_DIR = process.env.DATA_DIR || path.join(ROOT_DIR, "data");
const UPLOADS_DIR = process.env.UPLOADS_DIR || path.join(DATA_DIR, "uploads");
const CATALOG_CACHE_DIR = process.env.CATALOG_CACHE_DIR || path.join(DATA_DIR, "catalog_cache");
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

const uploads = createUploadManager(db, UPLOADS_DIR);
const catalogCache = createCatalogCache(CATALOG_CACHE_DIR);

const stClearActive = db.prepare("DELETE FROM user_active WHERE chat_id = ? AND quest_id = ?");
const stGetSave = db.prepare(
  "SELECT state_blob, gss_blob, screen_json, turn, last_msg_id FROM user_saves WHERE chat_id = ? AND quest_id = ?"
);
const stSetLastMsgId = db.prepare(
  "UPDATE user_saves SET last_msg_id = ? WHERE chat_id = ? AND quest_id = ?"
);
const stUpsertSave = db.prepare(
  "INSERT INTO user_saves (chat_id, quest_id, state_blob, gss_blob, screen_json, turn, updated_at) " +
  "VALUES (?, ?, ?, ?, ?, ?, ?) " +
  "ON CONFLICT(chat_id, quest_id) DO UPDATE SET " +
  "state_blob = excluded.state_blob, gss_blob = excluded.gss_blob, " +
  "screen_json = excluded.screen_json, turn = excluded.turn, updated_at = excluded.updated_at"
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
  "SELECT quest_id, turn, updated_at, screen_json FROM user_saves WHERE chat_id = ? AND state_blob IS NOT NULL ORDER BY updated_at DESC"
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
  return {
    ...base,
    ui: {
      ...base.ui,
      useEmoji: typeof p.useEmoji === "boolean" ? p.useEmoji : base.ui.useEmoji,
      showTitleMode: showMode,
      editOnCls: typeof p.editOnCls === "boolean" ? p.editOnCls : base.ui.editOnCls,
      sendImagesFromQsz: typeof p.sendImagesFromQsz === "boolean" ? p.sendImagesFromQsz : base.ui.sendImagesFromQsz,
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
    prefs.editOnCls = !cfg.ui.editOnCls;
  } else if (key === "pause") {
    prefs.livePause = !cfg.pause.enabled;
  } else if (key === "img") {
    prefs.sendImagesFromQsz = !cfg.ui.sendImagesFromQsz;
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
    ? parsed.games.filter((g) => g && g.id && (g.file || g.url))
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
          const autoEntry = { id: tag, title: tag, icon: "", description: "", footer: null, emptyText: "" };
          categories.push(autoEntry);
          catById.set(tag, autoEntry);
        }
      }
      if (!tagIds.includes(resolvedId)) tagIds.push(resolvedId);
    }
    return {
      ...g,
      id: String(g.id).trim(),
      title: String(g.title || "").trim(),
      author: String(g.author || "").trim(),
      description: String(g.description || "").trim(),
      file: typeof g.file === "string" ? g.file.trim() : "",
      url: typeof g.url === "string" ? g.url.trim() : "",
      entry: typeof g.entry === "string" ? g.entry.trim() : "",
      sha256: typeof g.sha256 === "string" ? g.sha256.trim().toLowerCase() : "",
      categories: tagIds,
      chat: g.chat !== false,
      theme: typeof g.theme === "string" ? g.theme.trim() : "",
      monospace: Boolean(g.monospace),
      features: Array.isArray(g.features) ? g.features.map((f) => String(f || "").trim()).filter(Boolean) : [],
    };
  });

  const chatGames = games.filter((g) => g.chat);
  const hasUncategorized = chatGames.some((g) => g.categories.length === 0);
  const useCategories = categories.length >= 2 || (categories.length === 1 && hasUncategorized);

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
  } else if (screen.state === "quit") {
    const prefix = cfg?.ui?.useEmoji ? "🏁 " : "";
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

function buildGameKeyboard(screen, hasInventory, turn = 0, clockFrame = "🕛", cfg = getBotConfig()) {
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
  } else if (state === "pause") {
    const pauseLabel = useEmoji ? (clockFrame || "\u{1F55B}") : sysBtnText("", t.btnPause || "Подождите...", cfg);
    rows.push([{ text: pauseLabel, callback_data: `g:p:${turn}` }]);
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
  }

  const navRow = [];
  if (hasInventory && state !== "quit" && state !== "menu") {
    navRow.push({ text: sysBtnText("\u{1F392}", t.btnInventory || "Инвентарь", cfg), callback_data: "g:inv" });
  }
  navRow.push({ text: sysBtnText("\u{1F504}", t.btnRestart || "Заново", cfg), callback_data: "g:restart" });
  navRow.push({ text: sysBtnText("\u{1F4DA}", t.btnGames || "Игры", cfg), callback_data: "g:menu" });
  rows.push(navRow);

  return { inline_keyboard: rows };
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

function splitHtmlSafely(html, maxLen = 3850) {
  if (html.length <= maxLen) return [html];
  const parts = [];
  const paragraphs = html.split("\n\n");
  let current = "";
  for (const para of paragraphs) {
    if (current.length === 0) {
      if (para.length <= maxLen) {
        current = para;
      } else {
        const lines = para.split("\n");
        for (const rawLn of lines) {
          for (const ln of splitLongLineSafe(rawLn, maxLen)) {
            if (current.length + ln.length + 1 > maxLen && current.length > 0) {
              parts.push(current);
              current = ln;
            } else {
              current = current ? `${current}\n${ln}` : ln;
            }
          }
        }
      }
    } else if (current.length + para.length + 2 <= maxLen) {
      current = `${current}\n\n${para}`;
    } else {
      parts.push(current);
      if (para.length <= maxLen) {
        current = para;
      } else {
        current = "";
        for (const rawLn of para.split("\n")) {
          for (const ln of splitLongLineSafe(rawLn, maxLen)) {
            if (current.length + ln.length + 1 > maxLen && current.length > 0) {
              parts.push(current);
              current = ln;
            } else {
              current = current ? `${current}\n${ln}` : ln;
            }
          }
        }
      }
    }
  }
  if (current.length > 0) parts.push(current);
  return parts.length > 0 ? parts : [html.slice(0, maxLen)];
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
  const chunks = splitHtmlSafely(html, cfg.ui.maxMessageChars);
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
  const chunks = splitHtmlSafely(html, cfg.ui.maxMessageChars);
  const previewOpts = opts.disablePreview ? { is_disabled: true } : undefined;
  if (editMsgId > 0 && chunks.length === 1) {
    try {
      await api.editMessageText({
        chat_id: chatId,
        message_id: editMsgId,
        text: chunks[0],
        parse_mode: "HTML",
        link_preview_options: previewOpts,
        reply_markup: replyMarkup,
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

function isScreenFinished(screen) {
  if (!screen) return false;
  if (screen.state === "quit") return true;
  if (screen.state === "end") {
    const btns = Array.isArray(screen.buttons) ? screen.buttons.filter((b) => !b.is_phantom) : [];
    const lnks = Array.isArray(screen.links) ? screen.links.filter((l) => !l.is_phantom) : [];
    if (btns.length === 0 && lnks.length === 0 && !screen.has_inventory) {
      return true;
    }
  }
  return false;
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
    const finished = isScreenFinished(parseScreenJson(r.screen_json));
    out.push({ game, turn: Number(r.turn) || 0, updatedAt: Number(r.updated_at) || 0, finished });
  }
  return out;
}

function getLatestPlayedGame(chatId, playedList = null) {
  const activeRow = stGetActive.get(chatId);
  if (activeRow?.quest_id) {
    const candidate = resolveGame(chatId, activeRow.quest_id);
    if (candidate && (candidate.isUserUpload || candidate.chat !== false)) {
      const saveRow = stGetSave.get(chatId, candidate.id);
      if (saveRow?.state_blob && !isScreenFinished(parseScreenJson(saveRow.screen_json))) {
        return candidate;
      }
    }
  }
  const list = playedList || listPlayedGames(chatId);
  const activeItem = list.find((item) => !item.finished);
  return activeItem ? activeItem.game : null;
}

async function sendMainMenu(api, chatId, editMsgId = 0) {
  const cat = loadCatalog();
  const cfg = getUserConfig(chatId);
  const t = cfg.texts;
  const chatGames = cat.games.filter((g) => g.chat);
  const userQuests = uploads.listUserQuests(chatId);
  const played = listPlayedGames(chatId);
  const playedIds = new Set(played.map((p) => p.game.id));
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
      const pTitle = t.catPlayedTitle || "Пройденное";
      lines.push(`<b>${escapeHtml(pTitle)}</b> (${played.length})`);
      if (t.catPlayedDesc) lines.push(escapeHtml(t.catPlayedDesc));
      rows.push([{ text: withIcon("\u{1F552}", `${pTitle} (${played.length})`, cfg), callback_data: "g:played" }]);
      catIdx++;
    }
    for (let i = 0; i < cat.categories.length; ++i) {
      const c = cat.categories[i];
      const count = chatGames.filter((g) => g.categories.includes(c.id)).length;
      const catIcon = c.icon || "\u{1F4C2}";
      if (catIdx > 0) lines.push("");
      lines.push(`<b>${escapeHtml(c.title)}</b> (${count})`);
      if (c.description) lines.push(escapeHtml(c.description));
      rows.push([{ text: withIcon(catIcon, `${c.title} (${count})`, cfg), callback_data: `g:cat:${c.id}` }]);
      catIdx++;
    }
    const uncat = chatGames.filter((g) => g.categories.length === 0);
    for (const g of uncat) {
      const mark = playedIds.has(g.id) ? " \u2713" : "";
      const author = g.author ? ` <i>(${escapeHtml(g.author)})</i>` : "";
      lines.push("", `<b>${escapeHtml(g.title)}</b>${mark}${author}`);
      if (g.description) lines.push(escapeHtml(g.description));
      rows.push([{ text: withIcon("\u{1F4D6}", `${g.title}${mark}`, cfg), callback_data: `g:play:${g.id}` }]);
    }
  } else {
    if (played.length > 0) {
      const pTitle = t.catPlayedTitle || "Пройденное";
      rows.push([{ text: withIcon("\u{1F552}", `${pTitle} (${played.length})`, cfg), callback_data: "g:played" }]);
    }
    lines.push("");
    for (let i = 0; i < chatGames.length; ++i) {
      const g = chatGames[i];
      const mark = playedIds.has(g.id) ? " \u2713" : "";
      const author = g.author ? ` <i>(${escapeHtml(g.author)})</i>` : "";
      if (i > 0) lines.push("");
      lines.push(`<b>${escapeHtml(g.title)}</b>${mark}${author}`);
      if (g.description) lines.push(escapeHtml(g.description));
    }
    for (const g of chatGames) {
      const mark = playedIds.has(g.id) ? " \u2713" : "";
      rows.push([{ text: withIcon("\u{1F4D6}", `${g.title}${mark}`, cfg), callback_data: `g:play:${g.id}` }]);
    }
  }

  if (userQuests.length > 0) {
    const myText = fmtText(t.btnMyGames, { count: userQuests.length });
    rows.push([{ text: sysBtnText("\u{1F4C1}", myText, cfg), callback_data: "g:uploads" }]);
  }
  rows.push([{ text: sysBtnText("\u2699", t.btnSettings || "Настройки", cfg), callback_data: "g:settings" }]);

  const defaultFooter = (cfg.uploads.enabled || cfg.urlImport.enabled) ? t.defaultFooter : "";
  const footerText = cat.footer !== null ? cat.footer : defaultFooter;
  if (footerText) {
    lines.push("", `<i>${escapeHtml(footerText)}</i>`);
  }

  if (cat.links.length > 0) {
    const linkHtml = cat.links
      .map((l) => `<a href="${escapeHtml(l.url)}">${escapeHtml(l.title)}</a>`)
      .join(" · ");
    const lbl = t.catalogLinksLabel ? `${escapeHtml(t.catalogLinksLabel)} ` : "";
    lines.push(`${lbl}${linkHtml}`);
  }

  const html = lines.join("\n");
  const kb = { inline_keyboard: rows };
  if (editMsgId > 0) {
    await editOrSendHtmlWithKeyboard(api, chatId, html, kb, editMsgId, { disablePreview: true });
  } else {
    await sendHtmlWithKeyboard(api, chatId, html, kb, { disablePreview: true });
  }
}

async function sendPlayedMenu(api, chatId, editMsgId = 0) {
  const cfg = getUserConfig(chatId);
  const t = cfg.texts;
  const played = listPlayedGames(chatId);
  const pTitle = t.catPlayedTitle || "Пройденное";
  const headPrefix = cfg.ui.useEmoji ? "🕒 " : "";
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
      const { game, finished } = played[i];
      const disp = getGameDisplayName(game);
      const author = game.author ? ` <i>(${escapeHtml(game.author)})</i>` : "";
      const status = finished ? ` — <i>${escapeHtml(doneMark)}</i>` : "";
      if (i > 0) lines.push("");
      lines.push(`<b>${escapeHtml(disp)}</b>${author}${status}`);
      if (game.description) {
        lines.push(escapeHtml(game.description));
      } else if (game.isUserUpload) {
        lines.push(`<i>${escapeHtml(formatQuestSourceMeta(game))}</i>`);
      }
      rows.push([{ text: withIcon("📖", disp.slice(0, 52), cfg), callback_data: `g:play:${game.id}` }]);
    }
  }
  rows.push([{ text: sysBtnText("\u21A9", t.btnBackToCategories, cfg), callback_data: "g:mback" }]);

  const html = lines.join("\n");
  const kb = { inline_keyboard: rows };
  if (editMsgId > 0) {
    await editOrSendHtmlWithKeyboard(api, chatId, html, kb, editMsgId, { disablePreview: true });
  } else {
    await sendHtmlWithKeyboard(api, chatId, html, kb, { disablePreview: true });
  }
}

async function sendSettingsMenu(api, chatId, editMsgId = 0) {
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

  const headPrefix = cfg.ui.useEmoji ? "⚙ " : "";
  const lines = [`${headPrefix}<b>${escapeHtml(t.settingsTitle || "Настройки")}</b>`];
  if (t.settingsDesc) {
    lines.push("", escapeHtml(t.settingsDesc));
  }

  const rows = [
    [{ text: `${t.optEmoji || "Эмодзи"}: ${cfg.ui.useEmoji ? onLbl : offLbl}`, callback_data: "g:set:emoji" }],
    [{ text: `${t.optTitleMode || "Название игры"}: ${titleModeLbl}`, callback_data: "g:set:title" }],
    [{ text: `${t.optEditOnCls || "Обновлять экран при очистке"}: ${cfg.ui.editOnCls ? onLbl : offLbl}`, callback_data: "g:set:cls" }],
    [{ text: `${t.optLivePause || "Паузы по таймеру"}: ${cfg.pause.enabled ? onLbl : offLbl}`, callback_data: "g:set:pause" }],
    [{ text: `${t.optSendImages || "Картинки"}: ${cfg.ui.sendImagesFromQsz ? onLbl : offLbl}`, callback_data: "g:set:img" }],
    [{ text: sysBtnText("\u21A9", t.btnBackToCategories, cfg), callback_data: "g:mback" }],
  ];

  const html = lines.join("\n");
  const kb = { inline_keyboard: rows };
  if (editMsgId > 0) {
    await editOrSendHtmlWithKeyboard(api, chatId, html, kb, editMsgId, { disablePreview: true });
  } else {
    await sendHtmlWithKeyboard(api, chatId, html, kb, { disablePreview: true });
  }
}

async function sendCategoryMenu(api, chatId, catId, editMsgId = 0) {
  const cat = loadCatalog();
  const cfg = getUserConfig(chatId);
  const t = cfg.texts;
  const category = cat.categories.find((c) => c.id === catId);
  if (!category) {
    await sendMainMenu(api, chatId, editMsgId);
    return;
  }
  const playedIds = new Set(listPlayedGames(chatId).map((p) => p.game.id));
  const list = cat.games.filter((g) => g.chat && g.categories.includes(category.id));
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
    for (let i = 0; i < list.length; ++i) {
      const g = list[i];
      const mark = playedIds.has(g.id) ? " \u2713" : "";
      const author = g.author ? ` <i>(${escapeHtml(g.author)})</i>` : "";
      if (i > 0) lines.push("");
      lines.push(`<b>${escapeHtml(g.title)}</b>${mark}${author}`);
      if (g.description) lines.push(escapeHtml(g.description));
      rows.push([{ text: withIcon("\u{1F4D6}", `${g.title}${mark}`, cfg), callback_data: `g:play:${g.id}` }]);
    }
  }
  if (category.footer) {
    lines.push("", `<i>${escapeHtml(category.footer)}</i>`);
  }
  rows.push([{ text: sysBtnText("\u21A9", t.btnBackToCategories, cfg), callback_data: "g:mback" }]);

  const html = lines.join("\n");
  const kb = { inline_keyboard: rows };
  if (editMsgId > 0) {
    await editOrSendHtmlWithKeyboard(api, chatId, html, kb, editMsgId, { disablePreview: true });
  } else {
    await sendHtmlWithKeyboard(api, chatId, html, kb, { disablePreview: true });
  }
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

async function runQuestStep(api, chatId, game, op) {
  const cfg = getUserConfig(chatId);
  const core = await getCore();
  const pkg = await loadQuestPackageForGame(api, game, cfg);
  const qBytes = pkg.bytes;
  const virtualFile = pkg.virtualFile;
  const saveRow = stGetSave.get(chatId, game.id);
  const curTurn = Number(saveRow?.turn) || 0;
  const slots = op.kind === "restart" ? [] : stGetSlots.all(chatId, game.id);

  const wantLivePause = Boolean(cfg.pause.enabled && !cfg.engine.autoSkipPause);
  const sess = core.createSession({
    maxSteps: cfg.engine.maxSteps,
    autoSkipPause: !wantLivePause,
    seed: (Date.now() ^ (chatId & 0x7fffffff)) >>> 0,
  });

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
    const t = cfg.texts;

    if (needFreshStart) {
      isFreshStart = true;
      if (op.kind === "restart") {
        stDeleteSlots.run(chatId, game.id);
      }
      const startRes = sess.start();
      if (!startRes.ok) throw new Error("Не удалось запустить квест");
      screen = startRes.screen;
      nextTurn = curTurn + 1;
    } else {
      if (typeof op.turn === "number" && op.turn !== curTurn) {
        return { staleAction: true, message: t.staleButton };
      }
      const restored = sess.loadState(saveRow.state_blob, true);
      if (!restored.ok) {
        isFreshStart = true;
        const startRes = sess.start();
        if (!startRes.ok) throw new Error("Не удалось перезапустить квест");
        screen = startRes.screen;
        nextTurn = curTurn + 1;
      } else {
        screen = restored.screen;
        if (op.kind === "a") {
          const hitLnk = (screen?.links || []).find((l) => l.action_id === op.actionId);
          const actRes = sess.action(op.actionId, hitLnk?.text || "");
          if (!actRes.ok) {
            return { staleAction: true, message: t.staleLink };
          }
          screen = actRes.screen;
          nextTurn = curTurn + 1;
        } else if (op.kind === "b") {
          const btn = screen?.buttons?.[op.idx];
          if (!btn || !btn.action_id) {
            return { staleAction: true, message: t.staleButton };
          }
          const actRes = sess.action(btn.action_id, btn.text);
          if (!actRes.ok) {
            return { staleAction: true, message: t.actionUnavailable };
          }
          screen = actRes.screen;
          nextTurn = curTurn + 1;
        } else if (op.kind === "l") {
          const lnk = screen?.links?.[op.idx];
          if (!lnk || !lnk.action_id) {
            return { staleAction: true, message: t.staleLink };
          }
          const actRes = sess.action(lnk.action_id, lnk.text);
          if (!actRes.ok) {
            return { staleAction: true, message: t.staleLink };
          }
          screen = actRes.screen;
          nextTurn = curTurn + 1;
        } else if (op.kind === "m") {
          const item = screen?.menu_items?.[op.idx];
          if (!item || !item.action_id) {
            return { staleAction: true, message: t.staleMenuItem };
          }
          const actRes = sess.action(item.action_id, item.text);
          if (!actRes.ok) {
            return { staleAction: true, message: t.menuItemUnavailable };
          }
          screen = actRes.screen;
          nextTurn = curTurn + 1;
        } else if (op.kind === "mcancel") {
          screen = sess.cancelMenu().screen;
          nextTurn = curTurn + 1;
        } else if (op.kind === "continue") {
          if (screen?.state !== "pause") {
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
            return { staleAction: true, message: t.pauseFinished };
          }
          screen = mergeScreenAfterPause(prevScr, contRes.screen);
          nextTurn = curTurn + 1;
        } else if (op.kind === "anykey") {
          const kc = typeof op.keyCode === "number" && op.keyCode > 0 ? op.keyCode : 13;
          screen = sess.anykey(kc).screen;
          nextTurn = curTurn + 1;
        } else if (op.kind === "input") {
          screen = sess.input(op.text || "", true).screen;
          nextTurn = curTurn + 1;
        } else if (op.kind === "invuse") {
          const invRes = sess.invUse(op.labelIdx);
          if (!invRes.ok) {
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

    if (isScreenFinished(screen)) {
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
      JSON.stringify(screen || null),
      nextTurn,
      now
    );
    for (const ds of dirtySlots) {
      stUpsertSlot.run(chatId, game.id, ds.slot, Buffer.from(ds.data));
    }

    return {
      screen,
      inv,
      turn: nextTurn,
      photos,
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

async function sendInventoryView(api, chatId, game, inv) {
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
  await api.sendMessage({
    chat_id: chatId,
    text: lines.join("\n"),
    parse_mode: "HTML",
    reply_markup: { inline_keyboard: rows },
  });
}

const activePauses = new Map();

function cancelChatPause(chatId) {
  const entry = activePauses.get(chatId);
  if (!entry) return;
  if (entry.animTimer) clearInterval(entry.animTimer);
  if (entry.endTimer) clearTimeout(entry.endTimer);
  activePauses.delete(chatId);
}

function schedulePauseIfNeeded(api, chatId, game, screen, turn, msgId, autoPauseDepth = 0) {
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
      const kb = buildGameKeyboard(screen, false, turn, CLOCK_FRAMES[entry.frameIdx], getUserConfig(chatId));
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

async function sendScreenOutput(api, chatId, metaTitle, screen, inv, turn, photos = [], editMsgId = 0, showTitle = true) {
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
  const html = renderScreenHtml(metaTitle, screen, cfg, showTitle);
  const kb = buildGameKeyboard(screen, hasAnyInventory(inv), turn, CLOCK_FRAMES[0], cfg);
  const hasExtUrl = Array.isArray(screen?.segments) && screen.segments.some((sg) => Boolean(sg?.url));
  const sendOpts = hasExtUrl ? { disablePreview: true } : {};
  if (!hasPhotos && editMsgId > 0) {
    return editOrSendHtmlWithKeyboard(api, chatId, html, kb, editMsgId, sendOpts);
  }
  return sendHtmlWithKeyboard(api, chatId, html, kb, sendOpts);
}

async function executeAndReply(api, chatId, game, op, opts = {}) {
  const cfg = getUserConfig(chatId);
  const res = await runQuestStep(api, chatId, game, op);
  if (res.staleAction) {
    return res;
  }
  if (res.onlyInventory) {
    await sendInventoryView(api, chatId, game, res.inv);
    return res;
  }
  const wantEdit = Boolean(
    opts.forceEdit ||
    (cfg.ui.editOnCls && res.screen?.cleared && (opts.editMsgId || 0) > 0)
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
    showTitle
  );
  if (sentMsgId > 0) {
    stSetLastMsgId.run(sentMsgId, chatId, game.id);
  }
  if (res.screen?.state === "pause") {
    schedulePauseIfNeeded(api, chatId, game, res.screen, res.turn, sentMsgId, opts.autoPauseDepth || 0);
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
  const html = lines.join("\n");
  const kb = { inline_keyboard: rows };
  if (editMsgId > 0) {
    await editOrSendHtmlWithKeyboard(api, chatId, html, kb, editMsgId, { disablePreview: true });
  } else {
    await sendHtmlWithKeyboard(api, chatId, html, kb, { disablePreview: true });
  }
}

async function importQuestBytes(api, chatId, { origName, ext, rawBytes, tgFileId = "", sourceUrl = "", resumeIfUnchanged = false }) {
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
    const sess = core.createSession({
      maxSteps: cfg.engine.maxSteps,
      autoSkipPause: !wantLivePause,
      seed: (Date.now() ^ (chatId & 0x7fffffff)) >>> 0,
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
  stDeleteSlots.run(chatId, savedGame.id);
  if (isScreenFinished(startScreen)) {
    stClearActive.run(chatId, savedGame.id);
  } else {
    stSetActive.run(chatId, savedGame.id, now);
  }
  stUpsertSave.run(
    chatId,
    savedGame.id,
    initState ? Buffer.from(initState) : null,
    initGss ? Buffer.from(initGss) : null,
    JSON.stringify(startScreen || null),
    initialTurn,
    now
  );
  for (const ds of initDirtySlots) {
    stUpsertSlot.run(chatId, savedGame.id, ds.slot, Buffer.from(ds.data));
  }

  const showTitle = shouldShowGameTitle(cfg, true);
  const sentMsgId = await sendScreenOutput(api, chatId, metaTitle, startScreen, initInv, initialTurn, initPhotos, 0, showTitle);
  if (sentMsgId > 0) {
    stSetLastMsgId.run(sentMsgId, chatId, savedGame.id);
  }
  if (startScreen?.state === "pause") {
    schedulePauseIfNeeded(api, chatId, savedGame, startScreen, initialTurn, sentMsgId, 0);
  }
}

async function handleDocumentUpload(api, chatId, doc) {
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

/* ===================== Публичные обработчики ===================== */

export async function handleStartOrText(api, message) {
  const chatId = message?.chat?.id;
  if (!chatId) return;

  if (message.document) {
    await withChatLock(chatId, async () => {
      cancelChatPause(chatId);
      try {
        await handleDocumentUpload(api, chatId, message.document);
      } catch (err) {
        const cfg = getBotConfig();
        console.error("[playqst-bot] upload error:", err?.stack || err);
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
    try {
      const firstToken = txt.split(/\s+/)[0];
      const cmd = firstToken.toLowerCase().replace(/@\w+$/, "");
      if (cmd === "/start") {
        const startPayload = txt.slice(firstToken.length).trim();
        if (startPayload) {
          const target = resolveDeepLink(startPayload, getBotConfig());
          if (target?.kind === "game") {
            await executeAndReply(api, chatId, target.game, { kind: "resume" }, { editMsgId: 0 });
            return;
          }
          if (target?.kind === "category") {
            await sendCategoryMenu(api, chatId, target.catId, 0);
            return;
          }
          if (target?.kind === "url") {
            await handleUrlImport(api, chatId, target.url, true, { resumeIfUnchanged: true });
            return;
          }
        }
        await sendMainMenu(api, chatId);
        return;
      }
      if (cmd === "/games" || cmd === "/menu" || cmd === "/help") {
        await sendMainMenu(api, chatId);
        return;
      }
      if (cmd === "/files" || cmd === "/my") {
        await sendUserUploadsMenu(api, chatId);
        return;
      }
      if (cmd === "/settings") {
        await sendSettingsMenu(api, chatId, 0);
        return;
      }

      if (cmd === "/url") {
        const argUrl = txt.slice(cmd.length).trim();
        if (!argUrl) {
          await api.sendMessage({
            chat_id: chatId,
            text: getUserConfig(chatId).texts.urlPrompt,
          });
          return;
        }
        await handleUrlImport(api, chatId, argUrl, true);
        return;
      }

      const activeRow = stGetActive.get(chatId);
      const activeGame = activeRow?.quest_id ? resolveGame(chatId, activeRow.quest_id) : null;

      if (cmd === "/restart") {
        if (!activeGame) {
          await sendMainMenu(api, chatId);
          return;
        }
        await executeAndReply(api, chatId, activeGame, { kind: "restart" });
        return;
      }

      if (cmd === "/inv") {
        if (!activeGame) {
          await sendMainMenu(api, chatId);
          return;
        }
        await executeAndReply(api, chatId, activeGame, { kind: "inventory" });
        return;
      }

      if (activeGame) {
        const saveRow = stGetSave.get(chatId, activeGame.id);
        let prevScreen = null;
        try {
          prevScreen = saveRow?.screen_json ? JSON.parse(saveRow.screen_json) : null;
        } catch {
          prevScreen = null;
        }
        if (prevScreen?.state === "input") {
          await executeAndReply(api, chatId, activeGame, { kind: "input", text: txt });
          return;
        }
        if (prevScreen?.state === "anykey" && !/^https?:\/\//i.test(txt)) {
          const cp = txt.codePointAt(0) || 13;
          await executeAndReply(api, chatId, activeGame, { kind: "anykey", keyCode: cp });
          return;
        }
      }

      const urlMatch = /https?:\/\/\S+/i.exec(txt);
      if (urlMatch) {
        const cleanUrl = urlMatch[0].replace(/[),.;!?]+$/, "");
        await handleUrlImport(api, chatId, cleanUrl, true);
        return;
      }

      await sendMainMenu(api, chatId);
    } catch (err) {
      const cfg = getUserConfig(chatId);
      console.error("[playqst-bot] message error:", err?.stack || err);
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
    try {
      if (data === "g:menu") {
        await answerCb();
        await sendMainMenu(api, chatId, 0);
        return;
      }

      if (data === "g:mback") {
        await answerCb();
        await sendMainMenu(api, chatId, cbMsgId);
        return;
      }

      if (data === "g:played") {
        await answerCb();
        await sendPlayedMenu(api, chatId, cbMsgId);
        return;
      }

      if (data === "g:settings") {
        await answerCb();
        await sendSettingsMenu(api, chatId, cbMsgId);
        return;
      }

      if (data.startsWith("g:set:")) {
        const key = data.slice("g:set:".length);
        toggleUserSetting(chatId, key);
        await answerCb();
        await sendSettingsMenu(api, chatId, cbMsgId);
        return;
      }

      if (data.startsWith("g:cat:")) {
        const catId = data.slice("g:cat:".length);
        await answerCb();
        await sendCategoryMenu(api, chatId, catId, cbMsgId);
        return;
      }

      if (data === "g:uploads") {
        await answerCb();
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
        await answerCb(fmtText(t.loadingFile, { name: chosen.filename }));
        await handleUrlImport(api, chatId, chosen.url, false);
        return;
      }

      if (data.startsWith("g:udel:")) {
        const questId = data.slice("g:udel:".length);
        const removed = uploads.deleteUserQuest(chatId, questId);
        if (removed) {
          stDeleteSave.run(chatId, questId);
          stDeleteSlots.run(chatId, questId);
          stClearActive.run(chatId, questId);
          await answerCb(fmtText(t.deletedQuest, { title: getGameDisplayName(removed) }));
        } else {
          await answerCb(t.alreadyDeleted);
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
        await answerCb();
        if (!game) {
          await sendMainMenu(api, chatId);
          return;
        }
        await executeAndReply(api, chatId, game, { kind: "restart" });
        return;
      }

      if (data.startsWith("g:play:")) {
        const questId = data.slice("g:play:".length);
        const game = resolveGame(chatId, questId);
        await answerCb();
        if (!game) {
          await sendMainMenu(api, chatId);
          return;
        }
        await executeAndReply(api, chatId, game, { kind: "resume" });
        return;
      }

      const activeRow = stGetActive.get(chatId);
      let activeGame = activeRow?.quest_id ? resolveGame(chatId, activeRow.quest_id) : null;
      if (!activeGame && (data === "g:cont" || data === "g:back")) {
        activeGame = getLatestPlayedGame(chatId);
      }
      if (!activeGame) {
        await answerCb();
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

      const replyOpts = { editMsgId: cbMsgId };
      let res = null;
      if (data === "g:cont" || data === "g:back") {
        await answerCb();
        res = await executeAndReply(api, chatId, activeGame, { kind: "resume" }, { editMsgId: 0 });
      } else if (data === "g:restart") {
        await answerCb();
        res = await executeAndReply(api, chatId, activeGame, { kind: "restart" }, replyOpts);
      } else if (data === "g:inv") {
        await answerCb();
        res = await executeAndReply(api, chatId, activeGame, { kind: "inventory" });
      } else if (data.startsWith("g:p:")) {
        const turn = Number.parseInt(data.slice("g:p:".length), 10);
        res = await executeAndReply(
          api,
          chatId,
          activeGame,
          { kind: "continue", turn: Number.isNaN(turn) ? undefined : turn },
          { editMsgId: cbMsgId, forceEdit: true, autoPauseDepth: 0 }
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
          res = await executeAndReply(api, chatId, activeGame, { kind: "invuse", labelIdx: idx }, { editMsgId: 0 });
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
        await answerCb();
        await sendMainMenu(api, chatId);
      }

      if (res?.staleAction) {
        await answerCb(res.message || t.staleButton);
      } else {
        await answerCb();
      }
    } catch (err) {
      await answerCb();
      console.error("[playqst-bot] callback error:", err?.stack || err);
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
