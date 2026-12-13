import * as THREE from 'three';
import type { PostProcessing } from '../engine/PostProcessing';
import type { CityBuilder } from './CityBuilder';
import type { CityPropsBuilder } from './CityPropsBuilder';
import {
  DEFAULT_HOURS_PER_SECOND,
  DEFAULT_START_HOUR,
  DayNightSample,
  IBL_REFRESH_INTERVAL_HOURS,
  TIME_PRESETS,
  TimePresetDef,
  TimePresetId,
  computeForwardClockDelta,
  createDayNightSample,
  cyclicHourDistance,
  evaluateDayNightSample,
  formatGameClock,
  getNearestPreset,
  getNextPreset,
  normalizeHours,
} from './dayNightMath';
import type { EnvironmentSystem } from './EnvironmentSystem';
import { computeSunDirection } from './environmentMath';
import type { CarRig } from '../vehicles/SportsCarBuilder';
import type { SkidmarkSystem } from '../vehicles/SkidmarkSystem';
import type { TireSmokeSystem } from '../vehicles/TireSmokeSystem';
import type { VehicleManager } from '../vehicles/VehicleFactory';
import type { TrafficLightVisuals } from '../traffic/TrafficLightVisuals';
import type { TrafficManager } from '../traffic/TrafficManager';
import type { PedestrianManager } from '../pedestrians/PedestrianManager';
import type { WaterfrontBuilder } from './WaterfrontBuilder';
import type { WaterSystem } from './WaterSystem';

export interface DayNightTargets {
  environmentSystem: EnvironmentSystem;
  waterSystem: WaterSystem;
  cityBuilder: CityBuilder;
  cityPropsBuilder: CityPropsBuilder;
  waterfrontBuilder: WaterfrontBuilder;
  postProcessing?: PostProcessing;
  playerCar?: CarRig;
  vehicleManager?: VehicleManager;
  trafficManager?: TrafficManager;
  trafficLightVisuals?: TrafficLightVisuals;
  pedestrianManager?: PedestrianManager;
  skidmarkSystem?: SkidmarkSystem;
  tireSmokeSystem?: TireSmokeSystem;
}

export interface DayNightOptions {
  initialHour?: number;
  hoursPerSecond?: number;
  startPaused?: boolean;
}

export interface DayNightUIState {
  timeHours: number;
  formattedTime: string;
  paused: boolean;
  timeScale: number;
  nearestPreset: TimePresetDef;
  nightFactor: number;
}

const NIGHT_SKY_VERTEX_SHADER = /* glsl */ `
varying vec3 vLocalDir;
void main() {
  vLocalDir = normalize(position);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const NIGHT_SKY_FRAGMENT_SHADER = /* glsl */ `
uniform vec3 uZenithColor;
uniform vec3 uHorizonColor;
uniform vec3 uTwilightGlowColor;
uniform float uTwilightGlowStrength;
uniform vec3 uSunDir;
uniform float uOpacity;
varying vec3 vLocalDir;

void main() {
  vec3 dir = normalize(vLocalDir);
  float h = clamp(dir.y, 0.0, 1.0);
  vec3 col = mix(uHorizonColor, uZenithColor, pow(h, 0.52));

  // Directional twilight / Belt-of-Venus horizon afterglow centered on setting/rising sun azimuth
  if (uTwilightGlowStrength > 0.005) {
    vec2 sunHoriz = normalize(vec2(uSunDir.x, uSunDir.z) + vec2(1e-5, 0.0));
    vec2 dirHoriz = normalize(vec2(dir.x, dir.z) + vec2(1e-5, 0.0));
    float azimuthAlign = clamp(dot(dirHoriz, sunHoriz) * 0.5 + 0.5, 0.0, 1.0);
    float horizBand = exp(-h * 5.8);
    float glow = horizBand * (0.28 + 0.72 * pow(azimuthAlign, 2.2)) * uTwilightGlowStrength;
    col += uTwilightGlowColor * glow * 0.72;
  }

  gl_FragColor = vec4(col, uOpacity);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

function createMulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Generates a crisp procedural lunar disc + soft atmospheric halo texture on a tiny 128x128 canvas.
 */
function createMoonTexture(): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  const cx = size * 0.5;
  const cy = size * 0.5;

  // Soft outer atmospheric moonlight halo
  const halo = ctx.createRadialGradient(cx, cy, size * 0.14, cx, cy, size * 0.49);
  halo.addColorStop(0.0, 'rgba(220, 236, 255, 0.52)');
  halo.addColorStop(0.35, 'rgba(165, 202, 248, 0.22)');
  halo.addColorStop(0.7, 'rgba(115, 160, 225, 0.06)');
  halo.addColorStop(1.0, 'rgba(80, 120, 200, 0.0)');
  ctx.fillStyle = halo;
  ctx.fillRect(0, 0, size, size);

  // Crisp glowing lunar disc
  const discR = size * 0.185;
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, discR, 0, Math.PI * 2);
  ctx.clip();

  const discGrad = ctx.createRadialGradient(
    cx - discR * 0.25,
    cy - discR * 0.25,
    discR * 0.1,
    cx,
    cy,
    discR
  );
  discGrad.addColorStop(0.0, '#fbfdff');
  discGrad.addColorStop(0.72, '#dce9fa');
  discGrad.addColorStop(1.0, '#b5cce8');
  ctx.fillStyle = discGrad;
  ctx.fillRect(cx - discR, cy - discR, discR * 2, discR * 2);

  // Subtle lunar maria shading
  ctx.fillStyle = 'rgba(130, 152, 182, 0.28)';
  const craters: Array<[number, number, number]> = [
    [-0.28, -0.18, 0.28],
    [0.22, -0.22, 0.24],
    [0.14, 0.16, 0.3],
    [-0.18, 0.28, 0.2],
    [0.36, 0.05, 0.18],
  ];
  for (let i = 0; i < craters.length; i++) {
    const [ox, oy, rr] = craters[i];
    ctx.beginPath();
    ctx.arc(cx + ox * discR, cy + oy * discR, rr * discR, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Generates a crisp brilliant procedural solar disc + inner fiery photosphere limb texture.
 */
function createSunDiscTexture(): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  const cx = size * 0.5;
  const cy = size * 0.5;

  // Soft golden inner corona seamlessly blending into sharp blazing solar disc
  const grad = ctx.createRadialGradient(cx, cy, size * 0.04, cx, cy, size * 0.49);
  grad.addColorStop(0.0, 'rgba(255, 255, 252, 1.0)');
  grad.addColorStop(0.2, 'rgba(255, 252, 236, 1.0)');
  grad.addColorStop(0.28, 'rgba(255, 236, 188, 0.94)');
  grad.addColorStop(0.38, 'rgba(255, 204, 128, 0.52)');
  grad.addColorStop(0.62, 'rgba(255, 165, 86, 0.16)');
  grad.addColorStop(1.0, 'rgba(255, 130, 50, 0.0)');

  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Generates a wide atmospheric Mie scattering solar halo texture for warm sunrise/sunset glare.
 */
function createSunHaloTexture(): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  const cx = size * 0.5;
  const cy = size * 0.5;

  const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, size * 0.5);
  grad.addColorStop(0.0, 'rgba(255, 238, 198, 0.56)');
  grad.addColorStop(0.24, 'rgba(255, 204, 136, 0.28)');
  grad.addColorStop(0.55, 'rgba(255, 158, 92, 0.09)');
  grad.addColorStop(1.0, 'rgba(255, 120, 60, 0.0)');

  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/**
 * 24-hour Day/Night controller coordinating physical Sky, Sun/Moon shadow light,
 * visible lunar disc & halo, directional twilight afterglow, twinkling starfield,
 * smooth animated preset transitions (gliding naturally along the real celestial arc),
 * zero-hitch cached PMREM IBL updates, and staggered zero-PointLight night city illumination.
 */
export class DayNightCycle {
  public readonly root = new THREE.Group();

  private readonly targets: DayNightTargets;
  private readonly hoursPerSecond: number;

  private timeHours: number;
  private paused: boolean;
  private timeScale = 1;
  private lastIblHour: number;
  private elapsedSeconds = 0;
  private disposed = false;

  // Smooth animated celestial preset transition (e.g. clicking Закат -> Ночь glides gracefully!)
  private transitionActive = false;
  private transitionStartHour = 0;
  private transitionDeltaHours = 0;
  private transitionElapsed = 0;
  private transitionDuration = 2.4;
  private transitionTargetHour = 0;

  // Lightweight night sky gradient dome + directional twilight glow + starfield + visible Sun & Moon
  private readonly nightDomeGeo: THREE.SphereGeometry;
  private readonly nightDomeMat: THREE.ShaderMaterial;
  private readonly nightDomeMesh: THREE.Mesh;

  private readonly starsGeo: THREE.BufferGeometry;
  private readonly starsMat: THREE.PointsMaterial;
  private readonly starsPoints: THREE.Points;

  private readonly sunDiscTex: THREE.CanvasTexture | null;
  private readonly sunDiscMat: THREE.SpriteMaterial;
  private readonly sunDiscSprite: THREE.Sprite;
  private readonly sunHaloTex: THREE.CanvasTexture | null;
  private readonly sunHaloMat: THREE.SpriteMaterial;
  private readonly sunHaloSprite: THREE.Sprite;

  private readonly moonTex: THREE.CanvasTexture | null;
  private readonly moonMat: THREE.SpriteMaterial;
  private readonly moonSprite: THREE.Sprite;

  // Pre-allocated zero-GC scratch structures reused every frame
  private readonly sampleScratch: DayNightSample = createDayNightSample();
  private readonly focusScratch = new THREE.Vector3();
  private readonly moonDirScratch = new THREE.Vector3();
  private readonly sunDirScratch = new THREE.Vector3();
  private readonly waterSunDirScratch = new THREE.Vector3();
  private readonly waterSunColorScratch = new THREE.Color();
  private readonly waterSkyColorScratch = new THREE.Color();
  private readonly waterHorizonColorScratch = new THREE.Color();
  private readonly waterFogColorScratch = new THREE.Color();
  private readonly envParamsScratch = {
    sunElevationDeg: 20,
    sunAzimuthDeg: 350,
    keyLightElevationDeg: 20,
    keyLightAzimuthDeg: 350,
    keyLightR: 1,
    keyLightG: 1,
    keyLightB: 1,
    keyLightIntensity: 3,
    hemiSkyR: 0.5,
    hemiSkyG: 0.7,
    hemiSkyB: 1,
    hemiGroundR: 0.4,
    hemiGroundG: 0.35,
    hemiGroundB: 0.3,
    hemiIntensity: 0.6,
    fillR: 0.6,
    fillG: 0.75,
    fillB: 0.95,
    fillIntensity: 0.25,
    fogR: 0.7,
    fogG: 0.8,
    fogB: 0.9,
    fogDensity: 0.00072,
    skyTurbidity: 4.2,
    skyRayleigh: 2.15,
    skyMieCoefficient: 0.005,
    skyMieDirectionalG: 0.8,
    exposure: 0.54,
    environmentIntensity: 0.34,
    nightSkyOpacity: 0,
  };

  constructor(
    scene: THREE.Scene,
    targets: DayNightTargets,
    options: DayNightOptions = {}
  ) {
    this.root.name = 'DayNightCelestialRoot';
    this.targets = targets;
    this.timeHours = normalizeHours(options.initialHour ?? DEFAULT_START_HOUR);
    this.hoursPerSecond = options.hoursPerSecond ?? DEFAULT_HOURS_PER_SECOND;
    this.paused = options.startPaused ?? false;
    this.lastIblHour = this.timeHours;

    // 1. Deep twilight/midnight sky gradient dome with directional sunset/dawn afterglow
    this.nightDomeGeo = new THREE.SphereGeometry(4100, 24, 16);
    this.nightDomeMat = new THREE.ShaderMaterial({
      vertexShader: NIGHT_SKY_VERTEX_SHADER,
      fragmentShader: NIGHT_SKY_FRAGMENT_SHADER,
      uniforms: {
        uZenithColor: { value: new THREE.Color(0x050c1f) },
        uHorizonColor: { value: new THREE.Color(0x13264a) },
        uTwilightGlowColor: { value: new THREE.Color(0xf56d42) },
        uTwilightGlowStrength: { value: 0.0 },
        uSunDir: { value: new THREE.Vector3(0, 0.2, -1) },
        uOpacity: { value: 0.0 },
      },
      side: THREE.BackSide,
      transparent: true,
      depthWrite: false,
      fog: false,
    });
    this.nightDomeMesh = new THREE.Mesh(this.nightDomeGeo, this.nightDomeMat);
    this.nightDomeMesh.name = 'NightSkyGradientDome';
    this.nightDomeMesh.frustumCulled = false;
    this.nightDomeMesh.visible = false;
    this.nightDomeMesh.renderOrder = -2;
    this.root.add(this.nightDomeMesh);

    // 2. Deterministic starry night sky dome (1 Draw Call only at twilight/night)
    const starCount = 1100;
    const positions = new Float32Array(starCount * 3);
    const colors = new Float32Array(starCount * 3);
    const rng = createMulberry32(20260410);
    const radius = 3750;
    const starPalette = [
      new THREE.Color(0xeef5ff),
      new THREE.Color(0xc8deff),
      new THREE.Color(0xfff1d6),
      new THREE.Color(0xbad4ff),
    ];

    for (let i = 0; i < starCount; i++) {
      const u = rng();
      const v = rng();
      const theta = u * Math.PI * 2;
      const sinElev = 0.06 + v * 0.94;
      const cosElev = Math.sqrt(Math.max(0, 1 - sinElev * sinElev));

      positions[i * 3] = Math.cos(theta) * cosElev * radius;
      positions[i * 3 + 1] = sinElev * radius;
      positions[i * 3 + 2] = Math.sin(theta) * cosElev * radius;

      const base = starPalette[i % starPalette.length];
      const brightness = 0.55 + rng() * 0.45;
      colors[i * 3] = base.r * brightness;
      colors[i * 3 + 1] = base.g * brightness;
      colors[i * 3 + 2] = base.b * brightness;
    }

    this.starsGeo = new THREE.BufferGeometry();
    this.starsGeo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    this.starsGeo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    this.starsGeo.computeBoundingSphere();

    this.starsMat = new THREE.PointsMaterial({
      size: 16,
      sizeAttenuation: true,
      vertexColors: true,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      fog: false,
      toneMapped: false,
    });

    this.starsPoints = new THREE.Points(this.starsGeo, this.starsMat);
    this.starsPoints.name = 'NightStarDome';
    this.starsPoints.frustumCulled = false;
    this.starsPoints.visible = false;
    this.starsPoints.renderOrder = -1;
    this.root.add(this.starsPoints);

    // 3. Visible procedural Sun disc + warm atmospheric corona halo (tracks true solar arc!)
    this.sunHaloTex = createSunHaloTexture();
    this.sunHaloMat = new THREE.SpriteMaterial({
      map: this.sunHaloTex ?? undefined,
      color: 0xffd699,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      fog: false,
      toneMapped: false,
    });
    this.sunHaloSprite = new THREE.Sprite(this.sunHaloMat);
    this.sunHaloSprite.name = 'DaySunCoronaHalo';
    this.sunHaloSprite.scale.set(1350, 1350, 1);
    this.sunHaloSprite.frustumCulled = false;
    this.sunHaloSprite.visible = false;
    this.sunHaloSprite.renderOrder = -1;
    this.root.add(this.sunHaloSprite);

    this.sunDiscTex = createSunDiscTexture();
    this.sunDiscMat = new THREE.SpriteMaterial({
      map: this.sunDiscTex ?? undefined,
      color: 0xfff4d6,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      fog: false,
      toneMapped: false,
    });
    this.sunDiscSprite = new THREE.Sprite(this.sunDiscMat);
    this.sunDiscSprite.name = 'DaySunDisc';
    this.sunDiscSprite.scale.set(420, 420, 1);
    this.sunDiscSprite.frustumCulled = false;
    this.sunDiscSprite.visible = false;
    this.sunDiscSprite.renderOrder = -1;
    this.root.add(this.sunDiscSprite);

    // 4. Visible procedural Moon disc + soft atmospheric lunar halo (0 draw calls during day)
    this.moonTex = createMoonTexture();
    this.moonMat = new THREE.SpriteMaterial({
      map: this.moonTex ?? undefined,
      color: 0xeaf2ff,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      fog: false,
      toneMapped: false,
    });
    this.moonSprite = new THREE.Sprite(this.moonMat);
    this.moonSprite.name = 'NightMoonDisc';
    this.moonSprite.scale.set(360, 360, 1);
    this.moonSprite.frustumCulled = false;
    this.moonSprite.visible = false;
    this.moonSprite.renderOrder = -1;
    this.root.add(this.moonSprite);

    scene.add(this.root);

    // Apply initial atmosphere & bake matching PMREM IBL once at startup
    this.applyCurrentTime(true);
  }

  public update(dt: number): void {
    if (this.disposed || dt <= 0) return;

    this.elapsedSeconds += dt;

    // Keep celestial dome (Sun, Moon, Stars, Night Sky) centered horizontally on camera focus
    this.targets.environmentSystem.getLastFocus(this.focusScratch);
    this.root.position.set(this.focusScratch.x, 0, this.focusScratch.z);

    // Animate drifting volumetric Sky clouds smoothly every frame
    this.targets.environmentSystem.advanceClouds(dt * (this.paused ? 0.35 : Math.min(4, this.timeScale)));

    if (this.transitionActive) {
      // Smooth ease-in-out celestial glide across the real 24h sky arc
      this.transitionElapsed += dt;
      const u = Math.min(1, this.transitionElapsed / Math.max(0.25, this.transitionDuration));
      // Smooth quintic S-curve for buttery cinematic start & settle
      const eased = u * u * u * (u * (u * 6 - 15) + 10);
      this.timeHours = normalizeHours(this.transitionStartHour + this.transitionDeltaHours * eased);

      const finished = u >= 1;
      if (finished) {
        this.timeHours = this.transitionTargetHour;
        this.transitionActive = false;
      }

      // Swap cached IBL during glide (0.00 ms) and rebake exact sky tint once transition lands!
      const shouldRefreshIbl =
        finished ||
        cyclicHourDistance(this.timeHours, this.lastIblHour) >= IBL_REFRESH_INTERVAL_HOURS;
      this.applyCurrentTime(shouldRefreshIbl, finished);
    } else if (!this.paused) {
      this.timeHours = normalizeHours(this.timeHours + dt * this.hoursPerSecond * this.timeScale);
      const shouldRefreshIbl =
        cyclicHourDistance(this.timeHours, this.lastIblHour) >= IBL_REFRESH_INTERVAL_HOURS;
      // Only force live PMREM rebake at natural 1x/5x speeds (every ~49s at 1x); high-speed 16x uses cache!
      this.applyCurrentTime(shouldRefreshIbl, shouldRefreshIbl && this.timeScale <= 5);
    }

    // Subtle slow celestial rotation & gentle shimmer of stars at night
    if (this.starsPoints.visible) {
      this.starsPoints.rotation.y += dt * 0.0022;
      const twinkle = 0.94 + Math.sin(this.elapsedSeconds * 1.8) * 0.06;
      this.starsMat.opacity = this.sampleScratch.starOpacity * twinkle;
    }
  }

  /**
   * Sets exact time immediately (used by URL ?time= overrides & deterministic test harnesses).
   */
  public setTime(hours: number, refreshIbl = true): void {
    if (this.disposed) return;
    this.transitionActive = false;
    this.timeHours = normalizeHours(hours);
    this.applyCurrentTime(refreshIbl, refreshIbl);
  }

  /**
   * Smoothly glides forward along the real 24h sky arc to `targetHours` over `durationSec`.
   */
  public transitionToTime(targetHours: number, durationSec = 2.4): void {
    if (this.disposed) return;
    const normalizedTarget = normalizeHours(targetHours);
    const delta = computeForwardClockDelta(this.timeHours, normalizedTarget);
    if (delta < 0.05 || durationSec <= 0.05) {
      this.setTime(normalizedTarget, true);
      return;
    }
    this.transitionStartHour = this.timeHours;
    this.transitionTargetHour = normalizedTarget;
    this.transitionDeltaHours = delta;
    this.transitionElapsed = 0;
    // Scale glide duration gently by arc length (1.8s for short hop, up to 3.0s for wide sweep)
    this.transitionDuration = Math.min(3.0, Math.max(1.6, durationSec * (0.65 + (delta / 12) * 0.45)));
    this.transitionActive = true;
  }

  public setPreset(presetId: TimePresetId, immediate = false): void {
    const preset = TIME_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    if (immediate) {
      this.setTime(preset.hours, true);
    } else {
      this.transitionToTime(preset.hours, 2.2);
    }
  }

  public cyclePreset(): TimePresetDef {
    const baseHour = this.transitionActive ? this.transitionTargetHour : this.timeHours;
    const next = getNextPreset(baseHour);
    this.transitionToTime(next.hours, 2.2);
    return next;
  }

  public isTransitioning(): boolean {
    return this.transitionActive;
  }

  public setPaused(paused: boolean): void {
    this.paused = paused;
  }

  public togglePaused(): boolean {
    this.paused = !this.paused;
    return this.paused;
  }

  public isPaused(): boolean {
    return this.paused;
  }

  public setTimeScale(scale: number): void {
    this.timeScale = Math.max(0.25, Math.min(30, scale));
  }

  public getTimeScale(): number {
    return this.timeScale;
  }

  public cycleTimeScale(): number {
    if (this.timeScale < 3) {
      this.timeScale = 5;
    } else if (this.timeScale < 12) {
      this.timeScale = 16;
    } else {
      this.timeScale = 1;
    }
    return this.timeScale;
  }

  /**
   * Smoothly scrubs time from UI range slider without triggering costly mid-drag IBL rebakes.
   */
  public scrubToTime(hours: number, commitIbl = false): void {
    if (this.disposed) return;
    this.transitionActive = false;
    this.timeHours = normalizeHours(hours);
    const shouldRefresh =
      commitIbl || cyclicHourDistance(this.timeHours, this.lastIblHour) >= IBL_REFRESH_INTERVAL_HOURS;
    this.applyCurrentTime(shouldRefresh, commitIbl);
  }

  public getTimeHours(): number {
    return this.timeHours;
  }

  public getNightFactor(): number {
    return this.sampleScratch.nightFactor;
  }

  public getUIState(): DayNightUIState {
    const displayPresetHour = this.transitionActive ? this.transitionTargetHour : this.timeHours;
    return {
      timeHours: this.timeHours,
      formattedTime: formatGameClock(this.timeHours),
      paused: this.paused,
      timeScale: this.timeScale,
      nearestPreset: getNearestPreset(displayPresetHour),
      nightFactor: this.sampleScratch.nightFactor,
    };
  }

  private applyCurrentTime(refreshIbl: boolean, forceRebakeIbl = false): void {
    const s = evaluateDayNightSample(this.timeHours, this.sampleScratch);

    // 1. Apply atmosphere & sun/moon key light to EnvironmentSystem (zero allocations)
    const p = this.envParamsScratch;
    p.sunElevationDeg = s.sunElevationDeg;
    p.sunAzimuthDeg = s.sunAzimuthDeg;
    p.keyLightElevationDeg = s.keyLightElevationDeg;
    p.keyLightAzimuthDeg = s.keyLightAzimuthDeg;
    p.keyLightR = s.keyLightColor.r;
    p.keyLightG = s.keyLightColor.g;
    p.keyLightB = s.keyLightColor.b;
    p.keyLightIntensity = s.keyLightIntensity;
    p.hemiSkyR = s.hemiSkyColor.r;
    p.hemiSkyG = s.hemiSkyColor.g;
    p.hemiSkyB = s.hemiSkyColor.b;
    p.hemiGroundR = s.hemiGroundColor.r;
    p.hemiGroundG = s.hemiGroundColor.g;
    p.hemiGroundB = s.hemiGroundColor.b;
    p.hemiIntensity = s.hemiIntensity;
    p.fillR = s.fillColor.r;
    p.fillG = s.fillColor.g;
    p.fillB = s.fillColor.b;
    p.fillIntensity = s.fillIntensity;
    p.fogR = s.fogColor.r;
    p.fogG = s.fogColor.g;
    p.fogB = s.fogColor.b;
    p.fogDensity = s.fogDensity;
    p.skyTurbidity = s.skyTurbidity;
    p.skyRayleigh = s.skyRayleigh;
    p.skyMieCoefficient = s.skyMieCoefficient;
    p.skyMieDirectionalG = s.skyMieDirectionalG;
    p.exposure = s.exposure;
    p.environmentIntensity = s.environmentIntensity;
    p.nightSkyOpacity = s.nightSkyOpacity;

    this.targets.environmentSystem.applyDynamicAtmosphere(p);

    // 2. Refresh PMREM IBL reflections every ~0.65 game hours or on preset completion
    if (refreshIbl) {
      this.lastIblHour = this.timeHours;
      this.targets.environmentSystem.updateEnvironmentMap(forceRebakeIbl);
    }

    // 3. Update visible Sun disc + warm atmospheric corona, night sky dome, stars & Moon
    computeSunDirection(s.sunElevationDeg, s.sunAzimuthDeg, this.sunDirScratch);

    const showSun = s.sunOpacity > 0.008;
    this.sunDiscSprite.visible = showSun;
    this.sunHaloSprite.visible = showSun;
    if (showSun) {
      // Subtle atmospheric horizon magnification: low sunrise/sunset sun looks slightly larger & warmer!
      const lowSunFactor = Math.max(0, Math.min(1, 1 - s.sunElevationDeg / 24));
      const discScale = 390 + lowSunFactor * 130;
      const haloScale = 1220 + lowSunFactor * 540;
      this.sunDiscSprite.position.copy(this.sunDirScratch).multiplyScalar(3650);
      this.sunDiscSprite.scale.set(discScale, discScale, 1);
      this.sunDiscMat.color.setRGB(s.sunDiscColor.r, s.sunDiscColor.g, s.sunDiscColor.b);
      this.sunDiscMat.opacity = s.sunOpacity;

      this.sunHaloSprite.position.copy(this.sunDirScratch).multiplyScalar(3680);
      this.sunHaloSprite.scale.set(haloScale, haloScale, 1);
      this.sunHaloMat.color.setRGB(
        Math.min(1, s.sunDiscColor.r * 1.05),
        s.sunDiscColor.g * (0.95 - lowSunFactor * 0.12),
        s.sunDiscColor.b * (0.9 - lowSunFactor * 0.25)
      );
      this.sunHaloMat.opacity = s.sunOpacity * (0.58 + lowSunFactor * 0.34);
    }

    const showNightDome = s.nightSkyOpacity > 0.005 || s.twilightGlowStrength > 0.08;
    this.nightDomeMesh.visible = showNightDome;
    if (showNightDome) {
      this.nightDomeMat.uniforms.uOpacity.value = Math.max(
        s.nightSkyOpacity,
        s.twilightGlowStrength * 0.24
      );
      (this.nightDomeMat.uniforms.uHorizonColor.value as THREE.Color).setRGB(
        s.fogColor.r * 1.15,
        s.fogColor.g * 1.18,
        s.fogColor.b * 1.28
      );
      (this.nightDomeMat.uniforms.uTwilightGlowColor.value as THREE.Color).setRGB(
        s.twilightGlowColor.r,
        s.twilightGlowColor.g,
        s.twilightGlowColor.b
      );
      this.nightDomeMat.uniforms.uTwilightGlowStrength.value = s.twilightGlowStrength;
      (this.nightDomeMat.uniforms.uSunDir.value as THREE.Vector3).copy(this.sunDirScratch);
    }

    const showStars = s.starOpacity > 0.005;
    this.starsPoints.visible = showStars;
    if (showStars) {
      this.starsMat.opacity = s.starOpacity;
    }

    const showMoon = s.moonOpacity > 0.01;
    this.moonSprite.visible = showMoon;
    if (showMoon) {
      computeSunDirection(s.moonElevationDeg, s.moonAzimuthDeg, this.moonDirScratch);
      this.moonSprite.position.copy(this.moonDirScratch).multiplyScalar(3550);
      this.moonMat.opacity = s.moonOpacity;
    }

    // 4. Sync WaterSystem every frame with zero heap allocations
    computeSunDirection(
      s.isMoonActive ? s.moonElevationDeg : Math.max(2.0, s.sunElevationDeg),
      s.isMoonActive ? s.moonAzimuthDeg : s.sunAzimuthDeg,
      this.waterSunDirScratch
    );
    this.waterSunColorScratch.setRGB(s.keyLightColor.r, s.keyLightColor.g, s.keyLightColor.b);
    this.waterSkyColorScratch.setRGB(s.waterSkyColor.r, s.waterSkyColor.g, s.waterSkyColor.b);
    this.waterHorizonColorScratch.setRGB(
      s.waterHorizonColor.r,
      s.waterHorizonColor.g,
      s.waterHorizonColor.b
    );
    this.waterFogColorScratch.setRGB(s.fogColor.r, s.fogColor.g, s.fogColor.b);

    this.targets.waterSystem.syncEnvironment(
      this.waterSunDirScratch,
      this.waterSunColorScratch,
      this.waterSkyColorScratch,
      this.waterFogColorScratch,
      s.fogDensity,
      this.waterHorizonColorScratch,
      s.nightFactor
    );

    // 5. Drive staggered zero-PointLight night city illumination layers & vehicle headlights
    this.targets.cityBuilder.setWindowGlow(s.windowGlowFactor);
    this.targets.cityPropsBuilder.setNightLighting(s.streetLightFactor);
    this.targets.waterfrontBuilder.setLanternGlow(0.18 + s.streetLightFactor * 3.3);
    if (this.targets.vehicleManager) {
      this.targets.vehicleManager.setNightFactorAll(s.headlightFactor);
    } else {
      this.targets.playerCar?.setHeadlights(s.headlightFactor);
    }
    this.targets.trafficManager?.setNightFactor(s.headlightFactor);
    this.targets.trafficLightVisuals?.setNightFactor(s.nightFactor);
    this.targets.pedestrianManager?.setTimeOfDay(this.timeHours);
    this.targets.skidmarkSystem?.setNightFactor(s.nightFactor);
    this.targets.tireSmokeSystem?.setNightFactor(s.nightFactor);

    // 6. Keep Bloom strength & HDR threshold smoothly matched to time of day
    this.targets.postProcessing?.setBloomParams(s.bloomStrength, s.bloomThreshold, 0.34);
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    this.nightDomeGeo.dispose();
    this.nightDomeMat.dispose();
    this.starsGeo.dispose();
    this.starsMat.dispose();
    this.sunDiscTex?.dispose();
    this.sunDiscMat.dispose();
    this.sunHaloTex?.dispose();
    this.sunHaloMat.dispose();
    this.moonTex?.dispose();
    this.moonMat.dispose();

    this.root.clear();
    this.root.parent?.remove(this.root);
  }
}
