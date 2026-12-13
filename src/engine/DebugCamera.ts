import * as THREE from 'three';
import {
  UnifiedAxisInput,
  Vec3Like,
  clampPitch,
  computeFreeFlyVelocity,
  dampValue,
} from './engineMath';
import { InputManager } from './InputManager';

export interface DebugCameraOptions {
  fov?: number;
  near?: number;
  far?: number;
  baseSpeed?: number;
  boostMultiplier?: number;
  lookSensitivity?: number;
  positionDamping?: number;
  rotationDamping?: number;
  minHeight?: number;
  initialPosition?: { x: number; y: number; z: number };
  initialLookTarget?: { x: number; y: number; z: number };
}

const DEFAULT_POSITION = new THREE.Vector3(-150, 118, -215);
const DEFAULT_LOOK_TARGET = new THREE.Vector3(15, 22, 130);

/**
 * Smooth free-fly debug camera consuming exclusively unified virtual axes
 * from InputManager (device-agnostic across PC keyboard/mouse and mobile touch).
 */
export class DebugCamera {
  public readonly camera: THREE.PerspectiveCamera;

  private baseSpeed: number;
  private readonly minSpeed = 6;
  private readonly maxSpeed = 80;
  private readonly boostMultiplier: number;
  private readonly lookSensitivity: number;
  private sensitivityMultiplier = 1.0;
  private readonly positionDamping: number;
  private readonly rotationDamping: number;
  private readonly minHeight: number;
  private readonly baseFov: number;

  private targetYaw = 0;
  private targetPitch = 0;
  private currentYaw = 0;
  private currentPitch = 0;

  private readonly defaultPosition: THREE.Vector3;
  private readonly defaultYaw: number;
  private readonly defaultPitch: number;

  private resetting = false;

  // Pre-allocated scratch buffers (zero GC per frame)
  private readonly velocity: Vec3Like = { x: 0, y: 0, z: 0 };
  private readonly desiredVelocity: Vec3Like = { x: 0, y: 0, z: 0 };
  private readonly axisScratch: UnifiedAxisInput = {
    moveX: 0,
    moveY: 0,
    vertical: 0,
    boost: false,
  };

  constructor(aspect: number, options: DebugCameraOptions = {}) {
    this.baseFov = options.fov ?? 58;
    this.baseSpeed = options.baseSpeed ?? 42;
    this.boostMultiplier = options.boostMultiplier ?? 3.2;
    this.lookSensitivity = options.lookSensitivity ?? 0.0034;
    this.positionDamping = options.positionDamping ?? 10.5;
    this.rotationDamping = options.rotationDamping ?? 18.0;
    this.minHeight = options.minHeight ?? 0.85;

    this.camera = new THREE.PerspectiveCamera(
      this.baseFov,
      aspect,
      options.near ?? 0.25,
      options.far ?? 4800
    );
    this.camera.rotation.order = 'YXZ';

    this.defaultPosition = options.initialPosition
      ? new THREE.Vector3(
          options.initialPosition.x,
          options.initialPosition.y,
          options.initialPosition.z
        )
      : DEFAULT_POSITION.clone();

    const lookTarget = options.initialLookTarget
      ? new THREE.Vector3(
          options.initialLookTarget.x,
          options.initialLookTarget.y,
          options.initialLookTarget.z
        )
      : DEFAULT_LOOK_TARGET;

    this.camera.position.copy(this.defaultPosition);
    this.camera.lookAt(lookTarget);
    this.defaultYaw = this.camera.rotation.y;
    this.defaultPitch = clampPitch(this.camera.rotation.x);

    // Optional URL inspection pose (?cam=x,y,z,tx,ty,tz) — defaults unchanged when absent
    if (typeof window !== 'undefined' && window.location.search) {
      const camParam = new URLSearchParams(window.location.search).get('cam');
      if (camParam) {
        const nums = camParam.split(',').map(Number);
        if (nums.length >= 6 && nums.every(Number.isFinite)) {
          this.camera.position.set(nums[0], nums[1], nums[2]);
          this.camera.lookAt(nums[3], nums[4], nums[5]);
        }
      }
    }

    this.currentYaw = this.camera.rotation.y;
    this.currentPitch = clampPitch(this.camera.rotation.x);
    this.targetYaw = this.currentYaw;
    this.targetPitch = this.currentPitch;
    this.applyRotation();
  }

  public resize(aspect: number): void {
    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();
  }

  public resetView(): void {
    this.resetting = true;
    this.targetYaw = this.defaultYaw;
    this.targetPitch = this.defaultPitch;
    this.velocity.x = 0;
    this.velocity.y = 0;
    this.velocity.z = 0;
  }

  /**
   * Adopts the current camera transform (e.g. when transitioning from Drive follow camera to FreeCam)
   * without snapping back to spawn.
   */
  public syncFromCurrentCamera(): void {
    this.camera.rotation.order = 'YXZ';
    this.currentYaw = this.camera.rotation.y;
    this.currentPitch = clampPitch(this.camera.rotation.x);
    this.targetYaw = this.currentYaw;
    this.targetPitch = this.currentPitch;
    this.velocity.x = 0;
    this.velocity.y = 0;
    this.velocity.z = 0;
    this.resetting = false;
    this.applyRotation();
  }

  public getCurrentSpeed(): number {
    return Math.hypot(this.velocity.x, this.velocity.y, this.velocity.z);
  }

  public setSensitivityMultiplier(mult: number): void {
    this.sensitivityMultiplier = THREE.MathUtils.clamp(mult, 0.5, 2.0);
  }

  public update(dt: number, input: InputManager): void {
    if (input.consumeActionPress('reset')) {
      this.resetView();
    }

    // Optional scroll wheel speed tuning on desktop
    const wheelDelta = input.consumeWheelDelta();
    if (wheelDelta !== 0) {
      this.baseSpeed = THREE.MathUtils.clamp(
        this.baseSpeed - wheelDelta * 3,
        this.minSpeed,
        this.maxSpeed
      );
    }

    // Unified look deltas (mouse drag on PC or right-screen swipe on mobile)
    if (input.lookDeltaX !== 0 || input.lookDeltaY !== 0) {
      const effSens = this.lookSensitivity * this.sensitivityMultiplier;
      this.resetting = false;
      this.targetYaw -= input.lookDeltaX * effSens;
      this.targetPitch = clampPitch(
        this.targetPitch - input.lookDeltaY * effSens
      );
    }

    // Read unified virtual movement axes exclusively
    const axes = this.axisScratch;
    axes.moveX = input.moveX;
    axes.moveY = input.moveY;
    axes.vertical = input.vertical;
    axes.boost = input.boost;

    const hasManualMove =
      Math.abs(axes.moveX) > 1e-4 ||
      Math.abs(axes.moveY) > 1e-4 ||
      Math.abs(axes.vertical) > 1e-4;

    if (hasManualMove) {
      this.resetting = false;
    }

    // Smoothly damp yaw & pitch
    this.currentYaw = dampValue(this.currentYaw, this.targetYaw, this.rotationDamping, dt);
    this.currentPitch = dampValue(
      this.currentPitch,
      this.targetPitch,
      this.rotationDamping,
      dt
    );
    this.applyRotation();

    if (this.resetting) {
      this.camera.position.x = dampValue(
        this.camera.position.x,
        this.defaultPosition.x,
        7.5,
        dt
      );
      this.camera.position.y = dampValue(
        this.camera.position.y,
        this.defaultPosition.y,
        7.5,
        dt
      );
      this.camera.position.z = dampValue(
        this.camera.position.z,
        this.defaultPosition.z,
        7.5,
        dt
      );

      if (
        this.camera.position.distanceToSquared(this.defaultPosition) < 0.01 &&
        Math.abs(this.currentYaw - this.defaultYaw) < 0.002 &&
        Math.abs(this.currentPitch - this.defaultPitch) < 0.002
      ) {
        this.camera.position.copy(this.defaultPosition);
        this.currentYaw = this.defaultYaw;
        this.currentPitch = this.defaultPitch;
        this.applyRotation();
        this.resetting = false;
      }
    } else {
      computeFreeFlyVelocity(
        this.currentYaw,
        this.currentPitch,
        axes,
        this.baseSpeed,
        this.boostMultiplier,
        this.desiredVelocity
      );

      this.velocity.x = dampValue(
        this.velocity.x,
        this.desiredVelocity.x,
        this.positionDamping,
        dt
      );
      this.velocity.y = dampValue(
        this.velocity.y,
        this.desiredVelocity.y,
        this.positionDamping,
        dt
      );
      this.velocity.z = dampValue(
        this.velocity.z,
        this.desiredVelocity.z,
        this.positionDamping,
        dt
      );

      this.camera.position.x += this.velocity.x * dt;
      this.camera.position.y += this.velocity.y * dt;
      this.camera.position.z += this.velocity.z * dt;

      this.camera.position.x = THREE.MathUtils.clamp(this.camera.position.x, -720, 720);
      this.camera.position.z = THREE.MathUtils.clamp(this.camera.position.z, -720, 780);
      if (this.camera.position.y < this.minHeight) {
        this.camera.position.y = this.minHeight;
        if (this.velocity.y < 0) this.velocity.y = 0;
      }
    }

    // Subtle FOV kick during boosted flight
    const isSprinting = hasManualMove && axes.boost;
    const targetFov = isSprinting ? this.baseFov + 4.5 : this.baseFov;
    const nextFov = dampValue(this.camera.fov, targetFov, 7.0, dt);
    if (Math.abs(nextFov - this.camera.fov) > 0.02) {
      this.camera.fov = nextFov;
      this.camera.updateProjectionMatrix();
    }
  }

  private applyRotation(): void {
    this.camera.rotation.set(this.currentPitch, this.currentYaw, 0, 'YXZ');
  }
}
