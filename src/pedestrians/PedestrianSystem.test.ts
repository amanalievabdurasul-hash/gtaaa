import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { NavigationGraph } from '../ai/NavigationGraph';
import { CollisionWorld } from '../physics/CollisionWorld';
import { DestructibleManager } from '../physics/DestructibleManager';
import { PhysicsWorld } from '../physics/PhysicsWorld';
import { TrafficDriverAI } from '../traffic/TrafficDriverAI';
import { TrafficLightSystem } from '../traffic/TrafficLightSystem';
import {
  TrafficSensorSystem,
  createTrafficSensorResult,
} from '../traffic/TrafficSensorSystem';
import { buildTrafficGraphIndex } from '../traffic/TrafficPathFollower';
import { CITY_METRICS, DEFAULT_CITY_SEED, generateCityLayout } from '../world/CityLayout';
import { generateCityPropsLayout } from '../world/CityPropsLayout';
import { generateWaterfrontLayout } from '../world/WaterfrontLayout';
import { createWaterBoundsConfig, isInsideParkPond, queryWaterAt } from '../world/waterMath';
import { PedestrianAgent, type PedestrianUpdateContext } from './PedestrianAgent';
import { buildPedestrianGraph } from './PedestrianGraphBuilder';
import {
  PEDESTRIAN_ARCHETYPES,
  computePedestrianTimeOfDayProfile,
  generatePedestrianAppearance,
  pickDistrictArchetype,
  type PedestrianArchetypeId,
} from './PedestrianTypes';

function buildFixture() {
  const cityData = generateCityLayout(DEFAULT_CITY_SEED);
  const navigationGraph = new NavigationGraph(cityData);
  const collisionWorld = new CollisionWorld(cityData);
  const propsLayout = generateCityPropsLayout(cityData, navigationGraph);
  collisionWorld.registerCityProps(propsLayout);
  const waterfrontLayout = generateWaterfrontLayout(cityData);
  const trafficGraphIndex = buildTrafficGraphIndex(navigationGraph, cityData);

  const poles = propsLayout.trafficLights.map((t, i) => ({
    poleId: t.id,
    instanceIndex: i,
    intersectionId: t.intersectionId,
    axis: (Math.abs(t.approachDirZ) >= Math.abs(t.approachDirX) ? 'NS' : 'EW') as 'NS' | 'EW',
    isHighway: t.isHighway,
    worldPos: { x: t.x, y: t.y, z: t.z },
    yaw: t.rotationY,
    approachDirX: t.approachDirX,
    approachDirZ: t.approachDirZ,
    lensNormal: { x: Math.sin(t.rotationY), y: 0, z: Math.cos(t.rotationY) },
    redPos: { x: t.x, y: t.y + 5.3, z: t.z },
    yellowPos: { x: t.x, y: t.y + 5.02, z: t.z },
    greenPos: { x: t.x, y: t.y + 4.74, z: t.z },
    sideRedPos: { x: t.x, y: t.y + 3.58, z: t.z },
    sideYellowPos: { x: t.x, y: t.y + 3.35, z: t.z },
    sideGreenPos: { x: t.x, y: t.y + 3.12, z: t.z },
  }));

  const trafficLightSystem = new TrafficLightSystem(cityData, poles, trafficGraphIndex);
  const physicsWorld = new PhysicsWorld(cityData);
  const destructibleManager = new DestructibleManager(
    null,
    propsLayout,
    null,
    collisionWorld,
    physicsWorld,
    trafficLightSystem,
    { headless: true }
  );

  const pedGraph = buildPedestrianGraph({
    cityData,
    navigationGraph,
    propsLayout,
    waterfrontLayout,
    collisionWorld,
    trafficLightSystem,
  });

  return {
    cityData,
    navigationGraph,
    collisionWorld,
    propsLayout,
    waterfrontLayout,
    trafficLightSystem,
    physicsWorld,
    destructibleManager,
    pedGraph,
  };
}

describe('Step 24: Pedestrian Types & Time-of-Day Density', () => {
  it('scales crowd density cleanly across day (100%), evening (90-100%), and deep night (40-45%)', () => {
    const day = computePedestrianTimeOfDayProfile(13.0);
    const evening = computePedestrianTimeOfDayProfile(20.5);
    const deepNight = computePedestrianTimeOfDayProfile(2.5);

    assert.equal(day.densityMultiplier, 1.0);
    assert.ok(evening.densityMultiplier >= 0.9 && evening.densityMultiplier <= 1.0);
    assert.ok(deepNight.densityMultiplier >= 0.4 && deepNight.densityMultiplier <= 0.45);
    assert.ok(deepNight.phoneScreenGlow > day.phoneScreenGlow + 0.5);
  });

  it('generates realistic anthropometrics (1.63-1.88m) across all 5 district archetypes', () => {
    let s = 12345;
    const rng = () => {
      s = (s * 1664525 + 1013904223) >>> 0;
      return s / 4294967296;
    };

    const archetypeIds = Object.keys(PEDESTRIAN_ARCHETYPES) as PedestrianArchetypeId[];
    assert.equal(archetypeIds.length, 5);

    for (const id of archetypeIds) {
      for (let i = 0; i < 20; i++) {
        const app = generatePedestrianAppearance(id, rng);
        assert.ok(app.heightMeters >= 1.63 && app.heightMeters <= 1.88);
        assert.ok(app.walkSpeed >= 1.0 && app.walkSpeed <= 1.7);
        assert.ok(app.jogSpeed >= 2.2 && app.jogSpeed <= 3.5);
      }
    }

    // District weighting favors business downtown & joggers in park
    let downtownBiz = 0;
    let parkJogger = 0;
    for (let i = 0; i < 200; i++) {
      if (pickDistrictArchetype('downtown', 12.0, rng) === 'downtown_business') downtownBiz++;
      if (pickDistrictArchetype('park', 9.0, rng) === 'park_jogger') parkJogger++;
    }
    assert.ok(downtownBiz > 70, `Expected downtown business majority, got ${downtownBiz}/200`);
    assert.ok(parkJogger > 70, `Expected park joggers majority, got ${parkJogger}/200`);
  });
});

describe('Step 24: PedestrianGraphBuilder Validation', () => {
  const fixture = buildFixture();

  it('builds a connected graph with zero isolated nodes, zero highway nodes, zero building overlaps, and zero water nodes', () => {
    const { pedGraph, cityData } = fixture;
    const waterBounds = createWaterBoundsConfig(cityData);
    const waterOut = { isWater: false, isPond: false, surfaceY: 0, seabedY: 0, depth: 0 };

    assert.ok(pedGraph.nodes.length > 350, `Expected >350 pedestrian nodes, got ${pedGraph.nodes.length}`);
    assert.ok(pedGraph.crosswalkEdgeIndices.length > 100, 'Expected >100 crosswalk edges');
    assert.ok(pedGraph.stats.signalizedCrosswalkCount > 40, 'Expected >40 signalized crosswalks');
    assert.ok(pedGraph.stats.pierNodeCount >= 8, 'Expected wooden pier nodes');
    assert.ok(pedGraph.stats.parkNodeCount >= 20, 'Expected Central Park & pond loop nodes');
    assert.ok(pedGraph.benchSlots.length >= 10, 'Expected intact bench slots');

    const halfHw = CITY_METRICS.highwayWidth * 0.5;
    const westX = cityData.grid.xLines[0];
    const eastX = cityData.grid.xLines[cityData.grid.xLines.length - 1];
    const northZ = cityData.grid.zLines[0];
    const southCoastalZ = cityData.grid.zLines[cityData.grid.zLines.length - 2];

    for (const node of pedGraph.nodes) {
      // Zero isolated nodes
      assert.ok(node.edgeIndices.length >= 1, `Isolated node found: ${node.id}`);

      const isPier = node.kind === 'pier' || node.kind === 'pier_view';
      if (!isPier) {
        // Zero nodes on Ring Highway asphalt
        const onNS =
          node.z >= northZ - halfHw &&
          node.z <= southCoastalZ + halfHw &&
          (Math.abs(node.x - westX) < halfHw - 0.2 || Math.abs(node.x - eastX) < halfHw - 0.2);
        const onEW =
          node.x >= westX - halfHw &&
          node.x <= eastX + halfHw &&
          (Math.abs(node.z - northZ) < halfHw - 0.2 || Math.abs(node.z - southCoastalZ) < halfHw - 0.2);
        assert.ok(!onNS && !onEW, `Node ${node.id} sits on Ring Highway asphalt!`);

        // Zero nodes inside buildings
        for (const b of cityData.buildings) {
          const inB =
            node.x >= b.aabb.minX - 1.0 &&
            node.x <= b.aabb.maxX + 1.0 &&
            node.z >= b.aabb.minZ - 1.0 &&
            node.z <= b.aabb.maxZ + 1.0;
          assert.ok(!inB, `Node ${node.id} overlaps building ${b.id}`);
        }

        // Zero non-pier nodes in pond or ocean water (> 0.05m depth)
        assert.ok(!isInsideParkPond(node.x, node.z, cityData.park.pond), `Node ${node.id} inside pond`);
        queryWaterAt(node.x, node.z, 0, waterBounds, waterOut);
        assert.ok(waterOut.depth <= 0.05, `Node ${node.id} in water depth=${waterOut.depth}`);
      }
    }
  });
});

describe('Step 24: Crosswalk Obedience, Intersection-Clear Rule & Bench Stand-Up', () => {
  it('obeys TrafficLightSystem green/red, clears intersection on mid-cross red flip, and stands up when bench breaks', () => {
    const fixture = buildFixture();
    const { pedGraph, collisionWorld, trafficLightSystem, destructibleManager, cityData } = fixture;
    const waterBounds = createWaterBoundsConfig(cityData);

    // Find a signalized crosswalk edge
    const cwEdge = pedGraph.edges.find(
      (e) => e.isCrosswalk && e.isSignalized && e.intersectionId && e.crossAxis
    );
    assert.ok(cwEdge, 'Must have at least one signalized crosswalk edge');

    const agent = new PedestrianAgent(0);
    const rng = () => 0.42;
    const app = generatePedestrianAppearance('downtown_business', rng);
    app.prefersJog = false;

    const ctx: PedestrianUpdateContext = {
      graph: pedGraph,
      collisionWorld,
      waterBounds,
      trafficLightSystem,
      isBenchBroken: (id) => destructibleManager.isPropBroken(id),
      queryNearbyPeds: (_x, _z, _r, out) => {
        out.length = 0;
        return 0;
      },
      dynamicObstacles: [],
      dynamicObstacleCount: 0,
      playerX: 999,
      playerZ: 999,
      playerInVehicle: false,
      frameCounter: 1,
      rng,
    };

    // 1. Bench sitting -> immediate stand-up when bench is smashed!
    const bench = pedGraph.benchSlots[0];
    assert.ok(bench, 'Must have at least one bench slot');
    agent.spawnAtNode(bench.nearestNodeIndex, app, pedGraph, collisionWorld, rng, bench);
    assert.equal(agent.state, 'SITTING_BENCH');
    assert.equal(bench.occupiedByAgentId, agent.slotIndex);

    destructibleManager.knockDownPropByColliderId(bench.propId, 14, 0);
    assert.equal(destructibleManager.isPropBroken(bench.propId), true);
    agent.onBenchBroken(bench.index, pedGraph, rng);
    assert.notEqual(agent.state, 'SITTING_BENCH', 'Pedestrian must immediately stand up when bench breaks');
    assert.equal(bench.occupiedByAgentId, -1);

    // 2. Intersection-Clear Rule: pedestrian mid-crossing accelerates when light turns red!
    agent.spawnAtNode(cwEdge.fromIndex, app, pedGraph, collisionWorld, rng);
    agent.currentEdgeIndex = cwEdge.index;
    agent.targetNodeIndex = cwEdge.toIndex;
    agent.state = 'CROSSING_STREET';
    agent.isOnCrosswalk = true;
    const fromNode = pedGraph.nodes[cwEdge.fromIndex];
    const toNode = pedGraph.nodes[cwEdge.toIndex];
    agent.x = (fromNode.x + toNode.x) * 0.5;
    agent.z = (fromNode.z + toNode.z) * 0.5;

    // Advance traffic lights until this crosswalk axis is NOT green
    for (let step = 0; step < 300; step++) {
      if (!trafficLightSystem.canPedestrianCross(cwEdge.intersectionId!, cwEdge.crossAxis!)) break;
      trafficLightSystem.update(0.25);
    }
    assert.equal(
      trafficLightSystem.canPedestrianCross(cwEdge.intersectionId!, cwEdge.crossAxis!),
      false
    );

    agent.update(0.05, ctx);
    assert.equal(agent.state, 'CROSSING_STREET', 'Mid-crossing pedestrian must NOT freeze or turn back');
    assert.ok(
      agent.currentSpeed >= 2.2,
      `Expected intersection-clear jog >= 2.2 m/s, got ${agent.currentSpeed.toFixed(2)}`
    );

    // 3. Step 25 clean reaction hook
    agent.setReactionState('PANIC_FLEE', 10, 20);
    assert.equal(agent.reactionState, 'PANIC_FLEE');
    assert.equal(agent.reactionThreatX, 10);
    assert.equal(agent.reactionThreatZ, 20);

    fixture.physicsWorld.dispose();
  });

  it('causes approaching TrafficDriverAI to detect and smoothly brake for a crosswalk pedestrian', () => {
    const sensor = new TrafficSensorSystem();
    const ai = new TrafficDriverAI(42);
    const out = createTrafficSensorResult();

    sensor.beginFrame();
    // Crossing pedestrian 8m ahead in the vehicle's lane
    sensor.addObstacle('ped_0', 'pedestrian', 0, 10, Math.PI * 0.5, 1.4, 0, 0.55, 0.55, true, -1, 10000);

    sensor.scanForward(
      {
        selfId: 'car_1',
        selfPriorityId: 1,
        x: 0,
        z: 0,
        yaw: 0,
        speedMs: 11.0,
        halfWidth: 1.0,
        halfLength: 2.2,
        activeEdgeIndex: 0,
        isInIntersection: false,
        distanceToStopLine: 15,
        hasCurveLookAhead: false,
        curveMidX: 0,
        curveMidZ: 0,
        curveDirX: 0,
        curveDirZ: 1,
        hasJunctionAhead: false,
        junctionCenterX: 0,
        junctionCenterZ: 0,
      },
      out
    );

    assert.equal(out.hasObstacle, true);
    assert.equal(out.obstacleKind, 'pedestrian');
    assert.equal(out.pedestrianHazard, true);

    const decision = ai.evaluate(
      0.05,
      13.8,
      {
        selfId: 'car_1',
        selfPriorityId: 1,
        x: 0,
        z: 0,
        yaw: 0,
        speedMs: 11.0,
        halfWidth: 1.0,
        halfLength: 2.2,
        activeEdgeIndex: 0,
        isInIntersection: false,
        distanceToStopLine: 15,
        hasCurveLookAhead: false,
        curveMidX: 0,
        curveMidZ: 0,
        curveDirX: 0,
        curveDirZ: 1,
        hasJunctionAhead: false,
        junctionCenterX: 0,
        junctionCenterZ: 0,
      },
      sensor,
      null,
      0
    );

    assert.equal(decision.brakeLightOn, true);
    assert.equal(decision.speedLimitMs, 0);
  });
});
