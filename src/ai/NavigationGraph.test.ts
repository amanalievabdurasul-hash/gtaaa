import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_CITY_SEED, generateCityLayout } from '../world/CityLayout';
import { NavigationGraph, isPointInsideAABB } from './NavigationGraph';

const cityData = generateCityLayout(DEFAULT_CITY_SEED);
const navGraph = new NavigationGraph(cityData);

test('road graph has zero dead-ends so traffic can circulate infinitely', () => {
  assert.ok(navGraph.roadNodes.length > 1000);
  assert.ok(navGraph.roadEdges.length > 1000);

  for (const node of navGraph.roadNodes) {
    assert.ok(
      node.nextIds.length >= 1,
      `Dead-end road node detected: ${node.id} at (${node.x}, ${node.z})`
    );
    const nextNodes = navGraph.getNextRoadNodes(node.id);
    assert.equal(nextNodes.length, node.nextIds.length);
  }
});

test('road graph enforces right-hand traffic offsets, speed limits, stop lines, and curved turns', () => {
  const stats = navGraph.getStats();
  assert.ok(stats.stopLines > 200);

  const cityStopLines = navGraph.roadNodes.filter((n) => n.isStopLine && !n.isHighway);
  const highwayStopLines = navGraph.roadNodes.filter((n) => n.isStopLine && n.isHighway);

  assert.ok(cityStopLines.length > 0);
  assert.ok(highwayStopLines.length > 0);

  for (const n of cityStopLines) {
    assert.equal(n.speedLimit, 50);
    assert.equal(n.laneIndex, 0);
  }

  const highwayLaneIndices = new Set(highwayStopLines.map((n) => n.laneIndex));
  assert.equal(highwayLaneIndices.has(0), true);
  assert.equal(highwayLaneIndices.has(1), true);
  for (const n of highwayStopLines) {
    assert.equal(n.speedLimit, 100);
  }

  // Smooth multi-point turns exist for both left and right turns
  const rightTurnEdges = navGraph.roadEdges.filter((e) => e.turnType === 'right');
  const leftTurnEdges = navGraph.roadEdges.filter((e) => e.turnType === 'left');
  assert.ok(rightTurnEdges.length > 100);
  assert.ok(leftTurnEdges.length > 100);

  const turnIntermediateNodes = navGraph.roadNodes.filter((n) => n.isTurnPoint);
  assert.ok(turnIntermediateNodes.length > 300);
});

test('pedestrian graph includes sidewalks, Central Park, Waterfront Promenade, and crosswalks', () => {
  const stats = navGraph.getStats();
  assert.ok(stats.pedestrianNodes > 500);
  assert.ok(stats.pedestrianEdges > 500);
  assert.ok(stats.crosswalks > 100);

  const zones = new Set(navGraph.pedestrianNodes.map((n) => n.zone));
  assert.equal(zones.has('sidewalk'), true);
  assert.equal(zones.has('park'), true);
  assert.equal(zones.has('waterfront'), true);

  // Every pedestrian node has at least 2 bidirectional neighbors (no isolated orphan nodes)
  for (const pn of navGraph.pedestrianNodes) {
    assert.ok(pn.neighborIds.length >= 2, `Isolated pedestrian node: ${pn.id}`);
  }
});

test('zero road or pedestrian nodes fall inside any building AABB', () => {
  for (const bld of cityData.buildings) {
    for (const rn of navGraph.roadNodes) {
      assert.equal(
        isPointInsideAABB(rn.x, rn.z, bld.aabb),
        false,
        `Road node ${rn.id} (${rn.x}, ${rn.z}) overlaps building ${bld.id}`
      );
    }
    for (const pn of navGraph.pedestrianNodes) {
      assert.equal(
        isPointInsideAABB(pn.x, pn.z, bld.aabb),
        false,
        `Pedestrian node ${pn.id} (${pn.x}, ${pn.z}) overlaps building ${bld.id}`
      );
    }
  }
});

test('AI query API returns valid random, next, and nearest nodes', () => {
  const randomRoad = navGraph.getRandomRoadNode(() => 0.42);
  assert.ok(randomRoad !== null);
  assert.ok(navGraph.getNextRoadNodes(randomRoad.id).length >= 1);

  const randomPed = navGraph.getRandomPedestrianNode(() => 0.42);
  assert.ok(randomPed !== null);
  assert.ok(navGraph.getNextPedestrianNodes(randomPed.id).length >= 2);

  const nearest = navGraph.getNearestRoadNode(0, 0);
  assert.ok(nearest !== null);
  assert.ok(Math.hypot(nearest.x, nearest.z) < 60);
});
