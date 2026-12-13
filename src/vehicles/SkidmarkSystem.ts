import * as THREE from 'three';
import { SkidmarkRingBuffer, computeAmbientParticleTint } from './skidmarkMath';
import type { WheelTelemetry } from './VehiclePhysics';

export interface SkidmarkSystemOptions {
  isMobile?: boolean;
  maxSegments?: number;
}

const SKID_VERTEX_SHADER = /* glsl */ `
attribute vec4 aColor;
varying vec2 vUv;
varying vec4 vColor;

void main() {
  vUv = uv;
  vColor = aColor;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const SKID_FRAGMENT_SHADER = /* glsl */ `
uniform sampler2D uMap;
uniform vec3 uAmbientTint;
varying vec2 vUv;
varying vec4 vColor;

void main() {
  vec4 tex = texture2D(uMap, vUv);
  float alpha = vColor.a * tex.a;
  if (alpha < 0.008) discard;
  vec3 col = vColor.rgb * tex.rgb * uAmbientTint;
  gl_FragColor = vec4(col, alpha);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

/**
 * Generates a lightweight 128x128 Canvas tire-tread alpha texture with soft feathered edges
 * and subtle longitudinal tread grooves + sipes (zero external assets).
 */
function createTireTreadTexture(): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');

  if (ctx) {
    ctx.clearRect(0, 0, size, size);

    // Base soft horizontal profile so tire edges never look razor-sharp
    const edgeGrad = ctx.createLinearGradient(0, 0, size, 0);
    edgeGrad.addColorStop(0.0, 'rgba(255,255,255,0)');
    edgeGrad.addColorStop(0.12, 'rgba(255,255,255,0.88)');
    edgeGrad.addColorStop(0.5, 'rgba(255,255,255,1.0)');
    edgeGrad.addColorStop(0.88, 'rgba(255,255,255,0.88)');
    edgeGrad.addColorStop(1.0, 'rgba(255,255,255,0)');
    ctx.fillStyle = edgeGrad;
    ctx.fillRect(0, 0, size, size);

    // Carve 3 crisp longitudinal performance tire rain grooves
    ctx.globalCompositeOperation = 'destination-out';
    const grooves = [0.28, 0.5, 0.72];
    for (const gx of grooves) {
      const x = gx * size;
      const gGrad = ctx.createLinearGradient(x - 5, 0, x + 5, 0);
      gGrad.addColorStop(0, 'rgba(0,0,0,0)');
      gGrad.addColorStop(0.5, 'rgba(0,0,0,0.68)');
      gGrad.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = gGrad;
      ctx.fillRect(x - 5, 0, 10, size);
    }

    // Subtle repeating chevron rubber sipes for tactile close-up realism
    ctx.strokeStyle = 'rgba(0,0,0,0.22)';
    ctx.lineWidth = 2;
    for (let y = 0; y < size; y += 16) {
      ctx.beginPath();
      ctx.moveTo(10, y);
      ctx.lineTo(size * 0.5, y + 6);
      ctx.lineTo(size - 10, y);
      ctx.stroke();
    }
    ctx.globalCompositeOperation = 'source-over';
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = THREE.ClampToEdgeWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.needsUpdate = true;
  return texture;
}

/**
 * Single-Draw-Call GPU ring-buffer tire skidmark system.
 * - Pre-allocates 800 quad segments on desktop / 400 on mobile (strictly 1 Draw Call total).
 * - Zero heap allocations in update().
 * - Automatically breaks ribbons on low slip, curb jumps, teleports, or car reset (R).
 */
export class SkidmarkSystem {
  public readonly mesh: THREE.Mesh;
  private readonly ring: SkidmarkRingBuffer;
  private readonly geometry: THREE.BufferGeometry;
  private readonly material: THREE.ShaderMaterial;
  private readonly treadTexture: THREE.CanvasTexture;
  private readonly posAttr: THREE.BufferAttribute;
  private readonly uvAttr: THREE.BufferAttribute;
  private readonly colorAttr: THREE.BufferAttribute;
  private readonly tintScratch = { r: 1, g: 1, b: 1 };
  private disposed = false;

  constructor(scene: THREE.Scene, options: SkidmarkSystemOptions = {}) {
    const isMobile = options.isMobile ?? false;
    const maxSegments = options.maxSegments ?? (isMobile ? 400 : 800);

    this.ring = new SkidmarkRingBuffer(maxSegments);
    this.geometry = new THREE.BufferGeometry();

    this.posAttr = new THREE.BufferAttribute(this.ring.positions, 3);
    this.posAttr.setUsage(THREE.DynamicDrawUsage);
    this.uvAttr = new THREE.BufferAttribute(this.ring.uvs, 2);
    this.uvAttr.setUsage(THREE.DynamicDrawUsage);
    this.colorAttr = new THREE.BufferAttribute(this.ring.colors, 4);
    this.colorAttr.setUsage(THREE.DynamicDrawUsage);

    this.geometry.setAttribute('position', this.posAttr);
    this.geometry.setAttribute('uv', this.uvAttr);
    this.geometry.setAttribute('aColor', this.colorAttr);
    this.geometry.setIndex(new THREE.BufferAttribute(this.ring.indices, 1));
    this.geometry.setDrawRange(0, 0);

    this.treadTexture = createTireTreadTexture();

    this.material = new THREE.ShaderMaterial({
      vertexShader: SKID_VERTEX_SHADER,
      fragmentShader: SKID_FRAGMENT_SHADER,
      uniforms: {
        uMap: { value: this.treadTexture },
        uAmbientTint: { value: new THREE.Color(0.96, 0.96, 0.95) },
      },
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });

    this.mesh = new THREE.Mesh(this.geometry, this.material);
    this.mesh.name = 'TireSkidmarksRingMesh';
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 2;
    this.mesh.visible = false;

    scene.add(this.mesh);
  }

  /**
   * Updates all 4 wheel skidmark ribbons from VehiclePhysics wheel telemetry (0 GC).
   */
  public update(
    dt: number,
    wheels: readonly [WheelTelemetry, WheelTelemetry, WheelTelemetry, WheelTelemetry],
    carYaw: number,
    isBurnout: boolean
  ): void {
    if (this.disposed) return;

    const fwdX = Math.sin(carYaw);
    const fwdZ = Math.cos(carYaw);
    const wrote = this.ring.update(dt, wheels, fwdX, fwdZ, isBurnout);

    if (wrote || this.ring.dirty) {
      this.ring.dirty = false;
      this.posAttr.needsUpdate = true;
      this.uvAttr.needsUpdate = true;
      this.colorAttr.needsUpdate = true;
      this.geometry.setDrawRange(0, this.ring.activeSegmentCount * 6);
      this.mesh.visible = this.ring.activeSegmentCount > 0;
    }
  }

  /**
   * Syncs tire mark brightness with DayNightCycle nightFactor (0..1) so tracks dim naturally at night.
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

  /**
   * Breaks all 4 active ribbons (e.g., on car reset R) without deleting previous tire marks on the road.
   */
  public breakRibbons(): void {
    this.ring.breakRibbons();
  }

  /**
   * Breaks ribbons and clears all skidmark geometry cleanly.
   */
  public reset(): void {
    this.ring.reset();
    this.posAttr.needsUpdate = true;
    this.colorAttr.needsUpdate = true;
    this.geometry.setDrawRange(0, 0);
    this.mesh.visible = false;
  }

  /**
   * Stamps a short standalone brake lockup mark into the shared 1-Draw-Call ring buffer (0 GC).
   */
  public emitShortSkidMark(
    x0: number,
    y0: number,
    z0: number,
    x1: number,
    y1: number,
    z1: number,
    tireWidth = 0.24,
    alpha = 0.55
  ): void {
    if (this.disposed) return;
    this.ring.emitExternalQuad(x0, y0, z0, x1, y1, z1, tireWidth, alpha, 'road');
    this.posAttr.needsUpdate = true;
    this.uvAttr.needsUpdate = true;
    this.colorAttr.needsUpdate = true;
    this.geometry.setDrawRange(0, this.ring.activeSegmentCount * 6);
    this.mesh.visible = this.ring.activeSegmentCount > 0;
  }

  public getActiveSegmentCount(): number {
    return this.ring.activeSegmentCount;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    this.mesh.parent?.remove(this.mesh);
    this.geometry.dispose();
    this.material.dispose();
    this.treadTexture.dispose();
  }
}
