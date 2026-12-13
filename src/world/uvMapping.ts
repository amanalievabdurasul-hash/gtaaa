import * as THREE from 'three';

/**
 * Pure geometry & world-space UV mapping utilities for CityBuilder.
 * Ensures textures tile strictly in real-world meters so windows on a 15m residential
 * house and an 80m downtown skyscraper share identical architectural scale with zero stretching.
 */

export interface BoxWallRoofSplit {
  walls: THREE.BufferGeometry;
  roof: THREE.BufferGeometry;
}

export interface CrosswalkStripeRect {
  cx: number;
  cz: number;
  width: number;
  depth: number;
}

/**
 * Creates a horizontal upward-facing quad at (cx, y, cz) with world-space UVs
 * mapped strictly by world (x / tileMetersX, z / tileMetersZ) so adjacent road
 * segments, intersections, and sidewalks tile seamlessly without seams.
 */
export function createWorldUVHorizontalQuad(
  cx: number,
  y: number,
  cz: number,
  width: number,
  depth: number,
  tileMetersX: number,
  tileMetersZ = tileMetersX
): THREE.BufferGeometry {
  const halfW = width * 0.5;
  const halfD = depth * 0.5;
  const minX = cx - halfW;
  const maxX = cx + halfW;
  const minZ = cz - halfD;
  const maxZ = cz + halfD;

  // Counter-clockwise when viewed from +Y (upward normal 0, 1, 0)
  const positions = new Float32Array([
    minX, y, minZ,
    minX, y, maxZ,
    maxX, y, maxZ,
    maxX, y, minZ,
  ]);

  const normals = new Float32Array([
    0, 1, 0,
    0, 1, 0,
    0, 1, 0,
    0, 1, 0,
  ]);

  const uvs = new Float32Array([
    minX / tileMetersX, minZ / tileMetersZ,
    minX / tileMetersX, maxZ / tileMetersZ,
    maxX / tileMetersX, maxZ / tileMetersZ,
    maxX / tileMetersX, minZ / tileMetersZ,
  ]);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setIndex([0, 1, 2, 0, 2, 3]);
  return geo;
}

/**
 * Creates a solid box with world-metric UVs on all 6 faces (used for sidewalks,
 * curbs, beach slabs, piers, and structural trim).
 */
export function createWorldUVBox(
  cx: number,
  cy: number,
  cz: number,
  width: number,
  height: number,
  depth: number,
  tileMetersU: number,
  tileMetersV = tileMetersU
): THREE.BufferGeometry {
  const geo = new THREE.BoxGeometry(width, height, depth);
  const uv = geo.attributes.uv as THREE.BufferAttribute;
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const norm = geo.attributes.normal as THREE.BufferAttribute;

  const minX = cx - width * 0.5;
  const minZ = cz - depth * 0.5;

  for (let i = 0; i < pos.count; i++) {
    const lx = pos.getX(i);
    const ly = pos.getY(i);
    const lz = pos.getZ(i);
    const nx = norm.getX(i);
    const ny = norm.getY(i);

    if (Math.abs(ny) > 0.5) {
      // Top / bottom faces use world X/Z planar coordinates for seamless tiling
      const wx = cx + lx;
      const wz = cz + lz;
      uv.setXY(i, wx / tileMetersU, wz / tileMetersV);
    } else if (Math.abs(nx) > 0.5) {
      // +X / -X faces span depth horizontally and height vertically
      const uMeters = lz + depth * 0.5;
      const vMeters = ly + height * 0.5;
      uv.setXY(i, (minZ + uMeters) / tileMetersU, vMeters / tileMetersV);
    } else {
      // +Z / -Z faces span width horizontally and height vertically
      const uMeters = lx + width * 0.5;
      const vMeters = ly + height * 0.5;
      uv.setXY(i, (minX + uMeters) / tileMetersU, vMeters / tileMetersV);
    }
  }

  uv.needsUpdate = true;
  geo.translate(cx, cy, cz);
  return geo;
}

/**
 * Splits a building box into:
 * 1) 4 vertical side walls with real-world metric UVs (u = faceSpan / wallTileW, v = height / wallTileH)
 *    anchored at v = 0 along the base of the box so floor lines sit cleanly without stretching.
 * 2) 1 upward-facing roof quad with real-world metric UVs (u = width / roofTile, v = depth / roofTile).
 * Unseen bottom faces are intentionally omitted to save ~16% vertex/triangle budget.
 */
export function createBuildingBoxSplit(
  cx: number,
  cy: number,
  cz: number,
  width: number,
  height: number,
  depth: number,
  wallTileW: number,
  wallTileH: number,
  roofTileMeters: number
): BoxWallRoofSplit {
  const x0 = cx - width * 0.5;
  const x1 = cx + width * 0.5;
  const y0 = cy - height * 0.5;
  const y1 = cy + height * 0.5;
  const z0 = cz - depth * 0.5;
  const z1 = cz + depth * 0.5;

  const uW = width / wallTileW;
  const uD = depth / wallTileW;
  const vH = height / wallTileH;

  // 4 side walls = 16 vertices, 8 triangles (24 indices), strictly CCW outward-facing
  const wallPositions = new Float32Array([
    // +Z front face (normal 0, 0, +1)
    x0, y0, z1,
    x1, y0, z1,
    x1, y1, z1,
    x0, y1, z1,

    // -Z back face (normal 0, 0, -1)
    x1, y0, z0,
    x0, y0, z0,
    x0, y1, z0,
    x1, y1, z0,

    // +X right face (normal +1, 0, 0)
    x1, y0, z1,
    x1, y0, z0,
    x1, y1, z0,
    x1, y1, z1,

    // -X left face (normal -1, 0, 0)
    x0, y0, z0,
    x0, y0, z1,
    x0, y1, z1,
    x0, y1, z0,
  ]);

  const wallNormals = new Float32Array([
    0, 0, 1,  0, 0, 1,  0, 0, 1,  0, 0, 1,
    0, 0, -1, 0, 0, -1, 0, 0, -1, 0, 0, -1,
    1, 0, 0,  1, 0, 0,  1, 0, 0,  1, 0, 0,
    -1, 0, 0, -1, 0, 0, -1, 0, 0, -1, 0, 0,
  ]);

  // V=0 at wall bottom, V=vH at wall top; U=0..uW or 0..uD proportional to wall width/depth in meters
  const wallUvs = new Float32Array([
    0, 0,   uW, 0,   uW, vH,   0, vH,
    0, 0,   uW, 0,   uW, vH,   0, vH,
    0, 0,   uD, 0,   uD, vH,   0, vH,
    0, 0,   uD, 0,   uD, vH,   0, vH,
  ]);

  const wallIndices = [
    0, 1, 2,   0, 2, 3,
    4, 5, 6,   4, 6, 7,
    8, 9, 10,  8, 10, 11,
    12, 13, 14, 12, 14, 15,
  ];

  const walls = new THREE.BufferGeometry();
  walls.setAttribute('position', new THREE.BufferAttribute(wallPositions, 3));
  walls.setAttribute('normal', new THREE.BufferAttribute(wallNormals, 3));
  walls.setAttribute('uv', new THREE.BufferAttribute(wallUvs, 2));
  walls.setIndex(wallIndices);

  const roof = createWorldUVHorizontalQuad(cx, y1, cz, width, depth, roofTileMeters, roofTileMeters);

  return { walls, roof };
}

/**
 * Generates crisp white zebra crosswalk stripe rectangles strictly on the asphalt span
 * between two sidewalk PedestrianNode endpoints (ax, az) -> (bx, bz).
 * Trims ends by `curbTrimFromNode` so painted bars never overlap raised sidewalks.
 */
export function buildCrosswalkStripeRects(
  ax: number,
  az: number,
  bx: number,
  bz: number,
  options?: {
    curbTrimFromNode?: number;
    stripeLength?: number;
    stripeWidth?: number;
    stripePitch?: number;
  }
): CrosswalkStripeRect[] {
  const curbTrim = options?.curbTrimFromNode ?? 2.35;
  const stripeLen = options?.stripeLength ?? 2.8;
  const stripeW = options?.stripeWidth ?? 0.56;
  const pitch = options?.stripePitch ?? 1.16;

  const dx = bx - ax;
  const dz = bz - az;
  const isHorizontalCrossing = Math.abs(dx) >= Math.abs(dz);
  const totalDist = isHorizontalCrossing ? Math.abs(dx) : Math.abs(dz);
  const usableSpan = totalDist - curbTrim * 2;
  if (usableSpan < stripeW) return [];

  const count = Math.max(2, Math.floor((usableSpan + (pitch - stripeW)) / pitch));
  const occupied = (count - 1) * pitch + stripeW;
  const startOffset = (totalDist - occupied) * 0.5 + stripeW * 0.5;

  const rects: CrosswalkStripeRect[] = [];

  if (isHorizontalCrossing) {
    const minX = Math.min(ax, bx);
    const centerZ = (az + bz) * 0.5;
    for (let i = 0; i < count; i++) {
      rects.push({
        cx: minX + startOffset + i * pitch,
        cz: centerZ,
        width: stripeW,
        depth: stripeLen,
      });
    }
  } else {
    const minZ = Math.min(az, bz);
    const centerX = (ax + bx) * 0.5;
    for (let i = 0; i < count; i++) {
      rects.push({
        cx: centerX,
        cz: minZ + startOffset + i * pitch,
        width: stripeLen,
        depth: stripeW,
      });
    }
  }

  return rects;
}
