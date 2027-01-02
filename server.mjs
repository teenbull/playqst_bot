#!/usr/bin/env node
/**
 * playqst_bot HTTP webhook runner (Node.js 22+, zero npm dependencies).
 * Слушает строго 127.0.0.1:8081 за Caddy (/webhook/playqst).
 * Секреты (TG_BOT_TOKEN, TG_WEBHOOK_SECRET) читаются из окружения (/etc/bots/playqst_bot.env).
 */

import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  createWebSessionToken,
  parseByteRange,
  parseCookieHeader,
  verifyTelegramInitData as verifyInitDataWithToken,
  verifyTelegramLoginData as verifyLoginDataWithToken,
  verifyWebSessionToken,
} from "./bot_miniapp.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const HOST = process.env.BIND_HOST || "127.0.0.1";
const PORT = Number.parseInt(process.env.PORT || "8081", 10);
const WEBHOOK_PATH = process.env.WEBHOOK_PATH || "/webhook/playqst";
const WEBAPP_PREFIX = "/playqst";
const WEBAPP_DIR = process.env.WEBAPP_DIR || path.join(__dirname, "webapp");
const WASM_DIR = process.env.DEPLOY_WASM_DIR || path.join(__dirname, "deploy", "wasm");
const MAX_BODY_BYTES = 1024 * 1024;
const MAX_SAVE_BODY_BYTES = 6 * 1024 * 1024;
const MAX_IMPORT_BODY_BYTES = 0;
const IMPORT_RATE_WINDOW_MS = 60 * 1000;
const IMPORT_RATE_MAX = 15;
const importRateMap = new Map();
const BOT_TOKEN = (process.env.TG_BOT_TOKEN || "").trim();
const WEBHOOK_SECRET = (process.env.TG_WEBHOOK_SECRET || "").trim();
const APP_MODULE_PATH = process.env.BOT_APP_MODULE || path.join(__dirname, "bot_app.mjs");

const STATIC_MIME = Object.freeze({
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".wasm": "application/wasm",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
  ".ico": "image/x-icon",
});

const WASM_ALLOWLIST = new Set([
  "fireurq_client.js",
  "fireurq_core_wasm.js",
  "fireurq_core_wasm.wasm",
]);

if (!BOT_TOKEN) {
  console.error("[playqst-bot] FATAL: TG_BOT_TOKEN is empty");
  process.exit(1);
}
if (!WEBHOOK_SECRET) {
  console.error("[playqst-bot] FATAL: TG_WEBHOOK_SECRET is empty");
  process.exit(1);
}

function redact(text) {
  let out = String(text || "");
  if (BOT_TOKEN) out = out.replaceAll(BOT_TOKEN, "[REDACTED_TOKEN]");
  if (WEBHOOK_SECRET) out = out.replaceAll(WEBHOOK_SECRET, "[REDACTED_SECRET]");
  return out;
}

function safeEqualStr(a, b) {
  const ab = Buffer.from(String(a || ""), "utf8");
  const bb = Buffer.from(String(b || ""), "utf8");
  if (ab.length !== bb.length) return false;
  return crypto.timingSafeEqual(ab, bb);
}

async function callBotApi(method, params = {}) {
  const url = `https://api.telegram.org/bot${BOT_TOKEN}/${method}`;
  const reqBody = JSON.stringify(params);
  let res;
  for (let attempt = 0; attempt < 2; ++attempt) {
    try {
      res = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: reqBody,
        signal: AbortSignal.timeout(15000),
      });
      break;
    } catch (err) {
      if (attempt === 0 && err?.name === "TypeError") {
        await new Promise((r) => setTimeout(r, 350));
        continue;
      }
      throw err;
    }
  }
  let data = null;
  try {
    data = await res.json();
  } catch {
    throw new Error(`Telegram API ${method}: non-JSON HTTP ${res.status}`);
  }
  if (!res.ok || !data?.ok) {
    const desc = data?.description || `HTTP ${res.status}`;
    const retryAfter = Number(data?.parameters?.retry_after) || 0;
    throw Object.assign(new Error(`Telegram API ${method} failed: ${desc}`), {
      status: res.status,
      errorCode: data?.error_code || res.status,
      description: desc,
      retryAfter,
    });
  }
  return data.result;
}

async function downloadFile(fileId, maxBytes = 0) {
  const info = await callBotApi("getFile", { file_id: fileId });
  if (!info?.file_path) {
    throw new Error("Telegram getFile: missing file_path");
  }
  if (maxBytes > 0 && typeof info.file_size === "number" && info.file_size > maxBytes) {
    throw Object.assign(new Error("File exceeds size limit"), { code: "FILE_TOO_LARGE" });
  }
  const url = `https://api.telegram.org/file/bot${BOT_TOKEN}/${info.file_path}`;
  const res = await fetch(url, { signal: AbortSignal.timeout(120000) });
  if (!res.ok) {
    throw new Error(`Telegram file download failed: HTTP ${res.status}`);
  }
  const cl = Number.parseInt(res.headers.get("content-length") || "", 10);
  if (maxBytes > 0 && Number.isFinite(cl) && cl > maxBytes) {
    throw Object.assign(new Error("File exceeds size limit"), { code: "FILE_TOO_LARGE" });
  }
  const chunks = [];
  let total = 0;
  if (res.body && typeof res.body.getReader === "function") {
    const reader = res.body.getReader();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value && value.byteLength > 0) {
        total += value.byteLength;
        if (maxBytes > 0 && total > maxBytes) {
          try { await reader.cancel(); } catch { /* ignore */ }
          throw Object.assign(new Error("File exceeds size limit"), { code: "FILE_TOO_LARGE" });
        }
        chunks.push(value);
      }
    }
  } else {
    const ab = await res.arrayBuffer();
    if (maxBytes > 0 && ab.byteLength > maxBytes) {
      throw Object.assign(new Error("File exceeds size limit"), { code: "FILE_TOO_LARGE" });
    }
    chunks.push(new Uint8Array(ab));
    total = ab.byteLength;
  }
  const bytes = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    bytes.set(c, off);
    off += c.byteLength;
  }
  return { bytes, filePath: info.file_path };
}

async function sendPhotoBytes(chatId, filename, bytes, caption = "") {
  const url = `https://api.telegram.org/bot${BOT_TOKEN}/sendPhoto`;
  const form = new FormData();
  form.append("chat_id", String(chatId));
  form.append("photo", new Blob([bytes]), filename || "image.png");
  if (caption) {
    form.append("caption", caption);
    form.append("parse_mode", "HTML");
  }
  const res = await fetch(url, {
    method: "POST",
    body: form,
    signal: AbortSignal.timeout(20000),
  });
  let data = null;
  try {
    data = await res.json();
  } catch {
    throw new Error(`Telegram API sendPhoto: non-JSON HTTP ${res.status}`);
  }
  if (!res.ok || !data?.ok) {
    throw new Error(`Telegram API sendPhoto failed: ${data?.description || `HTTP ${res.status}`}`);
  }
  return data.result;
}

const api = new Proxy(
  {},
  {
    get(_target, prop) {
      if (typeof prop !== "string") return undefined;
      if (prop === "downloadFile") return downloadFile;
      if (prop === "sendPhotoBytes") return sendPhotoBytes;
      return (params) => callBotApi(prop, params);
    },
  }
);

let cachedHandlers = null;

async function getHandlers() {
  if (cachedHandlers) return cachedHandlers;
  if (!fs.existsSync(APP_MODULE_PATH)) {
    return null;
  }
  const mod = await import(pathToFileURL(APP_MODULE_PATH).href);
  if (typeof mod.handleStartOrText !== "function" || typeof mod.handleCallback !== "function") {
    throw new Error("bot_app.mjs missing handleStartOrText/handleCallback exports");
  }
  cachedHandlers = mod;
  console.log(`[playqst-bot] handlers loaded from ${APP_MODULE_PATH}`);
  return cachedHandlers;
}

const SESSION_COOKIE = "playqst_sess";
const SESSION_TTL_SEC = 30 * 86400;
let cachedBotUsername = (process.env.TG_BOT_USERNAME || "").trim().replace(/^@/, "");

function verifyTelegramInitData(rawInitData) {
  return verifyInitDataWithToken(rawInitData, BOT_TOKEN);
}

function resolveRequestAuth(req) {
  const initDataHdr = req.headers["x-telegram-init-data"] || "";
  if (initDataHdr) {
    const wa = verifyTelegramInitData(initDataHdr);
    if (wa) return { ...wa, via: "webapp" };
  }
  const cookies = parseCookieHeader(req.headers.cookie || "");
  if (cookies[SESSION_COOKIE]) {
    const ck = verifyWebSessionToken(cookies[SESSION_COOKIE], BOT_TOKEN);
    if (ck) return { ...ck, via: "cookie" };
  }
  return null;
}

function assertSameOrigin(req) {
  const host = String(req.headers.host || "").trim().toLowerCase();
  const origin = String(req.headers.origin || "").trim();
  if (origin && host) {
    let originHost = "";
    try {
      originHost = new URL(origin).host.toLowerCase();
    } catch {
      throw Object.assign(new Error("Forbidden origin"), { statusCode: 403 });
    }
    if (originHost !== host) {
      throw Object.assign(new Error("Forbidden origin"), { statusCode: 403 });
    }
  }
  const sfs = String(req.headers["sec-fetch-site"] || "").trim().toLowerCase();
  if (sfs && sfs !== "same-origin" && sfs !== "same-site" && sfs !== "none") {
    throw Object.assign(new Error("Cross-site request blocked"), { statusCode: 403 });
  }
}

function buildSessionCookieHeader(req, value, maxAgeSec) {
  const isHttps = String(req.headers["x-forwarded-proto"] || "").toLowerCase() === "https";
  return `${SESSION_COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}${isHttps ? "; Secure" : ""}`;
}

function decodeUriSegment(raw) {
  try {
    return decodeURIComponent(raw);
  } catch {
    throw Object.assign(new Error("Invalid URL encoding"), { statusCode: 400 });
  }
}

function serveStaticFile(req, res, rootDir, relPath, cacheControl = "no-cache", headOnly = false) {
  const cleanRel = String(relPath || "").replace(/^\/+/, "");
  if (!cleanRel || cleanRel.includes("\0")) {
    return sendJson(res, 400, { ok: false, error: "bad_path" });
  }
  const baseResolved = path.resolve(rootDir);
  const fullResolved = path.resolve(baseResolved, cleanRel);
  if (fullResolved !== baseResolved && !fullResolved.startsWith(baseResolved + path.sep)) {
    return sendJson(res, 403, { ok: false, error: "forbidden" });
  }
  let st;
  try {
    st = fs.statSync(fullResolved);
  } catch {
    return sendJson(res, 404, { ok: false, error: "not_found" });
  }
  if (!st.isFile()) {
    return sendJson(res, 404, { ok: false, error: "not_found" });
  }
  const ext = path.extname(fullResolved).toLowerCase();
  const mime = STATIC_MIME[ext] || "application/octet-stream";
  const etag = `W/"${st.size}-${Math.floor(st.mtimeMs)}"`;
  const inm = String(req?.headers?.["if-none-match"] || "");
  if (inm && inm.includes(etag)) {
    res.writeHead(304, {
      "etag": etag,
      "cache-control": cacheControl,
    });
    res.end();
    return;
  }
  res.writeHead(200, {
    "content-type": mime,
    "content-length": st.size,
    "etag": etag,
    "cache-control": cacheControl,
  });
  if (headOnly) {
    res.end();
    return;
  }
  const stream = fs.createReadStream(fullResolved);
  stream.on("error", () => {
    if (!res.headersSent) res.writeHead(500);
    res.end();
  });
  stream.pipe(res);
}

function serveAssetFile(req, res, asset, headOnly = false) {
  const cacheControl = "public, max-age=3600";
  const inm = String(req?.headers?.["if-none-match"] || "");
  if (inm && inm.includes(asset.etag)) {
    res.writeHead(304, {
      "etag": asset.etag,
      "cache-control": cacheControl,
      "accept-ranges": "bytes",
    });
    res.end();
    return;
  }

  const rangeHdr = req?.headers?.range;
  if (rangeHdr) {
    const parsed = parseByteRange(rangeHdr, asset.size);
    if (!parsed || parsed.invalid) {
      res.writeHead(416, {
        "content-range": `bytes */${asset.size}`,
        "accept-ranges": "bytes",
      });
      res.end();
      return;
    }
    const len = parsed.end - parsed.start + 1;
    res.writeHead(206, {
      "content-type": asset.mime,
      "content-length": len,
      "content-range": `bytes ${parsed.start}-${parsed.end}/${asset.size}`,
      "accept-ranges": "bytes",
      "etag": asset.etag,
      "cache-control": cacheControl,
      "x-content-type-options": "nosniff",
    });
    if (headOnly) {
      res.end();
      return;
    }
    const stream = fs.createReadStream(asset.filePath, { start: parsed.start, end: parsed.end });
    stream.on("error", () => {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
    stream.pipe(res);
    return;
  }

  res.writeHead(200, {
    "content-type": asset.mime,
    "content-length": asset.size,
    "accept-ranges": "bytes",
    "etag": asset.etag,
    "cache-control": cacheControl,
    "x-content-type-options": "nosniff",
  });
  if (headOnly) {
    res.end();
    return;
  }
  const stream = fs.createReadStream(asset.filePath);
  stream.on("error", () => {
    if (!res.headersSent) res.writeHead(500);
    res.end();
  });
  stream.pipe(res);
}

function getClientIp(req) {
  const remote = String(req?.socket?.remoteAddress || "");
  const isLocalProxy = remote === "127.0.0.1" || remote === "::1" || remote === "::ffff:127.0.0.1";
  if (isLocalProxy) {
    const parts = String(req?.headers?.["x-forwarded-for"] || "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (parts.length > 0) return parts[parts.length - 1];
  }
  return remote || "unknown";
}

function checkImportRateLimit(req) {
  const now = Date.now();
  if (importRateMap.size > 500) {
    for (const [k, rec] of importRateMap.entries()) {
      if (now >= rec.resetAt) importRateMap.delete(k);
    }
  }
  const ip = getClientIp(req);
  let rec = importRateMap.get(ip);
  if (!rec || now >= rec.resetAt) {
    rec = { count: 0, resetAt: now + IMPORT_RATE_WINDOW_MS };
    importRateMap.set(ip, rec);
  }
  rec.count++;
  if (rec.count > IMPORT_RATE_MAX) {
    throw Object.assign(
      new Error("Слишком много запросов на загрузку. Подождите минуту и попробуйте снова."),
      { statusCode: 429, userError: true }
    );
  }
}

function readRawBody(req, maxBytes = MAX_IMPORT_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on("data", (chunk) => {
      total += chunk.length;
      if (maxBytes > 0 && total > maxBytes) {
        reject(Object.assign(new Error("Файл превышает допустимый размер."), { statusCode: 413, userError: true }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      resolve(new Uint8Array(Buffer.concat(chunks)));
    });
    req.on("error", reject);
  });
}

function readJsonBody(req, maxBytes = MAX_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on("data", (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(Object.assign(new Error("Payload too large"), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      try {
        const raw = Buffer.concat(chunks).toString("utf8");
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(Object.assign(new Error("Invalid JSON"), { statusCode: 400 }));
      }
    });
    req.on("error", reject);
  });
}

function sendJson(res, code, obj, extraHeaders = null) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
    ...(extraHeaders || {}),
  });
  res.end(body);
}

try {
  const initial = await getHandlers();
  if (!initial) {
    console.warn(`[playqst-bot] waiting for ${APP_MODULE_PATH}`);
  }
} catch (err) {
  console.error("[playqst-bot] initial handler load error:", redact(err?.stack || err));
}

async function processUpdate(update) {
  const handlers = await getHandlers();
  if (!handlers) {
    console.warn("[playqst-bot] update skipped: handlers not loaded");
    return;
  }
  if (update?.message) {
    await handlers.handleStartOrText(api, update.message);
  } else if (update?.callback_query) {
    await handlers.handleCallback(api, update.callback_query);
  }
}

const server = http.createServer(async (req, res) => {
  const reqUrl = new URL(req.url || "/", `http://${HOST}:${PORT}`);

  if (req.method === "GET" && reqUrl.pathname === "/healthz") {
    const gamesCount = cachedHandlers?.loadCatalog ? cachedHandlers.loadCatalog().games.length : 0;
    return sendJson(res, 200, {
      ok: true,
      service: "playqst-bot",
      handlersLoaded: Boolean(cachedHandlers),
      gamesCount,
    });
  }

  if (reqUrl.pathname === WEBHOOK_PATH) {
    if (req.method !== "POST") {
      return sendJson(res, 405, { ok: false, error: "method_not_allowed" });
    }
    const secretHeader = req.headers["x-telegram-bot-api-secret-token"];
    if (!safeEqualStr(secretHeader, WEBHOOK_SECRET)) {
      return sendJson(res, 401, { ok: false, error: "unauthorized" });
    }
    let update;
    try {
      update = await readJsonBody(req);
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }
    sendJson(res, 200, { ok: true });
    processUpdate(update).catch((err) => {
      console.error("[playqst-bot] update error:", redact(err?.stack || err));
    });
    return;
  }

  if (reqUrl.pathname === WEBAPP_PREFIX) {
    res.writeHead(302, { location: `${WEBAPP_PREFIX}/${reqUrl.search}` });
    res.end();
    return;
  }

  {
    const subPath = reqUrl.pathname.startsWith(`${WEBAPP_PREFIX}/`)
      ? reqUrl.pathname.slice(WEBAPP_PREFIX.length + 1)
      : reqUrl.pathname.replace(/^\/+/, "");
    const isReadMethod = req.method === "GET" || req.method === "HEAD";
    const headOnly = req.method === "HEAD";
    try {
      if (isReadMethod && subPath.startsWith("wasm/")) {
        const fn = subPath.slice("wasm/".length);
        if (!WASM_ALLOWLIST.has(fn)) {
          return sendJson(res, 404, { ok: false, error: "not_found" });
        }
        return serveStaticFile(req, res, WASM_DIR, fn, "no-cache", headOnly);
      }

      if (subPath.startsWith("api/")) {
        const handlers = await getHandlers();
        if (!handlers) return sendJson(res, 503, { ok: false, error: "handlers_unavailable" });
        const auth = resolveRequestAuth(req);

        const noStore = { "cache-control": "no-store" };
        if (req.method === "POST" && subPath === "api/auth/bot-start") {
          assertSameOrigin(req);
          checkImportRateLimit(req);
          const st = handlers.startBotWebLogin();
          const botUser = cachedBotUsername || "playqst_bot";
          return sendJson(
            res,
            200,
            {
              ok: true,
              token: st.token,
              secret: st.pollSecret,
              botUrl: `https://t.me/${botUser}?start=login_${st.token}`,
              expiresInMs: st.expiresInMs,
            },
            noStore
          );
        }

        if (req.method === "POST" && subPath === "api/auth/bot-poll") {
          assertSameOrigin(req);
          const body = await readJsonBody(req, MAX_BODY_BYTES);
          const r = handlers.pollBotWebLogin(body?.token, body?.secret);
          if (r.status === "ok" && r.auth) {
            handlers.touchMiniAppPlayer?.(r.auth.chatId, r.auth.user);
            const tok = createWebSessionToken(r.auth, BOT_TOKEN, undefined, SESSION_TTL_SEC);
            return sendJson(
              res,
              200,
              { ok: true, status: "ok", user: r.auth.user },
              { ...noStore, "set-cookie": buildSessionCookieHeader(req, tok, SESSION_TTL_SEC) }
            );
          }
          return sendJson(res, 200, { ok: true, status: r.status }, noStore);
        }

        if (req.method === "GET" && subPath === "api/auth/telegram-callback") {
          const payload = {};
          for (const [k, v] of reqUrl.searchParams.entries()) {
            payload[k] = v;
          }
          const verified = verifyLoginDataWithToken(payload, BOT_TOKEN);
          const backPath = reqUrl.pathname.startsWith(`${WEBAPP_PREFIX}/`) ? `${WEBAPP_PREFIX}/` : "/";
          if (!verified) {
            res.writeHead(302, {
              location: `${backPath}?auth_err=1`,
              "cache-control": "no-store",
            });
            res.end();
            return;
          }
          handlers.touchMiniAppPlayer?.(verified.chatId, verified.user);
          const tok = createWebSessionToken(verified, BOT_TOKEN, undefined, SESSION_TTL_SEC);
          res.writeHead(302, {
            location: backPath,
            "cache-control": "no-store",
            "set-cookie": buildSessionCookieHeader(req, tok, SESSION_TTL_SEC),
          });
          res.end();
          return;
        }

        if (req.method === "POST" && subPath === "api/auth/telegram") {
          assertSameOrigin(req);
          const body = await readJsonBody(req, MAX_BODY_BYTES);
          const verified = verifyLoginDataWithToken(body, BOT_TOKEN);
          if (!verified) {
            return sendJson(res, 401, { ok: false, error: "Не удалось проверить подпись Telegram." }, noStore);
          }
          handlers.touchMiniAppPlayer?.(verified.chatId, verified.user);
          const tok = createWebSessionToken(verified, BOT_TOKEN, undefined, SESSION_TTL_SEC);
          return sendJson(
            res,
            200,
            { ok: true, user: verified.user },
            { ...noStore, "set-cookie": buildSessionCookieHeader(req, tok, SESSION_TTL_SEC) }
          );
        }

        if (req.method === "POST" && subPath === "api/auth/logout") {
          assertSameOrigin(req);
          return sendJson(
            res,
            200,
            { ok: true },
            { ...noStore, "set-cookie": buildSessionCookieHeader(req, "", 0) }
          );
        }

        if (req.method === "GET" && subPath === "api/catalog") {
          let wasmRev = "";
          try {
            const st = fs.statSync(path.join(WASM_DIR, "fireurq_core_wasm.wasm"));
            wasmRev = String(Math.floor(st.mtimeMs));
          } catch {
            /* ignore */
          }
          const authUser = auth?.user
            ? {
                id: auth.chatId,
                first_name: String(auth.user.first_name || ""),
                username: String(auth.user.username || ""),
              }
            : null;
          return sendJson(
            res,
            200,
            {
              ...handlers.getMiniAppCatalog(auth?.chatId || 0),
              wasmRev,
              botUsername: cachedBotUsername || "playqst_bot",
              authUser,
            },
            noStore
          );
        }

        if (req.method === "GET" && subPath.startsWith("api/quest/")) {
          const questId = decodeUriSegment(subPath.slice("api/quest/".length));
          const pkg = await handlers.getMiniAppQuestBytes(api, auth?.chatId || 0, questId);
          const etag = pkg.sha256 ? `"${pkg.sha256}"` : "";
          const inm = String(req?.headers?.["if-none-match"] || "");
          const entryHdr = pkg.entry ? { "x-quest-entry": encodeURIComponent(pkg.entry) } : {};
          if (etag && inm && inm.includes(etag)) {
            res.writeHead(304, {
              "etag": etag,
              "x-quest-filename": encodeURIComponent(pkg.virtualFile),
              ...entryHdr,
              "x-quest-sha256": pkg.sha256,
              "cache-control": "private, max-age=300",
            });
            res.end();
            return;
          }
          res.writeHead(200, {
            "content-type": "application/octet-stream",
            "content-length": pkg.bytes.length,
            ...(etag ? { "etag": etag } : {}),
            "x-quest-filename": encodeURIComponent(pkg.virtualFile),
            ...entryHdr,
            "x-quest-sha256": pkg.sha256,
            "cache-control": "private, max-age=300",
          });
          res.end(Buffer.from(pkg.bytes));
          return;
        }

        if (isReadMethod && subPath.startsWith("api/asset/")) {
          const rest = subPath.slice("api/asset/".length);
          const slash = rest.indexOf("/");
          if (slash <= 0 || slash >= rest.length - 1) {
            return sendJson(res, 400, { ok: false, error: "bad_asset_path" });
          }
          const questId = decodeUriSegment(rest.slice(0, slash));
          const relPath = rest
            .slice(slash + 1)
            .split("/")
            .map((seg) => decodeUriSegment(seg))
            .join("/");
          const asset = handlers.getMiniAppAsset(auth?.chatId || 0, questId, relPath);
          return serveAssetFile(req, res, asset, headOnly);
        }

        if (subPath.startsWith("api/save/")) {
          if (!auth) return sendJson(res, 401, { ok: false, error: "unauthorized" }, noStore);
          const questId = decodeUriSegment(subPath.slice("api/save/".length));
          if (req.method === "GET") {
            const save = handlers.getMiniAppSave(auth.chatId, questId);
            return sendJson(res, 200, { ok: true, save }, noStore);
          }
          if (req.method === "PUT") {
            if (auth.via === "cookie") assertSameOrigin(req);
            const body = await readJsonBody(req, MAX_SAVE_BODY_BYTES);
            const result = handlers.putMiniAppSave(auth.chatId, questId, body, auth.user);
            return sendJson(res, 200, result, noStore);
          }
        }

        if (req.method === "PUT" && subPath.startsWith("api/mark/")) {
          if (!auth) return sendJson(res, 401, { ok: false, error: "unauthorized" }, noStore);
          if (auth.via === "cookie") assertSameOrigin(req);
          const questId = decodeUriSegment(subPath.slice("api/mark/".length));
          const body = await readJsonBody(req, MAX_BODY_BYTES);
          const result = handlers.putMiniAppMark(auth.chatId, questId, body, auth.user);
          return sendJson(res, 200, result, noStore);
        }

        if (req.method === "POST" && subPath === "api/audit") {
          if (!auth) return sendJson(res, 401, { ok: false, error: "unauthorized" }, noStore);
          if (auth.via === "cookie") assertSameOrigin(req);
          const body = await readJsonBody(req, MAX_BODY_BYTES);
          const result = handlers.postMiniAppAudit(auth.chatId, body, auth.user);
          return sendJson(res, 200, result, noStore);
        }

        if (req.method === "POST" && subPath === "api/feedback") {
          if (!auth) return sendJson(res, 401, { ok: false, error: "unauthorized" }, noStore);
          if (auth.via === "cookie") assertSameOrigin(req);
          const body = await readJsonBody(req, MAX_BODY_BYTES);
          const result = await handlers.postMiniAppFeedback(api, auth.chatId, body, auth.user);
          return sendJson(res, 200, result, noStore);
        }

        if (req.method === "POST" && subPath === "api/import-url") {
          assertSameOrigin(req);
          checkImportRateLimit(req);
          const body = await readJsonBody(req, MAX_BODY_BYTES);
          const allowScan = body?.allowPageScan !== false;
          const wantEntry = typeof body?.entry === "string" ? body.entry : "";
          const result = await handlers.postMiniAppImportUrl(body?.url || "", allowScan, wantEntry);
          if (result.kind === "choices" || result.kind === "entries") {
            return sendJson(res, 200, { ok: true, ...result }, noStore);
          }
          res.writeHead(200, {
            "content-type": "application/octet-stream",
            "content-length": result.bytes.length,
            "x-quest-filename": encodeURIComponent(result.virtualFile || "quest.qst"),
            "x-quest-title": encodeURIComponent(result.title || ""),
            "x-quest-sha256": result.sha256 || "",
            "x-quest-source-url": encodeURIComponent(result.sourceUrl || ""),
            "cache-control": "no-store",
          });
          res.end(Buffer.from(result.bytes));
          return;
        }

        if (req.method === "POST" && subPath === "api/import-file") {
          assertSameOrigin(req);
          checkImportRateLimit(req);
          const rawName = decodeUriSegment(String(req.headers["x-filename"] || "archive.zip"));
          const wantEntry = req.headers["x-quest-entry"]
            ? decodeUriSegment(String(req.headers["x-quest-entry"]))
            : "";
          const rawBytes = await readRawBody(req, MAX_IMPORT_BODY_BYTES);
          const result = await handlers.postMiniAppImportFile(rawBytes, rawName, wantEntry);
          if (result.kind === "entries") {
            return sendJson(res, 200, { ok: true, ...result }, noStore);
          }
          res.writeHead(200, {
            "content-type": "application/octet-stream",
            "content-length": result.bytes.length,
            "x-quest-filename": encodeURIComponent(result.virtualFile || "quest.qst"),
            "x-quest-title": encodeURIComponent(result.title || ""),
            "x-quest-sha256": result.sha256 || "",
            "cache-control": "no-store",
          });
          res.end(Buffer.from(result.bytes));
          return;
        }

        return sendJson(res, 404, { ok: false, error: "api_not_found" });
      }

      if (isReadMethod) {
        const rel = subPath || "index.html";
        const cc = rel.startsWith("fonts/") ? "public, max-age=604800" : "no-store, must-revalidate";
        return serveStaticFile(req, res, WEBAPP_DIR, rel, cc, headOnly);
      }
      return sendJson(res, 405, { ok: false, error: "method_not_allowed" });
    } catch (err) {
      const code = Number(err?.statusCode) || (err?.userError ? 400 : 500);
      if (code >= 500) console.error("[playqst-bot] webapp error:", redact(err?.stack || err));
      return sendJson(res, code, { ok: false, error: err?.message || "internal_error" });
    }
  }
});

server.listen(PORT, HOST, () => {
  console.log(`[playqst-bot] listening on http://${HOST}:${PORT}${WEBHOOK_PATH}`);
  if (!cachedBotUsername) {
    api.getMe()
      .then((me) => {
        if (me?.username) {
          cachedBotUsername = String(me.username).trim();
          console.log(`[playqst-bot] bot username: @${cachedBotUsername}`);
        }
      })
      .catch((err) => console.warn("[playqst-bot] getMe failed:", redact(err?.message || err)));
  }
  if (typeof cachedHandlers?.syncMiniAppMenuButton === "function") {
    cachedHandlers
      .syncMiniAppMenuButton(api)
      .then((res) => console.log(`[playqst-bot] menu button synced: ${res?.type || "ok"}`))
      .catch((err) => console.warn("[playqst-bot] setChatMenuButton failed:", redact(err?.message || err)));
  }
});

function flushAuditSafe() {
  try {
    cachedHandlers?.flushAudit?.();
  } catch (err) {
    console.error("[playqst-bot] flushAudit error:", redact(err?.message || err));
  }
}

let shuttingDown = false;
function shutdownClean(sig, exitCode) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[playqst-bot] received ${sig}, shutting down`);
  let done = false;
  const finish = () => {
    if (done) return;
    done = true;
    try {
      if (typeof cachedHandlers?.closeAll === "function") {
        cachedHandlers.closeAll();
      } else {
        cachedHandlers?.flushAudit?.();
      }
    } catch (err) {
      console.error("[playqst-bot] shutdown closeAll error:", redact(err?.stack || err));
    }
    process.exit(exitCode);
  };
  flushAuditSafe();
  server.close(finish);
  setTimeout(finish, exitCode === 0 ? 5000 : 3000).unref();
}

for (const sig of ["SIGINT", "SIGTERM"]) {
  process.on(sig, () => shutdownClean(sig, 0));
}
process.on("SIGUSR1", () => shutdownClean("SIGUSR1", 1));
