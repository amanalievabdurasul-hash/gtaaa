import {
  AABB2D,
  CITY_ELEVATIONS,
  CityData,
} from '../world/CityLayout';
import {
  WaterfrontPierSpec,
  evaluatePierSurfaceHeight,
  generateWaterfrontLayout,
} from '../world/WaterfrontLayout';
import type { CityPropsLayoutData } from '../world/CityPropsLayout';
import {
  POND_WATER_LEVEL,
  WATER_LEVEL,
  WaterBoundsConfig,
  computeSeabedHeightAt,
  createWaterBoundsConfig,
  isInsideParkPond,
} from '../world/waterMath';
import { SpatialBoxItem, SpatialHashGrid } from './SpatialHashGrid';

export type StaticColliderType = 'building' | 'boundary' | 'water' | 'barrier' | 'prop';
export type GroundSurfaceType =
  | 'road'
  | 'sidewalk'
  | 'park'
  | 'water'
  | 'water_shallow'
  | 'water_deep'
  | 'sand'
  | 'pier'
  | 'ground';

export interface StaticCollider extends SpatialBoxItem {
  type: StaticColliderType;
  minY: number;
  maxY: number;
  disabled?: boolean;
}

export interface SurfaceZoneItem extends SpatialBoxItem {
  surface: GroundSurfaceType;
  height: number;
  priority: number;
}

export interface CollisionResolution {
  collided: boolean;
  pushX: number;
  pushZ: number;
  normalX: number;
  normalZ: number;
  colliderType: StaticColliderType | null;
}

export type CircleResolveResult = CollisionResolution;

export interface RaycastHit {
  hit: boolean;
  distance: number;
  hitX: number;
  hitZ: number;
  normalX: number;
  normalZ: number;
  colliderType: StaticColliderType | null;
  colliderId: string | null;
}

export interface GroundHeightResult {
  height: number;
  surface: GroundSurfaceType;
}

export const DEFAULT_GRID_CELL_SIZE = 28;
const BOUNDARY_MARGIN = 12; // meters outside perimeter ring highway curb
const BOUNDARY_THICKNESS = 16;

/**
 * Static city collision manager backed by a 2D SpatialHashGrid (~28m cells).
 * Provides zero-GC resolveCircle, SAT-based resolveOBB, 2D DDA raycast, and O(1) getGroundHeight.
 */
export class CollisionWorld {
  public readonly grid: SpatialHashGrid<StaticCollider>;
  public readonly colliders: StaticCollider[] = [];
  private readonly colliderById = new Map<string, StaticCollider>();
  public readonly worldBounds: AABB2D;

  private readonly surfaceGrid: SpatialHashGrid<SurfaceZoneItem>;
  private readonly cityBounds: AABB2D;
  private readonly roadBounds: AABB2D;
  private readonly beachSand: AABB2D;
  private readonly promenade: AABB2D;
  private readonly pond: AABB2D;
  private readonly piers: WaterfrontPierSpec[];
  private readonly waterBounds: WaterBoundsConfig;
  private readonly waterLineZ: number;
  private propsRegistered = false;

  // Pre-allocated scratch buffers (zero GC in hot collision/raycast/ground methods)
  private readonly candidateScratch: StaticCollider[] = [];
  private readonly surfaceScratch: SurfaceZoneItem[] = [];
  private readonly rayHitScratch: { dist: number; nx: number; nz: number } = {
    dist: 0,
    nx: 0,
    nz: 0,
  };
  private readonly satScratch: {
    hit: boolean;
    px: number;
    pz: number;
    nx: number;
    nz: number;
  } = { hit: false, px: 0, pz: 0, nx: 0, nz: 0 };

  constructor(cityData: CityData, cellSize = DEFAULT_GRID_CELL_SIZE) {
    this.grid = new SpatialHashGrid<StaticCollider>(cellSize);
    this.surfaceGrid = new SpatialHashGrid<SurfaceZoneItem>(cellSize);

    this.cityBounds = {
      minX: cityData.bounds.minX,
      maxX: cityData.bounds.maxX,
      minZ: cityData.bounds.minZ,
      maxZ: cityData.bounds.maxZ,
    };
    this.beachSand = cityData.waterfront.beachSand;
    this.promenade = cityData.waterfront.promenade;
    this.pond = cityData.park.pond;

    // Paved road network spans West/East Ring Highway and North to South Coastal Highway
    this.roadBounds = {
      minX: cityData.bounds.minX,
      maxX: cityData.bounds.maxX,
      minZ: cityData.bounds.minZ,
      maxZ: cityData.waterfront.promenade.minZ,
    };

    // Single-source-of-truth ocean shoreline & far open-ocean swim boundary (~145m offshore)
    this.waterBounds = createWaterBoundsConfig(cityData);
    this.waterLineZ = this.waterBounds.waterLineZ;

    this.worldBounds = {
      minX: Number((this.cityBounds.minX - BOUNDARY_MARGIN).toFixed(3)),
      maxX: Number((this.cityBounds.maxX + BOUNDARY_MARGIN).toFixed(3)),
      minZ: Number((this.cityBounds.minZ - BOUNDARY_MARGIN).toFixed(3)),
      maxZ: this.waterBounds.farOceanBoundaryZ,
    };

    const waterfrontLayout = generateWaterfrontLayout(cityData);
    this.piers = waterfrontLayout.piers;

    this.populateStaticColliders(cityData, waterfrontLayout);
    this.populateSurfaceZones(cityData);
  }

  private addCollider(
    id: string,
    type: StaticColliderType,
    minX: number,
    maxX: number,
    minZ: number,
    maxZ: number,
    minY: number,
    maxY: number
  ): void {
    const collider: StaticCollider = {
      id,
      type,
      minX,
      maxX,
      minZ,
      maxZ,
      minY,
      maxY,
      disabled: false,
      _queryStamp: 0,
    };
    this.colliders.push(collider);
    this.colliderById.set(id, collider);
    this.grid.insert(collider);
  }

  /**
   * Toggles a static prop collider on/off in O(1) with zero allocations (used when
   * DestructibleManager knocks down or restores a streetlight, traffic light, or street sign).
   */
  public setColliderDisabled(id: string, disabled: boolean): void {
    const c = this.colliderById.get(id);
    if (c) {
      c.disabled = disabled;
    }
  }

  private populateStaticColliders(
    cityData: CityData,
    waterfrontLayout: ReturnType<typeof generateWaterfrontLayout>
  ): void {
    // 1. All building AABBs from CityLayout (exact wall footprints)
    for (const bld of cityData.buildings) {
      this.addCollider(
        bld.id,
        'building',
        bld.aabb.minX,
        bld.aabb.maxX,
        bld.aabb.minZ,
        bld.aabb.maxZ,
        bld.aabb.minY,
        bld.aabb.maxY
      );
    }

    // 2. Waterfront promenade pavilions (body boxes, height > 1m)
    let pavIdx = 0;
    for (const pav of cityData.waterfront.pavilions) {
      if (pav.height < 1.5) continue; // skip roof overhang duplicate
      const halfW = pav.width / 2;
      const halfD = pav.depth / 2;
      this.addCollider(
        `pav_${++pavIdx}`,
        'building',
        pav.x - halfW,
        pav.x + halfW,
        pav.z - halfD,
        pav.z + halfD,
        CITY_ELEVATIONS.sidewalk,
        pav.y + pav.height / 2
      );
    }

    // 3. Invisible map perimeter walls (North, West, East, and Far Open-Ocean South ~145m offshore)
    // NOTE: Shoreline is 100% open — players and vehicles freely wade, swim, and drive into the ocean!
    const wb = this.worldBounds;
    const t = BOUNDARY_THICKNESS;
    const wallBottom = -12;
    const wallTop = 18;

    // North boundary wall
    this.addCollider(
      'boundary_north',
      'boundary',
      wb.minX - t,
      wb.maxX + t,
      wb.minZ - t,
      wb.minZ,
      wallBottom,
      wallTop
    );
    // West boundary wall
    this.addCollider(
      'boundary_west',
      'boundary',
      wb.minX - t,
      wb.minX,
      wb.minZ,
      wb.maxZ + t,
      wallBottom,
      wallTop
    );
    // East boundary wall
    this.addCollider(
      'boundary_east',
      'boundary',
      wb.maxX,
      wb.maxX + t,
      wb.minZ,
      wb.maxZ + t,
      wallBottom,
      wallTop
    );
    // Far South open-ocean swim boundary (~145m past the beach shoreline)
    this.addCollider(
      'boundary_south',
      'boundary',
      wb.minX - t,
      wb.maxX + t,
      wb.maxZ,
      wb.maxZ + t,
      wallBottom,
      wallTop
    );

    // 5. Promenade concrete parapets & pier safety railings (static 'barrier' AABB colliders)
    for (const parapet of waterfrontLayout.parapetSegments) {
      this.addCollider(
        parapet.id,
        'barrier',
        parapet.minX,
        parapet.maxX,
        parapet.minZ,
        parapet.maxZ,
        parapet.minY,
        parapet.maxY
      );
    }

    for (const pier of waterfrontLayout.piers) {
      for (const rail of pier.railingColliders) {
        this.addCollider(
          rail.id,
          'barrier',
          rail.minX,
          rail.maxX,
          rail.minZ,
          rail.maxZ,
          rail.minY,
          rail.maxY
        );
      }
      // Pier lantern posts (exact base footprint)
      for (let li = 0; li < pier.lanterns.length; li++) {
        const l = pier.lanterns[li];
        const r = 0.18;
        this.addCollider(
          `${pier.id}_lantern_${li + 1}`,
          'prop',
          l.x - r,
          l.x + r,
          l.z - r,
          l.z + r,
          l.y,
          l.y + 3.2
        );
      }
    }

    // 6. Central Park pond perimeter railings
    for (const rail of waterfrontLayout.pondRailings) {
      this.addCollider(
        rail.id,
        'barrier',
        rail.minX,
        rail.maxX,
        rail.minZ,
        rail.maxZ,
        rail.minY,
        rail.maxY
      );
    }
  }

  /**
   * Registers exact model-fitted hitboxes for ALL city street props (streetlights,
   * traffic lights, urban trees, waterfront palms, benches, trash bins, highway
   * Jersey barriers, fire hydrants, and street signs) into the SpatialHashGrid.
   */
  public registerCityProps(propsLayout: CityPropsLayoutData): void {
    if (this.propsRegistered) return;
    this.propsRegistered = true;

    const addCircleProp = (
      id: string,
      type: StaticColliderType,
      x: number,
      y: number,
      z: number,
      radius: number,
      height: number
    ) => {
      this.addCollider(
        id,
        type,
        x - radius,
        x + radius,
        z - radius,
        z + radius,
        y,
        y + height
      );
    };

    const addRotatedBoxProp = (
      id: string,
      type: StaticColliderType,
      x: number,
      y: number,
      z: number,
      halfW: number,
      halfD: number,
      height: number,
      rotY: number
    ) => {
      const c = Math.abs(Math.cos(rotY));
      const s = Math.abs(Math.sin(rotY));
      const hx = halfW * c + halfD * s;
      const hz = halfW * s + halfD * c;
      this.addCollider(id, type, x - hx, x + hx, z - hz, z + hz, y, y + height);
    };

    // 1. Streetlights (pole base radius 0.24m)
    for (let i = 0; i < propsLayout.streetlights.length; i++) {
      const p = propsLayout.streetlights[i];
      addCircleProp(`prop_lamp_${i + 1}`, 'prop', p.x, p.y, p.z, 0.24 * p.scale, 6.55 * p.scale);
    }

    // 2. Traffic light masts (base radius 0.26m)
    for (let i = 0; i < propsLayout.trafficLights.length; i++) {
      const t = propsLayout.trafficLights[i];
      addCircleProp(`prop_tl_${i + 1}`, 'prop', t.x, t.y, t.z, 0.26, 5.55);
    }

    // 3. Urban & park trees (solid lower trunk radius 0.42m * scale)
    for (let i = 0; i < propsLayout.parkTrees.length; i++) {
      const t = propsLayout.parkTrees[i];
      addCircleProp(`prop_tree_${i + 1}`, 'prop', t.x, t.y, t.z, 0.42 * t.scale, 6.5 * t.scale);
    }

    // 4. Waterfront palms (curved trunk base radius 0.38m * scale)
    for (let i = 0; i < propsLayout.palms.length; i++) {
      const p = propsLayout.palms[i];
      addCircleProp(`prop_palm_${i + 1}`, 'prop', p.x, p.y, p.z, 0.38 * p.scale, 8.6 * p.scale);
    }

    // 5. Park & promenade benches (1.92m × 0.50m × 0.90m)
    for (let i = 0; i < propsLayout.benches.length; i++) {
      const b = propsLayout.benches[i];
      addRotatedBoxProp(
        `prop_bench_${i + 1}`,
        'prop',
        b.x,
        b.y,
        b.z,
        0.96 * b.scale,
        0.25 * b.scale,
        0.9 * b.scale,
        b.rotationY
      );
    }

    // 6. Urban trash bins (radius 0.27m × 0.95m)
    for (let i = 0; i < propsLayout.trashBins.length; i++) {
      const bin = propsLayout.trashBins[i];
      addCircleProp(`prop_bin_${i + 1}`, 'prop', bin.x, bin.y, bin.z, 0.27 * bin.scale, 0.95 * bin.scale);
    }

    // 7. Ring Highway concrete Jersey barriers (0.64m × 4.0m × 0.94m)
    for (let i = 0; i < propsLayout.highwayBarriers.length; i++) {
      const bar = propsLayout.highwayBarriers[i];
      addRotatedBoxProp(
        `prop_jersey_${i + 1}`,
        'barrier',
        bar.x,
        bar.y,
        bar.z,
        0.32 * bar.scale,
        2.0 * bar.scale,
        0.94 * bar.scale,
        bar.rotationY
      );
    }

    // 8. Fire hydrants (radius 0.20m × 0.86m)
    for (let i = 0; i < propsLayout.fireHydrants.length; i++) {
      const h = propsLayout.fireHydrants[i];
      addCircleProp(`prop_hydrant_${i + 1}`, 'prop', h.x, h.y, h.z, 0.2 * h.scale, 0.86 * h.scale);
    }

    // 9. Street signs (post radius 0.11m × 2.75m)
    for (let i = 0; i < propsLayout.streetSigns.length; i++) {
      const s = propsLayout.streetSigns[i];
      addCircleProp(`prop_sign_${i + 1}`, 'prop', s.x, s.y, s.z, 0.11 * s.scale, 2.75 * s.scale);
    }
  }

  private populateSurfaceZones(cityData: CityData): void {
    // 1. Urban block sidewalks & waterfront promenade (priority 1)
    for (const sw of cityData.sidewalks) {
      this.surfaceGrid.insert({
        id: sw.id,
        minX: sw.minX,
        maxX: sw.maxX,
        minZ: sw.minZ,
        maxZ: sw.maxZ,
        surface: 'sidewalk',
        height: CITY_ELEVATIONS.sidewalk,
        priority: 1,
        _queryStamp: 0,
      });
    }

    // 2. Central Park & residential courtyard grass pads (priority 2 — overrides sidewalk interior)
    cityData.park.grassPads.forEach((pad, idx) => {
      this.surfaceGrid.insert({
        id: `park_grass_${idx}`,
        minX: pad.minX,
        maxX: pad.maxX,
        minZ: pad.minZ,
        maxZ: pad.maxZ,
        surface: 'park',
        height: CITY_ELEVATIONS.parkGrass,
        priority: 2,
        _queryStamp: 0,
      });
    });

    // 3. Central Park walkways (priority 3)
    cityData.park.walkways.forEach((walk, idx) => {
      this.surfaceGrid.insert({
        id: `park_walk_${idx}`,
        minX: walk.minX,
        maxX: walk.maxX,
        minZ: walk.minZ,
        maxZ: walk.maxZ,
        surface: 'park',
        height: CITY_ELEVATIONS.parkPath,
        priority: 3,
        _queryStamp: 0,
      });
    });

    // 4. Central Park pond water (priority 4)
    this.surfaceGrid.insert({
      id: 'park_pond',
      minX: this.pond.minX,
      maxX: this.pond.maxX,
      minZ: this.pond.minZ,
      maxZ: this.pond.maxZ,
      surface: 'water',
      height: 0.24,
      priority: 4,
      _queryStamp: 0,
    });
  }

  /**
   * Resolves a 2D circle (pedestrian / player on foot) against all nearby static AABBs.
   * Writes total push-out vector and outward hit normal into outResult (zero allocations).
   */
  public resolveCircle(
    x: number,
    z: number,
    radius: number,
    outResult: CollisionResolution = {
      collided: false,
      pushX: 0,
      pushZ: 0,
      normalX: 0,
      normalZ: 0,
      colliderType: null,
    },
    actorY?: number,
    stepAllowance = 0.34
  ): CollisionResolution {
    outResult.collided = false;
    outResult.pushX = 0;
    outResult.pushZ = 0;
    outResult.normalX = 0;
    outResult.normalZ = 0;
    outResult.colliderType = null;

    if (radius <= 0) return outResult;

    let curX = x;
    let curZ = z;
    let maxPenetration = 0;

    // Two light passes smoothly resolve wedge corners between adjacent colliders
    for (let pass = 0; pass < 2; pass++) {
      const candidates = this.grid.queryAABB(
        curX - radius,
        curX + radius,
        curZ - radius,
        curZ + radius,
        this.candidateScratch
      );

      let passHit = false;

      for (let i = 0; i < candidates.length; i++) {
        const box = candidates[i];
        if (box.disabled) continue;
        // Allow pedestrians who jumped high enough to step onto low props/barriers (benches, Jersey barriers, parapets)
        if (
          actorY !== undefined &&
          (box.type === 'prop' || box.type === 'barrier') &&
          box.maxY <= 1.35 &&
          actorY >= box.maxY - stepAllowance
        ) {
          continue;
        }
        const closestX = curX < box.minX ? box.minX : curX > box.maxX ? box.maxX : curX;
        const closestZ = curZ < box.minZ ? box.minZ : curZ > box.maxZ ? box.maxZ : curZ;

        const dx = curX - closestX;
        const dz = curZ - closestZ;
        const distSq = dx * dx + dz * dz;

        if (distSq >= radius * radius) {
          continue;
        }

        let nx = 0;
        let nz = 0;
        let penetration = 0;

        if (distSq > 1e-10) {
          const dist = Math.sqrt(distSq);
          nx = dx / dist;
          nz = dz / dist;
          penetration = radius - dist;
        } else {
          // Circle center lies inside the AABB: push out along nearest face
          const dLeft = curX - box.minX;
          const dRight = box.maxX - curX;
          const dTop = curZ - box.minZ;
          const dBottom = box.maxZ - curZ;

          let minFace = dLeft;
          nx = -1;
          nz = 0;

          if (dRight < minFace) {
            minFace = dRight;
            nx = 1;
            nz = 0;
          }
          if (dTop < minFace) {
            minFace = dTop;
            nx = 0;
            nz = -1;
          }
          if (dBottom < minFace) {
            minFace = dBottom;
            nx = 0;
            nz = 1;
          }
          penetration = minFace + radius;
        }

        curX += nx * penetration;
        curZ += nz * penetration;
        passHit = true;
        outResult.collided = true;

        if (penetration >= maxPenetration) {
          maxPenetration = penetration;
          outResult.normalX = nx;
          outResult.normalZ = nz;
          outResult.colliderType = box.type;
        }
      }

      if (!passHit) break;
    }

    if (outResult.collided) {
      outResult.pushX = curX - x;
      outResult.pushZ = curZ - z;
    }

    return outResult;
  }

  /**
   * Returns the highest standable top surface Y among low props/barriers overlapping
   * the actor's circle when the actor is above (box.maxY - stepAllowance), or -Infinity.
   * Zero allocations.
   */
  public getLowColliderSupportY(
    x: number,
    z: number,
    radius: number,
    actorY: number,
    stepAllowance = 0.34
  ): number {
    const candidates = this.grid.queryAABB(
      x - radius,
      x + radius,
      z - radius,
      z + radius,
      this.candidateScratch
    );
    let bestY = -Infinity;
    const rSq = radius * radius;
    for (let i = 0; i < candidates.length; i++) {
      const box = candidates[i];
      if (box.disabled) continue;
      if ((box.type !== 'prop' && box.type !== 'barrier') || box.maxY > 1.35) continue;
      if (actorY < box.maxY - stepAllowance) continue;
      const closestX = x < box.minX ? box.minX : x > box.maxX ? box.maxX : x;
      const closestZ = z < box.minZ ? box.minZ : z > box.maxZ ? box.maxZ : z;
      const dx = x - closestX;
      const dz = z - closestZ;
      if (dx * dx + dz * dz < rSq && box.maxY > bestY) {
        bestY = box.maxY;
      }
    }
    return bestY;
  }

  /**
   * 2D SAT (Separating Axis Theorem) test between a rotated OBB and an axis-aligned AABB.
   * Writes minimum translation vector into this.satScratch (zero allocations).
   */
  private testOBBvsAABB(
    cx: number,
    cz: number,
    halfW: number,
    halfL: number,
    ux: number, // OBB local +X axis (cosA, -sinA)
    uz: number,
    vx: number, // OBB local +Z axis (sinA, cosA)
    vz: number,
    box: StaticCollider
  ): boolean {
    const boxCx = (box.minX + box.maxX) * 0.5;
    const boxCz = (box.minZ + box.maxZ) * 0.5;
    const boxHx = (box.maxX - box.minX) * 0.5;
    const boxHz = (box.maxZ - box.minZ) * 0.5;

    // Vector from AABB center -> OBB center
    const dx = cx - boxCx;
    const dz = cz - boxCz;

    const absUx = Math.abs(ux);
    const absUz = Math.abs(uz);
    const absVx = Math.abs(vx);
    const absVz = Math.abs(vz);

    let minOverlap = Infinity;
    let bestAxisX = 0;
    let bestAxisZ = 0;

    // Axis 1: World X (1, 0)
    const rObbX = halfW * absUx + halfL * absVx;
    const overlapX = boxHx + rObbX - Math.abs(dx);
    if (overlapX <= 0) return false;
    if (overlapX < minOverlap) {
      minOverlap = overlapX;
      bestAxisX = dx >= 0 ? 1 : -1;
      bestAxisZ = 0;
    }

    // Axis 2: World Z (0, 1)
    const rObbZ = halfW * absUz + halfL * absVz;
    const overlapZ = boxHz + rObbZ - Math.abs(dz);
    if (overlapZ <= 0) return false;
    if (overlapZ < minOverlap) {
      minOverlap = overlapZ;
      bestAxisX = 0;
      bestAxisZ = dz >= 0 ? 1 : -1;
    }

    // Axis 3: OBB local U (ux, uz)
    const projDistU = dx * ux + dz * uz;
    const rBoxU = boxHx * absUx + boxHz * absUz;
    const overlapU = halfW + rBoxU - Math.abs(projDistU);
    if (overlapU <= 0) return false;
    if (overlapU < minOverlap) {
      minOverlap = overlapU;
      const sign = projDistU >= 0 ? 1 : -1;
      bestAxisX = ux * sign;
      bestAxisZ = uz * sign;
    }

    // Axis 4: OBB local V (vx, vz)
    const projDistV = dx * vx + dz * vz;
    const rBoxV = boxHx * absVx + boxHz * absVz;
    const overlapV = halfL + rBoxV - Math.abs(projDistV);
    if (overlapV <= 0) return false;
    if (overlapV < minOverlap) {
      minOverlap = overlapV;
      const sign = projDistV >= 0 ? 1 : -1;
      bestAxisX = vx * sign;
      bestAxisZ = vz * sign;
    }

    this.satScratch.hit = true;
    this.satScratch.nx = bestAxisX;
    this.satScratch.nz = bestAxisZ;
    this.satScratch.px = bestAxisX * minOverlap;
    this.satScratch.pz = bestAxisZ * minOverlap;
    return true;
  }

  /**
   * Resolves a rotated Oriented Bounding Box (vehicle chassis) against static city AABBs
   * using the 2D Separating Axis Theorem (SAT) so vehicles slide cleanly along walls.
   */
  public resolveOBB(
    x: number,
    z: number,
    halfWidth: number,
    halfLength: number,
    angleY: number,
    outResult: CollisionResolution = {
      collided: false,
      pushX: 0,
      pushZ: 0,
      normalX: 0,
      normalZ: 0,
      colliderType: null,
    }
  ): CollisionResolution {
    outResult.collided = false;
    outResult.pushX = 0;
    outResult.pushZ = 0;
    outResult.normalX = 0;
    outResult.normalZ = 0;
    outResult.colliderType = null;

    if (halfWidth <= 0 || halfLength <= 0) return outResult;

    // Three.js Y-up rotation: local +X -> (cosA, -sinA), local +Z -> (sinA, cosA)
    const cosA = Math.cos(angleY);
    const sinA = Math.sin(angleY);
    const ux = cosA;
    const uz = -sinA;
    const vx = sinA;
    const vz = cosA;

    // Tight world-space AABB envelope for SpatialHashGrid broad phase
    const envX = halfWidth * Math.abs(ux) + halfLength * Math.abs(vx);
    const envZ = halfWidth * Math.abs(uz) + halfLength * Math.abs(vz);

    let curX = x;
    let curZ = z;
    let maxPushSq = 0;

    for (let pass = 0; pass < 2; pass++) {
      const candidates = this.grid.queryAABB(
        curX - envX,
        curX + envX,
        curZ - envZ,
        curZ + envZ,
        this.candidateScratch
      );

      let passHit = false;

      for (let i = 0; i < candidates.length; i++) {
        const box = candidates[i];
        if (box.disabled) continue;
        if (!this.testOBBvsAABB(curX, curZ, halfWidth, halfLength, ux, uz, vx, vz, box)) {
          continue;
        }

        const px = this.satScratch.px;
        const pz = this.satScratch.pz;
        curX += px;
        curZ += pz;
        passHit = true;
        outResult.collided = true;

        const pushSq = px * px + pz * pz;
        if (pushSq >= maxPushSq) {
          maxPushSq = pushSq;
          outResult.normalX = this.satScratch.nx;
          outResult.normalZ = this.satScratch.nz;
          outResult.colliderType = box.type;
        }
      }

      if (!passHit) break;
    }

    if (outResult.collided) {
      outResult.pushX = curX - x;
      outResult.pushZ = curZ - z;
    }

    return outResult;
  }

  /**
   * 2D ray-vs-AABB slab intersection writing exact hit distance & normal into rayHitScratch.
   */
  private intersectRayAABB(
    ox: number,
    oz: number,
    dx: number,
    dz: number,
    maxDist: number,
    box: StaticCollider
  ): boolean {
    let tMin = 0;
    let tMax = maxDist;
    let hitNx = 0;
    let hitNz = 0;

    // X slabs
    if (Math.abs(dx) < 1e-8) {
      if (ox < box.minX || ox > box.maxX) return false;
    } else {
      const invDx = 1 / dx;
      let t1 = (box.minX - ox) * invDx;
      let t2 = (box.maxX - ox) * invDx;
      let nx = -1;
      if (t1 > t2) {
        const tmp = t1;
        t1 = t2;
        t2 = tmp;
        nx = 1;
      }
      if (t1 > tMin) {
        tMin = t1;
        hitNx = nx;
        hitNz = 0;
      }
      if (t2 < tMax) tMax = t2;
      if (tMin > tMax) return false;
    }

    // Z slabs
    if (Math.abs(dz) < 1e-8) {
      if (oz < box.minZ || oz > box.maxZ) return false;
    } else {
      const invDz = 1 / dz;
      let t1 = (box.minZ - oz) * invDz;
      let t2 = (box.maxZ - oz) * invDz;
      let nz = -1;
      if (t1 > t2) {
        const tmp = t1;
        t1 = t2;
        t2 = tmp;
        nz = 1;
      }
      if (t1 > tMin) {
        tMin = t1;
        hitNx = 0;
        hitNz = nz;
      }
      if (t2 < tMax) tMax = t2;
      if (tMin > tMax) return false;
    }

    if (tMin < 0 || tMin > maxDist) return false;

    this.rayHitScratch.dist = tMin;
    this.rayHitScratch.nx = hitNx;
    this.rayHitScratch.nz = hitNz;
    return true;
  }

  /**
   * Fast 2D DDA grid raycast across SpatialHashGrid cells to the nearest building or boundary.
   * Zero per-call allocations when outHit is supplied.
   */
  public raycast(
    originX: number,
    originZ: number,
    dirX: number,
    dirZ: number,
    maxDistance: number,
    outHit: RaycastHit = {
      hit: false,
      distance: maxDistance,
      hitX: originX,
      hitZ: originZ,
      normalX: 0,
      normalZ: 0,
      colliderType: null,
      colliderId: null,
    }
  ): RaycastHit {
    outHit.hit = false;
    outHit.distance = maxDistance;
    outHit.hitX = originX;
    outHit.hitZ = originZ;
    outHit.normalX = 0;
    outHit.normalZ = 0;
    outHit.colliderType = null;
    outHit.colliderId = null;

    const dirLen = Math.hypot(dirX, dirZ);
    if (dirLen < 1e-8 || maxDistance <= 0) return outHit;

    const ndx = dirX / dirLen;
    const ndz = dirZ / dirLen;
    const cellSize = this.grid.cellSize;

    let cx = this.grid.worldToCell(originX);
    let cz = this.grid.worldToCell(originZ);

    const stepX = ndx > 0 ? 1 : ndx < 0 ? -1 : 0;
    const stepZ = ndz > 0 ? 1 : ndz < 0 ? -1 : 0;

    const tDeltaX = stepX !== 0 ? Math.abs(cellSize / ndx) : Infinity;
    const tDeltaZ = stepZ !== 0 ? Math.abs(cellSize / ndz) : Infinity;

    const nextGridX = stepX > 0 ? (cx + 1) * cellSize : cx * cellSize;
    const nextGridZ = stepZ > 0 ? (cz + 1) * cellSize : cz * cellSize;

    let tMaxX = stepX !== 0 ? Math.abs((nextGridX - originX) / ndx) : Infinity;
    let tMaxZ = stepZ !== 0 ? Math.abs((nextGridZ - originZ) / ndz) : Infinity;

    const stamp = this.grid.nextStamp();
    let bestDist = maxDistance;
    let currentT = 0;

    // Step through spatial hash cells until exceeding maxDistance or best confirmed hit
    const maxSteps = Math.ceil((maxDistance / cellSize) * 2.5) + 4;
    for (let step = 0; step < maxSteps; step++) {
      const bucket = this.grid.getCellBucket(cx, cz);
      if (bucket) {
        for (let i = 0; i < bucket.length; i++) {
          const box = bucket[i];
          if (box._queryStamp === stamp) continue;
          box._queryStamp = stamp;

          if (this.intersectRayAABB(originX, originZ, ndx, ndz, bestDist, box)) {
            bestDist = this.rayHitScratch.dist;
            outHit.hit = true;
            outHit.distance = bestDist;
            outHit.hitX = originX + ndx * bestDist;
            outHit.hitZ = originZ + ndz * bestDist;
            outHit.normalX = this.rayHitScratch.nx;
            outHit.normalZ = this.rayHitScratch.nz;
            outHit.colliderType = box.type;
            outHit.colliderId = box.id;
          }
        }
      }

      const nextT = tMaxX < tMaxZ ? tMaxX : tMaxZ;
      // Early-out once we already have a confirmed hit strictly closer than the next cell
      if (outHit.hit && bestDist <= nextT) {
        break;
      }
      if (nextT > maxDistance) {
        break;
      }

      if (tMaxX < tMaxZ) {
        currentT = tMaxX;
        tMaxX += tDeltaX;
        cx += stepX;
      } else {
        currentT = tMaxZ;
        tMaxZ += tDeltaZ;
        cz += stepZ;
      }
      if (currentT > bestDist) break;
    }

    return outHit;
  }

  /**
   * Returns exact ground elevation and surface type at world coordinates (x, z) in O(1).
   */
  public getGroundHeight(
    x: number,
    z: number,
    outResult: GroundHeightResult = { height: CITY_ELEVATIONS.ground, surface: 'ground' }
  ): GroundHeightResult {
    // 0. Check elevated wooden waterfront piers FIRST (overrides sand/ocean underneath)
    for (let i = 0; i < this.piers.length; i++) {
      const pier = this.piers[i];
      if (
        x >= pier.bounds.minX &&
        x <= pier.bounds.maxX &&
        z >= pier.bounds.minZ &&
        z <= pier.bounds.maxZ
      ) {
        outResult.height = evaluatePierSurfaceHeight(pier, z);
        outResult.surface = 'pier';
        return outResult;
      }
    }

    // 1. Check Central Park Pond basin (smooth concave bottom down to -1.96m)
    if (isInsideParkPond(x, z, this.pond)) {
      const seabedY = computeSeabedHeightAt(x, z, this.waterBounds);
      const depth = Math.max(0, POND_WATER_LEVEL - seabedY);
      outResult.height = seabedY;
      outResult.surface = depth >= 0.9 ? 'water_deep' : 'water_shallow';
      return outResult;
    }

    // 2. Check Ocean Bay south of shoreline (continuous sloped seabed down to -7.5m)
    if (z >= this.waterLineZ) {
      const seabedY = computeSeabedHeightAt(x, z, this.waterBounds);
      const depth = Math.max(0, WATER_LEVEL - seabedY);
      outResult.height = seabedY;
      outResult.surface = depth >= 0.9 ? 'water_deep' : 'water_shallow';
      return outResult;
    }

    // 3. Check Golden Beach Sand strip between promenade and ocean (flat -> smooth berm slope)
    if (z > this.promenade.maxZ) {
      outResult.height =
        z >= this.waterBounds.shoreSlopeStartZ
          ? computeSeabedHeightAt(x, z, this.waterBounds)
          : CITY_ELEVATIONS.ground;
      outResult.surface = 'sand';
      return outResult;
    }

    // 3. Query SpatialHashGrid of raised sidewalks, park lawns, walkways & pond
    const zones = this.surfaceGrid.queryAABB(x, x, z, z, this.surfaceScratch);
    let bestPriority = -1;
    let matchedSurface: GroundSurfaceType | null = null;
    let matchedHeight: number = CITY_ELEVATIONS.ground;

    for (let i = 0; i < zones.length; i++) {
      const zone = zones[i];
      if (
        x >= zone.minX &&
        x <= zone.maxX &&
        z >= zone.minZ &&
        z <= zone.maxZ &&
        zone.priority > bestPriority
      ) {
        bestPriority = zone.priority;
        matchedSurface = zone.surface;
        matchedHeight = zone.height;
      }
    }

    if (matchedSurface !== null) {
      outResult.surface = matchedSurface;
      outResult.height = matchedHeight;
      return outResult;
    }

    // 4. Inside paved urban grid bounds (not on any raised block sidewalk) => Road asphalt
    if (
      x >= this.roadBounds.minX &&
      x <= this.roadBounds.maxX &&
      z >= this.roadBounds.minZ &&
      z <= this.roadBounds.maxZ
    ) {
      outResult.height = CITY_ELEVATIONS.road;
      outResult.surface = 'road';
      return outResult;
    }

    // 5. Outer terrain apron beyond perimeter ring highway
    outResult.height = CITY_ELEVATIONS.ground;
    outResult.surface = 'ground';
    return outResult;
  }
}
