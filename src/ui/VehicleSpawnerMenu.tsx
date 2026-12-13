import { Car, Check, Palette, RefreshCw, Sparkles, Trash2, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import {
  GARAGE_MANIFEST_IDS,
  VEHICLE_MANIFEST,
  type VehicleManifestEntry,
} from '../vehicles/VehicleManifest';
import { GARAGE_PAINT_PALETTE, type GaragePaintSwatch } from '../vehicles/VehicleSpawner';
import type { VehicleClassId } from '../vehicles/VehicleCatalog';

export interface GarageSpawnRequest {
  readonly manifestId: string;
  readonly paintHex: number;
  readonly paintName: string;
  readonly enterImmediately: boolean;
}

export interface VehicleSpawnerMenuProps {
  readonly activeVehicleCount: number;
  readonly maxVehicleBudget: number;
  readonly manualSpawnCount: number;
  readonly maxManualSpawn: number;
  readonly canRepaintCurrent: boolean;
  readonly currentVehicleLabel: string | null;
  readonly canFlipCurrent: boolean;
  readonly onSpawnVehicle: (request: GarageSpawnRequest) => string | null;
  readonly onPaintCurrentVehicle: (swatch: GaragePaintSwatch) => string | null;
  readonly onFlipVehicle: () => string | null;
  readonly onClearExtraVehicles: () => string | null;
  readonly onClose: () => void;
}

const CLASS_LABEL_RU: Record<VehicleClassId, string> = {
  supercar: 'Суперкар',
  sports: 'Спорткар',
  sedan: 'Седан',
  suv: 'Внедорожник',
  van: 'Фургон',
  taxi: 'Такси',
  police: 'Полиция',
};

const CLASS_ACCENT: Record<VehicleClassId, string> = {
  supercar: 'text-rose-300 border-rose-400/40 bg-rose-500/15',
  sports: 'text-sky-300 border-sky-400/40 bg-sky-500/15',
  sedan: 'text-zinc-200 border-white/20 bg-white/[0.07]',
  suv: 'text-emerald-300 border-emerald-400/40 bg-emerald-500/15',
  van: 'text-amber-200 border-amber-400/35 bg-amber-500/12',
  taxi: 'text-yellow-300 border-yellow-400/45 bg-yellow-500/18',
  police: 'text-blue-300 border-blue-400/50 bg-blue-500/20',
};

function computeVehicleStats(entry: VehicleManifestEntry): {
  speedPct: number;
  massPct: number;
  driftPct: number;
} {
  // Normalized 0..100 visual gauges calibrated against our 6-vehicle manifest range
  const speedPct = Math.round(
    Math.max(25, Math.min(100, ((entry.drivetrain.maxSpeedKmh - 105) / 155) * 100))
  );
  const massPct = Math.round(
    Math.max(25, Math.min(100, ((entry.drivetrain.mass - 1100) / 1550) * 100))
  );
  // Drift agility favors RWD + lower driftRearFrictionSlip + higher power-to-weight
  const rwdBonus = entry.drivetrain.driveType === 'RWD' ? 22 : entry.drivetrain.driveType === 'AWD' ? 8 : 0;
  const slipScore = Math.max(0, (1.35 - entry.suspension.driftRearFrictionSlip) / 0.65) * 48;
  const pwrScore = Math.min(30, (entry.drivetrain.maxEngineForce / entry.drivetrain.mass) * 3.2);
  const driftPct = Math.round(Math.max(24, Math.min(100, slipScore + pwrScore + rwdBonus)));
  return { speedPct, massPct, driftPct };
}

/**
 * GTA-style Quick Garage & Vehicle Spawner overlay.
 * Solid dark glass surface (strictly ZERO CSS backdrop-filter over WebGL for mobile/GPU speed).
 * Mounted ONLY while open (zero render overhead when closed).
 */
export function VehicleSpawnerMenu({
  activeVehicleCount,
  maxVehicleBudget,
  manualSpawnCount,
  maxManualSpawn,
  canRepaintCurrent,
  currentVehicleLabel,
  canFlipCurrent,
  onSpawnVehicle,
  onPaintCurrentVehicle,
  onFlipVehicle,
  onClearExtraVehicles,
  onClose,
}: VehicleSpawnerMenuProps) {
  const [selectedSwatch, setSelectedSwatch] = useState<GaragePaintSwatch>(GARAGE_PAINT_PALETTE[0]);
  const [enterImmediately, setEnterImmediately] = useState(true);
  const [feedback, setFeedback] = useState<string | null>(null);

  useEffect(() => {
    if (!feedback) return;
    const timer = window.setTimeout(() => setFeedback(null), 2200);
    return () => window.clearTimeout(timer);
  }, [feedback]);

  const catalogEntries: VehicleManifestEntry[] = GARAGE_MANIFEST_IDS.map(
    (id) => VEHICLE_MANIFEST[id]
  ).filter((item): item is VehicleManifestEntry => Boolean(item));

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Быстрый гараж и спавнер авто"
      data-testid="garage-spawner-menu"
      className="fixed inset-0 z-40 flex items-center justify-center bg-black/58 p-3 sm:p-5 pointer-events-auto"
      style={{
        paddingTop: 'max(0.75rem, env(safe-area-inset-top))',
        paddingBottom: 'max(0.75rem, env(safe-area-inset-bottom))',
        paddingLeft: 'max(0.75rem, env(safe-area-inset-left))',
        paddingRight: 'max(0.75rem, env(safe-area-inset-right))',
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <div
        data-testid="garage-menu"
        className="flex max-h-[90dvh] w-full max-w-[780px] flex-col overflow-hidden rounded-xl border border-white/16 bg-[#0d1117]/95 text-zinc-100 shadow-2xl"
      >
        {/* Header Bar */}
        <header className="flex items-center justify-between gap-2 border-b border-white/12 px-4 py-2.5 sm:px-5">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-amber-400/40 bg-amber-500/18 text-amber-300">
              <Car className="h-4 w-4" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <h2 className="font-mono text-sm sm:text-base font-bold tracking-wide text-zinc-50 truncate">
                Гараж · Быстрый спавнер
              </h2>
              <p className="font-mono text-[10px] sm:text-[11px] text-zinc-400 truncate">
                В городе: {activeVehicleCount}/{maxVehicleBudget} · Спавн: {manualSpawnCount}/
                {maxManualSpawn}
              </p>
            </div>
          </div>

          <button
            type="button"
            data-testid="garage-close-btn"
            onClick={(e) => {
              e.currentTarget.blur();
              onClose();
            }}
            className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-white/16 bg-white/[0.06] px-3 py-1.5 font-mono text-xs font-semibold text-zinc-100 transition-colors hover:bg-white/[0.14] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 shrink-0"
          >
            <X className="h-4 w-4" aria-hidden="true" />
            <span>Закрыть</span>
          </button>
        </header>

        {/* Scrollable Content Area (mobile touch-scroll friendly) */}
        <div
          className="flex-1 overflow-y-auto px-4 py-3 sm:px-5 space-y-3"
          style={{
            touchAction: 'pan-y',
            overscrollBehavior: 'contain',
          }}
        >
          {/* Paint Palette & Instant Repaint Strip */}
          <section
            aria-label="Палитра покраски"
            className="rounded-lg border border-white/12 bg-white/[0.03] p-2.5 space-y-2"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="inline-flex items-center gap-1.5 font-mono text-xs font-semibold text-zinc-200">
                <Palette className="h-3.5 w-3.5 text-amber-300" aria-hidden="true" />
                <span>Цвет:</span>
                <span className="text-amber-200">{selectedSwatch.name}</span>
              </div>

              <button
                type="button"
                data-testid="garage-repaint-active-btn"
                disabled={!canRepaintCurrent}
                onClick={(e) => {
                  e.currentTarget.blur();
                  const msg = onPaintCurrentVehicle(selectedSwatch);
                  if (msg) setFeedback(msg);
                }}
                className={`inline-flex min-h-[32px] items-center gap-1.5 rounded-md border px-2.5 py-1 font-mono text-[11px] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 ${
                  canRepaintCurrent
                    ? 'border-amber-400/50 bg-amber-500/18 text-amber-200 hover:bg-amber-500/28'
                    : 'border-white/10 bg-white/[0.03] text-zinc-500 cursor-not-allowed'
                }`}
              >
                <Sparkles className="h-3 w-3 shrink-0" aria-hidden="true" />
                <span>
                  {currentVehicleLabel
                    ? `Перекрасить: ${currentVehicleLabel}`
                    : 'Подойдите к авто (≤5м)'}
                </span>
              </button>
            </div>

            <div className="grid grid-cols-4 sm:grid-cols-8 gap-2">
              {GARAGE_PAINT_PALETTE.map((swatch) => {
                const isSelected = swatch.id === selectedSwatch.id;
                return (
                  <button
                    key={swatch.id}
                    type="button"
                    data-testid={`garage-color-${swatch.id}`}
                    aria-label={swatch.name}
                    aria-pressed={isSelected}
                    title={swatch.name}
                    onClick={(e) => {
                      e.currentTarget.blur();
                      setSelectedSwatch(swatch);
                      // Instant live repaint when selecting a color while inside/beside a car
                      if (canRepaintCurrent) {
                        const msg = onPaintCurrentVehicle(swatch);
                        if (msg) setFeedback(msg);
                      }
                    }}
                    className={`group relative flex h-10 items-center justify-center rounded-md border transition-transform active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 ${
                      isSelected
                        ? 'border-amber-300 ring-2 ring-amber-400/55 scale-[1.03]'
                        : 'border-white/20 hover:border-white/45'
                    }`}
                    style={{ backgroundColor: swatch.cssHex }}
                  >
                    {isSelected && (
                      <Check
                        className={`h-4 w-4 drop-shadow ${
                          swatch.id === 'pearl_white' || swatch.id === 'acid_yellow'
                            ? 'text-zinc-950'
                            : 'text-white'
                        }`}
                        aria-hidden="true"
                      />
                    )}
                  </button>
                );
              })}
            </div>
          </section>

          {/* Spawn Option Toggle + Feedback Banner */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="inline-flex min-h-[36px] cursor-pointer items-center gap-2.5 rounded-lg border border-white/12 bg-white/[0.04] px-3 py-1.5 select-none hover:bg-white/[0.07]">
              <input
                type="checkbox"
                data-testid="garage-enter-immediately-toggle"
                checked={enterImmediately}
                onChange={(e) => {
                  setEnterImmediately(e.target.checked);
                  e.currentTarget.blur();
                }}
                className="h-4 w-4 accent-amber-400 rounded"
              />
              <span className="font-mono text-xs font-semibold text-zinc-100">
                Сразу сесть за руль
              </span>
            </label>

            {feedback && (
              <div
                role="status"
                aria-live="polite"
                data-testid="garage-feedback"
                className="rounded-md border border-emerald-400/40 bg-emerald-500/18 px-2.5 py-1 font-mono text-[11px] font-semibold text-emerald-200"
              >
                {feedback}
              </div>
            )}
          </div>

          {/* 6 Vehicle Cards Grid */}
          <section aria-label="Каталог автомобилей" className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            {catalogEntries.map((entry) => {
              const stats = computeVehicleStats(entry);
              const classLabel = CLASS_LABEL_RU[entry.vehicleClass];
              const accentClass = CLASS_ACCENT[entry.vehicleClass];

              return (
                <article
                  key={entry.id}
                  data-testid={`garage-card-${entry.id}`}
                  className="flex flex-col justify-between gap-2.5 rounded-lg border border-white/12 bg-[#141923]/90 p-3 transition-colors hover:border-white/24"
                >
                  <div className="space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <h3 className="font-mono text-sm font-bold text-zinc-50 truncate">
                          {entry.displayName}
                        </h3>
                        <p className="mt-0.5 font-mono text-[11px] text-zinc-400">
                          {entry.drivetrain.maxSpeedKmh} км/ч · {entry.drivetrain.mass} кг ·{' '}
                          {entry.drivetrain.driveType}
                        </p>
                      </div>
                      <span
                        className={`shrink-0 rounded border px-2 py-0.5 font-mono text-[10px] font-bold uppercase tracking-wider ${accentClass}`}
                      >
                        {classLabel}
                      </span>
                    </div>

                    {/* Visual Stat Bars: Скорость / Масса / Дрифт */}
                    <div className="space-y-1.5 font-mono text-[10px]">
                      <div className="flex items-center gap-2">
                        <span className="w-16 text-zinc-400 shrink-0">Скорость</span>
                        <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-white/10">
                          <div
                            className="h-full rounded-full bg-sky-400"
                            style={{ width: `${stats.speedPct}%` }}
                          />
                        </div>
                        <span className="w-7 text-right tabular-nums text-zinc-300">
                          {stats.speedPct}
                        </span>
                      </div>

                      <div className="flex items-center gap-2">
                        <span className="w-16 text-zinc-400 shrink-0">Масса</span>
                        <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-white/10">
                          <div
                            className="h-full rounded-full bg-emerald-400"
                            style={{ width: `${stats.massPct}%` }}
                          />
                        </div>
                        <span className="w-7 text-right tabular-nums text-zinc-300">
                          {stats.massPct}
                        </span>
                      </div>

                      <div className="flex items-center gap-2">
                        <span className="w-16 text-zinc-400 shrink-0">Дрифт</span>
                        <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-white/10">
                          <div
                            className="h-full rounded-full bg-orange-400"
                            style={{ width: `${stats.driftPct}%` }}
                          />
                        </div>
                        <span className="w-7 text-right tabular-nums text-zinc-300">
                          {stats.driftPct}
                        </span>
                      </div>
                    </div>
                  </div>

                  <button
                    type="button"
                    data-testid={`garage-spawn-${entry.id}`}
                    onClick={(e) => {
                      e.currentTarget.blur();
                      const msg = onSpawnVehicle({
                        manifestId: entry.id,
                        paintHex: selectedSwatch.hex,
                        paintName: selectedSwatch.name,
                        enterImmediately,
                      });
                      if (msg) setFeedback(msg);
                    }}
                    className="flex min-h-[38px] w-full items-center justify-center gap-2 rounded-md border border-amber-400/50 bg-amber-500/20 px-3 py-2 font-mono text-xs font-bold text-amber-100 transition-colors hover:bg-amber-500/32 active:scale-[0.99] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400"
                  >
                    <span
                      className="h-2.5 w-2.5 rounded-sm border border-white/40 shrink-0"
                      style={{ backgroundColor: selectedSwatch.cssHex }}
                      aria-hidden="true"
                    />
                    <span>Заспавнить</span>
                  </button>
                </article>
              );
            })}
          </section>
        </div>

        {/* Service Actions Footer */}
        <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-white/12 bg-[#0a0e14]/95 px-4 py-3 sm:px-5">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              data-testid="garage-flip-btn"
              disabled={!canFlipCurrent}
              onClick={(e) => {
                e.currentTarget.blur();
                const msg = onFlipVehicle();
                if (msg) setFeedback(msg);
              }}
              className={`inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border px-3 py-1.5 font-mono text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 ${
                canFlipCurrent
                  ? 'border-sky-400/45 bg-sky-500/16 text-sky-200 hover:bg-sky-500/26'
                  : 'border-white/10 bg-white/[0.03] text-zinc-500 cursor-not-allowed'
              }`}
            >
              <RefreshCw className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>Поставить на колёса (Flip)</span>
            </button>

            <button
              type="button"
              data-testid="garage-clear-btn"
              disabled={manualSpawnCount === 0}
              onClick={(e) => {
                e.currentTarget.blur();
                const msg = onClearExtraVehicles();
                if (msg) setFeedback(msg);
              }}
              className={`inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border px-3 py-1.5 font-mono text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-400 ${
                manualSpawnCount > 0
                  ? 'border-rose-400/45 bg-rose-500/16 text-rose-200 hover:bg-rose-500/26'
                  : 'border-white/10 bg-white/[0.03] text-zinc-500 cursor-not-allowed'
              }`}
            >
              <Trash2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>Убрать лишние авто</span>
            </button>
          </div>

          <span className="hidden sm:inline font-mono text-[11px] text-zinc-500">
            Tab / Esc — закрыть
          </span>
        </footer>
      </div>
    </div>
  );
}
