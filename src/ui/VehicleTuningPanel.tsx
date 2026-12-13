import {
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  RotateCcw,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import {
  type KeyboardEvent,
  type MutableRefObject,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { GameEngine } from '../engine/GameEngine';
import type { ControlMode } from './PerformanceHUD';
import {
  TUNING_CATEGORIES,
  TUNING_SCHEMA,
  type TuningCategoryId,
  type TuningParamSchema,
  VEHICLE_PRESETS,
  VEHICLE_PRESET_LIST,
  type VehiclePhysicsConfig,
  type VehiclePresetId,
  clearTuningStorage,
  cloneVehicleConfig,
  saveTuningToStorage,
  serializeTuningConfig,
} from '../vehicles/VehicleConfig';
import type { VehicleTelemetrySnapshot } from '../vehicles/VehiclePhysics';

interface VehicleTuningPanelProps {
  engineRef: MutableRefObject<GameEngine | null>;
  controlMode: ControlMode;
  activeVehicleId: string;
  activeVehicleName: string;
  onClose: () => void;
}

const TELEMETRY_POLL_MS = 100; // 10 Hz strictly while panel is mounted
const SAVE_DEBOUNCE_MS = 300;

const SURFACE_LABELS: Record<string, string> = {
  road: 'Асфальт',
  sidewalk: 'Тротуар',
  pier: 'Пирс',
  park: 'Парк',
  sand: 'Песок',
  ground: 'Грунт',
  water: 'Вода',
};

const DRIVING_KEY_CODES = new Set([
  'KeyW',
  'KeyA',
  'KeyS',
  'KeyD',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'Space',
]);

async function copyTextSafe(text: string): Promise<boolean> {
  try {
    if (
      typeof navigator !== 'undefined' &&
      navigator.clipboard &&
      typeof navigator.clipboard.writeText === 'function'
    ) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback below for sandboxed iframes where navigator.clipboard is blocked
  }

  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', 'true');
    textarea.style.position = 'fixed';
    textarea.style.top = '-9999px';
    textarea.style.left = '-9999px';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.focus();
    textarea.select();
    const copied = document.execCommand('copy');
    document.body.removeChild(textarea);
    return copied;
  } catch {
    return false;
  }
}

function formatSigned(val: number, decimals: number): string {
  const fixed = Math.abs(val) < 0.005 ? (0).toFixed(decimals) : val.toFixed(decimals);
  if (val >= 0.005) return `+${fixed}`;
  return fixed;
}

/**
 * Hidden Dev Tuning Drawer for live calibration of vehicle physics.
 * Mounted ONLY while open (0 timers, 0 React updates, 0 GPU overhead when closed).
 */
export function VehicleTuningPanel({
  engineRef,
  controlMode,
  activeVehicleId,
  activeVehicleName,
  onClose,
}: VehicleTuningPanelProps) {
  const [presetId, setPresetId] = useState<VehiclePresetId>(
    () => engineRef.current?.getActivePresetId() ?? 'gta_balanced'
  );
  const [config, setConfig] = useState<VehiclePhysicsConfig>(
    () =>
      engineRef.current?.getActiveVehicleConfig() ??
      cloneVehicleConfig(VEHICLE_PRESETS.gta_balanced.config)
  );
  const [openCategories, setOpenCategories] = useState<Record<TuningCategoryId, boolean>>({
    engine: true,
    steering: false,
    drift: false,
    suspension: false,
  });
  const [copyStatus, setCopyStatus] = useState<'idle' | 'copied' | 'error'>('idle');
  const [telemetry, setTelemetry] = useState<VehicleTelemetrySnapshot>(() => {
    const snap: VehicleTelemetrySnapshot = {
      speedKmh: 0,
      gear: 0,
      gearLabel: 'N',
      rpm: 0.14,
      slipAngleDeg: 0,
      longitudinalG: 0,
      lateralG: 0,
      suspensionTravelM: 0,
      surface: 'road',
      isDrifting: false,
    };
    engineRef.current?.getVehicleTelemetrySnapshot(snap);
    return snap;
  });

  const scratchTelemetryRef = useRef<VehicleTelemetrySnapshot>({
    speedKmh: 0,
    gear: 0,
    gearLabel: 'N',
    rpm: 0.14,
    slipAngleDeg: 0,
    longitudinalG: 0,
    lateralG: 0,
    suspensionTravelM: 0,
    surface: 'road',
    isDrifting: false,
  });
  const saveTimerRef = useRef<number | null>(null);
  const copyTimerRef = useRef<number | null>(null);

  const schemaByCategory = useMemo(() => {
    const map: Record<TuningCategoryId, TuningParamSchema[]> = {
      engine: [],
      steering: [],
      drift: [],
      suspension: [],
    };
    for (const item of TUNING_SCHEMA) {
      map[item.category].push(item);
    }
    return map;
  }, []);

  // Live 10 Hz telemetry poll — active ONLY while panel is mounted
  useEffect(() => {
    const poll = () => {
      const engine = engineRef.current;
      if (!engine) return;
      const s = engine.getVehicleTelemetrySnapshot(scratchTelemetryRef.current);
      setTelemetry({
        speedKmh: s.speedKmh,
        gear: s.gear,
        gearLabel: s.gearLabel,
        rpm: s.rpm,
        slipAngleDeg: s.slipAngleDeg,
        longitudinalG: s.longitudinalG,
        lateralG: s.lateralG,
        suspensionTravelM: s.suspensionTravelM,
        surface: s.surface,
        isDrifting: s.isDrifting,
      });
    };

    poll();
    const intervalId = window.setInterval(poll, TELEMETRY_POLL_MS);
    return () => {
      window.clearInterval(intervalId);
    };
  }, [engineRef]);

  // Auto-reload sliders whenever the player switches to another vehicle class in the fleet
  useEffect(() => {
    const engine = engineRef.current;
    if (!engine) return;
    setConfig(engine.getActiveVehicleConfig());
  }, [engineRef, activeVehicleId]);

  // Clean up debounce/toast timers on unmount
  useEffect(() => {
    return () => {
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
    };
  }, []);

  const scheduleAutosave = useCallback(
    (nextConfig: VehiclePhysicsConfig, nextPresetId: VehiclePresetId) => {
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
      }
      saveTimerRef.current = window.setTimeout(() => {
        saveTimerRef.current = null;
        saveTuningToStorage(nextConfig, nextPresetId);
      }, SAVE_DEBOUNCE_MS);
    },
    []
  );

  const handleSelectPreset = useCallback(
    (nextPresetId: VehiclePresetId) => {
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      const nextConfig = cloneVehicleConfig(VEHICLE_PRESETS[nextPresetId].config);
      setPresetId(nextPresetId);
      setConfig(nextConfig);
      engineRef.current?.applyVehicleConfig(nextConfig, nextPresetId);
      saveTuningToStorage(nextConfig, nextPresetId);
    },
    [engineRef]
  );

  const handleParamChange = useCallback(
    (param: TuningParamSchema, rawValue: number) => {
      if (!Number.isFinite(rawValue)) return;
      setConfig((prev) => {
        const next = cloneVehicleConfig(prev);
        param.write(next, rawValue);
        engineRef.current?.applyVehicleConfig(next, presetId);
        scheduleAutosave(next, presetId);
        return next;
      });
    },
    [engineRef, presetId, scheduleAutosave]
  );

  const handleReset = useCallback(() => {
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    const engine = engineRef.current;
    if (engine) {
      const classDefault = engine.resetActiveVehicleToClassDefaults();
      setConfig(classDefault);
    } else {
      const basePreset = VEHICLE_PRESETS[presetId];
      setConfig(cloneVehicleConfig(basePreset.config));
    }
    clearTuningStorage();
  }, [engineRef, presetId]);

  const handleCopyJson = useCallback(async () => {
    const json = serializeTuningConfig(presetId, config);
    const ok = await copyTextSafe(json);
    setCopyStatus(ok ? 'copied' : 'error');
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
    }
    copyTimerRef.current = window.setTimeout(() => {
      copyTimerRef.current = null;
      setCopyStatus('idle');
    }, 2200);
  }, [presetId, config]);

  const handleSliderKeyDown = useCallback((event: KeyboardEvent<HTMLInputElement>) => {
    if (DRIVING_KEY_CODES.has(event.code)) {
      event.preventDefault();
      event.currentTarget.blur();
    }
  }, []);

  const toggleCategory = useCallback((catId: TuningCategoryId) => {
    setOpenCategories((prev) => ({ ...prev, [catId]: !prev[catId] }));
  }, []);

  const activePreset = VEHICLE_PRESETS[presetId];
  const rpmPct = Math.round(Math.max(0, Math.min(1, telemetry.rpm)) * 100);
  const rpmColor =
    rpmPct >= 88 ? 'bg-rose-500' : rpmPct >= 70 ? 'bg-amber-400' : 'bg-emerald-400';
  const isTouchLayout = controlMode === 'touch';

  return (
    <aside
      aria-label="Калибровка физики автомобиля"
      data-testid="vehicle-tuning-panel"
      data-active-preset={presetId}
      className={`fixed flex flex-col rounded-xl border border-white/14 text-zinc-100 shadow-2xl pointer-events-auto select-none ${
        isTouchLayout
          ? 'tuning-drawer-touch z-40 left-3 right-3 sm:left-auto sm:w-[344px] bg-[#0c1018]/98'
          : 'tuning-drawer-pc z-40 sm:z-30 left-3 right-3 sm:left-auto sm:w-[328px] bg-[#0c1018]/98 sm:bg-[#0c1018]/92'
      }`}
    >
      {/* Header */}
      <div className="flex items-center justify-between gap-2 border-b border-white/10 px-3.5 py-2.5 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <SlidersHorizontal className="h-4 w-4 text-amber-400 shrink-0" aria-hidden="true" />
          <div className="min-w-0">
            <h2 className="text-xs font-semibold tracking-wide text-zinc-100 truncate">
              Калибровка физики
            </h2>
            <p
              data-testid="tuning-vehicle-badge"
              className="font-mono text-[10px] font-semibold text-amber-300 truncate leading-tight"
            >
              {activeVehicleName}
            </p>
          </div>
          {!isTouchLayout && (
            <kbd className="rounded border border-white/12 bg-white/[0.06] px-1.5 py-0.5 font-mono text-[10px] font-semibold text-zinc-400 shrink-0">
              F2
            </kbd>
          )}
        </div>

        <button
          type="button"
          data-testid="tuning-close-btn"
          aria-label="Закрыть панель физики"
          onClick={(e) => {
            e.currentTarget.blur();
            onClose();
          }}
          className="inline-flex h-7 w-7 items-center justify-center rounded-md text-zinc-400 transition-colors hover:bg-white/10 hover:text-zinc-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>

      {/* Live Mini-Telemetry Strip (10 Hz only while open) */}
      <div
        data-testid="tuning-telemetry"
        className="border-b border-white/10 bg-white/[0.025] px-3.5 py-2 shrink-0 space-y-1.5"
      >
        <div className="flex items-center justify-between gap-2 font-mono tabular-nums">
          <div className="flex items-baseline gap-1.5">
            <span
              data-testid="tuning-tel-speed"
              className="text-base font-bold leading-none text-zinc-50"
            >
              {Math.round(telemetry.speedKmh)}
            </span>
            <span className="text-[10px] text-zinc-400">KM/H</span>
            <span className="ml-1 rounded border border-white/14 bg-white/[0.06] px-1.5 py-0.5 text-[10px] font-bold text-amber-300 leading-none">
              {telemetry.gearLabel}
            </span>
          </div>

          <div className="flex items-center gap-1.5 text-[10px]">
            <span className="text-zinc-400">Slip</span>
            <span
              data-testid="tuning-tel-slip"
              className={`font-semibold ${
                telemetry.isDrifting ? 'text-orange-300' : 'text-zinc-200'
              }`}
            >
              {Math.abs(telemetry.slipAngleDeg).toFixed(1)}°
            </span>
          </div>
        </div>

        {/* RPM bar */}
        <div className="h-1 w-full overflow-hidden rounded-full bg-white/10">
          <div
            className={`h-full rounded-full transition-[width] duration-75 ${rpmColor}`}
            style={{ width: `${rpmPct}%` }}
          />
        </div>

        {/* G-Force, Suspension Travel & Surface */}
        <div className="grid grid-cols-4 gap-1 font-mono text-[10px] tabular-nums">
          <div className="rounded bg-white/[0.04] px-1.5 py-1 text-center">
            <div className="text-[9px] text-zinc-500">Lat G</div>
            <div className="font-semibold text-zinc-200">
              {Math.abs(telemetry.lateralG).toFixed(2)}
            </div>
          </div>
          <div className="rounded bg-white/[0.04] px-1.5 py-1 text-center">
            <div className="text-[9px] text-zinc-500">Long G</div>
            <div className="font-semibold text-zinc-200">
              {formatSigned(telemetry.longitudinalG, 2)}
            </div>
          </div>
          <div className="rounded bg-white/[0.04] px-1.5 py-1 text-center">
            <div className="text-[9px] text-zinc-500">Ход</div>
            <div className="font-semibold text-zinc-200">
              {Math.round(telemetry.suspensionTravelM * 1000)}мм
            </div>
          </div>
          <div className="rounded bg-white/[0.04] px-1.5 py-1 text-center">
            <div className="text-[9px] text-zinc-500">Грунт</div>
            <div className="font-semibold text-zinc-200 truncate">
              {SURFACE_LABELS[telemetry.surface] ?? telemetry.surface}
            </div>
          </div>
        </div>
      </div>

      {/* 4 Quick Driving Presets */}
      <div className="border-b border-white/10 px-3.5 py-2 shrink-0 space-y-1.5">
        <div className="grid grid-cols-4 gap-1" role="group" aria-label="Пресеты физики">
          {VEHICLE_PRESET_LIST.map((preset) => {
            const active = preset.id === presetId;
            return (
              <button
                key={preset.id}
                type="button"
                data-testid={`tuning-preset-${preset.id}`}
                aria-pressed={active}
                onClick={(e) => {
                  e.currentTarget.blur();
                  handleSelectPreset(preset.id);
                }}
                className={`min-h-[30px] rounded-md border px-1.5 py-1 font-mono text-[10px] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 ${
                  active
                    ? 'border-amber-400/70 bg-amber-500/20 text-amber-200'
                    : 'border-white/12 bg-white/[0.04] text-zinc-300 hover:bg-white/[0.09] hover:text-zinc-100'
                }`}
              >
                {preset.shortLabel}
              </button>
            );
          })}
        </div>
        <p className="text-[10px] leading-snug text-zinc-400">{activePreset.description}</p>
      </div>

      {/* Scrollable Accordion Categories */}
      <div className="tuning-scroll-area flex-1 min-h-0 overflow-y-auto px-3 py-2 space-y-1.5">
        {TUNING_CATEGORIES.map((category) => {
          const isOpen = openCategories[category.id];
          const params = schemaByCategory[category.id];
          return (
            <section
              key={category.id}
              className="rounded-lg border border-white/10 bg-white/[0.025] overflow-hidden"
            >
              <button
                type="button"
                data-testid={`tuning-cat-${category.id}`}
                aria-expanded={isOpen}
                onClick={(e) => {
                  e.currentTarget.blur();
                  toggleCategory(category.id);
                }}
                className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left transition-colors hover:bg-white/[0.04] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400"
              >
                <span className="flex items-center gap-1.5 text-[11px] font-semibold text-zinc-200">
                  {isOpen ? (
                    <ChevronDown className="h-3.5 w-3.5 text-amber-400 shrink-0" aria-hidden="true" />
                  ) : (
                    <ChevronRight className="h-3.5 w-3.5 text-zinc-500 shrink-0" aria-hidden="true" />
                  )}
                  <span>{category.label}</span>
                </span>
                <span className="font-mono text-[10px] tabular-nums text-zinc-500">
                  {params.length}
                </span>
              </button>

              {isOpen && (
                <div className="border-t border-white/8 px-3 py-2.5 space-y-3">
                  {params.map((param) => {
                    const value = param.read(config);
                    const clampedValue = Math.min(param.max, Math.max(param.min, value));
                    return (
                      <div key={param.key} className="space-y-1">
                        <div className="flex items-baseline justify-between gap-2">
                          <label
                            htmlFor={`slider-${param.key}`}
                            className="text-[11px] font-medium text-zinc-200 leading-tight"
                          >
                            {param.label}
                          </label>
                          <span
                            data-testid={`tuning-val-${param.key}`}
                            className="font-mono text-[11px] font-semibold tabular-nums text-amber-300 shrink-0"
                          >
                            {clampedValue.toFixed(param.decimals)}
                            {param.unit ? ` ${param.unit}` : ''}
                          </span>
                        </div>

                        <input
                          id={`slider-${param.key}`}
                          data-testid={`tuning-slider-${param.key}`}
                          type="range"
                          min={param.min}
                          max={param.max}
                          step={param.step}
                          value={clampedValue}
                          onChange={(e) => handleParamChange(param, parseFloat(e.target.value))}
                          onPointerUp={(e) => e.currentTarget.blur()}
                          onMouseUp={(e) => e.currentTarget.blur()}
                          onTouchEnd={(e) => e.currentTarget.blur()}
                          onKeyDown={handleSliderKeyDown}
                          className="tuning-slider"
                        />

                        <p className="text-[10px] leading-tight text-zinc-500">{param.hint}</p>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          );
        })}
      </div>

      {/* Footer Action Bar */}
      <div className="border-t border-white/10 px-3.5 py-2.5 shrink-0 space-y-2">
        <div className="grid grid-cols-2 gap-1.5">
          <button
            type="button"
            data-testid="tuning-reset-btn"
            onClick={(e) => {
              e.currentTarget.blur();
              handleReset();
            }}
            className="flex min-h-[34px] items-center justify-center gap-1.5 rounded-md border border-white/12 bg-white/[0.04] px-2.5 py-1.5 font-mono text-[11px] font-semibold text-zinc-200 transition-colors hover:bg-white/[0.1] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400"
          >
            <RotateCcw className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>Сброс</span>
          </button>

          <button
            type="button"
            data-testid="tuning-copy-btn"
            onClick={(e) => {
              e.currentTarget.blur();
              void handleCopyJson();
            }}
            className={`flex min-h-[34px] items-center justify-center gap-1 rounded-md border px-2 py-1.5 font-mono text-[10px] font-semibold whitespace-nowrap transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 ${
              copyStatus === 'copied'
                ? 'border-emerald-400/60 bg-emerald-500/20 text-emerald-200'
                : 'border-amber-400/50 bg-amber-500/15 text-amber-200 hover:bg-amber-500/25'
            }`}
          >
            {copyStatus === 'copied' ? (
              <>
                <Check className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span data-testid="tuning-copy-toast">Конфиг скопирован!</span>
              </>
            ) : (
              <>
                <Copy className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>Копировать JSON</span>
              </>
            )}
          </button>
        </div>

        {/* Prominent single-tap return-to-driving button on Touch mode & narrow mobile screens */}
        <button
          type="button"
          data-testid="tuning-done-btn"
          onClick={(e) => {
            e.currentTarget.blur();
            onClose();
          }}
          className={`${
            isTouchLayout ? 'flex' : 'flex sm:hidden'
          } min-h-[40px] w-full items-center justify-center gap-2 rounded-lg border border-emerald-400/55 bg-emerald-500/20 px-3 py-2 font-mono text-xs font-bold text-emerald-100 transition-colors active:bg-emerald-500/35`}
        >
          <X className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>Готово — ехать</span>
        </button>
      </div>
    </aside>
  );
}
