(() => {
  "use strict";

  const FONT_STACK =
    '"SFMono-Regular", "Cascadia Code", "Cascadia Mono", "Fira Code", "Fira Mono", Menlo, Consolas, "Liberation Mono", "Courier New", monospace';
  const GLYPHS = ["0", "1"];
  const LEVELS = 16;
  const DUR = { opening: 620, rising: 1200, lowering: 1200, closing: 620 };
  const MAX_FLAP_ANGLE = 2.08;
  const HEART_UNIT = 2.235;
  const HEART_CENTER_V = 0.1185;
  const TAU = Math.PI * 2;
  const PREVIEW = new URLSearchParams(window.location.search).has("preview");
  const REDUCED_MOTION = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  const LAYER = { NONE: 0, BACK: 1, INNER: 2, HEART: 3, FACE: 4, FLAP: 5 };
  const STYLE = {
    RIM: 1,
    FLAP_EDGE: 2,
    FLAP_SHADOW: 3,
    FOLD_CREASE: 4,
    FOLD_HI: 5,
    LIP: 6,
    OPEN_FLAP: 7,
  };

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
  let envelopeCaches = null;
  let heartCache = null;
  let haloCache = null;
  let buildingCache = false;
  let state = "closed";
  let phaseStart = 0;
  let openedAt = 0;
  let lastAmbientDraw = -Infinity;
  let started = false;
  let particles = [];

  let subjectMask = null;
  let subjectLayer = null;
  let subjectLevel = null;
  let subjectGlyph = null;
  let structureMask = null;

  const clamp = (value, min, max) => (value < min ? min : value > max ? max : value);
  const lerp = (a, b, t) => a + (b - a) * t;
  const easeInOutCubic = (t) =>
    t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;

  function mixColor(a, b, t) {
    return [
      Math.round(lerp(a[0], b[0], t)),
      Math.round(lerp(a[1], b[1], t)),
      Math.round(lerp(a[2], b[2], t)),
    ];
  }

  function makePalette(base, highlight, shadow) {
    const colors = [];
    for (let i = 0; i < LEVELS; i += 1) {
      if (i === 0) {
        colors.push(shadow);
      } else if (i <= 12) {
        colors.push(mixColor(shadow, base, Math.pow(i / 12, 1.1)));
      } else {
        colors.push(mixColor(base, highlight, (i - 12) / 3));
      }
    }
    return colors;
  }

  // 16 niveaux par couleur. Le niveau 12 correspond exactement aux bases demandées.
  const ENVELOPE_PALETTE = makePalette([255, 158, 196], [255, 235, 246], [18, 6, 12]);
  const HEART_PALETTE = makePalette([224, 69, 123], [255, 150, 190], [14, 4, 9]);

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

  function hash2(x, y, seed = 0) {
    let h = Math.imul(x + seed * 131, 374761393) + Math.imul(y + seed * 71, 668265263);
    h = (h ^ (h >>> 13)) * 1274126177;
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  }

  function fitCanvas(canvas, context, width, height, dpr) {
    canvas.width = Math.max(1, Math.round(width * dpr));
    canvas.height = Math.max(1, Math.round(height * dpr));
    context.setTransform(dpr, 0, 0, dpr, 0, 0);
    context.imageSmoothingEnabled = false;
  }

  function makeAtlas(cellDevice, dpr, palette) {
    const canvas = document.createElement("canvas");
    canvas.width = cellDevice * 2;
    canvas.height = cellDevice * LEVELS;
    const c = canvas.getContext("2d");
    c.textAlign = "center";
    c.textBaseline = "middle";
    c.font = `700 ${cellDevice * 1.3}px ${FONT_STACK}`;
    for (let level = 0; level < LEVELS; level += 1) {
      const [r, g, b] = palette[level];
      const color = `rgb(${r}, ${g}, ${b})`;
      c.fillStyle = color;
      c.strokeStyle = color;
      c.lineWidth = Math.max(1, cellDevice * 0.08);
      for (let glyph = 0; glyph < 2; glyph += 1) {
        const x = cellDevice * (glyph + 0.5);
        const y = cellDevice * (level + 0.5);
        c.fillText(GLYPHS[glyph], x, y);
        c.strokeText(GLYPHS[glyph], x, y);
      }
    }
    return { canvas, cellDevice, cell: cellDevice / dpr };
  }

  function drawSpriteOn(context, atlas, level, glyph, x, y, size) {
    if (level <= 0) return;
    const c = atlas.cellDevice;
    context.drawImage(
      atlas.canvas,
      glyph * c,
      level * c,
      c,
      c,
      x,
      y,
      size,
      size
    );
  }

  function makeBackgroundCells(rng, cols, rows, density) {
    const cells = [];
    for (let row = 0; row < rows; row += 1) {
      for (let col = 0; col < cols; col += 1) {
        if (rng() >= density) continue;
        cells.push({
          col,
          row,
          base: rng() < 0.5 ? 0 : 1,
          tint: rng() < 0.3 ? 1 : 0,
          delay: ((col / cols) * 0.8 + (row / rows) * 0.2) * 5.5 + rng() * 0.7,
          phase: rng() * TAU,
        });
      }
    }
    return cells;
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

    const desiredCell = width < 560 ? 7 : 9;
    const cellDevice = Math.max(5, Math.round(desiredCell * dpr));
    const cell = cellDevice / dpr;
    const cols = Math.ceil(width / cell);
    const rows = Math.ceil(height / cell);
    const envAtlas = makeAtlas(cellDevice, dpr, ENVELOPE_PALETTE);
    const heartAtlas = makeAtlas(cellDevice, dpr, HEART_PALETTE);
    const rng = mulberry32(
      0x1eafbeef ^ (Math.round(width * 100) * 31) ^ (Math.round(height * 100) << 12)
    );
    const backgroundCells = makeBackgroundCells(rng, cols, rows, 0.03);

    view = {
      width,
      height,
      dpr,
      cell,
      cellDevice,
      cols,
      rows,
      envAtlas,
      heartAtlas,
      backgroundCells,
    };

    const cellCount = cols * rows;
    if (!subjectMask || subjectMask.length !== cellCount) {
      subjectMask = new Uint8Array(cellCount);
      subjectLayer = new Uint8Array(cellCount);
      subjectLevel = new Uint8Array(cellCount);
      subjectGlyph = new Uint8Array(cellCount);
      structureMask = new Uint8Array(cellCount);
    }

    const aw = window.innerWidth;
    const ah = window.innerHeight;
    const adpr = Math.min(window.devicePixelRatio || 1, 2);
    fitCanvas(ambientCanvas, actx, aw, ah, adpr);
    const desiredAmbient = aw < 560 ? 12 : 18;
    const aCellDevice = Math.max(8, Math.round(desiredAmbient * adpr));
    const aCell = aCellDevice / adpr;
    const aCols = Math.ceil(aw / aCell);
    const aRows = Math.ceil(ah / aCell);
    const aRng = mulberry32(0xc0ffee ^ (aw * 13) ^ (ah * 7));
    const aCells = makeBackgroundCells(aRng, aCols, aRows, 0.015);
    ambient = {
      width: aw,
      height: ah,
      dpr: adpr,
      cell: aCell,
      cellDevice: aCellDevice,
      cols: aCols,
      rows: aRows,
      envAtlas: makeAtlas(aCellDevice, adpr, ENVELOPE_PALETTE),
      heartAtlas: makeAtlas(aCellDevice, adpr, HEART_PALETTE),
      cells: aCells,
      terminalRect: ambient ? ambient.terminalRect : null,
    };
    buildCaches();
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
      if (!REDUCED_MOTION && !PREVIEW) {
        spawnParticles(now, buildGeometry(now, 1, 0));
      }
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

  function getBeat(now) {
    if (buildingCache || state !== "open" || PREVIEW || REDUCED_MOTION) {
      return { scale: 1, pulse: 0, bt: -1 };
    }
    const elapsed = (now - openedAt) / 1000;
    const bt = ((elapsed % 2) + 2) % 2;
    const first = Math.exp(-Math.pow((bt - 0.14) / 0.055, 2));
    const second = 0.52 * Math.exp(-Math.pow((bt - 0.34) / 0.07, 2));
    const pulse = Math.min(1, first + second);
    return { scale: 1 + pulse * 0.045, pulse, bt };
  }

  function buildGeometry(now, flapP, heartP, bobOverride) {
    const { width: W, height: H } = view;
    const isSmall = W < 560;
    const isShort = H < 420;

    let envW = Math.min(
      W * (isSmall ? 0.84 : 0.66),
      H * (isShort ? 0.72 : 0.84),
      780
    );
    let envH = envW * 0.56;
    let heartH = envH * (isSmall ? 1.0 : 0.82);
    let gap = Math.max(4, envH * 0.06);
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
    const bob = bobOverride !== undefined
      ? bobOverride
      : PREVIEW || REDUCED_MOTION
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
    const beat = getBeat(now);

    const heartScale = (curHeartH / HEART_UNIT) * beat.scale;
    const heartHalfW = heartScale * 1.139;
    const heartHalfH = heartScale * 1.1175;
    const heartTop = heartCy - heartHalfH;

    return {
      W,
      H,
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
      heartP,
      heartCx: cx,
      heartCy,
      heartScale,
      heartHalfW,
      heartHalfH,
      heartTop,
      heartBottom: heartCy + heartHalfH,
      heartVisible: heartTop < frontTop,
      beatPulse: beat.pulse,
      beatBt: beat.bt,
      bob,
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

  function insideHeartAt(x, y, g) {
    const dx = (x - g.heartCx) / g.heartScale;
    const dy = (g.heartCy - y) / g.heartScale;
    if (Math.abs(dx) > 1.139 || Math.abs(dy + HEART_CENTER_V) > 1.1175) return false;
    const v = dy + HEART_CENTER_V;
    const a = dx * dx + v * v - 1;
    return a * a * a - dx * dx * v * v * v <= 0;
  }

  function layerAt(x, y, g) {
    const inX = x >= g.left && x <= g.right;
    if (!g.openSide && inX &&
        pointInTriangle(x, y, g.left, g.top, g.right, g.top, g.cx, g.flapTipY)) {
      return LAYER.FLAP;
    }
    if (inX && y >= g.frontTop && y <= g.bottom) return LAYER.FACE;
    if (g.heartVisible && insideHeartAt(x, y, g)) return LAYER.HEART;
    if (inX && y >= g.top && y <= g.frontTop) return LAYER.INNER;
    if (g.openSide &&
        pointInTriangle(x, y, g.left, g.top, g.right, g.top, g.cx, g.flapTipY)) {
      return LAYER.BACK;
    }
    return LAYER.NONE;
  }

  function layerLevel(layer, x, y, g) {
    if (layer === LAYER.HEART) {
      const dx = (x - g.heartCx) / g.heartScale;
      const dy = (g.heartCy - y) / g.heartScale;
      const v = dy + HEART_CENTER_V;
      const nx = dx / 1.139;
      const ny = v / 1.1175;
      const nz2 = 1 - nx * nx - ny * ny;
      const nz = nz2 > 0 ? Math.sqrt(nz2) : 0;
      const diff = nx * -0.45 + ny * 0.66 + nz * 0.6;
      const light = clamp(0.5 + 0.6 * diff, 0, 1);
      let level = 5 + Math.round(light * 4);
      if (diff > 0.45) level += 1;
      if (diff > 0.7) level = 12;
      return clamp(level, 5, 12);
    }

    if (layer === LAYER.FACE) {
      const nx = clamp((x - g.left) / g.envW, 0, 1);
      const ny = clamp((y - g.frontTop) / Math.max(1, g.bottom - g.frontTop), 0, 1);
      const light = clamp(1 - (0.42 * nx + 0.58 * ny), 0, 1);
      const sheen = 0.12 * Math.exp(-Math.pow((ny - 0.22) / 0.13, 2)) * (1 - nx * 0.3);
      return clamp(4 + Math.round(light * 3 + sheen), 4, 8);
    }

    if (layer === LAYER.FLAP) {
      const nx = clamp((x - g.cx) / (g.envW / 2), -1, 1);
      const ny = clamp((y - g.top) / Math.max(1, g.flapTipY - g.top), 0, 1);
      const light = clamp(1 - 0.22 * Math.abs(nx) - 0.34 * ny, 0, 1);
      return clamp(9 + Math.round(light * 4), 9, 13);
    }

    if (layer === LAYER.INNER) {
      const v = clamp((y - g.top) / Math.max(1, g.frontTop - g.top), 0, 1);
      return clamp(1 + Math.round(v * 2), 1, 4);
    }

    if (layer === LAYER.BACK) {
      const span = Math.max(1, g.top - g.flapTipY);
      const v = clamp((y - g.flapTipY) / span, 0, 1);
      const nx = (x - g.cx) / (g.envW / 2);
      const light = clamp(0.4 + 0.4 * v + 0.2 * (1 - Math.abs(nx)), 0, 1);
      return clamp(3 + Math.round(light * 4), 3, 7);
    }

    return 0;
  }

  function cellOfPoint(x, y) {
    return {
      col: clamp(Math.round(x / view.cell - 0.5), 0, view.cols - 1),
      row: clamp(Math.round(y / view.cell - 0.5), 0, view.rows - 1),
    };
  }

  function markLine(x0, y0, x1, y1, style, skip, thick = 1) {
    if (!view || !structureMask) return;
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
        if (col < 0 || col >= view.cols || r < 0 || r >= view.rows) continue;
        const index = r * view.cols + col;
        const x = (col + 0.5) * view.cell;
        const y = (r + 0.5) * view.cell;
        if ((!skip || !skip(x, y)) && !structureMask[index]) {
          structureMask[index] = style;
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
    structureMask.fill(0);
    markLine(g.left, g.top, g.right, g.top, STYLE.RIM, null, 2);
    markLine(g.right, g.top, g.right, g.bottom, STYLE.RIM, null, 2);
    markLine(g.right, g.bottom, g.left, g.bottom, STYLE.RIM, null, 2);
    markLine(g.left, g.bottom, g.left, g.top, STYLE.RIM, null, 2);

    if (g.frontTop - g.top > view.cell * 0.3) {
      markLine(g.left, g.frontTop, g.right, g.frontTop, STYLE.LIP, null, 1);
    }

    if (!g.openSide) {
      markLine(g.left, g.top, g.cx, g.flapTipY, STYLE.FLAP_EDGE, null, 2);
      markLine(g.right, g.top, g.cx, g.flapTipY, STYLE.FLAP_EDGE, null, 2);
      const shadowY = view.cell * 2.05;
      markLine(g.left, g.top + shadowY, g.cx, g.flapTipY + shadowY, STYLE.FLAP_SHADOW, null, 2);
      markLine(g.right, g.top + shadowY, g.cx, g.flapTipY + shadowY, STYLE.FLAP_SHADOW, null, 2);
    } else {
      markLine(g.left, g.top, g.cx, g.flapTipY, STYLE.OPEN_FLAP, (x, y) =>
        insideHeartAt(x, y, g)
      , 2);
      markLine(g.right, g.top, g.cx, g.flapTipY, STYLE.OPEN_FLAP, (x, y) =>
        insideHeartAt(x, y, g)
      , 2);
    }

    const hiY = view.cell * 2.05;
    markLine(g.left, g.bottom - hiY, g.cx, g.foldY - hiY, STYLE.FOLD_HI, null, 2);
    markLine(g.right, g.bottom - hiY, g.cx, g.foldY - hiY, STYLE.FOLD_HI, null, 2);
    markLine(g.left, g.bottom, g.cx, g.foldY, STYLE.FOLD_CREASE, null, 2);
    markLine(g.right, g.bottom, g.cx, g.foldY, STYLE.FOLD_CREASE, null, 2);
  }

  function applyStructure(g) {
    const cell = view.cell;
    for (let index = 0; index < structureMask.length; index += 1) {
      const code = structureMask[index];
      if (!code) continue;
      const col = index % view.cols;
      const row = (index - col) / view.cols;
      const x = (col + 0.5) * cell;
      const y = (row + 0.5) * cell;
      const heartHere = g.heartVisible && insideHeartAt(x, y, g);
      let level = 0;
      let layer = LAYER.FACE;
      let draw = true;

      if (code === STYLE.RIM) {
        if (heartHere) draw = false;
        else level = 15;
      } else if (code === STYLE.FLAP_EDGE) {
        level = 15;
        layer = LAYER.FLAP;
      } else if (code === STYLE.FLAP_SHADOW) {
        level = 0;
      } else if (code === STYLE.FOLD_CREASE) {
        level = 0;
      } else if (code === STYLE.FOLD_HI) {
        level = 14;
      } else if (code === STYLE.LIP) {
        level = 15;
      } else if (code === STYLE.OPEN_FLAP) {
        if (heartHere) draw = false;
        else {
          level = 13;
          layer = LAYER.BACK;
        }
      }

      if (!draw) continue;
      subjectMask[index] = 1;
      subjectLayer[index] = layer;
      subjectLevel[index] = level;
      if (level > 0) subjectGlyph[index] = hash2(col, row, 9) < 0.5 ? 0 : 1;
    }
  }

  function buildSubject(g) {
    subjectMask.fill(0);
    subjectLayer.fill(0);
    subjectLevel.fill(0);
    subjectGlyph.fill(0);

    const cell = view.cell;
    const minX = Math.min(g.left, g.heartCx - g.heartHalfW) - cell * 2;
    const maxX = Math.max(g.right, g.heartCx + g.heartHalfW) + cell * 2;
    let minY = Math.min(g.top, g.heartTop) - cell * 2;
    const maxY = Math.max(g.bottom, g.heartBottom) + cell * 2;
    if (g.openSide) minY = Math.min(minY, g.flapTipY - cell * 2);

    const startCol = clamp(Math.floor(minX / cell), 0, view.cols - 1);
    const endCol = clamp(Math.ceil(maxX / cell), 0, view.cols - 1);
    const startRow = clamp(Math.floor(minY / cell), 0, view.rows - 1);
    const endRow = clamp(Math.ceil(maxY / cell), 0, view.rows - 1);
    const counts = [0, 0, 0, 0, 0, 0];
    const SS = 2;

    for (let row = startRow; row <= endRow; row += 1) {
      for (let col = startCol; col <= endCol; col += 1) {
        counts[0] = 0;
        counts[1] = 0;
        counts[2] = 0;
        counts[3] = 0;
        counts[4] = 0;
        counts[5] = 0;
        let hits = 0;

        for (let sy = 0; sy < SS; sy += 1) {
          const py = row * cell + ((sy + 0.5) / SS) * cell;
          for (let sx = 0; sx < SS; sx += 1) {
            const px = col * cell + ((sx + 0.5) / SS) * cell;
            const layer = layerAt(px, py, g);
            if (layer) {
              counts[layer] += 1;
              hits += 1;
            }
          }
        }

        if (!hits) continue;
        let bestLayer = 0;
        let bestCount = 0;
        for (let layer = 1; layer <= 5; layer += 1) {
          if (counts[layer] > bestCount ||
              (counts[layer] === bestCount && layer > bestLayer)) {
            bestLayer = layer;
            bestCount = counts[layer];
          }
        }

        const index = row * view.cols + col;
        subjectMask[index] = 1;
        subjectLayer[index] = bestLayer;
        const coverage = hits / (SS * SS);
        const isHeart = bestLayer === LAYER.HEART;
        if (coverage < 0.25) continue;

        const x = (col + 0.5) * cell;
        const y = (row + 0.5) * cell;
        let level;
        if (isHeart) {
          const hx = (x - g.heartCx) / g.heartScale;
          const hy = (g.heartCy - y) / g.heartScale + HEART_CENTER_V;
          const hnx = hx / 1.139;
          const hny = hy / 1.1175;
          const hnz = Math.sqrt(Math.max(0, 1 - hnx * hnx - hny * hny));
          if (coverage < 0.97 || hnz < 0.26) {
            level = 14;
          } else {
            level = layerLevel(bestLayer, x, y, g);
          }
        } else {
          level = layerLevel(bestLayer, x, y, g);
          level = Math.round(level - (1 - coverage) * 2.2);
        }
        if (level <= 0) continue;

        const density = isHeart
          ? 1
          : bestLayer === LAYER.FLAP
            ? 0.82
            : bestLayer === LAYER.BACK
              ? 0.55
              : bestLayer === LAYER.INNER
                ? 0.3
                : 0.3;
        if (hash2(col, row, 4) > density) continue;

        subjectLevel[index] = clamp(level, 1, 15);
        subjectGlyph[index] = hash2(col, row, 3) < 0.5 ? 0 : 1;
      }
    }

    markStructure(g);
    applyStructure(g);
  }

  function renderCellsToCache(cells, atlas) {
    if (!cells.length) return null;
    let minCol = Infinity;
    let maxCol = -Infinity;
    let minRow = Infinity;
    let maxRow = -Infinity;
    for (let i = 0; i < cells.length; i += 1) {
      const c = cells[i];
      if (c.col < minCol) minCol = c.col;
      if (c.col > maxCol) maxCol = c.col;
      if (c.row < minRow) minRow = c.row;
      if (c.row > maxRow) maxRow = c.row;
    }
    minCol = clamp(minCol - 1, 0, view.cols - 1);
    maxCol = clamp(maxCol + 1, 0, view.cols - 1);
    minRow = clamp(minRow - 1, 0, view.rows - 1);
    maxRow = clamp(maxRow + 1, 0, view.rows - 1);

    const cell = view.cell;
    const width = (maxCol - minCol + 1) * cell;
    const height = (maxRow - minRow + 1) * cell;
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(width * view.dpr));
    canvas.height = Math.max(1, Math.round(height * view.dpr));
    const c = canvas.getContext("2d");
    c.setTransform(view.dpr, 0, 0, view.dpr, 0, 0);
    c.imageSmoothingEnabled = false;

    for (let i = 0; i < cells.length; i += 1) {
      const item = cells[i];
      drawSpriteOn(
        c,
        atlas,
        item.level,
        item.glyph,
        (item.col - minCol) * cell,
        (item.row - minRow) * cell,
        cell
      );
    }

    return {
      canvas,
      x: minCol * cell,
      y: minRow * cell,
      w: width,
      h: height,
    };
  }

  function collectEnvelopeCells(g, open) {
    const cell = view.cell;
    const front = [];
    const back = [];
    for (let index = 0; index < subjectMask.length; index += 1) {
      if (!subjectMask[index]) continue;
      const level = subjectLevel[index];
      if (!level) continue;
      const col = index % view.cols;
      const row = (index - col) / view.cols;
      const y = (row + 0.5) * cell;
      const isBack = open && (
        subjectLayer[index] === LAYER.BACK ||
        subjectLayer[index] === LAYER.INNER ||
        (structureMask[index] === STYLE.RIM && y < g.frontTop)
      );
      const item = { col, row, level, glyph: subjectGlyph[index] };
      if (isBack) back.push(item);
      else front.push(item);
    }
    return { front, back, mask: new Uint8Array(subjectMask) };
  }

  function buildHaloCache(g) {
    const cell = view.cell;
    const hw = Math.max(g.heartHalfW * 2, cell * 3);
    const hh = Math.max(g.heartHalfH * 2, cell * 3);
    const startCol = clamp(Math.floor((g.heartCx - hw) / cell), 0, view.cols - 1);
    const endCol = clamp(Math.ceil((g.heartCx + hw) / cell), 0, view.cols - 1);
    const startRow = clamp(Math.floor((g.heartCy - hh) / cell), 0, view.rows - 1);
    const endRow = clamp(Math.ceil((g.heartCy + hh) / cell), 0, view.rows - 1);
    const cells = [];

    for (let row = startRow; row <= endRow; row += 1) {
      const y = (row + 0.5) * cell;
      for (let col = startCol; col <= endCol; col += 1) {
        const x = (col + 0.5) * cell;
        if (insideHeartAt(x, y, g)) continue;
        const dx = (x - g.heartCx) / hw;
        const dy = (y - g.heartCy) / hh;
        const d2 = dx * dx + dy * dy;
        if (d2 >= 1) continue;
        const glow = Math.pow(1 - Math.sqrt(d2), 1.4);
        if (glow <= 0.02) continue;
        if (hash2(col, row, 5) > 0.18 + glow * 0.78) continue;
        const level = clamp(2 + Math.round(glow * 3.5), 1, 6);
        cells.push({
          col,
          row,
          level,
          glyph: hash2(col, row, 6) < 0.5 ? 0 : 1,
        });
      }
    }

    return {
      image: renderCellsToCache(cells, view.envAtlas),
      finalCx: g.heartCx,
      finalCy: g.heartCy,
      finalScale: g.heartScale,
    };
  }

  function buildCaches() {
    if (!view) return;
    buildingCache = true;

    const gClosed = buildGeometry(0, 0, 0, 0);
    buildSubject(gClosed);
    const closed = collectEnvelopeCells(gClosed, false);

    const gOpen = buildGeometry(0, 1, 0, 0);
    buildSubject(gOpen);
    const open = collectEnvelopeCells(gOpen, true);

    envelopeCaches = {
      closed: {
        front: renderCellsToCache(closed.front, view.envAtlas),
        back: null,
        mask: closed.mask,
      },
      open: {
        front: renderCellsToCache(open.front, view.envAtlas),
        back: renderCellsToCache(open.back, view.envAtlas),
        mask: open.mask,
      },
    };

    const gHeart = buildGeometry(0, 1, 1, 0);
    buildSubject(gHeart);
    const heartCells = [];
    for (let index = 0; index < subjectMask.length; index += 1) {
      if (subjectLayer[index] !== LAYER.HEART || !subjectLevel[index]) continue;
      const col = index % view.cols;
      const row = (index - col) / view.cols;
      heartCells.push({
        col,
        row,
        level: subjectLevel[index],
        glyph: subjectGlyph[index],
      });
    }
    heartCache = {
      image: renderCellsToCache(heartCells, view.heartAtlas),
      finalCx: gHeart.heartCx,
      finalCy: gHeart.heartCy,
      finalScale: gHeart.heartScale,
    };
    haloCache = buildHaloCache(gHeart);
    buildingCache = false;
  }

  function spawnParticles(now, g) {
    particles = [];
    if (REDUCED_MOTION || PREVIEW) return;
    const count = 28;
    const cell = view.cell;
    for (let i = 0; i < count; i += 1) {
      const angle = -Math.PI / 2 + (Math.random() - 0.5) * 1.9;
      const speed = 24 + Math.random() * 82;
      particles.push({
        x: g.cx + (Math.random() - 0.5) * g.envW * 0.36,
        y: g.top + g.envH * 0.04 + (Math.random() - 0.5) * g.envH * 0.06,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed,
        born: now,
        life: 950 + Math.random() * 850,
        glyph: Math.random() < 0.5 ? 0 : 1,
        tint: Math.random() < 0.35 ? 1 : 0,
        level: 10 + Math.floor(Math.random() * 6),
        size: cell * (1 + Math.random() * 0.8),
      });
    }
  }

  function drawParticles(now) {
    if (!particles.length) return;
    const alive = [];
    for (let i = 0; i < particles.length; i += 1) {
      const p = particles[i];
      const age = (now - p.born) / p.life;
      if (age >= 1) continue;
      const t = (now - p.born) / 1000;
      const x = p.x + p.vx * t;
      const y = p.y + p.vy * t + 34 * t * t;
      const alpha = Math.max(0, (1 - age) * (1 - age * 0.25));
      if (alpha <= 0.02) continue;
      const level = Math.max(2, Math.round(p.level * (1 - age * 0.55)));
      ctx.globalAlpha = alpha;
      drawSpriteOn(
        ctx,
        p.tint ? view.heartAtlas : view.envAtlas,
        level,
        p.glyph,
        x - p.size / 2,
        y - p.size / 2,
        p.size
      );
      alive.push(p);
    }
    ctx.globalAlpha = 1;
    particles = alive;
  }

  function drawSubject() {
    const { cols, rows, cell } = view;
    for (let row = 0; row < rows; row += 1) {
      const y = row * cell;
      for (let col = 0; col < cols; col += 1) {
        const index = row * cols + col;
        const level = subjectLevel[index];
        if (!level) continue;
        const atlas = subjectLayer[index] === LAYER.HEART
          ? view.heartAtlas
          : view.envAtlas;
        drawSpriteOn(ctx, atlas, level, subjectGlyph[index], col * cell, y, cell);
      }
    }
  }

  function drawBackgroundBase(g, now, mask, skipHeart) {
    const time = PREVIEW ? 2.4 : REDUCED_MOTION ? 0 : now / 1000;
    const period = 9.5;
    const { cell, cols, rows } = view;

    for (let i = 0; i < view.backgroundCells.length; i += 1) {
      const d = view.backgroundCells[i];
      const index = d.row * cols + d.col;
      if (mask[index]) continue;
      const x = (d.col + 0.5) * cell;
      const y = (d.row + 0.5) * cell;
      if (skipHeart && insideHeartAt(x, y, g)) continue;

      const u = d.col / cols;
      const v = d.row / rows;
      const phase = ((((time + d.delay) % period) + period) % period) / period;
      const edge = Math.min(phase, 1 - phase);
      const crest = Math.exp(-Math.pow(edge / 0.09, 2));
      const ripple = 0.5 + 0.5 * Math.sin((u * 2.1 + v * 1.4) * TAU - time * 0.5 + d.phase);
      let level = 1 + Math.round(crest * 1.1 + ripple * 0.25);
      level = clamp(level, 1, 2);
      const flips = Math.floor((time + d.delay) / period);
      const glyph = (d.base ^ (flips & 1)) & 1;
      const atlas = d.tint ? view.heartAtlas : view.envAtlas;
      drawSpriteOn(ctx, atlas, level, glyph, d.col * cell, d.row * cell, cell);
    }
  }

  function drawCached(cache, offsetY) {
    if (!cache) return;
    ctx.drawImage(cache.canvas, cache.x, cache.y + offsetY, cache.w, cache.h);
  }

  function drawHeartCached(g) {
    if (!heartCache || !heartCache.image) return;
    const scale = g.heartScale / heartCache.finalScale;
    const image = heartCache.image;
    const x = g.heartCx + (image.x - heartCache.finalCx) * scale;
    const y = g.heartCy + (image.y - heartCache.finalCy) * scale;

    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, view.width, g.frontTop);
    ctx.clip();
    ctx.drawImage(image.canvas, x, y, image.w * scale, image.h * scale);
    ctx.restore();
  }

  function drawHaloCached(g) {
    if (!haloCache || !haloCache.image || g.heartP <= 0.02) return;
    const scale = g.heartScale / haloCache.finalScale;
    const image = haloCache.image;
    const x = g.heartCx + (image.x - haloCache.finalCx) * scale;
    const y = g.heartCy + (image.y - haloCache.finalCy) * scale;
    const strength = clamp((g.heartP - 0.05) / 0.5, 0, 1);
    const pulse = REDUCED_MOTION || PREVIEW ? 1 : 0.9 + 0.1 * g.beatPulse;

    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, view.width, g.frontTop);
    ctx.clip();
    ctx.globalAlpha = strength * pulse;
    ctx.drawImage(image.canvas, x, y, image.w * scale, image.h * scale);
    ctx.restore();
  }

  function drawHeartWave(g) {
    if (state !== "open" || REDUCED_MOTION || PREVIEW || g.beatBt < 0) return;
    const pulses = [0.14, 0.34];
    const life = 0.9;
    const ringW = Math.max(view.cell * 1.4, 2);
    const cell = view.cell;
    const { cols, rows } = view;

    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, view.width, g.frontTop);
    ctx.clip();

    for (let p = 0; p < pulses.length; p += 1) {
      const age = g.beatBt - pulses[p];
      if (age < 0 || age > life) continue;
      const radius = g.heartHalfW * 0.95 + age * g.heartHalfW * 2;
      const maxR = radius + ringW;
      const startCol = clamp(Math.floor((g.heartCx - maxR) / cell), 0, cols - 1);
      const endCol = clamp(Math.ceil((g.heartCx + maxR) / cell), 0, cols - 1);
      const startRow = clamp(Math.floor((g.heartCy - maxR) / cell), 0, rows - 1);
      const endRow = clamp(Math.ceil((g.heartCy + maxR) / cell), 0, rows - 1);

      for (let row = startRow; row <= endRow; row += 1) {
        const y = (row + 0.5) * cell;
        for (let col = startCol; col <= endCol; col += 1) {
          const x = (col + 0.5) * cell;
          const dist = Math.sqrt(
            (x - g.heartCx) * (x - g.heartCx) + (y - g.heartCy) * (y - g.heartCy)
          );
          const delta = Math.abs(dist - radius);
          if (delta > ringW) continue;
          const intensity = (1 - age / life) * (1 - delta / ringW);
          if (intensity <= 0.03) continue;
          if (hash2(col, row, 7) > 0.22 + intensity * 0.78) continue;
          const level = clamp(6 + Math.round(intensity * 3), 5, 9);
          ctx.globalAlpha = 0.6 + intensity * 0.4;
          drawSpriteOn(
            ctx,
            view.envAtlas,
            level,
            hash2(col, row, 8) < 0.5 ? 0 : 1,
            col * cell,
            row * cell,
            cell
          );
        }
      }
    }

    ctx.restore();
    ctx.globalAlpha = 1;
  }

  function drawScene(now) {
    if (!view || !ctx) return;
    if (!envelopeCaches) buildCaches();
    const progress = getProgress(now);
    const g = buildGeometry(now, progress.flap, progress.heart);
    ctx.clearRect(0, 0, view.width, view.height);

    if (state === "opening" || state === "closing") {
      buildSubject(g);
      drawBackgroundBase(g, now, subjectMask, false);
      drawSubject();
      drawParticles(now);
      return;
    }

    const open = state !== "closed";
    const caches = open ? envelopeCaches.open : envelopeCaches.closed;
    if (!caches || !caches.front) {
      buildSubject(g);
      drawBackgroundBase(g, now, subjectMask, false);
      drawSubject();
      drawParticles(now);
      return;
    }

    drawBackgroundBase(g, now, caches.mask, open);
    if (open && caches.back) drawCached(caches.back, g.bob);
    if (open) drawHaloCached(g);
    if (open) drawHeartWave(g);
    if (open) drawHeartCached(g);
    drawCached(caches.front, g.bob);
    drawParticles(now);
  }

  function drawAmbient(now) {
    if (!ambient || !actx) return;
    if (now - lastAmbientDraw < 100) return;
    lastAmbientDraw = now;

    const time = PREVIEW ? 2.4 : REDUCED_MOTION ? 0 : now / 1000;
    const { width, height, cell, cols, rows, cells, terminalRect } = ambient;
    actx.clearRect(0, 0, width, height);
    const period = 14;

    for (let i = 0; i < cells.length; i += 1) {
      const d = cells[i];
      const x = (d.col + 0.5) * cell;
      const y = (d.row + 0.5) * cell;
      if (x < 0 || x > width || y < 0 || y > height) continue;
      if (terminalRect &&
          x > terminalRect.left && x < terminalRect.right &&
          y > terminalRect.top && y < terminalRect.bottom) {
        continue;
      }

      const phase = ((((time + d.delay * 1.6) % period) + period) % period) / period;
      const edge = Math.min(phase, 1 - phase);
      const crest = Math.exp(-Math.pow(edge / 0.1, 2));
      let level = 1 + Math.round(crest * 0.6);
      level = clamp(level, 1, 2);
      const flips = Math.floor((time + d.delay * 1.6) / period);
      const glyph = (d.base ^ (flips & 1)) & 1;
      const atlas = d.tint ? ambient.heartAtlas : ambient.envAtlas;
      drawSpriteOn(actx, atlas, level, glyph, d.col * cell, d.row * cell, cell);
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
      if (event.key !== "Enter" && event.key !== " " &&
          event.key !== "Spacebar" && event.code !== "Space") {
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
