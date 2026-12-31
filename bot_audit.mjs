/**
 * Изолированная система аудита и аналитики playqst_bot (Node.js 22+, node:sqlite, zero npm deps).
 *
 * Структура на диске (строго отдельно от sessions.sqlite и games/):
 *   <auditDir>/global.sqlite              — players (единый player_id ↔ Telegram), admin_messages, bot_errors
 *   <auditDir>/games/<quest_id>.sqlite    — автономная база аналитики по каждой игре каталога (без chat_id/ников)
 *   <auditDir>/uploads/<quest_id>.sqlite  — автономная база по пользовательским загрузкам (тесты авторов)
 *   <auditDir>/blobs/<sha256>.gz          — дедуплицированные сжатые копии версий квестов для реплеера
 *
 * Производительность и отказоустойчивость:
 *   - WAL + synchronous=NORMAL + busy_timeout=3000;
 *   - RAM-буфер событий со сбросом одной транзакцией на игру раз в flushIntervalMs (или по батчу);
 *   - LRU-пул открытых соединений с играми (не более maxOpenDbs файлов одновременно);
 *   - fail-open: любая ошибка аудита пишется в stderr и никогда не ломает игру.
 */

import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import zlib from "node:zlib";

const GLOBAL_SCHEMA_VER = 1;
const GAME_SCHEMA_VER = 2;
const MAX_THINK_MS = 15 * 60 * 1000;
const NEW_SESSION_GAP_MS = 15 * 60 * 1000;
const MAX_BATCH_EVENTS = 50;
const MAX_PLAYER_CACHE = 1000;
const MAX_VM_ERR_SNAPSHOTS_PER_RUN = 5;

function safeSlug(raw) {
  const s = String(raw || "unknown").trim().replace(/[^a-zA-Z0-9._-]+/g, "_");
  return s.slice(0, 80) || "unknown";
}

function parseAdminIds(envStr, cfgList) {
  const out = new Set();
  const addVal = (v) => {
    const n = Number.parseInt(String(v ?? "").trim(), 10);
    if (Number.isSafeInteger(n) && n !== 0) out.add(n);
  };
  if (typeof envStr === "string" && envStr.trim()) {
    for (const part of envStr.split(/[\s,;]+/)) {
      if (part) addVal(part);
    }
  }
  if (Array.isArray(cfgList)) {
    for (const item of cfgList) addVal(item);
  }
  return Array.from(out);
}

export function resolveAdminIds(cfg) {
  return parseAdminIds(process.env.TG_ADMIN_IDS || "", cfg?.audit?.admins);
}

function openSqlite(dbPath) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA busy_timeout = 3000;
  `);
  return db;
}

function initGlobalDb(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS players (
      player_id INTEGER PRIMARY KEY AUTOINCREMENT,
      chat_id INTEGER NOT NULL UNIQUE,
      username TEXT NOT NULL DEFAULT '',
      first_name TEXT NOT NULL DEFAULT '',
      last_name TEXT NOT NULL DEFAULT '',
      first_seen_at INTEGER NOT NULL,
      last_seen_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS admin_messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ts INTEGER NOT NULL,
      player_id INTEGER NOT NULL DEFAULT 0,
      chat_id INTEGER NOT NULL,
      kind TEXT NOT NULL DEFAULT 'admin',
      quest_id TEXT NOT NULL DEFAULT '',
      turn INTEGER NOT NULL DEFAULT 0,
      loc TEXT NOT NULL DEFAULT '',
      text TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'new'
    );
    CREATE INDEX IF NOT EXISTS idx_admin_messages_status ON admin_messages(status, ts DESC);
    CREATE TABLE IF NOT EXISTS bot_errors (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ts INTEGER NOT NULL,
      player_id INTEGER NOT NULL DEFAULT 0,
      chat_id INTEGER NOT NULL DEFAULT 0,
      quest_id TEXT NOT NULL DEFAULT '',
      scope TEXT NOT NULL,
      message TEXT NOT NULL,
      stack TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS idx_bot_errors_ts ON bot_errors(ts DESC);
    PRAGMA user_version = ${GLOBAL_SCHEMA_VER};
  `);
  return {
    db,
    stGetPlayer: db.prepare(
      "SELECT player_id, username, first_name, last_name FROM players WHERE chat_id = ?"
    ),
    stInsertPlayer: db.prepare(
      "INSERT INTO players (chat_id, username, first_name, last_name, first_seen_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?)"
    ),
    stTouchPlayer: db.prepare(
      "UPDATE players SET username = ?, first_name = ?, last_name = ?, last_seen_at = ? WHERE player_id = ?"
    ),
    stInsertAdminMsg: db.prepare(
      "INSERT INTO admin_messages (ts, player_id, chat_id, kind, quest_id, turn, loc, text, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'new')"
    ),
    stInsertBotErr: db.prepare(
      "INSERT INTO bot_errors (ts, player_id, chat_id, quest_id, scope, message, stack) VALUES (?, ?, ?, ?, ?, ?, ?)"
    ),
  };
}

function initGameDb(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS versions (
      quest_sha256 TEXT PRIMARY KEY,
      rev INTEGER NOT NULL,
      virtual_file TEXT NOT NULL DEFAULT '',
      size_bytes INTEGER NOT NULL DEFAULT 0,
      blob_saved INTEGER NOT NULL DEFAULT 0,
      first_seen_at INTEGER NOT NULL,
      last_seen_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS runs (
      run_id INTEGER PRIMARY KEY AUTOINCREMENT,
      player_id INTEGER NOT NULL,
      quest_sha256 TEXT NOT NULL DEFAULT '',
      source TEXT NOT NULL DEFAULT 'catalog',
      client TEXT NOT NULL DEFAULT 'tg_bot',
      engine_ver TEXT NOT NULL DEFAULT '',
      seed INTEGER NOT NULL DEFAULT 0,
      started_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      ended_at INTEGER NOT NULL DEFAULT 0,
      turns INTEGER NOT NULL DEFAULT 0,
      ending_kind TEXT NOT NULL DEFAULT '',
      ending_loc TEXT NOT NULL DEFAULT '',
      active_ms INTEGER NOT NULL DEFAULT 0,
      sessions_count INTEGER NOT NULL DEFAULT 1,
      client_run_key TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS idx_runs_player ON runs(player_id, started_at DESC);
    CREATE INDEX IF NOT EXISTS idx_runs_ver ON runs(quest_sha256);
    CREATE TABLE IF NOT EXISTS events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ts INTEGER NOT NULL,
      run_id INTEGER NOT NULL,
      player_id INTEGER NOT NULL,
      quest_sha256 TEXT NOT NULL DEFAULT '',
      turn INTEGER NOT NULL DEFAULT 0,
      event_type TEXT NOT NULL,
      loc_from TEXT NOT NULL DEFAULT '',
      loc_to TEXT NOT NULL DEFAULT '',
      visited_json TEXT NOT NULL DEFAULT '[]',
      action_text TEXT NOT NULL DEFAULT '',
      action_arg TEXT NOT NULL DEFAULT '',
      vm_state TEXT NOT NULL DEFAULT '',
      vm_error TEXT NOT NULL DEFAULT '',
      ending_kind TEXT NOT NULL DEFAULT '',
      latency_ms INTEGER NOT NULL DEFAULT 0,
      think_ms INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_events_run ON events(run_id, id);
    CREATE INDEX IF NOT EXISTS idx_events_loc ON events(loc_to);
    CREATE TABLE IF NOT EXISTS comments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ts INTEGER NOT NULL,
      run_id INTEGER NOT NULL DEFAULT 0,
      player_id INTEGER NOT NULL,
      quest_sha256 TEXT NOT NULL DEFAULT '',
      turn INTEGER NOT NULL DEFAULT 0,
      loc TEXT NOT NULL DEFAULT '',
      visited_json TEXT NOT NULL DEFAULT '[]',
      text TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'new'
    );
    CREATE INDEX IF NOT EXISTS idx_comments_status ON comments(status, ts DESC);
    CREATE TABLE IF NOT EXISTS snapshots (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ts INTEGER NOT NULL,
      run_id INTEGER NOT NULL DEFAULT 0,
      player_id INTEGER NOT NULL,
      turn INTEGER NOT NULL DEFAULT 0,
      reason TEXT NOT NULL,
      ref_id INTEGER NOT NULL DEFAULT 0,
      state_blob BLOB,
      gss_blob BLOB,
      screen_json TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS idx_snapshots_run ON snapshots(run_id, turn);
    PRAGMA user_version = ${GAME_SCHEMA_VER};
  `);
  for (const sql of [
    "ALTER TABLE runs ADD COLUMN active_ms INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE runs ADD COLUMN sessions_count INTEGER NOT NULL DEFAULT 1",
    "ALTER TABLE runs ADD COLUMN client_run_key TEXT NOT NULL DEFAULT ''",
    "ALTER TABLE events ADD COLUMN think_ms INTEGER NOT NULL DEFAULT 0",
  ]) {
    try {
      db.exec(sql);
    } catch {
      /* column already exists */
    }
  }
  db.exec("CREATE INDEX IF NOT EXISTS idx_runs_client_key ON runs(player_id, client_run_key)");
  return {
    db,
    knownVersions: new Set(),
    vmErrSnapCounts: new Map(),
    stGetVersion: db.prepare("SELECT rev FROM versions WHERE quest_sha256 = ?"),
    stMaxRev: db.prepare("SELECT COALESCE(MAX(rev), 0) AS m FROM versions"),
    stInsertVersion: db.prepare(
      "INSERT OR IGNORE INTO versions (quest_sha256, rev, virtual_file, size_bytes, blob_saved, first_seen_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?, ?)"
    ),
    stTouchVersion: db.prepare("UPDATE versions SET last_seen_at = ? WHERE quest_sha256 = ?"),
    stFindClientRun: db.prepare(
      "SELECT run_id FROM runs WHERE player_id = ? AND client_run_key = ? ORDER BY run_id DESC LIMIT 1"
    ),
    stInsertRun: db.prepare(
      "INSERT INTO runs (player_id, quest_sha256, source, client, engine_ver, seed, started_at, updated_at, turns, active_ms, sessions_count, client_run_key) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 1, ?)"
    ),
    stUpdateRun: db.prepare(
      "UPDATE runs SET " +
      "sessions_count = sessions_count + CASE WHEN updated_at > 0 AND (? - updated_at) > ? THEN 1 ELSE 0 END, " +
      "active_ms = active_ms + ?, " +
      "updated_at = MAX(updated_at, ?), " +
      "turns = MAX(turns, ?), " +
      "quest_sha256 = CASE WHEN ? <> '' THEN ? ELSE quest_sha256 END, " +
      "ended_at = CASE WHEN ? > 0 THEN ? ELSE ended_at END, " +
      "ending_kind = CASE WHEN ? <> '' THEN ? ELSE ending_kind END, " +
      "ending_loc = CASE WHEN ? <> '' THEN ? ELSE ending_loc END " +
      "WHERE run_id = ?"
    ),
    stInsertEvent: db.prepare(
      "INSERT INTO events (ts, run_id, player_id, quest_sha256, turn, event_type, loc_from, loc_to, visited_json, action_text, action_arg, vm_state, vm_error, ending_kind, latency_ms, think_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
    ),
    stInsertComment: db.prepare(
      "INSERT INTO comments (ts, run_id, player_id, quest_sha256, turn, loc, visited_json, text, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'new')"
    ),
    stInsertSnapshot: db.prepare(
      "INSERT INTO snapshots (ts, run_id, player_id, turn, reason, ref_id, state_blob, gss_blob, screen_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"
    ),
  };
}

export function createAuditManager(auditDir, getConfigFn) {
  const gamesDir = path.join(auditDir, "games");
  const uploadsDir = path.join(auditDir, "uploads");
  const blobsDir = path.join(auditDir, "blobs");

  let globalHandle = null;
  const gamePool = new Map(); // key -> handle (LRU order)
  const playerCache = new Map(); // chatId -> { playerId, username, firstName, lastName, lastTouchAt }
  const pendingEvents = new Map(); // gameKey -> array of ops
  const pendingErrors = [];
  let pendingCount = 0;
  let flushTimer = null;

  function getCfg() {
    try {
      return getConfigFn?.()?.audit || {};
    } catch {
      return {};
    }
  }

  function isEnabled() {
    const c = getCfg();
    return c.enabled !== false;
  }

  function getGlobal() {
    if (globalHandle) return globalHandle;
    fs.mkdirSync(auditDir, { recursive: true });
    globalHandle = initGlobalDb(openSqlite(path.join(auditDir, "global.sqlite")));
    return globalHandle;
  }

  function gameKeyFor(game) {
    if (!game || !game.id) return null;
    const isUpload = Boolean(game.isUserUpload || String(game.id).startsWith("u:"));
    if (isUpload && getCfg().logUserUploads === false) return null;
    const bucket = isUpload ? "uploads" : "games";
    const slug = safeSlug(game.id);
    return `${bucket}/${slug}`;
  }

  function gameDbPathFor(key) {
    const [bucket, slug] = key.split("/");
    return path.join(bucket === "uploads" ? uploadsDir : gamesDir, `${slug}.sqlite`);
  }

  function getGameHandle(key) {
    if (!key) return null;
    const existing = gamePool.get(key);
    if (existing) {
      gamePool.delete(key);
      gamePool.set(key, existing);
      return existing;
    }
    const maxOpen = Math.max(4, Number(getCfg().maxOpenDbs) || 20);
    while (gamePool.size >= maxOpen) {
      const oldestKey = gamePool.keys().next().value;
      const oldest = gamePool.get(oldestKey);
      gamePool.delete(oldestKey);
      try {
        oldest?.db?.close();
      } catch {
        /* ignore */
      }
    }
    const handle = initGameDb(openSqlite(gameDbPathFor(key)));
    gamePool.set(key, handle);
    return handle;
  }

  function saveQuestBlobIfNeeded(sha256, bytes) {
    const cfg = getCfg();
    if (cfg.saveQuestBlobs === false) return false;
    if (!sha256 || !bytes || bytes.length === 0) return false;
    const maxBytes = Number(cfg.maxBlobBytes) || 2 * 1024 * 1024;
    if (bytes.length > maxBytes) return false;
    try {
      fs.mkdirSync(blobsDir, { recursive: true });
      const dst = path.join(blobsDir, `${sha256}.gz`);
      if (fs.existsSync(dst)) return true;
      const gz = zlib.gzipSync(bytes, { level: 6 });
      const tmp = `${dst}.${process.pid}.${Date.now()}.tmp`;
      fs.writeFileSync(tmp, gz);
      fs.renameSync(tmp, dst);
      return true;
    } catch (err) {
      console.error("[playqst-audit] saveQuestBlob failed:", err?.message || err);
      return false;
    }
  }

  function putPlayerCache(chatId, rec) {
    if (playerCache.has(chatId)) playerCache.delete(chatId);
    playerCache.set(chatId, rec);
    while (playerCache.size > MAX_PLAYER_CACHE) {
      playerCache.delete(playerCache.keys().next().value);
    }
  }

  function ensurePlayer(chatId, userObj = null) {
    if (!isEnabled() || !chatId) return 0;
    try {
      const now = Date.now();
      const uname = String(userObj?.username || "").trim().slice(0, 64);
      const fname = String(userObj?.first_name || "").trim().slice(0, 64);
      const lname = String(userObj?.last_name || "").trim().slice(0, 64);
      const cached = playerCache.get(chatId);
      if (cached) {
        const changed = Boolean(
          userObj && (
            (uname && uname !== cached.username) ||
            (fname && fname !== cached.firstName) ||
            (lname && lname !== cached.lastName)
          )
        );
        if (!changed && now - cached.lastTouchAt < 5 * 60 * 1000) {
          putPlayerCache(chatId, cached);
          return cached.playerId;
        }
        const g = getGlobal();
        const nextU = uname || cached.username;
        const nextF = fname || cached.firstName;
        const nextL = lname || cached.lastName;
        g.stTouchPlayer.run(nextU, nextF, nextL, now, cached.playerId);
        cached.username = nextU;
        cached.firstName = nextF;
        cached.lastName = nextL;
        cached.lastTouchAt = now;
        putPlayerCache(chatId, cached);
        return cached.playerId;
      }

      const g = getGlobal();
      const row = g.stGetPlayer.get(chatId);
      if (row) {
        const nextU = uname || row.username || "";
        const nextF = fname || row.first_name || "";
        const nextL = lname || row.last_name || "";
        g.stTouchPlayer.run(nextU, nextF, nextL, now, row.player_id);
        putPlayerCache(chatId, {
          playerId: Number(row.player_id),
          username: nextU,
          firstName: nextF,
          lastName: nextL,
          lastTouchAt: now,
        });
        return Number(row.player_id);
      }

      const ins = g.stInsertPlayer.run(chatId, uname, fname, lname, now, now);
      const playerId = Number(ins.lastInsertRowid) || 0;
      if (playerId > 0) {
        putPlayerCache(chatId, {
          playerId,
          username: uname,
          firstName: fname,
          lastName: lname,
          lastTouchAt: now,
        });
      }
      return playerId;
    } catch (err) {
      console.error("[playqst-audit] ensurePlayer error:", err?.message || err);
      return 0;
    }
  }

  function ensureVersionOnHandle(h, sha256, virtualFile, bytes) {
    if (!h || !sha256) return;
    if (h.knownVersions.has(sha256)) return;
    const now = Date.now();
    const row = h.stGetVersion.get(sha256);
    if (row) {
      h.stTouchVersion.run(now, sha256);
      h.knownVersions.add(sha256);
      return;
    }
    const maxRow = h.stMaxRev.get();
    const nextRev = (Number(maxRow?.m) || 0) + 1;
    const blobSaved = saveQuestBlobIfNeeded(sha256, bytes) ? 1 : 0;
    h.stInsertVersion.run(
      sha256,
      nextRev,
      String(virtualFile || "").slice(0, 160),
      bytes ? bytes.length : 0,
      blobSaved,
      now,
      now
    );
    h.knownVersions.add(sha256);
  }

  function startRun({
    chatId,
    user,
    game,
    questSha256,
    virtualFile,
    bytes,
    source = "catalog",
    client = "tg_bot",
    clientRunKey = "",
    engineVer = "",
    seed = 0,
    ts = Date.now(),
  }) {
    if (!isEnabled()) return 0;
    try {
      const key = gameKeyFor(game);
      if (!key) return 0;
      const playerId = ensurePlayer(chatId, user);
      if (!playerId) return 0;
      const h = getGameHandle(key);
      if (!h) return 0;
      ensureVersionOnHandle(h, questSha256, virtualFile, bytes);
      const cleanClient = String(client || "tg_bot").slice(0, 24);
      const cleanKey = String(clientRunKey || "").trim().slice(0, 64);
      const ins = h.stInsertRun.run(
        playerId,
        String(questSha256 || ""),
        String(source || "catalog"),
        cleanClient,
        String(engineVer || ""),
        Number(seed) || 0,
        ts,
        ts,
        cleanKey
      );
      return Number(ins.lastInsertRowid) || 0;
    } catch (err) {
      console.error("[playqst-audit] startRun error:", err?.message || err);
      return 0;
    }
  }

  function resolveOrCreateClientRun({
    chatId,
    user,
    game,
    client = "mini_app",
    clientRunKey = "",
    questSha256 = "",
    virtualFile = "",
    bytes = null,
    source = "catalog",
    engineVer = "",
    seed = 0,
    ts = Date.now(),
  }) {
    if (!isEnabled()) return { runId: 0, playerId: 0 };
    try {
      const key = gameKeyFor(game);
      if (!key) return { runId: 0, playerId: 0 };
      const playerId = ensurePlayer(chatId, user);
      if (!playerId) return { runId: 0, playerId: 0 };
      const h = getGameHandle(key);
      if (!h) return { runId: 0, playerId: 0 };
      if (questSha256) ensureVersionOnHandle(h, questSha256, virtualFile, bytes);
      const cleanKey = String(clientRunKey || "").trim().slice(0, 64);
      if (cleanKey) {
        const found = h.stFindClientRun.get(playerId, cleanKey);
        if (found?.run_id) {
          return { runId: Number(found.run_id), playerId };
        }
      }
      const ins = h.stInsertRun.run(
        playerId,
        String(questSha256 || ""),
        String(source || "catalog"),
        String(client || "mini_app").slice(0, 24),
        String(engineVer || ""),
        Number(seed) || 0,
        ts,
        ts,
        cleanKey
      );
      return { runId: Number(ins.lastInsertRowid) || 0, playerId };
    } catch (err) {
      console.error("[playqst-audit] resolveOrCreateClientRun error:", err?.message || err);
      return { runId: 0, playerId: 0 };
    }
  }

  function findClientRunId(chatId, game, clientRunKey = "") {
    if (!isEnabled() || !chatId || !clientRunKey) return 0;
    try {
      const key = gameKeyFor(game);
      if (!key) return 0;
      const cleanKey = String(clientRunKey || "").trim().slice(0, 64);
      if (!cleanKey) return 0;
      if (!gamePool.has(key) && !fs.existsSync(gameDbPathFor(key))) return 0;
      const playerId = ensurePlayer(chatId, null);
      if (!playerId) return 0;
      const h = getGameHandle(key);
      if (!h) return 0;
      const found = h.stFindClientRun.get(playerId, cleanKey);
      return found?.run_id ? Number(found.run_id) : 0;
    } catch {
      return 0;
    }
  }

  function ensureVersion(game, questSha256, virtualFile, bytes) {
    if (!isEnabled() || !questSha256) return;
    try {
      const key = gameKeyFor(game);
      if (!key) return;
      const h = getGameHandle(key);
      if (!h) return;
      ensureVersionOnHandle(h, questSha256, virtualFile, bytes);
    } catch (err) {
      console.error("[playqst-audit] ensureVersion error:", err?.message || err);
    }
  }

  function scheduleFlush() {
    const cfg = getCfg();
    const batchSize = Math.max(1, Number(cfg.flushBatchSize) || 50);
    if (pendingCount >= batchSize) {
      flush();
      return;
    }
    if (flushTimer) return;
    const intervalMs = Math.max(250, Number(cfg.flushIntervalMs) || 2500);
    flushTimer = setTimeout(() => {
      flushTimer = null;
      flush();
    }, intervalMs);
    if (typeof flushTimer.unref === "function") flushTimer.unref();
  }

  function recordStep(rec) {
    if (!isEnabled()) return;
    try {
      const key = gameKeyFor(rec.game);
      if (!key) return;
      const playerId = rec.playerId || ensurePlayer(rec.chatId, rec.user);
      if (!playerId) return;
      let list = pendingEvents.get(key);
      if (!list) {
        list = [];
        pendingEvents.set(key, list);
      }
      const thinkMs = Math.max(0, Math.min(MAX_THINK_MS, Math.round(Number(rec.thinkMs) || 0)));
      list.push({
        ts: Number(rec.ts) > 0 ? Math.round(Number(rec.ts)) : Date.now(),
        runId: Number(rec.runId) || 0,
        playerId,
        questSha256: String(rec.questSha256 || ""),
        turn: Number(rec.turn) || 0,
        eventType: String(rec.eventType || "step").slice(0, 32),
        locFrom: String(rec.locFrom || "").slice(0, 128),
        locTo: String(rec.locTo || "").slice(0, 128),
        visitedJson: JSON.stringify(Array.isArray(rec.visitedLocs) ? rec.visitedLocs.slice(0, 64) : []),
        actionText: String(rec.actionText || "").slice(0, 200),
        actionArg: String(rec.actionArg || "").slice(0, 200),
        vmState: String(rec.vmState || "").slice(0, 32),
        vmError: String(rec.vmError || "").slice(0, 500),
        endingKind: String(rec.endingKind || "").slice(0, 32),
        endingLoc: String(rec.endingLoc || "").slice(0, 128),
        latencyMs: Math.max(0, Math.round(Number(rec.latencyMs) || 0)),
        thinkMs,
        snapshot: rec.snapshot || null,
      });
      pendingCount++;
      scheduleFlush();
    } catch (err) {
      console.error("[playqst-audit] recordStep error:", err?.message || err);
    }
  }

  function recordBatch({
    chatId,
    user = null,
    game,
    client = "mini_app",
    clientRunKey = "",
    questSha256 = "",
    virtualFile = "",
    engineVer = "",
    seed = 0,
    source = "catalog",
    events = [],
  }) {
    if (!isEnabled() || !Array.isArray(events) || events.length === 0) {
      return { ok: true, runId: 0, accepted: 0 };
    }
    try {
      const key = gameKeyFor(game);
      if (!key) return { ok: true, runId: 0, accepted: 0 };
      const slice = events.slice(0, MAX_BATCH_EVENTS);
      const firstTs = Number(slice[0]?.ts) > 0 ? Math.round(Number(slice[0].ts)) : Date.now();
      const { runId, playerId } = resolveOrCreateClientRun({
        chatId,
        user,
        game,
        client,
        clientRunKey,
        questSha256,
        virtualFile,
        source,
        engineVer,
        seed,
        ts: firstTs,
      });
      if (!runId || !playerId) return { ok: false, runId: 0, accepted: 0 };

      const cfg = getCfg();
      const isUpload = Boolean(game?.isUserUpload || String(game?.id || "").startsWith("u:"));
      const allowInputText = cfg.logInputText !== false && !isUpload;

      let accepted = 0;
      for (const raw of slice) {
        if (!raw || typeof raw !== "object") continue;
        const evType = String(raw.eventType || raw.type || "step").slice(0, 32);
        let actionText = String(raw.actionText || "").slice(0, 200);
        let actionArg = String(raw.actionArg || "").slice(0, 200);
        if (evType === "input" && !allowInputText) {
          const rawLen = actionText.length || actionArg.length;
          actionText = "";
          actionArg = `[len:${rawLen}]`;
        }
        recordStep({
          ts: Number(raw.ts) > 0 ? Math.round(Number(raw.ts)) : Date.now(),
          chatId,
          playerId,
          user,
          game,
          runId,
          questSha256: String(raw.questSha256 || questSha256 || ""),
          turn: Math.max(0, Number(raw.turn) || 0),
          eventType: evType,
          locFrom: String(raw.locFrom || ""),
          locTo: String(raw.locTo || ""),
          visitedLocs: Array.isArray(raw.visitedLocs) ? raw.visitedLocs : [],
          actionText,
          actionArg,
          vmState: String(raw.vmState || ""),
          vmError: String(raw.vmError || ""),
          endingKind: String(raw.endingKind || ""),
          endingLoc: String(raw.endingLoc || ""),
          latencyMs: Math.max(0, Math.round(Number(raw.latencyMs) || 0)),
          thinkMs: Math.max(0, Math.min(MAX_THINK_MS, Math.round(Number(raw.thinkMs) || 0))),
        });
        accepted++;
      }
      return { ok: true, runId, accepted };
    } catch (err) {
      console.error("[playqst-audit] recordBatch error:", err?.message || err);
      return { ok: false, runId: 0, accepted: 0 };
    }
  }

  function recordComment({ chatId, user, game, runId = 0, questSha256 = "", turn = 0, loc = "", visitedLocs = [], text = "", stateBlob = null, gssBlob = null, screenJson = "" }) {
    if (!isEnabled()) return { ok: false, id: 0, playerId: 0 };
    try {
      const key = gameKeyFor(game);
      if (!key) return { ok: false, id: 0, playerId: 0 };
      const playerId = ensurePlayer(chatId, user);
      if (!playerId) return { ok: false, id: 0, playerId: 0 };
      const h = getGameHandle(key);
      if (!h) return { ok: false, id: 0, playerId: 0 };
      const now = Date.now();
      const vJson = JSON.stringify(Array.isArray(visitedLocs) ? visitedLocs.slice(0, 64) : []);
      const cleanText = String(text || "").trim().slice(0, 2000);
      if (!cleanText) return { ok: false, id: 0, playerId };
      let commentId = 0;
      h.db.exec("BEGIN");
      try {
        const ins = h.stInsertComment.run(
          now,
          Number(runId) || 0,
          playerId,
          String(questSha256 || ""),
          Number(turn) || 0,
          String(loc || "").slice(0, 128),
          vJson,
          cleanText
        );
        commentId = Number(ins.lastInsertRowid) || 0;
        if (stateBlob || screenJson) {
          h.stInsertSnapshot.run(
            now,
            Number(runId) || 0,
            playerId,
            Number(turn) || 0,
            "comment",
            commentId,
            stateBlob ? Buffer.from(stateBlob) : null,
            gssBlob ? Buffer.from(gssBlob) : null,
            String(screenJson || "")
          );
        }
        h.db.exec("COMMIT");
      } catch (inner) {
        try { h.db.exec("ROLLBACK"); } catch { /* ignore */ }
        throw inner;
      }
      return { ok: true, id: commentId, playerId };
    } catch (err) {
      console.error("[playqst-audit] recordComment error:", err?.message || err);
      return { ok: false, id: 0, playerId: 0 };
    }
  }

  function recordAdminMessage({ chatId, user, kind = "admin", questId = "", turn = 0, loc = "", text = "" }) {
    if (!isEnabled()) return { ok: false, id: 0, playerId: 0 };
    try {
      const playerId = ensurePlayer(chatId, user);
      const g = getGlobal();
      const now = Date.now();
      const cleanText = String(text || "").trim().slice(0, 2000);
      if (!cleanText) return { ok: false, id: 0, playerId };
      const ins = g.stInsertAdminMsg.run(
        now,
        playerId,
        Number(chatId) || 0,
        String(kind || "admin").slice(0, 16),
        String(questId || "").slice(0, 80),
        Number(turn) || 0,
        String(loc || "").slice(0, 128),
        cleanText
      );
      return { ok: true, id: Number(ins.lastInsertRowid) || 0, playerId };
    } catch (err) {
      console.error("[playqst-audit] recordAdminMessage error:", err?.message || err);
      return { ok: false, id: 0, playerId: 0 };
    }
  }

  function recordBotError({ chatId = 0, user = null, questId = "", scope = "bot", err }) {
    if (!isEnabled()) return;
    try {
      const playerId = chatId ? ensurePlayer(chatId, user) : 0;
      pendingErrors.push({
        ts: Date.now(),
        playerId,
        chatId: Number(chatId) || 0,
        questId: String(questId || "").slice(0, 80),
        scope: String(scope || "bot").slice(0, 32),
        message: String(err?.message || err || "Unknown error").slice(0, 500),
        stack: String(err?.stack || "").slice(0, 2000),
      });
      pendingCount++;
      scheduleFlush();
    } catch (e) {
      console.error("[playqst-audit] recordBotError failed:", e?.message || e);
    }
  }

  function flush() {
    if (flushTimer) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
    if (pendingEvents.size === 0 && pendingErrors.length === 0) {
      pendingCount = 0;
      return;
    }
    const evSnapshot = new Map(pendingEvents);
    pendingEvents.clear();
    const errSnapshot = pendingErrors.splice(0, pendingErrors.length);
    pendingCount = 0;

    for (const [key, list] of evSnapshot.entries()) {
      if (!list || list.length === 0) continue;
      try {
        const h = getGameHandle(key);
        if (!h) continue;
        h.db.exec("BEGIN");
        try {
          for (const ev of list) {
            const ins = h.stInsertEvent.run(
              ev.ts,
              ev.runId,
              ev.playerId,
              ev.questSha256,
              ev.turn,
              ev.eventType,
              ev.locFrom,
              ev.locTo,
              ev.visitedJson,
              ev.actionText,
              ev.actionArg,
              ev.vmState,
              ev.vmError,
              ev.endingKind,
              ev.latencyMs,
              ev.thinkMs || 0
            );
            const evId = Number(ins.lastInsertRowid) || 0;
            if (ev.runId > 0) {
              const endedAt = ev.endingKind ? ev.ts : 0;
              h.stUpdateRun.run(
                ev.ts,
                NEW_SESSION_GAP_MS,
                ev.thinkMs || 0,
                ev.ts,
                ev.turn,
                ev.questSha256,
                ev.questSha256,
                endedAt,
                endedAt,
                ev.endingKind,
                ev.endingKind,
                ev.endingLoc,
                ev.endingLoc,
                ev.runId
              );
            }
            if (ev.snapshot) {
              const reason = String(ev.snapshot.reason || "vm_error");
              let allowSnap = true;
              if (reason === "vm_error" && ev.runId > 0) {
                const cnt = h.vmErrSnapCounts.get(ev.runId) || 0;
                if (cnt >= MAX_VM_ERR_SNAPSHOTS_PER_RUN) {
                  allowSnap = false;
                } else {
                  if (h.vmErrSnapCounts.size > 500) h.vmErrSnapCounts.clear();
                  h.vmErrSnapCounts.set(ev.runId, cnt + 1);
                }
              }
              if (allowSnap) {
                h.stInsertSnapshot.run(
                  ev.ts,
                  ev.runId,
                  ev.playerId,
                  ev.turn,
                  reason,
                  evId,
                  ev.snapshot.stateBlob ? Buffer.from(ev.snapshot.stateBlob) : null,
                  ev.snapshot.gssBlob ? Buffer.from(ev.snapshot.gssBlob) : null,
                  String(ev.snapshot.screenJson || "")
                );
              }
            }
          }
          h.db.exec("COMMIT");
        } catch (inner) {
          try { h.db.exec("ROLLBACK"); } catch { /* ignore */ }
          throw inner;
        }
      } catch (err) {
        console.error(`[playqst-audit] flush(${key}) error:`, err?.message || err);
      }
    }

    if (errSnapshot.length > 0) {
      try {
        const g = getGlobal();
        g.db.exec("BEGIN");
        try {
          for (const e of errSnapshot) {
            g.stInsertBotErr.run(e.ts, e.playerId, e.chatId, e.questId, e.scope, e.message, e.stack);
          }
          g.db.exec("COMMIT");
        } catch (inner) {
          try { g.db.exec("ROLLBACK"); } catch { /* ignore */ }
          throw inner;
        }
      } catch (err) {
        console.error("[playqst-audit] flush(errors) error:", err?.message || err);
      }
    }
  }

  function close() {
    flush();
    playerCache.clear();
    for (const h of gamePool.values()) {
      try { h?.db?.close(); } catch { /* ignore */ }
    }
    gamePool.clear();
    if (globalHandle) {
      try { globalHandle.db.close(); } catch { /* ignore */ }
      globalHandle = null;
    }
  }

  return {
    ensurePlayer,
    ensureVersion,
    findClientRunId,
    startRun,
    recordStep,
    recordBatch,
    recordComment,
    recordAdminMessage,
    recordBotError,
    flush,
    close,
  };
}
