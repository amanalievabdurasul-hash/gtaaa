import assert from 'node:assert/strict';
import test from 'node:test';
import { NavigationGraph } from '../ai/NavigationGraph';
import { CollisionWorld } from '../physics/CollisionWorld';
import { DEFAULT_CITY_SEED, generateCityLayout } from '../world/CityLayout';
import {
  VEHICLE_CATALOG,
  VEHICLE_CLASS_ORDER,
  computeFleetLineupPoses,
} from './VehicleCatalog';
import { VehicleManager } from './VehicleFactory';
import { VehicleMaterials } from './VehicleMaterials';
import { selectShowcaseSpawnPose } from './vehicleMath';
import { WheelGeometryCache } from './WheelBuilder';

/**
 * Installs a minimal no-op 2D canvas shim when running in headless Node so
 * VehicleMaterials + VehicleManager + all 5 VehicleBuilders can be tested end-to-end.
 */
function installHeadlessCanvasShim(): () => void {
  if (typeof globalThis.document !== 'undefined') {
    return () => {};
  }
  const noopGrad = { addColorStop: () => {} };
  const fakeCtx = new Proxy(
    {
      createLinearGradient: () => noopGrad,
      createRadialGradient: () => noopGrad,
      measureText: () => ({ width: 10 }),
    },
    {
      get(target, prop) {
        if (prop in target) return (target as Record<string | symbol, unknown>)[prop];
        return () => {};
      },
      set() {
        return true;
      },
    }
  );
  const prevDoc = (globalThis as Record<string, unknown>).document;
  (globalThis as Record<string, unknown>).document = {
    createElement: () => ({
      width: 256,
      height: 256,
      getContext: () => fakeCtx,
    }),
  };
  return () => {
    if (prevDoc === undefined) {
      delete (globalThis as Record<string, unknown>).document;
    } else {
      (globalThis as Record<string, unknown>).document = prevDoc;
    }
  };
}

test('VehicleCatalog defines all 6 distinct classes with calibrated silhouettes and physics contrasts', () => {
  assert.deepEqual([...VEHICLE_CLASS_ORDER], ['supercar', 'sports', 'sedan', 'suv', 'van', 'taxi']);

  const supercar = VEHICLE_CATALOG.supercar;
  const sports = VEHICLE_CATALOG.sports;
  const sedan = VEHICLE_CATALOG.sedan;
  const suv = VEHICLE_CATALOG.suv;
  const van = VEHICLE_CATALOG.van;
  const taxi = VEHICLE_CATALOG.taxi;

  // Distinct physical dimensions & silhouettes
  assert.ok(supercar.specs.height < sports.specs.height, 'Supercar must be lower than Sports GT');
  assert.ok(sports.specs.height < sedan.specs.height, 'Sports car must be lower than Sedan');
  assert.ok(sedan.specs.height < suv.specs.height, 'SUV must be taller than Sedan');
  assert.ok(suv.specs.height < van.specs.height, 'Van must be the tallest vehicle');
  assert.ok(suv.specs.wheelRadius > sports.specs.wheelRadius, 'SUV must have larger off-road wheels');

  // Hood camera sits clear above hood / below roof for every class
  for (const id of VEHICLE_CLASS_ORDER) {
    const def = VEHICLE_CATALOG[id];
    assert.ok(def.specs.hoodCamOffset.y > 0.8 && def.specs.hoodCamOffset.y < def.specs.height + 0.5);
    assert.ok(def.specs.chaseCamDistanceMultiplier >= 1.0);
  }

  // Physics contrasts: Supercar fastest, Sports close behind, Van heaviest & slowest, SUV softest off-road grip, Taxi sharpest steer
  assert.ok(supercar.physicsConfig.maxSpeedKmh >= 250, 'Supercar must exceed 250 km/h');
  assert.ok(
    supercar.physicsConfig.maxSpeedKmh > sports.physicsConfig.maxSpeedKmh,
    'Supercar must be faster than Sports GT'
  );
  assert.ok(sports.physicsConfig.maxSpeedKmh >= 210, 'Sports must exceed 210 km/h');
  assert.ok(van.physicsConfig.maxSpeedKmh <= 145, 'Van must be capped around commercial speeds');
  assert.ok(van.physicsConfig.mass >= 2400, 'Van must be the heaviest class');
  assert.ok(
    van.physicsConfig.brakeForce / van.physicsConfig.mass <
      sports.physicsConfig.brakeForce / sports.physicsConfig.mass,
    'Van must have noticeably weaker deceleration (longer braking distance) than Sports car'
  );
  assert.ok(
    suv.physicsConfig.surfaceModifiers.sand >= 0.9 && suv.physicsConfig.surfaceModifiers.park >= 0.9,
    'SUV must maintain >= 0.90 grip on beach sand and park grass'
  );
  assert.ok(
    suv.physicsConfig.surfaceModifiers.sand > sports.physicsConfig.surfaceModifiers.sand,
    'SUV must beat Sports car grip on sand'
  );
  assert.ok(
    taxi.physicsConfig.maxSteerLowSpeedRad >= sports.physicsConfig.maxSteerLowSpeedRad &&
      taxi.physicsConfig.maxSteerLowSpeedRad >= sedan.physicsConfig.maxSteerLowSpeedRad &&
      taxi.physicsConfig.maxSteerLowSpeedRad >= van.physicsConfig.maxSteerLowSpeedRad,
    'Taxi must have the tightest urban turning radius'
  );
});

test('WheelGeometryCache reuses exact BufferGeometry instances across same WheelStyle & dimensions', () => {
  const cache = new WheelGeometryCache();
  const sedanA = cache.acquire('sedan', 0.35, 0.24);
  const taxiB = cache.acquire('sedan', 0.35, 0.24);
  const suvC = cache.acquire('suv_offroad', 0.43, 0.31);
  const supercarD = cache.acquire('supercar_star', 0.36, 0.27);

  assert.strictEqual(sedanA.tire, taxiB.tire, 'Sedan & Taxi must share identical tire geometry');
  assert.strictEqual(sedanA.rim, taxiB.rim, 'Sedan & Taxi must share identical rim geometry');
  assert.strictEqual(sedanA.brake, taxiB.brake, 'Sedan & Taxi must share identical brake geometry');
  assert.notStrictEqual(sedanA.tire, suvC.tire, 'SUV must build distinct off-road tire geometry');
  assert.notStrictEqual(sedanA.rim, supercarD.rim, 'Supercar must build distinct 5-spoke forged star rim geometry');
  assert.equal(cache.getCacheSize(), 3);

  cache.dispose();
});

test('computeFleetLineupPoses places all 6 classes on flat road without wall hits or pairwise overlap', () => {
  const layout = generateCityLayout(DEFAULT_CITY_SEED);
  const navGraph = new NavigationGraph(layout);
  const collisionWorld = new CollisionWorld(layout);
  const baseSpawn = selectShowcaseSpawnPose(layout, navGraph);

  const slots = computeFleetLineupPoses(baseSpawn, collisionWorld, 7.8);
  assert.equal(slots.length, 6);

  for (let i = 0; i < slots.length; i++) {
    const slot = slots[i];
    const def = VEHICLE_CATALOG[slot.type];
    assert.ok(Math.abs(slot.pose.y) < 0.05, `${slot.type} must sit flush on flat road (y=${slot.pose.y})`);

    const wall = collisionWorld.resolveOBB(
      slot.pose.x,
      slot.pose.z,
      def.specs.halfWidth,
      def.specs.halfLength,
      slot.pose.yaw
    );
    assert.equal(wall.collided, false, `${slot.type} must not clip any static collider`);

    for (let j = i + 1; j < slots.length; j++) {
      const other = slots[j];
      const dist = Math.hypot(slot.pose.x - other.pose.x, slot.pose.z - other.pose.z);
      assert.ok(
        dist >= 7.0,
        `Vehicles ${slot.type} and ${other.type} must have safe spacing >= 7.0m (got ${dist.toFixed(2)}m)`
      );
    }
  }
});

test('VehicleManager enforces parked sleep optimization, instant wake, and single SpotLight ownership across all 6 cars', () => {
  const restoreDoc = installHeadlessCanvasShim();
  try {
    const layout = generateCityLayout(DEFAULT_CITY_SEED);
    const navGraph = new NavigationGraph(layout);
    const collisionWorld = new CollisionWorld(layout);
    const baseSpawn = selectShowcaseSpawnPose(layout, navGraph);
    const slots = computeFleetLineupPoses(baseSpawn, collisionWorld, 7.8);

    const materials = new VehicleMaterials({ isMobile: false });
    const manager = new VehicleManager(materials, collisionWorld, {
      isMobile: false,
      isSoftwareGl: true,
    });

    const fleet = manager.spawnLineup(slots);
    assert.equal(fleet.length, 6);

    // Sedan & Taxi share cached wheel geometry -> 5 unique wheel styles for 6 vehicles!
    assert.equal(
      manager.wheelGeometryCache.getCacheSize(),
      5,
      '6 vehicles across 5 wheel styles must reuse wheel geometries cleanly'
    );

    // Initially parked & sleeping (0 active physics updates)
    assert.equal(manager.getActivePhysicsCount(), 0);
    for (const v of fleet) {
      assert.equal(v.isSleeping, true);
      assert.equal(v.isActivePlayerVehicle, false);
    }

    // Activate Van -> wakes Van, transfers SpotLights strictly to Van
    const van = manager.getByType('van')!;
    const supercar = manager.getByType('supercar')!;
    van.setDriverPresent(true);
    manager.setActiveVehicle(van);

    assert.equal(van.isSleeping, false);
    assert.equal(van.isActivePlayerVehicle, true);
    assert.equal(manager.getActivePhysicsCount(), 1);
    assert.equal(fleet.filter((v) => v.isActivePlayerVehicle).length, 1);

    // Switch active vehicle to Supercar -> Van releases SpotLight, Supercar becomes sole owner
    van.setDriverPresent(false);
    supercar.setDriverPresent(true);
    manager.setActiveVehicle(supercar);
    assert.equal(van.isActivePlayerVehicle, false);
    assert.equal(supercar.isActivePlayerVehicle, true);
    assert.equal(fleet.filter((v) => v.isActivePlayerVehicle).length, 1);

    // Give Supercar a clear lane ahead of the convoy and step while idle Van settles back to sleep
    const leadSlot = slots[2]; // frontmost convoy slot (+2)
    const leadYaw = leadSlot.pose.yaw;
    supercar.resetToPose(
      leadSlot.pose.x + Math.sin(leadYaw) * 9,
      leadSlot.pose.y,
      leadSlot.pose.z + Math.cos(leadYaw) * 9,
      leadYaw
    );
    for (let i = 0; i < 60; i++) {
      manager.updateAll(1 / 60, supercar, { throttle: 0.7, brake: 0, steer: 0, handbrake: false });
    }
    assert.equal(van.isSleeping, true, 'Unoccupied stationary Van must return to sleep');
    assert.equal(supercar.isSleeping, false, 'Driven Supercar must stay awake');
    assert.ok(supercar.physics.getSpeedKmh() > 20, 'Supercar must accelerate strongly under throttle');

    manager.dispose();
    materials.dispose();
  } finally {
    restoreDoc();
  }
});
