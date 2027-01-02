/**
 * playqst_bot — игровой Telegram-бот (Node.js 22+, node:sqlite, zero npm dependencies).
 * Читает каталог игр из games/catalog.json, хранит сохранения игроков в data/sessions.sqlite
 * и запускает квесты через headless WASM-ядро из deploy/wasm/.
 */

import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, pathToFileURL } from "node:url";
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
  convertArchiveToQuestBytes,
  needsArchiveConversion,
  resolveQuestFromUrl,
} from "./bot_import.mjs";
import { createAuditManager, resolveAdminIds } from "./bot_audit.mjs";
import {
  createCatalogManager,
  detectScreenEnding,
  isScreenFinished,
  matchGameOverflowLoc,
} from "./bot_catalog.mjs";
import {
  CLOCK_FRAMES,
  buildEndingCard,
  buildGameKeyboard,
  escapeHtml,
  escapeHtmlAttr,
  fmtText,
  getGameDisplayName,
  getGameMetaTitle,
  primaryScreenLoc,
  renderScreenHtml,
  splitHtmlChunks,
  splitHtmlSafely,
  sysBtnText,
  withIcon,
} from "./bot_render.mjs";
import { createMiniAppApi } from "./bot_miniapp.mjs";

export {
  buildEndingCard,
  buildGameKeyboard,
  detectScreenEnding,
  renderScreenHtml,
  splitHtmlSafely,
};

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = process.env.BOT_ROOT_DIR || __dirname;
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
  PRAGMA busy_timeout = 3000;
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
  CREATE TABLE IF NOT EXISTS user_marks (
    chat_id INTEGER NOT NULL,
    quest_id TEXT NOT NULL,
    done_override INTEGER,
    favorite INTEGER NOT NULL DEFAULT 0,
    done_at INTEGER NOT NULL DEFAULT 0,
    fav_at INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (chat_id, quest_id)
  );
`);

const stGetActive = db.prepare("SELECT quest_id FROM user_active WHERE chat_id = ?");
const stSetActive = db.prepare(
  "INSERT INTO user_active (chat_id, quest_id, updated_at) VALUES (?, ?, ?) " +
  "ON CONFLICT(chat_id) DO UPDATE SET quest_id = excluded.quest_id, updated_at = excluded.updated_at"
);
for (const sql of [
  "ALTER TABLE user_saves ADD COLUMN turn INTEGER NOT NULL DEFAULT 0",
  "ALTER TABLE user_saves ADD COLUMN last_msg_id INTEGER NOT NULL DEFAULT 0",
  "ALTER TABLE user_saves ADD COLUMN audit_run_id INTEGER NOT NULL DEFAULT 0",
  "ALTER TABLE user_saves ADD COLUMN quest_sha256 TEXT NOT NULL DEFAULT ''",
  "ALTER TABLE user_saves ADD COLUMN completed INTEGER NOT NULL DEFAULT 0",
  "ALTER TABLE user_saves ADD COLUMN created_at INTEGER NOT NULL DEFAULT 0",
  "ALTER TABLE user_saves ADD COLUMN completed_at INTEGER NOT NULL DEFAULT 0",
  "ALTER TABLE user_saves ADD COLUMN play_ms INTEGER NOT NULL DEFAULT 0",
]) {
  try {
    db.exec(sql);
  } catch {
    /* column already exists */
  }
}

const uploads = createUploadManager(db, UPLOADS_DIR);
const catalogCache = createCatalogCache(CATALOG_CACHE_DIR);
const audit = createAuditManager(AUDIT_DIR, getBotConfig);
const chatInMenu = new Set();

export function flushAudit() {
  audit.flush();
}

export function closeAll() {
  for (const chatId of Array.from(activePauses.keys())) cancelChatPause(chatId);
  for (const chatId of Array.from(pendingEndingCards.keys())) cancelChatEndingCard(chatId);
  if (hotSessionSweepTimer) {
    clearInterval(hotSessionSweepTimer);
    hotSessionSweepTimer = null;
  }
  hotSessions.clear();
  catalog.clearCache();
  userPrefsCache.clear();
  chatInMenu.clear();
  chatRateLimitUntil.clear();
  chatLastActionAt.clear();
  pendingUrlChoices.clear();
  miniAppApi.clearBotWebLogins?.();
  try {
    audit.close();
  } catch {
    /* ignore */
  }
  try {
    catalogCache.close?.();
  } catch {
    /* ignore */
  }
  try {
    db.close();
  } catch {
    /* ignore */
  }
}

const stClearActive = db.prepare("DELETE FROM user_active WHERE chat_id = ? AND quest_id = ?");
const stGetSave = db.prepare(
  "SELECT state_blob, gss_blob, screen_json, turn, last_msg_id, audit_run_id, quest_sha256, completed, updated_at, created_at, completed_at, play_ms FROM user_saves WHERE chat_id = ? AND quest_id = ?"
);
const stSetLastMsgId = db.prepare(
  "UPDATE user_saves SET last_msg_id = ? WHERE chat_id = ? AND quest_id = ?"
);
const stUpsertSave = db.prepare(
  "INSERT INTO user_saves (chat_id, quest_id, state_blob, gss_blob, screen_json, turn, updated_at, audit_run_id, quest_sha256, completed, created_at, completed_at, play_ms) " +
  "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) " +
  "ON CONFLICT(chat_id, quest_id) DO UPDATE SET " +
  "state_blob = excluded.state_blob, gss_blob = excluded.gss_blob, " +
  "screen_json = excluded.screen_json, turn = excluded.turn, updated_at = excluded.updated_at, " +
  "audit_run_id = CASE WHEN excluded.audit_run_id > 0 THEN excluded.audit_run_id ELSE user_saves.audit_run_id END, " +
  "quest_sha256 = excluded.quest_sha256, " +
  "completed = MAX(user_saves.completed, excluded.completed), " +
  "created_at = CASE WHEN user_saves.created_at > 0 THEN user_saves.created_at ELSE excluded.created_at END, " +
  "completed_at = CASE WHEN user_saves.completed_at > 0 THEN user_saves.completed_at WHEN excluded.completed = 1 THEN excluded.completed_at ELSE 0 END, " +
  "play_ms = user_saves.play_ms + excluded.play_ms"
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
const stDeleteScriptSlots = db.prepare(
  "DELETE FROM user_slots WHERE chat_id = ? AND quest_id = ? AND (slot < 1 OR slot > 7)"
);
const stListPlayedSaves = db.prepare(
  "SELECT quest_id, turn, updated_at, screen_json, audit_run_id, quest_sha256, completed, created_at, completed_at, play_ms FROM user_saves WHERE chat_id = ? AND state_blob IS NOT NULL ORDER BY updated_at DESC"
);
const stGetMark = db.prepare(
  "SELECT done_override, favorite, done_at, fav_at, updated_at FROM user_marks WHERE chat_id = ? AND quest_id = ?"
);
const stListMarks = db.prepare(
  "SELECT quest_id, done_override, favorite, done_at, fav_at, updated_at FROM user_marks WHERE chat_id = ?"
);
const stUpsertMark = db.prepare(
  "INSERT INTO user_marks (chat_id, quest_id, done_override, favorite, done_at, fav_at, updated_at) " +
  "VALUES (?, ?, ?, ?, ?, ?, ?) " +
  "ON CONFLICT(chat_id, quest_id) DO UPDATE SET " +
  "done_override = excluded.done_override, favorite = excluded.favorite, " +
  "done_at = excluded.done_at, fav_at = excluded.fav_at, updated_at = excluded.updated_at"
);
const stDeleteMark = db.prepare(
  "DELETE FROM user_marks WHERE chat_id = ? AND quest_id = ?"
);
const stGetUserSettings = db.prepare(
  "SELECT prefs_json FROM user_settings WHERE chat_id = ?"
);
const stUpsertUserSettings = db.prepare(
  "INSERT INTO user_settings (chat_id, prefs_json, updated_at) VALUES (?, ?, ?) " +
  "ON CONFLICT(chat_id) DO UPDATE SET prefs_json = excluded.prefs_json, updated_at = excluded.updated_at"
);

const userPrefsCache = new Map();
const MAX_USER_PREFS_CACHE = 500;

function setUserPrefsCache(chatId, prefs) {
  if (userPrefsCache.has(chatId)) userPrefsCache.delete(chatId);
  userPrefsCache.set(chatId, prefs);
  while (userPrefsCache.size > MAX_USER_PREFS_CACHE) {
    const oldest = userPrefsCache.keys().next().value;
    userPrefsCache.delete(oldest);
  }
}

function getUserPrefs(chatId) {
  if (!chatId) return {};
  if (userPrefsCache.has(chatId)) {
    const hit = userPrefsCache.get(chatId);
    userPrefsCache.delete(chatId);
    userPrefsCache.set(chatId, hit);
    return hit;
  }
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
  setUserPrefsCache(chatId, prefs);
  return prefs;
}

function saveUserPrefs(chatId, prefs) {
  const clean = { ...prefs };
  setUserPrefsCache(chatId, clean);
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

/* ===================== Каталог и пакеты игр (bot_catalog.mjs) ===================== */

const catalog = createCatalogManager({
  gamesDir: GAMES_DIR,
  catalogCache,
  uploads,
  getBotConfig,
});

export function loadCatalog() {
  return catalog.loadCatalog();
}

export function resolveNextCycleGame(game, ending) {
  return catalog.resolveNextCycleGame(game, ending);
}

export function resolveDeepLink(payload, cfg = getBotConfig()) {
  return catalog.resolveDeepLink(payload, cfg);
}

function resolveGame(chatId, questId) {
  return catalog.resolveGame(chatId, questId);
}

function loadQuestPackageForGame(api, game, cfg, rawUrlCache = null) {
  return catalog.loadQuestPackageForGame(api, game, cfg, rawUrlCache);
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

export function createHotSessionCache({
  maxEntries = 24,
  ttlMs = 10 * 60 * 1000,
  nowFn = () => Date.now(),
} = {}) {
  const map = new Map();
  let hits = 0;
  let misses = 0;

  function destroyEntry(entry) {
    if (!entry?.sess) return;
    try {
      entry.sess.destroy();
    } catch {
      /* ignore */
    }
  }

  function evict(chatId) {
    const entry = map.get(chatId);
    if (!entry) return false;
    map.delete(chatId);
    destroyEntry(entry);
    return true;
  }

  function prune(now = nowFn()) {
    let removed = 0;
    for (const [cid, entry] of map.entries()) {
      if (now - entry.lastUsedAt >= ttlMs) {
        map.delete(cid);
        destroyEntry(entry);
        removed++;
      }
    }
    const cap = Math.max(1, Number(maxEntries) || 24);
    while (map.size > cap) {
      const oldest = map.keys().next().value;
      if (oldest === undefined) break;
      evict(oldest);
      removed++;
    }
    return removed;
  }

  function takeMatching(chatId, predicate) {
    const now = nowFn();
    const entry = map.get(chatId);
    if (!entry) {
      misses++;
      return null;
    }
    map.delete(chatId);
    if (now - entry.lastUsedAt >= ttlMs || !predicate(entry)) {
      destroyEntry(entry);
      misses++;
      return null;
    }
    hits++;
    return entry;
  }

  function put(chatId, entry) {
    const now = nowFn();
    const prev = map.get(chatId);
    if (prev && prev.sess !== entry.sess) {
      destroyEntry(prev);
    }
    map.delete(chatId);
    map.set(chatId, { ...entry, lastUsedAt: now });
    prune(now);
  }

  function clear() {
    for (const entry of map.values()) destroyEntry(entry);
    map.clear();
  }

  function stats() {
    return { size: map.size, hits, misses };
  }

  return { evict, prune, takeMatching, put, clear, stats };
}

const hotSessions = createHotSessionCache({ maxEntries: 24, ttlMs: 10 * 60 * 1000 });
let hotSessionSweepTimer = setInterval(() => hotSessions.prune(), 60 * 1000);
if (typeof hotSessionSweepTimer.unref === "function") hotSessionSweepTimer.unref();

export function getHotSessionStats() {
  return hotSessions.stats();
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

/* ===================== Антифлуд и лимиты чата ===================== */

const chatRateLimitUntil = new Map();
const chatLastActionAt = new Map();

function markChatRateLimited(chatId, retryAfterSec = 5) {
  const now = Date.now();
  if (chatRateLimitUntil.size > 500) {
    for (const [k, until] of chatRateLimitUntil.entries()) {
      if (now >= until) chatRateLimitUntil.delete(k);
    }
  }
  const sec = Math.max(1, Number(retryAfterSec) || 5);
  chatRateLimitUntil.set(chatId, now + sec * 1000);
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
  if (chatLastActionAt.size > 1000) {
    for (const [k, ts] of chatLastActionAt.entries()) {
      if (now - ts > 60000) chatLastActionAt.delete(k);
    }
  }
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

/* detectScreenEnding / resolveNextCycleGame / isScreenFinished импортируются из bot_catalog.mjs */

function getUserMarksMap(chatId) {
  const map = new Map();
  if (!chatId) return map;
  for (const r of stListMarks.all(chatId)) {
    if (r?.quest_id) map.set(r.quest_id, r);
  }
  return map;
}

function resolveCompletedStatus(autoCompleted, markRow) {
  if (markRow && markRow.done_override !== null && markRow.done_override !== undefined) {
    return Number(markRow.done_override) === 1;
  }
  return Boolean(autoCompleted);
}

function getCompletedIds(chatId, played = null) {
  const marksMap = getUserMarksMap(chatId);
  const done = new Set();
  for (const p of played || listPlayedGames(chatId)) {
    if (p.completed) done.add(p.game.id);
  }
  for (const [qid, m] of marksMap.entries()) {
    if (m.done_override === 1) done.add(qid);
    else if (m.done_override === 0) done.delete(qid);
  }
  return done;
}

function listPlayedGames(chatId) {
  const rows = stListPlayedSaves.all(chatId);
  const marksMap = getUserMarksMap(chatId);
  const out = [];
  const seen = new Set();
  for (const r of rows) {
    if (!r?.quest_id || seen.has(r.quest_id)) continue;
    const game = resolveGame(chatId, r.quest_id);
    if (!game) continue;
    if (!game.isUserUpload && game.chat === false) continue;
    seen.add(r.quest_id);
    const finished = isScreenFinished(parseScreenJson(r.screen_json), game);
    const autoCompleted = Boolean(r.completed) || finished;
    const completed = resolveCompletedStatus(autoCompleted, marksMap.get(r.quest_id));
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
  while (chatInMenu.size > 2000) {
    chatInMenu.delete(chatInMenu.values().next().value);
  }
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
  const completedIds = getCompletedIds(chatId, played);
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
  const completedIds = getCompletedIds(chatId);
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
  const saveUpdatedAt = Number(saveRow?.updated_at) || 0;
  const prevSavedScreen = parseScreenJson(saveRow?.screen_json);
  const locFrom = primaryScreenLoc(prevSavedScreen);
  let runId = Number(saveRow?.audit_run_id) || 0;
  const needFreshStart = op.kind === "restart" || !saveRow?.state_blob;

  const stepSeed = (Date.now() ^ (chatId & 0x7fffffff)) >>> 0;
  const wantLivePause = Boolean(cfg.pause.enabled && !cfg.engine.autoSkipPause);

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

  if (!needFreshStart && typeof op.turn === "number" && op.turn !== curTurn) {
    recordStale("stale_turn", `${op.kind}:${op.turn}!=${curTurn}`);
    return { staleAction: true, message: cfg.texts.staleButton };
  }

  let reusedHot = false;
  let hotEntry = null;
  if (needFreshStart) {
    hotSessions.evict(chatId);
  } else {
    hotEntry = hotSessions.takeMatching(chatId, (e) =>
      e.questId === game.id &&
      e.questSha === questSha &&
      e.turn === curTurn &&
      e.saveUpdatedAt === saveUpdatedAt &&
      e.wantLivePause === wantLivePause &&
      e.maxSteps === cfg.engine.maxSteps
    );
    reusedHot = Boolean(hotEntry);
  }

  const sess = reusedHot
    ? hotEntry.sess
    : core.createSession({
        maxSteps: cfg.engine.maxSteps,
        autoSkipPause: !wantLivePause,
        seed: stepSeed,
      });
  let keptInCache = false;

  try {
    let screen = reusedHot ? hotEntry.screen : null;
    if (!reusedHot) {
      const loaded = sess.loadQuest(virtualFile, qBytes, pkg.entry || "");
      if (!loaded.ok) {
        throw new Error(`Не удалось загрузить квест ${game.file}: ${loaded.error}`);
      }

      if (saveRow?.gss_blob && saveRow.gss_blob.length > 0) {
        sess.loadGss(saveRow.gss_blob);
      }
      const slots = op.kind === "restart"
        ? stGetSlots.all(chatId, game.id).filter((s) => s.slot >= 1 && s.slot <= 7)
        : stGetSlots.all(chatId, game.id);
      for (const s of slots) {
        if (s.slot_blob && s.slot_blob.length > 0) {
          sess.setSlot(s.slot, s.slot_blob);
        }
      }
    }

    let nextTurn = curTurn;
    let isFreshStart = false;
    let evType = op.kind;
    let actionText = "";
    let actionArg = "";
    const t = cfg.texts;

    if (needFreshStart) {
      isFreshStart = true;
      evType = op.kind === "restart" ? "restart" : "start";
      if (op.kind === "restart") {
        stDeleteScriptSlots.run(chatId, game.id);
      }
      const startRes = sess.start();
      if (!startRes.ok) throw new Error("Не удалось запустить квест");
      screen = startRes.screen;
      nextTurn = curTurn + 1;
    } else {
      let restoreOk = reusedHot;
      if (!reusedHot) {
        const restored = sess.loadState(saveRow.state_blob, true);
        if (restored.ok) {
          screen = restored.screen;
          restoreOk = true;
        }
      }
      if (!restoreOk) {
        isFreshStart = true;
        evType = "restart";
        actionText = "state_restore_fallback";
        const startRes = sess.start();
        if (!startRes.ok) throw new Error("Не удалось перезапустить квест");
        screen = startRes.screen;
        nextTurn = curTurn + 1;
      } else {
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
          hotSessions.put(chatId, {
            sess,
            screen,
            questId: game.id,
            questSha,
            turn: curTurn,
            saveUpdatedAt,
            wantLivePause,
            maxSteps: cfg.engine.maxSteps,
          });
          keptInCache = true;
          return { screen, inv, turn: curTurn, onlyInventory: true };
        }
      }
    }

    if (wantLivePause && (op.kind !== "resume" || isFreshStart)) {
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
    const prevUpdatedAt = Number(saveRow?.updated_at) || 0;
    const chatThinkMs = (!isFreshStart && op.kind !== "resume" && prevUpdatedAt > 0 && now > prevUpdatedAt)
      ? Math.min(now - prevUpdatedAt, 5 * 60 * 1000)
      : 0;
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
      ending ? 1 : 0,
      now,
      ending ? now : 0,
      chatThinkMs
    );
    for (const ds of dirtySlots) {
      stUpsertSlot.run(chatId, game.id, ds.slot, Buffer.from(ds.data));
    }
    if (dirtySlots.length > 0 && typeof sess.clearDirtySlots === "function") {
      sess.clearDirtySlots();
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
        thinkMs: chatThinkMs,
        snapshot: vmError
          ? { reason: "vm_error", stateBlob: newState, gssBlob: newGss || saveRow?.gss_blob || null, screenJson: screenJsonStr }
          : null,
      });
    }

    if (!ending) {
      hotSessions.put(chatId, {
        sess,
        screen,
        questId: game.id,
        questSha,
        turn: nextTurn,
        saveUpdatedAt: now,
        wantLivePause,
        maxSteps: cfg.engine.maxSteps,
      });
      keptInCache = true;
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
    if (!keptInCache) {
      sess.destroy();
    }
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
  const html = renderScreenHtml(metaTitle, screen, cfg, showTitle, {
    overflow: matchGameOverflowLoc(game, screen),
  });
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
  const now = Date.now();
  if (pendingUrlChoices.size > 200) {
    for (const [k, rec] of pendingUrlChoices.entries()) {
      if (now > rec.expiresAt) pendingUrlChoices.delete(k);
    }
  }
  pendingUrlChoices.set(chatId, {
    pageHost,
    items,
    expiresAt: now + URL_PICKER_TTL_MS,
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
  hotSessions.evict(chatId);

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
    initEnding ? 1 : 0,
    now,
    initEnding ? now : 0,
    0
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

  if (cfg.uploads.maxFileBytes > 0 && typeof doc.file_size === "number" && doc.file_size > cfg.uploads.maxFileBytes) {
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

  const resolved = await resolveQuestFromUrl(rawUrl, cfg, { allowPageScan });
  if (resolved.kind === "empty") {
    await api.sendMessage({ chat_id: chatId, text: t.emptyUrlResponse });
    return;
  }
  if (resolved.kind === "html_not_file") {
    await api.sendMessage({ chat_id: chatId, text: t.htmlInsteadOfFile });
    return;
  }
  if (resolved.kind === "no_links") {
    await api.sendMessage({ chat_id: chatId, text: t.noLinksOnPage });
    return;
  }
  if (resolved.kind === "choices") {
    setPendingUrlChoices(chatId, resolved.host, resolved.links);
    const linkPrefix = cfg.ui.useEmoji ? "🔗 " : "";
    const foundTitle = fmtText(t.foundFilesOnHost, { host: resolved.host, count: resolved.links.length });
    const lines = [
      `${linkPrefix}<b>${escapeHtml(foundTitle)}</b>`,
      "",
      escapeHtml(t.chooseFileToRun),
    ];
    const rows = resolved.links.map((it, idx) => [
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
  if (resolved.kind === "unsupported_ext") {
    const allowedStr = cfg.uploads.allowedExtensions.join(", ");
    await api.sendMessage({
      chat_id: chatId,
      text: fmtText(t.unsupportedUrlFormat, { ext: resolved.ext, allowed: allowedStr }),
    });
    return;
  }

  await importQuestBytes(api, chatId, {
    origName: resolved.origName,
    ext: resolved.ext,
    rawBytes: resolved.bytes,
    tgFileId: "",
    sourceUrl: resolved.finalUrl,
    resumeIfUnchanged: Boolean(opts?.resumeIfUnchanged),
    user: opts?.user || null,
  });
}

/* resolveDeepLink делегируется в bot_catalog.mjs */

/* ===================== API-хелперы для Mini App (bot_miniapp.mjs) ===================== */

const miniAppApi = createMiniAppApi({
  gamesDir: GAMES_DIR,
  getBotConfig,
  getUserConfig,
  loadCatalog,
  resolveGame,
  loadQuestPackageForGame,
  uploads,
  audit,
  stGetSave,
  stUpsertSave,
  stListPlayedSaves,
  stGetSlots,
  stUpsertSlot,
  stDeleteSlots,
  stDeleteScriptSlots,
  stSetActive,
  stClearActive,
  stGetMark,
  stListMarks,
  stUpsertMark,
  notifyAdmins,
  onSaveMutated: (cid) => hotSessions.evict(cid),
});

export const syncMiniAppMenuButton = miniAppApi.syncMiniAppMenuButton;
export const touchMiniAppPlayer = miniAppApi.touchMiniAppPlayer;
export const startBotWebLogin = miniAppApi.startBotWebLogin;
export const pollBotWebLogin = miniAppApi.pollBotWebLogin;
export const approveBotWebLogin = miniAppApi.approveBotWebLogin;
export const getMiniAppCatalog = miniAppApi.getMiniAppCatalog;
export const getMiniAppQuestBytes = miniAppApi.getMiniAppQuestBytes;
export const getMiniAppAsset = miniAppApi.getMiniAppAsset;
export const getMiniAppSave = miniAppApi.getMiniAppSave;
export const putMiniAppSave = miniAppApi.putMiniAppSave;
export const putMiniAppMark = miniAppApi.putMiniAppMark;
export const postMiniAppAudit = miniAppApi.postMiniAppAudit;
export const postMiniAppFeedback = miniAppApi.postMiniAppFeedback;
export const postMiniAppImportUrl = miniAppApi.postMiniAppImportUrl;
export const postMiniAppImportFile = miniAppApi.postMiniAppImportFile;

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
        if (startPayload && startPayload.startsWith("login_")) {
          const loginToken = startPayload.slice("login_".length).trim();
          const ok = approveBotWebLogin(loginToken, chatId, user);
          await api.sendMessage({
            chat_id: chatId,
            text: ok
              ? "✓ Вход на сайт подтверждён! Можно вернуться в браузер."
              : "Ссылка для входа устарела. Нажмите «Войти» на сайте ещё раз.",
          });
          return;
        }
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
          hotSessions.evict(chatId);
          stDeleteSave.run(chatId, questId);
          stDeleteSlots.run(chatId, questId);
          stDeleteMark.run(chatId, questId);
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
      const ld = sess.loadQuest(pkg.virtualFile, pkg.bytes, pkg.entry || "");
      if (!ld.ok) throw new Error(`loadQuest(${g.id}) failed: ${ld.error}`);
      const st = sess.start();
      if (!st.ok || !st.screen) throw new Error(`start(${g.id}) failed`);
      const sav = sess.saveState("");
      if (!sav || sav.length === 0) throw new Error(`saveState(${g.id}) failed`);

      let stPause = null;
      if (sessP.loadQuest(pkg.virtualFile, pkg.bytes, pkg.entry || "").ok) {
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
