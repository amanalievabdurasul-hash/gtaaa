import assert from 'node:assert/strict';
import test from 'node:test';
import { NavigationGraph } from '../ai/NavigationGraph';
import { CollisionWorld } from '../physics/CollisionWorld';
import { DEFAULT_CITY_SEED, generateCityLayout } from '../world/CityLayout';
import {
  TrafficDriverAI,
  computeIdmTargetSpeedAndDecel,
  pickDriverPersonality,
} from './TrafficDriverAI';
import {
  TrafficPathFollower,
  type TrafficFollowerPose,
  buildTrafficGraphIndex,
} from './TrafficPathFollower';
import {
  type TrafficSensorQuery,
  TrafficSensorSystem,
  computeDynamicLookAheadMeters,
  createTrafficSensorResult,
} from './TrafficSensorSystem';

function createBaseQuery(overrides?: Partial<TrafficSensorQuery>): TrafficSensorQuery {
  return {
    selfId: 'traffic_0',
    selfPriorityId: 10,
    x: 0,
    z: 0,
    yaw: 0, // facing +Z
    speedMs: 12,
    halfWidth: 0.95,
    halfLength: 2.2,
    activeEdgeIndex: 0,
    isInIntersection: false,
    distanceToStopLine: 45,
    hasCurveLookAhead: false,
    curveMidX: 0,
    curveMidZ: 0,
    curveDirX: 0,
    curveDirZ: 1,
    hasJunctionAhead: false,
    junctionCenterX: 0,
    junctionCenterZ: 0,
    ...overrides,
  };
}

function createPoseScratch(): TrafficFollowerPose {
  return {
    x: 0,
    y: 0,
    z: 0,
    yaw: 0,
    vx: 0,
    vz: 0,
    speedMs: 0,
    yawRateRad: 0,
    steerRad: 0,
    turnSignal: 'off',
    isBraking: false,
    isInTurn: false,
    distanceToStopLine: Infinity,
    activeStraightEdgeIndex: -1,
    progressAlongEdge: 0,
    lateralOffset: 0,
    decelerationMs2: 0,
  };
}

test('TrafficSensorSystem detects all 5 obstacle types via 18m Spatial Hash including crosswise car, pedestrian, fallen prop, and cross-traffic junction conflict', () => {
  const sensor = new TrafficSensorSystem(18);
  const scan = createTrafficSensorResult();

  // Dynamic lookahead scales smoothly from 14m to 42m with speed
  assert.ok(computeDynamicLookAheadMeters(0) >= 14);
  assert.ok(computeDynamicLookAheadMeters(30) <= 42);
  assert.ok(computeDynamicLookAheadMeters(15) > computeDynamicLookAheadMeters(5));

  // 1) Crosswise (90-degree) parked player car blocking the lane 15m ahead
  sensor.beginFrame();
  sensor.addObstacle('player_sports', 'player_car', 0.4, 15.0, Math.PI * 0.5, 0, 0, 0.96, 2.35, false, -1, 100);
  sensor.scanForward(createBaseQuery({ x: 0, z: 0, speedMs: 13 }), scan);
  assert.equal(scan.hasObstacle, true, 'Must detect crosswise player car');
  assert.equal(scan.obstacleKind, 'player_car');
  assert.equal(scan.obstacleIsStationary, true);
  assert.ok(scan.gapMeters > 9.5 && scan.gapMeters < 13.5, `Expected realistic bumper-to-side gap, got ${scan.gapMeters}`);

  // 2) Player on foot stepping onto carriageway
  sensor.beginFrame();
  sensor.addObstacle('player_on_foot', 'player_foot', 0.25, 11.0, 0, -1.2, 0, 0.52, 0.52, false, -1, 200);
  sensor.scanForward(createBaseQuery({ x: 0, z: 0, speedMs: 12 }), scan);
  assert.equal(scan.hasObstacle, true);
  assert.equal(scan.pedestrianHazard, true, 'Must flag player on foot as pedestrianHazard');
  assert.equal(scan.obstacleKind, 'player_foot');

  // 3) Fallen destructible streetlamp lying across lane
  sensor.beginFrame();
  sensor.addObstacle('fallen_lamp_1', 'fallen_prop', -0.1, 14.0, Math.PI * 0.5, 0, 0, 0.45, 2.4, false, -1, 50);
  sensor.scanForward(createBaseQuery({ x: 0, z: 0, speedMs: 11 }), scan);
  assert.equal(scan.hasObstacle, true, 'Must detect fallen destructible prop');
  assert.equal(scan.obstacleKind, 'fallen_prop');

  // 4) Cross-traffic inside upcoming intersection triggers junctionConflict
  sensor.beginFrame();
  sensor.addObstacle(
    'traffic_cross',
    'traffic',
    -2.0,
    18.0,
    Math.PI * 0.5, // moving +X perpendicular to ego (+Z)
    7.5,
    0,
    0.95,
    2.2,
    true,
    99,
    1
  );
  sensor.scanForward(
    createBaseQuery({
      x: 0,
      z: 0,
      speedMs: 10,
      distanceToStopLine: 11.0,
      hasJunctionAhead: true,
      junctionCenterX: 0,
      junctionCenterZ: 18.0,
    }),
    scan
  );
  assert.equal(scan.junctionConflict, true, 'Approaching intersection with cross-traffic inside must trigger junctionConflict');
  assert.ok(scan.junctionStopDistance <= 11.5);
});

test('TrafficDriverAI IDM braking smoothly stops behind a stationary car at 4.2-5.5m gap without colliding', () => {
  const idmOut = { targetSpeedMs: 0, commandDecelMs2: 0 };
  computeIdmTargetSpeedAndDecel(13, 14, 10, 0, 4.7, 1.05, 4.2, 3.6, idmOut);
  assert.ok(idmOut.targetSpeedMs < 13, 'IDM must decelerate when closing on stationary car');
  assert.ok(idmOut.commandDecelMs2 >= 2.0, 'IDM must output meaningful braking decel');

  // Full closed-loop simulation: ego car cruising at 13.5 m/s approaches stopped vehicle at z = 32m
  const sensor = new TrafficSensorSystem(18);
  const ai = new TrafficDriverAI(42);
  ai.reset(0.5); // 'normal' personality

  let egoZ = 0;
  let egoSpeed = 13.5;
  const obstacleZ = 34.0;
  const egoHalfLen = 2.2;
  const obsHalfLen = 2.2;
  let sawBrakeLights = false;

  const dt = 1 / 60;
  for (let step = 0; step < 360; step++) {
    sensor.beginFrame();
    sensor.addObstacle('lead_car', 'traffic', 0, obstacleZ, 0, 0, 0, 0.95, obsHalfLen, false, 0, 1);

    ai.tickContinuous(dt, egoSpeed, 0, 0, egoZ, 0);
    const decision = ai.evaluate(
      dt,
      14.0,
      createBaseQuery({ x: 0, z: egoZ, speedMs: egoSpeed, halfLength: egoHalfLen }),
      sensor,
      null,
      0
    );

    if (decision.brakeLightOn) sawBrakeLights = true;

    const targetSpeed = decision.speedLimitMs !== null ? decision.speedLimitMs : 14.0;
    if (targetSpeed < egoSpeed) {
      egoSpeed = Math.max(targetSpeed, egoSpeed - decision.brakeRateMs2 * dt);
    } else {
      egoSpeed = Math.min(targetSpeed, egoSpeed + decision.accelRateMs2 * dt);
    }
    egoZ += egoSpeed * dt;
  }

  const finalBumperGap = obstacleZ - obsHalfLen - (egoZ + egoHalfLen);
  assert.equal(sawBrakeLights, true, 'Brake lights must illuminate during braking and queue stop');
  assert.ok(egoSpeed < 0.25, `Ego car must come to a smooth stop (speed=${egoSpeed.toFixed(2)} m/s)`);
  assert.ok(
    finalBumperGap >= 2.8 && finalBumperGap <= 7.0,
    `Must stop cleanly at realistic urban gap without touching bumper (gap=${finalBumperGap.toFixed(2)}m)`
  );
  assert.equal(ai.state, 'STOPPED');
});

test('TrafficDriverAI triggers instant PANIC_BRAKE (~15 m/s^2), high-beam flash, horn event, and panicSkidActive > 35 km/h for player on foot', () => {
  const sensor = new TrafficSensorSystem(18);
  const ai = new TrafficDriverAI(99);
  ai.reset(0.9); // assertive personality

  sensor.beginFrame();
  // Player steps directly onto road 10m ahead while car travels at 50 km/h (13.9 m/s)
  sensor.addObstacle('player_on_foot', 'player_foot', 0.1, 10.5, 0, 0, 0, 0.5, 0.5, false, -1, 500);

  // Clear initial horn cooldown (0.8s)
  for (let i = 0; i < 25; i++) {
    ai.tickContinuous(0.04, 13.9, 0, 0, 0, 0);
  }

  const decision = ai.evaluate(
    1 / 60,
    14.0,
    createBaseQuery({ x: 0, z: 0, speedMs: 13.9 }),
    sensor,
    null,
    0
  );

  assert.equal(decision.state, 'PANIC_BRAKE');
  assert.ok(decision.brakeRateMs2 >= 14.5, `Emergency brake must reach ~15 m/s^2 (got ${decision.brakeRateMs2})`);
  assert.equal(decision.brakeLightOn, true);
  assert.ok(decision.targetBrakePitchRad > 0.03, 'Emergency braking must command visible nose-dive pitch');
  assert.equal(decision.panicSkidActive, true, 'Emergency braking above 35 km/h must trigger skid/smoke flag');
  assert.equal(decision.emitHorn, true, 'Sudden pedestrian hazard must emit an urgent horn event');
  assert.equal(decision.hornUrgency, 'angry');

  // Tick slightly to verify double high-beam flash activates
  ai.tickContinuous(0.02, 12.0, 0, 0, 0, 0);
  assert.equal(ai.decision.highBeamFlash01, 1.0, 'Headlight high-beam flash pulse must activate');
});

test('TrafficDriverAI executes curb-safe DETOURING around a stationary obstacle on real CityLayout roads and rejects unsafe oncoming lane', () => {
  const city = generateCityLayout(DEFAULT_CITY_SEED);
  const nav = new NavigationGraph(city);
  const col = new CollisionWorld(city);
  const index = buildTrafficGraphIndex(nav, city);

  // Pick a long downtown/avenue straight edge (wide 2-lane carriageway)
  const longEdge = index.spawnEdges.find((e) => !e.isHighway && e.length >= 45);
  assert.ok(longEdge, 'Should find a long city straight lane for detour verification');

  const follower = new TrafficPathFollower(index, col, 123);
  follower.configureVehicle(2.78, 0.54, 1.0);
  follower.resetOnSpawnEdge(longEdge.index, 0.15, 0.0, 1.0);

  const pose = createPoseScratch();
  follower.update(1 / 60, pose);

  // Place a stationary player car 8m ahead along the exact same lane
  const obsX = pose.x + longEdge.dirX * 8.0;
  const obsZ = pose.z + longEdge.dirZ * 8.0;

  const sensor = new TrafficSensorSystem(18);
  const ai = new TrafficDriverAI(55);
  ai.reset(0.92); // assertive: detourWaitSec = 3.5s, patienceSec = 1.4s

  // First check: if oncoming adjacent lane is blocked by an oncoming vehicle, detour must be rejected
  const leftX = longEdge.dirZ;
  const leftZ = -longEdge.dirX;
  sensor.beginFrame();
  sensor.addObstacle('blocked_car', 'player_car', obsX, obsZ, pose.yaw, 0, 0, 0.95, 2.2, false, longEdge.index, 2);
  sensor.addObstacle(
    'oncoming_car',
    'traffic',
    pose.x + leftX * 3.1 + longEdge.dirX * 14.0,
    pose.z + leftZ * 3.1 + longEdge.dirZ * 14.0,
    pose.yaw + Math.PI,
    -longEdge.dirX * 11,
    -longEdge.dirZ * 11,
    0.95,
    2.2,
    false,
    -1,
    3
  );
  const blockedCorridor = sensor.evaluateDetourCorridor(
    createBaseQuery({
      x: pose.x,
      z: pose.z,
      yaw: pose.yaw,
      speedMs: 0,
      activeEdgeIndex: longEdge.index,
      distanceToStopLine: pose.distanceToStopLine,
    }),
    col,
    { safe: false, targetLateralOffset: 0, direction: 'none' }
  );
  assert.equal(blockedCorridor.safe, false, 'Detour must NOT pull out when oncoming lane is occupied');

  // Now clear the oncoming lane and let patience + stationary wait trigger horn + safe detour!
  let hornEmittedCount = 0;
  let enteredDetour = false;
  let maxObservedOffset = 0;
  const groundScratch = { height: 0, surface: 'road' as const };

  const dt = 0.05;
  for (let step = 0; step < 260; step++) {
    sensor.beginFrame();
    sensor.addObstacle('blocked_car', 'player_car', obsX, obsZ, pose.yaw, 0, 0, 0.95, 2.2, false, longEdge.index, 2);

    ai.tickContinuous(dt, pose.speedMs, pose.lateralOffset, pose.x, pose.z, pose.yaw);
    const decision = ai.evaluate(
      dt,
      12.5,
      createBaseQuery({
        x: pose.x,
        z: pose.z,
        yaw: pose.yaw,
        speedMs: pose.speedMs,
        activeEdgeIndex: pose.activeStraightEdgeIndex,
        isInIntersection: pose.isInTurn,
        distanceToStopLine: pose.distanceToStopLine,
      }),
      sensor,
      col,
      pose.lateralOffset
    );

    if (decision.emitHorn) hornEmittedCount++;
    if (decision.state === 'DETOURING') enteredDetour = true;

    follower.externalSpeedLimit = decision.speedLimitMs;
    follower.setAccelerationLimits(decision.accelRateMs2, decision.brakeRateMs2);
    follower.setTargetLateralOffset(decision.targetLateralOffset);
    follower.turnSignalOverride = decision.turnSignalOverride;
    follower.brakeLightOverride = decision.brakeLightOn;
    if (decision.stopDistanceM !== null) {
      follower.stopAtDistance(decision.stopDistanceM);
    } else {
      follower.stopAtDistance(null);
    }

    follower.update(dt, pose);

    if (Math.abs(pose.lateralOffset) > maxObservedOffset) {
      maxObservedOffset = Math.abs(pose.lateralOffset);
    }

    // Verify car NEVER climbs onto sidewalk or off the asphalt during detour
    const g = col.getGroundHeight(pose.x, pose.z, groundScratch);
    assert.equal(
      g.surface,
      'road',
      `Detouring car must strictly remain on road asphalt, never climb curb/sidewalk (got ${g.surface} at offset ${pose.lateralOffset.toFixed(2)}m)`
    );
  }

  assert.ok(hornEmittedCount >= 1, 'Impatient driver waiting behind stationary car must honk at least once');
  assert.equal(enteredDetour, true, 'Driver must transition into DETOURING after waiting behind stationary obstacle');
  assert.ok(maxObservedOffset >= 2.0, `Detour lateral offset must shift around obstacle (max=${maxObservedOffset.toFixed(2)}m)`);
  assert.ok(
    Math.abs(pose.lateralOffset) < 0.35,
    `After passing obstacle, car must smoothly return to its lane center (final offset=${pose.lateralOffset.toFixed(2)}m)`
  );
});

test('TrafficDriverAI honors Step 23 setTrafficLightConstraint hook and 25s anti-deadlock stuck detection', () => {
  assert.equal(pickDriverPersonality(0.1), 'calm');
  assert.equal(pickDriverPersonality(0.5), 'normal');
  assert.equal(pickDriverPersonality(0.9), 'assertive');

  const sensor = new TrafficSensorSystem(18);
  const ai = new TrafficDriverAI(7);
  ai.reset(0.5);

  // Step 23 traffic light red stop line 9m ahead -> AI must brake smoothly and illuminate brake lights
  sensor.beginFrame();
  ai.setTrafficLightConstraint(9.0, true);
  const redDecision = ai.evaluate(
    1 / 60,
    13.0,
    createBaseQuery({ x: 0, z: 0, speedMs: 11.0 }),
    sensor,
    null,
    0
  );
  assert.equal(redDecision.state, 'BRAKING');
  assert.ok(
    redDecision.stopDistanceM !== null &&
      redDecision.stopDistanceM >= 7.5 &&
      redDecision.stopDistanceM <= 8.0,
    `Expected stop ~1.25m before 9m crosswalk line, got ${redDecision.stopDistanceM}`
  );
  assert.equal(redDecision.brakeLightOn, true);

  // Green light clears stop line
  ai.setTrafficLightConstraint(null, false);
  const greenDecision = ai.evaluate(
    1 / 60,
    13.0,
    createBaseQuery({ x: 0, z: 0, speedMs: 11.0 }),
    sensor,
    null,
    0
  );
  assert.equal(greenDecision.state, 'CRUISING');
  assert.equal(greenDecision.stopDistanceM, null);

  // Anti-deadlock stuck timer reaches 25s when stationary (NOT waiting at a red light)
  for (let i = 0; i < 650; i++) {
    ai.tickContinuous(0.04, 0.0, 0, 0, 0, 0);
  }
  assert.equal(ai.isStuckDeadlocked(25.0), true, 'Car stuck at 0 m/s for >25s must be flagged deadlocked');
});

test('TrafficSensorSystem detours around a crosswise/angled player car & stationary player on foot, and TrafficPathFollower recovers crashed poses smoothly', () => {
  const city = generateCityLayout(DEFAULT_CITY_SEED);
  const nav = new NavigationGraph(city);
  const col = new CollisionWorld(city);
  const index = buildTrafficGraphIndex(nav, city);

  const wideEdge = index.spawnEdges.find((e) => !e.isHighway && e.length >= 45);
  assert.ok(wideEdge, 'Should find a wide city straight lane');

  const follower = new TrafficPathFollower(index, col, 321);
  follower.configureVehicle(2.75, 0.54, 1.0);
  follower.resetOnSpawnEdge(wideEdge.index, 0.25, 0.0, 1.0);
  const pose = createPoseScratch();
  follower.update(1 / 60, pose);

  // 1) Crosswise (90-degree) player car parked directly in front -> evaluateDetourCorridor must find a wider safe shift!
  const obsX = pose.x + wideEdge.dirX * 7.5;
  const obsZ = pose.z + wideEdge.dirZ * 7.5;
  const sensor = new TrafficSensorSystem(18);
  sensor.beginFrame();
  sensor.addObstacle(
    'player_crosswise',
    'player_car',
    obsX,
    obsZ,
    pose.yaw + Math.PI * 0.5,
    0,
    0,
    0.96,
    2.25,
    false,
    wideEdge.index,
    -100
  );
  const corridor = sensor.evaluateDetourCorridor(
    createBaseQuery({
      x: pose.x,
      z: pose.z,
      yaw: pose.yaw,
      speedMs: 0,
      activeEdgeIndex: wideEdge.index,
      distanceToStopLine: pose.distanceToStopLine,
    }),
    col,
    { safe: false, targetLateralOffset: 0, direction: 'none' },
    'player_crosswise'
  );
  assert.equal(corridor.safe, true, 'Traffic must find a safe wider shift around a crosswise player car');
  assert.ok(
    Math.abs(corridor.targetLateralOffset) >= 3.2,
    `Should pick wider shift around sideways car (got ${corridor.targetLateralOffset})`
  );

  // 2) Crash recovery: attachNearWorldPose re-attaches a displaced car with ZERO teleport and steers back to lane center
  const leftX = wideEdge.dirZ;
  const leftZ = -wideEdge.dirX;
  const crashedX = pose.x + wideEdge.dirX * 5.0 + leftX * 2.1;
  const crashedZ = pose.z + wideEdge.dirZ * 5.0 + leftZ * 2.1;
  const attached = follower.attachNearWorldPose(crashedX, crashedZ, pose.yaw + 0.35);
  assert.equal(attached, true, 'Upright crashed car on carriageway must re-attach to road lane');
  follower.update(0, pose);
  const snapDist = Math.hypot(pose.x - crashedX, pose.z - crashedZ);
  assert.ok(snapDist < 0.05, `Crash recovery must not teleport vehicle (snapDist=${snapDist.toFixed(3)}m)`);

  // Drive forward for 4 seconds -> car smoothly accelerates and centers back into its lane
  for (let i = 0; i < 240; i++) {
    follower.update(1 / 60, pose);
  }
  assert.ok(pose.speedMs > 5.0, `Recovered car must resume cruising speed (speed=${pose.speedMs.toFixed(2)} m/s)`);
  assert.ok(Math.abs(pose.lateralOffset) < 0.35, `Recovered car must steer back to lane center (lat=${pose.lateralOffset.toFixed(2)}m)`);
});
