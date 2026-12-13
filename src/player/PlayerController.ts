import { dampAngleRad, wrapAngleRad } from '../camera/cameraMath';
import type { InputManager } from '../engine/InputManager';
import type {
  CollisionResolution,
  CollisionWorld,
  GroundHeightResult,
  GroundSurfaceType,
} from '../physics/CollisionWorld';
import { evaluateVehicleProfileHeight } from '../physics/vehicleCollisionMath';
import type { WaterQueryResult } from '../world/waterMath';
import type { WaterSystem } from '../world/WaterSystem';
import type { WaterVFX } from '../world/WaterVFX';
import type { PlayerModel } from './PlayerModel';
import {
  type CircleVsOBBResult,
  type DynamicVehicleObstacle,
  PLAYER_ACCEL_AIR,
  PLAYER_ACCEL_GROUND,
  PLAYER_DECEL_GROUND,
  PLAYER_GRAVITY,
  PLAYER_JUMP_VELOCITY,
  PLAYER_MAX_STEP_UP,
  PLAYER_RADIUS,
  PLAYER_SPRINT_SPEED,
  PLAYER_SWIM_ACCEL,
  PLAYER_SWIM_CHEST_OFFSET,
  PLAYER_SWIM_DECEL,
  PLAYER_SWIM_ENTER_DEPTH,
  PLAYER_SWIM_EXIT_DEPTH,
  PLAYER_SWIM_SPEED,
  PLAYER_SWIM_SPRINT_SPEED,
  PLAYER_TURN_RATE_RAD,
  PLAYER_WADE_MIN_DEPTH,
  PLAYER_WALK_SPEED,
  type PlayerMoveVector,
  type PlayerSwimMode,
  computeCameraRelativeMove,
  computeSwimBuoyancyStep,
  computeWadingSpeedFactor,
  resolveCircleVsOBB,
} from './playerMath';

/**
 * 3rd-person On-Foot GTA Character Controller.
 * Handles camera-relative WASD/joystick locomotion, Shift sprint, Space jump, gravity,
 * seamless wading in shallows, pier dive plunges, wave-synced breaststroke & freestyle swimming,
 * low-ledge / seawall / pond-rim vaulting out of water, static & dynamic vehicle OBB collisions,
 * scripted door boarding approach, and high-speed GTA bail-out tumble.
 * Strictly ZERO heap allocations inside update(dt).
 */
export interface PedestrianPushTarget {
  slotIndex?: number;
  x: number;
  z: number;
  radius: number;
  active: boolean;
}

export class PlayerController {
  private readonly model: PlayerModel;
  private readonly collisionWorld: CollisionWorld;
  private waterSystem: WaterSystem | null = null;
  private waterVFX: WaterVFX | null = null;
  private pedestrianQueryFn:
    | ((x: number, z: number, radius: number, out: PedestrianPushTarget[]) => number)
    | null = null;
  private onPedestrianShoveCallback:
    | ((slotIndex: number, playerX: number, playerZ: number, playerVx: number, playerVz: number) => void)
    | null = null;
  private readonly pedScratch: PedestrianPushTarget[] = [];

  private x = 0;
  private y = 0;
  private z = 0;
  private yaw = 0;
  private vx = 0;
  private vy = 0;
  private vz = 0;
  private isGrounded = true;
  private isSprinting = false;
  private isSwimming = false;
  private waterDepth = 0;
  private wasInWater = false;
  private wadeSplashCooldown = 0;
  private swimRippleCooldown = 0;
  private swimSplashCooldown = 0;
  private bailOutTimer = 0;
  private currentSurface: GroundSurfaceType = 'road';
  private lastSafeX = 0;
  private lastSafeZ = 0;

  // Scratch buffers (0 GC)
  private readonly moveScratch: PlayerMoveVector = { x: 0, z: 0, magnitude: 0 };
  private readonly circleScratch: CollisionResolution = {
    collided: false,
    pushX: 0,
    pushZ: 0,
    normalX: 0,
    normalZ: 0,
    colliderType: null,
  };
  private readonly obbScratch: CircleVsOBBResult = {
    collided: false,
    pushX: 0,
    pushZ: 0,
    normalX: 0,
    normalZ: 0,
  };
  private readonly groundScratch: GroundHeightResult = {
    height: 0,
    surface: 'road',
  };
  private readonly aheadGroundScratch: GroundHeightResult = {
    height: 0,
    surface: 'road',
  };
  private readonly waterQueryScratch: WaterQueryResult = {
    isWater: false,
    isPond: false,
    surfaceY: -0.45,
    seabedY: -0.05,
    depth: 0,
  };
  private readonly swimBuoyancyScratch: { y: number; vy: number } = { y: 0, vy: 0 };

  constructor(
    model: PlayerModel,
    collisionWorld: CollisionWorld,
    waterSystem: WaterSystem | null = null,
    waterVFX: WaterVFX | null = null
  ) {
    this.model = model;
    this.collisionWorld = collisionWorld;
    this.waterSystem = waterSystem;
    this.waterVFX = waterVFX;
  }

  public setWaterSystems(waterSystem: WaterSystem | null, waterVFX: WaterVFX | null): void {
    this.waterSystem = waterSystem;
    this.waterVFX = waterVFX;
  }

  public setPedestrianQuery(
    queryFn: ((x: number, z: number, radius: number, out: PedestrianPushTarget[]) => number) | null
  ): void {
    this.pedestrianQueryFn = queryFn;
  }

  public setOnPedestrianShoveCallback(
    cb:
      | ((
          slotIndex: number,
          playerX: number,
          playerZ: number,
          playerVx: number,
          playerVz: number
        ) => void)
      | null
  ): void {
    this.onPedestrianShoveCallback = cb;
  }

  public getPositionX(): number {
    return this.x;
  }

  public getPositionY(): number {
    return this.y;
  }

  public getPositionZ(): number {
    return this.z;
  }

  public getYaw(): number {
    return this.yaw;
  }

  public getSpeedMs(): number {
    return Math.hypot(this.vx, this.vz);
  }

  public getVelocityX(): number {
    return this.vx;
  }

  public getVelocityY(): number {
    return this.vy;
  }

  public getVelocityZ(): number {
    return this.vz;
  }

  public getIsGrounded(): boolean {
    return this.isGrounded;
  }

  public getIsSprinting(): boolean {
    return this.isSprinting;
  }

  public getIsSwimming(): boolean {
    return this.isSwimming;
  }

  public getWaterDepth(): number {
    return this.waterDepth;
  }

  public getSurface(): GroundSurfaceType {
    return this.currentSurface;
  }

  public isBailingOut(): boolean {
    return this.bailOutTimer > 0;
  }

  public setPose(x: number, y: number, z: number, yaw: number): void {
    this.x = x;
    this.y = y;
    this.z = z;
    this.yaw = wrapAngleRad(yaw);
    this.vx = 0;
    this.vy = 0;
    this.vz = 0;
    this.isGrounded = true;
    this.isSprinting = false;
    this.isSwimming = false;
    this.waterDepth = 0;
    this.wasInWater = false;
    this.bailOutTimer = 0;

    const g = this.collisionWorld.getGroundHeight(x, z, this.groundScratch);
    this.currentSurface = g.surface;
    if (
      g.surface !== 'water' &&
      g.surface !== 'water_shallow' &&
      g.surface !== 'water_deep'
    ) {
      this.lastSafeX = x;
      this.lastSafeZ = z;
    }
    if (this.waterSystem) {
      const wi = this.waterSystem.getWaterInfo(x, z, this.waterQueryScratch);
      const onPierAbove = g.surface === 'pier' && y >= g.height - 0.35;
      if (!onPierAbove && wi.isWater && wi.depth >= PLAYER_SWIM_ENTER_DEPTH) {
        this.isSwimming = true;
        this.isGrounded = false;
        this.wasInWater = true;
        this.waterDepth = wi.depth;
        this.y = Math.max(wi.seabedY + 0.08, wi.surfaceY - PLAYER_SWIM_CHEST_OFFSET);
      }
    }
    this.syncModelTransform();
  }

  /**
   * Transitions player straight into swimming (e.g., exiting a flooded/submerged vehicle in ocean/pond).
   */
  public enterSwimmingAt(
    x: number,
    y: number,
    z: number,
    yaw: number,
    plungeVy = -1.6
  ): void {
    this.x = x;
    this.z = z;
    this.yaw = wrapAngleRad(yaw);
    this.vx = 0;
    this.vz = 0;
    this.vy = plungeVy;
    this.isGrounded = false;
    this.isSprinting = false;
    this.isSwimming = true;
    this.wasInWater = true;
    this.bailOutTimer = 0;

    const g = this.collisionWorld.getGroundHeight(x, z, this.groundScratch);
    this.currentSurface = g.surface;
    if (this.waterSystem) {
      const wi = this.waterSystem.getWaterInfo(x, z, this.waterQueryScratch);
      this.waterDepth = wi.depth;
      const clampedY = Math.max(wi.seabedY + 0.1, Math.min(y, wi.surfaceY - PLAYER_SWIM_CHEST_OFFSET + 0.15));
      this.y = clampedY;
      this.waterVFX?.spawnPlayerSplash(x, wi.surfaceY, z, 0.95);
      this.waterVFX?.spawnRipple(x, wi.surfaceY, z, 1.05);
    } else {
      this.y = y;
    }
    this.syncModelTransform();
  }

  /**
   * Starts a classic GTA high-speed bail-out slide/tumble (~0.65s) when jumping out of a moving car.
   */
  public startBailOut(
    x: number,
    y: number,
    z: number,
    yaw: number,
    vx: number,
    vz: number
  ): void {
    this.x = x;
    this.y = y + 0.16;
    this.z = z;
    this.yaw = wrapAngleRad(yaw);
    this.vx = vx;
    this.vy = 2.35;
    this.vz = vz;
    this.isGrounded = false;
    this.isSprinting = false;
    this.isSwimming = false;
    this.bailOutTimer = 0.65;
    this.syncModelTransform();
  }

  /**
   * Keeps the character cleanly grounded (or treading in water) during the ~0.35s calm EXITING phase.
   */
  public stepCalmExitSettle(dt: number): void {
    if (dt <= 0) return;
    if (this.isSwimming && this.waterSystem) {
      const wi = this.waterSystem.getWaterInfo(this.x, this.z, this.waterQueryScratch);
      const step = computeSwimBuoyancyStep(
        this.y,
        this.vy,
        wi.surfaceY,
        wi.seabedY,
        dt,
        this.swimBuoyancyScratch
      );
      this.y = step.y;
      this.vy = step.vy;
      this.vx = 0;
      this.vz = 0;
      this.syncModelTransform();
      this.model.updateSwimAnimation(dt, 'swim_idle', 0);
      return;
    }

    const ground = this.collisionWorld.getGroundHeight(this.x, this.z, this.groundScratch);
    this.currentSurface = ground.surface;
    if (this.y < ground.height) {
      this.y = ground.height;
    }
    this.vx = 0;
    this.vy = 0;
    this.vz = 0;
    this.isGrounded = true;
    this.syncModelTransform();
    this.model.updateAnimation(dt, 0, false, true, 0, false);
  }

  /**
   * Smoothly walks the character toward the vehicle door target during ENTERING state.
   * Returns remaining 2D distance (meters) to the target point.
   */
  public stepScriptedApproach(
    dt: number,
    targetX: number,
    targetZ: number,
    faceYaw: number,
    speed: number
  ): number {
    const dx = targetX - this.x;
    const dz = targetZ - this.z;
    const dist = Math.hypot(dx, dz);

    if (dist > 1e-4 && dt > 0) {
      const step = Math.min(dist, speed * dt);
      this.x += (dx / dist) * step;
      this.z += (dz / dist) * step;
      const moveYaw = Math.atan2(dx, dz);
      this.yaw = dampAngleRad(this.yaw, moveYaw, 16, dt);
    } else if (dt > 0) {
      this.yaw = dampAngleRad(this.yaw, faceYaw, 16, dt);
    }

    const ground = this.collisionWorld.getGroundHeight(this.x, this.z, this.groundScratch);
    this.y = ground.height;
    this.currentSurface = ground.surface;
    this.vx = 0;
    this.vy = 0;
    this.vz = 0;
    this.isGrounded = true;
    this.isSwimming = false;
    this.syncModelTransform();
    this.model.updateAnimation(dt, dist > 0.12 ? 0.85 : 0.15, false, true, 0, false);

    return Math.hypot(targetX - this.x, targetZ - this.z);
  }

  /**
   * Advances on-foot locomotion, wading, pier diving, wave-synced swimming, ledge mantling,
   * static & dynamic vehicle collisions, and procedural animation.
   */
  public update(
    dt: number,
    input: InputManager,
    cameraYaw: number,
    vehicleObstacles: readonly DynamicVehicleObstacle[]
  ): void {
    if (dt <= 0) return;

    this.wadeSplashCooldown = Math.max(0, this.wadeSplashCooldown - dt);
    this.swimRippleCooldown = Math.max(0, this.swimRippleCooldown - dt);
    this.swimSplashCooldown = Math.max(0, this.swimSplashCooldown - dt);

    const isBailing = this.bailOutTimer > 0;
    const preGround = this.collisionWorld.getGroundHeight(this.x, this.z, this.groundScratch);
    const preWater = this.waterSystem
      ? this.waterSystem.getWaterInfo(this.x, this.z, this.waterQueryScratch)
      : null;
    const preOnPier = preGround.surface === 'pier' && this.y >= preGround.height - 0.35;
    const preDepth = preWater && preWater.isWater && !preOnPier ? preWater.depth : 0;

    if (isBailing) {
      this.bailOutTimer = Math.max(0, this.bailOutTimer - dt);
      const drag = Math.exp(-3.4 * dt);
      this.vx *= drag;
      this.vz *= drag;
      this.isSprinting = false;
    } else if (this.isSwimming) {
      // Swimming horizontal movement (breaststroke 2.6 m/s or sprint freestyle crawl 4.5 m/s)
      computeCameraRelativeMove(input.moveX, input.moveY, cameraYaw, this.moveScratch);
      const hasMove = this.moveScratch.magnitude > 0.05;
      this.isSprinting = hasMove && input.boost;
      const maxSwim = this.isSprinting ? PLAYER_SWIM_SPRINT_SPEED : PLAYER_SWIM_SPEED;
      const targetSpeed = maxSwim * this.moveScratch.magnitude;
      const targetVx = hasMove ? (this.moveScratch.x / this.moveScratch.magnitude) * targetSpeed : 0;
      const targetVz = hasMove ? (this.moveScratch.z / this.moveScratch.magnitude) * targetSpeed : 0;

      const rate = hasMove ? PLAYER_SWIM_ACCEL : PLAYER_SWIM_DECEL;
      const blend = 1 - Math.exp(-rate * dt);
      this.vx += (targetVx - this.vx) * blend;
      this.vz += (targetVz - this.vz) * blend;

      if (!hasMove && Math.hypot(this.vx, this.vz) < 0.04) {
        this.vx = 0;
        this.vz = 0;
      }

      if (hasMove) {
        const desiredYaw = Math.atan2(this.moveScratch.x, this.moveScratch.z);
        this.yaw = dampAngleRad(this.yaw, desiredYaw, PLAYER_TURN_RATE_RAD * 0.62, dt);
      }

      // Jump while swimming: vault/mantle onto nearby low seawall, pond rim, or pier edge!
      if (input.consumeActionPress('jump')) {
        const sinY = Math.sin(this.yaw);
        const cosY = Math.cos(this.yaw);
        const probeX = this.x + sinY * 1.15;
        const probeZ = this.z + cosY * 1.15;
        const ahead = this.collisionWorld.getGroundHeight(probeX, probeZ, this.aheadGroundScratch);
        const surfaceRef = preWater ? preWater.surfaceY : -0.45;
        const isDryLedge =
          ahead.surface !== 'water_deep' &&
          ahead.surface !== 'water' &&
          ahead.height > this.y + 0.35 &&
          ahead.height <= surfaceRef + 2.35;

        if (isDryLedge) {
          this.x = probeX;
          this.z = probeZ;
          this.y = ahead.height + 0.08;
          this.vy = 2.6;
          this.vx = sinY * 2.2;
          this.vz = cosY * 2.2;
          this.isSwimming = false;
          this.isGrounded = false;
          if (preWater) {
            this.waterVFX?.spawnPlayerSplash(this.x, preWater.surfaceY, this.z, 0.75);
          }
        } else {
          // Small buoyant surface splash hop in open water
          this.vy = 2.2;
          if (preWater) {
            this.waterVFX?.spawnPlayerSplash(this.x, preWater.surfaceY, this.z, 0.55);
            this.waterVFX?.spawnRipple(this.x, preWater.surfaceY, this.z, 0.85);
          }
        }
      }
    } else {
      // Standard land / shallow-water wading locomotion
      computeCameraRelativeMove(input.moveX, input.moveY, cameraYaw, this.moveScratch);
      const hasMove = this.moveScratch.magnitude > 0.05;
      this.isSprinting = hasMove && input.boost;
      const wadeFactor = computeWadingSpeedFactor(preDepth);
      const baseMax = (this.isSprinting ? PLAYER_SPRINT_SPEED : PLAYER_WALK_SPEED) * wadeFactor;
      const targetSpeed = baseMax * this.moveScratch.magnitude;
      const targetVx = hasMove ? (this.moveScratch.x / this.moveScratch.magnitude) * targetSpeed : 0;
      const targetVz = hasMove ? (this.moveScratch.z / this.moveScratch.magnitude) * targetSpeed : 0;

      const accel = !this.isGrounded
        ? PLAYER_ACCEL_AIR
        : hasMove
          ? PLAYER_ACCEL_GROUND
          : PLAYER_DECEL_GROUND;
      const blend = 1 - Math.exp(-accel * dt);
      this.vx += (targetVx - this.vx) * blend;
      this.vz += (targetVz - this.vz) * blend;

      if (!hasMove && Math.hypot(this.vx, this.vz) < 0.04) {
        this.vx = 0;
        this.vz = 0;
      }

      if (hasMove) {
        const desiredYaw = Math.atan2(this.moveScratch.x, this.moveScratch.z);
        this.yaw = dampAngleRad(this.yaw, desiredYaw, PLAYER_TURN_RATE_RAD, dt);
      }

      // Jump on edge press while grounded
      if (this.isGrounded && input.consumeActionPress('jump')) {
        this.vy = PLAYER_JUMP_VELOCITY * (preDepth > 0.35 ? 0.86 : 1.0);
        this.isGrounded = false;
        if (preDepth > 0.12 && preWater) {
          this.waterVFX?.spawnPlayerSplash(this.x, preWater.surfaceY, this.z, 0.65);
          this.waterVFX?.spawnRipple(this.x, preWater.surfaceY, this.z, 0.8);
        }
      }
    }

    // Horizontal integration
    this.x += this.vx * dt;
    this.z += this.vz * dt;

    // Static building/boundary/barrier/prop circle collision (height-aware for low benches/barriers)
    const wallHit = this.collisionWorld.resolveCircle(
      this.x,
      this.z,
      PLAYER_RADIUS,
      this.circleScratch,
      this.y,
      PLAYER_MAX_STEP_UP
    );
    if (wallHit.collided) {
      this.x += wallHit.pushX;
      this.z += wallHit.pushZ;
      const vn = this.vx * wallHit.normalX + this.vz * wallHit.normalZ;
      if (vn < 0) {
        this.vx -= wallHit.normalX * vn;
        this.vz -= wallHit.normalZ * vn;
      }
    }

    const propSupportY = this.collisionWorld.getLowColliderSupportY(
      this.x,
      this.z,
      PLAYER_RADIUS,
      this.y,
      PLAYER_MAX_STEP_UP
    );

    // Dynamic vehicle OBB collisions using model-fitted stepped hood/cabin/trunk heights
    let vehicleSupportY = -Infinity;
    for (let i = 0; i < vehicleObstacles.length; i++) {
      const obs = vehicleObstacles[i];
      const hit = resolveCircleVsOBB(
        this.x,
        this.z,
        PLAYER_RADIUS,
        obs.x,
        obs.z,
        obs.yaw,
        obs.halfWidth,
        obs.halfLength,
        this.obbScratch
      );
      if (!hit.collided) continue;

      let surfaceHeight = obs.height;
      if (obs.profile) {
        const sinY = Math.sin(obs.yaw);
        const cosY = Math.cos(obs.yaw);
        const localZ = (this.x - obs.x) * sinY + (this.z - obs.z) * cosY;
        surfaceHeight = evaluateVehicleProfileHeight(localZ, obs.halfLength, obs.profile);
      }

      const roofY = obs.groundY + surfaceHeight;
      if (this.y >= roofY - PLAYER_MAX_STEP_UP) {
        if (roofY > vehicleSupportY) {
          vehicleSupportY = roofY;
        }
      } else {
        this.x += hit.pushX;
        this.z += hit.pushZ;
        const vn = this.vx * hit.normalX + this.vz * hit.normalZ;
        if (vn < 0) {
          this.vx -= hit.normalX * vn;
          this.vz -= hit.normalZ * vn;
        }
      }
    }

    // Soft elastic shoulder push against nearby pedestrians (zero hard wall snagging!)
    // Sprinting into a pedestrian triggers a Step 25 player_shove reaction!
    if (this.pedestrianQueryFn && !this.isSwimming) {
      const count = this.pedestrianQueryFn(this.x, this.z, 1.15, this.pedScratch);
      const speedSq = this.vx * this.vx + this.vz * this.vz;
      const isHardShove = this.isSprinting && speedSq > 3.2 * 3.2;
      for (let i = 0; i < count; i++) {
        const ped = this.pedScratch[i];
        if (!ped.active) continue;
        const dx = this.x - ped.x;
        const dz = this.z - ped.z;
        const minDist = PLAYER_RADIUS + ped.radius;
        const distSq = dx * dx + dz * dz;
        if (distSq > 1e-5 && distSq < minDist * minDist) {
          const dist = Math.sqrt(distSq);
          const overlap = minDist - dist;
          const nx = dx / dist;
          const nz = dz / dist;
          // Gently part shoulders (60% player, 40% pedestrian nudged on next step)
          this.x += nx * overlap * 0.6;
          this.z += nz * overlap * 0.6;
          if (isHardShove && ped.slotIndex !== undefined && this.onPedestrianShoveCallback) {
            this.onPedestrianShoveCallback(ped.slotIndex, this.x, this.z, this.vx, this.vz);
          }
        }
      }
    }

    // Ground & live water surface query (shoreline is 100% open — ZERO invisible wall!)
    const finalGround = this.collisionWorld.getGroundHeight(this.x, this.z, this.groundScratch);
    this.currentSurface = finalGround.surface;
    const supportY = Math.max(finalGround.height, propSupportY, vehicleSupportY);

    const waterInfo = this.waterSystem
      ? this.waterSystem.getWaterInfo(this.x, this.z, this.waterQueryScratch)
      : null;

    // Player is above water if supported on an elevated pier deck or dry vehicle roof above waterline
    const supportedAboveWater =
      waterInfo !== null &&
      ((finalGround.surface === 'pier' && this.y >= finalGround.height - 0.45) ||
        (vehicleSupportY > waterInfo.surfaceY - 0.35 && this.y >= vehicleSupportY - 0.45));

    const inWaterNow = waterInfo !== null && waterInfo.isWater && !supportedAboveWater;
    const activeDepth = inWaterNow ? waterInfo.depth : 0;
    this.waterDepth = activeDepth;

    // Detect airborne dive plunge from pier / jump into water!
    if (inWaterNow && !this.isSwimming && !this.wasInWater && !this.isGrounded) {
      const plungeDepth = waterInfo.surfaceY - this.y;
      if (plungeDepth >= 0.45 || this.y + PLAYER_SWIM_CHEST_OFFSET <= waterInfo.surfaceY + 0.15) {
        const impactSpeed = Math.abs(this.vy);
        if (impactSpeed > 1.8) {
          const splashStrength = Math.min(1.65, 0.55 + impactSpeed * 0.14);
          this.waterVFX?.spawnPlayerSplash(this.x, waterInfo.surfaceY, this.z, splashStrength);
          this.waterVFX?.spawnRipple(this.x, waterInfo.surfaceY, this.z, 1.0 + impactSpeed * 0.1);
        }
        if (activeDepth >= PLAYER_SWIM_ENTER_DEPTH) {
          // Preserve downward plunge momentum so player dives 1.2..1.6m underwater before floating up!
          this.isSwimming = true;
          this.isGrounded = false;
          this.bailOutTimer = 0;
          this.vy = Math.max(-5.8, Math.min(-1.8, this.vy * 0.54));
        }
      }
    }

    // Seamless transition between walking/wading and swimming
    if (inWaterNow && waterInfo) {
      if (!this.isSwimming) {
        // Walking into deepening water -> begin swimming smoothly once depth >= 1.05m and feet in water
        if (
          activeDepth >= PLAYER_SWIM_ENTER_DEPTH &&
          this.y <= waterInfo.surfaceY - PLAYER_SWIM_ENTER_DEPTH * 0.65
        ) {
          this.isSwimming = true;
          this.isGrounded = false;
          this.vy *= 0.45;
          this.waterVFX?.spawnPlayerSplash(this.x, waterInfo.surfaceY, this.z, 0.65);
          this.waterVFX?.spawnRipple(this.x, waterInfo.surfaceY, this.z, 0.9);
        }
      } else {
        // Swimming toward shore -> stand up smoothly once water depth drops below 0.85m
        if (activeDepth < PLAYER_SWIM_EXIT_DEPTH) {
          this.isSwimming = false;
          this.y = Math.max(supportY, this.y);
          this.vy = 0;
          this.isGrounded = true;
        }
      }
    } else if (this.isSwimming) {
      this.isSwimming = false;
    }

    this.wasInWater = inWaterNow && this.y < (waterInfo ? waterInfo.surfaceY + 0.1 : -0.35);

    if (!inWaterNow && finalGround.surface !== 'water' && finalGround.surface !== 'water_shallow' && finalGround.surface !== 'water_deep') {
      this.lastSafeX = this.x;
      this.lastSafeZ = this.z;
    }

    // Vertical physics: Buoyant wave-synced swimming vs. gravity/grounding
    if (this.isSwimming && waterInfo) {
      const buoy = computeSwimBuoyancyStep(
        this.y,
        this.vy,
        waterInfo.surfaceY,
        waterInfo.seabedY,
        dt,
        this.swimBuoyancyScratch
      );
      this.y = buoy.y;
      this.vy = buoy.vy;
      this.isGrounded = false;

      // Emit gentle ripple rings & stroke splashes while swimming
      const horizSpeed = Math.hypot(this.vx, this.vz);
      if (this.swimRippleCooldown <= 0) {
        const moving = horizSpeed > 0.35;
        this.waterVFX?.spawnRipple(
          this.x,
          waterInfo.surfaceY,
          this.z,
          moving ? (this.isSprinting ? 0.95 : 0.72) : 0.55
        );
        this.swimRippleCooldown = moving ? (this.isSprinting ? 0.24 : 0.38) : 0.75;
      }
      if (horizSpeed > 0.55 && this.swimSplashCooldown <= 0) {
        const sinY = Math.sin(this.yaw);
        const cosY = Math.cos(this.yaw);
        this.waterVFX?.spawnPlayerSplash(
          this.x + sinY * 0.35,
          waterInfo.surfaceY,
          this.z + cosY * 0.35,
          this.isSprinting ? 0.62 : 0.34
        );
        this.swimSplashCooldown = this.isSprinting ? 0.16 : 0.32;
      }

      this.syncModelTransform();

      const maxSwim = this.isSprinting ? PLAYER_SWIM_SPRINT_SPEED : PLAYER_SWIM_SPEED;
      const speedNorm = maxSwim > 0 ? Math.min(1, horizSpeed / maxSwim) : 0;
      const swimMode: PlayerSwimMode =
        horizSpeed < 0.28 ? 'swim_idle' : this.isSprinting ? 'swim_sprint' : 'swim_move';
      this.model.updateSwimAnimation(dt, swimMode, speedNorm);
      return;
    }

    // Standard land / wading vertical integration
    if (!this.isGrounded || this.y > supportY + 0.05) {
      this.vy -= PLAYER_GRAVITY * dt;
      this.y += this.vy * dt;
      if (this.y <= supportY) {
        this.y = supportY;
        this.vy = 0;
        this.isGrounded = true;
      }
    } else {
      const dy = supportY - this.y;
      if (Math.abs(dy) <= PLAYER_MAX_STEP_UP) {
        this.y += dy * (1 - Math.exp(-22 * dt));
      } else {
        this.y = supportY;
      }
      this.vy = 0;
      this.isGrounded = true;
    }

    const horizSpeed = Math.hypot(this.vx, this.vz);

    // Emit wading splashes & ripples when walking through shallows (0.05m .. 1.05m)
    if (inWaterNow && waterInfo && activeDepth >= PLAYER_WADE_MIN_DEPTH && horizSpeed > 0.45) {
      if (this.wadeSplashCooldown <= 0) {
        const intensity = Math.min(0.65, 0.22 + activeDepth * 0.35 + horizSpeed * 0.04);
        this.waterVFX?.spawnPlayerSplash(this.x, waterInfo.surfaceY, this.z, intensity);
        this.waterVFX?.spawnRipple(this.x, waterInfo.surfaceY, this.z, 0.48 + activeDepth * 0.3);
        this.wadeSplashCooldown = this.isSprinting ? 0.18 : 0.28;
      }
    }

    this.syncModelTransform();

    const maxSpeed = this.isSprinting ? PLAYER_SPRINT_SPEED : PLAYER_WALK_SPEED;
    const speedNorm = maxSpeed > 0 ? Math.min(1, horizSpeed / maxSpeed) : 0;
    this.model.updateAnimation(
      dt,
      speedNorm,
      this.isSprinting,
      this.isGrounded,
      this.vy,
      isBailing
    );
  }

  private syncModelTransform(): void {
    this.model.root.position.set(this.x, this.y, this.z);
    this.model.root.rotation.y = this.yaw;
  }
}
