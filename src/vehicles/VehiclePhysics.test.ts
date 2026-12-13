import assert from 'node:assert/strict';
import test from 'node:test';
import { NavigationGraph } from '../ai/NavigationGraph';
import { CollisionWorld } from '../physics/CollisionWorld';
import { DEFAULT_CITY_SEED, generateCityLayout } from '../world/CityLayout';
import {
  SPORTS_CAR_CONFIG,
  TUNING_SCHEMA,
  TUNING_STORAGE_KEY,
  VEHICLE_PRESETS,
  VEHICLE_PRESET_LIST,
  type StorageLike,
  clearTuningStorage,
  cloneVehicleConfig,
  loadTuningFromStorage,
  mergeVehicleConfigWithDefaults,
  saveTuningToStorage,
  serializeTuningConfig,
} from './VehicleConfig';
import {
  VehiclePhysics,
  type VehicleRigTarget,
  type VehicleTelemetry,
  type VehicleTelemetrySnapshot,
} from './VehiclePhysics';
import {
  SkidmarkRingBuffer,
  TireSmokePool,
  computeAmbientParticleTint,
} from './skidmarkMath';
import {
  SPORTS_CAR_SPECS,
  findNearestStraightRoadPose,
  selectShowcaseSpawnPose,
} from './vehicleMath';

function createMockRig(x = 0, y = 0, z = 0, yaw = 0) {
  let steerRad = 0;
  let totalSpinRad = 0;
  let frontSpinRad = 0;
  let rearSpinRad = 0;
  let heave = 0;
  let pitch = 0;
  let roll = 0;
  let braking = false;
  let reversing = false;
  let wheelOffsets: [number, number, number, number] = [0, 0, 0, 0];

  const rig: VehicleRigTarget = {
    root: {
      position: {
        x,
        y,
        z,
        set(nx: number, ny: number, nz: number) {
          this.x = nx;
          this.y = ny;
          this.z = nz;
        },
      },
      rotation: { y: yaw },
    },
    specs: SPORTS_CAR_SPECS,
    setSteerAngle(r: number) {
      steerRad = r;
    },
    spinWheels(d: number) {
      totalSpinRad += d;
      frontSpinRad += d;
      rearSpinRad += d;
    },
    spinAxles(frontD: number, rearD: number) {
      totalSpinRad += frontD;
      frontSpinRad += frontD;
      rearSpinRad += rearD;
    },
    setSuspensionPose(h: number, p: number, r: number) {
      heave = h;
      pitch = p;
      roll = r;
    },
    setWheelSuspensionOffsets(fl: number, fr: number, rl: number, rr: number) {
      wheelOffsets = [fl, fr, rl, rr];
    },
    setBraking(b: boolean) {
      braking = b;
    },
    setReversing(r: boolean) {
      reversing = r;
    },
  };

  return {
    rig,
    getState: () => ({
      steerRad,
      totalSpinRad,
      frontSpinRad,
      rearSpinRad,
      heave,
      pitch,
      roll,
      braking,
      reversing,
      wheelOffsets,
    }),
  };
}

function createTelemetryScratch(): VehicleTelemetry {
  return {
    speedKmh: 0,
    forwardSpeedMs: 0,
    lateralSpeedMs: 0,
    gear: 0,
    gearLabel: 'N',
    rpm: 0,
    steerAngleRad: 0,
    isBraking: false,
    isReversing: false,
    isDrifting: false,
    isBurnout: false,
    isHandbrake: false,
    slipAngle: 0,
    slipIntensity: 0,
    surface: 'road',
    groundHeight: 0,
  };
}

test('VehiclePhysics accelerates cleanly to ~220 km/h across 6 gears and is framerate-independent (60Hz vs 144Hz)', () => {
  const city = generateCityLayout(DEFAULT_CITY_SEED);
  const nav = new NavigationGraph(city);
  const collision = new CollisionWorld(city);
  const spawn = selectShowcaseSpawnPose(city, nav);

  // Place at the east end of the South Coastal Highway facing west for a long ~800m straight run
  const startX = 360;
  const startZ = spawn.z;
  const startYaw = -Math.PI / 2; // facing -X

  const mock60 = createMockRig(startX, 0, startZ, startYaw);
  const phys60 = new VehiclePhysics(mock60.rig, collision, SPORTS_CAR_CONFIG);

  const mock144 = createMockRig(startX, 0, startZ, startYaw);
  const phys144 = new VehiclePhysics(mock144.rig, collision, SPORTS_CAR_CONFIG);

  const tel60 = createTelemetryScratch();
  const tel144 = createTelemetryScratch();

  // Compare 3.5s launch at 60 Hz vs 144 Hz -> must match almost identically!
  for (let i = 0; i < 60 * 3.5; i++) {
    phys60.update(1 / 60, { throttle: 1, brake: 0, steer: 0 });
  }
  for (let i = 0; i < 144 * 3.5; i++) {
    phys144.update(1 / 144, { throttle: 1, brake: 0, steer: 0 });
  }

  phys60.getTelemetry(tel60);
  phys144.getTelemetry(tel144);

  assert.ok(
    Math.abs(tel60.speedKmh - tel144.speedKmh) < 2.5,
    `Expected framerate-independent speed (60Hz=${tel60.speedKmh.toFixed(1)}, 144Hz=${tel144.speedKmh.toFixed(1)})`
  );
  assert.ok(
    tel60.speedKmh >= 85 && tel60.speedKmh <= 135,
    `Expected snappy 3.5s launch (~100 km/h), got ${tel60.speedKmh.toFixed(1)} km/h`
  );
  assert.ok(mock60.getState().pitch < 0, 'Nose should squat/lift up (negative pitch) under hard acceleration');

  // Continue accelerating for another 11 seconds on the straight highway to reach ~220 km/h in 6th gear
  for (let i = 0; i < 60 * 11; i++) {
    phys60.update(1 / 60, { throttle: 1, brake: 0, steer: 0 });
  }
  phys60.getTelemetry(tel60);

  assert.ok(
    tel60.speedKmh >= 208 && tel60.speedKmh <= 232,
    `Expected highway top speed ~220 km/h, got ${tel60.speedKmh.toFixed(1)} km/h`
  );
  assert.equal(tel60.gear, 6);
  assert.equal(tel60.gearLabel, 'D6');

  // Verify exact wheel roll math matches distance traveled
  const distTraveled = Math.abs(mock60.rig.root.position.x - startX);
  const expectedSpin = distTraveled / SPORTS_CAR_SPECS.wheelRadius;
  assert.ok(
    Math.abs(mock60.getState().totalSpinRad - expectedSpin) / expectedSpin < 0.02,
    `Wheel spin (${mock60.getState().totalSpinRad.toFixed(1)}) should match distance/radius (${expectedSpin.toFixed(1)})`
  );
});

test('VehiclePhysics GTA braking -> reverse flow, brake/reverse optics, and nose-dive suspension', () => {
  const city = generateCityLayout(DEFAULT_CITY_SEED);
  const nav = new NavigationGraph(city);
  const collision = new CollisionWorld(city);
  const spawn = selectShowcaseSpawnPose(city, nav);

  const mock = createMockRig(spawn.x, 0, spawn.z, spawn.yaw);
  const phys = new VehiclePhysics(mock.rig, collision);
  const tel = createTelemetryScratch();

  // Accelerate forward for 2 seconds
  for (let i = 0; i < 120; i++) {
    phys.update(1 / 60, { throttle: 1, brake: 0, steer: 0 });
  }
  phys.getTelemetry(tel);
  assert.ok(tel.forwardSpeedMs > 12);

  // Hit brakes: brake lights ON, reverse OFF, nose dives DOWN (pitch > 0)
  for (let i = 0; i < 18; i++) {
    phys.update(1 / 60, { throttle: 0, brake: 1, steer: 0 });
  }
  phys.getTelemetry(tel);
  assert.equal(tel.isBraking, true);
  assert.equal(tel.isReversing, false);
  assert.equal(mock.getState().braking, true);
  assert.ok(mock.getState().pitch > 0, `Expected nose dive (pitch > 0) under braking, got ${mock.getState().pitch}`);

  // Keep holding brake/S until car stops and smoothly engages Reverse up to ~45 km/h
  for (let i = 0; i < 60 * 5; i++) {
    phys.update(1 / 60, { throttle: 0, brake: 1, steer: 0 });
  }
  phys.getTelemetry(tel);
  assert.equal(tel.gear, -1);
  assert.equal(tel.gearLabel, 'R');
  assert.equal(tel.isReversing, true);
  assert.equal(mock.getState().reversing, true);
  assert.ok(
    tel.speedKmh >= 36 && tel.speedKmh <= 48,
    `Expected reverse top speed ~45 km/h, got ${tel.speedKmh.toFixed(1)} km/h`
  );
});

test('Speed-sensitive steering reduces max angle at high speed, reverses yaw in Reverse, and stays stationary at v=0', () => {
  const city = generateCityLayout(DEFAULT_CITY_SEED);
  const nav = new NavigationGraph(city);
  const collision = new CollisionWorld(city);
  const spawn = selectShowcaseSpawnPose(city, nav);

  const mock = createMockRig(spawn.x, 0, spawn.z, spawn.yaw);
  const phys = new VehiclePhysics(mock.rig, collision);

  // Steering while stopped should turn front wheels visually, but NEVER rotate the car yaw in place
  for (let i = 0; i < 30; i++) {
    phys.update(1 / 60, { throttle: 0, brake: 0, steer: -1 });
  }
  assert.equal(mock.rig.root.rotation.y, spawn.yaw);
  assert.ok(mock.getState().steerRad > 0.35, 'Left steer should rotate front wheels positively');

  // Drive forward while steering left -> yaw increases & chassis rolls right (+roll)
  for (let i = 0; i < 90; i++) {
    phys.update(1 / 60, { throttle: 0.7, brake: 0, steer: -1 });
  }
  assert.ok(mock.rig.root.rotation.y > spawn.yaw + 0.15, 'Left steer moving forward should increase yaw');
  assert.ok(mock.getState().roll > 0.005, 'Left turn should produce outward right body roll (> 0)');

  // Verify speed-sensitive steering compresses max wheel angle at high speed
  phys.resetToPose(320, 0, spawn.z, -Math.PI / 2);
  for (let i = 0; i < 60 * 8; i++) {
    phys.update(1 / 60, { throttle: 1, brake: 0, steer: 0 });
  }
  for (let i = 0; i < 40; i++) {
    phys.update(1 / 60, { throttle: 1, brake: 0, steer: -1 });
  }
  const highSpeedSteer = Math.abs(mock.getState().steerRad);
  assert.ok(
    highSpeedSteer < SPORTS_CAR_CONFIG.maxSteerLowSpeedRad * 0.55,
    `High-speed steer (${highSpeedSteer.toFixed(3)}) must be tightly compressed compared to low-speed (${SPORTS_CAR_CONFIG.maxSteerLowSpeedRad})`
  );

  // Verify reverse steering inverts yaw direction
  phys.resetToPose(spawn.x, 0, spawn.z, spawn.yaw);
  for (let i = 0; i < 90; i++) {
    phys.update(1 / 60, { throttle: 0, brake: 1, steer: -1 });
  }
  assert.ok(
    mock.rig.root.rotation.y < spawn.yaw - 0.05,
    'Holding Left steer in Reverse must swing nose right (decrease yaw)'
  );
});

test('OBB building collisions prevent penetration, allow glancing wall slide, and block deep water', () => {
  const city = generateCityLayout(DEFAULT_CITY_SEED);
  const collision = new CollisionWorld(city);

  // Pick a real solid building collider from CityLayout
  const building = collision.colliders.find((c) => c.type === 'building')!;
  assert.ok(building, 'Expected building colliders in CollisionWorld');

  // Aim car at an angle directly into the south face of the building from 12m away
  const bCx = (building.minX + building.maxX) * 0.5;
  const startX = bCx - 5;
  const startZ = building.maxZ + 12;
  const angledYaw = Math.atan2(0.55, -0.835); // angled northeast into the building's south wall

  const mock = createMockRig(startX, 0, startZ, angledYaw);
  const phys = new VehiclePhysics(mock.rig, collision);

  let maxImpact = 0;
  for (let i = 0; i < 60 * 3; i++) {
    phys.update(1 / 60, { throttle: 1, brake: 0, steer: 0 });
    maxImpact = Math.max(maxImpact, phys.getLastImpactSpeed());
    // Car center must NEVER penetrate inside the building AABB
    const cx = phys.getPositionX();
    const cz = phys.getPositionZ();
    const insideBuilding =
      cx > building.minX + 0.1 &&
      cx < building.maxX - 0.1 &&
      cz > building.minZ + 0.1 &&
      cz < building.maxZ - 0.1;
    assert.equal(insideBuilding, false, `Car penetrated building at (${cx.toFixed(2)}, ${cz.toFixed(2)})`);
  }
  assert.ok(maxImpact > 3, `Expected measurable wall collision impact, got ${maxImpact.toFixed(2)}`);

  // Verify car slid tangentially along the wall rather than sticking dead at impact point
  assert.ok(
    phys.getPositionX() > startX + 3,
    `Car should slide along angled wall instead of sticking (startX=${startX.toFixed(1)}, endX=${phys.getPositionX().toFixed(1)})`
  );

  // Verify ocean shoreline water barrier stops the car cleanly
  const waterStartX = 120;
  const waterStartZ = city.waterfront.beachSand.maxZ - 14;
  const waterMock = createMockRig(waterStartX, 0, waterStartZ, 0); // facing +Z (south toward ocean)
  const waterPhys = new VehiclePhysics(waterMock.rig, collision);
  for (let i = 0; i < 60 * 3; i++) {
    waterPhys.update(1 / 60, { throttle: 1, brake: 0, steer: 0 });
  }
  assert.ok(
    waterPhys.getPositionZ() < city.waterfront.beachSand.maxZ - 3.5,
    `Water barrier must stop car at shoreline (z=${waterPhys.getPositionZ().toFixed(2)})`
  );
});

test('Spring-damper ground following smoothly climbs sidewalks (0 -> 0.18m) and findNearestStraightRoadPose recovers cleanly', () => {
  const city = generateCityLayout(DEFAULT_CITY_SEED);
  const nav = new NavigationGraph(city);
  const collision = new CollisionWorld(city);
  const spawn = selectShowcaseSpawnPose(city, nav);

  // Drive from the road (y=0) diagonally onto an adjacent sidewalk (y=0.18)
  const sw = city.sidewalks.find((s) => s.maxZ < 395 && s.minZ > 250)!;
  assert.ok(sw);

  const startX = (sw.minX + sw.maxX) * 0.5;
  const startZ = sw.maxZ + 6;
  const mock = createMockRig(startX, 0, startZ, Math.PI); // facing -Z toward sidewalk
  const phys = new VehiclePhysics(mock.rig, collision);

  const ySamples: number[] = [];
  for (let i = 0; i < 120; i++) {
    phys.update(1 / 60, { throttle: 0.45, brake: 0, steer: 0 });
    ySamples.push(phys.getPositionY());
  }

  // Height must climb smoothly above road level without snapping in 1 frame
  let maxSingleFrameJump = 0;
  for (let i = 1; i < ySamples.length; i++) {
    maxSingleFrameJump = Math.max(maxSingleFrameJump, Math.abs(ySamples[i] - ySamples[i - 1]));
  }
  assert.ok(
    maxSingleFrameJump < 0.08,
    `Curb climb must be smoothly damped, not teleported (max jump ${maxSingleFrameJump.toFixed(3)}m)`
  );
  assert.ok(
    Math.max(...ySamples) > 0.12,
    `Car should climb onto raised sidewalk (maxY=${Math.max(...ySamples).toFixed(3)}m)`
  );

  // Recovery helper returns a clean collision-free straight road pose
  const recovered = findNearestStraightRoadPose(phys.getPositionX(), phys.getPositionZ(), nav, 0);
  assert.ok(recovered !== null);
  const obb = collision.resolveOBB(
    recovered.x,
    recovered.z,
    SPORTS_CAR_SPECS.halfWidth,
    SPORTS_CAR_SPECS.halfLength,
    recovered.yaw
  );
  assert.equal(obb.collided, false);
});

test('Handbrake drift enters controlled slide > 12 deg, locks rear wheels while front roll, and avoids 360 spinout', () => {
  const city = generateCityLayout(DEFAULT_CITY_SEED);
  const nav = new NavigationGraph(city);
  const collision = new CollisionWorld(city);
  const spawn = selectShowcaseSpawnPose(city, nav);

  // Start on wide South Coastal Highway facing west
  const mock = createMockRig(260, 0, spawn.z, -Math.PI / 2);
  const phys = new VehiclePhysics(mock.rig, collision, SPORTS_CAR_CONFIG);
  const tel = createTelemetryScratch();

  // 1. Accelerate straight to ~85+ km/h
  for (let i = 0; i < 60 * 2.5; i++) {
    phys.update(1 / 60, { throttle: 1, brake: 0, steer: 0, handbrake: false });
  }
  phys.getTelemetry(tel);
  assert.ok(tel.speedKmh > 65, `Expected launch speed > 65 km/h, got ${tel.speedKmh.toFixed(1)}`);
  assert.equal(tel.isDrifting, false);

  // 2. Pull handbrake + steer right to initiate drift
  const frontBefore = mock.getState().frontSpinRad;
  const rearBefore = mock.getState().rearSpinRad;
  let sawDrifting = false;
  let sawRearLocked = false;
  let maxSlipDeg = 0;

  for (let i = 0; i < 42; i++) {
    phys.update(1 / 60, { throttle: 1, brake: 0, steer: 1, handbrake: true });
    phys.getTelemetry(tel);
    const wheels = phys.getWheelTelemetry();
    if (tel.isDrifting) sawDrifting = true;
    if (wheels[2].locked && wheels[3].locked && !wheels[0].locked) sawRearLocked = true;
    maxSlipDeg = Math.max(maxSlipDeg, (Math.abs(tel.slipAngle) * 180) / Math.PI);
  }

  assert.equal(sawDrifting, true, 'Handbrake turn above 15 km/h must enter isDrifting = true');
  assert.equal(sawRearLocked, true, 'Rear wheels must report locked = true during handbrake slide');
  assert.ok(maxSlipDeg >= 14, `Expected meaningful drift slip angle >= 14 deg, got ${maxSlipDeg.toFixed(1)} deg`);
  assert.ok(
    mock.getState().frontSpinRad > frontBefore + 2,
    'Front wheels must continue rolling freely during handbrake slide'
  );
  assert.ok(
    Math.abs(mock.getState().rearSpinRad - rearBefore) < 0.01,
    'Rear wheels must stay visually locked while holding handbrake at speed'
  );

  // 3. Release handbrake and hold throttle + steer -> controlled arc without wild 360 spinout
  const yawAtRelease = phys.getYaw();
  for (let i = 0; i < 48; i++) {
    phys.update(1 / 60, { throttle: 1, brake: 0, steer: 1, handbrake: false });
    phys.getTelemetry(tel);
    assert.ok(
      Math.abs(tel.slipAngle) < 1.25,
      `Drift Stability Assist must prevent uncontrollable spinout (slip=${tel.slipAngle.toFixed(2)} rad)`
    );
  }
  const yawSweep = Math.abs(phys.getYaw() - yawAtRelease);
  assert.ok(
    yawSweep > 0.25 && yawSweep < Math.PI * 1.4,
    `Expected controlled sweeping drift arc, got ${yawSweep.toFixed(2)} rad`
  );

  // 4. Straighten wheel -> exits drift smoothly back to grip
  for (let i = 0; i < 90; i++) {
    phys.update(1 / 60, { throttle: 0.6, brake: 0, steer: 0, handbrake: false });
  }
  phys.getTelemetry(tel);
  assert.equal(tel.isDrifting, false, 'Straightening steering must smoothly recover grip and exit drift');
});

test('Stationary burnout spins rear axle furiously while keeping front axle planted with rear slip = 1', () => {
  const city = generateCityLayout(DEFAULT_CITY_SEED);
  const nav = new NavigationGraph(city);
  const collision = new CollisionWorld(city);
  const spawn = selectShowcaseSpawnPose(city, nav);

  const mock = createMockRig(spawn.x, 0, spawn.z, spawn.yaw);
  const phys = new VehiclePhysics(mock.rig, collision, SPORTS_CAR_CONFIG);
  const tel = createTelemetryScratch();

  for (let i = 0; i < 45; i++) {
    phys.update(1 / 60, { throttle: 1, brake: 0, steer: 0, handbrake: true });
  }
  phys.getTelemetry(tel);
  const wheels = phys.getWheelTelemetry();

  assert.equal(tel.isBurnout, true, 'Throttle + Handbrake from standstill must trigger burnout');
  assert.ok(tel.speedKmh < 3, `Burnout should hold vehicle nearly stationary (got ${tel.speedKmh.toFixed(1)} km/h)`);
  assert.ok(mock.getState().rearSpinRad > 20, `Rear wheels must spin rapidly in burnout (${mock.getState().rearSpinRad.toFixed(1)})`);
  assert.ok(Math.abs(mock.getState().frontSpinRad) < 0.2, 'Front wheels must remain stationary during burnout');
  assert.equal(wheels[2].slip, 1.0);
  assert.equal(wheels[3].slip, 1.0);
  assert.equal(wheels[0].slip, 0);
});

test('Beach sand surface reduces grip compared to road asphalt and reports accurate wheel surface', () => {
  const city = generateCityLayout(DEFAULT_CITY_SEED);
  const collision = new CollisionWorld(city);
  const sand = city.waterfront.beachSand;
  const sandX = (sand.minX + sand.maxX) * 0.5;
  const sandZ = (sand.minZ + sand.maxZ) * 0.5 - 6;

  const mock = createMockRig(sandX, 0, sandZ, Math.PI / 2);
  const phys = new VehiclePhysics(mock.rig, collision, SPORTS_CAR_CONFIG);
  const tel = createTelemetryScratch();

  for (let i = 0; i < 90; i++) {
    phys.update(1 / 60, { throttle: 0.9, brake: 0, steer: 0, handbrake: false });
  }
  let maxSandSlip = 0;
  for (let i = 0; i < 50; i++) {
    phys.update(1 / 60, { throttle: 0.9, brake: 0, steer: 1, handbrake: false });
    phys.getTelemetry(tel);
    maxSandSlip = Math.max(maxSandSlip, Math.abs(tel.slipAngle));
  }

  const wheels = phys.getWheelTelemetry();
  assert.equal(tel.surface, 'sand');
  assert.equal(wheels[2].surface, 'sand');
  assert.ok(
    maxSandSlip > 0.08,
    `Turning on low-grip sand should induce real lateral slip without handbrake (got ${maxSandSlip.toFixed(3)} rad)`
  );
});

test('SkidmarkRingBuffer wraps cleanly, breaks ribbons on reset/curb/teleport, and emits zero artifact spans', () => {
  const ring = new SkidmarkRingBuffer(12);
  const makeWheels = (x: number, y: number, z: number, slip: number) =>
    [
      { id: 'FL', contactX: x - 0.85, contactY: y, contactZ: z + 1.36, width: 0.25, slip: 0, locked: false, surface: 'road' },
      { id: 'FR', contactX: x + 0.85, contactY: y, contactZ: z + 1.36, width: 0.25, slip: 0, locked: false, surface: 'road' },
      { id: 'RL', contactX: x - 0.87, contactY: y, contactZ: z - 1.38, width: 0.31, slip, locked: true, surface: 'road' },
      { id: 'RR', contactX: x + 0.87, contactY: y, contactZ: z - 1.38, width: 0.31, slip, locked: true, surface: 'road' },
    ] as const;

  // Drive forward 10m with high rear slip -> emits > 12 segments and wraps ring buffer cleanly
  for (let step = 0; step <= 25; step++) {
    ring.update(1 / 60, makeWheels(0, 0, step * 0.4, 0.95), 0, 1, false);
  }
  assert.equal(ring.activeSegmentCount, 12, 'Ring buffer must cap activeSegmentCount at maxSegments');
  assert.ok(ring.totalSegmentsEmitted > 20, 'Ring buffer should seamlessly overwrite old segments');

  // Break ribbons (simulating R reset) and teleport 200m away -> must NOT draw a connecting quad!
  const beforeResetEmitted = ring.totalSegmentsEmitted;
  ring.breakRibbons();
  assert.equal(ring.isRibbonActive(2), false);
  ring.update(1 / 60, makeWheels(200, 0, 200, 0.95), 0, 1, false);
  assert.equal(
    ring.totalSegmentsEmitted,
    beforeResetEmitted,
    'First frame after breakRibbons() must only set new anchor without emitting a stretched quad'
  );

  // Sudden curb/vertical jump > 0.12m must also break ribbon instead of stretching diagonally
  const beforeCurbEmitted = ring.totalSegmentsEmitted;
  ring.update(1 / 60, makeWheels(200, 0.35, 200.5, 0.95), 0, 1, false);
  assert.equal(
    ring.totalSegmentsEmitted,
    beforeCurbEmitted,
    'Sharp vertical height jump must reset anchor instead of emitting a stretched ramp quad'
  );

  ring.reset();
  assert.equal(ring.activeSegmentCount, 0);
});

test('TireSmokePool caps active particles, decays smoothly to zero, and dims ambient tint at night', () => {
  const pool = new TireSmokePool(32);
  const slippingWheels = [
    { id: 'FL', contactX: -0.85, contactY: 0, contactZ: 1.36, width: 0.25, slip: 0, locked: false, surface: 'road' },
    { id: 'FR', contactX: 0.85, contactY: 0, contactZ: 1.36, width: 0.25, slip: 0, locked: false, surface: 'road' },
    { id: 'RL', contactX: -0.87, contactY: 0, contactZ: -1.38, width: 0.31, slip: 1.0, locked: false, surface: 'road' },
    { id: 'RR', contactX: 0.87, contactY: 0, contactZ: -1.38, width: 0.31, slip: 1.0, locked: false, surface: 'road' },
  ] as const;

  for (let i = 0; i < 60; i++) {
    pool.update(1 / 30, slippingWheels, 8, 0, true);
    assert.ok(pool.activeCount <= 32, 'TireSmokePool must strictly respect maxParticles cap');
  }
  assert.ok(pool.activeCount > 10, 'Slipping wheels should spawn active smoke puffs');

  // Stop slipping and simulate 3 seconds -> all smoke puffs fade out and recycle cleanly
  const dryWheels = slippingWheels.map((w) => ({ ...w, slip: 0 })) as unknown as typeof slippingWheels;
  for (let i = 0; i < 90; i++) {
    pool.update(1 / 30, dryWheels, 0, 0, false);
  }
  assert.equal(pool.activeCount, 0, 'All smoke particles should expire cleanly when wheels stop slipping');

  // Verify day vs night ambient tint dimming
  const dayTint = computeAmbientParticleTint(0, { r: 0, g: 0, b: 0 });
  const nightTint = computeAmbientParticleTint(1, { r: 0, g: 0, b: 0 });
  assert.ok(dayTint.r > 0.9 && nightTint.r < 0.3, 'Night smoke must dim significantly compared to day');
});

test('Step 14: 4 vehicle presets are distinct and all TUNING_SCHEMA sliders round-trip accurately', () => {
  assert.equal(VEHICLE_PRESET_LIST.length, 4);
  const gta = VEHICLE_PRESETS.gta_balanced.config;
  const drift = VEHICLE_PRESETS.drift_king.config;
  const track = VEHICLE_PRESETS.grip_racer.config;
  const muscle = VEHICLE_PRESETS.heavy_muscle.config;

  assert.ok(drift.drift.driftGrip < gta.drift.driftGrip, 'Drift preset must have lower driftGrip');
  assert.ok(drift.drift.yawBoost > gta.drift.yawBoost, 'Drift preset must have stronger tail kick');
  assert.ok(track.lateralGrip > gta.lateralGrip && track.maxSpeedKmh > gta.maxSpeedKmh);
  assert.ok(muscle.mass > gta.mass && muscle.heaveStiffness < gta.heaveStiffness);

  // Every slider in TUNING_SCHEMA should cleanly write -> read back midpoint values
  assert.ok(TUNING_SCHEMA.length >= 18);
  const cfg = cloneVehicleConfig(SPORTS_CAR_CONFIG);
  for (const param of TUNING_SCHEMA) {
    const mid = Math.round(((param.min + param.max) * 0.5) / param.step) * param.step;
    param.write(cfg, mid);
    const readBack = param.read(cfg);
    assert.ok(
      Math.abs(readBack - mid) < 0.05,
      `Slider ${param.key} round-trip mismatch: wrote ${mid}, read ${readBack}`
    );
  }
});

test('Step 14: localStorage persistence saves, restores, merges partial/corrupt data safely, and clears cleanly', () => {
  const storeMap = new Map<string, string>();
  const mockStorage: StorageLike = {
    getItem: (k) => storeMap.get(k) ?? null,
    setItem: (k, v) => {
      storeMap.set(k, v);
    },
    removeItem: (k) => {
      storeMap.delete(k);
    },
  };

  // Save custom tuned drift config
  const custom = cloneVehicleConfig(VEHICLE_PRESETS.drift_king.config);
  custom.maxSpeedKmh = 278;
  custom.rideHeightOffset = 0.045;
  assert.equal(saveTuningToStorage(custom, 'drift_king', mockStorage), true);
  assert.ok(storeMap.has(TUNING_STORAGE_KEY));

  // Load back cleanly
  const loaded = loadTuningFromStorage(mockStorage);
  assert.equal(loaded.fromStorage, true);
  assert.equal(loaded.presetId, 'drift_king');
  assert.equal(loaded.config.maxSpeedKmh, 278);
  assert.ok(Math.abs(loaded.config.rideHeightOffset - 0.045) < 1e-6);

  // Partial legacy save safely merges onto defaults without NaN or missing nested drift fields
  const merged = mergeVehicleConfigWithDefaults({ maxSpeedKmh: 250, drift: { yawBoost: 4.1 } });
  assert.equal(merged.maxSpeedKmh, 250);
  assert.equal(merged.drift.yawBoost, 4.1);
  assert.equal(merged.drift.driftGrip, SPORTS_CAR_CONFIG.drift.driftGrip);

  // Corrupt JSON falls back cleanly without throwing
  storeMap.set(TUNING_STORAGE_KEY, '{broken json!!!');
  const recovered = loadTuningFromStorage(mockStorage);
  assert.equal(recovered.fromStorage, false);
  assert.equal(recovered.presetId, 'gta_balanced');

  // Serialize JSON produces valid formatted JSON containing presetId & config fields
  const exported = JSON.parse(serializeTuningConfig('grip_racer', VEHICLE_PRESETS.grip_racer.config));
  assert.equal(exported.presetId, 'grip_racer');
  assert.equal(exported.maxSpeedKmh, VEHICLE_PRESETS.grip_racer.config.maxSpeedKmh);

  // Clear storage
  assert.equal(clearTuningStorage(mockStorage), true);
  assert.equal(storeMap.has(TUNING_STORAGE_KEY), false);
});

test('Step 14: VehiclePhysics.applyConfig updates live physics & ride height without resetting pose or speed', () => {
  const city = generateCityLayout(DEFAULT_CITY_SEED);
  const nav = new NavigationGraph(city);
  const collision = new CollisionWorld(city);
  const spawn = selectShowcaseSpawnPose(city, nav);

  const mock = createMockRig(260, 0, spawn.z, -Math.PI / 2);
  const phys = new VehiclePhysics(mock.rig, collision, SPORTS_CAR_CONFIG);

  // Accelerate to cruising speed
  for (let i = 0; i < 120; i++) {
    phys.update(1 / 60, { throttle: 1, brake: 0, steer: 0 });
  }
  const xBefore = phys.getPositionX();
  const zBefore = phys.getPositionZ();
  const speedBefore = phys.getSpeedKmh();
  assert.ok(speedBefore > 50, `Expected cruising speed > 50 km/h, got ${speedBefore.toFixed(1)}`);

  // Apply Track preset + lifted rideHeightOffset live mid-drive
  const liftedTrack = cloneVehicleConfig(VEHICLE_PRESETS.grip_racer.config);
  liftedTrack.rideHeightOffset = 0.06;
  phys.applyConfig(liftedTrack);

  // Pose & velocity must NOT reset!
  assert.equal(phys.getPositionX(), xBefore);
  assert.equal(phys.getPositionZ(), zBefore);
  assert.ok(Math.abs(phys.getSpeedKmh() - speedBefore) < 0.01);
  assert.equal(phys.config.maxSpeedKmh, liftedTrack.maxSpeedKmh);

  // Ride height offset must reflect immediately in suspension heave & telemetry snapshot
  const snap: VehicleTelemetrySnapshot = {
    speedKmh: 0,
    gear: 0,
    gearLabel: 'N',
    rpm: 0,
    slipAngleDeg: 0,
    longitudinalG: 0,
    lateralG: 0,
    suspensionTravelM: 0,
    surface: 'road',
    isDrifting: false,
  };
  phys.getTelemetrySnapshot(snap);
  assert.ok(snap.speedKmh > 50);
  assert.ok(snap.suspensionTravelM > 0.03, `Expected lifted suspensionTravelM > 0.03m, got ${snap.suspensionTravelM}`);
  assert.ok(Math.abs(mock.getState().heave - snap.suspensionTravelM) < 1e-6);
  assert.equal(snap.surface, 'road');
});

test('VehiclePhysics computes independent 4-wheel suspension travel on uneven curb and responds to vehicle collision impulses', () => {
  const city = generateCityLayout(DEFAULT_CITY_SEED);
  const collision = new CollisionWorld(city);
  const sw = city.sidewalks.find((s) => s.maxZ < 395 && s.minZ > 250)!;
  assert.ok(sw);

  // Straddle sidewalk curb lengthwise: right wheels on road (y=0), left wheels on sidewalk (y=0.18)
  const curbX = sw.minX;
  const midZ = (sw.minZ + sw.maxZ) * 0.5;
  const mock = createMockRig(curbX, 0, midZ, 0);
  const phys = new VehiclePhysics(mock.rig, collision, SPORTS_CAR_CONFIG);

  for (let i = 0; i < 45; i++) {
    phys.update(1 / 60, { throttle: 0, brake: 0, steer: 0 });
  }
  const [fl, fr, rl, rr] = mock.getState().wheelOffsets;
  assert.ok(
    Math.abs(fl - fr) > 0.08 && Math.abs(rl - rr) > 0.08,
    `Left and right wheels straddling curb must show independent travel (FL=${fl.toFixed(3)}, FR=${fr.toFixed(3)})`
  );

  // Apply rigid-body collision impulse and verify velocity, yawRate, and suspension recoil respond cleanly
  phys.applyVehicleCollisionImpulse(4.5, 2.0, 1.1, 6.0, 0.9, 0.43);
  assert.ok(phys.getSpeedKmh() > 15, 'Collision impulse must transfer real linear velocity');
  assert.ok(Math.abs(phys.getYawRate() - 1.1) < 1e-5, 'Collision impulse must transfer yaw spin');
  assert.equal(phys.isSettled(), false, 'Struck vehicle must wake out of settled state');
});

