import type { AABB2D, CityData } from './CityLayout';

/**
 * Single source of truth for world water elevations, live multi-layer wave height
 * (100% matched to WaterSystem GLSL vertex shader), smooth sloped ocean seabed,
 * and Central Park pond basin bathymetry.
 * Strictly zero heap allocations inside all query functions.
 */

export const WATER_LEVEL = -0.45;
export const POND_WATER_LEVEL = 0.24;

export const OCEAN_SEABED_MAX_DEPTH_Y = -7.5;
export const OCEAN_SLOPE_DISTANCE = 115.0; // meters from waterline to -7.5m abyss
export const BEACH_SLOPE_LEAD_IN = 14.0; // dry beach starts sloping smoothly 14m north of waterline
export const OCEAN_SWIM_BOUNDARY_OFFSET = 145.0; // far open-ocean boundary beyond shoreline

export const POND_MAX_DEPTH = 2.2; // 2.2m deep tranquil basin in Central Park
export const POND_RIM_ELEVATION = 0.14;

export const OCEAN_WAVE_AMP = 0.16;
export const OCEAN_WAVE_FREQ = 1.0;
export const POND_WAVE_AMP = 0.014;
export const POND_WAVE_FREQ = 2.1;

export interface WaterBoundsConfig {
  /** World Z where flat dry beach begins sloping gently toward the waterline. */
  readonly shoreSlopeStartZ: number;
  /** World Z where the sloped beach crosses WATER_LEVEL (-0.45m). */
  readonly waterLineZ: number;
  /** World Z of the far open-ocean world boundary (~145m offshore). */
  readonly farOceanBoundaryZ: number;
  /** Central Park pond AABB. */
  readonly pond: AABB2D;
}

export interface WaterQueryResult {
  isWater: boolean;
  isPond: boolean;
  surfaceY: number;
  seabedY: number;
  depth: number;
}

function clamp01(v: number): number {
  return v <= 0 ? 0 : v >= 1 ? 1 : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / Math.max(1e-6, edge1 - edge0));
  return t * t * (3 - 2 * t);
}

/**
 * Derives deterministic water & shoreline geometry bounds from CityData.
 */
export function createWaterBoundsConfig(cityData: CityData): WaterBoundsConfig {
  const beachMaxZ = cityData.waterfront.beachSand.maxZ;
  const waterLineZ = Number((beachMaxZ - 4.0).toFixed(3));
  const shoreSlopeStartZ = Number((waterLineZ - BEACH_SLOPE_LEAD_IN).toFixed(3));
  const farOceanBoundaryZ = Number((waterLineZ + OCEAN_SWIM_BOUNDARY_OFFSET).toFixed(3));
  return {
    shoreSlopeStartZ,
    waterLineZ,
    farOceanBoundaryZ,
    pond: cityData.park.pond,
  };
}

/**
 * Returns true if (x, z) lies inside the Central Park pond footprint.
 */
export function isInsideParkPond(x: number, z: number, pond: AABB2D): boolean {
  return x >= pond.minX && x <= pond.maxX && z >= pond.minZ && z <= pond.maxZ;
}

/**
 * Returns true if (x, z) lies in any interactive water body (Ocean Bay or Central Park pond).
 */
export function isWaterAreaAt(x: number, z: number, bounds: WaterBoundsConfig): boolean {
  return z >= bounds.waterLineZ || isInsideParkPond(x, z, bounds.pond);
}

/**
 * Exact 3-layer multi-directional swell displacement matching WaterSystem's GLSL vertex shader.
 * Smoothly attenuates to 0 near the shoreline so surf never clips through dry beach sand.
 */
export function computeOceanWaveOffset(
  x: number,
  z: number,
  time: number,
  waterLineZ: number,
  waveAmp = OCEAN_WAVE_AMP,
  waveFreq = OCEAN_WAVE_FREQ
): number {
  const shoreDist = z - waterLineZ;
  if (shoreDist <= 0) return 0;
  const shoreFade = smoothstep(0.0, 14.0, shoreDist);
  const w1 = Math.sin(x * 0.048 * waveFreq + z * 0.082 * waveFreq + time * 1.18);
  const w2 = Math.sin(x * -0.062 * waveFreq + z * 0.054 * waveFreq + time * 0.88);
  const w3 = Math.sin(x * 0.115 * waveFreq - z * 0.095 * waveFreq + time * 1.62);
  return (w1 * 0.52 + w2 * 0.33 + w3 * 0.15) * waveAmp * shoreFade;
}

/**
 * Gentle pond ripple offset matching WaterSystem's pond vertex shader.
 */
export function computePondWaveOffset(
  x: number,
  z: number,
  time: number,
  waveAmp = POND_WAVE_AMP,
  waveFreq = POND_WAVE_FREQ
): number {
  const w1 = Math.sin(x * 0.16 * waveFreq + z * 0.21 * waveFreq + time * 1.05);
  const w2 = Math.sin(x * -0.19 * waveFreq + z * 0.14 * waveFreq + time * 0.78);
  return (w1 * 0.6 + w2 * 0.4) * waveAmp;
}

/**
 * Exact continuous seabed elevation (world Y) across:
 * 1) Central Park pond: smooth concave basin sloping down to POND_WATER_LEVEL - 2.2m (-1.96m)
 * 2) Beach-to-Ocean shelf:
 *    - North of shoreSlopeStartZ: -0.05m (dry flat beach)
 *    - shoreSlopeStartZ .. waterLineZ: smooth linear/cubic transition from -0.05m -> WATER_LEVEL (-0.45m)
 *    - Offshore beyond waterLineZ: smooth realistic continental beach shelf dipping gently through
 *      wading shallows (-0.45m -> -1.4m in first 12m), pier dive zone (-3.5m..-6.2m), down to -7.5m!
 *
 * IMPORTANT: Identical formula is embedded in WaterSystem's seabed mesh & fragment depth absorption
 * so visual seabed, shader depth color, CollisionWorld, and cannon-es seabed colliders match 100%.
 */
export function computeSeabedHeightAt(x: number, z: number, bounds: WaterBoundsConfig): number {
  // 1. Central Park pond smooth bowl
  if (isInsideParkPond(x, z, bounds.pond)) {
    const pond = bounds.pond;
    const edgeDist = Math.min(x - pond.minX, pond.maxX - x, z - pond.minZ, pond.maxZ - z);
    // Smooth bowl: reaches full 2.2m depth (~-1.96m world Y) about 6m from the stone rim
    const bowlT = smoothstep(0.0, 6.2, edgeDist);
    const rimY = POND_RIM_ELEVATION;
    const floorY = POND_WATER_LEVEL - POND_MAX_DEPTH; // -1.96m
    return rimY + (floorY - rimY) * bowlT;
  }

  // 2. Dry flat beach north of the coastal slope lead-in
  if (z <= bounds.shoreSlopeStartZ) {
    return -0.05;
  }

  // 3. Dry wet-sand slope descending gently from -0.05m to WATER_LEVEL (-0.45m) at waterLineZ
  if (z <= bounds.waterLineZ) {
    const t = clamp01((z - bounds.shoreSlopeStartZ) / Math.max(0.01, bounds.waterLineZ - bounds.shoreSlopeStartZ));
    // Gentle convex-to-linear beach berm slope
    const eased = t * t * (2.2 - 1.2 * t);
    return -0.05 + (WATER_LEVEL - -0.05) * eased;
  }

  // 4. Offshore ocean seabed: smooth wadeable shallows -> deep pier plunge -> -7.5m floor
  const offshore = z - bounds.waterLineZ;
  const t = clamp01(offshore / OCEAN_SLOPE_DISTANCE);
  // Power curve ~1.18 gives an inviting ~12m shallow wadeable turquoise shelf, ~5.5m under pier ends, -7.5m offshore
  const shaped = Math.pow(t, 1.16);
  return WATER_LEVEL + (OCEAN_SEABED_MAX_DEPTH_Y - WATER_LEVEL) * shaped;
}

/**
 * Exact water surface height (base level + animated wave) at (x, z, time).
 */
export function computeWaterSurfaceHeightAt(
  x: number,
  z: number,
  time: number,
  bounds: WaterBoundsConfig
): number {
  if (isInsideParkPond(x, z, bounds.pond)) {
    return POND_WATER_LEVEL + computePondWaveOffset(x, z, time);
  }
  return WATER_LEVEL + computeOceanWaveOffset(x, z, time, bounds.waterLineZ);
}

/**
 * Writes full water query info (isWater, isPond, surfaceY, seabedY, depth) into `out` with 0 GC.
 */
export function queryWaterAt(
  x: number,
  z: number,
  time: number,
  bounds: WaterBoundsConfig,
  out: WaterQueryResult
): WaterQueryResult {
  const isPond = isInsideParkPond(x, z, bounds.pond);
  const isOcean = !isPond && z >= bounds.waterLineZ - 1.5;

  if (!isPond && !isOcean) {
    out.isWater = false;
    out.isPond = false;
    out.surfaceY = WATER_LEVEL;
    out.seabedY = computeSeabedHeightAt(x, z, bounds);
    out.depth = 0;
    return out;
  }

  const surfaceY = isPond
    ? POND_WATER_LEVEL + computePondWaveOffset(x, z, time)
    : WATER_LEVEL + computeOceanWaveOffset(x, z, time, bounds.waterLineZ);
  const seabedY = computeSeabedHeightAt(x, z, bounds);
  const depth = Math.max(0, surfaceY - seabedY);

  out.isWater = depth > 0.005 || isPond || z >= bounds.waterLineZ;
  out.isPond = isPond;
  out.surfaceY = surfaceY;
  out.seabedY = seabedY;
  out.depth = depth;
  return out;
}
