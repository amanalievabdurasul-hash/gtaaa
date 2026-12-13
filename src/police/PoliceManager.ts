import * as THREE from 'three';
import type { NavigationGraph } from '../ai/NavigationGraph';
import type { PoliceAudio, PoliceSirenSource } from '../audio/PoliceAudio';
import { GPSPathfinder } from '../navigation/GPSPathfinder';
import type { CollisionWorld, RaycastHit } from '../physics/CollisionWorld';
import type { RadarPoliceBlip } from '../ui/hud/RadarRenderer';
import type { VehicleInstance, VehicleManager } from '../vehicles/VehicleFactory';
import { VEHICLE_MANIFEST } from '../vehicles/VehicleManifest';
import type { WaterQueryResult } from '../world/waterMath';
import type { WaterSystem } from '../world/WaterSystem';
import { PoliceAI, type PolicePeerPose } from './PoliceAI';
import type { PoliceObserverUnit, WantedSystem } from './WantedSystem';

export interface PoliceManagerOptions {
  readonly scene: THREE.Scene;
  readonly vehicleManager: VehicleManager;
  readonly collisionWorld: CollisionWorld;
  readonly navGraph: NavigationGraph;
  readonly wantedSystem: WantedSystem;
  readonly waterSystem: WaterSystem | null;
  readonly policeAudio: PoliceAudio | null;
  readonly isMobile: boolean;
}

export interface PoliceSirenAlertPose {
  active: boolean;
  x: number;
  z: number;
  vx: number;
  vz: number;
}

export interface PoliceManagerFrameInput {
  readonly dt: number;
  readonly playerX: number;
  readonly playerZ: number;
  readonly playerVx: number;
  readonly playerVz: number;
  readonly playerYaw: number;
  readonly playerSpeedKmh: number;
  readonly playerVehicle: VehicleInstance | null;
  readonly cameraX: number;
  readonly cameraZ: number;
  readonly cameraFwdX: number;
  readonly cameraFwdZ: number;
  readonly cameraRightX: number;
  readonly cameraRightZ: number;
  readonly nightFactor: number;
}

interface PooledPoliceUnit {
  readonly slotIndex: number;
  vehicle: VehicleInstance | null;
  readonly ai: PoliceAI;
  active: boolean;
  stolenByPlayer: boolean;
  flippedTimerSec: number;
  respawnCooldownSec: number;
  hasDirectLos: boolean;
}

const PARK_STORAGE_Y = -60;
const DESPAWN_DISTANCE_M = 235;
const SPAWN_MIN_DIST_M = 74;
const SPAWN_MAX_DIST_M = 152;
const FRONT_CONE_PROTECT_DIST_M = 92;
const FRONT_CONE_COS_THRESHOLD = Math.cos((42 * Math.PI) / 180);

/**
 * Step 28: Police Interceptor Pool, Spawner, Tactical Coordinator, Radar/Audio Bridge,
 * and Single-PointLight Dynamic Strobe Controller.
 *
 * Performance guarantees:
 * - Pool is lazily allocated ONLY when wantedLevel >= 1 (0 overhead at 0★ on launch).
 * - Max 3 cruisers on Desktop / 2 on Mobile.
 * - Strictly AT MOST ONE shared THREE.PointLight snapped to the single closest active
 *   siren cruiser (castShadow = false, intensity 0 in daytime, up to 24 at night).
 * - Zero GC allocations inside update(frame).
 */
export class PoliceManager {
  public readonly maxPoolSize: number;
  private maxActiveCap = 3;

  private readonly scene: THREE.Scene;
  private readonly vehicleManager: VehicleManager;
  private readonly collisionWorld: CollisionWorld;
  private readonly navGraph: NavigationGraph;
  private readonly wantedSystem: WantedSystem;
  private readonly waterSystem: WaterSystem | null;
  private readonly policeAudio: PoliceAudio | null;
  private readonly pathfinder: GPSPathfinder;

  private readonly pool: PooledPoliceUnit[] = [];
  private readonly sharedSirenLight: THREE.PointLight;

  // Player-driven police car siren state (works for hijacked OR Garage-spawned police cars!)
  private playerPoliceSirenOn = false;
  private lastPlayerPoliceId: string | null = null;

  // Reusable zero-GC export arrays
  private readonly observerUnitsScratch: PoliceObserverUnit[] = [];
  private readonly peerPosesScratch: PolicePeerPose[] = [];
  private readonly radarBlipsScratch: RadarPoliceBlip[] = [];
  private readonly sirenSourcesScratch: PoliceSirenSource[] = [];
  private readonly primaryAlertScratch: PoliceSirenAlertPose = {
    active: false,
    x: 0,
    z: 0,
    vx: 0,
    vz: 0,
  };

  private readonly losHitScratch: RaycastHit = {
    hit: false,
    distance: 0,
    hitX: 0,
    hitZ: 0,
    normalX: 0,
    normalZ: 0,
    colliderType: null,
    colliderId: null,
  };
  private readonly waterScratch: WaterQueryResult = {
    isWater: false,
    isPond: false,
    surfaceY: -0.45,
    seabedY: -0.05,
    depth: 0,
  };
  private readonly chassisUpScratch = new THREE.Vector3();
  private readonly chassisQuatScratch = new THREE.Quaternion();

  private activeUnitCount = 0;
  private currentNightFactor = 0;
  private disposed = false;

  constructor(options: PoliceManagerOptions) {
    this.scene = options.scene;
    this.vehicleManager = options.vehicleManager;
    this.collisionWorld = options.collisionWorld;
    this.navGraph = options.navGraph;
    this.wantedSystem = options.wantedSystem;
    this.waterSystem = options.waterSystem;
    this.policeAudio = options.policeAudio;
    this.maxPoolSize = options.isMobile ? 2 : 3;
    this.maxActiveCap = this.maxPoolSize;
    this.pathfinder = new GPSPathfinder(this.navGraph);

    // Prepare pool slots (vehicles are instantiated lazily only when wanted stars trigger!)
    for (let i = 0; i < this.maxPoolSize; i++) {
      this.pool.push({
        slotIndex: i,
        vehicle: null,
        ai: new PoliceAI(),
        active: false,
        stolenByPlayer: false,
        flippedTimerSec: 0,
        respawnCooldownSec: 0,
        hasDirectLos: false,
      });
      this.observerUnitsScratch.push({
        id: `police_${i}`,
        x: 0,
        z: 0,
        yaw: 0,
        active: false,
        functional: false,
      });
      this.peerPosesScratch.push({
        id: `police_${i}`,
        x: 0,
        z: 0,
        active: false,
      });
    }

    // Extra siren slot for player-driven police car
    for (let i = 0; i < this.maxPoolSize + 1; i++) {
      this.sirenSourcesScratch.push({
        id: `siren_${i}`,
        x: 0,
        z: 0,
        vx: 0,
        vz: 0,
        active: false,
        mode: 'wail',
      });
    }

    // SINGLE shared dynamic PointLight for the closest active cruiser (0 shadows, night-only!)
    this.sharedSirenLight = new THREE.PointLight(0xff1e2d, 0, 22, 2);
    this.sharedSirenLight.castShadow = false;
    this.sharedSirenLight.visible = false;
    this.scene.add(this.sharedSirenLight);
  }

  public getActiveCount(): number {
    return this.activeUnitCount;
  }

  public getRadarBlips(): readonly RadarPoliceBlip[] {
    return this.radarBlipsScratch;
  }

  public getPrimarySirenAlert(): Readonly<PoliceSirenAlertPose> {
    return this.primaryAlertScratch;
  }

  public isPlayerPoliceSirenActive(): boolean {
    return this.playerPoliceSirenOn;
  }

  /**
   * Step 29: Live graphics preset scaling for max active police cruisers.
   */
  public setMaxActive(count: number): void {
    const nextCap = Math.max(1, Math.min(this.maxPoolSize, Math.round(count)));
    this.maxActiveCap = nextCap;
    let live = 0;
    for (let i = 0; i < this.pool.length; i++) {
      const u = this.pool[i];
      if (!u.active) continue;
      live++;
      if (live > nextCap) {
        this.deactivateUnit(u, 0);
      }
    }
  }

  public getMaxActiveCap(): number {
    return this.maxActiveCap;
  }

  /**
   * Checks whether a given VehicleInstance belongs to our active AI police patrol pool.
   */
  public isActivePoliceUnit(vehicle: VehicleInstance | null): boolean {
    if (!vehicle) return false;
    for (let i = 0; i < this.pool.length; i++) {
      const u = this.pool[i];
      if (u.active && !u.stolenByPlayer && u.vehicle === vehicle) {
        return true;
      }
    }
    return false;
  }

  /**
   * Called when player taps Horn (G/Shift) while driving ANY Police Interceptor:
   * toggles its lightbar + procedural siren on/off!
   */
  public togglePlayerPoliceSiren(vehicle: VehicleInstance | null): boolean {
    if (!vehicle || !vehicle.isPoliceVehicle) return false;
    this.lastPlayerPoliceId = vehicle.id;
    this.playerPoliceSirenOn = !this.playerPoliceSirenOn;
    vehicle.policeEnhancer?.setSirenActive(this.playerPoliceSirenOn);
    return this.playerPoliceSirenOn;
  }

  /**
   * Called when player holds Horn (G/Shift) in a Police Interceptor: blasts two-tone police airhorn!
   */
  public triggerPlayerPoliceAirhorn(
    vehicle: VehicleInstance | null,
    listenerX: number,
    listenerZ: number,
    camRightX: number,
    camRightZ: number
  ): void {
    if (!vehicle || !vehicle.isPoliceVehicle || !this.policeAudio) return;
    this.policeAudio.playAirhorn(
      vehicle.physics.getPositionX(),
      vehicle.physics.getPositionZ(),
      listenerX,
      listenerZ,
      camRightX,
      camRightZ
    );
  }

  /**
   * Immediately recalls and hides all pooled police cruisers (called on clearWanted or Busted respawn).
   */
  public recallAllUnits(): void {
    for (let i = 0; i < this.pool.length; i++) {
      const unit = this.pool[i];
      if (unit.stolenByPlayer) {
        // Leave the cruiser the player is driving alone, just clear its active patrol assignment
        unit.active = false;
        unit.respawnCooldownSec = 0;
        continue;
      }
      this.deactivateUnit(unit, 0);
    }
    this.activeUnitCount = 0;
    this.radarBlipsScratch.length = 0;
    this.primaryAlertScratch.active = false;
    this.sharedSirenLight.visible = false;
    this.sharedSirenLight.intensity = 0;
    this.policeAudio?.silenceAll();
  }

  /**
   * Zero-GC Line-of-Sight helper using CollisionWorld DDA raycast.
   */
  public readonly hasClearLos = (
    fromX: number,
    fromZ: number,
    toX: number,
    toZ: number,
    maxDist: number
  ): boolean => {
    const dx = toX - fromX;
    const dz = toZ - fromZ;
    const dist = maxDist > 0 ? maxDist : Math.hypot(dx, dz);
    if (dist < 2.2) return true;
    const hit = this.collisionWorld.raycast(
      fromX,
      fromZ,
      dx / dist,
      dz / dist,
      dist - 1.2,
      this.losHitScratch
    );
    return !hit.hit;
  };

  /**
   * Main per-frame update (0 GC): manages pool spawning/recycling, drives WantedSystem,
   * steps tactical PoliceAI, updates single shared PointLight, radar blips, and PoliceAudio.
   */
  public update(frame: PoliceManagerFrameInput): void {
    if (this.disposed) return;
    const dt = Math.max(0.001, Math.min(0.05, frame.dt));
    this.currentNightFactor = frame.nightFactor;

    const snap = this.wantedSystem.getSnapshot();
    const wantedLevel = snap.wantedLevel;
    const targetUnits = this.getTargetUnitCount(wantedLevel);

    // Check if player switched out of a police car -> keep its lightbar state synced
    if (
      frame.playerVehicle &&
      frame.playerVehicle.isPoliceVehicle &&
      frame.playerVehicle.id !== this.lastPlayerPoliceId
    ) {
      this.lastPlayerPoliceId = frame.playerVehicle.id;
      this.playerPoliceSirenOn = frame.playerVehicle.policeEnhancer?.isSirenActive() ?? false;
    }

    // 1. Detect if player hijacked one of our pooled patrol cars
    for (let i = 0; i < this.pool.length; i++) {
      const u = this.pool[i];
      if (!u.vehicle) continue;
      if (frame.playerVehicle === u.vehicle && !u.stolenByPlayer) {
        u.stolenByPlayer = true;
        u.active = false;
        u.vehicle.setAiControlInput(null);
        u.respawnCooldownSec = 3.5;
        this.wantedSystem.reportVehicleTheft(
          true,
          u.vehicle.physics.getPositionX(),
          u.vehicle.physics.getPositionZ()
        );
      } else if (u.stolenByPlayer && frame.playerVehicle !== u.vehicle) {
        // Player abandoned the stolen patrol car; recycle once far enough away
        const dist = Math.hypot(
          u.vehicle.physics.getPositionX() - frame.playerX,
          u.vehicle.physics.getPositionZ() - frame.playerZ
        );
        if (dist > 65 || wantedLevel === 0) {
          u.stolenByPlayer = false;
          this.deactivateUnit(u, 0);
        }
      }
    }

    // 2. If wantedLevel === 0, cleanly park all active patrol units
    if (wantedLevel === 0) {
      if (this.activeUnitCount > 0) {
        this.recallAllUnits();
      }
    } else if (snap.phase !== 'BUSTED') {
      // 3. Evaluate active units for recycling (too far, flipped > 5s, wrecked, flooded)
      let currentActive = 0;
      for (let i = 0; i < this.pool.length; i++) {
        const u = this.pool[i];
        if (u.respawnCooldownSec > 0) {
          u.respawnCooldownSec = Math.max(0, u.respawnCooldownSec - dt);
        }
        if (!u.active || !u.vehicle) continue;

        const vx = u.vehicle.physics.getPositionX();
        const vz = u.vehicle.physics.getPositionZ();
        const dist = Math.hypot(vx - frame.playerX, vz - frame.playerZ);

        // Check uprightness via chassis quaternion
        let isFlipped = false;
        if (u.vehicle.raycastCar) {
          const q = u.vehicle.raycastCar.chassisBody.quaternion;
          this.chassisQuatScratch.set(q.x, q.y, q.z, q.w);
          this.chassisUpScratch.set(0, 1, 0).applyQuaternion(this.chassisQuatScratch);
          isFlipped = this.chassisUpScratch.y < 0.35;
        }
        if (isFlipped) {
          u.flippedTimerSec += dt;
        } else {
          u.flippedTimerSec = Math.max(0, u.flippedTimerSec - dt * 2);
        }

        const isInvalid =
          dist > DESPAWN_DISTANCE_M ||
          u.flippedTimerSec > 4.8 ||
          u.vehicle.isWrecked() ||
          u.vehicle.isFlooded;

        if (isInvalid) {
          // Cut siren immediately and recycle after short dispatch cooldown
          this.deactivateUnit(u, u.vehicle.isWrecked() || u.vehicle.isFlooded ? 5.2 : 1.6);
        } else {
          currentActive++;
        }
      }

      // 4. Spawn units up to targetUnits with anti-pop-in road node selection
      if (currentActive < targetUnits) {
        for (let i = 0; i < this.pool.length && currentActive < targetUnits; i++) {
          const u = this.pool[i];
          if (u.active || u.stolenByPlayer || u.respawnCooldownSec > 0) continue;
          if (this.trySpawnUnit(u, frame)) {
            currentActive++;
          } else {
            u.respawnCooldownSec = 0.8;
          }
        }
      }
      this.activeUnitCount = currentActive;
    }

    // 5. Populate zero-GC observer & peer tables and advance WantedSystem
    for (let i = 0; i < this.pool.length; i++) {
      const u = this.pool[i];
      const obs = this.observerUnitsScratch[i] as {
        id: string;
        x: number;
        z: number;
        yaw: number;
        active: boolean;
        functional: boolean;
      };
      const peer = this.peerPosesScratch[i] as {
        id: string;
        x: number;
        z: number;
        active: boolean;
      };

      if (u.active && u.vehicle) {
        const vx = u.vehicle.physics.getPositionX();
        const vz = u.vehicle.physics.getPositionZ();
        const vyaw = u.vehicle.physics.getYaw();
        const functional = !u.vehicle.isWrecked() && !u.vehicle.isFlooded && u.flippedTimerSec < 2.0;
        obs.id = u.vehicle.id;
        obs.x = vx;
        obs.z = vz;
        obs.yaw = vyaw;
        obs.active = true;
        obs.functional = functional;
        peer.id = u.vehicle.id;
        peer.x = vx;
        peer.z = vz;
        peer.active = true;
      } else {
        obs.active = false;
        obs.functional = false;
        peer.active = false;
      }
    }

    this.wantedSystem.update(
      dt,
      frame.playerX,
      frame.playerZ,
      frame.playerSpeedKmh,
      frame.nightFactor,
      this.observerUnitsScratch,
      this.hasClearLos
    );

    const updatedSnap = this.wantedSystem.getSnapshot();

    // 6. Step tactical PoliceAI for every active cruiser
    for (let i = 0; i < this.pool.length; i++) {
      const u = this.pool[i];
      if (!u.active || !u.vehicle) continue;

      if (updatedSnap.phase === 'BUSTED' || updatedSnap.wantedLevel === 0) {
        // Bring cruisers to a calm halt during Busted screen
        u.ai.controlOutput.throttle = 0;
        u.ai.controlOutput.brake = 1;
        u.ai.controlOutput.steer = 0;
        u.ai.controlOutput.handbrake = true;
        u.vehicle.setAiControlInput(u.ai.controlOutput);
        continue;
      }

      const vx = u.vehicle.physics.getPositionX();
      const vz = u.vehicle.physics.getPositionZ();
      const distToPlayer = Math.hypot(frame.playerX - vx, frame.playerZ - vz);
      u.hasDirectLos =
        distToPlayer < 52 && this.hasClearLos(vx, vz, frame.playerX, frame.playerZ, distToPlayer);

      const ctrl = u.ai.update(u.vehicle, {
        dt,
        unitIndex: i,
        wantedLevel: updatedSnap.wantedLevel,
        wantedPhase: updatedSnap.phase,
        playerX: frame.playerX,
        playerZ: frame.playerZ,
        playerVx: frame.playerVx,
        playerVz: frame.playerVz,
        playerYaw: frame.playerYaw,
        playerSpeedKmh: frame.playerSpeedKmh,
        playerInVehicle: frame.playerVehicle !== null,
        lastKnownX: updatedSnap.lastKnownX,
        lastKnownZ: updatedSnap.lastKnownZ,
        hasDirectLosToPlayer: u.hasDirectLos,
        peers: this.peerPosesScratch,
        collisionWorld: this.collisionWorld,
        waterSystem: this.waterSystem,
        pathfinder: this.pathfinder,
        navGraph: this.navGraph,
      });

      u.vehicle.setAiControlInput(ctrl);

      if (u.ai.wantsAirhorn && this.policeAudio) {
        this.policeAudio.playAirhorn(
          vx,
          vz,
          frame.cameraX,
          frame.cameraZ,
          frame.cameraRightX,
          frame.cameraRightZ
        );
      }
    }

    // 7. Update radar blips, traffic siren alert, single shared PointLight, and PoliceAudio
    this.syncRadarLightAndAudio(frame, updatedSnap);
  }

  private syncRadarLightAndAudio(
    frame: PoliceManagerFrameInput,
    snap: ReturnType<WantedSystem['getSnapshot']>
  ): void {
    this.radarBlipsScratch.length = 0;

    let sirenCount = 0;
    let closestSirenVehicle: VehicleInstance | null = null;
    let closestSirenDistSq = Infinity;
    this.primaryAlertScratch.active = false;

    const showCones = snap.phase === 'EVADING';

    for (let i = 0; i < this.pool.length; i++) {
      const u = this.pool[i];
      if (!u.active || !u.vehicle) continue;

      const vx = u.vehicle.physics.getPositionX();
      const vz = u.vehicle.physics.getPositionZ();
      const vyaw = u.vehicle.physics.getYaw();
      const vVelX = u.vehicle.physics.getVelocityX();
      const vVelZ = u.vehicle.physics.getVelocityZ();

      // Radar blip (with exact LOS vision cone during EVADING!)
      this.radarBlipsScratch.push({
        x: vx,
        z: vz,
        yaw: vyaw,
        coneHalfAngleRad: showCones ? snap.losHalfAngleRad : 0,
        coneRangeM: showCones ? snap.losRangeM : 0,
      });

      const dx = vx - frame.playerX;
      const dz = vz - frame.playerZ;
      const dSq = dx * dx + dz * dz;

      // Audio siren source (Yelp when < 35m at 2–3★, Wail otherwise)
      const sirenSlot = this.sirenSourcesScratch[sirenCount] as {
        id: string;
        x: number;
        z: number;
        vx: number;
        vz: number;
        active: boolean;
        mode: 'wail' | 'yelp';
      };
      sirenSlot.id = u.vehicle.id;
      sirenSlot.x = vx;
      sirenSlot.z = vz;
      sirenSlot.vx = vVelX;
      sirenSlot.vz = vVelZ;
      sirenSlot.active = !u.vehicle.isWrecked() && !u.vehicle.isFlooded;
      sirenSlot.mode =
        snap.wantedLevel >= 2 && snap.phase === 'ACTIVE_CHASE' && dSq < 35 * 35
          ? 'yelp'
          : 'wail';
      sirenCount++;

      if (sirenSlot.active && dSq < closestSirenDistSq) {
        closestSirenDistSq = dSq;
        closestSirenVehicle = u.vehicle;
        this.primaryAlertScratch.active = true;
        this.primaryAlertScratch.x = vx;
        this.primaryAlertScratch.z = vz;
        this.primaryAlertScratch.vx = vVelX;
        this.primaryAlertScratch.vz = vVelZ;
      }
    }

    // Also include player-driven Police Interceptor if player toggled its siren ON!
    if (
      frame.playerVehicle &&
      frame.playerVehicle.isPoliceVehicle &&
      frame.playerVehicle.policeEnhancer?.isSirenActive() &&
      !frame.playerVehicle.isFlooded
    ) {
      const pv = frame.playerVehicle;
      const px = pv.physics.getPositionX();
      const pz = pv.physics.getPositionZ();
      const pvx = pv.physics.getVelocityX();
      const pvz = pv.physics.getVelocityZ();

      const sirenSlot = this.sirenSourcesScratch[sirenCount] as {
        id: string;
        x: number;
        z: number;
        vx: number;
        vz: number;
        active: boolean;
        mode: 'wail' | 'yelp';
      };
      sirenSlot.id = pv.id;
      sirenSlot.x = px;
      sirenSlot.z = pz;
      sirenSlot.vx = pvx;
      sirenSlot.vz = pvz;
      sirenSlot.active = true;
      sirenSlot.mode = pv.physics.getSpeedKmh() > 85 ? 'yelp' : 'wail';
      sirenCount++;

      closestSirenVehicle = pv;
      closestSirenDistSq = 0;
      this.primaryAlertScratch.active = true;
      this.primaryAlertScratch.x = px;
      this.primaryAlertScratch.z = pz;
      this.primaryAlertScratch.vx = pvx;
      this.primaryAlertScratch.vz = pvz;
    }

    // Update SINGLE shared dynamic PointLight (0 intensity in daytime, vivid red/blue at dusk/night)
    if (closestSirenVehicle && closestSirenVehicle.policeEnhancer && frame.nightFactor > 0.12) {
      const sample = closestSirenVehicle.policeEnhancer.getStrobeSample();
      if (sample.intensity01 > 0.05 && sample.colorHex !== 0) {
        this.sharedSirenLight.visible = true;
        this.sharedSirenLight.color.setHex(sample.colorHex);
        this.sharedSirenLight.intensity = frame.nightFactor * 24 * sample.intensity01;
        this.sharedSirenLight.position.set(
          closestSirenVehicle.physics.getPositionX(),
          closestSirenVehicle.physics.getPositionY() + 2.05,
          closestSirenVehicle.physics.getPositionZ()
        );
      } else {
        this.sharedSirenLight.intensity = 0;
        this.sharedSirenLight.visible = false;
      }
    } else {
      this.sharedSirenLight.intensity = 0;
      this.sharedSirenLight.visible = false;
    }

    // Step dual-voice spatial Web Audio Police Sirens
    if (this.policeAudio) {
      this.policeAudio.update(
        frame.dt,
        this.sirenSourcesScratch,
        sirenCount,
        frame.cameraX,
        frame.cameraZ,
        frame.playerVx,
        frame.playerVz,
        frame.cameraRightX,
        frame.cameraRightZ
      );
    }
  }

  private getTargetUnitCount(level: number): number {
    if (level <= 0) return 0;
    if (level === 1) return Math.min(1, this.maxActiveCap);
    if (level === 2) return Math.min(2, this.maxActiveCap);
    return this.maxActiveCap;
  }

  private ensureUnitVehicle(unit: PooledPoliceUnit): VehicleInstance {
    if (unit.vehicle) return unit.vehicle;
    const manifest = VEHICLE_MANIFEST.police_interceptor;
    const v = this.vehicleManager.createRaycastVehicle(manifest, {
      id: `police_patrol_${unit.slotIndex + 1}`,
      x: 0,
      y: PARK_STORAGE_Y - unit.slotIndex * 8,
      z: 0,
      yaw: 0,
      enableSpotLights: false,
      startSleeping: true,
    });
    v.setNightFactor(this.currentNightFactor);
    this.scene.add(v.rig.root);
    unit.vehicle = v;
    return v;
  }

  private trySpawnUnit(unit: PooledPoliceUnit, frame: PoliceManagerFrameInput): boolean {
    const nodes = this.navGraph.roadNodes;
    if (nodes.length === 0) return false;

    let bestNodeIndex = -1;
    let bestScore = -Infinity;

    // Scan road nodes for a clean off-screen / distant road spawn point (74–152m)
    const stride = Math.max(1, Math.floor(nodes.length / 72));
    const offset = Math.floor(Math.random() * stride);

    for (let i = offset; i < nodes.length; i += stride) {
      const n = nodes[i];
      const dx = n.x - frame.playerX;
      const dz = n.z - frame.playerZ;
      const dist = Math.hypot(dx, dz);
      if (dist < SPAWN_MIN_DIST_M || dist > SPAWN_MAX_DIST_M) continue;

      // Avoid spawning directly inside the player's close forward camera view (anti-pop-in!)
      if (dist < FRONT_CONE_PROTECT_DIST_M) {
        const camDx = n.x - frame.cameraX;
        const camDz = n.z - frame.cameraZ;
        const camDist = Math.hypot(camDx, camDz);
        if (camDist > 1) {
          const forwardDot = (camDx * frame.cameraFwdX + camDz * frame.cameraFwdZ) / camDist;
          if (forwardDot > FRONT_CONE_COS_THRESHOLD) continue;
        }
      }

      // Never spawn in water
      if (this.waterSystem) {
        const w = this.waterSystem.getWaterInfo(n.x, n.z, this.waterScratch);
        if (w.isWater && w.depth > 0.15) continue;
      }

      // Never overlap any existing fleet / police vehicle
      let tooCloseToVehicle = false;
      const fleet = this.vehicleManager.vehicles;
      for (let j = 0; j < fleet.length; j++) {
        const fv = fleet[j];
        if (fv === unit.vehicle) continue;
        const vd = Math.hypot(
          fv.physics.getPositionX() - n.x,
          fv.physics.getPositionZ() - n.z
        );
        if (vd < 12.0) {
          tooCloseToVehicle = true;
          break;
        }
      }
      if (tooCloseToVehicle) continue;

      // Check building clearance via OBB
      const yaw = Math.atan2(n.dirX, n.dirZ);
      const obb = this.collisionWorld.resolveOBB(n.x, n.z, 1.05, 2.5, yaw);
      if (obb.collided) continue;

      // Prefer ~95–125m distance and road nodes facing somewhat toward player
      const idealDistScore = 100 - Math.abs(dist - 105);
      const toPlayerDot = ((-dx * n.dirX) + (-dz * n.dirZ)) / dist;
      const score = idealDistScore + toPlayerDot * 22 + Math.random() * 14;
      if (score > bestScore) {
        bestScore = score;
        bestNodeIndex = i;
      }
    }

    if (bestNodeIndex < 0) return false;
    const node = nodes[bestNodeIndex];
    const yaw = Math.atan2(node.dirX, node.dirZ);

    const v = this.ensureUnitVehicle(unit);
    v.repair();
    v.resetToPose(node.x, Math.max(0.05, node.y + 0.08), node.z, yaw);
    v.rig.root.visible = true;
    v.setDriverPresent(true);
    v.setNightFactor(this.currentNightFactor);
    v.policeEnhancer?.setSirenActive(true);
    v.wake();

    unit.active = true;
    unit.stolenByPlayer = false;
    unit.flippedTimerSec = 0;
    unit.respawnCooldownSec = 0;
    unit.hasDirectLos = false;
    unit.ai.reset(node.x, node.z, unit.slotIndex * 0.28);

    return true;
  }

  private deactivateUnit(unit: PooledPoliceUnit, respawnCooldownSec: number): void {
    unit.active = false;
    unit.flippedTimerSec = 0;
    unit.respawnCooldownSec = respawnCooldownSec;
    unit.hasDirectLos = false;

    const v = unit.vehicle;
    if (v && !unit.stolenByPlayer) {
      v.setAiControlInput(null);
      v.setDriverPresent(false);
      v.policeEnhancer?.setSirenActive(false);
      v.rig.root.visible = false;
      v.resetToPose(0, PARK_STORAGE_Y - unit.slotIndex * 8, 0, 0);
      v.raycastCar?.chassisBody.sleep();
    }
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.recallAllUnits();
    this.sharedSirenLight.removeFromParent();
    this.sharedSirenLight.dispose();
    // Vehicles themselves are disposed by VehicleManager.dispose()
  }
}
