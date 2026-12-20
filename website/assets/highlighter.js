// Scroll-driven organic neon highlighter engine for the mietkartei landing page.
// Renders clean, luminous #F5FF00 chisel-tip Textmarker strokes on per-section canvases
// behind the text, paced squarely in the reading sweet spot with velocity-bounded gliding
// so every stroke draws visibly right under the visitor's gaze.

(() => {
  const stages = Array.from(document.querySelectorAll('[data-hl-stage]'));
  if (!stages.length) return;

  const root = document.documentElement;
  root.classList.add('has-highlighter');

  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const DPR = Math.min(window.devicePixelRatio || 1, 2);
  const STAGE_PAD = 28;
  const MAX_PASSES = 3; // Tightly bounded organic re-passes without fattening the silhouette.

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

  function easeOutCubic(t) {
    return 1 - Math.pow(1 - clamp(t, 0, 1), 3);
  }

  // Pure luminous #F5FF00 everywhere (no olive/muddy darkening on overlaps).
  function inkStyle(isDark) {
    if (isDark) {
      return {
        fill: '#F5FF00',
        composite: 'source-over',
        glow: 'rgba(245, 255, 0, 0.28)',
      };
    }
    return {
      fill: '#F5FF00',
      composite: 'source-over',
      glow: null,
    };
  }

  // Generate tightly bounded organic hand-wiggle parameters for a single ribbon pass.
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
      yShift: (rand() * 2 - 1) * (passIndex === 0 ? 0.7 : 1.4),
      slant: (rand() * 2 - 1) * (isThin ? 1.5 : 1.7) * jitterScale,
      padStart: (isThin ? 1.5 : 4.0) + rand() * (isThin ? 4.0 : 5.0),
      padEnd: (isThin ? 1.5 : 4.0) + rand() * (isThin ? 4.5 : 5.5),
      chiselShear: 0.23 + rand() * 0.07,
      thicknessScale: 0.95 + rand() * 0.1,
    };
  }

  // Draw one organic chisel-tip highlighter ribbon along a horizontal span for t in [t0, t1].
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

    // Subtle bright leading-edge gleam ONLY while actively rolling across text so the
    // visitor's eye catches the live motion immediately; vanishes once the pass finishes.
    if (showTipGleam && t1 > 0.03 && t1 < 0.985) {
      const tx = xAt(t1);
      const ty = yAt(t1);
      const gleamW = Math.max(8, Math.min(20, height * 0.65));
      const hh = halfH * 0.96;
      ctx.shadowBlur = 0;
      const grad = ctx.createLinearGradient(tx - dir * gleamW, ty, tx + dir * 2, ty);
      grad.addColorStop(0, 'rgba(255, 255, 220, 0)');
      grad.addColorStop(1, 'rgba(255, 255, 225, 0.72)');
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
      // Back-and-forth multi-underline ("Hin-und-her-Unterstreichen") in crisp pure #F5FF00.
      const totalWidth = lines.reduce((sum, l) => sum + l.w, 0) || 1;
      const rand = mulberry32(pass.seed ^ 0x9e3779b9);
      const legCount = pass.passIndex === 0 ? 3 : rand() > 0.45 ? 2 : 1;

      const legs =
        legCount === 3
          ? [
              { s: 0.0, e: 0.40, dir: pass.dir, yOff: 0, trimStart: 0.0, trimEnd: 0.0 },
              {
                s: 0.40,
                e: 0.72,
                dir: -pass.dir,
                yOff: 3.4 + rand() * 1.4,
                trimStart: 0.02 + rand() * 0.04,
                trimEnd: 0.01 + rand() * 0.05,
              },
              {
                s: 0.72,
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
          const legP = clamp((lineP - leg.s) / (leg.e - leg.s), 0, 1);
          if (legP <= 0.004) continue;

          const legProfile = makePassProfile(pass.seed + li * 97 + k * 577, 'scrub', pass.passIndex);
          const geom = {
            x: line.x + line.w * leg.trimStart,
            w: line.w * (1 - leg.trimStart - leg.trimEnd),
            cy: line.y + line.h - Math.max(1.5, fontSize * 0.06) + leg.yOff,
            h: baseThickness * (k === 0 ? 1.0 : 0.84),
          };
          drawChiselRibbon(ctx, geom, legProfile, ink, leg.dir, 0, legP, showGleam && legP < 0.99);
        }
      }
      return;
    }

    if (kind === 'mark') {
      const box = lines[0];
      const isStep = target.el.classList.contains('step-number');
      if (isStep) {
        const p1 = clamp(p / 0.62, 0, 1);
        const p2 = clamp((p - 0.52) / 0.48, 0, 1);
        const prof1 = makePassProfile(pass.seed + 13, 'sweep', pass.passIndex);
        prof1.padStart = 2.5;
        prof1.padEnd = 3.5;
        prof1.slant = -2.2;
        const g1 = { x: box.x + 2, w: box.w - 4, cy: box.y + box.h * 0.5, h: box.h * 0.72 };
        drawChiselRibbon(ctx, g1, prof1, ink, pass.dir, 0, p1, showGleam && p1 < 0.99);
        if (p2 > 0.01) {
          const prof2 = makePassProfile(pass.seed + 311, 'sweep', pass.passIndex + 1);
          prof2.padStart = 1.5;
          prof2.padEnd = 2.5;
          prof2.slant = 2.6;
          prof2.yShift = 1.2;
          const g2 = { x: box.x + 3, w: box.w - 6, cy: box.y + box.h * 0.52, h: box.h * 0.56 };
          drawChiselRibbon(ctx, g2, prof2, ink, -pass.dir, 0, p2, showGleam && p2 < 0.99);
        }
      } else {
        const prof = makePassProfile(pass.seed + 19, 'sweep', pass.passIndex);
        prof.padStart = 2.5;
        prof.padEnd = 4.5;
        const geom = { x: box.x, w: box.w, cy: box.y + box.h * 0.52, h: box.h * 0.94 };
        drawChiselRibbon(ctx, geom, prof, ink, pass.dir, 0, p, showGleam);
      }
      return;
    }

    // Standard 'sweep' or single 'underline'
    const totalWidth = lines.reduce((sum, l) => sum + l.w, 0) || 1;
    let acc = 0;
    for (let li = 0; li < lines.length; li++) {
      const line = lines[li];
      const share = line.w / totalWidth;
      const lineP = clamp((p - acc) / share, 0, 1);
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
          committed: [],
          active: null,
          displayP: 0,
          targetP: 0,
          lastRawP: 0,
          passCount: 0,
          lastCommitAt: 0,
          settledDirection: 0,
          introStarted: false,
          introStartTime: 0,
          introDuration: kind === 'scrub' ? 900 : 680,
          // Velocity-bounded physical hand glide speed (full passes per second).
          // Prevents fast wheel ticks from teleporting strokes invisibly past the eye,
          // so even a brisk scroll visibly rolls across the words as you land on the section.
          maxSpeed: kind === 'scrub' ? 1.05 : kind === 'mark' ? 1.9 : kind === 'underline' ? 1.55 : 1.45,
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

    commitActive(target, now) {
      if (!target.active) return;
      const drawn = clamp(target.displayP, 0, 1);
      if (drawn > 0.06) {
        const record = {
          passIndex: target.active.passIndex,
          seed: target.active.seed,
          dir: target.active.dir,
          progress: drawn,
        };
        target.committed.push(record);
        this.inkCtx.setTransform(DPR, 0, 0, DPR, 0, 0);
        renderTargetPass(this.inkCtx, target, record, record.progress, true);
        target.passCount += 1;
        target.lastCommitAt = now;
      }
      target.active = null;
      target.displayP = 0;
      target.targetP = 0;
      this.dirty = true;
    }

    startPass(target, dir) {
      if (target.passCount >= MAX_PASSES) return false;
      const passIndex = target.passCount;
      const jitterSalt = Math.floor(Math.random() * 99991);
      const seed = (target.baseSeed ^ Math.imul(passIndex + 1, 2654435761) ^ jitterSalt) >>> 0;
      target.active = {
        passIndex,
        seed,
        dir,
        mode: dir === target.baseDir ? 'forward' : 'reverse',
      };
      target.displayP = 0;
      target.targetP = 0;
      this.dirty = true;
      return true;
    }

    paint() {
      if (!this.dirty) return;
      this.ctx.setTransform(1, 0, 0, 1, 0, 0);
      this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
      this.ctx.drawImage(this.inkCanvas, 0, 0);

      this.ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
      for (const t of this.targets) {
        if (t.active && t.displayP > 0.003) {
          renderTargetPass(this.ctx, t, t.active, t.displayP, false);
        }
      }
      this.dirty = false;
    }
  }

  const stageInstances = stages.map((el) => new HighlightStage(el));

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

  let rafId = 0;
  let lastScrollY = window.scrollY;
  let scrollDir = 1;
  let lastScrollTime = performance.now();
  let lastTickTime = performance.now();

  // Trigger window tuned to the central reading sweet spot (76% -> 42% of viewport):
  // bare text enters clearly, the highlighter visibly sweeps across it as it arrives at
  // eye level, and completes cleanly by center screen so paused headings never sit half-drawn.
  function computeRawProgress(el, vh, docMaxScroll, scrollY) {
    const rect = el.getBoundingClientRect();
    const centerY = rect.top + rect.height * 0.5;
    let enterY = vh * 0.76;
    let doneY = vh * 0.42;

    const docCenterY = centerY + scrollY;
    const distFromBottom = docMaxScroll + vh - docCenterY;
    const minCenterY = vh - distFromBottom;
    if (minCenterY + 32 > doneY) {
      doneY = minCenterY + 32;
      enterY = Math.max(enterY, doneY + Math.min(vh * 0.30, 220));
    }

    const span = Math.max(96, enterY - doneY);
    return clamp((enterY - centerY) / span, 0, 1);
  }

  function tick(now) {
    rafId = 0;
    const dt = clamp((now - lastTickTime) / 1000, 0.004, 0.05);
    lastTickTime = now;

    const vh = window.innerHeight || 800;
    const scrollY = window.scrollY;
    const docMaxScroll = Math.max(0, document.documentElement.scrollHeight - vh);
    const scrollDelta = scrollY - lastScrollY;
    if (Math.abs(scrollDelta) > 0.5) {
      scrollDir = scrollDelta > 0 ? 1 : -1;
      lastScrollTime = now;
    }
    lastScrollY = scrollY;

    let needsNextFrame = false;

    for (const stage of stageInstances) {
      const stageRect = stage.el.getBoundingClientRect();
      const stageNearViewport = stageRect.bottom > -vh * 0.35 && stageRect.top < vh * 1.35;

      for (const t of stage.targets) {
        // Above-the-fold intro highlight sweeps cleanly right after paint.
        if (t.introOrder > 0 && t.passCount === 0 && scrollY < 160) {
          if (!t.introStarted) {
            t.introStarted = true;
            t.introStartTime = now + (t.introOrder - 1) * 340 + 260;
          }
          if (now < t.introStartTime) {
            needsNextFrame = true;
            continue;
          }
          if (!t.active) {
            stage.startPass(t, t.baseDir);
          }
          const elapsed = (now - t.introStartTime) / t.introDuration;
          t.displayP = easeOutCubic(elapsed);
          stage.dirty = true;
          if (elapsed >= 1) {
            t.displayP = 1;
            stage.commitActive(t, now);
            t.settledDirection = 1;
          } else {
            needsNextFrame = true;
          }
          continue;
        }

        if (!stageNearViewport && !t.active) continue;

        const rawP = computeRawProgress(t.el, vh, docMaxScroll, scrollY);
        const rawDelta = rawP - t.lastRawP;
        const inZone = rawP > 0.02 && rawP < 0.98;

        if (t.passCount === 0) {
          if (rawP > 0.02) {
            if (!t.active) {
              stage.startPass(t, t.baseDir);
            }
            if (t.active) {
              if (rawP < t.targetP - 0.16 && t.displayP > 0.18 && now - t.lastCommitAt > 360) {
                stage.commitActive(t, now);
                if (stage.startPass(t, -t.baseDir)) {
                  t.targetP = clamp(1 - rawP, 0, 1);
                }
              } else {
                t.targetP = Math.max(t.targetP, rawP);
              }
            }
          }
        } else {
          if (t.active) {
            const desiredP = t.active.mode === 'forward' ? rawP : 1 - rawP;
            if (desiredP < t.targetP - 0.18 && t.displayP > 0.2 && now - t.lastCommitAt > 460) {
              stage.commitActive(t, now);
            } else {
              t.targetP = Math.max(t.targetP, clamp(desiredP, 0, 1));
            }
          } else if (t.passCount < MAX_PASSES && now - t.lastCommitAt > 560) {
            if (inZone && Math.abs(rawDelta) > 0.008) {
              if (scrollDir < 0 && rawDelta < 0 && rawP < 0.86 && t.settledDirection !== -1) {
                if (stage.startPass(t, -t.baseDir)) {
                  t.active.mode = 'reverse';
                  t.targetP = clamp(1 - rawP, 0.08, 1);
                }
              } else if (scrollDir > 0 && rawDelta > 0 && rawP > 0.14 && t.settledDirection !== 1) {
                if (stage.startPass(t, t.baseDir)) {
                  t.active.mode = 'forward';
                  t.targetP = clamp(rawP, 0.08, 1);
                }
              }
            }
          }
        }

        if (rawP >= 0.995) {
          if (t.active && t.active.mode === 'forward') {
            t.targetP = 1;
          } else if (!t.active) {
            t.settledDirection = 1;
          }
        } else if (rawP <= 0.005) {
          if (t.active && t.active.mode === 'reverse') {
            t.targetP = 1;
          } else if (!t.active) {
            t.settledDirection = -1;
          }
        }

        // Velocity-bounded smooth felt glide toward targetP so strokes visibly draw
        // across the words even on brisk mouse-wheel scrolls.
        if (t.active) {
          const diff = t.targetP - t.displayP;
          if (Math.abs(diff) > 0.002) {
            const maxStep = t.maxSpeed * dt;
            const easedStep = diff * 0.22;
            const step =
              Math.abs(easedStep) > maxStep ? Math.sign(diff) * maxStep : easedStep;
            t.displayP = clamp(t.displayP + step, 0, 1);
            stage.dirty = true;
            needsNextFrame = true;
          } else {
            t.displayP = t.targetP;
            stage.dirty = true;
          }

          if (t.displayP >= 0.985 && t.targetP >= 0.99) {
            t.displayP = 1;
            const finishedMode = t.active.mode;
            stage.commitActive(t, now);
            t.settledDirection = finishedMode === 'forward' ? 1 : -1;
          }
        }

        t.lastRawP = rawP;
      }

      stage.paint();
    }

    if (needsNextFrame || now - lastScrollTime < 140) {
      scheduleTick();
    }
  }

  function scheduleTick() {
    if (!rafId) {
      lastTickTime = performance.now();
      rafId = requestAnimationFrame(tick);
    }
  }

  window.addEventListener('scroll', scheduleTick, { passive: true });

  let resizeTimer = 0;
  function handleRelayout() {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      for (const s of stageInstances) {
        s.measure();
        s.paint();
      }
      scheduleTick();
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
      scheduleTick();
    });
  }

  scheduleTick();
})();
