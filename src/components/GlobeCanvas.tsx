import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type WheelEvent as ReactWheelEvent,
} from 'react';
import { Globe, Map as MapIcon, Minus, Pause, Play, Plus, RotateCcw } from 'lucide-react';
import {
  buildAsciiSvg,
  hitTestCountry,
  renderAsciiMap,
  type CameraState,
  type RenderOptions,
} from '../engine/renderer';
import type { WorldDataset } from '../engine/worldData';
import type {
  ActiveWordPopup,
  CountryFeatureInfo,
  RenderSettings,
  ThemePalette,
} from '../types';

export interface GlobeCanvasHandle {
  flyTo: (lon: number, lat: number, targetZoom?: number) => void;
  resetView: () => void;
  getCamera: () => CameraState;
  getActivePopups: () => ActiveWordPopup[];
  renderToBlob: (
    width: number,
    height: number,
    options?: RenderOptions,
  ) => Promise<Blob | null>;
  buildSvg: (width: number, height: number, options?: RenderOptions) => string;
  recordOrbitWebm: (
    width: number,
    height: number,
    durationMs: number,
    options: RenderOptions | undefined,
    onProgress: (ratio: number) => void,
    startCountryId?: string | null,
  ) => Promise<Blob | null>;
}

interface GlobeCanvasProps {
  dataset: WorldDataset;
  theme: ThemePalette;
  settings: RenderSettings;
  presetLabel: string;
  getWordForCountryId: (id: string) => string;
  selectedCountryId: string | null;
  onSelectCountry: (country: CountryFeatureInfo | null) => void;
  onToggleOrbit: () => void;
  onToggleProjection: () => void;
}

const DEFAULT_CAMERA: CameraState = {
  yaw: 18,
  pitch: 22,
  zoom: 1,
};

function shortestAngleDelta(from: number, to: number): number {
  let delta = ((to - from + 540) % 360) - 180;
  if (delta < -180) delta += 360;
  return delta;
}

function formatCoord(val: number, pos: string, neg: string): string {
  const abs = Math.abs(val).toFixed(1).padStart(5, ' ');
  return `${abs}° ${val >= 0 ? pos : neg}`;
}

interface PopupSlotRuntime {
  slot: 0 | 1 | 2;
  countryIndex: number; // 0 = empty
  phase: 'idle' | 'entering' | 'holding' | 'exiting';
  opacity: number;
  scale: number;
  timer: number; // seconds left in current phase
  isPinned: boolean;
}

const DEG2RAD = Math.PI / 180;

function getCountryDepthZ(
  vec: [number, number, number],
  cam: CameraState,
): number {
  const yawRad = cam.yaw * DEG2RAD;
  const pitchRad = cam.pitch * DEG2RAD;
  const cyaw = Math.cos(yawRad);
  const syaw = Math.sin(yawRad);
  const cpitch = Math.cos(pitchRad);
  const spitch = Math.sin(pitchRad);
  const z1 = vec[0] * syaw + vec[2] * cyaw;
  return vec[1] * spitch + z1 * cpitch;
}

function pickRandomCenterCountry(
  dataset: WorldDataset,
  cam: CameraState,
  isFlat: boolean,
  getWordForCountryId: (id: string) => string,
  slots: PopupSlotRuntime[],
  recentIndices: number[],
  strictCenter: boolean,
): number {
  const usedIds = new Set(slots.filter((s) => s.countryIndex > 0).map((s) => s.countryIndex));
  const usedWords = new Set<string>();
  for (const s of slots) {
    if (s.countryIndex > 0) {
      const c = dataset.countriesByIndex[s.countryIndex - 1];
      if (c) usedWords.add(getWordForCountryId(c.id).trim().toLowerCase());
    }
  }
  const recentSet = new Set(recentIndices);

  const buildCandidates = (minZ: number, allowRecent: boolean, allowDupWord: boolean) => {
    const list: number[] = [];
    for (let i = 0; i < dataset.countriesByIndex.length; i++) {
      const idx = i + 1;
      if (usedIds.has(idx)) continue;
      if (!allowRecent && recentSet.has(idx)) continue;
      const c = dataset.countriesByIndex[i];
      if (!allowDupWord && usedWords.has(getWordForCountryId(c.id).trim().toLowerCase())) {
        continue;
      }
      if (isFlat) {
        list.push(idx);
      } else {
        const z = getCountryDepthZ(dataset.centroidVecs[i], cam);
        if (z >= minZ) list.push(idx);
      }
    }
    return list;
  };

  let pool = buildCandidates(strictCenter ? 0.68 : 0.45, false, false);
  if (pool.length === 0) pool = buildCandidates(strictCenter ? 0.5 : 0.28, false, false);
  if (pool.length === 0) pool = buildCandidates(0.2, true, false);
  if (pool.length === 0) pool = buildCandidates(0.12, true, true);
  if (pool.length === 0) return 0;

  // Slightly favor featured diverse nations when pool is large
  const featuredPool = pool.filter((idx) => dataset.countriesByIndex[idx - 1]?.featured);
  const chosenPool = featuredPool.length > 0 && Math.random() < 0.62 ? featuredPool : pool;
  return chosenPool[Math.floor(Math.random() * chosenPool.length)];
}

function stepPopupSlots(
  slots: PopupSlotRuntime[],
  recentIndices: number[],
  dt: number,
  dataset: WorldDataset,
  cam: CameraState,
  isFlat: boolean,
  getWordForCountryId: (id: string) => string,
  pinnedIndex: number,
  holdRange: [number, number] = [3.4, 4.9],
) {
  // Handle manual selection pinned cleanly in Slot 0
  const hero = slots[0];
  if (pinnedIndex > 0) {
    if (hero.countryIndex !== pinnedIndex || !hero.isPinned) {
      hero.countryIndex = pinnedIndex;
      hero.phase = 'entering';
      hero.isPinned = true;
      hero.opacity = Math.max(0.2, hero.opacity);
      hero.scale = 0.94;
      hero.timer = 999;
      // Clear any secondary slot showing the same country
      for (let i = 1; i < slots.length; i++) {
        if (slots[i].countryIndex === pinnedIndex && slots[i].phase !== 'exiting') {
          slots[i].phase = 'exiting';
          slots[i].timer = 0.4;
        }
      }
    }
  } else if (hero.isPinned) {
    hero.isPinned = false;
    hero.phase = 'holding';
    hero.timer = holdRange[0] * 0.45;
  }

  for (const s of slots) {
    if (s.phase === 'idle') {
      s.opacity = 0;
      s.scale = 0.92;
      s.timer -= dt;
      if (s.timer <= 0) {
        const picked = pickRandomCenterCountry(
          dataset,
          cam,
          isFlat,
          getWordForCountryId,
          slots,
          recentIndices,
          s.slot === 0,
        );
        if (picked > 0) {
          s.countryIndex = picked;
          s.phase = 'entering';
          s.isPinned = false;
          s.opacity = 0;
          s.scale = 0.93;
          const span = Math.max(0.3, holdRange[1] - holdRange[0]);
          s.timer = s.slot === 0 ? holdRange[0] + Math.random() * span : holdRange[0] * 0.85 + Math.random() * span;
          recentIndices.push(picked);
          if (recentIndices.length > 16) recentIndices.shift();
        } else {
          s.timer = 0.35;
        }
      }
      continue;
    }

    if (s.phase === 'entering') {
      s.opacity = Math.min(1, s.opacity + dt * 2.5);
      s.scale = Math.min(1, s.scale + dt * 0.22);
      if (s.opacity >= 1) {
        s.scale = 1;
        s.phase = 'holding';
      }
      continue;
    }

    if (s.phase === 'holding') {
      s.opacity = 1;
      s.scale = 1;
      if (s.isPinned) continue;

      s.timer -= dt;
      // Gently exit if orbited near the horizon limb
      const vec = dataset.centroidVecs[s.countryIndex - 1];
      const z = !isFlat && vec ? getCountryDepthZ(vec, cam) : 1;
      if (s.timer <= 0 || z < 0.14) {
        s.phase = 'exiting';
      }
      continue;
    }

    if (s.phase === 'exiting') {
      s.opacity = Math.max(0, s.opacity - dt * 1.9);
      s.scale = Math.max(0.94, s.scale - dt * 0.12);
      if (s.opacity <= 0) {
        s.countryIndex = 0;
        s.isPinned = false;
        s.phase = 'idle';
        s.timer = s.slot === 0 ? 0.25 + Math.random() * 0.35 : 0.7 + Math.random() * 0.9;
      }
    }
  }
}

function serializePopups(slots: PopupSlotRuntime[]): ActiveWordPopup[] {
  const out: ActiveWordPopup[] = [];
  for (const s of slots) {
    if (s.countryIndex > 0 && s.opacity > 0.01) {
      out.push({
        countryIndex: s.countryIndex,
        slot: s.slot,
        opacity: s.opacity,
        scale: s.scale,
        isPinned: s.isPinned,
      });
    }
  }
  return out;
}

export const GlobeCanvas = forwardRef<GlobeCanvasHandle, GlobeCanvasProps>(
  function GlobeCanvas(
    {
      dataset,
      theme,
      settings,
      presetLabel,
      getWordForCountryId,
      selectedCountryId,
      onSelectCountry,
      onToggleOrbit,
      onToggleProjection,
    },
    ref,
  ) {
    const containerRef = useRef<HTMLDivElement>(null);
    const canvasRef = useRef<HTMLCanvasElement>(null);

    const cameraRef = useRef<CameraState>({ ...DEFAULT_CAMERA });
    const velRef = useRef<{ yaw: number; pitch: number }>({ yaw: 0, pitch: 0 });
    const flyTargetRef = useRef<{ yaw: number; pitch: number; zoom?: number } | null>(null);
    const isDraggingRef = useRef(false);
    const dragStartRef = useRef<{ x: number; y: number; moved: boolean }>({
      x: 0,
      y: 0,
      moved: false,
    });
    const lastPointerRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
    const hoveredIdxRef = useRef<number>(0);

    const popupSlotsRef = useRef<PopupSlotRuntime[]>([
      { slot: 0, countryIndex: 0, phase: 'idle', opacity: 0, scale: 0.93, timer: 0.05, isPinned: false },
      { slot: 1, countryIndex: 0, phase: 'idle', opacity: 0, scale: 0.93, timer: 0.9, isPinned: false },
      { slot: 2, countryIndex: 0, phase: 'idle', opacity: 0, scale: 0.93, timer: 1.8, isPinned: false },
    ]);
    const recentPopupIdxRef = useRef<number[]>([]);

    // Keep latest props in refs for zero-rebind 60fps animation loop
    const stateRef = useRef({
      dataset,
      theme,
      settings,
      getWordForCountryId,
      selectedCountryId,
    });
    stateRef.current = {
      dataset,
      theme,
      settings,
      getWordForCountryId,
      selectedCountryId,
    };

    const [hoveredInfo, setHoveredInfo] = useState<{
      country: CountryFeatureInfo;
      word: string;
      x: number;
      y: number;
    } | null>(null);
    const [coordText, setCoordText] = useState({ lat: 22, lon: 18, zoom: 1 });

    // Resolve selected country 1-based index
    const getSelectedIndex = () => {
      const selId = stateRef.current.selectedCountryId;
      if (!selId) return 0;
      const list = stateRef.current.dataset.countriesByIndex;
      for (let i = 0; i < list.length; i++) {
        if (list[i].id === selId) return i + 1;
      }
      return 0;
    };

    useImperativeHandle(ref, () => ({
      flyTo(lon: number, lat: number, targetZoom?: number) {
        flyTargetRef.current = {
          yaw: lon,
          pitch: Math.max(-68, Math.min(68, lat)),
          zoom: targetZoom,
        };
        velRef.current = { yaw: 0, pitch: 0 };
      },
      resetView() {
        flyTargetRef.current = { ...DEFAULT_CAMERA };
        velRef.current = { yaw: 0, pitch: 0 };
      },
      getCamera() {
        return { ...cameraRef.current };
      },
      getActivePopups() {
        return serializePopups(popupSlotsRef.current);
      },
      async renderToBlob(width: number, height: number, options?: RenderOptions) {
        const off = document.createElement('canvas');
        off.width = width;
        off.height = height;
        const ctx = off.getContext('2d');
        if (!ctx) return null;

        // Wait briefly for web fonts to be ready before crisp rasterization
        if (document.fonts?.ready) {
          await document.fonts.ready;
        }

        const { dataset: ds, theme: th, settings: st, getWordForCountryId: gw } = stateRef.current;
        const showPopups = (st.displayMode || 'both') !== 'country';
        renderAsciiMap(
          ctx,
          width,
          height,
          ds,
          th,
          st,
          cameraRef.current,
          gw,
          0,
          0,
          {
            ...options,
            activePopups: showPopups
              ? (options?.activePopups ?? serializePopups(popupSlotsRef.current))
              : [],
          },
        );

        return new Promise<Blob | null>((resolve) => {
          off.toBlob((blob) => resolve(blob), 'image/png', 1);
        });
      },
      buildSvg(width: number, height: number, options?: RenderOptions) {
        const { dataset: ds, theme: th, settings: st, getWordForCountryId: gw } = stateRef.current;
        const showPopups = (st.displayMode || 'both') !== 'country';
        return buildAsciiSvg(width, height, ds, th, st, cameraRef.current, gw, {
          ...options,
          activePopups: showPopups
            ? (options?.activePopups ?? serializePopups(popupSlotsRef.current))
            : [],
        });
      },
      async recordOrbitWebm(width, height, durationMs, options, onProgress, startCountryId) {
        if (typeof MediaRecorder === 'undefined') {
          return null;
        }
        const off = document.createElement('canvas');
        off.width = width;
        off.height = height;
        const ctx = off.getContext('2d');
        if (!ctx) return null;

        const mimeCandidates = [
          'video/webm;codecs=vp9',
          'video/webm;codecs=vp8',
          'video/webm',
        ];
        const mimeType =
          mimeCandidates.find((m) => MediaRecorder.isTypeSupported(m)) || 'video/webm';

        const stream = off.captureStream(30);
        const recorder = new MediaRecorder(stream, {
          mimeType,
          videoBitsPerSecond: 6_500_000,
        });

        const chunks: BlobPart[] = [];
        recorder.ondataavailable = (ev) => {
          if (ev.data.size > 0) chunks.push(ev.data);
        };

        const done = new Promise<Blob | null>((resolve) => {
          recorder.onstop = () => {
            resolve(new Blob(chunks, { type: mimeType }));
          };
          recorder.onerror = () => resolve(null);
        });

        const { dataset: ds, theme: th, settings: st, getWordForCountryId: gw } = stateRef.current;
        const showPopups = (st.displayMode || 'both') !== 'country';

        // Resolve optional marked start country (e.g. Thailand)
        let startIdx = 0;
        if (startCountryId) {
          for (let i = 0; i < ds.countriesByIndex.length; i++) {
            if (ds.countriesByIndex[i].id === startCountryId) {
              startIdx = i + 1;
              break;
            }
          }
        }
        const startCountry = startIdx > 0 ? ds.countriesByIndex[startIdx - 1] : null;
        const startCam: CameraState = startCountry
          ? {
              yaw: startCountry.centroid[0],
              pitch: Math.max(-55, Math.min(55, startCountry.centroid[1])),
              zoom: Math.max(1, cameraRef.current.zoom),
            }
          : { ...cameraRef.current };

        const midPitch = startCountry
          ? Math.max(-22, Math.min(26, startCam.pitch * 0.45 + 10))
          : startCam.pitch;

        const fps = 30;
        const totalFrames = Math.max(30, Math.round((durationMs / 1000) * fps));
        const holdEndT = startIdx > 0 ? Math.min(0.22, 1600 / durationMs) : 0;
        const vidHoldRange: [number, number] = durationMs <= 6500 ? [1.7, 2.3] : [2.1, 2.9];

        const vidSlots: PopupSlotRuntime[] = startIdx > 0
          ? [
              {
                slot: 0,
                countryIndex: startIdx,
                phase: 'holding',
                opacity: 1,
                scale: 1,
                timer: 999,
                isPinned: true,
              },
              { slot: 1, countryIndex: 0, phase: 'idle', opacity: 0, scale: 0.93, timer: 1.0, isPinned: false },
              { slot: 2, countryIndex: 0, phase: 'idle', opacity: 0, scale: 0.93, timer: 1.9, isPinned: false },
            ]
          : [
              { slot: 0, countryIndex: 0, phase: 'idle', opacity: 0, scale: 0.93, timer: 0, isPinned: false },
              { slot: 1, countryIndex: 0, phase: 'idle', opacity: 0, scale: 0.93, timer: 0.8, isPinned: false },
              { slot: 2, countryIndex: 0, phase: 'idle', opacity: 0, scale: 0.93, timer: 1.5, isPinned: false },
            ];
        const vidRecent: number[] = startIdx > 0 ? [startIdx] : [];
        recorder.start();

        for (let frame = 0; frame < totalFrames; frame++) {
          const t = frame / totalFrames;
          // Graceful ease near start & end so the marked start country gets a clear opening spotlight
          const easedT =
            startIdx > 0 ? t - (Math.sin(t * Math.PI * 2) / (Math.PI * 2)) * 0.48 : t;
          const cam: CameraState = {
            yaw: startCam.yaw + easedT * 360,
            pitch: startCam.pitch + (midPitch - startCam.pitch) * Math.sin(t * Math.PI),
            zoom: startCam.zoom,
          };

          const spotlightStart = startIdx > 0 && (t < holdEndT || t > 0.9);
          const pinnedForFrame = spotlightStart ? startIdx : 0;

          if (showPopups) {
            // Immediately release the hero pin once opening beat finishes so diverse languages appear
            if (frame === 0 && startIdx > 0) {
              // Keep frame 0 crisp with start country already fully visible
            } else {
              stepPopupSlots(
                vidSlots,
                vidRecent,
                1 / fps,
                ds,
                cam,
                false,
                gw,
                pinnedForFrame,
                vidHoldRange,
              );
            }
          }

          renderAsciiMap(
            ctx,
            width,
            height,
            ds,
            th,
            { ...st, projection: 'globe' },
            cam,
            gw,
            0,
            spotlightStart ? startIdx : 0,
            {
              ...options,
              activePopups: showPopups ? serializePopups(vidSlots) : [],
            },
          );
          onProgress(t);
          await new Promise((r) => setTimeout(r, 1000 / fps));
        }

        onProgress(1);
        recorder.stop();
        return done;
      },
    }));

    // Main 60fps loop + HiDPI resize observer
    useEffect(() => {
      const container = containerRef.current;
      const canvas = canvasRef.current;
      if (!container || !canvas) return;

      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      let width = 800;
      let height = 600;
      let dpr = Math.min(window.devicePixelRatio || 1, 2);

      const resize = () => {
        const rect = container.getBoundingClientRect();
        width = Math.max(200, rect.width);
        height = Math.max(200, rect.height);
        dpr = Math.min(window.devicePixelRatio || 1, 2);
        canvas.width = Math.round(width * dpr);
        canvas.height = Math.round(height * dpr);
      };

      resize();
      const ro = new ResizeObserver(resize);
      ro.observe(container);

      let rafId = 0;
      let lastTime = performance.now();
      let lastHudUpdate = 0;
      let lastRenderSig = '';
      let prevTheme = stateRef.current.theme;
      let prevSettings = stateRef.current.settings;
      let prevGw = stateRef.current.getWordForCountryId;
      let prevDs = stateRef.current.dataset;
      let frameNonce = 0;

      const frame = (now: number) => {
        const dt = Math.min(0.05, Math.max(0.001, (now - lastTime) / 1000));
        lastTime = now;

        const { dataset: ds, theme: th, settings: st, getWordForCountryId: gw } = stateRef.current;
        const cam = cameraRef.current;

        if (flyTargetRef.current) {
          const target = flyTargetRef.current;
          const dy = shortestAngleDelta(cam.yaw, target.yaw);
          const dp = target.pitch - cam.pitch;
          const ease = 1 - Math.exp(-dt * 6.5);
          cam.yaw = ((cam.yaw + dy * ease + 540) % 360) - 180;
          cam.pitch += dp * ease;
          if (target.zoom !== undefined) {
            cam.zoom += (target.zoom - cam.zoom) * ease;
          }
          if (
            Math.abs(dy) < 0.2 &&
            Math.abs(dp) < 0.2 &&
            (target.zoom === undefined || Math.abs(target.zoom - cam.zoom) < 0.01)
          ) {
            cam.yaw = target.yaw;
            cam.pitch = target.pitch;
            if (target.zoom !== undefined) cam.zoom = target.zoom;
            flyTargetRef.current = null;
          }
        } else if (!isDraggingRef.current) {
          // Apply gentle inertia damping after drag
          if (Math.abs(velRef.current.yaw) > 0.01 || Math.abs(velRef.current.pitch) > 0.01) {
            cam.yaw = ((cam.yaw + velRef.current.yaw * dt * 60 + 540) % 360) - 180;
            cam.pitch = Math.max(-72, Math.min(72, cam.pitch + velRef.current.pitch * dt * 60));
            const damp = Math.exp(-dt * 4.5);
            velRef.current.yaw *= damp;
            velRef.current.pitch *= damp;
          } else if (st.autoOrbit && st.projection === 'globe') {
            cam.yaw = ((cam.yaw + st.orbitSpeed * 12 * dt + 540) % 360) - 180;
          }
        }

        const selectedIdx = getSelectedIndex();
        const showPopups = (st.displayMode || 'both') !== 'country';
        let popupsAnimating = false;
        if (showPopups) {
          stepPopupSlots(
            popupSlotsRef.current,
            recentPopupIdxRef.current,
            dt,
            ds,
            cam,
            st.projection === 'flat',
            gw,
            selectedIdx,
          );
          popupsAnimating = popupSlotsRef.current.some(
            (s) => s.phase === 'entering' || s.phase === 'exiting',
          );
        }

        if (th !== prevTheme || st !== prevSettings || gw !== prevGw || ds !== prevDs) {
          prevTheme = th;
          prevSettings = st;
          prevGw = gw;
          prevDs = ds;
          frameNonce++;
        }

        const popupSig = showPopups
          ? popupSlotsRef.current.map((s) => `${s.countryIndex}:${s.opacity.toFixed(2)}`).join(',')
          : '';
        const renderSig = `${width}x${height}x${dpr}|${cam.yaw.toFixed(3)},${cam.pitch.toFixed(3)},${cam.zoom.toFixed(4)}|${hoveredIdxRef.current},${selectedIdx}|${frameNonce}|${popupSig}`;

        if (renderSig !== lastRenderSig || popupsAnimating) {
          lastRenderSig = renderSig;
          ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
          renderAsciiMap(
            ctx,
            width,
            height,
            ds,
            th,
            st,
            cam,
            gw,
            hoveredIdxRef.current,
            selectedIdx,
            showPopups
              ? { activePopups: serializePopups(popupSlotsRef.current) }
              : undefined,
          );
        }

        // Throttled coordinate readout update (~10Hz) so React doesn't churn
        if (now - lastHudUpdate > 100) {
          lastHudUpdate = now;
          setCoordText({ lat: cam.pitch, lon: cam.yaw, zoom: cam.zoom });
        }

        rafId = requestAnimationFrame(frame);
      };

      rafId = requestAnimationFrame(frame);

      return () => {
        cancelAnimationFrame(rafId);
        ro.disconnect();
      };
    }, []);

    const handlePointerDown = (e: ReactPointerEvent<HTMLCanvasElement>) => {
      if (e.button !== 0) return;
      isDraggingRef.current = true;
      flyTargetRef.current = null;
      velRef.current = { yaw: 0, pitch: 0 };
      dragStartRef.current = { x: e.clientX, y: e.clientY, moved: false };
      lastPointerRef.current = { x: e.clientX, y: e.clientY };
      e.currentTarget.setPointerCapture(e.pointerId);
    };

    const handlePointerMove = (e: ReactPointerEvent<HTMLCanvasElement>) => {
      const rect = e.currentTarget.getBoundingClientRect();
      const px = e.clientX - rect.left;
      const py = e.clientY - rect.top;

      if (isDraggingRef.current) {
        const dx = e.clientX - lastPointerRef.current.x;
        const dy = e.clientY - lastPointerRef.current.y;
        lastPointerRef.current = { x: e.clientX, y: e.clientY };

        if (
          Math.hypot(e.clientX - dragStartRef.current.x, e.clientY - dragStartRef.current.y) > 4
        ) {
          dragStartRef.current.moved = true;
        }

        if (settings.projection === 'globe') {
          const sens = 0.28 / Math.max(0.7, cameraRef.current.zoom);
          const dYaw = -dx * sens;
          const dPitch = dy * sens;
          cameraRef.current.yaw = ((cameraRef.current.yaw + dYaw + 540) % 360) - 180;
          cameraRef.current.pitch = Math.max(-72, Math.min(72, cameraRef.current.pitch + dPitch));
          velRef.current = { yaw: dYaw * 0.72, pitch: dPitch * 0.72 };
        }
        setHoveredInfo(null);
        hoveredIdxRef.current = 0;
        return;
      }

      const idx = hitTestCountry(
        dataset,
        settings,
        cameraRef.current,
        rect.width,
        rect.height,
        px,
        py,
      );
      hoveredIdxRef.current = idx;

      if (idx > 0) {
        const country = dataset.countriesByIndex[idx - 1];
        setHoveredInfo({
          country,
          word: getWordForCountryId(country.id),
          x: px,
          y: py,
        });
      } else {
        setHoveredInfo(null);
      }
    };

    const handlePointerUp = (e: ReactPointerEvent<HTMLCanvasElement>) => {
      if (!isDraggingRef.current) return;
      isDraggingRef.current = false;
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {
        // Ignore if not captured
      }

      if (!dragStartRef.current.moved) {
        const rect = e.currentTarget.getBoundingClientRect();
        const px = e.clientX - rect.left;
        const py = e.clientY - rect.top;
        const idx = hitTestCountry(
          dataset,
          settings,
          cameraRef.current,
          rect.width,
          rect.height,
          px,
          py,
        );
        if (idx > 0) {
          onSelectCountry(dataset.countriesByIndex[idx - 1]);
        } else {
          onSelectCountry(null);
        }
      }
    };

    const handlePointerLeave = () => {
      if (!isDraggingRef.current) {
        hoveredIdxRef.current = 0;
        setHoveredInfo(null);
      }
    };

    const handleWheel = (e: ReactWheelEvent<HTMLCanvasElement>) => {
      e.preventDefault();
      flyTargetRef.current = null;
      const factor = e.deltaY > 0 ? 0.92 : 1.09;
      cameraRef.current.zoom = Math.max(0.65, Math.min(2.6, cameraRef.current.zoom * factor));
    };

    const adjustZoom = (factor: number) => {
      flyTargetRef.current = null;
      cameraRef.current.zoom = Math.max(0.65, Math.min(2.6, cameraRef.current.zoom * factor));
    };

    const hudBg = theme.isLight
      ? 'bg-[#FBF9F4]/82 border-[#1C2840]/12 text-[#1A2232]'
      : 'bg-[#0C111B]/72 border-white/10 text-[#F2EFE9]';

    const hudMuted = theme.isLight ? 'text-[#1A2232]/58' : 'text-[#9BA5B7]';

    return (
      <div
        ref={containerRef}
        className="relative h-full w-full overflow-hidden select-none"
        style={{ backgroundColor: theme.background }}
      >
        <canvas
          ref={canvasRef}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerLeave={handlePointerLeave}
          onWheel={handleWheel}
          className={`block h-full w-full touch-none ${
            hoveredInfo
              ? 'cursor-pointer'
              : settings.projection === 'globe'
                ? 'cursor-grab active:cursor-grabbing'
                : 'cursor-crosshair'
          }`}
          aria-label="Interactive ASCII world map canvas"
        />

        {/* Subtle top-left readout (unboxed typography, zero pills or telemetry clutter) */}
        <div className="pointer-events-none absolute top-5 left-5 flex flex-col gap-0.5">
          <span
            className="text-sm font-medium tracking-tight"
            style={{ color: theme.captionColor, fontFamily: 'var(--font-display)' }}
          >
            {presetLabel}
          </span>
          <span
            className="font-mono text-xs tabular-nums"
            style={{ color: theme.captionMuted }}
          >
            {settings.projection === 'globe'
              ? `${formatCoord(coordText.lat, 'N', 'S')} · ${formatCoord(coordText.lon, 'E', 'W')}`
              : 'Equirectangular · 177 countries'}
          </span>
        </div>

        {/* Quiet drag hint when not hovering */}
        {settings.projection === 'globe' && !hoveredInfo && (
          <div
            className="pointer-events-none absolute top-5 right-5 hidden text-xs sm:block"
            style={{ color: theme.captionMuted }}
          >
            Drag to orbit · Scroll to zoom · Click country to edit
          </div>
        )}

        {/* Hover country tooltip */}
        {hoveredInfo && (
          <div
            className={`pointer-events-none absolute z-20 max-w-[260px] rounded-lg border px-3 py-2 backdrop-blur-md transition-opacity duration-100 ${hudBg}`}
            style={{
              left: Math.min(
                (containerRef.current?.clientWidth || 800) - 270,
                Math.max(12, hoveredInfo.x + 16),
              ),
              top: Math.max(12, hoveredInfo.y - 54),
            }}
          >
            <div className="flex items-baseline justify-between gap-3">
              <span className="truncate text-xs font-semibold">{hoveredInfo.country.name}</span>
              <span className={`shrink-0 font-mono text-[10px] ${hudMuted}`}>
                {hoveredInfo.country.alpha2}
              </span>
            </div>
            <div
              className="mt-0.5 truncate text-xs font-medium"
              style={{ color: theme.isLight ? '#A63A2B' : '#E8B85C' }}
            >
              {hoveredInfo.word}
            </div>
            <div className={`mt-0.5 text-[10px] ${hudMuted}`}>
              {hoveredInfo.country.language} · Click to edit
            </div>
          </div>
        )}

        {/* Compact floating bottom viewport dock */}
        <div
          className={`absolute bottom-5 left-1/2 z-10 flex -translate-x-1/2 items-center gap-1 rounded-xl border p-1.5 backdrop-blur-md ${hudBg}`}
        >
          <button
            type="button"
            onClick={onToggleOrbit}
            disabled={settings.projection === 'flat'}
            className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#E8B85C] disabled:opacity-40 ${
              settings.autoOrbit && settings.projection === 'globe'
                ? theme.isLight
                  ? 'bg-[#1C2840] text-[#FBF9F4]'
                  : 'bg-[#E8B85C] text-[#0A0E16]'
                : theme.isLight
                  ? 'hover:bg-[#1C2840]/8'
                  : 'hover:bg-white/10'
            }`}
            title={settings.autoOrbit ? 'Pause orbit' : 'Start orbit'}
          >
            {settings.autoOrbit && settings.projection === 'globe' ? (
              <>
                <Pause className="h-3.5 w-3.5" />
                <span>Pause</span>
              </>
            ) : (
              <>
                <Play className="h-3.5 w-3.5" />
                <span>Orbit</span>
              </>
            )}
          </button>

          <div
            className={`mx-1 h-4 w-px ${theme.isLight ? 'bg-[#1C2840]/12' : 'bg-white/12'}`}
          />

          <button
            type="button"
            onClick={() => adjustZoom(0.84)}
            className={`flex h-7 w-7 items-center justify-center rounded-lg transition-colors focus-visible:outline-2 focus-visible:outline-[#E8B85C] ${
              theme.isLight ? 'hover:bg-[#1C2840]/8' : 'hover:bg-white/10'
            }`}
            aria-label="Zoom out"
          >
            <Minus className="h-3.5 w-3.5" />
          </button>
          <span className={`w-10 text-center font-mono text-[11px] tabular-nums ${hudMuted}`}>
            {Math.round(coordText.zoom * 100)}%
          </span>
          <button
            type="button"
            onClick={() => adjustZoom(1.18)}
            className={`flex h-7 w-7 items-center justify-center rounded-lg transition-colors focus-visible:outline-2 focus-visible:outline-[#E8B85C] ${
              theme.isLight ? 'hover:bg-[#1C2840]/8' : 'hover:bg-white/10'
            }`}
            aria-label="Zoom in"
          >
            <Plus className="h-3.5 w-3.5" />
          </button>

          <button
            type="button"
            onClick={() => {
              flyTargetRef.current = { ...DEFAULT_CAMERA };
              velRef.current = { yaw: 0, pitch: 0 };
            }}
            className={`flex h-7 w-7 items-center justify-center rounded-lg transition-colors focus-visible:outline-2 focus-visible:outline-[#E8B85C] ${
              theme.isLight ? 'hover:bg-[#1C2840]/8' : 'hover:bg-white/10'
            }`}
            aria-label="Reset camera view"
            title="Reset view"
          >
            <RotateCcw className="h-3.5 w-3.5" />
          </button>

          <div
            className={`mx-1 h-4 w-px ${theme.isLight ? 'bg-[#1C2840]/12' : 'bg-white/12'}`}
          />

          <button
            type="button"
            onClick={onToggleProjection}
            className={`flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 transition-colors focus-visible:outline-2 focus-visible:outline-[#E8B85C] ${
              theme.isLight ? 'hover:bg-[#1C2840]/8' : 'hover:bg-white/10'
            }`}
            title="Switch between 3D globe and flat map"
          >
            {settings.projection === 'globe' ? (
              <>
                <MapIcon className="h-3.5 w-3.5" />
                <span>Flat</span>
              </>
            ) : (
              <>
                <Globe className="h-3.5 w-3.5" />
                <span>Globe</span>
              </>
            )}
          </button>
        </div>
      </div>
    );
  },
);
