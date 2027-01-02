/**
 * playqst webapp — zero-deps веб-плеер и Telegram Mini App на FireURQ-SDL WASM.
 * Работает с VPS API (textgames.top / /playqst/) и автономно в локальном XAMPP.
 */

import {
  BTN_LAYOUTS,
  FMT,
  TAG_CLOUD_MODES,
  THEMES,
  normalizeBtnLayout,
  normalizeHotkeyPos,
  b64ToBytes,
  clamp,
  classifyScreenUpdate,
  detectEnding,
  extractScreenEffects,
  extractScreenHookSfx,
  adjustTextColorForBg,
  isDosPaletteHex,
  isValidCssHexColor,
  isValidQuestUrl,
  mapUrqlStyleToCss,
  primaryScreenLoc,
  reflowSegments,
  resolveDecorRenderMode,
  resolveEffectiveGameSettings,
  resolveFontFamilyCss,
  resolveNextGame as resolveNextGameFromCatalog,
  resolveSettingRule,
  shouldShowEcho,
  shouldSkipParagraphIndent,
} from "./logic.mjs";
import {
  clearLocalSave,
  createMarksStore,
  createPlaylogClient,
  createRemoteSaver,
  createUndoStack,
  loadPrefs,
  persistLocalSave,
  readLocalSave,
  savePrefs as savePrefsStore,
} from "./storage.mjs";
import { createAssetResolver } from "./assets.mjs";
import { createLibraryController } from "./library.mjs";
import { createOverlaysController } from "./overlays.mjs";

const tg = window.Telegram?.WebApp || null;
const tgInitData = tg?.initData || "";
document.documentElement.classList.toggle("in-tg", Boolean(tgInitData));
let apiMode = false;
let webAuthUser = null;
let curQuestSha = "";
let curTurn = 0;

function isAuthed() {
  return Boolean(tgInitData || webAuthUser);
}

const params = new URLSearchParams(location.search);
const BENCH = params.get("bench") === "1";

const elTopBar = document.getElementById("top-bar");
const elTopTitle = document.getElementById("top-title");
const elStage = document.getElementById("stage");
const elLog = document.getElementById("log");
const elLibrary = document.getElementById("library");
const elFab = document.getElementById("fab");
const elFabMenu = document.getElementById("fab-menu");
const elUndoBtn = document.getElementById("undo-btn");
const elOvBtn = document.getElementById("ov-btn");
const elMuteBtn = document.getElementById("mute-btn");
const elFitBtn = document.getElementById("fit-btn");
const elEndBtn = document.getElementById("end-btn");
const elInvBtn = document.getElementById("inv-btn");
const elInvCnt = document.getElementById("inv-cnt");
const elMiTheme = document.getElementById("mi-theme");
const elMiFontReset = document.getElementById("mi-font-reset");
const elMiTopBar = document.getElementById("mi-topbar");
const elMiBar = document.getElementById("mi-bar");
const elMiAutofit = document.getElementById("mi-autofit");
const elMiFit = document.getElementById("mi-fit");
const elMiResetView = document.getElementById("mi-reset-view");
const elMiIndent = document.getElementById("mi-indent");
const elMiHotkeys = document.getElementById("mi-hotkeys");
const elMiFocusFirst = document.getElementById("mi-focus-first");
const elMiJoin = document.getElementById("mi-join");
const elMiDecorBtn = document.getElementById("mi-decor-btn");
const elMiDecor = document.getElementById("mi-decor");
const elMiScaleRow = document.getElementById("mi-scale-row");
const elMiScFit = document.getElementById("mi-sc-fit");
const elMiScFitW = document.getElementById("mi-sc-fitw");
const elMiScFitH = document.getElementById("mi-sc-fith");
const elMiSc11 = document.getElementById("mi-sc-11");
const elMiBtnLayoutBtn = document.getElementById("mi-btnlayout-btn");
const elMiBtnLayout = document.getElementById("mi-btnlayout");
const elMiClip = document.getElementById("mi-clip");
const elMiFs = document.getElementById("mi-fs");
const elBackdrop = document.getElementById("backdrop");
const elSheet = document.getElementById("sheet");
const elSheetTitle = document.getElementById("sheet-title");
const elSheetSub = document.getElementById("sheet-sub");
const elSheetBody = document.getElementById("sheet-body");
const elSheetClose = document.getElementById("sheet-close");
const elBench = document.getElementById("bench");
const elFileInput = document.getElementById("file-input");
const elDropOverlay = document.getElementById("drop-overlay");

const perf = { wasmMs: 0, fetchMs: 0, loadMs: 0, stepMs: 0, renderMs: 0, turns: 0 };
window.__playqstPerf = perf;

const marksStore = createMarksStore(undefined, {
  isApiMode: () => apiMode,
  getInitData: () => tgInitData,
  isAuthed,
  apiHeaders,
});
const getGameDoneState = (g) => marksStore.getDoneState(g);
const isGameFav = (g) => marksStore.isFav(g);
const toggleGameDone = (g) => marksStore.toggleDone(g);
const toggleGameFav = (g) => marksStore.toggleFav(g);

let overflowFitRaf = 0;

function getCurOverflowWrap() {
  return curTurnEl?.querySelector(":scope > .u-overflow-wrap") || null;
}

function resetOverflowScale(wrap, resetScroll = true) {
  const inner = wrap?.firstElementChild;
  if (!wrap || !inner) return;
  inner.style.transform = "";
  inner.style.width = "";
  wrap.style.height = "";
  if (resetScroll) wrap.scrollLeft = 0;
  wrap.classList.remove("is-fitted");
}

function applyWrapFit(wrap) {
  const inner = wrap?.firstElementChild;
  if (!wrap || !inner) return false;
  const fitted = wrap.dataset.fitted === "1";
  resetOverflowScale(wrap, fitted);
  if (!wrap.classList.contains("is-overflow")) return false;
  const avail = wrap.clientWidth;
  const need = inner.scrollWidth;
  const overflows = avail > 0 && need > avail + 2;
  if (overflows && fitted) {
    const scale = Math.max(0.25, Math.min(1, avail / need));
    wrap.scrollLeft = 0;
    inner.style.width = `${need}px`;
    inner.style.transform = `scale(${scale})`;
    wrap.style.height = `${Math.ceil(inner.scrollHeight * scale)}px`;
    wrap.classList.add("is-fitted");
  }
  return overflows;
}

let curOverflowNeedsFit = false;

function syncFitButtonUI(overflows) {
  if (typeof overflows === "boolean") curOverflowNeedsFit = overflows;
  const inGame = !libraryOpen && Boolean(sess) && Boolean(curGame);
  let available = false;
  let isOneToOne = false;
  if (inGame && canvasFitState.active) {
    available = Boolean(canvasFitState.needsFitBtn);
    isOneToOne = available && !canvasFitState.fitted;
  } else if (inGame) {
    const curWrap = getCurOverflowWrap();
    if (curWrap && curOverflowNeedsFit) {
      available = true;
      isOneToOne = !curWrap.classList.contains("is-fitted");
    }
  }
  if (elMiFit) {
    const showToggle = available && !canvasFitState.active;
    elMiFit.classList.toggle("hidden", !showToggle);
    setToggleUi(elMiFit, isOneToOne);
  }
  if (elMiResetView) {
    const showReset = inGame && canvasFitState.active;
    elMiResetView.classList.toggle("hidden", !showReset);
    setToggleUi(elMiResetView, prefs.resetView);
  }
  if (!elFitBtn) return;
  const showBtn = available && overlays.isToolsOpen();
  elFitBtn.classList.toggle("hidden", !showBtn);
  elFitBtn.classList.toggle("is-active", isOneToOne);
  elFitBtn.setAttribute("aria-pressed", isOneToOne ? "true" : "false");
  elFitBtn.title = isOneToOne ? "Вписать в экран" : "Масштаб 1:1";
}

function recalcOverflowWraps() {
  if (libraryOpen || !elLog) {
    syncFitButtonUI(false);
    return;
  }
  const curWrap = getCurOverflowWrap();
  let curOverflows = false;
  for (const w of elLog.querySelectorAll(".u-overflow-wrap.is-overflow")) {
    const ov = applyWrapFit(w);
    if (w === curWrap) curOverflows = ov;
  }
  syncFitButtonUI(curOverflows);
}

function scheduleOverflowFitCheck() {
  if (overflowFitRaf) cancelAnimationFrame(overflowFitRaf);
  overflowFitRaf = requestAnimationFrame(() => {
    overflowFitRaf = 0;
    recalcOverflowWraps();
    overlays.syncGamePillUI();
  });
}

let core = null;
let catalog = null;
let curGame = null;
let curBytes = null;
let curEnding = null;
let manualOverflow = false;
let manualDecorMode = ""; // "" | "fit" | "fit-w" | "fit-h" | "canvas" | "adaptive" | "off"
let lastSkinScaleMode = "fit"; // "fit" | "fit-w" | "fit-h" | "canvas"
let manualBtnLayout = ""; // "" | "column" | "tiles" | "grid3" | "list"
let gameHasDecorOrScene = false;
let gameHasBtnLayout = false;
let userPickedHotkeys = false;
let canvasFitState = { active: false, fitted: false, needsFitBtn: false };
const undoStack = createUndoStack(40);

function isFixedSkinMode(m) {
  return m === "fit" || m === "fit-w" || m === "fit-h" || m === "canvas";
}

function toggleFitScale() {
  if (libraryOpen || !sess) return;
  if (decorCtrl?.isCanvasActive?.()) {
    decorCtrl.toggleFit();
    manualDecorMode = decorCtrl.getMode();
    if (isFixedSkinMode(manualDecorMode)) lastSkinScaleMode = manualDecorMode;
    syncDecorMenuUI(curScreen);
    return;
  }
  const curWrap = getCurOverflowWrap();
  if (!curWrap || !curWrap.classList.contains("is-overflow")) return;
  curWrap.dataset.fitted = curWrap.classList.contains("is-fitted") ? "0" : "1";
  syncFitButtonUI(applyWrapFit(curWrap));
}

elFitBtn?.addEventListener("click", toggleFitScale);

function handleViewportResize() {
  scheduleOverflowFitCheck();
  decorCtrl?.onResize?.();
  syncAdaptiveViewport(true);
}

window.addEventListener("resize", handleViewportResize);
window.addEventListener("orientationchange", () => setTimeout(handleViewportResize, 120));
let sess = null;
let curScreen = null;
let curInv = { items: [], global_actions: [] };
let activeTimer = null;
let userPickedTheme = false;
let userPickedIndent = false;
let userPickedBottomBar = false;
let userJoinLines = null; // null = follow game/loc rule, true/false = manual toggle
let curTurnEl = null;
let curLineEl = null;
let libraryOpen = false;
let fxCtrl = null;
let fxLoadPromise = null;
let lastFxSig = "";
let audioCtrl = null;
let audioLoadPromise = null;
let hasGameAudio = false;
let decorCtrl = null;
let decorLoadPromise = null;
let lastStableViewW = 0;
let lastStableViewH = 0;
let lastSentSafeSig = "";

const assetResolver = createAssetResolver({
  getGame: () => curGame,
  getSession: () => sess,
  getQuestBytes: () => curBytes,
  isApiMode: () => apiMode,
});

const appliedUrqlCssVars = new Set();
const appliedUrqlAttrs = new Set();
const loadedFontFaces = new Map();

function syncTelegramChromeColor(bgHex) {
  if (!tg || !tgInitData || !bgHex) return;
  try {
    tg.setHeaderColor?.(bgHex);
    tg.setBackgroundColor?.(bgHex);
    tg.setBottomBarColor?.(bgHex);
  } catch {
    /* ignore old Telegram WebView */
  }
}

function urqlVarTarget(vname) {
  return (vname === "--bg" || vname === "--link" || vname === "--link-h" || vname === "--link-h-bg")
    ? document.documentElement
    : (elLog || document.documentElement);
}

function clearUrqlStyleDelta() {
  const root = document.documentElement;
  for (const vname of appliedUrqlCssVars) {
    root.style.removeProperty(vname);
    elLog?.style.removeProperty(vname);
  }
  appliedUrqlCssVars.clear();
  for (const attr of appliedUrqlAttrs) {
    root.removeAttribute(attr);
  }
  appliedUrqlAttrs.clear();
  const th = root.dataset.theme || prefs.theme;
  const info = THEMES.find((t) => t.id === th) || THEMES[0];
  if (info?.bg) syncTelegramChromeColor(info.bg);
}

function applyUrqlStyleDelta(styleObj) {
  const root = document.documentElement;
  const activeTheme = root.dataset.theme || prefs.theme;
  const hasButtonFrame = Boolean(decorCtrl?.hasButtonFrame?.());
  const hasSkinCanvas = !libraryOpen && isFixedSkinMode(getEffectiveDecorMode(curScreen));
  const { vars, attrs, bg } = mapUrqlStyleToCss(styleObj, activeTheme, { hasButtonFrame, hasSkinCanvas });

  for (const prev of Array.from(appliedUrqlCssVars)) {
    if (!Object.prototype.hasOwnProperty.call(vars, prev)) {
      root.style.removeProperty(prev);
      elLog?.style.removeProperty(prev);
      appliedUrqlCssVars.delete(prev);
    }
  }
  for (const [k, v] of Object.entries(vars)) {
    urqlVarTarget(k).style.setProperty(k, v);
    appliedUrqlCssVars.add(k);
  }

  for (const prev of Array.from(appliedUrqlAttrs)) {
    if (!Object.prototype.hasOwnProperty.call(attrs, prev)) {
      root.removeAttribute(prev);
      appliedUrqlAttrs.delete(prev);
    }
  }
  for (const [k, v] of Object.entries(attrs)) {
    root.setAttribute(k, v);
    appliedUrqlAttrs.add(k);
  }

  if (bg) {
    syncTelegramChromeColor(bg);
  } else {
    const info = THEMES.find((t) => t.id === activeTheme) || THEMES[0];
    if (info?.bg) syncTelegramChromeColor(info.bg);
  }
}

function ensureCustomFont(familyId, fileRel) {
  if (!familyId || !fileRel || loadedFontFaces.has(familyId)) return;
  if (typeof FontFace !== "function" || !document.fonts) return;
  const url = assetResolver.resolveUrl(fileRel);
  if (!url) return;
  const runSeq = startGameSeq;
  loadedFontFaces.set(familyId, null);
  try {
    const ff = new FontFace(familyId, `url("${url}")`);
    ff.load()
      .then((loaded) => {
        if (runSeq !== startGameSeq || !loadedFontFaces.has(familyId)) return;
        document.fonts.add(loaded);
        loadedFontFaces.set(familyId, loaded);
        if (!libraryOpen && sess) scheduleOverflowFitCheck();
      })
      .catch(() => {
        if (runSeq === startGameSeq) loadedFontFaces.delete(familyId);
      });
  } catch {
    loadedFontFaces.delete(familyId);
  }
}

function clearCustomFonts() {
  if (document.fonts) {
    for (const face of loadedFontFaces.values()) {
      if (face) {
        try {
          document.fonts.delete(face);
        } catch {
          /* ignore */
        }
      }
    }
  }
  loadedFontFaces.clear();
}

function stopGameAudio() {
  audioCtrl?.stopAll?.();
  hasGameAudio = false;
}

function ensureAudioController() {
  if (audioCtrl) return Promise.resolve(audioCtrl);
  if (!audioLoadPromise) {
    audioLoadPromise = import("./audio.mjs")
      .then((mod) => {
        audioCtrl = mod.createAudioController({
          resolveUrl: (rel) => assetResolver.resolveAudioUrl(rel),
          isMuted: () => Boolean(prefs.muted),
        });
        return audioCtrl;
      })
      .catch((err) => {
        audioLoadPromise = null;
        console.warn("[playqst-web] audio.mjs load failed:", err);
        return null;
      });
  }
  return audioLoadPromise;
}

function syncScreenAudio(screen, { isInitial = false } = {}) {
  const hasEvents = Array.isArray(screen?.audio) && screen.audio.length > 0;
  const hasCurMusic = Boolean(screen?.cur_music);
  if (!hasEvents && !hasCurMusic) {
    if (isInitial && audioCtrl) {
      audioCtrl.applyScreenAudio(screen, { isInitial: true });
    }
    return;
  }
  hasGameAudio = true;
  if (audioCtrl) {
    audioCtrl.applyScreenAudio(screen, { isInitial });
    syncToolsUI();
    return;
  }
  syncToolsUI();
  const runSeq = startGameSeq;
  ensureAudioController().then((ctrl) => {
    if (ctrl && !libraryOpen && runSeq === startGameSeq) {
      ctrl.applyScreenAudio(screen, { isInitial });
      syncToolsUI();
    }
  });
}

function readCurrentSafeInsets() {
  const sa = tg?.safeAreaInset;
  const csa = tg?.contentSafeAreaInset;
  return {
    top: Math.max(0, Math.round((Number(sa?.top) || 0) + (Number(csa?.top) || 0))),
    bottom: Math.max(0, Math.round((Number(sa?.bottom) || 0) + (Number(csa?.bottom) || 0))),
    left: Math.max(0, Math.round((Number(sa?.left) || 0) + (Number(csa?.left) || 0))),
    right: Math.max(0, Math.round((Number(sa?.right) || 0) + (Number(csa?.right) || 0))),
  };
}

function getEffectiveDecorMode(screen = curScreen) {
  return resolveDecorRenderMode({
    gameDecorMode: resolveSettingRule(curGame?.decorMode, screen, "auto") || "auto",
    manualDecorMode,
    screen,
  });
}

function getSceneDimsLabel(screen = curScreen) {
  const w = Number(screen?.scene?.w) > 0 ? Math.round(screen.scene.w) : 800;
  const h = Number(screen?.scene?.h) > 0 ? Math.round(screen.scene.h) : 600;
  return `${w}×${h}`;
}

function syncDecorMenuUI(screen = curScreen) {
  if (!elMiDecorBtn || !elMiDecor) return;
  const show = !libraryOpen && Boolean(sess) && gameHasDecorOrScene;
  elMiDecorBtn.classList.toggle("hidden", !show);
  if (!show) {
    elMiScaleRow?.classList.add("hidden");
    return;
  }
  const eff = getEffectiveDecorMode(screen);
  const fixedSkin = isFixedSkinMode(eff);
  const baseLbl = fixedSkin
    ? getSceneDimsLabel(screen)
    : (eff === "adaptive" ? "Адаптивный" : "Без скина");
  elMiDecor.textContent = !manualDecorMode ? `Авто (${baseLbl})` : baseLbl;

  if (elMiScaleRow) {
    elMiScaleRow.classList.toggle("hidden", !fixedSkin);
    if (fixedSkin) {
      setToggleUi(elMiScFit, eff === "fit");
      setToggleUi(elMiScFitW, eff === "fit-w");
      setToggleUi(elMiScFitH, eff === "fit-h");
      setToggleUi(elMiSc11, eff === "canvas");
    }
  }
}

function getEffectiveBtnLayout(screen = curScreen, locEff = null) {
  if (libraryOpen) return "";
  if (manualBtnLayout) return manualBtnLayout;
  const fromStyle = normalizeBtnLayout(screen?.style?.style_btnlayout);
  if (fromStyle) return fromStyle;
  const fromCat = locEff ? locEff.btnLayout : normalizeBtnLayout(resolveSettingRule(curGame?.btnLayout, screen, ""));
  return fromCat || "";
}

function syncBtnLayoutUI(screen = curScreen, locEff = null) {
  const fromStyle = normalizeBtnLayout(screen?.style?.style_btnlayout);
  const fromCat = locEff ? locEff.btnLayout : normalizeBtnLayout(resolveSettingRule(curGame?.btnLayout, screen, ""));
  if (fromStyle || fromCat) gameHasBtnLayout = true;
  const eff = getEffectiveBtnLayout(screen, locEff);
  const root = document.documentElement;
  if (!libraryOpen && eff) {
    root.setAttribute("data-urq-btnlayout", eff);
    appliedUrqlAttrs.add("data-urq-btnlayout");
  } else {
    root.removeAttribute("data-urq-btnlayout");
    appliedUrqlAttrs.delete("data-urq-btnlayout");
  }
  if (!elMiBtnLayoutBtn || !elMiBtnLayout) return;
  const show = !libraryOpen && Boolean(sess) && gameHasBtnLayout;
  elMiBtnLayoutBtn.classList.toggle("hidden", !show);
  if (!show) return;
  const info = BTN_LAYOUTS.find((b) => b.id === eff);
  const lbl = info ? info.label : "По теме";
  elMiBtnLayout.textContent = manualBtnLayout ? lbl : `Авто (${lbl})`;
}

function getEffectiveHotkeyPos(screen = curScreen, locEff = null) {
  const themeId = document.documentElement.dataset.theme || prefs.theme || "urq_dos";
  const themeDef = themeId === "jurq" ? "right" : "left";
  const stylePos = normalizeHotkeyPos(screen?.style?.style_buttons_hotkey_pos);
  const catHk = locEff ? locEff.hotkeys : null;
  const catPos = typeof catHk === "string" ? catHk : "";
  const preferredPos = (stylePos && stylePos !== "off")
    ? stylePos
    : ((catPos && catPos !== "off") ? catPos : themeDef);

  if (userPickedHotkeys) {
    return prefs.hotkeys ? preferredPos : "off";
  }
  if (screen?.ui?.num_buttons === true) return preferredPos;
  if (screen?.ui?.num_buttons === false) return "off";
  if (stylePos) return stylePos;
  if (catHk === true) return themeDef;
  if (catPos) return catPos;
  return prefs.hotkeys ? themeDef : "off";
}

function syncSessionSafeArea() {
  if (!sess || typeof sess.setSafeArea !== "function") return;
  const ins = readCurrentSafeInsets();
  const sig = `${ins.top},${ins.bottom},${ins.left},${ins.right}`;
  if (sig === lastSentSafeSig) return;
  lastSentSafeSig = sig;
  sess.setSafeArea(ins.top, ins.bottom, ins.left, ins.right);
}

function syncAdaptiveViewport(triggerOnResize = false, screenHint = curScreen) {
  if (!sess || libraryOpen) return;
  syncSessionSafeArea();
  const mode = getEffectiveDecorMode(screenHint);
  if (mode === "canvas" || mode === "fit" || mode === "fit-w" || mode === "fit-h") return;
  const w = Math.max(160, Math.round(elStage?.clientWidth || window.innerWidth || 800));
  const h = Math.max(160, Math.round(elStage?.clientHeight || window.innerHeight || 600));
  if (document.body.classList.contains("kb-open") && w === lastStableViewW) {
    return;
  }
  if (w === lastStableViewW && h === lastStableViewH) return;
  lastStableViewW = w;
  lastStableViewH = h;
  if (typeof sess.setViewport === "function") {
    const res = sess.setViewport(w, h, triggerOnResize);
    if (triggerOnResize && res?.ok && res.screen && !libraryOpen) {
      curScreen = res.screen;
      syncScreenDecors(res.screen);
    }
  }
}

function ensureDecorController() {
  if (decorCtrl) return Promise.resolve(decorCtrl);
  if (!decorLoadPromise) {
    decorLoadPromise = import("./decor.mjs")
      .then((mod) => {
        decorCtrl = mod.createDecorController({
          elStage,
          elLog,
          elLibrary,
          assetResolver,
          renderTextSegments: (targetEl, segs) => {
            renderSegmentsInto(targetEl, { segments: segs }, { allowFallback: false, autoContrast: false, inDecor: true });
          },
          onEnsureCustomFont: ensureCustomFont,
          onAction: (actionId, caption, isMenu) => {
            doStep(() => sess.action(actionId, caption), {
              echoText: isMenu ? "" : caption,
              isUserMove: !isMenu,
              isMenuOp: isMenu,
              auditType: "decor",
              actionText: caption || "",
              actionArg: actionId || "",
            });
          },
          onTick: (dtMs) => {
            if (!sess || libraryOpen || typeof sess.tick !== "function") return null;
            const res = sess.tick(dtMs);
            if (res?.ok && res.screen) {
              curScreen = res.screen;
              return res.screen;
            }
            return null;
          },
          onPointerEvent: (kind, x, y, button) => {
            if (!sess || libraryOpen || typeof sess.pointerEvent !== "function") return null;
            const res = sess.pointerEvent(kind, x, y, button);
            if (!res || !res.ok || !res.screen) return res;
            curScreen = res.screen;
            if (res.actionFired) {
              const scr = res.screen;
              const needsFullRender = Boolean(scr.text) || Boolean(scr.cleared) ||
                scr.state === "menu" || scr.state === "input" ||
                scr.state === "anykey" || scr.state === "quit";
              if (needsFullRender) {
                renderScreen(scr, { isMenuOp: scr.state === "menu" });
              } else {
                syncScreenAudio(scr, { isInitial: false });
                syncInventoryUI({ skipFitCheck: true });
              }
              if (kind === 2) {
                persistLocalSave(curGame?.id, sess);
                if (!curGame?.isLocal) {
                  const ending = detectEnding(curGame, scr);
                  scheduleRemoteSave(curGame, sess, scr, ending);
                }
              }
            }
            return res;
          },
          onFitStateChange: (st) => {
            canvasFitState = st || { active: false, fitted: false, needsFitBtn: false };
            syncFitButtonUI(false);
          },
          onButtonFrameChange: () => {
            if (!libraryOpen && curScreen?.style) {
              applyUrqlStyleDelta(curScreen.style);
            }
          },
        });
        return decorCtrl;
      })
      .catch((err) => {
        decorLoadPromise = null;
        console.warn("[playqst-web] decor.mjs load failed:", err);
        return null;
      });
  }
  return decorLoadPromise;
}

function syncScreenDecors(screen) {
  const hasNow = Boolean((Array.isArray(screen?.decors) && screen.decors.length > 0) || screen?.scene);
  if (hasNow) gameHasDecorOrScene = true;
  syncDecorMenuUI(screen);
  const mode = libraryOpen ? "off" : getEffectiveDecorMode(screen);
  if (mode === "off") {
    decorCtrl?.clear?.();
    if (!libraryOpen) {
      applyUrqlStyleDelta(screen?.style || null);
      refreshInlineTextColors();
    }
    return;
  }
  if (decorCtrl) {
    decorCtrl.render(screen, mode);
    applyUrqlStyleDelta(screen?.style || null);
    refreshInlineTextColors();
    return;
  }
  const runSeq = startGameSeq;
  ensureDecorController().then((ctrl) => {
    if (ctrl && !libraryOpen && runSeq === startGameSeq && curScreen) {
      const m = getEffectiveDecorMode(curScreen);
      if (m !== "off") ctrl.render(curScreen, m);
    }
  });
}

function clearScreenFx() {
  fxCtrl?.clearFx?.();
}

function triggerScreenFx(effects) {
  if (!Array.isArray(effects) || !effects.length) return;
  if (fxCtrl) {
    fxCtrl.triggerEffects(effects);
    return;
  }
  if (!fxLoadPromise) {
    fxLoadPromise = import("./fx.mjs")
      .then((mod) => {
        fxCtrl = mod.createFxController({
          stageEl: elStage,
          tg,
          isReducedMotion: () => Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches),
        });
        return fxCtrl;
      })
      .catch((err) => {
        fxLoadPromise = null;
        console.warn("[playqst-web] fx.mjs load failed:", err);
        return null;
      });
  }
  const runSeq = startGameSeq;
  fxLoadPromise.then((ctrl) => {
    if (ctrl && !libraryOpen && runSeq === startGameSeq) {
      ctrl.triggerEffects(effects);
    }
  });
}

function setToggleUi(el, on) {
  if (!el) return;
  const active = Boolean(on);
  el.classList.toggle("is-on", active);
  el.setAttribute("aria-pressed", active ? "true" : "false");
}

function hasGameJoinLines(game) {
  return Boolean(game && game.joinLines !== null && game.joinLines !== undefined && game.joinLines !== false);
}

function getDefaultGameJoinCols(game) {
  const raw = game?.joinLines;
  if (raw === true) return 65;
  if (typeof raw === "number" && Number.isInteger(raw) && raw >= 30 && raw <= 120) return raw;
  if (raw && typeof raw === "object") {
    const def = Array.isArray(raw) ? raw.find((x) => x && x.default !== undefined)?.default : raw.default;
    if (def === true) return 65;
    if (typeof def === "number" && Number.isInteger(def) && def >= 30 && def <= 120) return def;
    const val = Array.isArray(raw) ? raw.find((x) => typeof x?.value === "number")?.value : raw.value;
    if (typeof val === "number" && Number.isInteger(val) && val >= 30 && val <= 120) return val;
  }
  return 65;
}

function getEffectiveJoinCols(locEff) {
  if (userJoinLines === false) return 0;
  if (userJoinLines === true) return locEff?.joinLines || getDefaultGameJoinCols(curGame);
  return locEff?.joinLines || 0;
}

function syncJoinMenuUI(locEff = null) {
  if (!elMiJoin) return;
  const show = !libraryOpen && Boolean(sess) && hasGameJoinLines(curGame);
  elMiJoin.classList.toggle("hidden", !show);
  if (!show) return;
  const eff = locEff || resolveEffectiveGameSettings({
    game: curGame,
    screen: curScreen,
    prefs,
    userPickedTheme,
    userPickedIndent,
    manualOverflow,
    inLibrary: libraryOpen,
  });
  setToggleUi(elMiJoin, getEffectiveJoinCols(eff) > 0);
}

function syncFullscreenMenuUI() {
  if (!elMiFs) return;
  const supported = !tgInitData && Boolean(document.fullscreenEnabled) &&
    typeof document.documentElement?.requestFullscreen === "function";
  elMiFs.classList.toggle("hidden", !supported);
  if (!supported) return;
  setToggleUi(elMiFs, Boolean(document.fullscreenElement));
}

document.addEventListener("fullscreenchange", syncFullscreenMenuUI);

function syncTopBarTitle() {
  const inGame = !libraryOpen && Boolean(curGame) && Boolean(sess);
  document.documentElement.classList.toggle("in-game", inGame);
  document.documentElement.classList.toggle("in-library", libraryOpen);
  if (elTopBar) {
    elTopBar.title = inGame ? "Меню игры: статус, отзыв, действия" : "";
  }
  const scrTitle = inGame ? String(curScreen?.title || "").trim() : "";
  const text = inGame
    ? (scrTitle || curGame.title || "")
    : (catalog?.title || "Текстовые игры");
  if (elTopTitle) elTopTitle.textContent = text;
  document.title = inGame ? (text || "Текстовые игры") : "Текстовые игры";
}
const prefs = loadPrefs();
const savePrefs = () => savePrefsStore(prefs);
applyPrefs();

/* ===================== Настройки и удалённые сохранения ===================== */

function syncLocSettings(screen = curScreen) {
  const eff = resolveEffectiveGameSettings({
    game: curGame,
    screen,
    prefs,
    userPickedTheme,
    userPickedIndent,
    userPickedBottomBar,
    manualOverflow,
    inLibrary: libraryOpen,
  });
  if (elLog) {
    if (eff.cols) elLog.style.setProperty("--col-max", `${eff.cols}ch`);
    else elLog.style.removeProperty("--col-max");
  }
  const root = document.documentElement;
  root.classList.toggle("clip-long", Boolean(eff.clipLong));
  root.classList.toggle("text-indent", Boolean(eff.indent));
  root.classList.toggle("hide-bottombar", !libraryOpen && Boolean(eff.barHide));
  if (!libraryOpen && eff.barColor) {
    root.style.setProperty("--bar-color", eff.barColor);
    root.classList.add("has-bar-color");
  } else {
    root.style.removeProperty("--bar-color");
    root.classList.remove("has-bar-color");
  }
  setToggleUi(elMiBar, !eff.barHide);
  setToggleUi(elMiIndent, eff.indent);
  setToggleUi(elMiHotkeys, getEffectiveHotkeyPos(screen, eff) !== "off");
  syncBtnLayoutUI(screen, eff);
  syncJoinMenuUI(eff);
  return eff;
}

function applyPrefs(themeOverride = "") {
  const eff = syncLocSettings(curScreen);
  const th = themeOverride && THEMES.some((t) => t.id === themeOverride) ? themeOverride : eff.theme;
  document.documentElement.dataset.theme = th;
  document.documentElement.style.setProperty("--font-scale", String(eff.fontScale));
  document.documentElement.classList.toggle("show-topbar", Boolean(prefs.showTopBar));
  elTopBar?.setAttribute("aria-hidden", prefs.showTopBar ? "false" : "true");
  const info = THEMES.find((t) => t.id === th) || THEMES[0];
  elMiTheme.textContent = info.label;
  if (elMiFontReset) {
    const pct = Math.round((prefs.fontScale || 1) * 100);
    elMiFontReset.textContent = `${pct}%`;
    elMiFontReset.classList.toggle("is-default", pct === 100);
  }
  setToggleUi(elMiTopBar, prefs.showTopBar);
  setToggleUi(elMiAutofit, prefs.autofit);
  setToggleUi(elMiFocusFirst, prefs.focusFirstBtn);
  setToggleUi(elMiResetView, prefs.resetView);
  setToggleUi(elMiIndent, eff.indent);
  setToggleUi(elMiClip, prefs.clipLong);
  syncFullscreenMenuUI();
  if (libraryOpen) {
    syncTelegramChromeColor("#1a1c1f");
  } else {
    decorCtrl?.syncTheme?.();
    if (curScreen?.style) {
      applyUrqlStyleDelta(curScreen.style);
      syncBtnLayoutUI(curScreen, eff);
    } else if (info?.bg) {
      syncTelegramChromeColor(info.bg);
    }
    refreshInlineTextColors();
  }
  if (!libraryOpen && sess) {
    scheduleOverflowFitCheck();
  }
}

function apiHeaders(extra = {}) {
  return tgInitData ? { "x-telegram-init-data": tgInitData, ...extra } : { ...extra };
}

const playlog = createPlaylogClient({
  isApiMode: () => apiMode,
  getInitData: () => tgInitData,
  isAuthed,
  apiHeaders,
});

const remoteSaver = createRemoteSaver({
  isApiMode: () => apiMode,
  getInitData: () => tgInitData,
  isAuthed,
  getTurn: () => curTurn,
  getQuestSha: () => curQuestSha,
  getAuditRunId: () => playlog.getRunId(),
  getClientRunKey: () => playlog.getRunKey(),
  apiHeaders,
});
const flushRemoteSave = (opts) => remoteSaver.flush(opts);
const scheduleRemoteSave = (game, session, screen, ending, opts) =>
  remoteSaver.schedule(game, session, screen, ending, opts);

/* ===================== Бенчмарк HUD ===================== */

function updateBench() {
  if (!BENCH) return;
  elBench.classList.remove("hidden");
  const sa = tg?.safeAreaInset;
  const csa = tg?.contentSafeAreaInset;
  const insetInfo = (sa || csa)
    ? ` | sa:${sa?.top || 0}/${sa?.bottom || 0} csa:${csa?.top || 0}/${csa?.bottom || 0}`
    : "";
  elBench.textContent =
    `wasm ${perf.wasmMs.toFixed(1)}ms | load ${perf.loadMs.toFixed(1)}ms | ` +
    `vm ${perf.stepMs.toFixed(2)}ms | dom ${perf.renderMs.toFixed(2)}ms | #${perf.turns}${insetInfo}`;
}

/* ===================== Концовки и циклы (webapp/logic.mjs) ===================== */

const resolveNextGame = (game, ending) => resolveNextGameFromCatalog(game, ending, catalog);

/* ===================== Рендер сегментов и экрана ===================== */

function clearTimers() {
  if (activeTimer) {
    clearTimeout(activeTimer);
    activeTimer = null;
  }
}

function getEffectiveLogContrastContext(screen = curScreen) {
  const th = document.documentElement.dataset.theme || prefs.theme || "urq_dos";
  if (th === "high_contrast") return { bg: "#000000", minContrast: 7.0, enabled: true, dosOnly: false };
  const inSkinCanvas = !libraryOpen && (
    Boolean(decorCtrl?.isCanvasActive?.()) || isFixedSkinMode(getEffectiveDecorMode(screen))
  );
  if (inSkinCanvas) {
    return { bg: "", minContrast: 0, enabled: false, dosOnly: true };
  }
  if (appliedUrqlCssVars.has("--bg") && isValidCssHexColor(screen?.style?.style_colors_bgcolor)) {
    return { bg: screen.style.style_colors_bgcolor.trim(), minContrast: 4.8, enabled: false, dosOnly: true };
  }
  const info = THEMES.find((t) => t.id === th) || THEMES[0];
  return { bg: info?.bg || "#22252a", minContrast: 4.8, enabled: true, dosOnly: true };
}

function refreshInlineTextColors() {
  if (!elLog) return;
  const { bg, minContrast, enabled, dosOnly } = getEffectiveLogContrastContext();
  for (const el of elLog.querySelectorAll("[data-raw-color]")) {
    const rawFg = el.dataset.rawColor;
    if (!rawFg) continue;
    if (!enabled || (dosOnly && !isDosPaletteHex(rawFg))) {
      el.style.color = rawFg;
      continue;
    }
    const rawBg = el.dataset.rawBg;
    const effBg = (rawBg && isValidCssHexColor(rawBg)) ? rawBg : bg;
    el.style.color = adjustTextColorForBg(rawFg, effBg, minContrast);
  }
}

function buildStyledSpan(text, fmt, url, sg = null, { autoContrast = true } = {}) {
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
  if (sg && (sg.color || sg.color_token || sg.bg || sg.size || sg.size_rel || sg.font || sg.outline || sg.shadow)) {
    const span = document.createElement("span");
    const hasBg = Boolean(sg.bg && isValidCssHexColor(sg.bg));
    if (sg.color && isValidCssHexColor(sg.color)) {
      const rawFg = sg.color.trim();
      if (autoContrast) {
        const { bg, minContrast, enabled, dosOnly } = getEffectiveLogContrastContext();
        span.dataset.rawColor = rawFg;
        if (hasBg) span.dataset.rawBg = sg.bg.trim();
        if (enabled && (!dosOnly || isDosPaletteHex(rawFg))) {
          const effBg = hasBg ? sg.bg.trim() : bg;
          span.style.color = adjustTextColorForBg(rawFg, effBg, minContrast);
        } else {
          span.style.color = rawFg;
        }
      } else {
        span.style.color = rawFg;
      }
    } else if (sg.color_token === "accent" || sg.color_token === "muted" || sg.color_token === "error") {
      span.classList.add(`u-tok-${sg.color_token}`);
    }
    if (hasBg) {
      span.classList.add("u-has-bg");
      span.style.backgroundColor = sg.bg;
    }
    if (typeof sg.size === "number" && sg.size >= 8 && sg.size <= 96) {
      span.classList.add("u-sz");
      const inSkinCanvas = !libraryOpen && isFixedSkinMode(getEffectiveDecorMode(curScreen));
      span.style.fontSize = inSkinCanvas
        ? `calc(${sg.size}px * var(--font-scale))`
        : `${(sg.size / 19).toFixed(3)}em`;
    } else if (typeof sg.size_rel === "number" && Number.isFinite(sg.size_rel) && sg.size_rel !== 0) {
      span.classList.add("u-sz");
      const ratio = clamp((19 + sg.size_rel) / 19, 0.55, 2.5);
      span.style.fontSize = `${ratio.toFixed(3)}em`;
    }
    if (sg.font) {
      const rf = resolveFontFamilyCss(sg.font);
      if (rf.cssFamily) span.style.fontFamily = rf.cssFamily;
      if (rf.loadFile && rf.familyId) ensureCustomFont(rf.familyId, rf.loadFile);
    }
    if (Array.isArray(sg.outline) && sg.outline.length >= 2 && isValidCssHexColor(sg.outline[1])) {
      const ow = clamp(Number(sg.outline[0]) || 0, 0, 16);
      if (ow > 0) {
        span.style.webkitTextStroke = `${(ow * 0.5).toFixed(2)}px ${sg.outline[1]}`;
        span.style.paintOrder = "stroke fill";
      }
    }
    if (Array.isArray(sg.shadow) && sg.shadow.length >= 4 && isValidCssHexColor(sg.shadow[3])) {
      const sx = clamp(Number(sg.shadow[0]) || 0, -64, 64);
      const sy = clamp(Number(sg.shadow[1]) || 0, -64, 64);
      const sb = clamp(Number(sg.shadow[2]) || 0, 0, 16);
      span.style.textShadow = `${sx}px ${sy}px ${sb}px ${sg.shadow[3]}`;
    }
    span.appendChild(node);
    node = span;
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

function createImageEl(rel, imgRect = null, { align = "", alpha = 0 } = {}) {
  if (!rel) return null;
  const url = assetResolver.resolveUrl(rel);
  if (!url) return null;
  const img = document.createElement("img");
  img.className = "u-img";
  img.src = url;
  img.alt = "";
  let outEl = img;
  if (Array.isArray(imgRect) && imgRect.length >= 4 && imgRect[2] > 0 && imgRect[3] > 0) {
    const [ix, iy, iw, ih] = imgRect;
    const crop = document.createElement("div");
    crop.className = "u-img-crop";
    crop.style.width = `${iw}px`;
    crop.style.height = `${ih}px`;
    img.style.transform = `translate(${-ix}px,${-iy}px)`;
    crop.appendChild(img);
    outEl = crop;
  }
  if (align === "left" || align === "center" || align === "right") {
    outEl.dataset.align = align;
  }
  if (typeof alpha === "number" && alpha > 0 && alpha < 255) {
    outEl.style.opacity = (alpha / 255).toFixed(3);
  }
  return outEl;
}

function renderSegmentsInto(container, screen, { allowFallback = true, joinLines = 0, autoContrast = true, inDecor = false } = {}) {
  const hasSegs = Array.isArray(screen?.segments) && screen.segments.length > 0;
  let segs = null;
  if (hasSegs) {
    segs = screen.segments;
  } else if (allowFallback) {
    const txt = String(screen?.text || screen?.location_text || "");
    if (txt) segs = [{ text: txt, is_link: false, link_index: -1, fmt: 0 }];
  }
  if (!segs || !segs.length) return 0;
  if (joinLines > 0) segs = reflowSegments(segs, joinLines);

  const savedLogLineEl = inDecor ? curLineEl : null;
  if (inDecor) curLineEl = null;
  let curLinkEl = null;
  let curLinkIdx = -1;
  let inlineImages = 0;

  const ensureLine = (align) => {
    if (!curLineEl || curLineEl.parentNode !== container) {
      curLineEl = document.createElement("div");
      curLineEl.className = "u-line";
      container.appendChild(curLineEl);
    }
    if (align && !curLineEl.dataset.align) curLineEl.dataset.align = align;
    return curLineEl;
  };

  const syncLineIndentClass = (ln) => {
    if (!ln || ln.classList.contains("u-line-blank")) return;
    ln.classList.toggle("u-line-no-indent", shouldSkipParagraphIndent(ln.textContent || ""));
  };

  const emitNewline = () => {
    curLinkEl = null;
    curLinkIdx = -1;
    if (!curLineEl || curLineEl.parentNode !== container) {
      const blank = document.createElement("div");
      blank.className = "u-line u-line-blank";
      blank.appendChild(document.createElement("br"));
      container.appendChild(blank);
    } else {
      syncLineIndentClass(curLineEl);
      curLineEl = null;
    }
  };

  for (const sg of segs) {
    if (sg.image) {
      curLinkEl = null;
      curLinkIdx = -1;
      syncLineIndentClass(curLineEl);
      curLineEl = null;
      const img = createImageEl(sg.image, sg.img_rect || null, {
        align: sg.align || "",
        alpha: Number(sg.alpha) || 0,
      });
      if (img) {
        container.appendChild(img);
        inlineImages++;
      }
      continue;
    }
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
      let restChunk = chunk;
      if (!lineEl.dataset.hasContent) {
        const wsMatch = /^[ \t\u00A0]+/.exec(chunk);
        if (wsMatch) {
          const ws = document.createElement("span");
          ws.className = "u-lead-ws";
          ws.appendChild(buildStyledSpan(wsMatch[0], Number(sg.fmt) || 0, "", sg, { autoContrast: false }));
          lineEl.appendChild(ws);
          restChunk = chunk.slice(wsMatch[0].length);
        }
        if (restChunk) lineEl.dataset.hasContent = "1";
      }
      if (!restChunk) continue;
      const styled = buildStyledSpan(restChunk, Number(sg.fmt) || 0, isLink ? "" : sg.url, sg, { autoContrast });
      if (isLink) {
        lineEl.classList.add("u-has-links");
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
              echoText: (isMenuLink || inDecor) ? "" : label,
              isUserMove: !isMenuLink,
              isMenuOp: isMenuLink,
              auditType: inDecor ? "decor" : "link",
              actionText: label,
              actionArg: actionId,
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
  syncLineIndentClass(curLineEl);
  if (inDecor) curLineEl = savedLogLineEl;
  return inlineImages;
}

function removeActiveControls() {
  for (const old of elLog.querySelectorAll(".u-choices, .u-input-row, .u-pause, .u-anykey")) {
    old.remove();
  }
  const ae = document.activeElement;
  if (!ae || (ae.tagName !== "INPUT" && ae.tagName !== "TEXTAREA")) {
    document.body.classList.remove("kb-open");
  }
}

function freezeOldInteractive(keepScreen = null) {
  removeActiveControls();
  const activeAids = keepScreen
    ? new Set(
      (keepScreen.links || [])
        .filter((l) => l && !l.is_phantom && l.action_id)
        .map((l) => String(l.action_id))
    )
    : null;
  for (const lnk of elLog.querySelectorAll(".u-link")) {
    if (activeAids && lnk.dataset.aid && activeAids.has(lnk.dataset.aid)) continue;
    const span = document.createElement("span");
    span.className = "u-link-old";
    span.innerHTML = lnk.innerHTML;
    lnk.replaceWith(span);
  }
}

function renderImagesInto(container, screen, beforeNode = null) {
  const imgs = Array.isArray(screen?.images) ? screen.images : [];
  if (!imgs.length || !curBytes) return;
  for (const rel of imgs) {
    const img = createImageEl(rel);
    if (!img) continue;
    if (beforeNode && beforeNode.parentNode === container) {
      container.insertBefore(img, beforeNode);
    } else {
      container.appendChild(img);
    }
  }
}

function syncToolsUI() {
  const inGame = !libraryOpen && Boolean(sess) && Boolean(curGame);
  const open = inGame && overlays.isToolsOpen();
  if (elUndoBtn) {
    elUndoBtn.classList.toggle("hidden", !open);
    elUndoBtn.disabled = !undoStack.canUndo();
  }
  if (elOvBtn) {
    const curWrap = getCurOverflowWrap();
    const ovOn = Boolean(curWrap?.classList.contains("is-overflow")) || manualOverflow;
    elOvBtn.classList.toggle("hidden", !open);
    elOvBtn.classList.toggle("is-active", ovOn);
    elOvBtn.setAttribute("aria-pressed", ovOn ? "true" : "false");
  }
  if (elMuteBtn) {
    const muted = Boolean(prefs.muted);
    elMuteBtn.classList.toggle("hidden", !(inGame && (open || hasGameAudio)));
    elMuteBtn.classList.toggle("is-muted", muted);
    elMuteBtn.setAttribute("aria-pressed", muted ? "true" : "false");
    elMuteBtn.title = muted ? "Включить звук" : "Выключить звук";
  }
  syncFitButtonUI();
}

function syncInventoryUI({ skipFitCheck = false } = {}) {
  if (libraryOpen || !sess) {
    curEnding = null;
    elFitBtn?.classList.add("hidden");
    overlays.syncGamePillUI();
    syncToolsUI();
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
  overlays.onEndingTransition(prevEnd, isEnd);
  const canInv = curScreen?.state === "end" || (curScreen?.state === "pause" && curScreen?.inventory_enabled !== false);
  const showInv = hasAny && canInv && !isEnd;
  elInvBtn.classList.toggle("hidden", !showInv);
  elInvCnt.textContent = count > 0 ? String(count) : "";
  const invLbl = String(curScreen?.ui?.inv_name || "").trim() || "Инвентарь";
  elInvBtn.title = invLbl;
  elInvBtn.setAttribute("aria-label", invLbl);
  syncToolsUI();
  if (!skipFitCheck) {
    scheduleOverflowFitCheck();
  }
}

function renderScreen(screen, { echoText = "", isInitial = false, isPauseTick = false, isMenuOp = false } = {}) {
  const t0 = performance.now();
  clearTimers();
  const prevScreen = curScreen;
  curScreen = screen;
  if (!libraryOpen) {
    applyUrqlStyleDelta(screen?.style || null);
  }

  const { cleared, hasNewText, isNoTextLocal, sameLocation, keepActiveLinks } = classifyScreenUpdate(prevScreen, screen, { isInitial });
  const sameFlow = !isInitial && !cleared && (isPauseTick || isMenuOp || sameLocation) && Boolean(curTurnEl && curTurnEl.parentNode === elLog);
  const prevPauseFitted = isPauseTick && (getCurOverflowWrap()?.dataset.fitted === "1");

  if (cleared || isInitial) {
    elLog.innerHTML = "";
    clearScreenFx();
    curTurnEl = null;
    curLineEl = null;
  } else if (sameFlow) {
    removeActiveControls();
  } else {
    freezeOldInteractive(keepActiveLinks ? screen : null);
    if (echoText) {
      const prevTurn = elLog.lastElementChild;
      const echo = document.createElement("div");
      echo.className = "u-echo";
      echo.textContent = echoText;
      if (prevTurn) prevTurn.appendChild(echo);
      else elLog.appendChild(echo);
    }
    curTurnEl = null;
    curLineEl = null;
  }

  const locEff = syncLocSettings(screen);
  const locAutofit = locEff.locAutofit;
  const locOverflow = locEff.locOverflow;
  if (!sameFlow) {
    overlays.resetEndingNotice();
  }

  if (!curTurnEl) {
    curTurnEl = document.createElement("div");
    curTurnEl.className = "u-turn";
    elLog.appendChild(curTurnEl);
  }

  const turnEl = curTurnEl;
  const shouldEmitSegments = !isNoTextLocal && (!sameFlow || hasNewText);
  let wrap = turnEl.querySelector(":scope > .u-overflow-wrap");
  if (!wrap) {
    wrap = document.createElement("div");
    wrap.className = "u-overflow-wrap";
    const inner = document.createElement("div");
    inner.className = "u-overflow-inner";
    wrap.appendChild(inner);
    turnEl.appendChild(wrap);
    const initFitted = isPauseTick ? prevPauseFitted : Boolean(locEff.autofit);
    wrap.dataset.fitted = initFitted ? "1" : "0";
  }
  if (locOverflow) wrap.dataset.locOverflow = "1";
  if (locAutofit) wrap.dataset.locAutofit = "1";
  const isOv = manualOverflow || wrap.dataset.locOverflow === "1" || wrap.dataset.locAutofit === "1";
  wrap.classList.toggle("is-overflow", isOv);
  const textTarget = wrap.firstElementChild;

  const joinCols = !isOv ? getEffectiveJoinCols(locEff) : 0;
  let inlineImages = 0;
  if (shouldEmitSegments) {
    inlineImages = renderSegmentsInto(textTarget, screen, { allowFallback: !sameFlow, joinLines: joinCols });
  }
  if (!isMenuOp && !isNoTextLocal && inlineImages === 0) {
    renderImagesInto(turnEl, screen, wrap);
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
        auditType: "input",
        actionText: val,
        actionArg: val,
      });
    });
    turnEl.appendChild(row);
    curLineEl = null;
    if (!libraryOpen && !overlays.getSheetKind()) {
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
    btn.addEventListener("click", () =>
      doStep(() => sess.anykey(13), { isPauseTick: false, isUserMove: false, auditType: "anykey", actionArg: "13" })
    );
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
      const effBtnAlign = screen?.ui?.btn_align || locEff.btnAlign || "";
      const effBtnTxtAlign = screen?.ui?.btn_txt_align || locEff.btnTxtAlign || "";
      if (effBtnAlign) box.dataset.align = effBtnAlign;
      if (effBtnTxtAlign) box.dataset.txtAlign = effBtnTxtAlign;
      const hotkeyPos = getEffectiveHotkeyPos(screen, locEff);
      const showNums = hotkeyPos !== "off";
      if (showNums) box.dataset.hotkeyPos = hotkeyPos;
      const setFocusedBtn = (target) => {
        for (const x of box.querySelectorAll(".u-btn.is-focused")) {
          if (x !== target) x.classList.remove("is-focused");
        }
        if (target) target.classList.add("is-focused");
      };
      btns.forEach((b, idx) => {
        const isMenuBtn = Boolean(b.is_menu);
        const el = document.createElement("button");
        el.className = ((idx === 0 && prefs.focusFirstBtn) ? "u-btn is-focused" : "u-btn") + (isMenuBtn ? " is-menu-btn" : "");
        el.type = "button";
        el.dataset.idx = String(idx);
        const lbl = document.createElement("span");
        lbl.className = "u-btn-lbl";
        lbl.textContent = b.text;
        if (showNums && idx < 9) {
          const k = document.createElement("span");
          k.className = "u-btn-key";
          k.textContent = String(idx + 1);
          el.append(k, lbl);
        } else {
          el.appendChild(lbl);
        }
        el.addEventListener("pointerenter", () => setFocusedBtn(el));
        el.addEventListener("pointerleave", () => {
          if (!prefs.focusFirstBtn && document.activeElement !== el) {
            el.classList.remove("is-focused");
          }
        });
        el.addEventListener("focus", () => setFocusedBtn(el));
        el.addEventListener("click", () =>
          doStep(() => sess.action(b.action_id, b.text), {
            echoText: isMenuBtn ? "" : b.text,
            isUserMove: !isMenuBtn,
            isMenuOp: isMenuBtn,
            auditType: "btn",
            actionText: b.text || "",
            actionArg: b.action_id || "",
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

  if (!sameFlow || shouldEmitSegments) {
    syncFitButtonUI(applyWrapFit(wrap));
  }
  if (!isMenuOp) {
    const fxList = extractScreenEffects(curGame, screen);
    const hookSfx = extractScreenHookSfx(curGame, screen);
    const fxSig = (fxList.length || hookSfx.length)
      ? `${fxList.map((e) => e.name).join(",")}|${hookSfx.map((s) => s.file).join(",")}@${primaryScreenLoc(screen).toLowerCase()}#${curTurn}`
      : "";
    let playHookSfx = false;
    if (isInitial) {
      lastFxSig = fxSig;
    } else if (fxSig && fxSig !== lastFxSig) {
      lastFxSig = fxSig;
      if (fxList.length) triggerScreenFx(fxList);
      if (hookSfx.length) playHookSfx = true;
    } else if (!fxSig) {
      lastFxSig = "";
    }
    const audioScreen = playHookSfx
      ? { ...screen, audio: [...(Array.isArray(screen?.audio) ? screen.audio : []), ...hookSfx] }
      : screen;
    syncScreenAudio(audioScreen, { isInitial });
  }
  if (!libraryOpen) {
    syncTopBarTitle();
    syncScreenDecors(screen);
  }
  syncInventoryUI({ skipFitCheck: true });

  if (!libraryOpen) {
    const inCanvas = Boolean(decorCtrl?.isCanvasActive?.());
    if (inCanvas && cleared && !isInitial && !isPauseTick && !isMenuOp && prefs.resetView) {
      decorCtrl.resetView();
    }
    const scrollTarget = inCanvas ? elLog : elStage;
    if (cleared || isInitial) {
      if (!isPauseTick || !overlays.getSheetKind()) scrollTarget.scrollTop = 0;
    } else if (!sameFlow && (hasNewText || (Array.isArray(screen?.segments) && screen.segments.length > 0) || btns.length > 0 || st === "input" || st === "anykey")) {
      if (inCanvas) {
        if (typeof elLog.scrollTo === "function") {
          elLog.scrollTo({ top: turnEl.offsetTop, behavior: "smooth" });
        } else {
          elLog.scrollTop = turnEl.offsetTop;
        }
      } else {
        turnEl.scrollIntoView({ behavior: "smooth", block: "start" });
      }
    }
  }
  overlays.syncGamePillUI();
  requestAnimationFrame(() => overlays.syncGamePillUI());

  perf.renderMs = performance.now() - t0;
  perf.turns++;
  updateBench();
}

function listManualSlots() {
  const out = [];
  for (let slot = 1; slot <= 7; ++slot) {
    const bytes = sess?.getSlot?.(slot);
    if (bytes && bytes.length) {
      let desc = "";
      try {
        desc = String(sess.peekSaveInfo?.(bytes)?.description || "").trim();
      } catch {
        /* ignore */
      }
      out.push({ slot, occupied: true, desc: desc || "Сохранено" });
    } else {
      out.push({ slot, occupied: false, desc: "" });
    }
  }
  return out;
}

function saveManualSlot(slot) {
  if (!sess || !curGame || libraryOpen) return false;
  const loc = primaryScreenLoc(curScreen);
  const desc = [loc ? `:${loc}` : "", curTurn ? `ход ${curTurn}` : ""].filter(Boolean).join(" · ") || "Сохранение";
  const bytes = sess.saveState(desc);
  if (!bytes || !bytes.length) return false;
  sess.setSlot(slot, bytes);
  persistLocalSave(curGame.id, sess);
  if (!curGame.isLocal) {
    scheduleRemoteSave(curGame, sess, curScreen, curEnding, {
      immediate: true,
      extraSlots: { [slot]: bytes },
    });
  }
  return true;
}

function loadManualSlot(slot) {
  if (!sess || !curGame || libraryOpen) return false;
  const bytes = sess.getSlot?.(slot);
  if (!bytes || !bytes.length) return false;
  if (curScreen) {
    const curState = sess.saveState("");
    if (curState && curState.length) {
      undoStack.push({ state: curState, turn: curTurn, loc: primaryScreenLoc(curScreen) });
    }
  }
  clearTimers();
  const locFrom = primaryScreenLoc(curScreen);
  const restored = sess.loadState(bytes, true);
  if (!restored || !restored.ok || !restored.screen) {
    syncToolsUI();
    return false;
  }
  const locTo = primaryScreenLoc(restored.screen);
  const ending = detectEnding(curGame, restored.screen);
  if (!curGame.isLocal) {
    playlog.recordEvent({
      eventType: "slot_load",
      turn: curTurn,
      locFrom,
      locTo,
      visitedLocs: Array.isArray(restored.screen.visited_locs) ? restored.screen.visited_locs : [],
      actionArg: String(slot),
      vmState: restored.screen.state || "",
      endingKind: ending?.source || "",
      endingLoc: ending?.label || (ending ? locTo : ""),
    });
  }
  persistLocalSave(curGame.id, sess);
  if (!curGame.isLocal) {
    scheduleRemoteSave(curGame, sess, restored.screen, ending, { immediate: true });
  }
  renderScreen(restored.screen, { isInitial: true });
  syncToolsUI();
  return true;
}

function openSlotsMenu() {
  if (!sess || !curGame || libraryOpen) return;
  overlays.openSlotsSheet({
    listSlots: listManualSlots,
    onSaveSlot: saveManualSlot,
    onLoadSlot: loadManualSlot,
  });
}

async function refreshCatalogAfterAuth() {
  if (!apiMode) return;
  try {
    const r = await fetch("./api/catalog", { headers: apiHeaders() });
    if (!r.ok) return;
    catalog = await r.json();
    webAuthUser = catalog?.authUser || null;
    if (isAuthed()) {
      marksStore.syncFromCatalog(catalog?.marks || {});
    }
    if (libraryOpen) renderLibrary();
  } catch {
    /* ignore */
  }
}

let prefetchedBotLogin = null; // { promise, data, expiresAt }
let cachedTgWidgetHost = null;
let cachedTgWidgetBox = null;
let cachedTgWidgetBot = "";

function getAuthBotUsername() {
  return String(catalog?.botUsername || "playqst_bot").replace(/^@/, "");
}

function ensureTgWidgetBox() {
  if (!apiMode || tgInitData) return null;
  const botUser = getAuthBotUsername();
  if (cachedTgWidgetBox && cachedTgWidgetBot === botUser) return cachedTgWidgetBox;
  if (!cachedTgWidgetHost) {
    cachedTgWidgetHost = document.createElement("div");
    cachedTgWidgetHost.className = "tg-widget-cache";
    cachedTgWidgetHost.setAttribute("aria-hidden", "true");
    document.body.appendChild(cachedTgWidgetHost);
  }
  cachedTgWidgetHost.innerHTML = "";
  const box = document.createElement("div");
  box.className = "tg-login-box";
  const authCallbackUrl = new URL("./api/auth/telegram-callback", location.href).href;
  const sc = document.createElement("script");
  sc.async = true;
  sc.src = "https://telegram.org/js/telegram-widget.js?22";
  sc.setAttribute("data-telegram-login", botUser);
  sc.setAttribute("data-size", "medium");
  sc.setAttribute("data-radius", "8");
  sc.setAttribute("data-auth-url", authCallbackUrl);
  sc.setAttribute("data-request-access", "write");
  box.appendChild(sc);
  cachedTgWidgetHost.appendChild(box);
  cachedTgWidgetBox = box;
  cachedTgWidgetBot = botUser;
  return box;
}

function prefetchBotLogin() {
  if (!apiMode || tgInitData || webAuthUser) return null;
  if (prefetchedBotLogin && Date.now() < prefetchedBotLogin.expiresAt) {
    return prefetchedBotLogin;
  }
  const rec = { promise: null, data: null, expiresAt: Date.now() + 3 * 60 * 1000 };
  rec.promise = fetch("./api/auth/bot-start", {
    method: "POST",
    headers: apiHeaders(),
  })
    .then((r) => r.json().then((d) => ({ ok: r.ok, d })))
    .then(({ ok, d }) => {
      if (!ok || !d?.ok || !d.token || !d.secret || !d.botUrl) {
        throw new Error(d?.error || "Не удалось подготовить вход");
      }
      rec.data = d;
      return d;
    })
    .catch((err) => {
      if (prefetchedBotLogin === rec) prefetchedBotLogin = null;
      throw err;
    });
  prefetchedBotLogin = rec;
  return rec;
}

function prefetchTelegramAuth() {
  if (!apiMode || tgInitData || webAuthUser) return;
  ensureTgWidgetBox();
  prefetchBotLogin();
}

function openTelegramAuthSheet() {
  if (!apiMode || tgInitData) return;
  const frag = document.createDocumentFragment();
  if (webAuthUser) {
    const name = [webAuthUser.first_name, webAuthUser.username ? `(@${webAuthUser.username})` : ""]
      .filter(Boolean)
      .join(" ") || `ID ${webAuthUser.id}`;
    const p = document.createElement("p");
    p.className = "u-end-msg";
    p.textContent = `Вы вошли как ${name}. Сохранения, слоты, отметки и отзывы синхронизируются с Telegram-ботом.`;
    const bOut = document.createElement("button");
    bOut.type = "button";
    bOut.className = "u-btn u-btn-block";
    bOut.textContent = "Выйти";
    bOut.addEventListener("click", async () => {
      bOut.disabled = true;
      try {
        await fetch("./api/auth/logout", { method: "POST", headers: apiHeaders() });
      } catch {
        /* ignore */
      }
      webAuthUser = null;
      prefetchedBotLogin = null;
      closeSheet();
      await refreshCatalogAfterAuth();
    });
    frag.append(p, bOut);
    overlays.openSheet("Аккаунт Telegram", frag, null, "auth");
    return;
  }

  const botUser = getAuthBotUsername();
  const p = document.createElement("p");
  p.className = "u-end-msg";
  p.textContent = "Нажмите кнопку ниже, затем «Запустить» в Telegram-боте — без ввода номера телефона. Сохранения, слоты, отметки и отзывы сразу синхронизируются.";

  const botBtn = document.createElement("a");
  botBtn.className = "u-btn tg-login-btn";
  botBtn.target = "_blank";
  botBtn.rel = "noopener noreferrer";
  const tgPlaneSvg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  tgPlaneSvg.setAttribute("viewBox", "0 0 24 24");
  tgPlaneSvg.setAttribute("width", "16");
  tgPlaneSvg.setAttribute("height", "16");
  tgPlaneSvg.setAttribute("fill", "currentColor");
  tgPlaneSvg.setAttribute("aria-hidden", "true");
  const tgPlanePath = document.createElementNS("http://www.w3.org/2000/svg", "path");
  tgPlanePath.setAttribute("d", "M21.2 4.6L2.6 11.8c-1.2.5-1.2 1.2-.2 1.5l4.8 1.5 11.1-7c.5-.3 1-.1.6.2l-9 8.1-.3 4.9c.5 0 .7-.2 1-.5l2.4-2.3 4.9 3.6c.9.5 1.6.2 1.8-.8l3.2-15.1c.3-1.3-.5-1.9-1.9-1.3z");
  tgPlaneSvg.appendChild(tgPlanePath);
  const botBtnLbl = document.createElement("span");
  botBtnLbl.textContent = `Войти через @${botUser}`;
  botBtn.append(tgPlaneSvg, botBtnLbl);

  const st = document.createElement("div");
  st.className = "fb-status";

  let closed = false;
  let pollTimer = null;
  let pollBusy = false;
  let loginTok = "";
  let loginSecret = "";

  const widgetBox = ensureTgWidgetBox();

  const stopPolling = () => {
    closed = true;
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    window.removeEventListener("focus", onReturnFocus);
    document.removeEventListener("visibilitychange", onReturnVis);
    if (widgetBox && cachedTgWidgetHost && widgetBox.parentNode !== cachedTgWidgetHost) {
      cachedTgWidgetHost.appendChild(widgetBox);
    }
  };

  async function pollOnce() {
    if (closed || pollBusy || !loginTok || !loginSecret) return;
    pollBusy = true;
    try {
      const res = await fetch("./api/auth/bot-poll", {
        method: "POST",
        headers: apiHeaders({ "content-type": "application/json" }),
        body: JSON.stringify({ token: loginTok, secret: loginSecret }),
      });
      const data = await res.json().catch(() => null);
      if (closed || !res.ok || !data?.ok) return;
      if (data.status === "ok") {
        stopPolling();
        webAuthUser = data.user || null;
        prefetchedBotLogin = null;
        closeSheet();
        await refreshCatalogAfterAuth();
      } else if (data.status === "expired" || data.status === "invalid") {
        stopPolling();
        prefetchedBotLogin = null;
        st.textContent = "Ссылка для входа устарела — закройте окно и нажмите «Войти» снова.";
        st.className = "fb-status is-err";
      }
    } catch {
      /* retry on next tick */
    } finally {
      pollBusy = false;
    }
  }

  function onReturnFocus() {
    void pollOnce();
  }
  function onReturnVis() {
    if (document.visibilityState === "visible") void pollOnce();
  }

  function beginPolling() {
    if (closed || pollTimer || !loginTok) return;
    prefetchedBotLogin = null;
    st.textContent = `Жду нажатия «Запустить» в @${botUser}…`;
    st.className = "fb-status";
    pollTimer = setInterval(() => void pollOnce(), 1500);
    window.addEventListener("focus", onReturnFocus);
    document.addEventListener("visibilitychange", onReturnVis);
  }

  botBtn.addEventListener("click", (ev) => {
    if (!loginTok || !botBtn.getAttribute("href")) {
      ev.preventDefault();
      return;
    }
    beginPolling();
  });

  const applyLoginData = (d) => {
    loginTok = d.token;
    loginSecret = d.secret;
    botBtn.href = d.botUrl;
    botBtn.classList.remove("is-disabled");
    botBtn.removeAttribute("aria-disabled");
  };

  const loginRec = prefetchBotLogin();
  if (loginRec?.data) {
    applyLoginData(loginRec.data);
  } else if (loginRec?.promise) {
    botBtn.classList.add("is-disabled");
    botBtn.setAttribute("aria-disabled", "true");
    loginRec.promise
      .then((d) => {
        if (!closed) applyLoginData(d);
      })
      .catch((err) => {
        if (closed) return;
        st.textContent = err?.message || "Ошибка подключения к серверу";
        st.className = "fb-status is-err";
      });
  }

  const sep = document.createElement("div");
  sep.className = "tg-auth-sep";
  sep.textContent = "или по номеру телефона";

  try {
    sessionStorage.setItem("playqst_auth_ret", curGame && !curGame.isLocal ? curGame.id : "");
  } catch {
    /* ignore */
  }

  frag.append(p, botBtn, st, sep);
  if (widgetBox) frag.appendChild(widgetBox);
  overlays.openSheet("Вход через Telegram", frag, stopPolling, "auth");
}

function performUndo() {
  if (!sess || !curGame || libraryOpen || !undoStack.canUndo()) return false;
  const sk = overlays.getSheetKind();
  if (sk === "menu" || sk === "inv" || sk === "endmenu" || sk === "slots") {
    overlays.closeSheet();
  }
  clearTimers();
  const snap = undoStack.pop();
  if (!snap) return false;
  const locFrom = primaryScreenLoc(curScreen);
  const restored = sess.loadState(snap.state, true);
  if (!restored || !restored.ok || !restored.screen) {
    syncToolsUI();
    return false;
  }
  curTurn = snap.turn;
  const locTo = primaryScreenLoc(restored.screen);
  const ending = detectEnding(curGame, restored.screen);
  playlog.recordEvent({
    eventType: "undo",
    turn: curTurn,
    locFrom,
    locTo,
    visitedLocs: Array.isArray(restored.screen.visited_locs) ? restored.screen.visited_locs : [],
    vmState: restored.screen.state || "",
    endingKind: ending?.source || "",
    endingLoc: ending?.label || (ending ? locTo : ""),
  });
  persistLocalSave(curGame.id, sess);
  scheduleRemoteSave(curGame, sess, restored.screen, ending);
  renderScreen(restored.screen, { isInitial: true });
  syncToolsUI();
  return true;
}

function doStep(fn, optsOrEcho = "") {
  if (!sess) return;
  const opts = typeof optsOrEcho === "string" ? { echoText: optsOrEcho, isUserMove: true } : (optsOrEcho || {});
  const isPauseTick = Boolean(opts.isPauseTick);
  const isMenuOp = Boolean(opts.isMenuOp);
  const isUserMove = Boolean(opts.isUserMove);

  // Системные меню/листы не зависят от игровых пауз и cls
  const sk = overlays.getSheetKind();
  if (!isPauseTick && (sk === "menu" || sk === "inv")) {
    overlays.closeSheet();
  }
  clearTimers();
  const locFrom = primaryScreenLoc(curScreen);
  const undoSnap = (!isPauseTick && !isMenuOp && isUserMove && curScreen)
    ? { state: sess.saveState(""), turn: curTurn, loc: locFrom }
    : null;
  const t0 = performance.now();
  const res = fn(sess);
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
  if (undoSnap && undoSnap.state && undoSnap.state.length) {
    undoStack.push(undoSnap);
  }

  const ending = detectEnding(curGame, res.screen);
  const hasDirtySlots = sess.getDirtySlots().length > 0;
  const shouldSave = !isPauseTick && !isMenuOp && (isUserMove || Boolean(ending) || hasDirtySlots);
  const nextTurn = shouldSave ? curTurn + 1 : curTurn;
  const vmErr = Array.isArray(res.screen.errors) && res.screen.errors.length > 0
    ? res.screen.errors.join(" | ")
    : "";
  const locTo = primaryScreenLoc(res.screen);
  let thinkMs = 0;
  if ((!isPauseTick && opts.auditType) || Boolean(ending) || Boolean(vmErr)) {
    thinkMs = playlog.recordEvent({
      eventType: opts.auditType || (isPauseTick ? "pause" : "step"),
      turn: nextTurn,
      locFrom,
      locTo,
      visitedLocs: Array.isArray(res.screen.visited_locs) ? res.screen.visited_locs : [],
      actionText: opts.actionText !== undefined ? opts.actionText : (opts.echoText || ""),
      actionArg: opts.actionArg !== undefined ? String(opts.actionArg) : "",
      vmState: res.screen.state || "",
      vmError: vmErr,
      endingKind: ending?.source || "",
      endingLoc: ending?.label || (ending ? locTo : ""),
      latencyMs: perf.stepMs,
      immediate: Boolean(ending || vmErr),
    });
  }
  if (shouldSave) {
    curTurn = nextTurn;
    if (ending && curGame) curGame.completed = true;
    const postSaved = { state: sess.saveState(""), gss: sess.saveGss() };
    persistLocalSave(curGame?.id, sess, undefined, postSaved);
    if (!curGame?.isLocal) {
      scheduleRemoteSave(curGame, sess, res.screen, ending, {
        immediate: Boolean(ending || hasDirtySlots),
        deltaPlayMs: thinkMs,
        preSaved: postSaved,
      });
    }
  }
  const allowEcho = Boolean(opts.echoText) && shouldShowEcho(curGame, curScreen, opts.auditType || "btn");
  renderScreen(res.screen, {
    echoText: allowEcho ? opts.echoText : "",
    isPauseTick,
    isMenuOp,
  });
}

/* ===================== Оверлеи, пилюля и меню (webapp/overlays.mjs) ===================== */

function buildViewUrl(game = null) {
  const nextUrl = new URL(location.href);
  if (!game || game.isLocal) nextUrl.searchParams.delete("game");
  else nextUrl.searchParams.set("game", game.id);
  return nextUrl;
}

function syncBrowserHistory(view, game = null, { push = false } = {}) {
  if (tgInitData || typeof history === "undefined") return;
  try {
    const nextUrl = buildViewUrl(view === "game" ? game : null);
    if (view === "game") {
      const state = {
        playqstView: "game",
        gameId: game?.isLocal ? "" : (game?.id || ""),
        fromLibrary: Boolean(history.state?.fromLibrary || push),
      };
      if (push && history.state?.playqstView !== "game") {
        history.pushState(state, "", nextUrl);
      } else {
        history.replaceState(state, "", nextUrl);
      }
    } else {
      history.replaceState({ playqstView: "library" }, "", nextUrl);
    }
  } catch {
    /* ignore */
  }
}

function syncBackButton() {
  if (!tg || !tgInitData) return;
  const needBack = Boolean(overlays.getSheetKind()) || (!libraryOpen && Boolean(curGame));
  if (needBack) tg.BackButton?.show?.();
  else tg.BackButton?.hide?.();
}

const overlays = createOverlaysController({
  elTopBar,
  elStage,
  elLog,
  elBackdrop,
  elSheet,
  elSheetTitle,
  elSheetSub,
  elSheetBody,
  elSheetClose,
  elFab,
  elFabMenu,
  elMiClip,
  elEndBtn,
  elInvBtn,
  tg,
  tgInitData,
  isApiMode: () => apiMode,
  isAuthed,
  apiHeaders,
  getCurGame: () => curGame,
  getCurScreen: () => curScreen,
  getCurInv: () => curInv,
  getCurEnding: () => curEnding,
  getCurTurn: () => curTurn,
  getCurQuestSha: () => curQuestSha,
  getClientRunKey: () => playlog.getRunKey(),
  onEnsureCustomFont: ensureCustomFont,
  hasSession: () => Boolean(sess),
  isLibraryOpen: () => libraryOpen,
  getScrollTarget: () => (decorCtrl?.isCanvasActive?.() ? elLog : elStage),
  getPrefs: () => prefs,
  onThemeCycle: () => {
    userPickedTheme = true;
    const cur = document.documentElement.dataset.theme;
    const idx = THEMES.findIndex((t) => t.id === cur);
    prefs.theme = THEMES[(idx + 1) % THEMES.length].id;
    savePrefs();
    applyPrefs();
  },
  onFontDelta: (delta) => {
    prefs.fontScale = clamp(Math.round((prefs.fontScale + delta) * 10) / 10, 0.5, 3);
    savePrefs();
    applyPrefs(document.documentElement.dataset.theme);
  },
  onFontReset: () => {
    prefs.fontScale = 1;
    savePrefs();
    applyPrefs(document.documentElement.dataset.theme);
  },
  onToggleTopBar: () => {
    prefs.showTopBar = !prefs.showTopBar;
    savePrefs();
    applyPrefs(document.documentElement.dataset.theme);
    syncTopBarTitle();
  },
  onToggleBottomBar: () => {
    const curEff = resolveEffectiveGameSettings({
      game: curGame,
      screen: curScreen,
      prefs,
      userPickedTheme,
      userPickedIndent,
      userPickedBottomBar,
      manualOverflow,
      inLibrary: libraryOpen,
    });
    userPickedBottomBar = true;
    prefs.showBottomBar = Boolean(curEff.barHide);
    savePrefs();
    applyPrefs(document.documentElement.dataset.theme);
  },
  onToggleAutofit: () => {
    prefs.autofit = !prefs.autofit;
    savePrefs();
    setToggleUi(elMiAutofit, prefs.autofit);
    const curWrap = (!libraryOpen && sess) ? getCurOverflowWrap() : null;
    if (curWrap && curWrap.classList.contains("is-overflow")) {
      curWrap.dataset.fitted = (prefs.autofit || curWrap.dataset.locAutofit === "1") ? "1" : "0";
      syncFitButtonUI(applyWrapFit(curWrap));
    }
    syncToolsUI();
  },
  onToggleFitScale: () => toggleFitScale(),
  onToggleResetView: () => {
    prefs.resetView = !prefs.resetView;
    savePrefs();
    setToggleUi(elMiResetView, prefs.resetView);
  },
  onToggleIndent: () => {
    const curEff = resolveEffectiveGameSettings({
      game: curGame,
      screen: curScreen,
      prefs,
      userPickedTheme,
      userPickedIndent,
      manualOverflow,
      inLibrary: libraryOpen,
    });
    userPickedIndent = true;
    prefs.indent = !curEff.indent;
    savePrefs();
    applyPrefs(document.documentElement.dataset.theme);
  },
  onToggleHotkeys: () => {
    const curEff = resolveEffectiveGameSettings({
      game: curGame,
      screen: curScreen,
      prefs,
      userPickedTheme,
      userPickedIndent,
      manualOverflow,
      inLibrary: libraryOpen,
    });
    const curOn = getEffectiveHotkeyPos(curScreen, curEff) !== "off";
    userPickedHotkeys = true;
    prefs.hotkeys = !curOn;
    savePrefs();
    setToggleUi(elMiHotkeys, prefs.hotkeys);
    if (curScreen && !libraryOpen) renderScreen(curScreen, { isInitial: true });
  },
  onToggleFocusFirst: () => {
    prefs.focusFirstBtn = !prefs.focusFirstBtn;
    savePrefs();
    setToggleUi(elMiFocusFirst, prefs.focusFirstBtn);
    if (!libraryOpen && elLog) {
      const choices = elLog.querySelector(".u-choices");
      if (choices) {
        for (const b of choices.querySelectorAll(".u-btn.is-focused")) {
          b.classList.remove("is-focused");
        }
        if (prefs.focusFirstBtn) {
          choices.querySelector(".u-btn")?.classList.add("is-focused");
        }
      }
    }
  },
  onToggleJoin: () => {
    if (!curGame || !sess || libraryOpen) return;
    const curEff = resolveEffectiveGameSettings({
      game: curGame,
      screen: curScreen,
      prefs,
      userPickedTheme,
      userPickedIndent,
      manualOverflow,
      inLibrary: libraryOpen,
    });
    userJoinLines = getEffectiveJoinCols(curEff) <= 0;
    syncJoinMenuUI(curEff);
    if (curScreen) renderScreen(curScreen, { isInitial: true });
  },
  onCycleDecorMode: () => {
    const autoMode = resolveDecorRenderMode({
      gameDecorMode: resolveSettingRule(curGame?.decorMode, curScreen, "auto") || "auto",
      manualDecorMode: "",
      screen: curScreen,
    });
    const autoCat = isFixedSkinMode(autoMode) ? "fixed" : (autoMode === "adaptive" ? "adaptive" : "off");
    const order = ["", "fixed", "adaptive", "off"].filter((c) => !c || c !== autoCat);
    const curCat = !manualDecorMode ? "" : (isFixedSkinMode(manualDecorMode) ? "fixed" : manualDecorMode);
    const idx = curCat === autoCat ? 0 : Math.max(0, order.indexOf(curCat));
    const nextCat = order[(idx + 1) % order.length];
    manualDecorMode = nextCat === "fixed" ? lastSkinScaleMode : nextCat;
    if (curScreen && !libraryOpen) {
      lastStableViewW = 0;
      lastStableViewH = 0;
      syncScreenDecors(curScreen);
      if (getEffectiveDecorMode(curScreen) === "adaptive") {
        syncAdaptiveViewport(true, curScreen);
      }
      scheduleOverflowFitCheck();
    } else {
      syncDecorMenuUI();
    }
  },
  onSetSkinScale: (nextMode) => {
    if (!isFixedSkinMode(nextMode)) return;
    lastSkinScaleMode = nextMode;
    manualDecorMode = nextMode;
    if (curScreen && !libraryOpen) {
      syncScreenDecors(curScreen);
      scheduleOverflowFitCheck();
    } else {
      syncDecorMenuUI();
    }
  },
  onCycleBtnLayout: () => {
    const autoLayout = normalizeBtnLayout(curScreen?.style?.style_btnlayout)
      || normalizeBtnLayout(resolveSettingRule(curGame?.btnLayout, curScreen, ""))
      || "";
    const order = ["", ...BTN_LAYOUTS.map((b) => b.id)].filter((m) => !m || m !== autoLayout);
    const cur = order.includes(manualBtnLayout) ? manualBtnLayout : "";
    const idx = order.indexOf(cur);
    manualBtnLayout = order[(idx + 1) % order.length];
    syncBtnLayoutUI(curScreen);
    if (!libraryOpen && sess) scheduleOverflowFitCheck();
  },
  onToggleClip: () => {
    prefs.clipLong = !prefs.clipLong;
    savePrefs();
    applyPrefs(document.documentElement.dataset.theme);
  },
  onToggleFullscreen: () => {
    if (tgInitData || !document.fullscreenEnabled) return;
    try {
      if (document.fullscreenElement) {
        void document.exitFullscreen?.()?.catch?.(() => {});
      } else {
        void document.documentElement.requestFullscreen?.()?.catch?.(() => {});
      }
    } catch {
      /* ignore */
    }
  },
  onOpenSlots: () => openSlotsMenu(),
  onOpenAuth: () => openTelegramAuthSheet(),
  onRestart: () => {
    if (curGame) startGame(curGame, { fresh: true });
  },
  onShowLibrary: () => showLibrary(),
  onStartGame: (g) => startGame(g),
  onPrepareGameSwitch: () => prepareGameSwitch(),
  resolveNextGame,
  getGameDoneState,
  toggleGameDone,
  doStep,
  onSyncBackButton: () => syncBackButton(),
  onToolsChange: () => syncToolsUI(),
});

const closeFabMenu = () => overlays.closeFabMenu();
const closeSheet = (invokeHook = false) => overlays.closeSheet(invokeHook);
const openChoiceMenu = (screen) => overlays.openChoiceMenu(screen);
const openInventory = () => overlays.openInventory();

elUndoBtn?.addEventListener("click", () => {
  performUndo();
});

elOvBtn?.addEventListener("click", () => {
  if (!curGame || !sess || libraryOpen) return;
  manualOverflow = !manualOverflow;
  const curWrap = getCurOverflowWrap();
  if (curWrap) {
    const isOv = manualOverflow || curWrap.dataset.locOverflow === "1" || curWrap.dataset.locAutofit === "1";
    curWrap.classList.toggle("is-overflow", isOv);
    curWrap.dataset.fitted = isOv && (Boolean(prefs.autofit) || curWrap.dataset.locAutofit === "1") ? "1" : "0";
    syncFitButtonUI(applyWrapFit(curWrap));
  }
  overlays.syncClipMenuItem();
  syncToolsUI();
});

elMuteBtn?.addEventListener("click", () => {
  prefs.muted = !prefs.muted;
  savePrefs();
  audioCtrl?.setMuted?.(prefs.muted);
  syncToolsUI();
});

const libraryCtrl = createLibraryController({
  elLibrary,
  elStage,
  getCatalog: () => catalog,
  isApiMode: () => apiMode,
  isTelegram: () => Boolean(tgInitData),
  getAuthUser: () => webAuthUser,
  onOpenAuth: () => openTelegramAuthSheet(),
  onPrefetchAuth: () => prefetchTelegramAuth(),
  getCurGame: () => curGame,
  hasSession: () => Boolean(sess),
  getGameDoneState,
  isGameFav,
  toggleGameDone,
  toggleGameFav,
  onHideLibrary: () => hideLibrary(),
  onStartGame: (g) => launchGameFromLibrary(g),
  onOpenImport: () => openImportSheet(),
  getCloudMode: () => prefs.cloudMode || "hill",
  onCycleCloudMode: () => {
    const idx = TAG_CLOUD_MODES.findIndex((m) => m.id === prefs.cloudMode);
    prefs.cloudMode = TAG_CLOUD_MODES[(idx + 1) % TAG_CLOUD_MODES.length].id;
    savePrefs();
    renderLibrary();
  },
});
const renderLibrary = () => libraryCtrl.render();

let startGameSeq = 0;

function prepareGameSwitch() {
  clearTimers();
  stopGameAudio();
  decorCtrl?.clear?.();
  clearUrqlStyleDelta();
  clearCustomFonts();
  assetResolver.revokeAll();
  clearScreenFx();
  lastFxSig = "";
  closeFabMenu();
  importModalRefs = null;
  closeSheet();
  playlog.pauseRun({ keepalive: false });
  undoStack.clear();
  userPickedTheme = false;
  userPickedIndent = false;
  userPickedBottomBar = false;
  userPickedHotkeys = false;
  userJoinLines = null;
  manualOverflow = false;
  manualDecorMode = "";
  lastSkinScaleMode = "fit";
  manualBtnLayout = "";
  gameHasDecorOrScene = false;
  gameHasBtnLayout = false;
  lastStableViewW = 0;
  lastStableViewH = 0;
  lastSentSafeSig = "";
  overlays.setToolsOpen(false);
  overlays.resetPill();
  libraryOpen = false;
  document.documentElement.classList.remove("in-library");
  elLibrary.classList.add("hidden");
  elLog.classList.remove("hidden");
  elLog.innerHTML = '<div class="u-loading">Загрузка…</div>';
  curTurnEl = null;
  curLineEl = null;
  curEnding = null;
  curOverflowNeedsFit = false;
  canvasFitState = { active: false, fitted: false, needsFitBtn: false };
  elInvBtn?.classList.add("hidden");
  elFitBtn?.classList.add("hidden");
  elMiFit?.classList.add("hidden");
  elMiResetView?.classList.add("hidden");
  elMiScaleRow?.classList.add("hidden");
  syncToolsUI();
  elStage.scrollTop = 0;
  syncBackButton();
}

function launchGameFromLibrary(g, { fromPopstate = false } = {}) {
  if (!g) return;
  if (curGame && curGame.id === g.id && sess) {
    hideLibrary({ fromPopstate });
    return;
  }
  prepareGameSwitch();
  startGame(g, { fromPopstate }).catch((err) => {
    console.error("[playqst-web] startGame error:", err);
    if (!sess) curGame = null;
    elLog.innerHTML = "";
    const box = document.createElement("div");
    box.className = "u-error";
    box.textContent = String(err?.message || err);
    elLog.appendChild(box);
  });
}

function resumePendingTimers() {
  clearTimers();
  if (libraryOpen || !sess || !curScreen) return;
  if (curScreen.state === "pause") {
    const ms = Math.max(0, Math.min(Number(curScreen.pause_ms) || 0, 15000));
    activeTimer = setTimeout(() => doStep(() => sess.continuePause(), { isPauseTick: true }), ms);
  } else if (curScreen.state === "anykey" && curScreen.anykey_timeout_ms > 0) {
    activeTimer = setTimeout(
      () => doStep(() => sess.anykey(0), { isPauseTick: true, isUserMove: false }),
      curScreen.anykey_timeout_ms
    );
  }
}

function showLibrary({ fromPopstate = false } = {}) {
  startGameSeq++;
  clearTimers();
  clearScreenFx();
  decorCtrl?.clear?.();
  clearUrqlStyleDelta();
  audioCtrl?.pauseAll?.();
  closeFabMenu();
  closeSheet();
  overlays.setToolsOpen(false);
  playlog.pauseRun({ keepalive: false });
  flushRemoteSave();
  libraryOpen = true;
  applyPrefs();
  elLog.classList.add("hidden");
  elLibrary.classList.remove("hidden");
  renderLibrary();
  syncTopBarTitle();
  elStage.scrollTop = 0;
  syncDecorMenuUI();
  syncBtnLayoutUI();
  syncInventoryUI();
  syncBackButton();
  if (!fromPopstate && !tgInitData && typeof history !== "undefined") {
    if (history.state?.playqstView === "game" && history.state?.fromLibrary) {
      history.back();
    } else {
      syncBrowserHistory("library");
    }
  }
}

function hideLibrary({ fromPopstate = false } = {}) {
  libraryOpen = false;
  applyPrefs();
  elLibrary.classList.add("hidden");
  elLog.classList.remove("hidden");
  decorCtrl?.setPaused?.(false);
  if (curScreen) syncScreenDecors(curScreen);
  playlog.resumeRun();
  audioCtrl?.resumeAll?.();
  resumePendingTimers();
  syncTopBarTitle();
  syncInventoryUI();
  syncBackButton();
  if (!fromPopstate) {
    syncBrowserHistory("game", curGame, { push: true });
  }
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
  if (apiMode && isAuthed()) {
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

async function startGame(game, { fresh = false, preloadedBytes = null, virtualFile = "", entry = "", questSha256 = "", fromPopstate = false } = {}) {
  const reuseLocalBytes = !preloadedBytes && Boolean(game?.isLocal) && curGame && curGame.id === game.id && curBytes;
  const directBytes = preloadedBytes || (reuseLocalBytes ? curBytes : null);
  if (!game || (!directBytes && !apiMode && !game.file)) return;
  const mySeq = ++startGameSeq;
  flushRemoteSave();
  clearTimers();
  stopGameAudio();
  clearUrqlStyleDelta();
  clearCustomFonts();
  assetResolver.revokeAll();
  libraryOpen = false;
  elLibrary.classList.add("hidden");
  elLog.classList.remove("hidden");
  const preservedSlots = new Map();
  if (fresh && curGame && curGame.id === game.id && sess && typeof sess.getSlot === "function") {
    for (let i = 1; i <= 7; ++i) {
      const sb = sess.getSlot(i);
      if (sb && sb.length) preservedSlots.set(i, new Uint8Array(sb));
    }
  }
  if (sess) {
    sess.destroy();
    sess = null;
  }
  if (Array.isArray(game.features) && (game.features.includes("music") || game.features.includes("audio"))) {
    void ensureAudioController();
  }
  const switchingGame = !curGame || curGame.id !== game.id;
  curGame = game;
  curScreen = null;
  curQuestSha = "";
  curTurn = 0;
  undoStack.clear();
  if (switchingGame) userPickedTheme = false;
  userPickedIndent = false;
  if (switchingGame) userPickedBottomBar = false;
  userPickedHotkeys = false;
  userJoinLines = null;
  manualOverflow = false;
  manualDecorMode = "";
  lastSkinScaleMode = "fit";
  manualBtnLayout = "";
  gameHasDecorOrScene = false;
  gameHasBtnLayout = false;
  lastStableViewW = 0;
  lastStableViewH = 0;
  lastSentSafeSig = "";
  curOverflowNeedsFit = false;
  canvasFitState = { active: false, fitted: false, needsFitBtn: false };
  decorCtrl?.clear?.();
  overlays.setToolsOpen(false);
  document.title = game.title || "Текстовые игры";
  syncTopBarTitle();
  syncBackButton();

  // Обновляем ?game= в адресной строке и историю браузера для кнопки «Назад» в каталог
  if (tgInitData) {
    try {
      history.replaceState(null, "", buildViewUrl(game));
    } catch {
      /* ignore */
    }
  } else if (!fromPopstate) {
    syncBrowserHistory("game", game, { push: true });
  }

  // Применяем единые игровые настройки (theme, cols, fontScale, indent) из GAME_SETTING_RULES
  applyPrefs();

  await ensureCore();
  if (mySeq !== startGameSeq) return;

  const tf0 = performance.now();
  let saved = null;
  let vname = virtualFile || game.virtualFile || "";
  let qEntry = entry || game.entry || "";
  if (directBytes) {
    curBytes = directBytes;
    curQuestSha = questSha256 || game.sha256 || "";
    if (!vname) vname = game.origName || "quest.qst";
    saved = fresh ? null : readLocalSave(game.id);
  } else {
    const questUrl = apiMode ? `./api/quest/${encodeURIComponent(game.id)}` : `../games/${game.file}`;
    const [res, initSave] = await Promise.all([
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
    vname = hdrName
      ? decodeURIComponent(hdrName)
      : ((game.file || `${game.id}.qst`).split("/").pop() || "quest.qst");
    const hdrEntry = res.headers.get("x-quest-entry");
    if (hdrEntry) qEntry = decodeURIComponent(hdrEntry);
    saved = initSave;
  }
  perf.fetchMs = performance.now() - tf0;

  const tl0 = performance.now();
  const runSeed = (Date.now() & 0x7fffffff) >>> 0;
  sess = core.createSession({
    maxSteps: 100000,
    autoSkipPause: false,
    seed: runSeed,
  });
  const ld = sess.loadQuest(vname, curBytes, qEntry);
  if (!ld.ok) throw new Error(`Ошибка загрузки квеста: ${ld.error}`);
  const preSnap = typeof sess.snapshot === "function" ? sess.snapshot() : null;
  syncAdaptiveViewport(false, preSnap);
  perf.loadMs = performance.now() - tl0;

  let screen = null;
  let isFreshRun = false;
  const ts0 = performance.now();
  if (fresh) {
    if (preservedSlots.size === 0) {
      const prevLocal = readLocalSave(game.id);
      if (prevLocal?.slots) {
        for (const [k, b64] of Object.entries(prevLocal.slots)) {
          const n = Number(k);
          const sb = b64ToBytes(b64);
          if (n >= 1 && n <= 7 && sb && sb.length) preservedSlots.set(n, sb);
        }
      }
    }
    clearLocalSave(game.id);
    for (const [k, sb] of preservedSlots.entries()) {
      sess.setSlot(k, sb);
    }
    screen = sess.start().screen;
    curTurn = 1;
    isFreshRun = true;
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
      isFreshRun = true;
    }
  } else {
    screen = sess.start().screen;
    curTurn = 1;
    isFreshRun = true;
  }
  perf.stepMs = performance.now() - ts0;
  perf.turns = 0;

  const ending = detectEnding(curGame, screen);
  if (ending) curGame.completed = true;
  if (game.isLocal && screen?.title) {
    game.title = String(screen.title).trim() || game.title;
    document.title = game.title;
  }
  const initLoc = primaryScreenLoc(screen);
  if (!game.isLocal) {
    playlog.startRun({
      gameId: game.id,
      questSha256: curQuestSha,
      virtualFile: vname,
      engineVer: typeof core.version === "function" ? core.version() : "",
      seed: runSeed,
      fresh: isFreshRun,
    });
    if (isFreshRun) {
      const initErr = Array.isArray(screen?.errors) && screen.errors.length > 0
        ? screen.errors.join(" | ")
        : "";
      playlog.recordEvent({
        eventType: fresh ? "restart" : "start",
        turn: curTurn,
        locFrom: "",
        locTo: initLoc,
        visitedLocs: Array.isArray(screen?.visited_locs) ? screen.visited_locs : [],
        vmState: screen?.state || "",
        vmError: initErr,
        endingKind: ending?.source || "",
        endingLoc: ending?.label || (ending ? initLoc : ""),
        latencyMs: perf.stepMs,
        immediate: true,
      });
    } else {
      playlog.setContext(initLoc, curTurn);
    }
  } else {
    playlog.pauseRun({ keepalive: false });
  }
  const initSaved = { state: sess.saveState(""), gss: sess.saveGss() };
  persistLocalSave(game.id, sess, undefined, initSaved);
  if (!game.isLocal) {
    if (fresh) {
      scheduleRemoteSave(curGame, sess, screen, ending, {
        immediate: true,
        resetScriptSlots: true,
        preSaved: initSaved,
      });
    } else if (!saved?.state) {
      scheduleRemoteSave(curGame, sess, screen, ending, {
        immediate: Boolean(ending),
        preSaved: initSaved,
      });
    }
  }
  syncTopBarTitle();
  renderScreen(screen, { isInitial: true });
  console.log(
    `[playqst-perf] ${game.id}: fetch=${perf.fetchMs.toFixed(2)}ms load=${perf.loadMs.toFixed(2)}ms ` +
    `start=${perf.stepMs.toFixed(2)}ms dom=${perf.renderMs.toFixed(2)}ms`
  );
}

/* ===================== Открытие локальных файлов, Drag-and-Drop и загрузка по URL ===================== */

const LOCAL_QUEST_EXTS = new Set([".qst", ".qs1", ".qs2", ".qsz", ".zip", ".rar", ".7z"]);

function getFileExtLower(name) {
  const s = String(name || "").trim();
  const dot = s.lastIndexOf(".");
  return dot >= 0 ? s.slice(dot).toLowerCase() : "";
}

function stripExtName(name) {
  const base = String(name || "Квест").replace(/^.*[\\/]/, "");
  const dot = base.lastIndexOf(".");
  return (dot > 0 ? base.slice(0, dot) : base) || "Квест";
}

function makeLocalGameId(name, size, sha = "", entry = "") {
  const base = sha
    ? `local:${sha.slice(0, 12)}`
    : `local:${stripExtName(name).toLowerCase().replace(/[^a-z0-9а-яё_-]+/gi, "_").slice(0, 32) || "file"}_${Number(size) || 0}`;
  if (!entry) return base;
  const eSlug = String(entry).toLowerCase().replace(/[^a-z0-9а-яё_.-]+/gi, "_").slice(0, 40);
  return eSlug ? `${base}:${eSlug}` : base;
}

function openArchiveEntriesSheet(archiveName, entries, onPick) {
  const frag = document.createDocumentFragment();
  for (const rel of entries) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "u-btn";
    btn.textContent = rel;
    btn.addEventListener("click", () => {
      closeSheet();
      void onPick(rel);
    });
    frag.appendChild(btn);
  }
  overlays.openSheet(
    archiveName || "Выбор квеста",
    frag,
    null,
    "arcpick",
    `Выберите файл в архиве (${entries.length})`
  );
}

async function launchImportedQuestBytes({
  origName,
  virtualFile,
  title,
  sha = "",
  sourceUrl = "",
  questBytes,
  entry = "",
}) {
  const cleanEntry = String(entry || "").trim();
  const isZipBuf = questBytes && questBytes.length >= 4 &&
    questBytes[0] === 0x50 && questBytes[1] === 0x4b &&
    questBytes[2] === 0x03 && questBytes[3] === 0x04;
  if (isZipBuf && !cleanEntry) {
    await ensureCore();
    const probe = core.createSession({ maxSteps: 1000, autoSkipPause: true, seed: 1 });
    let listed = null;
    try {
      listed = typeof probe.listQszEntries === "function"
        ? probe.listQszEntries(virtualFile, questBytes)
        : null;
    } finally {
      probe.destroy();
    }
    if (listed?.ambiguous && Array.isArray(listed.entries) && listed.entries.length >= 2) {
      showImportStatus("");
      openArchiveEntriesSheet(origName || virtualFile, listed.entries, (pickedEntry) =>
        launchImportedQuestBytes({
          origName,
          virtualFile,
          title: stripExtName(pickedEntry) || title,
          sha,
          sourceUrl,
          questBytes,
          entry: pickedEntry,
        })
      );
      return;
    }
  }

  const localGame = {
    id: makeLocalGameId(origName || virtualFile, questBytes.length, sha, cleanEntry),
    title: cleanEntry ? (stripExtName(cleanEntry) || title) : title,
    origName: origName || virtualFile,
    virtualFile,
    entry: cleanEntry,
    sha256: sha,
    sourceUrl,
    isLocal: true,
    isUserUpload: true,
  };
  showImportStatus("");
  prepareGameSwitch();
  await startGame(localGame, { preloadedBytes: questBytes, virtualFile, entry: cleanEntry, questSha256: sha });
}

let importModalRefs = null;
let lastImportUrl = "";

function showImportStatus(msg, { isErr = false, busy = false } = {}) {
  const txt = String(msg || "");
  if (importModalRefs) {
    const { statusEl, urlInput, urlBtn, fileBtn } = importModalRefs;
    if (statusEl) {
      statusEl.textContent = txt;
      statusEl.className = "fb-status" + (isErr ? " is-err" : "");
    }
    if (urlInput) urlInput.disabled = Boolean(busy);
    if (urlBtn) urlBtn.disabled = Boolean(busy);
    if (fileBtn) fileBtn.disabled = Boolean(busy);
    libraryCtrl.setOpenStatus("");
  } else {
    libraryCtrl.setOpenStatus(txt, { isErr, busy });
  }
  if (!libraryOpen && !importModalRefs && isErr && elLog) {
    const box = document.createElement("div");
    box.className = "u-error";
    box.textContent = txt;
    elLog.appendChild(box);
    box.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }
}

function openImportSheet() {
  const frag = document.createDocumentFragment();

  const fileBtn = document.createElement("button");
  fileBtn.type = "button";
  fileBtn.className = "u-btn u-btn-block";
  fileBtn.textContent = "Выбрать файл с устройства";
  fileBtn.addEventListener("click", () => {
    if (!elFileInput) return;
    elFileInput.value = "";
    elFileInput.click();
  });

  const hint = document.createElement("p");
  hint.className = "u-end-msg";
  hint.textContent = ".qst · .qs1 · .qs2 · .qsz · .zip · .rar · .7z — файл также можно перетащить прямо в окно.";

  frag.append(fileBtn, hint);

  let urlInput = null;
  let urlBtn = null;

  if (apiMode) {
    const sep = document.createElement("div");
    sep.className = "tg-auth-sep";
    sep.textContent = "или по ссылке";

    const form = document.createElement("form");
    form.className = "u-input-row";
    form.noValidate = true;
    urlInput = document.createElement("input");
    urlInput.type = "url";
    urlInput.className = "u-input";
    urlInput.placeholder = "https://…";
    urlInput.autocomplete = "off";
    urlInput.spellcheck = false;
    urlInput.value = lastImportUrl;

    urlBtn = document.createElement("button");
    urlBtn.type = "submit";
    urlBtn.className = "u-btn u-btn-sm u-btn-primary hidden";
    urlBtn.textContent = "OK";

    const syncUrlOkBtn = () => {
      urlBtn.classList.toggle("hidden", !isValidQuestUrl(urlInput.value));
    };
    syncUrlOkBtn();

    urlInput.addEventListener("input", () => {
      lastImportUrl = urlInput.value;
      syncUrlOkBtn();
      if (importModalRefs?.statusEl?.classList.contains("is-err")) {
        showImportStatus("");
      }
    });

    form.addEventListener("submit", (ev) => {
      ev.preventDefault();
      const u = urlInput.value.trim();
      if (!isValidQuestUrl(u)) return;
      lastImportUrl = u;
      void openQuestUrl(u, true);
    });
    form.append(urlInput, urlBtn);
    frag.append(sep, form);
  }

  const statusEl = document.createElement("div");
  statusEl.className = "fb-status";
  frag.appendChild(statusEl);

  importModalRefs = { statusEl, urlInput, urlBtn, fileBtn };
  overlays.openSheet("Открыть квест", frag, () => {
    importModalRefs = null;
  }, "open");
}

async function convertArchiveViaServer(bytes, origName, wantEntry = "") {
  const hdrs = {
    "content-type": "application/octet-stream",
    "x-filename": encodeURIComponent(origName),
  };
  if (wantEntry) hdrs["x-quest-entry"] = encodeURIComponent(wantEntry);
  const res = await fetch("./api/import-file", {
    method: "POST",
    headers: apiHeaders(hdrs),
    body: bytes,
  });
  const ct = (res.headers.get("content-type") || "").toLowerCase();
  if (!res.ok) {
    const errJson = ct.includes("application/json") ? await res.json().catch(() => null) : null;
    throw new Error(errJson?.error || `Ошибка распаковки (HTTP ${res.status})`);
  }
  if (ct.includes("application/json")) {
    const data = await res.json();
    if (data?.kind === "entries" && Array.isArray(data.entries) && data.entries.length) {
      return { kind: "entries", entries: data.entries };
    }
    throw new Error(data?.error || "Не удалось распаковать архив.");
  }
  const outBytes = new Uint8Array(await res.arrayBuffer());
  const vname = decodeURIComponent(res.headers.get("x-quest-filename") || "") || "quest.qsz";
  const title = decodeURIComponent(res.headers.get("x-quest-title") || "") || stripExtName(origName);
  const sha = res.headers.get("x-quest-sha256") || "";
  return { kind: "quest", bytes: outBytes, virtualFile: vname, title, sha };
}

async function openLocalFile(file, wantEntry = "") {
  if (!file) return;
  const origName = String(file.name || "quest.qst");
  const ext = getFileExtLower(origName);
  if (!LOCAL_QUEST_EXTS.has(ext)) {
    showImportStatus(`Формат «${ext || "без расширения"}» не поддерживается (.qst, .qs1, .qs2, .qsz, .zip, .rar, .7z).`, { isErr: true });
    return;
  }

  try {
    showImportStatus(`Открываю ${origName}…`, { busy: true });
    const rawBytes = new Uint8Array(await file.arrayBuffer());
    if (!rawBytes.length) {
      showImportStatus("Файл пуст.", { isErr: true });
      return;
    }

    let questBytes = rawBytes;
    let virtualFile = ext === ".zip" ? `${stripExtName(origName)}.qsz` : origName;
    let title = stripExtName(origName);
    let sha = "";

    if (ext === ".rar" || ext === ".7z") {
      if (!apiMode) {
        showImportStatus("Форматы .rar и .7z требуют подключения к серверу.", { isErr: true });
        return;
      }
      showImportStatus(`Распаковываю ${origName}…`, { busy: true });
      const conv = await convertArchiveViaServer(rawBytes, origName, wantEntry);
      if (conv.kind === "entries") {
        showImportStatus("");
        openArchiveEntriesSheet(origName, conv.entries, (picked) => openLocalFile(file, picked));
        return;
      }
      questBytes = conv.bytes;
      virtualFile = conv.virtualFile;
      title = conv.title || title;
      sha = conv.sha;
    } else if (ext === ".zip" && apiMode) {
      await ensureCore();
      const probe = core.createSession({ maxSteps: 1000, autoSkipPause: true, seed: 1 });
      let directOk = false;
      try {
        directOk = Boolean(probe.loadQuest(virtualFile, rawBytes).ok);
      } finally {
        probe.destroy();
      }
      if (!directOk) {
        showImportStatus(`Распаковываю архив ${origName}…`, { busy: true });
        const conv = await convertArchiveViaServer(rawBytes, origName, wantEntry);
        if (conv.kind === "entries") {
          showImportStatus("");
          openArchiveEntriesSheet(origName, conv.entries, (picked) => openLocalFile(file, picked));
          return;
        }
        questBytes = conv.bytes;
        virtualFile = conv.virtualFile;
        title = conv.title || title;
        sha = conv.sha;
      }
    }

    await launchImportedQuestBytes({
      origName,
      virtualFile,
      title,
      sha,
      questBytes,
    });
  } catch (err) {
    console.error("[playqst-web] openLocalFile error:", err);
    showImportStatus(String(err?.message || err), { isErr: true });
    if (!libraryOpen && !sess) showLibrary();
  }
}

function openUrlChoicesSheet(host, links) {
  const frag = document.createDocumentFragment();
  for (const item of links) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "u-btn";
    btn.textContent = item.label || item.filename || item.url;
    btn.addEventListener("click", () => {
      closeSheet();
      openQuestUrl(item.url, false);
    });
    frag.appendChild(btn);
  }
  overlays.openSheet(`Найдено на ${host}`, frag, null, "urlpick", `Выберите файл (${links.length})`);
}

async function openQuestUrl(rawUrl, allowPageScan = true, wantEntry = "") {
  const clean = String(rawUrl || "").trim();
  if (!clean) return;
  if (!/^https?:\/\//i.test(clean)) {
    showImportStatus("Ссылка должна начинаться с http:// или https://", { isErr: true });
    return;
  }
  if (!apiMode) {
    showImportStatus("Загрузка по ссылке работает только с сервером (textgames.top).", { isErr: true });
    return;
  }

  try {
    showImportStatus("Загружаю по ссылке…", { busy: true });
    const res = await fetch("./api/import-url", {
      method: "POST",
      headers: apiHeaders({ "content-type": "application/json" }),
      body: JSON.stringify({ url: clean, allowPageScan, entry: wantEntry || "" }),
    });
    const ct = (res.headers.get("content-type") || "").toLowerCase();
    if (!res.ok) {
      const errJson = ct.includes("application/json") ? await res.json().catch(() => null) : null;
      throw new Error(errJson?.error || `Ошибка загрузки (HTTP ${res.status})`);
    }
    if (ct.includes("application/json")) {
      const data = await res.json();
      showImportStatus("");
      if (data?.kind === "choices" && Array.isArray(data.links) && data.links.length) {
        openUrlChoicesSheet(data.host || "сайте", data.links);
        return;
      }
      if (data?.kind === "entries" && Array.isArray(data.entries) && data.entries.length) {
        openArchiveEntriesSheet(data.origName || "Выбор квеста", data.entries, (picked) =>
          openQuestUrl(data.sourceUrl || clean, false, picked)
        );
        return;
      }
      throw new Error(data?.error || "Не удалось получить файл по ссылке.");
    }

    const questBytes = new Uint8Array(await res.arrayBuffer());
    const vname = decodeURIComponent(res.headers.get("x-quest-filename") || "") || "quest.qst";
    const title = decodeURIComponent(res.headers.get("x-quest-title") || "") || stripExtName(vname);
    const sha = res.headers.get("x-quest-sha256") || "";
    const srcUrl = decodeURIComponent(res.headers.get("x-quest-source-url") || "") || clean;

    await launchImportedQuestBytes({
      origName: vname,
      virtualFile: vname,
      title,
      sha,
      sourceUrl: srcUrl,
      questBytes,
    });
  } catch (err) {
    console.error("[playqst-web] openQuestUrl error:", err);
    showImportStatus(String(err?.message || err), { isErr: true });
    if (!libraryOpen && !sess) showLibrary();
  }
}

elFileInput?.addEventListener("change", () => {
  const f = elFileInput.files?.[0];
  if (f) void openLocalFile(f);
  elFileInput.value = "";
});

let dragDepth = 0;

function setDropOverlayVisible(show) {
  if (!elDropOverlay) return;
  elDropOverlay.classList.toggle("hidden", !show);
  elDropOverlay.setAttribute("aria-hidden", show ? "false" : "true");
}

function hasDroppablePayload(dt) {
  if (!dt || !dt.types) return false;
  const types = Array.from(dt.types);
  return types.includes("Files") || types.includes("text/uri-list") || types.includes("text/plain");
}

window.addEventListener("dragenter", (ev) => {
  if (!hasDroppablePayload(ev.dataTransfer)) return;
  ev.preventDefault();
  dragDepth++;
  setDropOverlayVisible(true);
});

window.addEventListener("dragover", (ev) => {
  if (!hasDroppablePayload(ev.dataTransfer)) return;
  ev.preventDefault();
  if (ev.dataTransfer) ev.dataTransfer.dropEffect = "copy";
});

window.addEventListener("dragleave", (ev) => {
  if (!dragDepth) return;
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) setDropOverlayVisible(false);
});

window.addEventListener("blur", () => {
  dragDepth = 0;
  setDropOverlayVisible(false);
});

window.addEventListener("drop", (ev) => {
  if (!hasDroppablePayload(ev.dataTransfer)) return;
  ev.preventDefault();
  dragDepth = 0;
  setDropOverlayVisible(false);
  const dt = ev.dataTransfer;
  const file = dt?.files?.[0];
  if (file) {
    void openLocalFile(file);
    return;
  }
  const rawUri = (dt?.getData("text/uri-list") || dt?.getData("text/plain") || "").trim();
  const firstLine = rawUri.split(/\r?\n/).find((ln) => ln && !ln.startsWith("#")) || "";
  if (/^https?:\/\//i.test(firstLine)) {
    void openQuestUrl(firstLine, true);
  }
});

window.addEventListener("paste", (ev) => {
  const ae = document.activeElement;
  if (ae && (ae.tagName === "INPUT" || ae.tagName === "TEXTAREA" || ae.isContentEditable)) {
    return;
  }
  const cd = ev.clipboardData;
  if (!cd) return;
  const file = cd.files?.[0];
  if (file) {
    ev.preventDefault();
    void openLocalFile(file);
    return;
  }
  const txt = String(cd.getData("text/plain") || "").trim();
  if (/^https?:\/\/\S+$/i.test(txt)) {
    ev.preventDefault();
    void openQuestUrl(txt, true);
  }
});

/* ===================== События жизненного цикла и горячие клавиши ===================== */

document.addEventListener("pointerdown", () => {
  audioCtrl?.unlock?.();
}, { passive: true });

document.addEventListener("visibilitychange", () => {
  const vis = document.visibilityState === "visible";
  playlog.onVisibilityChange(vis);
  decorCtrl?.setPaused?.(!vis || libraryOpen);
  if (!vis) {
    audioCtrl?.pauseAll?.();
    playlog.recordLeave({ keepalive: true });
    flushRemoteSave({ keepalive: true });
  } else if (!libraryOpen) {
    audioCtrl?.resumeAll?.();
  }
});
window.addEventListener("pagehide", () => {
  playlog.recordLeave({ keepalive: true });
  flushRemoteSave({ keepalive: true });
});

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
  audioCtrl?.unlock?.();
  const isTextTarget = Boolean(ev.target && (ev.target.tagName === "INPUT" || ev.target.tagName === "TEXTAREA"));
  if (ev.key === "Escape") {
    if (!elSheet.classList.contains("hidden")) {
      ev.preventDefault();
      closeSheet(true);
    } else if (libraryOpen) {
      if (!isTextTarget && curGame && sess) {
        ev.preventDefault();
        hideLibrary();
      }
    } else if (sess && curGame) {
      ev.preventDefault();
      if (isTextTarget) {
        ev.target.blur?.();
        document.body.classList.remove("kb-open");
      }
      overlays.toggleFabMenu(true);
    } else {
      closeFabMenu();
    }
    return;
  }
  if (isTextTarget) return;
  if (!elSheet.classList.contains("hidden") || !elFabMenu.classList.contains("hidden") || libraryOpen) return;
  if ((ev.ctrlKey || ev.metaKey) && !ev.altKey && !ev.shiftKey &&
      (ev.code === "KeyZ" || ev.key === "z" || ev.key === "Z" || ev.key === "я" || ev.key === "Я")) {
    if (undoStack.canUndo()) {
      ev.preventDefault();
      performUndo();
    }
    return;
  }
  if (curScreen?.state === "anykey") {
    ev.preventDefault();
    const kc = ev.key.length === 1 ? ev.key.charCodeAt(0) : (ev.keyCode || 13);
    doStep(() => sess.anykey(kc), { isUserMove: false, auditType: "anykey", actionArg: String(kc) });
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
      || (prefs.focusFirstBtn ? elLog.querySelector(".u-choices .u-btn") : null);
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
  const sa = tg.safeAreaInset;
  const csa = tg.contentSafeAreaInset;
  const hasInsets = Boolean((sa && typeof sa === "object") || (csa && typeof csa === "object"));
  if (!hasInsets) return;
  const root = document.documentElement.style;
  const statusTop = Math.max(0, Math.round(Number(sa?.top) || 0));
  const contentTop = Math.max(0, Math.round(Number(csa?.top) || 0));
  const rawBot = Math.max(0, Math.round(Number(sa?.bottom) || 0));
  const contentBot = Math.max(0, Math.round(Number(csa?.bottom) || 0));
  const left = Math.max(0, Math.round((Number(sa?.left) || 0) + (Number(csa?.left) || 0)));
  const right = Math.max(0, Math.round((Number(sa?.right) || 0) + (Number(csa?.right) || 0)));
  root.setProperty("--safe-status-top", `max(${statusTop}px, env(safe-area-inset-top, 0px))`);
  root.setProperty("--safe-top", `calc(max(${statusTop}px, env(safe-area-inset-top, 0px)) + ${contentTop}px)`);
  root.setProperty("--safe-bottom", `calc(max(${rawBot}px, env(safe-area-inset-bottom, 0px)) + ${contentBot}px)`);
  root.setProperty("--safe-left", `max(${left}px, env(safe-area-inset-left, 0px))`);
  root.setProperty("--safe-right", `max(${right}px, env(safe-area-inset-right, 0px))`);
  syncSessionSafeArea();
  decorCtrl?.onResize?.();
  scheduleOverflowFitCheck();
  updateBench();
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
      window.addEventListener("orientationchange", () => setTimeout(syncTelegramSafeArea, 120));
      window.addEventListener("resize", syncTelegramSafeArea);
      tg.BackButton?.onClick?.(() => {
        if (!elSheet.classList.contains("hidden")) closeSheet(true);
        else if (elFabMenu && !elFabMenu.classList.contains("hidden")) closeFabMenu(true);
        else if (!libraryOpen) showLibrary();
      });
    } catch {
      /* ignore */
    }
  } else {
    window.addEventListener("popstate", (ev) => {
      const st = ev.state;
      if (st?.playqstView === "game") {
        if (libraryOpen) {
          if (curGame && sess && (!st.gameId || curGame.id === st.gameId)) {
            hideLibrary({ fromPopstate: true });
          } else if (st.gameId && catalog) {
            const games = (catalog.games || []).filter((g) => !g.disabled);
            const userGames = Array.isArray(catalog.userQuests) ? catalog.userQuests : [];
            const found = games.find((g) => g.id === st.gameId) || userGames.find((g) => g.id === st.gameId);
            if (found) launchGameFromLibrary(found, { fromPopstate: true });
          }
        }
        return;
      }
      if (!libraryOpen) {
        showLibrary({ fromPopstate: true });
      }
    });
  }
  applyPrefs();

  try {
    // Сначала пробуем VPS API (работает на https://textgames.top/playqst/), иначе локальный XAMPP
    try {
      const apiRes = await fetch("./api/catalog", { headers: apiHeaders() });
      if (apiRes.ok) {
        catalog = await apiRes.json();
        apiMode = true;
        webAuthUser = catalog?.authUser || null;
        if (isAuthed()) {
          marksStore.syncFromCatalog(catalog?.marks || {});
        }
      }
    } catch {
      apiMode = false;
    }

    if (!apiMode) {
      const catRes = await fetch("../games/catalog.json");
      if (!catRes.ok) throw new Error(`HTTP ${catRes.status} catalog.json`);
      catalog = await catRes.json();
    }

    let retGame = "";
    if (params.get("auth_err") === "1") {
      try {
        const cleanUrl = new URL(location.href);
        cleanUrl.searchParams.delete("auth_err");
        history.replaceState(null, "", cleanUrl);
      } catch {
        /* ignore */
      }
      showImportStatus("Не удалось завершить вход через Telegram. Попробуйте ещё раз.", { isErr: true });
    } else if (isAuthed()) {
      try {
        retGame = sessionStorage.getItem("playqst_auth_ret") || "";
        sessionStorage.removeItem("playqst_auth_ret");
      } catch {
        /* ignore */
      }
    }

    await ensureCore();
    const games = (catalog.games || []).filter((g) => !g.disabled);
    const userGames = Array.isArray(catalog.userQuests) ? catalog.userQuests : [];
    const wanted = params.get("game") || tg?.initDataUnsafe?.start_param || retGame || "";
    const target = wanted
      ? (games.find((g) => g.id === wanted && (apiMode || g.file)) || userGames.find((g) => g.id === wanted))
      : null;
    if (target) {
      if (!tgInitData && history.state?.playqstView !== "game") {
        syncBrowserHistory("library");
      }
      await startGame(target);
    } else {
      showLibrary();
    }
    if (apiMode && !tgInitData && !webAuthUser) {
      setTimeout(() => ensureTgWidgetBox(), 600);
    }
  } catch (err) {
    console.error("[playqst-web] boot error:", err);
    elLog.innerHTML = "";
    const box = document.createElement("div");
    box.className = "u-error";
    box.textContent = String(err?.message || err);
    elLog.appendChild(box);
  }
}

document.fonts?.ready?.then(() => {
  if (!libraryOpen && sess) scheduleOverflowFitCheck();
});
boot();
