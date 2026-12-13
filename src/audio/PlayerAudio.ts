import type { AudioEngine } from './AudioEngine';
import { clamp01, detectPhaseStepCrossing } from './audioMath';

export interface PlayerAudioFrame {
  dt: number;
  isOnFoot: boolean;
  speedMs: number;
  velocityY: number;
  grounded: boolean;
  isSprinting: boolean;
  isSwimming: boolean;
  isBailingOut: boolean;
  stridePhase: number;
  swimPhase: number;
  surface: string;
}

/**
 * Step 26: Animation-Phase-Locked Procedural Player Audio (`PlayerAudio`).
 *
 * - Footsteps fire synchronously whenever `PlayerModel.stridePhase` crosses PI,
 *   eliminating desynced timers and adapting tone cleanly per surface:
 *   asphalt/sidewalk sneaker thud, park grass brush, beach sand crunch,
 *   wooden pier plank knock, and shallow-water wade splash.
 * - Jump takeoff whoosh & velocity-scaled landing double-thud.
 * - Bailout roll/tumble cloth + pavement thumps.
 * - Swim strokes locked to `PlayerModel.swimPhase` (calm breaststroke vs brisk crawl).
 */
export class PlayerAudio {
  private readonly engine: AudioEngine;
  private disposed = false;

  private prevStridePhase = 0;
  private prevSwimPhase = 0;
  private prevGrounded = true;
  private prevVelocityY = 0;
  private prevBailingOut = false;
  private bailTumbleTimer = 0;
  private stepParity = 0;

  constructor(engine: AudioEngine) {
    this.engine = engine;
  }

  public update(frame: PlayerAudioFrame): void {
    if (this.disposed) return;

    // Bailout roll / tumble audio (can occur during EXITING subphase)
    if (frame.isBailingOut) {
      if (!this.prevBailingOut) {
        this.playBailoutImpact(0.9);
        this.bailTumbleTimer = 0.22;
      } else {
        this.bailTumbleTimer -= frame.dt;
        if (this.bailTumbleTimer <= 0 && frame.speedMs > 1.8) {
          this.playBailoutImpact(0.55);
          this.bailTumbleTimer = 0.26;
        }
      }
      this.prevBailingOut = true;
      this.prevStridePhase = frame.stridePhase;
      this.prevSwimPhase = frame.swimPhase;
      this.prevGrounded = frame.grounded;
      this.prevVelocityY = frame.velocityY;
      return;
    }
    this.prevBailingOut = false;

    if (!frame.isOnFoot) {
      this.prevStridePhase = frame.stridePhase;
      this.prevSwimPhase = frame.swimPhase;
      this.prevGrounded = frame.grounded;
      this.prevVelocityY = frame.velocityY;
      return;
    }

    if (frame.isSwimming) {
      // Swim stroke audio locked directly to PlayerModel.swimPhase
      const strokeStep = frame.isSprinting ? Math.PI : Math.PI * 2;
      if (
        frame.speedMs > 0.35 &&
        detectPhaseStepCrossing(this.prevSwimPhase, frame.swimPhase, strokeStep)
      ) {
        this.playSwimStroke(frame.isSprinting);
      }
    } else {
      // Jump takeoff detection
      if (this.prevGrounded && !frame.grounded && frame.velocityY > 2.0) {
        this.playJumpTakeoff();
      }

      // Landing impact scaled by fall speed
      if (!this.prevGrounded && frame.grounded && this.prevVelocityY < -2.1) {
        const impact01 = clamp01((Math.abs(this.prevVelocityY) - 2.0) / 9.5);
        this.playLanding(impact01, frame.surface);
      }

      // Phase-locked footsteps
      if (
        frame.grounded &&
        frame.speedMs > 0.45 &&
        detectPhaseStepCrossing(this.prevStridePhase, frame.stridePhase, Math.PI)
      ) {
        this.stepParity = 1 - this.stepParity;
        this.playFootstep(frame.surface, frame.isSprinting, this.stepParity);
      }
    }

    this.prevStridePhase = frame.stridePhase;
    this.prevSwimPhase = frame.swimPhase;
    this.prevGrounded = frame.grounded;
    this.prevVelocityY = frame.velocityY;
  }

  private playFootstep(surface: string, isSprinting: boolean, parity: number): void {
    if (!this.engine.tryAcquireOneShotVoice('footstep', 105, 0.14)) return;
    const ctx = this.engine.getContext();
    const bus = this.engine.sfxBus;
    const pink = this.engine.pinkNoiseBuffer;
    const white = this.engine.whiteNoiseBuffer;
    if (!ctx || !bus || !pink || !white) return;

    const now = ctx.currentTime;
    const sprintBoost = isSprinting ? 1.32 : 1.0;
    const pitchJitter = parity === 0 ? 0.96 : 1.05;

    if (surface === 'water_shallow' || surface === 'water') {
      // Bright shallow wading splash
      const src = ctx.createBufferSource();
      src.buffer = white;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(1650 * pitchJitter, now);
      bp.frequency.exponentialRampToValueAtTime(620, now + 0.12);
      bp.Q.value = 1.3;

      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(0.088 * sprintBoost, now + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.13);

      src.connect(bp);
      bp.connect(gain);
      gain.connect(bus);
      src.start(now);
      src.stop(now + 0.14);
      return;
    }

    if (surface === 'pier') {
      // Hollow wooden pier plank knock (two wood body resonances + short shoe tap)
      const oscA = ctx.createOscillator();
      oscA.type = 'triangle';
      oscA.frequency.setValueAtTime(176 * pitchJitter, now);
      oscA.frequency.exponentialRampToValueAtTime(118, now + 0.068);

      const oscB = ctx.createOscillator();
      oscB.type = 'sine';
      oscB.frequency.setValueAtTime(355 * pitchJitter, now);
      oscB.frequency.exponentialRampToValueAtTime(240, now + 0.045);

      const woodGain = ctx.createGain();
      woodGain.gain.setValueAtTime(0.0001, now);
      woodGain.gain.linearRampToValueAtTime(0.092 * sprintBoost, now + 0.005);
      woodGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.075);

      oscA.connect(woodGain);
      oscB.connect(woodGain);
      woodGain.connect(bus);
      oscA.start(now);
      oscB.start(now);
      oscA.stop(now + 0.08);
      oscB.stop(now + 0.055);
      return;
    }

    if (surface === 'sand' || surface === 'beach') {
      // Granular dry beach sand crunch
      const src = ctx.createBufferSource();
      src.buffer = white;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = (isSprinting ? 2150 : 1820) * pitchJitter;
      bp.Q.value = 1.65;

      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(0.056 * sprintBoost, now + 0.014);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.085);

      src.connect(bp);
      bp.connect(gain);
      gain.connect(bus);
      src.start(now);
      src.stop(now + 0.09);
      return;
    }

    if (surface === 'park' || surface === 'grass') {
      // Soft park grass brush
      const src = ctx.createBufferSource();
      src.buffer = pink;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = (isSprinting ? 1480 : 1220) * pitchJitter;
      bp.Q.value = 1.25;

      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(0.058 * sprintBoost, now + 0.011);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.072);

      src.connect(bp);
      bp.connect(gain);
      gain.connect(bus);
      src.start(now);
      src.stop(now + 0.08);
      return;
    }

    // Default: Asphalt / Sidewalk crisp sneaker rubber thud
    const src = ctx.createBufferSource();
    src.buffer = pink;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = (isSprinting ? 980 : 820) * pitchJitter;
    bp.Q.value = 1.4;

    const noiseGain = ctx.createGain();
    noiseGain.gain.setValueAtTime(0.0001, now);
    noiseGain.gain.linearRampToValueAtTime(0.055 * sprintBoost, now + 0.006);
    noiseGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.052);

    src.connect(bp);
    bp.connect(noiseGain);
    noiseGain.connect(bus);
    src.start(now);
    src.stop(now + 0.058);

    // Subtle low heel weight
    const heel = ctx.createOscillator();
    heel.type = 'sine';
    heel.frequency.setValueAtTime(118 * pitchJitter, now);
    heel.frequency.exponentialRampToValueAtTime(58, now + 0.042);

    const heelGain = ctx.createGain();
    heelGain.gain.setValueAtTime(0.048 * sprintBoost, now);
    heelGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.045);

    heel.connect(heelGain);
    heelGain.connect(bus);
    heel.start(now);
    heel.stop(now + 0.048);
  }

  private playJumpTakeoff(): void {
    if (!this.engine.tryAcquireOneShotVoice('player_jump', 200, 0.14)) return;
    const ctx = this.engine.getContext();
    const bus = this.engine.sfxBus;
    const pink = this.engine.pinkNoiseBuffer;
    if (!ctx || !bus || !pink) return;

    const now = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = pink;

    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(340, now);
    bp.frequency.exponentialRampToValueAtTime(920, now + 0.1);
    bp.Q.value = 1.3;

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.055, now + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.11);

    src.connect(bp);
    bp.connect(gain);
    gain.connect(bus);
    src.start(now);
    src.stop(now + 0.12);
  }

  private playLanding(impact01: number, surface: string): void {
    if (!this.engine.tryAcquireOneShotVoice('player_land', 160, 0.18)) return;
    const ctx = this.engine.getContext();
    const bus = this.engine.sfxBus;
    const pink = this.engine.pinkNoiseBuffer;
    if (!ctx || !bus || !pink) return;

    const now = ctx.currentTime;
    const amp = 0.065 + impact01 * 0.11;

    // Low dual-foot landing thud
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(surface === 'pier' ? 145 : 108, now);
    osc.frequency.exponentialRampToValueAtTime(42, now + 0.1);

    const oscGain = ctx.createGain();
    oscGain.gain.setValueAtTime(amp, now);
    oscGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.12);

    osc.connect(oscGain);
    oscGain.connect(bus);
    osc.start(now);
    osc.stop(now + 0.13);

    // Surface scuff burst
    const src = ctx.createBufferSource();
    src.buffer = pink;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = surface === 'sand' || surface === 'beach' ? 1650 : 720;
    bp.Q.value = 1.2;

    const nGain = ctx.createGain();
    nGain.gain.setValueAtTime(amp * 0.72, now);
    nGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.11);

    src.connect(bp);
    bp.connect(nGain);
    nGain.connect(bus);
    src.start(now);
    src.stop(now + 0.12);
  }

  private playBailoutImpact(strength01: number): void {
    if (!this.engine.tryAcquireOneShotVoice('player_bailout', 150, 0.22)) return;
    const ctx = this.engine.getContext();
    const bus = this.engine.sfxBus;
    const brown = this.engine.brownNoiseBuffer;
    const pink = this.engine.pinkNoiseBuffer;
    if (!ctx || !bus || !brown || !pink) return;

    const now = ctx.currentTime;
    const amp = 0.08 + clamp01(strength01) * 0.1;

    const thud = ctx.createOscillator();
    thud.type = 'sine';
    thud.frequency.setValueAtTime(115, now);
    thud.frequency.exponentialRampToValueAtTime(38, now + 0.14);

    const tGain = ctx.createGain();
    tGain.gain.setValueAtTime(amp, now);
    tGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.15);

    thud.connect(tGain);
    tGain.connect(bus);
    thud.start(now);
    thud.stop(now + 0.16);

    // Cloth + asphalt tumble scrape
    const scrape = ctx.createBufferSource();
    scrape.buffer = pink;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 640;
    bp.Q.value = 1.1;

    const sGain = ctx.createGain();
    sGain.gain.setValueAtTime(amp * 0.68, now);
    sGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.18);

    scrape.connect(bp);
    bp.connect(sGain);
    sGain.connect(bus);
    scrape.start(now);
    scrape.stop(now + 0.19);
  }

  private playSwimStroke(isSprintCrawl: boolean): void {
    if (!this.engine.tryAcquireOneShotVoice('swim_stroke', 190, 0.26)) return;
    const ctx = this.engine.getContext();
    const bus = this.engine.sfxBus;
    const pink = this.engine.pinkNoiseBuffer;
    if (!ctx || !bus || !pink) return;

    const now = ctx.currentTime;
    const dur = isSprintCrawl ? 0.19 : 0.27;
    const src = ctx.createBufferSource();
    src.buffer = pink;

    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(isSprintCrawl ? 1280 : 760, now);
    bp.frequency.exponentialRampToValueAtTime(isSprintCrawl ? 480 : 340, now + dur);
    bp.Q.value = 1.2;

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(isSprintCrawl ? 0.088 : 0.056, now + 0.032);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + dur);

    src.connect(bp);
    bp.connect(gain);
    gain.connect(bus);
    src.start(now);
    src.stop(now + dur + 0.02);
  }

  public dispose(): void {
    this.disposed = true;
  }
}
