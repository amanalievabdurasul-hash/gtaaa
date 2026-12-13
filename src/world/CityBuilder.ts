import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { NavigationGraph } from '../ai/NavigationGraph';
import { AABB2D, CITY_ELEVATIONS, CityData } from './CityLayout';
import {
  BuildingArchitecturePlan,
  FacadeMaterialBucket,
  RGBTuple,
  StorefrontWallSpec,
  buildCityArchitecturePlan,
} from './buildingArchitecture';
import { BuildingDetailsBuilder } from './BuildingDetailsBuilder';
import { BuildingMaterials, getStorefrontCellUV } from './BuildingMaterials';
import { ProceduralTextures } from './ProceduralTextures';
import {
  buildCrosswalkStripeRects,
  createBuildingBoxSplit,
  createWorldUVBox,
  createWorldUVHorizontalQuad,
} from './uvMapping';
import { createWaterBoundsConfig } from './waterMath';

// Strict elevation for white pedestrian zebra crosswalks (above road 0.0 & markings 0.02, below sidewalk 0.18)
const CROSSWALK_ELEVATION = 0.025;

// Real-world metric UV tile sizes (meters per 1.0 UV repeat)
// Carefully calibrated so 1 floor = 3.2-3.5m across every building regardless of total height!
const TILE_METERS = {
  asphalt: 8,
  sidewalk: 4,
  grass: 10,
  sand: 10,
  roof: 12,
  stoneTrim: 6,
  lobbyWallW: 10,
  lobbyWallH: 6,
  downtownWallW: 14, // 6 bays = 2.33m bay, 4 floors = 3.5m floor height
  downtownWallH: 14,
  residentialWallW: 12.8, // 4 bays = 3.2m bay, 4 floors = 3.2m floor height
  residentialWallH: 12.8,
  coastalWallW: 13.2, // 4 bays = 3.3m bay, 4 floors = 3.3m floor height
  coastalWallH: 13.2,
} as const;

export interface CityBuilderOptions {
  shadowMapSize?: number;
  isMobile?: boolean;
  maxAnisotropy?: number;
  navigationGraph?: NavigationGraph;
}

/** Stamps a uniform RGB vertex color attribute onto a BufferGeometry so multiple architectural tints merge into 1 Draw Call. */
function applyVertexTint(geo: THREE.BufferGeometry, tint: RGBTuple): THREE.BufferGeometry {
  const count = geo.attributes.position.count;
  const colors = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    colors[i * 3] = tint.r;
    colors[i * 3 + 1] = tint.g;
    colors[i * 3 + 2] = tint.b;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return geo;
}

/**
 * Generates an outward-facing strip of metric-width (~4.5m) storefront bays mapped cleanly to
 * distinct cells of STOREFRONT_CATALOG (zero stretching of doors, windows, or signs!).
 */
function createStorefrontStripGeometry(spec: StorefrontWallSpec): THREE.BufferGeometry {
  const targetBayW = 4.5;
  const bayCount = Math.max(1, Math.round(spec.span / targetBayW));
  const bayW = spec.span / bayCount;
  const startOff = -spec.span * 0.5;

  const vertCount = bayCount * 4;
  const positions = new Float32Array(vertCount * 3);
  const normals = new Float32Array(vertCount * 3);
  const uvs = new Float32Array(vertCount * 2);
  const indices: number[] = [];

  // Push outward by 0.03m from plinth core so storefront glass never Z-fights with ground stone
  const eps = 0.03;
  let nx = 0;
  let nz = 0;
  if (spec.face === 'S') nz = 1;
  else if (spec.face === 'N') nz = -1;
  else if (spec.face === 'E') nx = 1;
  else nx = -1;

  for (let b = 0; b < bayCount; b++) {
    const a0 = startOff + b * bayW;
    const a1 = a0 + bayW;
    const cell = getStorefrontCellUV(spec.startCatalogIndex + b * spec.seedStep);

    let x0 = spec.x;
    let z0 = spec.z;
    let x1 = spec.x;
    let z1 = spec.z;

    // Oriented strictly CCW when viewed from outside so text signs always read left-to-right!
    if (spec.face === 'S') {
      x0 = spec.x + a0;
      x1 = spec.x + a1;
      z0 = spec.z + eps;
      z1 = spec.z + eps;
    } else if (spec.face === 'N') {
      x0 = spec.x + a1;
      x1 = spec.x + a0;
      z0 = spec.z - eps;
      z1 = spec.z - eps;
    } else if (spec.face === 'E') {
      x0 = spec.x + eps;
      x1 = spec.x + eps;
      z0 = spec.z + a1;
      z1 = spec.z + a0;
    } else {
      x0 = spec.x - eps;
      x1 = spec.x - eps;
      z0 = spec.z + a0;
      z1 = spec.z + a1;
    }

    const baseV = b * 4;
    const pOff = baseV * 3;
    // Bottom-left, bottom-right, top-right, top-left
    positions[pOff + 0] = x0;
    positions[pOff + 1] = spec.y0;
    positions[pOff + 2] = z0;

    positions[pOff + 3] = x1;
    positions[pOff + 4] = spec.y0;
    positions[pOff + 5] = z1;

    positions[pOff + 6] = x1;
    positions[pOff + 7] = spec.y1;
    positions[pOff + 8] = z1;

    positions[pOff + 9] = x0;
    positions[pOff + 10] = spec.y1;
    positions[pOff + 11] = z0;

    for (let k = 0; k < 4; k++) {
      normals[pOff + k * 3 + 0] = nx;
      normals[pOff + k * 3 + 1] = 0;
      normals[pOff + k * 3 + 2] = nz;
    }

    const uOff = baseV * 2;
    uvs[uOff + 0] = cell.u0;
    uvs[uOff + 1] = cell.v0;
    uvs[uOff + 2] = cell.u1;
    uvs[uOff + 3] = cell.v0;
    uvs[uOff + 4] = cell.u1;
    uvs[uOff + 5] = cell.v1;
    uvs[uOff + 6] = cell.u0;
    uvs[uOff + 7] = cell.v1;

    indices.push(baseV, baseV + 1, baseV + 2, baseV, baseV + 2, baseV + 3);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  return geo;
}

/** Creates a single horizontal quad mapped [0..1]x[0..1] for rooftop helipad markings. */
function createUnitHorizontalQuad(
  cx: number,
  y: number,
  cz: number,
  size: number
): THREE.BufferGeometry {
  const h = size * 0.5;
  const positions = new Float32Array([
    cx - h, y, cz - h,
    cx - h, y, cz + h,
    cx + h, y, cz + h,
    cx + h, y, cz - h,
  ]);
  const normals = new Float32Array([
    0, 1, 0,
    0, 1, 0,
    0, 1, 0,
    0, 1, 0,
  ]);
  const uvs = new Float32Array([0, 0, 0, 1, 1, 1, 1, 0]);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setIndex([0, 1, 2, 0, 2, 3]);
  return geo;
}

/**
 * Cleanly subtracts an inner 2D AABB hole (e.g. Central Park pond basin) from an outer 2D AABB,
 * returning 1..4 disjoint non-overlapping rectangles with zero Z-fighting.
 */
function subtractRect2D(outer: AABB2D, hole: AABB2D): AABB2D[] {
  const ix0 = Math.max(outer.minX, hole.minX);
  const ix1 = Math.min(outer.maxX, hole.maxX);
  const iz0 = Math.max(outer.minZ, hole.minZ);
  const iz1 = Math.min(outer.maxZ, hole.maxZ);
  if (ix1 - ix0 <= 0.01 || iz1 - iz0 <= 0.01) {
    return [outer];
  }

  const out: AABB2D[] = [];
  // North strip (full outer width)
  if (iz0 - outer.minZ > 0.05) {
    out.push({ minX: outer.minX, maxX: outer.maxX, minZ: outer.minZ, maxZ: iz0 });
  }
  // South strip (full outer width)
  if (outer.maxZ - iz1 > 0.05) {
    out.push({ minX: outer.minX, maxX: outer.maxX, minZ: iz1, maxZ: outer.maxZ });
  }
  // West strip (middle band)
  if (ix0 - outer.minX > 0.05) {
    out.push({ minX: outer.minX, maxX: ix0, minZ: iz0, maxZ: iz1 });
  }
  // East strip (middle band)
  if (outer.maxX - ix1 > 0.05) {
    out.push({ minX: ix1, maxX: outer.maxX, minZ: iz0, maxZ: iz1 });
  }
  return out;
}

/**
 * Builds the entire 1000x1000m 5-zone GTA-style 3D city from CityData using:
 * - Procedural ground/road/sidewalk/grass/sand PBR textures
 * - Multi-tier photorealistic district architecture (BuildingMaterials + BuildingFacadeShader)
 * - Metric-scaled Storefront Atlas, Ground AO + 3D Interior Room Parallax
 * - InstancedMesh 3D facade & rooftop details (BuildingDetailsBuilder)
 * All static geometry is merged by material via mergeGeometries to stay well within 60 FPS draw-call budgets.
 */
export class CityBuilder {
  public readonly root = new THREE.Group();
  public readonly proceduralTextures: ProceduralTextures;
  public readonly buildingMaterials: BuildingMaterials;
  public readonly buildingDetails: BuildingDetailsBuilder;
  public readonly architecturePlan: BuildingArchitecturePlan;

  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly materials: THREE.Material[] = [];
  private currentNightFactor = 0;

  constructor(scene: THREE.Scene, cityData: CityData, options: CityBuilderOptions = {}) {
    this.root.name = 'CityWorldRoot';

    const isMobile = options.isMobile ?? false;
    const maxAnisotropy = options.maxAnisotropy ?? 4;

    // Generate cached procedural HTML5 Canvas PBR textures for roads/sidewalks/nature
    this.proceduralTextures = new ProceduralTextures({
      isMobile,
      maxAnisotropy,
    });

    // Generate upgraded architectural PBR material library (with Ground AO + 3D Interior Parallax)
    this.buildingMaterials = new BuildingMaterials({
      isMobile,
      maxAnisotropy,
    });

    // Compute deterministic multi-tier architectural & 3D instanced detail plan (100% preserving CityLayout AABBs)
    this.architecturePlan = buildCityArchitecturePlan(cityData);

    this.buildGroundAndWater(cityData);
    this.buildRoadNetwork(cityData);
    this.buildRoadMarkings(cityData);
    this.buildPedestrianCrosswalks(cityData, options.navigationGraph);
    this.buildSidewalksAndPark(cityData);
    this.buildArchitecturalBuildings(this.architecturePlan);

    // Build all 3D instanced balconies, awnings, AC units, HVAC, bulkheads, water towers, antennas & beacons
    this.buildingDetails = new BuildingDetailsBuilder(this.architecturePlan, {
      isMobile,
      maxAnisotropy,
    });
    this.root.add(this.buildingDetails.root);

    scene.add(this.root);
  }

  private trackGeometry<T extends THREE.BufferGeometry>(geo: T): T {
    this.geometries.push(geo);
    return geo;
  }

  private trackMaterial<T extends THREE.Material>(mat: T): T {
    this.materials.push(mat);
    return mat;
  }

  /**
   * Merges an array of temporary BufferGeometries into a single tracked BufferGeometry
   * and disposes every intermediate piece immediately.
   */
  private mergeAndTrack(parts: THREE.BufferGeometry[]): THREE.BufferGeometry | null {
    if (parts.length === 0) return null;
    const merged = mergeGeometries(parts, false);
    for (const part of parts) {
      part.dispose();
    }
    if (!merged) return null;
    merged.computeBoundingSphere();
    return this.trackGeometry(merged);
  }

  private createHorizontalQuad(
    cx: number,
    y: number,
    cz: number,
    width: number,
    depth: number,
    tileMeters = 8
  ): THREE.BufferGeometry {
    return createWorldUVHorizontalQuad(cx, y, cz, width, depth, tileMeters, tileMeters);
  }

  private createPositionedBox(
    cx: number,
    cy: number,
    cz: number,
    width: number,
    height: number,
    depth: number,
    tileMeters = 8
  ): THREE.BufferGeometry {
    return createWorldUVBox(cx, cy, cz, width, height, depth, tileMeters, tileMeters);
  }

  /**
   * Base earth apron (y = -0.05, cleanly cut around Central Park pond basin)
   * and flat upper golden beachfront sand (ending seamlessly at shoreSlopeStartZ
   * where WaterSystem's continuous sloped seabed takes over).
   */
  private buildGroundAndWater(cityData: CityData): void {
    const { promenade, beachSand } = cityData.waterfront;
    const { grass, sand } = this.proceduralTextures.textures;
    const waterBounds = createWaterBoundsConfig(cityData);

    const inlandRect: AABB2D = {
      minX: -1600,
      maxX: 1600,
      minZ: -1650,
      maxZ: promenade.maxZ,
    };
    const inlandParts: THREE.BufferGeometry[] = [];
    for (const piece of subtractRect2D(inlandRect, cityData.park.pond)) {
      inlandParts.push(
        this.createHorizontalQuad(
          (piece.minX + piece.maxX) * 0.5,
          CITY_ELEVATIONS.ground,
          (piece.minZ + piece.maxZ) * 0.5,
          piece.maxX - piece.minX,
          piece.maxZ - piece.minZ,
          TILE_METERS.grass * 2
        )
      );
    }
    const inlandGeo = this.mergeAndTrack(inlandParts);
    if (inlandGeo) {
      const inlandMat = this.trackMaterial(
        new THREE.MeshStandardMaterial({
          color: 0xaab4a2,
          map: grass.map,
          roughnessMap: grass.roughnessMap,
          bumpMap: grass.bumpMap,
          bumpScale: 0.03,
          roughness: 1.0,
          metalness: 0.02,
        })
      );
      const inlandMesh = new THREE.Mesh(inlandGeo, inlandMat);
      inlandMesh.name = 'BaseEarthGround';
      inlandMesh.receiveShadow = true;
      this.root.add(inlandMesh);
    }

    const flatSandMaxZ = Math.min(beachSand.maxZ, waterBounds.shoreSlopeStartZ);
    const sandW = beachSand.maxX - beachSand.minX;
    const sandD = Math.max(1.0, flatSandMaxZ - beachSand.minZ);
    const sandGeo = this.trackGeometry(
      this.createPositionedBox(
        (beachSand.minX + beachSand.maxX) / 2,
        CITY_ELEVATIONS.ground - 0.25,
        (beachSand.minZ + flatSandMaxZ) / 2,
        sandW,
        0.5,
        sandD,
        TILE_METERS.sand
      )
    );
    const sandMat = this.trackMaterial(
      new THREE.MeshStandardMaterial({
        color: 0xffffff,
        map: sand.map,
        roughnessMap: sand.roughnessMap,
        bumpMap: sand.bumpMap,
        bumpScale: 0.06,
        roughness: 1.0,
        metalness: 0.02,
      })
    );
    const sandMesh = new THREE.Mesh(sandGeo, sandMat);
    sandMesh.name = 'WaterfrontBeachSand';
    sandMesh.receiveShadow = true;
    this.root.add(sandMesh);
  }

  /**
   * Builds disjoint intersection and segment asphalt quads at strictly y = 0.0 (1 draw call).
   */
  private buildRoadNetwork(cityData: CityData): void {
    const roadParts: THREE.BufferGeometry[] = [];
    const intersectionById = new Map(cityData.intersections.map((i) => [i.id, i]));
    const { asphalt } = this.proceduralTextures.textures;

    for (const inter of cityData.intersections) {
      roadParts.push(
        this.createHorizontalQuad(
          inter.x,
          CITY_ELEVATIONS.road,
          inter.z,
          inter.roadWidthZ,
          inter.roadWidthX,
          TILE_METERS.asphalt
        )
      );
    }

    for (const seg of cityData.roadSegments) {
      const from = intersectionById.get(seg.fromIntersectionId)!;
      const to = intersectionById.get(seg.toIntersectionId)!;

      if (seg.direction === 'EW') {
        const x0 = from.x + from.roadWidthZ / 2;
        const x1 = to.x - to.roadWidthZ / 2;
        const len = x1 - x0;
        if (len > 0.1) {
          roadParts.push(
            this.createHorizontalQuad(
              (x0 + x1) / 2,
              CITY_ELEVATIONS.road,
              seg.startZ,
              len,
              seg.width,
              TILE_METERS.asphalt
            )
          );
        }
      } else {
        const z0 = from.z + from.roadWidthX / 2;
        const z1 = to.z - to.roadWidthX / 2;
        const len = z1 - z0;
        if (len > 0.1) {
          roadParts.push(
            this.createHorizontalQuad(
              seg.startX,
              CITY_ELEVATIONS.road,
              (z0 + z1) / 2,
              seg.width,
              len,
              TILE_METERS.asphalt
            )
          );
        }
      }
    }

    const mergedRoads = this.mergeAndTrack(roadParts);
    if (!mergedRoads) return;

    const asphaltMat = this.trackMaterial(
      new THREE.MeshStandardMaterial({
        color: 0xffffff,
        map: asphalt.map,
        roughnessMap: asphalt.roughnessMap,
        bumpMap: asphalt.bumpMap,
        bumpScale: 0.045,
        roughness: 1.0,
        metalness: 0.05,
      })
    );

    const roadMesh = new THREE.Mesh(mergedRoads, asphaltMat);
    roadMesh.name = 'CityRoadAsphalt';
    roadMesh.receiveShadow = true;
    this.root.add(roadMesh);
  }

  /**
   * Builds double-yellow centerlines and white dashed lane / edge markings at y = 0.02 (2 draw calls).
   */
  private buildRoadMarkings(cityData: CityData): void {
    const yellowParts: THREE.BufferGeometry[] = [];
    const whiteParts: THREE.BufferGeometry[] = [];
    const intersectionById = new Map(cityData.intersections.map((i) => [i.id, i]));
    const y = CITY_ELEVATIONS.markings;

    const lineW = 0.18;
    const doubleOffset = 0.22;
    const dashLen = 4.2;
    const dashPeriod = 8.4;
    const crosswalkSetback = 3.3;

    for (const seg of cityData.roadSegments) {
      const from = intersectionById.get(seg.fromIntersectionId)!;
      const to = intersectionById.get(seg.toIntersectionId)!;

      if (seg.direction === 'EW') {
        const x0 = from.x + from.roadWidthZ / 2 + crosswalkSetback;
        const x1 = to.x - to.roadWidthZ / 2 - crosswalkSetback;
        const len = x1 - x0;
        if (len <= 2) continue;

        const cx = (x0 + x1) / 2;
        const z = seg.startZ;

        yellowParts.push(
          this.createHorizontalQuad(cx, y, z - doubleOffset, len, lineW),
          this.createHorizontalQuad(cx, y, z + doubleOffset, len, lineW)
        );

        const edgeOffset = seg.width / 2 - 1.05;
        whiteParts.push(
          this.createHorizontalQuad(cx, y, z - edgeOffset, len, 0.16),
          this.createHorizontalQuad(cx, y, z + edgeOffset, len, 0.16)
        );

        const dashOffsets = seg.isHighway ? [-4.6, 4.6] : [-3.4, 3.4];
        for (const dz of dashOffsets) {
          for (let cursor = x0 + 1.0; cursor + dashLen < x1 - 1.0; cursor += dashPeriod) {
            whiteParts.push(
              this.createHorizontalQuad(cursor + dashLen / 2, y, z + dz, dashLen, 0.15)
            );
          }
        }
      } else {
        const z0 = from.z + from.roadWidthX / 2 + crosswalkSetback;
        const z1 = to.z - to.roadWidthX / 2 - crosswalkSetback;
        const len = z1 - z0;
        if (len <= 2) continue;

        const cz = (z0 + z1) / 2;
        const x = seg.startX;

        yellowParts.push(
          this.createHorizontalQuad(x - doubleOffset, y, cz, lineW, len),
          this.createHorizontalQuad(x + doubleOffset, y, cz, lineW, len)
        );

        const edgeOffset = seg.width / 2 - 1.05;
        whiteParts.push(
          this.createHorizontalQuad(x - edgeOffset, y, cz, 0.16, len),
          this.createHorizontalQuad(x + edgeOffset, y, cz, 0.16, len)
        );

        const dashOffsets = seg.isHighway ? [-4.6, 4.6] : [-3.4, 3.4];
        for (const dx of dashOffsets) {
          for (let cursor = z0 + 1.0; cursor + dashLen < z1 - 1.0; cursor += dashPeriod) {
            whiteParts.push(
              this.createHorizontalQuad(x + dx, y, cursor + dashLen / 2, 0.15, dashLen)
            );
          }
        }
      }
    }

    const mergedYellow = this.mergeAndTrack(yellowParts);
    if (mergedYellow) {
      const yellowMat = this.trackMaterial(
        new THREE.MeshStandardMaterial({
          color: 0xeab308,
          roughness: 0.72,
          metalness: 0.04,
        })
      );
      const yellowMesh = new THREE.Mesh(mergedYellow, yellowMat);
      yellowMesh.name = 'RoadMarkingsYellow';
      this.root.add(yellowMesh);
    }

    const mergedWhite = this.mergeAndTrack(whiteParts);
    if (mergedWhite) {
      const whiteMat = this.trackMaterial(
        new THREE.MeshStandardMaterial({
          color: 0xe2e8f0,
          roughness: 0.72,
          metalness: 0.04,
        })
      );
      const whiteMesh = new THREE.Mesh(mergedWhite, whiteMat);
      whiteMesh.name = 'RoadMarkingsWhite';
      this.root.add(whiteMesh);
    }
  }

  /**
   * Builds crisp white pedestrian zebra crosswalks at y = 0.025 (1 draw call).
   */
  private buildPedestrianCrosswalks(cityData: CityData, navigationGraph?: NavigationGraph): void {
    const zebraParts: THREE.BufferGeometry[] = [];
    const seenKeys = new Set<string>();

    const addCrosswalkBetween = (ax: number, az: number, bx: number, bz: number) => {
      const key =
        ax < bx || (ax === bx && az <= bz)
          ? `${ax.toFixed(1)},${az.toFixed(1)}_${bx.toFixed(1)},${bz.toFixed(1)}`
          : `${bx.toFixed(1)},${bz.toFixed(1)}_${ax.toFixed(1)},${az.toFixed(1)}`;
      if (seenKeys.has(key)) return;
      seenKeys.add(key);

      const stripes = buildCrosswalkStripeRects(ax, az, bx, bz, {
        curbTrimFromNode: 2.35,
        stripeLength: 2.6,
        stripeWidth: 0.56,
        stripePitch: 1.16,
      });

      for (const s of stripes) {
        zebraParts.push(
          this.createHorizontalQuad(s.cx, CROSSWALK_ELEVATION, s.cz, s.width, s.depth, 4)
        );
      }
    };

    if (navigationGraph) {
      for (const edge of navigationGraph.pedestrianEdges) {
        if (!edge.isCrosswalk) continue;
        const from = navigationGraph.getPedestrianNode(edge.fromId);
        const to = navigationGraph.getPedestrianNode(edge.toId);
        if (!from || !to) continue;
        addCrosswalkBetween(from.x, from.z, to.x, to.z);
      }
    } else {
      const byCoord = new Map<string, (typeof cityData.sidewalks)[number]>();
      for (const sw of cityData.sidewalks) {
        if (sw.zone !== 'waterfront') byCoord.set(`${sw.col}_${sw.row}`, sw);
      }
      const urbanRows = cityData.grid.rows - 1;
      for (let r = 0; r < urbanRows; r++) {
        for (let c = 0; c < cityData.grid.cols; c++) {
          const curr = byCoord.get(`${c}_${r}`);
          if (!curr) continue;
          const inset = curr.sidewalkWidth * 0.5;
          const east = byCoord.get(`${c + 1}_${r}`);
          if (east) {
            addCrosswalkBetween(curr.maxX - inset, curr.minZ + inset, east.minX + inset, east.minZ + inset);
            addCrosswalkBetween(curr.maxX - inset, curr.maxZ - inset, east.minX + inset, east.maxZ - inset);
          }
          const south = byCoord.get(`${c}_${r + 1}`);
          if (south) {
            addCrosswalkBetween(curr.minX + inset, curr.maxZ - inset, south.minX + inset, south.minZ + inset);
            addCrosswalkBetween(curr.maxX - inset, curr.maxZ - inset, south.maxX - inset, south.minZ + inset);
          }
        }
      }
    }

    const mergedZebras = this.mergeAndTrack(zebraParts);
    if (!mergedZebras) return;

    const zebraMat = this.trackMaterial(
      new THREE.MeshStandardMaterial({
        color: 0xf1f5f9,
        roughness: 0.76,
        metalness: 0.02,
      })
    );
    const zebraMesh = new THREE.Mesh(mergedZebras, zebraMat);
    zebraMesh.name = 'CityCrosswalksZebra';
    zebraMesh.receiveShadow = true;
    this.root.add(zebraMesh);
  }

  /**
   * Raised sidewalks/curbs (y = 0.18), Central Park & courtyard grass (y = 0.20),
   * park pedestrian paths (y = 0.22), and Central Park pond stone coping.
   */
  private buildSidewalksAndPark(cityData: CityData): void {
    const { sidewalk, grass } = this.proceduralTextures.textures;

    const sidewalkParts: THREE.BufferGeometry[] = [];
    const curbHeight = CITY_ELEVATIONS.sidewalk + 0.02;
    const curbCenterY = CITY_ELEVATIONS.sidewalk - curbHeight / 2;

    const pondHole = cityData.park.pond;
    for (const sw of cityData.sidewalks) {
      for (const piece of subtractRect2D(sw, pondHole)) {
        const w = piece.maxX - piece.minX;
        const d = piece.maxZ - piece.minZ;
        sidewalkParts.push(
          this.createPositionedBox(
            (piece.minX + piece.maxX) / 2,
            curbCenterY,
            (piece.minZ + piece.maxZ) / 2,
            w,
            curbHeight,
            d,
            TILE_METERS.sidewalk
          )
        );
      }
    }

    const mergedSidewalks = this.mergeAndTrack(sidewalkParts);
    if (mergedSidewalks) {
      const sidewalkMat = this.trackMaterial(
        new THREE.MeshStandardMaterial({
          color: 0xffffff,
          map: sidewalk.map,
          roughnessMap: sidewalk.roughnessMap,
          bumpMap: sidewalk.bumpMap,
          bumpScale: 0.04,
          roughness: 1.0,
          metalness: 0.03,
        })
      );
      const sidewalkMesh = new THREE.Mesh(mergedSidewalks, sidewalkMat);
      sidewalkMesh.name = 'CitySidewalks';
      sidewalkMesh.receiveShadow = true;
      this.root.add(sidewalkMesh);
    }

    const grassParts: THREE.BufferGeometry[] = [];
    for (const pad of cityData.park.grassPads) {
      for (const piece of subtractRect2D(pad, pondHole)) {
        grassParts.push(
          this.createHorizontalQuad(
            (piece.minX + piece.maxX) / 2,
            CITY_ELEVATIONS.parkGrass,
            (piece.minZ + piece.maxZ) / 2,
            piece.maxX - piece.minX,
            piece.maxZ - piece.minZ,
            TILE_METERS.grass
          )
        );
      }
    }
    const mergedGrass = this.mergeAndTrack(grassParts);
    if (mergedGrass) {
      const grassMat = this.trackMaterial(
        new THREE.MeshStandardMaterial({
          color: 0xffffff,
          map: grass.map,
          roughnessMap: grass.roughnessMap,
          bumpMap: grass.bumpMap,
          bumpScale: 0.05,
          roughness: 1.0,
          metalness: 0.02,
        })
      );
      const grassMesh = new THREE.Mesh(mergedGrass, grassMat);
      grassMesh.name = 'ParkAndCourtyardGrass';
      grassMesh.receiveShadow = true;
      this.root.add(grassMesh);
    }

    const pathParts: THREE.BufferGeometry[] = [];
    for (const walk of cityData.park.walkways) {
      pathParts.push(
        this.createHorizontalQuad(
          (walk.minX + walk.maxX) / 2,
          CITY_ELEVATIONS.parkPath,
          (walk.minZ + walk.maxZ) / 2,
          walk.maxX - walk.minX,
          walk.maxZ - walk.minZ,
          TILE_METERS.sidewalk
        )
      );
    }

    const pond: AABB2D = cityData.park.pond;
    const pondW = pond.maxX - pond.minX;
    const pondD = pond.maxZ - pond.minZ;
    const pondCx = (pond.minX + pond.maxX) / 2;
    const pondCz = (pond.minZ + pond.maxZ) / 2;
    const rimT = 1.1;
    pathParts.push(
      this.createPositionedBox(
        pondCx,
        0.26,
        pond.minZ - rimT / 2,
        pondW + rimT * 2,
        0.14,
        rimT,
        TILE_METERS.sidewalk
      ),
      this.createPositionedBox(
        pondCx,
        0.26,
        pond.maxZ + rimT / 2,
        pondW + rimT * 2,
        0.14,
        rimT,
        TILE_METERS.sidewalk
      ),
      this.createPositionedBox(
        pond.minX - rimT / 2,
        0.26,
        pondCz,
        rimT,
        0.14,
        pondD,
        TILE_METERS.sidewalk
      ),
      this.createPositionedBox(
        pond.maxX + rimT / 2,
        0.26,
        pondCz,
        rimT,
        0.14,
        pondD,
        TILE_METERS.sidewalk
      )
    );

    const mergedPaths = this.mergeAndTrack(pathParts);
    if (mergedPaths) {
      const pathMat = this.trackMaterial(
        new THREE.MeshStandardMaterial({
          color: 0xded9cc,
          map: sidewalk.map,
          roughnessMap: sidewalk.roughnessMap,
          bumpMap: sidewalk.bumpMap,
          bumpScale: 0.035,
          roughness: 1.0,
          metalness: 0.03,
        })
      );
      const pathMesh = new THREE.Mesh(mergedPaths, pathMat);
      pathMesh.name = 'ParkWalkways';
      pathMesh.receiveShadow = true;
      this.root.add(pathMesh);
    }
  }

  private getBucketTileScale(bucket: FacadeMaterialBucket): { w: number; h: number } {
    switch (bucket) {
      case 'downtownGlass':
      case 'downtownStone':
        return { w: TILE_METERS.downtownWallW, h: TILE_METERS.downtownWallH };
      case 'coastalDeco':
        return { w: TILE_METERS.coastalWallW, h: TILE_METERS.coastalWallH };
      case 'residentialBrick':
      case 'residentialModern':
      default:
        return { w: TILE_METERS.residentialWallW, h: TILE_METERS.residentialWallH };
    }
  }

  private getBucketMaterial(bucket: FacadeMaterialBucket): THREE.MeshStandardMaterial {
    switch (bucket) {
      case 'downtownGlass':
        return this.buildingMaterials.downtownGlassMat;
      case 'downtownStone':
        return this.buildingMaterials.downtownStoneMat;
      case 'residentialBrick':
        return this.buildingMaterials.residentialBrickMat;
      case 'residentialModern':
        return this.buildingMaterials.residentialModernMat;
      case 'coastalDeco':
        return this.buildingMaterials.coastalDecoMat;
    }
  }

  /**
   * Merges all upgraded multi-tier district architecture (Downtown 3-tier skyscrapers,
   * Residential mid-rises with storefronts/cornices/parapets, Miami Art-Deco Waterfront hotels)
   * strictly grouped by material -> ONLY 11 Draw Calls for every wall, column, parapet,
   * storefront, lobby, roof, neon accent & helipad across the ENTIRE 1000x1000m city!
   */
  private buildArchitecturalBuildings(plan: BuildingArchitecturePlan): void {
    const facadeBuckets: Record<FacadeMaterialBucket, THREE.BufferGeometry[]> = {
      downtownGlass: [],
      downtownStone: [],
      residentialBrick: [],
      residentialModern: [],
      coastalDeco: [],
    };
    const stoneParts: THREE.BufferGeometry[] = [];
    const lobbyParts: THREE.BufferGeometry[] = [];
    const storefrontParts: THREE.BufferGeometry[] = [];
    const roofParts: THREE.BufferGeometry[] = [];
    const neonParts: THREE.BufferGeometry[] = [];
    const helipadParts: THREE.BufferGeometry[] = [];

    // 1. Multi-tier building shafts + overhanging roof cornices + 4-sided recessed parapet roofs
    for (const tier of plan.tierWalls) {
      const tile = this.getBucketTileScale(tier.bucket);
      const wallTopY = tier.hasParapetRoof ? tier.y1 - tier.parapetHeight : tier.y1;
      const wallH = Math.max(0.5, wallTopY - tier.y0);
      const wallCy = tier.y0 + wallH * 0.5;

      const split = createBuildingBoxSplit(
        tier.cx,
        wallCy,
        tier.cz,
        tier.width,
        wallH,
        tier.depth,
        tile.w,
        tile.h,
        TILE_METERS.roof
      );
      applyVertexTint(split.walls, tier.tint);
      facadeBuckets[tier.bucket].push(split.walls);

      if (tier.hasParapetRoof) {
        // Discard flat top cap — place recessed roof deck strictly inside the 4 parapet walls!
        split.roof.dispose();

        const pH = tier.parapetHeight;
        const pT = Math.min(tier.parapetThickness, Math.min(tier.width, tier.depth) * 0.2);
        const innerW = Math.max(1.0, tier.width - pT * 2);
        const innerD = Math.max(1.0, tier.depth - pT * 2);
        const deckY = wallTopY + 0.12;

        roofParts.push(
          this.createHorizontalQuad(tier.cx, deckY, tier.cz, innerW + 0.2, innerD + 0.2, TILE_METERS.roof)
        );

        // Overhanging sculptural roof cornice beneath parapet (catches crisp sunlight micro-shadow!)
        if (tier.corniceHeight > 0.05 && tier.corniceOverhang > 0.02) {
          const cGeo = this.createPositionedBox(
            tier.cx,
            wallTopY - tier.corniceHeight * 0.35,
            tier.cz,
            tier.width + tier.corniceOverhang * 2,
            tier.corniceHeight,
            tier.depth + tier.corniceOverhang * 2,
            TILE_METERS.stoneTrim
          );
          stoneParts.push(applyVertexTint(cGeo, tier.parapetTint));
        }

        // 4-sided raised architectural parapet walls framing the recessed roof deck
        const pCy = wallTopY + pH * 0.5;
        const halfW = tier.width * 0.5;
        const halfD = tier.depth * 0.5;
        stoneParts.push(
          applyVertexTint(
            this.createPositionedBox(
              tier.cx,
              pCy,
              tier.cz + halfD - pT * 0.5,
              tier.width,
              pH,
              pT,
              TILE_METERS.stoneTrim
            ),
            tier.parapetTint
          ),
          applyVertexTint(
            this.createPositionedBox(
              tier.cx,
              pCy,
              tier.cz - halfD + pT * 0.5,
              tier.width,
              pH,
              pT,
              TILE_METERS.stoneTrim
            ),
            tier.parapetTint
          ),
          applyVertexTint(
            this.createPositionedBox(
              tier.cx + halfW - pT * 0.5,
              pCy,
              tier.cz,
              pT,
              pH,
              innerD,
              TILE_METERS.stoneTrim
            ),
            tier.parapetTint
          ),
          applyVertexTint(
            this.createPositionedBox(
              tier.cx - halfW + pT * 0.5,
              pCy,
              tier.cz,
              pT,
              pH,
              innerD,
              TILE_METERS.stoneTrim
            ),
            tier.parapetTint
          )
        );
      } else {
        roofParts.push(split.roof);
      }
    }

    // 2. Architectural stone elements: Downtown stylobates, perimeter columns, pilasters, cornices, Art-Deco eyebrows
    for (const s of plan.stoneBoxes) {
      const box = this.createPositionedBox(
        s.cx,
        s.cy,
        s.cz,
        s.width,
        s.height,
        s.depth,
        TILE_METERS.stoneTrim
      );
      stoneParts.push(applyVertexTint(box, s.tint));
    }

    // 3. Recessed panoramic Downtown 2-story lobby glass walls
    for (const lob of plan.lobbyWalls) {
      const h = Math.max(0.5, lob.y1 - lob.y0);
      const split = createBuildingBoxSplit(
        lob.cx,
        lob.y0 + h * 0.5,
        lob.cz,
        lob.width,
        h,
        lob.depth,
        TILE_METERS.lobbyWallW,
        TILE_METERS.lobbyWallH,
        TILE_METERS.roof
      );
      lobbyParts.push(split.walls);
      split.roof.dispose();
    }

    // 4. Street-level Storefront Atlas bays (metric 4.5m width, crisp signs & lit interiors)
    for (const sf of plan.storefronts) {
      storefrontParts.push(createStorefrontStripGeometry(sf));
    }

    // 5. Night-glowing Skyscraper crown contours & Waterfront Art-Deco vertical neon strips
    for (const neon of plan.neonStrips) {
      const box = this.createPositionedBox(
        neon.cx,
        neon.cy,
        neon.cz,
        neon.width,
        neon.height,
        neon.depth,
        4
      );
      neonParts.push(applyVertexTint(box, neon.color));
    }

    // 6. Procedural "H" rooftop helipads on 4 tallest flat Downtown towers
    for (const pad of plan.helipads) {
      helipadParts.push(createUnitHorizontalQuad(pad.cx, pad.y, pad.cz, pad.size));
    }

    // Emit 5 merged PBR facade meshes (with Ground AO + 3D Interior Parallax)
    const bucketKeys: FacadeMaterialBucket[] = [
      'downtownGlass',
      'downtownStone',
      'residentialBrick',
      'residentialModern',
      'coastalDeco',
    ];
    for (const key of bucketKeys) {
      const merged = this.mergeAndTrack(facadeBuckets[key]);
      if (!merged) continue;
      const mesh = new THREE.Mesh(merged, this.getBucketMaterial(key));
      mesh.name = `CityBuildings_${key}`;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      this.root.add(mesh);
    }

    // Emit merged Stone Podiums / Columns / Pilasters / Cornices / Parapets (1 Draw Call)
    const mergedStone = this.mergeAndTrack(stoneParts);
    if (mergedStone) {
      const stoneMesh = new THREE.Mesh(mergedStone, this.buildingMaterials.podiumStoneMat);
      stoneMesh.name = 'CityBuildingStoneTrim';
      stoneMesh.castShadow = true;
      stoneMesh.receiveShadow = true;
      this.root.add(stoneMesh);
    }

    // Emit merged Panoramic Downtown Lobby Glass (1 Draw Call)
    const mergedLobby = this.mergeAndTrack(lobbyParts);
    if (mergedLobby) {
      const lobbyMesh = new THREE.Mesh(mergedLobby, this.buildingMaterials.lobbyGlassMat);
      lobbyMesh.name = 'CityBuildingLobbyGlass';
      lobbyMesh.castShadow = false;
      lobbyMesh.receiveShadow = true;
      this.root.add(lobbyMesh);
    }

    // Emit merged Street-Level Storefronts Atlas (1 Draw Call)
    const mergedStorefronts = this.mergeAndTrack(storefrontParts);
    if (mergedStorefronts) {
      const sfMesh = new THREE.Mesh(mergedStorefronts, this.buildingMaterials.storefrontMat);
      sfMesh.name = 'CityBuildingStorefronts';
      sfMesh.castShadow = false;
      sfMesh.receiveShadow = true;
      this.root.add(sfMesh);
    }

    // Emit merged Recessed Roof Decks (1 Draw Call)
    const mergedRoofs = this.mergeAndTrack(roofParts);
    if (mergedRoofs) {
      const roofMesh = new THREE.Mesh(mergedRoofs, this.buildingMaterials.roofMat);
      roofMesh.name = 'CityBuildingRoofs';
      roofMesh.castShadow = true;
      roofMesh.receiveShadow = true;
      this.root.add(roofMesh);
    }

    // Emit merged Crown Contours & Waterfront Art-Deco Neon Accents (1 Draw Call)
    const mergedNeon = this.mergeAndTrack(neonParts);
    if (mergedNeon) {
      const neonMesh = new THREE.Mesh(mergedNeon, this.buildingMaterials.neonAccentMat);
      neonMesh.name = 'CityBuildingNeonAccents';
      neonMesh.castShadow = false;
      neonMesh.receiveShadow = false;
      this.root.add(neonMesh);
    }

    // Emit merged Rooftop Helipads (1 Draw Call)
    const mergedHelipads = this.mergeAndTrack(helipadParts);
    if (mergedHelipads) {
      const heliMesh = new THREE.Mesh(mergedHelipads, this.buildingMaterials.helipadMat);
      heliMesh.name = 'CityBuildingHelipads';
      heliMesh.castShadow = false;
      heliMesh.receiveShadow = true;
      this.root.add(heliMesh);
    }
  }

  /**
   * Smoothly ramps lit apartment/office windows, storefronts, lobbies, and Art-Deco/crown neon
   * with nightFactor (0 = day, 1 = night). Strictly 0 allocations per frame.
   */
  public setWindowGlow(nightFactor: number): void {
    this.currentNightFactor = Math.max(0, Math.min(1, nightFactor));
    this.buildingMaterials.setNightFactor(this.currentNightFactor);
  }

  /**
   * Steps lightweight city architectural animations (blinking skyscraper red aviation beacons at night).
   * Strictly 0 heap allocations per frame.
   */
  public update(dt: number): void {
    this.buildingDetails.update(dt, this.currentNightFactor);
  }

  public dispose(): void {
    for (const geo of this.geometries) {
      geo.dispose();
    }
    for (const mat of this.materials) {
      mat.dispose();
    }
    this.buildingDetails.dispose();
    this.buildingMaterials.dispose();
    this.proceduralTextures.dispose();
    this.geometries.length = 0;
    this.materials.length = 0;
    this.root.clear();
  }
}
