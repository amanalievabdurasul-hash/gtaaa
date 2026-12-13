import type { AudioEngine } from './AudioEngine';
import { type AmbientAudioTargets, computeAmbientTargets } from './audioMath';

export interface AmbientAudioFrame {
  camX: number;
  camY: number;
  camZ: number;
  waterLineZ: number;
  nightFactor: number;
  inDowntown: boolean;
  inPark: boolean;
  isUnderwater: boolean;
}

/**
 * Step 26: Spatial City, Pacific Surf, Altitude Wind & Global Underwater Ambience (`AmbientAudio`).
 *
 * - Runs 3 ultra-lightweight continuous noise beds lazily initialized after user unlock:
 *   1) Metropolis hum (warm low-passed Brown noise, richer in Downtown by day, hush in Park & night)
 *   2) Pacific ocean surf (Pink noise modulated by a 0.14 Hz breathing wave LFO on filter cutoff,
 *      0% inland -> 100% along beach, promenade & pier)
 *   3) High-altitude breeze (Pink noise bandpass rising softly above 25m on skyscraper roofs / FreeCam)
 * - Drives `AudioEngine.updateWorldUnderwaterFilter(...)` for realistic 395 Hz underwater muffling.
 */
export class AmbientAudio {
  private readonly engine: AudioEngine;
  private graphReady = false;
  private disposed = false;

  // 1. Metropolis bed
  private citySrc: AudioBufferSourceNode | null = null;
  private cityFilter: BiquadFilterNode | null = null;
  private cityGain: GainNode | null = null;

  // 2. Pacific Ocean surf with slow wave-swell LFO
  private surfSrc: AudioBufferSourceNode | null = null;
  private surfFilter: BiquadFilterNode | null = null;
  private surfLfo: OscillatorNode | null = null;
  private surfLfoDepth: GainNode | null = null;
  private surfGain: GainNode | null = null;

  // 3. High-altitude wind
  private windSrc: AudioBufferSourceNode | null = null;
  private windFilter: BiquadFilterNode | null = null;
  private windGain: GainNode | null = null;

  // Zero-GC scratch target struct
  private readonly targets: AmbientAudioTargets = {
    cityBedGain: 0,
    cityBedFilterHz: 180,
    oceanSurfGain: 0,
    altitudeWindGain: 0,
    altitudeWindHz: 420,
    worldLowpassHz: 20000,
    worldLowpassQ: 0.7,
    underwaterRumbleGain: 0,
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
    const ambientBus = this.engine.ambientBus;
    if (!ctx || !ambientBus) return;

    // 1. City bed (warm Brown noise lowpass)
    if (this.engine.brownNoiseBuffer) {
      const citySrc = ctx.createBufferSource();
      citySrc.buffer = this.engine.brownNoiseBuffer;
      citySrc.loop = true;

      const cityFilter = ctx.createBiquadFilter();
      cityFilter.type = 'lowpass';
      cityFilter.frequency.value = 180;
      cityFilter.Q.value = 0.7;

      const cityGain = ctx.createGain();
      cityGain.gain.value = 0;

      citySrc.connect(cityFilter);
      cityFilter.connect(cityGain);
      cityGain.connect(ambientBus);
      citySrc.start();

      this.citySrc = citySrc;
      this.cityFilter = cityFilter;
      this.cityGain = cityGain;
    }

    // 2. Pacific Ocean surf (Pink noise + 0.14 Hz gentle rolling wave LFO on filter cutoff)
    if (this.engine.pinkNoiseBuffer) {
      const surfSrc = ctx.createBufferSource();
      surfSrc.buffer = this.engine.pinkNoiseBuffer;
      surfSrc.loop = true;

      const surfFilter = ctx.createBiquadFilter();
      surfFilter.type = 'lowpass';
      surfFilter.frequency.value = 640;
      surfFilter.Q.value = 0.85;

      const surfLfo = ctx.createOscillator();
      surfLfo.type = 'sine';
      surfLfo.frequency.value = 0.14;
      const surfLfoDepth = ctx.createGain();
      surfLfoDepth.gain.value = 260;
      surfLfo.connect(surfLfoDepth);
      surfLfoDepth.connect(surfFilter.frequency);

      const surfGain = ctx.createGain();
      surfGain.gain.value = 0;

      surfSrc.connect(surfFilter);
      surfFilter.connect(surfGain);
      surfGain.connect(ambientBus);
      surfSrc.start();
      surfLfo.start();

      this.surfSrc = surfSrc;
      this.surfFilter = surfFilter;
      this.surfLfo = surfLfo;
      this.surfLfoDepth = surfLfoDepth;
      this.surfGain = surfGain;

      // 3. High-altitude wind (>25m)
      const windSrc = ctx.createBufferSource();
      windSrc.buffer = this.engine.pinkNoiseBuffer;
      windSrc.loop = true;

      const windFilter = ctx.createBiquadFilter();
      windFilter.type = 'bandpass';
      windFilter.frequency.value = 460;
      windFilter.Q.value = 1.45;

      const windGain = ctx.createGain();
      windGain.gain.value = 0;

      windSrc.connect(windFilter);
      windFilter.connect(windGain);
      windGain.connect(ambientBus);
      windSrc.start();

      this.windSrc = windSrc;
      this.windFilter = windFilter;
      this.windGain = windGain;
    }

    this.graphReady = true;
  }

  public update(frame: AmbientAudioFrame): void {
    if (!this.graphReady || !this.engine.isRunning()) return;
    const ctx = this.engine.getContext();
    if (!ctx) return;

    const t = computeAmbientTargets(
      frame.camX,
      frame.camY,
      frame.camZ,
      frame.waterLineZ,
      frame.nightFactor,
      frame.inDowntown,
      frame.inPark,
      frame.isUnderwater,
      this.targets
    );

    const now = ctx.currentTime;
    this.cityFilter?.frequency.setTargetAtTime(t.cityBedFilterHz, now, 0.15);
    this.cityGain?.gain.setTargetAtTime(t.cityBedGain, now, 0.16);
    this.surfGain?.gain.setTargetAtTime(t.oceanSurfGain, now, 0.16);
    this.windFilter?.frequency.setTargetAtTime(t.altitudeWindHz, now, 0.12);
    this.windGain?.gain.setTargetAtTime(t.altitudeWindGain, now, 0.14);

    // Update global world low-pass filter & muffled underwater rumble
    this.engine.updateWorldUnderwaterFilter(
      t.worldLowpassHz,
      t.worldLowpassQ,
      t.underwaterRumbleGain
    );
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

    stopNode(this.citySrc);
    stopNode(this.surfSrc);
    stopNode(this.surfLfo);
    stopNode(this.windSrc);

    this.cityFilter?.disconnect();
    this.cityGain?.disconnect();
    this.surfFilter?.disconnect();
    this.surfLfoDepth?.disconnect();
    this.surfGain?.disconnect();
    this.windFilter?.disconnect();
    this.windGain?.disconnect();
  }
}
