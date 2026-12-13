import test from 'node:test';
import assert from 'node:assert/strict';
import { CollisionWorld } from '../physics/CollisionWorld';
import { CITY_ELEVATIONS, DEFAULT_CITY_SEED, generateCityLayout } from './CityLayout';
import {
  PIER_DECK_ELEVATION,
  evaluatePierSurfaceHeight,
  generateWaterfrontLayout,
} from './WaterfrontLayout';

test('generateWaterfrontLayout builds parapets with clean openings for stairs and piers', () => {
  const city = generateCityLayout(DEFAULT_CITY_SEED);
  const wf = generateWaterfrontLayout(city);

  assert.ok(wf.parapetSegments.length >= 6, 'Expected multiple promenade parapet sections');
  assert.ok(wf.beachStairs.length >= 4, 'Expected multiple beach staircase accesses');
  assert.equal(wf.piers.length, 2, 'Expected 2 scenic ocean piers');

  // Verify no parapet segment blocks any beach staircase or pier entrance
  for (const seg of wf.parapetSegments) {
    for (const stair of wf.beachStairs) {
      const overlaps = seg.minX < stair.maxX - 0.01 && seg.maxX > stair.minX + 0.01;
      assert.equal(overlaps, false, `Parapet ${seg.id} overlaps beach stairs`);
    }
    for (const pier of wf.piers) {
      const overlaps = seg.minX < pier.bounds.maxX - 0.01 && seg.maxX > pier.bounds.minX + 0.01;
      assert.equal(overlaps, false, `Parapet ${seg.id} overlaps pier ${pier.id}`);
    }
  }

  // Verify piers extend 60+ meters into ocean beyond beach shoreline
  for (const pier of wf.piers) {
    const oceanReach = pier.deckEndZ - city.waterfront.beachSand.maxZ;
    assert.ok(oceanReach >= 60, `Expected pier ${pier.id} to reach >=60m into ocean, got ${oceanReach}m`);
    assert.equal(pier.railingColliders.length, 3, 'Each pier must have west, east, and ocean-tip railings');
    assert.ok(pier.lanterns.length >= 8, 'Expected pier lantern posts along both sides');
  }
});

test('CollisionWorld registers parapet & pier railing colliders and returns exact pier deck height', () => {
  const city = generateCityLayout(DEFAULT_CITY_SEED);
  const wf = generateWaterfrontLayout(city);
  const collision = new CollisionWorld(city);

  const pier = wf.piers[0];
  const centerX = (pier.bounds.minX + pier.bounds.maxX) * 0.5;
  const midOceanZ = pier.deckEndZ - 25;

  // 1. Center of wooden pier over the ocean must return pier deck elevation & surface 'pier'
  const deckGround = collision.getGroundHeight(centerX, midOceanZ);
  assert.equal(deckGround.surface, 'pier');
  assert.ok(Math.abs(deckGround.height - PIER_DECK_ELEVATION) < 1e-4);

  // 2. Ramp midpoint smoothly interpolates between sidewalk (0.18) and pier deck (0.68)
  const rampMidZ = (pier.rampStartZ + pier.rampEndZ) * 0.5;
  const rampGround = collision.getGroundHeight(centerX, rampMidZ);
  assert.equal(rampGround.surface, 'pier');
  const expectedMid = (CITY_ELEVATIONS.sidewalk + PIER_DECK_ELEVATION) * 0.5;
  assert.ok(Math.abs(rampGround.height - expectedMid) < 0.02);
  assert.ok(Math.abs(evaluatePierSurfaceHeight(pier, rampMidZ) - expectedMid) < 0.01);

  // 3. Driving/walking down the center of the pier past the beach shoreline must NOT be blocked by water barrier
  const shorelineZ = city.waterfront.beachSand.maxZ - 2;
  const clearCheck = collision.resolveCircle(centerX, shorelineZ, 1.0);
  assert.equal(clearCheck.collided, false, 'Center of wooden pier should be clear to drive/walk across shoreline');

  // 4. Touching the pier's west railing must collide cleanly
  const railHit = collision.resolveCircle(pier.bounds.minX + 0.45, midOceanZ, 0.5);
  assert.equal(railHit.collided, true, 'Pier west railing should block entities from falling into ocean');

  // 5. Touching a promenade concrete parapet must collide cleanly
  const parapet = wf.parapetSegments[0];
  const parapetCx = (parapet.minX + parapet.maxX) * 0.5;
  const parapetHit = collision.resolveCircle(parapetCx, parapet.minZ - 0.1, 0.5);
  assert.equal(parapetHit.collided, true, 'Promenade concrete parapet should be a solid collider');
});
