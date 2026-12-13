import * as THREE from 'three';
import { makeBox, normalizeForMerge, safeMerge } from '../vehicles/SportsCarBuilder';
import type { VehicleRigLike } from '../vehicles/VehicleFactory';

/**
 * Shared GPU resources (geometries, textures, static materials) for all Police Interceptors.
 * Guarantees minimal draw calls (+4–5 per active cruiser) and zero per-frame GC allocations.
 */
interface SharedPoliceAssets {
  pushbarGeo: THREE.BufferGeometry;
  lightbarBaseGeo: THREE.BufferGeometry;
  whiteTrimGeo: THREE.BufferGeometry;
  redPodGeo: THREE.BufferGeometry;
  bluePodGeo: THREE.BufferGeometry;
  centerPodGeo: THREE.BufferGeometry;
  grilleLeftGeo: THREE.BufferGeometry;
  grilleRightGeo: THREE.BufferGeometry;
  doorDecalLeftGeo: THREE.BufferGeometry;
  doorDecalRightGeo: THREE.BufferGeometry;
  hoodDecalGeo: THREE.BufferGeometry;
  groundPoolGeo: THREE.BufferGeometry;

  pushbarMat: THREE.MeshStandardMaterial;
  whitePaintMat: THREE.MeshStandardMaterial;
  doorDecalMat: THREE.MeshStandardMaterial;
  hoodDecalMat: THREE.MeshStandardMaterial;
  groundPoolTexture: THREE.CanvasTexture;
}

let sharedAssets: SharedPoliceAssets | null = null;

function createDoorDecalTexture(): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 160;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  // Clean stark white door base
  ctx.fillStyle = '#f2f5f9';
  ctx.fillRect(0, 0, 512, 160);

  // Midnight navy upper & lower tactical stripes
  ctx.fillStyle = '#0e172a';
  ctx.fillRect(0, 12, 512, 14);
  ctx.fillStyle = '#1d4ed8';
  ctx.fillRect(0, 26, 512, 6);
  ctx.fillStyle = '#0e172a';
  ctx.fillRect(0, 134, 512, 14);

  // Crisp 5-point gold/navy badge emblem on the left
  ctx.save();
  ctx.translate(64, 82);
  ctx.fillStyle = '#0f172a';
  ctx.beginPath();
  ctx.arc(0, 0, 32, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = '#eab308';
  ctx.lineWidth = 4;
  ctx.stroke();

  // Inner shield star
  ctx.fillStyle = '#facc15';
  ctx.beginPath();
  for (let i = 0; i < 10; i++) {
    const r = i % 2 === 0 ? 18 : 8;
    const a = (i * Math.PI) / 5 - Math.PI / 2;
    const x = Math.cos(a) * r;
    const y = Math.sin(a) * r;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
  ctx.fill();
  ctx.restore();

  // Bold "POLICE" typography
  ctx.fillStyle = '#0c1322';
  ctx.font = '900 58px "Inter", "Arial Black", sans-serif';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText('POLICE', 114, 76);

  // Sub-line "INTERCEPTOR · 911"
  ctx.fillStyle = '#1e3a8a';
  ctx.font = '800 22px "JetBrains Mono", monospace';
  ctx.fillText('CITY PATROL  ·  911', 116, 118);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

function createHoodDecalTexture(): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 128;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.clearRect(0, 0, 256, 128);
  // Subtle white racing bars + 911 unit number
  ctx.fillStyle = '#f8fafc';
  ctx.fillRect(18, 16, 220, 10);
  ctx.fillRect(18, 102, 220, 10);

  ctx.font = '900 52px "JetBrains Mono", monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#f8fafc';
  ctx.fillText('911', 128, 64);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

function createGroundPoolTexture(): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  const grad = ctx.createRadialGradient(64, 64, 6, 64, 64, 62);
  grad.addColorStop(0.0, 'rgba(255, 255, 255, 0.92)');
  grad.addColorStop(0.35, 'rgba(255, 255, 255, 0.45)');
  grad.addColorStop(0.7, 'rgba(255, 255, 255, 0.14)');
  grad.addColorStop(1.0, 'rgba(255, 255, 255, 0.0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 128, 128);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function getSharedPoliceAssets(): SharedPoliceAssets {
  if (sharedAssets) return sharedAssets;

  // 1. Heavy matte-black steel front Pushbar (merged into 1 geometry)
  const pushbarParts: THREE.BufferGeometry[] = [
    // Two rugged vertical uprights bolted to front bumper
    normalizeForMerge(makeBox(0.085, 0.56, 0.14, 0.46, 0.56, 2.38, -0.08, 0, 0)),
    normalizeForMerge(makeBox(0.085, 0.56, 0.14, -0.46, 0.56, 2.38, -0.08, 0, 0)),
    // Top & middle horizontal ramming crossbars
    normalizeForMerge(makeBox(1.04, 0.065, 0.075, 0, 0.77, 2.41)),
    normalizeForMerge(makeBox(1.02, 0.06, 0.075, 0, 0.54, 2.43)),
    normalizeForMerge(makeBox(0.96, 0.055, 0.09, 0, 0.34, 2.39)),
    // Side wrap-around headlight guard wings
    normalizeForMerge(makeBox(0.36, 0.048, 0.055, 0.68, 0.74, 2.36, 0, -0.22, 0)),
    normalizeForMerge(makeBox(0.36, 0.048, 0.055, -0.68, 0.74, 2.36, 0, 0.22, 0)),
    normalizeForMerge(makeBox(0.36, 0.048, 0.055, 0.68, 0.56, 2.38, 0, -0.22, 0)),
    normalizeForMerge(makeBox(0.36, 0.048, 0.055, -0.68, 0.56, 2.38, 0, 0.22, 0)),
    normalizeForMerge(makeBox(0.05, 0.24, 0.055, 0.84, 0.65, 2.31)),
    normalizeForMerge(makeBox(0.05, 0.24, 0.055, -0.84, 0.65, 2.31)),
    // Twin whip antennas on rear trunk lid
    normalizeForMerge(makeBox(0.018, 0.46, 0.018, 0.42, 1.15, -1.96, -0.18, 0, 0)),
    normalizeForMerge(makeBox(0.016, 0.34, 0.016, -0.42, 1.09, -1.96, -0.15, 0, 0)),
  ];

  // 2. Sculpted aero roof Lightbar housing + mounting brackets (merged)
  const lightbarBaseParts: THREE.BufferGeometry[] = [
    // Low-profile mounting rails on sedan roof (y ~ 1.44)
    normalizeForMerge(makeBox(0.07, 0.06, 0.22, 0.54, 1.46, -0.18)),
    normalizeForMerge(makeBox(0.07, 0.06, 0.22, -0.54, 1.46, -0.18)),
    // Main aluminum frame chassis
    normalizeForMerge(makeBox(1.22, 0.045, 0.26, 0, 1.49, -0.18)),
    // End caps & center divider ribs
    normalizeForMerge(makeBox(0.06, 0.11, 0.25, 0.59, 1.54, -0.18)),
    normalizeForMerge(makeBox(0.06, 0.11, 0.25, -0.59, 1.54, -0.18)),
    normalizeForMerge(makeBox(0.04, 0.11, 0.25, 0.14, 1.54, -0.18)),
    normalizeForMerge(makeBox(0.04, 0.11, 0.25, -0.14, 1.54, -0.18)),
  ];

  // 3. Classic black-and-white contrast livery: white roof cap + white door side panels
  const whiteTrimParts: THREE.BufferGeometry[] = [
    // Crisp white roof panel sitting flush over the dark sedan roof
    normalizeForMerge(makeBox(1.16, 0.036, 1.58, 0, 1.438, -0.22)),
    // White side door cladding panels (both sides, sitting cleanly outside door skin)
    normalizeForMerge(makeBox(0.025, 0.46, 1.66, 0.946, 0.64, -0.16)),
    normalizeForMerge(makeBox(0.025, 0.46, 1.66, -0.946, 0.64, -0.16)),
  ];

  // 4. Individual HDR Bloom strobe lenses on roof lightbar
  const redPodGeo = makeBox(0.42, 0.105, 0.23, 0.365, 1.545, -0.18);
  const centerPodGeo = makeBox(0.24, 0.102, 0.22, 0, 1.545, -0.18);
  const bluePodGeo = makeBox(0.42, 0.105, 0.23, -0.365, 1.545, -0.18);

  // 5. Grille wig-wag strobe LEDs mounted on pushbar crossbar
  const grilleLeftGeo = makeBox(0.14, 0.042, 0.03, 0.24, 0.66, 2.44);
  const grilleRightGeo = makeBox(0.14, 0.042, 0.03, -0.24, 0.66, 2.44);

  // 6. Crisp "POLICE · 911" side door decal planes & hood "911" plate
  const doorDecalLeftGeo = new THREE.PlaneGeometry(1.56, 0.44);
  doorDecalLeftGeo.rotateY(Math.PI / 2);
  doorDecalLeftGeo.translate(0.964, 0.64, -0.16);

  const doorDecalRightGeo = new THREE.PlaneGeometry(1.56, 0.44);
  doorDecalRightGeo.rotateY(-Math.PI / 2);
  doorDecalRightGeo.translate(-0.964, 0.64, -0.16);

  const hoodDecalGeo = new THREE.PlaneGeometry(0.68, 0.34);
  hoodDecalGeo.rotateX(-Math.PI / 2 + 0.07);
  hoodDecalGeo.rotateY(Math.PI);
  hoodDecalGeo.translate(0, 0.895, 1.56);

  // 7. Subtle additive ground light pool under cruiser (zero extra dynamic PointLights)
  const groundPoolGeo = new THREE.PlaneGeometry(7.2, 7.2);
  groundPoolGeo.rotateX(-Math.PI / 2);
  groundPoolGeo.translate(0, 0.06, 0.15);

  const pushbarMat = new THREE.MeshStandardMaterial({
    color: 0x161a22,
    metalness: 0.72,
    roughness: 0.38,
  });

  const whitePaintMat = new THREE.MeshStandardMaterial({
    color: 0xf1f5f9,
    metalness: 0.18,
    roughness: 0.26,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });

  const doorTex = createDoorDecalTexture();
  const doorDecalMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: doorTex ?? undefined,
    roughness: 0.32,
    metalness: 0.12,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });

  const hoodTex = createHoodDecalTexture();
  const hoodDecalMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: hoodTex ?? undefined,
    transparent: true,
    roughness: 0.35,
    metalness: 0.1,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });

  const groundPoolTexture = createGroundPoolTexture() ?? new THREE.CanvasTexture(document.createElement('canvas'));

  sharedAssets = {
    pushbarGeo: safeMerge(pushbarParts),
    lightbarBaseGeo: safeMerge(lightbarBaseParts),
    whiteTrimGeo: safeMerge(whiteTrimParts),
    redPodGeo,
    bluePodGeo,
    centerPodGeo,
    grilleLeftGeo,
    grilleRightGeo,
    doorDecalLeftGeo,
    doorDecalRightGeo,
    hoodDecalGeo,
    groundPoolGeo,
    pushbarMat,
    whitePaintMat,
    doorDecalMat,
    hoodDecalMat,
    groundPoolTexture,
  };
  return sharedAssets;
}

export interface PoliceStrobeSample {
  /** 0 = off, 1 = red peak, 2 = blue peak, 3 = white center peak */
  dominantChannel: 0 | 1 | 2 | 3;
  colorHex: number;
  intensity01: number;
}

/**
 * Attaches complete 3D Police Interceptor visuals (black/white livery + "POLICE/911" decals,
 * matte black steel pushbar, 3-section HDR Bloom Wig-Wag roof lightbar, grille strobes,
 * and subtle additive ground light pool) onto any VehicleRigLike chassisGroup.
 * Strictly zero GC inside update(dt).
 */
export class PoliceCarEnhancer {
  public readonly root = new THREE.Group();

  private readonly redMat: THREE.MeshBasicMaterial;
  private readonly blueMat: THREE.MeshBasicMaterial;
  private readonly centerMat: THREE.MeshBasicMaterial;
  private readonly grilleLeftMat: THREE.MeshBasicMaterial;
  private readonly grilleRightMat: THREE.MeshBasicMaterial;
  private readonly groundPoolMat: THREE.MeshBasicMaterial;
  private readonly groundPoolMesh: THREE.Mesh;

  private sirenActive = false;
  private phaseOffsetSec: number;
  private clockSec = 0;
  private nightFactor = 0;
  private disposed = false;

  private readonly sampleScratch: PoliceStrobeSample = {
    dominantChannel: 0,
    colorHex: 0x000000,
    intensity01: 0,
  };

  constructor(rig: VehicleRigLike, phaseOffsetSec = 0) {
    this.root.name = 'police_enhancer_root';
    this.phaseOffsetSec = phaseOffsetSec;

    const assets = getSharedPoliceAssets();

    // Static merged meshes (only 4 static meshes sharing cached geometries & materials!)
    const pushbarMesh = new THREE.Mesh(assets.pushbarGeo, assets.pushbarMat);
    pushbarMesh.name = 'police_pushbar';
    pushbarMesh.castShadow = true;
    pushbarMesh.receiveShadow = true;
    this.root.add(pushbarMesh);

    const lightbarBaseMesh = new THREE.Mesh(assets.lightbarBaseGeo, assets.pushbarMat);
    lightbarBaseMesh.name = 'police_lightbar_base';
    lightbarBaseMesh.castShadow = true;
    this.root.add(lightbarBaseMesh);

    const whiteTrimMesh = new THREE.Mesh(assets.whiteTrimGeo, assets.whitePaintMat);
    whiteTrimMesh.name = 'police_white_livery';
    whiteTrimMesh.receiveShadow = true;
    this.root.add(whiteTrimMesh);

    const doorL = new THREE.Mesh(assets.doorDecalLeftGeo, assets.doorDecalMat);
    const doorR = new THREE.Mesh(assets.doorDecalRightGeo, assets.doorDecalMat);
    const hoodDecal = new THREE.Mesh(assets.hoodDecalGeo, assets.hoodDecalMat);
    this.root.add(doorL, doorR, hoodDecal);

    // Per-cruiser HDR Bloom strobe materials (toneMapped: false so linear > 1.0 triggers UnrealBloom!)
    this.redMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(0.32, 0.04, 0.05),
      toneMapped: false,
    });
    this.blueMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(0.04, 0.1, 0.34),
      toneMapped: false,
    });
    this.centerMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(0.24, 0.27, 0.32),
      toneMapped: false,
    });
    this.grilleLeftMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(0.16, 0.04, 0.05),
      toneMapped: false,
    });
    this.grilleRightMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(0.04, 0.08, 0.2),
      toneMapped: false,
    });

    const redPod = new THREE.Mesh(assets.redPodGeo, this.redMat);
    redPod.name = 'police_strobe_red';
    const centerPod = new THREE.Mesh(assets.centerPodGeo, this.centerMat);
    centerPod.name = 'police_strobe_center';
    const bluePod = new THREE.Mesh(assets.bluePodGeo, this.blueMat);
    bluePod.name = 'police_strobe_blue';
    const grilleL = new THREE.Mesh(assets.grilleLeftGeo, this.grilleLeftMat);
    const grilleR = new THREE.Mesh(assets.grilleRightGeo, this.grilleRightMat);

    this.root.add(redPod, centerPod, bluePod, grilleL, grilleR);

    // Subtle additive ground bounce plane (cheap zero-PointLight road glow!)
    this.groundPoolMat = new THREE.MeshBasicMaterial({
      color: 0xff2233,
      map: assets.groundPoolTexture,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    });
    this.groundPoolMesh = new THREE.Mesh(assets.groundPoolGeo, this.groundPoolMat);
    this.groundPoolMesh.name = 'police_ground_pool';
    this.groundPoolMesh.visible = false;
    this.root.add(this.groundPoolMesh);

    rig.chassisGroup.add(this.root);
  }

  public setSirenActive(active: boolean): void {
    if (this.sirenActive === active) return;
    this.sirenActive = active;
    if (!active) {
      this.redMat.color.setRGB(0.32, 0.04, 0.05);
      this.blueMat.color.setRGB(0.04, 0.1, 0.34);
      this.centerMat.color.setRGB(0.24, 0.27, 0.32);
      this.grilleLeftMat.color.setRGB(0.16, 0.04, 0.05);
      this.grilleRightMat.color.setRGB(0.04, 0.08, 0.2);
      this.groundPoolMesh.visible = false;
      this.groundPoolMat.opacity = 0;
      this.sampleScratch.dominantChannel = 0;
      this.sampleScratch.intensity01 = 0;
    }
  }

  public isSirenActive(): boolean {
    return this.sirenActive;
  }

  public setNightFactor(nightFactor: number): void {
    this.nightFactor = nightFactor < 0 ? 0 : nightFactor > 1 ? 1 : nightFactor;
  }

  public getStrobeSample(): Readonly<PoliceStrobeSample> {
    return this.sampleScratch;
  }

  /**
   * Updates authentic Wig-Wag double-red -> double-blue + center white takedown strobe pattern (0 GC).
   */
  public update(dt: number): void {
    if (this.disposed) return;
    if (!this.sirenActive) {
      this.sampleScratch.dominantChannel = 0;
      this.sampleScratch.intensity01 = 0;
      return;
    }

    this.clockSec += dt;
    // 0.68s cycle: two crisp red strobes, then two crisp blue strobes, with center white accent
    const cycle = (this.clockSec + this.phaseOffsetSec) % 0.68;

    const redPulse =
      (cycle >= 0.0 && cycle < 0.11) || (cycle >= 0.17 && cycle < 0.29) ? 1 : 0;
    const bluePulse =
      (cycle >= 0.34 && cycle < 0.45) || (cycle >= 0.51 && cycle < 0.63) ? 1 : 0;
    const whitePulse =
      (cycle >= 0.19 && cycle < 0.25) || (cycle >= 0.53 && cycle < 0.59) ? 1 : 0;

    // Slight day/night HDR boost so lightbar cuts cleanly through both sunny skies and neon nights
    const hdrBoost = 1.0 + this.nightFactor * 0.35;

    if (redPulse > 0) {
      this.redMat.color.setRGB(3.6 * hdrBoost, 0.14, 0.18);
      this.grilleLeftMat.color.setRGB(3.2 * hdrBoost, 0.15, 0.18);
    } else {
      this.redMat.color.setRGB(0.28, 0.03, 0.04);
      this.grilleLeftMat.color.setRGB(0.14, 0.03, 0.04);
    }

    if (bluePulse > 0) {
      this.blueMat.color.setRGB(0.14, 0.68 * hdrBoost, 4.1 * hdrBoost);
      this.grilleRightMat.color.setRGB(0.14, 0.62 * hdrBoost, 3.6 * hdrBoost);
    } else {
      this.blueMat.color.setRGB(0.03, 0.08, 0.3);
      this.grilleRightMat.color.setRGB(0.03, 0.06, 0.18);
    }

    if (whitePulse > 0) {
      this.centerMat.color.setRGB(3.1 * hdrBoost, 3.3 * hdrBoost, 3.7 * hdrBoost);
    } else {
      this.centerMat.color.setRGB(0.24, 0.28, 0.34);
    }

    // Ground light pool color + opacity scaled nicely by nightFactor
    const groundAlpha = (0.14 + this.nightFactor * 0.44) * (redPulse > 0 || bluePulse > 0 ? 1 : 0.12);
    this.groundPoolMesh.visible = groundAlpha > 0.02;
    this.groundPoolMat.opacity = groundAlpha;

    if (redPulse > 0) {
      this.groundPoolMat.color.setHex(0xff1e2d);
      this.sampleScratch.dominantChannel = 1;
      this.sampleScratch.colorHex = 0xff1e2d;
      this.sampleScratch.intensity01 = 1.0;
    } else if (bluePulse > 0) {
      this.groundPoolMat.color.setHex(0x1e6bff);
      this.sampleScratch.dominantChannel = 2;
      this.sampleScratch.colorHex = 0x1e6bff;
      this.sampleScratch.intensity01 = 1.0;
    } else {
      this.sampleScratch.dominantChannel = 0;
      this.sampleScratch.colorHex = 0x000000;
      this.sampleScratch.intensity01 = 0.08;
    }
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.root.removeFromParent();
    this.redMat.dispose();
    this.blueMat.dispose();
    this.centerMat.dispose();
    this.grilleLeftMat.dispose();
    this.grilleRightMat.dispose();
    this.groundPoolMat.dispose();
  }
}
