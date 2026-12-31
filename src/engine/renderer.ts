import { geoEquirectangular, geoGraticule10, geoOrthographic, geoPath, type GeoProjection } from 'd3-geo';
import {
  isWideGlyph,
  lookupCountryIndexAtLonLat,
  splitGraphemes,
  type WorldDataset,
} from './worldData';
import type { ActiveWordPopup, RenderSettings, ThemePalette } from '../types';

export interface CameraState {
  yaw: number; // longitude at center (deg)
  pitch: number; // latitude at center (deg)
  zoom: number; // 0.65 to 2.8
}

export interface RenderOptions {
  transparentBg?: boolean;
  activePopups?: ActiveWordPopup[];
  caption?: {
    title: string;
    subtitle?: string;
  };
}

export interface GridSample {
  lon: number;
  lat: number;
  countryIndex: number;
  row: number;
  col: number;
  runOffset: number;
  x0: number;
  y0: number;
  z0: number;
}

export interface GlobeGrid {
  samples: GridSample[];
  rows: number;
  latStep: number;
  key: string;
}

const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;

// Precomputed deterministic starfield coordinates
interface Star {
  x: number;
  y: number;
  r: number;
  a: number;
}

const STARS: Star[] = (() => {
  const list: Star[] = [];
  let s = 133791;
  const rand = () => {
    s = (s * 16807) % 2147483647;
    return (s - 1) / 2147483646;
  };
  for (let i = 0; i < 190; i++) {
    list.push({
      x: rand(),
      y: rand(),
      r: rand() < 0.85 ? 0.85 : rand() < 0.96 ? 1.35 : 1.9,
      a: 0.14 + rand() * 0.48,
    });
  }
  return list;
})();

let cachedGlobeGrid: GlobeGrid | null = null;
let cachedFlatGrid: GlobeGrid | null = null;

// Fast text width cache at reference 10px font
const textWidthCache = new Map<string, number>();

function measureTextAt10(ctx: CanvasRenderingContext2D, text: string, fontFamily: string): number {
  const cached = textWidthCache.get(text);
  if (cached !== undefined) return cached;
  const prevFont = ctx.font;
  ctx.font = `600 10px ${fontFamily}`;
  const w = Math.max(4, ctx.measureText(text).width);
  ctx.font = prevFont;
  if (textWidthCache.size > 1200) {
    textWidthCache.clear();
  }
  textWidthCache.set(text, w);
  return w;
}

// Single-pass d3-geo context that records Path2D AND exact screen bounding box simultaneously
// Cuts d3-geo vertex projection cost by ~67% per frame (1 pass instead of bounds + fill/clip + border)
class PathBoundsRecorder {
  path = new Path2D();
  minX = Infinity;
  minY = Infinity;
  maxX = -Infinity;
  maxY = -Infinity;

  reset() {
    this.path = new Path2D();
    this.minX = Infinity;
    this.minY = Infinity;
    this.maxX = -Infinity;
    this.maxY = -Infinity;
  }

  beginPath() {
    // Handled by reset() before each feature
  }

  moveTo(x: number, y: number) {
    this.path.moveTo(x, y);
    if (x < this.minX) this.minX = x;
    if (x > this.maxX) this.maxX = x;
    if (y < this.minY) this.minY = y;
    if (y > this.maxY) this.maxY = y;
  }

  lineTo(x: number, y: number) {
    this.path.lineTo(x, y);
    if (x < this.minX) this.minX = x;
    if (x > this.maxX) this.maxX = x;
    if (y < this.minY) this.minY = y;
    if (y > this.maxY) this.maxY = y;
  }

  arc(x: number, y: number, r: number, startAngle: number, endAngle: number) {
    this.path.arc(x, y, r, startAngle, endAngle);
    if (x - r < this.minX) this.minX = x - r;
    if (x + r > this.maxX) this.maxX = x + r;
    if (y - r < this.minY) this.minY = y - r;
    if (y + r > this.maxY) this.maxY = y + r;
  }

  closePath() {
    this.path.closePath();
  }
}

const pathRecorder = new PathBoundsRecorder();

// Cached repeating CanvasPattern for subtle special-character filler rows (1 GPU blit vs 1000+ fillText calls)
const fillerPatternCache = new Map<string, CanvasPattern | null>();

function getFillerPattern(
  ctx: CanvasRenderingContext2D,
  glyph: string,
  color: string,
  fontSizePx: number,
  dotStep: number,
  lineH: number,
): CanvasPattern | null {
  const fs = Math.max(4, Math.round(fontSizePx * 2) / 2);
  const stepX = Math.max(12, Math.round(dotStep / 2) * 2);
  const rowH = Math.max(12, Math.round(lineH / 2) * 2);
  const key = `${glyph}|${color}|${fs}|${stepX}|${rowH}`;
  const cached = fillerPatternCache.get(key);
  if (cached !== undefined) return cached;

  const tile = document.createElement('canvas');
  tile.width = stepX;
  tile.height = rowH * 2;
  const tctx = tile.getContext('2d');
  if (!tctx) return null;

  tctx.font = `400 ${fs}px ${FONT_STACK}`;
  tctx.fillStyle = color;
  tctx.textAlign = 'center';
  tctx.textBaseline = 'middle';
  tctx.fillText(glyph, stepX * 0.25, rowH * 0.5);
  tctx.fillText(glyph, stepX * 0.75, rowH * 1.5);

  const pat = ctx.createPattern(tile, 'repeat');
  if (fillerPatternCache.size > 160) {
    fillerPatternCache.clear();
  }
  fillerPatternCache.set(key, pat);
  return pat;
}

// Offscreen cache for static flat maps so hover/popups run at effortless 60fps
let flatCacheCanvas: HTMLCanvasElement | null = null;
let flatCacheKey = '';

// Compute balanced multi-line splits (1, 2, or 3 lines) for multi-word phrases
const lineSplitCache = new Map<string, string[][]>();

function getCandidateLineSplits(text: string): string[][] {
  const cached = lineSplitCache.get(text);
  if (cached) return cached;

  const trimmed = text.trim();
  const splits: string[][] = [[trimmed]];
  const words = trimmed.split(/\s+/).filter(Boolean);

  if (words.length >= 2) {
    // Best balanced 2-line split
    let bestIdx = 1;
    let bestDiff = Infinity;
    for (let i = 1; i < words.length; i++) {
      const a = words.slice(0, i).join(' ').length;
      const b = words.slice(i).join(' ').length;
      const diff = Math.abs(a - b);
      if (diff < bestDiff) {
        bestDiff = diff;
        bestIdx = i;
      }
    }
    splits.push([words.slice(0, bestIdx).join(' '), words.slice(bestIdx).join(' ')]);
  }

  if (words.length >= 3) {
    const k1 = Math.round(words.length / 3);
    const k2 = Math.round((words.length * 2) / 3);
    if (k1 >= 1 && k2 > k1 && k2 < words.length) {
      splits.push([
        words.slice(0, k1).join(' '),
        words.slice(k1, k2).join(' '),
        words.slice(k2).join(' '),
      ]);
    }
  }

  if (lineSplitCache.size > 600) {
    lineSplitCache.clear();
  }
  lineSplitCache.set(text, splits);
  return splits;
}

// Estimate character width cleanly for SVG export (no DOM canvas needed)
function estimatePhraseWidthAt10(text: string): number {
  let w = 0;
  const glyphs = splitGraphemes(text);
  for (const g of glyphs) {
    if (g === ' ') w += 3.6;
    else if (isWideGlyph(g)) w += 9.8;
    else w += 5.9;
  }
  return Math.max(4, w);
}

// Detect Right-to-Left scripts (Arabic, Hebrew, Persian, Urdu)
function isRtlText(text: string): boolean {
  return /[\u0590-\u08FF]/.test(text);
}

export function buildGlobeGrid(dataset: WorldDataset, density: number): GlobeGrid {
  const quantized = Math.round(density * 20) / 20;
  const key = `globe:${quantized}`;
  if (cachedGlobeGrid && cachedGlobeGrid.key === key) {
    return cachedGlobeGrid;
  }

  // Denser grid so ASCII characters read cleanly left-to-right across countries
  const latStep = 1.65 / quantized;
  const samples: GridSample[] = [];
  let row = 0;

  for (let lat = 84; lat >= -84; lat -= latStep) {
    const latRad = lat * DEG2RAD;
    const cosLat = Math.cos(latRad);
    const sinLat = Math.sin(latRad);

    // Slightly tighter longitudinal spacing than latitude so monospace letters align cleanly
    const lonStep = (latStep * 0.88) / Math.max(cosLat, 0.24);
    const numCols = Math.max(12, Math.round(360 / lonStep));
    const exactLonStep = 360 / numCols;

    let prevCountry = 0;
    let runOffset = 0;

    for (let col = 0; col < numCols; col++) {
      const lon = -180 + (col + 0.5) * exactLonStep;
      const countryIndex = lookupCountryIndexAtLonLat(dataset, lon, lat);
      const lonRad = lon * DEG2RAD;

      if (countryIndex > 0) {
        if (countryIndex === prevCountry) {
          runOffset++;
        } else {
          // Start cleanly at character 0 at every country border so words read left-to-right
          runOffset = 0;
        }
      } else {
        runOffset = 0;
      }
      prevCountry = countryIndex;

      samples.push({
        lon,
        lat,
        countryIndex,
        row,
        col,
        runOffset,
        x0: cosLat * Math.sin(lonRad),
        y0: sinLat,
        z0: cosLat * Math.cos(lonRad),
      });
    }
    row++;
  }

  cachedGlobeGrid = { samples, rows: row, latStep, key };
  return cachedGlobeGrid;
}

export function buildFlatGrid(dataset: WorldDataset, density: number): GlobeGrid {
  const quantized = Math.round(density * 20) / 20;
  const key = `flat:${quantized}`;
  if (cachedFlatGrid && cachedFlatGrid.key === key) {
    return cachedFlatGrid;
  }

  const numCols = Math.round(210 * quantized);
  const numRows = Math.round(numCols * 0.42);
  const samples: GridSample[] = [];

  for (let row = 0; row < numRows; row++) {
    const lat = 84 - ((row + 0.5) / numRows) * 164;
    let prevCountry = 0;
    let runOffset = 0;

    for (let col = 0; col < numCols; col++) {
      const lon = -180 + ((col + 0.5) / numCols) * 360;
      const countryIndex = lookupCountryIndexAtLonLat(dataset, lon, lat);

      if (countryIndex > 0) {
        if (countryIndex === prevCountry) {
          runOffset++;
        } else {
          runOffset = 0;
        }
      } else {
        runOffset = 0;
      }
      prevCountry = countryIndex;

      samples.push({
        lon,
        lat,
        countryIndex,
        row,
        col,
        runOffset,
        x0: 0,
        y0: 0,
        z0: 1,
      });
    }
  }

  cachedFlatGrid = { samples, rows: numRows, latStep: 164 / numRows, key };
  return cachedFlatGrid;
}

export function getGlobeGeometry(width: number, height: number, zoom: number) {
  const cx = width / 2;
  const cy = height / 2;
  const baseRadius = Math.min(width, height) * 0.41;
  const radius = baseRadius * zoom;
  return { cx, cy, radius };
}

export function getFlatGeometry(width: number, height: number, zoom: number) {
  const padX = Math.min(width * 0.045, 48);
  const padY = Math.min(height * 0.07, 52);
  const availW = Math.max(120, width - padX * 2);
  const availH = Math.max(80, height - padY * 2);
  const baseW = Math.min(availW, availH * 2.04);
  const mapW = baseW * zoom;
  const mapH = mapW / 2.02;
  const x = (width - mapW) / 2;
  const y = (height - mapH) / 2;
  return { x, y, mapW, mapH };
}

export function hitTestCountry(
  dataset: WorldDataset,
  settings: RenderSettings,
  camera: CameraState,
  width: number,
  height: number,
  px: number,
  py: number,
): number {
  if (settings.projection === 'flat') {
    const { x, y, mapW, mapH } = getFlatGeometry(width, height, camera.zoom);
    if (px < x || px > x + mapW || py < y || py > y + mapH) return 0;
    const lon = -180 + ((px - x) / mapW) * 360;
    const lat = 84 - ((py - y) / mapH) * 164;
    return lookupCountryIndexAtLonLat(dataset, lon, lat);
  }

  const { cx, cy, radius } = getGlobeGeometry(width, height, camera.zoom);
  const nx = (px - cx) / radius;
  const ny = -(py - cy) / radius;
  const r2 = nx * nx + ny * ny;
  if (r2 > 1) return 0;
  const nz = Math.sqrt(1 - r2);

  // Inverse tilt (roll around Z)
  const tiltRad = -settings.tilt * DEG2RAD;
  const ct = Math.cos(tiltRad);
  const st = Math.sin(tiltRad);
  const xr = nx * ct - ny * st;
  const yr = nx * st + ny * ct;
  const zr = nz;

  // Inverse pitch (rotation around X)
  const pitchRad = camera.pitch * DEG2RAD;
  const cp = Math.cos(pitchRad);
  const sp = Math.sin(pitchRad);
  const y1 = yr * cp + zr * sp;
  const z1 = -yr * sp + zr * cp;
  const x1 = xr;

  // Inverse yaw (rotation around Y)
  const lat = Math.asin(Math.max(-1, Math.min(1, y1))) * RAD2DEG;
  const lon = ((Math.atan2(x1, z1) * RAD2DEG + camera.yaw + 540) % 360) - 180;

  return lookupCountryIndexAtLonLat(dataset, lon, lat);
}

const FONT_STACK =
  '"JetBrains Mono", "Noto Sans Thai", "Noto Sans JP", "Noto Sans KR", "Noto Sans SC", "Noto Sans Arabic", "Noto Sans Devanagari", "Noto Sans Hebrew", "Noto Sans Bengali", "Noto Sans Khmer", "Noto Sans Myanmar", "Noto Sans Ethiopic", "Noto Sans Sinhala", ui-monospace, monospace';

const READABLE_FONT_STACK =
  '"Plus Jakarta Sans", "Noto Sans Thai", "Noto Sans JP", "Noto Sans KR", "Noto Sans SC", "Noto Sans Arabic", "Noto Sans Devanagari", "Noto Sans Hebrew", "Noto Sans Bengali", "Noto Sans Khmer", "Noto Sans Myanmar", "Noto Sans Ethiopic", "Noto Sans Sinhala", sans-serif';

const graticuleGeo = geoGraticule10();

function getBestFittedLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  fontFamily: string,
  boxW: number,
  boxH: number,
  maxFontSize: number,
  minFontSize: number,
): { lines: string[]; fontSize: number; maxLineW: number } {
  const splits = getCandidateLineSplits(text);
  const padW = boxW * 0.84;
  const padH = boxH * 0.78;

  let bestLines = splits[0];
  let bestSize = 0;
  let bestLineW = 1;

  for (const lines of splits) {
    let widestAt10 = 1;
    for (const line of lines) {
      const w = measureTextAt10(ctx, line, fontFamily);
      if (w > widestAt10) widestAt10 = w;
    }
    const maxByWidth = (padW / widestAt10) * 10;
    const maxByHeight = padH / (lines.length * 1.24);
    const size = Math.min(maxFontSize, maxByWidth, maxByHeight);

    if (size > bestSize) {
      bestSize = size;
      bestLines = lines;
      bestLineW = (widestAt10 * size) / 10;
    }
  }

  return {
    lines: bestLines,
    fontSize: Math.max(minFontSize, Math.min(maxFontSize, bestSize)),
    maxLineW: bestLineW,
  };
}

export function renderAsciiMap(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  dataset: WorldDataset,
  theme: ThemePalette,
  settings: RenderSettings,
  camera: CameraState,
  getWordForCountryId: (id: string) => string,
  hoveredCountryIndex: number,
  selectedCountryIndex: number,
  options?: RenderOptions,
) {
  ctx.save();

  // 1. Background
  if (options?.transparentBg) {
    ctx.clearRect(0, 0, width, height);
  } else {
    const bgGrad = ctx.createRadialGradient(
      width * 0.5,
      height * 0.48,
      0,
      width * 0.5,
      height * 0.5,
      Math.max(width, height) * 0.72,
    );
    bgGrad.addColorStop(0, theme.backgroundInner);
    bgGrad.addColorStop(1, theme.background);
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, width, height);

    if (settings.showStarfield && !theme.isLight) {
      for (let i = 0; i < STARS.length; i++) {
        const star = STARS[i];
        ctx.fillStyle = `rgba(245, 240, 228, ${star.a * (theme.id === 'phosphorTerminal' ? 0.55 : 1)})`;
        ctx.beginPath();
        ctx.arc(star.x * width, star.y * height, star.r, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  const displayMode = settings.displayMode || 'both';
  const layoutMode =
    displayMode === 'popups'
      ? 'popup'
      : settings.layoutMode === 'popup'
        ? 'fitted'
        : settings.layoutMode || 'fitted';
  const hasFocus = hoveredCountryIndex > 0 || selectedCountryIndex > 0;

  // Build formatted raw words per country (1-based)
  const countryRawWords: string[] = new Array(dataset.countriesByIndex.length + 1);
  const countryGlyphs: string[][] = new Array(dataset.countriesByIndex.length + 1);

  for (let i = 0; i < dataset.countriesByIndex.length; i++) {
    const c = dataset.countriesByIndex[i];
    let raw = getWordForCountryId(c.id).trim();
    if (!raw) raw = c.name;
    if (settings.uppercase && !isRtlText(raw)) raw = raw.toUpperCase();
    countryRawWords[i + 1] = raw;

    if (layoutMode === 'grid') {
      const sep = settings.separator === '' ? ' ' : settings.separator;
      const parts = splitGraphemes(raw + sep);
      countryGlyphs[i + 1] = parts.length > 0 ? parts : ['·'];
    }
  }

  const activePopups = displayMode === 'country' ? [] : options?.activePopups || [];

  if (settings.projection === 'flat') {
    if (displayMode === 'popups') {
      renderFlatPopupMap(
        ctx,
        width,
        height,
        dataset,
        theme,
        settings,
        camera,
        countryRawWords,
        hoveredCountryIndex,
        selectedCountryIndex,
        activePopups,
      );
    } else if (layoutMode === 'grid') {
      renderFlatGridMap(
        ctx,
        width,
        height,
        dataset,
        theme,
        settings,
        camera,
        countryGlyphs,
        hoveredCountryIndex,
        selectedCountryIndex,
        hasFocus,
      );
    } else {
      renderFlatFittedMap(
        ctx,
        width,
        height,
        dataset,
        theme,
        settings,
        camera,
        countryRawWords,
        hoveredCountryIndex,
        selectedCountryIndex,
        hasFocus,
      );
    }
  } else {
    if (displayMode === 'popups') {
      renderGlobePopupMap(
        ctx,
        width,
        height,
        dataset,
        theme,
        settings,
        camera,
        countryRawWords,
        hoveredCountryIndex,
        selectedCountryIndex,
        activePopups,
      );
    } else if (layoutMode === 'grid') {
      renderGlobeGridMap(
        ctx,
        width,
        height,
        dataset,
        theme,
        settings,
        camera,
        countryGlyphs,
        hoveredCountryIndex,
        selectedCountryIndex,
        hasFocus,
      );
    } else {
      renderGlobeFittedMap(
        ctx,
        width,
        height,
        dataset,
        theme,
        settings,
        camera,
        countryRawWords,
        hoveredCountryIndex,
        selectedCountryIndex,
        hasFocus,
      );
    }
  }

  // When mode is "both", float the calm stationary popup cards cleanly over the airy country text
  if (displayMode === 'both' && activePopups.length > 0) {
    if (settings.projection === 'flat') {
      const { x, y, mapW, mapH } = getFlatGeometry(width, height, camera.zoom);
      const d3Proj = geoEquirectangular()
        .translate([x + mapW / 2, y + mapH / 2])
        .scale(mapW / (2 * Math.PI));
      drawStationaryPopups(
        ctx,
        dataset,
        theme,
        settings,
        countryRawWords,
        activePopups,
        x + mapW / 2,
        y + mapH / 2,
        mapW * 0.62,
        true,
        (countryIndex) => {
          const country = dataset.countriesByIndex[countryIndex - 1];
          if (!country) return null;
          const pt = d3Proj(country.centroid);
          return pt ? { x: pt[0], y: pt[1], z: 1 } : null;
        },
      );
    } else {
      const { cx, cy, radius } = getGlobeGeometry(width, height, camera.zoom);
      const yawRad = camera.yaw * DEG2RAD;
      const pitchRad = camera.pitch * DEG2RAD;
      const tiltRad = settings.tilt * DEG2RAD;
      const cyaw = Math.cos(yawRad);
      const syaw = Math.sin(yawRad);
      const cpitch = Math.cos(pitchRad);
      const spitch = Math.sin(pitchRad);
      const ctilt = Math.cos(tiltRad);
      const stilt = Math.sin(tiltRad);
      drawStationaryPopups(
        ctx,
        dataset,
        theme,
        settings,
        countryRawWords,
        activePopups,
        cx,
        cy,
        radius,
        false,
        (countryIndex) => {
          const vec = dataset.centroidVecs[countryIndex - 1];
          if (!vec) return null;
          return projectVecToGlobeScreen(vec, cx, cy, radius, cyaw, syaw, cpitch, spitch, ctilt, stilt);
        },
      );
    }
  }

  // Optional poster caption for exports
  if (options?.caption && (options.caption.title || options.caption.subtitle)) {
    const base = Math.min(width, height);
    const titleSize = Math.max(18, Math.round(base * 0.032));
    const subSize = Math.max(11, Math.round(base * 0.015));
    const bottomPad = Math.max(24, Math.round(height * 0.045));

    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    if (options.caption.subtitle) {
      ctx.font = `500 ${subSize}px "Plus Jakarta Sans", sans-serif`;
      ctx.fillStyle = theme.captionMuted;
      ctx.fillText(options.caption.subtitle, width / 2, height - bottomPad);
    }
    if (options.caption.title) {
      ctx.font = `600 ${titleSize}px "Bricolage Grotesque", sans-serif`;
      ctx.fillStyle = theme.captionColor;
      ctx.fillText(
        options.caption.title,
        width / 2,
        height - bottomPad - (options.caption.subtitle ? subSize * 1.65 : 0),
      );
    }
  }

  ctx.restore();
}

function drawCountryFittedTypography(
  ctx: CanvasRenderingContext2D,
  d3Path: ReturnType<typeof geoPath>,
  feature: WorldDataset['featuresByIndex'][number],
  word: string,
  color: string,
  borderStroke: string,
  fillTintAlpha: number,
  textAlpha: number,
  isFocused: boolean,
  layoutMode: 'fitted' | 'single',
  settings: RenderSettings,
  referenceScale: number,
  clipMinX: number,
  clipMinY: number,
  clipMaxX: number,
  clipMaxY: number,
  centroidProj: [number, number] | null,
  drawBorder: boolean,
  counterTiltRad: number,
  fillerGlyph: string,
) {
  // Single pass: project polygon ONCE to build both Path2D and screen bbox
  pathRecorder.reset();
  d3Path(feature);

  if (!Number.isFinite(pathRecorder.minX) || !Number.isFinite(pathRecorder.maxX)) return;

  const bx0 = Math.max(clipMinX, pathRecorder.minX);
  const by0 = Math.max(clipMinY, pathRecorder.minY);
  const bx1 = Math.min(clipMaxX, pathRecorder.maxX);
  const by1 = Math.min(clipMaxY, pathRecorder.maxY);
  const bw = bx1 - bx0;
  const bh = by1 - by0;

  if (bw < 1.5 || bh < 1.5) return;

  const path = pathRecorder.path;

  // Delicate translucent fill so every country shape reads clearly against the ocean
  ctx.globalAlpha = isFocused ? Math.min(0.28, fillTintAlpha * 2.4) : fillTintAlpha;
  ctx.fillStyle = color;
  ctx.fill(path);

  const canDrawText = layoutMode === 'single' ? bw >= 11 && bh >= 7 : bw >= 10 && bh >= 6;

  if (canDrawText) {
    ctx.save();
    // Clip tightly inside the country's exact coastline using the already-projected Path2D
    ctx.clip(path);

    const rtl = isRtlText(word);
    const fontStack = READABLE_FONT_STACK;

    ctx.fillStyle = color;
    ctx.textBaseline = 'middle';
    if (rtl) ctx.direction = 'rtl';

    // Lock text strictly upright at a fixed 0° screen angle (never slants or squishes while orbiting)
    const anchorX =
      layoutMode === 'single' && centroidProj && Number.isFinite(centroidProj[0])
        ? Math.max(bx0 + bw * 0.25, Math.min(bx1 - bw * 0.25, centroidProj[0]))
        : (bx0 + bx1) / 2;
    const anchorY =
      layoutMode === 'single' && centroidProj && Number.isFinite(centroidProj[1])
        ? Math.max(by0 + bh * 0.25, Math.min(by1 - bh * 0.25, centroidProj[1]))
        : (by0 + by1) / 2;

    ctx.translate(anchorX, anchorY);
    if (counterTiltRad !== 0) {
      ctx.rotate(counterTiltRad);
    }

    if (layoutMode === 'single') {
      // Single perfectly-fitted word/phrase centered upright inside the country
      const maxFs = Math.max(6, referenceScale * 0.048 * settings.fontScale);
      const minFs = 2.6;
      const fitted = getBestFittedLines(ctx, word, fontStack, bw, bh, maxFs, minFs);
      const qFs = Math.max(2.5, Math.round(fitted.fontSize * 2) / 2);

      const lineH = qFs * 1.18;
      const totalH = (fitted.lines.length - 1) * lineH;

      ctx.textAlign = 'center';
      ctx.globalAlpha = textAlpha;
      ctx.font = `${isFocused ? 700 : 600} ${qFs}px ${fontStack}`;

      for (let l = 0; l < fitted.lines.length; l++) {
        ctx.fillText(fitted.lines[l], 0, l * lineH - totalH / 2);
      }
    } else {
      // Airy, clean, spaced-out upright words with cached GPU-pattern special-character fillers
      const cosT = counterTiltRad !== 0 ? Math.abs(Math.cos(counterTiltRad)) : 1;
      const sinT = counterTiltRad !== 0 ? Math.abs(Math.sin(counterTiltRad)) : 0;
      const coverW = bw * cosT + bh * sinT;
      const coverH = bw * sinT + bh * cosT;
      const left = -coverW / 2;
      const top = -coverH / 2;
      const right = coverW / 2;

      const baseTarget = Math.max(4.5, referenceScale * 0.0245 * settings.fontScale);
      const wordW10 = measureTextAt10(ctx, word, fontStack);
      const neededSingleW = (wordW10 * baseTarget) / 10;

      // Shrink font cleanly for smaller countries so the phrase fits neatly inside
      let fontSize = baseTarget;
      if (bw < neededSingleW * 1.1) {
        const shrink = (bw * 0.88) / neededSingleW;
        fontSize = Math.max(3.0, Math.min(baseTarget, baseTarget * shrink));
      }
      // Quantize font size to 0.5px increments so browser glyph atlas caches hit smoothly during orbit
      fontSize = Math.max(3, Math.round(fontSize * 2) / 2);

      // Generous vertical breathing space (fewer rows = cleaner & way easier to read!)
      const spacingMult = Math.max(2.1, Math.min(3.4, 3.35 - settings.density * 1.0));
      const lineH = fontSize * spacingMult;
      const numRows = Math.floor(coverH / lineH);

      if (numRows <= 1) {
        const maxFs = Math.min(baseTarget * 1.05, bh * 0.65);
        const fitted = getBestFittedLines(ctx, word, fontStack, bw, bh, maxFs, 2.5);
        const qFs = Math.max(2.5, Math.round(fitted.fontSize * 2) / 2);
        const lH = qFs * 1.18;
        const totH = (fitted.lines.length - 1) * lH;

        ctx.textAlign = 'center';
        ctx.globalAlpha = textAlpha;
        ctx.font = `${isFocused ? 700 : 600} ${qFs}px ${fontStack}`;
        for (let l = 0; l < fitted.lines.length; l++) {
          ctx.fillText(fitted.lines[l], 0, l * lH - totH / 2);
        }
      } else {
        const wordW = (wordW10 * fontSize) / 10;
        const gapW = Math.max(
          fontSize * 2.2,
          wordW * (0.42 + (1.3 - Math.min(1.2, settings.density)) * 0.4),
        );
        const tileStep = wordW + gapW;
        const dotStep = Math.max(fontSize * 2.2, 16);
        const startY = -((numRows - 1) * lineH) / 2;

        // 1 GPU blit using cached CanvasPattern instead of hundreds/thousands of fillText calls
        const pat = getFillerPattern(ctx, fillerGlyph, color, fontSize * 0.72, dotStep, lineH);
        if (pat) {
          ctx.globalAlpha = textAlpha * 0.28;
          ctx.fillStyle = pat;
          ctx.fillRect(left, top, coverW, coverH);
        }

        // Restore fill color and render crisp uncrowded repeating upright words
        ctx.fillStyle = color;
        ctx.font = `${isFocused ? 700 : 600} ${fontSize}px ${fontStack}`;
        const singleCol = bw < tileStep * 1.15;

        if (singleCol) {
          ctx.textAlign = 'center';
          ctx.globalAlpha = textAlpha;
          for (let r = 0; r < numRows; r++) {
            ctx.fillText(word, 0, startY + r * lineH);
          }
        } else {
          // Pass 1: all words at crisp textAlpha (zero state thrashing inside loop)
          ctx.textAlign = 'left';
          ctx.globalAlpha = textAlpha;
          for (let r = 0; r < numRows; r++) {
            const y = startY + r * lineH;
            let x = left - (r % 2) * (tileStep * 0.46);
            if (x > left - tileStep) x -= tileStep;
            while (x < right + tileStep * 0.2) {
              ctx.fillText(word, x, y);
              x += tileStep;
            }
          }

          // Pass 2: delicate special-character separators in the open gaps
          ctx.textAlign = 'center';
          ctx.globalAlpha = textAlpha * 0.44;
          const sepOffset = wordW + gapW * 0.5;
          for (let r = 0; r < numRows; r++) {
            const y = startY + r * lineH;
            let x = left - (r % 2) * (tileStep * 0.46);
            if (x > left - tileStep) x -= tileStep;
            while (x < right + tileStep * 0.2) {
              ctx.fillText(fillerGlyph, x + sepOffset, y);
              x += tileStep;
            }
          }
        }
      }
    }

    if (rtl) ctx.direction = 'ltr';
    ctx.restore();
  }

  // Crisp subtle country border drawn with the exact same Path2D (zero re-projection)
  if (drawBorder || isFocused) {
    ctx.strokeStyle = isFocused ? color : borderStroke;
    ctx.lineWidth = isFocused
      ? Math.max(1.2, referenceScale * 0.004)
      : Math.max(0.55, referenceScale * 0.0018);
    ctx.globalAlpha = isFocused ? 0.95 : 1;
    ctx.stroke(path);
    ctx.globalAlpha = 1;
  }
}

function drawSphereFrame(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  radius: number,
  theme: ThemePalette,
  settings: RenderSettings,
) {
  if (settings.showRimGlow) {
    const halo = ctx.createRadialGradient(cx, cy, radius * 0.88, cx, cy, radius * 1.18);
    halo.addColorStop(0, theme.rimGlow);
    halo.addColorStop(0.55, theme.rimGlow.replace(/[\d.]+\)$/, '0.07)'));
    halo.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = halo;
    ctx.beginPath();
    ctx.arc(cx, cy, radius * 1.18, 0, Math.PI * 2);
    ctx.fill();
  }

  const bodyGrad = ctx.createRadialGradient(
    cx - radius * 0.34,
    cy - radius * 0.32,
    radius * 0.08,
    cx,
    cy,
    radius,
  );
  if (theme.isLight) {
    bodyGrad.addColorStop(0, '#FFFFFF');
    bodyGrad.addColorStop(0.75, theme.sphereFill);
    bodyGrad.addColorStop(1, '#DBD3C2');
  } else {
    bodyGrad.addColorStop(0, theme.backgroundInner);
    bodyGrad.addColorStop(0.82, theme.sphereFill);
    bodyGrad.addColorStop(1, '#04060A');
  }
  ctx.fillStyle = bodyGrad;
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.fill();
}

function drawSphereRimAndSpecular(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  radius: number,
  theme: ThemePalette,
) {
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.strokeStyle = theme.rimStroke;
  ctx.lineWidth = Math.max(1, radius * 0.0038);
  ctx.stroke();

  if (!theme.isLight) {
    const specGrad = ctx.createRadialGradient(
      cx - radius * 0.42,
      cy - radius * 0.42,
      0,
      cx - radius * 0.42,
      cy - radius * 0.42,
      radius * 1.15,
    );
    specGrad.addColorStop(0, 'rgba(255, 255, 255, 0.055)');
    specGrad.addColorStop(0.5, 'rgba(255, 255, 255, 0.015)');
    specGrad.addColorStop(1, 'rgba(255, 255, 255, 0)');
    ctx.fillStyle = specGrad;
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.fill();
  }
}

function drawOceanDotsOnGlobe(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  radius: number,
  theme: ThemePalette,
  camera: CameraState,
  tiltRad: number,
) {
  const yawRad = camera.yaw * DEG2RAD;
  const pitchRad = camera.pitch * DEG2RAD;
  const cyaw = Math.cos(yawRad);
  const syaw = Math.sin(yawRad);
  const cpitch = Math.cos(pitchRad);
  const spitch = Math.sin(pitchRad);
  const ctilt = Math.cos(tiltRad);
  const stilt = Math.sin(tiltRad);

  const fontSize = Math.max(6, Math.min(14, radius * 0.025));
  const useFastDots = theme.oceanGlyph === '·' || theme.oceanGlyph === '.' || theme.oceanGlyph === '•';
  ctx.fillStyle = theme.oceanColor;

  if (useFastDots) {
    const dotR = Math.max(0.9, radius * 0.0038);
    const farPts: number[] = [];
    const midPts: number[] = [];
    const nearPts: number[] = [];

    for (let lat = -75; lat <= 75; lat += 10) {
      const lr = lat * DEG2RAD;
      const cl = Math.cos(lr);
      const sl = Math.sin(lr);
      const lonStep = 10 / Math.max(cl, 0.35);
      for (let lon = -180; lon < 180; lon += lonStep) {
        const lnr = lon * DEG2RAD;
        const x0 = cl * Math.sin(lnr);
        const y0 = sl;
        const z0 = cl * Math.cos(lnr);

        const x1 = x0 * cyaw - z0 * syaw;
        const z1 = x0 * syaw + z0 * cyaw;
        const y2 = y0 * cpitch - z1 * spitch;
        const z2 = y0 * spitch + z1 * cpitch;
        if (z2 < 0.08) continue;

        const x3 = x1 * ctilt - y2 * stilt;
        const y3 = x1 * stilt + y2 * ctilt;
        const px = cx + x3 * radius;
        const py = cy - y3 * radius;
        if (z2 < 0.38) {
          farPts.push(px, py);
        } else if (z2 < 0.72) {
          midPts.push(px, py);
        } else {
          nearPts.push(px, py);
        }
      }
    }

    const drawBucket = (pts: number[], alpha: number) => {
      if (pts.length === 0) return;
      ctx.globalAlpha = alpha;
      ctx.beginPath();
      for (let i = 0; i < pts.length; i += 2) {
        ctx.moveTo(pts[i] + dotR, pts[i + 1]);
        ctx.arc(pts[i], pts[i + 1], dotR, 0, Math.PI * 2);
      }
      ctx.fill();
    };

    drawBucket(farPts, 0.16);
    drawBucket(midPts, 0.34);
    drawBucket(nearPts, 0.52);
    ctx.globalAlpha = 1;
    return;
  }

  ctx.font = `400 ${Math.round(fontSize)}px ${FONT_STACK}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  for (let lat = -75; lat <= 75; lat += 10) {
    const lr = lat * DEG2RAD;
    const cl = Math.cos(lr);
    const sl = Math.sin(lr);
    const lonStep = 10 / Math.max(cl, 0.35);
    for (let lon = -180; lon < 180; lon += lonStep) {
      const lnr = lon * DEG2RAD;
      const x0 = cl * Math.sin(lnr);
      const y0 = sl;
      const z0 = cl * Math.cos(lnr);

      const x1 = x0 * cyaw - z0 * syaw;
      const z1 = x0 * syaw + z0 * cyaw;
      const y2 = y0 * cpitch - z1 * spitch;
      const z2 = y0 * spitch + z1 * cpitch;
      if (z2 < 0.08) continue;

      const x3 = x1 * ctilt - y2 * stilt;
      const y3 = x1 * stilt + y2 * ctilt;
      ctx.globalAlpha = Math.min(0.6, z2 * 0.55);
      ctx.fillText(theme.oceanGlyph, cx + x3 * radius, cy - y3 * radius);
    }
  }
  ctx.globalAlpha = 1;
}

// Crisp rounded rectangle path helper (works uniformly across all browsers)
function traceRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  const rad = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + w, y, x + w, y + h, rad);
  ctx.arcTo(x + w, y + h, x, y + h, rad);
  ctx.arcTo(x, y + h, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
}

// Compute projected screen coordinate + z depth for a country centroid on the 3D globe
function projectVecToGlobeScreen(
  v: [number, number, number],
  cx: number,
  cy: number,
  radius: number,
  cyaw: number,
  syaw: number,
  cpitch: number,
  spitch: number,
  ctilt: number,
  stilt: number,
): { x: number; y: number; z: number } {
  const x1 = v[0] * cyaw - v[2] * syaw;
  const z1 = v[0] * syaw + v[2] * cyaw;
  const y2 = v[1] * cpitch - z1 * spitch;
  const z2 = v[1] * spitch + z1 * cpitch;
  const x3 = x1 * ctilt - y2 * stilt;
  const y3 = x1 * stilt + y2 * ctilt;
  return { x: cx + x3 * radius, y: cy - y3 * radius, z: z2 };
}

// Fixed, rock-steady reading slots around center so popped-up words NEVER move while orbiting
function getPopupSlotAnchor(
  slot: 0 | 1 | 2,
  cx: number,
  cy: number,
  scaleRef: number,
  isFlat: boolean,
): { x: number; y: number; hero: boolean } {
  if (isFlat) {
    if (slot === 0) return { x: cx, y: cy - scaleRef * 0.02, hero: true };
    if (slot === 1) return { x: cx - scaleRef * 0.34, y: cy - scaleRef * 0.24, hero: false };
    return { x: cx + scaleRef * 0.34, y: cy + scaleRef * 0.22, hero: false };
  }
  if (slot === 0) return { x: cx, y: cy, hero: true };
  if (slot === 1) return { x: cx - scaleRef * 0.42, y: cy - scaleRef * 0.44, hero: false };
  return { x: cx + scaleRef * 0.40, y: cy + scaleRef * 0.42, hero: false };
}

function drawStationaryPopups(
  ctx: CanvasRenderingContext2D,
  dataset: WorldDataset,
  theme: ThemePalette,
  settings: RenderSettings,
  countryRawWords: string[],
  activePopups: ActiveWordPopup[],
  cx: number,
  cy: number,
  scaleRef: number,
  isFlat: boolean,
  getPin: (countryIndex: number) => { x: number; y: number; z: number } | null,
) {
  if (!activePopups || activePopups.length === 0) return;

  // Draw secondary slots first, hero slot (0) always crisp on top
  const ordered = [...activePopups].sort((a, b) => b.slot - a.slot);

  for (const popup of ordered) {
    if (popup.opacity <= 0.01) continue;
    const country = dataset.countriesByIndex[popup.countryIndex - 1];
    if (!country) continue;

    const word = countryRawWords[popup.countryIndex] || country.name;
    const slotAnchor = getPopupSlotAnchor(popup.slot, cx, cy, scaleRef, isFlat);
    const pin = getPin(popup.countryIndex);
    const accent = settings.useRegionColors
      ? theme.regionColors[country.region % theme.regionColors.length]
      : theme.landHighlight;

    const isHero = slotAnchor.hero;
    const mainFontSize = Math.round(
      Math.max(
        isHero ? 15 : 11,
        Math.min(isHero ? 30 : 20, scaleRef * (isHero ? 0.068 : 0.044) * settings.fontScale),
      ),
    );
    const subFontSize = Math.max(9, Math.round(mainFontSize * 0.42));
    const padX = Math.round(mainFontSize * 0.85);
    const padY = Math.round(mainFontSize * 0.52);

    ctx.save();
    ctx.globalAlpha = popup.opacity;

    const rtl = isRtlText(word);
    const wordW = (measureTextAt10(ctx, word, READABLE_FONT_STACK) * mainFontSize) / 10;

    const metaText = `${country.name} · ${country.language}`;
    const metaW = (measureTextAt10(ctx, metaText, '"Plus Jakarta Sans", sans-serif') * subFontSize) / 10;

    const maxCardW = scaleRef * (isHero ? 1.55 : 1.08);
    const cardW = Math.min(maxCardW, Math.max(wordW, metaW) + padX * 2);
    const cardH = mainFontSize * 1.24 + subFontSize * 1.45 + padY * 2;

    const cardLeft = slotAnchor.x - cardW / 2;
    const cardTop = slotAnchor.y - cardH / 2;

    // Leader hairline connecting the unmoving card back to the orbiting country pin
    if (pin && pin.z > 0.05) {
      const pinFade = Math.min(1, (pin.z - 0.05) / 0.35);
      // Closest point on card perimeter to the moving pin
      const edgeX = Math.max(cardLeft, Math.min(cardLeft + cardW, pin.x));
      const edgeY = Math.max(cardTop, Math.min(cardTop + cardH, pin.y));
      const dist = Math.hypot(pin.x - edgeX, pin.y - edgeY);

      if (dist > 6) {
        ctx.save();
        ctx.globalAlpha = popup.opacity * pinFade * 0.58;
        ctx.strokeStyle = accent;
        ctx.lineWidth = isHero ? 1.2 : 0.9;
        ctx.beginPath();
        ctx.moveTo(edgeX, edgeY);
        ctx.lineTo(pin.x, pin.y);
        ctx.stroke();
        ctx.restore();
      }

      // Pin beacon on the orbiting country
      ctx.save();
      ctx.globalAlpha = popup.opacity * pinFade;
      ctx.fillStyle = accent;
      ctx.beginPath();
      ctx.arc(pin.x, pin.y, isHero ? 3.6 : 2.6, 0, Math.PI * 2);
      ctx.fill();

      ctx.strokeStyle = accent;
      ctx.lineWidth = 1.1;
      ctx.globalAlpha = popup.opacity * pinFade * 0.48;
      ctx.beginPath();
      ctx.arc(pin.x, pin.y, isHero ? 8.5 : 6, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    // Subtle calm scale-in transform (anchored strictly at fixed slot center — ZERO drift!)
    ctx.translate(slotAnchor.x, slotAnchor.y);
    ctx.scale(popup.scale, popup.scale);

    // Card surface (crisp translucent frosted backing + 1px hairline border)
    const rx = -cardW / 2;
    const ry = -cardH / 2;
    traceRoundedRect(ctx, rx, ry, cardW, cardH, isHero ? 14 : 11);

    if (theme.isLight) {
      ctx.fillStyle = isHero ? 'rgba(251, 249, 244, 0.93)' : 'rgba(251, 249, 244, 0.86)';
    } else {
      ctx.fillStyle = isHero ? 'rgba(8, 12, 20, 0.88)' : 'rgba(8, 12, 20, 0.78)';
    }
    ctx.fill();

    // Subtle ambient drop glow on hero popup
    ctx.strokeStyle = isHero
      ? accent
      : theme.isLight
        ? 'rgba(28, 40, 64, 0.22)'
        : 'rgba(255, 255, 255, 0.16)';
    ctx.lineWidth = isHero ? 1.25 : 0.9;
    ctx.globalAlpha = popup.opacity * (isHero ? 0.78 : 0.9);
    ctx.stroke();

    // Word text (100% upright, crisp, unmoving!)
    ctx.globalAlpha = popup.opacity;
    ctx.fillStyle = isHero ? theme.captionColor : accent;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.direction = rtl ? 'rtl' : 'ltr';
    ctx.font = `600 ${mainFontSize}px ${READABLE_FONT_STACK}`;
    const wordY = ry + padY + mainFontSize * 0.62;
    ctx.fillText(word, 0, wordY, cardW - padX * 1.4);
    ctx.direction = 'ltr';

    // Quiet unboxed subtitle: Country · Language
    ctx.fillStyle = theme.captionMuted;
    ctx.font = `500 ${subFontSize}px "Plus Jakarta Sans", sans-serif`;
    const metaY = cardH / 2 - padY - subFontSize * 0.45;
    ctx.fillText(metaText, 0, metaY, cardW - padX * 1.4);

    ctx.restore();
  }
}

function renderGlobePopupMap(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  dataset: WorldDataset,
  theme: ThemePalette,
  settings: RenderSettings,
  camera: CameraState,
  countryRawWords: string[],
  hoveredCountryIndex: number,
  selectedCountryIndex: number,
  activePopups: ActiveWordPopup[],
) {
  const { cx, cy, radius } = getGlobeGeometry(width, height, camera.zoom);
  drawSphereFrame(ctx, cx, cy, radius, theme, settings);

  const yawRad = camera.yaw * DEG2RAD;
  const pitchRad = camera.pitch * DEG2RAD;
  const tiltRad = settings.tilt * DEG2RAD;
  const cyaw = Math.cos(yawRad);
  const syaw = Math.sin(yawRad);
  const cpitch = Math.cos(pitchRad);
  const spitch = Math.sin(pitchRad);
  const ctilt = Math.cos(tiltRad);
  const stilt = Math.sin(tiltRad);

  // Build quick highlight lookup for active popup countries
  const popupOpacityByIdx = new Map<number, number>();
  for (const p of activePopups) {
    if (p.opacity > 0.05) {
      const prev = popupOpacityByIdx.get(p.countryIndex) || 0;
      popupOpacityByIdx.set(p.countryIndex, Math.max(prev, p.opacity));
    }
  }

  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.clip();

  const d3Proj: GeoProjection = geoOrthographic()
    .translate([cx, cy])
    .scale(radius)
    .clipAngle(90)
    .rotate([-camera.yaw, -camera.pitch, 0]);
  const d3Path = geoPath(d3Proj, ctx);

  // Subtle graticule & active country highlight silhouettes
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(-tiltRad);
  ctx.translate(-cx, -cy);

  if (settings.showGraticule) {
    ctx.beginPath();
    d3Path(graticuleGeo);
    ctx.strokeStyle = theme.graticule;
    ctx.lineWidth = Math.max(0.65, radius * 0.0022);
    ctx.stroke();
  }

  // Clean, open blank-space country silhouettes (zero special characters!)
  for (let i = 0; i < dataset.countriesByIndex.length; i++) {
    const idx = i + 1;
    const popOp = popupOpacityByIdx.get(idx) || 0;
    const isSel = idx === selectedCountryIndex || idx === hoveredCountryIndex;
    const c = dataset.countriesByIndex[i];
    const baseColor = settings.useRegionColors
      ? theme.regionColors[c.region % theme.regionColors.length]
      : theme.landBase;
    const color = isSel ? theme.landHighlight : baseColor;

    ctx.beginPath();
    d3Path(dataset.featuresByIndex[i]);
    ctx.fillStyle = color;
    ctx.globalAlpha = isSel ? 0.28 : popOp > 0 ? 0.1 + popOp * 0.16 : theme.isLight ? 0.08 : 0.1;
    ctx.fill();

    if (isSel || popOp > 0.05) {
      ctx.strokeStyle = color;
      ctx.lineWidth = Math.max(1, radius * 0.0032);
      ctx.globalAlpha = isSel ? 0.9 : popOp * 0.72;
      ctx.stroke();
    }
  }
  ctx.globalAlpha = 1;

  if (settings.showBorders) {
    ctx.beginPath();
    d3Path(dataset.bordersMesh);
    ctx.strokeStyle = theme.borderLine;
    ctx.lineWidth = Math.max(0.55, radius * 0.002);
    ctx.stroke();
  }

  ctx.restore();

  // Whisper-quiet center focus reticle showing the reading zone
  const retR = Math.max(18, radius * 0.16);
  ctx.strokeStyle = theme.rimStroke;
  ctx.lineWidth = 0.75;
  ctx.globalAlpha = 0.22;
  ctx.setLineDash([4, 6]);
  ctx.beginPath();
  ctx.arc(cx, cy, retR, 0, Math.PI * 2);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.globalAlpha = 1;

  ctx.restore();

  drawSphereRimAndSpecular(ctx, cx, cy, radius, theme);

  // Draw the stationary, unmoving popped-up words ABOVE the globe rim for crystal clarity
  drawStationaryPopups(
    ctx,
    dataset,
    theme,
    settings,
    countryRawWords,
    activePopups,
    cx,
    cy,
    radius,
    false,
    (countryIndex) => {
      const vec = dataset.centroidVecs[countryIndex - 1];
      if (!vec) return null;
      return projectVecToGlobeScreen(vec, cx, cy, radius, cyaw, syaw, cpitch, spitch, ctilt, stilt);
    },
  );
}

function renderFlatPopupMap(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  dataset: WorldDataset,
  theme: ThemePalette,
  settings: RenderSettings,
  camera: CameraState,
  countryRawWords: string[],
  hoveredCountryIndex: number,
  selectedCountryIndex: number,
  activePopups: ActiveWordPopup[],
) {
  const { x, y, mapW, mapH } = getFlatGeometry(width, height, camera.zoom);

  ctx.save();
  ctx.fillStyle = theme.sphereFill;
  ctx.fillRect(x, y, mapW, mapH);

  ctx.beginPath();
  ctx.rect(x, y, mapW, mapH);
  ctx.clip();

  const d3Proj = geoEquirectangular()
    .translate([x + mapW / 2, y + mapH / 2])
    .scale(mapW / (2 * Math.PI));
  const d3Path = geoPath(d3Proj, ctx);

  if (settings.showGraticule) {
    ctx.beginPath();
    d3Path(graticuleGeo);
    ctx.strokeStyle = theme.graticule;
    ctx.lineWidth = 0.75;
    ctx.stroke();
  }

  const popupOpacityByIdx = new Map<number, number>();
  for (const p of activePopups) {
    if (p.opacity > 0.05) {
      popupOpacityByIdx.set(p.countryIndex, Math.max(popupOpacityByIdx.get(p.countryIndex) || 0, p.opacity));
    }
  }

  // Clean, open blank-space country silhouettes (zero special characters!)
  for (let i = 0; i < dataset.countriesByIndex.length; i++) {
    const idx = i + 1;
    const popOp = popupOpacityByIdx.get(idx) || 0;
    const isSel = idx === selectedCountryIndex || idx === hoveredCountryIndex;
    const c = dataset.countriesByIndex[i];
    const baseColor = settings.useRegionColors
      ? theme.regionColors[c.region % theme.regionColors.length]
      : theme.landBase;
    const color = isSel ? theme.landHighlight : baseColor;

    ctx.beginPath();
    d3Path(dataset.featuresByIndex[i]);
    ctx.fillStyle = color;
    ctx.globalAlpha = isSel ? 0.28 : popOp > 0 ? 0.1 + popOp * 0.16 : theme.isLight ? 0.08 : 0.1;
    ctx.fill();

    if (isSel || popOp > 0.05) {
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.2;
      ctx.globalAlpha = isSel ? 0.9 : popOp * 0.72;
      ctx.stroke();
    }
  }
  ctx.globalAlpha = 1;

  if (settings.showBorders) {
    ctx.beginPath();
    d3Path(dataset.bordersMesh);
    ctx.strokeStyle = theme.borderLine;
    ctx.lineWidth = 0.75;
    ctx.stroke();
  }

  ctx.restore();

  ctx.strokeStyle = theme.rimStroke;
  ctx.lineWidth = 1;
  ctx.strokeRect(x, y, mapW, mapH);

  drawStationaryPopups(
    ctx,
    dataset,
    theme,
    settings,
    countryRawWords,
    activePopups,
    x + mapW / 2,
    y + mapH / 2,
    mapW * 0.62,
    true,
    (countryIndex) => {
      const country = dataset.countriesByIndex[countryIndex - 1];
      if (!country) return null;
      const pt = d3Proj(country.centroid);
      return pt ? { x: pt[0], y: pt[1], z: 1 } : null;
    },
  );
}

function renderGlobeFittedMap(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  dataset: WorldDataset,
  theme: ThemePalette,
  settings: RenderSettings,
  camera: CameraState,
  countryRawWords: string[],
  hoveredCountryIndex: number,
  selectedCountryIndex: number,
  hasFocus: boolean,
) {
  const { cx, cy, radius } = getGlobeGeometry(width, height, camera.zoom);
  drawSphereFrame(ctx, cx, cy, radius, theme, settings);

  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.clip();

  const tiltRad = settings.tilt * DEG2RAD;
  const yawRad = camera.yaw * DEG2RAD;
  const pitchRad = camera.pitch * DEG2RAD;
  const cyaw = Math.cos(yawRad);
  const syaw = Math.sin(yawRad);
  const cpitch = Math.cos(pitchRad);
  const spitch = Math.sin(pitchRad);

  const d3Proj: GeoProjection = geoOrthographic()
    .translate([cx, cy])
    .scale(radius)
    .clipAngle(90)
    .rotate([-camera.yaw, -camera.pitch, 0]);
  const d3Path = geoPath(d3Proj, pathRecorder as unknown as CanvasRenderingContext2D);

  // Draw optional subtle ocean stipple behind countries
  if (settings.showOcean) {
    drawOceanDotsOnGlobe(ctx, cx, cy, radius, theme, camera, tiltRad);
  }

  // Rotate canvas identically to hitTestCountry for sub-pixel border/text/cursor alignment
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(-tiltRad);
  ctx.translate(-cx, -cy);

  if (settings.showGraticule) {
    pathRecorder.reset();
    d3Path(graticuleGeo);
    ctx.strokeStyle = theme.graticule;
    ctx.lineWidth = Math.max(0.65, radius * 0.0022);
    ctx.stroke(pathRecorder.path);
  }

  // Light direction (upper-left key light)
  const lx = -0.38;
  const ly = 0.34;
  const lz = 0.86;

  const minX = cx - radius;
  const minY = cy - radius;
  const maxX = cx + radius;
  const maxY = cy + radius;
  const layoutMode = settings.layoutMode === 'single' ? 'single' : 'fitted';
  const fillerGlyph = settings.separator.trim() || '·';
  const isBoth = (settings.displayMode || 'both') === 'both';

  const count = dataset.countriesByIndex.length;
  for (let i = 0; i < count; i++) {
    const idx = i + 1;
    const cv = dataset.centroidVecs[i];

    // Fast hemisphere cull (generous threshold so wide continents on the horizon still render)
    const x1 = cv[0] * cyaw - cv[2] * syaw;
    const z1 = cv[0] * syaw + cv[2] * cyaw;
    const y2 = cv[1] * cpitch - z1 * spitch;
    const z2 = cv[1] * spitch + z1 * cpitch;

    const country = dataset.countriesByIndex[i];
    const isHuge =
      country.id === '643' ||
      country.id === '010' ||
      country.id === '124' ||
      country.id === '840' ||
      country.id === '076' ||
      country.id === '156' ||
      country.id === '036';

    if (!isHuge && z2 < -0.18) continue;

    const isFocused = idx === selectedCountryIndex || idx === hoveredCountryIndex;
    const color = isFocused
      ? theme.landHighlight
      : settings.useRegionColors
        ? theme.regionColors[country.region % theme.regionColors.length]
        : theme.landBase;

    const zClamped = Math.max(0.1, z2);
    const ndotl = Math.max(0, x1 * lx + y2 * ly + zClamped * lz);
    const light = Math.min(1, 0.56 + ndotl * 0.48);

    let textAlpha = Math.min(1, 0.62 + light * 0.38);
    if (z2 < 0.25) {
      textAlpha *= Math.max(0.35, (z2 + 0.25) / 0.5);
    }
    if (hasFocus && !isFocused) {
      textAlpha *= 0.45;
    } else if (isFocused) {
      textAlpha = 1;
    } else if (isBoth) {
      textAlpha *= 0.72;
    }

    const fillTintAlpha = theme.isLight ? 0.08 : 0.11;
    const projCentroid = layoutMode === 'single' ? d3Proj(country.centroid) : null;

    drawCountryFittedTypography(
      ctx,
      d3Path,
      dataset.featuresByIndex[i],
      countryRawWords[idx],
      color,
      theme.borderLine,
      fillTintAlpha,
      textAlpha,
      isFocused,
      layoutMode,
      settings,
      radius,
      minX,
      minY,
      maxX,
      maxY,
      projCentroid ? [projCentroid[0], projCentroid[1]] : null,
      settings.showBorders,
      tiltRad,
      fillerGlyph,
    );
  }

  ctx.restore();
  ctx.restore();

  drawSphereRimAndSpecular(ctx, cx, cy, radius, theme);
}

function renderFlatFittedMap(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  dataset: WorldDataset,
  theme: ThemePalette,
  settings: RenderSettings,
  camera: CameraState,
  countryRawWords: string[],
  hoveredCountryIndex: number,
  selectedCountryIndex: number,
  hasFocus: boolean,
) {
  const { x, y, mapW, mapH } = getFlatGeometry(width, height, camera.zoom);
  const layoutMode = settings.layoutMode === 'single' ? 'single' : 'fitted';
  const fillerGlyph = settings.separator.trim() || '·';
  const isBoth = (settings.displayMode || 'both') === 'both';

  // Fast offscreen cache for flat projection (only rebuilds when inputs actually change)
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const cw = Math.max(1, Math.round(mapW * dpr));
  const ch = Math.max(1, Math.round(mapH * dpr));
  const cacheKey = `${cw}x${ch}|${theme.id}|${layoutMode}|${isBoth ? 1 : 0}|${settings.density}|${settings.fontScale}|${settings.useRegionColors ? 1 : 0}|${settings.showBorders ? 1 : 0}|${settings.showGraticule ? 1 : 0}|${settings.showOcean ? 1 : 0}|${fillerGlyph}|${hoveredCountryIndex}|${selectedCountryIndex}|${countryRawWords.join('|')}`;

  if (!flatCacheCanvas) {
    flatCacheCanvas = document.createElement('canvas');
  }

  if (flatCacheKey !== cacheKey || flatCacheCanvas.width !== cw || flatCacheCanvas.height !== ch) {
    flatCacheCanvas.width = cw;
    flatCacheCanvas.height = ch;
    const octx = flatCacheCanvas.getContext('2d');
    if (octx) {
      octx.setTransform(dpr, 0, 0, dpr, 0, 0);
      octx.fillStyle = theme.sphereFill;
      octx.fillRect(0, 0, mapW, mapH);

      const d3Proj = geoEquirectangular()
        .translate([mapW / 2, mapH / 2])
        .scale(mapW / (2 * Math.PI));
      const d3Path = geoPath(d3Proj, pathRecorder as unknown as CanvasRenderingContext2D);

      if (settings.showOcean) {
        const dotR = Math.max(0.85, mapW * 0.0014);
        octx.fillStyle = theme.oceanColor;
        octx.globalAlpha = 0.45;
        octx.beginPath();
        for (let lat = -72; lat <= 78; lat += 12) {
          for (let lon = -174; lon <= 174; lon += 12) {
            const pt = d3Proj([lon, lat]);
            if (pt) {
              octx.moveTo(pt[0] + dotR, pt[1]);
              octx.arc(pt[0], pt[1], dotR, 0, Math.PI * 2);
            }
          }
        }
        octx.fill();
        octx.globalAlpha = 1;
      }

      if (settings.showGraticule) {
        pathRecorder.reset();
        d3Path(graticuleGeo);
        octx.strokeStyle = theme.graticule;
        octx.lineWidth = 0.75;
        octx.stroke(pathRecorder.path);
      }

      const refScale = mapW * 0.56;
      const fillTintAlpha = theme.isLight ? 0.08 : 0.11;

      for (let i = 0; i < dataset.countriesByIndex.length; i++) {
        const idx = i + 1;
        const isFocused = idx === selectedCountryIndex || idx === hoveredCountryIndex;
        const country = dataset.countriesByIndex[i];
        const color = isFocused
          ? theme.landHighlight
          : settings.useRegionColors
            ? theme.regionColors[country.region % theme.regionColors.length]
            : theme.landBase;

        const textAlpha = hasFocus ? (isFocused ? 1 : 0.44) : isBoth ? 0.7 : 0.96;
        const projCentroid = layoutMode === 'single' ? d3Proj(country.centroid) : null;

        drawCountryFittedTypography(
          octx,
          d3Path,
          dataset.featuresByIndex[i],
          countryRawWords[idx],
          color,
          theme.borderLine,
          fillTintAlpha,
          textAlpha,
          isFocused,
          layoutMode,
          settings,
          refScale,
          0,
          0,
          mapW,
          mapH,
          projCentroid ? [projCentroid[0], projCentroid[1]] : null,
          settings.showBorders,
          0,
          fillerGlyph,
        );
      }
      flatCacheKey = cacheKey;
    }
  }

  ctx.drawImage(flatCacheCanvas, x, y, mapW, mapH);

  ctx.strokeStyle = theme.rimStroke;
  ctx.lineWidth = 1;
  ctx.strokeRect(x, y, mapW, mapH);
}

// Upgraded denser, un-staggered ASCII Matrix globe renderer
function renderGlobeGridMap(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  dataset: WorldDataset,
  theme: ThemePalette,
  settings: RenderSettings,
  camera: CameraState,
  countryGlyphs: string[][],
  hoveredCountryIndex: number,
  selectedCountryIndex: number,
  hasFocus: boolean,
) {
  const { cx, cy, radius } = getGlobeGeometry(width, height, camera.zoom);
  drawSphereFrame(ctx, cx, cy, radius, theme, settings);

  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.clip();

  const d3Proj =
    settings.showGraticule || settings.showBorders
      ? geoOrthographic()
          .translate([cx, cy])
          .scale(radius)
          .clipAngle(90)
          .rotate([-camera.yaw, -camera.pitch, 0])
      : null;

  const d3Path = d3Proj ? geoPath(d3Proj, ctx) : null;

  if (d3Path && (settings.showGraticule || settings.showBorders)) {
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(-settings.tilt * DEG2RAD);
    ctx.translate(-cx, -cy);

    if (settings.showGraticule) {
      ctx.beginPath();
      d3Path(graticuleGeo);
      ctx.strokeStyle = theme.graticule;
      ctx.lineWidth = Math.max(0.65, radius * 0.0022);
      ctx.stroke();
    }

    if (settings.showBorders) {
      ctx.beginPath();
      d3Path(dataset.bordersMesh);
      ctx.strokeStyle = theme.borderLine;
      ctx.lineWidth = Math.max(0.75, radius * 0.0026);
      ctx.stroke();
    }

    ctx.restore();
  }

  const yawRad = camera.yaw * DEG2RAD;
  const pitchRad = camera.pitch * DEG2RAD;
  const tiltRad = settings.tilt * DEG2RAD;
  const cyaw = Math.cos(yawRad);
  const syaw = Math.sin(yawRad);
  const cpitch = Math.cos(pitchRad);
  const spitch = Math.sin(pitchRad);
  const ctilt = Math.cos(tiltRad);
  const stilt = Math.sin(tiltRad);

  const grid = buildGlobeGrid(dataset, settings.density);
  const cellPx = radius * grid.latStep * DEG2RAD;
  const baseFontSize = Math.max(4.5, Math.min(22, cellPx * 1.05 * settings.fontScale));

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  if (settings.showBackside) {
    ctx.font = `500 ${Math.max(4.5, baseFontSize * 0.65)}px ${FONT_STACK}`;
    ctx.fillStyle = theme.backsideLand;
    const samples = grid.samples;
    for (let i = 0; i < samples.length; i += 3) {
      const s = samples[i];
      if (s.countryIndex === 0) continue;

      const x1 = s.x0 * cyaw - s.z0 * syaw;
      const z1 = s.x0 * syaw + s.z0 * cyaw;
      const y2 = s.y0 * cpitch - z1 * spitch;
      const z2 = s.y0 * spitch + z1 * cpitch;
      if (z2 >= 0) continue;

      const x3 = x1 * ctilt - y2 * stilt;
      const y3 = x1 * stilt + y2 * ctilt;
      ctx.fillText('·', cx + x3 * radius, cy - y3 * radius);
    }
  }

  const lx = -0.42;
  const ly = 0.36;
  const lz = 0.83;

  const oceanFont = `400 ${Math.max(4.5, baseFontSize * 0.68)}px ${FONT_STACK}`;
  const landFont = `600 ${baseFontSize}px ${FONT_STACK}`;
  const wideLandFont = `600 ${baseFontSize * 0.78}px ${FONT_STACK}`;
  const activeLandFont = `700 ${baseFontSize * 1.1}px ${FONT_STACK}`;
  let lastFont = '';

  const samples = grid.samples;
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];

    const x1 = s.x0 * cyaw - s.z0 * syaw;
    const z1 = s.x0 * syaw + s.z0 * cyaw;
    const y2 = s.y0 * cpitch - z1 * spitch;
    const z2 = s.y0 * spitch + z1 * cpitch;
    if (z2 < 0.015) continue;

    const x3 = x1 * ctilt - y2 * stilt;
    const y3 = x1 * stilt + y2 * ctilt;
    const sx = cx + x3 * radius;
    const sy = cy - y3 * radius;

    if (s.countryIndex === 0) {
      if (!settings.showOcean) continue;
      if (z2 < 0.14 || ((s.row + s.col) % 3) !== 0) continue;
      if (lastFont !== oceanFont) {
        ctx.font = oceanFont;
        lastFont = oceanFont;
      }
      ctx.globalAlpha = Math.min(0.65, 0.25 + z2 * 0.45);
      ctx.fillStyle = theme.oceanColor;
      ctx.fillText(theme.oceanGlyph, sx, sy);
      continue;
    }

    const glyphs = countryGlyphs[s.countryIndex];
    const glyph = glyphs[s.runOffset % glyphs.length];
    if (glyph === ' ') continue;

    const isFocused =
      s.countryIndex === selectedCountryIndex || s.countryIndex === hoveredCountryIndex;

    const ndotl = Math.max(0, x3 * lx + y3 * ly + z2 * lz);
    const rim = Math.pow(1 - z2, 2.2) * 0.22;
    const light = Math.min(1, 0.42 + ndotl * 0.65 + rim);

    let alpha = Math.min(1, (0.35 + Math.pow(z2, 0.5) * 0.72) * (0.72 + light * 0.32));
    if (hasFocus && !isFocused) alpha *= 0.44;
    else if (isFocused) alpha = 1;
    else if ((settings.displayMode || 'both') === 'both') alpha *= 0.72;

    const country = dataset.countriesByIndex[s.countryIndex - 1];
    const fill = isFocused
      ? theme.landHighlight
      : settings.useRegionColors
        ? theme.regionColors[country.region % theme.regionColors.length]
        : theme.landBase;

    const targetFont = isFocused
      ? activeLandFont
      : isWideGlyph(glyph)
        ? wideLandFont
        : landFont;
    if (lastFont !== targetFont) {
      ctx.font = targetFont;
      lastFont = targetFont;
    }

    ctx.globalAlpha = alpha;
    ctx.fillStyle = fill;
    ctx.fillText(glyph, sx, sy);
  }

  ctx.globalAlpha = 1;
  ctx.restore();
  drawSphereRimAndSpecular(ctx, cx, cy, radius, theme);
}

function renderFlatGridMap(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  dataset: WorldDataset,
  theme: ThemePalette,
  settings: RenderSettings,
  camera: CameraState,
  countryGlyphs: string[][],
  hoveredCountryIndex: number,
  selectedCountryIndex: number,
  hasFocus: boolean,
) {
  const { x, y, mapW, mapH } = getFlatGeometry(width, height, camera.zoom);

  ctx.save();
  ctx.fillStyle = theme.sphereFill;
  ctx.fillRect(x, y, mapW, mapH);

  ctx.beginPath();
  ctx.rect(x, y, mapW, mapH);
  ctx.clip();

  if (settings.showGraticule || settings.showBorders) {
    const proj = geoEquirectangular()
      .translate([x + mapW / 2, y + mapH / 2])
      .scale(mapW / (2 * Math.PI));
    const path = geoPath(proj, ctx);

    if (settings.showGraticule) {
      ctx.beginPath();
      path(graticuleGeo);
      ctx.strokeStyle = theme.graticule;
      ctx.lineWidth = 0.75;
      ctx.stroke();
    }

    if (settings.showBorders) {
      ctx.beginPath();
      path(dataset.bordersMesh);
      ctx.strokeStyle = theme.borderLine;
      ctx.lineWidth = 0.85;
      ctx.stroke();
    }
  }

  const grid = buildFlatGrid(dataset, settings.density);
  const numCols = Math.round(210 * (Math.round(settings.density * 20) / 20));
  const cellW = mapW / numCols;
  const baseFontSize = Math.max(4, Math.min(18, cellW * 1.28 * settings.fontScale));

  const oceanFont = `400 ${Math.max(4, baseFontSize * 0.72)}px ${FONT_STACK}`;
  const landFont = `600 ${baseFontSize}px ${FONT_STACK}`;
  const wideLandFont = `600 ${baseFontSize * 0.8}px ${FONT_STACK}`;
  const activeLandFont = `700 ${baseFontSize * 1.12}px ${FONT_STACK}`;
  let lastFont = '';

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  const samples = grid.samples;
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    const sx = x + ((s.lon + 180) / 360) * mapW;
    const sy = y + ((84 - s.lat) / 164) * mapH;

    if (s.countryIndex === 0) {
      if (!settings.showOcean || ((s.row + s.col) % 3) !== 0) continue;
      if (lastFont !== oceanFont) {
        ctx.font = oceanFont;
        lastFont = oceanFont;
      }
      ctx.globalAlpha = 0.5;
      ctx.fillStyle = theme.oceanColor;
      ctx.fillText(theme.oceanGlyph, sx, sy);
      continue;
    }

    const glyphs = countryGlyphs[s.countryIndex];
    const glyph = glyphs[s.runOffset % glyphs.length];
    if (glyph === ' ') continue;

    const isFocused =
      s.countryIndex === selectedCountryIndex || s.countryIndex === hoveredCountryIndex;

    const country = dataset.countriesByIndex[s.countryIndex - 1];
    const fill = isFocused
      ? theme.landHighlight
      : settings.useRegionColors
        ? theme.regionColors[country.region % theme.regionColors.length]
        : theme.landBase;

    const targetFont = isFocused
      ? activeLandFont
      : isWideGlyph(glyph)
        ? wideLandFont
        : landFont;
    if (lastFont !== targetFont) {
      ctx.font = targetFont;
      lastFont = targetFont;
    }

    const isBoth = (settings.displayMode || 'both') === 'both';
    ctx.globalAlpha = hasFocus ? (isFocused ? 1 : 0.42) : isBoth ? 0.68 : 0.96;
    ctx.fillStyle = fill;
    ctx.fillText(glyph, sx, sy);
  }

  ctx.globalAlpha = 1;
  ctx.restore();

  ctx.strokeStyle = theme.rimStroke;
  ctx.lineWidth = 1;
  ctx.strokeRect(x, y, mapW, mapH);
}

// Plain-text Unicode/ASCII world map export (for clipboard copy or .txt download)
export function buildPlainTextMap(
  dataset: WorldDataset,
  settings: RenderSettings,
  getWordForCountryId: (id: string) => string,
  cols = 128,
): string {
  const rows = Math.round(cols * 0.42);
  const oceanChar = settings.showOcean ? '·' : ' ';
  const countryGlyphs: string[][] = new Array(dataset.countriesByIndex.length + 1);

  for (let i = 0; i < dataset.countriesByIndex.length; i++) {
    const c = dataset.countriesByIndex[i];
    let raw = getWordForCountryId(c.id).trim() || c.name;
    if (settings.uppercase) raw = raw.toUpperCase();
    const sep = settings.separator === '' ? ' ' : settings.separator;
    countryGlyphs[i + 1] = splitGraphemes(raw + sep);
  }

  const lines: string[] = [];
  for (let row = 0; row < rows; row++) {
    const lat = 82 - ((row + 0.5) / rows) * 158;
    let prevCountry = 0;
    let runOffset = 0;
    let line = '';
    for (let col = 0; col < cols; col++) {
      const lon = -180 + ((col + 0.5) / cols) * 360;
      const idx = lookupCountryIndexAtLonLat(dataset, lon, lat);
      if (idx === 0) {
        line += oceanChar;
        prevCountry = 0;
        runOffset = 0;
      } else {
        if (idx === prevCountry) runOffset++;
        else runOffset = 0;
        prevCountry = idx;
        const g = countryGlyphs[idx];
        line += g[runOffset % g.length];
      }
    }
    lines.push(line);
  }
  return lines.join('\n');
}

// Crisp scalable vector SVG export matching both Fitted/Single polygon-clipped modes & ASCII grid
export function buildAsciiSvg(
  width: number,
  height: number,
  dataset: WorldDataset,
  theme: ThemePalette,
  settings: RenderSettings,
  camera: CameraState,
  getWordForCountryId: (id: string) => string,
  options?: RenderOptions,
): string {
  const esc = (str: string) =>
    str
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');

  const displayMode = settings.displayMode || 'both';
  const layoutMode =
    displayMode === 'popups'
      ? 'popup'
      : settings.layoutMode === 'popup'
        ? 'fitted'
        : settings.layoutMode || 'fitted';
  const isFlat = settings.projection === 'flat';
  const { x: fx, y: fy, mapW, mapH } = getFlatGeometry(width, height, camera.zoom);
  const { cx, cy, radius } = getGlobeGeometry(width, height, camera.zoom);
  const centerX = isFlat ? fx + mapW / 2 : cx;
  const centerY = isFlat ? fy + mapH / 2 : cy;
  const popupRefScale = isFlat ? mapW * 0.62 : radius;
  const countryOpacity = displayMode === 'both' ? 0.72 : 1;

  const els: string[] = [];
  els.push(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" style="font-family:${esc(
      layoutMode === 'grid' ? FONT_STACK : READABLE_FONT_STACK,
    )}">`,
  );

  if (!options?.transparentBg) {
    els.push(`<rect width="${width}" height="${height}" fill="${theme.background}"/>`);
  }

  if (displayMode === 'popups') {
    // Clean, open blank-space continent silhouettes (zero special characters)
    const d3Proj: GeoProjection = isFlat
      ? geoEquirectangular()
          .translate([fx + mapW / 2, fy + mapH / 2])
          .scale(mapW / (2 * Math.PI))
      : geoOrthographic()
          .translate([cx, cy])
          .scale(radius)
          .clipAngle(90)
          .rotate([-camera.yaw, -camera.pitch, 0]);
    const pathGen = geoPath(d3Proj);

    if (isFlat) {
      els.push(
        `<rect x="${fx.toFixed(1)}" y="${fy.toFixed(1)}" width="${mapW.toFixed(1)}" height="${mapH.toFixed(1)}" fill="${theme.sphereFill}" stroke="${theme.rimStroke}" stroke-width="1"/>`,
      );
    } else {
      els.push(
        `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${radius.toFixed(1)}" fill="${theme.sphereFill}" stroke="${theme.rimStroke}" stroke-width="1.5"/>`,
      );
    }

    const shapes: string[] = [];
    for (let i = 0; i < dataset.countriesByIndex.length; i++) {
      const f = dataset.featuresByIndex[i];
      const d = pathGen(f);
      if (!d) continue;
      const c = dataset.countriesByIndex[i];
      const fill = settings.useRegionColors
        ? theme.regionColors[c.region % theme.regionColors.length]
        : theme.landBase;
      shapes.push(
        `<path d="${d}" fill="${fill}" fill-opacity="0.1" stroke="${theme.borderLine}" stroke-width="${isFlat ? '0.75' : '0.6'}"/>`,
      );
    }
    if (isFlat) {
      els.push(shapes.join(''));
    } else {
      els.push(
        `<g transform="translate(${cx.toFixed(1)},${cy.toFixed(1)}) rotate(${(-settings.tilt).toFixed(2)}) translate(${(-cx).toFixed(1)},${(-cy).toFixed(1)})">${shapes.join('')}</g>`,
      );
    }
  } else if (layoutMode === 'grid') {
    const countryGlyphs: string[][] = new Array(dataset.countriesByIndex.length + 1);
    for (let i = 0; i < dataset.countriesByIndex.length; i++) {
      const c = dataset.countriesByIndex[i];
      let raw = getWordForCountryId(c.id).trim() || c.name;
      if (settings.uppercase) raw = raw.toUpperCase();
      const sep = settings.separator === '' ? ' ' : settings.separator;
      countryGlyphs[i + 1] = splitGraphemes(raw + sep);
    }

    if (isFlat) {
      els.push(
        `<rect x="${fx.toFixed(1)}" y="${fy.toFixed(1)}" width="${mapW.toFixed(1)}" height="${mapH.toFixed(1)}" fill="${theme.sphereFill}" stroke="${theme.rimStroke}" stroke-width="1"/>`,
      );
      const grid = buildFlatGrid(dataset, settings.density);
      const numCols = Math.round(210 * (Math.round(settings.density * 20) / 20));
      const fontSize = Math.max(4, Math.min(18, (mapW / numCols) * 1.24 * settings.fontScale));
      els.push(`<g text-anchor="middle" dominant-baseline="central" font-weight="600" opacity="${countryOpacity.toFixed(2)}">`);
      for (const s of grid.samples) {
        if (s.countryIndex === 0) continue;
        const glyphs = countryGlyphs[s.countryIndex];
        const glyph = glyphs[s.runOffset % glyphs.length];
        if (glyph === ' ') continue;
        const sx = fx + ((s.lon + 180) / 360) * mapW;
        const sy = fy + ((84 - s.lat) / 164) * mapH;
        const c = dataset.countriesByIndex[s.countryIndex - 1];
        const fill = settings.useRegionColors
          ? theme.regionColors[c.region % theme.regionColors.length]
          : theme.landBase;
        const fs = isWideGlyph(glyph) ? fontSize * 0.8 : fontSize;
        els.push(
          `<text x="${sx.toFixed(1)}" y="${sy.toFixed(1)}" font-size="${fs.toFixed(1)}" fill="${fill}">${esc(glyph)}</text>`,
        );
      }
      els.push(`</g>`);
    } else {
      els.push(
        `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${radius.toFixed(1)}" fill="${theme.sphereFill}" stroke="${theme.rimStroke}" stroke-width="1.5"/>`,
      );
      const yawRad = camera.yaw * DEG2RAD;
      const pitchRad = camera.pitch * DEG2RAD;
      const tiltRad = settings.tilt * DEG2RAD;
      const cyaw = Math.cos(yawRad);
      const syaw = Math.sin(yawRad);
      const cpitch = Math.cos(pitchRad);
      const spitch = Math.sin(pitchRad);
      const ctilt = Math.cos(tiltRad);
      const stilt = Math.sin(tiltRad);

      const grid = buildGlobeGrid(dataset, settings.density);
      const cellPx = radius * grid.latStep * DEG2RAD;
      const fontSize = Math.max(4.5, Math.min(22, cellPx * 1.0 * settings.fontScale));

      els.push(`<g text-anchor="middle" dominant-baseline="central" font-weight="600" opacity="${countryOpacity.toFixed(2)}">`);
      for (const s of grid.samples) {
        if (s.countryIndex === 0) continue;
        const x1 = s.x0 * cyaw - s.z0 * syaw;
        const z1 = s.x0 * syaw + s.z0 * cyaw;
        const y2 = s.y0 * cpitch - z1 * spitch;
        const z2 = s.y0 * spitch + z1 * cpitch;
        if (z2 < 0.02) continue;
        const x3 = x1 * ctilt - y2 * stilt;
        const y3 = x1 * stilt + y2 * ctilt;
        const sx = cx + x3 * radius;
        const sy = cy - y3 * radius;
        const glyphs = countryGlyphs[s.countryIndex];
        const glyph = glyphs[s.runOffset % glyphs.length];
        if (glyph === ' ') continue;
        const c = dataset.countriesByIndex[s.countryIndex - 1];
        const fill = settings.useRegionColors
          ? theme.regionColors[c.region % theme.regionColors.length]
          : theme.landBase;
        const alpha = Math.min(1, 0.38 + Math.pow(z2, 0.55) * 0.62);
        const fs = isWideGlyph(glyph) ? fontSize * 0.8 : fontSize;
        els.push(
          `<text x="${sx.toFixed(1)}" y="${sy.toFixed(1)}" font-size="${fs.toFixed(1)}" fill="${fill}" fill-opacity="${alpha.toFixed(2)}">${esc(glyph)}</text>`,
        );
      }
      els.push(`</g>`);
    }
  } else {
    // Clipped vector SVG export matching airy Spaced Words / Single Label modes
    const d3Proj: GeoProjection = isFlat
      ? geoEquirectangular()
          .translate([fx + mapW / 2, fy + mapH / 2])
          .scale(mapW / (2 * Math.PI))
      : geoOrthographic()
          .translate([cx, cy])
          .scale(radius)
          .clipAngle(90)
          .rotate([-camera.yaw, -camera.pitch, 0]);
    const pathGen = geoPath(d3Proj);
    const refScale = isFlat ? mapW * 0.56 : radius;
    const fillerGlyph = settings.separator.trim() || '·';

    if (isFlat) {
      els.push(
        `<rect x="${fx.toFixed(1)}" y="${fy.toFixed(1)}" width="${mapW.toFixed(1)}" height="${mapH.toFixed(1)}" fill="${theme.sphereFill}" stroke="${theme.rimStroke}" stroke-width="1"/>`,
      );
    } else {
      els.push(
        `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${radius.toFixed(1)}" fill="${theme.sphereFill}" stroke="${theme.rimStroke}" stroke-width="1.5"/>`,
      );
    }

    const defs: string[] = [];
    const shapes: string[] = [];
    const clipX0 = isFlat ? fx : cx - radius;
    const clipY0 = isFlat ? fy : cy - radius;
    const clipX1 = isFlat ? fx + mapW : cx + radius;
    const clipY1 = isFlat ? fy + mapH : cy + radius;

    for (let i = 0; i < dataset.countriesByIndex.length; i++) {
      const f = dataset.featuresByIndex[i];
      const d = pathGen(f);
      if (!d) continue;
      const c = dataset.countriesByIndex[i];
      const b = pathGen.bounds(f);
      const bx0 = Math.max(clipX0, b[0][0]);
      const by0 = Math.max(clipY0, b[0][1]);
      const bx1 = Math.min(clipX1, b[1][0]);
      const by1 = Math.min(clipY1, b[1][1]);
      const bw = bx1 - bx0;
      const bh = by1 - by0;
      if (bw < 3 || bh < 3) continue;

      let raw = getWordForCountryId(c.id).trim() || c.name;
      if (settings.uppercase && !isRtlText(raw)) raw = raw.toUpperCase();
      const fill = settings.useRegionColors
        ? theme.regionColors[c.region % theme.regionColors.length]
        : theme.landBase;

      const clipId = `c-${i}`;
      defs.push(`<clipPath id="${clipId}"><path d="${d}"/></clipPath>`);
      shapes.push(
        `<path d="${d}" fill="${fill}" fill-opacity="0.11" stroke="${theme.borderLine}" stroke-width="${isFlat ? '0.7' : '0.6'}"/>`,
      );

      const midX = (bx0 + bx1) / 2;
      const midY = (by0 + by1) / 2;
      const counterTransform =
        !isFlat && settings.tilt !== 0
          ? ` transform="rotate(${settings.tilt.toFixed(2)} ${midX.toFixed(1)} ${midY.toFixed(1)})"`
          : '';
      shapes.push(
        `<g clip-path="url(#${clipId})" fill="${fill}" font-weight="600" opacity="${countryOpacity.toFixed(2)}"><g${counterTransform}>`,
      );
      const w10 = estimatePhraseWidthAt10(raw);
      const baseTarget = Math.max(
        3.6,
        (refScale * 0.0255 * settings.fontScale) / Math.sqrt(settings.density),
      );

      if (layoutMode === 'single') {
        const fs = Math.max(3, Math.min(refScale * 0.045, (bw * 0.84 * 10) / w10, bh * 0.65));
        shapes.push(
          `<text x="${midX.toFixed(1)}" y="${midY.toFixed(1)}" font-size="${fs.toFixed(1)}" text-anchor="middle" dominant-baseline="central">${esc(raw)}</text>`,
        );
      } else {
        const neededW = (w10 * baseTarget) / 10;
        const fs = bw < neededW * 1.08 ? Math.max(2.6, (baseTarget * bw * 0.92) / neededW) : baseTarget;
        const spacingMult = Math.max(2.1, Math.min(3.4, 3.35 - settings.density * 1.0));
        const lineH = fs * spacingMult;
        const numRows = Math.floor(bh / lineH);
        if (numRows <= 1) {
          shapes.push(
            `<text x="${midX.toFixed(1)}" y="${midY.toFixed(1)}" font-size="${fs.toFixed(1)}" text-anchor="middle" dominant-baseline="central">${esc(raw)}</text>`,
          );
        } else {
          const wordW = (w10 * fs) / 10;
          const gapW = Math.max(fs * 2.2, wordW * (0.42 + (1.3 - Math.min(1.2, settings.density)) * 0.4));
          const tileStep = wordW + gapW;
          const dotStep = Math.max(fs * 1.65, 11);
          const dotFs = Math.max(4, fs * 0.72);
          const startY = by0 + (bh - (numRows - 1) * lineH) / 2;

          // Subtle special-character filler rows between word rows
          shapes.push(`<g text-anchor="middle" font-weight="400" fill-opacity="0.28" font-family="${esc(FONT_STACK)}">`);
          for (let r = 0; r <= numRows; r++) {
            const mY = startY + (r - 0.5) * lineH;
            if (mY < by0 - 2 || mY > by1 + 2) continue;
            const shift = (r % 2) * (dotStep * 0.5);
            for (let dx = bx0 - shift; dx <= bx1 + dotStep; dx += dotStep) {
              shapes.push(
                `<text x="${dx.toFixed(1)}" y="${mY.toFixed(1)}" font-size="${dotFs.toFixed(1)}" dominant-baseline="central">${esc(fillerGlyph)}</text>`,
              );
            }
          }
          shapes.push(`</g>`);

          for (let r = 0; r < numRows; r++) {
            const ry = startY + r * lineH;
            if (bw < tileStep * 1.15) {
              shapes.push(
                `<text x="${midX.toFixed(1)}" y="${ry.toFixed(1)}" font-size="${fs.toFixed(1)}" text-anchor="middle" dominant-baseline="central">${esc(raw)}</text>`,
              );
              continue;
            }
            let rx = bx0 - (r % 2) * (tileStep * 0.46);
            if (rx > bx0 - tileStep) rx -= tileStep;
            while (rx < bx1 + tileStep * 0.2) {
              shapes.push(
                `<text x="${rx.toFixed(1)}" y="${ry.toFixed(1)}" font-size="${fs.toFixed(1)}" dominant-baseline="central">${esc(raw)}</text>`,
                `<text x="${(rx + wordW + gapW * 0.5).toFixed(1)}" y="${ry.toFixed(1)}" font-size="${fs.toFixed(1)}" text-anchor="middle" dominant-baseline="central" fill-opacity="0.44" font-family="${esc(FONT_STACK)}">${esc(fillerGlyph)}</text>`,
              );
              rx += tileStep;
            }
          }
        }
      }
      shapes.push(`</g></g>`);
    }

    els.push(`<defs>${defs.join('')}</defs>`);
    if (isFlat) {
      els.push(shapes.join(''));
    } else {
      els.push(
        `<g transform="translate(${cx.toFixed(1)},${cy.toFixed(1)}) rotate(${(-settings.tilt).toFixed(2)}) translate(${(-cx).toFixed(1)},${(-cy).toFixed(1)})">${shapes.join('')}</g>`,
      );
    }
  }

  // Render stationary popup cards on top for both 'popups' and 'both' display modes
  if (displayMode === 'popups' || displayMode === 'both') {
    const activePopups = options?.activePopups || [];
    for (const p of [...activePopups].sort((a, b) => b.slot - a.slot)) {
      if (p.opacity <= 0.05) continue;
      const c = dataset.countriesByIndex[p.countryIndex - 1];
      if (!c) continue;
      const word = getWordForCountryId(c.id).trim() || c.name;
      const anchor = getPopupSlotAnchor(p.slot, centerX, centerY, popupRefScale, isFlat);
      const isHero = anchor.hero;
      const fs = Math.round(
        Math.max(
          isHero ? 15 : 11,
          Math.min(isHero ? 30 : 20, popupRefScale * (isHero ? 0.068 : 0.044) * settings.fontScale),
        ),
      );
      const subFs = Math.max(9, Math.round(fs * 0.42));
      const accent = settings.useRegionColors
        ? theme.regionColors[c.region % theme.regionColors.length]
        : theme.landHighlight;
      const estW =
        Math.max(word.length * fs * 0.62, (c.name.length + c.language.length + 3) * subFs * 0.58) +
        fs * 1.7;
      const cardH = fs * 2.24 + subFs * 1.45;
      const bgFill = theme.isLight ? '#FBF9F4' : '#080C14';
      els.push(
        `<g opacity="${p.opacity.toFixed(2)}">`,
        `<rect x="${(anchor.x - estW / 2).toFixed(1)}" y="${(anchor.y - cardH / 2).toFixed(1)}" width="${estW.toFixed(1)}" height="${cardH.toFixed(1)}" rx="${isHero ? 14 : 11}" fill="${bgFill}" fill-opacity="0.9" stroke="${accent}" stroke-width="${isHero ? 1.25 : 0.9}"/>`,
        `<text x="${anchor.x.toFixed(1)}" y="${(anchor.y - subFs * 0.55).toFixed(1)}" text-anchor="middle" dominant-baseline="central" font-size="${fs}" font-weight="600" fill="${isHero ? theme.captionColor : accent}">${esc(word)}</text>`,
        `<text x="${anchor.x.toFixed(1)}" y="${(anchor.y + fs * 0.65).toFixed(1)}" text-anchor="middle" dominant-baseline="central" font-size="${subFs}" fill="${theme.captionMuted}">${esc(`${c.name} · ${c.language}`)}</text>`,
        `</g>`,
      );
    }
  }

  if (options?.caption?.title) {
    const base = Math.min(width, height);
    const titleSize = Math.round(base * 0.032);
    const subSize = Math.round(base * 0.015);
    const bottomPad = Math.round(height * 0.045);
    els.push(
      `<text x="${width / 2}" y="${height - bottomPad - (options.caption.subtitle ? subSize * 1.65 : 0)}" text-anchor="middle" font-size="${titleSize}" font-weight="600" fill="${theme.captionColor}">${esc(options.caption.title)}</text>`,
    );
    if (options.caption.subtitle) {
      els.push(
        `<text x="${width / 2}" y="${height - bottomPad}" text-anchor="middle" font-size="${subSize}" fill="${theme.captionMuted}">${esc(options.caption.subtitle)}</text>`,
      );
    }
  }

  els.push(`</svg>`);
  return els.join('\n');
}
