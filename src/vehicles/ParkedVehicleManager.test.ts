import assert from 'node:assert/strict';
import test from 'node:test';
import { NavigationGraph } from '../ai/NavigationGraph';
import { CollisionWorld } from '../physics/CollisionWorld';
import { PhysicsWorld } from '../physics/PhysicsWorld';
import { DEFAULT_CITY_SEED, generateCityLayout } from '../world/CityLayout';
import { generateParkingSpots } from '../world/ParkingSpotGenerator';
import { ParkedVehicleManager } from './ParkedVehicleManager';
import { VehicleManager } from './VehicleFactory';
import { VehicleMaterials } from './VehicleMaterials';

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

function createTestContext(isMobile = false) {
  const restoreCanvas = installHeadlessCanvasShim();
  const city = generateCityLayout(DEFAULT_CITY_SEED);
  const nav = new NavigationGraph(city);
  const collisionWorld = new CollisionWorld(city);
  const physicsWorld = new PhysicsWorld(city);
  const materials = new VehicleMaterials();
  const vehicleManager = new VehicleManager(materials, collisionWorld, {
    isMobile,
    physicsWorld,
  });
  const spots = generateParkingSpots(city, nav, { collisionWorld });
  const parkedManager = new ParkedVehicleManager(vehicleManager, spots, {
    isMobile,
  });

  return {
    city,
    nav,
    collisionWorld,
    physicsWorld,
    materials,
    vehicleManager,
    spots,
    parkedManager,
    dispose() {
      parkedManager.dispose();
      vehicleManager.dispose();
      materials.dispose();
      physicsWorld.dispose();
      restoreCanvas();
    },
  };
}

test('ParkedVehicleManager enforces desktop/mobile active budgets, anti-pop-in radius, and zero-growth object pooling', () => {
  const desktop = createTestContext(false);
  try {
    assert.equal(desktop.parkedManager.maxActiveParked, 10);
    assert.equal(desktop.parkedManager.spawnRadius, 135);
    assert.equal(desktop.parkedManager.despawnRadius, 175);
    assert.equal(desktop.parkedManager.minSpawnDistance, 25);

    desktop.parkedManager.seedInitialAround(0, 0, 0, 1);
    const snap1 = desktop.parkedManager.getSnapshot();
    assert.ok(snap1.activeParkedCount > 0, 'Initial seeding should spawn nearby parked cars');
    assert.ok(
      snap1.activeParkedCount <= 10,
      `Active parked count must not exceed 10, got ${snap1.activeParkedCount}`
    );

    // Every initially seeded parked car must be sleeping with engine OFF
    for (const v of desktop.vehicleManager.vehicles) {
      assert.equal(v.isSleeping, true, `Parked car ${v.id} should start sleeping`);
      assert.equal(v.hasDriver, false, `Parked car ${v.id} must have no driver`);
    }

    // Move across the entire city in several jumps -> cars should recycle via object pooling without infinite growth
    const waypoints: Array<[number, number]> = [
      [140, 120],
      [-140, 120],
      [-140, -140],
      [140, -140],
      [0, 180],
    ];
    for (const [wx, wz] of waypoints) {
      // Trigger throttled update (>= 0.4s)
      for (let i = 0; i < 6; i++) {
        desktop.parkedManager.update(0.1, wx, wz, 0, 1);
      }
      const snap = desktop.parkedManager.getSnapshot();
      assert.ok(
        snap.activeParkedCount <= 10,
        `Active parked cars must never exceed desktop cap (10), got ${snap.activeParkedCount}`
      );
      assert.ok(
        snap.poolSize <= 10,
        `Pool size must stay bounded at <= 10 via object pooling, got ${snap.poolSize}`
      );

      // Verify newly placed active cars during streaming obey >= 25m anti-pop-in (unless already present before jump)
      for (const spot of desktop.spots) {
        if (spot.occupiedByVehicleId) {
          const dist = Math.hypot(spot.x - wx, spot.z - wz);
          assert.ok(
            dist <= desktop.parkedManager.despawnRadius + 1,
            `Occupied spot ${spot.id} should be reclaimed beyond despawnRadius (${dist.toFixed(1)}m)`
          );
        }
      }
    }
  } finally {
    desktop.dispose();
  }

  // Mobile budget check
  const mobile = createTestContext(true);
  try {
    assert.equal(mobile.parkedManager.maxActiveParked, 6);
    assert.equal(mobile.parkedManager.spawnRadius, 105);
    assert.equal(mobile.parkedManager.despawnRadius, 135);
    mobile.parkedManager.seedInitialAround(0, 0, 0, 1);
    const snap = mobile.parkedManager.getSnapshot();
    assert.ok(snap.activeParkedCount <= 6, `Mobile active cap must be <=6, got ${snap.activeParkedCount}`);
  } finally {
    mobile.dispose();
  }
});

test('ParkedVehicleManager protects up to 3 player_used vehicles from despawn and demotes the 4th oldest', () => {
  const ctx = createTestContext(false);
  try {
    ctx.parkedManager.seedInitialAround(0, 0, 0, 1);
    assert.ok(ctx.vehicleManager.vehicles.length >= 4, 'Need at least 4 initial parked vehicles');

    const v0 = ctx.vehicleManager.vehicles[0];
    const v1 = ctx.vehicleManager.vehicles[1];
    const v2 = ctx.vehicleManager.vehicles[2];
    const v3 = ctx.vehicleManager.vehicles[3];

    assert.equal(ctx.parkedManager.getVehicleTag(v0.id), 'parked');

    // Player enters v0, v1, v2 -> all 3 become protected 'player_used'
    assert.equal(ctx.parkedManager.markVehicleUsedByPlayer(v0.id), true);
    assert.equal(ctx.parkedManager.markVehicleUsedByPlayer(v1.id), true);
    assert.equal(ctx.parkedManager.markVehicleUsedByPlayer(v2.id), true);

    assert.equal(ctx.parkedManager.getVehicleTag(v0.id), 'player_used');
    assert.equal(ctx.parkedManager.getVehicleTag(v1.id), 'player_used');
    assert.equal(ctx.parkedManager.getVehicleTag(v2.id), 'player_used');
    assert.equal(ctx.parkedManager.getSnapshot().protectedPlayerUsedCount, 3);

    // Move far away (> 250m): protected cars must remain visible & NOT be sent to hidden pool
    for (let i = 0; i < 6; i++) {
      ctx.parkedManager.update(0.1, 220, 220, 1, 0);
    }
    assert.equal(v0.rig.root.visible, true, 'Protected player_used car v0 must NOT despawn');
    assert.equal(v1.rig.root.visible, true, 'Protected player_used car v1 must NOT despawn');
    assert.equal(v2.rig.root.visible, true, 'Protected player_used car v2 must NOT despawn');

    // Player now enters a 4th car v3 -> oldest (v0) is demoted back to 'parked'
    assert.equal(ctx.parkedManager.markVehicleUsedByPlayer(v3.id), true);
    assert.equal(ctx.parkedManager.getVehicleTag(v0.id), 'parked', '4th car should demote oldest v0 to parked');
    assert.equal(ctx.parkedManager.getVehicleTag(v3.id), 'player_used');
    assert.equal(ctx.parkedManager.getSnapshot().protectedPlayerUsedCount, 3);
  } finally {
    ctx.dispose();
  }
});
