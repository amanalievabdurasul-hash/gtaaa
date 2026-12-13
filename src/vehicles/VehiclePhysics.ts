import type {
  CollisionResolution,
  CollisionWorld,
  GroundHeightResult,
  GroundSurfaceType,
} from '../physics/CollisionWorld';
import {
  SPORTS_CAR_CONFIG,
  type VehiclePhysicsConfig,
  cloneVehicleConfig,
} from './VehicleConfig';
import type { VehicleSpecs } from './vehicleMath';

export interface VehicleControlInput {
  throttle: number; // 0..1
  brake: number; // 0..1
  steer: number; // -1 (left) .. +1 (right)
  handbrake?: boolean; // Space / Touch [DRIFT]
}

export type WheelId = 'FL' | 'FR' | 'RL' | 'RR';

export interface WheelTelemetry {
  readonly id: WheelId;
  contactX: number;
  contactY: number;
  contactZ: number;
  width: number;
  slip: number; // 0..1
  locked: boolean;
  surface: GroundSurfaceType;
}

export interface VehicleTelemetry {
  speedKmh: number;
  forwardSpeedMs: number;
  lateralSpeedMs: number;
  gear: number; // -1 = R, 0 = N, 1..6 = D1..D6
  gearLabel: string; // 'R' | 'N' | 'D1'..'D6'
  rpm: number; // 0..1
  steerAngleRad: number;
  isBraking: boolean;
  isReversing: boolean;
  isDrifting: boolean;
  isBurnout: boolean;
  isHandbrake: boolean;
  slipAngle: number; // signed rad
  slipIntensity: number; // 0..1 (ready for Step 26 tire-screech audio)
  surface: GroundSurfaceType;
  groundHeight: number;
}

export interface VehicleTelemetrySnapshot {
  speedKmh: number;
  gear: number;
  gearLabel: string;
  rpm: number; // 0..1
  slipAngleDeg: number; // signed degrees
  longitudinalG: number;
  lateralG: number;
  suspensionTravelM: number;
  surface: GroundSurfaceType;
  isDrifting: boolean;
}

/**
 * Minimal structural interface satisfied by SportsCarBuilder's CarRig
 * (also allows pure deterministic unit tests in Node without WebGL).
 */
export interface VehicleRigTarget {
  readonly root: {
    readonly position: {
      x: number;
      y: number;
      z: number;
      set(x: number, y: number, z: number): unknown;
    };
    readonly rotation: {
      y: number;
    };
  };
  readonly specs: VehicleSpecs;
  setSteerAngle(radians: number): void;
  spinWheels(deltaRadians: number): void;
  spinAxles?(frontDeltaRad: number, rearDeltaRad: number): void;
  setSuspensionPose(heave: number, pitch: number, roll: number): void;
  setWheelSuspensionOffsets?(fl: number, fr: number, rl: number, rr: number): void;
  isEngineRunning?(): boolean;
  setBraking(isBraking: boolean): void;
  setReversing(isReversing: boolean): void;
}

export const PHYSICS_FIXED_HZ = 120;
export const PHYSICS_FIXED_DT = 1 / PHYSICS_FIXED_HZ;
const MAX_FRAME_DT = 0.05;
const MAX_SUBSTEPS_PER_FRAME = 8;
const GEAR_LABELS = ['R', 'N', 'D1', 'D2', 'D3', 'D4', 'D5', 'D6'] as const;

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function moveToward(current: number, target: number, maxDelta: number): number {
  const diff = target - current;
  if (Math.abs(diff) <= maxDelta) return target;
  return current + Math.sign(diff) * maxDelta;
}

/**
 * Deterministic GTA-style arcade-realistic vehicle physics controller.
 * - Fixed 120 Hz internal timestep with accumulator (identical feel on 60 Hz phones & 144 Hz PCs)
 * - Local longitudinal/lateral velocity decomposition strictly matching specs.forwardAxis
 * - 6-speed automatic gearbox (R / N / D1..D6) with RPM, shift dip, aero drag (v^2) & coasting
 * - Speed-sensitive steering with self-centering & reverse steering inversion
 * - Controlled GTA V-style handbrake drift, countersteer stability assist, burnouts & surface grip
 * - Multi-wheel spring-damper curb/pier height following & live chassis pitch/roll/heave
 * - Exact SAT OBB world collisions (bounce + wall slide + suspension impact impulse)
 * - Strictly ZERO heap allocations inside update/stepFixed.
 */
export class VehiclePhysics {
  public readonly config: VehiclePhysicsConfig;
  private readonly carRig: VehicleRigTarget;
  private readonly collisionWorld: CollisionWorld;

  // World pose & linear/angular velocity (scalars => 0 Vector3 allocations!)
  private x = 0;
  private z = 0;
  private yaw = 0;
  private vx = 0;
  private vz = 0;
  private yawRate = 0;

  // Local kinematics & drivetrain state
  private forwardSpeed = 0;
  private lateralSpeed = 0;
  private smoothedLongAccel = 0;
  private smoothedLatAccel = 0;
  private steerAngleRad = 0;
  private gear = 0; // -1 = R, 0 = N, 1..6 = forward gears
  private rpm = 0.14;
  private shiftTimer = 0;
  private reverseHoldTimer = 0;
  private isBraking = false;
  private isReversing = false;

  // Step 13: Drift, burnout & tire slip state (0 GC)
  private currentLateralGrip = 11.8;
  private isDrifting = false;
  private isBurnout = false;
  private isHandbrake = false;
  private slipAngle = 0;
  private slipIntensity = 0;
  private burnoutPulseTime = 0;

  // Ground following & spring-damper suspension state
  private rootY = 0;
  private rootVelY = 0;
  private prevTargetGroundY = 0;
  private chassisHeave = 0;
  private chassisHeaveVel = 0;
  private chassisPitch = 0;
  private chassisPitchVel = 0;
  private chassisRoll = 0;
  private chassisRollVel = 0;

  // Individual 4-wheel independent vertical suspension offsets (meters)
  private wheelOffsetFL = 0;
  private wheelOffsetFR = 0;
  private wheelOffsetRL = 0;
  private wheelOffsetRR = 0;
  private prevThrottle = 0;
  private engineIdlePhase = 0;

  // Safe non-water recovery point (protects against deep water / park pond)
  private lastSafeX = 0;
  private lastSafeZ = 0;
  private currentSurface: GroundSurfaceType = 'road';
  private currentGroundHeight = 0;

  // Fixed-step accumulator & visual per-axle wheel spin accumulators
  private accumulator = 0;
  private pendingFrontSpinRad = 0;
  private pendingRearSpinRad = 0;
  private lastImpactSpeed = 0;

  // Pre-allocated scratch buffers & 4-wheel telemetry slots (0 GC per step)
  private readonly obbScratch: CollisionResolution = {
    collided: false,
    pushX: 0,
    pushZ: 0,
    normalX: 0,
    normalZ: 0,
    colliderType: null,
  };
  private readonly groundScratch: GroundHeightResult = {
    height: 0,
    surface: 'road',
  };
  private readonly wheelTelemetry: [
    WheelTelemetry,
    WheelTelemetry,
    WheelTelemetry,
    WheelTelemetry,
  ];

  constructor(
    carRig: VehicleRigTarget,
    collisionWorld: CollisionWorld,
    config: VehiclePhysicsConfig = SPORTS_CAR_CONFIG
  ) {
    this.carRig = carRig;
    this.collisionWorld = collisionWorld;
    this.config = cloneVehicleConfig(config);
    this.currentLateralGrip = this.config.lateralGrip;

    const specs = carRig.specs;
    this.wheelTelemetry = [
      {
        id: 'FL',
        contactX: 0,
        contactY: 0,
        contactZ: 0,
        width: specs.frontTireWidth,
        slip: 0,
        locked: false,
        surface: 'road',
      },
      {
        id: 'FR',
        contactX: 0,
        contactY: 0,
        contactZ: 0,
        width: specs.frontTireWidth,
        slip: 0,
        locked: false,
        surface: 'road',
      },
      {
        id: 'RL',
        contactX: 0,
        contactY: 0,
        contactZ: 0,
        width: specs.rearTireWidth,
        slip: 0,
        locked: false,
        surface: 'road',
      },
      {
        id: 'RR',
        contactX: 0,
        contactY: 0,
        contactZ: 0,
        width: specs.rearTireWidth,
        slip: 0,
        locked: false,
        surface: 'road',
      },
    ];

    // Initialize state directly from CarRig's placed transform
    this.resetToPose(
      carRig.root.position.x,
      carRig.root.position.y,
      carRig.root.position.z,
      carRig.root.rotation.y
    );
  }

  /**
   * Immediately teleports the vehicle to a clean level pose with zero velocity and settles suspension.
   */
  public resetToPose(x: number, y: number, z: number, yaw: number): void {
    this.x = x;
    this.z = z;
    this.yaw = yaw;
    this.vx = 0;
    this.vz = 0;
    this.yawRate = 0;
    this.forwardSpeed = 0;
    this.lateralSpeed = 0;
    this.smoothedLongAccel = 0;
    this.smoothedLatAccel = 0;
    this.steerAngleRad = 0;
    this.gear = 0;
    this.rpm = this.config.idleRpm;
    this.shiftTimer = 0;
    this.reverseHoldTimer = 0;
    this.isBraking = false;
    this.isReversing = false;
    this.currentLateralGrip = this.config.lateralGrip;
    this.isDrifting = false;
    this.isBurnout = false;
    this.isHandbrake = false;
    this.slipAngle = 0;
    this.slipIntensity = 0;
    this.burnoutPulseTime = 0;
    this.accumulator = 0;
    this.pendingFrontSpinRad = 0;
    this.pendingRearSpinRad = 0;
    this.lastImpactSpeed = 0;

    const ground = this.collisionWorld.getGroundHeight(x, z, this.groundScratch);
    const startY = ground.surface === 'water' ? y : ground.height;
    this.rootY = startY;
    this.rootVelY = 0;
    this.prevTargetGroundY = startY;
    this.currentSurface = ground.surface;
    this.currentGroundHeight = startY;

    this.chassisHeave = 0;
    this.chassisHeaveVel = 0;
    this.chassisPitch = 0;
    this.chassisPitchVel = 0;
    this.chassisRoll = 0;
    this.chassisRollVel = 0;
    this.wheelOffsetFL = 0;
    this.wheelOffsetFR = 0;
    this.wheelOffsetRL = 0;
    this.wheelOffsetRR = 0;
    this.prevThrottle = 0;
    this.engineIdlePhase = 0;

    this.lastSafeX = x;
    this.lastSafeZ = z;

    this.updateWheelContactSnapshots(0, 0, false);
    this.syncRig(true);
  }

  /**
   * Applies updated physics parameters on the fly without resetting car position,
   * orientation, velocity, or gear. Immediately refreshes ride height on the rig.
   */
  public applyConfig(newConfig: VehiclePhysicsConfig): void {
    const cloned = cloneVehicleConfig(newConfig);
    Object.assign(this.config, cloned, {
      drift: this.config.drift,
      surfaceModifiers: this.config.surfaceModifiers,
    });
    Object.assign(this.config.drift, cloned.drift);
    Object.assign(this.config.surfaceModifiers, cloned.surfaceModifiers);

    if (!this.isDrifting && !this.isHandbrake) {
      const surfaceKey =
        this.currentSurface === 'water_shallow' || this.currentSurface === 'water_deep'
          ? 'water'
          : this.currentSurface;
      const surfaceMult = this.config.surfaceModifiers[surfaceKey] ?? 1.0;
      this.currentLateralGrip = this.config.lateralGrip * surfaceMult * surfaceMult;
    }

    this.syncRig(false);
  }

  /**
   * Advances vehicle physics using a fixed 120 Hz internal timestep with accumulator
   * and synchronizes the CarRig transform, wheels, suspension, and brake/reverse optics.
   */
  public update(dt: number, input: VehicleControlInput): void {
    const safeDt = Number.isFinite(dt) && dt > 0 ? Math.min(dt, MAX_FRAME_DT) : 0;
    if (safeDt <= 0) return;

    const throttle = clamp01(Number.isFinite(input.throttle) ? input.throttle : 0);
    const brake = clamp01(Number.isFinite(input.brake) ? input.brake : 0);
    const steer = clamp(Number.isFinite(input.steer) ? input.steer : 0, -1, 1);
    const handbrake = Boolean(input.handbrake);

    this.accumulator += safeDt;
    this.lastImpactSpeed = 0;

    let steps = 0;
    while (this.accumulator >= PHYSICS_FIXED_DT && steps < MAX_SUBSTEPS_PER_FRAME) {
      this.stepFixed(PHYSICS_FIXED_DT, throttle, brake, steer, handbrake);
      this.accumulator -= PHYSICS_FIXED_DT;
      steps++;
    }

    // Prevent runaway accumulator backlog on severe frame hiccups
    if (steps === MAX_SUBSTEPS_PER_FRAME && this.accumulator > PHYSICS_FIXED_DT) {
      this.accumulator = 0;
    }

    this.syncRig(false);
  }

  /**
   * Single deterministic 120 Hz physics sub-step (strictly zero allocations).
   */
  private stepFixed(
    dt: number,
    throttle: number,
    brake: number,
    steerInput: number,
    handbrake: boolean
  ): void {
    const cfg = this.config;
    const driftCfg = cfg.drift;
    const specs = this.carRig.specs;

    // 1. Local basis strictly following specs.forwardAxis (+Z => (sin(yaw), cos(yaw)))
    const sinY = Math.sin(this.yaw);
    const cosY = Math.cos(this.yaw);
    const forwardSign = specs.forwardAxis === '+Z' ? 1 : -1;
    const fwdX = sinY * forwardSign;
    const fwdZ = cosY * forwardSign;
    // Local +X (left/driver side in right-handed Y-up frame)
    const leftX = cosY * forwardSign;
    const leftZ = -sinY * forwardSign;

    // Project world velocity onto car local forward & lateral axes
    let fwdSpeed = this.vx * fwdX + this.vz * fwdZ;
    let latSpeed = this.vx * leftX + this.vz * leftZ;
    const prevFwdSpeed = fwdSpeed;
    const speedTotal = Math.hypot(fwdSpeed, latSpeed);
    const totalSpeedKmh = speedTotal * 3.6;

    // Surface grip multiplier (asphalt 1.0, park ~0.70, sand ~0.64 -> quadratic grip drop off-road)
    const surfaceKey =
      this.currentSurface === 'water_shallow' || this.currentSurface === 'water_deep'
        ? 'water'
        : this.currentSurface;
    const surfaceMult = cfg.surfaceModifiers[surfaceKey] ?? 1.0;
    const baseGrip = cfg.lateralGrip * surfaceMult * surfaceMult;
    const effectiveMaxLatAccel = cfg.maxLateralGripAccel * surfaceMult;

    // 2. Speed-sensitive steering with smooth ramp & crisp self-centering
    const absSpeedKmh = Math.abs(fwdSpeed) * 3.6;
    const speedT = clamp01(absSpeedKmh / Math.max(1, cfg.steerHighSpeedKmh));
    const smoothSpeedT = speedT * speedT * (3 - 2 * speedT);
    // Allow slightly more steering angle authority while drifting so countersteering feels responsive
    const driftSteerBonus = this.isDrifting ? 0.1 : 0;
    const maxSteerNow =
      lerp(cfg.maxSteerLowSpeedRad, cfg.maxSteerHighSpeedRad, smoothSpeedT) + driftSteerBonus;
    const clampedMaxSteer = Math.min(maxSteerNow, specs.maxSteerRad);

    // Input steer = -1 (left) -> positive steerAngleRad (+Y turns +Z toward +X/left)
    const targetSteerRad = -steerInput * clampedMaxSteer;
    const isReturningToCenter =
      Math.abs(steerInput) < 0.05 ||
      (targetSteerRad !== 0 && Math.sign(targetSteerRad) !== Math.sign(this.steerAngleRad));
    const turnRate = isReturningToCenter
      ? cfg.steerReturnRate
      : cfg.steerTurnRate * lerp(1, cfg.steerHighSpeedRateScale, smoothSpeedT);

    const maxSteerDelta = turnRate * dt;
    const steerErr = targetSteerRad - this.steerAngleRad;
    if (Math.abs(steerErr) <= maxSteerDelta) {
      this.steerAngleRad = targetSteerRad;
    } else {
      this.steerAngleRad += Math.sign(steerErr) * maxSteerDelta;
    }
    this.steerAngleRad = clamp(this.steerAngleRad, -specs.maxSteerRad, specs.maxSteerRad);

    // 3. Burnout detection (stationary / crawl + Throttle + Handbrake OR Throttle + Brake)
    const burnoutActive =
      throttle > 0.3 &&
      (handbrake || brake > 0.3) &&
      speedTotal < 3.6 &&
      fwdSpeed > -1.0;
    this.isBurnout = burnoutActive;
    this.isHandbrake = handbrake;

    // 4. GTA-style Throttle / Brake / Reverse logic + 6-Speed Automatic Transmission
    const maxForwardMs = cfg.maxSpeedKmh / 3.6;
    const maxReverseMs = cfg.maxReverseSpeedKmh / 3.6;

    if (this.shiftTimer > 0) {
      this.shiftTimer = Math.max(0, this.shiftTimer - dt);
    }

    let driveForce = 0;
    let serviceBrakeForce = 0;
    let brakingActive = false;
    let reversingActive = false;

    if (burnoutActive) {
      // Stationary burnout: hold front brakes firmly while spinning rear tires furiously
      brakingActive = brake > 0.05;
      serviceBrakeForce = cfg.brakeForce * 0.9;
      this.reverseHoldTimer = 0;
      this.gear = 1;
    } else if (throttle > 0.05 && brake > 0.05) {
      // Holding both pedals at speed applies firm brakes
      brakingActive = true;
      serviceBrakeForce = cfg.brakeForce * brake;
      this.reverseHoldTimer = 0;
    } else if (brake > 0.05) {
      if (fwdSpeed > 0.5) {
        // Moving forward -> strong brakes + brake lights
        brakingActive = true;
        serviceBrakeForce = cfg.brakeForce * brake;
        this.reverseHoldTimer = 0;
      } else if (fwdSpeed > 0.05) {
        // Final stop transition before engaging reverse
        brakingActive = true;
        serviceBrakeForce = cfg.brakeForce * brake;
        this.reverseHoldTimer += dt;
      } else {
        // Stopped or moving backward -> engage Reverse smoothly
        this.reverseHoldTimer += dt;
        if (fwdSpeed < -0.15 || this.reverseHoldTimer >= 0.08) {
          reversingActive = true;
          this.gear = -1;
          const revHeadroom = clamp01(
            1 - Math.max(0, -fwdSpeed - maxReverseMs * 0.88) / (maxReverseMs * 0.16)
          );
          driveForce = -cfg.reverseForce * brake * revHeadroom;
        } else {
          brakingActive = true;
          serviceBrakeForce = cfg.brakeForce * brake;
        }
      }
    } else if (throttle > 0.05) {
      this.reverseHoldTimer = 0;
      if (fwdSpeed < -0.45) {
        // Moving backward & pressing W/Gas -> brake cleanly to stop first
        brakingActive = true;
        serviceBrakeForce = cfg.brakeForce * throttle;
      } else {
        // Forward acceleration in automatic 6-speed gearbox
        if (this.gear <= 0) {
          this.gear = 1;
        }
        const gearIdx = clamp(this.gear - 1, 0, 5);
        const gearMult = cfg.gearTorqueMultipliers[gearIdx];
        const shiftTorqueFactor = this.shiftTimer > 0 ? 0.45 : 1.0;
        const torqueBand = 0.82 + 0.18 * Math.sin(clamp01(this.rpm) * Math.PI);
        const speedLimiter = clamp01(
          1 - Math.max(0, fwdSpeed - maxForwardMs * 0.96) / (maxForwardMs * 0.06)
        );
        // Subtle power-slide drive boost while holding a drift so arcs sustain smoothly
        const driftDriveMult =
          this.isDrifting && !handbrake ? driftCfg.driftThrottleBoost : 1.0;
        // On loose surfaces (park/sand), slight traction reduction
        const surfaceTraction = lerp(0.84, 1.0, surfaceMult);
        driveForce =
          cfg.engineForce *
          gearMult *
          torqueBand *
          shiftTorqueFactor *
          driftDriveMult *
          surfaceTraction *
          throttle *
          speedLimiter;
      }
    } else {
      // Coasting off both pedals
      this.reverseHoldTimer = 0;
      if (fwdSpeed < -0.25) {
        reversingActive = true;
        this.gear = -1;
      }
    }

    // Handbrake applies smooth rear-axle braking drag while moving (doesn't stop instantly like service brake)
    if (handbrake && !burnoutActive && Math.abs(fwdSpeed) > 0.15) {
      serviceBrakeForce = Math.max(serviceBrakeForce, driftCfg.handbrakeBrakeForce);
    }

    this.isBraking = brakingActive;
    this.isReversing = reversingActive;

    // 5. Aerodynamic Drag (v^2), Linear Drag, Surface-Specific Rolling Resistance & Engine Braking
    const absFwd = Math.abs(fwdSpeed);
    const speedDir = fwdSpeed > 0 ? 1 : fwdSpeed < 0 ? -1 : 0;

    const surfaceRollingMult =
      this.currentSurface === 'sand'
        ? 2.25
        : this.currentSurface === 'park'
          ? 1.48
          : this.currentSurface === 'ground'
            ? 1.32
            : 1.0;

    const aeroDrag = cfg.aeroDragCoeff * absFwd * absFwd;
    const linearDrag = cfg.linearDragCoeff * absFwd;
    const rollingRamp = clamp01(absFwd / 0.35);
    const rollingDrag = cfg.rollingResistance * surfaceRollingMult * rollingRamp;
    const coastBrake =
      throttle <= 0.05 && brake <= 0.05 && !handbrake
        ? cfg.coastEngineBrake * rollingRamp
        : 0;

    let netLongForce = driveForce - speedDir * (aeroDrag + linearDrag + rollingDrag + coastBrake);

    // Apply service/handbrake braking strictly opposing motion (never reversing sign in a single step)
    if (serviceBrakeForce > 0 && absFwd > 1e-4) {
      const maxStopForce = (absFwd * cfg.mass) / dt;
      const appliedBrake = Math.min(serviceBrakeForce, maxStopForce);
      netLongForce -= speedDir * appliedBrake;
    }

    fwdSpeed += (netLongForce / cfg.mass) * dt;

    // Clean stop stiction at crawl speed with no active drive force
    if (Math.abs(driveForce) < 1e-3 && Math.abs(fwdSpeed) < 0.12) {
      fwdSpeed = 0;
    }

    // Hard safety cap against extreme impulses
    fwdSpeed = clamp(fwdSpeed, -maxReverseMs * 1.05, maxForwardMs * 1.04);

    // 6. Update 6-Speed Automatic Transmission Gear & Normalized RPM (0..1)
    if (burnoutActive) {
      this.burnoutPulseTime += dt;
      const revTarget = 0.89 + 0.07 * Math.sin(this.burnoutPulseTime * 22);
      this.rpm += (revTarget - this.rpm) * (1 - Math.exp(-16 * dt));
    } else {
      this.updateTransmission(dt, fwdSpeed, throttle, reversingActive);
    }

    // 7. Dynamic Lateral Grip Transition (Handbrake Drop / Drift Maintain / Smooth Recovery)
    const preSlipAngle = Math.atan2(latSpeed, Math.max(Math.abs(fwdSpeed), 0.5));
    const preAbsSlip = Math.abs(preSlipAngle);
    const handbrakeSliding = handbrake && !burnoutActive && totalSpeedKmh > 6;
    const maintainingSlide =
      !handbrake &&
      this.isDrifting &&
      throttle > 0.15 &&
      Math.abs(steerInput) > 0.08 &&
      fwdSpeed > 3.5;

    let targetGrip = baseGrip;
    let gripLerpRate = driftCfg.gripRecoveryRate;
    if (handbrakeSliding) {
      targetGrip = driftCfg.driftGrip * surfaceMult;
      gripLerpRate = driftCfg.gripDropRate;
    } else if (maintainingSlide) {
      targetGrip = driftCfg.driftMaintainGrip * surfaceMult;
      gripLerpRate = driftCfg.gripRecoveryRate * 0.75;
    } else if (preAbsSlip > driftCfg.driftSlipExitRad && throttle > 0.3 && surfaceMult < 0.8) {
      targetGrip = driftCfg.driftMaintainGrip * surfaceMult;
      gripLerpRate = driftCfg.gripRecoveryRate;
    }

    this.currentLateralGrip = moveToward(
      this.currentLateralGrip,
      targetGrip,
      gripLerpRate * dt * Math.max(1, Math.abs(baseGrip - driftCfg.driftGrip) * 0.25)
    );

    const gripSpan = Math.max(1.0, baseGrip - driftCfg.driftGrip * surfaceMult);
    const driftEngagement = clamp01((baseGrip - this.currentLateralGrip) / gripSpan);

    // 8. Steering Yaw Dynamics + Longitudinal Weight Transfer + Handbrake Tail Kick + Drift Assist
    const weightTransfer = clamp(this.smoothedLongAccel / 18, -0.35, 0.35);
    // Trail braking loads the front axle for crisper turn-in; hard acceleration squats the rear
    const trailBrakeTurnInBoost =
      brakingActive && Math.abs(steerInput) > 0.2 && fwdSpeed > 6
        ? 1 + clamp(-weightTransfer, 0, 0.35) * 0.28
        : 1.0;
    // Abrupt throttle lift-off mid-corner adds subtle rear lightness & nose tuck
    if (
      this.prevThrottle > 0.5 &&
      throttle < 0.1 &&
      Math.abs(steerInput) > 0.3 &&
      fwdSpeed > 14 &&
      !brakingActive
    ) {
      this.chassisPitchVel += 0.18;
    }
    this.prevThrottle = throttle;

    const moveBlend = clamp01(Math.abs(fwdSpeed) / 1.1);
    let baseYawRate = 0;
    if (moveBlend > 0 && Math.abs(this.steerAngleRad) > 1e-5) {
      const rawYaw =
        (fwdSpeed / specs.wheelbase) *
        Math.tan(this.steerAngleRad) *
        cfg.yawResponseFactor *
        trailBrakeTurnInBoost *
        moveBlend;
      const maxPhysYaw = effectiveMaxLatAccel / Math.max(4.5, Math.abs(fwdSpeed));
      baseYawRate = clamp(rawYaw, -maxPhysYaw, maxPhysYaw);
    }

    const driftPhysicsActive =
      handbrakeSliding ||
      this.isDrifting ||
      driftEngagement > 0.02 ||
      preAbsSlip > 0.08 ||
      surfaceMult < 0.9;

    if (burnoutActive) {
      // Stationary burnout: allow gentle donut pivot if player holds steering
      const donutYaw = Math.abs(steerInput) > 0.1 ? -steerInput * 0.75 : 0;
      this.yawRate = lerp(this.yawRate, donutYaw, 1 - Math.exp(-8 * dt));
    } else if (!driftPhysicsActive) {
      // Crisp high-grip road driving (preserves Step 12 exact cornering fidelity)
      this.yawRate = baseYawRate;
    } else {
      const steerDir = -steerInput; // +1 = left (+yaw), -1 = right (-yaw)
      const minDriftSpeedMs = driftCfg.minDriftSpeedKmh / 3.6;
      const forwardDriftScale = clamp01((fwdSpeed - minDriftSpeedMs * 0.65) / 7.0);

      // Desired yaw combines bicycle steering + extra drift steering authority
      let desiredYaw =
        baseYawRate + steerDir * driftCfg.driftYawControl * driftEngagement * forwardDriftScale;

      // Soft handbrake tail kick above 15 km/h when steering into a corner
      if (handbrakeSliding && fwdSpeed >= minDriftSpeedMs && Math.abs(steerInput) > 0.05) {
        const kickFactor = clamp01(fwdSpeed / 14.0);
        this.yawRate += steerDir * driftCfg.yawBoost * kickFactor * dt;
      }

      // Smoothly track desired yaw rate
      const yawFollow = handbrakeSliding ? 6.5 : 8.5;
      this.yawRate += (desiredYaw - this.yawRate) * (1 - Math.exp(-yawFollow * dt));

      // Drift Stability Assist:
      // 1) Soft slip-angle envelope restores heading above ~62% of maxSlipAngleRad (prevents 360 spinout!)
      const softLimit = driftCfg.maxSlipAngleRad * 0.62;
      if (preAbsSlip > softLimit && fwdSpeed > 2.0) {
        const excess = preAbsSlip - softLimit;
        // Note: turning left (+yaw) slides momentum right (-latSpeed -> negative slipAngle),
        // so restoring torque opposes over-rotation in direction Math.sign(preSlipAngle).
        this.yawRate +=
          Math.sign(preSlipAngle) * excess * driftCfg.countersteerAssist * 3.1 * dt;
      }

      // 2) Countersteer & release stabilization: quickly catches the slide cleanly on corner exit
      const isCountersteering =
        preAbsSlip > 0.1 && Math.abs(steerInput) > 0.08 && steerDir * Math.sign(preSlipAngle) > 0;
      const isReleased = Math.abs(steerInput) < 0.08 && !handbrakeSliding;
      if ((isCountersteering || isReleased) && preAbsSlip > 0.08) {
        const stabilizeTarget = isCountersteering ? steerDir * 0.85 : 0;
        this.yawRate +=
          (stabilizeTarget - this.yawRate) *
          (1 - Math.exp(-driftCfg.countersteerAssist * 1.45 * dt));
      }

      this.yawRate = clamp(
        this.yawRate,
        -driftCfg.maxDriftYawRate,
        driftCfg.maxDriftYawRate
      );
    }

    const dYaw = this.yawRate * dt;
    this.yaw += dYaw;

    // 9. Inertial Velocity Rotation & Lateral Grip Damping
    // Rotating the chassis by dYaw shifts existing momentum sideways in body coordinates
    // when lateral grip is reduced (handbrake, active drift, or loose park/sand surface).
    const inertialBlend = burnoutActive
      ? 0
      : clamp01(
          Math.max(
            driftEngagement,
            handbrakeSliding ? 1 : 0,
            this.isDrifting ? 1 : 0,
            (1 - surfaceMult) * 2.5
          )
        );

    if (inertialBlend > 0.001 && Math.abs(dYaw) > 1e-6) {
      const cosD = Math.cos(dYaw);
      const sinD = Math.sin(dYaw);
      const inertFwd = fwdSpeed * cosD + latSpeed * sinD;
      const inertLat = -fwdSpeed * sinD + latSpeed * cosD;
      fwdSpeed = lerp(fwdSpeed, inertFwd, inertialBlend);
      latSpeed = lerp(latSpeed, inertLat, inertialBlend);
    }

    // Smooth Pacejka-inspired lateral slip saturation: progressive tire load drop-off past peak slip
    const absLat = Math.abs(latSpeed);
    const slipSatDenom = 1 + Math.max(0, preAbsSlip - 0.16) * 0.85;
    // Hard acceleration plants rear tires slightly (+6% grip); braking unloads rear slightly (-7% grip)
    const axleLoadGripMult = 1 + weightTransfer * 0.18;
    const rawLatForceAccel = (-latSpeed * this.currentLateralGrip * axleLoadGripMult) / slipSatDenom;
    const desiredLatAccel = clamp(
      rawLatForceAccel,
      -effectiveMaxLatAccel,
      effectiveMaxLatAccel
    );
    latSpeed += desiredLatAccel * dt;
    if (absLat < 0.004 && Math.abs(latSpeed) < 0.004) {
      latSpeed = 0;
    }

    // Recompute basis after yaw integration & reconstruct world velocity
    const newSinY = Math.sin(this.yaw);
    const newCosY = Math.cos(this.yaw);
    const newFwdX = newSinY * forwardSign;
    const newFwdZ = newCosY * forwardSign;
    const newLeftX = newCosY * forwardSign;
    const newLeftZ = -newSinY * forwardSign;

    this.vx = newFwdX * fwdSpeed + newLeftX * latSpeed;
    this.vz = newFwdZ * fwdSpeed + newLeftZ * latSpeed;

    // 10. Integrate world position
    this.x += this.vx * dt;
    this.z += this.vz * dt;

    // 11. Exact OBB Collision Resolution with Building Walls, Barriers & Waterline
    const col = this.collisionWorld.resolveOBB(
      this.x,
      this.z,
      specs.halfWidth,
      specs.halfLength,
      this.yaw,
      this.obbScratch
    );

    if (col.collided) {
      this.x += col.pushX;
      this.z += col.pushZ;

      let nx = col.normalX;
      let nz = col.normalZ;
      const nLen = Math.hypot(nx, nz);
      if (nLen > 1e-5) {
        nx /= nLen;
        nz /= nLen;
      } else {
        const pLen = Math.hypot(col.pushX, col.pushZ);
        if (pLen > 1e-5) {
          nx = col.pushX / pLen;
          nz = col.pushZ / pLen;
        }
      }

      const vn = this.vx * nx + this.vz * nz;
      if (vn < 0) {
        const impactSpeed = -vn;
        if (impactSpeed > this.lastImpactSpeed) {
          this.lastImpactSpeed = impactSpeed;
        }

        const restitution = impactSpeed > 1.2 ? cfg.collisionRestitution : 0;
        const tx = -nz;
        const tz = nx;
        const vt = this.vx * tx + this.vz * tz;

        const slideRetention = Math.max(
          0.74,
          1 - cfg.collisionSlideFriction * clamp01(impactSpeed / 14)
        );
        const vnNew = -vn * restitution;
        const vtNew = vt * slideRetention;

        this.vx = nx * vnNew + tx * vtNew;
        this.vz = nz * vnNew + tz * vtNew;

        // Dampen spin on wall hit so collisions feel solid and never spin wildly
        this.yawRate *= 0.4;

        const fwdDotNormal = newFwdX * nx + newFwdZ * nz;
        const fwdDotTangent = newFwdX * tx + newFwdZ * tz;
        if (Math.abs(fwdDotTangent) > 0.25 && impactSpeed > 1.5) {
          const sideSign = Math.sign(fwdDotNormal * fwdDotTangent);
          this.yaw -= sideSign * Math.min(0.035, impactSpeed * 0.0025);
        }

        const clampedImpact = Math.min(impactSpeed, 24);
        const localImpactFwd = -(nx * newFwdX + nz * newFwdZ) * clampedImpact;
        const localImpactLeft = -(nx * newLeftX + nz * newLeftZ) * clampedImpact;
        this.chassisHeaveVel -= clampedImpact * cfg.impactHeaveGain * 14;
        this.chassisPitchVel += localImpactFwd * cfg.impactPitchGain * 14;
        this.chassisRollVel -= localImpactLeft * cfg.impactRollGain * 14;
      }

      fwdSpeed = this.vx * newFwdX + this.vz * newFwdZ;
      latSpeed = this.vx * newLeftX + this.vz * newLeftZ;
    }

    // 12. Multi-Wheel Ground Height & Surface Sampling + Water Guard
    const centerGround = this.collisionWorld.getGroundHeight(this.x, this.z, this.groundScratch);
    if (centerGround.surface === 'water') {
      const backX = this.lastSafeX - this.x;
      const backZ = this.lastSafeZ - this.z;
      const backLen = Math.hypot(backX, backZ);
      this.x = this.lastSafeX;
      this.z = this.lastSafeZ;
      if (backLen > 1e-5) {
        const bnx = backX / backLen;
        const bnz = backZ / backLen;
        const vInto = this.vx * bnx + this.vz * bnz;
        if (vInto < 0) {
          this.vx -= bnx * vInto * (1 + cfg.collisionRestitution);
          this.vz -= bnz * vInto * (1 + cfg.collisionRestitution);
        } else {
          this.vx *= 0.4;
          this.vz *= 0.4;
        }
      } else {
        this.vx = 0;
        this.vz = 0;
      }
      fwdSpeed = this.vx * newFwdX + this.vz * newFwdZ;
      latSpeed = this.vx * newLeftX + this.vz * newLeftZ;
    } else {
      this.lastSafeX = this.x;
      this.lastSafeZ = this.z;
      this.currentSurface = centerGround.surface;
      this.currentGroundHeight = centerGround.height;
    }

    // 13. Evaluate Slip Angle, Drift State (with Hysteresis) & Per-Wheel Telemetry
    const postSpeedKmh = Math.hypot(fwdSpeed, latSpeed) * 3.6;
    this.slipAngle = Math.atan2(latSpeed, Math.max(Math.abs(fwdSpeed), 0.5));
    const absSlip = Math.abs(this.slipAngle);

    if (this.isDrifting) {
      if (
        burnoutActive ||
        postSpeedKmh < driftCfg.minDriftSpeedKmh * 0.7 ||
        absSlip < driftCfg.driftSlipExitRad
      ) {
        this.isDrifting = false;
      }
    } else {
      if (
        !burnoutActive &&
        postSpeedKmh >= driftCfg.minDriftSpeedKmh &&
        absSlip >= driftCfg.driftSlipEnterRad
      ) {
        this.isDrifting = true;
      }
    }

    const rearLocked = handbrake && !burnoutActive && postSpeedKmh > 2.5;
    let rearSlip = 0;
    let frontSlip = 0;

    if (burnoutActive) {
      rearSlip = 1.0;
      frontSlip = 0;
    } else {
      const driftRearSlip =
        postSpeedKmh > 8 ? clamp01((absSlip - 0.1) / 0.44) : 0;
      const handbrakeSlip = rearLocked
        ? clamp01(0.76 + clamp01(postSpeedKmh / 48) * 0.24)
        : 0;
      const brakeRearSlip =
        brakingActive && fwdSpeed > 7 ? clamp01((fwdSpeed - 7) / 22) * 0.58 : 0;

      rearSlip = Math.max(driftRearSlip, handbrakeSlip, brakeRearSlip);

      const driftFrontSlip =
        postSpeedKmh > 16 && absSlip > 0.22
          ? clamp01((absSlip - 0.22) / 0.52) * 0.58
          : 0;
      const looseFrontSlip =
        surfaceMult < 0.8 && postSpeedKmh > 10 && absSlip > 0.1
          ? clamp01((absSlip - 0.1) / 0.45) * 0.46
          : 0;
      const brakeFrontSlip =
        brakingActive && fwdSpeed > 8 ? clamp01((fwdSpeed - 8) / 20) * 0.52 : 0;

      frontSlip = Math.max(driftFrontSlip, looseFrontSlip, brakeFrontSlip);
    }

    this.slipIntensity = clamp01(Math.max(rearSlip, frontSlip));

    // Populate all 4 wheel contact world positions, ground heights & surfaces (0 GC)
    this.updateWheelContactSnapshots(frontSlip, rearSlip, rearLocked);

    const yFL = this.wheelTelemetry[0].contactY;
    const yFR = this.wheelTelemetry[1].contactY;
    const yRL = this.wheelTelemetry[2].contactY;
    const yRR = this.wheelTelemetry[3].contactY;

    const targetGroundY = (yFL + yFR + yRL + yRR) * 0.25;
    const groundStepDelta = targetGroundY - this.prevTargetGroundY;
    this.prevTargetGroundY = targetGroundY;

    // Spring-damper vertical height tracking (smooth curb/pier climb, zero snap teleport!)
    const groundSpringAcc =
      (targetGroundY - this.rootY) * cfg.groundSpringStiffness -
      this.rootVelY * cfg.groundSpringDamping;
    this.rootVelY += groundSpringAcc * dt;
    this.rootY += this.rootVelY * dt;
    this.rootY = clamp(this.rootY, targetGroundY - 0.08, targetGroundY + 0.32);

    if (Math.abs(groundStepDelta) > 0.015) {
      this.chassisHeaveVel -= clamp(groundStepDelta, -0.22, 0.22) * 3.8;
    }

    // Individual 4-wheel vertical suspension travel (keeps each tire planted on curbs/ramps/sidewalks)
    const wheelSmooth = 1 - Math.exp(-26 * dt);
    const targetFL = clamp(yFL - this.rootY, -0.14, 0.16);
    const targetFR = clamp(yFR - this.rootY, -0.14, 0.16);
    const targetRL = clamp(yRL - this.rootY, -0.14, 0.16);
    const targetRR = clamp(yRR - this.rootY, -0.14, 0.16);
    this.wheelOffsetFL += (targetFL - this.wheelOffsetFL) * wheelSmooth;
    this.wheelOffsetFR += (targetFR - this.wheelOffsetFR) * wheelSmooth;
    this.wheelOffsetRL += (targetRL - this.wheelOffsetRL) * wheelSmooth;
    this.wheelOffsetRR += (targetRR - this.wheelOffsetRR) * wheelSmooth;
    this.engineIdlePhase += dt;

    // 14. Live Chassis Spring-Damper Suspension (Pitch, Roll, Heave)
    const rawLongAccel = clamp((fwdSpeed - prevFwdSpeed) / dt, -26, 22);
    const driftRollBias = this.isDrifting
      ? clamp(-latSpeed * this.currentLateralGrip * 0.42, -12, 12)
      : 0;
    const rawLatAccel = clamp(fwdSpeed * this.yawRate + driftRollBias, -26, 26);

    const accelSmooth = 1 - Math.exp(-18 * dt);
    this.smoothedLongAccel += (rawLongAccel - this.smoothedLongAccel) * accelSmooth;
    this.smoothedLatAccel += (rawLatAccel - this.smoothedLatAccel) * accelSmooth;

    const frontAvgY = 0.5 * (yFL + yFR);
    const rearAvgY = 0.5 * (yRL + yRR);
    const leftAvgY = 0.5 * (yFL + yRL);
    const rightAvgY = 0.5 * (yFR + yRR);
    const terrainPitch = clamp(-Math.atan2(frontAvgY - rearAvgY, specs.wheelbase), -0.16, 0.16);
    const terrainRoll = clamp(Math.atan2(leftAvgY - rightAvgY, specs.trackWidth), -0.12, 0.12);

    const dynPitch =
      this.smoothedLongAccel >= 0
        ? -this.smoothedLongAccel * cfg.accelPitchGain
        : -this.smoothedLongAccel * cfg.brakePitchGain;
    const targetPitch = clamp(
      dynPitch + terrainPitch,
      -cfg.maxPitchRad - 0.14,
      cfg.maxPitchRad + 0.14
    );

    const dynRoll = this.smoothedLatAccel * cfg.lateralRollGain;
    const targetRoll = clamp(dynRoll + terrainRoll, -cfg.maxRollRad - 0.1, cfg.maxRollRad + 0.1);

    const targetHeave = clamp(
      -Math.abs(this.smoothedLongAccel) * 0.0008 - (absFwd / maxForwardMs) * 0.014,
      -cfg.maxHeave,
      cfg.maxHeave
    );

    const heaveAcc =
      (targetHeave - this.chassisHeave) * cfg.heaveStiffness -
      this.chassisHeaveVel * cfg.heaveDamping;
    this.chassisHeaveVel += heaveAcc * dt;
    this.chassisHeave = clamp(
      this.chassisHeave + this.chassisHeaveVel * dt,
      -cfg.maxHeave,
      cfg.maxHeave
    );

    const pitchAcc =
      (targetPitch - this.chassisPitch) * cfg.pitchStiffness -
      this.chassisPitchVel * cfg.pitchDamping;
    this.chassisPitchVel += pitchAcc * dt;
    this.chassisPitch = clamp(
      this.chassisPitch + this.chassisPitchVel * dt,
      -cfg.maxPitchRad - 0.16,
      cfg.maxPitchRad + 0.16
    );

    const rollAcc =
      (targetRoll - this.chassisRoll) * cfg.rollStiffness -
      this.chassisRollVel * cfg.rollDamping;
    this.chassisRollVel += rollAcc * dt;
    this.chassisRoll = clamp(
      this.chassisRoll + this.chassisRollVel * dt,
      -cfg.maxRollRad - 0.12,
      cfg.maxRollRad + 0.12
    );

    // 15. Per-Axle Visual Wheel Spin (front rolls freely, rear locks on handbrake & spins fast on burnout!)
    const rollDelta = (fwdSpeed * dt) / specs.wheelRadius;
    const frontDelta = burnoutActive ? 0 : rollDelta;
    const rearDelta = burnoutActive
      ? driftCfg.burnoutWheelSpinRate * dt
      : rearLocked
        ? 0
        : rollDelta;

    this.pendingFrontSpinRad += frontDelta;
    this.pendingRearSpinRad += rearDelta;
    this.forwardSpeed = fwdSpeed;
    this.lateralSpeed = latSpeed;
  }

  private updateWheelContactSnapshots(
    frontSlip: number,
    rearSlip: number,
    rearLocked: boolean
  ): void {
    const specs = this.carRig.specs;
    const sinY = Math.sin(this.yaw);
    const cosY = Math.cos(this.yaw);
    const forwardSign = specs.forwardAxis === '+Z' ? 1 : -1;
    const fwdX = sinY * forwardSign;
    const fwdZ = cosY * forwardSign;
    const leftX = cosY * forwardSign;
    const leftZ = -sinY * forwardSign;

    const fHalfT = specs.frontTrackWidth * 0.5;
    const rHalfT = specs.rearTrackWidth * 0.5;
    const zF = specs.frontAxleZ;
    const zR = specs.rearAxleZ;

    this.writeWheelSlot(
      this.wheelTelemetry[0],
      this.x + fwdX * zF + leftX * fHalfT,
      this.z + fwdZ * zF + leftZ * fHalfT,
      frontSlip,
      false
    );
    this.writeWheelSlot(
      this.wheelTelemetry[1],
      this.x + fwdX * zF - leftX * fHalfT,
      this.z + fwdZ * zF - leftZ * fHalfT,
      frontSlip,
      false
    );
    this.writeWheelSlot(
      this.wheelTelemetry[2],
      this.x + fwdX * zR + leftX * rHalfT,
      this.z + fwdZ * zR + leftZ * rHalfT,
      rearSlip,
      rearLocked
    );
    this.writeWheelSlot(
      this.wheelTelemetry[3],
      this.x + fwdX * zR - leftX * rHalfT,
      this.z + fwdZ * zR - leftZ * rHalfT,
      rearSlip,
      rearLocked
    );
  }

  private writeWheelSlot(
    slot: WheelTelemetry,
    wx: number,
    wz: number,
    slip: number,
    locked: boolean
  ): void {
    const res = this.collisionWorld.getGroundHeight(wx, wz, this.groundScratch);
    slot.contactX = wx;
    slot.contactZ = wz;
    if (res.surface === 'water') {
      slot.contactY = this.currentGroundHeight;
      slot.surface = this.currentSurface;
    } else {
      slot.contactY = res.height;
      slot.surface = res.surface;
    }
    slot.slip = slip;
    slot.locked = locked;
  }

  private updateTransmission(
    dt: number,
    fwdSpeed: number,
    throttle: number,
    reversingActive: boolean
  ): void {
    const cfg = this.config;
    const speedKmh = Math.abs(fwdSpeed) * 3.6;

    if (reversingActive || fwdSpeed < -0.25) {
      this.gear = -1;
      const revTargetRpm = clamp(
        cfg.idleRpm + (speedKmh / Math.max(1, cfg.maxReverseSpeedKmh)) * 0.72,
        cfg.idleRpm,
        0.92
      );
      this.rpm += (revTargetRpm - this.rpm) * (1 - Math.exp(-12 * dt));
      return;
    }

    if (fwdSpeed < 0.25 && throttle <= 0.05) {
      this.gear = 0;
      this.rpm += (cfg.idleRpm - this.rpm) * (1 - Math.exp(-10 * dt));
      return;
    }

    if (this.gear <= 0) {
      this.gear = 1;
    }

    const gearIdx = clamp(this.gear - 1, 0, 5);
    const gearMax = cfg.gearMaxSpeedsKmh[gearIdx];
    const prevGearMax = gearIdx > 0 ? cfg.gearMaxSpeedsKmh[gearIdx - 1] : 0;
    const gearFloor = prevGearMax * 0.52;
    const span = Math.max(12, gearMax - gearFloor);
    const speedRatio = clamp01((speedKmh - gearFloor) / span);
    const wheelRpm = clamp(cfg.idleRpm + speedRatio * (1 - cfg.idleRpm), cfg.idleRpm, 1.0);

    // Automatic upshift & downshift with clean hysteresis + subtle drivetrain shift pitch kick
    if (this.shiftTimer <= 0) {
      if (this.gear < 6 && (wheelRpm >= cfg.shiftUpRpm || speedKmh >= gearMax * 0.96)) {
        this.gear += 1;
        this.shiftTimer = cfg.shiftDurationSec;
        this.rpm = Math.max(cfg.idleRpm + 0.22, this.rpm - 0.24);
        if (throttle > 0.3) {
          this.chassisPitchVel += 0.22 * throttle;
        }
      } else if (
        this.gear > 1 &&
        speedKmh < prevGearMax * 0.74 &&
        wheelRpm <= cfg.shiftDownRpm + 0.14
      ) {
        this.gear -= 1;
        if (speedKmh > 12) {
          this.chassisPitchVel -= 0.1;
        }
      }
    }

    const driftRpmBoost = this.isDrifting && throttle > 0.2 ? 0.12 : 0;
    const targetRpm =
      this.shiftTimer > 0
        ? Math.max(cfg.idleRpm + 0.2, wheelRpm - 0.16)
        : clamp(wheelRpm + throttle * 0.05 + driftRpmBoost, cfg.idleRpm, 1.0);
    this.rpm += (targetRpm - this.rpm) * (1 - Math.exp(-14 * dt));
  }

  private syncRig(forceSteer: boolean): void {
    this.carRig.root.position.set(this.x, this.rootY, this.z);
    this.carRig.root.rotation.y = this.yaw;

    // Subtle visual engine idle micro-rumble when engine is running at standstill/crawl
    // (does not alter physics state so isSettled() remains deterministic)
    let idleHeave = 0;
    let idleRoll = 0;
    const engineRunning =
      typeof this.carRig.isEngineRunning === 'function' ? this.carRig.isEngineRunning() : false;
    if (engineRunning) {
      const idleFade = clamp01(1 - Math.hypot(this.vx, this.vz) / 4.0);
      if (idleFade > 0.01) {
        const p = this.engineIdlePhase;
        idleHeave = Math.sin(p * 42) * 0.0011 * idleFade;
        idleRoll = (Math.sin(p * 27) * 0.0008 + Math.cos(p * 53) * 0.0004) * idleFade;
      }
    }

    this.carRig.setSuspensionPose(
      this.chassisHeave + this.config.rideHeightOffset + idleHeave,
      this.chassisPitch,
      this.chassisRoll + idleRoll
    );
    if (typeof this.carRig.setWheelSuspensionOffsets === 'function') {
      this.carRig.setWheelSuspensionOffsets(
        this.wheelOffsetFL,
        this.wheelOffsetFR,
        this.wheelOffsetRL,
        this.wheelOffsetRR
      );
    }
    this.carRig.setBraking(this.isBraking);
    this.carRig.setReversing(this.isReversing);

    const hasSpin =
      Math.abs(this.pendingFrontSpinRad) > 1e-6 || Math.abs(this.pendingRearSpinRad) > 1e-6;

    if (forceSteer || hasSpin) {
      this.carRig.setSteerAngle(this.steerAngleRad);
      if (hasSpin) {
        if (typeof this.carRig.spinAxles === 'function') {
          this.carRig.spinAxles(this.pendingFrontSpinRad, this.pendingRearSpinRad);
        } else {
          this.carRig.spinWheels(this.pendingFrontSpinRad);
        }
        this.pendingFrontSpinRad = 0;
        this.pendingRearSpinRad = 0;
      }
    } else {
      this.carRig.setSteerAngle(this.steerAngleRad);
    }
  }

  public getPositionX(): number {
    return this.x;
  }

  public getPositionY(): number {
    return this.rootY;
  }

  public getPositionZ(): number {
    return this.z;
  }

  public getVelocityX(): number {
    return this.vx;
  }

  public getVelocityZ(): number {
    return this.vz;
  }

  public getYaw(): number {
    return this.yaw;
  }

  public getSpeedKmh(): number {
    return Math.hypot(this.vx, this.vz) * 3.6;
  }

  public getForwardSpeedMs(): number {
    return this.forwardSpeed;
  }

  public getLastImpactSpeed(): number {
    return this.lastImpactSpeed;
  }

  public getIsDrifting(): boolean {
    return this.isDrifting;
  }

  public getSlipAngle(): number {
    return this.slipAngle;
  }

  public getSlipIntensity(): number {
    return this.slipIntensity;
  }

  public getYawRate(): number {
    return this.yawRate;
  }

  public getSteerAngleRad(): number {
    return this.steerAngleRad;
  }

  /**
   * Injects a tactile spring-damper suspension impulse (e.g. driver boarding or exiting weight shift).
   */
  public applySuspensionImpulse(heaveVel: number, pitchVel = 0, rollVel = 0): void {
    this.chassisHeaveVel += heaveVel;
    this.chassisPitchVel += pitchVel;
    this.chassisRollVel += rollVel;
  }

  /**
   * Shifts world XZ position during Vehicle-vs-Vehicle SAT OBB separation and syncs rig immediately.
   */
  public applyWorldSeparation(dx: number, dz: number): void {
    if (!Number.isFinite(dx) || !Number.isFinite(dz)) return;
    this.x += dx;
    this.z += dz;
    const g = this.collisionWorld.getGroundHeight(this.x, this.z, this.groundScratch);
    if (g.surface !== 'water') {
      this.lastSafeX = this.x;
      this.lastSafeZ = this.z;
    }
    this.carRig.root.position.set(this.x, this.rootY, this.z);
  }

  /**
   * Applies mass-weighted linear & angular rigid-body collision impulse from another vehicle,
   * injecting directional chassis suspension recoil (heave/pitch/roll) so car impacts feel weighty.
   */
  public applyVehicleCollisionImpulse(
    dvx: number,
    dvz: number,
    dYawRate: number,
    impactSpeed: number,
    normalX: number,
    normalZ: number
  ): void {
    this.vx += dvx;
    this.vz += dvz;
    this.yawRate = clamp(this.yawRate + dYawRate, -3.6, 3.6);

    const sinY = Math.sin(this.yaw);
    const cosY = Math.cos(this.yaw);
    const forwardSign = this.carRig.specs.forwardAxis === '+Z' ? 1 : -1;
    const fwdX = sinY * forwardSign;
    const fwdZ = cosY * forwardSign;
    const leftX = cosY * forwardSign;
    const leftZ = -sinY * forwardSign;

    this.forwardSpeed = this.vx * fwdX + this.vz * fwdZ;
    this.lateralSpeed = this.vx * leftX + this.vz * leftZ;

    if (impactSpeed > this.lastImpactSpeed) {
      this.lastImpactSpeed = impactSpeed;
    }

    if (impactSpeed > 0.35) {
      const clampedImpact = Math.min(impactSpeed, 22);
      const localImpactFwd = -(normalX * fwdX + normalZ * fwdZ) * clampedImpact;
      const localImpactLeft = -(normalX * leftX + normalZ * leftZ) * clampedImpact;
      this.chassisHeaveVel -= clampedImpact * this.config.impactHeaveGain * 11;
      this.chassisPitchVel += localImpactFwd * this.config.impactPitchGain * 12;
      this.chassisRollVel -= localImpactLeft * this.config.impactRollGain * 12;
    }

    this.syncRig(false);
  }

  /**
   * Returns true when the vehicle is stationary and its suspension springs have settled,
   * enabling zero-CPU sleep optimization for unoccupied parked fleet vehicles.
   */
  public isSettled(): boolean {
    const speedSq = this.vx * this.vx + this.vz * this.vz;
    if (speedSq > 0.0036) return false; // > 0.06 m/s
    if (Math.abs(this.yawRate) > 0.01) return false;
    if (
      Math.abs(this.chassisHeaveVel) > 0.012 ||
      Math.abs(this.chassisPitchVel) > 0.012 ||
      Math.abs(this.chassisRollVel) > 0.012
    ) {
      return false;
    }
    if (
      Math.abs(this.chassisHeave) > 0.008 ||
      Math.abs(this.chassisPitch) > 0.008 ||
      Math.abs(this.chassisRoll) > 0.008
    ) {
      return false;
    }
    return true;
  }

  /**
   * Returns the 4 pre-allocated wheel telemetry objects [FL, FR, RL, RR] (strictly zero GC).
   */
  public getWheelTelemetry(): readonly [
    WheelTelemetry,
    WheelTelemetry,
    WheelTelemetry,
    WheelTelemetry,
  ] {
    return this.wheelTelemetry;
  }

  public getGearLabel(): string {
    const idx = clamp(this.gear + 1, 0, GEAR_LABELS.length - 1);
    return GEAR_LABELS[idx];
  }

  /**
   * Populates telemetry snapshot in-place (zero allocations).
   */
  public getTelemetry(out: VehicleTelemetry): VehicleTelemetry {
    out.speedKmh = Math.hypot(this.vx, this.vz) * 3.6;
    out.forwardSpeedMs = this.forwardSpeed;
    out.lateralSpeedMs = this.lateralSpeed;
    out.gear = this.gear;
    out.gearLabel = this.getGearLabel();
    out.rpm = this.rpm;
    out.steerAngleRad = this.steerAngleRad;
    out.isBraking = this.isBraking;
    out.isReversing = this.isReversing;
    out.isDrifting = this.isDrifting;
    out.isBurnout = this.isBurnout;
    out.isHandbrake = this.isHandbrake;
    out.slipAngle = this.slipAngle;
    out.slipIntensity = this.slipIntensity;
    out.surface = this.currentSurface;
    out.groundHeight = this.currentGroundHeight;
    return out;
  }

  /**
   * Populates extended Dev-panel mini-telemetry snapshot in-place (zero allocations).
   */
  public getTelemetrySnapshot(out: VehicleTelemetrySnapshot): VehicleTelemetrySnapshot {
    out.speedKmh = Math.hypot(this.vx, this.vz) * 3.6;
    out.gear = this.gear;
    out.gearLabel = this.getGearLabel();
    out.rpm = this.rpm;
    out.slipAngleDeg = (this.slipAngle * 180) / Math.PI;
    out.longitudinalG = this.smoothedLongAccel / 9.81;
    out.lateralG = this.smoothedLatAccel / 9.81;
    out.suspensionTravelM = this.chassisHeave + this.config.rideHeightOffset;
    out.surface = this.currentSurface;
    out.isDrifting = this.isDrifting;
    return out;
  }
}
