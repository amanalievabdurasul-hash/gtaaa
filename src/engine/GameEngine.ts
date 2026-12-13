import * as THREE from 'three';
import { CameraManager } from '../camera/CameraManager';
import type { VehicleCameraModeDef, VehicleCameraModeId } from '../camera/cameraMath';
import { MenuCamera } from '../camera/MenuCamera';
import { PlayerCamera } from '../camera/PlayerCamera';
import { VehicleCamera } from '../camera/VehicleCamera';
import {
  type GraphicsPresetId,
  type GraphicsSettingsConfig,
  buildPresetGraphicsSettings,
  clearStoredGraphicsSettings,
  loadStoredGraphicsSettings,
  probeDeviceHardware,
  recommendGraphicsPreset,
  saveStoredGraphicsSettings,
} from '../settings/GraphicsSettings';
import { DebugCamera } from './DebugCamera';
import {
  HUD_UPDATE_INTERVAL_MS,
  MetricsSampler,
  PerformanceStats,
  clampDeltaTime,
} from './engineMath';
import { InputManager } from './InputManager';
import { PostProcessing } from './PostProcessing';
import { NavigationGraph, type NavigationGraphStats } from '../ai/NavigationGraph';
import { CityIncidentBus } from '../gameplay/CityIncidentBus';
import {
  VehicleInteraction,
  type VehicleInteractionUiState,
} from '../gameplay/VehicleInteraction';
import { CollisionWorld, type GroundHeightResult } from '../physics/CollisionWorld';
import { DestructibleManager } from '../physics/DestructibleManager';
import { PhysicsWorld } from '../physics/PhysicsWorld';
import { WaterPhysics } from '../physics/WaterPhysics';
import { PlayerController } from '../player/PlayerController';
import { PlayerModel } from '../player/PlayerModel';
import {
  type DynamicVehicleObstacle,
  computePlayerSpawnBesideCar,
} from '../player/playerMath';
import { TrafficLightSystem } from '../traffic/TrafficLightSystem';
import { TrafficLightVisuals } from '../traffic/TrafficLightVisuals';
import { TrafficManager, type TrafficStatsSnapshot } from '../traffic/TrafficManager';
import {
  PedestrianManager,
  type PedestrianFrameInput,
} from '../pedestrians/PedestrianManager';
import { CityBuilder } from '../world/CityBuilder';
import { CityData, DEFAULT_CITY_SEED, generateCityLayout } from '../world/CityLayout';
import { CityPropsBuilder } from '../world/CityPropsBuilder';
import { CollisionDebugView } from '../world/CollisionDebugView';
import { DayNightCycle, type DayNightUIState } from '../world/DayNightCycle';
import {
  DEFAULT_START_HOUR,
  type TimePresetDef,
  type TimePresetId,
} from '../world/dayNightMath';
import { EnvironmentSystem } from '../world/EnvironmentSystem';
import { GraphDebugView } from '../world/GraphDebugView';
import { StuntRampBuilder } from '../world/StuntRampBuilder';
import {
  type ParkingSpot,
  generateParkingSpots,
} from '../world/ParkingSpotGenerator';
import { CoastalBirds } from '../world/CoastalBirds';
import { WaterfrontBuilder } from '../world/WaterfrontBuilder';
import { generateWaterfrontLayout } from '../world/WaterfrontLayout';
import type { WaterQueryResult } from '../world/waterMath';
import { WaterSystem } from '../world/WaterSystem';
import { WaterVFX } from '../world/WaterVFX';
import {
  AudioManager,
  type AudioManagerFrameInput,
  type AudioUIState,
} from '../audio/AudioManager';
import { clearStoredAudioSettings } from '../audio/audioMath';
import { ParkedVehicleManager } from '../vehicles/ParkedVehicleManager';
import { SkidmarkSystem } from '../vehicles/SkidmarkSystem';
import { TireSmokeSystem } from '../vehicles/TireSmokeSystem';
import type { AssetLoadingProgress } from '../vehicles/VehicleAssetLoader';
import {
  type VehicleClassId,
  VEHICLE_CLASS_ORDER,
} from '../vehicles/VehicleCatalog';
import {
  type VehiclePhysicsConfig,
  type VehiclePresetId,
  clearTuningStorage,
  cloneVehicleConfig,
  loadTuningFromStorage,
} from '../vehicles/VehicleConfig';
import {
  VehicleInstance,
  VehicleManager,
  type VehiclePhysicsLike,
  type VehicleRigLike,
} from '../vehicles/VehicleFactory';
import {
  VEHICLE_MANIFEST,
  getManifestForClass,
} from '../vehicles/VehicleManifest';
import { VehicleMaterials } from '../vehicles/VehicleMaterials';
import { VehicleSpawner } from '../vehicles/VehicleSpawner';
import {
  type VehicleControlInput,
  type VehicleTelemetry,
  type VehicleTelemetrySnapshot,
} from '../vehicles/VehiclePhysics';
import {
  computeShowcaseCameraPose,
  findNearestStraightRoadPose,
  selectShowcaseSpawnPose,
} from '../vehicles/vehicleMath';
import {
  type DistrictInfo,
  GPSPathfinder,
  GPS_OFF_ROUTE_REROUTE_M,
  type GPSProgressResult,
  type GPSRoute,
  classifyDistrictAt,
} from '../navigation/GPSPathfinder';
import { MinimapBaker } from '../ui/hud/MinimapBaker';
import { PoliceManager } from '../police/PoliceManager';
import {
  WantedSystem,
  type WantedLevel,
  type WantedPhase,
} from '../police/WantedSystem';
import {
  type RadarPoliceBlip,
  type RadarRenderFrame,
  RadarRenderer,
  type RadarVehicleBlip,
} from '../ui/hud/RadarRenderer';
import type { FullMapSnapshot } from '../ui/hud/FullMapModal';

export type GameMode = 'onfoot' | 'drive' | 'freecam';
export type AppPhase = 'LOADING' | 'MAIN_MENU' | 'PLAYING' | 'PAUSED';
export type CityTeleportId = 'downtown' | 'waterfront' | 'park' | 'highway';

export interface CarTestUIState {
  vehicleId: string;
  vehicleType: VehicleClassId;
  vehicleName: string;
  paintName: string;
  paintCssHex: string;
  headlightsManual: boolean;
  hazard: boolean;
}

export interface DriveTelemetryUIState {
  speedKmh: number;
  gearLabel: string;
  rpm: number;
  isBraking: boolean;
  isReversing: boolean;
  isDrifting: boolean;
  slipIntensity: number;
}

export interface GarageUIState {
  activeVehicleCount: number;
  maxVehicleBudget: number;
  manualSpawnCount: number;
  maxManualSpawn: number;
  canRepaintCurrent: boolean;
  currentVehicleLabel: string | null;
  canFlipCurrent: boolean;
}

export interface HudStatusUIState {
  vehicleHealth01: number;
  isSprinting: boolean;
}

export interface PoliceUIState {
  wantedLevel: WantedLevel;
  phase: WantedPhase;
  evasionProgress01: number;
  arrestProgress01: number;
  copsActive: number;
  copsMax: number;
  playerSirenOn: boolean;
}

export interface GameEngineCallbacks {
  onStatsUpdate?: (stats: PerformanceStats) => void;
  onDriveTelemetry?: (telemetry: DriveTelemetryUIState) => void;
  /** High-frequency imperative callback (0 React setState) for speedometer DOM refs. */
  onSpeedometerFrame?: (
    speedKmh: number,
    rpm01: number,
    gearLabel: string,
    isDrifting: boolean,
    isReversing: boolean
  ) => void;
  onGameModeChange?: (mode: GameMode) => void;
  onVehicleCameraModeChange?: (mode: VehicleCameraModeDef) => void;
  onInteractionChange?: (state: VehicleInteractionUiState) => void;
  onCarTestStateChange?: (state: CarTestUIState) => void;
  onAssetLoadingProgress?: (progress: AssetLoadingProgress) => void;
  onUnderwaterChange?: (underwater: boolean) => void;
  onSwimmingChange?: (swimming: boolean) => void;
  onAudioStateChange?: (state: AudioUIState) => void;
  onDistrictChange?: (district: DistrictInfo) => void;
  onGpsStateChange?: (active: boolean, distanceMeters: number | null) => void;
  onGpsArrival?: () => void;
  onHudStatusChange?: (status: HudStatusUIState) => void;
  onPoliceStateChange?: (state: PoliceUIState) => void;
  onPoliceEvaded?: (clearedFromLevel: WantedLevel) => void;
  onPoliceSirenToggled?: (active: boolean) => void;
  onLoadProgress?: (percent: number, stageLabel: string) => void;
  onGraphicsSettingsChange?: (settings: GraphicsSettingsConfig) => void;
  onAppPhaseChange?: (phase: AppPhase) => void;
  onContextLost?: () => void;
  onContextRestored?: () => void;
}

const DRIVE_TELEMETRY_INTERVAL_MS = 80; // ~12.5 Hz (strictly within 10-15 Hz budget)

export function detectTouchDevice(): boolean {
  if (typeof window === 'undefined') return false;
  const coarsePointer =
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(pointer: coarse)').matches;
  const touchPoints =
    typeof navigator !== 'undefined' && (navigator.maxTouchPoints ?? 0) > 0;
  return coarsePointer || touchPoints;
}

function detectMobilePerformanceProfile(): boolean {
  if (typeof window === 'undefined') return false;
  const touchDevice = detectTouchDevice();
  const mobileUa =
    typeof navigator !== 'undefined' &&
    /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);
  const compactViewport = Math.min(window.innerWidth, window.innerHeight) <= 900;
  return mobileUa || (touchDevice && compactViewport);
}

function detectSoftwareWebGL(): boolean {
  try {
    const probeCanvas = document.createElement('canvas');
    const gl = probeCanvas.getContext('webgl2') || probeCanvas.getContext('webgl');
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param) ?? '');
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
  } catch {
    return true;
  }
}

function parseVehicleClassParam(raw: string | null): VehicleClassId | null {
  if (!raw) return null;
  const lower = raw.toLowerCase();
  if (lower === 'police') return 'police';
  for (const id of VEHICLE_CLASS_ORDER) {
    if (id === lower) return id;
  }
  return null;
}

/**
 * Freezes local & world transform matrices on immutable static city geometry subtrees
 * so Three.js skips traversing and multiplying hundreds of static matrices every frame.
 */
function freezeStaticSubtree(root: THREE.Object3D): void {
  root.updateMatrixWorld(true);
  root.traverse((obj) => {
    obj.matrixAutoUpdate = false;
  });
}

/**
 * Core 3D GameEngine running completely outside React state.
 * Owns WebGLRenderer, Scene, InputManager, 5-class VehicleManager fleet,
 * On-Foot PlayerController/PlayerModel, VehicleInteraction FSM, CameraManager, and the render loop.
 */
export class GameEngine {
  private readonly container: HTMLElement;
  private readonly callbacks: GameEngineCallbacks;
  private readonly isSoftwareGl: boolean;
  private readonly isMobileProfile: boolean;

  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  public environmentSystem!: EnvironmentSystem;
  public postProcessing!: PostProcessing;
  public dayNightCycle!: DayNightCycle;
  public readonly inputManager: InputManager;
  public cityData!: CityData;
  public navigationGraph!: NavigationGraph;
  public collisionWorld!: CollisionWorld;
  public physicsWorld!: PhysicsWorld;
  private debugCamera!: DebugCamera;
  public playerCamera!: PlayerCamera;
  public vehicleCamera!: VehicleCamera;
  public menuCamera!: MenuCamera;
  public cameraManager!: CameraManager;
  private cityBuilder!: CityBuilder;
  public waterSystem!: WaterSystem;
  public waterVFX!: WaterVFX;
  public waterPhysics!: WaterPhysics;
  public waterfrontBuilder!: WaterfrontBuilder;
  public coastalBirds!: CoastalBirds;
  public cityPropsBuilder!: CityPropsBuilder;
  public stuntRamp!: StuntRampBuilder;
  private graphDebugView!: GraphDebugView;
  private collisionDebugView!: CollisionDebugView;
  public vehicleMaterials!: VehicleMaterials;
  public vehicleManager!: VehicleManager;
  public parkingSpots: ParkingSpot[] = [];
  public parkedVehicleManager!: ParkedVehicleManager;
  public vehicleSpawner!: VehicleSpawner;
  public trafficManager!: TrafficManager;
  public trafficLightSystem!: TrafficLightSystem;
  public trafficLightVisuals!: TrafficLightVisuals;
  public destructibleManager!: DestructibleManager;
  public incidentBus!: CityIncidentBus;
  public audioManager!: AudioManager;
  public pedestrianManager!: PedestrianManager;
  public playerCar!: VehicleRigLike;
  public vehiclePhysics!: VehiclePhysicsLike;
  public playerModel!: PlayerModel;
  public playerController!: PlayerController;
  public vehicleInteraction!: VehicleInteraction;
  public skidmarkSystem!: SkidmarkSystem;
  public tireSmokeSystem!: TireSmokeSystem;
  public minimapBaker!: MinimapBaker;
  public gpsPathfinder!: GPSPathfinder;
  public radarRenderer!: RadarRenderer;
  public wantedSystem!: WantedSystem;
  public policeManager!: PoliceManager;
  private readonly metricsSampler: MetricsSampler;
  private readonly combinedObstaclesScratch: DynamicVehicleObstacle[] = [];
  private readonly pedFrameScratch: PedestrianFrameInput = {
    dt: 0,
    focusX: 0,
    focusZ: 0,
    camFwdX: 0,
    camFwdZ: 1,
    playerX: 0,
    playerZ: 0,
    playerInVehicle: false,
  };

  private gameMode: GameMode = 'onfoot';
  private lastPlayMode: 'onfoot' | 'drive' = 'onfoot';
  private appPhase: AppPhase = 'LOADING';
  private isSimulationPaused = false;
  private resumeFirstFrameCap = false;
  private initialized = false;
  private readonly autoStartRequested: boolean;
  private readonly recommendedGraphicsPreset: GraphicsPresetId;
  private graphicsSettings: GraphicsSettingsConfig;
  private particleScale = 1;
  private smokeThrottleAccum = 0;
  private activePresetId: VehiclePresetId = 'gta_balanced';
  private lastEmittedCarVehicleId = '';
  private telemetryElapsedMs = 0;
  private hasEmittedInitialTelemetry = false;
  private isCameraUnderwater = false;
  private lastEmittedSwimming = false;
  private playerHornCooldown = 0;
  private wasHornPressedLastFrame = false;
  private impactFlash01 = 0;
  private savedFogDensity = 0.00072;
  private savedSceneBackground: THREE.Color | THREE.Texture | null = null;
  private safeDowntownSpawn = { x: 0, y: 0.16, z: 0, yaw: 0 };
  private lastEmittedPoliceKey = '';
  private policeSirenYieldAccumSec = 0;
  private readonly menuFocusScratch = new THREE.Vector3();

  // Step 27: Rotating Radar, GPS A* Navigation & District state (zero GC scratch pools)
  private radarExpanded = false;
  private radarMobileLayout = false;
  private activeGpsRoute: GPSRoute | null = null;
  private lastGpsRerouteAtSec = -10;
  private gpsElapsedSec = 0;
  private navHudElapsedMs = 0;
  private lastEmittedGpsDistRounded = -1;
  private currentDistrict: DistrictInfo = {
    id: 'downtown',
    name: 'DOWNTOWN',
    subtitle: 'Деловой центр',
  };
  private lastEmittedVehicleHealthPct = 100;
  private lastEmittedSprinting = false;
  private readonly gpsProgressScratch: GPSProgressResult = {
    remainingMeters: 0,
    offRouteMeters: 0,
    arrived: false,
    closestSegmentIndex: 0,
  };
  private readonly personalBlipsScratch: RadarVehicleBlip[] = Array.from({ length: 3 }, () => ({
    x: 0,
    z: 0,
    yaw: 0,
    isHazard: false,
  }));
  private readonly trafficBlipsScratch: RadarVehicleBlip[] = Array.from({ length: 32 }, () => ({
    x: 0,
    z: 0,
    yaw: 0,
    isHazard: false,
  }));
  private readonly parkedBlipsScratch: RadarVehicleBlip[] = Array.from({ length: 16 }, () => ({
    x: 0,
    z: 0,
    yaw: 0,
    isHazard: false,
  }));
  private readonly radarFrameScratch: RadarRenderFrame = {
    dt: 0,
    playerX: 0,
    playerZ: 0,
    playerYaw: 0,
    camFwdX: 0,
    camFwdZ: -1,
    isDriving: false,
    speedKmh: 0,
    expanded: false,
    isMobileCompact: false,
    gpsRoute: null,
    personalVehicles: [],
    personalVehicleCount: 0,
    trafficVehicles: [],
    trafficVehicleCount: 0,
    parkedVehicles: [],
    parkedVehicleCount: 0,
  };

  // Pre-allocated zero-GC scratch struct for modular Step 26 AudioManager
  private readonly audioFrameScratch: AudioManagerFrameInput = {
    dt: 0,
    listenerX: 0,
    listenerY: 2,
    listenerZ: 0,
    camRightX: 1,
    camRightZ: 0,
    waterLineZ: 0,
    nightFactor: 0,
    inDowntown: false,
    inPark: false,
    isUnderwater: false,
    isDriving: false,
    isOnFoot: true,
    interactionState: 'ON_FOOT',
    enterSubPhase: 'approach',
    exitSubPhase: 'open_door',
    playerX: 0,
    playerZ: 0,
    playerSpeedMs: 0,
    playerVelocityY: 0,
    playerGrounded: true,
    playerSprinting: false,
    playerSwimming: false,
    playerBailingOut: false,
    playerStridePhase: 0,
    playerSwimPhase: 0,
    playerSurface: 'sidewalk',
    vehicleX: 0,
    vehicleZ: 0,
    vehicleEngineRunning: false,
    vehicleClass: 'sports',
    vehicleId: '',
    speedKmh: 0,
    rpm01: 0.14,
    throttle: 0,
    gearLabel: 'N',
    isReversing: false,
    isDrifting: false,
    isBurnout: false,
    slipIntensity: 0,
    slipAngleRad: 0,
    vehicleSurface: 'road',
    vehicleInShallowWater: false,
    vehicleHornActive: false,
  };
  private readonly camRightScratch = new THREE.Vector3(1, 0, 0);

  // Pre-allocated scratch buffers (strictly 0 GC in hot render/physics loop)
  private readonly groundScratch: GroundHeightResult = { height: 0, surface: 'road' };
  private readonly trafficContextScratch: {
    activePlayerVehicleId: string | null;
    playerOnFoot: boolean;
    playerX: number;
    playerZ: number;
    playerVx: number;
    playerVz: number;
  } = {
    activePlayerVehicleId: null,
    playerOnFoot: false,
    playerX: 0,
    playerZ: 0,
    playerVx: 0,
    playerVz: 0,
  };
  private readonly camWaterScratch: WaterQueryResult = {
    isWater: false,
    isPond: false,
    surfaceY: -0.45,
    seabedY: -0.05,
    depth: 0,
  };
  private readonly underwaterFogColorScratch = new THREE.Color(0x0d5c75);
  private readonly savedFogColorScratch = new THREE.Color(0xb2cbe3);
  private readonly shadowFocusScratch = new THREE.Vector3();
  private readonly camForwardScratch = new THREE.Vector3();
  private readonly sunDirScratch = new THREE.Vector3();
  private readonly driveInputScratch: VehicleControlInput = {
    throttle: 0,
    brake: 0,
    steer: 0,
    handbrake: false,
  };
  private readonly telemetryScratch: VehicleTelemetry = {
    speedKmh: 0,
    forwardSpeedMs: 0,
    lateralSpeedMs: 0,
    gear: 0,
    gearLabel: 'N',
    rpm: 0.14,
    steerAngleRad: 0,
    isBraking: false,
    isReversing: false,
    isDrifting: false,
    isBurnout: false,
    isHandbrake: false,
    slipAngle: 0,
    slipIntensity: 0,
    surface: 'road',
    groundHeight: 0,
  };

  private resizeObserver: ResizeObserver | null = null;
  private resizeDebounceTimer: number | null = null;
  private rafId: number | null = null;
  private timeoutId: number | null = null;
  private orientationRafId: number | null = null;
  private lastFrameTimeMs = 0;
  private hasEmittedInitialStats = false;
  private pausedForContextLoss = false;
  private disposed = false;

  constructor(container: HTMLElement, callbacks: GameEngineCallbacks = {}) {
    this.container = container;
    this.callbacks = callbacks;
    this.isSoftwareGl = detectSoftwareWebGL();
    this.isMobileProfile = detectMobilePerformanceProfile();

    const hwProbe = probeDeviceHardware(this.isMobileProfile, this.isSoftwareGl);
    this.recommendedGraphicsPreset = recommendGraphicsPreset(hwProbe);
    this.graphicsSettings = loadStoredGraphicsSettings(hwProbe);
    this.particleScale = this.graphicsSettings.particleScale;

    const initialQs =
      typeof window !== 'undefined' && window.location.search
        ? new URLSearchParams(window.location.search)
        : null;
    this.autoStartRequested = Boolean(
      initialQs &&
        (initialQs.get('autostart') === '1' ||
          initialQs.get('autostart') === 'true' ||
          initialQs.has('mode') ||
          initialQs.has('cam') ||
          initialQs.has('spawn') ||
          initialQs.has('wanted') ||
          initialQs.has('car'))
    );

    // Defensive cleanup in case of StrictMode remounts
    while (this.container.firstChild) {
      this.container.removeChild(this.container.firstChild);
    }

    const width = Math.max(1, this.container.clientWidth || window.innerWidth);
    const height = Math.max(1, this.container.clientHeight || window.innerHeight);

    // WebGLRenderer with ACESFilmicToneMapping, SRGBColorSpace, PCFSoftShadowMap
    this.renderer = new THREE.WebGLRenderer({
      antialias: !this.isSoftwareGl,
      powerPreference: 'high-performance',
    });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 0.98;
    this.renderer.setPixelRatio(this.getTargetPixelRatio());
    this.renderer.setSize(width, height, false);
    this.renderer.shadowMap.enabled =
      !this.isSoftwareGl && this.graphicsSettings.shadowQuality !== 'off';
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    const canvas = this.renderer.domElement;
    canvas.style.display = 'block';
    canvas.style.width = '100%';
    canvas.style.height = '100%';
    canvas.style.touchAction = 'none';
    canvas.setAttribute('aria-label', '3D сцена игрового движка');
    this.container.appendChild(canvas);

    this.scene = new THREE.Scene();
    this.inputManager = new InputManager(canvas);
    this.metricsSampler = new MetricsSampler(HUD_UPDATE_INTERVAL_MS);
  }

  private yieldFrame(): Promise<void> {
    return new Promise((resolve) => {
      if (typeof window === 'undefined') {
        resolve();
        return;
      }
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        resolve();
      };
      window.requestAnimationFrame(done);
      window.setTimeout(done, 48);
    });
  }

  private emitLoadStage(percent: number, stageLabel: string): void {
    if (this.disposed) return;
    this.callbacks.onLoadProgress?.(percent, stageLabel);
  }

  /**
   * Step 29: Staged asynchronous world initialization with micro-frame yields so the
   * Sunset Bay LoadingScreen renders smoothly on frame 0 and reports genuine build progress.
   */
  public async initialize(): Promise<void> {
    if (this.initialized || this.disposed) return;

    const width = Math.max(1, this.container.clientWidth || window.innerWidth);
    const height = Math.max(1, this.container.clientHeight || window.innerHeight);
    const maxAnisotropy = Math.min(4, this.renderer.capabilities.getMaxAnisotropy());

    // Stage 1: Environment, City Layout, NavigationGraph & Physics Worlds
    this.emitLoadStage(12, 'Инициализация WebGL и освещения…');
    await this.yieldFrame();
    if (this.disposed) return;

    this.environmentSystem = new EnvironmentSystem(this.scene, this.renderer, {
      isMobile: this.isMobileProfile,
    });
    this.cityData = generateCityLayout(DEFAULT_CITY_SEED);
    this.navigationGraph = new NavigationGraph(this.cityData);
    this.collisionWorld = new CollisionWorld(this.cityData);
    this.physicsWorld = new PhysicsWorld(this.cityData);

    const carSpawn = selectShowcaseSpawnPose(this.cityData, this.navigationGraph);
    const showcaseCam = computeShowcaseCameraPose(carSpawn);
    this.debugCamera = new DebugCamera(width / height, {
      near: 0.15,
      far: this.graphicsSettings.cameraFar,
      initialPosition: showcaseCam.position,
      initialLookTarget: showcaseCam.lookTarget,
    });

    // Stage 2: City Architecture, Ocean Water & Waterfront Promenade
    this.emitLoadStage(30, 'Построение кварталов и набережной…');
    await this.yieldFrame();
    if (this.disposed) return;

    this.cityBuilder = new CityBuilder(this.scene, this.cityData, {
      isMobile: this.isMobileProfile,
      maxAnisotropy,
      navigationGraph: this.navigationGraph,
    });
    this.waterSystem = new WaterSystem(this.scene, this.cityData, {
      isMobile: this.isMobileProfile,
    });
    this.waterVFX = new WaterVFX(this.scene, {
      isMobile: this.isMobileProfile,
    });
    this.waterPhysics = new WaterPhysics(this.waterSystem, this.waterVFX, {
      onVehicleWaterImpact: (vehicle, impactSpeedMs) => {
        if (this.vehicleInteraction?.getActiveVehicle() === vehicle) {
          this.vehicleCamera?.triggerImpactShake(Math.min(18, impactSpeedMs * 1.15));
          this.impactFlash01 = Math.max(this.impactFlash01, Math.min(0.65, impactSpeedMs / 18));
        }
        this.audioManager?.playWaterSplash(
          vehicle.physics.getPositionX(),
          vehicle.physics.getPositionZ(),
          Math.min(1, impactSpeedMs / 14),
          1.35
        );
      },
      onVehicleFlooded: (vehicle) => {
        this.audioManager?.playEngineFlood(
          vehicle.physics.getPositionX(),
          vehicle.physics.getPositionZ()
        );
      },
      onForceEjectDriver: (vehicle) => {
        if (this.vehicleInteraction?.getActiveVehicle() === vehicle) {
          this.vehicleInteraction.forceEjectFromSinkingVehicle();
        }
      },
    });
    this.waterfrontBuilder = new WaterfrontBuilder(this.scene, this.cityData, {
      isMobile: this.isMobileProfile,
      maxAnisotropy,
    });
    this.coastalBirds = new CoastalBirds(this.scene, this.cityData, {
      isMobile: this.isMobileProfile,
    });
    this.syncWaterWithEnvironment();

    // Stage 3: Street Props, Stunt Ramp, Incident Bus & Procedural Audio Engine
    this.emitLoadStage(48, 'Расстановка фонарей, светофоров и аудио…');
    await this.yieldFrame();
    if (this.disposed) return;

    this.cityPropsBuilder = new CityPropsBuilder(
      this.scene,
      this.cityData,
      this.navigationGraph,
      { isMobile: this.isMobileProfile }
    );
    this.collisionWorld.registerCityProps(this.cityPropsBuilder.layout);
    this.physicsWorld.registerCityProps(this.cityPropsBuilder.layout);

    const rampLeftX = carSpawn.dirZ;
    const rampLeftZ = -carSpawn.dirX;
    this.stuntRamp = new StuntRampBuilder(
      this.scene,
      this.physicsWorld,
      {
        id: 'coastal_highway_jump',
        x: Number((carSpawn.x + carSpawn.dirX * 44 + rampLeftX * 7.2).toFixed(2)),
        z: Number((carSpawn.z + carSpawn.dirZ * 44 + rampLeftZ * 7.2).toFixed(2)),
        yaw: carSpawn.yaw,
        width: 5.6,
        length: 10.5,
        peakHeight: 1.65,
        groundY: this.cityData.elevations.road,
      },
      { isSoftwareGl: this.isSoftwareGl }
    );

    freezeStaticSubtree(this.cityBuilder.root);
    freezeStaticSubtree(this.waterfrontBuilder.root);
    freezeStaticSubtree(this.cityPropsBuilder.root);
    freezeStaticSubtree(this.stuntRamp.group);

    this.incidentBus = new CityIncidentBus();
    this.audioManager = new AudioManager(this.incidentBus, {
      isMobile: this.isMobileProfile,
      onStateChange: (state) => {
        if (this.trafficManager) {
          this.trafficManager.showVisualHornCues = state.muted;
        }
        this.callbacks.onAudioStateChange?.(state);
      },
    });

    // Stage 4: Vehicle Fleet, Parking Spots & Spawner
    this.emitLoadStage(64, 'Подготовка автопарка и физики…');
    await this.yieldFrame();
    if (this.disposed) return;

    this.vehicleMaterials = new VehicleMaterials({
      isMobile: this.isMobileProfile,
      maxAnisotropy,
    });
    this.vehicleManager = new VehicleManager(this.vehicleMaterials, this.collisionWorld, {
      isMobile: this.isMobileProfile,
      isSoftwareGl: this.isSoftwareGl,
      physicsWorld: this.physicsWorld,
      onVehicleImpact: (event, vehicle) => {
        vehicle.applyImpactDamage(event.impactVelocity);
        const isPlayerVehicle = this.vehicleInteraction?.getActiveVehicle() === vehicle;
        if (isPlayerVehicle) {
          this.vehicleCamera?.triggerImpactShake(event.impactVelocity);
          if (event.impactVelocity >= 5.5) {
            this.impactFlash01 = Math.max(
              this.impactFlash01,
              Math.min(1, (event.impactVelocity - 4.5) / 18)
            );
          }
        }
        if (
          event.impactVelocity >= 5.0 &&
          this.policeManager?.isActivePoliceUnit(vehicle)
        ) {
          const activePl = this.vehicleInteraction?.getActiveVehicle();
          if (activePl && activePl !== vehicle) {
            const distToPl = Math.hypot(
              activePl.physics.getPositionX() - vehicle.physics.getPositionX(),
              activePl.physics.getPositionZ() - vehicle.physics.getPositionZ()
            );
            if (distToPl < 6.8) {
              this.wantedSystem?.reportPoliceRam(
                event.impactVelocity * 3.6,
                event.contactX,
                event.contactZ
              );
            }
          }
        }
        if (event.impactVelocity >= 4.2) {
          this.incidentBus.emitVehicleCrash(
            event.contactX,
            event.contactY,
            event.contactZ,
            Math.min(1, event.impactVelocity / 22),
            event.impactVelocity,
            isPlayerVehicle,
            vehicle.id,
            ''
          );
        }
      },
      onAssetLoadingProgress: (progress) => {
        this.callbacks.onAssetLoadingProgress?.(progress);
      },
    });
    this.vehicleManager.setWaterPhysics(this.waterPhysics);

    // Parse optional URL overrides
    let initialHour = DEFAULT_START_HOUR;
    let bloomUrlOverride: boolean | null = null;
    let startPaused = false;
    let initialMode: GameMode = 'onfoot';
    let initialCarClass: VehicleClassId | null = null;
    let initialView: VehicleCameraModeId | null = null;
    let initialSpawnPreset: 'beach' | 'pier' | 'pond' | 'ocean' | 'sink' | null = null;
    const qsParams =
      typeof window !== 'undefined' && window.location.search
        ? new URLSearchParams(window.location.search)
        : null;
    if (qsParams) {
      const timeStr = qsParams.get('time');
      if (timeStr !== null) {
        const parsed = Number(timeStr);
        if (Number.isFinite(parsed)) {
          initialHour = parsed;
          startPaused = true;
        }
      }
      const bloomStr = qsParams.get('bloom');
      if (bloomStr === '0' || bloomStr === 'false') bloomUrlOverride = false;
      if (bloomStr === '1' || bloomStr === 'true') bloomUrlOverride = true;

      const modeStr = qsParams.get('mode');
      if (modeStr === 'freecam' || qsParams.has('cam')) {
        initialMode = 'freecam';
      } else if (modeStr === 'drive') {
        initialMode = 'drive';
      } else if (modeStr === 'onfoot') {
        initialMode = 'onfoot';
      }

      initialCarClass = parseVehicleClassParam(qsParams.get('car'));

      const viewStr = qsParams.get('view');
      if (
        viewStr === 'chase_near' ||
        viewStr === 'chase_far' ||
        viewStr === 'hood' ||
        viewStr === 'cinematic'
      ) {
        initialView = viewStr;
      }

      const spawnStr = qsParams.get('spawn');
      if (
        spawnStr === 'beach' ||
        spawnStr === 'pier' ||
        spawnStr === 'pond' ||
        spawnStr === 'ocean' ||
        spawnStr === 'sink'
      ) {
        initialSpawnPreset = spawnStr;
      }
    }
    const initialWantedParam = qsParams ? Number(qsParams.get('wanted') ?? '0') : 0;

    const wfLayout = generateWaterfrontLayout(this.cityData);
    const primaryPier = wfLayout.piers[0] ?? null;

    let heroSpawnX = carSpawn.x;
    let heroSpawnY = carSpawn.y;
    let heroSpawnZ = carSpawn.z;
    let heroSpawnYaw = carSpawn.yaw;

    if (initialSpawnPreset === 'pier' && primaryPier) {
      heroSpawnX = (primaryPier.bounds.minX + primaryPier.bounds.maxX) * 0.5;
      heroSpawnY = primaryPier.deckElevation;
      heroSpawnZ = primaryPier.deckStartZ + 8;
      heroSpawnYaw = 0;
    } else if (initialSpawnPreset === 'sink' && primaryPier) {
      heroSpawnX = (primaryPier.bounds.minX + primaryPier.bounds.maxX) * 0.5;
      heroSpawnY = this.waterSystem.getWaveHeight(heroSpawnX, primaryPier.deckEndZ + 12) - 0.55;
      heroSpawnZ = primaryPier.deckEndZ + 12;
      heroSpawnYaw = 0;
    } else if (initialSpawnPreset === 'beach' && primaryPier) {
      heroSpawnX = primaryPier.bounds.minX - 18;
      heroSpawnY = this.cityData.elevations.ground;
      heroSpawnZ = this.cityData.waterfront.beachSand.minZ + 7;
      heroSpawnYaw = 0.25;
    }

    const heroManifest = initialCarClass
      ? getManifestForClass(initialCarClass)
      : VEHICLE_MANIFEST.supercar_458;
    const heroVehicle = this.vehicleManager.createRaycastVehicle(heroManifest, {
      id: `hero_${heroManifest.id}`,
      x: heroSpawnX,
      y: heroSpawnY,
      z: heroSpawnZ,
      yaw: heroSpawnYaw,
      enableSpotLights: false,
      startSleeping: true,
    });
    this.scene.add(heroVehicle.rig.root);

    this.playerCar = heroVehicle.rig;
    this.vehiclePhysics = heroVehicle.physics;

    const rampX = Number((carSpawn.x + carSpawn.dirX * 44 + rampLeftX * 7.2).toFixed(2));
    const rampZ = Number((carSpawn.z + carSpawn.dirZ * 44 + rampLeftZ * 7.2).toFixed(2));
    this.parkingSpots = generateParkingSpots(this.cityData, this.navigationGraph, {
      collisionWorld: this.collisionWorld,
      exclusionZones: [
        { x: carSpawn.x, z: carSpawn.z, radius: 16 },
        { x: rampX, z: rampZ, radius: 18 },
      ],
    });

    this.parkedVehicleManager = new ParkedVehicleManager(
      this.vehicleManager,
      this.parkingSpots,
      {
        isMobile: this.isMobileProfile,
        scene: this.scene,
      }
    );
    this.parkedVehicleManager.setMaxActive(this.graphicsSettings.parkedDensity);
    this.parkedVehicleManager.seedInitialAround(
      carSpawn.x,
      carSpawn.z,
      carSpawn.dirX,
      carSpawn.dirZ
    );

    this.vehicleSpawner = new VehicleSpawner(
      this.vehicleManager,
      this.collisionWorld,
      this.navigationGraph,
      {
        isMobile: this.isMobileProfile,
        scene: this.scene,
      }
    );

    // Stage 5: Traffic AI, Traffic Lights, Destructibles & Articulated Pedestrians
    this.emitLoadStage(78, 'Запуск трафика и жителей города…');
    await this.yieldFrame();
    if (this.disposed) return;

    this.trafficManager = new TrafficManager(
      this.scene,
      this.cityData,
      this.navigationGraph,
      this.collisionWorld,
      this.physicsWorld,
      this.vehicleMaterials,
      this.vehicleManager,
      {
        isMobile: this.isMobileProfile,
        isSoftwareGl: this.isSoftwareGl,
      }
    );
    this.trafficManager.setMaxActive(this.graphicsSettings.trafficDensity);
    this.trafficLightSystem = new TrafficLightSystem(
      this.cityData,
      this.cityPropsBuilder.trafficLightPoles,
      this.trafficManager.graphIndex
    );
    this.trafficLightVisuals = new TrafficLightVisuals(this.scene, this.trafficLightSystem);
    this.trafficManager.setTrafficLightSystem(this.trafficLightSystem);
    this.trafficManager.setIncidentBus(this.incidentBus);

    this.destructibleManager = new DestructibleManager(
      this.scene,
      this.cityPropsBuilder.layout,
      this.cityPropsBuilder,
      this.collisionWorld,
      this.physicsWorld,
      this.trafficLightSystem,
      { isMobile: this.isMobileProfile }
    );
    this.destructibleManager.setOnPropDestroyedCallback((rec, _impactSpeedMs, involvesPlayer) => {
      this.incidentBus.emitPropDestroyed(
        rec.x,
        rec.y,
        rec.z,
        rec.kind,
        rec.massKg,
        involvesPlayer
      );
      if (rec.kind === 'fire_hydrant') {
        this.incidentBus.emitHydrantBurst(rec.x, rec.y, rec.z, 14.0);
      }
    });

    this.pedestrianManager = new PedestrianManager({
      cityData: this.cityData,
      navigationGraph: this.navigationGraph,
      propsLayout: this.cityPropsBuilder.layout,
      waterfrontLayout: this.waterfrontBuilder.layout,
      collisionWorld: this.collisionWorld,
      trafficLightSystem: this.trafficLightSystem,
      incidentBus: this.incidentBus,
      isBenchBroken: (propId) => this.destructibleManager.isPropBroken(propId),
      onWaterSplash: (x, surfaceY, z, strength) => {
        this.waterVFX.spawnPlayerSplash(x, surfaceY, z, strength);
      },
      onVehicleImpactFeedback: (fb) => {
        const fleet = this.vehicleManager.vehicles;
        for (let i = 0; i < fleet.length; i++) {
          const v = fleet[i];
          if (v.id === fb.vehicleId && v.raycastCar) {
            const body = v.raycastCar.chassisBody;
            const mass = Math.max(900, body.mass);
            const damp = 1 - Math.min(0.055, (75 / mass) * 0.65);
            body.velocity.x *= damp;
            body.velocity.z *= damp;
            break;
          }
        }
        if (fb.isPlayer) {
          this.vehicleCamera?.triggerImpactShake(
            Math.min(10.0, 2.2 + fb.impactSpeedMs * 0.35)
          );
        }
      },
      isMobile: this.isMobileProfile,
      isSoftwareRenderer: this.isSoftwareGl,
    });
    this.pedestrianManager.setMaxActive(this.graphicsSettings.pedestrianDensity);
    this.scene.add(this.pedestrianManager.group);
    this.destructibleManager.setOnBenchBrokenCallback((propId) => {
      this.pedestrianManager.notifyBenchBroken(propId);
    });
    this.trafficManager.setPedestrianSensorInjector((sensor) => {
      this.pedestrianManager.injectRoadPedestriansIntoTrafficSensor(sensor);
    });

    const qsTraffic = qsParams?.get('traffic') ?? null;
    if (qsTraffic === '0' || qsTraffic === 'false') {
      this.trafficManager.setEnabled(false);
    } else {
      this.trafficManager.seedInitialAround(
        carSpawn.x,
        carSpawn.z,
        carSpawn.dirX,
        carSpawn.dirZ
      );
    }
    const qsPeds = qsParams?.get('peds') ?? null;
    if (qsPeds === '0' || qsPeds === 'false') {
      this.pedestrianManager.setEnabled(false);
    }
    if (qsParams?.get('airays') === '1' || qsParams?.get('airays') === 'true') {
      this.trafficManager.setAiRaysDebugVisible(true);
      this.pedestrianManager.setDebugVisible(true);
    }

    const initialTuning = loadTuningFromStorage();
    this.activePresetId = initialTuning.presetId;

    this.graphDebugView = new GraphDebugView(this.scene, this.navigationGraph);
    this.collisionDebugView = new CollisionDebugView(this.scene, this.collisionWorld);

    this.skidmarkSystem = new SkidmarkSystem(this.scene, {
      isMobile: this.isMobileProfile,
    });
    this.tireSmokeSystem = new TireSmokeSystem(this.scene, {
      isMobile: this.isMobileProfile,
    });
    this.trafficManager.setEffectsTargets(this.skidmarkSystem, this.tireSmokeSystem);
    this.trafficManager.showVisualHornCues = this.audioManager.isMuted();

    // Stage 6: Player, Cameras (+ MenuCamera), Police, PostProcessing, DayNight & Minimap
    this.emitLoadStage(90, 'Настройка камер, радара и полиции…');
    await this.yieldFrame();
    if (this.disposed) return;

    const initialFocusVehicle = heroVehicle;
    const playerSpawn = computePlayerSpawnBesideCar(
      initialFocusVehicle.physics.getPositionX(),
      initialFocusVehicle.physics.getPositionY(),
      initialFocusVehicle.physics.getPositionZ(),
      initialFocusVehicle.physics.getYaw(),
      initialFocusVehicle.specs.halfWidth + 1.55
    );
    if (initialSpawnPreset === 'beach') {
      const pierRefX = primaryPier ? primaryPier.bounds.minX - 12 : 0;
      const sandZ = this.waterSystem.bounds.waterLineZ - 6;
      const gBeach = this.collisionWorld.getGroundHeight(pierRefX, sandZ, this.groundScratch);
      playerSpawn.x = pierRefX;
      playerSpawn.y = gBeach.height;
      playerSpawn.z = sandZ;
      playerSpawn.yaw = 0;
    } else if (initialSpawnPreset === 'ocean') {
      const pierRefX = primaryPier ? primaryPier.bounds.minX - 14 : 0;
      const oceanZ = this.waterSystem.bounds.waterLineZ + 28;
      const surfaceY = this.waterSystem.getWaveHeight(pierRefX, oceanZ);
      playerSpawn.x = pierRefX;
      playerSpawn.y = surfaceY - 1.32;
      playerSpawn.z = oceanZ;
      playerSpawn.yaw = 0.35;
    } else if (initialSpawnPreset === 'pond') {
      const pond = this.cityData.park.pond;
      const px = (pond.minX + pond.maxX) * 0.5;
      const pz = pond.minZ - 3.6;
      const gPond = this.collisionWorld.getGroundHeight(px, pz, this.groundScratch);
      playerSpawn.x = px;
      playerSpawn.y = gPond.height;
      playerSpawn.z = pz;
      playerSpawn.yaw = 0;
    }
    this.playerModel = new PlayerModel();
    this.scene.add(this.playerModel.root);
    this.playerController = new PlayerController(
      this.playerModel,
      this.collisionWorld,
      this.waterSystem,
      this.waterVFX
    );
    this.playerController.setPedestrianQuery((x, z, r, out) =>
      this.pedestrianManager.queryRadius(x, z, r, out as never)
    );
    this.playerController.setOnPedestrianShoveCallback((slotIndex, px, pz, pvx, pvz) => {
      this.pedestrianManager.notifyPlayerShove(slotIndex, px, pz, pvx, pvz);
    });
    this.playerController.setPose(playerSpawn.x, playerSpawn.y, playerSpawn.z, playerSpawn.yaw);
    this.safeDowntownSpawn = {
      x: playerSpawn.x,
      y: playerSpawn.y,
      z: playerSpawn.z,
      yaw: playerSpawn.yaw,
    };

    this.playerCamera = new PlayerCamera(
      this.debugCamera.camera,
      this.playerController,
      this.collisionWorld
    );
    this.vehicleCamera = new VehicleCamera(
      this.debugCamera.camera,
      initialFocusVehicle.rig,
      initialFocusVehicle.physics,
      this.collisionWorld
    );
    if (initialView) {
      this.vehicleCamera.setMode(initialView);
    }

    // Compute live scenic anchors for Step 29 MenuCamera
    const pierAnchorX = primaryPier
      ? (primaryPier.bounds.minX + primaryPier.bounds.maxX) * 0.5
      : 0;
    const parkPond = this.cityData.park.pond;
    const parkAnchorX = (parkPond.minX + parkPond.maxX) * 0.5;
    const parkAnchorZ = (parkPond.minZ + parkPond.maxZ) * 0.5;
    this.menuCamera = new MenuCamera(this.debugCamera.camera, {
      heroCarX: heroSpawnX,
      heroCarY: heroSpawnY,
      heroCarZ: heroSpawnZ,
      heroCarYaw: heroSpawnYaw,
      waterLineZ: this.waterSystem.bounds.waterLineZ,
      pierCenterX: pierAnchorX,
      parkCenterX: parkAnchorX,
      parkCenterZ: parkAnchorZ,
    });

    this.gameMode = initialMode;
    this.lastPlayMode = initialMode === 'drive' ? 'drive' : 'onfoot';
    const playCameraMode =
      initialMode === 'drive'
        ? 'vehicle'
        : initialMode === 'freecam'
          ? 'debug'
          : 'player';

    this.cameraManager = new CameraManager(
      this.debugCamera,
      this.vehicleCamera,
      this.playerCamera,
      this.autoStartRequested ? playCameraMode : 'menu_flyover'
    );
    this.cameraManager.attachMenuCamera(this.menuCamera);
    this.cameraManager.setSensitivityMultiplier(this.graphicsSettings.cameraSensitivity);

    if (this.autoStartRequested && playCameraMode === 'debug' && qsParams) {
      const camParam = qsParams.get('cam');
      if (camParam) {
        const nums = camParam.split(',').map(Number);
        if (nums.length >= 6 && nums.every(Number.isFinite)) {
          this.debugCamera.camera.position.set(nums[0], nums[1], nums[2]);
          this.debugCamera.camera.lookAt(nums[3], nums[4], nums[5]);
          this.debugCamera.syncFromCurrentCamera();
        }
      }
    }

    this.vehicleInteraction = new VehicleInteraction(
      this.vehicleManager,
      this.playerController,
      this.playerModel,
      this.cameraManager,
      this.collisionWorld,
      {
        onVehicleChanged: (vehicle) => {
          this.skidmarkSystem.breakRibbons();
          if (vehicle) {
            this.parkedVehicleManager.markVehicleUsedByPlayer(vehicle.id);
            this.gameMode = 'drive';
            this.lastPlayMode = 'drive';
            this.callbacks.onGameModeChange?.('drive');
          } else if (this.gameMode !== 'freecam') {
            this.gameMode = 'onfoot';
            this.lastPlayMode = 'onfoot';
            this.callbacks.onGameModeChange?.('onfoot');
          }
          this.emitCarTestStateIfChanged(true);
        },
        onUiStateChanged: (ui) => {
          this.callbacks.onInteractionChange?.({ ...ui });
          this.emitCarTestStateIfChanged(false);
        },
        onTrafficHijacked: (hijackedVehicle) => {
          this.wantedSystem?.reportVehicleTheft(
            hijackedVehicle.isPoliceVehicle,
            hijackedVehicle.physics.getPositionX(),
            hijackedVehicle.physics.getPositionZ()
          );
        },
        trafficManager: this.trafficManager,
        waterSystem: this.waterSystem,
      }
    );

    this.wantedSystem = new WantedSystem(this.incidentBus, {
      onWantedLevelChanged: (newLevel, prevLevel) => {
        if (newLevel > prevLevel) {
          this.audioManager.policeAudio.playStarIncreaseRadio(newLevel);
        }
        this.emitPoliceStateIfChanged(true);
      },
      onPhaseChanged: () => {
        this.emitPoliceStateIfChanged(true);
      },
      onEvaded: (clearedFrom) => {
        this.audioManager.policeAudio.playEvadedRadio();
        this.policeManager.recallAllUnits();
        this.callbacks.onPoliceEvaded?.(clearedFrom);
        this.emitPoliceStateIfChanged(true);
      },
      onBustedStart: () => {
        this.audioManager.policeAudio.playBustedSfx();
        this.emitPoliceStateIfChanged(true);
      },
      onBustedComplete: () => {
        this.handleBustedRespawn();
        this.emitPoliceStateIfChanged(true);
      },
    });

    this.policeManager = new PoliceManager({
      scene: this.scene,
      vehicleManager: this.vehicleManager,
      collisionWorld: this.collisionWorld,
      navGraph: this.navigationGraph,
      wantedSystem: this.wantedSystem,
      waterSystem: this.waterSystem,
      policeAudio: this.audioManager.policeAudio,
      isMobile: this.isMobileProfile,
    });
    this.policeManager.setMaxActive(this.graphicsSettings.maxPolice);

    if (initialMode === 'drive') {
      this.vehicleInteraction.enterVehicleImmediate(initialFocusVehicle);
      if (!this.autoStartRequested) {
        this.cameraManager.setActiveMode('menu_flyover');
      }
    } else {
      this.vehicleInteraction.update(0);
      if (initialMode === 'onfoot' && this.autoStartRequested) {
        this.playerCamera.snapToPlayer();
      }
    }
    this.lastEmittedCarVehicleId = this.getReferenceVehicle().id;

    if (Number.isFinite(initialWantedParam) && initialWantedParam >= 1) {
      const targetStars = Math.min(3, Math.floor(initialWantedParam));
      const sx =
        initialMode === 'drive'
          ? initialFocusVehicle.physics.getPositionX()
          : playerSpawn.x;
      const sz =
        initialMode === 'drive'
          ? initialFocusVehicle.physics.getPositionZ()
          : playerSpawn.z;
      for (let s = 0; s < targetStars; s++) {
        this.wantedSystem.addDebugStar(sx, sz);
      }
    }

    const effectiveInitialBloom =
      bloomUrlOverride !== null
        ? bloomUrlOverride
        : !this.isSoftwareGl && this.graphicsSettings.bloomEnabled;

    this.postProcessing = new PostProcessing(
      this.renderer,
      this.scene,
      this.debugCamera.camera,
      {
        width,
        height,
        pixelRatio: this.getTargetPixelRatio(),
        isMobile: this.isMobileProfile,
        isSoftwareGl: this.isSoftwareGl,
        enabled: effectiveInitialBloom,
      }
    );

    this.dayNightCycle = new DayNightCycle(
      this.scene,
      {
        environmentSystem: this.environmentSystem,
        waterSystem: this.waterSystem,
        cityBuilder: this.cityBuilder,
        cityPropsBuilder: this.cityPropsBuilder,
        waterfrontBuilder: this.waterfrontBuilder,
        postProcessing: this.postProcessing,
        vehicleManager: this.vehicleManager,
        trafficManager: this.trafficManager,
        trafficLightVisuals: this.trafficLightVisuals,
        pedestrianManager: this.pedestrianManager,
        skidmarkSystem: this.skidmarkSystem,
        tireSmokeSystem: this.tireSmokeSystem,
      },
      {
        initialHour,
        startPaused,
      }
    );

    if (this.pedestrianManager.isEnabled()) {
      const warmupX =
        this.gameMode === 'freecam' ? this.debugCamera.camera.position.x : playerSpawn.x;
      const warmupZ =
        this.gameMode === 'freecam' ? this.debugCamera.camera.position.z : playerSpawn.z;
      this.pedestrianManager.initialWarmup(warmupX, warmupZ);
    }

    this.radarMobileLayout = this.isMobileProfile;
    this.minimapBaker = new MinimapBaker(this.cityData, this.navigationGraph, {
      isMobile: this.isMobileProfile,
      stuntRampPos: { x: this.stuntRamp.spec.x, z: this.stuntRamp.spec.z },
    });
    this.gpsPathfinder = new GPSPathfinder(this.navigationGraph);
    this.radarRenderer = new RadarRenderer(this.minimapBaker, this.incidentBus);
    this.radarFrameScratch.personalVehicles = this.personalBlipsScratch;
    this.radarFrameScratch.trafficVehicles = this.trafficBlipsScratch;
    this.radarFrameScratch.parkedVehicles = this.parkedBlipsScratch;
    const initFocusX =
      this.gameMode === 'drive'
        ? this.getReferenceVehicle().rig.root.position.x
        : this.playerModel.root.position.x;
    const initFocusZ =
      this.gameMode === 'drive'
        ? this.getReferenceVehicle().rig.root.position.z
        : this.playerModel.root.position.z;
    this.currentDistrict = classifyDistrictAt(this.cityData, initFocusX, initFocusZ);

    // Stage 7: Apply Graphics Preset & Compile Shaders
    this.emitLoadStage(96, 'Компиляция шейдеров и пресет графики…');
    await this.yieldFrame();
    if (this.disposed) return;

    this.initialized = true;
    const startupGraphics =
      bloomUrlOverride !== null
        ? { ...this.graphicsSettings, bloomEnabled: bloomUrlOverride }
        : this.graphicsSettings;
    this.applyGraphicsSettings(startupGraphics, false);

    if (!this.autoStartRequested) {
      this.menuCamera.resetReel();
      this.menuCamera.update(0.016);
      this.environmentSystem.update(this.menuCamera.getFocusTarget(this.menuFocusScratch));
    } else if (this.gameMode === 'drive') {
      this.environmentSystem.update(this.getReferenceVehicle().rig.root.position);
    } else if (this.gameMode === 'onfoot') {
      this.environmentSystem.update(this.playerModel.root.position);
    } else {
      this.updateShadowFocusFromCamera();
    }

    if (!this.isSoftwareGl) {
      this.renderer.compile(this.scene, this.debugCamera.camera);
    }

    this.appPhase = this.autoStartRequested ? 'PLAYING' : 'MAIN_MENU';
    this.bindLifecycleEvents();
    this.startLoop();

    this.emitLoadStage(100, 'Добро пожаловать в Sunset Bay');
    this.callbacks.onAppPhaseChange?.(this.appPhase);
  }

  private getReferenceVehicle(): VehicleInstance {
    return (
      this.vehicleInteraction?.getActiveVehicle() ??
      this.vehicleInteraction?.getNearbyVehicle() ??
      this.vehicleInteraction?.getLastDrivenVehicle() ??
      this.vehicleManager.vehicles[0]
    );
  }

  private emitCarTestStateIfChanged(force: boolean): void {
    const ref = this.getReferenceVehicle();
    if (!force && ref.id === this.lastEmittedCarVehicleId) return;
    this.lastEmittedCarVehicleId = ref.id;
    this.callbacks.onCarTestStateChange?.(this.getCarTestState());
  }

  private getTargetPixelRatio(): number {
    if (this.isSoftwareGl) return 1;
    const dpr = window.devicePixelRatio || 1;
    const presetCap = this.graphicsSettings?.pixelRatioCap ?? (this.isMobileProfile ? 1.5 : 2);
    return Math.min(dpr, presetCap);
  }

  private readonly handleResize = (): void => {
    if (this.disposed || !this.initialized) return;
    const width = Math.max(1, this.container.clientWidth || window.innerWidth);
    const height = Math.max(1, this.container.clientHeight || window.innerHeight);

    const pixelRatio = this.getTargetPixelRatio();
    this.cameraManager.resize(width / height);
    this.renderer.setPixelRatio(pixelRatio);
    this.renderer.setSize(width, height, false);
    this.postProcessing.resize(width, height, pixelRatio);
    if (this.isSimulationPaused) {
      this.renderSinglePausedFrame();
    }
    if (this.appPhase === 'PLAYING' || this.appPhase === 'PAUSED') {
      const refVehicle = this.getReferenceVehicle();
      const liveTelemetry = refVehicle.physics.getTelemetry(this.telemetryScratch);
      this.updateRadarAndNavigation(0.016, 16, refVehicle, liveTelemetry);
    }
  };

  private readonly scheduleDebouncedResize = (): void => {
    if (this.disposed || !this.initialized) return;
    if (this.resizeDebounceTimer !== null) {
      window.clearTimeout(this.resizeDebounceTimer);
    }
    this.resizeDebounceTimer = window.setTimeout(() => {
      this.resizeDebounceTimer = null;
      this.handleResize();
    }, 80);
  };

  private readonly handleOrientationChange = (): void => {
    this.scheduleDebouncedResize();
    if (this.orientationRafId !== null) {
      window.cancelAnimationFrame(this.orientationRafId);
    }
    this.orientationRafId = window.requestAnimationFrame(() => {
      this.orientationRafId = null;
      this.scheduleDebouncedResize();
    });
  };

  private readonly handleContextLost = (event: Event): void => {
    event.preventDefault();
    this.pausedForContextLoss = true;
    this.cancelScheduledFrame();
    this.inputManager?.resetVirtualInputs();
    this.audioManager?.setPaused(true);
    this.callbacks.onContextLost?.();
  };

  private readonly handleContextRestored = (): void => {
    if (this.disposed) return;
    this.pausedForContextLoss = false;
    this.lastFrameTimeMs = performance.now();
    this.resumeFirstFrameCap = true;
    if (!this.isSimulationPaused) {
      this.audioManager?.setPaused(false);
    }
    this.handleResize();
    this.callbacks.onContextRestored?.();
    if (!this.isSimulationPaused) {
      this.scheduleNextFrame();
    }
  };

  private bindLifecycleEvents(): void {
    window.addEventListener('resize', this.scheduleDebouncedResize);
    window.addEventListener('orientationchange', this.handleOrientationChange);
    window.visualViewport?.addEventListener('resize', this.scheduleDebouncedResize);

    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => {
        this.scheduleDebouncedResize();
      });
      this.resizeObserver.observe(this.container);
    }

    const canvas = this.renderer.domElement;
    canvas.addEventListener('webglcontextlost', this.handleContextLost, false);
    canvas.addEventListener('webglcontextrestored', this.handleContextRestored, false);
  }

  private startLoop(): void {
    this.lastFrameTimeMs = performance.now();
    this.rafId = window.requestAnimationFrame(this.tick);
  }

  private cancelScheduledFrame(): void {
    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (this.timeoutId !== null) {
      window.clearTimeout(this.timeoutId);
      this.timeoutId = null;
    }
    if (this.orientationRafId !== null) {
      window.cancelAnimationFrame(this.orientationRafId);
      this.orientationRafId = null;
    }
    if (this.resizeDebounceTimer !== null) {
      window.clearTimeout(this.resizeDebounceTimer);
      this.resizeDebounceTimer = null;
    }
  }

  private afterDraw(cb: () => void): void {
    const gl = this.renderer.getContext() as WebGL2RenderingContext;
    if (typeof gl.fenceSync !== 'function') {
      this.timeoutId = window.setTimeout(cb, 80);
      return;
    }
    const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    const poll = () => {
      if (this.disposed || this.pausedForContextLoss) {
        if (sync) gl.deleteSync(sync);
        return;
      }
      const state = sync ? gl.getSyncParameter(sync, gl.SYNC_STATUS) : gl.SIGNALED;
      if (state === gl.UNSIGNALED) {
        this.timeoutId = window.setTimeout(poll, 5);
      } else {
        if (sync) gl.deleteSync(sync);
        this.timeoutId = window.setTimeout(cb, 80);
      }
    };
    this.timeoutId = window.setTimeout(poll, 5);
  }

  private scheduleNextFrame(): void {
    if (this.disposed || this.pausedForContextLoss || this.isSimulationPaused || !this.initialized) {
      return;
    }
    if (this.isSoftwareGl) {
      this.afterDraw(() => {
        this.timeoutId = null;
        if (!this.disposed && !this.pausedForContextLoss && !this.isSimulationPaused) {
          this.tick(performance.now());
        }
      });
    } else {
      this.rafId = window.requestAnimationFrame(this.tick);
    }
  }

  private readonly tick = (nowMs: number): void => {
    if (this.disposed || this.pausedForContextLoss || this.isSimulationPaused || !this.initialized) {
      return;
    }
    this.rafId = null;

    const rawFrameMs = Math.max(0.1, nowMs - this.lastFrameTimeMs);
    this.lastFrameTimeMs = nowMs;

    let dt = clampDeltaTime(rawFrameMs / 1000);
    if (this.resumeFirstFrameCap) {
      dt = Math.min(dt, 0.016);
      this.resumeFirstFrameCap = false;
    }

    // Step 29: Live 3D Title Screen Mode (MAIN_MENU / LOADING)
    // Traffic, pedestrians, water, sky, birds & MenuCamera glide smoothly while player gameplay inputs stay locked.
    if (this.appPhase === 'MAIN_MENU' || this.appPhase === 'LOADING') {
      this.tickLiveMenuFrame(dt, rawFrameMs);
      this.scheduleNextFrame();
      return;
    }

    // 1. Sample unified axes (keyboard + mouse + virtual touch) & advance CityIncidentBus
    this.inputManager.beginFrame(dt);
    this.incidentBus.update(dt);
    if (this.playerHornCooldown > 0) {
      this.playerHornCooldown = Math.max(0, this.playerHornCooldown - dt);
    }

    // 2. Process [F] Enter / Exit Vehicle interaction & FSM transitions
    if (this.gameMode !== 'freecam') {
      if (this.inputManager.consumeActionPress('interact')) {
        this.vehicleInteraction.triggerInteract();
      }
      this.vehicleInteraction.update(dt);
    }

    // 2b. Step City Traffic BEFORE cannon-es physics so kinematic traffic velocities are live on impact!
    const preRefVehicle = this.getReferenceVehicle();
    const trafficFocus =
      this.gameMode === 'drive'
        ? preRefVehicle.rig.root.position
        : this.gameMode === 'onfoot'
          ? this.playerModel.root.position
          : this.debugCamera.camera.position;
    this.debugCamera.camera.getWorldDirection(this.camForwardScratch);
    const activePlayerVehicle = this.vehicleInteraction.getActiveVehicle();
    const interactionStateForAi = this.vehicleInteraction.getState();
    const playerOnFootForAi =
      this.gameMode === 'onfoot' &&
      (interactionStateForAi === 'ON_FOOT' ||
        interactionStateForAi === 'ENTERING' ||
        interactionStateForAi === 'EXITING');
    this.trafficContextScratch.activePlayerVehicleId = activePlayerVehicle?.id ?? null;
    this.trafficContextScratch.playerOnFoot = playerOnFootForAi;
    this.trafficContextScratch.playerX = this.playerController.getPositionX();
    this.trafficContextScratch.playerZ = this.playerController.getPositionZ();
    this.trafficContextScratch.playerVx = this.playerController.getVelocityX();
    this.trafficContextScratch.playerVz = this.playerController.getVelocityZ();

    // Step 23: Advance all city traffic light phase timers BEFORE Traffic AI queries signals (0 GC)
    this.trafficLightSystem.update(dt);

    this.trafficManager.update(
      dt,
      trafficFocus.x,
      trafficFocus.z,
      this.camForwardScratch.x,
      this.camForwardScratch.z,
      this.trafficContextScratch
    );

    // 3. Step active simulation mode (On-Foot, Drive, or FreeCam)
    if (this.gameMode === 'drive') {
      const activeVehicle = this.vehicleInteraction.getActiveVehicle() ?? this.getReferenceVehicle();

      if (this.inputManager.consumeActionPress('resetCar')) {
        this.resetCarToNearestRoad();
      }
      if (this.inputManager.consumeActionPress('turnLeft')) {
        const next = activeVehicle.rig.getTurnSignal() === 'left' ? 'off' : 'left';
        activeVehicle.rig.setTurnSignal(next);
      }
      if (this.inputManager.consumeActionPress('turnRight')) {
        const next = activeVehicle.rig.getTurnSignal() === 'right' ? 'off' : 'right';
        activeVehicle.rig.setTurnSignal(next);
      }

      // Step 25 + Step 28: Horn / Police Interceptor Siren & Airhorn (KeyG / Shift / Touch [📢])
      const hornDown = this.inputManager.horn;
      const hornTapped =
        this.inputManager.consumeActionPress('horn') || (hornDown && !this.wasHornPressedLastFrame);
      if (activeVehicle.isPoliceVehicle) {
        if (hornTapped) {
          const sirenOn = this.policeManager.togglePlayerPoliceSiren(activeVehicle);
          this.callbacks.onPoliceSirenToggled?.(sirenOn);
          this.emitPoliceStateIfChanged(true);
        } else if (hornDown && this.inputManager.hornHoldSec >= 0.45 && this.playerHornCooldown <= 0) {
          this.playerHornCooldown = 0.65;
          const camPos = this.debugCamera.camera.position;
          this.camRightScratch.set(1, 0, 0).applyQuaternion(this.debugCamera.camera.quaternion);
          this.policeManager.triggerPlayerPoliceAirhorn(
            activeVehicle,
            camPos.x,
            camPos.z,
            this.camRightScratch.x,
            this.camRightScratch.z
          );
        }
      } else if (hornDown && this.playerHornCooldown <= 0) {
        this.playerHornCooldown = 0.45;
        const isAggressive = this.inputManager.hornHoldSec >= 0.65;
        const vx = activeVehicle.physics.getPositionX();
        const vy = activeVehicle.physics.getPositionY();
        const vz = activeVehicle.physics.getPositionZ();
        const vyaw = activeVehicle.physics.getYaw();
        const fwdX = Math.sin(vyaw);
        const fwdZ = Math.cos(vyaw);
        this.incidentBus.emitPlayerHorn(
          vx,
          vy,
          vz,
          activeVehicle.id,
          isAggressive,
          fwdX,
          fwdZ
        );
        this.trafficManager.spawnVisualHornRing(
          vx + fwdX * (activeVehicle.specs.halfLength * 0.55),
          vy + activeVehicle.specs.height + 0.35,
          vz + fwdZ * (activeVehicle.specs.halfLength * 0.55)
        );
        this.trafficManager.notifyPlayerHorn(vx, vz, fwdX, fwdZ, isAggressive);
      }
      this.wasHornPressedLastFrame = hornDown;

      this.driveInputScratch.throttle = this.inputManager.throttle;
      this.driveInputScratch.brake = this.inputManager.brake;
      this.driveInputScratch.steer = this.inputManager.steer;
      this.driveInputScratch.handbrake = this.inputManager.handbrake;

      this.vehicleManager.updateAll(dt, activeVehicle, this.driveInputScratch);
      this.vehicleInteraction.syncDriverPostPhysics(dt);
      this.cameraManager.update(dt, this.inputManager);
      this.environmentSystem.update(
        this.cameraManager.getInterpolatedFocus(
          activeVehicle.rig.root.position,
          this.shadowFocusScratch
        )
      );
    } else if (this.gameMode === 'onfoot') {
      const interactionState = this.vehicleInteraction.getState();
      if (
        interactionState === 'ON_FOOT' ||
        (interactionState === 'EXITING' && this.playerController.isBailingOut())
      ) {
        const allObs = this.collectCombinedVehicleObstacles();
        this.playerController.update(
          dt,
          this.inputManager,
          this.playerCamera.getYaw(),
          allObs
        );
      }
      // Parked fleet cars sleep at 0 CPU; bailed-out cars coast smoothly under inertia + wall collisions
      this.vehicleManager.updateAll(dt, null);
      this.cameraManager.update(dt, this.inputManager);
      this.environmentSystem.update(
        this.cameraManager.getInterpolatedFocus(
          this.playerModel.root.position,
          this.shadowFocusScratch
        )
      );
    } else {
      // FreeCam: fleet coasts/sleeps naturally while debug camera flies freely
      this.vehicleManager.updateAll(dt, null);
      this.cameraManager.update(dt, this.inputManager);
      this.updateShadowFocusFromCamera();
    }

    // Step knockable street props (streetlights, traffic lights, signs, hydrants, bins) and expose fallen debris to Traffic AI
    this.destructibleManager.update(
      dt,
      this.vehicleManager.vehicles,
      trafficFocus.x,
      trafficFocus.z,
      this.vehicleInteraction.getActiveVehicle()?.id ?? null
    );
    this.trafficManager.setFallenProps(this.destructibleManager.getFallenPropObstacles());

    // Update live stepped vehicle OBB wireframes in CollisionDebugView (0 GC, skipped when hidden)
    this.collisionDebugView.updateVehicles(this.collectCombinedVehicleObstacles());

    // 4. Update 1-Draw-Call skidmark ribbons & 1-Draw-Call tire smoke/dust billboards (0 GC)
    const refVehicle = this.getReferenceVehicle();
    const liveTelemetry = refVehicle.physics.getTelemetry(this.telemetryScratch);
    const wheelTelemetry = refVehicle.physics.getWheelTelemetry();
    if (!refVehicle.isSleeping || liveTelemetry.speedKmh > 0.5 || liveTelemetry.isBurnout) {
      this.skidmarkSystem.update(
        dt,
        wheelTelemetry,
        refVehicle.physics.getYaw(),
        liveTelemetry.isBurnout
      );
    }
    if (this.particleScale >= 0.95) {
      this.tireSmokeSystem.update(
        dt,
        wheelTelemetry,
        refVehicle.physics.getVelocityX(),
        refVehicle.physics.getVelocityZ(),
        liveTelemetry.isBurnout
      );
    } else {
      this.smokeThrottleAccum += this.particleScale;
      if (this.smokeThrottleAccum >= 1) {
        this.smokeThrottleAccum -= 1;
        this.tireSmokeSystem.update(
          dt,
          wheelTelemetry,
          refVehicle.physics.getVelocityX(),
          refVehicle.physics.getVelocityZ(),
          liveTelemetry.isBurnout
        );
      }
    }

    // 4b. Throttled (0.4s) city parked car distance streaming (zero GC)
    const streamFocus =
      this.gameMode === 'drive'
        ? refVehicle.rig.root.position
        : this.gameMode === 'onfoot'
          ? this.playerModel.root.position
          : this.debugCamera.camera.position;
    this.debugCamera.camera.getWorldDirection(this.camForwardScratch);
    this.parkedVehicleManager.update(
      dt,
      streamFocus.x,
      streamFocus.z,
      this.camForwardScratch.x,
      this.camForwardScratch.z,
      this.vehicleInteraction.getActiveVehicle()?.id ?? null
    );

    // 4c. Step Step-24 + Step-25 Articulated City Pedestrian Crowd & Danger Reactions (0 GC)
    if (this.pedestrianManager.isEnabled()) {
      this.pedestrianManager.clearDynamicObstacles();
      this.pedestrianManager.clearHazardVehicles();
      const activeDrvId = this.vehicleInteraction.getActiveVehicle()?.id ?? null;

      const fleetVehicles = this.vehicleManager.vehicles;
      for (let i = 0; i < fleetVehicles.length; i++) {
        const v = fleetVehicles[i];
        if (!v.rig.root.visible) continue;
        const px = v.physics.getPositionX();
        const pz = v.physics.getPositionZ();
        const pvx = v.physics.getVelocityX();
        const pvz = v.physics.getVelocityZ();
        const pyaw = v.physics.getYaw();
        this.pedestrianManager.addDynamicObstacle(
          px,
          pz,
          pvx,
          pvz,
          Math.max(v.specs.halfWidth, v.specs.halfLength) * 0.85,
          true
        );
        const isPlayerCar = activeDrvId !== null && v.id === activeDrvId;
        const py = v.physics.getPositionY();
        const surf = this.collisionWorld.getGroundHeight(px, pz, this.groundScratch).surface;
        const onSidewalk = surf !== 'road';
        const massKg = v.raycastCar ? v.raycastCar.chassisBody.mass : 1450;
        this.pedestrianManager.addHazardVehicle(
          v.id,
          px,
          py,
          pz,
          pvx,
          pvz,
          pyaw,
          v.specs.halfWidth,
          v.specs.halfLength,
          massKg,
          isPlayerCar,
          onSidewalk
        );
      }

      const trafficPool = this.trafficManager.getPool();
      for (let i = 0; i < trafficPool.length; i++) {
        const tv = trafficPool[i];
        if (!tv.isActive()) continue;
        const tp = tv.pose;
        this.pedestrianManager.addDynamicObstacle(
          tp.x,
          tp.z,
          tp.vx,
          tp.vz,
          Math.max(tv.specs.halfWidth, tv.specs.halfLength) * 0.85,
          true
        );
        const tSurf = this.collisionWorld.getGroundHeight(tp.x, tp.z, this.groundScratch).surface;
        this.pedestrianManager.addHazardVehicle(
          tv.id,
          tp.x,
          tp.y,
          tp.z,
          tp.vx,
          tp.vz,
          tp.yaw,
          tv.specs.halfWidth,
          tv.specs.halfLength,
          1450,
          false,
          tSurf !== 'road'
        );
      }

      const fallenList = this.destructibleManager.getFallenPropObstacles();
      for (let i = 0; i < fallenList.length; i++) {
        const fp = fallenList[i];
        this.pedestrianManager.addDynamicObstacle(
          fp.x,
          fp.z,
          0,
          0,
          Math.max(fp.halfWidth, fp.halfLength) * 0.65,
          false
        );
      }

      this.pedFrameScratch.dt = dt;
      this.pedFrameScratch.focusX = streamFocus.x;
      this.pedFrameScratch.focusZ = streamFocus.z;
      this.pedFrameScratch.camFwdX = this.camForwardScratch.x;
      this.pedFrameScratch.camFwdZ = this.camForwardScratch.z;
      this.pedFrameScratch.playerX =
        this.gameMode === 'drive'
          ? refVehicle.physics.getPositionX()
          : this.playerController.getPositionX();
      this.pedFrameScratch.playerZ =
        this.gameMode === 'drive'
          ? refVehicle.physics.getPositionZ()
          : this.playerController.getPositionZ();
      this.pedFrameScratch.playerInVehicle = this.gameMode === 'drive';
      this.pedestrianManager.update(this.pedFrameScratch);
    }

    this.dayNightCycle.update(dt);
    this.cityBuilder.update(dt);
    this.waterSystem.update(dt);

    // Sync & step 2-draw-call water splashes/bubbles/ripples (0 GC)
    const nightFactor = this.dayNightCycle.getNightFactor();
    this.waterVFX.syncEnvironment(
      this.environmentSystem.sunLight.color,
      this.environmentSystem.fog.color,
      nightFactor
    );
    this.waterVFX.update(dt, this.debugCamera.camera);

    // Sync & step 1-draw-call soaring coastal seagulls (0 GC)
    this.environmentSystem.getSunDirection(this.sunDirScratch);
    this.coastalBirds.syncEnvironment(
      this.sunDirScratch,
      this.environmentSystem.sunLight.color,
      this.environmentSystem.fog.color,
      this.environmentSystem.fog.density,
      nightFactor
    );
    this.coastalBirds.update(dt, nightFactor);

    // Notify React UI only on swimming boolean transition & play entry splash
    const swimmingNow = this.gameMode === 'onfoot' && this.playerController.getIsSwimming();
    if (swimmingNow !== this.lastEmittedSwimming) {
      this.lastEmittedSwimming = swimmingNow;
      this.callbacks.onSwimmingChange?.(swimmingNow);
      if (swimmingNow) {
        this.audioManager.playWaterSplash(
          this.playerController.getPositionX(),
          this.playerController.getPositionZ(),
          0.65,
          0.9
        );
      }
    }

    // Apply/restore dense turquoise underwater camera fog right before rendering
    this.updateUnderwaterCameraFilter(nightFactor);

    // Step zero-GC procedural Web Audio system (engine RPM, tires, player, world SFX, ambience)
    const camPos = this.debugCamera.camera.position;
    this.camRightScratch.set(1, 0, 0).applyQuaternion(this.debugCamera.camera.quaternion);
    let inDowntown = false;
    let inPark = false;
    const blocks = this.cityData.grid.blocks;
    for (let i = 0; i < blocks.length; i++) {
      const b = blocks[i];
      if (
        camPos.x >= b.bounds.minX - 10 &&
        camPos.x <= b.bounds.maxX + 10 &&
        camPos.z >= b.bounds.minZ - 10 &&
        camPos.z <= b.bounds.maxZ + 10
      ) {
        if (b.zone === 'downtown') inDowntown = true;
        else if (b.zone === 'park') inPark = true;
        break;
      }
    }

    const px = this.playerController.getPositionX();
    const pz = this.playerController.getPositionZ();
    const playerGround = this.collisionWorld.getGroundHeight(px, pz, this.groundScratch);
    const playerInShallowWater = !swimmingNow && this.waterSystem.isWaterArea(px, pz);

    const vx = refVehicle.physics.getPositionX();
    const vz = refVehicle.physics.getPositionZ();
    const vehicleInShallowWater = !refVehicle.isFlooded && this.waterSystem.isWaterArea(vx, vz);

    const af = this.audioFrameScratch;
    af.dt = dt;
    af.listenerX = camPos.x;
    af.listenerY = camPos.y;
    af.listenerZ = camPos.z;
    af.camRightX = this.camRightScratch.x;
    af.camRightZ = this.camRightScratch.z;
    af.waterLineZ = this.waterSystem.bounds.waterLineZ;
    af.nightFactor = nightFactor;
    af.inDowntown = inDowntown;
    af.inPark = inPark;
    af.isUnderwater = this.isCameraUnderwater;
    af.isDriving = this.gameMode === 'drive';
    af.isOnFoot = this.gameMode === 'onfoot';
    af.interactionState = this.vehicleInteraction.getState();
    af.enterSubPhase = this.vehicleInteraction.getEnterSubPhase();
    af.exitSubPhase = this.vehicleInteraction.getExitSubPhase();
    af.playerX = px;
    af.playerZ = pz;
    af.playerSpeedMs = this.playerController.getSpeedMs();
    af.playerVelocityY = this.playerController.getVelocityY();
    af.playerGrounded = this.playerController.getIsGrounded();
    af.playerSprinting = this.playerController.getIsSprinting();
    af.playerSwimming = swimmingNow;
    af.playerBailingOut = this.playerController.isBailingOut();
    af.playerStridePhase = this.playerModel.getStridePhase();
    af.playerSwimPhase = this.playerModel.getSwimPhase();
    af.playerSurface = playerInShallowWater ? 'water_shallow' : playerGround.surface;
    af.vehicleX = vx;
    af.vehicleZ = vz;
    af.vehicleEngineRunning = !refVehicle.isFlooded;
    af.vehicleClass = refVehicle.type;
    af.vehicleId = refVehicle.id;
    af.speedKmh = liveTelemetry.speedKmh;
    af.rpm01 = liveTelemetry.rpm;
    af.throttle = this.gameMode === 'drive' ? this.inputManager.throttle : 0;
    af.gearLabel = liveTelemetry.gearLabel;
    af.isReversing = liveTelemetry.isReversing;
    af.isDrifting = liveTelemetry.isDrifting;
    af.isBurnout = liveTelemetry.isBurnout;
    af.slipIntensity = liveTelemetry.slipIntensity;
    af.slipAngleRad = liveTelemetry.slipAngle;
    af.vehicleSurface = liveTelemetry.surface;
    af.vehicleInShallowWater = vehicleInShallowWater;
    af.vehicleHornActive =
      this.gameMode === 'drive' && !refVehicle.isPoliceVehicle && this.inputManager.horn;
    this.audioManager.update(af);

    // Step 28: Police & Wanted Pursuit System update (0 GC)
    const activeDrvForPolice =
      this.gameMode === 'drive' ? this.vehicleInteraction.getActiveVehicle() : null;
    const plX = activeDrvForPolice
      ? activeDrvForPolice.physics.getPositionX()
      : this.playerController.getPositionX();
    const plZ = activeDrvForPolice
      ? activeDrvForPolice.physics.getPositionZ()
      : this.playerController.getPositionZ();
    const plVx = activeDrvForPolice
      ? activeDrvForPolice.physics.getVelocityX()
      : this.playerController.getVelocityX();
    const plVz = activeDrvForPolice
      ? activeDrvForPolice.physics.getVelocityZ()
      : this.playerController.getVelocityZ();
    const plYaw = activeDrvForPolice
      ? activeDrvForPolice.physics.getYaw()
      : this.playerController.getYaw();
    const plSpeedKmh = activeDrvForPolice
      ? activeDrvForPolice.physics.getSpeedKmh()
      : this.playerController.getSpeedMs() * 3.6;

    this.debugCamera.camera.getWorldDirection(this.camForwardScratch);
    this.policeManager.update({
      dt,
      playerX: plX,
      playerZ: plZ,
      playerVx: plVx,
      playerVz: plVz,
      playerYaw: plYaw,
      playerSpeedKmh: plSpeedKmh,
      playerVehicle: activeDrvForPolice,
      cameraX: camPos.x,
      cameraZ: camPos.z,
      cameraFwdX: this.camForwardScratch.x,
      cameraFwdZ: this.camForwardScratch.z,
      cameraRightX: this.camRightScratch.x,
      cameraRightZ: this.camRightScratch.z,
      nightFactor,
    });

    // Feed live police blips & wanted border flash into 2D RadarRenderer
    const wantedSnap = this.wantedSystem.getSnapshot();
    this.radarRenderer.setPoliceBlips(this.policeManager.getRadarBlips());
    this.radarRenderer.setWantedFlash(
      wantedSnap.wantedLevel > 0 && wantedSnap.phase === 'ACTIVE_CHASE'
    );

    // Throttled civilian traffic courtesy yield near active police siren (~4 Hz)
    const sirenAlert = this.policeManager.getPrimarySirenAlert();
    if (sirenAlert.active) {
      this.policeSirenYieldAccumSec += dt;
      if (this.policeSirenYieldAccumSec >= 0.25) {
        this.policeSirenYieldAccumSec = 0;
        this.trafficManager.notifyPoliceSiren(sirenAlert.x, sirenAlert.z);
      }
    } else {
      this.policeSirenYieldAccumSec = 0;
    }

    this.emitPoliceStateIfChanged(false);

    // Update cinematic speed-sense radial edge blur & crash impact vignette (GPU-only when enabled)
    if (this.impactFlash01 > 0) {
      this.impactFlash01 = Math.max(0, this.impactFlash01 - dt * 2.8);
    }
    const speedSense01 =
      this.gameMode === 'drive'
        ? Math.max(0, Math.min(1, (liveTelemetry.speedKmh - 75) / 135))
        : 0;
    this.postProcessing.setSpeedEffects(speedSense01, this.impactFlash01);

    // 5. Clear single-frame look deltas & edge actions
    this.inputManager.endFrame();

    // 5b. Sync event-driven HDR 3D traffic light lenses & camera-facing night halo billboards (0 GC)
    this.trafficLightVisuals.update(this.debugCamera.camera);

    // 6. Render frame (EffectComposer + UnrealBloomPass + OutputPass + CinematicFinish when ON)
    this.postProcessing.render();

    // 6b. Step 27: Imperative zero-GC 2D Canvas Radar, GPS progress & direct DOM Speedometer
    if (this.gameMode === 'drive') {
      this.callbacks.onSpeedometerFrame?.(
        Math.round(liveTelemetry.speedKmh),
        liveTelemetry.rpm,
        liveTelemetry.gearLabel,
        liveTelemetry.isDrifting,
        liveTelemetry.isReversing
      );
    }
    this.updateRadarAndNavigation(dt, rawFrameMs, refVehicle, liveTelemetry);

    // 7. Emit throttled driving telemetry (~12.5 Hz, strictly within 10-15 Hz budget)
    this.telemetryElapsedMs += rawFrameMs;
    if (!this.hasEmittedInitialTelemetry || this.telemetryElapsedMs >= DRIVE_TELEMETRY_INTERVAL_MS) {
      this.hasEmittedInitialTelemetry = true;
      this.telemetryElapsedMs = 0;
      this.callbacks.onDriveTelemetry?.({
        speedKmh: Math.round(liveTelemetry.speedKmh),
        gearLabel: liveTelemetry.gearLabel,
        rpm: Number(liveTelemetry.rpm.toFixed(3)),
        isBraking: liveTelemetry.isBraking,
        isReversing: liveTelemetry.isReversing,
        isDrifting: liveTelemetry.isDrifting,
        slipIntensity: Number(liveTelemetry.slipIntensity.toFixed(3)),
      });
    }

    // 8. Emit throttled performance stats (<= 4 Hz) using true 3D scene draw calls & triangles
    const sceneDrawCalls = this.postProcessing.sceneDrawCalls;
    const sceneTriangles = this.postProcessing.sceneTriangles;
    const focusPos =
      this.gameMode === 'drive'
        ? refVehicle.rig.root.position
        : this.gameMode === 'onfoot'
          ? this.playerModel.root.position
          : this.debugCamera.camera.position;
    const speed =
      this.gameMode === 'drive'
        ? refVehicle.physics.getSpeedKmh()
        : this.gameMode === 'onfoot'
          ? this.playerController.getSpeedMs() * 3.6
          : this.debugCamera.getCurrentSpeed();

    const activeCarsCount = this.vehicleManager.getVisibleVehicleCount();
    const carBudgetCount =
      1 + this.parkedVehicleManager.maxActiveParked + this.vehicleSpawner.maxManualSpawned;
    const manualCarsCount = this.vehicleSpawner.getManualSpawnCount();
    const trafficActiveCount = this.trafficManager.getActiveCount();
    const trafficPoolCount = this.trafficManager.poolSize;
    const trafficOn = this.trafficManager.isEnabled();
    const pedStats = this.pedestrianManager.getStats();
    const pedsOn = this.pedestrianManager.isEnabled();

    if (!this.hasEmittedInitialStats) {
      this.hasEmittedInitialStats = true;
      const ground = this.collisionWorld.getGroundHeight(
        focusPos.x,
        focusPos.z,
        this.groundScratch
      );
      const timeState = this.dayNightCycle.getUIState();
      this.callbacks.onStatsUpdate?.({
        fps: Math.min(240, Math.max(1, Math.round(1000 / rawFrameMs))),
        frameTimeMs: Number(rawFrameMs.toFixed(1)),
        drawCalls: sceneDrawCalls,
        triangles: sceneTriangles,
        cameraPosition: {
          x: Number(focusPos.x.toFixed(1)),
          y: Number(focusPos.y.toFixed(1)),
          z: Number(focusPos.z.toFixed(1)),
        },
        cameraSpeed: Number(speed.toFixed(1)),
        surface: ground.surface,
        groundHeight: ground.height,
        timeHours: timeState.timeHours,
        timePaused: timeState.paused,
        timeScale: timeState.timeScale,
        timePresetLabel: timeState.nearestPreset.label,
        bloomEnabled: this.postProcessing.isEnabled(),
        activeCars: activeCarsCount,
        carBudget: carBudgetCount,
        manualCars: manualCarsCount,
        trafficActive: trafficActiveCount,
        trafficPool: trafficPoolCount,
        trafficEnabled: trafficOn,
        pedsActive: pedStats.activeCount,
        pedsPool: pedStats.poolSize,
        pedsEnabled: pedsOn,
      });
    } else {
      const stats = this.metricsSampler.sample(
        rawFrameMs,
        sceneDrawCalls,
        sceneTriangles,
        focusPos,
        speed,
        this.groundScratch.surface,
        this.groundScratch.height
      );
      if (stats) {
        const ground = this.collisionWorld.getGroundHeight(
          focusPos.x,
          focusPos.z,
          this.groundScratch
        );
        stats.surface = ground.surface;
        stats.groundHeight = ground.height;
        const timeState = this.dayNightCycle.getUIState();
        stats.timeHours = timeState.timeHours;
        stats.timePaused = timeState.paused;
        stats.timeScale = timeState.timeScale;
        stats.timePresetLabel = timeState.nearestPreset.label;
        stats.bloomEnabled = this.postProcessing.isEnabled();
        stats.activeCars = activeCarsCount;
        stats.carBudget = carBudgetCount;
        stats.manualCars = manualCarsCount;
        stats.trafficActive = trafficActiveCount;
        stats.trafficPool = trafficPoolCount;
        stats.trafficEnabled = trafficOn;
        stats.pedsActive = pedStats.activeCount;
        stats.pedsPool = pedStats.poolSize;
        stats.pedsEnabled = pedsOn;
        this.callbacks.onStatsUpdate?.(stats);
      }
    }

    this.scheduleNextFrame();
  };

  // --- Interaction, Mode & Reset Controls ---

  public getInteractionState(): VehicleInteractionUiState {
    return { ...this.vehicleInteraction.getUiState() };
  }

  public triggerInteract(): boolean {
    if (this.disposed || this.gameMode === 'freecam') return false;
    return this.vehicleInteraction.triggerInteract();
  }

  public getGameMode(): GameMode {
    return this.gameMode;
  }

  public setGameMode(mode: GameMode): GameMode {
    if (this.disposed || this.gameMode === mode) return this.gameMode;
    this.inputManager.resetVirtualInputs();

    if (mode === 'drive') {
      if (this.vehicleInteraction.getState() !== 'DRIVING') {
        const target =
          this.vehicleInteraction.getNearbyVehicle() ??
          this.vehicleInteraction.getLastDrivenVehicle() ??
          this.vehicleManager.vehicles[0];
        this.vehicleInteraction.enterVehicleImmediate(target);
      } else {
        this.cameraManager.setActiveMode('vehicle');
      }
      this.gameMode = 'drive';
      this.lastPlayMode = 'drive';
      this.environmentSystem.update(this.getReferenceVehicle().rig.root.position);
    } else if (mode === 'onfoot') {
      if (this.vehicleInteraction.getState() === 'DRIVING') {
        this.vehicleInteraction.triggerInteract();
      } else {
        this.playerModel.setVisible(true);
        this.cameraManager.setActiveMode('player');
        this.playerCamera.snapToPlayer(this.playerCamera.getYaw());
      }
      this.gameMode = 'onfoot';
      this.lastPlayMode = 'onfoot';
      this.environmentSystem.update(this.playerModel.root.position);
    } else {
      if (this.gameMode === 'drive' || this.gameMode === 'onfoot') {
        this.lastPlayMode = this.gameMode;
      }
      this.gameMode = 'freecam';
      this.cameraManager.setActiveMode('debug');
      this.updateShadowFocusFromCamera();
    }

    this.callbacks.onGameModeChange?.(this.gameMode);
    this.callbacks.onInteractionChange?.(this.getInteractionState());
    this.emitCarTestStateIfChanged(true);
    return this.gameMode;
  }

  public toggleGameMode(): GameMode {
    if (this.gameMode === 'freecam') {
      const returnMode: GameMode =
        this.vehicleInteraction.getState() === 'DRIVING' ? 'drive' : this.lastPlayMode;
      return this.setGameMode(returnMode);
    }
    return this.setGameMode('freecam');
  }

  // --- Step 15: Vehicle Camera View Cycling API ---

  public getVehicleCameraModeDef(): VehicleCameraModeDef {
    return this.cameraManager.getVehicleCameraModeDef();
  }

  public cycleVehicleCameraMode(): VehicleCameraModeDef {
    const next = this.cameraManager.cycleVehicleCameraMode();
    this.callbacks.onVehicleCameraModeChange?.(next);
    return next;
  }

  public setVehicleCameraMode(mode: VehicleCameraModeId): VehicleCameraModeDef {
    const next = this.cameraManager.setVehicleCameraMode(mode);
    this.callbacks.onVehicleCameraModeChange?.(next);
    return next;
  }

  /**
   * Recovers the active/reference vehicle cleanly onto the nearest straight NavigationGraph lane.
   */
  public resetCarToNearestRoad(): void {
    if (this.disposed) return;
    const refVehicle = this.getReferenceVehicle();
    const pose =
      findNearestStraightRoadPose(
        refVehicle.physics.getPositionX(),
        refVehicle.physics.getPositionZ(),
        this.navigationGraph,
        this.cityData.elevations.road
      ) ?? selectShowcaseSpawnPose(this.cityData, this.navigationGraph);

    // Break active skidmark ribbons before teleporting so no stretched line spans the map
    this.skidmarkSystem.breakRibbons();
    this.waterPhysics.resetVehicle(refVehicle.id);
    refVehicle.resetToPose(pose.x, pose.y, pose.z, pose.yaw);
    if (this.gameMode === 'drive') {
      this.cameraManager.snapVehicleCamera();
      this.environmentSystem.update(refVehicle.rig.root.position);
    }
  }

  public resetCamera(): void {
    if (this.disposed) return;
    if (this.gameMode === 'drive') {
      this.resetCarToNearestRoad();
    } else if (this.gameMode === 'onfoot') {
      this.playerCamera.snapToPlayer();
    } else {
      this.cameraManager.resetActiveCamera();
    }
  }

  public setGraphDebugVisible(visible: boolean): void {
    if (this.disposed) return;
    this.graphDebugView.setVisible(visible);
  }

  public setCollidersDebugVisible(visible: boolean): void {
    if (this.disposed) return;
    this.collisionDebugView.setVisible(visible);
  }

  public getNavigationStats(): NavigationGraphStats {
    return this.navigationGraph.getStats();
  }

  public getTimeState(): DayNightUIState {
    return this.dayNightCycle.getUIState();
  }

  public setTimePreset(presetId: TimePresetId, immediate = false): DayNightUIState {
    if (!this.disposed && this.initialized) {
      const shouldImmediate =
        immediate || this.isSimulationPaused || this.appPhase === 'MAIN_MENU' || this.isSoftwareGl;
      this.dayNightCycle.setPreset(presetId, shouldImmediate);
      if (this.isSimulationPaused) {
        this.renderSinglePausedFrame();
      }
    }
    return this.dayNightCycle.getUIState();
  }

  public cycleTimePreset(): TimePresetDef {
    return this.dayNightCycle.cyclePreset();
  }

  public toggleTimePaused(): boolean {
    return this.dayNightCycle.togglePaused();
  }

  public setTimePausedDirect(paused: boolean): boolean {
    if (!this.disposed && this.initialized) {
      this.dayNightCycle.setPaused(paused);
    }
    return this.dayNightCycle.isPaused();
  }

  public setTimeScaleDirect(scale: number): number {
    if (!this.disposed && this.initialized) {
      this.dayNightCycle.setPaused(false);
      this.dayNightCycle.setTimeScale(scale);
    }
    return this.dayNightCycle.getTimeScale();
  }

  public scrubTimeHours(hours: number, commitIbl = false): DayNightUIState {
    if (!this.disposed) {
      this.dayNightCycle.scrubToTime(hours, commitIbl);
    }
    return this.dayNightCycle.getUIState();
  }

  public cycleTimeScale(): number {
    if (this.disposed) return 1;
    return this.dayNightCycle.cycleTimeScale();
  }

  // --- Step 29: AppPhase, Live 3D Main Menu, True Pause, Live Graphics Presets & Teleports ---

  public isInitialized(): boolean {
    return this.initialized;
  }

  public isAutoStartRequested(): boolean {
    return this.autoStartRequested;
  }

  public getAppPhase(): AppPhase {
    return this.appPhase;
  }

  public isPaused(): boolean {
    return this.isSimulationPaused;
  }

  public startGameFromMenu(): void {
    if (this.disposed || !this.initialized) return;
    if (this.appPhase === 'PLAYING' && !this.isSimulationPaused) return;

    this.audioManager.unlockFromGesture();
    this.audioManager.playUiClick();
    this.audioManager.setPaused(false);
    this.inputManager.resetVirtualInputs();
    this.isSimulationPaused = false;
    this.appPhase = 'PLAYING';

    const targetCamMode =
      this.gameMode === 'drive'
        ? 'vehicle'
        : this.gameMode === 'freecam'
          ? 'debug'
          : 'player';

    const transitionDuration = this.isSoftwareGl ? 0 : 0.85;
    this.cameraManager.transitionToMode(targetCamMode, transitionDuration);
    this.lastFrameTimeMs = performance.now();
    this.resumeFirstFrameCap = true;
    this.callbacks.onAppPhaseChange?.('PLAYING');
    if (this.isSoftwareGl) {
      this.cancelScheduledFrame();
      this.rafId = window.requestAnimationFrame(this.tick);
    } else if (this.rafId === null && this.timeoutId === null) {
      this.scheduleNextFrame();
    }
  }

  public setPaused(paused: boolean): void {
    if (this.disposed || !this.initialized) return;
    if (paused) {
      if (this.appPhase !== 'PLAYING') return;
      this.isSimulationPaused = true;
      this.appPhase = 'PAUSED';
      this.cancelScheduledFrame();
      this.inputManager.resetVirtualInputs();
      this.audioManager.setPaused(true);
      this.callbacks.onAppPhaseChange?.('PAUSED');
    } else {
      if (this.appPhase !== 'PAUSED' && !this.isSimulationPaused) return;
      this.isSimulationPaused = false;
      this.appPhase = 'PLAYING';
      this.inputManager.resetVirtualInputs();
      this.audioManager.setPaused(false);
      this.lastFrameTimeMs = performance.now();
      this.resumeFirstFrameCap = true;
      this.callbacks.onAppPhaseChange?.('PLAYING');
      this.scheduleNextFrame();
    }
  }

  public returnToMainMenu(): void {
    if (this.disposed || !this.initialized) return;
    this.clearWantedLevel();
    this.isSimulationPaused = false;
    this.inputManager.resetVirtualInputs();
    this.audioManager.setPaused(false);
    this.appPhase = 'MAIN_MENU';
    this.menuCamera.resetReel();
    this.cameraManager.setActiveMode('menu_flyover');
    this.lastFrameTimeMs = performance.now();
    this.resumeFirstFrameCap = true;
    this.callbacks.onAppPhaseChange?.('MAIN_MENU');
    if (this.rafId === null && this.timeoutId === null) {
      this.scheduleNextFrame();
    }
  }

  public getGraphicsSettings(): GraphicsSettingsConfig {
    return { ...this.graphicsSettings };
  }

  public getRecommendedGraphicsPreset(): GraphicsPresetId {
    return this.recommendedGraphicsPreset;
  }

  public applyGraphicsSettings(
    next: GraphicsSettingsConfig,
    persist = true
  ): GraphicsSettingsConfig {
    this.graphicsSettings = { ...next };
    this.particleScale = next.particleScale;
    if (persist) {
      saveStoredGraphicsSettings(this.graphicsSettings);
    }

    if (this.initialized && !this.disposed) {
      this.debugCamera.camera.far = next.cameraFar;
      this.debugCamera.camera.updateProjectionMatrix();
      this.postProcessing.setEnabled(!this.isSoftwareGl && next.bloomEnabled);
      this.environmentSystem.setShadowQuality(next.shadowQuality, this.isSoftwareGl);
      this.environmentSystem.setFogDistanceMeters(next.fogDistance);
      this.syncWaterWithEnvironment();
      this.trafficManager.setMaxActive(next.trafficDensity);
      this.pedestrianManager.setMaxActive(next.pedestrianDensity);
      this.parkedVehicleManager.setMaxActive(next.parkedDensity);
      this.policeManager.setMaxActive(next.maxPolice);
      this.cameraManager.setSensitivityMultiplier(next.cameraSensitivity);
      this.handleResize();
      if (this.isSimulationPaused) {
        this.renderSinglePausedFrame();
      }
    }

    this.callbacks.onGraphicsSettingsChange?.({ ...this.graphicsSettings });
    return { ...this.graphicsSettings };
  }

  public setGraphicsPreset(preset: GraphicsPresetId, isAutoPreset = false): GraphicsSettingsConfig {
    const built = buildPresetGraphicsSettings(preset, this.isMobileProfile, {
      isAutoPreset,
      cameraSensitivity: this.graphicsSettings.cameraSensitivity,
      showFps: this.graphicsSettings.showFps,
    });
    return this.applyGraphicsSettings(built, true);
  }

  public resetAutoGraphicsPreset(): GraphicsSettingsConfig {
    return this.setGraphicsPreset(this.recommendedGraphicsPreset, true);
  }

  /**
   * Step 30: Resets graphics preset (Auto), audio volumes, and vehicle physics tuning
   * cleanly back to factory defaults and clears persisted overrides in localStorage.
   */
  public resetAllSettingsToDefaults(): GraphicsSettingsConfig {
    clearStoredGraphicsSettings();
    clearStoredAudioSettings();
    clearTuningStorage();

    const defaultGraphics = buildPresetGraphicsSettings(
      this.recommendedGraphicsPreset,
      this.isMobileProfile,
      {
        isAutoPreset: true,
        cameraSensitivity: 1.0,
        showFps: true,
      }
    );
    const applied = this.applyGraphicsSettings(defaultGraphics, true);

    if (this.initialized && !this.disposed) {
      this.audioManager.setMuted(false);
      this.audioManager.setMasterVolume(0.75);
      this.audioManager.setChannelVolumes({ engine: 1.0, sfx: 1.0, ambient: 1.0 });
      this.trafficManager.showVisualHornCues = false;
      this.activePresetId = 'gta_balanced';
      this.resetActiveVehicleToClassDefaults();
    }

    return applied;
  }

  public setAudioChannelVolumes(channels: {
    engineVolume?: number;
    sfxVolume?: number;
    ambientVolume?: number;
  }): void {
    if (this.disposed || !this.initialized) return;
    this.audioManager.setChannelVolumes({
      engine: channels.engineVolume,
      sfx: channels.sfxVolume,
      ambient: channels.ambientVolume,
    });
  }

  public unlockAudioFromGesture(): void {
    if (this.disposed || !this.initialized) return;
    this.audioManager.unlockFromGesture();
  }

  public teleportToCityZone(
    zone: CityTeleportId
  ): { label: string; district: DistrictInfo } | null {
    if (this.disposed || !this.initialized) return null;

    const wfLayout = this.waterfrontBuilder.layout;
    const primaryPier = wfLayout.piers[0] ?? null;
    const parkPond = this.cityData.park.pond;
    const waterLineZ = this.waterSystem.bounds.waterLineZ;

    let targetX = 0;
    let targetZ = -115;
    let label = 'Downtown';

    if (zone === 'waterfront') {
      targetX = primaryPier
        ? (primaryPier.bounds.minX + primaryPier.bounds.maxX) * 0.5
        : 0;
      targetZ = waterLineZ - 32;
      label = 'Набережная и Пирс';
    } else if (zone === 'park') {
      targetX = (parkPond.minX + parkPond.maxX) * 0.5;
      targetZ = parkPond.maxZ + 38;
      label = 'Центральный парк';
    } else if (zone === 'highway') {
      targetX = -210;
      targetZ = waterLineZ - 58;
      label = 'Кольцевое шоссе';
    } else {
      targetX = 0;
      targetZ = -115;
      label = 'Downtown';
    }

    const pose =
      findNearestStraightRoadPose(
        targetX,
        targetZ,
        this.navigationGraph,
        this.cityData.elevations.road
      ) ?? selectShowcaseSpawnPose(this.cityData, this.navigationGraph);

    this.skidmarkSystem.breakRibbons();

    const activeVehicle = this.vehicleInteraction.getActiveVehicle();
    if (this.gameMode === 'drive' && activeVehicle) {
      this.waterPhysics.resetVehicle(activeVehicle.id);
      activeVehicle.repair();
      activeVehicle.resetToPose(pose.x, Math.max(0.08, pose.y), pose.z, pose.yaw);
      this.cameraManager.snapVehicleCamera();
      this.environmentSystem.update(activeVehicle.rig.root.position);
    } else {
      const refCar = this.getReferenceVehicle();
      const playerSide = computePlayerSpawnBesideCar(
        pose.x,
        Math.max(0.08, pose.y),
        pose.z,
        pose.yaw,
        refCar.specs.halfWidth + 1.65
      );
      this.waterPhysics.resetVehicle(refCar.id);
      refCar.repair();
      refCar.resetToPose(pose.x, Math.max(0.08, pose.y), pose.z, pose.yaw);
      this.playerController.setPose(
        playerSide.x,
        Math.max(0.08, playerSide.y),
        playerSide.z,
        pose.yaw
      );
      if (this.gameMode === 'freecam') {
        this.debugCamera.camera.position.set(pose.x, 22, pose.z + 28);
        this.debugCamera.camera.lookAt(pose.x, 2, pose.z);
        this.debugCamera.syncFromCurrentCamera();
        this.updateShadowFocusFromCamera();
      } else {
        this.playerCamera.snapToPlayer(pose.yaw);
        this.environmentSystem.update(this.playerModel.root.position);
      }
    }

    this.currentDistrict = classifyDistrictAt(this.cityData, pose.x, pose.z);
    this.callbacks.onDistrictChange?.(this.currentDistrict);

    if (this.isSimulationPaused) {
      this.renderSinglePausedFrame();
    }

    return { label, district: this.currentDistrict };
  }

  private renderSinglePausedFrame(): void {
    if (this.disposed || !this.initialized) return;
    this.trafficLightVisuals.update(this.debugCamera.camera);
    this.postProcessing.render();
  }

  private tickLiveMenuFrame(dt: number, rawFrameMs: number): void {
    this.incidentBus.update(dt);
    this.trafficLightSystem.update(dt);

    // Advance scenic MenuCamera and focus city streaming around its live point of interest
    this.cameraManager.update(dt, this.inputManager);
    const focus = this.menuCamera.getFocusTarget(this.menuFocusScratch);
    this.debugCamera.camera.getWorldDirection(this.camForwardScratch);

    this.trafficContextScratch.activePlayerVehicleId = null;
    this.trafficContextScratch.playerOnFoot = false;
    this.trafficContextScratch.playerX = focus.x;
    this.trafficContextScratch.playerZ = focus.z;
    this.trafficContextScratch.playerVx = 0;
    this.trafficContextScratch.playerVz = 0;

    this.trafficManager.update(
      dt,
      focus.x,
      focus.z,
      this.camForwardScratch.x,
      this.camForwardScratch.z,
      this.trafficContextScratch
    );

    this.vehicleManager.updateAll(dt, null);
    this.environmentSystem.update(focus);

    this.parkedVehicleManager.update(
      dt,
      focus.x,
      focus.z,
      this.camForwardScratch.x,
      this.camForwardScratch.z,
      null
    );

    if (this.pedestrianManager.isEnabled()) {
      this.pedestrianManager.clearDynamicObstacles();
      this.pedestrianManager.clearHazardVehicles();
      this.pedFrameScratch.dt = dt;
      this.pedFrameScratch.focusX = focus.x;
      this.pedFrameScratch.focusZ = focus.z;
      this.pedFrameScratch.camFwdX = this.camForwardScratch.x;
      this.pedFrameScratch.camFwdZ = this.camForwardScratch.z;
      this.pedFrameScratch.playerX = focus.x;
      this.pedFrameScratch.playerZ = focus.z;
      this.pedFrameScratch.playerInVehicle = false;
      this.pedestrianManager.update(this.pedFrameScratch);
    }

    this.dayNightCycle.update(dt);
    this.cityBuilder.update(dt);
    this.waterSystem.update(dt);

    const nightFactor = this.dayNightCycle.getNightFactor();
    this.waterVFX.syncEnvironment(
      this.environmentSystem.sunLight.color,
      this.environmentSystem.fog.color,
      nightFactor
    );
    this.waterVFX.update(dt, this.debugCamera.camera);

    this.environmentSystem.getSunDirection(this.sunDirScratch);
    this.coastalBirds.syncEnvironment(
      this.sunDirScratch,
      this.environmentSystem.sunLight.color,
      this.environmentSystem.fog.color,
      this.environmentSystem.fog.density,
      nightFactor
    );
    this.coastalBirds.update(dt, nightFactor);

    // Gentle ocean & city ambience in Main Menu (engine/footsteps completely silent)
    const camPos = this.debugCamera.camera.position;
    this.camRightScratch.set(1, 0, 0).applyQuaternion(this.debugCamera.camera.quaternion);
    const af = this.audioFrameScratch;
    af.dt = dt;
    af.listenerX = camPos.x;
    af.listenerY = camPos.y;
    af.listenerZ = camPos.z;
    af.camRightX = this.camRightScratch.x;
    af.camRightZ = this.camRightScratch.z;
    af.waterLineZ = this.waterSystem.bounds.waterLineZ;
    af.nightFactor = nightFactor;
    af.inDowntown = focus.z < -40;
    af.inPark = false;
    af.isUnderwater = false;
    af.isDriving = false;
    af.isOnFoot = false;
    af.playerSpeedMs = 0;
    af.vehicleEngineRunning = false;
    af.speedKmh = 0;
    af.throttle = 0;
    af.isDrifting = false;
    af.isBurnout = false;
    af.slipIntensity = 0;
    af.vehicleHornActive = false;
    this.audioManager.update(af);

    this.postProcessing.setSpeedEffects(0, 0);
    this.inputManager.endFrame();
    this.trafficLightVisuals.update(this.debugCamera.camera);
    this.postProcessing.render();

    // Keep lightweight time/FPS stats synced for Main Menu display
    const stats = this.metricsSampler.sample(
      rawFrameMs,
      this.postProcessing.sceneDrawCalls,
      this.postProcessing.sceneTriangles,
      focus,
      0,
      'road',
      0
    );
    if (stats) {
      const timeState = this.dayNightCycle.getUIState();
      stats.fps = Math.max(1, stats.fps);
      stats.timeHours = timeState.timeHours;
      stats.timePaused = timeState.paused;
      stats.timeScale = timeState.timeScale;
      stats.timePresetLabel = timeState.nearestPreset.label;
      stats.bloomEnabled = this.postProcessing.isEnabled();
      this.callbacks.onStatsUpdate?.(stats);
    }
  }

  public isBloomEnabled(): boolean {
    return this.postProcessing.isEnabled();
  }

  public setBloomEnabled(enabled: boolean): void {
    if (this.disposed) return;
    this.postProcessing.setEnabled(enabled);
  }

  public toggleBloom(): boolean {
    const next = !this.postProcessing.isEnabled();
    this.postProcessing.setEnabled(next);
    return next;
  }

  public isAudioMuted(): boolean {
    return this.audioManager.isMuted();
  }

  public isAudioUnlocked(): boolean {
    return this.audioManager.isUnlocked();
  }

  public getAudioVolume(): number {
    return this.audioManager.getMasterVolume();
  }

  public getAudioUIState(): AudioUIState {
    return this.audioManager.getUIState();
  }

  public setAudioMuted(muted: boolean): boolean {
    if (this.disposed) return this.audioManager.isMuted();
    const next = this.audioManager.setMuted(muted);
    this.trafficManager.showVisualHornCues = next;
    return next;
  }

  public toggleAudioMuted(): boolean {
    if (this.disposed) return this.audioManager.isMuted();
    const next = this.audioManager.toggleMuted();
    this.trafficManager.showVisualHornCues = next;
    return next;
  }

  public setAudioVolume(volume01: number): number {
    if (this.disposed) return this.audioManager.getMasterVolume();
    const next = this.audioManager.setMasterVolume(volume01);
    this.trafficManager.showVisualHornCues = this.audioManager.isMuted();
    return next;
  }

  public playUiClick(): void {
    if (!this.disposed) {
      this.audioManager.playUiClick();
    }
  }

  public setPoliceSirenState(active: boolean, intensity01: number, x: number, z: number): void {
    if (!this.disposed) {
      this.audioManager.setPoliceSirenState(active, intensity01, x, z);
    }
  }

  public isTrafficEnabled(): boolean {
    return this.trafficManager.isEnabled();
  }

  public setTrafficEnabled(enabled: boolean): void {
    if (this.disposed) return;
    this.trafficManager.setEnabled(enabled);
  }

  public toggleTraffic(): boolean {
    const next = !this.trafficManager.isEnabled();
    this.trafficManager.setEnabled(next);
    return next;
  }

  public getTrafficStats(): TrafficStatsSnapshot {
    return this.trafficManager.getSnapshot();
  }

  public isTrafficAiRaysVisible(): boolean {
    return this.trafficManager.isAiRaysDebugVisible();
  }

  public setTrafficAiRaysVisible(visible: boolean): void {
    if (this.disposed) return;
    this.trafficManager.setAiRaysDebugVisible(visible);
    this.pedestrianManager.setDebugVisible(visible);
  }

  public toggleTrafficAiRays(): boolean {
    const next = !this.trafficManager.isAiRaysDebugVisible();
    this.trafficManager.setAiRaysDebugVisible(next);
    this.pedestrianManager.setDebugVisible(next);
    return next;
  }

  public isPedestriansEnabled(): boolean {
    return this.pedestrianManager.isEnabled();
  }

  public setPedestriansEnabled(enabled: boolean): void {
    if (this.disposed) return;
    this.pedestrianManager.setEnabled(enabled);
    if (enabled && this.pedestrianManager.getStats().activeCount === 0) {
      const pos =
        this.gameMode === 'drive'
          ? this.getReferenceVehicle().rig.root.position
          : this.gameMode === 'onfoot'
            ? this.playerModel.root.position
            : this.debugCamera.camera.position;
      this.pedestrianManager.initialWarmup(pos.x, pos.z);
    }
  }

  public togglePedestrians(): boolean {
    const next = !this.pedestrianManager.isEnabled();
    this.setPedestriansEnabled(next);
    return next;
  }

  private collectCombinedVehicleObstacles(): readonly DynamicVehicleObstacle[] {
    const out = this.combinedObstaclesScratch;
    out.length = 0;
    const fleetObs = this.vehicleManager.getDynamicObstacles();
    for (let i = 0; i < fleetObs.length; i++) {
      out.push(fleetObs[i]);
    }
    const trafficObs = this.trafficManager.getActiveObstacles();
    for (let i = 0; i < trafficObs.length; i++) {
      out.push(trafficObs[i]);
    }
    return out;
  }

  // --- Showroom [Car] Optics & Paint API ---

  public getCarTestState(): CarTestUIState {
    const ref = this.getReferenceVehicle();
    const paint = ref.rig.getCurrentPaintPreset();
    return {
      vehicleId: ref.id,
      vehicleType: ref.type,
      vehicleName: ref.displayName,
      paintName: paint.name,
      paintCssHex: paint.cssHex,
      headlightsManual: ref.rig.isManualHeadlightsOn(),
      hazard: ref.rig.getTurnSignal() === 'hazard',
    };
  }

  public cycleCarPaint(): CarTestUIState {
    if (!this.disposed) {
      this.getReferenceVehicle().rig.cyclePaintColor();
    }
    return this.getCarTestState();
  }

  public toggleCarHeadlights(): CarTestUIState {
    if (!this.disposed) {
      const rig = this.getReferenceVehicle().rig;
      rig.setManualHeadlights(!rig.isManualHeadlightsOn());
    }
    return this.getCarTestState();
  }

  public toggleCarHazard(): CarTestUIState {
    if (!this.disposed) {
      const rig = this.getReferenceVehicle().rig;
      const next = rig.getTurnSignal() === 'hazard' ? 'off' : 'hazard';
      rig.setTurnSignal(next);
    }
    return this.getCarTestState();
  }

  // --- Step 14 & 18: Live Vehicle Physics Tuning & Telemetry Snapshot API ---

  public getActiveVehicleConfig(): VehiclePhysicsConfig {
    return cloneVehicleConfig(this.getReferenceVehicle().physics.config);
  }

  public getActivePresetId(): VehiclePresetId {
    return this.activePresetId;
  }

  public applyVehicleConfig(config: VehiclePhysicsConfig, presetId?: VehiclePresetId): void {
    if (this.disposed) return;
    if (presetId) {
      this.activePresetId = presetId;
    }
    this.getReferenceVehicle().physics.applyConfig(config);
  }

  public resetActiveVehicleToClassDefaults(): VehiclePhysicsConfig {
    const ref = this.getReferenceVehicle();
    const classDefault = cloneVehicleConfig(ref.baseConfig);
    if (!this.disposed) {
      ref.physics.applyConfig(classDefault);
    }
    return classDefault;
  }

  public getVehicleTelemetrySnapshot(out: VehicleTelemetrySnapshot): VehicleTelemetrySnapshot {
    return this.getReferenceVehicle().physics.getTelemetrySnapshot(out);
  }

  // --- Step 20: Quick Garage & Safe Spawner API ---

  public getGarageState(): GarageUIState {
    const active = this.vehicleInteraction.getActiveVehicle();
    const nearby = this.vehicleInteraction.getNearbyVehicle();
    const paintTarget = active ?? nearby;
    const flipTarget = active ?? nearby ?? this.vehicleInteraction.getLastDrivenVehicle();

    return {
      activeVehicleCount: this.vehicleManager.getVisibleVehicleCount(),
      maxVehicleBudget:
        1 + this.parkedVehicleManager.maxActiveParked + this.vehicleSpawner.maxManualSpawned,
      manualSpawnCount: this.vehicleSpawner.getManualSpawnCount(),
      maxManualSpawn: this.vehicleSpawner.maxManualSpawned,
      canRepaintCurrent: paintTarget !== null,
      currentVehicleLabel: paintTarget ? paintTarget.displayName : null,
      canFlipCurrent: flipTarget !== null,
    };
  }

  public spawnVehicleFromGarage(
    manifestId: string,
    paintHex: number,
    paintName: string,
    enterImmediately: boolean
  ): string {
    if (this.disposed) return '';

    const activeVehicle = this.vehicleInteraction.getActiveVehicle();
    let originX = this.playerController.getPositionX();
    let originZ = this.playerController.getPositionZ();
    let lookYaw = this.playerController.getYaw();

    if (this.gameMode === 'drive' && activeVehicle) {
      originX = activeVehicle.physics.getPositionX();
      originZ = activeVehicle.physics.getPositionZ();
      lookYaw = activeVehicle.physics.getYaw();
    } else if (this.gameMode === 'freecam') {
      originX = this.debugCamera.camera.position.x;
      originZ = this.debugCamera.camera.position.z;
      this.debugCamera.camera.getWorldDirection(this.camForwardScratch);
      lookYaw = Math.atan2(this.camForwardScratch.x, this.camForwardScratch.z);
    } else {
      // On foot: use camera gaze direction so car appears right in front of what player is looking at!
      this.debugCamera.camera.getWorldDirection(this.camForwardScratch);
      if (Math.hypot(this.camForwardScratch.x, this.camForwardScratch.z) > 0.05) {
        lookYaw = Math.atan2(this.camForwardScratch.x, this.camForwardScratch.z);
      }
    }

    const res = this.vehicleSpawner.spawnVehicle({
      manifestId,
      originX,
      originZ,
      lookYaw,
      paintHex,
      paintName,
      activeDrivenVehicleId: activeVehicle?.id ?? null,
    });

    if (enterImmediately) {
      this.skidmarkSystem.breakRibbons();
      this.vehicleInteraction.enterVehicleImmediate(res.vehicle);
      this.gameMode = 'drive';
      this.lastPlayMode = 'drive';
      this.cameraManager.snapVehicleCamera();
      this.environmentSystem.update(res.vehicle.rig.root.position);
      this.callbacks.onGameModeChange?.('drive');
    }

    this.emitCarTestStateIfChanged(true);
    this.audioManager.playRepairSound();
    return res.pose.usedRoadFallback
      ? `Заспавнено на ближайшей дороге: ${res.vehicle.displayName}`
      : `Заспавнено: ${res.vehicle.displayName}`;
  }

  public paintActiveOrNearbyVehicle(paintHex: number, paintName: string): string | null {
    if (this.disposed) return null;
    const active = this.vehicleInteraction.getActiveVehicle();
    const target = this.vehicleSpawner.paintActiveOrNearbyVehicle(
      paintHex,
      paintName,
      active,
      this.playerController.getPositionX(),
      this.playerController.getPositionZ(),
      5.2
    );
    if (!target) return null;
    this.emitCarTestStateIfChanged(true);
    this.audioManager.playRepairSound();
    return `Перекрашено: ${paintName}`;
  }

  public flipActiveVehicle(): string | null {
    if (this.disposed) return null;
    const target =
      this.vehicleInteraction.getActiveVehicle() ??
      this.vehicleInteraction.getNearbyVehicle() ??
      this.vehicleInteraction.getLastDrivenVehicle();
    if (!target) return null;

    this.skidmarkSystem.breakRibbons();
    this.vehicleSpawner.flipVehicle(target);
    target.repair();
    if (this.gameMode === 'drive' && this.vehicleInteraction.getActiveVehicle() === target) {
      this.cameraManager.snapVehicleCamera();
    }
    this.audioManager.playRepairSound();
    return `Поставлено на колёса: ${target.displayName}`;
  }

  // --- Step 27: Rotating GTA Radar, GPS Pathfinder, District & Vehicle Durability API ---

  public attachRadarCanvas(canvas: HTMLCanvasElement | null): void {
    if (this.disposed) return;
    this.radarRenderer.attachCanvas(canvas);
    if (canvas && this.initialized && (this.appPhase === 'PLAYING' || this.appPhase === 'PAUSED')) {
      const refVehicle = this.getReferenceVehicle();
      const liveTelemetry = refVehicle.physics.getTelemetry(this.telemetryScratch);
      this.updateRadarAndNavigation(0.016, 16, refVehicle, liveTelemetry);
    }
  }

  public setRadarExpanded(expanded: boolean): void {
    this.radarExpanded = expanded;
  }

  public setRadarMobileLayout(isMobile: boolean): void {
    this.radarMobileLayout = isMobile;
  }

  public getMinimapBaker(): MinimapBaker {
    return this.minimapBaker;
  }

  public getCurrentDistrict(): DistrictInfo {
    return this.currentDistrict;
  }

  public getActiveGpsRoute(): GPSRoute | null {
    return this.activeGpsRoute;
  }

  public getActiveVehicleHealth01(): number {
    const active =
      this.vehicleInteraction.getActiveVehicle() ??
      this.vehicleInteraction.getNearbyVehicle() ??
      this.getReferenceVehicle();
    return active.getHealth01();
  }

  public repairActiveVehicle(): boolean {
    if (this.disposed) return false;
    const target =
      this.vehicleInteraction.getActiveVehicle() ??
      this.vehicleInteraction.getNearbyVehicle();
    if (!target || target.getHealth01() >= 0.995) {
      return false;
    }
    target.repair();
    this.audioManager.playRepairSound();
    this.lastEmittedVehicleHealthPct = 100;
    this.callbacks.onHudStatusChange?.({
      vehicleHealth01: 1,
      isSprinting: this.lastEmittedSprinting,
    });
    return true;
  }

  public setGpsWaypoint(worldX: number, worldZ: number): GPSRoute | null {
    if (this.disposed) return null;
    const refVehicle = this.getReferenceVehicle();
    const startX =
      this.gameMode === 'drive'
        ? refVehicle.physics.getPositionX()
        : this.gameMode === 'onfoot'
          ? this.playerController.getPositionX()
          : this.debugCamera.camera.position.x;
    const startZ =
      this.gameMode === 'drive'
        ? refVehicle.physics.getPositionZ()
        : this.gameMode === 'onfoot'
          ? this.playerController.getPositionZ()
          : this.debugCamera.camera.position.z;

    const route = this.gpsPathfinder.computeRoute(startX, startZ, worldX, worldZ);
    this.activeGpsRoute = route;
    this.lastGpsRerouteAtSec = this.gpsElapsedSec;
    if (route) {
      const distRounded = Math.round(route.totalDistanceMeters);
      this.lastEmittedGpsDistRounded = distRounded;
      this.callbacks.onGpsStateChange?.(true, distRounded);
    } else {
      this.lastEmittedGpsDistRounded = -1;
      this.callbacks.onGpsStateChange?.(false, null);
    }
    return route;
  }

  public clearGpsWaypoint(): void {
    this.gpsPathfinder.clearRoute();
    this.activeGpsRoute = null;
    this.lastEmittedGpsDistRounded = -1;
    this.callbacks.onGpsStateChange?.(false, null);
  }

  public getFullMapSnapshot(): FullMapSnapshot {
    const refVehicle = this.getReferenceVehicle();
    let px = this.playerController.getPositionX();
    let pz = this.playerController.getPositionZ();
    let pyaw = this.playerController.getYaw();

    if (this.gameMode === 'drive') {
      px = refVehicle.physics.getPositionX();
      pz = refVehicle.physics.getPositionZ();
      pyaw = refVehicle.physics.getYaw();
    } else if (this.gameMode === 'freecam') {
      px = this.debugCamera.camera.position.x;
      pz = this.debugCamera.camera.position.z;
      this.debugCamera.camera.getWorldDirection(this.camForwardScratch);
      pyaw = Math.atan2(this.camForwardScratch.x, this.camForwardScratch.z);
    }

    const activeId =
      this.gameMode === 'drive' ? this.vehicleInteraction.getActiveVehicle()?.id ?? null : null;
    const personal: RadarVehicleBlip[] = [];
    const fleet = this.vehicleManager.vehicles;
    for (let i = 0; i < fleet.length && personal.length < 3; i++) {
      const v = fleet[i];
      if (!v.rig.root.visible || v.id === activeId) continue;
      const tag = this.parkedVehicleManager.getVehicleTag(v.id);
      if (tag !== 'parked') {
        personal.push({
          x: v.physics.getPositionX(),
          z: v.physics.getPositionZ(),
          yaw: v.physics.getYaw(),
          isHazard: false,
        });
      }
    }

    let gpsDist: number | null = null;
    if (this.activeGpsRoute) {
      const prog = this.gpsPathfinder.evaluateProgress(px, pz, this.gpsProgressScratch);
      gpsDist = Math.round(prog.remainingMeters);
    }

    return {
      playerX: px,
      playerZ: pz,
      playerYaw: pyaw,
      personalVehicles: personal,
      policeBlips: this.policeManager.getRadarBlips().slice(),
      gpsRoute: this.activeGpsRoute,
      gpsDistanceMeters: gpsDist,
    };
  }

  /** Step 28: Debug & UI methods for Wanted Level & Police Pursuit control. */
  public addDebugWantedStar(): WantedLevel {
    const activeV = this.vehicleInteraction.getActiveVehicle();
    const x =
      this.gameMode === 'drive' && activeV
        ? activeV.physics.getPositionX()
        : this.playerController.getPositionX();
    const z =
      this.gameMode === 'drive' && activeV
        ? activeV.physics.getPositionZ()
        : this.playerController.getPositionZ();
    return this.wantedSystem.addDebugStar(x, z);
  }

  public clearWantedLevel(): void {
    this.wantedSystem.clearWanted();
    this.policeManager.recallAllUnits();
    this.emitPoliceStateIfChanged(true);
  }

  public getPoliceUIState(): PoliceUIState {
    const snap = this.wantedSystem.getSnapshot();
    return {
      wantedLevel: snap.wantedLevel,
      phase: snap.phase,
      evasionProgress01: snap.evasionProgress01,
      arrestProgress01: snap.arrestProgress01,
      copsActive: this.policeManager.getActiveCount(),
      copsMax: this.policeManager.maxPoolSize,
      playerSirenOn: this.policeManager.isPlayerPoliceSirenActive(),
    };
  }

  private emitPoliceStateIfChanged(force: boolean): void {
    const snap = this.wantedSystem.getSnapshot();
    const copsActive = this.policeManager.getActiveCount();
    const evadeBucket = Math.round(snap.evasionProgress01 * 50);
    const arrestBucket = Math.round(snap.arrestProgress01 * 50);
    const sirenOn = this.policeManager.isPlayerPoliceSirenActive() ? 1 : 0;
    const key = `${snap.wantedLevel}|${snap.phase}|${copsActive}|${evadeBucket}|${arrestBucket}|${sirenOn}`;
    if (!force && key === this.lastEmittedPoliceKey) return;
    this.lastEmittedPoliceKey = key;
    this.callbacks.onPoliceStateChange?.({
      wantedLevel: snap.wantedLevel,
      phase: snap.phase,
      evasionProgress01: snap.evasionProgress01,
      arrestProgress01: snap.arrestProgress01,
      copsActive,
      copsMax: this.policeManager.maxPoolSize,
      playerSirenOn: sirenOn === 1,
    });
  }

  private handleBustedRespawn(): void {
    this.policeManager.recallAllUnits();

    // If driving, exit cleanly to on-foot and park & repair the player's car right beside Downtown spawn
    const activeV = this.vehicleInteraction.getActiveVehicle();
    if (activeV) {
      activeV.setDriverPresent(false);
      activeV.repair();
      this.vehicleManager.setActiveVehicle(null);
      this.vehicleInteraction.triggerInteract();
    }

    const sp = this.safeDowntownSpawn;
    this.playerController.setPose(sp.x, sp.y, sp.z, sp.yaw);
    this.gameMode = 'onfoot';
    this.lastPlayMode = 'onfoot';
    this.cameraManager.setActiveMode('player');
    this.playerCamera.snapToPlayer();
    this.callbacks.onGameModeChange?.('onfoot');

    const refCar = activeV ?? this.getReferenceVehicle();
    if (refCar && !refCar.isPoliceVehicle) {
      const roadPose = findNearestStraightRoadPose(
        sp.x + 4,
        sp.z + 4,
        this.navigationGraph,
        0.05
      );
      refCar.repair();
      if (roadPose) {
        refCar.resetToPose(roadPose.x, Math.max(0.05, roadPose.y), roadPose.z, roadPose.yaw);
      }
    }
  }

  /** Step 28 reserve API: feed active police cruisers into the rotating radar. */
  public setPoliceBlips(blips: readonly RadarPoliceBlip[]): void {
    this.radarRenderer.setPoliceBlips(blips);
  }

  /** Step 28 reserve API: trigger red/blue wanted perimeter pulse on radar. */
  public setWantedFlash(active: boolean): void {
    this.radarRenderer.setWantedFlash(active);
  }

  private updateRadarAndNavigation(
    dt: number,
    rawFrameMs: number,
    refVehicle: VehicleInstance,
    liveTelemetry: VehicleTelemetry
  ): void {
    this.gpsElapsedSec += dt;

    let playerX = this.playerController.getPositionX();
    let playerZ = this.playerController.getPositionZ();
    let playerYaw = this.playerController.getYaw();
    const isDriving = this.gameMode === 'drive';

    if (isDriving) {
      playerX = refVehicle.physics.getPositionX();
      playerZ = refVehicle.physics.getPositionZ();
      playerYaw = refVehicle.physics.getYaw();
    } else if (this.gameMode === 'freecam') {
      playerX = this.debugCamera.camera.position.x;
      playerZ = this.debugCamera.camera.position.z;
      this.debugCamera.camera.getWorldDirection(this.camForwardScratch);
      playerYaw = Math.atan2(this.camForwardScratch.x, this.camForwardScratch.z);
    }

    this.debugCamera.camera.getWorldDirection(this.camForwardScratch);
    let camFwdX = this.camForwardScratch.x;
    let camFwdZ = this.camForwardScratch.z;
    if (camFwdX * camFwdX + camFwdZ * camFwdZ < 1e-4) {
      camFwdX = Math.sin(playerYaw);
      camFwdZ = Math.cos(playerYaw);
    }

    // Populate zero-GC vehicle blip pools
    const activeDrivenId = isDriving ? this.vehicleInteraction.getActiveVehicle()?.id ?? null : null;
    let personalCount = 0;
    let parkedCount = 0;
    const fleet = this.vehicleManager.vehicles;
    for (let i = 0; i < fleet.length; i++) {
      const v = fleet[i];
      if (!v.rig.root.visible || v.id === activeDrivenId) continue;
      const tag = this.parkedVehicleManager.getVehicleTag(v.id);
      if (tag === 'parked') {
        if (!isDriving && parkedCount < this.parkedBlipsScratch.length) {
          const slot = this.parkedBlipsScratch[parkedCount++];
          slot.x = v.physics.getPositionX();
          slot.z = v.physics.getPositionZ();
          slot.yaw = v.physics.getYaw();
          slot.isHazard = false;
        }
      } else if (personalCount < this.personalBlipsScratch.length) {
        const slot = this.personalBlipsScratch[personalCount++];
        slot.x = v.physics.getPositionX();
        slot.z = v.physics.getPositionZ();
        slot.yaw = v.physics.getYaw();
        slot.isHazard = false;
      }
    }

    let trafficCount = 0;
    if (this.trafficManager.isEnabled()) {
      const pool = this.trafficManager.getPool();
      const rangeSq = this.radarExpanded ? 260 * 260 : 185 * 185;
      for (let i = 0; i < pool.length && trafficCount < this.trafficBlipsScratch.length; i++) {
        const tv = pool[i];
        if (!tv.isActive()) continue;
        const dx = tv.pose.x - playerX;
        const dz = tv.pose.z - playerZ;
        if (dx * dx + dz * dz > rangeSq) continue;
        const slot = this.trafficBlipsScratch[trafficCount++];
        slot.x = tv.pose.x;
        slot.z = tv.pose.z;
        slot.yaw = tv.pose.yaw;
        slot.isHazard = tv.getState() === 'DYNAMIC_CRASHED';
      }
    }

    const rf = this.radarFrameScratch;
    rf.dt = dt;
    rf.playerX = playerX;
    rf.playerZ = playerZ;
    rf.playerYaw = playerYaw;
    rf.camFwdX = camFwdX;
    rf.camFwdZ = camFwdZ;
    rf.isDriving = isDriving;
    rf.speedKmh = isDriving ? liveTelemetry.speedKmh : 0;
    rf.expanded = this.radarExpanded;
    rf.isMobileCompact = this.radarMobileLayout;
    rf.gpsRoute = this.activeGpsRoute;
    rf.personalVehicleCount = personalCount;
    rf.trafficVehicleCount = trafficCount;
    rf.parkedVehicleCount = parkedCount;

    this.radarRenderer.render(rf);

    // Throttled (~4 Hz) district detection, GPS off-route / arrival, and vehicle HP bar sync
    this.navHudElapsedMs += rawFrameMs;
    if (this.navHudElapsedMs < 240) return;
    this.navHudElapsedMs = 0;

    const nextDistrict = classifyDistrictAt(this.cityData, playerX, playerZ);
    if (nextDistrict.id !== this.currentDistrict.id) {
      this.currentDistrict = nextDistrict;
      this.callbacks.onDistrictChange?.(nextDistrict);
    }

    if (this.activeGpsRoute) {
      const prog = this.gpsPathfinder.evaluateProgress(
        playerX,
        playerZ,
        this.gpsProgressScratch
      );
      if (prog.arrived) {
        this.gpsPathfinder.clearRoute();
        this.activeGpsRoute = null;
        this.lastEmittedGpsDistRounded = -1;
        this.audioManager.playRepairSound();
        this.callbacks.onGpsStateChange?.(false, null);
        this.callbacks.onGpsArrival?.();
      } else {
        if (
          prog.offRouteMeters > GPS_OFF_ROUTE_REROUTE_M &&
          this.gpsElapsedSec - this.lastGpsRerouteAtSec >= 1.5
        ) {
          this.lastGpsRerouteAtSec = this.gpsElapsedSec;
          const rerouted = this.gpsPathfinder.rerouteFrom(playerX, playerZ);
          if (rerouted) {
            this.activeGpsRoute = rerouted;
          }
        }
        const distRounded = Math.max(0, Math.round(prog.remainingMeters));
        if (Math.abs(distRounded - this.lastEmittedGpsDistRounded) >= 5) {
          this.lastEmittedGpsDistRounded = distRounded;
          this.callbacks.onGpsStateChange?.(true, distRounded);
        }
      }
    }

    const hp01 = isDriving ? refVehicle.getHealth01() : 1;
    const hpPct = Math.round(hp01 * 100);
    const sprinting = !isDriving && this.playerController.getIsSprinting();
    if (hpPct !== this.lastEmittedVehicleHealthPct || sprinting !== this.lastEmittedSprinting) {
      this.lastEmittedVehicleHealthPct = hpPct;
      this.lastEmittedSprinting = sprinting;
      this.callbacks.onHudStatusChange?.({
        vehicleHealth01: hp01,
        isSprinting: sprinting,
      });
    }
  }

  public clearExtraSpawnedVehicles(): string {
    if (this.disposed) return '';
    const activeId = this.vehicleInteraction.getActiveVehicle()?.id ?? null;
    const removed = this.vehicleSpawner.clearExtraVehicles(activeId);
    this.emitCarTestStateIfChanged(true);
    return removed > 0 ? `Удалено авто: ${removed}` : 'Лишних заспавненных авто нет';
  }

  public syncWaterWithEnvironment(): void {
    if (this.disposed) return;
    this.environmentSystem.getSunDirection(this.sunDirScratch);
    this.waterSystem.syncEnvironment(
      this.sunDirScratch,
      this.environmentSystem.sunLight.color,
      this.environmentSystem.hemiLight.color,
      this.environmentSystem.fog.color,
      this.environmentSystem.fog.density
    );
  }

  /**
   * Detects when the active camera dips beneath the live wave surface and switches
   * scene fog + water shader fog to a dense turquoise underwater volume (~28m visibility),
   * restoring crisp sky & atmosphere instantaneously upon surfacing (0 GC).
   */
  private updateUnderwaterCameraFilter(nightFactor: number): void {
    const camPos = this.debugCamera.camera.position;
    const wi = this.waterSystem.getWaterInfo(camPos.x, camPos.z, this.camWaterScratch);
    const underwaterNow = wi.isWater && wi.depth > 0.15 && camPos.y < wi.surfaceY - 0.04;

    if (underwaterNow) {
      if (!this.isCameraUnderwater) {
        this.isCameraUnderwater = true;
        this.savedFogColorScratch.copy(this.environmentSystem.fog.color);
        this.savedFogDensity = this.environmentSystem.fog.density;
        this.savedSceneBackground = this.scene.background;
        this.environmentSystem.setSkyVisible(false);
        this.dayNightCycle.root.visible = false;
        this.callbacks.onUnderwaterChange?.(true);
      }

      // Rich clear turquoise underwater fog in daylight, deep marine blue-teal at night
      const nf = Math.max(0, Math.min(1, nightFactor));
      const r = 0.055 * (1 - nf * 0.72);
      const g = 0.36 * (1 - nf * 0.72);
      const b = 0.46 * (1 - nf * 0.65);
      this.underwaterFogColorScratch.setRGB(r, g, b);

      const underwaterDensity = 0.056; // ~28-32m crisp underwater visibility
      this.environmentSystem.fog.color.copy(this.underwaterFogColorScratch);
      this.environmentSystem.fog.density = underwaterDensity;
      this.scene.fog = this.environmentSystem.fog;
      this.scene.background = this.underwaterFogColorScratch;
      this.waterSystem.applyFogOverride(this.underwaterFogColorScratch, underwaterDensity);
    } else if (this.isCameraUnderwater) {
      this.isCameraUnderwater = false;
      this.environmentSystem.setSkyVisible(true);
      this.dayNightCycle.root.visible = true;
      this.environmentSystem.fog.color.copy(this.savedFogColorScratch);
      this.environmentSystem.fog.density = this.savedFogDensity;
      this.scene.fog = this.environmentSystem.fog;
      this.scene.background = this.savedSceneBackground;
      this.waterSystem.applyFogOverride(this.savedFogColorScratch, this.savedFogDensity);
      this.callbacks.onUnderwaterChange?.(false);
    }
  }

  private updateShadowFocusFromCamera(): void {
    const cam = this.debugCamera.camera;
    cam.getWorldDirection(this.camForwardScratch);
    const fx = this.camForwardScratch.x;
    const fz = this.camForwardScratch.z;
    const horizLen = Math.hypot(fx, fz);

    // Project shadow focus slightly ahead of camera onto ground plane (0..85m based on altitude)
    const lookAhead = Math.min(85, Math.max(12, cam.position.y * 0.72));
    if (horizLen > 1e-4) {
      this.shadowFocusScratch.set(
        cam.position.x + (fx / horizLen) * lookAhead,
        0,
        cam.position.z + (fz / horizLen) * lookAhead
      );
    } else {
      this.shadowFocusScratch.set(cam.position.x, 0, cam.position.z);
    }

    this.environmentSystem.update(this.shadowFocusScratch);
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    this.cancelScheduledFrame();

    window.removeEventListener('resize', this.scheduleDebouncedResize);
    window.removeEventListener('orientationchange', this.handleOrientationChange);
    window.visualViewport?.removeEventListener('resize', this.scheduleDebouncedResize);
    if (this.resizeObserver) {
      this.resizeObserver.disconnect();
      this.resizeObserver = null;
    }

    const canvas = this.renderer.domElement;
    canvas.removeEventListener('webglcontextlost', this.handleContextLost, false);
    canvas.removeEventListener('webglcontextrestored', this.handleContextRestored, false);

    this.inputManager?.dispose();
    this.radarRenderer?.dispose();
    this.minimapBaker?.dispose();
    this.gpsPathfinder?.dispose();
    this.dayNightCycle?.dispose();
    this.postProcessing?.dispose();
    this.tireSmokeSystem?.dispose();
    this.skidmarkSystem?.dispose();
    this.playerModel?.dispose();
    this.policeManager?.dispose();
    this.wantedSystem?.dispose();
    this.pedestrianManager?.dispose();
    this.audioManager?.dispose();
    this.incidentBus?.dispose();
    this.destructibleManager?.dispose();
    this.trafficLightVisuals?.dispose();
    this.trafficLightSystem?.dispose();
    this.trafficManager?.dispose();
    this.vehicleSpawner?.dispose();
    this.parkedVehicleManager?.dispose();
    this.vehicleManager?.dispose();
    this.stuntRamp?.dispose();
    this.physicsWorld?.dispose();
    this.vehicleMaterials?.dispose();
    this.collisionDebugView?.dispose();
    this.graphDebugView?.dispose();
    this.cityPropsBuilder?.dispose();
    this.coastalBirds?.dispose();
    this.waterfrontBuilder?.dispose();
    this.waterVFX?.dispose();
    this.waterSystem?.dispose();
    this.cityBuilder?.dispose();
    this.environmentSystem?.dispose();
    this.metricsSampler?.reset();

    this.renderer.dispose();
    if (canvas.parentElement === this.container) {
      this.container.removeChild(canvas);
    }
  }
}
