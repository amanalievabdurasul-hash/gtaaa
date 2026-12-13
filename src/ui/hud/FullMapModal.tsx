import { Compass, Crosshair, MapPin, Minus, Plus, Route, X } from 'lucide-react';
import {
  type PointerEvent as ReactPointerEvent,
  type WheelEvent as ReactWheelEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';
import { type GPSRoute, formatGpsDistance } from '../../navigation/GPSPathfinder';
import type { MinimapBaker, MapPoint2D, WorldPoint2D } from './MinimapBaker';
import type { RadarPoliceBlip, RadarVehicleBlip } from './RadarRenderer';

export interface FullMapSnapshot {
  playerX: number;
  playerZ: number;
  playerYaw: number;
  personalVehicles: readonly RadarVehicleBlip[];
  policeBlips: readonly RadarPoliceBlip[];
  gpsRoute: GPSRoute | null;
  gpsDistanceMeters: number | null;
}

interface FullMapModalProps {
  baker: MinimapBaker;
  snapshot: FullMapSnapshot;
  isMobileLayout: boolean;
  onSetWaypoint: (worldX: number, worldZ: number) => void;
  onClearWaypoint: () => void;
  onClose: () => void;
}

const MIN_ZOOM = 0.72;
const MAX_ZOOM = 3.8;

/**
 * Step 27: Interactive Fullscreen City Map & GPS Waypoint Planner (`FullMapModal`).
 *
 * - Shares the pre-baked offscreen `MinimapBaker` canvas (zero extra memory / draw calls).
 * - Smooth wheel / pinch / button zoom, drag panning, and Center-on-Player button.
 * - Click or tap anywhere to place a purple GPS waypoint & compute road path via `GPSPathfinder`;
 *   clicking near the existing waypoint (or clicking "Сбросить маршрут") removes it.
 */
export function FullMapModal({
  baker,
  snapshot,
  isMobileLayout,
  onSetWaypoint,
  onClearWaypoint,
  onClose,
}: FullMapModalProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [zoom, setZoom] = useState(0.96);
  const [pan, setPan] = useState<{ x: number; y: number }>(() => {
    const pt = baker.worldToMap(snapshot.playerX * 0.45, snapshot.playerZ * 0.45);
    return { x: pt.x, y: pt.y };
  });

  // Pointer drag / pinch state in refs for zero-lag gestures
  const pointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const dragStartRef = useRef<{
    x: number;
    y: number;
    panX: number;
    panY: number;
    moved: boolean;
  } | null>(null);
  const pinchStartRef = useRef<{ dist: number; zoom: number } | null>(null);

  const clampPan = useCallback(
    (nx: number, ny: number) => {
      const size = baker.metrics.canvasSize;
      return {
        x: Math.max(0, Math.min(size, nx)),
        y: Math.max(0, Math.min(size, ny)),
      };
    },
    [baker]
  );

  const handleCenterOnPlayer = useCallback(() => {
    const pt = baker.worldToMap(snapshot.playerX, snapshot.playerZ);
    setPan(clampPan(pt.x, pt.y));
    setZoom((z) => Math.max(1.25, z));
  }, [baker, clampPan, snapshot.playerX, snapshot.playerZ]);

  // Render map + districts + POIs + player + cars + purple GPS route whenever state changes
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const draw = () => {
      const cssW = canvas.clientWidth;
      const cssH = canvas.clientHeight;
      if (cssW < 20 || cssH < 20) return;

      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const targetW = Math.round(cssW * dpr);
      const targetH = Math.round(cssH * dpr);
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }

      const baseScale = Math.min(cssW, cssH) / (baker.metrics.canvasSize * 0.72);
      const scale = baseScale * zoom;
      const cx = cssW * 0.5;
      const cy = cssH * 0.5;

      const mapToScreenX = (mx: number) => cx + (mx - pan.x) * scale;
      const mapToScreenY = (my: number) => cy + (my - pan.y) * scale;
      const scratch: MapPoint2D = { x: 0, y: 0 };

      ctx.save();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      // Deep ocean backdrop
      ctx.fillStyle = '#122230';
      ctx.fillRect(0, 0, cssW, cssH);

      // Blit pre-baked static city map
      ctx.drawImage(
        baker.canvas,
        mapToScreenX(0),
        mapToScreenY(0),
        baker.metrics.canvasSize * scale,
        baker.metrics.canvasSize * scale
      );

      // District labels directly on map (offset below nearby POI circles so text never collides with icons)
      ctx.save();
      ctx.font = `700 ${Math.round(Math.max(10, Math.min(15, 10.5 * Math.sqrt(zoom))))}px "Plus Jakarta Sans", sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      for (let i = 0; i < baker.districtLabels.length; i++) {
        const lbl = baker.districtLabels[i];
        baker.worldToMap(lbl.x, lbl.z, scratch);
        const sx = mapToScreenX(scratch.x);
        let sy = mapToScreenY(scratch.y);
        for (let p = 0; p < baker.pois.length; p++) {
          const poi = baker.pois[p];
          const dx = poi.x - lbl.x;
          const dz = poi.z - lbl.z;
          if (dx * dx + dz * dz < 65 * 65) {
            sy += 20;
            break;
          }
        }
        if (sx < -80 || sx > cssW + 80 || sy < -30 || sy > cssH + 30) continue;
        ctx.fillStyle = 'rgba(7, 10, 16, 0.85)';
        ctx.fillText(lbl.title, sx + 1, sy + 1);
        ctx.fillStyle = 'rgba(226, 232, 240, 0.84)';
        ctx.fillText(lbl.title, sx, sy);
      }
      ctx.restore();

      // Active purple GPS route polyline
      const route = snapshot.gpsRoute;
      if (route && route.points.length >= 2) {
        ctx.save();
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.beginPath();
        baker.worldToMap(route.points[0].x, route.points[0].z, scratch);
        ctx.moveTo(mapToScreenX(scratch.x), mapToScreenY(scratch.y));
        for (let i = 1; i < route.points.length; i++) {
          baker.worldToMap(route.points[i].x, route.points[i].z, scratch);
          ctx.lineTo(mapToScreenX(scratch.x), mapToScreenY(scratch.y));
        }
        ctx.strokeStyle = 'rgba(20, 8, 32, 0.9)';
        ctx.lineWidth = 7.5;
        ctx.stroke();

        ctx.strokeStyle = '#c05cff';
        ctx.lineWidth = 4.5;
        ctx.stroke();
        ctx.restore();
      }

      // Iconic POIs
      for (let i = 0; i < baker.pois.length; i++) {
        const poi = baker.pois[i];
        baker.worldToMap(poi.x, poi.z, scratch);
        const sx = mapToScreenX(scratch.x);
        const sy = mapToScreenY(scratch.y);
        if (sx < -20 || sx > cssW + 20 || sy < -20 || sy > cssH + 20) continue;

        ctx.save();
        ctx.translate(sx, sy);
        ctx.fillStyle = 'rgba(10, 14, 22, 0.92)';
        ctx.beginPath();
        ctx.arc(0, 0, 10, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = 'rgba(255,255,255,0.22)';
        ctx.lineWidth = 1.2;
        ctx.stroke();

        if (poi.kind === 'park') {
          ctx.fillStyle = '#4ade80';
          ctx.beginPath();
          ctx.arc(0, -1.5, 4.5, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = '#166534';
          ctx.fillRect(-1.2, 2.5, 2.4, 3.6);
        } else if (poi.kind === 'pier') {
          ctx.strokeStyle = '#38bdf8';
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.arc(0, 0.8, 4.2, 0.15 * Math.PI, 0.85 * Math.PI);
          ctx.moveTo(0, -4.4);
          ctx.lineTo(0, 4.4);
          ctx.stroke();
        } else if (poi.kind === 'downtown') {
          ctx.fillStyle = '#94a3b8';
          ctx.fillRect(-4.2, -5.0, 3.6, 10.0);
          ctx.fillStyle = '#e2e8f0';
          ctx.fillRect(0.4, -2.8, 3.8, 7.8);
        } else {
          ctx.fillStyle = '#facc15';
          ctx.beginPath();
          ctx.moveTo(-5.0, 3.8);
          ctx.lineTo(5.0, 3.8);
          ctx.lineTo(5.0, -4.2);
          ctx.closePath();
          ctx.fill();
        }
        ctx.restore();
      }

      // Personal / last-used vehicles
      for (let i = 0; i < snapshot.personalVehicles.length; i++) {
        const pv = snapshot.personalVehicles[i];
        baker.worldToMap(pv.x, pv.z, scratch);
        const sx = mapToScreenX(scratch.x);
        const sy = mapToScreenY(scratch.y);
        ctx.save();
        ctx.translate(sx, sy);
        ctx.fillStyle = '#090d14';
        ctx.beginPath();
        ctx.arc(0, 0, 8.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#e0f2fe';
        ctx.fillRect(-4.5, -2.8, 9.0, 5.6);
        ctx.fillStyle = '#38bdf8';
        ctx.fillRect(-2.6, -4.4, 5.2, 2.0);
        ctx.restore();
      }

      // Active Police Interceptors & EVADING vision cones
      if (snapshot.policeBlips && snapshot.policeBlips.length > 0) {
        const ppm = baker.metrics.pixelsPerMeter * scale;
        for (let i = 0; i < snapshot.policeBlips.length; i++) {
          const pb = snapshot.policeBlips[i];
          baker.worldToMap(pb.x, pb.z, scratch);
          const sx = mapToScreenX(scratch.x);
          const sy = mapToScreenY(scratch.y);

          if ((pb.coneRangeM ?? 0) > 1) {
            const headingRad = Math.atan2(Math.cos(pb.yaw), Math.sin(pb.yaw));
            const coneLenPx = (pb.coneRangeM ?? 56) * ppm;
            const coneHalf = pb.coneHalfAngleRad ?? 1.134;
            ctx.save();
            ctx.fillStyle = i % 2 === 0 ? 'rgba(239, 68, 68, 0.22)' : 'rgba(59, 130, 246, 0.22)';
            ctx.strokeStyle = i % 2 === 0 ? 'rgba(248, 113, 113, 0.5)' : 'rgba(96, 165, 250, 0.5)';
            ctx.lineWidth = 1.2;
            ctx.beginPath();
            ctx.moveTo(sx, sy);
            ctx.arc(sx, sy, coneLenPx, headingRad - coneHalf, headingRad + coneHalf);
            ctx.closePath();
            ctx.fill();
            ctx.stroke();
            ctx.restore();
          }

          ctx.save();
          ctx.translate(sx, sy);
          ctx.fillStyle = '#090d14';
          ctx.beginPath();
          ctx.arc(0, 0, 8.2, 0, Math.PI * 2);
          ctx.fill();
          // Split red/blue police badge dot
          ctx.fillStyle = '#ef4444';
          ctx.beginPath();
          ctx.arc(0, 0, 5.8, Math.PI * 0.5, Math.PI * 1.5);
          ctx.fill();
          ctx.fillStyle = '#3b82f6';
          ctx.beginPath();
          ctx.arc(0, 0, 5.8, -Math.PI * 0.5, Math.PI * 0.5);
          ctx.fill();
          ctx.restore();
        }
      }

      // GPS Waypoint Pin
      if (route) {
        baker.worldToMap(route.targetX, route.targetZ, scratch);
        const sx = mapToScreenX(scratch.x);
        const sy = mapToScreenY(scratch.y);
        ctx.save();
        ctx.translate(sx, sy);
        ctx.strokeStyle = 'rgba(192, 92, 255, 0.45)';
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        ctx.arc(0, 0, 15, 0, Math.PI * 2);
        ctx.stroke();

        ctx.fillStyle = '#180826';
        ctx.beginPath();
        ctx.arc(0, 0, 9.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#c05cff';
        ctx.beginPath();
        ctx.arc(0, 0, 7.0, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.arc(0, 0, 2.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }

      // Player directional arrow (always north-up on fullscreen map!)
      baker.worldToMap(snapshot.playerX, snapshot.playerZ, scratch);
      const px = mapToScreenX(scratch.x);
      const py = mapToScreenY(scratch.y);
      const arrowRot = Math.atan2(Math.sin(snapshot.playerYaw), -Math.cos(snapshot.playerYaw));
      ctx.save();
      ctx.translate(px, py);
      ctx.rotate(arrowRot);
      ctx.beginPath();
      ctx.moveTo(0, -11.5);
      ctx.lineTo(8.5, 9.0);
      ctx.lineTo(0, 4.8);
      ctx.lineTo(-8.5, 9.0);
      ctx.closePath();
      ctx.fillStyle = '#ffffff';
      ctx.fill();
      ctx.lineWidth = 2.4;
      ctx.strokeStyle = '#090d14';
      ctx.stroke();
      ctx.restore();

      ctx.restore();
    };

    draw();
    const ro = new ResizeObserver(draw);
    ro.observe(canvas);
    return () => ro.disconnect();
  }, [baker, pan, snapshot, zoom]);

  const screenToWorld = useCallback(
    (clientX: number, clientY: number): WorldPoint2D | null => {
      const canvas = canvasRef.current;
      if (!canvas) return null;
      const rect = canvas.getBoundingClientRect();
      const sx = clientX - rect.left;
      const sy = clientY - rect.top;
      const baseScale = Math.min(rect.width, rect.height) / (baker.metrics.canvasSize * 0.72);
      const scale = baseScale * zoom;
      const mapX = pan.x + (sx - rect.width * 0.5) / scale;
      const mapY = pan.y + (sy - rect.height * 0.5) / scale;
      return baker.mapToWorld(mapX, mapY);
    },
    [baker, pan, zoom]
  );

  const handleWheel = (e: ReactWheelEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.15 : 0.87;
    setZoom((z) => Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Number((z * factor).toFixed(3)))));
  };

  const handlePointerDown = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Synthetic event fallback
    }
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (pointersRef.current.size === 1) {
      dragStartRef.current = {
        x: e.clientX,
        y: e.clientY,
        panX: pan.x,
        panY: pan.y,
        moved: false,
      };
      pinchStartRef.current = null;
    } else if (pointersRef.current.size === 2) {
      const pts = Array.from(pointersRef.current.values());
      const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
      pinchStartRef.current = { dist: Math.max(10, dist), zoom };
      if (dragStartRef.current) dragStartRef.current.moved = true;
    }
  };

  const handlePointerMove = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    if (!pointersRef.current.has(e.pointerId)) return;
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (pointersRef.current.size === 2 && pinchStartRef.current) {
      const pts = Array.from(pointersRef.current.values());
      const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
      const nextZoom = pinchStartRef.current.zoom * (dist / pinchStartRef.current.dist);
      setZoom(Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, nextZoom)));
      return;
    }

    const drag = dragStartRef.current;
    const canvas = canvasRef.current;
    if (!drag || !canvas) return;

    const dx = e.clientX - drag.x;
    const dy = e.clientY - drag.y;
    if (Math.hypot(dx, dy) > 6) {
      drag.moved = true;
    }
    if (drag.moved) {
      const rect = canvas.getBoundingClientRect();
      const baseScale = Math.min(rect.width, rect.height) / (baker.metrics.canvasSize * 0.72);
      const scale = baseScale * zoom;
      setPan(clampPan(drag.panX - dx / scale, drag.panY - dy / scale));
    }
  };

  const handlePointerUp = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    const drag = dragStartRef.current;
    const wasSingleTap = pointersRef.current.size === 1 && drag !== null && !drag.moved;
    pointersRef.current.delete(e.pointerId);
    if (pointersRef.current.size < 2) {
      pinchStartRef.current = null;
    }
    if (pointersRef.current.size === 0) {
      dragStartRef.current = null;
    }

    if (wasSingleTap) {
      const worldPt = screenToWorld(e.clientX, e.clientY);
      if (!worldPt) return;

      // Clicking near an existing waypoint toggles it OFF cleanly
      const activeRoute = snapshot.gpsRoute;
      if (
        activeRoute &&
        Math.hypot(worldPt.x - activeRoute.targetX, worldPt.z - activeRoute.targetZ) < 28 / zoom
      ) {
        onClearWaypoint();
      } else {
        onSetWaypoint(worldPt.x, worldPt.z);
      }
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Интерактивная карта города и GPS-навигатор"
      data-testid="full-map-modal"
      className="fixed inset-0 z-40 flex flex-col bg-[#080c14]/96 text-zinc-100 select-none"
    >
      {/* Top Map Header Bar */}
      <header className="flex items-center justify-between gap-3 border-b border-white/12 bg-[#0c111b] px-3.5 py-2.5 sm:px-5">
        <div className="flex items-center gap-2.5 min-w-0">
          <Compass className="h-4 w-4 text-fuchsia-400 shrink-0" aria-hidden="true" />
          <h2 className="text-sm sm:text-base font-semibold tracking-tight text-zinc-100 truncate">
            Карта города
          </h2>
          {snapshot.gpsRoute && snapshot.gpsDistanceMeters !== null && (
            <span
              data-testid="fullmap-gps-distance"
              className="inline-flex items-center gap-1 font-mono text-xs font-semibold tabular-nums text-fuchsia-300 whitespace-nowrap"
            >
              <Route className="h-3.5 w-3.5 text-fuchsia-400" aria-hidden="true" />
              GPS · {formatGpsDistance(snapshot.gpsDistanceMeters)}
            </span>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {snapshot.gpsRoute && (
            <button
              type="button"
              data-testid="fullmap-clear-route-btn"
              onClick={(e) => {
                e.currentTarget.blur();
                onClearWaypoint();
              }}
              className="inline-flex min-h-[36px] items-center gap-1.5 rounded-md border border-fuchsia-400/45 bg-fuchsia-500/18 px-3 py-1.5 text-xs font-semibold text-fuchsia-200 transition-colors hover:bg-fuchsia-500/28 whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-fuchsia-400"
            >
              <MapPin className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>Сбросить маршрут</span>
            </button>
          )}

          <button
            type="button"
            data-testid="fullmap-close-btn"
            aria-label="Закрыть карту"
            onClick={(e) => {
              e.currentTarget.blur();
              onClose();
            }}
            className={`inline-flex items-center justify-center gap-1.5 rounded-md border border-white/16 bg-white/[0.08] font-semibold text-zinc-100 transition-colors hover:bg-white/[0.16] whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 ${
              isMobileLayout ? 'min-h-[42px] px-4 text-xs' : 'min-h-[36px] px-3 text-xs'
            }`}
          >
            <X className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>Закрыть</span>
          </button>
        </div>
      </header>

      {/* Interactive Map Canvas Viewport */}
      <div className="relative flex-1 overflow-hidden">
        <canvas
          ref={canvasRef}
          data-testid="fullmap-canvas"
          onWheel={handleWheel}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          className="block h-full w-full cursor-crosshair touch-none"
        />

        {/* Right Zoom & Center Controls */}
        <div className="pointer-events-auto absolute right-3.5 top-3.5 flex flex-col gap-1.5">
          <button
            type="button"
            data-testid="fullmap-zoom-in"
            aria-label="Приблизить карту"
            onClick={(e) => {
              e.currentTarget.blur();
              setZoom((z) => Math.min(MAX_ZOOM, Number((z * 1.25).toFixed(3))));
            }}
            className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-white/16 bg-[#0c111b]/92 text-zinc-100 shadow-lg hover:bg-[#172030] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
          </button>
          <button
            type="button"
            data-testid="fullmap-zoom-out"
            aria-label="Отдалить карту"
            onClick={(e) => {
              e.currentTarget.blur();
              setZoom((z) => Math.max(MIN_ZOOM, Number((z * 0.8).toFixed(3))));
            }}
            className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-white/16 bg-[#0c111b]/92 text-zinc-100 shadow-lg hover:bg-[#172030] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
          >
            <Minus className="h-4 w-4" aria-hidden="true" />
          </button>
          <button
            type="button"
            data-testid="fullmap-center-btn"
            aria-label="Центрировать карту на игроке"
            title="Центрировать на игроке"
            onClick={(e) => {
              e.currentTarget.blur();
              handleCenterOnPlayer();
            }}
            className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-white/16 bg-[#0c111b]/92 text-sky-300 shadow-lg hover:bg-[#172030] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
          >
            <Crosshair className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        {/* Bottom Legend & Click-to-Set-GPS Instruction */}
        <footer className="pointer-events-none absolute inset-x-3 bottom-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-white/12 bg-[#0b1019]/92 px-3.5 py-2 text-[11px] text-zinc-300 shadow-xl">
          <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1">
            <span className="inline-flex items-center gap-1.5">
              <span className="inline-block h-2.5 w-2.5 rounded-full bg-white" aria-hidden="true" />
              Игрок
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="inline-block h-2.5 w-2.5 rounded-sm bg-sky-400" aria-hidden="true" />
              Личные авто
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="inline-block h-2.5 w-2.5 rounded-full bg-emerald-400" aria-hidden="true" />
              Парк
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="inline-block h-2.5 w-2.5 rounded-full bg-cyan-400" aria-hidden="true" />
              Пирс
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="inline-block h-2.5 w-2.5 rounded-sm bg-yellow-400" aria-hidden="true" />
              Трамплин
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="inline-block h-2.5 w-2.5 rounded-full bg-fuchsia-400" aria-hidden="true" />
              GPS-метка
            </span>
            {snapshot.policeBlips && snapshot.policeBlips.length > 0 && (
              <span className="inline-flex items-center gap-1.5">
                <span
                  className="inline-block h-2.5 w-2.5 rounded-full"
                  style={{
                    background: 'linear-gradient(90deg, #ef4444 50%, #3b82f6 50%)',
                  }}
                  aria-hidden="true"
                />
                Полиция
              </span>
            )}
          </div>

          <span className="font-mono text-[10px] text-zinc-400">
            {isMobileLayout
              ? 'Тап — поставить GPS · Щипок — зум'
              : 'Клик ЛКМ — поставить/снять GPS · Колесо — зум · N / Esc — закрыть'}
          </span>
        </footer>
      </div>
    </div>
  );
}
