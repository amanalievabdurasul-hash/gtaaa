import * as THREE from 'three';

/**
 * Procedural PBR texture generator and cache backed purely by HTML5 2D Canvas.
 * Zero external image URLs or network fetches.
 *
 * Automatically chooses 1024x1024 on desktop and 512x512 on mobile to preserve GPU VRAM,
 * enforces SRGBColorSpace on diffuse/emissive maps and linear space on roughness/bump maps,
 * configures RepeatWrapping + mipmaps + safe anisotropic filtering (<= 4), and disposes
 * all GPU textures cleanly via dispose().
 */

export interface PBRTextureSet {
  map: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
  bumpMap: THREE.CanvasTexture;
  emissiveMap?: THREE.CanvasTexture;
}

export interface ProceduralTextureOptions {
  isMobile?: boolean;
  maxAnisotropy?: number;
  resolution?: number;
}

export interface CityTextureBundle {
  asphalt: PBRTextureSet;
  sidewalk: PBRTextureSet;
  downtownGlassA: PBRTextureSet;
  downtownGlassB: PBRTextureSet;
  residentialBrick: PBRTextureSet;
  residentialPlaster: PBRTextureSet;
  roof: PBRTextureSet;
  grass: PBRTextureSet;
  sand: PBRTextureSet;
}

/** Deterministic PRNG (Mulberry32) so procedural textures look identical across reloads. */
function createRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function clampByte(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : v | 0;
}

function createCanvas(size: number): {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
} {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Failed to acquire 2D context for procedural PBR texture');
  }
  return { canvas, ctx };
}

/**
 * Generates a fast tileable monochrome noise stamp (256x256) used to layer
 * micro-grain onto asphalt, concrete, plaster, roof gravel, grass, and sand
 * without stalling startup on mobile CPUs.
 */
function buildNoiseTile(seed: number, contrast = 42, tileSize = 256): HTMLCanvasElement {
  const { canvas, ctx } = createCanvas(tileSize);
  const img = ctx.createImageData(tileSize, tileSize);
  const data = img.data;
  const rng = createRng(seed);

  for (let i = 0; i < data.length; i += 4) {
    const n = (rng() - 0.5) * contrast;
    const v = clampByte(128 + n);
    data[i] = v;
    data[i + 1] = v;
    data[i + 2] = v;
    data[i + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  return canvas;
}

function overlayTiledNoise(
  ctx: CanvasRenderingContext2D,
  size: number,
  noiseTile: HTMLCanvasElement,
  alpha: number,
  composite: GlobalCompositeOperation = 'overlay'
): void {
  const pattern = ctx.createPattern(noiseTile, 'repeat');
  if (!pattern) return;
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.globalCompositeOperation = composite;
  ctx.fillStyle = pattern;
  ctx.fillRect(0, 0, size, size);
  ctx.restore();
}

export class ProceduralTextures {
  public readonly resolution: number;
  public readonly anisotropy: number;
  public readonly textures: CityTextureBundle;

  private readonly trackedTextures: THREE.CanvasTexture[] = [];
  private readonly fineNoiseTile: HTMLCanvasElement;
  private readonly coarseNoiseTile: HTMLCanvasElement;
  private disposed = false;

  constructor(options: ProceduralTextureOptions = {}) {
    const isMobile = options.isMobile ?? false;
    this.resolution = options.resolution ?? (isMobile ? 512 : 1024);
    this.anisotropy = Math.min(4, Math.max(1, options.maxAnisotropy ?? 4));

    this.fineNoiseTile = buildNoiseTile(9011, 68, 256);
    this.coarseNoiseTile = buildNoiseTile(4217, 92, 128);

    this.textures = {
      asphalt: this.createAsphaltSet(),
      sidewalk: this.createSidewalkSet(),
      downtownGlassA: this.createDowntownGlassASet(),
      downtownGlassB: this.createDowntownGlassBSet(),
      residentialBrick: this.createResidentialBrickSet(),
      residentialPlaster: this.createResidentialPlasterSet(),
      roof: this.createRoofSet(),
      grass: this.createGrassSet(),
      sand: this.createSandSet(),
    };
  }

  private finalizeTexture(
    canvas: HTMLCanvasElement,
    kind: 'srgb' | 'linear'
  ): THREE.CanvasTexture {
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = kind === 'srgb' ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.generateMipmaps = true;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.anisotropy = this.anisotropy;
    tex.needsUpdate = true;
    this.trackedTextures.push(tex);
    return tex;
  }

  /**
   * 1. Road Asphalt: fine dark aggregate grain, subtle tire-wear sheen bands,
   * tar-sealed hairline micro-cracks, plus calibrated roughnessMap & bumpMap.
   */
  private createAsphaltSet(): PBRTextureSet {
    const S = this.resolution;
    const rng = createRng(101);
    const diff = createCanvas(S);
    const rough = createCanvas(S);
    const bump = createCanvas(S);

    // Base dark charcoal asphalt
    diff.ctx.fillStyle = '#383e47';
    diff.ctx.fillRect(0, 0, S, S);

    // Roughness base (~0.90 = 230/255)
    rough.ctx.fillStyle = 'rgb(228,228,228)';
    rough.ctx.fillRect(0, 0, S, S);

    // Bump base mid-grey
    bump.ctx.fillStyle = 'rgb(134,134,134)';
    bump.ctx.fillRect(0, 0, S, S);

    // Subtle organic tonal variation patches (wrapped across tile borders)
    for (let i = 0; i < 36; i++) {
      const x = rng() * S;
      const y = rng() * S;
      const r = (0.06 + rng() * 0.14) * S;
      const light = rng() > 0.5;
      for (const ox of [-S, 0, S]) {
        for (const oy of [-S, 0, S]) {
          if (x + ox + r < 0 || x + ox - r > S || y + oy + r < 0 || y + oy - r > S) continue;
          const grad = diff.ctx.createRadialGradient(x + ox, y + oy, 0, x + ox, y + oy, r);
          grad.addColorStop(0, light ? 'rgba(92,98,108,0.11)' : 'rgba(26,30,36,0.14)');
          grad.addColorStop(1, 'rgba(0,0,0,0)');
          diff.ctx.fillStyle = grad;
          diff.ctx.fillRect(x + ox - r, y + oy - r, r * 2, r * 2);
        }
      }
    }

    // Subtle longitudinal tire-wear polish tracks (slightly darker + smoother roughness)
    const trackPositions = [0.22, 0.36, 0.64, 0.78];
    for (const tp of trackPositions) {
      const tx = tp * S;
      const tw = S * 0.085;
      const dGrad = diff.ctx.createLinearGradient(tx - tw, 0, tx + tw, 0);
      dGrad.addColorStop(0, 'rgba(20,23,28,0)');
      dGrad.addColorStop(0.5, 'rgba(20,23,28,0.18)');
      dGrad.addColorStop(1, 'rgba(20,23,28,0)');
      diff.ctx.fillStyle = dGrad;
      diff.ctx.fillRect(tx - tw, 0, tw * 2, S);

      const rGrad = rough.ctx.createLinearGradient(tx - tw, 0, tx + tw, 0);
      rGrad.addColorStop(0, 'rgba(170,170,170,0)');
      rGrad.addColorStop(0.5, 'rgba(165,165,165,0.45)');
      rGrad.addColorStop(1, 'rgba(170,170,170,0)');
      rough.ctx.fillStyle = rGrad;
      rough.ctx.fillRect(tx - tw, 0, tw * 2, S);
    }

    // Mineral aggregate speckles
    const pebbleCount = Math.floor(S * 3.2);
    for (let i = 0; i < pebbleCount; i++) {
      const px = rng() * S;
      const py = rng() * S;
      const pr = 0.8 + rng() * (S / 420);
      const bright = rng() > 0.45;
      diff.ctx.fillStyle = bright ? 'rgba(130,136,146,0.28)' : 'rgba(18,20,24,0.34)';
      diff.ctx.fillRect(px, py, pr, pr);
      bump.ctx.fillStyle = bright ? 'rgba(205,205,205,0.42)' : 'rgba(80,80,80,0.42)';
      bump.ctx.fillRect(px, py, pr, pr);
    }

    // Fine tar-sealed micro-cracks (wrapped gently)
    const crackCount = 10;
    diff.ctx.lineCap = 'round';
    bump.ctx.lineCap = 'round';
    rough.ctx.lineCap = 'round';
    for (let c = 0; c < crackCount; c++) {
      let cx = rng() * S;
      let cy = rng() * S;
      let angle = rng() * Math.PI * 2;
      const segments = 6 + Math.floor(rng() * 8);
      const stepLen = S * (0.018 + rng() * 0.025);

      diff.ctx.strokeStyle = 'rgba(20,22,26,0.52)';
      diff.ctx.lineWidth = Math.max(1, S / 512);
      bump.ctx.strokeStyle = 'rgba(42,42,42,0.75)';
      bump.ctx.lineWidth = Math.max(1.2, S / 420);
      rough.ctx.strokeStyle = 'rgba(120,120,120,0.45)';
      rough.ctx.lineWidth = Math.max(1.2, S / 420);

      diff.ctx.beginPath();
      bump.ctx.beginPath();
      rough.ctx.beginPath();
      diff.ctx.moveTo(cx, cy);
      bump.ctx.moveTo(cx, cy);
      rough.ctx.moveTo(cx, cy);

      for (let s = 0; s < segments; s++) {
        angle += (rng() - 0.5) * 0.9;
        cx += Math.cos(angle) * stepLen;
        cy += Math.sin(angle) * stepLen;
        diff.ctx.lineTo(cx, cy);
        bump.ctx.lineTo(cx, cy);
        rough.ctx.lineTo(cx, cy);
      }
      diff.ctx.stroke();
      bump.ctx.stroke();
      rough.ctx.stroke();
    }

    // Layer crisp aggregate noise
    overlayTiledNoise(diff.ctx, S, this.fineNoiseTile, 0.36, 'overlay');
    overlayTiledNoise(rough.ctx, S, this.fineNoiseTile, 0.22, 'overlay');
    overlayTiledNoise(bump.ctx, S, this.fineNoiseTile, 0.45, 'overlay');

    return {
      map: this.finalizeTexture(diff.canvas, 'srgb'),
      roughnessMap: this.finalizeTexture(rough.canvas, 'linear'),
      bumpMap: this.finalizeTexture(bump.canvas, 'linear'),
    };
  }

  /**
   * 2. Sidewalk Concrete Tiles: 4x4 paving slab grid (1m per slab at 4m tile size)
   * with tonal per-slab variation, crisp expansion joints, bevel highlights, and concrete grain.
   */
  private createSidewalkSet(): PBRTextureSet {
    const S = this.resolution;
    const rng = createRng(202);
    const diff = createCanvas(S);
    const rough = createCanvas(S);
    const bump = createCanvas(S);

    const grid = 4;
    const cell = S / grid;
    const joint = Math.max(2, Math.round(S * 0.0055));

    // Base mortar joint color
    diff.ctx.fillStyle = '#7e838b';
    diff.ctx.fillRect(0, 0, S, S);
    rough.ctx.fillStyle = 'rgb(244,244,244)';
    rough.ctx.fillRect(0, 0, S, S);
    bump.ctx.fillStyle = 'rgb(48,48,48)';
    bump.ctx.fillRect(0, 0, S, S);

    for (let gy = 0; gy < grid; gy++) {
      for (let gx = 0; gx < grid; gx++) {
        const x = gx * cell + joint * 0.5;
        const y = gy * cell + joint * 0.5;
        const w = cell - joint;
        const h = cell - joint;

        // Per-slab subtle natural concrete tone variation
        const delta = Math.round((rng() - 0.5) * 16);
        const r = clampByte(188 + delta);
        const g = clampByte(191 + delta);
        const b = clampByte(194 + delta - Math.round(rng() * 4));
        diff.ctx.fillStyle = `rgb(${r},${g},${b})`;
        diff.ctx.fillRect(x, y, w, h);

        // Subtle highlight bevel along top-left edge and shadow along bottom-right
        diff.ctx.fillStyle = 'rgba(255,255,255,0.14)';
        diff.ctx.fillRect(x, y, w, Math.max(1, joint * 0.6));
        diff.ctx.fillRect(x, y, Math.max(1, joint * 0.6), h);

        diff.ctx.fillStyle = 'rgba(40,44,50,0.12)';
        diff.ctx.fillRect(x, y + h - Math.max(1, joint * 0.6), w, Math.max(1, joint * 0.6));
        diff.ctx.fillRect(x + w - Math.max(1, joint * 0.6), y, Math.max(1, joint * 0.6), h);

        // Roughness per slab (0.82..0.90)
        const rv = clampByte(216 + Math.round((rng() - 0.5) * 18));
        rough.ctx.fillStyle = `rgb(${rv},${rv},${rv})`;
        rough.ctx.fillRect(x, y, w, h);

        // Elevated slab face on bump map
        const bv = clampByte(188 + Math.round((rng() - 0.5) * 14));
        bump.ctx.fillStyle = `rgb(${bv},${bv},${bv})`;
        bump.ctx.fillRect(x, y, w, h);
      }
    }

    // Subtle concrete speckles
    overlayTiledNoise(diff.ctx, S, this.fineNoiseTile, 0.24, 'overlay');
    overlayTiledNoise(diff.ctx, S, this.coarseNoiseTile, 0.12, 'overlay');
    overlayTiledNoise(rough.ctx, S, this.fineNoiseTile, 0.16, 'overlay');
    overlayTiledNoise(bump.ctx, S, this.fineNoiseTile, 0.28, 'overlay');

    return {
      map: this.finalizeTexture(diff.canvas, 'srgb'),
      roughnessMap: this.finalizeTexture(rough.canvas, 'linear'),
      bumpMap: this.finalizeTexture(bump.canvas, 'linear'),
    };
  }

  /**
   * 3A. Downtown Skyscraper Facade Variant A:
   * Modern glass & brushed aluminum curtain wall (4 floors x 6 window bays per 16x16m tile).
   * Smooth reflective tinted glass + matte aluminum mullions + randomly illuminated office windows.
   */
  private createDowntownGlassASet(): PBRTextureSet {
    const S = this.resolution;
    const rng = createRng(303);
    const diff = createCanvas(S);
    const rough = createCanvas(S);
    const bump = createCanvas(S);
    const emissive = createCanvas(S);

    const floors = 4;
    const cols = 6;
    const floorH = S / floors;
    const colW = S / cols;

    // Anodized brushed aluminum frame & spandrel background
    diff.ctx.fillStyle = '#536070';
    diff.ctx.fillRect(0, 0, S, S);
    rough.ctx.fillStyle = 'rgb(156,156,156)'; // satin brushed metal (~0.61)
    rough.ctx.fillRect(0, 0, S, S);
    bump.ctx.fillStyle = 'rgb(214,214,214)'; // raised mullions
    bump.ctx.fillRect(0, 0, S, S);
    emissive.ctx.fillStyle = '#000000';
    emissive.ctx.fillRect(0, 0, S, S);

    const spandrelH = floorH * 0.24;
    const mullionW = Math.max(3, colW * 0.09);

    for (let f = 0; f < floors; f++) {
      const fy = f * floorH;

      // Horizontal structural floor spandrel panel (metallic dark band + silver lip)
      diff.ctx.fillStyle = '#3c4654';
      diff.ctx.fillRect(0, fy, S, spandrelH);
      diff.ctx.fillStyle = '#7b8a9c';
      diff.ctx.fillRect(0, fy + spandrelH - Math.max(2, S * 0.004), S, Math.max(2, S * 0.004));
      diff.ctx.fillStyle = '#2c3440';
      diff.ctx.fillRect(0, fy, S, Math.max(2, S * 0.003));

      rough.ctx.fillStyle = 'rgb(178,178,178)';
      rough.ctx.fillRect(0, fy, S, spandrelH);
      bump.ctx.fillStyle = 'rgb(236,236,236)';
      bump.ctx.fillRect(0, fy, S, spandrelH);

      const glassY = fy + spandrelH;
      const glassH = floorH - spandrelH - Math.max(2, S * 0.004);

      for (let c = 0; c < cols; c++) {
        const gx = c * colW + mullionW * 0.5;
        const gw = colW - mullionW;

        const isLit = rng() < 0.21;
        const hasBlinds = !isLit && rng() < 0.34;
        const tone = rng();

        // Rich tinted curtain-wall glass gradient (darker top ceiling reflection, cooler sky tint)
        const grad = diff.ctx.createLinearGradient(gx, glassY, gx, glassY + glassH);
        if (isLit) {
          grad.addColorStop(0, '#9bb0c2');
          grad.addColorStop(0.35, '#d7d0be');
          grad.addColorStop(1, '#7c8b96');
        } else {
          const rTop = Math.round(32 + tone * 16);
          const gTop = Math.round(52 + tone * 20);
          const bTop = Math.round(74 + tone * 24);
          grad.addColorStop(0, `rgb(${rTop},${gTop},${bTop})`);
          grad.addColorStop(0.55, `rgb(${rTop + 18},${gTop + 26},${bTop + 34})`);
          grad.addColorStop(1, `rgb(${rTop + 6},${gTop + 14},${bTop + 22})`);
        }
        diff.ctx.fillStyle = grad;
        diff.ctx.fillRect(gx, glassY, gw, glassH);

        // Subtle office interior horizontal blinds or ceiling light strip
        if (hasBlinds) {
          const blindH = glassH * (0.25 + rng() * 0.45);
          diff.ctx.fillStyle = 'rgba(182,196,210,0.22)';
          diff.ctx.fillRect(gx, glassY, gw, blindH);
        } else if (isLit) {
          // Subtle interior ceiling fixture bands
          diff.ctx.fillStyle = 'rgba(255,244,214,0.42)';
          diff.ctx.fillRect(gx + gw * 0.12, glassY + glassH * 0.14, gw * 0.76, glassH * 0.18);
        }

        // Subtle diagonal sky sheen inside glass pane
        diff.ctx.fillStyle = 'rgba(210,234,255,0.08)';
        diff.ctx.beginPath();
        diff.ctx.moveTo(gx, glassY);
        diff.ctx.lineTo(gx + gw * 0.65, glassY);
        diff.ctx.lineTo(gx, glassY + glassH * 0.65);
        diff.ctx.closePath();
        diff.ctx.fill();

        // Glass roughness: very glossy (0.14 = 36/255) so studio reflections pop against matte frames!
        rough.ctx.fillStyle = 'rgb(34,34,34)';
        rough.ctx.fillRect(gx, glassY, gw, glassH);

        // Recessed glass on bump map
        bump.ctx.fillStyle = 'rgb(86,86,86)';
        bump.ctx.fillRect(gx, glassY, gw, glassH);

        // Soft office illumination on emissive map
        if (isLit) {
          const warm = rng() > 0.35;
          const eGrad = emissive.ctx.createLinearGradient(gx, glassY, gx, glassY + glassH);
          eGrad.addColorStop(0, warm ? '#ffe2ad' : '#cfe8ff');
          eGrad.addColorStop(0.6, warm ? '#c99f62' : '#7ba6cc');
          eGrad.addColorStop(1, '#2a2a30');
          emissive.ctx.fillStyle = eGrad;
          emissive.ctx.fillRect(gx + 1, glassY + 1, gw - 2, glassH - 2);
        }
      }
    }

    overlayTiledNoise(diff.ctx, S, this.fineNoiseTile, 0.08, 'overlay');

    return {
      map: this.finalizeTexture(diff.canvas, 'srgb'),
      roughnessMap: this.finalizeTexture(rough.canvas, 'linear'),
      bumpMap: this.finalizeTexture(bump.canvas, 'linear'),
      emissiveMap: this.finalizeTexture(emissive.canvas, 'srgb'),
    };
  }

  /**
   * 3B. Downtown Skyscraper Facade Variant B:
   * Architectural concrete/stone piers with dark bronze/teal ribbon windows & horizontal louvers
   * (4 floors x 4 wide bays per 16x16m tile).
   */
  private createDowntownGlassBSet(): PBRTextureSet {
    const S = this.resolution;
    const rng = createRng(404);
    const diff = createCanvas(S);
    const rough = createCanvas(S);
    const bump = createCanvas(S);
    const emissive = createCanvas(S);

    const floors = 4;
    const cols = 4;
    const floorH = S / floors;
    const colW = S / cols;

    // Light architectural limestone/precast concrete cladding
    diff.ctx.fillStyle = '#c8c4bc';
    diff.ctx.fillRect(0, 0, S, S);
    rough.ctx.fillStyle = 'rgb(212,212,212)'; // matte stone (~0.83)
    rough.ctx.fillRect(0, 0, S, S);
    bump.ctx.fillStyle = 'rgb(220,220,220)'; // raised cladding piers
    bump.ctx.fillRect(0, 0, S, S);
    emissive.ctx.fillStyle = '#000000';
    emissive.ctx.fillRect(0, 0, S, S);

    // Subtle stone panel joints
    diff.ctx.strokeStyle = 'rgba(72,70,66,0.28)';
    diff.ctx.lineWidth = Math.max(1.5, S / 512);
    bump.ctx.strokeStyle = 'rgba(130,130,130,0.6)';
    bump.ctx.lineWidth = Math.max(1.5, S / 512);
    for (let f = 0; f < floors; f++) {
      const y = f * floorH;
      diff.ctx.beginPath();
      diff.ctx.moveTo(0, y);
      diff.ctx.lineTo(S, y);
      diff.ctx.stroke();
      bump.ctx.beginPath();
      bump.ctx.moveTo(0, y);
      bump.ctx.lineTo(S, y);
      bump.ctx.stroke();
    }

    const spandrelTop = floorH * 0.22;
    const spandrelBot = floorH * 0.16;
    const pierW = colW * 0.2;

    for (let f = 0; f < floors; f++) {
      const fy = f * floorH;
      const winY = fy + spandrelTop;
      const winH = floorH - spandrelTop - spandrelBot;

      // Subtle architectural shadow band beneath each spandrel
      diff.ctx.fillStyle = 'rgba(40,42,46,0.14)';
      diff.ctx.fillRect(0, fy + spandrelTop - Math.max(2, S * 0.005), S, Math.max(2, S * 0.005));

      for (let c = 0; c < cols; c++) {
        const wx = c * colW + pierW * 0.5;
        const ww = colW - pierW;
        const isLit = rng() < 0.18;

        // Dark charcoal metal recessed window frame
        const framePad = Math.max(2, S * 0.006);
        diff.ctx.fillStyle = '#2d343d';
        diff.ctx.fillRect(wx - framePad, winY - framePad, ww + framePad * 2, winH + framePad * 2);
        rough.ctx.fillStyle = 'rgb(142,142,142)';
        rough.ctx.fillRect(wx - framePad, winY - framePad, ww + framePad * 2, winH + framePad * 2);
        bump.ctx.fillStyle = 'rgb(138,138,138)';
        bump.ctx.fillRect(wx - framePad, winY - framePad, ww + framePad * 2, winH + framePad * 2);

        // Glass interior (split by a slender center vertical mullion)
        const grad = diff.ctx.createLinearGradient(wx, winY, wx, winY + winH);
        if (isLit) {
          grad.addColorStop(0, '#c2c8c8');
          grad.addColorStop(0.5, '#e2d7be');
          grad.addColorStop(1, '#7c848c');
        } else {
          const v = Math.round(rng() * 14);
          grad.addColorStop(0, `rgb(${26 + v},${40 + v},${54 + v})`);
          grad.addColorStop(0.6, `rgb(${44 + v},${64 + v},${82 + v})`);
          grad.addColorStop(1, `rgb(${30 + v},${44 + v},${58 + v})`);
        }
        diff.ctx.fillStyle = grad;
        diff.ctx.fillRect(wx, winY, ww, winH);

        rough.ctx.fillStyle = 'rgb(38,38,38)';
        rough.ctx.fillRect(wx, winY, ww, winH);
        bump.ctx.fillStyle = 'rgb(64,64,64)';
        bump.ctx.fillRect(wx, winY, ww, winH);

        // Center vertical slim mullion
        const midX = wx + ww * 0.5 - Math.max(1, S * 0.0025);
        const midW = Math.max(2, S * 0.005);
        diff.ctx.fillStyle = '#38414c';
        diff.ctx.fillRect(midX, winY, midW, winH);
        rough.ctx.fillStyle = 'rgb(150,150,150)';
        rough.ctx.fillRect(midX, winY, midW, winH);
        bump.ctx.fillStyle = 'rgb(172,172,172)';
        bump.ctx.fillRect(midX, winY, midW, winH);

        if (isLit) {
          emissive.ctx.fillStyle = rng() > 0.4 ? '#d9b578' : '#a8c8e8';
          emissive.ctx.fillRect(wx + 2, winY + 2, ww * 0.5 - 4, winH - 4);
          emissive.ctx.fillRect(wx + ww * 0.5 + 2, winY + 2, ww * 0.5 - 4, winH - 4);
        }
      }
    }

    overlayTiledNoise(diff.ctx, S, this.fineNoiseTile, 0.22, 'overlay');
    overlayTiledNoise(bump.ctx, S, this.fineNoiseTile, 0.2, 'overlay');

    return {
      map: this.finalizeTexture(diff.canvas, 'srgb'),
      roughnessMap: this.finalizeTexture(rough.canvas, 'linear'),
      bumpMap: this.finalizeTexture(bump.canvas, 'linear'),
      emissiveMap: this.finalizeTexture(emissive.canvas, 'srgb'),
    };
  }

  /**
   * 4A. Residential Facade Variant A:
   * Warm urban masonry / brick apartment facade (4 floors x 4 bays per 12x12m tile)
   * with subtle brick courses, stone lintels/sills, cornices, and cozy windows.
   */
  private createResidentialBrickSet(): PBRTextureSet {
    const S = this.resolution;
    const rng = createRng(505);
    const diff = createCanvas(S);
    const rough = createCanvas(S);
    const bump = createCanvas(S);
    const emissive = createCanvas(S);

    // Mortar base (neutral warm grey so material tint works across terracotta/sand/slate)
    diff.ctx.fillStyle = '#b4aca2';
    diff.ctx.fillRect(0, 0, S, S);
    rough.ctx.fillStyle = 'rgb(236,236,236)';
    rough.ctx.fillRect(0, 0, S, S);
    bump.ctx.fillStyle = 'rgb(112,112,112)';
    bump.ctx.fillRect(0, 0, S, S);
    emissive.ctx.fillStyle = '#000000';
    emissive.ctx.fillRect(0, 0, S, S);

    // Running-bond brick courses
    const brickRows = 32;
    const brickCols = 16;
    const bh = S / brickRows;
    const bw = S / brickCols;
    const mortar = Math.max(1, S / 512);

    for (let r = 0; r < brickRows; r++) {
      const offsetX = (r % 2) * (bw * 0.5);
      for (let c = -1; c <= brickCols; c++) {
        const bx = c * bw + offsetX + mortar * 0.5;
        const by = r * bh + mortar * 0.5;
        const delta = Math.round((rng() - 0.5) * 26);
        const cr = clampByte(206 + delta);
        const cg = clampByte(192 + delta - 4);
        const cb = clampByte(180 + delta - 6);
        diff.ctx.fillStyle = `rgb(${cr},${cg},${cb})`;
        diff.ctx.fillRect(bx, by, bw - mortar, bh - mortar);

        const bv = clampByte(184 + Math.round((rng() - 0.5) * 22));
        bump.ctx.fillStyle = `rgb(${bv},${bv},${bv})`;
        bump.ctx.fillRect(bx, by, bw - mortar, bh - mortar);
      }
    }

    const floors = 4;
    const cols = 4;
    const floorH = S / floors;
    const colW = S / cols;

    for (let f = 0; f < floors; f++) {
      const fy = f * floorH;

      // Stone horizontal stringcourse / cornice band per floor
      const bandH = Math.max(4, floorH * 0.085);
      diff.ctx.fillStyle = '#d4cfc5';
      diff.ctx.fillRect(0, fy, S, bandH);
      diff.ctx.fillStyle = 'rgba(42,38,34,0.22)';
      diff.ctx.fillRect(0, fy + bandH, S, Math.max(2, bandH * 0.35));
      bump.ctx.fillStyle = 'rgb(242,242,242)';
      bump.ctx.fillRect(0, fy, S, bandH);

      for (let c = 0; c < cols; c++) {
        const cx = c * colW + colW * 0.22;
        const ww = colW * 0.56;
        const wy = fy + floorH * 0.24;
        const wh = floorH * 0.54;
        const isLit = rng() < 0.16;

        // Concrete lintel & projecting windowsill
        const sillPad = Math.max(3, ww * 0.08);
        const sillH = Math.max(4, wh * 0.09);
        diff.ctx.fillStyle = '#dcd7ce';
        diff.ctx.fillRect(cx - sillPad, wy - sillH * 0.8, ww + sillPad * 2, sillH * 0.85);
        diff.ctx.fillRect(cx - sillPad, wy + wh, ww + sillPad * 2, sillH);
        bump.ctx.fillStyle = 'rgb(248,248,248)';
        bump.ctx.fillRect(cx - sillPad, wy - sillH * 0.8, ww + sillPad * 2, sillH * 0.85);
        bump.ctx.fillRect(cx - sillPad, wy + wh, ww + sillPad * 2, sillH);

        // White painted window casing
        const frame = Math.max(3, ww * 0.075);
        diff.ctx.fillStyle = '#eae6de';
        diff.ctx.fillRect(cx, wy, ww, wh);
        rough.ctx.fillStyle = 'rgb(185,185,185)';
        rough.ctx.fillRect(cx, wy, ww, wh);
        bump.ctx.fillStyle = 'rgb(150,150,150)';
        bump.ctx.fillRect(cx, wy, ww, wh);

        // Interior glass pane
        const gx = cx + frame;
        const gy = wy + frame;
        const gw = ww - frame * 2;
        const gh = wh - frame * 2;

        const gGrad = diff.ctx.createLinearGradient(gx, gy, gx, gy + gh);
        if (isLit) {
          gGrad.addColorStop(0, '#ead8b2');
          gGrad.addColorStop(1, '#a9916b');
        } else {
          gGrad.addColorStop(0, '#2c3a47');
          gGrad.addColorStop(0.55, '#415566');
          gGrad.addColorStop(1, '#26323d');
        }
        diff.ctx.fillStyle = gGrad;
        diff.ctx.fillRect(gx, gy, gw, gh);

        // Subtle curtain drape on one side
        if (!isLit && rng() < 0.45) {
          diff.ctx.fillStyle = 'rgba(218,210,196,0.24)';
          diff.ctx.fillRect(gx, gy, gw * 0.28, gh);
        }

        // Cross muntins (2x2 sash)
        const muntin = Math.max(2, frame * 0.55);
        diff.ctx.fillStyle = '#e4e0d8';
        diff.ctx.fillRect(gx + gw * 0.5 - muntin * 0.5, gy, muntin, gh);
        diff.ctx.fillRect(gx, gy + gh * 0.46 - muntin * 0.5, gw, muntin);

        // Glossy glass roughness vs matte brick
        rough.ctx.fillStyle = 'rgb(44,44,44)';
        rough.ctx.fillRect(gx, gy, gw, gh);
        bump.ctx.fillStyle = 'rgb(64,64,64)';
        bump.ctx.fillRect(gx, gy, gw, gh);

        if (isLit) {
          emissive.ctx.fillStyle = '#e6ba74';
          emissive.ctx.fillRect(gx + 1, gy + 1, gw - 2, gh - 2);
        }
      }
    }

    overlayTiledNoise(diff.ctx, S, this.fineNoiseTile, 0.2, 'overlay');
    overlayTiledNoise(bump.ctx, S, this.fineNoiseTile, 0.22, 'overlay');

    return {
      map: this.finalizeTexture(diff.canvas, 'srgb'),
      roughnessMap: this.finalizeTexture(rough.canvas, 'linear'),
      bumpMap: this.finalizeTexture(bump.canvas, 'linear'),
      emissiveMap: this.finalizeTexture(emissive.canvas, 'srgb'),
    };
  }

  /**
   * 4B. Residential Facade Variant B:
   * Clean stucco / plaster apartment facade (4 floors x 4 bays per 12x12m tile)
   * with neat framed windows, dark metal Juliet balcony railings, and crisp cornices.
   */
  private createResidentialPlasterSet(): PBRTextureSet {
    const S = this.resolution;
    const rng = createRng(606);
    const diff = createCanvas(S);
    const rough = createCanvas(S);
    const bump = createCanvas(S);
    const emissive = createCanvas(S);

    // Smooth light neutral plaster (tinted cleanly by material color)
    diff.ctx.fillStyle = '#e5e0d6';
    diff.ctx.fillRect(0, 0, S, S);
    rough.ctx.fillStyle = 'rgb(224,224,224)';
    rough.ctx.fillRect(0, 0, S, S);
    bump.ctx.fillStyle = 'rgb(184,184,184)';
    bump.ctx.fillRect(0, 0, S, S);
    emissive.ctx.fillStyle = '#000000';
    emissive.ctx.fillRect(0, 0, S, S);

    // Subtle vertical stucco panel seams
    const floors = 4;
    const cols = 4;
    const floorH = S / floors;
    const colW = S / cols;

    for (let f = 0; f < floors; f++) {
      const fy = f * floorH;

      // Decorative floor cornice molding
      const corniceH = Math.max(4, floorH * 0.075);
      diff.ctx.fillStyle = '#f2eee6';
      diff.ctx.fillRect(0, fy, S, corniceH);
      diff.ctx.fillStyle = 'rgba(70,66,58,0.16)';
      diff.ctx.fillRect(0, fy + corniceH, S, Math.max(2, corniceH * 0.45));
      bump.ctx.fillStyle = 'rgb(240,240,240)';
      bump.ctx.fillRect(0, fy, S, corniceH);

      for (let c = 0; c < cols; c++) {
        const cx = c * colW + colW * 0.2;
        const ww = colW * 0.6;
        const wy = fy + floorH * 0.2;
        const wh = floorH * 0.62;
        const isLit = rng() < 0.14;

        // Recessed shadow surround
        const pad = Math.max(2, ww * 0.05);
        diff.ctx.fillStyle = '#a8a298';
        diff.ctx.fillRect(cx - pad, wy - pad, ww + pad * 2, wh + pad * 2);

        // Dark charcoal slim residential window frame
        const frame = Math.max(3, ww * 0.06);
        diff.ctx.fillStyle = '#3b424c';
        diff.ctx.fillRect(cx, wy, ww, wh);
        rough.ctx.fillStyle = 'rgb(148,148,148)';
        rough.ctx.fillRect(cx, wy, ww, wh);
        bump.ctx.fillStyle = 'rgb(120,120,120)';
        bump.ctx.fillRect(cx, wy, ww, wh);

        // Glass pane
        const gx = cx + frame;
        const gy = wy + frame;
        const gw = ww - frame * 2;
        const gh = wh - frame * 2;

        const gGrad = diff.ctx.createLinearGradient(gx, gy, gx, gy + gh);
        if (isLit) {
          gGrad.addColorStop(0, '#f0dec0');
          gGrad.addColorStop(1, '#b69c74');
        } else {
          gGrad.addColorStop(0, '#2a3946');
          gGrad.addColorStop(0.5, '#465e70');
          gGrad.addColorStop(1, '#2d3d4a');
        }
        diff.ctx.fillStyle = gGrad;
        diff.ctx.fillRect(gx, gy, gw, gh);

        // Center divider
        const midW = Math.max(2, frame * 0.6);
        diff.ctx.fillStyle = '#3b424c';
        diff.ctx.fillRect(gx + gw * 0.5 - midW * 0.5, gy, midW, gh);

        // Glossy glass roughness
        rough.ctx.fillStyle = 'rgb(42,42,42)';
        rough.ctx.fillRect(gx, gy, gw, gh);
        bump.ctx.fillStyle = 'rgb(60,60,60)';
        bump.ctx.fillRect(gx, gy, gw, gh);

        // Lower Juliet balcony metal railing bars
        const railY = wy + wh * 0.66;
        const railH = wh * 0.34;
        const barW = Math.max(1.5, ww * 0.022);
        diff.ctx.fillStyle = '#2d333b';
        diff.ctx.fillRect(cx - pad, railY, ww + pad * 2, Math.max(2.5, barW * 1.5));
        bump.ctx.fillStyle = 'rgb(228,228,228)';
        bump.ctx.fillRect(cx - pad, railY, ww + pad * 2, Math.max(2.5, barW * 1.5));
        const pickets = 6;
        for (let p = 0; p <= pickets; p++) {
          const px = cx + (p / pickets) * (ww - barW);
          diff.ctx.fillRect(px, railY, barW, railH);
          bump.ctx.fillRect(px, railY, barW, railH);
        }

        if (isLit) {
          emissive.ctx.fillStyle = '#e5be7e';
          emissive.ctx.fillRect(gx + 1, gy + 1, gw - 2, gh * 0.64);
        }
      }
    }

    overlayTiledNoise(diff.ctx, S, this.fineNoiseTile, 0.22, 'overlay');
    overlayTiledNoise(diff.ctx, S, this.coarseNoiseTile, 0.1, 'overlay');
    overlayTiledNoise(bump.ctx, S, this.fineNoiseTile, 0.24, 'overlay');

    return {
      map: this.finalizeTexture(diff.canvas, 'srgb'),
      roughnessMap: this.finalizeTexture(rough.canvas, 'linear'),
      bumpMap: this.finalizeTexture(bump.canvas, 'linear'),
      emissiveMap: this.finalizeTexture(emissive.canvas, 'srgb'),
    };
  }

  /**
   * 5. Building Roofs: dark tar-and-gravel bituminous membrane with seam strips,
   * drainage weathering, service hatches, and HVAC ventilation grates.
   */
  private createRoofSet(): PBRTextureSet {
    const S = this.resolution;
    const rng = createRng(707);
    const diff = createCanvas(S);
    const rough = createCanvas(S);
    const bump = createCanvas(S);

    // Base dark bituminous tar & gravel roof
    diff.ctx.fillStyle = '#505660';
    diff.ctx.fillRect(0, 0, S, S);
    rough.ctx.fillStyle = 'rgb(232,232,232)';
    rough.ctx.fillRect(0, 0, S, S);
    bump.ctx.fillStyle = 'rgb(132,132,132)';
    bump.ctx.fillRect(0, 0, S, S);

    // Bituminous roll strips with subtle alternating shade & tar seams
    const rolls = 4;
    const rollW = S / rolls;
    for (let i = 0; i < rolls; i++) {
      const rx = i * rollW;
      diff.ctx.fillStyle = i % 2 === 0 ? 'rgba(255,255,255,0.04)' : 'rgba(0,0,0,0.05)';
      diff.ctx.fillRect(rx, 0, rollW, S);

      // Tar seam overlap strip
      const seamW = Math.max(3, S * 0.008);
      diff.ctx.fillStyle = '#333840';
      diff.ctx.fillRect(rx, 0, seamW, S);
      rough.ctx.fillStyle = 'rgb(165,165,165)';
      rough.ctx.fillRect(rx, 0, seamW, S);
      bump.ctx.fillStyle = 'rgb(176,176,176)';
      bump.ctx.fillRect(rx, 0, seamW, S);
    }

    // Cross membrane seam lines
    for (let j = 0; j < 4; j++) {
      const ry = j * (S / 4);
      const seamH = Math.max(2, S * 0.005);
      diff.ctx.fillStyle = 'rgba(38,42,48,0.65)';
      diff.ctx.fillRect(0, ry, S, seamH);
      bump.ctx.fillStyle = 'rgb(162,162,162)';
      bump.ctx.fillRect(0, ry, S, seamH);
    }

    // Subtle rain-drainage weathering patches
    for (let i = 0; i < 18; i++) {
      const wx = rng() * S;
      const wy = rng() * S;
      const wr = S * (0.06 + rng() * 0.12);
      const grad = diff.ctx.createRadialGradient(wx, wy, 0, wx, wy, wr);
      grad.addColorStop(0, 'rgba(28,32,38,0.18)');
      grad.addColorStop(1, 'rgba(0,0,0,0)');
      diff.ctx.fillStyle = grad;
      diff.ctx.fillRect(wx - wr, wy - wr, wr * 2, wr * 2);
    }

    // Technical metal access hatch (top-left quadrant)
    const hx = S * 0.14;
    const hy = S * 0.16;
    const hw = S * 0.17;
    const hh = S * 0.14;
    diff.ctx.fillStyle = '#363b42';
    diff.ctx.fillRect(hx - 4, hy - 4, hw + 8, hh + 8);
    diff.ctx.fillStyle = '#737c88';
    diff.ctx.fillRect(hx, hy, hw, hh);
    diff.ctx.strokeStyle = '#474f59';
    diff.ctx.lineWidth = Math.max(2, S * 0.004);
    diff.ctx.strokeRect(hx + hw * 0.1, hy + hh * 0.1, hw * 0.8, hh * 0.8);
    rough.ctx.fillStyle = 'rgb(122,122,122)';
    rough.ctx.fillRect(hx, hy, hw, hh);
    bump.ctx.fillStyle = 'rgb(232,232,232)';
    bump.ctx.fillRect(hx, hy, hw, hh);

    // Rooftop ventilation grate / louver unit (lower-right quadrant)
    const vx = S * 0.58;
    const vy = S * 0.56;
    const vw = S * 0.24;
    const vh = S * 0.18;
    diff.ctx.fillStyle = '#3d444e';
    diff.ctx.fillRect(vx - 4, vy - 4, vw + 8, vh + 8);
    diff.ctx.fillStyle = '#68717d';
    diff.ctx.fillRect(vx, vy, vw, vh);
    rough.ctx.fillStyle = 'rgb(130,130,130)';
    rough.ctx.fillRect(vx, vy, vw, vh);
    bump.ctx.fillStyle = 'rgb(220,220,220)';
    bump.ctx.fillRect(vx, vy, vw, vh);

    const slats = 8;
    const slatStep = vh / (slats + 1);
    for (let s = 1; s <= slats; s++) {
      const sy = vy + s * slatStep;
      diff.ctx.fillStyle = '#252a30';
      diff.ctx.fillRect(vx + vw * 0.08, sy, vw * 0.84, Math.max(2, slatStep * 0.36));
      bump.ctx.fillStyle = 'rgb(70,70,70)';
      bump.ctx.fillRect(vx + vw * 0.08, sy, vw * 0.84, Math.max(2, slatStep * 0.36));
    }

    // Gravel & bitumen micro-texture
    overlayTiledNoise(diff.ctx, S, this.fineNoiseTile, 0.35, 'overlay');
    overlayTiledNoise(rough.ctx, S, this.fineNoiseTile, 0.2, 'overlay');
    overlayTiledNoise(bump.ctx, S, this.fineNoiseTile, 0.42, 'overlay');

    return {
      map: this.finalizeTexture(diff.canvas, 'srgb'),
      roughnessMap: this.finalizeTexture(rough.canvas, 'linear'),
      bumpMap: this.finalizeTexture(bump.canvas, 'linear'),
    };
  }

  /**
   * 6A. Park & Courtyard Grass: natural meadow grass with soft tonal dapple
   * and organic grass-blade noise.
   */
  private createGrassSet(): PBRTextureSet {
    const S = this.resolution;
    const rng = createRng(808);
    const diff = createCanvas(S);
    const rough = createCanvas(S);
    const bump = createCanvas(S);

    diff.ctx.fillStyle = '#5c8f4a';
    diff.ctx.fillRect(0, 0, S, S);
    rough.ctx.fillStyle = 'rgb(236,236,236)';
    rough.ctx.fillRect(0, 0, S, S);
    bump.ctx.fillStyle = 'rgb(128,128,128)';
    bump.ctx.fillRect(0, 0, S, S);

    // Wrapped organic sunlit/shaded meadow dapple patches
    for (let i = 0; i < 42; i++) {
      const x = rng() * S;
      const y = rng() * S;
      const r = S * (0.05 + rng() * 0.13);
      const warm = rng() > 0.45;
      for (const ox of [-S, 0, S]) {
        for (const oy of [-S, 0, S]) {
          if (x + ox + r < 0 || x + ox - r > S || y + oy + r < 0 || y + oy - r > S) continue;
          const grad = diff.ctx.createRadialGradient(x + ox, y + oy, 0, x + ox, y + oy, r);
          grad.addColorStop(0, warm ? 'rgba(130,174,84,0.22)' : 'rgba(54,94,46,0.22)');
          grad.addColorStop(1, 'rgba(0,0,0,0)');
          diff.ctx.fillStyle = grad;
          diff.ctx.fillRect(x + ox - r, y + oy - r, r * 2, r * 2);
        }
      }
    }

    // Crisp grass blade micro-strokes
    const bladeCount = Math.floor(S * 2.8);
    for (let i = 0; i < bladeCount; i++) {
      const x = rng() * S;
      const y = rng() * S;
      const len = 3 + rng() * (S / 120);
      const lean = (rng() - 0.5) * len * 0.8;
      const bright = rng() > 0.45;
      diff.ctx.strokeStyle = bright ? 'rgba(146,188,96,0.34)' : 'rgba(46,84,40,0.34)';
      diff.ctx.lineWidth = Math.max(1, S / 512);
      diff.ctx.beginPath();
      diff.ctx.moveTo(x, y);
      diff.ctx.lineTo(x + lean, y - len);
      diff.ctx.stroke();

      bump.ctx.strokeStyle = bright ? 'rgba(186,186,186,0.38)' : 'rgba(84,84,84,0.38)';
      bump.ctx.lineWidth = Math.max(1, S / 512);
      bump.ctx.beginPath();
      bump.ctx.moveTo(x, y);
      bump.ctx.lineTo(x + lean, y - len);
      bump.ctx.stroke();
    }

    overlayTiledNoise(diff.ctx, S, this.fineNoiseTile, 0.24, 'overlay');
    overlayTiledNoise(bump.ctx, S, this.fineNoiseTile, 0.34, 'overlay');

    return {
      map: this.finalizeTexture(diff.canvas, 'srgb'),
      roughnessMap: this.finalizeTexture(rough.canvas, 'linear'),
      bumpMap: this.finalizeTexture(bump.canvas, 'linear'),
    };
  }

  /**
   * 6B. Waterfront Beach Sand: warm coastal sand with gentle wind-swept ripples
   * and fine mineral grain.
   */
  private createSandSet(): PBRTextureSet {
    const S = this.resolution;
    const rng = createRng(909);
    const diff = createCanvas(S);
    const rough = createCanvas(S);
    const bump = createCanvas(S);

    diff.ctx.fillStyle = '#dec79a';
    diff.ctx.fillRect(0, 0, S, S);
    rough.ctx.fillStyle = 'rgb(232,232,232)';
    rough.ctx.fillRect(0, 0, S, S);
    bump.ctx.fillStyle = 'rgb(128,128,128)';
    bump.ctx.fillRect(0, 0, S, S);

    // Seamless periodic wind-swept sand ripple waves (period divides S cleanly)
    const waves = 12;
    for (let y = 0; y < S; y += 2) {
      const phase = (y / S) * Math.PI * 2 * waves;
      const wave = Math.sin(phase);
      const alpha = Math.abs(wave) * 0.085;
      diff.ctx.fillStyle = wave > 0 ? `rgba(255,246,224,${alpha})` : `rgba(154,126,86,${alpha})`;
      diff.ctx.fillRect(0, y, S, 2);

      const bv = clampByte(128 + wave * 34);
      bump.ctx.fillStyle = `rgb(${bv},${bv},${bv})`;
      bump.ctx.fillRect(0, y, S, 2);
    }

    // Subtle quartz & shell speckles
    const grainCount = Math.floor(S * 2.4);
    for (let i = 0; i < grainCount; i++) {
      const gx = rng() * S;
      const gy = rng() * S;
      const gr = 1 + rng() * (S / 480);
      diff.ctx.fillStyle = rng() > 0.5 ? 'rgba(255,250,236,0.34)' : 'rgba(148,122,82,0.28)';
      diff.ctx.fillRect(gx, gy, gr, gr);
    }

    overlayTiledNoise(diff.ctx, S, this.fineNoiseTile, 0.24, 'overlay');
    overlayTiledNoise(rough.ctx, S, this.fineNoiseTile, 0.16, 'overlay');
    overlayTiledNoise(bump.ctx, S, this.fineNoiseTile, 0.3, 'overlay');

    return {
      map: this.finalizeTexture(diff.canvas, 'srgb'),
      roughnessMap: this.finalizeTexture(rough.canvas, 'linear'),
      bumpMap: this.finalizeTexture(bump.canvas, 'linear'),
    };
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const tex of this.trackedTextures) {
      tex.dispose();
    }
    this.trackedTextures.length = 0;
  }
}
