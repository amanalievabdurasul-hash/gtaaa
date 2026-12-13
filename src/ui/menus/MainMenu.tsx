import {
  ChevronLeft,
  Gamepad2,
  Play,
  SlidersHorizontal,
  Sunrise,
  Sun,
  Sunset,
  Moon,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { useState } from 'react';
import {
  type GraphicsPresetId,
  type GraphicsSettingsConfig,
  GRAPHICS_PRESET_SPECS,
  formatGraphicsSummaryLabel,
} from '../../settings/GraphicsSettings';
import type { TimePresetId } from '../../world/dayNightMath';
import { ControlsGuide } from './ControlsGuide';

export interface MainMenuProps {
  isMobileLayout: boolean;
  activeTimePresetId: TimePresetId;
  graphicsSettings: GraphicsSettingsConfig;
  recommendedPreset: GraphicsPresetId;
  audioMuted: boolean;
  audioMasterVolume: number;
  onPlay: () => void;
  onSelectTimePreset: (id: TimePresetId) => void;
  onSelectGraphicsPreset: (preset: GraphicsPresetId) => void;
  onResetAutoGraphicsPreset: () => void;
  onToggleAudioMuted: () => void;
  onMasterVolumeChange: (v: number) => void;
}

type MainMenuSubView = 'home' | 'settings' | 'controls';

const TIME_BUTTONS: ReadonlyArray<{
  id: TimePresetId;
  label: string;
  icon: typeof Sun;
}> = [
  { id: 'morning', label: 'Рассвет', icon: Sunrise },
  { id: 'day', label: 'День', icon: Sun },
  { id: 'sunset', label: 'Закат', icon: Sunset },
  { id: 'night', label: 'Ночь', icon: Moon },
];

const PRESET_ORDER: readonly GraphicsPresetId[] = ['low', 'medium', 'high'];

/**
 * Step 29: Live 3D Main Menu ("Miami Neo-Noir" transparent command rail).
 * Strictly ZERO backdrop-filter so live 60 FPS WebGL city flyover renders without frame drops.
 * Desktop docks cleanly on the left (~380px) leaving 65%+ open to the living 3D city;
 * Mobile centers a sleek scrollable card with safe-area margins.
 */
export function MainMenu({
  isMobileLayout,
  activeTimePresetId,
  graphicsSettings,
  recommendedPreset,
  audioMuted,
  audioMasterVolume,
  onPlay,
  onSelectTimePreset,
  onSelectGraphicsPreset,
  onResetAutoGraphicsPreset,
  onToggleAudioMuted,
  onMasterVolumeChange,
}: MainMenuProps) {
  const [subView, setSubView] = useState<MainMenuSubView>('home');

  const summaryLabel = formatGraphicsSummaryLabel(graphicsSettings);

  return (
    <section
      data-testid="main-menu"
      aria-label="Главное меню Sunset Bay"
      className={`fixed inset-0 z-40 flex select-none pointer-events-none ${
        isMobileLayout
          ? 'items-center justify-center p-3'
          : 'items-stretch justify-start'
      }`}
    >
      {/* Subtle left-edge atmospheric contrast gradient (Desktop only — zero backdrop-filter!) */}
      {!isMobileLayout && (
        <div
          aria-hidden="true"
          className="pointer-events-none fixed inset-y-0 left-0 w-[520px]"
          style={{
            background:
              'linear-gradient(90deg, rgba(6, 10, 20, 0.84) 0%, rgba(6, 10, 20, 0.56) 58%, rgba(6, 10, 20, 0) 100%)',
          }}
        />
      )}

      {/* Primary Menu Card / Docked Left Rail */}
      <div
        style={{ touchAction: 'pan-y', overscrollBehavior: 'contain' }}
        className={`relative z-10 pointer-events-auto flex flex-col justify-between overflow-y-auto border border-white/14 bg-[#080d18]/88 text-zinc-100 shadow-2xl ${
          isMobileLayout
            ? 'w-full max-w-[366px] max-h-[calc(100dvh-24px)] rounded-2xl p-4'
            : 'w-[392px] max-w-[92vw] h-full border-y-0 border-l-0 px-7 py-8'
        }`}
      >
        {/* Top Emblem Header */}
        <div>
          <div className="mb-2 flex items-center gap-2.5">
            <span className="h-[3px] w-7 bg-gradient-to-r from-[#ff5a45] to-[#ffb347]" />
            <span className="font-mono text-[10px] font-bold uppercase tracking-[0.26em] text-[#ffb870]">
              OPEN WORLD 3D SANDBOX
            </span>
          </div>
          <h1
            className="text-4xl sm:text-[42px] font-black uppercase italic tracking-[0.06em] text-white leading-none"
            style={{ textShadow: '0 4px 20px rgba(0,0,0,0.65)' }}
          >
            SUNSET{' '}
            <span className="bg-gradient-to-r from-[#ff6b4a] via-[#ff944d] to-[#ffd27a] bg-clip-text text-transparent">
              BAY
            </span>
          </h1>
          <p className="mt-2 text-xs text-zinc-400 leading-relaxed">
            Открытый прибрежный мегаполис: живой трафик, пешеходы, полиция, океан и 3D-физика авто.
          </p>
        </div>

        {/* Dynamic Middle Content: Home vs Settings vs Controls */}
        <div className="my-5 flex-1 flex flex-col justify-center">
          {subView === 'home' && (
            <div className="flex flex-col gap-4">
              {/* Primary Play CTA */}
              <button
                type="button"
                data-start="true"
                data-testid="main-menu-play-btn"
                onClick={onPlay}
                className="group relative flex w-full items-center justify-between rounded-xl px-5 py-3.5 text-left font-black uppercase tracking-[0.14em] text-[#090c14] shadow-xl transition-transform duration-150 hover:scale-[1.015] active:scale-[0.985] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#ffd166]"
                style={{
                  background: 'linear-gradient(100deg, #ff5e47 0%, #ff8f42 56%, #ffd166 100%)',
                  boxShadow: '0 10px 28px rgba(255, 102, 68, 0.36)',
                }}
              >
                <span className="inline-flex items-center gap-2.5 text-base sm:text-lg">
                  <Play className="h-5 w-5 fill-current shrink-0" aria-hidden="true" />
                  <span>ИГРАТЬ</span>
                </span>
                {!isMobileLayout && (
                  <kbd className="rounded bg-black/20 px-2 py-0.5 font-mono text-[10px] font-extrabold tracking-wider text-[#0b0e17]">
                    ENTER
                  </kbd>
                )}
              </button>

              {/* Live 3D Time-of-Day Selector */}
              <div className="rounded-xl border border-white/10 bg-black/30 p-3">
                <div className="mb-2 flex items-center justify-between">
                  <span className="font-mono text-[10px] font-bold uppercase tracking-[0.2em] text-zinc-400">
                    Время старта
                  </span>
                  <span className="font-mono text-[10px] text-[#ffb870]">
                    Живой предпросмотр
                  </span>
                </div>
                <div
                  role="group"
                  aria-label="Выбор времени суток"
                  className="grid grid-cols-4 gap-1.5"
                >
                  {TIME_BUTTONS.map(({ id, label, icon: Icon }) => {
                    const active = activeTimePresetId === id;
                    return (
                      <button
                        key={id}
                        type="button"
                        data-testid={`menu-time-${id}`}
                        aria-pressed={active}
                        onClick={() => onSelectTimePreset(id)}
                        className={`flex flex-col items-center justify-center gap-1 rounded-lg border py-2 px-1 text-[11px] font-semibold transition-colors ${
                          active
                            ? 'border-[#ff8a54]/70 bg-[#ff6b4a]/22 text-[#ffd4b8]'
                            : 'border-white/10 bg-white/[0.04] text-zinc-300 hover:bg-white/[0.09] hover:text-white'
                        }`}
                      >
                        <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                        <span>{label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Secondary Navigation Actions */}
              <div className="grid grid-cols-1 gap-2">
                <button
                  type="button"
                  data-testid="main-menu-settings-btn"
                  onClick={() => setSubView('settings')}
                  className="flex w-full items-center justify-between rounded-xl border border-white/12 bg-white/[0.05] px-4 py-3 text-sm font-semibold text-zinc-100 transition-colors hover:border-white/25 hover:bg-white/[0.1]"
                >
                  <span className="inline-flex items-center gap-2.5">
                    <SlidersHorizontal className="h-4 w-4 text-[#ff945c]" aria-hidden="true" />
                    <span>Графика и звук</span>
                  </span>
                  <span className="font-mono text-[11px] text-zinc-400">{summaryLabel}</span>
                </button>

                <button
                  type="button"
                  data-testid="main-menu-controls-btn"
                  onClick={() => setSubView('controls')}
                  className="flex w-full items-center justify-between rounded-xl border border-white/12 bg-white/[0.05] px-4 py-3 text-sm font-semibold text-zinc-100 transition-colors hover:border-white/25 hover:bg-white/[0.1]"
                >
                  <span className="inline-flex items-center gap-2.5">
                    <Gamepad2 className="h-4 w-4 text-sky-300" aria-hidden="true" />
                    <span>Управление</span>
                  </span>
                  <span className="font-mono text-[11px] text-zinc-400">
                    {isMobileLayout ? 'Сенсор' : 'ПК / Тач'}
                  </span>
                </button>
              </div>
            </div>
          )}

          {subView === 'settings' && (
            <div data-testid="main-menu-settings-panel" className="flex flex-col gap-3.5">
              <div className="flex items-center justify-between">
                <button
                  type="button"
                  onClick={() => setSubView('home')}
                  className="inline-flex items-center gap-1 rounded-lg border border-white/12 bg-white/[0.05] px-2.5 py-1.5 text-xs font-semibold text-zinc-200 hover:bg-white/[0.1]"
                >
                  <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Назад</span>
                </button>
                <span className="font-mono text-[11px] font-bold uppercase tracking-[0.18em] text-[#ffb870]">
                  Графика и звук
                </span>
              </div>

              {/* Graphics Preset Picker */}
              <div className="rounded-xl border border-white/10 bg-black/30 p-3">
                <div className="mb-2 flex items-center justify-between">
                  <span className="text-xs font-bold text-zinc-200">Пресет графики</span>
                  <button
                    type="button"
                    onClick={onResetAutoGraphicsPreset}
                    className="font-mono text-[10px] font-semibold text-sky-300 hover:text-sky-200 underline underline-offset-2"
                  >
                    Авто ({GRAPHICS_PRESET_SPECS[recommendedPreset].label})
                  </button>
                </div>

                <div className="grid grid-cols-3 gap-1.5">
                  {PRESET_ORDER.map((presetId) => {
                    const spec = GRAPHICS_PRESET_SPECS[presetId];
                    const active =
                      !graphicsSettings.isCustomOverride && graphicsSettings.preset === presetId;
                    return (
                      <button
                        key={presetId}
                        type="button"
                        data-testid={`menu-graphics-${presetId}`}
                        aria-pressed={active}
                        onClick={() => onSelectGraphicsPreset(presetId)}
                        className={`rounded-lg border px-2 py-2 text-center transition-colors ${
                          active
                            ? 'border-[#ff8a54]/75 bg-[#ff6b4a]/22 text-[#ffd8bf]'
                            : 'border-white/10 bg-white/[0.04] text-zinc-300 hover:bg-white/[0.09]'
                        }`}
                      >
                        <div className="text-xs font-bold">{spec.label}</div>
                        <div className="mt-0.5 font-mono text-[9px] text-zinc-400">
                          DPR {spec.pixelRatioCap}×
                        </div>
                      </button>
                    );
                  })}
                </div>
                <p className="mt-2 text-[11px] text-zinc-400 leading-snug">
                  {GRAPHICS_PRESET_SPECS[graphicsSettings.preset].subtitle}
                </p>
              </div>

              {/* Master Audio Quick Controls */}
              <div className="rounded-xl border border-white/10 bg-black/30 p-3">
                <div className="mb-2 flex items-center justify-between">
                  <span className="text-xs font-bold text-zinc-200">Общий звук</span>
                  <button
                    type="button"
                    onClick={onToggleAudioMuted}
                    className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-semibold ${
                      audioMuted
                        ? 'border-white/12 bg-white/[0.04] text-zinc-400'
                        : 'border-sky-400/45 bg-sky-500/18 text-sky-200'
                    }`}
                  >
                    {audioMuted ? (
                      <>
                        <VolumeX className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Выкл</span>
                      </>
                    ) : (
                      <>
                        <Volume2 className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Вкл</span>
                      </>
                    )}
                  </button>
                </div>

                <div className="flex items-center gap-3">
                  <input
                    type="range"
                    min={0}
                    max={100}
                    value={Math.round(audioMasterVolume * 100)}
                    aria-label="Общая громкость"
                    onChange={(e) => onMasterVolumeChange(Number(e.target.value) / 100)}
                    className="h-1.5 flex-1 cursor-pointer accent-[#ff7b4a]"
                  />
                  <span className="w-9 text-right font-mono text-xs font-bold tabular-nums text-zinc-200">
                    {Math.round(audioMasterVolume * 100)}%
                  </span>
                </div>
              </div>
            </div>
          )}

          {subView === 'controls' && (
            <div data-testid="main-menu-controls-panel" className="flex flex-col gap-3">
              <div className="flex items-center justify-between">
                <button
                  type="button"
                  onClick={() => setSubView('home')}
                  className="inline-flex items-center gap-1 rounded-lg border border-white/12 bg-white/[0.05] px-2.5 py-1.5 text-xs font-semibold text-zinc-200 hover:bg-white/[0.1]"
                >
                  <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Назад</span>
                </button>
                <span className="font-mono text-[11px] font-bold uppercase tracking-[0.18em] text-sky-300">
                  Управление
                </span>
              </div>

              <ControlsGuide
                defaultDevice={isMobileLayout ? 'mobile' : 'pc'}
                compact={true}
              />
            </div>
          )}
        </div>

        {/* Footer Info Strip */}
        <footer className="flex items-center justify-between border-t border-white/10 pt-3 font-mono text-[11px] text-zinc-400">
          <span>
            Графика: <strong className="text-zinc-200">{summaryLabel}</strong>
          </span>
          <span className="text-zinc-500">v1.0</span>
        </footer>
      </div>
    </section>
  );
}
