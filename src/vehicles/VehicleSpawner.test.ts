import assert from 'node:assert/strict';
import test from 'node:test';
import { NavigationGraph } from '../ai/NavigationGraph';
import { CollisionWorld } from '../physics/CollisionWorld';
import { PhysicsWorld } from '../physics/PhysicsWorld';
import { DEFAULT_CITY_SEED, generateCityLayout } from '../world/CityLayout';
import { VehicleManager } from './VehicleFactory';
import { VehicleMaterials } from './VehicleMaterials';
import { GARAGE_PAINT_PALETTE, VehicleSpawner } from './VehicleSpawner';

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

function createSpawnerContext(isMobile = false) {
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
  const spawner = new VehicleSpawner(vehicleManager, collisionWorld, nav, {
    isMobile,
  });

  return {
    city,
    nav,
    collisionWorld,
    physicsWorld,
    materials,
    vehicleManager,
    spawner,
    dispose() {
      spawner.dispose();
      vehicleManager.dispose();
      materials.dispose();
      physicsWorld.dispose();
      restoreCanvas();
    },
  };
}

test('VehicleSpawner avoids buildings/water via NavigationGraph fallback and avoids overlapping active vehicles', () => {
  const ctx = createSpawnerContext(false);
  try {
    // 1. Place player directly inside a building footprint facing the wall -> must fall back to clear road
    const b = ctx.city.buildings[0];
    const bx = (b.aabb.minX + b.aabb.maxX) * 0.5;
    const bz = (b.aabb.minZ + b.aabb.maxZ) * 0.5;
    const wallPose = ctx.spawner.findSafeSpawnPoint(bx, bz, 0);

    const obbScratch = {
      collided: false,
      pushX: 0,
      pushZ: 0,
      normalX: 0,
      normalZ: 0,
      colliderType: null,
    };
    const groundScratch = { height: 0, surface: 'road' as const };
    const ground = ctx.collisionWorld.getGroundHeight(wallPose.x, wallPose.z, groundScratch);
    assert.notEqual(ground.surface, 'water', 'Spawn pose must never be in water');
    const obb = ctx.collisionWorld.resolveOBB(wallPose.x, wallPose.z, 1.0, 2.3, wallPose.yaw, obbScratch);
    assert.equal(obb.collided, false, 'Fallback spawn pose must not collide with any building or prop');

    // 2. Place player out in ocean water -> must fall back to dry road
    const waterPose = ctx.spawner.findSafeSpawnPoint(0, ctx.city.waterfront.ocean.minZ + 35, 0);
    assert.equal(waterPose.usedRoadFallback, true, 'Ocean spawn must use NavigationGraph road fallback');
    const waterGround = ctx.collisionWorld.getGroundHeight(waterPose.x, waterPose.z, groundScratch);
    assert.notEqual(waterGround.surface, 'water', 'Ocean fallback spawn must be on dry road');

    // 3. Spawn two vehicles from the exact same standing spot -> second car must not overlap first!
    const roadNode = ctx.nav.roadNodes[0];
    const roadYaw = Math.atan2(roadNode.dirX, roadNode.dirZ);
    const first = ctx.spawner.spawnVehicle({
      manifestId: 'sports_gt',
      originX: roadNode.x,
      originZ: roadNode.z,
      lookYaw: roadYaw,
    });
    const second = ctx.spawner.spawnVehicle({
      manifestId: 'urban_suv',
      originX: roadNode.x,
      originZ: roadNode.z,
      lookYaw: roadYaw,
    });

    const sepDist = Math.hypot(
      first.pose.x - second.pose.x,
      first.pose.z - second.pose.z
    );
    assert.ok(
      sepDist >= 4.5,
      `Second spawned car must not overlap first car (distance=${sepDist.toFixed(2)}m)`
    );
  } finally {
    ctx.dispose();
  }
});

test('VehicleSpawner enforces manual spawn cap (4 PC / 3 Mobile), live repaint, flip, and clearExtraVehicles', () => {
  const ctx = createSpawnerContext(false);
  try {
    assert.equal(ctx.spawner.maxManualSpawned, 4);
    const node = ctx.nav.roadNodes[0];
    const yaw = Math.atan2(node.dirX, node.dirZ);

    const spawnedIds: string[] = [];
    for (let i = 0; i < 5; i++) {
      const res = ctx.spawner.spawnVehicle({
        manifestId: i % 2 === 0 ? 'city_sedan' : 'metro_taxi',
        originX: node.x + i * 10,
        originZ: node.z,
        lookYaw: yaw,
        paintHex: GARAGE_PAINT_PALETTE[i].hex,
        paintName: GARAGE_PAINT_PALETTE[i].name,
      });
      spawnedIds.push(res.vehicle.id);
      if (i < 4) {
        assert.equal(res.recycledOldest, false);
      } else {
        assert.equal(res.recycledOldest, true, '5th manual spawn on PC must recycle oldest inactive car');
      }
    }

    assert.equal(ctx.spawner.getManualSpawnCount(), 4);
    assert.equal(
      ctx.vehicleManager.getById(spawnedIds[0]),
      undefined,
      'Oldest manual car must be removed from VehicleManager'
    );

    // Live repaint of active or nearby car
    const activeCar = ctx.vehicleManager.getById(spawnedIds[4])!;
    const cyan = GARAGE_PAINT_PALETTE.find((p) => p.id === 'miami_cyan')!;
    const painted = ctx.spawner.paintActiveOrNearbyVehicle(
      cyan.hex,
      cyan.name,
      activeCar,
      activeCar.physics.getPositionX(),
      activeCar.physics.getPositionZ()
    );
    assert.equal(painted?.id, activeCar.id);
    assert.equal(activeCar.rig.getCurrentPaintPreset().hex, cyan.hex);

    // Flip car upright
    assert.equal(ctx.spawner.flipVehicle(activeCar), true);

    // Clear extra vehicles while protecting activeCar
    const removed = ctx.spawner.clearExtraVehicles(activeCar.id);
    assert.equal(removed, 3, 'clearExtraVehicles should dispose 3 idle manual cars and keep activeCar');
    assert.equal(ctx.spawner.getManualSpawnCount(), 1);
    assert.ok(ctx.vehicleManager.getById(activeCar.id));
  } finally {
    ctx.dispose();
  }

  // Mobile cap check (3)
  const mobileCtx = createSpawnerContext(true);
  try {
    assert.equal(mobileCtx.spawner.maxManualSpawned, 3);
    const node = mobileCtx.nav.roadNodes[0];
    for (let i = 0; i < 4; i++) {
      mobileCtx.spawner.spawnVehicle({
        manifestId: 'cargo_van',
        originX: node.x + i * 8,
        originZ: node.z,
        lookYaw: 0,
      });
    }
    assert.equal(mobileCtx.spawner.getManualSpawnCount(), 3);
  } finally {
    mobileCtx.dispose();
  }
});
