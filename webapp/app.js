/**
 * playqst webapp v0.1 — быстрый zero-deps веб-плеер на FireURQ-SDL WASM.
 * Работает автономно в XAMPP (C:\xampp\htdocs\playqst\webapp\) и готов к подключению API VPS.
 */

const FMT = Object.freeze({
  BOLD: 1,
  ITALIC: 2,
  UNDERLINE: 4,
  STRIKE: 8,
  CODE: 16,
  SUP: 32,
  SUB: 64,
});

const THEMES = [
  { id: "jurq", label: "Светлая", bg: "#ffffff" },
  { id: "paper", label: "Бумага", bg: "#f6f1e7" },
  { id: "fireurq", label: "FireURQ", bg: "#000000" },
  { id: "urq_dos", label: "URQ_DOS", bg: "#22252a" },
];
const PREFS_KEY = "playqst_web_prefs_v1";
const SAVE_PREFIX = "playqst_web_save_v1:";

const tg = window.Telegram?.WebApp || null;
const tgInitData = tg?.initData || "";
let apiMode = false;
let curQuestSha = "";
let curTurn = 0;
let saveQueue = Promise.resolve();

const params = new URLSearchParams(location.search);
const BENCH = params.get("bench") === "1";

const elStage = document.getElementById("stage");
const elLog = document.getElementById("log");
const elLibrary = document.getElementById("library");
const elFab = document.getElementById("fab");
const elFabMenu = document.getElementById("fab-menu");
const elFitBtn = document.getElementById("fit-btn");
const elEndBtn = document.getElementById("end-btn");
const elInvBtn = document.getElementById("inv-btn");
const elInvCnt = document.getElementById("inv-cnt");
const elMiTheme = document.getElementById("mi-theme");
const elBackdrop = document.getElementById("backdrop");
const elSheet = document.getElementById("sheet");
const elSheetTitle = document.getElementById("sheet-title");
const elSheetBody = document.getElementById("sheet-body");
const elSheetClose = document.getElementById("sheet-close");
const elBench = document.getElementById("bench");

const perf = { wasmMs: 0, fetchMs: 0, loadMs: 0, stepMs: 0, renderMs: 0, turns: 0 };
window.__playqstPerf = perf;

const MARKS_KEY = "playqst_marks_v1";

function loadMarks() {
  try {
    const raw = JSON.parse(localStorage.getItem(MARKS_KEY) || "{}");
    return raw && typeof raw === "object" ? raw : {};
  } catch {
    return {};
  }
}

let userMarks = loadMarks();
let libQuery = "";
let overflowFitted = false;
let overflowFitRaf = 0;

function saveMarks() {
  try {
    localStorage.setItem(MARKS_KEY, JSON.stringify(userMarks));
  } catch {
    /* ignore quota */
  }
}

function getGameDoneState(g) {
  const m = userMarks[g.id];
  if (m && typeof m.done === "boolean") return m.done ? "user" : "none";
  return g.completed ? "auto" : "none";
}

function isGameFav(g) {
  return Boolean(userMarks[g.id]?.fav);
}

function toggleGameDone(g) {
  const cur = getGameDoneState(g);
  const next = cur === "user" ? false : true;
  userMarks[g.id] = { ...(userMarks[g.id] || {}), done: next };
  saveMarks();
}

function toggleGameFav(g) {
  const next = !isGameFav(g);
  userMarks[g.id] = { ...(userMarks[g.id] || {}), fav: next };
  saveMarks();
}

function isOverflowLoc(game, screen) {
  const ov = game?.overflow;
  if (!ov) return false;
  if (ov === true) return true;
  if (!Array.isArray(ov) || !ov.length) return false;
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
  return ov.some((x) => locs.has(String(x || "").trim().toLowerCase()));
}

function applyOverflowScale(wrap, fitted) {
  const inner = wrap?.firstElementChild;
  if (!wrap || !inner) return false;
  inner.style.transform = "";
  inner.style.width = "";
  wrap.style.height = "";
  wrap.classList.remove("is-fitted");
  const avail = wrap.clientWidth;
  const need = inner.scrollWidth;
  const overflows = avail > 0 && need > avail + 2;
  if (overflows && fitted) {
    const scale = Math.max(0.25, Math.min(1, avail / need));
    inner.style.width = `${need}px`;
    inner.style.transform = `scale(${scale})`;
    wrap.style.height = `${Math.ceil(inner.scrollHeight * scale)}px`;
    wrap.classList.add("is-fitted");
  }
  return overflows;
}

let endingAwake = false;
let endingNudgeDismissed = false;
let endingNudgeTimer = null;
let endingNudgeClearTimer = null;
let endingCheckTimer = null;

function stopEndingNudge() {
  if (endingNudgeTimer) {
    clearInterval(endingNudgeTimer);
    endingNudgeTimer = null;
  }
  if (endingNudgeClearTimer) {
    clearTimeout(endingNudgeClearTimer);
    endingNudgeClearTimer = null;
  }
  if (endingCheckTimer) {
    clearTimeout(endingCheckTimer);
    endingCheckTimer = null;
  }
  elEndBtn?.classList.remove("is-nudging");
}

function isStageAtBottom() {
  if (!elStage) return true;
  return (elStage.scrollHeight - elStage.scrollTop - elStage.clientHeight) <= 48;
}

function triggerEndingNudgeOnce() {
  if (!elEndBtn || !curEnding || libraryOpen || sheetKind || endingNudgeDismissed || !isStageAtBottom()) {
    return;
  }
  elEndBtn.classList.remove("is-nudging");
  void elEndBtn.offsetWidth;
  elEndBtn.classList.add("is-nudging");
  if (endingNudgeClearTimer) clearTimeout(endingNudgeClearTimer);
  endingNudgeClearTimer = setTimeout(() => {
    endingNudgeClearTimer = null;
    elEndBtn?.classList.remove("is-nudging");
  }, 600);
}

function startEndingNudgeLoop() {
  if (endingNudgeTimer || endingNudgeDismissed) return;
  endingNudgeTimer = setInterval(() => {
    if (!curEnding || libraryOpen || endingNudgeDismissed || !endingAwake) {
      stopEndingNudge();
      return;
    }
    if (!sheetKind && isStageAtBottom()) {
      triggerEndingNudgeOnce();
    }
  }, 5000);
}

function syncGamePillUI() {
  if (!elEndBtn) return;
  const visible = !libraryOpen && Boolean(sess) && Boolean(curGame);
  elEndBtn.classList.toggle("is-shown", visible);
  elEndBtn.setAttribute("aria-hidden", visible ? "false" : "true");
  elEndBtn.tabIndex = visible ? 0 : -1;

  if (!visible) {
    endingAwake = false;
    elEndBtn.classList.remove("is-ending-awake", "is-nudging");
    stopEndingNudge();
    return;
  }

  const shouldAwake = Boolean(curEnding) && isStageAtBottom();
  if (shouldAwake) {
    if (!endingAwake) {
      endingAwake = true;
      elEndBtn.classList.add("is-ending-awake");
    }
    elEndBtn.title = "Конец игры — действия и отзыв";
    elEndBtn.setAttribute("aria-label", "Конец игры — открыть действия и отзыв");
    if (!endingNudgeDismissed && !sheetKind) {
      startEndingNudgeLoop();
    }
  } else {
    if (endingAwake) {
      endingAwake = false;
      elEndBtn.classList.remove("is-ending-awake");
    }
    stopEndingNudge();
    elEndBtn.title = "Статус игры и отзыв";
    elEndBtn.setAttribute("aria-label", elEndBtn.title);
  }
}

function syncOverflowFitUI() {
  if (!elFitBtn) return;
  if (libraryOpen || !curTurnEl) {
    elFitBtn.classList.add("hidden");
    return;
  }
  const wrap = curTurnEl.querySelector(":scope > .u-overflow-wrap");
  if (!wrap) {
    elFitBtn.classList.add("hidden");
    elFitBtn.classList.remove("is-active");
    elFitBtn.setAttribute("aria-pressed", "false");
    elFitBtn.title = "Вписать в экран";
    return;
  }
  const overflows = applyOverflowScale(wrap, overflowFitted);
  elFitBtn.classList.toggle("hidden", !overflows);
  const active = overflows && overflowFitted;
  elFitBtn.classList.toggle("is-active", active);
  elFitBtn.setAttribute("aria-pressed", active ? "true" : "false");
  elFitBtn.title = active ? "Масштаб 1:1" : "Вписать в экран";
}

function scheduleOverflowFitCheck() {
  if (overflowFitRaf) cancelAnimationFrame(overflowFitRaf);
  overflowFitRaf = requestAnimationFrame(() => {
    overflowFitRaf = 0;
    syncOverflowFitUI();
    syncGamePillUI();
  });
}

let core = null;
let catalog = null;
let curGame = null;
let curBytes = null;
let curEnding = null;

elFitBtn?.addEventListener("click", () => {
  overflowFitted = !overflowFitted;
  syncOverflowFitUI();
});

let pendingQuoteText = "";

function readLogSelection() {
  try {
    const sel = window.getSelection?.();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) return "";
    const inLog =
      (sel.anchorNode && elLog.contains(sel.anchorNode)) ||
      (sel.focusNode && elLog.contains(sel.focusNode));
    if (!inLog) return "";
    const raw = String(sel.toString() || "")
      .replace(/\r\n?/g, "\n")
      .replace(/[ \t]+\n/g, "\n")
      .trim();
    return raw.slice(0, 600);
  } catch {
    return "";
  }
}

elEndBtn?.addEventListener("pointerdown", () => {
  pendingQuoteText = readLogSelection();
});

elEndBtn?.addEventListener("click", () => {
  if (!curGame || !sess || libraryOpen) return;
  const quote = pendingQuoteText || readLogSelection();
  pendingQuoteText = "";
  if (quote) {
    try { window.getSelection?.()?.removeAllRanges?.(); } catch { /* ignore */ }
  }
  if (curEnding) {
    endingNudgeDismissed = true;
    stopEndingNudge();
  }
  closeFabMenu();
  openEndingMenu(curEnding, { quote });
});

elStage?.addEventListener("scroll", () => {
  if (curEnding && !libraryOpen) {
    syncGamePillUI();
  }
}, { passive: true });

window.addEventListener("resize", () => scheduleOverflowFitCheck());
let sess = null;
let curScreen = null;
let curInv = { items: [], global_actions: [] };
let activeTimer = null;
let activeBlobUrls = [];
let userPickedTheme = false;
let curTurnEl = null;
let curLineEl = null;
let sheetKind = "";
let libraryOpen = false;
let libTab = "recent";
let libCat = "all";
let pendingRemoteSave = null;
let saveDebounceTimer = null;
const SAVE_DEBOUNCE_MS = 1800;

const prefs = loadPrefs();
applyPrefs();

/* ===================== Настройки и хранилище ===================== */

function loadPrefs() {
  try {
    const raw = JSON.parse(localStorage.getItem(PREFS_KEY) || "{}");
    return {
      theme: THEMES.some((t) => t.id === raw.theme) ? raw.theme : "urq_dos",
      fontScale: typeof raw.fontScale === "number" ? clamp(raw.fontScale, 0.75, 1.6) : 1,
    };
  } catch {
    return { theme: "urq_dos", fontScale: 1 };
  }
}

function savePrefs() {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {
    /* ignore */
  }
}

function applyPrefs(themeOverride = "") {
  const th = themeOverride && THEMES.some((t) => t.id === themeOverride) ? themeOverride : prefs.theme;
  document.documentElement.dataset.theme = th;
  document.documentElement.style.setProperty("--font-scale", String(prefs.fontScale));
  const info = THEMES.find((t) => t.id === th) || THEMES[0];
  elMiTheme.textContent = info.label;
  if (tg && tgInitData && info.bg) {
    try {
      tg.setHeaderColor?.(info.bg);
      tg.setBackgroundColor?.(info.bg);
      tg.setBottomBarColor?.(info.bg);
    } catch {
      /* ignore old Telegram WebView */
    }
  }
}

function apiHeaders(extra = {}) {
  return tgInitData ? { "x-telegram-init-data": tgInitData, ...extra } : { ...extra };
}

function flushRemoteSave({ keepalive = false } = {}) {
  if (saveDebounceTimer) {
    clearTimeout(saveDebounceTimer);
    saveDebounceTimer = null;
  }
  if (!pendingRemoteSave) return;
  const item = pendingRemoteSave;
  pendingRemoteSave = null;
  const url = `./api/save/${encodeURIComponent(item.gameId)}`;
  const bodyStr = JSON.stringify(item.payload);
  const reqInit = {
    method: "PUT",
    headers: apiHeaders({ "content-type": "application/json" }),
    body: bodyStr,
  };
  if (keepalive && bodyStr.length < 60000) {
    reqInit.keepalive = true;
  }
  saveQueue = saveQueue
    .then(() => fetch(url, reqInit))
    .catch(() => {
      /* ignore network hiccups */
    });
}

function scheduleRemoteSave(game, session, screen, ending, { resetSlots = false, immediate = false } = {}) {
  if (!apiMode || !tgInitData || !game || !session) return;
  const st = session.saveState("");
  if (!st || !st.length) return;
  const gss = session.saveGss();
  const dirty = session.getDirtySlots();
  const mergedSlots =
    pendingRemoteSave && pendingRemoteSave.gameId === game.id && !resetSlots
      ? { ...(pendingRemoteSave.payload.slots || {}) }
      : {};
  let hasDirtySlots = false;
  for (const ds of dirty) {
    if (ds?.data?.length) {
      mergedSlots[String(ds.slot)] = bytesToB64(ds.data);
      hasDirtySlots = true;
    }
  }
  session.clearDirtySlots();

  if (pendingRemoteSave && pendingRemoteSave.gameId !== game.id) {
    flushRemoteSave();
  }
  const keepReset = Boolean(
    resetSlots || (pendingRemoteSave && pendingRemoteSave.gameId === game.id && pendingRemoteSave.payload.resetSlots)
  );
  pendingRemoteSave = {
    gameId: game.id,
    payload: {
      state_b64: bytesToB64(st),
      gss_b64: gss && gss.length ? bytesToB64(gss) : "",
      screen_json: JSON.stringify(screen || null),
      turn: curTurn,
      completed: Boolean(ending),
      finished: Boolean(ending),
      quest_sha256: curQuestSha,
      resetSlots: keepReset,
      slots: mergedSlots,
    },
  };

  if (immediate || ending || resetSlots || hasDirtySlots) {
    flushRemoteSave();
    return;
  }
  if (saveDebounceTimer) clearTimeout(saveDebounceTimer);
  saveDebounceTimer = setTimeout(() => {
    saveDebounceTimer = null;
    flushRemoteSave();
  }, SAVE_DEBOUNCE_MS);
}

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function bytesToB64(bytes) {
  if (!bytes || !bytes.length) return "";
  let s = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    s += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(s);
}

function b64ToBytes(b64) {
  if (!b64) return null;
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; ++i) out[i] = bin.charCodeAt(i);
  return out;
}

function persistLocalSave(gameId, session) {
  if (!gameId || !session) return;
  try {
    const st = session.saveState("");
    const gss = session.saveGss();
    localStorage.setItem(
      SAVE_PREFIX + gameId,
      JSON.stringify({
        ts: Date.now(),
        state: bytesToB64(st),
        gss: bytesToB64(gss),
      })
    );
  } catch {
    /* ignore quota errors */
  }
}

function readLocalSave(gameId) {
  try {
    const raw = JSON.parse(localStorage.getItem(SAVE_PREFIX + gameId) || "null");
    if (!raw || !raw.state) return null;
    return {
      state: b64ToBytes(raw.state),
      gss: b64ToBytes(raw.gss),
    };
  } catch {
    return null;
  }
}

function clearLocalSave(gameId) {
  try {
    localStorage.removeItem(SAVE_PREFIX + gameId);
  } catch {
    /* ignore */
  }
}

/* ===================== Бенчмарк HUD ===================== */

function updateBench() {
  if (!BENCH) return;
  elBench.classList.remove("hidden");
  elBench.textContent =
    `wasm ${perf.wasmMs.toFixed(1)}ms | load ${perf.loadMs.toFixed(1)}ms | ` +
    `vm ${perf.stepMs.toFixed(2)}ms | dom ${perf.renderMs.toFixed(2)}ms | #${perf.turns}`;
}

/* ===================== Концовки и циклы (схема catalog.json) ===================== */

function detectEnding(game, screen) {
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
        return { source: "hook", hook: typeof hit === "object" ? hit : { ending: true } };
      }
    }
  }
  if (screen.state === "quit") return { source: "quit", hook: null };
  if (screen.state === "end") {
    const btns = (screen.buttons || []).filter((b) => !b.is_phantom);
    const lnks = (screen.links || []).filter((l) => !l.is_phantom);
    if (!btns.length && !lnks.length && !screen.has_inventory_actions) {
      return { source: "deadend", hook: null };
    }
  }
  return null;
}

function resolveNextGame(game, ending) {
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
  if (!nextId) return null;
  return (catalog.games || []).find((g) => !g.disabled && g.id === nextId) || null;
}

/* ===================== Рендер сегментов и экрана ===================== */

function clearTimers() {
  if (activeTimer) {
    clearTimeout(activeTimer);
    activeTimer = null;
  }
}

function revokeBlobs() {
  for (const u of activeBlobUrls) URL.revokeObjectURL(u);
  activeBlobUrls = [];
}

function buildStyledSpan(text, fmt, url) {
  let node = document.createTextNode(text);
  if (fmt & FMT.CODE) {
    const el = document.createElement("code");
    el.className = "u-code";
    el.appendChild(node);
    node = el;
  }
  if (fmt & FMT.SUB) {
    const el = document.createElement("sub");
    el.appendChild(node);
    node = el;
  } else if (fmt & FMT.SUP) {
    const el = document.createElement("sup");
    el.appendChild(node);
    node = el;
  }
  if (fmt & FMT.UNDERLINE) {
    const el = document.createElement("u");
    el.appendChild(node);
    node = el;
  }
  if (fmt & FMT.STRIKE) {
    const el = document.createElement("s");
    el.appendChild(node);
    node = el;
  }
  if (fmt & FMT.ITALIC) {
    const el = document.createElement("em");
    el.appendChild(node);
    node = el;
  }
  if (fmt & FMT.BOLD) {
    const el = document.createElement("strong");
    el.appendChild(node);
    node = el;
  }
  if (url && /^https?:\/\//i.test(url)) {
    const a = document.createElement("a");
    a.className = "u-ext";
    a.href = url;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    a.appendChild(node);
    node = a;
  }
  return node;
}

function renderSegmentsInto(container, screen, { allowFallback = true } = {}) {
  const hasSegs = Array.isArray(screen?.segments) && screen.segments.length > 0;
  let segs = null;
  if (hasSegs) {
    segs = screen.segments;
  } else if (allowFallback) {
    const txt = String(screen?.text || screen?.location_text || "");
    if (txt) segs = [{ text: txt, is_link: false, link_index: -1, fmt: 0 }];
  }
  if (!segs || !segs.length) return;

  let curLinkEl = null;
  let curLinkIdx = -1;

  const ensureLine = (align) => {
    if (!curLineEl || curLineEl.parentNode !== container) {
      curLineEl = document.createElement("div");
      curLineEl.className = "u-line";
      container.appendChild(curLineEl);
    }
    if (align && !curLineEl.dataset.align) curLineEl.dataset.align = align;
    return curLineEl;
  };

  const emitNewline = () => {
    curLinkEl = null;
    curLinkIdx = -1;
    if (!curLineEl || curLineEl.parentNode !== container) {
      const blank = document.createElement("div");
      blank.className = "u-line";
      blank.appendChild(document.createElement("br"));
      container.appendChild(blank);
    } else {
      curLineEl = null;
    }
  };

  for (const sg of segs) {
    const raw = String(sg.text || "");
    const parts = raw.split("\n");
    const isLink = Boolean(sg.is_link && sg.action_id);
    const lidx = typeof sg.link_index === "number" ? sg.link_index : -1;

    for (let p = 0; p < parts.length; ++p) {
      if (p > 0) emitNewline();
      const chunk = parts[p];
      if (!chunk) {
        if (sg.align && curLineEl && !curLineEl.dataset.align) curLineEl.dataset.align = sg.align;
        continue;
      }

      const lineEl = ensureLine(sg.align);
      const styled = buildStyledSpan(chunk, Number(sg.fmt) || 0, isLink ? "" : sg.url);
      if (isLink) {
        if (!curLinkEl || curLinkIdx !== lidx || curLinkEl.parentNode !== lineEl) {
          const linkBtn = document.createElement("a");
          linkBtn.href = "#";
          linkBtn.className = "u-link";
          linkBtn.dataset.aid = sg.action_id;
          linkBtn.dataset.lidx = String(lidx);
          const actionId = sg.action_id;
          const isMenuLink = Boolean(sg.is_menu);
          linkBtn.addEventListener("click", (ev) => {
            ev.preventDefault();
            const label = linkBtn.textContent.trim();
            doStep(() => sess.action(actionId, label), {
              echoText: isMenuLink ? "" : label,
              isUserMove: !isMenuLink,
              isMenuOp: isMenuLink,
            });
          });
          curLinkEl = linkBtn;
          lineEl.appendChild(curLinkEl);
          curLinkIdx = lidx;
        }
        curLinkEl.appendChild(styled);
      } else {
        curLinkEl = null;
        curLinkIdx = -1;
        lineEl.appendChild(styled);
      }
    }
  }
}

function removeActiveControls() {
  for (const old of elLog.querySelectorAll(".u-choices, .u-input-row, .u-pause, .u-anykey")) {
    old.remove();
  }
}

function freezeOldInteractive() {
  removeActiveControls();
  for (const lnk of elLog.querySelectorAll(".u-link")) {
    const span = document.createElement("span");
    span.className = "u-link-old";
    span.innerHTML = lnk.innerHTML;
    lnk.replaceWith(span);
  }
}

function renderImagesInto(container, screen) {
  const imgs = Array.isArray(screen?.images) ? screen.images : [];
  if (!imgs.length || !curBytes) return;
  for (const rel of imgs) {
    try {
      const data = sess.extractQszAsset(curBytes, rel);
      if (!data || !data.length) continue;
      const url = URL.createObjectURL(new Blob([data]));
      activeBlobUrls.push(url);
      const img = document.createElement("img");
      img.className = "u-img";
      img.src = url;
      img.alt = "";
      container.appendChild(img);
    } catch {
      /* ignore missing image */
    }
  }
}

function syncInventoryUI() {
  if (libraryOpen || !sess) {
    curEnding = null;
    elFitBtn?.classList.add("hidden");
    syncGamePillUI();
    elInvBtn.classList.add("hidden");
    elInvCnt.textContent = "";
    return;
  }
  curInv = sess.inventory() || { items: [], global_actions: [] };
  const items = curInv.items || [];
  const globals = curInv.global_actions || [];
  const count = items.length;
  const hasAny = count > 0 || globals.length > 0;
  const prevEnd = Boolean(curEnding);
  curEnding = detectEnding(curGame, curScreen);
  const isEnd = Boolean(curEnding);
  if (isEnd && !prevEnd) {
    endingAwake = false;
    endingNudgeDismissed = false;
    if (endingCheckTimer) clearTimeout(endingCheckTimer);
    endingCheckTimer = setTimeout(() => {
      endingCheckTimer = null;
      syncGamePillUI();
    }, 320);
  } else if (!isEnd && prevEnd) {
    endingAwake = false;
    endingNudgeDismissed = false;
    stopEndingNudge();
  }
  const canInv = curScreen?.state === "end" || (curScreen?.state === "pause" && curScreen?.inventory_enabled !== false);
  const showInv = hasAny && canInv && !isEnd;
  elInvBtn.classList.toggle("hidden", !showInv);
  elInvCnt.textContent = count > 0 ? String(count) : "";
  scheduleOverflowFitCheck();
}

function openEndingMenu(ending, { quote = "" } = {}) {
  if (!curGame) return;
  const cleanQuote = String(quote || "").trim();
  const frag = document.createDocumentFragment();

  if (ending?.hook?.message) {
    const p = document.createElement("p");
    p.className = "u-end-msg";
    p.textContent = ending.hook.message;
    frag.appendChild(p);
  }

  const nextGame = ending ? resolveNextGame(curGame, ending) : null;
  if (nextGame && (apiMode || nextGame.file)) {
    const bNext = document.createElement("button");
    bNext.className = "sys-btn sys-btn-primary";
    bNext.type = "button";
    bNext.textContent = `Далее: ${nextGame.title} →`;
    bNext.addEventListener("click", () => {
      closeSheet();
      startGame(nextGame);
    });
    frag.appendChild(bNext);
  }

  const navRow = document.createElement("div");
  navRow.className = "sheet-row-2";

  const bRest = document.createElement("button");
  bRest.className = "sys-btn";
  bRest.type = "button";
  bRest.textContent = "Заново";
  bRest.addEventListener("click", () => {
    closeSheet();
    if (curGame) startGame(curGame, { fresh: true });
  });

  const bLib = document.createElement("button");
  bLib.className = "sys-btn";
  bLib.type = "button";
  bLib.textContent = "Игры";
  bLib.addEventListener("click", () => {
    closeSheet();
    showLibrary();
  });

  navRow.append(bRest, bLib);
  frag.appendChild(navRow);

  if (!curGame.isUserUpload) {
    const doneBtn = document.createElement("button");
    doneBtn.type = "button";
    doneBtn.className = "done-toggle";

    const left = document.createElement("span");
    left.className = "done-toggle-left";
    const badge = document.createElement("span");
    badge.className = "done-badge";
    badge.setAttribute("aria-hidden", "true");
    badge.textContent = "✓";
    const lbl = document.createElement("span");
    left.append(badge, lbl);

    const hint = document.createElement("span");
    hint.className = "done-toggle-hint";
    doneBtn.append(left, hint);

    const syncDoneRow = () => {
      const st = getGameDoneState(curGame);
      doneBtn.classList.toggle("is-done", st === "user");
      doneBtn.classList.toggle("is-auto", st === "auto");
      doneBtn.setAttribute("aria-pressed", st === "user" ? "true" : "false");
      lbl.textContent = st === "user" ? "Игра пройдена" : "Отметить пройденной";
      hint.textContent = st === "user" ? "снять" : (st === "auto" ? "авто" : "");
    };
    syncDoneRow();
    doneBtn.addEventListener("click", () => {
      toggleGameDone(curGame);
      syncDoneRow();
    });
    frag.appendChild(doneBtn);
  }

  const fbBox = document.createElement("div");
  fbBox.className = "fb-box";

  const fbToggle = document.createElement("button");
  fbToggle.type = "button";
  fbToggle.className = "fb-toggle";
  fbToggle.setAttribute("aria-expanded", "false");
  const fbTglLbl = document.createElement("span");
  fbTglLbl.textContent = "Отзыв автору / опечатка или баг";
  const fbChev = document.createElement("span");
  fbChev.className = "fb-chev";
  fbChev.textContent = "▾";
  fbToggle.append(fbTglLbl, fbChev);

  const fbDrawer = document.createElement("div");
  fbDrawer.className = "fb-drawer";
  const fbInner = document.createElement("form");
  fbInner.className = "fb-drawer-inner";

  const kindDefs = [
    { id: "comment", label: "Отзыв", ph: "Поделитесь впечатлениями — автор увидит заметку…" },
    { id: "typo", label: "Опечатка", ph: "Укажите фразу с опечаткой или неточностью…" },
    { id: "bug", label: "Баг", ph: "Опишите, что пошло не так — локация приложится автоматически…" },
  ];
  let curKind = cleanQuote ? "typo" : (ending ? "comment" : "bug");

  const kindsRow = document.createElement("div");
  kindsRow.className = "fb-kinds";
  const kindBtns = [];

  const ta = document.createElement("textarea");
  ta.className = "fb-input";
  ta.rows = 3;
  ta.maxLength = 2000;

  const syncKinds = () => {
    for (const kb of kindBtns) {
      kb.el.classList.toggle("is-active", kb.def.id === curKind);
    }
    const activeDef = kindDefs.find((d) => d.id === curKind) || kindDefs[0];
    ta.placeholder = activeDef.ph;
  };

  for (const kd of kindDefs) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "fb-kind";
    b.textContent = kd.label;
    b.addEventListener("click", () => {
      curKind = kd.id;
      syncKinds();
      ta.focus();
    });
    kindsRow.appendChild(b);
    kindBtns.push({ def: kd, el: b });
  }
  syncKinds();

  const fbFoot = document.createElement("div");
  fbFoot.className = "fb-foot";
  const locName = curScreen?.current_loc || "";
  const fbMeta = document.createElement("span");
  fbMeta.className = "fb-meta";
  fbMeta.textContent = [locName ? `:${locName}` : "", curTurn ? `ход ${curTurn}` : ""].filter(Boolean).join(" · ");

  const sendBtn = document.createElement("button");
  sendBtn.type = "submit";
  sendBtn.className = "fb-send";
  sendBtn.textContent = "Отправить";
  sendBtn.disabled = true;

  fbFoot.append(fbMeta, sendBtn);

  const fbStatus = document.createElement("div");
  fbStatus.className = "fb-status";

  ta.addEventListener("input", () => {
    sendBtn.disabled = !ta.value.trim();
    if (fbStatus.classList.contains("is-err")) {
      fbStatus.textContent = "";
      fbStatus.className = "fb-status";
    }
  });
  ta.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape") return;
    ev.stopPropagation();
    if ((ev.ctrlKey || ev.metaKey) && ev.key === "Enter" && !sendBtn.disabled) {
      ev.preventDefault();
      fbInner.requestSubmit();
    }
  });

  fbInner.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const txt = ta.value.trim();
    if (!txt) return;
    if (!apiMode || !tgInitData) {
      fbStatus.textContent = "Отправка отзывов работает при запуске внутри Telegram.";
      fbStatus.className = "fb-status is-err";
      return;
    }
    sendBtn.disabled = true;
    fbStatus.textContent = "Отправляю…";
    fbStatus.className = "fb-status";
    try {
      const res = await fetch("./api/feedback", {
        method: "POST",
        headers: apiHeaders({ "content-type": "application/json" }),
        body: JSON.stringify({
          questId: curGame.id,
          kind: curKind,
          text: txt,
          loc: locName,
          turn: curTurn,
          visitedLocs: Array.isArray(curScreen?.visited_locs) ? curScreen.visited_locs : [],
          quest_sha256: curQuestSha,
          screen_json: JSON.stringify(curScreen || null),
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.ok) {
        throw new Error(data?.error || `HTTP ${res.status}`);
      }
      ta.value = "";
      sendBtn.disabled = true;
      fbStatus.textContent = curKind === "bug"
        ? "✓ Багрепорт отправлен, спасибо!"
        : "✓ Заметка записана, спасибо!";
      fbStatus.className = "fb-status is-ok";
    } catch (err) {
      sendBtn.disabled = !ta.value.trim();
      fbStatus.textContent = `Не удалось отправить: ${err?.message || "ошибка сети"}`;
      fbStatus.className = "fb-status is-err";
    }
  });

  fbInner.append(kindsRow, ta, fbFoot, fbStatus);
  fbDrawer.appendChild(fbInner);

  fbToggle.addEventListener("click", () => {
    const open = fbBox.classList.toggle("is-open");
    fbToggle.setAttribute("aria-expanded", open ? "true" : "false");
    if (open) {
      setTimeout(() => ta.focus(), 140);
    }
  });

  if (cleanQuote) {
    ta.value = `«${cleanQuote}»\n`;
    sendBtn.disabled = false;
    fbBox.classList.add("is-open");
    fbToggle.setAttribute("aria-expanded", "true");
  }

  fbBox.append(fbToggle, fbDrawer);
  frag.appendChild(fbBox);

  const sheetTitle = ending
    ? `Конец игры · ${curGame.title}`
    : (curGame.title || "Игра");
  openSheet(sheetTitle, frag, null, "endmenu");

  if (cleanQuote) {
    requestAnimationFrame(() => {
      ta.focus();
      try {
        const endPos = ta.value.length;
        ta.setSelectionRange(endPos, endPos);
      } catch {
        /* ignore */
      }
    });
  }
}

function renderScreen(screen, { echoText = "", isInitial = false, isPauseTick = false, isMenuOp = false } = {}) {
  const t0 = performance.now();
  clearTimers();
  curScreen = screen;

  const cleared = Boolean(screen?.cleared);
  const sameFlow = !isInitial && !cleared && (isPauseTick || isMenuOp) && Boolean(curTurnEl && curTurnEl.parentNode === elLog);

  if (cleared || isInitial) {
    elLog.innerHTML = "";
    revokeBlobs();
    curTurnEl = null;
    curLineEl = null;
  } else if (sameFlow) {
    removeActiveControls();
  } else {
    freezeOldInteractive();
    if (echoText) {
      const prevTurn = elLog.lastElementChild;
      const echo = document.createElement("div");
      echo.className = "u-echo";
      echo.textContent = `▸ ${echoText}`;
      if (prevTurn) prevTurn.appendChild(echo);
      else elLog.appendChild(echo);
    }
    curTurnEl = null;
    curLineEl = null;
  }

  if (!sameFlow) {
    overflowFitted = false;
    endingAwake = false;
    endingNudgeDismissed = false;
    stopEndingNudge();
  }

  if (!curTurnEl) {
    curTurnEl = document.createElement("div");
    curTurnEl.className = "u-turn";
    elLog.appendChild(curTurnEl);
  }

  const turnEl = curTurnEl;
  const hasNewText = Boolean(screen?.text);
  const shouldEmitSegments = !sameFlow || hasNewText;
  const overflowActive = isOverflowLoc(curGame, screen);
  let textTarget = turnEl;
  if (overflowActive) {
    let wrap = turnEl.querySelector(":scope > .u-overflow-wrap");
    if (!wrap) {
      wrap = document.createElement("div");
      wrap.className = "u-overflow-wrap";
      const inner = document.createElement("div");
      inner.className = "u-overflow-inner";
      wrap.appendChild(inner);
      turnEl.appendChild(wrap);
    }
    textTarget = wrap.firstElementChild;
  }

  if (!isMenuOp) {
    renderImagesInto(turnEl, screen);
  }
  if (shouldEmitSegments) {
    renderSegmentsInto(textTarget, screen, { allowFallback: !sameFlow });
  }

  for (const err of screen?.errors || []) {
    const e = document.createElement("div");
    e.className = "u-error";
    e.textContent = err;
    turnEl.appendChild(e);
    curLineEl = null;
  }

  const st = screen?.state || "end";
  const btns = (screen.buttons || []).filter((b) => !b.is_phantom);
  const lnks = (screen.links || []).filter((l) => !l.is_phantom);

  if (st === "menu") {
    openChoiceMenu(screen);
  } else if (st === "input") {
    const row = document.createElement("form");
    row.className = "u-input-row";
    const inp = document.createElement("input");
    inp.className = "u-input";
    inp.type = "text";
    inp.autocomplete = "off";
    const defText = screen.input_default || "";
    inp.value = defText;
    inp.placeholder = screen.input_hint || "Введите ответ...";
    let needsInitialSelect = Boolean(defText);
    const selectDefaultText = () => {
      if (!needsInitialSelect || inp.value !== defText) return;
      try {
        inp.select();
        inp.setSelectionRange(0, inp.value.length);
      } catch {
        /* ignore */
      }
    };
    inp.addEventListener("focus", () => {
      if (needsInitialSelect) requestAnimationFrame(selectDefaultText);
    });
    inp.addEventListener("mouseup", (ev) => {
      if (needsInitialSelect) {
        ev.preventDefault();
        needsInitialSelect = false;
      }
    });
    inp.addEventListener("input", () => { needsInitialSelect = false; });
    inp.addEventListener("keydown", () => { needsInitialSelect = false; });
    const btn = document.createElement("button");
    btn.className = "u-btn";
    btn.type = "submit";
    btn.textContent = "OK";
    row.append(inp, btn);
    row.addEventListener("submit", (ev) => {
      ev.preventDefault();
      const val = inp.value;
      doStep(() => sess.input(val, true), {
        echoText: val || screen.input_default || "",
        isUserMove: true,
      });
    });
    turnEl.appendChild(row);
    curLineEl = null;
    if (!libraryOpen && !sheetKind) {
      requestAnimationFrame(() => {
        inp.focus();
        selectDefaultText();
      });
    }
  } else if (st === "anykey") {
    const wrap = document.createElement("div");
    wrap.className = "u-anykey";
    const btn = document.createElement("button");
    btn.className = "u-btn";
    btn.type = "button";
    btn.textContent = "Продолжить…";
    btn.addEventListener("click", () => doStep(() => sess.anykey(13), { isPauseTick: false, isUserMove: false }));
    wrap.appendChild(btn);
    turnEl.appendChild(wrap);
    curLineEl = null;
    if (screen.anykey_timeout_ms > 0) {
      activeTimer = setTimeout(
        () => doStep(() => sess.anykey(0), { isPauseTick: true, isUserMove: false }),
        screen.anykey_timeout_ms
      );
    }
  } else if (st === "pause" || st === "end" || st === "quit") {
    if (btns.length > 0 && st !== "quit") {
      const box = document.createElement("div");
      box.className = "u-choices";
      const setFocusedBtn = (target) => {
        for (const x of box.querySelectorAll(".u-btn.is-focused")) {
          if (x !== target) x.classList.remove("is-focused");
        }
        if (target) target.classList.add("is-focused");
      };
      btns.forEach((b, idx) => {
        const el = document.createElement("button");
        el.className = idx === 0 ? "u-btn is-focused" : "u-btn";
        el.type = "button";
        el.dataset.idx = String(idx);
        el.textContent = b.text;
        const isMenuBtn = Boolean(b.is_menu);
        el.addEventListener("pointerenter", () => setFocusedBtn(el));
        el.addEventListener("focus", () => setFocusedBtn(el));
        el.addEventListener("click", () =>
          doStep(() => sess.action(b.action_id, b.text), {
            echoText: isMenuBtn ? "" : b.text,
            isUserMove: !isMenuBtn,
            isMenuOp: isMenuBtn,
          })
        );
        box.appendChild(el);
      });
      turnEl.appendChild(box);
      curLineEl = null;
    }

    if (st === "pause") {
      const ms = Math.max(0, Math.min(Number(screen.pause_ms) || 0, 15000));
      if (!btns.length && !lnks.length && ms >= 1500) {
        const wrap = document.createElement("div");
        wrap.className = "u-pause";
        const btn = document.createElement("button");
        btn.className = "u-btn";
        btn.type = "button";
        btn.textContent = `Подождите (${Math.ceil(ms / 1000)} с)…`;
        btn.addEventListener("click", () => doStep(() => sess.continuePause(), { isPauseTick: true }));
        wrap.appendChild(btn);
        turnEl.appendChild(wrap);
        curLineEl = null;
      }
      activeTimer = setTimeout(() => doStep(() => sess.continuePause(), { isPauseTick: true }), ms);
    }
  }

  syncInventoryUI();

  if (!libraryOpen) {
    if (cleared || isInitial) {
      if (!isPauseTick || !sheetKind) elStage.scrollTop = 0;
    } else if (!sameFlow) {
      turnEl.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }

  perf.renderMs = performance.now() - t0;
  perf.turns++;
  updateBench();
}

function doStep(fn, optsOrEcho = "") {
  if (!sess) return;
  const opts = typeof optsOrEcho === "string" ? { echoText: optsOrEcho, isUserMove: true } : (optsOrEcho || {});
  const isPauseTick = Boolean(opts.isPauseTick);
  const isMenuOp = Boolean(opts.isMenuOp);
  const isUserMove = Boolean(opts.isUserMove);

  // Системные меню/листы не зависят от игровых пауз и cls
  if (!isPauseTick && (sheetKind === "menu" || sheetKind === "inv")) {
    closeSheet();
  }
  clearTimers();
  const t0 = performance.now();
  const res = fn();
  perf.stepMs = performance.now() - t0;
  if (!res || !res.screen) return;
  if (!res.ok) {
    console.warn("[playqst-web] step rejected:", res.screen.errors);
    if (res.screen.state === "pause") {
      const ms = Math.max(0, Math.min(Number(res.screen.pause_ms) || 0, 15000));
      activeTimer = setTimeout(() => doStep(() => sess.continuePause(), { isPauseTick: true }), ms);
    }
    return;
  }

  const ending = detectEnding(curGame, res.screen);
  const hasDirtySlots = sess.getDirtySlots().length > 0;
  const shouldSave = !isPauseTick && !isMenuOp && (isUserMove || Boolean(ending) || hasDirtySlots);
  if (shouldSave) {
    curTurn++;
    if (ending && curGame) curGame.completed = true;
    persistLocalSave(curGame?.id, sess);
    scheduleRemoteSave(curGame, sess, res.screen, ending, { immediate: Boolean(ending || hasDirtySlots) });
  }
  renderScreen(res.screen, {
    echoText: opts.echoText || "",
    isPauseTick,
    isMenuOp,
  });
}

/* ===================== Оверлеи (%-меню, инвентарь, игры) ===================== */

function syncBackButton() {
  if (!tg || !tgInitData) return;
  const needBack = Boolean(sheetKind) || (libraryOpen && Boolean(curGame && sess));
  if (needBack) tg.BackButton?.show?.();
  else tg.BackButton?.hide?.();
}

function openSheet(title, contentEl, onClose = null, kind = "sys") {
  closeFabMenu();
  sheetKind = kind;
  elSheetTitle.textContent = title;
  elSheetBody.innerHTML = "";
  elSheetBody.appendChild(contentEl);
  elSheet._onClose = onClose;
  elBackdrop.classList.remove("hidden");
  elSheet.classList.remove("hidden");
  syncBackButton();
}

function closeSheet(invokeHook = false) {
  const cb = elSheet._onClose;
  elSheet._onClose = null;
  sheetKind = "";
  elBackdrop.classList.add("hidden");
  elSheet.classList.add("hidden");
  syncBackButton();
  if (invokeHook && typeof cb === "function") cb();
}

function openChoiceMenu(screen) {
  const frag = document.createDocumentFragment();
  const items = (screen.menu_items || []).filter((m) => !m.is_phantom);
  for (const it of items) {
    const btn = document.createElement("button");
    btn.className = "u-btn";
    btn.type = "button";
    btn.textContent = it.text;
    const isSub = Boolean(it.is_menu);
    btn.addEventListener("click", () =>
      doStep(() => sess.action(it.action_id, it.text), {
        echoText: isSub ? "" : it.text,
        isUserMove: !isSub,
        isMenuOp: isSub,
      })
    );
    frag.appendChild(btn);
  }
  openSheet(
    screen.menu_title || "Выбор",
    frag,
    () => {
      if (curScreen?.state === "menu") doStep(() => sess.cancelMenu(), { isMenuOp: true });
    },
    "menu"
  );
}

function openInventory() {
  const frag = document.createDocumentFragment();
  const items = curInv.items || [];
  const globals = curInv.global_actions || [];
  if (!items.length && !globals.length) {
    const p = document.createElement("div");
    p.textContent = "Инвентарь пуст.";
    frag.appendChild(p);
  } else {
    for (const ga of globals) {
      const btn = document.createElement("button");
      btn.className = "u-btn";
      btn.type = "button";
      btn.textContent = ga.name || "Действие";
      btn.addEventListener("click", () =>
        doStep(() => sess.invUse(ga.label_idx), { echoText: ga.name || "", isUserMove: true })
      );
      frag.appendChild(btn);
    }
    for (const it of items) {
      const card = document.createElement("div");
      card.className = "inv-item";
      const name = document.createElement("div");
      name.className = "inv-name";
      const disp = it.display_name || it.name || "Предмет";
      const qty = Number(it.amount ?? 1);
      name.textContent = qty > 1 && !disp.includes(`(${qty})`) ? `${disp} ×${qty}` : disp;
      card.appendChild(name);
      if (it.actions && it.actions.length) {
        const acts = document.createElement("div");
        acts.className = "inv-acts";
        for (const a of it.actions) {
          const btn = document.createElement("button");
          btn.className = "u-btn";
          btn.type = "button";
          btn.textContent = a.name || "Использовать";
          btn.addEventListener("click", () =>
            doStep(() => sess.invUse(a.label_idx), { echoText: `${disp}: ${a.name || ""}`, isUserMove: true })
          );
          acts.appendChild(btn);
        }
        card.appendChild(acts);
      }
      frag.appendChild(card);
    }
  }
  openSheet("Инвентарь", frag, null, "inv");
}

function listRecentGames() {
  const games = (catalog?.games || []).filter((g) => !g.disabled);
  const userGames = Array.isArray(catalog?.userQuests) ? catalog.userQuests : [];
  const byId = new Map();
  for (const g of games) byId.set(g.id, g);
  for (const u of userGames) byId.set(u.id, u);

  const out = [];
  const seen = new Set();
  if (Array.isArray(catalog?.played) && catalog.played.length) {
    for (const p of catalog.played) {
      const g = byId.get(p.id);
      if (g && !seen.has(g.id)) {
        seen.add(g.id);
        out.push({ game: g, ts: Number(p.updatedAt) || 0, finished: Boolean(p.finished) });
      }
    }
  }
  try {
    for (let i = 0; i < localStorage.length; ++i) {
      const k = localStorage.key(i);
      if (!k || !k.startsWith(SAVE_PREFIX)) continue;
      const gid = k.slice(SAVE_PREFIX.length);
      if (seen.has(gid)) continue;
      const g = byId.get(gid);
      if (!g) continue;
      const raw = JSON.parse(localStorage.getItem(k) || "null");
      seen.add(gid);
      out.push({ game: g, ts: Number(raw?.ts) || 0, finished: false });
    }
  } catch {
    /* ignore */
  }
  out.sort((a, b) => b.ts - a.ts);
  return out;
}

function shortCatLabel(c) {
  return String(c?.title || c?.id || "").replace(/^Цикл:\s*/i, "");
}

function makeBookmarkSvg(filled) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", "15");
  svg.setAttribute("height", "15");
  svg.setAttribute("fill", filled ? "currentColor" : "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.9");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  const p = document.createElementNS(ns, "path");
  p.setAttribute("d", "M6 4h12v17l-6-4-6 4V4z");
  svg.appendChild(p);
  return svg;
}

function filterLibraryByQuery(q) {
  libTab = "catalog";
  libCat = "all";
  libQuery = String(q || "").trim();
  renderLibrary();
  elStage.scrollTop = 0;
}

function filterLibraryByCat(cid) {
  const same = libTab === "catalog" && libCat === cid && !libQuery.trim();
  libTab = "catalog";
  libQuery = "";
  libCat = same ? "all" : cid;
  renderLibrary();
  elStage.scrollTop = 0;
}

function makeGameRow(g, extraSub = "", catMap = null) {
  const playable = apiMode || Boolean(g.file);
  const row = document.createElement("div");
  row.className = "game-row" + (playable ? "" : " is-disabled");

  const launch = () => {
    if (!playable) return;
    hideLibrary();
    startGame(g);
  };

  const main = document.createElement("div");
  main.className = "game-row-main";
  if (playable) {
    main.addEventListener("click", (ev) => {
      if (ev.target.closest("button")) return;
      launch();
    });
  }

  const titleBtn = document.createElement("button");
  titleBtn.className = "game-title-btn";
  titleBtn.type = "button";
  titleBtn.disabled = !playable;
  titleBtn.textContent = g.title + (curGame?.id === g.id ? " •" : "");
  titleBtn.addEventListener("click", (ev) => {
    ev.stopPropagation();
    launch();
  });

  const sub = document.createElement("div");
  sub.className = "game-row-sub";
  const addSep = () => {
    if (!sub.childNodes.length) return;
    const sep = document.createElement("span");
    sep.className = "game-sub-sep";
    sep.textContent = "·";
    sub.appendChild(sep);
  };

  if (g.isUserUpload) {
    sub.textContent = g.origName || "Загруженная игра";
  } else {
    if (g.author) {
      const aBtn = document.createElement("button");
      aBtn.type = "button";
      aBtn.className = "row-chip game-author-btn";
      aBtn.textContent = g.author;
      aBtn.title = `Все игры автора: ${g.author}`;
      aBtn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        filterLibraryByQuery(g.author);
      });
      sub.appendChild(aBtn);
    }
    if (g.year) {
      addSep();
      const yBtn = document.createElement("button");
      yBtn.type = "button";
      yBtn.className = "row-chip game-year-btn";
      yBtn.textContent = String(g.year);
      yBtn.title = `Игры ${g.year} года`;
      yBtn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        filterLibraryByQuery(String(g.year));
      });
      sub.appendChild(yBtn);
    }
    if (extraSub) {
      addSep();
      const ex = document.createElement("span");
      ex.textContent = extraSub;
      sub.appendChild(ex);
    } else if (!playable) {
      addSep();
      const ex = document.createElement("span");
      ex.textContent = "через API VPS";
      sub.appendChild(ex);
    } else if (!sub.childNodes.length && g.description) {
      sub.textContent = g.description;
    }
  }
  main.append(titleBtn, sub);

  if (catMap && Array.isArray(g.categories) && g.categories.length) {
    const tags = document.createElement("div");
    tags.className = "game-row-tags";
    for (const cid of g.categories) {
      const c = catMap.get(cid);
      if (!c) continue;
      const tb = document.createElement("button");
      tb.type = "button";
      const isCur = libTab === "catalog" && libCat === cid;
      tb.className = "row-chip game-tag" + (c.cycle ? " is-cycle" : "") + (isCur ? " is-active" : "");
      tb.textContent = "#" + shortCatLabel(c);
      tb.title = `Показать: ${c.title}`;
      tb.addEventListener("click", (ev) => {
        ev.stopPropagation();
        filterLibraryByCat(cid);
      });
      tags.appendChild(tb);
    }
    if (tags.childElementCount) main.appendChild(tags);
  }

  row.appendChild(main);

  if (!g.isUserUpload) {
    const acts = document.createElement("div");
    acts.className = "game-row-acts";

    const doneState = getGameDoneState(g);
    const bDone = document.createElement("button");
    bDone.type = "button";
    bDone.className = "row-act act-done" + (doneState === "user" ? " is-done" : doneState === "auto" ? " is-auto" : "");
    bDone.textContent = "\u2713";
    bDone.title = doneState === "user"
      ? "Снять отметку «Пройдено»"
      : doneState === "auto"
        ? "Найдена концовка — нажми, чтобы отметить пройденной"
        : "Отметить пройденной";
    bDone.setAttribute("aria-label", bDone.title);
    bDone.addEventListener("click", (ev) => {
      ev.stopPropagation();
      toggleGameDone(g);
      renderLibrary();
    });

    const fav = isGameFav(g);
    const bFav = document.createElement("button");
    bFav.type = "button";
    bFav.className = "row-act act-fav" + (fav ? " is-fav" : "");
    bFav.title = fav ? "Убрать из избранного" : "В избранное";
    bFav.setAttribute("aria-label", bFav.title);
    bFav.appendChild(makeBookmarkSvg(fav));
    bFav.addEventListener("click", (ev) => {
      ev.stopPropagation();
      toggleGameFav(g);
      renderLibrary();
    });

    acts.append(bDone, bFav);
    row.appendChild(acts);
  }
  return row;
}

function buildOrganicCloudOrder(items) {
  const sorted = [...items].sort((a, b) => b.count - a.count);
  const out = [];
  for (let i = 0; i < sorted.length; ++i) {
    if (i % 2 === 0) out.push(sorted[i]);
    else out.unshift(sorted[i]);
  }
  return out;
}

function renderLibrary() {
  const prevSearch = elLibrary.querySelector(".lib-search");
  const keepSearchFocus = document.activeElement === prevSearch;
  const selPos = keepSearchFocus ? prevSearch.selectionStart : null;

  elLibrary.innerHTML = "";
  const frag = document.createDocumentFragment();
  const recent = listRecentGames();
  const userList = Array.isArray(catalog?.userQuests) ? catalog.userQuests : [];
  const games = (catalog?.games || []).filter((g) => !g.disabled);
  const cats = Array.isArray(catalog?.categories) ? catalog.categories : [];
  const catMap = new Map(cats.map((c) => [c.id, c]));
  const favGames = games.filter((g) => isGameFav(g));
  const doneGames = games.filter((g) => getGameDoneState(g) === "user");

  if (libTab === "recent" && !recent.length) libTab = "catalog";
  if (libTab === "uploads" && !userList.length) libTab = "catalog";

  if (curGame && sess) {
    const back = document.createElement("button");
    back.className = "lib-resume";
    back.type = "button";
    back.textContent = `← ${curGame.title || "Вернуться в игру"}`;
    back.addEventListener("click", () => hideLibrary());
    frag.appendChild(back);
  }

  const tabs = document.createElement("div");
  tabs.className = "lib-tabs";
  const tabDefs = [];
  if (recent.length) tabDefs.push({ id: "recent", label: `Недавние (${recent.length})` });
  tabDefs.push({ id: "catalog", label: `Каталог (${games.length})` });
  if (favGames.length || libTab === "fav") tabDefs.push({ id: "fav", label: `Избранное (${favGames.length})` });
  if (doneGames.length || libTab === "done") tabDefs.push({ id: "done", label: `Пройденное (${doneGames.length})` });
  if (userList.length) tabDefs.push({ id: "uploads", label: `Мои (${userList.length})` });

  for (const td of tabDefs) {
    const b = document.createElement("button");
    b.className = "lib-tab" + (libTab === td.id ? " active" : "");
    b.type = "button";
    b.textContent = td.label;
    b.addEventListener("click", () => {
      libTab = td.id;
      renderLibrary();
    });
    tabs.appendChild(b);
  }
  frag.appendChild(tabs);

  let searchEl = null;
  if (libTab === "catalog") {
    searchEl = document.createElement("input");
    searchEl.className = "lib-search";
    searchEl.type = "search";
    searchEl.placeholder = "Поиск по названию, автору или году…";
    searchEl.value = libQuery;
    searchEl.addEventListener("input", () => {
      libQuery = searchEl.value;
      renderLibrary();
    });
    frag.appendChild(searchEl);

    if (cats.length) {
      const counts = cats
        .map((c) => {
          const catGames = games.filter((g) => Array.isArray(g.categories) && g.categories.includes(c.id));
          return {
            cat: c,
            count: catGames.length,
            allDone: catGames.length > 0 && catGames.every((g) => getGameDoneState(g) !== "none"),
          };
        })
        .filter((x) => x.count > 0 || x.cat.id === libCat);

      if (counts.length) {
        const minC = Math.min(...counts.map((x) => x.count));
        const maxC = Math.max(...counts.map((x) => x.count));
        const spanC = Math.max(1, maxC - minC);

        const cloud = document.createElement("div");
        cloud.className = "tag-cloud";

        const allBtn = document.createElement("button");
        allBtn.type = "button";
        allBtn.className = "cloud-tag" + (libCat === "all" && !libQuery.trim() ? " active" : "");
        allBtn.style.fontSize = "0.94em";
        allBtn.textContent = "Все";
        allBtn.addEventListener("click", () => {
          libCat = "all";
          libQuery = "";
          renderLibrary();
        });
        cloud.appendChild(allBtn);

        for (const item of buildOrganicCloudOrder(counts)) {
          const c = item.cat;
          const w = Math.sqrt((item.count - minC) / spanC);
          const p = document.createElement("button");
          p.type = "button";
          p.className = "cloud-tag" + (c.cycle ? " is-cycle" : "") + (libCat === c.id ? " active" : "");
          p.style.fontSize = `${(0.84 + w * 0.44).toFixed(2)}em`;
          if (libCat !== c.id) p.style.opacity = `${(0.72 + w * 0.28).toFixed(2)}`;
          p.textContent = shortCatLabel(c);
          p.title = item.allDone ? `${c.title} (${item.count} · все пройдены)` : `${c.title} (${item.count})`;
          p.addEventListener("click", () => {
            libCat = libCat === c.id ? "all" : c.id;
            renderLibrary();
          });
          if (item.allDone) {
            const wrap = document.createElement("span");
            wrap.className = "cloud-item";
            const mark = document.createElement("span");
            mark.className = "cloud-done";
            mark.textContent = "✓";
            mark.setAttribute("aria-hidden", "true");
            wrap.append(p, mark);
            cloud.appendChild(wrap);
          } else {
            cloud.appendChild(p);
          }
        }
        frag.appendChild(cloud);
      }
    }
  }

  const list = document.createElement("div");
  list.className = "lib-list";
  if (libTab === "recent") {
    for (const item of recent) {
      list.appendChild(makeGameRow(item.game, item.finished ? "завершена" : "", catMap));
    }
  } else if (libTab === "fav") {
    if (!favGames.length) {
      const empty = document.createElement("div");
      empty.className = "lib-empty";
      empty.textContent = "В избранном пока пусто — нажми на закладку справа от игры.";
      list.appendChild(empty);
    } else {
      for (const g of favGames) list.appendChild(makeGameRow(g, "", catMap));
    }
  } else if (libTab === "done") {
    if (!doneGames.length) {
      const empty = document.createElement("div");
      empty.className = "lib-empty";
      empty.textContent = "Пройденных игр пока нет — нажми на галочку справа от игры.";
      list.appendChild(empty);
    } else {
      for (const g of doneGames) list.appendChild(makeGameRow(g, "", catMap));
    }
  } else if (libTab === "uploads") {
    for (const g of userList) list.appendChild(makeGameRow(g));
  } else {
    const q = libQuery.trim().toLowerCase();
    let filtered = libCat === "all"
      ? games
      : games.filter((g) => Array.isArray(g.categories) && g.categories.includes(libCat));
    if (q) {
      filtered = filtered.filter((g) => {
        const hay = [
          g.title,
          g.author,
          g.year ? String(g.year) : "",
          g.description,
          ...(g.categories || []).map((id) => shortCatLabel(catMap.get(id))),
        ].join(" ").toLowerCase();
        return hay.includes(q);
      });
    }
    const ordered = apiMode
      ? filtered
      : [...filtered].sort((a, b) => Number(Boolean(b.file)) - Number(Boolean(a.file)));
    if (!ordered.length) {
      const empty = document.createElement("div");
      empty.className = "lib-empty";
      empty.textContent = q ? "По запросу ничего не нашлось." : "В этом разделе пока нет игр.";
      list.appendChild(empty);
    } else {
      for (const g of ordered) list.appendChild(makeGameRow(g, "", catMap));
    }
  }
  frag.appendChild(list);
  elLibrary.appendChild(frag);
  if (keepSearchFocus && searchEl) {
    searchEl.focus();
    if (typeof selPos === "number") {
      try { searchEl.setSelectionRange(selPos, selPos); } catch { /* ignore */ }
    }
  }
}

let startGameSeq = 0;

function showLibrary() {
  startGameSeq++;
  closeFabMenu();
  closeSheet();
  flushRemoteSave();
  libraryOpen = true;
  elLog.classList.add("hidden");
  elLibrary.classList.remove("hidden");
  renderLibrary();
  elStage.scrollTop = 0;
  syncInventoryUI();
  syncBackButton();
}

function hideLibrary() {
  libraryOpen = false;
  elLibrary.classList.add("hidden");
  elLog.classList.remove("hidden");
  syncInventoryUI();
  syncBackButton();
}

/* ===================== Загрузка ядра и запуск игры ===================== */

async function ensureCore() {
  if (core) return core;
  const t0 = performance.now();
  const wasmBase = apiMode ? "./wasm" : "../deploy/wasm";
  const rev = catalog?.wasmRev ? `?v=${encodeURIComponent(catalog.wasmRev)}` : "";
  const [{ FireURQCore }, { default: createWasmModule }] = await Promise.all([
    import(`${wasmBase}/fireurq_client.js${rev}`),
    import(`${wasmBase}/fireurq_core_wasm.js${rev}`),
  ]);
  const wasmOpts = rev ? { locateFile: (p, prefix) => `${prefix}${p}${rev}` } : {};
  core = await FireURQCore.create(createWasmModule, wasmOpts);
  perf.wasmMs = performance.now() - t0;
  console.log(`[playqst-perf] WASM ${core.version()} ready in ${perf.wasmMs.toFixed(2)} ms`);
  return core;
}

async function fetchInitialSave(gameId) {
  if (apiMode && tgInitData) {
    try {
      const r = await fetch(`./api/save/${encodeURIComponent(gameId)}`, { headers: apiHeaders() });
      if (r.ok) {
        const data = await r.json();
        if (data?.save?.state_b64) {
          return {
            state: b64ToBytes(data.save.state_b64),
            gss: b64ToBytes(data.save.gss_b64),
            slots: data.save.slots || {},
            turn: Number(data.save.turn) || 0,
          };
        }
      }
    } catch {
      /* fallback to local save */
    }
  }
  return readLocalSave(gameId);
}

async function startGame(game, { fresh = false } = {}) {
  if (!game || (!apiMode && !game.file)) return;
  const mySeq = ++startGameSeq;
  flushRemoteSave();
  clearTimers();
  hideLibrary();
  if (sess) {
    sess.destroy();
    sess = null;
  }
  curGame = game;
  curQuestSha = "";
  curTurn = 0;
  document.title = game.title || "FireURQ";

  // Обновляем ?game= в адресной строке для быстрого F5
  try {
    const nextUrl = new URL(location.href);
    nextUrl.searchParams.set("game", game.id);
    history.replaceState(null, "", nextUrl);
  } catch {
    /* ignore */
  }

  // Автоподхват темы из catalog.json, если пользователь не переключал вручную
  if (!userPickedTheme) {
    applyPrefs(game.theme || (game.monospace ? "urq_dos" : ""));
  }

  await ensureCore();
  if (mySeq !== startGameSeq) return;

  const tf0 = performance.now();
  const questUrl = apiMode ? `./api/quest/${encodeURIComponent(game.id)}` : `../games/${game.file}`;
  const [res, saved] = await Promise.all([
    fetch(questUrl, { headers: apiMode ? apiHeaders() : undefined }),
    fresh ? Promise.resolve(null) : fetchInitialSave(game.id),
  ]);
  if (mySeq !== startGameSeq) return;
  if (!res.ok) throw new Error(`HTTP ${res.status} при загрузке ${game.title || game.id}`);
  const fetchedBytes = new Uint8Array(await res.arrayBuffer());
  if (mySeq !== startGameSeq) return;
  curBytes = fetchedBytes;
  curQuestSha = res.headers.get("x-quest-sha256") || "";
  const hdrName = res.headers.get("x-quest-filename");
  const vname = hdrName
    ? decodeURIComponent(hdrName)
    : ((game.file || `${game.id}.qst`).split("/").pop() || "quest.qst");
  perf.fetchMs = performance.now() - tf0;

  const tl0 = performance.now();
  sess = core.createSession({
    maxSteps: 100000,
    autoSkipPause: false,
    seed: (Date.now() & 0x7fffffff) >>> 0,
  });
  const ld = sess.loadQuest(vname, curBytes);
  if (!ld.ok) throw new Error(`Ошибка загрузки квеста: ${ld.error}`);
  perf.loadMs = performance.now() - tl0;

  let screen = null;
  const ts0 = performance.now();
  if (fresh) {
    clearLocalSave(game.id);
    screen = sess.start().screen;
    curTurn = 1;
  } else if (saved?.state) {
    if (saved.gss) sess.loadGss(saved.gss);
    if (saved.slots) {
      for (const [k, b64] of Object.entries(saved.slots)) {
        const sb = b64ToBytes(b64);
        if (sb && sb.length) sess.setSlot(Number(k), sb);
      }
    }
    const restored = sess.loadState(saved.state, true);
    if (restored.ok) {
      screen = restored.screen;
      curTurn = Number(saved.turn) || 1;
    } else {
      screen = sess.start().screen;
      curTurn = 1;
    }
  } else {
    screen = sess.start().screen;
    curTurn = 1;
  }
  perf.stepMs = performance.now() - ts0;
  perf.turns = 0;

  const ending = detectEnding(curGame, screen);
  if (ending) curGame.completed = true;
  persistLocalSave(game.id, sess);
  if (fresh) {
    scheduleRemoteSave(curGame, sess, screen, ending, { resetSlots: true, immediate: true });
  } else if (!saved?.state) {
    scheduleRemoteSave(curGame, sess, screen, ending, { immediate: Boolean(ending) });
  }
  renderScreen(screen, { isInitial: true });
  console.log(
    `[playqst-perf] ${game.id}: fetch=${perf.fetchMs.toFixed(2)}ms load=${perf.loadMs.toFixed(2)}ms ` +
    `start=${perf.stepMs.toFixed(2)}ms dom=${perf.renderMs.toFixed(2)}ms`
  );
}

/* ===================== Плавающее меню и горячие клавиши ===================== */

function closeFabMenu() {
  elFabMenu.classList.add("hidden");
  elFab.setAttribute("aria-expanded", "false");
}

elFab.addEventListener("click", (ev) => {
  ev.stopPropagation();
  const open = elFabMenu.classList.toggle("hidden") === false;
  elFab.setAttribute("aria-expanded", String(open));
});

document.addEventListener("click", (ev) => {
  if (!elFabMenu.classList.contains("hidden") && !elFabMenu.contains(ev.target) && ev.target !== elFab) {
    closeFabMenu();
  }
});

elInvBtn.addEventListener("click", () => {
  closeFabMenu();
  openInventory();
});

elFabMenu.addEventListener("click", (ev) => {
  const btn = ev.target.closest("[data-act]");
  if (!btn || btn.disabled) return;
  const act = btn.dataset.act;
  if (act === "theme") {
    userPickedTheme = true;
    const cur = document.documentElement.dataset.theme;
    const idx = THEMES.findIndex((t) => t.id === cur);
    prefs.theme = THEMES[(idx + 1) % THEMES.length].id;
    savePrefs();
    applyPrefs();
  } else if (act === "font-dec") {
    prefs.fontScale = clamp(Math.round((prefs.fontScale - 0.1) * 10) / 10, 0.75, 1.6);
    savePrefs();
    applyPrefs(document.documentElement.dataset.theme);
  } else if (act === "font-inc") {
    prefs.fontScale = clamp(Math.round((prefs.fontScale + 0.1) * 10) / 10, 0.75, 1.6);
    savePrefs();
    applyPrefs(document.documentElement.dataset.theme);
  } else if (act === "restart") {
    closeFabMenu();
    if (curGame) startGame(curGame, { fresh: true });
  } else if (act === "games") {
    showLibrary();
  }
});

elBackdrop.addEventListener("click", () => closeSheet(true));
elSheetClose.addEventListener("click", () => closeSheet(true));

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") flushRemoteSave({ keepalive: true });
});
window.addEventListener("pagehide", () => flushRemoteSave({ keepalive: true }));

document.addEventListener("focusin", (ev) => {
  if (ev.target && (ev.target.tagName === "INPUT" || ev.target.tagName === "TEXTAREA")) {
    closeFabMenu();
    document.body.classList.add("kb-open");
  }
});

document.addEventListener("focusout", (ev) => {
  if (ev.target && (ev.target.tagName === "INPUT" || ev.target.tagName === "TEXTAREA")) {
    setTimeout(() => {
      const ae = document.activeElement;
      if (!ae || (ae.tagName !== "INPUT" && ae.tagName !== "TEXTAREA")) {
        document.body.classList.remove("kb-open");
      }
    }, 60);
  }
});

document.addEventListener("keydown", (ev) => {
  if (ev.target && (ev.target.tagName === "INPUT" || ev.target.tagName === "TEXTAREA")) return;
  if (ev.key === "Escape") {
    if (!elSheet.classList.contains("hidden")) closeSheet(true);
    else if (libraryOpen && curGame && sess) hideLibrary();
    else closeFabMenu();
    return;
  }
  if (!elSheet.classList.contains("hidden") || libraryOpen) return;
  if (curScreen?.state === "anykey") {
    ev.preventDefault();
    const kc = ev.key.length === 1 ? ev.key.charCodeAt(0) : (ev.keyCode || 13);
    doStep(() => sess.anykey(kc), { isUserMove: false });
    return;
  }
  const canAct = curScreen?.state === "end" || curScreen?.state === "pause";
  if (canAct && (ev.key === "ArrowDown" || ev.key === "ArrowUp")) {
    const items = Array.from(elLog.querySelectorAll(".u-choices .u-btn, .u-link"));
    if (items.length > 0) {
      ev.preventDefault();
      const activeInLog = items.indexOf(document.activeElement);
      const focusedBtn = elLog.querySelector(".u-choices .u-btn.is-focused");
      const curIdx = activeInLog >= 0 ? activeInLog : items.indexOf(focusedBtn);
      const delta = ev.key === "ArrowDown" ? 1 : -1;
      const nextIdx = curIdx < 0
        ? (delta > 0 ? 0 : items.length - 1)
        : (curIdx + delta + items.length) % items.length;
      for (const b of elLog.querySelectorAll(".u-choices .u-btn.is-focused")) {
        if (b !== items[nextIdx]) b.classList.remove("is-focused");
      }
      if (items[nextIdx].classList.contains("u-btn")) {
        items[nextIdx].classList.add("is-focused");
      }
      items[nextIdx].focus({ preventScroll: false });
    }
    return;
  }
  if (canAct && ev.key === "Enter" && !ev.ctrlKey && !ev.metaKey && !ev.altKey) {
    const ae = document.activeElement;
    if (ae && typeof ae.closest === "function" && ae.closest("button, a, input, textarea, select")) {
      return;
    }
    const target = elLog.querySelector(".u-choices .u-btn.is-focused")
      || elLog.querySelector(".u-choices .u-btn");
    if (target) {
      ev.preventDefault();
      target.click();
    }
    return;
  }
  if (canAct && ev.key >= "1" && ev.key <= "9") {
    const idx = Number(ev.key) - 1;
    const btn = elLog.querySelector(`.u-choices .u-btn[data-idx="${idx}"]`);
    if (btn) {
      ev.preventDefault();
      btn.click();
    }
    return;
  }
  if ((ev.key === "i" || ev.key === "I" || ev.key === "ш" || ev.key === "Ш") && !elInvBtn.classList.contains("hidden")) {
    ev.preventDefault();
    openInventory();
  }
});

/* ===================== Инициализация ===================== */

function syncTelegramSafeArea() {
  if (!tg || !tgInitData) return;
  const top = (Number(tg.safeAreaInset?.top) || 0) + (Number(tg.contentSafeAreaInset?.top) || 0);
  const bottom = (Number(tg.safeAreaInset?.bottom) || 0) + (Number(tg.contentSafeAreaInset?.bottom) || 0);
  if (top > 0) {
    document.documentElement.style.setProperty("--safe-top", `${top}px`);
  }
  if (bottom > 0) {
    document.documentElement.style.setProperty("--safe-bottom", `${bottom}px`);
  }
}

async function boot() {
  if (tg && tgInitData) {
    try {
      tg.ready?.();
      tg.expand?.();
      tg.disableVerticalSwipes?.();
      if (typeof tg.requestFullscreen === "function" && !tg.isFullscreen) {
        tg.requestFullscreen();
      }
      syncTelegramSafeArea();
      tg.onEvent?.("safeAreaChanged", syncTelegramSafeArea);
      tg.onEvent?.("contentSafeAreaChanged", syncTelegramSafeArea);
      tg.onEvent?.("fullscreenChanged", syncTelegramSafeArea);
      tg.BackButton?.onClick?.(() => {
        if (!elSheet.classList.contains("hidden")) closeSheet(true);
        else if (libraryOpen && curGame && sess) hideLibrary();
      });
    } catch {
      /* ignore */
    }
  }
  applyPrefs();

  try {
    // Сначала пробуем VPS API (работает на https://textgames.top/playqst/), иначе локальный XAMPP
    try {
      const apiRes = await fetch("./api/catalog", { headers: apiHeaders() });
      if (apiRes.ok) {
        catalog = await apiRes.json();
        apiMode = true;
      }
    } catch {
      apiMode = false;
    }

    if (!apiMode) {
      const catRes = await fetch("../games/catalog.json");
      if (!catRes.ok) throw new Error(`HTTP ${catRes.status} catalog.json`);
      catalog = await catRes.json();
    }

    await ensureCore();
    const games = (catalog.games || []).filter((g) => !g.disabled);
    const userGames = Array.isArray(catalog.userQuests) ? catalog.userQuests : [];
    const wanted = params.get("game") || tg?.initDataUnsafe?.start_param || "";
    const target = wanted
      ? (games.find((g) => g.id === wanted && (apiMode || g.file)) || userGames.find((g) => g.id === wanted))
      : null;
    if (target) {
      await startGame(target);
    } else {
      libTab = listRecentGames().length > 0 ? "recent" : "catalog";
      showLibrary();
    }
  } catch (err) {
    console.error("[playqst-web] boot error:", err);
    elLog.innerHTML = `<div class="u-error">${String(err?.message || err)}</div>`;
  }
}

boot();
