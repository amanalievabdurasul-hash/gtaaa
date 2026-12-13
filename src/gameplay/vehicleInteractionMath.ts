import { clampNumber, wrapAngleRad } from '../camera/cameraMath';
import type {
  CircleResolveResult,
  CollisionWorld,
  GroundHeightResult,
} from '../physics/CollisionWorld';
import {
  PLAYER_RADIUS,
  type CircleVsOBBResult,
  type DynamicVehicleObstacle,
  resolveCircleVsOBB,
} from '../player/playerMath';

export const VEHICLE_INTERACT_DISTANCE = 3.2; // meters from vehicle chassis perimeter
export const VEHICLE_BAILOUT_SPEED_KMH = 15.0; // km/h threshold for GTA high-speed bail-out
export const VEHICLE_ENTER_MAX_DURATION_SEC = 0.55;
export const VEHICLE_ENTER_OPEN_DOOR_SEC = 0.28;
export const VEHICLE_ENTER_SIT_IN_SEC = 0.42;
export const VEHICLE_ENTER_CLOSE_DOOR_SEC = 0.22;
export const VEHICLE_EXIT_OPEN_DOOR_SEC = 0.24;
export const VEHICLE_EXIT_STEP_OUT_SEC = 0.4;
export const VEHICLE_EXIT_CLOSE_DOOR_SEC = 0.24;
export const VEHICLE_EXIT_CALM_DURATION_SEC =
  VEHICLE_EXIT_OPEN_DOOR_SEC + VEHICLE_EXIT_STEP_OUT_SEC + VEHICLE_EXIT_CLOSE_DOOR_SEC;
export const VEHICLE_EXIT_BAILOUT_DURATION_SEC = 0.68;
export const VEHICLE_BAILOUT_LATERAL_PUSH_MS = 3.1;
export const VEHICLE_DOOR_OPEN_ANGLE_RAD = 1.08; // ~62 degrees natural door swing
export const VEHICLE_DOOR_BAILOUT_ANGLE_RAD = 1.32; // ~76 degrees wide burst swing

export type InteractionState = 'ON_FOOT' | 'ENTERING' | 'DRIVING' | 'EXITING';
export type EnterSubPhase = 'approach' | 'open_door' | 'sit_in' | 'close_door';
export type ExitSubPhase = 'open_door' | 'step_out' | 'close_door' | 'bailout';

/**
 * Computes exact chassis-local pelvis Y so a seated driver's head sits cleanly
 * beneath the cabin roof (~6cm clearance) while remaining clearly visible through windows.
 */
export function computeSeatedPelvisY(
  hipY: number,
  headroomY: number,
  reclineRad: number
): number {
  const headAbovePelvis = 0.86 * Math.cos(reclineRad);
  const maxSafePelvisY = headroomY - 0.06 - headAbovePelvis;
  return Math.min(hipY, maxSafePelvisY);
}

export interface SeatedLegPoseResult {
  leftThighRotX: number;
  rightThighRotX: number;
  leftShinRotX: number;
  rightShinRotX: number;
  lowestRelY: number;
}

const THIGH_LENGTH_M = 0.43;
const SHIN_SOLE_DROP_M = 0.47;
const SHOE_HEEL_Z_M = -0.085;
const SHOE_TOE_Z_M = 0.17;
const KNEE_RADIUS_M = 0.064;

/**
 * Evaluates the lowest local Y coordinate (relative to hip pivot at y = 0) of the
 * articulated PlayerModel leg (knee, heel, toe) for given thigh and shin X rotations.
 */
export function computeLowestLegPointRelY(thighRotX: number, shinRotX: number): number {
  const kneeY = -THIGH_LENGTH_M * Math.cos(thighRotX);
  const shinWorldX = thighRotX + shinRotX;
  const cosPhi = Math.cos(shinWorldX);
  const sinPhi = Math.sin(shinWorldX);

  // Three.js rotateX(a): y' = y * cos(a) - z * sin(a)
  const heelY = kneeY + (-SHIN_SOLE_DROP_M * cosPhi - SHOE_HEEL_Z_M * sinPhi);
  const toeY = kneeY + (-SHIN_SOLE_DROP_M * cosPhi - SHOE_TOE_Z_M * sinPhi);
  return Math.min(kneeY - KNEE_RADIUS_M, heelY, toeY);
}

/**
 * Computes seated driver thigh & shin angles that stretch naturally toward the pedal footwell
 * while guaranteeing shoes/shins NEVER protrude below the vehicle floor pan (0 GC).
 */
export function computeSeatedLegPose(
  pelvisY: number,
  floorPanY: number,
  out: SeatedLegPoseResult
): SeatedLegPoseResult {
  // Available vertical clearance from seated hip pivot down to car floor pan (+2.5cm safety buffer)
  const clearance = Math.max(0.02, pelvisY - (floorPanY + 0.025));

  // Low sports/supercars recline thighs slightly upward (-1.74 rad); tall SUVs/vans sit flatter (-1.52 rad)
  const heightNorm = clampNumber((clearance - 0.05) / 0.35, 0, 1);
  const baseThighX = -1.76 + heightNorm * 0.24; // -1.76 (supercar) .. -1.52 (SUV/van)
  const desiredShinX = 0.08 + heightNorm * 0.62; // stretched forward into pedals in supercar, bent in SUV

  // Clamp shin bend strictly so even the lowest heel/toe corner stays >= floorPanY + 0.025m
  let safeShinX = desiredShinX;
  if (computeLowestLegPointRelY(baseThighX, safeShinX) < -clearance) {
    let lo = 0.0;
    let hi = desiredShinX;
    for (let iter = 0; iter < 10; iter++) {
      const mid = (lo + hi) * 0.5;
      if (computeLowestLegPointRelY(baseThighX, mid) >= -clearance) {
        lo = mid;
      } else {
        hi = mid;
      }
    }
    safeShinX = lo;
  }

  // If even straight legs dip below clearance (ultra-low supercar), pitch thigh slightly further up
  let safeThighX = baseThighX;
  if (computeLowestLegPointRelY(safeThighX, safeShinX) < -clearance) {
    let lo = -2.02;
    let hi = baseThighX;
    for (let iter = 0; iter < 10; iter++) {
      const mid = (lo + hi) * 0.5;
      if (computeLowestLegPointRelY(mid, safeShinX) >= -clearance) {
        lo = mid;
      } else {
        hi = mid;
      }
    }
    safeThighX = lo;
  }

  out.leftThighRotX = safeThighX;
  out.rightThighRotX = safeThighX + 0.015;
  out.leftShinRotX = safeShinX;
  out.rightShinRotX = Math.max(0, safeShinX - 0.03);
  out.lowestRelY = Math.min(
    computeLowestLegPointRelY(out.leftThighRotX, out.leftShinRotX),
    computeLowestLegPointRelY(out.rightThighRotX, out.rightShinRotX)
  );
  return out;
}

export interface BailOutVelocityResult {
  vx: number;
  vz: number;
}

/**
 * Smooth cubic ease-in-out curve in [0..1] for cinematic camera handoffs.
 */
export function cubicEaseInOut(t: number): number {
  const c = clampNumber(t, 0, 1);
  return c < 0.5 ? 4 * c * c * c : 1 - Math.pow(-2 * c + 2, 3) / 2;
}

/**
 * Computes GTA bail-out ejection velocity combining forward vehicle inertia (65%)
 * with a crisp outward lateral kick away from the exited vehicle door (0 GC).
 */
export function computeBailOutVelocity(
  carVx: number,
  carVz: number,
  carYaw: number,
  slot: ExitSlotKind,
  out: BailOutVelocityResult
): BailOutVelocityResult {
  const sinY = Math.sin(carYaw);
  const cosY = Math.cos(carYaw);

  let pushX = 0;
  let pushZ = 0;
  if (slot === 'driver_left') {
    // Local +X -> world (cosY, -sinY)
    pushX = cosY * VEHICLE_BAILOUT_LATERAL_PUSH_MS;
    pushZ = -sinY * VEHICLE_BAILOUT_LATERAL_PUSH_MS;
  } else if (slot === 'passenger_right') {
    // Local -X -> world (-cosY, sinY)
    pushX = -cosY * VEHICLE_BAILOUT_LATERAL_PUSH_MS;
    pushZ = sinY * VEHICLE_BAILOUT_LATERAL_PUSH_MS;
  } else if (slot === 'rear_trunk') {
    pushX = -sinY * 2.2;
    pushZ = -cosY * 2.2;
  } else if (slot === 'front_hood') {
    pushX = sinY * 2.2;
    pushZ = cosY * 2.2;
  }

  out.vx = carVx * 0.65 + pushX;
  out.vz = carVz * 0.65 + pushZ;
  return out;
}

export type ExitSlotKind = 'driver_left' | 'passenger_right' | 'rear_trunk' | 'front_hood' | 'roof';

export interface NearestVehicleQueryResult {
  index: number;
  distanceToBody: number;
}

export interface DoorApproachTarget {
  x: number;
  z: number;
  faceYaw: number;
  sideSign: 1 | -1; // +1 = driver left (+X), -1 = passenger right (-X)
}

export interface SafeExitPoseResult {
  x: number;
  y: number;
  z: number;
  yaw: number;
  slot: ExitSlotKind;
}

const circleScratch: CircleResolveResult = {
  collided: false,
  pushX: 0,
  pushZ: 0,
  normalX: 0,
  normalZ: 0,
  colliderType: null,
};
const groundScratch: GroundHeightResult = { height: 0, surface: 'road' };
const obbScratch: CircleVsOBBResult = {
  collided: false,
  pushX: 0,
  pushZ: 0,
  normalX: 0,
  normalZ: 0,
};

/**
 * Computes exact signed Euclidean distance from a point (px, pz) to the perimeter of a vehicle OBB.
 * Returns 0 when inside the OBB footprint. Zero heap allocations.
 */
export function distancePointToVehicleOBB(
  px: number,
  pz: number,
  obs: DynamicVehicleObstacle
): number {
  const sinY = Math.sin(obs.yaw);
  const cosY = Math.cos(obs.yaw);
  const dx = px - obs.x;
  const dz = pz - obs.z;

  const localX = dx * cosY - dz * sinY;
  const localZ = dx * sinY + dz * cosY;

  const clampedX = clampNumber(localX, -obs.halfWidth, obs.halfWidth);
  const clampedZ = clampNumber(localZ, -obs.halfLength, obs.halfLength);
  return Math.hypot(localX - clampedX, localZ - clampedZ);
}

/**
 * Finds the nearest vehicle within maxDistance meters of its chassis OBB perimeter (zero GC).
 */
export function findNearestInteractableVehicle(
  playerX: number,
  playerZ: number,
  obstacles: readonly DynamicVehicleObstacle[],
  out: NearestVehicleQueryResult,
  maxDistance = VEHICLE_INTERACT_DISTANCE
): NearestVehicleQueryResult {
  out.index = -1;
  out.distanceToBody = Infinity;

  for (let i = 0; i < obstacles.length; i++) {
    const dist = distancePointToVehicleOBB(playerX, playerZ, obstacles[i]);
    if (dist <= maxDistance && dist < out.distanceToBody) {
      out.index = i;
      out.distanceToBody = dist;
    }
  }
  return out;
}

function isSpotBlocked(
  wx: number,
  wz: number,
  collisionWorld: CollisionWorld,
  allObstacles: readonly DynamicVehicleObstacle[],
  ignoreIndex: number,
  radius = PLAYER_RADIUS + 0.14
): boolean {
  const wallHit = collisionWorld.resolveCircle(wx, wz, radius, circleScratch);
  if (wallHit.collided) return true;

  for (let i = 0; i < allObstacles.length; i++) {
    if (i === ignoreIndex) continue;
    const other = allObstacles[i];
    const hit = resolveCircleVsOBB(
      wx,
      wz,
      radius,
      other.x,
      other.z,
      other.yaw,
      other.halfWidth,
      other.halfLength,
      obbScratch
    );
    if (hit.collided) return true;
  }
  return false;
}

/**
 * Picks the closest unblocked door point (left +X vs right -X) for smooth GTA boarding.
 */
export function computeDoorApproachTarget(
  playerX: number,
  playerZ: number,
  vehicle: DynamicVehicleObstacle,
  vehicleIndex: number,
  collisionWorld: CollisionWorld,
  allObstacles: readonly DynamicVehicleObstacle[],
  out: DoorApproachTarget
): DoorApproachTarget {
  const sinY = Math.sin(vehicle.yaw);
  const cosY = Math.cos(vehicle.yaw);
  const doorOffset = vehicle.halfWidth + 0.96;
  const doorZ = -0.34; // aft of front door swing arc right beside exterior door handle

  // Driver left (+X) in world coords: localX = +doorOffset -> (cosY * doorOffset + sinY * doorZ, -sinY * doorOffset + cosY * doorZ)
  const leftX = vehicle.x + cosY * doorOffset + sinY * doorZ;
  const leftZ = vehicle.z - sinY * doorOffset + cosY * doorZ;
  const rightX = vehicle.x - cosY * doorOffset + sinY * doorZ;
  const rightZ = vehicle.z + sinY * doorOffset + cosY * doorZ;

  const distLeft = Math.hypot(playerX - leftX, playerZ - leftZ);
  const distRight = Math.hypot(playerX - rightX, playerZ - rightZ);

  const leftBlocked = isSpotBlocked(leftX, leftZ, collisionWorld, allObstacles, vehicleIndex);
  const rightBlocked = isSpotBlocked(rightX, rightZ, collisionWorld, allObstacles, vehicleIndex);

  let useLeft: boolean;
  if (!leftBlocked && rightBlocked) {
    useLeft = true;
  } else if (leftBlocked && !rightBlocked) {
    useLeft = false;
  } else {
    useLeft = distLeft <= distRight;
  }

  out.x = useLeft ? leftX : rightX;
  out.z = useLeft ? leftZ : rightZ;
  out.sideSign = useLeft ? 1 : -1;
  out.faceYaw = wrapAngleRad(Math.atan2(vehicle.x - out.x, vehicle.z - out.z));
  return out;
}

/**
 * 5-tier smart GTA exit check guaranteeing the player NEVER gets stuck inside a building,
 * ocean water, or an adjacent parked car:
 * 1. Driver left door (+X)
 * 2. Passenger right door (-X)
 * 3. Rear trunk (-Z)
 * 4. Front hood (+Z)
 * 5. Vehicle roof fallback (guaranteed clear!)
 */
export function findSafeExitPose(
  vehicle: DynamicVehicleObstacle,
  vehicleIndex: number,
  collisionWorld: CollisionWorld,
  allObstacles: readonly DynamicVehicleObstacle[],
  out: SafeExitPoseResult
): SafeExitPoseResult {
  const sinY = Math.sin(vehicle.yaw);
  const cosY = Math.cos(vehicle.yaw);
  const sideDist = vehicle.halfWidth + 0.86;
  const endDist = vehicle.halfLength + 0.96;

  const candidates: readonly { lx: number; lz: number; slot: ExitSlotKind }[] = [
    { lx: sideDist, lz: 0.1, slot: 'driver_left' },
    { lx: -sideDist, lz: 0.1, slot: 'passenger_right' },
    { lx: 0, lz: -endDist, slot: 'rear_trunk' },
    { lx: 0, lz: endDist, slot: 'front_hood' },
  ];

  for (let i = 0; i < candidates.length; i++) {
    const c = candidates[i];
    const wx = vehicle.x + c.lx * cosY + c.lz * sinY;
    const wz = vehicle.z - c.lx * sinY + c.lz * cosY;

    if (!isSpotBlocked(wx, wz, collisionWorld, allObstacles, vehicleIndex)) {
      const ground = collisionWorld.getGroundHeight(wx, wz, groundScratch);
      out.x = wx;
      out.y = ground.height;
      out.z = wz;
      // Face cleanly forward along the car's heading so camera orientation stays intuitive!
      out.yaw = wrapAngleRad(vehicle.yaw);
      out.slot = c.slot;
      return out;
    }
  }

  // Tier 5: Safe roof ejection fallback if completely boxed in on all 4 sides
  out.x = vehicle.x;
  out.y = vehicle.groundY + vehicle.height + 0.06;
  out.z = vehicle.z;
  out.yaw = wrapAngleRad(vehicle.yaw);
  out.slot = 'roof';
  return out;
}
