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

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const HOST = process.env.BIND_HOST || "127.0.0.1";
const PORT = Number.parseInt(process.env.PORT || "8081", 10);
const WEBHOOK_PATH = process.env.WEBHOOK_PATH || "/webhook/playqst";
const MAX_BODY_BYTES = 1024 * 1024;
const BOT_TOKEN = (process.env.TG_BOT_TOKEN || "").trim();
const WEBHOOK_SECRET = (process.env.TG_WEBHOOK_SECRET || "").trim();
const APP_MODULE_PATH = process.env.BOT_APP_MODULE || path.join(__dirname, "bot_app.mjs");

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
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(params),
    signal: AbortSignal.timeout(15000),
  });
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

async function downloadFile(fileId, maxBytes = 20 * 1024 * 1024) {
  const info = await callBotApi("getFile", { file_id: fileId });
  if (!info?.file_path) {
    throw new Error("Telegram getFile: missing file_path");
  }
  if (typeof info.file_size === "number" && info.file_size > maxBytes) {
    throw Object.assign(new Error("File exceeds size limit"), { code: "FILE_TOO_LARGE" });
  }
  const url = `https://api.telegram.org/file/bot${BOT_TOKEN}/${info.file_path}`;
  const res = await fetch(url, { signal: AbortSignal.timeout(30000) });
  if (!res.ok) {
    throw new Error(`Telegram file download failed: HTTP ${res.status}`);
  }
  const cl = Number.parseInt(res.headers.get("content-length") || "", 10);
  if (Number.isFinite(cl) && cl > maxBytes) {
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
        if (total > maxBytes) {
          try { await reader.cancel(); } catch { /* ignore */ }
          throw Object.assign(new Error("File exceeds size limit"), { code: "FILE_TOO_LARGE" });
        }
        chunks.push(value);
      }
    }
  } else {
    const ab = await res.arrayBuffer();
    if (ab.byteLength > maxBytes) {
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

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on("data", (chunk) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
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

function sendJson(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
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

  if (req.method !== "POST" || reqUrl.pathname !== WEBHOOK_PATH) {
    return sendJson(res, 404, { ok: false, error: "not_found" });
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
});

server.listen(PORT, HOST, () => {
  console.log(`[playqst-bot] listening on http://${HOST}:${PORT}${WEBHOOK_PATH}`);
});

function flushAuditSafe() {
  try {
    cachedHandlers?.flushAudit?.();
  } catch (err) {
    console.error("[playqst-bot] flushAudit error:", redact(err?.message || err));
  }
}

for (const sig of ["SIGINT", "SIGTERM"]) {
  process.on(sig, () => {
    console.log(`[playqst-bot] received ${sig}, shutting down`);
    flushAuditSafe();
    server.close(() => {
      flushAuditSafe();
      process.exit(0);
    });
    setTimeout(() => {
      flushAuditSafe();
      process.exit(0);
    }, 5000).unref();
  });
}

process.on("SIGUSR1", () => {
  console.log("[playqst-bot] received SIGUSR1, exiting for systemd restart");
  flushAuditSafe();
  server.close(() => {
    flushAuditSafe();
    process.exit(1);
  });
  setTimeout(() => {
    flushAuditSafe();
    process.exit(1);
  }, 3000).unref();
});
