/**
 * Чистая игровая и каталожная логика Mini App (без DOM и браузерных API).
 * Переиспользуется браузером (webapp/app.mjs) и unit-тестами (tests/bot.test.mjs).
 */

export const FMT = Object.freeze({
  BOLD: 1,
  ITALIC: 2,
  UNDERLINE: 4,
  STRIKE: 8,
  CODE: 16,
  SUP: 32,
  SUB: 64,
});

export const THEMES = Object.freeze([
  { id: "jurq", label: "jURQ", bg: "#ffffff" },
  { id: "paper", label: "Бумага", bg: "#f6f1e7" },
  { id: "fireurq", label: "FireURQ", bg: "#000000" },
  { id: "urq_dos", label: "urq_dos", bg: "#22252a" },
  { id: "high_contrast", label: "Контраст", bg: "#000000" },
]);

export function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

export function bytesToB64(bytes) {
  if (!bytes || !bytes.length) return "";
  let s = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    s += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(s);
}

export function b64ToBytes(b64) {
  if (!b64) return null;
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; ++i) out[i] = bin.charCodeAt(i);
  return out;
}

function getScreenLocsSet(screen) {
  const locs = new Set();
  const cur = String(screen?.current_loc || "").trim().toLowerCase();
  if (cur) locs.add(cur);
  if (Array.isArray(screen?.visited_locs)) {
    for (const v of screen.visited_locs) {
      const low = String(v || "").trim().toLowerCase();
      if (low) locs.add(low);
    }
  }
  return locs;
}

function hasLocMatch(locList, locsSet) {
  if (!Array.isArray(locList) || !locList.length || !locsSet.size) return false;
  return locList.some((x) => locsSet.has(String(x || "").trim().toLowerCase()));
}

export function resolveSettingRule(rule, screen, fallback = undefined) {
  if (rule === undefined || rule === null) return fallback;
  if (Array.isArray(rule)) {
    if (!rule.length) return fallback;
    const locs = getScreenLocsSet(screen);
    if (typeof rule[0] === "string") {
      return hasLocMatch(rule, locs) ? true : fallback;
    }
    let defVal = fallback;
    for (const item of rule) {
      if (!item || typeof item !== "object") continue;
      if (item.default !== undefined) defVal = item.default;
      if (hasLocMatch(item.locs, locs)) return item.value;
    }
    return defVal;
  }
  if (typeof rule === "object") {
    const locs = getScreenLocsSet(screen);
    if (hasLocMatch(rule.locs, locs)) return rule.value;
    return rule.default !== undefined ? rule.default : fallback;
  }
  return rule;
}

export function matchGameLocRule(rule, screen) {
  return Boolean(resolveSettingRule(rule, screen, false));
}

export function isOverflowLoc(game, screen) {
  return matchGameLocRule(game?.overflow, screen);
}

export function isAutofitLoc(game, screen) {
  return matchGameLocRule(game?.autofit, screen);
}

export function isClipLongLoc(game, screen) {
  return matchGameLocRule(game?.clipLong, screen);
}

export function detectEnding(game, screen) {
  if (!screen) return null;
  const settled = screen.state === "end" || screen.state === "quit";
  if (settled && game?.hooks && typeof game.hooks === "object") {
    const byLow = new Map();
    for (const [k, v] of Object.entries(game.hooks)) {
      if (k && v) byLow.set(k.trim().toLowerCase(), v);
    }
    const locs = [...(screen.visited_locs || [])].reverse();
    if (screen.current_loc) locs.push(screen.current_loc);
    for (const loc of locs) {
      const hit = byLow.get(String(loc || "").trim().toLowerCase());
      if (hit === true || (typeof hit === "object" && hit.ending)) {
        return { source: "hook", label: String(loc || ""), hook: typeof hit === "object" ? hit : { ending: true } };
      }
    }
  }
  if (screen.state === "quit") return { source: "quit", label: "", hook: null };
  if (screen.state === "end") {
    const btns = (screen.buttons || []).filter((b) => !b.is_phantom);
    const lnks = (screen.links || []).filter((l) => !l.is_phantom);
    const hasInvActions = typeof screen.has_inventory_actions === "boolean"
      ? screen.has_inventory_actions
      : Boolean(screen.has_inventory);
    const hasDecorActions = Array.isArray(screen.decors) && screen.decors.some((d) =>
      d && d.enabled !== false && (
        Boolean(d.action_id) ||
        (Array.isArray(d.text_segs) && d.text_segs.some((sg) => sg && sg.is_link && sg.action_id))
      )
    );
    if (!btns.length && !lnks.length && !hasInvActions && !hasDecorActions) {
      return { source: "deadend", label: "", hook: null };
    }
  }
  return null;
}

export function resolveNextGame(game, ending, catalog) {
  if (!game || !ending || !catalog) return null;
  let nextId = ending.hook && ending.hook.next !== undefined ? ending.hook.next : game.next;
  if (nextId === undefined) {
    const cats = game.categories || [];
    const cycleCat = (catalog.categories || []).find((c) => c.cycle && cats.includes(c.id));
    if (cycleCat) {
      const list = (catalog.games || []).filter((g) => !g.disabled && (g.categories || []).includes(cycleCat.id));
      const idx = list.findIndex((g) => g.id === game.id);
      if (idx >= 0 && idx + 1 < list.length) nextId = list[idx + 1].id;
    }
  }
  if (!nextId || nextId === game.id) return null;
  return (catalog.games || []).find((g) => !g.disabled && g.id === nextId) || null;
}

export function primaryScreenLoc(screen) {
  if (!screen) return "";
  const v = Array.isArray(screen.visited_locs) ? screen.visited_locs : [];
  if (v.length > 0 && v[v.length - 1]) return String(v[v.length - 1]);
  return String(screen.current_loc || "");
}

export function shortCatLabel(c) {
  return String(c?.title || c?.id || "").replace(/^Цикл:\s*/i, "");
}

export const TAG_CLOUD_MODES = Object.freeze([
  { id: "hill", label: "Горкой" },
  { id: "scale", label: "Облаком" },
  { id: "count", label: "По количеству" },
  { id: "alpha", label: "По алфавиту" },
]);

export function buildOrganicCloudOrder(items) {
  const sorted = [...items].sort((a, b) => b.count - a.count);
  const out = [];
  for (let i = 0; i < sorted.length; ++i) {
    if (i % 2 === 0) out.push(sorted[i]);
    else out.unshift(sorted[i]);
  }
  return out;
}

export function buildTagCloudOrder(items, mode = "hill") {
  if (!Array.isArray(items) || !items.length) return [];
  if (mode === "count") {
    return [...items].sort(
      (a, b) => (b.count - a.count) || shortCatLabel(a.cat).localeCompare(shortCatLabel(b.cat), "ru")
    );
  }
  if (mode === "alpha") {
    return [...items].sort(
      (a, b) => shortCatLabel(a.cat).localeCompare(shortCatLabel(b.cat), "ru")
    );
  }
  return buildOrganicCloudOrder(items);
}

export function calcCloudTagScale(count, minCount, maxCount) {
  const lo = Math.max(1, Number(minCount) || 1);
  const hi = Math.max(lo, Number(maxCount) || lo);
  if (hi <= lo) return 1;
  const c = clamp(Number(count) || lo, lo, hi);
  const t = Math.sqrt((c - lo) / (hi - lo));
  return Math.round((0.76 + t * 0.94) * 100) / 100;
}

export function sliceCatalogPage(items, limit = 100) {
  const list = Array.isArray(items) ? items : [];
  const n = Number.parseInt(String(limit ?? ""), 10);
  const cap = Number.isInteger(n) && n > 0 ? n : 100;
  const shown = Math.min(list.length, cap);
  return {
    items: list.slice(0, shown),
    total: list.length,
    shown,
    remaining: Math.max(0, list.length - shown),
  };
}

export const VALID_FX_NAMES = Object.freeze(["confetti", "firework", "boom", "sparks"]);
const VALID_FX_SET = new Set(VALID_FX_NAMES);

const CONFETTI_NUM_KEYS = new Set([
  "particleCount", "angle", "spread", "startVelocity", "decay", "gravity", "drift", "ticks", "scalar",
]);

function sanitizeFxOptions(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const out = {};
  for (const [k, v] of Object.entries(raw)) {
    if (CONFETTI_NUM_KEYS.has(k) && typeof v === "number" && Number.isFinite(v)) {
      out[k] = v;
    } else if (k === "flat" && typeof v === "boolean") {
      out.flat = v;
    } else if (k === "colors" && Array.isArray(v)) {
      const cols = v.filter((c) => typeof c === "string" && c.trim()).map((c) => c.trim()).slice(0, 16);
      if (cols.length) out.colors = cols;
    } else if (k === "shapes" && Array.isArray(v)) {
      const sh = v.filter((s) => s === "square" || s === "circle" || s === "star");
      if (sh.length) out.shapes = sh;
    } else if (k === "origin" && v && typeof v === "object" && !Array.isArray(v)) {
      const orig = {};
      if (typeof v.x === "number" && Number.isFinite(v.x)) orig.x = v.x;
      if (typeof v.y === "number" && Number.isFinite(v.y)) orig.y = v.y;
      if (Object.keys(orig).length) out.origin = orig;
    }
  }
  return Object.keys(out).length ? out : null;
}

function collectRawHookEffects(game, screen) {
  const raw = [];
  if (Array.isArray(screen?.effects)) raw.push(...screen.effects);
  const hooks = game?.hooks;
  if (hooks && typeof hooks === "object") {
    const byLow = new Map();
    for (const [k, v] of Object.entries(hooks)) {
      if (k && v && typeof v === "object") byLow.set(String(k).trim().toLowerCase(), v);
    }
    const locs = [];
    if (Array.isArray(screen?.visited_locs)) {
      for (let i = screen.visited_locs.length - 1; i >= 0; --i) {
        const v = String(screen.visited_locs[i] || "").trim().toLowerCase();
        if (v && !locs.includes(v)) locs.push(v);
      }
    }
    const cur = String(screen?.current_loc || "").trim().toLowerCase();
    if (cur && !locs.includes(cur)) locs.unshift(cur);
    for (const loc of locs) {
      const hit = byLow.get(loc);
      if (hit && Array.isArray(hit.effects)) raw.push(...hit.effects);
    }
  }
  return raw;
}

export function extractScreenEffects(game, screen) {
  const out = [];
  const seen = new Set();
  for (const item of collectRawHookEffects(game, screen)) {
    if (!item || typeof item !== "object") continue;
    if (item.type && String(item.type).trim().toLowerCase() !== "fx") continue;
    const name = String(item.name || item.fx || "").trim().toLowerCase();
    if (!name || !VALID_FX_SET.has(name)) continue;
    if (name !== "confetti" && seen.has(name)) continue;
    seen.add(name);
    const opts = item.options && typeof item.options === "object" ? item.options : null;
    const entry = { name };
    const cleanOpts = sanitizeFxOptions(opts);
    if (cleanOpts) entry.options = cleanOpts;
    const dur = item.duration ?? opts?.duration;
    const inten = item.intensity ?? opts?.intensity ?? item.strength ?? opts?.strength;
    const cnt = name === "confetti"
      ? item.count
      : (item.count ?? opts?.count ?? item.particleCount ?? opts?.particleCount);
    const col = item.color ?? opts?.color;
    if (typeof dur === "number" && dur > 0) entry.duration = dur;
    if (typeof inten === "number" && inten > 0) entry.intensity = inten;
    if (typeof cnt === "number" && cnt > 0) entry.count = cnt;
    if (typeof col === "string" && col.trim()) entry.color = col.trim();
    out.push(entry);
  }
  return out;
}

export function extractScreenHookSfx(game, screen) {
  const out = [];
  const seen = new Set();
  for (const item of collectRawHookEffects(game, screen)) {
    if (!item || typeof item !== "object") continue;
    const tp = String(item.type || "").trim().toLowerCase();
    if (tp !== "sfx" && tp !== "audio") continue;
    if (tp === "audio" && item.action && String(item.action).trim().toLowerCase() !== "play") continue;
    const file = String(item.src || item.file || "").trim();
    if (!file) continue;
    const key = file.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const rawVol = item.volume;
    const vol = typeof rawVol === "number" && Number.isFinite(rawVol)
      ? (rawVol > 0 && rawVol <= 1 ? Math.round(rawVol * 255) : clamp(Math.round(rawVol), 0, 255))
      : 255;
    out.push({ op: "play", file, volume: vol, looped: Boolean(item.loop) });
  }
  return out;
}

/* ===================== Этап C1: Единый реестр настроек GAME_SETTING_RULES ===================== */

export const BTN_LAYOUTS = Object.freeze([
  { id: "column", label: "Столбиком" },
  { id: "tiles", label: "Плиткой" },
  { id: "grid3", label: "3 в ряд" },
  { id: "list", label: "Списком" },
]);

export function normalizeBtnLayout(raw) {
  const s = String(raw || "").trim().toLowerCase();
  return (s === "column" || s === "tiles" || s === "grid3" || s === "list") ? s : "";
}

export function normalizeHotkeyPos(raw) {
  if (raw === false) return "off";
  const s = String(raw ?? "").trim().toLowerCase();
  if (s === "off" || s === "none" || s === "false" || s === "0") return "off";
  if (s === "left" || s === "1") return "left";
  if (s === "right" || s === "2") return "right";
  if (s === "inside" || s === "inner" || s === "3") return "inside";
  return "";
}

export function parseUrqColorCss(raw) {
  if (raw === null || raw === undefined || raw === "") return "";
  if (typeof raw === "number" && Number.isFinite(raw)) {
    const n = Math.trunc(raw) >>> 0;
    if (n === 0) return "#00000000";
    const a = (n >>> 24) & 0xff;
    const effA = a === 0 ? 0xff : a;
    const r = (n >>> 16) & 0xff;
    const g = (n >>> 8) & 0xff;
    const b = n & 0xff;
    const h = (x) => x.toString(16).padStart(2, "0");
    return effA === 0xff ? `#${h(r)}${h(g)}${h(b)}` : `#${h(r)}${h(g)}${h(b)}${h(effA)}`;
  }
  const s = String(raw).trim();
  if (!s) return "";
  if (isValidCssHexColor(s)) return s;
  if (s === "0") return "#00000000";
  const m = /^(?:0x|\$)?([0-9a-f]{6}|[0-9a-f]{8})$/i.exec(s);
  if (!m) return "";
  const hex = m[1].toLowerCase();
  if (hex.length === 8) {
    const aa = hex.slice(0, 2);
    const rgb = hex.slice(2);
    return aa === "ff" ? `#${rgb}` : `#${rgb}${aa}`;
  }
  return `#${hex}`;
}

export const GAME_SETTING_RULES = Object.freeze([
  { key: "theme", scope: "game", defaultValue: "urq_dos" },
  { key: "monospace", scope: "game", defaultValue: false },
  { key: "cols", scope: "game", defaultValue: null, min: 20, max: 160 },
  { key: "joinLines", scope: "game", defaultValue: null, min: 30, max: 120 },
  { key: "fontScale", scope: "game", defaultValue: 1, min: 0.5, max: 3 },
  { key: "overflow", scope: "loc", defaultValue: false },
  { key: "autofit", scope: "loc", defaultValue: false },
  { key: "clipLong", scope: "loc", defaultValue: false },
  { key: "noecho", scope: "game", defaultValue: false },
  { key: "indent", scope: "game", defaultValue: false },
  { key: "decorMode", scope: "game", defaultValue: "auto" },
  { key: "btnLayout", scope: "loc", defaultValue: "" },
  { key: "btnAlign", scope: "loc", defaultValue: "" },
  { key: "btnTxtAlign", scope: "loc", defaultValue: "" },
  { key: "hotkeys", scope: "loc", defaultValue: null },
  { key: "bar_color", scope: "loc", defaultValue: "" },
  { key: "bar_hide", scope: "loc", defaultValue: false },
]);

export function resolveEffectiveGameSettings({
  game = null,
  screen = null,
  prefs = {},
  userPickedTheme = false,
  userPickedIndent = false,
  userPickedBottomBar = false,
  manualOverflow = false,
  inLibrary = false,
} = {}) {
  const validTheme = (id) => THEMES.some((t) => t.id === id);
  const prefTheme = validTheme(prefs?.theme) ? prefs.theme : "urq_dos";
  const rawTheme = !inLibrary && game ? resolveSettingRule(game.theme, screen, "") : "";
  const gameTheme = (!inLibrary && game)
    ? (validTheme(rawTheme) ? rawTheme : (game.monospace ? "urq_dos" : ""))
    : "";
  const theme = (!inLibrary && !userPickedTheme && gameTheme) ? gameTheme : prefTheme;

  const baseScale = typeof prefs?.fontScale === "number" ? clamp(prefs.fontScale, 0.5, 3) : 1;
  const rawScale = !inLibrary && game ? resolveSettingRule(game.fontScale, screen, null) : null;
  const gameScale = (typeof rawScale === "number" && Number.isFinite(rawScale))
    ? clamp(rawScale, 0.5, 3)
    : 1;
  const fontScale = clamp(Math.round(baseScale * gameScale * 100) / 100, 0.5, 3);

  const rawColsVal = !inLibrary && game ? resolveSettingRule(game.cols, screen, null) : null;
  const rawCols = rawColsVal === false || rawColsVal === null ? NaN : Number.parseInt(String(rawColsVal), 10);
  const cols = Number.isInteger(rawCols) && rawCols >= 20 && rawCols <= 160 ? rawCols : null;

  const rawJoin = !inLibrary && game ? resolveSettingRule(game.joinLines, screen, null) : null;
  const joinNum = rawJoin === false || rawJoin === null
    ? NaN
    : (rawJoin === true ? 65 : Number.parseInt(String(rawJoin), 10));
  const joinLines = Number.isInteger(joinNum) && joinNum >= 30 && joinNum <= 120 ? joinNum : null;

  const rawOv = !inLibrary && game ? resolveSettingRule(game.overflow, screen, undefined) : undefined;
  const rawAf = !inLibrary && game ? resolveSettingRule(game.autofit, screen, undefined) : undefined;
  const rawClip = !inLibrary && game ? resolveSettingRule(game.clipLong, screen, undefined) : undefined;

  const locOverflow = rawOv === true;
  const locAutofit = rawAf === true;
  const overflow = !inLibrary && Boolean(manualOverflow || locOverflow || locAutofit);
  const autofit = !inLibrary && (rawAf === false ? false : Boolean(prefs?.autofit || locAutofit));
  const clipLong = !inLibrary && rawClip === false ? false : Boolean(prefs?.clipLong || rawClip === true);
  const noecho = !inLibrary && Boolean(game && resolveSettingRule(game.noecho, screen, false));

  const rawIndent = !inLibrary && game ? resolveSettingRule(game.indent, screen, undefined) : undefined;
  const gameIndent = typeof rawIndent === "boolean" ? rawIndent : null;
  const indent = !inLibrary && (userPickedIndent
    ? Boolean(prefs?.indent)
    : (gameIndent !== null ? gameIndent : Boolean(prefs?.indent)));

  const rawDm = String((!inLibrary && game ? resolveSettingRule(game.decorMode, screen, "auto") : "auto") || "auto")
    .trim()
    .toLowerCase();
  const decorMode = (rawDm === "fit" || rawDm === "fit-w" || rawDm === "fit-h" || rawDm === "adaptive" || rawDm === "canvas" || rawDm === "off") ? rawDm : "auto";

  const btnLayout = !inLibrary && game ? normalizeBtnLayout(resolveSettingRule(game.btnLayout, screen, "")) : "";
  const sanAl = (v) => {
    const s = String(v || "").trim().toLowerCase();
    return (s === "left" || s === "center" || s === "right") ? s : "";
  };
  const btnAlign = !inLibrary && game ? sanAl(resolveSettingRule(game.btnAlign, screen, "")) : "";
  const btnTxtAlign = !inLibrary && game ? sanAl(resolveSettingRule(game.btnTxtAlign, screen, "")) : "";
  const rawHk = !inLibrary && game ? resolveSettingRule(game.hotkeys, screen, null) : null;
  const hotkeys = rawHk === true ? true : (normalizeHotkeyPos(rawHk) || null);

  const urqlBarColor = !inLibrary ? parseUrqColorCss(screen?.ui?.bar_color) : "";
  const catBarColorRaw = !inLibrary && game
    ? resolveSettingRule(game.bar_color ?? game.barColor, screen, "")
    : "";
  const barColor = urqlBarColor || parseUrqColorCss(catBarColorRaw);

  const prefHide = prefs?.showBottomBar === false;
  const urqlBarHide = !inLibrary && typeof screen?.ui?.bar_hide === "boolean" ? screen.ui.bar_hide : null;
  const rawCatHide = !inLibrary && game
    ? resolveSettingRule(game.bar_hide ?? game.barHide, screen, undefined)
    : undefined;
  const catBarHide = typeof rawCatHide === "boolean" ? rawCatHide : null;
  const barHide = inLibrary
    ? false
    : (userPickedBottomBar
      ? prefHide
      : (urqlBarHide !== null ? urqlBarHide : (catBarHide !== null ? catBarHide : prefHide)));

  return {
    theme,
    fontScale,
    cols,
    joinLines,
    overflow,
    locOverflow,
    autofit,
    locAutofit,
    clipLong,
    noecho,
    indent,
    decorMode,
    btnLayout,
    btnAlign,
    btnTxtAlign,
    hotkeys,
    barColor,
    barHide,
  };
}

export function shouldShowEcho(game, screen, actionKind = "btn") {
  if (resolveSettingRule(game?.noecho, screen, false) === true) return false;
  const ui = screen?.ui;
  if (!ui || typeof ui !== "object") return true;
  if (ui.hide_local_echo) return false;
  if (actionKind === "btn" && ui.hide_btn_echo) return false;
  if (actionKind === "link" && ui.hide_link_echo) return false;
  return true;
}

export function isAsciiOrDividerLine(raw) {
  const t = String(raw || "").trim();
  if (!t) return true;
  const compact = t.replace(/\s+/g, "");
  const letters = (compact.match(/[A-Za-zА-Яа-яЁё]/g) || []).length;
  return letters === 0 || letters * 2 < compact.length;
}

export function shouldSkipParagraphIndent(lineText) {
  return isAsciiOrDividerLine(lineText);
}

const RE_LIST_LINE = /^(?:[*•·]\s|\d+[.)]\s|[-–—]\s+[A-ZА-ЯЁ«"])/;

function shouldJoinWrappedLines(prevLine, nextLine, wrapCols) {
  if (!prevLine || !nextLine || prevLine.block || nextLine.block) return false;
  const pRaw = prevLine.lastText !== undefined ? prevLine.lastText : prevLine.text;
  const pTrim = pRaw.trim();
  const nTrim = nextLine.text.trim();
  if (!pTrim || !nTrim) return false;
  if (isAsciiOrDividerLine(pRaw) || isAsciiOrDividerLine(nextLine.text)) return false;
  if (RE_LIST_LINE.test(nTrim)) return false;
  if (/[.!?…:][»"')]*$/.test(pTrim)) {
    return pTrim.length >= Math.round(wrapCols * 0.75);
  }
  return true;
}

export function reflowSegments(segments, wrapCols) {
  const cols = Number.parseInt(String(wrapCols || ""), 10);
  if (!Array.isArray(segments) || !segments.length || !Number.isInteger(cols) || cols < 30) {
    return segments;
  }

  const lines = [{ segs: [], text: "", block: false }];
  for (const sg of segments) {
    if (!sg) continue;
    if (sg.image) {
      if (lines[lines.length - 1].segs.length > 0) {
        lines.push({ segs: [], text: "", block: false });
      }
      lines[lines.length - 1].segs.push(sg);
      lines[lines.length - 1].block = true;
      lines.push({ segs: [], text: "", block: false });
      continue;
    }
    const raw = String(sg.text || "");
    const parts = raw.split("\n");
    for (let p = 0; p < parts.length; ++p) {
      if (p > 0) lines.push({ segs: [], text: "", block: false });
      const chunk = parts[p];
      if (!chunk) {
        if (sg.align && !lines[lines.length - 1].segs.length) {
          lines[lines.length - 1].segs.push({ ...sg, text: "" });
        }
        continue;
      }
      const cur = lines[lines.length - 1];
      cur.segs.push(parts.length === 1 ? sg : { ...sg, text: chunk });
      cur.text += chunk;
      if (sg.align && sg.align !== "left") cur.block = true;
    }
  }

  const merged = [];
  for (let i = 0; i < lines.length; ++i) {
    const ln = lines[i];
    if (merged.length > 0 && shouldJoinWrappedLines(merged[merged.length - 1], ln, cols)) {
      const prev = merged[merged.length - 1];
      const lastSeg = prev.segs[prev.segs.length - 1];
      if (lastSeg && typeof lastSeg.text === "string") {
        lastSeg.text = lastSeg.text.replace(/[ \t]+$/, "");
      }
      const firstNext = ln.segs[0];
      if (firstNext && typeof firstNext.text === "string") {
        firstNext.text = firstNext.text.replace(/^[ \t]+/, "");
      }
      prev.segs.push({ text: " ", is_link: false, link_index: -1, fmt: 0 }, ...ln.segs);
      prev.text = `${prev.text.trimEnd()} ${ln.text.trimStart()}`;
      prev.lastText = ln.text;
    } else {
      ln.lastText = ln.text;
      merged.push(ln);
    }
  }

  const out = [];
  for (let i = 0; i < merged.length; ++i) {
    if (i > 0) {
      const prevIsImg = merged[i - 1].segs.length === 1 && Boolean(merged[i - 1].segs[0]?.image);
      if (!prevIsImg) {
        out.push({ text: "\n", is_link: false, link_index: -1, fmt: 0 });
      }
    }
    for (const sg of merged[i].segs) out.push(sg);
  }
  return out;
}

/* ===================== Этап C2: Маппинг дельты style_* и шрифтов ===================== */

export function isValidQuestUrl(raw) {
  const s = String(raw || "").trim();
  if (!/^https?:\/\//i.test(s) || /[\r\n]/.test(s)) return false;
  try {
    const u = new URL(s);
    const h = u.hostname || "";
    return (u.protocol === "http:" || u.protocol === "https:") &&
      h.includes(".") &&
      !h.startsWith(".") &&
      !h.endsWith(".");
  } catch {
    return false;
  }
}

export function isValidCssHexColor(val) {
  return typeof val === "string" && /^#[0-9a-f]{3,8}$/i.test(val.trim());
}

export const STYLE_VAR_CSS_MAP = Object.freeze({
  style_colors_bgcolor: { kind: "color", vars: ["--bg"] },
  style_colors_textcolor: { kind: "color", vars: ["--fg"] },
  style_colors_echocolor: { kind: "color", vars: ["--echo"] },
  style_colors_linkcolor: { kind: "color", vars: ["--link"] },
  style_colors_linkhcolor: { kind: "color", vars: ["--link-h"] },
  style_colors_badlinkcolor: { kind: "color", vars: ["--danger"] },
  style_input_selbg: { kind: "color", vars: ["--sel-bg"] },
  style_input_selfg: { kind: "color", vars: ["--sel-fg"] },
  style_input_hintcolor: { kind: "color", vars: ["--muted"] },
  style_buttons_bg_normal: { kind: "color", vars: ["--btn-bg"] },
  style_buttons_border_normal: { kind: "color", vars: ["--btn-border"] },
  style_buttons_text_normal: { kind: "color", vars: ["--btn-fg"] },
  style_buttons_text_disabled: { kind: "color", vars: ["--btn-d-fg"] },
  style_buttons_bg_focused: { kind: "color", vars: ["--btn-f-bg", "--btn-h-bg"] },
  style_buttons_border_focused: { kind: "color", vars: ["--btn-f-border", "--btn-h-border"] },
  style_buttons_text_focused: { kind: "color", vars: ["--btn-h-fg"] },
  style_buttons_text_pressed: { kind: "color", vars: ["--btn-p-fg"] },
  style_buttons_radius: { kind: "radius", vars: ["--radius"] },
  style_menu_bgcolor: { kind: "color", vars: ["--panel-bg"] },
  style_menu_bordercolor: { kind: "color", vars: ["--panel-border"] },
  style_dos_link: { kind: "color", themeOnly: "urq_dos", vars: ["--link"] },
  style_dos_link_hl_bg: { kind: "color", themeOnly: "urq_dos", vars: ["--link-h-bg"] },
  style_dos_link_hl_text: { kind: "color", themeOnly: "urq_dos", vars: ["--link-h"] },
  style_dos_btn_text: { kind: "color", themeOnly: "urq_dos", vars: ["--btn-fg"] },
  style_dos_btn_hl_bg: { kind: "color", themeOnly: "urq_dos", vars: ["--btn-h-bg", "--btn-f-bg"] },
  style_dos_btn_hl_text: { kind: "color", themeOnly: "urq_dos", vars: ["--btn-h-fg"] },
  style_linespacing: { kind: "px", min: 0, max: 64, vars: ["--urq-line-gap"] },
  style_paraspacing: { kind: "px", min: 0, max: 128, vars: ["--urq-para-gap"] },
  style_colors_linkunderline: { kind: "attr", attr: "data-urq-underline", min: 0, max: 3 },
  style_btnlayout: { kind: "btnlayout", attr: "data-urq-btnlayout" },
  style_buttons_hotkey_pos: { kind: "hotkeypos", attr: "data-urq-hotkeys" },
});

const THEME_SURFACES = Object.freeze({
  jurq: { bg: "#ffffff", btnBg: "#ffffff", btnFocusBg: "#f9fafb" },
  paper: { bg: "#f6f1e7", btnBg: "#eae2d2", btnFocusBg: "#e3c8a0" },
  fireurq: { bg: "#000000", btnBg: "#161c28", btnFocusBg: "#243c66" },
  urq_dos: { bg: "#22252a", btnBg: "#22252a", btnFocusBg: "#a6aaa9" },
  high_contrast: { bg: "#000000", btnBg: "#000000", btnFocusBg: "#ffee00" },
});

function parseHexRgb(hex) {
  const s = String(hex || "").trim().replace(/^#/, "");
  if (s.length === 3 || s.length === 4) {
    return [parseInt(s[0] + s[0], 16), parseInt(s[1] + s[1], 16), parseInt(s[2] + s[2], 16)];
  }
  if (s.length === 6 || s.length === 8) {
    return [parseInt(s.slice(0, 2), 16), parseInt(s.slice(2, 4), 16), parseInt(s.slice(4, 6), 16)];
  }
  return null;
}

function relativeLuminance(rgb) {
  const lin = rgb.map((c) => {
    const v = c / 255;
    return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
}

function contrastRatioHex(fgHex, bgHex) {
  const fg = parseHexRgb(fgHex);
  const bg = parseHexRgb(bgHex);
  if (!fg || !bg) return 21;
  const l1 = relativeLuminance(fg);
  const l2 = relativeLuminance(bg);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

function rgbToHsl(r, g, b) {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h;
  if (max === rn) h = (gn - bn) / d + (gn < bn ? 6 : 0);
  else if (max === gn) h = (bn - rn) / d + 2;
  else h = (rn - gn) / d + 4;
  return [h * 60, s, l];
}

function hslToRgb(h, s, l) {
  const hn = ((h % 360) + 360) % 360;
  if (s <= 0) {
    const v = Math.round(clamp(l, 0, 1) * 255);
    return [v, v, v];
  }
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((hn / 60) % 2) - 1));
  const m = l - c / 2;
  let r1 = 0;
  let g1 = 0;
  let b1 = 0;
  if (hn < 60) [r1, g1, b1] = [c, x, 0];
  else if (hn < 120) [r1, g1, b1] = [x, c, 0];
  else if (hn < 180) [r1, g1, b1] = [0, c, x];
  else if (hn < 240) [r1, g1, b1] = [0, x, c];
  else if (hn < 300) [r1, g1, b1] = [x, 0, c];
  else [r1, g1, b1] = [c, 0, x];
  return [
    Math.round(clamp(r1 + m, 0, 1) * 255),
    Math.round(clamp(g1 + m, 0, 1) * 255),
    Math.round(clamp(b1 + m, 0, 1) * 255),
  ];
}

function rgbToHex(rgb) {
  return "#" + rgb.map((v) => clamp(Math.round(v), 0, 255).toString(16).padStart(2, "0")).join("");
}

/* Точная 16-цветная DOS-палитра из fireurq-sdl/src/f2_host_common.c (k_host_dos_colors[16]) */
export const DOS_PALETTE_HEX = Object.freeze([
  "#000000", "#000080", "#008000", "#008080",
  "#800000", "#800080", "#808000", "#c0c0c0",
  "#808080", "#0000ff", "#00ff00", "#00ffff",
  "#ff0000", "#ff00ff", "#ffff00", "#ffffff",
]);
const DOS_PALETTE_SET = new Set(DOS_PALETTE_HEX);

export function isDosPaletteHex(hex) {
  if (!isValidCssHexColor(hex)) return false;
  let s = hex.trim().toLowerCase();
  if (s.length === 4 || s.length === 5) {
    s = `#${s[1]}${s[1]}${s[2]}${s[2]}${s[3]}${s[3]}`;
  } else if (s.length === 9) {
    s = s.slice(0, 7);
  }
  return DOS_PALETTE_SET.has(s);
}

export function adjustTextColorForBg(fgHex, bgHex, minContrast = 4.8) {
  if (!isValidCssHexColor(fgHex) || !isValidCssHexColor(bgHex)) return fgHex;
  const fg = parseHexRgb(fgHex);
  const bg = parseHexRgb(bgHex);
  if (!fg || !bg) return fgHex;
  const bgLum = relativeLuminance(bg);
  const fgLum = relativeLuminance(fg);
  const curRatio = (Math.max(fgLum, bgLum) + 0.05) / (Math.min(fgLum, bgLum) + 0.05);
  if (curRatio >= minContrast) return fgHex;

  const darkBg = bgLum < 0.35;
  let [h, s, l] = rgbToHsl(fg[0], fg[1], fg[2]);

  // Чистый синий на тёмном фоне при простом высветлении уходит в сиреневый — смещаем к терминальному синему
  if (darkBg && s > 0.35 && h >= 220 && h <= 260) {
    h = 212;
    s = Math.min(s, 0.92);
  } else if (!darkBg && s > 0.45 && h >= 48 && h <= 72) {
    // Чистый жёлтый на светлом фоне при затемнении уходит в грязно-оливковый — уводим в читаемую охру
    h = 40;
  }

  let lo = darkBg ? l : 0.04;
  let hi = darkBg ? 0.96 : l;
  let bestRgb = hslToRgb(h, s, darkBg ? hi : lo);
  for (let i = 0; i < 12; ++i) {
    const mid = (lo + hi) * 0.5;
    const cand = hslToRgb(h, s, mid);
    const cLum = relativeLuminance(cand);
    const ratio = (Math.max(cLum, bgLum) + 0.05) / (Math.min(cLum, bgLum) + 0.05);
    if (ratio >= minContrast) {
      bestRgb = cand;
      if (darkBg) hi = mid;
      else lo = mid;
    } else {
      if (darkBg) lo = mid;
      else hi = mid;
    }
  }
  return rgbToHex(bestRgb);
}

const UNPAIRED_TEXT_BG_CHECK = Object.freeze({
  style_colors_textcolor: { pairKey: "style_colors_bgcolor", surface: "bg" },
  style_buttons_text_normal: { pairKey: "style_buttons_bg_normal", surface: "btnBg" },
  style_buttons_text_focused: { pairKey: "style_buttons_bg_focused", surface: "btnFocusBg" },
});

export function mapUrqlStyleToCss(styleObj, activeTheme = "urq_dos", opts = {}) {
  const vars = {};
  const attrs = {};
  let bg = "";
  if (!styleObj || typeof styleObj !== "object" || Array.isArray(styleObj)) {
    return { vars, attrs, bg };
  }
  const hasButtonFrame = Boolean(opts?.hasButtonFrame);
  const hasSkinCanvas = Boolean(opts?.hasSkinCanvas);
  const surfaces = THEME_SURFACES[activeTheme] || THEME_SURFACES.urq_dos;
  for (const [key, rawVal] of Object.entries(styleObj)) {
    const spec = STYLE_VAR_CSS_MAP[key];
    if (!spec) continue;
    if (spec.themeOnly && spec.themeOnly !== activeTheme) continue;

    if (spec.kind === "color") {
      if (activeTheme === "high_contrast") continue;
      if (!isValidCssHexColor(rawVal)) continue;
      const hex = rawVal.trim();
      const check = UNPAIRED_TEXT_BG_CHECK[key];
      const skipContrast = check && (
        (hasSkinCanvas && check.surface === "bg") ||
        (hasButtonFrame && (check.surface === "btnBg" || check.surface === "btnFocusBg"))
      );
      if (check && !skipContrast && !isValidCssHexColor(styleObj[check.pairKey])) {
        const effBg = (check.surface === "bg" && isValidCssHexColor(styleObj.style_colors_bgcolor))
          ? styleObj.style_colors_bgcolor.trim()
          : surfaces[check.surface];
        if (contrastRatioHex(hex, effBg) < 3.0) continue;
      }
      for (const vname of spec.vars) vars[vname] = hex;
      if (key === "style_colors_bgcolor") bg = hex;
    } else if (spec.kind === "radius") {
      const n = Number(rawVal);
      if (!Number.isFinite(n)) continue;
      const cssVal = n < 0 ? "999px" : `${clamp(Math.round(n), 0, 64)}px`;
      for (const vname of spec.vars) vars[vname] = cssVal;
    } else if (spec.kind === "px") {
      const n = Number(rawVal);
      if (!Number.isFinite(n)) continue;
      const cssVal = `${clamp(Math.round(n), spec.min ?? 0, spec.max ?? 64)}px`;
      for (const vname of spec.vars) vars[vname] = cssVal;
    } else if (spec.kind === "attr") {
      const n = Number.parseInt(String(rawVal), 10);
      if (Number.isInteger(n) && n >= (spec.min ?? 0) && n <= (spec.max ?? 10)) {
        attrs[spec.attr] = String(n);
      }
    } else if (spec.kind === "btnlayout") {
      const norm = normalizeBtnLayout(rawVal);
      if (norm) attrs[spec.attr] = norm;
    } else if (spec.kind === "hotkeypos") {
      const norm = normalizeHotkeyPos(rawVal);
      if (norm) attrs[spec.attr] = norm;
    } else if (spec.kind === "enum") {
      const s = String(rawVal || "").trim().toLowerCase();
      if (spec.allowed.includes(s)) attrs[spec.attr] = s;
    }
  }
  if (activeTheme !== "high_contrast" &&
    isValidCssHexColor(styleObj.style_colors_linkhcolor) &&
    !Object.prototype.hasOwnProperty.call(vars, "--link-h-bg")) {
    vars["--link-h-bg"] = "transparent";
  }
  return { vars, attrs, bg };
}

function parseFontSpecParams(rawFont) {
  const out = { size: null, bold: false, italic: false, underline: false };
  const raw = String(rawFont || "");
  const br = raw.indexOf("[");
  if (br < 0) return out;
  const end = raw.indexOf("]", br + 1);
  const inner = end >= 0 ? raw.slice(br + 1, end) : raw.slice(br + 1);
  const parseBool = (v) => {
    const low = String(v || "").trim().toLowerCase();
    if (low === "true" || low === "yes" || low === "on") return true;
    if (low === "false" || low === "no" || low === "off") return false;
    const n = Number(low);
    return Number.isFinite(n) && Math.abs(n) > 1e-9;
  };
  let posIdx = 0;
  for (const part of inner.split(",")) {
    const tok = part.trim();
    if (!tok) {
      posIdx++;
      continue;
    }
    const eq = tok.indexOf("=");
    if (eq >= 0) {
      const k = tok.slice(0, eq).trim().toLowerCase();
      const v = tok.slice(eq + 1).trim();
      if (k === "s" || k === "size" || k === "pt") {
        const n = Number(v);
        if (Number.isFinite(n) && n >= 8 && n <= 96) out.size = n;
      } else if (k === "b" || k === "bold") {
        out.bold = parseBool(v);
      } else if (k === "i" || k === "italic") {
        out.italic = parseBool(v);
      } else if (k === "u" || k === "underline") {
        out.underline = parseBool(v);
      }
      continue;
    }
    const low = tok.toLowerCase();
    if (low === "bold" || low === "b") {
      out.bold = true;
    } else if (low === "italic" || low === "i") {
      out.italic = true;
    } else if (low === "underline" || low === "u") {
      out.underline = true;
    } else if (low === "regular" || low === "normal") {
      out.bold = false;
      out.italic = false;
    } else {
      if (posIdx === 0) {
        const n = Number(tok);
        if (Number.isFinite(n) && n >= 8 && n <= 96) out.size = n;
      }
      posIdx++;
    }
  }
  return out;
}

export function resolveFontFamilyCss(rawFont) {
  const params = parseFontSpecParams(rawFont);
  const s = String(rawFont || "").replace(/\s*\[[^\]]*\]\s*$/, "").trim();
  if (!s) return { cssFamily: "", loadFile: "", familyId: "", ...params };
  const low = s.toLowerCase();
  if (low === "serif" || low === "pt serif" || low === "ptserif" || low === "georgia") {
    return { cssFamily: 'Georgia, "Times New Roman", serif', loadFile: "", familyId: "", ...params };
  }
  if (low === "sans" || low === "sans-serif" || low === "pt sans" || low === "ptsans" || low === "arial") {
    return { cssFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif', loadFile: "", familyId: "", ...params };
  }
  if (low === "mono" || low === "monospace" || low === "pt mono" || low === "ptmono" || low === "consolas" || low === "courier" || low === "courier new") {
    return { cssFamily: "var(--font-mono)", loadFile: "", familyId: "", ...params };
  }
  if (/\.(?:ttf|otf|woff2?)$/i.test(s)) {
    const cleanId = "urq-font-" + low.replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48);
    const base = low.replace(/^.*[\\/]/, "");
    const fb = base.startsWith("georgia")
      ? 'Georgia, "Times New Roman", serif'
      : (base.startsWith("arial") ? '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif' : "var(--font-text)");
    return { cssFamily: `"${cleanId}", ${fb}`, loadFile: s, familyId: cleanId, ...params };
  }
  const safeName = s.replace(/["\\;\r\n]/g, "").trim().slice(0, 64);
  if (!safeName) return { cssFamily: "", loadFile: "", familyId: "", ...params };
  return { cssFamily: `"${safeName}", var(--font-text)`, loadFile: "", familyId: "", ...params };
}

export function resolveDecorRenderMode({
  gameDecorMode = "auto",
  manualDecorMode = "",
  screen = null,
} = {}) {
  const hasDecors = Array.isArray(screen?.decors) && screen.decors.length > 0;
  const hasSkinCanvas = Boolean(screen?.scene && Number(screen.scene.w) > 0 && Number(screen.scene.h) > 0);
  const hasScene = Boolean(screen?.scene);
  const hasAny = hasDecors || hasScene;
  const manual = String(manualDecorMode || "").trim().toLowerCase();
  const gameDef = String(gameDecorMode || "auto").trim().toLowerCase();
  const chosen = (manual && manual !== "auto") ? manual : (gameDef || "auto");
  if (!hasAny || chosen === "off") return "off";
  if (chosen === "fit" || chosen === "fit-w" || chosen === "fit-h") return chosen;
  if (chosen === "canvas") return "canvas";
  if (chosen === "adaptive") return "adaptive";
  return hasSkinCanvas ? "fit" : "adaptive";
}

export function classifyScreenUpdate(prevScreen, screen, { isInitial = false } = {}) {
  const cleared = Boolean(screen?.cleared);
  const deltaText = String(screen?.text || "");
  const hasNewText = deltaText.length > 0;
  const prevLoc = String(prevScreen?.location_text || "");
  const curLoc = String(screen?.location_text || "");
  const keptLocation = !isInitial && !cleared &&
    prevLoc.length > 0 &&
    curLoc.length >= prevLoc.length &&
    curLoc.startsWith(prevLoc) &&
    curLoc.length > deltaText.length;
  const curSegs = Array.isArray(screen?.segments) ? screen.segments : [];
  const prevSegs = Array.isArray(prevScreen?.segments) ? prevScreen.segments : [];
  const sameBackfilledImgOnly = !isInitial && !cleared && !hasNewText && !curLoc && !prevLoc &&
    curSegs.length > 0 && curSegs.length === prevSegs.length &&
    curSegs.every((sg, i) => Boolean(sg?.image) && sg.image === prevSegs[i]?.image);
  const emptyNoText = !isInitial && !cleared && !hasNewText && curSegs.length === 0;
  const isNoTextLocal = (keptLocation && !hasNewText) || sameBackfilledImgOnly || emptyNoText;
  const isLocalAppend = keptLocation && hasNewText;
  const sameLocation = keptLocation || isNoTextLocal;
  const keepActiveLinks = sameLocation;
  return { cleared, hasNewText, keptLocation, isNoTextLocal, isLocalAppend, sameLocation, keepActiveLinks };
}
