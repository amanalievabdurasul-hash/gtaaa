import { clampNumber, wrapAngleRad } from '../camera/cameraMath';
import type { VehicleHeightProfile } from '../physics/vehicleCollisionMath';

export const PLAYER_HEIGHT = 1.78;
export const PLAYER_RADIUS = 0.34;
export const PLAYER_WALK_SPEED = 4.6;
export const PLAYER_SPRINT_SPEED = 7.8;
export const PLAYER_ACCEL_GROUND = 26.0;
export const PLAYER_DECEL_GROUND = 22.0;
export const PLAYER_ACCEL_AIR = 7.5;
export const PLAYER_GRAVITY = 21.5;
export const PLAYER_JUMP_VELOCITY = 7.4;
export const PLAYER_TURN_RATE_RAD = 12.0;
export const PLAYER_MAX_STEP_UP = 0.45;

// Wading & Swimming Physics Constants
export const PLAYER_SWIM_SPEED = 2.6; // Breaststroke cruise speed (m/s)
export const PLAYER_SWIM_SPRINT_SPEED = 4.5; // Freestyle crawl sprint speed (m/s)
export const PLAYER_SWIM_ACCEL = 6.8;
export const PLAYER_SWIM_DECEL = 4.4;
export const PLAYER_WADE_MIN_DEPTH = 0.05;
export const PLAYER_SWIM_ENTER_DEPTH = 1.05;
export const PLAYER_SWIM_EXIT_DEPTH = 0.85;
export const PLAYER_SWIM_CHEST_OFFSET = 1.32; // Keeps water at upper chest/shoulders with head cleanly above waves

export type PlayerSwimMode = 'swim_idle' | 'swim_move' | 'swim_sprint';

/**
 * Computes wading horizontal movement speed multiplier:
 * 1.0 on dry land / ankle splash (<= 0.05m), smoothly resisting down to 0.68 at waist/chest depth (0.95m).
 */
export function computeWadingSpeedFactor(depth: number): number {
  if (depth <= PLAYER_WADE_MIN_DEPTH) return 1.0;
  const t = clampNumber((depth - PLAYER_WADE_MIN_DEPTH) / (0.95 - PLAYER_WADE_MIN_DEPTH), 0, 1);
  return 1.0 - 0.32 * t * (2 - t);
}

/**
 * Advances vertical buoyant spring-damper for a swimming player so pier dives plunge ~1.2..1.6m
 * underwater and then float smoothly back up onto the live wave height.
 */
export function computeSwimBuoyancyStep(
  currentY: number,
  currentVy: number,
  surfaceY: number,
  seabedY: number,
  dt: number,
  out: { y: number; vy: number }
): { y: number; vy: number } {
  const targetY = surfaceY - PLAYER_SWIM_CHEST_OFFSET;
  const error = targetY - currentY;
  // Asymmetric buoyancy: crisp upward float from a deep dive, gentle wave-following near surface
  const stiffness = error > 0 ? 11.5 : 14.0;
  const damping = 4.8;
  const accelY = error * stiffness - currentVy * damping;

  let nextVy = currentVy + accelY * dt;
  nextVy = clampNumber(nextVy, -6.5, 4.2);
  let nextY = currentY + nextVy * dt;

  const minFloorY = seabedY + 0.06;
  if (nextY < minFloorY) {
    nextY = minFloorY;
    if (nextVy < 0) nextVy = 0;
  }

  out.y = nextY;
  out.vy = nextVy;
  return out;
}

/**
 * Dynamic rotated OBB footprint representing a runtime vehicle for player collision & interaction.
 */
export interface DynamicVehicleObstacle {
  x: number;
  z: number;
  yaw: number;
  halfWidth: number;
  halfLength: number;
  height: number;
  groundY: number;
  profile?: VehicleHeightProfile;
}

export interface CircleVsOBBResult {
  collided: boolean;
  pushX: number;
  pushZ: number;
  normalX: number;
  normalZ: number;
}

export interface PlayerMoveVector {
  x: number;
  z: number;
  magnitude: number;
}

/**
 * Resolves a 2D circle (cx, cz, radius) against a rotated Oriented Bounding Box
 * centered at (ox, oz) with Y-up heading `yaw` (local +Z = (sinY, cosY), local +X = (cosY, -sinY)).
 * Strictly ZERO heap allocations.
 */
export function resolveCircleVsOBB(
  cx: number,
  cz: number,
  radius: number,
  ox: number,
  oz: number,
  yaw: number,
  halfWidth: number,
  halfLength: number,
  out: CircleVsOBBResult
): CircleVsOBBResult {
  out.collided = false;
  out.pushX = 0;
  out.pushZ = 0;
  out.normalX = 0;
  out.normalZ = 0;

  if (radius <= 0 || halfWidth <= 0 || halfLength <= 0) {
    return out;
  }

  const sinY = Math.sin(yaw);
  const cosY = Math.cos(yaw);

  // Transform circle center into OBB local frame:
  // localX = dot(d, U) where U = (cosY, -sinY)
  // localZ = dot(d, V) where V = (sinY, cosY)
  const dx = cx - ox;
  const dz = cz - oz;
  const localX = dx * cosY - dz * sinY;
  const localZ = dx * sinY + dz * cosY;

  const clampedX = clampNumber(localX, -halfWidth, halfWidth);
  const clampedZ = clampNumber(localZ, -halfLength, halfLength);

  const diffX = localX - clampedX;
  const diffZ = localZ - clampedZ;
  const distSq = diffX * diffX + diffZ * diffZ;

  if (distSq >= radius * radius) {
    return out;
  }

  let localNx = 0;
  let localNz = 0;
  let penetration = 0;

  if (distSq > 1e-10) {
    const dist = Math.sqrt(distSq);
    localNx = diffX / dist;
    localNz = diffZ / dist;
    penetration = radius - dist;
  } else {
    // Circle center is inside OBB: push out along nearest local face
    const dLeft = halfWidth - localX; // distance to +X face
    const dRight = localX + halfWidth; // distance to -X face
    const dFront = halfLength - localZ; // distance to +Z face
    const dRear = localZ + halfLength; // distance to -Z face

    let minDist = dLeft;
    localNx = 1;
    localNz = 0;

    if (dRight < minDist) {
      minDist = dRight;
      localNx = -1;
      localNz = 0;
    }
    if (dFront < minDist) {
      minDist = dFront;
      localNx = 0;
      localNz = 1;
    }
    if (dRear < minDist) {
      minDist = dRear;
      localNx = 0;
      localNz = -1;
    }
    penetration = minDist + radius;
  }

  // Transform local outward normal back to world XZ:
  // world = localNx * U + localNz * V = (localNx * cosY + localNz * sinY, -localNx * sinY + localNz * cosY)
  const worldNx = localNx * cosY + localNz * sinY;
  const worldNz = -localNx * sinY + localNz * cosY;

  out.collided = true;
  out.normalX = worldNx;
  out.normalZ = worldNz;
  out.pushX = worldNx * penetration;
  out.pushZ = worldNz * penetration;
  return out;
}

/**
 * Converts normalized camera-relative input (moveX: -1..1 right, moveY: -1..1 forward)
 * into a world-space XZ movement direction using the active camera look heading `cameraYaw`
 * where forward along `cameraYaw` is (sin(yaw), cos(yaw)) and right is (-cos(yaw), sin(yaw)).
 */
export function computeCameraRelativeMove(
  moveX: number,
  moveY: number,
  cameraYaw: number,
  out: PlayerMoveVector
): PlayerMoveVector {
  const rawMag = Math.hypot(moveX, moveY);
  if (rawMag < 1e-4) {
    out.x = 0;
    out.z = 0;
    out.magnitude = 0;
    return out;
  }

  const mag = rawMag > 1 ? 1 : rawMag;
  const nx = moveX / rawMag;
  const ny = moveY / rawMag;

  // Forward vector of camera looking toward yaw: (sin(yaw), cos(yaw))
  // Screen-right vector in Three.js Y-up right-handed space: forward × up = (-cos(yaw), sin(yaw))
  const sinY = Math.sin(cameraYaw);
  const cosY = Math.cos(cameraYaw);

  const wx = sinY * ny - cosY * nx;
  const wz = cosY * ny + sinY * nx;

  out.x = wx * mag;
  out.z = wz * mag;
  out.magnitude = mag;
  return out;
}

/**
 * Computes a clean player spawn pose standing beside the hero fleet lineup
 * (driver-left side of the first car, facing the lineup so all 5 cars & enter prompt are visible).
 */
export function computePlayerSpawnBesideCar(
  carX: number,
  carY: number,
  carZ: number,
  carYaw: number,
  sideDistance = 2.65
): { x: number; y: number; z: number; yaw: number } {
  const sinY = Math.sin(carYaw);
  const cosY = Math.cos(carYaw);
  // Local +X (left/driver side) is (cosY, -sinY); step slightly aft (-0.4m along car forward)
  const px = carX + cosY * sideDistance - sinY * 0.4;
  const pz = carZ - sinY * sideDistance - cosY * 0.4;
  // Face slightly angled toward the hero car & fleet lineup ahead
  const yaw = wrapAngleRad(Math.atan2(carX + sinY * 2.5 - px, carZ + cosY * 2.5 - pz));
  return { x: px, y: carY, z: pz, yaw };
}
