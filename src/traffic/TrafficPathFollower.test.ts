import assert from 'node:assert/strict';
import test from 'node:test';
import { NavigationGraph } from '../ai/NavigationGraph';
import { CollisionWorld } from '../physics/CollisionWorld';
import { DEFAULT_CITY_SEED, generateCityLayout } from '../world/CityLayout';
import {
  TRAFFIC_SIGNAL_LOOKAHEAD_M,
  TrafficPathFollower,
  type TrafficFollowerPose,
  buildTrafficGraphIndex,
  computeCurvatureSteerRad,
  computeRoadTargetSpeedKmh,
  isSpawnPointInForwardAntiPopCone,
} from './TrafficPathFollower';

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

test('buildTrafficGraphIndex classifies Highway, Downtown, Waterfront, and Residential lanes with smooth intersection branches', () => {
  const city = generateCityLayout(DEFAULT_CITY_SEED);
  const nav = new NavigationGraph(city);
  const index = buildTrafficGraphIndex(nav, city);

  assert.ok(index.spawnEdges.length > 100, `Expected >100 spawnable straight lanes, got ${index.spawnEdges.length}`);

  const zones = new Set(index.spawnEdges.map((e) => e.zone));
  assert.equal(zones.has('highway'), true, 'Must classify perimeter ring highway edges');
  assert.equal(zones.has('downtown'), true, 'Must classify downtown avenue edges');
  assert.equal(zones.has('residential'), true, 'Must classify residential street edges');

  let turnArcs = 0;
  for (const list of index.branchesFromStopNode) {
    for (const b of list) {
      if (b.turnType === 'left' || b.turnType === 'right') turnArcs++;
    }
  }
  assert.ok(turnArcs > 50, `Expected >50 precomputed Bezier turn arcs, got ${turnArcs}`);
});

test('TrafficPathFollower follows directed lanes and executes smooth Bezier 90-degree turns with zero yaw snap and auto turn signals', () => {
  const city = generateCityLayout(DEFAULT_CITY_SEED);
  const nav = new NavigationGraph(city);
  const col = new CollisionWorld(city);
  const index = buildTrafficGraphIndex(nav, city);

  // Pick a downtown/residential straight edge that feeds into an intersection with turn options
  const startEdge = index.spawnEdges.find((e) => {
    if (e.isHighway) return false;
    const stopIdx = index.nodeIdToIndex.get(e.toNode.id);
    if (stopIdx === undefined) return false;
    const branches = index.branchesFromStopNode[stopIdx];
    return branches.some((b) => b.turnType === 'left' || b.turnType === 'right');
  });
  assert.ok(startEdge, 'Should find a straight street feeding a multi-branch intersection');

  // Run several seeds until one naturally takes a turn so we verify Bezier continuity, slowdown & blinkers
  let observedTurn = false;
  let observedPreTurnBlinker = false;
  let observedSteer = false;
  let maxSingleFrameYawJump = 0;
  let minTurnSpeedKmh = Infinity;

  for (let seed = 10; seed <= 40 && !observedTurn; seed++) {
    const follower = new TrafficPathFollower(index, col, seed);
    follower.configureVehicle(2.78, 0.54, 1.0);
    follower.resetOnSpawnEdge(startEdge.index, 0.15, 0.9, 1.0);

    const pose = createPoseScratch();
    let prevYaw = Math.atan2(startEdge.dirX, startEdge.dirZ);

    for (let step = 0; step < 650; step++) {
      const alive = follower.update(1 / 60, pose);
      assert.equal(alive, true, 'Follower must seamlessly transition across intersections without dead-ends');
      assert.ok(Math.abs(pose.y) < 0.05, `Traffic car Y must sit flush on asphalt (got ${pose.y})`);

      let dy = pose.yaw - prevYaw;
      while (dy > Math.PI) dy -= Math.PI * 2;
      while (dy < -Math.PI) dy += Math.PI * 2;
      if (Math.abs(dy) > maxSingleFrameYawJump) {
        maxSingleFrameYawJump = Math.abs(dy);
      }
      prevYaw = pose.yaw;

      if (!pose.isInTurn && pose.distanceToStopLine <= TRAFFIC_SIGNAL_LOOKAHEAD_M && pose.turnSignal !== 'off') {
        observedPreTurnBlinker = true;
      }
      if (pose.isInTurn) {
        observedTurn = true;
        const kmh = pose.speedMs * 3.6;
        if (kmh < minTurnSpeedKmh) minTurnSpeedKmh = kmh;
        if (Math.abs(pose.steerRad) > 0.08) observedSteer = true;
      }
    }
  }

  assert.equal(observedTurn, true, 'Follower must naturally navigate intersection turns');
  assert.equal(observedPreTurnBlinker, true, 'Turn signal must activate <=18m before intersection turns');
  assert.equal(observedSteer, true, 'Front wheels must realistically steer along Bezier turn curvature');
  assert.ok(
    maxSingleFrameYawJump < 0.08,
    `Yaw must never snap 90 deg at corners (max single-frame yaw delta = ${maxSingleFrameYawJump.toFixed(4)} rad)`
  );
  assert.ok(
    minTurnSpeedKmh >= 18 && minTurnSpeedKmh <= 32,
    `Car must slow smoothly to ~22-28 km/h for 90-degree turns (got min ${minTurnSpeedKmh.toFixed(1)} km/h)`
  );
});

test('TrafficPathFollower honors road-type speed limits and Step 22/23 stop/speed-limit hooks', () => {
  assert.ok(computeRoadTargetSpeedKmh('highway', 1.0) >= 85 && computeRoadTargetSpeedKmh('highway', 1.0) <= 110);
  assert.ok(computeRoadTargetSpeedKmh('downtown', 1.0) >= 45 && computeRoadTargetSpeedKmh('downtown', 1.0) <= 58);
  assert.ok(computeRoadTargetSpeedKmh('residential', 1.0) >= 34 && computeRoadTargetSpeedKmh('residential', 1.0) <= 44);

  const city = generateCityLayout(DEFAULT_CITY_SEED);
  const nav = new NavigationGraph(city);
  const index = buildTrafficGraphIndex(nav, city);
  const highwayEdge = index.spawnEdges.find((e) => e.isHighway);
  assert.ok(highwayEdge, 'Highway edge must exist');

  const follower = new TrafficPathFollower(index, null, 77);
  follower.resetOnSpawnEdge(highwayEdge.index, 0.1, 0.85, 1.0);

  const pose = createPoseScratch();
  // Test externalSpeedLimit (Step 22 spacing / jam matching)
  follower.externalSpeedLimit = 6.0; // 21.6 km/h
  for (let i = 0; i < 180; i++) {
    follower.update(1 / 60, pose);
  }
  assert.ok(
    pose.speedMs <= 6.25,
    `externalSpeedLimit must cap cruising speed smoothly (got ${pose.speedMs.toFixed(2)} m/s)`
  );

  // Test stopAtDistance (Step 23 traffic light red stop line)
  follower.externalSpeedLimit = null;
  follower.stopAtDistance(8.0);
  for (let i = 0; i < 240; i++) {
    follower.update(1 / 60, pose);
  }
  assert.ok(pose.speedMs < 0.15, `stopAtDistance must bring traffic car to a smooth stop (got ${pose.speedMs.toFixed(2)} m/s)`);
});

test('computeCurvatureSteerRad sign matches Three.js +Y left turn convention and anti-pop-in cone rejects forward spawns', () => {
  // Moving +Z (dx=0, dz=10), curving left toward +X (ddx=+5, ddz=0) -> positive left steer
  const leftSteer = computeCurvatureSteerRad(0, 10, 5, 0, 2.8);
  assert.ok(leftSteer > 0.05, `Left curve must yield positive steerRad, got ${leftSteer}`);

  // Moving +Z (dx=0, dz=10), curving right toward -X (ddx=-5, ddz=0) -> negative right steer
  const rightSteer = computeCurvatureSteerRad(0, 10, -5, 0, 2.8);
  assert.ok(rightSteer < -0.05, `Right curve must yield negative steerRad, got ${rightSteer}`);

  // Forward cone anti-pop-in check (camera at origin looking +Z)
  assert.equal(
    isSpawnPointInForwardAntiPopCone(0, 0, 0, 1, 0, 75, 95),
    true,
    'Spawn 75m directly ahead of camera must be rejected (<95m)'
  );
  assert.equal(
    isSpawnPointInForwardAntiPopCone(0, 0, 0, 1, 0, -75, 95),
    false,
    'Spawn 75m behind camera must be allowed'
  );
  assert.equal(
    isSpawnPointInForwardAntiPopCone(0, 0, 0, 1, 0, 120, 95),
    false,
    'Spawn 120m ahead of camera (beyond 95m cone) must be allowed'
  );
});
