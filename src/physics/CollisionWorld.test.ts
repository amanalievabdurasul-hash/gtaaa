import test from 'node:test';
import assert from 'node:assert/strict';
import { NavigationGraph } from '../ai/NavigationGraph';
import { CITY_ELEVATIONS, DEFAULT_CITY_SEED, generateCityLayout } from '../world/CityLayout';
import { generateCityPropsLayout } from '../world/CityPropsLayout';
import { createWaterBoundsConfig } from '../world/waterMath';
import {
  CollisionResolution,
  CollisionWorld,
  GroundHeightResult,
  RaycastHit,
} from './CollisionWorld';

const cityData = generateCityLayout(DEFAULT_CITY_SEED);
const collisionWorld = new CollisionWorld(cityData);

test('CollisionWorld populates SpatialHashGrid with all buildings, open ocean shoreline & 4 perimeter boundaries', () => {
  const buildingColliders = collisionWorld.colliders.filter((c) => c.type === 'building');
  const boundaryColliders = collisionWorld.colliders.filter((c) => c.type === 'boundary');
  const waterColliders = collisionWorld.colliders.filter((c) => c.type === 'water');

  assert.ok(buildingColliders.length >= cityData.buildings.length);
  assert.equal(boundaryColliders.length, 4); // North, West, East, and Far-Ocean South swim boundary
  assert.equal(waterColliders.length, 0); // Open playable shoreline so player & cars enter water freely
  const barrierColliders = collisionWorld.colliders.filter((c) => c.type === 'barrier');
  assert.ok(barrierColliders.length >= 6); // Promenade parapets + pier railings
  assert.ok(collisionWorld.grid.getCellCount() > 200);
});

test('resolveCircle pushes pedestrian cleanly out of building AABB and stays clear on open roads', () => {
  const sampleBuilding = cityData.buildings[0];
  const res: CollisionResolution = {
    collided: false,
    pushX: 0,
    pushZ: 0,
    normalX: 0,
    normalZ: 0,
    colliderType: null,
  };

  // Circle overlapping west wall of building by 0.6m
  const radius = 0.8;
  const cx = sampleBuilding.aabb.minX - 0.2;
  const cz = (sampleBuilding.aabb.minZ + sampleBuilding.aabb.maxZ) / 2;

  collisionWorld.resolveCircle(cx, cz, radius, res);
  assert.equal(res.collided, true);
  assert.equal(res.colliderType, 'building');
  assert.ok(Math.abs(res.pushX + 0.6) < 1e-4, `Expected pushX ~ -0.6, got ${res.pushX}`);
  assert.ok(Math.abs(res.normalX + 1) < 1e-4);

  // After applying push-out, circle must no longer collide
  collisionWorld.resolveCircle(cx + res.pushX - 0.001, cz + res.pushZ, radius, res);
  assert.equal(res.collided, false);

  // Open intersection center must have zero collisions
  const inter = cityData.intersections[Math.floor(cityData.intersections.length / 2)];
  collisionWorld.resolveCircle(inter.x, inter.z, 1.0, res);
  assert.equal(res.collided, false);
});

test('resolveOBB uses SAT to resolve rotated vehicle overlap cleanly against building walls and boundaries', () => {
  const bld = cityData.buildings[10];
  const halfW = 1.0;
  const halfL = 2.3;
  const angle = Math.PI / 4; // 45-degree rotated car

  // Rotated half-extent along X is (1.0 + 2.3) * cos(45) ~= 2.333m
  const rotatedHalfX = (halfW + halfL) * Math.SQRT1_2;
  const startX = bld.aabb.maxX + rotatedHalfX - 0.5; // penetrating east wall by 0.5m
  const startZ = (bld.aabb.minZ + bld.aabb.maxZ) / 2;

  const res = collisionWorld.resolveOBB(startX, startZ, halfW, halfL, angle);
  assert.equal(res.collided, true);
  assert.equal(res.colliderType, 'building');
  assert.ok(res.pushX > 0.45 && res.pushX < 0.55, `Expected pushX ~ +0.5, got ${res.pushX}`);
  assert.ok(Math.abs(res.normalX - 1) < 1e-4);

  // After applying MTV push-out, OBB must be cleanly separated
  const after = collisionWorld.resolveOBB(
    startX + res.pushX + 0.002,
    startZ + res.pushZ,
    halfW,
    halfL,
    angle
  );
  assert.equal(after.collided, false);

  // Driving past far southern ocean swim boundary must collide with 'boundary'
  const boundaryHit = collisionWorld.resolveOBB(
    0,
    collisionWorld.worldBounds.maxZ + 0.5,
    halfW,
    halfL,
    0
  );
  assert.equal(boundaryHit.collided, true);
  assert.equal(boundaryHit.colliderType, 'boundary');
  assert.ok(boundaryHit.pushZ < 0);

  // Shoreline itself is open so cars & players can freely enter the beach surf
  const waterBounds = createWaterBoundsConfig(cityData);
  const shorelineCheck = collisionWorld.resolveOBB(
    0,
    waterBounds.waterLineZ + 2,
    halfW,
    halfL,
    0
  );
  assert.equal(shorelineCheck.collided, false);
});

test('raycast traverses SpatialHashGrid via DDA and hits nearest building wall accurately', () => {
  const bld = cityData.buildings[5];
  const zMid = (bld.aabb.minZ + bld.aabb.maxZ) / 2;
  const originX = bld.aabb.minX - 6.0;

  const hit: RaycastHit = collisionWorld.raycast(originX, zMid, 1, 0, 50);
  assert.equal(hit.hit, true);
  assert.equal(hit.colliderId, bld.id);
  assert.ok(Math.abs(hit.distance - 6.0) < 1e-3, `Expected distance 6.0, got ${hit.distance}`);
  assert.ok(Math.abs(hit.normalX + 1) < 1e-4);

  // Ray pointing straight down an open avenue segment for 15m should not hit any building
  const inter = cityData.intersections.find((i) => i.col === 5 && i.row === 5)!;
  const clearRay = collisionWorld.raycast(inter.x, inter.z, 1, 0, 15);
  assert.equal(clearRay.hit, false);
});

test('getGroundHeight returns exact elevations and surface types across road, sidewalk, park, sand, and water', () => {
  const out: GroundHeightResult = { height: 0, surface: 'ground' };

  // 1. Road intersection -> y = 0.0, 'road'
  const inter = cityData.intersections.find((i) => i.col === 5 && i.row === 5)!;
  collisionWorld.getGroundHeight(inter.x, inter.z, out);
  assert.equal(out.surface, 'road');
  assert.equal(out.height, CITY_ELEVATIONS.road);

  // 2. Urban block sidewalk edge -> y = 0.18, 'sidewalk'
  const downtownSidewalk = cityData.sidewalks.find((s) => s.zone === 'downtown')!;
  collisionWorld.getGroundHeight(downtownSidewalk.minX + 1.0, downtownSidewalk.minZ + 1.0, out);
  assert.equal(out.surface, 'sidewalk');
  assert.equal(out.height, CITY_ELEVATIONS.sidewalk);

  // 3. Central Park lawn -> 'park'
  const parkBlock = cityData.grid.blocks.find((b) => b.zone === 'park' && b.col === 3)!;
  collisionWorld.getGroundHeight(
    (parkBlock.bounds.minX + parkBlock.bounds.maxX) / 2,
    (parkBlock.bounds.minZ + parkBlock.bounds.maxZ) / 2,
    out
  );
  assert.equal(out.surface, 'park');
  assert.ok(out.height >= CITY_ELEVATIONS.parkGrass);

  // 4. Beach sand -> y = -0.05, 'sand'
  collisionWorld.getGroundHeight(0, cityData.waterfront.promenade.maxZ + 12, out);
  assert.equal(out.surface, 'sand');
  assert.equal(out.height, CITY_ELEVATIONS.ground);

  // 5. Ocean bay -> real sloped seabed below WATER_LEVEL with 'water_deep' surface
  collisionWorld.getGroundHeight(0, cityData.waterfront.beachSand.maxZ + 40, out);
  assert.equal(out.surface, 'water_deep');
  assert.ok(out.height < CITY_ELEVATIONS.water - 1.5, `Expected deep seabed below water, got ${out.height}`);
});

test('registerCityProps adds exact model-fitted hitboxes for all city props, blocks movement, and supports standing on low props', () => {
  const navGraph = new NavigationGraph(cityData);
  const propsLayout = generateCityPropsLayout(cityData, navGraph);
  const worldWithProps = new CollisionWorld(cityData);

  const countBefore = worldWithProps.colliders.length;
  worldWithProps.registerCityProps(propsLayout);
  const countAfter = worldWithProps.colliders.length;

  // Idempotent: calling twice must not duplicate prop colliders
  worldWithProps.registerCityProps(propsLayout);
  assert.equal(worldWithProps.colliders.length, countAfter);

  const propColliders = worldWithProps.colliders.filter((c) => c.type === 'prop');
  const expectedMinProps =
    propsLayout.streetlights.length +
    propsLayout.trafficLights.length +
    propsLayout.parkTrees.length +
    propsLayout.palms.length +
    propsLayout.benches.length +
    propsLayout.trashBins.length +
    propsLayout.highwayBarriers.length +
    propsLayout.fireHydrants.length +
    propsLayout.streetSigns.length;

  assert.ok(
    countAfter - countBefore >= expectedMinProps,
    `Expected >= ${expectedMinProps} newly registered prop+barrier colliders, got ${countAfter - countBefore}`
  );
  assert.ok(
    propColliders.length > 1500,
    `Expected > 1500 'prop' colliders, got ${propColliders.length}`
  );

  // Sample streetlight pole blocks both pedestrian circle and vehicle OBB at ground level
  const pole = propsLayout.streetlights[0];
  const circleRes: CollisionResolution = {
    collided: false,
    pushX: 0,
    pushZ: 0,
    normalX: 0,
    normalZ: 0,
    colliderType: null,
  };
  worldWithProps.resolveCircle(pole.x + 0.1, pole.z, 0.36, circleRes, 0);
  assert.equal(circleRes.collided, true);
  assert.equal(circleRes.colliderType, 'prop');

  const obbRes = worldWithProps.resolveOBB(pole.x, pole.z, 0.98, 2.28, 0);
  assert.equal(obbRes.collided, true);
  assert.equal(obbRes.colliderType, 'prop');

  // Sample low highway barrier (~0.92m tall) blocks at ground level (actorY = 0)
  // AND supports standing on top when player jumps above it (actorY = 0.92m)
  const barrier = propsLayout.highwayBarriers[0];
  assert.ok(barrier, 'Expected highway Jersey barriers');
  worldWithProps.resolveCircle(barrier.x, barrier.z, 0.36, circleRes, 0);
  assert.equal(circleRes.collided, true);

  const supportY = worldWithProps.getLowColliderSupportY(barrier.x, barrier.z, 0.36, 1.0);
  assert.ok(supportY > 0.7 && supportY < 1.35, `Expected standable barrier top ~0.92m, got ${supportY}`);

  // When standing on top of the low barrier, resolveCircle must NOT push player off!
  worldWithProps.resolveCircle(barrier.x, barrier.z, 0.36, circleRes, supportY + 0.02);
  assert.equal(circleRes.collided, false);
});
