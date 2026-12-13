import {
  Car,
  Compass,
  Gamepad2,
  Home,
  Map as MapIcon,
  MapPin,
  Moon,
  Play,
  RotateCcw,
  ShieldOff,
  SlidersHorizontal,
  Sun,
  Sunrise,
  Sunset,
  Volume2,
  VolumeX,
  Wrench,
} from 'lucide-react';
import { useState } from 'react';
import type { CityTeleportId } from '../../engine/GameEngine';
import type { WantedLevel } from '../../police/WantedSystem';
import {
  type CityDensityId,
  type GraphicsPresetId,
  type GraphicsSettingsConfig,
  type ShadowQualityId,
  GRAPHICS_PRESET_SPECS,
  applyManualGraphicsPatch,
  formatGraphicsSummaryLabel,
} from '../../settings/GraphicsSettings';
import { type TimePresetId, formatGameClock } from '../../world/dayNightMath';
import { ControlsGuide } from './ControlsGuide';

export type PauseMenuTab = 'game' | 'graphics' | 'audio' | 'controls';

export interface PauseMenuProps {
  isMobileLayout: boolean;
  districtName: string;
  timeHours: number;
  activeTimePresetId: TimePresetId;
  timePaused: boolean;
  timeScale: number;
  wantedLevel: WantedLevel;
  graphicsSettings: GraphicsSettingsConfig;
  recommendedPreset: GraphicsPresetId;
  audioMuted: boolean;
  audioMasterVolume: number;
  audioEngineVolume: number;
  audioSfxVolume: number;
  audioAmbientVolume: number;
  onResume: () => void;
  onReturnToMainMenu: () => void;
  onSelectTimePreset: (id: TimePresetId) => void;
  onSetTimeSpeedMode: (mode: 'pause' | '1x' | '5x') => void;
  onOpenFullMap: () => void;
  onOpenGarage: () => void;
  onRepairVehicle: () => void;
  onClearWanted: () => void;
  onTeleportZone: (zone: CityTeleportId) => void;
  onSelectGraphicsPreset: (preset: GraphicsPresetId) => void;
  onResetAutoGraphicsPreset: () => void;
  onUpdateGraphicsConfig: (next: GraphicsSettingsConfig) => void;
  onResetAllSettings: () => void;
  onToggleAudioMuted: () => void;
  onMasterVolumeChange: (v: number) => void;
  onChannelVolumeChange: (
    channel: 'engineVolume' | 'sfxVolume' | 'ambientVolume',
    v: number
  ) => void;
}

const TABS: ReadonlyArray<{
  id: PauseMenuTab;
  label: string;
  icon: typeof Play;
}> = [
  { id: 'game', label: 'Игра', icon: Compass },
  { id: 'graphics', label: 'Графика', icon: SlidersHorizontal },
  { id: 'audio', label: 'Звук', icon: Volume2 },
  { id: 'controls', label: 'Управление', icon: Gamepad2 },
];

const TIME_PRESET_BUTTONS: ReadonlyArray<{
  id: TimePresetId;
  label: string;
  icon: typeof Sun;
}> = [
  { id: 'morning', label: 'Рассвет', icon: Sunrise },
  { id: 'day', label: 'День', icon: Sun },
  { id: 'sunset', label: 'Закат', icon: Sunset },
  { id: 'night', label: 'Ночь', icon: Moon },
];

const TELEPORT_ZONES: ReadonlyArray<{
  id: CityTeleportId;
  title: string;
  subtitle: string;
}> = [
  { id: 'downtown', title: 'Downtown', subtitle: 'Небоскрёбы и авеню' },
  { id: 'waterfront', title: 'Набережная и Пирс', subtitle: 'Пляж, пальмы и океан' },
  { id: 'park', title: 'Центральный парк', subtitle: 'Пруд и зелёные аллеи' },
  { id: 'highway', title: 'Кольцевое шоссе', subtitle: 'Скоростная трасса' },
];

const PRESET_ORDER: readonly GraphicsPresetId[] = ['low', 'medium', 'high'];

const SHADOW_OPTIONS: ReadonlyArray<{ id: ShadowQualityId; label: string }> = [
  { id: 'off', label: 'Выкл' },
  { id: 'medium', label: 'Средние' },
  { id: 'high', label: 'Высокие' },
];

const DENSITY_OPTIONS: ReadonlyArray<{ id: CityDensityId; label: string }> = [
  { id: 'low', label: 'Низкая' },
  { id: 'medium', label: 'Средняя' },
  { id: 'high', label: 'Высокая' },
];

function inferCurrentDensityId(cfg: GraphicsSettingsConfig): CityDensityId {
  if (cfg.trafficDensity <= 10 && cfg.pedestrianDensity <= 24) return 'low';
  if (cfg.trafficDensity >= 22 && cfg.pedestrianDensity >= 65) return 'high';
  return 'medium';
}

/**
 * Step 29: Fullscreen Pause Menu (active ONLY while WebGL simulation loop is completely frozen,
 * so subtle backdrop-filter blur adds zero runtime frame-rate overhead).
 */
export function PauseMenu({
  isMobileLayout,
  districtName,
  timeHours,
  activeTimePresetId,
  timePaused,
  timeScale,
  wantedLevel,
  graphicsSettings,
  recommendedPreset,
  audioMuted,
  audioMasterVolume,
  audioEngineVolume,
  audioSfxVolume,
  audioAmbientVolume,
  onResume,
  onReturnToMainMenu,
  onSelectTimePreset,
  onSetTimeSpeedMode,
  onOpenFullMap,
  onOpenGarage,
  onRepairVehicle,
  onClearWanted,
  onTeleportZone,
  onSelectGraphicsPreset,
  onResetAutoGraphicsPreset,
  onUpdateGraphicsConfig,
  onResetAllSettings,
  onToggleAudioMuted,
  onMasterVolumeChange,
  onChannelVolumeChange,
}: PauseMenuProps) {
  const [activeTab, setActiveTab] = useState<PauseMenuTab>('game');

  const currentDensity = inferCurrentDensityId(graphicsSettings);
  const activeTimeSpeedMode: 'pause' | '1x' | '5x' = timePaused
    ? 'pause'
    : timeScale >= 4
      ? '5x'
      : '1x';

  return (
    <section
      role="dialog"
      aria-modal="true"
      aria-label="Меню паузы"
      data-testid="pause-menu"
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#050812]/72 p-2.5 sm:p-6 backdrop-blur-[10px] select-none"
    >
      <div className="flex w-full max-w-[780px] max-h-[calc(100dvh-20px)] sm:max-h-[calc(100dvh-48px)] flex-col overflow-hidden rounded-2xl border border-white/15 bg-[#0a0f1c]/95 text-zinc-100 shadow-2xl">
        {/* Top Bar */}
        <header className="flex items-center justify-between gap-3 border-b border-white/10 px-4 py-3.5 sm:px-6">
          <div>
            <div className="flex items-center gap-2">
              <span className="h-2 w-2 rounded-full bg-[#ff734a]" />
              <h2 className="text-lg sm:text-xl font-black uppercase tracking-[0.16em] text-white">
                ПАУЗА
              </h2>
            </div>
            <p className="mt-0.5 font-mono text-[11px] text-zinc-400">
              {districtName} · {formatGameClock(timeHours)} ·{' '}
              {formatGraphicsSummaryLabel(graphicsSettings)}
            </p>
          </div>

          <button
            type="button"
            data-testid="pause-resume-btn"
            onClick={onResume}
            className="inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs sm:text-sm font-black uppercase tracking-wider text-[#090c14] shadow-lg transition-transform hover:scale-[1.02] active:scale-[0.98]"
            style={{
              background: 'linear-gradient(100deg, #ff5e47 0%, #ff8f42 56%, #ffd166 100%)',
            }}
          >
            <Play className="h-3.5 w-3.5 fill-current shrink-0" aria-hidden="true" />
            <span>Продолжить</span>
          </button>
        </header>

        {/* 4 Navigation Tabs */}
        <nav
          role="tablist"
          aria-label="Разделы паузы"
          className="grid grid-cols-4 gap-1 border-b border-white/10 bg-black/30 px-2.5 py-2 sm:px-6"
        >
          {TABS.map(({ id, label, icon: Icon }) => {
            const selected = activeTab === id;
            return (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={selected}
                data-testid={`pause-tab-${id}`}
                onClick={() => setActiveTab(id)}
                className={`inline-flex flex-col sm:flex-row items-center justify-center gap-0.5 sm:gap-1.5 rounded-lg px-1 sm:px-2 py-1.5 sm:py-2 text-[10px] sm:text-xs font-bold leading-tight transition-colors ${
                  selected
                    ? 'bg-[#ff6b4a]/22 text-[#ffd4b8] ring-1 ring-[#ff6b4a]/60'
                    : 'text-zinc-400 hover:bg-white/[0.06] hover:text-zinc-100'
                }`}
              >
                <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>{label}</span>
              </button>
            );
          })}
        </nav>

        {/* Scrollable Tab Panel Body */}
        <div
          style={{ touchAction: 'pan-y', overscrollBehavior: 'contain' }}
          className="flex-1 overflow-y-auto px-4 py-4 sm:px-6 sm:py-5"
        >
          {/* TAB 1: GAME */}
          {activeTab === 'game' && (
            <div data-testid="pause-panel-game" className="flex flex-col gap-4">
              {/* Time of Day & Simulation Speed */}
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                <div className="rounded-xl border border-white/10 bg-white/[0.03] p-3.5">
                  <div className="mb-2.5 font-mono text-[10px] font-bold uppercase tracking-[0.2em] text-zinc-400">
                    Время суток
                  </div>
                  <div className="grid grid-cols-4 gap-1.5">
                    {TIME_PRESET_BUTTONS.map(({ id, label, icon: Icon }) => {
                      const active = activeTimePresetId === id;
                      return (
                        <button
                          key={id}
                          type="button"
                          data-testid={`pause-time-${id}`}
                          aria-pressed={active}
                          onClick={() => onSelectTimePreset(id)}
                          className={`flex flex-col items-center gap-1 rounded-lg border py-2 px-1 text-[11px] font-semibold transition-colors ${
                            active
                              ? 'border-[#ff8a54]/75 bg-[#ff6b4a]/22 text-[#ffd8bf]'
                              : 'border-white/10 bg-white/[0.04] text-zinc-300 hover:bg-white/[0.09]'
                          }`}
                        >
                          <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                          <span>{label}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="rounded-xl border border-white/10 bg-white/[0.03] p-3.5">
                  <div className="mb-2.5 font-mono text-[10px] font-bold uppercase tracking-[0.2em] text-zinc-400">
                    Ход времени
                  </div>
                  <div className="grid grid-cols-3 gap-1.5">
                    {(
                      [
                        { id: 'pause', label: 'Стоп' },
                        { id: '1x', label: '1× Норма' },
                        { id: '5x', label: '5× Быстро' },
                      ] as const
                    ).map((opt) => {
                      const active = activeTimeSpeedMode === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          aria-pressed={active}
                          onClick={() => onSetTimeSpeedMode(opt.id)}
                          className={`rounded-lg border py-2.5 px-2 text-xs font-bold transition-colors ${
                            active
                              ? 'border-sky-400/70 bg-sky-500/20 text-sky-100'
                              : 'border-white/10 bg-white/[0.04] text-zinc-300 hover:bg-white/[0.09]'
                          }`}
                        >
                          {opt.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>

              {/* Quick Actions */}
              <div className="rounded-xl border border-white/10 bg-white/[0.03] p-3.5">
                <div className="mb-2.5 font-mono text-[10px] font-bold uppercase tracking-[0.2em] text-zinc-400">
                  Быстрые действия
                </div>
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                  <button
                    type="button"
                    data-testid="pause-action-map"
                    onClick={onOpenFullMap}
                    className="flex flex-col items-center justify-center gap-1.5 rounded-xl border border-white/10 bg-white/[0.05] px-3 py-3 text-xs font-semibold text-zinc-100 transition-colors hover:border-fuchsia-400/50 hover:bg-fuchsia-500/15"
                  >
                    <MapIcon className="h-4 w-4 text-fuchsia-300" aria-hidden="true" />
                    <span>Карта города</span>
                  </button>

                  <button
                    type="button"
                    data-testid="pause-action-garage"
                    onClick={onOpenGarage}
                    className="flex flex-col items-center justify-center gap-1.5 rounded-xl border border-white/10 bg-white/[0.05] px-3 py-3 text-xs font-semibold text-zinc-100 transition-colors hover:border-amber-400/50 hover:bg-amber-500/15"
                  >
                    <Car className="h-4 w-4 text-amber-300" aria-hidden="true" />
                    <span>Быстрый гараж</span>
                  </button>

                  <button
                    type="button"
                    data-testid="pause-action-repair"
                    onClick={onRepairVehicle}
                    className="flex flex-col items-center justify-center gap-1.5 rounded-xl border border-white/10 bg-white/[0.05] px-3 py-3 text-xs font-semibold text-zinc-100 transition-colors hover:border-emerald-400/50 hover:bg-emerald-500/15"
                  >
                    <Wrench className="h-4 w-4 text-emerald-300" aria-hidden="true" />
                    <span>Починить авто</span>
                  </button>

                  <button
                    type="button"
                    data-testid="pause-action-clear-wanted"
                    disabled={wantedLevel === 0}
                    onClick={onClearWanted}
                    className={`flex flex-col items-center justify-center gap-1.5 rounded-xl border px-3 py-3 text-xs font-semibold transition-colors ${
                      wantedLevel > 0
                        ? 'border-rose-400/45 bg-rose-500/15 text-rose-100 hover:bg-rose-500/25'
                        : 'border-white/8 bg-white/[0.02] text-zinc-500 cursor-not-allowed'
                    }`}
                  >
                    <ShieldOff className="h-4 w-4 shrink-0" aria-hidden="true" />
                    <span>
                      {wantedLevel > 0 ? `Снять ${wantedLevel}★` : 'Розыска нет'}
                    </span>
                  </button>
                </div>
              </div>

              {/* Fast City Teleportation */}
              <div className="rounded-xl border border-white/10 bg-white/[0.03] p-3.5">
                <div className="mb-2.5 font-mono text-[10px] font-bold uppercase tracking-[0.2em] text-zinc-400">
                  Быстрая телепортация по городу
                </div>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {TELEPORT_ZONES.map((zone) => (
                    <button
                      key={zone.id}
                      type="button"
                      data-testid={`teleport-${zone.id}`}
                      onClick={() => onTeleportZone(zone.id)}
                      className="flex items-center gap-3 rounded-xl border border-white/10 bg-white/[0.04] px-3.5 py-2.5 text-left transition-colors hover:border-[#ff8a54]/55 hover:bg-[#ff6b4a]/14"
                    >
                      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[#ff6b4a]/16 text-[#ff9f68]">
                        <MapPin className="h-4 w-4" aria-hidden="true" />
                      </span>
                      <span className="min-w-0">
                        <span className="block text-xs font-bold text-zinc-100 truncate">
                          {zone.title}
                        </span>
                        <span className="block text-[11px] text-zinc-400 truncate">
                          {zone.subtitle}
                        </span>
                      </span>
                    </button>
                  ))}
                </div>
              </div>

              {/* Footer Return to Main Menu */}
              <div className="flex items-center justify-end border-t border-white/10 pt-3">
                <button
                  type="button"
                  data-testid="pause-main-menu-btn"
                  onClick={onReturnToMainMenu}
                  className="inline-flex items-center gap-2 rounded-xl border border-white/14 bg-white/[0.05] px-4 py-2.5 text-xs font-bold text-zinc-200 transition-colors hover:border-rose-400/50 hover:bg-rose-500/15 hover:text-rose-100"
                >
                  <Home className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>В главное меню</span>
                </button>
              </div>
            </div>
          )}

          {/* TAB 2: GRAPHICS (LIVE!) */}
          {activeTab === 'graphics' && (
            <div data-testid="pause-panel-graphics" className="flex flex-col gap-4">
              {/* Preset Selector */}
              <div className="rounded-xl border border-white/10 bg-white/[0.03] p-3.5">
                <div className="mb-2.5 flex items-center justify-between gap-2">
                  <span className="font-mono text-[10px] font-bold uppercase tracking-[0.2em] text-zinc-400">
                    Пресет графики (применяется мгновенно)
                  </span>
                  <button
                    type="button"
                    data-testid="pause-graphics-auto"
                    onClick={onResetAutoGraphicsPreset}
                    className="rounded-md border border-sky-400/35 bg-sky-500/12 px-2 py-1 font-mono text-[10px] font-bold text-sky-200 hover:bg-sky-500/22"
                  >
                    Авто: {GRAPHICS_PRESET_SPECS[recommendedPreset].label}
                  </button>
                </div>

                <div className="grid grid-cols-3 gap-2">
                  {PRESET_ORDER.map((presetId) => {
                    const spec = GRAPHICS_PRESET_SPECS[presetId];
                    const active =
                      !graphicsSettings.isCustomOverride && graphicsSettings.preset === presetId;
                    return (
                      <button
                        key={presetId}
                        type="button"
                        data-testid={`pause-graphics-${presetId}`}
                        aria-pressed={active}
                        onClick={() => onSelectGraphicsPreset(presetId)}
                        className={`rounded-xl border px-3 py-2.5 text-left transition-colors ${
                          active
                            ? 'border-[#ff8a54]/80 bg-[#ff6b4a]/22 text-white'
                            : 'border-white/10 bg-white/[0.04] text-zinc-300 hover:bg-white/[0.09]'
                        }`}
                      >
                        <div className="text-xs sm:text-sm font-extrabold">{spec.label}</div>
                        <div className="mt-0.5 font-mono text-[10px] text-zinc-400">
                          DPR {spec.pixelRatioCap}× · Трафик {spec.trafficDensity} · Люди{' '}
                          {spec.pedestrianDensity}
                        </div>
                      </button>
                    );
                  })}
                </div>
                <p className="mt-2.5 text-xs text-zinc-400">
                  {GRAPHICS_PRESET_SPECS[graphicsSettings.preset].subtitle}
                </p>
              </div>

              {/* Fine-Grained Live Controls */}
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                {/* Bloom & FPS toggles */}
                <div className="flex flex-col gap-2.5 rounded-xl border border-white/10 bg-white/[0.03] p-3.5">
                  <div className="flex items-center justify-between gap-3">
                    <div>
                      <div className="text-xs font-bold text-zinc-100">Свечение (Bloom)</div>
                      <div className="text-[11px] text-zinc-400">
                        Неон, фары, светофоры и мигалки
                      </div>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={graphicsSettings.bloomEnabled}
                      data-testid="toggle-graphics-bloom"
                      onClick={() =>
                        onUpdateGraphicsConfig(
                          applyManualGraphicsPatch(
                            graphicsSettings,
                            { bloomEnabled: !graphicsSettings.bloomEnabled },
                            isMobileLayout
                          )
                        )
                      }
                      className={`h-7 w-12 shrink-0 rounded-full border p-0.5 transition-colors ${
                        graphicsSettings.bloomEnabled
                          ? 'border-[#ff8a54] bg-[#ff6b4a]/80'
                          : 'border-white/20 bg-white/10'
                      }`}
                    >
                      <span
                        className={`block h-5 w-5 rounded-full bg-white shadow transition-transform ${
                          graphicsSettings.bloomEnabled ? 'translate-x-5' : 'translate-x-0'
                        }`}
                      />
                    </button>
                  </div>

                  <div className="h-px bg-white/10" />

                  <div className="flex items-center justify-between gap-3">
                    <div>
                      <div className="text-xs font-bold text-zinc-100">Счётчик FPS в HUD</div>
                      <div className="text-[11px] text-zinc-400">
                        Показывать частоту кадров сверху справа
                      </div>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={graphicsSettings.showFps}
                      data-testid="toggle-graphics-fps"
                      onClick={() =>
                        onUpdateGraphicsConfig(
                          applyManualGraphicsPatch(
                            graphicsSettings,
                            { showFps: !graphicsSettings.showFps },
                            isMobileLayout
                          )
                        )
                      }
                      className={`h-7 w-12 shrink-0 rounded-full border p-0.5 transition-colors ${
                        graphicsSettings.showFps
                          ? 'border-emerald-400 bg-emerald-500/80'
                          : 'border-white/20 bg-white/10'
                      }`}
                    >
                      <span
                        className={`block h-5 w-5 rounded-full bg-white shadow transition-transform ${
                          graphicsSettings.showFps ? 'translate-x-5' : 'translate-x-0'
                        }`}
                      />
                    </button>
                  </div>
                </div>

                {/* Shadows & City Density */}
                <div className="flex flex-col gap-3 rounded-xl border border-white/10 bg-white/[0.03] p-3.5">
                  <div>
                    <div className="mb-1.5 text-xs font-bold text-zinc-100">Динамические тени</div>
                    <div className="grid grid-cols-3 gap-1.5">
                      {SHADOW_OPTIONS.map((opt) => {
                        const active = graphicsSettings.shadowQuality === opt.id;
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            data-testid={`graphics-shadow-${opt.id}`}
                            aria-pressed={active}
                            onClick={() =>
                              onUpdateGraphicsConfig(
                                applyManualGraphicsPatch(
                                  graphicsSettings,
                                  { shadowQuality: opt.id },
                                  isMobileLayout
                                )
                              )
                            }
                            className={`rounded-lg border py-1.5 text-xs font-semibold transition-colors ${
                              active
                                ? 'border-[#ff8a54]/75 bg-[#ff6b4a]/22 text-[#ffd8bf]'
                                : 'border-white/10 bg-white/[0.04] text-zinc-300 hover:bg-white/[0.09]'
                            }`}
                          >
                            {opt.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div>
                    <div className="mb-1.5 text-xs font-bold text-zinc-100">
                      Плотность трафика и жителей
                    </div>
                    <div className="grid grid-cols-3 gap-1.5">
                      {DENSITY_OPTIONS.map((opt) => {
                        const active = currentDensity === opt.id;
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            data-testid={`graphics-density-${opt.id}`}
                            aria-pressed={active}
                            onClick={() =>
                              onUpdateGraphicsConfig(
                                applyManualGraphicsPatch(
                                  graphicsSettings,
                                  { cityDensity: opt.id },
                                  isMobileLayout
                                )
                              )
                            }
                            className={`rounded-lg border py-1.5 text-xs font-semibold transition-colors ${
                              active
                                ? 'border-sky-400/75 bg-sky-500/20 text-sky-100'
                                : 'border-white/10 bg-white/[0.04] text-zinc-300 hover:bg-white/[0.09]'
                            }`}
                          >
                            {opt.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>
              </div>

              {/* Camera Sensitivity Slider */}
              <div className="rounded-xl border border-white/10 bg-white/[0.03] p-3.5">
                <div className="mb-2 flex items-center justify-between">
                  <div>
                    <div className="text-xs font-bold text-zinc-100">Чувствительность камеры</div>
                    <div className="text-[11px] text-zinc-400">
                      Для мыши и сенсорного обзора (пешком, авто и FreeCam)
                    </div>
                  </div>
                  <span className="font-mono text-xs font-bold tabular-nums text-[#ffb870]">
                    {graphicsSettings.cameraSensitivity.toFixed(2)}×
                  </span>
                </div>
                <input
                  type="range"
                  min={50}
                  max={200}
                  step={5}
                  value={Math.round(graphicsSettings.cameraSensitivity * 100)}
                  aria-label="Чувствительность камеры"
                  onChange={(e) =>
                    onUpdateGraphicsConfig(
                      applyManualGraphicsPatch(
                        graphicsSettings,
                        { cameraSensitivity: Number(e.target.value) / 100 },
                        isMobileLayout
                      )
                    )
                  }
                  className="h-1.5 w-full cursor-pointer accent-[#ff7b4a]"
                />
              </div>

              {/* Factory Reset Button */}
              <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between rounded-xl border border-white/10 bg-black/25 px-3.5 py-2.5">
                <div className="text-[11px] text-zinc-400">
                  Вернуть авто-пресет графики, громкость и физику авто к заводским значениям
                </div>
                <button
                  type="button"
                  data-testid="pause-reset-defaults-btn"
                  onClick={onResetAllSettings}
                  className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-lg border border-white/15 bg-white/[0.06] px-3 py-1.5 text-[11px] font-bold text-zinc-100 transition-colors hover:border-[#ff8a54]/50 hover:bg-[#ff6b4a]/15 hover:text-[#ffd8bf]"
                >
                  <RotateCcw className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>Сбросить настройки по умолчанию</span>
                </button>
              </div>
            </div>
          )}

          {/* TAB 3: AUDIO */}
          {activeTab === 'audio' && (
            <div data-testid="pause-panel-audio" className="flex flex-col gap-3.5">
              <div className="flex items-center justify-between rounded-xl border border-white/10 bg-white/[0.03] p-3.5">
                <div>
                  <div className="text-sm font-bold text-zinc-100">Звуковая система</div>
                  <div className="text-xs text-zinc-400">
                    Процедурный звук двигателя, шин, полиции и атмосферы города
                  </div>
                </div>
                <button
                  type="button"
                  data-testid="pause-audio-mute-btn"
                  onClick={onToggleAudioMuted}
                  className={`inline-flex items-center gap-2 rounded-xl border px-3.5 py-2 text-xs font-bold transition-colors ${
                    audioMuted
                      ? 'border-white/14 bg-white/[0.05] text-zinc-400'
                      : 'border-sky-400/55 bg-sky-500/20 text-sky-100'
                  }`}
                >
                  {audioMuted ? (
                    <>
                      <VolumeX className="h-4 w-4" aria-hidden="true" />
                      <span>Выключен</span>
                    </>
                  ) : (
                    <>
                      <Volume2 className="h-4 w-4" aria-hidden="true" />
                      <span>Включён</span>
                    </>
                  )}
                </button>
              </div>

              <div className="grid grid-cols-1 gap-3 rounded-xl border border-white/10 bg-white/[0.03] p-4">
                {(
                  [
                    {
                      id: 'master',
                      label: 'Общая громкость',
                      sub: 'Главный микшер всех каналов',
                      value: audioMasterVolume,
                      onChange: onMasterVolumeChange,
                    },
                    {
                      id: 'engine',
                      label: 'Двигатель и дрифт',
                      sub: 'Мотор по оборотам, переключения и визг шин',
                      value: audioEngineVolume,
                      onChange: (v: number) => onChannelVolumeChange('engineVolume', v),
                    },
                    {
                      id: 'sfx',
                      label: 'Эффекты и сирены',
                      sub: 'Аварии, клаксоны, полиция, шаги и брызги',
                      value: audioSfxVolume,
                      onChange: (v: number) => onChannelVolumeChange('sfxVolume', v),
                    },
                    {
                      id: 'ambient',
                      label: 'Город и океан',
                      sub: 'Шум прибоя, ветер и фоновая атмосфера улиц',
                      value: audioAmbientVolume,
                      onChange: (v: number) => onChannelVolumeChange('ambientVolume', v),
                    },
                  ] as const
                ).map((slider) => (
                  <div key={slider.id} className="flex flex-col gap-1.5">
                    <div className="flex items-baseline justify-between gap-2">
                      <div>
                        <span className="text-xs font-bold text-zinc-100">{slider.label}</span>
                        <span className="ml-2 text-[11px] text-zinc-400 hidden sm:inline">
                          {slider.sub}
                        </span>
                      </div>
                      <span className="font-mono text-xs font-bold tabular-nums text-zinc-200">
                        {Math.round(slider.value * 100)}%
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={100}
                      value={Math.round(slider.value * 100)}
                      aria-label={slider.label}
                      data-testid={`audio-slider-${slider.id}`}
                      onChange={(e) => slider.onChange(Number(e.target.value) / 100)}
                      className="h-1.5 w-full cursor-pointer accent-[#ff7b4a]"
                    />
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* TAB 4: CONTROLS */}
          {activeTab === 'controls' && (
            <div data-testid="pause-panel-controls">
              <ControlsGuide defaultDevice={isMobileLayout ? 'mobile' : 'pc'} />
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
