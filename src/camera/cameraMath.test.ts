import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { NavigationGraph } from '../ai/NavigationGraph';
import type { InputManager } from '../engine/InputManager';
import { CollisionWorld, type GroundHeightResult, type RaycastHit } from '../physics/CollisionWorld';
import type { CarRig } from '../vehicles/SportsCarBuilder';
import { VehiclePhysics } from '../vehicles/VehiclePhysics';
import { SPORTS_CAR_SPECS, selectShowcaseSpawnPose } from '../vehicles/vehicleMath';
import { DEFAULT_CITY_SEED, generateCityLayout } from '../world/CityLayout';
import { VehicleCamera } from './VehicleCamera';
import {
  AUTO_RECENTER_DELAY_SEC,
  ANTI_CLIP_SAFETY_MARGIN,
  CHASE_CAMERA_SPECS,
  GROUND_MIN_CLEARANCE,
  HOOD_CAMERA_SPEC,
  VEHICLE_CAMERA_MODES,
  clampCameraAboveGround,
  computeAccelPullback,
  computeCameraAntiClipDistance,
  computeDynamicFov,
  computeVelocityAlignedHeading,
  dampAngleRad,
  dampAsymmetricDistance,
  getCameraModeDef,
  getNextCameraModeId,
  wrapAngleRad,
} from './cameraMath';

function createRaycastHit(): RaycastHit {
  return {
    hit: false,
    distance: 0,
    hitX: 0,
    hitZ: 0,
    normalX: 0,
    normalZ: 0,
    colliderType: null,
    colliderId: null,
  };
}

function createGroundResult(): GroundHeightResult {
  return { height: 0, surface: 'road' };
}

function createRealWorldFixture() {
  const layout = generateCityLayout(DEFAULT_CITY_SEED);
  const navGraph = new NavigationGraph(layout);
  const collisionWorld = new CollisionWorld(layout);
  const spawn = selectShowcaseSpawnPose(layout, navGraph);

  const root = new THREE.Group();
  root.position.set(spawn.x, spawn.y, spawn.z);
  root.rotation.y = spawn.yaw;
  const chassisGroup = new THREE.Group();
  root.add(chassisGroup);
  root.updateMatrixWorld(true);

  const mockCarRig = {
    root,
    chassisGroup,
    specs: SPORTS_CAR_SPECS,
    setSteerAngle() {},
    spinWheels() {},
    spinAxles() {},
    setSuspensionPose(heave: number, pitch: number, roll: number) {
      chassisGroup.position.y = heave;
      chassisGroup.rotation.x = pitch;
      chassisGroup.rotation.z = roll;
    },
    setBraking() {},
    setReversing() {},
  } as unknown as CarRig;

  const physics = new VehiclePhysics(mockCarRig, collisionWorld);
  const camera = new THREE.PerspectiveCamera(58, 16 / 9, 0.15, 2200);
  const vehicleCamera = new VehicleCamera(camera, mockCarRig, physics, collisionWorld);

  return { layout, collisionWorld, spawn, root, chassisGroup, mockCarRig, physics, camera, vehicleCamera };
}

function createMockInput(overrides?: Partial<InputManager>): InputManager {
  return {
    lookDeltaX: 0,
    lookDeltaY: 0,
    lookBack: false,
    ...overrides,
  } as unknown as InputManager;
}

test('VEHICLE_CAMERA_MODES cycles cleanly through all 4 GTA modes and wraps around', () => {
  assert.equal(VEHICLE_CAMERA_MODES.length, 4);
  assert.equal(getNextCameraModeId('chase_near'), 'chase_far');
  assert.equal(getNextCameraModeId('chase_far'), 'hood');
  assert.equal(getNextCameraModeId('hood'), 'cinematic');
  assert.equal(getNextCameraModeId('cinematic'), 'chase_near');
  assert.equal(getCameraModeDef('chase_near').label, 'Ближняя');
  assert.equal(getCameraModeDef('hood').label, 'С капота');
});

test('dampAngleRad takes shortest arc across ±PI and is framerate-independent (60Hz vs 144Hz)', () => {
  // Shortest arc from +170° to -170° should move through +180° (positive delta +20°), not backwards
  const start = (170 * Math.PI) / 180;
  const target = (-170 * Math.PI) / 180;
  const stepped = dampAngleRad(start, target, 5.0, 1 / 60);
  const distToTarget = Math.abs(wrapAngleRad(target - stepped));
  const initialDist = Math.abs(wrapAngleRad(target - start));
  assert.ok(distToTarget < initialDist, 'must move closer across ±PI seam');
  assert.ok(Math.abs(stepped) > (170 * Math.PI) / 180, 'must cross ±180° seam, not sweep across 0°');

  // Compare 1.0s integration at 60 Hz vs 144 Hz
  let a60 = 0;
  for (let i = 0; i < 60; i++) {
    a60 = dampAngleRad(a60, 1.2, 4.5, 1 / 60);
  }
  let a144 = 0;
  for (let i = 0; i < 144; i++) {
    a144 = dampAngleRad(a144, 1.2, 4.5, 1 / 144);
  }
  assert.ok(Math.abs(a60 - a144) < 1e-6, `60Hz (${a60}) and 144Hz (${a144}) must match identically`);
});

test('computeVelocityAlignedHeading shows drift side-lag in forward slide and never flips 180° in Reverse', () => {
  // Car nose points along +Z (yaw = 0), sliding sideways at 20 m/s forward + 9 m/s right (+X)
  const driftHeading = computeVelocityAlignedHeading(0, 9.0, 20.0, 20.0, false, true);
  const normalHeading = computeVelocityAlignedHeading(0, 9.0, 20.0, 20.0, false, false);
  const velYaw = Math.atan2(9.0, 20.0);
  assert.ok(driftHeading > 0.18 && driftHeading < velYaw, 'drift heading must blend toward velocity vector');
  assert.ok(driftHeading > normalHeading, 'active drift should lag further behind nose than grip driving');

  // Reversing: velocity is strictly negative Z (backwards), heading MUST remain carYaw (0), never PI!
  const reverseHeading = computeVelocityAlignedHeading(0, 0, -10.0, -10.0, true, false);
  assert.equal(reverseHeading, 0);
  const rollingBackHeading = computeVelocityAlignedHeading(0.4, -2.0, -5.0, -5.0, false, false);
  assert.ok(Math.abs(wrapAngleRad(rollingBackHeading - 0.4)) < 1e-6);
});

test('computeDynamicFov expands smoothly with speed and tightens slightly under braking', () => {
  const nearIdle = computeDynamicFov('chase_near', 0, 220, false);
  const nearFast = computeDynamicFov('chase_near', 220, 220, false);
  const nearBrake = computeDynamicFov('chase_near', 140, 220, true);
  const nearCoast = computeDynamicFov('chase_near', 140, 220, false);

  assert.equal(nearIdle, CHASE_CAMERA_SPECS.chase_near.baseFov);
  assert.equal(nearFast, CHASE_CAMERA_SPECS.chase_near.maxFov);
  assert.ok(nearBrake < nearCoast, 'braking at speed should gently tighten FOV');

  const hoodIdle = computeDynamicFov('hood', 0, 220, false);
  const hoodFast = computeDynamicFov('hood', 220, 220, false);
  assert.equal(hoodIdle, HOOD_CAMERA_SPEC.baseFov);
  assert.equal(hoodFast, HOOD_CAMERA_SPEC.maxFov);
});

test('computeAccelPullback pulls camera back under acceleration and tucks in under heavy braking', () => {
  const launch = computeAccelPullback(10.0, false, 0.8);
  const idle = computeAccelPullback(0, false, 0.8);
  const brake = computeAccelPullback(-12.0, true, 0.8);
  assert.ok(launch > 0.65 && launch <= 0.8);
  assert.equal(idle, 0);
  assert.ok(brake < -0.35);
});

test('dampAsymmetricDistance pulls in far faster than it eases back out', () => {
  const pulledIn = dampAsymmetricDistance(6.0, 2.0, 1 / 60, 42, 4.2);
  const pulledOut = dampAsymmetricDistance(2.0, 6.0, 1 / 60, 42, 4.2);
  const inStep = 6.0 - pulledIn;
  const outStep = pulledOut - 2.0;
  assert.ok(inStep > outStep * 4, `pull-in step (${inStep}) should vastly exceed pull-out step (${outStep})`);
});

test('computeCameraAntiClipDistance prevents building penetration with 0.45m margin and catches corners with ±0.35m fan', () => {
  const layout = generateCityLayout(DEFAULT_CITY_SEED);
  const collisionWorld = new CollisionWorld(layout);
  const hitScratch = createRaycastHit();

  // Pick a real solid building from the generated city
  const building = layout.buildings.find(
    (b) => b.aabb.maxX - b.aabb.minX >= 10 && b.aabb.maxZ - b.aabb.minZ >= 10
  );
  assert.ok(building, 'city must contain buildings');

  // Position pivot 3.0m outside the +X face of the building and cast ray directly toward -X (into wall)
  const wallX = building.aabb.maxX;
  const pivotX = wallX + 3.0;
  const pivotZ = (building.aabb.minZ + building.aabb.maxZ) * 0.5;
  const safeDist = computeCameraAntiClipDistance(
    pivotX,
    pivotZ,
    -1,
    0,
    7.5,
    collisionWorld,
    hitScratch
  );
  assert.ok(
    safeDist <= 3.0 - ANTI_CLIP_SAFETY_MARGIN + 0.02,
    `camera distance (${safeDist}) must stop at least ${ANTI_CLIP_SAFETY_MARGIN}m in front of wall (3.0m)`
  );

  // Corner fan test: center ray skims 0.2m outside the +Z face of the building,
  // while the -0.35m lateral fan ray intersects the building corner!
  const cornerZ = building.aabb.maxZ + 0.2;
  const cornerSafeDist = computeCameraAntiClipDistance(
    pivotX,
    cornerZ,
    -1,
    0,
    7.5,
    collisionWorld,
    hitScratch
  );
  assert.ok(
    cornerSafeDist <= 3.0 - ANTI_CLIP_SAFETY_MARGIN + 0.02,
    `lateral ±0.35m fan ray must catch building corner (got ${cornerSafeDist})`
  );
});

test('clampCameraAboveGround enforces >= 0.5m clearance above road and sidewalks', () => {
  const layout = generateCityLayout(DEFAULT_CITY_SEED);
  const collisionWorld = new CollisionWorld(layout);
  const groundScratch = createGroundResult();

  const building = layout.buildings[0];
  const sidewalkX = building.aabb.maxX + 0.5;
  const sidewalkZ = (building.aabb.minZ + building.aabb.maxZ) * 0.5;
  const ground = collisionWorld.getGroundHeight(sidewalkX, sidewalkZ, groundScratch);

  const clamped = clampCameraAboveGround(
    sidewalkX,
    ground.height - 2.0,
    sidewalkZ,
    collisionWorld,
    groundScratch
  );
  assert.ok(
    clamped >= ground.height + GROUND_MIN_CLEARANCE - 1e-6,
    `camera Y (${clamped}) must stay >= ground (${ground.height}) + ${GROUND_MIN_CLEARANCE}m`
  );
});

test('VehicleCamera supports all 4 modes, smart free-look auto-recenter, lookBack, hood rig lock, and impact shake', () => {
  const { chassisGroup, physics, camera, vehicleCamera } = createRealWorldFixture();

  // Default mode is chase_near
  assert.equal(vehicleCamera.getMode(), 'chase_near');
  const distNear = Math.hypot(
    camera.position.x - physics.getPositionX(),
    camera.position.z - physics.getPositionZ()
  );

  // Cycle to chase_far -> further away from car
  vehicleCamera.cycleMode();
  assert.equal(vehicleCamera.getMode(), 'chase_far');
  const distFar = Math.hypot(
    camera.position.x - physics.getPositionX(),
    camera.position.z - physics.getPositionZ()
  );
  assert.ok(distFar > distNear * 1.15, `chase_far (${distFar}) must be noticeably farther than chase_near (${distNear})`);

  // Stationary free-look: drag camera right, wait 3.0s at 0 km/h -> MUST stay parked (not recenter!)
  vehicleCamera.setMode('chase_near');
  const baseCamPos = camera.position.clone();
  vehicleCamera.update(1 / 60, createMockInput({ lookDeltaX: 160, lookDeltaY: 0 }));
  for (let i = 0; i < 20; i++) {
    vehicleCamera.update(1 / 60, createMockInput());
  }
  const orbitedCamPos = camera.position.clone();
  assert.ok(orbitedCamPos.distanceTo(baseCamPos) > 1.0, 'mouse/touch drag must orbit camera around vehicle');

  // Wait 3.0s stationary (speed = 0) -> camera must stay orbited
  for (let i = 0; i < 180; i++) {
    vehicleCamera.update(1 / 60, createMockInput());
  }
  assert.ok(
    camera.position.distanceTo(orbitedCamPos) < 0.35,
    'free-look should remain parked while vehicle is stationary'
  );

  // Now accelerate forward past 3 km/h and wait > AUTO_RECENTER_DELAY_SEC -> camera auto-recenters!
  for (let i = 0; i < Math.ceil((AUTO_RECENTER_DELAY_SEC + 1.4) * 60); i++) {
    physics.update(1 / 60, { throttle: 0.7, brake: 0, steer: 0, handbrake: false });
    vehicleCamera.update(1 / 60, createMockInput());
  }
  // Verify camera is now behind the vehicle along -forward
  const fwdX = Math.sin(physics.getYaw());
  const fwdZ = Math.cos(physics.getYaw());
  const toCamX = camera.position.x - physics.getPositionX();
  const toCamZ = camera.position.z - physics.getPositionZ();
  const dotForward = (toCamX * fwdX + toCamZ * fwdZ) / Math.hypot(toCamX, toCamZ);
  assert.ok(dotForward < -0.92, `camera should auto-recenter behind car while driving (dot=${dotForward})`);

  // Look Back (B / Middle Mouse) flips camera in front of car looking backward
  vehicleCamera.update(1 / 60, createMockInput({ lookBack: true }));
  const toCamBackX = camera.position.x - physics.getPositionX();
  const toCamBackZ = camera.position.z - physics.getPositionZ();
  const dotLookBack = (toCamBackX * fwdX + toCamBackZ * fwdZ) / Math.hypot(toCamBackX, toCamBackZ);
  assert.ok(dotLookBack > 0.9, `lookBack must place camera in front of car looking back (dot=${dotLookBack})`);

  // Hood mode attaches to chassisGroup and inherits suspension heave
  vehicleCamera.setMode('hood');
  const hoodY0 = camera.position.y;
  chassisGroup.position.y += 0.12;
  vehicleCamera.update(1 / 60, createMockInput());
  assert.ok(
    Math.abs(camera.position.y - (hoodY0 + 0.12)) < 0.02,
    'hood camera must inherit chassisGroup suspension heave'
  );

  // Cinematic mode frames vehicle cleanly without NaN and above ground
  vehicleCamera.setMode('cinematic');
  vehicleCamera.update(1 / 60, createMockInput());
  assert.ok(Number.isFinite(camera.position.x) && Number.isFinite(camera.position.y));
  assert.ok(camera.position.y >= GROUND_MIN_CLEARANCE - 0.05);

  // Impact shake triggers finite displacement
  const posBeforeShake = camera.position.clone();
  vehicleCamera.triggerImpactShake(14);
  vehicleCamera.update(1 / 60, createMockInput());
  assert.ok(camera.position.distanceTo(posBeforeShake) > 0.001, 'impact shake must perturb camera');
});
