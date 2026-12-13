import assert from 'node:assert/strict';
import test from 'node:test';
import { VEHICLE_CATALOG, VEHICLE_CLASS_ORDER } from '../vehicles/VehicleCatalog';
import {
  createOBBCollisionResult,
  createVehicleImpulsePairResult,
  evaluateVehicleProfileHeight,
  resolveVehiclePairCollision,
  testOBBvsOBB,
  type OBB2D,
  type VehicleRigidBodyState,
} from './vehicleCollisionMath';

test('testOBBvsOBB detects axis-aligned overlap, 45-deg rotated overlap, and separated vehicles', () => {
  const out = createOBBCollisionResult();

  const carA: OBB2D = { x: 0, z: 0, halfWidth: 1.0, halfLength: 2.3, yaw: 0 };
  const carB: OBB2D = { x: 0, z: 4.1, halfWidth: 1.0, halfLength: 2.3, yaw: 0 };

  assert.equal(testOBBvsOBB(carA, carB, out), true);
  assert.ok(Math.abs(out.penetration - 0.5) < 1e-4, `Expected 0.5m overlap, got ${out.penetration}`);
  assert.ok(out.normalZ < -0.99, 'Normal should point from B toward A (-Z)');

  // Separated cleanly along Z
  const carFar: OBB2D = { x: 0, z: 5.0, halfWidth: 1.0, halfLength: 2.3, yaw: 0 };
  assert.equal(testOBBvsOBB(carA, carFar, out), false);

  // 45-degree rotated corner clip
  const carAngled: OBB2D = {
    x: 1.6,
    z: 2.6,
    halfWidth: 1.0,
    halfLength: 2.3,
    yaw: Math.PI / 4,
  };
  assert.equal(testOBBvsOBB(carA, carAngled, out), true);
  assert.ok(out.penetration > 0);
  const nLen = Math.hypot(out.normalX, out.normalZ);
  assert.ok(Math.abs(nLen - 1) < 1e-5, 'SAT normal must be unit length');
});

test('resolveVehiclePairCollision exchanges mass-weighted momentum (heavy Van vs light Sports Car) and spins on off-center hit', () => {
  const out = createVehicleImpulsePairResult();

  // Heavy Van (2350 kg) rear-ending stationary light Sports Car (1380 kg) off-center on the right corner
  const van: VehicleRigidBodyState = {
    x: 0.75,
    z: 0,
    vx: 0,
    vz: 14,
    yaw: 0,
    yawRate: 0,
    halfWidth: 1.08,
    halfLength: 2.65,
    mass: 2350,
  };
  const sports: VehicleRigidBodyState = {
    x: 0,
    z: 4.5,
    vx: 0,
    vz: 0,
    yaw: 0,
    yawRate: 0,
    halfWidth: 0.98,
    halfLength: 2.28,
    mass: 1380,
  };

  assert.equal(resolveVehiclePairCollision(van, sports, out), true);
  assert.ok(out.impactSpeed > 13.5, `Expected ~14 m/s impactSpeed, got ${out.impactSpeed}`);

  // Separation must push lighter Sports Car further than heavier Van
  const sepVan = Math.hypot(out.sepAx, out.sepAz);
  const sepSports = Math.hypot(out.sepBx, out.sepBz);
  assert.ok(sepSports > sepVan * 1.4, 'Lighter sports car should receive larger separation share');

  // Momentum transfer: Van slows down (-dvAz), Sports Car launches forward (+dvBz)
  assert.ok(out.dvAz < -3.0, `Van must decelerate on impact (dvAz=${out.dvAz})`);
  assert.ok(out.dvBz > 5.0, `Sports Car must launch forward (dvBz=${out.dvBz})`);
  assert.ok(
    Math.abs(out.dvBz) > Math.abs(out.dvAz) * 1.4,
    'Velocity change ratio must reflect Van/Sports mass ratio'
  );

  // Off-center bumper clip must impart real yaw spin torque
  assert.ok(
    Math.abs(out.dYawRateB) > 0.1,
    `Off-center corner impact must induce yaw spin on struck car (dYawRateB=${out.dYawRateB})`
  );
});

test('evaluateVehicleProfileHeight yields realistic stepped hood/roof/trunk silhouette for all 5 vehicle classes', () => {
  for (const id of VEHICLE_CLASS_ORDER) {
    const def = VEHICLE_CATALOG[id];
    const halfL = def.specs.halfLength;
    const p = def.heightProfile;

    const hoodY = evaluateVehicleProfileHeight(halfL - 0.15, halfL, p);
    const roofY = evaluateVehicleProfileHeight((p.cabinFrontZ + p.cabinRearZ) * 0.5, halfL, p);
    const trunkY = evaluateVehicleProfileHeight(-halfL + 0.15, halfL, p);

    assert.ok(
      Math.abs(roofY - p.roofHeight) < 1e-5,
      `${id} roof height should match profile.roofHeight`
    );
    assert.ok(
      hoodY < roofY - 0.25,
      `${id} hood (${hoodY.toFixed(2)}m) must sit lower than cabin roof (${roofY.toFixed(2)}m)`
    );
    assert.ok(
      trunkY <= roofY + 1e-5,
      `${id} rear deck (${trunkY.toFixed(2)}m) must not exceed roof height (${roofY.toFixed(2)}m)`
    );
  }
});
