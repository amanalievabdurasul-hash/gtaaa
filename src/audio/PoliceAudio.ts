import type { AudioEngine } from './AudioEngine';
import { computeSpatial2D, type Spatial2DResult } from './audioMath';

export type PoliceSirenMode = 'wail' | 'yelp';

export interface PoliceSirenSource {
  readonly id: string;
  readonly x: number;
  readonly z: number;
  readonly vx: number;
  readonly vz: number;
  readonly active: boolean;
  readonly mode: PoliceSirenMode;
}

interface SirenVoiceNodes {
  oscMain: OscillatorNode;
  oscHarm: OscillatorNode;
  harmGain: GainNode;
  shaper: WaveShaperNode;
  filter: BiquadFilterNode;
  gain: GainNode;
  panner: StereoPannerNode;
  phase: number;
  assignedId: string | null;
}

const MAX_SIREN_VOICES = 2;
const MAX_SIREN_DISTANCE_M = 175;
const AIRHORN_COOLDOWN_SEC = 0.65;

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function makeSoftClipCurve(): Float32Array<ArrayBuffer> {
  const samples = 256;
  const curve = new Float32Array(new ArrayBuffer(samples * 4));
  for (let i = 0; i < samples; i++) {
    const x = (i * 2) / (samples - 1) - 1;
    // Gentle tanh-like speaker warmth without harsh digital clipping
    curve[i] = Math.tanh(x * 1.9);
  }
  return curve;
}

/**
 * Step 28: Procedural Web Audio Police Siren, Airhorn & Dispatch Radio Synth.
 * - Up to 2 simultaneous spatialized siren voices routed into AudioEngine.policeBus
 *   (inherits underwater low-pass filtering, master limiter, and mute automatically).
 * - Wail (620..1380 Hz / 3.6s), Yelp (660..1460 Hz / 0.36s), Doppler ±4%, Airhorn,
 *   and crisp Dispatch Radio cues on star increase, evasion, and busted.
 * - Strictly 0 GC allocations inside update().
 */
export class PoliceAudio {
  private readonly engine: AudioEngine;
  private readonly voices: SirenVoiceNodes[] = [];
  private initialized = false;
  private disposed = false;

  private airhornCooldownSec = 0;
  private readonly spatialScratch: Spatial2DResult = { gain: 0, pan: 0 };
  private readonly topIndicesScratch: [number, number] = [-1, -1];
  private readonly topDistSqScratch: [number, number] = [Infinity, Infinity];

  constructor(engine: AudioEngine) {
    this.engine = engine;
  }

  private ensureInitialized(): boolean {
    if (this.disposed) return false;
    if (this.initialized) return true;
    const ctx = this.engine.getContext();
    const bus = this.engine.policeBus;
    if (!ctx || !bus) return false;

    const curve = makeSoftClipCurve();

    for (let i = 0; i < MAX_SIREN_VOICES; i++) {
      const oscMain = ctx.createOscillator();
      oscMain.type = 'triangle';
      oscMain.frequency.value = 740;

      const oscHarm = ctx.createOscillator();
      oscHarm.type = 'sawtooth';
      oscHarm.frequency.value = 1480;

      const harmGain = ctx.createGain();
      harmGain.gain.value = 0.16;

      const shaper = ctx.createWaveShaper();
      shaper.curve = curve;
      shaper.oversample = 'none';

      const filter = ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.value = 1050;
      filter.Q.value = 1.55;

      const gain = ctx.createGain();
      gain.gain.value = 0;

      const panner = ctx.createStereoPanner();
      panner.pan.value = 0;

      oscMain.connect(shaper);
      oscHarm.connect(harmGain);
      harmGain.connect(shaper);
      shaper.connect(filter);
      filter.connect(gain);
      gain.connect(panner);
      panner.connect(bus);

      oscMain.start();
      oscHarm.start();

      this.voices.push({
        oscMain,
        oscHarm,
        harmGain,
        shaper,
        filter,
        gain,
        panner,
        phase: i * 0.43, // Offset phases so 2 sirens create rich polyphonic chorus
        assignedId: null,
      });
    }

    this.initialized = true;
    return true;
  }

  /**
   * Updates up to 2 closest active police sirens with stereo panning, distance attenuation,
   * Wail/Yelp sweep, and subtle ±4% Doppler pitch shift (strictly 0 GC).
   */
  public update(
    dt: number,
    sources: readonly PoliceSirenSource[],
    sourceCount: number,
    listenerX: number,
    listenerZ: number,
    listenerVx: number,
    listenerVz: number,
    camRightX: number,
    camRightZ: number
  ): void {
    if (this.disposed) return;
    if (this.airhornCooldownSec > 0) {
      this.airhornCooldownSec = Math.max(0, this.airhornCooldownSec - dt);
    }

    if (!this.engine.isUnlocked) return;

    // Pick up to 2 closest active siren sources within audible range (0 GC)
    let idx0 = -1;
    let idx1 = -1;
    let dSq0 = MAX_SIREN_DISTANCE_M * MAX_SIREN_DISTANCE_M;
    let dSq1 = dSq0;

    for (let i = 0; i < sourceCount; i++) {
      const s = sources[i];
      if (!s || !s.active) continue;
      const dx = s.x - listenerX;
      const dz = s.z - listenerZ;
      const dSq = dx * dx + dz * dz;
      if (dSq < dSq0) {
        dSq1 = dSq0;
        idx1 = idx0;
        dSq0 = dSq;
        idx0 = i;
      } else if (dSq < dSq1) {
        dSq1 = dSq;
        idx1 = i;
      }
    }

    if (idx0 < 0 && !this.initialized) return;
    if (!this.ensureInitialized()) return;

    const ctx = this.engine.getContext();
    if (!ctx) return;

    this.topIndicesScratch[0] = idx0;
    this.topIndicesScratch[1] = idx1;
    this.topDistSqScratch[0] = dSq0;
    this.topDistSqScratch[1] = dSq1;

    const now = ctx.currentTime;
    const safeDt = Math.max(0, Math.min(0.1, dt));

    for (let v = 0; v < MAX_SIREN_VOICES; v++) {
      const voice = this.voices[v];
      const srcIdx = this.topIndicesScratch[v];
      if (srcIdx < 0) {
        voice.assignedId = null;
        voice.gain.gain.setTargetAtTime(0, now, 0.06);
        continue;
      }

      const src = sources[srcIdx];
      voice.assignedId = src.id;

      // Advance smooth LFO phase according to Wail (3.6s) or Yelp (0.36s)
      const periodSec = src.mode === 'yelp' ? 0.36 : 3.6;
      voice.phase = (voice.phase + safeDt / periodSec) % 1.0;

      // Smooth asymmetric siren contour (slightly faster rise than fall)
      const sweep01 = 0.5 - 0.5 * Math.cos(voice.phase * Math.PI * 2);
      const baseFreq =
        src.mode === 'yelp' ? 660 + sweep01 * 800 : 620 + sweep01 * 760;

      // Spatial 2D gain & stereo pan
      computeSpatial2D(
        src.x,
        src.z,
        listenerX,
        listenerZ,
        camRightX,
        camRightZ,
        MAX_SIREN_DISTANCE_M,
        this.spatialScratch
      );

      // Subtle ±4% Doppler pitch shift based on radial closing velocity
      let dopplerMult = 1.0;
      const dist = Math.sqrt(this.topDistSqScratch[v]);
      if (dist > 1.5) {
        const nx = (src.x - listenerX) / dist;
        const nz = (src.z - listenerZ) / dist;
        const relVx = src.vx - listenerVx;
        const relVz = src.vz - listenerVz;
        const radialVel = relVx * nx + relVz * nz; // negative = approaching
        dopplerMult = 1.0 + clamp(-radialVel / 220, -0.04, 0.04);
      }

      const freq = baseFreq * dopplerMult;
      // Second voice slightly attenuated so two overlapping sirens don't clip the mix
      const voiceGain = this.spatialScratch.gain * (v === 0 ? 0.32 : 0.22);

      voice.oscMain.frequency.setTargetAtTime(freq, now, 0.018);
      voice.oscHarm.frequency.setTargetAtTime(freq * 2.0, now, 0.018);
      voice.filter.frequency.setTargetAtTime(clamp(freq * 1.12, 720, 1850), now, 0.025);
      voice.gain.gain.setTargetAtTime(voiceGain, now, 0.04);
      voice.panner.pan.setTargetAtTime(this.spatialScratch.pan, now, 0.04);
    }
  }

  /**
   * Short punchy two-tone police airhorn burst (235 Hz + 295 Hz, 0.34s).
   */
  public playAirhorn(
    sourceX: number,
    sourceZ: number,
    listenerX: number,
    listenerZ: number,
    camRightX: number,
    camRightZ: number
  ): void {
    if (this.disposed || this.airhornCooldownSec > 0) return;
    if (!this.engine.isUnlocked) return;
    const ctx = this.engine.getContext();
    const bus = this.engine.policeBus;
    if (!ctx || !bus) return;

    computeSpatial2D(
      sourceX,
      sourceZ,
      listenerX,
      listenerZ,
      camRightX,
      camRightZ,
      110,
      this.spatialScratch
    );
    if (this.spatialScratch.gain < 0.02) return;

    this.airhornCooldownSec = AIRHORN_COOLDOWN_SEC;
    const now = ctx.currentTime;
    const dur = 0.36;

    const oscA = ctx.createOscillator();
    const oscB = ctx.createOscillator();
    oscA.type = 'sawtooth';
    oscB.type = 'sawtooth';
    oscA.frequency.setValueAtTime(235, now);
    oscB.frequency.setValueAtTime(295, now);
    oscA.frequency.exponentialRampToValueAtTime(228, now + dur);
    oscB.frequency.exponentialRampToValueAtTime(286, now + dur);

    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(1150, now);
    filter.Q.value = 1.8;

    const gain = ctx.createGain();
    const peak = 0.34 * this.spatialScratch.gain;
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(peak, now + 0.018);
    gain.gain.setValueAtTime(peak * 0.92, now + dur - 0.06);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + dur);

    const panner = ctx.createStereoPanner();
    panner.pan.value = this.spatialScratch.pan;

    oscA.connect(filter);
    oscB.connect(filter);
    filter.connect(gain);
    gain.connect(panner);
    panner.connect(bus);

    oscA.start(now);
    oscB.start(now);
    oscA.stop(now + dur + 0.02);
    oscB.stop(now + dur + 0.02);
  }

  /**
   * Dispatch radio static burst + crisp double-beep when Wanted Level escalates (1★ / 2★ / 3★).
   */
  public playStarIncreaseRadio(wantedLevel: number): void {
    if (this.disposed || !this.engine.isUnlocked) return;
    const ctx = this.engine.getContext();
    const bus = this.engine.uiBus ?? this.engine.sfxBus;
    if (!ctx || !bus) return;

    const now = ctx.currentTime;

    // 1. Short crisp bandpass white-noise radio squelch (125ms)
    if (this.engine.whiteNoiseBuffer) {
      const noise = ctx.createBufferSource();
      noise.buffer = this.engine.whiteNoiseBuffer;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(2200, now);
      bp.Q.value = 2.4;

      const nGain = ctx.createGain();
      nGain.gain.setValueAtTime(0.0001, now);
      nGain.gain.linearRampToValueAtTime(0.16, now + 0.012);
      nGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.13);

      noise.connect(bp);
      bp.connect(nGain);
      nGain.connect(bus);
      noise.start(now, Math.random() * 0.6, 0.14);
    }

    // 2. Crisp police dispatch double-tone beep (pitch scales slightly with star threat)
    const baseHz = 860 + Math.min(3, Math.max(1, wantedLevel)) * 75;
    for (let i = 0; i < 2; i++) {
      const t0 = now + 0.045 + i * 0.095;
      const osc = ctx.createOscillator();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(i === 0 ? baseHz : baseHz * 1.26, t0);

      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.linearRampToValueAtTime(0.18, t0 + 0.008);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.075);

      osc.connect(g);
      g.connect(bus);
      osc.start(t0);
      osc.stop(t0 + 0.085);
    }
  }

  /**
   * Calm radio squelch + reassuring two-note confirmation when player escapes the chase.
   */
  public playEvadedRadio(): void {
    if (this.disposed || !this.engine.isUnlocked) return;
    const ctx = this.engine.getContext();
    const bus = this.engine.uiBus ?? this.engine.sfxBus;
    if (!ctx || !bus) return;

    const now = ctx.currentTime;

    if (this.engine.whiteNoiseBuffer) {
      const noise = ctx.createBufferSource();
      noise.buffer = this.engine.whiteNoiseBuffer;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(1900, now);
      bp.Q.value = 2.0;

      const nGain = ctx.createGain();
      nGain.gain.setValueAtTime(0.0001, now);
      nGain.gain.linearRampToValueAtTime(0.11, now + 0.01);
      nGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.08);

      noise.connect(bp);
      bp.connect(nGain);
      nGain.connect(bus);
      noise.start(now, Math.random() * 0.5, 0.09);
    }

    const notes = [659.25, 987.77]; // E5 -> B5 clean open fifth relief chime
    for (let i = 0; i < notes.length; i++) {
      const t0 = now + 0.05 + i * 0.11;
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(notes[i], t0);

      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.linearRampToValueAtTime(0.16, t0 + 0.015);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.24);

      osc.connect(g);
      g.connect(bus);
      osc.start(t0);
      osc.stop(t0 + 0.26);
    }
  }

  /**
   * Dramatic low-end arrest thud + police radio click on BUSTED.
   */
  public playBustedSfx(): void {
    if (this.disposed || !this.engine.isUnlocked) return;
    const ctx = this.engine.getContext();
    const bus = this.engine.uiBus ?? this.engine.sfxBus;
    if (!ctx || !bus) return;

    const now = ctx.currentTime;

    // Deep dramatic sub-drop
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(118, now);
    osc.frequency.exponentialRampToValueAtTime(42, now + 0.58);

    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, now);
    g.gain.linearRampToValueAtTime(0.38, now + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 0.65);

    osc.connect(g);
    g.connect(bus);
    osc.start(now);
    osc.stop(now + 0.68);

    // Crisp radio click
    if (this.engine.whiteNoiseBuffer) {
      const noise = ctx.createBufferSource();
      noise.buffer = this.engine.whiteNoiseBuffer;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(2400, now);
      bp.Q.value = 3.0;
      const ng = ctx.createGain();
      ng.gain.setValueAtTime(0.14, now);
      ng.gain.exponentialRampToValueAtTime(0.0001, now + 0.09);
      noise.connect(bp);
      bp.connect(ng);
      ng.connect(bus);
      noise.start(now, 0.1, 0.1);
    }
  }

  public silenceAll(): void {
    const ctx = this.engine.getContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    for (let i = 0; i < this.voices.length; i++) {
      this.voices[i].gain.gain.setTargetAtTime(0, now, 0.03);
      this.voices[i].assignedId = null;
    }
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (let i = 0; i < this.voices.length; i++) {
      const v = this.voices[i];
      try {
        v.oscMain.stop();
        v.oscHarm.stop();
        v.oscMain.disconnect();
        v.oscHarm.disconnect();
        v.harmGain.disconnect();
        v.shaper.disconnect();
        v.filter.disconnect();
        v.gain.disconnect();
        v.panner.disconnect();
      } catch {
        // Ignore already-stopped nodes
      }
    }
    this.voices.length = 0;
  }
}
