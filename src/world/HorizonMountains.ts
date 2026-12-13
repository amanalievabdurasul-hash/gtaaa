import * as THREE from 'three';

export interface HorizonRidgeRingSpec {
  name: string;
  innerRadius: number;
  outerRadius: number;
  maxHeight: number;
  baseY: number;
  segments: number;
  seedOffset: number;
  /** Aerial haze baseline factor [0..1] for distant depth layering */
  hazeWeight: number;
  /** Ridge base coloration in linear RGB [0..1] */
  lowColor: [number, number, number];
  /** Upper sunlit peak coloration in linear RGB [0..1] */
  highColor: [number, number, number];
}

export interface HorizonSamplePoint {
  angleRad: number;
  southOceanMask: number;
  ridgeHeight: number;
  x: number;
  z: number;
}

/**
 * Deterministic 1D/2D periodic ridge noise for California / Los Santos coastal mountains.
 * Strictly periodic in `angleRad` over 2*PI so there is never a seam.
 */
export function sampleCoastalRidgeNoise(angleRad: number, seedOffset: number): number {
  const a = angleRad;
  const s = seedOffset;
  const h1 = Math.sin(a * 3.0 + s * 1.13) * 0.42;
  const h2 = Math.sin(a * 7.0 - s * 2.37 + 0.8) * 0.26;
  const h3 = Math.sin(a * 13.0 + s * 4.19 + 1.9) * 0.16;
  const h4 = Math.sin(a * 23.0 - s * 1.71 + 0.4) * 0.09;
  const h5 = Math.sin(a * 37.0 + s * 3.07) * 0.05;
  const raw = 0.52 + h1 + h2 + h3 + h4 + h5;
  // Ridge-sharpened profile (mountain crests stand out cleanly over rolling foothills)
  const clamped = Math.max(0.02, Math.min(1.0, raw));
  const ridged = 1.0 - Math.abs(clamped * 2.0 - 1.0);
  return Math.max(0.04, Math.min(1.0, clamped * 0.55 + ridged * ridged * 0.45));
}

/**
 * Smooth coastal basin mask:
 * - Returns 0.0 across the wide South (+Z) Pacific ocean bay opening so the ocean horizon
 *   stays 100% open and uninterrupted.
 * - Returns 1.0 along the North (-Z), Northwest, Northeast, West, and East coastal ranges,
 *   rising gently into dramatic headlands flanking the bay on the far SW/SE edges.
 */
export function computeLandArcMask(angleRad: number): number {
  // Convention: x = cos(angle), z = sin(angle).
  // South (+Z) is angle = +PI/2 (sin = +1). North (-Z) is angle = -PI/2 (sin = -1).
  const southness = Math.sin(angleRad); // +1 due South, 0 East/West, -1 due North
  // Completely open ocean whenever southness >= 0.44 (wide ~128-degree southern sea vista)
  // Smooth coastal headland ramp from southness 0.44 down to -0.10
  const t = Math.max(0, Math.min(1, (0.44 - southness) / 0.54));
  // Smoothstep cubic easing
  return t * t * (3 - 2 * t);
}

/**
 * Generates analytical perimeter ridge heights for unit testing and mesh construction.
 */
export function generateHorizonRingProfile(spec: HorizonRidgeRingSpec): HorizonSamplePoint[] {
  const points: HorizonSamplePoint[] = [];
  const segs = Math.max(16, Math.floor(spec.segments));
  for (let i = 0; i <= segs; i++) {
    const angleRad = (i / segs) * Math.PI * 2;
    const landMask = computeLandArcMask(angleRad);
    const noise = sampleCoastalRidgeNoise(angleRad, spec.seedOffset);
    // Boost North (-Z) backdrop peaks slightly higher behind Downtown skyline
    const northBoost = 0.85 + 0.35 * Math.max(0, -Math.sin(angleRad));
    const ridgeHeight =
      landMask <= 0.001
        ? -14.0
        : spec.baseY + landMask * noise * spec.maxHeight * northBoost;

    const midRadius = (spec.innerRadius + spec.outerRadius) * 0.5;
    points.push({
      angleRad,
      southOceanMask: 1.0 - landMask,
      ridgeHeight,
      x: Math.cos(angleRad) * midRadius,
      z: Math.sin(angleRad) * midRadius,
    });
  }
  return points;
}

const DEFAULT_RIDGE_RINGS: HorizonRidgeRingSpec[] = [
  {
    // Inner coastal chaparral foothills framing the perimeter highway (W, N, E)
    name: 'inner_foothills',
    innerRadius: 820,
    outerRadius: 1120,
    maxHeight: 138,
    baseY: -6,
    segments: 128,
    seedOffset: 1.7,
    hazeWeight: 0.20,
    lowColor: [0.22, 0.27, 0.20],
    highColor: [0.46, 0.42, 0.34],
  },
  {
    // Grand outer Santa Monica / San Gabriel style coastal range
    name: 'outer_peaks',
    innerRadius: 1180,
    outerRadius: 1680,
    maxHeight: 278,
    baseY: -10,
    segments: 144,
    seedOffset: 5.3,
    hazeWeight: 0.38,
    lowColor: [0.20, 0.26, 0.34],
    highColor: [0.54, 0.56, 0.62],
  },
];

const HORIZON_VERTEX_SHADER = /* glsl */ `
attribute vec3 aColor;
attribute float aHaze;
attribute float aHeightNorm;

varying vec3 vColor;
varying vec3 vNormalDir;
varying float vHaze;
varying float vHeightNorm;
varying vec3 vWorldPos;

void main() {
  vColor = aColor;
  vNormalDir = normalize(normal);
  vHaze = aHaze;
  vHeightNorm = aHeightNorm;
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorldPos = wp.xyz;
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

const HORIZON_FRAGMENT_SHADER = /* glsl */ `
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uFogColor;
uniform float uNightFactor;

varying vec3 vColor;
varying vec3 vNormalDir;
varying float vHaze;
varying float vHeightNorm;
varying vec3 vWorldPos;

void main() {
  vec3 n = normalize(vNormalDir);
  vec3 sunDir = normalize(uSunDir);
  float ndl = max(dot(n, sunDir), 0.0);

  // Subtle sunlit ridge relief + cool sky ambient fill on shadowed mountain faces
  vec3 shadowTint = mix(vec3(0.28, 0.38, 0.54), vec3(0.06, 0.10, 0.18), uNightFactor);
  vec3 lit = vColor * (shadowTint * 0.72 + uSunColor * (ndl * 0.82 + 0.12) * (1.0 - uNightFactor * 0.78));

  // Warm golden-hour rim grazing high mountain crests facing low sun
  float sunLow = clamp(1.0 - sunDir.y * 2.2, 0.0, 1.0) * (1.0 - uNightFactor);
  vec3 viewDir = normalize(vWorldPos - cameraPosition);
  float forwardScatter = pow(max(dot(viewDir, sunDir), 0.0), 4.0);
  lit += uSunColor * (0.34 * sunLow * vHeightNorm * (0.4 + 0.6 * forwardScatter));

  // Analytical California aerial perspective: valleys soften into haze while high peaks hold crisp silhouette
  float baseFade = 1.0 - smoothstep(0.0, 0.44, vHeightNorm);
  float aerialMix = clamp(vHaze + baseFade * 0.36 + uNightFactor * 0.14, 0.0, 0.86);
  vec3 finalCol = mix(lit, uFogColor, aerialMix);

  gl_FragColor = vec4(finalCol, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

/**
 * Builds a single merged BufferGeometry for all coastal mountain rings (1 Draw Call total).
 * Each ring is a continuous 3-row terrain ribbon (inner base -> sculpted ridge crest -> outer drop)
 * so silhouettes look crisp from ground level, skyscrapers, and FreeCam alike.
 */
function buildMergedHorizonGeometry(rings: HorizonRidgeRingSpec[]): THREE.BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const colors: number[] = [];
  const hazes: number[] = [];
  const heightNorms: number[] = [];
  const indices: number[] = [];

  let vertexOffset = 0;

  for (let rIdx = 0; rIdx < rings.length; rIdx++) {
    const spec = rings[rIdx];
    const profile = generateHorizonRingProfile(spec);
    const cols = profile.length; // segments + 1

    const rowCount = 3; // 0 = inner foot, 1 = ridge crest, 2 = outer foot
    const ringRadiusMid = (spec.innerRadius + spec.outerRadius) * 0.5;

    for (let i = 0; i < cols; i++) {
      const p = profile[i];
      const cosA = Math.cos(p.angleRad);
      const sinA = Math.sin(p.angleRad);

      // Finite-difference tangent along ring for realistic facet shading
      const pPrev = profile[(i - 1 + cols - 1) % (cols - 1)];
      const pNext = profile[(i + 1) % (cols - 1)];
      const dAngle = (Math.PI * 2) / (cols - 1);
      const slopeAlong = (pNext.ridgeHeight - pPrev.ridgeHeight) / (2 * dAngle * ringRadiusMid);

      const hCrest = p.ridgeHeight;
      const hNormCrest = Math.max(0, Math.min(1, (hCrest - spec.baseY) / Math.max(1, spec.maxHeight)));

      // Inward-facing slope normal pointing back toward city center & upward
      const radialSlope = (hCrest - spec.baseY) / Math.max(1, ringRadiusMid - spec.innerRadius);
      // Outward vector is (cosA, 0, sinA); inward is (-cosA, 0, -sinA)
      // Tangent vector is (-sinA, 0, cosA)
      const nxIn = -cosA * radialSlope - -sinA * slopeAlong;
      const nyIn = 1.0;
      const nzIn = -sinA * radialSlope - cosA * slopeAlong;
      const nLen = Math.hypot(nxIn, nyIn, nzIn) || 1;
      const fnx = nxIn / nLen;
      const fny = nyIn / nLen;
      const fnz = nzIn / nLen;

      // Subtle ridge-color variation from chaparral base to sunlit granite peak
      const lowC = spec.lowColor;
      const highC = spec.highColor;
      const crestR = lowC[0] + (highC[0] - lowC[0]) * hNormCrest;
      const crestG = lowC[1] + (highC[1] - lowC[1]) * hNormCrest;
      const crestB = lowC[2] + (highC[2] - lowC[2]) * hNormCrest;

      // Row 0: Inner foot (sunk cleanly below ground/water elevation)
      positions.push(cosA * spec.innerRadius, spec.baseY - 4, sinA * spec.innerRadius);
      normals.push(fnx, fny, fnz);
      colors.push(lowC[0], lowC[1], lowC[2]);
      hazes.push(Math.min(0.95, spec.hazeWeight + 0.2));
      heightNorms.push(0.0);

      // Row 1: Sculpted ridge crest
      positions.push(cosA * ringRadiusMid, hCrest, sinA * ringRadiusMid);
      normals.push(fnx, fny, fnz);
      colors.push(crestR, crestG, crestB);
      hazes.push(spec.hazeWeight);
      heightNorms.push(hNormCrest);

      // Row 2: Outer back-slope base
      positions.push(cosA * spec.outerRadius, spec.baseY - 12, sinA * spec.outerRadius);
      normals.push(cosA * 0.4, 0.9, sinA * 0.4);
      colors.push(lowC[0] * 0.85, lowC[1] * 0.85, lowC[2] * 0.9);
      hazes.push(Math.min(0.98, spec.hazeWeight + 0.25));
      heightNorms.push(0.0);
    }

    // Stitch triangle strips for both inner face (row 0 -> 1) and outer back-slope (row 1 -> 2)
    for (let i = 0; i < cols - 1; i++) {
      const a0 = vertexOffset + i * rowCount;
      const a1 = a0 + 1;
      const a2 = a0 + 2;
      const b0 = vertexOffset + (i + 1) * rowCount;
      const b1 = b0 + 1;
      const b2 = b0 + 2;

      // Inner slope facing inward toward the city (CCW from inside)
      indices.push(a0, a1, b1);
      indices.push(a0, b1, b0);

      // Outer slope facing outward (keeps silhouette solid from elevated FreeCam)
      indices.push(a1, a2, b2);
      indices.push(a1, b2, b1);
    }

    vertexOffset += cols * rowCount;
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('aColor', new THREE.Float32BufferAttribute(colors, 3));
  geo.setAttribute('aHaze', new THREE.Float32BufferAttribute(hazes, 1));
  geo.setAttribute('aHeightNorm', new THREE.Float32BufferAttribute(heightNorms, 1));
  geo.setIndex(indices);
  geo.computeBoundingSphere();
  return geo;
}

/**
 * 1-Draw-Call distant coastal basin mountain silhouette framing North/East/West of the city
 * while keeping the South ocean horizon 100% open.
 * Inspired by Red Clay Chase's horizon ridge bands (`makeHorizon`), adapted to Los Santos coastal geography.
 */
export class HorizonMountains {
  public readonly mesh: THREE.Mesh;
  private readonly geometry: THREE.BufferGeometry;
  private readonly material: THREE.ShaderMaterial;
  private disposed = false;

  constructor(rings: HorizonRidgeRingSpec[] = DEFAULT_RIDGE_RINGS) {
    this.geometry = buildMergedHorizonGeometry(rings);
    this.material = new THREE.ShaderMaterial({
      uniforms: {
        uSunDir: { value: new THREE.Vector3(0.45, 0.52, -0.72).normalize() },
        uSunColor: { value: new THREE.Color(0xfff0d4) },
        uFogColor: { value: new THREE.Color(0xb2cbe3) },
        uNightFactor: { value: 0.0 },
      },
      vertexShader: HORIZON_VERTEX_SHADER,
      fragmentShader: HORIZON_FRAGMENT_SHADER,
      side: THREE.DoubleSide,
      fog: false,
      depthWrite: true,
    });

    this.mesh = new THREE.Mesh(this.geometry, this.material);
    this.mesh.name = 'CoastalHorizonMountains';
    this.mesh.frustumCulled = false;
    this.mesh.matrixAutoUpdate = false;
    this.mesh.updateMatrix();
  }

  public syncEnvironment(
    sunDir: THREE.Vector3,
    sunColor: THREE.Color,
    fogColor: THREE.Color,
    nightFactor: number
  ): void {
    if (this.disposed) return;
    (this.material.uniforms.uSunDir.value as THREE.Vector3).copy(sunDir);
    (this.material.uniforms.uSunColor.value as THREE.Color).copy(sunColor);
    (this.material.uniforms.uFogColor.value as THREE.Color).copy(fogColor);
    this.material.uniforms.uNightFactor.value = Math.max(0, Math.min(1, nightFactor));
  }

  public setVisible(visible: boolean): void {
    if (this.disposed) return;
    this.mesh.visible = visible;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.geometry.dispose();
    this.material.dispose();
  }
}
