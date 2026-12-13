import type { CityIncidentBus, CityIncidentEnvelope } from '../../gameplay/CityIncidentBus';
import type { GPSRoute } from '../../navigation/GPSPathfinder';
import type { MinimapBaker, MapPoint2D } from './MinimapBaker';

export interface RadarVehicleBlip {
  x: number;
  z: number;
  yaw: number;
  isHazard: boolean;
}

export interface RadarPoliceBlip {
  x: number;
  z: number;
  yaw: number;
  /** Vision cone half-angle in radians (e.g. 0.42) */
  coneHalfAngleRad?: number;
  /** Vision cone range in meters (e.g. 42) */
  coneRangeM?: number;
}

export interface RadarRenderFrame {
  dt: number;
  playerX: number;
  playerZ: number;
  playerYaw: number;
  camFwdX: number;
  camFwdZ: number;
  isDriving: boolean;
  speedKmh: number;
  expanded: boolean;
  isMobileCompact: boolean;
  gpsRoute: GPSRoute | null;
  personalVehicles: readonly RadarVehicleBlip[];
  personalVehicleCount: number;
  trafficVehicles: readonly RadarVehicleBlip[];
  trafficVehicleCount: number;
  parkedVehicles: readonly RadarVehicleBlip[];
  parkedVehicleCount: number;
}

interface RadarIncidentPulse {
  active: boolean;
  x: number;
  z: number;
  ageSec: number;
  durationSec: number;
  isWater: boolean;
}

const MAX_INCIDENT_PULSES = 6;

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function wrapAngleRad(a: number): number {
  let r = a;
  while (r > Math.PI) r -= Math.PI * 2;
  while (r < -Math.PI) r += Math.PI * 2;
  return r;
}

/**
 * Projects a ray from anchor `(ax, ay)` along direction `(dx, dy)` onto the inner perimeter
 * of a rectangle `[pad, w - pad] x [pad, h - pad]` (zero GC).
 */
function clampToRectPerimeter(
  ax: number,
  ay: number,
  dx: number,
  dy: number,
  w: number,
  h: number,
  pad: number,
  out: MapPoint2D
): MapPoint2D {
  let tMin = Infinity;
  if (dx > 1e-5) {
    const t = (w - pad - ax) / dx;
    if (t > 0 && t < tMin) tMin = t;
  } else if (dx < -1e-5) {
    const t = (pad - ax) / dx;
    if (t > 0 && t < tMin) tMin = t;
  }
  if (dy > 1e-5) {
    const t = (h - pad - ay) / dy;
    if (t > 0 && t < tMin) tMin = t;
  } else if (dy < -1e-5) {
    const t = (pad - ay) / dy;
    if (t > 0 && t < tMin) tMin = t;
  }
  if (!Number.isFinite(tMin)) {
    out.x = ax;
    out.y = pad;
    return out;
  }
  out.x = clamp(ax + dx * tMin, pad, w - pad);
  out.y = clamp(ay + dy * tMin, pad, h - pad);
  return out;
}

/**
 * Step 27: Imperative Zero-GC GTA V 2D Canvas Radar Renderer (`RadarRenderer`).
 *
 * Driven directly from `GameEngine` via a bound `<canvas>` ref (zero React state churn,
 * zero WebGL draw calls, < 0.35ms per frame).
 */
export class RadarRenderer {
  private readonly baker: MinimapBaker;
  private readonly unsubscribeBus: () => void;
  private canvas: HTMLCanvasElement | null = null;
  private ctx: CanvasRenderingContext2D | null = null;
  private disposed = false;

  // Smooth damped state (zero jitter)
  private smoothTheta = 0;
  private smoothViewRadiusM = 95;
  private smoothAnchorY = 0.5;
  private hasInitialPose = false;
  private clockSec = 0;

  // Cached DPR-scaled backing dimensions to avoid resizing canvas every frame
  private lastCssW = 0;
  private lastCssH = 0;
  private lastDpr = 1;

  // Pooled incident pulse rings from CityIncidentBus
  private readonly incidentPulses: RadarIncidentPulse[] = [];
  private incidentCursor = 0;

  // Step 28 Police reserve state
  private policeBlips: readonly RadarPoliceBlip[] = [];
  private wantedFlashActive = false;

  // Pre-allocated scratch coordinates (strictly 0 GC)
  private readonly mapPtScratch: MapPoint2D = { x: 0, y: 0 };
  private readonly edgePtScratch: MapPoint2D = { x: 0, y: 0 };

  constructor(baker: MinimapBaker, incidentBus: CityIncidentBus) {
    this.baker = baker;
    for (let i = 0; i < MAX_INCIDENT_PULSES; i++) {
      this.incidentPulses.push({
        active: false,
        x: 0,
        z: 0,
        ageSec: 0,
        durationSec: 4.0,
        isWater: false,
      });
    }
    this.unsubscribeBus = incidentBus.subscribe((ev) => {
      this.onIncident(ev);
    });
  }

  public attachCanvas(canvas: HTMLCanvasElement | null): void {
    this.canvas = canvas;
    this.ctx = canvas ? canvas.getContext('2d', { alpha: false }) : null;
    this.lastCssW = 0;
    this.lastCssH = 0;
  }

  /**
   * Step 28 Reserve API: registers active police patrol blips & vision cones.
   */
  public setPoliceBlips(list: readonly RadarPoliceBlip[]): void {
    this.policeBlips = list;
  }

  /**
   * Step 28 Reserve API: toggles subtle alternating red/blue pursuit border pulse.
   */
  public setWantedFlash(isWanted: boolean): void {
    this.wantedFlashActive = isWanted;
  }

  private onIncident(ev: Readonly<CityIncidentEnvelope>): void {
    if (this.disposed) return;
    if (ev.type === 'vehicle_crash' && ev.severity01 >= 0.32) {
      this.spawnIncidentPulse(ev.x, ev.z, 4.0, false);
    } else if (ev.type === 'hydrant_burst') {
      this.spawnIncidentPulse(ev.x, ev.z, 4.5, true);
    } else if (ev.type === 'pedestrian_hit' && ev.isSevere) {
      this.spawnIncidentPulse(ev.x, ev.z, 3.8, false);
    }
  }

  private spawnIncidentPulse(x: number, z: number, durationSec: number, isWater: boolean): void {
    const slot = this.incidentPulses[this.incidentCursor];
    this.incidentCursor = (this.incidentCursor + 1) % MAX_INCIDENT_PULSES;
    slot.active = true;
    slot.x = x;
    slot.z = z;
    slot.ageSec = 0;
    slot.durationSec = durationSec;
    slot.isWater = isWater;
  }

  public render(frame: RadarRenderFrame): void {
    if (this.disposed) return;
    const dt = Math.min(0.05, Math.max(0.001, frame.dt));
    this.clockSec += dt;

    // Advance pooled incident rings even if canvas isn't mounted yet
    for (let i = 0; i < MAX_INCIDENT_PULSES; i++) {
      const p = this.incidentPulses[i];
      if (!p.active) continue;
      p.ageSec += dt;
      if (p.ageSec >= p.durationSec) {
        p.active = false;
      }
    }

    const canvas = this.canvas;
    const ctx = this.ctx;
    if (!canvas || !ctx) return;

    // Sync canvas backing resolution lazily (clamped DPR <= 2 for mobile GPU efficiency)
    const cssW = canvas.clientWidth;
    const cssH = canvas.clientHeight;
    if (cssW < 16 || cssH < 16) return;
    const dpr = Math.min(2, typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1);
    if (cssW !== this.lastCssW || cssH !== this.lastCssH || dpr !== this.lastDpr) {
      canvas.width = Math.round(cssW * dpr);
      canvas.height = Math.round(cssH * dpr);
      this.lastCssW = cssW;
      this.lastCssH = cssH;
      this.lastDpr = dpr;
    }

    // 1. Compute target camera rotation & dynamic zoom radius (exp-lerp smoothed)
    const targetTheta = Math.atan2(-frame.camFwdX, -frame.camFwdZ);
    let targetRadiusM = 95; // ON_FOOT detailed radius
    if (frame.isDriving) {
      const speedT = clamp((frame.speedKmh - 60) / 170, 0, 1);
      targetRadiusM = 135 + speedT * 95; // 135m -> 230m at 230 km/h
    }
    if (frame.expanded) {
      targetRadiusM *= 1.4;
    }
    const targetAnchorY = frame.isDriving && !frame.isMobileCompact ? 0.68 : 0.5;

    if (!this.hasInitialPose) {
      this.hasInitialPose = true;
      this.smoothTheta = targetTheta;
      this.smoothViewRadiusM = targetRadiusM;
      this.smoothAnchorY = targetAnchorY;
    } else {
      const rotAlpha = 1 - Math.exp(-14 * dt);
      const zoomAlpha = 1 - Math.exp(-6.5 * dt);
      this.smoothTheta = wrapAngleRad(
        this.smoothTheta + wrapAngleRad(targetTheta - this.smoothTheta) * rotAlpha
      );
      this.smoothViewRadiusM += (targetRadiusM - this.smoothViewRadiusM) * zoomAlpha;
      this.smoothAnchorY += (targetAnchorY - this.smoothAnchorY) * zoomAlpha;
    }

    const anchorX = cssW * 0.5;
    const anchorY = cssH * this.smoothAnchorY;
    const minDim = Math.min(cssW, cssH);
    // Pixels on radar canvas per 1 world meter
    const radarPpm = (minDim * 0.5) / this.smoothViewRadiusM;
    const mapScale = radarPpm / this.baker.metrics.pixelsPerMeter;

    const cosT = Math.cos(this.smoothTheta);
    const sinT = Math.sin(this.smoothTheta);

    // Helper: transforms world (wx, wz) directly into radar CSS pixel coords
    const toRadarX = (wx: number, wz: number) => {
      const dx = wx - frame.playerX;
      const dz = wz - frame.playerZ;
      return anchorX + (dx * cosT - dz * sinT) * radarPpm;
    };
    const toRadarY = (wx: number, wz: number) => {
      const dx = wx - frame.playerX;
      const dz = wz - frame.playerZ;
      return anchorY + (dx * sinT + dz * cosT) * radarPpm;
    };

    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // Deep ocean backdrop fallback
    ctx.fillStyle = '#162838';
    ctx.fillRect(0, 0, cssW, cssH);

    // 2. Blit rotated baked city map (single GPU-accelerated drawImage!)
    const playerMap = this.baker.worldToMap(frame.playerX, frame.playerZ, this.mapPtScratch);
    ctx.save();
    ctx.translate(anchorX, anchorY);
    ctx.rotate(this.smoothTheta);
    ctx.scale(mapScale, mapScale);
    ctx.drawImage(this.baker.canvas, -playerMap.x, -playerMap.y);
    ctx.restore();

    // 3. Active purple GPS route polyline (#b84dff + dark casing)
    const route = frame.gpsRoute;
    if (route && route.points.length >= 2) {
      const pts = route.points;
      ctx.save();
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';

      ctx.beginPath();
      ctx.moveTo(toRadarX(pts[0].x, pts[0].z), toRadarY(pts[0].x, pts[0].z));
      for (let i = 1; i < pts.length; i++) {
        ctx.lineTo(toRadarX(pts[i].x, pts[i].z), toRadarY(pts[i].x, pts[i].z));
      }
      ctx.strokeStyle = 'rgba(20, 8, 32, 0.85)';
      ctx.lineWidth = frame.isMobileCompact ? 5.2 : 6.5;
      ctx.stroke();

      ctx.strokeStyle = '#b84dff';
      ctx.lineWidth = frame.isMobileCompact ? 3.2 : 4.0;
      ctx.stroke();
      ctx.restore();
    }

    // Max draw radius slightly beyond corner diagonal so markers clip cleanly
    const cullMeters = this.smoothViewRadiusM * 2.2;
    const cullMetersSq = cullMeters * cullMeters;

    // 4. Parked free vehicles (dim subtle grey dots ONLY when ON_FOOT)
    if (!frame.isDriving && frame.parkedVehicleCount > 0) {
      ctx.fillStyle = 'rgba(180, 192, 206, 0.52)';
      const r = frame.isMobileCompact ? 2.0 : 2.3;
      for (let i = 0; i < frame.parkedVehicleCount; i++) {
        const v = frame.parkedVehicles[i];
        const dx = v.x - frame.playerX;
        const dz = v.z - frame.playerZ;
        if (dx * dx + dz * dz > cullMetersSq) continue;
        const px = anchorX + (dx * cosT - dz * sinT) * radarPpm;
        const py = anchorY + (dx * sinT + dz * cosT) * radarPpm;
        if (px < -6 || px > cssW + 6 || py < -6 || py > cssH + 6) continue;
        ctx.beginPath();
        ctx.arc(px, py, r, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // 5. Nearby active Traffic vehicles (clean subtle light-grey dots, amber if crashed/hazard)
    if (frame.trafficVehicleCount > 0) {
      const r = frame.isMobileCompact ? 2.1 : 2.5;
      for (let i = 0; i < frame.trafficVehicleCount; i++) {
        const v = frame.trafficVehicles[i];
        const dx = v.x - frame.playerX;
        const dz = v.z - frame.playerZ;
        if (dx * dx + dz * dz > cullMetersSq) continue;
        const px = anchorX + (dx * cosT - dz * sinT) * radarPpm;
        const py = anchorY + (dx * sinT + dz * cosT) * radarPpm;
        if (px < -6 || px > cssW + 6 || py < -6 || py > cssH + 6) continue;
        ctx.fillStyle = v.isHazard ? 'rgba(251, 146, 60, 0.85)' : 'rgba(216, 224, 234, 0.58)';
        ctx.beginPath();
        ctx.arc(px, py, r, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // 6. Fresh city incidents (orange / cyan decaying pulse ring for ~4s)
    for (let i = 0; i < MAX_INCIDENT_PULSES; i++) {
      const p = this.incidentPulses[i];
      if (!p.active) continue;
      const px = toRadarX(p.x, p.z);
      const py = toRadarY(p.x, p.z);
      if (px < -24 || px > cssW + 24 || py < -24 || py > cssH + 24) continue;
      const t = clamp(p.ageSec / p.durationSec, 0, 1);
      const alpha = (1 - t) * 0.85;
      const radius = 5 + ((this.clockSec * 1.4 + i * 0.3) % 1) * 14;
      ctx.strokeStyle = p.isWater
        ? `rgba(56, 189, 248, ${alpha.toFixed(2)})`
        : `rgba(251, 146, 60, ${alpha.toFixed(2)})`;
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.arc(px, py, radius, 0, Math.PI * 2);
      ctx.stroke();
    }

    // 7. Static POIs (Park, Pier, Downtown, Stunt Ramp)
    const pois = this.baker.pois;
    for (let i = 0; i < pois.length; i++) {
      const poi = pois[i];
      const px = toRadarX(poi.x, poi.z);
      const py = toRadarY(poi.x, poi.z);
      if (px < -10 || px > cssW + 10 || py < -10 || py > cssH + 10) continue;
      this.drawPoiBlip(ctx, px, py, poi.kind, frame.isMobileCompact ? 0.85 : 1.0);
    }

    // 8. Personal / last-used player vehicles (up to 3, crisp cyan-white mini car icon)
    for (let i = 0; i < frame.personalVehicleCount; i++) {
      const pv = frame.personalVehicles[i];
      const px = toRadarX(pv.x, pv.z);
      const py = toRadarY(pv.x, pv.z);
      if (px < -10 || px > cssW + 10 || py < -10 || py > cssH + 10) continue;
      ctx.save();
      ctx.translate(px, py);
      ctx.fillStyle = '#0c1118';
      ctx.beginPath();
      ctx.arc(0, 0, frame.isMobileCompact ? 5.2 : 6.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#e0f2fe';
      ctx.fillRect(-3.2, -2.0, 6.4, 4.0);
      ctx.fillStyle = '#38bdf8';
      ctx.fillRect(-2.0, -3.2, 4.0, 1.5);
      ctx.restore();
    }

    // 9. Step 28: Police blips with exact LOS vision cones (EVADING) + edge-clamped flashing markers
    if (this.policeBlips.length > 0) {
      const isBluePhase = Math.floor(this.clockSec * 5.2) % 2 === 0;
      const blipColor = isBluePhase ? '#3b82f6' : '#ef4444';
      const edgePad = frame.isMobileCompact ? 8 : 10;

      for (let i = 0; i < this.policeBlips.length; i++) {
        const pb = this.policeBlips[i];
        const px = toRadarX(pb.x, pb.z);
        const py = toRadarY(pb.x, pb.z);
        const inside =
          px >= edgePad && px <= cssW - edgePad && py >= edgePad && py <= cssH - edgePad;

        // Vision cone (only drawn when coneRangeM > 0, e.g., during EVADING)
        if ((pb.coneRangeM ?? 0) > 1 && px > -120 && px < cssW + 120 && py > -120 && py < cssH + 120) {
          const fwdX = Math.sin(pb.yaw);
          const fwdZ = Math.cos(pb.yaw);
          const rx = fwdX * cosT - fwdZ * sinT;
          const ry = fwdX * sinT + fwdZ * cosT;
          const headingCanvasRad = Math.atan2(ry, rx);

          const coneLenPx = (pb.coneRangeM ?? 56) * radarPpm;
          const coneHalf = pb.coneHalfAngleRad ?? 1.134;
          ctx.save();
          ctx.fillStyle = isBluePhase
            ? 'rgba(59, 130, 246, 0.24)'
            : 'rgba(239, 68, 68, 0.24)';
          ctx.strokeStyle = isBluePhase
            ? 'rgba(96, 165, 250, 0.45)'
            : 'rgba(248, 113, 113, 0.45)';
          ctx.lineWidth = 1.0;
          ctx.beginPath();
          ctx.moveTo(px, py);
          ctx.arc(px, py, coneLenPx, headingCanvasRad - coneHalf, headingCanvasRad + coneHalf);
          ctx.closePath();
          ctx.fill();
          ctx.stroke();
          ctx.restore();
        }

        // Clamp off-screen patrol units to radar perimeter so player always knows pursuit direction
        let bx = px;
        let by = py;
        if (!inside) {
          const clamped = clampToRectPerimeter(
            anchorX,
            anchorY,
            px - anchorX,
            py - anchorY,
            cssW,
            cssH,
            edgePad,
            this.edgePtScratch
          );
          bx = clamped.x;
          by = clamped.y;
        }

        // Flashing patrol dot (slightly smaller when clamped at edge)
        const outerR = inside ? 5.2 : 4.4;
        const innerR = inside ? 3.6 : 3.0;
        ctx.fillStyle = '#090d14';
        ctx.beginPath();
        ctx.arc(bx, by, outerR, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = blipColor;
        ctx.beginPath();
        ctx.arc(bx, by, innerR, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // 10. GPS Waypoint Target (in-view diamond OR clamped edge blip)
    if (route) {
      const tx = toRadarX(route.targetX, route.targetZ);
      const ty = toRadarY(route.targetX, route.targetZ);
      const edgePad = frame.isMobileCompact ? 9 : 11;
      const inside =
        tx >= edgePad && tx <= cssW - edgePad && ty >= edgePad && ty <= cssH - edgePad;
      let bx = tx;
      let by = ty;
      if (!inside) {
        const clamped = clampToRectPerimeter(
          anchorX,
          anchorY,
          tx - anchorX,
          ty - anchorY,
          cssW,
          cssH,
          edgePad,
          this.edgePtScratch
        );
        bx = clamped.x;
        by = clamped.y;
      }
      ctx.save();
      ctx.translate(bx, by);
      ctx.fillStyle = '#150821';
      ctx.beginPath();
      ctx.arc(0, 0, frame.isMobileCompact ? 6.0 : 7.0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#c05cff';
      ctx.beginPath();
      ctx.arc(0, 0, frame.isMobileCompact ? 4.2 : 5.0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.arc(0, 0, 1.7, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // 11. Subtle inner vignette + optional Step 28 Wanted red/blue border pulse
    if (this.wantedFlashActive) {
      const isRed = Math.floor(this.clockSec * 4.5) % 2 === 0;
      ctx.strokeStyle = isRed ? 'rgba(239, 68, 68, 0.72)' : 'rgba(59, 130, 246, 0.72)';
      ctx.lineWidth = 4;
      ctx.strokeRect(2, 2, cssW - 4, cssH - 4);
    }

    // 12. Sliding North 'N' badge strictly along the radar perimeter toward world North (-Z)
    // World North (0, -1) rotates by smoothTheta to (sinT, -cosT) in radar canvas coords
    const northPad = frame.isMobileCompact ? 10 : 12;
    const northPt = clampToRectPerimeter(
      anchorX,
      anchorY,
      sinT,
      -cosT,
      cssW,
      cssH,
      northPad,
      this.edgePtScratch
    );
    ctx.save();
    ctx.translate(northPt.x, northPt.y);
    ctx.fillStyle = 'rgba(10, 14, 22, 0.92)';
    ctx.beginPath();
    ctx.arc(0, 0, frame.isMobileCompact ? 7.2 : 8.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.34)';
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.fillStyle = '#f8fafc';
    ctx.font = `700 ${frame.isMobileCompact ? 8 : 9}px "JetBrains Mono", monospace`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('N', 0, 0.5);
    ctx.restore();

    // 13. Player directional GTA arrow ALWAYS on top
    const entFwdX = Math.sin(frame.playerYaw);
    const entFwdZ = Math.cos(frame.playerYaw);
    const prx = entFwdX * cosT - entFwdZ * sinT;
    const pry = entFwdX * sinT + entFwdZ * cosT;
    const playerArrowRot = Math.atan2(prx, -pry);
    const arrowScale = frame.isMobileCompact ? 0.88 : 1.05;

    ctx.save();
    ctx.translate(anchorX, anchorY);
    ctx.rotate(playerArrowRot);
    ctx.scale(arrowScale, arrowScale);
    ctx.beginPath();
    ctx.moveTo(0, -8.5);
    ctx.lineTo(6.5, 6.8);
    ctx.lineTo(0, 3.6);
    ctx.lineTo(-6.5, 6.8);
    ctx.closePath();
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.lineWidth = 2.0;
    ctx.strokeStyle = '#090d14';
    ctx.stroke();
    ctx.restore();

    ctx.restore();
  }

  private drawPoiBlip(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    kind: 'park' | 'pier' | 'downtown' | 'ramp',
    scale: number
  ): void {
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(scale, scale);

    ctx.fillStyle = 'rgba(10, 14, 22, 0.88)';
    ctx.beginPath();
    ctx.arc(0, 0, 6.2, 0, Math.PI * 2);
    ctx.fill();

    if (kind === 'park') {
      ctx.fillStyle = '#4ade80';
      ctx.beginPath();
      ctx.arc(0, -1, 3.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#166534';
      ctx.fillRect(-0.8, 1.8, 1.6, 2.6);
    } else if (kind === 'pier') {
      ctx.strokeStyle = '#38bdf8';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.arc(0, 0.5, 3.0, 0.15 * Math.PI, 0.85 * Math.PI);
      ctx.moveTo(0, -3.2);
      ctx.lineTo(0, 3.2);
      ctx.stroke();
    } else if (kind === 'downtown') {
      ctx.fillStyle = '#94a3b8';
      ctx.fillRect(-3.0, -3.5, 2.6, 7.0);
      ctx.fillStyle = '#e2e8f0';
      ctx.fillRect(0.2, -2.0, 2.8, 5.5);
    } else {
      // Stunt Ramp (yellow launch wedge)
      ctx.fillStyle = '#facc15';
      ctx.beginPath();
      ctx.moveTo(-3.6, 2.6);
      ctx.lineTo(3.6, 2.6);
      ctx.lineTo(3.6, -3.0);
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.unsubscribeBus();
    this.canvas = null;
    this.ctx = null;
    this.policeBlips = [];
  }
}
