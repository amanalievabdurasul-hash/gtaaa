import * as THREE from 'three';
import { dampValue } from '../engine/engineMath';
import type { InputManager } from '../engine/InputManager';
import type {
  CollisionWorld,
  GroundHeightResult,
  RaycastHit,
} from '../physics/CollisionWorld';
import type { VehicleSpecs } from '../vehicles/vehicleMath';
import type { VehicleTelemetry } from '../vehicles/VehiclePhysics';

export interface VehicleCameraRigTarget {
  readonly root: THREE.Group;
  readonly chassisGroup: THREE.Group;
  readonly specs: VehicleSpecs;
}

export interface VehicleCameraPhysicsTarget {
  readonly config: { readonly maxSpeedKmh: number };
  getTelemetry(out: VehicleTelemetry): VehicleTelemetry;
  getPositionX(): number;
  getPositionY(): number;
  getPositionZ(): number;
  getVelocityX(): number;
  getVelocityZ(): number;
  getYaw(): number;
  getForwardSpeedMs(): number;
  getLastImpactSpeed(): number;
}
import {
  AUTO_RECENTER_DELAY_SEC,
  AUTO_RECENTER_MIN_SPEED_KMH,
  CHASE_CAMERA_SPECS,
  CINEMATIC_SHOTS,
  FREE_LOOK_MAX_PITCH_RAD,
  FREE_LOOK_MIN_PITCH_RAD,
  GROUND_MIN_CLEARANCE,
  HOOD_CAMERA_SPEC,
  type VehicleCameraModeDef,
  type VehicleCameraModeId,
  clampCameraAboveGround,
  clampNumber,
  computeAccelPullback,
  computeCameraAntiClipDistance,
  computeDynamicFov,
  computeVelocityAlignedHeading,
  dampAngleRad,
  dampAsymmetricDistance,
  getCameraModeDef,
  getNextCameraModeId,
  wrapAngleRad,
} from './cameraMath';

const FREE_LOOK_SENSITIVITY_YAW = 0.0042;
const FREE_LOOK_SENSITIVITY_PITCH = 0.0034;
const CINEMATIC_SHOT_DURATION_SEC = 5.8;

/**
 * GTA V-grade cinematic vehicle camera controller with 4 view modes
 * (chase_near, chase_far, hood, cinematic), velocity-aligned drift lag,
 * dynamic speed FOV, spring acceleration pullback, collision/high-speed shake,
 * 360° free look with smart auto-recenter, instant look-back, and 3-ray fan wall/ground anti-clipping.
 * Strictly ZERO heap allocations inside update(dt).
 */
export class VehicleCamera {
  private readonly camera: THREE.PerspectiveCamera;
  private carRig: VehicleCameraRigTarget;
  private vehiclePhysics: VehicleCameraPhysicsTarget;
  private readonly collisionWorld: CollisionWorld;

  private mode: VehicleCameraModeId = 'chase_near';

  // Smooth chase & orbit state
  private followHeading = 0;
  private orbitYawOffset = 0;
  private orbitPitch = CHASE_CAMERA_SPECS.chase_near.defaultPitchRad;
  private timeSinceLookInput = 0;
  private currentHorizDist = CHASE_CAMERA_SPECS.chase_near.distance;
  private currentPullback = 0;
  private currentReverseLift = 0;
  private prevForwardSpeedMs = 0;
  private smoothedLongAccel = 0;
  private wasLookBack = false;

  // Cinematic shot state
  private cinematicShotIndex = 0;
  private cinematicShotTimer = 0;
  private cinematicSweepAngle = 0;
  private cinematicCurDist = 4.5;

  // Micro-shake state (high-speed rumble + building impact impulse)
  private shakeClock = 0;
  private impactShakeEnergy = 0;

  // Pre-allocated scratch buffers (strictly 0 GC in hot update loop)
  private readonly pivotScratch = new THREE.Vector3();
  private readonly desiredPosScratch = new THREE.Vector3();
  private readonly desiredLookScratch = new THREE.Vector3();
  private readonly currentPosScratch = new THREE.Vector3();
  private readonly currentLookScratch = new THREE.Vector3();
  private readonly hoodLocalPos = new THREE.Vector3();
  private readonly hoodLocalLook = new THREE.Vector3();
  private readonly hoodWorldPos = new THREE.Vector3();
  private readonly hoodWorldLook = new THREE.Vector3();
  private readonly hoodUpLocal = new THREE.Vector3();
  private readonly hoodUpWorld = new THREE.Vector3();
  private readonly chassisQuatScratch = new THREE.Quaternion();
  private readonly shakeOffsetScratch = new THREE.Vector3();

  private readonly telemetryScratch: VehicleTelemetry = {
    speedKmh: 0,
    forwardSpeedMs: 0,
    lateralSpeedMs: 0,
    gear: 0,
    gearLabel: 'N',
    rpm: 0.14,
    steerAngleRad: 0,
    isBraking: false,
    isReversing: false,
    isDrifting: false,
    isBurnout: false,
    isHandbrake: false,
    slipAngle: 0,
    slipIntensity: 0,
    surface: 'road',
    groundHeight: 0,
  };

  private readonly rayHitScratch: RaycastHit = {
    hit: false,
    distance: 0,
    hitX: 0,
    hitZ: 0,
    normalX: 0,
    normalZ: 0,
    colliderType: null,
    colliderId: null,
  };

  private readonly groundScratch: GroundHeightResult = {
    height: 0,
    surface: 'road',
  };
  private sensitivityMultiplier = 1.0;

  constructor(
    camera: THREE.PerspectiveCamera,
    carRig: VehicleCameraRigTarget,
    vehiclePhysics: VehicleCameraPhysicsTarget,
    collisionWorld: CollisionWorld
  ) {
    this.camera = camera;
    this.carRig = carRig;
    this.vehiclePhysics = vehiclePhysics;
    this.collisionWorld = collisionWorld;
    this.snapToCar();
  }

  /**
   * Dynamically retargets the vehicle camera to any fleet vehicle.
   */
  public setTargetVehicle(
    carRig: VehicleCameraRigTarget,
    vehiclePhysics: VehicleCameraPhysicsTarget
  ): void {
    this.carRig = carRig;
    this.vehiclePhysics = vehiclePhysics;
    this.snapToCar();
  }

  public getMode(): VehicleCameraModeId {
    return this.mode;
  }

  public getModeDef(): VehicleCameraModeDef {
    return getCameraModeDef(this.mode);
  }

  public setMode(nextMode: VehicleCameraModeId): VehicleCameraModeDef {
    if (this.mode !== nextMode) {
      this.mode = nextMode;
      if (nextMode === 'chase_near' || nextMode === 'chase_far') {
        this.orbitYawOffset = 0;
        this.orbitPitch = CHASE_CAMERA_SPECS[nextMode].defaultPitchRad;
        this.timeSinceLookInput = 0;
      } else if (nextMode === 'cinematic') {
        this.cinematicShotIndex = 0;
        this.cinematicShotTimer = 0;
        this.cinematicSweepAngle = 0;
        this.pickClearCinematicShot(0);
      }
      this.snapToCar();
    }
    return this.getModeDef();
  }

  public cycleMode(): VehicleCameraModeDef {
    const next = getNextCameraModeId(this.mode);
    return this.setMode(next);
  }

  public triggerImpactShake(impactSpeedMs: number): void {
    if (impactSpeedMs <= 2.0) return;
    const energy = clampNumber((impactSpeedMs - 2.0) / 13.0, 0.14, 1.0);
    if (energy > this.impactShakeEnergy) {
      this.impactShakeEnergy = energy;
    }
  }

  /**
   * Returns current horizontal look heading of the vehicle camera (for seamless exit yaw sync).
   */
  public getLookYaw(): number {
    return wrapAngleRad(this.followHeading + this.orbitYawOffset);
  }

  /**
   * Instantly frames the vehicle cleanly without transition lag (on spawn, mode enter, or car reset).
   * When alignYaw is provided (e.g. from PlayerCamera on boarding), preserves the horizontal look angle
   * gently within ±115° so the camera never whips 180° around when entering a car.
   */
  public snapToCar(alignYaw?: number): void {
    const carYaw = wrapAngleRad(this.vehiclePhysics.getYaw());
    this.followHeading = carYaw;
    if (alignYaw !== undefined && (this.mode === 'chase_near' || this.mode === 'chase_far')) {
      const rel = wrapAngleRad(alignYaw - carYaw);
      this.orbitYawOffset = clampNumber(rel, -2.0, 2.0);
    } else {
      this.orbitYawOffset = 0;
    }
    this.timeSinceLookInput = 0;
    this.currentPullback = 0;
    this.currentReverseLift = 0;
    this.wasLookBack = false;
    this.prevForwardSpeedMs = this.vehiclePhysics.getForwardSpeedMs();
    this.smoothedLongAccel = 0;

    if (this.mode === 'chase_near' || this.mode === 'chase_far') {
      const spec = CHASE_CAMERA_SPECS[this.mode];
      this.orbitPitch = spec.defaultPitchRad;
      this.currentHorizDist = spec.distance * Math.cos(spec.defaultPitchRad);
    }

    this.updateInternal(0, 0, 0, false, true);
  }

  public update(dt: number, input: InputManager): void {
    this.updateInternal(dt, input.lookDeltaX, input.lookDeltaY, input.lookBack, false);
  }

  private updateInternal(
    dt: number,
    lookDeltaX: number,
    lookDeltaY: number,
    lookBack: boolean,
    snap: boolean
  ): void {
    const tel = this.vehiclePhysics.getTelemetry(this.telemetryScratch);
    const carX = this.vehiclePhysics.getPositionX();
    const carY = this.vehiclePhysics.getPositionY();
    const carZ = this.vehiclePhysics.getPositionZ();
    const carYaw = wrapAngleRad(this.vehiclePhysics.getYaw());
    const vx = this.vehiclePhysics.getVelocityX();
    const vz = this.vehiclePhysics.getVelocityZ();

    // Update smoothed longitudinal acceleration & impact/speed camera shake
    if (dt > 0) {
      const rawAccel = clampNumber((tel.forwardSpeedMs - this.prevForwardSpeedMs) / dt, -22, 18);
      this.smoothedLongAccel = dampValue(this.smoothedLongAccel, rawAccel, 8.5, dt);
      this.prevForwardSpeedMs = tel.forwardSpeedMs;

      const lastImpact = this.vehiclePhysics.getLastImpactSpeed();
      if (lastImpact > 2.0) {
        this.triggerImpactShake(lastImpact);
      }
      this.impactShakeEnergy *= Math.exp(-6.5 * dt);
      if (this.impactShakeEnergy < 0.004) {
        this.impactShakeEnergy = 0;
      }
      this.shakeClock += dt;
    }

    this.computeShakeOffset(tel.speedKmh, this.shakeOffsetScratch);

    // Dispatch to active camera mode
    let targetFov: number;
    if (this.mode === 'hood') {
      this.updateHoodMode(lookBack);
      targetFov = computeDynamicFov(
        'hood',
        tel.speedKmh,
        this.vehiclePhysics.config.maxSpeedKmh,
        tel.isBraking
      );
    } else if (this.mode === 'cinematic') {
      this.camera.up.set(0, 1, 0);
      const shotFov = this.updateCinematicMode(dt, carX, carY, carZ, carYaw, lookBack, snap);
      targetFov = computeDynamicFov(
        'cinematic',
        tel.speedKmh,
        this.vehiclePhysics.config.maxSpeedKmh,
        tel.isBraking,
        shotFov
      );
    } else {
      this.camera.up.set(0, 1, 0);
      this.updateChaseMode(
        dt,
        this.mode,
        carX,
        carY,
        carZ,
        carYaw,
        vx,
        vz,
        tel,
        lookDeltaX,
        lookDeltaY,
        lookBack,
        snap
      );
      targetFov = computeDynamicFov(
        this.mode,
        tel.speedKmh,
        this.vehiclePhysics.config.maxSpeedKmh,
        tel.isBraking
      );
    }

    this.wasLookBack = lookBack;

    // Smooth dynamic speed-sensitive FOV (instant on snap)
    if (snap || dt <= 0) {
      if (Math.abs(this.camera.fov - targetFov) > 0.01) {
        this.camera.fov = targetFov;
        this.camera.updateProjectionMatrix();
      }
    } else {
      const nextFov = dampValue(this.camera.fov, targetFov, 5.2, dt);
      if (Math.abs(nextFov - this.camera.fov) > 0.02) {
        this.camera.fov = nextFov;
        this.camera.updateProjectionMatrix();
      }
    }
  }

  private computeShakeOffset(speedKmh: number, out: THREE.Vector3): void {
    const highSpeedAmp =
      speedKmh > 170 ? clampNumber((speedKmh - 170) / 60, 0, 1) * 0.018 : 0;
    const impactAmp = this.impactShakeEnergy * 0.19;
    const totalAmp = highSpeedAmp + impactAmp;

    if (totalAmp <= 1e-4) {
      out.set(0, 0, 0);
      return;
    }

    const t = this.shakeClock;
    const sx = (Math.sin(t * 47.3) * 0.65 + Math.cos(t * 73.1) * 0.35) * totalAmp;
    const sy = (Math.cos(t * 53.9) * 0.7 + Math.sin(t * 89.7) * 0.3) * totalAmp * 0.85;
    const sz = Math.sin(t * 39.1) * impactAmp * 0.45;
    out.set(sx, sy, sz);
  }

  public setSensitivityMultiplier(mult: number): void {
    this.sensitivityMultiplier = clampNumber(mult, 0.5, 2.0);
  }

  private updateChaseMode(
    dt: number,
    mode: 'chase_near' | 'chase_far',
    carX: number,
    carY: number,
    carZ: number,
    carYaw: number,
    vx: number,
    vz: number,
    tel: VehicleTelemetry,
    lookDeltaX: number,
    lookDeltaY: number,
    lookBack: boolean,
    snap: boolean
  ): void {
    const spec = CHASE_CAMERA_SPECS[mode];
    const lookBackToggled = lookBack !== this.wasLookBack;

    // 1. Free-look orbit input (mouse drag on PC or multi-touch swipe on Mobile)
    if (!lookBack) {
      if (lookDeltaX !== 0 || lookDeltaY !== 0) {
        const sens = this.sensitivityMultiplier;
        this.orbitYawOffset = wrapAngleRad(
          this.orbitYawOffset - lookDeltaX * FREE_LOOK_SENSITIVITY_YAW * sens
        );
        this.orbitPitch = clampNumber(
          this.orbitPitch + lookDeltaY * FREE_LOOK_SENSITIVITY_PITCH * sens,
          FREE_LOOK_MIN_PITCH_RAD,
          FREE_LOOK_MAX_PITCH_RAD
        );
        this.timeSinceLookInput = 0;
      } else if (dt > 0) {
        this.timeSinceLookInput += dt;
        // Auto-recenter smoothly after 1.8s ONLY while moving (> 3 km/h); stay parked when stationary!
        if (
          tel.speedKmh > AUTO_RECENTER_MIN_SPEED_KMH &&
          this.timeSinceLookInput >= AUTO_RECENTER_DELAY_SEC
        ) {
          this.orbitYawOffset = dampAngleRad(this.orbitYawOffset, 0, 3.8, dt);
          this.orbitPitch = dampValue(this.orbitPitch, spec.defaultPitchRad, 3.6, dt);
        }
      }
    }

    // 2. Velocity-aligned chase heading (shows sleek 3/4 drift angle; never flips 180° in Reverse)
    const desiredHeading = computeVelocityAlignedHeading(
      carYaw,
      vx,
      vz,
      tel.forwardSpeedMs,
      tel.isReversing,
      tel.isDrifting
    );

    if (snap || dt <= 0) {
      this.followHeading = desiredHeading;
    } else {
      const headingLambda = tel.isDrifting
        ? 3.1
        : tel.isReversing
          ? 3.6
          : tel.speedKmh > 18
            ? 5.6
            : 4.2;
      this.followHeading = dampAngleRad(this.followHeading, desiredHeading, headingLambda, dt);
    }

    // 3. Effective viewing azimuth & pitch (Look Back flips instantly to front looking rear!)
    const effectiveHeading = lookBack
      ? wrapAngleRad(carYaw + Math.PI)
      : wrapAngleRad(this.followHeading + this.orbitYawOffset);
    const effectivePitch = lookBack
      ? Math.max(0.08, spec.defaultPitchRad * 0.85)
      : this.orbitPitch;

    // 4. Spring longitudinal pull-back (accel pull-back + brake tuck-in) & reverse parking lift
    const targetPullback = lookBack
      ? 0
      : computeAccelPullback(this.smoothedLongAccel, tel.isBraking, spec.pullbackMax);
    const targetReverseLift = tel.isReversing && !lookBack ? 0.36 : 0;

    if (snap || dt <= 0) {
      this.currentPullback = targetPullback;
      this.currentReverseLift = targetReverseLift;
    } else {
      this.currentPullback = dampValue(this.currentPullback, targetPullback, 6.2, dt);
      this.currentReverseLift = dampValue(this.currentReverseLift, targetReverseLift, 4.5, dt);
    }

    // Class-adaptive chase framing (SUV/Van pull back & elevate slightly so tall roofs never block the road!)
    const distMult = this.carRig.specs.chaseCamDistanceMultiplier ?? 1.0;
    const heightBonus = this.carRig.specs.chaseCamHeightOffset ?? 0.0;

    // Gentle portrait distance expansion so car sits nicely above mobile touch pedals
    const portraitFactor = this.camera.aspect < 1 ? Math.min(1, 1 - this.camera.aspect) : 0;
    const desiredTotalDist =
      spec.distance * distMult + portraitFactor * 2.1 + this.currentPullback;

    // Pivot just above the active vehicle roof center
    const pivotY = carY + spec.lookHeight + heightBonus + this.currentReverseLift;
    this.pivotScratch.set(carX, pivotY, carZ);

    // Direction FROM pivot TO camera behind effectiveHeading
    const fwdX = Math.sin(effectiveHeading);
    const fwdZ = Math.cos(effectiveHeading);
    const backX = -fwdX;
    const backZ = -fwdZ;

    const cosPitch = Math.cos(effectivePitch);
    const sinPitch = Math.sin(effectivePitch);
    const desiredHorizDist = Math.max(1.2, desiredTotalDist * cosPitch);
    const baseHeightBonus = (spec.height - spec.lookHeight) * 0.55 + heightBonus * 0.35;
    const desiredVertOffset = desiredTotalDist * sinPitch + baseHeightBonus;

    // 5. 3-Ray Fan Anti-Clipping against buildings, boundaries & parapets (zero GC)
    const safeHorizDist = computeCameraAntiClipDistance(
      carX,
      carZ,
      backX,
      backZ,
      desiredHorizDist,
      this.collisionWorld,
      this.rayHitScratch
    );

    if (snap || lookBackToggled || dt <= 0) {
      this.currentHorizDist = safeHorizDist;
    } else {
      const dampedDist = dampAsymmetricDistance(
        this.currentHorizDist,
        safeHorizDist,
        dt,
        42,
        4.2
      );
      // Hard safety ceiling: never lag inside a wall on fast turns!
      this.currentHorizDist = dampedDist > safeHorizDist ? safeHorizDist : dampedDist;
    }

    const distRatio = this.currentHorizDist / Math.max(0.5, desiredHorizDist);
    const desiredCamX = carX + backX * this.currentHorizDist;
    const desiredCamZ = carZ + backZ * this.currentHorizDist;
    const rawCamY = pivotY + desiredVertOffset * (0.45 + 0.55 * distRatio);
    const safeCamY = clampCameraAboveGround(
      desiredCamX,
      rawCamY,
      desiredCamZ,
      this.collisionWorld,
      this.groundScratch,
      GROUND_MIN_CLEARANCE
    );

    this.desiredPosScratch.set(desiredCamX, safeCamY, desiredCamZ);

    // Look point slightly ahead of the car along effectiveHeading (reduces while manually orbiting)
    const orbitAtten = lookBack
      ? 0.55
      : Math.max(0.25, Math.cos(this.orbitYawOffset) * 0.5 + 0.5);
    const lookAhead = spec.lookAhead * orbitAtten;
    const portraitLookLift = portraitFactor * 0.26;
    this.desiredLookScratch.set(
      carX + fwdX * lookAhead,
      carY + spec.lookHeight + heightBonus - portraitLookLift + (lookBack ? 0.1 : 0),
      carZ + fwdZ * lookAhead
    );

    if (snap || lookBackToggled || dt <= 0) {
      this.currentPosScratch.copy(this.desiredPosScratch);
      this.currentLookScratch.copy(this.desiredLookScratch);
    } else {
      // If wall raycast tightened distance, pull camera position immediately so zero wall clip occurs
      const posLambda = safeHorizDist < desiredHorizDist - 0.05 ? 36.0 : 12.5;
      this.currentPosScratch.x = dampValue(
        this.currentPosScratch.x,
        this.desiredPosScratch.x,
        posLambda,
        dt
      );
      this.currentPosScratch.y = dampValue(
        this.currentPosScratch.y,
        this.desiredPosScratch.y,
        posLambda,
        dt
      );
      this.currentPosScratch.z = dampValue(
        this.currentPosScratch.z,
        this.desiredPosScratch.z,
        posLambda,
        dt
      );

      // Final ground safety check after smoothing
      this.currentPosScratch.y = clampCameraAboveGround(
        this.currentPosScratch.x,
        this.currentPosScratch.y,
        this.currentPosScratch.z,
        this.collisionWorld,
        this.groundScratch,
        GROUND_MIN_CLEARANCE
      );

      this.currentLookScratch.x = dampValue(
        this.currentLookScratch.x,
        this.desiredLookScratch.x,
        15.0,
        dt
      );
      this.currentLookScratch.y = dampValue(
        this.currentLookScratch.y,
        this.desiredLookScratch.y,
        15.0,
        dt
      );
      this.currentLookScratch.z = dampValue(
        this.currentLookScratch.z,
        this.desiredLookScratch.z,
        15.0,
        dt
      );
    }

    this.camera.position.copy(this.currentPosScratch).add(this.shakeOffsetScratch);
    this.desiredLookScratch.copy(this.currentLookScratch).addScaledVector(this.shakeOffsetScratch, 0.35);
    this.camera.lookAt(this.desiredLookScratch);
  }

  /**
   * Mode 3: First-person Hood camera tightly locked to CarRig.chassisGroup so real suspension
   * pitch/roll/heave and the gleaming sculpted hood edge are directly visible!
   */
  private updateHoodMode(lookBack: boolean): void {
    // Ensure chassisGroup world matrix reflects the latest suspension pose from this tick
    this.carRig.root.updateMatrixWorld(true);
    const chassisMatrix = this.carRig.chassisGroup.matrixWorld;
    const hoodOff = this.carRig.specs.hoodCamOffset;

    if (lookBack) {
      this.hoodLocalPos.set(
        hoodOff ? hoodOff.x : HOOD_CAMERA_SPEC.backPosX,
        hoodOff ? hoodOff.backY : HOOD_CAMERA_SPEC.backPosY,
        hoodOff ? hoodOff.backZ : HOOD_CAMERA_SPEC.backPosZ
      );
      this.hoodLocalLook.set(
        HOOD_CAMERA_SPEC.backLookX,
        hoodOff ? hoodOff.backY - 0.18 : HOOD_CAMERA_SPEC.backLookY,
        HOOD_CAMERA_SPEC.backLookZ
      );
    } else {
      this.hoodLocalPos.set(
        hoodOff ? hoodOff.x : HOOD_CAMERA_SPEC.localPosX,
        hoodOff ? hoodOff.y : HOOD_CAMERA_SPEC.localPosY,
        hoodOff ? hoodOff.z : HOOD_CAMERA_SPEC.localPosZ
      );
      this.hoodLocalLook.set(
        HOOD_CAMERA_SPEC.localLookX,
        hoodOff ? hoodOff.lookY : HOOD_CAMERA_SPEC.localLookY,
        HOOD_CAMERA_SPEC.localLookZ
      );
    }

    this.hoodWorldPos.copy(this.hoodLocalPos).applyMatrix4(chassisMatrix);
    this.hoodWorldLook.copy(this.hoodLocalLook).applyMatrix4(chassisMatrix);

    // Subtle chassis roll coupling (65%) so body roll feels tactile without horizon vertigo
    this.carRig.chassisGroup.getWorldQuaternion(this.chassisQuatScratch);
    this.hoodUpWorld.set(0, 1, 0).applyQuaternion(this.chassisQuatScratch);
    this.hoodUpLocal.set(0, 1, 0).lerp(this.hoodUpWorld, 0.65).normalize();
    this.camera.up.copy(this.hoodUpLocal);

    // Add crisp road/impact micro-shake
    this.hoodWorldPos.addScaledVector(this.shakeOffsetScratch, 0.55);
    this.hoodWorldLook.addScaledVector(this.shakeOffsetScratch, 0.25);

    this.camera.position.copy(this.hoodWorldPos);
    this.camera.lookAt(this.hoodWorldLook);
  }

  private pickClearCinematicShot(startIndex: number): void {
    const carX = this.vehiclePhysics.getPositionX();
    const carZ = this.vehiclePhysics.getPositionZ();
    const carYaw = wrapAngleRad(this.vehiclePhysics.getYaw());
    const sinY = Math.sin(carYaw);
    const cosY = Math.cos(carYaw);

    for (let attempt = 0; attempt < CINEMATIC_SHOTS.length; attempt++) {
      const idx = (startIndex + attempt) % CINEMATIC_SHOTS.length;
      const shot = CINEMATIC_SHOTS[idx];
      const worldOffX = cosY * shot.localOffsetX + sinY * shot.localOffsetZ;
      const worldOffZ = -sinY * shot.localOffsetX + cosY * shot.localOffsetZ;
      const desiredHoriz = Math.hypot(worldOffX, worldOffZ);
      const safeHoriz = computeCameraAntiClipDistance(
        carX,
        carZ,
        worldOffX,
        worldOffZ,
        desiredHoriz,
        this.collisionWorld,
        this.rayHitScratch
      );
      if (safeHoriz >= desiredHoriz * 0.72) {
        this.cinematicShotIndex = idx;
        this.cinematicCurDist = safeHoriz;
        return;
      }
    }
    this.cinematicShotIndex = startIndex % CINEMATIC_SHOTS.length;
  }

  /**
   * Mode 4: GTA V-style Cinematic camera cycling dramatic angles every ~5.8s,
   * automatically avoiding buildings and ground via 3-ray anti-clipping.
   */
  private updateCinematicMode(
    dt: number,
    carX: number,
    carY: number,
    carZ: number,
    carYaw: number,
    lookBack: boolean,
    snap: boolean
  ): number {
    let switchedShot = snap;
    if (dt > 0 && !lookBack) {
      this.cinematicShotTimer += dt;
      if (this.cinematicShotTimer >= CINEMATIC_SHOT_DURATION_SEC) {
        this.cinematicShotTimer = 0;
        this.cinematicSweepAngle = 0;
        this.pickClearCinematicShot((this.cinematicShotIndex + 1) % CINEMATIC_SHOTS.length);
        switchedShot = true;
      }
    }

    const shot = CINEMATIC_SHOTS[this.cinematicShotIndex];
    if (dt > 0 && !lookBack) {
      this.cinematicSweepAngle += shot.sweepRateRad * dt;
    }

    const activeYaw = lookBack
      ? wrapAngleRad(carYaw + Math.PI)
      : wrapAngleRad(carYaw + this.cinematicSweepAngle);
    const sinY = Math.sin(activeYaw);
    const cosY = Math.cos(activeYaw);

    const offX = lookBack ? 0 : shot.localOffsetX;
    const offY = lookBack ? 2.0 : shot.localOffsetY;
    const offZ = lookBack ? -5.8 : shot.localOffsetZ;

    const worldOffX = cosY * offX + sinY * offZ;
    const worldOffZ = -sinY * offX + cosY * offZ;
    const desiredHoriz = Math.max(1.4, Math.hypot(worldOffX, worldOffZ));

    const safeHoriz = computeCameraAntiClipDistance(
      carX,
      carZ,
      worldOffX,
      worldOffZ,
      desiredHoriz,
      this.collisionWorld,
      this.rayHitScratch
    );

    // If current cinematic shot gets squeezed tightly by a building, switch immediately to an open shot!
    if (!lookBack && !switchedShot && safeHoriz < desiredHoriz * 0.48 && this.cinematicShotTimer > 0.7) {
      this.cinematicShotTimer = 0;
      this.cinematicSweepAngle = 0;
      this.pickClearCinematicShot((this.cinematicShotIndex + 1) % CINEMATIC_SHOTS.length);
    }

    if (switchedShot || dt <= 0) {
      this.cinematicCurDist = safeHoriz;
    } else {
      const damped = dampAsymmetricDistance(this.cinematicCurDist, safeHoriz, dt, 40, 3.8);
      this.cinematicCurDist = damped > safeHoriz ? safeHoriz : damped;
    }

    const scale = this.cinematicCurDist / desiredHoriz;
    const camX = carX + worldOffX * scale;
    const camZ = carZ + worldOffZ * scale;
    const rawCamY = carY + offY;
    const camY = clampCameraAboveGround(
      camX,
      rawCamY,
      camZ,
      this.collisionWorld,
      this.groundScratch,
      GROUND_MIN_CLEARANCE
    );

    const lookLocalX = lookBack ? 0 : shot.lookOffsetX;
    const lookLocalY = lookBack ? 1.15 : shot.lookOffsetY;
    const lookLocalZ = lookBack ? -2.2 : shot.lookOffsetZ;
    const lookWorldX = carX + cosY * lookLocalX + sinY * lookLocalZ;
    const lookWorldZ = carZ - sinY * lookLocalX + cosY * lookLocalZ;

    this.desiredPosScratch.set(camX, camY, camZ);
    this.desiredLookScratch.set(lookWorldX, carY + lookLocalY, lookWorldZ);

    if (switchedShot || dt <= 0) {
      this.currentPosScratch.copy(this.desiredPosScratch);
      this.currentLookScratch.copy(this.desiredLookScratch);
    } else {
      const lambda = safeHoriz < desiredHoriz - 0.05 ? 32 : 8.5;
      this.currentPosScratch.x = dampValue(
        this.currentPosScratch.x,
        this.desiredPosScratch.x,
        lambda,
        dt
      );
      this.currentPosScratch.y = dampValue(
        this.currentPosScratch.y,
        this.desiredPosScratch.y,
        lambda,
        dt
      );
      this.currentPosScratch.z = dampValue(
        this.currentPosScratch.z,
        this.desiredPosScratch.z,
        lambda,
        dt
      );
      this.currentPosScratch.y = clampCameraAboveGround(
        this.currentPosScratch.x,
        this.currentPosScratch.y,
        this.currentPosScratch.z,
        this.collisionWorld,
        this.groundScratch,
        GROUND_MIN_CLEARANCE
      );

      this.currentLookScratch.x = dampValue(
        this.currentLookScratch.x,
        this.desiredLookScratch.x,
        12.0,
        dt
      );
      this.currentLookScratch.y = dampValue(
        this.currentLookScratch.y,
        this.desiredLookScratch.y,
        12.0,
        dt
      );
      this.currentLookScratch.z = dampValue(
        this.currentLookScratch.z,
        this.desiredLookScratch.z,
        12.0,
        dt
      );
    }

    this.camera.position.copy(this.currentPosScratch).addScaledVector(this.shakeOffsetScratch, 0.6);
    this.camera.lookAt(this.currentLookScratch);

    return lookBack ? 58 : shot.fov;
  }
}
