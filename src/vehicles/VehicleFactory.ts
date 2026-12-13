import type { CollisionWorld } from '../physics/CollisionWorld';
import type { PhysicsWorld, VehicleImpactEvent } from '../physics/PhysicsWorld';
import type { WaterPhysics } from '../physics/WaterPhysics';
import {
  createVehicleImpulsePairResult,
  resolveVehiclePairCollision,
  type VehicleRigidBodyState,
} from '../physics/vehicleCollisionMath';
import type { DynamicVehicleObstacle } from '../player/playerMath';
import { PoliceCarEnhancer } from '../police/PoliceCarEnhancer';
import {
  RaycastCar,
  type RaycastCarPhysicsAdapter,
  type RaycastCarRigAdapter,
} from './RaycastCar';
import { CarRig } from './SportsCarBuilder';
import {
  type AssetLoadingProgress,
  VehicleAssetLoader,
} from './VehicleAssetLoader';
import { buildVehicleAssemblySpec } from './VehicleBuilders';
import {
  VEHICLE_CATALOG,
  type FleetLineupSlot,
  type VehicleClassId,
} from './VehicleCatalog';
import {
  cloneVehicleConfig,
  type VehiclePhysicsConfig,
} from './VehicleConfig';
import {
  DEFAULT_FLEET_MANIFEST_IDS,
  VEHICLE_MANIFEST,
  type VehicleManifestEntry,
  getManifestForClass,
} from './VehicleManifest';
import type { VehicleMaterials } from './VehicleMaterials';
import {
  VehiclePhysics,
  type VehicleControlInput,
} from './VehiclePhysics';
import type { VehicleSpecs } from './vehicleMath';
import { WheelGeometryCache } from './WheelBuilder';

export type VehicleRigLike = CarRig | RaycastCarRigAdapter;
export type VehiclePhysicsLike = VehiclePhysics | RaycastCarPhysicsAdapter;

export interface CreateVehicleOptions {
  id?: string;
  manifestId?: string;
  paintHex?: number;
  plateText?: string;
  x?: number;
  y?: number;
  z?: number;
  yaw?: number;
  isMobile?: boolean;
  isSoftwareGl?: boolean;
  enableSpotLights?: boolean;
  startSleeping?: boolean;
}

export interface VehicleManagerOptions {
  isMobile?: boolean;
  isSoftwareGl?: boolean;
  /** When provided, all spawned vehicles run on real 3D cannon-es RaycastVehicle physics + GLB assets! */
  physicsWorld?: PhysicsWorld;
  assetLoader?: VehicleAssetLoader;
  onVehicleImpact?: (event: VehicleImpactEvent, vehicle: VehicleInstance) => void;
  onAssetLoadingProgress?: (progress: AssetLoadingProgress) => void;
}

const NEUTRAL_INPUT: VehicleControlInput = {
  throttle: 0,
  brake: 0,
  steer: 0,
  handbrake: false,
};

/**
 * Runtime vehicle entity uniting visual rig (real .glb or procedural fallback),
 * physics engine (3D cannon-es RaycastCar OR legacy 2D VehiclePhysics), class specs,
 * per-vehicle tuning config, SpotLight ownership, and zero-CPU parked sleep optimization.
 */
export class VehicleInstance {
  public readonly id: string;
  public readonly type: VehicleClassId;
  public readonly displayName: string;
  public readonly rig: VehicleRigLike;
  public readonly physics: VehiclePhysicsLike;
  public readonly specs: VehicleSpecs;
  public readonly baseConfig: VehiclePhysicsConfig;
  public readonly raycastCar: RaycastCar | null;
  public readonly manifest: VehicleManifestEntry | null;
  public readonly policeEnhancer: PoliceCarEnhancer | null;
  public readonly isPoliceVehicle: boolean;
  public readonly maxHealth: number;

  private sleeping = false;
  private driverPresent = false;
  private activePlayerVehicle = false;
  private aiControlInput: VehicleControlInput | null = null;
  private disposed = false;

  // Reusable zero-GC OBB obstacle descriptor for PlayerController & VehicleInteraction
  private readonly obstacleScratch: DynamicVehicleObstacle;

  constructor(
    id: string,
    type: VehicleClassId,
    displayName: string,
    rig: VehicleRigLike,
    physics: VehiclePhysicsLike,
    baseConfig: VehiclePhysicsConfig,
    startSleeping = true,
    raycastCar: RaycastCar | null = null,
    manifest: VehicleManifestEntry | null = null
  ) {
    this.id = id;
    this.type = type;
    this.displayName = displayName;
    this.rig = rig;
    this.physics = physics;
    this.specs = rig.specs;
    this.baseConfig = cloneVehicleConfig(baseConfig);
    this.sleeping = startSleeping;
    this.raycastCar = raycastCar;
    this.manifest = manifest;
    this.isPoliceVehicle = type === 'police' || manifest?.id === 'police_interceptor';
    this.maxHealth = this.isPoliceVehicle ? 165 : 100;
    this.policeEnhancer = this.isPoliceVehicle
      ? new PoliceCarEnhancer(rig, (id.length * 0.19) % 0.68)
      : null;

    this.obstacleScratch = {
      x: physics.getPositionX(),
      z: physics.getPositionZ(),
      yaw: physics.getYaw(),
      halfWidth: rig.specs.halfWidth,
      halfLength: rig.specs.halfLength,
      height: rig.specs.height,
      groundY: physics.getPositionY(),
      profile: VEHICLE_CATALOG[type].heightProfile,
    };
  }

  public get config(): VehiclePhysicsConfig {
    return this.physics.config;
  }

  public get isSleeping(): boolean {
    if (this.raycastCar) {
      return this.raycastCar.isSleeping();
    }
    return this.sleeping;
  }

  public get hasDriver(): boolean {
    return this.driverPresent;
  }

  public get isActivePlayerVehicle(): boolean {
    return this.activePlayerVehicle;
  }

  public get isFlooded(): boolean {
    return this.raycastCar?.getIsFlooded() ?? false;
  }

  private health01 = 1.0;

  public getHealth01(): number {
    return this.health01;
  }

  public isWrecked(): boolean {
    return this.health01 <= 0.1 || this.isFlooded;
  }

  public applyImpactDamage(impactSpeedMs: number): number {
    if (impactSpeedMs < 5.5) return this.health01;
    const rawLoss = Math.min(0.28, (impactSpeedMs - 5.0) * 0.015);
    const scaledLoss = rawLoss * (100 / this.maxHealth);
    this.health01 = Math.max(0.08, this.health01 - scaledLoss);
    return this.health01;
  }

  public repair(): void {
    this.health01 = 1.0;
  }

  public setAiControlInput(input: VehicleControlInput | null): void {
    this.aiControlInput = input;
    if (input) {
      this.sleeping = false;
    }
  }

  public getAiControlInput(): VehicleControlInput | null {
    return this.aiControlInput;
  }

  /**
   * Immediately wakes the vehicle so physics resumes (on enter, input, reset, or impulse).
   */
  public wake(): void {
    this.sleeping = false;
    this.raycastCar?.wake();
  }

  public setDriverPresent(present: boolean): void {
    this.driverPresent = present;
    if (this.raycastCar) {
      this.raycastCar.setDriverPresent(present);
    } else {
      this.rig.setEngineRunning(present);
    }
    if (present) {
      this.sleeping = false;
    }
  }

  public setActivePlayerVehicle(active: boolean): void {
    this.activePlayerVehicle = active;
    if (this.raycastCar) {
      this.raycastCar.setActivePlayerVehicle(active);
    } else {
      this.rig.setSpotLightsEnabled(active);
    }
    if (active) {
      this.sleeping = false;
    }
  }

  public setNightFactor(nightFactor: number): void {
    this.rig.setHeadlights(nightFactor);
    this.policeEnhancer?.setNightFactor(nightFactor);
  }

  public resetToPose(x: number, y: number, z: number, yaw: number): void {
    this.sleeping = false;
    this.physics.resetToPose(x, y, z, yaw);
  }

  public applySuspensionImpulse(heaveVel: number, pitchVel = 0, rollVel = 0): void {
    this.sleeping = false;
    this.physics.applySuspensionImpulse(heaveVel, pitchVel, rollVel);
  }

  /**
   * Legacy single-vehicle update (used when not backed by cannon-es PhysicsWorld).
   */
  public update(dt: number, input?: VehicleControlInput): void {
    if (this.disposed) return;

    const effectiveInput = input ?? NEUTRAL_INPUT;
    const hasActiveInput =
      effectiveInput.throttle > 0.01 ||
      effectiveInput.brake > 0.01 ||
      Math.abs(effectiveInput.steer) > 0.01 ||
      Boolean(effectiveInput.handbrake);

    if (hasActiveInput || this.driverPresent) {
      this.sleeping = false;
    }

    if (this.raycastCar) {
      this.raycastCar.applyControlInput(dt, effectiveInput);
      return;
    }

    if (!this.sleeping) {
      this.physics.update(dt, effectiveInput);

      // Automatically put unoccupied stationary vehicles to sleep once suspension settles
      if (!this.driverPresent && !hasActiveInput && this.physics.isSettled()) {
        this.sleeping = true;
      }
    }

    this.rig.update(dt);
  }

  /**
   * Returns a reused DynamicVehicleObstacle struct describing this car's current world OBB (0 GC).
   */
  public getDynamicObstacle(): DynamicVehicleObstacle {
    this.obstacleScratch.x = this.physics.getPositionX();
    this.obstacleScratch.z = this.physics.getPositionZ();
    this.obstacleScratch.yaw = this.physics.getYaw();
    this.obstacleScratch.groundY = this.physics.getPositionY();
    return this.obstacleScratch;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.policeEnhancer?.dispose();
    if (this.raycastCar) {
      this.raycastCar.dispose();
    } else {
      this.rig.dispose();
    }
  }
}

/**
 * Unified factory & registry for spawning and managing fleet vehicles.
 * When initialized with `physicsWorld`, spawns real 3D cannon-es `RaycastCar` vehicles
 * with async .glb asset loading (Ferrari 458 + fleet) and 3D rigid-body car-to-car collisions.
 * When initialized without `physicsWorld`, preserves full compatibility with legacy 2D VehiclePhysics tests.
 */
export class VehicleManager {
  public readonly vehicles: VehicleInstance[] = [];
  public readonly wheelGeometryCache = new WheelGeometryCache();

  private readonly materials: VehicleMaterials;
  private readonly collisionWorld: CollisionWorld;
  private readonly physicsWorld: PhysicsWorld | null;
  private waterPhysics: WaterPhysics | null = null;
  private readonly assetLoader: VehicleAssetLoader | null;
  private readonly ownsAssetLoader: boolean;
  private readonly isMobile: boolean;
  private readonly isSoftwareGl: boolean;
  private readonly onVehicleImpact?: (event: VehicleImpactEvent, vehicle: VehicleInstance) => void;
  private readonly onAssetLoadingProgress?: (progress: AssetLoadingProgress) => void;

  private readonly obstaclesScratch: DynamicVehicleObstacle[] = [];
  private readonly bodyAScratch: VehicleRigidBodyState = {
    x: 0,
    z: 0,
    vx: 0,
    vz: 0,
    yaw: 0,
    yawRate: 0,
    halfWidth: 0,
    halfLength: 0,
    mass: 1500,
  };
  private readonly bodyBScratch: VehicleRigidBodyState = {
    x: 0,
    z: 0,
    vx: 0,
    vz: 0,
    yaw: 0,
    yawRate: 0,
    halfWidth: 0,
    halfLength: 0,
    mass: 1500,
  };
  private readonly pairCollisionScratch = createVehicleImpulsePairResult();
  private activeVehicle: VehicleInstance | null = null;
  private nextIdCounter = 1;
  private currentNightFactor = 0;
  private disposed = false;

  constructor(
    materials: VehicleMaterials,
    collisionWorld: CollisionWorld,
    options: VehicleManagerOptions = {}
  ) {
    this.materials = materials;
    this.collisionWorld = collisionWorld;
    this.isMobile = options.isMobile ?? false;
    this.isSoftwareGl = options.isSoftwareGl ?? false;
    this.physicsWorld = options.physicsWorld ?? null;
    this.onVehicleImpact = options.onVehicleImpact;
    this.onAssetLoadingProgress = options.onAssetLoadingProgress;

    if (options.assetLoader) {
      this.assetLoader = options.assetLoader;
      this.ownsAssetLoader = false;
    } else {
      this.assetLoader = null;
      this.ownsAssetLoader = false;
    }
  }

  public setWaterPhysics(waterPhysics: WaterPhysics | null): void {
    this.waterPhysics = waterPhysics;
  }

  /**
   * Unified VehicleFactory entry point: spawns a 3D cannon-es RaycastCar when PhysicsWorld is attached,
   * or a legacy procedural CarRig + VehiclePhysics otherwise.
   */
  public createVehicle(
    type: VehicleClassId,
    options: CreateVehicleOptions = {}
  ): VehicleInstance {
    if (this.physicsWorld) {
      const manifest = options.manifestId
        ? (VEHICLE_MANIFEST[options.manifestId] ?? getManifestForClass(type))
        : getManifestForClass(type);
      return this.createRaycastVehicle(manifest, options);
    }

    const def = VEHICLE_CATALOG[type];
    const id = options.id ?? `${type}_${this.nextIdCounter++}`;
    const assembly = buildVehicleAssemblySpec(type, this.materials);

    const rig = new CarRig(this.materials, {
      assembly,
      paintHex: options.paintHex ?? def.defaultPaintHex,
      plateText: options.plateText ?? def.defaultPlate,
      isMobile: options.isMobile ?? this.isMobile,
      isSoftwareGl: options.isSoftwareGl ?? this.isSoftwareGl,
      wheelGeometryCache: this.wheelGeometryCache,
      enableSpotLights: options.enableSpotLights ?? false,
    });
    rig.setEngineRunning(false);
    rig.setHeadlights(this.currentNightFactor);

    const configCopy = cloneVehicleConfig(def.physicsConfig);
    const physics = new VehiclePhysics(rig, this.collisionWorld, configCopy);

    if (options.x !== undefined && options.z !== undefined) {
      physics.resetToPose(options.x, options.y ?? 0, options.z, options.yaw ?? 0);
    }

    const instance = new VehicleInstance(
      id,
      type,
      def.displayName,
      rig,
      physics,
      def.physicsConfig,
      options.startSleeping ?? true
    );
    this.vehicles.push(instance);
    return instance;
  }

  /**
   * Creates a real 3D cannon-es RaycastCar from a VehicleManifestEntry.
   */
  public createRaycastVehicle(
    manifest: VehicleManifestEntry,
    options: CreateVehicleOptions = {}
  ): VehicleInstance {
    if (!this.physicsWorld) {
      throw new Error('PhysicsWorld is required to create a RaycastCar.');
    }

    const id = options.id ?? `${manifest.id}_${this.nextIdCounter++}`;
    let instanceRef: VehicleInstance | null = null;

    const raycastCar = new RaycastCar({
      id,
      manifest,
      physicsWorld: this.physicsWorld,
      collisionWorld: this.collisionWorld,
      materials: this.materials,
      wheelGeometryCache: this.wheelGeometryCache,
      paintHex: options.paintHex ?? manifest.defaultPaintHex,
      isMobile: options.isMobile ?? this.isMobile,
      isSoftwareGl: options.isSoftwareGl ?? this.isSoftwareGl,
      enableSpotLights: options.enableSpotLights ?? false,
      startSleeping: options.startSleeping ?? true,
      onImpact: (event) => {
        if (instanceRef) {
          this.onVehicleImpact?.(event, instanceRef);
        }
      },
    });
    raycastCar.setEngineRunning(false);
    raycastCar.setHeadlights(this.currentNightFactor);

    if (options.x !== undefined && options.z !== undefined) {
      raycastCar.resetToPose(options.x, options.y ?? 0, options.z, options.yaw ?? 0);
      if (options.startSleeping ?? true) {
        raycastCar.chassisBody.sleep();
      }
    }

    const instance = new VehicleInstance(
      id,
      manifest.vehicleClass,
      manifest.displayName,
      raycastCar.rig,
      raycastCar.physics,
      raycastCar.baseConfig,
      options.startSleeping ?? true,
      raycastCar,
      manifest
    );
    instanceRef = instance;
    this.vehicles.push(instance);
    return instance;
  }

  /**
   * Spawns the 3D fleet lineup (Ferrari 458 + GT Coupe + Urban SUV + City Taxi)
   * and asynchronously downloads/attaches all configured .glb models with progress reporting.
   */
  public spawnLineup(slots: readonly FleetLineupSlot[]): VehicleInstance[] {
    const spawned: VehicleInstance[] = [];

    if (this.physicsWorld) {
      const targetIds = DEFAULT_FLEET_MANIFEST_IDS;
      for (let i = 0; i < targetIds.length; i++) {
        const manifest = VEHICLE_MANIFEST[targetIds[i]];
        if (!manifest) continue;
        // Match slot by vehicleClass or index
        const slot =
          slots.find((s) => s.type === manifest.vehicleClass) ?? slots[i % slots.length];
        if (!slot) continue;

        const v = this.createRaycastVehicle(manifest, {
          id: `fleet_${manifest.id}`,
          x: slot.pose.x,
          y: slot.pose.y,
          z: slot.pose.z,
          yaw: slot.pose.yaw,
          enableSpotLights: false,
          startSleeping: true,
        });
        spawned.push(v);
      }

      // Only trigger async .glb loading if any spawned vehicle declares external modelUrls
      const hasExternalGlbs = spawned.some(
        (inst) => inst.manifest && inst.manifest.modelUrls.length > 0
      );
      if (hasExternalGlbs) {
        void this.loadFleetGlbAssets(spawned);
      } else {
        this.onAssetLoadingProgress?.({
          loading: false,
          loadedCount: 0,
          totalCount: 0,
          currentLabel: '',
        });
      }
      return spawned;
    }

    for (const slot of slots) {
      const v = this.createVehicle(slot.type, {
        id: `fleet_${slot.type}`,
        x: slot.pose.x,
        y: slot.pose.y,
        z: slot.pose.z,
        yaw: slot.pose.yaw,
        enableSpotLights: false,
        startSleeping: true,
      });
      spawned.push(v);
    }
    return spawned;
  }

  private async loadFleetGlbAssets(instances: readonly VehicleInstance[]): Promise<void> {
    if (this.disposed) return;

    const glbTargets = instances.filter(
      (inst) => inst.raycastCar && inst.manifest && inst.manifest.modelUrls.length > 0
    );
    const total = glbTargets.length;
    if (total === 0) {
      this.onAssetLoadingProgress?.({
        loading: false,
        loadedCount: 0,
        totalCount: 0,
        currentLabel: '',
      });
      return;
    }

    const loader =
      this.assetLoader ??
      new VehicleAssetLoader({
        isMobile: this.isMobile,
        isSoftwareGl: this.isSoftwareGl,
      });
    const ownsTempLoader = !this.assetLoader;

    let loaded = 0;
    this.onAssetLoadingProgress?.({
      loading: true,
      loadedCount: 0,
      totalCount: total,
      currentLabel: glbTargets[0].displayName,
    });

    for (let i = 0; i < glbTargets.length; i++) {
      if (this.disposed) return;
      const inst = glbTargets[i];
      const manifest = inst.manifest!;
      const raycastCar = inst.raycastCar!;

      this.onAssetLoadingProgress?.({
        loading: true,
        loadedCount: loaded,
        totalCount: total,
        currentLabel: manifest.displayName,
      });

      const asset = await loader.loadVehicle(
        manifest,
        raycastCar.getCurrentPaintPreset().hex
      );
      if (this.disposed) {
        asset?.dispose();
        if (ownsTempLoader) loader.dispose();
        return;
      }
      if (asset) {
        raycastCar.attachGlbAsset(asset);
      }
      loaded++;
    }

    if (ownsTempLoader) {
      loader.dispose();
    }

    if (!this.disposed) {
      this.onAssetLoadingProgress?.({
        loading: false,
        loadedCount: loaded,
        totalCount: total,
        currentLabel: '',
      });
    }
  }

  public getById(id: string): VehicleInstance | undefined {
    for (let i = 0; i < this.vehicles.length; i++) {
      if (this.vehicles[i].id === id) return this.vehicles[i];
    }
    return undefined;
  }

  public getByType(type: VehicleClassId): VehicleInstance | undefined {
    for (let i = 0; i < this.vehicles.length; i++) {
      if (this.vehicles[i].type === type) return this.vehicles[i];
    }
    return undefined;
  }

  public getActiveVehicle(): VehicleInstance | null {
    return this.activeVehicle;
  }

  /**
   * Transfers active player vehicle & real SpotLight ownership cleanly to a single vehicle
   * (or clears active ownership when null). Guarantees at most 1 car uses real SpotLights!
   */
  public setActiveVehicle(vehicle: VehicleInstance | null): void {
    this.activeVehicle = vehicle;
    for (let i = 0; i < this.vehicles.length; i++) {
      const v = this.vehicles[i];
      v.setActivePlayerVehicle(v === vehicle);
    }
  }

  /**
   * Syncs DayNightCycle nightFactor across every vehicle in the fleet (headlights, taillights,
   * and Taxi glowing roof lightbox!).
   */
  public setNightFactorAll(nightFactor: number): void {
    this.currentNightFactor = nightFactor;
    for (let i = 0; i < this.vehicles.length; i++) {
      this.vehicles[i].setNightFactor(nightFactor);
    }
  }

  /**
   * Steps all fleet vehicles:
   * - In 3D cannon-es mode: applies controls -> steps PhysicsWorld -> syncs all chassis & 4 wheel transforms.
   * - In legacy mode: steps 120 Hz VehiclePhysics + pairwise 2D SAT OBB collisions.
   */
  public updateAll(
    dt: number,
    drivenVehicle: VehicleInstance | null,
    driveInput?: VehicleControlInput
  ): void {
    const count = this.vehicles.length;

    if (this.physicsWorld) {
      // 1. Apply GTA controls & drift frictionSlip before stepping cannon-es
      for (let i = 0; i < count; i++) {
        const v = this.vehicles[i];
        const rc = v.raycastCar;
        if (!rc) continue;
        if (v === drivenVehicle && driveInput) {
          rc.applyControlInput(dt, driveInput);
        } else {
          const aiInput = v.getAiControlInput();
          if (aiInput) {
            rc.applyControlInput(dt, aiInput);
          } else {
            rc.applyControlInput(dt);
          }
        }
      }

      // 1b. Apply 3D water hydrodynamics, buoyancy, flooding & sinking forces before cannon-es step
      if (this.waterPhysics) {
        this.waterPhysics.step(dt, this.vehicles);
      }

      // 2. Step unified 3D cannon-es world (suspension rays, rigid bodies, car-vs-car, ramp, buildings)
      this.physicsWorld.step(dt);

      // 3. Synchronize Three.js chassis & 4 detached wheels + wheel skid/smoke telemetry + police lightbars (0 GC)
      for (let i = 0; i < count; i++) {
        const v = this.vehicles[i];
        const rc = v.raycastCar;
        if (rc) {
          rc.syncVisuals(dt);
        }
        v.policeEnhancer?.update(dt);
      }
      return;
    }

    // Legacy 2D physics path (kept intact for existing VehicleFleet.test.ts)
    for (let i = 0; i < count; i++) {
      const v = this.vehicles[i];
      if (v === drivenVehicle && driveInput) {
        v.update(dt, driveInput);
      } else {
        v.update(dt);
      }
    }

    for (let i = 0; i < count; i++) {
      const a = this.vehicles[i];
      for (let j = i + 1; j < count; j++) {
        const b = this.vehicles[j];
        if (a.isSleeping && b.isSleeping) continue;
        if (!(a.physics instanceof VehiclePhysics) || !(b.physics instanceof VehiclePhysics)) {
          continue;
        }

        const bodyA = this.bodyAScratch;
        bodyA.x = a.physics.getPositionX();
        bodyA.z = a.physics.getPositionZ();
        bodyA.vx = a.physics.getVelocityX();
        bodyA.vz = a.physics.getVelocityZ();
        bodyA.yaw = a.physics.getYaw();
        bodyA.yawRate = a.physics.getYawRate();
        bodyA.halfWidth = a.specs.halfWidth;
        bodyA.halfLength = a.specs.halfLength;
        bodyA.mass = a.config.mass;

        const bodyB = this.bodyBScratch;
        bodyB.x = b.physics.getPositionX();
        bodyB.z = b.physics.getPositionZ();
        bodyB.vx = b.physics.getVelocityX();
        bodyB.vz = b.physics.getVelocityZ();
        bodyB.yaw = b.physics.getYaw();
        bodyB.yawRate = b.physics.getYawRate();
        bodyB.halfWidth = b.specs.halfWidth;
        bodyB.halfLength = b.specs.halfLength;
        bodyB.mass = b.config.mass;

        const res = this.pairCollisionScratch;
        if (resolveVehiclePairCollision(bodyA, bodyB, res)) {
          a.wake();
          b.wake();
          a.physics.applyWorldSeparation(res.sepAx, res.sepAz);
          b.physics.applyWorldSeparation(res.sepBx, res.sepBz);

          if (res.impactSpeed > 0.01) {
            a.physics.applyVehicleCollisionImpulse(
              res.dvAx,
              res.dvAz,
              res.dYawRateA,
              res.impactSpeed,
              res.normalX,
              res.normalZ
            );
            b.physics.applyVehicleCollisionImpulse(
              res.dvBx,
              res.dvBz,
              res.dYawRateB,
              res.impactSpeed,
              -res.normalX,
              -res.normalZ
            );
          }
        }
      }
    }
  }

  /**
   * Returns a zero-GC array of all fleet vehicle OBB obstacles for PlayerController collisions.
   */
  public getDynamicObstacles(): readonly DynamicVehicleObstacle[] {
    this.obstaclesScratch.length = this.vehicles.length;
    for (let i = 0; i < this.vehicles.length; i++) {
      this.obstaclesScratch[i] = this.vehicles[i].getDynamicObstacle();
    }
    return this.obstaclesScratch;
  }

  public removeVehicle(vehicle: VehicleInstance): boolean {
    const idx = this.vehicles.indexOf(vehicle);
    if (idx < 0) return false;

    this.vehicles.splice(idx, 1);
    if (this.activeVehicle === vehicle) {
      this.activeVehicle = null;
    }
    vehicle.dispose();
    return true;
  }

  /**
   * Returns count of visible active vehicles in the city (excluding underground pooled cars).
   */
  public getVisibleVehicleCount(): number {
    let count = 0;
    for (let i = 0; i < this.vehicles.length; i++) {
      const v = this.vehicles[i];
      if (v.rig.root.visible && v.physics.getPositionY() > -10) {
        count++;
      }
    }
    return count;
  }

  public getActivePhysicsCount(): number {
    let count = 0;
    for (let i = 0; i < this.vehicles.length; i++) {
      if (!this.vehicles[i].isSleeping) count++;
    }
    return count;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (let i = 0; i < this.vehicles.length; i++) {
      this.vehicles[i].dispose();
    }
    this.vehicles.length = 0;
    this.obstaclesScratch.length = 0;
    this.activeVehicle = null;
    this.wheelGeometryCache.dispose();
    if (this.ownsAssetLoader && this.assetLoader) {
      this.assetLoader.dispose();
    }
  }
}
