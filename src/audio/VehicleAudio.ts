import type { AudioEngine } from './AudioEngine';
import {
  type VehicleEngineProfile,
  type VehicleEngineSynthTargets,
  type VehicleTireAudioTargets,
  clamp01,
  computeVehicleEngineTargets,
  computeVehicleTireTargets,
  createWarmSaturationCurve,
  resolveVehicleEngineProfile,
} from './audioMath';

export interface VehicleAudioFrame {
  isDriving: boolean;
  engineRunning: boolean;
  rpm01: number;
  speedKmh: number;
  throttle: number;
  isReversing: boolean;
  isDrifting: boolean;
  isBurnout: boolean;
  slipIntensity: number;
  slipAngleRad: number;
  gearLabel: string;
  surface: string;
  inShallowWater: boolean;
  vehicleClass: string;
  vehicleId: string;
  hornActive: boolean;
}

/**
 * Step 26: Procedural Multi-Layer Vehicle Acoustics (`VehicleAudio`).
 *
 * - Multi-oscillator + exhaust noise engine synth through warm WaveShaper saturation
 *   and throttle-responsive lowpass filter (distinct supercar / sedan / heavy profiles).
 * - Automatic gear-shift & throttle-lift exhaust burble/pops on supercar/sport cars.
 * - Realistic starter crank + ignition blip on enter, smooth spin-down on exit.
 * - Surface-specific tire acoustics: dual narrow-bandpass burnt-rubber screech on asphalt,
 *   textured gravel/sand rustle on beach/park, pressurized water spray in shallow water.
 * - Hold-to-honk dual-tone automotive horn with warm bandpass & saturation.
 * - Strictly zero heap allocations inside update(); continuous params via setTargetAtTime.
 */
export class VehicleAudio {
  private readonly engine: AudioEngine;
  private graphReady = false;
  private disposed = false;

  // Engine synth chain
  private subOsc: OscillatorNode | null = null;
  private mainOsc: OscillatorNode | null = null;
  private harmOsc: OscillatorNode | null = null;
  private subGain: GainNode | null = null;
  private mainGain: GainNode | null = null;
  private harmGain: GainNode | null = null;
  private exhaustSrc: AudioBufferSourceNode | null = null;
  private exhaustFilter: BiquadFilterNode | null = null;
  private exhaustGain: GainNode | null = null;
  private driveShaper: WaveShaperNode | null = null;
  private engineFilter: BiquadFilterNode | null = null;
  private engineMasterGain: GainNode | null = null;

  // High-RPM intake/turbo whistle (supercar profile)
  private turboOsc: OscillatorNode | null = null;
  private turboGain: GainNode | null = null;

  // High-speed cabin wind / tire air (>65 km/h)
  private speedWindSrc: AudioBufferSourceNode | null = null;
  private speedWindFilter: BiquadFilterNode | null = null;
  private speedWindGain: GainNode | null = null;

  // Surface-specific tire friction chains
  private screechSrc: AudioBufferSourceNode | null = null;
  private screechBpLow: BiquadFilterNode | null = null;
  private screechBpHigh: BiquadFilterNode | null = null;
  private screechGain: GainNode | null = null;
  private screechToneOsc: OscillatorNode | null = null;
  private screechLfo: OscillatorNode | null = null;
  private screechLfoDepth: GainNode | null = null;
  private screechToneGain: GainNode | null = null;

  private gravelSrc: AudioBufferSourceNode | null = null;
  private gravelFilter: BiquadFilterNode | null = null;
  private gravelGain: GainNode | null = null;

  private spraySrc: AudioBufferSourceNode | null = null;
  private sprayFilter: BiquadFilterNode | null = null;
  private sprayGain: GainNode | null = null;

  // Dual-tone hold-to-honk player horn
  private hornOscA: OscillatorNode | null = null;
  private hornOscB: OscillatorNode | null = null;
  private hornFilter: BiquadFilterNode | null = null;
  private hornShaper: WaveShaperNode | null = null;
  private hornGain: GainNode | null = null;

  // Edge tracking for gear-shift pops & throttle lift burble
  private prevGearLabel = 'N';
  private prevThrottle = 0;
  private prevRpm01 = 0;
  private lastExhaustPopMs = -1e9;

  // Zero-GC scratch target structs
  private readonly engineTargets: VehicleEngineSynthTargets = {
    mainHz: 42,
    subHz: 21,
    harmHz: 63,
    harmGain: 0,
    subGain: 0,
    exhaustFreqHz: 180,
    exhaustGain: 0,
    filterCutoffHz: 220,
    turboHz: 2100,
    turboGain: 0,
    masterGain: 0,
    windGain: 0,
    windFreqHz: 360,
  };
  private readonly tireTargets: VehicleTireAudioTargets = {
    asphaltScreechGain: 0,
    asphaltLowHz: 780,
    asphaltHighHz: 1380,
    asphaltToneHz: 960,
    asphaltToneGain: 0,
    gravelGain: 0,
    gravelHz: 620,
    waterSprayGain: 0,
    waterSprayHz: 1150,
  };

  constructor(engine: AudioEngine) {
    this.engine = engine;
    this.engine.addUnlockListener(() => {
      if (!this.disposed) {
        this.setupGraph();
      }
    });
  }

  private setupGraph(): void {
    if (this.graphReady || this.disposed) return;
    const ctx = this.engine.getContext();
    const engineBus = this.engine.engineBus;
    const sfxBus = this.engine.sfxBus;
    if (!ctx || !engineBus || !sfxBus) return;

    // 1. Multi-layer engine synth -> WaveShaper -> dynamic LowPass -> engineBus
    const driveShaper = ctx.createWaveShaper();
    driveShaper.curve = createWarmSaturationCurve(1.65, 256);
    driveShaper.oversample = 'none';

    const engineFilter = ctx.createBiquadFilter();
    engineFilter.type = 'lowpass';
    engineFilter.frequency.value = 240;
    engineFilter.Q.value = 1.15;

    const engineMasterGain = ctx.createGain();
    engineMasterGain.gain.value = 0;

    driveShaper.connect(engineFilter);
    engineFilter.connect(engineMasterGain);
    engineMasterGain.connect(engineBus);

    const subOsc = ctx.createOscillator();
    subOsc.type = 'sine';
    subOsc.frequency.value = 24;
    const subGain = ctx.createGain();
    subGain.gain.value = 0.5;
    subOsc.connect(subGain);
    subGain.connect(driveShaper);
    subOsc.start();

    const mainOsc = ctx.createOscillator();
    mainOsc.type = 'sawtooth';
    mainOsc.frequency.value = 48;
    const mainGain = ctx.createGain();
    mainGain.gain.value = 0.46;
    mainOsc.connect(mainGain);
    mainGain.connect(driveShaper);
    mainOsc.start();

    const harmOsc = ctx.createOscillator();
    harmOsc.type = 'triangle';
    harmOsc.frequency.value = 72;
    const harmGain = ctx.createGain();
    harmGain.gain.value = 0.2;
    harmOsc.connect(harmGain);
    harmGain.connect(driveShaper);
    harmOsc.start();

    if (this.engine.brownNoiseBuffer) {
      const exhaustSrc = ctx.createBufferSource();
      exhaustSrc.buffer = this.engine.brownNoiseBuffer;
      exhaustSrc.loop = true;

      const exhaustFilter = ctx.createBiquadFilter();
      exhaustFilter.type = 'bandpass';
      exhaustFilter.frequency.value = 220;
      exhaustFilter.Q.value = 1.35;

      const exhaustGain = ctx.createGain();
      exhaustGain.gain.value = 0;

      exhaustSrc.connect(exhaustFilter);
      exhaustFilter.connect(exhaustGain);
      exhaustGain.connect(driveShaper);
      exhaustSrc.start();

      this.exhaustSrc = exhaustSrc;
      this.exhaustFilter = exhaustFilter;
      this.exhaustGain = exhaustGain;
    }

    // High-RPM intake / turbo whistle (supercar)
    const turboOsc = ctx.createOscillator();
    turboOsc.type = 'sine';
    turboOsc.frequency.value = 2200;
    const turboGain = ctx.createGain();
    turboGain.gain.value = 0;
    turboOsc.connect(turboGain);
    turboGain.connect(engineBus);
    turboOsc.start();

    // High-speed aerodynamic wind rush
    if (this.engine.pinkNoiseBuffer) {
      const speedWindSrc = ctx.createBufferSource();
      speedWindSrc.buffer = this.engine.pinkNoiseBuffer;
      speedWindSrc.loop = true;

      const speedWindFilter = ctx.createBiquadFilter();
      speedWindFilter.type = 'bandpass';
      speedWindFilter.frequency.value = 450;
      speedWindFilter.Q.value = 0.9;

      const speedWindGain = ctx.createGain();
      speedWindGain.gain.value = 0;

      speedWindSrc.connect(speedWindFilter);
      speedWindFilter.connect(speedWindGain);
      speedWindGain.connect(engineBus);
      speedWindSrc.start();

      this.speedWindSrc = speedWindSrc;
      this.speedWindFilter = speedWindFilter;
      this.speedWindGain = speedWindGain;

      // 2a. Asphalt burnt-rubber screech (dual narrow bandpass + LFO-modulated subtle tone)
      const screechSrc = ctx.createBufferSource();
      screechSrc.buffer = this.engine.pinkNoiseBuffer;
      screechSrc.loop = true;

      const screechBpLow = ctx.createBiquadFilter();
      screechBpLow.type = 'bandpass';
      screechBpLow.frequency.value = 780;
      screechBpLow.Q.value = 7.2;

      const screechBpHigh = ctx.createBiquadFilter();
      screechBpHigh.type = 'bandpass';
      screechBpHigh.frequency.value = 1380;
      screechBpHigh.Q.value = 7.4;

      const screechGain = ctx.createGain();
      screechGain.gain.value = 0;

      screechSrc.connect(screechBpLow);
      screechSrc.connect(screechBpHigh);
      screechBpLow.connect(screechGain);
      screechBpHigh.connect(screechGain);
      screechGain.connect(sfxBus);
      screechSrc.start();

      const screechToneOsc = ctx.createOscillator();
      screechToneOsc.type = 'triangle';
      screechToneOsc.frequency.value = 960;

      const screechLfo = ctx.createOscillator();
      screechLfo.type = 'sine';
      screechLfo.frequency.value = 21;
      const screechLfoDepth = ctx.createGain();
      screechLfoDepth.gain.value = 18;
      screechLfo.connect(screechLfoDepth);
      screechLfoDepth.connect(screechToneOsc.frequency);

      const screechToneGain = ctx.createGain();
      screechToneGain.gain.value = 0;
      screechToneOsc.connect(screechToneGain);
      screechToneGain.connect(sfxBus);
      screechToneOsc.start();
      screechLfo.start();

      this.screechSrc = screechSrc;
      this.screechBpLow = screechBpLow;
      this.screechBpHigh = screechBpHigh;
      this.screechGain = screechGain;
      this.screechToneOsc = screechToneOsc;
      this.screechLfo = screechLfo;
      this.screechLfoDepth = screechLfoDepth;
      this.screechToneGain = screechToneGain;

      // 2b. Sand / Park gravel tire rustle
      const gravelSrc = ctx.createBufferSource();
      gravelSrc.buffer = this.engine.pinkNoiseBuffer;
      gravelSrc.loop = true;

      const gravelFilter = ctx.createBiquadFilter();
      gravelFilter.type = 'bandpass';
      gravelFilter.frequency.value = 580;
      gravelFilter.Q.value = 1.4;

      const gravelGain = ctx.createGain();
      gravelGain.gain.value = 0;

      gravelSrc.connect(gravelFilter);
      gravelFilter.connect(gravelGain);
      gravelGain.connect(sfxBus);
      gravelSrc.start();

      this.gravelSrc = gravelSrc;
      this.gravelFilter = gravelFilter;
      this.gravelGain = gravelGain;
    }

    // 2c. Shallow water wheel spray
    if (this.engine.whiteNoiseBuffer) {
      const spraySrc = ctx.createBufferSource();
      spraySrc.buffer = this.engine.whiteNoiseBuffer;
      spraySrc.loop = true;

      const sprayFilter = ctx.createBiquadFilter();
      sprayFilter.type = 'bandpass';
      sprayFilter.frequency.value = 1150;
      sprayFilter.Q.value = 1.25;

      const sprayGain = ctx.createGain();
      sprayGain.gain.value = 0;

      spraySrc.connect(sprayFilter);
      sprayFilter.connect(sprayGain);
      sprayGain.connect(sfxBus);
      spraySrc.start();

      this.spraySrc = spraySrc;
      this.sprayFilter = sprayFilter;
      this.sprayGain = sprayGain;
    }

    // 3. Hold-to-honk dual-tone automotive horn
    const hornOscA = ctx.createOscillator();
    hornOscA.type = 'sawtooth';
    hornOscA.frequency.value = 392;

    const hornOscB = ctx.createOscillator();
    hornOscB.type = 'sawtooth';
    hornOscB.frequency.value = 494;

    const hornFilter = ctx.createBiquadFilter();
    hornFilter.type = 'bandpass';
    hornFilter.frequency.value = 1080;
    hornFilter.Q.value = 1.35;

    const hornShaper = ctx.createWaveShaper();
    hornShaper.curve = createWarmSaturationCurve(1.85, 128);

    const hornGain = ctx.createGain();
    hornGain.gain.value = 0;

    hornOscA.connect(hornFilter);
    hornOscB.connect(hornFilter);
    hornFilter.connect(hornShaper);
    hornShaper.connect(hornGain);
    hornGain.connect(sfxBus);
    hornOscA.start();
    hornOscB.start();

    this.subOsc = subOsc;
    this.mainOsc = mainOsc;
    this.harmOsc = harmOsc;
    this.subGain = subGain;
    this.mainGain = mainGain;
    this.harmGain = harmGain;
    this.driveShaper = driveShaper;
    this.engineFilter = engineFilter;
    this.engineMasterGain = engineMasterGain;
    this.turboOsc = turboOsc;
    this.turboGain = turboGain;
    this.hornOscA = hornOscA;
    this.hornOscB = hornOscB;
    this.hornFilter = hornFilter;
    this.hornShaper = hornShaper;
    this.hornGain = hornGain;
    this.graphReady = true;
  }

  public update(frame: VehicleAudioFrame): void {
    const profile = resolveVehicleEngineProfile(frame.vehicleClass, frame.vehicleId);

    // Gear-shift & high-RPM throttle-lift exhaust pop detection (sport/supercar)
    if (frame.isDriving && frame.engineRunning && profile.hasExhaustPops) {
      const gearChanged =
        frame.gearLabel !== this.prevGearLabel &&
        frame.gearLabel !== 'N' &&
        frame.gearLabel !== 'R' &&
        this.prevGearLabel !== 'N' &&
        this.prevGearLabel !== 'R';
      const liftedAtHighRpm =
        this.prevThrottle > 0.55 && frame.throttle < 0.12 && this.prevRpm01 > 0.68;
      if ((gearChanged && this.prevRpm01 > 0.58) || liftedAtHighRpm) {
        this.playExhaustPop(gearChanged ? 0.72 : 0.92);
      }
    }
    this.prevGearLabel = frame.gearLabel;
    this.prevThrottle = frame.throttle;
    this.prevRpm01 = frame.rpm01;

    if (!this.graphReady || !this.engine.isRunning()) return;
    const ctx = this.engine.getContext();
    if (!ctx) return;
    const now = ctx.currentTime;

    const eng = computeVehicleEngineTargets(
      frame.rpm01,
      frame.speedKmh,
      frame.throttle,
      frame.isReversing,
      frame.isDriving && frame.engineRunning,
      profile,
      this.engineTargets
    );

    // Continuous smooth updates (strictly setTargetAtTime — zero clicks/zipper noise)
    this.mainOsc?.frequency.setTargetAtTime(eng.mainHz, now, 0.032);
    this.subOsc?.frequency.setTargetAtTime(eng.subHz, now, 0.035);
    this.harmOsc?.frequency.setTargetAtTime(eng.harmHz, now, 0.032);
    this.subGain?.gain.setTargetAtTime(eng.subGain, now, 0.045);
    this.harmGain?.gain.setTargetAtTime(eng.harmGain, now, 0.045);
    this.exhaustFilter?.frequency.setTargetAtTime(eng.exhaustFreqHz, now, 0.045);
    this.exhaustGain?.gain.setTargetAtTime(eng.exhaustGain, now, 0.045);
    this.engineFilter?.frequency.setTargetAtTime(eng.filterCutoffHz, now, 0.045);
    this.engineMasterGain?.gain.setTargetAtTime(eng.masterGain, now, 0.055);
    this.turboOsc?.frequency.setTargetAtTime(eng.turboHz, now, 0.04);
    this.turboGain?.gain.setTargetAtTime(eng.turboGain, now, 0.05);
    this.speedWindFilter?.frequency.setTargetAtTime(eng.windFreqHz, now, 0.08);
    this.speedWindGain?.gain.setTargetAtTime(eng.windGain, now, 0.09);

    // Tire friction across Asphalt / Sand-Park / Shallow Water
    const tire = computeVehicleTireTargets(
      frame.slipIntensity,
      frame.slipAngleRad,
      frame.isDrifting,
      frame.isBurnout,
      frame.speedKmh,
      frame.surface,
      frame.inShallowWater,
      frame.isDriving,
      this.tireTargets
    );
    this.screechBpLow?.frequency.setTargetAtTime(tire.asphaltLowHz, now, 0.035);
    this.screechBpHigh?.frequency.setTargetAtTime(tire.asphaltHighHz, now, 0.035);
    this.screechGain?.gain.setTargetAtTime(tire.asphaltScreechGain, now, 0.038);
    this.screechToneOsc?.frequency.setTargetAtTime(tire.asphaltToneHz, now, 0.035);
    this.screechToneGain?.gain.setTargetAtTime(tire.asphaltToneGain, now, 0.04);

    this.gravelFilter?.frequency.setTargetAtTime(tire.gravelHz, now, 0.05);
    this.gravelGain?.gain.setTargetAtTime(tire.gravelGain, now, 0.05);

    this.sprayFilter?.frequency.setTargetAtTime(tire.waterSprayHz, now, 0.05);
    this.sprayGain?.gain.setTargetAtTime(tire.waterSprayGain, now, 0.055);

    // Hold-to-honk dual-tone horn
    const hornOn = frame.isDriving && frame.hornActive;
    if (hornOn) {
      this.hornOscA?.frequency.setTargetAtTime(profile.hornHzA, now, 0.012);
      this.hornOscB?.frequency.setTargetAtTime(profile.hornHzB, now, 0.012);
      this.hornGain?.gain.setTargetAtTime(0.135, now, 0.014);
    } else {
      this.hornGain?.gain.setTargetAtTime(0, now, 0.03);
    }
  }

  /**
   * Short crisp exhaust crackle / burble on upshift or off-throttle rev decay (sport/supercar).
   */
  public playExhaustPop(intensity01 = 0.8): void {
    const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (nowMs - this.lastExhaustPopMs < 380) return;
    if (!this.engine.tryAcquireOneShotVoice('exhaust_pop', 220, 0.18)) return;
    const ctx = this.engine.getContext();
    const bus = this.engine.engineBus;
    const noiseBuf = this.engine.brownNoiseBuffer;
    if (!ctx || !bus || !noiseBuf) return;

    this.lastExhaustPopMs = nowMs;
    const now = ctx.currentTime;
    const amp = 0.08 + clamp01(intensity01) * 0.1;

    // Double subtle backfire pop (main + quick echo)
    const count = intensity01 > 0.8 ? 2 : 1;
    for (let i = 0; i < count; i++) {
      const start = now + i * 0.068;
      const src = ctx.createBufferSource();
      src.buffer = noiseBuf;

      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(240 + i * 75, start);
      bp.Q.value = 1.6;

      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.linearRampToValueAtTime(amp * (i === 0 ? 1 : 0.62), start + 0.008);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.085);

      src.connect(bp);
      bp.connect(gain);
      gain.connect(bus);
      src.start(start);
      src.stop(start + 0.095);
    }
  }

  /**
   * Authentic ~0.35s starter motor crank + engine catch & rev blip upon entering a vehicle.
   */
  public playEngineStart(vehicleClass: string, vehicleId = ''): void {
    if (!this.engine.tryAcquireOneShotVoice('engine_start', 350, 0.55)) return;
    const ctx = this.engine.getContext();
    const bus = this.engine.engineBus;
    if (!ctx || !bus) return;

    const profile: VehicleEngineProfile = resolveVehicleEngineProfile(vehicleClass, vehicleId);
    const now = ctx.currentTime;

    // 1. Starter solenoid cranking (3 rapid compression pulses over 0.24s)
    const crankOsc = ctx.createOscillator();
    crankOsc.type = 'sawtooth';
    crankOsc.frequency.setValueAtTime(118, now);
    crankOsc.frequency.linearRampToValueAtTime(148, now + 0.22);

    const crankFilt = ctx.createBiquadFilter();
    crankFilt.type = 'bandpass';
    crankFilt.frequency.value = 420;
    crankFilt.Q.value = 2.0;

    const crankGain = ctx.createGain();
    crankGain.gain.setValueAtTime(0.0001, now);
    for (let i = 0; i < 3; i++) {
      const t0 = now + i * 0.075;
      crankGain.gain.linearRampToValueAtTime(0.075, t0 + 0.022);
      crankGain.gain.linearRampToValueAtTime(0.015, t0 + 0.068);
    }
    crankGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.24);

    crankOsc.connect(crankFilt);
    crankFilt.connect(crankGain);
    crankGain.connect(bus);
    crankOsc.start(now);
    crankOsc.stop(now + 0.25);

    // 2. Warm ignition flare & settle to idle
    const flareStart = now + 0.19;
    const flareOsc = ctx.createOscillator();
    flareOsc.type = 'sawtooth';
    flareOsc.frequency.setValueAtTime(profile.idleHz * 0.9, flareStart);
    flareOsc.frequency.exponentialRampToValueAtTime(profile.idleHz * 2.15, flareStart + 0.11);
    flareOsc.frequency.exponentialRampToValueAtTime(profile.idleHz * 1.05, flareStart + 0.34);

    const flareFilt = ctx.createBiquadFilter();
    flareFilt.type = 'lowpass';
    flareFilt.frequency.setValueAtTime(profile.filterMinHz * 2.4, flareStart);
    flareFilt.frequency.exponentialRampToValueAtTime(profile.filterMinHz, flareStart + 0.34);

    const flareGain = ctx.createGain();
    flareGain.gain.setValueAtTime(0.0001, flareStart);
    flareGain.gain.linearRampToValueAtTime(0.14, flareStart + 0.05);
    flareGain.gain.exponentialRampToValueAtTime(0.0001, flareStart + 0.36);

    flareOsc.connect(flareFilt);
    flareFilt.connect(flareGain);
    flareGain.connect(bus);
    flareOsc.start(flareStart);
    flareOsc.stop(flareStart + 0.38);
  }

  /**
   * Smooth ~0.28s ignition cut spin-down when exiting a vehicle cleanly.
   */
  public playEngineStop(vehicleClass: string, vehicleId = ''): void {
    if (!this.engine.tryAcquireOneShotVoice('engine_stop', 300, 0.32)) return;
    const ctx = this.engine.getContext();
    const bus = this.engine.engineBus;
    if (!ctx || !bus) return;

    const profile = resolveVehicleEngineProfile(vehicleClass, vehicleId);
    const now = ctx.currentTime;

    const osc = ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(profile.idleHz * 1.08, now);
    osc.frequency.exponentialRampToValueAtTime(18, now + 0.26);

    const filt = ctx.createBiquadFilter();
    filt.type = 'lowpass';
    filt.frequency.value = 340;

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.095, now);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.27);

    osc.connect(filt);
    filt.connect(gain);
    gain.connect(bus);
    osc.start(now);
    osc.stop(now + 0.28);
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.graphReady = false;

    const stopNode = (node: AudioScheduledSourceNode | null) => {
      if (!node) return;
      try {
        node.stop();
      } catch {
        // Ignore already stopped
      }
      node.disconnect();
    };

    stopNode(this.subOsc);
    stopNode(this.mainOsc);
    stopNode(this.harmOsc);
    stopNode(this.exhaustSrc);
    stopNode(this.turboOsc);
    stopNode(this.speedWindSrc);
    stopNode(this.screechSrc);
    stopNode(this.screechToneOsc);
    stopNode(this.screechLfo);
    stopNode(this.gravelSrc);
    stopNode(this.spraySrc);
    stopNode(this.hornOscA);
    stopNode(this.hornOscB);

    this.subGain?.disconnect();
    this.mainGain?.disconnect();
    this.harmGain?.disconnect();
    this.exhaustFilter?.disconnect();
    this.exhaustGain?.disconnect();
    this.driveShaper?.disconnect();
    this.engineFilter?.disconnect();
    this.engineMasterGain?.disconnect();
    this.turboGain?.disconnect();
    this.speedWindFilter?.disconnect();
    this.speedWindGain?.disconnect();
    this.screechBpLow?.disconnect();
    this.screechBpHigh?.disconnect();
    this.screechGain?.disconnect();
    this.screechLfoDepth?.disconnect();
    this.screechToneGain?.disconnect();
    this.gravelFilter?.disconnect();
    this.gravelGain?.disconnect();
    this.sprayFilter?.disconnect();
    this.sprayGain?.disconnect();
    this.hornFilter?.disconnect();
    this.hornShaper?.disconnect();
    this.hornGain?.disconnect();
  }
}
