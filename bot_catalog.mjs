/**
 * Слой каталога, циклов, хуков, deep-ссылок и загрузки пакетов игр (локальных, URL и пользовательских)
 * для playqst_bot (Node.js 22+, zero npm dependencies).
 */

import fs from "node:fs";
import path from "node:path";
import { isArchiveExt, sha256Hex, toVirtualQuestName } from "./bot_uploads.mjs";
import {
  buildQszZip,
  convertArchiveToQuestBytes,
  fetchSafeUrl,
  needsArchiveConversion,
} from "./bot_import.mjs";

const SKIP_GAME_FILES = new Set([".ds_store", "thumbs.db", "catalog.json", "config.yaml", "config.yml"]);
const STREAM_ONLY_ASSET_EXTS = new Set([".mp3", ".ogg", ".wav", ".mid", ".midi"]);

export function normalizeGameHooks(rawHooks) {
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
    } else if (typeof rawVal === "object" && !Array.isArray(rawVal)) {
      entry = {
        ending: Boolean(rawVal.ending),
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

export function isScreenFinished(screen, game = null) {
  return Boolean(detectScreenEnding(game, screen));
}

export function matchGameOverflowLoc(game, screen) {
  const rule = game?.overflow;
  if (!rule) return false;
  if (rule === true) return true;
  const locs = new Set();
  const cur = String(screen?.current_loc || "").trim().toLowerCase();
  if (cur) locs.add(cur);
  if (Array.isArray(screen?.visited_locs)) {
    for (const v of screen.visited_locs) {
      const low = String(v || "").trim().toLowerCase();
      if (low) locs.add(low);
    }
  }
  const hasMatch = (list) =>
    Array.isArray(list) && list.length > 0 && locs.size > 0 &&
    list.some((x) => locs.has(String(x || "").trim().toLowerCase()));
  if (Array.isArray(rule)) {
    if (!rule.length) return false;
    if (typeof rule[0] === "string") return hasMatch(rule);
    let defVal = false;
    for (const item of rule) {
      if (!item || typeof item !== "object") continue;
      if (item.default !== undefined) defVal = Boolean(item.default);
      if (hasMatch(item.locs)) return Boolean(item.value);
    }
    return defVal;
  }
  if (typeof rule === "object") {
    if (hasMatch(rule.locs)) return Boolean(rule.value);
    return Boolean(rule.default);
  }
  return false;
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

function collectDirFiles(rootDir) {
  const out = [];
  function walk(dir, prefix) {
    const names = fs.readdirSync(dir).sort();
    for (const name of names) {
      const low = name.toLowerCase();
      if (SKIP_GAME_FILES.has(low) || low.endsWith(".bak") || low.endsWith(".tmp") || low.endsWith(".lint.md")) continue;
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

export function createCatalogManager({
  gamesDir,
  catalogCache,
  uploads,
  getBotConfig,
  maxQuestCache = 40,
}) {
  let cachedCatalog = null;
  let cachedCatalogSig = "";
  const questBytesCache = new Map();

  function qCacheGet(id) {
    if (!questBytesCache.has(id)) return null;
    const val = questBytesCache.get(id);
    questBytesCache.delete(id);
    questBytesCache.set(id, val);
    return val;
  }

  function qCachePut(id, val) {
    if (questBytesCache.has(id)) questBytesCache.delete(id);
    questBytesCache.set(id, val);
    const limit = Math.max(4, Number(maxQuestCache) || 40);
    while (questBytesCache.size > limit) {
      const oldest = questBytesCache.keys().next().value;
      questBytesCache.delete(oldest);
    }
  }

  function loadCatalog() {
    const catPath = path.join(gamesDir, "catalog.json");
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
    const catSig = `${st.ino}:${st.size}:${st.mtimeMs}`;
    if (cachedCatalog && catSig === cachedCatalogSig) {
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
      const cleanLocs = (arr) => (Array.isArray(arr) ? arr.map((x) => String(x || "").trim()).filter(Boolean) : []);
      const normalizeSettingRule = (raw, sanitize, emptyVal = null) => {
        if (raw === undefined || raw === null) return emptyVal;
        if (Array.isArray(raw)) {
          if (!raw.length) return emptyVal;
          if (typeof raw[0] === "string") {
            const locs = cleanLocs(raw);
            return locs.length ? locs : emptyVal;
          }
          const rules = [];
          for (const item of raw) {
            if (!item || typeof item !== "object") continue;
            const locs = cleanLocs(item.locs);
            const val = sanitize(item.value);
            const hasDef = item.default !== undefined;
            const defVal = hasDef ? sanitize(item.default) : undefined;
            if (locs.length && val !== undefined) {
              rules.push(hasDef && defVal !== undefined ? { default: defVal, value: val, locs } : { value: val, locs });
            } else if (hasDef && defVal !== undefined) {
              rules.push({ default: defVal, locs: [] });
            }
          }
          return rules.length ? rules : emptyVal;
        }
        if (typeof raw === "object") {
          const locs = cleanLocs(raw.locs);
          const val = sanitize(raw.value);
          const hasDef = raw.default !== undefined;
          const defVal = hasDef ? sanitize(raw.default) : undefined;
          const out = {};
          if (hasDef && defVal !== undefined) out.default = defVal;
          if (locs.length && val !== undefined) {
            out.value = val;
            out.locs = locs;
          }
          return Object.keys(out).length ? out : emptyVal;
        }
        const s = sanitize(raw);
        return s !== undefined ? s : emptyVal;
      };
      const sanBool = (v) => (typeof v === "boolean" ? v : undefined);
      const sanCols = (v) => {
        if (v === false || v === null) return null;
        const n = Number.parseInt(String(v ?? ""), 10);
        return Number.isInteger(n) && n >= 20 && n <= 160 ? n : undefined;
      };
      const sanJoin = (v) => {
        if (v === false) return false;
        if (v === true) return 65;
        const n = Number.parseInt(String(v ?? ""), 10);
        return Number.isInteger(n) && n >= 30 && n <= 120 ? n : undefined;
      };
      const sanFontScale = (v) => {
        const n = Number(v);
        return Number.isFinite(n) && n >= 0.5 && n <= 3 ? n : undefined;
      };
      const sanDecorMode = (v) => {
        const s = typeof v === "string" ? v.trim().toLowerCase() : "";
        return (s === "auto" || s === "fit" || s === "fit-w" || s === "fit-h" || s === "adaptive" || s === "canvas" || s === "off") ? s : undefined;
      };
      const sanBarColor = (v) => {
        if (typeof v === "number" && Number.isFinite(v)) return Math.trunc(v) >>> 0;
        const s = typeof v === "string" ? v.trim() : "";
        return s ? s : undefined;
      };
      const sanTheme = (v) => {
        const s = typeof v === "string" ? v.trim() : "";
        return s ? s : undefined;
      };
      const sanBtnLayout = (v) => {
        const s = typeof v === "string" ? v.trim().toLowerCase() : "";
        return (s === "column" || s === "tiles" || s === "grid3" || s === "list") ? s : undefined;
      };
      const sanAlign = (v) => {
        const s = typeof v === "string" ? v.trim().toLowerCase() : "";
        return (s === "left" || s === "center" || s === "right") ? s : undefined;
      };
      const sanHotkeys = (v) => {
        if (typeof v === "boolean") return v;
        const s = typeof v === "string" ? v.trim().toLowerCase() : "";
        if (s === "off" || s === "none" || s === "false" || s === "0") return "off";
        if (s === "left" || s === "right" || s === "inside") return s;
        return undefined;
      };

      const theme = normalizeSettingRule(g.theme, sanTheme, "");
      const cols = normalizeSettingRule(g.cols, sanCols, null);
      const joinLines = normalizeSettingRule(g.joinLines, sanJoin, null);
      const fontScale = normalizeSettingRule(g.fontScale, sanFontScale, null);
      const decorMode = normalizeSettingRule(g.decorMode, sanDecorMode, "");
      const btnLayout = normalizeSettingRule(g.btnLayout, sanBtnLayout, "");
      const btnAlign = normalizeSettingRule(g.btnAlign, sanAlign, "");
      const btnTxtAlign = normalizeSettingRule(g.btnTxtAlign, sanAlign, "");
      const hotkeys = normalizeSettingRule(g.hotkeys, sanHotkeys, null);
      const bar_color = normalizeSettingRule(g.bar_color ?? g.barColor, sanBarColor, "");
      const bar_hide = normalizeSettingRule(g.bar_hide ?? g.barHide, sanBool, null);
      const noecho = normalizeSettingRule(g.noecho, sanBool, false);
      const indent = normalizeSettingRule(g.indent, sanBool, null);
      const overflow = normalizeSettingRule(g.overflow, sanBool, false);
      const autofit = normalizeSettingRule(g.autofit, sanBool, false);
      const clipLong = normalizeSettingRule(g.clipLong, sanBool, false);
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
        theme,
        monospace: Boolean(g.monospace),
        cols,
        joinLines,
        fontScale,
        decorMode,
        btnLayout,
        btnAlign,
        btnTxtAlign,
        hotkeys,
        bar_color,
        bar_hide,
        noecho,
        indent,
        overflow,
        autofit,
        clipLong,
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
    cachedCatalogSig = catSig;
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
      return uploads ? uploads.getUserQuest(chatId, questId) : null;
    }
    return findGame(questId);
  }

  function resolveNextCycleGame(game, ending) {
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

  function resolveDeepLink(payload, cfg = getBotConfig?.()) {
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

  function isDedicatedGameDir(game, gameDir) {
    const gamesRoot = path.resolve(gamesDir);
    const resolvedDir = path.resolve(gameDir);
    if (resolvedDir === gamesRoot) return false;
    const cat = loadCatalog();
    for (const other of cat.games) {
      if (other.id === game.id || !other.file) continue;
      const otherDir = path.resolve(path.dirname(path.join(gamesDir, other.file)));
      if (otherDir === resolvedDir) return false;
    }
    return true;
  }

  function loadQuestPackage(game) {
    const fullPath = path.join(gamesDir, game.file);
    const gameDir = path.dirname(fullPath);
    const ext = path.extname(fullPath).toLowerCase();

    if (!isArchiveExt(ext) && isDedicatedGameDir(game, gameDir)) {
      const entryRel = path.relative(gameDir, fullPath).replace(/\\/g, "/");
      const entryLow = entryRel.toLowerCase();
      const nonAudio = collectDirFiles(gameDir).filter((f) => {
        if (f.rel.toLowerCase() === entryLow) return true;
        return !STREAM_ONLY_ASSET_EXTS.has(path.extname(f.rel).toLowerCase());
      });
      let files = nonAudio;
      if (nonAudio.length > 1) {
        const hasSiblingScript = nonAudio.some((f) => {
          if (f.rel.toLowerCase() === entryLow) return false;
          const fe = path.extname(f.rel).toLowerCase();
          return fe === ".qst" || fe === ".qs1" || fe === ".qs2" || fe === ".qsz";
        });
        if (hasSiblingScript) {
          const entryRaw = fs.readFileSync(fullPath);
          const sample = entryRaw.subarray(0, Math.min(entryRaw.length, 262144)).toString("latin1");
          const hasInclude = /%include\b/i.test(sample);
          files = nonAudio.filter((f) => {
            if (f.rel.toLowerCase() === entryLow) return true;
            const fe = path.extname(f.rel).toLowerCase();
            if (fe === ".qsz") return false;
            if (fe === ".qst" || fe === ".qs1" || fe === ".qs2") return hasInclude;
            return true;
          });
        }
      }
      if (files.length > 1) {
        const sig = `${entryRel}|` + files.map((f) => `${f.rel}:${f.size}:${f.mtimeMs}`).join("|");
        const cached = qCacheGet(game.id);
        if (cached && cached.sig === sig && cached.file === game.file) {
          return { bytes: cached.bytes, virtualFile: cached.virtualFile, entry: cached.entry || "", sha256: cached.sha256 };
        }
        const ordered = [
          ...files.filter((f) => f.rel.toLowerCase() === entryLow),
          ...files.filter((f) => f.rel.toLowerCase() !== entryLow),
        ];
        const bytes = buildQszZip(ordered.map((f) => ({ name: f.rel, data: fs.readFileSync(f.full) })));
        const entryBase = path.basename(fullPath, ext) || path.basename(gameDir);
        const virtualFile = `${entryBase}.qsz`;
        const entry = entryRel;
        const sha256 = sha256Hex(bytes);
        qCachePut(game.id, { file: game.file, sig, bytes, virtualFile, entry, sha256 });
        return { bytes, virtualFile, entry, sha256 };
      }
    }

    const st = fs.statSync(fullPath);
    const entry = isArchiveExt(ext) ? (game.entry || "") : "";
    const sig = `single:${entry}:${st.size}:${st.mtimeMs}`;
    const cached = qCacheGet(game.id);
    if (cached && cached.sig === sig && cached.file === game.file) {
      return { bytes: cached.bytes, virtualFile: cached.virtualFile, entry: cached.entry || "", sha256: cached.sha256 };
    }
    const bytes = new Uint8Array(fs.readFileSync(fullPath));
    const virtualFile = path.basename(game.file);
    const sha256 = sha256Hex(bytes);
    qCachePut(game.id, { file: game.file, sig, bytes, virtualFile, entry, sha256 });
    return { bytes, virtualFile, entry, sha256 };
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
    const actualSha = pkg.sha256 || sha256Hex(pkg.bytes);
    if (game?.sha256 && actualSha !== game.sha256) {
      throw new Error(`Несовпадение SHA-256 локального файла «${game.id}»`);
    }
    return { ...pkg, sha256: actualSha };
  }

  function clearCache() {
    cachedCatalog = null;
    cachedCatalogSig = "";
    questBytesCache.clear();
  }

  return {
    loadCatalog,
    findCategory,
    findGame,
    resolveGame,
    resolveNextCycleGame,
    resolveDeepLink,
    loadQuestPackageForGame,
    clearCache,
  };
}
