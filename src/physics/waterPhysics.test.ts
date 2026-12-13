import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computeVehicleBuoyancyProfile,
  computeWaterDragForce,
} from './WaterPhysics';

test('computeVehicleBuoyancyProfile transitions from buoyant air-pocket float to sinking when flooded', () => {
  const unflooded = computeVehicleBuoyancyProfile(1.0, false, 0);
  const halfFlooded = computeVehicleBuoyancyProfile(1.0, true, 0.5);
  const fullyFlooded = computeVehicleBuoyancyProfile(1.0, true, 1.0);

  // Unflooded hull retains strong buoyancy (~0.84*mg) so car floats/bobs briefly before flooding
  assert.ok(
    unflooded.buoyancyScale > 0.78 && unflooded.buoyancyScale < 0.92,
    `Expected unflooded buoyancyScale ~0.84, got ${unflooded.buoyancyScale}`
  );

  // Fully flooded hull drops well below 1.0 (~0.24*mg) so car honestly sinks onto seabed
  assert.ok(
    fullyFlooded.buoyancyScale > 0.18 && fullyFlooded.buoyancyScale < 0.32,
    `Expected flooded buoyancyScale ~0.24, got ${fullyFlooded.buoyancyScale}`
  );

  assert.ok(
    unflooded.buoyancyScale > halfFlooded.buoyancyScale &&
      halfFlooded.buoyancyScale > fullyFlooded.buoyancyScale,
    'Buoyancy must decrease monotonically as floodProgress increases'
  );

  // Zero immersion produces zero buoyancy
  const dry = computeVehicleBuoyancyProfile(0, false, 0);
  assert.equal(dry.buoyancyScale, 0);
});

test('computeWaterDragForce strictly opposes motion, scales with submersion, and vanishes when dry', () => {
  const out = { x: 0, y: 0, z: 0 };

  // Dry car -> zero fluid drag
  computeWaterDragForce(10, -4, 15, 1450, 0, out);
  assert.equal(out.x, 0);
  assert.equal(out.y, 0);
  assert.equal(out.z, 0);

  // Submerged moving car -> drag opposes every velocity component
  computeWaterDragForce(6, -3, 12, 1450, 0.8, out);
  assert.ok(out.x < 0, `Expected negative X drag, got ${out.x}`);
  assert.ok(out.y > 0, `Expected positive Y drag opposing sink velocity, got ${out.y}`);
  assert.ok(out.z < 0, `Expected negative Z drag, got ${out.z}`);

  // Higher submersion increases resistance
  const shallow = { x: 0, y: 0, z: 0 };
  const deep = { x: 0, y: 0, z: 0 };
  computeWaterDragForce(0, 0, 10, 1500, 0.25, shallow);
  computeWaterDragForce(0, 0, 10, 1500, 0.95, deep);
  assert.ok(
    Math.abs(deep.z) > Math.abs(shallow.z) * 2.5,
    `Expected deep drag (${deep.z}) >> shallow drag (${shallow.z})`
  );
});
