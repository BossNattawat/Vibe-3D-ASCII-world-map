import { geoCentroid, geoEquirectangular, geoPath } from 'd3-geo';
import { feature, mesh } from 'topojson-client';
import type { Topology, GeometryCollection } from 'topojson-specification';
import type { Feature, FeatureCollection, Geometry, MultiLineString } from 'geojson';
import worldAtlas from 'world-atlas/countries-110m.json';
import { getCountryMeta, getLanguageLabel } from '../data/countries';
import type { CountryFeatureInfo } from '../types';

export interface WorldDataset {
  countries: CountryFeatureInfo[];
  countriesByIndex: CountryFeatureInfo[]; // 1-based index matches raster values
  featuresByIndex: Feature<Geometry>[]; // 0-based matching countriesByIndex
  centroidVecs: Array<[number, number, number]>; // unit sphere vectors matching countriesByIndex
  countriesById: Record<string, CountryFeatureInfo>;
  featureCollection: FeatureCollection<Geometry>;
  bordersMesh: MultiLineString;
  rasterWidth: number;
  rasterHeight: number;
  raster: Uint8Array; // 1-based country index (0 = ocean)
}

let cachedDataset: WorldDataset | null = null;

export function getWorldDataset(): WorldDataset {
  if (cachedDataset) return cachedDataset;

  const topology = worldAtlas as unknown as Topology<{
    countries: GeometryCollection<{ name?: string }>;
  }>;

  const geo = feature(topology, topology.objects.countries) as unknown as FeatureCollection<
    Geometry,
    { name?: string }
  >;

  const bordersMesh = mesh(topology, topology.objects.countries);

  // Build country metadata list (1-based index fits cleanly in Uint8Array for 177 countries)
  const countriesByIndex: CountryFeatureInfo[] = [];
  const featuresByIndex: Feature<Geometry>[] = [];
  const centroidVecs: Array<[number, number, number]> = [];
  const countriesById: Record<string, CountryFeatureInfo> = {};
  const validFeatures: Array<{ feature: Feature<Geometry>; index: number }> = [];

  const DEG2RAD = Math.PI / 180;

  for (let i = 0; i < geo.features.length; i++) {
    const f = geo.features[i];
    const rawId = f.id !== undefined ? String(f.id) : `9${String(i).padStart(2, '0')}`;
    const meta = getCountryMeta(rawId, f.properties?.name);
    const centroidRaw = geoCentroid(f);
    const centroid: [number, number] =
      Number.isFinite(centroidRaw[0]) && Number.isFinite(centroidRaw[1])
        ? [centroidRaw[0], centroidRaw[1]]
        : [0, 0];

    // Special centroid override for huge/wrapped territories so camera aims at main landmass
    let finalCentroid = centroid;
    if (meta.id === '840') finalCentroid = [-98, 39];
    else if (meta.id === '643') finalCentroid = [95, 62];
    else if (meta.id === '250') finalCentroid = [2.5, 46.5];
    else if (meta.id === '528') finalCentroid = [5.3, 52.1];
    else if (meta.id === '578') finalCentroid = [9.5, 62];
    else if (meta.id === '010') finalCentroid = [0, -82];

    const info: CountryFeatureInfo = {
      id: meta.id,
      name: meta.name,
      alpha2: meta.alpha2,
      language: getLanguageLabel(meta.langKey),
      nativeName: meta.nativeName,
      region: meta.region,
      centroid: finalCentroid,
      featured: Boolean(meta.featured),
    };

    const idx = countriesByIndex.length + 1;
    if (idx <= 254) {
      countriesByIndex.push(info);
      featuresByIndex.push(f);
      const latRad = finalCentroid[1] * DEG2RAD;
      const lonRad = finalCentroid[0] * DEG2RAD;
      centroidVecs.push([
        Math.cos(latRad) * Math.sin(lonRad),
        Math.sin(latRad),
        Math.cos(latRad) * Math.cos(lonRad),
      ]);
      countriesById[info.id] = info;
      validFeatures.push({ feature: f, index: idx });
    }
  }

  // Rasterize equirectangular country ID lookup buffer
  const rasterWidth = 1024;
  const rasterHeight = 512;
  const offscreen = document.createElement('canvas');
  offscreen.width = rasterWidth;
  offscreen.height = rasterHeight;
  const ctx = offscreen.getContext('2d', { willReadFrequently: true });

  const raster = new Uint8Array(rasterWidth * rasterHeight);

  if (ctx) {
    ctx.clearRect(0, 0, rasterWidth, rasterHeight);
    ctx.imageSmoothingEnabled = false;

    const projection = geoEquirectangular()
      .translate([rasterWidth / 2, rasterHeight / 2])
      .scale(rasterWidth / (2 * Math.PI));

    const path = geoPath(projection, ctx);

    // Map unique RGB color back to 1-based index so blended anti-aliased edge pixels are safely rejected
    const colorToIndex = new Map<number, number>();

    for (const item of validFeatures) {
      // Spread bits deterministically across R, G, B so neighbor IDs are visually distant
      const idx = item.index;
      const r = (idx * 73) & 255;
      const g = (idx * 137) & 255;
      const b = (idx * 199) & 255;
      const key = (r << 16) | (g << 8) | b;
      colorToIndex.set(key, idx);

      ctx.beginPath();
      path(item.feature);
      ctx.fillStyle = `rgb(${r},${g},${b})`;
      ctx.fill();
    }

    const img = ctx.getImageData(0, 0, rasterWidth, rasterHeight).data;
    for (let p = 0; p < rasterWidth * rasterHeight; p++) {
      const o = p * 4;
      const a = img[o + 3];
      if (a > 128) {
        const key = (img[o] << 16) | (img[o + 1] << 8) | img[o + 2];
        const exact = colorToIndex.get(key);
        if (exact !== undefined) {
          raster[p] = exact;
        }
      }
    }
  }

  const countries = [...countriesByIndex].sort((a, b) => a.name.localeCompare(b.name));

  cachedDataset = {
    countries,
    countriesByIndex,
    featuresByIndex,
    centroidVecs,
    countriesById,
    featureCollection: geo,
    bordersMesh,
    rasterWidth,
    rasterHeight,
    raster,
  };

  return cachedDataset;
}

export function lookupCountryIndexAtLonLat(
  dataset: WorldDataset,
  lonDeg: number,
  latDeg: number,
): number {
  if (latDeg > 90 || latDeg < -90) return 0;
  let wrappedLon = ((lonDeg + 180) % 360 + 360) % 360 - 180;
  const x = Math.floor(((wrappedLon + 180) / 360) * dataset.rasterWidth);
  const y = Math.floor(((90 - latDeg) / 180) * dataset.rasterHeight);
  const cx = Math.max(0, Math.min(dataset.rasterWidth - 1, x));
  const cy = Math.max(0, Math.min(dataset.rasterHeight - 1, y));
  return dataset.raster[cy * dataset.rasterWidth + cx];
}

// Grapheme splitter so Thai tone marks, Devanagari aksharas, Khmer, etc. never break apart
type SegmenterCtor = new (
  locale?: string,
  options?: { granularity: 'grapheme' | 'word' | 'sentence' },
) => { segment: (input: string) => Iterable<{ segment: string }> };

const graphemeSegmenter: { segment: (input: string) => Iterable<{ segment: string }> } | null =
  typeof Intl !== 'undefined' && 'Segmenter' in Intl
    ? new (Intl as unknown as { Segmenter: SegmenterCtor }).Segmenter(undefined, {
        granularity: 'grapheme',
      })
    : null;

const graphemeCache = new Map<string, string[]>();

export function splitGraphemes(text: string): string[] {
  const cached = graphemeCache.get(text);
  if (cached) return cached;

  let out: string[];
  if (graphemeSegmenter) {
    out = Array.from(graphemeSegmenter.segment(text), (s) => s.segment);
  } else {
    out = Array.from(text);
  }

  if (graphemeCache.size > 600) {
    graphemeCache.clear();
  }
  graphemeCache.set(text, out);
  return out;
}

// Detect East Asian wide characters so we can size them harmoniously inside grid slots
export function isWideGlyph(glyph: string): boolean {
  const cp = glyph.codePointAt(0) ?? 0;
  return (
    (cp >= 0x1100 && cp <= 0x11ff) || // Hangul Jamo
    (cp >= 0x2e80 && cp <= 0x9fff) || // CJK radicals, Hiragana, Katakana, Han
    (cp >= 0xac00 && cp <= 0xd7af) || // Hangul Syllables
    (cp >= 0xf900 && cp <= 0xfaff) || // CJK Compatibility
    (cp >= 0xff01 && cp <= 0xff60) // Fullwidth forms
  );
}
