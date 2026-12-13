import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { NavigationGraph } from '../ai/NavigationGraph';
import { CollisionWorld } from '../physics/CollisionWorld';
import { DestructibleManager } from '../physics/DestructibleManager';
import { PhysicsWorld } from '../physics/PhysicsWorld';
import { DEFAULT_CITY_SEED, generateCityLayout } from '../world/CityLayout';
import { CityPropsBuilder } from '../world/CityPropsBuilder';
import { TrafficDriverAI } from './TrafficDriverAI';
import {
  TrafficLightSystem,
  createTrafficEdgeSignalQuery,
  getAxisSignalForPhase,
} from './TrafficLightSystem';
import { TrafficLightVisuals } from './TrafficLightVisuals';
import { buildTrafficGraphIndex } from './TrafficPathFollower';
import { TrafficSensorSystem, type TrafficSensorQuery } from './TrafficSensorSystem';

function makeQuery(overrides?: Partial<TrafficSensorQuery>): TrafficSensorQuery {
  return {
    selfId: 'traffic_sig_0',
    selfPriorityId: 5,
    x: 0,
    z: 0,
    yaw: 0,
    speedMs: 12,
    halfWidth: 0.95,
    halfLength: 2.2,
    activeEdgeIndex: 0,
    isInIntersection: false,
    distanceToStopLine: 25,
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

test('TrafficLightSystem runs safe 6-phase cycle with Green Wave offsets, zero simultaneous greens, and Step 24 pedestrian API', () => {
  const city = generateCityLayout(DEFAULT_CITY_SEED);
  const nav = new NavigationGraph(city);
  const scene = new THREE.Scene();
  const props = new CityPropsBuilder(scene, city, nav, { isMobile: true });
  const graphIndex = buildTrafficGraphIndex(nav, city);

  assert.ok(props.trafficLightPoles.length >= 16, 'City should have multiple signalized traffic light poles');

  const system = new TrafficLightSystem(city, props.trafficLightPoles, graphIndex);
  assert.ok(system.intersections.length >= 4, 'Should register multiple signalized intersections');
  assert.ok(system.stopLineDebugSegments.length >= 8, 'Should build stop-line debug segments');

  // Verify Green Wave staggering: intersections must NOT all share identical phase & timer at t=0
  const phaseTimerSignatures = new Set(
    system.intersections.map((ctrl) => `${ctrl.phase}:${Math.round(ctrl.phaseTimer)}`)
  );
  assert.ok(
    phaseTimerSignatures.size >= 3,
    `Green Wave must stagger phases across city grid (unique signatures=${phaseTimerSignatures.size})`
  );

  // Force intersection[0] to NS_GREEN t=0 and step through an entire full cycle checking all 6 phases
  const target = system.intersections[0];
  system.forceIntersectionPhase(target.id, 'NS_GREEN', 0);

  const visitedPhases: string[] = [target.phase];
  let sawAllRedClearance = false;

  for (let step = 0; step < 500; step++) {
    system.update(0.1);
    const ns = getAxisSignalForPhase(target.phase, 'NS');
    const ew = getAxisSignalForPhase(target.phase, 'EW');

    // SAFETY INVARIANT: NS and EW can NEVER be GREEN (or YELLOW) simultaneously!
    assert.ok(
      !(ns === 'GREEN' && ew === 'GREEN'),
      `Collision hazard: simultaneous GREEN on NS and EW in phase ${target.phase}`
    );
    assert.ok(
      !((ns === 'GREEN' || ns === 'YELLOW') && (ew === 'GREEN' || ew === 'YELLOW')),
      `Collision hazard: conflicting active phases NS=${ns}, EW=${ew}`
    );

    if (ns === 'RED' && ew === 'RED') {
      sawAllRedClearance = true;
    }
    if (visitedPhases[visitedPhases.length - 1] !== target.phase) {
      visitedPhases.push(target.phase);
    }
  }

  assert.equal(sawAllRedClearance, true, 'Cycle must include ALL_RED clearance interval');
  const expectedSequence = [
    'NS_GREEN',
    'NS_YELLOW',
    'ALL_RED_1',
    'EW_GREEN',
    'EW_YELLOW',
    'ALL_RED_2',
    'NS_GREEN',
  ];
  assert.deepEqual(
    visitedPhases.slice(0, expectedSequence.length),
    expectedSequence,
    `Unexpected phase order: ${visitedPhases.join(' -> ')}`
  );

  // Step 24 Pedestrian Crossing API: true ONLY when parallel axis is GREEN with > 3.5s left
  system.forceIntersectionPhase(target.id, 'NS_GREEN', 1.0); // > 12s left
  assert.equal(system.canPedestrianCross(target.id, 'NS'), true);
  assert.equal(system.canPedestrianCross(target.id, 'EW'), false);

  system.forceIntersectionPhase(target.id, 'NS_GREEN', target.nsGreenSec - 2.0); // only 2.0s left!
  assert.equal(system.canPedestrianCross(target.id, 'NS'), false, 'Must block crossing with <= 3.5s left');

  system.forceIntersectionPhase(target.id, 'ALL_RED_1', 0.2);
  assert.equal(system.canPedestrianCross(target.id, 'NS'), false);
  assert.equal(system.canPedestrianCross(target.id, 'EW'), false);

  // Verify O(1) edge lookup returns valid signal
  const queryOut = createTrafficEdgeSignalQuery();
  let foundSignalizedEdge = false;
  for (let i = 0; i < graphIndex.spawnEdges.length; i++) {
    system.getSignalForEdgeIndex(i, queryOut);
    if (queryOut.state !== 'NONE' && queryOut.intersectionId !== null) {
      foundSignalizedEdge = true;
      break;
    }
  }
  assert.equal(foundSignalizedEdge, true, 'Signalized road edges must map to intersection controllers');

  system.dispose();
  props.dispose();
});

test('TrafficDriverAI obeys RED stop-line without honking, YELLOW dilemma zone, point of no return, RED->GREEN wave launch, and broken signal caution', () => {
  const sensor = new TrafficSensorSystem(18);
  const ai = new TrafficDriverAI(202623);
  ai.reset(0.5); // normal personality

  // 1) RED light 15m ahead: brakes to stop ~1.25m before crosswalk, ZERO honking while waiting!
  sensor.beginFrame();
  ai.setTrafficLightConstraint(15.0, true, 'RED', false);
  const decApproach = ai.evaluate(0.05, 14.0, makeQuery({ speedMs: 11.0 }), sensor, null, 0);
  assert.equal(decApproach.state, 'BRAKING');
  assert.ok(
    decApproach.stopDistanceM !== null && Math.abs(decApproach.stopDistanceM - 13.75) < 0.05,
    `Should target stop 1.25m before crosswalk (got ${decApproach.stopDistanceM})`
  );
  assert.equal(decApproach.brakeLightOn, true);

  // Simulate waiting patiently at red light for 10s (even with another car stopped ahead in queue):
  // MUST NOT honk and MUST NOT accumulate deadlock stuckTimer!
  let emittedHornAtRed = false;
  for (let i = 0; i < 200; i++) {
    sensor.beginFrame();
    sensor.addObstacle('lead_at_red', 'traffic', 0, 7.2, 0, 0, 0, 0.95, 2.2, false, 0, 1);
    ai.setTrafficLightConstraint(1.4, true, 'RED', false);
    ai.tickContinuous(0.05, 0.0, 0, 0, 0, 0);
    const d = ai.evaluate(0.05, 14.0, makeQuery({ speedMs: 0.0 }), sensor, null, 0);
    if (d.emitHorn) emittedHornAtRed = true;
  }
  assert.equal(emittedHornAtRed, false, 'Driver waiting in a working red-light queue must NEVER honk');
  assert.equal(ai.isWaitingForRedLight(), true);
  assert.ok(
    ai.getStuckTimerSec() < 0.2,
    `Stuck timer must pause while waiting legitimately at red light (got ${ai.getStuckTimerSec().toFixed(2)}s over 10s)`
  );

  // 2) RED -> GREEN Wave Launch: natural 0.22-0.50s human reaction hold before launching
  sensor.beginFrame();
  ai.setTrafficLightConstraint(1.4, false, 'GREEN', false);
  const delay = ai.getGreenLaunchDelayRemaining();
  assert.ok(delay >= 0.2 && delay <= 0.52, `Expected 0.22-0.50s wave launch reaction delay, got ${delay}`);
  const holdDecision = ai.evaluate(0.05, 14.0, makeQuery({ speedMs: 0.0 }), sensor, null, 0);
  assert.equal(holdDecision.state, 'STOPPED', 'Should briefly hold during wave launch reaction delay');

  // After reaction delay expires, launches cleanly!
  for (let i = 0; i < 15; i++) {
    ai.tickContinuous(0.05, 0.0, 0, 0, 0, 0);
  }
  const launchDecision = ai.evaluate(0.05, 14.0, makeQuery({ speedMs: 0.0 }), sensor, null, 0);
  assert.equal(launchDecision.state, 'CRUISING');
  assert.equal(launchDecision.stopDistanceM, null);

  // 3) YELLOW Dilemma Zone & Point of No Return
  ai.reset(0.5);
  sensor.beginFrame();
  // At 12 m/s, safeStopDist = 144 / 11 + 2.5 = 15.59m. At 24m ahead -> must brake!
  ai.setTrafficLightConstraint(24.0, false, 'YELLOW', false);
  const yellowFar = ai.evaluate(0.05, 14.0, makeQuery({ speedMs: 12.0 }), sensor, null, 0);
  assert.equal(yellowFar.state, 'BRAKING', 'Far yellow light must trigger smooth braking');

  // At 8m ahead going 12 m/s (< safeStopDist 15.59m) -> proceed through on yellow!
  ai.setTrafficLightConstraint(8.0, false, 'YELLOW', false);
  const yellowClose = ai.evaluate(0.05, 14.0, makeQuery({ speedMs: 12.0 }), sensor, null, 0);
  assert.equal(yellowClose.state, 'CRUISING', 'Close yellow inside dilemma zone must finish crossing');

  // Already past stop line (0.1m or inside intersection) on RED -> NEVER stop inside intersection!
  ai.setTrafficLightConstraint(0.1, true, 'RED', false);
  const pastLine = ai.evaluate(0.05, 14.0, makeQuery({ speedMs: 9.0 }), sensor, null, 0);
  assert.equal(pastLine.state, 'CRUISING', 'Car past stop line must finish clearing intersection');

  // 4) Broken traffic lights (all poles knocked down): cautious ~22 km/h approach, does NOT stop forever on RED
  ai.setTrafficLightConstraint(10.0, true, 'RED', true);
  const brokenDecision = ai.evaluate(0.05, 14.0, makeQuery({ speedMs: 9.0 }), sensor, null, 0);
  assert.equal(brokenDecision.stopDistanceM, null, 'Broken signal must not force dead stop on red');
  assert.ok(
    brokenDecision.speedLimitMs !== null && Math.abs(brokenDecision.speedLimitMs - 22 / 3.6) < 0.2,
    `Broken signal should cap approach speed to ~22 km/h (got ${brokenDecision.speedLimitMs})`
  );
});

test('DestructibleManager knocks down streetlights & traffic lights, hides 3D lenses immediately, and restores cleanly when player leaves', () => {
  const city = generateCityLayout(DEFAULT_CITY_SEED);
  const nav = new NavigationGraph(city);
  const scene = new THREE.Scene();
  const collisionWorld = new CollisionWorld(city);
  const physicsWorld = new PhysicsWorld(city);
  const props = new CityPropsBuilder(scene, city, nav, { isMobile: true });
  collisionWorld.registerCityProps(props.layout);
  physicsWorld.registerCityProps(props.layout);

  const graphIndex = buildTrafficGraphIndex(nav, city);
  const tlSystem = new TrafficLightSystem(city, props.trafficLightPoles, graphIndex);
  const tlVisuals = new TrafficLightVisuals(scene, tlSystem);
  const destructibles = new DestructibleManager(
    scene,
    props.layout,
    props,
    collisionWorld,
    physicsWorld,
    tlSystem,
    { isMobile: true }
  );

  const cam = new THREE.PerspectiveCamera(60, 16 / 9, 0.2, 500);
  cam.position.set(0, 10, 20);
  cam.lookAt(0, 0, 0);
  cam.updateMatrixWorld(true);

  // Initial sync clears dirtyVisuals
  tlVisuals.update(cam);
  assert.equal(tlSystem.hasDirtyVisuals(), false);

  // Pick a real traffic light pole and knock it down via DestructibleManager
  const firstPole = props.trafficLightPoles[0];
  assert.ok(firstPole, 'Must have at least one traffic light pole');

  const knocked = destructibles.knockDownTrafficLightById(firstPole.poleId, 14, 0);
  assert.equal(knocked, true, 'Traffic light pole must be knockable');
  assert.equal(tlSystem.isPoleBrokenById(firstPole.poleId), true, 'TrafficLightSystem must mark pole broken');
  assert.equal(tlSystem.hasDirtyVisuals(), true, 'Breaking pole must mark visuals dirty immediately');
  assert.equal(destructibles.getBrokenCount(), 1);

  // Update visuals: broken pole's active lens matrices must be zero-scaled (NO floating lights!)
  tlVisuals.update(cam);
  const matCheck = new THREE.Matrix4();
  assert.ok(tlVisuals.redLenses && tlVisuals.yellowLenses && tlVisuals.greenLenses);
  tlVisuals.redLenses.getMatrixAt(0, matCheck);
  assert.equal(matCheck.elements[0], 0, 'Broken traffic light red lens must be zero-scaled');
  assert.equal(matCheck.elements[5], 0, 'Broken traffic light red lens Y scale must be 0');
  tlVisuals.yellowLenses.getMatrixAt(0, matCheck);
  assert.equal(matCheck.elements[0], 0, 'Broken traffic light yellow lens must be zero-scaled');
  tlVisuals.greenLenses.getMatrixAt(0, matCheck);
  assert.equal(matCheck.elements[0], 0, 'Broken traffic light green lens must be zero-scaled');

  // Step physics for 2.0s so knocked 5.5m pole finishes toppling onto road surface
  for (let i = 0; i < 120; i++) {
    physicsWorld.step(1 / 60);
    destructibles.update(1 / 60, [], firstPole.worldPos.x, firstPole.worldPos.z);
  }
  assert.ok(
    destructibles.getFallenPropObstacles().length >= 1,
    'Knocked traffic pole must register as fallen prop obstacle for Traffic AI'
  );

  // Simulate player driving > 150m away for 18s -> pole restores cleanly & re-enables signal!
  for (let i = 0; i < 360; i++) {
    destructibles.update(0.05, [], firstPole.worldPos.x + 220, firstPole.worldPos.z + 220);
  }
  assert.equal(destructibles.getBrokenCount(), 0, 'Knocked pole must auto-restore once player is far away');
  assert.equal(tlSystem.isPoleBrokenById(firstPole.poleId), false, 'Restored traffic pole must resume signal operation');

  destructibles.dispose();
  tlVisuals.dispose();
  tlSystem.dispose();
  props.dispose();
  physicsWorld.dispose();
});
