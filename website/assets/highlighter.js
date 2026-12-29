// Triggered organic neon highlighter engine for the mietkartei landing page.
// Renders clean, luminous #F5FF00 chisel-tip Textmarker strokes on per-section canvases
// behind the text. Instead of tying stroke progress directly to scroll pixels (which often
// happens out of the visitor's gaze), each highlight triggers smoothly once its phrase
// enters the reading zone, staggering beats naturally like a hand marking a page.

(() => {
  const stages = Array.from(document.querySelectorAll('[data-hl-stage]'));
  if (!stages.length) return;

  const root = document.documentElement;
  root.classList.add('has-highlighter');

  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const DPR = Math.min(window.devicePixelRatio || 1, 2);
  const STAGE_PAD = 24; // Keep the canvas inside the page's narrowest side padding.
  const MAX_PASSES = 3; // Tightly bounded organic re-passes on revisit, pure #F5FF00 (no darkening).

  function mulberry32(seed) {
    let a = seed >>> 0;
    return () => {
      a |= 0;
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function hashString(str) {
    let h = 2166136261;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }

  function clamp(v, min, max) {
    return v < min ? min : v > max ? max : v;
  }

  function easeOutQuart(t) {
    return 1 - Math.pow(1 - clamp(t, 0, 1), 4);
  }

  function easeInOutCubic(t) {
    const x = clamp(t, 0, 1);
    return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
  }

  // Pure luminous #F5FF00 everywhere (no muddy/olive darkening on overlaps).
  function inkStyle(isDark) {
    return {
      fill: '#F5FF00',
      composite: 'source-over',
      glow: isDark ? 'rgba(245, 255, 0, 0.28)' : null,
    };
  }

  function makePassProfile(seed, kind, passIndex) {
    const rand = mulberry32(seed);
    const jitterScale = passIndex === 0 ? 1.0 : 1.15;
    const isThin = kind === 'underline' || kind === 'scrub';

    return {
      arc: (rand() * 2 - 1) * (isThin ? 1.7 : 2.0) * jitterScale,
      waveAmp: (0.4 + rand() * 0.7) * (isThin ? 0.9 : 1.0),
      waveFreq: 1.4 + rand() * 1.2,
      wavePhase: rand() * Math.PI * 2,
      microAmp: 0.18 + rand() * 0.28,
      microFreq: 5.5 + rand() * 3.0,
      microPhase: rand() * Math.PI * 2,
      yShift: (rand() * 2 - 1) * (passIndex === 0 ? 0.7 : 1.3),
      slant: (rand() * 2 - 1) * (isThin ? 1.5 : 1.7) * jitterScale,
      padStart: (isThin ? 1.5 : 4.0) + rand() * (isThin ? 4.0 : 5.0),
      padEnd: (isThin ? 1.5 : 4.0) + rand() * (isThin ? 4.5 : 5.5),
      chiselShear: 0.23 + rand() * 0.07,
      thicknessScale: 0.95 + rand() * 0.1,
    };
  }

  function drawChiselRibbon(ctx, geom, profile, ink, dir, t0, t1, showTipGleam) {
    const span = t1 - t0;
    if (span <= 0.004) return;

    const xLeft = geom.x - profile.padStart;
    const xRight = geom.x + geom.w + profile.padEnd;
    const totalW = xRight - xLeft;
    if (totalW <= 2) return;

    const height = geom.h * profile.thicknessScale;
    const halfH = height * 0.5;
    const shear = height * profile.chiselShear;

    const xAt = (t) => (dir === 1 ? xLeft + totalW * t : xRight - totalW * t);
    const yAt = (t) => {
      const arc = Math.sin(t * Math.PI) * profile.arc;
      const wave = Math.sin(t * Math.PI * profile.waveFreq + profile.wavePhase) * profile.waveAmp;
      const micro = Math.sin(t * Math.PI * profile.microFreq + profile.microPhase) * profile.microAmp;
      const slant = (t - 0.5) * profile.slant;
      return geom.cy + profile.yShift + arc + wave + micro + slant;
    };
    const hScaleAt = (t) => {
      const edge = (t < 0.08 ? (0.08 - t) * 0.4 : 0) + (t > 0.92 ? (t - 0.92) * 0.35 : 0);
      const mid = Math.sin(t * Math.PI * 2.4 + profile.wavePhase) * 0.03;
      return 1 + edge + mid;
    };

    const segLen = totalW * span;
    const steps = Math.max(10, Math.min(72, Math.ceil(segLen / 4)));
    const topPts = [];
    const botPts = [];

    for (let i = 0; i <= steps; i++) {
      const u = i / steps;
      const t = t0 + span * u;
      const x = xAt(t);
      const y = yAt(t);
      const hh = halfH * hScaleAt(t);
      const edgeMicroTop = Math.sin(t * 23 + profile.microPhase) * 0.32;
      const edgeMicroBot = Math.cos(t * 19 + profile.wavePhase) * 0.32;
      topPts.push([x + shear * 0.5, y - hh + edgeMicroTop]);
      botPts.push([x - shear * 0.5, y + hh + edgeMicroBot]);
    }

    ctx.save();
    ctx.globalCompositeOperation = ink.composite;
    if (ink.glow) {
      ctx.shadowColor = ink.glow;
      ctx.shadowBlur = 5;
    }

    ctx.beginPath();
    ctx.moveTo(topPts[0][0], topPts[0][1]);
    for (let i = 1; i < topPts.length; i++) {
      ctx.lineTo(topPts[i][0], topPts[i][1]);
    }
    const last = topPts.length - 1;
    const leadMidX = (topPts[last][0] + botPts[last][0]) * 0.5 + dir * Math.min(2.2, height * 0.12);
    const leadMidY = (topPts[last][1] + botPts[last][1]) * 0.5;
    ctx.quadraticCurveTo(leadMidX, leadMidY, botPts[last][0], botPts[last][1]);

    for (let i = last - 1; i >= 0; i--) {
      ctx.lineTo(botPts[i][0], botPts[i][1]);
    }
    const startMidX = (topPts[0][0] + botPts[0][0]) * 0.5 - dir * Math.min(2.0, height * 0.11);
    const startMidY = (topPts[0][1] + botPts[0][1]) * 0.5;
    ctx.quadraticCurveTo(startMidX, startMidY, topPts[0][0], topPts[0][1]);
    ctx.closePath();
    ctx.fillStyle = ink.fill;
    ctx.fill();

    // Subtle bright leading-edge gleam while the stroke is actively drawing so the eye
    // clearly catches the motion; disappears immediately once the gesture finishes.
    if (showTipGleam && t1 > 0.03 && t1 < 0.985) {
      const tx = xAt(t1);
      const ty = yAt(t1);
      const gleamW = Math.max(8, Math.min(22, height * 0.7));
      const hh = halfH * 0.96;
      ctx.shadowBlur = 0;
      const grad = ctx.createLinearGradient(tx - dir * gleamW, ty, tx + dir * 2, ty);
      grad.addColorStop(0, 'rgba(255, 255, 225, 0)');
      grad.addColorStop(1, 'rgba(255, 255, 235, 0.78)');
      ctx.beginPath();
      ctx.moveTo(tx + shear * 0.5 - dir * gleamW, ty - hh);
      ctx.lineTo(tx + shear * 0.5 + dir * 2, ty - hh);
      ctx.lineTo(tx - shear * 0.5 + dir * 2, ty + hh);
      ctx.lineTo(tx - shear * 0.5 - dir * gleamW, ty + hh);
      ctx.closePath();
      ctx.fillStyle = grad;
      ctx.fill();
    }

    ctx.restore();
  }

  function measureLineRects(el, stageRect) {
    const raw = Array.from(el.getClientRects()).filter((r) => r.width > 1 && r.height > 1);
    if (!raw.length) return [];

    const merged = [];
    for (const r of raw) {
      const prev = merged[merged.length - 1];
      if (prev && Math.abs(r.top - prev.top) < Math.min(r.height, prev.height) * 0.55) {
        const left = Math.min(prev.left, r.left);
        const right = Math.max(prev.right, r.right);
        const top = Math.min(prev.top, r.top);
        const bottom = Math.max(prev.bottom, r.bottom);
        prev.left = left;
        prev.right = right;
        prev.top = top;
        prev.bottom = bottom;
        prev.width = right - left;
        prev.height = bottom - top;
      } else {
        merged.push({
          left: r.left,
          right: r.right,
          top: r.top,
          bottom: r.bottom,
          width: r.width,
          height: r.height,
        });
      }
    }

    return merged.map((r) => ({
      x: r.left - stageRect.left + STAGE_PAD,
      y: r.top - stageRect.top + STAGE_PAD,
      w: r.width,
      h: r.height,
    }));
  }

  function renderTargetPass(ctx, target, pass, progress, isFinal) {
    const p = clamp(progress, 0, 1);
    if (p <= 0.003 || !target.lines.length) return;

    const { kind, isDark, lines, fontSize } = target;
    const ink = inkStyle(isDark);
    const showGleam = !isFinal;

    if (kind === 'scrub') {
      // Brisk back-and-forth multi-underline ("Hin-und-her-Unterstreichen") in pure #F5FF00.
      const totalWidth = lines.reduce((sum, l) => sum + l.w, 0) || 1;
      const rand = mulberry32(pass.seed ^ 0x9e3779b9);
      const legCount = pass.passIndex === 0 ? 3 : rand() > 0.45 ? 2 : 1;

      const legs =
        legCount === 3
          ? [
              { s: 0.0, e: 0.38, dir: pass.dir, yOff: 0, trimStart: 0.0, trimEnd: 0.0 },
              {
                s: 0.38,
                e: 0.70,
                dir: -pass.dir,
                yOff: 3.4 + rand() * 1.4,
                trimStart: 0.02 + rand() * 0.04,
                trimEnd: 0.01 + rand() * 0.05,
              },
              {
                s: 0.70,
                e: 1.0,
                dir: pass.dir,
                yOff: 1.5 + rand() * 2.0,
                trimStart: 0.01 + rand() * 0.04,
                trimEnd: 0.04 + rand() * 0.09,
              },
            ]
          : legCount === 2
            ? [
                {
                  s: 0.0,
                  e: 0.56,
                  dir: pass.dir,
                  yOff: 0.6 + rand() * 1.8,
                  trimStart: 0.01 + rand() * 0.04,
                  trimEnd: 0.02 + rand() * 0.06,
                },
                {
                  s: 0.56,
                  e: 1.0,
                  dir: -pass.dir,
                  yOff: 2.8 + rand() * 1.8,
                  trimStart: 0.03 + rand() * 0.06,
                  trimEnd: 0.05 + rand() * 0.1,
                },
              ]
            : [
                {
                  s: 0.0,
                  e: 1.0,
                  dir: pass.dir,
                  yOff: 1.2 + rand() * 2.0,
                  trimStart: 0.02 + rand() * 0.05,
                  trimEnd: 0.03 + rand() * 0.08,
                },
              ];

      const baseThickness = clamp(fontSize * 0.13, 3.8, 7.0);

      let acc = 0;
      for (let li = 0; li < lines.length; li++) {
        const line = lines[li];
        const share = line.w / totalWidth;
        const lineP = clamp((p - acc) / share, 0, 1);
        acc += share;
        if (lineP <= 0.002) continue;

        for (let k = 0; k < legs.length; k++) {
          const leg = legs[k];
          const rawLegP = clamp((lineP - leg.s) / (leg.e - leg.s), 0, 1);
          if (rawLegP <= 0.004) continue;
          // Gentle turnaround ease on each leg so reversals feel like a real wrist flick.
          const legP = isFinal ? rawLegP : easeInOutCubic(rawLegP);

          const legProfile = makePassProfile(pass.seed + li * 97 + k * 577, 'scrub', pass.passIndex);
          const geom = {
            x: line.x + line.w * leg.trimStart,
            w: line.w * (1 - leg.trimStart - leg.trimEnd),
            cy: line.y + line.h - Math.max(1.5, fontSize * 0.06) + leg.yOff,
            h: baseThickness * (k === 0 ? 1.0 : 0.84),
          };
          drawChiselRibbon(ctx, geom, legProfile, ink, leg.dir, 0, legP, showGleam && rawLegP < 0.99);
        }
      }
      return;
    }

    if (kind === 'mark') {
      const box = lines[0];
      const isStep = target.el.classList.contains('step-number');
      if (isStep) {
        const p1 = easeOutQuart(clamp(p / 0.60, 0, 1));
        const p2 = easeOutQuart(clamp((p - 0.50) / 0.50, 0, 1));
        const prof1 = makePassProfile(pass.seed + 13, 'sweep', pass.passIndex);
        prof1.padStart = 2.5;
        prof1.padEnd = 3.5;
        prof1.slant = -2.2;
        const g1 = { x: box.x + 2, w: box.w - 4, cy: box.y + box.h * 0.5, h: box.h * 0.72 };
        drawChiselRibbon(ctx, g1, prof1, ink, pass.dir, 0, p1, showGleam && p < 0.60);
        if (p2 > 0.01) {
          const prof2 = makePassProfile(pass.seed + 311, 'sweep', pass.passIndex + 1);
          prof2.padStart = 1.5;
          prof2.padEnd = 2.5;
          prof2.slant = 2.6;
          prof2.yShift = 1.2;
          const g2 = { x: box.x + 3, w: box.w - 6, cy: box.y + box.h * 0.52, h: box.h * 0.56 };
          drawChiselRibbon(ctx, g2, prof2, ink, -pass.dir, 0, p2, showGleam && p < 0.99);
        }
      } else {
        const prof = makePassProfile(pass.seed + 19, 'sweep', pass.passIndex);
        prof.padStart = 2.5;
        prof.padEnd = 4.5;
        const geom = { x: box.x, w: box.w, cy: box.y + box.h * 0.52, h: box.h * 0.94 };
        drawChiselRibbon(ctx, geom, prof, ink, pass.dir, 0, easeOutQuart(p), showGleam);
      }
      return;
    }

    // Standard 'sweep' or single 'underline'
    const easedP = isFinal ? p : easeOutQuart(p);
    const totalWidth = lines.reduce((sum, l) => sum + l.w, 0) || 1;
    let acc = 0;
    for (let li = 0; li < lines.length; li++) {
      const line = lines[li];
      const share = line.w / totalWidth;
      const lineP = clamp((easedP - acc) / share, 0, 1);
      acc += share;
      if (lineP <= 0.002) continue;

      const prof = makePassProfile(pass.seed + li * 131, kind, pass.passIndex);
      const geom =
        kind === 'underline'
          ? {
              x: line.x,
              w: line.w,
              cy: line.y + line.h - Math.max(1.5, fontSize * 0.06),
              h: clamp(fontSize * 0.15, 4.0, 6.8),
            }
          : {
              x: line.x,
              w: line.w,
              cy: line.y + line.h * 0.55,
              h: line.h * 0.84,
            };
      drawChiselRibbon(ctx, geom, prof, ink, pass.dir, 0, lineP, showGleam && lineP < 0.99);
    }
  }

  class HighlightStage {
    constructor(el) {
      this.el = el;
      this.isDark = el.dataset.hlTone === 'dark' || !!el.closest('.assistant');

      this.canvas = document.createElement('canvas');
      this.canvas.className = 'hl-canvas';
      this.canvas.setAttribute('aria-hidden', 'true');
      this.el.prepend(this.canvas);
      this.ctx = this.canvas.getContext('2d');

      this.inkCanvas = document.createElement('canvas');
      this.inkCtx = this.inkCanvas.getContext('2d');

      this.width = 0;
      this.height = 0;
      this.dirty = true;

      const allTargets = Array.from(el.querySelectorAll('[data-hl]')).filter(
        (node) => node.closest('[data-hl-stage]') === el
      );

      this.targets = allTargets.map((node, idx) => {
        const kind = node.dataset.hl || 'sweep';
        const baseDir = node.dataset.hlDir === 'rtl' ? -1 : 1;
        const introOrder = node.dataset.hlIntro ? Number(node.dataset.hlIntro) : 0;
        const baseSeed = hashString(`${node.textContent?.trim() || ''}-${idx}-${kind}`);
        const cs = getComputedStyle(node);
        return {
          el: node,
          kind,
          isDark: this.isDark || node.dataset.hlTone === 'dark',
          baseDir,
          introOrder,
          baseSeed,
          fontSize: parseFloat(cs.fontSize) || 18,
          lines: [],
          totalWidth: 0,
          committed: [],
          active: null, // { passIndex, seed, dir, startAt, duration, progress }
          passCount: 0,
          armed: true, // Ready to trigger when entering reading zone; re-arms after leaving viewport.
        };
      });

      this.measure();
    }

    measure() {
      const rect = this.el.getBoundingClientRect();
      const w = Math.ceil(rect.width + STAGE_PAD * 2);
      const h = Math.ceil(rect.height + STAGE_PAD * 2);

      this.canvas.style.left = `${-STAGE_PAD}px`;
      this.canvas.style.top = `${-STAGE_PAD}px`;
      this.canvas.style.width = `${w}px`;
      this.canvas.style.height = `${h}px`;

      if (w !== this.width || h !== this.height) {
        this.width = w;
        this.height = h;
        this.canvas.width = Math.max(1, Math.round(w * DPR));
        this.canvas.height = Math.max(1, Math.round(h * DPR));
        this.inkCanvas.width = this.canvas.width;
        this.inkCanvas.height = this.canvas.height;
      }

      for (const t of this.targets) {
        t.fontSize = parseFloat(getComputedStyle(t.el).fontSize) || 18;
        t.lines = measureLineRects(t.el, rect);
        t.totalWidth = t.lines.reduce((sum, l) => sum + l.w, 0);
      }

      this.rebuildInkBuffer();
      this.dirty = true;
    }

    rebuildInkBuffer() {
      this.inkCtx.setTransform(DPR, 0, 0, DPR, 0, 0);
      this.inkCtx.clearRect(0, 0, this.width, this.height);
      for (const t of this.targets) {
        for (const pass of t.committed) {
          renderTargetPass(this.inkCtx, t, pass, pass.progress, true);
        }
      }
    }

    durationFor(target, passIndex) {
      const w = target.totalWidth || 160;
      if (target.kind === 'mark') return passIndex === 0 ? 340 : 260;
      if (target.kind === 'underline') return clamp(280 + w * 0.9, 320, 480);
      if (target.kind === 'scrub') {
        if (passIndex === 0) return clamp(640 + w * 0.7, 720, 960);
        return clamp(440 + w * 0.5, 480, 680);
      }
      // Broad 'sweep' scales gently with phrase length so short & long phrases feel equally natural.
      return clamp(420 + w * 0.75, 460, 720);
    }

    triggerPass(target, now, delayMs) {
      if (target.active || target.passCount >= MAX_PASSES) return false;
      const passIndex = target.passCount;
      const dir = passIndex % 2 === 0 ? target.baseDir : -target.baseDir;
      const jitterSalt = passIndex === 0 ? 0 : Math.floor(Math.random() * 99991);
      const seed = (target.baseSeed ^ Math.imul(passIndex + 1, 2654435761) ^ jitterSalt) >>> 0;
      target.active = {
        passIndex,
        seed,
        dir,
        startAt: now + delayMs,
        duration: this.durationFor(target, passIndex),
        progress: 0,
      };
      target.armed = false;
      return true;
    }

    commitActive(target) {
      if (!target.active) return;
      const record = {
        passIndex: target.active.passIndex,
        seed: target.active.seed,
        dir: target.active.dir,
        progress: 1,
      };
      target.committed.push(record);
      this.inkCtx.setTransform(DPR, 0, 0, DPR, 0, 0);
      renderTargetPass(this.inkCtx, target, record, 1, true);
      target.passCount += 1;
      target.active = null;
      this.dirty = true;
    }

    paint() {
      if (!this.dirty) return;
      this.ctx.setTransform(1, 0, 0, 1, 0, 0);
      this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
      this.ctx.drawImage(this.inkCanvas, 0, 0);

      this.ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
      for (const t of this.targets) {
        if (t.active && t.active.progress > 0.003) {
          renderTargetPass(this.ctx, t, t.active, t.active.progress, false);
        }
      }
      this.dirty = false;
    }
  }

  const stageInstances = stages.map((el) => new HighlightStage(el));
  setupFeatureShowcase();

  if (reducedMotion) {
    for (const stage of stageInstances) {
      for (const t of stage.targets) {
        t.committed.push({
          passIndex: 0,
          seed: t.baseSeed,
          dir: t.baseDir,
          progress: 1,
        });
        t.passCount = 1;
      }
      stage.rebuildInkBuffer();
      stage.paint();
    }
    window.addEventListener('resize', () => {
      for (const s of stageInstances) {
        s.measure();
        s.paint();
      }
    });
    return;
  }

  // --- Trigger Scanner & Animation Loop ---
  let rafId = 0;

  // Scan visible targets and trigger smooth staggered gestures once they enter the
  // visitor's comfortable reading zone (not way down at the bottom edge of the screen).
  function scanTriggers(now) {
    const vh = window.innerHeight || 800;
    const scrollY = window.scrollY;
    const docMaxScroll = Math.max(0, document.documentElement.scrollHeight - vh);
    const nearBottom = docMaxScroll - scrollY < 140;

    let batchIndex = 0;
    let triggeredAny = false;

    for (const stage of stageInstances) {
      for (const t of stage.targets) {
        const rect = t.el.getBoundingClientRect();
        if (rect.width === 0 && rect.height === 0) continue;

        const centerY = rect.top + rect.height * 0.5;
        const completelyOutside = rect.bottom < -40 || rect.top > vh + 40;

        // Once a completed highlight scrolls cleanly out of view, re-arm it so scrolling
        // back to that section later can sweep a subtle fresh organic trace (up to MAX_PASSES).
        if (completelyOutside && !t.active && t.passCount > 0 && t.passCount < MAX_PASSES) {
          t.armed = true;
          continue;
        }

        if (!t.armed || t.active || t.passCount >= MAX_PASSES) continue;

        // Reading-zone trigger window: comfortably inside the viewport so the visitor's eye
        // lands on bare text first, then immediately watches the neon marker roll across it.
        const topBound = vh * 0.08;
        const bottomBound = nearBottom ? vh * 0.96 : vh * 0.72;
        const inReadingZone = centerY >= topBound && centerY <= bottomBound;

        if (inReadingZone) {
          const baseDelay = t.introOrder > 0 && scrollY < 120 ? 380 : 320;
          const stagger = batchIndex * 220;
          if (stage.triggerPass(t, now, baseDelay + stagger)) {
            batchIndex += 1;
            triggeredAny = true;
          }
        }
      }
    }

    if (triggeredAny) scheduleTick();
  }

  function tick(now) {
    rafId = 0;
    let hasRunning = false;

    for (const stage of stageInstances) {
      for (const t of stage.targets) {
        if (!t.active) continue;
        hasRunning = true;
        if (now < t.active.startAt) continue;

        const raw = (now - t.active.startAt) / t.active.duration;
        if (raw >= 1) {
          stage.commitActive(t);
        } else {
          t.active.progress = raw;
          stage.dirty = true;
        }
      }
      stage.paint();
    }

    if (hasRunning) scheduleTick();
  }

  function scheduleTick() {
    if (!rafId) {
      rafId = requestAnimationFrame(tick);
    }
  }

  let scrollCheckScheduled = false;
  function onScroll() {
    if (scrollCheckScheduled) return;
    scrollCheckScheduled = true;
    requestAnimationFrame((now) => {
      scrollCheckScheduled = false;
      scanTriggers(now);
    });
  }

  window.addEventListener('scroll', onScroll, { passive: true });

  let resizeTimer = 0;
  function handleRelayout() {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      for (const s of stageInstances) {
        s.measure();
        s.paint();
      }
      scanTriggers(performance.now());
    }, 100);
  }

  window.addEventListener('resize', handleRelayout, { passive: true });
  if (typeof ResizeObserver !== 'undefined') {
    const ro = new ResizeObserver(handleRelayout);
    for (const s of stageInstances) ro.observe(s.el);
  }
  if (document.fonts && document.fonts.ready) {
    document.fonts.ready.then(() => {
      for (const s of stageInstances) {
        s.measure();
        s.paint();
      }
      scanTriggers(performance.now());
    });
  }

  // Trigger visible hero beat on load.
  scanTriggers(performance.now());

  // --- Sticky Features Showcase (01-04 hybrid crossfade without scroll-hijacking) ---
  function setupFeatureShowcase() {
    const showcase = document.querySelector('[data-features-showcase]');
    if (!showcase) return;

    const steps = Array.from(showcase.querySelectorAll('[data-feature-step]'));
    const screens = Array.from(showcase.querySelectorAll('[data-feature-screen]'));
    const progress = showcase.querySelector('.features-progress');
    const jumps = Array.from(progress.querySelectorAll('[data-feature-jump]'));
    let activeIndex = -1;

    function setActive(index) {
      if (index === activeIndex || index < 0 || index >= steps.length) return;
      activeIndex = index;
      steps.forEach((el, i) => el.classList.toggle('is-active', i === index));
      screens.forEach((el, i) => el.classList.toggle('is-active', i === index));
      jumps.forEach((button, i) => {
        if (i === index) button.setAttribute('aria-current', 'step');
        else button.removeAttribute('aria-current');
      });
    }

    let showcaseScheduled = false;
    function syncShowcase() {
      showcaseScheduled = false;
      const focusY = (window.innerHeight || 800) * 0.46;
      let bestIdx = activeIndex;
      let bestDist = Infinity;
      for (let i = 0; i < steps.length; i++) {
        const r = steps[i].getBoundingClientRect();
        const mid = r.top + r.height * 0.5;
        const dist = Math.abs(mid - focusY);
        if (dist < bestDist) {
          bestDist = dist;
          bestIdx = i;
        }
      }
      setActive(bestIdx);
    }

    function scheduleSync() {
      if (showcaseScheduled) return;
      showcaseScheduled = true;
      requestAnimationFrame(syncShowcase);
    }

    window.addEventListener('scroll', scheduleSync, { passive: true });
    window.addEventListener('resize', scheduleSync);

    const scrollBehavior = reducedMotion ? 'auto' : 'smooth';
    jumps.forEach((btn, i) => {
      btn.addEventListener('click', () => {
        setActive(i);
        const heading = document.getElementById(btn.getAttribute('aria-controls'));
        heading.focus({ preventScroll: true });
        steps[i]?.scrollIntoView({ behavior: scrollBehavior, block: 'center' });
      });
    });

    steps.forEach((step, i) => {
      step.addEventListener('click', (event) => {
        if (i === activeIndex || !progress.getClientRects().length || event.target.closest('a, button')) return;
        setActive(i);
        step.scrollIntoView({ behavior: scrollBehavior, block: 'center' });
      });
    });

    progress.hidden = false;
    syncShowcase();
  }
})();
