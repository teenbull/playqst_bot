/**
 * Слой REST API для Telegram Mini App (playqst_bot).
 * Каталог с прогрессом, выдача байтов квестов, общие сохранения/слоты и обратная связь.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { sha256Hex, toVirtualQuestName } from "./bot_uploads.mjs";
import {
  convertArchiveToQuestBytes,
  extractQuestLinksFromHtml,
  fetchSafeUrl,
  needsArchiveConversion,
} from "./bot_import.mjs";
import { isScreenFinished } from "./bot_catalog.mjs";
import { getGameDisplayName, primaryScreenLoc } from "./bot_render.mjs";

export const ASSET_MIME = Object.freeze({
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".mp3": "audio/mpeg",
  ".ogg": "audio/ogg",
  ".wav": "audio/wav",
  ".xml": "application/xml; charset=utf-8",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".woff2": "font/woff2",
});

export function parseByteRange(rangeHeader, totalSize) {
  const size = Number(totalSize) || 0;
  const raw = String(rangeHeader || "").trim();
  if (!raw) return null;
  if (size <= 0) return { invalid: true };
  const m = /^bytes=(\d*)-(\d*)$/i.exec(raw);
  if (!m) return { invalid: true };
  const [, startStr, endStr] = m;
  if (!startStr && !endStr) return { invalid: true };
  let start;
  let end;
  if (!startStr) {
    const suffix = Number.parseInt(endStr, 10);
    if (!Number.isFinite(suffix) || suffix <= 0) return { invalid: true };
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = Number.parseInt(startStr, 10);
    end = endStr ? Number.parseInt(endStr, 10) : size - 1;
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= size) {
      return { invalid: true };
    }
    if (end >= size) end = size - 1;
    if (end < start) return { invalid: true };
  }
  return { start, end, invalid: false };
}

export function resolveSafeAssetPath(rootDir, relPath) {
  const norm = String(relPath || "").trim().replace(/\\/g, "/");
  if (!norm || norm.includes("\0") || /[\x00-\x1f\x7f]/.test(norm)) {
    throw Object.assign(new Error("Invalid asset path"), { statusCode: 400 });
  }
  const segs = [];
  for (const s of norm.split("/")) {
    if (!s || s === ".") continue;
    if (s === "..") {
      throw Object.assign(new Error("Forbidden path traversal"), { statusCode: 403 });
    }
    segs.push(s);
  }
  if (segs.length === 0) {
    throw Object.assign(new Error("Empty asset path"), { statusCode: 400 });
  }
  const ext = path.extname(segs[segs.length - 1]).toLowerCase();
  const isMidiReq = ext === ".mid" || ext === ".midi";
  let mime = ASSET_MIME[ext];
  if (!mime && !isMidiReq) {
    throw Object.assign(new Error("Asset extension not allowed"), { statusCode: 403 });
  }

  const baseResolved = path.resolve(rootDir);
  let cur = baseResolved;
  for (let i = 0; i < segs.length; ++i) {
    const isLastSeg = i === segs.length - 1;
    const wantLow = segs[i].toLowerCase();
    let entries;
    try {
      entries = fs.readdirSync(cur);
    } catch {
      throw Object.assign(new Error("Asset not found"), { statusCode: 404 });
    }
    let matched = null;
    if (isLastSeg && isMidiReq) {
      const stemLow = wantLow.slice(0, -ext.length);
      for (const altExt of [".mp3", ".ogg", ".wav"]) {
        const wantAlt = stemLow + altExt;
        const hit = entries.find((name) => name.toLowerCase() === wantAlt);
        if (hit) {
          matched = hit;
          mime = ASSET_MIME[altExt];
          break;
        }
      }
    } else {
      matched = entries.find((name) => name.toLowerCase() === wantLow) || null;
    }
    if (!matched) {
      throw Object.assign(new Error("Asset not found"), { statusCode: 404 });
    }
    cur = path.join(cur, matched);
    let lst;
    try {
      lst = fs.lstatSync(cur);
    } catch {
      throw Object.assign(new Error("Asset not found"), { statusCode: 404 });
    }
    if (lst.isSymbolicLink()) {
      throw Object.assign(new Error("Symlinks are not allowed"), { statusCode: 403 });
    }
    const isLast = i === segs.length - 1;
    if (isLast && !lst.isFile()) {
      throw Object.assign(new Error("Asset not found"), { statusCode: 404 });
    }
    if (!isLast && !lst.isDirectory()) {
      throw Object.assign(new Error("Asset not found"), { statusCode: 404 });
    }
  }
  const finalResolved = path.resolve(cur);
  if (!finalResolved.startsWith(baseResolved + path.sep)) {
    throw Object.assign(new Error("Forbidden"), { statusCode: 403 });
  }
  const st = fs.statSync(finalResolved);
  return {
    filePath: finalResolved,
    mime,
    size: st.size,
    mtimeMs: st.mtimeMs,
    etag: `W/"${st.size}-${Math.floor(st.mtimeMs)}"`,
  };
}

function safeEqualHex(a, b) {
  const ab = Buffer.from(String(a || ""), "utf8");
  const bb = Buffer.from(String(b || ""), "utf8");
  if (ab.length !== bb.length) return false;
  return crypto.timingSafeEqual(ab, bb);
}

export function verifyTelegramInitData(rawInitData, botToken, nowSec = Math.floor(Date.now() / 1000)) {
  const token = String(botToken || "").trim();
  const raw = String(rawInitData || "").trim();
  if (!token || !raw || raw.length > 8192) return null;
  let params;
  try {
    params = new URLSearchParams(raw);
  } catch {
    return null;
  }
  const hash = (params.get("hash") || "").trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(hash)) return null;
  const authDate = Number.parseInt(params.get("auth_date") || "0", 10);
  if (!Number.isFinite(authDate) || authDate <= 0) return null;
  if (Math.abs(nowSec - authDate) > 172800) return null;

  const pairs = [];
  for (const [k, v] of params.entries()) {
    if (k === "hash") continue;
    pairs.push([k, v]);
  }
  pairs.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const checkStr = pairs.map(([k, v]) => `${k}=${v}`).join("\n");
  const secretKey = crypto.createHmac("sha256", "WebAppData").update(token).digest();
  const calc = crypto.createHmac("sha256", secretKey).update(checkStr).digest("hex");
  if (!safeEqualHex(calc, hash)) return null;

  let user = null;
  try {
    user = JSON.parse(params.get("user") || "null");
  } catch {
    return null;
  }
  const chatId = Number(user?.id);
  if (!Number.isSafeInteger(chatId) || chatId <= 0) return null;
  return { chatId, user };
}

export function verifyTelegramLoginData(payload, botToken, nowSec = Math.floor(Date.now() / 1000)) {
  const token = String(botToken || "").trim();
  if (!token || !payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  const hash = String(payload.hash || "").trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(hash)) return null;
  const authDate = Number.parseInt(String(payload.auth_date || "0"), 10);
  if (!Number.isFinite(authDate) || authDate <= 0) return null;
  if (Math.abs(nowSec - authDate) > 86400) return null;
  const chatId = Number(payload.id);
  if (!Number.isSafeInteger(chatId) || chatId <= 0) return null;

  const pairs = [];
  for (const [k, v] of Object.entries(payload)) {
    if (k === "hash" || v === undefined || v === null) continue;
    pairs.push([k, String(v)]);
  }
  pairs.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const checkStr = pairs.map(([k, v]) => `${k}=${v}`).join("\n");
  const secretKey = crypto.createHash("sha256").update(token).digest();
  const calc = crypto.createHmac("sha256", secretKey).update(checkStr).digest("hex");
  if (!safeEqualHex(calc, hash)) return null;

  return {
    chatId,
    user: {
      id: chatId,
      first_name: String(payload.first_name || "").slice(0, 64),
      last_name: String(payload.last_name || "").slice(0, 64),
      username: String(payload.username || "").slice(0, 64),
    },
  };
}

export function createWebSessionToken(
  auth,
  botToken,
  nowSec = Math.floor(Date.now() / 1000),
  ttlSec = 30 * 86400
) {
  const token = String(botToken || "").trim();
  const chatId = Number(auth?.chatId);
  if (!token || !Number.isSafeInteger(chatId) || chatId <= 0) return "";
  const u = auth?.user || {};
  const bodyObj = {
    cid: chatId,
    u: {
      id: chatId,
      first_name: String(u.first_name || "").slice(0, 64),
      last_name: String(u.last_name || "").slice(0, 64),
      username: String(u.username || "").slice(0, 64),
    },
    iat: nowSec,
    exp: nowSec + Math.max(60, Number(ttlSec) || 30 * 86400),
  };
  const bodyB64 = Buffer.from(JSON.stringify(bodyObj), "utf8").toString("base64url");
  const secret = crypto.createHmac("sha256", "PlayQstWebSession").update(token).digest();
  const sigB64 = crypto.createHmac("sha256", secret).update(bodyB64).digest("base64url");
  return `${bodyB64}.${sigB64}`;
}

export function verifyWebSessionToken(rawToken, botToken, nowSec = Math.floor(Date.now() / 1000)) {
  const token = String(botToken || "").trim();
  const raw = String(rawToken || "").trim();
  if (!token || !raw || raw.length > 2048) return null;
  const dot = raw.indexOf(".");
  if (dot <= 0 || dot !== raw.lastIndexOf(".") || dot >= raw.length - 1) return null;
  const bodyB64 = raw.slice(0, dot);
  const sigB64 = raw.slice(dot + 1);
  const secret = crypto.createHmac("sha256", "PlayQstWebSession").update(token).digest();
  const expected = crypto.createHmac("sha256", secret).update(bodyB64).digest("base64url");
  if (!safeEqualHex(expected, sigB64)) return null;
  let data = null;
  try {
    data = JSON.parse(Buffer.from(bodyB64, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  const chatId = Number(data?.cid);
  const exp = Number(data?.exp);
  if (!Number.isSafeInteger(chatId) || chatId <= 0) return null;
  if (!Number.isFinite(exp) || nowSec > exp) return null;
  return { chatId, user: data.u && typeof data.u === "object" ? data.u : { id: chatId } };
}

export function parseCookieHeader(rawHeader) {
  const out = {};
  const str = String(rawHeader || "");
  if (!str) return out;
  for (const part of str.split(";")) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    const k = part.slice(0, eq).trim();
    const v = part.slice(eq + 1).trim();
    if (!k) continue;
    try {
      out[k] = decodeURIComponent(v);
    } catch {
      out[k] = v;
    }
  }
  return out;
}

export function createBotLoginStore({
  ttlMs = 5 * 60 * 1000,
  maxPending = 500,
  nowFn = () => Date.now(),
} = {}) {
  const pending = new Map();

  function prune(now = nowFn()) {
    for (const [k, rec] of pending.entries()) {
      if (now >= rec.expiresAt) pending.delete(k);
    }
    while (pending.size >= maxPending) {
      const oldest = pending.keys().next().value;
      if (oldest === undefined) break;
      pending.delete(oldest);
    }
  }

  function start() {
    const now = nowFn();
    prune(now);
    const token = crypto.randomBytes(16).toString("base64url");
    const pollSecret = crypto.randomBytes(16).toString("base64url");
    pending.set(token, {
      pollSecret,
      expiresAt: now + ttlMs,
      auth: null,
    });
    return { token, pollSecret, expiresInMs: ttlMs };
  }

  function approve(token, chatId, user = null) {
    const tok = String(token || "").trim();
    const cid = Number(chatId);
    if (!tok || !Number.isSafeInteger(cid) || cid <= 0) return false;
    const rec = pending.get(tok);
    if (!rec) return false;
    if (nowFn() >= rec.expiresAt) {
      pending.delete(tok);
      return false;
    }
    if (rec.auth) return false;
    rec.auth = {
      chatId: cid,
      user: {
        id: cid,
        first_name: String(user?.first_name || "").slice(0, 64),
        last_name: String(user?.last_name || "").slice(0, 64),
        username: String(user?.username || "").slice(0, 64),
      },
    };
    return true;
  }

  function poll(token, pollSecret) {
    const tok = String(token || "").trim();
    if (!tok) return { status: "expired" };
    const rec = pending.get(tok);
    if (!rec) return { status: "expired" };
    if (nowFn() >= rec.expiresAt) {
      pending.delete(tok);
      return { status: "expired" };
    }
    if (!safeEqualHex(rec.pollSecret, String(pollSecret || ""))) {
      return { status: "invalid" };
    }
    if (!rec.auth) return { status: "pending" };
    const auth = rec.auth;
    pending.delete(tok);
    return { status: "ok", auth };
  }

  function clear() {
    pending.clear();
  }

  return { start, approve, poll, clear };
}

function parseScreenJson(raw) {
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export function createMiniAppApi({
  gamesDir = "",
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
  stDeleteScriptSlots = null,
  stSetActive,
  stClearActive,
  stGetMark,
  stListMarks,
  stUpsertMark,
  notifyAdmins,
}) {
  async function syncMiniAppMenuButton(api) {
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

  function getMiniAppCatalog(chatId = 0) {
    const cat = loadCatalog();
    const playedMap = new Map();
    const marksObj = {};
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
          createdAt: Number(r.created_at) || 0,
          updatedAt: Number(r.updated_at) || 0,
          completedAt: Number(r.completed_at) || 0,
          playMs: Number(r.play_ms) || 0,
          finished,
          completed,
        });
      }
      if (stListMarks) {
        for (const m of stListMarks.all(chatId)) {
          if (!m?.quest_id) continue;
          const done = m.done_override === null || m.done_override === undefined
            ? null
            : Number(m.done_override) === 1;
          marksObj[m.quest_id] = {
            done,
            fav: Boolean(m.favorite),
            doneAt: Number(m.done_at) || 0,
            favAt: Number(m.fav_at) || 0,
            updatedAt: Number(m.updated_at) || 0,
          };
        }
      }
      userQuests = uploads.listUserQuests(chatId).map((q) => {
        const mk = marksObj[q.id] || null;
        return {
          id: q.id,
          title: getGameDisplayName(q),
          origName: q.origName || "",
          isUserUpload: true,
          completed: Boolean(playedMap.get(q.id)?.completed),
          doneOverride: mk ? mk.done : null,
          fav: mk ? mk.fav : false,
        };
      });
    }
    const cfg = getBotConfig?.();
    return {
      title: cat.title,
      greeting: cat.greeting || "",
      pageSize: Number(cfg?.miniApp?.pageSize) || 100,
      categories: cat.categories.map((c) => ({
        id: c.id,
        title: c.title,
        cycle: Boolean(c.cycle),
        chat: c.chat !== false,
      })),
      games: cat.games.map((g) => {
        const mk = marksObj[g.id] || null;
        return {
          id: g.id,
          title: g.title,
          author: g.author,
          year: g.year || null,
          description: g.description,
          categories: g.categories,
          chat: g.chat,
          theme: g.theme || "",
          monospace: g.monospace,
          cols: g.cols ?? null,
          joinLines: g.joinLines ?? null,
          fontScale: g.fontScale ?? null,
          decorMode: g.decorMode || "",
          btnLayout: g.btnLayout || "",
          btnAlign: g.btnAlign || "",
          btnTxtAlign: g.btnTxtAlign || "",
          hotkeys: g.hotkeys ?? null,
          bar_color: g.bar_color || "",
          bar_hide: g.bar_hide ?? null,
          noecho: g.noecho ?? false,
          indent: g.indent ?? null,
          overflow: g.overflow ?? false,
          autofit: g.autofit ?? false,
          clipLong: g.clipLong ?? false,
          features: g.features,
          next: g.next,
          hooks: g.hooks,
          hasFile: Boolean(g.file),
          hasUrl: Boolean(g.url),
          completed: Boolean(playedMap.get(g.id)?.completed),
          doneOverride: mk ? mk.done : null,
          fav: mk ? mk.fav : false,
        };
      }),
      marks: marksObj,
      played: Array.from(playedMap.values()),
      userQuests,
    };
  }

  async function getMiniAppQuestBytes(api, chatId, questId) {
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
      entry: pkg.entry || "",
      sha256: pkg.sha256 || sha256Hex(pkg.bytes),
      game,
    };
  }

  function getMiniAppSave(chatId, questId) {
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
      createdAt: Number(row.created_at) || 0,
      updatedAt: Number(row.updated_at) || 0,
      completedAt: Number(row.completed_at) || 0,
      playMs: Number(row.play_ms) || 0,
      slots,
    };
  }

  function putMiniAppSave(chatId, questId, body, user = null) {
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
    const deltaPlayMs = Math.max(0, Math.min(3600000, Math.round(Number(body?.delta_play_ms) || 0)));
    let nextRunId = Number(body?.audit_run_id) > 0 ? Number(body.audit_run_id) : 0;
    if (!nextRunId && typeof body?.client_run_key === "string" && body.client_run_key.trim()) {
      nextRunId = audit.findClientRunId?.(chatId, game, body.client_run_key) || 0;
    }
    if (!nextRunId) {
      nextRunId = Number(prev?.audit_run_id) || 0;
    }
    const now = Date.now();

    audit.ensurePlayer(chatId, user);
    if (body?.resetSlots) {
      stDeleteSlots.run(chatId, questId);
    } else if (body?.resetScriptSlots && stDeleteScriptSlots) {
      stDeleteScriptSlots.run(chatId, questId);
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
      nextRunId,
      questSha,
      completed,
      now,
      completed ? now : 0,
      deltaPlayMs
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

  async function postMiniAppFeedback(api, chatId, body, user = null) {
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

    let fbRunId = Number(saveRow?.audit_run_id) || 0;
    if (!fbRunId && typeof body?.client_run_key === "string" && body.client_run_key.trim()) {
      fbRunId = audit.findClientRunId?.(chatId, game, body.client_run_key) || 0;
    }
    const commentRes = audit.recordComment({
      chatId,
      user,
      game,
      runId: fbRunId,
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

  function putMiniAppMark(chatId, questId, body, user = null) {
    if (!chatId) throw Object.assign(new Error("Unauthorized"), { statusCode: 401 });
    const id = String(questId || "").trim();
    if (!id) throw Object.assign(new Error("Missing quest id"), { statusCode: 400 });
    const game = resolveGame(chatId, id);
    if (!game) throw Object.assign(new Error("Quest not found"), { statusCode: 404 });

    const prev = stGetMark ? stGetMark.get(chatId, game.id) : null;
    const now = Date.now();

    let doneOverride = prev ? prev.done_override : null;
    let doneAt = Number(prev?.done_at) || 0;
    if (body && Object.prototype.hasOwnProperty.call(body, "done")) {
      if (body.done === true) {
        doneOverride = 1;
        doneAt = now;
      } else if (body.done === false) {
        doneOverride = 0;
        doneAt = 0;
      } else if (body.done === null) {
        doneOverride = null;
        doneAt = 0;
      } else {
        throw Object.assign(new Error("Invalid done value"), { statusCode: 400 });
      }
    }

    let favorite = prev ? Number(prev.favorite) || 0 : 0;
    let favAt = Number(prev?.fav_at) || 0;
    if (body && Object.prototype.hasOwnProperty.call(body, "fav")) {
      if (typeof body.fav !== "boolean") {
        throw Object.assign(new Error("Invalid fav value"), { statusCode: 400 });
      }
      favorite = body.fav ? 1 : 0;
      favAt = body.fav ? now : 0;
    }

    audit.ensurePlayer(chatId, user);
    stUpsertMark.run(chatId, game.id, doneOverride, favorite, doneAt, favAt, now);

    return {
      ok: true,
      questId: game.id,
      done: doneOverride === null || doneOverride === undefined ? null : doneOverride === 1,
      fav: favorite === 1,
      doneAt,
      favAt,
      updatedAt: now,
    };
  }

  function postMiniAppAudit(chatId, body, user = null) {
    if (!chatId) throw Object.assign(new Error("Unauthorized"), { statusCode: 401 });
    const questId = String(body?.questId || "").trim();
    const game = questId ? resolveGame(chatId, questId) : null;
    if (!game) throw Object.assign(new Error("Quest not found"), { statusCode: 404 });
    const events = Array.isArray(body?.events) ? body.events : null;
    if (!events || events.length === 0) {
      throw Object.assign(new Error("Missing events array"), { statusCode: 400 });
    }
    const source = game.isUserUpload ? (game.sourceUrl ? "url" : "upload") : "catalog";
    const res = audit.recordBatch({
      chatId,
      user,
      game,
      client: "mini_app",
      clientRunKey: String(body?.clientRunKey || "").trim().slice(0, 64),
      questSha256: String(body?.questSha256 || body?.quest_sha256 || "").trim().slice(0, 64),
      virtualFile: String(body?.virtualFile || game.file || `${game.id}.qst`).slice(0, 160),
      engineVer: String(body?.engineVer || "").trim().slice(0, 32),
      seed: Number(body?.seed) || 0,
      source,
      events,
    });
    return { ok: Boolean(res?.ok), runId: Number(res?.runId) || 0, accepted: Number(res?.accepted) || 0 };
  }

  function getMiniAppAsset(chatId, questId, relPath) {
    const id = String(questId || "").trim();
    if (!id) throw Object.assign(new Error("Missing quest id"), { statusCode: 400 });
    if (id.startsWith("u:")) {
      throw Object.assign(new Error("Asset not found"), { statusCode: 404 });
    }
    const game = resolveGame(chatId || 0, id);
    if (!game || !game.file || !gamesDir) {
      throw Object.assign(new Error("Asset not found"), { statusCode: 404 });
    }
    const gamesRoot = path.resolve(gamesDir);
    const fullQuest = path.resolve(gamesRoot, game.file);
    const gameDir = path.dirname(fullQuest);
    if (!gameDir.startsWith(gamesRoot + path.sep)) {
      throw Object.assign(new Error("Asset not found"), { statusCode: 404 });
    }
    return resolveSafeAssetPath(gameDir, relPath);
  }

  async function postMiniAppImportUrl(rawUrl, allowPageScan = true, wantEntry = "") {
    const cfg = getBotConfig();
    if (!cfg?.urlImport?.enabled) {
      throw Object.assign(new Error("Загрузка по ссылке временно отключена."), { statusCode: 403, userError: true });
    }
    const cleanUrl = String(rawUrl || "").trim();
    if (!cleanUrl) {
      throw Object.assign(new Error("Укажите ссылку http:// или https://."), { statusCode: 400, userError: true });
    }

    const fetched = await fetchSafeUrl(cleanUrl, cfg.urlImport);
    if (!fetched.bytes || fetched.bytes.length === 0) {
      throw Object.assign(new Error("По ссылке получен пустой ответ."), { statusCode: 400, userError: true });
    }

    if (fetched.isHtml) {
      if (!allowPageScan) {
        throw Object.assign(new Error("По ссылке открылась HTML-страница, а не файл квеста."), { statusCode: 400, userError: true });
      }
      const links = extractQuestLinksFromHtml(
        fetched.bytes,
        fetched.finalUrl,
        cfg.uploads.allowedExtensions,
        cfg.urlImport.maxPageChoices
      );
      if (links.length === 0) {
        throw Object.assign(new Error("На этой странице не найдено ссылок на файлы квестов."), { statusCode: 404, userError: true });
      }
      if (links.length === 1) {
        return postMiniAppImportUrl(links[0].url, false);
      }
      return {
        kind: "choices",
        host: fetched.host,
        pageUrl: fetched.finalUrl,
        links,
      };
    }

    const ext = (fetched.detectedExt || path.extname(fetched.filename || "").toLowerCase() || ".qst").toLowerCase();
    if (!cfg.uploads.allowedExtensions.includes(ext)) {
      const allowedStr = cfg.uploads.allowedExtensions.join(", ");
      throw Object.assign(
        new Error(`Формат ${ext || "без расширения"} не поддерживается (разрешены: ${allowedStr}).`),
        { statusCode: 400, userError: true }
      );
    }

    const origName = path.basename(
      path.extname(fetched.filename || "") ? fetched.filename : `${fetched.filename || "quest"}${ext}`
    );
    let questBytes = fetched.bytes;
    let virtualFile = toVirtualQuestName(origName, ext);

    const cleanEntry = typeof wantEntry === "string" ? wantEntry.trim() : "";
    if (needsArchiveConversion(ext) || ext === ".zip") {
      try {
        const conv = await convertArchiveToQuestBytes(fetched.bytes, origName, ext, cfg, {
          entry: cleanEntry,
          allowChoices: !cleanEntry,
        });
        if (conv?.kind === "entries") {
          return {
            kind: "entries",
            origName,
            sourceUrl: fetched.finalUrl,
            entries: conv.entries,
          };
        }
        questBytes = conv.bytes;
        virtualFile = conv.virtualName;
      } catch (err) {
        if (needsArchiveConversion(ext)) throw err;
        /* Для обычного .zip оставляем как .qsz, если распаковщик не понадобился */
      }
    }

    const stem = path.basename(origName, path.extname(origName)) || "Квест";
    return {
      kind: "quest",
      bytes: questBytes,
      virtualFile,
      origName,
      title: stem,
      sha256: sha256Hex(questBytes),
      sourceUrl: fetched.finalUrl,
    };
  }

  async function postMiniAppImportFile(rawBytes, origName, wantEntry = "") {
    const cfg = getBotConfig();
    if (!cfg?.uploads?.enabled) {
      throw Object.assign(new Error("Загрузка файлов отключена."), { statusCode: 403, userError: true });
    }
    const cleanName = path.basename(String(origName || "archive.zip").trim() || "archive.zip");
    const ext = path.extname(cleanName).toLowerCase();
    if (!cfg.uploads.allowedExtensions.includes(ext)) {
      const allowedStr = cfg.uploads.allowedExtensions.join(", ");
      throw Object.assign(
        new Error(`Формат ${ext || "без расширения"} не поддерживается (разрешены: ${allowedStr}).`),
        { statusCode: 400, userError: true }
      );
    }
    if (!rawBytes || rawBytes.length === 0) {
      throw Object.assign(new Error("Файл пуст."), { statusCode: 400, userError: true });
    }
    if (cfg.uploads.maxFileBytes > 0 && rawBytes.length > cfg.uploads.maxFileBytes) {
      throw Object.assign(new Error("Файл превышает допустимый размер."), { statusCode: 413, userError: true });
    }

    const cleanEntry = typeof wantEntry === "string" ? wantEntry.trim() : "";
    let questBytes = rawBytes;
    let virtualFile = toVirtualQuestName(cleanName, ext);
    if (needsArchiveConversion(ext) || ext === ".zip") {
      const conv = await convertArchiveToQuestBytes(rawBytes, cleanName, ext, cfg, {
        entry: cleanEntry,
        allowChoices: !cleanEntry,
      });
      if (conv?.kind === "entries") {
        return {
          kind: "entries",
          origName: cleanName,
          entries: conv.entries,
        };
      }
      questBytes = conv.bytes;
      virtualFile = conv.virtualName;
    }

    const stem = path.basename(cleanName, path.extname(cleanName)) || "Квест";
    return {
      kind: "quest",
      bytes: questBytes,
      virtualFile,
      origName: cleanName,
      title: stem,
      sha256: sha256Hex(questBytes),
    };
  }

  const botLogins = createBotLoginStore();

  function touchMiniAppPlayer(chatId, user = null) {
    if (!chatId) return 0;
    return audit.ensurePlayer(chatId, user);
  }

  return {
    syncMiniAppMenuButton,
    touchMiniAppPlayer,
    startBotWebLogin: botLogins.start,
    approveBotWebLogin: botLogins.approve,
    pollBotWebLogin: botLogins.poll,
    clearBotWebLogins: botLogins.clear,
    getMiniAppCatalog,
    getMiniAppQuestBytes,
    getMiniAppAsset,
    getMiniAppSave,
    putMiniAppSave,
    putMiniAppMark,
    postMiniAppAudit,
    postMiniAppFeedback,
    postMiniAppImportUrl,
    postMiniAppImportFile,
  };
}
