/**
 * Step 25: Centralized Zero-GC City Incident Event Bus.
 *
 * Designed as the single structured event backbone for:
 * - Step 25: PedestrianReactionSystem (dodge, panic, gawk, hydrant flee, knockdown)
 * - Step 26: Procedural Web Audio Engine (crashes, screams, horns, hydrant hiss)
 * - Step 28: Police & Wanted Star System (pedestrian_hit, prop_destroyed, reckless crashes)
 *
 * Strictly ZERO heap allocations during emit() — uses a pre-allocated fixed ring buffer
 * of mutable event envelopes and dispatches synchronously to registered listeners.
 */

export type CityIncidentType =
  | 'vehicle_crash'
  | 'prop_destroyed'
  | 'hydrant_burst'
  | 'player_horn'
  | 'traffic_horn'
  | 'sidewalk_intrusion'
  | 'pedestrian_dodge'
  | 'pedestrian_hit'
  | 'player_shove';

export interface CityIncidentEnvelope {
  type: CityIncidentType;
  timestampSec: number;
  x: number;
  y: number;
  z: number;

  // Shared numeric payload fields (zero-GC flat struct; unused fields zeroed per emit)
  severity01: number;
  impactSpeed: number;
  involvesPlayer: boolean;
  isAggressive: boolean;
  isSevere: boolean;
  mass: number;
  duration: number;
  vx: number;
  vz: number;
  speed: number;
  carHalfWidth: number;
  carHalfLength: number;
  agentId: number;
  radiusHint: number;

  // String tags (only references to static/pre-existing IDs — never freshly concatenated)
  vehicleAId: string;
  vehicleBId: string;
  propType: string;
  vehicleType: string;
  urgency: string;
}

export type CityIncidentListener = (event: Readonly<CityIncidentEnvelope>) => void;

export interface DebugIncidentRing {
  active: boolean;
  x: number;
  y: number;
  z: number;
  radius: number;
  ageSec: number;
  durationSec: number;
  r: number;
  g: number;
  b: number;
}

const RING_CAPACITY = 64;
const MAX_DEBUG_RINGS = 8;

function createEmptyEnvelope(): CityIncidentEnvelope {
  return {
    type: 'vehicle_crash',
    timestampSec: 0,
    x: 0,
    y: 0,
    z: 0,
    severity01: 0,
    impactSpeed: 0,
    involvesPlayer: false,
    isAggressive: false,
    isSevere: false,
    mass: 0,
    duration: 0,
    vx: 0,
    vz: 0,
    speed: 0,
    carHalfWidth: 0,
    carHalfLength: 0,
    agentId: -1,
    radiusHint: 0,
    vehicleAId: '',
    vehicleBId: '',
    propType: '',
    vehicleType: '',
    urgency: '',
  };
}

function resetEnvelope(e: CityIncidentEnvelope, type: CityIncidentType, nowSec: number): void {
  e.type = type;
  e.timestampSec = nowSec;
  e.x = 0;
  e.y = 0;
  e.z = 0;
  e.severity01 = 0;
  e.impactSpeed = 0;
  e.involvesPlayer = false;
  e.isAggressive = false;
  e.isSevere = false;
  e.mass = 0;
  e.duration = 0;
  e.vx = 0;
  e.vz = 0;
  e.speed = 0;
  e.carHalfWidth = 0;
  e.carHalfLength = 0;
  e.agentId = -1;
  e.radiusHint = 0;
  e.vehicleAId = '';
  e.vehicleBId = '';
  e.propType = '';
  e.vehicleType = '';
  e.urgency = '';
}

export class CityIncidentBus {
  private readonly ring: CityIncidentEnvelope[] = [];
  private writeCursor = 0;
  private totalEmitted = 0;
  private clockSec = 0;

  private readonly listeners: CityIncidentListener[] = [];
  private readonly debugRings: DebugIncidentRing[] = [];
  private debugRingCursor = 0;
  private disposed = false;

  constructor() {
    for (let i = 0; i < RING_CAPACITY; i++) {
      this.ring.push(createEmptyEnvelope());
    }
    for (let i = 0; i < MAX_DEBUG_RINGS; i++) {
      this.debugRings.push({
        active: false,
        x: 0,
        y: 0,
        z: 0,
        radius: 10,
        ageSec: 0,
        durationSec: 1.0,
        r: 1,
        g: 0.35,
        b: 0.15,
      });
    }
  }

  public update(dt: number): void {
    if (this.disposed) return;
    this.clockSec += dt;

    for (let i = 0; i < MAX_DEBUG_RINGS; i++) {
      const ring = this.debugRings[i];
      if (!ring.active) continue;
      ring.ageSec += dt;
      if (ring.ageSec >= ring.durationSec) {
        ring.active = false;
      }
    }
  }

  public subscribe(listener: CityIncidentListener): () => void {
    if (!this.listeners.includes(listener)) {
      this.listeners.push(listener);
    }
    return () => {
      this.unsubscribe(listener);
    };
  }

  public unsubscribe(listener: CityIncidentListener): void {
    const idx = this.listeners.indexOf(listener);
    if (idx >= 0) {
      this.listeners.splice(idx, 1);
    }
  }

  public getDebugRings(): readonly DebugIncidentRing[] {
    return this.debugRings;
  }

  public getTotalEmitted(): number {
    return this.totalEmitted;
  }

  public getLastIncident(): Readonly<CityIncidentEnvelope> | null {
    if (this.totalEmitted === 0) return null;
    const prev = (this.writeCursor - 1 + RING_CAPACITY) % RING_CAPACITY;
    return this.ring[prev];
  }

  private nextSlot(type: CityIncidentType): CityIncidentEnvelope {
    const slot = this.ring[this.writeCursor];
    this.writeCursor = (this.writeCursor + 1) % RING_CAPACITY;
    resetEnvelope(slot, type, this.clockSec);
    return slot;
  }

  private dispatch(slot: CityIncidentEnvelope): void {
    if (this.disposed) return;
    this.totalEmitted++;
    for (let i = 0; i < this.listeners.length; i++) {
      this.listeners[i](slot);
    }
  }

  public recordDebugRing(
    x: number,
    y: number,
    z: number,
    radius: number,
    r: number,
    g: number,
    b: number,
    durationSec = 1.0
  ): void {
    if (radius <= 0.5) return;
    const slot = this.debugRings[this.debugRingCursor];
    this.debugRingCursor = (this.debugRingCursor + 1) % MAX_DEBUG_RINGS;
    slot.active = true;
    slot.x = x;
    slot.y = y;
    slot.z = z;
    slot.radius = radius;
    slot.ageSec = 0;
    slot.durationSec = durationSec;
    slot.r = r;
    slot.g = g;
    slot.b = b;
  }

  // -------------------------------------------------------------------------
  // 9 Zero-GC Typed Emitters (Step 25 + Step 26 Audio + Step 28 Police)
  // -------------------------------------------------------------------------

  public emitVehicleCrash(
    x: number,
    y: number,
    z: number,
    severity01: number,
    impactSpeed: number,
    involvesPlayer: boolean,
    vehicleAId: string,
    vehicleBId: string
  ): void {
    const e = this.nextSlot('vehicle_crash');
    e.x = x;
    e.y = y;
    e.z = z;
    e.severity01 = severity01 < 0 ? 0 : severity01 > 1 ? 1 : severity01;
    e.impactSpeed = impactSpeed;
    e.involvesPlayer = involvesPlayer;
    e.vehicleAId = vehicleAId;
    e.vehicleBId = vehicleBId;
    e.radiusHint = 12 + e.severity01 * 18;
    if (e.severity01 > 0.35) {
      this.recordDebugRing(x, y, z, e.radiusHint, 1.0, 0.25, 0.15, 1.0);
    }
    this.dispatch(e);
  }

  public emitPropDestroyed(
    x: number,
    y: number,
    z: number,
    propType: string,
    mass: number,
    involvesPlayer: boolean
  ): void {
    const e = this.nextSlot('prop_destroyed');
    e.x = x;
    e.y = y;
    e.z = z;
    e.propType = propType;
    e.mass = mass;
    e.involvesPlayer = involvesPlayer;
    const heavy =
      propType === 'streetlight' ||
      propType === 'traffic_light' ||
      propType === 'fire_hydrant' ||
      propType === 'bench';
    e.radiusHint = heavy ? 16.5 : 8.5;
    this.recordDebugRing(x, y, z, e.radiusHint, 1.0, 0.58, 0.12, 1.0);
    this.dispatch(e);
  }

  public emitHydrantBurst(x: number, y: number, z: number, duration: number): void {
    const e = this.nextSlot('hydrant_burst');
    e.x = x;
    e.y = y;
    e.z = z;
    e.duration = duration;
    e.radiusHint = 7.5;
    this.recordDebugRing(x, y, z, 7.5, 0.2, 0.78, 1.0, 1.0);
    this.dispatch(e);
  }

  public emitPlayerHorn(
    x: number,
    y: number,
    z: number,
    vehicleType: string,
    isAggressive: boolean,
    fwdX = 0,
    fwdZ = 1
  ): void {
    const e = this.nextSlot('player_horn');
    e.x = x;
    e.y = y;
    e.z = z;
    e.vehicleType = vehicleType;
    e.isAggressive = isAggressive;
    e.involvesPlayer = true;
    e.vx = fwdX;
    e.vz = fwdZ;
    e.radiusHint = isAggressive ? 14.0 : 11.5;
    this.recordDebugRing(x, y, z, e.radiusHint, 1.0, 0.85, 0.2, 0.85);
    this.dispatch(e);
  }

  public emitTrafficHorn(x: number, y: number, z: number, urgency: string): void {
    const e = this.nextSlot('traffic_horn');
    e.x = x;
    e.y = y;
    e.z = z;
    e.urgency = urgency;
    e.radiusHint = urgency === 'angry' ? 10.5 : 7.5;
    this.dispatch(e);
  }

  public emitSidewalkIntrusion(
    x: number,
    y: number,
    z: number,
    vx: number,
    vz: number,
    speed: number,
    carHalfWidth: number,
    carHalfLength: number
  ): void {
    const e = this.nextSlot('sidewalk_intrusion');
    e.x = x;
    e.y = y;
    e.z = z;
    e.vx = vx;
    e.vz = vz;
    e.speed = speed;
    e.carHalfWidth = carHalfWidth;
    e.carHalfLength = carHalfLength;
    e.involvesPlayer = true;
    e.radiusHint = Math.min(24, 12 + speed * 0.65);
    this.recordDebugRing(x, y, z, e.radiusHint, 1.0, 0.16, 0.16, 0.9);
    this.dispatch(e);
  }

  public emitPedestrianDodge(
    agentId: number,
    x: number,
    y: number,
    z: number,
    severity01: number
  ): void {
    const e = this.nextSlot('pedestrian_dodge');
    e.agentId = agentId;
    e.x = x;
    e.y = y;
    e.z = z;
    e.severity01 = severity01 < 0 ? 0 : severity01 > 1 ? 1 : severity01;
    this.dispatch(e);
  }

  public emitPedestrianHit(
    agentId: number,
    x: number,
    y: number,
    z: number,
    impactSpeed: number,
    involvesPlayer: boolean,
    isSevere: boolean
  ): void {
    const e = this.nextSlot('pedestrian_hit');
    e.agentId = agentId;
    e.x = x;
    e.y = y;
    e.z = z;
    e.impactSpeed = impactSpeed;
    e.involvesPlayer = involvesPlayer;
    e.isSevere = isSevere;
    e.radiusHint = isSevere ? 30.0 : 24.0;
    this.recordDebugRing(x, y, z, e.radiusHint, 0.95, 0.15, 0.85, 1.15);
    this.dispatch(e);
  }

  public emitPlayerShove(agentId: number, x: number, y: number, z: number): void {
    const e = this.nextSlot('player_shove');
    e.agentId = agentId;
    e.x = x;
    e.y = y;
    e.z = z;
    e.involvesPlayer = true;
    this.dispatch(e);
  }

  public dispose(): void {
    this.disposed = true;
    this.listeners.length = 0;
    for (let i = 0; i < MAX_DEBUG_RINGS; i++) {
      this.debugRings[i].active = false;
    }
  }
}
