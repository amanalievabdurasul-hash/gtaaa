import * as CANNON from 'cannon-es';
import type { CityData } from '../world/CityLayout';
import type { CityPropsLayoutData } from '../world/CityPropsLayout';
import {
  generateWaterfrontLayout,
  type Box3DSpec,
  type WaterfrontLayoutData,
} from '../world/WaterfrontLayout';
import type { AABB2D } from '../world/CityLayout';
import {
  OCEAN_SEABED_MAX_DEPTH_Y,
  OCEAN_SLOPE_DISTANCE,
  POND_MAX_DEPTH,
  POND_WATER_LEVEL,
  computeSeabedHeightAt,
  createWaterBoundsConfig,
} from '../world/waterMath';

export interface JumpRampSpec {
  readonly id: string;
  readonly x: number;
  readonly z: number;
  readonly yaw: number; // Direction car drives UP the ramp (+Z local rotated by yaw around Y)
  readonly width: number;
  readonly length: number;
  readonly peakHeight: number;
  readonly groundY: number;
}

export interface VehicleImpactEvent {
  impactVelocity: number;
  contactX: number;
  contactY: number;
  contactZ: number;
  normalX: number;
  normalY: number;
  normalZ: number;
  isVehicleHit: boolean;
  isHardLanding: boolean;
}

export type VehicleImpactCallback = (event: VehicleImpactEvent) => void;

export const PHYSICS_WORLD_FIXED_DT = 1 / 60;
/** Cap at 2 substeps per frame to prevent spiral-of-death FPS collapse during heavy frames or multi-car pileups. */
export const PHYSICS_WORLD_MAX_SUBSTEPS = 2;
export const PHYSICS_WORLD_GRAVITY_Y = -12;

/**
 * Collision bitmasks separating drivable surfaces, vertical city obstacles, and dynamic vehicles:
 * - Static ground & static obstacles NEVER pair against each other in SAPBroadphase.
 * - Wheel suspension raycasts target ONLY PHYSICS_GROUP_GROUND (drivable road, sidewalks, piers, ramps),
 *   skipping 2,700+ poles, trees, barriers, and skyscrapers completely.
 */
export const PHYSICS_GROUP_GROUND = 1;
export const PHYSICS_GROUP_OBSTACLE = 2;
export const PHYSICS_GROUP_VEHICLE = 4;

const OBSTACLE_CELL_SIZE = 36;
const CELL_KEY_BIAS = 2048;
const CELL_KEY_STRIDE = 4096;
const IMPACT_DEBOUNCE_SECONDS = 0.06;

function packCellKey(cx: number, cz: number): number {
  return (cx + CELL_KEY_BIAS) * CELL_KEY_STRIDE + (cz + CELL_KEY_BIAS);
}

function subtractRect2D(outer: AABB2D, hole: AABB2D): AABB2D[] {
  const ix0 = Math.max(outer.minX, hole.minX);
  const ix1 = Math.min(outer.maxX, hole.maxX);
  const iz0 = Math.max(outer.minZ, hole.minZ);
  const iz1 = Math.min(outer.maxZ, hole.maxZ);
  if (ix1 - ix0 <= 0.01 || iz1 - iz0 <= 0.01) {
    return [outer];
  }
  const out: AABB2D[] = [];
  if (iz0 - outer.minZ > 0.05) {
    out.push({ minX: outer.minX, maxX: outer.maxX, minZ: outer.minZ, maxZ: iz0 });
  }
  if (outer.maxZ - iz1 > 0.05) {
    out.push({ minX: outer.minX, maxX: outer.maxX, minZ: iz1, maxZ: outer.maxZ });
  }
  if (ix0 - outer.minX > 0.05) {
    out.push({ minX: outer.minX, maxX: ix0, minZ: iz0, maxZ: iz1 });
  }
  if (outer.maxX - ix1 > 0.05) {
    out.push({ minX: ix1, maxX: outer.maxX, minZ: iz0, maxZ: iz1 });
  }
  return out;
}

/**
 * Unified 3D cannon-es rigid-body physics world synchronized with CityData, WaterfrontLayout,
 * optional CityPropsLayoutData, and custom stunt ramps.
 *
 * Performance architecture:
 * - Permanent ground/drivable core (~50 bodies: flat road slab, sidewalks, piers, ramps) in PHYSICS_GROUP_GROUND.
 * - Spatial 64m×64m active-cell streaming for 2,700+ vertical city obstacles (buildings, poles, trees, barriers)
 *   in PHYSICS_GROUP_OBSTACLE so SAPBroadphase only tracks ~60–110 bodies instead of 2,755+.
 * - Sleep-aware RaycastVehicle preStep loop: sleeping parked cars execute ZERO wheel raycasts & ZERO friction math.
 * - Ground-only wheel raycast options (collisionFilterMask = PHYSICS_GROUP_GROUND) + solver early-exit tolerance.
 */
export class PhysicsWorld {
  public readonly world: CANNON.World;
  public readonly groundMaterial: CANNON.Material;
  public readonly chassisMaterial: CANNON.Material;
  public readonly wheelMaterial: CANNON.Material;
  public readonly waterfrontLayout: WaterfrontLayoutData;
  public readonly jumpRamps: JumpRampSpec[] = [];

  private readonly permanentStaticBodies: CANNON.Body[] = [];
  private readonly obstacleBodies: CANNON.Body[] = [];
  private readonly obstacleCells = new Map<number, CANNON.Body[]>();
  private readonly activeObstacleCells = new Set<number>();
  private readonly desiredObstacleCells = new Set<number>();
  private readonly mountedObstacleBodies = new Set<CANNON.Body>();
  private readonly nextMountedObstacleBodies = new Set<CANNON.Body>();

  private readonly dynamicBodies = new Set<CANNON.Body>();
  private readonly vehicleBodyIds = new Set<number>();
  private readonly raycastVehicles: CANNON.RaycastVehicle[] = [];
  private readonly impactCleanupMap = new Map<CANNON.Body, () => void>();
  private readonly lastImpactTimeByBody = new Map<number, { time: number; vel: number }>();

  private readonly groundRayOptions: CANNON.RayOptions = {
    collisionFilterMask: PHYSICS_GROUP_GROUND,
    skipBackfaces: true,
  };

  private simTimeSeconds = 0;
  private obstacleCellsDirty = true;
  private propsRegistered = false;
  private disposed = false;

  // Scratch vectors reused inside collide callbacks (0 GC)
  private readonly impactEventScratch: VehicleImpactEvent = {
    impactVelocity: 0,
    contactX: 0,
    contactY: 0,
    contactZ: 0,
    normalX: 0,
    normalY: 1,
    normalZ: 0,
    isVehicleHit: false,
    isHardLanding: false,
  };

  private readonly onWorldPreStep = (): void => {
    const dt = this.world.dt;
    const count = this.raycastVehicles.length;
    for (let i = 0; i < count; i++) {
      const v = this.raycastVehicles[i];
      // Sleeping parked vehicles skip all 4 wheel raycasts & friction solves completely!
      if (v.chassisBody.sleepState !== CANNON.Body.SLEEPING) {
        v.updateVehicle(dt);
      }
    }
  };

  constructor(cityData: CityData) {
    this.world = new CANNON.World();
    this.world.gravity.set(0, PHYSICS_WORLD_GRAVITY_Y, 0);
    this.world.broadphase = new CANNON.SAPBroadphase(this.world);
    this.world.allowSleep = true;
    this.world.defaultContactMaterial.friction = 0.08;
    this.world.defaultContactMaterial.restitution = 0.12;

    const solver = this.world.solver as CANNON.GSSolver;
    if (solver && typeof solver.iterations === 'number') {
      solver.iterations = 6;
      solver.tolerance = 0.002;
    }

    this.groundMaterial = new CANNON.Material('ground');
    this.chassisMaterial = new CANNON.Material('chassis');
    this.wheelMaterial = new CANNON.Material('wheel');

    // Low-friction ground <-> chassis so bottoming out or scraping curbs never snags/flips the car
    this.world.addContactMaterial(
      new CANNON.ContactMaterial(this.groundMaterial, this.chassisMaterial, {
        friction: 0.05,
        restitution: 0.14,
        contactEquationStiffness: 1e7,
        contactEquationRelaxation: 3,
      })
    );

    // Weighty car <-> car collision response with realistic bounce and sliding friction
    this.world.addContactMaterial(
      new CANNON.ContactMaterial(this.chassisMaterial, this.chassisMaterial, {
        friction: 0.25,
        restitution: 0.24,
        contactEquationStiffness: 1e7,
        contactEquationRelaxation: 3,
      })
    );

    // Wheel material fallback contact (RaycastVehicle uses wheelInfo.frictionSlip directly)
    this.world.addContactMaterial(
      new CANNON.ContactMaterial(this.groundMaterial, this.wheelMaterial, {
        friction: 0.35,
        restitution: 0.0,
      })
    );

    this.world.addEventListener('preStep', this.onWorldPreStep);

    this.waterfrontLayout = generateWaterfrontLayout(cityData);
    this.buildStaticWorld(cityData);
  }

  /** Total registered static city colliders (permanent ground core + spatially streamed obstacles). */
  public getStaticBodyCount(): number {
    return this.permanentStaticBodies.length + this.obstacleBodies.length;
  }

  /** Number of bodies currently active inside cannon-es SAPBroadphase (for performance telemetry & tests). */
  public getActiveWorldBodyCount(): number {
    return this.world.bodies.length;
  }

  public getDynamicBodyCount(): number {
    return this.dynamicBodies.size;
  }

  /**
   * Fast wheel suspension raycast restricted strictly to drivable surfaces (PHYSICS_GROUP_GROUND).
   */
  public castGroundRay(
    from: CANNON.Vec3,
    to: CANNON.Vec3,
    result: CANNON.RaycastResult
  ): boolean {
    return this.world.raycastClosest(from, to, this.groundRayOptions, result);
  }

  /**
   * Registers a RaycastVehicle into the world using our sleep-aware preStep gate
   * (zero raycasts when chassisBody is asleep) and fast ground-only raycast mask.
   */
  public addRaycastVehicle(vehicle: CANNON.RaycastVehicle): void {
    const body = vehicle.chassisBody;
    body.collisionFilterGroup = PHYSICS_GROUP_VEHICLE;
    body.collisionFilterMask =
      PHYSICS_GROUP_GROUND | PHYSICS_GROUP_OBSTACLE | PHYSICS_GROUP_VEHICLE;

    vehicle.world = this.world;
    this.world.addBody(body);
    this.raycastVehicles.push(vehicle);
    this.obstacleCellsDirty = true;
  }

  public removeRaycastVehicle(vehicle: CANNON.RaycastVehicle): void {
    const idx = this.raycastVehicles.indexOf(vehicle);
    if (idx >= 0) {
      this.raycastVehicles.splice(idx, 1);
    }
    vehicle.world = null;
  }

  /**
   * Adds a permanent drivable/ground static CANNON.Box (mounted immediately in world.bodies).
   * Always invokes body.updateAABB() immediately after positioning.
   */
  public addStaticBoxAABB(
    minX: number,
    maxX: number,
    minY: number,
    maxY: number,
    minZ: number,
    maxZ: number,
    material: CANNON.Material = this.groundMaterial
  ): CANNON.Body | null {
    const body = this.createStaticBoxBody(
      minX,
      maxX,
      minY,
      maxY,
      minZ,
      maxZ,
      material,
      PHYSICS_GROUP_GROUND
    );
    if (!body) return null;
    this.world.addBody(body);
    this.permanentStaticBodies.push(body);
    return body;
  }

  /**
   * Registers a vertical city obstacle (building, pole, tree, barrier, parapet) into the
   * 64m×64m spatial hash so it is only mounted into SAPBroadphase when a vehicle is nearby.
   */
  private addStreamedObstacleAABB(
    minX: number,
    maxX: number,
    minY: number,
    maxY: number,
    minZ: number,
    maxZ: number,
    material: CANNON.Material = this.groundMaterial
  ): CANNON.Body | null {
    const body = this.createStaticBoxBody(
      minX,
      maxX,
      minY,
      maxY,
      minZ,
      maxZ,
      material,
      PHYSICS_GROUP_OBSTACLE
    );
    if (!body) return null;
    this.registerObstacleInSpatialGrid(body, minX, maxX, minZ, maxZ);
    return body;
  }

  private createStaticBoxBody(
    minX: number,
    maxX: number,
    minY: number,
    maxY: number,
    minZ: number,
    maxZ: number,
    material: CANNON.Material,
    collisionGroup: number
  ): CANNON.Body | null {
    const hx = (maxX - minX) * 0.5;
    const hy = (maxY - minY) * 0.5;
    const hz = (maxZ - minZ) * 0.5;
    if (hx <= 1e-4 || hy <= 1e-4 || hz <= 1e-4) return null;

    const body = new CANNON.Body({
      mass: 0,
      type: CANNON.Body.STATIC,
      material,
      collisionFilterGroup: collisionGroup,
      collisionFilterMask: PHYSICS_GROUP_VEHICLE,
    });
    body.addShape(new CANNON.Box(new CANNON.Vec3(hx, hy, hz)));
    body.position.set((minX + maxX) * 0.5, (minY + maxY) * 0.5, (minZ + maxZ) * 0.5);
    body.updateAABB();
    return body;
  }

  private registerObstacleInSpatialGrid(
    body: CANNON.Body,
    minX: number,
    maxX: number,
    minZ: number,
    maxZ: number
  ): void {
    this.obstacleBodies.push(body);
    const minCx = Math.floor(minX / OBSTACLE_CELL_SIZE);
    const maxCx = Math.floor(maxX / OBSTACLE_CELL_SIZE);
    const minCz = Math.floor(minZ / OBSTACLE_CELL_SIZE);
    const maxCz = Math.floor(maxZ / OBSTACLE_CELL_SIZE);

    for (let cx = minCx; cx <= maxCx; cx++) {
      for (let cz = minCz; cz <= maxCz; cz++) {
        const key = packCellKey(cx, cz);
        let bucket = this.obstacleCells.get(key);
        if (!bucket) {
          bucket = [];
          this.obstacleCells.set(key, bucket);
        }
        bucket.push(body);
      }
    }
    this.obstacleCellsDirty = true;
  }

  private addStreamedObstacleSpec(spec: Box3DSpec): void {
    this.addStreamedObstacleAABB(
      spec.minX,
      spec.maxX,
      spec.minY,
      spec.maxY,
      spec.minZ,
      spec.maxZ
    );
  }

  private buildStaticWorld(cityData: CityData): void {
    const { bounds, elevations, sidewalks, buildings, waterfront, park } = cityData;
    const { parapetSegments, piers, pondRailings } = this.waterfrontLayout;
    const waterBounds = createWaterBoundsConfig(cityData);

    // 1. Permanent drivable inland ground/asphalt slab (top strictly at y = 0.0, cleanly split around Central Park pond!)
    const groundPad = 240;
    const groundThickness = 4.0;
    const inlandMinX = bounds.minX - groundPad;
    const inlandMaxX = bounds.maxX + groundPad;
    const inlandRect: AABB2D = {
      minX: inlandMinX,
      maxX: inlandMaxX,
      minZ: bounds.minZ - groundPad,
      maxZ: waterfront.promenade.maxZ,
    };
    for (const piece of subtractRect2D(inlandRect, park.pond)) {
      this.addStaticBoxAABB(
        piece.minX,
        piece.maxX,
        elevations.road - groundThickness,
        elevations.road,
        piece.minZ,
        piece.maxZ
      );
    }

    // 1b. Flat dry beachfront sand slab (y = -0.05) from promenade edge to shoreSlopeStartZ
    this.addStaticBoxAABB(
      inlandMinX,
      inlandMaxX,
      elevations.ground - groundThickness,
      elevations.ground,
      waterfront.promenade.maxZ,
      waterBounds.shoreSlopeStartZ
    );

    // 1c. Continuous sloped ocean seabed slabs (shoreSlopeStartZ -> -7.5m offshore floor)
    //     so cars driving off the beach or launching off piers settle physically on the ocean seabed!
    const slopeStartZ = waterBounds.shoreSlopeStartZ;
    const slopeEndZ = waterBounds.waterLineZ + OCEAN_SLOPE_DISTANCE;
    const slopeSegments = 10;
    const seabedWidth = inlandMaxX - inlandMinX;
    const seabedCx = (inlandMinX + inlandMaxX) * 0.5;
    const slabThick = 3.0;
    const halfSlabThick = slabThick * 0.5;

    for (let s = 0; s < slopeSegments; s++) {
      const z0 = slopeStartZ + ((slopeEndZ - slopeStartZ) * s) / slopeSegments;
      const z1 = slopeStartZ + ((slopeEndZ - slopeStartZ) * (s + 1)) / slopeSegments;
      const y0 = computeSeabedHeightAt(0, z0, waterBounds);
      const y1 = computeSeabedHeightAt(0, z1, waterBounds);
      const dz = z1 - z0;
      const dy = y1 - y0;
      const hypLen = Math.hypot(dz, dy) + 0.16; // slight overlap eliminates inter-slab micro-seams
      // Pitch around +X so local +Z slopes downward by dy (dy <= 0 => theta >= 0)
      const theta = -Math.atan2(dy, dz);

      const slabBody = new CANNON.Body({
        mass: 0,
        type: CANNON.Body.STATIC,
        material: this.groundMaterial,
        collisionFilterGroup: PHYSICS_GROUP_GROUND,
        collisionFilterMask: PHYSICS_GROUP_VEHICLE,
      });
      slabBody.addShape(new CANNON.Box(new CANNON.Vec3(seabedWidth * 0.5, halfSlabThick, hypLen * 0.5)));
      slabBody.position.set(
        seabedCx,
        (y0 + y1) * 0.5 - halfSlabThick * Math.cos(theta),
        (z0 + z1) * 0.5 - halfSlabThick * Math.sin(theta)
      );
      slabBody.quaternion.setFromAxisAngle(new CANNON.Vec3(1, 0, 0), theta);
      slabBody.updateAABB();
      this.world.addBody(slabBody);
      this.permanentStaticBodies.push(slabBody);
    }

    // 1d. Flat deep ocean floor slab at -7.5m extending past the far open-ocean boundary
    this.addStaticBoxAABB(
      inlandMinX,
      inlandMaxX,
      OCEAN_SEABED_MAX_DEPTH_Y - groundThickness,
      OCEAN_SEABED_MAX_DEPTH_Y,
      slopeEndZ - 0.5,
      waterBounds.farOceanBoundaryZ + 60
    );

    // 1e. Central Park pond solid basin floor at -1.96m (POND_WATER_LEVEL - 2.2m)
    const pondFloorY = POND_WATER_LEVEL - POND_MAX_DEPTH;
    this.addStaticBoxAABB(
      park.pond.minX - 2.5,
      park.pond.maxX + 2.5,
      pondFloorY - 2.5,
      pondFloorY,
      park.pond.minZ - 2.5,
      park.pond.maxZ + 2.5
    );

    // 2. Permanent drivable urban sidewalks & coastal promenade (top strictly at y = 0.18m, split around pond!)
    for (let i = 0; i < sidewalks.length; i++) {
      const sw = sidewalks[i];
      for (const piece of subtractRect2D(sw, park.pond)) {
        this.addStaticBoxAABB(
          piece.minX,
          piece.maxX,
          sw.elevation - 0.36,
          sw.elevation,
          piece.minZ,
          piece.maxZ
        );
      }
    }

    // 3. Spatially streamed city buildings (exact cityData AABBs)
    for (let i = 0; i < buildings.length; i++) {
      const aabb = buildings[i].aabb;
      this.addStreamedObstacleAABB(aabb.minX, aabb.maxX, 0, aabb.maxY, aabb.minZ, aabb.maxZ);
    }

    // 4. Beachfront pavilions (streamed obstacles)
    for (let i = 0; i < waterfront.pavilions.length; i++) {
      const p = waterfront.pavilions[i];
      this.addStreamedObstacleAABB(
        p.x - p.width * 0.5,
        p.x + p.width * 0.5,
        p.y - p.height * 0.5,
        p.y + p.height * 0.5,
        p.z - p.depth * 0.5,
        p.z + p.depth * 0.5
      );
    }

    // 5. Promenade seawall parapets (streamed obstacles)
    for (let i = 0; i < parapetSegments.length; i++) {
      this.addStreamedObstacleSpec(parapetSegments[i]);
    }

    // 6. Wooden piers: permanent drivable ramp + flat pier deck; streamed side/end safety railings
    for (let i = 0; i < piers.length; i++) {
      const pier = piers[i];
      const rampLen = Math.max(0.5, pier.rampEndZ - pier.rampStartZ);
      const rampRise = pier.deckElevation - elevations.sidewalk;
      this.addJumpRamp(
        {
          id: `${pier.id}_ramp`,
          x: (pier.bounds.minX + pier.bounds.maxX) * 0.5,
          z: (pier.rampStartZ + pier.rampEndZ) * 0.5,
          yaw: 0, // rises toward +Z (south into bay)
          width: pier.bounds.maxX - pier.bounds.minX,
          length: rampLen,
          peakHeight: rampRise,
          groundY: elevations.sidewalk,
        },
        false
      );

      // Permanent drivable flat pier deck
      this.addStaticBoxAABB(
        pier.bounds.minX,
        pier.bounds.maxX,
        pier.deckElevation - 0.5,
        pier.deckElevation,
        pier.deckStartZ,
        pier.deckEndZ
      );

      for (let r = 0; r < pier.railingColliders.length; r++) {
        this.addStreamedObstacleSpec(pier.railingColliders[r]);
      }
    }

    // 7. Central Park pond railings (streamed obstacles)
    for (let i = 0; i < pondRailings.length; i++) {
      this.addStreamedObstacleSpec(pondRailings[i]);
    }

    // 8. City perimeter walls (4 permanent obstacle walls — shoreline is 100% open; south wall is ~145m offshore!)
    const wallMargin = 24;
    const wallThickness = 12;
    const wallBottom = -12;
    const wallHeight = 16;
    const minX = bounds.minX - wallMargin;
    const maxX = bounds.maxX + wallMargin;
    const minZ = bounds.minZ - wallMargin;
    const maxZ = waterBounds.farOceanBoundaryZ;

    const addPerimeterWall = (x0: number, x1: number, z0: number, z1: number) => {
      const wall = this.createStaticBoxBody(
        x0,
        x1,
        wallBottom,
        wallHeight,
        z0,
        z1,
        this.groundMaterial,
        PHYSICS_GROUP_OBSTACLE
      );
      if (wall) {
        this.world.addBody(wall);
        this.permanentStaticBodies.push(wall);
      }
    };
    addPerimeterWall(minX, maxX, minZ - wallThickness, minZ); // North
    addPerimeterWall(minX - wallThickness, minX, minZ, maxZ); // West
    addPerimeterWall(maxX, maxX + wallThickness, minZ, maxZ); // East
    addPerimeterWall(minX, maxX, maxZ, maxZ + wallThickness); // Far South Ocean Boundary
  }

  /**
   * Registers compact static colliders for major solid street props (light poles, trees,
   * traffic lights, concrete barriers) into the 64m×64m spatial streaming grid so cars interact
   * physically with nearby street furniture without bloating SAPBroadphase globally.
   */
  public registerCityProps(layout: CityPropsLayoutData): void {
    if (this.propsRegistered || this.disposed) return;
    this.propsRegistered = true;

    // Concrete road barriers (rotated static boxes with exact orientation)
    for (let i = 0; i < layout.highwayBarriers.length; i++) {
      const b = layout.highwayBarriers[i];
      const body = new CANNON.Body({
        mass: 0,
        type: CANNON.Body.STATIC,
        material: this.groundMaterial,
        collisionFilterGroup: PHYSICS_GROUP_OBSTACLE,
        collisionFilterMask: PHYSICS_GROUP_VEHICLE,
      });
      body.addShape(new CANNON.Box(new CANNON.Vec3(1.15, 0.45, 0.34)));
      body.position.set(b.x, b.y + 0.45, b.z);
      body.quaternion.setFromAxisAngle(new CANNON.Vec3(0, 1, 0), b.rotationY);
      body.updateAABB();
      this.registerObstacleInSpatialGrid(body, b.x - 1.25, b.x + 1.25, b.z - 1.25, b.z + 1.25);
    }

    // Note: Streetlights & traffic light masts are handled dynamically by DestructibleManager
    // so vehicles knock them down cleanly with realistic weight, impulse, and sparks instead of
    // slamming into immovable static walls. Trees, palms, and concrete highway barriers stay solid.

    // Park trees & coastal palms (solid trunk boxes)
    for (let i = 0; i < layout.parkTrees.length; i++) {
      const t = layout.parkTrees[i];
      this.addStreamedObstacleAABB(t.x - 0.34, t.x + 0.34, t.y, t.y + 4.5, t.z - 0.34, t.z + 0.34);
    }
    for (let i = 0; i < layout.palms.length; i++) {
      const p = layout.palms[i];
      this.addStreamedObstacleAABB(p.x - 0.28, p.x + 0.28, p.y, p.y + 4.8, p.z - 0.28, p.z + 0.28);
    }
  }

  /**
   * Adds an angled permanent drivable CANNON.Box ramp whose top surface transitions seamlessly from
   * y = spec.groundY at the entry edge to y = spec.groundY + spec.peakHeight at the launch lip.
   */
  public addJumpRamp(spec: JumpRampSpec, trackAsStuntRamp = true): CANNON.Body {
    const slopeAngle = Math.atan2(spec.peakHeight, spec.length);
    const hypLen = Math.hypot(spec.length, spec.peakHeight);
    const thickness = 0.6;
    const halfThick = thickness * 0.5;

    const body = new CANNON.Body({
      mass: 0,
      type: CANNON.Body.STATIC,
      material: this.groundMaterial,
      collisionFilterGroup: PHYSICS_GROUP_GROUND,
      collisionFilterMask: PHYSICS_GROUP_VEHICLE,
    });
    body.addShape(new CANNON.Box(new CANNON.Vec3(spec.width * 0.5, halfThick, hypLen * 0.5)));

    const cosA = Math.cos(slopeAngle);
    const sinA = Math.sin(slopeAngle);
    const localCenterY = spec.groundY + spec.peakHeight * 0.5 - halfThick * cosA;
    const localCenterZ = halfThick * sinA;

    const sinY = Math.sin(spec.yaw);
    const cosY = Math.cos(spec.yaw);
    const worldX = spec.x + sinY * localCenterZ;
    const worldZ = spec.z + cosY * localCenterZ;

    body.position.set(worldX, localCenterY, worldZ);

    const qYaw = new CANNON.Quaternion();
    qYaw.setFromAxisAngle(new CANNON.Vec3(0, 1, 0), spec.yaw);
    const qPitch = new CANNON.Quaternion();
    qPitch.setFromAxisAngle(new CANNON.Vec3(1, 0, 0), -slopeAngle);
    qYaw.mult(qPitch, body.quaternion);

    body.updateAABB();
    this.world.addBody(body);
    this.permanentStaticBodies.push(body);

    if (trackAsStuntRamp) {
      this.jumpRamps.push(spec);
    }

    return body;
  }

  /**
   * Registers a dynamic vehicle body into the world and wires debounced collision impact telemetry.
   */
  public addVehicleBody(body: CANNON.Body, onImpact?: VehicleImpactCallback): void {
    body.collisionFilterGroup = PHYSICS_GROUP_VEHICLE;
    body.collisionFilterMask =
      PHYSICS_GROUP_GROUND | PHYSICS_GROUP_OBSTACLE | PHYSICS_GROUP_VEHICLE;

    this.dynamicBodies.add(body);
    this.vehicleBodyIds.add(body.id);
    this.obstacleCellsDirty = true;

    if (onImpact) {
      const handler = (event: { body: CANNON.Body; contact: CANNON.ContactEquation }) => {
        if (this.disposed) return;
        const contact = event.contact;
        if (!contact) return;

        const impactVel = Math.abs(contact.getImpactVelocityAlongNormal());
        if (impactVel < 1.35) return;

        const otherBody = event.body;
        const isVehicleHit = otherBody ? this.vehicleBodyIds.has(otherBody.id) : false;

        const ni = contact.ni;
        const absNy = Math.abs(ni.y);
        const isHardLanding = !isVehicleHit && absNy > 0.72;
        if (isHardLanding && impactVel < 3.4) {
          return;
        }

        // Per-body collision event debounce prevents 20+ redundant callbacks during multi-contact box scrapes
        const prev = this.lastImpactTimeByBody.get(body.id);
        if (
          prev &&
          this.simTimeSeconds - prev.time < IMPACT_DEBOUNCE_SECONDS &&
          impactVel <= prev.vel * 1.35
        ) {
          return;
        }
        if (prev) {
          prev.time = this.simTimeSeconds;
          prev.vel = impactVel;
        } else {
          this.lastImpactTimeByBody.set(body.id, { time: this.simTimeSeconds, vel: impactVel });
        }

        const isBi = contact.bi === body;
        const r = isBi ? contact.ri : contact.rj;

        const out = this.impactEventScratch;
        out.impactVelocity = impactVel;
        out.contactX = body.position.x + r.x;
        out.contactY = body.position.y + r.y;
        out.contactZ = body.position.z + r.z;
        out.normalX = isBi ? ni.x : -ni.x;
        out.normalY = isBi ? ni.y : -ni.y;
        out.normalZ = isBi ? ni.z : -ni.z;
        out.isVehicleHit = isVehicleHit;
        out.isHardLanding = isHardLanding;

        onImpact(out);
      };

      body.addEventListener('collide', handler);
      this.impactCleanupMap.set(body, () => {
        body.removeEventListener('collide', handler);
      });
    }
  }

  /**
   * Registers a hybrid KINEMATIC/DYNAMIC traffic body into cannon-es with impact callbacks.
   * While KINEMATIC, it does not trigger static obstacle cell mounting; once promoted to
   * DYNAMIC on crash, markObstacleCellsDirty() immediately streams nearby city colliders.
   */
  public addTrafficBody(body: CANNON.Body, onImpact?: VehicleImpactCallback): void {
    this.world.addBody(body);
    this.addVehicleBody(body, onImpact);
  }

  public markObstacleCellsDirty(): void {
    this.obstacleCellsDirty = true;
  }

  public removeVehicleBody(body: CANNON.Body): void {
    const cleanup = this.impactCleanupMap.get(body);
    if (cleanup) {
      cleanup();
      this.impactCleanupMap.delete(body);
    }
    this.lastImpactTimeByBody.delete(body.id);
    this.dynamicBodies.delete(body);
    this.vehicleBodyIds.delete(body.id);
    this.world.removeBody(body);
    this.obstacleCellsDirty = true;
  }

  /**
   * Synchronizes the 64m×64m active obstacle cells around awake vehicles so SAPBroadphase
   * never processes 2,600+ distant poles, trees, barriers, or buildings.
   */
  private syncActiveObstacleCells(): void {
    if (this.obstacleCells.size === 0) return;

    const desired = this.desiredObstacleCells;
    desired.clear();

    let hasAwake = false;
    for (const body of this.dynamicBodies) {
      if (body.type !== CANNON.Body.DYNAMIC || body.sleepState === CANNON.Body.SLEEPING) continue;
      hasAwake = true;
      const cx = Math.floor(body.position.x / OBSTACLE_CELL_SIZE);
      const cz = Math.floor(body.position.z / OBSTACLE_CELL_SIZE);
      for (let dx = -1; dx <= 1; dx++) {
        for (let dz = -1; dz <= 1; dz++) {
          const key = packCellKey(cx + dx, cz + dz);
          if (this.obstacleCells.has(key)) {
            desired.add(key);
          }
        }
      }
    }

    // If all vehicles are asleep and cells haven't changed, do zero work
    if (!hasAwake && !this.obstacleCellsDirty) {
      return;
    }

    // Fast equality check: skip rebuild completely if active cell set is unchanged
    let changed = this.obstacleCellsDirty || desired.size !== this.activeObstacleCells.size;
    if (!changed) {
      for (const key of desired) {
        if (!this.activeObstacleCells.has(key)) {
          changed = true;
          break;
        }
      }
    }
    if (!changed) return;

    this.obstacleCellsDirty = false;
    this.activeObstacleCells.clear();
    for (const key of desired) {
      this.activeObstacleCells.add(key);
    }

    // Rebuild exact mounted obstacle set (handles multi-cell buildings cleanly without duplicate addBody)
    const nextMounted = this.nextMountedObstacleBodies;
    nextMounted.clear();
    for (const key of this.activeObstacleCells) {
      const bucket = this.obstacleCells.get(key);
      if (!bucket) continue;
      for (let i = 0; i < bucket.length; i++) {
        const b = bucket[i];
        nextMounted.add(b);
        if (!this.mountedObstacleBodies.has(b)) {
          this.world.addBody(b);
          this.mountedObstacleBodies.add(b);
        }
      }
    }

    for (const b of this.mountedObstacleBodies) {
      if (!nextMounted.has(b)) {
        this.world.removeBody(b);
        this.mountedObstacleBodies.delete(b);
      }
    }
    nextMounted.clear();
  }

  /**
   * Advances cannon-es with fixed 60 Hz internal step and tight dt/substep clamp to eliminate
   * spiral-of-death frame drops during collisions or momentary browser hitches.
   */
  public step(dt: number): void {
    if (this.disposed) return;
    const clampedDt = Math.min(Math.max(dt, 0), 1 / 30);
    if (clampedDt <= 0) return;

    this.simTimeSeconds += clampedDt;
    this.syncActiveObstacleCells();
    this.world.step(PHYSICS_WORLD_FIXED_DT, clampedDt, PHYSICS_WORLD_MAX_SUBSTEPS);
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    this.world.removeEventListener('preStep', this.onWorldPreStep);
    this.raycastVehicles.length = 0;

    for (const cleanup of this.impactCleanupMap.values()) {
      cleanup();
    }
    this.impactCleanupMap.clear();
    this.lastImpactTimeByBody.clear();
    this.dynamicBodies.clear();
    this.vehicleBodyIds.clear();

    for (let i = this.world.constraints.length - 1; i >= 0; i--) {
      this.world.removeConstraint(this.world.constraints[i]);
    }
    for (let i = this.world.bodies.length - 1; i >= 0; i--) {
      this.world.removeBody(this.world.bodies[i]);
    }
    this.permanentStaticBodies.length = 0;
    this.obstacleBodies.length = 0;
    this.obstacleCells.clear();
    this.activeObstacleCells.clear();
    this.desiredObstacleCells.clear();
    this.mountedObstacleBodies.clear();
    this.jumpRamps.length = 0;
  }
}
