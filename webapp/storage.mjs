/**
 * Слой локального и удалённого хранилища Mini App (настройки, отметки, сохранения и слоты).
 * Зависимости от localStorage и fetch инжектируются по умолчанию — модуль тестируется в Node.
 */

import { THEMES, b64ToBytes, bytesToB64, clamp } from "./logic.mjs";

export const PREFS_KEY = "playqst_web_prefs_v1";
export const SAVE_PREFIX = "playqst_web_save_v1:";
export const MARKS_KEY = "playqst_marks_v1";
export const SAVE_DEBOUNCE_MS = 1800;

export function loadPrefs(storage = globalThis.localStorage) {
  try {
    const raw = JSON.parse(storage?.getItem(PREFS_KEY) || "{}");
    return {
      theme: THEMES.some((t) => t.id === raw.theme) ? raw.theme : "urq_dos",
      fontScale: typeof raw.fontScale === "number" ? clamp(raw.fontScale, 0.75, 1.6) : 1,
    };
  } catch {
    return { theme: "urq_dos", fontScale: 1 };
  }
}

export function savePrefs(prefs, storage = globalThis.localStorage) {
  try {
    storage?.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {
    /* ignore */
  }
}

export function createMarksStore(storage = globalThis.localStorage) {
  let data = {};
  try {
    const raw = JSON.parse(storage?.getItem(MARKS_KEY) || "{}");
    if (raw && typeof raw === "object" && !Array.isArray(raw)) data = raw;
  } catch {
    data = {};
  }

  function save() {
    try {
      storage?.setItem(MARKS_KEY, JSON.stringify(data));
    } catch {
      /* ignore quota */
    }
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
    const next = cur === "user" ? false : true;
    data[g.id] = { ...(data[g.id] || {}), done: next };
    save();
    return next;
  }

  function toggleFav(g) {
    const next = !isFav(g);
    data[g.id] = { ...(data[g.id] || {}), fav: next };
    save();
    return next;
  }

  return { data, save, getDoneState, isFav, toggleDone, toggleFav };
}

export function persistLocalSave(gameId, session, storage = globalThis.localStorage) {
  if (!gameId || !session) return;
  try {
    const st = session.saveState("");
    const gss = session.saveGss();
    storage?.setItem(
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

export function readLocalSave(gameId, storage = globalThis.localStorage) {
  try {
    const raw = JSON.parse(storage?.getItem(SAVE_PREFIX + gameId) || "null");
    if (!raw || !raw.state) return null;
    return {
      state: b64ToBytes(raw.state),
      gss: b64ToBytes(raw.gss),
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
  getTurn,
  getQuestSha,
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

  function schedule(game, session, screen, ending, { resetSlots = false, immediate = false } = {}) {
    if (!isApiMode() || !getInitData() || !game || !session) return;
    const st = session.saveState("");
    if (!st || !st.length) return;
    const gss = session.saveGss();
    const dirty = session.getDirtySlots();
    const mergedSlots =
      pending && pending.gameId === game.id && !resetSlots
        ? { ...(pending.payload.slots || {}) }
        : {};
    let hasDirtySlots = false;
    for (const ds of dirty) {
      if (ds?.data?.length) {
        mergedSlots[String(ds.slot)] = bytesToB64(ds.data);
        hasDirtySlots = true;
      }
    }
    session.clearDirtySlots();

    if (pending && pending.gameId !== game.id) {
      flush();
    }
    const keepReset = Boolean(
      resetSlots || (pending && pending.gameId === game.id && pending.payload.resetSlots)
    );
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
        resetSlots: keepReset,
        slots: mergedSlots,
      },
    };

    if (immediate || ending || resetSlots || hasDirtySlots) {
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
