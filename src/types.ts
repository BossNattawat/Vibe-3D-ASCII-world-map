export type PresetId =
  | 'newYear2027'
  | 'helloWorld'
  | 'peaceLove'
  | 'thankYou'
  | 'countryNames'
  | 'asciiShades';

export type ScriptMode = 'native' | 'romanized';

export type DisplayMode = 'popups' | 'country' | 'both';

export type TextLayoutMode = 'popup' | 'fitted' | 'single' | 'grid';

export interface ActiveWordPopup {
  countryIndex: number; // 1-based index
  slot: 0 | 1 | 2;
  opacity: number; // 0..1 smooth fade
  scale: number; // subtle pop scale
  isPinned?: boolean; // true when user manually selected this country
}

export type ProjectionMode = 'globe' | 'flat';

export type ThemeId =
  | 'midnightGold'
  | 'archivalPaper'
  | 'cobaltBlueprint'
  | 'obsidianMono'
  | 'phosphorTerminal'
  | 'chromaticAtlas';

export interface ThemePalette {
  id: ThemeId;
  name: string;
  isLight: boolean;
  background: string;
  backgroundInner: string;
  sphereFill: string;
  rimGlow: string;
  rimStroke: string;
  graticule: string;
  oceanGlyph: string;
  oceanColor: string;
  landBase: string;
  landHighlight: string;
  backsideLand: string;
  borderLine: string;
  regionColors: string[];
  captionColor: string;
  captionMuted: string;
  swatch: [string, string, string];
}

export interface LocalizedText {
  native: string;
  romanized: string;
}

export interface CustomTranslationPack {
  phrase: string;
  translations: Record<string, LocalizedText>;
}

export interface LanguagePack {
  language: string;
  newYear2027: LocalizedText;
  helloWorld: LocalizedText;
  peaceLove: LocalizedText;
  thankYou: LocalizedText;
}

export interface CountryMeta {
  id: string; // ISO 3166-1 numeric string (matches world-atlas)
  name: string;
  alpha2: string;
  langKey: string;
  nativeName: string;
  region: number; // 0-7 harmonized region bucket
  featured?: boolean;
}

export interface RenderSettings {
  themeId: ThemeId;
  projection: ProjectionMode;
  displayMode: DisplayMode;
  layoutMode: TextLayoutMode;
  presetId: PresetId;
  scriptMode: ScriptMode;
  separator: string;
  uppercase: boolean;
  density: number; // 0.6 to 1.5
  fontScale: number; // 0.7 to 1.4
  orbitSpeed: number; // -2.5 to 2.5 (deg/frame scale)
  tilt: number; // -35 to 35 degrees
  autoOrbit: boolean;
  showGraticule: boolean;
  showOcean: boolean;
  showBackside: boolean;
  showRimGlow: boolean;
  showBorders: boolean;
  useRegionColors: boolean;
  showStarfield: boolean;
}

export interface CountryFeatureInfo {
  id: string;
  name: string;
  alpha2: string;
  language: string;
  nativeName: string;
  region: number;
  centroid: [number, number]; // [lon, lat]
  featured: boolean;
}

export interface ExportOptions {
  format: 'png' | 'svg' | 'webm';
  scale: 1 | 2 | 3;
  transparentBg: boolean;
  includeCaption: boolean;
  captionTitle: string;
  captionSubtitle: string;
  aspect: 'square' | 'landscape' | 'portrait';
}
