import * as CANNON from 'cannon-es';
import * as THREE from 'three';
import type { CollisionWorld, GroundHeightResult, GroundSurfaceType } from '../physics/CollisionWorld';
import type { PhysicsWorld, VehicleImpactEvent } from '../physics/PhysicsWorld';
import type { LoadedVehicleAsset } from './VehicleAssetLoader';
import { CarRig, type DriverSeatPose } from './SportsCarBuilder';
import { buildVehicleAssemblySpec } from './VehicleBuilders';
import { VEHICLE_CATALOG, type VehicleClassId } from './VehicleCatalog';
import {
  cloneVehicleConfig,
  type VehiclePhysicsConfig,
} from './VehicleConfig';
import type { VehicleManifestEntry } from './VehicleManifest';
import type { VehicleMaterials, CarOpticsMaterials } from './VehicleMaterials';
import type {
  VehicleControlInput,
  VehicleTelemetry,
  VehicleTelemetrySnapshot,
  WheelTelemetry,
} from './VehiclePhysics';
import {
  type CarPaintPreset,
  type TurnSignalMode,
  type VehicleSpecs,
  computeTurnSignalBlink,
} from './vehicleMath';
import {
  getRimMaterialForStyle,
  type WheelGeometryCache,
} from './WheelBuilder';
import {
  type AckermannOutput,
  type AeroForcesOutput,
  type BrakeDistributionOutput,
  type GearboxState,
  type GearboxStepResult,
  type SurfaceHandlingModifiers,
  computeAckermannAngles,
  computeAeroForces,
  computeAntiRollBarForce,
  computeBrakeDistribution,
  computeDriftAntiSpinCorrection,
  computeDriftRearGripTarget,
  computeHighSpeedYawDamping,
  computeSpeedSensitiveTargetSteer,
  getSurfaceHandlingModifiers,
  stepRearFrictionSlip,
  stepTransmissionAndTorque,
} from './realisticHandlingMath';

export interface RaycastCarOptions {
  readonly id: string;
  readonly manifest: VehicleManifestEntry;
  readonly physicsWorld: PhysicsWorld;
  readonly collisionWorld?: CollisionWorld;
  readonly materials?: VehicleMaterials;
  readonly wheelGeometryCache?: WheelGeometryCache;
  readonly paintHex?: number;
  readonly isMobile?: boolean;
  readonly isSoftwareGl?: boolean;
  readonly enableSpotLights?: boolean;
  readonly startSleeping?: boolean;
  readonly headless?: boolean;
  readonly onImpact?: (event: VehicleImpactEvent, car: RaycastCar) => void;
}

const GEAR_LABELS = ['R', 'N', 'D1', 'D2', 'D3', 'D4', 'D5', 'D6'] as const;
const WHEEL_IDS = ['FL', 'FR', 'RL', 'RR'] as const;
const CANNON_UP = new CANNON.Vec3(0, 1, 0);

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function createHeadlightBeamGeometry(): THREE.PlaneGeometry {
  const geo = new THREE.PlaneGeometry(7.8, 24.0);
  geo.rotateX(-Math.PI / 2);
  geo.translate(0, 0.042, 11.8);
  return geo;
}

/**
 * Full 3D cannon-es RaycastVehicle + real .glb (with instant procedural fallback) vehicle entity.
 * Exposes compatible `rig` and `physics` adapters so VehicleCamera, VehicleInteraction,
 * SkidmarkSystem, TireSmokeSystem, VehicleTuningPanel, DayNightCycle, and TouchControls
 * operate seamlessly with real 3D rigid-body suspension physics and zero GC per frame.
 */
export class RaycastCar {
  public readonly id: string;
  public readonly type: VehicleClassId;
  public readonly displayName: string;
  public readonly manifest: VehicleManifestEntry;
  public readonly specs: VehicleSpecs;
  public readonly baseConfig: VehiclePhysicsConfig;
  public readonly config: VehiclePhysicsConfig;

  public readonly chassisBody: CANNON.Body;
  public readonly vehicle: CANNON.RaycastVehicle;

  /** Scene graph root: root.position tracks live world car center; contains chassisGroup & wheelVisuals. */
  public readonly root = new THREE.Group();
  /** Ground-aligned chassis frame (local y = 0 at tire bottom at rest, matches CarRig.chassisGroup). */
  public readonly chassisGroup = new THREE.Group();
  /** 4 hub-centered wheel visual containers [FL, FR, RL, RR] synced directly to RaycastVehicle. */
  public readonly wheelVisuals: [THREE.Group, THREE.Group, THREE.Group, THREE.Group] = [
    new THREE.Group(),
    new THREE.Group(),
    new THREE.Group(),
    new THREE.Group(),
  ];

  public readonly driverSeatPose: DriverSeatPose;

  private readonly physicsWorld: PhysicsWorld;
  private readonly collisionWorld: CollisionWorld | null;
  private readonly materials: VehicleMaterials | null;
  private readonly isMobile: boolean;
  private readonly isSoftwareGl: boolean;
  private readonly headless: boolean;
  private readonly onImpactCallback?: (event: VehicleImpactEvent, car: RaycastCar) => void;

  // Visuals & Optics
  private glbAsset: LoadedVehicleAsset | null = null;
  private fallbackRig: CarRig | null = null;
  private fallbackWheelRoots: THREE.Object3D[] = [];
  private wheelTireInstanced: THREE.InstancedMesh | null = null;
  private wheelRimInstanced: THREE.InstancedMesh | null = null;
  private wheelBrakeInstanced: THREE.InstancedMesh | null = null;
  private rearWheelWidthScale = 1.0;
  private optics: CarOpticsMaterials | null = null;
  private opticsGroup: THREE.Group | null = null;
  private headlightBeamMesh: THREE.Mesh | null = null;
  private headlightConeGroup: THREE.Group | null = null;
  private headlightFlareGroup: THREE.Group | null = null;
  private reverseMesh: THREE.Mesh | null = null;
  private spotLights: THREE.SpotLight[] = [];
  private ownedGeometries: THREE.BufferGeometry[] = [];
  private readonly paintPalette: readonly CarPaintPreset[];
  private paintIndex = 0;

  // Optics & state flags
  private engineRunning = false;
  private isFlooded = false;
  private floodFlickerTimer = 0;
  private driverPresent = false;
  private activePlayerVehicle = false;
  private spotLightsEnabled = false;
  private manualHeadlightsOn = false;
  private autoHeadlightIntensity = 0;
  private turnSignalMode: TurnSignalMode = 'off';
  private welcomeBlinkTimer = 0;
  private elapsedSec = 0;
  private visualsSyncedWhileSleeping = false;
  private disposed = false;

  // Live physics tuning parameters (updated dynamically via applyConfig)
  private baseMass: number;
  private baseEngineForce: number;
  private baseBrakeForce: number;
  private baseReverseForce: number;
  private baseMaxSpeedKmh: number;
  private baseSuspensionStiffness: number;
  private baseRestLength: number;
  private baseDampingCompression: number;
  private baseDampingRelaxation: number;
  private baseRollInfluence: number;
  private baseAntiRollStiffness: number;
  private baseFrontFrictionSlip: number;
  private baseRearFrictionSlip: number;
  private baseDriftRearFrictionSlip: number;

  private liveEngineForce: number;
  private liveBrakeForce: number;
  private liveReverseForce: number;
  private liveMaxSpeedKmh: number;
  private liveMaxReverseSpeedKmh: number;
  private liveFrontFrictionSlip: number;
  private liveRearFrictionSlip: number;
  private liveDriftRearFrictionSlip: number;
  private liveMaintainRearFrictionSlip: number;
  private liveGripDropRate: number;
  private liveGripRecoveryRate: number;
  private liveDriftYawBoost: number;
  private liveMaxDriftYawRate: number;
  private liveMaxSlipAngleRad: number;
  private liveMaxSteerLowRad: number;
  private liveMaxSteerHighRad: number;
  private liveSteerTurnRate: number;
  private liveSteerReturnRate: number;
  private liveAeroDragCoeff: number;
  private liveDownforceCoeff: number;
  private liveAntiRollStiffness: number;
  private liveCountersteerAssist: number; // normalized 0..1
  private currentRearFrictionSlip: number;
  private visualOffsetY: number;
  private restBodyCenterY: number;

  // Driving state
  private steerAngleRad = 0;
  private steerLeftRad = 0;
  private steerRightRad = 0;
  private forwardSpeedMs = 0;
  private lateralSpeedMs = 0;
  private prevForwardSpeedMs = 0;
  private prevLateralSpeedMs = 0;
  private smoothedLongAccel = 0;
  private smoothedLatAccel = 0;
  private yawRad = 0;
  private yawRateRad = 0;
  private gear = 0;
  private rpm = 0.14;
  private reverseHoldTimer = 0;
  private isBraking = false;
  private isReversing = false;
  private isDrifting = false;
  private isBurnout = false;
  private isHandbrake = false;
  private slipAngle = 0;
  private slipIntensity = 0;
  private burnoutSpinRad = 0;
  private launchSlip = 0;
  private parkedMode = false;
  private parkedSettleTimer = 0;
  private parkedImpactCoastTimer = 0;
  private lastImpactSpeed = 0;
  private impactDecayTimer = 0;
  private currentSurface: GroundSurfaceType = 'road';
  private currentGroundHeight = 0;
  private customPaintPreset: CarPaintPreset | null = null;
  private contactShadowObj: THREE.Object3D | null = null;
  private roadBeamObj: THREE.Object3D | null = null;

  // Pre-allocated scratch buffers (strictly 0 GC in hot loop)
  private readonly fwdWorldScratch = new CANNON.Vec3();
  private readonly leftWorldScratch = new CANNON.Vec3();
  private readonly worldUpScratch = new CANNON.Vec3();
  private readonly dragForceScratch = new CANNON.Vec3();
  private readonly arbForceScratch = new CANNON.Vec3();
  private readonly arbPointScratch = new CANNON.Vec3();
  private readonly impulseScratch = new CANNON.Vec3();
  private readonly relPosScratch = new CANNON.Vec3();
  private readonly ackermannScratch: AckermannOutput = { leftRad: 0, rightRad: 0 };
  private readonly gearboxState: GearboxState = {
    gear: 0,
    rpm: 0.14,
    shiftCutTimer: 0,
    shiftCooldown: 0,
  };
  private readonly gearboxOutScratch: GearboxStepResult = {
    engineForceMagnitude: 0,
    engineBrakingForce: 0,
    rpm: 0.14,
    gear: 0,
    isShifting: false,
  };
  private readonly brakeOutScratch: BrakeDistributionOutput = {
    frontBrake: 0,
    rearBrake: 0,
    absActive: false,
  };
  private readonly aeroOutScratch: AeroForcesOutput = {
    dragForceN: 0,
    downforceN: 0,
  };
  private readonly surfaceModScratch: SurfaceHandlingModifiers = {
    gripMultiplier: 1.0,
    rollingDragMultiplier: 1.0,
  };
  private readonly quatScratch = new THREE.Quaternion();
  private readonly quatWheelScratch = new THREE.Quaternion();
  private readonly quatSteerScratch = new THREE.Quaternion();
  private readonly quatSpinScratch = new THREE.Quaternion();
  private readonly vecScratch = new THREE.Vector3();
  private readonly posWheelScratch = new THREE.Vector3();
  private readonly scaleWheelScratch = new THREE.Vector3(1, 1, 1);
  private readonly matWheelScratch = new THREE.Matrix4();
  private readonly matFlipY = new THREE.Matrix4().makeRotationY(Math.PI);
  private readonly threeUpAxis = new THREE.Vector3(0, 1, 0);
  private readonly threeRightAxis = new THREE.Vector3(1, 0, 0);
  private readonly groundScratch: GroundHeightResult = { height: 0, surface: 'road' };
  private readonly blinkScratch = { leftActive: false, rightActive: false };

  private readonly wheelTelemetry: [
    WheelTelemetry,
    WheelTelemetry,
    WheelTelemetry,
    WheelTelemetry,
  ];

  // Compatible adapters for existing VehicleCamera / VehicleInteraction / GameEngine
  public readonly rig: RaycastCarRigAdapter;
  public readonly physics: RaycastCarPhysicsAdapter;

  constructor(options: RaycastCarOptions) {
    this.id = options.id;
    this.manifest = options.manifest;
    this.type = options.manifest.vehicleClass;
    this.displayName = options.manifest.displayName;
    this.physicsWorld = options.physicsWorld;
    this.collisionWorld = options.collisionWorld ?? null;
    this.materials = options.materials ?? null;
    this.isMobile = options.isMobile ?? false;
    this.isSoftwareGl = options.isSoftwareGl ?? false;
    this.headless = options.headless ?? !options.materials;
    this.onImpactCallback = options.onImpact;

    const catalogDef = VEHICLE_CATALOG[this.type];
    this.specs = {
      ...catalogDef.specs,
      length: options.manifest.targetLength,
      width: options.manifest.targetWidth,
      height: options.manifest.targetHeight,
      halfLength: options.manifest.targetLength * 0.5,
      halfWidth: options.manifest.targetWidth * 0.5,
      wheelRadius: options.manifest.wheelRadius,
      frontAxleZ: options.manifest.frontAxleZ,
      rearAxleZ: options.manifest.rearAxleZ,
      frontTrackWidth: options.manifest.frontHalfTrack * 2,
      rearTrackWidth: options.manifest.rearHalfTrack * 2,
      trackWidth: options.manifest.frontHalfTrack * 2,
    };

    this.baseConfig = cloneVehicleConfig(catalogDef.physicsConfig);
    this.baseConfig.mass = options.manifest.drivetrain.mass;
    this.baseConfig.maxSpeedKmh = options.manifest.drivetrain.maxSpeedKmh;
    this.baseConfig.maxReverseSpeedKmh = options.manifest.drivetrain.maxReverseSpeedKmh;
    this.baseConfig.antiRollStiffness = options.manifest.suspension.antiRollStiffness;
    this.baseConfig.rearGripBalance = clamp(
      options.manifest.suspension.rearFrictionSlip /
        Math.max(0.5, options.manifest.suspension.frictionSlip),
      0.72,
      1.08
    );
    this.config = cloneVehicleConfig(this.baseConfig);

    // Baseline cannon-es parameters
    this.baseMass = options.manifest.drivetrain.mass;
    this.baseEngineForce = options.manifest.drivetrain.maxEngineForce;
    this.baseBrakeForce = options.manifest.drivetrain.maxBrakeForce;
    this.baseReverseForce = options.manifest.drivetrain.reverseEngineForce;
    this.baseMaxSpeedKmh = options.manifest.drivetrain.maxSpeedKmh;
    this.baseSuspensionStiffness = options.manifest.suspension.suspensionStiffness;
    this.baseRestLength = options.manifest.suspension.suspensionRestLength;
    this.baseDampingCompression = options.manifest.suspension.dampingCompression;
    this.baseDampingRelaxation = options.manifest.suspension.dampingRelaxation;
    this.baseRollInfluence = options.manifest.suspension.rollInfluence;
    this.baseAntiRollStiffness = options.manifest.suspension.antiRollStiffness;
    this.baseFrontFrictionSlip = options.manifest.suspension.frictionSlip;
    this.baseRearFrictionSlip = options.manifest.suspension.rearFrictionSlip;
    this.baseDriftRearFrictionSlip = options.manifest.suspension.driftRearFrictionSlip;

    this.liveEngineForce = this.baseEngineForce;
    this.liveBrakeForce = this.baseBrakeForce;
    this.liveReverseForce = this.baseReverseForce;
    this.liveMaxSpeedKmh = this.baseMaxSpeedKmh;
    this.liveMaxReverseSpeedKmh = options.manifest.drivetrain.maxReverseSpeedKmh;
    this.liveFrontFrictionSlip = this.baseFrontFrictionSlip;
    this.liveRearFrictionSlip = this.baseRearFrictionSlip;
    this.liveDriftRearFrictionSlip = this.baseDriftRearFrictionSlip;
    this.liveMaintainRearFrictionSlip = clamp(this.baseDriftRearFrictionSlip * 1.32, 1.1, 1.5);
    this.liveGripDropRate = this.baseConfig.drift.gripDropRate;
    this.liveGripRecoveryRate = this.baseConfig.drift.gripRecoveryRate;
    this.liveDriftYawBoost = this.baseConfig.drift.yawBoost;
    this.liveMaxDriftYawRate = this.baseConfig.drift.maxDriftYawRate;
    this.liveMaxSlipAngleRad = this.baseConfig.drift.maxSlipAngleRad;
    this.liveMaxSteerLowRad = options.manifest.drivetrain.maxSteerLowSpeedRad;
    this.liveMaxSteerHighRad = options.manifest.drivetrain.maxSteerHighSpeedRad;
    this.liveSteerTurnRate = options.manifest.drivetrain.steerResponseRate;
    this.liveSteerReturnRate = options.manifest.drivetrain.steerResponseRate * 1.65;
    this.liveAeroDragCoeff = options.manifest.drivetrain.aeroDragCoeff;
    this.liveDownforceCoeff =
      this.type === 'supercar'
        ? 1.65
        : this.type === 'sports'
          ? 1.35
          : this.type === 'sedan' || this.type === 'taxi'
            ? 0.55
            : this.type === 'suv'
              ? 0.35
              : 0.25;
    this.liveAntiRollStiffness = this.baseAntiRollStiffness;
    this.liveCountersteerAssist = clamp(
      (this.baseConfig.drift.countersteerAssist - 1.0) / 6.5,
      0.15,
      1.0
    );
    this.currentRearFrictionSlip = this.liveRearFrictionSlip;

    this.paintPalette = options.manifest.paintPalette;
    const initHex = options.paintHex ?? options.manifest.defaultPaintHex;
    const foundIdx = this.paintPalette.findIndex((p) => p.hex === initHex);
    this.paintIndex = foundIdx >= 0 ? foundIdx : 0;

    this.rearWheelWidthScale =
      catalogDef.specs.rearTireWidth / Math.max(0.1, catalogDef.specs.frontTireWidth);

    this.driverSeatPose = {
      x: this.type === 'supercar' || this.type === 'sports' ? 0.34 : 0.36,
      hipY:
        this.type === 'van'
          ? 0.88
          : this.type === 'suv'
            ? 0.82
            : this.type === 'supercar'
              ? 0.45
              : this.type === 'sports'
                ? 0.48
                : 0.6,
      z:
        this.type === 'van'
          ? 1.12
          : this.type === 'suv'
            ? 0.16
            : this.type === 'supercar'
              ? -0.06
              : this.type === 'sports'
                ? -0.1
                : 0.06,
      reclineRad:
        this.type === 'supercar'
          ? 0.28
          : this.type === 'sports'
            ? 0.26
            : this.type === 'van'
              ? 0.12
              : 0.16,
      headroomY: this.specs.height - 0.12,
    };

    // Compute exact resting equilibrium height of CANNON.Body so tires touch y = 0 flush
    const restCompression = 3.0 / Math.max(10, this.baseSuspensionStiffness);
    const restSuspLen = Math.max(0.08, this.baseRestLength - restCompression);
    this.restBodyCenterY =
      this.manifest.wheelRadius + restSuspLen - this.manifest.wheelConnectionY;
    this.visualOffsetY = -this.restBodyCenterY;

    // 1. Build cannon-es Chassis Body with upward shape offset (lowers effective CoM!)
    const [hx, hy, hz] = this.manifest.chassisHalfExtents;
    this.chassisBody = new CANNON.Body({
      mass: this.baseMass,
      material: this.physicsWorld.chassisMaterial,
      linearDamping: this.manifest.drivetrain.linearDamping,
      angularDamping: this.manifest.drivetrain.angularDamping,
      allowSleep: true,
      sleepSpeedLimit: 0.22,
      sleepTimeLimit: 1.0,
    });
    // Main lower chassis hull shifted upward so CoM stays low for anti-flip stability
    this.chassisBody.addShape(
      new CANNON.Box(new CANNON.Vec3(hx, hy, hz)),
      new CANNON.Vec3(0, this.manifest.chassisComOffsetY, 0)
    );
    // Upper greenhouse/cabin box for realistic roof & car-vs-car impacts
    const cabinH = Math.max(0.18, (this.manifest.targetHeight - hy * 2 - 0.32) * 0.5);
    this.chassisBody.addShape(
      new CANNON.Box(new CANNON.Vec3(hx * 0.82, cabinH, hz * 0.44)),
      new CANNON.Vec3(0, this.manifest.chassisComOffsetY + hy + cabinH * 0.9, -hz * 0.08)
    );
    this.chassisBody.position.set(0, this.restBodyCenterY, 0);

    // 2. Build cannon-es RaycastVehicle with +Z forward, +Y up, +X right-axis
    this.vehicle = new CANNON.RaycastVehicle({
      chassisBody: this.chassisBody,
      indexRightAxis: 0,
      indexUpAxis: 1,
      indexForwardAxis: 2,
    });

    // Zero-GC ground-only wheel raycast override: wheel suspension rays ONLY intersect
    // PHYSICS_GROUP_GROUND (roads, sidewalks, piers, ramps) instead of scanning all obstacles.
    const rayVecScratch = new CANNON.Vec3();
    const rayTargetScratch = new CANNON.Vec3();
    const velAtContactScratch = new CANNON.Vec3();
    const pwRef = this.physicsWorld;
    this.vehicle.castRay = (wheel: CANNON.WheelInfo): number => {
      this.vehicle.updateWheelTransformWorld(wheel);
      const chassisBody = this.vehicle.chassisBody;
      let depth = -1;
      const raylen = wheel.suspensionRestLength + wheel.radius;
      wheel.directionWorld.scale(raylen, rayVecScratch);
      const source = wheel.chassisConnectionPointWorld;
      source.vadd(rayVecScratch, rayTargetScratch);
      const raycastResult = wheel.raycastResult;
      raycastResult.reset();

      pwRef.castGroundRay(source, rayTargetScratch, raycastResult);
      const object = raycastResult.body;
      raycastResult.groundObject = 0;

      if (object) {
        depth = raycastResult.distance;
        wheel.isInContact = true;
        wheel.suspensionLength = depth - wheel.radius;
        const minSuspLen = wheel.suspensionRestLength - wheel.maxSuspensionTravel;
        const maxSuspLen = wheel.suspensionRestLength + wheel.maxSuspensionTravel;
        if (wheel.suspensionLength < minSuspLen) {
          wheel.suspensionLength = minSuspLen;
        }
        if (wheel.suspensionLength > maxSuspLen) {
          wheel.suspensionLength = maxSuspLen;
          wheel.isInContact = false;
          raycastResult.reset();
        }
        const denominator = raycastResult.hitNormalWorld.dot(wheel.directionWorld);
        chassisBody.getVelocityAtWorldPoint(raycastResult.hitPointWorld, velAtContactScratch);
        const projVel = raycastResult.hitNormalWorld.dot(velAtContactScratch);
        if (denominator >= -0.1) {
          wheel.suspensionRelativeVelocity = 0;
          wheel.clippedInvContactDotSuspension = 1 / 0.1;
        } else {
          const inv = -1 / denominator;
          wheel.suspensionRelativeVelocity = projVel * inv;
          wheel.clippedInvContactDotSuspension = inv;
        }
      } else {
        wheel.suspensionLength = wheel.suspensionRestLength;
        wheel.suspensionRelativeVelocity = 0.0;
        wheel.directionWorld.scale(-1, raycastResult.hitNormalWorld);
        wheel.clippedInvContactDotSuspension = 1.0;
      }
      return depth;
    };

    const susp = this.manifest.suspension;
    const baseWheelOptions: CANNON.WheelInfoOptions = {
      radius: this.manifest.wheelRadius,
      directionLocal: new CANNON.Vec3(0, -1, 0),
      suspensionStiffness: susp.suspensionStiffness,
      suspensionRestLength: susp.suspensionRestLength,
      frictionSlip: susp.frictionSlip,
      dampingRelaxation: susp.dampingRelaxation,
      dampingCompression: susp.dampingCompression,
      maxSuspensionForce: susp.maxSuspensionForce,
      rollInfluence: susp.rollInfluence,
      axleLocal: new CANNON.Vec3(-1, 0, 0), // Exact axis matching cannon-es deltaRotation sign so wheels spin forward!
      chassisConnectionPointLocal: new CANNON.Vec3(0, 0, 0),
      maxSuspensionTravel: susp.maxSuspensionTravel,
      customSlidingRotationalSpeed: susp.customSlidingRotationalSpeed,
      useCustomSlidingRotationalSpeed: true,
    };

    const connY = this.manifest.wheelConnectionY;
    const wheelCoords: Array<[number, number, number]> = [
      [this.manifest.frontHalfTrack, connY, this.manifest.frontAxleZ], // 0: FL (+X, +Z)
      [-this.manifest.frontHalfTrack, connY, this.manifest.frontAxleZ], // 1: FR (-X, +Z)
      [this.manifest.rearHalfTrack, connY, this.manifest.rearAxleZ], // 2: RL (+X, -Z)
      [-this.manifest.rearHalfTrack, connY, this.manifest.rearAxleZ], // 3: RR (-X, -Z)
    ];

    const initRestCompression = 3.0 / Math.max(10, susp.suspensionStiffness);
    const initRestSuspLen = Math.max(0.08, susp.suspensionRestLength - initRestCompression);
    for (let i = 0; i < 4; i++) {
      const [wx, wy, wz] = wheelCoords[i];
      this.vehicle.addWheel({
        ...baseWheelOptions,
        frictionSlip: i < 2 ? this.liveFrontFrictionSlip : this.liveRearFrictionSlip,
        chassisConnectionPointLocal: new CANNON.Vec3(wx, wy, wz),
      });
      this.vehicle.wheelInfos[i].suspensionLength = initRestSuspLen;
    }

    this.physicsWorld.addRaycastVehicle(this.vehicle);
    this.physicsWorld.addVehicleBody(this.chassisBody, this.handleBodyImpact);

    // Pre-allocate 4-wheel telemetry structs
    this.wheelTelemetry = [
      { id: WHEEL_IDS[0], contactX: 0, contactY: 0, contactZ: 0, width: this.specs.frontTireWidth, slip: 0, locked: false, surface: 'road' },
      { id: WHEEL_IDS[1], contactX: 0, contactY: 0, contactZ: 0, width: this.specs.frontTireWidth, slip: 0, locked: false, surface: 'road' },
      { id: WHEEL_IDS[2], contactX: 0, contactY: 0, contactZ: 0, width: this.specs.rearTireWidth, slip: 0, locked: false, surface: 'road' },
      { id: WHEEL_IDS[3], contactX: 0, contactY: 0, contactZ: 0, width: this.specs.rearTireWidth, slip: 0, locked: false, surface: 'road' },
    ];

    // 3. Setup Three.js hierarchy & instant fallback visuals (unless headless)
    this.root.name = `RaycastCar_${this.id}`;
    this.chassisGroup.name = `${this.id}_chassisGroup`;
    this.root.add(this.chassisGroup);
    for (let i = 0; i < 4; i++) {
      this.wheelVisuals[i].name = `${this.id}_wheel_${WHEEL_IDS[i]}`;
      this.root.add(this.wheelVisuals[i]);
    }

    if (!this.headless && this.materials) {
      this.spotLightsEnabled = options.enableSpotLights ?? false;
      this.buildProceduralFallbackVisual(options.wheelGeometryCache);
    }

    // 4. Create compatible rig & physics adapters
    this.rig = new RaycastCarRigAdapter(this);
    this.physics = new RaycastCarPhysicsAdapter(this);

    if (options.startSleeping) {
      this.chassisBody.sleep();
    }

    this.syncVisuals();
  }

  private readonly handleBodyImpact = (event: VehicleImpactEvent): void => {
    this.visualsSyncedWhileSleeping = false;
    if (!this.driverPresent && event.impactVelocity >= 1.6) {
      // Release parked holding brake briefly so struck parked cars spin & slide realistically!
      this.parkedImpactCoastTimer = 2.6;
      this.parkedSettleTimer = 0;
      this.chassisBody.wakeUp();
    }
    if (event.impactVelocity > this.lastImpactSpeed) {
      this.lastImpactSpeed = event.impactVelocity;
      this.impactDecayTimer = 0.2;
    }
    this.onImpactCallback?.(event, this);
  };

  /**
   * Builds the custom procedural CarRig immediately on frame 1 using GPU-instanced wheels
   * (3 Draw Calls total for all 4 wheels: tire + rim + stationary caliper) and mounts
   * grounded contact shadow & headlight road projection directly onto the chassis.
   */
  private buildProceduralFallbackVisual(wheelGeometryCache?: WheelGeometryCache): void {
    if (!this.materials) return;

    const assembly = buildVehicleAssemblySpec(this.type, this.materials);
    const rig = new CarRig(this.materials, {
      assembly,
      paintHex: this.paintPalette[this.paintIndex].hex,
      plateText: VEHICLE_CATALOG[this.type].defaultPlate,
      isMobile: this.isMobile,
      isSoftwareGl: this.isSoftwareGl,
      wheelGeometryCache,
      enableSpotLights: this.spotLightsEnabled,
      skipWheels: true, // RaycastCar drives its own 3 GPU-instanced wheel meshes directly!
    });
    rig.setEngineRunning(this.engineRunning);
    rig.setHeadlights(this.autoHeadlightIntensity);

    // Mount CarRig's chassisGroup inside our ground-aligned chassisGroup
    rig.root.remove(rig.chassisGroup);
    this.chassisGroup.add(rig.chassisGroup);

    // Keep contact shadow & headlight road beam flat on the ground plane under this.root
    // so chassis pitch/roll/jumps never clip the shadow into the road!
    const contactShadow = rig.root.getObjectByName('CarContactShadow');
    if (contactShadow) {
      rig.root.remove(contactShadow);
      contactShadow.matrixAutoUpdate = true;
      this.root.add(contactShadow);
      this.contactShadowObj = contactShadow;
    }
    const roadBeam = rig.root.getObjectByName('CarHeadlightRoadBeam');
    if (roadBeam) {
      rig.root.remove(roadBeam);
      roadBeam.matrixAutoUpdate = true;
      this.root.add(roadBeam);
      this.roadBeamObj = roadBeam;
    }

    // Build 3 GPU-instanced wheel meshes (cuts wheel draw calls by 4x: 3 instead of 12 per car!)
    if (wheelGeometryCache) {
      const catalogDef = VEHICLE_CATALOG[this.type];
      const radius = this.manifest.wheelRadius;
      const width = iWidthForClass(this.type);
      const wheelParts = wheelGeometryCache.acquire(catalogDef.wheelStyle, radius, width);
      const rimMat = getRimMaterialForStyle(this.materials, catalogDef.wheelStyle);

      const tireInst = new THREE.InstancedMesh(wheelParts.tire, this.materials.tireRubber, 4);
      tireInst.name = `${this.id}_WheelsTiresInstanced`;
      tireInst.castShadow = !this.isSoftwareGl;
      tireInst.receiveShadow = !this.isSoftwareGl;
      tireInst.frustumCulled = false;

      const rimInst = new THREE.InstancedMesh(wheelParts.rim, rimMat, 4);
      rimInst.name = `${this.id}_WheelsRimsInstanced`;
      rimInst.castShadow = false;
      rimInst.receiveShadow = !this.isSoftwareGl;
      rimInst.frustumCulled = false;

      const brakeInst = new THREE.InstancedMesh(wheelParts.brake, this.materials.brakeHardware, 4);
      brakeInst.name = `${this.id}_WheelsBrakesInstanced`;
      brakeInst.castShadow = false;
      brakeInst.receiveShadow = false;
      brakeInst.frustumCulled = false;

      this.root.add(tireInst, rimInst, brakeInst);
      this.wheelTireInstanced = tireInst;
      this.wheelRimInstanced = rimInst;
      this.wheelBrakeInstanced = brakeInst;
    }

    this.fallbackRig = rig;
  }

  public hasInstancedWheels(): boolean {
    return (
      this.wheelTireInstanced !== null &&
      this.wheelRimInstanced !== null &&
      this.wheelBrakeInstanced !== null
    );
  }

  /**
   * Hot-swaps a loaded real 3D .glb vehicle asset onto this RaycastCar, replacing the procedural
   * visual body & 4 wheel meshes, updating wheel hub connection points & radii from the GLB Box3,
   * and mounting synchronized LED headlights, ground beam, brake/reverse lights, and turn signals.
   */
  public attachGlbAsset(asset: LoadedVehicleAsset): void {
    if (this.disposed) {
      asset.dispose();
      return;
    }

    // Remove previous procedural fallback or old GLB visual cleanly
    if (this.fallbackRig) {
      this.chassisGroup.remove(this.fallbackRig.chassisGroup);
      this.fallbackRig.dispose();
      this.fallbackRig = null;
    }
    if (this.wheelTireInstanced) {
      this.root.remove(this.wheelTireInstanced);
      this.wheelTireInstanced = null;
    }
    if (this.wheelRimInstanced) {
      this.root.remove(this.wheelRimInstanced);
      this.wheelRimInstanced = null;
    }
    if (this.wheelBrakeInstanced) {
      this.root.remove(this.wheelBrakeInstanced);
      this.wheelBrakeInstanced = null;
    }
    for (let i = 0; i < this.fallbackWheelRoots.length; i++) {
      this.fallbackWheelRoots[i].parent?.remove(this.fallbackWheelRoots[i]);
    }
    this.fallbackWheelRoots.length = 0;

    if (this.glbAsset) {
      this.chassisGroup.remove(this.glbAsset.chassisVisual);
      for (let i = 0; i < 4; i++) {
        this.wheelVisuals[i].remove(this.glbAsset.wheelVisuals[i]);
      }
      this.glbAsset.dispose();
    }

    this.glbAsset = asset;
    this.chassisGroup.add(asset.chassisVisual);

    // Mount all 4 detached GLB wheel containers & sync RaycastVehicle wheel hubs + radii
    let avgRadius = 0;
    for (let i = 0; i < 4; i++) {
      this.wheelVisuals[i].add(asset.wheelVisuals[i]);
      const anchor = asset.wheelAnchors[i];
      avgRadius += anchor.radius;

      const wInfo = this.vehicle.wheelInfos[i];
      if (wInfo) {
        wInfo.radius = anchor.radius;
        // Place suspension connection point above resting wheel hub by exact resting suspension length
        const restCompression = 3.0 / Math.max(10, wInfo.suspensionStiffness);
        const restSuspLen = Math.max(0.08, wInfo.suspensionRestLength - restCompression);
        const connY = anchor.y + restSuspLen - this.restBodyCenterY;
        wInfo.chassisConnectionPointLocal.set(anchor.x, connY, anchor.z);
      }
    }
    avgRadius *= 0.25;
    if (avgRadius > 0.2) {
      (this.specs as { wheelRadius: number }).wheelRadius = avgRadius;
    }

    // Apply current selected paint preset to the GLB clearcoat body materials
    this.setPaintColor(this.paintPalette[this.paintIndex].hex);

    // Build sleek mounted LED optics (headlights, night road beam, SpotLights, brake/reverse/turn signals)
    this.buildGlbOptics();
    this.refreshGlbOpticsState();
    this.syncVisuals();
  }

  private buildGlbOptics(): void {
    if (!this.materials || this.opticsGroup) return;

    this.optics = this.materials.createCarOpticsMaterials();
    this.opticsGroup = new THREE.Group();
    this.opticsGroup.name = `${this.id}_glb_optics`;

    const om = this.manifest.optics;
    const useNativeOptics = this.glbAsset?.hasNativeOptics ?? false;

    // Only mount synthetic lamp boxes if a custom .glb lacks native headlight/taillight materials
    if (!useNativeOptics) {
      const headGeo = new THREE.BoxGeometry(om.headlightSize[0], om.headlightSize[1], om.headlightSize[2]);
      this.ownedGeometries.push(headGeo);
      for (let i = 0; i < 2; i++) {
        const [x, y, z] = om.headlightPositions[i];
        const m = new THREE.Mesh(headGeo, this.optics.headlightLed);
        m.position.set(x, y, z);
        this.opticsGroup.add(m);
      }

      const tailGeo = new THREE.BoxGeometry(om.taillightSize[0], om.taillightSize[1], om.taillightSize[2]);
      this.ownedGeometries.push(tailGeo);
      for (let i = 0; i < 2; i++) {
        const [x, y, z] = om.taillightPositions[i];
        const m = new THREE.Mesh(tailGeo, this.optics.taillightLed);
        m.position.set(x, y, z);
        this.opticsGroup.add(m);
      }

      const revGeo = new THREE.BoxGeometry(0.14, 0.06, 0.05);
      this.ownedGeometries.push(revGeo);
      const revGroup = new THREE.Group();
      for (let i = 0; i < 2; i++) {
        const [x, y, z] = om.reversePositions[i];
        const m = new THREE.Mesh(revGeo, this.optics.reverseLed);
        m.position.set(x, y, z);
        revGroup.add(m);
      }
      this.reverseMesh = revGroup.children[0] as THREE.Mesh;
      this.opticsGroup.add(revGroup);

      const turnGeo = new THREE.BoxGeometry(0.11, 0.05, 0.06);
      this.ownedGeometries.push(turnGeo);
      for (let side = 0; side < 2; side++) {
        const mat = side === 0 ? this.optics.turnLeftLed : this.optics.turnRightLed;
        const [fx, fy, fz] = om.turnFrontPositions[side];
        const fm = new THREE.Mesh(turnGeo, mat);
        fm.position.set(fx, fy, fz);
        this.opticsGroup.add(fm);

        const [rx, ry, rz] = om.turnRearPositions[side];
        const rm = new THREE.Mesh(turnGeo, mat);
        rm.position.set(rx, ry, rz);
        this.opticsGroup.add(rm);
      }
    }

    // Photorealistic asymmetric low-beam ground projection (nighttime driving visibility)
    const beamGeo = createHeadlightBeamGeometry();
    this.ownedGeometries.push(beamGeo);
    this.headlightBeamMesh = new THREE.Mesh(beamGeo, this.optics.headlightBeam);
    this.headlightBeamMesh.position.set(0, 0.038, this.manifest.targetLength * 0.45);
    this.headlightBeamMesh.visible = false;
    this.headlightBeamMesh.renderOrder = 3;
    this.opticsGroup.add(this.headlightBeamMesh);

    // Subtle 3D volumetric headlight air-haze shafts (flat low-beam cutoff, pitched downward onto road)
    const coneLen = 6.2;
    const coneGeo = new THREE.CylinderGeometry(0.075, 0.68, coneLen, 14, 1, true);
    coneGeo.rotateX(-Math.PI / 2);
    coneGeo.translate(0, 0, coneLen * 0.5);
    this.ownedGeometries.push(coneGeo);
    const flareGeo = new THREE.PlaneGeometry(0.78, 0.42);
    this.ownedGeometries.push(flareGeo);

    this.headlightConeGroup = new THREE.Group();
    this.headlightConeGroup.visible = false;
    this.headlightFlareGroup = new THREE.Group();
    this.headlightFlareGroup.visible = false;

    for (let i = 0; i < 2; i++) {
      const [x, y, z] = om.headlightPositions[i];
      const side = x >= 0 ? 1 : -1;
      const isRightLamp = side < 0;

      const cone = new THREE.Mesh(coneGeo, this.optics.headlightCone);
      cone.position.set(x, y - 0.02, z + 0.03);
      cone.scale.set(1.18, 0.34, 1.0);
      cone.rotation.set(isRightLamp ? 0.105 : 0.125, side * 0.032, 0);
      cone.renderOrder = 4;
      this.headlightConeGroup.add(cone);

      const flareFront = new THREE.Mesh(flareGeo, this.optics.headlightFlare);
      flareFront.position.set(x, y, z + 0.07);
      flareFront.renderOrder = 5;
      this.headlightFlareGroup.add(flareFront);

      const flareAngled = new THREE.Mesh(flareGeo, this.optics.headlightFlare);
      flareAngled.position.set(x, y, z + 0.07);
      flareAngled.rotation.y = side * 0.52;
      flareAngled.renderOrder = 5;
      this.headlightFlareGroup.add(flareAngled);
    }
    this.opticsGroup.add(this.headlightConeGroup);
    this.opticsGroup.add(this.headlightFlareGroup);

    // Real SpotLights on desktop for active driven vehicle
    if (!this.isMobile && !this.isSoftwareGl) {
      for (let i = 0; i < 2; i++) {
        const [x, y, z] = om.headlightPositions[i];
        const isRightLamp = x < 0;
        const spot = new THREE.SpotLight(0xf6faff, 0, 54, isRightLamp ? 0.58 : 0.52, 0.72, 1.42);
        spot.position.set(x, y, z + 0.06);
        const target = new THREE.Object3D();
        target.position.set(x * 0.72 + (isRightLamp ? -0.85 : 0.0), -0.28, z + (isRightLamp ? 20.5 : 16.5));
        this.opticsGroup.add(target);
        spot.target = target;
        this.opticsGroup.add(spot);
        this.spotLights.push(spot);
      }
    }

    this.chassisGroup.add(this.opticsGroup);
  }

  public isGlbLoaded(): boolean {
    return this.glbAsset !== null;
  }

  public isSleeping(): boolean {
    return this.chassisBody.sleepState === CANNON.Body.SLEEPING;
  }

  public wake(): void {
    this.visualsSyncedWhileSleeping = false;
    this.chassisBody.wakeUp();
  }

  public setDriverPresent(present: boolean): void {
    this.driverPresent = present;
    this.setEngineRunning(present && !this.isFlooded);
    if (present) {
      this.visualsSyncedWhileSleeping = false;
      this.chassisBody.wakeUp();
    }
  }

  public setEngineRunning(running: boolean): void {
    const effective = running && !this.isFlooded;
    this.engineRunning = effective;
    this.fallbackRig?.setEngineRunning(effective);
    this.refreshGlbOpticsState();
  }

  public setFlooded(flooded: boolean): void {
    if (this.isFlooded === flooded) return;
    this.isFlooded = flooded;
    this.visualsSyncedWhileSleeping = false;
    if (flooded) {
      this.floodFlickerTimer = 0.85;
      this.engineRunning = false;
      this.isBurnout = false;
      this.isDrifting = false;
      this.isBraking = false;
      this.isReversing = false;
      this.fallbackRig?.setEngineRunning(false);
      this.fallbackRig?.setBraking(false);
      this.fallbackRig?.setReversing(false);
      this.fallbackRig?.setManualHeadlights(false);
      this.fallbackRig?.setHeadlights(0);
    } else {
      this.floodFlickerTimer = 0;
      this.fallbackRig?.setHeadlights(this.autoHeadlightIntensity);
      this.fallbackRig?.setManualHeadlights(this.manualHeadlightsOn);
      if (this.driverPresent) {
        this.engineRunning = true;
        this.fallbackRig?.setEngineRunning(true);
      }
    }
    this.refreshGlbOpticsState();
  }

  public getIsFlooded(): boolean {
    return this.isFlooded;
  }

  public setActivePlayerVehicle(active: boolean): void {
    this.activePlayerVehicle = active;
    this.spotLightsEnabled = active;
    this.fallbackRig?.setSpotLightsEnabled(active);
    this.refreshGlbOpticsState();
    if (active) {
      this.visualsSyncedWhileSleeping = false;
      this.chassisBody.wakeUp();
    }
  }

  public setHeadlights(nightFactor: number): void {
    this.autoHeadlightIntensity = clamp01(nightFactor);
    this.fallbackRig?.setHeadlights(this.isFlooded ? 0 : nightFactor);
    this.refreshGlbOpticsState();
  }

  public setManualHeadlights(on: boolean): void {
    this.manualHeadlightsOn = on;
    this.fallbackRig?.setManualHeadlights(this.isFlooded ? false : on);
    this.refreshGlbOpticsState();
  }

  public isManualHeadlightsOn(): boolean {
    return this.manualHeadlightsOn;
  }

  public setTurnSignal(mode: TurnSignalMode): void {
    this.turnSignalMode = mode;
    this.visualsSyncedWhileSleeping = false;
    this.fallbackRig?.setTurnSignal(mode);
    this.applyGlbTurnSignalBlink();
  }

  public getTurnSignal(): TurnSignalMode {
    return this.turnSignalMode;
  }

  public triggerWelcomeBlink(): void {
    this.welcomeBlinkTimer = 0.6;
    this.visualsSyncedWhileSleeping = false;
    this.fallbackRig?.triggerWelcomeBlink();
    this.applyGlbTurnSignalBlink();
  }

  public setBraking(braking: boolean): void {
    if (this.isBraking === braking) return;
    this.isBraking = braking;
    this.fallbackRig?.setBraking(this.isFlooded ? false : braking);
    this.refreshGlbOpticsState();
  }

  public setReversing(reversing: boolean): void {
    if (this.isReversing === reversing) return;
    this.isReversing = reversing;
    this.fallbackRig?.setReversing(this.isFlooded ? false : reversing);
    this.refreshGlbOpticsState();
  }

  public setPaintColor(hex: number, customName?: string): void {
    this.fallbackRig?.setPaintColor(hex);
    if (this.glbAsset) {
      for (let i = 0; i < this.glbAsset.paintMaterials.length; i++) {
        this.glbAsset.paintMaterials[i].color.setHex(hex);
      }
    }
    const idx = this.paintPalette.findIndex((p) => p.hex === hex);
    if (idx >= 0 && !customName) {
      this.paintIndex = idx;
      this.customPaintPreset = null;
    } else {
      const cssHex = `#${(hex & 0xffffff).toString(16).padStart(6, '0')}`;
      this.customPaintPreset = {
        id: `custom_${(hex & 0xffffff).toString(16).padStart(6, '0')}`,
        name: customName ?? (idx >= 0 ? this.paintPalette[idx].name : 'Custom'),
        hex,
        cssHex,
      };
    }
  }

  public cyclePaintColor(): CarPaintPreset {
    this.customPaintPreset = null;
    this.paintIndex = (this.paintIndex + 1) % this.paintPalette.length;
    const preset = this.paintPalette[this.paintIndex];
    this.setPaintColor(preset.hex);
    return preset;
  }

  public getCurrentPaintPreset(): CarPaintPreset {
    return this.customPaintPreset ?? this.paintPalette[this.paintIndex];
  }

  /**
   * Configures parked city vehicle mode: disables lights/SpotLights, engages parking brake,
   * lets suspension settle briefly (~0.4s), then puts the cannon-es body to sleep at 0 CPU.
   */
  public setParkedMode(parked: boolean): void {
    this.parkedMode = parked;
    if (parked) {
      this.parkedSettleTimer = 0.42;
      this.parkedImpactCoastTimer = 0;
      this.setDriverPresent(false);
      this.setManualHeadlights(false);
      this.setTurnSignal('off');
      this.setBraking(false);
      this.setReversing(false);
    } else {
      this.parkedSettleTimer = 0;
      this.parkedImpactCoastTimer = 0;
    }
  }

  /**
   * Places a parked car flush on the asphalt at (x, y, z, yaw), zeroes all velocities,
   * turns off optics, engages parking brake, and schedules sleep after settling.
   */
  public placeParkedFlush(x: number, y: number, z: number, yaw: number, sleepImmediately = false): void {
    this.resetToPose(x, y, z, yaw);
    // Sit flush on exact resting suspension height with wheels centered in arches
    this.chassisBody.position.set(x, y + this.restBodyCenterY, z);
    this.setParkedMode(true);
    for (let i = 0; i < 4; i++) {
      const w = this.vehicle.wheelInfos[i];
      const restComp = 3.0 / Math.max(10, w.suspensionStiffness);
      w.suspensionLength = Math.max(0.08, w.suspensionRestLength - restComp);
      this.vehicle.setBrake(26, i);
    }
    this.syncVisuals(0);
    if (sleepImmediately) {
      this.parkedSettleTimer = 0;
      this.chassisBody.sleep();
      this.visualsSyncedWhileSleeping = true;
    }
  }

  public setDoorTarget(side: 'left' | 'right', targetAngleRad: number, impulseVel = 0): void {
    this.visualsSyncedWhileSleeping = false;
    this.fallbackRig?.setDoorTarget(side, targetAngleRad, impulseVel);
  }

  public setDoorAngleImmediate(side: 'left' | 'right', angleRad: number): void {
    this.visualsSyncedWhileSleeping = false;
    this.fallbackRig?.setDoorAngleImmediate(side, angleRad);
  }

  public getDoorAngle(side: 'left' | 'right'): number {
    return this.fallbackRig?.getDoorAngle(side) ?? 0;
  }

  /**
   * Applies live VehicleTuningPanel slider adjustments and all 4 driving presets directly
   * to the cannon-es rigid body, anti-roll bars, steering, gearbox, and RaycastVehicle wheels!
   */
  public applyConfig(next: VehiclePhysicsConfig): void {
    Object.assign(this.config, next);
    Object.assign(this.config.drift, next.drift);
    Object.assign(this.config.surfaceModifiers, next.surfaceModifiers);

    // 1. Mass
    const nextMass = clamp(next.mass, 900, 3400);
    if (Math.abs(this.chassisBody.mass - nextMass) > 1) {
      this.chassisBody.mass = nextMass;
      this.chassisBody.updateMassProperties();
      this.chassisBody.wakeUp();
    }

    // 2. Engine, brake, top speed & reverse scaling relative to class baseline
    const engineScale = clamp(next.engineForce / Math.max(1000, this.baseConfig.engineForce), 0.4, 2.2);
    const brakeScale = clamp(next.brakeForce / Math.max(1000, this.baseConfig.brakeForce), 0.4, 2.2);
    this.liveEngineForce = this.baseEngineForce * engineScale;
    this.liveBrakeForce = this.baseBrakeForce * brakeScale;
    this.liveReverseForce = this.baseReverseForce * engineScale;
    this.liveMaxSpeedKmh = clamp(next.maxSpeedKmh, 80, 340);
    this.liveMaxReverseSpeedKmh = clamp(next.maxReverseSpeedKmh, 20, 80);

    // 3. Suspension stiffness, damping, rollInfluence, ride height, separate front/rear frictionSlip
    const stiffScale = clamp(next.heaveStiffness / Math.max(10, this.baseConfig.heaveStiffness), 0.5, 1.85);
    const dampScale = clamp(next.heaveDamping / Math.max(1, this.baseConfig.heaveDamping), 0.5, 1.85);
    const rollScale = clamp(next.lateralRollGain / Math.max(0.001, this.baseConfig.lateralRollGain), 0.4, 2.0);
    const frontGripScale = clamp(next.lateralGrip / Math.max(1, this.baseConfig.lateralGrip), 0.55, 1.7);
    const rearRatio = clamp(next.rearGripBalance ?? 0.92, 0.72, 1.12);
    const driftScale = clamp(next.drift.driftGrip / Math.max(0.5, this.baseConfig.drift.driftGrip), 0.5, 1.8);
    const maintainScale = clamp(
      next.drift.driftMaintainGrip / Math.max(0.5, this.baseConfig.drift.driftMaintainGrip),
      0.55,
      1.8
    );

    const newStiff = clamp(this.baseSuspensionStiffness * stiffScale, 20, 72);
    const newDampComp = clamp(this.baseDampingCompression * dampScale, 1.6, 8.2);
    const newDampRelax = clamp(this.baseDampingRelaxation * dampScale, 1.2, 6.2);
    const newRollInf = clamp(this.baseRollInfluence * rollScale, 0.04, 0.2);
    const newRestLen = clamp(this.baseRestLength + clamp(next.rideHeightOffset, -0.07, 0.12), 0.22, 0.54);

    this.liveFrontFrictionSlip = clamp(this.baseFrontFrictionSlip * frontGripScale, 1.8, 4.6);
    this.liveRearFrictionSlip = clamp(this.liveFrontFrictionSlip * rearRatio, 1.5, 4.4);
    this.liveDriftRearFrictionSlip = clamp(this.baseDriftRearFrictionSlip * driftScale, 0.65, 1.9);
    this.liveMaintainRearFrictionSlip = clamp(
      this.baseDriftRearFrictionSlip * 1.32 * maintainScale,
      0.95,
      2.35
    );
    this.currentRearFrictionSlip = clamp(
      this.currentRearFrictionSlip,
      this.liveDriftRearFrictionSlip * 0.5,
      this.liveRearFrictionSlip
    );

    // 4. Steering, aerodynamic drag, drift dynamics & anti-roll bar stiffness
    this.liveMaxSteerLowRad = clamp(next.maxSteerLowSpeedRad, 0.22, 0.72);
    this.liveMaxSteerHighRad = clamp(
      next.maxSteerHighSpeedRad,
      0.06,
      Math.min(0.4, this.liveMaxSteerLowRad)
    );
    const steerRateScale = clamp(next.steerTurnRate / Math.max(1, this.baseConfig.steerTurnRate), 0.5, 2.0);
    const steerReturnScale = clamp(next.steerReturnRate / Math.max(1, this.baseConfig.steerReturnRate), 0.5, 2.0);
    this.liveSteerTurnRate = clamp(this.manifest.drivetrain.steerResponseRate * steerRateScale, 2.8, 16);
    this.liveSteerReturnRate = clamp(
      this.manifest.drivetrain.steerResponseRate * 1.65 * steerReturnScale,
      4.5,
      24
    );

    const aeroScale = clamp(next.aeroDragCoeff / Math.max(0.2, this.baseConfig.aeroDragCoeff), 0.45, 2.0);
    this.liveAeroDragCoeff = clamp(this.manifest.drivetrain.aeroDragCoeff * aeroScale, 0.16, 1.5);

    this.liveGripDropRate = clamp(next.drift.gripDropRate, 6, 36);
    this.liveGripRecoveryRate = clamp(next.drift.gripRecoveryRate, 1.5, 12);
    this.liveDriftYawBoost = clamp(next.drift.yawBoost, 0.8, 6.0);
    this.liveMaxDriftYawRate = clamp(next.drift.maxDriftYawRate, 1.2, 3.2);
    this.liveMaxSlipAngleRad = clamp(next.drift.maxSlipAngleRad, 0.55, 1.15);
    this.liveCountersteerAssist = clamp((next.drift.countersteerAssist - 1.0) / 6.5, 0.1, 1.0);

    const arbFromSlider =
      typeof next.antiRollStiffness === 'number' && Number.isFinite(next.antiRollStiffness)
        ? next.antiRollStiffness
        : this.baseAntiRollStiffness;
    this.liveAntiRollStiffness = clamp(arbFromSlider, 1800, 9500);

    for (let i = 0; i < this.vehicle.wheelInfos.length; i++) {
      const w = this.vehicle.wheelInfos[i];
      w.suspensionStiffness = newStiff;
      w.dampingCompression = newDampComp;
      w.dampingRelaxation = newDampRelax;
      w.rollInfluence = newRollInf;
      w.suspensionRestLength = newRestLen;
      w.frictionSlip = i < 2 ? this.liveFrontFrictionSlip : this.liveRearFrictionSlip;
    }

    this.chassisBody.wakeUp();
  }

  /**
   * Teleports & auto-flips the car upright cleanly onto (x, y, z, yaw) with zeroed velocities.
   */
  public resetToPose(x: number, y: number, z: number, yaw: number): void {
    this.visualsSyncedWhileSleeping = false;
    this.chassisBody.wakeUp();
    this.chassisBody.position.set(x, y + this.restBodyCenterY + 0.08, z);
    this.chassisBody.quaternion.setFromAxisAngle(CANNON_UP, yaw);
    this.chassisBody.velocity.set(0, 0, 0);
    this.chassisBody.angularVelocity.set(0, 0, 0);
    this.chassisBody.force.set(0, 0, 0);
    this.chassisBody.torque.set(0, 0, 0);

    this.steerAngleRad = 0;
    this.steerLeftRad = 0;
    this.steerRightRad = 0;
    this.forwardSpeedMs = 0;
    this.lateralSpeedMs = 0;
    this.prevForwardSpeedMs = 0;
    this.prevLateralSpeedMs = 0;
    this.smoothedLongAccel = 0;
    this.smoothedLatAccel = 0;
    this.yawRad = yaw;
    this.yawRateRad = 0;
    this.gear = 0;
    this.rpm = 0.15;
    this.gearboxState.gear = 0;
    this.gearboxState.rpm = 0.15;
    this.gearboxState.shiftCutTimer = 0;
    this.gearboxState.shiftCooldown = 0;
    this.reverseHoldTimer = 0;
    this.currentRearFrictionSlip = this.liveRearFrictionSlip;
    this.isDrifting = false;
    this.isBurnout = false;
    this.isHandbrake = false;
    this.setFlooded(false);
    this.setBraking(false);
    this.setReversing(false);

    for (let i = 0; i < 4; i++) {
      this.vehicle.applyEngineForce(0, i);
      this.vehicle.setBrake(0, i);
      this.vehicle.setSteeringValue(0, i);
      const w = this.vehicle.wheelInfos[i];
      w.frictionSlip = i < 2 ? this.liveFrontFrictionSlip : this.liveRearFrictionSlip;
      const restComp = 3.0 / Math.max(10, w.suspensionStiffness);
      w.suspensionLength = Math.max(0.08, w.suspensionRestLength - restComp);
    }

    this.syncVisuals();
  }

  /**
   * Injects a real 3D physical suspension impulse (e.g. driver boarding or door slam).
   */
  public applySuspensionImpulse(heaveVel: number, pitchVel = 0, rollVel = 0): void {
    this.visualsSyncedWhileSleeping = false;
    this.chassisBody.wakeUp();
    const mass = this.chassisBody.mass;
    const clampedHeave = clamp(heaveVel, -0.45, 0.45);
    this.impulseScratch.set(0, clampedHeave * mass * 0.28, 0);
    this.relPosScratch.set(0, 0, 0);
    this.chassisBody.applyImpulse(this.impulseScratch, this.relPosScratch);
    this.chassisBody.angularVelocity.x += clamp(pitchVel, -0.35, 0.35) * 0.45;
    this.chassisBody.angularVelocity.z += clamp(rollVel, -0.35, 0.35) * 0.45;
  }

  /**
   * Applies GTA arcade-realistic driving inputs BEFORE physicsWorld.step(dt).
   */
  public applyControlInput(dt: number, input?: VehicleControlInput): void {
    if (this.disposed) return;

    const throttle = clamp01(input?.throttle ?? 0);
    const brake = clamp01(input?.brake ?? 0);
    const steerIn = clamp(input?.steer ?? 0, -1, 1);
    const handbrake = Boolean(input?.handbrake);

    const hasInput = throttle > 0.01 || brake > 0.01 || Math.abs(steerIn) > 0.01 || handbrake;
    if (hasInput || this.driverPresent) {
      this.parkedMode = false;
      this.parkedSettleTimer = 0;
      this.parkedImpactCoastTimer = 0;
      this.visualsSyncedWhileSleeping = false;
      this.chassisBody.wakeUp();
    }

    if (this.isSleeping() && !hasInput) {
      return;
    }
    this.visualsSyncedWhileSleeping = false;

    const dtSafe = Math.min(Math.max(dt, 1 / 240), 0.05);

    if (this.parkedImpactCoastTimer > 0) {
      this.parkedImpactCoastTimer = Math.max(0, this.parkedImpactCoastTimer - dtSafe);
    }

    // Sample current world orientation & local velocity decomposition
    this.sampleKinematics(dt);

    const speedKmh = Math.hypot(this.chassisBody.velocity.x, this.chassisBody.velocity.z) * 3.6;
    const absFwdSpeed = Math.abs(this.forwardSpeedMs);

    // Put freshly spawned/settled parked cars cleanly to sleep after ~0.4s settling
    if (this.parkedMode && !this.driverPresent && !hasInput && this.parkedImpactCoastTimer <= 0) {
      if (this.parkedSettleTimer > 0) {
        this.parkedSettleTimer = Math.max(0, this.parkedSettleTimer - dtSafe);
      }
      if (this.parkedSettleTimer <= 0 && speedKmh < 0.8 && Math.abs(this.chassisBody.velocity.y) < 0.2) {
        this.chassisBody.velocity.set(0, 0, 0);
        this.chassisBody.angularVelocity.set(0, 0, 0);
        this.chassisBody.sleep();
        return;
      }
    }

    // Sample current ground surface before computing surface-aware tire grip & rolling drag
    if (this.collisionWorld) {
      const g = this.collisionWorld.getGroundHeight(
        this.chassisBody.position.x,
        this.chassisBody.position.z,
        this.groundScratch
      );
      this.currentSurface = g.surface;
      this.currentGroundHeight = g.height;
    }
    const surfaceMod = getSurfaceHandlingModifiers(
      this.currentSurface,
      this.config,
      this.surfaceModScratch,
      this.type
    );

    // 1. Progressive speed-sensitive steering + asymmetric turn/return smoothing + Ackermann geometry
    const preSlipAngle =
      absFwdSpeed > 1.8 ? Math.atan2(this.lateralSpeedMs, absFwdSpeed) : 0;
    const targetSteer = computeSpeedSensitiveTargetSteer(
      steerIn,
      speedKmh,
      this.liveMaxSteerLowRad,
      this.liveMaxSteerHighRad,
      preSlipAngle,
      this.liveCountersteerAssist,
      handbrake
    );
    const steerRate =
      Math.abs(steerIn) > 0.02
        ? this.liveSteerTurnRate
        : this.liveSteerReturnRate;
    const steerBlend = 1 - Math.exp(-steerRate * dtSafe);
    this.steerAngleRad += (targetSteer - this.steerAngleRad) * steerBlend;

    const ackermann = computeAckermannAngles(
      this.steerAngleRad,
      this.specs.wheelbase,
      this.specs.frontTrackWidth,
      this.ackermannScratch
    );
    this.steerLeftRad = ackermann.leftRad;
    this.steerRightRad = ackermann.rightRad;
    this.vehicle.setSteeringValue(this.steerLeftRad, 0);
    this.vehicle.setSteeringValue(this.steerRightRad, 1);

    // 2. Realistic 6-speed automatic gearbox, torque curve, ABS trail-braking, burnout & smart GTA reverse
    let engineForce = 0; // cannon-es sign: negative = forward (+Z), positive = reverse (-Z)
    let frontBrake = 0;
    let rearBrake = 0;
    let brakingLight = false;
    let reversingLight = false;

    const maxRevMs = this.liveMaxReverseSpeedKmh / 3.6;
    const driveType = this.manifest.drivetrain.driveType;

    // Flooded engine: short-circuit electrical flicker -> total stall & zero throttle
    if (this.isFlooded) {
      this.engineRunning = false;
      this.gear = 0;
      this.rpm = Math.max(0, this.rpm - dtSafe * 1.4);
      this.gearboxState.gear = 0;
      this.gearboxState.rpm = this.rpm;
      this.isBurnout = false;
      this.isDrifting = false;
      this.isHandbrake = handbrake;
      this.launchSlip = 0;
      for (let i = 0; i < 4; i++) {
        this.vehicle.applyEngineForce(0, i);
        this.vehicle.setBrake(brake > 0.05 ? this.liveBrakeForce * 0.25 : 0, i);
      }
      this.setBraking(false);
      this.setReversing(false);
      return;
    }

    // Real GTA Burnout / Wheelspin mode: W + S OR W + Space at low speed (< 10 km/h, 13 km/h hysteresis)
    const burnoutSpeedCap = this.isBurnout ? 13 : 10;
    const wantBurnout =
      this.driverPresent &&
      throttle > 0.45 &&
      (brake > 0.35 || handbrake) &&
      speedKmh < burnoutSpeedCap &&
      this.vehicle.numWheelsOnGround >= 2;

    if (wantBurnout) {
      this.reverseHoldTimer = 0;
      // Clamp front axle firmly while letting rear wheels spin freely & billow smoke!
      frontBrake = this.liveBrakeForce * 1.25;
      rearBrake = 0;
      brakingLight = true;
      // Tiny controlled creep force so burnout builds drama without rocketing away
      engineForce = -this.liveEngineForce * throttle * (speedKmh < 3.5 ? 0.2 : 0.04);
      this.burnoutSpinRad += 28 * throttle * dtSafe;
      // Allow steering-driven donut yaw during stationary burnout!
      if (Math.abs(steerIn) > 0.12) {
        const targetYaw = -steerIn * 1.45;
        this.chassisBody.angularVelocity.y +=
          (targetYaw - this.chassisBody.angularVelocity.y) * Math.min(1, 4.8 * dtSafe);
      }
    } else if (throttle > 0.02) {
      this.reverseHoldTimer = 0;
      if (this.forwardSpeedMs < -0.45) {
        // Moving in reverse and pressing Gas => brake firmly to a stop, then immediately shift to D1
        frontBrake = this.liveBrakeForce * throttle * 1.2;
        rearBrake = this.liveBrakeForce * throttle * 1.0;
        brakingLight = true;
      }
    } else if (brake > 0.02) {
      if (this.forwardSpeedMs > 1.2) {
        // Moving forward and pressing S/Brake => ~65/35 front-biased trail-braking with ABS modulation
        const brakeDist = computeBrakeDistribution(
          brake,
          this.liveBrakeForce,
          speedKmh,
          Math.abs(steerIn),
          this.elapsedSec,
          this.brakeOutScratch
        );
        frontBrake = brakeDist.frontBrake;
        rearBrake = brakeDist.rearBrake;
        brakingLight = true;
        this.reverseHoldTimer = 0;
      } else {
        // Below 1.2 m/s => brief ~0.15s GTA hold pause, then smooth reverse capped at ~45 km/h!
        if (this.forwardSpeedMs > -0.15) {
          this.reverseHoldTimer += dtSafe;
        }
        if (this.reverseHoldTimer >= 0.15 || this.forwardSpeedMs <= -0.15) {
          const revRatio = clamp01(-this.forwardSpeedMs / Math.max(1, maxRevMs));
          const revScale = revRatio >= 0.995 ? 0 : Math.max(0.18, 1.0 - revRatio * 0.85);
          engineForce = this.liveReverseForce * brake * revScale;
          frontBrake = 0;
          rearBrake = 0;
          reversingLight = true;
        } else {
          frontBrake = this.liveBrakeForce * 0.78;
          rearBrake = this.liveBrakeForce * 0.72;
          brakingLight = true;
        }
      }
    } else {
      this.reverseHoldTimer = 0;
      // Parked holding brake when unoccupied (released during parkedImpactCoastTimer so crashes spin cars!)
      if (!this.driverPresent && this.parkedImpactCoastTimer <= 0 && absFwdSpeed < 1.8) {
        frontBrake = 24;
        rearBrake = 32;
      }
    }

    // Step real 6-speed transmission, torque curve, shift-cut & engine compression braking
    const gearStep = stepTransmissionAndTorque(
      this.gearboxState,
      speedKmh,
      this.forwardSpeedMs,
      throttle,
      reversingLight,
      wantBurnout,
      this.config.gearMaxSpeedsKmh,
      this.liveEngineForce,
      this.liveMaxSpeedKmh,
      this.liveMaxReverseSpeedKmh,
      dtSafe,
      this.gearboxOutScratch
    );
    this.gear = gearStep.gear;
    this.rpm = gearStep.rpm;

    if (!wantBurnout && !reversingLight && throttle > 0.02 && this.forwardSpeedMs >= -0.45) {
      engineForce = -gearStep.engineForceMagnitude;
    } else if (
      !wantBurnout &&
      !reversingLight &&
      throttle <= 0.02 &&
      brake <= 0.02 &&
      (this.driverPresent || this.parkedImpactCoastTimer > 0 || absFwdSpeed >= 1.8) &&
      absFwdSpeed > 0.15
    ) {
      // Realistic off-throttle engine compression braking + surface rolling resistance
      const coastBrake = gearStep.engineBrakingForce * surfaceMod.rollingDragMultiplier;
      frontBrake = Math.max(frontBrake, coastBrake * 0.45);
      rearBrake = Math.max(rearBrake, coastBrake * 0.65);
    }

    // Hard launch wheelspin off the line on high-torque RWD/AWD cars
    const isHighTorqueSport = this.type === 'supercar' || this.type === 'sports';
    if (
      !wantBurnout &&
      this.driverPresent &&
      throttle > 0.82 &&
      !handbrake &&
      this.forwardSpeedMs > 0.5 &&
      speedKmh < (isHighTorqueSport ? 34 : 18) &&
      this.vehicle.numWheelsOnGround >= 2
    ) {
      const cap = isHighTorqueSport ? 34 : 18;
      this.launchSlip = clamp01((1 - speedKmh / cap) * (isHighTorqueSport ? 0.78 : 0.45));
      if (isHighTorqueSport) {
        this.burnoutSpinRad += 8.5 * this.launchSlip * dtSafe;
      }
    } else {
      this.launchSlip = 0;
    }

    // 3. Separate Front vs Rear Grip, Controlled Drift, Power-Slide Hold & Anti-Spin Assist
    this.isHandbrake = handbrake && !wantBurnout;
    const isPowerOversteer =
      !wantBurnout &&
      !handbrake &&
      driveType === 'RWD' &&
      throttle > 0.78 &&
      Math.abs(steerIn) > 0.58 &&
      speedKmh > 38 &&
      this.vehicle.numWheelsOnGround >= 2;

    const surfaceGrip = surfaceMod.gripMultiplier;
    // Front tires ALWAYS keep high crisp grip for nose direction & countersteer control!
    const frontSlip = this.liveFrontFrictionSlip * surfaceGrip;
    const targetRearSlip = computeDriftRearGripTarget(
      this.liveRearFrictionSlip,
      this.liveDriftRearFrictionSlip,
      this.liveMaintainRearFrictionSlip,
      this.isHandbrake,
      wantBurnout,
      isPowerOversteer,
      throttle,
      speedKmh,
      Math.abs(preSlipAngle),
      surfaceGrip
    );
    this.currentRearFrictionSlip = stepRearFrictionSlip(
      this.currentRearFrictionSlip,
      targetRearSlip,
      this.liveGripDropRate,
      this.liveGripRecoveryRate,
      dtSafe
    );

    this.vehicle.wheelInfos[0].frictionSlip = frontSlip;
    this.vehicle.wheelInfos[1].frictionSlip = frontSlip;
    this.vehicle.wheelInfos[2].frictionSlip = this.currentRearFrictionSlip;
    this.vehicle.wheelInfos[3].frictionSlip = this.currentRearFrictionSlip;

    // Handbrake initiation & power-oversteer yaw authority
    if (this.isHandbrake) {
      // Moderate rear brake during throttle drift preserves cornering speed; firmer when coasting
      const hbForce =
        throttle > 0.25
          ? this.manifest.drivetrain.handbrakeRearBrakeForce * 0.26
          : this.manifest.drivetrain.handbrakeRearBrakeForce * 0.82;
      rearBrake = Math.max(rearBrake, hbForce);
      brakingLight = true;

      if (speedKmh > 16 && this.vehicle.numWheelsOnGround >= 2 && Math.abs(steerIn) > 0.08) {
        const yawBoostScale = clamp(this.liveDriftYawBoost / 2.9, 0.45, 1.85);
        const yawKick = -steerIn * 2.45 * yawBoostScale * clamp01((speedKmh - 10) / 30);
        const nextYawRate = this.chassisBody.angularVelocity.y + yawKick * dtSafe;
        this.chassisBody.angularVelocity.y = clamp(
          nextYawRate,
          -this.liveMaxDriftYawRate,
          this.liveMaxDriftYawRate
        );
      }
    } else if (isPowerOversteer) {
      // Progressive RWD throttle-oversteer balance during hard cornering
      const oversteerKick = -steerIn * 0.72 * clamp01((speedKmh - 34) / 60);
      this.chassisBody.angularVelocity.y = clamp(
        this.chassisBody.angularVelocity.y + oversteerKick * dtSafe,
        -this.liveMaxDriftYawRate,
        this.liveMaxDriftYawRate
      );
    }

    // Anti-Spin Assist (42..48 deg barrier) & Countersteer Catch Authority during any active slide
    if (!wantBurnout && this.vehicle.numWheelsOnGround >= 2 && speedKmh > 16 && Math.abs(preSlipAngle) > 0.14) {
      const antiSpinAccel = computeDriftAntiSpinCorrection(
        preSlipAngle,
        this.chassisBody.angularVelocity.y,
        steerIn,
        speedKmh,
        this.liveCountersteerAssist,
        this.liveMaxSlipAngleRad
      );
      if (antiSpinAccel !== 0) {
        this.chassisBody.angularVelocity.y = clamp(
          this.chassisBody.angularVelocity.y + antiSpinAccel * dtSafe,
          -this.liveMaxDriftYawRate * 1.15,
          this.liveMaxDriftYawRate * 1.15
        );
      }
    }

    // Apply engine force according to driveType (RWD / AWD / FWD)
    if (wantBurnout) {
      this.vehicle.applyEngineForce(0, 0);
      this.vehicle.applyEngineForce(0, 1);
      this.vehicle.applyEngineForce(engineForce * 0.5, 2);
      this.vehicle.applyEngineForce(engineForce * 0.5, 3);
    } else if (driveType === 'AWD') {
      const fShare = engineForce * 0.44;
      const rShare = engineForce * 0.56;
      this.vehicle.applyEngineForce(fShare, 0);
      this.vehicle.applyEngineForce(fShare, 1);
      this.vehicle.applyEngineForce(rShare, 2);
      this.vehicle.applyEngineForce(rShare, 3);
    } else if (driveType === 'FWD') {
      const share = engineForce * 0.62;
      this.vehicle.applyEngineForce(share, 0);
      this.vehicle.applyEngineForce(share, 1);
      this.vehicle.applyEngineForce(0, 2);
      this.vehicle.applyEngineForce(0, 3);
    } else {
      const share = engineForce * 0.65;
      this.vehicle.applyEngineForce(0, 0);
      this.vehicle.applyEngineForce(0, 1);
      this.vehicle.applyEngineForce(share, 2);
      this.vehicle.applyEngineForce(share, 3);
    }

    // Apply brakes
    this.vehicle.setBrake(frontBrake, 0);
    this.vehicle.setBrake(frontBrake, 1);
    this.vehicle.setBrake(rearBrake, 2);
    this.vehicle.setBrake(rearBrake, 3);

    // 4. Physical Normalized Front & Rear Anti-Roll Bars (Sway Bars) — lively suspension, zero flat-asphalt flips!
    if (this.vehicle.numWheelsOnGround >= 2) {
      this.worldUpScratch.set(0, 1, 0);
      this.chassisBody.quaternion.vmult(this.worldUpScratch, this.worldUpScratch);
      const maxArbForce = this.chassisBody.mass * 3.8;

      // Front axle (0 = FL, 1 = FR) & Rear axle (2 = RL, 3 = RR)
      for (let axle = 0; axle < 2; axle++) {
        const wL = this.vehicle.wheelInfos[axle * 2];
        const wR = this.vehicle.wheelInfos[axle * 2 + 1];
        if (!wL.isInContact && !wR.isInContact) continue;
        const compL = wL.isInContact
          ? Math.max(0, wL.suspensionRestLength - wL.suspensionLength)
          : 0;
        const compR = wR.isInContact
          ? Math.max(0, wR.suspensionRestLength - wR.suspensionLength)
          : 0;
        const axleStiff = axle === 0 ? this.liveAntiRollStiffness : this.liveAntiRollStiffness * 0.9;
        const arbMag = computeAntiRollBarForce(
          compL,
          compR,
          axleStiff,
          maxArbForce,
          wL.suspensionRestLength
        );
        if (Math.abs(arbMag) > 1.0) {
          // Equalize roll: if left compresses more (arbMag > 0), lift left (+up) and pull right down (-up).
          // CRITICAL: cannon-es Body.applyForce(force, relativePoint) expects an offset RELATIVE to body.position!
          if (wL.isInContact) {
            this.arbForceScratch.set(
              this.worldUpScratch.x * arbMag,
              this.worldUpScratch.y * arbMag,
              this.worldUpScratch.z * arbMag
            );
            wL.chassisConnectionPointWorld.vsub(this.chassisBody.position, this.arbPointScratch);
            this.chassisBody.applyForce(this.arbForceScratch, this.arbPointScratch);
          }
          if (wR.isInContact) {
            this.arbForceScratch.set(
              -this.worldUpScratch.x * arbMag,
              -this.worldUpScratch.y * arbMag,
              -this.worldUpScratch.z * arbMag
            );
            wR.chassisConnectionPointWorld.vsub(this.chassisBody.position, this.arbPointScratch);
            this.chassisBody.applyForce(this.arbForceScratch, this.arbPointScratch);
          }
        }
      }
    }

    // 5. Class-scaled Aerodynamic Drag, High-Speed Downforce & Highway Yaw Damping
    const vx = this.chassisBody.velocity.x;
    const vy = this.chassisBody.velocity.y;
    const vz = this.chassisBody.velocity.z;
    const speedSq = vx * vx + vz * vz;
    if (speedSq > 1.0) {
      const speed = Math.sqrt(speedSq);
      const aero = computeAeroForces(
        speed,
        this.liveAeroDragCoeff,
        this.liveDownforceCoeff,
        this.type === 'supercar' ? 3600 : this.type === 'sports' ? 3000 : 1800,
        this.aeroOutScratch
      );
      const extraSurfaceDrag =
        surfaceMod.rollingDragMultiplier > 1.01
          ? (surfaceMod.rollingDragMultiplier - 1.0) * this.chassisBody.mass * 0.42
          : 0;
      const totalDrag = aero.dragForceN + extraSurfaceDrag;
      this.dragForceScratch.set(
        (-vx / speed) * totalDrag,
        -aero.downforceN,
        (-vz / speed) * totalDrag
      );
      this.chassisBody.applyForce(this.dragForceScratch);
    }

    // Natural high-speed straight-line & sweeper yaw stabilization
    if (this.vehicle.numWheelsOnGround >= 2 && speedKmh > 24) {
      const yawDamp = computeHighSpeedYawDamping(
        this.chassisBody.angularVelocity.y,
        steerIn,
        speedKmh,
        driveType,
        this.isHandbrake || this.isDrifting
      );
      this.chassisBody.angularVelocity.y += yawDamp * dtSafe;
    }

    // Airborne stabilization so ramp jumps fly cleanly & land on 4 wheels without wild tumbling
    if (this.vehicle.numWheelsOnGround === 0 && Math.abs(vy) > 0.2) {
      this.chassisBody.angularVelocity.x *= 1 - 1.8 * dtSafe;
      this.chassisBody.angularVelocity.z *= 1 - 2.4 * dtSafe;
    }

    this.setBraking(brakingLight);
    this.setReversing(reversingLight);

    // 6. Compute burnout & drift flags with clean hysteresis so HUD DRIFT badge never flickers
    this.isBurnout = wantBurnout;
    const rawSlipAngle =
      absFwdSpeed > 1.8 ? Math.atan2(this.lateralSpeedMs, absFwdSpeed) : 0;
    this.slipAngle = rawSlipAngle;
    const absSlipDeg = Math.abs(rawSlipAngle) * (180 / Math.PI);
    const enterSlipDeg = 9.5;
    const exitSlipDeg = 6.5;
    const slipTriggersDrift = this.isDrifting ? absSlipDeg > exitSlipDeg : absSlipDeg > enterSlipDeg;
    this.isDrifting =
      !this.isBurnout &&
      this.vehicle.numWheelsOnGround >= 2 &&
      speedKmh > 15 &&
      (slipTriggersDrift ||
        (this.isHandbrake && (absSlipDeg > 3.5 || Math.abs(this.yawRateRad) > 0.45)));
  }

  private sampleKinematics(dt: number): void {
    // Forward axis in world space (+Z local -> world)
    this.fwdWorldScratch.set(0, 0, 1);
    this.chassisBody.quaternion.vmult(this.fwdWorldScratch, this.fwdWorldScratch);

    // Left axis in world space (+X local -> world)
    this.leftWorldScratch.set(1, 0, 0);
    this.chassisBody.quaternion.vmult(this.leftWorldScratch, this.leftWorldScratch);

    const vel = this.chassisBody.velocity;
    this.forwardSpeedMs =
      vel.x * this.fwdWorldScratch.x +
      vel.y * this.fwdWorldScratch.y +
      vel.z * this.fwdWorldScratch.z;
    this.lateralSpeedMs =
      vel.x * this.leftWorldScratch.x +
      vel.y * this.leftWorldScratch.y +
      vel.z * this.leftWorldScratch.z;

    this.yawRad = Math.atan2(this.fwdWorldScratch.x, this.fwdWorldScratch.z);
    this.yawRateRad = this.chassisBody.angularVelocity.y;

    if (dt > 1e-4) {
      const safeDt = Math.min(dt, 0.05);
      const rawLong = clamp((this.forwardSpeedMs - this.prevForwardSpeedMs) / safeDt, -28, 24);
      const rawLat = clamp((this.lateralSpeedMs - this.prevLateralSpeedMs) / safeDt, -28, 28);
      const blend = 1 - Math.exp(-8 * safeDt);
      this.smoothedLongAccel += (rawLong - this.smoothedLongAccel) * blend;
      this.smoothedLatAccel += (rawLat - this.smoothedLatAccel) * blend;
      this.prevForwardSpeedMs = this.forwardSpeedMs;
      this.prevLateralSpeedMs = this.lateralSpeedMs;
    }
  }

  /**
   * Synchronizes Three.js chassis + all 4 RaycastVehicle wheel transforms, skid/smoke wheel telemetry,
   * and lighting/door animations AFTER physicsWorld.step(dt). Strictly zero GC allocations.
   */
  public syncVisuals(dt = 0): void {
    if (this.disposed) return;

    // Zero-CPU fast path for sleeping parked cars with no active door/blinker/impact animations
    const sleeping = this.isSleeping();
    const hasActiveTimers =
      this.impactDecayTimer > 0 ||
      this.welcomeBlinkTimer > 0 ||
      this.floodFlickerTimer > 0 ||
      this.turnSignalMode !== 'off' ||
      Boolean(this.fallbackRig?.hasActiveAnimations());

    if (sleeping && this.visualsSyncedWhileSleeping && !hasActiveTimers) {
      return;
    }

    if (dt > 0) {
      this.elapsedSec += dt;
      if (this.floodFlickerTimer > 0) {
        this.floodFlickerTimer = Math.max(0, this.floodFlickerTimer - dt);
        this.refreshGlbOpticsState();
      }
      if (this.impactDecayTimer > 0) {
        this.impactDecayTimer -= dt;
        if (this.impactDecayTimer <= 0) {
          this.lastImpactSpeed = 0;
        }
      }
      if (this.welcomeBlinkTimer > 0) {
        this.welcomeBlinkTimer = Math.max(0, this.welcomeBlinkTimer - dt);
        this.applyGlbTurnSignalBlink();
      } else if (this.turnSignalMode !== 'off') {
        this.applyGlbTurnSignalBlink();
      }
      this.fallbackRig?.update(dt);
    }

    if (sleeping && this.visualsSyncedWhileSleeping) {
      // Only doors/blinkers needed updating; rigid body & wheels are stationary!
      return;
    }

    this.sampleKinematics(0);

    const bp = this.chassisBody.position;
    const bq = this.chassisBody.quaternion;

    // 1. Update scene root to live world car position (keeps EnvironmentSystem shadows locked)
    this.root.position.set(bp.x, bp.y, bp.z);

    // 2. Align ground-level chassisGroup to chassisBody orientation + visualOffsetY
    this.quatScratch.set(bq.x, bq.y, bq.z, bq.w);
    this.vecScratch.set(0, this.visualOffsetY, 0).applyQuaternion(this.quatScratch);
    this.chassisGroup.position.copy(this.vecScratch);
    this.chassisGroup.quaternion.copy(this.quatScratch);

    // 3. Query ground surface type once for skidmarks/smoke & flat ground contact shadow
    if (this.collisionWorld) {
      const g = this.collisionWorld.getGroundHeight(bp.x, bp.z, this.groundScratch);
      this.currentSurface = g.surface;
      this.currentGroundHeight = g.height;
    }

    // Keep ground contact shadow & headlight projection level on asphalt (zero tilt clipping!)
    if (this.contactShadowObj) {
      const groundRelY = this.currentGroundHeight + 0.024 - bp.y;
      const altitude = Math.max(0, bp.y - (this.currentGroundHeight + this.restBodyCenterY));
      const shadowScale = 1 + Math.min(0.35, altitude * 0.14);
      this.contactShadowObj.position.set(0, groundRelY, 0);
      this.contactShadowObj.rotation.set(0, this.yawRad, 0);
      this.contactShadowObj.scale.set(shadowScale, 1, shadowScale);
    }
    if (this.roadBeamObj) {
      const beamRelY = this.currentGroundHeight + 0.036 - bp.y;
      this.roadBeamObj.position.set(0, beamRelY, 0);
      this.roadBeamObj.rotation.set(0, this.yawRad, 0);
    }

    // 4. Sync all 4 wheel visuals (either GPU-instanced 3-draw-call rig or GLB wheelVisuals) + telemetry
    let maxSlip = 0;
    const speedKmh = Math.hypot(this.chassisBody.velocity.x, this.chassisBody.velocity.z) * 3.6;
    const useInstanced =
      this.wheelTireInstanced !== null &&
      this.wheelRimInstanced !== null &&
      this.wheelBrakeInstanced !== null;

    for (let i = 0; i < 4; i++) {
      const wInfo = this.vehicle.wheelInfos[i];
      // IMPORTANT: cannon-es updateWheelTransform() calls updateWheelTransformWorld(),
      // which resets wInfo.isInContact = false! Capture ground contact state BEFORE updating transform.
      const wheelInContact = wInfo.isInContact && wInfo.raycastResult.hasHit;
      this.vehicle.updateWheelTransform(i);
      wInfo.isInContact = wheelInContact;
      const wt = wInfo.worldTransform;

      const relX = wt.position.x - bp.x;
      const relY = wt.position.y - bp.y;
      const relZ = wt.position.z - bp.z;
      const isFront = i < 2;
      const isRear = !isFront;

      this.quatWheelScratch.set(
        wt.quaternion.x,
        wt.quaternion.y,
        wt.quaternion.z,
        wt.quaternion.w
      );
      // Visual rear-axle spin boost during burnout / launch wheelspin so tires visibly blur!
      if (isRear && this.burnoutSpinRad !== 0) {
        this.quatSpinScratch.setFromAxisAngle(this.threeRightAxis, this.burnoutSpinRad);
        this.quatWheelScratch.multiply(this.quatSpinScratch);
      }

      if (useInstanced) {
        const isLeft = i === 0 || i === 2;
        const widthScale = isRear ? this.rearWheelWidthScale : 1.0;

        this.posWheelScratch.set(relX, relY, relZ);
        this.scaleWheelScratch.set(1, 1, 1);
        this.matWheelScratch.compose(
          this.posWheelScratch,
          this.quatWheelScratch,
          this.scaleWheelScratch
        );
        if (!isLeft) {
          this.matWheelScratch.multiply(this.matFlipY);
        }
        if (widthScale !== 1.0) {
          this.matWheelScratch.scale(this.scaleWheelScratch.set(widthScale, 1, 1));
        }
        this.wheelTireInstanced!.setMatrixAt(i, this.matWheelScratch);
        this.wheelRimInstanced!.setMatrixAt(i, this.matWheelScratch);

        // Stationary brake caliper + rotor hub (matches exact Ackermann front wheel steer, never rolls!)
        this.quatWheelScratch.copy(this.quatScratch);
        const frontWheelSteer = i === 0 ? this.steerLeftRad : this.steerRightRad;
        if (isFront && Math.abs(frontWheelSteer) > 1e-4) {
          this.quatSteerScratch.setFromAxisAngle(this.threeUpAxis, frontWheelSteer);
          this.quatWheelScratch.multiply(this.quatSteerScratch);
        }
        this.scaleWheelScratch.set(1, 1, 1);
        this.matWheelScratch.compose(
          this.posWheelScratch,
          this.quatWheelScratch,
          this.scaleWheelScratch
        );
        if (!isLeft) {
          this.matWheelScratch.multiply(this.matFlipY);
        }
        this.wheelBrakeInstanced!.setMatrixAt(i, this.matWheelScratch);
      } else {
        const vis = this.wheelVisuals[i];
        vis.position.set(relX, relY, relZ);
        vis.quaternion.copy(this.quatWheelScratch);
      }

      // Populate SkidmarkSystem & TireSmokeSystem telemetry from real cannon-es wheelInfo
      const tel = this.wheelTelemetry[i];
      if (wheelInContact) {
        const hit = wInfo.raycastResult.hitPointWorld;
        tel.contactX = hit.x;
        tel.contactY = hit.y;
        tel.contactZ = hit.z;

        const skidSlip = clamp01(1 - (wInfo.skidInfo ?? 1));
        const lateralSlip = speedKmh > 10 ? clamp01(Math.abs(this.slipAngle) / 0.28) : 0;
        const handbrakeBoost = isRear && this.isHandbrake && speedKmh > 8 ? 0.92 : 0;
        const burnoutBoost = isRear && this.isBurnout ? 1.0 : 0;
        const launchBoost = isRear ? this.launchSlip : 0;
        const brakeLockBoost = this.isBraking && speedKmh > 28 && !this.isBurnout ? 0.68 : 0;

        tel.slip = Math.max(
          skidSlip,
          lateralSlip * (isRear ? 1.05 : 0.65),
          handbrakeBoost,
          burnoutBoost,
          launchBoost,
          brakeLockBoost * (isRear ? 0.9 : 1.0)
        );
        tel.locked =
          (isRear && this.isHandbrake && speedKmh > 5) ||
          (this.isBraking && speedKmh > 28 && !this.isBurnout);
      } else {
        tel.contactX = wt.position.x;
        tel.contactY = wt.position.y - wInfo.radius;
        tel.contactZ = wt.position.z;
        tel.slip = 0;
        tel.locked = false;
      }
      tel.surface = this.currentSurface;
      if (tel.slip > maxSlip) maxSlip = tel.slip;
    }

    if (useInstanced) {
      this.wheelTireInstanced!.instanceMatrix.needsUpdate = true;
      this.wheelRimInstanced!.instanceMatrix.needsUpdate = true;
      this.wheelBrakeInstanced!.instanceMatrix.needsUpdate = true;
    }

    this.slipIntensity = maxSlip;

    // Sync interior steering wheel rotation on GLB or procedural CarRig
    if (this.glbAsset?.steeringWheelNode) {
      this.glbAsset.steeringWheelNode.rotation.z = this.steerAngleRad * 2.4;
    }
    if (this.fallbackRig) {
      this.fallbackRig.steeringWheelGroup.rotation.z = -this.steerAngleRad * 5.2;
    }

    if (sleeping) {
      this.visualsSyncedWhileSleeping = true;
    }
  }

  private refreshGlbOpticsState(): void {
    // Flooded vehicle: brief electrical short-circuit flicker then completely dead optics
    const floodFlickerOn =
      this.isFlooded &&
      this.floodFlickerTimer > 0 &&
      Math.sin(this.floodFlickerTimer * 44) > 0.2;
    const lightsPowered = this.isFlooded
      ? floodFlickerOn
      : this.engineRunning || this.manualHeadlightsOn;
    const activeHeadlight = this.isFlooded
      ? floodFlickerOn
        ? 0.55
        : 0.0
      : this.manualHeadlightsOn
        ? 1.0
        : this.engineRunning
          ? this.autoHeadlightIntensity
          : 0.0;

    if (this.isFlooded && this.fallbackRig) {
      this.fallbackRig.setHeadlights(floodFlickerOn ? 0.55 : 0);
      this.fallbackRig.setManualHeadlights(floodFlickerOn);
    }
    if (this.isFlooded && this.roadBeamObj) {
      this.roadBeamObj.visible = floodFlickerOn;
    }

    const drlBase = !this.isFlooded && this.engineRunning ? 0.95 : 0.0;
    const headIntensity = lightsPowered ? drlBase + activeHeadlight * 3.4 : 0.0;
    const tailBase = lightsPowered ? (this.engineRunning ? 0.45 : 0.22) + activeHeadlight * 1.7 : 0.0;
    const tailIntensity = !this.isFlooded && this.isBraking ? 4.8 : tailBase;

    // Drive native GLB lamp materials directly (zero protruding boxes!)
    if (this.glbAsset) {
      for (let i = 0; i < this.glbAsset.headlightMaterials.length; i++) {
        this.glbAsset.headlightMaterials[i].emissiveIntensity = headIntensity;
      }
      for (let i = 0; i < this.glbAsset.taillightMaterials.length; i++) {
        this.glbAsset.taillightMaterials[i].emissiveIntensity = tailIntensity;
      }
    }

    if (!this.optics) return;

    this.optics.headlightLed.emissiveIntensity = headIntensity;

    const showBeams = activeHeadlight > 0.08 && lightsPowered;
    if (this.headlightBeamMesh) {
      this.headlightBeamMesh.visible = showBeams;
    }
    this.optics.headlightBeam.opacity = showBeams ? 0.16 + activeHeadlight * 0.44 : 0;

    if (this.headlightConeGroup) {
      this.headlightConeGroup.visible = showBeams;
    }
    this.optics.headlightCone.opacity = showBeams ? 0.014 + activeHeadlight * 0.052 : 0;

    if (this.headlightFlareGroup) {
      this.headlightFlareGroup.visible = showBeams;
    }
    this.optics.headlightFlare.opacity = showBeams ? 0.22 + activeHeadlight * 0.58 : 0;

    const spotIntensity = this.spotLightsEnabled && showBeams ? activeHeadlight * 68 : 0;
    for (let i = 0; i < this.spotLights.length; i++) {
      this.spotLights[i].intensity = spotIntensity;
    }

    this.optics.taillightLed.emissiveIntensity = tailIntensity;
    this.optics.brakeCenterLed.emissiveIntensity = !this.isFlooded && this.isBraking ? 4.4 : 0.0;

    if (this.reverseMesh?.parent) {
      this.reverseMesh.parent.visible = !this.isFlooded && this.isReversing;
    }
    this.optics.reverseLed.emissiveIntensity = !this.isFlooded && this.isReversing ? 3.4 : 0.0;
  }

  private applyGlbTurnSignalBlink(): void {
    let leftIntensity = 0;
    let rightIntensity = 0;

    if (this.welcomeBlinkTimer > 0) {
      const pulse = Math.floor(this.welcomeBlinkTimer / 0.14) % 2 === 0;
      leftIntensity = pulse ? 3.8 : 0.0;
      rightIntensity = leftIntensity;
    } else {
      const blink = computeTurnSignalBlink(this.elapsedSec, this.turnSignalMode, this.blinkScratch);
      leftIntensity = blink.leftActive ? 3.8 : 0.0;
      rightIntensity = blink.rightActive ? 3.8 : 0.0;
    }

    if (this.glbAsset) {
      const maxBlink = Math.max(leftIntensity, rightIntensity);
      for (let i = 0; i < this.glbAsset.turnSignalMaterials.length; i++) {
        this.glbAsset.turnSignalMaterials[i].emissiveIntensity = maxBlink;
      }
    }

    if (!this.optics) return;
    this.optics.turnLeftLed.emissiveIntensity = leftIntensity;
    this.optics.turnRightLed.emissiveIntensity = rightIntensity;
  }

  // --- Telemetry & Kinematic Getters ---

  public getPositionX(): number {
    return this.chassisBody.position.x;
  }

  public getPositionY(): number {
    // Ground-aligned chassis bottom Y (matches CarRig.root.position.y = 0 on flat road!)
    return this.chassisBody.position.y + this.visualOffsetY;
  }

  public getPositionZ(): number {
    return this.chassisBody.position.z;
  }

  public getVelocityX(): number {
    return this.chassisBody.velocity.x;
  }

  public getVelocityZ(): number {
    return this.chassisBody.velocity.z;
  }

  public getYaw(): number {
    return this.yawRad;
  }

  public getYawRate(): number {
    return this.yawRateRad;
  }

  public getSpeedKmh(): number {
    return Math.hypot(this.chassisBody.velocity.x, this.chassisBody.velocity.z) * 3.6;
  }

  public getForwardSpeedMs(): number {
    return this.forwardSpeedMs;
  }

  public getSteerAngleRad(): number {
    return this.steerAngleRad;
  }

  public getLastImpactSpeed(): number {
    return this.lastImpactSpeed;
  }

  public getIsDrifting(): boolean {
    return this.isDrifting;
  }

  public getIsBurnout(): boolean {
    return this.isBurnout;
  }

  public getSlipAngle(): number {
    return this.slipAngle;
  }

  public getSlipIntensity(): number {
    return this.slipIntensity;
  }

  public getGearLabel(): string {
    const idx = clamp(this.gear + 1, 0, GEAR_LABELS.length - 1);
    return GEAR_LABELS[idx];
  }

  public getWheelTelemetry(): readonly [
    WheelTelemetry,
    WheelTelemetry,
    WheelTelemetry,
    WheelTelemetry,
  ] {
    return this.wheelTelemetry;
  }

  public getTelemetry(out: VehicleTelemetry): VehicleTelemetry {
    out.speedKmh = this.getSpeedKmh();
    out.forwardSpeedMs = this.forwardSpeedMs;
    out.lateralSpeedMs = this.lateralSpeedMs;
    out.gear = this.gear;
    out.gearLabel = this.getGearLabel();
    out.rpm = this.rpm;
    out.steerAngleRad = this.steerAngleRad;
    out.isBraking = this.isBraking;
    out.isReversing = this.isReversing;
    out.isDrifting = this.isDrifting;
    out.isBurnout = this.isBurnout;
    out.isHandbrake = this.isHandbrake;
    out.slipAngle = this.slipAngle;
    out.slipIntensity = this.slipIntensity;
    out.surface = this.currentSurface;
    out.groundHeight = this.currentGroundHeight;
    return out;
  }

  public getTelemetrySnapshot(out: VehicleTelemetrySnapshot): VehicleTelemetrySnapshot {
    let avgCompression = 0;
    for (let i = 0; i < 4; i++) {
      const w = this.vehicle.wheelInfos[i];
      avgCompression += w.suspensionRestLength - w.suspensionLength;
    }
    avgCompression *= 0.25;

    out.speedKmh = this.getSpeedKmh();
    out.gear = this.gear;
    out.gearLabel = this.getGearLabel();
    out.rpm = this.rpm;
    out.slipAngleDeg = (this.slipAngle * 180) / Math.PI;
    out.longitudinalG = this.smoothedLongAccel / 9.81;
    out.lateralG = this.smoothedLatAccel / 9.81;
    out.suspensionTravelM = avgCompression;
    out.surface = this.currentSurface;
    out.isDrifting = this.isDrifting;
    return out;
  }

  public isSettled(): boolean {
    if (this.isSleeping()) return true;
    const v = this.chassisBody.velocity;
    const w = this.chassisBody.angularVelocity;
    return v.lengthSquared() < 0.01 && w.lengthSquared() < 0.01;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    this.physicsWorld.removeRaycastVehicle(this.vehicle);
    this.physicsWorld.removeVehicleBody(this.chassisBody);

    if (this.glbAsset) {
      this.glbAsset.dispose();
      this.glbAsset = null;
    }
    if (this.fallbackRig) {
      this.fallbackRig.dispose();
      this.fallbackRig = null;
    }
    if (this.optics) {
      this.optics.dispose();
      this.optics = null;
    }
    for (let i = 0; i < this.ownedGeometries.length; i++) {
      this.ownedGeometries[i].dispose();
    }
    this.ownedGeometries.length = 0;

    if (this.wheelTireInstanced) {
      this.root.remove(this.wheelTireInstanced);
      this.wheelTireInstanced = null;
    }
    if (this.wheelRimInstanced) {
      this.root.remove(this.wheelRimInstanced);
      this.wheelRimInstanced = null;
    }
    if (this.wheelBrakeInstanced) {
      this.root.remove(this.wheelBrakeInstanced);
      this.wheelBrakeInstanced = null;
    }

    this.chassisGroup.clear();
    for (let i = 0; i < 4; i++) {
      this.wheelVisuals[i].clear();
    }
    this.root.clear();
    this.root.parent?.remove(this.root);
  }
}

function iWidthForClass(type: VehicleClassId): number {
  return VEHICLE_CATALOG[type].specs.frontTireWidth;
}

/**
 * Lightweight CarRig-compatible facade backed by RaycastCar.
 */
export class RaycastCarRigAdapter {
  private readonly car: RaycastCar;

  constructor(car: RaycastCar) {
    this.car = car;
  }

  public get root(): THREE.Group {
    return this.car.root;
  }

  public get chassisGroup(): THREE.Group {
    return this.car.chassisGroup;
  }

  public get specs(): VehicleSpecs {
    return this.car.specs;
  }

  public get driverSeatPose(): DriverSeatPose {
    return this.car.driverSeatPose;
  }

  public setEngineRunning(running: boolean): void {
    this.car.setEngineRunning(running);
  }

  public setSpotLightsEnabled(enabled: boolean): void {
    this.car.setActivePlayerVehicle(enabled);
  }

  public setHeadlights(nightFactor: number): void {
    this.car.setHeadlights(nightFactor);
  }

  public setManualHeadlights(on: boolean): void {
    this.car.setManualHeadlights(on);
  }

  public isManualHeadlightsOn(): boolean {
    return this.car.isManualHeadlightsOn();
  }

  public setTurnSignal(mode: TurnSignalMode): void {
    this.car.setTurnSignal(mode);
  }

  public getTurnSignal(): TurnSignalMode {
    return this.car.getTurnSignal();
  }

  public triggerWelcomeBlink(): void {
    this.car.triggerWelcomeBlink();
  }

  public setBraking(braking: boolean): void {
    this.car.setBraking(braking);
  }

  public setReversing(reversing: boolean): void {
    this.car.setReversing(reversing);
  }

  public setPaintColor(hex: number, customName?: string): void {
    this.car.setPaintColor(hex, customName);
  }

  public cyclePaintColor(): CarPaintPreset {
    return this.car.cyclePaintColor();
  }

  public getCurrentPaintPreset(): CarPaintPreset {
    return this.car.getCurrentPaintPreset();
  }

  public setDoorTarget(side: 'left' | 'right', targetAngleRad: number, impulseVel = 0): void {
    this.car.setDoorTarget(side, targetAngleRad, impulseVel);
  }

  public setDoorAngleImmediate(side: 'left' | 'right', angleRad: number): void {
    this.car.setDoorAngleImmediate(side, angleRad);
  }

  public getDoorAngle(side: 'left' | 'right'): number {
    return this.car.getDoorAngle(side);
  }

  public update(dt: number): void {
    this.car.syncVisuals(dt);
  }

  public dispose(): void {
    this.car.dispose();
  }
}

/**
 * Lightweight VehiclePhysics-compatible facade backed by RaycastCar.
 */
export class RaycastCarPhysicsAdapter {
  private readonly car: RaycastCar;

  constructor(car: RaycastCar) {
    this.car = car;
  }

  public get config(): VehiclePhysicsConfig {
    return this.car.config;
  }

  public applyConfig(config: VehiclePhysicsConfig): void {
    this.car.applyConfig(config);
  }

  public resetToPose(x: number, y: number, z: number, yaw: number): void {
    this.car.resetToPose(x, y, z, yaw);
  }

  public applySuspensionImpulse(heaveVel: number, pitchVel = 0, rollVel = 0): void {
    this.car.applySuspensionImpulse(heaveVel, pitchVel, rollVel);
  }

  public update(dt: number, input?: VehicleControlInput): void {
    this.car.applyControlInput(dt, input);
  }

  public isSettled(): boolean {
    return this.car.isSettled();
  }

  public getPositionX(): number {
    return this.car.getPositionX();
  }

  public getPositionY(): number {
    return this.car.getPositionY();
  }

  public getPositionZ(): number {
    return this.car.getPositionZ();
  }

  public getVelocityX(): number {
    return this.car.getVelocityX();
  }

  public getVelocityZ(): number {
    return this.car.getVelocityZ();
  }

  public getYaw(): number {
    return this.car.getYaw();
  }

  public getYawRate(): number {
    return this.car.getYawRate();
  }

  public getSpeedKmh(): number {
    return this.car.getSpeedKmh();
  }

  public getForwardSpeedMs(): number {
    return this.car.getForwardSpeedMs();
  }

  public getSteerAngleRad(): number {
    return this.car.getSteerAngleRad();
  }

  public getLastImpactSpeed(): number {
    return this.car.getLastImpactSpeed();
  }

  public getIsDrifting(): boolean {
    return this.car.getIsDrifting();
  }

  public getSlipAngle(): number {
    return this.car.getSlipAngle();
  }

  public getSlipIntensity(): number {
    return this.car.getSlipIntensity();
  }

  public getWheelTelemetry(): readonly [
    WheelTelemetry,
    WheelTelemetry,
    WheelTelemetry,
    WheelTelemetry,
  ] {
    return this.car.getWheelTelemetry();
  }

  public getTelemetry(out: VehicleTelemetry): VehicleTelemetry {
    return this.car.getTelemetry(out);
  }

  public getTelemetrySnapshot(out: VehicleTelemetrySnapshot): VehicleTelemetrySnapshot {
    return this.car.getTelemetrySnapshot(out);
  }
}
