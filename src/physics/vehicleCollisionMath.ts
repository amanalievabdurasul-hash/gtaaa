import { clampNumber } from '../camera/cameraMath';

/**
 * 2D Oriented Bounding Box representing a vehicle's chassis footprint in world XZ space.
 * Three.js Y-up convention: local +X = (cos(yaw), -sin(yaw)), local +Z = (sin(yaw), cos(yaw)).
 */
export interface OBB2D {
  x: number;
  z: number;
  halfWidth: number;
  halfLength: number;
  yaw: number;
}

export interface OBBCollisionResult {
  collided: boolean;
  /** Minimum separation depth (meters) */
  penetration: number;
  /** Unit normal pointing from B toward A (push A along +normal, push B along -normal) */
  normalX: number;
  normalZ: number;
  /** Approximate world-space contact point on the collision interface */
  contactX: number;
  contactZ: number;
}

export interface VehicleRigidBodyState {
  x: number;
  z: number;
  vx: number;
  vz: number;
  yaw: number;
  yawRate: number;
  halfWidth: number;
  halfLength: number;
  mass: number;
}

export interface VehicleImpulsePairResult {
  collided: boolean;
  penetration: number;
  normalX: number;
  normalZ: number;
  impactSpeed: number;
  /** Positional separation to add to A and B */
  sepAx: number;
  sepAz: number;
  sepBx: number;
  sepBz: number;
  /** Linear velocity delta to apply to A and B */
  dvAx: number;
  dvAz: number;
  dvBx: number;
  dvBz: number;
  /** Angular yaw-rate delta (rad/s) to apply to A and B */
  dYawRateA: number;
  dYawRateB: number;
}

/**
 * Model-fitted vertical silhouette profile for a vehicle in local Z coordinates.
 * Allows pedestrians to climb onto hoods/trunks accurately and gives each vehicle
 * class its real stepped physical shape instead of a uniform rectangular block.
 */
export interface VehicleHeightProfile {
  /** Front hood surface height above ground (meters) */
  hoodHeight: number;
  /** Cabin roof surface height above ground (meters) */
  roofHeight: number;
  /** Rear deck / trunk surface height above ground (meters) */
  trunkHeight: number;
  /** Local Z boundary where cabin windshield begins (front end of roof, > 0) */
  cabinFrontZ: number;
  /** Local Z boundary where rear glass ends (rear end of roof, < 0) */
  cabinRearZ: number;
}

export function createOBBCollisionResult(): OBBCollisionResult {
  return {
    collided: false,
    penetration: 0,
    normalX: 0,
    normalZ: 0,
    contactX: 0,
    contactZ: 0,
  };
}

export function createVehicleImpulsePairResult(): VehicleImpulsePairResult {
  return {
    collided: false,
    penetration: 0,
    normalX: 0,
    normalZ: 0,
    impactSpeed: 0,
    sepAx: 0,
    sepAz: 0,
    sepBx: 0,
    sepBz: 0,
    dvAx: 0,
    dvAz: 0,
    dvBx: 0,
    dvBz: 0,
    dYawRateA: 0,
    dYawRateB: 0,
  };
}

/**
 * Exact 2D Separating Axis Theorem (SAT) collision test between two rotated OBBs.
 * Normal always points from B toward A (so moving A by +normal * penetration resolves overlap).
 * Strictly ZERO heap allocations.
 */
export function testOBBvsOBB(
  a: OBB2D,
  b: OBB2D,
  out: OBBCollisionResult
): boolean {
  out.collided = false;
  out.penetration = 0;
  out.normalX = 0;
  out.normalZ = 0;
  out.contactX = 0;
  out.contactZ = 0;

  if (a.halfWidth <= 0 || a.halfLength <= 0 || b.halfWidth <= 0 || b.halfLength <= 0) {
    return false;
  }

  // Fast bounding-circle broadphase reject
  const dx = a.x - b.x;
  const dz = a.z - b.z;
  const maxR = Math.hypot(a.halfWidth, a.halfLength) + Math.hypot(b.halfWidth, b.halfLength);
  if (dx * dx + dz * dz >= maxR * maxR) {
    return false;
  }

  const cosA = Math.cos(a.yaw);
  const sinA = Math.sin(a.yaw);
  const aUx = cosA;
  const aUz = -sinA;
  const aVx = sinA;
  const aVz = cosA;

  const cosB = Math.cos(b.yaw);
  const sinB = Math.sin(b.yaw);
  const bUx = cosB;
  const bUz = -sinB;
  const bVx = sinB;
  const bVz = cosB;

  let minOverlap = Infinity;
  let bestNx = 1;
  let bestNz = 0;

  // Test all 4 unique separating axes: aU, aV, bU, bV
  // Helper inline via loop over 4 axes without allocations
  for (let axis = 0; axis < 4; axis++) {
    let ax = 0;
    let az = 0;
    if (axis === 0) {
      ax = aUx;
      az = aUz;
    } else if (axis === 1) {
      ax = aVx;
      az = aVz;
    } else if (axis === 2) {
      ax = bUx;
      az = bUz;
    } else {
      ax = bVx;
      az = bVz;
    }

    const rA =
      a.halfWidth * Math.abs(aUx * ax + aUz * az) +
      a.halfLength * Math.abs(aVx * ax + aVz * az);
    const rB =
      b.halfWidth * Math.abs(bUx * ax + bUz * az) +
      b.halfLength * Math.abs(bVx * ax + bVz * az);

    const centerProj = dx * ax + dz * az;
    const overlap = rA + rB - Math.abs(centerProj);
    if (overlap <= 0) {
      return false;
    }

    if (overlap < minOverlap) {
      minOverlap = overlap;
      const sign = centerProj >= 0 ? 1 : -1;
      bestNx = ax * sign;
      bestNz = az * sign;
    }
  }

  // Approximate contact point as midpoint between deepest support points of A (-n) and B (+n)
  const aDotU = -(bestNx * aUx + bestNz * aUz);
  const aDotV = -(bestNx * aVx + bestNz * aVz);
  const aSupX =
    a.x +
    aUx * (aDotU >= 0 ? a.halfWidth : -a.halfWidth) +
    aVx * (aDotV >= 0 ? a.halfLength : -a.halfLength);
  const aSupZ =
    a.z +
    aUz * (aDotU >= 0 ? a.halfWidth : -a.halfWidth) +
    aVz * (aDotV >= 0 ? a.halfLength : -a.halfLength);

  const bDotU = bestNx * bUx + bestNz * bUz;
  const bDotV = bestNx * bVx + bestNz * bVz;
  const bSupX =
    b.x +
    bUx * (bDotU >= 0 ? b.halfWidth : -b.halfWidth) +
    bVx * (bDotV >= 0 ? b.halfLength : -b.halfLength);
  const bSupZ =
    b.z +
    bUz * (bDotU >= 0 ? b.halfWidth : -b.halfWidth) +
    bVz * (bDotV >= 0 ? b.halfLength : -b.halfLength);

  out.collided = true;
  out.penetration = minOverlap;
  out.normalX = bestNx;
  out.normalZ = bestNz;
  out.contactX = (aSupX + bSupX) * 0.5;
  out.contactZ = (aSupZ + bSupZ) * 0.5;
  return true;
}

const obbAView: OBB2D = { x: 0, z: 0, halfWidth: 0, halfLength: 0, yaw: 0 };
const obbBView: OBB2D = { x: 0, z: 0, halfWidth: 0, halfLength: 0, yaw: 0 };
const satScratch: OBBCollisionResult = createOBBCollisionResult();

/**
 * Computes full 2D rigid-body separation + mass-weighted linear/angular impulse exchange
 * between two colliding vehicles. Handles heavy vs light vehicle mass ratios (e.g. Van/SUV
 * vs Sports Car) and off-center bumper impacts that spin vehicles realistically.
 * Strictly ZERO heap allocations.
 */
export function resolveVehiclePairCollision(
  a: VehicleRigidBodyState,
  b: VehicleRigidBodyState,
  out: VehicleImpulsePairResult,
  restitution = 0.24,
  friction = 0.32
): boolean {
  out.collided = false;
  out.penetration = 0;
  out.normalX = 0;
  out.normalZ = 0;
  out.impactSpeed = 0;
  out.sepAx = 0;
  out.sepAz = 0;
  out.sepBx = 0;
  out.sepBz = 0;
  out.dvAx = 0;
  out.dvAz = 0;
  out.dvBx = 0;
  out.dvBz = 0;
  out.dYawRateA = 0;
  out.dYawRateB = 0;

  obbAView.x = a.x;
  obbAView.z = a.z;
  obbAView.halfWidth = a.halfWidth;
  obbAView.halfLength = a.halfLength;
  obbAView.yaw = a.yaw;

  obbBView.x = b.x;
  obbBView.z = b.z;
  obbBView.halfWidth = b.halfWidth;
  obbBView.halfLength = b.halfLength;
  obbBView.yaw = b.yaw;

  if (!testOBBvsOBB(obbAView, obbBView, satScratch)) {
    return false;
  }

  const nx = satScratch.normalX;
  const nz = satScratch.normalZ;
  const pen = satScratch.penetration;

  const invMassA = a.mass > 0 ? 1 / a.mass : 0;
  const invMassB = b.mass > 0 ? 1 / b.mass : 0;
  const invMassSum = invMassA + invMassB;
  if (invMassSum <= 0) return false;

  // Box moments of inertia around Y: I = m * (W^2 + L^2) / 12
  const wA = a.halfWidth * 2;
  const lA = a.halfLength * 2;
  const wB = b.halfWidth * 2;
  const lB = b.halfLength * 2;
  const invInertiaA = a.mass > 0 ? 12 / (a.mass * (wA * wA + lA * lA)) : 0;
  const invInertiaB = b.mass > 0 ? 12 / (b.mass * (wB * wB + lB * lB)) : 0;

  // 1. Mass-weighted positional separation (+small slop padding so boxes separate cleanly)
  const sepMag = pen + 0.004;
  const shareA = invMassA / invMassSum;
  const shareB = invMassB / invMassSum;
  out.sepAx = nx * sepMag * shareA;
  out.sepAz = nz * sepMag * shareA;
  out.sepBx = -nx * sepMag * shareB;
  out.sepBz = -nz * sepMag * shareB;

  // Lever arms from centers to contact point
  const rAx = satScratch.contactX - a.x;
  const rAz = satScratch.contactZ - a.z;
  const rBx = satScratch.contactX - b.x;
  const rBz = satScratch.contactZ - b.z;

  // Velocity at contact point: v_p = v + omega × r
  // In Three.js Y-up right-handed coords: (0, omega, 0) × (rx, 0, rz) = (omega * rz, 0, -omega * rx)
  const vAx = a.vx + a.yawRate * rAz;
  const vAz = a.vz - a.yawRate * rAx;
  const vBx = b.vx + b.yawRate * rBz;
  const vBz = b.vz - b.yawRate * rBx;

  const relVx = vAx - vBx;
  const relVz = vAz - vBz;
  const velAlongNormal = relVx * nx + relVz * nz;

  out.collided = true;
  out.penetration = pen;
  out.normalX = nx;
  out.normalZ = nz;
  out.impactSpeed = velAlongNormal < 0 ? -velAlongNormal : 0;

  // Only exchange momentum impulse if vehicles are closing toward each other
  if (velAlongNormal < 0) {
    // 2D cross product (r × n)_y = rz * nx - rx * nz
    const rACrossN = rAz * nx - rAx * nz;
    const rBCrossN = rBz * nx - rBx * nz;

    const denomN =
      invMassSum +
      rACrossN * rACrossN * invInertiaA +
      rBCrossN * rBCrossN * invInertiaB;

    const jN = (-(1 + restitution) * velAlongNormal) / Math.max(1e-6, denomN);

    const impNx = jN * nx;
    const impNz = jN * nz;

    // Tangential friction impulse for realistic side-scrape drag
    const tx = -nz;
    const tz = nx;
    const velAlongTangent = relVx * tx + relVz * tz;
    const rACrossT = rAz * tx - rAx * tz;
    const rBCrossT = rBz * tx - rBx * tz;
    const denomT =
      invMassSum +
      rACrossT * rACrossT * invInertiaA +
      rBCrossT * rBCrossT * invInertiaB;

    let jT = -velAlongTangent / Math.max(1e-6, denomT);
    const maxFriction = jN * friction;
    jT = clampNumber(jT, -maxFriction, maxFriction);

    const impX = impNx + jT * tx;
    const impZ = impNz + jT * tz;

    out.dvAx = impX * invMassA;
    out.dvAz = impZ * invMassA;
    out.dvBx = -impX * invMassB;
    out.dvBz = -impZ * invMassB;

    // Bounded realistic yaw spin from off-center corner impacts
    const torqueA = rAz * impX - rAx * impZ;
    const torqueB = -(rBz * impX - rBx * impZ);
    out.dYawRateA = clampNumber(torqueA * invInertiaA * 0.72, -3.2, 3.2);
    out.dYawRateB = clampNumber(torqueB * invInertiaB * 0.72, -3.2, 3.2);
  }

  return true;
}

/**
 * Evaluates the exact stepped surface height (hood / roof / trunk) of a vehicle at a
 * given local Z coordinate (meters from center, +Z = front).
 */
export function evaluateVehicleProfileHeight(
  localZ: number,
  halfLength: number,
  profile: VehicleHeightProfile
): number {
  const clampedZ = clampNumber(localZ, -halfLength, halfLength);
  if (clampedZ > profile.cabinFrontZ) {
    // Smooth sloped windshield/hood transition near cabinFrontZ
    const blend = clampNumber((clampedZ - profile.cabinFrontZ) / 0.42, 0, 1);
    return profile.roofHeight + (profile.hoodHeight - profile.roofHeight) * blend;
  }
  if (clampedZ < profile.cabinRearZ) {
    const blend = clampNumber((profile.cabinRearZ - clampedZ) / 0.36, 0, 1);
    return profile.roofHeight + (profile.trunkHeight - profile.roofHeight) * blend;
  }
  return profile.roofHeight;
}
