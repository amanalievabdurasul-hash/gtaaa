import assert from 'node:assert/strict';
import test from 'node:test';
import {
  classifyWheelSlotByPosition,
  matchWheelSlot,
} from './VehicleAssetLoader';
import {
  DEFAULT_FLEET_MANIFEST_IDS,
  VEHICLE_MANIFEST,
} from './VehicleManifest';

test('matchWheelSlot recognizes Three.js Ferrari, Kenney Car Kit, and generic wheel node names', () => {
  // Three.js ferrari.glb naming
  assert.equal(matchWheelSlot('wheel_fl'), 0);
  assert.equal(matchWheelSlot('wheel_fr'), 1);
  assert.equal(matchWheelSlot('wheel_rl'), 2);
  assert.equal(matchWheelSlot('wheel_rr'), 3);

  // Kenney Car Kit naming
  assert.equal(matchWheelSlot('wheel-front-left'), 0);
  assert.equal(matchWheelSlot('wheel-front-right'), 1);
  assert.equal(matchWheelSlot('wheel-back-left'), 2);
  assert.equal(matchWheelSlot('wheel-back-right'), 3);

  // Generic Sketchbook / Blender naming
  assert.equal(matchWheelSlot('Wheel_FL'), 0);
  assert.equal(matchWheelSlot('Wheel_FR'), 1);
  assert.equal(matchWheelSlot('tire_rl'), 2);
  assert.equal(matchWheelSlot('RearRightWheel'), 3);
  assert.equal(matchWheelSlot('FL'), 0);
  assert.equal(matchWheelSlot('RR'), 3);

  // Non-wheel parts must NOT match
  assert.equal(matchWheelSlot('steering_wheel'), null);
  assert.equal(matchWheelSlot('wheel_arch_fl'), null);
  assert.equal(matchWheelSlot('body'), null);
  assert.equal(matchWheelSlot('glass'), null);
});

test('classifyWheelSlotByPosition maps +Z forward and +X driver-left accurately', () => {
  assert.equal(classifyWheelSlotByPosition(0.82, 1.35), 0); // FL
  assert.equal(classifyWheelSlotByPosition(-0.82, 1.35), 1); // FR
  assert.equal(classifyWheelSlotByPosition(0.82, -1.35), 2); // RL
  assert.equal(classifyWheelSlotByPosition(-0.82, -1.35), 3); // RR
});

test('VEHICLE_MANIFEST defines valid metric & RaycastVehicle parameters for all 6 procedural fleet vehicles with zero external GLB downloads', () => {
  assert.deepEqual([...DEFAULT_FLEET_MANIFEST_IDS], [
    'supercar_458',
    'sports_gt',
    'city_sedan',
    'urban_suv',
    'cargo_van',
    'metro_taxi',
  ]);

  for (const id of DEFAULT_FLEET_MANIFEST_IDS) {
    const entry = VEHICLE_MANIFEST[id];
    assert.ok(entry, `Missing manifest entry ${id}`);
    assert.equal(
      entry.modelUrls.length,
      0,
      `${id} must build 100% in-house from scratch with zero external GLB URLs`
    );
    assert.ok(entry.drivetrain.mass >= 1200 && entry.drivetrain.mass <= 2700);
    assert.ok(
      entry.suspension.suspensionStiffness >= 28 && entry.suspension.suspensionStiffness <= 48
    );
    assert.ok(
      entry.suspension.rollInfluence >= 0.06 && entry.suspension.rollInfluence <= 0.16,
      `rollInfluence for ${id} should keep vehicle anti-flip stable`
    );
    assert.ok(
      entry.suspension.driftRearFrictionSlip < entry.suspension.frictionSlip,
      `driftRearFrictionSlip must be lower than normal frictionSlip for ${id}`
    );
    assert.ok(entry.chassisComOffsetY > 0.15, `CoM offset for ${id} must shift hull upward`);
  }
});
