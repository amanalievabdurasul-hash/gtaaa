import * as THREE from 'three';
import type { DebugCamera } from '../engine/DebugCamera';
import { dampValue } from '../engine/engineMath';
import type { InputManager } from '../engine/InputManager';
import { cubicEaseInOut } from '../gameplay/vehicleInteractionMath';
import type { VehicleCameraModeDef, VehicleCameraModeId } from './cameraMath';
import type { MenuCamera } from './MenuCamera';
import type { PlayerCamera } from './PlayerCamera';
import type { VehicleCamera } from './VehicleCamera';

/**
 * Unified camera controller mode:
 * - 'player': over-the-shoulder 3rd-person PlayerCamera while on foot
 * - 'vehicle': active GTA VehicleCamera while driving
 * - 'debug': FreeCam DebugCamera for open-world inspection
 * - 'menu_flyover': cinematic 3D city flyover for the live Main Menu
 */
export type CameraControllerMode = 'player' | 'vehicle' | 'debug' | 'menu_flyover';

const DEBUG_BASE_FOV = 58;

/**
 * Coordinator for active scene camera controllers (PlayerCamera <-> VehicleCamera <-> DebugCamera).
 * Implements smooth cubic ease-in-out (~0.5s) transitions of position, quaternion, FOV, and shadow focus
 * with automatic horizontal yaw synchronization so entering/exiting vehicles never whips the view 180°.
 * Strictly ZERO heap allocations inside update(dt).
 */
export class CameraManager {
  public readonly camera: THREE.PerspectiveCamera;
  public readonly playerCamera: PlayerCamera;
  public readonly vehicleCamera: VehicleCamera;
  public readonly debugCamera: DebugCamera;
  private menuCamera: MenuCamera | null = null;

  private activeMode: CameraControllerMode;

  // Smooth cubic ease-in-out transition state (0 GC)
  private transitionActive = false;
  private transitionElapsed = 0;
  private transitionDuration = 0.5;
  private transitionAlpha = 1;
  private transitionStartFov = 58;
  private readonly transitionStartPos = new THREE.Vector3();
  private readonly transitionStartQuat = new THREE.Quaternion();
  private readonly transitionStartFocus = new THREE.Vector3();
  private hasTransitionStartFocus = false;
  private readonly targetPosScratch = new THREE.Vector3();
  private readonly targetQuatScratch = new THREE.Quaternion();

  constructor(
    debugCamera: DebugCamera,
    vehicleCamera: VehicleCamera,
    playerCamera: PlayerCamera,
    initialMode: CameraControllerMode = 'player'
  ) {
    this.debugCamera = debugCamera;
    this.vehicleCamera = vehicleCamera;
    this.playerCamera = playerCamera;
    this.camera = debugCamera.camera;
    this.activeMode = initialMode;

    if (this.activeMode === 'vehicle') {
      this.vehicleCamera.snapToCar();
    } else if (this.activeMode === 'player') {
      this.playerCamera.snapToPlayer();
    }
  }

  public getActiveMode(): CameraControllerMode {
    return this.activeMode;
  }

  public isTransitioning(): boolean {
    return this.transitionActive;
  }

  /**
   * Returns current horizontal viewing yaw of the active gameplay camera (used for yaw sync on transitions).
   */
  public getActiveHorizontalYaw(): number {
    if (this.activeMode === 'player') {
      return this.playerCamera.getYaw();
    }
    if (this.activeMode === 'vehicle') {
      return this.vehicleCamera.getLookYaw();
    }
    return this.playerCamera.getYaw();
  }

  public attachMenuCamera(menuCamera: MenuCamera): void {
    this.menuCamera = menuCamera;
  }

  public getMenuCamera(): MenuCamera | null {
    return this.menuCamera;
  }

  public setSensitivityMultiplier(mult: number): void {
    this.playerCamera.setSensitivityMultiplier(mult);
    this.vehicleCamera.setSensitivityMultiplier(mult);
    this.debugCamera.setSensitivityMultiplier(mult);
  }

  public setActiveMode(
    nextMode: CameraControllerMode,
    alignYaw?: number
  ): CameraControllerMode {
    this.transitionActive = false;
    this.transitionAlpha = 1;
    this.hasTransitionStartFocus = false;
    if (this.activeMode === nextMode && alignYaw === undefined) return this.activeMode;
    this.activeMode = nextMode;

    if (nextMode === 'menu_flyover') {
      this.camera.up.set(0, 1, 0);
      this.menuCamera?.resetReel(0);
    } else if (nextMode === 'debug') {
      this.camera.up.set(0, 1, 0);
      this.debugCamera.syncFromCurrentCamera();
    } else if (nextMode === 'vehicle') {
      this.camera.up.set(0, 1, 0);
      this.vehicleCamera.snapToCar(alignYaw);
    } else {
      this.camera.up.set(0, 1, 0);
      this.playerCamera.snapToPlayer(alignYaw);
    }

    return this.activeMode;
  }

  /**
   * Smoothly blends camera position, orientation, FOV, and shadow focus over durationSec
   * using a cubic ease-in-out curve. Automatically aligns the incoming controller's horizontal
   * yaw with the outgoing camera unless alignYaw is explicitly overridden.
   */
  public transitionToMode(
    nextMode: CameraControllerMode,
    durationSec = 0.5,
    alignYaw?: number,
    startFocus?: THREE.Vector3
  ): CameraControllerMode {
    const outgoingYaw = this.getActiveHorizontalYaw();
    const syncYaw = alignYaw ?? outgoingYaw;

    this.transitionStartPos.copy(this.camera.position);
    this.transitionStartQuat.copy(this.camera.quaternion);
    this.transitionStartFov = this.camera.fov;
    if (startFocus) {
      this.transitionStartFocus.copy(startFocus);
      this.hasTransitionStartFocus = true;
    } else {
      this.hasTransitionStartFocus = false;
    }

    this.activeMode = nextMode;
    this.camera.up.set(0, 1, 0);

    if (nextMode === 'menu_flyover') {
      this.menuCamera?.resetReel(0);
    } else if (nextMode === 'vehicle') {
      this.vehicleCamera.snapToCar(syncYaw);
    } else if (nextMode === 'player') {
      this.playerCamera.snapToPlayer(syncYaw);
    } else {
      this.debugCamera.syncFromCurrentCamera();
    }

    if (durationSec <= 0.01) {
      this.transitionActive = false;
      this.transitionAlpha = 1;
      return this.activeMode;
    }

    this.transitionDuration = durationSec;
    this.transitionElapsed = 0;
    this.transitionAlpha = 0;
    this.transitionActive = true;

    // Restore start pose immediately so frame 0 has zero snap jump
    this.camera.position.copy(this.transitionStartPos);
    this.camera.quaternion.copy(this.transitionStartQuat);
    return this.activeMode;
  }

  /**
   * Computes smoothly interpolated world shadow focus during camera transitions (0 GC).
   * Prevents dynamic shadow frustum snaps while flying between Player and Vehicle.
   */
  public getInterpolatedFocus(targetFocus: THREE.Vector3, out: THREE.Vector3): THREE.Vector3 {
    if (this.transitionActive && this.hasTransitionStartFocus) {
      return out.lerpVectors(this.transitionStartFocus, targetFocus, this.transitionAlpha);
    }
    return out.copy(targetFocus);
  }

  public resize(aspect: number): void {
    this.debugCamera.resize(aspect);
  }

  public getVehicleCameraMode(): VehicleCameraModeId {
    return this.vehicleCamera.getMode();
  }

  public getVehicleCameraModeDef(): VehicleCameraModeDef {
    return this.vehicleCamera.getModeDef();
  }

  public setVehicleCameraMode(mode: VehicleCameraModeId): VehicleCameraModeDef {
    return this.vehicleCamera.setMode(mode);
  }

  public cycleVehicleCameraMode(): VehicleCameraModeDef {
    return this.vehicleCamera.cycleMode();
  }

  public snapVehicleCamera(): void {
    this.transitionActive = false;
    this.transitionAlpha = 1;
    this.vehicleCamera.snapToCar();
  }

  public snapPlayerCamera(alignYaw?: number): void {
    this.transitionActive = false;
    this.transitionAlpha = 1;
    this.playerCamera.snapToPlayer(alignYaw);
  }

  public resetActiveCamera(): void {
    this.transitionActive = false;
    this.transitionAlpha = 1;
    if (this.activeMode === 'vehicle') {
      this.vehicleCamera.snapToCar();
    } else if (this.activeMode === 'player') {
      this.playerCamera.snapToPlayer();
    } else {
      this.camera.up.set(0, 1, 0);
      this.debugCamera.resetView();
    }
  }

  public update(dt: number, input: InputManager): void {
    if (this.activeMode === 'menu_flyover') {
      this.menuCamera?.update(dt);
    } else if (this.activeMode === 'vehicle') {
      this.vehicleCamera.update(dt, input);
    } else if (this.activeMode === 'player') {
      this.playerCamera.update(dt, input);
    } else {
      this.debugCamera.update(dt, input);
      if (!input.boost && Math.abs(this.camera.fov - DEBUG_BASE_FOV) > 0.03) {
        this.camera.fov = dampValue(this.camera.fov, DEBUG_BASE_FOV, 6.5, dt);
        this.camera.updateProjectionMatrix();
      }
    }

    // Apply smooth cubic ease-in-out blend overlay during Player <-> Vehicle camera glide
    if (this.transitionActive) {
      this.transitionElapsed += Math.max(0, dt);
      const rawT = Math.min(1, this.transitionElapsed / Math.max(0.01, this.transitionDuration));
      const eased = cubicEaseInOut(rawT);
      this.transitionAlpha = eased;

      this.targetPosScratch.copy(this.camera.position);
      this.targetQuatScratch.copy(this.camera.quaternion);
      const targetFov = this.camera.fov;

      this.camera.position.lerpVectors(this.transitionStartPos, this.targetPosScratch, eased);
      this.camera.quaternion.slerpQuaternions(
        this.transitionStartQuat,
        this.targetQuatScratch,
        eased
      );

      const blendedFov = this.transitionStartFov + (targetFov - this.transitionStartFov) * eased;
      if (Math.abs(blendedFov - this.camera.fov) > 0.02) {
        this.camera.fov = blendedFov;
        this.camera.updateProjectionMatrix();
      }

      if (rawT >= 1) {
        this.transitionActive = false;
        this.transitionAlpha = 1;
        this.hasTransitionStartFocus = false;
      }
    }
  }
}
