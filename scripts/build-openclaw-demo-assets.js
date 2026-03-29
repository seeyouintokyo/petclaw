#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const { createCanvas, loadImage } = require('canvas');

const ROOT = path.resolve(__dirname, '..');
const SRC_DIR = path.join(ROOT, '素材包');
const DST_DIR = path.join(ROOT, 'renderer', 'assets');

const STATES = ['sleeping', 'waking', 'typing', 'alarmed', 'celebrate', 'annoyed'];
const FRAME_COLS = 6;
const FRAME_ROWS = 6;
const CELL_SIZE = 512; // 3072x3072 atlas
// Destination semantic rows (sleeping..annoyed) -> source sheet rows.
const DEFAULT_SHEET_ROW_MAP = [0, 5, 1, 3, 4, 2];

const ATLAS_OUT = path.join(DST_DIR, 'openclaw-demo-sprite-atlas.png');
const BORDERS_OUT = path.join(DST_DIR, 'openclaw-demo-borders.png');
const DOCK_OUT = path.join(DST_DIR, 'openclaw-demo-dock-icon.png');
const BG_OUT = path.join(DST_DIR, 'openclaw-demo-bg.png');

function ensureExists(filePath) {
  if (!fs.existsSync(filePath)) {
    throw new Error(`Missing file: ${filePath}`);
  }
}

function inputFramePath(state, frameNo) {
  const name = `${state}_${String(frameNo).padStart(2, '0')}.png`;
  return path.join(SRC_DIR, name);
}

function findSheetInput() {
  const explicit = process.env.OPENCLAW_DEMO_SHEET;
  if (explicit) {
    const explicitPath = path.isAbsolute(explicit) ? explicit : path.join(ROOT, explicit);
    if (fs.existsSync(explicitPath)) return explicitPath;
  }

  const fixedCandidates = [
    path.join(SRC_DIR, 'sprite-sheet.png'),
    path.join(SRC_DIR, 'sprite_sheet.png'),
    path.join(ROOT, 'sprite-sheet.png'),
    path.join(ROOT, 'sprite_sheet.png'),
  ];
  for (const candidate of fixedCandidates) {
    if (fs.existsSync(candidate)) return candidate;
  }

  const rootFiles = fs.readdirSync(ROOT)
    .filter((n) => /_Generated_Image_.*\.png$/i.test(n))
    .map((n) => {
      const fp = path.join(ROOT, n);
      return { fp, mtime: fs.statSync(fp).mtimeMs };
    })
    .sort((a, b) => b.mtime - a.mtime);
  if (rootFiles.length > 0) {
    return rootFiles[0].fp;
  }

  return null;
}

function parseSheetRowMap() {
  const envMap = process.env.OPENCLAW_DEMO_SHEET_ROW_MAP;
  if (!envMap) return DEFAULT_SHEET_ROW_MAP;
  const parsed = envMap
    .split(',')
    .map((v) => Number(v.trim()))
    .filter((n) => Number.isInteger(n) && n >= 0 && n < FRAME_ROWS);
  if (parsed.length === FRAME_ROWS) return parsed;
  return DEFAULT_SHEET_ROW_MAP;
}

function resolveSourceInput(defaultName, aliases = []) {
  const candidates = [...aliases, defaultName];
  for (const name of candidates) {
    const rootPath = path.join(ROOT, name);
    if (fs.existsSync(rootPath)) return rootPath;
    const srcPath = path.join(SRC_DIR, name);
    if (fs.existsSync(srcPath)) return srcPath;
  }
  return path.join(SRC_DIR, defaultName);
}

function drawCover(ctx, image, dx, dy, dw, dh) {
  const srcAspect = image.width / image.height;
  const dstAspect = dw / dh;

  let sx = 0;
  let sy = 0;
  let sw = image.width;
  let sh = image.height;

  if (srcAspect > dstAspect) {
    sw = image.height * dstAspect;
    sx = (image.width - sw) / 2;
  } else if (srcAspect < dstAspect) {
    sh = image.width / dstAspect;
    sy = (image.height - sh) / 2;
  }

  ctx.drawImage(image, sx, sy, sw, sh, dx, dy, dw, dh);
}

function drawContain(ctx, image, dx, dy, dw, dh, { padding = 0.0, noUpscale = false } = {}) {
  const innerW = dw * (1 - padding * 2);
  const innerH = dh * (1 - padding * 2);
  const scaleX = innerW / image.width;
  const scaleY = innerH / image.height;
  let scale = Math.min(scaleX, scaleY);
  if (noUpscale) scale = Math.min(1, scale);

  const outW = image.width * scale;
  const outH = image.height * scale;
  const outX = dx + (dw - outW) / 2;
  const outY = dy + (dh - outH) / 2;
  ctx.drawImage(image, outX, outY, outW, outH);
}

function stripCheckerboardFromEdges(cellCanvas, opts = {}) {
  const { minLuma = 24, maxLuma = 185, maxChroma = 24 } = opts;
  const ctx = cellCanvas.getContext('2d');
  const w = cellCanvas.width;
  const h = cellCanvas.height;
  const imageData = ctx.getImageData(0, 0, w, h);
  const data = imageData.data;
  const visited = new Uint8Array(w * h);
  const queue = [];

  const idx = (x, y) => y * w + x;
  const p = (x, y) => idx(x, y) * 4;

  function isLikelyBg(x, y) {
    const i = p(x, y);
    const r = data[i + 0];
    const g = data[i + 1];
    const b = data[i + 2];
    const a = data[i + 3];
    if (a === 0) return true;

    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const chroma = max - min;
    const luma = (r + g + b) / 3;

    // Neutral background range.
    return chroma <= maxChroma && luma >= minLuma && luma <= maxLuma;
  }

  function tryPush(x, y) {
    if (x < 0 || x >= w || y < 0 || y >= h) return;
    const id = idx(x, y);
    if (visited[id]) return;
    if (!isLikelyBg(x, y)) return;
    visited[id] = 1;
    queue.push([x, y]);
  }

  for (let x = 0; x < w; x++) {
    tryPush(x, 0);
    tryPush(x, h - 1);
  }
  for (let y = 0; y < h; y++) {
    tryPush(0, y);
    tryPush(w - 1, y);
  }

  while (queue.length > 0) {
    const [x, y] = queue.pop();
    tryPush(x + 1, y);
    tryPush(x - 1, y);
    tryPush(x, y + 1);
    tryPush(x, y - 1);
  }

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (visited[idx(x, y)] === 1) {
        const i = p(x, y);
        data[i + 3] = 0;
      }
    }
  }

  ctx.putImageData(imageData, 0, 0);
}

function alphaBounds(canvas) {
  const ctx = canvas.getContext('2d');
  const w = canvas.width;
  const h = canvas.height;
  const data = ctx.getImageData(0, 0, w, h).data;
  let minX = w;
  let minY = h;
  let maxX = -1;
  let maxY = -1;

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const a = data[(y * w + x) * 4 + 3];
      if (a > 0) {
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (maxX < minX || maxY < minY) return null;
  return { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 };
}

function hasTransparentCorners(canvas) {
  const ctx = canvas.getContext('2d');
  const w = canvas.width;
  const h = canvas.height;
  const data = ctx.getImageData(0, 0, w, h).data;
  const corners = [
    [0, 0],
    [w - 1, 0],
    [0, h - 1],
    [w - 1, h - 1],
  ];
  return corners.every(([x, y]) => data[(y * w + x) * 4 + 3] === 0);
}

function cropCanvas(srcCanvas, sx, sy, sw, sh) {
  const out = createCanvas(sw, sh);
  const ctx = out.getContext('2d');
  ctx.imageSmoothingEnabled = false;
  ctx.clearRect(0, 0, sw, sh);
  ctx.drawImage(srcCanvas, sx, sy, sw, sh, 0, 0, sw, sh);
  return out;
}

function stripNearBlackFromEdgesAndCenter(canvas) {
  const ctx = canvas.getContext('2d');
  const w = canvas.width;
  const h = canvas.height;
  const imageData = ctx.getImageData(0, 0, w, h);
  const data = imageData.data;
  const visited = new Uint8Array(w * h);
  const queue = [];
  const idx = (x, y) => y * w + x;

  function isBlackishPixelAt(x, y) {
    const i = idx(x, y) * 4;
    const r = data[i + 0];
    const g = data[i + 1];
    const b = data[i + 2];
    const a = data[i + 3];
    if (a < 8) return true;

    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const chroma = max - min;
    const luma = (r + g + b) / 3;
    return chroma <= 40 && luma <= 40;
  }

  function tryPush(x, y) {
    if (x < 0 || x >= w || y < 0 || y >= h) return;
    const id = idx(x, y);
    if (visited[id]) return;
    if (!isBlackishPixelAt(x, y)) return;
    visited[id] = 1;
    queue.push([x, y]);
  }

  for (let x = 0; x < w; x++) {
    tryPush(x, 0);
    tryPush(x, h - 1);
  }
  for (let y = 0; y < h; y++) {
    tryPush(0, y);
    tryPush(w - 1, y);
  }

  // Also clear an enclosed black center region if present.
  const cx = Math.floor(w / 2);
  const cy = Math.floor(h / 2);
  tryPush(cx, cy);

  while (queue.length > 0) {
    const [x, y] = queue.pop();
    tryPush(x + 1, y);
    tryPush(x - 1, y);
    tryPush(x, y + 1);
    tryPush(x, y - 1);
  }

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (visited[idx(x, y)] === 1) {
        const i = idx(x, y) * 4;
        data[i + 3] = 0;
      }
    }
  }

  ctx.putImageData(imageData, 0, 0);
}

async function writePng(canvas, filePath) {
  const buf = canvas.toBuffer('image/png');
  await fs.promises.writeFile(filePath, buf);
}

async function buildAtlas() {
  const atlas = createCanvas(CELL_SIZE * FRAME_COLS, CELL_SIZE * FRAME_ROWS);
  const ctx = atlas.getContext('2d');
  ctx.clearRect(0, 0, atlas.width, atlas.height);

  const sheetPath = findSheetInput();
  const placeholders = [];

  if (sheetPath) {
    const sheet = await loadImage(sheetPath);
    const srcCellW = sheet.width / FRAME_COLS;
    const srcCellH = sheet.height / FRAME_ROWS;
    const rowMap = parseSheetRowMap();

    for (let row = 0; row < FRAME_ROWS; row++) {
      const sourceRow = rowMap[row] ?? row;
      for (let col = 0; col < FRAME_COLS; col++) {
        const cell = createCanvas(Math.round(srcCellW), Math.round(srcCellH));
        const cctx = cell.getContext('2d');

        cctx.drawImage(
          sheet,
          col * srcCellW,
          sourceRow * srcCellH,
          srcCellW,
          srcCellH,
          0,
          0,
          cell.width,
          cell.height
        );
        stripCheckerboardFromEdges(cell);
        drawContain(
          ctx,
          cell,
          col * CELL_SIZE,
          row * CELL_SIZE,
          CELL_SIZE,
          CELL_SIZE,
          { padding: 0.0, noUpscale: false }
        );
      }
    }
    placeholders.push(`atlas from sheet: ${path.relative(ROOT, sheetPath)}`);
    placeholders.push(`sheet row map (dst->src): ${rowMap.join(',')}`);
  } else {
    for (let row = 0; row < STATES.length; row++) {
      const state = STATES[row];
      for (let col = 1; col <= FRAME_COLS; col++) {
        let fp = inputFramePath(state, col);
        if (!fs.existsSync(fp)) {
          if (state === 'typing' && col === 1 && fs.existsSync(inputFramePath('typing', 2))) {
            fp = inputFramePath('typing', 2);
            placeholders.push('typing_01 -> typing_02');
          } else {
            throw new Error(`Missing frame for atlas: ${state}_${String(col).padStart(2, '0')}.png`);
          }
        }
        const img = await loadImage(fp);
        drawCover(ctx, img, (col - 1) * CELL_SIZE, row * CELL_SIZE, CELL_SIZE, CELL_SIZE);
      }
    }
  }

  await writePng(atlas, ATLAS_OUT);
  return placeholders;
}

async function buildSingleSquare(inputPath, outputPath, size) {
  ensureExists(inputPath);
  const img = await loadImage(inputPath);
  const canvas = createCanvas(size, size);
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingEnabled = false;
  ctx.clearRect(0, 0, size, size);
  if (outputPath === BG_OUT) {
    // Transparent PNG props can be placed directly; flat previews still go
    // through background stripping so white mockup cards don't leak into scene.
    const source = createCanvas(img.width, img.height);
    const sctx = source.getContext('2d');
    sctx.imageSmoothingEnabled = false;
    sctx.clearRect(0, 0, img.width, img.height);
    sctx.drawImage(img, 0, 0);

    const sourceBounds = alphaBounds(source);
    if (hasTransparentCorners(source) && sourceBounds) {
      const midX = Math.floor(source.width / 2);
      const leftCanvas = cropCanvas(source, 0, 0, midX, source.height);
      const rightCanvas = cropCanvas(source, midX, 0, source.width - midX, source.height);
      const leftBounds = alphaBounds(leftCanvas);
      const rightBounds = alphaBounds(rightCanvas);

      if (leftBounds && rightBounds) {
        const lampTargetH = size * 0.46;
        const lampScale = lampTargetH / leftBounds.h;
        const lampW = leftBounds.w * lampScale;
        const lampH = leftBounds.h * lampScale;
        const lampX = size * 0.02;
        const lampY = size * 0.68 - lampH / 2;

        const kbTargetW = size * 0.38;
        const kbScale = kbTargetW / rightBounds.w;
        const kbW = rightBounds.w * kbScale;
        const kbH = rightBounds.h * kbScale;
        const kbX = size * 0.58;
        const kbY = size * 0.78 - kbH / 2;

        ctx.drawImage(
          leftCanvas,
          leftBounds.x, leftBounds.y, leftBounds.w, leftBounds.h,
          lampX, lampY, lampW, lampH
        );
        ctx.drawImage(
          rightCanvas,
          rightBounds.x, rightBounds.y, rightBounds.w, rightBounds.h,
          kbX, kbY, kbW, kbH
        );
      } else {
        const targetW = size * 0.92;
        const scale = targetW / sourceBounds.w;
        const outW = sourceBounds.w * scale;
        const outH = sourceBounds.h * scale;
        const outX = (size - outW) / 2;
        const outY = size * 0.64 - outH / 2;
        ctx.drawImage(source, sourceBounds.x, sourceBounds.y, sourceBounds.w, sourceBounds.h, outX, outY, outW, outH);
      }
      await writePng(canvas, outputPath);
      return;
    }

    // Remove bright neutral backdrop then scale props (lamp+keyboard) up.
    const tmp = createCanvas(size, size);
    const tctx = tmp.getContext('2d');
    tctx.imageSmoothingEnabled = false;
    tctx.clearRect(0, 0, size, size);
    drawContain(tctx, img, 0, 0, size, size, { padding: 0.0 });
    stripCheckerboardFromEdges(tmp, { minLuma: 0, maxLuma: 255, maxChroma: 70 });

    const b = alphaBounds(tmp);
    if (b) {
      const targetW = size * 0.92;
      const scale = targetW / b.w;
      const outW = b.w * scale;
      const outH = b.h * scale;
      const outX = (size - outW) / 2;
      const outY = size * 0.64 - outH / 2;
      ctx.drawImage(tmp, b.x, b.y, b.w, b.h, outX, outY, outW, outH);
    }
  } else if (outputPath === BORDERS_OUT) {
    // Border assets can be authored in wide aspect. Stretch to square so the
    // full frame stays visible instead of being center-cropped.
    ctx.drawImage(img, 0, 0, size, size);
  } else {
    drawCover(ctx, img, 0, 0, size, size);
    stripCheckerboardFromEdges(canvas);
  }
  await writePng(canvas, outputPath);
}

async function main() {
  ensureExists(SRC_DIR);
  ensureExists(DST_DIR);

  const placeholders = await buildAtlas();
  const bordersInput = resolveSourceInput('borders.png.png', ['borders.png', '新边框.png']);
  const dockInput = resolveSourceInput('dock-icon.png.png');
  const bgInput = resolveSourceInput('bg.png.png', ['最新台灯.png', '台灯去高光.png', '新背景.png']);
  await buildSingleSquare(bordersInput, BORDERS_OUT, 1024);
  await buildSingleSquare(dockInput, DOCK_OUT, 512);
  await buildSingleSquare(bgInput, BG_OUT, 1024);
  placeholders.push(`borders source: ${path.relative(ROOT, bordersInput)}`);
  placeholders.push(`bg source: ${path.relative(ROOT, bgInput)}`);

  console.log('[build-openclaw-demo-assets] wrote:');
  console.log(`- ${ATLAS_OUT}`);
  console.log(`- ${BORDERS_OUT}`);
  console.log(`- ${DOCK_OUT}`);
  console.log(`- ${BG_OUT}`);
  if (placeholders.length > 0) {
    console.log('[build-openclaw-demo-assets] placeholders:');
    for (const item of placeholders) console.log(`- ${item}`);
  }
}

main().catch((err) => {
  console.error('[build-openclaw-demo-assets] failed:', err.message);
  process.exit(1);
});
