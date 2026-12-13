import type { CircleResolveResult, CollisionWorld } from '../physics/CollisionWorld';
import type { TrafficLightSystem } from '../traffic/TrafficLightSystem';
import type { WaterBoundsConfig, WaterQueryResult } from '../world/waterMath';
import { isInsideParkPond, queryWaterAt } from '../world/waterMath';
import type {
  PedBenchSlot,
  PedGraphEdge,
  PedestrianGraph,
} from './PedestrianGraphBuilder';
import type {
  PedestrianAppearance,
  PedestrianReactionState,
  PedestrianState,
} from './PedestrianTypes';
import { PEDESTRIAN_ARCHETYPES, generatePedestrianAppearance } from './PedestrianTypes';

/**
 * Step 24 + Step 25: Poolable Autonomous Pedestrian Agent (Zero-GC FSM & Analytical Ballistics).
 *
 * Base locomotion (Step 24):
 * - Right-hand sidewalk passing lanes (+-0.44m offset)
 * - Crosswalk curb waiting with natural lateral jitter (+-0.55m) & TrafficLightSystem obedience
 * - Intersection-clear rule: accelerates to ~2.48 m/s jog if signal flips yellow/red mid-crossing
 * - Broken-signal cautious crossing (1.05s pause + oncoming traffic clearance check)
 * - Intact bench sitting (15-35s) with immediate stand-up if bench is smashed
 * - Scenic pier/promenade/pond pauses (IDLE_LOOK_VIEW), phone checks (IDLE_PHONE), casual chats
 * - Staggered ~20Hz local steering avoiding other peds (0.82m), player, vehicles, hydrants & fallen props
 *
 * Reactive survival & chaos physics (Step 25):
 * - STARTLE, STUMBLE, DODGE_DIVE, PANIC_FLEE, GAWK_CRASH, KNOCKED_DOWN, GETTING_UP, RECOVER_BREATH
 * - Analytical zero-GC flight ballistics (-18 m/s^2 gravity, wall bounce 0.35, slide friction 12 m/s^2)
 * - Wall-sliding panic escape with strict water & Highway avoidance
 * - Seamless return to nearest valid PedestrianGraph node after RECOVER_BREATH
 */

export const PEDESTRIAN_RADIUS = 0.34;
const CLEAR_INTERSECTION_JOG_SPEED = 2.48; // m/s when signal flips mid-crossing
const CROSSWALK_HURRY_SPEED = 3.45; // m/s when honked on crosswalk
const BROKEN_SIGNAL_WAIT_SEC = 1.05;

const BALLISTIC_GRAVITY = -18.0; // m/s^2
const GROUND_SLIDE_DECEL = 12.0; // m/s^2
const WALL_BOUNCE_RESTITUTION = 0.35;
const GROUND_LIE_OFFSET_Y = 0.14;

export interface PedestrianDynamicObstacle {
  x: number;
  z: number;
  vx: number;
  vz: number;
  radius: number;
  isVehicle: boolean;
}

export interface ActiveHydrantZone {
  active: boolean;
  x: number;
  z: number;
  radius: number;
  remainingSec: number;
}

export interface PedestrianUpdateContext {
  graph: PedestrianGraph;
  collisionWorld: CollisionWorld;
  waterBounds: WaterBoundsConfig;
  trafficLightSystem: TrafficLightSystem | null;
  isBenchBroken: (propId: string) => boolean;
  isOnHighway?: (x: number, z: number) => boolean;
  onWaterSplash?: (x: number, surfaceY: number, z: number, strength: number) => void;
  queryNearbyPeds: (x: number, z: number, radius: number, out: PedestrianAgent[]) => number;
  dynamicObstacles: readonly PedestrianDynamicObstacle[];
  dynamicObstacleCount: number;
  activeHydrants?: readonly ActiveHydrantZone[];
  playerX: number;
  playerZ: number;
  playerInVehicle: boolean;
  frameCounter: number;
  rng: () => number;
}

function normalizeAngle(rad: number): number {
  let a = rad;
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

function approachAngle(current: number, target: number, maxDelta: number): number {
  const diff = normalizeAngle(target - current);
  if (Math.abs(diff) <= maxDelta) return target;
  return normalizeAngle(current + Math.sign(diff) * maxDelta);
}

export class PedestrianAgent {
  public readonly slotIndex: number;
  public readonly obstacleId: string;
  public active = false;

  // World transform & kinematics
  public x = 0;
  public y = 0.18;
  public z = 0;
  public yaw = 0;
  public vx = 0;
  public vz = 0;
  public currentSpeed = 0;
  public readonly radius = PEDESTRIAN_RADIUS;

  // FSM & animation state
  public state: PedestrianState = 'WALKING';
  public gaitPhase = 0;
  public idleTimer = 0;
  public stateDuration = 0;
  public speedRatio = 0;
  public forcePoseRefresh = true;

  // Step 25 reactive state machine fields (0 GC)
  public reactionState: PedestrianReactionState = 'NONE';
  public reactionThreatX = 0;
  public reactionThreatZ = 0;
  public reactionTimer = 0;
  public reactionDuration = 0;
  public panicTimer = 0;
  public panicCoverHead = false;
  public fleeSpeed = 5.5;
  public isGawkFilming = false;
  public crosswalkHurryTimer = 0;
  public hitCooldown = 0;
  public nearMissCooldown = 0;
  public shoveCooldown = 0;
  public reactionBlend = 0;

  // Step 25 DODGE_DIVE & STUMBLE kinematics
  public dodgeDirX = 0;
  public dodgeDirZ = 0;
  public dodgeSide = 1; // +1 diving left, -1 diving right
  public diveSpeed = 0;
  public diveArcY = 0;
  public stumbleVx = 0;
  public stumbleVz = 0;

  // Step 25 KNOCKED_DOWN analytical ballistics
  public knockVx = 0;
  public knockVy = 0;
  public knockVz = 0;
  public knockPitch = 0;
  public knockRoll = 0;
  public knockPitchVel = 0;
  public knockRollVel = 0;
  public knockAirborne = false;
  public knockHasBounced = false;
  public knockGrounded = false;
  public knockLieSide = 0; // 0 supine, +1 left side, -1 right side
  public knockSevere = false;
  public knockFellInWater = false;
  public knockWaterTimer = 0;
  public needsPoolRecycle = false;

  // Exposed procedural pose modifiers read directly by PedestrianCrowdRenderer
  public bodyPitch = 0;
  public bodyRoll = 0;
  public bodyHeightOffset = 0;

  // Graph traversal state
  public currentNodeIndex = -1;
  public targetNodeIndex = -1;
  public prevNodeIndex = -1;
  public currentEdgeIndex = -1;
  public isOnCrosswalk = false;

  // Wait-curb jitter & bench reservation
  private waitJitter = 0;
  private waitX = 0;
  private waitZ = 0;
  private waitFaceYaw = 0;
  private brokenSignalTimer = 0;
  private assignedBenchIndex = -1;
  private approachingBench = false;

  // Cached staggered local steering vector (~20Hz)
  private steerX = 0;
  private steerZ = 0;
  private wallSlideSign = 1;
  private wallSlideLockTimer = 0;
  private stuckTimer = 0;
  private lastProgressX = 0;
  private lastProgressZ = 0;

  // Appearance (updated ONLY on spawn/recycle!)
  public appearance: PedestrianAppearance;

  // Pre-allocated zero-GC scratch structs
  private readonly nearbyScratch: PedestrianAgent[] = [];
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

  constructor(slotIndex: number) {
    this.slotIndex = slotIndex;
    this.obstacleId = `ped_${slotIndex}`;
    this.appearance = generatePedestrianAppearance('residential_casual', Math.random);
  }

  /**
   * Spawns or recycles this agent cleanly onto a validated graph node (zero allocations).
   */
  public spawnAtNode(
    nodeIndex: number,
    appearance: PedestrianAppearance,
    graph: PedestrianGraph,
    collisionWorld: CollisionWorld,
    rng: () => number,
    initialBenchSlot?: PedBenchSlot | null
  ): void {
    const node = graph.nodes[nodeIndex];
    this.appearance = appearance;
    this.active = true;
    this.clearReactionFields();
    this.fleeSpeed = 5.0 + rng() * 1.2;
    this.assignedBenchIndex = -1;
    this.approachingBench = false;
    this.isOnCrosswalk = false;
    this.brokenSignalTimer = 0;
    this.steerX = 0;
    this.steerZ = 0;
    this.wallSlideSign = rng() < 0.5 ? 1 : -1;
    this.wallSlideLockTimer = 0;
    this.stuckTimer = 0;
    this.gaitPhase = rng() * Math.PI * 2;
    this.idleTimer = rng() * 6.0;
    this.waitJitter = (rng() * 2 - 1) * 0.55;
    this.forcePoseRefresh = true;

    this.currentNodeIndex = nodeIndex;
    this.prevNodeIndex = -1;
    this.targetNodeIndex = -1;
    this.currentEdgeIndex = -1;

    // Optional immediate bench seating on warmup/spawn for organic lived-in parks & promenades
    if (initialBenchSlot && initialBenchSlot.occupiedByAgentId < 0) {
      initialBenchSlot.occupiedByAgentId = this.slotIndex;
      this.assignedBenchIndex = initialBenchSlot.index;
      this.x = initialBenchSlot.x;
      this.z = initialBenchSlot.z;
      this.y = initialBenchSlot.y - 0.45;
      this.yaw = initialBenchSlot.facingYaw;
      this.vx = 0;
      this.vz = 0;
      this.currentSpeed = 0;
      this.speedRatio = 0;
      this.state = 'SITTING_BENCH';
      this.stateDuration = 15 + rng() * 20;
      this.idleTimer = 0;
      this.lastProgressX = this.x;
      this.lastProgressZ = this.z;
      return;
    }

    // Standard sidewalk/path spawn with slight natural lateral offset
    const jitterAngle = rng() * Math.PI * 2;
    const jitterR = 0.2 + rng() * 0.35;
    this.x = node.x + Math.cos(jitterAngle) * jitterR;
    this.z = node.z + Math.sin(jitterAngle) * jitterR;
    const g = collisionWorld.getGroundHeight(this.x, this.z);
    this.y = g.height;
    this.vx = 0;
    this.vz = 0;
    this.currentSpeed = 0;
    this.lastProgressX = this.x;
    this.lastProgressZ = this.z;

    // Pick initial outgoing edge immediately so agent walks smoothly on frame 1
    this.pickNextEdge(graph, null, rng, true);
    if (this.currentEdgeIndex >= 0) {
      const target = graph.nodes[this.targetNodeIndex];
      this.yaw = Math.atan2(target.x - this.x, target.z - this.z);
    } else {
      this.yaw = node.viewYaw;
    }
  }

  private clearReactionFields(): void {
    this.reactionState = 'NONE';
    this.reactionThreatX = 0;
    this.reactionThreatZ = 0;
    this.reactionTimer = 0;
    this.reactionDuration = 0;
    this.panicTimer = 0;
    this.panicCoverHead = false;
    this.isGawkFilming = false;
    this.crosswalkHurryTimer = 0;
    this.hitCooldown = 0;
    this.nearMissCooldown = 0;
    this.shoveCooldown = 0;
    this.reactionBlend = 0;
    this.dodgeDirX = 0;
    this.dodgeDirZ = 0;
    this.dodgeSide = 1;
    this.diveSpeed = 0;
    this.diveArcY = 0;
    this.stumbleVx = 0;
    this.stumbleVz = 0;
    this.knockVx = 0;
    this.knockVy = 0;
    this.knockVz = 0;
    this.knockPitch = 0;
    this.knockRoll = 0;
    this.knockPitchVel = 0;
    this.knockRollVel = 0;
    this.knockAirborne = false;
    this.knockHasBounced = false;
    this.knockGrounded = false;
    this.knockLieSide = 0;
    this.knockSevere = false;
    this.knockFellInWater = false;
    this.knockWaterTimer = 0;
    this.needsPoolRecycle = false;
    this.bodyPitch = 0;
    this.bodyRoll = 0;
    this.bodyHeightOffset = 0;
  }

  /**
   * Releases bench reservation and returns agent cleanly to inactive pool.
   */
  public despawn(graph: PedestrianGraph): void {
    this.releaseBench(graph);
    this.active = false;
    this.isOnCrosswalk = false;
    this.vx = 0;
    this.vz = 0;
    this.currentSpeed = 0;
    this.clearReactionFields();
    this.forcePoseRefresh = true;
  }

  public isInActiveReaction(): boolean {
    return this.reactionState !== 'NONE';
  }

  public isKnockedDownOrGettingUp(): boolean {
    return this.reactionState === 'KNOCKED_DOWN' || this.reactionState === 'GETTING_UP';
  }

  /**
   * Step 25 clean reaction API hook (backwards-compatible with Step 24).
   */
  public setReactionState(
    state: PedestrianReactionState,
    threatX = 0,
    threatZ = 0,
    durationSec = 0
  ): void {
    this.reactionState = state;
    this.reactionThreatX = threatX;
    this.reactionThreatZ = threatZ;
    this.reactionTimer = 0;
    this.reactionDuration = durationSec;
    this.forcePoseRefresh = true;
    if (state === 'NONE') {
      this.bodyPitch = 0;
      this.bodyRoll = 0;
      this.bodyHeightOffset = 0;
      this.isGawkFilming = false;
    }
  }

  /**
   * Immediately aborts bench seating when a reaction triggers (keeps agent grounded!).
   */
  public detachFromBenchIfSeated(graph: PedestrianGraph, collisionWorld: CollisionWorld): void {
    if (this.state === 'SITTING_BENCH' || this.assignedBenchIndex >= 0) {
      const slot =
        this.assignedBenchIndex >= 0 ? graph.benchSlots[this.assignedBenchIndex] : null;
      if (slot && this.state === 'SITTING_BENCH') {
        this.x = slot.approachX;
        this.z = slot.approachZ;
        const g = collisionWorld.getGroundHeight(this.x, this.z);
        this.y = g.height;
      }
      this.releaseBench(graph);
      this.state = 'WALKING';
    }
  }

  /**
   * Level 1: Triggers a targeted sideways evasive dive away from an oncoming vehicle trajectory.
   */
  public triggerDodgeDive(
    dirX: number,
    dirZ: number,
    threatX: number,
    threatZ: number,
    graph: PedestrianGraph,
    collisionWorld: CollisionWorld,
    rng: () => number
  ): void {
    if (this.reactionState === 'KNOCKED_DOWN' || this.reactionState === 'GETTING_UP') return;
    if (this.reactionState === 'DODGE_DIVE') return;

    this.detachFromBenchIfSeated(graph, collisionWorld);
    const len = Math.hypot(dirX, dirZ);
    const nx = len > 1e-4 ? dirX / len : Math.sin(this.yaw);
    const nz = len > 1e-4 ? dirZ / len : Math.cos(this.yaw);

    // Determine whether dive is to agent's local left (+1) or right (-1)
    const rightX = -Math.cos(this.yaw);
    const rightZ = Math.sin(this.yaw);
    this.dodgeSide = nx * rightX + nz * rightZ >= 0 ? -1 : 1;

    this.dodgeDirX = nx;
    this.dodgeDirZ = nz;
    this.diveSpeed = 5.6 + rng() * 0.55;
    this.diveArcY = 0;
    this.yaw = Math.atan2(nx, nz);

    this.reactionState = 'DODGE_DIVE';
    this.reactionThreatX = threatX;
    this.reactionThreatZ = threatZ;
    this.reactionTimer = 0;
    this.reactionDuration = 0.76 + rng() * 0.1;
    this.panicTimer = Math.max(this.panicTimer, 7.5 + rng() * 4.5);
    this.panicCoverHead = rng() < 0.35;
    this.isGawkFilming = false;
    this.forcePoseRefresh = true;
  }

  /**
   * Level 2: Startle flinch (horn, near-miss) — turns sharply toward threat and steps back.
   */
  public triggerStartle(
    threatX: number,
    threatZ: number,
    durationSec: number,
    stepBackSpeed: number,
    graph: PedestrianGraph,
    collisionWorld: CollisionWorld
  ): void {
    if (
      this.reactionState === 'KNOCKED_DOWN' ||
      this.reactionState === 'GETTING_UP' ||
      this.reactionState === 'DODGE_DIVE' ||
      this.reactionState === 'PANIC_FLEE'
    ) {
      return;
    }

    this.detachFromBenchIfSeated(graph, collisionWorld);
    const awayX = this.x - threatX;
    const awayZ = this.z - threatZ;
    const dist = Math.hypot(awayX, awayZ);
    const nx = dist > 1e-4 ? awayX / dist : -Math.sin(this.yaw);
    const nz = dist > 1e-4 ? awayZ / dist : -Math.cos(this.yaw);

    this.stumbleVx = nx * stepBackSpeed;
    this.stumbleVz = nz * stepBackSpeed;
    this.reactionState = 'STARTLE';
    this.reactionThreatX = threatX;
    this.reactionThreatZ = threatZ;
    this.reactionTimer = 0;
    this.reactionDuration = durationSec;
    this.isGawkFilming = false;
    this.forcePoseRefresh = true;
  }

  /**
   * Level 2 / Level 4 (soft tap): Stumble backwards from sprinting shove or 3-12 km/h car nudge.
   */
  public triggerStumble(
    pushDirX: number,
    pushDirZ: number,
    pushSpeed: number,
    threatX: number,
    threatZ: number,
    followWithPanic: boolean,
    graph: PedestrianGraph,
    collisionWorld: CollisionWorld,
    rng: () => number
  ): void {
    if (this.reactionState === 'KNOCKED_DOWN' || this.reactionState === 'GETTING_UP') return;
    this.detachFromBenchIfSeated(graph, collisionWorld);

    const len = Math.hypot(pushDirX, pushDirZ);
    const nx = len > 1e-4 ? pushDirX / len : -Math.sin(this.yaw);
    const nz = len > 1e-4 ? pushDirZ / len : -Math.cos(this.yaw);

    this.stumbleVx = nx * pushSpeed;
    this.stumbleVz = nz * pushSpeed;
    this.reactionState = 'STUMBLE';
    this.reactionThreatX = threatX;
    this.reactionThreatZ = threatZ;
    this.reactionTimer = 0;
    this.reactionDuration = 0.65;
    this.panicTimer = followWithPanic ? Math.max(this.panicTimer, 7.5 + rng() * 3.5) : 0;
    this.panicCoverHead = followWithPanic && rng() < 0.35;
    this.isGawkFilming = false;
    this.forcePoseRefresh = true;
  }

  /**
   * Level 3: Full sprint panic away from epicenter (5.0-6.2 m/s, 7-13s timer).
   */
  public triggerPanicFlee(
    threatX: number,
    threatZ: number,
    durationSec: number,
    graph: PedestrianGraph,
    collisionWorld: CollisionWorld,
    rng: () => number
  ): void {
    if (this.reactionState === 'KNOCKED_DOWN' || this.reactionState === 'GETTING_UP') return;
    this.detachFromBenchIfSeated(graph, collisionWorld);

    this.reactionThreatX = threatX;
    this.reactionThreatZ = threatZ;
    this.panicTimer = Math.max(this.panicTimer, durationSec);

    if (this.reactionState !== 'PANIC_FLEE' && this.reactionState !== 'DODGE_DIVE') {
      this.reactionState = 'PANIC_FLEE';
      this.reactionTimer = 0;
      this.reactionDuration = this.panicTimer;
      this.panicCoverHead = rng() < 0.36;
      this.fleeSpeed = 5.0 + rng() * 1.2;
      this.isGawkFilming = false;
      this.bodyPitch = 0;
      this.bodyRoll = 0;
      this.bodyHeightOffset = 0;
      this.forcePoseRefresh = true;
    }
  }

  /**
   * Level 3: Curious spectator stops on safe sidewalk and films/gawks at a crash for 5-9s.
   */
  public triggerGawkCrash(
    crashX: number,
    crashZ: number,
    durationSec: number,
    filming: boolean,
    graph: PedestrianGraph,
    collisionWorld: CollisionWorld
  ): void {
    if (this.reactionState !== 'NONE' && this.reactionState !== 'GAWK_CRASH') return;
    if (this.isOnCrosswalk) return; // Never stop in the middle of the road to gawk!

    this.detachFromBenchIfSeated(graph, collisionWorld);
    this.reactionState = 'GAWK_CRASH';
    this.reactionThreatX = crashX;
    this.reactionThreatZ = crashZ;
    this.reactionTimer = 0;
    this.reactionDuration = durationSec;
    this.isGawkFilming = filming;
    this.vx = 0;
    this.vz = 0;
    this.currentSpeed = 0;
    this.speedRatio = 0;
    this.forcePoseRefresh = true;
  }

  /**
   * Level 4: Analytical zero-GC ballistic knockdown from a >= 12 km/h vehicle collision.
   */
  public triggerKnockdown(
    impulseDirX: number,
    impulseDirZ: number,
    impactSpeedMs: number,
    threatX: number,
    threatZ: number,
    graph: PedestrianGraph,
    collisionWorld: CollisionWorld,
    rng: () => number
  ): void {
    this.detachFromBenchIfSeated(graph, collisionWorld);

    const len = Math.hypot(impulseDirX, impulseDirZ);
    const nx = len > 1e-4 ? impulseDirX / len : Math.sin(this.yaw);
    const nz = len > 1e-4 ? impulseDirZ / len : Math.cos(this.yaw);

    const speedKmh = impactSpeedMs * 3.6;
    const isSevere = speedKmh > 48.0;

    // Realistic GTA arcade-sandbox launch impulse
    const horizSpeed = Math.max(3.6, Math.min(14.5, impactSpeedMs * 0.78 + 1.8));
    const launchVy = Math.max(2.2, Math.min(6.2, impactSpeedMs * 0.22 + 1.4));

    this.knockVx = nx * horizSpeed;
    this.knockVz = nz * horizSpeed;
    this.knockVy = launchVy;
    this.knockAirborne = true;
    this.knockHasBounced = false;
    this.knockGrounded = false;
    this.knockSevere = isSevere;
    this.knockFellInWater = false;
    this.knockWaterTimer = 0;
    this.needsPoolRecycle = false;

    // Orient facing away/along launch and impart lively airborne tumble
    this.yaw = Math.atan2(nx, nz);
    const sideRoll = rng();
    this.knockLieSide = sideRoll < 0.45 ? 0 : sideRoll < 0.72 ? 1 : -1;
    this.knockPitch = 0.2;
    this.knockRoll = 0;
    this.knockPitchVel = (4.2 + rng() * 3.8) * (rng() < 0.65 ? 1 : -1);
    this.knockRollVel = (2.8 + rng() * 4.2) * (rng() < 0.5 ? 1 : -1);

    this.reactionState = 'KNOCKED_DOWN';
    this.reactionThreatX = threatX;
    this.reactionThreatZ = threatZ;
    this.reactionTimer = 0;
    this.reactionDuration = isSevere ? 12.0 + rng() * 3.0 : 2.8 + rng() * 1.2;
    this.hitCooldown = 0.45;
    this.isGawkFilming = false;
    this.isOnCrosswalk = false;
    this.forcePoseRefresh = true;
  }

  /**
   * Called immediately when a bench is destroyed by a vehicle impact!
   * Forces a seated pedestrian off the bench into an instant evasive reaction.
   */
  public onBenchBroken(benchIndex: number, graph: PedestrianGraph, rng: () => number): void {
    if (this.assignedBenchIndex !== benchIndex) return;
    const slot = graph.benchSlots[benchIndex];
    this.releaseBench(graph);
    this.approachingBench = false;
    if (slot && this.state === 'SITTING_BENCH') {
      const bx = slot.x;
      const bz = slot.z;
      this.x = slot.approachX;
      this.z = slot.approachZ;
      this.currentNodeIndex = slot.nearestNodeIndex;
      this.prevNodeIndex = -1;
      this.state = this.appearance.prefersJog ? 'JOGGING' : 'WALKING';

      // Step 25: Sitting pedestrian on a smashed bench dives or sprints away in panic!
      const awayX = slot.approachX - bx;
      const awayZ = slot.approachZ - bz;
      const len = Math.hypot(awayX, awayZ);
      const nx = len > 1e-3 ? awayX / len : Math.sin(slot.facingYaw);
      const nz = len > 1e-3 ? awayZ / len : Math.cos(slot.facingYaw);

      this.dodgeDirX = nx;
      this.dodgeDirZ = nz;
      this.dodgeSide = rng() < 0.5 ? 1 : -1;
      this.diveSpeed = 5.4;
      this.diveArcY = 0;
      this.yaw = Math.atan2(nx, nz);
      this.reactionState = 'DODGE_DIVE';
      this.reactionThreatX = bx;
      this.reactionThreatZ = bz;
      this.reactionTimer = 0;
      this.reactionDuration = 0.78;
      this.panicTimer = 8.5 + rng() * 3.5;
      this.panicCoverHead = rng() < 0.4;
      this.forcePoseRefresh = true;
    }
  }

  public getAssignedBenchIndex(): number {
    return this.assignedBenchIndex;
  }

  private releaseBench(graph: PedestrianGraph): void {
    if (this.assignedBenchIndex >= 0) {
      const slot = graph.benchSlots[this.assignedBenchIndex];
      if (slot && slot.occupiedByAgentId === this.slotIndex) {
        slot.occupiedByAgentId = -1;
      }
      this.assignedBenchIndex = -1;
    }
    this.approachingBench = false;
  }

  /**
   * Main per-frame FSM & locomotion step (strictly ZERO heap allocations).
   */
  public update(dt: number, ctx: PedestrianUpdateContext): void {
    if (!this.active) return;

    this.idleTimer += dt;
    if (this.hitCooldown > 0) this.hitCooldown = Math.max(0, this.hitCooldown - dt);
    if (this.nearMissCooldown > 0) this.nearMissCooldown = Math.max(0, this.nearMissCooldown - dt);
    if (this.shoveCooldown > 0) this.shoveCooldown = Math.max(0, this.shoveCooldown - dt);
    if (this.crosswalkHurryTimer > 0) {
      this.crosswalkHurryTimer = Math.max(0, this.crosswalkHurryTimer - dt);
    }
    if (this.wallSlideLockTimer > 0) {
      this.wallSlideLockTimer = Math.max(0, this.wallSlideLockTimer - dt);
    }

    // Smooth blend factor for reaction animations
    const targetBlend = this.reactionState === 'NONE' ? 0 : 1;
    this.reactionBlend += (targetBlend - this.reactionBlend) * (1 - Math.exp(-14 * dt));

    // Step 25: Active reaction states take full priority over peaceful sidewalk FSM
    if (this.reactionState !== 'NONE') {
      this.updateReactiveState(dt, ctx);
      return;
    }

    // Smoothly reset body orientation offsets back to upright
    this.bodyPitch *= Math.exp(-12 * dt);
    this.bodyRoll *= Math.exp(-12 * dt);
    this.bodyHeightOffset *= Math.exp(-12 * dt);

    // 1. SITTING_BENCH state: verify bench is still intact every frame!
    if (this.state === 'SITTING_BENCH') {
      const slot =
        this.assignedBenchIndex >= 0 ? ctx.graph.benchSlots[this.assignedBenchIndex] : null;
      if (!slot || ctx.isBenchBroken(slot.propId)) {
        this.onBenchBroken(this.assignedBenchIndex, ctx.graph, ctx.rng);
        return;
      }
      this.vx = 0;
      this.vz = 0;
      this.currentSpeed = 0;
      this.speedRatio = 0;
      this.stateDuration -= dt;
      if (this.stateDuration <= 0) {
        this.x = slot.approachX;
        this.z = slot.approachZ;
        const g = ctx.collisionWorld.getGroundHeight(this.x, this.z);
        this.y = g.height;
        this.currentNodeIndex = slot.nearestNodeIndex;
        this.prevNodeIndex = -1;
        this.releaseBench(ctx.graph);
        this.state = this.appearance.prefersJog ? 'JOGGING' : 'WALKING';
        this.pickNextEdge(ctx.graph, ctx.trafficLightSystem, ctx.rng, false);
        this.forcePoseRefresh = true;
      }
      return;
    }

    // 2. Stationary idle states (IDLE_PHONE, IDLE_LOOK_VIEW, IDLE_CHAT)
    if (
      this.state === 'IDLE_PHONE' ||
      this.state === 'IDLE_LOOK_VIEW' ||
      this.state === 'IDLE_CHAT'
    ) {
      this.vx = 0;
      this.vz = 0;
      this.currentSpeed = 0;
      this.speedRatio = 0;
      this.stateDuration -= dt;
      if (this.stateDuration <= 0) {
        this.state = this.appearance.prefersJog ? 'JOGGING' : 'WALKING';
        this.pickNextEdge(ctx.graph, ctx.trafficLightSystem, ctx.rng, false);
        this.forcePoseRefresh = true;
      }
      return;
    }

    // 3. WAITING_CROSSWALK state: wait neatly at curb until green (or broken-signal cautious pass)
    if (this.state === 'WAITING_CROSSWALK') {
      this.updateWaitingCrosswalk(dt, ctx);
      return;
    }

    // 4. Moving states: WALKING, JOGGING, CROSSING_STREET
    this.updateLocomotion(dt, ctx);
  }

  // =========================================================================
  // STEP 25 REACTIVE STATE MACHINE
  // =========================================================================

  private updateReactiveState(dt: number, ctx: PedestrianUpdateContext): void {
    this.reactionTimer += dt;
    this.forcePoseRefresh = true;

    switch (this.reactionState) {
      case 'STARTLE':
        this.updateStartle(dt, ctx);
        break;
      case 'STUMBLE':
        this.updateStumble(dt, ctx);
        break;
      case 'DODGE_DIVE':
        this.updateDodgeDive(dt, ctx);
        break;
      case 'PANIC_FLEE':
        this.updatePanicFlee(dt, ctx);
        break;
      case 'GAWK_CRASH':
        this.updateGawkCrash(dt, ctx);
        break;
      case 'KNOCKED_DOWN':
        this.updateKnockedDown(dt, ctx);
        break;
      case 'GETTING_UP':
        this.updateGettingUp(dt, ctx);
        break;
      case 'RECOVER_BREATH':
        this.updateRecoverBreath(dt, ctx);
        break;
      default:
        this.reactionState = 'NONE';
        break;
    }
  }

  private updateStartle(dt: number, ctx: PedestrianUpdateContext): void {
    // Face threat sharply while taking a quick reflexive half-step backward
    const toThreatX = this.reactionThreatX - this.x;
    const toThreatZ = this.reactionThreatZ - this.z;
    if (toThreatX * toThreatX + toThreatZ * toThreatZ > 0.04) {
      this.yaw = approachAngle(this.yaw, Math.atan2(toThreatX, toThreatZ), 14.0 * dt);
    }

    // Decelerate reflexive step-back smoothly
    const decay = Math.exp(-7.5 * dt);
    this.stumbleVx *= decay;
    this.stumbleVz *= decay;

    if (Math.hypot(this.stumbleVx, this.stumbleVz) > 0.08) {
      this.applySafeGroundStep(this.x + this.stumbleVx * dt, this.z + this.stumbleVz * dt, dt, ctx);
    } else {
      this.vx = 0;
      this.vz = 0;
      this.currentSpeed = 0;
      this.speedRatio = 0;
    }

    this.bodyPitch = -0.14 * Math.sin(Math.min(1, this.reactionTimer / 0.35) * Math.PI);
    this.bodyRoll = 0;
    this.bodyHeightOffset = 0;

    if (this.reactionTimer >= this.reactionDuration) {
      this.reactionState = 'NONE';
      this.bodyPitch = 0;
      this.reattachToNearestGraphNode(ctx);
    }
  }

  private updateStumble(dt: number, ctx: PedestrianUpdateContext): void {
    const toThreatX = this.reactionThreatX - this.x;
    const toThreatZ = this.reactionThreatZ - this.z;
    if (toThreatX * toThreatX + toThreatZ * toThreatZ > 0.04) {
      this.yaw = approachAngle(this.yaw, Math.atan2(toThreatX, toThreatZ), 10.0 * dt);
    }

    const decay = Math.exp(-4.8 * dt);
    this.stumbleVx *= decay;
    this.stumbleVz *= decay;

    const nextX = this.x + this.stumbleVx * dt;
    const nextZ = this.z + this.stumbleVz * dt;
    this.applySafeGroundStep(nextX, nextZ, dt, ctx);
    this.gaitPhase = (this.gaitPhase + this.currentSpeed * dt * 4.2) % (Math.PI * 200);

    const p = Math.min(1, this.reactionTimer / Math.max(0.2, this.reactionDuration));
    this.bodyPitch = -0.22 * Math.sin(p * Math.PI);
    this.bodyRoll = Math.sin(p * Math.PI * 2) * 0.16;
    this.bodyHeightOffset = 0;

    if (this.reactionTimer >= this.reactionDuration) {
      this.bodyPitch = 0;
      this.bodyRoll = 0;
      if (this.panicTimer > 0.5) {
        this.reactionState = 'PANIC_FLEE';
        this.reactionTimer = 0;
        this.reactionDuration = this.panicTimer;
      } else {
        this.reactionState = 'NONE';
        this.reattachToNearestGraphNode(ctx);
      }
    }
  }

  private updateDodgeDive(dt: number, ctx: PedestrianUpdateContext): void {
    const dur = Math.max(0.55, this.reactionDuration);
    const t = Math.min(1, this.reactionTimer / dur);

    // Horizontal burst (~5.8 m/s) during flight, decelerating via ground friction in second half
    const friction = t < 0.52 ? 1.4 : 6.8;
    this.diveSpeed *= Math.exp(-friction * dt);
    const stepX = this.x + this.dodgeDirX * this.diveSpeed * dt;
    const stepZ = this.z + this.dodgeDirZ * this.diveSpeed * dt;

    this.applySafeGroundStep(stepX, stepZ, dt, ctx);

    // Parabolic flight arc peaking ~0.45m in first 58% of dive, then rolling onto ground
    if (t < 0.58) {
      const arcPhase = t / 0.58;
      this.diveArcY = Math.sin(arcPhase * Math.PI) * 0.45;
      this.bodyRoll = this.dodgeSide * (1.28 * Math.sin(Math.min(1, arcPhase * 1.4) * Math.PI * 0.5));
      this.bodyPitch = 0.34 * Math.sin(arcPhase * Math.PI);
    } else {
      const rollPhase = (t - 0.58) / 0.42;
      this.diveArcY = 0;
      // Smooth tuck-and-recover roll back upright
      this.bodyRoll = this.dodgeSide * 1.28 * (1 - rollPhase);
      this.bodyPitch = 0.28 * (1 - rollPhase);
    }
    this.bodyHeightOffset = this.diveArcY;

    if (this.reactionTimer >= dur) {
      this.diveArcY = 0;
      this.bodyPitch = 0;
      this.bodyRoll = 0;
      this.bodyHeightOffset = 0;
      this.reactionState = 'PANIC_FLEE';
      this.reactionTimer = 0;
      this.reactionDuration = Math.max(7.0, this.panicTimer);
    }
  }

  private updatePanicFlee(dt: number, ctx: PedestrianUpdateContext): void {
    this.panicTimer -= dt;

    // 1. Primary escape vector away from threat epicenter
    let awayX = this.x - this.reactionThreatX;
    let awayZ = this.z - this.reactionThreatZ;
    let distThreat = Math.hypot(awayX, awayZ);
    if (distThreat < 1e-3) {
      awayX = Math.sin(this.yaw);
      awayZ = Math.cos(this.yaw);
      distThreat = 1;
    }
    let dirX = awayX / distThreat;
    let dirZ = awayZ / distThreat;

    // Extend panic if player/threat vehicle is still close (< 18m)
    const pdx = this.x - ctx.playerX;
    const pdz = this.z - ctx.playerZ;
    const playerDistSq = pdx * pdx + pdz * pdz;
    if (ctx.playerInVehicle && playerDistSq < 18 * 18) {
      this.panicTimer = Math.max(this.panicTimer, 4.5);
      this.reactionThreatX = ctx.playerX;
      this.reactionThreatZ = ctx.playerZ;
    }

    // 2. Staggered steering away from other fleeing peds, cars, and active hydrants
    if (((this.slotIndex + ctx.frameCounter) % 2) === 0) {
      this.computePanicSteering(dirX, dirZ, ctx);
    }
    dirX += this.steerX;
    dirZ += this.steerZ;

    // 3. Proactive ocean/pond & highway guardrail deflection before stepping
    const probeDist = 2.4;
    const probeX = this.x + dirX * probeDist;
    const probeZ = this.z + dirZ * probeDist;
    if (this.isForbiddenFleePoint(probeX, probeZ, ctx)) {
      // Try left & right 90-deg shoreline/curb tangents; pick whichever is valid and further from threat
      const t1x = -dirZ;
      const t1z = dirX;
      const t2x = dirZ;
      const t2z = -dirX;
      const ok1 = !this.isForbiddenFleePoint(this.x + t1x * probeDist, this.z + t1z * probeDist, ctx);
      const ok2 = !this.isForbiddenFleePoint(this.x + t2x * probeDist, this.z + t2z * probeDist, ctx);
      if (ok1 && ok2) {
        const d1 =
          (this.x + t1x * 3 - this.reactionThreatX) ** 2 +
          (this.z + t1z * 3 - this.reactionThreatZ) ** 2;
        const d2 =
          (this.x + t2x * 3 - this.reactionThreatX) ** 2 +
          (this.z + t2z * 3 - this.reactionThreatZ) ** 2;
        dirX = d1 >= d2 ? t1x : t2x;
        dirZ = d1 >= d2 ? t1z : t2z;
      } else if (ok1) {
        dirX = t1x;
        dirZ = t1z;
      } else if (ok2) {
        dirX = t2x;
        dirZ = t2z;
      } else {
        // Flip strictly inland / back toward city interior
        dirX = -dirX;
        dirZ = -dirZ;
      }
    }

    const dLen = Math.hypot(dirX, dirZ);
    if (dLen > 1e-4) {
      dirX /= dLen;
      dirZ /= dLen;
    }

    const stepDist = this.fleeSpeed * dt;
    let nextX = this.x + dirX * stepDist;
    let nextZ = this.z + dirZ * stepDist;

    // 4. Hard wall-sliding collision resolution (NEVER gets stuck face-first in building corners!)
    const res = ctx.collisionWorld.resolveCircle(nextX, nextZ, this.radius, this.circleScratch);
    if (res.collided) {
      nextX += res.pushX;
      nextZ += res.pushZ;

      // Slide along wall tangent using collision normal
      const nx = res.normalX;
      const nz = res.normalZ;
      const dot = dirX * nx + dirZ * nz;
      if (dot < 0) {
        let tx = dirX - dot * nx;
        let tz = dirZ - dot * nz;
        const tLen = Math.hypot(tx, tz);
        if (tLen < 0.25) {
          // Hit wall nearly head-on -> pick locked lateral slide tangent
          if (this.wallSlideLockTimer <= 0) {
            const leftTx = -nz;
            const leftTz = nx;
            const rightTx = nz;
            const rightTz = -nx;
            const dl =
              (this.x + leftTx * 3 - this.reactionThreatX) ** 2 +
              (this.z + leftTz * 3 - this.reactionThreatZ) ** 2;
            const dr =
              (this.x + rightTx * 3 - this.reactionThreatX) ** 2 +
              (this.z + rightTz * 3 - this.reactionThreatZ) ** 2;
            this.wallSlideSign = dl >= dr ? 1 : -1;
            this.wallSlideLockTimer = 1.1;
          }
          tx = -nz * this.wallSlideSign;
          tz = nx * this.wallSlideSign;
        } else {
          tx /= tLen;
          tz /= tLen;
        }
        const slideX = this.x + tx * stepDist * 0.92 + res.pushX;
        const slideZ = this.z + tz * stepDist * 0.92 + res.pushZ;
        const res2 = ctx.collisionWorld.resolveCircle(slideX, slideZ, this.radius, this.circleScratch);
        nextX = res2.collided ? slideX + res2.pushX : slideX;
        nextZ = res2.collided ? slideZ + res2.pushZ : slideZ;
      }
    }

    // 5. Strict water & highway final guard
    if (this.isForbiddenFleePoint(nextX, nextZ, ctx)) {
      nextX = this.x;
      nextZ = this.z;
    }

    const actualDx = nextX - this.x;
    const actualDz = nextZ - this.z;
    const actualDist = Math.hypot(actualDx, actualDz);
    this.x = nextX;
    this.z = nextZ;

    const ground = ctx.collisionWorld.getGroundHeight(this.x, this.z);
    const yBlend = 1 - Math.exp(-18 * dt);
    this.y += (ground.height - this.y) * yBlend;
    this.isOnCrosswalk = ground.surface === 'road';

    const invDt = dt > 1e-4 ? 1 / dt : 60;
    this.vx = actualDx * invDt;
    this.vz = actualDz * invDt;
    this.currentSpeed = actualDist * invDt;
    this.speedRatio = Math.min(1, this.currentSpeed / 5.4);
    this.gaitPhase = (this.gaitPhase + actualDist * 2.55) % (Math.PI * 200);

    if (actualDist > 0.002) {
      this.yaw = approachAngle(this.yaw, Math.atan2(actualDx, actualDz), 11.5 * dt);
    }

    this.bodyPitch = 0;
    this.bodyRoll = 0;
    this.bodyHeightOffset = 0;

    // 6. Calm down once panic timer expires AND threat is > 32m away (or far away safety cap)
    const threatDistSq =
      (this.x - this.reactionThreatX) ** 2 + (this.z - this.reactionThreatZ) ** 2;
    if (this.panicTimer <= 0 && (threatDistSq > 32 * 32 || this.reactionTimer > 18.0)) {
      this.reactionState = 'RECOVER_BREATH';
      this.reactionTimer = 0;
      this.reactionDuration = 1.55 + ctx.rng() * 0.45;
      this.vx = 0;
      this.vz = 0;
      this.currentSpeed = 0;
      this.speedRatio = 0;
      this.isOnCrosswalk = false;
    }
  }

  private updateGawkCrash(dt: number, ctx: PedestrianUpdateContext): void {
    this.vx = 0;
    this.vz = 0;
    this.currentSpeed = 0;
    this.speedRatio = 0;
    this.bodyPitch = 0;
    this.bodyRoll = 0;
    this.bodyHeightOffset = 0;

    // Face strictly toward the crash epicenter
    const dx = this.reactionThreatX - this.x;
    const dz = this.reactionThreatZ - this.z;
    if (dx * dx + dz * dz > 0.09) {
      this.yaw = approachAngle(this.yaw, Math.atan2(dx, dz), 7.5 * dt);
    }

    if (this.reactionTimer >= this.reactionDuration) {
      this.isGawkFilming = false;
      this.reactionState = 'NONE';
      this.reattachToNearestGraphNode(ctx);
    }
  }

  private updateKnockedDown(dt: number, ctx: PedestrianUpdateContext): void {
    // Check if landed in deep water (trigger splash once, then recycle swiftly)
    if (this.knockFellInWater) {
      this.knockWaterTimer += dt;
      this.vx = 0;
      this.vz = 0;
      this.currentSpeed = 0;
      if (this.knockWaterTimer >= 1.1) {
        this.needsPoolRecycle = true;
      }
      return;
    }

    if (this.knockAirborne) {
      this.knockVy += BALLISTIC_GRAVITY * dt;
      let nextX = this.x + this.knockVx * dt;
      let nextZ = this.z + this.knockVz * dt;
      const nextY = this.y + this.knockVy * dt;

      // Wall bounce during flight (elastic restitution 0.35 — NEVER enters buildings!)
      const res = ctx.collisionWorld.resolveCircle(nextX, nextZ, this.radius, this.circleScratch);
      if (res.collided) {
        nextX += res.pushX;
        nextZ += res.pushZ;
        const dot = this.knockVx * res.normalX + this.knockVz * res.normalZ;
        if (dot < 0) {
          this.knockVx -= (1 + WALL_BOUNCE_RESTITUTION) * dot * res.normalX;
          this.knockVz -= (1 + WALL_BOUNCE_RESTITUTION) * dot * res.normalZ;
          this.knockVx *= 0.72;
          this.knockVz *= 0.72;
        }
      }

      this.x = nextX;
      this.z = nextZ;
      this.y = nextY;

      // Tumble orientation during flight
      this.knockPitch += this.knockPitchVel * dt;
      this.knockRoll += this.knockRollVel * dt;

      const ground = ctx.collisionWorld.getGroundHeight(this.x, this.z);
      const isOverPier = ground.surface === 'pier';

      // Check water landing (pond or ocean!)
      if (!isOverPier) {
        queryWaterAt(this.x, this.z, 0, ctx.waterBounds, this.waterScratch);
        const inPond = isInsideParkPond(this.x, this.z, ctx.waterBounds.pond);
        if ((this.waterScratch.isWater || inPond) && this.y <= this.waterScratch.surfaceY + 0.05) {
          this.y = this.waterScratch.surfaceY - 0.15;
          this.knockAirborne = false;
          this.knockGrounded = true;
          this.knockFellInWater = true;
          this.knockVx = 0;
          this.knockVy = 0;
          this.knockVz = 0;
          ctx.onWaterSplash?.(this.x, this.waterScratch.surfaceY, this.z, 1.15);
          return;
        }
      }

      // Ground impact check
      const landingY = ground.height + GROUND_LIE_OFFSET_Y;
      if (this.y <= landingY) {
        this.y = landingY;
        if (!this.knockHasBounced && Math.abs(this.knockVy) > 2.4) {
          // One crisp low physical bounce before sliding along asphalt
          this.knockHasBounced = true;
          this.knockVy = Math.abs(this.knockVy) * 0.28;
          this.knockVx *= 0.68;
          this.knockVz *= 0.68;
          this.knockPitchVel *= 0.45;
          this.knockRollVel *= 0.45;
        } else {
          this.knockAirborne = false;
          this.knockGrounded = true;
          this.knockVy = 0;
          this.knockPitchVel = 0;
          this.knockRollVel = 0;
        }
      }
    } else {
      // Sliding along asphalt with strong friction (~12 m/s^2) until resting flat
      const hSpeed = Math.hypot(this.knockVx, this.knockVz);
      if (hSpeed > 0.06) {
        const nextSpeed = Math.max(0, hSpeed - GROUND_SLIDE_DECEL * dt);
        const ratio = nextSpeed / hSpeed;
        this.knockVx *= ratio;
        this.knockVz *= ratio;

        let nextX = this.x + this.knockVx * dt;
        let nextZ = this.z + this.knockVz * dt;
        const res = ctx.collisionWorld.resolveCircle(nextX, nextZ, this.radius, this.circleScratch);
        if (res.collided) {
          nextX += res.pushX;
          nextZ += res.pushZ;
          this.knockVx *= 0.25;
          this.knockVz *= 0.25;
        }
        this.x = nextX;
        this.z = nextZ;
      } else {
        this.knockVx = 0;
        this.knockVz = 0;
      }

      const ground = ctx.collisionWorld.getGroundHeight(this.x, this.z);
      this.y = ground.height + GROUND_LIE_OFFSET_Y;

      if (ground.surface !== 'pier') {
        queryWaterAt(this.x, this.z, 0, ctx.waterBounds, this.waterScratch);
        const inPond = isInsideParkPond(this.x, this.z, ctx.waterBounds.pond);
        if ((this.waterScratch.isWater && this.waterScratch.depth > 0.08) || inPond) {
          this.y = this.waterScratch.surfaceY - 0.15;
          this.knockFellInWater = true;
          this.knockVx = 0;
          this.knockVz = 0;
          ctx.onWaterSplash?.(this.x, this.waterScratch.surfaceY, this.z, 0.95);
          return;
        }
      }

      // Smoothly settle body flat on back or side
      const targetPitch = -Math.PI * 0.5;
      const targetRoll = this.knockLieSide * 0.72;
      const settle = 1 - Math.exp(-10 * dt);
      this.knockPitch += (targetPitch - this.knockPitch) * settle;
      this.knockRoll += (targetRoll - this.knockRoll) * settle;
    }

    this.vx = this.knockVx;
    this.vz = this.knockVz;
    this.currentSpeed = Math.hypot(this.knockVx, this.knockVz);
    this.speedRatio = 0;
    this.bodyPitch = this.knockPitch;
    this.bodyRoll = this.knockRoll;
    this.bodyHeightOffset = 0;

    // Keep TrafficSensorSystem aware of downed pedestrian lying on the road!
    const groundSurf = ctx.collisionWorld.getGroundHeight(this.x, this.z).surface;
    this.isOnCrosswalk = groundSurf === 'road';

    // Recovery after lying timer expires (moderate hits get up quickly; severe hits rest 12-15s)
    if (this.knockGrounded && this.reactionTimer >= this.reactionDuration) {
      if (this.knockSevere) {
        const pdx = this.x - ctx.playerX;
        const pdz = this.z - ctx.playerZ;
        if (pdx * pdx + pdz * pdz > 42 * 42) {
          this.needsPoolRecycle = true;
          return;
        }
      }
      this.reactionState = 'GETTING_UP';
      this.reactionTimer = 0;
      this.reactionDuration = 1.12;
      this.knockVx = 0;
      this.knockVz = 0;
      this.knockVy = 0;
    }
  }

  private updateGettingUp(dt: number, ctx: PedestrianUpdateContext): void {
    const dur = Math.max(0.8, this.reactionDuration);
    const t = Math.min(1, this.reactionTimer / dur);
    const ground = ctx.collisionWorld.getGroundHeight(this.x, this.z);

    // Smoothly stand up from lying flat (y = groundY + 0.14 -> groundY)
    this.y = ground.height + GROUND_LIE_OFFSET_Y * (1 - t);
    this.bodyPitch = -Math.PI * 0.5 * (1 - t) * (1 - t);
    this.bodyRoll = this.knockLieSide * 0.72 * (1 - t);
    this.bodyHeightOffset = 0;
    this.vx = 0;
    this.vz = 0;
    this.currentSpeed = 0;
    this.speedRatio = 0;

    if (this.reactionTimer >= dur) {
      this.y = ground.height;
      this.bodyPitch = 0;
      this.bodyRoll = 0;
      this.reactionState = 'PANIC_FLEE';
      this.reactionTimer = 0;
      this.panicTimer = 6.5 + ctx.rng() * 3.5;
      this.reactionDuration = this.panicTimer;
      this.fleeSpeed = this.knockSevere ? 3.8 : 4.8 + ctx.rng() * 0.9; // slightly winded after hit
      this.knockSevere = false;
    }
  }

  private updateRecoverBreath(dt: number, ctx: PedestrianUpdateContext): void {
    this.vx = 0;
    this.vz = 0;
    this.currentSpeed = 0;
    this.speedRatio = 0;
    this.bodyPitch = 0;
    this.bodyRoll = 0;
    this.bodyHeightOffset = 0;

    const ground = ctx.collisionWorld.getGroundHeight(this.x, this.z);
    this.y += (ground.height - this.y) * (1 - Math.exp(-12 * dt));

    if (this.reactionTimer >= this.reactionDuration) {
      this.reactionState = 'NONE';
      this.panicTimer = 0;
      this.reattachToNearestGraphNode(ctx);
    }
  }

  private applySafeGroundStep(
    targetX: number,
    targetZ: number,
    dt: number,
    ctx: PedestrianUpdateContext
  ): void {
    let nextX = targetX;
    let nextZ = targetZ;

    const res = ctx.collisionWorld.resolveCircle(nextX, nextZ, this.radius, this.circleScratch);
    if (res.collided) {
      nextX += res.pushX;
      nextZ += res.pushZ;
    }

    if (this.isForbiddenFleePoint(nextX, nextZ, ctx)) {
      nextX = this.x;
      nextZ = this.z;
    }

    const actualDx = nextX - this.x;
    const actualDz = nextZ - this.z;
    const actualDist = Math.hypot(actualDx, actualDz);
    this.x = nextX;
    this.z = nextZ;

    const ground = ctx.collisionWorld.getGroundHeight(this.x, this.z);
    this.y += (ground.height - this.y) * (1 - Math.exp(-18 * dt));

    const invDt = dt > 1e-4 ? 1 / dt : 60;
    this.vx = actualDx * invDt;
    this.vz = actualDz * invDt;
    this.currentSpeed = actualDist * invDt;
    this.speedRatio = Math.min(1, this.currentSpeed / 4.5);
  }

  private isForbiddenFleePoint(x: number, z: number, ctx: PedestrianUpdateContext): boolean {
    if (ctx.isOnHighway && ctx.isOnHighway(x, z)) {
      return true;
    }
    const ground = ctx.collisionWorld.getGroundHeight(x, z);
    if (ground.surface === 'pier') return false;
    if (isInsideParkPond(x, z, ctx.waterBounds.pond)) return true;
    queryWaterAt(x, z, 0, ctx.waterBounds, this.waterScratch);
    return this.waterScratch.depth > 0.1 || this.waterScratch.isWater;
  }

  private computePanicSteering(
    dirX: number,
    dirZ: number,
    ctx: PedestrianUpdateContext
  ): void {
    let sx = 0;
    let sz = 0;

    // 1. Soft separation from other fleeing pedestrians so crowd fans out organically
    const pedCount = ctx.queryNearbyPeds(this.x, this.z, 1.5, this.nearbyScratch);
    for (let i = 0; i < pedCount; i++) {
      const other = this.nearbyScratch[i];
      if (other === this || !other.active) continue;
      const dx = this.x - other.x;
      const dz = this.z - other.z;
      const dSq = dx * dx + dz * dz;
      if (dSq < 1e-5 || dSq > 1.5 * 1.5) continue;
      const dist = Math.sqrt(dSq);
      const push = ((1.5 - dist) / 1.5) * 1.2;
      sx += (dx / dist) * push;
      sz += (dz / dist) * push;
    }

    // 2. Active hydrant water-jet avoidance (flee around spray!)
    const hydrants = ctx.activeHydrants;
    if (hydrants) {
      for (let i = 0; i < hydrants.length; i++) {
        const h = hydrants[i];
        if (!h.active) continue;
        const dx = this.x - h.x;
        const dz = this.z - h.z;
        const r = h.radius + 0.8;
        const dSq = dx * dx + dz * dz;
        if (dSq > 1e-4 && dSq < r * r) {
          const dist = Math.sqrt(dSq);
          const push = ((r - dist) / r) * 2.4;
          sx += (dx / dist) * push;
          sz += (dz / dist) * push;
        }
      }
    }

    // 3. Vehicles & fallen obstacles
    const obs = ctx.dynamicObstacles;
    const obsCount = ctx.dynamicObstacleCount;
    for (let i = 0; i < obsCount; i++) {
      const o = obs[i];
      const dx = this.x - o.x;
      const dz = this.z - o.z;
      const margin = o.radius + (o.isVehicle ? 1.45 : 0.75);
      const dSq = dx * dx + dz * dz;
      if (dSq < 1e-5 || dSq > margin * margin) continue;
      const dist = Math.sqrt(dSq);
      const push = ((margin - dist) / margin) * 2.1;
      sx += (dx / dist) * push;
      sz += (dz / dist) * push;
    }

    // Slight perpendicular jitter against direct head-on deadlock
    const sLen = Math.hypot(sx, sz);
    if (sLen > 1.8) {
      const inv = 1.8 / sLen;
      sx *= inv;
      sz *= inv;
    }
    // Keep away from reversing straight into threat
    if (sx * dirX + sz * dirZ < -1.1) {
      sx *= 0.4;
      sz *= 0.4;
    }
    this.steerX = sx;
    this.steerZ = sz;
  }

  /**
   * Seamlessly re-attaches agent onto the nearest valid PedestrianGraph node after recovery.
   */
  public reattachToNearestGraphNode(ctx: PedestrianUpdateContext): void {
    const nearestIdx = ctx.graph.findNearestNodeIndex(this.x, this.z, 140);
    if (nearestIdx >= 0) {
      this.currentNodeIndex = nearestIdx;
      this.prevNodeIndex = -1;
      this.targetNodeIndex = -1;
      this.currentEdgeIndex = -1;
      this.isOnCrosswalk = false;
      this.stuckTimer = 0;
      this.lastProgressX = this.x;
      this.lastProgressZ = this.z;
      this.state = this.appearance.prefersJog ? 'JOGGING' : 'WALKING';
      this.pickNextEdge(ctx.graph, ctx.trafficLightSystem, ctx.rng, true);
    }
  }

  // =========================================================================
  // STEP 24 PEACEFUL LOCOMOTION & CROSSWALK FSM
  // =========================================================================

  private updateWaitingCrosswalk(dt: number, ctx: PedestrianUpdateContext): void {
    const edge =
      this.currentEdgeIndex >= 0 ? ctx.graph.edges[this.currentEdgeIndex] : null;
    if (!edge || !edge.isCrosswalk) {
      this.state = 'WALKING';
      this.pickNextEdge(ctx.graph, ctx.trafficLightSystem, ctx.rng, false);
      return;
    }

    // Gently settle onto exact jittered curb waiting position
    const dx = this.waitX - this.x;
    const dz = this.waitZ - this.z;
    const dist = Math.hypot(dx, dz);
    if (dist > 0.14) {
      const step = Math.min(dist, 1.15 * dt);
      this.x += (dx / dist) * step;
      this.z += (dz / dist) * step;
      this.currentSpeed = step / Math.max(1e-4, dt);
      this.speedRatio = Math.min(1, this.currentSpeed / 1.4);
      this.gaitPhase += this.currentSpeed * dt * 3.2;
    } else {
      this.currentSpeed = 0;
      this.speedRatio = 0;
    }
    this.vx = 0;
    this.vz = 0;
    this.yaw = approachAngle(this.yaw, this.waitFaceYaw, 5.0 * dt);

    // Check TrafficLightSystem permission
    const tls = ctx.trafficLightSystem;
    let canCrossNow = true;

    if (edge.isSignalized && edge.intersectionId && edge.crossAxis && tls) {
      if (tls.isAxisBrokenAllPoles(edge.intersectionId, edge.crossAxis)) {
        this.brokenSignalTimer += dt;
        canCrossNow =
          this.brokenSignalTimer >= BROKEN_SIGNAL_WAIT_SEC &&
          !this.hasIncomingVehicleHazard(ctx, 13.5);
      } else {
        this.brokenSignalTimer = 0;
        canCrossNow = tls.canPedestrianCross(edge.intersectionId, edge.crossAxis);
      }
    } else {
      this.brokenSignalTimer += dt;
      canCrossNow =
        this.brokenSignalTimer >= 0.4 && !this.hasIncomingVehicleHazard(ctx, 10.0);
    }

    if (canCrossNow) {
      this.state = 'CROSSING_STREET';
      this.isOnCrosswalk = true;
      this.brokenSignalTimer = 0;
      this.stuckTimer = 0;
      this.lastProgressX = this.x;
      this.lastProgressZ = this.z;
      this.forcePoseRefresh = true;
    }
  }

  private hasIncomingVehicleHazard(ctx: PedestrianUpdateContext, checkDist: number): boolean {
    const checkSq = checkDist * checkDist;
    const obs = ctx.dynamicObstacles;
    const count = ctx.dynamicObstacleCount;
    for (let i = 0; i < count; i++) {
      const o = obs[i];
      if (!o.isVehicle) continue;
      const dx = o.x - this.x;
      const dz = o.z - this.z;
      const dSq = dx * dx + dz * dz;
      if (dSq > checkSq) continue;
      const speedSq = o.vx * o.vx + o.vz * o.vz;
      if (speedSq < 2.25) continue;
      const approaching = dx * o.vx + dz * o.vz < 0;
      if (approaching) return true;
    }
    return false;
  }

  private updateLocomotion(dt: number, ctx: PedestrianUpdateContext): void {
    const graph = ctx.graph;

    // Approaching an assigned intact bench
    if (this.approachingBench && this.assignedBenchIndex >= 0) {
      const slot = graph.benchSlots[this.assignedBenchIndex];
      if (!slot || ctx.isBenchBroken(slot.propId)) {
        this.releaseBench(graph);
      } else {
        const dx = slot.approachX - this.x;
        const dz = slot.approachZ - this.z;
        const dist = Math.hypot(dx, dz);
        if (dist < 0.55) {
          this.x = slot.x;
          this.z = slot.z;
          this.y = slot.y - 0.45;
          this.yaw = slot.facingYaw;
          this.vx = 0;
          this.vz = 0;
          this.currentSpeed = 0;
          this.speedRatio = 0;
          this.approachingBench = false;
          this.state = 'SITTING_BENCH';
          this.stateDuration = 15 + ctx.rng() * 20;
          this.idleTimer = 0;
          this.forcePoseRefresh = true;
          return;
        }
        this.stepTowardsPoint(slot.approachX, slot.approachZ, this.appearance.walkSpeed, dt, ctx, false);
        return;
      }
    }

    if (this.currentEdgeIndex < 0 || this.targetNodeIndex < 0) {
      this.pickNextEdge(graph, ctx.trafficLightSystem, ctx.rng, false);
      if (this.currentEdgeIndex < 0 || this.targetNodeIndex < 0) return;
    }

    const edge = graph.edges[this.currentEdgeIndex];
    const targetNode = graph.nodes[this.targetNodeIndex];
    const fromNode = graph.nodes[this.currentNodeIndex];

    const forwardAlongEdge = edge.toIndex === this.targetNodeIndex;
    const tDirX = forwardAlongEdge ? edge.dirX : -edge.dirX;
    const tDirZ = forwardAlongEdge ? edge.dirZ : -edge.dirZ;
    const rightX = -tDirZ;
    const rightZ = tDirX;
    const laneOffset = edge.laneOffset;

    const goalX = targetNode.x + rightX * laneOffset;
    const goalZ = targetNode.z + rightZ * laneOffset;

    // Determine desired speed (including Intersection-Clear & Horn Hurry Rules!)
    let desiredSpeed = this.appearance.walkSpeed;
    if (this.state === 'JOGGING') {
      desiredSpeed = this.appearance.jogSpeed;
    } else if (this.state === 'CROSSING_STREET') {
      this.isOnCrosswalk = true;
      desiredSpeed = this.appearance.prefersJog
        ? this.appearance.jogSpeed
        : Math.max(this.appearance.walkSpeed * 1.12, 1.48);

      if (this.crosswalkHurryTimer > 0) {
        desiredSpeed = Math.max(desiredSpeed, CROSSWALK_HURRY_SPEED);
      } else if (
        edge.isSignalized &&
        edge.intersectionId &&
        edge.crossAxis &&
        ctx.trafficLightSystem &&
        !ctx.trafficLightSystem.canPedestrianCross(edge.intersectionId, edge.crossAxis)
      ) {
        desiredSpeed = Math.max(desiredSpeed, CLEAR_INTERSECTION_JOG_SPEED);
      }
    } else {
      this.isOnCrosswalk = false;
      if (this.crosswalkHurryTimer > 0) {
        desiredSpeed = Math.max(desiredSpeed, 2.65);
      }
    }

    const dxGoal = goalX - this.x;
    const dzGoal = goalZ - this.z;
    const distToGoal = Math.hypot(dxGoal, dzGoal);

    const arrivalDist = edge.isCrosswalk ? 0.85 : 1.05;
    if (distToGoal <= arrivalDist) {
      this.onReachedNode(targetNode.index, fromNode.index, ctx);
      return;
    }

    this.stepTowardsPoint(goalX, goalZ, desiredSpeed, dt, ctx, edge.kind === 'pier');

    // Anti-stuck safeguard
    this.stuckTimer += dt;
    if (this.stuckTimer >= 3.2) {
      const movedSq =
        (this.x - this.lastProgressX) * (this.x - this.lastProgressX) +
        (this.z - this.lastProgressZ) * (this.z - this.lastProgressZ);
      this.stuckTimer = 0;
      this.lastProgressX = this.x;
      this.lastProgressZ = this.z;
      if (movedSq < 0.35 * 0.35) {
        const tmp = this.currentNodeIndex;
        this.currentNodeIndex = this.targetNodeIndex;
        this.targetNodeIndex = tmp;
        this.prevNodeIndex = -1;
      }
    }
  }

  private stepTowardsPoint(
    goalX: number,
    goalZ: number,
    desiredSpeed: number,
    dt: number,
    ctx: PedestrianUpdateContext,
    isOnPier: boolean
  ): void {
    const dx = goalX - this.x;
    const dz = goalZ - this.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 1e-4) return;

    const dirX = dx / dist;
    const dirZ = dz / dist;

    if (((this.slotIndex + ctx.frameCounter) % 3) === 0) {
      this.computeLocalSteering(dirX, dirZ, ctx);
    }

    let moveDirX = dirX + this.steerX;
    let moveDirZ = dirZ + this.steerZ;
    const moveLen = Math.hypot(moveDirX, moveDirZ);
    if (moveLen > 1e-4) {
      moveDirX /= moveLen;
      moveDirZ /= moveLen;
    } else {
      moveDirX = dirX;
      moveDirZ = dirZ;
    }

    const stepDist = Math.min(dist + 0.35, desiredSpeed * dt);
    let nextX = this.x + moveDirX * stepDist;
    let nextZ = this.z + moveDirZ * stepDist;

    const res = ctx.collisionWorld.resolveCircle(nextX, nextZ, this.radius, this.circleScratch);
    if (res.collided) {
      nextX += res.pushX;
      nextZ += res.pushZ;
    }

    const ground = ctx.collisionWorld.getGroundHeight(nextX, nextZ);
    const onPierSurface = isOnPier || ground.surface === 'pier';
    if (!onPierSurface) {
      if (isInsideParkPond(nextX, nextZ, ctx.waterBounds.pond)) {
        nextX = this.x;
        nextZ = this.z;
      } else {
        queryWaterAt(nextX, nextZ, 0, ctx.waterBounds, this.waterScratch);
        if (this.waterScratch.depth > 0.05 || this.waterScratch.isWater) {
          nextX = this.x;
          nextZ = this.z;
        }
      }
    }

    const actualDx = nextX - this.x;
    const actualDz = nextZ - this.z;
    const actualDist = Math.hypot(actualDx, actualDz);

    this.x = nextX;
    this.z = nextZ;

    const targetY = ground.height;
    const yBlend = 1 - Math.exp(-16 * dt);
    this.y += (targetY - this.y) * yBlend;

    const invDt = dt > 1e-4 ? 1 / dt : 60;
    this.vx = actualDx * invDt;
    this.vz = actualDz * invDt;
    this.currentSpeed = actualDist * invDt;

    const isJogSpeed = this.currentSpeed > 2.15;
    this.speedRatio = Math.min(1, this.currentSpeed / Math.max(0.8, desiredSpeed));

    const strideFreq = isJogSpeed ? 2.65 : 3.45;
    this.gaitPhase = (this.gaitPhase + actualDist * strideFreq) % (Math.PI * 200);

    if (actualDist > 0.002) {
      const targetYaw = Math.atan2(actualDx, actualDz);
      this.yaw = approachAngle(this.yaw, targetYaw, 8.5 * dt);
    }
  }

  private computeLocalSteering(
    dirX: number,
    dirZ: number,
    ctx: PedestrianUpdateContext
  ): void {
    let sx = 0;
    let sz = 0;

    // 1. Other pedestrians (personal space 0.82m)
    const pedCount = ctx.queryNearbyPeds(this.x, this.z, 1.85, this.nearbyScratch);
    for (let i = 0; i < pedCount; i++) {
      const other = this.nearbyScratch[i];
      if (other === this || !other.active) continue;
      const dx = this.x - other.x;
      const dz = this.z - other.z;
      const dSq = dx * dx + dz * dz;
      if (dSq < 1e-5 || dSq > 1.85 * 1.85) continue;
      const dist = Math.sqrt(dSq);
      const minGap = 0.82;
      if (dist < minGap) {
        const push = ((minGap - dist) / minGap) * 1.45;
        sx += (dx / dist) * push;
        sz += (dz / dist) * push;
      } else {
        const forwardDot = -dx * dirX - dz * dirZ;
        if (forwardDot > 0) {
          const soft = ((1.85 - dist) / 1.03) * 0.35;
          sx += -dirZ * soft;
          sz += dirX * soft;
        }
      }
    }

    // 2. Player avoidance
    const pdx = this.x - ctx.playerX;
    const pdz = this.z - ctx.playerZ;
    const pDistSq = pdx * pdx + pdz * pdz;
    const playerBubble = ctx.playerInVehicle ? 3.2 : 1.25;
    if (pDistSq > 1e-4 && pDistSq < playerBubble * playerBubble) {
      const pDist = Math.sqrt(pDistSq);
      const weight = ((playerBubble - pDist) / playerBubble) * (ctx.playerInVehicle ? 2.1 : 1.15);
      sx += (pdx / pDist) * weight;
      sz += (pdz / pDist) * weight;
    }

    // 3. Active hydrant fountain avoidance (pedestrians route around spray for 12-15s!)
    const hydrants = ctx.activeHydrants;
    if (hydrants) {
      for (let i = 0; i < hydrants.length; i++) {
        const h = hydrants[i];
        if (!h.active) continue;
        const dx = this.x - h.x;
        const dz = this.z - h.z;
        const r = h.radius;
        const dSq = dx * dx + dz * dz;
        if (dSq > 1e-4 && dSq < r * r) {
          const dist = Math.sqrt(dSq);
          const push = ((r - dist) / r) * 2.25;
          sx += (dx / dist) * push;
          sz += (dz / dist) * push;
        }
      }
    }

    // 4. Vehicles & fallen props avoidance
    const obs = ctx.dynamicObstacles;
    const obsCount = ctx.dynamicObstacleCount;
    for (let i = 0; i < obsCount; i++) {
      const o = obs[i];
      const dx = this.x - o.x;
      const dz = this.z - o.z;
      const margin = o.radius + (o.isVehicle ? 1.05 : 0.65);
      const dSq = dx * dx + dz * dz;
      if (dSq < 1e-5 || dSq > margin * margin) continue;
      const dist = Math.sqrt(dSq);
      const push = ((margin - dist) / margin) * (o.isVehicle ? 1.9 : 1.25);
      sx += (dx / dist) * push;
      sz += (dz / dist) * push;
    }

    const sLen = Math.hypot(sx, sz);
    if (sLen > 1.35) {
      const inv = 1.35 / sLen;
      sx *= inv;
      sz *= inv;
    }
    this.steerX = sx;
    this.steerZ = sz;
  }

  private onReachedNode(
    reachedIdx: number,
    previousIdx: number,
    ctx: PedestrianUpdateContext
  ): void {
    const graph = ctx.graph;
    const node = graph.nodes[reachedIdx];
    this.prevNodeIndex = previousIdx;
    this.currentNodeIndex = reachedIdx;
    this.isOnCrosswalk = false;
    this.stuckTimer = 0;
    this.lastProgressX = this.x;
    this.lastProgressZ = this.z;

    const spec = PEDESTRIAN_ARCHETYPES[this.appearance.archetype];
    const rng = ctx.rng;

    if (node.kind === 'pier_view' && rng() < 0.78) {
      this.state = 'IDLE_LOOK_VIEW';
      this.stateDuration = 5.5 + rng() * 9.0;
      this.yaw = node.viewYaw + (rng() * 2 - 1) * 0.25;
      this.idleTimer = 0;
      this.forcePoseRefresh = true;
      return;
    }
    if ((node.kind === 'pond_loop' || node.kind === 'promenade') && !this.appearance.prefersJog && rng() < 0.14) {
      this.state = 'IDLE_LOOK_VIEW';
      this.stateDuration = 4.0 + rng() * 6.0;
      this.yaw = node.viewYaw + (rng() * 2 - 1) * 0.25;
      this.idleTimer = 0;
      this.forcePoseRefresh = true;
      return;
    }

    if (!this.appearance.prefersJog && rng() < spec.benchSitChance * 0.45) {
      const bench = this.findNearbyVacantBench(node.index, graph, ctx.isBenchBroken);
      if (bench) {
        bench.occupiedByAgentId = this.slotIndex;
        this.assignedBenchIndex = bench.index;
        this.approachingBench = true;
        this.state = 'WALKING';
        return;
      }
    }

    if (!this.appearance.prefersJog && rng() < 0.085) {
      if (this.appearance.hasPhone && rng() < 0.7) {
        this.state = 'IDLE_PHONE';
        this.stateDuration = 3.5 + rng() * 5.5;
      } else {
        this.state = 'IDLE_CHAT';
        this.stateDuration = 3.0 + rng() * 4.5;
      }
      this.idleTimer = 0;
      this.forcePoseRefresh = true;
      return;
    }

    this.pickNextEdge(graph, ctx.trafficLightSystem, rng, false);
  }

  private findNearbyVacantBench(
    nodeIndex: number,
    graph: PedestrianGraph,
    isBenchBroken: (propId: string) => boolean
  ): PedBenchSlot | null {
    const node = graph.nodes[nodeIndex];
    const slots = graph.benchSlots;
    let best: PedBenchSlot | null = null;
    let bestDistSq = 13.5 * 13.5;

    for (let i = 0; i < slots.length; i++) {
      const s = slots[i];
      if (s.occupiedByAgentId >= 0) continue;
      if (isBenchBroken(s.propId)) continue;
      const dx = s.approachX - node.x;
      const dz = s.approachZ - node.z;
      const dSq = dx * dx + dz * dz;
      if (dSq < bestDistSq) {
        bestDistSq = dSq;
        best = s;
      }
    }
    return best;
  }

  private pickNextEdge(
    graph: PedestrianGraph,
    trafficLightSystem: TrafficLightSystem | null,
    rng: () => number,
    avoidCrosswalkOnSpawn: boolean
  ): void {
    const node = graph.nodes[this.currentNodeIndex];
    if (!node || node.edgeIndices.length === 0) return;

    let bestEdge: PedGraphEdge | null = null;
    let bestScore = -1e9;
    const fwdX = Math.sin(this.yaw);
    const fwdZ = Math.cos(this.yaw);

    for (let i = 0; i < node.edgeIndices.length; i++) {
      const edge = graph.edges[node.edgeIndices[i]];
      const otherIdx = graph.getOtherNodeIndex(edge, this.currentNodeIndex);
      if (avoidCrosswalkOnSpawn && edge.isCrosswalk && node.edgeIndices.length > 1) {
        continue;
      }

      const other = graph.nodes[otherIdx];
      const dx = other.x - node.x;
      const dz = other.z - node.z;
      const len = Math.max(0.01, Math.hypot(dx, dz));
      const dot = (dx / len) * fwdX + (dz / len) * fwdZ;

      let score = dot * 1.15 + rng() * 1.35;
      if (otherIdx === this.prevNodeIndex) {
        score -= 2.4;
      }
      if (this.appearance.prefersJog && (edge.kind === 'park_path' || edge.kind === 'promenade')) {
        score += 0.55;
      }
      if (edge.isCrosswalk && edge.isSignalized && edge.intersectionId && edge.crossAxis && trafficLightSystem) {
        if (trafficLightSystem.canPedestrianCross(edge.intersectionId, edge.crossAxis)) {
          score += 0.35;
        }
      }

      if (score > bestScore) {
        bestScore = score;
        bestEdge = edge;
      }
    }

    if (!bestEdge) {
      bestEdge = graph.edges[node.edgeIndices[0]];
    }

    this.currentEdgeIndex = bestEdge.index;
    this.targetNodeIndex = graph.getOtherNodeIndex(bestEdge, this.currentNodeIndex);

    if (bestEdge.isCrosswalk) {
      const forwardAlongEdge = bestEdge.toIndex === this.targetNodeIndex;
      const tDirX = forwardAlongEdge ? bestEdge.dirX : -bestEdge.dirX;
      const tDirZ = forwardAlongEdge ? bestEdge.dirZ : -bestEdge.dirZ;
      const rightX = -tDirZ;
      const rightZ = tDirX;

      const baseWaitX = forwardAlongEdge ? bestEdge.waitAX : bestEdge.waitBX;
      const baseWaitZ = forwardAlongEdge ? bestEdge.waitAZ : bestEdge.waitBZ;
      const lateralOffset = bestEdge.laneOffset + this.waitJitter;
      this.waitX = baseWaitX + rightX * lateralOffset;
      this.waitZ = baseWaitZ + rightZ * lateralOffset;
      this.waitFaceYaw = Math.atan2(tDirX, tDirZ);

      const canCrossImmediately =
        bestEdge.isSignalized &&
        bestEdge.intersectionId &&
        bestEdge.crossAxis &&
        trafficLightSystem
          ? trafficLightSystem.canPedestrianCross(bestEdge.intersectionId, bestEdge.crossAxis)
          : false;

      if (canCrossImmediately) {
        this.state = 'CROSSING_STREET';
        this.isOnCrosswalk = true;
      } else {
        this.state = 'WAITING_CROSSWALK';
        this.isOnCrosswalk = false;
        this.brokenSignalTimer = 0;
        this.idleTimer = 0;
      }
      this.forcePoseRefresh = true;
    } else {
      this.state = this.appearance.prefersJog ? 'JOGGING' : 'WALKING';
      this.isOnCrosswalk = false;
    }
  }
}
