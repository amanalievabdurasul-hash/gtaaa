import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { NavigationGraph } from '../ai/NavigationGraph';
import { CityIncidentBus, type CityIncidentEnvelope } from '../gameplay/CityIncidentBus';
import { CollisionWorld } from '../physics/CollisionWorld';
import { TrafficDriverAI } from '../traffic/TrafficDriverAI';
import {
  TrafficSensorSystem,
  type TrafficSensorQuery,
} from '../traffic/TrafficSensorSystem';
import { DEFAULT_CITY_SEED, generateCityLayout } from '../world/CityLayout';
import { generateCityPropsLayout } from '../world/CityPropsLayout';
import { generateWaterfrontLayout } from '../world/WaterfrontLayout';
import { createWaterBoundsConfig } from '../world/waterMath';
import { PedestrianAgent, type PedestrianUpdateContext } from './PedestrianAgent';
import { buildPedestrianGraph } from './PedestrianGraphBuilder';
import {
  PedestrianReactionSystem,
  type VehiclePedestrianImpactFeedback,
} from './PedestrianReactionSystem';
import { generatePedestrianAppearance } from './PedestrianTypes';

function createDeterministicRng(seed = 0x51a7f321): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function buildReactionFixture() {
  const cityData = generateCityLayout(DEFAULT_CITY_SEED);
  const navigationGraph = new NavigationGraph(cityData);
  const collisionWorld = new CollisionWorld(cityData);
  const propsLayout = generateCityPropsLayout(cityData, navigationGraph);
  collisionWorld.registerCityProps(propsLayout);
  const waterfrontLayout = generateWaterfrontLayout(cityData);
  const waterBounds = createWaterBoundsConfig(cityData);
  const graph = buildPedestrianGraph({
    cityData,
    navigationGraph,
    propsLayout,
    waterfrontLayout,
    collisionWorld,
    trafficLightSystem: null,
  });

  const bus = new CityIncidentBus();
  const agents: PedestrianAgent[] = [];
  for (let i = 0; i < 8; i++) {
    agents.push(new PedestrianAgent(i));
  }

  const feedbackLog: VehiclePedestrianImpactFeedback[] = [];
  const waterSplashes: Array<{ x: number; surfaceY: number; z: number; strength: number }> = [];
  const rng = createDeterministicRng();

  const queryRadius = (x: number, z: number, radius: number, out: PedestrianAgent[]): number => {
    out.length = 0;
    const rSq = radius * radius;
    for (let i = 0; i < agents.length; i++) {
      const a = agents[i];
      if (!a.active) continue;
      const dx = a.x - x;
      const dz = a.z - z;
      if (dx * dx + dz * dz <= rSq) {
        out.push(a);
      }
    }
    return out.length;
  };

  const reactionSystem = new PedestrianReactionSystem({
    incidentBus: bus,
    graph,
    collisionWorld,
    waterBounds,
    queryRadius,
    getAgentBySlot: (slot) => (slot >= 0 && slot < agents.length ? agents[slot] : null),
    onVehicleImpactFeedback: (fb) => {
      feedbackLog.push({ ...fb });
    },
    rng,
  });

  const updateCtx: PedestrianUpdateContext = {
    graph,
    collisionWorld,
    waterBounds,
    trafficLightSystem: null,
    isBenchBroken: () => false,
    onWaterSplash: (x, surfaceY, z, strength) => {
      waterSplashes.push({ x, surfaceY, z, strength });
    },
    queryNearbyPeds: queryRadius,
    dynamicObstacles: [],
    dynamicObstacleCount: 0,
    activeHydrants: reactionSystem.getActiveHydrants(),
    playerX: 0,
    playerZ: 0,
    playerInVehicle: false,
    frameCounter: 0,
    rng,
  };

  function spawnAgentAt(
    slot: number,
    x: number,
    z: number,
    opts?: { courage?: number; isCrosswalk?: boolean }
  ): PedestrianAgent {
    const a = agents[slot];
    const nodeIdx = Math.max(0, graph.findNearestNodeIndex(x, z));
    const app = generatePedestrianAppearance('downtown_business', rng);
    if (opts?.courage !== undefined) {
      app.courage = opts.courage;
    }
    a.spawnAtNode(nodeIdx, app, graph, collisionWorld, rng);
    const ground = collisionWorld.getGroundHeight(x, z);
    a.x = x;
    a.y = ground.height;
    a.z = z;
    a.isOnCrosswalk = Boolean(opts?.isCrosswalk);
    if (opts?.isCrosswalk) {
      a.state = 'CROSSING_STREET';
    }
    return a;
  }

  return {
    cityData,
    collisionWorld,
    waterBounds,
    graph,
    bus,
    agents,
    reactionSystem,
    updateCtx,
    feedbackLog,
    waterSplashes,
    spawnAgentAt,
  };
}

describe('Step 25: CityIncidentBus & PedestrianReactionSystem', () => {
  it('CityIncidentBus reuses ring-buffer envelopes with 0 allocations, tracks 1s debug rings, and cleans up on dispose', () => {
    const bus = new CityIncidentBus();
    const seenTypes: string[] = [];
    const seenRefs = new Set<object>();

    const unsub = bus.subscribe((evt: Readonly<CityIncidentEnvelope>) => {
      seenTypes.push(evt.type);
      seenRefs.add(evt);
    });

    bus.emitVehicleCrash(10, 0.2, 20, 0.85, 16, true, 'hero', 'traffic_1');
    bus.emitPropDestroyed(12, 0.2, 22, 'streetlight', 95, true);
    bus.emitHydrantBurst(14, 0.2, 24, 14.0);
    bus.emitPlayerHorn(15, 0.2, 25, 'supercar', false, 0, 1);
    bus.emitTrafficHorn(16, 0.2, 26, 'angry');
    bus.emitSidewalkIntrusion(17, 0.2, 27, 0, 9, 9, 1.0, 2.2);
    bus.emitPedestrianDodge(2, 18, 0.2, 28, 0.7);
    bus.emitPedestrianHit(3, 19, 0.2, 29, 11.5, true, false);
    bus.emitPlayerShove(4, 20, 0.2, 30);

    assert.equal(seenTypes.length, 9);
    assert.deepEqual(seenTypes, [
      'vehicle_crash',
      'prop_destroyed',
      'hydrant_burst',
      'player_horn',
      'traffic_horn',
      'sidewalk_intrusion',
      'pedestrian_dodge',
      'pedestrian_hit',
      'player_shove',
    ]);

    // Emitting more than 64 events must recycle the fixed 64-slot ring buffer (0 unbounded growth)
    for (let i = 0; i < 90; i++) {
      bus.emitTrafficHorn(i, 0, 0, 'polite');
    }
    assert.ok(seenRefs.size <= 64, `Expected <= 64 pooled envelopes, got ${seenRefs.size}`);

    // Debug rings exist immediately after crash/horn/hydrant and expire cleanly after ~1.3s
    const ringsBefore = bus.getDebugRings().filter((r) => r.active).length;
    assert.ok(ringsBefore >= 3, 'Expected active incident debug rings');
    bus.update(1.35);
    const ringsAfter = bus.getDebugRings().filter((r) => r.active).length;
    assert.equal(ringsAfter, 0, 'Debug rings must auto-expire after duration');

    unsub();
    const countBefore = seenTypes.length;
    bus.emitTrafficHorn(0, 0, 0, 'angry');
    assert.equal(seenTypes.length, countBefore, 'Unsubscribed listener should not fire');

    bus.dispose();
  });

  it('Level 1 DODGE_DIVE: speeding vehicle triggers sideways dodge and never dives into a building wall or ocean', () => {
    const fx = buildReactionFixture();
    const dodges: number[] = [];
    fx.bus.subscribe((evt) => {
      if (evt.type === 'pedestrian_dodge') dodges.push(evt.agentId);
    });

    // Pick a clean open sidewalk node far from water
    const safeNode = fx.graph.nodes.find(
      (n) => n.kind === 'sidewalk' && Math.abs(n.x) < 120 && Math.abs(n.z) < 120
    );
    assert.ok(safeNode, 'Need an open sidewalk graph node');

    const ped = fx.spawnAgentAt(0, safeNode.x, safeNode.z);
    // Vehicle approaching from 9m behind along +Z at 12 m/s (~43 km/h)
    fx.reactionSystem.clearHazardVehicles();
    fx.reactionSystem.addHazardVehicle(
      'hero_car',
      safeNode.x,
      0.2,
      safeNode.z - 9.0,
      0,
      12.0,
      0,
      1.0,
      2.2,
      1450,
      true,
      false
    );
    fx.reactionSystem.update(0.016);

    assert.equal(ped.reactionState, 'DODGE_DIVE');
    assert.ok(dodges.includes(ped.slotIndex), 'Should emit pedestrian_dodge on CityIncidentBus');

    // Simulate full dodge duration + verify zero wall overlap and safe landing
    for (let f = 0; f < 60; f++) {
      fx.updateCtx.frameCounter = f;
      ped.update(0.016, fx.updateCtx);
    }
    const wallCheck = fx.collisionWorld.resolveCircle(ped.x, ped.z, ped.radius);
    assert.equal(wallCheck.collided, false, 'Dodging pedestrian must never clip inside a building wall');
    const dodgeAfterState: string = ped.reactionState;
    assert.ok(
      dodgeAfterState === 'PANIC_FLEE' || dodgeAfterState === 'DODGE_DIVE',
      `Expected DODGE_DIVE -> PANIC_FLEE transition, got ${dodgeAfterState}`
    );

    // Also test safety near ocean edge: ped next to south beach must never dive deeper into ocean
    const beachZ = fx.waterBounds.waterLineZ - 1.5;
    const beachPed = fx.spawnAgentAt(1, 0, beachZ);
    fx.reactionSystem.clearHazardVehicles();
    fx.reactionSystem.addHazardVehicle(
      'beach_car',
      -8.0,
      0.2,
      beachZ,
      11.0,
      0,
      Math.PI * 0.5,
      1.0,
      2.2,
      1450,
      true,
      false
    );
    fx.reactionSystem.update(0.016);
    assert.equal(beachPed.reactionState, 'DODGE_DIVE');
    for (let f = 0; f < 45; f++) {
      beachPed.update(0.016, fx.updateCtx);
    }
    assert.ok(
      beachPed.z <= fx.waterBounds.waterLineZ + 0.5,
      `Beach pedestrian should dive away from ocean, landed at z=${beachPed.z}`
    );

    fx.reactionSystem.dispose();
    fx.bus.dispose();
  });

  it('Level 2 STARTLE / STUMBLE: player horn hurries crosswalk, startles sidewalk, panics on aggressive close honk, and handles near-miss + sprint shove', () => {
    const fx = buildReactionFixture();
    const baseNode = fx.graph.nodes[0];

    const crosswalkPed = fx.spawnAgentAt(0, baseNode.x, baseNode.z + 5.0, { isCrosswalk: true });
    const sidewalkPed = fx.spawnAgentAt(1, baseNode.x + 2.5, baseNode.z + 6.0);
    const closePed = fx.spawnAgentAt(2, baseNode.x + 1.0, baseNode.z + 3.0);

    // 1. Short horn -> crosswalk hurries, sidewalk startles
    fx.bus.emitPlayerHorn(baseNode.x, baseNode.y, baseNode.z, 'supercar', false, 0, 1);
    assert.ok(crosswalkPed.crosswalkHurryTimer > 2.0, 'Crosswalk ped should hurry off the street');
    assert.equal(sidewalkPed.reactionState, 'STARTLE');

    // 2. Aggressive horn close up -> close ped enters PANIC_FLEE
    fx.bus.emitPlayerHorn(baseNode.x, baseNode.y, baseNode.z, 'supercar', true, 0, 1);
    assert.equal(closePed.reactionState, 'PANIC_FLEE');

    // 3. Near-miss (> 55 km/h = 18 m/s within < 2.6m laterally) -> STARTLE
    const nearMissPed = fx.spawnAgentAt(3, baseNode.x + 2.2, baseNode.z + 18.0);
    fx.reactionSystem.clearHazardVehicles();
    fx.reactionSystem.addHazardVehicle(
      'fast_car',
      baseNode.x,
      0.2,
      baseNode.z + 18.0,
      0,
      19.0,
      0,
      0.95,
      2.2,
      1450,
      true,
      false
    );
    fx.reactionSystem.update(0.016);
    assert.equal(nearMissPed.reactionState, 'STARTLE');
    assert.ok(nearMissPed.nearMissCooldown > 1.0);

    // 4. Sprinting player shove -> STUMBLE backward + cooldown
    const shovedPed = fx.spawnAgentAt(4, baseNode.x + 10.0, baseNode.z + 10.0);
    fx.bus.emitPlayerShove(shovedPed.slotIndex, baseNode.x + 9.4, baseNode.y, baseNode.z + 10.0);
    assert.equal(shovedPed.reactionState, 'STUMBLE');
    assert.ok(shovedPed.shoveCooldown > 0.5);

    fx.reactionSystem.dispose();
    fx.bus.dispose();
  });

  it('Level 3 PANIC_FLEE & GAWK_CRASH: crash splits inner flee vs courageous sidewalk filming, hydrant sets 14s zone, and flee recovers back onto graph', () => {
    const fx = buildReactionFixture();

    // Find a valid pair of sidewalk nodes 13.5-22m apart (inner epicenter + outer safe gawker)
    const sidewalkNodes = fx.graph.nodes.filter((n) => n.kind === 'sidewalk');
    let sidewalkNode = sidewalkNodes[0];
    let outerNode: (typeof sidewalkNodes)[number] | undefined;
    for (let i = 0; i < sidewalkNodes.length && !outerNode; i++) {
      const a = sidewalkNodes[i];
      for (let j = i + 1; j < sidewalkNodes.length; j++) {
        const b = sidewalkNodes[j];
        const d = Math.hypot(b.x - a.x, b.z - a.z);
        if (d >= 13.5 && d <= 22.0) {
          sidewalkNode = a;
          outerNode = b;
          break;
        }
      }
    }
    assert.ok(sidewalkNode && outerNode, 'Need a pair of sidewalk nodes 13.5-22m apart');

    const innerPed = fx.spawnAgentAt(0, sidewalkNode.x, sidewalkNode.z, { courage: 0.9 });

    const gawkerPed = fx.spawnAgentAt(1, outerNode.x, outerNode.z, { courage: 0.92 });
    const timidOuterPed = fx.spawnAgentAt(2, outerNode.x + 0.4, outerNode.z + 0.4, { courage: 0.25 });

    // Severe crash at sidewalkNode
    fx.bus.emitVehicleCrash(sidewalkNode.x, 0.2, sidewalkNode.z, 0.85, 16.5, true, 'hero', 'traffic_0');

    assert.equal(innerPed.reactionState, 'PANIC_FLEE', 'Inner-ring ped (< 12m) must flee');
    assert.equal(gawkerPed.reactionState, 'GAWK_CRASH', 'Courageous outer sidewalk ped should gawk');
    assert.equal(timidOuterPed.reactionState, 'PANIC_FLEE', 'Low-courage outer ped must flee');

    // Hydrant burst creates a 14s active hydrant zone and forces face-shielding panic
    const hydrantPed = fx.spawnAgentAt(3, sidewalkNode.x + 2.0, sidewalkNode.z + 2.0);
    fx.bus.emitHydrantBurst(sidewalkNode.x + 1.0, 0.2, sidewalkNode.z + 1.0, 14.0);
    const activeHydrants = fx.reactionSystem.getActiveHydrants().filter((h) => h.active);
    assert.equal(activeHydrants.length, 1);
    assert.ok(activeHydrants[0].remainingSec >= 13.5);
    assert.equal(hydrantPed.reactionState, 'PANIC_FLEE');
    assert.equal(hydrantPed.panicCoverHead, true);

    // Simulate innerPed running until PANIC_FLEE -> RECOVER_BREATH -> NONE (graph reattach)
    innerPed.panicTimer = 1.0;
    for (let f = 0; f < 800 && (innerPed.reactionState as string) !== 'NONE'; f++) {
      fx.updateCtx.frameCounter = f;
      innerPed.update(0.03, fx.updateCtx);
    }
    assert.equal(
      innerPed.reactionState,
      'NONE',
      'Pedestrian must recover breath and cleanly reattach to pedestrian graph'
    );
    assert.ok(innerPed.currentNodeIndex >= 0 && innerPed.currentNodeIndex < fx.graph.nodes.length);

    fx.reactionSystem.dispose();
    fx.bus.dispose();
  });

  it('Level 4 KNOCKED_DOWN: soft touch stumbles while fast impact launches analytical ballistics, emits hit & feedback, and ocean launch recycles cleanly', () => {
    const fx = buildReactionFixture();
    const hitEvents: Array<{ agentId: number; speed: number; isSevere: boolean }> = [];
    fx.bus.subscribe((evt) => {
      if (evt.type === 'pedestrian_hit') {
        hitEvents.push({
          agentId: evt.agentId,
          speed: evt.impactSpeed,
          isSevere: evt.isSevere,
        });
      }
    });

    const node = fx.graph.nodes[0];

    // 1. Soft push (2.0 m/s = 7.2 km/h, between 3 and 12 km/h) -> STUMBLE, NO knockdown
    const softPed = fx.spawnAgentAt(0, node.x, node.z);
    fx.reactionSystem.clearHazardVehicles();
    fx.reactionSystem.addHazardVehicle(
      'slow_car',
      node.x,
      0.2,
      node.z - 1.8,
      0,
      2.0,
      0,
      1.0,
      2.2,
      1450,
      true,
      false
    );
    fx.reactionSystem.update(0.016);
    assert.equal(softPed.reactionState, 'STUMBLE');
    assert.equal(hitEvents.length, 0);

    // 2. Moderate impact (8.5 m/s = 30.6 km/h, between 12 and 48 km/h) -> KNOCKED_DOWN -> GETTING_UP -> PANIC_FLEE
    const modPed = fx.spawnAgentAt(1, node.x + 25, node.z);
    fx.reactionSystem.clearHazardVehicles();
    fx.reactionSystem.addHazardVehicle(
      'hero_supercar',
      node.x + 25,
      0.2,
      node.z - 1.7,
      0,
      8.5,
      0,
      1.0,
      2.2,
      1480,
      true,
      false
    );
    fx.reactionSystem.update(0.016);

    assert.equal(modPed.reactionState, 'KNOCKED_DOWN');
    assert.equal(modPed.knockAirborne, true);
    assert.equal(hitEvents.length, 1);
    assert.equal(hitEvents[0].isSevere, false);
    assert.equal(fx.feedbackLog.length, 1);
    assert.equal(fx.feedbackLog[0].isPlayer, true);
    assert.ok(fx.feedbackLog[0].impulseZ < 0, 'Car must feel subtle opposite resistance impulse');

    // Step flight -> landing at groundY + 0.14 -> GETTING_UP -> PANIC_FLEE
    let landedOnce = false;
    let sawGettingUp = false;
    for (let f = 0; f < 360; f++) {
      modPed.update(0.025, fx.updateCtx);
      const modState: string = modPed.reactionState;
      if (modState === 'KNOCKED_DOWN' && !modPed.knockAirborne) {
        landedOnce = true;
        const g = fx.collisionWorld.getGroundHeight(modPed.x, modPed.z);
        assert.ok(
          Math.abs(modPed.y - (g.height + 0.14)) < 0.05,
          `Grounded lying height should be groundY+0.14, got ${modPed.y} vs ${g.height + 0.14}`
        );
      }
      if (modState === 'GETTING_UP') {
        sawGettingUp = true;
      }
    }
    assert.equal(landedOnce, true, 'Ballistic flight must land on ground');
    assert.equal(sawGettingUp, true, 'Moderate knockdown must transition through GETTING_UP');

    // 2b. Severe impact (15 m/s = 54 km/h > 48 km/h) -> emits isSevere: true and stays down
    const severePed = fx.spawnAgentAt(3, node.x + 40, node.z);
    fx.reactionSystem.clearHazardVehicles();
    fx.reactionSystem.addHazardVehicle(
      'hero_supercar',
      node.x + 40,
      0.2,
      node.z - 1.7,
      0,
      15.0,
      0,
      1.0,
      2.2,
      1480,
      true,
      false
    );
    fx.reactionSystem.update(0.016);
    assert.equal(severePed.reactionState, 'KNOCKED_DOWN');
    assert.equal(hitEvents.length, 2);
    assert.equal(hitEvents[1].isSevere, true);

    // 3. Pedestrian launched into ocean triggers water splash & pool recycle
    const oceanPed = fx.spawnAgentAt(2, 45, fx.waterBounds.waterLineZ - 0.8);
    oceanPed.triggerKnockdown(0, 1, 14.0, 45, oceanPed.z - 2, fx.graph, fx.collisionWorld, createDeterministicRng());
    for (let f = 0; f < 160 && !oceanPed.needsPoolRecycle; f++) {
      oceanPed.update(0.025, fx.updateCtx);
    }
    assert.equal(oceanPed.needsPoolRecycle, true, 'Ocean launch must mark needsPoolRecycle');
    assert.ok(fx.waterSplashes.length >= 1, 'Ocean landing must fire WaterVFX splash callback');

    fx.reactionSystem.dispose();
    fx.bus.dispose();
  });

  it('TrafficDriverAI handles minor-bump angry horn, player-horn reaction, and hazard blinkers behind downed pedestrians', () => {
    const ai = new TrafficDriverAI(42);
    const sensor = new TrafficSensorSystem(18);

    const baseQuery: TrafficSensorQuery = {
      selfId: 'traffic_0',
      selfPriorityId: 10,
      x: 0,
      z: 0,
      yaw: 0,
      speedMs: 8,
      halfWidth: 0.95,
      halfLength: 2.2,
      activeEdgeIndex: 0,
      isInIntersection: false,
      distanceToStopLine: 50,
      hasCurveLookAhead: false,
      curveMidX: 0,
      curveMidZ: 0,
      curveDirX: 0,
      curveDirZ: 1,
      hasJunctionAhead: false,
      junctionCenterX: 0,
      junctionCenterZ: 0,
    };

    // 1. Minor bump triggers 1.5s braking + angry horn + high-beam flash
    ai.triggerMinorBumpReaction();
    sensor.beginFrame();
    const bumpDecision = ai.evaluate(0.05, 13, baseQuery, sensor, null, 0);
    ai.tickContinuous(0.05, 8, 0, 0, 0, 0);
    assert.equal(bumpDecision.speedLimitMs, 0, 'Minor bump must hold brakes (speedLimitMs = 0)');
    assert.equal(bumpDecision.brakeLightOn, true, 'Minor bump must light brake lights');
    assert.ok(bumpDecision.highBeamFlash01 > 0, 'Minor bump should flash high beams');
    const hornEvt = ai.consumePendingExternalHorn();
    assert.equal(hornEvt?.urgency, 'angry');

    // Clear minor-bump timer (40 * 0.05s = 2.0s)
    for (let i = 0; i < 40; i++) {
      ai.tickContinuous(0.05, 0, 0, 0, 0, 0);
      ai.evaluate(0.05, 13, baseQuery, sensor, null, 0);
    }

    // 2. Player aggressive horn triggers traffic high-beam flash & honk-back on assertive/normal driver
    let assertiveAi = ai;
    for (let s = 1; s < 50; s++) {
      const candidate = new TrafficDriverAI(s);
      if (candidate.personality === 'assertive') {
        assertiveAi = candidate;
        break;
      }
    }
    const honkedBack = assertiveAi.triggerPlayerHornReaction(true);
    assert.equal(honkedBack, true, 'Assertive driver should respond to aggressive player horn');
    assertiveAi.tickContinuous(0.05, 0, 0, 0, 0, 0);
    const hornDecision = assertiveAi.evaluate(0.05, 13, baseQuery, sensor, null, 0);
    assert.ok(hornDecision.highBeamFlash01 > 0, 'Aggressive player horn should trigger high-beam flash');

    // 3. Stopped behind a downed/stationary pedestrian on asphalt -> hazardOverride = true!
    sensor.beginFrame();
    sensor.addObstacle('ped_0', 'pedestrian', 0, 6.0, 0, 0, 0, 0.72, 0.82, true, -1, 10000);

    const stoppedQuery: TrafficSensorQuery = { ...baseQuery, speedMs: 0.1 };
    let sawHazard = false;
    for (let i = 0; i < 50; i++) {
      ai.tickContinuous(0.05, 0.1, 0, 0, 0, 0);
      const dec = ai.evaluate(0.05, 13, stoppedQuery, sensor, null, 0);
      if (dec.hazardOverride) sawHazard = true;
    }
    assert.equal(sawHazard, true, 'Traffic stopped behind a downed pedestrian must engage hazard blinkers');
  });
});
