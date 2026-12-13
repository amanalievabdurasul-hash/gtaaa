import * as THREE from 'three';
import { Sky } from 'three/examples/jsm/objects/Sky.js';
import {
  ShadowSnapInput,
  ShadowSnapOutput,
  computeSunDirection,
  snapShadowCameraToTexelGrid,
} from './environmentMath';
import { HorizonMountains } from './HorizonMountains';

export interface EnvironmentSystemOptions {
  isMobile?: boolean;
  initialElevationDeg?: number;
  initialAzimuthDeg?: number;
}

export interface SkyAtmosphereParams {
  turbidity: number;
  rayleigh: number;
  mieCoefficient: number;
  mieDirectionalG: number;
}

export type EnvironmentIblPhase =
  | 'day'
  | 'afternoon'
  | 'golden'
  | 'sunset'
  | 'blue_hour'
  | 'night';

const DEFAULT_ELEVATION_DEG = 30;
const DEFAULT_AZIMUTH_DEG = 135;

const DEFAULT_ATMOSPHERE: SkyAtmosphereParams = {
  turbidity: 4.2,
  rayleigh: 2.15,
  mieCoefficient: 0.005,
  mieDirectionalG: 0.8,
};

/**
 * Classifies current atmosphere into 1 of 6 cached PMREM IBL phases so vehicle clearcoat
 * reflections accurately track midday azure, warm afternoon, amber golden hour, crimson-rose
 * sunset, cobalt blue hour, and deep midnight without synchronous frame hitches.
 */
export function classifyEnvironmentIblPhase(
  sunElevationDeg: number,
  nightSkyOpacity: number
): EnvironmentIblPhase {
  if (nightSkyOpacity >= 0.92) return 'night';
  if (nightSkyOpacity >= 0.45 || sunElevationDeg < -3.0) return 'blue_hour';
  if (sunElevationDeg < 7.5) return 'sunset';
  if (sunElevationDeg < 21.0) return 'golden';
  if (sunElevationDeg < 39.0) return 'afternoon';
  return 'day';
}

const CLOUD_DOME_VERTEX_SHADER = /* glsl */ `
varying vec3 vLocalDir;
void main() {
  vLocalDir = normalize(position);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

/**
 * Volumetric-look procedural FBM coastal cloud dome shader inspired by Red Clay Chase (SKY_FRAG):
 * - Projects view direction onto a curved cloud layer (d.xz / (d.y + 0.14))
 * - Computes 4-octave drifting FBM cumulus + thin high wispy cirrus
 * - Performs sun-directional self-shadowing (n - fbm(p + sunHoriz * offset))
 * - Adds silver-lining forward scattering & golden/rose sunset underlighting
 * - Zero textures, 1 Draw Call, smoothly dissolves into horizon fog.
 */
const CLOUD_DOME_FRAGMENT_SHADER = /* glsl */ `
uniform float uTime;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uFogColor;
uniform float uNightFactor;
uniform float uGoldenFactor;

varying vec3 vLocalDir;

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

float cloudFbm(vec2 p) {
  float v = 0.0;
  float a = 0.52;
  mat2 rot = mat2(0.80, 0.60, -0.60, 0.80);
  for (int i = 0; i < 4; i++) {
    v += a * vnoise(p);
    p = rot * p * 2.06 + vec2(17.1, 31.4);
    a *= 0.48;
  }
  return v;
}

void main() {
  vec3 dir = normalize(vLocalDir);
  if (dir.y < 0.012) discard;

  // Curved sky-plane projection (natural perspective compression toward horizon)
  vec2 proj = dir.xz / (dir.y + 0.16);
  vec2 wind = vec2(uTime * 0.014, uTime * 0.0055);
  vec2 p = proj * 0.36 + wind;

  float rawN = cloudFbm(p);
  float rawWisp = cloudFbm(proj * 0.72 - wind * 1.45 + vec2(4.2, -2.7));
  // Normalize 4-octave FBM from typical [0.30..0.72] band to crisp full [0..1] cumulus structure
  float n = clamp((rawN - 0.30) / 0.42, 0.0, 1.0);
  float wisp = clamp((rawWisp - 0.32) / 0.40, 0.0, 1.0);

  // Sculpted cumulus billow cores + lighter coastal wisps
  float cloudField = n * 0.78 + wisp * 0.30;
  float density = smoothstep(0.40, 0.74, cloudField);

  if (density < 0.005) discard;

  // Sun-directional self-shadowing across cloud tops/undersides (Red Clay Chase SKY_FRAG technique)
  vec3 sunDir = normalize(uSunDir);
  vec2 sunStep = normalize(sunDir.xz + vec2(1e-4, 0.0)) * 0.085;
  float rawTowardSun = cloudFbm(p + sunStep);
  float nTowardSun = clamp((rawTowardSun - 0.30) / 0.42, 0.0, 1.0);
  float selfShadow = clamp((n - nTowardSun) * 2.6 + 0.56, 0.0, 1.0);

  // Forward-scattering silver lining near the solar disc
  float sunAlign = max(dot(dir, sunDir), 0.0);
  float silverLining = pow(sunAlign, 5.0) * (1.0 - density * 0.38) * (1.0 - uNightFactor);

  // Day/Golden/Night cloud palette with rich warm-vs-cool volumetric separation
  vec3 dayTop = vec3(1.12, 1.11, 1.09);
  vec3 dayBase = mix(vec3(0.48, 0.58, 0.74), uFogColor * 0.85, 0.30);

  vec3 goldenTop = vec3(1.25, 0.80, 0.48);
  vec3 goldenBase = vec3(0.36, 0.24, 0.38);

  vec3 nightTop = vec3(0.24, 0.32, 0.48);
  vec3 nightBase = vec3(0.05, 0.08, 0.14);

  vec3 litTop = mix(dayTop, goldenTop, uGoldenFactor);
  vec3 litBase = mix(dayBase, goldenBase, uGoldenFactor);
  litTop = mix(litTop, nightTop, uNightFactor);
  litBase = mix(litBase, nightBase, uNightFactor);

  // Modulate slightly by live key sun color so dawn/noon/dusk always match scene lighting
  litTop *= mix(vec3(1.0), clamp(uSunColor * 1.18, 0.55, 1.32), (1.0 - uNightFactor) * 0.48);

  vec3 cloudCol = mix(litBase, litTop, selfShadow);
  cloudCol += uSunColor * silverLining * (0.55 + uGoldenFactor * 0.95);

  // Aerial perspective fade near the horizon so clouds dissolve softly above mountains & ocean
  float horizFade = smoothstep(0.015, 0.16, dir.y);
  float zenithSoft = 1.0 - smoothstep(0.86, 1.0, dir.y) * 0.08;
  float alpha = density * horizFade * zenithSoft * mix(0.92, 0.38, uNightFactor);

  // Softly blend only the lowest horizon cloud band toward live fog hue
  cloudCol = mix(uFogColor, cloudCol, smoothstep(0.02, 0.18, dir.y));

  gl_FragColor = vec4(cloudCol, clamp(alpha, 0.0, 0.94));
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

/**
 * Owns the entire atmospheric & lighting pipeline for the open-world city:
 * - Physical atmospheric Sky shader (THREE.Sky, 4500m dome)
 * - Horizon-matched atmospheric fog for aerial perspective across the 1000x1000m map
 * - Zero-stutter 4-phase cached PMREM Image-Based Lighting (IBL) generated lazily from the physical Sky
 * - Dynamic camera-following DirectionalLight sun/moon with strict texel-snapped shadow frustum & angle hysteresis
 * - Warm/cool HemisphereLight + subtle cool sky bounce fill
 * - Cross-platform shadow profiles (2048px / 130m desktop; 1024px / 85m mobile)
 * - Zero heap allocations inside update(focusPosition)
 */
export class EnvironmentSystem {
  public readonly root = new THREE.Group();
  public readonly sky: Sky;
  public readonly sunLight: THREE.DirectionalLight;
  public readonly hemiLight: THREE.HemisphereLight;
  public readonly fillLight: THREE.DirectionalLight;
  public readonly fog: THREE.FogExp2;

  public shadowMapSize: number;
  public shadowExtent: number;
  private fogDensityScale = 1.0;
  private baseFogDensity = 0.00072;

  private readonly scene: THREE.Scene;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly pmremGenerator: THREE.PMREMGenerator;
  private readonly skyEnvScene: THREE.Scene;
  private readonly envSky: Sky;
  private readonly envPhaseCache = new Map<EnvironmentIblPhase, THREE.WebGLRenderTarget>();
  private currentIblPhase: EnvironmentIblPhase | null = null;
  private readonly cloudDomeGeo: THREE.SphereGeometry;
  private readonly cloudDomeMat: THREE.ShaderMaterial;
  private readonly cloudDomeMesh: THREE.Mesh;
  public readonly horizonMountains: HorizonMountains;
  private cloudElapsedSec = 0;

  private readonly skySunDirection = new THREE.Vector3();
  private readonly sunDirection = new THREE.Vector3();
  private readonly lastShadowSunDir = new THREE.Vector3(0, 1, 0);
  private readonly sunDistance = 260;
  private targetEnvironmentIntensity = 0.34;
  private readonly envNightBackdrop = new THREE.Color(0x0c172b);

  private elevationDeg = DEFAULT_ELEVATION_DEG;
  private azimuthDeg = DEFAULT_AZIMUTH_DEG;
  private lastNightSkyOpacity = 0;

  // Pre-allocated zero-GC scratch structures for per-frame shadow following
  private readonly snapInput: ShadowSnapInput = {
    focusX: 0,
    focusY: 0,
    focusZ: 0,
    sunDirX: 0,
    sunDirY: 1,
    sunDirZ: 0,
    shadowExtent: 130,
    shadowMapSize: 2048,
    sunDistance: 260,
  };
  private readonly snapOutput: ShadowSnapOutput = {
    targetX: 0,
    targetY: 0,
    targetZ: 0,
    lightX: 0,
    lightY: 260,
    lightZ: 0,
    texelSize: 0.125,
  };
  private readonly lastFocus = new THREE.Vector3(0, 0, 0);
  private shadowSunDirty = true;
  private disposed = false;

  constructor(
    scene: THREE.Scene,
    renderer: THREE.WebGLRenderer,
    options: EnvironmentSystemOptions = {}
  ) {
    this.root.name = 'CityEnvironmentRoot';
    this.scene = scene;
    this.renderer = renderer;

    const isMobile = options.isMobile ?? false;
    this.shadowMapSize = isMobile ? 1024 : 2048;
    this.shadowExtent = isMobile ? 85 : 130;
    this.snapInput.shadowExtent = this.shadowExtent;
    this.snapInput.shadowMapSize = this.shadowMapSize;
    this.snapInput.sunDistance = this.sunDistance;

    // Physically calibrated ACES Filmic exposure for Three.js HDR Sky + Sky IBL
    this.renderer.toneMappingExposure = 0.54;

    // 1. Physical Sky dome (4500m radius) with hue-preserving HDR soft-shoulder cap
    // Keep Sky.js raymarched volumetric clouds disabled (cloudCoverage=0) for consistent high FPS;
    // clouds are rendered by our ultra-lightweight procedural drifting cloud dome below.
    this.sky = new Sky();
    this.sky.name = 'PhysicalSkyDome';
    this.sky.scale.setScalar(4500);
    this.sky.material.uniforms['showSunDisc'].value = 1;
    this.sky.material.uniforms['cloudCoverage'].value = 0;
    this.patchSkyMaterialForBloom(this.sky);
    this.applyAtmosphereParams(this.sky, DEFAULT_ATMOSPHERE);
    this.root.add(this.sky);

    // 1-Draw-Call volumetric-look FBM self-shadowed coastal cloud dome (0 textures)
    this.cloudDomeGeo = new THREE.SphereGeometry(4260, 28, 14, 0, Math.PI * 2, 0, Math.PI * 0.49);
    this.cloudDomeMat = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uSunDir: { value: new THREE.Vector3(0.45, 0.52, -0.72).normalize() },
        uSunColor: { value: new THREE.Color(0xfff0d4) },
        uFogColor: { value: new THREE.Color(0xb2cbe3) },
        uNightFactor: { value: 0 },
        uGoldenFactor: { value: 0 },
      },
      vertexShader: CLOUD_DOME_VERTEX_SHADER,
      fragmentShader: CLOUD_DOME_FRAGMENT_SHADER,
      transparent: true,
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
    });
    this.cloudDomeMesh = new THREE.Mesh(this.cloudDomeGeo, this.cloudDomeMat);
    this.cloudDomeMesh.name = 'VolumetricCloudDome';
    this.cloudDomeMesh.frustumCulled = false;
    this.cloudDomeMesh.renderOrder = -3;
    this.root.add(this.cloudDomeMesh);

    // 1-Draw-Call distant California coastal basin mountain silhouette (open Southern ocean arc)
    this.horizonMountains = new HorizonMountains();
    this.root.add(this.horizonMountains.mesh);

    // Dedicated lightweight scene with mirrored Sky solely for PMREM IBL cubemap baking
    this.skyEnvScene = new THREE.Scene();
    this.envSky = new Sky();
    this.envSky.scale.setScalar(4500);
    this.envSky.material.uniforms['showSunDisc'].value = 0;
    this.envSky.material.uniforms['cloudCoverage'].value = 0;
    this.applyAtmosphereParams(this.envSky, DEFAULT_ATMOSPHERE);
    this.skyEnvScene.add(this.envSky);

    this.pmremGenerator = new THREE.PMREMGenerator(this.renderer);
    this.pmremGenerator.compileCubemapShader();

    // 2. Horizon-matched atmospheric fog for aerial perspective across 1000x1000m
    this.fog = new THREE.FogExp2(0xb2cbe3, 0.00072);
    this.scene.fog = this.fog;
    this.scene.background = null;

    // 3. Hemisphere light (coastal sky blue above + warm asphalt/concrete bounce below)
    this.hemiLight = new THREE.HemisphereLight(0x82bcf5, 0x6b5d4e, 0.62);
    this.hemiLight.position.set(0, 220, 0);
    this.root.add(this.hemiLight);

    // 4. Main warm solar / cool lunar DirectionalLight with dynamic texel-snapped shadows
    this.sunLight = new THREE.DirectionalLight(0xfff0d4, 3.25);
    this.sunLight.castShadow = true;
    this.sunLight.shadow.mapSize.width = this.shadowMapSize;
    this.sunLight.shadow.mapSize.height = this.shadowMapSize;
    this.sunLight.shadow.camera.near = 20;
    this.sunLight.shadow.camera.far = 640;
    this.sunLight.shadow.camera.left = -this.shadowExtent;
    this.sunLight.shadow.camera.right = this.shadowExtent;
    this.sunLight.shadow.camera.top = this.shadowExtent;
    this.sunLight.shadow.camera.bottom = -this.shadowExtent;
    this.sunLight.shadow.bias = isMobile ? -0.00055 : -0.00042;
    this.sunLight.shadow.normalBias = isMobile ? 0.065 : 0.048;
    this.sunLight.shadow.radius = isMobile ? 1.6 : 2.1;
    this.sunLight.shadow.camera.updateProjectionMatrix();

    this.root.add(this.sunLight);
    this.root.add(this.sunLight.target);

    // 5. Subtle cool sky fill opposite the sun (no shadows) so shaded walls stay sculptural
    this.fillLight = new THREE.DirectionalLight(0x9bc4f0, 0.24);
    this.root.add(this.fillLight);

    this.scene.add(this.root);

    // Apply initial sunny afternoon sun angle & generate initial cached IBL environment map
    this.setSunPosition(
      options.initialElevationDeg ?? DEFAULT_ELEVATION_DEG,
      options.initialAzimuthDeg ?? DEFAULT_AZIMUTH_DEG,
      true
    );
  }

  private patchSkyMaterialForBloom(targetSky: Sky): void {
    const mat = targetSky.material;
    const anchor = 'gl_FragColor = vec4( texColor, 1.0 );';
    if (!mat.fragmentShader.includes(anchor)) return;
    mat.fragmentShader = mat.fragmentShader.replace(
      anchor,
      /* glsl */ `
      float skyMaxC = max(max(texColor.r, texColor.g), texColor.b);
      if (skyMaxC > 1.15) {
        float excess = skyMaxC - 1.15;
        float compressed = 1.15 + excess / (1.0 + excess * 0.92);
        texColor *= min(compressed, 2.22) / skyMaxC;
      }
      gl_FragColor = vec4( texColor, 1.0 );`
    );
    mat.needsUpdate = true;
  }

  private applyAtmosphereParams(targetSky: Sky, params: SkyAtmosphereParams): void {
    const uniforms = targetSky.material.uniforms;
    uniforms['turbidity'].value = params.turbidity;
    uniforms['rayleigh'].value = params.rayleigh;
    uniforms['mieCoefficient'].value = params.mieCoefficient;
    uniforms['mieDirectionalG'].value = params.mieDirectionalG;
  }

  public setSunPosition(
    elevationDeg: number,
    azimuthDeg: number,
    refreshIBL = false
  ): void {
    if (this.disposed) return;

    this.elevationDeg = elevationDeg;
    this.azimuthDeg = azimuthDeg;

    computeSunDirection(elevationDeg, azimuthDeg, this.sunDirection);

    // Three.js Sky shader computes vSunfade = 1 - clamp(1 - exp(sunPosition.y / 450000), 0, 1);
    // scaling the unit vector by 450000 restores authentic Preetham sunset/twilight scattering!
    this.sky.material.uniforms['sunPosition'].value.copy(this.sunDirection).multiplyScalar(450000);
    this.envSky.material.uniforms['sunPosition'].value.copy(this.sunDirection).multiplyScalar(450000);

    this.fillLight.position.set(
      -this.sunDirection.x * 200,
      Math.max(80, this.sunDirection.y * 160),
      -this.sunDirection.z * 200
    );

    this.snapInput.sunDirX = this.sunDirection.x;
    this.snapInput.sunDirY = this.sunDirection.y;
    this.snapInput.sunDirZ = this.sunDirection.z;
    this.lastShadowSunDir.copy(this.sunDirection);
    this.shadowSunDirty = true;
    this.update(this.lastFocus);

    if (refreshIBL) {
      this.updateEnvironmentMap();
    }
  }

  /**
   * Applies full dynamic Day/Night atmosphere state with ZERO heap allocations and
   * angle-hysteresis shadow updates so shadow edges stay razor-stable during slow time flow.
   */
  public applyDynamicAtmosphere(params: {
    sunElevationDeg: number;
    sunAzimuthDeg: number;
    keyLightElevationDeg: number;
    keyLightAzimuthDeg: number;
    keyLightR: number;
    keyLightG: number;
    keyLightB: number;
    keyLightIntensity: number;
    hemiSkyR: number;
    hemiSkyG: number;
    hemiSkyB: number;
    hemiGroundR: number;
    hemiGroundG: number;
    hemiGroundB: number;
    hemiIntensity: number;
    fillR: number;
    fillG: number;
    fillB: number;
    fillIntensity: number;
    fogR: number;
    fogG: number;
    fogB: number;
    fogDensity: number;
    skyTurbidity: number;
    skyRayleigh: number;
    skyMieCoefficient: number;
    skyMieDirectionalG: number;
    exposure: number;
    environmentIntensity: number;
    nightSkyOpacity: number;
  }): void {
    if (this.disposed) return;

    this.elevationDeg = params.sunElevationDeg;
    this.azimuthDeg = params.sunAzimuthDeg;
    this.lastNightSkyOpacity = params.nightSkyOpacity;

    // 1. Update physical Sky dome & IBL mirror Sky with true solar elevation/azimuth (450km Preetham scale)
    computeSunDirection(params.sunElevationDeg, params.sunAzimuthDeg, this.skySunDirection);
    const skyU = this.sky.material.uniforms;
    skyU['sunPosition'].value.copy(this.skySunDirection).multiplyScalar(450000);
    skyU['turbidity'].value = params.skyTurbidity;
    skyU['rayleigh'].value = params.skyRayleigh;
    skyU['mieCoefficient'].value = params.skyMieCoefficient;
    skyU['mieDirectionalG'].value = params.skyMieDirectionalG;

    const envU = this.envSky.material.uniforms;
    envU['sunPosition'].value.copy(this.skySunDirection).multiplyScalar(450000);
    envU['turbidity'].value = params.skyTurbidity;
    envU['rayleigh'].value = params.skyRayleigh;
    envU['mieCoefficient'].value = params.skyMieCoefficient;
    envU['mieDirectionalG'].value = params.skyMieDirectionalG;

    this.envSky.visible = params.nightSkyOpacity < 0.72;
    this.envNightBackdrop.setRGB(params.fogR, params.fogG, params.fogB);
    this.skyEnvScene.background = this.envNightBackdrop;

    // 2. Update active key DirectionalLight (Sun by day, Moon by night) smoothly with tiny hysteresis
    computeSunDirection(
      params.keyLightElevationDeg,
      params.keyLightAzimuthDeg,
      this.sunDirection
    );
    this.sunLight.color.setRGB(params.keyLightR, params.keyLightG, params.keyLightB);
    this.sunLight.intensity = params.keyLightIntensity;

    // Continuous smooth shadow tracking (~0.03 deg step keeps shadows gliding smoothly without stepping)
    if (this.sunDirection.dot(this.lastShadowSunDir) < 0.99999985) {
      this.lastShadowSunDir.copy(this.sunDirection);
      this.snapInput.sunDirX = this.sunDirection.x;
      this.snapInput.sunDirY = this.sunDirection.y;
      this.snapInput.sunDirZ = this.sunDirection.z;
      this.shadowSunDirty = true;
      this.update(this.lastFocus);
    }

    // 3. Update hemisphere, opposite cool fill, atmospheric fog, exposure & IBL intensity
    this.hemiLight.color.setRGB(params.hemiSkyR, params.hemiSkyG, params.hemiSkyB);
    this.hemiLight.groundColor.setRGB(
      params.hemiGroundR,
      params.hemiGroundG,
      params.hemiGroundB
    );
    this.hemiLight.intensity = params.hemiIntensity;

    this.fillLight.color.setRGB(params.fillR, params.fillG, params.fillB);
    this.fillLight.intensity = params.fillIntensity;
    this.fillLight.position.set(
      -this.sunDirection.x * 200,
      Math.max(80, this.sunDirection.y * 160),
      -this.sunDirection.z * 200
    );

    this.fog.color.setRGB(params.fogR, params.fogG, params.fogB);
    this.baseFogDensity = params.fogDensity;
    this.fog.density = params.fogDensity * this.fogDensityScale;

    this.renderer.toneMappingExposure = params.exposure;
    this.targetEnvironmentIntensity = params.environmentIntensity;
    this.scene.environmentIntensity = params.environmentIntensity;

    // 4. Sync volumetric self-shadowed cloud shader & distant coastal horizon mountains (0 GC)
    const nightAmt = Math.max(0, Math.min(1, params.nightSkyOpacity));
    const goldenAmt =
      params.sunElevationDeg > -4 && params.sunElevationDeg < 22
        ? Math.max(0, 1 - Math.abs(params.sunElevationDeg - 7) / 16) * (1 - nightAmt * 0.8)
        : 0;
    const cU = this.cloudDomeMat.uniforms;
    (cU.uSunDir.value as THREE.Vector3).copy(this.skySunDirection);
    (cU.uSunColor.value as THREE.Color).setRGB(
      params.keyLightR,
      params.keyLightG,
      params.keyLightB
    );
    (cU.uFogColor.value as THREE.Color).setRGB(params.fogR, params.fogG, params.fogB);
    cU.uNightFactor.value = nightAmt;
    cU.uGoldenFactor.value = goldenAmt;

    this.horizonMountains.syncEnvironment(
      this.skySunDirection,
      this.sunLight.color,
      this.fog.color,
      nightAmt
    );
  }

  /**
   * Updates the scene's PMREM IBL cubemap from the current atmospheric sky/backdrop.
   * When `forceRebake` is true (every ~0.65 game hours or on preset settle), bakes a fresh
   * cubemap matching the exact current sky tint (e.g. rose sunset vs golden hour vs blue hour)
   * and caches it for instant 0.00 ms swaps during smooth slider scrubs and glides!
   */
  public updateEnvironmentMap(forceRebake = false): void {
    if (this.disposed) return;

    const phase = classifyEnvironmentIblPhase(this.elevationDeg, this.lastNightSkyOpacity);
    let target = this.envPhaseCache.get(phase);

    if (!target || forceRebake) {
      if (target) {
        target.dispose();
      }
      target = this.pmremGenerator.fromScene(this.skyEnvScene, 0.02);
      this.envPhaseCache.set(phase, target);
    }

    if (this.currentIblPhase !== phase || forceRebake || this.scene.environment !== target.texture) {
      this.currentIblPhase = phase;
      this.scene.environment = target.texture;
    }
    this.scene.environmentIntensity = this.targetEnvironmentIntensity;
  }

  public advanceClouds(dt: number): void {
    if (this.disposed || dt <= 0) return;
    this.cloudElapsedSec += dt;
    this.cloudDomeMat.uniforms.uTime.value = this.cloudElapsedSec;
  }

  public update(focusPosition: THREE.Vector3): void {
    if (this.disposed) return;

    // Keep physical Sky & drifting clouds centered horizontally on focus so the horizon never shifts
    this.sky.position.set(focusPosition.x, 0, focusPosition.z);
    this.cloudDomeMesh.position.set(focusPosition.x, 0, focusPosition.z);

    if (!this.shadowSunDirty && focusPosition.distanceToSquared(this.lastFocus) < 0.0016) {
      return;
    }

    this.shadowSunDirty = false;
    this.lastFocus.copy(focusPosition);

    this.snapInput.focusX = focusPosition.x;
    this.snapInput.focusY = focusPosition.y;
    this.snapInput.focusZ = focusPosition.z;

    const snapped = snapShadowCameraToTexelGrid(this.snapInput, this.snapOutput);

    this.sunLight.target.position.set(snapped.targetX, snapped.targetY, snapped.targetZ);
    this.sunLight.position.set(snapped.lightX, snapped.lightY, snapped.lightZ);
    this.sunLight.target.updateMatrixWorld();
  }

  public getLastFocus(out: THREE.Vector3): THREE.Vector3 {
    return out.copy(this.lastFocus);
  }

  public getSunAngles(): { elevationDeg: number; azimuthDeg: number } {
    return { elevationDeg: this.elevationDeg, azimuthDeg: this.azimuthDeg };
  }

  public getSunDirection(out: THREE.Vector3): THREE.Vector3 {
    return out.copy(this.sunDirection);
  }

  /**
   * Step 29: Live graphics preset shadow switching with clean WebGL shadowMap disposal
   * so switching Off / Medium (1024px) / High (2048px) never leaks GPU memory or causes artifacts.
   */
  public setShadowQuality(
    quality: 'off' | 'medium' | 'high',
    isSoftwareGl = false
  ): void {
    if (this.disposed) return;

    const effectiveQuality = isSoftwareGl && quality !== 'off' ? 'off' : quality;

    if (effectiveQuality === 'off') {
      this.sunLight.castShadow = false;
      this.renderer.shadowMap.enabled = false;
      if (this.sunLight.shadow.map) {
        this.sunLight.shadow.map.dispose();
        this.sunLight.shadow.map = null;
      }
      this.renderer.shadowMap.needsUpdate = true;
      return;
    }

    const nextMapSize = effectiveQuality === 'high' ? 2048 : 1024;
    const nextExtent = effectiveQuality === 'high' ? 130 : 85;
    const sizeChanged = this.shadowMapSize !== nextMapSize || this.shadowExtent !== nextExtent;

    this.shadowMapSize = nextMapSize;
    this.shadowExtent = nextExtent;
    this.snapInput.shadowMapSize = nextMapSize;
    this.snapInput.shadowExtent = nextExtent;

    if (sizeChanged && this.sunLight.shadow.map) {
      this.sunLight.shadow.map.dispose();
      this.sunLight.shadow.map = null;
    }

    this.sunLight.shadow.mapSize.set(nextMapSize, nextMapSize);
    this.sunLight.shadow.camera.left = -nextExtent;
    this.sunLight.shadow.camera.right = nextExtent;
    this.sunLight.shadow.camera.top = nextExtent;
    this.sunLight.shadow.camera.bottom = -nextExtent;
    this.sunLight.shadow.bias = effectiveQuality === 'high' ? -0.00042 : -0.00055;
    this.sunLight.shadow.normalBias = effectiveQuality === 'high' ? 0.048 : 0.065;
    this.sunLight.shadow.radius = effectiveQuality === 'high' ? 2.1 : 1.6;
    this.sunLight.shadow.camera.updateProjectionMatrix();

    this.renderer.shadowMap.enabled = true;
    this.sunLight.castShadow = true;
    this.shadowSunDirty = true;
    this.renderer.shadowMap.needsUpdate = true;
  }

  /**
   * Step 29: Dynamically adjusts aerial fog visibility distance (420m Low / 680m Medium / 980m High).
   */
  public setFogDistanceMeters(fogDistanceMeters: number): void {
    if (this.disposed) return;
    const clamped = Math.max(260, Math.min(1600, fogDistanceMeters));
    this.fogDensityScale = 680 / clamped;
    this.fog.density = this.baseFogDensity * this.fogDensityScale;
  }

  /**
   * Toggles un-fogged sky & cloud domes (used when the camera is submerged underwater
   * so no pale sky horizon strip bleeds through the underwater turquoise fog).
   */
  public setSkyVisible(visible: boolean): void {
    if (this.disposed) return;
    this.sky.visible = visible;
    this.cloudDomeMesh.visible = visible;
    this.horizonMountains.setVisible(visible);
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    this.scene.environment = null;
    this.scene.fog = null;

    for (const target of this.envPhaseCache.values()) {
      target.dispose();
    }
    this.envPhaseCache.clear();
    this.currentIblPhase = null;

    this.pmremGenerator.dispose();

    this.sky.geometry.dispose();
    (this.sky.material as THREE.Material).dispose();
    this.cloudDomeGeo.dispose();
    this.cloudDomeMat.dispose();
    this.horizonMountains.dispose();
    this.envSky.geometry.dispose();
    (this.envSky.material as THREE.Material).dispose();

    this.skyEnvScene.clear();
    this.root.clear();
    this.scene.remove(this.root);
  }
}
