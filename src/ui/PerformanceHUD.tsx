import {
  AlertTriangle,
  Box,
  Camera,
  Car,
  Clock,
  GitBranch,
  Lightbulb,
  Palette,
  Pause,
  Play,
  Radio,
  RotateCcw,
  Settings,
  Sparkles,
  Sun,
  User,
  Users,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import type { NavigationGraphStats } from '../ai/NavigationGraph';
import type { CarTestUIState, GameMode } from '../engine/GameEngine';
import type { PerformanceStats } from '../engine/engineMath';
import type { WantedLevel, WantedPhase } from '../police/WantedSystem';
import { formatGameClock } from '../world/dayNightMath';

export type ControlMode = 'pc' | 'touch';

interface PerformanceHUDProps {
  stats: PerformanceStats | null;
  navStats: NavigationGraphStats | null;
  gameMode: GameMode;
  onToggleGameMode: () => void;
  graphVisible: boolean;
  onToggleGraph: () => void;
  collidersVisible: boolean;
  onToggleColliders: () => void;
  timePaused: boolean;
  timeScale: number;
  timePresetLabel: string;
  onToggleTimePause: () => void;
  onCycleTimePreset: () => void;
  onCycleTimeScale: () => void;
  onScrubTime: (hours: number, commitIbl?: boolean) => void;
  bloomEnabled: boolean;
  onToggleBloom: () => void;
  audioMuted: boolean;
  audioVolume: number;
  onAudioVolumeChange: (volume01: number) => void;
  trafficEnabled: boolean;
  onToggleTraffic: () => void;
  pedsEnabled: boolean;
  onTogglePeds: () => void;
  aiRaysVisible: boolean;
  onToggleAiRays: () => void;
  carTest: CarTestUIState;
  onCycleCarPaint: () => void;
  onToggleCarHeadlights: () => void;
  onToggleCarHazard: () => void;
  controlMode: ControlMode;
  onControlModeChange: (mode: ControlMode) => void;
  onResetCamera: () => void;
  tuningOpen: boolean;
  onToggleTuning: () => void;
  cameraModeLabel: string;
  onCycleCameraMode: () => void;
  wantedLevel: WantedLevel;
  wantedPhase: WantedPhase;
  copsActive: number;
  copsMax: number;
  onAddWantedStar: () => void;
  onClearWanted: () => void;
  onClose: () => void;
}

const numberFormatter = new Intl.NumberFormat('ru-RU');

function formatCoord(value: number): string {
  const normalized = Object.is(value, -0) ? 0 : value;
  return normalized.toFixed(1);
}

/**
 * Step 27: Collapsible Top-Right Debug & World Settings Drawer (`PerformanceHUD`).
 *
 * Mounted ONLY when expanded by clicking `[60 FPS ⚙]` / `[⚙]` in `GameHUD`.
 * Keeps the default viewport 100% clean while preserving every world, physics,
 * day/night, audio volume, traffic, pedestrian, and vehicle optics control.
 */
export function PerformanceHUD({
  stats,
  navStats,
  gameMode,
  onToggleGameMode,
  graphVisible,
  onToggleGraph,
  collidersVisible,
  onToggleColliders,
  timePaused,
  timeScale,
  timePresetLabel,
  onToggleTimePause,
  onCycleTimePreset,
  onCycleTimeScale,
  onScrubTime,
  bloomEnabled,
  onToggleBloom,
  audioMuted,
  audioVolume,
  onAudioVolumeChange,
  trafficEnabled,
  onToggleTraffic,
  pedsEnabled,
  onTogglePeds,
  aiRaysVisible,
  onToggleAiRays,
  carTest,
  onCycleCarPaint,
  onToggleCarHeadlights,
  onToggleCarHazard,
  controlMode,
  onControlModeChange,
  onResetCamera,
  tuningOpen,
  onToggleTuning,
  cameraModeLabel,
  onCycleCameraMode,
  wantedLevel,
  wantedPhase,
  copsActive,
  copsMax,
  onAddWantedStar,
  onClearWanted,
  onClose,
}: PerformanceHUDProps) {
  const fpsValue = stats ? stats.fps : 0;
  const fpsColorClass =
    fpsValue >= 50
      ? 'text-emerald-400'
      : fpsValue >= 30
        ? 'text-amber-400'
        : 'text-rose-400';

  const surfaceLabel = stats?.surface ?? '—';
  const surfaceHeight =
    stats?.groundHeight !== undefined ? `${stats.groundHeight.toFixed(2)} м` : '';
  const timeHours = stats?.timeHours ?? 16.75;
  const clockLabel = formatGameClock(timeHours);

  return (
    <aside
      aria-label="Панель производительности и настроек мира"
      data-testid="debug-hud-drawer"
      style={{
        marginTop:
          wantedLevel > 0
            ? wantedPhase === 'EVADING'
              ? '6.4rem'
              : '5.1rem'
            : '3rem',
      }}
      className="fixed safe-top-right z-30 w-[276px] sm:w-[300px] max-w-[calc(100vw-1.5rem)] max-h-[calc(100dvh-7.5rem)] overflow-y-auto tuning-scroll-area rounded-xl border border-white/15 bg-[#0a0e16]/94 text-zinc-100 shadow-2xl pointer-events-auto"
    >
      {/* Header: Title + PC/Touch Switcher + Reset + Close */}
      <div className="flex items-center justify-between gap-1.5 px-3 py-2">
        <div className="flex items-center gap-2 min-w-0">
          <span className="text-xs font-semibold tracking-wide text-zinc-100 truncate">
            Монитор
          </span>

          <div
            role="group"
            aria-label="Режим управления"
            className="inline-flex items-center rounded-md border border-white/12 bg-white/[0.04] p-0.5 shrink-0"
          >
            <button
              type="button"
              data-testid="mode-btn-pc"
              aria-pressed={controlMode === 'pc'}
              onClick={(e) => {
                e.currentTarget.blur();
                onControlModeChange('pc');
              }}
              className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold transition-colors whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 ${
                controlMode === 'pc'
                  ? 'bg-zinc-100 text-zinc-950'
                  : 'text-zinc-400 hover:text-zinc-100'
              }`}
            >
              PC
            </button>
            <button
              type="button"
              data-testid="mode-btn-touch"
              aria-pressed={controlMode === 'touch'}
              onClick={(e) => {
                e.currentTarget.blur();
                onControlModeChange('touch');
              }}
              className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold transition-colors whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 ${
                controlMode === 'touch'
                  ? 'bg-zinc-100 text-zinc-950'
                  : 'text-zinc-400 hover:text-zinc-100'
              }`}
            >
              Touch
            </button>
          </div>
        </div>

        <div className="flex items-center gap-0.5 shrink-0">
          <button
            type="button"
            onClick={(e) => {
              e.currentTarget.blur();
              onResetCamera();
            }}
            title={
              gameMode === 'drive'
                ? 'Сбросить машину на дорогу (R)'
                : gameMode === 'onfoot'
                  ? 'Выровнять камеру за персонажем (R)'
                  : 'Сбросить камеру (R)'
            }
            aria-label={
              gameMode === 'drive'
                ? 'Сбросить машину на дорогу'
                : gameMode === 'onfoot'
                  ? 'Выровнять камеру за персонажем'
                  : 'Сбросить камеру'
            }
            className="inline-flex h-7 w-7 items-center justify-center rounded-md text-zinc-400 transition-colors hover:bg-white/10 hover:text-zinc-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
          >
            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
          <button
            type="button"
            data-testid="close-debug-hud-btn"
            onClick={(e) => {
              e.currentTarget.blur();
              onClose();
            }}
            aria-label="Скрыть монитор"
            className="inline-flex h-7 w-7 items-center justify-center rounded-md text-zinc-400 transition-colors hover:bg-white/10 hover:text-zinc-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* Mode Switch (V) + Dev Physics Tuning (F2) */}
      <div className="border-t border-white/10 px-3 py-1.5 flex items-center gap-1.5">
        <button
          type="button"
          data-testid="toggle-game-mode-btn"
          aria-pressed={gameMode !== 'freecam'}
          onClick={(e) => {
            e.currentTarget.blur();
            onToggleGameMode();
          }}
          title="Переключить режим Play / FreeCam (V)"
          className={`flex min-h-[32px] flex-1 min-w-0 items-center justify-between gap-1 rounded-md border px-2 py-1 font-mono text-[11px] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 ${
            gameMode === 'drive'
              ? 'border-amber-400/55 bg-amber-500/18 text-amber-200 hover:bg-amber-500/26'
              : gameMode === 'onfoot'
                ? 'border-emerald-400/55 bg-emerald-500/18 text-emerald-200 hover:bg-emerald-500/26'
                : 'border-sky-400/55 bg-sky-500/18 text-sky-200 hover:bg-sky-500/26'
          }`}
        >
          <span className="inline-flex items-center gap-1.5 truncate">
            {gameMode === 'drive' ? (
              <Car className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            ) : gameMode === 'onfoot' ? (
              <User className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            ) : (
              <Camera className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            )}
            <span className="truncate">
              {gameMode === 'freecam'
                ? 'FreeCam'
                : gameMode === 'drive'
                  ? 'Авто'
                  : 'Пешком'}
            </span>
          </span>
          <span className="text-[10px] opacity-75 shrink-0">(V)</span>
        </button>

        <button
          type="button"
          data-testid="toggle-tuning-btn"
          aria-pressed={tuningOpen}
          onClick={(e) => {
            e.currentTarget.blur();
            onToggleTuning();
          }}
          title="Калибровка физики автомобиля (F2 / ~)"
          className={`inline-flex min-h-[32px] shrink-0 items-center justify-center gap-1 rounded-md border px-2 py-1 font-mono text-[11px] font-semibold transition-colors whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 ${
            tuningOpen
              ? 'border-amber-400/70 bg-amber-500/22 text-amber-200 hover:bg-amber-500/30'
              : 'border-white/14 bg-white/[0.05] text-zinc-200 hover:bg-white/[0.1] hover:text-white'
          }`}
        >
          <Settings className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>Физика</span>
        </button>
      </div>

      {/* Active Vehicle Camera View Selector Row (Drive mode) */}
      {gameMode === 'drive' && (
        <div className="border-t border-white/10 px-3 py-1.5">
          <button
            type="button"
            data-testid="hud-camera-mode-btn"
            onClick={(e) => {
              e.currentTarget.blur();
              onCycleCameraMode();
            }}
            title="Сменить ракурс камеры (C)"
            className="flex min-h-[28px] w-full items-center justify-between gap-2 rounded-md border border-white/10 bg-white/[0.035] px-2 py-0.5 font-mono text-[11px] text-zinc-200 transition-colors hover:bg-white/[0.08] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
          >
            <span className="inline-flex items-center gap-1.5 min-w-0">
              <Camera className="h-3 w-3 text-sky-400 shrink-0" aria-hidden="true" />
              <span className="text-zinc-400 shrink-0">Камера:</span>
              <span
                data-testid="hud-camera-mode-label"
                className="font-semibold text-zinc-100 truncate"
              >
                {cameraModeLabel}
              </span>
            </span>
            <span className="text-[10px] text-zinc-400 shrink-0">(C)</span>
          </button>
        </div>
      )}

      <div className="border-t border-white/10 px-3 py-2 space-y-2">
        {/* Render Metrics */}
        <dl className="grid grid-cols-3 gap-2">
          <div>
            <dt className="text-[10px] font-medium text-zinc-400">FPS</dt>
            <dd
              data-testid="hud-fps"
              className={`mt-0.5 font-mono text-sm font-semibold tabular-nums leading-tight ${
                stats ? fpsColorClass : 'text-zinc-400'
              }`}
            >
              {stats ? stats.fps : '—'}
            </dd>
          </div>

          <div>
            <dt className="text-[10px] font-medium text-zinc-400">Draw Calls</dt>
            <dd
              data-testid="hud-draw-calls"
              className="mt-0.5 font-mono text-sm font-semibold tabular-nums leading-tight text-zinc-100"
            >
              {stats ? numberFormatter.format(stats.drawCalls) : '—'}
            </dd>
          </div>

          <div>
            <dt className="text-[10px] font-medium text-zinc-400">Треуг.</dt>
            <dd
              data-testid="hud-triangles"
              className="mt-0.5 font-mono text-sm font-semibold tabular-nums leading-tight text-zinc-100"
            >
              {stats ? numberFormatter.format(stats.triangles) : '—'}
            </dd>
          </div>
        </dl>

        {/* Position + Ground Surface */}
        <div className="border-t border-white/10 pt-2">
          <div className="flex items-center justify-between text-[10px] text-zinc-400 mb-1">
            <span className="font-medium">
              {gameMode === 'drive'
                ? 'Авто (м)'
                : gameMode === 'onfoot'
                  ? 'Персонаж (м)'
                  : 'Камера (м)'}
            </span>
            <span className="font-mono tabular-nums text-zinc-500">
              {stats ? `${stats.frameTimeMs.toFixed(1)} мс` : ''}
            </span>
          </div>

          <div
            data-testid="hud-coords"
            className="grid grid-cols-3 gap-1 font-mono text-[11px] tabular-nums"
          >
            <div className="flex items-baseline justify-between rounded bg-white/[0.04] px-1.5 py-0.5">
              <span className="text-[10px] font-semibold text-rose-400">X</span>
              <span className="text-zinc-100">
                {stats ? formatCoord(stats.cameraPosition.x) : '0.0'}
              </span>
            </div>
            <div className="flex items-baseline justify-between rounded bg-white/[0.04] px-1.5 py-0.5">
              <span className="text-[10px] font-semibold text-emerald-400">Y</span>
              <span className="text-zinc-100">
                {stats ? formatCoord(stats.cameraPosition.y) : '0.0'}
              </span>
            </div>
            <div className="flex items-baseline justify-between rounded bg-white/[0.04] px-1.5 py-0.5">
              <span className="text-[10px] font-semibold text-sky-400">Z</span>
              <span className="text-zinc-100">
                {stats ? formatCoord(stats.cameraPosition.z) : '0.0'}
              </span>
            </div>
          </div>

          <div
            data-testid="hud-surface"
            className="mt-1.5 flex items-center justify-between text-[10px] font-mono tabular-nums text-zinc-400"
          >
            <span>
              Surface: <strong className="font-semibold text-zinc-200">{surfaceLabel}</strong>
            </span>
            <span className="inline-flex items-center gap-1.5">
              {stats?.activeCars !== undefined && stats?.carBudget !== undefined && (
                <span data-testid="hud-active-cars" className="text-amber-300 font-semibold">
                  Cars: {stats.activeCars}/{stats.carBudget}
                </span>
              )}
              <span className="text-zinc-500">{surfaceHeight}</span>
            </span>
          </div>
        </div>

        {/* Day/Night Clock, Pause, Speed, Preset, Scrubber & Master Volume */}
        <div className="border-t border-white/10 pt-2 space-y-1.5">
          <div className="flex items-center gap-1.5">
            <div
              data-testid="hud-clock"
              className="inline-flex min-h-[30px] items-center gap-1.5 rounded-md border border-white/10 bg-white/[0.04] px-2 font-mono text-xs font-semibold tabular-nums text-zinc-100 shrink-0"
            >
              <Clock className="h-3.5 w-3.5 text-amber-300 shrink-0" aria-hidden="true" />
              <span>{clockLabel}</span>
            </div>

            <button
              type="button"
              data-testid="toggle-time-pause-btn"
              aria-pressed={timePaused}
              onClick={(e) => {
                e.currentTarget.blur();
                onToggleTimePause();
              }}
              title={timePaused ? 'Возобновить ход времени' : 'Пауза времени'}
              aria-label={timePaused ? 'Возобновить ход времени' : 'Пауза времени'}
              className={`inline-flex min-h-[30px] min-w-[30px] items-center justify-center rounded-md border transition-colors shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 ${
                timePaused
                  ? 'border-amber-400/55 bg-amber-500/18 text-amber-200 hover:bg-amber-500/25'
                  : 'border-white/12 bg-white/[0.04] text-zinc-300 hover:bg-white/[0.08] hover:text-zinc-100'
              }`}
            >
              {timePaused ? (
                <Play className="h-3.5 w-3.5" aria-hidden="true" />
              ) : (
                <Pause className="h-3.5 w-3.5" aria-hidden="true" />
              )}
            </button>

            <button
              type="button"
              data-testid="cycle-time-speed-btn"
              onClick={(e) => {
                e.currentTarget.blur();
                onCycleTimeScale();
              }}
              title="Скорость хода времени и солнца (1× / 5× / 16×)"
              className={`inline-flex min-h-[30px] min-w-[34px] items-center justify-center rounded-md border px-1.5 font-mono text-[10px] font-bold transition-colors shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 ${
                timeScale > 1
                  ? 'border-amber-400/55 bg-amber-500/18 text-amber-200 hover:bg-amber-500/25'
                  : 'border-white/12 bg-white/[0.04] text-zinc-300 hover:bg-white/[0.08] hover:text-zinc-100'
              }`}
            >
              {timeScale}×
            </button>

            <button
              type="button"
              data-testid="cycle-time-preset-btn"
              onClick={(e) => {
                e.currentTarget.blur();
                onCycleTimePreset();
              }}
              title="Сменить время суток (T): Утро / День / Закат / Ночь"
              className="flex min-h-[30px] flex-1 min-w-0 items-center justify-center gap-1 rounded-md border border-white/12 bg-white/[0.04] px-1.5 font-mono text-[10px] font-semibold text-zinc-200 transition-colors whitespace-nowrap hover:bg-white/[0.08] hover:text-zinc-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400"
            >
              <Sun className="h-3 w-3 text-amber-300 shrink-0" aria-hidden="true" />
              <span className="truncate">{timePresetLabel}</span>
            </button>
          </div>

          <div className="flex items-center gap-2 px-0.5">
            <input
              type="range"
              data-testid="time-scrubber"
              aria-label="Время суток (положение солнца)"
              min={0}
              max={23.95}
              step={0.05}
              value={Number(timeHours.toFixed(2))}
              onChange={(e) => {
                onScrubTime(Number(e.target.value), false);
              }}
              onPointerUp={(e) => {
                onScrubTime(Number(e.currentTarget.value), true);
                e.currentTarget.blur();
              }}
              onKeyUp={(e) => {
                onScrubTime(Number(e.currentTarget.value), true);
              }}
              className="h-1.5 w-full cursor-pointer appearance-none rounded-full bg-white/15 accent-amber-400"
            />
          </div>

          <div className="flex items-center gap-2 px-0.5">
            {audioMuted ? (
              <VolumeX className="h-3.5 w-3.5 text-zinc-500 shrink-0" aria-hidden="true" />
            ) : (
              <Volume2 className="h-3.5 w-3.5 text-sky-400 shrink-0" aria-hidden="true" />
            )}
            <input
              type="range"
              data-testid="audio-volume-slider"
              aria-label="Общая громкость звука"
              min={0}
              max={100}
              step={1}
              value={audioMuted ? 0 : Math.round(audioVolume * 100)}
              onChange={(e) => {
                onAudioVolumeChange(Number(e.target.value) / 100);
              }}
              onPointerUp={(e) => {
                e.currentTarget.blur();
              }}
              className="h-1.5 flex-1 cursor-pointer appearance-none rounded-full bg-white/15 accent-sky-400"
            />
            <span
              data-testid="audio-volume-label"
              className="w-8 text-right font-mono text-[10px] font-semibold tabular-nums text-zinc-300 shrink-0"
            >
              {audioMuted ? '0%' : `${Math.round(audioVolume * 100)}%`}
            </span>
          </div>

          <div className="grid grid-cols-3 gap-1">
            <button
              type="button"
              data-testid="toggle-graph-btn"
              aria-pressed={graphVisible}
              onClick={(e) => {
                e.currentTarget.blur();
                onToggleGraph();
              }}
              className={`flex min-h-[30px] items-center justify-center gap-1 rounded-md border px-1.5 py-1 font-mono text-[10px] font-semibold transition-colors whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 ${
                graphVisible
                  ? 'border-cyan-400/55 bg-cyan-500/18 text-cyan-200 hover:bg-cyan-500/25'
                  : 'border-white/12 bg-white/[0.04] text-zinc-300 hover:bg-white/[0.08] hover:text-zinc-100'
              }`}
            >
              <GitBranch className="h-3 w-3 shrink-0" aria-hidden="true" />
              <span>Graph</span>
            </button>

            <button
              type="button"
              data-testid="toggle-colliders-btn"
              aria-pressed={collidersVisible}
              title="Отладка коллайдеров (F3)"
              onClick={(e) => {
                e.currentTarget.blur();
                onToggleColliders();
              }}
              className={`flex min-h-[30px] items-center justify-center gap-1 rounded-md border px-1.5 py-1 font-mono text-[10px] font-semibold transition-colors whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400 ${
                collidersVisible
                  ? 'border-emerald-400/55 bg-emerald-500/18 text-emerald-200 hover:bg-emerald-500/25'
                  : 'border-white/12 bg-white/[0.04] text-zinc-300 hover:bg-white/[0.08] hover:text-zinc-100'
              }`}
            >
              <Box className="h-3 w-3 shrink-0" aria-hidden="true" />
              <span>Col</span>
            </button>

            <button
              type="button"
              data-testid="toggle-bloom-btn"
              aria-pressed={bloomEnabled}
              onClick={(e) => {
                e.currentTarget.blur();
                onToggleBloom();
              }}
              className={`flex min-h-[30px] items-center justify-center gap-1 rounded-md border px-1.5 py-1 font-mono text-[10px] font-semibold transition-colors whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 ${
                bloomEnabled
                  ? 'border-amber-400/55 bg-amber-500/18 text-amber-200 hover:bg-amber-500/25'
                  : 'border-white/12 bg-white/[0.04] text-zinc-300 hover:bg-white/[0.08] hover:text-zinc-100'
              }`}
            >
              <Sparkles className="h-3 w-3 shrink-0" aria-hidden="true" />
              <span>Bloom{bloomEnabled ? ' ON' : ' OFF'}</span>
            </button>
          </div>

          <div className="flex items-center gap-1">
            <button
              type="button"
              data-testid="toggle-traffic-btn"
              aria-pressed={trafficEnabled}
              onClick={(e) => {
                e.currentTarget.blur();
                onToggleTraffic();
              }}
              title="Включить или отключить городской трафик"
              className={`flex min-h-[30px] flex-1 min-w-0 items-center justify-between gap-1.5 rounded-md border px-2 py-1 font-mono text-[10px] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 ${
                trafficEnabled
                  ? 'border-sky-400/55 bg-sky-500/16 text-sky-200 hover:bg-sky-500/24'
                  : 'border-white/12 bg-white/[0.04] text-zinc-400 hover:bg-white/[0.08] hover:text-zinc-100'
              }`}
            >
              <span className="inline-flex items-center gap-1 truncate">
                <Car className="h-3 w-3 shrink-0" aria-hidden="true" />
                <span className="truncate">Traffic: {trafficEnabled ? 'ON' : 'OFF'}</span>
              </span>
              <span data-testid="hud-traffic-count" className="tabular-nums opacity-85 shrink-0">
                {stats?.trafficPool !== undefined
                  ? `${stats.trafficActive ?? 0}/${stats.trafficPool}`
                  : '—'}
              </span>
            </button>

            <button
              type="button"
              data-testid="toggle-ai-rays-btn"
              aria-pressed={aiRaysVisible}
              onClick={(e) => {
                e.currentTarget.blur();
                onToggleAiRays();
              }}
              title="Показать / скрыть сенсорные лучи AI водителей"
              className={`inline-flex min-h-[30px] shrink-0 items-center justify-center gap-1 rounded-md border px-2 py-1 font-mono text-[10px] font-semibold transition-colors whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400 ${
                aiRaysVisible
                  ? 'border-emerald-400/60 bg-emerald-500/20 text-emerald-200 hover:bg-emerald-500/28'
                  : 'border-white/12 bg-white/[0.04] text-zinc-300 hover:bg-white/[0.08] hover:text-zinc-100'
              }`}
            >
              <Radio className="h-3 w-3 shrink-0" aria-hidden="true" />
              <span>AI Rays</span>
            </button>
          </div>

          <div className="flex items-center gap-1">
            <button
              type="button"
              data-testid="toggle-peds-btn"
              aria-pressed={pedsEnabled}
              onClick={(e) => {
                e.currentTarget.blur();
                onTogglePeds();
              }}
              title="Включить или отключить пешеходов города"
              className={`flex min-h-[30px] flex-1 min-w-0 items-center justify-between gap-1.5 rounded-md border px-2 py-1 font-mono text-[10px] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400 ${
                pedsEnabled
                  ? 'border-emerald-400/55 bg-emerald-500/16 text-emerald-200 hover:bg-emerald-500/24'
                  : 'border-white/12 bg-white/[0.04] text-zinc-400 hover:bg-white/[0.08] hover:text-zinc-100'
              }`}
            >
              <span className="inline-flex items-center gap-1 truncate">
                <Users className="h-3 w-3 shrink-0" aria-hidden="true" />
                <span className="truncate">Peds: {pedsEnabled ? 'ON' : 'OFF'}</span>
              </span>
              <span data-testid="hud-peds-count" className="tabular-nums opacity-85 shrink-0">
                {stats?.pedsPool !== undefined
                  ? `${stats.pedsActive ?? 0}/${stats.pedsPool}`
                  : '—'}
              </span>
            </button>
          </div>

          {graphVisible && navStats && (
            <div
              data-testid="hud-nav-stats"
              className="flex items-center justify-between text-[10px] font-mono tabular-nums text-zinc-400"
            >
              <span>Авто: {numberFormatter.format(navStats.roadNodes)}</span>
              <span aria-hidden="true">·</span>
              <span>Пеш.: {numberFormatter.format(navStats.pedestrianNodes)}</span>
            </div>
          )}
        </div>

        {/* Step 28 Police & Wanted Debug Controls */}
        <div className="border-t border-white/10 pt-2 space-y-1.5">
          <div className="flex items-center justify-between gap-1.5 text-[10px] font-mono text-zinc-400">
            <span className="font-semibold text-zinc-300">Полиция</span>
            <span data-testid="hud-cops-count" className="tabular-nums text-zinc-300">
              Cops: {copsActive}/{copsMax} ·{' '}
              {wantedLevel === 0
                ? '0★'
                : `${wantedLevel}★ (${wantedPhase === 'EVADING' ? 'Уход' : wantedPhase === 'BUSTED' ? 'Арест' : 'Погоня'})`}
            </span>
          </div>
          <div className="grid grid-cols-2 gap-1">
            <button
              type="button"
              data-testid="police-add-star-btn"
              onClick={(e) => {
                e.currentTarget.blur();
                onAddWantedStar();
              }}
              className="flex min-h-[28px] items-center justify-center rounded-md border border-blue-400/45 bg-blue-500/18 px-2 py-1 font-mono text-[10px] font-bold text-blue-200 transition-colors hover:bg-blue-500/28 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
            >
              +1★ Тест
            </button>
            <button
              type="button"
              data-testid="police-clear-stars-btn"
              disabled={wantedLevel === 0}
              onClick={(e) => {
                e.currentTarget.blur();
                onClearWanted();
              }}
              className="flex min-h-[28px] items-center justify-center rounded-md border border-white/14 bg-white/[0.05] px-2 py-1 font-mono text-[10px] font-semibold text-zinc-200 transition-colors hover:bg-white/[0.12] disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
            >
              Сброс ★
            </button>
          </div>
        </div>

        {/* Car Paint & Optics Controls */}
        <div className="border-t border-white/10 pt-2 space-y-1.5">
          <div className="flex items-center justify-between gap-1.5 text-[10px] font-mono text-zinc-400">
            <span
              data-testid="hud-active-vehicle-name"
              className="inline-flex items-center gap-1 font-semibold text-zinc-300 truncate min-w-0"
            >
              <Car className="h-3 w-3 text-rose-400 shrink-0" aria-hidden="true" />
              <span className="truncate">{carTest.vehicleName}</span>
            </span>
            <button
              type="button"
              data-testid="car-paint-btn"
              onClick={(e) => {
                e.currentTarget.blur();
                onCycleCarPaint();
              }}
              title="Сменить цвет кузова"
              className="inline-flex min-h-[26px] items-center gap-1.5 rounded-md border border-white/12 bg-white/[0.05] px-2 py-0.5 font-mono text-[10px] font-semibold text-zinc-200 transition-colors hover:bg-white/[0.1] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
            >
              <Palette className="h-3 w-3 text-zinc-400 shrink-0" aria-hidden="true" />
              <span
                className="h-2.5 w-2.5 rounded-sm border border-white/30 shrink-0"
                style={{ backgroundColor: carTest.paintCssHex }}
                aria-hidden="true"
              />
              <span>{carTest.paintName}</span>
            </button>
          </div>

          <div className="grid grid-cols-2 gap-1">
            <button
              type="button"
              data-testid="car-headlights-btn"
              aria-pressed={carTest.headlightsManual}
              onClick={(e) => {
                e.currentTarget.blur();
                onToggleCarHeadlights();
              }}
              className={`flex min-h-[30px] items-center justify-center gap-1 rounded-md border px-1.5 py-1 font-mono text-[10px] font-semibold transition-colors whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 ${
                carTest.headlightsManual
                  ? 'border-sky-400/60 bg-sky-500/20 text-sky-200 hover:bg-sky-500/28'
                  : 'border-white/12 bg-white/[0.04] text-zinc-300 hover:bg-white/[0.08] hover:text-zinc-100'
              }`}
            >
              <Lightbulb className="h-3 w-3 shrink-0" aria-hidden="true" />
              <span>Фары (L)</span>
            </button>

            <button
              type="button"
              data-testid="car-hazard-btn"
              aria-pressed={carTest.hazard}
              onClick={(e) => {
                e.currentTarget.blur();
                onToggleCarHazard();
              }}
              className={`flex min-h-[30px] items-center justify-center gap-1 rounded-md border px-1.5 py-1 font-mono text-[10px] font-semibold transition-colors whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 ${
                carTest.hazard
                  ? 'border-amber-400/60 bg-amber-500/22 text-amber-200 hover:bg-amber-500/30'
                  : 'border-white/12 bg-white/[0.04] text-zinc-300 hover:bg-white/[0.08] hover:text-zinc-100'
              }`}
            >
              <AlertTriangle className="h-3 w-3 shrink-0" aria-hidden="true" />
              <span>Аварийка</span>
            </button>
          </div>
        </div>
      </div>
    </aside>
  );
}
