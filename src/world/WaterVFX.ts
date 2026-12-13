import * as THREE from 'three';

export interface WaterVFXOptions {
  isMobile?: boolean;
}

interface SplashParticle {
  active: boolean;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  age: number;
  maxAge: number;
  startScale: number;
  endScale: number;
  rotation: number;
  rotSpeed: number;
  gravity: number;
  isBubble: boolean;
  floorY: number;
}

interface RippleRing {
  active: boolean;
  x: number;
  y: number;
  z: number;
  age: number;
  maxAge: number;
  startRadius: number;
  endRadius: number;
  alpha: number;
}

function createSplashTexture(): THREE.CanvasTexture {
  if (typeof document === 'undefined') {
    const data = new Uint8Array([255, 255, 255, 255]);
    const tex = new THREE.DataTexture(data, 1, 1);
    tex.needsUpdate = true;
    return tex as unknown as THREE.CanvasTexture;
  }
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.clearRect(0, 0, size, size);
    // Soft airy seafoam spray puff with crisp inner mist droplets
    const grad = ctx.createRadialGradient(64, 64, 6, 64, 64, 58);
    grad.addColorStop(0.0, 'rgba(255, 255, 255, 0.96)');
    grad.addColorStop(0.32, 'rgba(235, 250, 255, 0.72)');
    grad.addColorStop(0.68, 'rgba(205, 240, 252, 0.28)');
    grad.addColorStop(1.0, 'rgba(190, 232, 248, 0.0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);

    // Subtle organic spray droplets around outer rim
    const drops: Array<[number, number, number, number]> = [
      [42, 46, 11, 0.55],
      [84, 50, 9, 0.5],
      [54, 86, 12, 0.45],
      [78, 82, 8, 0.45],
      [64, 34, 9, 0.5],
      [34, 70, 7, 0.35],
      [92, 68, 7, 0.35],
    ];
    for (let i = 0; i < drops.length; i++) {
      const [dx, dy, r, a] = drops[i];
      const dg = ctx.createRadialGradient(dx, dy, 1, dx, dy, r);
      dg.addColorStop(0, `rgba(255, 255, 255, ${a})`);
      dg.addColorStop(1, 'rgba(255, 255, 255, 0)');
      ctx.fillStyle = dg;
      ctx.beginPath();
      ctx.arc(dx, dy, r, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function createRippleRingTexture(): THREE.CanvasTexture {
  if (typeof document === 'undefined') {
    const data = new Uint8Array([255, 255, 255, 255]);
    const tex = new THREE.DataTexture(data, 1, 1);
    tex.needsUpdate = true;
    return tex as unknown as THREE.CanvasTexture;
  }
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.clearRect(0, 0, size, size);
    const cx = size * 0.5;
    const cy = size * 0.5;

    // Crisp outer foam ring + fainter secondary inner ripple ring
    const ringGrad = ctx.createRadialGradient(cx, cy, size * 0.16, cx, cy, size * 0.49);
    ringGrad.addColorStop(0.0, 'rgba(255, 255, 255, 0.0)');
    ringGrad.addColorStop(0.32, 'rgba(225, 248, 255, 0.0)');
    ringGrad.addColorStop(0.42, 'rgba(235, 252, 255, 0.38)');
    ringGrad.addColorStop(0.5, 'rgba(235, 252, 255, 0.0)');
    ringGrad.addColorStop(0.7, 'rgba(240, 252, 255, 0.0)');
    ringGrad.addColorStop(0.82, 'rgba(255, 255, 255, 0.88)');
    ringGrad.addColorStop(0.91, 'rgba(235, 250, 255, 0.48)');
    ringGrad.addColorStop(1.0, 'rgba(220, 245, 255, 0.0)');

    ctx.fillStyle = ringGrad;
    ctx.fillRect(0, 0, size, size);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Ultra-lightweight Water VFX system using strictly 2 GPU Draw Calls total:
 * 1) InstancedMesh spray/splash/bubble billboard pool (150 desktop / 65 mobile)
 * 2) InstancedMesh expanding water surface ripple rings (90 desktop / 45 mobile)
 * Zero heap allocations inside update(dt) and all spawn*() methods.
 */
export class WaterVFX {
  public readonly root = new THREE.Group();

  private readonly splashCapacity: number;
  private readonly rippleCapacity: number;
  private readonly splashes: SplashParticle[] = [];
  private readonly ripples: RippleRing[] = [];
  private splashCursor = 0;
  private rippleCursor = 0;

  private readonly splashGeo: THREE.PlaneGeometry;
  private readonly splashMat: THREE.MeshBasicMaterial;
  private readonly splashMesh: THREE.InstancedMesh;
  private readonly splashTex: THREE.CanvasTexture;

  private readonly rippleGeo: THREE.PlaneGeometry;
  private readonly rippleMat: THREE.MeshBasicMaterial;
  private readonly rippleMesh: THREE.InstancedMesh;
  private readonly rippleTex: THREE.CanvasTexture;

  // Deterministic lightweight LCG for zero-GC spray jitter
  private rngState = 133742;

  // Day/Night synced tint color
  private readonly baseTint = new THREE.Color(0xf4fbff);
  private readonly colorScratch = new THREE.Color();
  private readonly posScratch = new THREE.Vector3();
  private readonly scaleScratch = new THREE.Vector3();
  private readonly quatScratch = new THREE.Quaternion();
  private readonly spinQuatScratch = new THREE.Quaternion();
  private readonly flatQuat = new THREE.Quaternion();
  private readonly zAxis = new THREE.Vector3(0, 0, 1);
  private readonly matScratch = new THREE.Matrix4();
  private readonly zeroMat = new THREE.Matrix4().makeScale(0, 0, 0);

  private activeSplashCount = 0;
  private activeRippleCount = 0;
  private disposed = false;

  constructor(scene: THREE.Scene, options: WaterVFXOptions = {}) {
    this.root.name = 'WaterVFXRoot';
    const isMobile = options.isMobile ?? false;
    this.splashCapacity = isMobile ? 65 : 150;
    this.rippleCapacity = isMobile ? 45 : 90;

    // 1. Splash / Spray / Bubble Billboards (1 Draw Call)
    this.splashTex = createSplashTexture();
    this.splashGeo = new THREE.PlaneGeometry(1, 1);
    this.splashMat = new THREE.MeshBasicMaterial({
      map: this.splashTex,
      color: 0xffffff,
      transparent: true,
      opacity: 0.85,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.splashMesh = new THREE.InstancedMesh(this.splashGeo, this.splashMat, this.splashCapacity);
    this.splashMesh.name = 'WaterSplashInstancedPool';
    this.splashMesh.frustumCulled = false;
    this.splashMesh.renderOrder = 14;
    this.splashMesh.count = 0;

    for (let i = 0; i < this.splashCapacity; i++) {
      this.splashes.push({
        active: false,
        x: 0,
        y: -999,
        z: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        age: 0,
        maxAge: 1,
        startScale: 0.4,
        endScale: 1.5,
        rotation: 0,
        rotSpeed: 0,
        gravity: 9.8,
        isBubble: false,
        floorY: -10,
      });
      this.splashMesh.setMatrixAt(i, this.zeroMat);
      this.splashMesh.setColorAt(i, this.baseTint);
    }
    this.splashMesh.instanceMatrix.needsUpdate = true;
    if (this.splashMesh.instanceColor) {
      this.splashMesh.instanceColor.needsUpdate = true;
    }

    // 2. Expanding Water Surface Ripple Rings (1 Draw Call)
    this.rippleTex = createRippleRingTexture();
    this.rippleGeo = new THREE.PlaneGeometry(1, 1);
    this.rippleGeo.rotateX(-Math.PI / 2);
    this.rippleMat = new THREE.MeshBasicMaterial({
      map: this.rippleTex,
      color: 0xffffff,
      transparent: true,
      opacity: 0.68,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
    this.rippleMesh = new THREE.InstancedMesh(this.rippleGeo, this.rippleMat, this.rippleCapacity);
    this.rippleMesh.name = 'WaterRippleInstancedPool';
    this.rippleMesh.frustumCulled = false;
    this.rippleMesh.renderOrder = 13;
    this.rippleMesh.count = 0;

    for (let i = 0; i < this.rippleCapacity; i++) {
      this.ripples.push({
        active: false,
        x: 0,
        y: -999,
        z: 0,
        age: 0,
        maxAge: 1,
        startRadius: 0.4,
        endRadius: 2.5,
        alpha: 0.8,
      });
      this.rippleMesh.setMatrixAt(i, this.zeroMat);
      this.rippleMesh.setColorAt(i, this.baseTint);
    }
    this.rippleMesh.instanceMatrix.needsUpdate = true;
    if (this.rippleMesh.instanceColor) {
      this.rippleMesh.instanceColor.needsUpdate = true;
    }

    this.root.add(this.splashMesh, this.rippleMesh);
    scene.add(this.root);
  }

  private rand(): number {
    this.rngState = (this.rngState * 1664525 + 1013904223) >>> 0;
    return this.rngState / 4294967296;
  }

  private allocSplash(): SplashParticle {
    const p = this.splashes[this.splashCursor];
    this.splashCursor = (this.splashCursor + 1) % this.splashCapacity;
    p.active = true;
    p.age = 0;
    return p;
  }

  private allocRipple(): RippleRing {
    const r = this.ripples[this.rippleCursor];
    this.rippleCursor = (this.rippleCursor + 1) % this.rippleCapacity;
    r.active = true;
    r.age = 0;
    return r;
  }

  /**
   * Synchronizes splash & ripple tint with DayNightCycle (bright white day, warm gold sunset, silver-blue night).
   */
  public syncEnvironment(sunColor: THREE.Color, fogColor: THREE.Color, nightFactor: number): void {
    if (this.disposed) return;
    const nf = nightFactor < 0 ? 0 : nightFactor > 1 ? 1 : nightFactor;
    // Day: luminous crisp white with subtle solar warmth; Night: soft moonlit silver-blue
    const dayR = 0.88 + sunColor.r * 0.14;
    const dayG = 0.94 + sunColor.g * 0.08;
    const dayB = 0.98 + sunColor.b * 0.04;
    const nightR = 0.34 + fogColor.r * 0.45;
    const nightG = 0.46 + fogColor.g * 0.48;
    const nightB = 0.58 + fogColor.b * 0.52;

    this.baseTint.setRGB(
      dayR + (nightR - dayR) * nf,
      dayG + (nightG - dayG) * nf,
      dayB + (nightB - dayB) * nf
    );
    this.splashMat.opacity = 0.84 - nf * 0.24;
    this.rippleMat.opacity = 0.68 - nf * 0.24;
  }

  /**
   * Dramatic water plume & expanding rings when a vehicle slams into water (e.g., jumping off the pier!).
   */
  public spawnCarSplash(x: number, waterY: number, z: number, impactSpeedMs: number): void {
    if (this.disposed) return;
    const strength = Math.min(1.6, Math.max(0.45, impactSpeedMs / 8.5));
    const count = Math.round((this.splashCapacity > 80 ? 28 : 14) * Math.min(1.25, strength));

    for (let i = 0; i < count; i++) {
      const p = this.allocSplash();
      const angle = this.rand() * Math.PI * 2;
      const radial = (1.6 + this.rand() * 4.4) * strength;
      const offsetR = 0.35 + this.rand() * 1.35;
      p.x = x + Math.cos(angle) * offsetR;
      p.y = waterY + 0.15 + this.rand() * 0.45;
      p.z = z + Math.sin(angle) * offsetR;
      p.vx = Math.cos(angle) * radial;
      p.vy = (3.8 + this.rand() * 5.2) * strength;
      p.vz = Math.sin(angle) * radial;
      p.maxAge = 0.62 + this.rand() * 0.48;
      p.startScale = (0.75 + this.rand() * 0.55) * strength;
      p.endScale = (2.4 + this.rand() * 1.45) * strength;
      p.rotation = this.rand() * Math.PI * 2;
      p.rotSpeed = (this.rand() - 0.5) * 3.2;
      p.gravity = 11.2;
      p.isBubble = false;
      p.floorY = waterY - 0.3;
    }

    // Concentric shockwave foam rings
    for (let k = 0; k < 3; k++) {
      this.spawnRipple(
        x + (this.rand() - 0.5) * 1.2,
        waterY,
        z + (this.rand() - 0.5) * 1.2,
        1.6 + k * 0.7,
        (7.5 + k * 2.6) * strength,
        1.35 + k * 0.35
      );
    }
  }

  /**
   * Rooster-tail spray behind tires driving through shallow beachfront surf.
   */
  public spawnWheelSpray(
    x: number,
    waterY: number,
    z: number,
    carVx: number,
    carVz: number,
    intensity01: number
  ): void {
    if (this.disposed) return;
    const count = intensity01 > 0.55 ? 2 : 1;
    for (let i = 0; i < count; i++) {
      const p = this.allocSplash();
      const spreadX = (this.rand() - 0.5) * 1.6;
      const spreadZ = (this.rand() - 0.5) * 1.6;
      p.x = x + (this.rand() - 0.5) * 0.25;
      p.y = waterY + 0.08;
      p.z = z + (this.rand() - 0.5) * 0.25;
      p.vx = -carVx * 0.18 + spreadX;
      p.vy = 1.6 + intensity01 * 2.6 + this.rand() * 1.1;
      p.vz = -carVz * 0.18 + spreadZ;
      p.maxAge = 0.36 + this.rand() * 0.28;
      p.startScale = 0.34 + intensity01 * 0.24;
      p.endScale = 1.05 + intensity01 * 0.85;
      p.rotation = this.rand() * Math.PI * 2;
      p.rotSpeed = (this.rand() - 0.5) * 3.8;
      p.gravity = 9.5;
      p.isBubble = false;
      p.floorY = waterY - 0.2;
    }
  }

  /**
   * Splash burst for pier dives, wading footsteps, or freestyle crawl strokes.
   */
  public spawnPlayerSplash(x: number, waterY: number, z: number, intensity01: number): void {
    if (this.disposed) return;
    const clamped = Math.min(1.5, Math.max(0.15, intensity01));
    const count = clamped > 0.75 ? (this.splashCapacity > 80 ? 12 : 6) : clamped > 0.35 ? 3 : 1;

    for (let i = 0; i < count; i++) {
      const p = this.allocSplash();
      const angle = this.rand() * Math.PI * 2;
      const speed = (0.7 + this.rand() * 1.9) * clamped;
      p.x = x + Math.cos(angle) * 0.22;
      p.y = waterY + 0.08;
      p.z = z + Math.sin(angle) * 0.22;
      p.vx = Math.cos(angle) * speed;
      p.vy = (1.35 + this.rand() * 2.8) * clamped;
      p.vz = Math.sin(angle) * speed;
      p.maxAge = 0.32 + this.rand() * 0.32;
      p.startScale = 0.24 + clamped * 0.25;
      p.endScale = 0.78 + clamped * 0.72;
      p.rotation = this.rand() * Math.PI * 2;
      p.rotSpeed = (this.rand() - 0.5) * 3.0;
      p.gravity = 10.2;
      p.isBubble = false;
      p.floorY = waterY - 0.2;
    }

    if (clamped > 0.6) {
      this.spawnRipple(x, waterY, z, 0.5, 2.8 + clamped * 2.4, 1.0 + clamped * 0.4);
    }
  }

  /**
   * Rising bubbles / white steam puffs escaping from a flooded vehicle hood underwater or at surface.
   */
  public spawnEngineBubbles(x: number, y: number, z: number, waterY: number): void {
    if (this.disposed) return;
    const count = 2;
    for (let i = 0; i < count; i++) {
      const p = this.allocSplash();
      p.x = x + (this.rand() - 0.5) * 0.7;
      p.y = y + (this.rand() - 0.5) * 0.15;
      p.z = z + (this.rand() - 0.5) * 0.7;
      p.vx = (this.rand() - 0.5) * 0.45;
      p.vy = 1.15 + this.rand() * 1.1;
      p.vz = (this.rand() - 0.5) * 0.45;
      p.maxAge = 0.85 + this.rand() * 0.65;
      p.startScale = 0.22 + this.rand() * 0.14;
      p.endScale = 0.95 + this.rand() * 0.45;
      p.rotation = this.rand() * Math.PI * 2;
      p.rotSpeed = (this.rand() - 0.5) * 1.5;
      p.gravity = -0.35; // gentle upward buoyancy
      p.isBubble = true;
      p.floorY = waterY + 1.6;
    }
  }

  /**
   * Spawns an expanding foam ripple ring directly on the water surface.
   */
  public spawnRipple(
    x: number,
    waterY: number,
    z: number,
    startRadius = 0.45,
    endRadius = 2.6,
    duration = 1.15
  ): void {
    if (this.disposed) return;
    const r = this.allocRipple();
    r.x = x;
    r.y = waterY + 0.045;
    r.z = z;
    r.startRadius = startRadius;
    r.endRadius = endRadius;
    r.maxAge = Math.max(0.25, duration);
    r.alpha = 0.85;
  }

  public getActiveParticleCount(): number {
    return this.activeSplashCount + this.activeRippleCount;
  }

  /**
   * Steps all active splashes and expanding ripples with strictly ZERO heap allocations.
   */
  public update(dt: number, camera: THREE.Camera): void {
    if (this.disposed || dt <= 0) return;

    const camQuat = camera.quaternion;
    let splashWriteIdx = 0;

    for (let i = 0; i < this.splashCapacity; i++) {
      const p = this.splashes[i];
      if (!p.active) continue;

      p.age += dt;
      if (p.age >= p.maxAge) {
        p.active = false;
        continue;
      }

      const lifeT = p.age / p.maxAge;
      const drag = Math.exp((p.isBubble ? -1.4 : -2.2) * dt);
      p.vx *= drag;
      p.vz *= drag;
      p.vy -= p.gravity * dt;

      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;
      p.rotation += p.rotSpeed * dt;

      if (!p.isBubble && p.y < p.floorY && p.vy < 0) {
        p.active = false;
        continue;
      }

      const baseScale = p.startScale + (p.endScale - p.startScale) * (1 - (1 - lifeT) * (1 - lifeT));
      const popIn = Math.sin(Math.min(1, lifeT * 5.0) * Math.PI * 0.5);
      const shrinkOut = 1 - lifeT * lifeT;
      const scale = Math.max(0.01, baseScale * popIn * (0.28 + 0.72 * shrinkOut));

      this.posScratch.set(p.x, p.y, p.z);
      this.spinQuatScratch.setFromAxisAngle(this.zAxis, p.rotation);
      this.quatScratch.copy(camQuat).multiply(this.spinQuatScratch);
      this.scaleScratch.set(scale, scale, 1);
      this.matScratch.compose(this.posScratch, this.quatScratch, this.scaleScratch);
      this.splashMesh.setMatrixAt(splashWriteIdx, this.matScratch);

      // Keep seafoam/bubbles luminous white (avoid darkening RGB under NormalBlending)
      const brightness = 0.86 + 0.14 * shrinkOut;
      this.colorScratch.setRGB(
        this.baseTint.r * brightness,
        this.baseTint.g * brightness,
        this.baseTint.b * brightness
      );
      this.splashMesh.setColorAt(splashWriteIdx, this.colorScratch);
      splashWriteIdx++;
    }

    this.activeSplashCount = splashWriteIdx;
    this.splashMesh.count = splashWriteIdx;
    if (splashWriteIdx > 0) {
      this.splashMesh.instanceMatrix.needsUpdate = true;
      if (this.splashMesh.instanceColor) {
        this.splashMesh.instanceColor.needsUpdate = true;
      }
    }

    let rippleWriteIdx = 0;
    for (let i = 0; i < this.rippleCapacity; i++) {
      const r = this.ripples[i];
      if (!r.active) continue;

      r.age += dt;
      if (r.age >= r.maxAge) {
        r.active = false;
        continue;
      }

      const t = r.age / r.maxAge;
      const easeOut = 1 - (1 - t) * (1 - t);
      const radius = r.startRadius + (r.endRadius - r.startRadius) * easeOut;
      const fade = Math.min(1, t * 5.0) * (1 - t) * (1 - t);

      this.posScratch.set(r.x, r.y, r.z);
      this.scaleScratch.set(radius * 2, 1, radius * 2);
      this.matScratch.compose(this.posScratch, this.flatQuat, this.scaleScratch);
      this.rippleMesh.setMatrixAt(rippleWriteIdx, this.matScratch);

      // Under AdditiveBlending, scaling RGB toward 0 fades crisp white seafoam smoothly to invisible
      const lum = fade * 0.92;
      this.colorScratch.setRGB(
        this.baseTint.r * lum,
        this.baseTint.g * lum,
        this.baseTint.b * lum
      );
      this.rippleMesh.setColorAt(rippleWriteIdx, this.colorScratch);
      rippleWriteIdx++;
    }

    this.activeRippleCount = rippleWriteIdx;
    this.rippleMesh.count = rippleWriteIdx;
    if (rippleWriteIdx > 0) {
      this.rippleMesh.instanceMatrix.needsUpdate = true;
      if (this.rippleMesh.instanceColor) {
        this.rippleMesh.instanceColor.needsUpdate = true;
      }
    }
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.splashGeo.dispose();
    this.splashMat.dispose();
    this.splashTex.dispose();
    this.rippleGeo.dispose();
    this.rippleMat.dispose();
    this.rippleTex.dispose();
    this.root.clear();
    this.root.parent?.remove(this.root);
  }
}
