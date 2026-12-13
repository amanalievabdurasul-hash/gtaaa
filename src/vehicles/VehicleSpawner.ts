import type * as THREE from 'three';
import type { NavigationGraph } from '../ai/NavigationGraph';
import type {
  CollisionResolution,
  CollisionWorld,
  GroundHeightResult,
} from '../physics/CollisionWorld';
import { CITY_ELEVATIONS } from '../world/CityLayout';
import type { VehicleInstance, VehicleManager } from './VehicleFactory';
import {
  DEFAULT_FLEET_MANIFEST_IDS,
  VEHICLE_MANIFEST,
  type VehicleManifestEntry,
} from './VehicleManifest';

export interface GaragePaintSwatch {
  readonly id: string;
  readonly name: string;
  readonly hex: number;
  readonly cssHex: string;
}

export const GARAGE_PAINT_PALETTE: readonly GaragePaintSwatch[] = [
  { id: 'rosso_corsa', name: 'Rosso Corsa', hex: 0xd41c24, cssHex: '#d41c24' },
  { id: 'midnight_blue', name: 'Midnight Blue', hex: 0x153068, cssHex: '#153068' },
  { id: 'obsidian_black', name: 'Obsidian Black', hex: 0x16191f, cssHex: '#16191f' },
  { id: 'pearl_white', name: 'Pearl White', hex: 0xeef1f5, cssHex: '#eef1f5' },
  { id: 'miami_cyan', name: 'Miami Cyan', hex: 0x0ec4d9, cssHex: '#0ec4d9' },
  { id: 'acid_yellow', name: 'Acid Yellow', hex: 0xf4c41c, cssHex: '#f4c41c' },
  { id: 'emerald_green', name: 'Emerald Green', hex: 0x138a54, cssHex: '#138a54' },
  { id: 'gunmetal_silver', name: 'Gunmetal Silver', hex: 0x858d99, cssHex: '#858d99' },
] as const;

export interface SafeSpawnPointResult {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly yaw: number;
  readonly usedRoadFallback: boolean;
}

export interface SpawnVehicleRequest {
  readonly manifestId: string;
  readonly originX: number;
  readonly originZ: number;
  readonly lookYaw: number;
  readonly paintHex?: number;
  readonly paintName?: string;
  readonly activeDrivenVehicleId?: string | null;
}

export interface SpawnVehicleResult {
  readonly vehicle: VehicleInstance;
  readonly pose: SafeSpawnPointResult;
  readonly recycledOldest: boolean;
}

export interface VehicleSpawnerOptions {
  readonly isMobile?: boolean;
  readonly maxManualSpawned?: number;
  readonly scene?: THREE.Scene;
}

const SPAWN_HEIGHT_CLEARANCE_M = 0.12;
const VEHICLE_CLEARANCE_DIST_M = 5.4;

/**
 * Safe GTA-style manual vehicle spawner & garage service:
 * - Validates spawn points against CollisionWorld (walls, buildings, props, water) AND
 *   all active vehicles in PhysicsWorld/VehicleManager so cars NEVER clip or explode.
 * - Falls back automatically to the nearest unobstructed NavigationGraph road lane if
 *   the player is facing a wall or ocean shoreline.
 * - Enforces strict manual spawn budget (4 on PC, 3 on Mobile), cleanly recycling and
 *   disposing the oldest inactive manually spawned car.
 * - Supports live repainting (active or nearby <=5m car), uprighting/flipping, and clearing extras.
 */
export class VehicleSpawner {
  public readonly maxManualSpawned: number;

  private readonly vehicleManager: VehicleManager;
  private readonly collisionWorld: CollisionWorld;
  private readonly navigationGraph: NavigationGraph;
  private readonly scene?: THREE.Scene;
  private readonly manualVehicles: VehicleInstance[] = [];

  private readonly obbScratch: CollisionResolution = {
    collided: false,
    pushX: 0,
    pushZ: 0,
    normalX: 0,
    normalZ: 0,
    colliderType: null,
  };
  private readonly groundScratch: GroundHeightResult = {
    height: CITY_ELEVATIONS.road,
    surface: 'road',
  };

  constructor(
    vehicleManager: VehicleManager,
    collisionWorld: CollisionWorld,
    navigationGraph: NavigationGraph,
    options: VehicleSpawnerOptions = {}
  ) {
    this.vehicleManager = vehicleManager;
    this.collisionWorld = collisionWorld;
    this.navigationGraph = navigationGraph;
    this.scene = options.scene;
    const isMobile = options.isMobile ?? false;
    this.maxManualSpawned = options.maxManualSpawned ?? (isMobile ? 3 : 4);
  }

  public getManualSpawnCount(): number {
    this.pruneDisposedManuals();
    return this.manualVehicles.length;
  }

  public getManualVehicles(): readonly VehicleInstance[] {
    this.pruneDisposedManuals();
    return this.manualVehicles;
  }

  /**
   * Computes a collision-free world spawn point 5.5–7.5m ahead of the player/camera gaze.
   * Automatically falls back to the nearest clear NavigationGraph road node if the forward
   * area is blocked by a building wall, ocean water, props, or another vehicle.
   */
  public findSafeSpawnPoint(
    originX: number,
    originZ: number,
    lookYaw: number,
    halfWidth = 1.0,
    halfLength = 2.35,
    ignoreVehicleId: string | null = null
  ): SafeSpawnPointResult {
    const fwdX = Math.sin(lookYaw);
    const fwdZ = Math.cos(lookYaw);
    const rightX = Math.cos(lookYaw);
    const rightZ = -Math.sin(lookYaw);

    // Candidate offsets 5.5..7.5m ahead of gaze (center first, then gentle lateral/distance shifts)
    const distances = [6.2, 7.2, 5.5];
    const lateralOffsets = [0, 2.6, -2.6, 4.8, -4.8];

    for (let d = 0; d < distances.length; d++) {
      const dist = distances[d];
      for (let l = 0; l < lateralOffsets.length; l++) {
        const lat = lateralOffsets[l];
        const cx = originX + fwdX * dist + rightX * lat;
        const cz = originZ + fwdZ * dist + rightZ * lat;

        if (this.isPoseClear(cx, cz, lookYaw, halfWidth, halfLength, ignoreVehicleId)) {
          const ground = this.collisionWorld.getGroundHeight(cx, cz, this.groundScratch);
          return {
            x: Number(cx.toFixed(2)),
            y: ground.height,
            z: Number(cz.toFixed(2)),
            yaw: Number(lookYaw.toFixed(4)),
            usedRoadFallback: false,
          };
        }
      }
    }

    // Fallback: search nearest clear straight NavigationGraph road nodes (sorted by distance)
    const nodes = this.navigationGraph.roadNodes;
    const ranked: Array<{ idx: number; distSq: number }> = [];
    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i];
      if (n.isTurnPoint) continue;
      const dx = n.x - originX;
      const dz = n.z - originZ;
      const distSq = dx * dx + dz * dz;
      // Keep shortlist of nearest 24 road nodes
      if (ranked.length < 24 || distSq < ranked[ranked.length - 1].distSq) {
        ranked.push({ idx: i, distSq });
        ranked.sort((a, b) => a.distSq - b.distSq);
        if (ranked.length > 24) ranked.length = 24;
      }
    }

    for (let i = 0; i < ranked.length; i++) {
      const n = nodes[ranked[i].idx];
      const roadYaw = Math.atan2(n.dirX, n.dirZ);
      if (this.isPoseClear(n.x, n.z, roadYaw, halfWidth, halfLength, ignoreVehicleId)) {
        const ground = this.collisionWorld.getGroundHeight(n.x, n.z, this.groundScratch);
        return {
          x: Number(n.x.toFixed(2)),
          y: ground.height,
          z: Number(n.z.toFixed(2)),
          yaw: Number(roadYaw.toFixed(4)),
          usedRoadFallback: true,
        };
      }
    }

    // Ultimate fallback: nearest road node even if slightly crowded, nudged forward 6m
    const nearest = this.navigationGraph.getNearestRoadNode(originX, originZ);
    if (nearest) {
      const roadYaw = Math.atan2(nearest.dirX, nearest.dirZ);
      const fx = nearest.x + nearest.dirX * 6;
      const fz = nearest.z + nearest.dirZ * 6;
      const ground = this.collisionWorld.getGroundHeight(fx, fz, this.groundScratch);
      return {
        x: Number(fx.toFixed(2)),
        y: ground.height,
        z: Number(fz.toFixed(2)),
        yaw: Number(roadYaw.toFixed(4)),
        usedRoadFallback: true,
      };
    }

    return {
      x: originX + fwdX * 6.2,
      y: CITY_ELEVATIONS.road,
      z: originZ + fwdZ * 6.2,
      yaw: lookYaw,
      usedRoadFallback: true,
    };
  }

  /**
   * Spawns a new vehicle from VEHICLE_MANIFEST safely in front of the player,
   * enforcing the manual spawn budget (4 PC / 3 Mobile) by cleanly disposing the oldest inactive car.
   */
  public spawnVehicle(request: SpawnVehicleRequest): SpawnVehicleResult {
    this.pruneDisposedManuals();

    const manifest: VehicleManifestEntry =
      VEHICLE_MANIFEST[request.manifestId] ??
      VEHICLE_MANIFEST[DEFAULT_FLEET_MANIFEST_IDS[0]];

    let recycledOldest = false;
    while (this.manualVehicles.length >= this.maxManualSpawned) {
      // Prefer deleting oldest inactive manually spawned car (never delete the currently driven car!)
      let victimIdx = -1;
      for (let i = 0; i < this.manualVehicles.length; i++) {
        const cand = this.manualVehicles[i];
        if (cand.id !== request.activeDrivenVehicleId && !cand.hasDriver) {
          victimIdx = i;
          break;
        }
      }
      if (victimIdx < 0) {
        victimIdx = 0;
      }
      const victim = this.manualVehicles.splice(victimIdx, 1)[0];
      if (victim) {
        this.vehicleManager.removeVehicle(victim);
        recycledOldest = true;
      } else {
        break;
      }
    }

    const pose = this.findSafeSpawnPoint(
      request.originX,
      request.originZ,
      request.lookYaw,
      manifest.targetWidth * 0.5,
      manifest.targetLength * 0.5
    );

    const paintHex = request.paintHex ?? manifest.defaultPaintHex;
    const vehicle = this.vehicleManager.createVehicle(manifest.vehicleClass, {
      manifestId: manifest.id,
      paintHex,
      x: pose.x,
      y: pose.y + SPAWN_HEIGHT_CLEARANCE_M,
      z: pose.z,
      yaw: pose.yaw,
      enableSpotLights: false,
      startSleeping: false,
    });

    if (request.paintName) {
      vehicle.rig.setPaintColor(paintHex, request.paintName);
    }

    if (this.scene && !vehicle.rig.root.parent) {
      this.scene.add(vehicle.rig.root);
    }

    // Ensure clean upright spawn +0.12m above road with zero velocity
    vehicle.resetToPose(pose.x, pose.y + SPAWN_HEIGHT_CLEARANCE_M, pose.z, pose.yaw);
    this.manualVehicles.push(vehicle);

    return {
      vehicle,
      pose,
      recycledOldest,
    };
  }

  /**
   * Live-repaints the currently driven vehicle, or if on foot, the nearest vehicle within maxDistance (5m).
   */
  public paintActiveOrNearbyVehicle(
    hex: number,
    paintName: string,
    activeVehicle: VehicleInstance | null,
    playerX: number,
    playerZ: number,
    maxDistance = 5.2
  ): VehicleInstance | null {
    const target =
      activeVehicle ?? this.findNearestVisibleVehicle(playerX, playerZ, maxDistance);
    if (!target) return null;

    target.rig.setPaintColor(hex, paintName);
    return target;
  }

  /**
   * Flips & uprights a rolled/stuck vehicle cleanly onto its 4 wheels in place.
   */
  public flipVehicle(vehicle: VehicleInstance): boolean {
    const x = vehicle.physics.getPositionX();
    const z = vehicle.physics.getPositionZ();
    const yaw = vehicle.physics.getYaw();
    const ground = this.collisionWorld.getGroundHeight(x, z, this.groundScratch);

    // If current spot is colliding with a wall or water, use safe spawn fallback near the car
    if (
      ground.surface === 'water' ||
      this.collisionWorld.resolveOBB(
        x,
        z,
        vehicle.specs.halfWidth,
        vehicle.specs.halfLength,
        yaw,
        this.obbScratch
      ).collided
    ) {
      const safe = this.findSafeSpawnPoint(
        x,
        z,
        yaw,
        vehicle.specs.halfWidth,
        vehicle.specs.halfLength,
        vehicle.id
      );
      vehicle.resetToPose(safe.x, safe.y + 0.28, safe.z, safe.yaw);
    } else {
      vehicle.resetToPose(x, ground.height + 0.28, z, yaw);
    }
    vehicle.wake();
    return true;
  }

  /**
   * Cleanly removes & disposes all manually spawned vehicles except the currently driven one.
   */
  public clearExtraVehicles(protectedVehicleId: string | null = null): number {
    this.pruneDisposedManuals();
    let removed = 0;
    for (let i = this.manualVehicles.length - 1; i >= 0; i--) {
      const v = this.manualVehicles[i];
      if (v.id === protectedVehicleId || v.hasDriver) continue;
      this.manualVehicles.splice(i, 1);
      if (this.vehicleManager.removeVehicle(v)) {
        removed++;
      }
    }
    return removed;
  }

  private isPoseClear(
    x: number,
    z: number,
    yaw: number,
    halfWidth: number,
    halfLength: number,
    ignoreVehicleId: string | null
  ): boolean {
    const wb = this.collisionWorld.worldBounds;
    if (x < wb.minX + 6 || x > wb.maxX - 6 || z < wb.minZ + 6 || z > wb.maxZ - 6) {
      return false;
    }

    const ground = this.collisionWorld.getGroundHeight(x, z, this.groundScratch);
    if (ground.surface === 'water' || ground.surface === 'ground') {
      return false;
    }

    // Check against buildings, barriers, pavilions, streetlights, trees, and water shoreline
    const obb = this.collisionWorld.resolveOBB(
      x,
      z,
      halfWidth + 0.35,
      halfLength + 0.45,
      yaw,
      this.obbScratch
    );
    if (obb.collided) {
      return false;
    }

    // Check distance to every active visible vehicle in PhysicsWorld / VehicleManager
    const vehicles = this.vehicleManager.vehicles;
    const minDistSq = VEHICLE_CLEARANCE_DIST_M * VEHICLE_CLEARANCE_DIST_M;
    for (let i = 0; i < vehicles.length; i++) {
      const v = vehicles[i];
      if (v.id === ignoreVehicleId) continue;
      if (!v.rig.root.visible || v.physics.getPositionY() < -10) continue;
      const dx = v.physics.getPositionX() - x;
      const dz = v.physics.getPositionZ() - z;
      if (dx * dx + dz * dz < minDistSq) {
        return false;
      }
    }

    return true;
  }

  private findNearestVisibleVehicle(
    x: number,
    z: number,
    maxDistance: number
  ): VehicleInstance | null {
    let best: VehicleInstance | null = null;
    let bestDistSq = maxDistance * maxDistance;
    const vehicles = this.vehicleManager.vehicles;
    for (let i = 0; i < vehicles.length; i++) {
      const v = vehicles[i];
      if (!v.rig.root.visible || v.physics.getPositionY() < -10) continue;
      const dx = v.physics.getPositionX() - x;
      const dz = v.physics.getPositionZ() - z;
      const dSq = dx * dx + dz * dz;
      if (dSq <= bestDistSq) {
        bestDistSq = dSq;
        best = v;
      }
    }
    return best;
  }

  private pruneDisposedManuals(): void {
    for (let i = this.manualVehicles.length - 1; i >= 0; i--) {
      if (!this.vehicleManager.vehicles.includes(this.manualVehicles[i])) {
        this.manualVehicles.splice(i, 1);
      }
    }
  }

  public dispose(): void {
    this.manualVehicles.length = 0;
  }
}
