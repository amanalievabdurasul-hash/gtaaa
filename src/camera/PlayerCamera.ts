import * as THREE from 'three';
import { dampValue } from '../engine/engineMath';
import type { InputManager } from '../engine/InputManager';
import type {
  CollisionWorld,
  GroundHeightResult,
  RaycastHit,
} from '../physics/CollisionWorld';
import type { PlayerController } from '../player/PlayerController';
import {
  GROUND_MIN_CLEARANCE,
  clampCameraAboveGround,
  clampNumber,
  computeCameraAntiClipDistance,
  dampAsymmetricDistance,
  wrapAngleRad,
} from './cameraMath';

const PLAYER_CAM_BASE_DIST = 4.4;
const PLAYER_CAM_BASE_FOV = 58;
const PLAYER_CAM_SPRINT_FOV = 64;
const PLAYER_CAM_PIVOT_HEIGHT = 1.48;
const PLAYER_CAM_SHOULDER_OFFSET = 0.42; // subtle GTA over-the-right-shoulder framing
const PLAYER_CAM_MIN_PITCH = -0.35;
const PLAYER_CAM_MAX_PITCH = 0.72;
const PLAYER_CAM_DEFAULT_PITCH = 0.2;
const PLAYER_CAM_LOOK_SENS_YAW = 0.0045;
const PLAYER_CAM_LOOK_SENS_PITCH = 0.0036;

/**
 * GTA-style 3rd-person over-the-shoulder PlayerCamera for on-foot exploration.
 * Features mouse drag & mobile swipe orbit, 3-ray wall anti-clipping, ground clearance clamp,
 * and smooth sprint FOV expansion with ZERO heap allocations inside update(dt).
 */
export class PlayerCamera {
  private readonly camera: THREE.PerspectiveCamera;
  private readonly player: PlayerController;
  private readonly collisionWorld: CollisionWorld;

  private yaw = 0;
  private pitch = PLAYER_CAM_DEFAULT_PITCH;
  private currentHorizDist = PLAYER_CAM_BASE_DIST;
  private sensitivityMultiplier = 1.0;

  private readonly posScratch = new THREE.Vector3();
  private readonly lookScratch = new THREE.Vector3();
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

  constructor(
    camera: THREE.PerspectiveCamera,
    player: PlayerController,
    collisionWorld: CollisionWorld
  ) {
    this.camera = camera;
    this.player = player;
    this.collisionWorld = collisionWorld;
    this.snapToPlayer();
  }

  public getYaw(): number {
    return this.yaw;
  }

  /**
   * Instantly frames the player character from behind (optionally aligning to a specific heading).
   */
  public snapToPlayer(alignYaw?: number): void {
    this.yaw = wrapAngleRad(alignYaw ?? this.player.getYaw());
    this.pitch = PLAYER_CAM_DEFAULT_PITCH;
    this.currentHorizDist = PLAYER_CAM_BASE_DIST * Math.cos(this.pitch);
    this.camera.up.set(0, 1, 0);
    this.updateInternal(0, 0, 0, false, true);
  }

  public setSensitivityMultiplier(mult: number): void {
    this.sensitivityMultiplier = clampNumber(mult, 0.5, 2.0);
  }

  public update(dt: number, input: InputManager): void {
    const isSprinting = input.boost && Math.hypot(input.moveX, input.moveY) > 0.1;
    this.updateInternal(dt, input.lookDeltaX, input.lookDeltaY, isSprinting, false);
  }

  private updateInternal(
    dt: number,
    lookDeltaX: number,
    lookDeltaY: number,
    isSprinting: boolean,
    snap: boolean
  ): void {
    if (lookDeltaX !== 0 || lookDeltaY !== 0) {
      const sens = this.sensitivityMultiplier;
      this.yaw = wrapAngleRad(this.yaw - lookDeltaX * PLAYER_CAM_LOOK_SENS_YAW * sens);
      this.pitch = clampNumber(
        this.pitch + lookDeltaY * PLAYER_CAM_LOOK_SENS_PITCH * sens,
        PLAYER_CAM_MIN_PITCH,
        PLAYER_CAM_MAX_PITCH
      );
    }

    const px = this.player.getPositionX();
    const py = this.player.getPositionY();
    const pz = this.player.getPositionZ();

    const fwdX = Math.sin(this.yaw);
    const fwdZ = Math.cos(this.yaw);
    const backX = -fwdX;
    const backZ = -fwdZ;
    // Screen-right in Three.js Y-up right-handed coordinates: (-cosY, sinY)
    const rightX = -Math.cos(this.yaw);
    const rightZ = Math.sin(this.yaw);

    // Subtle portrait expansion on phones so player & cars sit comfortably above touch controls
    const portraitFactor = this.camera.aspect < 1 ? Math.min(1, 1 - this.camera.aspect) : 0;
    const totalDist = PLAYER_CAM_BASE_DIST + portraitFactor * 1.45;
    const desiredHorizDist = Math.max(1.1, totalDist * Math.cos(this.pitch));
    const desiredVertOffset = totalDist * Math.sin(this.pitch);

    const pivotX = px + rightX * PLAYER_CAM_SHOULDER_OFFSET;
    const pivotY = py + PLAYER_CAM_PIVOT_HEIGHT;
    const pivotZ = pz + rightZ * PLAYER_CAM_SHOULDER_OFFSET;

    const safeHorizDist = computeCameraAntiClipDistance(
      pivotX,
      pivotZ,
      backX,
      backZ,
      desiredHorizDist,
      this.collisionWorld,
      this.rayHitScratch
    );

    if (snap || dt <= 0) {
      this.currentHorizDist = safeHorizDist;
    } else {
      const damped = dampAsymmetricDistance(this.currentHorizDist, safeHorizDist, dt, 38, 5.5);
      this.currentHorizDist = damped > safeHorizDist ? safeHorizDist : damped;
    }

    const camX = pivotX + backX * this.currentHorizDist;
    const camZ = pivotZ + backZ * this.currentHorizDist;
    const rawCamY = pivotY + desiredVertOffset;
    const camY = clampCameraAboveGround(
      camX,
      rawCamY,
      camZ,
      this.collisionWorld,
      this.groundScratch,
      GROUND_MIN_CLEARANCE
    );

    const lookX = pivotX + fwdX * 6.0;
    const lookY = pivotY - Math.sin(this.pitch) * 1.15 - portraitFactor * 0.12;
    const lookZ = pivotZ + fwdZ * 6.0;

    if (snap || dt <= 0) {
      this.posScratch.set(camX, camY, camZ);
      this.lookScratch.set(lookX, lookY, lookZ);
    } else {
      const lambda = safeHorizDist < desiredHorizDist - 0.05 ? 36 : 16;
      this.posScratch.x = dampValue(this.posScratch.x, camX, lambda, dt);
      this.posScratch.y = dampValue(this.posScratch.y, camY, lambda, dt);
      this.posScratch.z = dampValue(this.posScratch.z, camZ, lambda, dt);
      this.posScratch.y = clampCameraAboveGround(
        this.posScratch.x,
        this.posScratch.y,
        this.posScratch.z,
        this.collisionWorld,
        this.groundScratch,
        GROUND_MIN_CLEARANCE
      );

      this.lookScratch.x = dampValue(this.lookScratch.x, lookX, 18, dt);
      this.lookScratch.y = dampValue(this.lookScratch.y, lookY, 18, dt);
      this.lookScratch.z = dampValue(this.lookScratch.z, lookZ, 18, dt);
    }

    this.camera.up.set(0, 1, 0);
    this.camera.position.copy(this.posScratch);
    this.camera.lookAt(this.lookScratch);

    const targetFov = isSprinting ? PLAYER_CAM_SPRINT_FOV : PLAYER_CAM_BASE_FOV;
    if (snap || dt <= 0) {
      if (Math.abs(this.camera.fov - targetFov) > 0.01) {
        this.camera.fov = targetFov;
        this.camera.updateProjectionMatrix();
      }
    } else {
      const nextFov = dampValue(this.camera.fov, targetFov, 6.0, dt);
      if (Math.abs(nextFov - this.camera.fov) > 0.02) {
        this.camera.fov = nextFov;
        this.camera.updateProjectionMatrix();
      }
    }
  }
}
