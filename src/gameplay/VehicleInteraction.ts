import * as THREE from 'three';
import type { CameraManager } from '../camera/CameraManager';
import { dampAngleRad, wrapAngleRad } from '../camera/cameraMath';
import type { CollisionWorld } from '../physics/CollisionWorld';
import type { PlayerController } from '../player/PlayerController';
import type { PlayerModel } from '../player/PlayerModel';
import type { VehicleClassId } from '../vehicles/VehicleCatalog';
import type { VehicleInstance, VehicleManager } from '../vehicles/VehicleFactory';
import type { TrafficManager } from '../traffic/TrafficManager';
import type { TrafficVehicle } from '../traffic/TrafficVehicle';
import type { WaterQueryResult } from '../world/waterMath';
import type { WaterSystem } from '../world/WaterSystem';
import {
  VEHICLE_BAILOUT_SPEED_KMH,
  VEHICLE_DOOR_BAILOUT_ANGLE_RAD,
  VEHICLE_DOOR_OPEN_ANGLE_RAD,
  VEHICLE_ENTER_CLOSE_DOOR_SEC,
  VEHICLE_ENTER_MAX_DURATION_SEC,
  VEHICLE_ENTER_OPEN_DOOR_SEC,
  VEHICLE_ENTER_SIT_IN_SEC,
  VEHICLE_EXIT_BAILOUT_DURATION_SEC,
  VEHICLE_EXIT_CLOSE_DOOR_SEC,
  VEHICLE_EXIT_OPEN_DOOR_SEC,
  VEHICLE_EXIT_STEP_OUT_SEC,
  type BailOutVelocityResult,
  type DoorApproachTarget,
  type EnterSubPhase,
  type ExitSubPhase,
  type InteractionState,
  type NearestVehicleQueryResult,
  type SafeExitPoseResult,
  computeBailOutVelocity,
  computeDoorApproachTarget,
  computeSeatedPelvisY,
  cubicEaseInOut,
  findNearestInteractableVehicle,
  findSafeExitPose,
} from './vehicleInteractionMath';

export interface VehicleInteractionUiState {
  state: InteractionState;
  canEnter: boolean;
  isDriving: boolean;
  nearbyVehicleId: string | null;
  nearbyVehicleType: VehicleClassId | null;
  nearbyVehicleName: string | null;
  activeVehicleId: string | null;
  activeVehicleType: VehicleClassId | null;
  activeVehicleName: string | null;
  activeVehicleFlooded: boolean;
}

/**
 * Multi-vehicle GTA Enter / Exit Finite State Machine ('ON_FOOT' -> 'ENTERING' -> 'DRIVING' -> 'EXITING' -> 'ON_FOOT').
 * Choreographs realistic multi-stage boarding & exiting with articulated swinging doors:
 * - ENTERING: approach door -> reach handle & swing door open -> duck under roof & slide into seat -> pull door shut with suspension dip
 * - DRIVING: character sits visibly inside the cabin gripping the rotating steering wheel (auto-hidden in hood cam)
 * - CALM EXITING (<15 km/h): open door from inside -> swing legs out & stand on pavement -> push door shut with chassis rock
 * - BAIL-OUT (>=15 km/h): door bursts open, player dives/rolls out with outward momentum, airflow swings door shut while car coasts
 * Strictly ZERO heap allocations inside update(dt).
 */
export class VehicleInteraction {
  private readonly vehicleManager: VehicleManager;
  private readonly playerController: PlayerController;
  private readonly playerModel: PlayerModel;
  private readonly cameraManager: CameraManager;
  private readonly collisionWorld: CollisionWorld;

  private state: InteractionState = 'ON_FOOT';
  private activeVehicle: VehicleInstance | null = null;
  private activeVehicleIndex = -1;
  private lastDrivenVehicle: VehicleInstance | null = null;
  private nearbyVehicle: VehicleInstance | null = null;
  private nearbyVehicleIndex = -1;
  private nearbyTrafficVehicle: TrafficVehicle | null = null;
  private readonly trafficManager?: TrafficManager;
  private waterSystem: WaterSystem | null = null;

  // Multi-stage enter / exit choreography timers
  private enterSubPhase: EnterSubPhase = 'approach';
  private enterPhaseTimer = 0;
  private enterDoorSide: 'left' | 'right' = 'left';
  private enterStartX = 0;
  private enterStartY = 0;
  private enterStartZ = 0;
  private enterStartYaw = 0;
  private enterCameraStarted = false;

  private exitSubPhase: ExitSubPhase = 'open_door';
  private exitPhaseTimer = 0;
  private exitVehicle: VehicleInstance | null = null;
  private exitDoorSide: 'left' | 'right' = 'left';
  private exitDoorSideSign: 1 | -1 = 1;
  private exitBailDoorClosed = false;

  // Scratch buffers (strictly 0 GC)
  private readonly nearestScratch: NearestVehicleQueryResult = {
    index: -1,
    distanceToBody: Infinity,
  };
  private readonly doorTargetScratch: DoorApproachTarget = {
    x: 0,
    z: 0,
    faceYaw: 0,
    sideSign: 1,
  };
  private readonly exitPoseScratch: SafeExitPoseResult = {
    x: 0,
    y: 0,
    z: 0,
    yaw: 0,
    slot: 'driver_left',
  };
  private readonly bailVelScratch: BailOutVelocityResult = {
    vx: 0,
    vz: 0,
  };
  private readonly focusStartScratch = new THREE.Vector3();
  private readonly seatWorldPosScratch = new THREE.Vector3();
  private readonly seatWorldQuatScratch = new THREE.Quaternion();
  private readonly waterQueryScratch: WaterQueryResult = {
    isWater: false,
    isPond: false,
    surfaceY: -0.45,
    seabedY: -0.05,
    depth: 0,
  };
  private readonly uiStateScratch: VehicleInteractionUiState = {
    state: 'ON_FOOT',
    canEnter: false,
    isDriving: false,
    nearbyVehicleId: null,
    nearbyVehicleType: null,
    nearbyVehicleName: null,
    activeVehicleId: null,
    activeVehicleType: null,
    activeVehicleName: null,
    activeVehicleFlooded: false,
  };

  private onVehicleChanged?: (vehicle: VehicleInstance | null) => void;
  private onUiStateChanged?: (uiState: VehicleInteractionUiState) => void;
  private onTrafficHijacked?: (vehicle: VehicleInstance) => void;

  constructor(
    vehicleManager: VehicleManager,
    playerController: PlayerController,
    playerModel: PlayerModel,
    cameraManager: CameraManager,
    collisionWorld: CollisionWorld,
    callbacks?: {
      onVehicleChanged?: (vehicle: VehicleInstance | null) => void;
      onUiStateChanged?: (uiState: VehicleInteractionUiState) => void;
      onTrafficHijacked?: (vehicle: VehicleInstance) => void;
      trafficManager?: TrafficManager;
      waterSystem?: WaterSystem;
    }
  ) {
    this.vehicleManager = vehicleManager;
    this.playerController = playerController;
    this.playerModel = playerModel;
    this.cameraManager = cameraManager;
    this.collisionWorld = collisionWorld;
    this.onVehicleChanged = callbacks?.onVehicleChanged;
    this.onUiStateChanged = callbacks?.onUiStateChanged;
    this.onTrafficHijacked = callbacks?.onTrafficHijacked;
    this.trafficManager = callbacks?.trafficManager;
    this.waterSystem = callbacks?.waterSystem ?? null;
    this.syncUiState();
  }

  public setWaterSystem(waterSystem: WaterSystem | null): void {
    this.waterSystem = waterSystem;
  }

  /**
   * Anti-trap auto-eject invoked by WaterPhysics when a sinking car's roof goes deep underwater.
   */
  public forceEjectFromSinkingVehicle(): void {
    if (this.state === 'DRIVING' && this.activeVehicle) {
      this.startExit();
    }
  }

  public getState(): InteractionState {
    return this.state;
  }

  public getEnterSubPhase(): EnterSubPhase {
    return this.enterSubPhase;
  }

  public getExitSubPhase(): ExitSubPhase {
    return this.exitSubPhase;
  }

  public getActiveVehicle(): VehicleInstance | null {
    return this.activeVehicle;
  }

  public getLastDrivenVehicle(): VehicleInstance | null {
    const list = this.vehicleManager.vehicles;
    if (this.activeVehicle && list.includes(this.activeVehicle)) {
      return this.activeVehicle;
    }
    if (this.lastDrivenVehicle) {
      if (list.includes(this.lastDrivenVehicle)) {
        return this.lastDrivenVehicle;
      }
      this.lastDrivenVehicle = null;
    }
    if (this.nearbyVehicle && list.includes(this.nearbyVehicle)) {
      return this.nearbyVehicle;
    }
    return list[0] ?? null;
  }

  public getNearbyVehicle(): VehicleInstance | null {
    if (this.nearbyVehicle && !this.vehicleManager.vehicles.includes(this.nearbyVehicle)) {
      this.nearbyVehicle = null;
      this.nearbyVehicleIndex = -1;
    }
    return this.nearbyVehicle;
  }

  public getUiState(): VehicleInteractionUiState {
    return this.uiStateScratch;
  }

  /**
   * Instantly places the player into the specified vehicle (used by URL `?mode=drive&car=van`).
   */
  public enterVehicleImmediate(vehicle: VehicleInstance): void {
    const idx = this.vehicleManager.vehicles.indexOf(vehicle);
    if (idx < 0) return;

    if (this.activeVehicle && this.activeVehicle !== vehicle) {
      this.activeVehicle.setDriverPresent(false);
    }

    this.activeVehicle = vehicle;
    this.activeVehicleIndex = idx;
    this.lastDrivenVehicle = vehicle;
    this.nearbyVehicle = null;
    this.nearbyVehicleIndex = -1;
    this.state = 'DRIVING';
    this.enterPhaseTimer = 0;
    this.exitPhaseTimer = 0;
    this.exitVehicle = null;

    vehicle.rig.setDoorAngleImmediate('left', 0);
    vehicle.rig.setDoorAngleImmediate('right', 0);
    vehicle.setDriverPresent(true);
    this.vehicleManager.setActiveVehicle(vehicle);
    this.cameraManager.vehicleCamera.setTargetVehicle(vehicle.rig, vehicle.physics);
    this.cameraManager.setActiveMode('vehicle');

    this.syncSeatedDriverInVehicle(vehicle, 0.016, 0, 1);

    this.onVehicleChanged?.(vehicle);
    this.syncUiState();
  }

  /**
   * Triggers Enter (when ON_FOOT near any vehicle) or Exit/Bail-Out (when DRIVING).
   * Strictly ignores repeated presses during ENTERING or EXITING (anti-debounce).
   */
  public triggerInteract(): boolean {
    if (this.state === 'ENTERING' || this.state === 'EXITING') {
      return false;
    }

    if (this.state === 'ON_FOOT') {
      this.refreshNearestVehicle();

      // Seamless Step 21 Traffic Hijack: convert pooled traffic car into full physical RaycastCar!
      if (!this.nearbyVehicle && this.nearbyTrafficVehicle && this.trafficManager) {
        const hijacked = this.trafficManager.hijackTrafficVehicle(this.nearbyTrafficVehicle);
        this.nearbyTrafficVehicle = null;
        if (hijacked) {
          this.nearbyVehicle = hijacked;
          this.nearbyVehicleIndex = this.vehicleManager.vehicles.indexOf(hijacked);
          this.onTrafficHijacked?.(hijacked);
        }
      }

      if (!this.nearbyVehicle || this.nearbyVehicleIndex < 0) {
        return false;
      }

      const obstacles = this.vehicleManager.getDynamicObstacles();
      computeDoorApproachTarget(
        this.playerController.getPositionX(),
        this.playerController.getPositionZ(),
        obstacles[this.nearbyVehicleIndex],
        this.nearbyVehicleIndex,
        this.collisionWorld,
        obstacles,
        this.doorTargetScratch
      );

      this.activeVehicle = this.nearbyVehicle;
      this.activeVehicleIndex = this.nearbyVehicleIndex;
      this.enterDoorSide = this.doorTargetScratch.sideSign === 1 ? 'left' : 'right';
      this.enterSubPhase = 'approach';
      this.enterPhaseTimer = 0;
      this.enterCameraStarted = false;
      this.state = 'ENTERING';

      this.activeVehicle.rig.triggerWelcomeBlink();
      this.activeVehicle.wake();
      this.syncUiState();
      return true;
    }

    if (this.state === 'DRIVING' && this.activeVehicle) {
      this.startExit();
      return true;
    }

    return false;
  }

  /**
   * Computes exact world position & orientation of the vehicle's driver seat (0 GC).
   */
  private computeSeatWorldTransform(
    vehicle: VehicleInstance,
    outPos: THREE.Vector3,
    outQuat: THREE.Quaternion
  ): void {
    const seat = vehicle.rig.driverSeatPose;
    const pelvisY = computeSeatedPelvisY(seat.hipY, seat.headroomY, seat.reclineRad);
    vehicle.rig.root.updateMatrixWorld(true);
    outPos.set(seat.x, pelvisY, seat.z);
    vehicle.rig.chassisGroup.localToWorld(outPos);
    vehicle.rig.chassisGroup.getWorldQuaternion(outQuat);
  }

  /**
   * Positions the visible PlayerModel seated inside the vehicle cabin behind the steering wheel.
   * Automatically hides PlayerModel in 'hood' camera mode to prevent camera clipping.
   */
  private syncSeatedDriverInVehicle(
    vehicle: VehicleInstance,
    dt: number,
    pullDoor01: number,
    doorSideSign: 1 | -1
  ): void {
    const isHoodCam =
      this.cameraManager.getActiveMode() === 'vehicle' &&
      this.cameraManager.vehicleCamera.getMode() === 'hood';
    this.playerModel.setVisible(!isHoodCam);
    if (isHoodCam) return;

    this.computeSeatWorldTransform(vehicle, this.seatWorldPosScratch, this.seatWorldQuatScratch);
    this.playerModel.root.position.copy(this.seatWorldPosScratch);
    this.playerModel.root.quaternion.copy(this.seatWorldQuatScratch);

    const seat = vehicle.rig.driverSeatPose;
    const pelvisY = computeSeatedPelvisY(seat.hipY, seat.headroomY, seat.reclineRad);
    const floorPanY = vehicle.specs.clearance + 0.045;
    const speedNorm = Math.min(1, vehicle.physics.getSpeedKmh() / 140);
    this.playerModel.updateSeatedDrivePose(
      dt,
      vehicle.physics.getSteerAngleRad(),
      speedNorm,
      seat.reclineRad,
      pullDoor01,
      doorSideSign,
      pelvisY,
      floorPanY
    );
  }

  /**
   * Re-locks the visibly seated driver onto the vehicle's post-physics chassis transform
   * on the exact same frame so there is zero 1-frame lag even at 220 km/h.
   */
  public syncDriverPostPhysics(dt: number): void {
    if (this.state === 'DRIVING' && this.activeVehicle) {
      this.syncSeatedDriverInVehicle(this.activeVehicle, Math.max(0, dt), 0, 1);
    }
  }

  /**
   * Advances proximity checks, multi-stage door-boarding, seated driver sync, and exit choreography (0 GC).
   */
  public update(dt: number): void {
    if (this.state === 'ON_FOOT') {
      const prevNearbyId = this.nearbyVehicle?.id ?? this.nearbyTrafficVehicle?.id ?? null;
      this.refreshNearestVehicle();
      const nextNearbyId = this.nearbyVehicle?.id ?? this.nearbyTrafficVehicle?.id ?? null;
      if (prevNearbyId !== nextNearbyId) {
        this.syncUiState();
      }
      return;
    }

    if (this.state === 'DRIVING') {
      const flooded = this.activeVehicle?.isFlooded ?? false;
      if (flooded !== this.uiStateScratch.activeVehicleFlooded) {
        this.syncUiState();
      }
      return;
    }

    if (this.state === 'ENTERING' && this.activeVehicle) {
      this.updateEntering(dt, this.activeVehicle);
      return;
    }

    if (this.state === 'EXITING') {
      this.updateExiting(dt);
    }
  }

  private updateEntering(dt: number, vehicle: VehicleInstance): void {
    const safeDt = Math.max(0, dt);
    this.enterPhaseTimer += safeDt;

    if (this.enterSubPhase === 'approach') {
      const remaining = this.playerController.stepScriptedApproach(
        safeDt,
        this.doorTargetScratch.x,
        this.doorTargetScratch.z,
        this.doorTargetScratch.faceYaw,
        5.4
      );

      if (remaining <= 0.14 || this.enterPhaseTimer >= VEHICLE_ENTER_MAX_DURATION_SEC) {
        this.enterSubPhase = 'open_door';
        this.enterPhaseTimer = 0;
        this.enterStartX = this.playerController.getPositionX();
        this.enterStartY = this.playerController.getPositionY();
        this.enterStartZ = this.playerController.getPositionZ();
        this.enterStartYaw = this.doorTargetScratch.faceYaw;
        // Swing the approached door open with crisp latch impulse
        vehicle.rig.setDoorTarget(this.enterDoorSide, VEHICLE_DOOR_OPEN_ANGLE_RAD, 2.2);
      }
      return;
    }

    if (this.enterSubPhase === 'open_door') {
      const t = Math.min(1, this.enterPhaseTimer / VEHICLE_ENTER_OPEN_DOOR_SEC);
      const smoothYaw = dampAngleRad(
        this.playerController.getYaw(),
        this.doorTargetScratch.faceYaw,
        18,
        safeDt
      );
      this.playerController.setPose(this.enterStartX, this.enterStartY, this.enterStartZ, smoothYaw);
      // Reach arm nearest to door handle: when facing +X left door, left arm (+1) grabs rear handle
      const armSide: 1 | -1 = this.doorTargetScratch.sideSign === 1 ? 1 : -1;
      this.playerModel.updateDoorInteractPose(safeDt, Math.min(1, t * 2.1), armSide, t);

      if (t >= 1) {
        this.enterSubPhase = 'sit_in';
        this.enterPhaseTimer = 0;
        this.enterStartYaw = smoothYaw;

        // Start smooth camera transition toward vehicle slightly before driver settles in seat
        if (!this.enterCameraStarted) {
          this.enterCameraStarted = true;
          this.focusStartScratch.set(this.enterStartX, this.enterStartY, this.enterStartZ);
          const outgoingYaw = this.cameraManager.getActiveHorizontalYaw();
          this.cameraManager.vehicleCamera.setTargetVehicle(vehicle.rig, vehicle.physics);
          this.cameraManager.transitionToMode('vehicle', 0.58, outgoingYaw, this.focusStartScratch);
        }
      }
      return;
    }

    if (this.enterSubPhase === 'sit_in') {
      const t = Math.min(1, this.enterPhaseTimer / VEHICLE_ENTER_SIT_IN_SEC);
      const ease = cubicEaseInOut(t);

      this.computeSeatWorldTransform(vehicle, this.seatWorldPosScratch, this.seatWorldQuatScratch);
      const wx = this.enterStartX + (this.seatWorldPosScratch.x - this.enterStartX) * ease;
      const wy = this.enterStartY + (this.seatWorldPosScratch.y - this.enterStartY) * ease;
      const wz = this.enterStartZ + (this.seatWorldPosScratch.z - this.enterStartZ) * ease;

      // Rotate smoothly from facing the door to facing forward along vehicle heading
      const carYaw = vehicle.physics.getYaw();
      const deltaYaw = wrapAngleRad(carYaw - this.enterStartYaw);
      const curYaw = wrapAngleRad(this.enterStartYaw + deltaYaw * ease);

      this.playerModel.setVisible(true);
      this.playerModel.root.position.set(wx, wy, wz);
      this.playerModel.root.rotation.set(0, curYaw, 0);

      // Duck deeper for low sports car / sedan, less for tall SUV / van
      const seat = vehicle.rig.driverSeatPose;
      const pelvisY = computeSeatedPelvisY(seat.hipY, seat.headroomY, seat.reclineRad);
      const floorPanY = vehicle.specs.clearance + 0.045;
      const duckAmount = vehicle.specs.height < 1.55 ? 1.0 : 0.55;
      this.playerModel.updateBoardingPose(
        safeDt,
        ease,
        this.doorTargetScratch.sideSign,
        duckAmount,
        pelvisY,
        floorPanY
      );

      if (t >= 1) {
        this.enterSubPhase = 'close_door';
        this.enterPhaseTimer = 0;
        // Tactile weight dip into suspension + start engine & dashboard gauges!
        vehicle.setDriverPresent(true);
        vehicle.applySuspensionImpulse(-0.22, 0.025, this.doorTargetScratch.sideSign * 0.14);
        // Pull door firmly shut
        vehicle.rig.setDoorTarget(this.enterDoorSide, 0, -3.2);
      }
      return;
    }

    // 'close_door': driver sits in cabin and pulls door shut -> subtle door-slam roll
    const t = Math.min(1, this.enterPhaseTimer / VEHICLE_ENTER_CLOSE_DOOR_SEC);
    this.syncSeatedDriverInVehicle(vehicle, safeDt, 1 - t, this.doorTargetScratch.sideSign);

    if (t >= 1) {
      // Subtle chassis door-latch thump
      vehicle.applySuspensionImpulse(-0.08, 0, this.doorTargetScratch.sideSign * 0.08);
      this.finishEnter();
    }
  }

  private finishEnter(): void {
    const vehicle = this.activeVehicle;
    if (!vehicle) {
      this.state = 'ON_FOOT';
      this.syncUiState();
      return;
    }

    if (!this.enterCameraStarted) {
      this.focusStartScratch.set(
        this.playerController.getPositionX(),
        this.playerController.getPositionY(),
        this.playerController.getPositionZ()
      );
      const outgoingYaw = this.cameraManager.getActiveHorizontalYaw();
      this.cameraManager.vehicleCamera.setTargetVehicle(vehicle.rig, vehicle.physics);
      this.cameraManager.transitionToMode('vehicle', 0.5, outgoingYaw, this.focusStartScratch);
    }

    this.state = 'DRIVING';
    this.lastDrivenVehicle = vehicle;
    this.nearbyVehicle = null;
    this.nearbyVehicleIndex = -1;

    vehicle.setDriverPresent(true);
    this.vehicleManager.setActiveVehicle(vehicle);
    this.syncSeatedDriverInVehicle(vehicle, 0.016, 0, 1);

    this.onVehicleChanged?.(vehicle);
    this.syncUiState();
  }

  private startExit(): void {
    const vehicle = this.activeVehicle;
    if (!vehicle) return;

    const obstacles = this.vehicleManager.getDynamicObstacles();
    const idx =
      this.activeVehicleIndex >= 0
        ? this.activeVehicleIndex
        : this.vehicleManager.vehicles.indexOf(vehicle);
    const vehicleObs = obstacles[idx >= 0 ? idx : 0];
    const speedKmh = vehicle.physics.getSpeedKmh();
    const vx = vehicle.physics.getVelocityX();
    const vz = vehicle.physics.getVelocityZ();
    const carYaw = vehicle.physics.getYaw();

    // Capture outgoing camera yaw & vehicle focus for smooth camera glide
    const outgoingYaw = this.cameraManager.getActiveHorizontalYaw();
    this.focusStartScratch.copy(vehicle.rig.root.position);

    findSafeExitPose(
      vehicleObs,
      idx,
      this.collisionWorld,
      obstacles,
      this.exitPoseScratch
    );

    const sideSign: 1 | -1 = this.exitPoseScratch.slot === 'passenger_right' ? -1 : 1;
    const doorSide: 'left' | 'right' = sideSign === 1 ? 'left' : 'right';
    const isSideDoorExit =
      this.exitPoseScratch.slot === 'driver_left' ||
      this.exitPoseScratch.slot === 'passenger_right';

    // Shut off engine & SpotLights; keep car awake for door animation + coasting
    vehicle.setDriverPresent(false);
    vehicle.wake();
    this.vehicleManager.setActiveVehicle(null);

    this.exitVehicle = vehicle;
    this.exitDoorSide = doorSide;
    this.exitDoorSideSign = sideSign;
    this.exitBailDoorClosed = false;
    this.lastDrivenVehicle = vehicle;
    this.activeVehicle = null;
    this.activeVehicleIndex = -1;
    this.nearbyVehicle = null;
    this.nearbyVehicleIndex = -1;
    this.state = 'EXITING';
    this.exitPhaseTimer = 0;

    this.playerModel.setVisible(true);

    // Check if the exit spot or sinking vehicle is in deep water -> exit directly into swimming!
    const waterExitInfo = this.waterSystem
      ? this.waterSystem.getWaterInfo(
          this.exitPoseScratch.x,
          this.exitPoseScratch.z,
          this.waterQueryScratch
        )
      : null;
    const carY = vehicle.physics.getPositionY();
    const isWaterExit =
      Boolean(waterExitInfo && waterExitInfo.isWater && waterExitInfo.depth >= 0.72) &&
      (vehicle.isFlooded || carY <= (waterExitInfo?.surfaceY ?? -0.45) + 0.12);

    if (isWaterExit && waterExitInfo) {
      vehicle.rig.setBraking(false);
      vehicle.rig.setReversing(false);
      vehicle.rig.setDoorTarget(doorSide, VEHICLE_DOOR_OPEN_ANGLE_RAD, 3.8);
      // Place player safely beside car and immediately launch into buoyant swimming
      const swimY = Math.max(
        waterExitInfo.seabedY + 0.15,
        Math.min(waterExitInfo.surfaceY - 1.25, carY + 0.35)
      );
      this.playerController.enterSwimmingAt(
        this.exitPoseScratch.x,
        swimY,
        this.exitPoseScratch.z,
        this.exitPoseScratch.yaw,
        0.85
      );
      this.cameraManager.transitionToMode('player', 0.45, outgoingYaw, this.focusStartScratch);
      this.onVehicleChanged?.(null);
      this.finishExit();
      return;
    }

    if (speedKmh >= VEHICLE_BAILOUT_SPEED_KMH) {
      // Scenario B: Classic GTA high-speed bail-out (door bursts open, player dives/rolls out!)
      vehicle.rig.setDoorTarget(doorSide, VEHICLE_DOOR_BAILOUT_ANGLE_RAD, 6.2);
      vehicle.applySuspensionImpulse(0.24, -0.02, -sideSign * 0.18);
      computeBailOutVelocity(vx, vz, carYaw, this.exitPoseScratch.slot, this.bailVelScratch);
      this.playerController.startBailOut(
        this.exitPoseScratch.x,
        this.exitPoseScratch.y,
        this.exitPoseScratch.z,
        this.exitPoseScratch.yaw,
        this.bailVelScratch.vx,
        this.bailVelScratch.vz
      );
      this.exitSubPhase = 'bailout';
      this.cameraManager.transitionToMode('player', 0.5, outgoingYaw, this.focusStartScratch);
    } else if (!isSideDoorExit) {
      // Boxed-in fallback (rear trunk / front hood / roof): step cleanly out without door clipping
      vehicle.rig.setBraking(false);
      vehicle.rig.setReversing(false);
      vehicle.applySuspensionImpulse(0.24, -0.02, 0);
      this.playerController.setPose(
        this.exitPoseScratch.x,
        this.exitPoseScratch.y,
        this.exitPoseScratch.z,
        this.exitPoseScratch.yaw
      );
      this.exitSubPhase = 'close_door';
      this.cameraManager.transitionToMode('player', 0.5, outgoingYaw, this.focusStartScratch);
    } else {
      // Scenario A: Calm realistic multi-stage exit (< 15 km/h)
      vehicle.rig.setBraking(false);
      vehicle.rig.setReversing(false);
      vehicle.rig.setDoorTarget(doorSide, VEHICLE_DOOR_OPEN_ANGLE_RAD, 2.4);
      this.exitSubPhase = 'open_door';
      // Pre-set controller pose to exit destination so PlayerCamera targets the right spot cleanly
      this.playerController.setPose(
        this.exitPoseScratch.x,
        this.exitPoseScratch.y,
        this.exitPoseScratch.z,
        this.exitPoseScratch.yaw
      );
      this.cameraManager.transitionToMode('player', 0.58, outgoingYaw, this.focusStartScratch);
    }

    this.onVehicleChanged?.(null);
    this.syncUiState();
  }

  private updateExiting(dt: number): void {
    const safeDt = Math.max(0, dt);
    this.exitPhaseTimer += safeDt;
    const vehicle = this.exitVehicle;

    if (this.exitSubPhase === 'bailout') {
      // Airflow swings the open door back shut shortly after diving out
      if (vehicle && !this.exitBailDoorClosed && this.exitPhaseTimer >= 0.28) {
        this.exitBailDoorClosed = true;
        vehicle.rig.setDoorTarget(this.exitDoorSide, 0, -2.2);
      }
      if (this.exitPhaseTimer >= VEHICLE_EXIT_BAILOUT_DURATION_SEC) {
        this.finishExit();
      }
      return;
    }

    if (!vehicle) {
      this.finishExit();
      return;
    }

    if (this.exitSubPhase === 'open_door') {
      const t = Math.min(1, this.exitPhaseTimer / VEHICLE_EXIT_OPEN_DOOR_SEC);
      // Driver pushes door open from inside seat
      this.syncSeatedDriverInVehicle(vehicle, safeDt, t, this.exitDoorSideSign);
      this.playerModel.setVisible(true);

      if (t >= 1) {
        this.exitSubPhase = 'step_out';
        this.exitPhaseTimer = 0;
        // Upward suspension rebound as driver weight leaves seat
        vehicle.applySuspensionImpulse(0.24, -0.02, -this.exitDoorSideSign * 0.16);
      }
      return;
    }

    if (this.exitSubPhase === 'step_out') {
      const t = Math.min(1, this.exitPhaseTimer / VEHICLE_EXIT_STEP_OUT_SEC);
      const ease = cubicEaseInOut(t);

      this.computeSeatWorldTransform(vehicle, this.seatWorldPosScratch, this.seatWorldQuatScratch);
      const wx =
        this.seatWorldPosScratch.x + (this.exitPoseScratch.x - this.seatWorldPosScratch.x) * ease;
      const wy =
        this.seatWorldPosScratch.y + (this.exitPoseScratch.y - this.seatWorldPosScratch.y) * ease;
      const wz =
        this.seatWorldPosScratch.z + (this.exitPoseScratch.z - this.seatWorldPosScratch.z) * ease;

      // Turn smoothly from vehicle heading toward facing the door to push it shut
      const carYaw = vehicle.physics.getYaw();
      const faceDoorYaw = wrapAngleRad(
        Math.atan2(vehicle.physics.getPositionX() - this.exitPoseScratch.x, vehicle.physics.getPositionZ() - this.exitPoseScratch.z)
      );
      const deltaYaw = wrapAngleRad(faceDoorYaw - carYaw);
      const curYaw = wrapAngleRad(carYaw + deltaYaw * ease);

      this.playerModel.setVisible(true);
      this.playerModel.root.position.set(wx, wy, wz);
      this.playerModel.root.rotation.set(0, curYaw, 0);

      const duckAmount = vehicle.specs.height < 1.55 ? 1.0 : 0.55;
      // Reverse boarding pose (1 -> 0): swing legs out & stand upright on pavement!
      this.playerModel.updateBoardingPose(safeDt, 1 - ease, this.exitDoorSideSign, duckAmount);

      if (t >= 1) {
        this.exitSubPhase = 'close_door';
        this.exitPhaseTimer = 0;
        // Push door firmly shut
        vehicle.rig.setDoorTarget(this.exitDoorSide, 0, -3.0);
        this.playerController.setPose(
          this.exitPoseScratch.x,
          this.exitPoseScratch.y,
          this.exitPoseScratch.z,
          faceDoorYaw
        );
      }
      return;
    }

    // 'close_door': standing on pavement, push door shut & turn forward
    const t = Math.min(1, this.exitPhaseTimer / VEHICLE_EXIT_CLOSE_DOOR_SEC);
    const armSide: 1 | -1 = this.exitDoorSideSign === 1 ? 1 : -1;
    const faceDoorYaw = wrapAngleRad(
      Math.atan2(
        vehicle.physics.getPositionX() - this.exitPoseScratch.x,
        vehicle.physics.getPositionZ() - this.exitPoseScratch.z
      )
    );
    const turnDelta = wrapAngleRad(this.exitPoseScratch.yaw - faceDoorYaw);
    const curYaw = wrapAngleRad(faceDoorYaw + turnDelta * cubicEaseInOut(Math.max(0, (t - 0.35) / 0.65)));

    this.playerController.setPose(
      this.exitPoseScratch.x,
      this.exitPoseScratch.y,
      this.exitPoseScratch.z,
      curYaw
    );
    this.playerModel.setVisible(true);
    this.playerModel.updateDoorInteractPose(safeDt, Math.max(0, 1 - t * 1.15), armSide, 1 - t);

    if (t >= 1) {
      vehicle.applySuspensionImpulse(-0.07, 0, this.exitDoorSideSign * 0.08);
      this.playerController.setPose(
        this.exitPoseScratch.x,
        this.exitPoseScratch.y,
        this.exitPoseScratch.z,
        this.exitPoseScratch.yaw
      );
      this.finishExit();
    }
  }

  private finishExit(): void {
    this.state = 'ON_FOOT';
    this.exitPhaseTimer = 0;
    this.exitVehicle = null;
    this.playerModel.setVisible(true);
    this.playerModel.setContactShadowVisible(true);
    this.refreshNearestVehicle();
    this.syncUiState();
  }

  private refreshNearestVehicle(): void {
    const px = this.playerController.getPositionX();
    const pz = this.playerController.getPositionZ();
    const obstacles = this.vehicleManager.getDynamicObstacles();
    const res = findNearestInteractableVehicle(px, pz, obstacles, this.nearestScratch);

    if (res.index >= 0 && res.index < this.vehicleManager.vehicles.length) {
      this.nearbyVehicle = this.vehicleManager.vehicles[res.index];
      this.nearbyVehicleIndex = res.index;
      this.nearbyTrafficVehicle = null;
    } else {
      this.nearbyVehicle = null;
      this.nearbyVehicleIndex = -1;
      this.nearbyTrafficVehicle = this.trafficManager?.findNearestHijackable(px, pz) ?? null;
    }
  }

  private syncUiState(): void {
    const ui = this.uiStateScratch;
    ui.state = this.state;
    ui.isDriving = this.state === 'DRIVING';
    const hasNearby = this.nearbyVehicle !== null || this.nearbyTrafficVehicle !== null;
    ui.canEnter = this.state === 'ON_FOOT' && hasNearby;
    ui.nearbyVehicleId = this.nearbyVehicle?.id ?? this.nearbyTrafficVehicle?.id ?? null;
    ui.nearbyVehicleType =
      this.nearbyVehicle?.type ?? this.nearbyTrafficVehicle?.vehicleClass ?? null;
    ui.nearbyVehicleName =
      this.nearbyVehicle?.displayName ?? this.nearbyTrafficVehicle?.displayName ?? null;
    ui.activeVehicleId = this.activeVehicle?.id ?? null;
    ui.activeVehicleType = this.activeVehicle?.type ?? null;
    ui.activeVehicleName = this.activeVehicle?.displayName ?? null;
    ui.activeVehicleFlooded = this.activeVehicle?.isFlooded ?? false;
    this.onUiStateChanged?.(ui);
  }
}
