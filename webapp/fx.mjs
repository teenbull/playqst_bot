/**
 * Лениво подгружаемый модуль визуальных и тактильных эффектов Mini App (zero-deps).
 * Canvas 2D (частицы с гравитацией, ударные волны) + Web Animations API (тряска, вспышка)
 * + Telegram HapticFeedback. Не требует ни одной строки в style.css.
 */

function readThemePalette(doc) {
  const cs = doc.defaultView?.getComputedStyle?.(doc.documentElement);
  const pick = (prop, fallback) => (cs?.getPropertyValue(prop) || "").trim() || fallback;
  return {
    fg: pick("--fg", "#e5e7eb"),
    accent: pick("--accent", "#3b82f6"),
    ok: pick("--ok", "#48b758"),
    fav: pick("--fav", "#eab308"),
    cycle: pick("--cycle", "#a855f7"),
    danger: pick("--danger", "#ef4444"),
  };
}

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
      if (fxName === "firework" || fxName === "celebration" || fxName === "blast" || fxName === "colorburst" || fxName === "wave" || fxName === "sparks") {
        hf.notificationOccurred?.("success");
      } else if (fxName === "boom" || fxName === "earthquake") {
        hf.impactOccurred?.("heavy");
      } else if (fxName === "pulse" || fxName === "flash") {
        hf.impactOccurred?.("medium");
      }
    } catch {
      /* ignore old WebView */
    }
  }

  function runConfettiFirework(confettiFn, fx, gen) {
    const rawDur = Number(fx.duration);
    const duration = rawDur > 0 ? (rawDur <= 30 ? rawDur * 1000 : rawDur) : 2000;
    const animationEnd = Date.now() + duration;
    const defaults = { startVelocity: 30, spread: 360, ticks: 60, zIndex: 1000 };
    const randomInRange = (min, max) => Math.random() * (max - min) + min;
    const baseCount = Number(fx.count) > 0 ? fx.count : 50;
    const extra = fx.color ? { colors: [fx.color] } : {};

    if (typeof confettiFn.reset === "function") {
      activeConfettiReset = () => confettiFn.reset();
    }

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

  function runConfettiCelebration(confettiFn, fx, gen) {
    const rawDur = Number(fx.duration);
    const duration = rawDur > 0 ? (rawDur <= 30 ? rawDur * 1000 : rawDur) : 3000;
    const animationEnd = Date.now() + duration;
    const colors = fx.color ? [fx.color] : ["#FF6B6B", "#4ECDC4", "#FFE66D", "#95E1D3", "#F38181"];

    if (typeof confettiFn.reset === "function") {
      activeConfettiReset = () => confettiFn.reset();
    }

    const iv = setInterval(() => {
      if (gen !== fxGen || Date.now() >= animationEnd) {
        clearInterval(iv);
        return;
      }
      confettiFn({
        particleCount: 2,
        spread: 100,
        angle: 90,
        origin: { x: Math.random(), y: 1.1 },
        startVelocity: 8,
        gravity: 0.1,
        decay: 0.98,
        scalar: 1,
        zIndex: 1000,
        colors,
      });
    }, 80);
    intervals.push(iv);
  }

  function runConfettiBlast(confettiFn, fx) {
    if (typeof confettiFn.reset === "function") {
      activeConfettiReset = () => confettiFn.reset();
    }
    const extra = fx.color ? { colors: [fx.color] } : {};
    confettiFn({
      particleCount: Number(fx.count) > 0 ? fx.count : 150,
      spread: 100,
      origin: { y: 0.6 },
      zIndex: 1000,
      ...extra,
    });
  }

  function runConfettiColorBurst(confettiFn, fx) {
    if (typeof confettiFn.reset === "function") {
      activeConfettiReset = () => confettiFn.reset();
    }
    const colors = fx.color ? [fx.color] : ["#FF6B6B", "#4ECDC4", "#FFE66D", "#95E1D3", "#F38181"];
    confettiFn({
      particleCount: Number(fx.count) > 0 ? fx.count : 250,
      spread: 150,
      origin: { x: 0.5, y: 0.5 },
      startVelocity: 50,
      gravity: 1,
      colors,
      shapes: ["square"],
      zIndex: 1000,
    });
  }

  function runConfettiWave(confettiFn, fx, gen) {
    const rawDur = Number(fx.duration);
    const duration = rawDur > 0 ? (rawDur <= 30 ? rawDur * 1000 : rawDur) : 1000;
    const animationEnd = Date.now() + duration;
    const colors = fx.color ? [fx.color] : ["#667eea", "#764ba2", "#f093fb"];
    if (typeof confettiFn.reset === "function") {
      activeConfettiReset = () => confettiFn.reset();
    }
    const step = () => {
      if (gen !== fxGen) return;
      const nowMs = Date.now();
      const progress = Math.min(1, Math.max(0, (nowMs - (animationEnd - duration)) / duration));
      confettiFn({
        particleCount: 10,
        spread: 40,
        origin: { x: 0.5, y: 0.5 },
        angle: progress * 360,
        startVelocity: 30 + progress * 20,
        gravity: 0.5,
        colors,
        zIndex: 1000,
      });
      if (nowMs < animationEnd) {
        const t = setTimeout(step, 16);
        timers.push(t);
      }
    };
    step();
  }

  function runShake(duration = 560, intensity = 1) {
    if (!stageEl || typeof stageEl.animate !== "function") return;
    const amp = Math.min(14, Math.max(2, 6 * intensity));
    const anim = stageEl.animate(
      [
        { transform: "translate3d(0, 0, 0)" },
        { transform: `translate3d(${-amp}px, ${amp * 0.4}px, 0)` },
        { transform: `translate3d(${amp}px, ${-amp * 0.35}px, 0)` },
        { transform: `translate3d(${-amp * 0.75}px, ${-amp * 0.35}px, 0)` },
        { transform: `translate3d(${amp * 0.65}px, ${amp * 0.3}px, 0)` },
        { transform: `translate3d(${-amp * 0.35}px, ${amp * 0.15}px, 0)` },
        { transform: `translate3d(${amp * 0.2}px, ${-amp * 0.1}px, 0)` },
        { transform: "translate3d(0, 0, 0)" },
      ],
      { duration, easing: "cubic-bezier(0.36, 0.07, 0.19, 0.97)" }
    );
    activeAnims.push(anim);
  }

  function runFlash(doc, color, duration = 420, peak = 0.28) {
    const el = doc.createElement("div");
    el.setAttribute("aria-hidden", "true");
    el.style.cssText =
      "position:fixed;inset:0;pointer-events:none;z-index:46;opacity:0;" +
      `background:${color};`;
    (doc.body || doc.documentElement).appendChild(el);
    activeNodes.push(el);
    if (typeof el.animate === "function") {
      const anim = el.animate(
        [{ opacity: peak }, { opacity: 0 }],
        { duration, easing: "cubic-bezier(0.22, 1, 0.36, 1)", fill: "forwards" }
      );
      activeAnims.push(anim);
      anim.onfinish = () => el.remove();
    } else {
      timers.push(setTimeout(() => el.remove(), duration));
    }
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
        const twinkle = p.twinkle ? 0.72 + 0.28 * Math.sin(p.age * 30 + p.seed) : 1;
        const baseAlpha = p.bright ? Math.pow(ratio, 0.72) * twinkle : ratio * ratio * twinkle;
        const rad = Math.max(0.9, p.size * (0.48 + 0.52 * ratio));
        ctx.save();
        ctx.globalAlpha = Math.max(0, Math.min(1, baseAlpha));
        if (p.trail) {
          ctx.strokeStyle = p.color;
          ctx.lineWidth = Math.max(1.1, p.size * (p.bright ? 1.15 : 1) * ratio);
          ctx.lineCap = "round";
          ctx.beginPath();
          ctx.moveTo(prevX, prevY);
          ctx.lineTo(p.x, p.y);
          ctx.stroke();
        }
        if (p.bright) {
          ctx.save();
          ctx.globalAlpha = Math.max(0, Math.min(0.42, baseAlpha * 0.36));
          ctx.fillStyle = p.color;
          ctx.beginPath();
          ctx.arc(p.x, p.y, rad * 2.1, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        }
        ctx.fillStyle = p.color;
        ctx.beginPath();
        ctx.arc(p.x, p.y, rad, 0, Math.PI * 2);
        ctx.fill();
        if (p.bright) {
          ctx.fillStyle = "#ffffff";
          ctx.beginPath();
          ctx.arc(p.x, p.y, Math.max(0.6, rad * 0.45), 0, Math.PI * 2);
          ctx.fill();
        }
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
    const pal = readThemePalette(doc);
    const now = performance.now();
    const gen = fxGen;
    const particles = [];
    const rings = [];

    for (const fx of list) {
      const name = fx.name;
      if (name === "firework" || name === "celebration" || name === "blast" || name === "colorburst" || name === "wave") {
        ensureConfetti(doc).then((confettiFn) => {
          if (!confettiFn || gen !== fxGen) return;
          if (name === "firework") runConfettiFirework(confettiFn, fx, gen);
          else if (name === "celebration") runConfettiCelebration(confettiFn, fx, gen);
          else if (name === "blast") runConfettiBlast(confettiFn, fx);
          else if (name === "colorburst") runConfettiColorBurst(confettiFn, fx);
          else runConfettiWave(confettiFn, fx, gen);
        });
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
              trail: true,
              twinkle: true,
              bright: true,
              seed: Math.random() * 10,
            });
          }
        });
      } else if (name === "pulse") {
        const cx = w * 0.5;
        const cy = h * 0.46;
        const c = fx.color || pal.ok;
        rings.push({
          x: cx,
          y: cy,
          r0: 8,
          r1: Math.min(w, h) * 0.44,
          startAt: now,
          duration: fx.duration || 620,
          color: c,
          lineWidth: 3.2,
          alpha: 0.78,
        });
        for (let i = 0; i < 28; ++i) {
          const ang = (Math.PI * 2 * i) / 28 + Math.random() * 0.15;
          const spd = 120 + Math.random() * 160;
          particles.push({
            x: cx,
            y: cy,
            vx: Math.cos(ang) * spd,
            vy: Math.sin(ang) * spd,
            gravity: 120,
            drag: 0.94,
            size: 2.2 + Math.random() * 1.6,
            color: i % 2 === 0 ? c : pal.fav,
            startAt: now,
            age: 0,
            life: 0.55 + Math.random() * 0.35,
            trail: true,
            twinkle: false,
            seed: 0,
          });
        }
        runFlash(doc, c, 320, 0.14);
      } else if (name === "boom") {
        const cx = w * 0.5;
        const cy = h * 0.48;
        const c = fx.color || pal.danger;
        rings.push(
          {
            x: cx,
            y: cy,
            r0: 10,
            r1: Math.min(w, h) * 0.48,
            startAt: now,
            duration: 560,
            color: c,
            lineWidth: 4.5,
            alpha: 0.85,
          },
          {
            x: cx,
            y: cy,
            r0: 6,
            r1: Math.min(w, h) * 0.32,
            startAt: now + 70,
            duration: 480,
            color: pal.fav,
            lineWidth: 2.5,
            alpha: 0.7,
          }
        );
        for (let i = 0; i < 36; ++i) {
          const ang = Math.random() * Math.PI * 2;
          const spd = 85 + Math.random() * 220;
          particles.push({
            x: cx,
            y: cy,
            vx: Math.cos(ang) * spd,
            vy: Math.sin(ang) * spd - 20,
            gravity: 260,
            drag: 0.935,
            size: 2.4 + Math.random() * 2.4,
            color: i % 3 === 0 ? pal.fav : c,
            startAt: now,
            age: 0,
            life: 0.65 + Math.random() * 0.45,
            trail: true,
            twinkle: false,
            seed: 0,
          });
        }
        runShake(fx.duration || 620, fx.intensity || 1.25);
        runFlash(doc, c, 360, 0.24);
      } else if (name === "earthquake") {
        runShake(fx.duration || 680, fx.intensity || 1.1);
      } else if (name === "flash") {
        runFlash(doc, fx.color || pal.fg, fx.duration || 420, 0.26);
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
