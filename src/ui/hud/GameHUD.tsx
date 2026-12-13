import {
  AlertTriangle,
  Car,
  Clock,
  Lightbulb,
  Map as MapIcon,
  Moon,
  Pause,
  Settings,
  Sun,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type { MutableRefObject } from 'react';
import type { CarTestUIState, GameMode } from '../../engine/GameEngine';
import type { DistrictInfo } from '../../navigation/GPSPathfinder';
import type { WantedLevel, WantedPhase } from '../../police/WantedSystem';
import { formatGameClock } from '../../world/dayNightMath';
import { MinimapWidget } from './MinimapWidget';

export type HudToastTone = 'neutral' | 'gps' | 'success' | 'warning';

export interface HudToastItem {
  id: number;
  text: string;
  tone: HudToastTone;
}

/**
 * Direct DOM refs mutated imperatively by GameEngine on every driving frame
 * so speed digits, gear badge, RPM bar & DRIFT indicator run smoothly at 60 FPS
 * with strictly ZERO React re-renders.
 */
export interface SpeedometerDomRefs {
  speedEl: HTMLSpanElement | null;
  gearEl: HTMLSpanElement | null;
  rpmFillEl: HTMLDivElement | null;
  driftEl: HTMLSpanElement | null;
  containerEl: HTMLElement | null;
}

export interface GameHUDProps {
  isMobileLayout: boolean;
  gameMode: GameMode;
  fps: number | null;
  timeHours: number;
  district: DistrictInfo;
  districtBanner: DistrictInfo | null;
  gpsDistanceMeters: number | null;
  hasGpsRoute: boolean;
  radarExpanded: boolean;
  vehicleHealth01: number;
  isVehicleFlooded: boolean;
  isSwimming: boolean;
  isSprinting: boolean;
  carTest: CarTestUIState;
  audioMuted: boolean;
  audioUnlocked: boolean;
  garageOpen: boolean;
  fullMapOpen: boolean;
  debugHudOpen: boolean;
  showFps: boolean;
  toasts: readonly HudToastItem[];
  /** Step 28 Police & Wanted state (hidden at 0★). */
  wantedLevel: WantedLevel;
  wantedPhase: WantedPhase;
  evasionProgress01: number;
  arrestProgress01: number;
  speedometerRefs: MutableRefObject<SpeedometerDomRefs>;
  onRadarCanvasMount: (canvas: HTMLCanvasElement | null) => void;
  onToggleAudio: () => void;
  onToggleGarage: () => void;
  onToggleFullMap: () => void;
  onToggleDebugHud: () => void;
  onTogglePause: () => void;
}

const MAX_WANTED_STARS = 3;

function WantedStarsSlot({
  wantedLevel,
  wantedPhase,
  evasionProgress01,
  isMobileLayout,
}: {
  wantedLevel: WantedLevel;
  wantedPhase: WantedPhase;
  evasionProgress01: number;
  isMobileLayout: boolean;
}) {
  if (wantedLevel <= 0) return null;

  const isEvading = wantedPhase === 'EVADING';
  const isChase = wantedPhase === 'ACTIVE_CHASE';

  return (
    <div
      data-testid="wanted-stars-slot"
      data-wanted-level={String(wantedLevel)}
      data-wanted-phase={wantedPhase}
      aria-label={`Уровень розыска: ${wantedLevel} из ${MAX_WANTED_STARS}`}
      className="flex flex-col items-end gap-1 pt-1.5 pointer-events-none select-none"
    >
      <div
        className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 shadow-lg ${
          isChase
            ? 'border-rose-400/50 bg-[#0a0e16]/88'
            : 'border-sky-400/45 bg-[#0a0e16]/86'
        }`}
      >
        {Array.from({ length: MAX_WANTED_STARS }).map((_, idx) => {
          const active = idx < wantedLevel;
          return (
            <svg
              key={idx}
              viewBox="0 0 24 24"
              className={`${isMobileLayout ? 'h-3.5 w-3.5' : 'h-4 w-4'} drop-shadow ${
                active
                  ? isEvading
                    ? 'text-sky-300 animate-pulse'
                    : 'text-zinc-50'
                  : 'text-zinc-700/55'
              }`}
              fill="currentColor"
              aria-hidden="true"
            >
              <path d="M12 2.2l2.92 5.92 6.53.95-4.72 4.6 1.11 6.5L12 17.1l-5.84 3.07 1.11-6.5-4.72-4.6 6.53-.95L12 2.2z" />
            </svg>
          );
        })}
      </div>

      {/* Slim evasion progress bar shown only during EVADING phase */}
      {isEvading && (
        <div
          data-testid="wanted-evading-bar"
          className="flex items-center gap-1.5 rounded border border-sky-400/35 bg-[#0a0e16]/88 px-1.5 py-0.5 shadow"
        >
          <span className="font-mono text-[9px] font-bold uppercase tracking-wider text-sky-300">
            Уход
          </span>
          <div className="h-1 w-12 overflow-hidden rounded-full bg-white/15">
            <div
              className="h-full rounded-full bg-sky-400 transition-[width] duration-150"
              style={{ width: `${Math.round(Math.max(4, evasionProgress01 * 100))}%` }}
            />
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * Step 27: Commercial-grade unified GTA V HUD (`GameHUD`).
 *
 * Layout guarantees (zero overlap on Desktop >= 768px & Mobile 390x844 / 844x390):
 * - Desktop:
 *   - Bottom-left: rotating GTA V `MinimapWidget` (216x146 -> 320x215 on `Z`) + status bars
 *   - Top-right: Game Clock, `[🔊][🚘][🗺][60 FPS ⚙]` + reserve `WantedStarsSlot`
 *   - Bottom-right (Drive): sleek digital speedometer + gear + RPM bar (imperative DOM refs)
 *   - Bottom-center: low-profile single-line hotkey legend (hidden when radar expanded)
 * - Mobile / Touch:
 *   - Top-left: compact `106x106` rotating `MinimapWidget`
 *   - Top-center (Drive): ultra-compact horizontal speed + gear + 3px RPM strip
 *   - Top-right: compact `[🔊][🚘][🗺][⚙]` cluster + reserve `WantedStarsSlot`
 *   - Bottom half: 100% free for `TouchControls`!
 */
export function GameHUD({
  isMobileLayout,
  gameMode,
  fps,
  timeHours,
  district,
  districtBanner,
  gpsDistanceMeters,
  hasGpsRoute,
  radarExpanded,
  vehicleHealth01,
  isVehicleFlooded,
  isSwimming,
  isSprinting,
  carTest,
  audioMuted,
  audioUnlocked,
  garageOpen,
  fullMapOpen,
  debugHudOpen,
  showFps,
  toasts,
  wantedLevel,
  wantedPhase,
  evasionProgress01,
  arrestProgress01,
  speedometerRefs,
  onRadarCanvasMount,
  onToggleAudio,
  onToggleGarage,
  onToggleFullMap,
  onToggleDebugHud,
  onTogglePause,
}: GameHUDProps) {
  const isNightHour = timeHours >= 20.2 || timeHours < 5.8;
  const clockLabel = formatGameClock(timeHours);

  const fpsColorClass =
    fps === null
      ? 'text-zinc-400'
      : fps >= 50
        ? 'text-emerald-400'
        : fps >= 30
          ? 'text-amber-400'
          : 'text-rose-400';

  const hideOverlaysForModal = fullMapOpen;

  return (
    <>
      {/* 1. GTA V Rotating Minimap (Desktop Bottom-Left / Mobile Top-Left) */}
      {!hideOverlaysForModal && (
        <MinimapWidget
          onCanvasMount={onRadarCanvasMount}
          onOpenFullMap={onToggleFullMap}
          isMobileLayout={isMobileLayout}
          expanded={!isMobileLayout && radarExpanded}
          gameMode={gameMode}
          district={district}
          gpsDistanceMeters={gpsDistanceMeters}
          vehicleHealth01={vehicleHealth01}
          isVehicleFlooded={isVehicleFlooded}
          isSwimming={isSwimming}
          isSprinting={isSprinting}
          wantedFlash={wantedLevel > 0 && wantedPhase === 'ACTIVE_CHASE'}
        />
      )}

      {/* 2. Top-Right Status Cluster + Reserve Step 28 Wanted Stars Slot */}
      {!hideOverlaysForModal && (
        <div
          data-testid="hud-top-right-cluster"
          className="fixed safe-top-right z-30 flex flex-col items-end pointer-events-none select-none"
        >
          <div className="flex items-center gap-1 sm:gap-1.5 pointer-events-auto">
            {/* Desktop Game Clock */}
            {!isMobileLayout && (
              <div
                data-testid="hud-top-clock"
                className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-white/14 bg-[#0a0e16]/86 px-2.5 font-mono text-xs font-bold tabular-nums text-zinc-100 shadow-lg"
              >
                {isNightHour ? (
                  <Moon className="h-3.5 w-3.5 text-sky-300 shrink-0" aria-hidden="true" />
                ) : (
                  <Sun className="h-3.5 w-3.5 text-amber-300 shrink-0" aria-hidden="true" />
                )}
                <span>{clockLabel}</span>
              </div>
            )}

            {/* Audio Mute Toggle (M) */}
            <button
              type="button"
              data-testid="toggle-audio-btn"
              aria-pressed={!audioMuted}
              onClick={(e) => {
                e.currentTarget.blur();
                onToggleAudio();
              }}
              title={
                audioMuted
                  ? 'Включить звук (M)'
                  : audioUnlocked
                    ? 'Выключить звук (M)'
                    : 'Нажмите для активации звука (M)'
              }
              aria-label={audioMuted ? 'Включить звук' : 'Выключить звук'}
              className={`relative inline-flex ${
                isMobileLayout ? 'h-7 w-7' : 'h-9 w-9'
              } items-center justify-center rounded-lg border bg-[#0a0e16]/86 shadow-lg transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 ${
                audioMuted
                  ? 'border-white/12 text-zinc-500 hover:bg-white/10 hover:text-zinc-200'
                  : 'border-sky-400/35 text-sky-300 hover:bg-sky-500/18 hover:text-sky-200'
              }`}
            >
              {audioMuted ? (
                <VolumeX className="h-3.5 w-3.5 sm:h-4 sm:w-4" aria-hidden="true" />
              ) : (
                <Volume2 className="h-3.5 w-3.5 sm:h-4 sm:w-4" aria-hidden="true" />
              )}
              {!audioMuted && !audioUnlocked && (
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-amber-400"
                />
              )}
            </button>

            {/* Quick Garage Toggle (Tab) */}
            <button
              type="button"
              data-testid="toggle-garage-btn"
              aria-pressed={garageOpen}
              onClick={(e) => {
                e.currentTarget.blur();
                onToggleGarage();
              }}
              title="Гараж / Спавнер авто (Tab)"
              aria-label="Открыть гараж"
              className={`inline-flex ${
                isMobileLayout ? 'h-7 w-7' : 'h-9 w-9'
              } items-center justify-center rounded-lg border bg-[#0a0e16]/86 shadow-lg transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 ${
                garageOpen
                  ? 'border-amber-400/75 bg-amber-500/24 text-amber-200'
                  : 'border-white/14 text-amber-300 hover:border-amber-400/45 hover:bg-amber-500/16'
              }`}
            >
              <Car className="h-3.5 w-3.5 sm:h-4 sm:w-4" aria-hidden="true" />
            </button>

            {/* Fullscreen Interactive City Map Toggle (N) */}
            <button
              type="button"
              data-testid="toggle-map-btn"
              aria-pressed={fullMapOpen}
              onClick={(e) => {
                e.currentTarget.blur();
                onToggleFullMap();
              }}
              title="Карта города и GPS-маршрут (N)"
              aria-label="Открыть карту города"
              className={`relative inline-flex ${
                isMobileLayout ? 'h-7 w-7' : 'h-9 w-9'
              } items-center justify-center rounded-lg border bg-[#0a0e16]/86 shadow-lg transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-fuchsia-400 ${
                hasGpsRoute
                  ? 'border-fuchsia-400/60 text-fuchsia-300 hover:bg-fuchsia-500/18'
                  : 'border-white/14 text-zinc-200 hover:bg-white/10 hover:text-white'
              }`}
            >
              <MapIcon className="h-3.5 w-3.5 sm:h-4 sm:w-4" aria-hidden="true" />
              {hasGpsRoute && (
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-fuchsia-400"
                />
              )}
            </button>

            {/* Collapsible Debug & World Monitor Drawer Toggle */}
            <button
              type="button"
              data-testid="toggle-debug-hud-btn"
              aria-expanded={debugHudOpen}
              onClick={(e) => {
                e.currentTarget.blur();
                onToggleDebugHud();
              }}
              title="Монитор и настройки мира"
              aria-label="Открыть панель монитора и настроек"
              className={`inline-flex ${
                isMobileLayout
                  ? 'h-7 w-7 justify-center'
                  : showFps
                    ? 'h-9 gap-1.5 px-2.5'
                    : 'h-9 w-9 justify-center'
              } items-center rounded-lg border bg-[#0a0e16]/86 font-mono text-xs font-bold tabular-nums shadow-lg transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 ${
                debugHudOpen
                  ? 'border-sky-400/70 bg-sky-500/20 text-sky-100'
                  : 'border-white/14 text-zinc-200 hover:bg-white/10 hover:text-white'
              }`}
            >
              {!isMobileLayout && showFps && (
                <span data-testid="hud-top-fps" className={fpsColorClass}>
                  {fps !== null ? `${Math.max(1, fps)} FPS` : '— FPS'}
                </span>
              )}
              <Settings className="h-3.5 w-3.5 text-zinc-300 shrink-0" aria-hidden="true" />
            </button>

            {/* Step 29: Pause Menu Button (Esc / P / Mobile Tap) */}
            <button
              type="button"
              data-testid="toggle-pause-btn"
              onClick={(e) => {
                e.currentTarget.blur();
                onTogglePause();
              }}
              title="Пауза и настройки (Esc / P)"
              aria-label="Открыть меню паузы"
              className={`inline-flex ${
                isMobileLayout ? 'h-7 w-7' : 'h-9 w-9'
              } items-center justify-center rounded-lg border border-white/14 bg-[#0a0e16]/86 text-zinc-100 shadow-lg transition-colors hover:border-[#ff8a54]/60 hover:bg-[#ff6b4a]/20 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#ff8a54]`}
            >
              <Pause className="h-3.5 w-3.5 sm:h-4 sm:w-4" aria-hidden="true" />
            </button>
          </div>

          {/* Step 28 Wanted Stars & Evasion Slot */}
          <WantedStarsSlot
            wantedLevel={wantedLevel}
            wantedPhase={wantedPhase}
            evasionProgress01={evasionProgress01}
            isMobileLayout={isMobileLayout}
          />
        </div>
      )}

      {/* 2b. Step 28 Arrest Progress Warning Bar (only when police are closing in < 7.5m while stopped) */}
      {!hideOverlaysForModal && wantedPhase !== 'BUSTED' && arrestProgress01 > 0.06 && (
        <div
          role="alert"
          data-testid="wanted-arrest-bar"
          className={`fixed left-1/2 z-30 -translate-x-1/2 pointer-events-none select-none w-[240px] sm:w-[290px] rounded-lg border border-rose-500/70 bg-[#120911]/92 px-3 py-2 shadow-2xl ${
            isMobileLayout ? 'top-16' : 'top-14'
          }`}
        >
          <div className="flex items-center justify-between gap-2 font-mono text-[10px] sm:text-[11px] font-black uppercase tracking-wider text-rose-200">
            <span>ЗАДЕРЖАНИЕ — УХОДИТЕ!</span>
            <span className="tabular-nums">{Math.round(arrestProgress01 * 100)}%</span>
          </div>
          <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-white/15">
            <div
              className="h-full rounded-full bg-rose-500 transition-[width] duration-75"
              style={{ width: `${Math.round(arrestProgress01 * 100)}%` }}
            />
          </div>
        </div>
      )}

      {/* 2c. Step 28 Cinematic BUSTED Overlay (strictly ZERO backdrop-filter!) */}
      {wantedPhase === 'BUSTED' && (
        <div
          role="alert"
          data-testid="wanted-busted-overlay"
          className="fixed inset-0 z-40 flex flex-col items-center justify-center pointer-events-none select-none"
          style={{
            background:
              'radial-gradient(circle at 50% 48%, rgba(15, 23, 42, 0.56) 10%, rgba(7, 9, 14, 0.86) 100%)',
          }}
        >
          <div className="rounded-xl border border-rose-500/55 bg-[#0c0e14]/92 px-8 py-5 text-center shadow-2xl">
            <div className="font-mono text-3xl sm:text-5xl font-black uppercase tracking-[0.22em] text-rose-500 drop-shadow">
              ЗАДЕРЖАН
            </div>
            <div className="mt-2 font-mono text-xs sm:text-sm font-medium tracking-wider text-zinc-300">
              Возврат в центр города…
            </div>
          </div>
        </div>
      )}

      {/* 3. Unified Digital Speedometer (DRIVING ONLY — strictly ONE speedometer, zero React 60Hz re-renders!) */}
      {!hideOverlaysForModal && gameMode === 'drive' && (
        <section
          ref={(el) => {
            speedometerRefs.current.containerEl = el;
          }}
          aria-label="Спидометр и передача"
          data-testid="hud-speedometer"
          data-drifting="false"
          className={
            isMobileLayout
              ? 'fixed safe-top-center left-[calc(50%-22px)] sm:left-1/2 -translate-x-1/2 z-20 pointer-events-none select-none rounded-lg border border-white/15 bg-[#0a0e16]/86 px-2 py-1 min-w-[88px] shadow-xl'
              : 'fixed safe-bottom-right z-20 pointer-events-none select-none rounded-lg border border-white/15 bg-[#0a0e16]/86 px-3.5 py-2.5 min-w-[186px] shadow-2xl'
          }
        >
          {isMobileLayout ? (
            /* Mobile ultra-compact top-center horizontal strip (clear of 106px radar & 144px top-right icons) */
            <div>
              <div className="flex items-baseline justify-between gap-1.5">
                <div className="flex items-baseline gap-0.5">
                  <span
                    ref={(el) => {
                      speedometerRefs.current.speedEl = el;
                    }}
                    data-testid="hud-speed-value"
                    className="font-mono text-lg font-black tabular-nums leading-none text-zinc-50"
                  >
                    0
                  </span>
                  <span className="font-mono text-[8px] font-bold tracking-wider text-zinc-400">
                    KM/H
                  </span>
                </div>
                <div className="flex items-center gap-1">
                  <span
                    ref={(el) => {
                      speedometerRefs.current.driftEl = el;
                    }}
                    data-testid="hud-drift-badge"
                    className="hidden rounded border border-orange-400/75 bg-orange-500/25 px-1 py-0.5 font-mono text-[8px] font-extrabold tracking-wider text-orange-300 leading-none"
                  >
                    DRIFT
                  </span>
                  <span
                    ref={(el) => {
                      speedometerRefs.current.gearEl = el;
                    }}
                    data-testid="hud-gear-value"
                    className="rounded border border-white/15 bg-white/[0.06] px-1 py-0.5 font-mono text-[10px] font-bold tabular-nums leading-none text-zinc-200"
                  >
                    N
                  </span>
                </div>
              </div>
              <div
                aria-hidden="true"
                className="mt-1 h-[3px] w-full overflow-hidden rounded-full bg-white/12"
              >
                <div
                  ref={(el) => {
                    speedometerRefs.current.rpmFillEl = el;
                  }}
                  className="h-full rounded-full bg-emerald-400"
                  style={{ width: '14%' }}
                />
              </div>
            </div>
          ) : (
            /* Desktop sleek bottom-right digital cluster */
            <div>
              <div className="flex items-end justify-between gap-3">
                <div className="flex items-baseline gap-1.5">
                  <span
                    ref={(el) => {
                      speedometerRefs.current.speedEl = el;
                    }}
                    data-testid="hud-speed-value"
                    className="font-mono text-4xl font-black tabular-nums leading-none tracking-tight text-zinc-50"
                  >
                    0
                  </span>
                  <span className="font-mono text-[10px] font-bold tracking-widest text-zinc-400">
                    KM/H
                  </span>
                </div>

                <div className="flex flex-col items-end gap-1">
                  <div className="flex items-center gap-1.5">
                    <span
                      ref={(el) => {
                        speedometerRefs.current.driftEl = el;
                      }}
                      data-testid="hud-drift-badge"
                      className="hidden rounded border border-orange-400/75 bg-orange-500/25 px-1.5 py-0.5 font-mono text-[10px] font-extrabold tracking-wider text-orange-300 leading-none"
                    >
                      DRIFT
                    </span>
                    <span
                      ref={(el) => {
                        speedometerRefs.current.gearEl = el;
                      }}
                      data-testid="hud-gear-value"
                      className="rounded border border-white/15 bg-white/[0.06] px-2 py-0.5 font-mono text-sm font-extrabold tabular-nums leading-none text-zinc-200"
                    >
                      N
                    </span>
                  </div>

                  {/* Subtle vehicle status micro-indicators */}
                  <div className="flex items-center gap-1.5 text-[10px] font-mono">
                    {carTest.headlightsManual && (
                      <span
                        title="Фары включены (L)"
                        className="inline-flex items-center text-sky-300"
                      >
                        <Lightbulb className="h-3 w-3" aria-hidden="true" />
                      </span>
                    )}
                    {carTest.hazard && (
                      <span
                        title="Аварийная сигнализация (H)"
                        className="inline-flex items-center text-amber-300"
                      >
                        <AlertTriangle className="h-3 w-3" aria-hidden="true" />
                      </span>
                    )}
                    <span className="text-zinc-400 max-w-[96px] truncate">
                      {carTest.vehicleName}
                    </span>
                  </div>
                </div>
              </div>

              {/* Crisp RPM bar */}
              <div
                aria-hidden="true"
                className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-white/12"
              >
                <div
                  ref={(el) => {
                    speedometerRefs.current.rpmFillEl = el;
                  }}
                  className="h-full rounded-full bg-emerald-400"
                  style={{ width: '14%' }}
                />
              </div>
            </div>
          )}
        </section>
      )}

      {/* 4. Cinematic District Transition Banner */}
      {!hideOverlaysForModal && districtBanner && (
        <div
          role="status"
          aria-live="polite"
          data-testid="district-banner"
          className={`fixed left-1/2 z-20 -translate-x-1/2 pointer-events-none select-none text-center ${
            isMobileLayout ? 'top-14' : 'top-6'
          }`}
        >
          <div className="rounded-lg border border-white/14 bg-[#0a0e16]/84 px-4 py-1.5 shadow-xl">
            <div className="font-mono text-xs sm:text-sm font-black uppercase tracking-[0.2em] text-zinc-50">
              {districtBanner.name}
            </div>
            <div className="text-[10px] font-medium tracking-wider text-zinc-400">
              {districtBanner.subtitle}
            </div>
          </div>
        </div>
      )}

      {/* 5. Unified Toast Queue (zero overlap with TouchControls & Minimap) */}
      {!hideOverlaysForModal && toasts.length > 0 && (
        <div
          aria-live="polite"
          data-testid="hud-toast-queue"
          className={`fixed left-1/2 z-30 -translate-x-1/2 flex flex-col items-center gap-1.5 pointer-events-none select-none ${
            isMobileLayout
              ? districtBanner
                ? 'top-28'
                : 'top-14'
              : 'bottom-16'
          }`}
        >
          {toasts.map((toast) => {
            const toneClass =
              toast.tone === 'gps'
                ? 'border-fuchsia-400/55 text-fuchsia-100'
                : toast.tone === 'success'
                  ? 'border-emerald-400/55 text-emerald-100'
                  : toast.tone === 'warning'
                    ? 'border-amber-400/60 text-amber-100'
                    : 'border-white/16 text-zinc-100';
            return (
              <div
                key={toast.id}
                role="status"
                data-testid="hud-toast-item"
                className={`rounded-lg border bg-[#0a0e16]/92 px-3 py-1.5 font-mono text-[11px] sm:text-xs font-semibold shadow-xl whitespace-nowrap ${toneClass}`}
              >
                {toast.text}
              </div>
            );
          })}
        </div>
      )}

      {/* 6. Subtle Desktop Bottom Hotkey Bar (hidden on Mobile & when Radar is Expanded) */}
      {!hideOverlaysForModal && !isMobileLayout && !radarExpanded && (
        <footer
          aria-label="Подсказка управления"
          data-testid="hud-hotkey-bar"
          className="fixed safe-bottom-center left-1/2 z-20 -translate-x-1/2 max-w-[calc(100vw-30rem)] rounded-lg border border-white/10 bg-[#0a0e16]/76 px-3 py-1.5 text-[11px] text-zinc-300 shadow-lg pointer-events-none select-none"
        >
          {gameMode === 'drive' ? (
            <div className="flex items-center justify-center gap-x-2 whitespace-nowrap overflow-hidden">
              <span>
                <kbd className="font-mono font-bold text-zinc-100">WASD</kbd>{' '}
                <span className="text-zinc-400">Езда</span>
              </span>
              <span className="text-zinc-600">·</span>
              <span>
                <kbd className="font-mono font-bold text-orange-300">Space</kbd>{' '}
                <span className="text-zinc-400">Дрифт</span>
              </span>
              <span className="text-zinc-600">·</span>
              <span>
                <kbd className="font-mono font-bold text-amber-300">F</kbd>{' '}
                <span className="text-zinc-400">Выйти</span>
              </span>
              <span className="text-zinc-600">·</span>
              <span>
                <kbd className="font-mono font-bold text-sky-300">C</kbd>{' '}
                <span className="text-zinc-400">Вид</span>
              </span>
              <span className="text-zinc-600">·</span>
              <span>
                <kbd className="font-mono font-bold text-zinc-100">G</kbd>{' '}
                <span className="text-zinc-400">Сигнал</span>
              </span>
              <span className="text-zinc-600">·</span>
              <span>
                <kbd className="font-mono font-bold text-emerald-300">H</kbd>{' '}
                <span className="text-zinc-400">Ремонт</span>
              </span>
              <span className="text-zinc-600">·</span>
              <span>
                <kbd className="font-mono font-bold text-zinc-100">Z</kbd>{' '}
                <span className="text-zinc-400">Радар</span>
              </span>
              <span className="text-zinc-600">·</span>
              <span>
                <kbd className="font-mono font-bold text-fuchsia-300">N</kbd>{' '}
                <span className="text-zinc-400">Карта</span>
              </span>
            </div>
          ) : gameMode === 'onfoot' ? (
            <div className="flex items-center justify-center gap-x-2 whitespace-nowrap overflow-hidden">
              <span>
                <kbd className="font-mono font-bold text-zinc-100">WASD</kbd>{' '}
                <span className="text-zinc-400">Ходьба</span>
              </span>
              <span className="text-zinc-600">·</span>
              <span>
                <kbd className="font-mono font-bold text-emerald-300">Shift</kbd>{' '}
                <span className="text-zinc-400">Бег</span>
              </span>
              <span className="text-zinc-600">·</span>
              <span>
                <kbd className="font-mono font-bold text-amber-300">F</kbd>{' '}
                <span className="text-zinc-400">Сесть</span>
              </span>
              <span className="text-zinc-600">·</span>
              <span>
                <kbd className="font-mono font-bold text-zinc-100">Z</kbd>{' '}
                <span className="text-zinc-400">Радар</span>
              </span>
              <span className="text-zinc-600">·</span>
              <span>
                <kbd className="font-mono font-bold text-fuchsia-300">N</kbd>{' '}
                <span className="text-zinc-400">Карта</span>
              </span>
              <span className="text-zinc-600">·</span>
              <span>
                <kbd className="font-mono font-bold text-amber-300">Tab</kbd>{' '}
                <span className="text-zinc-400">Гараж</span>
              </span>
            </div>
          ) : (
            <div className="flex items-center justify-center gap-x-2 whitespace-nowrap overflow-hidden">
              <span>
                <kbd className="font-mono font-bold text-zinc-100">WASD + QE</kbd>{' '}
                <span className="text-zinc-400">Полёт</span>
              </span>
              <span className="text-zinc-600">·</span>
              <span>
                <kbd className="font-mono font-bold text-sky-300">V</kbd>{' '}
                <span className="text-zinc-400">В игру</span>
              </span>
              <span className="text-zinc-600">·</span>
              <span>
                <kbd className="font-mono font-bold text-fuchsia-300">N</kbd>{' '}
                <span className="text-zinc-400">Карта</span>
              </span>
              <span className="text-zinc-600">·</span>
              <span className="inline-flex items-center gap-1 text-zinc-400">
                <Clock className="h-3 w-3 text-amber-300" aria-hidden="true" />
                <kbd className="font-mono font-bold text-zinc-100">T</kbd> Время
              </span>
            </div>
          )}
        </footer>
      )}
    </>
  );
}
