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
  { id: "urq_dos", label: "URQ_DOS", bg: "#22252a" },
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

export function matchGameLocRule(rule, screen) {
  if (!rule) return false;
  if (rule === true) return true;
  if (!Array.isArray(rule) || !rule.length) return false;
  const locs = new Set();
  const cur = String(screen?.current_loc || "").trim().toLowerCase();
  if (cur) locs.add(cur);
  if (Array.isArray(screen?.visited_locs)) {
    for (const v of screen.visited_locs) {
      const low = String(v || "").trim().toLowerCase();
      if (low) locs.add(low);
    }
  }
  if (!locs.size) return false;
  return rule.some((x) => locs.has(String(x || "").trim().toLowerCase()));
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
    if (!btns.length && !lnks.length && !hasInvActions) {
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

export function buildOrganicCloudOrder(items) {
  const sorted = [...items].sort((a, b) => b.count - a.count);
  const out = [];
  for (let i = 0; i < sorted.length; ++i) {
    if (i % 2 === 0) out.push(sorted[i]);
    else out.unshift(sorted[i]);
  }
  return out;
}

export const VALID_FX_NAMES = Object.freeze(["firework", "blast", "boom", "earthquake", "flash"]);
const VALID_FX_SET = new Set(VALID_FX_NAMES);

export function extractScreenEffects(game, screen) {
  const out = [];
  const seen = new Set();
  const pushList = (list) => {
    if (!Array.isArray(list)) return;
    for (const item of list) {
      if (!item || typeof item !== "object") continue;
      if (item.type && String(item.type).trim().toLowerCase() !== "fx") continue;
      const name = String(item.name || item.fx || "").trim().toLowerCase();
      if (!name || !VALID_FX_SET.has(name) || seen.has(name)) continue;
      seen.add(name);
      const entry = { name };
      if (typeof item.duration === "number" && item.duration > 0) entry.duration = item.duration;
      if (typeof item.intensity === "number" && item.intensity > 0) entry.intensity = item.intensity;
      if (typeof item.count === "number" && item.count > 0) entry.count = item.count;
      if (typeof item.color === "string" && item.color.trim()) entry.color = item.color.trim();
      out.push(entry);
    }
  };

  if (Array.isArray(screen?.effects)) pushList(screen.effects);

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
      if (hit && Array.isArray(hit.effects)) pushList(hit.effects);
    }
  }
  return out;
}
