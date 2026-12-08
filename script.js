(() => {
  "use strict";

  const PALETTE = [".", "'", ",", ";", ":", "c", "l", "o", "d", "x", "k", "O", "0", "K", "X", "N", "W", "M"];
  const FONT_STACK =
    '"SFMono-Regular", "Cascadia Code", "Cascadia Mono", "Fira Code", "Fira Mono", Menlo, Consolas, "Liberation Mono", "Courier New", monospace';
  const DUR = { opening: 620, rising: 1200, lowering: 1200, closing: 620 };
  const MAX_FLAP_ANGLE = 2.08;
  const HEART_UNIT = 2.235;
  const HEART_CENTER_V = 0.1185;
  const TAU = Math.PI * 2;
  const LINE = {
    outline: { r: 255, g: 205, b: 226, glyph: "M" },
    flap: { r: 255, g: 177, b: 207, glyph: "M" },
    fold: { r: 255, g: 122, b: 169, glyph: "M" },
    lip: { r: 255, g: 210, b: 230, glyph: "M" },
    openFlap: { r: 188, g: 96, b: 132, glyph: "M" },
  };
  const LINE_STYLES = [null, LINE.outline, LINE.flap, LINE.fold, LINE.lip, LINE.openFlap];
  const PREVIEW = new URLSearchParams(window.location.search).has("preview");
  const REDUCED_MOTION = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  if (PREVIEW) document.documentElement.classList.add("is-preview");

  const terminalEl = document.querySelector(".terminal");
  const screenEl = document.querySelector(".terminal__screen");
  const sceneCanvas = document.getElementById("scene");
  const ctx = sceneCanvas.getContext("2d", { alpha: true });
  const ambientCanvas = document.getElementById("ambient");
  const actx = ambientCanvas.getContext("2d", { alpha: true });
  const hintEl = document.getElementById("hint");
  const hintTextEl = hintEl.querySelector(".hint__text");
  const statusEl = document.getElementById("status");

  let view = null;
  let ambient = null;
  let mask = null;
  let lineMask = null;
  let toneBuf = null;
  let colorBuf = null;
  let state = "closed";
  let phaseStart = 0;
  let openedAt = 0;
  let lastAmbientDraw = -Infinity;
  let started = false;

  const out = { r: 0, g: 0, b: 0, tone: 0 };

  const clamp = (value, min, max) => (value < min ? min : value > max ? max : value);
  const lerp = (a, b, t) => a + (b - a) * t;
  const easeInOutCubic = (t) =>
    t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;

  function mulberry32(seed) {
    let a = seed >>> 0;
    return function random() {
      a |= 0;
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function fitCanvas(canvas, context, width, height, dpr) {
    canvas.width = Math.max(1, Math.round(width * dpr));
    canvas.height = Math.max(1, Math.round(height * dpr));
    context.setTransform(dpr, 0, 0, dpr, 0, 0);
    context.textAlign = "center";
    context.textBaseline = "middle";
  }

  function makeDigits(rng, cols, rows, density, options) {
    const digits = [];
    for (let row = 0; row < rows; row += 1) {
      for (let col = 0; col < cols; col += 1) {
        if (rng() >= density) continue;
        const one = rng() < 0.5 ? "0" : "1";
        digits.push({
          row,
          col,
          a: one,
          b: one === "0" ? "1" : "0",
          phase: rng() * TAU,
          speed: options.minSpeed + rng() * (options.maxSpeed - options.minSpeed),
          base: options.minBase + rng() * (options.maxBase - options.minBase),
          flip: options.minFlip + rng() * (options.maxFlip - options.minFlip),
          tint: rng() < options.tintChance ? 1 : 0,
        });
      }
    }
    return digits;
  }

  function cacheTerminalRect() {
    if (!ambient || !terminalEl) return;
    const rect = terminalEl.getBoundingClientRect();
    ambient.terminalRect = {
      left: rect.left - 10,
      top: rect.top - 10,
      right: rect.right + 10,
      bottom: rect.bottom + 10,
    };
  }

  function resizeAll() {
    const width = screenEl.clientWidth;
    const height = screenEl.clientHeight;
    if (!width || !height || !ctx || !actx) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    fitCanvas(sceneCanvas, ctx, width, height, dpr);

    const fontPx = clamp(Math.min(width / 72, height / 38), 9, 17);
    const font = `${fontPx}px ${FONT_STACK}`;
    ctx.font = font;
    const charW = Math.max(1, ctx.measureText("M").width);
    const charH = fontPx * 1.04;
    const cols = Math.ceil(width / charW) + 1;
    const rows = Math.ceil(height / charH) + 1;

    const rng = mulberry32(
      0x1eafbeef ^ (Math.round(width * 100) * 31) ^ (Math.round(height * 100) << 12)
    );
    const digits = makeDigits(rng, cols, rows, 0.042, {
      minSpeed: 0.12,
      maxSpeed: 0.42,
      minBase: 0.35,
      maxBase: 1,
      minFlip: 7,
      maxFlip: 17,
      tintChance: 0.28,
    });

    view = { width, height, dpr, fontPx, charW, charH, cols, rows, digits };
    const cellCount = cols * rows;
    if (!mask || mask.length !== cellCount) {
      mask = new Uint8Array(cellCount);
      lineMask = new Uint8Array(cellCount);
      toneBuf = new Float32Array(cellCount);
      colorBuf = new Uint32Array(cellCount);
    }

    const aw = window.innerWidth;
    const ah = window.innerHeight;
    const adpr = Math.min(window.devicePixelRatio || 1, 2);
    fitCanvas(ambientCanvas, actx, aw, ah, adpr);
    const aFont = clamp(Math.min(aw, ah) * 0.026, 12, 25);
    const aFontCss = `${aFont}px ${FONT_STACK}`;
    actx.font = aFontCss;
    const acw = Math.max(1, actx.measureText("M").width);
    const ach = aFont * 1.12;
    const acols = Math.ceil(aw / acw) + 1;
    const arows = Math.ceil(ah / ach) + 1;
    const arng = mulberry32(0xc0ffee ^ (aw * 13) ^ (ah * 7));
    const aDigits = makeDigits(arng, acols, arows, 0.033, {
      minSpeed: 0.08,
      maxSpeed: 0.24,
      minBase: 0.35,
      maxBase: 1,
      minFlip: 11,
      maxFlip: 26,
      tintChance: 0.4,
    });

    ambient = {
      width: aw,
      height: ah,
      dpr: adpr,
      fontPx: aFont,
      charW: acw,
      charH: ach,
      cols: acols,
      rows: arows,
      digits: aDigits,
      terminalRect: ambient ? ambient.terminalRect : null,
    };
    cacheTerminalRect();
  }

  function setHint(text) {
    hintTextEl.textContent = text;
    hintEl.dataset.visible = "true";
  }

  function enterState(next) {
    state = next;
    sceneCanvas.dataset.state = next;

    if (next === "open") {
      openedAt = performance.now();
      sceneCanvas.setAttribute("aria-busy", "false");
      sceneCanvas.setAttribute("aria-expanded", "true");
      sceneCanvas.setAttribute("aria-label", "Fermer l’enveloppe");
      statusEl.textContent = "L’enveloppe est ouverte.";
      setHint("clique pour refermer");
      return;
    }

    if (next === "closed") {
      sceneCanvas.setAttribute("aria-busy", "false");
      sceneCanvas.setAttribute("aria-expanded", "false");
      sceneCanvas.setAttribute("aria-label", "Ouvrir l’enveloppe");
      statusEl.textContent = "L’enveloppe est fermée.";
      setHint("clique pour ouvrir");
      return;
    }

    hintEl.dataset.visible = "false";
    sceneCanvas.setAttribute("aria-busy", "true");
  }

  function activate() {
    if (state !== "closed" && state !== "open") return;
    if (PREVIEW) return;
    phaseStart = performance.now();
    enterState(state === "closed" ? "opening" : "lowering");
  }

  function advanceState(now) {
    if (state === "opening" && now - phaseStart >= DUR.opening) {
      phaseStart = now;
      enterState("rising");
    } else if (state === "rising" && now - phaseStart >= DUR.rising) {
      phaseStart = now;
      enterState("open");
    } else if (state === "lowering" && now - phaseStart >= DUR.lowering) {
      phaseStart = now;
      enterState("closing");
    } else if (state === "closing" && now - phaseStart >= DUR.closing) {
      phaseStart = now;
      enterState("closed");
    }
  }

  function getProgress(now) {
    let flap = 0;
    let heart = 0;

    if (state === "opening") {
      flap = easeInOutCubic(clamp((now - phaseStart) / DUR.opening, 0, 1));
    } else if (state === "rising" || state === "open" || state === "lowering") {
      flap = 1;
    } else if (state === "closing") {
      flap = 1 - easeInOutCubic(clamp((now - phaseStart) / DUR.closing, 0, 1));
    }

    if (state === "rising") {
      heart = easeInOutCubic(clamp((now - phaseStart) / DUR.rising, 0, 1));
    } else if (state === "open") {
      heart = 1;
    } else if (state === "lowering") {
      heart = 1 - easeInOutCubic(clamp((now - phaseStart) / DUR.lowering, 0, 1));
    }

    if (PREVIEW) {
      flap = 0;
      heart = 0;
    }

    return { flap, heart };
  }

  function buildGeometry(now, flapP, heartP) {
    const { width: W, height: H, charW, charH } = view;
    const isSmall = W < 560;
    const isShort = H < 420;

    let envW = Math.min(
      W * (isSmall ? 0.84 : 0.66),
      H * (isShort ? 0.72 : 0.84),
      780
    );
    let envH = envW * 0.56;
    let heartH = envH * 0.68;
    let gap = Math.max(4, envH * 0.045);
    let groupH = envH + heartH + gap;

    const topPad = Math.max(14, H * 0.05);
    const bottomPad = Math.max(42, H * 0.12);
    const available = H - topPad - bottomPad;

    if (groupH > available) {
      const factor = (available / groupH) * 0.985;
      envW *= factor;
      envH *= factor;
      heartH *= factor;
      gap *= factor;
      groupH = envH + heartH + gap;
    }

    const groupTop = topPad + Math.max(0, (available - groupH) / 2);
    const cx = W / 2;
    const bobAmp = envH * 0.013;
    const bob = PREVIEW || REDUCED_MOTION
      ? 0
      : Math.sin((now / 1000) * 1.15 + 0.3) * bobAmp;

    const top = groupTop + heartH + gap + bob;
    const bottom = top + envH;
    const left = cx - envW / 2;
    const right = cx + envW / 2;

    const gapOpen = flapP * envH * 0.095;
    const frontTop = top + gapOpen;
    const foldY = bottom - envH * 0.16;
    const flapDepth = envH * 0.55;
    const angle = flapP * MAX_FLAP_ANGLE;
    const flapTipY = top + flapDepth * Math.cos(angle);
    const openSide = angle > Math.PI / 2;

    const finalHeartY = top - gap - heartH / 2;
    const startHeartY = top + envH * 0.57;
    const curHeartH = heartH * (0.43 + 0.57 * heartP);
    const heartCy = lerp(startHeartY, finalHeartY, heartP);

    let beat = 1;
    if (state === "open" && !PREVIEW && !REDUCED_MOTION) {
      const elapsed = (now - openedAt) / 1000;
      const bt = ((elapsed % 2) + 2) % 2;
      const first = Math.exp(-Math.pow((bt - 0.14) / 0.055, 2));
      const second = 0.52 * Math.exp(-Math.pow((bt - 0.34) / 0.07, 2));
      beat = 1 + Math.min(1, first + second) * 0.045;
    }

    const heartScale = (curHeartH / HEART_UNIT) * beat;
    const heartHalfW = heartScale * 1.139;
    const heartHalfH = heartScale * 1.1175;
    const heartTop = heartCy - heartHalfH;

    return {
      W,
      H,
      charW,
      charH,
      cx,
      envW,
      envH,
      left,
      right,
      top,
      bottom,
      frontTop,
      foldY,
      flapTipY,
      openSide,
      heartCx: cx,
      heartCy,
      heartScale,
      heartHalfW,
      heartHalfH,
      heartTop,
      heartBottom: heartCy + heartHalfH,
      heartVisible: heartTop < frontTop,
    };
  }

  function pointInTriangle(px, py, ax, ay, bx, by, cx, cy) {
    const area = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay);
    if (Math.abs(area) < 0.5) return false;
    const d1 = (px - bx) * (ay - by) - (ax - bx) * (py - by);
    const d2 = (px - cx) * (by - cy) - (bx - cx) * (py - cy);
    const d3 = (px - ax) * (cy - ay) - (cx - ax) * (py - ay);
    const hasNeg = d1 < 0 || d2 < 0 || d3 < 0;
    const hasPos = d1 > 0 || d2 > 0 || d3 > 0;
    return !(hasNeg && hasPos);
  }

  function sampleFront(x, y, g) {
    const nx = clamp((x - g.left) / g.envW, 0, 1);
    const ny = clamp((y - g.frontTop) / Math.max(1, g.bottom - g.frontTop), 0, 1);
    const light = clamp(1 - (0.4 * nx + 0.6 * ny), 0, 1);
    const sheen = 0.08 * Math.exp(-Math.pow((ny - 0.22) / 0.16, 2)) * (1 - nx * 0.35);
    const tone = clamp(0.27 + 0.16 * light + sheen * 0.12, 0, 1);
    const mult = 0.89 + 0.1 * light;

    out.r = 255 * mult;
    out.g = 158 * mult;
    out.b = 196 * mult;
    out.tone = tone;
    return true;
  }

  function sampleFlapFront(x, y, g) {
    const nx = clamp((x - g.cx) / (g.envW / 2), -1, 1);
    const span = Math.max(1, g.flapTipY - g.top);
    const ny = clamp((y - g.top) / span, 0, 1);
    const light = clamp(1 - 0.22 * Math.abs(nx) - 0.34 * ny, 0, 1);
    const tone = clamp(0.62 + 0.12 * light, 0, 1);
    const mult = 0.98 + 0.04 * light;

    out.r = 255 * mult;
    out.g = 158 * mult;
    out.b = 196 * mult;
    out.tone = tone;
    return true;
  }

  function sampleFlapBack(x, y, g) {
    const span = Math.max(1, g.top - g.flapTipY);
    const v = clamp((y - g.flapTipY) / span, 0, 1);
    const nx = (x - g.cx) / (g.envW / 2);
    const light = clamp(0.4 + 0.4 * v + 0.2 * (1 - Math.abs(nx)), 0, 1);

    out.r = 148 + 18 * light;
    out.g = 58 + 12 * light;
    out.b = 88 + 15 * light;
    out.tone = clamp(0.34 + 0.14 * light, 0, 1);
    return true;
  }

  function sampleInterior(x, y, g) {
    const band = Math.max(1, g.frontTop - g.top);
    const v = clamp((y - g.top) / band, 0, 1);

    out.r = 100 + 12 * v;
    out.g = 32 + 6 * v;
    out.b = 53 + 8 * v;
    out.tone = clamp(0.1 + 0.12 * v, 0, 1);
    return true;
  }

  function sampleHeart(x, y, g) {
    const dx = (x - g.heartCx) / g.heartScale;
    const dy = (g.heartCy - y) / g.heartScale;
    if (Math.abs(dx) > 1.139 || Math.abs(dy + HEART_CENTER_V) > 1.1175) return false;

    const v = dy + HEART_CENTER_V;
    const a = dx * dx + v * v - 1;
    const f = a * a * a - dx * dx * v * v * v;
    if (f > 0) return false;

    const nx = dx / 1.139;
    const ny = v / 1.1175;
    const nz2 = 1 - nx * nx - ny * ny;
    const nz = nz2 > 0 ? Math.sqrt(nz2) : 0;
    const diff = nx * -0.45 + ny * 0.66 + nz * 0.6;
    const light = clamp(0.5 + 0.6 * diff, 0, 1);

    let r = 224 * (0.84 + 0.16 * light);
    let gg = 69 * (0.84 + 0.16 * light);
    let b = 123 * (0.84 + 0.16 * light);
    const highlight = clamp((diff - 0.42) / 0.5, 0, 1) * 0.32;
    r += (255 - r) * highlight;
    gg += (126 - gg) * highlight;
    b += (171 - b) * highlight;

    out.r = r;
    out.g = gg;
    out.b = b;
    out.tone = clamp(0.76 + 0.24 * light, 0, 1);
    return true;
  }

  function insideHeartAt(x, y, g) {
    const dx = (x - g.heartCx) / g.heartScale;
    const dy = (g.heartCy - y) / g.heartScale;
    if (Math.abs(dx) > 1.139 || Math.abs(dy + HEART_CENTER_V) > 1.1175) return false;
    const v = dy + HEART_CENTER_V;
    const a = dx * dx + v * v - 1;
    return a * a * a - dx * dx * v * v * v <= 0;
  }

  function sampleScene(x, y, g) {
    const inBody = x >= g.left && x <= g.right && y >= g.top && y <= g.bottom;

    if (!g.openSide &&
        pointInTriangle(x, y, g.left, g.top, g.right, g.top, g.cx, g.flapTipY)) {
      return sampleFlapFront(x, y, g);
    }

    if (x >= g.left && x <= g.right && y >= g.frontTop && y <= g.bottom) {
      return sampleFront(x, y, g);
    }

    if (g.heartVisible && sampleHeart(x, y, g)) return true;

    if (x >= g.left && x <= g.right && y >= g.top && y <= g.frontTop) {
      return sampleInterior(x, y, g);
    }

    if (g.openSide && inBody && g.flapTipY < y && y < g.top &&
        pointInTriangle(x, y, g.left, g.top, g.right, g.top, g.cx, g.flapTipY)) {
      return sampleFlapBack(x, y, g);
    }

    return false;
  }

  function cellOfPoint(x, y) {
    return {
      col: clamp(Math.round(x / view.charW - 0.5), 0, view.cols - 1),
      row: clamp(Math.round(y / view.charH - 0.5), 0, view.rows - 1),
    };
  }

  function markLine(x0, y0, x1, y1, styleIndex, skip, thick = 1) {
    if (!view || !lineMask) return;
    const a = cellOfPoint(x0, y0);
    const b = cellOfPoint(x1, y1);
    let col = a.col;
    let row = a.row;
    const endCol = b.col;
    const endRow = b.row;
    const dx = Math.abs(endCol - col);
    const sx = col < endCol ? 1 : -1;
    const dy = -Math.abs(endRow - row);
    const sy = row < endRow ? 1 : -1;
    let error = dx + dy;

    for (;;) {
      for (let extra = 0; extra < thick; extra += 1) {
        const r = row + extra;
        if (r < 0 || r >= view.rows) continue;
        const index = r * view.cols + col;
        const cellX = (col + 0.5) * view.charW;
        const cellY = (r + 0.5) * view.charH;
        if (!skip || !skip(cellX, cellY)) {
          if (!lineMask[index]) {
            lineMask[index] = styleIndex;
            mask[index] = 1;
          }
        }
      }
      if (col === endCol && row === endRow) break;
      const doubled = error * 2;
      if (doubled >= dy) {
        error += dy;
        col += sx;
      }
      if (doubled <= dx) {
        error += dx;
        row += sy;
      }
    }
  }

  function markStructure(g) {
    lineMask.fill(0);
    markLine(g.left, g.top, g.right, g.top, 1);
    markLine(g.right, g.top, g.right, g.bottom, 1);
    markLine(g.right, g.bottom, g.left, g.bottom, 1);
    markLine(g.left, g.bottom, g.left, g.top, 1);

    if (g.frontTop - g.top > 0.5) {
      markLine(g.left, g.frontTop, g.right, g.frontTop, 4);
    }

    if (!g.openSide) {
      markLine(g.left, g.top, g.cx, g.flapTipY, 2, null, 2);
      markLine(g.right, g.top, g.cx, g.flapTipY, 2, null, 2);
    } else {
      markLine(g.left, g.top, g.cx, g.flapTipY, 5, (x, y) => insideHeartAt(x, y, g));
      markLine(g.right, g.top, g.cx, g.flapTipY, 5, (x, y) => insideHeartAt(x, y, g));
    }

    markLine(g.left, g.bottom, g.cx, g.foldY, 3);
    markLine(g.right, g.bottom, g.cx, g.foldY, 3);
  }

  const SS = 3;
  const invSamples = 1 / (SS * SS);

  function drawInnerBinary(now) {
    const { width, height, cols, charW, charH, digits } = view;
    const time = PREVIEW ? 2.4 : now / 1000;
    ctx.font = `${view.fontPx}px ${FONT_STACK}`;

    for (let i = 0; i < digits.length; i += 1) {
      const d = digits[i];
      const index = d.row * cols + d.col;
      if (mask[index]) continue;

      const x = (d.col + 0.5) * charW;
      const y = (d.row + 0.5) * charH;
      if (x < 0 || x > width || y < 0 || y > height) continue;

      const pulse = 0.5 + 0.5 * Math.sin(time * d.speed + d.phase);
      const alpha = 0.025 + 0.12 * d.base * (0.28 + 0.72 * pulse);
      const showA = Math.floor((time + d.phase * 2) / d.flip) % 2 === 0;
      const glyph = showA ? d.a : d.b;
      const tint = d.tint
        ? `rgba(224, 69, 123, ${alpha.toFixed(3)})`
        : `rgba(255, 158, 196, ${alpha.toFixed(3)})`;
      ctx.fillStyle = tint;
      ctx.fillText(glyph, x, y);
    }
  }

  function drawScene(now) {
    if (!view || !ctx) return;
    const { width, height, charW, charH, cols, rows } = view;
    const progress = getProgress(now);
    const g = buildGeometry(now, progress.flap, progress.heart);

    ctx.clearRect(0, 0, width, height);
    mask.fill(0);

    const minX = Math.min(g.left, g.heartCx - g.heartHalfW) - charW * 1.4;
    const maxX = Math.max(g.right, g.heartCx + g.heartHalfW) + charW * 1.4;
    let minY = Math.min(g.top, g.heartTop) - charH * 1.4;
    let maxY = Math.max(g.bottom, g.heartBottom) + charH * 1.4;
    if (g.openSide) minY = Math.min(minY, g.flapTipY - charH * 1.4);

    const startCol = clamp(Math.floor(minX / charW), 0, cols - 1);
    const endCol = clamp(Math.ceil(maxX / charW), 0, cols - 1);
    const startRow = clamp(Math.floor(minY / charH), 0, rows - 1);
    const endRow = clamp(Math.ceil(maxY / charH), 0, rows - 1);

    for (let row = startRow; row <= endRow; row += 1) {
      const cellY = (row + 0.5) * charH;
      for (let col = startCol; col <= endCol; col += 1) {
        const cellX = (col + 0.5) * charW;
        let ar = 0;
        let ag = 0;
        let ab = 0;
        let at = 0;
        let hits = 0;

        for (let sy = 0; sy < SS; sy += 1) {
          const py = row * charH + ((sy + 0.5) / SS) * charH;
          for (let sx = 0; sx < SS; sx += 1) {
            const px = col * charW + ((sx + 0.5) / SS) * charW;
            if (!sampleScene(px, py, g)) continue;
            ar += out.r;
            ag += out.g;
            ab += out.b;
            at += out.tone;
            hits += 1;
          }
        }

        if (!hits) continue;
        const coverage = hits * invSamples;
        const tone = (at / hits) * Math.pow(coverage, 0.72);
        if (tone < 0.032) continue;

        const index = row * cols + col;
        mask[index] = 1;
        toneBuf[index] = tone;
        colorBuf[index] =
          (clamp(Math.round(ar / hits), 0, 255) << 16) |
          (clamp(Math.round(ag / hits), 0, 255) << 8) |
          clamp(Math.round(ab / hits), 0, 255);
      }
    }

    markStructure(g);
    drawInnerBinary(now);

    ctx.font = `${view.fontPx}px ${FONT_STACK}`;
    for (let row = startRow; row <= endRow; row += 1) {
      const y = (row + 0.5) * charH;
      for (let col = startCol; col <= endCol; col += 1) {
        const index = row * cols + col;
        if (!mask[index]) continue;

        const lineStyle = lineMask[index] ? LINE_STYLES[lineMask[index]] : null;
        if (lineStyle) {
          if (lineStyle.gap) continue;
          ctx.fillStyle = `rgb(${lineStyle.r}, ${lineStyle.g}, ${lineStyle.b})`;
          ctx.fillText(lineStyle.glyph, (col + 0.5) * charW, y);
          continue;
        }

        const tone = toneBuf[index];
        const color = colorBuf[index];
        const r = (color >> 16) & 255;
        const gg = (color >> 8) & 255;
        const b = color & 255;
        const paletteIndex = clamp(
          Math.round(tone * (PALETTE.length - 1)),
          0,
          PALETTE.length - 1
        );

        ctx.fillStyle = `rgb(${r}, ${gg}, ${b})`;
        ctx.fillText(PALETTE[paletteIndex], (col + 0.5) * charW, y);
      }
    }
  }

  function drawAmbient(now) {
    if (!ambient || !actx) return;
    if (now - lastAmbientDraw < 100) return;
    lastAmbientDraw = now;

    const { width, height, charW, charH, digits, terminalRect } = ambient;
    const time = PREVIEW ? 2.4 : now / 1000;
    actx.clearRect(0, 0, width, height);
    actx.font = `${ambient.fontPx}px ${FONT_STACK}`;

    for (let i = 0; i < digits.length; i += 1) {
      const d = digits[i];
      const x = (d.col + 0.5) * charW;
      const y = (d.row + 0.5) * charH;
      if (x < 0 || x > width || y < 0 || y > height) continue;
      if (
        terminalRect &&
        x > terminalRect.left &&
        x < terminalRect.right &&
        y > terminalRect.top &&
        y < terminalRect.bottom
      ) {
        continue;
      }

      const pulse = 0.5 + 0.5 * Math.sin(time * d.speed + d.phase);
      const alpha = 0.02 + 0.1 * d.base * (0.25 + 0.75 * pulse);
      const showA = Math.floor((time + d.phase * 3) / d.flip) % 2 === 0;
      const glyph = showA ? d.a : d.b;
      const tint = d.tint
        ? `rgba(224, 69, 123, ${alpha.toFixed(3)})`
        : `rgba(255, 158, 196, ${alpha.toFixed(3)})`;
      actx.fillStyle = tint;
      actx.fillText(glyph, x, y);
    }
  }

  function loop(now) {
    advanceState(now);
    drawScene(now);
    drawAmbient(now);
    window.requestAnimationFrame(loop);
  }

  function init() {
    if (started) return;
    started = true;
    sceneCanvas.dataset.state = "closed";
    sceneCanvas.setAttribute("aria-busy", "false");
    setHint("clique pour ouvrir");

    resizeAll();

    sceneCanvas.addEventListener("click", activate);
    sceneCanvas.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" && event.key !== " " && event.key !== "Spacebar" && event.code !== "Space") {
        return;
      }
      event.preventDefault();
      if (event.repeat) return;
      activate();
    });

    const resizeObserver = new ResizeObserver(() => resizeAll());
    resizeObserver.observe(screenEl);
    window.addEventListener("resize", resizeAll, { passive: true });
    window.addEventListener("orientationchange", () => {
      window.setTimeout(resizeAll, 80);
    }, { passive: true });

    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(resizeAll);
    }
    window.addEventListener("load", resizeAll, { once: true });

    window.requestAnimationFrame(loop);
  }

  init();
})();
