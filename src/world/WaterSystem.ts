import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { CityData } from './CityLayout';
import {
  OCEAN_SEABED_MAX_DEPTH_Y,
  OCEAN_SLOPE_DISTANCE,
  OCEAN_WAVE_AMP,
  OCEAN_WAVE_FREQ,
  POND_MAX_DEPTH,
  POND_RIM_ELEVATION,
  POND_WATER_LEVEL,
  POND_WAVE_AMP,
  POND_WAVE_FREQ,
  WATER_LEVEL,
  type WaterBoundsConfig,
  type WaterQueryResult,
  computeOceanWaveOffset,
  computePondWaveOffset,
  computeSeabedHeightAt,
  computeWaterSurfaceHeightAt,
  createWaterBoundsConfig,
  isInsideParkPond,
  isWaterAreaAt,
  queryWaterAt,
} from './waterMath';

export { WATER_LEVEL, POND_WATER_LEVEL };
export type { WaterBoundsConfig, WaterQueryResult };

export interface WaterSystemOptions {
  isMobile?: boolean;
}

/**
 * Cross-platform WebGL2/Mobile-safe GLSL Water Surface Shader:
 * - Zero planar reflection passes (strictly 1 Draw Call for entire ocean + horizon wings!)
 * - Real 3-layer multi-directional swell matching waterMath.ts (attenuated cleanly at shoreline)
 * - Depth-based turquoise transparency -> tropical emerald -> deep oceanic sapphire
 * - Animated shoreline surf foam where waterDepth < 0.78m
 * - Analytic wave normals + micro-ripple detail + Schlick Fresnel + solar/lunar glint trail
 * - DoubleSide Snell's-window underwater ceiling view when camera dives below WATER_LEVEL!
 */
const WATER_VERTEX_SHADER = /* glsl */ `
precision highp float;

uniform float uTime;
uniform float uWaveAmp;
uniform float uWaveFreq;
uniform float uShoreZ;
uniform float uIsPond;

varying vec3 vWorldPos;
varying float vWaveHeight;

void main() {
  vec4 worldPosition = modelMatrix * vec4(position, 1.0);
  float wave = 0.0;

  if (uIsPond > 0.5) {
    float w1 = sin(worldPosition.x * 0.16 * uWaveFreq + worldPosition.z * 0.21 * uWaveFreq + uTime * 1.05);
    float w2 = sin(worldPosition.x * -0.19 * uWaveFreq + worldPosition.z * 0.14 * uWaveFreq + uTime * 0.78);
    wave = (w1 * 0.6 + w2 * 0.4) * uWaveAmp;
  } else {
    float shoreDist = worldPosition.z - uShoreZ;
    float shoreFade = smoothstep(0.0, 14.0, shoreDist);
    float w1 = sin(worldPosition.x * 0.048 * uWaveFreq + worldPosition.z * 0.082 * uWaveFreq + uTime * 1.18);
    float w2 = sin(worldPosition.x * -0.062 * uWaveFreq + worldPosition.z * 0.054 * uWaveFreq + uTime * 0.88);
    float w3 = sin(worldPosition.x * 0.115 * uWaveFreq - worldPosition.z * 0.095 * uWaveFreq + uTime * 1.62);
    wave = (w1 * 0.52 + w2 * 0.33 + w3 * 0.15) * uWaveAmp * shoreFade;
  }

  worldPosition.y += wave;
  vWorldPos = worldPosition.xyz;
  vWaveHeight = wave;

  gl_Position = projectionMatrix * viewMatrix * worldPosition;
}
`;

const WATER_FRAGMENT_SHADER = /* glsl */ `
precision highp float;

uniform float uTime;
uniform float uWaveScale;
uniform float uWaveSpeed;
uniform float uShoreZ;
uniform float uWaterLevel;
uniform float uSlopeDistance;
uniform float uMaxSeabedY;
uniform float uIsPond;
uniform vec4 uPondBounds; // minX, maxX, minZ, maxZ

uniform vec3 uSunDirection;
uniform vec3 uSunColor;
uniform vec3 uSkyColor;
uniform vec3 uHorizonColor;
uniform vec3 uShallowColor;
uniform vec3 uMidColor;
uniform vec3 uDeepColor;
uniform vec3 uFogColor;
uniform float uFogDensity;
uniform float uNightFactor;

varying vec3 vWorldPos;
varying float vWaveHeight;

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float valueNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

// Analytic 4-layer wave normal with camera-distance attenuation (crisp nearby, zero distant moire)
vec3 computeWaterNormal(vec2 p, float t, float scale, float camDist) {
  vec2 d1 = vec2(0.82, 0.57);
  vec2 d2 = vec2(-0.64, 0.77);
  vec2 d3 = vec2(0.28, -0.96);
  vec2 d4 = vec2(-0.91, -0.41);

  float p1 = dot(p, d1) * 0.26 + t * 1.24;
  float p2 = dot(p, d2) * 0.52 + t * 1.68;
  float p3 = dot(p, d3) * 0.98 - t * 2.25;
  float p4 = dot(p, d4) * 1.85 + t * 2.95;

  float highFade = 1.0 / (1.0 + camDist * 0.0085);
  float midFade = 1.0 / (1.0 + camDist * 0.0032);
  float lowFade = 1.0 / (1.0 + camDist * 0.0012);

  vec2 grad = vec2(0.0, 0.0);
  grad += d1 * cos(p1) * 0.085 * lowFade;
  grad += d2 * cos(p2) * 0.064 * midFade;
  grad += d3 * cos(p3) * 0.044 * highFade;
  grad += d4 * cos(p4) * 0.028 * highFade;
  grad *= scale;

  return normalize(vec3(-grad.x, 1.0, -grad.y));
}

void main() {
  float t = uTime * uWaveSpeed;
  vec3 toCam = cameraPosition - vWorldPos;
  float camDist = length(toCam);
  vec3 V = toCam / max(camDist, 0.0001);
  vec3 N = computeWaterNormal(vWorldPos.xz, t, uWaveScale, camDist);
  vec3 L = normalize(uSunDirection);

  // Exact analytical water depth matching waterMath.ts computeSeabedHeightAt
  float waterDepth = 0.0;
  float shoreDist = 0.0;
  if (uIsPond > 0.5) {
    float dx = min(vWorldPos.x - uPondBounds.x, uPondBounds.y - vWorldPos.x);
    float dz = min(vWorldPos.z - uPondBounds.z, uPondBounds.w - vWorldPos.z);
    shoreDist = max(0.0, min(dx, dz));
    float bowlT = smoothstep(0.0, 6.2, shoreDist);
    float seabedY = 0.14 + ((uWaterLevel - 2.2) - 0.14) * bowlT;
    waterDepth = max(0.0, (uWaterLevel + vWaveHeight) - seabedY);
  } else {
    shoreDist = vWorldPos.z - uShoreZ;
    if (shoreDist <= 0.0) {
      // Soft feather behind waterline where sloped sand rises above water surface
      float dryT = clamp(-shoreDist / 14.0, 0.0, 1.0);
      float eased = dryT * dryT * (2.2 - 1.2 * dryT);
      float seabedY = uWaterLevel + (-0.05 - uWaterLevel) * (1.0 - (1.0 - eased));
      waterDepth = max(0.0, (uWaterLevel + vWaveHeight) - seabedY);
    } else {
      float shelfT = clamp(shoreDist / max(1.0, uSlopeDistance), 0.0, 1.0);
      float seabedY = uWaterLevel + (uMaxSeabedY - uWaterLevel) * pow(shelfT, 1.16);
      waterDepth = max(0.0, (uWaterLevel + vWaveHeight) - seabedY);
    }
  }

  // Discard dry sand pixels cleanly so shoreline follows real waves seamlessly
  if (uIsPond < 0.5 && shoreDist < -1.8) {
    discard;
  }

  float dayLight = 1.0 - uNightFactor * 0.78;

  // Underwater underside view (Snell's window + glowing sunlit water ceiling from below!)
  if (!gl_FrontFacing) {
    vec3 Ndown = -N;
    float underDot = max(dot(Ndown, V), 0.0);
    float snellWindow = smoothstep(0.28, 0.78, underDot);
    vec3 skyTint = mix(uHorizonColor, uSkyColor, 0.55) * (1.25 * dayLight + 0.12);
    vec3 totalInternal = mix(uDeepColor * 0.9, uShallowColor * 0.55, 0.35) * (0.9 * dayLight + 0.14);
    vec3 underColor = mix(totalInternal, skyTint + uSunColor * 0.25 * max(L.y, 0.0), snellWindow * 0.85);
    float underSun = pow(max(dot(V, -L), 0.0), 18.0) * max(L.y, 0.0) * 1.4;
    underColor += uSunColor * underSun * snellWindow;

    float fogExp = uFogDensity * camDist;
    float fogFac = clamp(1.0 - exp(-fogExp * fogExp), 0.0, 1.0);
    underColor = mix(underColor, uFogColor, fogFac);

    gl_FragColor = vec4(underColor, mix(0.84, 0.42, snellWindow));
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
    return;
  }

  // 1. Depth Absorption: Vibrant Miami Turquoise Shallows -> Emerald -> Deep Oceanic Sapphire
  float shallowToMid = uIsPond > 0.5
    ? smoothstep(0.04, 0.75, waterDepth)
    : smoothstep(0.04, 1.45, waterDepth);
  float midToDeep = uIsPond > 0.5
    ? smoothstep(0.65, 2.05, waterDepth)
    : smoothstep(1.25, 5.0, waterDepth);
  vec3 waterBody = mix(uShallowColor, uMidColor, shallowToMid);
  waterBody = mix(waterBody, uDeepColor, midToDeep) * (1.34 * dayLight + 0.14);

  // Sunlit turquoise subsurface scattering in shallow surf & wave crests
  float sunWrap = max(dot(N, L) * 0.5 + 0.5, 0.0);
  float crestGlow = smoothstep(0.02, 0.15, vWaveHeight) * 0.32 + (1.0 - midToDeep) * 0.28;
  waterBody += uShallowColor * crestGlow * dayLight * sunWrap;

  // 2. Crisp Schlick Fresnel sky/horizon reflection (avoids milky haze washout at grazing angles)
  float NdotV = max(dot(N, V), 0.0);
  float fresnel = 0.03 + 0.97 * pow(1.0 - NdotV, 4.8);
  vec3 R = reflect(-V, N);
  float skyGrad = clamp(R.y * 1.45 + 0.28, 0.0, 1.0);
  vec3 reflHorizon = mix(uHorizonColor * (1.02 - uNightFactor * 0.35), uSkyColor * 0.95, 0.38);
  vec3 envRefl = mix(reflHorizon, uSkyColor * (1.16 - uNightFactor * 0.25), skyGrad);
  float maxRefl = uIsPond > 0.5 ? 0.48 : 0.62;
  vec3 color = mix(waterBody, envRefl, clamp(fresnel * 0.72, 0.0, maxRefl));

  // 3. Animated Shoreline Surf Foam (waterDepth < 0.85m) with crisp cellular seafoam lace
  float foamMask = 0.0;
  if (uIsPond < 0.5) {
    float nFoam = valueNoise(vWorldPos.xz * 0.48 + vec2(t * 0.24, -t * 0.52));
    float nFine = valueNoise(vWorldPos.xz * 1.85 - vec2(t * 0.36, t * 0.72));
    float foamNoise = nFoam * 0.58 + nFine * 0.42;

    float edgeZone = smoothstep(0.86, 0.02, waterDepth);
    float surfRoll = sin(shoreDist * 1.55 - t * 2.65 + nFoam * 3.1);
    float surfCrest = smoothstep(0.42, 0.92, surfRoll) * smoothstep(1.55, 0.08, waterDepth) * smoothstep(0.32, 0.74, foamNoise);
    float lipFoam = edgeZone * smoothstep(0.28, 0.64, foamNoise + edgeZone * 0.42);

    foamMask = clamp(max(lipFoam * 0.95, surfCrest * 0.88), 0.0, 0.96);
    vec3 dayFoam = mix(vec3(1.12, 1.24, 1.30), uSunColor * 1.22 + vec3(0.20), 0.36);
    vec3 nightFoam = mix(uFogColor * 1.2 + vec3(0.14, 0.18, 0.26), uSunColor * 0.5, 0.4);
    vec3 foamCol = mix(dayFoam, nightFoam, uNightFactor);
    color = mix(color, foamCol, foamMask * (1.0 - uNightFactor * 0.34));
  } else {
    float nRim = valueNoise(vWorldPos.xz * 1.4 + vec2(t * 0.18, -t * 0.16));
    float rimFoam = smoothstep(0.52, 0.0, shoreDist) * (0.22 + 0.22 * nRim);
    vec3 pondRim = mix(vec3(0.95, 1.16, 1.22), uFogColor * 1.25 + vec3(0.1), uNightFactor);
    color = mix(color, pondRim, rimFoam);
    foamMask = rimFoam;
  }

  // 4. Sparkling Solar & Lunar Specular Glint Path (100% synced to DayNightCycle)
  vec3 H = normalize(L + V);
  float NdotH = max(dot(N, H), 0.0);
  float sunVis = smoothstep(-0.04, 0.10, L.y);
  float specScale = mix(1.0, 0.52, uNightFactor);
  float broadSpec = pow(NdotH, 38.0) * 0.95 * specScale;
  float crispGlint = pow(NdotH, 240.0) * 4.8 * specScale;
  color += uSunColor * (broadSpec + crispGlint) * sunVis * (1.0 - foamMask * 0.65);

  // 5. Realistic Depth-Driven Transparency (crystal-clear caustics on shallows, rich deep water)
  float baseAlpha = uIsPond > 0.5
    ? mix(0.60, 0.92, smoothstep(0.05, 1.55, waterDepth))
    : mix(0.46, 0.96, smoothstep(0.05, 3.6, waterDepth));
  // Soft feather right at wet shoreline lip + opaque foam & grazing Fresnel reflection
  float shoreFeather = uIsPond > 0.5 ? 1.0 : smoothstep(-0.22, 0.62, shoreDist + vWaveHeight * 4.0);
  float alpha = clamp(max(baseAlpha, max(fresnel * 0.74, foamMask * 0.94)), 0.0, 0.97) * shoreFeather;

  // 6. Seamless Atmospheric Horizon Fog synced to scene.fog
  float fogExponent = uFogDensity * camDist;
  float fogFactor = clamp(1.0 - exp(-fogExponent * fogExponent), 0.0, 1.0);
  vec3 distantHaze = mix(
    uFogColor,
    uHorizonColor * (1.18 - uNightFactor * 0.3),
    smoothstep(700.0, 2400.0, camDist) * (0.62 - uNightFactor * 0.5)
  );
  color = mix(color, distantHaze, fogFactor);
  alpha = mix(alpha, 1.0, fogFactor * 0.85);

  gl_FragColor = vec4(color, alpha);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

/**
 * Custom lightweight Seabed & Underwater Caustics Shader (1 Draw Call for ocean seabed + pond basin):
 * Renders warm wet coastal sand sloping smoothly underwater with animated sunlit caustics ripples
 * that naturally attenuate with water depth and fade gracefully at night.
 */
const SEABED_VERTEX_SHADER = /* glsl */ `
precision highp float;

varying vec3 vWorldPos;
varying vec3 vWorldNormal;
varying vec2 vUv;

void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorldPos = wp.xyz;
  vWorldNormal = normalize(mat3(modelMatrix) * normal);
  vUv = uv;
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

const SEABED_FRAGMENT_SHADER = /* glsl */ `
precision highp float;

uniform float uTime;
uniform float uWaterLevel;
uniform float uPondWaterLevel;
uniform vec4 uPondBounds;
uniform vec3 uSunDirection;
uniform vec3 uSunColor;
uniform vec3 uFogColor;
uniform float uFogDensity;
uniform float uNightFactor;
uniform sampler2D uSandMap;

varying vec3 vWorldPos;
varying vec3 vWorldNormal;
varying vec2 vUv;

// Fast dual-layer interference caustics pattern (0 texture fetches, mobile-friendly)
float computeCaustics(vec2 p, float t) {
  vec2 a = p * 0.52 + vec2(t * 0.34, t * 0.22);
  vec2 b = p * 0.68 - vec2(t * 0.28, -t * 0.36);
  float c1 = sin(a.x + sin(a.y * 1.35 + t * 0.5)) * sin(a.y + cos(a.x * 1.25 - t * 0.45));
  float c2 = sin(b.x * 1.15 - cos(b.y + t * 0.6)) * sin(b.y * 1.2 + sin(b.x - t * 0.55));
  float net = abs(c1 + c2) * 0.5;
  return pow(clamp(1.0 - net, 0.0, 1.0), 3.4);
}

void main() {
  vec2 worldUv = vWorldPos.xz * 0.16;
  vec3 sandTex = texture2D(uSandMap, worldUv).rgb;

  bool inPond =
    vWorldPos.x >= uPondBounds.x - 0.5 &&
    vWorldPos.x <= uPondBounds.y + 0.5 &&
    vWorldPos.z >= uPondBounds.z - 0.5 &&
    vWorldPos.z <= uPondBounds.w + 0.5;

  float localWaterY = inPond ? uPondWaterLevel : uWaterLevel;
  float depth = max(0.0, localWaterY - vWorldPos.y);

  // Wet sand darkening right around the shoreline (from +0.25m above water down into the water)
  float wetness = smoothstep(0.28, -0.04, vWorldPos.y - localWaterY);
  vec3 drySand = sandTex * vec3(1.02, 0.98, 0.90);
  vec3 wetSand = sandTex * vec3(0.68, 0.63, 0.54);
  vec3 baseSand = mix(drySand, wetSand, wetness);

  // Rich turquoise underwater color absorption on the seabed itself as depth increases
  vec3 deepTint = inPond ? vec3(0.06, 0.32, 0.38) : vec3(0.04, 0.28, 0.42);
  float absorb = inPond ? smoothstep(0.0, 2.0, depth) : smoothstep(0.0, 4.6, depth);
  vec3 albedo = mix(baseSand, baseSand * 0.28 + deepTint * 0.62, absorb * 0.84);

  // Diffuse sun + cool hemisphere sky fill
  vec3 L = normalize(uSunDirection);
  vec3 N = normalize(vWorldNormal);
  float dayFactor = 1.0 - uNightFactor * 0.78;
  float ndl = max(dot(N, L), 0.0);
  vec3 lit = albedo * (vec3(0.32, 0.38, 0.44) * dayFactor + uSunColor * ndl * 0.95 * dayFactor + vec3(0.04, 0.06, 0.09));

  // Sunlit underwater caustics shimmering on shallow sand & pond floor
  float causticsMask = smoothstep(0.04, 0.32, depth) * smoothstep(6.2, 0.55, depth) * max(L.y, 0.0) * (1.0 - uNightFactor);
  if (causticsMask > 0.005) {
    float c = computeCaustics(vWorldPos.xz, uTime * 1.15);
    lit += uSunColor * vec3(0.58, 0.98, 1.0) * c * 0.74 * causticsMask;
  }

  // Atmospheric / underwater fog synced to scene.fog
  float camDist = length(cameraPosition - vWorldPos);
  float fogExp = uFogDensity * camDist;
  float fogFac = clamp(1.0 - exp(-fogExp * fogExp), 0.0, 1.0);
  vec3 finalCol = mix(lit, uFogColor, fogFac);

  gl_FragColor = vec4(finalCol, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

function createProceduralSandTexture(): THREE.CanvasTexture {
  if (typeof document === 'undefined') {
    const data = new Uint8Array([224, 206, 168, 255]);
    const fallback = new THREE.DataTexture(data, 1, 1);
    fallback.needsUpdate = true;
    return fallback as unknown as THREE.CanvasTexture;
  }
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.fillStyle = '#dfd0ad';
    ctx.fillRect(0, 0, size, size);

    // Subtle sandy seabed ripple bands + grain speckles
    let s = 424242;
    const rand = () => {
      s = (s * 1664525 + 1013904223) >>> 0;
      return s / 4294967296;
    };

    for (let y = 0; y < size; y += 2) {
      const ripple = Math.sin((y / size) * Math.PI * 10) * 8;
      const r = Math.round(218 + ripple);
      const g = Math.round(201 + ripple * 0.9);
      const b = Math.round(164 + ripple * 0.75);
      ctx.fillStyle = `rgba(${r},${g},${b},0.35)`;
      ctx.fillRect(0, y, size, 2);
    }

    for (let i = 0; i < 3600; i++) {
      const gx = rand() * size;
      const gy = rand() * size;
      const dark = rand() > 0.5;
      ctx.fillStyle = dark ? 'rgba(138, 118, 86, 0.22)' : 'rgba(252, 244, 224, 0.24)';
      ctx.fillRect(gx, gy, 2, 2);
    }
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function normalizeGeoForMerge(raw: THREE.BufferGeometry): THREE.BufferGeometry {
  const geo = raw.index ? raw.toNonIndexed() : raw;
  if (raw.index) raw.dispose();
  if (!geo.getAttribute('normal')) {
    geo.computeVertexNormals();
  }
  if (!geo.getAttribute('uv')) {
    const count = geo.getAttribute('position').count;
    geo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(count * 2), 2));
  }
  return geo;
}

/**
 * Builds the 1-draw-call Ocean Surface geometry combining:
 * - High-resolution playable nearshore & pier zone (96x96 desktop / 64x64 mobile) for silky 3D waves
 * - Seamless wide ocean horizon wings extending 1800m+ out to atmospheric horizon fog
 */
function buildCompositeOceanGeometry(bounds: WaterBoundsConfig, isMobile: boolean): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const nearMinX = -680;
  const nearMaxX = 680;
  const nearMinZ = bounds.waterLineZ - 3.5;
  const nearMaxZ = bounds.waterLineZ + 260;

  const segX = isMobile ? 64 : 96;
  const segZ = isMobile ? 56 : 88;
  const nearGeo = new THREE.PlaneGeometry(nearMaxX - nearMinX, nearMaxZ - nearMinZ, segX, segZ);
  nearGeo.rotateX(-Math.PI / 2);
  nearGeo.translate((nearMinX + nearMaxX) * 0.5, WATER_LEVEL, (nearMinZ + nearMaxZ) * 0.5);
  parts.push(normalizeGeoForMerge(nearGeo));

  // South open-ocean wing out to horizon (+2200m)
  const farSouthZ = nearMaxZ + 2200;
  const southGeo = new THREE.PlaneGeometry(5400, farSouthZ - nearMaxZ, 24, 18);
  southGeo.rotateX(-Math.PI / 2);
  southGeo.translate(0, WATER_LEVEL, (nearMaxZ + farSouthZ) * 0.5);
  parts.push(normalizeGeoForMerge(southGeo));

  // West & East coastal horizon wings flanking the playable nearshore band
  const wingW = 2020;
  const wingD = nearMaxZ - nearMinZ;
  const westGeo = new THREE.PlaneGeometry(wingW, wingD, 10, 12);
  westGeo.rotateX(-Math.PI / 2);
  westGeo.translate(nearMinX - wingW * 0.5, WATER_LEVEL, (nearMinZ + nearMaxZ) * 0.5);
  parts.push(normalizeGeoForMerge(westGeo));

  const eastGeo = new THREE.PlaneGeometry(wingW, wingD, 10, 12);
  eastGeo.rotateX(-Math.PI / 2);
  eastGeo.translate(nearMaxX + wingW * 0.5, WATER_LEVEL, (nearMinZ + nearMaxZ) * 0.5);
  parts.push(normalizeGeoForMerge(eastGeo));

  const merged = mergeGeometries(parts, false);
  for (const p of parts) p.dispose();
  if (!merged) {
    throw new Error('Failed to build composite ocean geometry');
  }
  merged.computeBoundingSphere();
  return merged;
}

/**
 * Builds the 1-draw-call merged sandy seabed (sloped coastal shelf + Central Park pond bowl)
 * matching computeSeabedHeightAt(x, z, bounds) vertex-for-vertex!
 */
function buildSeabedAndPondFloorGeometry(
  cityData: CityData,
  bounds: WaterBoundsConfig,
  isMobile: boolean
): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const { beachSand } = cityData.waterfront;

  // 1. Continuous sloped coastal beach-to-ocean seabed (from shoreSlopeStartZ down to -7.5m + deep apron)
  const seaMinX = beachSand.minX;
  const seaMaxX = beachSand.maxX;
  const seaMinZ = bounds.shoreSlopeStartZ;
  const seaMaxZ = bounds.waterLineZ + 240;
  const segX = isMobile ? 20 : 32;
  const segZ = isMobile ? 36 : 56;

  const oceanBed = new THREE.PlaneGeometry(seaMaxX - seaMinX, seaMaxZ - seaMinZ, segX, segZ);
  oceanBed.rotateX(-Math.PI / 2);
  oceanBed.translate((seaMinX + seaMaxX) * 0.5, 0, (seaMinZ + seaMaxZ) * 0.5);

  const posAttr = oceanBed.getAttribute('position');
  for (let i = 0; i < posAttr.count; i++) {
    const vx = posAttr.getX(i);
    const vz = posAttr.getZ(i);
    const vy = computeSeabedHeightAt(vx, vz, bounds);
    posAttr.setY(i, vy);
  }
  oceanBed.computeVertexNormals();
  parts.push(normalizeGeoForMerge(oceanBed));

  // 2. Central Park pond smooth sandy bowl (sits cleanly beneath pond water down to -1.96m)
  const pond = bounds.pond;
  const pad = 0.65; // tucks cleanly beneath stone pond coping rim
  const pondW = pond.maxX - pond.minX + pad * 2;
  const pondD = pond.maxZ - pond.minZ + pad * 2;
  const pondCx = (pond.minX + pond.maxX) * 0.5;
  const pondCz = (pond.minZ + pond.maxZ) * 0.5;

  const pondBed = new THREE.PlaneGeometry(pondW, pondD, 24, 24);
  pondBed.rotateX(-Math.PI / 2);
  pondBed.translate(pondCx, 0, pondCz);

  const pPos = pondBed.getAttribute('position');
  for (let i = 0; i < pPos.count; i++) {
    const vx = pPos.getX(i);
    const vz = pPos.getZ(i);
    const edgeDist = Math.min(vx - pond.minX, pond.maxX - vx, vz - pond.minZ, pond.maxZ - vz);
    const clampedEdge = Math.max(0, edgeDist);
    const t = Math.min(1, clampedEdge / 6.2);
    const bowlT = t * t * (3 - 2 * t);
    const vy = POND_RIM_ELEVATION + (POND_WATER_LEVEL - POND_MAX_DEPTH - POND_RIM_ELEVATION) * bowlT;
    pPos.setY(i, vy);
  }
  pondBed.computeVertexNormals();
  parts.push(normalizeGeoForMerge(pondBed));

  const merged = mergeGeometries(parts, false);
  for (const p of parts) p.dispose();
  if (!merged) {
    throw new Error('Failed to build seabed geometry');
  }
  merged.computeBoundingSphere();
  return merged;
}

/**
 * Upgraded GTA V / Miami-style Water System (strictly 3 Draw Calls total):
 * 1) Ocean Water Surface (high-res nearshore + horizon wings, DoubleSide, transparent depth gradient & foam)
 * 2) Central Park Pond Surface (DoubleSide, crystal-clear turquoise basin)
 * 3) Merged Sloped Sandy Seabed + Pond Basin with animated sunlit caustics
 *
 * Exports zero-allocation physics & gameplay query APIs:
 * getWaterLevel(), getWaveHeight(x, z, time), getSeabedHeight(x, z), getWaterDepth(x, z), isWaterArea(x, z).
 */
export class WaterSystem {
  public readonly root = new THREE.Group();
  public readonly bounds: WaterBoundsConfig;
  public readonly oceanMesh: THREE.Mesh;
  public readonly pondMesh: THREE.Mesh;
  public readonly seabedMesh: THREE.Mesh;

  private readonly oceanGeo: THREE.BufferGeometry;
  private readonly pondGeo: THREE.BufferGeometry;
  private readonly seabedGeo: THREE.BufferGeometry;
  private readonly oceanMat: THREE.ShaderMaterial;
  private readonly pondMat: THREE.ShaderMaterial;
  private readonly seabedMat: THREE.ShaderMaterial;
  private readonly sandTex: THREE.CanvasTexture;

  private elapsedSeconds = 0;
  private disposed = false;

  // Scratch struct for zero-GC single-value queries
  private readonly queryScratch: WaterQueryResult = {
    isWater: false,
    isPond: false,
    surfaceY: WATER_LEVEL,
    seabedY: -0.05,
    depth: 0,
  };

  constructor(scene: THREE.Scene, cityData: CityData, options: WaterSystemOptions = {}) {
    this.root.name = 'CityWaterSystemRoot';
    const isMobile = options.isMobile ?? false;
    this.bounds = createWaterBoundsConfig(cityData);

    // 1. Sloped Sandy Seabed + Central Park Pond Floor with Caustics (1 Draw Call)
    this.sandTex = createProceduralSandTexture();
    this.seabedGeo = buildSeabedAndPondFloorGeometry(cityData, this.bounds, isMobile);
    this.seabedMat = new THREE.ShaderMaterial({
      precision: 'highp',
      vertexShader: SEABED_VERTEX_SHADER,
      fragmentShader: SEABED_FRAGMENT_SHADER,
      uniforms: {
        uTime: { value: 0.0 },
        uWaterLevel: { value: WATER_LEVEL },
        uPondWaterLevel: { value: POND_WATER_LEVEL },
        uPondBounds: {
          value: new THREE.Vector4(
            this.bounds.pond.minX,
            this.bounds.pond.maxX,
            this.bounds.pond.minZ,
            this.bounds.pond.maxZ
          ),
        },
        uSunDirection: { value: new THREE.Vector3(0.612, 0.5, -0.612) },
        uSunColor: { value: new THREE.Color(0xfff0d4) },
        uFogColor: { value: new THREE.Color(0xb2cbe3) },
        uFogDensity: { value: 0.00072 },
        uNightFactor: { value: 0.0 },
        uSandMap: { value: this.sandTex },
      },
    });
    this.seabedMesh = new THREE.Mesh(this.seabedGeo, this.seabedMat);
    this.seabedMesh.name = 'SlopedSandySeabedAndPondFloor';
    this.seabedMesh.frustumCulled = false;
    this.seabedMesh.renderOrder = 1;
    this.root.add(this.seabedMesh);

    // 2. High-res Nearshore Ocean + Wide Horizon Wings (1 Draw Call, transparent DoubleSide)
    this.oceanGeo = buildCompositeOceanGeometry(this.bounds, isMobile);
    this.oceanMat = this.createWaterMaterial({
      waveAmp: OCEAN_WAVE_AMP,
      waveFreq: OCEAN_WAVE_FREQ,
      waveScale: 1.0,
      waveSpeed: 1.0,
      shoreZ: this.bounds.waterLineZ,
      waterLevel: WATER_LEVEL,
      isPond: 0.0,
      pondBounds: new THREE.Vector4(0, 0, 0, 0),
      shallowColor: new THREE.Color(0x0ed4c8),
      midColor: new THREE.Color(0x05789b),
      deepColor: new THREE.Color(0x03264c),
    });

    this.oceanMesh = new THREE.Mesh(this.oceanGeo, this.oceanMat);
    this.oceanMesh.name = 'AnimatedOceanWater';
    this.oceanMesh.frustumCulled = false;
    this.oceanMesh.renderOrder = 10;
    this.root.add(this.oceanMesh);

    // 3. Central Park Serene Animated Pond (1 Draw Call, transparent DoubleSide)
    const pond = this.bounds.pond;
    const pondW = pond.maxX - pond.minX;
    const pondD = pond.maxZ - pond.minZ;
    const pondCx = (pond.minX + pond.maxX) * 0.5;
    const pondCz = (pond.minZ + pond.maxZ) * 0.5;

    this.pondGeo = new THREE.PlaneGeometry(pondW, pondD, 16, 16);
    this.pondGeo.rotateX(-Math.PI / 2);
    this.pondGeo.translate(pondCx, POND_WATER_LEVEL, pondCz);

    this.pondMat = this.createWaterMaterial({
      waveAmp: POND_WAVE_AMP,
      waveFreq: POND_WAVE_FREQ,
      waveScale: 0.44,
      waveSpeed: 0.64,
      shoreZ: 0.0,
      waterLevel: POND_WATER_LEVEL,
      isPond: 1.0,
      pondBounds: new THREE.Vector4(pond.minX, pond.maxX, pond.minZ, pond.maxZ),
      shallowColor: new THREE.Color(0x1ac7b8),
      midColor: new THREE.Color(0x0a7b8c),
      deepColor: new THREE.Color(0x06435e),
    });

    this.pondMesh = new THREE.Mesh(this.pondGeo, this.pondMat);
    this.pondMesh.name = 'AnimatedParkPondWater';
    this.pondMesh.frustumCulled = false;
    this.pondMesh.renderOrder = 10;
    this.root.add(this.pondMesh);

    scene.add(this.root);
  }

  private createWaterMaterial(config: {
    waveAmp: number;
    waveFreq: number;
    waveScale: number;
    waveSpeed: number;
    shoreZ: number;
    waterLevel: number;
    isPond: number;
    pondBounds: THREE.Vector4;
    shallowColor: THREE.Color;
    midColor: THREE.Color;
    deepColor: THREE.Color;
  }): THREE.ShaderMaterial {
    return new THREE.ShaderMaterial({
      precision: 'highp',
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      vertexShader: WATER_VERTEX_SHADER,
      fragmentShader: WATER_FRAGMENT_SHADER,
      uniforms: {
        uTime: { value: 0.0 },
        uWaveAmp: { value: config.waveAmp },
        uWaveFreq: { value: config.waveFreq },
        uWaveScale: { value: config.waveScale },
        uWaveSpeed: { value: config.waveSpeed },
        uShoreZ: { value: config.shoreZ },
        uWaterLevel: { value: config.waterLevel },
        uSlopeDistance: { value: OCEAN_SLOPE_DISTANCE },
        uMaxSeabedY: { value: OCEAN_SEABED_MAX_DEPTH_Y },
        uIsPond: { value: config.isPond },
        uPondBounds: { value: config.pondBounds },
        uSunDirection: { value: new THREE.Vector3(0.612, 0.5, -0.612) },
        uSunColor: { value: new THREE.Color(0xfff0d4) },
        uSkyColor: { value: new THREE.Color(0x4d8ed6) },
        uHorizonColor: { value: new THREE.Color(0xb2cbe3) },
        uShallowColor: { value: config.shallowColor },
        uMidColor: { value: config.midColor },
        uDeepColor: { value: config.deepColor },
        uFogColor: { value: new THREE.Color(0xb2cbe3) },
        uFogDensity: { value: 0.00072 },
        uNightFactor: { value: 0.0 },
      },
    });
  }

  // ---- Zero-GC Public Water Query API (Single Source of Truth) ----

  public getTime(): number {
    return this.elapsedSeconds;
  }

  /** Returns base water level at (x, z) (POND_WATER_LEVEL inside park pond, WATER_LEVEL in ocean). */
  public getWaterLevel(x?: number, z?: number): number {
    if (x !== undefined && z !== undefined && isInsideParkPond(x, z, this.bounds.pond)) {
      return POND_WATER_LEVEL;
    }
    return WATER_LEVEL;
  }

  /** Returns exact live wave surface elevation at (x, z, time) matching the vertex shader. */
  public getWaveHeight(x: number, z: number, time = this.elapsedSeconds): number {
    return computeWaterSurfaceHeightAt(x, z, time, this.bounds);
  }

  /** Returns exact continuous sandy seabed elevation (world Y) down to -7.5m (ocean) or -1.96m (pond). */
  public getSeabedHeight(x: number, z: number): number {
    return computeSeabedHeightAt(x, z, this.bounds);
  }

  /** Returns true if (x, z) lies inside the ocean or Central Park pond. */
  public isWaterArea(x: number, z: number): boolean {
    return isWaterAreaAt(x, z, this.bounds);
  }

  /** Returns max(0, waveHeight - seabedHeight) at (x, z) with 0 GC. */
  public getWaterDepth(x: number, z: number, time = this.elapsedSeconds): number {
    return queryWaterAt(x, z, time, this.bounds, this.queryScratch).depth;
  }

  /** Fills a pre-allocated WaterQueryResult struct with zero heap allocations. */
  public getWaterInfo(
    x: number,
    z: number,
    out: WaterQueryResult,
    time = this.elapsedSeconds
  ): WaterQueryResult {
    return queryWaterAt(x, z, time, this.bounds, out);
  }

  /**
   * Synchronizes ocean, pond, and caustics seabed with DayNightCycle / EnvironmentSystem (0 GC).
   */
  public syncEnvironment(
    sunDir: THREE.Vector3,
    sunColor: THREE.Color,
    skyColor: THREE.Color,
    fogColor: THREE.Color,
    fogDensity: number,
    horizonColor?: THREE.Color,
    nightFactor = 0
  ): void {
    if (this.disposed) return;

    const resolvedHorizon = horizonColor ?? fogColor;
    const mats = [this.oceanMat, this.pondMat];
    for (let i = 0; i < mats.length; i++) {
      const u = mats[i].uniforms;
      (u.uSunDirection.value as THREE.Vector3).copy(sunDir);
      (u.uSunColor.value as THREE.Color).copy(sunColor);
      (u.uSkyColor.value as THREE.Color).copy(skyColor);
      (u.uHorizonColor.value as THREE.Color).copy(resolvedHorizon);
      (u.uFogColor.value as THREE.Color).copy(fogColor);
      u.uFogDensity.value = fogDensity;
      u.uNightFactor.value = nightFactor;
    }

    const su = this.seabedMat.uniforms;
    (su.uSunDirection.value as THREE.Vector3).copy(sunDir);
    (su.uSunColor.value as THREE.Color).copy(sunColor);
    (su.uFogColor.value as THREE.Color).copy(fogColor);
    su.uFogDensity.value = fogDensity;
    su.uNightFactor.value = nightFactor;
  }

  /**
   * Overrides fog uniforms specifically when camera is submerged underwater (0 GC).
   */
  public applyFogOverride(fogColor: THREE.Color, fogDensity: number): void {
    if (this.disposed) return;
    (this.oceanMat.uniforms.uFogColor.value as THREE.Color).copy(fogColor);
    this.oceanMat.uniforms.uFogDensity.value = fogDensity;
    (this.pondMat.uniforms.uFogColor.value as THREE.Color).copy(fogColor);
    this.pondMat.uniforms.uFogDensity.value = fogDensity;
    (this.seabedMat.uniforms.uFogColor.value as THREE.Color).copy(fogColor);
    this.seabedMat.uniforms.uFogDensity.value = fogDensity;
  }

  /**
   * Advances animated waves, surf foam, and seabed caustics. Strictly zero allocations per frame.
   */
  public update(dt: number): void {
    if (this.disposed) return;
    this.elapsedSeconds += dt;
    this.oceanMat.uniforms.uTime.value = this.elapsedSeconds;
    this.pondMat.uniforms.uTime.value = this.elapsedSeconds;
    this.seabedMat.uniforms.uTime.value = this.elapsedSeconds;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.oceanGeo.dispose();
    this.pondGeo.dispose();
    this.seabedGeo.dispose();
    this.oceanMat.dispose();
    this.pondMat.dispose();
    this.seabedMat.dispose();
    this.sandTex.dispose();
    this.root.clear();
    this.root.parent?.remove(this.root);
  }
}

export { computeOceanWaveOffset, computePondWaveOffset, computeSeabedHeightAt, computeWaterSurfaceHeightAt };
