import * as THREE from 'three';
import type { NavigationGraph } from '../ai/NavigationGraph';
import { CityIncidentBus } from '../gameplay/CityIncidentBus';
import type { CollisionWorld } from '../physics/CollisionWorld';
import type { TrafficLightSystem } from '../traffic/TrafficLightSystem';
import type { TrafficSensorSystem } from '../traffic/TrafficSensorSystem';
import type { AABB2D, CityData } from '../world/CityLayout';
import type { CityPropsLayoutData } from '../world/CityPropsLayout';
import type { WaterfrontLayoutData } from '../world/WaterfrontLayout';
import { createWaterBoundsConfig, type WaterBoundsConfig } from '../world/waterMath';
import {
  PedestrianAgent,
  type PedestrianDynamicObstacle,
  type PedestrianUpdateContext,
} from './PedestrianAgent';
import {
  PedestrianCrowdRenderer,
  type PedestrianPoseInput,
} from './PedestrianCrowdRenderer';
import {
  type PedestrianGraph,
  buildPedestrianGraph,
} from './PedestrianGraphBuilder';
import {
  PedestrianReactionSystem,
  type VehiclePedestrianImpactFeedback,
} from './PedestrianReactionSystem';
import {
  computePedestrianTimeOfDayProfile,
  generatePedestrianAppearance,
  pickDistrictArchetype,
} from './PedestrianTypes';

/**
 * Step 24: City Pedestrian Streaming, Spatial Hash, Traffic Sync & Debug Overlay Manager.
 *
 * - Pre-allocated agent pool: 85 desktop / 42 mobile (ZERO runtime allocations in update!)
 * - 12-Draw-Call Articulated InstancedMesh Crowd (strictly <= 15 Draw Calls total)
 * - Fast O(1) PedestrianSpatialHash (12m cells) with zero-GC queryRadius()
 * - Ring streaming every 0.45s with forward anti-pop-in cone (55/45m) & behind-camera fill (22/18m)
 * - Immediate startup initialWarmup (~65% pool > 18m from player)
 * - Time-of-day crowd density scaling (100% day, 90-100% evening, 42% deep night)
 * - Seamless TrafficSensorSystem crosswalk yielding & DestructibleManager bench-break hooks
 * - Clean 1-Draw-Call Debug Overlay integrated with [AI Rays: ON]
 */

export interface PedestrianManagerOptions {
  cityData: CityData;
  navigationGraph: NavigationGraph;
  propsLayout: CityPropsLayoutData;
  waterfrontLayout: WaterfrontLayoutData;
  collisionWorld: CollisionWorld;
  trafficLightSystem?: TrafficLightSystem | null;
  incidentBus?: CityIncidentBus;
  isBenchBroken?: (propId: string) => boolean;
  onWaterSplash?: (x: number, surfaceY: number, z: number, strength: number) => void;
  onVehicleImpactFeedback?: (feedback: Readonly<VehiclePedestrianImpactFeedback>) => void;
  isMobile: boolean;
  isSoftwareRenderer?: boolean;
  maxAgentsOverride?: number;
}

export interface PedestrianManagerStats {
  activeCount: number;
  poolSize: number;
  targetCount: number;
  crossingCount: number;
  waitingCount: number;
  sittingCount: number;
  panickingCount: number;
  knockedDownCount: number;
  gawkingCount: number;
  drawCalls: number;
  graphNodes: number;
  graphCrosswalks: number;
}

export interface PedestrianFrameInput {
  dt: number;
  focusX: number;
  focusZ: number;
  camFwdX: number;
  camFwdZ: number;
  playerX: number;
  playerZ: number;
  playerInVehicle: boolean;
}

const STREAM_INTERVAL_SEC = 0.45;
const SPATIAL_CELL_SIZE = 12;
const MAX_DYNAMIC_OBSTACLES = 128;
const MAX_DEBUG_SEGMENTS = 960;

/**
 * Zero-GC 2D spatial hash grid for fast O(1) neighbor & player-shoulder radius queries.
 */
class PedestrianSpatialHash {
  private readonly cellSize = SPATIAL_CELL_SIZE;
  private readonly buckets = new Map<number, PedestrianAgent[]>();
  private readonly activeKeys: number[] = [];

  private hashCell(cx: number, cz: number): number {
    return ((cx + 512) << 11) | ((cz + 512) & 0x7ff);
  }

  public clear(): void {
    for (let i = 0; i < this.activeKeys.length; i++) {
      const bucket = this.buckets.get(this.activeKeys[i]);
      if (bucket) bucket.length = 0;
    }
    this.activeKeys.length = 0;
  }

  public insert(agent: PedestrianAgent): void {
    const cx = Math.floor(agent.x / this.cellSize);
    const cz = Math.floor(agent.z / this.cellSize);
    const key = this.hashCell(cx, cz);
    let bucket = this.buckets.get(key);
    if (!bucket) {
      bucket = [];
      this.buckets.set(key, bucket);
    }
    if (bucket.length === 0) {
      this.activeKeys.push(key);
    }
    bucket.push(agent);
  }

  public queryRadius(
    x: number,
    z: number,
    radius: number,
    out: PedestrianAgent[]
  ): number {
    out.length = 0;
    const rSq = radius * radius;
    const minCx = Math.floor((x - radius) / this.cellSize);
    const maxCx = Math.floor((x + radius) / this.cellSize);
    const minCz = Math.floor((z - radius) / this.cellSize);
    const maxCz = Math.floor((z + radius) / this.cellSize);

    for (let cx = minCx; cx <= maxCx; cx++) {
      for (let cz = minCz; cz <= maxCz; cz++) {
        const bucket = this.buckets.get(this.hashCell(cx, cz));
        if (!bucket || bucket.length === 0) continue;
        for (let i = 0; i < bucket.length; i++) {
          const a = bucket[i];
          const dx = a.x - x;
          const dz = a.z - z;
          if (dx * dx + dz * dz <= rSq) {
            out.push(a);
          }
        }
      }
    }
    return out.length;
  }
}

export class PedestrianManager {
  public readonly group = new THREE.Group();
  public readonly graph: PedestrianGraph;
  public readonly poolSize: number;

  private readonly renderer: PedestrianCrowdRenderer;
  private readonly pool: PedestrianAgent[] = [];
  private readonly activeList: PedestrianAgent[] = [];
  private readonly spatialHash = new PedestrianSpatialHash();
  private readonly collisionWorld: CollisionWorld;
  private readonly waterBounds: WaterBoundsConfig;
  private readonly trafficLightSystem: TrafficLightSystem | null;
  private readonly incidentBus: CityIncidentBus;
  private readonly ownsIncidentBus: boolean;
  private readonly reactionSystem: PedestrianReactionSystem;
  private readonly highwayZones: AABB2D[] = [];
  private readonly isBenchBrokenFn: (propId: string) => boolean;
  private readonly benchIndexByPropId = new Map<string, number>();

  // Streaming radii (Desktop vs Mobile)
  private readonly minSideRadius: number;
  private readonly minBehindRadius: number;
  private readonly minForwardRadius: number;
  private readonly maxSpawnRadius: number;
  private readonly despawnRadiusSq: number;

  // Dynamic obstacle pool fed from GameEngine each frame (traffic, parked cars, fallen props)
  private readonly dynamicObstacles: PedestrianDynamicObstacle[] = [];
  private dynamicObstacleCount = 0;

  // Deterministic RNG & timers
  private rngState = 0x24b91d73;
  private streamTimerSec = 0;
  private frameCounter = 0;
  private currentTimeHours = 11.5;
  private maxActiveCap: number;
  private targetActiveCount: number;
  private enabled = true;
  private pendingRewarmup = false;
  private disposed = false;

  // Stats cache
  private crossingCount = 0;
  private waitingCount = 0;
  private sittingCount = 0;
  private panickingCount = 0;
  private knockedDownCount = 0;
  private gawkingCount = 0;

  // Scratch buffers (0 GC!)
  private readonly ringNodeScratch: number[] = [];
  private readonly poseScratch: PedestrianPoseInput;
  private readonly updateCtx: PedestrianUpdateContext;

  // Optional 1-Draw-Call Debug Overlay integrated with [AI Rays: ON]
  private readonly debugLines: THREE.LineSegments;
  private readonly debugPositions: Float32Array;
  private readonly debugColors: Float32Array;
  private debugVisible = false;

  constructor(options: PedestrianManagerOptions) {
    this.group.name = 'PedestrianManager';
    this.collisionWorld = options.collisionWorld;
    this.waterBounds = createWaterBoundsConfig(options.cityData);
    this.trafficLightSystem = options.trafficLightSystem ?? null;
    this.ownsIncidentBus = !options.incidentBus;
    this.incidentBus = options.incidentBus ?? new CityIncidentBus();
    this.isBenchBrokenFn = options.isBenchBroken ?? (() => false);

    // Pre-cache perimeter highway bounds for strict O(K) flee/dive exclusion
    for (let i = 0; i < options.cityData.roadSegments.length; i++) {
      const seg = options.cityData.roadSegments[i];
      if (seg.isHighway) {
        const halfW = seg.width * 0.5 + 1.2;
        this.highwayZones.push({
          minX: Math.min(seg.startX, seg.endX) - (seg.direction === 'NS' ? halfW : 0),
          maxX: Math.max(seg.startX, seg.endX) + (seg.direction === 'NS' ? halfW : 0),
          minZ: Math.min(seg.startZ, seg.endZ) - (seg.direction === 'EW' ? halfW : 0),
          maxZ: Math.max(seg.startZ, seg.endZ) + (seg.direction === 'EW' ? halfW : 0),
        });
      }
    }

    // 1. Build validated connected city pedestrian graph + intact bench slots
    this.graph = buildPedestrianGraph({
      cityData: options.cityData,
      navigationGraph: options.navigationGraph,
      propsLayout: options.propsLayout,
      waterfrontLayout: options.waterfrontLayout,
      collisionWorld: options.collisionWorld,
      trafficLightSystem: this.trafficLightSystem,
    });

    for (let i = 0; i < this.graph.benchSlots.length; i++) {
      this.benchIndexByPropId.set(this.graph.benchSlots[i].propId, i);
    }

    // 2. Pool size & ring radii calibrated for Desktop (85) vs Mobile (42)
    this.poolSize =
      options.maxAgentsOverride ?? (options.isMobile ? 42 : 85);
    this.maxActiveCap = this.poolSize;
    this.targetActiveCount = this.poolSize;

    this.minSideRadius = options.isMobile ? 32 : 38;
    this.minBehindRadius = options.isMobile ? 18 : 22;
    this.minForwardRadius = options.isMobile ? 45 : 55;
    this.maxSpawnRadius = options.isMobile ? 95 : 125;
    const despawnR = options.isMobile ? 115 : 150;
    this.despawnRadiusSq = despawnR * despawnR;

    // 3. Create 12-Draw-Call Articulated InstancedMesh Crowd Renderer
    this.renderer = new PedestrianCrowdRenderer({
      maxAgents: this.poolSize,
      isMobile: options.isMobile,
      isSoftwareRenderer: options.isSoftwareRenderer,
    });
    this.group.add(this.renderer.group);

    // 4. Pre-allocate poolable agent slots & dynamic obstacle scratch array
    for (let i = 0; i < this.poolSize; i++) {
      this.pool.push(new PedestrianAgent(i));
    }
    for (let i = 0; i < MAX_DYNAMIC_OBSTACLES; i++) {
      this.dynamicObstacles.push({
        x: 0,
        z: 0,
        vx: 0,
        vz: 0,
        radius: 1.5,
        isVehicle: true,
      });
    }

    this.poseScratch = {
      slotIndex: 0,
      active: false,
      x: 0,
      y: 0,
      z: 0,
      yaw: 0,
      state: 'WALKING',
      gaitPhase: 0,
      idleTimer: 0,
      speedRatio: 0,
      appearance: this.pool[0].appearance,
      reactionState: 'NONE',
      reactionTimer: 0,
      reactionDuration: 0,
      reactionThreatX: 0,
      reactionThreatZ: 0,
      dodgeSide: 1,
      panicCoverHead: false,
      isGawkFilming: false,
      knockAirborne: false,
      knockLieSide: 0,
      bodyPitch: 0,
      bodyRoll: 0,
      bodyHeightOffset: 0,
    };

    const nextRng = (): number => this.nextRandom();
    const queryNearbyPeds = (
      x: number,
      z: number,
      r: number,
      out: PedestrianAgent[]
    ): number => this.spatialHash.queryRadius(x, z, r, out);
    const isOnHighwayFn = (x: number, z: number): boolean => this.isPointOnHighway(x, z);

    // Step 25: 5-Level GTA Crowd Danger Reaction System subscribed to CityIncidentBus
    this.reactionSystem = new PedestrianReactionSystem({
      incidentBus: this.incidentBus,
      graph: this.graph,
      collisionWorld: this.collisionWorld,
      waterBounds: this.waterBounds,
      queryRadius: queryNearbyPeds,
      getAgentBySlot: (slotIndex) =>
        slotIndex >= 0 && slotIndex < this.pool.length ? this.pool[slotIndex] : null,
      isOnHighway: isOnHighwayFn,
      onVehicleImpactFeedback: options.onVehicleImpactFeedback,
      rng: nextRng,
    });

    this.updateCtx = {
      graph: this.graph,
      collisionWorld: this.collisionWorld,
      waterBounds: this.waterBounds,
      trafficLightSystem: this.trafficLightSystem,
      isBenchBroken: this.isBenchBrokenFn,
      isOnHighway: isOnHighwayFn,
      onWaterSplash: options.onWaterSplash,
      queryNearbyPeds,
      dynamicObstacles: this.dynamicObstacles,
      dynamicObstacleCount: 0,
      activeHydrants: this.reactionSystem.getActiveHydrants(),
      playerX: 0,
      playerZ: 0,
      playerInVehicle: false,
      frameCounter: 0,
      rng: nextRng,
    };

    // 5. Optional 1-Draw-Call Debug Overlay (hidden by default; toggles with [AI Rays: ON])
    this.debugPositions = new Float32Array(MAX_DEBUG_SEGMENTS * 2 * 3);
    this.debugColors = new Float32Array(MAX_DEBUG_SEGMENTS * 2 * 3);
    const debugGeo = new THREE.BufferGeometry();
    debugGeo.setAttribute('position', new THREE.BufferAttribute(this.debugPositions, 3));
    debugGeo.setAttribute('color', new THREE.BufferAttribute(this.debugColors, 3));
    debugGeo.setDrawRange(0, 0);
    const debugMat = new THREE.LineBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0.9,
      depthTest: true,
    });
    this.debugLines = new THREE.LineSegments(debugGeo, debugMat);
    this.debugLines.name = 'PedestrianDebugOverlay';
    this.debugLines.frustumCulled = false;
    this.debugLines.visible = false;
    this.group.add(this.debugLines);
  }

  private nextRandom(): number {
    this.rngState = (this.rngState + 0x6d2b79f5) >>> 0;
    let t = Math.imul(this.rngState ^ (this.rngState >>> 15), 1 | this.rngState);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  private isPointOnHighway(x: number, z: number): boolean {
    for (let i = 0; i < this.highwayZones.length; i++) {
      const b = this.highwayZones[i];
      if (x >= b.minX && x <= b.maxX && z >= b.minZ && z <= b.maxZ) {
        return true;
      }
    }
    return false;
  }

  public getIncidentBus(): CityIncidentBus {
    return this.incidentBus;
  }

  public getReactionSystem(): PedestrianReactionSystem {
    return this.reactionSystem;
  }

  /**
   * Begins hazard vehicle collection for Step 25 predictive dodge, near-miss, and knockdown checks (0 GC).
   */
  public clearHazardVehicles(): void {
    this.reactionSystem.clearHazardVehicles();
  }

  /**
   * Registers a live moving/drifting/crashed vehicle for Step 25 crowd danger evaluation (0 GC).
   */
  public addHazardVehicle(
    id: string,
    x: number,
    y: number,
    z: number,
    vx: number,
    vz: number,
    yaw: number,
    halfWidth: number,
    halfLength: number,
    massKg: number,
    isPlayer: boolean,
    onSidewalk: boolean
  ): void {
    this.reactionSystem.addHazardVehicle(
      id,
      x,
      y,
      z,
      vx,
      vz,
      yaw,
      halfWidth,
      halfLength,
      massKg,
      isPlayer,
      onSidewalk
    );
  }

  /**
   * Handles a sprinting on-foot player shoving a specific pedestrian slot via CityIncidentBus.
   */
  public notifyPlayerShove(
    slotIndex: number,
    playerX: number,
    playerZ: number,
    _playerVx = 0,
    _playerVz = 0
  ): void {
    if (!this.enabled || this.disposed) return;
    if (slotIndex < 0 || slotIndex >= this.pool.length) return;
    const agent = this.pool[slotIndex];
    if (!agent.active) return;
    this.incidentBus.emitPlayerShove(slotIndex, playerX, agent.y, playerZ);
  }

  /**
   * Begins dynamic obstacle collection for this frame (call before pushing cars/props).
   */
  public clearDynamicObstacles(): void {
    this.dynamicObstacleCount = 0;
  }

  /**
   * Registers a live car or fallen destructible prop for pedestrian steering avoidance (0 GC).
   */
  public addDynamicObstacle(
    x: number,
    z: number,
    vx: number,
    vz: number,
    radius: number,
    isVehicle: boolean
  ): void {
    if (this.dynamicObstacleCount >= MAX_DYNAMIC_OBSTACLES) return;
    const o = this.dynamicObstacles[this.dynamicObstacleCount++];
    o.x = x;
    o.z = z;
    o.vx = vx;
    o.vz = vz;
    o.radius = radius;
    o.isVehicle = isVehicle;
  }

  /**
   * Synchronizes time-of-day crowd density & night smartphone screen glow from DayNightCycle.
   */
  public setTimeOfDay(timeHours: number): void {
    this.currentTimeHours = timeHours;
    const tod = computePedestrianTimeOfDayProfile(timeHours);
    const effectivePool = Math.min(this.poolSize, this.maxActiveCap);
    const minNightFloor = Math.min(effectivePool, Math.max(8, Math.round(effectivePool * 0.4)));
    this.targetActiveCount = Math.max(
      minNightFloor,
      Math.min(effectivePool, Math.round(effectivePool * tod.densityMultiplier))
    );
    this.renderer.setPhoneGlow(tod.phoneScreenGlow);
  }

  /**
   * Step 29: Live graphics preset scaling — scales active crowd ceiling up or down smoothly
   * and immediately hides excess distant agents into the pool without reallocations.
   */
  public setMaxActive(count: number): void {
    const nextCap = Math.max(6, Math.min(this.poolSize, Math.round(count)));
    this.maxActiveCap = nextCap;
    this.setTimeOfDay(this.currentTimeHours);

    let liveCount = 0;
    for (let i = 0; i < this.pool.length; i++) {
      const a = this.pool[i];
      if (!a.active) continue;
      liveCount++;
      if (liveCount > this.targetActiveCount) {
        a.despawn(this.graph);
        this.renderer.hideSlot(i);
      }
    }
    this.renderer.commitFrame();
  }

  /**
   * Immediately populates ~65% of the pool around the player on startup (> 18m clear)
   * so sidewalks, crosswalks, parks, and piers are alive from Frame 1!
   */
  public initialWarmup(focusX: number, focusZ: number): void {
    if (!this.enabled || this.disposed) return;

    const desiredWarmup = Math.max(
      8,
      Math.min(this.targetActiveCount, Math.round(this.targetActiveCount * 0.68))
    );

    // Query all valid graph nodes inside 18m .. maxSpawnRadius
    const count = this.graph.queryNodesInRing(
      focusX,
      focusZ,
      18,
      this.maxSpawnRadius * 0.92,
      this.ringNodeScratch
    );
    if (count === 0) return;

    let spawned = 0;
    let attempts = 0;
    const maxAttempts = desiredWarmup * 8;

    while (spawned < desiredWarmup && attempts < maxAttempts) {
      attempts++;
      const nodeIdx =
        this.ringNodeScratch[Math.floor(this.nextRandom() * count) % count];
      if (this.trySpawnAtNode(nodeIdx, focusX, focusZ, true)) {
        spawned++;
      }
    }

    // Immediate first pose write so Frame 1 renders cleanly with zero delay
    this.refreshAllActivePoses(focusX, focusZ, true);
    this.rebuildSpatialHash();
  }

  /**
   * Notifies manager immediately when a street/park bench is smashed so any seated
   * pedestrian stands up cleanly instead of floating in mid-air.
   */
  public notifyBenchBroken(propId: string): void {
    const benchIndex = this.benchIndexByPropId.get(propId);
    if (benchIndex === undefined) return;
    const slot = this.graph.benchSlots[benchIndex];
    if (!slot || slot.occupiedByAgentId < 0) return;

    const agent = this.pool[slot.occupiedByAgentId];
    if (agent && agent.active) {
      agent.onBenchBroken(benchIndex, this.graph, () => this.nextRandom());
    } else {
      slot.occupiedByAgentId = -1;
    }
  }

  /**
   * Injects all active pedestrians currently crossing a road or lying downed on asphalt
   * into TrafficSensorSystem so approaching AI vehicles smoothly yield and trigger hazards!
   */
  public injectRoadPedestriansIntoTrafficSensor(sensor: TrafficSensorSystem): void {
    if (!this.enabled || this.disposed) return;
    for (let i = 0; i < this.activeList.length; i++) {
      const a = this.activeList[i];
      if (!a.active || !a.isOnCrosswalk) continue;
      const isDowned = a.reactionState === 'KNOCKED_DOWN' || a.reactionState === 'GETTING_UP';
      sensor.addObstacle(
        a.obstacleId,
        'pedestrian',
        a.x,
        a.z,
        a.yaw,
        isDowned ? 0 : a.vx,
        isDowned ? 0 : a.vz,
        isDowned ? 0.72 : 0.55,
        isDowned ? 0.82 : 0.55,
        true,
        -1,
        10000 + a.slotIndex
      );
    }
  }

  /**
   * Main per-frame update loop (strictly ZERO heap allocations).
   */
  public update(input: PedestrianFrameInput): void {
    if (this.disposed || !this.enabled) return;

    const { dt, focusX, focusZ, camFwdX, camFwdZ, playerX, playerZ, playerInVehicle } = input;
    this.frameCounter = (this.frameCounter + 1) | 0;

    if (this.pendingRewarmup) {
      this.pendingRewarmup = false;
      if (this.activeList.length === 0) {
        this.initialWarmup(focusX, focusZ);
      }
    }

    // 1. Rebuild spatial hash of currently active agents for O(1) neighbor & danger queries
    this.rebuildSpatialHash();

    // 1b. Step 25: Evaluate predictive vehicle corridors, near-misses, hits & CityIncidentBus reactions
    if (this.ownsIncidentBus) {
      this.incidentBus.update(dt);
    }
    this.reactionSystem.update(dt);

    // 2. Step all active agents, despawn out-of-range agents, and push FK poses to InstancedMesh renderer
    this.updateCtx.dynamicObstacleCount = this.dynamicObstacleCount;
    this.updateCtx.playerX = playerX;
    this.updateCtx.playerZ = playerZ;
    this.updateCtx.playerInVehicle = playerInVehicle;
    this.updateCtx.frameCounter = this.frameCounter;

    let crossing = 0;
    let waiting = 0;
    let sitting = 0;
    let panicking = 0;
    let knockedDown = 0;
    let gawking = 0;

    this.activeList.length = 0;

    for (let i = 0; i < this.pool.length; i++) {
      const a = this.pool[i];
      if (!a.active) continue;

      const dx = a.x - focusX;
      const dz = a.z - focusZ;
      const distSq = dx * dx + dz * dz;

      // Despawn cleanly once outside outer streaming annulus or flagged for pool recycle
      if (distSq > this.despawnRadiusSq || a.needsPoolRecycle) {
        a.despawn(this.graph);
        this.renderer.hideSlot(i);
        continue;
      }

      // If density dropped (e.g., entering deep night) smoothly trim distant behind-camera peaceful agents
      if (
        this.activeList.length >= this.targetActiveCount &&
        distSq > 48 * 48 &&
        !a.isInActiveReaction()
      ) {
        const behindCam = dx * camFwdX + dz * camFwdZ < -4.0;
        if (behindCam) {
          a.despawn(this.graph);
          this.renderer.hideSlot(i);
          continue;
        }
      }

      a.update(dt, this.updateCtx);

      if (a.needsPoolRecycle) {
        a.despawn(this.graph);
        this.renderer.hideSlot(i);
        continue;
      }

      this.activeList.push(a);

      if (a.state === 'CROSSING_STREET') crossing++;
      else if (a.state === 'WAITING_CROSSWALK') waiting++;
      else if (a.state === 'SITTING_BENCH') sitting++;

      if (a.reactionState === 'PANIC_FLEE' || a.reactionState === 'DODGE_DIVE') panicking++;
      else if (a.reactionState === 'KNOCKED_DOWN' || a.reactionState === 'GETTING_UP') knockedDown++;
      else if (a.reactionState === 'GAWK_CRASH') gawking++;

      // Distance-staggered FK pose update (with 60Hz override for active reactions < 55m!)
      if (
        a.forcePoseRefresh ||
        this.renderer.shouldUpdatePoseThisFrame(i, distSq, a.isInActiveReaction())
      ) {
        a.forcePoseRefresh = false;
        this.pushPoseToRenderer(a);
      }
    }

    this.crossingCount = crossing;
    this.waitingCount = waiting;
    this.sittingCount = sitting;
    this.panickingCount = panicking;
    this.knockedDownCount = knockedDown;
    this.gawkingCount = gawking;

    // 3. Ring streaming replenishment every 0.45s (anti-pop-in forward cone)
    this.streamTimerSec += dt;
    if (this.streamTimerSec >= STREAM_INTERVAL_SEC) {
      this.streamTimerSec = 0;
      const deficit = this.targetActiveCount - this.activeList.length;
      if (deficit > 0) {
        this.streamReplenish(
          Math.min(3, deficit),
          focusX,
          focusZ,
          camFwdX,
          camFwdZ
        );
      }
    }

    // 4. Flush dirty InstancedMesh matrices (and colors ONLY when a spawn occurred!)
    this.renderer.commitFrame();

    // 5. Optional 1-Draw-Call Debug Overlay (skipped completely when OFF)
    if (this.debugVisible) {
      this.updateDebugOverlay(focusX, focusZ);
    }
  }

  private rebuildSpatialHash(): void {
    this.spatialHash.clear();
    for (let i = 0; i < this.pool.length; i++) {
      const a = this.pool[i];
      if (a.active) {
        this.spatialHash.insert(a);
      }
    }
  }

  private pushPoseToRenderer(a: PedestrianAgent): void {
    const p = this.poseScratch;
    p.slotIndex = a.slotIndex;
    p.active = a.active;
    p.x = a.x;
    p.y = a.y;
    p.z = a.z;
    p.yaw = a.yaw;
    p.state = a.state;
    p.gaitPhase = a.gaitPhase;
    p.idleTimer = a.idleTimer;
    p.speedRatio = a.speedRatio;
    p.appearance = a.appearance;
    p.reactionState = a.reactionState;
    p.reactionTimer = a.reactionTimer;
    p.reactionDuration = a.reactionDuration;
    p.reactionThreatX = a.reactionThreatX;
    p.reactionThreatZ = a.reactionThreatZ;
    p.dodgeSide = a.dodgeSide;
    p.panicCoverHead = a.panicCoverHead;
    p.isGawkFilming = a.isGawkFilming;
    p.knockAirborne = a.knockAirborne;
    p.knockLieSide = a.knockLieSide;
    p.bodyPitch = a.bodyPitch;
    p.bodyRoll = a.bodyRoll;
    p.bodyHeightOffset = a.bodyHeightOffset;
    this.renderer.updateAgentPose(p);
  }

  private refreshAllActivePoses(focusX: number, focusZ: number, force: boolean): void {
    this.activeList.length = 0;
    for (let i = 0; i < this.pool.length; i++) {
      const a = this.pool[i];
      if (!a.active) {
        this.renderer.hideSlot(i);
        continue;
      }
      this.activeList.push(a);
      const dx = a.x - focusX;
      const dz = a.z - focusZ;
      if (
        force ||
        this.renderer.shouldUpdatePoseThisFrame(i, dx * dx + dz * dz, a.isInActiveReaction())
      ) {
        a.forcePoseRefresh = false;
        this.pushPoseToRenderer(a);
      }
    }
    this.renderer.commitFrame();
  }

  private streamReplenish(
    toSpawn: number,
    focusX: number,
    focusZ: number,
    camFwdX: number,
    camFwdZ: number
  ): void {
    const count = this.graph.queryNodesInRing(
      focusX,
      focusZ,
      this.minBehindRadius,
      this.maxSpawnRadius,
      this.ringNodeScratch
    );
    if (count === 0) return;

    let spawned = 0;
    let attempts = 0;
    const maxAttempts = toSpawn * 14;

    while (spawned < toSpawn && attempts < maxAttempts) {
      attempts++;
      const nodeIdx =
        this.ringNodeScratch[Math.floor(this.nextRandom() * count) % count];
      const node = this.graph.nodes[nodeIdx];
      const dx = node.x - focusX;
      const dz = node.z - focusZ;
      const dist = Math.hypot(dx, dz);
      if (dist < 1e-3) continue;

      const dot = (dx * camFwdX + dz * camFwdZ) / dist;
      // Anti-pop-in cone check: never pop right in front of the camera!
      const minAllowed =
        dot > 0.35
          ? this.minForwardRadius
          : dot < -0.15
            ? this.minBehindRadius
            : this.minSideRadius;

      if (dist < minAllowed) continue;

      if (this.trySpawnAtNode(nodeIdx, focusX, focusZ, false)) {
        spawned++;
      }
    }
  }

  private trySpawnAtNode(
    nodeIdx: number,
    focusX: number,
    focusZ: number,
    allowImmediateBench: boolean
  ): boolean {
    // Find first inactive pool slot
    let freeAgent: PedestrianAgent | null = null;
    for (let i = 0; i < this.pool.length; i++) {
      if (!this.pool[i].active) {
        freeAgent = this.pool[i];
        break;
      }
    }
    if (!freeAgent) return false;

    const node = this.graph.nodes[nodeIdx];
    // Prevent clumping right on top of another active pedestrian
    for (let i = 0; i < this.pool.length; i++) {
      const other = this.pool[i];
      if (!other.active) continue;
      const dx = other.x - node.x;
      const dz = other.z - node.z;
      if (dx * dx + dz * dz < 2.4 * 2.4) return false;
    }

    const rng = (): number => this.nextRandom();
    const archetype = pickDistrictArchetype(node.zone, this.currentTimeHours, rng);
    const appearance = generatePedestrianAppearance(archetype, rng);

    // Occasionally seed a seated pedestrian on an intact bench in park/waterfront on initial warmup
    let benchSlot = null;
    if (allowImmediateBench && !appearance.prefersJog && this.nextRandom() < 0.14) {
      for (let b = 0; b < this.graph.benchSlots.length; b++) {
        const s = this.graph.benchSlots[b];
        if (s.occupiedByAgentId >= 0) continue;
        if (this.isBenchBrokenFn(s.propId)) continue;
        const dx = s.x - node.x;
        const dz = s.z - node.z;
        const distPlayerSq = (s.x - focusX) * (s.x - focusX) + (s.z - focusZ) * (s.z - focusZ);
        if (dx * dx + dz * dz < 18 * 18 && distPlayerSq > 16 * 16) {
          benchSlot = s;
          break;
        }
      }
    }

    freeAgent.spawnAtNode(
      nodeIdx,
      appearance,
      this.graph,
      this.collisionWorld,
      rng,
      benchSlot
    );
    this.renderer.applyAppearance(freeAgent.slotIndex, appearance);
    this.pushPoseToRenderer(freeAgent);
    this.activeList.push(freeAgent);
    return true;
  }

  /**
   * Draws 1-Draw-Call debug visualization for nearby crosswalk signals & pedestrian FSM states.
   */
  private updateDebugOverlay(focusX: number, focusZ: number): void {
    let seg = 0;
    const pos = this.debugPositions;
    const col = this.debugColors;

    const pushSeg = (
      x0: number,
      y0: number,
      z0: number,
      x1: number,
      y1: number,
      z1: number,
      r: number,
      g: number,
      b: number
    ): void => {
      if (seg >= MAX_DEBUG_SEGMENTS) return;
      const o = seg * 6;
      pos[o] = x0;
      pos[o + 1] = y0;
      pos[o + 2] = z0;
      pos[o + 3] = x1;
      pos[o + 4] = y1;
      pos[o + 5] = z1;
      col[o] = r;
      col[o + 1] = g;
      col[o + 2] = b;
      col[o + 3] = r;
      col[o + 4] = g;
      col[o + 5] = b;
      seg++;
    };

    // 1. Nearby crosswalk edges colored by TrafficLightSystem pedestrian permission (Green/Red)
    const cwIndices = this.graph.crosswalkEdgeIndices;
    for (let i = 0; i < cwIndices.length && seg < MAX_DEBUG_SEGMENTS - 120; i++) {
      const e = this.graph.edges[cwIndices[i]];
      const a = this.graph.nodes[e.fromIndex];
      const b = this.graph.nodes[e.toIndex];
      const mx = (a.x + b.x) * 0.5;
      const mz = (a.z + b.z) * 0.5;
      const dx = mx - focusX;
      const dz = mz - focusZ;
      if (dx * dx + dz * dz > 110 * 110) continue;

      let canWalk = true;
      if (e.isSignalized && e.intersectionId && e.crossAxis && this.trafficLightSystem) {
        canWalk = this.trafficLightSystem.canPedestrianCross(e.intersectionId, e.crossAxis);
      }
      const r = canWalk ? 0.15 : 0.96;
      const g = canWalk ? 0.95 : 0.22;
      const bl = canWalk ? 0.42 : 0.22;
      pushSeg(a.x, a.y + 0.14, a.z, b.x, b.y + 0.14, b.z, r, g, bl);
    }

    // 2. Per-agent heading vector & FSM / Step 25 Reaction state beacon
    for (let i = 0; i < this.activeList.length && seg < MAX_DEBUG_SEGMENTS - 160; i++) {
      const a = this.activeList[i];
      let r = 0.25;
      let g = 0.85;
      let b = 0.95; // WALKING cyan

      if (a.reactionState === 'KNOCKED_DOWN' || a.reactionState === 'GETTING_UP') {
        // Magenta: KNOCKED_DOWN / GETTING_UP
        r = 0.96;
        g = 0.16;
        b = 0.92;
      } else if (a.reactionState === 'DODGE_DIVE' || a.reactionState === 'PANIC_FLEE') {
        // Bright Red: DODGE_DIVE / PANIC_FLEE
        r = 1.0;
        g = 0.14;
        b = 0.14;
      } else if (
        a.reactionState === 'STARTLE' ||
        a.reactionState === 'STUMBLE' ||
        a.reactionState === 'GAWK_CRASH' ||
        a.reactionState === 'RECOVER_BREATH'
      ) {
        // Orange: STARTLE / STUMBLE / GAWK_CRASH / RECOVER_BREATH
        r = 1.0;
        g = 0.56;
        b = 0.08;
      } else if (a.state === 'JOGGING') {
        r = 1.0;
        g = 0.58;
        b = 0.12;
      } else if (a.state === 'WAITING_CROSSWALK') {
        r = 1.0;
        g = 0.22;
        b = 0.22;
      } else if (a.state === 'CROSSING_STREET') {
        r = 0.22;
        g = 1.0;
        b = 0.35;
      } else if (
        a.state === 'SITTING_BENCH' ||
        a.state === 'IDLE_PHONE' ||
        a.state === 'IDLE_LOOK_VIEW'
      ) {
        r = 1.0;
        g = 0.9;
        b = 0.25;
      }

      const headY = a.y + 1.95;
      pushSeg(a.x, a.y + 0.2, a.z, a.x, headY, a.z, r, g, b);
      pushSeg(
        a.x,
        a.y + 1.25,
        a.z,
        a.x + Math.sin(a.yaw) * 1.4,
        a.y + 1.25,
        a.z + Math.cos(a.yaw) * 1.4,
        r,
        g,
        b
      );
    }

    // 3. Step 25: 1s thin CityIncidentBus epicenter circles in the SAME 1 Draw Call!
    const rings = this.incidentBus.getDebugRings();
    const ringSteps = 16;
    const stepAngle = (Math.PI * 2) / ringSteps;
    for (let i = 0; i < rings.length && seg < MAX_DEBUG_SEGMENTS - ringSteps; i++) {
      const ring = rings[i];
      if (!ring.active) continue;
      const rx = ring.x - focusX;
      const rz = ring.z - focusZ;
      if (rx * rx + rz * rz > 150 * 150) continue;

      const t = Math.min(1, ring.ageSec / Math.max(0.1, ring.durationSec));
      const rad = Math.max(1.2, ring.radius * (0.28 + 0.72 * t));
      const ry = ring.y + 0.22;

      const cr = ring.r;
      const cg = ring.g;
      const cb = ring.b;

      for (let k = 0; k < ringSteps; k++) {
        const a0 = k * stepAngle;
        const a1 = (k + 1) * stepAngle;
        pushSeg(
          ring.x + Math.cos(a0) * rad,
          ry,
          ring.z + Math.sin(a0) * rad,
          ring.x + Math.cos(a1) * rad,
          ry,
          ring.z + Math.sin(a1) * rad,
          cr,
          cg,
          cb
        );
      }
    }

    const geo = this.debugLines.geometry;
    geo.setDrawRange(0, seg * 2);
    (geo.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    (geo.attributes.color as THREE.BufferAttribute).needsUpdate = true;
  }

  // --- Clean Public Query & Lifecycle API (Step 24 & Step 25-28 hooks) ---

  public queryRadius(
    x: number,
    z: number,
    radius: number,
    outAgents: PedestrianAgent[]
  ): number {
    if (!this.enabled) {
      outAgents.length = 0;
      return 0;
    }
    return this.spatialHash.queryRadius(x, z, radius, outAgents);
  }

  public getActivePedestrians(): readonly PedestrianAgent[] {
    return this.activeList;
  }

  public forEachActive(cb: (agent: PedestrianAgent) => void): void {
    for (let i = 0; i < this.activeList.length; i++) {
      cb(this.activeList[i]);
    }
  }

  public isEnabled(): boolean {
    return this.enabled;
  }

  public setEnabled(enabled: boolean): void {
    if (this.enabled === enabled) return;
    this.enabled = enabled;
    this.renderer.setVisible(enabled);
    if (!enabled) {
      this.debugLines.visible = false;
      this.activeList.length = 0;
      for (let i = 0; i < this.pool.length; i++) {
        if (this.pool[i].active) {
          this.pool[i].despawn(this.graph);
          this.renderer.hideSlot(i);
        }
      }
      this.renderer.commitFrame();
      this.spatialHash.clear();
      this.crossingCount = 0;
      this.waitingCount = 0;
      this.sittingCount = 0;
    } else {
      this.debugLines.visible = this.debugVisible;
      this.pendingRewarmup = true;
    }
  }

  public setDebugVisible(visible: boolean): void {
    this.debugVisible = visible;
    this.debugLines.visible = visible && this.enabled;
  }

  public getStats(): PedestrianManagerStats {
    return {
      activeCount: this.enabled ? this.activeList.length : 0,
      poolSize: this.poolSize,
      targetCount: this.enabled ? this.targetActiveCount : 0,
      crossingCount: this.crossingCount,
      waitingCount: this.waitingCount,
      sittingCount: this.sittingCount,
      panickingCount: this.panickingCount,
      knockedDownCount: this.knockedDownCount,
      gawkingCount: this.gawkingCount,
      drawCalls: this.enabled ? this.renderer.drawCallCount : 0,
      graphNodes: this.graph.stats.nodeCount,
      graphCrosswalks: this.graph.stats.crosswalkCount,
    };
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.reactionSystem.dispose();
    if (this.ownsIncidentBus) {
      this.incidentBus.dispose();
    }
    for (let i = 0; i < this.pool.length; i++) {
      this.pool[i].despawn(this.graph);
    }
    this.activeList.length = 0;
    this.spatialHash.clear();
    this.renderer.dispose();
    this.debugLines.geometry.dispose();
    (this.debugLines.material as THREE.Material).dispose();
    this.group.clear();
  }
}
