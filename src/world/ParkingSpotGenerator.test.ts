import assert from 'node:assert/strict';
import test from 'node:test';
import { NavigationGraph } from '../ai/NavigationGraph';
import { CollisionWorld } from '../physics/CollisionWorld';
import { DEFAULT_CITY_SEED, generateCityLayout } from './CityLayout';
import {
  PARKING_INTERSECTION_CLEARANCE_M,
  PARKING_SPOT_MIN_SPACING_M,
  generateParkingSpots,
} from './ParkingSpotGenerator';
import { VEHICLE_MANIFEST } from '../vehicles/VehicleManifest';

test('generateParkingSpots produces 60-80 deterministic, collision-free spots across all 4 zones', () => {
  const city = generateCityLayout(DEFAULT_CITY_SEED);
  const nav = new NavigationGraph(city);
  const collisionWorld = new CollisionWorld(city);

  const exclusionZones = [
    { x: 0, z: -20, radius: 18 },
    { x: 0, z: 36, radius: 14 },
  ];

  const spotsA = generateParkingSpots(city, nav, {
    seed: 202620,
    collisionWorld,
    exclusionZones,
  });
  const spotsB = generateParkingSpots(city, nav, {
    seed: 202620,
    collisionWorld,
    exclusionZones,
  });

  // 1. Target count in 60..80 range & 100% deterministic repeatability
  assert.ok(
    spotsA.length >= 60 && spotsA.length <= 80,
    `Expected 60..80 parking spots, got ${spotsA.length}`
  );
  assert.equal(spotsA.length, spotsB.length);
  for (let i = 0; i < spotsA.length; i++) {
    assert.equal(spotsA[i].id, spotsB[i].id);
    assert.equal(spotsA[i].x, spotsB[i].x);
    assert.equal(spotsA[i].z, spotsB[i].z);
    assert.equal(spotsA[i].yaw, spotsB[i].yaw);
    assert.equal(spotsA[i].zone, spotsB[i].zone);
  }

  // 2. Coverage across all 4 city districts
  const zoneCounts: Record<string, number> = {
    waterfront: 0,
    park: 0,
    downtown: 0,
    residential: 0,
  };

  const highwaySegments = city.roadSegments.filter((s) => s.isHighway);
  const obbScratch = {
    collided: false,
    pushX: 0,
    pushZ: 0,
    normalX: 0,
    normalZ: 0,
    colliderType: null,
  };
  const groundScratch = { height: 0, surface: 'road' as const };

  for (let i = 0; i < spotsA.length; i++) {
    const spot = spotsA[i];
    zoneCounts[spot.zone]++;

    // Valid manifest IDs
    assert.ok(spot.preferredTypes.length > 0, `Spot ${spot.id} must have preferredTypes`);
    for (const typeId of spot.preferredTypes) {
      assert.ok(VEHICLE_MANIFEST[typeId], `Unknown preferred manifestId: ${typeId}`);
    }

    // Must sit on road surface & never collide with buildings/props/water
    const ground = collisionWorld.getGroundHeight(spot.x, spot.z, groundScratch);
    assert.equal(ground.surface, 'road', `Spot ${spot.id} must be on road surface, got ${ground.surface}`);

    const obb = collisionWorld.resolveOBB(spot.x, spot.z, 1.05, 2.55, spot.yaw, obbScratch);
    assert.equal(
      obb.collided,
      false,
      `Spot ${spot.id} at (${spot.x}, ${spot.z}) collided with ${obb.colliderType}`
    );

    // Strictly >= 14.5m from every intersection
    for (const inter of city.intersections) {
      const dist = Math.hypot(spot.x - inter.x, spot.z - inter.z);
      assert.ok(
        dist >= PARKING_INTERSECTION_CLEARANCE_M - 0.05,
        `Spot ${spot.id} too close to intersection ${inter.id}: ${dist.toFixed(2)}m`
      );
    }

    // Respect exclusion zones
    for (const ex of exclusionZones) {
      const dist = Math.hypot(spot.x - ex.x, spot.z - ex.z);
      assert.ok(
        dist >= ex.radius - 0.05,
        `Spot ${spot.id} violated exclusion zone (${ex.x}, ${ex.z}): ${dist.toFixed(2)}m`
      );
    }

    // Zero spots on any 4-lane Ring Highway segment
    for (const hw of highwaySegments) {
      const minX = Math.min(hw.startX, hw.endX) - 6;
      const maxX = Math.max(hw.startX, hw.endX) + 6;
      const minZ = Math.min(hw.startZ, hw.endZ) - 6;
      const maxZ = Math.max(hw.startZ, hw.endZ) + 6;
      const insideHighwayBox =
        spot.x >= minX && spot.x <= maxX && spot.z >= minZ && spot.z <= maxZ;
      assert.equal(
        insideHighwayBox,
        false,
        `Spot ${spot.id} at (${spot.x}, ${spot.z}) must NOT lie on highway segment ${hw.id}`
      );
    }

    // Minimum spacing between all pairs of parking spots
    for (let j = i + 1; j < spotsA.length; j++) {
      const other = spotsA[j];
      const dist = Math.hypot(spot.x - other.x, spot.z - other.z);
      assert.ok(
        dist >= PARKING_SPOT_MIN_SPACING_M - 0.05,
        `Spots ${spot.id} and ${other.id} too close: ${dist.toFixed(2)}m`
      );
    }
  }

  assert.ok(zoneCounts.waterfront >= 6, `Expected >=6 waterfront spots, got ${zoneCounts.waterfront}`);
  assert.ok(zoneCounts.park >= 6, `Expected >=6 park spots, got ${zoneCounts.park}`);
  assert.ok(zoneCounts.downtown >= 15, `Expected >=15 downtown spots, got ${zoneCounts.downtown}`);
  assert.ok(
    zoneCounts.residential >= 15,
    `Expected >=15 residential spots, got ${zoneCounts.residential}`
  );
});
