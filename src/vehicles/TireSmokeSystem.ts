import * as THREE from 'three';
import { TireSmokePool, computeAmbientParticleTint } from './skidmarkMath';
import type { WheelTelemetry } from './VehiclePhysics';

export interface TireSmokeSystemOptions {
  isMobile?: boolean;
  maxParticles?: number;
}

const SMOKE_VERTEX_SHADER = /* glsl */ `
attribute vec4 aPosSize;
attribute vec2 aRotAlpha;
attribute vec3 aColor;

varying vec2 vUv;
varying vec3 vColor;
varying float vAlpha;

void main() {
  vUv = uv;
  vColor = aColor;
  vAlpha = aRotAlpha.y;

  float c = cos(aRotAlpha.x);
  float s = sin(aRotAlpha.x);
  vec2 rotated = vec2(
    position.x * c - position.y * s,
    position.x * s + position.y * c
  ) * aPosSize.w;

  // True camera-facing billboard basis from viewMatrix rows (zero per-particle matrix math!)
  vec3 camRight = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
  vec3 camUp = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
  vec3 worldPos = aPosSize.xyz + camRight * rotated.x + camUp * rotated.y;

  gl_Position = projectionMatrix * viewMatrix * vec4(worldPos, 1.0);
}
`;

const SMOKE_FRAGMENT_SHADER = /* glsl */ `
uniform sampler2D uMap;
uniform vec3 uAmbientTint;

varying vec2 vUv;
varying vec3 vColor;
varying float vAlpha;

void main() {
  vec4 tex = texture2D(uMap, vUv);
  float alpha = tex.a * vAlpha;
  if (alpha < 0.005) discard;

  // Soft top-to-bottom atmospheric volume shading across each puff
  float volumeShade = 0.82 + 0.18 * vUv.y;
  vec3 col = vColor * uAmbientTint * volumeShade;
  gl_FragColor = vec4(col, alpha);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

/**
 * Generates a 128x128 procedural soft billowing smoke cloud texture on HTML5 Canvas
 * using overlapping offset radial puffs so particles never exhibit hard quad edges.
 */
function createSmokeCloudTexture(): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');

  if (ctx) {
    ctx.clearRect(0, 0, size, size);

    // Layer 7 organic overlapping radial smoke lobes inside the safe central disc
    const lobes = [
      { x: 64, y: 64, r: 52, a: 0.42 },
      { x: 50, y: 58, r: 36, a: 0.32 },
      { x: 78, y: 60, r: 34, a: 0.3 },
      { x: 60, y: 76, r: 34, a: 0.28 },
      { x: 68, y: 48, r: 32, a: 0.32 },
      { x: 46, y: 72, r: 26, a: 0.22 },
      { x: 82, y: 72, r: 24, a: 0.2 },
    ];

    for (const lobe of lobes) {
      const grad = ctx.createRadialGradient(lobe.x, lobe.y, 2, lobe.x, lobe.y, lobe.r);
      grad.addColorStop(0.0, `rgba(255,255,255,${lobe.a})`);
      grad.addColorStop(0.45, `rgba(248,248,250,${lobe.a * 0.62})`);
      grad.addColorStop(0.82, `rgba(240,242,245,${lobe.a * 0.16})`);
      grad.addColorStop(1.0, 'rgba(240,242,245,0)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(lobe.x, lobe.y, lobe.r, 0, Math.PI * 2);
      ctx.fill();
    }

    // Soft circular edge mask guarantees strictly 0 alpha at texture borders
    ctx.globalCompositeOperation = 'destination-in';
    const mask = ctx.createRadialGradient(64, 64, 18, 64, 64, 62);
    mask.addColorStop(0.0, 'rgba(255,255,255,1)');
    mask.addColorStop(0.7, 'rgba(255,255,255,0.85)');
    mask.addColorStop(1.0, 'rgba(255,255,255,0)');
    ctx.fillStyle = mask;
    ctx.fillRect(0, 0, size, size);
    ctx.globalCompositeOperation = 'source-over';
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.needsUpdate = true;
  return texture;
}

/**
 * Single-Draw-Call GPU-instanced billboard tire smoke & off-road dust particle system.
 * - Pre-allocated pool (160 PC / 70 mobile), strictly 1 Draw Call when active and 0 when idle.
 * - Adapts color to surface (light grey rubber smoke on asphalt, warm sand/earth dust off-road).
 * - Syncs ambient brightness with DayNightCycle so smoke dims naturally at night.
 */
export class TireSmokeSystem {
  public readonly mesh: THREE.Mesh;
  private readonly pool: TireSmokePool;
  private readonly geometry: THREE.InstancedBufferGeometry;
  private readonly material: THREE.ShaderMaterial;
  private readonly cloudTexture: THREE.CanvasTexture;
  private readonly posSizeAttr: THREE.InstancedBufferAttribute;
  private readonly rotAlphaAttr: THREE.InstancedBufferAttribute;
  private readonly colorAttr: THREE.InstancedBufferAttribute;
  private readonly tintScratch = { r: 1, g: 1, b: 1 };
  private disposed = false;

  constructor(scene: THREE.Scene, options: TireSmokeSystemOptions = {}) {
    const isMobile = options.isMobile ?? false;
    const maxParticles = options.maxParticles ?? (isMobile ? 70 : 160);

    this.pool = new TireSmokePool(maxParticles);

    const basePlane = new THREE.PlaneGeometry(1, 1);
    this.geometry = new THREE.InstancedBufferGeometry();
    this.geometry.index = basePlane.index;
    this.geometry.attributes.position = basePlane.attributes.position;
    this.geometry.attributes.uv = basePlane.attributes.uv;
    basePlane.dispose();

    this.posSizeAttr = new THREE.InstancedBufferAttribute(this.pool.posSizeData, 4);
    this.posSizeAttr.setUsage(THREE.DynamicDrawUsage);
    this.rotAlphaAttr = new THREE.InstancedBufferAttribute(this.pool.rotAlphaData, 2);
    this.rotAlphaAttr.setUsage(THREE.DynamicDrawUsage);
    this.colorAttr = new THREE.InstancedBufferAttribute(this.pool.colorData, 3);
    this.colorAttr.setUsage(THREE.DynamicDrawUsage);

    this.geometry.setAttribute('aPosSize', this.posSizeAttr);
    this.geometry.setAttribute('aRotAlpha', this.rotAlphaAttr);
    this.geometry.setAttribute('aColor', this.colorAttr);
    this.geometry.instanceCount = 0;

    this.cloudTexture = createSmokeCloudTexture();

    this.material = new THREE.ShaderMaterial({
      vertexShader: SMOKE_VERTEX_SHADER,
      fragmentShader: SMOKE_FRAGMENT_SHADER,
      uniforms: {
        uMap: { value: this.cloudTexture },
        uAmbientTint: { value: new THREE.Color(0.96, 0.96, 0.95) },
      },
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
    });

    this.mesh = new THREE.Mesh(this.geometry, this.material);
    this.mesh.name = 'TireSmokeInstancedBillboards';
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 4;
    this.mesh.visible = false;

    scene.add(this.mesh);
  }

  /**
   * Advances particle spawning & simulation with zero heap allocations.
   */
  public update(
    dt: number,
    wheels: readonly [WheelTelemetry, WheelTelemetry, WheelTelemetry, WheelTelemetry],
    carVx: number,
    carVz: number,
    isBurnout: boolean
  ): void {
    if (this.disposed) return;

    const count = this.pool.update(dt, wheels, carVx, carVz, isBurnout);
    this.geometry.instanceCount = count;
    this.mesh.visible = count > 0;

    if (count > 0) {
      this.posSizeAttr.needsUpdate = true;
      this.rotAlphaAttr.needsUpdate = true;
      this.colorAttr.needsUpdate = true;
    }
  }

  /**
   * Syncs smoke/dust brightness with DayNightCycle nightFactor (0..1) so night smoke
   * reflects dim moonlight instead of glowing bright white.
   */
  public setNightFactor(nightFactor: number): void {
    if (this.disposed) return;
    const tint = computeAmbientParticleTint(nightFactor, this.tintScratch);
    (this.material.uniforms.uAmbientTint.value as THREE.Color).setRGB(
      tint.r,
      tint.g,
      tint.b
    );
  }

  public reset(): void {
    this.pool.reset();
    this.geometry.instanceCount = 0;
    this.mesh.visible = false;
  }

  /**
   * Emits a lightweight locked-tire rubber smoke puff from an external world wheel position (0 GC).
   */
  public emitBrakePuff(
    x: number,
    y: number,
    z: number,
    vx: number,
    vz: number,
    intensity = 0.65
  ): void {
    if (this.disposed) return;
    this.pool.emitExternalPuff(x, y, z, vx, vz, intensity);
  }

  public getActiveCount(): number {
    return this.pool.activeCount;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    this.mesh.parent?.remove(this.mesh);
    this.geometry.dispose();
    this.material.dispose();
    this.cloudTexture.dispose();
  }
}
