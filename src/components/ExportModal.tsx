import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, Copy, Download, Film, MapPin, Search, X } from 'lucide-react';
import { buildPlainTextMap, renderAsciiMap, type CameraState } from '../engine/renderer';
import type { WorldDataset } from '../engine/worldData';
import type { ExportOptions, RenderSettings, ThemePalette } from '../types';
import type { GlobeCanvasHandle } from './GlobeCanvas';

interface ExportModalProps {
  isOpen: boolean;
  onClose: () => void;
  globeRef: React.RefObject<GlobeCanvasHandle | null>;
  dataset: WorldDataset;
  theme: ThemePalette;
  settings: RenderSettings;
  presetLabel: string;
  selectedCountryId?: string | null;
  getWordForCountryId: (id: string) => string;
}

const ASPECT_DIMENSIONS: Record<ExportOptions['aspect'], { w: number; h: number; label: string }> = {
  square: { w: 1200, h: 1200, label: 'Square 1:1' },
  landscape: { w: 1600, h: 900, label: 'Wide 16:9' },
  portrait: { w: 1080, h: 1350, label: 'Portrait 4:5' },
};

function triggerDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function ExportModal({
  isOpen,
  onClose,
  globeRef,
  dataset,
  theme,
  settings,
  presetLabel,
  selectedCountryId,
  getWordForCountryId,
}: ExportModalProps) {
  const [options, setOptions] = useState<ExportOptions>({
    format: 'png',
    scale: 2,
    transparentBg: false,
    includeCaption: true,
    captionTitle: presetLabel,
    captionSubtitle: 'Across 177 countries in their own languages',
    aspect: settings.projection === 'flat' ? 'landscape' : 'square',
  });
  const [startCountryId, setStartCountryId] = useState<string>(selectedCountryId ?? '');
  const [videoDurationSec, setVideoDurationSec] = useState<6 | 8 | 12>(8);
  const [countrySearch, setCountrySearch] = useState('');
  const [pickerOpen, setPickerOpen] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [recordProgress, setRecordProgress] = useState(0);
  const [copiedText, setCopiedText] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const previewCanvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    if (isOpen) {
      setOptions((prev) => ({
        ...prev,
        captionTitle: presetLabel,
        aspect: settings.projection === 'flat' ? 'landscape' : prev.aspect,
      }));
      setStartCountryId(selectedCountryId ?? '');
      setCountrySearch('');
      setPickerOpen(false);
      setStatusMessage(null);
      setRecordProgress(0);
    }
  }, [isOpen, presetLabel, settings.projection, selectedCountryId]);

  const startCountryInfo = useMemo(() => {
    if (!startCountryId) return null;
    for (let i = 0; i < dataset.countriesByIndex.length; i++) {
      if (dataset.countriesByIndex[i].id === startCountryId) {
        return { country: dataset.countriesByIndex[i], index: i + 1 };
      }
    }
    return null;
  }, [startCountryId, dataset.countriesByIndex]);

  const matchingStartCountries = useMemo(() => {
    const q = countrySearch.trim().toLowerCase();
    const list = dataset.countries.filter((c) => {
      if (!q) return true;
      return (
        c.name.toLowerCase().includes(q) ||
        c.nativeName.toLowerCase().includes(q) ||
        c.language.toLowerCase().includes(q) ||
        c.alpha2.toLowerCase().includes(q)
      );
    });
    return q ? list.slice(0, 24) : list.slice(0, 40);
  }, [dataset.countries, countrySearch]);

  const [textOutput, setTextOutput] = useState('');
  useEffect(() => {
    if (isOpen) {
      setTextOutput(buildPlainTextMap(dataset, settings, getWordForCountryId, 96));
    }
  }, [isOpen, dataset, settings, getWordForCountryId]);

  const dim = ASPECT_DIMENSIONS[options.aspect];
  const outputWidth = dim.w * options.scale;
  const outputHeight = dim.h * options.scale;

  // Render live export preview
  useEffect(() => {
    if (!isOpen) return;
    const canvas = previewCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const previewScale = Math.min(480 / dim.w, 320 / dim.h);
    const pw = Math.round(dim.w * previewScale);
    const ph = Math.round(dim.h * previewScale);
    canvas.width = pw * 2;
    canvas.height = ph * 2;
    canvas.style.width = `${pw}px`;
    canvas.style.height = `${ph}px`;

    const isVideoWithStart = options.format === 'webm' && startCountryInfo !== null;
    const baseCam: CameraState = globeRef.current?.getCamera() ?? { yaw: 18, pitch: 22, zoom: 1 };
    const cam: CameraState = isVideoWithStart
      ? {
          yaw: startCountryInfo.country.centroid[0],
          pitch: Math.max(-55, Math.min(55, startCountryInfo.country.centroid[1])),
          zoom: Math.max(1, baseCam.zoom),
        }
      : baseCam;
    const showPopups = (settings.displayMode || 'both') !== 'country';
    const previewPopups =
      !showPopups
        ? []
        : isVideoWithStart
          ? [
              {
                countryIndex: startCountryInfo.index,
                slot: 0 as const,
                opacity: 1,
                scale: 1,
                isPinned: true,
              },
            ]
          : globeRef.current?.getActivePopups() || [];

    ctx.setTransform(2, 0, 0, 2, 0, 0);
    renderAsciiMap(
      ctx,
      pw,
      ph,
      dataset,
      theme,
      options.format === 'webm' ? { ...settings, projection: 'globe' } : settings,
      cam,
      getWordForCountryId,
      0,
      isVideoWithStart ? startCountryInfo.index : 0,
      {
        transparentBg: options.transparentBg,
        activePopups: previewPopups,
        caption: options.includeCaption
          ? { title: options.captionTitle, subtitle: options.captionSubtitle }
          : undefined,
      },
    );
  }, [
    isOpen,
    dim.w,
    dim.h,
    options.transparentBg,
    options.includeCaption,
    options.captionTitle,
    options.captionSubtitle,
    options.format,
    startCountryInfo,
    dataset,
    theme,
    settings,
    getWordForCountryId,
    globeRef,
  ]);

  if (!isOpen) return null;

  const slug = (options.captionTitle || 'worldword-globe')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '') || 'worldword-globe';

  const handleExport = async () => {
    const handle = globeRef.current;
    if (!handle) return;

    const renderOpts = {
      transparentBg: options.transparentBg,
      caption: options.includeCaption
        ? { title: options.captionTitle, subtitle: options.captionSubtitle }
        : undefined,
    };

    setIsExporting(true);
    setStatusMessage(null);
    try {
      if (options.format === 'png') {
        const blob = await handle.renderToBlob(outputWidth, outputHeight, renderOpts);
        if (blob) {
          triggerDownload(blob, `${slug}-${outputWidth}x${outputHeight}.png`);
          setStatusMessage('PNG image saved.');
        } else {
          setStatusMessage('Could not generate image. Try a smaller scale.');
        }
      } else if (options.format === 'svg') {
        const svg = handle.buildSvg(dim.w, dim.h, renderOpts);
        const blob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' });
        triggerDownload(blob, `${slug}.svg`);
        setStatusMessage('Vector SVG saved.');
      } else if (options.format === 'webm') {
        const videoW = options.aspect === 'landscape' ? 1280 : 960;
        const videoH = Math.round((videoW * dim.h) / dim.w);
        setRecordProgress(0.01);
        const blob = await handle.recordOrbitWebm(
          videoW,
          videoH,
          videoDurationSec * 1000,
          { ...renderOpts, transparentBg: false },
          (p) => setRecordProgress(p),
          startCountryId || null,
        );
        if (blob) {
          const startSlug = startCountryInfo
            ? `-${startCountryInfo.country.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`
            : '';
          triggerDownload(blob, `${slug}${startSlug}-orbit.webm`);
          setStatusMessage(
            startCountryInfo
              ? `Orbit video saved starting from ${startCountryInfo.country.name}.`
              : '360° orbit video saved.',
          );
        } else {
          setStatusMessage('Video recording is not supported in this browser. Try PNG or SVG.');
        }
      }
    } finally {
      setIsExporting(false);
      setRecordProgress(0);
    }
  };

  const handleCopyText = async () => {
    try {
      await navigator.clipboard.writeText(textOutput);
      setCopiedText(true);
      setTimeout(() => setCopiedText(false), 1800);
    } catch {
      setStatusMessage('Clipboard access was blocked by the browser.');
    }
  };

  const handleDownloadTxt = () => {
    const blob = new Blob([textOutput], { type: 'text/plain;charset=utf-8' });
    triggerDownload(blob, `${slug}.txt`);
    setStatusMessage('Plain-text map saved.');
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/72 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="export-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget && !isExporting) onClose();
      }}
    >
      <div className="flex max-h-[92vh] w-full max-w-[780px] flex-col overflow-hidden rounded-2xl border border-white/10 bg-[#0D121B] text-[#F2EFE9] shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-white/[0.08] px-6 py-4">
          <h2
            id="export-modal-title"
            className="text-lg font-semibold tracking-tight"
            style={{ fontFamily: 'var(--font-display)' }}
          >
            Export Map
          </h2>
          <button
            type="button"
            onClick={onClose}
            disabled={isExporting}
            className="flex h-8 w-8 items-center justify-center rounded-lg text-[#8B95A7] transition-colors hover:bg-white/10 hover:text-[#F2EFE9] disabled:opacity-40"
            aria-label="Close export modal"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="thin-scroll grid flex-1 grid-cols-1 gap-6 overflow-y-auto p-6 md:grid-cols-[1.15fr_1fr]">
          {/* Preview pane */}
          <div className="flex flex-col items-center justify-center rounded-xl border border-white/[0.07] bg-[#070A10] p-4">
            <div
              className="overflow-hidden rounded-lg border border-white/10"
              style={{
                backgroundImage: options.transparentBg
                  ? 'linear-gradient(45deg, #1a202c 25%, transparent 25%), linear-gradient(-45deg, #1a202c 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #1a202c 75%), linear-gradient(-45deg, transparent 75%, #1a202c 75%)'
                  : undefined,
                backgroundSize: '16px 16px',
                backgroundPosition: '0 0, 0 8px, 8px -8px, -8px 0px',
              }}
            >
              <canvas ref={previewCanvasRef} className="block" />
            </div>
            <p className="mt-3 font-mono text-[11px] text-[#8B95A7] tabular-nums">
              {options.format === 'png'
                ? `${outputWidth} × ${outputHeight} px · PNG`
                : options.format === 'svg'
                  ? `${dim.w} × ${dim.h} · Scalable Vector`
                  : startCountryInfo
                    ? `${videoDurationSec}s orbit · Starts at ${startCountryInfo.country.name} · WebM`
                    : `${videoDurationSec}s seamless 360° orbit · WebM`}
            </p>
          </div>

          {/* Controls */}
          <div className="flex flex-col gap-5">
            {/* Format selector */}
            <div>
              <label className="text-xs font-semibold text-[#F2EFE9]">Format</label>
              <div className="mt-2 grid grid-cols-3 gap-1 rounded-lg bg-[#080B12] p-1">
                {(
                  [
                    { id: 'png', label: 'PNG Image' },
                    { id: 'svg', label: 'SVG Vector' },
                    { id: 'webm', label: 'Orbit Video' },
                  ] as const
                ).map((fmt) => (
                  <button
                    key={fmt.id}
                    type="button"
                    onClick={() => setOptions((p) => ({ ...p, format: fmt.id }))}
                    className={`rounded-md px-2 py-1.5 text-xs font-medium whitespace-nowrap transition-colors ${
                      options.format === fmt.id
                        ? 'bg-[#172030] text-[#F5EFE2]'
                        : 'text-[#8B95A7] hover:text-[#F2EFE9]'
                    }`}
                  >
                    {fmt.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Aspect Ratio */}
            <div>
              <label className="text-xs font-semibold text-[#F2EFE9]">Frame ratio</label>
              <div className="mt-2 grid grid-cols-3 gap-1 rounded-lg bg-[#080B12] p-1">
                {(['square', 'landscape', 'portrait'] as const).map((aspect) => (
                  <button
                    key={aspect}
                    type="button"
                    onClick={() => setOptions((p) => ({ ...p, aspect }))}
                    className={`rounded-md px-2 py-1.5 text-[11px] font-medium whitespace-nowrap transition-colors ${
                      options.aspect === aspect
                        ? 'bg-[#172030] text-[#F5EFE2]'
                        : 'text-[#8B95A7] hover:text-[#F2EFE9]'
                    }`}
                  >
                    {ASPECT_DIMENSIONS[aspect].label}
                  </button>
                ))}
              </div>
            </div>

            {/* Scale (PNG only) */}
            {options.format === 'png' && (
              <div>
                <label className="text-xs font-semibold text-[#F2EFE9]">Resolution scale</label>
                <div className="mt-2 grid grid-cols-3 gap-1 rounded-lg bg-[#080B12] p-1">
                  {([1, 2, 3] as const).map((sc) => (
                    <button
                      key={sc}
                      type="button"
                      onClick={() => setOptions((p) => ({ ...p, scale: sc }))}
                      className={`rounded-md py-1.5 font-mono text-xs transition-colors ${
                        options.scale === sc
                          ? 'bg-[#172030] text-[#F5EFE2]'
                          : 'text-[#8B95A7] hover:text-[#F2EFE9]'
                      }`}
                    >
                      {sc}×
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* Video start country & duration (Orbit Video only) */}
            {options.format === 'webm' && (
              <div className="flex flex-col gap-3 rounded-xl border border-white/[0.08] bg-[#080B12]/70 p-3">
                <div className="relative">
                  <div className="flex items-center justify-between">
                    <label className="text-xs font-semibold text-[#F2EFE9]">Start country</label>
                    {startCountryInfo && (
                      <button
                        type="button"
                        onClick={() => {
                          setStartCountryId('');
                          setCountrySearch('');
                          setPickerOpen(false);
                        }}
                        className="text-[11px] text-[#8B95A7] hover:text-[#F2EFE9]"
                      >
                        Use current view
                      </button>
                    )}
                  </div>

                  <button
                    type="button"
                    onClick={() => setPickerOpen((o) => !o)}
                    className="mt-1.5 flex w-full items-center justify-between gap-2 rounded-lg border border-white/10 bg-[#0D121B] px-3 py-2 text-left text-xs text-[#F5EFE2] transition-colors hover:border-[#E8B85C]/50 focus-visible:outline-2 focus-visible:outline-[#E8B85C]"
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <MapPin className="h-3.5 w-3.5 shrink-0 text-[#E8B85C]" />
                      <span className="truncate">
                        {startCountryInfo
                          ? `${startCountryInfo.country.name} · ${startCountryInfo.country.language}`
                          : 'Current camera view'}
                      </span>
                    </span>
                    <span className="shrink-0 font-mono text-[10px] text-[#8B95A7]">
                      {startCountryInfo ? startCountryInfo.country.alpha2 : 'Pick'}
                    </span>
                  </button>

                  {pickerOpen && (
                    <div className="mt-1.5 rounded-lg border border-white/12 bg-[#0A0F18] p-2 shadow-xl">
                      <div className="relative">
                        <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-[#6B768A]" />
                        <input
                          type="text"
                          value={countrySearch}
                          onChange={(e) => setCountrySearch(e.target.value)}
                          placeholder="Search country (e.g. Thailand, Japan)..."
                          autoFocus
                          className="w-full rounded-md border border-white/10 bg-[#06090F] py-1.5 pr-7 pl-8 text-xs text-[#F5EFE2] placeholder-[#657084] focus:border-[#E8B85C] focus:outline-none"
                        />
                        {countrySearch && (
                          <button
                            type="button"
                            onClick={() => setCountrySearch('')}
                            className="absolute top-1/2 right-2 -translate-y-1/2 text-[#6B768A] hover:text-[#F2EFE9]"
                            aria-label="Clear country search"
                          >
                            <X className="h-3 w-3" />
                          </button>
                        )}
                      </div>
                      <div className="thin-scroll mt-1.5 max-h-40 overflow-y-auto">
                        <button
                          type="button"
                          onClick={() => {
                            setStartCountryId('');
                            setPickerOpen(false);
                          }}
                          className={`flex w-full items-center justify-between rounded-md px-2.5 py-1.5 text-left text-xs transition-colors ${
                            !startCountryId
                              ? 'bg-[#E8B85C]/15 text-[#F5EFE2]'
                              : 'text-[#9BA5B7] hover:bg-white/[0.06]'
                          }`}
                        >
                          <span>Current camera view</span>
                        </button>
                        {matchingStartCountries.map((c) => (
                          <button
                            key={c.id}
                            type="button"
                            onClick={() => {
                              setStartCountryId(c.id);
                              setPickerOpen(false);
                            }}
                            className={`flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-left text-xs transition-colors ${
                              startCountryId === c.id
                                ? 'bg-[#E8B85C]/15 text-[#F5EFE2]'
                                : 'text-[#C8CEDA] hover:bg-white/[0.06]'
                            }`}
                          >
                            <span className="truncate">{c.name}</span>
                            <span className="shrink-0 text-[10px] text-[#7E899D]">
                              {c.language} · {c.alpha2}
                            </span>
                          </button>
                        ))}
                        {matchingStartCountries.length === 0 && (
                          <p className="py-3 text-center text-[11px] text-[#7E899D]">
                            No countries match.
                          </p>
                        )}
                      </div>
                    </div>
                  )}
                  <p className="mt-1.5 text-[11px] leading-relaxed text-[#7E899D]">
                    Opens on this country, then orbits 360° around the globe showing other languages.
                  </p>
                </div>

                <div>
                  <label className="text-[11px] font-medium text-[#C8CEDA]">Video duration</label>
                  <div className="mt-1.5 grid grid-cols-3 gap-1 rounded-lg bg-[#0D121B] p-1">
                    {([6, 8, 12] as const).map((sec) => (
                      <button
                        key={sec}
                        type="button"
                        onClick={() => setVideoDurationSec(sec)}
                        className={`rounded-md py-1 font-mono text-xs transition-colors ${
                          videoDurationSec === sec
                            ? 'bg-[#172030] text-[#F5EFE2]'
                            : 'text-[#8B95A7] hover:text-[#F2EFE9]'
                        }`}
                      >
                        {sec}s
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            )}

            {/* Background transparency (PNG/SVG) */}
            {options.format !== 'webm' && (
              <label className="flex cursor-pointer items-center justify-between text-xs text-[#C8CEDA]">
                <span>Transparent background</span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={options.transparentBg}
                  onClick={() => setOptions((p) => ({ ...p, transparentBg: !p.transparentBg }))}
                  className={`relative h-5 w-9 rounded-full transition-colors ${
                    options.transparentBg ? 'bg-[#E8B85C]' : 'bg-white/14'
                  }`}
                >
                  <span
                    className={`absolute top-0.5 left-0.5 h-4 w-4 rounded-full bg-[#080B12] transition-transform ${
                      options.transparentBg ? 'translate-x-4' : 'translate-x-0'
                    }`}
                  />
                </button>
              </label>
            )}

            {/* Caption */}
            <div className="flex flex-col gap-2.5 border-t border-white/[0.07] pt-4">
              <label className="flex cursor-pointer items-center justify-between text-xs text-[#C8CEDA]">
                <span>Include poster caption</span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={options.includeCaption}
                  onClick={() => setOptions((p) => ({ ...p, includeCaption: !p.includeCaption }))}
                  className={`relative h-5 w-9 rounded-full transition-colors ${
                    options.includeCaption ? 'bg-[#E8B85C]' : 'bg-white/14'
                  }`}
                >
                  <span
                    className={`absolute top-0.5 left-0.5 h-4 w-4 rounded-full bg-[#080B12] transition-transform ${
                      options.includeCaption ? 'translate-x-4' : 'translate-x-0'
                    }`}
                  />
                </button>
              </label>
              {options.includeCaption && (
                <>
                  <input
                    type="text"
                    value={options.captionTitle}
                    onChange={(e) => setOptions((p) => ({ ...p, captionTitle: e.target.value }))}
                    placeholder="Title caption"
                    className="rounded-lg border border-white/10 bg-[#080B12] px-3 py-2 text-xs text-[#F5EFE2] placeholder-[#657084] focus:border-[#E8B85C] focus:outline-none"
                  />
                  <input
                    type="text"
                    value={options.captionSubtitle}
                    onChange={(e) => setOptions((p) => ({ ...p, captionSubtitle: e.target.value }))}
                    placeholder="Subtitle (optional)"
                    className="rounded-lg border border-white/10 bg-[#080B12] px-3 py-2 text-xs text-[#F5EFE2] placeholder-[#657084] focus:border-[#E8B85C] focus:outline-none"
                  />
                </>
              )}
            </div>

            {/* Plain-text secondary actions */}
            <div className="flex items-center gap-2 border-t border-white/[0.07] pt-4">
              <button
                type="button"
                onClick={handleCopyText}
                className="flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.03] px-3 py-2 text-xs font-medium text-[#DCE1EA] transition-colors hover:bg-white/[0.07]"
              >
                {copiedText ? <Check className="h-3.5 w-3.5 text-[#72F2A0]" /> : <Copy className="h-3.5 w-3.5" />}
                <span>{copiedText ? 'Copied text' : 'Copy ASCII'}</span>
              </button>
              <button
                type="button"
                onClick={handleDownloadTxt}
                className="flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.03] px-3 py-2 text-xs font-medium text-[#DCE1EA] transition-colors hover:bg-white/[0.07]"
              >
                <Download className="h-3.5 w-3.5" />
                <span>Save .txt</span>
              </button>
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between gap-4 border-t border-white/[0.08] px-6 py-4">
          <div className="min-w-0 text-xs text-[#9BA5B7]">
            {isExporting && options.format === 'webm' ? (
              <div className="flex items-center gap-3">
                <span>Recording orbit</span>
                <div className="h-1.5 w-28 overflow-hidden rounded-full bg-white/10">
                  <div
                    className="h-full bg-[#E8B85C] transition-all duration-100"
                    style={{ width: `${Math.round(recordProgress * 100)}%` }}
                  />
                </div>
                <span className="font-mono tabular-nums">{Math.round(recordProgress * 100)}%</span>
              </div>
            ) : (
              statusMessage || 'Rendered directly from your current view.'
            )}
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              disabled={isExporting}
              className="rounded-lg px-4 py-2 text-xs font-medium text-[#C8CEDA] transition-colors hover:bg-white/10 disabled:opacity-40"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleExport}
              disabled={isExporting}
              className="flex items-center gap-2 rounded-lg bg-[#E8B85C] px-4 py-2 text-xs font-semibold text-[#0A0E16] whitespace-nowrap transition-colors hover:bg-[#F1C974] disabled:opacity-50"
            >
              {options.format === 'webm' ? (
                <Film className="h-3.5 w-3.5" />
              ) : (
                <Download className="h-3.5 w-3.5" />
              )}
              <span>
                {isExporting
                  ? 'Exporting...'
                  : options.format === 'png'
                    ? 'Download PNG'
                    : options.format === 'svg'
                      ? 'Download SVG'
                      : 'Record 360° Video'}
              </span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
