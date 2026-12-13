/**
 * Pure 24-hour Day/Night cycle math, perceptually smooth linear-light color interpolation,
 * 12-keyframe atmospheric curve, zero-pop sun-to-moon shadow handoff, staggered city light ramps,
 * and smooth forward clock transition helpers.
 * Zero DOM/WebGL dependencies so all transitions are deterministically unit-tested.
 */

export type TimePresetId = 'morning' | 'day' | 'sunset' | 'night';

export interface TimePresetDef {
  id: TimePresetId;
  label: string;
  hours: number;
}

export const TIME_PRESETS: readonly TimePresetDef[] = [
  { id: 'morning', label: 'Утро', hours: 8.5 }, // 08:30
  { id: 'day', label: 'День', hours: 13.0 }, // 13:00
  { id: 'sunset', label: 'Закат', hours: 19.5 }, // 19:30
  { id: 'night', label: 'Ночь', hours: 23.0 }, // 23:00
] as const;

export const DEFAULT_START_HOUR = 16.75; // 16:45 — warm late afternoon gliding smoothly into Golden Hour
export const DEFAULT_HOURS_PER_SECOND = 1 / 75; // 1 game hour = 75 real seconds (24h = 30 min, 1 game min = 1.25s)
export const IBL_REFRESH_INTERVAL_HOURS = 0.65; // Refresh PMREM IBL every ~0.65 game hours (~49s at 1×)

export interface RgbColor {
  r: number;
  g: number;
  b: number;
}

export interface DayNightSample {
  timeHours: number;
  /** True solar angles (used by physical Sky shader, visible Sun disc & daytime lighting) */
  sunElevationDeg: number;
  sunAzimuthDeg: number;
  /** Visible solar disc opacity (0..1) and warm-to-white solar tint */
  sunOpacity: number;
  sunDiscColor: RgbColor;
  /** True lunar angles (used by visible Moon disc & nighttime shadow direction) */
  moonElevationDeg: number;
  moonAzimuthDeg: number;
  /** Active key directional light angles (tracks sun by day, hands off at 0 intensity to moon at night) */
  keyLightElevationDeg: number;
  keyLightAzimuthDeg: number;
  isMoonActive: boolean;
  /** 0 = full daylight, 1 = full night (master dusk/night curve) */
  nightFactor: number;
  /** Natural staggered city illumination ramps (0..1) */
  headlightFactor: number;
  streetLightFactor: number;
  windowGlowFactor: number;
  /** Opacity of night-sky dome, stars, and visible Moon disc (0..1) */
  nightSkyOpacity: number;
  starOpacity: number;
  moonOpacity: number;
  /** Subtle warm coral/rose horizon afterglow band during dawn & sunset twilight (0..1) */
  twilightGlowStrength: number;
  twilightGlowColor: RgbColor;
  /** Lighting & atmospheric colors (sRGB 0..1 channels) */
  keyLightColor: RgbColor;
  keyLightIntensity: number;
  hemiSkyColor: RgbColor;
  hemiGroundColor: RgbColor;
  hemiIntensity: number;
  fillColor: RgbColor;
  fillIntensity: number;
  fogColor: RgbColor;
  fogDensity: number;
  waterSkyColor: RgbColor;
  waterHorizonColor: RgbColor;
  skyTurbidity: number;
  skyRayleigh: number;
  skyMieCoefficient: number;
  skyMieDirectionalG: number;
  exposure: number;
  environmentIntensity: number;
  /** Dynamic Bloom strength & HDR threshold (crisp daytime/sunset, lush localized night glow) */
  bloomStrength: number;
  bloomThreshold: number;
}

interface AtmosphereKeyframe {
  hour: number;
  nightFactor: number;
  nightSkyOpacity: number;
  starOpacity: number;
  twilightGlowStrength: number;
  twilightGlowHex: number;
  keyLightHex: number;
  keyLightIntensity: number;
  hemiSkyHex: number;
  hemiGroundHex: number;
  hemiIntensity: number;
  fillHex: number;
  fillIntensity: number;
  fogHex: number;
  fogDensity: number;
  waterSkyHex: number;
  waterHorizonHex: number;
  skyTurbidity: number;
  skyRayleigh: number;
  skyMieCoefficient: number;
  skyMieDirectionalG: number;
  exposure: number;
  environmentIntensity: number;
  bloomStrength: number;
  bloomThreshold: number;
}

function hexToRgb(hex: number): RgbColor {
  return {
    r: ((hex >> 16) & 255) / 255,
    g: ((hex >> 8) & 255) / 255,
    b: (hex & 255) / 255,
  };
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / Math.max(1e-6, edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/**
 * Perceptually smooth linear-light color interpolation (sRGB -> linear -> lerp -> sRGB).
 * Prevents muddy brown/gray dead zones when blending sunset tangerine into indigo twilight.
 */
function srgbToLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function linearToSrgb(c: number): number {
  const clamped = c < 0 ? 0 : c > 1 ? 1 : c;
  return clamped <= 0.0031308
    ? clamped * 12.92
    : 1.055 * Math.pow(clamped, 1 / 2.4) - 0.055;
}

function lerpHexLinearInto(hexA: number, hexB: number, t: number, out: RgbColor): void {
  const rA = srgbToLinear(((hexA >> 16) & 255) / 255);
  const gA = srgbToLinear(((hexA >> 8) & 255) / 255);
  const bA = srgbToLinear((hexA & 255) / 255);

  const rB = srgbToLinear(((hexB >> 16) & 255) / 255);
  const gB = srgbToLinear(((hexB >> 8) & 255) / 255);
  const bB = srgbToLinear((hexB & 255) / 255);

  out.r = linearToSrgb(rA + (rB - rA) * t);
  out.g = linearToSrgb(gA + (gB - gA) * t);
  out.b = linearToSrgb(bA + (bB - bA) * t);
}

/**
 * 9 cinematic 24-hour atmospheric keyframes anchored to exact real-world sky transitions:
 * 00:00 Deep Night -> 04:45 Pre-Dawn -> 06:00 Dawn -> 08:30 Morning -> 13:00 Noon ->
 * 16:45 Late Afternoon (default start) -> 18:30 Golden Hour -> 19:30 Sunset -> 20:45 Blue Hour.
 */
export const DAY_NIGHT_KEYFRAME_HOURS: readonly number[] = [
  0.0, 4.75, 6.0, 8.5, 13.0, 16.75, 18.5, 19.5, 20.75,
] as const;

const KEYFRAMES: readonly AtmosphereKeyframe[] = [
  {
    // 00:00 — Deep Night: dark indigo sky, soft readable moonlight, 100% stars, nightFactor = 1.0
    hour: 0.0,
    nightFactor: 1.0,
    nightSkyOpacity: 0.97,
    starOpacity: 1.0,
    twilightGlowStrength: 0.0,
    twilightGlowHex: 0x142240,
    keyLightHex: 0x9bc2f5,
    keyLightIntensity: 1.15,
    hemiSkyHex: 0x243d6b,
    hemiGroundHex: 0x161c28,
    hemiIntensity: 0.65,
    fillHex: 0x3a578c,
    fillIntensity: 0.28,
    fogHex: 0x0b162a,
    fogDensity: 0.00086,
    waterSkyHex: 0x0f203f,
    waterHorizonHex: 0x11233e,
    skyTurbidity: 2.0,
    skyRayleigh: 0.35,
    skyMieCoefficient: 0.004,
    skyMieDirectionalG: 0.78,
    exposure: 0.72,
    environmentIntensity: 0.24,
    bloomStrength: 0.44,
    bloomThreshold: 1.05,
  },
  {
    // 04:45 — Pre-Dawn: faint eastern warmth on dark indigo horizon, stars gently dimming
    hour: 4.75,
    nightFactor: 0.9,
    nightSkyOpacity: 0.84,
    starOpacity: 0.68,
    twilightGlowStrength: 0.26,
    twilightGlowHex: 0x5c4a78,
    keyLightHex: 0xa6bce8,
    keyLightIntensity: 0.92,
    hemiSkyHex: 0x364a7a,
    hemiGroundHex: 0x1e2332,
    hemiIntensity: 0.62,
    fillHex: 0x4f689c,
    fillIntensity: 0.27,
    fogHex: 0x2f3b5c,
    fogDensity: 0.00085,
    waterSkyHex: 0x20345c,
    waterHorizonHex: 0x3b4469,
    skyTurbidity: 3.2,
    skyRayleigh: 1.05,
    skyMieCoefficient: 0.0052,
    skyMieDirectionalG: 0.81,
    exposure: 0.7,
    environmentIntensity: 0.28,
    bloomStrength: 0.39,
    bloomThreshold: 1.14,
  },
  {
    // 06:00 — Dawn: peach-rose eastern horizon, cool long shadows, nightFactor receding
    hour: 6.0,
    nightFactor: 0.42,
    nightSkyOpacity: 0.16,
    starOpacity: 0.06,
    twilightGlowStrength: 0.62,
    twilightGlowHex: 0xf29678,
    keyLightHex: 0xffa878,
    keyLightIntensity: 1.95,
    hemiSkyHex: 0x869ed1,
    hemiGroundHex: 0x5f4b48,
    hemiIntensity: 0.62,
    fillHex: 0x99b1de,
    fillIntensity: 0.28,
    fogHex: 0xc08c88,
    fogDensity: 0.00083,
    waterSkyHex: 0x6282ba,
    waterHorizonHex: 0xe6a18c,
    skyTurbidity: 6.4,
    skyRayleigh: 2.55,
    skyMieCoefficient: 0.0088,
    skyMieDirectionalG: 0.85,
    exposure: 0.67,
    environmentIntensity: 0.42,
    bloomStrength: 0.3,
    bloomThreshold: 1.44,
  },
  {
    // 08:30 — Morning: crisp light-blue coastal sky, soft warm sun, streetlamps off, nightFactor = 0.0
    hour: 8.5,
    nightFactor: 0.0,
    nightSkyOpacity: 0.0,
    starOpacity: 0.0,
    twilightGlowStrength: 0.02,
    twilightGlowHex: 0xdfe4eb,
    keyLightHex: 0xffe2ba,
    keyLightIntensity: 3.0,
    hemiSkyHex: 0x94c6f5,
    hemiGroundHex: 0x736355,
    hemiIntensity: 0.64,
    fillHex: 0xb0d1f5,
    fillIntensity: 0.27,
    fogHex: 0xc8d8e8,
    fogDensity: 0.00076,
    waterSkyHex: 0x5c9ad9,
    waterHorizonHex: 0xd1dfeb,
    skyTurbidity: 4.8,
    skyRayleigh: 2.25,
    skyMieCoefficient: 0.0058,
    skyMieDirectionalG: 0.82,
    exposure: 0.66,
    environmentIntensity: 0.54,
    bloomStrength: 0.24,
    bloomThreshold: 1.62,
  },
  {
    // 13:00 — Noon: high bright sun, rich azure sky, crisp short shadows, nightFactor = 0.0
    hour: 13.0,
    nightFactor: 0.0,
    nightSkyOpacity: 0.0,
    starOpacity: 0.0,
    twilightGlowStrength: 0.0,
    twilightGlowHex: 0xb2cbe3,
    keyLightHex: 0xfff3de,
    keyLightIntensity: 3.3,
    hemiSkyHex: 0x80bbf5,
    hemiGroundHex: 0x6b5d4e,
    hemiIntensity: 0.64,
    fillHex: 0x9bc4f0,
    fillIntensity: 0.25,
    fogHex: 0xb2cbe3,
    fogDensity: 0.00072,
    waterSkyHex: 0x4b8ed6,
    waterHorizonHex: 0xb2cbe3,
    skyTurbidity: 4.0,
    skyRayleigh: 2.1,
    skyMieCoefficient: 0.005,
    skyMieDirectionalG: 0.8,
    exposure: 0.66,
    environmentIntensity: 0.58,
    bloomStrength: 0.22,
    bloomThreshold: 1.68,
  },
  {
    // 16:45 — Late Afternoon (DEFAULT START): warmer directional sunlight gliding toward Golden Hour
    hour: 16.75,
    nightFactor: 0.02,
    nightSkyOpacity: 0.0,
    starOpacity: 0.0,
    twilightGlowStrength: 0.08,
    twilightGlowHex: 0xebc69d,
    keyLightHex: 0xffdca8,
    keyLightIntensity: 3.06,
    hemiSkyHex: 0x8ab6e6,
    hemiGroundHex: 0x745e4b,
    hemiIntensity: 0.62,
    fillHex: 0x98bce6,
    fillIntensity: 0.25,
    fogHex: 0xcbc2bc,
    fogDensity: 0.00074,
    waterSkyHex: 0x5588c7,
    waterHorizonHex: 0xdcc0a6,
    skyTurbidity: 5.2,
    skyRayleigh: 2.38,
    skyMieCoefficient: 0.0068,
    skyMieDirectionalG: 0.83,
    exposure: 0.66,
    environmentIntensity: 0.55,
    bloomStrength: 0.24,
    bloomThreshold: 1.6,
  },
  {
    // 18:30 — Golden Hour: rich warm amber sunlight, long shadows, golden shimmering ocean path
    hour: 18.5,
    nightFactor: 0.14,
    nightSkyOpacity: 0.02,
    starOpacity: 0.0,
    twilightGlowStrength: 0.42,
    twilightGlowHex: 0xf79f60,
    keyLightHex: 0xffb666,
    keyLightIntensity: 2.74,
    hemiSkyHex: 0x949fd4,
    hemiGroundHex: 0x755240,
    hemiIntensity: 0.6,
    fillHex: 0x8ea6d9,
    fillIntensity: 0.26,
    fogHex: 0xd9a282,
    fogDensity: 0.00079,
    waterSkyHex: 0x617bb8,
    waterHorizonHex: 0xed9f72,
    skyTurbidity: 7.2,
    skyRayleigh: 2.85,
    skyMieCoefficient: 0.0098,
    skyMieDirectionalG: 0.86,
    exposure: 0.67,
    environmentIntensity: 0.5,
    bloomStrength: 0.28,
    bloomThreshold: 1.52,
  },
  {
    // 19:30 — Sunset: low crimson-orange sun right over the water, violet-rose sky & fog, lights waking (nightFactor ~0.45)
    hour: 19.5,
    nightFactor: 0.45,
    nightSkyOpacity: 0.18,
    starOpacity: 0.06,
    twilightGlowStrength: 0.88,
    twilightGlowHex: 0xf5623d,
    keyLightHex: 0xff7038,
    keyLightIntensity: 2.35,
    hemiSkyHex: 0x995c85,
    hemiGroundHex: 0x472d2e,
    hemiIntensity: 0.58,
    fillHex: 0x676ca8,
    fillIntensity: 0.28,
    fogHex: 0xb8665e,
    fogDensity: 0.00085,
    waterSkyHex: 0x664273,
    waterHorizonHex: 0xe6724c,
    skyTurbidity: 9.2,
    skyRayleigh: 3.2,
    skyMieCoefficient: 0.0125,
    skyMieDirectionalG: 0.88,
    exposure: 0.68,
    environmentIntensity: 0.44,
    bloomStrength: 0.34,
    bloomThreshold: 1.42,
  },
  {
    // 20:45 — Blue Hour: deep cobalt sky, sun below horizon, stars emerging, city lights/headlights/Bloom at 96-100%
    hour: 20.75,
    nightFactor: 0.97,
    nightSkyOpacity: 0.86,
    starOpacity: 0.78,
    twilightGlowStrength: 0.16,
    twilightGlowHex: 0x3b4880,
    keyLightHex: 0x93b8f2,
    keyLightIntensity: 1.05,
    hemiSkyHex: 0x2b457d,
    hemiGroundHex: 0x192030,
    hemiIntensity: 0.64,
    fillHex: 0x42609c,
    fillIntensity: 0.29,
    fogHex: 0x1e2e54,
    fogDensity: 0.00087,
    waterSkyHex: 0x1b305c,
    waterHorizonHex: 0x243866,
    skyTurbidity: 2.6,
    skyRayleigh: 0.62,
    skyMieCoefficient: 0.0046,
    skyMieDirectionalG: 0.8,
    exposure: 0.72,
    environmentIntensity: 0.27,
    bloomStrength: 0.43,
    bloomThreshold: 1.07,
  },
];

export function normalizeHours(hours: number): number {
  if (!Number.isFinite(hours)) return 0;
  const mod = hours % 24;
  return mod < 0 ? mod + 24 : mod;
}

/**
 * Shortest cyclic hour distance between two timestamps on a 24-hour clock (0..12).
 */
export function cyclicHourDistance(a: number, b: number): number {
  const diff = Math.abs(normalizeHours(a) - normalizeHours(b));
  return diff > 12 ? 24 - diff : diff;
}

/**
 * Forward clockwise delta in hours (0..24) from `fromHours` to `toHours` for smooth
 * forward celestial transitions when clicking time presets.
 */
export function computeForwardClockDelta(fromHours: number, toHours: number): number {
  const from = normalizeHours(fromHours);
  const to = normalizeHours(toHours);
  let delta = to - from;
  if (delta <= 0) delta += 24;
  return delta;
}

export function formatGameClock(hours: number): string {
  const norm = normalizeHours(hours);
  const totalMinutes = Math.floor(norm * 60 + 1e-4) % (24 * 60);
  const hh = Math.floor(totalMinutes / 60);
  const mm = totalMinutes % 60;
  return `${hh < 10 ? '0' : ''}${hh}:${mm < 10 ? '0' : ''}${mm}`;
}

export function getNearestPreset(hours: number): TimePresetDef {
  const norm = normalizeHours(hours);
  let best = TIME_PRESETS[0];
  let bestDist = Infinity;
  for (const preset of TIME_PRESETS) {
    const d = cyclicHourDistance(norm, preset.hours);
    if (d < bestDist) {
      bestDist = d;
      best = preset;
    }
  }
  return best;
}

export function getNextPreset(currentHours: number): TimePresetDef {
  const nearest = getNearestPreset(currentHours);
  const idx = TIME_PRESETS.findIndex((p) => p.id === nearest.id);
  return TIME_PRESETS[(idx + 1) % TIME_PRESETS.length];
}

export function createDayNightSample(): DayNightSample {
  return {
    timeHours: DEFAULT_START_HOUR,
    sunElevationDeg: 35,
    sunAzimuthDeg: 316,
    sunOpacity: 1,
    sunDiscColor: hexToRgb(0xffe0a8),
    moonElevationDeg: 36,
    moonAzimuthDeg: 140,
    keyLightElevationDeg: 35,
    keyLightAzimuthDeg: 316,
    isMoonActive: false,
    nightFactor: 0,
    headlightFactor: 0,
    streetLightFactor: 0,
    windowGlowFactor: 0,
    nightSkyOpacity: 0,
    starOpacity: 0,
    moonOpacity: 0,
    twilightGlowStrength: 0,
    twilightGlowColor: hexToRgb(0xf79f60),
    keyLightColor: hexToRgb(0xfff3de),
    keyLightIntensity: 3.06,
    hemiSkyColor: hexToRgb(0x8ab6e6),
    hemiGroundColor: hexToRgb(0x745e4b),
    hemiIntensity: 0.62,
    fillColor: hexToRgb(0x98bce6),
    fillIntensity: 0.25,
    fogColor: hexToRgb(0xcbc2bc),
    fogDensity: 0.00074,
    waterSkyColor: hexToRgb(0x5588c7),
    waterHorizonColor: hexToRgb(0xdcc0a6),
    skyTurbidity: 5.2,
    skyRayleigh: 2.38,
    skyMieCoefficient: 0.0068,
    skyMieDirectionalG: 0.83,
    exposure: 0.66,
    environmentIntensity: 0.55,
    bloomStrength: 0.24,
    bloomThreshold: 1.6,
  };
}

/**
 * Evaluates full sun/moon geometry and perceptually smooth cosine/smoothstep linear-space
 * atmospheric state at `rawHours` (0..24) strictly into `out` (zero heap allocations per call).
 */
export function evaluateDayNightSample(
  rawHours: number,
  out: DayNightSample
): DayNightSample {
  const h = normalizeHours(rawHours);
  out.timeHours = h;

  // 1. True C-infinity continuous 24-hour astronomical solar arc (zero piecewise kinks or midnight jumps):
  // Dawn 06:00 (~+0.1° East), Morning 08:30 (~+30° East), Noon 13:00 (~+57.5° South),
  // Late Afternoon 16:45 (~+35° WSW), Golden Hour 18:30 (~+14.8° West),
  // Sunset 19:30 (~+2.5° right over the ocean bay), horizon 0° crossing at ~19:43, Blue Hour 20:45 (~-11.9°).
  const dayAngle = ((h - 12.85) / 24.0) * Math.PI * 2;
  const sunElevationDeg = 10.5 + 47.0 * Math.cos(dayAngle);
  const rawAz = 15.0 - ((h - 12.85) / 24.0) * 360.0;
  const sunAzimuthDeg = ((rawAz % 360) + 360) % 360;

  out.sunElevationDeg = sunElevationDeg;
  out.sunAzimuthDeg = sunAzimuthDeg;

  // Visible Sun disc & atmospheric corona opacity + color temperature (fiery crimson-orange near horizon -> warm white at noon)
  out.sunOpacity = smoothstep(-2.0, 2.0, sunElevationDeg);
  const elevWarmth = smoothstep(1.5, 25.0, sunElevationDeg);
  lerpHexLinearInto(0xff722e, 0xfff8e6, elevWarmth, out.sunDiscColor);

  // 2. Smooth lunar celestial arc across the night sky (19:30 -> 06:00)
  const nightHour = h >= 19.5 ? h - 19.5 : h + 4.5; // 0..10.5 across night
  const moonT = Math.max(0, Math.min(1, nightHour / 10.5));
  const moonElevationDeg = 30 + Math.sin(moonT * Math.PI) * 18;
  const moonAzimuthDeg = 118 + moonT * 56;
  out.moonElevationDeg = moonElevationDeg;
  out.moonAzimuthDeg = moonAzimuthDeg;

  // 3. Zero-pop key directional light handoff:
  // Switch shadow light direction at sunElevationDeg === 0.0° where keyLightIntensity smoothly hits 0.0!
  const HANDOFF_ELEV = 0.0;
  const isMoonActive = sunElevationDeg < HANDOFF_ELEV;
  out.isMoonActive = isMoonActive;

  if (isMoonActive) {
    out.keyLightElevationDeg = moonElevationDeg;
    out.keyLightAzimuthDeg = moonAzimuthDeg;
  } else {
    out.keyLightElevationDeg = Math.max(5.5, sunElevationDeg);
    out.keyLightAzimuthDeg = sunAzimuthDeg;
  }

  // 4. Locate bracketing cyclic keyframes from the 9-point curve
  let prev = KEYFRAMES[KEYFRAMES.length - 1];
  let next = KEYFRAMES[0];
  let span = 24 - prev.hour + next.hour;
  let offset = h >= prev.hour ? h - prev.hour : 24 - prev.hour + h;

  for (let i = 0; i < KEYFRAMES.length - 1; i++) {
    const a = KEYFRAMES[i];
    const b = KEYFRAMES[i + 1];
    if (h >= a.hour && h <= b.hour) {
      prev = a;
      next = b;
      span = b.hour - a.hour;
      offset = h - a.hour;
      break;
    }
  }

  const rawT = span > 1e-6 ? offset / span : 0;
  // Cosine-blended smoothstep easing eliminates abrupt slope changes at keyframes while keeping steady flow
  const cosineT = 0.5 - 0.5 * Math.cos(rawT * Math.PI);
  const t = rawT * 0.25 + cosineT * 0.75;

  out.nightFactor = lerp(prev.nightFactor, next.nightFactor, t);
  out.nightSkyOpacity = lerp(prev.nightSkyOpacity, next.nightSkyOpacity, t);
  out.starOpacity = lerp(prev.starOpacity, next.starOpacity, t);

  // Natural staggered city illumination ramps (cars turn headlights on first, then windows, then streetlamps)
  out.headlightFactor = smoothstep(0.12, 0.56, out.nightFactor);
  out.windowGlowFactor = smoothstep(0.18, 0.86, out.nightFactor);
  out.streetLightFactor = smoothstep(0.24, 0.82, out.nightFactor);
  out.moonOpacity = smoothstep(0.28, 0.82, out.nightSkyOpacity);

  out.twilightGlowStrength = lerp(prev.twilightGlowStrength, next.twilightGlowStrength, t);
  lerpHexLinearInto(prev.twilightGlowHex, next.twilightGlowHex, t, out.twilightGlowColor);

  lerpHexLinearInto(prev.keyLightHex, next.keyLightHex, t, out.keyLightColor);
  out.keyLightIntensity = lerp(prev.keyLightIntensity, next.keyLightIntensity, t);

  // Zero-pop shadow direction handoff envelope: smoothly fades keyLightIntensity -> 0.0 right across
  // sunElevationDeg === 0.0°, so switching between Sun and Moon shadows is 100% invisible!
  const distFromHandoff = Math.abs(sunElevationDeg - HANDOFF_ELEV);
  const handoffFade = smoothstep(0.35, 3.2, distFromHandoff);
  out.keyLightIntensity *= handoffFade;

  lerpHexLinearInto(prev.hemiSkyHex, next.hemiSkyHex, t, out.hemiSkyColor);
  lerpHexLinearInto(prev.hemiGroundHex, next.hemiGroundHex, t, out.hemiGroundColor);
  out.hemiIntensity = lerp(prev.hemiIntensity, next.hemiIntensity, t);

  lerpHexLinearInto(prev.fillHex, next.fillHex, t, out.fillColor);
  out.fillIntensity = lerp(prev.fillIntensity, next.fillIntensity, t);

  lerpHexLinearInto(prev.fogHex, next.fogHex, t, out.fogColor);
  out.fogDensity = lerp(prev.fogDensity, next.fogDensity, t);

  lerpHexLinearInto(prev.waterSkyHex, next.waterSkyHex, t, out.waterSkyColor);
  lerpHexLinearInto(prev.waterHorizonHex, next.waterHorizonHex, t, out.waterHorizonColor);

  out.skyTurbidity = lerp(prev.skyTurbidity, next.skyTurbidity, t);
  out.skyRayleigh = lerp(prev.skyRayleigh, next.skyRayleigh, t);
  out.skyMieCoefficient = lerp(prev.skyMieCoefficient, next.skyMieCoefficient, t);
  out.skyMieDirectionalG = lerp(prev.skyMieDirectionalG, next.skyMieDirectionalG, t);
  out.exposure = lerp(prev.exposure, next.exposure, t);
  out.environmentIntensity = lerp(prev.environmentIntensity, next.environmentIntensity, t);
  out.bloomStrength = lerp(prev.bloomStrength, next.bloomStrength, t);
  out.bloomThreshold = lerp(prev.bloomThreshold, next.bloomThreshold, t);

  return out;
}
