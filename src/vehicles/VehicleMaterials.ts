import * as THREE from 'three';
import type { VehiclePaintFinish } from './VehicleCatalog';

export interface VehicleMaterialsOptions {
  isMobile?: boolean;
  maxAnisotropy?: number;
}

export interface CarOpticsMaterials {
  headlightLed: THREE.MeshStandardMaterial;
  taillightLed: THREE.MeshStandardMaterial;
  brakeCenterLed: THREE.MeshStandardMaterial;
  reverseLed: THREE.MeshStandardMaterial;
  turnLeftLed: THREE.MeshStandardMaterial;
  turnRightLed: THREE.MeshStandardMaterial;
  taxiSign: THREE.MeshStandardMaterial;
  gaugeCluster: THREE.MeshStandardMaterial;
  headlightBeam: THREE.MeshBasicMaterial;
  headlightCone: THREE.MeshBasicMaterial;
  headlightFlare: THREE.MeshBasicMaterial;
  dispose: () => void;
}

function createCanvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Could not acquire 2D canvas context for VehicleMaterials.');
  }
  return [canvas, ctx];
}

/**
 * Generates a southern coastal state license plate with embossed registration text.
 */
function createLicensePlateTexture(
  plateText: string,
  maxAnisotropy: number
): THREE.CanvasTexture {
  const [canvas, ctx] = createCanvas(512, 256);

  const bg = ctx.createLinearGradient(0, 0, 0, 256);
  bg.addColorStop(0.0, '#ffe3b3');
  bg.addColorStop(0.26, '#fff8ec');
  bg.addColorStop(0.75, '#f2f5fa');
  bg.addColorStop(1.0, '#cfe3f5');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, 512, 256);

  ctx.fillStyle = '#0e5fa8';
  ctx.fillRect(10, 10, 492, 34);
  ctx.fillStyle = '#e86a2c';
  ctx.fillRect(10, 44, 492, 6);

  ctx.strokeStyle = '#1b3556';
  ctx.lineWidth = 8;
  ctx.strokeRect(8, 8, 496, 240);

  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold 22px system-ui, -apple-system, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('SUNSHINE COAST', 256, 28);

  ctx.fillStyle = 'rgba(255, 165, 68, 0.24)';
  ctx.beginPath();
  ctx.arc(256, 138, 56, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = '#0d2240';
  ctx.font = '900 102px "Arial Black", Impact, system-ui, sans-serif';
  ctx.fillText(plateText, 256, 146);

  ctx.fillStyle = '#e85a10';
  ctx.fillRect(436, 16, 46, 22);
  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold 13px monospace';
  ctx.fillText('26', 459, 28);

  ctx.fillStyle = '#254a73';
  ctx.font = 'bold 18px system-ui, sans-serif';
  ctx.fillText('VICE BAY • METRO', 256, 222);

  ctx.fillStyle = '#8b95a5';
  for (const [bx, by] of [
    [54, 28],
    [458, 222],
    [54, 222],
  ]) {
    ctx.beginPath();
    ctx.arc(bx, by, 7, 0, Math.PI * 2);
    ctx.fill();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = maxAnisotropy;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Generates Taxi checkerboard side decal stripe with "METRO CAB 408" badge.
 */
function createTaxiStripeTexture(maxAnisotropy: number): THREE.CanvasTexture {
  const [canvas, ctx] = createCanvas(512, 96);
  ctx.fillStyle = '#f2b705';
  ctx.fillRect(0, 0, 512, 96);

  // Two-row black & white checkerboard ribbon along top & bottom edges
  const sq = 16;
  for (let row = 0; row < 2; row++) {
    for (let col = 0; col < Math.ceil(512 / sq); col++) {
      const isBlack = (row + col) % 2 === 0;
      ctx.fillStyle = isBlack ? '#12151a' : '#f8f9fb';
      ctx.fillRect(col * sq, row * sq, sq, sq);
      ctx.fillRect(col * sq, 96 - (row + 1) * sq, sq, sq);
    }
  }

  // Center black cab banner with yellow typography
  ctx.fillStyle = '#12151a';
  ctx.fillRect(0, 32, 512, 32);
  ctx.fillStyle = '#ffd034';
  ctx.font = '900 22px "Arial Black", system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('METRO CAB  •  408', 256, 49);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = maxAnisotropy;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Generates glowing roof "TAXI" lightbox texture.
 */
function createTaxiSignTexture(maxAnisotropy: number): THREE.CanvasTexture {
  const [canvas, ctx] = createCanvas(256, 128);
  ctx.fillStyle = '#ffcf24';
  ctx.fillRect(0, 0, 256, 128);

  ctx.strokeStyle = '#15181e';
  ctx.lineWidth = 10;
  ctx.strokeRect(8, 8, 240, 112);

  ctx.fillStyle = '#111419';
  ctx.font = '900 72px "Arial Black", Impact, system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('TAXI', 128, 68);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = maxAnisotropy;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Generates commercial delivery van "METRO CARGO" flank livery panel texture.
 */
function createVanLiveryTexture(maxAnisotropy: number): THREE.CanvasTexture {
  const [canvas, ctx] = createCanvas(512, 160);

  ctx.fillStyle = '#e5ebf2';
  ctx.fillRect(0, 0, 512, 160);

  // Diagonal blue & orange logistics stripes
  ctx.fillStyle = '#174d8c';
  ctx.fillRect(0, 112, 512, 26);
  ctx.fillStyle = '#e86822';
  ctx.fillRect(0, 138, 512, 12);

  // Stylized logistics chevron block on left
  ctx.fillStyle = '#174d8c';
  ctx.beginPath();
  ctx.moveTo(22, 24);
  ctx.lineTo(86, 24);
  ctx.lineTo(66, 96);
  ctx.lineTo(22, 96);
  ctx.closePath();
  ctx.fill();

  ctx.fillStyle = '#e86822';
  ctx.beginPath();
  ctx.moveTo(96, 24);
  ctx.lineTo(118, 24);
  ctx.lineTo(98, 96);
  ctx.lineTo(76, 96);
  ctx.closePath();
  ctx.fill();

  // Crisp commercial lettering
  ctx.fillStyle = '#122844';
  ctx.font = '900 44px "Arial Black", system-ui, sans-serif';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText('METRO CARGO', 132, 54);

  ctx.fillStyle = '#485b73';
  ctx.font = 'bold 18px system-ui, sans-serif';
  ctx.fillText('EXPRESS LOGISTICS  •  VICE BAY', 134, 92);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = maxAnisotropy;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Generates a subtle diagonal carbon-fiber twill weave texture.
 */
function createCarbonFiberTexture(
  size: number,
  maxAnisotropy: number
): THREE.CanvasTexture {
  const [canvas, ctx] = createCanvas(size, size);
  ctx.fillStyle = '#191c22';
  ctx.fillRect(0, 0, size, size);

  const cell = Math.max(8, size / 32);
  for (let y = 0; y < size; y += cell) {
    for (let x = 0; x < size; x += cell) {
      const step = (Math.floor(x / cell) + Math.floor(y / cell)) % 4;
      if (step === 0 || step === 1) {
        const g = ctx.createLinearGradient(x, y, x + cell, y + cell);
        g.addColorStop(0, '#2a2f39');
        g.addColorStop(1, '#1b1f27');
        ctx.fillStyle = g;
      } else {
        const g = ctx.createLinearGradient(x, y + cell, x + cell, y);
        g.addColorStop(0, '#14171d');
        g.addColorStop(1, '#232832');
        ctx.fillStyle = g;
      }
      ctx.fillRect(x, y, cell - 0.5, cell - 0.5);
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(6, 6);
  tex.anisotropy = maxAnisotropy;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Generates a subtle tileable metallic clearcoat flake micro-roughness texture
 * so automotive metallic paints catch crisp sunlit sparkle without per-car texture cost.
 */
function createMetallicFlakeTexture(size = 128): THREE.CanvasTexture {
  const [canvas, ctx] = createCanvas(size, size);
  ctx.fillStyle = '#c8c8c8';
  ctx.fillRect(0, 0, size, size);
  let seed = 45817;
  const nextRand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  for (let i = 0; i < size * size * 0.45; i++) {
    const x = Math.floor(nextRand() * size);
    const y = Math.floor(nextRand() * size);
    const v = Math.floor(165 + nextRand() * 90);
    ctx.fillStyle = `rgb(${v},${v},${v})`;
    ctx.fillRect(x, y, 1, 1);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(14, 14);
  tex.needsUpdate = true;
  return tex;
}

/**
 * Generates reflective red/white diagonal safety chevron striping for commercial van rear bumpers.
 */
function createHazardChevronTexture(maxAnisotropy: number): THREE.CanvasTexture {
  const [canvas, ctx] = createCanvas(256, 48);
  ctx.fillStyle = '#f2f5f8';
  ctx.fillRect(0, 0, 256, 48);
  ctx.fillStyle = '#d92626';
  for (let x = -48; x < 304; x += 32) {
    ctx.beginPath();
    ctx.moveTo(x, 48);
    ctx.lineTo(x + 16, 48);
    ctx.lineTo(x + 36, 0);
    ctx.lineTo(x + 20, 0);
    ctx.closePath();
    ctx.fill();
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.anisotropy = maxAnisotropy;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Generates a performance tire tread + sidewall texture.
 */
function createTireTreadTexture(
  size: number,
  maxAnisotropy: number
): { map: THREE.CanvasTexture; bumpMap: THREE.CanvasTexture } {
  const [albedoCanvas, aCtx] = createCanvas(size, size);
  const [bumpCanvas, bCtx] = createCanvas(size, size);

  aCtx.fillStyle = '#24272d';
  aCtx.fillRect(0, 0, size, size);

  bCtx.fillStyle = '#b8b8b8';
  bCtx.fillRect(0, 0, size, size);

  const grooves = [0.32, 0.44, 0.56, 0.68];
  for (const g of grooves) {
    const gx = g * size;
    const gw = size * 0.028;
    aCtx.fillStyle = '#15171b';
    aCtx.fillRect(gx - gw * 0.5, 0, gw, size);
    bCtx.fillStyle = '#242424';
    bCtx.fillRect(gx - gw * 0.5, 0, gw, size);
  }

  const rows = 28;
  const rowH = size / rows;
  aCtx.strokeStyle = '#17191e';
  aCtx.lineWidth = Math.max(2, size / 128);
  bCtx.strokeStyle = '#383838';
  bCtx.lineWidth = Math.max(2, size / 128);

  for (let i = 0; i < rows; i++) {
    const y0 = i * rowH;
    aCtx.beginPath();
    aCtx.moveTo(size * 0.16, y0);
    aCtx.lineTo(size * 0.43, y0 + rowH * 0.65);
    aCtx.stroke();
    bCtx.beginPath();
    bCtx.moveTo(size * 0.16, y0);
    bCtx.lineTo(size * 0.43, y0 + rowH * 0.65);
    bCtx.stroke();

    aCtx.beginPath();
    aCtx.moveTo(size * 0.84, y0);
    aCtx.lineTo(size * 0.57, y0 + rowH * 0.65);
    aCtx.stroke();
    bCtx.beginPath();
    bCtx.moveTo(size * 0.84, y0);
    bCtx.lineTo(size * 0.57, y0 + rowH * 0.65);
    bCtx.stroke();
  }

  const leftShade = aCtx.createLinearGradient(0, 0, size * 0.18, 0);
  leftShade.addColorStop(0, '#2e323a');
  leftShade.addColorStop(1, 'rgba(36,39,45,0)');
  aCtx.fillStyle = leftShade;
  aCtx.fillRect(0, 0, size * 0.18, size);

  const rightShade = aCtx.createLinearGradient(size, 0, size * 0.82, 0);
  rightShade.addColorStop(0, '#2e323a');
  rightShade.addColorStop(1, 'rgba(36,39,45,0)');
  aCtx.fillStyle = rightShade;
  aCtx.fillRect(size * 0.82, 0, size * 0.18, size);

  const map = new THREE.CanvasTexture(albedoCanvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.wrapS = THREE.RepeatWrapping;
  map.wrapT = THREE.RepeatWrapping;
  map.anisotropy = maxAnisotropy;
  map.needsUpdate = true;

  const bumpMap = new THREE.CanvasTexture(bumpCanvas);
  bumpMap.wrapS = THREE.RepeatWrapping;
  bumpMap.wrapT = THREE.RepeatWrapping;
  bumpMap.anisotropy = maxAnisotropy;
  bumpMap.needsUpdate = true;

  return { map, bumpMap };
}

/**
 * Generates a soft dark contact-shadow AO decal placed flush beneath vehicles.
 */
function createContactShadowTexture(): THREE.CanvasTexture {
  const [canvas, ctx] = createCanvas(256, 512);
  ctx.clearRect(0, 0, 256, 512);

  const grad = ctx.createRadialGradient(128, 256, 24, 128, 256, 122);
  grad.addColorStop(0.0, 'rgba(0, 0, 0, 0.72)');
  grad.addColorStop(0.55, 'rgba(0, 0, 0, 0.46)');
  grad.addColorStop(0.82, 'rgba(0, 0, 0, 0.14)');
  grad.addColorStop(1.0, 'rgba(0, 0, 0, 0.0)');

  ctx.save();
  ctx.translate(128, 256);
  ctx.scale(1.0, 2.02);
  ctx.translate(-128, -256);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 256, 512);
  ctx.restore();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Generates a photorealistic asymmetric ECE/DOT dual-projector low-beam asphalt
 * projection texture with warm-white xenon hotspots, wide curb scatter, subtle
 * cool sapphire optical cutoff fringe, and right-shoulder kick-up.
 */
function createHeadlightBeamTexture(): THREE.CanvasTexture {
  const [canvas, ctx] = createCanvas(512, 512);
  ctx.clearRect(0, 0, 512, 512);
  ctx.globalCompositeOperation = 'lighter';

  // NOTE on PlaneGeometry.rotateX(-PI/2):
  // - canvasY = 0 (v = 1) maps to -Z (NEAR front bumper)
  // - canvasY = 512 (v = 0) maps to +Z (FAR ahead along road)
  // - canvasX = 0 (u = 0) maps to -X (car's RIGHT curb when facing +Z)
  // - canvasX = 512 (u = 1) maps to +X (car's LEFT oncoming lane)

  // 1. Wide soft near-bumper ambient spill lighting both curbs and asphalt micro-grain
  ctx.save();
  ctx.translate(256, 54);
  ctx.scale(1.45, 0.72);
  const wideGrad = ctx.createRadialGradient(0, 0, 12, 0, 110, 210);
  wideGrad.addColorStop(0.0, 'rgba(255, 250, 236, 0.34)');
  wideGrad.addColorStop(0.32, 'rgba(226, 240, 255, 0.17)');
  wideGrad.addColorStop(0.70, 'rgba(174, 206, 250, 0.05)');
  wideGrad.addColorStop(1.0, 'rgba(130, 178, 245, 0.0)');
  ctx.fillStyle = wideGrad;
  ctx.fillRect(-360, -160, 720, 620);
  ctx.restore();

  // 2. Soft feathered dual-projector xenon/LED low-beam lobes (NO hard clip edges!)
  // Right-side lamp (-X -> canvasX=178) throws slightly further and wider along the right curb;
  // left-side lamp (+X -> canvasX=334) stays gently dipped for oncoming traffic.
  const drawSoftProjector = (
    originX: number,
    lengthPx: number,
    widthScale: number,
    tiltRad: number,
    warmTint: boolean
  ) => {
    ctx.save();
    ctx.translate(originX, 24);
    ctx.rotate(tiltRad);

    // Outer broad low-beam illumination pool (soft sapphire-white fringe)
    ctx.save();
    ctx.scale(widthScale, 1.0);
    const outer = ctx.createRadialGradient(0, 28, 6, 0, lengthPx * 0.44, lengthPx * 0.56);
    outer.addColorStop(0.0, warmTint ? 'rgba(255, 252, 240, 0.54)' : 'rgba(248, 252, 255, 0.50)');
    outer.addColorStop(0.24, 'rgba(234, 244, 255, 0.34)');
    outer.addColorStop(0.55, 'rgba(196, 222, 255, 0.14)');
    outer.addColorStop(0.84, 'rgba(150, 194, 252, 0.035)');
    outer.addColorStop(1.0, 'rgba(118, 172, 248, 0.0)');
    ctx.fillStyle = outer;
    ctx.beginPath();
    ctx.arc(0, lengthPx * 0.44, lengthPx * 0.56, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // Focused center projector core directly ahead of each lens
    ctx.save();
    ctx.scale(widthScale * 0.58, 1.0);
    const core = ctx.createRadialGradient(0, 18, 4, 0, lengthPx * 0.28, lengthPx * 0.34);
    core.addColorStop(0.0, 'rgba(255, 254, 246, 0.62)');
    core.addColorStop(0.32, 'rgba(255, 249, 232, 0.32)');
    core.addColorStop(0.72, 'rgba(214, 234, 255, 0.08)');
    core.addColorStop(1.0, 'rgba(175, 212, 255, 0.0)');
    ctx.fillStyle = core;
    ctx.beginPath();
    ctx.arc(0, lengthPx * 0.28, lengthPx * 0.34, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    ctx.restore();
  };

  drawSoftProjector(178, 468, 0.52, 0.055, true);
  drawSoftProjector(334, 412, 0.46, -0.025, false);

  // 3. Soft edge feathering so plane borders are 100% invisible on asphalt
  ctx.globalCompositeOperation = 'destination-in';
  const maskX = ctx.createLinearGradient(0, 0, 512, 0);
  maskX.addColorStop(0.0, 'rgba(0,0,0,0)');
  maskX.addColorStop(0.14, 'rgba(0,0,0,1)');
  maskX.addColorStop(0.86, 'rgba(0,0,0,1)');
  maskX.addColorStop(1.0, 'rgba(0,0,0,0)');
  ctx.fillStyle = maskX;
  ctx.fillRect(0, 0, 512, 512);

  const maskY = ctx.createLinearGradient(0, 0, 0, 512);
  maskY.addColorStop(0.0, 'rgba(0,0,0,0)');
  maskY.addColorStop(0.08, 'rgba(0,0,0,1)');
  maskY.addColorStop(0.74, 'rgba(0,0,0,1)');
  maskY.addColorStop(1.0, 'rgba(0,0,0,0)');
  ctx.fillStyle = maskY;
  ctx.fillRect(0, 0, 512, 512);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Generates a delicate axial-fade volumetric light-shaft texture for 3D headlight cones
 * cutting subtly through dusk/night air without milky edges.
 */
function createHeadlightVolumetricConeTexture(): THREE.CanvasTexture {
  const [canvas, ctx] = createCanvas(128, 256);
  ctx.clearRect(0, 0, 128, 256);

  // Vertical gradient: soft glow near lens (v=1 top in Cylinder UV) rapidly fading into clear night air (v=0)
  const axial = ctx.createLinearGradient(0, 0, 0, 256);
  axial.addColorStop(0.0, 'rgba(255, 253, 244, 0.65)');
  axial.addColorStop(0.12, 'rgba(238, 246, 255, 0.34)');
  axial.addColorStop(0.38, 'rgba(202, 228, 255, 0.11)');
  axial.addColorStop(0.72, 'rgba(168, 206, 255, 0.025)');
  axial.addColorStop(1.0, 'rgba(140, 188, 255, 0.0)');
  ctx.fillStyle = axial;
  ctx.fillRect(0, 0, 128, 256);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Generates a realistic automotive xenon/LED optical lens flare with blazing white core,
 * soft warm-blue optical corona, and subtle horizontal anamorphic streak.
 */
function createHeadlightFlareTexture(): THREE.CanvasTexture {
  const [canvas, ctx] = createCanvas(256, 256);
  ctx.clearRect(0, 0, 256, 256);
  const cx = 128;
  const cy = 128;

  // Soft outer sapphire-white halo
  const halo = ctx.createRadialGradient(cx, cy, 4, cx, cy, 118);
  halo.addColorStop(0.0, 'rgba(255, 255, 255, 1.0)');
  halo.addColorStop(0.12, 'rgba(255, 252, 238, 0.88)');
  halo.addColorStop(0.32, 'rgba(218, 236, 255, 0.34)');
  halo.addColorStop(0.62, 'rgba(165, 206, 255, 0.09)');
  halo.addColorStop(1.0, 'rgba(120, 178, 255, 0.0)');
  ctx.fillStyle = halo;
  ctx.fillRect(0, 0, 256, 256);

  // Subtle horizontal anamorphic lens glare streak
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  const streak = ctx.createLinearGradient(8, cy, 248, cy);
  streak.addColorStop(0.0, 'rgba(180, 218, 255, 0.0)');
  streak.addColorStop(0.28, 'rgba(220, 238, 255, 0.24)');
  streak.addColorStop(0.5, 'rgba(255, 255, 250, 0.78)');
  streak.addColorStop(0.72, 'rgba(220, 238, 255, 0.24)');
  streak.addColorStop(1.0, 'rgba(180, 218, 255, 0.0)');
  ctx.fillStyle = streak;
  ctx.beginPath();
  ctx.ellipse(cx, cy, 120, 7.5, 0, 0, Math.PI * 2);
  ctx.fill();

  // Crisp subtle vertical diffraction spike
  const vSpike = ctx.createLinearGradient(cx, 54, cx, 202);
  vSpike.addColorStop(0.0, 'rgba(220, 238, 255, 0.0)');
  vSpike.addColorStop(0.5, 'rgba(255, 255, 255, 0.42)');
  vSpike.addColorStop(1.0, 'rgba(220, 238, 255, 0.0)');
  ctx.fillStyle = vSpike;
  ctx.beginPath();
  ctx.ellipse(cx, cy, 5, 72, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Generates a high-contrast dark metallic hexagonal honeycomb mesh texture (albedo + bump)
 * for supercar front air intakes, side ducts, and rear engine bay ventilation grilles.
 */
function createHoneycombGrilleTextures(
  size: number,
  maxAnisotropy: number
): { map: THREE.CanvasTexture; bumpMap: THREE.CanvasTexture } {
  const [aCanvas, aCtx] = createCanvas(size, size);
  const [bCanvas, bCtx] = createCanvas(size, size);

  // Deep shadow interior behind grille openings
  aCtx.fillStyle = '#07090d';
  aCtx.fillRect(0, 0, size, size);
  bCtx.fillStyle = '#101010';
  bCtx.fillRect(0, 0, size, size);

  const radius = Math.max(8, size / 24);
  const dx = radius * 1.732;
  const dy = radius * 1.5;

  const drawHex = (ctx: CanvasRenderingContext2D, cx: number, cy: number, r: number) => {
    ctx.beginPath();
    for (let i = 0; i < 6; i++) {
      const a = (Math.PI / 3) * i + Math.PI / 6;
      const px = cx + Math.cos(a) * r;
      const py = cy + Math.sin(a) * r;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.stroke();
  };

  aCtx.strokeStyle = '#363c48';
  aCtx.lineWidth = Math.max(2.2, radius * 0.28);
  bCtx.strokeStyle = '#e8e8e8';
  bCtx.lineWidth = Math.max(2.4, radius * 0.3);

  const rows = Math.ceil(size / dy) + 2;
  const cols = Math.ceil(size / dx) + 2;
  for (let row = -1; row < rows; row++) {
    const offsetX = row % 2 === 0 ? 0 : dx * 0.5;
    for (let col = -1; col < cols; col++) {
      const cx = col * dx + offsetX;
      const cy = row * dy;
      drawHex(aCtx, cx, cy, radius * 0.92);
      drawHex(bCtx, cx, cy, radius * 0.92);
    }
  }

  const map = new THREE.CanvasTexture(aCanvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.wrapS = THREE.RepeatWrapping;
  map.wrapT = THREE.RepeatWrapping;
  map.repeat.set(4, 2);
  map.anisotropy = maxAnisotropy;
  map.needsUpdate = true;

  const bumpMap = new THREE.CanvasTexture(bCanvas);
  bumpMap.wrapS = THREE.RepeatWrapping;
  bumpMap.wrapT = THREE.RepeatWrapping;
  bumpMap.repeat.set(4, 2);
  bumpMap.anisotropy = maxAnisotropy;
  bumpMap.needsUpdate = true;

  return { map, bumpMap };
}

/**
 * Generates a radial brushed steel + cross-drilled carbon-ceramic brake rotor bump map.
 */
function createBrakeRotorBumpTexture(
  size: number,
  maxAnisotropy: number
): THREE.CanvasTexture {
  const [canvas, ctx] = createCanvas(size, size);
  const cx = size * 0.5;
  const cy = size * 0.5;

  ctx.fillStyle = '#c4c4c4';
  ctx.fillRect(0, 0, size, size);

  // Fine concentric lathe-machined scoring grooves
  for (let r = size * 0.16; r < size * 0.49; r += Math.max(2, size / 72)) {
    ctx.strokeStyle = r % 4 < 2 ? '#a2a2a2' : '#dedede';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.stroke();
  }

  // Swept cross-drilled performance rotor cooling holes
  ctx.fillStyle = '#181818';
  const spokes = 12;
  const holeR = Math.max(2, size * 0.013);
  for (let i = 0; i < spokes; i++) {
    const baseA = (i / spokes) * Math.PI * 2;
    for (let k = 0; k < 4; k++) {
      const dist = size * (0.24 + k * 0.056);
      const ang = baseA + k * 0.08;
      ctx.beginPath();
      ctx.arc(cx + Math.cos(ang) * dist, cy + Math.sin(ang) * dist, holeR, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.anisotropy = maxAnisotropy;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Generates an illuminated automotive cockpit instrument cluster (dual-dial tach + speedo).
 */
function createGaugeClusterTexture(maxAnisotropy: number): THREE.CanvasTexture {
  const [canvas, ctx] = createCanvas(512, 160);
  ctx.fillStyle = '#070b12';
  ctx.fillRect(0, 0, 512, 160);

  // Subtle recessed bezel border
  ctx.strokeStyle = '#243044';
  ctx.lineWidth = 4;
  ctx.strokeRect(4, 4, 504, 152);

  // Center yellow racing tachometer (458-inspired) + flanking telemetry screens
  const drawDial = (cx: number, cy: number, r: number, faceBg: string, accent: string, needleAng: number) => {
    ctx.fillStyle = faceBg;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();

    ctx.strokeStyle = '#9aa7b8';
    ctx.lineWidth = 3;
    ctx.stroke();

    // Tick marks around 240-deg sweep
    for (let i = 0; i <= 10; i++) {
      const a = Math.PI * 0.78 + (i / 10) * Math.PI * 1.44;
      const isRed = i >= 8;
      ctx.strokeStyle = isRed ? '#ff2a3c' : accent;
      ctx.lineWidth = i % 2 === 0 ? 3 : 1.5;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * (r * 0.72), cy + Math.sin(a) * (r * 0.72));
      ctx.lineTo(cx + Math.cos(a) * (r * 0.9), cy + Math.sin(a) * (r * 0.9));
      ctx.stroke();
    }

    // Needle
    ctx.strokeStyle = '#ff3344';
    ctx.lineWidth = 3.5;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx + Math.cos(needleAng) * (r * 0.78), cy + Math.sin(needleAng) * (r * 0.78));
    ctx.stroke();

    ctx.fillStyle = '#181c24';
    ctx.beginPath();
    ctx.arc(cx, cy, r * 0.14, 0, Math.PI * 2);
    ctx.fill();
  };

  drawDial(256, 84, 62, '#eab308', '#111827', Math.PI * 1.05);
  drawDial(108, 86, 48, '#0f172a', '#38bdf8', Math.PI * 0.92);
  drawDial(404, 86, 48, '#0f172a', '#e2e8f0', Math.PI * 1.18);

  // Digital shift display bars
  ctx.fillStyle = '#22d3ee';
  ctx.fillRect(190, 22, 132, 6);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = maxAnisotropy;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Centralized cache and factory for automotive PBR materials & procedural Canvas textures
 * shared across all 6 fleet classes (Supercar 458, Sports, Sedan, SUV, Van, Taxi).
 */
export class VehicleMaterials {
  public readonly glass: THREE.MeshPhysicalMaterial;
  public readonly clearEngineGlass: THREE.MeshPhysicalMaterial;
  public readonly opticLensGlass: THREE.MeshPhysicalMaterial;
  public readonly mirrorGlass: THREE.MeshStandardMaterial;
  public readonly grilleMesh: THREE.MeshStandardMaterial;
  public readonly exhaustBore: THREE.MeshStandardMaterial;
  public readonly carbonAero: THREE.MeshStandardMaterial;
  public readonly mattePlastic: THREE.MeshStandardMaterial;
  public readonly interiorDark: THREE.MeshStandardMaterial;
  public readonly tireRubber: THREE.MeshStandardMaterial;
  public readonly alloyRimSupercar: THREE.MeshStandardMaterial;
  public readonly alloyRim: THREE.MeshStandardMaterial;
  public readonly alloyRimSedan: THREE.MeshStandardMaterial;
  public readonly alloyRimSuv: THREE.MeshStandardMaterial;
  public readonly steelRimVan: THREE.MeshStandardMaterial;
  public readonly chromeTrim: THREE.MeshStandardMaterial;
  public readonly brakeHardware: THREE.MeshStandardMaterial;
  public readonly engineRed: THREE.MeshStandardMaterial;
  public readonly engineAlloy: THREE.MeshStandardMaterial;
  public readonly scuderiaBadge: THREE.MeshStandardMaterial;
  public readonly amberMarker: THREE.MeshStandardMaterial;
  public readonly hazardChevron: THREE.MeshStandardMaterial;
  public readonly licensePlate: THREE.MeshStandardMaterial;
  public readonly taxiStripe: THREE.MeshStandardMaterial;
  public readonly vanLivery: THREE.MeshStandardMaterial;
  public readonly contactShadow: THREE.MeshBasicMaterial;

  private readonly maxAnisotropy: number;
  private readonly textures: THREE.Texture[] = [];
  private readonly sharedMaterials: THREE.Material[] = [];
  private readonly plateMaterialCache = new Map<string, THREE.MeshStandardMaterial>();
  private readonly headlightBeamTexture: THREE.CanvasTexture;
  private readonly headlightConeTexture: THREE.CanvasTexture;
  private readonly headlightFlareTexture: THREE.CanvasTexture;
  private readonly taxiSignTexture: THREE.CanvasTexture;
  private readonly gaugeClusterTexture: THREE.CanvasTexture;
  private readonly metallicFlakeTexture: THREE.CanvasTexture;
  private disposed = false;

  constructor(options: VehicleMaterialsOptions = {}) {
    const isMobile = options.isMobile ?? false;
    this.maxAnisotropy = Math.max(1, options.maxAnisotropy ?? (isMobile ? 2 : 4));
    const texSize = isMobile ? 256 : 512;

    const plateTex = createLicensePlateTexture('SUN 777', this.maxAnisotropy);
    const carbonTex = createCarbonFiberTexture(texSize, this.maxAnisotropy);
    const grilleTextures = createHoneycombGrilleTextures(texSize, this.maxAnisotropy);
    const rotorBumpTex = createBrakeRotorBumpTexture(isMobile ? 128 : 256, this.maxAnisotropy);
    const tireTextures = createTireTreadTexture(texSize, this.maxAnisotropy);
    const contactShadowTex = createContactShadowTexture();
    const taxiStripeTex = createTaxiStripeTexture(this.maxAnisotropy);
    const vanLiveryTex = createVanLiveryTexture(this.maxAnisotropy);
    const hazardChevronTex = createHazardChevronTexture(this.maxAnisotropy);
    this.metallicFlakeTexture = createMetallicFlakeTexture(128);
    this.taxiSignTexture = createTaxiSignTexture(this.maxAnisotropy);
    this.gaugeClusterTexture = createGaugeClusterTexture(this.maxAnisotropy);
    this.headlightBeamTexture = createHeadlightBeamTexture();
    this.headlightConeTexture = createHeadlightVolumetricConeTexture();
    this.headlightFlareTexture = createHeadlightFlareTexture();

    this.textures.push(
      plateTex,
      carbonTex,
      grilleTextures.map,
      grilleTextures.bumpMap,
      rotorBumpTex,
      tireTextures.map,
      tireTextures.bumpMap,
      contactShadowTex,
      taxiStripeTex,
      vanLiveryTex,
      hazardChevronTex,
      this.metallicFlakeTexture,
      this.taxiSignTexture,
      this.gaugeClusterTexture,
      this.headlightBeamTexture,
      this.headlightConeTexture,
      this.headlightFlareTexture
    );

    this.glass = new THREE.MeshPhysicalMaterial({
      color: 0x0d1b28,
      metalness: 0.14,
      roughness: 0.04,
      clearcoat: 1.0,
      clearcoatRoughness: 0.03,
      reflectivity: 1.0,
      envMapIntensity: 1.85,
      transparent: true,
      opacity: 0.52,
      side: THREE.DoubleSide,
      depthWrite: false,
    });

    this.clearEngineGlass = new THREE.MeshPhysicalMaterial({
      color: 0xdcebf7,
      metalness: 0.08,
      roughness: 0.03,
      clearcoat: 1.0,
      clearcoatRoughness: 0.02,
      reflectivity: 1.0,
      envMapIntensity: 1.75,
      transparent: true,
      opacity: 0.25,
      side: THREE.DoubleSide,
      depthWrite: false,
    });

    // Crystal-clear aerodynamic polycarbonate lens cover over headlights & taillights
    this.opticLensGlass = new THREE.MeshPhysicalMaterial({
      color: 0xf4f9ff,
      metalness: 0.06,
      roughness: 0.02,
      clearcoat: 1.0,
      clearcoatRoughness: 0.02,
      reflectivity: 1.0,
      envMapIntensity: 2.0,
      transparent: true,
      opacity: 0.22,
      depthWrite: false,
    });

    // Reflective side-mirror chrome glass face
    this.mirrorGlass = new THREE.MeshStandardMaterial({
      color: 0xeaf2fa,
      metalness: 0.98,
      roughness: 0.04,
      envMapIntensity: 2.2,
    });

    // Perforated hexagonal metallic grille mesh for intakes & rear fascia vents
    this.grilleMesh = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: grilleTextures.map,
      bumpMap: grilleTextures.bumpMap,
      bumpScale: 0.018,
      metalness: 0.58,
      roughness: 0.42,
      envMapIntensity: 0.9,
    });

    // Deep soot-black matte interior bore for realistic hollow exhaust tips
    this.exhaustBore = new THREE.MeshStandardMaterial({
      color: 0x090a0d,
      metalness: 0.12,
      roughness: 0.92,
      envMapIntensity: 0.15,
    });

    this.carbonAero = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: carbonTex,
      metalness: 0.3,
      roughness: 0.36,
      envMapIntensity: 0.95,
    });

    // Rugged matte charcoal plastic cladding for SUV arches, commercial van bumpers & taxi trim
    this.mattePlastic = new THREE.MeshStandardMaterial({
      color: 0x262a31,
      metalness: 0.06,
      roughness: 0.84,
      envMapIntensity: 0.45,
    });

    this.interiorDark = new THREE.MeshStandardMaterial({
      color: 0x1c2028,
      metalness: 0.08,
      roughness: 0.84,
      envMapIntensity: 0.35,
    });

    this.tireRubber = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: tireTextures.map,
      bumpMap: tireTextures.bumpMap,
      bumpScale: 0.014,
      metalness: 0.03,
      roughness: 0.88,
      envMapIntensity: 0.38,
    });

    this.alloyRimSupercar = new THREE.MeshStandardMaterial({
      color: 0xdce3ec, // Bright forged titanium-silver star wheels
      metalness: 0.94,
      roughness: 0.16,
      envMapIntensity: 1.35,
    });

    this.alloyRim = new THREE.MeshStandardMaterial({
      color: 0xc2cbd6,
      metalness: 0.9,
      roughness: 0.22,
      envMapIntensity: 1.05,
    });

    this.alloyRimSedan = new THREE.MeshStandardMaterial({
      color: 0xd0d8e2,
      metalness: 0.86,
      roughness: 0.26,
      envMapIntensity: 1.0,
    });

    this.alloyRimSuv = new THREE.MeshStandardMaterial({
      color: 0x565e6b, // Satin gunmetal off-road wheels
      metalness: 0.72,
      roughness: 0.36,
      envMapIntensity: 0.85,
    });

    this.steelRimVan = new THREE.MeshStandardMaterial({
      color: 0x8e96a0, // Stamped painted commercial steel wheel
      metalness: 0.55,
      roughness: 0.48,
      envMapIntensity: 0.65,
    });

    this.chromeTrim = new THREE.MeshStandardMaterial({
      color: 0xeef3f9,
      metalness: 0.95,
      roughness: 0.12,
      envMapIntensity: 1.5,
    });

    this.brakeHardware = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      vertexColors: true,
      bumpMap: rotorBumpTex,
      bumpScale: 0.012,
      metalness: 0.78,
      roughness: 0.24,
      envMapIntensity: 1.25,
    });

    this.licensePlate = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: plateTex,
      metalness: 0.2,
      roughness: 0.32,
      envMapIntensity: 0.75,
    });
    this.plateMaterialCache.set('SUN 777', this.licensePlate);

    this.taxiStripe = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: taxiStripeTex,
      metalness: 0.12,
      roughness: 0.45,
      envMapIntensity: 0.6,
      polygonOffset: true,
      polygonOffsetFactor: -1,
    });

    this.vanLivery = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: vanLiveryTex,
      metalness: 0.08,
      roughness: 0.52,
      envMapIntensity: 0.55,
      polygonOffset: true,
      polygonOffsetFactor: -1,
    });

    this.engineRed = new THREE.MeshStandardMaterial({
      color: 0xc2141e, // Crinkle Ferrari Rosso intake plenums
      metalness: 0.24,
      roughness: 0.42,
      envMapIntensity: 0.85,
    });

    this.engineAlloy = new THREE.MeshStandardMaterial({
      color: 0xbcc5d0, // Cast aluminum V8 block & intake runners
      metalness: 0.84,
      roughness: 0.3,
      envMapIntensity: 1.15,
    });

    this.scuderiaBadge = new THREE.MeshStandardMaterial({
      color: 0xf5c400, // Glossy racing fender crest yellow
      metalness: 0.25,
      roughness: 0.22,
      envMapIntensity: 1.1,
    });

    this.amberMarker = new THREE.MeshStandardMaterial({
      color: 0xffa812,
      emissive: new THREE.Color(0xff9200),
      emissiveIntensity: 1.35,
      metalness: 0.12,
      roughness: 0.24,
      toneMapped: true,
    });

    this.hazardChevron = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: hazardChevronTex,
      metalness: 0.12,
      roughness: 0.34,
      envMapIntensity: 0.7,
      polygonOffset: true,
      polygonOffsetFactor: -1,
    });

    this.contactShadow = new THREE.MeshBasicMaterial({
      map: contactShadowTex,
      transparent: true,
      opacity: 0.76,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
    });

    this.sharedMaterials.push(
      this.glass,
      this.clearEngineGlass,
      this.opticLensGlass,
      this.mirrorGlass,
      this.grilleMesh,
      this.exhaustBore,
      this.carbonAero,
      this.mattePlastic,
      this.interiorDark,
      this.tireRubber,
      this.alloyRimSupercar,
      this.alloyRim,
      this.alloyRimSedan,
      this.alloyRimSuv,
      this.steelRimVan,
      this.chromeTrim,
      this.brakeHardware,
      this.engineRed,
      this.engineAlloy,
      this.scuderiaBadge,
      this.amberMarker,
      this.hazardChevron,
      this.licensePlate,
      this.taxiStripe,
      this.vanLivery,
      this.contactShadow
    );
  }

  /**
   * Returns a cached license plate material for the given registration string.
   */
  public getLicensePlateMaterial(plateText: string): THREE.MeshStandardMaterial {
    const key = plateText.trim() || 'SUN 777';
    const cached = this.plateMaterialCache.get(key);
    if (cached) return cached;

    const tex = createLicensePlateTexture(key, this.maxAnisotropy);
    const mat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: tex,
      metalness: 0.2,
      roughness: 0.32,
      envMapIntensity: 0.75,
    });
    this.textures.push(tex);
    this.sharedMaterials.push(mat);
    this.plateMaterialCache.set(key, mat);
    return mat;
  }

  /**
   * Creates a dedicated Car Paint material tailored to the vehicle's paint finish.
   */
  public createCarPaintMaterial(
    hex: number,
    finish: VehiclePaintFinish = 'metallic'
  ): THREE.MeshPhysicalMaterial {
    if (finish === 'commercial_satin') {
      return new THREE.MeshPhysicalMaterial({
        color: hex,
        metalness: 0.14,
        roughness: 0.44,
        clearcoat: 0.32,
        clearcoatRoughness: 0.34,
        envMapIntensity: 0.75,
      });
    }
    if (finish === 'gloss') {
      return new THREE.MeshPhysicalMaterial({
        color: hex,
        metalness: 0.34,
        roughness: 0.2,
        clearcoat: 1.0,
        clearcoatRoughness: 0.06,
        envMapIntensity: 1.35,
      });
    }
    return new THREE.MeshPhysicalMaterial({
      color: hex,
      metalness: 0.72,
      roughness: 0.16,
      bumpMap: this.metallicFlakeTexture,
      bumpScale: 0.0014,
      clearcoat: 1.0,
      clearcoatRoughness: 0.035,
      envMapIntensity: 1.55,
    });
  }

  /**
   * Creates dedicated mutable optical LED, Taxi roof sign & road-beam materials per vehicle instance.
   */
  public createCarOpticsMaterials(): CarOpticsMaterials {
    const headlightLed = new THREE.MeshStandardMaterial({
      color: 0xf4f9ff,
      emissive: new THREE.Color(0xf7fbff),
      emissiveIntensity: 0.95,
      metalness: 0.16,
      roughness: 0.08,
      toneMapped: false,
    });

    const taillightLed = new THREE.MeshStandardMaterial({
      color: 0x4a080c,
      emissive: new THREE.Color(0xff1420),
      emissiveIntensity: 0.35,
      metalness: 0.15,
      roughness: 0.16,
      toneMapped: true,
    });

    const brakeCenterLed = new THREE.MeshStandardMaterial({
      color: 0x3b080b,
      emissive: new THREE.Color(0xff1622),
      emissiveIntensity: 0.0,
      metalness: 0.15,
      roughness: 0.18,
      toneMapped: true,
    });

    const reverseLed = new THREE.MeshStandardMaterial({
      color: 0xd8e2ec,
      emissive: new THREE.Color(0xffffff),
      emissiveIntensity: 0.0,
      metalness: 0.1,
      roughness: 0.2,
      toneMapped: true,
    });

    const turnLeftLed = new THREE.MeshStandardMaterial({
      color: 0x522a06,
      emissive: new THREE.Color(0xff8c12),
      emissiveIntensity: 0.0,
      metalness: 0.15,
      roughness: 0.2,
      toneMapped: true,
    });

    const turnRightLed = new THREE.MeshStandardMaterial({
      color: 0x522a06,
      emissive: new THREE.Color(0xff8c12),
      emissiveIntensity: 0.0,
      metalness: 0.15,
      roughness: 0.2,
      toneMapped: true,
    });

    const taxiSign = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: this.taxiSignTexture,
      emissive: new THREE.Color(0xffca28),
      emissiveMap: this.taxiSignTexture,
      emissiveIntensity: 0.35,
      metalness: 0.08,
      roughness: 0.28,
      toneMapped: true,
    });

    const gaugeCluster = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: this.gaugeClusterTexture,
      emissive: new THREE.Color(0xffffff),
      emissiveMap: this.gaugeClusterTexture,
      emissiveIntensity: 0.0,
      metalness: 0.12,
      roughness: 0.18,
      toneMapped: true,
    });

    const headlightBeam = new THREE.MeshBasicMaterial({
      map: this.headlightBeamTexture,
      color: 0xf4f9ff,
      transparent: true,
      opacity: 0.0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });

    const headlightCone = new THREE.MeshBasicMaterial({
      map: this.headlightConeTexture,
      color: 0xe6f2ff,
      transparent: true,
      opacity: 0.0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.FrontSide,
      toneMapped: false,
    });

    const headlightFlare = new THREE.MeshBasicMaterial({
      map: this.headlightFlareTexture,
      color: 0xf7fbff,
      transparent: true,
      opacity: 0.0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
      toneMapped: false,
    });

    return {
      headlightLed,
      taillightLed,
      brakeCenterLed,
      reverseLed,
      turnLeftLed,
      turnRightLed,
      taxiSign,
      gaugeCluster,
      headlightBeam,
      headlightCone,
      headlightFlare,
      dispose: () => {
        headlightLed.dispose();
        taillightLed.dispose();
        brakeCenterLed.dispose();
        reverseLed.dispose();
        turnLeftLed.dispose();
        turnRightLed.dispose();
        taxiSign.dispose();
        gaugeCluster.dispose();
        headlightBeam.dispose();
        headlightCone.dispose();
        headlightFlare.dispose();
      },
    };
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    for (const mat of this.sharedMaterials) {
      mat.dispose();
    }
    this.sharedMaterials.length = 0;
    this.plateMaterialCache.clear();

    for (const tex of this.textures) {
      tex.dispose();
    }
    this.textures.length = 0;
  }
}
