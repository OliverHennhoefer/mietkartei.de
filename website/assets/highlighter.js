// Scroll-driven organic neon highlighter engine for the mietkartei landing page.
// Renders realistic chisel-tip Textmarker strokes on per-section canvases behind the text,
// with bounded hand-wiggle, subtractive ink layering on re-scroll, and back-and-forth
// multi-underline "scrub" motions.

(() => {
  const stages = Array.from(document.querySelectorAll('[data-hl-stage]'));
  if (!stages.length) return;

  const root = document.documentElement;
  root.classList.add('has-highlighter');

  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const DPR = Math.min(window.devicePixelRatio || 1, 2);
  const STAGE_PAD = 28; // Extra bleed around each stage for organic stroke overshoots.
  const MAX_PASSES = 5; // Optical saturation ceiling so repeated scrolls stay vibrant, never muddy.

  // --- Deterministic PRNG & smooth hand-wiggle helpers ---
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

  // Ink palette per pass index.
  // On light paper, Porter-Duff 'multiply' over transparent pixels lands at bright #F5FF00
  // on pass 0, while overlapping passes absorb slightly more green & blue so intersections
  // deepen naturally toward warm fluorescent neon-gold and asymptotically plateau.
  function inkForPass(passIndex, isDark, isThin) {
    if (isDark) {
      const alphas = [0.78, 0.34, 0.24, 0.16, 0.09];
      const a = alphas[Math.min(passIndex, alphas.length - 1)];
      return {
        fill: `rgba(245, 255, 0, ${a})`,
        pool: `rgba(245, 255, 0, ${Math.min(a * 0.45, 0.32)})`,
        streak: `rgba(255, 255, 160, ${a * 0.14})`,
        composite: 'source-over',
        glow: passIndex === 0 ? 'rgba(245, 255, 0, 0.24)' : 'rgba(245, 255, 0, 0.10)',
      };
    }

    if (passIndex === 0) {
      const a = isThin ? 0.86 : 0.78;
      return {
        fill: `rgba(245, 255, 8, ${a})`,
        pool: `rgba(234, 240, 0, ${isThin ? 0.28 : 0.24})`,
        streak: `rgba(222, 228, 0, 0.10)`,
        composite: 'multiply',
        glow: null,
      };
    }

    const layers = [
      { rgb: '234, 236, 0', a: isThin ? 0.42 : 0.36 },
      { rgb: '224, 222, 0', a: isThin ? 0.30 : 0.26 },
      { rgb: '214, 208, 0', a: isThin ? 0.20 : 0.17 },
      { rgb: '206, 198, 0', a: isThin ? 0.12 : 0.10 },
    ];
    const layer = layers[Math.min(passIndex - 1, layers.length - 1)];
    return {
      fill: `rgba(${layer.rgb}, ${layer.a})`,
      pool: `rgba(${layer.rgb}, ${layer.a * 0.45})`,
      streak: `rgba(${layer.rgb}, ${layer.a * 0.14})`,
      composite: 'multiply',
      glow: null,
    };
  }

  // Generate tightly bounded organic stroke parameters for a single ribbon pass.
  function makePassProfile(seed, kind, passIndex) {
    const rand = mulberry32(seed);
    const jitterScale = passIndex === 0 ? 1.0 : 1.35; // Re-passes have slightly more wiggle room so overlaps show.
    const isThin = kind === 'underline' || kind === 'scrub';

    return {
      // Gentle hand arc across the span (px)
      arc: (rand() * 2 - 1) * (isThin ? 1.8 : 2.1) * jitterScale,
      // Slow natural wave
      waveAmp: (0.45 + rand() * 0.75) * (isThin ? 0.95 : 1.05),
      waveFreq: 1.4 + rand() * 1.3,
      wavePhase: rand() * Math.PI * 2,
      // Subtle felt micro-variation
      microAmp: 0.2 + rand() * 0.32,
      microFreq: 5.5 + rand() * 3.5,
      microPhase: rand() * Math.PI * 2,
      // Slight vertical shift & tilt so overlapping passes reveal feathered edges
      yShift: (rand() * 2 - 1) * (passIndex === 0 ? 0.9 : 2.2),
      slant: (rand() * 2 - 1) * (isThin ? 1.8 : 1.9) * jitterScale,
      // Staggered start/end overshoots (px)
      padStart: (isThin ? 1.5 : 3.5) + rand() * (isThin ? 4.5 : 5.5),
      padEnd: (isThin ? 1.5 : 3.5) + rand() * (isThin ? 5.0 : 6.0),
      // Chisel tip angle ratio (horizontal shear relative to stroke height)
      chiselShear: 0.22 + rand() * 0.08,
      // Slight width breathing
      thicknessScale: 0.94 + rand() * 0.12,
      // Longitudinal fiber streak positions
      streakPosA: -0.26 + rand() * 0.16,
      streakPosB: 0.12 + rand() * 0.2,
    };
  }

  // Draw one organic chisel-tip highlighter ribbon along a horizontal span for t in [t0, t1].
  function drawChiselRibbon(ctx, geom, profile, ink, dir, t0, t1, drawEndPool) {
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
      // Slightly fuller felt compression right on set-down & lift-off, subtle breathing mid-stroke.
      const edge = (t < 0.08 ? (0.08 - t) * 0.45 : 0) + (t > 0.92 ? (t - 0.92) * 0.4 : 0);
      const mid = Math.sin(t * Math.PI * 2.4 + profile.wavePhase) * 0.035;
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
      const edgeMicroTop = Math.sin(t * 23 + profile.microPhase) * 0.35;
      const edgeMicroBot = Math.cos(t * 19 + profile.wavePhase) * 0.35;
      topPts.push([x + shear * 0.5, y - hh + edgeMicroTop]);
      botPts.push([x - shear * 0.5, y + hh + edgeMicroBot]);
    }

    ctx.save();
    ctx.globalCompositeOperation = ink.composite;
    if (ink.glow) {
      ctx.shadowColor = ink.glow;
      ctx.shadowBlur = 5;
    }

    // Main chisel ribbon polygon with subtly softened felt corners.
    ctx.beginPath();
    ctx.moveTo(topPts[0][0], topPts[0][1]);
    for (let i = 1; i < topPts.length; i++) {
      ctx.lineTo(topPts[i][0], topPts[i][1]);
    }
    const last = topPts.length - 1;
    // Slightly rounded felt tip cap at leading edge
    const leadMidX = (topPts[last][0] + botPts[last][0]) * 0.5 + dir * Math.min(2.2, height * 0.12);
    const leadMidY = (topPts[last][1] + botPts[last][1]) * 0.5;
    ctx.quadraticCurveTo(leadMidX, leadMidY, botPts[last][0], botPts[last][1]);

    for (let i = last - 1; i >= 0; i--) {
      ctx.lineTo(botPts[i][0], botPts[i][1]);
    }
    // Soft set-down cap at start edge
    const startMidX = (topPts[0][0] + botPts[0][0]) * 0.5 - dir * Math.min(2.0, height * 0.11);
    const startMidY = (topPts[0][1] + botPts[0][1]) * 0.5;
    ctx.quadraticCurveTo(startMidX, startMidY, topPts[0][0], topPts[0][1]);
    ctx.closePath();
    ctx.fillStyle = ink.fill;
    ctx.fill();

    // Remove glow for inner capillary details
    ctx.shadowBlur = 0;

    // Subtle felt-tip set-down ink pool at t0
    const drawPoolDab = (tVal, widthScale) => {
      const px = xAt(tVal);
      const py = yAt(tVal);
      const pw = Math.max(2.2, Math.min(6.5, height * 0.22)) * widthScale;
      const hh = halfH * 0.92;
      ctx.beginPath();
      ctx.moveTo(px + shear * 0.5 - pw * 0.4, py - hh);
      ctx.lineTo(px + shear * 0.5 + pw * 0.6, py - hh);
      ctx.lineTo(px - shear * 0.5 + pw * 0.6, py + hh);
      ctx.lineTo(px - shear * 0.5 - pw * 0.4, py + hh);
      ctx.closePath();
      ctx.fillStyle = ink.pool;
      ctx.fill();
    };

    if (t0 <= 0.02) {
      drawPoolDab(t0, 0.9);
    }
    if (drawEndPool && t1 > 0.12) {
      drawPoolDab(t1, 1.0);
    }

    // Subtle longitudinal nib fiber streaks on broader highlights
    if (height >= 12 && steps >= 12) {
      ctx.strokeStyle = ink.streak;
      ctx.lineWidth = Math.max(1, height * 0.08);
      ctx.lineCap = 'round';
      for (const offset of [profile.streakPosA, profile.streakPosB]) {
        ctx.beginPath();
        for (let i = 0; i <= steps; i += 2) {
          const u = i / steps;
          const t = t0 + span * u;
          const sx = xAt(t);
          const sy = yAt(t) + height * offset;
          if (i === 0) ctx.moveTo(sx, sy);
          else ctx.lineTo(sx, sy);
        }
        ctx.stroke();
      }
    }

    ctx.restore();
  }

  // Merge inline client rects that share the same visual line.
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

    // Convert into stage-canvas local coordinates (including STAGE_PAD).
    return merged.map((r) => ({
      x: r.left - stageRect.left + STAGE_PAD,
      y: r.top - stageRect.top + STAGE_PAD,
      w: r.width,
      h: r.height,
    }));
  }

  // Render a full pass (sweep, underline, scrub, or mark) at progress p in [0, 1] onto ctx.
  function renderTargetPass(ctx, target, pass, progress, isFinal) {
    const p = clamp(progress, 0, 1);
    if (p <= 0.003 || !target.lines.length) return;

    const { kind, isDark, lines, fontSize } = target;
    const isThin = kind === 'underline' || kind === 'scrub';
    const ink = inkForPass(pass.passIndex, isDark, isThin);

    if (kind === 'scrub') {
      // Multi-pass back-and-forth underlining ("Hin-und-her-Unterstreichen").
      // First pass draws 3 tight alternating legs (L->R, R->L, L->R);
      // re-scroll passes draw a probabilistic 1 or 2 legs within the same tight band.
      const totalWidth = lines.reduce((sum, l) => sum + l.w, 0) || 1;
      const rand = mulberry32(pass.seed ^ 0x9e3779b9);
      const legCount = pass.passIndex === 0 ? 3 : rand() > 0.42 ? 2 : 1;

      const legs =
        legCount === 3
          ? [
              { s: 0.0, e: 0.42, dir: pass.dir, yOff: 0, trimStart: 0.0, trimEnd: 0.0 },
              {
                s: 0.42,
                e: 0.74,
                dir: -pass.dir,
                yOff: 2.2 + rand() * 1.4,
                trimStart: 0.02 + rand() * 0.04,
                trimEnd: 0.01 + rand() * 0.05,
              },
              {
                s: 0.74,
                e: 1.0,
                dir: pass.dir,
                yOff: 0.8 + rand() * 2.1,
                trimStart: 0.01 + rand() * 0.04,
                trimEnd: 0.04 + rand() * 0.1,
              },
            ]
          : legCount === 2
            ? [
                {
                  s: 0.0,
                  e: 0.56,
                  dir: pass.dir,
                  yOff: (rand() * 2 - 1) * 1.6 + 1.2,
                  trimStart: 0.01 + rand() * 0.04,
                  trimEnd: 0.02 + rand() * 0.06,
                },
                {
                  s: 0.56,
                  e: 1.0,
                  dir: -pass.dir,
                  yOff: 1.8 + rand() * 2.0,
                  trimStart: 0.03 + rand() * 0.06,
                  trimEnd: 0.05 + rand() * 0.12,
                },
              ]
            : [
                {
                  s: 0.0,
                  e: 1.0,
                  dir: pass.dir,
                  yOff: 0.8 + rand() * 2.2,
                  trimStart: 0.02 + rand() * 0.05,
                  trimEnd: 0.03 + rand() * 0.08,
                },
              ];

      const baseThickness = clamp(fontSize * 0.145, 4.2, 8.2);

      // Distribute progress across lines sequentially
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
          const legInk =
            k === 0
              ? ink
              : inkForPass(Math.min(pass.passIndex + (k === 1 ? 1 : 2), MAX_PASSES - 1), isDark, true);
          const geom = {
            x: line.x + line.w * leg.trimStart,
            w: line.w * (1 - leg.trimStart - leg.trimEnd),
            cy: line.y + line.h - Math.max(1.5, fontSize * 0.07) + leg.yOff,
            h: baseThickness * (k === 0 ? 1.0 : 0.86),
          };
          drawChiselRibbon(ctx, geom, legProfile, legInk, leg.dir, 0, legP, isFinal || legP >= 0.99);
        }
      }
      return;
    }

    if (kind === 'mark') {
      // Compact felt-tip dab/swipe behind numerals (01-04 or step numbers 1-3).
      const box = lines[0];
      const isStep = target.el.classList.contains('step-number');
      if (isStep) {
        // Two brisk crossed diagonal-ish marker strokes behind the step numeral.
        const p1 = clamp(p / 0.62, 0, 1);
        const p2 = clamp((p - 0.52) / 0.48, 0, 1);
        const prof1 = makePassProfile(pass.seed + 13, 'sweep', pass.passIndex);
        prof1.padStart = 2.5;
        prof1.padEnd = 3.5;
        prof1.slant = -2.2;
        const g1 = { x: box.x + 2, w: box.w - 4, cy: box.y + box.h * 0.5, h: box.h * 0.72 };
        drawChiselRibbon(ctx, g1, prof1, ink, pass.dir, 0, p1, isFinal || p1 >= 0.99);
        if (p2 > 0.01) {
          const prof2 = makePassProfile(pass.seed + 311, 'sweep', pass.passIndex + 1);
          prof2.padStart = 1.5;
          prof2.padEnd = 2.5;
          prof2.slant = 2.6;
          prof2.yShift = 1.2;
          const ink2 = inkForPass(Math.min(pass.passIndex + 1, MAX_PASSES - 1), isDark, false);
          const g2 = { x: box.x + 3, w: box.w - 6, cy: box.y + box.h * 0.52, h: box.h * 0.56 };
          drawChiselRibbon(ctx, g2, prof2, ink2, -pass.dir, 0, p2, isFinal || p2 >= 0.99);
        }
      } else {
        const prof = makePassProfile(pass.seed + 19, 'sweep', pass.passIndex);
        prof.padStart = 2.5;
        prof.padEnd = 4.5;
        const geom = { x: box.x, w: box.w, cy: box.y + box.h * 0.52, h: box.h * 0.94 };
        drawChiselRibbon(ctx, geom, prof, ink, pass.dir, 0, p, isFinal || p >= 0.99);
      }
      return;
    }

    // Standard 'sweep' (broad chisel highlight) or single 'underline'
    const totalWidth = lines.reduce((sum, l) => sum + l.w, 0) || 1;
    let acc = 0;
    for (let li = 0; li < lines.length; li++) {
      const line = lines[li];
      const share = line.w / totalWidth;
      const lineP = clamp((p - acc) / share, 0, 1);
      acc += share;
      if (lineP <= 0.002) continue;

      const prof = makePassProfile(pass.seed + li * 131, kind, pass.passIndex);
      let geom;
      if (kind === 'underline') {
        const thickness = clamp(fontSize * 0.16, 4.2, 7.6);
        geom = {
          x: line.x,
          w: line.w,
          cy: line.y + line.h - Math.max(1.5, fontSize * 0.06),
          h: thickness,
        };
      } else {
        // Broad text sweep sits slightly low of full cap-height like a natural marker stroke
        geom = {
          x: line.x,
          w: line.w,
          cy: line.y + line.h * 0.55,
          h: line.h * 0.84,
        };
      }
      drawChiselRibbon(ctx, geom, prof, ink, pass.dir, 0, lineP, isFinal || lineP >= 0.99);
    }
  }

  // --- Stage & Target Lifecycle ---
  class HighlightStage {
    constructor(el) {
      this.el = el;
      this.isDark = el.dataset.hlTone === 'dark' || !!el.closest('.assistant');

      // Display canvas (visible behind text) + offscreen persistent ink canvas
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

      // Collect direct targets belonging to this stage (not nested stages)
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
          // Committed paper ink history: [{ passIndex, seed, dir, progress }]
          committed: [],
          // Currently rolling pass (not yet committed)
          active: null,
          // Scroll tracking state
          displayP: 0,
          targetP: 0,
          lastRawP: 0,
          passCount: 0,
          lastCommitAt: 0,
          wasInZone: false,
          settledDirection: 0, // 1 = settled at top (scrolled past down), -1 = settled below
          introStarted: false,
          introStartTime: 0,
          introDuration: kind === 'scrub' ? 760 : 540,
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
      // Tightly bounded probabilistic seed variation per pass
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

  // Under prefers-reduced-motion: draw one crisp organic pass for every target statically.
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

  // --- Scroll & Animation Coordinator ---
  let rafId = 0;
  let lastScrollY = window.scrollY;
  let scrollDir = 1; // 1 = scrolling down, -1 = scrolling up
  let lastScrollTime = performance.now();

  function computeRawProgress(el, vh, docMaxScroll, scrollY) {
    const rect = el.getBoundingClientRect();
    const centerY = rect.top + rect.height * 0.5;
    let enterY = vh * 0.88;
    let doneY = vh * 0.50;

    // Ensure elements near the very bottom of the page reach 100% before hitting max scroll.
    const docCenterY = centerY + scrollY;
    const distFromBottom = docMaxScroll + vh - docCenterY;
    const minCenterY = vh - distFromBottom;
    if (minCenterY + 28 > doneY) {
      doneY = minCenterY + 28;
      enterY = Math.max(enterY, doneY + 110);
    }

    const span = Math.max(80, enterY - doneY);
    return clamp((enterY - centerY) / span, 0, 1);
  }

  function tick(now) {
    rafId = 0;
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
        // 1) Above-the-fold intro beats animate automatically right on load.
        if (t.introOrder > 0 && t.passCount === 0 && scrollY < 160) {
          if (!t.introStarted) {
            t.introStarted = true;
            t.introStartTime = now + (t.introOrder - 1) * 340 + 180;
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

        // First-ever scroll-in (scrolling down across the trigger zone)
        if (t.passCount === 0) {
          if (rawP > 0.02) {
            if (!t.active) {
              stage.startPass(t, t.baseDir);
            }
            if (t.active) {
              // Follow forward progress; if user reverses sharply mid-stroke, commit partial & return.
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
          // Subsequent passes (re-scrolling back up or back down across an already-highlighted phrase)
          if (t.active) {
            const desiredP = t.active.mode === 'forward' ? rawP : 1 - rawP;
            if (desiredP < t.targetP - 0.18 && t.displayP > 0.2 && now - t.lastCommitAt > 420) {
              // Mid-pass reversal: commit the partial trace so far!
              stage.commitActive(t, now);
            } else {
              t.targetP = Math.max(t.targetP, clamp(desiredP, 0, 1));
            }
          } else if (t.passCount < MAX_PASSES && now - t.lastCommitAt > 520) {
            // Trigger a subtle re-pass when scrolling back across the zone in the opposite or renewed direction.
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

        // Update settled side when cleanly outside the active window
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

        // Smooth felt-tip glide toward targetP
        if (t.active) {
          const diff = t.targetP - t.displayP;
          if (Math.abs(diff) > 0.0025) {
            t.displayP += diff * 0.24;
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
        t.wasInZone = inZone;
      }

      stage.paint();
    }

    if (needsNextFrame || now - lastScrollTime < 140) {
      scheduleTick();
    }
  }

  function scheduleTick() {
    if (!rafId) {
      rafId = requestAnimationFrame(tick);
    }
  }

  window.addEventListener('scroll', scheduleTick, { passive: true });

  // Debounced resize & layout re-measurement so canvas strokes stay glued to text.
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

  // Kick off initial paint & hero intro beats.
  scheduleTick();
})();
