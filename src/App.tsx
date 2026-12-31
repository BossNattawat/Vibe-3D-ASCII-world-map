/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Download, SlidersHorizontal } from 'lucide-react';
import { ExportModal } from './components/ExportModal';
import { GlobeCanvas, type GlobeCanvasHandle } from './components/GlobeCanvas';
import { InspectorPanel, type InspectorTab } from './components/InspectorPanel';
import { getCountryDefaultWord, getCountryMeta, LANGUAGE_LIST, PRESET_META } from './data/countries';
import { THEMES } from './data/themes';
import { getWorldDataset } from './engine/worldData';
import type {
  CountryFeatureInfo,
  CustomTranslationPack,
  PresetId,
  RenderSettings,
} from './types';

const STORAGE_KEY = 'meridian_glyph_state_v4';

const DEFAULT_SETTINGS: RenderSettings = {
  themeId: 'midnightGold',
  projection: 'globe',
  displayMode: 'both',
  layoutMode: 'fitted',
  presetId: 'newYear2027',
  scriptMode: 'native',
  separator: '  ·  ',
  uppercase: false,
  density: 0.8,
  fontScale: 1.0,
  orbitSpeed: 0.55,
  tilt: 12,
  autoOrbit: true,
  showGraticule: true,
  showOcean: true,
  showBackside: true,
  showRimGlow: true,
  showBorders: true,
  useRegionColors: true,
  showStarfield: true,
};

function loadPersistedState(): {
  settings: RenderSettings;
  customWords: Record<string, string>;
  customTranslationPack: CustomTranslationPack | null;
} {
  try {
    const v4 = localStorage.getItem(STORAGE_KEY);
    if (v4) {
      const parsed = JSON.parse(v4) as {
        settings?: Partial<RenderSettings>;
        customWords?: Record<string, string>;
        customTranslationPack?: CustomTranslationPack | null;
      };
      const pack =
        parsed.customTranslationPack &&
        typeof parsed.customTranslationPack.phrase === 'string' &&
        parsed.customTranslationPack.translations &&
        typeof parsed.customTranslationPack.translations === 'object'
          ? parsed.customTranslationPack
          : null;
      return {
        settings: {
          ...DEFAULT_SETTINGS,
          ...parsed.settings,
          displayMode: parsed.settings?.displayMode ?? 'both',
          layoutMode: parsed.settings?.layoutMode === 'popup'
            ? 'fitted'
            : (parsed.settings?.layoutMode ?? 'fitted'),
        },
        customWords: parsed.customWords || {},
        customTranslationPack: pack,
      };
    }

    const legacy =
      localStorage.getItem('meridian_glyph_state_v3') ||
      localStorage.getItem('meridian_glyph_state_v2') ||
      localStorage.getItem('meridian_glyph_state_v1');
    if (legacy) {
      const parsed = JSON.parse(legacy) as {
        settings?: Partial<RenderSettings>;
        customWords?: Record<string, string>;
      };
      return {
        settings: {
          ...DEFAULT_SETTINGS,
          ...parsed.settings,
          displayMode: 'both',
          layoutMode: 'fitted',
          density: 0.8,
        },
        customWords: parsed.customWords || {},
        customTranslationPack: null,
      };
    }
    return { settings: DEFAULT_SETTINGS, customWords: {}, customTranslationPack: null };
  } catch {
    return { settings: DEFAULT_SETTINGS, customWords: {}, customTranslationPack: null };
  }
}

export default function App() {
  const dataset = useMemo(() => getWorldDataset(), []);
  const globeRef = useRef<GlobeCanvasHandle | null>(null);

  const initial = useMemo(() => loadPersistedState(), []);
  const [settings, setSettings] = useState<RenderSettings>(() => {
    const reduced =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    return reduced ? { ...initial.settings, autoOrbit: false } : initial.settings;
  });
  const [customWords, setCustomWords] = useState<Record<string, string>>(initial.customWords);
  const [customTranslationPack, setCustomTranslationPack] =
    useState<CustomTranslationPack | null>(initial.customTranslationPack);
  const [activeTab, setActiveTab] = useState<InspectorTab>('words');
  const [selectedCountry, setSelectedCountry] = useState<CountryFeatureInfo | null>(null);
  const [isExportOpen, setIsExportOpen] = useState(false);
  const [mobilePanelOpen, setMobilePanelOpen] = useState(false);

  // Persist settings & edits to localStorage
  useEffect(() => {
    try {
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({ settings, customWords, customTranslationPack }),
      );
    } catch {
      // Ignore storage quota errors
    }
  }, [settings, customWords, customTranslationPack]);

  const theme = THEMES[settings.themeId] || THEMES.midnightGold;
  const presetLabel =
    customTranslationPack?.phrase ||
    PRESET_META.find((p) => p.id === settings.presetId)?.label ||
    'Happy New Year 2027';

  const getWordForCountryId = useCallback(
    (id: string): string => {
      if (id in customWords) {
        return customWords[id];
      }
      const info = dataset.countriesById[id];
      const meta = getCountryMeta(id, info?.name);
      if (customTranslationPack) {
        const entry =
          customTranslationPack.translations[meta.langKey] ||
          customTranslationPack.translations.en;
        if (entry) {
          return settings.scriptMode === 'native' ? entry.native : entry.romanized;
        }
      }
      return getCountryDefaultWord(meta, settings.presetId, settings.scriptMode);
    },
    [
      customWords,
      customTranslationPack,
      dataset.countriesById,
      settings.presetId,
      settings.scriptMode,
    ],
  );

  const getWordForCountry = useCallback(
    (country: CountryFeatureInfo): string => getWordForCountryId(country.id),
    [getWordForCountryId],
  );

  const handleUpdateSettings = useCallback((patch: Partial<RenderSettings>) => {
    setSettings((prev) => ({ ...prev, ...patch }));
  }, []);

  const handleSetCountryWord = useCallback((id: string, word: string) => {
    setCustomWords((prev) => ({ ...prev, [id]: word }));
  }, []);

  const handleResetCountryWord = useCallback((id: string) => {
    setCustomWords((prev) => {
      const next = { ...prev };
      delete next[id];
      return next;
    });
  }, []);

  const handleApplyAllWords = useCallback(
    (word: string) => {
      const all: Record<string, string> = {};
      for (const c of dataset.countries) {
        all[c.id] = word;
      }
      setCustomWords(all);
    },
    [dataset.countries],
  );

  const handleResetAllWords = useCallback(() => {
    setCustomWords({});
  }, []);

  const handleSelectPreset = useCallback((presetId: PresetId) => {
    setSettings((prev) => ({ ...prev, presetId }));
    setCustomTranslationPack(null);
    setCustomWords({});
  }, []);

  const handleCyclePreset = useCallback(() => {
    const idx = PRESET_META.findIndex((p) => p.id === settings.presetId);
    const next = PRESET_META[(idx + 1) % PRESET_META.length];
    setSettings((prev) => ({ ...prev, presetId: next.id }));
    setCustomTranslationPack(null);
    setCustomWords({});
  }, [settings.presetId]);

  const handleTranslateCustomPhrase = useCallback(
    async (
      phrase: string,
    ): Promise<{ ok: boolean; count?: number; error?: string }> => {
      const trimmed = phrase.trim();
      if (!trimmed) {
        return { ok: false, error: 'Please enter a word or phrase first.' };
      }
      try {
        const res = await fetch('/api/translate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            phrase: trimmed,
            languages: LANGUAGE_LIST,
          }),
        });
        const data = (await res.json().catch(() => ({}))) as {
          phrase?: string;
          count?: number;
          translations?: Record<string, { native: string; romanized: string }>;
          error?: string;
        };
        if (!res.ok || !data.translations) {
          return {
            ok: false,
            error: data.error || 'Could not translate phrase. Please try again.',
          };
        }
        setCustomTranslationPack({
          phrase: data.phrase || trimmed,
          translations: data.translations,
        });
        setCustomWords({});
        return {
          ok: true,
          count: data.count ?? Object.keys(data.translations).length,
        };
      } catch {
        return {
          ok: false,
          error: 'Could not reach the translation server. Please try again.',
        };
      }
    },
    [],
  );

  const handleClearCustomTranslation = useCallback(() => {
    setCustomTranslationPack(null);
  }, []);

  const handleSelectCountryFromCanvas = useCallback((country: CountryFeatureInfo | null) => {
    setSelectedCountry(country);
    if (country) {
      setActiveTab('words');
      setMobilePanelOpen(true);
    }
  }, []);

  const handleFocusCountry = useCallback((country: CountryFeatureInfo) => {
    setSelectedCountry(country);
    globeRef.current?.flyTo(country.centroid[0], country.centroid[1]);
  }, []);

  return (
    <div className="flex h-full w-full flex-col overflow-hidden bg-[#080B12] text-[#F2EFE9]">
      {/* Strict 3-zone top bar */}
      <header className="flex h-14 shrink-0 items-center justify-between gap-8 border-b border-white/[0.08] bg-[#0B0F17] px-5 md:px-6">
        {/* Zone 1: Brand wordmark only */}
        <div className="flex items-center gap-3 shrink-0">
          <button
            type="button"
            onClick={() => setMobilePanelOpen((v) => !v)}
            className="flex h-8 w-8 items-center justify-center rounded-lg border border-white/10 text-[#C8CEDA] hover:bg-white/10 md:hidden"
            aria-label="Toggle editor panel"
          >
            <SlidersHorizontal className="h-4 w-4" />
          </button>
          <a
            href="#top"
            onClick={(e) => {
              e.preventDefault();
              globeRef.current?.resetView();
            }}
            className="text-lg font-semibold tracking-tight text-[#F5EFE2] whitespace-nowrap shrink-0"
            style={{ fontFamily: 'var(--font-display)' }}
          >
            WorldWord Globe
          </a>
        </div>

        {/* Zone 2: Clean single-line text navigation links */}
        <h1 className="sr-only">
          WorldWord Globe — Multilingual Orbiting 3D ASCII World Map Generator
        </h1>
        <nav aria-label="Main navigation" className="hidden items-center gap-6 text-sm font-medium md:flex">
          <button
            type="button"
            onClick={() => handleUpdateSettings({ projection: 'globe' })}
            className={`whitespace-nowrap shrink-0 transition-colors ${
              settings.projection === 'globe'
                ? 'text-[#F5EFE2]'
                : 'text-[#8B95A7] hover:text-[#F2EFE9]'
            }`}
          >
            Globe
          </button>
          <button
            type="button"
            onClick={() => handleUpdateSettings({ projection: 'flat' })}
            className={`whitespace-nowrap shrink-0 transition-colors ${
              settings.projection === 'flat'
                ? 'text-[#F5EFE2]'
                : 'text-[#8B95A7] hover:text-[#F2EFE9]'
            }`}
          >
            Flat Map
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('countries')}
            className={`whitespace-nowrap shrink-0 transition-colors ${
              activeTab === 'countries'
                ? 'text-[#F5EFE2]'
                : 'text-[#8B95A7] hover:text-[#F2EFE9]'
            }`}
          >
            Countries
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('style')}
            className={`whitespace-nowrap shrink-0 transition-colors ${
              activeTab === 'style'
                ? 'text-[#F5EFE2]'
                : 'text-[#8B95A7] hover:text-[#F2EFE9]'
            }`}
          >
            Style
          </button>
        </nav>

        {/* Zone 3: Single primary action */}
        <div className="flex shrink-0 items-center">
          <button
            type="button"
            onClick={() => setIsExportOpen(true)}
            className="flex items-center gap-2 rounded-lg bg-[#E8B85C] px-4 py-2 text-xs font-semibold text-[#0A0E16] whitespace-nowrap shrink-0 transition-colors hover:bg-[#F1C974] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#E8B85C]"
          >
            <Download className="h-3.5 w-3.5" />
            <span>Export Image</span>
          </button>
        </div>
      </header>

      {/* Main studio workspace */}
      <main className="relative flex min-h-0 flex-1 overflow-hidden">
        {/* Desktop left inspector rail */}
        <div className="hidden h-full md:flex">
          <InspectorPanel
            activeTab={activeTab}
            onChangeTab={setActiveTab}
            countries={dataset.countries}
            settings={settings}
            onUpdateSettings={handleUpdateSettings}
            customWords={customWords}
            getWordForCountry={getWordForCountry}
            onSetCountryWord={handleSetCountryWord}
            onResetCountryWord={handleResetCountryWord}
            onApplyAllWords={handleApplyAllWords}
            onResetAllWords={handleResetAllWords}
            onSelectPreset={handleSelectPreset}
            onCyclePreset={handleCyclePreset}
            customTranslationPack={customTranslationPack}
            onTranslateCustomPhrase={handleTranslateCustomPhrase}
            onClearCustomTranslation={handleClearCustomTranslation}
            selectedCountry={selectedCountry}
            onFocusCountry={handleFocusCountry}
            onClearSelection={() => setSelectedCountry(null)}
          />
        </div>

        {/* Mobile slide-over inspector drawer */}
        {mobilePanelOpen && (
          <div className="fixed inset-0 z-40 flex md:hidden">
            <div className="h-full w-[min(340px,88vw)] shadow-2xl">
              <InspectorPanel
                activeTab={activeTab}
                onChangeTab={setActiveTab}
                countries={dataset.countries}
                settings={settings}
                onUpdateSettings={handleUpdateSettings}
                customWords={customWords}
                getWordForCountry={getWordForCountry}
                onSetCountryWord={handleSetCountryWord}
                onResetCountryWord={handleResetCountryWord}
                onApplyAllWords={handleApplyAllWords}
                onResetAllWords={handleResetAllWords}
                onSelectPreset={handleSelectPreset}
                onCyclePreset={handleCyclePreset}
                customTranslationPack={customTranslationPack}
                onTranslateCustomPhrase={handleTranslateCustomPhrase}
                onClearCustomTranslation={handleClearCustomTranslation}
                selectedCountry={selectedCountry}
                onFocusCountry={(c) => {
                  handleFocusCountry(c);
                  setMobilePanelOpen(false);
                }}
                onClearSelection={() => setSelectedCountry(null)}
                onCloseMobile={() => setMobilePanelOpen(false)}
              />
            </div>
            <button
              type="button"
              className="flex-1 bg-black/55 backdrop-blur-[2px]"
              aria-label="Close editor drawer"
              onClick={() => setMobilePanelOpen(false)}
            />
          </div>
        )}

        {/* Dominant interactive canvas stage */}
        <section className="relative min-w-0 flex-1">
          <GlobeCanvas
            ref={globeRef}
            dataset={dataset}
            theme={theme}
            settings={settings}
            presetLabel={presetLabel}
            getWordForCountryId={getWordForCountryId}
            selectedCountryId={selectedCountry?.id ?? null}
            onSelectCountry={handleSelectCountryFromCanvas}
            onToggleOrbit={() => handleUpdateSettings({ autoOrbit: !settings.autoOrbit })}
            onToggleProjection={() =>
              handleUpdateSettings({
                projection: settings.projection === 'globe' ? 'flat' : 'globe',
              })
            }
          />
        </section>
      </main>

      <ExportModal
        isOpen={isExportOpen}
        onClose={() => setIsExportOpen(false)}
        globeRef={globeRef}
        dataset={dataset}
        theme={theme}
        settings={settings}
        presetLabel={presetLabel}
        selectedCountryId={selectedCountry?.id ?? null}
        getWordForCountryId={getWordForCountryId}
      />
    </div>
  );
}
