import assert from 'node:assert/strict';
import test from 'node:test';
import { NavigationGraph } from '../ai/NavigationGraph';
import { DEFAULT_CITY_SEED, generateCityLayout } from '../world/CityLayout';
import {
  GPSPathfinder,
  GPS_ARRIVAL_RADIUS_M,
  GPS_OFF_ROUTE_REROUTE_M,
  classifyDistrictAt,
  formatGpsDistance,
} from './GPSPathfinder';
import {
  createMapProjectionMetrics,
  projectWorldToMap,
  unprojectMapToWorld,
} from '../ui/hud/MinimapBaker';

const cityData = generateCityLayout(DEFAULT_CITY_SEED);
const navGraph = new NavigationGraph(cityData);
const pathfinder = new GPSPathfinder(navGraph);

test('GPSPathfinder computes valid road routes across city districts quickly', () => {
  const t0 = performance.now();
  const route = pathfinder.computeRoute(-80, -80, 120, 140);
  const elapsedMs = performance.now() - t0;

  assert.ok(route !== null, 'Expected a valid GPS route across the city');
  assert.ok(route.points.length >= 3, 'Route should contain snapped road nodes + endpoints');
  assert.ok(
    route.totalDistanceMeters > 100,
    `Expected length > 100m, got ${route.totalDistanceMeters}`
  );
  assert.ok(elapsedMs < 30, `A* route search took too long: ${elapsedMs.toFixed(2)}ms`);

  for (const pt of route.points) {
    assert.ok(Number.isFinite(pt.x) && Number.isFinite(pt.z), 'All route points must be finite');
  }
});

test('GPSPathfinder evaluateProgress detects arrival and off-route reroute accurately', () => {
  const route = pathfinder.computeRoute(-60, -60, 140, 40);
  assert.ok(route !== null);

  const out = {
    remainingMeters: 0,
    offRouteMeters: 0,
    arrived: false,
    closestSegmentIndex: 0,
  };

  // Start point: on route, not arrived
  pathfinder.evaluateProgress(-60, -60, out);
  assert.equal(out.arrived, false);
  assert.ok(out.offRouteMeters <= GPS_OFF_ROUTE_REROUTE_M);
  assert.ok(out.remainingMeters > 50);

  // Within arrival radius of destination
  pathfinder.evaluateProgress(
    route.targetX + GPS_ARRIVAL_RADIUS_M * 0.4,
    route.targetZ,
    out
  );
  assert.equal(out.arrived, true);

  // Far away from any polyline segment -> offRouteMeters > threshold
  pathfinder.evaluateProgress(
    route.targetX + GPS_OFF_ROUTE_REROUTE_M + 260,
    route.targetZ + GPS_OFF_ROUTE_REROUTE_M + 260,
    out
  );
  assert.equal(out.arrived, false);
  assert.ok(out.offRouteMeters > GPS_OFF_ROUTE_REROUTE_M);
});

test('classifyDistrictAt identifies all 5 city districts', () => {
  const blocks = cityData.grid.blocks;

  // 1. Central Park
  const parkBlock = blocks.find((b) => b.zone === 'park');
  assert.ok(parkBlock, 'City layout should include a park block');
  const parkRes = classifyDistrictAt(
    cityData,
    (parkBlock.bounds.minX + parkBlock.bounds.maxX) * 0.5,
    (parkBlock.bounds.minZ + parkBlock.bounds.maxZ) * 0.5
  );
  assert.equal(parkRes.id, 'park');

  // 2. Downtown
  const dtBlock = blocks.find((b) => b.zone === 'downtown');
  assert.ok(dtBlock, 'City layout should include a downtown block');
  const dtRes = classifyDistrictAt(
    cityData,
    (dtBlock.bounds.minX + dtBlock.bounds.maxX) * 0.5,
    (dtBlock.bounds.minZ + dtBlock.bounds.maxZ) * 0.5
  );
  assert.equal(dtRes.id, 'downtown');

  // 3. Waterfront & Pier (south coastline)
  const wfRes = classifyDistrictAt(cityData, 0, cityData.waterfront.promenade.minZ + 18);
  assert.equal(wfRes.id, 'waterfront');

  // 4. Coastal Highway (outer highway ring)
  const hwSeg = cityData.roadSegments.find(
    (s) => s.isHighway && Math.max(s.startZ, s.endZ) < cityData.waterfront.promenade.minZ - 10
  );
  assert.ok(hwSeg, 'City layout should include a highway segment');
  const hwRes = classifyDistrictAt(
    cityData,
    (hwSeg.startX + hwSeg.endX) * 0.5,
    (hwSeg.startZ + hwSeg.endZ) * 0.5
  );
  assert.equal(hwRes.id, 'highway');

  // 5. Residential
  const resBlock = blocks.find((b) => b.zone === 'residential');
  assert.ok(resBlock, 'City layout should include a residential block');
  const resDist = classifyDistrictAt(
    cityData,
    (resBlock.bounds.minX + resBlock.bounds.maxX) * 0.5,
    (resBlock.bounds.minZ + resBlock.bounds.maxZ) * 0.5
  );
  assert.equal(resDist.id, 'residential');
});

test('formatGpsDistance formats meters and kilometers cleanly', () => {
  assert.equal(formatGpsDistance(0), '0 м');
  assert.equal(formatGpsDistance(47), '47 м');
  assert.equal(formatGpsDistance(482), '482 м');
  assert.equal(formatGpsDistance(1240), '1.2 км');
});

test('MinimapBaker projection metrics round-trip world <-> map coordinates accurately', () => {
  const metrics = createMapProjectionMetrics(cityData, 1536);
  const samples = [
    { x: 0, z: 0 },
    { x: -180, z: -140 },
    { x: 240, z: 310 },
    { x: -310, z: 260 },
  ];

  const mp = { x: 0, y: 0 };
  const wp = { x: 0, z: 0 };
  for (const s of samples) {
    projectWorldToMap(metrics, s.x, s.z, mp);
    unprojectMapToWorld(metrics, mp.x, mp.y, wp);
    assert.ok(Math.abs(wp.x - s.x) < 1e-6, `X mismatch: ${wp.x} vs ${s.x}`);
    assert.ok(Math.abs(wp.z - s.z) < 1e-6, `Z mismatch: ${wp.z} vs ${s.z}`);
  }
});
