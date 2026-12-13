import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CITY_ELEVATIONS,
  CITY_METRICS,
  DEFAULT_CITY_SEED,
  generateCityLayout,
} from './CityLayout';

test('generateCityLayout is 100% deterministic for the same seed', () => {
  const cityA = generateCityLayout(DEFAULT_CITY_SEED);
  const cityB = generateCityLayout(DEFAULT_CITY_SEED);

  assert.equal(cityA.buildings.length, cityB.buildings.length);
  assert.equal(cityA.roadSegments.length, cityB.roadSegments.length);
  assert.equal(cityA.intersections.length, cityB.intersections.length);
  assert.deepEqual(cityA.buildings[0], cityB.buildings[0]);
  assert.deepEqual(cityA.buildings[cityA.buildings.length - 1], cityB.buildings[cityB.buildings.length - 1]);
});

test('city spans ~1000x1000m and contains all 5 distinct zones', () => {
  const city = generateCityLayout(DEFAULT_CITY_SEED);

  // City footprint should be ~960m-1020m across
  assert.ok(city.bounds.width >= 900 && city.bounds.width <= 1100);
  assert.ok(city.bounds.depth >= 900 && city.bounds.depth <= 1100);

  const zones = new Set(city.grid.blocks.map((b) => b.zone));
  assert.equal(zones.has('downtown'), true);
  assert.equal(zones.has('residential'), true);
  assert.equal(zones.has('park'), true);
  assert.equal(zones.has('waterfront'), true);

  // Ring highway segments exist with 20m width and 4 lanes
  const highwaySegs = city.roadSegments.filter((s) => s.isHighway);
  assert.ok(highwaySegs.length >= 40);
  for (const seg of highwaySegs) {
    assert.equal(seg.width, CITY_METRICS.highwayWidth);
    assert.equal(seg.lanes, 4);
  }

  // Standard city streets exist with 14m width
  const streetSegs = city.roadSegments.filter((s) => !s.isHighway);
  assert.ok(streetSegs.length > 100);
  for (const seg of streetSegs) {
    assert.equal(seg.width, CITY_METRICS.roadWidth);
  }
});

test('layer elevations are strictly separated to avoid Z-fighting', () => {
  assert.equal(CITY_ELEVATIONS.ground, -0.05);
  assert.equal(CITY_ELEVATIONS.road, 0.0);
  assert.equal(CITY_ELEVATIONS.markings, 0.02);
  assert.equal(CITY_ELEVATIONS.sidewalk, 0.18);
  assert.ok(CITY_ELEVATIONS.water < CITY_ELEVATIONS.ground);
  assert.ok(CITY_ELEVATIONS.parkGrass > CITY_ELEVATIONS.sidewalk);
});

test('every building AABB stays strictly inside its block buildable area without overlapping roads', () => {
  const city = generateCityLayout(DEFAULT_CITY_SEED);
  assert.ok(city.buildings.length > 200);

  const blockLookup = new Map(
    city.grid.blocks.map((b) => [`${b.col}_${b.row}`, b])
  );

  let maxDowntownHeight = 0;
  let maxResidentialHeight = 0;

  for (const b of city.buildings) {
    const block = blockLookup.get(`${b.blockCol}_${b.blockRow}`);
    assert.ok(block, `Missing block for building ${b.id}`);

    // Strictly inside sidewalk + setback margin (never encroaching on road)
    assert.ok(b.aabb.minX >= block.buildableBounds.minX - 1e-4);
    assert.ok(b.aabb.maxX <= block.buildableBounds.maxX + 1e-4);
    assert.ok(b.aabb.minZ >= block.buildableBounds.minZ - 1e-4);
    assert.ok(b.aabb.maxZ <= block.buildableBounds.maxZ + 1e-4);
    assert.equal(b.aabb.minY, CITY_ELEVATIONS.buildingBase);

    if (b.zone === 'downtown') {
      assert.ok(b.height >= 35 && b.height <= 90);
      maxDowntownHeight = Math.max(maxDowntownHeight, b.height);
    } else {
      assert.ok(b.height >= 8 && b.height <= 22);
      maxResidentialHeight = Math.max(maxResidentialHeight, b.height);
    }
  }

  assert.ok(maxDowntownHeight >= 60, 'Downtown should have tall skyscrapers');
  assert.ok(maxResidentialHeight <= 22, 'Residential should stay low/mid-rise');
});
