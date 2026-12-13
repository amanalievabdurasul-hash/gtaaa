import * as THREE from 'three';
import type { CityData } from './CityLayout';

interface BirdOrbitSpec {
  centerX: number;
  centerZ: number;
  radiusX: number;
  radiusZ: number;
  altitude: number;
  bobAmp: number;
  angularSpeed: number;
  angle: number;
  scale: number;
  phase: number;
  flapFreq: number;
  direction: 1 | -1;
}

const BIRD_VERTEX_SHADER = /* glsl */ `
attribute vec3 aColor;
attribute float aPhase;
attribute float aFlapFreq;

uniform float uTime;

varying vec3 vColor;
varying vec3 vWorldNormal;
varying float vCamDist;

void main() {
  vec3 pos = position;

  // Alternate smooth thermal soaring glides with natural multi-stroke wingbeats (0 CPU bone cost)
  float glideCycle = sin(uTime * 0.42 + aPhase * 2.1);
  float flapStrength = smoothstep(-0.35, 0.45, glideCycle);
  float flapWave = sin(uTime * aFlapFreq + aPhase);
  float wingSpan = abs(pos.x);

  // Inner wing flexes gently, wingtips sweep more dramatically with slight phase lag
  float wingDeflect = (flapWave * 0.34 * flapStrength + 0.08 * (1.0 - flapStrength)) * wingSpan * wingSpan;
  pos.y += wingDeflect;
  // Subtle dihedral tuck as wing moves downward
  pos.x *= 1.0 - max(0.0, -flapWave) * 0.06 * flapStrength * min(1.0, wingSpan);

  vec4 worldPos = modelMatrix * instanceMatrix * vec4(pos, 1.0);
  vec3 worldNorm = normalize(mat3(modelMatrix) * mat3(instanceMatrix) * normal);

  vColor = aColor;
  vWorldNormal = worldNorm;
  vCamDist = distance(cameraPosition, worldPos.xyz);

  gl_Position = projectionMatrix * viewMatrix * worldPos;
}
`;

const BIRD_FRAGMENT_SHADER = /* glsl */ `
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uFogColor;
uniform float uFogDensity;
uniform float uNightFactor;

varying vec3 vColor;
varying vec3 vWorldNormal;
varying float vCamDist;

void main() {
  vec3 n = normalize(vWorldNormal);
  float ndl = max(dot(n, normalize(uSunDir)), 0.0);

  vec3 ambient = mix(vec3(0.46, 0.54, 0.66), vec3(0.08, 0.11, 0.18), uNightFactor);
  vec3 col = vColor * (ambient + uSunColor * (ndl * 0.85 + 0.15) * (1.0 - uNightFactor * 0.75));

  // Match scene FogExp2 seamlessly
  float fogFactor = 1.0 - exp(-uFogDensity * uFogDensity * vCamDist * vCamDist);
  col = mix(col, uFogColor, clamp(fogFactor, 0.0, 1.0));

  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

/**
 * Builds a crisp 14-triangle articulated seagull silhouette with vertex colors:
 * white torso & inner wings, soft gull-gray upper mantle, and charcoal wingtips.
 * Local orientation: +Z forward (beak), +Y up, +/-X wingspan (~1.4m full span).
 */
function buildSeagullGeometry(): THREE.BufferGeometry {
  const positions: number[] = [];
  const colors: number[] = [];

  const pushTri = (
    ax: number, ay: number, az: number,
    bx: number, by: number, bz: number,
    cx: number, cy: number, cz: number,
    r: number, g: number, b: number
  ) => {
    positions.push(ax, ay, az, bx, by, bz, cx, cy, cz);
    colors.push(r, g, b, r, g, b, r, g, b);
  };

  // Sculpted fuselage (diamond body + tail fan)
  // Upper body front & back
  pushTri(0, 0.05, 0.42, -0.11, 0.01, 0.06, 0.11, 0.01, 0.06, 0.96, 0.97, 0.99);
  pushTri(-0.11, 0.01, 0.06, 0, -0.02, -0.36, 0.11, 0.01, 0.06, 0.92, 0.94, 0.96);
  // Tail fan
  pushTri(0, -0.02, -0.24, -0.14, 0.0, -0.44, 0.14, 0.0, -0.44, 0.94, 0.95, 0.97);
  // Subtle underside keel so birds remain readable from street level looking up
  pushTri(0, -0.06, 0.24, 0.11, 0.01, 0.06, -0.11, 0.01, 0.06, 0.86, 0.88, 0.91);

  // Left inner wing (soft coastal gull gray)
  pushTri(-0.08, 0.02, 0.16, -0.46, 0.08, 0.04, -0.08, 0.01, -0.10, 0.78, 0.82, 0.86);
  pushTri(-0.46, 0.08, 0.04, -0.44, 0.07, -0.14, -0.08, 0.01, -0.10, 0.74, 0.79, 0.84);
  // Left outer swept wingtip (dark slate tip)
  pushTri(-0.46, 0.08, 0.04, -0.82, 0.02, -0.16, -0.44, 0.07, -0.14, 0.22, 0.25, 0.30);

  // Right inner wing (mirrored)
  pushTri(0.08, 0.02, 0.16, 0.08, 0.01, -0.10, 0.46, 0.08, 0.04, 0.78, 0.82, 0.86);
  pushTri(0.46, 0.08, 0.04, 0.08, 0.01, -0.10, 0.44, 0.07, -0.14, 0.74, 0.79, 0.84);
  // Right outer swept wingtip
  pushTri(0.46, 0.08, 0.04, 0.44, 0.07, -0.14, 0.82, 0.02, -0.16, 0.22, 0.25, 0.30);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('aColor', new THREE.Float32BufferAttribute(colors, 3));
  geo.computeVertexNormals();
  return geo;
}

/**
 * 1-Draw-Call InstancedMesh flock of soaring coastal seagulls circling organically over
 * the beachfront promenade, wooden piers, ocean bay, and Central Park pond.
 * Inspired by Leonida Springs's living coastal sky wildlife — zero per-frame allocations!
 */
export class CoastalBirds {
  public readonly mesh: THREE.InstancedMesh;
  private readonly geometry: THREE.BufferGeometry;
  private readonly material: THREE.ShaderMaterial;
  private readonly orbits: BirdOrbitSpec[] = [];
  private readonly count: number;
  private elapsedSec = 0;
  private disposed = false;

  // Pre-allocated zero-GC transform scratch
  private readonly dummyPos = new THREE.Vector3();
  private readonly dummyQuat = new THREE.Quaternion();
  private readonly dummyScale = new THREE.Vector3();
  private readonly dummyEuler = new THREE.Euler(0, 0, 0, 'YXZ');
  private readonly dummyMat = new THREE.Matrix4();

  constructor(scene: THREE.Scene, cityData: CityData, options: { isMobile?: boolean } = {}) {
    this.count = options.isMobile ? 16 : 24;
    this.geometry = buildSeagullGeometry();

    const phases = new Float32Array(this.count);
    const flapFreqs = new Float32Array(this.count);

    // Deterministic PRNG for natural flock distribution
    let seed = 0x7a31b9c5;
    const rand = () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };

    const promZ = cityData.waterfront.promenade.maxZ;
    const piers = cityData.waterfront.piers;
    const pond = cityData.park.pond;
    const pondCx = (pond.minX + pond.maxX) * 0.5;
    const pondCz = (pond.minZ + pond.maxZ) * 0.5;

    // 4 scenic flocking anchors: West Pier, Central Beachfront, East Pier, Central Park Pond
    const anchors = [
      {
        x: piers[0] ? (piers[0].minX + piers[0].maxX) * 0.5 : -185,
        z: promZ + 52,
        rMin: 26,
        rMax: 68,
        altMin: 16,
        altMax: 34,
      },
      {
        x: 0,
        z: promZ + 22,
        rMin: 35,
        rMax: 95,
        altMin: 19,
        altMax: 40,
      },
      {
        x: piers[1] ? (piers[1].minX + piers[1].maxX) * 0.5 : 183,
        z: promZ + 58,
        rMin: 26,
        rMax: 72,
        altMin: 17,
        altMax: 36,
      },
      {
        x: pondCx,
        z: pondCz,
        rMin: 20,
        rMax: 50,
        altMin: 22,
        altMax: 38,
      },
    ];

    for (let i = 0; i < this.count; i++) {
      const anchor = anchors[i % anchors.length];
      const rx = anchor.rMin + rand() * (anchor.rMax - anchor.rMin);
      const rz = rx * (0.72 + rand() * 0.52);
      const speedMs = 7.5 + rand() * 4.5;
      const avgR = (rx + rz) * 0.5;
      const dir: 1 | -1 = rand() > 0.45 ? 1 : -1;

      const phase = rand() * Math.PI * 2;
      const flapFreq = 5.4 + rand() * 2.2;
      phases[i] = phase;
      flapFreqs[i] = flapFreq;

      this.orbits.push({
        centerX: anchor.x + (rand() - 0.5) * 32,
        centerZ: anchor.z + (rand() - 0.5) * 26,
        radiusX: rx,
        radiusZ: rz,
        altitude: anchor.altMin + rand() * (anchor.altMax - anchor.altMin),
        bobAmp: 1.4 + rand() * 2.6,
        angularSpeed: speedMs / Math.max(14, avgR),
        angle: rand() * Math.PI * 2,
        scale: 0.95 + rand() * 0.48,
        phase,
        flapFreq,
        direction: dir,
      });
    }

    this.geometry.setAttribute('aPhase', new THREE.InstancedBufferAttribute(phases, 1));
    this.geometry.setAttribute('aFlapFreq', new THREE.InstancedBufferAttribute(flapFreqs, 1));

    this.material = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uSunDir: { value: new THREE.Vector3(0.45, 0.52, -0.72).normalize() },
        uSunColor: { value: new THREE.Color(0xfff0d4) },
        uFogColor: { value: new THREE.Color(0xb2cbe3) },
        uFogDensity: { value: 0.00072 },
        uNightFactor: { value: 0.0 },
      },
      vertexShader: BIRD_VERTEX_SHADER,
      fragmentShader: BIRD_FRAGMENT_SHADER,
      side: THREE.DoubleSide,
      fog: false,
    });

    this.mesh = new THREE.InstancedMesh(this.geometry, this.material, this.count);
    this.mesh.name = 'CoastalSeagullsInstanced';
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = false;
    this.mesh.receiveShadow = false;

    this.update(0.016, 0);
    scene.add(this.mesh);
  }

  public syncEnvironment(
    sunDir: THREE.Vector3,
    sunColor: THREE.Color,
    fogColor: THREE.Color,
    fogDensity: number,
    nightFactor: number
  ): void {
    if (this.disposed) return;
    const u = this.material.uniforms;
    (u.uSunDir.value as THREE.Vector3).copy(sunDir);
    (u.uSunColor.value as THREE.Color).copy(sunColor);
    (u.uFogColor.value as THREE.Color).copy(fogColor);
    u.uFogDensity.value = fogDensity;
    u.uNightFactor.value = Math.max(0, Math.min(1, nightFactor));
  }

  public update(dt: number, nightFactor: number): void {
    if (this.disposed) return;

    // Seagulls settle out of the sky cleanly during deep night
    const shouldShow = nightFactor < 0.88;
    this.mesh.visible = shouldShow;
    if (!shouldShow) return;

    this.elapsedSec += dt;
    this.material.uniforms.uTime.value = this.elapsedSec;

    for (let i = 0; i < this.count; i++) {
      const o = this.orbits[i];
      o.angle += o.angularSpeed * o.direction * dt;

      const cosA = Math.cos(o.angle);
      const sinA = Math.sin(o.angle);
      const x = o.centerX + cosA * o.radiusX;
      const z = o.centerZ + sinA * o.radiusZ;
      const y = o.altitude + Math.sin(this.elapsedSec * 0.65 + o.phase) * o.bobAmp;

      // Analytical velocity vector along ellipse for crisp heading & realistic inward turn bank
      const vx = -sinA * o.radiusX * o.direction;
      const vz = cosA * o.radiusZ * o.direction;
      const yaw = Math.atan2(vx, vz);
      const pitch = -Math.cos(this.elapsedSec * 0.65 + o.phase) * 0.08;
      const bank = -0.26 * o.direction;

      this.dummyPos.set(x, y, z);
      this.dummyEuler.set(pitch, yaw, bank);
      this.dummyQuat.setFromEuler(this.dummyEuler);
      this.dummyScale.setScalar(o.scale);
      this.dummyMat.compose(this.dummyPos, this.dummyQuat, this.dummyScale);
      this.mesh.setMatrixAt(i, this.dummyMat);
    }

    this.mesh.instanceMatrix.needsUpdate = true;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.mesh.parent?.remove(this.mesh);
    this.geometry.dispose();
    this.material.dispose();
  }
}
