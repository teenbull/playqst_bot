/**
 * Импорт квестов по HTTP/HTTPS-ссылкам (прямые файлы + HTML-страницы вроде plut.info / rilarhiv.ru)
 * с SSRF-защитой и безопасной распаковкой архивов (.rar / .7z / вложенные .zip) в чистый .qsz.
 */

import { execFile } from "node:child_process";
import dns from "node:dns/promises";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import zlib from "node:zlib";

const execFileAsync = promisify(execFile);

const QUEST_CORE_EXTS = new Set([".qst", ".qs1", ".qs2", ".qsz"]);
const ARCHIVE_CONVERT_EXTS = new Set([".rar", ".7z"]);

/* ===================== SSRF-защита и HTTP-загрузка ===================== */

function isPrivateIpv4(ip) {
  const parts = ip.split(".").map((x) => Number.parseInt(x, 10));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 192 && b === 0 && parts[2] === 2) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a >= 224) return true;
  return false;
}

export function isPrivateIp(rawIp) {
  const ip = String(rawIp || "").trim().toLowerCase();
  if (!ip) return true;
  const v = net.isIP(ip);
  if (v === 4) return isPrivateIpv4(ip);
  if (v !== 6) return true;
  if (ip === "::" || ip === "::1") return true;
  if (ip.startsWith("::ffff:")) {
    const mapped = ip.slice(7);
    if (net.isIP(mapped) === 4) return isPrivateIpv4(mapped);
  }
  const first = ip.split(":")[0] || "";
  const hex = Number.parseInt(first, 16);
  if (Number.isNaN(hex)) return true;
  if ((hex & 0xfe00) === 0xfc00) return true; // fc00::/7 ULA
  if ((hex & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  if ((hex & 0xff00) === 0xff00) return true; // ff00::/8 multicast
  return false;
}

async function assertSafeUrl(rawUrl) {
  let u;
  try {
    u = new URL(rawUrl);
  } catch {
    throw Object.assign(new Error("Некорректная ссылка."), { userError: true });
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") {
    throw Object.assign(new Error("Поддерживаются только ссылки http:// и https://."), { userError: true });
  }
  if (u.username || u.password) {
    throw Object.assign(new Error("Ссылки с логином/паролем не поддерживаются."), { userError: true });
  }
  const host = u.hostname.replace(/^\[|\]$/g, "");
  if (!host || host === "localhost" || host.endsWith(".local") || host.endsWith(".internal")) {
    throw Object.assign(new Error("Доступ к локальным адресам запрещён."), { userError: true });
  }
  if (net.isIP(host)) {
    if (isPrivateIp(host)) {
      throw Object.assign(new Error("Доступ к внутренним IP-адресам запрещён."), { userError: true });
    }
    return u;
  }
  let addrs;
  try {
    addrs = await dns.lookup(host, { all: true });
  } catch {
    throw Object.assign(new Error(`Не удалось найти домен ${host}.`), { userError: true });
  }
  if (!addrs || addrs.length === 0) {
    throw Object.assign(new Error(`Не удалось определить адрес для ${host}.`), { userError: true });
  }
  for (const a of addrs) {
    if (isPrivateIp(a.address)) {
      throw Object.assign(new Error("Доступ к внутренним адресам запрещён."), { userError: true });
    }
  }
  return u;
}

function parseContentDispositionFilename(header) {
  if (!header) return "";
  const mStar = /filename\*\s*=\s*(?:UTF-8''|utf-8'')([^;\r\n]+)/i.exec(header);
  if (mStar) {
    try {
      return path.basename(decodeURIComponent(mStar[1].trim().replace(/^"|"$/g, "")));
    } catch {
      /* ignore */
    }
  }
  const mPlain = /filename\s*=\s*(?:"([^"]+)"|([^;\r\n]+))/i.exec(header);
  if (mPlain) {
    const raw = (mPlain[1] || mPlain[2] || "").trim();
    if (raw) return path.basename(raw);
  }
  return "";
}

function guessFilenameFromUrl(urlStr) {
  try {
    const u = new URL(urlStr);
    const seg = u.pathname.split("/").filter(Boolean).pop() || "";
    return seg ? path.basename(decodeURIComponent(seg)) : "";
  } catch {
    return "";
  }
}

function detectExtFromMagic(bytes) {
  if (!bytes || bytes.length < 4) return "";
  if (bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04) return ".zip";
  if (bytes[0] === 0x52 && bytes[1] === 0x61 && bytes[2] === 0x72 && bytes[3] === 0x21) return ".rar";
  if (bytes.length >= 6 &&
      bytes[0] === 0x37 && bytes[1] === 0x7a && bytes[2] === 0xbc &&
      bytes[3] === 0xaf && bytes[4] === 0x27 && bytes[5] === 0x1c) {
    return ".7z";
  }
  return "";
}

function looksLikeHtml(bytes, contentType) {
  const ct = String(contentType || "").toLowerCase();
  if (ct.includes("text/html") || ct.includes("application/xhtml")) return true;
  if (!bytes || bytes.length < 16) return false;
  const head = Buffer.from(bytes.subarray(0, Math.min(bytes.length, 512)))
    .toString("latin1")
    .trimStart()
    .toLowerCase();
  return head.startsWith("<!doctype html") || head.startsWith("<html") || head.startsWith("<head");
}

async function readStreamClamped(res, maxBytes) {
  const cl = Number.parseInt(res.headers.get("content-length") || "", 10);
  if (maxBytes > 0 && Number.isFinite(cl) && cl > maxBytes) {
    throw Object.assign(new Error("Файл превышает допустимый размер."), { code: "FILE_TOO_LARGE", userError: true });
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
          throw Object.assign(new Error("Файл превышает допустимый размер."), { code: "FILE_TOO_LARGE", userError: true });
        }
        chunks.push(value);
      }
    }
  } else {
    const ab = await res.arrayBuffer();
    if (maxBytes > 0 && ab.byteLength > maxBytes) {
      throw Object.assign(new Error("Файл превышает допустимый размер."), { code: "FILE_TOO_LARGE", userError: true });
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
  return bytes;
}

export async function fetchSafeUrl(rawUrl, opts = {}) {
  const maxFileBytes = opts.maxFileBytes !== undefined ? Number(opts.maxFileBytes) : 0;
  const maxHtmlBytes = opts.maxHtmlBytes || 2 * 1024 * 1024;
  const maxRedirects = opts.maxRedirects ?? 5;
  const timeoutMs = opts.timeoutMs || 120000;

  let current = rawUrl;
  for (let hop = 0; hop <= maxRedirects; ++hop) {
    const u = await assertSafeUrl(current);
    let res;
    try {
      res = await fetch(u.href, {
        method: "GET",
        redirect: "manual",
        headers: {
          "user-agent": "Mozilla/5.0 (compatible; PlayQstBot/1.0)",
          "accept": "*/*",
        },
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      if (err?.name === "TimeoutError" || err?.name === "AbortError") {
        throw Object.assign(new Error("Сайт не ответил вовремя (таймаут)."), { userError: true });
      }
      throw Object.assign(new Error(`Не удалось подключиться к ${u.hostname}.`), { userError: true });
    }

    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get("location");
      if (!loc) {
        throw Object.assign(new Error(`Некорректный редирект HTTP ${res.status}.`), { userError: true });
      }
      current = new URL(loc, u.href).href;
      continue;
    }

    if (!res.ok) {
      throw Object.assign(new Error(`Сайт вернул ошибку HTTP ${res.status}.`), { userError: true });
    }

    const ct = res.headers.get("content-type") || "";
    const cdName = parseContentDispositionFilename(res.headers.get("content-disposition") || "");
    const urlName = guessFilenameFromUrl(u.href);
    const filename = cdName || urlName || "quest.qst";
    const isHtmlCt = ct.toLowerCase().includes("text/html") || ct.toLowerCase().includes("application/xhtml");
    const limit = isHtmlCt
      ? (maxFileBytes > 0 ? Math.min(maxFileBytes, maxHtmlBytes) : maxHtmlBytes)
      : maxFileBytes;
    const bytes = await readStreamClamped(res, limit);
    const html = looksLikeHtml(bytes, ct);

    return {
      finalUrl: u.href,
      host: u.hostname,
      contentType: ct,
      filename,
      bytes,
      isHtml: html,
      detectedExt: html ? ".html" : (path.extname(filename).toLowerCase() || detectExtFromMagic(bytes)),
    };
  }

  throw Object.assign(new Error("Слишком много перенаправлений по ссылке."), { userError: true });
}

function decodeHtmlEntitiesBasic(str) {
  return String(str || "")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&nbsp;/gi, " ");
}

const UTF8_FATAL = new TextDecoder("utf-8", { fatal: true });

function decodeHtmlBytes(bytes) {
  try {
    return UTF8_FATAL.decode(bytes);
  } catch {
    try {
      return new TextDecoder("windows-1251").decode(bytes);
    } catch {
      return Buffer.from(bytes).toString("utf8");
    }
  }
}

export function extractQuestLinksFromHtml(bytes, baseUrl, allowedExts, maxChoices = 10) {
  const html = decodeHtmlBytes(bytes);
  const allowed = new Set((allowedExts || []).map((e) => String(e).toLowerCase()));
  const seen = new Set();
  const found = [];

  const re = /<a\b[^>]*\bhref\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))[^>]*>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = re.exec(html)) !== null) {
    const rawHref = decodeHtmlEntitiesBasic(m[1] || m[2] || m[3] || "").trim();
    if (!rawHref || rawHref.startsWith("#") || rawHref.startsWith("javascript:") || rawHref.startsWith("mailto:")) {
      continue;
    }
    let resolved;
    try {
      resolved = new URL(rawHref, baseUrl);
    } catch {
      continue;
    }
    if (resolved.protocol !== "http:" && resolved.protocol !== "https:") continue;

    const cleanText = decodeHtmlEntitiesBasic(String(m[4] || "").replace(/<[^>]+>/g, " "))
      .replace(/\s+/g, " ")
      .trim();
    const urlFname = guessFilenameFromUrl(resolved.href);
    const urlExt = path.extname(urlFname).toLowerCase();
    const textExt = path.extname(cleanText).toLowerCase();

    let ext = "";
    let filename = urlFname;
    if (allowed.has(urlExt)) {
      ext = urlExt;
    } else if (allowed.has(textExt)) {
      ext = textExt;
      filename = cleanText;
    } else {
      continue;
    }

    if (seen.has(resolved.href)) continue;
    seen.add(resolved.href);

    const label = cleanText && cleanText.length <= 64 ? cleanText : (filename || resolved.href);
    found.push({
      url: resolved.href,
      filename: filename || `quest${ext}`,
      ext,
      label,
    });
    if (found.length >= maxChoices) break;
  }
  return found;
}

export async function resolveQuestFromUrl(rawUrl, cfg, { allowPageScan = true } = {}) {
  const fetched = await fetchSafeUrl(rawUrl, cfg?.urlImport || {});
  if (!fetched.bytes || fetched.bytes.length === 0) {
    return { kind: "empty", host: fetched.host, finalUrl: fetched.finalUrl };
  }

  const allowedExts = Array.isArray(cfg?.uploads?.allowedExtensions) ? cfg.uploads.allowedExtensions : [];
  if (fetched.isHtml) {
    if (!allowPageScan) {
      return { kind: "html_not_file", host: fetched.host, finalUrl: fetched.finalUrl };
    }
    const links = extractQuestLinksFromHtml(
      fetched.bytes,
      fetched.finalUrl,
      allowedExts,
      cfg?.urlImport?.maxPageChoices || 10
    );
    if (links.length === 0) {
      return { kind: "no_links", host: fetched.host, finalUrl: fetched.finalUrl };
    }
    if (links.length === 1) {
      return resolveQuestFromUrl(links[0].url, cfg, { allowPageScan: false });
    }
    return {
      kind: "choices",
      host: fetched.host,
      pageUrl: fetched.finalUrl,
      links,
    };
  }

  const ext = (fetched.detectedExt || path.extname(fetched.filename || "").toLowerCase() || ".qst").toLowerCase();
  if (!allowedExts.includes(ext)) {
    return { kind: "unsupported_ext", ext, host: fetched.host, finalUrl: fetched.finalUrl };
  }

  const origName = path.basename(
    path.extname(fetched.filename || "") ? fetched.filename : `${fetched.filename || "quest"}${ext}`
  );
  return {
    kind: "file",
    bytes: fetched.bytes,
    origName,
    ext,
    finalUrl: fetched.finalUrl,
    host: fetched.host,
  };
}

/* ===================== Чистый JS ZIP-упаковщик (.qsz) ===================== */

const CRC_TABLE = (() => {
  const tbl = new Uint32Array(256);
  for (let i = 0; i < 256; ++i) {
    let c = i;
    for (let b = 0; b < 8; ++b) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    tbl[i] = c >>> 0;
  }
  return tbl;
})();

function crc32Bytes(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; ++i) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

const INCOMPRESSIBLE_ZIP_EXTS = new Set([
  ".mp3", ".ogg", ".jpg", ".jpeg", ".png", ".webp", ".gif", ".woff2", ".zip", ".qsz", ".rar", ".7z",
]);

export function buildQszZip(entries) {
  const parts = [];
  const central = [];
  let offset = 0;

  for (const { name, data } of entries) {
    const normName = String(name).replace(/\\/g, "/");
    const nameBuf = Buffer.from(normName, "utf8");
    const rawBuf = Buffer.isBuffer(data) ? data : Buffer.from(data);
    const crc = crc32Bytes(rawBuf);

    let method = 0;
    let payload = rawBuf;
    const entryExt = path.extname(normName).toLowerCase();
    if (rawBuf.length >= 64 && !INCOMPRESSIBLE_ZIP_EXTS.has(entryExt)) {
      const def = zlib.deflateRawSync(rawBuf, { level: 6 });
      if (def.length < rawBuf.length) {
        method = 8;
        payload = def;
      }
    }

    const lfh = Buffer.alloc(30 + nameBuf.length);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4);
    lfh.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
    lfh.writeUInt16LE(method, 8);
    lfh.writeUInt32LE(crc, 14);
    lfh.writeUInt32LE(payload.length, 18);
    lfh.writeUInt32LE(rawBuf.length, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    nameBuf.copy(lfh, 30);

    const cd = Buffer.alloc(46 + nameBuf.length);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0x0800, 8);
    cd.writeUInt16LE(method, 10);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(payload.length, 20);
    cd.writeUInt32LE(rawBuf.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt32LE(offset, 42);
    nameBuf.copy(cd, 46);

    parts.push(lfh, payload);
    central.push(cd);
    offset += lfh.length + payload.length;
  }

  const cdStart = offset;
  let cdSize = 0;
  for (const c of central) {
    parts.push(c);
    cdSize += c.length;
  }

  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdSize, 12);
  eocd.writeUInt32LE(cdStart, 16);
  parts.push(eocd);

  return new Uint8Array(Buffer.concat(parts));
}

/* ===================== Распаковка .rar / .7z / .zip -> .qsz ===================== */

function findBin(names) {
  const dirs = ["/usr/bin", "/usr/local/bin", "/bin"];
  for (const n of names) {
    for (const d of dirs) {
      const full = path.join(d, n);
      if (fs.existsSync(full)) return { name: n, bin: full };
    }
  }
  return null;
}

export function detectArchiverTools() {
  return {
    unrar: findBin(["unrar", "unrar-nonfree", "unrar-free"])?.bin || null,
    sevenZip: findBin(["7zz", "7z", "7za"])?.bin || null,
    bsdtar: findBin(["bsdtar"])?.bin || null,
    unzip: findBin(["unzip"])?.bin || null,
  };
}

export function needsArchiveConversion(ext) {
  return ARCHIVE_CONVERT_EXTS.has(String(ext || "").toLowerCase());
}

const DEFAULT_MAX_EXTRACTORS = 2;
let activeExtractors = 0;
const extractorWaiters = [];

export async function withArchiveSlot(fn, maxConcurrent = DEFAULT_MAX_EXTRACTORS) {
  const limit = Math.max(1, Number(maxConcurrent) || DEFAULT_MAX_EXTRACTORS);
  if (activeExtractors >= limit) {
    await new Promise((resolve) => extractorWaiters.push(resolve));
  }
  activeExtractors++;
  try {
    return await fn();
  } finally {
    activeExtractors--;
    const next = extractorWaiters.shift();
    if (next) next();
  }
}

async function runExtractor(tool, archivePath, outDir, timeoutMs) {
  const opts = { timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 };
  if (tool.kind === "unrar") {
    await execFileAsync(tool.bin, ["x", "-o+", "-idq", "-y", "--", archivePath, outDir + path.sep], opts);
  } else if (tool.kind === "7z") {
    await execFileAsync(tool.bin, ["x", "-y", "-bd", `-o${outDir}`, "--", archivePath], opts);
  } else if (tool.kind === "bsdtar") {
    await execFileAsync(tool.bin, ["-xf", archivePath, "-C", outDir], opts);
  } else if (tool.kind === "unzip") {
    await execFileAsync(tool.bin, ["-oq", archivePath, "-d", outDir], opts);
  }
}

const CP866_EXTRA = {
  0xf0: "Ё", 0xf1: "ё", 0xf2: "Є", 0xf3: "є",
  0xf4: "Ї", 0xf5: "ї", 0xf6: "Ў", 0xf7: "ў",
  0xfc: "№",
};

export function decodeArchiveEntryName(buf) {
  try {
    return UTF8_FATAL.decode(buf);
  } catch {
    let out = "";
    for (let i = 0; i < buf.length; ++i) {
      const b = buf[i];
      if (b < 0x80) out += String.fromCharCode(b);
      else if (b >= 0x80 && b <= 0xaf) out += String.fromCharCode(0x0410 + (b - 0x80));
      else if (b >= 0xe0 && b <= 0xef) out += String.fromCharCode(0x0440 + (b - 0xe0));
      else if (CP866_EXTRA[b]) out += CP866_EXTRA[b];
      else out += "_";
    }
    return out;
  }
}

function collectExtractedFiles(rootDir, maxFiles, maxTotalBytes) {
  const files = [];
  let totalBytes = 0;
  const sepBuf = Buffer.from(path.sep);

  function walk(dirBuf, relPrefix) {
    const entries = fs.readdirSync(dirBuf, { encoding: "buffer" });
    for (const entryBuf of entries) {
      const entry = decodeArchiveEntryName(entryBuf);
      if (entry === "__MACOSX" || entry === ".DS_Store" || entry === "Thumbs.db") continue;
      const fullBuf = Buffer.concat([dirBuf, sepBuf, entryBuf]);
      const st = fs.lstatSync(fullBuf);
      if (st.isSymbolicLink()) continue;
      const rel = relPrefix ? `${relPrefix}/${entry}` : entry;
      if (st.isDirectory()) {
        walk(fullBuf, rel);
      } else if (st.isFile()) {
        if (files.length >= maxFiles) {
          throw Object.assign(
            new Error(`В архиве слишком много файлов (лимит: ${maxFiles}).`),
            { userError: true }
          );
        }
        totalBytes += st.size;
        if (maxTotalBytes > 0 && totalBytes > maxTotalBytes) {
          throw Object.assign(
            new Error("Распакованный архив превышает допустимый размер."),
            { userError: true }
          );
        }
        files.push({ rel, full: fullBuf, size: st.size });
      }
    }
  }

  walk(Buffer.from(rootDir), "");
  return files;
}

function stripSingleRootDir(files) {
  if (files.length === 0) return files;
  const firstSlash = files[0].rel.indexOf("/");
  if (firstSlash <= 0) return files;
  const prefix = files[0].rel.slice(0, firstSlash + 1);
  if (files.every((f) => f.rel.startsWith(prefix) && f.rel.length > prefix.length)) {
    return stripSingleRootDir(files.map((f) => ({ ...f, rel: f.rel.slice(prefix.length) })));
  }
  return files;
}

export const QUEST_SCRIPT_EXTS = Object.freeze(new Set([".qst", ".qs1", ".qs2"]));
export const STREAM_AUDIO_EXTS = Object.freeze(new Set([".mp3", ".ogg", ".wav", ".mid", ".midi"]));
export const GAME_ASSET_EXTS = Object.freeze(new Set([
  ".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".svg",
  ".mp3", ".ogg", ".wav", ".mid", ".midi",
  ".ttf", ".otf", ".woff2",
]));

function normArcRel(p) {
  return String(p || "").replace(/\\/g, "/").replace(/^\/+/, "");
}

export function isGameAssetFile(relPath, { excludeAudio = false } = {}) {
  const norm = normArcRel(relPath);
  if (!norm) return false;
  const bn = path.posix.basename(norm).toLowerCase();
  if (bn === "skin.xml") return true;
  const ext = path.posix.extname(bn);
  if (!GAME_ASSET_EXTS.has(ext)) return false;
  if (excludeAudio && STREAM_AUDIO_EXTS.has(ext)) return false;
  return true;
}

export function selectQuestPackageFiles(
  files,
  {
    entryRel = "",
    entryBytes = null,
    scopeToEntryDir = false,
    excludeAudio = false,
    keepAllScripts = false,
  } = {}
) {
  const normEntry = normArcRel(entryRel);
  const entryLow = normEntry.toLowerCase();
  const entryExt = path.posix.extname(entryLow);
  const entryDir = normEntry ? path.posix.dirname(normEntry) : "";
  const dirPrefix = (scopeToEntryDir && entryDir && entryDir !== ".") ? `${entryDir}/` : "";
  const dirPrefixLow = dirPrefix.toLowerCase();

  let hasInclude = Boolean(keepAllScripts) || entryExt === ".qs1" || entryExt === ".qs2";
  const includeRefs = new Set();
  if (entryBytes && entryBytes.length > 0 && entryExt !== ".qs1" && entryExt !== ".qs2") {
    const sample = decodeHtmlBytes(entryBytes.subarray(0, Math.min(entryBytes.length, 262144)));
    if (/%include\b/i.test(sample)) {
      hasInclude = true;
      const re = /(?:^|[\r\n])[ \t]*%include[ \t]+([^\r\n;]+)/gi;
      let m;
      while ((m = re.exec(sample)) !== null) {
        const ref = normArcRel(m[1].trim().replace(/^["']|["']$/g, "").trim()).toLowerCase();
        if (ref) includeRefs.add(ref);
      }
    }
  }

  return files.filter((f) => {
    const r = normArcRel(f.rel);
    const rLow = r.toLowerCase();
    if (dirPrefixLow && !rLow.startsWith(dirPrefixLow)) return false;
    if (entryLow && rLow === entryLow) return true;
    const relFromBase = dirPrefixLow ? rLow.slice(dirPrefixLow.length) : rLow;
    const bn = path.posix.basename(rLow);
    const fe = path.posix.extname(bn);
    if (isGameAssetFile(r, { excludeAudio })) return true;
    if (hasInclude && QUEST_SCRIPT_EXTS.has(fe)) return true;
    if (includeRefs.size > 0 && (includeRefs.has(relFromBase) || includeRefs.has(bn))) return true;
    return false;
  });
}

export function findEntryInArchive(files, wantEntry) {
  const normWant = normArcRel(wantEntry).toLowerCase();
  if (!normWant) return null;
  if (normWant.includes("*")) {
    const escaped = normWant.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");
    const re = new RegExp(`(^|/)${escaped}$`, "i");
    return files.find((f) => re.test(normArcRel(f.rel))) || null;
  }
  let hit = files.find((f) => normArcRel(f.rel).toLowerCase() === normWant);
  if (hit) return hit;
  const suffix = "/" + normWant;
  hit = files.find((f) => normArcRel(f.rel).toLowerCase().endsWith(suffix));
  if (hit) return hit;
  const baseWant = path.posix.basename(normWant);
  return files.find((f) => path.posix.basename(normArcRel(f.rel).toLowerCase()) === baseWant) || null;
}

export async function convertArchiveToQuestBytes(bytes, origName, ext, cfg, opts = {}) {
  const lowExt = String(ext || path.extname(origName || "")).toLowerCase();
  const tools = detectArchiverTools();
  const candidates = [];

  if (lowExt === ".rar") {
    if (tools.unrar) candidates.push({ kind: "unrar", bin: tools.unrar });
    if (tools.sevenZip) candidates.push({ kind: "7z", bin: tools.sevenZip });
    if (tools.bsdtar) candidates.push({ kind: "bsdtar", bin: tools.bsdtar });
  } else if (lowExt === ".7z") {
    if (tools.sevenZip) candidates.push({ kind: "7z", bin: tools.sevenZip });
    if (tools.bsdtar) candidates.push({ kind: "bsdtar", bin: tools.bsdtar });
  } else if (lowExt === ".zip") {
    if (tools.sevenZip) candidates.push({ kind: "7z", bin: tools.sevenZip });
    if (tools.unzip) candidates.push({ kind: "unzip", bin: tools.unzip });
    if (tools.bsdtar) candidates.push({ kind: "bsdtar", bin: tools.bsdtar });
  }

  if (candidates.length === 0) {
    throw Object.assign(
      new Error(`На сервере не установлен распаковщик для формата ${lowExt}.`),
      { userError: true }
    );
  }

  const maxFiles = cfg?.archives?.maxFiles || 2000;
  const maxUnpackedBytes = cfg?.archives?.maxUnpackedBytes ?? 500 * 1024 * 1024;
  const timeoutMs = cfg?.archives?.timeoutMs || 60000;

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "playqst_arc_"));
  try {
    const arcFile = path.join(tmpRoot, `archive${lowExt}`);
    const outDir = path.join(tmpRoot, "out");
    fs.mkdirSync(outDir);
    fs.writeFileSync(arcFile, bytes);

    let extracted = false;
    let lastErr = null;
    await withArchiveSlot(async () => {
      for (const tool of candidates) {
        try {
          await runExtractor(tool, arcFile, outDir, timeoutMs);
          extracted = true;
          break;
        } catch (err) {
          lastErr = err;
          fs.rmSync(outDir, { recursive: true, force: true });
          fs.mkdirSync(outDir);
        }
      }
    });
    if (!extracted) {
      const msg = String(lastErr?.stderr || lastErr?.message || "").slice(0, 180);
      throw Object.assign(
        new Error(`Не удалось распаковать архив ${lowExt}${msg ? ` (${msg.trim()})` : ""}.`),
        { userError: true }
      );
    }

    const files = stripSingleRootDir(collectExtractedFiles(outDir, maxFiles, maxUnpackedBytes));
    if (files.length === 0) {
      throw Object.assign(new Error("Архив пуст."), { userError: true });
    }

    const wantEntry = typeof opts?.entry === "string" ? opts.entry.trim() : "";
    if (wantEntry) {
      const picked = findEntryInArchive(files, wantEntry);
      if (!picked) {
        throw Object.assign(
          new Error(`Файл «${wantEntry}» не найден внутри архива.`),
          { userError: true }
        );
      }
      const pExt = path.extname(picked.rel).toLowerCase();
      const entryBytes = new Uint8Array(fs.readFileSync(picked.full));
      if (pExt === ".qsz") {
        return {
          bytes: entryBytes,
          ext: ".qsz",
          virtualName: path.posix.basename(normArcRel(picked.rel)),
          converted: true,
        };
      }
      const pRel = normArcRel(picked.rel);
      const pDir = path.posix.dirname(pRel);
      const dirPrefix = pDir && pDir !== "." ? `${pDir}/` : "";
      const siblings = selectQuestPackageFiles(files, {
        entryRel: pRel,
        entryBytes,
        scopeToEntryDir: true,
        excludeAudio: false,
      });
      if (siblings.length > 1) {
        const ordered = [
          picked,
          ...siblings.filter((f) => f !== picked),
        ];
        const zipEntries = ordered.map((f) => {
          const r = normArcRel(f.rel);
          const relName = dirPrefix && r.startsWith(dirPrefix) ? r.slice(dirPrefix.length) : r;
          return { name: relName, data: fs.readFileSync(f.full) };
        });
        const stem = path.posix.basename(pRel, pExt) || "quest";
        return {
          bytes: buildQszZip(zipEntries),
          ext: ".qsz",
          virtualName: `${stem}.qsz`,
          converted: true,
        };
      }
      return {
        bytes: entryBytes,
        ext: pExt || ".qst",
        virtualName: path.posix.basename(pRel),
        converted: true,
      };
    }

    const qstFiles = files.filter((f) => QUEST_SCRIPT_EXTS.has(path.extname(f.rel).toLowerCase()));
    const qszFiles = files.filter((f) => path.extname(f.rel).toLowerCase() === ".qsz");

    // 1. Вложенный .qsz без .qst рядом (частый случай на plut.info / rilarhiv.ru)
    if (qstFiles.length === 0 && qszFiles.length >= 1) {
      if (opts?.allowChoices && qszFiles.length >= 2) {
        return {
          kind: "entries",
          entries: qszFiles.map((f) => normArcRel(f.rel)),
        };
      }
      const picked = qszFiles[0];
      return {
        bytes: new Uint8Array(fs.readFileSync(picked.full)),
        ext: ".qsz",
        virtualName: path.basename(picked.rel),
        converted: true,
      };
    }

    if (qstFiles.length === 0) {
      throw Object.assign(
        new Error("Внутри архива не найден файл квеста (.qst, .qs1, .qs2, .qsz)."),
        { userError: true }
      );
    }

    // 2. Один .qst/.qs1/.qs2 — отдаём напрямую, если рядом нет реальных ассетов игры (skin.xml / медиа / %include)
    if (qstFiles.length === 1) {
      const only = qstFiles[0];
      const fext = path.extname(only.rel).toLowerCase() || ".qst";
      const onlyBytes = new Uint8Array(fs.readFileSync(only.full));
      const selected = selectQuestPackageFiles(files, {
        entryRel: only.rel,
        entryBytes: onlyBytes,
        scopeToEntryDir: false,
        excludeAudio: false,
      });
      if (selected.length <= 1) {
        return {
          bytes: onlyBytes,
          ext: fext,
          virtualName: path.basename(only.rel),
          converted: true,
        };
      }
      const ordered = [only, ...selected.filter((f) => f !== only)];
      const zipEntries = ordered.map((f) => ({
        name: f.rel,
        data: f === only ? onlyBytes : fs.readFileSync(f.full),
      }));
      const stem = path.basename(only.rel, fext) || path.basename(origName || "quest", lowExt) || "quest";
      return {
        bytes: buildQszZip(zipEntries),
        ext: ".qsz",
        virtualName: `${stem}.qsz`,
        converted: true,
      };
    }

    // 3. Несколько квест-файлов + игровые ресурсы -> чистый .qsz без .md/.bat/.exe/.txt мусора
    const includeSample = Buffer.concat(
      qstFiles.slice(0, 16).map((f) => fs.readFileSync(f.full).subarray(0, 65536))
    );
    const selected = selectQuestPackageFiles(files, {
      entryBytes: includeSample,
      keepAllScripts: true,
      excludeAudio: false,
    });
    const zipEntries = selected.map((f) => ({
      name: f.rel,
      data: fs.readFileSync(f.full),
    }));
    const qszBytes = buildQszZip(zipEntries);
    const stem = path.basename(origName || "quest", lowExt) || "quest";
    return {
      bytes: qszBytes,
      ext: ".qsz",
      virtualName: `${stem}.qsz`,
      converted: true,
    };
  } finally {
    try {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
}
