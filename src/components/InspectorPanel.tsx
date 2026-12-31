import { useMemo, useState } from 'react';
import { Crosshair, Languages, Loader2, RotateCcw, Search, Shuffle, X } from 'lucide-react';
import { LANGUAGE_LIST, PRESET_META } from '../data/countries';
import { THEME_LIST } from '../data/themes';
import type {
  CountryFeatureInfo,
  CustomTranslationPack,
  DisplayMode,
  PresetId,
  RenderSettings,
  ScriptMode,
  TextLayoutMode,
  ThemeId,
} from '../types';

export type InspectorTab = 'words' | 'countries' | 'style';

interface InspectorPanelProps {
  activeTab: InspectorTab;
  onChangeTab: (tab: InspectorTab) => void;
  countries: CountryFeatureInfo[];
  settings: RenderSettings;
  onUpdateSettings: (patch: Partial<RenderSettings>) => void;
  customWords: Record<string, string>;
  getWordForCountry: (country: CountryFeatureInfo) => string;
  onSetCountryWord: (id: string, word: string) => void;
  onResetCountryWord: (id: string) => void;
  onApplyAllWords: (word: string) => void;
  onResetAllWords: () => void;
  onSelectPreset: (presetId: PresetId) => void;
  onCyclePreset: () => void;
  customTranslationPack: CustomTranslationPack | null;
  onTranslateCustomPhrase: (
    phrase: string,
  ) => Promise<{ ok: boolean; count?: number; error?: string }>;
  onClearCustomTranslation: () => void;
  selectedCountry: CountryFeatureInfo | null;
  onFocusCountry: (country: CountryFeatureInfo) => void;
  onClearSelection: () => void;
  onCloseMobile?: () => void;
}

const SEPARATORS = [
  { value: '  ·  ', label: '·' },
  { value: '  ✦  ', label: '✦' },
  { value: '  +  ', label: '+' },
  { value: '  —  ', label: '—' },
  { value: '  /  ', label: '/' },
  { value: '  ○  ', label: '○' },
];

export function InspectorPanel({
  activeTab,
  onChangeTab,
  countries,
  settings,
  onUpdateSettings,
  customWords,
  getWordForCountry,
  onSetCountryWord,
  onResetCountryWord,
  onApplyAllWords,
  onResetAllWords,
  onSelectPreset,
  onCyclePreset,
  customTranslationPack,
  onTranslateCustomPhrase,
  onClearCustomTranslation,
  selectedCountry,
  onFocusCountry,
  onClearSelection,
  onCloseMobile,
}: InspectorPanelProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [countryFilter, setCountryFilter] = useState<'all' | 'featured' | 'edited'>('all');
  const [globalWordInput, setGlobalWordInput] = useState('');
  const [translateInput, setTranslateInput] = useState(
    () => customTranslationPack?.phrase || '',
  );
  const [isTranslating, setIsTranslating] = useState(false);
  const [translateStatus, setTranslateStatus] = useState<{
    type: 'error' | 'success';
    message: string;
  } | null>(null);

  const editedCount = Object.keys(customWords).length;
  const translatedLangCount = customTranslationPack
    ? Object.keys(customTranslationPack.translations).length
    : 0;

  const filteredCountries = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return countries.filter((c) => {
      if (countryFilter === 'featured' && !c.featured) return false;
      if (countryFilter === 'edited' && !(c.id in customWords)) return false;
      if (!q) return true;
      return (
        c.name.toLowerCase().includes(q) ||
        c.nativeName.toLowerCase().includes(q) ||
        c.language.toLowerCase().includes(q) ||
        c.alpha2.toLowerCase().includes(q)
      );
    });
  }, [countries, searchQuery, countryFilter, customWords]);

  const handleGlobalApply = () => {
    const trimmed = globalWordInput.trim();
    if (!trimmed) return;
    onApplyAllWords(trimmed);
  };

  const handleTranslateSubmit = async () => {
    const trimmed = translateInput.trim();
    if (!trimmed || isTranslating) return;
    setIsTranslating(true);
    setTranslateStatus(null);
    const result = await onTranslateCustomPhrase(trimmed);
    setIsTranslating(false);
    if (result.ok) {
      setTranslateStatus({
        type: 'success',
        message: `Translated into ${result.count ?? LANGUAGE_LIST.length} languages.`,
      });
    } else {
      setTranslateStatus({
        type: 'error',
        message: result.error || 'Translation failed.',
      });
    }
  };

  return (
    <aside className="flex h-full w-full flex-col border-r border-white/[0.08] bg-[#0D121B] text-[#F2EFE9] md:w-[344px] md:shrink-0">
      {/* Segmented tabs */}
      <div className="flex items-center justify-between gap-2 border-b border-white/[0.08] px-4 py-3">
        <div className="grid flex-1 grid-cols-3 gap-1 rounded-lg bg-[#080B12] p-1">
          {(
            [
              { id: 'words', label: 'Words' },
              { id: 'countries', label: 'Countries' },
              { id: 'style', label: 'Style' },
            ] as const
          ).map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => onChangeTab(t.id)}
              className={`rounded-md px-2 py-1.5 text-xs font-medium whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-[#E8B85C] ${
                activeTab === t.id
                  ? 'bg-[#172030] text-[#F5EFE2]'
                  : 'text-[#8B95A7] hover:text-[#F2EFE9]'
              }`}
            >
              {t.label}
              {t.id === 'countries' && editedCount > 0 ? (
                <span className="ml-1 font-mono text-[10px] text-[#E8B85C] tabular-nums">
                  {editedCount}
                </span>
              ) : null}
            </button>
          ))}
        </div>
        {onCloseMobile && (
          <button
            type="button"
            onClick={onCloseMobile}
            className="flex h-8 w-8 items-center justify-center rounded-lg text-[#8B95A7] hover:bg-white/10 hover:text-[#F2EFE9] md:hidden"
            aria-label="Close panel"
          >
            <X className="h-4 w-4" />
          </button>
        )}
      </div>

      {/* Scrollable panel body */}
      <div className="thin-scroll flex-1 overflow-y-auto px-4 py-4">
        {activeTab === 'words' && (
          <div className="flex flex-col gap-6">
            {/* Active selected country quick editor */}
            {selectedCountry && (
              <section className="rounded-xl border border-[#E8B85C]/30 bg-[#E8B85C]/[0.06] p-3.5">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <h3 className="truncate text-sm font-semibold text-[#F5EFE2]">
                      {selectedCountry.name}
                    </h3>
                    <p className="text-xs text-[#9BA5B7]">
                      {selectedCountry.language} · {selectedCountry.alpha2}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={onClearSelection}
                    className="rounded-md p-1 text-[#8B95A7] hover:bg-white/10 hover:text-[#F2EFE9]"
                    aria-label="Close country editor"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>

                <label className="mt-3 block text-[11px] font-medium text-[#C8C2B6]">
                  Custom text inside {selectedCountry.name}
                </label>
                <div className="mt-1.5 flex items-center gap-2">
                  <input
                    type="text"
                    value={getWordForCountry(selectedCountry)}
                    onChange={(e) => onSetCountryWord(selectedCountry.id, e.target.value)}
                    className="w-full rounded-lg border border-white/12 bg-[#080B12] px-3 py-2 text-xs text-[#F5EFE2] placeholder-[#6B768A] focus:border-[#E8B85C] focus:outline-none"
                    placeholder="Type any word or phrase..."
                  />
                  {selectedCountry.id in customWords && (
                    <button
                      type="button"
                      onClick={() => onResetCountryWord(selectedCountry.id)}
                      className="flex h-[34px] w-[34px] shrink-0 items-center justify-center rounded-lg border border-white/10 text-[#9BA5B7] hover:bg-white/10 hover:text-[#F2EFE9]"
                      title="Restore language default"
                      aria-label="Restore language default"
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              </section>
            )}

            {/* Custom phrase translator */}
            <section className="rounded-xl border border-white/[0.08] bg-[#0A0F18] p-3.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <Languages className="h-3.5 w-3.5 text-[#E8B85C]" />
                  <h2 className="text-xs font-semibold text-[#F2EFE9]">
                    Translate custom phrase
                  </h2>
                </div>
                {customTranslationPack && (
                  <button
                    type="button"
                    onClick={() => {
                      onClearCustomTranslation();
                      setTranslateStatus(null);
                    }}
                    className="text-[11px] font-medium text-[#E8B85C] hover:underline"
                  >
                    Clear
                  </button>
                )}
              </div>
              <p className="mt-1 text-[11px] leading-relaxed text-[#8B95A7]">
                Enter any word or greeting to translate across all {LANGUAGE_LIST.length} map languages.
              </p>

              <div className="mt-2.5 flex flex-col gap-2">
                <input
                  type="text"
                  value={translateInput}
                  maxLength={80}
                  onChange={(e) => {
                    setTranslateInput(e.target.value);
                    if (translateStatus) setTranslateStatus(null);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      void handleTranslateSubmit();
                    }
                  }}
                  placeholder="e.g. Good Morning, Peace, Hello 2027..."
                  className="w-full rounded-lg border border-white/10 bg-[#080B12] px-3 py-2 text-xs text-[#F5EFE2] placeholder-[#657084] focus:border-[#E8B85C] focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => void handleTranslateSubmit()}
                  disabled={!translateInput.trim() || isTranslating}
                  className="flex w-full items-center justify-center gap-2 rounded-lg bg-[#E8B85C] px-3 py-2 text-xs font-semibold text-[#0A0E16] transition-colors hover:bg-[#F1C974] disabled:cursor-not-allowed disabled:opacity-45"
                >
                  {isTranslating ? (
                    <>
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      <span>Translating {LANGUAGE_LIST.length} languages…</span>
                    </>
                  ) : (
                    <>
                      <Languages className="h-3.5 w-3.5" />
                      <span>Translate World</span>
                    </>
                  )}
                </button>
              </div>

              {translateStatus?.type === 'error' && (
                <p className="mt-2 text-[11px] leading-snug text-[#F4938E]">
                  {translateStatus.message}
                </p>
              )}
              {translateStatus?.type === 'success' && (
                <p className="mt-2 text-[11px] leading-snug text-[#8AD3A5]">
                  {translateStatus.message}
                </p>
              )}
              {!translateStatus && customTranslationPack && (
                <p className="mt-2 truncate text-[11px] text-[#C8B998]">
                  Active: &ldquo;{customTranslationPack.phrase}&rdquo; ({translatedLangCount} languages)
                </p>
              )}
            </section>

            {/* Multilingual presets */}
            <section className="border-t border-white/[0.07] pt-5">
              <div className="flex items-center justify-between">
                <h2 className="text-xs font-semibold text-[#F2EFE9]">Multilingual phrases</h2>
                <button
                  type="button"
                  onClick={onCyclePreset}
                  className="flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium text-[#E8B85C] transition-colors hover:bg-[#E8B85C]/10"
                >
                  <Shuffle className="h-3 w-3" />
                  <span>Cycle</span>
                </button>
              </div>
              <p className="mt-1 text-xs text-[#8B95A7]">
                Generates authentic local words across every country on the globe.
              </p>

              <div className="mt-3 grid grid-cols-1 gap-1.5">
                {PRESET_META.map((p) => {
                  const active =
                    !customTranslationPack && settings.presetId === p.id && editedCount === 0;
                  return (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => onSelectPreset(p.id)}
                      className={`flex items-center justify-between rounded-lg border px-3 py-2 text-left transition-colors focus-visible:outline-2 focus-visible:outline-[#E8B85C] ${
                        active
                          ? 'border-[#E8B85C]/50 bg-[#E8B85C]/12 text-[#F5EFE2]'
                          : 'border-white/[0.06] bg-white/[0.02] text-[#C8CEDA] hover:border-white/15 hover:bg-white/[0.05]'
                      }`}
                    >
                      <span className="truncate text-xs font-medium">{p.label}</span>
                      <span className="ml-2 shrink-0 font-mono text-[10px] text-[#8B95A7]">
                        {p.id === 'asciiShades' ? p.sample : active ? 'Active' : ''}
                      </span>
                    </button>
                  );
                })}
              </div>
            </section>

            {/* Display Mode */}
            <section className="border-t border-white/[0.07] pt-5">
              <h2 className="text-xs font-semibold text-[#F2EFE9]">Display mode</h2>
              <div className="mt-2.5 grid grid-cols-3 gap-1 rounded-lg bg-[#080B12] p-1">
                {(
                  [
                    { id: 'popups', label: 'Popups' },
                    { id: 'country', label: 'Country Text' },
                    { id: 'both', label: 'Both' },
                  ] as Array<{ id: DisplayMode; label: string }>
                ).map((mode) => (
                  <button
                    key={mode.id}
                    type="button"
                    onClick={() =>
                      onUpdateSettings({
                        displayMode: mode.id,
                        layoutMode:
                          mode.id !== 'popups' && settings.layoutMode === 'popup'
                            ? 'fitted'
                            : settings.layoutMode,
                      })
                    }
                    className={`rounded-md px-2 py-1.5 text-[11px] font-medium whitespace-nowrap transition-colors ${
                      (settings.displayMode || 'both') === mode.id
                        ? 'bg-[#172030] text-[#F5EFE2]'
                        : 'text-[#8B95A7] hover:text-[#F2EFE9]'
                    }`}
                  >
                    {mode.label}
                  </button>
                ))}
              </div>
              <p className="mt-2 text-[11px] leading-relaxed text-[#7E899D]">
                {(settings.displayMode || 'both') === 'popups'
                  ? 'Leaves a clean blank map while random words pop up upright near the center.'
                  : (settings.displayMode || 'both') === 'country'
                    ? (settings.layoutMode === 'single'
                      ? 'Places one clean wrapped word or phrase at the center of each country.'
                      : settings.layoutMode === 'grid'
                        ? 'Monospace ASCII characters flowing left-to-right across borders.'
                        : 'Fills each country with airy, readable local words and subtle filler symbols.')
                    : 'Pairs country typography with stationary pop-up highlights as the globe orbits.'}
              </p>

              {(settings.displayMode || 'both') !== 'popups' && (
                <div className="mt-4">
                  <h3 className="text-[11px] font-medium text-[#C8CEDA]">Country text style</h3>
                  <div className="mt-2 grid grid-cols-3 gap-1 rounded-lg bg-[#080B12] p-1">
                    {(
                      [
                        { id: 'fitted', label: 'Spaced Words' },
                        { id: 'single', label: 'Single Word' },
                        { id: 'grid', label: 'ASCII Grid' },
                      ] as Array<{ id: TextLayoutMode; label: string }>
                    ).map((style) => {
                      const activeStyle =
                        settings.layoutMode === 'popup' ? 'fitted' : settings.layoutMode || 'fitted';
                      return (
                        <button
                          key={style.id}
                          type="button"
                          onClick={() => onUpdateSettings({ layoutMode: style.id })}
                          className={`rounded-md px-1.5 py-1.5 text-[11px] font-medium whitespace-nowrap transition-colors ${
                            activeStyle === style.id
                              ? 'bg-[#172030] text-[#F5EFE2]'
                              : 'text-[#8B95A7] hover:text-[#F2EFE9]'
                          }`}
                        >
                          {style.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </section>

            {/* Script Mode */}
            <section className="border-t border-white/[0.07] pt-5">
              <h2 className="text-xs font-semibold text-[#F2EFE9]">Writing script</h2>
              <div className="mt-2.5 grid grid-cols-2 gap-1 rounded-lg bg-[#080B12] p-1">
                {(
                  [
                    { id: 'native', label: 'Native scripts' },
                    { id: 'romanized', label: 'Romanized' },
                  ] as Array<{ id: ScriptMode; label: string }>
                ).map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => onUpdateSettings({ scriptMode: m.id })}
                    className={`rounded-md px-2.5 py-1.5 text-xs font-medium whitespace-nowrap transition-colors ${
                      settings.scriptMode === m.id
                        ? 'bg-[#172030] text-[#F5EFE2]'
                        : 'text-[#8B95A7] hover:text-[#F2EFE9]'
                    }`}
                  >
                    {m.label}
                  </button>
                ))}
              </div>
              <p className="mt-2 text-[11px] leading-relaxed text-[#7E899D]">
                Native displays Thai, Japanese, Korean, Arabic, Devanagari, Cyrillic, and more.
              </p>
            </section>

            {/* Apply custom word to all */}
            <section className="border-t border-white/[0.07] pt-5">
              <div className="flex items-center justify-between">
                <h2 className="text-xs font-semibold text-[#F2EFE9]">Replace all countries</h2>
                {editedCount > 0 && (
                  <button
                    type="button"
                    onClick={onResetAllWords}
                    className="text-[11px] font-medium text-[#E8B85C] hover:underline"
                  >
                    Reset ({editedCount})
                  </button>
                )}
              </div>
              <div className="mt-2.5 flex items-center gap-2">
                <input
                  type="text"
                  value={globalWordInput}
                  onChange={(e) => setGlobalWordInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') handleGlobalApply();
                  }}
                  placeholder="e.g. Happy New Year 2027"
                  className="min-w-0 flex-1 rounded-lg border border-white/10 bg-[#080B12] px-3 py-2 text-xs text-[#F5EFE2] placeholder-[#657084] focus:border-[#E8B85C] focus:outline-none"
                />
                <button
                  type="button"
                  onClick={handleGlobalApply}
                  disabled={!globalWordInput.trim()}
                  className="shrink-0 rounded-lg bg-[#1A2436] px-3 py-2 text-xs font-medium text-[#F5EFE2] transition-colors hover:bg-[#24324A] disabled:opacity-40"
                >
                  Apply
                </button>
              </div>
            </section>

            {/* Word spacing & special-character filler */}
            <section className="border-t border-white/[0.07] pt-5">
              <h2 className="text-xs font-semibold text-[#F2EFE9]">Word spacing &amp; filler</h2>
              <div className="mt-2.5 grid grid-cols-6 gap-1 rounded-lg bg-[#080B12] p-1">
                {SEPARATORS.map((sep) => (
                  <button
                    key={sep.label}
                    type="button"
                    onClick={() => onUpdateSettings({ separator: sep.value })}
                    className={`rounded-md py-1.5 font-mono text-xs transition-colors ${
                      settings.separator === sep.value
                        ? 'bg-[#172030] text-[#F5EFE2]'
                        : 'text-[#8B95A7] hover:text-[#F2EFE9]'
                    }`}
                    title={`Fill open space with ${sep.label}`}
                  >
                    {sep.label}
                  </button>
                ))}
              </div>
              <p className="mt-2 text-[11px] leading-relaxed text-[#7E899D]">
                Fills the breathing room between words and rows with a light ASCII symbol.
              </p>
              <label className="mt-3.5 flex cursor-pointer items-center justify-between">
                <span className="text-xs text-[#C8CEDA]">Uppercase Latin text</span>
                <ToggleSwitch
                  checked={settings.uppercase}
                  onChange={(val) => onUpdateSettings({ uppercase: val })}
                />
              </label>
            </section>
          </div>
        )}

        {activeTab === 'countries' && (
          <div className="flex flex-col gap-3">
            {/* Search */}
            <div className="relative">
              <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-[#6B768A]" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search country, language, or code..."
                className="w-full rounded-lg border border-white/10 bg-[#080B12] py-2 pr-8 pl-9 text-xs text-[#F5EFE2] placeholder-[#657084] focus:border-[#E8B85C] focus:outline-none"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  className="absolute top-1/2 right-2.5 -translate-y-1/2 text-[#6B768A] hover:text-[#F2EFE9]"
                  aria-label="Clear search"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>

            {/* Filter tabs */}
            <div className="grid grid-cols-3 gap-1 rounded-lg bg-[#080B12] p-1">
              {(
                [
                  { id: 'all', label: `All (${countries.length})` },
                  { id: 'featured', label: 'Featured' },
                  { id: 'edited', label: `Edited (${editedCount})` },
                ] as const
              ).map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setCountryFilter(f.id)}
                  className={`rounded-md px-2 py-1 text-[11px] font-medium whitespace-nowrap transition-colors ${
                    countryFilter === f.id
                      ? 'bg-[#172030] text-[#F5EFE2]'
                      : 'text-[#8B95A7] hover:text-[#F2EFE9]'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>

            {/* Editable country list */}
            {filteredCountries.length === 0 ? (
              <div className="py-10 text-center text-xs text-[#7E899D]">
                No matching countries found.
              </div>
            ) : (
              <div className="flex flex-col divide-y divide-white/[0.06]">
                {filteredCountries.map((country) => {
                  const isSelected = selectedCountry?.id === country.id;
                  const isEdited = country.id in customWords;
                  const value = getWordForCountry(country);

                  return (
                    <div
                      key={country.id}
                      className={`py-3 transition-colors ${
                        isSelected ? 'rounded-lg bg-[#E8B85C]/[0.07] px-2.5 -mx-2.5' : ''
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <button
                          type="button"
                          onClick={() => onFocusCountry(country)}
                          className="group flex min-w-0 items-center gap-2 text-left"
                          title={`Orbit to ${country.name}`}
                        >
                          <span className="truncate text-xs font-semibold text-[#F2EFE9] group-hover:text-[#E8B85C]">
                            {country.name}
                          </span>
                          <Crosshair className="h-3 w-3 shrink-0 text-[#657084] opacity-0 transition-opacity group-hover:opacity-100 group-hover:text-[#E8B85C]" />
                        </button>
                        <div className="flex shrink-0 items-center gap-1.5 text-[10px] text-[#7E899D]">
                          <span className="truncate max-w-[90px]">{country.language}</span>
                          <span>·</span>
                          <span className="font-mono">{country.alpha2}</span>
                        </div>
                      </div>
                      <div className="mt-1.5 flex items-center gap-1.5">
                        <input
                          type="text"
                          value={value}
                          onChange={(e) => onSetCountryWord(country.id, e.target.value)}
                          onFocus={() => onFocusCountry(country)}
                          className={`min-w-0 flex-1 rounded-md border px-2.5 py-1.5 text-xs focus:outline-none ${
                            isEdited
                              ? 'border-[#E8B85C]/45 bg-[#080B12] text-[#F5EFE2] focus:border-[#E8B85C]'
                              : 'border-white/[0.08] bg-[#080B12]/70 text-[#DCE1EA] focus:border-[#E8B85C]/70'
                          }`}
                          aria-label={`Custom text for ${country.name}`}
                        />
                        {isEdited && (
                          <button
                            type="button"
                            onClick={() => onResetCountryWord(country.id)}
                            className="flex h-[30px] w-[30px] shrink-0 items-center justify-center rounded-md border border-white/10 text-[#8B95A7] hover:bg-white/10 hover:text-[#F2EFE9]"
                            title="Reset to default"
                            aria-label={`Reset ${country.name}`}
                          >
                            <RotateCcw className="h-3 w-3" />
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {activeTab === 'style' && (
          <div className="flex flex-col gap-6">
            {/* Palette themes */}
            <section>
              <h2 className="text-xs font-semibold text-[#F2EFE9]">Color palette</h2>
              <div className="mt-3 grid grid-cols-2 gap-2">
                {THEME_LIST.map((t) => {
                  const active = settings.themeId === t.id;
                  return (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => onUpdateSettings({ themeId: t.id as ThemeId })}
                      className={`flex flex-col gap-2 rounded-lg border p-2.5 text-left transition-colors focus-visible:outline-2 focus-visible:outline-[#E8B85C] ${
                        active
                          ? 'border-[#E8B85C]/65 bg-[#E8B85C]/10'
                          : 'border-white/[0.07] bg-white/[0.02] hover:border-white/18'
                      }`}
                    >
                      <div className="flex h-4 w-full overflow-hidden rounded">
                        <span className="flex-1" style={{ backgroundColor: t.swatch[0] }} />
                        <span className="flex-1" style={{ backgroundColor: t.swatch[1] }} />
                        <span className="flex-1" style={{ backgroundColor: t.swatch[2] }} />
                      </div>
                      <span className="truncate text-[11px] font-medium text-[#E6EBF2]">
                        {t.name}
                      </span>
                    </button>
                  );
                })}
              </div>
            </section>

            {/* Geometry & Motion sliders */}
            <section className="flex flex-col gap-4 border-t border-white/[0.07] pt-5">
              <h2 className="text-xs font-semibold text-[#F2EFE9]">Typography & orbit</h2>

              <SliderField
                label={settings.layoutMode === 'grid' ? 'Character density' : 'Text density'}
                value={settings.density}
                min={0.65}
                max={1.6}
                step={0.05}
                display={`${Math.round(settings.density * 100)}%`}
                onChange={(density) => onUpdateSettings({ density })}
              />

              <SliderField
                label="Text size"
                value={settings.fontScale}
                min={0.55}
                max={1.4}
                step={0.05}
                display={`${Math.round(settings.fontScale * 100)}%`}
                onChange={(fontScale) => onUpdateSettings({ fontScale })}
              />

              <SliderField
                label="Orbit speed"
                value={settings.orbitSpeed}
                min={-2.5}
                max={2.5}
                step={0.1}
                display={`${settings.orbitSpeed.toFixed(1)}×`}
                onChange={(orbitSpeed) => onUpdateSettings({ orbitSpeed })}
              />

              <SliderField
                label="Axial tilt"
                value={settings.tilt}
                min={-28}
                max={28}
                step={1}
                display={`${settings.tilt > 0 ? '+' : ''}${settings.tilt}°`}
                onChange={(tilt) => onUpdateSettings({ tilt })}
              />
            </section>

            {/* Layer toggles */}
            <section className="flex flex-col gap-3 border-t border-white/[0.07] pt-5">
              <h2 className="text-xs font-semibold text-[#F2EFE9]">Layers</h2>

              <ToggleRow
                label="Color by region"
                checked={settings.useRegionColors}
                onChange={(useRegionColors) => onUpdateSettings({ useRegionColors })}
              />
              <ToggleRow
                label="Country borders"
                checked={settings.showBorders}
                onChange={(showBorders) => onUpdateSettings({ showBorders })}
              />
              <ToggleRow
                label="Latitude & longitude grid"
                checked={settings.showGraticule}
                onChange={(showGraticule) => onUpdateSettings({ showGraticule })}
              />
              <ToggleRow
                label="Ocean dots"
                checked={settings.showOcean}
                onChange={(showOcean) => onUpdateSettings({ showOcean })}
              />
              <ToggleRow
                label="Back hemisphere ghost"
                checked={settings.showBackside}
                onChange={(showBackside) => onUpdateSettings({ showBackside })}
              />
              <ToggleRow
                label="Atmosphere glow"
                checked={settings.showRimGlow}
                onChange={(showRimGlow) => onUpdateSettings({ showRimGlow })}
              />
              <ToggleRow
                label="Starfield backdrop"
                checked={settings.showStarfield}
                onChange={(showStarfield) => onUpdateSettings({ showStarfield })}
              />
            </section>
          </div>
        )}
      </div>
    </aside>
  );
}

function SliderField({
  label,
  value,
  min,
  max,
  step,
  display,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  display: string;
  onChange: (value: number) => void;
}) {
  return (
    <div>
      <div className="mb-1 flex items-center justify-between text-xs">
        <span className="text-[#C8CEDA]">{label}</span>
        <span className="font-mono text-[11px] text-[#9BA5B7] tabular-nums">{display}</span>
      </div>
      <input
        type="range"
        className="studio-slider"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(parseFloat(e.target.value))}
      />
    </div>
  );
}

function ToggleRow({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label className="flex cursor-pointer items-center justify-between">
      <span className="text-xs text-[#C8CEDA]">{label}</span>
      <ToggleSwitch checked={checked} onChange={onChange} />
    </label>
  );
}

function ToggleSwitch({
  checked,
  onChange,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={() => onChange(!checked)}
      className={`relative h-5 w-9 shrink-0 rounded-full transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#E8B85C] ${
        checked ? 'bg-[#E8B85C]' : 'bg-white/14'
      }`}
    >
      <span
        className={`absolute top-0.5 left-0.5 h-4 w-4 rounded-full bg-[#080B12] transition-transform duration-150 ${
          checked ? 'translate-x-4' : 'translate-x-0'
        }`}
      />
    </button>
  );
}
