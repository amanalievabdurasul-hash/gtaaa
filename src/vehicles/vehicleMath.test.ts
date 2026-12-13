import assert from 'node:assert/strict';
import test from 'node:test';
import { NavigationGraph } from '../ai/NavigationGraph';
import { CollisionWorld } from '../physics/CollisionWorld';
import { DEFAULT_CITY_SEED, generateCityLayout } from '../world/CityLayout';
import {
  CAR_PAINT_PRESETS,
  SPORTS_CAR_SPECS,
  computeDemoRigPose,
  computeShowcaseCameraPose,
  computeTurnSignalBlink,
  selectShowcaseSpawnPose,
} from './vehicleMath';

test('SPORTS_CAR_SPECS defines realistic supercar dimensions and canonical +Z forward axis', () => {
  assert.ok(SPORTS_CAR_SPECS.length >= 4.4 && SPORTS_CAR_SPECS.length <= 4.7);
  assert.ok(SPORTS_CAR_SPECS.width >= 1.95 && SPORTS_CAR_SPECS.width <= 2.1);
  assert.ok(SPORTS_CAR_SPECS.height >= 1.15 && SPORTS_CAR_SPECS.height <= 1.3);
  assert.equal(SPORTS_CAR_SPECS.halfLength, SPORTS_CAR_SPECS.length / 2);
  assert.equal(SPORTS_CAR_SPECS.halfWidth, SPORTS_CAR_SPECS.width / 2);
  assert.equal(SPORTS_CAR_SPECS.wheelRadius, 0.35);
  assert.equal(SPORTS_CAR_SPECS.forwardAxis, '+Z');
  assert.ok(SPORTS_CAR_SPECS.rearTireWidth > SPORTS_CAR_SPECS.frontTireWidth);
  assert.equal(CAR_PAINT_PRESETS.length, 5);
});

test('selectShowcaseSpawnPose places car cleanly on road asphalt (y = 0) with zero collider penetration', () => {
  const city = generateCityLayout(DEFAULT_CITY_SEED);
  const nav = new NavigationGraph(city);
  const collision = new CollisionWorld(city);

  const spawn = selectShowcaseSpawnPose(city, nav);
  assert.equal(spawn.y, 0);
  assert.ok(spawn.z > 380 && spawn.z < 410, `Expected South Coastal Highway z~397, got ${spawn.z}`);
  assert.ok(Math.abs(spawn.x) < 70, `Expected Downtown waterfront axis x near 0, got ${spawn.x}`);

  const ground = collision.getGroundHeight(spawn.x, spawn.z);
  assert.equal(ground.surface, 'road');
  assert.equal(ground.height, 0);

  // Verify the car OBB does not overlap any building or barrier
  const obb = collision.resolveOBB(
    spawn.x,
    spawn.z,
    SPORTS_CAR_SPECS.halfWidth,
    SPORTS_CAR_SPECS.halfLength,
    spawn.yaw
  );
  assert.equal(obb.collided, false);

  // Verify 3/4 front camera stands ~6 meters from the car
  const cam = computeShowcaseCameraPose(spawn);
  const dist = Math.hypot(
    cam.position.x - spawn.x,
    cam.position.y - spawn.y,
    cam.position.z - spawn.z
  );
  assert.ok(dist >= 5.5 && dist <= 6.8, `Expected camera distance ~6m, got ${dist.toFixed(2)}m`);
});

test('computeTurnSignalBlink and computeDemoRigPose stay strictly bounded and deterministic', () => {
  const blink = { leftActive: false, rightActive: false };

  computeTurnSignalBlink(0.1, 'off', blink);
  assert.deepEqual(blink, { leftActive: false, rightActive: false });

  computeTurnSignalBlink(0.1, 'left', blink);
  assert.deepEqual(blink, { leftActive: true, rightActive: false });

  computeTurnSignalBlink(0.5, 'left', blink);
  assert.deepEqual(blink, { leftActive: false, rightActive: false });

  computeTurnSignalBlink(0.1, 'hazard', blink);
  assert.deepEqual(blink, { leftActive: true, rightActive: true });

  const demo = { steerRad: 0, spinDeltaRad: 0, heave: 0, pitch: 0, roll: 0 };
  computeDemoRigPose(1.0, 1 / 60, demo);
  assert.ok(Math.abs(demo.steerRad) <= SPORTS_CAR_SPECS.maxSteerRad);
  assert.ok(demo.spinDeltaRad > 0);
  assert.ok(Math.abs(demo.heave) <= 0.04);
});
