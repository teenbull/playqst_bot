/**
 * Ленивый контроллер декораторов, 3-slice <buttonframe> и холста skin.xml для playqst webapp (Этап E).
 * Загружается динамически через import("./decor.mjs") только когда в экране есть decors[] или scene.
 *
 * Режимы отображения сцены:
 * - "fit": фиксированный холст W×H (skin.xml или 800×600), вписанный целиком по минимальной стороне экрана.
 * - "fit-w": фиксированный холст W×H, вписанный по ширине экрана (вертикальный скролл).
 * - "fit-h": фиксированный холст W×H, вписанный по высоте экрана (горизонтальный скролл).
 * - "canvas": фиксированный холст W×H в оригинальном размере 1:1 со скроллом и 2-пальцевым pinch-zoom.
 * - "adaptive": слои декораторов над/под #log в реальных CSS-размерах экрана.
 * - "off": скин и декораторы отключены, обычный текстовый режим.
 */

import { clamp, isValidCssHexColor, resolveFontFamilyCss } from "./logic.mjs";

const PTR = Object.freeze({ MOVE: 0, DOWN: 1, UP: 2, LEAVE: 3, CANCEL: 4 });

function isInlineSvg(tex) {
  const s = String(tex || "").trim();
  return /^svg:/i.test(s) || /^<svg[\s>]/i.test(s);
}

function resolveDecorAssetUrl(assetResolver, tex) {
  if (!tex || !assetResolver) return "";
  const s = String(tex).trim();
  if (!s) return "";
  if (/^<svg[\s>]/i.test(s)) return assetResolver.resolveUrl(`svg:${s}`);
  return assetResolver.resolveUrl(s);
}

function buildDecorTransform(d, left = 0, top = 0) {
  const parts = [`translate3d(${left}px, ${top}px, 0)`];
  const angle = Number(d.angle) || 0;
  const sx = typeof d.sx === "number" && Number.isFinite(d.sx) ? d.sx : 1;
  const sy = typeof d.sy === "number" && Number.isFinite(d.sy) ? d.sy : 1;
  const fx = d.flipx ? -1 : 1;
  const fy = d.flipy ? -1 : 1;
  if (angle) parts.push(`rotate(${angle}deg)`);
  if (sx * fx !== 1 || sy * fy !== 1) parts.push(`scale(${sx * fx}, ${sy * fy})`);
  return parts.join(" ");
}

function buildTextSegsSig(segs) {
  let sig = `S:${segs.length}`;
  for (let i = 0; i < segs.length; ++i) {
    const sg = segs[i];
    if (!sg) continue;
    sig += `|${sg.text || ""}\x1f${sg.fmt || 0}\x1f${sg.color || sg.color_token || ""}\x1f${sg.bg || ""}\x1f${sg.action_id || ""}\x1f${sg.url || ""}\x1f${sg.font || ""}`;
  }
  return sig;
}

function isAutoWidthTextDecor(d, parsedFont) {
  if (!d || String(d.type || "").toUpperCase() !== "TEXT") return false;
  if (d.auto_w === true) return true;
  if (d.auto_w === false || Array.isArray(d.clip)) return false;
  // Совместимость со сборками WASM до v0.2.124 (где auto_w ещё не выгружался и оценка ширины была max_cp * 9px)
  if (!d.align && parsedFont?.size && parsedFont.size > 20 && typeof d.w === "number" && d.w > 0) {
    const maxLine = String(d.text || "").split("\n").reduce((m, ln) => Math.max(m, ln.length), 0);
    if (maxLine > 0 && d.w <= Math.ceil(maxLine * 9.5)) return true;
  }
  return false;
}

function applyCommonDecorStyles(el, d, entry = null, parsedFont = null) {
  const hotx = Number(d.hotx) || 0;
  const hoty = Number(d.hoty) || 0;
  const left = (Number(d.x) || 0) - hotx;
  const top = (Number(d.y) || 0) - hoty;
  const isText = String(d.type || "").toUpperCase() === "TEXT";
  const autoW = isText && isAutoWidthTextDecor(d, parsedFont);
  const wCss = (!autoW && typeof d.w === "number" && d.w > 0) ? `${d.w}px` : "";
  const hCss = (!isText && typeof d.h === "number" && d.h > 0) ? `${d.h}px` : "";
  const originCss = (hotx || hoty) ? `${hotx}px ${hoty}px` : "0 0";
  const tfCss = buildDecorTransform(d, left, top);
  const opCss = (typeof d.alpha === "number" && d.alpha >= 0 && d.alpha < 255)
    ? (d.alpha / 255).toFixed(3)
    : "";

  let clipCss = "";
  if (Array.isArray(d.clip) && d.clip.length >= 4) {
    const [cx, cy, cw, ch] = d.clip;
    const w = Number(d.w) || 0;
    const h = Number(d.h) || 0;
    if (w > 0 && h > 0) {
      const topInset = Math.max(0, cy);
      const leftInset = Math.max(0, cx);
      const rightInset = Math.max(0, w - (cx + cw));
      const bottomInset = Math.max(0, h - (cy + ch));
      clipCss = `inset(${topInset}px ${rightInset}px ${bottomInset}px ${leftInset}px)`;
    }
  }
  const altStr = d.alt ? String(d.alt) : "";
  const geomSig = `${wCss}|${hCss}|${originCss}|${tfCss}|${opCss}|${clipCss}|${altStr}`;
  if (entry && entry.geomSig === geomSig) return;
  if (entry) entry.geomSig = geomSig;

  el.style.width = wCss;
  el.style.height = hCss;
  el.style.transformOrigin = originCss;
  el.style.transform = tfCss;
  el.style.opacity = opCss;
  el.style.clipPath = clipCss;

  if (altStr) {
    el.setAttribute("aria-label", altStr);
  } else if (typeof el.removeAttribute === "function") {
    el.removeAttribute("aria-label");
  }
}

function reconcileLayerOrder(container, orderedEls, startIndex) {
  let cursor = container.children[startIndex] || null;
  for (const el of orderedEls) {
    if (el === cursor) {
      cursor = cursor.nextElementSibling || null;
    } else {
      container.insertBefore(el, cursor);
    }
  }
}

export function createDecorController({
  elStage,
  elLog,
  elLibrary,
  assetResolver,
  renderTextSegments,
  onEnsureCustomFont,
  onAction,
  onTick = null,
  onPointerEvent = null,
  isVisible = () => (typeof document === "undefined" || document.visibilityState === "visible"),
  onFitStateChange,
  onButtonFrameChange = null,
  doc = globalThis.document,
  win = globalThis.window,
  raf = typeof globalThis.requestAnimationFrame === "function" ? globalThis.requestAnimationFrame.bind(globalThis) : null,
  caf = typeof globalThis.cancelAnimationFrame === "function" ? globalThis.cancelAnimationFrame.bind(globalThis) : null,
  nowFn = () => (typeof performance !== "undefined" ? performance.now() : Date.now()),
}) {
  let activeMode = "off"; // "off" | "fit" | "fit-w" | "fit-h" | "canvas" | "adaptive"
  let lastFitMode = "fit"; // "fit" | "fit-w" | "fit-h"
  let canvasW = 800;
  let canvasH = 600;
  let fitted = true;
  let pinchScale = 0; // 0 = follow fitted/1:1; >0 = user pinch zoom

  // DOM nodes (created lazily when mode !== "off")
  let canvasScrollEl = null;
  let canvasSizerEl = null;
  let canvasWorldEl = null;
  let bgLayerEl = null;
  let fgLayerEl = null;
  let adaptiveBgEl = null;
  let adaptiveFgEl = null;
  let logWasReparented = false;

  // Keyed DOM cache & animation loop state (Stage 2a)
  const decorNodes = new Map();
  let lastStaticSkinKey = "";
  let bgStaticCount = 0;
  let fgStaticCount = 0;
  let lastTextpaneSig = "";
  let lastScene = null;
  let lastBframeSig = "";
  let bframeLoadSeq = 0;
  let bframeActive = false;
  let wantsAnim = false;
  let animPaused = false;
  let rafId = 0;
  let lastFrameTs = 0;

  // Pinch-zoom state
  let pinchStartDist = 0;
  let pinchStartScale = 1;
  let pinchMidRatioX = 0.5;
  let pinchMidRatioY = 0.5;

  // Stage E2.2 pointer / drag-and-drop / hover state
  let hasDraggable = false;
  let hasHoverable = false;
  let dragPointerId = null;
  let suppressNextClickUntil = 0;
  let ptrBound = false;

  function isFitMode(m = activeMode) {
    return m === "fit" || m === "fit-w" || m === "fit-h";
  }

  function isWorldMode(m = activeMode) {
    return m === "canvas" || isFitMode(m);
  }

  function clientToWorld(clientX, clientY) {
    const cx = Number(clientX) || 0;
    const cy = Number(clientY) || 0;
    if (isWorldMode() && canvasWorldEl && typeof canvasWorldEl.getBoundingClientRect === "function") {
      const r = canvasWorldEl.getBoundingClientRect();
      const sx = r.width > 0 ? (canvasW / r.width) : (1 / (currentScale() || 1));
      const sy = r.height > 0 ? (canvasH / r.height) : (1 / (currentScale() || 1));
      return { x: (cx - r.left) * sx, y: (cy - r.top) * sy };
    }
    if (activeMode === "adaptive" && adaptiveBgEl && typeof adaptiveBgEl.getBoundingClientRect === "function") {
      const r = adaptiveBgEl.getBoundingClientRect();
      return { x: cx - r.left, y: cy - r.top };
    }
    return { x: cx, y: cy };
  }

  function dispatchPointer(kind, clientX, clientY, button = 0) {
    if (activeMode === "off" || animPaused || typeof onPointerEvent !== "function") return null;
    const pt = (kind === PTR.LEAVE || kind === PTR.CANCEL)
      ? { x: 0, y: 0 }
      : clientToWorld(clientX, clientY);
    const res = onPointerEvent(kind, pt.x, pt.y, button);
    if (res?.screen && activeMode !== "off") {
      render(res.screen, activeMode);
    }
    return res;
  }

  function cancelActiveDrag() {
    if (dragPointerId === null) return;
    dragPointerId = null;
    dispatchPointer(PTR.CANCEL, 0, 0, 0);
  }

  function onDomPointerDown(ev) {
    if (activeMode === "off" || animPaused || !hasDraggable) return;
    if (ev.isPrimary === false) return;
    if (typeof ev.button === "number" && ev.button !== 0) return;
    const hitDecor = ev.target && typeof ev.target.closest === "function"
      ? ev.target.closest(".u-decor-item")
      : null;
    if (!hitDecor) return;
    const res = dispatchPointer(PTR.DOWN, ev.clientX, ev.clientY, 0);
    if (res?.consumed) {
      dragPointerId = ev.pointerId ?? 1;
      suppressNextClickUntil = nowFn() + 450;
      if (ev.pointerType !== "touch") ev.preventDefault?.();
    }
  }

  function onDomPointerMove(ev) {
    if (activeMode === "off" || animPaused) return;
    if (dragPointerId !== null) {
      if ((ev.pointerId ?? 1) !== dragPointerId) return;
      ev.preventDefault?.();
      dispatchPointer(PTR.MOVE, ev.clientX, ev.clientY, 0);
      return;
    }
    if (!hasHoverable || ev.pointerType === "touch") return;
    if (ev.target && typeof ev.target.closest === "function" && ev.target.closest(".fab-menu, .sheet, .backdrop")) {
      return;
    }
    dispatchPointer(PTR.MOVE, ev.clientX, ev.clientY, 0);
  }

  function onDomPointerUpOrCancel(ev) {
    if (dragPointerId === null || (ev.pointerId ?? 1) !== dragPointerId) return;
    dragPointerId = null;
    suppressNextClickUntil = nowFn() + 450;
    const kind = ev.type === "pointercancel" ? PTR.CANCEL : PTR.UP;
    dispatchPointer(kind, ev.clientX, ev.clientY, 0);
  }

  function onDomPointerLeave(ev) {
    if (activeMode === "off" || animPaused || dragPointerId !== null || !hasHoverable) return;
    if (ev.pointerType === "touch") return;
    dispatchPointer(PTR.LEAVE, 0, 0, 0);
  }

  function syncPointerListeners(want) {
    const need = Boolean(want) && activeMode !== "off" && (hasDraggable || hasHoverable || dragPointerId !== null) &&
      typeof onPointerEvent === "function";
    if (need && !ptrBound && win && typeof win.addEventListener === "function") {
      win.addEventListener("pointerdown", onDomPointerDown, true);
      win.addEventListener("pointermove", onDomPointerMove, { passive: false });
      win.addEventListener("pointerup", onDomPointerUpOrCancel, true);
      win.addEventListener("pointercancel", onDomPointerUpOrCancel, true);
      doc?.documentElement?.addEventListener?.("pointerleave", onDomPointerLeave);
      ptrBound = true;
    } else if (!need && ptrBound && win && typeof win.removeEventListener === "function") {
      win.removeEventListener("pointerdown", onDomPointerDown, true);
      win.removeEventListener("pointermove", onDomPointerMove);
      win.removeEventListener("pointerup", onDomPointerUpOrCancel, true);
      win.removeEventListener("pointercancel", onDomPointerUpOrCancel, true);
      doc?.documentElement?.removeEventListener?.("pointerleave", onDomPointerLeave);
      ptrBound = false;
    }
  }

  function resetDecorCaches() {
    decorNodes.clear();
    lastStaticSkinKey = "";
    bgStaticCount = 0;
    fgStaticCount = 0;
    lastTextpaneSig = "";
  }

  function stopAnimLoop() {
    if (rafId && typeof caf === "function") {
      caf(rafId);
    }
    rafId = 0;
    lastFrameTs = 0;
  }

  function onAnimFrame(ts) {
    rafId = 0;
    if (!wantsAnim || activeMode === "off" || animPaused || !isVisible() || typeof onTick !== "function") {
      lastFrameTs = 0;
      return;
    }
    const now = typeof ts === "number" && Number.isFinite(ts) ? ts : nowFn();
    const dtMs = lastFrameTs > 0 ? clamp(now - lastFrameTs, 1, 100) : 16;
    lastFrameTs = now;
    const nextScreen = onTick(dtMs);
    if (nextScreen && activeMode !== "off") {
      render(nextScreen, activeMode);
    } else {
      wantsAnim = false;
      lastFrameTs = 0;
    }
  }

  function syncLayerAnimClass(on) {
    bgLayerEl?.classList.toggle("is-animating", on);
    fgLayerEl?.classList.toggle("is-animating", on);
    adaptiveBgEl?.classList.toggle("is-animating", on);
    adaptiveFgEl?.classList.toggle("is-animating", on);
  }

  function syncAnimLoop() {
    const need = wantsAnim && activeMode !== "off" && !animPaused && isVisible() &&
      typeof onTick === "function" && typeof raf === "function";
    if (need) {
      if (!rafId) {
        rafId = raf(onAnimFrame);
      }
    } else {
      stopAnimLoop();
    }
    syncLayerAnimClass(Boolean(rafId));
  }

  function getAvailCanvasBox() {
    const winW = typeof win?.innerWidth === "number" ? win.innerWidth : (typeof window !== "undefined" ? window.innerWidth : 360);
    const winH = typeof win?.innerHeight === "number" ? win.innerHeight : (typeof window !== "undefined" ? window.innerHeight : 500);
    let w = Number(elStage?.clientWidth) || winW || 360;
    let h = Number(elStage?.clientHeight) || winH || 500;
    if (elStage && typeof win?.getComputedStyle === "function") {
      const cs = win.getComputedStyle(elStage);
      const padX = (parseFloat(cs?.paddingLeft) || 0) + (parseFloat(cs?.paddingRight) || 0);
      const padY = (parseFloat(cs?.paddingTop) || 0) + (parseFloat(cs?.paddingBottom) || 0);
      if (padX > 0 && w > padX + 80) w -= padX;
      if (padY > 0 && h > padY + 80) h -= padY;
    }
    return { w: Math.max(160, w), h: Math.max(160, h) };
  }

  function computeFitScale(mode = activeMode) {
    if (!elStage || canvasW <= 0 || canvasH <= 0) return 1;
    const { w: availW, h: availH } = getAvailCanvasBox();
    const m = isFitMode(mode) ? mode : lastFitMode;
    let s;
    if (m === "fit-w") s = availW / canvasW;
    else if (m === "fit-h") s = availH / canvasH;
    else s = Math.min(availW / canvasW, availH / canvasH);
    return clamp(s, 0.2, 3);
  }

  function currentScale() {
    if (pinchScale > 0) return pinchScale;
    return fitted ? computeFitScale() : 1;
  }

  function applyCanvasScale() {
    if (!isWorldMode() || !canvasWorldEl || !canvasSizerEl) return;
    const s = currentScale();
    canvasWorldEl.style.width = `${canvasW}px`;
    canvasWorldEl.style.height = `${canvasH}px`;
    canvasWorldEl.style.transform = `scale(${s})`;
    canvasSizerEl.style.width = `${Math.floor(canvasW * s)}px`;
    canvasSizerEl.style.height = `${Math.floor(canvasH * s)}px`;
    const fitS = computeFitScale();
    const needsFitBtn = Math.abs(fitS - 1) > 0.03;
    onFitStateChange?.({ active: true, fitted: fitted && pinchScale === 0, needsFitBtn });
  }

  function resetLogInlineStyles() {
    if (!elLog) return;
    elLog.classList.remove("u-canvas-textpane", "u-textpane-hidden", "u-tp-passthrough");
    elLog.style.left = "";
    elLog.style.top = "";
    elLog.style.width = "";
    elLog.style.height = "";
    elLog.style.padding = "";
    elLog.style.backgroundColor = "";
    elLog.style.border = "";
    elLog.style.zIndex = "";
    elLog.style.removeProperty?.("--u-canvas-font");
    elLog.style.removeProperty?.("--u-canvas-font-size");
  }

  function restoreLogToStage() {
    resetLogInlineStyles();
    if (logWasReparented && elStage && elLog) {
      if (elLibrary && elLibrary.parentNode === elStage) {
        elStage.insertBefore(elLog, elLibrary);
      } else {
        elStage.appendChild(elLog);
      }
      logWasReparented = false;
    }
  }

  function unmountCanvasDom() {
    restoreLogToStage();
    if (canvasScrollEl) {
      canvasScrollEl.remove();
      canvasScrollEl = null;
      canvasSizerEl = null;
      canvasWorldEl = null;
      bgLayerEl = null;
      fgLayerEl = null;
      resetDecorCaches();
    }
    elStage?.classList.remove("is-decor-canvas");
  }

  function unmountAdaptiveDom() {
    if (adaptiveBgEl || adaptiveFgEl) {
      adaptiveBgEl?.remove();
      adaptiveFgEl?.remove();
      adaptiveBgEl = null;
      adaptiveFgEl = null;
      resetDecorCaches();
    }
    elStage?.classList.remove("is-decor-adaptive");
  }

  function bindPinchZoom(scrollEl) {
    const touchDist = (t0, t1) => Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY);
    scrollEl.addEventListener("touchstart", (ev) => {
      if (ev.touches.length === 2) {
        cancelActiveDrag();
        pinchStartDist = touchDist(ev.touches[0], ev.touches[1]);
        pinchStartScale = currentScale();
        const rect = scrollEl.getBoundingClientRect();
        const midX = ((ev.touches[0].clientX + ev.touches[1].clientX) * 0.5) - rect.left;
        const midY = ((ev.touches[0].clientY + ev.touches[1].clientY) * 0.5) - rect.top;
        const totalW = Math.max(1, canvasW * pinchStartScale);
        const totalH = Math.max(1, canvasH * pinchStartScale);
        pinchMidRatioX = clamp((scrollEl.scrollLeft + midX) / totalW, 0, 1);
        pinchMidRatioY = clamp((scrollEl.scrollTop + midY) / totalH, 0, 1);
      }
    }, { passive: true });

    scrollEl.addEventListener("touchmove", (ev) => {
      if (ev.touches.length === 2 && pinchStartDist > 10) {
        ev.preventDefault();
        const dist = touchDist(ev.touches[0], ev.touches[1]);
        const baseFitS = computeFitScale("fit");
        const modeFitS = computeFitScale();
        const minS = Math.min(baseFitS, modeFitS);
        const maxS = Math.max(1.5, Math.max(baseFitS, modeFitS) * 3);
        const nextS = clamp(pinchStartScale * (dist / pinchStartDist), minS, maxS);
        pinchScale = Math.abs(nextS - modeFitS) < 0.02 ? 0 : nextS;
        if (pinchScale === 0) fitted = isFitMode();
        else fitted = false;
        applyCanvasScale();
        const rect = scrollEl.getBoundingClientRect();
        const midX = ((ev.touches[0].clientX + ev.touches[1].clientX) * 0.5) - rect.left;
        const midY = ((ev.touches[0].clientY + ev.touches[1].clientY) * 0.5) - rect.top;
        const effS = currentScale();
        scrollEl.scrollLeft = Math.max(0, pinchMidRatioX * canvasW * effS - midX);
        scrollEl.scrollTop = Math.max(0, pinchMidRatioY * canvasH * effS - midY);
      }
    }, { passive: false });

    scrollEl.addEventListener("touchend", (ev) => {
      if (ev.touches.length < 2) {
        pinchStartDist = 0;
      }
    }, { passive: true });
  }

  function ensureCanvasDom() {
    unmountAdaptiveDom();
    if (!canvasScrollEl) {
      canvasScrollEl = doc.createElement("div");
      canvasScrollEl.className = "u-canvas-scroll";
      canvasSizerEl = doc.createElement("div");
      canvasSizerEl.className = "u-canvas-sizer";
      canvasWorldEl = doc.createElement("div");
      canvasWorldEl.className = "u-canvas-world";
      bgLayerEl = doc.createElement("div");
      bgLayerEl.className = "u-decor-layer u-decor-bg";
      fgLayerEl = doc.createElement("div");
      fgLayerEl.className = "u-decor-layer u-decor-fg";
      canvasWorldEl.append(bgLayerEl, fgLayerEl);
      canvasSizerEl.appendChild(canvasWorldEl);
      canvasScrollEl.appendChild(canvasSizerEl);
      bindPinchZoom(canvasScrollEl);
      if (elLibrary && elLibrary.parentNode === elStage) {
        elStage.insertBefore(canvasScrollEl, elLibrary);
      } else {
        elStage.appendChild(canvasScrollEl);
      }
    }
    if (elLog && elLog.parentNode !== canvasWorldEl) {
      canvasWorldEl.insertBefore(elLog, fgLayerEl);
      logWasReparented = true;
    }
    elLog?.classList.add("u-canvas-textpane");
    elStage?.classList.add("is-decor-canvas");
  }

  function ensureAdaptiveDom() {
    unmountCanvasDom();
    if (!adaptiveBgEl && elStage) {
      adaptiveBgEl = doc.createElement("div");
      adaptiveBgEl.className = "u-decor-layer u-decor-adaptive-bg";
      if (elLog && elLog.parentNode === elStage) {
        elStage.insertBefore(adaptiveBgEl, elLog);
      } else {
        elStage.appendChild(adaptiveBgEl);
      }
    }
    if (!adaptiveFgEl) {
      adaptiveFgEl = doc.createElement("div");
      adaptiveFgEl.className = "u-decor-layer u-decor-adaptive-fg";
      doc.body.appendChild(adaptiveFgEl);
    }
    elStage?.classList.add("is-decor-adaptive");
  }

  function buildStaticSkinDecorEl(sd) {
    const url = resolveDecorAssetUrl(assetResolver, sd.tex || sd.file);
    if (!url) return null;
    const w = Number(sd.w) || 0;
    const h = Number(sd.h) || 0;
    const tx = Number(sd.tx) || 0;
    const ty = Number(sd.ty) || 0;
    const box = doc.createElement("div");
    box.className = "u-decor-item u-decor-skin";
    box.style.left = `${Number(sd.x) || 0}px`;
    box.style.top = `${Number(sd.y) || 0}px`;
    if (w > 0) box.style.width = `${w}px`;
    if (h > 0) box.style.height = `${h}px`;
    if (sd.flipx || sd.flipy) {
      box.style.transformOrigin = "50% 50%";
      box.style.transform = `scale(${sd.flipx ? -1 : 1}, ${sd.flipy ? -1 : 1})`;
    }
    const img = doc.createElement("img");
    img.src = url;
    img.alt = "";
    img.draggable = false;
    if (tx || ty || (w > 0 && h > 0)) {
      box.style.overflow = "hidden";
      img.className = "u-decor-sprite-img";
      img.style.left = `${-tx}px`;
      img.style.top = `${-ty}px`;
    } else {
      img.className = "u-decor-img";
    }
    box.appendChild(img);
    return box;
  }

  function createDecorEntry(d, type, isInteractive) {
    const el = doc.createElement(isInteractive ? "button" : "div");
    if (isInteractive) el.type = "button";
    el.className = `u-decor-item u-decor-${type.toLowerCase()}`;
    if (d.name) el.dataset.decor = String(d.name);
    const entry = {
      el,
      type,
      isInteractive,
      actionId: d.action_id || "",
      caption: d.text || "",
      isMenu: Boolean(d.is_menu),
      imgEl: null,
      texUrl: "",
      geomSig: "",
      rectSig: null,
      imgSig: null,
      spriteMeta: null,
      textStyleSig: null,
      textSig: null,
      btnSig: null,
    };
    if (isInteractive) {
      el.classList.add("is-interactive");
      el.addEventListener("click", (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        if (nowFn() < suppressNextClickUntil) return;
        onAction?.(entry.actionId, entry.caption, entry.isMenu);
      });
    } else if (type === "TEXT") {
      el.classList.add("u-decor-text-box");
    }
    if (type === "TEXTBUTTON") {
      el.classList.add("u-btn");
    }
    return entry;
  }

  function updateDecorEntry(entry, d) {
    const { el, type } = entry;
    entry.actionId = d.action_id || "";
    entry.caption = d.text || "";
    entry.isMenu = Boolean(d.is_menu);

    const parsedFont = (type === "TEXT" || type === "TEXTBUTTON") && d.font
      ? resolveFontFamilyCss(d.font)
      : null;
    applyCommonDecorStyles(el, d, entry, parsedFont);
    el.classList.toggle("is-draggable", Boolean(d.draggable && d.enabled !== false));
    el.classList.toggle("is-dragging", Boolean(d.dragging));

    if (type === "RECT") {
      const c1 = isValidCssHexColor(d.color) ? d.color : "";
      const c2 = isValidCssHexColor(d.color2) ? d.color2 : "";
      const g = (d.grad === 1 || d.grad === 2) ? d.grad : 0;
      const nextRectSig = `${c1}|${c2}|${g}`;
      if (nextRectSig !== entry.rectSig) {
        entry.rectSig = nextRectSig;
        if (c1 && c2 && g) {
          const dir = g === 2 ? "to right" : "to bottom";
          el.style.backgroundColor = "";
          el.style.background = `linear-gradient(${dir}, ${c1}, ${c2})`;
        } else {
          el.style.background = "";
          el.style.backgroundColor = c1 || "";
        }
      }
      return;
    }

    if (type === "IMAGE" || type === "GIF" || type === "ANIMATION" || type === "SVG" || type === "IMGBUTTON") {
      const isImgBtn = type === "IMGBUTTON";
      const isDisabled = isImgBtn && d.enabled === false;
      if (isImgBtn) el.classList.toggle("is-disabled", isDisabled);

      const url = resolveDecorAssetUrl(assetResolver, d.tex);
      if (!url) {
        if (entry.imgEl) {
          entry.imgEl.remove();
          entry.imgEl = null;
          entry.texUrl = "";
          entry.imgSig = null;
          entry.spriteMeta = null;
        }
        el.style.overflow = "";
        return;
      }

      const applyImgBtnFrames = (tx, ty, fw, fh, disabled) => {
        el.style.overflow = "hidden";
        if (!d.w) el.style.width = `${fw}px`;
        if (!d.h) el.style.height = `${fh}px`;
        entry.imgEl.className = "u-decor-sprite-img";
        entry.imgEl.style.top = `${-ty}px`;
        if (typeof el.style?.setProperty === "function") {
          el.style.setProperty("--u-ib-x0", `${-tx}px`);
          el.style.setProperty("--u-ib-x1", `${-(tx + fw)}px`);
          el.style.setProperty("--u-ib-x2", `${-(tx + fw * 2)}px`);
          el.style.setProperty("--u-ib-x3", `${-(tx + fw * 3)}px`);
          entry.imgEl.style.left = "";
        } else {
          entry.imgEl.style.left = `${-(tx + (disabled ? fw : 0))}px`;
        }
      };

      const applyAnimOffset = (imgEl, tx, ty, fw, fh, frameIdx) => {
        const natW = Number(imgEl.naturalWidth) || 0;
        const cols = (natW > tx && fw > 0) ? Math.max(1, Math.floor((natW - tx) / fw)) : 0;
        const offX = cols > 0 ? (tx + (frameIdx % cols) * fw) : (tx + frameIdx * fw);
        const offY = cols > 0 ? (ty + Math.floor(frameIdx / cols) * fh) : ty;
        imgEl.style.left = `${-offX}px`;
        imgEl.style.top = `${-offY}px`;
      };

      if (!entry.imgEl) {
        const img = doc.createElement("img");
        img.draggable = false;
        img.onload = () => {
          const m = entry.spriteMeta;
          if (!m || entry.imgEl !== img) return;
          if (m.kind === "anim") {
            applyAnimOffset(img, m.tx, m.ty, m.fw, m.fh, m.frameIdx);
          } else if (m.kind === "imgbtn-auto") {
            const natW = Number(img.naturalWidth) || 0;
            const natH = Number(img.naturalHeight) || 0;
            if (natW >= 4 && natH > 0) {
              applyImgBtnFrames(0, 0, Math.floor(natW / 4), natH, m.disabled);
            }
          }
        };
        el.appendChild(img);
        entry.imgEl = img;
        entry.imgSig = null;
      }
      const img = entry.imgEl;
      if (entry.texUrl !== url) {
        img.src = url;
        entry.texUrl = url;
      }

      const hasRect = Array.isArray(d.rect) && d.rect.length >= 4 && d.rect[2] > 0 && d.rect[3] > 0;
      const spriteMode = hasRect && !isInlineSvg(d.tex);
      const frameIdx = (spriteMode && type === "ANIMATION") ? (Number(d.frame) || 0) : 0;
      const altTxt = d.alt ? String(d.alt) : "";
      const nextImgSig = spriteMode
        ? `S:${d.rect[0]},${d.rect[1]},${d.rect[2]},${d.rect[3]}:${frameIdx}:${isDisabled ? 1 : 0}:${d.w || 0},${d.h || 0}:${altTxt}`
        : `F:${isImgBtn ? (isDisabled ? 2 : 1) : 0}:${altTxt}`;
      if (nextImgSig !== entry.imgSig) {
        entry.imgSig = nextImgSig;
        img.alt = altTxt;
        if (spriteMode) {
          const [tx, ty, fw, fh] = d.rect;
          if (isImgBtn) {
            entry.spriteMeta = null;
            applyImgBtnFrames(tx, ty, fw, fh, isDisabled);
          } else if (type === "ANIMATION") {
            el.style.overflow = "hidden";
            if (!d.w) el.style.width = `${fw}px`;
            if (!d.h) el.style.height = `${fh}px`;
            img.className = "u-decor-sprite-img";
            entry.spriteMeta = { kind: "anim", tx, ty, fw, fh, frameIdx };
            applyAnimOffset(img, tx, ty, fw, fh, frameIdx);
          } else {
            entry.spriteMeta = null;
            el.style.overflow = "hidden";
            if (!d.w) el.style.width = `${fw}px`;
            if (!d.h) el.style.height = `${fh}px`;
            img.className = "u-decor-sprite-img";
            img.style.left = `${-tx}px`;
            img.style.top = `${-ty}px`;
          }
        } else if (isImgBtn && !isInlineSvg(d.tex)) {
          entry.spriteMeta = { kind: "imgbtn-auto", disabled: isDisabled };
          const natW = Number(img.naturalWidth) || 0;
          const natH = Number(img.naturalHeight) || 0;
          if (natW >= 4 && natH > 0) {
            applyImgBtnFrames(0, 0, Math.floor(natW / 4), natH, isDisabled);
          } else {
            el.style.overflow = "";
            img.className = "u-decor-img";
            img.style.left = "";
            img.style.top = "";
          }
        } else {
          entry.spriteMeta = null;
          el.style.overflow = "";
          img.className = "u-decor-img";
          img.style.left = "";
          img.style.top = "";
        }
      }
      return;
    }

    if (type === "TEXT") {
      const colCss = isValidCssHexColor(d.color) ? d.color : "";
      const alignCss = (d.align === "center" || d.align === "right" || d.align === "left") ? d.align : "";
      const autoW = isAutoWidthTextDecor(d, parsedFont);
      const wsCss = autoW ? "pre" : "";
      const famCss = parsedFont?.cssFamily || "";
      const szCss = parsedFont?.size ? `${parsedFont.size}px` : "";
      const wtCss = parsedFont?.bold ? "700" : "";
      const stCss = parsedFont?.italic ? "italic" : "";
      const tdCss = parsedFont?.underline ? "underline" : "";
      const nextStyleSig = `${colCss}|${alignCss}|${wsCss}|${famCss}|${szCss}|${wtCss}|${stCss}|${tdCss}`;
      if (nextStyleSig !== entry.textStyleSig) {
        entry.textStyleSig = nextStyleSig;
        el.classList.toggle("is-auto-w", autoW);
        el.style.color = colCss;
        el.style.textAlign = alignCss;
        el.style.whiteSpace = wsCss;
        el.style.fontFamily = famCss;
        el.style.fontSize = szCss;
        el.style.fontWeight = wtCss;
        el.style.fontStyle = stCss;
        el.style.textDecoration = tdCss;
        if (parsedFont?.loadFile && parsedFont?.familyId) onEnsureCustomFont?.(parsedFont.familyId, parsedFont.loadFile);
      }
      const hasSegs = Array.isArray(d.text_segs) && d.text_segs.length > 0 && typeof renderTextSegments === "function";
      const nextSig = hasSegs ? buildTextSegsSig(d.text_segs) : `T:${String(d.text || "")}`;
      if (nextSig !== entry.textSig) {
        entry.textSig = nextSig;
        if (hasSegs) {
          el.innerHTML = "";
          renderTextSegments(el, d.text_segs);
        } else {
          el.textContent = String(d.text || "");
        }
      }
      return;
    }

    if (type === "TEXTBUTTON") {
      if (d.align === "center" || d.align === "right" || d.align === "left") {
        el.style.justifyContent = d.align === "center" ? "center" : (d.align === "right" ? "flex-end" : "flex-start");
        el.style.textAlign = d.align;
      } else {
        el.style.justifyContent = "";
        el.style.textAlign = "";
      }
      if (parsedFont) {
        el.style.fontFamily = parsedFont.cssFamily || "";
        el.style.fontSize = parsedFont.size ? `${parsedFont.size}px` : "";
        el.style.fontWeight = parsedFont.bold ? "700" : "";
        el.style.fontStyle = parsedFont.italic ? "italic" : "";
        el.style.textDecoration = parsedFont.underline ? "underline" : "";
        if (parsedFont.loadFile && parsedFont.familyId) onEnsureCustomFont?.(parsedFont.familyId, parsedFont.loadFile);
      } else {
        el.style.fontFamily = "";
        el.style.fontSize = "";
        el.style.fontWeight = "";
        el.style.fontStyle = "";
        el.style.textDecoration = "";
      }
      const iUrl = d.icon ? resolveDecorAssetUrl(assetResolver, d.icon) : "";
      const txt = String(d.text || "");
      const nextBtnSig = `${iUrl}|${txt}`;
      if (nextBtnSig !== entry.btnSig) {
        entry.btnSig = nextBtnSig;
        el.innerHTML = "";
        if (iUrl) {
          const ic = doc.createElement("img");
          ic.className = "u-decor-btn-icon";
          ic.src = iUrl;
          ic.alt = "";
          ic.draggable = false;
          el.appendChild(ic);
        }
        el.appendChild(doc.createTextNode(txt));
      }
    }
  }

  const BF_CSS_VARS = [
    "--u-bf-l-normal",
    "--u-bf-m-normal",
    "--u-bf-r-normal",
    "--u-bf-l-disabled",
    "--u-bf-m-disabled",
    "--u-bf-r-disabled",
    "--u-bf-l-focused",
    "--u-bf-m-focused",
    "--u-bf-r-focused",
    "--u-bf-lw",
    "--u-bf-rw",
    "--u-bf-h",
    "--u-bf-min-w",
    "--u-bf-font",
  ];

  function clearButtonFrame(notify = false) {
    const wasActive = bframeActive;
    bframeLoadSeq++;
    lastBframeSig = "";
    bframeActive = false;
    if (elLog) {
      elLog.classList?.remove("u-has-bframe");
      if (typeof elLog.style?.removeProperty === "function") {
        for (const v of BF_CSS_VARS) elLog.style.removeProperty(v);
      }
    }
    if (notify && wasActive) onButtonFrameChange?.(false);
  }

  function syncButtonFrame(scene) {
    const bf = scene?.buttonframe || null;
    const isHighContrast = doc?.documentElement?.dataset?.theme === "high_contrast";
    const valid = Boolean(
      activeMode !== "off" &&
      !isHighContrast &&
      elLog &&
      bf &&
      bf.file &&
      Number(bf.w) > 0 &&
      Number(bf.h) > 0 &&
      Number(bf.lw) > 0 &&
      Number(bf.mw) > 0
    );
    if (!valid) {
      if (bframeActive || lastBframeSig) clearButtonFrame(true);
      return;
    }

    const sig = `${bf.file}|${bf.tx}|${bf.ty}|${bf.w}|${bf.h}|${bf.lw}|${bf.mw}|${bf.font || ""}`;
    if (sig === lastBframeSig) return;
    lastBframeSig = sig;
    const seq = ++bframeLoadSeq;

    const ImgCtor = win?.Image || globalThis.Image;
    if (typeof ImgCtor !== "function" || typeof doc?.createElement !== "function" || typeof elLog.style?.setProperty !== "function") {
      return;
    }
    const url = resolveDecorAssetUrl(assetResolver, bf.file);
    if (!url) {
      clearButtonFrame(true);
      return;
    }

    const img = new ImgCtor();
    img.decoding = "async";
    img.onload = () => {
      if (seq !== bframeLoadSeq || activeMode === "off" || doc?.documentElement?.dataset?.theme === "high_contrast") {
        return;
      }
      const iw = Number(img.naturalWidth || img.width) || 0;
      const ih = Number(img.naturalHeight || img.height) || 0;
      const fw = Math.round(Number(bf.w) || 0);
      const fh = Math.round(Number(bf.h) || 0);
      const tx = Math.round(Number(bf.tx) || 0);
      const ty = Math.round(Number(bf.ty) || 0);
      const lw = clamp(Math.round(Number(bf.lw) || 0), 0, fw);
      const mw = Math.max(1, Math.round(Number(bf.mw) || 1));
      const rw = Math.max(0, fw - lw - mw);
      if (fw <= 0 || fh <= 0 || tx < 0 || ty < 0 || tx + fw > iw || ty + fh > ih) {
        clearButtonFrame(true);
        return;
      }

      const cropPng = (sx, sw) => {
        if (sw <= 0 || sx < 0 || sx + sw > iw) return "";
        const c = doc.createElement("canvas");
        c.width = sw;
        c.height = fh;
        const ctx = c.getContext?.("2d");
        if (!ctx) return "";
        ctx.clearRect?.(0, 0, sw, fh);
        ctx.drawImage(img, sx, ty, sw, fh, 0, 0, sw, fh);
        return typeof c.toDataURL === "function" ? c.toDataURL("image/png") : "";
      };

      const sliceState = (stIdx) => {
        const sx = tx + stIdx * fw;
        if (sx < 0 || sx + fw > iw) return null;
        const l = lw > 0 ? cropPng(sx, lw) : "";
        const m = cropPng(sx + lw, mw);
        const r = rw > 0 ? cropPng(sx + lw + mw, rw) : "";
        if (!m) return null;
        return {
          l: l ? `url("${l}")` : "none",
          m: `url("${m}")`,
          r: r ? `url("${r}")` : "none",
        };
      };

      // В оригинальном FireURQ 2.2.4 (f2TextPane.pas) кнопки текстовой панели используют только 3 состояния:
      // 0 = normal, 1 = disabled, 2 = focused (нажатие срабатывает в focused; 4-й спрайт в скинах вроде witch не рисуют).
      const stNorm = sliceState(0);
      if (!stNorm) {
        clearButtonFrame(true);
        return;
      }
      const stDis = sliceState(1) || stNorm;
      const stFoc = sliceState(2) || stNorm;

      const setTriple = (name, st) => {
        elLog.style.setProperty(`--u-bf-l-${name}`, st.l);
        elLog.style.setProperty(`--u-bf-m-${name}`, st.m);
        elLog.style.setProperty(`--u-bf-r-${name}`, st.r);
      };
      setTriple("normal", stNorm);
      setTriple("disabled", stDis);
      setTriple("focused", stFoc);
      elLog.style.setProperty("--u-bf-lw", `${lw}px`);
      elLog.style.setProperty("--u-bf-rw", `${rw}px`);
      elLog.style.setProperty("--u-bf-h", `${fh}px`);
      elLog.style.setProperty("--u-bf-min-w", `${fw}px`);
      if (bf.font) {
        const rf = resolveFontFamilyCss(bf.font);
        if (rf.cssFamily) elLog.style.setProperty("--u-bf-font", rf.cssFamily);
        else elLog.style.removeProperty("--u-bf-font");
        if (rf.loadFile && rf.familyId) onEnsureCustomFont?.(rf.familyId, rf.loadFile);
      } else {
        elLog.style.removeProperty("--u-bf-font");
      }
      elLog.classList.add("u-has-bframe");
      const wasActive = bframeActive;
      bframeActive = true;
      if (!wasActive) onButtonFrameChange?.(true);
    };
    img.onerror = () => {
      if (seq === bframeLoadSeq) clearButtonFrame(true);
    };
    img.src = url;
  }

  function applyCanvasTextpane(scene) {
    if (!elLog) return;
    const tp = scene?.textpane;
    const hide = Boolean(scene?.textpane_hide);
    let left = 20;
    let top = 20;
    let w = Math.max(100, canvasW - 40);
    let h = Math.max(100, canvasH - 40);
    if (Array.isArray(tp) && tp.length >= 4 && Number(tp[2]) > 0 && Number(tp[3]) > 0) {
      left = Number(tp[0]) || 0;
      top = Number(tp[1]) || 0;
      w = Number(tp[2]);
      h = Number(tp[3]);
    }
    const maxW = Math.max(40, canvasW - Math.max(0, left));
    const maxH = Math.max(40, canvasH - Math.max(0, top));
    w = Math.min(w, maxW);
    h = Math.min(h, maxH);
    const pad = scene?.textpane_pad;
    const px = Array.isArray(pad) && pad.length >= 2 ? Number(pad[0]) || 0 : 0;
    const py = Array.isArray(pad) && pad.length >= 2 ? Number(pad[1]) || 0 : 0;
    const bgc = isValidCssHexColor(scene?.textpane_bgcolor) ? scene.textpane_bgcolor : "";
    const bdc = isValidCssHexColor(scene?.textpane_bordercolor) ? scene.textpane_bordercolor : "";
    const tfont = String(scene?.text_font || "");
    const sig = `${hide}|${left},${top},${w},${h}|${px},${py}|${bgc}|${bdc}|${tfont}`;
    if (sig === lastTextpaneSig) {
      syncTextpanePassthrough(scene);
      return;
    }
    lastTextpaneSig = sig;

    elLog.classList.toggle("u-textpane-hidden", hide);
    elLog.style.left = `${left}px`;
    elLog.style.top = `${top}px`;
    elLog.style.width = `${w}px`;
    elLog.style.height = `${h}px`;
    elLog.style.padding = `${Math.max(0, py)}px ${Math.max(0, px)}px`;
    elLog.style.backgroundColor = bgc;
    elLog.style.border = bdc ? `1px solid ${bdc}` : "";
    if (tfont && typeof elLog.style?.setProperty === "function") {
      const rf = resolveFontFamilyCss(tfont);
      if (rf.cssFamily) elLog.style.setProperty("--u-canvas-font", rf.cssFamily);
      else elLog.style.removeProperty?.("--u-canvas-font");
      if (rf.size) elLog.style.setProperty("--u-canvas-font-size", `${rf.size}px`);
      else elLog.style.removeProperty?.("--u-canvas-font-size");
      if (rf.loadFile && rf.familyId) onEnsureCustomFont?.(rf.familyId, rf.loadFile);
    } else if (typeof elLog.style?.removeProperty === "function") {
      elLog.style.removeProperty("--u-canvas-font");
      elLog.style.removeProperty("--u-canvas-font-size");
    }
    syncTextpanePassthrough(scene);
  }

  function syncTextpanePassthrough(scene) {
    if (!elLog || !isWorldMode()) return;
    const hasBg = isValidCssHexColor(scene?.textpane_bgcolor);
    const scrollable = (Number(elLog.scrollHeight) || 0) > (Number(elLog.clientHeight) || 0) + 2;
    const hasContent = Boolean(elLog.textContent && elLog.textContent.trim()) ||
      Boolean(elLog.querySelector?.(".u-btn, .u-link, .u-input, .u-img"));
    const passthrough = !hasBg && (!hasContent || !scrollable);
    elLog.classList.toggle("u-tp-passthrough", passthrough);
  }

  function syncStaticSkinDecors(scene, tpZ, bgTarget, fgTarget) {
    const skinDecors = (isWorldMode() && Array.isArray(scene?.decors)) ? scene.decors : [];
    let skinKey = "";
    if (skinDecors.length) {
      skinKey = String(tpZ);
      for (let i = 0; i < skinDecors.length; ++i) {
        const sd = skinDecors[i];
        skinKey += `|${sd.tex || sd.file || ""},${sd.x || 0},${sd.y || 0},${sd.z ?? ""},${sd.tx || 0},${sd.ty || 0},${sd.w || 0},${sd.h || 0},${sd.flipx ? 1 : 0}${sd.flipy ? 1 : 0}`;
      }
    }
    if (skinKey === lastStaticSkinKey) return;
    lastStaticSkinKey = skinKey;

    for (const target of [bgTarget, fgTarget]) {
      for (const old of Array.from(target.children)) {
        if (old.classList?.contains("u-decor-skin")) old.remove();
      }
    }
    bgStaticCount = 0;
    fgStaticCount = 0;

    const firstBgDyn = bgTarget.children[0] || null;
    const firstFgDyn = fgTarget.children[0] || null;
    for (const sd of skinDecors) {
      const el = buildStaticSkinDecorEl(sd);
      if (!el) continue;
      const z = typeof sd.z === "number" ? sd.z : 100;
      if (z < tpZ) {
        fgTarget.insertBefore(el, firstFgDyn);
        fgStaticCount++;
      } else {
        bgTarget.insertBefore(el, firstBgDyn);
        bgStaticCount++;
      }
    }
  }

  function render(screen, mode = "off") {
    const nextMode = (mode === "fit" || mode === "fit-w" || mode === "fit-h" || mode === "canvas" || mode === "adaptive") ? mode : "off";
    if (nextMode === "off") {
      clear();
      return;
    }

    const scene = screen?.scene || null;
    lastScene = scene;
    const decors = Array.isArray(screen?.decors) ? screen.decors : [];
    const tpZ = typeof scene?.textpane_z === "number" ? scene.textpane_z : 0;

    if (isWorldMode(nextMode)) {
      const nextW = (scene && Number(scene.w) > 0) ? Math.round(scene.w) : 800;
      const nextH = (scene && Number(scene.h) > 0) ? Math.round(scene.h) : 600;
      if (isFitMode(nextMode)) lastFitMode = nextMode;
      const modeChanged = activeMode !== nextMode;
      const dimsChanged = modeChanged || nextW !== canvasW || nextH !== canvasH;
      canvasW = nextW;
      canvasH = nextH;
      if (dimsChanged) {
        fitted = isFitMode(nextMode);
        pinchScale = 0;
      }
      activeMode = nextMode;
      ensureCanvasDom();
      applyCanvasTextpane(scene);
      if (dimsChanged) {
        applyCanvasScale();
        if (fitted && canvasScrollEl) {
          canvasScrollEl.scrollLeft = 0;
          canvasScrollEl.scrollTop = 0;
        }
      }
    } else {
      const modeChanged = activeMode !== "adaptive";
      activeMode = "adaptive";
      ensureAdaptiveDom();
      if (modeChanged) {
        onFitStateChange?.({ active: false, fitted: false, needsFitBtn: false });
      }
    }

    const bgTarget = isWorldMode() ? bgLayerEl : adaptiveBgEl;
    const fgTarget = isWorldMode() ? fgLayerEl : adaptiveFgEl;
    if (!bgTarget || !fgTarget) return;

    syncStaticSkinDecors(scene, tpZ, bgTarget, fgTarget);

    const seenKeys = new Set();
    const bgOrdered = [];
    const fgOrdered = [];
    let nextHasDraggable = false;
    let nextHasHoverable = false;

    for (let i = 0; i < decors.length; ++i) {
      const d = decors[i];
      if (d?.draggable && d?.enabled !== false) nextHasDraggable = true;
      if (d?.has_hover && d?.enabled !== false) nextHasHoverable = true;
      const key = d?.name ? String(d.name) : `__idx_${i}`;
      seenKeys.add(key);
      const type = String(d?.type || "").toUpperCase();
      const isInteractive = Boolean(d?.action_id) && d?.enabled !== false &&
        (type === "CLICKAREA" || type === "IMGBUTTON" || type === "TEXTBUTTON");

      let entry = decorNodes.get(key);
      if (!entry || entry.type !== type || entry.isInteractive !== isInteractive) {
        entry?.el?.remove();
        entry = createDecorEntry(d, type, isInteractive);
        decorNodes.set(key, entry);
      }
      updateDecorEntry(entry, d);

      const z = typeof d?.z === "number" ? d.z : 0;
      if (z < tpZ) fgOrdered.push(entry.el);
      else bgOrdered.push(entry.el);
    }

    for (const [key, entry] of Array.from(decorNodes.entries())) {
      if (!seenKeys.has(key)) {
        entry.el.remove();
        decorNodes.delete(key);
      }
    }

    reconcileLayerOrder(bgTarget, bgOrdered, bgStaticCount);
    reconcileLayerOrder(fgTarget, fgOrdered, fgStaticCount);

    hasDraggable = nextHasDraggable;
    hasHoverable = nextHasHoverable;
    if (!hasDraggable && dragPointerId !== null) {
      cancelActiveDrag();
    }
    syncPointerListeners(true);
    syncButtonFrame(scene);

    wantsAnim = Boolean(screen?.decor_anim);
    syncAnimLoop();
  }

  function syncTheme() {
    if (activeMode !== "off" && lastScene) {
      syncButtonFrame(lastScene);
    }
  }

  function setPaused(paused) {
    animPaused = Boolean(paused);
    if (animPaused) cancelActiveDrag();
    syncAnimLoop();
  }

  function toggleFit() {
    if (!isWorldMode()) return false;
    pinchScale = 0;
    fitted = !fitted;
    activeMode = fitted ? lastFitMode : "canvas";
    applyCanvasScale();
    if (fitted && canvasScrollEl) {
      canvasScrollEl.scrollLeft = 0;
      canvasScrollEl.scrollTop = 0;
    }
    return true;
  }

  function resetView() {
    if (!isWorldMode()) return false;
    pinchScale = 0;
    fitted = isFitMode();
    applyCanvasScale();
    if (canvasScrollEl) {
      canvasScrollEl.scrollLeft = 0;
      canvasScrollEl.scrollTop = 0;
    }
    return true;
  }

  function onResize() {
    if (isWorldMode()) {
      applyCanvasScale();
      syncTextpanePassthrough(lastScene);
    }
  }

  function clear() {
    cancelActiveDrag();
    wantsAnim = false;
    stopAnimLoop();
    hasDraggable = false;
    hasHoverable = false;
    activeMode = "off";
    lastFitMode = "fit";
    lastScene = null;
    clearButtonFrame(true);
    syncPointerListeners(false);
    pinchScale = 0;
    fitted = true;
    unmountCanvasDom();
    unmountAdaptiveDom();
    resetDecorCaches();
    onFitStateChange?.({ active: false, fitted: false, needsFitBtn: false });
  }

  return {
    render,
    clear,
    syncTheme,
    setPaused,
    toggleFit,
    resetView,
    onResize,
    getMode: () => activeMode,
    isCanvasActive: () => isWorldMode(),
    isAnimating: () => Boolean(rafId),
    hasButtonFrame: () => bframeActive,
  };
}