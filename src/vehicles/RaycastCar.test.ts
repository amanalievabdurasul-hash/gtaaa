import assert from 'node:assert/strict';
import test from 'node:test';
import * as CANNON from 'cannon-es';
import { PhysicsWorld } from '../physics/PhysicsWorld';
import { DEFAULT_CITY_SEED, generateCityLayout } from '../world/CityLayout';
import { RaycastCar } from './RaycastCar';
import { VEHICLE_MANIFEST } from './VehicleManifest';
import { VEHICLE_PRESETS, cloneVehicleConfig } from './VehicleConfig';

function createFlatTestWorld(): PhysicsWorld {
  const city = generateCityLayout(DEFAULT_CITY_SEED);
  const pw = new PhysicsWorld(city);
  // Clear static bodies except giant flat ground slab so open straightaway tests have plenty of room
  for (let i = pw.world.bodies.length - 1; i >= 0; i--) {
    pw.world.removeBody(pw.world.bodies[i]);
  }
  pw.addStaticBoxAABB(-600, 600, -4, 0, -600, 600);
  return pw;
}

function stepSim(
  pw: PhysicsWorld,
  cars: Array<{ car: RaycastCar; input?: { throttle: number; brake: number; steer: number; handbrake?: boolean } }>,
  seconds: number
): void {
  const dt = 1 / 60;
  const steps = Math.round(seconds / dt);
  for (let s = 0; s < steps; s++) {
    for (let i = 0; i < cars.length; i++) {
      cars[i].car.applyControlInput(dt, cars[i].input);
    }
    pw.step(dt);
    for (let i = 0; i < cars.length; i++) {
      cars[i].car.syncVisuals(dt);
    }
  }
}

test('RaycastCar settles flush on 4 wheels without tunneling and accelerates along +Z', () => {
  const pw = createFlatTestWorld();
  const car = new RaycastCar({
    id: 'test_ferrari',
    manifest: VEHICLE_MANIFEST.supercar_458,
    physicsWorld: pw,
    headless: true,
    startSleeping: false,
  });

  try {
    car.resetToPose(0, 0, 0, 0);
    stepSim(pw, [{ car }], 0.8);

    assert.equal(car.vehicle.numWheelsOnGround, 4, 'All 4 wheels must be grounded on flat road');
    assert.ok(
      Math.abs(car.getPositionY()) < 0.08,
      `Ground-aligned Y should settle near 0.0, got ${car.getPositionY()}`
    );

    // Accelerate full throttle along +Z
    stepSim(pw, [{ car, input: { throttle: 1, brake: 0, steer: 0 } }], 2.0);
    assert.ok(
      car.getForwardSpeedMs() > 12,
      `Car must accelerate strongly along +Z, got ${car.getForwardSpeedMs()} m/s`
    );
    assert.ok(car.getPositionZ() > 14, `Car must move in +Z direction, got z=${car.getPositionZ()}`);
    assert.ok(car.getSpeedKmh() > 45, `Speed should exceed 45 km/h, got ${car.getSpeedKmh()}`);
  } finally {
    car.dispose();
    pw.dispose();
  }
});

test('RaycastCar steers left (+yaw, +X) on steer=-1 and transitions smoothly from brake to reverse', () => {
  const pw = createFlatTestWorld();
  const car = new RaycastCar({
    id: 'test_steer_rev',
    manifest: VEHICLE_MANIFEST.supercar_458,
    physicsWorld: pw,
    headless: true,
    startSleeping: false,
  });

  try {
    car.resetToPose(0, 0, 0, 0);
    // Accelerate then turn left (steer = -1)
    stepSim(pw, [{ car, input: { throttle: 1, brake: 0, steer: -0.7 } }], 1.4);
    assert.ok(car.getYaw() > 0.25, `Left steer must produce positive yaw, got ${car.getYaw()}`);
    assert.ok(car.getPositionX() > 1.0, `Left turn from +Z must move toward +X, got x=${car.getPositionX()}`);

    // Now brake straight from speed -> must illuminate brakes, stop, then reverse cleanly
    car.resetToPose(0, 0, 0, 0);
    stepSim(pw, [{ car, input: { throttle: 1, brake: 0, steer: 0 } }], 1.0);
    assert.ok(car.getForwardSpeedMs() > 6);

    // Hold brake to stop and engage reverse
    stepSim(pw, [{ car, input: { throttle: 0, brake: 1, steer: 0 } }], 2.5);
    assert.ok(
      car.getForwardSpeedMs() < -2.0,
      `Holding brake past stop must reverse smoothly, got ${car.getForwardSpeedMs()} m/s`
    );
    assert.equal(car.getGearLabel(), 'R');
  } finally {
    car.dispose();
    pw.dispose();
  }
});

test('RaycastCar handbrake drift keeps front grip high, drops ONLY rear grip, and recovers smoothly', () => {
  const pw = createFlatTestWorld();
  const car = new RaycastCar({
    id: 'test_drift',
    manifest: VEHICLE_MANIFEST.supercar_458,
    physicsWorld: pw,
    headless: true,
    startSleeping: false,
  });

  try {
    car.setDriverPresent(true);
    car.resetToPose(0, 0, 0, 0);
    stepSim(pw, [{ car, input: { throttle: 1, brake: 0, steer: 0, handbrake: false } }], 1.1);
    const normalFront = car.vehicle.wheelInfos[0].frictionSlip;
    const normalRear = car.vehicle.wheelInfos[2].frictionSlip;
    assert.ok(normalFront >= normalRear, 'Front baseline grip should equal or exceed rear baseline grip');
    assert.ok(normalFront >= 3.0 && normalRear >= 2.7, `Baseline asphalt grip must stay planted (${normalFront}/${normalRear})`);

    stepSim(pw, [{ car, input: { throttle: 0.85, brake: 0, steer: -0.9, handbrake: true } }], 0.35);
    const driftFront = car.vehicle.wheelInfos[0].frictionSlip;
    const driftRear = car.vehicle.wheelInfos[2].frictionSlip;
    assert.equal(driftFront, normalFront, 'Front wheel grip must remain intact during handbrake drift');
    assert.ok(
      driftRear < normalRear * 0.52,
      `Rear frictionSlip must drop cleanly into drift range (${driftRear.toFixed(2)} vs ${normalRear.toFixed(2)})`
    );

    // Release handbrake & lift throttle -> rear grip must recover smoothly (not instantaneously in 1 frame!)
    stepSim(pw, [{ car, input: { throttle: 0, brake: 0, steer: 0, handbrake: false } }], 1 / 60);
    const oneFrameRecovery = car.vehicle.wheelInfos[2].frictionSlip;
    assert.ok(
      oneFrameRecovery < normalRear * 0.78,
      `Rear grip must recover smoothly over ~0.45s without 1-frame snap-whip (got ${oneFrameRecovery.toFixed(2)})`
    );

    stepSim(pw, [{ car, input: { throttle: 0, brake: 0, steer: 0, handbrake: false } }], 0.75);
    const settledRear = car.vehicle.wheelInfos[2].frictionSlip;
    assert.ok(
      settledRear > normalRear * 0.92,
      `Rear grip must smoothly return to baseline after exiting slide (got ${settledRear.toFixed(2)} vs ${normalRear.toFixed(2)})`
    );
  } finally {
    car.dispose();
    pw.dispose();
  }
});

test('RaycastCar-vs-RaycastCar 3D collision wakes parked car, fires impact callback, and transfers momentum', () => {
  const pw = createFlatTestWorld();
  let maxImpact = 0;

  const striker = new RaycastCar({
    id: 'striker',
    manifest: VEHICLE_MANIFEST.supercar_458,
    physicsWorld: pw,
    headless: true,
    startSleeping: false,
    onImpact: (ev) => {
      if (ev.impactVelocity > maxImpact) maxImpact = ev.impactVelocity;
    },
  });
  const target = new RaycastCar({
    id: 'parked_suv',
    manifest: VEHICLE_MANIFEST.urban_suv,
    physicsWorld: pw,
    headless: true,
    startSleeping: true,
  });

  try {
    striker.resetToPose(0, 0, 0, 0);
    target.resetToPose(0, 0, 14, 0);
    target.chassisBody.sleep();
    assert.equal(target.isSleeping(), true);

    stepSim(
      pw,
      [
        { car: striker, input: { throttle: 1, brake: 0, steer: 0 } },
        { car: target },
      ],
      2.2
    );

    assert.equal(target.isSleeping(), false, 'Parked SUV must wake up on collision');
    assert.ok(target.getPositionZ() > 14.4, `Parked SUV must be pushed forward, got z=${target.getPositionZ()}`);
    assert.ok(maxImpact > 2.0, `Expected real cannon-es impact velocity > 2.0 m/s, got ${maxImpact}`);
  } finally {
    striker.dispose();
    target.dispose();
    pw.dispose();
  }
});

test('RaycastCar launches off jump ramp into 3D flight, supports R upright auto-flip, and live applyConfig tuning', () => {
  const pw = createFlatTestWorld();
  pw.addJumpRamp({
    id: 'stunt_test_ramp',
    x: 0,
    z: 32,
    yaw: 0,
    width: 6.0,
    length: 10.5,
    peakHeight: 1.65,
    groundY: 0,
  });

  const car = new RaycastCar({
    id: 'stunt_ferrari',
    manifest: VEHICLE_MANIFEST.supercar_458,
    physicsWorld: pw,
    headless: true,
    startSleeping: false,
  });

  try {
    car.resetToPose(0, 0, 0, 0);
    let peakY = 0;
    let sawAirborne = false;

    const dt = 1 / 60;
    for (let s = 0; s < 240; s++) {
      car.applyControlInput(dt, { throttle: 1, brake: 0, steer: 0 });
      pw.step(dt);
      car.syncVisuals(dt);
      const y = car.getPositionY();
      if (y > peakY) peakY = y;
      if (car.vehicle.numWheelsOnGround === 0 && y > 0.65) {
        sawAirborne = true;
      }
    }

    assert.equal(sawAirborne, true, 'Car must go fully airborne off stunt jump ramp');
    assert.ok(peakY > 1.2, `Expected peak jump height > 1.2m, got ${peakY}`);

    // Test upside-down recovery via resetToPose (R key)
    car.chassisBody.quaternion.setFromAxisAngle(new CANNON.Vec3(0, 0, 1), Math.PI);
    car.resetToPose(10, 0, 10, 0);
    assert.ok(Math.abs(car.chassisBody.quaternion.z) < 0.01, 'resetToPose must flip car upright');
    assert.equal(car.getSpeedKmh(), 0, 'resetToPose must zero velocity');

    // Test live applyConfig updates cannon-es mass, suspensionStiffness, and rollInfluence
    const tuned = cloneVehicleConfig(car.config);
    tuned.mass = 1950;
    tuned.heaveStiffness = car.baseConfig.heaveStiffness * 1.4;
    tuned.lateralRollGain = car.baseConfig.lateralRollGain * 1.3;
    car.applyConfig(tuned);
    assert.equal(car.chassisBody.mass, 1950);
    assert.ok(
      car.vehicle.wheelInfos[0].suspensionStiffness >
        VEHICLE_MANIFEST.supercar_458.suspension.suspensionStiffness
    );
  } finally {
    car.dispose();
    pw.dispose();
  }
});

test('All 6 custom procedural fleet vehicles settle cleanly on 4 wheels in cannon-es', () => {
  const pw = createFlatTestWorld();
  const ids = ['supercar_458', 'sports_gt', 'city_sedan', 'urban_suv', 'cargo_van', 'metro_taxi'] as const;
  const cars: RaycastCar[] = [];
  try {
    ids.forEach((id, idx) => {
      const car = new RaycastCar({
        id: `fleet_${id}`,
        manifest: VEHICLE_MANIFEST[id],
        physicsWorld: pw,
        headless: true,
        startSleeping: false,
      });
      car.resetToPose(idx * 8, 0, 0, 0);
      cars.push(car);
    });

    stepSim(
      pw,
      cars.map((car) => ({ car })),
      0.8
    );

    for (const car of cars) {
      assert.equal(car.vehicle.numWheelsOnGround, 4, `${car.id} must settle on all 4 wheels`);
      assert.ok(
        Math.abs(car.getPositionY()) < 0.12,
        `${car.id} ground-aligned Y must be near 0 (got ${car.getPositionY()})`
      );
    }
  } finally {
    for (const car of cars) car.dispose();
    pw.dispose();
  }
});

test('RaycastCar supports GTA burnout wheelspin (W+S) and active handbrake drift with visible skid/smoke slip telemetry', () => {
  const pw = createFlatTestWorld();
  const car = new RaycastCar({
    id: 'test_drift_burnout',
    manifest: VEHICLE_MANIFEST.supercar_458,
    physicsWorld: pw,
    headless: true,
    startSleeping: false,
  });

  try {
    car.setDriverPresent(true);
    car.resetToPose(0, 0, 0, 0);
    stepSim(pw, [{ car }], 0.4);

    // 1. Stationary Burnout (W + S held together)
    stepSim(pw, [{ car, input: { throttle: 1, brake: 1, steer: 0, handbrake: false } }], 0.5);
    assert.equal(car.getIsBurnout(), true, 'Holding W+S from standstill must engage burnout mode');
    assert.ok(
      car.getWheelTelemetry()[2].slip >= 0.85 && car.getWheelTelemetry()[3].slip >= 0.85,
      `Rear wheels must report strong burnout slip for skidmarks & smoke (RL=${car.getWheelTelemetry()[2].slip.toFixed(2)})`
    );
    assert.ok(
      car.getSpeedKmh() < 15,
      `Front brakes must hold vehicle during stationary burnout (speed=${car.getSpeedKmh().toFixed(1)} km/h)`
    );

    // 2. High-speed GTA Handbrake Drift (accelerate then steer + handbrake + throttle)
    car.resetToPose(0, 0, 0, 0);
    stepSim(pw, [{ car, input: { throttle: 1, brake: 0, steer: 0, handbrake: false } }], 1.8);
    assert.ok(car.getSpeedKmh() > 45, 'Must build speed before initiating drift');

    let sawDriftState = false;
    let peakRearSlip = 0;
    const dt = 1 / 60;
    for (let s = 0; s < 65; s++) {
      car.applyControlInput(dt, { throttle: 0.9, brake: 0, steer: -0.95, handbrake: true });
      pw.step(dt);
      car.syncVisuals(dt);
      if (car.getIsDrifting()) sawDriftState = true;
      const rearSlip = Math.max(car.getWheelTelemetry()[2].slip, car.getWheelTelemetry()[3].slip);
      if (rearSlip > peakRearSlip) peakRearSlip = rearSlip;
    }

    assert.equal(sawDriftState, true, 'Handbrake cornering at speed must engage isDrifting');
    assert.ok(
      peakRearSlip >= 0.45,
      `Drift must emit strong rear slip telemetry for SkidmarkSystem & TireSmokeSystem (got ${peakRearSlip.toFixed(2)})`
    );
  } finally {
    car.dispose();
    pw.dispose();
  }
});

test('RaycastCar placeParkedFlush sleeps cleanly and collision wakes it with realistic impact roll', () => {
  const pw = createFlatTestWorld();
  const striker = new RaycastCar({
    id: 'park_striker',
    manifest: VEHICLE_MANIFEST.urban_suv,
    physicsWorld: pw,
    headless: true,
    startSleeping: false,
  });
  const parked = new RaycastCar({
    id: 'park_target',
    manifest: VEHICLE_MANIFEST.city_sedan,
    physicsWorld: pw,
    headless: true,
    startSleeping: true,
  });

  try {
    striker.setDriverPresent(true);
    striker.resetToPose(0, 0, 0, 0);
    parked.placeParkedFlush(0, 0, 15, 0, true);
    assert.equal(parked.isSleeping(), true, 'Parked car must sleep immediately');

    stepSim(
      pw,
      [
        { car: striker, input: { throttle: 1, brake: 0, steer: 0 } },
        { car: parked },
      ],
      2.2
    );

    assert.equal(parked.isSleeping(), false, 'Struck parked car must wake up on impact');
    assert.ok(
      parked.getPositionZ() > 16.0,
      `Struck parked car should release parking brake and roll forward on impact (z=${parked.getPositionZ().toFixed(2)})`
    );
  } finally {
    striker.dispose();
    parked.dispose();
    pw.dispose();
  }
});

test('RaycastCar at non-zero city world coordinates (x=39, z=400) stays planted on boarding impulse and cornering', () => {
  const pw = createFlatTestWorld();
  const car = new RaycastCar({
    id: 'city_origin_test',
    manifest: VEHICLE_MANIFEST.supercar_458,
    physicsWorld: pw,
    headless: true,
    startSleeping: false,
  });

  try {
    car.resetToPose(39.0, 0, 400.0, Math.PI * 0.5);
    stepSim(pw, [{ car }], 0.35);

    // Simulate player sitting down in the driver seat + door close impulse
    car.setDriverPresent(true);
    car.applySuspensionImpulse(-0.22, 0.025, 0.14);

    let maxAbsY = 0;
    let minUpY = 1;
    const up = new CANNON.Vec3();
    const dt = 1 / 60;
    for (let i = 0; i < 120; i++) {
      const input = i < 40 ? undefined : { throttle: 0.75, brake: 0, steer: 0.45, handbrake: false };
      car.applyControlInput(dt, input);
      pw.step(dt);
      car.syncVisuals(dt);
      maxAbsY = Math.max(maxAbsY, Math.abs(car.getPositionY()));
      up.set(0, 1, 0);
      car.chassisBody.quaternion.vmult(up, up);
      if (up.y < minUpY) minUpY = up.y;
    }

    assert.ok(
      maxAbsY < 0.25,
      `Car at (39, 400) must stay planted on road (max |y|=${maxAbsY.toFixed(3)}m)`
    );
    assert.ok(
      minUpY > 0.92,
      `Car at (39, 400) must not flip or launch on anti-roll torque (minUpY=${minUpY.toFixed(3)})`
    );
    assert.equal(car.vehicle.numWheelsOnGround, 4, 'All 4 wheels must remain firmly in contact');
  } finally {
    car.dispose();
    pw.dispose();
  }
});

test('RaycastCar anti-roll bars prevent flat-asphalt rollover during hard slalom and live presets reconfigure physics', () => {
  const pw = createFlatTestWorld();
  const suv = new RaycastCar({
    id: 'slalom_suv',
    manifest: VEHICLE_MANIFEST.urban_suv,
    physicsWorld: pw,
    headless: true,
    startSleeping: false,
  });

  try {
    suv.setDriverPresent(true);
    suv.resetToPose(0, 0, 0, 0);
    // Build highway speed then snap full left -> full right slalom
    stepSim(pw, [{ car: suv, input: { throttle: 1, brake: 0, steer: 0 } }], 2.2);
    assert.ok(suv.getSpeedKmh() > 55, `SUV should build speed before slalom, got ${suv.getSpeedKmh().toFixed(1)}`);

    let minUpY = 1;
    const up = new CANNON.Vec3();
    const dt = 1 / 60;
    for (let i = 0; i < 150; i++) {
      const steer = i < 50 ? -1 : i < 100 ? 1 : -1;
      suv.applyControlInput(dt, { throttle: 0.9, brake: 0, steer, handbrake: false });
      pw.step(dt);
      suv.syncVisuals(dt);
      up.set(0, 1, 0);
      suv.chassisBody.quaternion.vmult(up, up);
      if (up.y < minUpY) minUpY = up.y;
    }

    assert.ok(
      minUpY > 0.85,
      `Tall SUV must never roll over during aggressive flat-asphalt slalom (minUpY=${minUpY.toFixed(3)})`
    );

    // Verify switching between Drift Spec and Track presets live-reconfigures front/rear grip
    suv.applyConfig(VEHICLE_PRESETS.drift_king.config);
    const driftPresetRear = suv.vehicle.wheelInfos[2].frictionSlip;
    suv.applyConfig(VEHICLE_PRESETS.grip_racer.config);
    const trackPresetRear = suv.vehicle.wheelInfos[2].frictionSlip;
    assert.ok(
      trackPresetRear > driftPresetRear * 1.4,
      `Track preset must dramatically increase rear tire grip over Drift Spec (${trackPresetRear.toFixed(2)} vs ${driftPresetRear.toFixed(2)})`
    );
  } finally {
    suv.dispose();
    pw.dispose();
  }
});

test('RaycastCar accelerates cleanly in Reverse (S) and responds immediately to Gas (W) while in R with zero dead zone', () => {
  const pw = createFlatTestWorld();
  const car = new RaycastCar({
    id: 'test_reverse_r',
    manifest: VEHICLE_MANIFEST.supercar_458,
    physicsWorld: pw,
    headless: true,
  });
  try {
    car.resetToPose(0, 0, 0, 0);

    // 1. Reverse cleanly from standstill using S (brake=1)
    stepSim(pw, [{ car, input: { throttle: 0, brake: 1, steer: 0 } }], 1.4);
    assert.ok(
      car.getForwardSpeedMs() < -4.0,
      `Car should accelerate briskly in Reverse with S, got ${car.getForwardSpeedMs().toFixed(2)} m/s`
    );
    assert.equal(car.getGearLabel(), 'R', 'Gear HUD must read R while reversing');

    // 2. Press Gas (W, throttle=1) directly while moving backward in R -> must brake through 0 and accelerate forward into D1+
    stepSim(pw, [{ car, input: { throttle: 1, brake: 0, steer: 0 } }], 1.6);
    assert.ok(
      car.getForwardSpeedMs() > 8.0,
      `Pressing W while in R must brake smoothly and launch forward (got ${car.getForwardSpeedMs().toFixed(2)} m/s, gear=${car.getGearLabel()})`
    );
    assert.notEqual(car.getGearLabel(), 'R', 'Gear must leave R and enter D1+ when holding W');

    // 3. Specifically test the former -1.0..-0.5 m/s dead zone: rolling slowly backward at -0.8 m/s in R
    car.resetToPose(0, 0, 0, 0);
    car.chassisBody.velocity.set(0, 0, -0.8);
    stepSim(pw, [{ car, input: { throttle: 1, brake: 0, steer: 0 } }], 0.9);
    assert.ok(
      car.getForwardSpeedMs() > 5.0,
      `Pressing W from -0.8 m/s reverse creep must immediately accelerate forward (got ${car.getForwardSpeedMs().toFixed(2)} m/s)`
    );
  } finally {
    car.dispose();
    pw.dispose();
  }
});



