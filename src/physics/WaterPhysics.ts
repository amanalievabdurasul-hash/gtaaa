import * as CANNON from 'cannon-es';
import type { VehicleInstance } from '../vehicles/VehicleFactory';
import type { WaterQueryResult } from '../world/waterMath';
import type { WaterSystem } from '../world/WaterSystem';
import type { WaterVFX } from '../world/WaterVFX';

export interface BuoyancyProfileResult {
  /** Multiplier on vehicle weight (mg): ~0.82 before flood -> ~0.24 after flood so car genuinely sinks */
  buoyancyScale: number;
  /** Linear fluid drag coefficient (1/s) */
  linearDragRate: number;
  /** Angular fluid damping rate (1/s) */
  angularDampRate: number;
}

export interface Vec3Like {
  x: number;
  y: number;
  z: number;
}

export interface WaterPhysicsOptions {
  onVehicleWaterImpact?: (vehicle: VehicleInstance, impactSpeedMs: number) => void;
  onVehicleFlooded?: (vehicle: VehicleInstance) => void;
  onForceEjectDriver?: (vehicle: VehicleInstance) => void;
}

export const VEHICLE_FLOOD_HOOD_DEPTH_M = 0.18;
export const VEHICLE_FLOOD_DELAY_SEC = 1.2;
export const VEHICLE_FLOOD_SINK_RAMP_SEC = 4.6;
export const VEHICLE_SHALLOW_MAX_DEPTH_M = 0.65;
export const VEHICLE_ANTI_TRAP_ROOF_DEPTH_M = 1.2;
export const VEHICLE_ANTI_TRAP_DELAY_SEC = 2.5;

const GRAVITY_MAG = 9.81;

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

/**
 * Pure, unit-testable hydrodynamic buoyancy & drag profile for a vehicle in water.
 * - While unflooded, trapped cabin air gives ~0.82*mg buoyancy so the car bobs & floats briefly.
 * - Once flooded, floodProgress ramps 0 -> 1, decaying buoyancy down to ~0.24*mg so the car
 *   honestly sinks nose-first onto the cannon-es seabed and settles cleanly!
 */
export function computeVehicleBuoyancyProfile(
  submergedRatio: number,
  isFlooded: boolean,
  floodProgress: number,
  out: BuoyancyProfileResult = { buoyancyScale: 0, linearDragRate: 0, angularDampRate: 0 }
): BuoyancyProfileResult {
  const sub = clamp01(submergedRatio);
  const flood = isFlooded ? clamp01(floodProgress) : 0;

  // Before flooding: buoyant air pocket (~0.84*mg at full hull immersion)
  // After flooding: water fills cabin & engine bay -> drops to 0.24*mg (effective steel weight underwater)
  const airBuoyancy = 0.84 - flood * 0.6;
  out.buoyancyScale = airBuoyancy * sub;
  out.linearDragRate = 0.65 + sub * 2.15 + flood * 0.65;
  out.angularDampRate = 1.1 + sub * 2.9 + flood * 0.85;
  return out;
}

/**
 * Computes smooth quadratic + linear hydrodynamic fluid resistance force opposing velocity (0 GC).
 */
export function computeWaterDragForce(
  vx: number,
  vy: number,
  vz: number,
  mass: number,
  submersion01: number,
  out: Vec3Like
): Vec3Like {
  const sub = clamp01(submersion01);
  if (sub <= 1e-4) {
    out.x = 0;
    out.y = 0;
    out.z = 0;
    return out;
  }

  const speed = Math.hypot(vx, vy, vz);
  if (speed <= 1e-4) {
    out.x = 0;
    out.y = 0;
    out.z = 0;
    return out;
  }

  // Linear viscous drag + quadratic form drag (stronger vertically to stop bouncing)
  const horizCoeff = mass * sub * (0.95 + Math.min(2.6, speed * 0.24));
  const vertCoeff = mass * sub * (2.4 + Math.min(4.2, Math.abs(vy) * 0.45));

  // Cap max deceleration per component to keep cannon-es integration rock-stable
  const maxForce = mass * 34;
  out.x = Math.max(-maxForce, Math.min(maxForce, -vx * horizCoeff));
  out.y = Math.max(-maxForce, Math.min(maxForce, -vy * vertCoeff));
  out.z = Math.max(-maxForce, Math.min(maxForce, -vz * horizCoeff));
  return out;
}

interface VehicleWaterState {
  wasInWater: boolean;
  hoodSubmergedTimer: number;
  floodProgress: number;
  roofSubmergedTimer: number;
  autoEjected: boolean;
  sprayCooldown: number;
  rippleCooldown: number;
  bubbleCooldown: number;
  bubbleLifetime: number;
  seabedSettleTimer: number;
}

function createWaterState(): VehicleWaterState {
  return {
    wasInWater: false,
    hoodSubmergedTimer: 0,
    floodProgress: 0,
    roofSubmergedTimer: 0,
    autoEjected: false,
    sprayCooldown: 0,
    rippleCooldown: 0,
    bubbleCooldown: 0,
    bubbleLifetime: 0,
    seabedSettleTimer: 0,
  };
}

function resetWaterState(st: VehicleWaterState): void {
  st.wasInWater = false;
  st.hoodSubmergedTimer = 0;
  st.floodProgress = 0;
  st.roofSubmergedTimer = 0;
  st.autoEjected = false;
  st.sprayCooldown = 0;
  st.rippleCooldown = 0;
  st.bubbleCooldown = 0;
  st.bubbleLifetime = 0;
  st.seabedSettleTimer = 0;
}

// 4 chassis buoyancy corner points [localXSign, localZSign, frontEngineBuoyancyBias]
// Front corners have LESS buoyancy (0.76) than rear corners (1.14) -> authentic heavy front-engine nose-down sink!
const BUOYANCY_CORNERS: ReadonlyArray<readonly [number, number, number]> = [
  [1, 1, 0.76], // Front-Left (heavy engine)
  [-1, 1, 0.76], // Front-Right (heavy engine)
  [1, -1, 1.14], // Rear-Left (buoyant trunk/cabin)
  [-1, -1, 1.14], // Rear-Right (buoyant trunk/cabin)
];

/**
 * Full 3D cannon-es Vehicle Hydrodynamics, Buoyancy, Flooding & Sinking System.
 * - Strictly 0 CPU cost for vehicles on dry land (single AABB/Z fast-path check).
 * - Strictly ZERO heap allocations inside step(dt).
 */
export class WaterPhysics {
  private readonly waterSystem: WaterSystem;
  private readonly waterVFX: WaterVFX;
  private readonly onVehicleWaterImpact?: (vehicle: VehicleInstance, impactSpeedMs: number) => void;
  private readonly onVehicleFlooded?: (vehicle: VehicleInstance) => void;
  private readonly onForceEjectDriver?: (vehicle: VehicleInstance) => void;

  private readonly states = new Map<string, VehicleWaterState>();

  // Pre-allocated scratch structs (0 GC)
  private readonly waterQueryScratch: WaterQueryResult = {
    isWater: false,
    isPond: false,
    surfaceY: -0.45,
    seabedY: -0.05,
    depth: 0,
  };
  private readonly profileScratch: BuoyancyProfileResult = {
    buoyancyScale: 0,
    linearDragRate: 0,
    angularDampRate: 0,
  };
  private readonly dragScratch: Vec3Like = { x: 0, y: 0, z: 0 };
  private readonly localPtScratch = new CANNON.Vec3();
  private readonly relWorldPtScratch = new CANNON.Vec3();
  private readonly forceVecScratch = new CANNON.Vec3();

  constructor(
    waterSystem: WaterSystem,
    waterVFX: WaterVFX,
    options: WaterPhysicsOptions = {}
  ) {
    this.waterSystem = waterSystem;
    this.waterVFX = waterVFX;
    this.onVehicleWaterImpact = options.onVehicleWaterImpact;
    this.onVehicleFlooded = options.onVehicleFlooded;
    this.onForceEjectDriver = options.onForceEjectDriver;
  }

  /**
   * Resets water/flooding state for a rescued vehicle (e.g. [R] road recovery or Garage flip).
   */
  public resetVehicle(vehicleId: string): void {
    const st = this.states.get(vehicleId);
    if (st) {
      resetWaterState(st);
    }
  }

  /**
   * Applies real 3D cannon-es buoyancy, nose-heavy pitch torque, hydrodynamic drag,
   * engine flooding, wheel spray, hood bubbles, seabed settling, and anti-trap driver eject.
   * Must be called right BEFORE physicsWorld.step(dt).
   */
  public step(dt: number, vehicles: readonly VehicleInstance[]): void {
    const dtSafe = Math.min(Math.max(dt, 1 / 240), 0.05);

    for (let i = 0; i < vehicles.length; i++) {
      const vehicle = vehicles[i];
      const rc = vehicle.raycastCar;
      if (!rc) continue;

      const body = rc.chassisBody;
      const bx = body.position.x;
      const by = body.position.y;
      const bz = body.position.z;

      // 1. Ultra-fast 0-CPU skip for vehicles on dry land!
      const inWaterArea = this.waterSystem.isWaterArea(bx, bz);
      let state = this.states.get(vehicle.id);
      if (!inWaterArea) {
        if (state && (state.wasInWater || state.hoodSubmergedTimer > 0 || rc.getIsFlooded())) {
          resetWaterState(state);
          if (rc.getIsFlooded()) {
            rc.setFlooded(false);
          }
        }
        continue;
      }

      // Skip sleeping vehicles already settled cleanly on the seabed (unless driver is inside)
      if (body.sleepState === CANNON.Body.SLEEPING && !vehicle.hasDriver) {
        continue;
      }

      // Query single-source-of-truth wave height & seabed depth
      const wi = this.waterSystem.getWaterInfo(bx, bz, this.waterQueryScratch);
      if (!wi.isWater || wi.depth <= 0.02) {
        if (state && state.wasInWater) {
          resetWaterState(state);
        }
        continue;
      }

      const chassisBottomY = rc.getPositionY();
      const chassisHeight = vehicle.specs.height;
      const surfaceY = wi.surfaceY;

      // Pier deck / airborne protection: driving over the elevated pier stays completely dry!
      if (chassisBottomY > surfaceY + 0.16) {
        if (state && state.wasInWater && chassisBottomY > surfaceY + 0.85) {
          // Vehicle was teleported / launched high above water
          resetWaterState(state);
          if (rc.getIsFlooded()) {
            rc.setFlooded(false);
          }
        }
        continue;
      }

      // Lazy-allocate per-vehicle water state only for vehicles that actually touch water
      if (!state) {
        state = createWaterState();
        this.states.set(vehicle.id, state);
      }

      // If vehicle was externally reset while in water, synchronize state
      if (!rc.getIsFlooded() && state.floodProgress > 0) {
        state.floodProgress = 0;
        state.hoodSubmergedTimer = 0;
        state.autoEjected = false;
      }

      if (state.sprayCooldown > 0) state.sprayCooldown -= dtSafe;
      if (state.rippleCooldown > 0) state.rippleCooldown -= dtSafe;
      if (state.bubbleCooldown > 0) state.bubbleCooldown -= dtSafe;

      const vel = body.velocity;
      const horizSpeed = Math.hypot(vel.x, vel.z);
      const totalSpeed = Math.hypot(vel.x, vel.y, vel.z);

      // 2. Dramatic Water Entry Splash & Plunge Damping
      if (!state.wasInWater && chassisBottomY <= surfaceY + 0.1) {
        state.wasInWater = true;
        const impactSpeed = Math.max(Math.abs(vel.y), totalSpeed * 0.65);
        if (impactSpeed > 1.8) {
          this.waterVFX.spawnCarSplash(bx, surfaceY, bz, impactSpeed);
          // Realistic water surface slam impulse dampening
          vel.y *= 0.48;
          vel.x *= 0.82;
          vel.z *= 0.82;
          this.onVehicleWaterImpact?.(vehicle, impactSpeed);
        } else {
          this.waterVFX.spawnRipple(bx, surfaceY, bz, 0.9, 3.8, 1.1);
        }
      }

      // Compute hull immersion & engine hood world height (+Z forward in vehicle local space)
      const immersionM = Math.max(0, surfaceY - chassisBottomY);
      const submergedRatio = clamp01(immersionM / Math.max(0.85, chassisHeight * 0.92));

      this.localPtScratch.set(0, chassisHeight * 0.18, vehicle.specs.halfLength * 0.62);
      body.quaternion.vmult(this.localPtScratch, this.relWorldPtScratch);
      const hoodWorldX = bx + this.relWorldPtScratch.x;
      const hoodWorldY = by + this.relWorldPtScratch.y;
      const hoodWorldZ = bz + this.relWorldPtScratch.z;
      const hoodWaterY = this.waterSystem.getWaveHeight(hoodWorldX, hoodWorldZ);
      const hoodSubmersion = hoodWaterY - hoodWorldY;

      // 3. Shallow water driving (beach surf < 0.65m): drivable with 4-wheel rooster-tail sprays!
      const isShallow = wi.depth < VEHICLE_SHALLOW_MAX_DEPTH_M && hoodSubmersion < 0.12 && !rc.getIsFlooded();
      if (isShallow) {
        state.hoodSubmergedTimer = Math.max(0, state.hoodSubmergedTimer - dtSafe * 2);
        state.roofSubmergedTimer = 0;

        // Moderate water resistance on wheels/underbody
        computeWaterDragForce(vel.x, vel.y, vel.z, body.mass, submergedRatio * 0.35, this.dragScratch);
        this.forceVecScratch.set(this.dragScratch.x, 0, this.dragScratch.z);
        body.applyForce(this.forceVecScratch);

        // Emit 4-wheel rooster-tail spray & surface ripples proportional to speed
        if (horizSpeed > 1.8 && state.sprayCooldown <= 0) {
          const intensity = clamp01((horizSpeed - 1.5) / 14);
          const wheelTel = rc.getWheelTelemetry();
          for (let w = 0; w < 4; w++) {
            const wt = wheelTel[w];
            this.waterVFX.spawnWheelSpray(
              wt.contactX,
              surfaceY,
              wt.contactZ,
              vel.x,
              vel.z,
              intensity
            );
          }
          state.sprayCooldown = horizSpeed > 9 ? 0.055 : 0.095;
        }
        if (horizSpeed > 1.2 && state.rippleCooldown <= 0) {
          this.waterVFX.spawnRipple(bx, surfaceY, bz, 0.85, 3.6 + Math.min(2.4, horizSpeed * 0.2), 1.05);
          state.rippleCooldown = 0.28;
        }
        continue;
      }

      // 4. Deep Water: Engine Flooding Check (> 1.2s hood submersion -> stall & short-circuit lights!)
      if (hoodSubmersion > VEHICLE_FLOOD_HOOD_DEPTH_M) {
        state.hoodSubmergedTimer += dtSafe;
        if (!rc.getIsFlooded() && state.hoodSubmergedTimer >= VEHICLE_FLOOD_DELAY_SEC) {
          rc.setFlooded(true);
          state.bubbleLifetime = 14.0;
          this.onVehicleFlooded?.(vehicle);
          // Burst of bubbles & steam right as engine stalls!
          this.waterVFX.spawnEngineBubbles(hoodWorldX, hoodWorldY, hoodWorldZ, hoodWaterY);
          this.waterVFX.spawnRipple(hoodWorldX, hoodWaterY, hoodWorldZ, 0.9, 4.4, 1.3);
        }
      } else if (!rc.getIsFlooded()) {
        state.hoodSubmergedTimer = Math.max(0, state.hoodSubmergedTimer - dtSafe * 0.6);
      }

      const isFlooded = rc.getIsFlooded();
      if (isFlooded) {
        state.floodProgress = Math.min(1, state.floodProgress + dtSafe / VEHICLE_FLOOD_SINK_RAMP_SEC);
      }

      // 5. 4-Point Wave-Sampled Buoyancy with Heavy Front-Engine Pitch Bias (0 GC)
      const profile = computeVehicleBuoyancyProfile(
        submergedRatio,
        isFlooded,
        state.floodProgress,
        this.profileScratch
      );

      const halfW = vehicle.specs.halfWidth * 0.78;
      const halfL = vehicle.specs.halfLength * 0.76;
      const cornerLocalY = -0.15;
      const weightN = body.mass * GRAVITY_MAG;

      for (let c = 0; c < 4; c++) {
        const [sx, sz, bias] = BUOYANCY_CORNERS[c];
        this.localPtScratch.set(sx * halfW, cornerLocalY, sz * halfL);
        body.quaternion.vmult(this.localPtScratch, this.relWorldPtScratch);

        const cornerWorldX = bx + this.relWorldPtScratch.x;
        const cornerWorldY = by + this.relWorldPtScratch.y;
        const cornerWorldZ = bz + this.relWorldPtScratch.z;

        const cornerWaveY = this.waterSystem.getWaveHeight(cornerWorldX, cornerWorldZ);
        const cornerSubM = cornerWaveY - cornerWorldY;
        if (cornerSubM <= 0) continue;

        const cornerSub01 = clamp01(cornerSubM / Math.max(0.75, chassisHeight * 0.8));
        // Quarter weight * buoyancyScale * front/rear weight bias
        const upwardForce = weightN * 0.25 * profile.buoyancyScale * bias * (0.45 + 0.55 * cornerSub01);
        this.forceVecScratch.set(0, upwardForce, 0);
        body.applyForce(this.forceVecScratch, this.relWorldPtScratch);
      }

      // 6. Smooth Hydrodynamic Linear Drag & Exponential Angular Damping (no jitter!)
      computeWaterDragForce(vel.x, vel.y, vel.z, body.mass, submergedRatio, this.dragScratch);
      this.forceVecScratch.set(this.dragScratch.x, this.dragScratch.y, this.dragScratch.z);
      body.applyForce(this.forceVecScratch);

      const angDamp = Math.exp(-profile.angularDampRate * dtSafe);
      body.angularVelocity.x *= angDamp;
      body.angularVelocity.y *= angDamp;
      body.angularVelocity.z *= angDamp;

      // 7. Water VFX: Bubbles from flooded engine hood + ripples while bobbing/sinking
      if (isFlooded && state.bubbleLifetime > 0) {
        state.bubbleLifetime = Math.max(0, state.bubbleLifetime - dtSafe);
        if (state.bubbleCooldown <= 0) {
          this.waterVFX.spawnEngineBubbles(hoodWorldX, hoodWorldY, hoodWorldZ, hoodWaterY);
          state.bubbleCooldown = 0.22 + state.floodProgress * 0.24;
        }
      }

      if (state.rippleCooldown <= 0 && (totalSpeed > 0.35 || submergedRatio < 0.95)) {
        this.waterVFX.spawnRipple(bx, surfaceY, bz, 0.95, 4.6, 1.25);
        state.rippleCooldown = 0.42;
      }

      // 8. Anti-Trap Auto-Eject: if car roof sinks > 1.2m below water for > 2.5s while driver is inside
      const roofY = chassisBottomY + chassisHeight;
      const roofDepth = surfaceY - roofY;
      if (vehicle.hasDriver && roofDepth > VEHICLE_ANTI_TRAP_ROOF_DEPTH_M) {
        state.roofSubmergedTimer += dtSafe;
        if (!state.autoEjected && state.roofSubmergedTimer >= VEHICLE_ANTI_TRAP_DELAY_SEC) {
          state.autoEjected = true;
          this.onForceEjectDriver?.(vehicle);
        }
      } else {
        state.roofSubmergedTimer = 0;
        if (!vehicle.hasDriver) {
          state.autoEjected = false;
        }
      }

      // 9. Cleanly settle & sleep flooded car once resting motionless on seabed (saves CPU!)
      if (
        isFlooded &&
        !vehicle.hasDriver &&
        state.floodProgress >= 0.98 &&
        chassisBottomY <= wi.seabedY + 0.55 &&
        totalSpeed < 0.16 &&
        body.angularVelocity.length() < 0.14
      ) {
        state.seabedSettleTimer += dtSafe;
        if (state.seabedSettleTimer >= 1.4) {
          body.velocity.set(0, 0, 0);
          body.angularVelocity.set(0, 0, 0);
          body.sleep();
        }
      } else {
        state.seabedSettleTimer = 0;
      }
    }
  }
}
