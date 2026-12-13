import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCrosswalkStripeRects,
  createBuildingBoxSplit,
  createWorldUVHorizontalQuad,
} from './uvMapping';

test('createBuildingBoxSplit scales wall UVs strictly by real meters so 15m and 80m buildings share window scale', () => {
  const tileW = 16;
  const tileH = 16;
  const roofTile = 12;

  const small = createBuildingBoxSplit(0, 7.5, 0, 16, 15, 12, tileW, tileH, roofTile);
  const tall = createBuildingBoxSplit(0, 40, 0, 24, 80, 18, tileW, tileH, roofTile);

  const smallUv = small.walls.attributes.uv;
  const tallUv = tall.walls.attributes.uv;

  // Front face (+Z): vertex 0=(0,0), vertex 1=(uW,0), vertex 2=(uW,vH), vertex 3=(0,vH)
  const smallDensityU = smallUv.getX(1) / 16;
  const smallDensityV = smallUv.getY(2) / 15;
  const tallDensityU = tallUv.getX(1) / 24;
  const tallDensityV = tallUv.getY(2) / 80;

  assert.ok(Math.abs(smallDensityU - 1 / tileW) < 1e-6);
  assert.ok(Math.abs(tallDensityU - 1 / tileW) < 1e-6);
  assert.ok(Math.abs(smallDensityV - 1 / tileH) < 1e-6);
  assert.ok(Math.abs(tallDensityV - 1 / tileH) < 1e-6);

  // Side face (+X, vertices 8..11) uses depth along U
  assert.ok(Math.abs(smallUv.getX(9) - 12 / tileW) < 1e-6);
  assert.ok(Math.abs(tallUv.getX(9) - 18 / tileW) < 1e-6);

  // Roof quad sits strictly at top Y = cy + height/2 and spans width/roofTile x depth/roofTile
  const tallRoofPos = tall.roof.attributes.position;
  for (let i = 0; i < tallRoofPos.count; i++) {
    assert.ok(Math.abs(tallRoofPos.getY(i) - 80) < 1e-6);
  }
  const tallRoofUv = tall.roof.attributes.uv;
  assert.ok(Math.abs(tallRoofUv.getX(2) - tallRoofUv.getX(0) - 24 / roofTile) < 1e-6);
  assert.ok(Math.abs(tallRoofUv.getY(2) - tallRoofUv.getY(0) - 18 / roofTile) < 1e-6);

  small.walls.dispose();
  small.roof.dispose();
  tall.walls.dispose();
  tall.roof.dispose();
});

test('createWorldUVHorizontalQuad produces seamless world-space UVs across adjacent road quads', () => {
  // Two adjacent asphalt quads touching at x = 10
  const left = createWorldUVHorizontalQuad(5, 0, 0, 10, 14, 8);
  const right = createWorldUVHorizontalQuad(15, 0, 0, 10, 14, 8);

  const leftUv = left.attributes.uv;
  const rightUv = right.attributes.uv;

  // Vertex 3 of left (maxX=10, minZ=-7) must match Vertex 0 of right (minX=10, minZ=-7)
  assert.ok(Math.abs(leftUv.getX(3) - rightUv.getX(0)) < 1e-6);
  assert.ok(Math.abs(leftUv.getY(3) - rightUv.getY(0)) < 1e-6);

  left.dispose();
  right.dispose();
});

test('buildCrosswalkStripeRects places zebra stripes cleanly inside asphalt bounds clear of sidewalks', () => {
  // Two sidewalk pedestrian nodes across a 14m street: curbs at x=0 and x=14, nodes inset 1.5m -> x=-1.5 and x=15.5
  const stripes = buildCrosswalkStripeRects(-1.5, 20, 15.5, 20);
  assert.ok(stripes.length >= 8, `Expected at least 8 zebra stripes across 14m street, got ${stripes.length}`);

  for (const s of stripes) {
    // Every stripe must remain strictly inside asphalt [0, 14]
    assert.ok(s.cx - s.width * 0.5 > 0.2, `Stripe minX ${s.cx - s.width * 0.5} overlapped west curb`);
    assert.ok(s.cx + s.width * 0.5 < 13.8, `Stripe maxX ${s.cx + s.width * 0.5} overlapped east curb`);
    assert.equal(s.cz, 20);
  }

  // Vertical crossing across 20m highway: curbs at z=0 and z=20, nodes at z=-1.5 and z=21.5
  const hwyStripes = buildCrosswalkStripeRects(40, -1.5, 40, 21.5);
  assert.ok(hwyStripes.length > stripes.length, '20m highway crosswalk should have more stripes than 14m street');
  for (const s of hwyStripes) {
    assert.ok(s.cz - s.depth * 0.5 > 0.2);
    assert.ok(s.cz + s.depth * 0.5 < 19.8);
    assert.equal(s.cx, 40);
  }
});
