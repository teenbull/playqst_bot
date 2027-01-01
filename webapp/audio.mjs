/**
 * Лениво подгружаемый аудио-контроллер Mini App (zero-deps).
 * Воспроизводит очередь screen.audio[] (music, music_stop, fademusic, play, play_stop,
 * voice, voice_stop) и синхронизирует cur_music на F5 / восстановлении сейва / Undo.
 *
 * Загружается через динамический import("./audio.mjs") строго при первом аудио-событии.
 */

function clampVol255(v, def = 255) {
  const n = Number(v);
  if (!Number.isFinite(n)) return def;
  return Math.max(0, Math.min(255, Math.round(n)));
}

function vol01(vol255) {
  return clampVol255(vol255, 255) / 255;
}

export function createAudioController({
  resolveUrl,
  isMuted = () => false,
  AudioCtor = globalThis.Audio,
  maxSfx = 12,
  fadeStepMs = 40,
} = {}) {
  let musicEl = null;
  let musicFile = "";
  let musicVol = 255;
  let musicLooped = true;
  let musicPausedByBg = false;
  let pendingUnlockMusic = false;
  let musicFadeTimer = null;

  let voiceEl = null;
  let voiceVol = 255;
  let voicePausedByBg = false;
  let pendingUnlockVoice = false;

  const sfxList = [];
  const fadingOut = new Set();

  function stopMusicFade() {
    if (musicFadeTimer) {
      clearInterval(musicFadeTimer);
      musicFadeTimer = null;
    }
  }

  function applyElVolume(el, vol255) {
    if (!el) return;
    const muted = Boolean(isMuted());
    el.muted = muted;
    el.volume = muted ? 0 : vol01(vol255);
  }

  function disposeEl(el) {
    if (!el) return;
    try {
      el.pause?.();
      el.src = "";
    } catch {
      /* ignore */
    }
  }

  function safePlay(el, onBlocked = null) {
    if (!el || typeof el.play !== "function") return;
    try {
      const p = el.play();
      if (p && typeof p.catch === "function") {
        p.catch(() => {
          onBlocked?.();
        });
      }
    } catch {
      onBlocked?.();
    }
  }

  function rampElementVolume(el, fromVol01, toVol01, durationMs, onDone = null, trackAsMain = false) {
    const dur = Math.max(0, Math.min(600000, Number(durationMs) || 0));
    if (dur <= 0 || isMuted()) {
      if (el) el.volume = isMuted() ? 0 : Math.max(0, Math.min(1, toVol01));
      onDone?.();
      return null;
    }
    const started = Date.now();
    const timer = setInterval(() => {
      if (!el || isMuted()) {
        clearInterval(timer);
        if (trackAsMain && musicFadeTimer === timer) musicFadeTimer = null;
        if (el && isMuted()) el.volume = 0;
        onDone?.();
        return;
      }
      const t = Math.min(1, (Date.now() - started) / dur);
      el.volume = Math.max(0, Math.min(1, fromVol01 + (toVol01 - fromVol01) * t));
      if (t >= 1) {
        clearInterval(timer);
        if (trackAsMain && musicFadeTimer === timer) musicFadeTimer = null;
        onDone?.();
      }
    }, Math.max(16, fadeStepMs));
    if (typeof timer.unref === "function") timer.unref();
    if (trackAsMain) musicFadeTimer = timer;
    return timer;
  }

  function stopMusic(fadeMs = 0) {
    stopMusicFade();
    pendingUnlockMusic = false;
    musicPausedByBg = false;
    musicFile = "";
    const old = musicEl;
    musicEl = null;
    if (!old) return;

    const dur = Math.max(0, Number(fadeMs) || 0);
    if (dur > 0 && !old.paused && !isMuted()) {
      const startV = Number.isFinite(old.volume) ? old.volume : vol01(musicVol);
      const item = { el: old, timer: null };
      fadingOut.add(item);
      item.timer = rampElementVolume(
        old,
        startV,
        0,
        dur,
        () => {
          fadingOut.delete(item);
          disposeEl(old);
        },
        false
      );
    } else {
      disposeEl(old);
    }
  }

  function startMusic(file, { volume = 255, fadeMs = 0, looped = true } = {}) {
    const cleanFile = String(file || "").trim();
    if (!cleanFile || typeof AudioCtor !== "function") {
      stopMusic(fadeMs);
      return false;
    }
    const url = resolveUrl?.(cleanFile) || "";
    if (!url) {
      stopMusic(fadeMs);
      return false;
    }

    stopMusic(0);
    const el = new AudioCtor(url);
    el.loop = Boolean(looped);
    el.preload = "auto";
    musicEl = el;
    musicFile = cleanFile;
    musicVol = clampVol255(volume, 255);
    musicLooped = Boolean(looped);
    musicPausedByBg = false;
    pendingUnlockMusic = false;

    const dur = Math.max(0, Number(fadeMs) || 0);
    if (dur > 0 && !isMuted()) {
      el.muted = false;
      el.volume = 0;
      rampElementVolume(el, 0, vol01(musicVol), dur, null, true);
    } else {
      applyElVolume(el, musicVol);
    }
    safePlay(el, () => {
      if (musicEl === el) pendingUnlockMusic = true;
    });
    return true;
  }

  function fadeMusic(targetVol, fadeMs = 0) {
    musicVol = clampVol255(targetVol, musicVol);
    if (!musicEl) return;
    stopMusicFade();
    const dur = Math.max(0, Number(fadeMs) || 0);
    if (dur <= 0 || isMuted()) {
      applyElVolume(musicEl, musicVol);
      return;
    }
    const curV = Number.isFinite(musicEl.volume) ? musicEl.volume : vol01(musicVol);
    rampElementVolume(musicEl, curV, vol01(musicVol), dur, null, true);
  }

  function removeSfxEntry(entry) {
    const idx = sfxList.indexOf(entry);
    if (idx >= 0) sfxList.splice(idx, 1);
  }

  function playSfx(file, { volume = 255, looped = false } = {}) {
    const cleanFile = String(file || "").trim();
    if (!cleanFile || typeof AudioCtor !== "function") return false;
    const url = resolveUrl?.(cleanFile) || "";
    if (!url) return false;

    while (sfxList.length >= Math.max(1, maxSfx)) {
      const oldest = sfxList.shift();
      disposeEl(oldest?.el);
    }
    const el = new AudioCtor(url);
    el.loop = Boolean(looped);
    el.preload = "auto";
    const vol = clampVol255(volume, 255);
    applyElVolume(el, vol);
    const entry = { fileKey: cleanFile.toLowerCase(), el, vol, pausedByBg: false, pendingUnlock: false };
    const onDone = () => {
      if (!el.loop) {
        removeSfxEntry(entry);
        disposeEl(el);
      }
    };
    el.addEventListener?.("ended", onDone);
    el.addEventListener?.("error", () => {
      removeSfxEntry(entry);
      disposeEl(el);
    });
    sfxList.push(entry);
    safePlay(el, () => {
      if (sfxList.includes(entry)) entry.pendingUnlock = true;
    });
    return true;
  }

  function stopSfx(file = "") {
    const key = String(file || "").trim().toLowerCase();
    for (let i = sfxList.length - 1; i >= 0; --i) {
      if (!key || sfxList[i].fileKey === key) {
        const [removed] = sfxList.splice(i, 1);
        disposeEl(removed?.el);
      }
    }
  }

  function stopVoice() {
    voicePausedByBg = false;
    pendingUnlockVoice = false;
    if (!voiceEl) return;
    disposeEl(voiceEl);
    voiceEl = null;
  }

  function playVoice(file, { volume = 255 } = {}) {
    stopVoice();
    const cleanFile = String(file || "").trim();
    if (!cleanFile || typeof AudioCtor !== "function") return false;
    const url = resolveUrl?.(cleanFile) || "";
    if (!url) return false;

    const el = new AudioCtor(url);
    el.loop = false;
    el.preload = "auto";
    voiceEl = el;
    voiceVol = clampVol255(volume, 255);
    voicePausedByBg = false;
    pendingUnlockVoice = false;
    applyElVolume(el, voiceVol);
    const clearIfCur = () => {
      if (voiceEl === el) {
        voiceEl = null;
        voicePausedByBg = false;
        pendingUnlockVoice = false;
        disposeEl(el);
      }
    };
    el.addEventListener?.("ended", clearIfCur);
    el.addEventListener?.("error", clearIfCur);
    safePlay(el, () => {
      if (voiceEl === el) pendingUnlockVoice = true;
    });
    return true;
  }

  function applyScreenAudio(screen, { isInitial = false } = {}) {
    const evs = Array.isArray(screen?.audio) ? screen.audio : [];
    if (evs.length > 0) {
      for (const ev of evs) {
        if (!ev || typeof ev !== "object") continue;
        switch (ev.op) {
          case "music":
            startMusic(ev.file, { volume: ev.volume, fadeMs: ev.fade_ms, looped: ev.looped !== false });
            break;
          case "music_stop":
            stopMusic(ev.fade_ms || 0);
            break;
          case "fademusic":
            fadeMusic(ev.volume, ev.fade_ms || 0);
            break;
          case "play":
            playSfx(ev.file, { volume: ev.volume, looped: Boolean(ev.looped) });
            break;
          case "play_stop":
            stopSfx(ev.file || "");
            break;
          case "voice":
            playVoice(ev.file, { volume: ev.volume });
            break;
          case "voice_stop":
            stopVoice();
            break;
          default:
            break;
        }
      }
      return;
    }

    if (isInitial) {
      const want = String(screen?.cur_music || "").trim();
      if (want && want.toLowerCase() !== musicFile.toLowerCase()) {
        startMusic(want, { volume: 255, fadeMs: 0, looped: screen?.cur_music_looped !== false });
      } else if (!want && musicFile) {
        stopMusic(0);
      }
    }
  }

  function setMuted(muted) {
    const m = Boolean(muted);
    if (musicEl) {
      musicEl.muted = m;
      musicEl.volume = m ? 0 : vol01(musicVol);
    }
    if (voiceEl) {
      voiceEl.muted = m;
      voiceEl.volume = m ? 0 : vol01(voiceVol);
    }
    for (const s of sfxList) {
      if (s.el) {
        s.el.muted = m;
        s.el.volume = m ? 0 : vol01(s.vol);
      }
    }
  }

  function pauseAll() {
    stopMusicFade();
    for (const item of fadingOut) {
      if (item.timer) clearInterval(item.timer);
      disposeEl(item.el);
    }
    fadingOut.clear();
    if (musicEl && !musicEl.paused) {
      try {
        musicEl.pause();
        musicPausedByBg = true;
      } catch {
        /* ignore */
      }
    }
    if (voiceEl && !voiceEl.paused) {
      try {
        voiceEl.pause();
        voicePausedByBg = true;
      } catch {
        /* ignore */
      }
    }
    for (const s of sfxList) {
      if (s.el && !s.el.paused) {
        try {
          s.el.pause();
          s.pausedByBg = true;
        } catch {
          /* ignore */
        }
      }
    }
  }

  function resumeAll() {
    if (musicEl && musicPausedByBg) {
      musicPausedByBg = false;
      safePlay(musicEl, () => {
        pendingUnlockMusic = true;
      });
    }
    if (voiceEl && voicePausedByBg) {
      voicePausedByBg = false;
      safePlay(voiceEl, () => {
        pendingUnlockVoice = true;
      });
    }
    for (const s of sfxList) {
      if (s.el && s.pausedByBg) {
        s.pausedByBg = false;
        safePlay(s.el, () => {
          s.pendingUnlock = true;
        });
      }
    }
  }

  function unlock() {
    if (pendingUnlockMusic && musicEl && !musicPausedByBg) {
      pendingUnlockMusic = false;
      safePlay(musicEl, () => {
        pendingUnlockMusic = true;
      });
    }
    if (pendingUnlockVoice && voiceEl && !voicePausedByBg) {
      pendingUnlockVoice = false;
      safePlay(voiceEl, () => {
        pendingUnlockVoice = true;
      });
    }
    for (const s of sfxList) {
      if (s.pendingUnlock && s.el && !s.pausedByBg) {
        s.pendingUnlock = false;
        safePlay(s.el, () => {
          s.pendingUnlock = true;
        });
      }
    }
  }

  function stopAll() {
    for (const item of fadingOut) {
      if (item.timer) clearInterval(item.timer);
      disposeEl(item.el);
    }
    fadingOut.clear();
    stopMusic(0);
    stopVoice();
    stopSfx("");
  }

  function getState() {
    return {
      musicFile,
      musicLooped,
      musicVol,
      musicPausedByBg,
      pendingUnlockMusic,
      hasVoice: Boolean(voiceEl),
      sfxCount: sfxList.length,
    };
  }

  return {
    applyScreenAudio,
    setMuted,
    pauseAll,
    resumeAll,
    unlock,
    stopAll,
    getState,
  };
}
