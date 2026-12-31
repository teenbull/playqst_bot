/**
 * Ленивый контроллер декораторов и фиксированного холста skin.xml для playqst webapp (Этап E1).
 * Загружается динамически через import("./decor.mjs") только когда в экране есть decors[] или scene.
 *
 * Два честных режима (1-в-1 с десктопным fireurq-sdl) + off:
 * - "canvas": фиксированный логический холст W×H (skin.xml или 800×600),
 *   где #log позиционируется по textpane, с переключением fit ↔ 1:1 и 2-пальцевым pinch-zoom.
 * - "adaptive": слои декораторов над/под #log в реальных CSS-размерах экрана.
 * - "off": декораторы отключены, обычный текстовый режим.
 */

import { clamp, isValidCssHexColor, resolveFontFamilyCss } from "./logic.mjs";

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

function buildDecorTransform(d) {
  const parts = [];
  const angle = Number(d.angle) || 0;
  const sx = typeof d.sx === "number" && Number.isFinite(d.sx) ? d.sx : 1;
  const sy = typeof d.sy === "number" && Number.isFinite(d.sy) ? d.sy : 1;
  const fx = d.flipx ? -1 : 1;
  const fy = d.flipy ? -1 : 1;
  if (angle) parts.push(`rotate(${angle}deg)`);
  if (sx * fx !== 1 || sy * fy !== 1) parts.push(`scale(${sx * fx}, ${sy * fy})`);
  return parts.join(" ");
}

function applyCommonDecorStyles(el, d) {
  const hotx = Number(d.hotx) || 0;
  const hoty = Number(d.hoty) || 0;
  const left = (Number(d.x) || 0) - hotx;
  const top = (Number(d.y) || 0) - hoty;
  el.style.left = `${left}px`;
  el.style.top = `${top}px`;
  if (typeof d.w === "number" && d.w > 0) el.style.width = `${d.w}px`;
  if (typeof d.h === "number" && d.h > 0) el.style.height = `${d.h}px`;
  if (hotx || hoty) el.style.transformOrigin = `${hotx}px ${hoty}px`;
  const tf = buildDecorTransform(d);
  if (tf) el.style.transform = tf;
  if (typeof d.alpha === "number" && d.alpha >= 0 && d.alpha < 255) {
    el.style.opacity = (d.alpha / 255).toFixed(3);
  }
  if (Array.isArray(d.clip) && d.clip.length >= 4) {
    const [cx, cy, cw, ch] = d.clip;
    const w = Number(d.w) || 0;
    const h = Number(d.h) || 0;
    if (w > 0 && h > 0) {
      const topInset = Math.max(0, cy);
      const leftInset = Math.max(0, cx);
      const rightInset = Math.max(0, w - (cx + cw));
      const bottomInset = Math.max(0, h - (cy + ch));
      el.style.clipPath = `inset(${topInset}px ${rightInset}px ${bottomInset}px ${leftInset}px)`;
    }
  }
  if (d.alt) {
    el.setAttribute("aria-label", String(d.alt));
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
  onFitStateChange,
}) {
  let activeMode = "off"; // "off" | "canvas" | "adaptive"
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

  // Pinch-zoom state
  let pinchStartDist = 0;
  let pinchStartScale = 1;
  let pinchMidRatioX = 0.5;
  let pinchMidRatioY = 0.5;

  function computeFitScale() {
    if (!elStage || canvasW <= 0 || canvasH <= 0) return 1;
    const availW = Math.max(160, elStage.clientWidth || window.innerWidth || 360);
    const availH = Math.max(160, elStage.clientHeight || window.innerHeight || 500);
    const s = Math.min(availW / canvasW, availH / canvasH, 1);
    return clamp(s, 0.2, 1);
  }

  function currentScale() {
    if (pinchScale > 0) return pinchScale;
    return fitted ? computeFitScale() : 1;
  }

  function applyCanvasScale() {
    if (activeMode !== "canvas" || !canvasWorldEl || !canvasSizerEl) return;
    const s = currentScale();
    canvasWorldEl.style.width = `${canvasW}px`;
    canvasWorldEl.style.height = `${canvasH}px`;
    canvasWorldEl.style.transform = `scale(${s})`;
    canvasSizerEl.style.width = `${Math.ceil(canvasW * s)}px`;
    canvasSizerEl.style.height = `${Math.ceil(canvasH * s)}px`;
    const needsFitBtn = computeFitScale() < 0.99;
    onFitStateChange?.({ active: true, fitted: fitted && pinchScale === 0, needsFitBtn });
  }

  function resetLogInlineStyles() {
    if (!elLog) return;
    elLog.classList.remove("u-canvas-textpane", "u-textpane-hidden");
    elLog.style.left = "";
    elLog.style.top = "";
    elLog.style.width = "";
    elLog.style.height = "";
    elLog.style.padding = "";
    elLog.style.backgroundColor = "";
    elLog.style.borderColor = "";
    elLog.style.borderWidth = "";
    elLog.style.borderStyle = "";
    elLog.style.zIndex = "";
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
    }
    elStage?.classList.remove("is-decor-canvas");
  }

  function unmountAdaptiveDom() {
    if (adaptiveBgEl) {
      adaptiveBgEl.remove();
      adaptiveBgEl = null;
    }
    if (adaptiveFgEl) {
      adaptiveFgEl.remove();
      adaptiveFgEl = null;
    }
    elStage?.classList.remove("is-decor-adaptive");
  }

  function bindPinchZoom(scrollEl) {
    const touchDist = (t0, t1) => Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY);
    scrollEl.addEventListener("touchstart", (ev) => {
      if (ev.touches.length === 2) {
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
        const fitS = computeFitScale();
        const maxS = Math.max(1.5, fitS * 3);
        const nextS = clamp(pinchStartScale * (dist / pinchStartDist), fitS, maxS);
        pinchScale = Math.abs(nextS - fitS) < 0.02 ? 0 : nextS;
        if (pinchScale === 0) fitted = true;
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
      canvasScrollEl = document.createElement("div");
      canvasScrollEl.className = "u-canvas-scroll";
      canvasSizerEl = document.createElement("div");
      canvasSizerEl.className = "u-canvas-sizer";
      canvasWorldEl = document.createElement("div");
      canvasWorldEl.className = "u-canvas-world";
      bgLayerEl = document.createElement("div");
      bgLayerEl.className = "u-decor-layer u-decor-bg";
      fgLayerEl = document.createElement("div");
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
      adaptiveBgEl = document.createElement("div");
      adaptiveBgEl.className = "u-decor-layer u-decor-adaptive-bg";
      if (elLog && elLog.parentNode === elStage) {
        elStage.insertBefore(adaptiveBgEl, elLog);
      } else {
        elStage.appendChild(adaptiveBgEl);
      }
    }
    if (!adaptiveFgEl) {
      adaptiveFgEl = document.createElement("div");
      adaptiveFgEl.className = "u-decor-layer u-decor-adaptive-fg";
      document.body.appendChild(adaptiveFgEl);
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
    const box = document.createElement("div");
    box.className = "u-decor-item u-decor-skin";
    box.style.left = `${Number(sd.x) || 0}px`;
    box.style.top = `${Number(sd.y) || 0}px`;
    if (w > 0) box.style.width = `${w}px`;
    if (h > 0) box.style.height = `${h}px`;
    if (sd.flipx || sd.flipy) {
      box.style.transform = `scale(${sd.flipx ? -1 : 1}, ${sd.flipy ? -1 : 1})`;
    }
    const img = document.createElement("img");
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

  function buildDecorEl(d) {
    const type = String(d.type || "").toUpperCase();
    const isInteractive = Boolean(d.action_id) && d.enabled !== false &&
      (type === "CLICKAREA" || type === "IMGBUTTON" || type === "TEXTBUTTON");

    const el = document.createElement(isInteractive ? "button" : "div");
    if (isInteractive) el.type = "button";
    el.className = `u-decor-item u-decor-${type.toLowerCase()}`;
    if (d.name) el.dataset.decor = String(d.name);
    if (isInteractive) {
      el.classList.add("is-interactive");
      el.addEventListener("click", (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        onAction?.(d.action_id, d.text || "", Boolean(d.is_menu));
      });
    } else if (type === "TEXT") {
      el.classList.add("u-decor-text-box");
    }

    applyCommonDecorStyles(el, d);

    if (type === "RECT") {
      const c1 = isValidCssHexColor(d.color) ? d.color : "";
      const c2 = isValidCssHexColor(d.color2) ? d.color2 : "";
      if (c1 && c2 && (d.grad === 1 || d.grad === 2)) {
        const dir = d.grad === 2 ? "to right" : "to bottom";
        el.style.background = `linear-gradient(${dir}, ${c1}, ${c2})`;
      } else if (c1) {
        el.style.backgroundColor = c1;
      }
      return el;
    }

    if (type === "IMAGE" || type === "GIF" || type === "ANIMATION" || type === "SVG" || type === "IMGBUTTON") {
      const url = resolveDecorAssetUrl(assetResolver, d.tex);
      if (url) {
        const img = document.createElement("img");
        img.src = url;
        img.alt = d.alt ? String(d.alt) : "";
        img.draggable = false;
        const hasRect = Array.isArray(d.rect) && d.rect.length >= 4 && d.rect[2] > 0 && d.rect[3] > 0;
        if (hasRect && !isInlineSvg(d.tex)) {
          const [tx, ty, fw, fh] = d.rect;
          el.style.overflow = "hidden";
          if (!d.w) el.style.width = `${fw}px`;
          if (!d.h) el.style.height = `${fh}px`;
          img.className = "u-decor-sprite-img";
          const frameIdx = type === "ANIMATION" ? (Number(d.frame) || 0) : 0;
          const offX = tx + (frameIdx > 0 ? frameIdx * fw : 0);
          img.style.left = `${-offX}px`;
          img.style.top = `${-ty}px`;
        } else {
          img.className = "u-decor-img";
        }
        el.appendChild(img);
      }
      return el;
    }

    if (type === "TEXT") {
      if (isValidCssHexColor(d.color)) el.style.color = d.color;
      if (d.align === "center" || d.align === "right" || d.align === "left") {
        el.style.textAlign = d.align;
      }
      if (d.font) {
        const rf = resolveFontFamilyCss(d.font);
        if (rf.cssFamily) el.style.fontFamily = rf.cssFamily;
        if (rf.loadFile && rf.familyId) onEnsureCustomFont?.(rf.familyId, rf.loadFile);
      }
      if (Array.isArray(d.text_segs) && d.text_segs.length > 0 && typeof renderTextSegments === "function") {
        renderTextSegments(el, d.text_segs);
      } else if (d.text) {
        el.textContent = String(d.text);
      }
      return el;
    }

    if (type === "TEXTBUTTON") {
      el.classList.add("u-btn");
      if (d.align === "center" || d.align === "right" || d.align === "left") {
        el.style.justifyContent = d.align === "center" ? "center" : (d.align === "right" ? "flex-end" : "flex-start");
        el.style.textAlign = d.align;
      }
      if (d.font) {
        const rf = resolveFontFamilyCss(d.font);
        if (rf.cssFamily) el.style.fontFamily = rf.cssFamily;
        if (rf.loadFile && rf.familyId) onEnsureCustomFont?.(rf.familyId, rf.loadFile);
      }
      if (d.icon) {
        const iUrl = resolveDecorAssetUrl(assetResolver, d.icon);
        if (iUrl) {
          const ic = document.createElement("img");
          ic.className = "u-decor-btn-icon";
          ic.src = iUrl;
          ic.alt = "";
          ic.draggable = false;
          el.appendChild(ic);
        }
      }
      el.appendChild(document.createTextNode(String(d.text || "")));
      return el;
    }

    // CLICKAREA: прозрачная кликабельная область
    return el;
  }

  function applyCanvasTextpane(scene) {
    if (!elLog) return;
    const tp = scene?.textpane;
    const hide = Boolean(scene?.textpane_hide);
    elLog.classList.toggle("u-textpane-hidden", hide);
    let left = 20;
    let top = 20;
    let w = Math.max(100, canvasW - 40);
    let h = Math.max(100, canvasH - 40);
    if (Array.isArray(tp) && tp.length >= 4 && Number(tp[2]) > 0 && Number(tp[3]) > 0) {
      left = Number(tp[0]) || 0;
      top = Number(tp[1]) || 0;
      w = Number(tp[2]);
      h = Number(tp[3]);
    } else if (tp && typeof tp === "object" && Number(tp.w) > 0 && Number(tp.h) > 0) {
      left = Number(tp.left) || 0;
      top = Number(tp.top) || 0;
      w = Number(tp.w);
      h = Number(tp.h);
    }
    elLog.style.left = `${left}px`;
    elLog.style.top = `${top}px`;
    elLog.style.width = `${w}px`;
    elLog.style.height = `${h}px`;
    const pad = scene?.textpane_pad;
    const px = Array.isArray(pad) && pad.length >= 2
      ? Number(pad[0]) || 0
      : (typeof scene?.textpane_padx === "number" ? scene.textpane_padx : 4);
    const py = Array.isArray(pad) && pad.length >= 2
      ? Number(pad[1]) || 0
      : (typeof scene?.textpane_pady === "number" ? scene.textpane_pady : 4);
    elLog.style.padding = `${Math.max(0, py)}px ${Math.max(0, px)}px`;
    if (isValidCssHexColor(scene?.textpane_bgcolor)) {
      elLog.style.backgroundColor = scene.textpane_bgcolor;
    } else {
      elLog.style.backgroundColor = "";
    }
    if (isValidCssHexColor(scene?.textpane_bordercolor)) {
      elLog.style.border = `1px solid ${scene.textpane_bordercolor}`;
    } else {
      elLog.style.border = "";
    }
  }

  function render(screen, mode = "off") {
    const nextMode = (mode === "canvas" || mode === "adaptive") ? mode : "off";
    if (nextMode === "off") {
      clear();
      return;
    }

    const scene = screen?.scene || null;
    const decors = Array.isArray(screen?.decors) ? screen.decors : [];
    const tpZ = typeof scene?.textpane_z === "number" ? scene.textpane_z : 0;

    if (nextMode === "canvas") {
      const nextW = (scene && Number(scene.w) > 0) ? Math.round(scene.w) : 800;
      const nextH = (scene && Number(scene.h) > 0) ? Math.round(scene.h) : 600;
      const dimsChanged = (activeMode !== "canvas") || nextW !== canvasW || nextH !== canvasH;
      canvasW = nextW;
      canvasH = nextH;
      if (dimsChanged) {
        fitted = true;
        pinchScale = 0;
      }
      activeMode = "canvas";
      ensureCanvasDom();
      applyCanvasTextpane(scene);
      applyCanvasScale();
    } else {
      activeMode = "adaptive";
      ensureAdaptiveDom();
      onFitStateChange?.({ active: false, fitted: false, needsFitBtn: false });
    }

    const bgTarget = activeMode === "canvas" ? bgLayerEl : adaptiveBgEl;
    const fgTarget = activeMode === "canvas" ? fgLayerEl : adaptiveFgEl;
    if (!bgTarget || !fgTarget) return;

    bgTarget.innerHTML = "";
    fgTarget.innerHTML = "";

    const bgFrag = document.createDocumentFragment();
    const fgFrag = document.createDocumentFragment();

    // 1. Статические декорации из skin.xml (в canvas-режиме)
    if (activeMode === "canvas" && Array.isArray(scene?.decors)) {
      for (const sd of scene.decors) {
        const el = buildStaticSkinDecorEl(sd);
        if (!el) continue;
        const z = typeof sd.z === "number" ? sd.z : 100;
        if (z < tpZ) fgFrag.appendChild(el);
        else bgFrag.appendChild(el);
      }
    }

    // 2. Динамические декораторы из F2DecorManager (уже Z-отсортированы в C11: дальние первыми)
    for (const d of decors) {
      const el = buildDecorEl(d);
      if (!el) continue;
      const z = typeof d.z === "number" ? d.z : 0;
      if (z < tpZ) fgFrag.appendChild(el);
      else bgFrag.appendChild(el);
    }

    bgTarget.appendChild(bgFrag);
    fgTarget.appendChild(fgFrag);
  }

  function toggleFit() {
    if (activeMode !== "canvas") return false;
    pinchScale = 0;
    fitted = !fitted;
    applyCanvasScale();
    if (fitted && canvasScrollEl) {
      canvasScrollEl.scrollLeft = 0;
      canvasScrollEl.scrollTop = 0;
    }
    return true;
  }

  function onResize() {
    if (activeMode === "canvas") {
      applyCanvasScale();
    }
  }

  function clear() {
    activeMode = "off";
    pinchScale = 0;
    fitted = true;
    unmountCanvasDom();
    unmountAdaptiveDom();
    onFitStateChange?.({ active: false, fitted: false, needsFitBtn: false });
  }

  return {
    render,
    clear,
    toggleFit,
    onResize,
    getMode: () => activeMode,
    isCanvasActive: () => activeMode === "canvas",
  };
}