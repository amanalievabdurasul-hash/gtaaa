import {
  Spatial2DResult,
  clamp01,
  computeSpatial2D,
} from './audioMath';

export interface AudioEngineOptions {
  isMobile?: boolean;
  initialMuted?: boolean;
  initialVolume?: number;
  initialEngineVolume?: number;
  initialSfxVolume?: number;
  initialAmbientVolume?: number;
  onUnlock?: () => void;
}

type AudioContextCtor = typeof AudioContext;

function resolveAudioContextCtor(): AudioContextCtor | null {
  if (typeof window === 'undefined') return null;
  const win = window as unknown as {
    AudioContext?: AudioContextCtor;
    webkitAudioContext?: AudioContextCtor;
  };
  return win.AudioContext ?? win.webkitAudioContext ?? null;
}

/**
 * Step 26: Core Web Audio API Engine (`AudioEngine`).
 *
 * Responsibilities:
 * - Zero console warnings before first user gesture; guaranteed iOS Safari / Android Chrome
 *   synchronous unlock on first pointerdown / touchstart / keydown (including 1-sample silent trigger)
 *   with smooth 0.35s fade-in (no startup click).
 * - Automatic AudioContext suspend on tab hide / mobile screen lock (`visibilitychange`, `pagehide`, `blur`)
 *   and clean resume when returning (unless muted).
 * - Master bus architecture with limiter protection:
 *     [engineBus, sfxBus, ambientBus, policeBus] -> worldFilter (lowpass) -> masterCompressor -> masterGain -> destination
 *     uiBus -> masterCompressor (bypasses underwater low-pass so UI clicks remain crisp!)
 * - Global Underwater Low-Pass Filter + warm muffled Brown Noise submarine rumble.
 * - Pre-generated seamless 2.5s White, Pink (7-pole Voss/Kellet), and Brown noise buffers.
 * - Fast zero-GC 2D spatial pan + attenuation + strict Voice Limiter (12 PC / 7 Mobile) + category cooldowns.
 */
export class AudioEngine {
  public readonly isMobile: boolean;
  public readonly maxOneShotVoices: number;

  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private masterCompressor: DynamicsCompressorNode | null = null;
  private worldFilter: BiquadFilterNode | null = null;

  public engineBus: GainNode | null = null;
  public sfxBus: GainNode | null = null;
  public ambientBus: GainNode | null = null;
  public policeBus: GainNode | null = null;
  public uiBus: GainNode | null = null;

  // Global underwater low-frequency rumble loop (bypasses worldFilter, feeds masterCompressor)
  private underwaterRumbleSource: AudioBufferSourceNode | null = null;
  private underwaterRumbleFilter: BiquadFilterNode | null = null;
  private underwaterRumbleGain: GainNode | null = null;

  public whiteNoiseBuffer: AudioBuffer | null = null;
  public pinkNoiseBuffer: AudioBuffer | null = null;
  public brownNoiseBuffer: AudioBuffer | null = null;

  private muted: boolean;
  private masterVolume: number;
  private engineVolume: number;
  private sfxVolume: number;
  private ambientVolume: number;
  private worldPaused = false;
  private unlocked = false;
  private suspendedByVisibility = false;
  private disposed = false;

  private readonly onUnlockCallbacks: Array<() => void> = [];

  // Cached active camera listener pose (0 GC per frame)
  private listenerX = 0;
  private listenerY = 2;
  private listenerZ = 0;
  private camRightX = 1;
  private camRightZ = 0;

  // Voice limiter & per-category anti-spam cooldowns
  private readonly activeVoiceEndTimes: number[] = [];
  private readonly categoryLastMs = new Map<string, number>();

  constructor(options: AudioEngineOptions = {}) {
    this.isMobile = options.isMobile ?? false;
    this.maxOneShotVoices = this.isMobile ? 7 : 12;
    this.muted = options.initialMuted ?? false;
    this.masterVolume = clamp01(options.initialVolume ?? 0.75);
    this.engineVolume = clamp01(options.initialEngineVolume ?? 1.0);
    this.sfxVolume = clamp01(options.initialSfxVolume ?? 1.0);
    this.ambientVolume = clamp01(options.initialAmbientVolume ?? 1.0);
    if (options.onUnlock) {
      this.onUnlockCallbacks.push(options.onUnlock);
    }

    if (typeof window !== 'undefined') {
      window.addEventListener('pointerdown', this.handleFirstGesture, {
        capture: true,
        passive: true,
      });
      window.addEventListener('touchstart', this.handleFirstGesture, {
        capture: true,
        passive: true,
      });
      window.addEventListener('keydown', this.handleFirstGesture, {
        capture: true,
        passive: true,
      });
      window.addEventListener('pagehide', this.handleSuspendSignal);
      window.addEventListener('blur', this.handleSuspendSignal);
      window.addEventListener('focus', this.handleResumeSignal);
    }
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', this.handleVisibilityChange);
    }
  }

  public addUnlockListener(cb: () => void): void {
    if (this.unlocked && this.ctx) {
      cb();
      return;
    }
    if (!this.onUnlockCallbacks.includes(cb)) {
      this.onUnlockCallbacks.push(cb);
    }
  }

  public getContext(): AudioContext | null {
    return this.ctx;
  }

  public isUnlocked(): boolean {
    return this.unlocked;
  }

  public isRunning(): boolean {
    return (
      !this.disposed &&
      !this.muted &&
      this.unlocked &&
      this.ctx !== null &&
      this.ctx.state === 'running'
    );
  }

  public isMuted(): boolean {
    return this.muted;
  }

  public getMasterVolume(): number {
    return this.masterVolume;
  }

  /**
   * Synchronously initializes and unlocks Web Audio inside a user gesture handler.
   * Safe to call repeatedly (idempotent).
   */
  public unlockFromGesture(): boolean {
    if (this.disposed) return false;
    const Ctor = resolveAudioContextCtor();
    if (!Ctor) return false;

    if (!this.ctx) {
      try {
        const ctx = new Ctor();
        this.ctx = ctx;
        this.buildMixerAndBuffers(ctx);
      } catch {
        return false;
      }
    }

    const ctx = this.ctx;
    if (!ctx) return false;

    // 1-sample silent buffer trigger guarantees iOS Safari / WebKit hardware audio unlock
    try {
      const silent = ctx.createBuffer(1, 1, ctx.sampleRate);
      const src = ctx.createBufferSource();
      src.buffer = silent;
      src.connect(ctx.destination);
      src.start(0);
    } catch {
      // Ignore if context already closed
    }

    const finalizeUnlock = () => {
      if (this.disposed || !this.ctx || !this.masterGain) return;
      if (!this.unlocked) {
        this.unlocked = true;
        this.removeGestureListeners();
        const now = this.ctx.currentTime;
        // Smooth 0.35s fade-in from 0 -> target gain so startup never clicks!
        const target = this.muted ? 0 : this.masterVolume;
        this.masterGain.gain.cancelScheduledValues(now);
        this.masterGain.gain.setValueAtTime(0.0001, now);
        this.masterGain.gain.setTargetAtTime(target, now, 0.11);

        for (let i = 0; i < this.onUnlockCallbacks.length; i++) {
          this.onUnlockCallbacks[i]();
        }
        this.onUnlockCallbacks.length = 0;
      }
    };

    if (ctx.state === 'suspended') {
      void ctx
        .resume()
        .then(() => {
          if (!this.suspendedByVisibility) {
            finalizeUnlock();
          }
        })
        .catch(() => {
          // Wait for next direct gesture
        });
    } else if (ctx.state === 'running') {
      finalizeUnlock();
    }

    return true;
  }

  private buildMixerAndBuffers(ctx: AudioContext): void {
    // Master safety limiter (DynamicsCompressorNode prevents distortion/clipping on multi-car crashes)
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -12;
    comp.knee.value = 18;
    comp.ratio.value = 6;
    comp.attack.value = 0.004;
    comp.release.value = 0.15;

    const masterGain = ctx.createGain();
    masterGain.gain.value = 0.0001; // Ramped smoothly over 0.35s on unlock

    // Global world Low-Pass filter (20 kHz dry -> ~395 Hz underwater!)
    const worldFilter = ctx.createBiquadFilter();
    worldFilter.type = 'lowpass';
    worldFilter.frequency.value = 20000;
    worldFilter.Q.value = 0.7;

    const worldScale = this.worldPaused ? 0 : 1;

    const engineBus = ctx.createGain();
    engineBus.gain.value = 0.95 * this.engineVolume * worldScale;

    const sfxBus = ctx.createGain();
    sfxBus.gain.value = 1.0 * this.sfxVolume * worldScale;

    const ambientBus = ctx.createGain();
    ambientBus.gain.value = 0.92 * this.ambientVolume * worldScale;

    const policeBus = ctx.createGain();
    policeBus.gain.value = 0.9 * this.sfxVolume * worldScale;

    const uiBus = ctx.createGain();
    uiBus.gain.value = 0.82;

    engineBus.connect(worldFilter);
    sfxBus.connect(worldFilter);
    ambientBus.connect(worldFilter);
    policeBus.connect(worldFilter);

    worldFilter.connect(comp);
    // uiBus bypasses worldFilter so HUD clicks & repair confirmations never muffle underwater
    uiBus.connect(comp);
    comp.connect(masterGain);
    masterGain.connect(ctx.destination);

    this.masterCompressor = comp;
    this.masterGain = masterGain;
    this.worldFilter = worldFilter;
    this.engineBus = engineBus;
    this.sfxBus = sfxBus;
    this.ambientBus = ambientBus;
    this.policeBus = policeBus;
    this.uiBus = uiBus;

    // Pre-generate 2.5s seamless White, Pink, and Brown noise buffers once
    this.generateNoiseBuffers(ctx);

    // Subtle deep Brown Noise rumble when submerged underwater
    if (this.brownNoiseBuffer) {
      const rumSrc = ctx.createBufferSource();
      rumSrc.buffer = this.brownNoiseBuffer;
      rumSrc.loop = true;

      const rumFilt = ctx.createBiquadFilter();
      rumFilt.type = 'lowpass';
      rumFilt.frequency.value = 165;
      rumFilt.Q.value = 1.1;

      const rumGain = ctx.createGain();
      rumGain.gain.value = 0;

      rumSrc.connect(rumFilt);
      rumFilt.connect(rumGain);
      rumGain.connect(comp);
      rumSrc.start();

      this.underwaterRumbleSource = rumSrc;
      this.underwaterRumbleFilter = rumFilt;
      this.underwaterRumbleGain = rumGain;
    }
  }

  private generateNoiseBuffers(ctx: AudioContext): void {
    const sampleRate = ctx.sampleRate;
    const length = Math.floor(sampleRate * 2.5);
    const fadeLen = Math.min(2048, Math.floor(length * 0.05));

    // Deterministic fast PRNG so noise spectrum is consistent and artifact-free
    let seed = 0x3a91c5d7;
    const rand = () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return (((t ^ (t >>> 14)) >>> 0) / 4294967296) * 2 - 1;
    };

    const crossfadeLoop = (arr: Float32Array) => {
      for (let i = 0; i < fadeLen; i++) {
        const t = i / fadeLen;
        const tailIdx = length - fadeLen + i;
        arr[tailIdx] = arr[tailIdx] * (1 - t) + arr[i] * t;
      }
    };

    // 1. White Noise
    const whiteBuf = ctx.createBuffer(1, length, sampleRate);
    const white = whiteBuf.getChannelData(0);
    for (let i = 0; i < length; i++) {
      white[i] = rand();
    }
    crossfadeLoop(white);
    this.whiteNoiseBuffer = whiteBuf;

    // 2. Pink Noise (Paul Kellet's warm 7-pole -3dB/octave filter)
    const pinkBuf = ctx.createBuffer(1, length, sampleRate);
    const pink = pinkBuf.getChannelData(0);
    let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
    for (let i = 0; i < length; i++) {
      const w = rand();
      b0 = 0.99886 * b0 + w * 0.0555179;
      b1 = 0.99332 * b1 + w * 0.0750759;
      b2 = 0.96900 * b2 + w * 0.1538520;
      b3 = 0.86650 * b3 + w * 0.3104856;
      b4 = 0.55000 * b4 + w * 0.5329522;
      b5 = -0.7616 * b5 - w * 0.0168980;
      pink[i] = Math.max(-1, Math.min(1, (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.11));
      b6 = w * 0.115926;
    }
    crossfadeLoop(pink);
    this.pinkNoiseBuffer = pinkBuf;

    // 3. Brown Noise (leaky integrator -6dB/octave for rich low-end thump & rumble)
    const brownBuf = ctx.createBuffer(1, length, sampleRate);
    const brown = brownBuf.getChannelData(0);
    let last = 0;
    for (let i = 0; i < length; i++) {
      const w = rand();
      last = (last + 0.024 * w) / 1.024;
      brown[i] = Math.max(-1, Math.min(1, last * 3.4));
    }
    crossfadeLoop(brown);
    this.brownNoiseBuffer = brownBuf;
  }

  private readonly handleFirstGesture = (): void => {
    if (this.disposed) return;
    this.unlockFromGesture();
  };

  private removeGestureListeners(): void {
    if (typeof window === 'undefined') return;
    window.removeEventListener('pointerdown', this.handleFirstGesture, { capture: true });
    window.removeEventListener('touchstart', this.handleFirstGesture, { capture: true });
    window.removeEventListener('keydown', this.handleFirstGesture, { capture: true });
  }

  private readonly handleVisibilityChange = (): void => {
    if (typeof document === 'undefined') return;
    if (document.hidden) {
      this.handleSuspendSignal();
    } else {
      this.handleResumeSignal();
    }
  };

  private readonly handleSuspendSignal = (): void => {
    if (this.disposed || !this.ctx) return;
    this.suspendedByVisibility = true;
    if (this.ctx.state === 'running') {
      void this.ctx.suspend().catch(() => {});
    }
  };

  private readonly handleResumeSignal = (): void => {
    if (this.disposed || !this.ctx) return;
    this.suspendedByVisibility = false;
    if (!this.muted && this.unlocked && this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => {});
    }
  };

  public setMuted(muted: boolean): boolean {
    this.muted = muted;
    if (!muted) {
      this.unlockFromGesture();
    }
    if (this.ctx && this.masterGain) {
      const now = this.ctx.currentTime;
      this.masterGain.gain.setTargetAtTime(muted ? 0 : this.masterVolume, now, 0.04);
      if (!muted && !this.suspendedByVisibility && this.ctx.state === 'suspended') {
        void this.ctx.resume().catch(() => {});
      }
    }
    return this.muted;
  }

  public setMasterVolume(volume01: number): number {
    this.masterVolume = clamp01(volume01);
    if (this.ctx && this.masterGain && !this.muted) {
      const now = this.ctx.currentTime;
      this.masterGain.gain.setTargetAtTime(this.masterVolume, now, 0.035);
    }
    return this.masterVolume;
  }

  public getEngineVolume(): number {
    return this.engineVolume;
  }

  public getSfxVolume(): number {
    return this.sfxVolume;
  }

  public getAmbientVolume(): number {
    return this.ambientVolume;
  }

  public isWorldPaused(): boolean {
    return this.worldPaused;
  }

  public setChannelVolumes(channels: {
    engine?: number;
    sfx?: number;
    ambient?: number;
  }): void {
    if (typeof channels.engine === 'number') {
      this.engineVolume = clamp01(channels.engine);
    }
    if (typeof channels.sfx === 'number') {
      this.sfxVolume = clamp01(channels.sfx);
    }
    if (typeof channels.ambient === 'number') {
      this.ambientVolume = clamp01(channels.ambient);
    }
    this.applyWorldBusGains(0.035);
  }

  /**
   * Step 29: Smoothly fades world audio buses (engine, SFX, sirens, ambient, underwater rumble)
   * down to 0 while paused, keeping `uiBus` active so menu clicks remain crisp.
   */
  public setPaused(isPaused: boolean): void {
    if (this.worldPaused === isPaused) return;
    this.worldPaused = isPaused;
    this.applyWorldBusGains(isPaused ? 0.05 : 0.11);
  }

  private applyWorldBusGains(timeConstantSec: number): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const scale = this.worldPaused ? 0 : 1;
    if (this.engineBus) {
      this.engineBus.gain.setTargetAtTime(0.95 * this.engineVolume * scale, now, timeConstantSec);
    }
    if (this.sfxBus) {
      this.sfxBus.gain.setTargetAtTime(1.0 * this.sfxVolume * scale, now, timeConstantSec);
    }
    if (this.policeBus) {
      this.policeBus.gain.setTargetAtTime(0.9 * this.sfxVolume * scale, now, timeConstantSec);
    }
    if (this.ambientBus) {
      this.ambientBus.gain.setTargetAtTime(0.92 * this.ambientVolume * scale, now, timeConstantSec);
    }
    if (this.worldPaused && this.underwaterRumbleGain) {
      this.underwaterRumbleGain.gain.setTargetAtTime(0, now, timeConstantSec);
    }
  }

  public updateListener(
    x: number,
    y: number,
    z: number,
    camRightX: number,
    camRightZ: number
  ): void {
    this.listenerX = x;
    this.listenerY = y;
    this.listenerZ = z;
    this.camRightX = camRightX;
    this.camRightZ = camRightZ;
  }

  public updateWorldUnderwaterFilter(
    cutoffHz: number,
    q: number,
    underwaterRumbleGain: number
  ): void {
    if (!this.ctx || !this.unlocked || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    if (this.worldFilter) {
      this.worldFilter.frequency.setTargetAtTime(cutoffHz, now, 0.065);
      this.worldFilter.Q.setTargetAtTime(q, now, 0.065);
    }
    if (this.underwaterRumbleGain) {
      this.underwaterRumbleGain.gain.setTargetAtTime(underwaterRumbleGain, now, 0.08);
    }
  }

  /**
   * Zero-GC 2D spatial pan & distance attenuation relative to the active camera.
   */
  public computeSpatial(
    sourceX: number,
    sourceZ: number,
    maxDist: number,
    out: Spatial2DResult
  ): Spatial2DResult {
    return computeSpatial2D(
      sourceX,
      sourceZ,
      this.listenerX,
      this.listenerZ,
      this.camRightX,
      this.camRightZ,
      maxDist,
      out
    );
  }

  /**
   * Connects an audio node through a lightweight StereoPannerNode (when supported) into targetBus.
   */
  public connectSpatialNode(node: AudioNode, pan: number, targetBus: AudioNode): void {
    if (!this.ctx) return;
    if (typeof this.ctx.createStereoPanner === 'function' && Math.abs(pan) > 0.015) {
      const panner = this.ctx.createStereoPanner();
      panner.pan.value = pan;
      node.connect(panner);
      panner.connect(targetBus);
    } else {
      node.connect(targetBus);
    }
  }

  /**
   * Enforces hard polyphony cap (12 PC / 7 Mobile) + per-category anti-spam cooldowns.
   */
  public tryAcquireOneShotVoice(
    category: string,
    cooldownMs: number,
    durationSec: number
  ): boolean {
    if (!this.isRunning() || !this.ctx) return false;
    const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const prevMs = this.categoryLastMs.get(category) ?? -1e9;
    if (nowMs - prevMs < cooldownMs) return false;

    const nowSec = this.ctx.currentTime;
    // Prune expired voices in-place (zero allocations)
    for (let i = this.activeVoiceEndTimes.length - 1; i >= 0; i--) {
      if (this.activeVoiceEndTimes[i] <= nowSec) {
        this.activeVoiceEndTimes.splice(i, 1);
      }
    }
    if (this.activeVoiceEndTimes.length >= this.maxOneShotVoices) {
      return false;
    }

    this.categoryLastMs.set(category, nowMs);
    this.activeVoiceEndTimes.push(nowSec + Math.max(0.05, durationSec));
    return true;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    this.removeGestureListeners();
    if (typeof window !== 'undefined') {
      window.removeEventListener('pagehide', this.handleSuspendSignal);
      window.removeEventListener('blur', this.handleSuspendSignal);
      window.removeEventListener('focus', this.handleResumeSignal);
    }
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.handleVisibilityChange);
    }

    try {
      this.underwaterRumbleSource?.stop();
    } catch {
      // Ignore already stopped source
    }
    this.underwaterRumbleSource?.disconnect();
    this.underwaterRumbleFilter?.disconnect();
    this.underwaterRumbleGain?.disconnect();
    this.engineBus?.disconnect();
    this.sfxBus?.disconnect();
    this.ambientBus?.disconnect();
    this.policeBus?.disconnect();
    this.uiBus?.disconnect();
    this.worldFilter?.disconnect();
    this.masterCompressor?.disconnect();
    this.masterGain?.disconnect();

    this.onUnlockCallbacks.length = 0;
    this.activeVoiceEndTimes.length = 0;
    this.categoryLastMs.clear();

    if (this.ctx) {
      void this.ctx.close().catch(() => {});
      this.ctx = null;
    }
  }
}
