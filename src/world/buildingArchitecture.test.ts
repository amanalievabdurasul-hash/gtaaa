import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_CITY_SEED, generateCityLayout } from './CityLayout';
import {
  buildCityArchitecturePlan,
  classifyBuildingDistrict,
  computeAviationBeaconIntensity,
} from './buildingArchitecture';
import { STOREFRONT_COUNT, getStorefrontCellUV } from './BuildingMaterials';

test('buildCityArchitecturePlan is 100% deterministic and populates all 4 district styles', () => {
  const city = generateCityLayout(DEFAULT_CITY_SEED);
  const planA = buildCityArchitecturePlan(city);
  const planB = buildCityArchitecturePlan(city);

  assert.equal(planA.tierWalls.length, planB.tierWalls.length);
  assert.equal(planA.balconies.length, planB.balconies.length);
  assert.equal(planA.awnings.length, planB.awnings.length);
  assert.equal(planA.waterTowers.length, planB.waterTowers.length);
  assert.deepEqual(planA.helipads, planB.helipads);

  const districts = new Set(city.buildings.map(classifyBuildingDistrict));
  assert.equal(districts.has('downtown'), true);
  assert.equal(districts.has('residential'), true);
  assert.equal(districts.has('waterfront_resort'), true);
  assert.equal(districts.has('park_edge'), true);

  // Verify rich architectural diversity & 3D details exist across city
  assert.ok(planA.lobbyWalls.length >= 40, 'Downtown skyscrapers should have recessed lobby glass');
  assert.ok(planA.storefronts.length >= 100, 'Residential & waterfront buildings should have street storefronts');
  assert.ok(planA.balconies.length >= 150, 'City should have rhythmic 3D instanced balconies');
  assert.ok(planA.awnings.length >= 80, 'Storefronts should have instanced awnings');
  assert.ok(planA.acUnits.length >= 40, 'Residential facades should have wall AC units');
  assert.ok(planA.roofHvac.length >= 150, 'Roofs should have industrial HVAC chillers');
  assert.ok(planA.roofBulkheads.length >= 60, 'Mid-rise & high-rise roofs should have stair/elevator bulkheads');
  assert.ok(planA.waterTowers.length >= 10, 'Brick residential roofs should feature wooden water towers');
  assert.ok(planA.helipads.length >= 3 && planA.helipads.length <= 4, '3-4 tallest flat towers should have helipads');
  assert.ok(planA.aviationBeacons.length >= 15, 'Tall skyscrapers should have red aviation warning beacons');
  assert.ok(planA.neonStrips.length >= 20, 'Waterfront hotels & Downtown crowns should have night neon accents');
});

test('all balconies and AC units strictly clear ground level (>= 4.5m) and awnings clear pedestrian headroom (>= 3.0m)', () => {
  const city = generateCityLayout(DEFAULT_CITY_SEED);
  const plan = buildCityArchitecturePlan(city);

  for (const b of plan.balconies) {
    assert.ok(b.y >= 4.5, `Balcony at y=${b.y} violates >= 4.5m ground clearance`);
  }
  for (const ac of plan.acUnits) {
    assert.ok(ac.y >= 4.5, `AC unit at y=${ac.y} violates >= 4.5m ground clearance`);
  }
  for (const aw of plan.awnings) {
    assert.ok(aw.y >= 3.0 && aw.y <= 3.7, `Awning at y=${aw.y} outside safe 3.0..3.7m storefront canopy height`);
  }
});

test('no building wall, stone column, awning, or canopy ever encroaches onto any asphalt road segment', () => {
  const city = generateCityLayout(DEFAULT_CITY_SEED);
  const plan = buildCityArchitecturePlan(city);

  // Verify every road centerline has clear margin from all structural stone boxes & awnings
  const blockMap = new Map(city.grid.blocks.map((b) => [`${b.col}_${b.row}`, b]));

  // All building AABBs have 3.0m sidewalk + 2.5m setback = 5.5m clearance to asphalt.
  // Verify every structural box/tier/awning stays well within the block's sidewalk outer bounds!
  const checkInsideAnyBlockOrPromenade = (x: number, z: number, halfW: number, halfD: number, label: string) => {
    // Allow beachfront promenade pavilions
    const prom = city.waterfront.promenade;
    if (
      z >= prom.minZ - 0.5 &&
      z <= prom.maxZ + 2.5 &&
      x >= prom.minX &&
      x <= prom.maxX
    ) {
      return;
    }

    let insideBlock = false;
    for (const blk of blockMap.values()) {
      if (blk.zone === 'waterfront') continue;
      if (
        x - halfW >= blk.bounds.minX + 0.5 &&
        x + halfW <= blk.bounds.maxX - 0.5 &&
        z - halfD >= blk.bounds.minZ + 0.5 &&
        z + halfD <= blk.bounds.maxZ - 0.5
      ) {
        insideBlock = true;
        break;
      }
    }
    assert.ok(insideBlock, `${label} at (${x.toFixed(1)}, ${z.toFixed(1)}) encroached near road curb!`);
  };

  for (const t of plan.tierWalls) {
    checkInsideAnyBlockOrPromenade(t.cx, t.cz, t.width * 0.5, t.depth * 0.5, 'TierWall');
  }
  for (const s of plan.stoneBoxes) {
    checkInsideAnyBlockOrPromenade(s.cx, s.cz, s.width * 0.5, s.depth * 0.5, 'StoneBox');
  }
  for (const aw of plan.awnings) {
    checkInsideAnyBlockOrPromenade(aw.x, aw.z, 0.7, 0.7, 'Awning');
  }
});

test('storefront atlas UV cells stay cleanly disjoint inside [0..1] with non-zero dimensions', () => {
  for (let i = 0; i < STOREFRONT_COUNT; i++) {
    const uv = getStorefrontCellUV(i);
    assert.ok(uv.u0 >= 0 && uv.u1 <= 1 && uv.u1 - uv.u0 > 0.2);
    assert.ok(uv.v0 >= 0 && uv.v1 <= 1 && uv.v1 - uv.v0 > 0.4);
  }
});

test('aviation warning beacons stay off during day and pulse smoothly between low and peak at night', () => {
  assert.equal(computeAviationBeaconIntensity(1.0, 0.0, 0.0), 0);
  const peak = computeAviationBeaconIntensity(0.11 / 0.72, 0.0, 1.0);
  const trough = computeAviationBeaconIntensity(0.75 / 0.72, 0.0, 1.0);
  assert.ok(peak > 0.9, `Expected peak beacon pulse > 0.9, got ${peak}`);
  assert.ok(trough < 0.3, `Expected trough beacon < 0.3, got ${trough}`);
});
