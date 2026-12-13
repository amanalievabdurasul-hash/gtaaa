import type {
  CollisionWorld,
  GroundHeightResult,
  RaycastHit,
} from '../physics/CollisionWorld';

export type VehicleCameraModeId = 'chase_near' | 'chase_far' | 'hood' | 'cinematic';

export interface VehicleCameraModeDef {
  readonly id: VehicleCameraModeId;
  readonly label: string;
  readonly shortLabel: string;
}

export const VEHICLE_CAMERA_MODES: readonly VehicleCameraModeDef[] = [
  { id: 'chase_near', label: 'Ближняя', shortLabel: 'Ближняя' },
  { id: 'chase_far', label: 'Дальняя', shortLabel: 'Дальняя' },
  { id: 'hood', label: 'С капота', shortLabel: 'Капот' },
  { id: 'cinematic', label: 'Кино', shortLabel: 'Кино' },
];

export interface ChaseModeSpec {
  readonly distance: number;
  readonly height: number;
  readonly lookAhead: number;
  readonly lookHeight: number;
  readonly defaultPitchRad: number;
  readonly baseFov: number;
  readonly maxFov: number;
  readonly pullbackMax: number;
}

export const CHASE_CAMERA_SPECS: Record<'chase_near' | 'chase_far', ChaseModeSpec> = {
  chase_near: {
    distance: 5.95,
    height: 1.98,
    lookAhead: 2.4,
    lookHeight: 1.12,
    defaultPitchRad: 0.135, // ~7.7 deg crisp GTA follow angle with full rear diffuser visible
    baseFov: 58,
    maxFov: 74,
    pullbackMax: 0.78,
  },
  chase_far: {
    distance: 8.1,
    height: 2.55,
    lookAhead: 3.0,
    lookHeight: 1.24,
    defaultPitchRad: 0.175, // ~10.0 deg wide urban overview
    baseFov: 58,
    maxFov: 74,
    pullbackMax: 0.9,
  },
};

export const HOOD_CAMERA_SPEC = {
  // Mounted in chassisGroup local space forward of cowl crest:
  // frames the solid glossy sculpted hood ridge & upper front fenders with zero inner arch seam!
  localPosX: 0,
  localPosY: 1.13,
  localPosZ: 0.98,
  localLookX: 0,
  localLookY: 0.86,
  localLookZ: 16.0,
  // Look-back pose from roof edge looking back over engine deck & rear spoiler
  backPosX: 0,
  backPosY: 1.34,
  backPosZ: -0.35,
  backLookX: 0,
  backLookY: 1.02,
  backLookZ: -14.0,
  baseFov: 64,
  maxFov: 80,
} as const;

export interface CinematicShotSpec {
  readonly id: string;
  /** Local offset relative to vehicle heading (+X = left, +Y = up, +Z = forward) */
  readonly localOffsetX: number;
  readonly localOffsetY: number;
  readonly localOffsetZ: number;
  readonly lookOffsetX: number;
  readonly lookOffsetY: number;
  readonly lookOffsetZ: number;
  readonly fov: number;
  /** Subtle orbit sweep rate (rad/s) during the shot */
  readonly sweepRateRad: number;
}

export const CINEMATIC_SHOTS: readonly CinematicShotSpec[] = [
  {
    id: 'front_wheel_low',
    // Low hero shot skimming beside the front left wheel looking back across the glossy flank
    localOffsetX: 2.35,
    localOffsetY: 0.72,
    localOffsetZ: 3.65,
    lookOffsetX: -0.15,
    lookOffsetY: 0.85,
    lookOffsetZ: -0.4,
    fov: 50,
    sweepRateRad: 0.055,
  },
  {
    id: 'drift_side_chase',
    // Low side-rear 3/4 drift angle highlighting rear wheels, smoke & skyline
    localOffsetX: -4.25,
    localOffsetY: 1.38,
    localOffsetZ: -3.9,
    lookOffsetX: 0.2,
    lookOffsetY: 0.92,
    lookOffsetZ: 1.4,
    fov: 52,
    sweepRateRad: -0.04,
  },
  {
    id: 'high_wing_flyby',
    // Elevated flank flyby gliding along the right side of the supercar
    localOffsetX: -4.6,
    localOffsetY: 3.45,
    localOffsetZ: -5.4,
    lookOffsetX: 0,
    lookOffsetY: 1.05,
    lookOffsetZ: 2.2,
    fov: 54,
    sweepRateRad: 0.035,
  },
  {
    id: 'low_rear_exhaust',
    // Dramatic low rear-left chase skimming the asphalt next to quad exhausts
    localOffsetX: 2.85,
    localOffsetY: 0.92,
    localOffsetZ: -4.85,
    lookOffsetX: 0,
    lookOffsetY: 1.0,
    lookOffsetZ: 3.2,
    fov: 56,
    sweepRateRad: -0.045,
  },
];

export const FREE_LOOK_MIN_PITCH_RAD = (-5 * Math.PI) / 180;
export const FREE_LOOK_MAX_PITCH_RAD = (55 * Math.PI) / 180;
export const AUTO_RECENTER_DELAY_SEC = 1.8;
export const AUTO_RECENTER_MIN_SPEED_KMH = 3.0;
export const ANTI_CLIP_LATERAL_SPREAD = 0.35;
export const ANTI_CLIP_SAFETY_MARGIN = 0.45;
export const ANTI_CLIP_MIN_DISTANCE = 1.35;
export const GROUND_MIN_CLEARANCE = 0.5;

export function getCameraModeDef(id: VehicleCameraModeId): VehicleCameraModeDef {
  for (let i = 0; i < VEHICLE_CAMERA_MODES.length; i++) {
    if (VEHICLE_CAMERA_MODES[i].id === id) {
      return VEHICLE_CAMERA_MODES[i];
    }
  }
  return VEHICLE_CAMERA_MODES[0];
}

export function getNextCameraModeId(current: VehicleCameraModeId): VehicleCameraModeId {
  const idx = VEHICLE_CAMERA_MODES.findIndex((m) => m.id === current);
  const nextIdx = idx < 0 ? 0 : (idx + 1) % VEHICLE_CAMERA_MODES.length;
  return VEHICLE_CAMERA_MODES[nextIdx].id;
}

export function clampNumber(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

export function wrapAngleRad(angle: number): number {
  let a = angle;
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

/**
 * Shortest-arc framerate-independent exponential angular damping (identical feel at 60/120/144 Hz).
 */
export function dampAngleRad(
  current: number,
  target: number,
  lambda: number,
  dt: number
): number {
  if (dt <= 0) return current;
  const delta = wrapAngleRad(target - current);
  const factor = 1 - Math.exp(-lambda * dt);
  return wrapAngleRad(current + delta * factor);
}

/**
 * Computes desired GTA chase heading blending vehicle nose yaw with velocity vector direction.
 * - Moving forward: blends velocity angle (stronger in drift so camera shows sleek 3/4 side drift angle!).
 * - Reversing (gear R / negative forward speed): stays smoothly behind the car tail (never flips 180°!).
 */
export function computeVelocityAlignedHeading(
  carYaw: number,
  vx: number,
  vz: number,
  forwardSpeedMs: number,
  isReversing: boolean,
  isDrifting: boolean
): number {
  if (isReversing || forwardSpeedMs < -0.4) {
    return wrapAngleRad(carYaw);
  }

  const speedMs = Math.hypot(vx, vz);
  if (speedMs < 1.4 || forwardSpeedMs < 0.8) {
    return wrapAngleRad(carYaw);
  }

  // Velocity heading in Three.js canonical +Z forward space: atan2(vx, vz)
  const velYaw = Math.atan2(vx, vz);
  const slipDelta = wrapAngleRad(velYaw - carYaw);

  // Guard against extreme spinout flips (> 105 deg)
  if (Math.abs(slipDelta) > 1.85) {
    return wrapAngleRad(carYaw);
  }

  const speedFactor = clampNumber((speedMs - 1.4) / 9.5, 0, 1);
  // In active drift, lean ~64% toward velocity vector so camera lags behind the nose & shows the slide!
  const maxVelBlend = isDrifting ? 0.64 : 0.42;
  const blend = speedFactor * maxVelBlend;
  return wrapAngleRad(carYaw + slipDelta * blend);
}

/**
 * Dynamic speed-sensitive FOV (58°->74° for chase modes, 64°->80° for hood) with subtle brake tightening.
 */
export function computeDynamicFov(
  mode: VehicleCameraModeId,
  speedKmh: number,
  maxSpeedKmh: number,
  isBraking: boolean,
  cinematicBaseFov = 52
): number {
  const safeMax = Math.max(120, maxSpeedKmh);
  const speedT = clampNumber(speedKmh / safeMax, 0, 1.12);
  // Smooth ease-out curve so highway speeds (120-220 km/h) feel exhilarating
  const curved = Math.min(1, speedT * (0.72 + 0.28 * speedT));

  if (mode === 'hood') {
    const brakeTrim = isBraking && speedKmh > 18 ? -2.2 : 0;
    return clampNumber(
      HOOD_CAMERA_SPEC.baseFov +
        curved * (HOOD_CAMERA_SPEC.maxFov - HOOD_CAMERA_SPEC.baseFov) +
        brakeTrim,
      60,
      82
    );
  }

  if (mode === 'cinematic') {
    return clampNumber(cinematicBaseFov + curved * 6.0, 44, 66);
  }

  const spec = CHASE_CAMERA_SPECS[mode];
  const brakeTrim = isBraking && speedKmh > 18 ? -2.6 : 0;
  return clampNumber(
    spec.baseFov + curved * (spec.maxFov - spec.baseFov) + brakeTrim,
    54,
    76
  );
}

/**
 * Computes target longitudinal distance pull-back (+0.6..0.9m on hard launch, -0.45m tuck-in on hard brake).
 */
export function computeAccelPullback(
  longitudinalAccelMs2: number,
  isBraking: boolean,
  maxPullback: number
): number {
  if (isBraking && longitudinalAccelMs2 < -1.5) {
    const brakeT = clampNumber(-longitudinalAccelMs2 / 14, 0, 1);
    return -brakeT * 0.46;
  }
  if (longitudinalAccelMs2 > 0.8) {
    const accelT = clampNumber((longitudinalAccelMs2 - 0.8) / 9.0, 0, 1);
    return accelT * maxPullback;
  }
  return 0;
}

/**
 * Asymmetric exponential distance damping:
 * - Pulling IN (wall closer): ultra-fast pullInLambda (~32) -> prevents seeing inside buildings for even 1 frame.
 * - Pulling OUT (cleared corner): smooth pullOutLambda (~4.2) -> glides back comfortably without snapping.
 */
export function dampAsymmetricDistance(
  current: number,
  target: number,
  dt: number,
  pullInLambda = 34,
  pullOutLambda = 4.2
): number {
  if (dt <= 0) return target;
  const lambda = target < current ? pullInLambda : pullOutLambda;
  const alpha = 1 - Math.exp(-lambda * dt);
  return current + (target - current) * alpha;
}

/**
 * 3-ray fan anti-clipping probe (center + left/right ±0.35m) using CollisionWorld.raycast.
 * Ignores open ocean 'water' colliders while blocking buildings, map boundaries, and solid parapets.
 * Strictly zero heap allocations when hitScratch is provided.
 */
export function computeCameraAntiClipDistance(
  pivotX: number,
  pivotZ: number,
  dirX: number,
  dirZ: number,
  desiredHorizDist: number,
  collisionWorld: CollisionWorld,
  hitScratch: RaycastHit,
  lateralSpread = ANTI_CLIP_LATERAL_SPREAD,
  safetyMargin = ANTI_CLIP_SAFETY_MARGIN,
  minDistance = ANTI_CLIP_MIN_DISTANCE
): number {
  if (desiredHorizDist <= minDistance) {
    return desiredHorizDist;
  }

  const len = Math.hypot(dirX, dirZ);
  if (len < 1e-6) {
    return desiredHorizDist;
  }

  const ndx = dirX / len;
  const ndz = dirZ / len;
  // Perpendicular horizontal right vector
  const rightX = -ndz;
  const rightZ = ndx;

  const probeDist = desiredHorizDist + safetyMargin;
  let safeDist = desiredHorizDist;

  // Test 3 parallel fan rays: center (0), right (+lateralSpread), left (-lateralSpread)
  for (let i = 0; i < 3; i++) {
    const offset = i === 0 ? 0 : i === 1 ? lateralSpread : -lateralSpread;
    const ox = pivotX + rightX * offset;
    const oz = pivotZ + rightZ * offset;
    const hit = collisionWorld.raycast(ox, oz, ndx, ndz, probeDist, hitScratch);
    if (
      hit.hit &&
      (hit.colliderType === 'building' ||
        hit.colliderType === 'boundary' ||
        hit.colliderType === 'barrier')
    ) {
      const candidateDist = hit.distance - safetyMargin;
      if (candidateDist < safeDist) {
        safeDist = candidateDist;
      }
    }
  }

  const clampedMin = Math.min(minDistance, desiredHorizDist);
  return clampNumber(safeDist, clampedMin, desiredHorizDist);
}

/**
 * Guarantees camera world Y stays strictly at least minClearance (0.5m) above ground elevation.
 */
export function clampCameraAboveGround(
  camX: number,
  camY: number,
  camZ: number,
  collisionWorld: CollisionWorld,
  groundScratch: GroundHeightResult,
  minClearance = GROUND_MIN_CLEARANCE
): number {
  const ground = collisionWorld.getGroundHeight(camX, camZ, groundScratch);
  const minY = ground.height + minClearance;
  return camY < minY ? minY : camY;
}
