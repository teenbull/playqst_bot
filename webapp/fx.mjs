/**
 * Лениво подгружаемый модуль визуальных и тактильных эффектов Mini App.
 * Содержит только реально используемые эффекты:
 * - confetti: декларативный запуск canvas-confetti (lib/confetti.browser.min.js) с options из catalog.json
 * - firework: оригинальный салют из jURQ на canvas-confetti
 * - boom: оригинальный взрыв из jURQ (тряска + инверсия + 8 лучей через Web Animations API + 2 залпа confetti)
 * - sparks: яркий канвасный салют искрами
 */

let confettiLoadPromise = null;

function ensureConfetti(doc) {
  const win = doc?.defaultView || globalThis;
  if (typeof win.confetti === "function") return Promise.resolve(win.confetti);
  if (!doc || typeof doc.createElement !== "function") return Promise.resolve(null);
  if (!confettiLoadPromise) {
    confettiLoadPromise = new Promise((resolve) => {
      const sc = doc.createElement("script");
      sc.src = "./lib/confetti.browser.min.js";
      sc.async = true;
      sc.onload = () => resolve(typeof win.confetti === "function" ? win.confetti : null);
      sc.onerror = () => {
        confettiLoadPromise = null;
        resolve(null);
      };
      (doc.head || doc.documentElement).appendChild(sc);
    });
  }
  return confettiLoadPromise;
}

export function createFxController({ stageEl, tg = null, isReducedMotion = () => false } = {}) {
  let rafId = 0;
  let canvasEl = null;
  let activeAnims = [];
  let activeNodes = [];
  let timers = [];
  let intervals = [];
  let fxGen = 0;
  let activeConfettiReset = null;

  function clearFx() {
    fxGen++;
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
    for (const id of timers) clearTimeout(id);
    timers = [];
    for (const id of intervals) clearInterval(id);
    intervals = [];
    if (typeof activeConfettiReset === "function") {
      try { activeConfettiReset(); } catch { /* ignore */ }
      activeConfettiReset = null;
    }
    for (const a of activeAnims) {
      try { a.cancel(); } catch { /* ignore */ }
    }
    activeAnims = [];
    for (const n of activeNodes) {
      try { n.remove(); } catch { /* ignore */ }
    }
    activeNodes = [];
    if (canvasEl) {
      try { canvasEl.remove(); } catch { /* ignore */ }
      canvasEl = null;
    }
  }

  function runHaptic(fxName) {
    const hf = tg?.HapticFeedback;
    if (!hf) return;
    try {
      if (fxName === "firework" || fxName === "confetti" || fxName === "sparks") {
        hf.notificationOccurred?.("success");
      } else if (fxName === "boom") {
        hf.impactOccurred?.("heavy");
      }
    } catch {
      /* ignore old WebView */
    }
  }

  function bindConfettiReset(confettiFn) {
    if (typeof confettiFn?.reset === "function") {
      activeConfettiReset = () => confettiFn.reset();
    }
  }

  function runConfettiCustom(confettiFn, fx) {
    bindConfettiReset(confettiFn);
    const payload = { zIndex: 1000, ...(fx.options || {}) };
    if (Number(fx.count) > 0 && payload.particleCount === undefined) {
      payload.particleCount = fx.count;
    }
    if (fx.color && !payload.colors) {
      payload.colors = [fx.color];
    }
    confettiFn(payload);
  }

  function runConfettiFirework(confettiFn, fx, gen) {
    const rawDur = Number(fx.duration);
    const duration = rawDur > 0 ? (rawDur <= 30 ? rawDur * 1000 : rawDur) : 2000;
    const animationEnd = Date.now() + duration;
    const defaults = { startVelocity: 30, spread: 360, ticks: 60, zIndex: 1000 };
    const randomInRange = (min, max) => Math.random() * (max - min) + min;
    const baseCount = Number(fx.count) > 0 ? fx.count : 50;
    const extra = { ...(fx.options || {}), ...(fx.color ? { colors: [fx.color] } : {}) };

    bindConfettiReset(confettiFn);

    const fireStep = () => {
      if (gen !== fxGen) return false;
      const timeLeft = animationEnd - Date.now();
      if (timeLeft <= 0) return false;
      const particleCount = Math.max(8, Math.round(baseCount * (timeLeft / duration)));
      confettiFn({ ...defaults, ...extra, particleCount, origin: { x: randomInRange(0.1, 0.3), y: Math.random() - 0.2 } });
      confettiFn({ ...defaults, ...extra, particleCount, origin: { x: randomInRange(0.7, 0.9), y: Math.random() - 0.2 } });
      return true;
    };

    fireStep();
    const iv = setInterval(() => {
      if (!fireStep()) clearInterval(iv);
    }, 250);
    intervals.push(iv);
  }

  function runShake(duration = 200, strengthPx = 40) {
    if (!stageEl || typeof stageEl.animate !== "function") return;
    const frames = [{ transform: "translate3d(0, 0, 0)" }];
    const steps = Math.max(4, Math.round(duration / 40));
    for (let i = 0; i < steps; ++i) {
      const dx = (Math.random() - 0.5) * strengthPx;
      const dy = (Math.random() - 0.5) * strengthPx;
      frames.push({ transform: `translate3d(${dx.toFixed(1)}px, ${dy.toFixed(1)}px, 0)` });
    }
    frames.push({ transform: "translate3d(0, 0, 0)" });
    const anim = stageEl.animate(frames, { duration, easing: "linear" });
    activeAnims.push(anim);
  }

  function runJurqBoom(doc, fx, gen) {
    /* 1. Короткая мощная тряска (jURQ: strength 80, duration 0.2s) */
    const rawDur = Number(fx.duration);
    const shakeMs = rawDur > 0 ? (rawDur <= 30 ? rawDur * 1000 : rawDur) : 200;
    const scale = Number(fx.intensity) > 0 ? fx.intensity : 1;
    runShake(shakeMs, Math.min(96, Math.max(20, 80 * scale)));

    /* 2. Краткая инверсия-вспышка body (jURQ: invert(1) contrast(2), 50ms yoyo) */
    const body = doc.body || doc.documentElement;
    if (body && typeof body.animate === "function") {
      const invAnim = body.animate(
        [
          { filter: "none" },
          { filter: "invert(1) contrast(2)", offset: 0.5 },
          { filter: "none" },
        ],
        { duration: 100, easing: "linear" }
      );
      activeAnims.push(invAnim);
    }

    /* 3. 8 чёрно-красных комиксных лучей из центра (jURQ: 8 rays, scaleX 0->1.5, 250ms expo.out) */
    if (body && typeof doc.createElement === "function") {
      const wrap = doc.createElement("div");
      wrap.setAttribute("aria-hidden", "true");
      wrap.style.cssText =
        "position:fixed;inset:0;pointer-events:none;z-index:9998;display:flex;justify-content:center;align-items:center;";
      for (let i = 0; i < 8; ++i) {
        const ray = doc.createElement("div");
        const angle = (360 / 8) * i;
        ray.style.cssText =
          `position:absolute;width:100vmax;height:50px;background:${i % 2 === 0 ? "#000" : "#F00"};` +
          "clip-path:polygon(0 40%, 100% 0, 100% 100%, 0 60%);transform-origin:center;";
        wrap.appendChild(ray);
        if (typeof ray.animate === "function") {
          const rAnim = ray.animate(
            [
              { transform: `rotate(${angle}deg) scaleX(0)`, opacity: 1 },
              { transform: `rotate(${angle}deg) scaleX(1.5)`, opacity: 0 },
            ],
            { duration: 250, easing: "cubic-bezier(0.16, 1, 0.3, 1)", fill: "forwards" }
          );
          activeAnims.push(rAnim);
        }
      }
      body.appendChild(wrap);
      activeNodes.push(wrap);
      timers.push(setTimeout(() => wrap.remove(), 300));
    }

    /* 4. Два залпа confetti: быстрые тёмные осколки + красно-белые круги */
    ensureConfetti(doc).then((confettiFn) => {
      if (!confettiFn || gen !== fxGen) return;
      bindConfettiReset(confettiFn);
      const origin = { x: 0.5, y: 0.5 };
      confettiFn({
        origin,
        particleCount: 100,
        spread: 360,
        startVelocity: 90,
        decay: 0.85,
        gravity: 0,
        colors: ["#000", "#222"],
        shapes: ["square"],
        scalar: 0.5,
        ticks: 40,
        zIndex: 1000,
      });
      confettiFn({
        origin,
        particleCount: 50,
        spread: 360,
        startVelocity: 60,
        decay: 0.9,
        gravity: 1,
        colors: ["#F00", "#FFF"],
        shapes: ["circle"],
        scalar: 0.8,
        ticks: 60,
        zIndex: 1000,
      });
    });
  }

  function startCanvas(doc, particles, rings) {
    const win = doc.defaultView || globalThis;
    const w = Math.max(1, win.innerWidth || stageEl?.clientWidth || 360);
    const h = Math.max(1, win.innerHeight || stageEl?.clientHeight || 640);
    const dpr = Math.min(2, Number(win.devicePixelRatio) || 1);

    canvasEl = doc.createElement("canvas");
    canvasEl.setAttribute("aria-hidden", "true");
    canvasEl.width = Math.round(w * dpr);
    canvasEl.height = Math.round(h * dpr);
    canvasEl.style.cssText =
      "position:fixed;inset:0;width:100%;height:100%;pointer-events:none;z-index:45;";
    (doc.body || doc.documentElement).appendChild(canvasEl);

    const ctx = canvasEl.getContext?.("2d");
    if (!ctx) {
      clearFx();
      return;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    let lastTs = performance.now();
    const tick = (now) => {
      const dt = Math.min(0.05, Math.max(0.004, (now - lastTs) / 1000));
      lastTs = now;
      ctx.clearRect(0, 0, w, h);

      let alive = 0;
      for (const r of rings) {
        if (now < r.startAt) {
          alive++;
          continue;
        }
        const t = (now - r.startAt) / r.duration;
        if (t >= 1) continue;
        alive++;
        const ease = 1 - Math.pow(1 - t, 3);
        const rad = r.r0 + (r.r1 - r.r0) * ease;
        ctx.save();
        ctx.globalAlpha = Math.max(0, (1 - t) * r.alpha);
        ctx.strokeStyle = r.color;
        ctx.lineWidth = Math.max(1, r.lineWidth * (1 - t * 0.65));
        ctx.beginPath();
        ctx.arc(r.x, r.y, rad, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }

      for (const p of particles) {
        if (now < p.startAt) {
          alive++;
          continue;
        }
        p.age += dt;
        if (p.age >= p.life) continue;
        alive++;
        const prevX = p.x;
        const prevY = p.y;
        const drag = Math.pow(p.drag, dt * 60);
        p.vx *= drag;
        p.vy = p.vy * drag + p.gravity * dt;
        p.x += p.vx * dt;
        p.y += p.vy * dt;

        const ratio = 1 - p.age / p.life;
        const twinkle = 0.72 + 0.28 * Math.sin(p.age * 30 + p.seed);
        const baseAlpha = Math.pow(ratio, 0.72) * twinkle;
        const rad = Math.max(0.9, p.size * (0.48 + 0.52 * ratio));
        ctx.save();
        ctx.globalAlpha = Math.max(0, Math.min(1, baseAlpha));
        ctx.strokeStyle = p.color;
        ctx.lineWidth = Math.max(1.1, p.size * 1.15 * ratio);
        ctx.lineCap = "round";
        ctx.beginPath();
        ctx.moveTo(prevX, prevY);
        ctx.lineTo(p.x, p.y);
        ctx.stroke();
        ctx.save();
        ctx.globalAlpha = Math.max(0, Math.min(0.42, baseAlpha * 0.36));
        ctx.fillStyle = p.color;
        ctx.beginPath();
        ctx.arc(p.x, p.y, rad * 2.1, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
        ctx.fillStyle = p.color;
        ctx.beginPath();
        ctx.arc(p.x, p.y, rad, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = "#ffffff";
        ctx.beginPath();
        ctx.arc(p.x, p.y, Math.max(0.6, rad * 0.45), 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }

      if (alive > 0 && canvasEl) {
        rafId = requestAnimationFrame(tick);
      } else {
        rafId = 0;
        if (canvasEl) {
          canvasEl.remove();
          canvasEl = null;
        }
      }
    };
    rafId = requestAnimationFrame(tick);
  }

  function triggerEffects(effects, { force = false } = {}) {
    if (!stageEl || !Array.isArray(effects) || !effects.length) return;
    const list = effects
      .map((e) => (typeof e === "string" ? { name: e } : e))
      .filter((e) => e && typeof e.name === "string");
    if (!list.length) return;

    runHaptic(list[0].name);
    if (!force && isReducedMotion()) return;

    clearFx();
    const doc = stageEl.ownerDocument || document;
    const win = doc.defaultView || globalThis;
    const w = Math.max(200, win.innerWidth || stageEl.clientWidth || 360);
    const h = Math.max(240, win.innerHeight || stageEl.clientHeight || 640);
    const now = performance.now();
    const gen = fxGen;
    const particles = [];
    const rings = [];

    for (const fx of list) {
      const name = fx.name;
      if (name === "confetti" || name === "firework") {
        ensureConfetti(doc).then((confettiFn) => {
          if (!confettiFn || gen !== fxGen) return;
          if (name === "confetti") runConfettiCustom(confettiFn, fx);
          else runConfettiFirework(confettiFn, fx, gen);
        });
      } else if (name === "boom") {
        runJurqBoom(doc, fx, gen);
      } else if (name === "sparks") {
        const colors = ["#ff4d6d", "#ffd166", "#06d6a0", "#4cc9f0", "#c77dff", "#ff9f1c", "#ffffff"];
        const bursts = [
          { x: w * 0.25, y: h * 0.28, delay: 0 },
          { x: w * 0.75, y: h * 0.24, delay: 180 },
          { x: w * 0.5, y: h * 0.34, delay: 360 },
          { x: w * 0.38, y: h * 0.22, delay: 540 },
        ];
        const perBurst = Math.min(52, Math.max(22, Math.round((fx.count || 112) / bursts.length)));
        bursts.forEach((b, bi) => {
          rings.push({
            x: b.x,
            y: b.y,
            r0: 6,
            r1: Math.min(w, h) * 0.2,
            startAt: now + b.delay,
            duration: 440,
            color: fx.color || colors[bi % colors.length],
            lineWidth: 2.8,
            alpha: 0.78,
          });
          for (let i = 0; i < perBurst; ++i) {
            const ang = (Math.PI * 2 * i) / perBurst + (Math.random() - 0.5) * 0.22;
            const spd = (115 + Math.random() * 170) * (Math.min(w, h) / 420);
            particles.push({
              x: b.x,
              y: b.y,
              vx: Math.cos(ang) * spd,
              vy: Math.sin(ang) * spd - 36,
              gravity: 235,
              drag: 0.964,
              size: 2.2 + Math.random() * 2.1,
              color: fx.color || colors[(i + bi) % colors.length],
              startAt: now + b.delay,
              age: 0,
              life: 1.05 + Math.random() * 0.55,
              seed: Math.random() * 10,
            });
          }
        });
      }
    }

    if (particles.length || rings.length) {
      startCanvas(doc, particles, rings);
    }
  }

  function destroy() {
    clearFx();
  }

  return { triggerEffects, clearFx, destroy };
}
