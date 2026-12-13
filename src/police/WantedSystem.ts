import type { CityIncidentBus, CityIncidentEnvelope } from '../gameplay/CityIncidentBus';

export type WantedLevel = 0 | 1 | 2 | 3;
export type WantedPhase = 'NONE' | 'ACTIVE_CHASE' | 'EVADING' | 'BUSTED';

export interface PoliceObserverUnit {
  readonly id: string;
  readonly x: number;
  readonly z: number;
  readonly yaw: number;
  readonly active: boolean;
  readonly functional: boolean;
}

/**
 * Returns true if there is an UNOBSTRUCTED line of sight (no buildings blocking)
 * between (fromX, fromZ) and (toX, toZ) up to maxDist meters.
 */
export type WantedLineOfSightFn = (
  fromX: number,
  fromZ: number,
  toX: number,
  toZ: number,
  maxDist: number
) => boolean;

export interface WantedSnapshot {
  wantedLevel: WantedLevel;
  phase: WantedPhase;
  heat: number;
  evasionRemainingSec: number;
  evasionDurationSec: number;
  evasionProgress01: number;
  arrestProgress01: number;
  bustedRemainingSec: number;
  lastKnownX: number;
  lastKnownZ: number;
  anyPoliceHasLos: boolean;
  losRangeM: number;
  losHalfAngleRad: number;
}

export interface WantedSystemCallbacks {
  onWantedLevelChanged?: (
    newLevel: WantedLevel,
    prevLevel: WantedLevel,
    reason: string
  ) => void;
  onPhaseChanged?: (newPhase: WantedPhase, prevPhase: WantedPhase) => void;
  onEvaded?: (clearedFromLevel: WantedLevel) => void;
  onBustedStart?: () => void;
  onBustedComplete?: () => void;
}

// Tuned constants (exported for deterministic unit tests)
export const WANTED_STAR_HEAT_THRESHOLDS: readonly [number, number, number] = [30, 85, 160];
export const WANTED_EVASION_DURATION_SEC: readonly [number, number, number, number] = [0, 15, 22, 30];
export const WANTED_STAR_UPGRADE_COOLDOWN_SEC = 2.5;
export const WANTED_PASSIVE_DECAY_DELAY_SEC = 10.0;
export const WANTED_PASSIVE_DECAY_PER_SEC = 5.0;
export const WANTED_NO_LOS_TO_EVADING_SEC = 1.6;
export const WANTED_LOS_RANGE_DAY_M = 72.0;
export const WANTED_LOS_RANGE_NIGHT_M = 56.0;
export const WANTED_LOS_PROXIMITY_M = 22.0;
export const WANTED_LOS_HALF_ANGLE_RAD = (65 * Math.PI) / 180; // ±65°
export const WANTED_ARREST_RANGE_M = 7.5;
export const WANTED_ARREST_BREAK_RANGE_M = 8.5;
export const WANTED_ARREST_MAX_SPEED_KMH = 6.0;
export const WANTED_ARREST_ESCAPE_SPEED_KMH = 10.0;
export const WANTED_ARREST_DURATION_SEC = 3.8;
export const WANTED_BUSTED_SCREEN_SEC = 2.2;
const WANTED_INITIAL_DISPATCH_GRACE_SEC = 6.5;

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function wrapAngleRad(a: number): number {
  let r = a;
  while (r > Math.PI) r -= Math.PI * 2;
  while (r < -Math.PI) r += Math.PI * 2;
  return r;
}

/**
 * Pure-logic GTA Wanted Level & Pursuit State Machine (0★ – 3★).
 * Subscribes to CityIncidentBus for crimes, runs throttled 10 Hz zero-GC LOS checks,
 * manages ACTIVE_CHASE -> EVADING -> CLEARED timers, and handles fair BUSTED arrest flow.
 */
export class WantedSystem {
  private wantedLevel: WantedLevel = 0;
  private phase: WantedPhase = 'NONE';
  private heat = 0;

  private timeSinceLastCrimeSec = 99;
  private starUpgradeCooldownSec = 0;
  private sidewalkCrimeCooldownSec = 0;
  private dispatchGraceSec = 0;

  private losCheckAccumSec = 0;
  private anyPoliceHasLos = false;
  private noLosTimerSec = 0;
  private evasionDurationSec = 0;
  private evasionRemainingSec = 0;

  private arrestProgress01 = 0;
  private bustedRemainingSec = 0;

  private lastKnownX = 0;
  private lastKnownZ = 0;
  private lastPlayerX = 0;
  private lastPlayerZ = 0;
  private currentLosRangeM = WANTED_LOS_RANGE_DAY_M;

  private readonly callbacks: WantedSystemCallbacks;
  private unsubscribeBus: (() => void) | null = null;
  private disposed = false;

  private readonly snapshotScratch: WantedSnapshot = {
    wantedLevel: 0,
    phase: 'NONE',
    heat: 0,
    evasionRemainingSec: 0,
    evasionDurationSec: 0,
    evasionProgress01: 0,
    arrestProgress01: 0,
    bustedRemainingSec: 0,
    lastKnownX: 0,
    lastKnownZ: 0,
    anyPoliceHasLos: false,
    losRangeM: WANTED_LOS_RANGE_DAY_M,
    losHalfAngleRad: WANTED_LOS_HALF_ANGLE_RAD,
  };

  constructor(bus?: CityIncidentBus | null, callbacks: WantedSystemCallbacks = {}) {
    this.callbacks = callbacks;
    if (bus) {
      this.unsubscribeBus = bus.subscribe((event) => {
        this.handleIncident(event);
      });
    }
  }

  public getWantedLevel(): WantedLevel {
    return this.wantedLevel;
  }

  public getPhase(): WantedPhase {
    return this.phase;
  }

  public getHeat(): number {
    return this.heat;
  }

  public getArrestProgress01(): number {
    return this.arrestProgress01;
  }

  public getLastKnownPosition(): { x: number; z: number } {
    return { x: this.lastKnownX, z: this.lastKnownZ };
  }

  public getSnapshot(): Readonly<WantedSnapshot> {
    const s = this.snapshotScratch;
    s.wantedLevel = this.wantedLevel;
    s.phase = this.phase;
    s.heat = this.heat;
    s.evasionRemainingSec = this.evasionRemainingSec;
    s.evasionDurationSec = this.evasionDurationSec;
    s.evasionProgress01 =
      this.phase === 'EVADING' && this.evasionDurationSec > 0
        ? clamp(1 - this.evasionRemainingSec / this.evasionDurationSec, 0, 1)
        : 0;
    s.arrestProgress01 = this.arrestProgress01;
    s.bustedRemainingSec = this.bustedRemainingSec;
    s.lastKnownX = this.lastKnownX;
    s.lastKnownZ = this.lastKnownZ;
    s.anyPoliceHasLos = this.anyPoliceHasLos;
    s.losRangeM = this.currentLosRangeM;
    s.losHalfAngleRad = WANTED_LOS_HALF_ANGLE_RAD;
    return s;
  }

  /**
   * Handles real-time CityIncidentBus events from pedestrians, traffic, and destructibles.
   */
  public handleIncident(event: Readonly<CityIncidentEnvelope>): void {
    if (this.disposed || this.phase === 'BUSTED') return;
    if (!event.involvesPlayer) return;

    switch (event.type) {
      case 'pedestrian_hit': {
        this.addCrimeHeat(45, 1, 'pedestrian_hit', event.x, event.z);
        break;
      }
      case 'vehicle_crash': {
        if (event.severity01 >= 0.42) {
          const heatAdd = 22 + event.severity01 * 24;
          this.addCrimeHeat(heatAdd, 0, 'severe_crash', event.x, event.z);
        }
        break;
      }
      case 'prop_destroyed': {
        // Heavier public infrastructure (lampposts, traffic lights, hydrants) draws faster attention
        const isHeavyProp =
          event.propType === 'streetlight' ||
          event.propType === 'traffic_light' ||
          event.propType === 'fire_hydrant' ||
          event.mass >= 80;
        const heatAdd = isHeavyProp ? 16 : 8;
        this.addCrimeHeat(heatAdd, 0, 'prop_destroyed', event.x, event.z);
        break;
      }
      case 'hydrant_burst': {
        this.addCrimeHeat(14, 0, 'hydrant_burst', event.x, event.z);
        break;
      }
      case 'sidewalk_intrusion': {
        if (this.wantedLevel > 0 && this.sidewalkCrimeCooldownSec <= 0) {
          this.sidewalkCrimeCooldownSec = 2.2;
          this.addCrimeHeat(8, 0, 'reckless_driving', event.x, event.z);
        }
        break;
      }
      default:
        break;
    }
  }

  /**
   * Called when the player hijacks a traffic vehicle or steals a police cruiser.
   */
  public reportVehicleTheft(isPoliceCar: boolean, x?: number, z?: number): void {
    if (this.disposed || this.phase === 'BUSTED') return;
    const rx = x ?? this.lastPlayerX;
    const rz = z ?? this.lastPlayerZ;
    if (isPoliceCar) {
      // Stealing a police interceptor is an instant 2★ federal alert (bypasses normal 1-star step)
      this.addCrimeHeat(92, 2, 'police_vehicle_theft', rx, rz, true);
    } else {
      this.addCrimeHeat(36, 1, 'vehicle_theft', rx, rz);
    }
  }

  /**
   * Called when the player rams an active police cruiser at speed (> 18 km/h).
   */
  public reportPoliceRam(impactSpeedKmh: number, x?: number, z?: number): void {
    if (this.disposed || this.phase === 'BUSTED') return;
    if (impactSpeedKmh < 18) return;
    const rx = x ?? this.lastPlayerX;
    const rz = z ?? this.lastPlayerZ;
    const heatAdd = impactSpeedKmh >= 45 ? 55 : 42;
    this.addCrimeHeat(heatAdd, 1, 'police_ram', rx, rz);
  }

  /**
   * Debug / Test trigger: increases wanted level by +1★ (up to 3★) immediately.
   */
  public addDebugStar(x?: number, z?: number): WantedLevel {
    if (this.disposed) return this.wantedLevel;
    if (this.phase === 'BUSTED') {
      this.clearWanted();
    }
    const next = Math.min(3, this.wantedLevel + 1) as WantedLevel;
    if (next === this.wantedLevel && next === 3) {
      // Refresh active chase if already 3★
      this.lastKnownX = x ?? this.lastPlayerX;
      this.lastKnownZ = z ?? this.lastPlayerZ;
      this.dispatchGraceSec = WANTED_INITIAL_DISPATCH_GRACE_SEC;
      this.noLosTimerSec = 0;
      this.evasionRemainingSec = WANTED_EVASION_DURATION_SEC[3];
      this.setPhase('ACTIVE_CHASE');
      return 3;
    }
    const prev = this.wantedLevel;
    this.wantedLevel = next;
    this.heat = Math.max(this.heat, WANTED_STAR_HEAT_THRESHOLDS[next - 1] + 5);
    this.timeSinceLastCrimeSec = 0;
    this.starUpgradeCooldownSec = 0.5;
    this.dispatchGraceSec = WANTED_INITIAL_DISPATCH_GRACE_SEC;
    this.noLosTimerSec = 0;
    this.evasionDurationSec = WANTED_EVASION_DURATION_SEC[next];
    this.evasionRemainingSec = this.evasionDurationSec;
    this.arrestProgress01 = 0;
    this.lastKnownX = x ?? this.lastPlayerX;
    this.lastKnownZ = z ?? this.lastPlayerZ;
    this.setPhase('ACTIVE_CHASE');
    this.callbacks.onWantedLevelChanged?.(next, prev, 'debug_test');
    return next;
  }

  /**
   * Immediately clears all wanted stars, heat, and arrest state (Debug reset / Busted cleanup).
   */
  public clearWanted(): void {
    const prevLevel = this.wantedLevel;
    this.wantedLevel = 0;
    this.heat = 0;
    this.timeSinceLastCrimeSec = 99;
    this.starUpgradeCooldownSec = 0;
    this.dispatchGraceSec = 0;
    this.noLosTimerSec = 0;
    this.anyPoliceHasLos = false;
    this.evasionDurationSec = 0;
    this.evasionRemainingSec = 0;
    this.arrestProgress01 = 0;
    this.bustedRemainingSec = 0;
    this.setPhase('NONE');
    if (prevLevel !== 0) {
      this.callbacks.onWantedLevelChanged?.(0, prevLevel, 'cleared');
    }
  }

  /**
   * Core crime heat & star escalation helper with anti-burst cooldown.
   */
  public addCrimeHeat(
    heatDelta: number,
    minStars: WantedLevel,
    reason: string,
    crimeX: number,
    crimeZ: number,
    bypassCooldown = false
  ): void {
    if (this.phase === 'BUSTED') return;

    this.timeSinceLastCrimeSec = 0;
    this.heat = clamp(this.heat + heatDelta, 0, 220);
    this.lastKnownX = crimeX;
    this.lastKnownZ = crimeZ;

    // Determine target star level from heat & minimum guaranteed stars
    let heatStars: WantedLevel = 0;
    if (this.heat >= WANTED_STAR_HEAT_THRESHOLDS[2]) heatStars = 3;
    else if (this.heat >= WANTED_STAR_HEAT_THRESHOLDS[1]) heatStars = 2;
    else if (this.heat >= WANTED_STAR_HEAT_THRESHOLDS[0]) heatStars = 1;

    const desiredStars = (heatStars > minStars ? heatStars : minStars) as WantedLevel;

    if (desiredStars > this.wantedLevel) {
      if (bypassCooldown || this.wantedLevel === 0 || this.starUpgradeCooldownSec <= 0) {
        // Step at most +1★ per crime burst unless explicitly bypassing (e.g. stealing police cruiser -> 2★)
        const nextStars = (
          bypassCooldown ? desiredStars : Math.min(desiredStars, this.wantedLevel + 1)
        ) as WantedLevel;

        const prevStars = this.wantedLevel;
        this.wantedLevel = nextStars;
        this.starUpgradeCooldownSec = WANTED_STAR_UPGRADE_COOLDOWN_SEC;
        this.dispatchGraceSec = WANTED_INITIAL_DISPATCH_GRACE_SEC;
        this.noLosTimerSec = 0;
        this.evasionDurationSec = WANTED_EVASION_DURATION_SEC[nextStars];
        this.evasionRemainingSec = this.evasionDurationSec;
        this.setPhase('ACTIVE_CHASE');
        this.callbacks.onWantedLevelChanged?.(nextStars, prevStars, reason);
      }
    } else if (this.wantedLevel > 0) {
      // Committing fresh crimes while evading re-alerts dispatch to your current location!
      this.noLosTimerSec = 0;
      this.dispatchGraceSec = Math.max(this.dispatchGraceSec, 3.5);
      this.evasionRemainingSec = WANTED_EVASION_DURATION_SEC[this.wantedLevel];
      this.setPhase('ACTIVE_CHASE');
    }
  }

  /**
   * Per-frame update (0 GC). Evaluates passive heat decay, 10 Hz LOS, EVADING timer, and BUSTED arrest.
   */
  public update(
    dt: number,
    playerX: number,
    playerZ: number,
    playerSpeedKmh: number,
    nightFactor: number,
    units: readonly PoliceObserverUnit[],
    hasClearLos: WantedLineOfSightFn
  ): void {
    if (this.disposed) return;
    const safeDt = Math.max(0, Math.min(0.1, dt));

    this.lastPlayerX = playerX;
    this.lastPlayerZ = playerZ;
    this.currentLosRangeM =
      WANTED_LOS_RANGE_DAY_M - clamp(nightFactor, 0, 1) * (WANTED_LOS_RANGE_DAY_M - WANTED_LOS_RANGE_NIGHT_M);

    this.timeSinceLastCrimeSec += safeDt;
    if (this.starUpgradeCooldownSec > 0) {
      this.starUpgradeCooldownSec = Math.max(0, this.starUpgradeCooldownSec - safeDt);
    }
    if (this.sidewalkCrimeCooldownSec > 0) {
      this.sidewalkCrimeCooldownSec = Math.max(0, this.sidewalkCrimeCooldownSec - safeDt);
    }

    // BUSTED cinematic countdown -> respawn callback
    if (this.phase === 'BUSTED') {
      this.bustedRemainingSec -= safeDt;
      if (this.bustedRemainingSec <= 0) {
        this.clearWanted();
        this.callbacks.onBustedComplete?.();
      }
      return;
    }

    // Passive heat decay ONLY when at 0★ and clean for 10s
    if (this.wantedLevel === 0) {
      this.arrestProgress01 = 0;
      this.anyPoliceHasLos = false;
      if (this.heat > 0 && this.timeSinceLastCrimeSec >= WANTED_PASSIVE_DECAY_DELAY_SEC) {
        this.heat = Math.max(0, this.heat - WANTED_PASSIVE_DECAY_PER_SEC * safeDt);
      }
      return;
    }

    if (this.dispatchGraceSec > 0) {
      this.dispatchGraceSec = Math.max(0, this.dispatchGraceSec - safeDt);
    }

    // 10 Hz Line-Of-Sight evaluation across active functional patrol units
    this.losCheckAccumSec += safeDt;
    if (this.losCheckAccumSec >= 0.1) {
      this.losCheckAccumSec -= 0.1;
      this.evaluateLineOfSight(playerX, playerZ, units, hasClearLos);
    }

    // Update ACTIVE_CHASE vs EVADING state
    if (this.anyPoliceHasLos) {
      this.lastKnownX = playerX;
      this.lastKnownZ = playerZ;
      this.noLosTimerSec = 0;
      this.dispatchGraceSec = 0;
      this.evasionDurationSec = WANTED_EVASION_DURATION_SEC[this.wantedLevel];
      this.evasionRemainingSec = this.evasionDurationSec;
      this.setPhase('ACTIVE_CHASE');
    } else if (this.dispatchGraceSec > 0) {
      // Keep last known position fresh only until first dispatch arrives
      this.noLosTimerSec = 0;
      this.setPhase('ACTIVE_CHASE');
    } else {
      this.noLosTimerSec += safeDt;
      if (this.noLosTimerSec >= WANTED_NO_LOS_TO_EVADING_SEC) {
        this.setPhase('EVADING');
        this.evasionRemainingSec -= safeDt;
        if (this.evasionRemainingSec <= 0) {
          const clearedFrom = this.wantedLevel;
          this.clearWanted();
          this.callbacks.onEvaded?.(clearedFrom);
          return;
        }
      }
    }

    // Fair BUSTED arrest check: only when boxed in close (< 7.5m) with LOS and nearly stopped (< 6 km/h)
    this.updateArrestProgress(safeDt, playerX, playerZ, playerSpeedKmh, units, hasClearLos);
  }

  private evaluateLineOfSight(
    playerX: number,
    playerZ: number,
    units: readonly PoliceObserverUnit[],
    hasClearLos: WantedLineOfSightFn
  ): void {
    const range = this.currentLosRangeM;
    const rangeSq = range * range;
    const proxSq = WANTED_LOS_PROXIMITY_M * WANTED_LOS_PROXIMITY_M;

    let seen = false;
    for (let i = 0; i < units.length; i++) {
      const u = units[i];
      if (!u.active || !u.functional) continue;

      const dx = playerX - u.x;
      const dz = playerZ - u.z;
      const distSq = dx * dx + dz * dz;
      if (distSq > rangeSq) continue;

      let withinSector = distSq <= proxSq;
      if (!withinSector) {
        const angleToPlayer = Math.atan2(dx, dz);
        const rel = Math.abs(wrapAngleRad(angleToPlayer - u.yaw));
        withinSector = rel <= WANTED_LOS_HALF_ANGLE_RAD;
      }
      if (!withinSector) continue;

      const dist = Math.sqrt(distSq);
      if (hasClearLos(u.x, u.z, playerX, playerZ, dist)) {
        seen = true;
        break;
      }
    }

    this.anyPoliceHasLos = seen;
  }

  private updateArrestProgress(
    dt: number,
    playerX: number,
    playerZ: number,
    playerSpeedKmh: number,
    units: readonly PoliceObserverUnit[],
    hasClearLos: WantedLineOfSightFn
  ): void {
    // Immediate escape reset if player accelerates > 10 km/h
    if (playerSpeedKmh > WANTED_ARREST_ESCAPE_SPEED_KMH) {
      this.arrestProgress01 = 0;
      return;
    }

    let nearestFunctionalDistSq = Infinity;
    let nearestUnit: PoliceObserverUnit | null = null;
    for (let i = 0; i < units.length; i++) {
      const u = units[i];
      if (!u.active || !u.functional) continue;
      const dx = playerX - u.x;
      const dz = playerZ - u.z;
      const dSq = dx * dx + dz * dz;
      if (dSq < nearestFunctionalDistSq) {
        nearestFunctionalDistSq = dSq;
        nearestUnit = u;
      }
    }

    // Immediate escape reset if player breaks > 8.5m away from all functional cruisers
    if (nearestFunctionalDistSq > WANTED_ARREST_BREAK_RANGE_M * WANTED_ARREST_BREAK_RANGE_M) {
      this.arrestProgress01 = 0;
      return;
    }

    const withinArrestRange =
      nearestUnit !== null &&
      nearestFunctionalDistSq <= WANTED_ARREST_RANGE_M * WANTED_ARREST_RANGE_M;

    if (withinArrestRange && playerSpeedKmh < WANTED_ARREST_MAX_SPEED_KMH && nearestUnit) {
      const dist = Math.sqrt(nearestFunctionalDistSq);
      if (hasClearLos(nearestUnit.x, nearestUnit.z, playerX, playerZ, dist)) {
        this.arrestProgress01 = Math.min(1, this.arrestProgress01 + dt / WANTED_ARREST_DURATION_SEC);
        if (this.arrestProgress01 >= 1) {
          this.arrestProgress01 = 1;
          this.bustedRemainingSec = WANTED_BUSTED_SCREEN_SEC;
          this.setPhase('BUSTED');
          this.callbacks.onBustedStart?.();
        }
        return;
      }
    }

    // Between 6..10 km/h or 7.5..8.5m: bleed arrest progress smoothly downward
    if (this.arrestProgress01 > 0) {
      this.arrestProgress01 = Math.max(0, this.arrestProgress01 - dt * 0.65);
    }
  }

  private setPhase(next: WantedPhase): void {
    if (this.phase === next) return;
    const prev = this.phase;
    this.phase = next;
    this.callbacks.onPhaseChanged?.(next, prev);
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.unsubscribeBus?.();
    this.unsubscribeBus = null;
  }
}
