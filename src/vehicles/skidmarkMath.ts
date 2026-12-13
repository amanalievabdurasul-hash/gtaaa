import type { GroundSurfaceType } from '../physics/CollisionWorld';
import type { WheelTelemetry } from './VehiclePhysics';

export const SKID_SLIP_THRESHOLD = 0.25;
export const SKID_Y_OFFSET = 0.035;
export const SKID_MIN_SEGMENT_DIST = 0.22;
export const SKID_MAX_SEGMENT_DIST = 3.5;
export const SKID_MAX_VERTICAL_STEP = 0.12;

export const SMOKE_SLIP_THRESHOLD = 0.28;

export interface SurfaceTrackStyle {
  r: number;
  g: number;
  b: number;
  maxAlpha: number;
}

export interface SurfaceSmokeStyle {
  r: number;
  g: number;
  b: number;
  maxAlpha: number;
  buoyancy: number;
  endScale: number;
}

const TRACK_ASPHALT: SurfaceTrackStyle = { r: 0.06, g: 0.065, b: 0.075, maxAlpha: 0.78 };
const TRACK_PARK: SurfaceTrackStyle = { r: 0.19, g: 0.15, b: 0.09, maxAlpha: 0.62 };
const TRACK_SAND: SurfaceTrackStyle = { r: 0.38, g: 0.3, b: 0.19, maxAlpha: 0.56 };

const SMOKE_ASPHALT: SurfaceSmokeStyle = {
  r: 0.88,
  g: 0.9,
  b: 0.92,
  maxAlpha: 0.52,
  buoyancy: 0.85,
  endScale: 2.35,
};
const SMOKE_PARK: SurfaceSmokeStyle = {
  r: 0.66,
  g: 0.58,
  b: 0.44,
  maxAlpha: 0.48,
  buoyancy: 0.65,
  endScale: 2.15,
};
const SMOKE_SAND: SurfaceSmokeStyle = {
  r: 0.84,
  g: 0.73,
  b: 0.54,
  maxAlpha: 0.5,
  buoyancy: 0.6,
  endScale: 2.25,
};

export function getTrackStyleForSurface(surface: GroundSurfaceType): SurfaceTrackStyle {
  if (surface === 'sand') return TRACK_SAND;
  if (surface === 'park' || surface === 'ground') return TRACK_PARK;
  return TRACK_ASPHALT;
}

export function getSmokeStyleForSurface(surface: GroundSurfaceType): SurfaceSmokeStyle {
  if (surface === 'sand') return SMOKE_SAND;
  if (surface === 'park' || surface === 'ground') return SMOKE_PARK;
  return SMOKE_ASPHALT;
}

/**
 * Computes day/sunset/night ambient tint multiplier for smoke and tire marks so particles
 * blend naturally with sunset warmth and never glow neon-white at midnight.
 */
export function computeAmbientParticleTint(
  nightFactor: number,
  out: { r: number; g: number; b: number }
): { r: number; g: number; b: number } {
  const n = nightFactor < 0 ? 0 : nightFactor > 1 ? 1 : nightFactor;
  if (n <= 0.45) {
    // Daytime (0.0) -> warm twilight/sunset (0.45)
    const t = n / 0.45;
    out.r = 0.96 + (0.86 - 0.96) * t;
    out.g = 0.96 + (0.74 - 0.96) * t;
    out.b = 0.95 + (0.64 - 0.95) * t;
  } else {
    // Sunset (0.45) -> cool dim midnight (1.0)
    const t = (n - 0.45) / 0.55;
    out.r = 0.86 + (0.22 - 0.86) * t;
    out.g = 0.74 + (0.26 - 0.74) * t;
    out.b = 0.64 + (0.35 - 0.64) * t;
  }
  return out;
}

interface WheelRibbonState {
  hasPrev: boolean;
  prevX: number;
  prevY: number;
  prevZ: number;
  prevLeftX: number;
  prevLeftZ: number;
  hasPrevNormal: boolean;
  prevR: number;
  prevG: number;
  prevB: number;
  prevAlpha: number;
  uvV: number;
  burnoutCooldown: number;
}

/**
 * Pure zero-GC ring-buffer geometry manager for all 4 wheel skidmark ribbons.
 * Writes directly into pre-allocated Float32Arrays (positions, uvs, rgba colors)
 * for a strictly 1-Draw-Call Three.js BufferGeometry mesh.
 */
export class SkidmarkRingBuffer {
  public readonly maxSegments: number;
  public readonly positions: Float32Array;
  public readonly uvs: Float32Array;
  public readonly colors: Float32Array;
  public readonly indices: Uint16Array;

  public writeHead = 0;
  public activeSegmentCount = 0;
  public totalSegmentsEmitted = 0;
  public dirty = false;

  private readonly ribbons: [
    WheelRibbonState,
    WheelRibbonState,
    WheelRibbonState,
    WheelRibbonState,
  ];

  constructor(maxSegments: number) {
    this.maxSegments = Math.max(4, Math.floor(maxSegments));
    const vertCount = this.maxSegments * 4;

    this.positions = new Float32Array(vertCount * 3);
    this.uvs = new Float32Array(vertCount * 2);
    this.colors = new Float32Array(vertCount * 4);
    this.indices = new Uint16Array(this.maxSegments * 6);

    // Pre-bake static quad index buffer once (+Y outward winding)
    for (let i = 0; i < this.maxSegments; i++) {
      const v = i * 4;
      const idx = i * 6;
      this.indices[idx] = v;
      this.indices[idx + 1] = v + 1;
      this.indices[idx + 2] = v + 2;
      this.indices[idx + 3] = v + 1;
      this.indices[idx + 4] = v + 3;
      this.indices[idx + 5] = v + 2;
    }

    this.ribbons = [
      this.createRibbonState(),
      this.createRibbonState(),
      this.createRibbonState(),
      this.createRibbonState(),
    ];
  }

  private createRibbonState(): WheelRibbonState {
    return {
      hasPrev: false,
      prevX: 0,
      prevY: 0,
      prevZ: 0,
      prevLeftX: 1,
      prevLeftZ: 0,
      hasPrevNormal: false,
      prevR: 0.06,
      prevG: 0.065,
      prevB: 0.075,
      prevAlpha: 0,
      uvV: 0,
      burnoutCooldown: 0,
    };
  }

  /**
   * Disconnects all 4 active wheel ribbons without erasing existing road marks.
   * Call immediately on car teleport / reset (R) so no stretched artifact line spans the map.
   */
  public breakRibbons(): void {
    for (let i = 0; i < 4; i++) {
      const r = this.ribbons[i];
      r.hasPrev = false;
      r.hasPrevNormal = false;
      r.burnoutCooldown = 0;
    }
  }

  /**
   * Completely clears all skidmark geometry and breaks all 4 wheel ribbons.
   */
  public reset(): void {
    this.breakRibbons();
    this.writeHead = 0;
    this.activeSegmentCount = 0;
    this.positions.fill(0);
    this.colors.fill(0);
    this.dirty = true;
  }

  /**
   * Stamps a single standalone tire mark quad directly into the shared ring buffer (0 GC).
   */
  public emitExternalQuad(
    x0: number,
    y0: number,
    z0: number,
    x1: number,
    y1: number,
    z1: number,
    tireWidth: number,
    alpha: number,
    surface: GroundSurfaceType = 'road'
  ): void {
    const dx = x1 - x0;
    const dz = z1 - z0;
    const len = Math.hypot(dx, dz);
    if (len < 0.08 || len > SKID_MAX_SEGMENT_DIST) return;

    const invLen = 1 / len;
    const leftX = (dz * invLen) * (tireWidth * 0.5);
    const leftZ = (-dx * invLen) * (tireWidth * 0.5);
    const style = getTrackStyleForSurface(surface);
    const a = Math.max(0.05, Math.min(style.maxAlpha, alpha));

    const slot = this.writeHead;
    const vBase = slot * 4;
    const pBase = vBase * 3;
    const uvBase = vBase * 2;
    const cBase = vBase * 4;

    const py0 = y0 + SKID_Y_OFFSET;
    const py1 = y1 + SKID_Y_OFFSET;

    this.positions[pBase] = x0 + leftX;
    this.positions[pBase + 1] = py0;
    this.positions[pBase + 2] = z0 + leftZ;

    this.positions[pBase + 3] = x0 - leftX;
    this.positions[pBase + 4] = py0;
    this.positions[pBase + 5] = z0 - leftZ;

    this.positions[pBase + 6] = x1 + leftX;
    this.positions[pBase + 7] = py1;
    this.positions[pBase + 8] = z1 + leftZ;

    this.positions[pBase + 9] = x1 - leftX;
    this.positions[pBase + 10] = py1;
    this.positions[pBase + 11] = z1 - leftZ;

    this.uvs[uvBase] = 0;
    this.uvs[uvBase + 1] = 0;
    this.uvs[uvBase + 2] = 1;
    this.uvs[uvBase + 3] = 0;
    this.uvs[uvBase + 4] = 0;
    this.uvs[uvBase + 5] = len * 0.7;
    this.uvs[uvBase + 6] = 1;
    this.uvs[uvBase + 7] = len * 0.7;

    for (let k = 0; k < 4; k++) {
      const ci = cBase + k * 4;
      this.colors[ci] = style.r;
      this.colors[ci + 1] = style.g;
      this.colors[ci + 2] = style.b;
      this.colors[ci + 3] = k < 2 ? a * 0.75 : a;
    }

    this.writeHead = (slot + 1) % this.maxSegments;
    if (this.activeSegmentCount < this.maxSegments) {
      this.activeSegmentCount++;
    }
    this.totalSegmentsEmitted++;
    this.dirty = true;
  }

  public isRibbonActive(wheelIndex: number): boolean {
    if (wheelIndex < 0 || wheelIndex > 3) return false;
    return this.ribbons[wheelIndex].hasPrev;
  }

  /**
   * Updates all 4 wheel ribbons from VehiclePhysics wheel telemetry (0 heap allocations).
   */
  public update(
    dt: number,
    wheels: readonly [WheelTelemetry, WheelTelemetry, WheelTelemetry, WheelTelemetry],
    carFwdX: number,
    carFwdZ: number,
    isBurnout: boolean
  ): boolean {
    let wroteAny = false;

    for (let i = 0; i < 4; i++) {
      const w = wheels[i];
      const ribbon = this.ribbons[i];
      if (ribbon.burnoutCooldown > 0) {
        ribbon.burnoutCooldown = Math.max(0, ribbon.burnoutCooldown - dt);
      }

      if (w.slip <= SKID_SLIP_THRESHOLD) {
        ribbon.hasPrev = false;
        ribbon.hasPrevNormal = false;
        continue;
      }

      const cx = w.contactX;
      const cy = w.contactY + SKID_Y_OFFSET;
      const cz = w.contactZ;
      const style = getTrackStyleForSurface(w.surface);
      const slipNorm = Math.min(
        1,
        Math.max(0, (w.slip - SKID_SLIP_THRESHOLD) / (1 - SKID_SLIP_THRESHOLD))
      );
      const alpha = slipNorm * style.maxAlpha;

      // Stationary burnout rubber patch under spinning rear tires
      if (isBurnout && i >= 2 && w.slip > 0.85) {
        if (ribbon.burnoutCooldown <= 0) {
          const halfLen = 0.34;
          const leftX = carFwdZ;
          const leftZ = -carFwdX;
          const hw = w.width * 0.5;
          this.writeQuad(
            cx - carFwdX * halfLen,
            cy,
            cz - carFwdZ * halfLen,
            leftX * hw,
            leftZ * hw,
            style.r,
            style.g,
            style.b,
            alpha * 0.45,
            0,
            cx + carFwdX * halfLen,
            cy,
            cz + carFwdZ * halfLen,
            leftX * hw,
            leftZ * hw,
            style.r,
            style.g,
            style.b,
            alpha * 0.88,
            0.7
          );
          ribbon.burnoutCooldown = 0.22;
          wroteAny = true;
        }
        ribbon.hasPrev = false;
        ribbon.hasPrevNormal = false;
        continue;
      }

      if (!ribbon.hasPrev) {
        ribbon.hasPrev = true;
        ribbon.hasPrevNormal = false;
        ribbon.prevX = cx;
        ribbon.prevY = cy;
        ribbon.prevZ = cz;
        ribbon.prevR = style.r;
        ribbon.prevG = style.g;
        ribbon.prevB = style.b;
        // Fade smoothly in from 0 alpha on the very first anchor of a skid ribbon
        ribbon.prevAlpha = 0;
        ribbon.uvV = 0;
        continue;
      }

      const dx = cx - ribbon.prevX;
      const dy = cy - ribbon.prevY;
      const dz = cz - ribbon.prevZ;
      const horizDistSq = dx * dx + dz * dz;

      // Guard against sharp curb jumps or teleport spans — break ribbon cleanly!
      if (
        Math.abs(dy) > SKID_MAX_VERTICAL_STEP ||
        horizDistSq > SKID_MAX_SEGMENT_DIST * SKID_MAX_SEGMENT_DIST
      ) {
        ribbon.prevX = cx;
        ribbon.prevY = cy;
        ribbon.prevZ = cz;
        ribbon.prevR = style.r;
        ribbon.prevG = style.g;
        ribbon.prevB = style.b;
        ribbon.prevAlpha = 0;
        ribbon.hasPrevNormal = false;
        ribbon.uvV = 0;
        continue;
      }

      if (horizDistSq < SKID_MIN_SEGMENT_DIST * SKID_MIN_SEGMENT_DIST) {
        continue;
      }

      const dist = Math.sqrt(horizDistSq);
      const invDist = 1 / dist;
      // Right-handed Y-up: left perpendicular to travel direction (dx, 0, dz) is (dz, 0, -dx)
      const currLeftX = dz * invDist;
      const currLeftZ = -dx * invDist;
      const hw = w.width * 0.5;

      const pLeftX = ribbon.hasPrevNormal ? ribbon.prevLeftX : currLeftX;
      const pLeftZ = ribbon.hasPrevNormal ? ribbon.prevLeftZ : currLeftZ;
      const nextUvV = ribbon.uvV + dist * 1.15;

      this.writeQuad(
        ribbon.prevX,
        ribbon.prevY,
        ribbon.prevZ,
        pLeftX * hw,
        pLeftZ * hw,
        ribbon.prevR,
        ribbon.prevG,
        ribbon.prevB,
        ribbon.prevAlpha,
        ribbon.uvV,
        cx,
        cy,
        cz,
        currLeftX * hw,
        currLeftZ * hw,
        style.r,
        style.g,
        style.b,
        alpha,
        nextUvV
      );

      ribbon.prevX = cx;
      ribbon.prevY = cy;
      ribbon.prevZ = cz;
      ribbon.prevLeftX = currLeftX;
      ribbon.prevLeftZ = currLeftZ;
      ribbon.hasPrevNormal = true;
      ribbon.prevR = style.r;
      ribbon.prevG = style.g;
      ribbon.prevB = style.b;
      ribbon.prevAlpha = alpha;
      ribbon.uvV = nextUvV;
      wroteAny = true;
    }

    if (wroteAny) {
      this.dirty = true;
    }
    return wroteAny;
  }

  private writeQuad(
    x0: number,
    y0: number,
    z0: number,
    lx0: number,
    lz0: number,
    r0: number,
    g0: number,
    b0: number,
    a0: number,
    v0Uv: number,
    x1: number,
    y1: number,
    z1: number,
    lx1: number,
    lz1: number,
    r1: number,
    g1: number,
    b1: number,
    a1: number,
    v1Uv: number
  ): void {
    const slot = this.writeHead;
    const baseVert = slot * 4;
    const pOff = baseVert * 3;
    const uOff = baseVert * 2;
    const cOff = baseVert * 4;

    const pos = this.positions;
    // v0: prevLeft
    pos[pOff] = x0 + lx0;
    pos[pOff + 1] = y0;
    pos[pOff + 2] = z0 + lz0;
    // v1: prevRight
    pos[pOff + 3] = x0 - lx0;
    pos[pOff + 4] = y0;
    pos[pOff + 5] = z0 - lz0;
    // v2: currLeft
    pos[pOff + 6] = x1 + lx1;
    pos[pOff + 7] = y1;
    pos[pOff + 8] = z1 + lz1;
    // v3: currRight
    pos[pOff + 9] = x1 - lx1;
    pos[pOff + 10] = y1;
    pos[pOff + 11] = z1 - lz1;

    const uv = this.uvs;
    uv[uOff] = 0;
    uv[uOff + 1] = v0Uv;
    uv[uOff + 2] = 1;
    uv[uOff + 3] = v0Uv;
    uv[uOff + 4] = 0;
    uv[uOff + 5] = v1Uv;
    uv[uOff + 6] = 1;
    uv[uOff + 7] = v1Uv;

    const col = this.colors;
    // v0, v1 share prev RGBA
    col[cOff] = r0;
    col[cOff + 1] = g0;
    col[cOff + 2] = b0;
    col[cOff + 3] = a0;
    col[cOff + 4] = r0;
    col[cOff + 5] = g0;
    col[cOff + 6] = b0;
    col[cOff + 7] = a0;
    // v2, v3 share curr RGBA
    col[cOff + 8] = r1;
    col[cOff + 9] = g1;
    col[cOff + 10] = b1;
    col[cOff + 11] = a1;
    col[cOff + 12] = r1;
    col[cOff + 13] = g1;
    col[cOff + 14] = b1;
    col[cOff + 15] = a1;

    this.writeHead = (slot + 1) % this.maxSegments;
    if (this.activeSegmentCount < this.maxSegments) {
      this.activeSegmentCount += 1;
    }
    this.totalSegmentsEmitted += 1;
  }
}

/**
 * Deterministic zero-GC particle pool for tire smoke and off-road dust.
 * Packs active instances contiguously into pre-allocated Float32Arrays for 1-Draw-Call instancing.
 */
export class TireSmokePool {
  public readonly maxParticles: number;
  public readonly posSizeData: Float32Array; // vec4(x, y, z, size)
  public readonly rotAlphaData: Float32Array; // vec2(rotation, alpha)
  public readonly colorData: Float32Array; // vec3(r, g, b)
  public activeCount = 0;

  // Parallel structure-of-arrays (0 object allocations during gameplay!)
  private readonly alive: Uint8Array;
  private readonly px: Float32Array;
  private readonly py: Float32Array;
  private readonly pz: Float32Array;
  private readonly vx: Float32Array;
  private readonly vy: Float32Array;
  private readonly vz: Float32Array;
  private readonly age: Float32Array;
  private readonly life: Float32Array;
  private readonly startScale: Float32Array;
  private readonly endScale: Float32Array;
  private readonly rotation: Float32Array;
  private readonly rotSpeed: Float32Array;
  private readonly baseAlpha: Float32Array;
  private readonly cr: Float32Array;
  private readonly cg: Float32Array;
  private readonly cb: Float32Array;
  private readonly buoyancy: Float32Array;

  private readonly wheelEmitAccum = new Float32Array(4);
  private spawnCursor = 0;
  private rngState = 133791;

  constructor(maxParticles: number) {
    const n = Math.max(16, Math.floor(maxParticles));
    this.maxParticles = n;
    this.posSizeData = new Float32Array(n * 4);
    this.rotAlphaData = new Float32Array(n * 2);
    this.colorData = new Float32Array(n * 3);

    this.alive = new Uint8Array(n);
    this.px = new Float32Array(n);
    this.py = new Float32Array(n);
    this.pz = new Float32Array(n);
    this.vx = new Float32Array(n);
    this.vy = new Float32Array(n);
    this.vz = new Float32Array(n);
    this.age = new Float32Array(n);
    this.life = new Float32Array(n);
    this.startScale = new Float32Array(n);
    this.endScale = new Float32Array(n);
    this.rotation = new Float32Array(n);
    this.rotSpeed = new Float32Array(n);
    this.baseAlpha = new Float32Array(n);
    this.cr = new Float32Array(n);
    this.cg = new Float32Array(n);
    this.cb = new Float32Array(n);
    this.buoyancy = new Float32Array(n);
  }

  private nextRand(): number {
    // Fast deterministic xorshift32 (0 allocations)
    let x = this.rngState | 0;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.rngState = x;
    return ((x >>> 0) % 10000) / 10000;
  }

  public reset(): void {
    this.alive.fill(0);
    this.wheelEmitAccum.fill(0);
    this.activeCount = 0;
    this.spawnCursor = 0;
  }

  public update(
    dt: number,
    wheels: readonly [WheelTelemetry, WheelTelemetry, WheelTelemetry, WheelTelemetry],
    carVx: number,
    carVz: number,
    isBurnout: boolean
  ): number {
    if (!Number.isFinite(dt) || dt <= 0) return this.activeCount;
    const safeDt = Math.min(dt, 0.05);

    // 1. Spawn new smoke/dust puffs from slipping wheels (proportional to slip intensity)
    const maxRatePerWheel = this.maxParticles >= 120 ? 28 : 14;
    for (let i = 0; i < 4; i++) {
      const w = wheels[i];
      if (w.slip <= SMOKE_SLIP_THRESHOLD) {
        this.wheelEmitAccum[i] = 0;
        continue;
      }

      const slipNorm = Math.min(
        1,
        (w.slip - SMOKE_SLIP_THRESHOLD) / (1 - SMOKE_SLIP_THRESHOLD)
      );
      // Rear wheels emit thicker plumes than front wheels; burnouts get extra billowing smoke
      const axleScale = i >= 2 ? (isBurnout ? 1.35 : 1.0) : 0.45;
      this.wheelEmitAccum[i] += safeDt * maxRatePerWheel * slipNorm * axleScale;

      let spawnedThisWheel = 0;
      while (this.wheelEmitAccum[i] >= 1 && spawnedThisWheel < 3) {
        this.wheelEmitAccum[i] -= 1;
        this.spawnParticle(w, slipNorm, carVx, carVz, isBurnout);
        spawnedThisWheel++;
      }
    }

    // 2. Integrate living particles and pack GPU instance buffers contiguously
    const drag = Math.exp(-2.15 * safeDt);
    let outIdx = 0;
    const n = this.maxParticles;

    for (let i = 0; i < n; i++) {
      if (this.alive[i] === 0) continue;

      const nextAge = this.age[i] + safeDt;
      const totalLife = this.life[i];
      if (nextAge >= totalLife) {
        this.alive[i] = 0;
        continue;
      }
      this.age[i] = nextAge;

      // Horizontal air drag + gentle upward thermal buoyancy
      this.vx[i] *= drag;
      this.vz[i] *= drag;
      this.vy[i] += (this.buoyancy[i] - this.vy[i]) * (1 - Math.exp(-1.8 * safeDt));

      this.px[i] += this.vx[i] * safeDt;
      this.py[i] += this.vy[i] * safeDt;
      this.pz[i] += this.vz[i] * safeDt;
      this.rotation[i] += this.rotSpeed[i] * safeDt;

      const t = nextAge / totalLife;
      // Smooth ease-out expansion (0.4m -> ~2.25m)
      const scaleT = 1 - (1 - t) * (1 - t);
      const size = this.startScale[i] + (this.endScale[i] - this.startScale[i]) * scaleT;

      // Crisp smooth fade-in (first 14%) and organic fade-out (remaining 86%)
      const fadeIn = t < 0.14 ? t / 0.14 : 1;
      const fadeOut = 1 - t;
      const alpha = this.baseAlpha[i] * fadeIn * fadeOut * fadeOut;

      const p4 = outIdx * 4;
      this.posSizeData[p4] = this.px[i];
      this.posSizeData[p4 + 1] = this.py[i];
      this.posSizeData[p4 + 2] = this.pz[i];
      this.posSizeData[p4 + 3] = size;

      const r2 = outIdx * 2;
      this.rotAlphaData[r2] = this.rotation[i];
      this.rotAlphaData[r2 + 1] = alpha;

      const c3 = outIdx * 3;
      this.colorData[c3] = this.cr[i];
      this.colorData[c3 + 1] = this.cg[i];
      this.colorData[c3 + 2] = this.cb[i];

      outIdx++;
    }

    this.activeCount = outIdx;
    return outIdx;
  }

  private spawnParticle(
    wheel: WheelTelemetry,
    slipNorm: number,
    carVx: number,
    carVz: number,
    isBurnout: boolean
  ): void {
    // Prefer a dead slot; if full, recycle oldest cursor slot smoothly (strictly capped!)
    const n = this.maxParticles;
    let idx = -1;
    for (let k = 0; k < n; k++) {
      const probe = (this.spawnCursor + k) % n;
      if (this.alive[probe] === 0) {
        idx = probe;
        break;
      }
    }
    if (idx === -1) {
      idx = this.spawnCursor;
    }
    this.spawnCursor = (idx + 1) % n;

    const style = getSmokeStyleForSurface(wheel.surface);
    const jitterX = (this.nextRand() - 0.5) * 0.24;
    const jitterZ = (this.nextRand() - 0.5) * 0.24;
    const spreadVx = (this.nextRand() - 0.5) * (isBurnout ? 2.1 : 1.7);
    const spreadVz = (this.nextRand() - 0.5) * (isBurnout ? 2.1 : 1.7);
    const shadeJitter = 0.92 + this.nextRand() * 0.14;

    this.alive[idx] = 1;
    this.px[idx] = wheel.contactX + jitterX;
    this.py[idx] = wheel.contactY + 0.19 + this.nextRand() * 0.08;
    this.pz[idx] = wheel.contactZ + jitterZ;

    // Inherit ~30% of car velocity + soft outward turbulent kick + upward lift
    this.vx[idx] = carVx * 0.28 + spreadVx;
    this.vy[idx] = 0.55 + this.nextRand() * 0.65 + (isBurnout ? 0.35 : 0);
    this.vz[idx] = carVz * 0.28 + spreadVz;

    this.age[idx] = 0;
    this.life[idx] = 0.95 + this.nextRand() * 0.75;
    this.startScale[idx] = 0.42 + this.nextRand() * 0.16;
    this.endScale[idx] = style.endScale * (0.88 + this.nextRand() * 0.28);
    this.rotation[idx] = this.nextRand() * Math.PI * 2;
    this.rotSpeed[idx] = (this.nextRand() - 0.5) * 1.4;
    this.baseAlpha[idx] = style.maxAlpha * (0.55 + slipNorm * 0.45);
    this.cr[idx] = Math.min(1, style.r * shadeJitter);
    this.cg[idx] = Math.min(1, style.g * shadeJitter);
    this.cb[idx] = Math.min(1, style.b * shadeJitter);
    this.buoyancy[idx] = style.buoyancy * (0.85 + this.nextRand() * 0.3);
  }

  /**
   * Emits a lightweight locked-tire rubber smoke puff from an external wheel world position (0 GC).
   */
  public emitExternalPuff(
    x: number,
    y: number,
    z: number,
    vx: number,
    vz: number,
    intensity = 0.65
  ): void {
    const n = this.maxParticles;
    let idx = -1;
    for (let k = 0; k < n; k++) {
      const probe = (this.spawnCursor + k) % n;
      if (this.alive[probe] === 0) {
        idx = probe;
        break;
      }
    }
    if (idx === -1) {
      idx = this.spawnCursor;
    }
    this.spawnCursor = (idx + 1) % n;

    const style = SMOKE_ASPHALT;
    const clampInt = Math.max(0.25, Math.min(1.0, intensity));

    this.alive[idx] = 1;
    this.px[idx] = x + (this.nextRand() - 0.5) * 0.22;
    this.py[idx] = y + 0.16 + this.nextRand() * 0.08;
    this.pz[idx] = z + (this.nextRand() - 0.5) * 0.22;
    this.vx[idx] = vx * 0.24 + (this.nextRand() - 0.5) * 1.4;
    this.vy[idx] = 0.45 + this.nextRand() * 0.45;
    this.vz[idx] = vz * 0.24 + (this.nextRand() - 0.5) * 1.4;
    this.age[idx] = 0;
    this.life[idx] = 0.65 + this.nextRand() * 0.45;
    this.startScale[idx] = 0.36 + this.nextRand() * 0.12;
    this.endScale[idx] = 1.65 + this.nextRand() * 0.4;
    this.rotation[idx] = this.nextRand() * Math.PI * 2;
    this.rotSpeed[idx] = (this.nextRand() - 0.5) * 1.3;
    this.baseAlpha[idx] = style.maxAlpha * 0.72 * clampInt;
    this.cr[idx] = style.r;
    this.cg[idx] = style.g;
    this.cb[idx] = style.b;
    this.buoyancy[idx] = style.buoyancy * 0.85;
  }
}
