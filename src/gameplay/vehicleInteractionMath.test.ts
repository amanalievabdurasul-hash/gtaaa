import assert from 'node:assert/strict';
import test from 'node:test';
import { NavigationGraph } from '../ai/NavigationGraph';
import { CollisionWorld } from '../physics/CollisionWorld';
import type { DynamicVehicleObstacle } from '../player/playerMath';
import { selectShowcaseSpawnPose } from '../vehicles/vehicleMath';
import { VEHICLE_CATALOG, VEHICLE_CLASS_ORDER } from '../vehicles/VehicleCatalog';
import { DEFAULT_CITY_SEED, generateCityLayout } from '../world/CityLayout';
import {
  VEHICLE_INTERACT_DISTANCE,
  type BailOutVelocityResult,
  type DoorApproachTarget,
  type NearestVehicleQueryResult,
  type SafeExitPoseResult,
  type SeatedLegPoseResult,
  computeBailOutVelocity,
  computeDoorApproachTarget,
  computeSeatedLegPose,
  computeSeatedPelvisY,
  cubicEaseInOut,
  findNearestInteractableVehicle,
  findSafeExitPose,
} from './vehicleInteractionMath';

function makeVehicleObs(
  x: number,
  z: number,
  yaw = 0,
  halfWidth = 1.0,
  halfLength = 2.3,
  height = 1.5
): DynamicVehicleObstacle {
  return { x, z, yaw, halfWidth, halfLength, height, groundY: 0 };
}

test('findNearestInteractableVehicle picks the closest fleet car within 3.2m and returns -1 when far', () => {
  const fleet: DynamicVehicleObstacle[] = [
    makeVehicleObs(0, 0),
    makeVehicleObs(0, 8),
    makeVehicleObs(0, 16),
    makeVehicleObs(0, 24),
    makeVehicleObs(0, 32),
  ];

  const out: NearestVehicleQueryResult = { index: -1, distanceToBody: Infinity };

  // Player standing 1.5m from car #2 (SUV at z=16)
  const nearRes = findNearestInteractableVehicle(2.5, 16.0, fleet, out);
  assert.equal(nearRes.index, 2);
  assert.ok(nearRes.distanceToBody <= VEHICLE_INTERACT_DISTANCE);

  // Player standing 12m away from all cars
  const farRes = findNearestInteractableVehicle(15.0, 16.0, fleet, out);
  assert.equal(farRes.index, -1);
});

test('computeDoorApproachTarget chooses the nearest unobstructed side door', () => {
  const layout = generateCityLayout(DEFAULT_CITY_SEED);
  const navGraph = new NavigationGraph(layout);
  const collisionWorld = new CollisionWorld(layout);
  const spawn = selectShowcaseSpawnPose(layout, navGraph);

  // Car parked on open highway facing +Z (driver left = +X, passenger right = -X)
  const car = makeVehicleObs(spawn.x, spawn.z, 0, 1.0, 2.3, 1.45);
  const out: DoorApproachTarget = { x: 0, z: 0, faceYaw: 0, sideSign: 1 };

  const targetLeft = computeDoorApproachTarget(
    spawn.x + 3.0,
    spawn.z + 0.2,
    car,
    0,
    collisionWorld,
    [car],
    out
  );
  assert.equal(targetLeft.sideSign, 1, 'Player on +X side should approach +X door');
  assert.ok(targetLeft.x > spawn.x + car.halfWidth, 'Door target must sit outside vehicle body');

  const targetRight = computeDoorApproachTarget(
    spawn.x - 3.0,
    spawn.z + 0.2,
    car,
    0,
    collisionWorld,
    [car],
    out
  );
  assert.equal(targetRight.sideSign, -1, 'Player on -X side should approach -X door');
  assert.ok(targetRight.x < spawn.x - car.halfWidth);
});

test('findSafeExitPose falls back cleanly from driver_left -> passenger_right -> roof when boxed in', () => {
  const layout = generateCityLayout(DEFAULT_CITY_SEED);
  const navGraph = new NavigationGraph(layout);
  const collisionWorld = new CollisionWorld(layout);
  const spawn = selectShowcaseSpawnPose(layout, navGraph);

  const clearX = spawn.x;
  const clearZ = spawn.z;
  const hero = makeVehicleObs(clearX, clearZ, 0, 1.0, 2.3, 1.5);
  const out: SafeExitPoseResult = { x: 0, y: 0, z: 0, yaw: 0, slot: 'driver_left' };

  // 1. Open road -> prefers driver_left
  const openExit = findSafeExitPose(hero, 0, collisionWorld, [hero], out);
  assert.equal(openExit.slot, 'driver_left');

  // 2. Block driver_left (+X) with another parked car -> falls back to passenger_right
  const blockerLeft = makeVehicleObs(clearX + 2.1, clearZ, 0, 1.0, 2.3, 1.5);
  const rightExit = findSafeExitPose(hero, 0, collisionWorld, [hero, blockerLeft], out);
  assert.equal(rightExit.slot, 'passenger_right');

  // 3. Box in all 4 sides with tight surrounding vehicles -> guaranteed safe roof fallback!
  const blockerRight = makeVehicleObs(clearX - 2.1, clearZ, 0, 1.0, 2.3, 1.5);
  const blockerFront = makeVehicleObs(clearX, clearZ + 4.4, 0, 1.2, 2.0, 1.5);
  const blockerRear = makeVehicleObs(clearX, clearZ - 4.4, 0, 1.2, 2.0, 1.5);
  const roofExit = findSafeExitPose(
    hero,
    0,
    collisionWorld,
    [hero, blockerLeft, blockerRight, blockerFront, blockerRear],
    out
  );
  assert.equal(roofExit.slot, 'roof');
  assert.ok(roofExit.y >= hero.height, 'Roof exit must place player cleanly on top of the vehicle');
});

test('cubicEaseInOut is monotonic, symmetric, and bounded to [0, 1]', () => {
  assert.equal(cubicEaseInOut(-0.5), 0);
  assert.equal(cubicEaseInOut(0), 0);
  assert.equal(cubicEaseInOut(0.5), 0.5);
  assert.equal(cubicEaseInOut(1), 1);
  assert.equal(cubicEaseInOut(1.5), 1);
  assert.ok(Math.abs(cubicEaseInOut(0.25) + cubicEaseInOut(0.75) - 1) < 1e-6);
  assert.ok(cubicEaseInOut(0.25) < 0.25 && cubicEaseInOut(0.75) > 0.75);
});

test('computeBailOutVelocity combines car forward momentum with outward door bounce', () => {
  const out: BailOutVelocityResult = { vx: 0, vz: 0 };

  // Car heading +Z (yaw = 0) at 12 m/s; driver_left pushes +X outward
  computeBailOutVelocity(0, 12, 0, 'driver_left', out);
  assert.ok(out.vz > 7.0 && out.vz < 8.5, 'Should preserve ~65% forward momentum');
  assert.ok(out.vx > 2.5, 'Driver left bail-out should kick outward along +X');

  // Passenger right pushes -X outward
  computeBailOutVelocity(0, 12, 0, 'passenger_right', out);
  assert.ok(out.vx < -2.5, 'Passenger right bail-out should kick outward along -X');
});

test('computeSeatedPelvisY guarantees seated driver head stays cleanly inside roof headroom across all 5 classes', () => {
  for (const id of VEHICLE_CLASS_ORDER) {
    const def = VEHICLE_CATALOG[id];
    const roofY = def.heightProfile.roofHeight;
    const headroomY = roofY - 0.05;
    const recline = id === 'sports' ? 0.24 : 0.14;
    const rawHipY = roofY - 0.65;

    const pelvisY = computeSeatedPelvisY(rawHipY, headroomY, recline);
    const estimatedHeadTopY = pelvisY + 0.86 * Math.cos(recline);

    assert.ok(
      estimatedHeadTopY <= headroomY - 0.055,
      `${id}: seated head top (${estimatedHeadTopY.toFixed(3)}m) must remain below headroom (${headroomY.toFixed(3)}m)`
    );
    assert.ok(pelvisY >= 0.2, `${id}: seated pelvis (${pelvisY.toFixed(3)}m) must stay above floor pan`);
  }
});

test('computeSeatedLegPose keeps thighs, knees, shins, and shoes strictly above car floor pan across all 6 classes', () => {
  const out: SeatedLegPoseResult = {
    leftThighRotX: 0,
    rightThighRotX: 0,
    leftShinRotX: 0,
    rightShinRotX: 0,
    lowestRelY: 0,
  };
  for (const id of VEHICLE_CLASS_ORDER) {
    const def = VEHICLE_CATALOG[id];
    const roofY = def.heightProfile.roofHeight;
    const headroomY = roofY - 0.05;
    const recline = id === 'supercar' ? 0.28 : id === 'sports' ? 0.24 : 0.14;
    const rawHipY = roofY - 0.65;
    const pelvisY = computeSeatedPelvisY(rawHipY, headroomY, recline);
    const floorPanY = def.specs.clearance + 0.045;

    computeSeatedLegPose(pelvisY, floorPanY, out);
    const lowestFootY = pelvisY + out.lowestRelY;
    assert.ok(
      lowestFootY >= floorPanY + 0.015,
      `${id}: lowest foot/knee Y (${lowestFootY.toFixed(3)}m) must remain above floorPanY (${floorPanY.toFixed(3)}m)`
    );
  }
});

