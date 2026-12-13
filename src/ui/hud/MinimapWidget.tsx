import { MapPin } from 'lucide-react';
import { useEffect, useRef } from 'react';
import type { GameMode } from '../../engine/GameEngine';
import { type DistrictInfo, formatGpsDistance } from '../../navigation/GPSPathfinder';

export interface MinimapWidgetProps {
  onCanvasMount: (canvas: HTMLCanvasElement | null) => void;
  onOpenFullMap: () => void;
  isMobileLayout: boolean;
  expanded: boolean;
  gameMode: GameMode;
  district: DistrictInfo;
  gpsDistanceMeters: number | null;
  vehicleHealth01: number;
  isVehicleFlooded: boolean;
  isSwimming: boolean;
  isSprinting: boolean;
  wantedFlash: boolean;
}

/**
 * Step 27: GTA V Minimap Frame (`MinimapWidget`).
 *
 * - Desktop: bottom-left crisp rectangular frame (`216x146px`, expands on `Z` to `320x215px`)
 *   with integrated slim Vehicle HP / Engine-Water or On-Foot status bars directly below,
 *   plus current District name & GPS distance.
 * - Mobile / Touch: top-left compact rounded-square (`106x106px`) leaving the entire bottom-left
 *   zone 100% unobstructed for steering & joystick!
 * - Clicking/tapping the minimap opens `FullMapModal`.
 */
export function MinimapWidget({
  onCanvasMount,
  onOpenFullMap,
  isMobileLayout,
  expanded,
  gameMode,
  district,
  gpsDistanceMeters,
  vehicleHealth01,
  isVehicleFlooded,
  isSwimming,
  isSprinting,
  wantedFlash,
}: MinimapWidgetProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const onCanvasMountRef = useRef(onCanvasMount);
  onCanvasMountRef.current = onCanvasMount;

  useEffect(() => {
    onCanvasMountRef.current(canvasRef.current);
    return () => {
      onCanvasMountRef.current(null);
    };
  }, []);

  const hpPct = Math.round(Math.max(0, Math.min(1, vehicleHealth01)) * 100);
  const hpColorClass =
    hpPct > 60 ? 'bg-emerald-400' : hpPct > 30 ? 'bg-amber-400' : 'bg-rose-500';

  const statusPct =
    gameMode === 'drive'
      ? isVehicleFlooded
        ? 100
        : hpPct
      : isSwimming
        ? 78
        : isSprinting
          ? 64
          : 100;

  const sizeStyle = isMobileLayout
    ? { width: 106, height: 106 }
    : expanded
      ? { width: 320, height: 215 }
      : { width: 216, height: 146 };

  return (
    <section
      aria-label="Мини-карта города"
      data-testid="minimap-widget"
      data-radar-expanded={!isMobileLayout && expanded ? 'true' : 'false'}
      data-radar-layout={isMobileLayout ? 'mobile' : 'desktop'}
      className={`fixed z-20 pointer-events-auto select-none ${
        isMobileLayout ? 'safe-top-left' : 'safe-bottom-left'
      }`}
    >
      <div
        className={`flex flex-col overflow-hidden rounded-lg border bg-[#0a0e16]/88 shadow-2xl transition-colors ${
          wantedFlash ? 'border-rose-400/70' : 'border-white/16'
        }`}
        style={{ width: sizeStyle.width }}
      >
        {/* Interactive radar surface — click/tap opens Fullscreen Map */}
        <button
          type="button"
          data-testid="minimap-open-map-btn"
          aria-label="Открыть полноэкранную карту города (N)"
          title="Открыть карту города (N)"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.currentTarget.blur();
            onOpenFullMap();
          }}
          className="relative block w-full cursor-pointer overflow-hidden bg-[#162838] p-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sky-400"
          style={{ height: sizeStyle.height }}
        >
          <canvas
            ref={canvasRef}
            data-testid="radar-canvas"
            className="block h-full w-full"
          />
          {!isMobileLayout && (
            <span className="pointer-events-none absolute right-1.5 bottom-1 rounded bg-[#0a0e16]/75 px-1 py-0.5 font-mono text-[9px] font-semibold text-zinc-300">
              {expanded ? 'Z · 1.5×' : 'N · Карта'}
            </span>
          )}
        </button>

        {/* Integrated GTA V slim bars directly under radar border */}
        <div className="flex items-center gap-1 border-t border-white/10 bg-[#080c12]/95 px-1.5 py-1">
          {gameMode === 'drive' ? (
            <>
              {/* Vehicle Durability (HP) */}
              <div
                aria-label={`Прочность автомобиля ${hpPct}%`}
                data-testid="hud-vehicle-hp-bar"
                className="h-1.5 flex-1 overflow-hidden rounded-sm bg-white/12"
              >
                <div
                  className={`h-full transition-[width] duration-150 ${hpColorClass}`}
                  style={{ width: `${hpPct}%` }}
                />
              </div>
              {/* Engine / Flood Water status strip */}
              <div
                aria-label={isVehicleFlooded ? 'Двигатель затоплен' : 'Состояние двигателя'}
                className="h-1.5 w-1/3 overflow-hidden rounded-sm bg-white/12"
              >
                <div
                  className={`h-full transition-colors duration-150 ${
                    isVehicleFlooded ? 'bg-cyan-400' : 'bg-sky-400/75'
                  }`}
                  style={{ width: `${statusPct}%` }}
                />
              </div>
            </>
          ) : (
            /* On-Foot / Swimming status bar */
            <div
              aria-label={isSwimming ? 'Плавание' : 'Выносливость'}
              className="h-1.5 w-full overflow-hidden rounded-sm bg-white/12"
            >
              <div
                className={`h-full transition-[width,background-color] duration-150 ${
                  isSwimming ? 'bg-cyan-400' : 'bg-sky-400/85'
                }`}
                style={{ width: `${statusPct}%` }}
              />
            </div>
          )}
        </div>

        {/* Compact District & GPS Distance Footer */}
        <div className="flex items-center justify-between gap-1.5 border-t border-white/8 bg-[#0a0e16]/94 px-2 py-1 font-mono text-[10px] leading-none">
          <span
            data-testid="minimap-district-label"
            className="truncate font-semibold tracking-wide text-zinc-200"
          >
            {isMobileLayout ? district.name.split(' ')[0] : district.name}
          </span>
          {gpsDistanceMeters !== null && (
            <span
              data-testid="minimap-gps-distance"
              className="inline-flex shrink-0 items-center gap-0.5 font-bold tabular-nums text-fuchsia-300"
            >
              <MapPin className="h-2.5 w-2.5 text-fuchsia-400" aria-hidden="true" />
              {formatGpsDistance(gpsDistanceMeters)}
            </span>
          )}
        </div>
      </div>
    </section>
  );
}
