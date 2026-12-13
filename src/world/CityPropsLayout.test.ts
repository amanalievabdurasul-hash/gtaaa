import test from 'node:test';
import assert from 'node:assert/strict';
import { NavigationGraph } from '../ai/NavigationGraph';
import { CollisionWorld } from '../physics/CollisionWorld';
import { DEFAULT_CITY_SEED, generateCityLayout } from './CityLayout';
import { generateCityPropsLayout } from './CityPropsLayout';

test('generateCityPropsLayout is 100% deterministic for the same seed', () => {
  const city = generateCityLayout(DEFAULT_CITY_SEED);
  const nav = new NavigationGraph(city);

  const a = generateCityPropsLayout(city, nav);
  const b = generateCityPropsLayout(city, nav);

  assert.equal(a.streetlights.length, b.streetlights.length);
  assert.equal(a.trafficLights.length, b.trafficLights.length);
  assert.equal(a.parkTrees.length, b.parkTrees.length);
  assert.equal(a.palms.length, b.palms.length);
  assert.equal(a.benches.length, b.benches.length);
  assert.equal(a.trashBins.length, b.trashBins.length);
  assert.equal(a.highwayBarriers.length, b.highwayBarriers.length);
  assert.equal(a.fireHydrants.length, b.fireHydrants.length);
  assert.equal(a.streetSigns.length, b.streetSigns.length);

  assert.deepEqual(a.streetlights[0], b.streetlights[0]);
  assert.deepEqual(a.trafficLights[0], b.trafficLights[0]);
});

test('zero street props stand on road asphalt or intersect any building AABB', () => {
  const city = generateCityLayout(DEFAULT_CITY_SEED);
  const nav = new NavigationGraph(city);
  const collision = new CollisionWorld(city);
  const props = generateCityPropsLayout(city, nav);

  const allGroundProps = [
    ...props.streetlights,
    ...props.trafficLights,
    ...props.parkTrees,
    ...props.palms,
    ...props.benches,
    ...props.trashBins,
    ...props.highwayBarriers,
    ...props.fireHydrants,
    ...props.streetSigns,
  ];

  assert.ok(props.streetlights.length > 200, 'Expected substantial streetlight coverage');
  assert.ok(props.trafficLights.length > 40, 'Expected signalized intersections');
  assert.ok(props.parkTrees.length > 60, 'Expected park and residential trees');
  assert.ok(props.palms.length > 20, 'Expected waterfront palms');
  assert.ok(props.benches.length > 30, 'Expected park and promenade benches');
  assert.ok(props.highwayBarriers.length > 100, 'Expected ring highway barriers');

  const scratch = { height: 0, surface: 'ground' as const };
  for (const prop of allGroundProps) {
    // 1. Never standing on road asphalt
    const ground = collision.getGroundHeight(prop.x, prop.z, scratch);
    assert.notEqual(
      ground.surface,
      'road',
      `Prop at (${prop.x}, ${prop.z}) stands on road asphalt!`
    );

    // 2. Never inside any building AABB
    for (const b of city.buildings) {
      const inside =
        prop.x >= b.aabb.minX &&
        prop.x <= b.aabb.maxX &&
        prop.z >= b.aabb.minZ &&
        prop.z <= b.aabb.maxZ;
      assert.equal(
        inside,
        false,
        `Prop at (${prop.x}, ${prop.z}) intersects building ${b.id}`
      );
    }
  }
});

test('every streetlight cantilever arm points strictly toward road asphalt', () => {
  const city = generateCityLayout(DEFAULT_CITY_SEED);
  const nav = new NavigationGraph(city);
  const collision = new CollisionWorld(city);
  const props = generateCityPropsLayout(city, nav);

  const scratch = { height: 0, surface: 'ground' as const };
  for (const lamp of props.streetlights) {
    // Local +Z arm direction rotated by rotationY is (sin(rotY), cos(rotY))
    const armTipX = lamp.x + Math.sin(lamp.rotationY) * 1.8;
    const armTipZ = lamp.z + Math.cos(lamp.rotationY) * 1.8;
    const groundUnderLamp = collision.getGroundHeight(armTipX, armTipZ, scratch);
    assert.equal(
      groundUnderLamp.surface,
      'road',
      `Streetlight at (${lamp.x}, ${lamp.z}) rotY=${lamp.rotationY} arm tip (${armTipX.toFixed(1)}, ${armTipZ.toFixed(1)}) is over ${groundUnderLamp.surface}, expected road`
    );
  }
});

test('every traffic light faces approaching traffic and its mast arm extends over the road', () => {
  const city = generateCityLayout(DEFAULT_CITY_SEED);
  const nav = new NavigationGraph(city);
  const collision = new CollisionWorld(city);
  const props = generateCityPropsLayout(city, nav);

  const scratch = { height: 0, surface: 'ground' as const };
  for (const tl of props.trafficLights) {
    // Local +Z (signal faces) rotated by rotationY must oppose approaching travel direction
    const faceX = Math.sin(tl.rotationY);
    const faceZ = Math.cos(tl.rotationY);
    const dot = faceX * tl.approachDirX + faceZ * tl.approachDirZ;
    assert.ok(
      dot < -0.95,
      `Traffic light ${tl.id} should face approaching traffic (dot=${dot.toFixed(3)})`
    );

    // Local -X (horizontal mast arm) rotated by rotationY is (-cos(rotY), sin(rotY))
    const armDirX = -Math.cos(tl.rotationY);
    const armDirZ = Math.sin(tl.rotationY);
    const armTipX = tl.x + armDirX * 2.4;
    const armTipZ = tl.z + armDirZ * 2.4;
    const groundUnderSignal = collision.getGroundHeight(armTipX, armTipZ, scratch);
    assert.equal(
      groundUnderSignal.surface,
      'road',
      `Traffic light ${tl.id} mast arm tip (${armTipX.toFixed(1)}, ${armTipZ.toFixed(1)}) is over ${groundUnderSignal.surface}, expected road`
    );
  }
});
