import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_CITY_SEED, generateCityLayout } from './CityLayout';
import {
  OCEAN_SEABED_MAX_DEPTH_Y,
  POND_MAX_DEPTH,
  POND_WATER_LEVEL,
  WATER_LEVEL,
  computeOceanWaveOffset,
  computeSeabedHeightAt,
  computeWaterSurfaceHeightAt,
  createWaterBoundsConfig,
  isInsideParkPond,
  isWaterAreaAt,
  queryWaterAt,
} from './waterMath';

const cityData = generateCityLayout(DEFAULT_CITY_SEED);
const bounds = createWaterBoundsConfig(cityData);

test('waterMath produces a continuous sloped seabed from beach berm (-0.05m) through shoreline (-0.45m) to deep ocean (-7.5m)', () => {
  // Dry upper beach sand north of shore slope
  const upperBeachY = computeSeabedHeightAt(0, bounds.shoreSlopeStartZ - 4, bounds);
  assert.ok(Math.abs(upperBeachY - (-0.05)) < 1e-4, `Expected -0.05 on upper beach, got ${upperBeachY}`);

  // Exact shoreline waterLineZ must meet WATER_LEVEL (-0.45m) seamlessly!
  const shoreY = computeSeabedHeightAt(0, bounds.waterLineZ, bounds);
  assert.ok(
    Math.abs(shoreY - WATER_LEVEL) < 0.02,
    `Expected seabed at waterLineZ to meet WATER_LEVEL (${WATER_LEVEL}), got ${shoreY}`
  );

  // Mid-slope 35m offshore should be smoothly deeper than shoreline and shallower than max depth
  const midY = computeSeabedHeightAt(0, bounds.waterLineZ + 35, bounds);
  assert.ok(midY < WATER_LEVEL - 1.2 && midY > OCEAN_SEABED_MAX_DEPTH_Y, `Unexpected mid seabed Y: ${midY}`);

  // Far offshore (>= slopeDistance) reaches exact OCEAN_SEABED_MAX_DEPTH_Y (-7.5m)
  const deepY = computeSeabedHeightAt(0, bounds.waterLineZ + 130, bounds);
  assert.ok(
    Math.abs(deepY - OCEAN_SEABED_MAX_DEPTH_Y) < 0.02,
    `Expected deep seabed at ${OCEAN_SEABED_MAX_DEPTH_Y}, got ${deepY}`
  );

  // Monotonically descending from beach slope into ocean
  let prevY = upperBeachY;
  for (let z = bounds.shoreSlopeStartZ; z <= bounds.waterLineZ + 125; z += 5) {
    const curY = computeSeabedHeightAt(0, z, bounds);
    assert.ok(curY <= prevY + 1e-5, `Seabed rose unexpectedly at z=${z}: ${prevY} -> ${curY}`);
    prevY = curY;
  }
});

test('waterMath models Central Park pond basin with smooth 2.2m depth bowl and gentle waves', () => {
  const pond = bounds.pond;
  const cx = (pond.minX + pond.maxX) * 0.5;
  const cz = (pond.minZ + pond.maxZ) * 0.5;

  assert.equal(isInsideParkPond(cx, cz, pond), true);
  assert.equal(isWaterAreaAt(cx, cz, bounds), true);

  const out = { isWater: false, isPond: false, surfaceY: 0, seabedY: 0, depth: 0 };
  queryWaterAt(cx, cz, 1.5, bounds, out);
  assert.equal(out.isWater, true);
  assert.equal(out.isPond, true);
  assert.ok(Math.abs(out.surfaceY - POND_WATER_LEVEL) < 0.1, `Unexpected pond surfaceY: ${out.surfaceY}`);
  const expectedFloor = POND_WATER_LEVEL - POND_MAX_DEPTH;
  assert.ok(
    Math.abs(out.seabedY - expectedFloor) < 0.08,
    `Expected pond center floor near ${expectedFloor}, got ${out.seabedY}`
  );
  assert.ok(out.depth > 2.0 && out.depth < 2.4, `Expected ~2.2m pond depth, got ${out.depth}`);
});

test('ocean waves attenuate cleanly to zero at the shoreline and oscillate smoothly offshore', () => {
  const shoreWave = computeOceanWaveOffset(10, bounds.waterLineZ - 1, 2.5, bounds.waterLineZ);
  assert.equal(shoreWave, 0, 'Waves must be 0 north of shoreline');

  let minH = Infinity;
  let maxH = -Infinity;
  for (let t = 0; t < 12; t += 0.25) {
    const h = computeWaterSurfaceHeightAt(20, bounds.waterLineZ + 40, t, bounds);
    if (h < minH) minH = h;
    if (h > maxH) maxH = h;
  }
  assert.ok(maxH > WATER_LEVEL + 0.05, `Expected positive offshore wave crest, got maxH=${maxH}`);
  assert.ok(minH < WATER_LEVEL - 0.05, `Expected negative offshore wave trough, got minH=${minH}`);
});
