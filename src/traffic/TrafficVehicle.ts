import * as CANNON from 'cannon-es';
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { CollisionWorld } from '../physics/CollisionWorld';
import {
  PHYSICS_GROUP_GROUND,
  PHYSICS_GROUP_OBSTACLE,
  PHYSICS_GROUP_VEHICLE,
  type PhysicsWorld,
  type VehicleImpactEvent,
} from '../physics/PhysicsWorld';
import type { DynamicVehicleObstacle } from '../player/playerMath';
import { normalizeForMerge, safeMerge, type DoorSideSpec } from '../vehicles/SportsCarBuilder';
import { buildVehicleAssemblySpec } from '../vehicles/VehicleBuilders';
import { VEHICLE_CATALOG, type VehicleClassId } from '../vehicles/VehicleCatalog';
import { type VehicleManifestEntry, getManifestForClass } from '../vehicles/VehicleManifest';
import type { VehicleMaterials } from '../vehicles/VehicleMaterials';
import {
  type TurnSignalBlinkState,
  type TurnSignalMode,
  type VehicleSpecs,
  computeTurnSignalBlink,
} from '../vehicles/vehicleMath';
import {
  TrafficPathFollower,
  type TrafficFollowerPose,
  type TrafficGraphIndex,
} from './TrafficPathFollower';
import {
  TrafficDriverAI,
  type TrafficAIDecision,
  type TrafficHornPitchType,
  getHornPitchTypeForClass,
} from './TrafficDriverAI';
import type { TrafficSignalColor } from './TrafficLightSystem';
import type { TrafficSensorQuery } from './TrafficSensorSystem';

export type TrafficVehicleState = 'POOLED' | 'CRUISING' | 'DYNAMIC_CRASHED' | 'HIJACKED';

export interface TrafficCrashCallback {
  (vehicle: TrafficVehicle, event: VehicleImpactEvent): void;
}

export interface TrafficClassVisualTemplate {
  readonly vehicleClass: VehicleClassId;
  readonly specs: VehicleSpecs;
  readonly paintGeo: THREE.BufferGeometry;
  readonly glassGeo: THREE.BufferGeometry;
  readonly trimGeo: THREE.BufferGeometry;
  readonly headlightsGeo: THREE.BufferGeometry;
  readonly taillightsGeo: THREE.BufferGeometry;
  readonly turnLeftGeo: THREE.BufferGeometry;
  readonly turnRightGeo: THREE.BufferGeometry;
  readonly taxiSignGeo: THREE.BufferGeometry | null;
  readonly wheelGeo: THREE.BufferGeometry;
}

/**
 * Shared low-draw-call visual template & material cache for ALL pooled traffic vehicles.
 *
 * - Builds procedural geometry ONCE per VehicleClassId (max 6 classes) instead of 26x!
 * - Merges closed doors, trim, interior, chrome & plates so each active traffic car needs only
 *   5 chassis meshes (+ 4 lightweight single-draw-call vertex-colored wheels = 9 draw calls total,
 *   down from ~34 per full CarRig) and casts shadows with ONLY 1 paint mesh!
 * - Shares ALL optics, glass, trim, wheel, and cached paint materials across the entire pool.
 */
export class TrafficVisualTemplateCache {
  private readonly materials: VehicleMaterials;
  private readonly isMobile: boolean;
  private readonly templates = new Map<VehicleClassId, TrafficClassVisualTemplate>();
  private readonly paintMaterials = new Map<number, THREE.Material>();

  public readonly glassMat: THREE.Material;
  public readonly trimMat: THREE.Material;
  public readonly wheelMat: THREE.MeshStandardMaterial;
  public readonly headlightMat: THREE.MeshStandardMaterial;
  public readonly headlightHighBeamMat: THREE.MeshStandardMaterial;
  public readonly taillightIdleMat: THREE.MeshStandardMaterial;
  public readonly taillightBrakeMat: THREE.MeshStandardMaterial;
  public readonly turnSignalOnMat: THREE.MeshStandardMaterial;
  public readonly taxiSignMat: THREE.MeshStandardMaterial;

  private nightFactor = 0;
  private disposed = false;

  constructor(materials: VehicleMaterials, isMobile = false) {
    this.materials = materials;
    this.isMobile = isMobile;
    this.glassMat = materials.glass;
    this.trimMat = materials.interiorDark;

    this.wheelMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.62,
      metalness: 0.28,
    });

    this.headlightMat = new THREE.MeshStandardMaterial({
      color: 0xf4f8ff,
      emissive: 0xfff5dc,
      emissiveIntensity: 0.35,
      roughness: 0.14,
      metalness: 0.08,
      toneMapped: false,
    });

    this.headlightHighBeamMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      emissive: 0xfff9e8,
      emissiveIntensity: 6.2,
      roughness: 0.1,
      metalness: 0.04,
      toneMapped: false,
    });

    this.taillightIdleMat = new THREE.MeshStandardMaterial({
      color: 0x6e0d12,
      emissive: 0xd9181f,
      emissiveIntensity: 0.18,
      roughness: 0.28,
      metalness: 0.1,
    });

    this.taillightBrakeMat = new THREE.MeshStandardMaterial({
      color: 0xa81216,
      emissive: 0xff1e24,
      emissiveIntensity: 2.35,
      roughness: 0.22,
      metalness: 0.08,
    });

    this.turnSignalOnMat = new THREE.MeshStandardMaterial({
      color: 0xf59e0b,
      emissive: 0xff9d00,
      emissiveIntensity: 2.2,
      roughness: 0.24,
      metalness: 0.08,
    });

    this.taxiSignMat = new THREE.MeshStandardMaterial({
      color: 0xfacc15,
      emissive: 0xffd23f,
      emissiveIntensity: 0.2,
      roughness: 0.35,
      metalness: 0.05,
    });
  }

  public setNightFactor(nightFactor: number): void {
    const nf = Math.max(0, Math.min(1, nightFactor));
    if (Math.abs(nf - this.nightFactor) < 0.01) return;
    this.nightFactor = nf;
    this.headlightMat.emissiveIntensity = 0.25 + nf * 2.55;
    this.taillightIdleMat.emissiveIntensity = 0.18 + nf * 1.15;
    this.taxiSignMat.emissiveIntensity = 0.2 + nf * 1.65;
  }

  public getPaintMaterial(paintHex: number): THREE.Material {
    const cached = this.paintMaterials.get(paintHex);
    if (cached) return cached;

    const mat = this.isMobile
      ? new THREE.MeshStandardMaterial({
          color: paintHex,
          roughness: 0.26,
          metalness: 0.32,
        })
      : new THREE.MeshPhysicalMaterial({
          color: paintHex,
          roughness: 0.22,
          metalness: 0.3,
          clearcoat: 0.85,
          clearcoatRoughness: 0.12,
        });
    this.paintMaterials.set(paintHex, mat);
    return mat;
  }

  public getTemplate(vehicleClass: VehicleClassId): TrafficClassVisualTemplate {
    const existing = this.templates.get(vehicleClass);
    if (existing) return existing;

    const assembly = buildVehicleAssemblySpec(vehicleClass, this.materials);

    const paintParts: THREE.BufferGeometry[] = [normalizeForMerge(assembly.paintBodyGeometry)];
    const glassParts: THREE.BufferGeometry[] = [normalizeForMerge(assembly.glassGeometry)];
    const trimParts: THREE.BufferGeometry[] = [
      normalizeForMerge(assembly.trimGeometry),
      normalizeForMerge(assembly.interiorGeometry),
      normalizeForMerge(assembly.chromeGeometry),
      normalizeForMerge(assembly.licensePlatesGeometry),
    ];

    const appendDoor = (door: DoorSideSpec | undefined): void => {
      if (!door) return;
      door.paintGeometry.translate(door.hingeX, door.hingeY, door.hingeZ);
      paintParts.push(normalizeForMerge(door.paintGeometry));

      if (door.glassGeometry) {
        door.glassGeometry.translate(door.hingeX, door.hingeY, door.hingeZ);
        glassParts.push(normalizeForMerge(door.glassGeometry));
      }
      if (door.trimGeometry) {
        door.trimGeometry.translate(door.hingeX, door.hingeY, door.hingeZ);
        trimParts.push(normalizeForMerge(door.trimGeometry));
      }
      if (door.interiorGeometry) {
        door.interiorGeometry.translate(door.hingeX, door.hingeY, door.hingeZ);
        trimParts.push(normalizeForMerge(door.interiorGeometry));
      }
      if (door.extraPart) {
        door.extraPart.geometry.dispose();
      }
    };

    appendDoor(assembly.leftDoor);
    appendDoor(assembly.rightDoor);

    // Dispose unused heavy interior/detail extras for lightweight traffic instances
    assembly.reverseLightsGeometry.dispose();
    assembly.gaugeClusterGeometry?.dispose();
    if (assembly.extraParts) {
      for (const extra of assembly.extraParts) {
        extra.geometry.dispose();
      }
    }

    const tailParts: THREE.BufferGeometry[] = [
      normalizeForMerge(assembly.taillightsGeometry),
      normalizeForMerge(assembly.brakeCenterGeometry),
    ];

    const template: TrafficClassVisualTemplate = {
      vehicleClass,
      specs: assembly.specs,
      paintGeo: safeMerge(paintParts),
      glassGeo: safeMerge(glassParts),
      trimGeo: safeMerge(trimParts),
      headlightsGeo: assembly.headlightsGeometry,
      taillightsGeo: safeMerge(tailParts),
      turnLeftGeo: assembly.turnLeftGeometry,
      turnRightGeo: assembly.turnRightGeometry,
      taxiSignGeo: assembly.taxiSignGeometry ?? null,
      wheelGeo: buildLightweightTrafficWheelGeometry(
        assembly.specs.wheelRadius,
        assembly.specs.frontTireWidth
      ),
    };

    this.templates.set(vehicleClass, template);
    return template;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    for (const tpl of this.templates.values()) {
      tpl.paintGeo.dispose();
      tpl.glassGeo.dispose();
      tpl.trimGeo.dispose();
      tpl.headlightsGeo.dispose();
      tpl.taillightsGeo.dispose();
      tpl.turnLeftGeo.dispose();
      tpl.turnRightGeo.dispose();
      tpl.taxiSignGeo?.dispose();
      tpl.wheelGeo.dispose();
    }
    this.templates.clear();

    for (const mat of this.paintMaterials.values()) {
      mat.dispose();
    }
    this.paintMaterials.clear();

    this.wheelMat.dispose();
    this.headlightMat.dispose();
    this.headlightHighBeamMat.dispose();
    this.taillightIdleMat.dispose();
    this.taillightBrakeMat.dispose();
    this.turnSignalOnMat.dispose();
    this.taxiSignMat.dispose();
  }
}

/**
 * Builds a crisp, single-draw-call vertex-colored wheel geometry (14-segment tire + metallic hub
 * + 5 radial spokes so rolling spin is unmistakably visible at 60 FPS for ~180 triangles).
 */
function buildLightweightTrafficWheelGeometry(
  radius: number,
  width: number
): THREE.BufferGeometry {
  const tireColor = new THREE.Color(0x1b1f25);
  const rimColor = new THREE.Color(0xcbd3dc);
  const hubColor = new THREE.Color(0x3a414c);

  const parts: THREE.BufferGeometry[] = [];

  // 1. Rubber tire cylinder along X axis
  const tire = new THREE.CylinderGeometry(radius, radius, width, 14, 1, false);
  tire.rotateZ(Math.PI / 2);
  parts.push(normalizeForMerge(tire, tireColor));

  // 2. Alloy rim barrel slightly protruding past tire sidewalls
  const rimRadius = radius * 0.64;
  const rimBarrel = new THREE.CylinderGeometry(rimRadius, rimRadius, width + 0.014, 12, 1, false);
  rimBarrel.rotateZ(Math.PI / 2);
  parts.push(normalizeForMerge(rimBarrel, hubColor));

  // 3. Five crisp radial spokes across both outer faces so wheel rotation reads clearly in motion
  const spokeLen = rimRadius * 1.84;
  const spokeThick = radius * 0.14;
  for (let i = 0; i < 3; i++) {
    const spoke = new THREE.BoxGeometry(width + 0.022, spokeLen, spokeThick);
    spoke.rotateX((i * Math.PI) / 3);
    parts.push(normalizeForMerge(spoke, rimColor));
  }

  const merged = mergeGeometries(parts, false);
  for (const p of parts) p.dispose();
  if (!merged) {
    throw new Error('Failed to merge lightweight traffic wheel geometry.');
  }
  merged.computeBoundingSphere();
  return merged;
}

export interface TrafficVehicleOptions {
  readonly id: string;
  readonly poolIndex?: number;
  readonly vehicleClass: VehicleClassId;
  readonly graphIndex: TrafficGraphIndex;
  readonly collisionWorld: CollisionWorld;
  readonly physicsWorld: PhysicsWorld;
  readonly visualCache: TrafficVisualTemplateCache;
  readonly seed?: number;
  readonly onCrash?: TrafficCrashCallback;
}

const CRASH_IMPACT_THRESHOLD_MS = 4.6; // ~16.5 km/h relative hit switches KINEMATIC -> DYNAMIC
const CRASH_RECOVERY_MIN_SEC = 15.0;
const CRASH_RECOVERY_MAX_SEC = 21.0;

/**
 * Poolable City Traffic Vehicle (Step 21).
 *
 * - Visuals: lightweight shared-geometry chassis & 1-draw-call wheels from TrafficVisualTemplateCache
 *   with ZERO SpotLights and 1-mesh Shadow LOD.
 * - Hybrid cannon-es Physics:
 *   * 'CRUISING': single KINEMATIC box body with live position, quaternion, AND real linear velocity.
 *   * 'DYNAMIC_CRASHED': instantaneously promotes to a real DYNAMIC rigid body with velocity +
 *     impact impulse, hazard lights, sparks, and automatic cleanup back into the pool after 15–21s.
 * - Strictly ZERO heap allocations inside update(dt).
 */
export class TrafficVehicle {
  public readonly id: string;
  public readonly poolIndex: number;
  public readonly vehicleClass: VehicleClassId;
  public readonly hornPitchType: TrafficHornPitchType;
  public readonly manifest: VehicleManifestEntry;
  public readonly displayName: string;
  public readonly specs: VehicleSpecs;
  public readonly root = new THREE.Group();
  public readonly follower: TrafficPathFollower;
  public readonly ai: TrafficDriverAI;
  public readonly body: CANNON.Body;

  private readonly visualCache: TrafficVisualTemplateCache;
  private readonly physicsWorld: PhysicsWorld;
  private readonly onCrash?: TrafficCrashCallback;
  private readonly bodyPivot = new THREE.Group();
  private readonly paintMesh: THREE.Mesh;
  private readonly headlightsMesh: THREE.Mesh;
  private readonly taillightsMesh: THREE.Mesh;
  private readonly turnLeftMesh: THREE.Mesh;
  private readonly turnRightMesh: THREE.Mesh;
  private readonly frontSteerPivots: readonly [THREE.Group, THREE.Group];
  private readonly wheelSpinMeshes: readonly [THREE.Mesh, THREE.Mesh, THREE.Mesh, THREE.Mesh];

  private readonly visualOffsetY: number;
  private readonly bodyRestCenterY: number;

  private state: TrafficVehicleState = 'POOLED';
  private shadowEnabled = false;
  private currentPaintHex: number;
  private crashTimerSec = 0;
  private settledCrashSec = 0;
  private smoothedRoll = 0;
  private smoothedPitch = 0;
  private pitchVel = 0;
  private targetBrakePitch = 0;
  private turnSignal: TurnSignalMode = 'off';
  private turnBlinkClock = 0;
  private isBraking = false;
  private highBeamFlashActive = false;
  private aiAccumDt = 0;
  private panicSkidAccum = 0;
  private disposed = false;

  // Live pose / kinematics (zero GC)
  public readonly pose: TrafficFollowerPose = {
    x: 0,
    y: 0,
    z: 0,
    yaw: 0,
    vx: 0,
    vz: 0,
    speedMs: 0,
    yawRateRad: 0,
    steerRad: 0,
    turnSignal: 'off',
    isBraking: false,
    isInTurn: false,
    distanceToStopLine: Infinity,
    activeStraightEdgeIndex: -1,
    progressAlongEdge: 0,
    lateralOffset: 0,
    decelerationMs2: 0,
  };

  // Pre-allocated sensor query buffer (0 GC)
  public readonly sensorQuery: TrafficSensorQuery = {
    selfId: '',
    selfPriorityId: 0,
    x: 0,
    z: 0,
    yaw: 0,
    speedMs: 0,
    halfWidth: 0.95,
    halfLength: 2.25,
    activeEdgeIndex: -1,
    isInIntersection: false,
    distanceToStopLine: Infinity,
    hasCurveLookAhead: false,
    curveMidX: 0,
    curveMidZ: 0,
    curveDirX: 0,
    curveDirZ: 1,
    hasJunctionAhead: false,
    junctionCenterX: 0,
    junctionCenterZ: 0,
  };

  // Reusable OBB obstacle descriptor for PlayerController & VehicleInteraction
  public readonly obstacle: DynamicVehicleObstacle;

  // Scratch math objects (0 GC)
  private readonly quatScratch = new THREE.Quaternion();
  private readonly eulerScratch = new THREE.Euler(0, 0, 0, 'YXZ');
  private readonly offsetScratch = new THREE.Vector3();
  private readonly upScratch = new THREE.Vector3();
  private readonly cannonUpAxis = new CANNON.Vec3(0, 1, 0);
  private readonly impulseScratch = new CANNON.Vec3();
  private readonly torquePointScratch = new CANNON.Vec3();
  private readonly blinkScratch: TurnSignalBlinkState = { leftActive: false, rightActive: false };

  constructor(options: TrafficVehicleOptions) {
    this.id = options.id;
    this.poolIndex = options.poolIndex ?? 0;
    this.vehicleClass = options.vehicleClass;
    this.hornPitchType = getHornPitchTypeForClass(options.vehicleClass);
    this.manifest = getManifestForClass(options.vehicleClass);
    this.displayName = this.manifest.displayName;
    this.visualCache = options.visualCache;
    this.physicsWorld = options.physicsWorld;
    this.onCrash = options.onCrash;
    this.currentPaintHex = this.manifest.defaultPaintHex;
    this.ai = new TrafficDriverAI((options.seed ?? 202621) + 7919);

    // 1. Assemble lightweight shared-geometry visual rig (ZERO SpotLights, ZERO duplicated BufferGeometries!)
    const tpl = this.visualCache.getTemplate(options.vehicleClass);
    this.specs = tpl.specs;
    this.root.name = `Traffic_${options.id}`;
    this.root.visible = false;

    this.bodyPivot.name = 'TrafficBodyPivot';
    this.root.add(this.bodyPivot);

    this.paintMesh = new THREE.Mesh(
      tpl.paintGeo,
      this.visualCache.getPaintMaterial(this.currentPaintHex)
    );
    this.paintMesh.castShadow = false;
    this.paintMesh.receiveShadow = true;
    this.paintMesh.matrixAutoUpdate = false;
    this.paintMesh.updateMatrix();
    this.bodyPivot.add(this.paintMesh);

    const glassMesh = new THREE.Mesh(tpl.glassGeo, this.visualCache.glassMat);
    glassMesh.castShadow = false;
    glassMesh.receiveShadow = false;
    glassMesh.renderOrder = 2;
    glassMesh.matrixAutoUpdate = false;
    glassMesh.updateMatrix();
    this.bodyPivot.add(glassMesh);

    const trimMesh = new THREE.Mesh(tpl.trimGeo, this.visualCache.trimMat);
    trimMesh.castShadow = false;
    trimMesh.receiveShadow = true;
    trimMesh.matrixAutoUpdate = false;
    trimMesh.updateMatrix();
    this.bodyPivot.add(trimMesh);

    if (tpl.taxiSignGeo) {
      const taxiMesh = new THREE.Mesh(tpl.taxiSignGeo, this.visualCache.taxiSignMat);
      taxiMesh.castShadow = false;
      taxiMesh.receiveShadow = false;
      taxiMesh.matrixAutoUpdate = false;
      taxiMesh.updateMatrix();
      this.bodyPivot.add(taxiMesh);
    }

    this.headlightsMesh = new THREE.Mesh(tpl.headlightsGeo, this.visualCache.headlightMat);
    this.headlightsMesh.castShadow = false;
    this.headlightsMesh.receiveShadow = false;
    this.headlightsMesh.matrixAutoUpdate = false;
    this.headlightsMesh.updateMatrix();
    this.bodyPivot.add(this.headlightsMesh);

    this.taillightsMesh = new THREE.Mesh(tpl.taillightsGeo, this.visualCache.taillightIdleMat);
    this.taillightsMesh.castShadow = false;
    this.taillightsMesh.receiveShadow = false;
    this.taillightsMesh.matrixAutoUpdate = false;
    this.taillightsMesh.updateMatrix();
    this.bodyPivot.add(this.taillightsMesh);

    this.turnLeftMesh = new THREE.Mesh(tpl.turnLeftGeo, this.visualCache.turnSignalOnMat);
    this.turnLeftMesh.visible = false;
    this.turnLeftMesh.matrixAutoUpdate = false;
    this.turnLeftMesh.updateMatrix();
    this.bodyPivot.add(this.turnLeftMesh);

    this.turnRightMesh = new THREE.Mesh(tpl.turnRightGeo, this.visualCache.turnSignalOnMat);
    this.turnRightMesh.visible = false;
    this.turnRightMesh.matrixAutoUpdate = false;
    this.turnRightMesh.updateMatrix();
    this.bodyPivot.add(this.turnRightMesh);

    // 4 lightweight shared wheels (1 draw call each, front 2 inside Ackermann steer pivots)
    const wheelY = this.specs.wheelRadius;
    const frontTrackHalf = this.specs.frontTrackWidth * 0.5;
    const rearTrackHalf = this.specs.rearTrackWidth * 0.5;
    const flPivot = new THREE.Group();
    flPivot.position.set(frontTrackHalf, wheelY, this.specs.frontAxleZ);
    const flWheel = new THREE.Mesh(tpl.wheelGeo, this.visualCache.wheelMat);
    flPivot.add(flWheel);
    this.root.add(flPivot);

    const frPivot = new THREE.Group();
    frPivot.position.set(-frontTrackHalf, wheelY, this.specs.frontAxleZ);
    const frWheel = new THREE.Mesh(tpl.wheelGeo, this.visualCache.wheelMat);
    frPivot.add(frWheel);
    this.root.add(frPivot);

    const rlWheel = new THREE.Mesh(tpl.wheelGeo, this.visualCache.wheelMat);
    rlWheel.position.set(rearTrackHalf, wheelY, this.specs.rearAxleZ);
    this.root.add(rlWheel);

    const rrWheel = new THREE.Mesh(tpl.wheelGeo, this.visualCache.wheelMat);
    rrWheel.position.set(-rearTrackHalf, wheelY, this.specs.rearAxleZ);
    this.root.add(rrWheel);

    this.frontSteerPivots = [flPivot, frPivot];
    this.wheelSpinMeshes = [flWheel, frWheel, rlWheel, rrWheel];

    // 2. Pure navigation follower over NavigationGraph
    this.follower = new TrafficPathFollower(
      options.graphIndex,
      options.collisionWorld,
      options.seed ?? 202621
    );
    this.follower.configureVehicle(this.specs.wheelbase, this.specs.maxSteerRad);

    // 3. Single lightweight hybrid cannon-es box body
    const [hx, hy, hz] = this.manifest.chassisHalfExtents;
    this.visualOffsetY = this.manifest.visualOffsetY;
    this.bodyRestCenterY = -this.visualOffsetY;

    this.body = new CANNON.Body({
      mass: 0,
      type: CANNON.Body.KINEMATIC,
      material: this.physicsWorld.chassisMaterial,
      collisionFilterGroup: PHYSICS_GROUP_VEHICLE,
      collisionFilterMask: 0, // disabled while POOLED
      allowSleep: true,
      sleepSpeedLimit: 0.25,
      sleepTimeLimit: 0.9,
      linearDamping: 0.22,
      angularDamping: 0.32,
    });
    this.body.collisionResponse = false;
    this.body.addShape(
      new CANNON.Box(new CANNON.Vec3(hx, hy, hz)),
      new CANNON.Vec3(0, this.manifest.chassisComOffsetY, 0)
    );
    this.body.position.set(0, -140, 0);
    this.body.sleep();

    this.physicsWorld.addTrafficBody(this.body, this.handleImpact);

    this.obstacle = {
      x: 0,
      z: -140,
      yaw: 0,
      halfWidth: this.specs.halfWidth,
      halfLength: this.specs.halfLength,
      height: this.specs.height,
      groundY: 0,
      profile: VEHICLE_CATALOG[options.vehicleClass].heightProfile,
    };
  }

  public getState(): TrafficVehicleState {
    return this.state;
  }

  public isActive(): boolean {
    return this.state === 'CRUISING' || this.state === 'DYNAMIC_CRASHED';
  }

  public getPaintHex(): number {
    return this.currentPaintHex;
  }

  public getCrashElapsedSec(): number {
    return this.crashTimerSec;
  }

  public getSpeedKmh(): number {
    if (this.state === 'DYNAMIC_CRASHED') {
      return Math.hypot(this.body.velocity.x, this.body.velocity.z) * 3.6;
    }
    return this.pose.speedMs * 3.6;
  }

  public setShadowCast(enabled: boolean): void {
    if (this.shadowEnabled === enabled) return;
    this.shadowEnabled = enabled;
    // Only the single painted body shell casts shadow (1 draw call vs 22!)
    this.paintMesh.castShadow = enabled;
  }

  /**
   * Activates this pooled vehicle onto a directed NavigationGraph straight lane edge.
   */
  public spawnOnEdge(
    spawnEdgeIndex: number,
    fraction: number,
    paintHex: number,
    driverSpeedFactor?: number
  ): boolean {
    if (this.disposed) return false;

    // Roll fresh driver personality on each pool activation
    this.ai.reset();
    const personalitySpeedFactor =
      driverSpeedFactor !== undefined
        ? Math.max(0.88, Math.min(1.12, driverSpeedFactor * (0.5 + this.ai.profile.speedFactor * 0.5)))
        : this.ai.profile.speedFactor;

    if (!this.follower.resetOnSpawnEdge(spawnEdgeIndex, fraction, 0.88, personalitySpeedFactor)) {
      return false;
    }
    this.follower.setAccelerationLimits(this.ai.profile.accelRateMs2, 7.8);

    this.state = 'CRUISING';
    this.crashTimerSec = 0;
    this.settledCrashSec = 0;
    this.smoothedRoll = 0;
    this.smoothedPitch = 0;
    this.pitchVel = 0;
    this.targetBrakePitch = 0;
    this.turnBlinkClock = 0;
    this.aiAccumDt = 0;
    this.panicSkidAccum = 0;
    this.currentPaintHex = paintHex;

    this.paintMesh.material = this.visualCache.getPaintMaterial(paintHex);
    this.setBraking(false);
    this.setHighBeamFlash(false);
    this.setTurnSignal('off');
    this.frontSteerPivots[0].rotation.y = 0;
    this.frontSteerPivots[1].rotation.y = 0;
    this.bodyPivot.rotation.set(0, 0, 0);
    this.root.visible = true;

    // Configure lightweight KINEMATIC physics body
    this.body.type = CANNON.Body.KINEMATIC;
    this.body.mass = 0;
    this.body.updateMassProperties();
    this.body.collisionResponse = true;
    this.body.collisionFilterGroup = PHYSICS_GROUP_VEHICLE;
    this.body.collisionFilterMask = PHYSICS_GROUP_VEHICLE;
    this.body.wakeUp();

    // Sample initial pose immediately so visual + physics sync on frame 0
    this.follower.update(0, this.pose);
    this.syncCruisingVisualAndBody(0);
    return true;
  }

  /**
   * Returns vehicle cleanly to pool: hides mesh, disables physics body, resets timers (0 GC).
   */
  public recycleToPool(): void {
    if (this.disposed) return;
    this.state = 'POOLED';
    this.crashTimerSec = 0;
    this.settledCrashSec = 0;
    this.smoothedRoll = 0;
    this.smoothedPitch = 0;
    this.pitchVel = 0;
    this.targetBrakePitch = 0;
    this.aiAccumDt = 0;
    this.panicSkidAccum = 0;
    this.ai.reset();
    this.follower.clearExternalOverrides();

    this.root.visible = false;
    this.setShadowCast(false);
    this.setTurnSignal('off');
    this.setBraking(false);
    this.setHighBeamFlash(false);

    this.body.type = CANNON.Body.KINEMATIC;
    this.body.mass = 0;
    this.body.updateMassProperties();
    this.body.collisionResponse = false;
    this.body.collisionFilterMask = 0;
    this.body.velocity.set(0, 0, 0);
    this.body.angularVelocity.set(0, 0, 0);
    this.body.position.set(0, -140, 0);
    this.body.quaternion.set(0, 0, 0, 1);
    this.body.sleep();
  }

  /**
   * Transitions a cruising KINEMATIC traffic vehicle into a full 3D DYNAMIC physics body on impact.
   */
  public triggerDynamicCrash(event: VehicleImpactEvent): void {
    if (this.disposed || this.state !== 'CRUISING') return;

    this.state = 'DYNAMIC_CRASHED';
    this.crashTimerSec = 0;
    this.settledCrashSec = 0;

    this.body.type = CANNON.Body.DYNAMIC;
    this.body.mass = this.manifest.drivetrain.mass;
    this.body.linearDamping = 0.28;
    this.body.angularDamping = 0.36;
    this.body.collisionFilterGroup = PHYSICS_GROUP_VEHICLE;
    this.body.collisionFilterMask =
      PHYSICS_GROUP_GROUND | PHYSICS_GROUP_OBSTACLE | PHYSICS_GROUP_VEHICLE;
    this.body.collisionResponse = true;
    this.body.updateMassProperties();
    this.body.wakeUp();

    this.body.velocity.set(this.pose.vx * 0.85, 0.35, this.pose.vz * 0.85);
    const pushSpeed = Math.min(16.0, Math.max(3.5, event.impactVelocity * 0.72));
    const pushMag = pushSpeed * this.body.mass;
    this.impulseScratch.set(
      event.normalX * pushMag,
      Math.min(0.28, Math.max(0.05, Math.abs(event.normalY) + 0.08)) * pushMag * 0.25,
      event.normalZ * pushMag
    );
    this.torquePointScratch.set(
      (event.contactX - this.body.position.x) * 0.55,
      0.08,
      (event.contactZ - this.body.position.z) * 0.55
    );
    this.body.applyImpulse(this.impulseScratch, this.torquePointScratch);

    this.physicsWorld.markObstacleCellsDirty();

    // Activate hazard lights & brake lights immediately on crash
    this.setTurnSignal('hazard');
    this.setBraking(true);

    this.onCrash?.(this, event);
  }

  private readonly handleImpact = (event: VehicleImpactEvent): void => {
    if (this.disposed) return;
    if (this.state === 'CRUISING' && event.isVehicleHit) {
      if (event.impactVelocity >= CRASH_IMPACT_THRESHOLD_MS) {
        this.triggerDynamicCrash(event);
      } else if (event.impactVelocity >= 1.2) {
        this.ai.triggerMinorBumpReaction();
        this.applyAIDecision(this.ai.decision);
      }
    }
  };

  public setBraking(braking: boolean): void {
    if (this.isBraking === braking) return;
    this.isBraking = braking;
    this.taillightsMesh.material = braking
      ? this.visualCache.taillightBrakeMat
      : this.visualCache.taillightIdleMat;
  }

  public setHighBeamFlash(active: boolean): void {
    if (this.highBeamFlashActive === active) return;
    this.highBeamFlashActive = active;
    this.headlightsMesh.material = active
      ? this.visualCache.headlightHighBeamMat
      : this.visualCache.headlightMat;
  }

  public isHighBeamFlashing(): boolean {
    return this.highBeamFlashActive;
  }

  /**
   * Step 23 hook for live TrafficLightSystem controllers.
   */
  public setTrafficLightConstraint(
    stopDistance: number | null,
    mustStop: boolean,
    signalColor?: TrafficSignalColor,
    isBrokenAllPoles?: boolean
  ): void {
    this.ai.setTrafficLightConstraint(stopDistance, mustStop, signalColor, isBrokenAllPoles);
  }

  /**
   * Accumulates frame dt between staggered AI sensor ticks (0 GC).
   */
  public accumulateAiDt(dt: number): number {
    this.aiAccumDt += dt;
    return this.aiAccumDt;
  }

  public consumeAiDt(): number {
    const dt = this.aiAccumDt;
    this.aiAccumDt = 0;
    return dt;
  }

  public shouldEmitPanicSkid(dt: number): boolean {
    if (!this.ai.decision.panicSkidActive || this.state !== 'CRUISING') {
      this.panicSkidAccum = 0;
      return false;
    }
    this.panicSkidAccum += dt;
    if (this.panicSkidAccum >= 0.055) {
      this.panicSkidAccum = 0;
      return true;
    }
    return false;
  }

  /**
   * Populates the pre-allocated TrafficSensorQuery for this vehicle (0 GC).
   */
  public populateSensorQuery(): TrafficSensorQuery {
    const q = this.sensorQuery;
    q.selfId = this.id;
    q.selfPriorityId = this.poolIndex;
    q.x = this.pose.x;
    q.z = this.pose.z;
    q.yaw = this.pose.yaw;
    q.speedMs = this.pose.speedMs;
    q.halfWidth = this.specs.halfWidth;
    q.halfLength = this.specs.halfLength;
    q.activeEdgeIndex = this.pose.activeStraightEdgeIndex;
    q.isInIntersection = this.follower.isInIntersectionSpan();
    q.distanceToStopLine = this.pose.distanceToStopLine;
    this.follower.fillSensorLookAhead(q);
    return q;
  }

  /**
   * Applies the latest TrafficDriverAI decision smoothly onto the path follower & optics.
   */
  public applyAIDecision(decision: TrafficAIDecision): void {
    this.follower.externalSpeedLimit = decision.speedLimitMs;
    this.follower.stopAtDistance(decision.stopDistanceM);
    this.follower.setAccelerationLimits(decision.accelRateMs2, decision.brakeRateMs2);
    this.follower.setTargetLateralOffset(decision.targetLateralOffset);
    this.follower.turnSignalOverride = decision.turnSignalOverride;
    this.follower.brakeLightOverride = decision.brakeLightOn;
    this.targetBrakePitch = decision.targetBrakePitchRad;
    this.setHighBeamFlash(decision.highBeamFlash01 > 0.5);
  }

  private setTurnSignal(mode: TurnSignalMode): void {
    if (this.turnSignal === mode) return;
    this.turnSignal = mode;
    if (mode === 'off') {
      this.turnLeftMesh.visible = false;
      this.turnRightMesh.visible = false;
      this.turnBlinkClock = 0;
    }
  }

  private updateTurnBlink(dt: number): void {
    if (this.turnSignal === 'off') return;
    this.turnBlinkClock += dt;
    const blink = computeTurnSignalBlink(this.turnBlinkClock, this.turnSignal, this.blinkScratch);
    this.turnLeftMesh.visible = blink.leftActive;
    this.turnRightMesh.visible = blink.rightActive;
  }

  /**
   * Advances cruising navigation or syncs crashed dynamic rigid-body pose.
   * Strictly ZERO GC allocations.
   */
  public update(dt: number, playerX: number, playerZ: number): boolean {
    if (this.disposed || this.state === 'POOLED' || this.state === 'HIJACKED') {
      return false;
    }

    if (this.state === 'CRUISING') {
      const alive = this.follower.update(dt, this.pose);
      if (!alive) {
        return false;
      }
      this.syncCruisingVisualAndBody(dt);
      this.updateTurnBlink(dt);
      return true;
    }

    // DYNAMIC_CRASHED state: follow cannon-es rigid body with full 3D roll/pitch/spin
    this.crashTimerSec += dt;
    const bp = this.body.position;
    const bq = this.body.quaternion;

    this.quatScratch.set(bq.x, bq.y, bq.z, bq.w);
    this.offsetScratch.set(0, this.visualOffsetY, 0).applyQuaternion(this.quatScratch);
    this.root.position.set(
      bp.x + this.offsetScratch.x,
      bp.y + this.offsetScratch.y,
      bp.z + this.offsetScratch.z
    );
    this.root.quaternion.copy(this.quatScratch);
    this.bodyPivot.rotation.set(0, 0, 0);

    this.eulerScratch.setFromQuaternion(this.quatScratch, 'YXZ');
    this.pose.x = bp.x;
    this.pose.y = Math.max(0, bp.y + this.visualOffsetY);
    this.pose.z = bp.z;
    this.pose.yaw = this.eulerScratch.y;
    this.pose.vx = this.body.velocity.x;
    this.pose.vz = this.body.velocity.z;
    this.pose.speedMs = Math.hypot(this.body.velocity.x, this.body.velocity.z);
    this.pose.isBraking = true;

    if (this.pose.speedMs > 0.2) {
      const spin = (this.pose.speedMs * dt) / this.specs.wheelRadius;
      this.wheelSpinMeshes[0].rotation.x += spin;
      this.wheelSpinMeshes[1].rotation.x += spin;
      this.wheelSpinMeshes[2].rotation.x += spin;
      this.wheelSpinMeshes[3].rotation.x += spin;
    }

    this.syncObstacleFromPose();
    this.updateTurnBlink(dt);

    // Recover upright crashed vehicles back onto the nearest road lane after settling (~2.6s)
    // so traffic does not stay permanently paralyzed after minor fender-benders!
    this.upScratch.set(0, 1, 0).applyQuaternion(this.quatScratch);
    if (this.pose.speedMs < 0.9 && this.upScratch.y > 0.78) {
      this.settledCrashSec += dt;
    } else {
      this.settledCrashSec = 0;
    }

    if (this.settledCrashSec >= 2.2 && this.crashTimerSec >= 2.6) {
      if (this.follower.attachNearWorldPose(this.pose.x, this.pose.z, this.pose.yaw)) {
        this.state = 'CRUISING';
        this.crashTimerSec = 0;
        this.settledCrashSec = 0;
        this.smoothedRoll = 0;
        this.smoothedPitch = 0;
        this.pitchVel = 0;
        this.targetBrakePitch = 0;
        this.ai.reset();
        this.follower.setAccelerationLimits(this.ai.profile.accelRateMs2, 7.8);
        this.setTurnSignal('off');
        this.setBraking(false);
        this.setHighBeamFlash(false);

        this.body.type = CANNON.Body.KINEMATIC;
        this.body.mass = 0;
        this.body.updateMassProperties();
        this.body.collisionResponse = true;
        this.body.collisionFilterGroup = PHYSICS_GROUP_VEHICLE;
        this.body.collisionFilterMask = PHYSICS_GROUP_VEHICLE;
        this.body.velocity.set(0, 0, 0);
        this.body.angularVelocity.set(0, 0, 0);
        this.body.wakeUp();

        this.follower.update(0, this.pose);
        this.syncCruisingVisualAndBody(0);
        return true;
      }
      // Retry recovery slightly later if vehicle is currently far off-road
      this.settledCrashSec = 0.6;
    }

    const distSq = (bp.x - playerX) * (bp.x - playerX) + (bp.z - playerZ) * (bp.z - playerZ);
    if (
      this.crashTimerSec >= CRASH_RECOVERY_MAX_SEC ||
      (this.crashTimerSec >= CRASH_RECOVERY_MIN_SEC && this.pose.speedMs < 0.6 && distSq > 45 * 45)
    ) {
      return false;
    }
    return true;
  }

  private syncCruisingVisualAndBody(dt: number): void {
    const p = this.pose;

    // 1. Place Three.js root cleanly on road ground height
    this.root.position.set(p.x, p.y, p.z);
    this.root.rotation.set(0, p.yaw, 0);

    // 2. Spin wheels proportionally to real forward travel & apply Ackermann front steer
    if (dt > 0 && p.speedMs > 0.01) {
      const spinDelta = (p.speedMs * dt) / this.specs.wheelRadius;
      this.wheelSpinMeshes[0].rotation.x += spinDelta;
      this.wheelSpinMeshes[1].rotation.x += spinDelta;
      this.wheelSpinMeshes[2].rotation.x += spinDelta;
      this.wheelSpinMeshes[3].rotation.x += spinDelta;
    }
    this.frontSteerPivots[0].rotation.y = p.steerRad;
    this.frontSteerPivots[1].rotation.y = p.steerRad;

    // 3. Realistic cornering body roll + spring-damped brake nose-dive pitch
    const safeDt = Math.max(0.001, Math.min(0.05, dt));
    const rollBlend = dt > 0 ? 1 - Math.exp(-8 * safeDt) : 1;
    const targetRoll = THREE.MathUtils.clamp(p.steerRad * p.speedMs * 0.015, -0.072, 0.072);
    this.smoothedRoll += (targetRoll - this.smoothedRoll) * rollBlend;

    // Spring-damper nose-dive pitch: dives noticeably under hard/panic braking, springs back gently on stop!
    const decelPitch =
      p.decelerationMs2 > 1.5 && p.speedMs > 0.6
        ? Math.min(0.06, (p.decelerationMs2 - 1.2) * 0.0042)
        : 0;
    const desiredPitch = Math.max(decelPitch, p.speedMs > 0.6 ? this.targetBrakePitch : 0);
    if (dt > 0) {
      const springK = 54.0;
      const damperC = 11.2;
      const accel = (desiredPitch - this.smoothedPitch) * springK - this.pitchVel * damperC;
      this.pitchVel += accel * safeDt;
      this.smoothedPitch = THREE.MathUtils.clamp(
        this.smoothedPitch + this.pitchVel * safeDt,
        -0.025,
        0.068
      );
    } else {
      this.smoothedPitch = 0;
      this.pitchVel = 0;
    }
    this.bodyPivot.rotation.set(this.smoothedPitch, 0, this.smoothedRoll);

    // 4. Synchronize brake lights, high-beam flash, & automatic/detour/hazard turn signals
    this.setBraking(p.isBraking);
    this.setHighBeamFlash(this.ai.decision.highBeamFlash01 > 0.5);
    this.setTurnSignal(this.ai.decision.hazardOverride ? 'hazard' : p.turnSignal);

    // 5. Sync KINEMATIC cannon-es box body + real live velocity
    this.body.position.set(p.x, p.y + this.bodyRestCenterY, p.z);
    this.body.quaternion.setFromAxisAngle(this.cannonUpAxis, p.yaw);
    this.body.velocity.set(p.vx, 0, p.vz);
    this.body.angularVelocity.set(0, p.yawRateRad, 0);
    this.body.aabbNeedsUpdate = true;

    this.syncObstacleFromPose();
  }

  private syncObstacleFromPose(): void {
    this.obstacle.x = this.pose.x;
    this.obstacle.z = this.pose.z;
    this.obstacle.yaw = this.pose.yaw;
    this.obstacle.groundY = this.pose.y;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.state = 'POOLED';
    this.physicsWorld.removeVehicleBody(this.body);
  }
}
