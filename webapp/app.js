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
const elFab = document.getElementById("fab");
const elFabMenu = document.getElementById("fab-menu");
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

let core = null;
let catalog = null;
let curGame = null;
let curBytes = null;
let sess = null;
let curScreen = null;
let curInv = { items: [], global_actions: [] };
let activeTimer = null;
let activeBlobUrls = [];
let userPickedTheme = false;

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

function syncRemoteSave(game, session, screen, ending, { resetSlots = false } = {}) {
  if (!apiMode || !tgInitData || !game || !session) return;
  const st = session.saveState("");
  if (!st || !st.length) return;
  const gss = session.saveGss();
  const dirty = session.getDirtySlots();
  const slots = {};
  for (const ds of dirty) {
    if (ds?.data?.length) slots[String(ds.slot)] = bytesToB64(ds.data);
  }
  session.clearDirtySlots();
  const payload = {
    state_b64: bytesToB64(st),
    gss_b64: gss && gss.length ? bytesToB64(gss) : "",
    screen_json: JSON.stringify(screen || null),
    turn: curTurn,
    completed: Boolean(ending),
    finished: Boolean(ending),
    quest_sha256: curQuestSha,
    resetSlots,
    slots,
  };
  const url = `./api/save/${encodeURIComponent(game.id)}`;
  saveQueue = saveQueue
    .then(() =>
      fetch(url, {
        method: "PUT",
        headers: apiHeaders({ "content-type": "application/json" }),
        body: JSON.stringify(payload),
      })
    )
    .catch(() => {
      /* ignore network hiccups */
    });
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

function renderSegmentsInto(container, screen) {
  const segs = Array.isArray(screen?.segments) && screen.segments.length
    ? screen.segments
    : [{ text: String(screen?.text || screen?.location_text || ""), is_link: false, link_index: -1, fmt: 0 }];

  const frag = document.createDocumentFragment();
  let lineEl = document.createElement("div");
  lineEl.className = "u-line";
  let curLinkEl = null;
  let curLinkIdx = -1;

  const flushLine = () => {
    curLinkEl = null;
    curLinkIdx = -1;
    frag.appendChild(lineEl);
    lineEl = document.createElement("div");
    lineEl.className = "u-line";
  };

  for (const sg of segs) {
    const raw = String(sg.text || "");
    const parts = raw.split("\n");
    const isLink = Boolean(sg.is_link && sg.action_id);
    const lidx = typeof sg.link_index === "number" ? sg.link_index : -1;

    for (let p = 0; p < parts.length; ++p) {
      if (p > 0) flushLine();
      if (sg.align && !lineEl.dataset.align) lineEl.dataset.align = sg.align;
      const chunk = parts[p];
      if (!chunk) continue;

      const styled = buildStyledSpan(chunk, Number(sg.fmt) || 0, isLink ? "" : sg.url);
      if (isLink) {
        if (!curLinkEl || curLinkIdx !== lidx) {
          const linkBtn = document.createElement("button");
          linkBtn.type = "button";
          linkBtn.className = "u-link";
          linkBtn.dataset.aid = sg.action_id;
          linkBtn.dataset.lidx = String(lidx);
          const actionId = sg.action_id;
          linkBtn.addEventListener("click", () => {
            const label = linkBtn.textContent.trim();
            doStep(() => sess.action(actionId, label), label);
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
  frag.appendChild(lineEl);
  container.appendChild(frag);
}

function freezeOldInteractive() {
  for (const old of elLog.querySelectorAll(".u-choices, .u-input-row, .u-pause, .u-anykey, .u-ending")) {
    old.remove();
  }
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
  curInv = sess ? (sess.inventory() || { items: [], global_actions: [] }) : { items: [], global_actions: [] };
  const items = curInv.items || [];
  const globals = curInv.global_actions || [];
  const count = items.length;
  const hasAny = count > 0 || globals.length > 0;
  const isEnd = Boolean(detectEnding(curGame, curScreen));
  const showInv = hasAny && curScreen?.state === "end" && !isEnd;
  elInvBtn.classList.toggle("hidden", !showInv);
  elInvCnt.textContent = count > 0 ? String(count) : "";
}

function renderScreen(screen, { echoText = "", isInitial = false } = {}) {
  const t0 = performance.now();
  clearTimers();
  curScreen = screen;

  if (screen?.cleared || isInitial) {
    elLog.innerHTML = "";
    revokeBlobs();
  } else {
    freezeOldInteractive();
  }

  if (echoText && !screen?.cleared && !isInitial) {
    const prevTurn = elLog.lastElementChild;
    const echo = document.createElement("div");
    echo.className = "u-echo";
    echo.textContent = `▸ ${echoText}`;
    if (prevTurn) {
      prevTurn.appendChild(echo);
    } else {
      elLog.appendChild(echo);
    }
  }

  const turnEl = document.createElement("div");
  turnEl.className = "u-turn";

  renderImagesInto(turnEl, screen);
  renderSegmentsInto(turnEl, screen);

  for (const err of screen?.errors || []) {
    const e = document.createElement("div");
    e.className = "u-error";
    e.textContent = err;
    turnEl.appendChild(e);
  }

  const st = screen?.state || "end";
  if (st === "menu") {
    openChoiceMenu(screen);
  } else if (st === "input") {
    const row = document.createElement("form");
    row.className = "u-input-row";
    const inp = document.createElement("input");
    inp.className = "u-input";
    inp.type = "text";
    inp.autocomplete = "off";
    inp.value = screen.input_default || "";
    inp.placeholder = screen.input_hint || "Введите ответ...";
    const btn = document.createElement("button");
    btn.className = "u-btn";
    btn.type = "submit";
    btn.textContent = "OK";
    row.append(inp, btn);
    row.addEventListener("submit", (ev) => {
      ev.preventDefault();
      const val = inp.value;
      doStep(() => sess.input(val, true), val || screen.input_default || "");
    });
    turnEl.appendChild(row);
    queueMicrotask(() => inp.focus());
  } else if (st === "anykey") {
    const wrap = document.createElement("div");
    wrap.className = "u-anykey";
    const btn = document.createElement("button");
    btn.className = "u-btn";
    btn.type = "button";
    btn.textContent = "Продолжить…";
    btn.addEventListener("click", () => doStep(() => sess.anykey(13), ""));
    wrap.appendChild(btn);
    turnEl.appendChild(wrap);
    if (screen.anykey_timeout_ms > 0) {
      activeTimer = setTimeout(() => doStep(() => sess.anykey(0), ""), screen.anykey_timeout_ms);
    }
  } else if (st === "pause") {
    const ms = Math.max(0, Math.min(Number(screen.pause_ms) || 0, 15000));
    const wrap = document.createElement("div");
    wrap.className = "u-pause";
    const btn = document.createElement("button");
    btn.className = "u-btn";
    btn.type = "button";
    btn.textContent = ms >= 1000 ? `Подождите (${Math.ceil(ms / 1000)} с)…` : "…";
    btn.addEventListener("click", () => doStep(() => sess.continuePause(), ""));
    wrap.appendChild(btn);
    turnEl.appendChild(wrap);
    activeTimer = setTimeout(() => doStep(() => sess.continuePause(), ""), ms);
  } else if (st === "end" || st === "quit") {
    const btns = (screen.buttons || []).filter((b) => !b.is_phantom);
    if (btns.length > 0 && st !== "quit") {
      const box = document.createElement("div");
      box.className = "u-choices";
      btns.forEach((b, idx) => {
        const el = document.createElement("button");
        el.className = "u-btn";
        el.type = "button";
        el.dataset.idx = String(idx);
        el.textContent = b.text;
        el.addEventListener("click", () => doStep(() => sess.action(b.action_id, b.text), b.text));
        box.appendChild(el);
      });
      turnEl.appendChild(box);
    }

    const ending = detectEnding(curGame, screen);
    if (ending) {
      const endBox = document.createElement("div");
      endBox.className = "u-ending";
      if (ending.hook?.message) {
        const msg = document.createElement("div");
        msg.className = "u-ending-msg";
        msg.textContent = ending.hook.message;
        endBox.appendChild(msg);
      }
      const row = document.createElement("div");
      row.className = "u-choices";
      const bRest = document.createElement("button");
      bRest.className = "u-btn";
      bRest.type = "button";
      bRest.textContent = "Заново";
      bRest.addEventListener("click", () => startGame(curGame, { fresh: true }));
      row.appendChild(bRest);

      const nextGame = resolveNextGame(curGame, ending);
      if (nextGame && (apiMode || nextGame.file)) {
        const bNext = document.createElement("button");
        bNext.className = "u-btn";
        bNext.type = "button";
        bNext.textContent = `Далее: ${nextGame.title}`;
        bNext.addEventListener("click", () => startGame(nextGame));
        row.appendChild(bNext);
      }
      endBox.appendChild(row);
      turnEl.appendChild(endBox);
    }
  }

  elLog.appendChild(turnEl);
  syncInventoryUI();

  if (screen?.cleared || isInitial) {
    elStage.scrollTop = 0;
  } else {
    turnEl.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  perf.renderMs = performance.now() - t0;
  perf.turns++;
  updateBench();
}

function doStep(fn, echoText = "") {
  if (!sess) return;
  closeSheet();
  clearTimers();
  const t0 = performance.now();
  const res = fn();
  perf.stepMs = performance.now() - t0;
  if (!res || !res.screen) return;
  curTurn++;
  const ending = detectEnding(curGame, res.screen);
  if (ending && curGame) curGame.completed = true;
  persistLocalSave(curGame?.id, sess);
  syncRemoteSave(curGame, sess, res.screen, ending);
  renderScreen(res.screen, { echoText });
}

/* ===================== Оверлеи (%-меню, инвентарь, игры) ===================== */

function openSheet(title, contentEl, onClose = null) {
  closeFabMenu();
  elSheetTitle.textContent = title;
  elSheetBody.innerHTML = "";
  elSheetBody.appendChild(contentEl);
  elSheet._onClose = onClose;
  elBackdrop.classList.remove("hidden");
  elSheet.classList.remove("hidden");
  if (tg && tgInitData) tg.BackButton?.show?.();
}

function closeSheet(invokeHook = false) {
  const cb = elSheet._onClose;
  elSheet._onClose = null;
  elBackdrop.classList.add("hidden");
  elSheet.classList.add("hidden");
  if (tg && tgInitData) tg.BackButton?.hide?.();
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
    btn.addEventListener("click", () => doStep(() => sess.action(it.action_id, it.text), it.text));
    frag.appendChild(btn);
  }
  openSheet(screen.menu_title || "Выбор", frag, () => {
    if (curScreen?.state === "menu") doStep(() => sess.cancelMenu(), "");
  });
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
      btn.addEventListener("click", () => doStep(() => sess.invUse(ga.label_idx), ga.name || ""));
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
          btn.addEventListener("click", () => doStep(() => sess.invUse(a.label_idx), `${disp}: ${a.name || ""}`));
          acts.appendChild(btn);
        }
        card.appendChild(acts);
      }
      frag.appendChild(card);
    }
  }
  openSheet("Инвентарь", frag);
}

function openGamesPicker() {
  const frag = document.createDocumentFragment();
  const userList = Array.isArray(catalog?.userQuests) ? catalog.userQuests : [];
  const games = (catalog?.games || []).filter((g) => !g.disabled);
  const all = [
    ...userList,
    ...(apiMode ? games : [...games].sort((a, b) => Number(Boolean(b.file)) - Number(Boolean(a.file)))),
  ];
  for (const g of all) {
    const btn = document.createElement("button");
    btn.className = "game-row";
    btn.type = "button";
    const playable = apiMode || Boolean(g.file);
    btn.disabled = !playable;
    const t = document.createElement("div");
    t.className = "game-row-title";
    const mark = g.completed ? " \u2713" : "";
    t.textContent = g.title + mark + (curGame?.id === g.id ? " •" : "");
    const sub = document.createElement("div");
    sub.className = "game-row-sub";
    if (g.isUserUpload) {
      sub.textContent = g.origName || "Загруженная игра";
    } else if (playable) {
      sub.textContent = g.author || g.description || "";
    } else {
      sub.textContent = `${g.author ? g.author + " · " : ""}по URL (через API VPS)`;
    }
    btn.append(t, sub);
    if (playable) {
      btn.addEventListener("click", () => {
        closeSheet();
        startGame(g);
      });
    }
    frag.appendChild(btn);
  }
  openSheet("Игры", frag);
}

/* ===================== Загрузка ядра и запуск игры ===================== */

async function ensureCore() {
  if (core) return core;
  const t0 = performance.now();
  const wasmBase = apiMode ? "./wasm" : "../deploy/wasm";
  const [{ FireURQCore }, { default: createWasmModule }] = await Promise.all([
    import(`${wasmBase}/fireurq_client.js`),
    import(`${wasmBase}/fireurq_core_wasm.js`),
  ]);
  core = await FireURQCore.create(createWasmModule);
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
  clearTimers();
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

  const tf0 = performance.now();
  const questUrl = apiMode ? `./api/quest/${encodeURIComponent(game.id)}` : `../games/${game.file}`;
  const [res, saved] = await Promise.all([
    fetch(questUrl, { headers: apiMode ? apiHeaders() : undefined }),
    fresh ? Promise.resolve(null) : fetchInitialSave(game.id),
  ]);
  if (!res.ok) throw new Error(`HTTP ${res.status} при загрузке ${game.title || game.id}`);
  curBytes = new Uint8Array(await res.arrayBuffer());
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
  if (fresh || !saved?.state) {
    syncRemoteSave(curGame, sess, screen, ending, { resetSlots: fresh });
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
    openGamesPicker();
  }
});

elBackdrop.addEventListener("click", () => closeSheet(true));
elSheetClose.addEventListener("click", () => closeSheet(true));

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
    else closeFabMenu();
    return;
  }
  if (!elSheet.classList.contains("hidden")) return;
  if (curScreen?.state === "anykey") {
    ev.preventDefault();
    const kc = ev.key.length === 1 ? ev.key.charCodeAt(0) : (ev.keyCode || 13);
    doStep(() => sess.anykey(kc), "");
    return;
  }
  if (curScreen?.state === "end" && (ev.key === "ArrowDown" || ev.key === "ArrowUp")) {
    const items = Array.from(elLog.querySelectorAll(".u-choices .u-btn, .u-link"));
    if (items.length > 0) {
      ev.preventDefault();
      const curIdx = items.indexOf(document.activeElement);
      const delta = ev.key === "ArrowDown" ? 1 : -1;
      const nextIdx = curIdx < 0
        ? (delta > 0 ? 0 : items.length - 1)
        : (curIdx + delta + items.length) % items.length;
      items[nextIdx].focus({ preventScroll: false });
    }
    return;
  }
  if (curScreen?.state === "end" && ev.key >= "1" && ev.key <= "9") {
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
    const target =
      (wanted && (games.find((g) => g.id === wanted && (apiMode || g.file)) || userGames.find((g) => g.id === wanted))) ||
      (apiMode && catalog.played?.[0]?.id && (games.find((g) => g.id === catalog.played[0].id) || userGames.find((g) => g.id === catalog.played[0].id))) ||
      games.find((g) => g.id === "hamster1" && (apiMode || g.file)) ||
      games.find((g) => apiMode || g.file);
    if (target) {
      await startGame(target);
    } else {
      openGamesPicker();
    }
  } catch (err) {
    console.error("[playqst-web] boot error:", err);
    elLog.innerHTML = `<div class="u-error">${String(err?.message || err)}</div>`;
  }
}

boot();
