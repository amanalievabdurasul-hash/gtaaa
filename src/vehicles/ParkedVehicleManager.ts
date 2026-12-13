import type * as THREE from 'three';
import type { ParkingSpot } from '../world/ParkingSpotGenerator';
import type { VehicleInstance, VehicleManager } from './VehicleFactory';
import { VEHICLE_MANIFEST, type VehicleManifestEntry } from './VehicleManifest';

export type ParkedVehicleTag = 'parked' | 'player_used';

export interface ParkedVehicleStreamingConfig {
  readonly isMobile?: boolean;
  readonly maxActiveParked?: number;
  readonly spawnRadius?: number;
  readonly despawnRadius?: number;
  readonly minSpawnDistance?: number;
  readonly updateIntervalSec?: number;
  readonly maxProtectedPlayerUsed?: number;
  readonly seed?: number;
  readonly scene?: THREE.Scene;
  readonly onVehicleCreated?: (vehicle: VehicleInstance) => void;
}

export interface ParkedManagerSnapshot {
  readonly totalSpots: number;
  readonly activeParkedCount: number;
  readonly protectedPlayerUsedCount: number;
  readonly maxActiveParked: number;
  readonly poolSize: number;
}

interface ManagedParkedEntry {
  readonly vehicle: VehicleInstance;
  readonly manifestId: string;
  tag: ParkedVehicleTag;
  spot: ParkingSpot | null;
  active: boolean;
}

// Balanced city pool mix ensuring all 6 classes appear naturally in matching districts
const DESKTOP_POOL_MANIFESTS: readonly string[] = [
  'city_sedan',
  'urban_suv',
  'metro_taxi',
  'sports_gt',
  'cargo_van',
  'city_sedan',
  'supercar_458',
  'urban_suv',
  'metro_taxi',
  'sports_gt',
];

const MOBILE_POOL_MANIFESTS: readonly string[] = [
  'city_sedan',
  'urban_suv',
  'metro_taxi',
  'sports_gt',
  'cargo_van',
  'supercar_458',
];

const STREAM_SPOT_COOLDOWN_SEC = 18;
const HIDDEN_POOL_Y = -80;

function createSeededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Dynamic distance-based streaming & object-pooling manager for city parked vehicles.
 *
 * Performance & gameplay architecture:
 * - Strictly caps active parked cars (10 on PC, 6 on Mobile) with hysteresis radii
 *   (135m/175m PC, 105m/135m Mobile) and >=25m anti-pop-in distance from the camera.
 * - Runs distance streaming every ~0.4s with ZERO heap allocations in the hot update loop.
 * - Reuses pooled VehicleInstance (RaycastCar) objects via teleport/repaint instead of
 *   disposing/recreating WebGL meshes or cannon-es bodies mid-drive.
 * - Entering any parked car converts it to 'player_used' and protects the 3 most recent
 *   player-used vehicles from auto-despawn.
 * - Every idle parked car sleeps in cannon-es with headlights/SpotLights OFF (0 CPU).
 */
export class ParkedVehicleManager {
  public readonly spots: ParkingSpot[];
  public maxActiveParked: number;
  public readonly spawnRadius: number;
  public readonly despawnRadius: number;
  public readonly minSpawnDistance: number;
  public readonly maxProtectedPlayerUsed: number;

  private readonly vehicleManager: VehicleManager;
  private readonly scene?: THREE.Scene;
  private readonly onVehicleCreated?: (vehicle: VehicleInstance) => void;
  private readonly updateIntervalSec: number;
  private readonly poolManifestOrder: readonly string[];
  private readonly rng: () => number;

  private readonly entries: ManagedParkedEntry[] = [];
  private readonly entryByVehicleId = new Map<string, ManagedParkedEntry>();
  private readonly playerUsedQueue: ManagedParkedEntry[] = [];

  // Reusable zero-GC scratch arrays for throttled streaming passes
  private readonly freeCandidatesScratch: ParkingSpot[] = [];
  private readonly candidateScoresScratch: number[] = [];

  private streamAccumulatorSec = 0;
  private initialized = false;
  private disposed = false;

  constructor(
    vehicleManager: VehicleManager,
    spots: ParkingSpot[],
    config: ParkedVehicleStreamingConfig = {}
  ) {
    this.vehicleManager = vehicleManager;
    this.spots = spots;
    this.scene = config.scene;
    this.onVehicleCreated = config.onVehicleCreated;

    const isMobile = config.isMobile ?? false;
    this.maxActiveParked = config.maxActiveParked ?? (isMobile ? 6 : 10);
    this.spawnRadius = config.spawnRadius ?? (isMobile ? 105 : 135);
    this.despawnRadius = config.despawnRadius ?? (isMobile ? 135 : 175);
    this.minSpawnDistance = config.minSpawnDistance ?? 25;
    this.updateIntervalSec = config.updateIntervalSec ?? 0.4;
    this.maxProtectedPlayerUsed = config.maxProtectedPlayerUsed ?? 3;
    this.poolManifestOrder = isMobile ? MOBILE_POOL_MANIFESTS : DESKTOP_POOL_MANIFESTS;
    this.rng = createSeededRandom(config.seed ?? 202620);
  }

  /**
   * Performs initial city parking seeding around the starting player coordinates
   * (allowing nearby scenic street cars >= 18m away on frame 1 so the world feels alive immediately).
   */
  public seedInitialAround(
    focusX: number,
    focusZ: number,
    forwardX = 0,
    forwardZ = 1
  ): void {
    if (this.disposed || this.initialized) return;
    this.initialized = true;
    this.runStreamingPass(focusX, focusZ, forwardX, forwardZ, 18, true);
  }

  /**
   * Throttled streaming update (~0.4s interval, strictly 0 GC in hot loop).
   * Call once per frame from GameEngine with player/camera focus position & look direction.
   */
  public update(
    dt: number,
    focusX: number,
    focusZ: number,
    forwardX = 0,
    forwardZ = 1,
    activeDrivenVehicleId: string | null = null
  ): void {
    if (this.disposed) return;

    const safeDt = Math.max(0, Math.min(dt, 0.1));
    this.streamAccumulatorSec += safeDt;
    if (this.streamAccumulatorSec < this.updateIntervalSec) {
      return;
    }

    const elapsed = this.streamAccumulatorSec;
    this.streamAccumulatorSec = 0;

    // 1. Tick spot cooldown timers
    for (let i = 0; i < this.spots.length; i++) {
      const spot = this.spots[i];
      if (spot.cooldownTimer > 0) {
        spot.cooldownTimer = Math.max(0, spot.cooldownTimer - elapsed);
      }
    }

    // 2. Execute streaming & recycling pass
    this.runStreamingPass(
      focusX,
      focusZ,
      forwardX,
      forwardZ,
      this.minSpawnDistance,
      false,
      activeDrivenVehicleId
    );
  }

  /**
   * Marks a parked vehicle as taken/driven by the player so it transitions to 'player_used',
   * frees its original parking spot, and is protected from auto-despawn (up to 3 recent cars).
   */
  public markVehicleUsedByPlayer(vehicleId: string): boolean {
    const entry = this.entryByVehicleId.get(vehicleId);
    if (!entry) return false;

    if (entry.spot) {
      entry.spot.occupiedByVehicleId = null;
      entry.spot.cooldownTimer = STREAM_SPOT_COOLDOWN_SEC;
      entry.spot = null;
    }

    entry.tag = 'player_used';
    entry.active = true;

    // Move to most-recent position in protected FIFO queue
    const existingIdx = this.playerUsedQueue.indexOf(entry);
    if (existingIdx >= 0) {
      this.playerUsedQueue.splice(existingIdx, 1);
    }
    this.playerUsedQueue.push(entry);

    // If more than maxProtectedPlayerUsed (3) cars have been used, demote oldest idle car back to 'parked'
    while (this.playerUsedQueue.length > this.maxProtectedPlayerUsed) {
      const oldest = this.playerUsedQueue.shift()!;
      oldest.tag = 'parked';
    }

    return true;
  }

  public getVehicleTag(vehicleId: string): ParkedVehicleTag | null {
    return this.entryByVehicleId.get(vehicleId)?.tag ?? null;
  }

  public getSnapshot(): ParkedManagerSnapshot {
    let activeParkedCount = 0;
    let protectedPlayerUsedCount = 0;
    for (let i = 0; i < this.entries.length; i++) {
      const e = this.entries[i];
      if (e.tag === 'player_used') {
        protectedPlayerUsedCount++;
      } else if (e.active) {
        activeParkedCount++;
      }
    }
    return {
      totalSpots: this.spots.length,
      activeParkedCount,
      protectedPlayerUsedCount,
      maxActiveParked: this.maxActiveParked,
      poolSize: this.entries.length,
    };
  }

  /**
   * Step 29: Live graphics preset scaling — adjusts parked vehicle budget on the fly
   * and returns excess untouched parked vehicles cleanly into the pool.
   */
  public setMaxActive(count: number): void {
    const nextCap = Math.max(1, Math.min(12, Math.round(count)));
    this.maxActiveParked = nextCap;

    let activeParked = 0;
    for (let i = 0; i < this.entries.length; i++) {
      const e = this.entries[i];
      if (!e.active || e.tag === 'player_used' || e.vehicle.hasDriver) continue;
      activeParked++;
      if (activeParked > nextCap) {
        this.parkEntryInPool(e);
      }
    }
  }

  /**
   * Core zero-GC streaming pass:
   * 1. Reclaim any non-protected 'parked' cars beyond despawnRadius back into the inactive pool.
   * 2. Gather free parking spots within [minDist, spawnRadius] prioritized ahead of player's gaze.
   * 3. Assign pooled (or freshly created up to budget) vehicles onto the best spots, matching district class.
   */
  private runStreamingPass(
    focusX: number,
    focusZ: number,
    forwardX: number,
    forwardZ: number,
    minDist: number,
    sleepImmediately: boolean,
    activeDrivenVehicleId: string | null = null
  ): void {
    const despawnSq = this.despawnRadius * this.despawnRadius;
    const spawnSq = this.spawnRadius * this.spawnRadius;
    const minDistSq = minDist * minDist;

    // Normalize horizontal forward vector for ahead-of-player preference
    const fwdLen = Math.hypot(forwardX, forwardZ);
    const nfx = fwdLen > 1e-4 ? forwardX / fwdLen : 0;
    const nfz = fwdLen > 1e-4 ? forwardZ / fwdLen : 1;

    // Step A: Reclaim far untouched 'parked' vehicles into the pool
    let activeParkedCount = 0;
    for (let i = 0; i < this.entries.length; i++) {
      const entry = this.entries[i];
      if (entry.tag === 'player_used') continue;
      if (!entry.active) continue;
      if (entry.vehicle.id === activeDrivenVehicleId || entry.vehicle.hasDriver) continue;

      const vx = entry.vehicle.physics.getPositionX();
      const vz = entry.vehicle.physics.getPositionZ();
      const dx = vx - focusX;
      const dz = vz - focusZ;
      const distSq = dx * dx + dz * dz;

      if (distSq > despawnSq) {
        this.parkEntryInPool(entry);
      } else {
        activeParkedCount++;
      }
    }

    if (activeParkedCount >= this.maxActiveParked) {
      return;
    }

    // Step B: Collect free eligible spots within [minDist, spawnRadius]
    const candidates = this.freeCandidatesScratch;
    const scores = this.candidateScoresScratch;
    candidates.length = 0;
    scores.length = 0;

    for (let i = 0; i < this.spots.length; i++) {
      const spot = this.spots[i];
      if (spot.occupiedByVehicleId !== null || spot.cooldownTimer > 0) continue;

      const dx = spot.x - focusX;
      const dz = spot.z - focusZ;
      const distSq = dx * dx + dz * dz;
      if (distSq < minDistSq || distSq > spawnSq) continue;

      // Ensure no existing active vehicle (hero, spawned, or player_used) sits on top of this spot!
      if (this.isSpotBlockedByAnyVehicle(spot.x, spot.z)) continue;

      const dist = Math.sqrt(distSq);
      const aheadDot = (dx * nfx + dz * nfz) / Math.max(1, dist); // -1..+1
      // Prefer spots ahead of the player and at mid-range (sweet spot ~55..95m)
      const distScore = 1 - Math.abs(dist - this.spawnRadius * 0.55) / this.spawnRadius;
      const score = aheadDot * 0.9 + distScore * 1.1;

      candidates.push(spot);
      scores.push(score);
    }

    if (candidates.length === 0) return;

    // Simple in-place selection of highest-scoring spots up to remaining budget (0 allocations)
    const needed = this.maxActiveParked - activeParkedCount;
    for (let pickIdx = 0; pickIdx < needed && candidates.length > 0; pickIdx++) {
      let bestIdx = 0;
      let bestScore = scores[0];
      for (let j = 1; j < candidates.length; j++) {
        if (scores[j] > bestScore) {
          bestScore = scores[j];
          bestIdx = j;
        }
      }

      const chosenSpot = candidates[bestIdx];
      // Remove chosen spot via swap-pop (O(1), zero GC)
      const last = candidates.length - 1;
      candidates[bestIdx] = candidates[last];
      scores[bestIdx] = scores[last];
      candidates.length = last;
      scores.length = last;

      const entry = this.acquirePooledEntryForSpot(chosenSpot);
      if (!entry) break;

      this.placeEntryOnSpot(entry, chosenSpot, sleepImmediately);
      activeParkedCount++;
    }
  }

  private isSpotBlockedByAnyVehicle(x: number, z: number): boolean {
    const vehicles = this.vehicleManager.vehicles;
    const clearanceSq = 7.2 * 7.2;
    for (let i = 0; i < vehicles.length; i++) {
      const v = vehicles[i];
      // Skip hidden pooled cars parked underground
      if (v.physics.getPositionY() < -10) continue;
      const dx = v.physics.getPositionX() - x;
      const dz = v.physics.getPositionZ() - z;
      if (dx * dx + dz * dz < clearanceSq) {
        return true;
      }
    }
    return false;
  }

  /**
   * Acquires an inactive pooled entry matching the spot's preferred district vehicle class,
   * or lazily instantiates a new pooled vehicle if pool size < maxActiveParked + protected margin.
   */
  private acquirePooledEntryForSpot(spot: ParkingSpot): ManagedParkedEntry | null {
    // 1. Prefer an inactive pooled car matching spot.preferredTypes
    let fallbackInactive: ManagedParkedEntry | null = null;
    for (let i = 0; i < this.entries.length; i++) {
      const e = this.entries[i];
      if (e.active || e.tag === 'player_used') continue;
      if (spot.preferredTypes.includes(e.manifestId)) {
        return e;
      }
      if (!fallbackInactive) {
        fallbackInactive = e;
      }
    }

    // 2. If total 'parked' entries haven't reached maxActiveParked yet, instantiate matching class into pool
    let parkedPoolCount = 0;
    for (let i = 0; i < this.entries.length; i++) {
      if (this.entries[i].tag === 'parked') parkedPoolCount++;
    }

    if (parkedPoolCount < this.maxActiveParked) {
      const desiredManifestId = this.pickManifestIdForSpot(spot, parkedPoolCount);
      const manifest = VEHICLE_MANIFEST[desiredManifestId] ?? VEHICLE_MANIFEST.city_sedan;
      return this.createPooledEntry(manifest);
    }

    // 3. Reuse fallback inactive pooled car (still zero GPU allocation!)
    return fallbackInactive;
  }

  private pickManifestIdForSpot(spot: ParkingSpot, poolIndex: number): string {
    const preferred = spot.preferredTypes;
    // Try to match balanced pool order first if it fits this district
    const planned = this.poolManifestOrder[poolIndex % this.poolManifestOrder.length];
    if (preferred.includes(planned)) {
      return planned;
    }
    const idx = Math.floor(this.rng() * preferred.length) % preferred.length;
    return preferred[idx] ?? 'city_sedan';
  }

  private createPooledEntry(manifest: VehicleManifestEntry): ManagedParkedEntry {
    const palette = manifest.paintPalette;
    const paint = palette[Math.floor(this.rng() * palette.length) % palette.length];
    const vehicle = this.vehicleManager.createVehicle(manifest.vehicleClass, {
      manifestId: manifest.id,
      paintHex: paint?.hex ?? manifest.defaultPaintHex,
      x: 0,
      y: HIDDEN_POOL_Y,
      z: 0,
      yaw: 0,
      enableSpotLights: false,
      startSleeping: true,
    });

    if (this.scene && !vehicle.rig.root.parent) {
      this.scene.add(vehicle.rig.root);
    }
    this.onVehicleCreated?.(vehicle);

    const entry: ManagedParkedEntry = {
      vehicle,
      manifestId: manifest.id,
      tag: 'parked',
      spot: null,
      active: false,
    };
    this.entries.push(entry);
    this.entryByVehicleId.set(vehicle.id, entry);
    return entry;
  }

  private placeEntryOnSpot(
    entry: ManagedParkedEntry,
    spot: ParkingSpot,
    sleepImmediately: boolean
  ): void {
    const vehicle = entry.vehicle;
    const manifest = vehicle.manifest ?? VEHICLE_MANIFEST[entry.manifestId];
    if (manifest && manifest.paintPalette.length > 0) {
      const paint =
        manifest.paintPalette[Math.floor(this.rng() * manifest.paintPalette.length) % manifest.paintPalette.length];
      vehicle.rig.setPaintColor(paint.hex, paint.name);
    }

    vehicle.rig.root.visible = true;
    vehicle.setDriverPresent(false);
    vehicle.setActivePlayerVehicle(false);

    if (vehicle.raycastCar) {
      vehicle.raycastCar.placeParkedFlush(spot.x, spot.y, spot.z, spot.yaw, sleepImmediately);
    } else {
      vehicle.resetToPose(spot.x, spot.y, spot.z, spot.yaw);
    }

    spot.occupiedByVehicleId = vehicle.id;
    entry.spot = spot;
    entry.active = true;
  }

  private parkEntryInPool(entry: ManagedParkedEntry): void {
    if (entry.spot) {
      entry.spot.occupiedByVehicleId = null;
      entry.spot = null;
    }
    entry.active = false;
    const v = entry.vehicle;
    v.setDriverPresent(false);
    v.setActivePlayerVehicle(false);
    v.rig.root.visible = false;

    // Move physics body cleanly out of playable bounds and put to sleep at 0 CPU
    const parkX = -1200 - this.entries.indexOf(entry) * 10;
    if (v.raycastCar) {
      v.raycastCar.placeParkedFlush(parkX, HIDDEN_POOL_Y, -1200, 0, true);
    } else {
      v.resetToPose(parkX, HIDDEN_POOL_Y, -1200, 0);
    }
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (let i = 0; i < this.spots.length; i++) {
      this.spots[i].occupiedByVehicleId = null;
      this.spots[i].cooldownTimer = 0;
    }
    this.entries.length = 0;
    this.entryByVehicleId.clear();
    this.playerUsedQueue.length = 0;
    this.freeCandidatesScratch.length = 0;
    this.candidateScoresScratch.length = 0;
  }
}
