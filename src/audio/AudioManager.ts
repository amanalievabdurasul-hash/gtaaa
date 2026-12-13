import type { CityIncidentBus } from '../gameplay/CityIncidentBus';
import type { EnterSubPhase, ExitSubPhase, InteractionState } from '../gameplay/vehicleInteractionMath';
import { AmbientAudio, type AmbientAudioFrame } from './AmbientAudio';
import { AudioEngine } from './AudioEngine';
import { PlayerAudio, type PlayerAudioFrame } from './PlayerAudio';
import { PoliceAudio } from './PoliceAudio';
import { VehicleAudio, type VehicleAudioFrame } from './VehicleAudio';
import { WorldSFX } from './WorldSFX';
import { loadStoredAudioSettings, saveStoredAudioSettings } from './audioMath';

export interface AudioManagerOptions {
  isMobile?: boolean;
  onStateChange?: (state: AudioUIState) => void;
}

export interface AudioUIState {
  muted: boolean;
  masterVolume: number;
  engineVolume: number;
  sfxVolume: number;
  ambientVolume: number;
  unlocked: boolean;
}

export interface AudioManagerFrameInput {
  dt: number;
  listenerX: number;
  listenerY: number;
  listenerZ: number;
  camRightX: number;
  camRightZ: number;
  waterLineZ: number;
  nightFactor: number;
  inDowntown: boolean;
  inPark: boolean;
  isUnderwater: boolean;

  // Player & Interaction telemetry
  isDriving: boolean;
  isOnFoot: boolean;
  interactionState: InteractionState;
  enterSubPhase: EnterSubPhase;
  exitSubPhase: ExitSubPhase;
  playerX: number;
  playerZ: number;
  playerSpeedMs: number;
  playerVelocityY: number;
  playerGrounded: boolean;
  playerSprinting: boolean;
  playerSwimming: boolean;
  playerBailingOut: boolean;
  playerStridePhase: number;
  playerSwimPhase: number;
  playerSurface: string;

  // Vehicle telemetry
  vehicleX: number;
  vehicleZ: number;
  vehicleEngineRunning: boolean;
  vehicleClass: string;
  vehicleId: string;
  speedKmh: number;
  rpm01: number;
  throttle: number;
  gearLabel: string;
  isReversing: boolean;
  isDrifting: boolean;
  isBurnout: boolean;
  slipIntensity: number;
  slipAngleRad: number;
  vehicleSurface: string;
  vehicleInShallowWater: boolean;
  vehicleHornActive: boolean;
}

/**
 * Step 26: Top-Level Procedural Web Audio Facade (`AudioManager`).
 *
 * Coordinates `AudioEngine`, `VehicleAudio`, `PlayerAudio`, `WorldSFX`, and `AmbientAudio`.
 * Persists `{ muted, masterVolume }` under `localStorage['gta_sandbox_audio_v1']`, tracks
 * enter/exit door & starter ignition transitions cleanly, and performs strictly zero
 * heap allocations inside `update(frame)`.
 */
export class AudioManager {
  public readonly engine: AudioEngine;
  public readonly vehicleAudio: VehicleAudio;
  public readonly playerAudio: PlayerAudio;
  public readonly policeAudio: PoliceAudio;
  public readonly worldSFX: WorldSFX;
  public readonly ambientAudio: AmbientAudio;

  private readonly onStateChange?: (state: AudioUIState) => void;
  private disposed = false;

  // Interaction transition tracking for door latch/slam & engine starter/shutdown
  private prevInteractionState: InteractionState = 'ON_FOOT';
  private prevEnterSubPhase: EnterSubPhase = 'approach';
  private prevExitSubPhase: ExitSubPhase = 'open_door';
  private hasInitializedInteractionState = false;

  // Pre-allocated zero-GC child frame structs
  private readonly vehicleFrameScratch: VehicleAudioFrame = {
    isDriving: false,
    engineRunning: false,
    rpm01: 0,
    speedKmh: 0,
    throttle: 0,
    isReversing: false,
    isDrifting: false,
    isBurnout: false,
    slipIntensity: 0,
    slipAngleRad: 0,
    gearLabel: 'N',
    surface: 'road',
    inShallowWater: false,
    vehicleClass: 'sports',
    vehicleId: '',
    hornActive: false,
  };

  private readonly playerFrameScratch: PlayerAudioFrame = {
    dt: 0,
    isOnFoot: true,
    speedMs: 0,
    velocityY: 0,
    grounded: true,
    isSprinting: false,
    isSwimming: false,
    isBailingOut: false,
    stridePhase: 0,
    swimPhase: 0,
    surface: 'sidewalk',
  };

  private readonly ambientFrameScratch: AmbientAudioFrame = {
    camX: 0,
    camY: 2,
    camZ: 0,
    waterLineZ: 0,
    nightFactor: 0,
    inDowntown: false,
    inPark: false,
    isUnderwater: false,
  };

  constructor(incidentBus: CityIncidentBus, options: AudioManagerOptions = {}) {
    this.onStateChange = options.onStateChange;
    const stored = loadStoredAudioSettings();

    this.engine = new AudioEngine({
      isMobile: options.isMobile ?? false,
      initialMuted: stored.muted,
      initialVolume: stored.masterVolume,
      initialEngineVolume: stored.engineVolume,
      initialSfxVolume: stored.sfxVolume,
      initialAmbientVolume: stored.ambientVolume,
      onUnlock: () => {
        this.emitStateChange();
      },
    });

    this.vehicleAudio = new VehicleAudio(this.engine);
    this.playerAudio = new PlayerAudio(this.engine);
    this.policeAudio = new PoliceAudio(this.engine);
    this.worldSFX = new WorldSFX(this.engine, incidentBus);
    this.ambientAudio = new AmbientAudio(this.engine);
  }

  public getUIState(): AudioUIState {
    return {
      muted: this.engine.isMuted(),
      masterVolume: this.engine.getMasterVolume(),
      engineVolume: this.engine.getEngineVolume(),
      sfxVolume: this.engine.getSfxVolume(),
      ambientVolume: this.engine.getAmbientVolume(),
      unlocked: this.engine.isUnlocked(),
    };
  }

  private emitStateChange(): void {
    if (this.disposed || !this.onStateChange) return;
    this.onStateChange(this.getUIState());
  }

  public isMuted(): boolean {
    return this.engine.isMuted();
  }

  public isUnlocked(): boolean {
    return this.engine.isUnlocked();
  }

  public getMasterVolume(): number {
    return this.engine.getMasterVolume();
  }

  private persistAudioSettings(): void {
    saveStoredAudioSettings({
      muted: this.engine.isMuted(),
      masterVolume: this.engine.getMasterVolume(),
      engineVolume: this.engine.getEngineVolume(),
      sfxVolume: this.engine.getSfxVolume(),
      ambientVolume: this.engine.getAmbientVolume(),
    });
  }

  public setMuted(muted: boolean): boolean {
    if (this.disposed) return this.engine.isMuted();
    const next = this.engine.setMuted(muted);
    this.persistAudioSettings();
    this.emitStateChange();
    return next;
  }

  public toggleMuted(): boolean {
    return this.setMuted(!this.engine.isMuted());
  }

  public setMasterVolume(volume01: number): number {
    if (this.disposed) return this.engine.getMasterVolume();
    const next = this.engine.setMasterVolume(volume01);
    // Unmute automatically if user actively drags volume above 0 while muted
    if (next > 0.01 && this.engine.isMuted()) {
      this.engine.setMuted(false);
    }
    this.persistAudioSettings();
    this.emitStateChange();
    return next;
  }

  public setChannelVolumes(channels: {
    engine?: number;
    sfx?: number;
    ambient?: number;
  }): AudioUIState {
    if (this.disposed) return this.getUIState();
    this.engine.setChannelVolumes(channels);
    this.persistAudioSettings();
    this.emitStateChange();
    return this.getUIState();
  }

  /**
   * Step 29: Smoothly mutes/resumes world audio buses when pausing while keeping `uiBus` live.
   */
  public setPaused(isPaused: boolean): void {
    if (this.disposed) return;
    this.engine.setPaused(isPaused);
  }

  /**
   * Synchronously unlocks Web Audio from a direct user gesture (e.g. clicking Play).
   */
  public unlockFromGesture(): boolean {
    if (this.disposed) return false;
    return this.engine.unlockFromGesture();
  }

  public update(frame: AudioManagerFrameInput): void {
    if (this.disposed) return;

    // 1. Update camera listener pose
    this.engine.updateListener(
      frame.listenerX,
      frame.listenerY,
      frame.listenerZ,
      frame.camRightX,
      frame.camRightZ
    );

    // 2. Observe vehicle enter/exit choreography transitions for door latches & starter ignition
    this.trackInteractionAudioTransitions(frame);

    // 3. Step vehicle engine, tire screech, and horn synth
    const vf = this.vehicleFrameScratch;
    vf.isDriving = frame.isDriving;
    vf.engineRunning = frame.vehicleEngineRunning;
    vf.rpm01 = frame.rpm01;
    vf.speedKmh = frame.speedKmh;
    vf.throttle = frame.throttle;
    vf.isReversing = frame.isReversing;
    vf.isDrifting = frame.isDrifting;
    vf.isBurnout = frame.isBurnout;
    vf.slipIntensity = frame.slipIntensity;
    vf.slipAngleRad = frame.slipAngleRad;
    vf.gearLabel = frame.gearLabel;
    vf.surface = frame.vehicleSurface;
    vf.inShallowWater = frame.vehicleInShallowWater;
    vf.vehicleClass = frame.vehicleClass;
    vf.vehicleId = frame.vehicleId;
    vf.hornActive = frame.vehicleHornActive;
    this.vehicleAudio.update(vf);

    // 4. Step phase-locked player footsteps, jumps, landings, bailouts & swim strokes
    const pf = this.playerFrameScratch;
    pf.dt = frame.dt;
    pf.isOnFoot = frame.isOnFoot;
    pf.speedMs = frame.playerSpeedMs;
    pf.velocityY = frame.playerVelocityY;
    pf.grounded = frame.playerGrounded;
    pf.isSprinting = frame.playerSprinting;
    pf.isSwimming = frame.playerSwimming;
    pf.isBailingOut = frame.playerBailingOut;
    pf.stridePhase = frame.playerStridePhase;
    pf.swimPhase = frame.playerSwimPhase;
    pf.surface = frame.playerSurface;
    this.playerAudio.update(pf);

    // 5. Step spatialized persistent world SFX (hydrant water geyser loops)
    this.worldSFX.update(frame.dt);

    // 6. Step city hum, Pacific surf, altitude wind & global underwater low-pass
    const af = this.ambientFrameScratch;
    af.camX = frame.listenerX;
    af.camY = frame.listenerY;
    af.camZ = frame.listenerZ;
    af.waterLineZ = frame.waterLineZ;
    af.nightFactor = frame.nightFactor;
    af.inDowntown = frame.inDowntown;
    af.inPark = frame.inPark;
    af.isUnderwater = frame.isUnderwater;
    this.ambientAudio.update(af);
  }

  private trackInteractionAudioTransitions(frame: AudioManagerFrameInput): void {
    const state = frame.interactionState;
    const enterSub = frame.enterSubPhase;
    const exitSub = frame.exitSubPhase;

    if (!this.hasInitializedInteractionState) {
      this.hasInitializedInteractionState = true;
      this.prevInteractionState = state;
      this.prevEnterSubPhase = enterSub;
      this.prevExitSubPhase = exitSub;
      return;
    }

    if (state === 'ENTERING') {
      if (
        enterSub === 'open_door' &&
        (this.prevInteractionState !== 'ENTERING' || this.prevEnterSubPhase !== 'open_door')
      ) {
        this.worldSFX.playVehicleDoor(frame.vehicleX, frame.vehicleZ, false);
      } else if (enterSub === 'close_door' && this.prevEnterSubPhase !== 'close_door') {
        this.worldSFX.playVehicleDoor(frame.vehicleX, frame.vehicleZ, true);
      }
    }

    if (state === 'DRIVING' && this.prevInteractionState !== 'DRIVING') {
      if (frame.vehicleEngineRunning) {
        this.vehicleAudio.playEngineStart(frame.vehicleClass, frame.vehicleId);
      }
    }

    if (state === 'EXITING') {
      if (this.prevInteractionState === 'DRIVING') {
        this.worldSFX.playVehicleDoor(frame.vehicleX, frame.vehicleZ, false);
        if (exitSub !== 'bailout' && frame.vehicleEngineRunning) {
          this.vehicleAudio.playEngineStop(frame.vehicleClass, frame.vehicleId);
        }
      } else if (exitSub === 'close_door' && this.prevExitSubPhase !== 'close_door') {
        this.worldSFX.playVehicleDoor(frame.vehicleX, frame.vehicleZ, true);
      }
    }

    this.prevInteractionState = state;
    this.prevEnterSubPhase = enterSub;
    this.prevExitSubPhase = exitSub;
  }

  public playWaterSplash(x: number, z: number, strength01: number, heavyScale = 1.0): void {
    this.worldSFX.playWaterSplash(x, z, strength01, heavyScale);
  }

  public playEngineFlood(x: number, z: number): void {
    this.worldSFX.playEngineFlood(x, z);
  }

  public playUiClick(): void {
    this.worldSFX.playUiClick();
  }

  public playRepairSound(): void {
    this.worldSFX.playRepairSound();
  }

  /**
   * Step 28 Reserve Hook: Spatialized police siren channel routed through `engine.policeBus`.
   */
  public setPoliceSirenState(active: boolean, intensity01: number, x: number, z: number): void {
    this.worldSFX.setPoliceSirenState(active, intensity01, x, z);
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.vehicleAudio.dispose();
    this.playerAudio.dispose();
    this.policeAudio.dispose();
    this.worldSFX.dispose();
    this.ambientAudio.dispose();
    this.engine.dispose();
  }
}
