/**
 * Pure, zero-GC procedural audio DSP math, vehicle acoustic profiles,
 * 2D spatial attenuation, phase-locked footstep/swim crossing detection,
 * and localStorage settings helpers for Step 26.
 *
 * Strictly DOM/WebAudio-free so every calculation is unit-tested in Node.
 */

export const AUDIO_STORAGE_KEY = 'gta_sandbox_audio_v1';

export interface StoredAudioSettings {
  muted: boolean;
  masterVolume: number; // 0..1
  engineVolume?: number; // 0..1
  sfxVolume?: number; // 0..1
  ambientVolume?: number; // 0..1
}

export interface Spatial2DResult {
  gain: number;
  pan: number;
}

export interface VehicleEngineProfile {
  readonly id: 'supercar' | 'sedan' | 'heavy';
  readonly idleHz: number;
  readonly redlineHz: number;
  readonly subMix: number;
  readonly harmRatio: number;
  readonly harmMix: number;
  readonly exhaustMix: number;
  readonly filterMinHz: number;
  readonly filterMaxHz: number;
  readonly hasTurboWhistle: boolean;
  readonly hasExhaustPops: boolean;
  readonly hornHzA: number;
  readonly hornHzB: number;
}

export interface VehicleEngineSynthTargets {
  mainHz: number;
  subHz: number;
  harmHz: number;
  harmGain: number;
  subGain: number;
  exhaustFreqHz: number;
  exhaustGain: number;
  filterCutoffHz: number;
  turboHz: number;
  turboGain: number;
  masterGain: number;
  windGain: number;
  windFreqHz: number;
}

export interface VehicleTireAudioTargets {
  asphaltScreechGain: number;
  asphaltLowHz: number;
  asphaltHighHz: number;
  asphaltToneHz: number;
  asphaltToneGain: number;
  gravelGain: number;
  gravelHz: number;
  waterSprayGain: number;
  waterSprayHz: number;
}

export interface AmbientAudioTargets {
  cityBedGain: number;
  cityBedFilterHz: number;
  oceanSurfGain: number;
  altitudeWindGain: number;
  altitudeWindHz: number;
  worldLowpassHz: number;
  worldLowpassQ: number;
  underwaterRumbleGain: number;
}

export const VEHICLE_AUDIO_PROFILES: Record<'supercar' | 'sedan' | 'heavy', VehicleEngineProfile> = {
  supercar: {
    id: 'supercar',
    idleHz: 52,
    redlineHz: 215,
    subMix: 0.48,
    harmRatio: 2.0,
    harmMix: 0.44,
    exhaustMix: 0.24,
    filterMinHz: 260,
    filterMaxHz: 2350,
    hasTurboWhistle: true,
    hasExhaustPops: true,
    hornHzA: 415,
    hornHzB: 523,
  },
  sedan: {
    id: 'sedan',
    idleHz: 42,
    redlineHz: 145,
    subMix: 0.54,
    harmRatio: 1.5,
    harmMix: 0.26,
    exhaustMix: 0.16,
    filterMinHz: 220,
    filterMaxHz: 1580,
    hasTurboWhistle: false,
    hasExhaustPops: false,
    hornHzA: 392,
    hornHzB: 494,
  },
  heavy: {
    id: 'heavy',
    idleHz: 34,
    redlineHz: 110,
    subMix: 0.78,
    harmRatio: 1.5,
    harmMix: 0.22,
    exhaustMix: 0.28,
    filterMinHz: 185,
    filterMaxHz: 1180,
    hasTurboWhistle: false,
    hasExhaustPops: false,
    hornHzA: 260,
    hornHzB: 328,
  },
};

export function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

export function clampRange(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

/**
 * Selects the acoustic engine/horn profile from VehicleManifest class & vehicle ID.
 */
export function resolveVehicleEngineProfile(
  vehicleClass: string,
  vehicleId = ''
): VehicleEngineProfile {
  const hint = `${vehicleClass} ${vehicleId}`.toLowerCase();
  if (
    hint.includes('458') ||
    hint.includes('ferrari') ||
    hint.includes('supercar') ||
    hint.includes('sport') ||
    hint.includes('muscle')
  ) {
    return VEHICLE_AUDIO_PROFILES.supercar;
  }
  if (
    hint.includes('suv') ||
    hint.includes('van') ||
    hint.includes('truck') ||
    hint.includes('bus') ||
    hint.includes('pickup') ||
    hint.includes('ambulance')
  ) {
    return VEHICLE_AUDIO_PROFILES.heavy;
  }
  return VEHICLE_AUDIO_PROFILES.sedan;
}

/**
 * Generates a warm soft-clipping saturation curve for WaveShaperNode (zero harsh digital clipping).
 */
export function createWarmSaturationCurve(drive = 1.65, samples = 256): Float32Array<ArrayBuffer> {
  const curve = new Float32Array(new ArrayBuffer(samples * 4));
  const denom = Math.tanh(drive);
  for (let i = 0; i < samples; i++) {
    const x = (i * 2) / (samples - 1) - 1;
    curve[i] = denom > 1e-4 ? Math.tanh(x * drive) / denom : x;
  }
  return curve;
}

/**
 * Computes fast 2D spatial distance rolloff and stereo pan [-0.85..+0.85] with zero allocations.
 */
export function computeSpatial2D(
  sourceX: number,
  sourceZ: number,
  listenerX: number,
  listenerZ: number,
  camRightX: number,
  camRightZ: number,
  maxDist: number,
  out: Spatial2DResult
): Spatial2DResult {
  if (maxDist <= 0.01) {
    out.gain = 0;
    out.pan = 0;
    return out;
  }
  const dx = sourceX - listenerX;
  const dz = sourceZ - listenerZ;
  const distSq = dx * dx + dz * dz;
  const maxSq = maxDist * maxDist;
  if (distSq >= maxSq) {
    out.gain = 0;
    out.pan = 0;
    return out;
  }

  const dist = Math.sqrt(distSq);
  const norm = dist / maxDist;
  // Blend quadratic + linear attenuation so nearby sounds feel full and distant sounds fade naturally
  const lin = 1 - norm;
  out.gain = lin * (0.35 + 0.65 * lin);

  if (dist > 0.35) {
    const inv = 1 / dist;
    const rawPan = (dx * camRightX + dz * camRightZ) * inv;
    // Gently pull stereo toward center when very close (< 4m) so nearby crashes don't hard-pan
    const closeBlend = clamp01(dist / 4.0);
    out.pan = clampRange(rawPan * closeBlend, -0.85, 0.85);
  } else {
    out.pan = 0;
  }
  return out;
}

/**
 * Computes continuous multi-layer engine synth & speed-wind targets from live RaycastCar telemetry.
 */
export function computeVehicleEngineTargets(
  rpm01: number,
  speedKmh: number,
  throttle: number,
  isReversing: boolean,
  engineRunning: boolean,
  profile: VehicleEngineProfile,
  out: VehicleEngineSynthTargets
): VehicleEngineSynthTargets {
  const spd01 = clamp01(speedKmh / 220);

  // Speed wind & tire rolling air emerges smoothly above 70 km/h even when coasting
  const windNorm = clamp01((speedKmh - 65) / 155);
  out.windGain = engineRunning ? windNorm * windNorm * 0.11 : 0;
  out.windFreqHz = 360 + windNorm * 1180;

  if (!engineRunning) {
    out.mainHz = profile.idleHz * 0.85;
    out.subHz = out.mainHz * 0.5;
    out.harmHz = out.mainHz * profile.harmRatio;
    out.harmGain = 0;
    out.subGain = 0;
    out.exhaustFreqHz = 180;
    out.exhaustGain = 0;
    out.filterCutoffHz = 180;
    out.turboHz = 1600;
    out.turboGain = 0;
    out.masterGain = 0;
    return out;
  }

  const rpm = clamp01(rpm01);
  const load = clamp01(Math.abs(throttle));
  const revWhine = isReversing ? 14 * clamp01(speedKmh / 45) : 0;

  // Slightly non-linear RPM curve so low-end pulls growl and upper revs scream cleanly
  const shapedRpm = rpm * 0.72 + rpm * rpm * 0.28;
  const mainHz = profile.idleHz + shapedRpm * (profile.redlineHz - profile.idleHz) + revWhine;

  out.mainHz = mainHz;
  out.subHz = mainHz * 0.5;
  out.harmHz = mainHz * profile.harmRatio * 1.004; // subtle warm harmonic detune
  out.subGain = profile.subMix * (0.75 + load * 0.35);
  out.harmGain = profile.harmMix * (0.28 + rpm * 0.72) * (0.65 + load * 0.45);
  out.exhaustFreqHz = 140 + rpm * 460 + load * 190;
  out.exhaustGain = profile.exhaustMix * (0.42 + load * 0.68 + rpm * 0.35);

  // Filter opens dramatically with throttle load (key secret to authentic engine acceleration feel!)
  const filterSpan = profile.filterMaxHz - profile.filterMinHz;
  out.filterCutoffHz =
    profile.filterMinHz + filterSpan * clamp01(rpm * 0.58 + load * 0.46 + spd01 * 0.14);

  // Subtle high-RPM intake/turbo whistle only on sports/supercar above 70% RPM
  if (profile.hasTurboWhistle && rpm > 0.68) {
    const tNorm = clamp01((rpm - 0.68) / 0.32);
    out.turboHz = 2100 + tNorm * 1650;
    out.turboGain = tNorm * tNorm * (0.012 + load * 0.016);
  } else {
    out.turboHz = 2100;
    out.turboGain = 0;
  }

  out.masterGain = 0.115 + rpm * 0.075 + load * 0.065;
  return out;
}

/**
 * Computes surface-specific tire friction audio targets:
 * - Asphalt ('road' | 'sidewalk'): dual narrow-bandpass burnt-rubber screech + pitch-modulated tone
 * - Sand / Park ('sand' | 'beach' | 'park'): textured gravel/sand rustle
 * - Shallow water ('water_shallow'): continuous pressurized wheel spray
 */
export function computeVehicleTireTargets(
  slipIntensity: number,
  slipAngleRad: number,
  isDrifting: boolean,
  isBurnout: boolean,
  speedKmh: number,
  surface: string,
  inShallowWater: boolean,
  isDriving: boolean,
  out: VehicleTireAudioTargets
): VehicleTireAudioTargets {
  out.asphaltScreechGain = 0;
  out.asphaltLowHz = 780;
  out.asphaltHighHz = 1380;
  out.asphaltToneHz = 960;
  out.asphaltToneGain = 0;
  out.gravelGain = 0;
  out.gravelHz = 620;
  out.waterSprayGain = 0;
  out.waterSprayHz = 1150;

  if (!isDriving) return out;

  const slip = clamp01(slipIntensity);
  const absAngle = Math.min(1.2, Math.abs(slipAngleRad));
  const moveFactor = clamp01((speedKmh - 5) / 35);

  if (inShallowWater || surface === 'water_shallow' || surface === 'water') {
    const waterSpd = clamp01(speedKmh / 65);
    out.waterSprayGain = waterSpd * (0.075 + slip * 0.075);
    out.waterSprayHz = 780 + waterSpd * 1150;
    return out;
  }

  const isLoose =
    surface === 'sand' || surface === 'beach' || surface === 'park' || surface === 'grass';

  if (isLoose) {
    const baseRoll = clamp01(speedKmh / 70) * 0.045;
    const slideBoost = (isDrifting || isBurnout ? 0.085 : 0) + slip * 0.075 * moveFactor;
    out.gravelGain = Math.min(0.16, baseRoll + slideBoost);
    out.gravelHz = 460 + slip * 360 + clamp01(speedKmh / 100) * 180;
    return out;
  }

  // Asphalt / Concrete / Pier: authentic resonant burnt-rubber screech
  let screech = 0;
  if (isBurnout) {
    screech = 0.145;
  } else if (isDrifting) {
    screech = (0.065 + slip * 0.105) * (0.35 + 0.65 * moveFactor);
  } else if (slip > 0.38 && speedKmh > 12) {
    screech = ((slip - 0.38) / 0.62) * 0.085 * moveFactor;
  }

  if (screech > 0.002) {
    const clamped = Math.min(0.165, screech);
    const pitchDrift = absAngle * 165 + clamp01(speedKmh / 140) * 140;
    out.asphaltScreechGain = clamped;
    out.asphaltLowHz = 740 + pitchDrift * 0.65;
    out.asphaltHighHz = 1320 + pitchDrift * 1.15;
    out.asphaltToneHz = 920 + pitchDrift * 0.9;
    // Very subtle harmonic rubber whine underneath the two pink-noise bands
    out.asphaltToneGain = clamped * 0.095;
  }
  return out;
}

/**
 * Computes metropolis & Pacific ocean ambience plus global underwater low-pass targets.
 */
export function computeAmbientTargets(
  camX: number,
  camY: number,
  camZ: number,
  waterLineZ: number,
  nightFactor: number,
  inDowntown: boolean,
  inPark: boolean,
  isUnderwater: boolean,
  out: AmbientAudioTargets
): AmbientAudioTargets {
  const nf = clamp01(nightFactor);

  // 1. Soft metropolis hum: richer in Downtown by day, hush in Central Park and deep night
  let cityZoneScale = 0.72;
  if (inDowntown) cityZoneScale = 1.0;
  else if (inPark) cityZoneScale = 0.42;
  const dayScale = 1.0 - nf * 0.56;
  out.cityBedGain = isUnderwater ? 0 : 0.042 * cityZoneScale * dayScale;
  out.cityBedFilterHz = 135 + (inDowntown ? 95 : 45) * (1 - nf * 0.45);

  // 2. Pacific ocean surf: 0% inland (>210m from shoreline) -> 100% on beach, promenade & pier
  const distToShore = Math.max(0, waterLineZ - camZ);
  // Extra small drop if camera is very high above water
  const heightAtten = clamp01(1 - Math.max(0, camY - 18) / 140);
  const shoreProx = clamp01(1 - distToShore / 210) * heightAtten;
  // Smooth coastal rolloff
  const surfCurve = shoreProx * shoreProx * (3 - 2 * shoreProx);
  out.oceanSurfGain = isUnderwater ? 0 : surfCurve * 0.125;

  // 3. High-altitude wind (FreeCam / skyscraper roofs > 25m)
  const altNorm = clamp01((camY - 25) / 95);
  out.altitudeWindGain = isUnderwater ? 0 : altNorm * altNorm * 0.085;
  out.altitudeWindHz = 420 + altNorm * 580 + Math.abs(Math.sin(camX * 0.01)) * 45;

  // 4. Global Underwater Low-Pass Filter & deep muffled submarine rumble
  out.worldLowpassHz = isUnderwater ? 395 : 20000;
  out.worldLowpassQ = isUnderwater ? 1.8 : 0.7;
  out.underwaterRumbleGain = isUnderwater ? 0.095 : 0;

  return out;
}

/**
 * Detects whether an advancing cyclic phase crossed an integer multiple of `stepRad`
 * (e.g. PI for alternating left/right footsteps in PlayerModel.stridePhase).
 */
export function detectPhaseStepCrossing(
  prevPhase: number,
  nextPhase: number,
  stepRad: number
): boolean {
  if (stepRad <= 0 || nextPhase <= prevPhase) return false;
  return Math.floor(nextPhase / stepRad) > Math.floor(prevPhase / stepRad);
}

function getSafeAudioStorage(): Storage | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    // Ignore SecurityError in Safari Private Mode / sandboxed iframes
  }
  return null;
}

/**
 * Loads audio mute & volume settings safely from localStorage ('gta_sandbox_audio_v1').
 */
export function loadStoredAudioSettings(
  storage?: Pick<Storage, 'getItem'> | null
): StoredAudioSettings {
  const fallback: StoredAudioSettings = {
    muted: false,
    masterVolume: 0.75,
    engineVolume: 1.0,
    sfxVolume: 1.0,
    ambientVolume: 1.0,
  };
  const target = storage === undefined ? getSafeAudioStorage() : storage;
  if (!target) return fallback;
  try {
    const raw = target.getItem(AUDIO_STORAGE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<StoredAudioSettings>;
    const muted = typeof parsed.muted === 'boolean' ? parsed.muted : false;
    const vol =
      typeof parsed.masterVolume === 'number' && Number.isFinite(parsed.masterVolume)
        ? clamp01(parsed.masterVolume)
        : 0.75;
    const engineVolume =
      typeof parsed.engineVolume === 'number' && Number.isFinite(parsed.engineVolume)
        ? clamp01(parsed.engineVolume)
        : 1.0;
    const sfxVolume =
      typeof parsed.sfxVolume === 'number' && Number.isFinite(parsed.sfxVolume)
        ? clamp01(parsed.sfxVolume)
        : 1.0;
    const ambientVolume =
      typeof parsed.ambientVolume === 'number' && Number.isFinite(parsed.ambientVolume)
        ? clamp01(parsed.ambientVolume)
        : 1.0;
    return { muted, masterVolume: vol, engineVolume, sfxVolume, ambientVolume };
  } catch {
    return fallback;
  }
}

/**
 * Persists audio mute & volume settings safely to localStorage ('gta_sandbox_audio_v1').
 */
export function saveStoredAudioSettings(
  settings: StoredAudioSettings,
  storage?: Pick<Storage, 'setItem'> | null
): void {
  const target = storage === undefined ? getSafeAudioStorage() : storage;
  if (!target) return;
  try {
    target.setItem(
      AUDIO_STORAGE_KEY,
      JSON.stringify({
        muted: Boolean(settings.muted),
        masterVolume: Number(clamp01(settings.masterVolume).toFixed(3)),
        engineVolume: Number(clamp01(settings.engineVolume ?? 1.0).toFixed(3)),
        sfxVolume: Number(clamp01(settings.sfxVolume ?? 1.0).toFixed(3)),
        ambientVolume: Number(clamp01(settings.ambientVolume ?? 1.0).toFixed(3)),
      })
    );
  } catch {
    // Ignore private browsing / quota errors
  }
}

/**
 * Clears saved audio preferences safely from localStorage.
 */
export function clearStoredAudioSettings(
  storage?: Pick<Storage, 'removeItem'> | null
): void {
  const target = storage === undefined ? getSafeAudioStorage() : storage;
  if (!target) return;
  try {
    target.removeItem(AUDIO_STORAGE_KEY);
  } catch {
    // Ignore private browsing / storage errors
  }
}
