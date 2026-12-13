import type { CityIncidentBus, CityIncidentEnvelope } from '../gameplay/CityIncidentBus';
import type { CircleResolveResult, CollisionWorld } from '../physics/CollisionWorld';
import type { WaterBoundsConfig, WaterQueryResult } from '../world/waterMath';
import { isInsideParkPond, queryWaterAt } from '../world/waterMath';
import type { ActiveHydrantZone, PedestrianAgent } from './PedestrianAgent';
import type { PedestrianGraph } from './PedestrianGraphBuilder';

/**
 * Step 25: Five-Level Pedestrian Danger & Crowd Reaction Brain.
 *
 * Subscribes to CityIncidentBus and monitors live fast/drifting/crashed vehicles via
 * PedestrianSpatialHash (strictly O(1) radius query, ZERO per-frame heap allocations!):
 *
 * - Level 1 ('DODGE_DIVE'): Predictive 0.9-1.2s danger corridor (up to ~22m) along live
 *   velocity vector (including sideways drift!). Verifies jump landing via CollisionWorld
 *   and WaterSystem so pedestrians NEVER dive into buildings or off piers into ocean.
 * - Level 2 ('STARTLE' / 'STUMBLE'): Player horn (crosswalk hurry / sidewalk flinch /
 *   aggressive close panic), near-miss (>55 km/h within <2.6m), and player sprint shove.
 * - Level 3 ('PANIC_FLEE' & 'GAWK_CRASH'): Crash/prop/hit panic radius scaling, hydrant
 *   spray scatter + 14s avoidance zone, and 65/35 flee-vs-smartphone-filming spectators.
 * - Level 4 ('KNOCKED_DOWN'): OBB vehicle-vs-pedestrian collision (3-12 km/h soft push &
 *   stumble vs >= 12 km/h analytical ballistic launch, subtle chassis resistance impulse,
 *   camera micro-shake, and 'pedestrian_hit' event to CityIncidentBus).
 */

export interface ReactionHazardVehicle {
  id: string;
  x: number;
  y: number;
  z: number;
  vx: number;
  vz: number;
  yaw: number;
  halfWidth: number;
  halfLength: number;
  massKg: number;
  isPlayer: boolean;
  onSidewalk: boolean;
}

export interface VehiclePedestrianImpactFeedback {
  vehicleId: string;
  isPlayer: boolean;
  impactSpeedMs: number;
  impulseX: number;
  impulseZ: number;
  contactX: number;
  contactY: number;
  contactZ: number;
}

export interface PedestrianReactionSystemOptions {
  incidentBus: CityIncidentBus;
  graph: PedestrianGraph;
  collisionWorld: CollisionWorld;
  waterBounds: WaterBoundsConfig;
  isOnHighway?: (x: number, z: number) => boolean;
  queryRadius: (x: number, z: number, radius: number, out: PedestrianAgent[]) => number;
  getAgentBySlot: (slotIndex: number) => PedestrianAgent | null;
  onVehicleImpactFeedback?: (feedback: Readonly<VehiclePedestrianImpactFeedback>) => void;
  rng?: () => number;
}

const MAX_ACTIVE_HYDRANTS = 8;
const MAX_HAZARD_VEHICLES = 16;
const DODGE_SPEED_THRESHOLD_MS = 14 / 3.6; // ~3.89 m/s (14 km/h)
const NEAR_MISS_SPEED_THRESHOLD_MS = 55 / 3.6; // ~15.28 m/s (55 km/h)
const SOFT_TOUCH_MIN_MS = 3 / 3.6; // ~0.83 m/s (3 km/h)
const KNOCKDOWN_THRESHOLD_MS = 12 / 3.6; // ~3.33 m/s (12 km/h)
const PEDESTRIAN_MASS_KG = 75;

export class PedestrianReactionSystem {
  private readonly incidentBus: CityIncidentBus;
  private readonly graph: PedestrianGraph;
  private readonly collisionWorld: CollisionWorld;
  private readonly waterBounds: WaterBoundsConfig;
  private readonly isOnHighway?: (x: number, z: number) => boolean;
  private readonly queryRadius: (
    x: number,
    z: number,
    radius: number,
    out: PedestrianAgent[]
  ) => number;
  private readonly getAgentBySlot: (slotIndex: number) => PedestrianAgent | null;
  private readonly onVehicleImpactFeedback?: (
    feedback: Readonly<VehiclePedestrianImpactFeedback>
  ) => void;
  private readonly rng: () => number;

  private readonly unsubscribeBus: () => void;
  private disposed = false;

  // Pre-allocated hazard vehicles fed each frame (0 GC)
  private readonly hazardVehicles: ReactionHazardVehicle[] = [];
  private hazardVehicleCount = 0;

  // Active hydrant fountain bursts (12-15s avoidance zones, 0 GC)
  private readonly activeHydrants: ActiveHydrantZone[] = [];
  private hydrantCursor = 0;

  // Cooldown for periodic sidewalk_intrusion emission
  private sidewalkIntrusionCooldown = 0;

  // Zero-GC scratch buffers
  private readonly queryScratch: PedestrianAgent[] = [];
  private readonly circleScratch: CircleResolveResult = {
    collided: false,
    pushX: 0,
    pushZ: 0,
    normalX: 0,
    normalZ: 0,
    colliderType: null,
  };
  private readonly waterScratch: WaterQueryResult = {
    isWater: false,
    isPond: false,
    surfaceY: -0.45,
    seabedY: -0.05,
    depth: 0,
  };
  private readonly feedbackScratch: VehiclePedestrianImpactFeedback = {
    vehicleId: '',
    isPlayer: false,
    impactSpeedMs: 0,
    impulseX: 0,
    impulseZ: 0,
    contactX: 0,
    contactY: 0,
    contactZ: 0,
  };

  // Telemetry stats (zero GC)
  public panickedCount = 0;
  public gawkingCount = 0;
  public knockedDownCount = 0;

  constructor(options: PedestrianReactionSystemOptions) {
    this.incidentBus = options.incidentBus;
    this.graph = options.graph;
    this.collisionWorld = options.collisionWorld;
    this.waterBounds = options.waterBounds;
    this.isOnHighway = options.isOnHighway;
    this.queryRadius = options.queryRadius;
    this.getAgentBySlot = options.getAgentBySlot;
    this.onVehicleImpactFeedback = options.onVehicleImpactFeedback;
    this.rng = options.rng ?? Math.random;

    for (let i = 0; i < MAX_HAZARD_VEHICLES; i++) {
      this.hazardVehicles.push({
        id: '',
        x: 0,
        y: 0,
        z: 0,
        vx: 0,
        vz: 0,
        yaw: 0,
        halfWidth: 1,
        halfLength: 2.2,
        massKg: 1450,
        isPlayer: false,
        onSidewalk: false,
      });
    }

    for (let i = 0; i < MAX_ACTIVE_HYDRANTS; i++) {
      this.activeHydrants.push({
        active: false,
        x: 0,
        z: 0,
        radius: 7.5,
        remainingSec: 0,
      });
    }

    this.unsubscribeBus = this.incidentBus.subscribe(this.handleIncident);
  }

  public getActiveHydrants(): readonly ActiveHydrantZone[] {
    return this.activeHydrants;
  }

  public clearHazardVehicles(): void {
    this.hazardVehicleCount = 0;
  }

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
    if (this.hazardVehicleCount >= MAX_HAZARD_VEHICLES) return;
    const h = this.hazardVehicles[this.hazardVehicleCount++];
    h.id = id;
    h.x = x;
    h.y = y;
    h.z = z;
    h.vx = vx;
    h.vz = vz;
    h.yaw = yaw;
    h.halfWidth = halfWidth;
    h.halfLength = halfLength;
    h.massKg = massKg;
    h.isPlayer = isPlayer;
    h.onSidewalk = onSidewalk;
  }

  /**
   * Per-frame continuous danger monitoring:
   * - Active hydrant timers
   * - Level 4 OBB vehicle-vs-pedestrian impacts (3-12 km/h stumble, >= 12 km/h knockdown)
   * - Level 1 Predictive danger corridor DODGE_DIVE (> 14 km/h)
   * - Level 2 Near-miss STARTLE (> 55 km/h within < 2.6m)
   * - Sidewalk intrusion incident detection
   */
  public update(dt: number): void {
    if (this.disposed) return;

    if (this.sidewalkIntrusionCooldown > 0) {
      this.sidewalkIntrusionCooldown = Math.max(0, this.sidewalkIntrusionCooldown - dt);
    }

    // Age hydrant avoidance zones
    for (let i = 0; i < MAX_ACTIVE_HYDRANTS; i++) {
      const h = this.activeHydrants[i];
      if (!h.active) continue;
      h.remainingSec -= dt;
      if (h.remainingSec <= 0) {
        h.active = false;
      }
    }

    // Evaluate each active hazard vehicle (player car + DYNAMIC_CRASHED traffic cars)
    for (let i = 0; i < this.hazardVehicleCount; i++) {
      const v = this.hazardVehicles[i];
      if (v.y > 4.5 || v.y < -1.5) continue;

      const speed = Math.hypot(v.vx, v.vz);

      // 1. Emit periodic sidewalk_intrusion when player drives onto sidewalk/park/beach at speed
      if (v.isPlayer && v.onSidewalk && speed > 3.2 && this.sidewalkIntrusionCooldown <= 0) {
        this.sidewalkIntrusionCooldown = 0.85;
        this.incidentBus.emitSidewalkIntrusion(
          v.x,
          v.y,
          v.z,
          v.vx,
          v.vz,
          speed,
          v.halfWidth,
          v.halfLength
        );
      }

      // 2. OBB Vehicle-vs-Pedestrian contact check (Level 4 Knockdown & Soft Touch)
      if (speed >= SOFT_TOUCH_MIN_MS) {
        this.evaluateVehicleBodyContacts(v, speed);
      }

      // 3. Predictive Danger Corridor DODGE_DIVE (> 14 km/h, including sideways drift!)
      if (speed >= DODGE_SPEED_THRESHOLD_MS) {
        this.evaluateDangerCorridor(v, speed);
      }

      // 4. High-speed Near-Miss STARTLE (> 55 km/h within < 2.6m)
      if (speed >= NEAR_MISS_SPEED_THRESHOLD_MS) {
        this.evaluateNearMiss(v);
      }
    }
  }

  /**
   * Level 4: Exact vehicle OBB vs pedestrian circle intersection check.
   */
  private evaluateVehicleBodyContacts(v: ReactionHazardVehicle, speed: number): void {
    const queryR = Math.max(v.halfWidth, v.halfLength) + 1.25;
    const count = this.queryRadius(v.x, v.z, queryR, this.queryScratch);
    if (count === 0) return;

    const cosY = Math.cos(v.yaw);
    const sinY = Math.sin(v.yaw);
    const halfW = v.halfWidth + 0.08;
    const halfL = v.halfLength + 0.1;

    for (let i = 0; i < count; i++) {
      const ped = this.queryScratch[i];
      if (!ped.active || ped.hitCooldown > 0) continue;
      if (ped.reactionState === 'KNOCKED_DOWN') continue;

      // Vertical clearance check (car jumping high over head doesn't hit)
      if (Math.abs(v.y - ped.y) > 2.4) continue;

      const dx = ped.x - v.x;
      const dz = ped.z - v.z;
      const localX = dx * cosY - dz * sinY;
      const localZ = dx * sinY + dz * cosY;

      const clampedX = Math.max(-halfW, Math.min(halfW, localX));
      const clampedZ = Math.max(-halfL, Math.min(halfL, localZ));
      const ex = localX - clampedX;
      const ez = localZ - clampedZ;
      const distSq = ex * ex + ez * ez;

      if (distSq > ped.radius * ped.radius) continue;

      // Compute world-space push normal out of vehicle OBB
      let normLocalX = ex;
      let normLocalZ = ez;
      const nLen = Math.hypot(normLocalX, normLocalZ);
      if (nLen > 1e-4) {
        normLocalX /= nLen;
        normLocalZ /= nLen;
      } else {
        // Center penetrated OBB — push out nearest side
        const penX = halfW - Math.abs(localX);
        const penZ = halfL - Math.abs(localZ);
        if (penX < penZ) {
          normLocalX = localX >= 0 ? 1 : -1;
          normLocalZ = 0;
        } else {
          normLocalX = 0;
          normLocalZ = localZ >= 0 ? 1 : -1;
        }
      }
      const worldNormX = normLocalX * cosY + normLocalZ * sinY;
      const worldNormZ = -normLocalX * sinY + normLocalZ * cosY;

      // Separate pedestrian cleanly outside car body
      const sepDist = ped.radius - Math.sqrt(distSq) + 0.14;
      ped.x += worldNormX * sepDist;
      ped.z += worldNormZ * sepDist;

      // Relative closing speed into pedestrian
      const velDirX = v.vx / Math.max(0.01, speed);
      const velDirZ = v.vz / Math.max(0.01, speed);

      if (speed < KNOCKDOWN_THRESHOLD_MS) {
        // 3 - 12 km/h: Soft touch -> push out, STUMBLE, then PANIC_FLEE!
        ped.hitCooldown = 0.55;
        ped.triggerStumble(
          worldNormX * 0.7 + velDirX * 0.3,
          worldNormZ * 0.7 + velDirZ * 0.3,
          Math.max(2.4, speed * 1.15),
          v.x,
          v.z,
          true,
          this.graph,
          this.collisionWorld,
          this.rng
        );
      } else {
        // >= 12 km/h: Full analytical KNOCKED_DOWN ballistics!
        const launchDirX = velDirX * 0.68 + worldNormX * 0.32;
        const launchDirZ = velDirZ * 0.68 + worldNormZ * 0.32;
        const isSevere = speed * 3.6 > 48.0;

        ped.triggerKnockdown(
          launchDirX,
          launchDirZ,
          speed,
          v.x,
          v.z,
          this.graph,
          this.collisionWorld,
          this.rng
        );

        // Emit structured pedestrian_hit incident (Step 25 panic + Step 26 audio + Step 28 police!)
        this.incidentBus.emitPedestrianHit(
          ped.slotIndex,
          ped.x,
          ped.y,
          ped.z,
          speed,
          v.isPlayer,
          isSevere
        );

        // Realistic lightweight resistance impulse on hitting car (~75kg vs car mass)
        if (this.onVehicleImpactFeedback) {
          const massRatio = PEDESTRIAN_MASS_KG / Math.max(600, v.massKg);
          const resistDeltaV = Math.min(1.6, speed * massRatio * 1.45);
          this.feedbackScratch.vehicleId = v.id;
          this.feedbackScratch.isPlayer = v.isPlayer;
          this.feedbackScratch.impactSpeedMs = speed;
          this.feedbackScratch.impulseX = -velDirX * resistDeltaV * v.massKg;
          this.feedbackScratch.impulseZ = -velDirZ * resistDeltaV * v.massKg;
          this.feedbackScratch.contactX = ped.x;
          this.feedbackScratch.contactY = ped.y + 0.85;
          this.feedbackScratch.contactZ = ped.z;
          this.onVehicleImpactFeedback(this.feedbackScratch);
        }
      }
    }
  }

  /**
   * Level 1: Predictive velocity danger corridor (0.9 - 1.2s lookahead, max 22m, width = halfWidth + 1.15m).
   * Handles straight speeding, sideways drifting, sidewalk driving, and red-light crosswalk runs!
   */
  private evaluateDangerCorridor(v: ReactionHazardVehicle, speed: number): void {
    const lookaheadSec = Math.min(1.2, 0.9 + (speed - DODGE_SPEED_THRESHOLD_MS) * 0.015);
    const corridorLen = Math.min(22.0, Math.max(5.5, speed * lookaheadSec));
    const corridorHalfWidth = v.halfWidth + 1.15;

    const velDirX = v.vx / speed;
    const velDirZ = v.vz / speed;
    // Left perpendicular to velocity vector
    const perpX = -velDirZ;
    const perpZ = velDirX;

    // Query spatial hash centered halfway down the corridor
    const centerDist = v.halfLength + corridorLen * 0.5;
    const midX = v.x + velDirX * centerDist;
    const midZ = v.z + velDirZ * centerDist;
    const queryR = corridorLen * 0.5 + corridorHalfWidth + 1.5;

    const count = this.queryRadius(midX, midZ, queryR, this.queryScratch);
    if (count === 0) return;

    for (let i = 0; i < count; i++) {
      const ped = this.queryScratch[i];
      if (!ped.active) continue;
      if (
        ped.reactionState === 'DODGE_DIVE' ||
        ped.reactionState === 'KNOCKED_DOWN' ||
        ped.reactionState === 'GETTING_UP'
      ) {
        continue;
      }

      const relX = ped.x - v.x;
      const relZ = ped.z - v.z;
      const along = relX * velDirX + relZ * velDirZ;

      // Pedestrian must be ahead of the bumper (> 2.2m so they have reaction time) and within corridor
      const minAlong = v.halfLength + 2.2;
      const maxAlong = v.halfLength + corridorLen;
      if (along < minAlong || along > maxAlong) continue;

      const lateral = relX * perpX + relZ * perpZ;
      if (Math.abs(lateral) > corridorHalfWidth) continue;

      // Pick safest sideways/diagonal dive direction verified against walls & ocean/pond!
      const preferredSign = lateral >= 0 ? 1 : -1;
      const safeDir = this.pickSafeDiveDirection(
        ped.x,
        ped.z,
        perpX,
        perpZ,
        velDirX,
        velDirZ,
        preferredSign
      );

      ped.triggerDodgeDive(
        safeDir.x,
        safeDir.z,
        v.x,
        v.z,
        this.graph,
        this.collisionWorld,
        this.rng
      );

      const severity01 = Math.min(1, Math.max(0.2, (speed - DODGE_SPEED_THRESHOLD_MS) / 18));
      this.incidentBus.emitPedestrianDodge(ped.slotIndex, ped.x, ped.y, ped.z, severity01);
    }
  }

  private readonly safeDiveOut = { x: 1, z: 0 };

  /**
   * Verifies candidate dive landing points (~2.6m away) against CollisionWorld and WaterSystem
   * so pedestrians NEVER dive into skyscraper walls or off wooden piers into the ocean!
   */
  private pickSafeDiveDirection(
    pedX: number,
    pedZ: number,
    perpX: number,
    perpZ: number,
    velDirX: number,
    velDirZ: number,
    preferredSign: number
  ): { x: number; z: number } {
    const s1 = preferredSign;
    const s2 = -preferredSign;

    // Candidate 1: Pure lateral preferred side
    if (this.isDiveLandingSafe(pedX, pedZ, perpX * s1, perpZ * s1)) {
      this.safeDiveOut.x = perpX * s1;
      this.safeDiveOut.z = perpZ * s1;
      return this.safeDiveOut;
    }

    // Candidate 2: Diagonal forward-and-sideways on preferred side
    const diag1x = perpX * s1 * 0.78 + velDirX * 0.62;
    const diag1z = perpZ * s1 * 0.78 + velDirZ * 0.62;
    if (this.isDiveLandingSafe(pedX, pedZ, diag1x, diag1z)) {
      this.safeDiveOut.x = diag1x;
      this.safeDiveOut.z = diag1z;
      return this.safeDiveOut;
    }

    // Candidate 3: Opposite lateral side (when wall/ocean blocks preferred side!)
    if (this.isDiveLandingSafe(pedX, pedZ, perpX * s2, perpZ * s2)) {
      this.safeDiveOut.x = perpX * s2;
      this.safeDiveOut.z = perpZ * s2;
      return this.safeDiveOut;
    }

    // Candidate 4: Diagonal forward-and-sideways on opposite side
    const diag2x = perpX * s2 * 0.78 + velDirX * 0.62;
    const diag2z = perpZ * s2 * 0.78 + velDirZ * 0.62;
    if (this.isDiveLandingSafe(pedX, pedZ, diag2x, diag2z)) {
      this.safeDiveOut.x = diag2x;
      this.safeDiveOut.z = diag2z;
      return this.safeDiveOut;
    }

    // Fallback: Pure diagonal away along velocity (e.g. narrow pier deck)
    this.safeDiveOut.x = velDirX;
    this.safeDiveOut.z = velDirZ;
    return this.safeDiveOut;
  }

  private isDiveLandingSafe(startX: number, startZ: number, dirX: number, dirZ: number): boolean {
    const len = Math.hypot(dirX, dirZ);
    if (len < 1e-4) return false;
    const nx = dirX / len;
    const nz = dirZ / len;

    // Sample midpoint (1.3m) and landing spot (2.5m)
    for (let step = 1; step <= 2; step++) {
      const dist = step === 1 ? 1.3 : 2.5;
      const px = startX + nx * dist;
      const pz = startZ + nz * dist;

      // Reject building/wall collision
      const res = this.collisionWorld.resolveCircle(px, pz, 0.36, this.circleScratch);
      if (res.collided) return false;

      // Reject Highway
      if (this.isOnHighway && this.isOnHighway(px, pz)) return false;

      // Reject pond or ocean drop-off (allow staying safely on wooden pier deck!)
      const g = this.collisionWorld.getGroundHeight(px, pz);
      if (g.surface !== 'pier') {
        if (isInsideParkPond(px, pz, this.waterBounds.pond)) return false;
        queryWaterAt(px, pz, 0, this.waterBounds, this.waterScratch);
        if (this.waterScratch.depth > 0.1 || this.waterScratch.isWater) return false;
      }
    }
    return true;
  }

  /**
   * Level 2: High-speed Near-Miss (> 55 km/h within < 2.6m of a pedestrian).
   */
  private evaluateNearMiss(v: ReactionHazardVehicle): void {
    const nearR = Math.max(v.halfWidth, v.halfLength) + 2.6;
    const count = this.queryRadius(v.x, v.z, nearR, this.queryScratch);
    if (count === 0) return;

    const cosY = Math.cos(v.yaw);
    const sinY = Math.sin(v.yaw);

    for (let i = 0; i < count; i++) {
      const ped = this.queryScratch[i];
      if (!ped.active || ped.nearMissCooldown > 0) continue;
      if (ped.reactionState !== 'NONE') continue;

      const dx = ped.x - v.x;
      const dz = ped.z - v.z;
      const localX = dx * cosY - dz * sinY;
      const localZ = dx * sinY + dz * cosY;

      const ex = Math.max(0, Math.abs(localX) - v.halfWidth);
      const ez = Math.max(0, Math.abs(localZ) - v.halfLength);
      const clearance = Math.hypot(ex, ez);

      if (clearance > 0.1 && clearance < 2.6) {
        ped.nearMissCooldown = 2.2;
        ped.triggerStartle(v.x, v.z, 0.95, 2.3, this.graph, this.collisionWorld);
        ped.crosswalkHurryTimer = Math.max(ped.crosswalkHurryTimer, 2.5);
      }
    }
  }

  // =========================================================================
  // CITY INCIDENT BUS SUBSCRIBER (Levels 2 & 3)
  // =========================================================================

  private readonly handleIncident = (evt: Readonly<CityIncidentEnvelope>): void => {
    if (this.disposed) return;

    switch (evt.type) {
      case 'player_horn':
        this.onPlayerHorn(evt);
        break;
      case 'player_shove':
        this.onPlayerShove(evt);
        break;
      case 'hydrant_burst':
        this.onHydrantBurst(evt);
        break;
      case 'prop_destroyed':
        this.onPropDestroyed(evt);
        break;
      case 'vehicle_crash':
        if (evt.severity01 > 0.35) {
          this.onMajorChaosIncident(evt.x, evt.z, 12 + evt.severity01 * 18, true);
        }
        break;
      case 'pedestrian_hit':
        this.onMajorChaosIncident(evt.x, evt.z, evt.isSevere ? 30.0 : 24.0, false);
        break;
      case 'sidewalk_intrusion':
        this.onMajorChaosIncident(evt.x, evt.z, Math.min(22, 11 + evt.speed * 0.6), false);
        break;
      default:
        break;
    }
  };

  /**
   * Level 2: Player Horn reactions!
   * - Crosswalk peds hurry briskly (~3.45 m/s) off the street.
   * - Sidewalk peds flinch/startle and turn toward car; aggressive/close (< 5m) triggers PANIC_FLEE!
   */
  private onPlayerHorn(evt: Readonly<CityIncidentEnvelope>): void {
    const radius = evt.isAggressive ? 14.0 : 11.5;
    const count = this.queryRadius(evt.x, evt.z, radius, this.queryScratch);
    if (count === 0) return;

    const fwdX = evt.vx;
    const fwdZ = evt.vz;
    const hasFwd = fwdX * fwdX + fwdZ * fwdZ > 0.1;

    for (let i = 0; i < count; i++) {
      const ped = this.queryScratch[i];
      if (!ped.active || ped.isKnockedDownOrGettingUp()) continue;

      const dx = ped.x - evt.x;
      const dz = ped.z - evt.z;
      const dist = Math.hypot(dx, dz);
      if (dist > radius) continue;

      // Prefer pedestrians ahead and beside the hood
      if (hasFwd && dist > 3.5) {
        const dot = (dx * fwdX + dz * fwdZ) / dist;
        if (dot < -0.35) continue;
      }

      if (ped.isOnCrosswalk || ped.state === 'CROSSING_STREET') {
        // Hurry immediately off the road!
        ped.crosswalkHurryTimer = 3.5;
        if (evt.isAggressive && dist < 6.5) {
          ped.triggerPanicFlee(evt.x, evt.z, 7.0 + this.rng() * 3.0, this.graph, this.collisionWorld, this.rng);
        }
      } else if (evt.isAggressive && dist < 5.5) {
        // Aggressive honking right up close sends nearby pedestrians fleeing!
        ped.triggerPanicFlee(evt.x, evt.z, 7.5 + this.rng() * 3.5, this.graph, this.collisionWorld, this.rng);
      } else if (ped.reactionState === 'NONE' || ped.reactionState === 'GAWK_CRASH') {
        // Short horn -> startle flinch & annoyed half-step back
        ped.triggerStartle(
          evt.x,
          evt.z,
          0.85 + this.rng() * 0.35,
          1.45,
          this.graph,
          this.collisionWorld
        );
      }
    }
  }

  /**
   * Level 2: Sprinting on-foot player shoves a pedestrian -> STUMBLE backward.
   */
  private onPlayerShove(evt: Readonly<CityIncidentEnvelope>): void {
    const ped = this.getAgentBySlot(evt.agentId);
    if (!ped || !ped.active || ped.shoveCooldown > 0) return;
    ped.shoveCooldown = 1.1;
    const pushX = ped.x - evt.x;
    const pushZ = ped.z - evt.z;
    ped.triggerStumble(
      pushX,
      pushZ,
      3.1,
      evt.x,
      evt.z,
      false,
      this.graph,
      this.collisionWorld,
      this.rng
    );
  }

  /**
   * Level 3: Broken fire hydrant sprays water for 14s — nearby peds shield face and flee out of spray!
   */
  private onHydrantBurst(evt: Readonly<CityIncidentEnvelope>): void {
    const slot = this.activeHydrants[this.hydrantCursor];
    this.hydrantCursor = (this.hydrantCursor + 1) % MAX_ACTIVE_HYDRANTS;
    slot.active = true;
    slot.x = evt.x;
    slot.z = evt.z;
    slot.radius = 7.5;
    slot.remainingSec = evt.duration > 1 ? evt.duration : 14.0;

    const count = this.queryRadius(evt.x, evt.z, 8.2, this.queryScratch);
    for (let i = 0; i < count; i++) {
      const ped = this.queryScratch[i];
      if (!ped.active || ped.isKnockedDownOrGettingUp()) continue;
      ped.triggerPanicFlee(evt.x, evt.z, 7.0 + this.rng() * 3.0, this.graph, this.collisionWorld, this.rng);
      ped.panicCoverHead = true; // shield face from water spray!
    }
  }

  /**
   * Level 3: Knocked street props trigger radius-scaled panic/gawk reactions.
   */
  private onPropDestroyed(evt: Readonly<CityIncidentEnvelope>): void {
    const isHeavy =
      evt.propType === 'streetlight' ||
      evt.propType === 'traffic_light' ||
      evt.propType === 'fire_hydrant' ||
      evt.propType === 'bench';
    const radius = isHeavy ? 16.5 : 8.5;
    this.onMajorChaosIncident(evt.x, evt.z, radius, isHeavy);
  }

  /**
   * Level 3: Distributes realistic GTA V panic & smartphone-filming gawker reactions across
   * inner (< 12m) and outer (12-24m+) rings based on individual courage & sidewalk safety.
   */
  private onMajorChaosIncident(
    epicenterX: number,
    epicenterZ: number,
    radius: number,
    allowGawkers: boolean
  ): void {
    const count = this.queryRadius(epicenterX, epicenterZ, radius, this.queryScratch);
    if (count === 0) return;

    const innerR = Math.min(12.0, radius * 0.55);

    for (let i = 0; i < count; i++) {
      const ped = this.queryScratch[i];
      if (!ped.active || ped.isKnockedDownOrGettingUp()) continue;

      const dist = Math.hypot(ped.x - epicenterX, ped.z - epicenterZ);
      if (dist > radius) continue;

      if (dist < innerR || !allowGawkers) {
        // Inner danger zone or pedestrian_hit / sidewalk_intrusion: 100% PANIC_FLEE!
        ped.triggerPanicFlee(
          epicenterX,
          epicenterZ,
          7.5 + this.rng() * 5.5,
          this.graph,
          this.collisionWorld,
          this.rng
        );
      } else {
        // Middle zone (12-24m): ~35% high-courage safe sidewalk bystanders GAWK & film with smartphones!
        const ground = this.collisionWorld.getGroundHeight(ped.x, ped.z);
        const isSafeOffRoad = ground.surface !== 'road' && !ped.isOnCrosswalk;

        if (isSafeOffRoad && ped.appearance.courage >= 0.65 && ped.reactionState === 'NONE') {
          const filming = ped.appearance.hasPhone || this.rng() < 0.65;
          ped.triggerGawkCrash(
            epicenterX,
            epicenterZ,
            5.0 + this.rng() * 4.0,
            filming,
            this.graph,
            this.collisionWorld
          );
        } else {
          ped.triggerPanicFlee(
            epicenterX,
            epicenterZ,
            7.0 + this.rng() * 4.5,
            this.graph,
            this.collisionWorld,
            this.rng
          );
        }
      }
    }
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.unsubscribeBus();
    this.hazardVehicleCount = 0;
    for (let i = 0; i < MAX_ACTIVE_HYDRANTS; i++) {
      this.activeHydrants[i].active = false;
    }
  }
}
