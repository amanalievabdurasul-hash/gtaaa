import type { NavigationGraph, RoadNode } from '../ai/NavigationGraph';
import type { CityData } from '../world/CityLayout';

export type TurnSignalMode = 'off' | 'left' | 'right' | 'hazard';

export interface HoodCamOffset {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly lookY: number;
  readonly backY: number;
  readonly backZ: number;
}

export interface VehicleSpecs {
  readonly length: number;
  readonly width: number;
  readonly height: number;
  readonly halfLength: number;
  readonly halfWidth: number;
  readonly clearance: number;
  readonly wheelbase: number;
  readonly trackWidth: number;
  readonly frontTrackWidth: number;
  readonly rearTrackWidth: number;
  readonly wheelRadius: number;
  readonly frontTireWidth: number;
  readonly rearTireWidth: number;
  readonly frontAxleZ: number;
  readonly rearAxleZ: number;
  readonly maxSteerRad: number;
  readonly hoodCamOffset: HoodCamOffset;
  readonly chaseCamDistanceMultiplier: number;
  readonly chaseCamHeightOffset: number;
  /** Canonical local forward direction (+Z so yaw = atan2(dirX, dirZ) and +X is left) */
  readonly forwardAxis: '+Z';
  readonly forwardVector: { readonly x: 0; readonly y: 0; readonly z: 1 };
}

/**
 * Exact real-world supercar dimensions (meters) exported for Step 12 vehicle physics
 * and CollisionWorld.resolveOBB integration.
 */
export const SPORTS_CAR_SPECS: VehicleSpecs = {
  length: 4.56,
  width: 2.02,
  height: 1.22,
  halfLength: 2.28,
  halfWidth: 1.01,
  clearance: 0.16,
  wheelbase: 2.74,
  trackWidth: 1.73,
  frontTrackWidth: 1.72,
  rearTrackWidth: 1.74,
  wheelRadius: 0.35,
  frontTireWidth: 0.25,
  rearTireWidth: 0.31,
  frontAxleZ: 1.36,
  rearAxleZ: -1.38,
  maxSteerRad: 0.52, // ~30 degrees
  hoodCamOffset: {
    x: 0,
    y: 0.94,
    z: 0.88,
    lookY: 0.88,
    backY: 1.34,
    backZ: -0.95,
  },
  chaseCamDistanceMultiplier: 1.0,
  chaseCamHeightOffset: 0.0,
  forwardAxis: '+Z',
  forwardVector: { x: 0, y: 0, z: 1 },
} as const;

export interface CarPaintPreset {
  readonly id: string;
  readonly name: string;
  readonly hex: number;
  readonly cssHex: string;
}

export const CAR_PAINT_PRESETS: readonly CarPaintPreset[] = [
  { id: 'rosso', name: 'Алый', hex: 0xc81422, cssHex: '#c81422' },
  { id: 'miami-blue', name: 'Синий', hex: 0x0b6ae8, cssHex: '#0b6ae8' },
  { id: 'papaya', name: 'Оранж', hex: 0xe85a10, cssHex: '#e85a10' },
  { id: 'emerald', name: 'Изумруд', hex: 0x0a7c4b, cssHex: '#0a7c4b' },
  { id: 'graphite', name: 'Графит', hex: 0x3b4454, cssHex: '#3b4454' },
] as const;

export interface VehicleSpawnPose {
  x: number;
  y: number;
  z: number;
  yaw: number;
  dirX: number;
  dirZ: number;
  nodeId: string;
}

export interface ShowcaseCameraPose {
  position: { x: number; y: number; z: number };
  lookTarget: { x: number; y: number; z: number };
}

export interface TurnSignalBlinkState {
  leftActive: boolean;
  rightActive: boolean;
}

export interface DemoRigPose {
  steerRad: number;
  spinDeltaRad: number;
  heave: number;
  pitch: number;
  roll: number;
}

/**
 * Selects a clean, open straight lane position on the wide South Coastal Highway
 * right where Downtown meets the Waterfront Promenade, oriented strictly along the
 * NavigationGraph right-hand lane with y = 0.0 (tires flush on road asphalt).
 */
export function selectShowcaseSpawnPose(
  cityData: CityData,
  navGraph: NavigationGraph
): VehicleSpawnPose {
  const zLines = cityData.grid.zLines;
  // zLines[length - 1] is the ocean beach boundary; zLines[length - 2] is the 4-lane South Coastal Ring Highway
  const southHighwayZ = zLines[Math.max(0, zLines.length - 2)];

  // Pick a mid-block westbound straight lane on the South Coastal Highway right at the
  // Downtown-Waterfront junction (x near 0) so the 3/4 front camera frames BOTH Downtown & coastal sky
  let bestNode: RoadNode | null = null;
  let bestScore = Infinity;

  for (const node of navGraph.roadNodes) {
    if (!node.isHighway || node.isTurnPoint || node.isStopLine) continue;
    if (Math.abs(node.z - southHighwayZ) > 9.5) continue;
    if (node.dirX > -0.9 || Math.abs(node.dirZ) > 0.1) continue;
    if (node.laneIndex !== 0) continue;
    if (!node.id.includes('_mid')) continue;

    const score = Math.abs(node.x - 10);
    if (score < bestScore) {
      bestScore = score;
      bestNode = node;
    }
  }

  if (bestNode) {
    return {
      x: Number(bestNode.x.toFixed(3)),
      y: cityData.elevations.road,
      z: Number(bestNode.z.toFixed(3)),
      yaw: Math.atan2(bestNode.dirX, bestNode.dirZ),
      dirX: bestNode.dirX,
      dirZ: bestNode.dirZ,
      nodeId: bestNode.id,
    };
  }

  // Fallback: nearest non-turn road node to Downtown south edge
  const fallback =
    navGraph.roadNodes.find((n) => !n.isTurnPoint && !n.isStopLine) ??
    navGraph.roadNodes[0];

  if (!fallback) {
    return {
      x: 0,
      y: cityData.elevations.road,
      z: 0,
      yaw: 0,
      dirX: 0,
      dirZ: 1,
      nodeId: 'fallback',
    };
  }

  return {
    x: fallback.x,
    y: cityData.elevations.road,
    z: fallback.z,
    yaw: Math.atan2(fallback.dirX, fallback.dirZ),
    dirX: fallback.dirX,
    dirZ: fallback.dirZ,
    nodeId: fallback.id,
  };
}

/**
 * Finds the nearest straight, unobstructed right-hand-traffic road lane pose from
 * NavigationGraph so pressing Reset Car (R) cleanly recovers the car onto level asphalt.
 */
export function findNearestStraightRoadPose(
  x: number,
  z: number,
  navGraph: NavigationGraph,
  roadElevation = 0
): VehicleSpawnPose | null {
  let bestStraight: RoadNode | null = null;
  let bestStraightDistSq = Infinity;

  let bestAny: RoadNode | null = null;
  let bestAnyDistSq = Infinity;

  for (let i = 0; i < navGraph.roadNodes.length; i++) {
    const node = navGraph.roadNodes[i];
    const dx = node.x - x;
    const dz = node.z - z;
    const distSq = dx * dx + dz * dz;

    if (distSq < bestAnyDistSq) {
      bestAnyDistSq = distSq;
      bestAny = node;
    }

    if (!node.isTurnPoint && !node.isStopLine && distSq < bestStraightDistSq) {
      bestStraightDistSq = distSq;
      bestStraight = node;
    }
  }

  const chosen = bestStraight ?? bestAny;
  if (!chosen) return null;

  return {
    x: Number(chosen.x.toFixed(3)),
    y: roadElevation,
    z: Number(chosen.z.toFixed(3)),
    yaw: Math.atan2(chosen.dirX, chosen.dirZ),
    dirX: chosen.dirX,
    dirZ: chosen.dirZ,
    nodeId: chosen.id,
  };
}

/**
 * Computes a dramatic 3/4 front showroom camera pose ~6.0 meters from the car
 * on the sunlit ocean-side flank, looking across the front grille/hood toward Downtown.
 */
export function computeShowcaseCameraPose(spawn: VehicleSpawnPose): ShowcaseCameraPose {
  // Local +Z = forward (dirX, dirZ); local -X = right side of car (-dirZ, dirX); local +X = left side (dirZ, -dirX)
  // For a westbound car (dirX = -1, dirZ = 0), local +X (left/driver side) points South (+Z, open highway),
  // so placing the camera at +4.85m forward, +3.55m left (+X), +1.62m up gives a ~6.0m 3/4 front hero angle
  // with Downtown skyline rising cleanly behind the supercar!
  const forwardDist = 4.85;
  const leftDist = 3.55;
  const camHeight = 1.62;

  const leftX = spawn.dirZ;
  const leftZ = -spawn.dirX;

  return {
    position: {
      x: Number((spawn.x + spawn.dirX * forwardDist + leftX * leftDist).toFixed(3)),
      y: Number((spawn.y + camHeight).toFixed(3)),
      z: Number((spawn.z + spawn.dirZ * forwardDist + leftZ * leftDist).toFixed(3)),
    },
    lookTarget: {
      x: Number((spawn.x + spawn.dirX * 0.25).toFixed(3)),
      y: Number((spawn.y + 0.68).toFixed(3)),
      z: Number((spawn.z + spawn.dirZ * 0.25).toFixed(3)),
    },
  };
}

/**
 * Deterministic turn-signal blinker pulse (~1.55 Hz, 54% duty cycle) with zero allocations.
 */
export function computeTurnSignalBlink(
  elapsedSec: number,
  mode: TurnSignalMode,
  out: TurnSignalBlinkState
): TurnSignalBlinkState {
  if (mode === 'off') {
    out.leftActive = false;
    out.rightActive = false;
    return out;
  }

  const period = 0.64; // ~1.56 Hz authentic automotive relay cadence
  const phase = ((elapsedSec % period) + period) % period;
  const lit = phase < period * 0.54;

  out.leftActive = lit && (mode === 'left' || mode === 'hazard');
  out.rightActive = lit && (mode === 'right' || mode === 'hazard');
  return out;
}

/**
 * Smooth showroom rig demonstration motion (steering sweep, wheel roll, subtle suspension heave/pitch/roll).
 */
export function computeDemoRigPose(
  elapsedSec: number,
  dt: number,
  out: DemoRigPose
): DemoRigPose {
  out.steerRad = Math.sin(elapsedSec * 1.45) * 0.42; // +/- 24 degrees
  out.spinDeltaRad = dt * 4.2; // steady rolling speed (~5.3 km/h showcase)
  out.heave = Math.sin(elapsedSec * 2.4) * 0.028;
  out.pitch = Math.sin(elapsedSec * 1.9 + 0.6) * 0.022;
  out.roll = Math.sin(elapsedSec * 1.45) * 0.036;
  return out;
}
