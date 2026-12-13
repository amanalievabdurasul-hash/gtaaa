import * as THREE from 'three';
import type { NavigationGraph } from '../ai/NavigationGraph';
import type { CityIncidentBus } from '../gameplay/CityIncidentBus';
import type { CollisionWorld } from '../physics/CollisionWorld';
import type { PhysicsWorld, VehicleImpactEvent } from '../physics/PhysicsWorld';
import type { DynamicVehicleObstacle } from '../player/playerMath';
import type { SkidmarkSystem } from '../vehicles/SkidmarkSystem';
import type { TireSmokeSystem } from '../vehicles/TireSmokeSystem';
import type { VehicleClassId } from '../vehicles/VehicleCatalog';
import type { VehicleInstance, VehicleManager } from '../vehicles/VehicleFactory';
import type { VehicleMaterials } from '../vehicles/VehicleMaterials';
import type { CityData } from '../world/CityLayout';
import type { TrafficAIState, TrafficHornEvent } from './TrafficDriverAI';
import {
  type TrafficEdgeSignalQuery,
  type TrafficLightSystem,
  createTrafficEdgeSignalQuery,
} from './TrafficLightSystem';
import {
  type TrafficGraphIndex,
  type TrafficRoadZone,
  buildTrafficGraphIndex,
  isSpawnPointInForwardAntiPopCone,
} from './TrafficPathFollower';
import {
  type FallenPropObstacle,
  TRAFFIC_SENSOR_CELL_SIZE,
  TrafficSensorSystem,
} from './TrafficSensorSystem';
import { TrafficVehicle, TrafficVisualTemplateCache } from './TrafficVehicle';

export interface TrafficManagerOptions {
  readonly isMobile?: boolean;
  readonly isSoftwareGl?: boolean;
  readonly seed?: number;
}

export interface TrafficStatsSnapshot {
  readonly activeCount: number;
  readonly poolSize: number;
  readonly crashedCount: number;
  readonly enabled: boolean;
}

export interface TrafficUpdateContext {
  readonly activePlayerVehicleId?: string | null;
  readonly playerOnFoot?: boolean;
  readonly playerX?: number;
  readonly playerZ?: number;
  readonly playerVx?: number;
  readonly playerVz?: number;
}

export type TrafficHornListener = (event: TrafficHornEvent) => void;

// Pre-allocated pool composition (26 PC / 14 Mobile) giving rich GTA city variety across all districts
const DESKTOP_POOL_CLASSES: readonly VehicleClassId[] = [
  'sedan', 'taxi', 'suv', 'sedan', 'van', 'sports', 'taxi', 'sedan',
  'suv', 'sedan', 'taxi', 'van', 'sports', 'sedan', 'suv', 'taxi',
  'sedan', 'supercar', 'van', 'sedan', 'suv', 'taxi', 'sports', 'sedan',
  'suv', 'sedan',
];

const MOBILE_POOL_CLASSES: readonly VehicleClassId[] = [
  'sedan', 'taxi', 'suv', 'sedan', 'van', 'sports', 'taxi',
  'sedan', 'suv', 'van', 'taxi', 'sedan', 'sports', 'suv',
];

// Authentic urban paint palette per class (zero allocation lookup)
const CITY_PAINTS_BY_CLASS: Record<VehicleClassId, readonly number[]> = {
  sedan: [0xd9dee4, 0x2a3340, 0x6c7785, 0x1e3c5c, 0x7a242c, 0x2f4b3e, 0xb8a894],
  suv: [0x1c2128, 0xd4d9df, 0x3b4958, 0x293f34, 0x5c534a, 0x7c2d2d],
  van: [0xe8ecf0, 0xd5dce3, 0x34495e, 0x4b5563, 0xc7bba8],
  taxi: [0xf5be18], // Iconic authentic Vice/NYC yellow cab
  sports: [0xe02828, 0x1e64dc, 0xf2a61b, 0xeaeef2, 0x171a20, 0x14996e],
  supercar: [0xd40000, 0xf2b705, 0xeef1f5, 0x1547b8, 0x1f2228],
  police: [0x101520],
};

// Lightweight pooled crash spark particle state
interface CrashSpark {
  active: boolean;
  age: number;
  life: number;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
}

// Lightweight pooled visual horn sound-wave ring (1 Draw Call total, 0 when idle!)
interface VisualHornRing {
  active: boolean;
  age: number;
  duration: number;
  x: number;
  y: number;
  z: number;
}

const STREAM_INTERVAL_SEC = 0.35;
const SPAWN_CLEARANCE_M = 20.0;
const SPAWN_CLEARANCE_SQ = SPAWN_CLEARANCE_M * SPAWN_CLEARANCE_M;
const NEAR_PLAYER_FULL_RATE_RADIUS_SQ = 28.0 * 28.0;
const DEADLOCK_RECYCLE_SEC = 25.0;
const DEADLOCK_SAFE_DIST_SQ = 75.0 * 75.0;
const MAX_SPARK_PARTICLES = 48;
const MAX_HORN_RINGS = 8;
const RAYS_PER_VEHICLE = 3;
const MAX_DEBUG_STOPLINE_BARS = 128;

/**
 * Generates a photorealistic asymmetric dual-projector headlight ground projection texture
 * for traffic vehicles at dusk/night (zero external image I/O).
 */
function createTrafficHeadlightGlowTexture(): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.clearRect(0, 0, 256, 256);
  ctx.globalCompositeOperation = 'lighter';

  // Soft wide curb scatter (canvasY=0 maps to -Z near bumper, canvasY=256 maps to +Z far ahead)
  ctx.save();
  ctx.translate(128, 24);
  ctx.scale(1.38, 0.72);
  const scatter = ctx.createRadialGradient(0, 0, 6, 0, 52, 108);
  scatter.addColorStop(0.0, 'rgba(255, 248, 228, 0.34)');
  scatter.addColorStop(0.42, 'rgba(232, 242, 255, 0.14)');
  scatter.addColorStop(1.0, 'rgba(180, 208, 248, 0.0)');
  ctx.fillStyle = scatter;
  ctx.fillRect(-180, -80, 360, 320);
  ctx.restore();

  // Soft twin overlapping low-beam lobes (right-curb lamp at -X / canvasX=90 reaches slightly further)
  const lamps: ReadonlyArray<[number, number, number]> = [
    [90, 232, 0.045],
    [166, 206, -0.02],
  ];
  for (let i = 0; i < lamps.length; i++) {
    const [cx, len, tilt] = lamps[i];
    ctx.save();
    ctx.translate(cx, 12);
    ctx.rotate(tilt);
    ctx.scale(0.48, 1.0);
    const grad = ctx.createRadialGradient(0, 12, 3, 0, len * 0.44, len * 0.54);
    grad.addColorStop(0.0, 'rgba(255, 252, 238, 0.60)');
    grad.addColorStop(0.28, 'rgba(248, 246, 230, 0.32)');
    grad.addColorStop(0.62, 'rgba(212, 228, 252, 0.11)');
    grad.addColorStop(1.0, 'rgba(175, 205, 248, 0.0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(0, len * 0.44, len * 0.54, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  // Smooth alpha border feather so plane edges never show
  ctx.globalCompositeOperation = 'destination-in';
  const maskX = ctx.createLinearGradient(0, 0, 256, 0);
  maskX.addColorStop(0.0, 'rgba(0,0,0,0)');
  maskX.addColorStop(0.16, 'rgba(0,0,0,1)');
  maskX.addColorStop(0.84, 'rgba(0,0,0,1)');
  maskX.addColorStop(1.0, 'rgba(0,0,0,0)');
  ctx.fillStyle = maskX;
  ctx.fillRect(0, 0, 256, 256);

  const maskY = ctx.createLinearGradient(0, 0, 0, 256);
  maskY.addColorStop(0.0, 'rgba(0,0,0,0)');
  maskY.addColorStop(0.09, 'rgba(0,0,0,1)');
  maskY.addColorStop(0.74, 'rgba(0,0,0,1)');
  maskY.addColorStop(1.0, 'rgba(0,0,0,0)');
  ctx.fillStyle = maskY;
  ctx.fillRect(0, 0, 256, 256);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Generates a crisp automotive optical headlight lens flare texture shared by ALL traffic
 * vehicles in a single 1-Draw-Call InstancedMesh at dusk/night.
 */
function createTrafficHeadlightFlareTexture(): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  const cx = 64;
  const cy = 64;
  ctx.clearRect(0, 0, 128, 128);

  const halo = ctx.createRadialGradient(cx, cy, 2, cx, cy, 58);
  halo.addColorStop(0.0, 'rgba(255, 255, 250, 1.0)');
  halo.addColorStop(0.14, 'rgba(255, 248, 224, 0.85)');
  halo.addColorStop(0.38, 'rgba(235, 238, 255, 0.28)');
  halo.addColorStop(0.7, 'rgba(185, 212, 255, 0.06)');
  halo.addColorStop(1.0, 'rgba(140, 185, 255, 0.0)');
  ctx.fillStyle = halo;
  ctx.fillRect(0, 0, 128, 128);

  ctx.globalCompositeOperation = 'lighter';
  const streak = ctx.createLinearGradient(4, cy, 124, cy);
  streak.addColorStop(0.0, 'rgba(200, 224, 255, 0.0)');
  streak.addColorStop(0.3, 'rgba(245, 242, 228, 0.24)');
  streak.addColorStop(0.5, 'rgba(255, 255, 245, 0.72)');
  streak.addColorStop(0.7, 'rgba(245, 242, 228, 0.24)');
  streak.addColorStop(1.0, 'rgba(200, 224, 255, 0.0)');
  ctx.fillStyle = streak;
  ctx.beginPath();
  ctx.ellipse(cx, cy, 58, 4.2, 0, 0, Math.PI * 2);
  ctx.fill();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function getAiRayColorRgb(state: TrafficAIState, out: { r: number; g: number; b: number }): void {
  if (state === 'DETOURING') {
    // Cyan — active detour maneuver
    out.r = 0.22;
    out.g = 0.74;
    out.b = 0.98;
  } else if (state === 'STOPPED' || state === 'PANIC_BRAKE') {
    // Red — stopped or emergency panic brake
    out.r = 0.96;
    out.g = 0.24;
    out.b = 0.24;
  } else if (state === 'FOLLOWING' || state === 'BRAKING' || state === 'YIELDING_JUNCTION') {
    // Yellow/Amber — following, braking, or yielding at junction
    out.r = 0.98;
    out.g = 0.8;
    out.b = 0.14;
  } else {
    // Green — cruising free
    out.r = 0.18;
    out.g = 0.86;
    out.b = 0.42;
  }
}

/**
 * Central City Traffic Manager (Steps 21 & 22).
 *
 * Manages:
 * - Pre-allocated fixed pool of TrafficVehicle instances (26 Desktop / 14 Mobile).
 * - Annulus distance streaming around player/camera (0.35s cadence, forward anti-pop-in cone).
 * - Step 22 GTA-grade Driver AI:
 *   * TrafficSensorSystem (18m Spatial Hash, 5 obstacle types, 3-zone forward/curve/junction scan).
 *   * Staggered AI ticks (~20 Hz far / 60 Hz within 28m of player).
 *   * Smooth IDM following, panic braking (+ smoke & short skidmarks > 35 km/h), curb-safe detouring.
 *   * High-beam flashing + structured `onTrafficHorn` event bus + 1-Draw-Call visual horn wave ring.
 *   * Anti-deadlock pool recycling (> 25s stuck outside near player view).
 *   * 1-Draw-Call AI Sensor Rays debug overlay (OFF by default).
 * - Strictly ZERO heap allocations inside update(dt).
 */
export class TrafficManager {
  public readonly root = new THREE.Group();
  public readonly poolSize: number;
  public readonly sensorSystem: TrafficSensorSystem;

  /** Visual horn wave cue above honking hood (can be toggled off once Web Audio arrives in Step 26). */
  public showVisualHornCues = true;
  /** Structured horn event callback bus (Step 26 Web Audio hook). */
  public onTrafficHorn: TrafficHornListener | null = null;

  private readonly scene: THREE.Scene;
  private readonly collisionWorld: CollisionWorld;
  private readonly vehicleManager: VehicleManager;
  public readonly graphIndex: TrafficGraphIndex;
  private readonly visualCache: TrafficVisualTemplateCache;
  private readonly pool: TrafficVehicle[] = [];
  private readonly activeObstacles: DynamicVehicleObstacle[] = [];
  private readonly hornListeners: TrafficHornListener[] = [];

  private fallenProps: readonly FallenPropObstacle[] = [];
  private pedestrianSensorInjector: ((sensor: TrafficSensorSystem) => void) | null = null;
  private trafficLightSystem: TrafficLightSystem | null = null;
  private skidmarkSystem: SkidmarkSystem | null = null;
  private tireSmokeSystem: TireSmokeSystem | null = null;

  // Streaming radii (Desktop vs Mobile)
  private readonly minSpawnRadius: number;
  private readonly maxSpawnRadius: number;
  private readonly despawnRadiusSq: number;
  private readonly forwardAntiPopRadius: number;
  private readonly shadowLodRadiusSq: number;

  // Single 1-Draw-Call InstancedMesh for ALL traffic night headlight road beams
  private readonly headlightGeo: THREE.PlaneGeometry;
  private readonly headlightMat: THREE.MeshBasicMaterial;
  private readonly headlightTex: THREE.CanvasTexture | null;
  private readonly headlightMesh: THREE.InstancedMesh;

  // Single 1-Draw-Call InstancedMesh for ALL traffic night headlight optical lens flares (2 * poolSize)
  private readonly headlightFlareGeo: THREE.PlaneGeometry;
  private readonly headlightFlareMat: THREE.MeshBasicMaterial;
  private readonly headlightFlareTex: THREE.CanvasTexture | null;
  private readonly headlightFlareMesh: THREE.InstancedMesh;

  // Single 1-Draw-Call InstancedMesh for collision sparks (hidden when 0 sparks active)
  private readonly sparkGeo: THREE.BoxGeometry;
  private readonly sparkMat: THREE.MeshBasicMaterial;
  private readonly sparkMesh: THREE.InstancedMesh;
  private readonly sparks: CrashSpark[] = [];
  private activeSparkCount = 0;

  // Single 1-Draw-Call InstancedMesh for visual horn sound-wave rings (hidden when 0 active)
  private readonly hornRingGeo: THREE.RingGeometry;
  private readonly hornRingMat: THREE.MeshBasicMaterial;
  private readonly hornRingMesh: THREE.InstancedMesh;
  private readonly hornRings: VisualHornRing[] = [];
  private activeHornRingCount = 0;

  // Single 1-Draw-Call THREE.LineSegments for AI Sensor Rays Debug (OFF by default)
  private readonly aiRaysGeo: THREE.BufferGeometry;
  private readonly aiRaysMat: THREE.LineBasicMaterial;
  private readonly aiRaysLines: THREE.LineSegments;
  private readonly aiRaysPosData: Float32Array;
  private readonly aiRaysColorData: Float32Array;
  private aiRaysDebugVisible = false;

  private enabled = true;
  private disposed = false;
  private frameCounter = 0;
  private streamTimerSec = 0;
  private currentNightFactor = 0;
  private activeCount = 0;
  private maxActiveCap = 26;
  private crashedCount = 0;
  private rngState: number;
  private hijackCounter = 0;
  private lastFocusX = 0;
  private lastFocusZ = 0;
  private lastFwdX = 0;
  private lastFwdZ = 1;

  // Zero-GC transform & event scratch buffers
  private readonly dummyPos = new THREE.Vector3();
  private readonly dummyQuat = new THREE.Quaternion();
  private readonly dummyScale = new THREE.Vector3();
  private readonly dummyEuler = new THREE.Euler(0, 0, 0, 'YXZ');
  private readonly dummyMat = new THREE.Matrix4();
  private readonly hiddenMat = new THREE.Matrix4().makeScale(0, 0, 0);
  private readonly rayColorScratch = { r: 0.18, g: 0.86, b: 0.42 };
  private readonly edgeSignalScratch: TrafficEdgeSignalQuery = createTrafficEdgeSignalQuery();
  private readonly hornEventScratch: {
    vehicleId: string;
    x: number;
    y: number;
    z: number;
    pitchType: 'car' | 'suv' | 'truck';
    duration: number;
    urgency: 'polite' | 'angry';
  } = {
    vehicleId: '',
    x: 0,
    y: 0,
    z: 0,
    pitchType: 'car',
    duration: 0.35,
    urgency: 'polite',
  };

  constructor(
    scene: THREE.Scene,
    cityData: CityData,
    navGraph: NavigationGraph,
    collisionWorld: CollisionWorld,
    physicsWorld: PhysicsWorld,
    vehicleMaterials: VehicleMaterials,
    vehicleManager: VehicleManager,
    options: TrafficManagerOptions = {}
  ) {
    this.scene = scene;
    this.collisionWorld = collisionWorld;
    this.vehicleManager = vehicleManager;
    this.root.name = 'CityTrafficRoot';
    this.rngState = ((options.seed ?? 202621) >>> 0) || 1;
    this.sensorSystem = new TrafficSensorSystem(TRAFFIC_SENSOR_CELL_SIZE);

    const isMobile = Boolean(options.isMobile);
    this.minSpawnRadius = isMobile ? 55 : 65;
    this.maxSpawnRadius = isMobile ? 140 : 180;
    const despawnR = isMobile ? 170 : 215;
    this.despawnRadiusSq = despawnR * despawnR;
    this.forwardAntiPopRadius = isMobile ? 80 : 95;
    const shadowLodR = isMobile ? 45 : 75;
    this.shadowLodRadiusSq = shadowLodR * shadowLodR;

    this.graphIndex = buildTrafficGraphIndex(navGraph, cityData);
    this.visualCache = new TrafficVisualTemplateCache(vehicleMaterials, isMobile);

    const poolClasses = isMobile ? MOBILE_POOL_CLASSES : DESKTOP_POOL_CLASSES;
    this.poolSize = poolClasses.length;
    this.maxActiveCap = this.poolSize;

    // 1. Pre-allocate fixed pool of TrafficVehicle instances (zero runtime mesh creation!)
    for (let i = 0; i < poolClasses.length; i++) {
      const cls = poolClasses[i];
      const tv = new TrafficVehicle({
        id: `t_${i}_${cls}`,
        poolIndex: i,
        vehicleClass: cls,
        graphIndex: this.graphIndex,
        collisionWorld,
        physicsWorld,
        visualCache: this.visualCache,
        seed: 202621 + i * 97,
        onCrash: this.handleTrafficCrash,
      });
      this.pool.push(tv);
      this.root.add(tv.root);
    }

    // 2. Build ONE shared InstancedMesh for ALL traffic night headlight road glows (1 Draw Call!)
    this.headlightGeo = new THREE.PlaneGeometry(4.6, 15.6);
    this.headlightGeo.rotateX(-Math.PI / 2);
    this.headlightTex = createTrafficHeadlightGlowTexture();
    this.headlightMat = new THREE.MeshBasicMaterial({
      color: 0xfff6e2,
      map: this.headlightTex,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
    });
    this.headlightMesh = new THREE.InstancedMesh(
      this.headlightGeo,
      this.headlightMat,
      this.poolSize
    );
    this.headlightMesh.name = 'TrafficHeadlightGroundGlow';
    this.headlightMesh.frustumCulled = false;
    this.headlightMesh.renderOrder = 3;
    this.headlightMesh.visible = false;
    for (let i = 0; i < this.poolSize; i++) {
      this.headlightMesh.setMatrixAt(i, this.hiddenMat);
    }
    this.headlightMesh.instanceMatrix.needsUpdate = true;
    this.root.add(this.headlightMesh);

    // 2b. Build ONE shared InstancedMesh for ALL traffic night headlight optical lens flares (1 Draw Call!)
    this.headlightFlareGeo = new THREE.PlaneGeometry(0.78, 0.44);
    this.headlightFlareTex = createTrafficHeadlightFlareTexture();
    this.headlightFlareMat = new THREE.MeshBasicMaterial({
      color: 0xfff7e6,
      map: this.headlightFlareTex,
      transparent: true,
      opacity: 0,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    });
    this.headlightFlareMesh = new THREE.InstancedMesh(
      this.headlightFlareGeo,
      this.headlightFlareMat,
      this.poolSize * 2
    );
    this.headlightFlareMesh.name = 'TrafficHeadlightLensFlares';
    this.headlightFlareMesh.frustumCulled = false;
    this.headlightFlareMesh.renderOrder = 4;
    this.headlightFlareMesh.visible = false;
    for (let i = 0; i < this.poolSize * 2; i++) {
      this.headlightFlareMesh.setMatrixAt(i, this.hiddenMat);
    }
    this.headlightFlareMesh.instanceMatrix.needsUpdate = true;
    this.root.add(this.headlightFlareMesh);

    // 3. Build lightweight pooled crash spark InstancedMesh (0 Draw Calls when idle!)
    this.sparkGeo = new THREE.BoxGeometry(0.055, 0.055, 0.24);
    this.sparkMat = new THREE.MeshBasicMaterial({
      color: 0xffb838,
      transparent: true,
      opacity: 0.92,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    });
    this.sparkMesh = new THREE.InstancedMesh(this.sparkGeo, this.sparkMat, MAX_SPARK_PARTICLES);
    this.sparkMesh.name = 'TrafficCrashSparks';
    this.sparkMesh.frustumCulled = false;
    this.sparkMesh.visible = false;
    for (let i = 0; i < MAX_SPARK_PARTICLES; i++) {
      this.sparks.push({
        active: false,
        age: 0,
        life: 0.4,
        x: 0,
        y: -100,
        z: 0,
        vx: 0,
        vy: 0,
        vz: 0,
      });
      this.sparkMesh.setMatrixAt(i, this.hiddenMat);
    }
    this.sparkMesh.instanceMatrix.needsUpdate = true;
    this.root.add(this.sparkMesh);

    // 4. Build lightweight pooled visual horn wave ring InstancedMesh (1 Draw Call when active, 0 idle)
    this.hornRingGeo = new THREE.RingGeometry(0.42, 0.62, 20);
    this.hornRingGeo.rotateX(-Math.PI / 2);
    this.hornRingMat = new THREE.MeshBasicMaterial({
      color: 0xffdf7a,
      transparent: true,
      opacity: 0.52,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    });
    this.hornRingMesh = new THREE.InstancedMesh(
      this.hornRingGeo,
      this.hornRingMat,
      MAX_HORN_RINGS
    );
    this.hornRingMesh.name = 'TrafficHornWaveCues';
    this.hornRingMesh.frustumCulled = false;
    this.hornRingMesh.renderOrder = 5;
    this.hornRingMesh.visible = false;
    for (let i = 0; i < MAX_HORN_RINGS; i++) {
      this.hornRings.push({
        active: false,
        age: 0,
        duration: 0.45,
        x: 0,
        y: -100,
        z: 0,
      });
      this.hornRingMesh.setMatrixAt(i, this.hiddenMat);
    }
    this.hornRingMesh.instanceMatrix.needsUpdate = true;
    this.root.add(this.hornRingMesh);

    // 5. Build 1-Draw-Call AI Sensor Rays + Step 23 Stop-Line Signal Bars Debug LineSegments (OFF by default)
    const maxRayVertices = (this.poolSize * RAYS_PER_VEHICLE + MAX_DEBUG_STOPLINE_BARS) * 2;
    this.aiRaysPosData = new Float32Array(maxRayVertices * 3);
    this.aiRaysColorData = new Float32Array(maxRayVertices * 3);
    this.aiRaysGeo = new THREE.BufferGeometry();
    const posAttr = new THREE.BufferAttribute(this.aiRaysPosData, 3);
    posAttr.setUsage(THREE.DynamicDrawUsage);
    const colAttr = new THREE.BufferAttribute(this.aiRaysColorData, 3);
    colAttr.setUsage(THREE.DynamicDrawUsage);
    this.aiRaysGeo.setAttribute('position', posAttr);
    this.aiRaysGeo.setAttribute('color', colAttr);
    this.aiRaysGeo.setDrawRange(0, 0);

    this.aiRaysMat = new THREE.LineBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0.82,
      depthWrite: false,
    });
    this.aiRaysLines = new THREE.LineSegments(this.aiRaysGeo, this.aiRaysMat);
    this.aiRaysLines.name = 'TrafficAISensorRaysDebug';
    this.aiRaysLines.frustumCulled = false;
    this.aiRaysLines.renderOrder = 6;
    this.aiRaysLines.visible = false;
    this.root.add(this.aiRaysLines);

    this.scene.add(this.root);
  }

  private nextRand(): number {
    let x = this.rngState;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.rngState = x >>> 0;
    return (this.rngState & 0xfffffff) / 0x10000000;
  }

  public addHornListener(listener: TrafficHornListener): void {
    if (!this.hornListeners.includes(listener)) {
      this.hornListeners.push(listener);
    }
  }

  public removeHornListener(listener: TrafficHornListener): void {
    const idx = this.hornListeners.indexOf(listener);
    if (idx >= 0) this.hornListeners.splice(idx, 1);
  }

  public setEffectsTargets(
    skidmarks: SkidmarkSystem | null,
    tireSmoke: TireSmokeSystem | null
  ): void {
    this.skidmarkSystem = skidmarks;
    this.tireSmokeSystem = tireSmoke;
  }

  /**
   * Connects the central Step 23 TrafficLightSystem so traffic drivers read live O(1)
   * red/yellow/green intersection states and `[AI Rays: ON]` renders colored stop-line bars.
   */
  public setTrafficLightSystem(system: TrafficLightSystem | null): void {
    this.trafficLightSystem = system;
  }

  private incidentBus: CityIncidentBus | null = null;

  /**
   * Connects the Step 25 CityIncidentBus so traffic horns and crashes broadcast zero-GC events.
   */
  public setIncidentBus(bus: CityIncidentBus | null): void {
    this.incidentBus = bus;
  }

  /**
   * Notifies cruising traffic cars near/ahead of the player when the player sounds their horn.
   * Assertive drivers flash high-beams and honk back; clear stopped cars nudge forward promptly.
   */
  public notifyPlayerHorn(
    x: number,
    z: number,
    fwdX: number,
    fwdZ: number,
    isAggressive: boolean
  ): number {
    if (!this.enabled || this.disposed) return 0;
    let reacted = 0;
    for (let i = 0; i < this.pool.length; i++) {
      const tv = this.pool[i];
      if (tv.getState() !== 'CRUISING') continue;
      const dx = tv.pose.x - x;
      const dz = tv.pose.z - z;
      const distSq = dx * dx + dz * dz;
      if (distSq > 14.0 * 14.0) continue;

      const aheadDot = dx * fwdX + dz * fwdZ;
      // React if in front cone (< 14m) or very close alongside (< 8.5m)
      if (aheadDot < -2.0 && distSq > 8.5 * 8.5) continue;

      const honkedBack = tv.ai.triggerPlayerHornReaction(isAggressive);
      if (honkedBack) {
        const ext = tv.ai.consumePendingExternalHorn();
        if (ext) {
          this.emitHornSignal(tv, ext.urgency, ext.duration);
        }
      }
      reacted++;
    }
    return reacted;
  }

  /**
   * Step 28: Lightweight siren yield — civilian traffic cars within 20m of an active
   * police siren apply a brief calm courtesy brake so patrol interceptors can thread through.
   */
  public notifyPoliceSiren(sirenX: number, sirenZ: number): void {
    if (!this.enabled || this.disposed) return;
    const yieldRadiusSq = 20 * 20;
    for (let i = 0; i < this.pool.length; i++) {
      const tv = this.pool[i];
      if (tv.getState() !== 'CRUISING') continue;
      const dx = tv.pose.x - sirenX;
      const dz = tv.pose.z - sirenZ;
      if (dx * dx + dz * dz > yieldRadiusSq) continue;
      tv.ai.triggerPoliceSirenYield(0.55);
    }
  }

  /**
   * Registers fallen destructible road props (e.g. knocked streetlamps/poles/benches from
   * DestructibleManager) so traffic sensors detect, brake for, and detour around them.
   */
  public setFallenProps(props: readonly FallenPropObstacle[]): void {
    this.fallenProps = props;
  }

  public isAiRaysDebugVisible(): boolean {
    return this.aiRaysDebugVisible;
  }

  public setAiRaysDebugVisible(visible: boolean): void {
    this.aiRaysDebugVisible = visible;
    this.aiRaysLines.visible = visible && this.enabled;
    if (!visible) {
      this.aiRaysGeo.setDrawRange(0, 0);
    }
  }

  public isEnabled(): boolean {
    return this.enabled;
  }

  public setEnabled(enabled: boolean): void {
    if (this.disposed || this.enabled === enabled) return;
    this.enabled = enabled;
    if (!enabled) {
      for (let i = 0; i < this.pool.length; i++) {
        if (this.pool[i].isActive()) {
          this.pool[i].recycleToPool();
        }
      }
      this.activeCount = 0;
      this.crashedCount = 0;
      this.activeObstacles.length = 0;
      this.headlightMesh.visible = false;
      this.headlightFlareMesh.visible = false;
      this.sparkMesh.visible = false;
      this.activeSparkCount = 0;
      this.hornRingMesh.visible = false;
      this.activeHornRingCount = 0;
      this.aiRaysLines.visible = false;
      this.aiRaysGeo.setDrawRange(0, 0);
    } else {
      this.aiRaysLines.visible = this.aiRaysDebugVisible;
      this.seedInitialAround(this.lastFocusX, this.lastFocusZ, this.lastFwdX, this.lastFwdZ);
    }
  }

  /**
   * Registers Step 24 PedestrianManager injector so crossing pedestrians are fed into
   * TrafficSensorSystem with zero heap allocations and traffic smoothly yields at crosswalks.
   */
  public setPedestrianSensorInjector(injector: ((sensor: TrafficSensorSystem) => void) | null): void {
    this.pedestrianSensorInjector = injector;
  }

  public getSnapshot(): TrafficStatsSnapshot {
    return {
      activeCount: this.activeCount,
      poolSize: this.maxActiveCap,
      crashedCount: this.crashedCount,
      enabled: this.enabled,
    };
  }

  /**
   * Step 29: Live graphics preset scaling — adjusts active traffic vehicle cap cleanly
   * without reallocating the pool, returning farthest excess cruising vehicles to pool.
   */
  public setMaxActive(count: number): void {
    const nextCap = Math.max(2, Math.min(this.poolSize, Math.round(count)));
    this.maxActiveCap = nextCap;
    if (this.activeCount <= nextCap) return;

    // Reclaim excess cruising vehicles starting from farthest from focus
    let active = 0;
    for (let i = 0; i < this.pool.length; i++) {
      if (this.pool[i].isActive()) active++;
    }
    while (active > nextCap) {
      let farIdx = -1;
      let farDistSq = -1;
      for (let i = 0; i < this.pool.length; i++) {
        const tv = this.pool[i];
        if (!tv.isActive() || tv.getState() === 'DYNAMIC_CRASHED') continue;
        const dx = tv.pose.x - this.lastFocusX;
        const dz = tv.pose.z - this.lastFocusZ;
        const dSq = dx * dx + dz * dz;
        if (dSq > farDistSq) {
          farDistSq = dSq;
          farIdx = i;
        }
      }
      if (farIdx < 0) break;
      this.pool[farIdx].recycleToPool();
      active--;
    }
    this.activeCount = active;
  }

  public getActiveCount(): number {
    return this.activeCount;
  }

  public getPool(): readonly TrafficVehicle[] {
    return this.pool;
  }

  public setNightFactor(nightFactor: number): void {
    const nf = Math.max(0, Math.min(1, nightFactor));
    this.currentNightFactor = nf;
    this.visualCache.setNightFactor(nf);
    this.headlightMat.opacity = nf > 0.08 ? Math.min(0.76, (nf - 0.08) * 0.88) : 0;
    this.headlightFlareMat.opacity = nf > 0.08 ? Math.min(0.84, (nf - 0.08) * 0.96) : 0;
  }

  /**
   * Returns live OBB obstacles for all active traffic cars (0 GC — reused internal array).
   */
  public getActiveObstacles(): readonly DynamicVehicleObstacle[] {
    return this.activeObstacles;
  }

  /**
   * Finds the closest hijackable active traffic vehicle within `maxDistMeters` of player (0 GC).
   */
  public findNearestHijackable(
    px: number,
    pz: number,
    maxDistMeters = 3.2
  ): TrafficVehicle | null {
    if (!this.enabled || this.disposed) return null;
    let best: TrafficVehicle | null = null;
    let bestDist = maxDistMeters;

    for (let i = 0; i < this.pool.length; i++) {
      const tv = this.pool[i];
      if (!tv.isActive()) continue;
      if (tv.getSpeedKmh() > 26) continue;

      const obs = tv.obstacle;
      const dx = px - obs.x;
      const dz = pz - obs.z;
      const cosY = Math.cos(obs.yaw);
      const sinY = Math.sin(obs.yaw);
      const localX = dx * cosY - dz * sinY;
      const localZ = dx * sinY + dz * cosY;
      const ex = Math.max(0, Math.abs(localX) - obs.halfWidth);
      const ez = Math.max(0, Math.abs(localZ) - obs.halfLength);
      const dist = Math.hypot(ex, ez);
      if (dist <= bestDist) {
        bestDist = dist;
        best = tv;
      }
    }
    return best;
  }

  /**
   * Seamlessly converts a pooled TrafficVehicle into a full physical RaycastCar managed by
   * VehicleManager at the exact same world pose, class, and paint color.
   */
  public hijackTrafficVehicle(trafficVehicle: TrafficVehicle): VehicleInstance | null {
    if (this.disposed || !trafficVehicle.isActive()) return null;

    const { x, y, z, yaw, vx, vz } = trafficVehicle.pose;
    const manifest = trafficVehicle.manifest;
    const paintHex = trafficVehicle.getPaintHex();

    trafficVehicle.recycleToPool();
    this.rebuildActiveObstacles();

    const instance = this.vehicleManager.createRaycastVehicle(manifest, {
      id: `hijacked_${manifest.id}_${++this.hijackCounter}`,
      paintHex,
      x,
      y: Math.max(0, y),
      z,
      yaw,
      enableSpotLights: false,
      startSleeping: false,
    });
    this.scene.add(instance.rig.root);

    if (instance.raycastCar) {
      const speed = Math.hypot(vx, vz);
      const damp = speed > 4 ? 4 / speed : 0.6;
      instance.raycastCar.chassisBody.velocity.set(vx * damp, 0, vz * damp);
      instance.raycastCar.syncVisuals(0);
    }
    return instance;
  }

  /**
   * Populates initial living traffic cleanly around the starting area on frame 1.
   */
  public seedInitialAround(
    focusX: number,
    focusZ: number,
    camFwdX: number,
    camFwdZ: number
  ): void {
    this.lastFocusX = focusX;
    this.lastFocusZ = focusZ;
    this.lastFwdX = camFwdX;
    this.lastFwdZ = camFwdZ;
    if (!this.enabled || this.disposed) return;

    const targetInitial = Math.max(8, Math.floor(this.poolSize * 0.85));
    let spawned = 0;
    let attempts = 0;
    const maxAttempts = targetInitial * 14;

    while (spawned < targetInitial && attempts < maxAttempts) {
      attempts++;
      if (this.trySpawnOneVehicle(focusX, focusZ, camFwdX, camFwdZ, true)) {
        spawned++;
      }
    }
    this.rebuildActiveObstacles();
  }

  /**
   * Main per-frame update loop. Strictly ZERO heap allocations.
   */
  public update(
    dt: number,
    focusX: number,
    focusZ: number,
    camFwdX: number,
    camFwdZ: number,
    context?: TrafficUpdateContext
  ): void {
    if (this.disposed) return;
    this.lastFocusX = focusX;
    this.lastFocusZ = focusZ;
    this.lastFwdX = camFwdX;
    this.lastFwdZ = camFwdZ;

    if (!this.enabled) return;

    this.frameCounter = (this.frameCounter + 1) | 0;

    // 1. Rebuild 18m Spatial Hash of ALL dynamic obstacles (traffic, player/parked cars, on-foot player, fallen props)
    this.rebuildSensorSpatialHash(context);

    // 2. Run Staggered GTA Driver AI (full-rate within 28m of player, staggered 1/3 ~20Hz beyond 28m)
    this.stepDriverAI(dt, focusX, focusZ);

    // 3. Step all active traffic vehicles + shadow LOD + panic brake effects + anti-deadlock recycle + headlight glow
    let liveCount = 0;
    let crashed = 0;
    this.activeObstacles.length = 0;

    const showHeadlightGlow = this.currentNightFactor > 0.08;
    let headlightDirty = false;

    for (let i = 0; i < this.pool.length; i++) {
      const tv = this.pool[i];
      if (!tv.isActive()) {
        if (showHeadlightGlow) {
          this.headlightMesh.setMatrixAt(i, this.hiddenMat);
          this.headlightFlareMesh.setMatrixAt(i * 2, this.hiddenMat);
          this.headlightFlareMesh.setMatrixAt(i * 2 + 1, this.hiddenMat);
          headlightDirty = true;
        }
        continue;
      }

      const keepAlive = tv.update(dt, focusX, focusZ);
      if (!keepAlive) {
        tv.recycleToPool();
        if (showHeadlightGlow) {
          this.headlightMesh.setMatrixAt(i, this.hiddenMat);
          this.headlightFlareMesh.setMatrixAt(i * 2, this.hiddenMat);
          this.headlightFlareMesh.setMatrixAt(i * 2 + 1, this.hiddenMat);
          headlightDirty = true;
        }
        continue;
      }

      const dx = tv.pose.x - focusX;
      const dz = tv.pose.z - focusZ;
      const distSq = dx * dx + dz * dz;

      // Despawn cleanly once beyond outer annulus radius
      if (distSq > this.despawnRadiusSq) {
        tv.recycleToPool();
        if (showHeadlightGlow) {
          this.headlightMesh.setMatrixAt(i, this.hiddenMat);
          this.headlightFlareMesh.setMatrixAt(i * 2, this.hiddenMat);
          this.headlightFlareMesh.setMatrixAt(i * 2 + 1, this.hiddenMat);
          headlightDirty = true;
        }
        continue;
      }

      // Anti-deadlock protection: recycle stuck (>25s) vehicles outside near forward view (>75m or behind camera)
      if (tv.getState() === 'CRUISING' && tv.ai.isStuckDeadlocked(DEADLOCK_RECYCLE_SEC)) {
        const behindCamera = dx * camFwdX + dz * camFwdZ < -6.0;
        if (distSq > DEADLOCK_SAFE_DIST_SQ || behindCamera) {
          tv.recycleToPool();
          if (showHeadlightGlow) {
            this.headlightMesh.setMatrixAt(i, this.hiddenMat);
            this.headlightFlareMesh.setMatrixAt(i * 2, this.hiddenMat);
            this.headlightFlareMesh.setMatrixAt(i * 2 + 1, this.hiddenMat);
            headlightDirty = true;
          }
          continue;
        }
      }

      // Panic-brake tire lockup smoke & short skidmarks (> 35 km/h)
      if (tv.shouldEmitPanicSkid(dt)) {
        this.emitTrafficPanicBrakeFX(tv);
      }

      liveCount++;
      if (tv.getState() === 'DYNAMIC_CRASHED') {
        crashed++;
      }
      this.activeObstacles.push(tv.obstacle);

      // Shadow LOD: only cast shadows within <75m desktop / <45m mobile
      tv.setShadowCast(distSq <= this.shadowLodRadiusSq);

      // Update shared 1-Draw-Call night asymmetric headlight asphalt beam + twin xenon optical flares
      if (showHeadlightGlow) {
        const yaw = tv.pose.yaw;
        const sinY = Math.sin(yaw);
        const cosY = Math.cos(yaw);
        const highBeam = tv.isHighBeamFlashing();
        const forwardOffset = tv.specs.halfLength + 7.2;
        const scaleBoost = highBeam ? 1.32 : 1.0;

        this.dummyEuler.set(0, yaw, 0);
        this.dummyQuat.setFromEuler(this.dummyEuler);

        // Asphalt dual-projector low-beam glow pool
        this.dummyPos.set(
          tv.pose.x + sinY * forwardOffset,
          tv.pose.y + 0.04,
          tv.pose.z + cosY * forwardOffset
        );
        this.dummyScale.set(scaleBoost, 1, scaleBoost);
        this.dummyMat.compose(this.dummyPos, this.dummyQuat, this.dummyScale);
        this.headlightMesh.setMatrixAt(i, this.dummyMat);

        // Left & right crisp optical headlight lens flares at front lamp housings
        const lampFwd = tv.specs.halfLength + 0.08;
        const lampLat = tv.specs.halfWidth * 0.68;
        const lampY = tv.pose.y + 0.68;
        const flareScale = highBeam ? 1.48 : 1.0;
        this.dummyScale.set(flareScale, flareScale, flareScale);

        // Right-side lamp (+local X = (cosY, 0, -sinY))
        this.dummyPos.set(
          tv.pose.x + sinY * lampFwd + cosY * lampLat,
          lampY,
          tv.pose.z + cosY * lampFwd - sinY * lampLat
        );
        this.dummyMat.compose(this.dummyPos, this.dummyQuat, this.dummyScale);
        this.headlightFlareMesh.setMatrixAt(i * 2, this.dummyMat);

        // Left-side lamp (-local X)
        this.dummyPos.set(
          tv.pose.x + sinY * lampFwd - cosY * lampLat,
          lampY,
          tv.pose.z + cosY * lampFwd + sinY * lampLat
        );
        this.dummyMat.compose(this.dummyPos, this.dummyQuat, this.dummyScale);
        this.headlightFlareMesh.setMatrixAt(i * 2 + 1, this.dummyMat);

        headlightDirty = true;
      }
    }

    this.activeCount = liveCount;
    this.crashedCount = crashed;

    const showHeadlightsNow = showHeadlightGlow && liveCount > 0;
    this.headlightMesh.visible = showHeadlightsNow;
    this.headlightFlareMesh.visible = showHeadlightsNow;
    if (headlightDirty && showHeadlightsNow) {
      this.headlightMesh.instanceMatrix.needsUpdate = true;
      this.headlightFlareMesh.instanceMatrix.needsUpdate = true;
    }

    // 4. Throttled (0.35s) annulus streaming replenishment (up to 2 spawns per tick, 0 pop-in)
    this.streamTimerSec += dt;
    if (this.streamTimerSec >= STREAM_INTERVAL_SEC) {
      this.streamTimerSec = 0;
      const deficit = this.maxActiveCap - this.activeCount;
      const toSpawn = Math.min(2, deficit);
      for (let s = 0; s < toSpawn; s++) {
        this.trySpawnOneVehicle(focusX, focusZ, camFwdX, camFwdZ, false);
      }
    }

    // 5. Update lightweight pooled VFX (0 Draw Calls when idle)
    if (this.activeSparkCount > 0) {
      this.updateCrashSparks(dt);
    }
    if (this.activeHornRingCount > 0) {
      this.updateHornRings(dt);
    }

    // 6. Update optional 1-Draw-Call AI Sensor Rays Debug overlay (skipped when OFF)
    if (this.aiRaysDebugVisible) {
      this.updateAiDebugRays(focusX, focusZ);
    }
  }

  /**
   * Rebuilds the 18m Spatial Hash for all 5 obstacle types with strictly 0 heap allocations.
   */
  private rebuildSensorSpatialHash(context?: TrafficUpdateContext): void {
    const sensor = this.sensorSystem;
    sensor.beginFrame();

    // 1) All active traffic vehicles (cruising, stopped, and DYNAMIC_CRASHED)
    for (let i = 0; i < this.pool.length; i++) {
      const tv = this.pool[i];
      if (!tv.isActive()) continue;
      const isCrashed = tv.getState() === 'DYNAMIC_CRASHED';
      sensor.addObstacle(
        tv.id,
        isCrashed ? 'traffic_crashed' : 'traffic',
        tv.pose.x,
        tv.pose.z,
        tv.pose.yaw,
        tv.pose.vx,
        tv.pose.vz,
        tv.specs.halfWidth,
        tv.specs.halfLength,
        !isCrashed && tv.follower.isInIntersectionSpan(),
        isCrashed ? -1 : tv.pose.activeStraightEdgeIndex,
        tv.poolIndex
      );
    }

    // 2) Player car & all visible fleet / parked / spawned cars (VehicleManager)
    const activePlayerId = context?.activePlayerVehicleId ?? null;
    const fleet = this.vehicleManager.vehicles;
    for (let i = 0; i < fleet.length; i++) {
      const v = fleet[i];
      if (!v.rig.root.visible) continue;
      const isPlayerCar = activePlayerId !== null && v.id === activePlayerId;
      sensor.addObstacle(
        v.id,
        isPlayerCar ? 'player_car' : 'parked_car',
        v.physics.getPositionX(),
        v.physics.getPositionZ(),
        v.physics.getYaw(),
        v.physics.getVelocityX(),
        v.physics.getVelocityZ(),
        v.specs.halfWidth,
        v.specs.halfLength,
        false,
        -1,
        -100 // Player always has junction priority!
      );
    }

    // 3) Player on foot stepping onto or crossing the carriageway
    if (
      context?.playerOnFoot &&
      context.playerX !== undefined &&
      context.playerZ !== undefined
    ) {
      sensor.addObstacle(
        'player_on_foot',
        'player_foot',
        context.playerX,
        context.playerZ,
        0,
        context.playerVx ?? 0,
        context.playerVz ?? 0,
        0.48,
        0.48,
        false,
        -1,
        -200
      );
    }

    // 4) Fallen destructible props lying across the road (streetlamps, traffic poles, benches)
    const props = this.fallenProps;
    for (let i = 0; i < props.length; i++) {
      const p = props[i];
      sensor.addObstacle(
        p.id,
        'fallen_prop',
        p.x,
        p.z,
        p.yaw,
        0,
        0,
        p.halfWidth,
        p.halfLength,
        false,
        -1,
        -50
      );
    }

    // 5) Step 24: Crossing pedestrians on crosswalks / roadways (zero-GC spatial injection)
    if (this.pedestrianSensorInjector) {
      this.pedestrianSensorInjector(sensor);
    }
  }

  /**
   * Steps all active CRUISING traffic drivers with staggered sensor scanning for stable 60 FPS.
   */
  private stepDriverAI(dt: number, focusX: number, focusZ: number): void {
    const bucketMod = this.frameCounter % 3;

    for (let i = 0; i < this.pool.length; i++) {
      const tv = this.pool[i];
      if (tv.getState() !== 'CRUISING') continue;

      // Emit any externally triggered horn (e.g., minor fender-bender bump reaction)
      const pendingExtHorn = tv.ai.consumePendingExternalHorn();
      if (pendingExtHorn) {
        this.emitHornSignal(tv, pendingExtHorn.urgency, pendingExtHorn.duration);
      }

      // Always step continuous timers (high-beam flash pulse, stuck timer, detour distance) at 60 FPS
      tv.ai.tickContinuous(
        dt,
        tv.pose.speedMs,
        tv.follower.getLateralOffset(),
        tv.pose.x,
        tv.pose.z,
        tv.pose.yaw
      );
      tv.accumulateAiDt(dt);

      const dx = tv.pose.x - focusX;
      const dz = tv.pose.z - focusZ;
      const nearPlayer = dx * dx + dz * dz <= NEAR_PLAYER_FULL_RATE_RADIUS_SQ;

      // Run full sensor & AI decision every frame within 28m of player, staggered 1/3 (~20Hz) farther away
      if (nearPlayer || i % 3 === bucketMod) {
        const aiDt = tv.consumeAiDt();

        // Feed live O(1) Step 23 traffic signal state before AI decision evaluation (0 GC)
        if (this.trafficLightSystem && tv.pose.activeStraightEdgeIndex >= 0 && !tv.follower.isInIntersectionSpan()) {
          const sig = this.trafficLightSystem.getSignalForEdgeIndex(
            tv.pose.activeStraightEdgeIndex,
            this.edgeSignalScratch
          );
          if (sig.state !== 'NONE' && Number.isFinite(tv.pose.distanceToStopLine)) {
            const frontStopDist = Math.max(0, tv.pose.distanceToStopLine - tv.specs.halfLength);
            tv.setTrafficLightConstraint(
              frontStopDist,
              sig.state === 'RED',
              sig.state,
              sig.isBrokenAllPoles
            );
          } else {
            tv.setTrafficLightConstraint(null, false, 'NONE', false);
          }
        } else {
          tv.setTrafficLightConstraint(null, false, 'NONE', false);
        }

        const query = tv.populateSensorQuery();
        const decision = tv.ai.evaluate(
          aiDt,
          tv.follower.getDesiredCruiseSpeedMs(),
          query,
          this.sensorSystem,
          this.collisionWorld,
          tv.follower.getLateralOffset()
        );
        tv.applyAIDecision(decision);

        if (decision.emitHorn) {
          this.emitHornSignal(tv, decision.hornUrgency, decision.hornDuration);
        }
      } else {
        // Keep high-beam flash & detour return synchronized between staggered ticks
        tv.setHighBeamFlash(tv.ai.decision.highBeamFlash01 > 0.5);
        tv.follower.setTargetLateralOffset(tv.ai.decision.targetLateralOffset);
        tv.follower.turnSignalOverride = tv.ai.decision.turnSignalOverride;
      }
    }
  }

  private emitHornSignal(
    tv: TrafficVehicle,
    urgency: 'polite' | 'angry',
    duration: number
  ): void {
    const evt = this.hornEventScratch;
    evt.vehicleId = tv.id;
    evt.x = tv.pose.x;
    evt.y = tv.pose.y + tv.specs.height * 0.65;
    evt.z = tv.pose.z;
    evt.pitchType = tv.hornPitchType;
    evt.duration = duration;
    evt.urgency = urgency;

    if (this.onTrafficHorn) {
      this.onTrafficHorn(evt);
    }
    for (let i = 0; i < this.hornListeners.length; i++) {
      this.hornListeners[i](evt);
    }
    if (this.incidentBus) {
      this.incidentBus.emitTrafficHorn(tv.pose.x, tv.pose.y, tv.pose.z, urgency);
    }

    if (this.showVisualHornCues) {
      this.spawnVisualHornRing(
        tv.pose.x + Math.sin(tv.pose.yaw) * (tv.specs.halfLength * 0.55),
        tv.pose.y + tv.specs.height + 0.35,
        tv.pose.z + Math.cos(tv.pose.yaw) * (tv.specs.halfLength * 0.55)
      );
    }
  }

  /**
   * Spawns a pooled expanding acoustic wave ring on the existing 1-Draw-Call horn InstancedMesh.
   * Reused cleanly by Player Horn in GameEngine at 0 additional Draw Calls!
   */
  public spawnVisualHornRing(x: number, y: number, z: number): void {
    if (this.disposed) return;
    let slot: VisualHornRing | null = null;
    for (let i = 0; i < MAX_HORN_RINGS; i++) {
      if (!this.hornRings[i].active) {
        slot = this.hornRings[i];
        break;
      }
    }
    if (!slot) {
      slot = this.hornRings[0];
    }
    slot.active = true;
    slot.age = 0;
    slot.duration = 0.45;
    slot.x = x;
    slot.y = y;
    slot.z = z;
    this.activeHornRingCount = Math.max(1, this.activeHornRingCount + 1);
    this.hornRingMesh.visible = true;
  }

  private updateHornRings(dt: number): void {
    let alive = 0;
    for (let i = 0; i < MAX_HORN_RINGS; i++) {
      const r = this.hornRings[i];
      if (!r.active) {
        this.hornRingMesh.setMatrixAt(i, this.hiddenMat);
        continue;
      }
      r.age += dt;
      if (r.age >= r.duration) {
        r.active = false;
        this.hornRingMesh.setMatrixAt(i, this.hiddenMat);
        continue;
      }
      alive++;
      const t = r.age / r.duration;
      const easeOut = 1 - (1 - t) * (1 - t);
      const scale = 0.65 + easeOut * 2.85;
      this.dummyPos.set(r.x, r.y + easeOut * 0.45, r.z);
      this.dummyQuat.identity();
      this.dummyScale.set(scale, 1, scale);
      this.dummyMat.compose(this.dummyPos, this.dummyQuat, this.dummyScale);
      this.hornRingMesh.setMatrixAt(i, this.dummyMat);
    }
    this.activeHornRingCount = alive;
    this.hornRingMesh.visible = alive > 0 && this.showVisualHornCues;
    if (alive > 0) {
      this.hornRingMesh.instanceMatrix.needsUpdate = true;
    }
  }

  private emitTrafficPanicBrakeFX(tv: TrafficVehicle): void {
    if (!this.skidmarkSystem && !this.tireSmokeSystem) return;

    const p = tv.pose;
    const sinY = Math.sin(p.yaw);
    const cosY = Math.cos(p.yaw);
    const leftX = cosY;
    const leftZ = -sinY;
    const rearZ = tv.specs.rearAxleZ;
    const halfTrack = tv.specs.rearTrackWidth * 0.5;
    const markLen = Math.min(1.6, Math.max(0.35, p.speedMs * 0.08));

    for (let side = -1; side <= 1; side += 2) {
      const wx = p.x + sinY * rearZ + leftX * (halfTrack * side);
      const wz = p.z + cosY * rearZ + leftZ * (halfTrack * side);

      if (this.skidmarkSystem) {
        this.skidmarkSystem.emitShortSkidMark(
          wx - sinY * markLen,
          p.y,
          wz - cosY * markLen,
          wx,
          p.y,
          wz,
          0.22,
          0.48
        );
      }
      if (this.tireSmokeSystem) {
        this.tireSmokeSystem.emitBrakePuff(wx, p.y, wz, p.vx, p.vz, 0.58);
      }
    }
  }

  /**
   * Packs 3-zone forward AI sensor rays for nearby active traffic cars into ONE
   * THREE.LineSegments draw call (strictly 0 heap allocations).
   */
  private updateAiDebugRays(focusX: number, focusZ: number): void {
    const maxDistSq = 125 * 125;
    let vIdx = 0;

    for (let i = 0; i < this.pool.length; i++) {
      const tv = this.pool[i];
      if (tv.getState() !== 'CRUISING') continue;

      const dx = tv.pose.x - focusX;
      const dz = tv.pose.z - focusZ;
      if (dx * dx + dz * dz > maxDistSq) continue;

      const p = tv.pose;
      const s = tv.ai.lastSensor;
      const sinY = Math.sin(p.yaw);
      const cosY = Math.cos(p.yaw);
      const leftX = cosY;
      const leftZ = -sinY;

      const rayY = p.y + 0.72;
      const startX = p.x + sinY * tv.specs.halfLength;
      const startZ = p.z + cosY * tv.specs.halfLength;
      const rayLen = s.hasObstacle ? Math.min(s.lookAheadMeters, s.gapMeters + 0.4) : s.lookAheadMeters;

      getAiRayColorRgb(tv.ai.state, this.rayColorScratch);
      const r = this.rayColorScratch.r;
      const g = this.rayColorScratch.g;
      const b = this.rayColorScratch.b;

      // 3 fan rays: center, left lane edge, right lane edge
      for (let ray = 0; ray < RAYS_PER_VEHICLE; ray++) {
        const latOffset =
          ray === 0 ? 0 : ray === 1 ? tv.specs.halfWidth * 0.85 : -tv.specs.halfWidth * 0.85;
        const spreadAngle = ray === 0 ? 0 : ray === 1 ? 0.055 : -0.055;
        const rSin = Math.sin(p.yaw + spreadAngle);
        const rCos = Math.cos(p.yaw + spreadAngle);

        const ox = startX + leftX * latOffset;
        const oz = startZ + leftZ * latOffset;
        const ex = ox + rSin * rayLen;
        const ez = oz + rCos * rayLen;

        const base = vIdx * 3;
        this.aiRaysPosData[base] = ox;
        this.aiRaysPosData[base + 1] = rayY;
        this.aiRaysPosData[base + 2] = oz;
        this.aiRaysPosData[base + 3] = ex;
        this.aiRaysPosData[base + 4] = rayY;
        this.aiRaysPosData[base + 5] = ez;

        this.aiRaysColorData[base] = r;
        this.aiRaysColorData[base + 1] = g;
        this.aiRaysColorData[base + 2] = b;
        this.aiRaysColorData[base + 3] = r;
        this.aiRaysColorData[base + 4] = g;
        this.aiRaysColorData[base + 5] = b;
        vIdx += 2;
      }
    }

    // Append Step 23 colored asphalt stop-line bars for nearby signalized intersections in the SAME 1 Draw Call!
    if (this.trafficLightSystem) {
      const segments = this.trafficLightSystem.stopLineDebugSegments;
      const maxVerts = this.aiRaysPosData.length / 3;
      const stopLineDistSq = 115 * 115;
      let barsDrawn = 0;

      for (let i = 0; i < segments.length && barsDrawn < MAX_DEBUG_STOPLINE_BARS; i++) {
        if (vIdx + 2 > maxVerts) break;
        const seg = segments[i];
        const sdx = seg.x - focusX;
        const sdz = seg.z - focusZ;
        if (sdx * sdx + sdz * sdz > stopLineDistSq) continue;

        const inter = this.trafficLightSystem.intersections[seg.intersectionIndex];
        const totalPoles =
          seg.axis === 'NS' ? inter.nsPoleIndices.length : inter.ewPoleIndices.length;
        const brokenPoles = seg.axis === 'NS' ? inter.nsBrokenCount : inter.ewBrokenCount;
        const allBroken = totalPoles > 0 && brokenPoles >= totalPoles;

        let sr = 0.55;
        let sg = 0.58;
        let sb = 0.65;
        if (!allBroken) {
          const color = this.trafficLightSystem.getAxisSignalForIntersection(
            seg.intersectionIndex,
            seg.axis
          );
          if (color === 'GREEN') {
            sr = 0.14;
            sg = 0.98;
            sb = 0.45;
          } else if (color === 'YELLOW') {
            sr = 1.0;
            sg = 0.78;
            sb = 0.12;
          } else if (color === 'RED') {
            sr = 1.0;
            sg = 0.18;
            sb = 0.16;
          }
        }

        // Perpendicular horizontal bar across the lane right at the stop line on the asphalt
        const perpX = seg.dirZ;
        const perpZ = -seg.dirX;
        const hw = seg.halfWidth;
        const lineY = 0.085;

        const base = vIdx * 3;
        this.aiRaysPosData[base] = seg.x - perpX * hw;
        this.aiRaysPosData[base + 1] = lineY;
        this.aiRaysPosData[base + 2] = seg.z - perpZ * hw;
        this.aiRaysPosData[base + 3] = seg.x + perpX * hw;
        this.aiRaysPosData[base + 4] = lineY;
        this.aiRaysPosData[base + 5] = seg.z + perpZ * hw;

        this.aiRaysColorData[base] = sr;
        this.aiRaysColorData[base + 1] = sg;
        this.aiRaysColorData[base + 2] = sb;
        this.aiRaysColorData[base + 3] = sr;
        this.aiRaysColorData[base + 4] = sg;
        this.aiRaysColorData[base + 5] = sb;
        vIdx += 2;
        barsDrawn++;
      }
    }

    this.aiRaysGeo.setDrawRange(0, vIdx);
    (this.aiRaysGeo.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    (this.aiRaysGeo.attributes.color as THREE.BufferAttribute).needsUpdate = true;
    this.aiRaysLines.visible = this.aiRaysDebugVisible && vIdx > 0;
  }

  private trySpawnOneVehicle(
    focusX: number,
    focusZ: number,
    camFwdX: number,
    camFwdZ: number,
    isInitialSeed: boolean
  ): boolean {
    const edges = this.graphIndex.spawnEdges;
    if (edges.length === 0) return false;

    const minR = isInitialSeed ? 36 : this.minSpawnRadius;
    const minRSq = minR * minR;
    const maxRSq = this.maxSpawnRadius * this.maxSpawnRadius;

    for (let attempt = 0; attempt < 16; attempt++) {
      const edgeIdx = Math.floor(this.nextRand() * edges.length) % edges.length;
      const edge = edges[edgeIdx];

      const frac = 0.15 + this.nextRand() * 0.65;
      const sx = edge.fromNode.x + (edge.toNode.x - edge.fromNode.x) * frac;
      const sz = edge.fromNode.z + (edge.toNode.z - edge.fromNode.z) * frac;

      const dx = sx - focusX;
      const dz = sz - focusZ;
      const distSq = dx * dx + dz * dz;
      if (distSq < minRSq || distSq > maxRSq) continue;

      if (
        !isInitialSeed &&
        isSpawnPointInForwardAntiPopCone(
          focusX,
          focusZ,
          camFwdX,
          camFwdZ,
          sx,
          sz,
          this.forwardAntiPopRadius
        )
      ) {
        continue;
      }

      if (!this.hasSpawnClearance(sx, sz)) continue;

      const slot = this.pickIdleSlotForZone(edge.zone);
      if (!slot) return false;

      const palette = CITY_PAINTS_BY_CLASS[slot.vehicleClass];
      const paintHex = palette[Math.floor(this.nextRand() * palette.length) % palette.length];
      const driverFactor = 0.88 + this.nextRand() * 0.24;

      if (slot.spawnOnEdge(edge.index, frac, paintHex, driverFactor)) {
        this.activeCount++;
        return true;
      }
    }
    return false;
  }

  private hasSpawnClearance(sx: number, sz: number): boolean {
    for (let i = 0; i < this.pool.length; i++) {
      const tv = this.pool[i];
      if (!tv.isActive()) continue;
      const dx = tv.pose.x - sx;
      const dz = tv.pose.z - sz;
      if (dx * dx + dz * dz < SPAWN_CLEARANCE_SQ) return false;
    }

    const fleet = this.vehicleManager.vehicles;
    for (let i = 0; i < fleet.length; i++) {
      const v = fleet[i];
      if (!v.rig.root.visible) continue;
      const dx = v.physics.getPositionX() - sx;
      const dz = v.physics.getPositionZ() - sz;
      if (dx * dx + dz * dz < SPAWN_CLEARANCE_SQ) return false;
    }

    return true;
  }

  private pickIdleSlotForZone(zone: TrafficRoadZone): TrafficVehicle | null {
    const start = Math.floor(this.nextRand() * this.pool.length) % this.pool.length;
    let fallback: TrafficVehicle | null = null;

    for (let offset = 0; offset < this.pool.length; offset++) {
      const tv = this.pool[(start + offset) % this.pool.length];
      if (tv.getState() !== 'POOLED') continue;
      if (!fallback) fallback = tv;

      const cls = tv.vehicleClass;
      if (zone === 'highway' || zone === 'downtown' || zone === 'waterfront') {
        if (cls === 'sedan' || cls === 'sports' || cls === 'taxi' || cls === 'supercar') {
          return tv;
        }
      } else {
        if (cls === 'sedan' || cls === 'suv' || cls === 'van' || cls === 'taxi') {
          return tv;
        }
      }
    }
    return fallback;
  }

  private rebuildActiveObstacles(): void {
    this.activeObstacles.length = 0;
    let live = 0;
    let crashed = 0;
    for (let i = 0; i < this.pool.length; i++) {
      const tv = this.pool[i];
      if (!tv.isActive()) continue;
      live++;
      if (tv.getState() === 'DYNAMIC_CRASHED') crashed++;
      this.activeObstacles.push(tv.obstacle);
    }
    this.activeCount = live;
    this.crashedCount = crashed;
  }

  private readonly handleTrafficCrash = (
    vehicle: TrafficVehicle,
    event: VehicleImpactEvent
  ): void => {
    if (this.incidentBus) {
      this.incidentBus.emitVehicleCrash(
        event.contactX,
        event.contactY,
        event.contactZ,
        Math.min(1, event.impactVelocity / 22),
        event.impactVelocity,
        true,
        vehicle.id,
        ''
      );
    }
    let emitted = 0;
    for (let i = 0; i < MAX_SPARK_PARTICLES && emitted < 14; i++) {
      const sp = this.sparks[i];
      if (sp.active) continue;
      sp.active = true;
      sp.age = 0;
      sp.life = 0.28 + this.nextRand() * 0.3;
      sp.x = event.contactX + (this.nextRand() - 0.5) * 0.35;
      sp.y = Math.max(0.25, event.contactY + (this.nextRand() - 0.5) * 0.25);
      sp.z = event.contactZ + (this.nextRand() - 0.5) * 0.35;
      const spread = 3.5 + this.nextRand() * 6.5;
      const angle = this.nextRand() * Math.PI * 2;
      sp.vx = Math.cos(angle) * spread + event.normalX * 2.5;
      sp.vy = 2.2 + this.nextRand() * 4.2;
      sp.vz = Math.sin(angle) * spread + event.normalZ * 2.5;
      this.activeSparkCount++;
      emitted++;
    }
    if (this.activeSparkCount > 0) {
      this.sparkMesh.visible = true;
    }
  };

  private updateCrashSparks(dt: number): void {
    let alive = 0;
    for (let i = 0; i < MAX_SPARK_PARTICLES; i++) {
      const sp = this.sparks[i];
      if (!sp.active) {
        this.sparkMesh.setMatrixAt(i, this.hiddenMat);
        continue;
      }
      sp.age += dt;
      if (sp.age >= sp.life) {
        sp.active = false;
        this.sparkMesh.setMatrixAt(i, this.hiddenMat);
        continue;
      }
      alive++;
      sp.vy -= 14.0 * dt;
      sp.x += sp.vx * dt;
      sp.y = Math.max(0.05, sp.y + sp.vy * dt);
      sp.z += sp.vz * dt;
      const fade = 1 - sp.age / sp.life;
      this.dummyPos.set(sp.x, sp.y, sp.z);
      this.dummyEuler.set(0, Math.atan2(sp.vx, sp.vz), 0);
      this.dummyQuat.setFromEuler(this.dummyEuler);
      this.dummyScale.set(fade, fade, fade * 1.4);
      this.dummyMat.compose(this.dummyPos, this.dummyQuat, this.dummyScale);
      this.sparkMesh.setMatrixAt(i, this.dummyMat);
    }
    this.activeSparkCount = alive;
    this.sparkMesh.visible = alive > 0;
    if (alive > 0) {
      this.sparkMesh.instanceMatrix.needsUpdate = true;
    }
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.enabled = false;
    this.onTrafficHorn = null;
    this.hornListeners.length = 0;

    for (let i = 0; i < this.pool.length; i++) {
      this.pool[i].dispose();
    }
    this.pool.length = 0;
    this.activeObstacles.length = 0;

    this.headlightGeo.dispose();
    this.headlightMat.dispose();
    this.headlightTex?.dispose();
    this.headlightFlareGeo.dispose();
    this.headlightFlareMat.dispose();
    this.headlightFlareTex?.dispose();
    this.sparkGeo.dispose();
    this.sparkMat.dispose();
    this.hornRingGeo.dispose();
    this.hornRingMat.dispose();
    this.aiRaysGeo.dispose();
    this.aiRaysMat.dispose();
    this.visualCache.dispose();

    this.scene.remove(this.root);
  }
}
