import type { CollisionWorld } from '../physics/CollisionWorld';
import type { VehicleClassId } from '../vehicles/VehicleCatalog';
import type { TrafficSignalColor } from './TrafficLightSystem';
import type { TrafficTurnSignal } from './TrafficPathFollower';
import {
  type DetourCorridorResult,
  type TrafficSensorQuery,
  type TrafficSensorResult,
  type TrafficSensorSystem,
  createDetourCorridorResult,
  createTrafficSensorResult,
} from './TrafficSensorSystem';

export type TrafficAIState =
  | 'CRUISING'
  | 'FOLLOWING'
  | 'BRAKING'
  | 'STOPPED'
  | 'YIELDING_JUNCTION'
  | 'DETOURING'
  | 'PANIC_BRAKE';

export type TrafficDriverPersonality = 'calm' | 'normal' | 'assertive';
export type TrafficHornPitchType = 'car' | 'suv' | 'truck';
export type TrafficHornUrgency = 'polite' | 'angry';

export interface TrafficHornEvent {
  readonly vehicleId: string;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly pitchType: TrafficHornPitchType;
  readonly duration: number;
  readonly urgency: TrafficHornUrgency;
}

export interface DriverPersonalityProfile {
  readonly personality: TrafficDriverPersonality;
  readonly speedFactor: number;
  readonly minGapMeters: number;
  readonly timeHeadwaySec: number;
  readonly accelRateMs2: number;
  readonly comfortableBrakeMs2: number;
  readonly patienceSec: number;
  readonly detourWaitSec: number;
}

export interface TrafficAIDecision {
  state: TrafficAIState;
  /** Desired speed limit in m/s (null = cruise at road zone speed) */
  speedLimitMs: number | null;
  /** Commanded stop distance ahead (null = none) */
  stopDistanceM: number | null;
  /** Active max acceleration rate (m/s^2) */
  accelRateMs2: number;
  /** Active max braking deceleration (m/s^2) */
  brakeRateMs2: number;
  /** True when brake lights must illuminate (active braking > 1.5 m/s^2 or stopped in queue) */
  brakeLightOn: boolean;
  /** Desired nose-dive pitch target (radians, >0 pitches nose down) */
  targetBrakePitchRad: number;
  /** Target lateral offset from lane center (+ = left, - = right) */
  targetLateralOffset: number;
  /** Optional turn signal override during detouring ('left' | 'right' | null) */
  turnSignalOverride: TrafficTurnSignal | null;
  /** True when stopped right behind a downed pedestrian or severe crash blockage */
  hazardOverride: boolean;
  /** High-beam headlight flash intensity boost (0..1) */
  highBeamFlash01: number;
  /** One-shot flag true on frame a horn event should be emitted */
  emitHorn: boolean;
  hornUrgency: TrafficHornUrgency;
  hornDuration: number;
  /** True while emergency PANIC_BRAKE above 35 km/h should kick skidmarks & tire smoke */
  panicSkidActive: boolean;
}

const PROFILES: Record<TrafficDriverPersonality, DriverPersonalityProfile> = {
  calm: {
    personality: 'calm',
    speedFactor: 0.93,
    minGapMeters: 5.3,
    timeHeadwaySec: 1.25,
    accelRateMs2: 3.4,
    comfortableBrakeMs2: 3.1,
    patienceSec: 3.2,
    detourWaitSec: 3.0,
  },
  normal: {
    personality: 'normal',
    speedFactor: 1.0,
    minGapMeters: 4.65,
    timeHeadwaySec: 1.05,
    accelRateMs2: 4.2,
    comfortableBrakeMs2: 3.6,
    patienceSec: 2.2,
    detourWaitSec: 2.3,
  },
  assertive: {
    personality: 'assertive',
    speedFactor: 1.1,
    minGapMeters: 4.2,
    timeHeadwaySec: 0.9,
    accelRateMs2: 5.0,
    comfortableBrakeMs2: 4.2,
    patienceSec: 1.4,
    detourWaitSec: 1.7,
  },
};

export function pickDriverPersonality(rand01: number): TrafficDriverPersonality {
  if (rand01 < 0.35) return 'calm';
  if (rand01 < 0.8) return 'normal';
  return 'assertive';
}

export function getProfileForPersonality(
  personality: TrafficDriverPersonality
): DriverPersonalityProfile {
  return PROFILES[personality];
}

export function getHornPitchTypeForClass(vehicleClass: VehicleClassId): TrafficHornPitchType {
  if (vehicleClass === 'van') return 'truck';
  if (vehicleClass === 'suv') return 'suv';
  return 'car';
}

/**
 * Pure simplified Intelligent Driver Model (IDM) longitudinal speed & deceleration solver.
 * Produces smooth, organic following distance & jam formation without harsh binary stops.
 */
export function computeIdmTargetSpeedAndDecel(
  egoSpeedMs: number,
  desiredCruiseMs: number,
  gapMeters: number,
  leadSpeedMs: number,
  minGapMeters: number,
  timeHeadwaySec: number,
  maxAccelMs2: number,
  comfortableBrakeMs2: number,
  out: { targetSpeedMs: number; commandDecelMs2: number }
): { targetSpeedMs: number; commandDecelMs2: number } {
  const v = Math.max(0, egoSpeedMs);
  const v0 = Math.max(1.0, desiredCruiseMs);
  const s = Math.max(0.15, gapMeters);
  const dv = v - Math.max(0, leadSpeedMs);

  // Desired dynamic gap s* = s0 + v*T + (v*dv) / (2 * sqrt(a*b))
  const interaction = (v * dv) / (2 * Math.sqrt(Math.max(0.5, maxAccelMs2 * comfortableBrakeMs2)));
  const sStar = minGapMeters + Math.max(0, v * timeHeadwaySec + interaction);

  // IDM acceleration formula: a_idm = a * (1 - (v/v0)^4 - (s*/s)^2)
  const freeRatio = Math.min(2.0, v / v0);
  const freeTerm = freeRatio * freeRatio * freeRatio * freeRatio;
  const gapRatio = sStar / s;
  const rawAccel = maxAccelMs2 * (1 - freeTerm - gapRatio * gapRatio);

  if (s <= minGapMeters * 0.88 && leadSpeedMs < 0.6) {
    // Hold cleanly stopped right at safe bumper-to-bumper clearance
    out.targetSpeedMs = 0;
    out.commandDecelMs2 = Math.max(comfortableBrakeMs2 * 1.4, Math.min(12.0, -rawAccel));
    return out;
  }

  if (rawAccel < 0) {
    const decel = Math.min(11.5, Math.max(1.2, -rawAccel));
    // Compute kinematic safe following speed so follower integrates smoothly toward lead speed / gap
    const clearance = Math.max(0, gapMeters - minGapMeters * 0.92);
    const kinStopSpeed = Math.sqrt(2 * Math.max(1.8, comfortableBrakeMs2) * clearance);
    const followSpeed = Math.max(
      0,
      Math.min(desiredCruiseMs, leadSpeedMs + kinStopSpeed * 0.72)
    );
    out.targetSpeedMs = gapMeters < minGapMeters * 1.05 ? Math.min(leadSpeedMs * 0.85, followSpeed) : followSpeed;
    out.commandDecelMs2 = decel;
  } else {
    // Free to accelerate smoothly up to cruise / leader speed
    const headroom = Math.max(0, gapMeters - minGapMeters);
    const softCap =
      gapMeters < sStar * 1.35
        ? Math.min(desiredCruiseMs, leadSpeedMs + headroom * 0.55)
        : desiredCruiseMs;
    out.targetSpeedMs = Math.max(0, softCap);
    out.commandDecelMs2 = comfortableBrakeMs2;
  }
  return out;
}

/**
 * Per-vehicle GTA-grade Traffic Driver AI Brain (Step 22).
 *
 * Manages:
 * - 7-state FSM: CRUISING, FOLLOWING, BRAKING, STOPPED, YIELDING_JUNCTION, DETOURING, PANIC_BRAKE
 * - Individual driver personality ('calm' | 'normal' | 'assertive')
 * - Smooth IDM spacing & jam formation
 * - Instant PANIC_BRAKE for pedestrians / sudden cut-offs + high-speed skid/smoke impulse
 * - Double high-beam headlight flash + horn event bus triggers with realistic cooldowns
 * - Curb-safe lateral obstacle detouring with turn signals & smooth lane return
 * - Clean Step 23 traffic light stop-line hook (`setTrafficLightConstraint`)
 * - Anti-deadlock stuck timer (> 25s)
 * - Strictly ZERO heap allocations during updates!
 */
export class TrafficDriverAI {
  public personality: TrafficDriverPersonality = 'normal';
  public profile: DriverPersonalityProfile = PROFILES.normal;
  public state: TrafficAIState = 'CRUISING';

  public readonly lastSensor: TrafficSensorResult = createTrafficSensorResult();
  public readonly decision: TrafficAIDecision = {
    state: 'CRUISING',
    speedLimitMs: null,
    stopDistanceM: null,
    accelRateMs2: 4.2,
    brakeRateMs2: 7.5,
    brakeLightOn: false,
    targetBrakePitchRad: 0,
    targetLateralOffset: 0,
    turnSignalOverride: null,
    hazardOverride: false,
    highBeamFlash01: 0,
    emitHorn: false,
    hornUrgency: 'polite',
    hornDuration: 0.35,
    panicSkidActive: false,
  };

  // Timers & state trackers
  private patienceTimer = 0;
  private stationaryBlockTimer = 0;
  private stuckTimerSec = 0;
  private hornCooldownSec = 0;
  private hornCountInJam = 0;
  private clearMotionTimer = 0;
  private highBeamFlashTimer = 0;
  private panicHoldTimer = 0;
  private detourRetryCooldown = 0;
  private minorBumpBrakeTimer = 0;
  private playerHornNudgeTimer = 0;
  private playerHornResponseCooldown = 0;
  private pendingExternalHorn = false;
  private pendingExternalHornUrgency: TrafficHornUrgency = 'angry';
  private pendingExternalHornDuration = 0.42;

  // Detour maneuver state
  private detourPhase: 'none' | 'passing' | 'returning' = 'none';
  private detourTargetOffset = 0;
  private detourDirection: 'left' | 'right' = 'left';
  private detourObstacleId: string | null = null;
  private detourObstacleX = 0;
  private detourObstacleZ = 0;
  private detourTravelDist = 0;
  private detourElapsedSec = 0;

  // Step 23 Traffic Light state
  private trafficLightStopDist: number | null = null;
  private trafficLightMustStop = false;
  private trafficLightColor: TrafficSignalColor = 'NONE';
  private trafficLightBrokenAll = false;
  private wasStoppedForRedLight = false;
  private waitingForWorkingRedLight = false;
  private greenLaunchDelayTimer = 0;

  // Zero-GC scratch helpers
  private readonly idmScratch = { targetSpeedMs: 0, commandDecelMs2: 3.6 };
  private readonly detourScratch: DetourCorridorResult = createDetourCorridorResult();
  private rngState = 2201;

  constructor(seed = 202622) {
    let s = ((seed | 0) + 0x9e3779b9) >>> 0;
    s = Math.imul(s ^ (s >>> 16), 0x85ebca6b) >>> 0;
    this.rngState = (s ^ (s >>> 13)) >>> 0 || 1;
    this.reset(this.nextRand());
  }

  private nextRand(): number {
    let x = this.rngState;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.rngState = x >>> 0;
    return (this.rngState & 0xfffffff) / 0x10000000;
  }

  /**
   * Resets AI state & rolls a fresh driver personality on spawn/pool reuse.
   */
  public reset(personalityRand?: number): void {
    const r = personalityRand !== undefined ? personalityRand : this.nextRand();
    this.personality = pickDriverPersonality(r);
    this.profile = PROFILES[this.personality];
    this.state = 'CRUISING';

    this.patienceTimer = 0;
    this.stationaryBlockTimer = 0;
    this.stuckTimerSec = 0;
    this.hornCooldownSec = 0.8;
    this.hornCountInJam = 0;
    this.clearMotionTimer = 0;
    this.highBeamFlashTimer = 0;
    this.panicHoldTimer = 0;
    this.detourRetryCooldown = 0;
    this.minorBumpBrakeTimer = 0;
    this.playerHornNudgeTimer = 0;
    this.playerHornResponseCooldown = 0;
    this.pendingExternalHorn = false;

    this.detourPhase = 'none';
    this.detourTargetOffset = 0;
    this.detourDirection = 'left';
    this.detourObstacleId = null;
    this.detourObstacleX = 0;
    this.detourObstacleZ = 0;
    this.detourTravelDist = 0;
    this.detourElapsedSec = 0;

    this.trafficLightStopDist = null;
    this.trafficLightMustStop = false;
    this.trafficLightColor = 'NONE';
    this.trafficLightBrokenAll = false;
    this.wasStoppedForRedLight = false;
    this.waitingForWorkingRedLight = false;
    this.greenLaunchDelayTimer = 0;

    this.lastSensor.hasObstacle = false;
    this.lastSensor.gapMeters = Infinity;
    this.lastSensor.pedestrianHazard = false;
    this.lastSensor.junctionConflict = false;

    const d = this.decision;
    d.state = 'CRUISING';
    d.speedLimitMs = null;
    d.stopDistanceM = null;
    d.accelRateMs2 = this.profile.accelRateMs2;
    d.brakeRateMs2 = 7.5;
    d.brakeLightOn = false;
    d.targetBrakePitchRad = 0;
    d.targetLateralOffset = 0;
    d.turnSignalOverride = null;
    d.hazardOverride = false;
    d.highBeamFlash01 = 0;
    d.emitHorn = false;
    d.panicSkidActive = false;
  }

  /**
   * Step 25 minor fender-bender reaction (below full dynamic crash threshold):
   * 1.5s sharp stop, brake lights, angry horn burst, and double high-beam flash.
   */
  public triggerMinorBumpReaction(): void {
    if (this.minorBumpBrakeTimer > 0.75) return;
    this.minorBumpBrakeTimer = 1.5;
    this.state = 'BRAKING';
    this.decision.state = 'BRAKING';
    this.decision.speedLimitMs = 0;
    this.decision.brakeRateMs2 = 12.2;
    this.decision.brakeLightOn = true;
    this.decision.targetBrakePitchRad = 0.036;
    this.highBeamFlashTimer = 0.28;
    this.decision.highBeamFlash01 = 1.0;
    this.pendingExternalHorn = true;
    this.pendingExternalHornUrgency = 'angry';
    this.pendingExternalHornDuration = 0.45;
    this.hornCooldownSec = Math.max(this.hornCooldownSec, 2.8);
  }

  /**
   * Step 28: Calm courtesy yield brake when an active police siren passes within 20m.
   */
  public triggerPoliceSirenYield(durationSec = 0.55): void {
    if (this.minorBumpBrakeTimer >= durationSec) return;
    this.minorBumpBrakeTimer = durationSec;
    this.state = 'BRAKING';
    this.decision.state = 'BRAKING';
    this.decision.speedLimitMs = 0;
    this.decision.brakeRateMs2 = 7.5;
    this.decision.brakeLightOn = true;
    this.decision.targetBrakePitchRad = 0.022;
  }

  /**
   * Step 25 reaction when player honks right behind/near this traffic car (< 14m):
   * - Assertive drivers (or aggressive long honks) flash high-beams and honk back angrily.
   * - If clear ahead and not waiting on a working red light, driver nudges forward promptly.
   */
  public triggerPlayerHornReaction(isAggressive: boolean): boolean {
    if (this.playerHornResponseCooldown > 0) return false;
    this.playerHornResponseCooldown = 3.2;

    // If clear ahead & not waiting for a red light, prompt driver to nudge forward
    if (
      !this.waitingForWorkingRedLight &&
      (!this.lastSensor.hasObstacle || this.lastSensor.gapMeters > 8.5)
    ) {
      this.greenLaunchDelayTimer = 0;
      this.playerHornNudgeTimer = 1.35;
    }

    // Assertive drivers (or aggressive sustained horn) flash headlights & honk back!
    if (this.personality === 'assertive' || (isAggressive && this.personality === 'normal')) {
      this.highBeamFlashTimer = 0.28;
      this.decision.highBeamFlash01 = 1.0;
      this.pendingExternalHorn = true;
      this.pendingExternalHornUrgency = isAggressive ? 'angry' : 'polite';
      this.pendingExternalHornDuration = isAggressive ? 0.42 : 0.28;
      this.hornCooldownSec = Math.max(this.hornCooldownSec, 3.6);
      return true;
    }
    return false;
  }

  /**
   * Consumes any one-shot horn triggered externally (minor bump or player-horn honk-back).
   */
  public consumePendingExternalHorn(): { urgency: TrafficHornUrgency; duration: number } | null {
    if (!this.pendingExternalHorn) return null;
    this.pendingExternalHorn = false;
    return {
      urgency: this.pendingExternalHornUrgency,
      duration: this.pendingExternalHornDuration,
    };
  }

  public isMinorBumpBraking(): boolean {
    return this.minorBumpBrakeTimer > 0;
  }

  /**
   * Step 23 live traffic light constraint:
   * Receives exact front-bumper distance to the intersection stop line, signal color
   * ('GREEN' | 'YELLOW' | 'RED' | 'NONE'), and whether all poles for this direction were knocked down.
   * Backwards compatible with 2-argument callers (`stopDistance, mustStop`).
   */
  public setTrafficLightConstraint(
    stopDistance: number | null,
    mustStop: boolean,
    signalColor?: TrafficSignalColor,
    isBrokenAllPoles = false
  ): void {
    const prevColor = this.trafficLightColor;
    const resolvedColor: TrafficSignalColor =
      signalColor !== undefined ? signalColor : mustStop ? 'RED' : 'NONE';

    this.trafficLightColor = resolvedColor;
    this.trafficLightBrokenAll = isBrokenAllPoles;
    this.trafficLightStopDist = stopDistance !== null ? Math.max(0, stopDistance) : null;
    this.trafficLightMustStop = !isBrokenAllPoles && mustStop && stopDistance !== null;

    // Trigger natural human reaction delay (0.22–0.50s) on RED -> GREEN wave launch!
    if (
      !isBrokenAllPoles &&
      resolvedColor === 'GREEN' &&
      (prevColor === 'RED' || this.wasStoppedForRedLight)
    ) {
      if (this.wasStoppedForRedLight && this.greenLaunchDelayTimer <= 0) {
        const baseDelay =
          this.personality === 'assertive'
            ? 0.22
            : this.personality === 'normal'
              ? 0.34
              : 0.44;
        this.greenLaunchDelayTimer = baseDelay + this.nextRand() * 0.06;
      }
      this.wasStoppedForRedLight = false;
    } else if (resolvedColor === 'NONE') {
      this.wasStoppedForRedLight = false;
      this.greenLaunchDelayTimer = 0;
    }
  }

  public isWaitingForRedLight(): boolean {
    return this.waitingForWorkingRedLight;
  }

  public getGreenLaunchDelayRemaining(): number {
    return this.greenLaunchDelayTimer;
  }

  public getStuckTimerSec(): number {
    return this.stuckTimerSec;
  }

  public isStuckDeadlocked(thresholdSec = 25.0): boolean {
    return this.stuckTimerSec >= thresholdSec;
  }

  /**
   * Lightweight per-frame timer & visual flash progression (runs every frame at 60 FPS even
   * on staggered frames when full sensor evaluation is skipped). Zero allocations.
   */
  public tickContinuous(
    dt: number,
    egoSpeedMs: number,
    currentLateralOffset: number,
    egoX: number,
    egoZ: number,
    egoYaw: number
  ): void {
    const safeDt = Math.min(Math.max(dt, 0), 0.05);
    this.decision.emitHorn = false;

    if (this.hornCooldownSec > 0) {
      this.hornCooldownSec = Math.max(0, this.hornCooldownSec - safeDt);
    }
    if (this.detourRetryCooldown > 0) {
      this.detourRetryCooldown = Math.max(0, this.detourRetryCooldown - safeDt);
    }
    if (this.panicHoldTimer > 0) {
      this.panicHoldTimer = Math.max(0, this.panicHoldTimer - safeDt);
    }
    if (this.greenLaunchDelayTimer > 0) {
      this.greenLaunchDelayTimer = Math.max(0, this.greenLaunchDelayTimer - safeDt);
    }
    if (this.minorBumpBrakeTimer > 0) {
      this.minorBumpBrakeTimer = Math.max(0, this.minorBumpBrakeTimer - safeDt);
    }
    if (this.playerHornNudgeTimer > 0) {
      this.playerHornNudgeTimer = Math.max(0, this.playerHornNudgeTimer - safeDt);
    }
    if (this.playerHornResponseCooldown > 0) {
      this.playerHornResponseCooldown = Math.max(0, this.playerHornResponseCooldown - safeDt);
    }

    // Update double high-beam headlight flash pulse (~0.28s total: 2 crisp blinks!)
    if (this.highBeamFlashTimer > 0) {
      this.highBeamFlashTimer = Math.max(0, this.highBeamFlashTimer - safeDt);
      const elapsed = 0.28 - this.highBeamFlashTimer;
      const inPulse =
        (elapsed >= 0.0 && elapsed <= 0.11) || (elapsed >= 0.16 && elapsed <= 0.28);
      this.decision.highBeamFlash01 = inPulse ? 1.0 : 0.0;
    } else {
      this.decision.highBeamFlash01 = 0.0;
    }

    // Track continuous motion vs stuck deadlock (pause stuck timer while legitimately waiting on red light!)
    if (egoSpeedMs < 0.45) {
      if (!this.waitingForWorkingRedLight) {
        this.stuckTimerSec += safeDt;
      }
      this.clearMotionTimer = 0;
    } else {
      if (egoSpeedMs >= 1.2) {
        this.stuckTimerSec = 0;
      }
      if (egoSpeedMs >= 3.2) {
        this.clearMotionTimer += safeDt;
        if (this.clearMotionTimer >= 1.2) {
          this.hornCountInJam = 0;
          this.patienceTimer = 0;
        }
      }
    }

    // Advance active detour distance & smooth lane-center return
    if (this.detourPhase !== 'none') {
      this.detourElapsedSec += safeDt;
      this.detourTravelDist += egoSpeedMs * safeDt;

      if (this.detourPhase === 'passing') {
        const fwdX = Math.sin(egoYaw);
        const fwdZ = Math.cos(egoYaw);
        const relFwd =
          (egoX - this.detourObstacleX) * fwdX + (egoZ - this.detourObstacleZ) * fwdZ;
        if (relFwd >= 8.0 || this.detourTravelDist >= 18.0 || this.detourElapsedSec > 8.5) {
          this.detourPhase = 'returning';
          this.detourTargetOffset = 0;
          this.decision.targetLateralOffset = 0;
          this.decision.turnSignalOverride = this.detourDirection === 'left' ? 'right' : 'left';
        }
      } else if (this.detourPhase === 'returning') {
        if (Math.abs(currentLateralOffset) < 0.18 || this.detourElapsedSec > 13.0) {
          this.detourPhase = 'none';
          this.detourTargetOffset = 0;
          this.decision.targetLateralOffset = 0;
          this.decision.turnSignalOverride = null;
          if (this.state === 'DETOURING') {
            this.state = 'CRUISING';
            this.decision.state = 'CRUISING';
          }
        }
      }
    }

    // Keep panic skid active ONLY while emergency braking above 35 km/h (~9.72 m/s)
    this.decision.panicSkidActive =
      this.state === 'PANIC_BRAKE' && egoSpeedMs > 35 / 3.6;
  }

  /**
   * Full AI decision tick driven by TrafficSensorSystem results (called at 15–20 Hz staggered,
   * or 30–60 Hz when within 28m of the player). Strictly 0 heap allocations.
   */
  public evaluate(
    aiDt: number,
    desiredCruiseMs: number,
    query: TrafficSensorQuery,
    sensor: TrafficSensorSystem,
    collisionWorld: CollisionWorld | null,
    currentLateralOffset: number
  ): TrafficAIDecision {
    const scan = sensor.scanForward(query, this.lastSensor);
    const p = this.profile;
    const d = this.decision;
    const egoSpeed = query.speedMs;

    d.accelRateMs2 =
      this.playerHornNudgeTimer > 0 ? p.accelRateMs2 * 1.22 : p.accelRateMs2;
    d.brakeRateMs2 = 7.8;
    d.speedLimitMs = null;
    d.stopDistanceM = null;
    d.brakeLightOn = false;
    d.targetBrakePitchRad = 0;
    d.panicSkidActive = false;
    d.hazardOverride = false;

    // 0. Minor fender-bender brake hold (1.5s sharp stop + brake lights after light bump)
    if (this.minorBumpBrakeTimer > 0) {
      this.waitingForWorkingRedLight = false;
      this.state = 'BRAKING';
      d.state = 'BRAKING';
      d.speedLimitMs = 0;
      d.brakeRateMs2 = 12.2;
      d.brakeLightOn = true;
      d.targetBrakePitchRad = egoSpeed > 1.2 ? 0.036 : 0;
      d.hazardOverride = false;
      return d;
    }

    // 1. Check for emergency PANIC_BRAKE (player on foot in path, OR sudden cut-in / imminent collision)
    const closingSpeed = egoSpeed - scan.obstacleSpeedMs;
    const brakingDistNeeded = (egoSpeed * egoSpeed) / (2 * 11.5);
    const bypassingStationaryPedestrian =
      this.detourPhase === 'passing' &&
      this.detourObstacleId !== null &&
      scan.obstacleId === this.detourObstacleId &&
      scan.obstacleIsStationary &&
      Math.abs(currentLateralOffset) > 1.0 &&
      scan.gapMeters > 1.3;
    const imminentPedestrian =
      scan.pedestrianHazard &&
      !bypassingStationaryPedestrian &&
      (scan.gapMeters < Math.max(9.0, brakingDistNeeded + 4.5) || scan.gapMeters < 14.0);
    const imminentVehicleCutIn =
      scan.hasObstacle &&
      ((scan.gapMeters < p.minGapMeters * 0.72 && egoSpeed > 3.2) ||
        (closingSpeed > 4.5 && scan.gapMeters < Math.max(7.5, brakingDistNeeded + 2.2) && scan.gapMeters / Math.max(0.5, closingSpeed) < 1.15));

    if (imminentPedestrian || imminentVehicleCutIn) {
      this.waitingForWorkingRedLight = false;
      this.state = 'PANIC_BRAKE';
      this.panicHoldTimer = 0.35;
      d.state = 'PANIC_BRAKE';
      d.speedLimitMs = 0;
      d.stopDistanceM = Math.max(0, scan.gapMeters - 1.2);
      d.brakeRateMs2 = 15.2; // 14–16 m/s^2 maximum panic deceleration!
      d.brakeLightOn = true;
      d.targetBrakePitchRad = Math.min(0.058, 0.024 + (egoSpeed / 22) * 0.034);
      d.panicSkidActive = egoSpeed > 35 / 3.6;
      d.targetLateralOffset = this.detourPhase === 'none' ? 0 : this.detourTargetOffset;
      d.turnSignalOverride =
        this.detourPhase === 'none' ? null : d.turnSignalOverride;
      d.hazardOverride =
        scan.obstacleKind === 'pedestrian' && scan.obstacleIsStationary && scan.gapMeters < 8.5;

      // Instant angry horn + high-beam flash on sudden cut-in or player jump-out
      // (yield calmly to normal crosswalk pedestrians unless emergency close < 5.5m)
      const shouldHonkForPed =
        scan.obstacleKind !== 'pedestrian' || scan.gapMeters < 5.5;
      if (shouldHonkForPed && this.hornCooldownSec <= 0 && egoSpeed > 3.0) {
        this.triggerHornAndFlash('angry', 0.42);
      }
      return d;
    }

    // 2. If currently executing a lateral DETOUR maneuver around an obstacle
    if (this.detourPhase !== 'none') {
      this.waitingForWorkingRedLight = false;
      // Allow pulling out past the specific stationary obstacle we are detouring around,
      // while still braking immediately for moving pedestrians or any OTHER obstacle in the shifted corridor!
      const isSameDetourObstacle =
        this.detourPhase === 'passing' &&
        this.detourObstacleId !== null &&
        scan.obstacleId === this.detourObstacleId &&
        (!scan.pedestrianHazard || scan.obstacleIsStationary);
      const unexpectedBlockingObstacle =
        scan.hasObstacle &&
        (!isSameDetourObstacle || scan.gapMeters < 1.15) &&
        scan.gapMeters < 5.5;

      if (unexpectedBlockingObstacle) {
        this.state = 'STOPPED';
        d.state = 'STOPPED';
        d.speedLimitMs = 0;
        d.brakeRateMs2 = 10.5;
        d.brakeLightOn = true;
        d.targetBrakePitchRad = egoSpeed > 1.5 ? 0.024 : 0;
        d.targetLateralOffset = this.detourTargetOffset;
        return d;
      }

      this.state = 'DETOURING';
      d.state = 'DETOURING';
      // Pull out cautiously while shifting laterally, then pass at ~18-21 km/h
      const stillPullingOut =
        this.detourPhase === 'passing' &&
        Math.abs(this.detourTargetOffset - currentLateralOffset) > 0.75;
      d.speedLimitMs = Math.min(desiredCruiseMs, stillPullingOut ? 4.4 : 5.6);
      d.targetLateralOffset = this.detourTargetOffset;
      d.turnSignalOverride =
        this.detourPhase === 'passing'
          ? this.detourDirection
          : this.detourDirection === 'left'
            ? 'right'
            : 'left';
      d.brakeLightOn = egoSpeed > 6.5;
      d.targetBrakePitchRad = d.brakeLightOn ? 0.015 : 0;
      return d;
    }

    // 3. Evaluate Step 23 Traffic Light Rules (RED stop-line, YELLOW dilemma zone, point of no return,
    //    RED->GREEN staggered wave launch, broken-pole cautious crossing) & YIELDING_JUNCTION
    let activeStopLineDist: number | null = null;
    let isYieldingJunction = false;
    let isStoppingForRedSignal = false;
    let brokenSignalSpeedCapMs: number | null = null;

    const stopDist = this.trafficLightStopDist;
    const pastPointOfNoReturn = query.isInIntersection || (stopDist !== null && stopDist <= 0.2);

    if (this.trafficLightBrokenAll && !query.isInIntersection && stopDist !== null && stopDist < 28.0) {
      // All poles for this direction knocked down -> cautious ~22 km/h unregulated approach + YIELDING_JUNCTION!
      brokenSignalSpeedCapMs = 22.0 / 3.6;
    } else if (!this.trafficLightBrokenAll && !pastPointOfNoReturn && stopDist !== null && stopDist < 45.0) {
      if (this.trafficLightColor === 'RED' || this.trafficLightMustStop) {
        // Halt cleanly 1.0-1.5m BEFORE crosswalk stop line!
        activeStopLineDist = Math.max(0, stopDist - 1.25);
        isStoppingForRedSignal = true;
      } else if (this.trafficLightColor === 'YELLOW') {
        // Dilemma zone: safeStopDist = v^2 / (2 * 5.5) + 2.5m
        const safeStopDist = (egoSpeed * egoSpeed) / (2 * 5.5) + 2.5;
        if (stopDist >= safeStopDist) {
          activeStopLineDist = Math.max(0, stopDist - 1.25);
          isStoppingForRedSignal = true;
        }
      }
    }

    // Track whether this vehicle is legitimately stopped/queued for a working red light
    const signalAheadIsRedOrYellow =
      !this.trafficLightBrokenAll &&
      !pastPointOfNoReturn &&
      stopDist !== null &&
      stopDist < 38.0 &&
      (this.trafficLightColor === 'RED' || this.trafficLightColor === 'YELLOW');

    if (isStoppingForRedSignal && egoSpeed < 0.8 && activeStopLineDist !== null && activeStopLineDist < 3.5) {
      this.wasStoppedForRedLight = true;
    }

    // Staggered Wave Launch hold: brief natural reaction delay (0.22-0.50s) when signal turns GREEN!
    const inGreenWaveDelay =
      !this.trafficLightBrokenAll &&
      this.trafficLightColor === 'GREEN' &&
      this.greenLaunchDelayTimer > 0 &&
      egoSpeed < 0.85;

    if (scan.junctionConflict && scan.junctionStopDistance < 16.5) {
      if (activeStopLineDist === null || scan.junctionStopDistance < activeStopLineDist) {
        activeStopLineDist = scan.junctionStopDistance;
        isYieldingJunction = true;
      }
    }

    // 4. Evaluate primary forward obstacle using simplified IDM
    let constrainedSpeed: number | null = brokenSignalSpeedCapMs;
    let commandedDecel = p.comfortableBrakeMs2;
    let nextState: TrafficAIState = 'CRUISING';

    if (inGreenWaveDelay) {
      constrainedSpeed = 0;
      nextState = 'STOPPED';
    }

    if (scan.hasObstacle) {
      const idm = computeIdmTargetSpeedAndDecel(
        egoSpeed,
        desiredCruiseMs,
        scan.gapMeters,
        scan.obstacleSpeedMs,
        p.minGapMeters,
        p.timeHeadwaySec,
        p.accelRateMs2,
        p.comfortableBrakeMs2,
        this.idmScratch
      );
      if (constrainedSpeed === null || idm.targetSpeedMs < constrainedSpeed) {
        constrainedSpeed = idm.targetSpeedMs;
      }
      commandedDecel = Math.max(commandedDecel, idm.commandDecelMs2);

      if (scan.gapMeters <= p.minGapMeters * 1.15 && idm.targetSpeedMs < 0.65 && egoSpeed < 1.2) {
        nextState = 'STOPPED';
      } else if (idm.targetSpeedMs < egoSpeed - 1.4 || scan.gapMeters < p.minGapMeters * 1.65) {
        nextState = 'BRAKING';
      } else if (idm.targetSpeedMs < desiredCruiseMs - 0.8) {
        nextState = 'FOLLOWING';
      }
    }

    // Combine with junction yield / traffic light stop line using smooth IDM stop curve
    if (activeStopLineDist !== null) {
      const targetLineGap = Math.max(0.05, activeStopLineDist);
      if (targetLineGap <= 0.35 && egoSpeed < 1.4) {
        constrainedSpeed = 0;
        commandedDecel = Math.max(commandedDecel, 6.2);
        nextState = isYieldingJunction ? 'YIELDING_JUNCTION' : 'STOPPED';
      } else {
        const lineIdm = computeIdmTargetSpeedAndDecel(
          egoSpeed,
          desiredCruiseMs,
          targetLineGap,
          0,
          0.35,
          0.9,
          p.accelRateMs2,
          Math.max(p.comfortableBrakeMs2 * 1.25, 4.4),
          this.idmScratch
        );
        if (constrainedSpeed === null || lineIdm.targetSpeedMs < constrainedSpeed) {
          constrainedSpeed = lineIdm.targetSpeedMs;
          commandedDecel = Math.max(commandedDecel, lineIdm.commandDecelMs2);
          nextState = isYieldingJunction
            ? 'YIELDING_JUNCTION'
            : lineIdm.targetSpeedMs < 0.5 && egoSpeed < 1.0
              ? 'STOPPED'
              : 'BRAKING';
        }
      }
    }

    // Smooth release out of panic hold
    if (this.panicHoldTimer > 0 && nextState !== 'CRUISING') {
      commandedDecel = Math.max(commandedDecel, 10.5);
    }

    // Determine whether vehicle is legitimately waiting in a red-light queue (NEVER honk or lose patience!)
    const blockedByRedQueue =
      signalAheadIsRedOrYellow &&
      (isStoppingForRedSignal || (scan.hasObstacle && scan.obstacleKind === 'traffic'));
    this.waitingForWorkingRedLight =
      blockedByRedQueue && (nextState === 'STOPPED' || (nextState === 'BRAKING' && egoSpeed < 1.2));

    // 5. Update patience timer (honking + high-beam flash) and stationary obstacle detour trigger
    const isBlockedSlow =
      !this.waitingForWorkingRedLight &&
      (nextState === 'STOPPED' || (nextState === 'BRAKING' && egoSpeed < 1.2)) &&
      scan.hasObstacle &&
      scan.gapMeters < p.minGapMeters * 1.9;

    const isStationaryDetourCandidate =
      isBlockedSlow &&
      scan.obstacleIsStationary &&
      (scan.obstacleKind === 'player_car' ||
        scan.obstacleKind === 'player_foot' ||
        scan.obstacleKind === 'parked_car' ||
        scan.obstacleKind === 'traffic_crashed' ||
        scan.obstacleKind === 'fallen_prop');

    if (isBlockedSlow) {
      this.patienceTimer += aiDt;
      if (
        this.patienceTimer >= p.patienceSec &&
        this.hornCooldownSec <= 0 &&
        this.hornCountInJam < 3
      ) {
        const urgency: TrafficHornUrgency =
          this.hornCountInJam >= 1 || scan.obstacleKind === 'player_car' || scan.obstacleKind === 'player_foot'
            ? 'angry'
            : 'polite';
        this.triggerHornAndFlash(urgency, urgency === 'angry' ? 0.48 : 0.3);
      }
    } else if (this.waitingForWorkingRedLight) {
      this.patienceTimer = 0;
    } else {
      this.patienceTimer = Math.max(0, this.patienceTimer - aiDt * 0.7);
    }

    if (isStationaryDetourCandidate) {
      this.stationaryBlockTimer += aiDt;
      if (
        this.stationaryBlockTimer >= p.detourWaitSec &&
        this.detourRetryCooldown <= 0
      ) {
        const corridor = sensor.evaluateDetourCorridor(
          query,
          collisionWorld,
          this.detourScratch,
          scan.obstacleId
        );
        if (corridor.safe && corridor.direction !== 'none') {
          this.detourPhase = 'passing';
          this.detourTargetOffset = corridor.targetLateralOffset;
          this.detourDirection = corridor.direction;
          this.detourObstacleId = scan.obstacleId;
          this.detourObstacleX = scan.hitX;
          this.detourObstacleZ = scan.hitZ;
          this.detourTravelDist = 0;
          this.detourElapsedSec = 0;
          this.stationaryBlockTimer = 0;
          this.state = 'DETOURING';

          d.state = 'DETOURING';
          d.speedLimitMs = Math.min(desiredCruiseMs, 4.4);
          d.targetLateralOffset = this.detourTargetOffset;
          d.turnSignalOverride = this.detourDirection;
          d.brakeLightOn = false;
          d.targetBrakePitchRad = 0;
          return d;
        } else {
          // Corridor blocked (narrow street / oncoming traffic) -> wait politely and retry in 1.2s
          this.detourRetryCooldown = 1.2;
        }
      }
    } else {
      this.stationaryBlockTimer = Math.max(0, this.stationaryBlockTimer - aiDt * 1.2);
    }

    // 6. Write final smooth longitudinal & visual optics command
    this.state = nextState;
    d.state = nextState;
    d.speedLimitMs = constrainedSpeed;
    d.stopDistanceM = activeStopLineDist;
    d.brakeRateMs2 = Math.max(3.0, Math.min(13.5, commandedDecel));
    d.targetLateralOffset = Math.abs(currentLateralOffset) > 0.01 ? 0 : 0;
    d.turnSignalOverride = null;

    // Brake lights illuminate on active deceleration (> 1.5 m/s^2) OR whenever stopped in queue/yield
    const isActivelyDecelerating =
      constrainedSpeed !== null &&
      egoSpeed - constrainedSpeed > 0.55 &&
      d.brakeRateMs2 > 1.5;
    d.brakeLightOn =
      isActivelyDecelerating ||
      nextState === 'STOPPED' ||
      (nextState === 'YIELDING_JUNCTION' && egoSpeed < 1.2);

    // Subtle nose-dive pitch proportional to braking deceleration while moving
    if (isActivelyDecelerating && egoSpeed > 1.2) {
      const decelNorm = Math.max(0, Math.min(1, (d.brakeRateMs2 - 1.5) / 11.0));
      d.targetBrakePitchRad = 0.012 + decelNorm * 0.032;
    } else {
      d.targetBrakePitchRad = 0;
    }

    // Activate hazard blinkers when stopped directly behind a downed pedestrian or severe crash
    d.hazardOverride =
      nextState === 'STOPPED' &&
      scan.hasObstacle &&
      scan.gapMeters < 8.5 &&
      (scan.obstacleKind === 'traffic_crashed' ||
        (scan.obstacleKind === 'pedestrian' && scan.obstacleIsStationary));

    return d;
  }

  private triggerHornAndFlash(urgency: TrafficHornUrgency, duration: number): void {
    this.decision.emitHorn = true;
    this.decision.hornUrgency = urgency;
    this.decision.hornDuration = duration;
    this.highBeamFlashTimer = 0.28;
    this.decision.highBeamFlash01 = 1.0;
    this.hornCountInJam++;
    // Realistic 4.2..7.0s cooldown so traffic jams never spam horns endlessly
    this.hornCooldownSec = 4.2 + this.nextRand() * 2.8;
  }
}
