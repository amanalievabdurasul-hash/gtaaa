import type { CityIncidentBus, CityIncidentEnvelope } from '../gameplay/CityIncidentBus';
import type { AudioEngine } from './AudioEngine';
import { type Spatial2DResult, clamp01 } from './audioMath';

interface ActiveHydrantLoop {
  active: boolean;
  x: number;
  z: number;
  remainingSec: number;
  src: AudioBufferSourceNode | null;
  filter: BiquadFilterNode | null;
  panner: StereoPannerNode | null;
  gain: GainNode | null;
}

const MAX_HYDRANT_LOOPS = 3;
const HYDRANT_MAX_DIST = 42;

/**
 * Step 26: Spatialized World SFX & CityIncidentBus Consumer (`WorldSFX`).
 *
 * - Subscribes to `CityIncidentBus` to synthesize crashes (boom + metal crunch + glass),
 *   material-specific prop destruction (hollow streetlight/traffic pole + spark, wooden bench/pier,
 *   tin bin/sign), persistent spatialized hydrant water-geyser loops, traffic horns (single & angry
 *   double-honk), and subtle non-annoying pedestrian reactions with strict global cooldown.
 * - Provides direct one-shots for car doors, water splashes (player & car), flooded engine
 *   steam+bubbles, UI clicks, and garage repair/repaint confirmations.
 * - Reserves clean Step 28 Police Siren hook (`setPoliceSirenState`) routed to `engine.policeBus`.
 */
export class WorldSFX {
  private readonly engine: AudioEngine;
  private readonly unsubscribeBus: () => void;
  private disposed = false;

  // Pool of up to 3 persistent spatialized hydrant geyser loops (zero-GC update)
  private readonly hydrantLoops: ActiveHydrantLoop[] = [];
  private hydrantCursor = 0;

  // Step 28 reserve: Police siren continuous synthesizer (lazy-built only when activated)
  private sirenOsc: OscillatorNode | null = null;
  private sirenLfo: OscillatorNode | null = null;
  private sirenLfoDepth: GainNode | null = null;
  private sirenFilter: BiquadFilterNode | null = null;
  private sirenPanner: StereoPannerNode | null = null;
  private sirenGain: GainNode | null = null;
  private sirenReady = false;

  // Global anti-spam cooldown for pedestrian vocal reactions (850 ms)
  private lastPedVocalMs = -1e9;

  // Zero-GC spatial scratch
  private readonly spatialScratch: Spatial2DResult = { gain: 0, pan: 0 };

  constructor(engine: AudioEngine, incidentBus: CityIncidentBus) {
    this.engine = engine;
    for (let i = 0; i < MAX_HYDRANT_LOOPS; i++) {
      this.hydrantLoops.push({
        active: false,
        x: 0,
        z: 0,
        remainingSec: 0,
        src: null,
        filter: null,
        panner: null,
        gain: null,
      });
    }

    this.unsubscribeBus = incidentBus.subscribe((ev) => {
      this.handleIncident(ev);
    });
  }

  public update(dt: number): void {
    if (this.disposed) return;
    const ctx = this.engine.getContext();
    const running = this.engine.isRunning() && ctx !== null;
    const now = ctx ? ctx.currentTime : 0;

    for (let i = 0; i < MAX_HYDRANT_LOOPS; i++) {
      const slot = this.hydrantLoops[i];
      if (!slot.active) continue;
      slot.remainingSec -= dt;
      if (slot.remainingSec <= 0) {
        this.stopHydrantSlot(slot);
        continue;
      }

      if (running && slot.gain) {
        const sp = this.engine.computeSpatial(
          slot.x,
          slot.z,
          HYDRANT_MAX_DIST,
          this.spatialScratch
        );
        // Gentle tail fade during the last 1.5s of geyser life
        const lifeFade = slot.remainingSec < 1.5 ? clamp01(slot.remainingSec / 1.5) : 1;
        const targetGain = sp.gain * lifeFade * 0.14;
        slot.gain.gain.setTargetAtTime(targetGain, now, 0.07);
        if (slot.panner) {
          slot.panner.pan.setTargetAtTime(sp.pan, now, 0.06);
        }
      }
    }
  }

  private handleIncident(ev: Readonly<CityIncidentEnvelope>): void {
    if (this.disposed || !this.engine.isRunning()) return;

    switch (ev.type) {
      case 'vehicle_crash':
        this.playVehicleCrash(ev.x, ev.z, ev.severity01, ev.involvesPlayer);
        break;
      case 'prop_destroyed':
        this.playPropDestroyed(ev.x, ev.z, ev.propType);
        break;
      case 'hydrant_burst':
        this.playHydrantBurst(ev.x, ev.z, ev.duration > 0 ? ev.duration : 14);
        break;
      case 'traffic_horn':
        this.playTrafficHorn(ev.x, ev.z, ev.urgency === 'angry');
        break;
      case 'pedestrian_dodge':
        this.playPedestrianReaction(ev.x, ev.z, false, ev.severity01);
        break;
      case 'pedestrian_hit':
        this.playPedestrianHit(ev.x, ev.z, ev.isSevere);
        break;
      case 'player_shove':
        this.playSoftThump(ev.x, ev.z, 0.38);
        break;
      default:
        break;
    }
  }

  private playVehicleCrash(x: number, z: number, severity01: number, involvesPlayer: boolean): void {
    const sp = this.engine.computeSpatial(x, z, involvesPlayer ? 90 : 58, this.spatialScratch);
    const distGain = involvesPlayer ? Math.max(0.55, sp.gain) : sp.gain;
    if (distGain < 0.04) return;
    if (!this.engine.tryAcquireOneShotVoice('crash', 120, 0.48)) return;

    const ctx = this.engine.getContext();
    const bus = this.engine.sfxBus;
    const brown = this.engine.brownNoiseBuffer;
    const white = this.engine.whiteNoiseBuffer;
    if (!ctx || !bus || !brown || !white) return;

    const now = ctx.currentTime;
    const sev = clamp01(severity01);
    const amp = (0.14 + sev * 0.24) * distGain;

    // 1. Deep chassis impact boom (150 -> 34 Hz pitch drop)
    const boom = ctx.createOscillator();
    boom.type = 'triangle';
    boom.frequency.setValueAtTime(150 - sev * 24, now);
    boom.frequency.exponentialRampToValueAtTime(34, now + 0.24);

    const boomGain = ctx.createGain();
    boomGain.gain.setValueAtTime(amp * 1.05, now);
    boomGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.27);

    boom.connect(boomGain);
    this.engine.connectSpatialNode(boomGain, sp.pan, bus);
    boom.start(now);
    boom.stop(now + 0.29);

    // 2. Crumpling metal & low punch noise
    const crunch = ctx.createBufferSource();
    crunch.buffer = brown;
    const crunchFilt = ctx.createBiquadFilter();
    crunchFilt.type = 'bandpass';
    crunchFilt.frequency.setValueAtTime(520 + sev * 680, now);
    crunchFilt.Q.value = 1.25;

    const crunchGain = ctx.createGain();
    crunchGain.gain.setValueAtTime(amp * 0.9, now);
    crunchGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.22 + sev * 0.16);

    crunch.connect(crunchFilt);
    crunchFilt.connect(crunchGain);
    this.engine.connectSpatialNode(crunchGain, sp.pan, bus);
    crunch.start(now);
    crunch.stop(now + 0.4);

    // 3. Crystalline glass shatter chimes on medium/heavy crashes (severity > 0.45)
    if (sev > 0.45) {
      const glassSrc = ctx.createBufferSource();
      glassSrc.buffer = white;
      const hp = ctx.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.value = 2800;

      const gGain = ctx.createGain();
      gGain.gain.setValueAtTime(0.0001, now + 0.015);
      gGain.gain.linearRampToValueAtTime(amp * 0.38, now + 0.032);
      gGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.34);

      glassSrc.connect(hp);
      hp.connect(gGain);
      this.engine.connectSpatialNode(gGain, sp.pan, bus);
      glassSrc.start(now + 0.015);
      glassSrc.stop(now + 0.36);

      // 3 quick crystalline shards
      const shardFreqs = [2250, 3180, 3960];
      for (let i = 0; i < shardFreqs.length; i++) {
        const t0 = now + 0.02 + i * 0.038;
        const shard = ctx.createOscillator();
        shard.type = 'sine';
        shard.frequency.setValueAtTime(shardFreqs[i], t0);
        const sGain = ctx.createGain();
        sGain.gain.setValueAtTime(amp * 0.11, t0);
        sGain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.07);
        shard.connect(sGain);
        this.engine.connectSpatialNode(sGain, sp.pan, bus);
        shard.start(t0);
        shard.stop(t0 + 0.078);
      }
    }
  }

  private playPropDestroyed(x: number, z: number, propType: string): void {
    const sp = this.engine.computeSpatial(x, z, 52, this.spatialScratch);
    if (sp.gain < 0.05) return;
    if (!this.engine.tryAcquireOneShotVoice('prop_destroy', 90, 0.36)) return;

    const ctx = this.engine.getContext();
    const bus = this.engine.sfxBus;
    const white = this.engine.whiteNoiseBuffer;
    const pink = this.engine.pinkNoiseBuffer;
    if (!ctx || !bus || !white || !pink) return;

    const now = ctx.currentTime;
    const amp = 0.16 * sp.gain;

    if (propType === 'streetlight' || propType === 'traffic_light') {
      // Hollow metallic pole ring (320 Hz + 680 Hz) + electric spark crackle
      const freqs = [320, 680];
      for (let i = 0; i < freqs.length; i++) {
        const osc = ctx.createOscillator();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(freqs[i], now);
        osc.frequency.exponentialRampToValueAtTime(freqs[i] * 0.94, now + 0.3);

        const g = ctx.createGain();
        g.gain.setValueAtTime(amp * (i === 0 ? 0.65 : 0.38), now);
        g.gain.exponentialRampToValueAtTime(0.0001, now + 0.32);

        osc.connect(g);
        this.engine.connectSpatialNode(g, sp.pan, bus);
        osc.start(now);
        osc.stop(now + 0.34);
      }

      // Brief electric arc crackle
      const spark = ctx.createBufferSource();
      spark.buffer = white;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = 4200;
      bp.Q.value = 3.2;

      const sGain = ctx.createGain();
      sGain.gain.setValueAtTime(0.0001, now + 0.02);
      sGain.gain.linearRampToValueAtTime(amp * 0.42, now + 0.032);
      sGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.16);

      spark.connect(bp);
      bp.connect(sGain);
      this.engine.connectSpatialNode(sGain, sp.pan, bus);
      spark.start(now + 0.02);
      spark.stop(now + 0.17);
      return;
    }

    if (propType === 'bench' || propType === 'pier_railing') {
      // 3 rapid dry wooden splinter cracks (600-1400 Hz)
      const freqs = [680, 1080, 1380];
      for (let i = 0; i < 3; i++) {
        const t0 = now + i * 0.038;
        const src = ctx.createBufferSource();
        src.buffer = pink;
        const bp = ctx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.value = freqs[i];
        bp.Q.value = 2.6;

        const g = ctx.createGain();
        g.gain.setValueAtTime(amp * (1 - i * 0.2), t0);
        g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.065);

        src.connect(bp);
        bp.connect(g);
        this.engine.connectSpatialNode(g, sp.pan, bus);
        src.start(t0);
        src.stop(t0 + 0.072);
      }
      return;
    }

    // Tin trash bin / road sign bright metallic clatter
    const clatterFreqs = [880, 1460];
    for (let i = 0; i < clatterFreqs.length; i++) {
      const t0 = now + i * 0.028;
      const osc = ctx.createOscillator();
      osc.type = 'square';
      osc.frequency.setValueAtTime(clatterFreqs[i], t0);

      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = clatterFreqs[i];
      bp.Q.value = 3.5;

      const g = ctx.createGain();
      g.gain.setValueAtTime(amp * 0.42, t0);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.15);

      osc.connect(bp);
      bp.connect(g);
      this.engine.connectSpatialNode(g, sp.pan, bus);
      osc.start(t0);
      osc.stop(t0 + 0.16);
    }
  }

  private playHydrantBurst(x: number, z: number, durationSec: number): void {
    const sp = this.engine.computeSpatial(x, z, HYDRANT_MAX_DIST, this.spatialScratch);
    const ctx = this.engine.getContext();
    const bus = this.engine.sfxBus;
    const white = this.engine.whiteNoiseBuffer;
    if (!ctx || !bus || !white) return;

    // 1. Sharp metallic shear impact
    if (sp.gain > 0.05 && this.engine.tryAcquireOneShotVoice('hydrant_shear', 120, 0.25)) {
      const now = ctx.currentTime;
      const clang = ctx.createOscillator();
      clang.type = 'triangle';
      clang.frequency.setValueAtTime(520, now);
      clang.frequency.exponentialRampToValueAtTime(210, now + 0.16);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.16 * sp.gain, now);
      g.gain.exponentialRampToValueAtTime(0.0001, now + 0.18);
      clang.connect(g);
      this.engine.connectSpatialNode(g, sp.pan, bus);
      clang.start(now);
      clang.stop(now + 0.19);
    }

    // 2. Persistent spatialized pressurized water-geyser loop (pool of 3)
    const slot = this.hydrantLoops[this.hydrantCursor];
    this.hydrantCursor = (this.hydrantCursor + 1) % MAX_HYDRANT_LOOPS;
    this.stopHydrantSlot(slot);

    const src = ctx.createBufferSource();
    src.buffer = white;
    src.loop = true;

    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 1480;
    bp.Q.value = 0.85;

    const gain = ctx.createGain();
    gain.gain.value = 0.0001;

    let panner: StereoPannerNode | null = null;
    src.connect(bp);
    bp.connect(gain);
    if (typeof ctx.createStereoPanner === 'function') {
      panner = ctx.createStereoPanner();
      panner.pan.value = sp.pan;
      gain.connect(panner);
      panner.connect(bus);
    } else {
      gain.connect(bus);
    }
    src.start();

    slot.active = true;
    slot.x = x;
    slot.z = z;
    slot.remainingSec = Math.max(4, Math.min(20, durationSec));
    slot.src = src;
    slot.filter = bp;
    slot.panner = panner;
    slot.gain = gain;
  }

  private stopHydrantSlot(slot: ActiveHydrantLoop): void {
    slot.active = false;
    slot.remainingSec = 0;
    if (slot.src) {
      try {
        slot.src.stop();
      } catch {
        // Ignore already stopped
      }
      slot.src.disconnect();
      slot.src = null;
    }
    slot.filter?.disconnect();
    slot.filter = null;
    slot.panner?.disconnect();
    slot.panner = null;
    slot.gain?.disconnect();
    slot.gain = null;
  }

  private playTrafficHorn(x: number, z: number, isAngry: boolean): void {
    const sp = this.engine.computeSpatial(x, z, 55, this.spatialScratch);
    if (sp.gain < 0.06) return;
    if (!this.engine.tryAcquireOneShotVoice('traffic_horn', 380, isAngry ? 0.52 : 0.34)) return;

    const ctx = this.engine.getContext();
    const bus = this.engine.sfxBus;
    if (!ctx || !bus) return;

    const now = ctx.currentTime;
    const amp = 0.1 * sp.gain;
    // Slight deterministic pitch variation by position so different cars sound distinct
    const pitchScale = 0.88 + (Math.abs(Math.sin(x * 0.37 + z * 0.23)) * 0.24);
    const hzA = 385 * pitchScale;
    const hzB = 485 * pitchScale;

    const pulses = isAngry ? 2 : 1;
    for (let i = 0; i < pulses; i++) {
      const t0 = now + i * 0.2;
      const dur = isAngry ? 0.14 : 0.26;

      const oscA = ctx.createOscillator();
      const oscB = ctx.createOscillator();
      oscA.type = 'sawtooth';
      oscB.type = 'sawtooth';
      oscA.frequency.value = hzA;
      oscB.frequency.value = hzB;

      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = 1040;
      bp.Q.value = 1.4;

      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.linearRampToValueAtTime(amp, t0 + 0.014);
      g.gain.setValueAtTime(amp, t0 + dur - 0.03);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);

      oscA.connect(bp);
      oscB.connect(bp);
      bp.connect(g);
      this.engine.connectSpatialNode(g, sp.pan, bus);
      oscA.start(t0);
      oscB.start(t0);
      oscA.stop(t0 + dur + 0.02);
      oscB.stop(t0 + dur + 0.02);
    }
  }

  private playPedestrianHit(x: number, z: number, isSevere: boolean): void {
    this.playSoftThump(x, z, isSevere ? 0.85 : 0.55);
    this.playPedestrianReaction(x, z, true, isSevere ? 1.0 : 0.65);
  }

  private playSoftThump(x: number, z: number, strength01: number): void {
    const sp = this.engine.computeSpatial(x, z, 36, this.spatialScratch);
    if (sp.gain < 0.06) return;
    if (!this.engine.tryAcquireOneShotVoice('soft_thump', 120, 0.15)) return;

    const ctx = this.engine.getContext();
    const bus = this.engine.sfxBus;
    if (!ctx || !bus) return;

    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(125, now);
    osc.frequency.exponentialRampToValueAtTime(46, now + 0.11);

    const g = ctx.createGain();
    g.gain.setValueAtTime(0.12 * clamp01(strength01) * sp.gain, now);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 0.12);

    osc.connect(g);
    this.engine.connectSpatialNode(g, sp.pan, bus);
    osc.start(now);
    osc.stop(now + 0.13);
  }

  /**
   * Subtle, non-annoying formant-filtered breathy gasp/exclamation with strict 850ms global cooldown.
   */
  private playPedestrianReaction(x: number, z: number, isHit: boolean, severity01: number): void {
    const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (nowMs - this.lastPedVocalMs < 850) return;

    const sp = this.engine.computeSpatial(x, z, 30, this.spatialScratch);
    if (sp.gain < 0.09) return;
    if (!this.engine.tryAcquireOneShotVoice('ped_vocal', 850, 0.24)) return;

    const ctx = this.engine.getContext();
    const bus = this.engine.sfxBus;
    if (!ctx || !bus) return;

    this.lastPedVocalMs = nowMs;
    const now = ctx.currentTime;
    const basePitch = 210 + (Math.abs(Math.sin(x * 0.71 + z * 0.53)) * 165);
    const dur = isHit ? 0.18 : 0.14;

    const osc = ctx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(basePitch * (isHit ? 1.15 : 1.05), now);
    osc.frequency.exponentialRampToValueAtTime(basePitch * (isHit ? 0.68 : 1.32), now + dur);

    // Warm vowel formant bandpass so it never sounds like a harsh beep
    const formant = ctx.createBiquadFilter();
    formant.type = 'bandpass';
    formant.frequency.value = isHit ? 780 : 1080;
    formant.Q.value = 3.4;

    const g = ctx.createGain();
    const amp = (0.042 + clamp01(severity01) * 0.03) * sp.gain;
    g.gain.setValueAtTime(0.0001, now);
    g.gain.linearRampToValueAtTime(amp, now + 0.018);
    g.gain.exponentialRampToValueAtTime(0.0001, now + dur);

    osc.connect(formant);
    formant.connect(g);
    this.engine.connectSpatialNode(g, sp.pan, bus);
    osc.start(now);
    osc.stop(now + dur + 0.02);
  }

  /**
   * Vehicle door open latch click or solid cushioned cabin close slam.
   */
  public playVehicleDoor(x: number, z: number, closing: boolean): void {
    const sp = this.engine.computeSpatial(x, z, 35, this.spatialScratch);
    const distGain = Math.max(0.5, sp.gain);
    if (!this.engine.tryAcquireOneShotVoice('car_door', 140, 0.2)) return;

    const ctx = this.engine.getContext();
    const bus = this.engine.sfxBus;
    const pink = this.engine.pinkNoiseBuffer;
    if (!ctx || !bus || !pink) return;

    const now = ctx.currentTime;
    if (closing) {
      // Cushioned deep steel cabin thud + crisp latch lock
      const thud = ctx.createOscillator();
      thud.type = 'sine';
      thud.frequency.setValueAtTime(92, now);
      thud.frequency.exponentialRampToValueAtTime(38, now + 0.11);

      const tGain = ctx.createGain();
      tGain.gain.setValueAtTime(0.16 * distGain, now);
      tGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.13);

      thud.connect(tGain);
      this.engine.connectSpatialNode(tGain, sp.pan, bus);
      thud.start(now);
      thud.stop(now + 0.14);

      const latch = ctx.createBufferSource();
      latch.buffer = pink;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = 1420;
      bp.Q.value = 2.4;

      const lGain = ctx.createGain();
      lGain.gain.setValueAtTime(0.08 * distGain, now + 0.012);
      lGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.055);

      latch.connect(bp);
      bp.connect(lGain);
      this.engine.connectSpatialNode(lGain, sp.pan, bus);
      latch.start(now + 0.012);
      latch.stop(now + 0.062);
    } else {
      // Crisp handle click + metallic unlatch
      const latch = ctx.createBufferSource();
      latch.buffer = pink;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = 1880;
      bp.Q.value = 3.0;

      const g = ctx.createGain();
      g.gain.setValueAtTime(0.085 * distGain, now);
      g.gain.exponentialRampToValueAtTime(0.0001, now + 0.048);

      latch.connect(bp);
      bp.connect(g);
      this.engine.connectSpatialNode(g, sp.pan, bus);
      latch.start(now);
      latch.stop(now + 0.055);
    }
  }

  /**
   * Water entry splash (player jump/dive or vehicle plunging into ocean/pond).
   */
  public playWaterSplash(x: number, z: number, strength01: number, heavyScale = 1.0): void {
    const sp = this.engine.computeSpatial(x, z, 65, this.spatialScratch);
    const distGain = Math.max(0.35, sp.gain);
    if (!this.engine.tryAcquireOneShotVoice('water_splash', 150, 0.55)) return;

    const ctx = this.engine.getContext();
    const bus = this.engine.sfxBus;
    const pink = this.engine.pinkNoiseBuffer;
    const white = this.engine.whiteNoiseBuffer;
    if (!ctx || !bus || !pink || !white) return;

    const now = ctx.currentTime;
    const s = clamp01(strength01);
    const dur = (0.28 + s * 0.34) * Math.min(1.4, heavyScale);
    const amp = (0.12 + s * 0.18) * distGain * Math.min(1.25, heavyScale);

    // 1. Sub-surface plunge thump
    const plunge = ctx.createOscillator();
    plunge.type = 'sine';
    plunge.frequency.setValueAtTime(135 / Math.sqrt(Math.max(0.7, heavyScale)), now);
    plunge.frequency.exponentialRampToValueAtTime(42, now + 0.18);

    const pGain = ctx.createGain();
    pGain.gain.setValueAtTime(amp * 0.72, now);
    pGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.2);

    plunge.connect(pGain);
    this.engine.connectSpatialNode(pGain, sp.pan, bus);
    plunge.start(now);
    plunge.stop(now + 0.22);

    // 2. Sweeping water spray burst
    const spray = ctx.createBufferSource();
    spray.buffer = white;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(1950, now);
    bp.frequency.exponentialRampToValueAtTime(420, now + dur);
    bp.Q.value = 0.85;

    const sGain = ctx.createGain();
    sGain.gain.setValueAtTime(0.0001, now);
    sGain.gain.linearRampToValueAtTime(amp, now + 0.028);
    sGain.gain.exponentialRampToValueAtTime(0.0001, now + dur);

    spray.connect(bp);
    bp.connect(sGain);
    this.engine.connectSpatialNode(sGain, sp.pan, bus);
    spray.start(now);
    spray.stop(now + dur + 0.03);
  }

  /**
   * Flooded vehicle radiator steam hiss + rising submerged air bubbles (triggered by WaterPhysics.onVehicleFlooded).
   */
  public playEngineFlood(x: number, z: number): void {
    const sp = this.engine.computeSpatial(x, z, 55, this.spatialScratch);
    const distGain = Math.max(0.45, sp.gain);
    if (!this.engine.tryAcquireOneShotVoice('engine_flood', 600, 1.1)) return;

    const ctx = this.engine.getContext();
    const bus = this.engine.sfxBus;
    const white = this.engine.whiteNoiseBuffer;
    if (!ctx || !bus || !white) return;

    const now = ctx.currentTime;
    const amp = 0.14 * distGain;

    // 1. Hot engine bay steam hiss
    const steam = ctx.createBufferSource();
    steam.buffer = white;
    const hp = ctx.createBiquadFilter();
    hp.type = 'bandpass';
    hp.frequency.setValueAtTime(2800, now);
    hp.frequency.exponentialRampToValueAtTime(1350, now + 0.95);
    hp.Q.value = 1.2;

    const sGain = ctx.createGain();
    sGain.gain.setValueAtTime(0.0001, now);
    sGain.gain.linearRampToValueAtTime(amp, now + 0.06);
    sGain.gain.exponentialRampToValueAtTime(0.0001, now + 1.0);

    steam.connect(hp);
    hp.connect(sGain);
    this.engine.connectSpatialNode(sGain, sp.pan, bus);
    steam.start(now);
    steam.stop(now + 1.05);

    // 2. Five rising underwater air bubbles (260 -> 640 Hz)
    for (let i = 0; i < 5; i++) {
      const t0 = now + 0.08 + i * 0.16;
      const bOsc = ctx.createOscillator();
      bOsc.type = 'sine';
      const startHz = 250 + i * 35;
      bOsc.frequency.setValueAtTime(startHz, t0);
      bOsc.frequency.exponentialRampToValueAtTime(startHz * 2.05, t0 + 0.09);

      const bGain = ctx.createGain();
      bGain.gain.setValueAtTime(0.0001, t0);
      bGain.gain.linearRampToValueAtTime(amp * 0.48, t0 + 0.015);
      bGain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.095);

      bOsc.connect(bGain);
      this.engine.connectSpatialNode(bGain, sp.pan, bus);
      bOsc.start(t0);
      bOsc.stop(t0 + 0.105);
    }
  }

  /**
   * Subtle 24ms tactile UI confirmation click (bypasses underwater filter via uiBus).
   */
  public playUiClick(): void {
    if (!this.engine.tryAcquireOneShotVoice('ui_click', 55, 0.05)) return;
    const ctx = this.engine.getContext();
    const bus = this.engine.uiBus;
    if (!ctx || !bus) return;

    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(720, now);
    osc.frequency.exponentialRampToValueAtTime(420, now + 0.025);

    const g = ctx.createGain();
    g.gain.setValueAtTime(0.06, now);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 0.028);

    osc.connect(g);
    g.connect(bus);
    osc.start(now);
    osc.stop(now + 0.032);
  }

  /**
   * Garage repaint / vehicle flip / spawn confirmation: metallic ratchet click + warm two-note chime.
   */
  public playRepairSound(): void {
    if (!this.engine.tryAcquireOneShotVoice('ui_repair', 180, 0.34)) return;
    const ctx = this.engine.getContext();
    const bus = this.engine.uiBus;
    if (!ctx || !bus) return;

    const now = ctx.currentTime;
    const notes = [523.25, 659.25];
    for (let i = 0; i < notes.length; i++) {
      const t0 = now + i * 0.075;
      const osc = ctx.createOscillator();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(notes[i], t0);

      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.linearRampToValueAtTime(0.075, t0 + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.18);

      osc.connect(g);
      g.connect(bus);
      osc.start(t0);
      osc.stop(t0 + 0.2);
    }
  }

  /**
   * Step 28 Reserve Hook: smoothly controls a spatialized police wail siren on `engine.policeBus`.
   * Zero audio nodes are allocated until first activated.
   */
  public setPoliceSirenState(active: boolean, intensity01: number, x: number, z: number): void {
    if (this.disposed) return;
    const ctx = this.engine.getContext();
    const bus = this.engine.policeBus;
    if (!ctx || !bus || !this.engine.isRunning()) return;

    if (!active || intensity01 <= 0.001) {
      if (this.sirenReady && this.sirenGain) {
        this.sirenGain.gain.setTargetAtTime(0, ctx.currentTime, 0.08);
      }
      return;
    }

    if (!this.sirenReady) {
      const osc = ctx.createOscillator();
      osc.type = 'sawtooth';
      osc.frequency.value = 920;

      const lfo = ctx.createOscillator();
      lfo.type = 'sine';
      lfo.frequency.value = 0.65;
      const lfoDepth = ctx.createGain();
      lfoDepth.gain.value = 320;
      lfo.connect(lfoDepth);
      lfoDepth.connect(osc.frequency);

      const filt = ctx.createBiquadFilter();
      filt.type = 'bandpass';
      filt.frequency.value = 1150;
      filt.Q.value = 1.5;

      const gain = ctx.createGain();
      gain.gain.value = 0;

      osc.connect(filt);
      filt.connect(gain);

      let panner: StereoPannerNode | null = null;
      if (typeof ctx.createStereoPanner === 'function') {
        panner = ctx.createStereoPanner();
        gain.connect(panner);
        panner.connect(bus);
      } else {
        gain.connect(bus);
      }

      osc.start();
      lfo.start();
      this.sirenOsc = osc;
      this.sirenLfo = lfo;
      this.sirenLfoDepth = lfoDepth;
      this.sirenFilter = filt;
      this.sirenPanner = panner;
      this.sirenGain = gain;
      this.sirenReady = true;
    }

    const sp = this.engine.computeSpatial(x, z, 110, this.spatialScratch);
    const now = ctx.currentTime;
    this.sirenGain?.gain.setTargetAtTime(clamp01(intensity01) * sp.gain * 0.14, now, 0.08);
    this.sirenPanner?.pan.setTargetAtTime(sp.pan, now, 0.06);
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.unsubscribeBus();

    for (let i = 0; i < MAX_HYDRANT_LOOPS; i++) {
      this.stopHydrantSlot(this.hydrantLoops[i]);
    }

    if (this.sirenReady) {
      try {
        this.sirenOsc?.stop();
        this.sirenLfo?.stop();
      } catch {
        // Ignore already stopped
      }
      this.sirenOsc?.disconnect();
      this.sirenLfo?.disconnect();
      this.sirenLfoDepth?.disconnect();
      this.sirenFilter?.disconnect();
      this.sirenPanner?.disconnect();
      this.sirenGain?.disconnect();
      this.sirenReady = false;
    }
  }
}
