/**
 * Слой локального и удалённого хранилища Mini App (настройки, отметки, сохранения и слоты).
 * Зависимости от localStorage и fetch инжектируются по умолчанию — модуль тестируется в Node.
 */

import { BAR_STYLES, TAG_CLOUD_MODES, THEMES, b64ToBytes, bytesToB64, clamp } from "./logic.mjs";

export const PREFS_KEY = "playqst_web_prefs_v1";
export const SAVE_PREFIX = "playqst_web_save_v1:";
export const MARKS_KEY = "playqst_marks_v1";
export const RUN_KEY_PREFIX = "playqst_run_key_v1:";
export const SAVE_DEBOUNCE_MS = 1800;
export const PLAYLOG_FLUSH_MS = 8000;
export const PLAYLOG_MAX_BATCH = 15;
export const PLAYLOG_MAX_THINK_MS = 15 * 60 * 1000;

export function loadPrefs(storage = globalThis.localStorage) {
  try {
    const raw = JSON.parse(storage?.getItem(PREFS_KEY) || "{}");
    return {
      theme: THEMES.some((t) => t.id === raw.theme) ? raw.theme : "urq_dos",
      fontScale: typeof raw.fontScale === "number" ? clamp(raw.fontScale, 0.75, 1.6) : 1,
      clipLong: typeof raw.clipLong === "boolean" ? raw.clipLong : false,
      autofit: typeof raw.autofit === "boolean" ? raw.autofit : false,
      indent: typeof raw.indent === "boolean" ? raw.indent : false,
      showTopBar: typeof raw.showTopBar === "boolean" ? raw.showTopBar : true,
      showBottomBar: typeof raw.showBottomBar === "boolean" ? raw.showBottomBar : true,
      barStyle: BAR_STYLES.some((b) => b.id === raw.barStyle) ? raw.barStyle : "auto",
      muted: typeof raw.muted === "boolean" ? raw.muted : false,
      hotkeys: typeof raw.hotkeys === "boolean" ? raw.hotkeys : false,
      resetView: typeof raw.resetView === "boolean" ? raw.resetView : true,
      cloudMode: TAG_CLOUD_MODES.some((m) => m.id === raw.cloudMode) ? raw.cloudMode : "hill",
    };
  } catch {
    return { theme: "urq_dos", fontScale: 1, clipLong: false, autofit: false, indent: false, showTopBar: true, showBottomBar: true, barStyle: "auto", muted: false, hotkeys: false, resetView: true, cloudMode: "hill" };
  }
}

export function savePrefs(prefs, storage = globalThis.localStorage) {
  try {
    storage?.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {
    /* ignore */
  }
}

export function createMarksStore(storage = globalThis.localStorage, remoteOpts = null) {
  const data = {};
  try {
    const raw = JSON.parse(storage?.getItem(MARKS_KEY) || "{}");
    if (raw && typeof raw === "object" && !Array.isArray(raw)) {
      Object.assign(data, raw);
    }
  } catch {
    /* ignore */
  }

  let syncQueue = Promise.resolve();

  function canRemote() {
    if (!remoteOpts || !remoteOpts.isApiMode?.()) return false;
    return typeof remoteOpts.isAuthed === "function"
      ? Boolean(remoteOpts.isAuthed())
      : Boolean(remoteOpts.getInitData?.());
  }

  function pushMark(questId, patch) {
    if (!canRemote() || !questId) return syncQueue;
    const fetchFn = remoteOpts.fetchFn || globalThis.fetch;
    if (typeof fetchFn !== "function") return syncQueue;
    const url = `./api/mark/${encodeURIComponent(questId)}`;
    const reqInit = {
      method: "PUT",
      headers: remoteOpts.apiHeaders({ "content-type": "application/json" }),
      body: JSON.stringify(patch),
    };
    syncQueue = syncQueue
      .then(() => fetchFn(url, reqInit))
      .catch(() => {
        /* fail-open */
      });
    return syncQueue;
  }

  function save() {
    try {
      storage?.setItem(MARKS_KEY, JSON.stringify(data));
    } catch {
      /* ignore quota */
    }
  }

  function syncFromCatalog(serverMarks, { pushLocalMissing = true } = {}) {
    const srv = serverMarks && typeof serverMarks === "object" && !Array.isArray(serverMarks)
      ? serverMarks
      : {};
    const srvKeys = new Set(Object.keys(srv));

    for (const [qid, sm] of Object.entries(srv)) {
      if (!sm || typeof sm !== "object") continue;
      const next = {};
      if (typeof sm.done === "boolean") next.done = sm.done;
      if (sm.fav) next.fav = true;
      if (Object.keys(next).length > 0) data[qid] = next;
      else delete data[qid];
    }

    const migrated = [];
    if (pushLocalMissing && canRemote()) {
      for (const [qid, lm] of Object.entries(data)) {
        if (srvKeys.has(qid) || !lm || typeof lm !== "object") continue;
        const patch = {};
        if (typeof lm.done === "boolean") patch.done = lm.done;
        if (lm.fav === true) patch.fav = true;
        if (Object.keys(patch).length > 0) {
          migrated.push(qid);
          pushMark(qid, patch);
        }
      }
    }
    save();
    return migrated;
  }

  function getDoneState(g) {
    const m = data[g.id];
    if (m && typeof m.done === "boolean") return m.done ? "user" : "none";
    return g.completed ? "auto" : "none";
  }

  function isFav(g) {
    return Boolean(data[g.id]?.fav);
  }

  function toggleDone(g) {
    const cur = getDoneState(g);
    let next;
    if (cur === "user") {
      next = g.completed ? false : null;
    } else {
      next = true;
    }
    if (next === null) {
      if (data[g.id]) {
        const rest = { ...data[g.id] };
        delete rest.done;
        if (Object.keys(rest).length > 0) data[g.id] = rest;
        else delete data[g.id];
      }
    } else {
      data[g.id] = { ...(data[g.id] || {}), done: next };
    }
    save();
    pushMark(g.id, { done: next });
    return next === true;
  }

  function toggleFav(g) {
    const next = !isFav(g);
    data[g.id] = { ...(data[g.id] || {}), fav: next };
    save();
    pushMark(g.id, { fav: next });
    return next;
  }

  function flush() {
    return syncQueue;
  }

  return { data, save, syncFromCatalog, getDoneState, isFav, toggleDone, toggleFav, flush };
}

export function persistLocalSave(gameId, session, storage = globalThis.localStorage, preSaved = null) {
  if (!gameId || !session) return;
  try {
    const st = preSaved?.state !== undefined ? preSaved.state : session.saveState("");
    const gss = preSaved?.gss !== undefined ? preSaved.gss : session.saveGss();
    const slots = {};
    if (typeof session.getSlot === "function") {
      for (let i = 1; i <= 7; ++i) {
        const sb = session.getSlot(i);
        if (sb && sb.length) slots[String(i)] = bytesToB64(sb);
      }
    }
    const rec = {
      ts: Date.now(),
      state: bytesToB64(st),
      gss: bytesToB64(gss),
    };
    if (Object.keys(slots).length > 0) rec.slots = slots;
    storage?.setItem(SAVE_PREFIX + gameId, JSON.stringify(rec));
  } catch {
    /* ignore quota errors */
  }
}

export function readLocalSave(gameId, storage = globalThis.localStorage) {
  try {
    const raw = JSON.parse(storage?.getItem(SAVE_PREFIX + gameId) || "null");
    if (!raw || !raw.state) return null;
    return {
      state: b64ToBytes(raw.state),
      gss: b64ToBytes(raw.gss),
      slots: raw.slots && typeof raw.slots === "object" && !Array.isArray(raw.slots) ? raw.slots : {},
    };
  } catch {
    return null;
  }
}

export function clearLocalSave(gameId, storage = globalThis.localStorage) {
  try {
    storage?.removeItem(SAVE_PREFIX + gameId);
  } catch {
    /* ignore */
  }
}

export function createRemoteSaver({
  isApiMode,
  getInitData,
  isAuthed = null,
  getTurn,
  getQuestSha,
  getAuditRunId = null,
  getClientRunKey = null,
  apiHeaders,
  fetchFn = globalThis.fetch,
  debounceMs = SAVE_DEBOUNCE_MS,
}) {
  let pending = null;
  let timer = null;
  let queue = Promise.resolve();

  function flush({ keepalive = false } = {}) {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    if (!pending) return queue;
    const item = pending;
    pending = null;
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
    queue = queue
      .then(() => fetchFn(url, reqInit))
      .catch(() => {
        /* ignore network hiccups */
      });
    return queue;
  }

  function schedule(
    game,
    session,
    screen,
    ending,
    { resetSlots = false, resetScriptSlots = false, immediate = false, deltaPlayMs = 0, extraSlots = null, preSaved = null } = {}
  ) {
    const authed = typeof isAuthed === "function" ? Boolean(isAuthed()) : Boolean(getInitData?.());
    if (!isApiMode() || !authed || !game || !session) return;
    const st = preSaved?.state !== undefined ? preSaved.state : session.saveState("");
    if (!st || !st.length) return;
    const gss = preSaved?.gss !== undefined ? preSaved.gss : session.saveGss();
    const dirty = session.getDirtySlots();
    const sameGame = Boolean(pending && pending.gameId === game.id);
    const mergedSlots = sameGame && !resetSlots ? { ...(pending.payload.slots || {}) } : {};
    let hasDirtySlots = false;
    for (const ds of dirty) {
      if (ds?.data?.length) {
        mergedSlots[String(ds.slot)] = bytesToB64(ds.data);
        hasDirtySlots = true;
      }
    }
    if (extraSlots && typeof extraSlots === "object") {
      for (const [k, v] of Object.entries(extraSlots)) {
        if (!v) continue;
        const b64 = typeof v === "string" ? v : (v.length ? bytesToB64(v) : "");
        if (b64) {
          mergedSlots[String(k)] = b64;
          hasDirtySlots = true;
        }
      }
    }
    session.clearDirtySlots();

    if (pending && !sameGame) {
      flush();
    }
    const prevDelta = sameGame ? (Number(pending.payload.delta_play_ms) || 0) : 0;
    const addDelta = Math.max(0, Math.round(Number(deltaPlayMs) || 0));
    const keepReset = Boolean(resetSlots || (sameGame && pending.payload.resetSlots));
    const keepResetScript = Boolean(resetScriptSlots || (sameGame && pending.payload.resetScriptSlots));
    const runId = typeof getAuditRunId === "function" ? (Number(getAuditRunId()) || 0) : 0;
    const runKey = typeof getClientRunKey === "function" ? String(getClientRunKey() || "") : "";

    pending = {
      gameId: game.id,
      payload: {
        state_b64: bytesToB64(st),
        gss_b64: gss && gss.length ? bytesToB64(gss) : "",
        screen_json: JSON.stringify(screen || null),
        turn: getTurn(),
        completed: Boolean(ending),
        finished: Boolean(ending),
        quest_sha256: getQuestSha(),
        delta_play_ms: prevDelta + addDelta,
        audit_run_id: runId,
        client_run_key: runKey,
        resetSlots: keepReset,
        resetScriptSlots: keepResetScript,
        slots: mergedSlots,
      },
    };

    if (immediate || ending || resetSlots || resetScriptSlots || hasDirtySlots) {
      flush();
      return;
    }
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      flush();
    }, debounceMs);
  }

  return { flush, schedule };
}

export function createPlaylogClient({
  isApiMode,
  getInitData,
  isAuthed = null,
  apiHeaders,
  storage = globalThis.localStorage,
  fetchFn = globalThis.fetch,
  nowFn = () => Date.now(),
  isVisibleFn = () => (typeof document === "undefined" || document.visibilityState === "visible"),
  flushIntervalMs = PLAYLOG_FLUSH_MS,
  maxBatchSize = PLAYLOG_MAX_BATCH,
  maxThinkMs = PLAYLOG_MAX_THINK_MS,
}) {
  let activeRun = null;
  let pending = [];
  let timer = null;
  let queue = Promise.resolve();
  let visibleSince = null;
  let accThinkMs = 0;
  let paused = false;

  function genRunKey(ts) {
    return `m_${ts.toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  }

  function loadOrCreateRunKey(gameId, fresh, ts) {
    const k = RUN_KEY_PREFIX + gameId;
    if (!fresh) {
      try {
        const existing = storage?.getItem(k);
        if (existing && typeof existing === "string" && existing.length >= 6) {
          return existing;
        }
      } catch {
        /* ignore */
      }
    }
    const next = genRunKey(ts);
    try {
      storage?.setItem(k, next);
    } catch {
      /* ignore */
    }
    return next;
  }

  function pauseClock() {
    if (visibleSince !== null) {
      const now = nowFn();
      if (now > visibleSince) accThinkMs += now - visibleSince;
      visibleSince = null;
    }
  }

  function resumeClock() {
    if (activeRun && !paused && visibleSince === null && isVisibleFn()) {
      visibleSince = nowFn();
    }
  }

  function consumeThinkMs() {
    pauseClock();
    const ms = Math.max(0, Math.min(maxThinkMs, Math.round(accThinkMs)));
    accThinkMs = 0;
    resumeClock();
    return ms;
  }

  function onVisibilityChange(visible) {
    if (visible) resumeClock();
    else pauseClock();
  }

  function flush({ keepalive = false } = {}) {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    if (!activeRun || pending.length === 0) return queue;
    const batch = pending.splice(0, pending.length);
    const authed = typeof isAuthed === "function" ? Boolean(isAuthed()) : Boolean(getInitData?.());
    if (!isApiMode() || !authed || typeof fetchFn !== "function") {
      return queue;
    }
    const runSnap = activeRun;
    const CHUNK = 50;
    for (let i = 0; i < batch.length; i += CHUNK) {
      const slice = batch.slice(i, i + CHUNK);
      const bodyStr = JSON.stringify({
        questId: runSnap.gameId,
        clientRunKey: runSnap.clientRunKey,
        questSha256: runSnap.questSha256,
        virtualFile: runSnap.virtualFile,
        engineVer: runSnap.engineVer,
        seed: runSnap.seed,
        events: slice,
      });
      const reqInit = {
        method: "POST",
        headers: apiHeaders({ "content-type": "application/json" }),
        body: bodyStr,
      };
      if (keepalive && bodyStr.length < 60000) {
        reqInit.keepalive = true;
      }
      queue = queue
        .then(() => fetchFn("./api/audit", reqInit))
        .then((res) => (res && res.ok && typeof res.json === "function" ? res.json() : null))
        .then((data) => {
          if (data?.runId > 0) runSnap.lastRunId = Number(data.runId);
        })
        .catch(() => {
          /* fail-open */
        });
    }
    return queue;
  }

  function scheduleFlush() {
    if (pending.length >= maxBatchSize) {
      flush();
      return;
    }
    if (timer) return;
    timer = setTimeout(() => {
      timer = null;
      flush();
    }, flushIntervalMs);
  }

  function recordLeave({ keepalive = true } = {}) {
    if (!activeRun) return 0;
    pauseClock();
    const ms = Math.max(0, Math.min(maxThinkMs, Math.round(accThinkMs)));
    accThinkMs = 0;
    if (ms >= 1000) {
      pending.push({
        ts: nowFn(),
        turn: activeRun.lastTurn,
        eventType: "leave",
        locFrom: activeRun.lastLoc,
        locTo: activeRun.lastLoc,
        visitedLocs: [],
        actionText: "",
        actionArg: "",
        vmState: "",
        vmError: "",
        endingKind: "",
        endingLoc: "",
        latencyMs: 0,
        thinkMs: ms,
      });
    }
    flush({ keepalive });
    return ms;
  }

  function startRun({
    gameId,
    questSha256 = "",
    virtualFile = "",
    engineVer = "",
    seed = 0,
    fresh = false,
  }) {
    if (activeRun) {
      recordLeave({ keepalive: false });
    }
    const ts = nowFn();
    paused = false;
    activeRun = {
      gameId: String(gameId || ""),
      clientRunKey: loadOrCreateRunKey(String(gameId || ""), Boolean(fresh), ts),
      questSha256: String(questSha256 || ""),
      virtualFile: String(virtualFile || ""),
      engineVer: String(engineVer || ""),
      seed: Number(seed) || 0,
      lastRunId: 0,
      lastLoc: "",
      lastTurn: 0,
    };
    accThinkMs = 0;
    visibleSince = isVisibleFn() ? ts : null;
    return activeRun.clientRunKey;
  }

  function pauseRun({ keepalive = false } = {}) {
    paused = true;
    return recordLeave({ keepalive });
  }

  function resumeRun() {
    if (!activeRun) return;
    paused = false;
    resumeClock();
  }

  function setContext(loc, turn) {
    if (!activeRun) return;
    activeRun.lastLoc = String(loc || "");
    activeRun.lastTurn = Number(turn) || 0;
    accThinkMs = 0;
    visibleSince = isVisibleFn() ? nowFn() : null;
  }

  function recordEvent({
    eventType = "step",
    turn = 0,
    locFrom = "",
    locTo = "",
    visitedLocs = [],
    actionText = "",
    actionArg = "",
    vmState = "",
    vmError = "",
    endingKind = "",
    endingLoc = "",
    latencyMs = 0,
    immediate = false,
  }) {
    if (!activeRun) return 0;
    const isInit = eventType === "start" || eventType === "restart";
    const thinkMs = isInit ? 0 : consumeThinkMs();
    if (isInit) {
      accThinkMs = 0;
      visibleSince = isVisibleFn() ? nowFn() : null;
    }
    const loc = String(locTo || "");
    activeRun.lastLoc = loc || activeRun.lastLoc;
    activeRun.lastTurn = Number(turn) || activeRun.lastTurn;
    pending.push({
      ts: nowFn(),
      turn: Number(turn) || 0,
      eventType: String(eventType || "step"),
      locFrom: String(locFrom || ""),
      locTo: loc,
      visitedLocs: Array.isArray(visitedLocs) ? visitedLocs.slice(0, 64) : [],
      actionText: String(actionText || "").slice(0, 200),
      actionArg: String(actionArg || "").slice(0, 200),
      vmState: String(vmState || ""),
      vmError: String(vmError || "").slice(0, 500),
      endingKind: String(endingKind || ""),
      endingLoc: String(endingLoc || ""),
      latencyMs: Math.max(0, Math.round(Number(latencyMs) || 0)),
      thinkMs,
    });
    if (immediate || endingKind || vmError) {
      flush();
    } else {
      scheduleFlush();
    }
    return thinkMs;
  }

  function getRunId() {
    return activeRun?.lastRunId || 0;
  }

  function getRunKey() {
    return activeRun?.clientRunKey || "";
  }

  return {
    startRun,
    setContext,
    recordEvent,
    recordLeave,
    pauseRun,
    resumeRun,
    onVisibilityChange,
    flush,
    getRunId,
    getRunKey,
  };
}

export function createUndoStack(maxDepth = 40) {
  const limit = Math.max(1, Number(maxDepth) || 40);
  const stack = [];

  function push({ state, turn = 0, loc = "" } = {}) {
    if (!state || !state.length) return false;
    const copy = state instanceof Uint8Array ? new Uint8Array(state) : Uint8Array.from(state);
    stack.push({
      state: copy,
      turn: Number(turn) || 0,
      loc: String(loc || ""),
    });
    while (stack.length > limit) stack.shift();
    return true;
  }

  function pop() {
    return stack.length > 0 ? stack.pop() : null;
  }

  function clear() {
    stack.length = 0;
  }

  function size() {
    return stack.length;
  }

  function canUndo() {
    return stack.length > 0;
  }

  return { push, pop, clear, size, canUndo };
}
