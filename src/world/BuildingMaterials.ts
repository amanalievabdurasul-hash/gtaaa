import * as THREE from 'three';
import {
  EnhancedFacadeHandle,
  enhanceBuildingFacadeMaterial,
} from './BuildingFacadeShader';

/**
 * Photorealistic procedural PBR material & texture library for city architecture.
 *
 * Generates crisp HTML5 2D Canvas PBR sets (1024x1024 desktop, 512x512 mobile, anisotropy <= 4):
 * - Downtown Curtain-Wall Glass & Anodized Aluminum (4800K-5500K cool office lighting)
 * - Downtown Limestone / Precast Piers with Ribbon Windows (mixed office lighting)
 * - Residential Terracotta / Warm Brick Masonry (detailed sills, lintels, mullions, curtains, 2700K glow)
 * - Residential Modern Concrete Panels & Neoclassical Plaster (recessed dark frames, blinds, warm glow)
 * - Coastal Art-Deco Resort Stucco (panoramic terrace glass, sheer drapes, resort glow)
 * - Ground-Floor Storefront Atlas (8 readable urban businesses with warm lit interiors & signs)
 * - Granite/Limestone Podium & Trim, Panoramic Lobby Glass, Neon Accents, Tar/Gravel Roof, Helipad "H"
 *
 * Uses vertexColors on shared facade materials so 14+ distinct building tints render in minimal
 * draw calls with strictly separated diffuse (SRGBColorSpace) and data maps (NoColorSpace).
 */

export interface BuildingMaterialsOptions {
  isMobile?: boolean;
  maxAnisotropy?: number;
  resolution?: number;
}

export interface StorefrontCellUV {
  id: string;
  u0: number;
  u1: number;
  v0: number;
  v1: number;
}

export const STOREFRONT_ATLAS_COLS = 4;
export const STOREFRONT_ATLAS_ROWS = 2;
export const STOREFRONT_COUNT = STOREFRONT_ATLAS_COLS * STOREFRONT_ATLAS_ROWS;

export const STOREFRONT_CATALOG: readonly {
  id: string;
  sign: string;
  signBg: string;
  signFg: string;
  accent: string;
  interiorWarm: string;
  isResidentialEntry?: boolean;
}[] = [
  {
    id: 'coffee',
    sign: 'COFFEE',
    signBg: '#231b16',
    signFg: '#ffe4b5',
    accent: '#8b4a2b',
    interiorWarm: '#f6c88a',
  },
  {
    id: 'market',
    sign: 'MARKET 24H',
    signBg: '#113a2d',
    signFg: '#d8ffe6',
    accent: '#23825c',
    interiorWarm: '#f0f5d8',
  },
  {
    id: 'hotel',
    sign: 'HOTEL',
    signBg: '#1b2434',
    signFg: '#ffd98a',
    accent: '#c49a45',
    interiorWarm: '#ffe2ad',
  },
  {
    id: 'bank',
    sign: 'BANK',
    signBg: '#1b2638',
    signFg: '#e6f0ff',
    accent: '#4d6f9e',
    interiorWarm: '#dceaff',
  },
  {
    id: 'pharmacy',
    sign: 'PHARMACY',
    signBg: '#133d3a',
    signFg: '#a8ffef',
    accent: '#22a699',
    interiorWarm: '#d8faf2',
  },
  {
    id: 'lounge',
    sign: 'LOUNGE',
    signBg: '#2b1629',
    signFg: '#ffc2e8',
    accent: '#d9548f',
    interiorWarm: '#f4b0c8',
  },
  {
    id: 'barber',
    sign: 'BARBER',
    signBg: '#242933',
    signFg: '#f8fafc',
    accent: '#b83b3b',
    interiorWarm: '#f5d2a4',
  },
  {
    id: 'residence',
    sign: 'RESIDENCE',
    signBg: '#2b2d30',
    signFg: '#efe5d1',
    accent: '#635c51',
    interiorWarm: '#f0cf9b',
    isResidentialEntry: true,
  },
];

export function getStorefrontCellUV(index: number): StorefrontCellUV {
  const safeIdx = ((index % STOREFRONT_COUNT) + STOREFRONT_COUNT) % STOREFRONT_COUNT;
  const col = safeIdx % STOREFRONT_ATLAS_COLS;
  const row = Math.floor(safeIdx / STOREFRONT_ATLAS_COLS);
  const du = 1 / STOREFRONT_ATLAS_COLS;
  const dv = 1 / STOREFRONT_ATLAS_ROWS;
  // Flip V so row 0 is top of canvas (v = 0.5..1.0) and row 1 is bottom (v = 0.0..0.5)
  const v1 = 1 - row * dv;
  const v0 = v1 - dv;
  // Tiny inset (0.002) prevents atlas bleeding across mipmap levels
  const padU = 0.002;
  const padV = 0.003;
  return {
    id: STOREFRONT_CATALOG[safeIdx].id,
    u0: col * du + padU,
    u1: (col + 1) * du - padU,
    v0: v0 + padV,
    v1: v1 - padV,
  };
}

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

function createCanvas(w: number, h = w): {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
} {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Failed to acquire 2D canvas context for BuildingMaterials');
  }
  return { canvas, ctx };
}

function buildNoiseTile(seed: number, contrast = 54, tileSize = 192): HTMLCanvasElement {
  const { canvas, ctx } = createCanvas(tileSize);
  const img = ctx.createImageData(tileSize, tileSize);
  const data = img.data;
  const rng = createRng(seed);
  for (let i = 0; i < data.length; i += 4) {
    const v = clampByte(128 + (rng() - 0.5) * contrast);
    data[i] = v;
    data[i + 1] = v;
    data[i + 2] = v;
    data[i + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  return canvas;
}

function overlayNoise(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  tile: HTMLCanvasElement,
  alpha: number,
  op: GlobalCompositeOperation = 'overlay'
): void {
  const pattern = ctx.createPattern(tile, 'repeat');
  if (!pattern) return;
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.globalCompositeOperation = op;
  ctx.fillStyle = pattern;
  ctx.fillRect(0, 0, w, h);
  ctx.restore();
}

export class BuildingMaterials {
  public readonly resolution: number;
  public readonly anisotropy: number;
  public readonly isMobile: boolean;

  // Shared PBR facade & structural materials (strictly minimal count for low Draw Calls)
  public readonly downtownGlassMat: THREE.MeshStandardMaterial;
  public readonly downtownStoneMat: THREE.MeshStandardMaterial;
  public readonly residentialBrickMat: THREE.MeshStandardMaterial;
  public readonly residentialModernMat: THREE.MeshStandardMaterial;
  public readonly coastalDecoMat: THREE.MeshStandardMaterial;
  public readonly storefrontMat: THREE.MeshStandardMaterial;
  public readonly podiumStoneMat: THREE.MeshStandardMaterial;
  public readonly lobbyGlassMat: THREE.MeshStandardMaterial;
  public readonly roofMat: THREE.MeshStandardMaterial;
  public readonly neonAccentMat: THREE.MeshStandardMaterial;
  public readonly helipadMat: THREE.MeshStandardMaterial;

  private readonly textures: THREE.CanvasTexture[] = [];
  private readonly materials: THREE.Material[] = [];
  private readonly windowEmissiveMaterials: THREE.MeshStandardMaterial[] = [];
  private readonly facadeHandles: EnhancedFacadeHandle[] = [];
  private readonly noiseTile: HTMLCanvasElement;
  private disposed = false;

  constructor(options: BuildingMaterialsOptions = {}) {
    this.isMobile = options.isMobile ?? false;
    this.resolution = options.resolution ?? (this.isMobile ? 512 : 1024);
    this.anisotropy = Math.min(4, Math.max(1, options.maxAnisotropy ?? 4));
    this.noiseTile = buildNoiseTile(7331, 66, 192);

    // 1. Downtown Curtain-Wall Glass (4 floors x 6 bays per 14x14m tile -> 3.5m floor height)
    const dtGlass = this.createDowntownCurtainGlassTextures();
    this.downtownGlassMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xffffff,
        vertexColors: true,
        map: dtGlass.map,
        roughnessMap: dtGlass.roughnessMap,
        metalnessMap: dtGlass.metalnessMap,
        bumpMap: dtGlass.bumpMap,
        bumpScale: 0.045,
        emissiveMap: dtGlass.emissiveMap,
        emissive: 0xffffff,
        emissiveIntensity: 0.0,
        roughness: 1.0,
        metalness: 1.0,
        envMapIntensity: 1.55,
      })
    );
    this.facadeHandles.push(
      enhanceBuildingFacadeMaterial(this.downtownGlassMat, {
        parallaxStrength: 0.95,
        windowGrid: [6, 4],
        warmInteriorBias: 0.2,
        isMobile: this.isMobile,
      })
    );
    this.windowEmissiveMaterials.push(this.downtownGlassMat);

    // 2. Downtown Limestone / Precast Concrete Piers + Ribbon Glass (4 floors x 4 bays per 14x14m)
    const dtStone = this.createDowntownStoneRibbonTextures();
    this.downtownStoneMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xffffff,
        vertexColors: true,
        map: dtStone.map,
        roughnessMap: dtStone.roughnessMap,
        metalnessMap: dtStone.metalnessMap,
        bumpMap: dtStone.bumpMap,
        bumpScale: 0.06,
        emissiveMap: dtStone.emissiveMap,
        emissive: 0xffffff,
        emissiveIntensity: 0.0,
        roughness: 1.0,
        metalness: 1.0,
        envMapIntensity: 1.25,
      })
    );
    this.facadeHandles.push(
      enhanceBuildingFacadeMaterial(this.downtownStoneMat, {
        parallaxStrength: 0.85,
        windowGrid: [4, 4],
        warmInteriorBias: 0.32,
        isMobile: this.isMobile,
      })
    );
    this.windowEmissiveMaterials.push(this.downtownStoneMat);

    // 3. Residential Brick Masonry (4 floors x 4 bays per 12.8x12.8m -> 3.2m floor height)
    const resBrick = this.createResidentialBrickTextures();
    this.residentialBrickMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xffffff,
        vertexColors: true,
        map: resBrick.map,
        roughnessMap: resBrick.roughnessMap,
        metalnessMap: resBrick.metalnessMap,
        bumpMap: resBrick.bumpMap,
        bumpScale: 0.075,
        emissiveMap: resBrick.emissiveMap,
        emissive: 0xffffff,
        emissiveIntensity: 0.0,
        roughness: 1.0,
        metalness: 1.0,
        envMapIntensity: 1.05,
      })
    );
    this.facadeHandles.push(
      enhanceBuildingFacadeMaterial(this.residentialBrickMat, {
        parallaxStrength: 0.82,
        windowGrid: [4, 4],
        warmInteriorBias: 0.85,
        isMobile: this.isMobile,
      })
    );
    this.windowEmissiveMaterials.push(this.residentialBrickMat);

    // 4. Residential Modern Concrete / Neoclassical Plaster (4 floors x 4 bays per 12.8x12.8m)
    const resModern = this.createResidentialModernTextures();
    this.residentialModernMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xffffff,
        vertexColors: true,
        map: resModern.map,
        roughnessMap: resModern.roughnessMap,
        metalnessMap: resModern.metalnessMap,
        bumpMap: resModern.bumpMap,
        bumpScale: 0.055,
        emissiveMap: resModern.emissiveMap,
        emissive: 0xffffff,
        emissiveIntensity: 0.0,
        roughness: 1.0,
        metalness: 1.0,
        envMapIntensity: 1.15,
      })
    );
    this.facadeHandles.push(
      enhanceBuildingFacadeMaterial(this.residentialModernMat, {
        parallaxStrength: 0.85,
        windowGrid: [4, 4],
        warmInteriorBias: 0.72,
        isMobile: this.isMobile,
      })
    );
    this.windowEmissiveMaterials.push(this.residentialModernMat);

    // 5. Coastal Art-Deco Resort & Villa Stucco (4 floors x 4 bays per 13.2x13.2m -> 3.3m floor height)
    const coastal = this.createCoastalArtDecoTextures();
    this.coastalDecoMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xffffff,
        vertexColors: true,
        map: coastal.map,
        roughnessMap: coastal.roughnessMap,
        metalnessMap: coastal.metalnessMap,
        bumpMap: coastal.bumpMap,
        bumpScale: 0.05,
        emissiveMap: coastal.emissiveMap,
        emissive: 0xffffff,
        emissiveIntensity: 0.0,
        roughness: 1.0,
        metalness: 1.0,
        envMapIntensity: 1.25,
      })
    );
    this.facadeHandles.push(
      enhanceBuildingFacadeMaterial(this.coastalDecoMat, {
        parallaxStrength: 0.88,
        windowGrid: [4, 4],
        warmInteriorBias: 0.78,
        isMobile: this.isMobile,
      })
    );
    this.windowEmissiveMaterials.push(this.coastalDecoMat);

    // 6. Ground-Floor Storefront Atlas (8 readable street-level businesses, 1 bay = 4.5m x 4.0m)
    const storefront = this.createStorefrontAtlasTextures();
    this.storefrontMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xffffff,
        map: storefront.map,
        roughnessMap: storefront.roughnessMap,
        metalnessMap: storefront.metalnessMap,
        bumpMap: storefront.bumpMap,
        bumpScale: 0.05,
        emissiveMap: storefront.emissiveMap,
        emissive: 0xffffff,
        emissiveIntensity: 0.08,
        roughness: 1.0,
        metalness: 1.0,
        envMapIntensity: 1.3,
      })
    );
    this.facadeHandles.push(
      enhanceBuildingFacadeMaterial(this.storefrontMat, {
        parallaxStrength: 0.0,
        groundAoMinY: 0.18,
        groundAoHeight: 2.8,
        groundAoMinFactor: 0.72,
        isMobile: this.isMobile,
      })
    );

    // 7. Architectural Podium, Columns, Cornices & Parapets (vertex-colored stone/granite/stucco trim)
    const stone = this.createArchitecturalStoneTextures();
    this.podiumStoneMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xffffff,
        vertexColors: true,
        map: stone.map,
        roughnessMap: stone.roughnessMap,
        bumpMap: stone.bumpMap,
        bumpScale: 0.05,
        roughness: 1.0,
        metalness: 0.1,
        envMapIntensity: 1.0,
      })
    );
    this.facadeHandles.push(
      enhanceBuildingFacadeMaterial(this.podiumStoneMat, {
        parallaxStrength: 0.0,
        groundAoMinY: 0.18,
        groundAoHeight: 3.4,
        groundAoMinFactor: 0.66,
        isMobile: this.isMobile,
      })
    );

    // 8. Panoramic Downtown Lobby Glass (warm lit lobby interior at dusk/night, ultra-reflective by day)
    const lobby = this.createLobbyGlassTextures();
    this.lobbyGlassMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xffffff,
        map: lobby.map,
        roughnessMap: lobby.roughnessMap,
        metalnessMap: lobby.metalnessMap,
        bumpMap: lobby.bumpMap,
        bumpScale: 0.035,
        emissiveMap: lobby.emissiveMap,
        emissive: 0xffe4b8,
        emissiveIntensity: 0.12,
        roughness: 1.0,
        metalness: 1.0,
        envMapIntensity: 1.6,
      })
    );
    this.facadeHandles.push(
      enhanceBuildingFacadeMaterial(this.lobbyGlassMat, {
        parallaxStrength: 0.0,
        groundAoMinY: 0.18,
        groundAoHeight: 2.2,
        groundAoMinFactor: 0.76,
        isMobile: this.isMobile,
      })
    );

    // 9. Bituminous Tar & Gravel Roof Deck (sits recessed inside parapets)
    const roof = this.createRoofMembraneTextures();
    this.roofMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xffffff,
        map: roof.map,
        roughnessMap: roof.roughnessMap,
        bumpMap: roof.bumpMap,
        bumpScale: 0.06,
        roughness: 1.0,
        metalness: 0.08,
      })
    );

    // 10. Architectural Neon & Skyscraper Crown Light Strips (vertex-colored, HDR Bloom at night)
    this.neonAccentMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xffffff,
        vertexColors: true,
        emissive: 0xffffff,
        emissiveIntensity: 0.0,
        roughness: 0.22,
        metalness: 0.15,
      })
    );
    // Multiply emissive by vertex colors so cyan/coral/amber/mint strips glow in their true hue!
    this.neonAccentMat.customProgramCacheKey = () => 'building_neon_vcolor_emissive_v1';
    this.neonAccentMat.onBeforeCompile = (shader) => {
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
        #ifdef USE_COLOR
          totalEmissiveRadiance *= vColor.rgb;
        #endif`
      );
    };

    // 11. Procedural Skyscraper Rooftop Helipad ("H" inside yellow safety ring)
    const helipadTex = this.createHelipadTexture();
    this.helipadMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xffffff,
        map: helipadTex,
        roughness: 0.84,
        metalness: 0.06,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -1,
      })
    );
  }

  private trackMat<T extends THREE.Material>(mat: T): T {
    this.materials.push(mat);
    return mat;
  }

  private finalizeTexture(
    canvas: HTMLCanvasElement,
    kind: 'srgb' | 'linear',
    repeat = true
  ): THREE.CanvasTexture {
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = kind === 'srgb' ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    tex.wrapS = repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
    tex.wrapT = repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
    tex.generateMipmaps = true;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.anisotropy = this.anisotropy;
    tex.needsUpdate = true;
    this.textures.push(tex);
    return tex;
  }

  /**
   * 1. Downtown Curtain-Wall Glass & Anodized Aluminum (4 floors x 6 bays).
   * Glass roughness ~0.07 (super reflective sky/sunset!), satin metal mullions ~0.35,
   * ~48% lit offices in cool 4800K-5500K + occasional warm executive rooms & subtle blinds.
   */
  private createDowntownCurtainGlassTextures() {
    const S = this.resolution;
    const rng = createRng(1101);
    const diff = createCanvas(S);
    const rough = createCanvas(S);
    const metal = createCanvas(S);
    const bump = createCanvas(S);
    const emis = createCanvas(S);

    const floors = 4;
    const cols = 6;
    const floorH = S / floors;
    const colW = S / cols;
    const spandrelH = floorH * 0.25;
    const mullionW = Math.max(3, colW * 0.095);

    // Anodized brushed aluminum base
    diff.ctx.fillStyle = '#5c6978';
    diff.ctx.fillRect(0, 0, S, S);
    rough.ctx.fillStyle = 'rgb(92,92,92)'; // satin metal (~0.36)
    rough.ctx.fillRect(0, 0, S, S);
    metal.ctx.fillStyle = 'rgb(218,218,218)'; // metallic mullions (~0.85)
    metal.ctx.fillRect(0, 0, S, S);
    bump.ctx.fillStyle = 'rgb(225,225,225)'; // raised mullions
    bump.ctx.fillRect(0, 0, S, S);
    emis.ctx.fillStyle = '#000000';
    emis.ctx.fillRect(0, 0, S, S);

    for (let f = 0; f < floors; f++) {
      const fy = f * floorH;

      // Structural spandrel panel (opaque metallic shadow-box + crisp silver drip edge)
      diff.ctx.fillStyle = '#384352';
      diff.ctx.fillRect(0, fy, S, spandrelH);
      diff.ctx.fillStyle = '#8b99aa';
      diff.ctx.fillRect(0, fy + spandrelH - Math.max(2, S * 0.004), S, Math.max(2, S * 0.004));
      diff.ctx.fillStyle = '#252d38';
      diff.ctx.fillRect(0, fy, S, Math.max(2, S * 0.003));
      // Subtle weathering drip below spandrel lip
      const drip = diff.ctx.createLinearGradient(0, fy + spandrelH, 0, fy + spandrelH + floorH * 0.1);
      drip.addColorStop(0, 'rgba(18,24,32,0.34)');
      drip.addColorStop(1, 'rgba(18,24,32,0)');
      diff.ctx.fillStyle = drip;
      diff.ctx.fillRect(0, fy + spandrelH, S, floorH * 0.1);

      rough.ctx.fillStyle = 'rgb(108,108,108)'; // 0.42 metallic spandrel
      rough.ctx.fillRect(0, fy, S, spandrelH);
      metal.ctx.fillStyle = 'rgb(196,196,196)';
      metal.ctx.fillRect(0, fy, S, spandrelH);
      bump.ctx.fillStyle = 'rgb(240,240,240)';
      bump.ctx.fillRect(0, fy, S, spandrelH);

      const glassY = fy + spandrelH;
      const glassH = floorH - spandrelH - Math.max(2, S * 0.004);

      for (let c = 0; c < cols; c++) {
        const gx = c * colW + mullionW * 0.5;
        const gw = colW - mullionW;

        const roll = rng();
        const isLit = roll < 0.48;
        const isCoolOffice = rng() < 0.72;
        const isMonitorBlue = !isLit && rng() < 0.08;
        const hasBlinds = rng() < 0.42;

        // Deep architectural glass gradient
        const grad = diff.ctx.createLinearGradient(gx, glassY, gx, glassY + glassH);
        if (isLit) {
          grad.addColorStop(0, isCoolOffice ? '#b4cce0' : '#d8ccb2');
          grad.addColorStop(0.45, isCoolOffice ? '#8fa8be' : '#b7a68a');
          grad.addColorStop(1, '#4c5c6e');
        } else {
          const shift = Math.round((rng() - 0.5) * 18);
          grad.addColorStop(0, `rgb(${24 + shift},${42 + shift},${64 + shift})`);
          grad.addColorStop(0.55, `rgb(${40 + shift},${66 + shift},${94 + shift})`);
          grad.addColorStop(1, `rgb(${22 + shift},${38 + shift},${58 + shift})`);
        }
        diff.ctx.fillStyle = grad;
        diff.ctx.fillRect(gx, glassY, gw, glassH);

        // Recessed upper soffit/header shadow inside window reveal
        const revealH = glassH * 0.16;
        const revGrad = diff.ctx.createLinearGradient(gx, glassY, gx, glassY + revealH);
        revGrad.addColorStop(0, 'rgba(8,14,22,0.62)');
        revGrad.addColorStop(1, 'rgba(8,14,22,0)');
        diff.ctx.fillStyle = revGrad;
        diff.ctx.fillRect(gx, glassY, gw, revealH);

        // Horizontal office venetian blinds on part of windows
        if (hasBlinds) {
          const blindH = glassH * (0.22 + rng() * 0.36);
          diff.ctx.fillStyle = isLit ? 'rgba(225,232,240,0.28)' : 'rgba(148,166,184,0.22)';
          diff.ctx.fillRect(gx, glassY, gw, blindH);
          const slatStep = Math.max(3, Math.round(glassH * 0.065));
          diff.ctx.fillStyle = 'rgba(20,28,36,0.28)';
          for (let sy = glassY + slatStep; sy < glassY + blindH; sy += slatStep) {
            diff.ctx.fillRect(gx, sy, gw, 1);
          }
        }

        // Subtle interior ceiling luminaire & desk silhouette
        if (isLit) {
          diff.ctx.fillStyle = isCoolOffice ? 'rgba(235,248,255,0.44)' : 'rgba(255,240,204,0.44)';
          diff.ctx.fillRect(gx + gw * 0.14, glassY + glassH * 0.12, gw * 0.72, glassH * 0.14);
        }

        // Slim horizontal transom bar + crisp inner window frame bead
        diff.ctx.strokeStyle = 'rgba(25,32,40,0.72)';
        diff.ctx.lineWidth = Math.max(1.5, S / 512);
        diff.ctx.strokeRect(gx + 0.5, glassY + 0.5, gw - 1, glassH - 1);

        // Ultra-glossy glass roughness (0.075 = 19/255) & architectural glass reflectance
        rough.ctx.fillStyle = 'rgb(20,20,20)';
        rough.ctx.fillRect(gx, glassY, gw, glassH);
        metal.ctx.fillStyle = 'rgb(112,112,112)'; // mirror-tinted curtain wall reflectance
        metal.ctx.fillRect(gx, glassY, gw, glassH);
        bump.ctx.fillStyle = 'rgb(64,64,64)'; // recessed behind mullions
        bump.ctx.fillRect(gx, glassY, gw, glassH);

        // Varied office emissive lighting (4800K-5500K cool white, warm accent, or monitor blue)
        if (isLit) {
          const eGrad = emis.ctx.createLinearGradient(gx, glassY, gx, glassY + glassH);
          const lum = 0.65 + rng() * 0.35;
          if (isCoolOffice) {
            const cTop = `rgb(${clampByte(218 * lum)},${clampByte(236 * lum)},${clampByte(255 * lum)})`;
            const cMid = `rgb(${clampByte(142 * lum)},${clampByte(178 * lum)},${clampByte(214 * lum)})`;
            eGrad.addColorStop(0, cTop);
            eGrad.addColorStop(0.55, cMid);
            eGrad.addColorStop(1, '#263547');
          } else {
            const cTop = `rgb(${clampByte(255 * lum)},${clampByte(226 * lum)},${clampByte(168 * lum)})`;
            const cMid = `rgb(${clampByte(202 * lum)},${clampByte(156 * lum)},${clampByte(96 * lum)})`;
            eGrad.addColorStop(0, cTop);
            eGrad.addColorStop(0.58, cMid);
            eGrad.addColorStop(1, '#3b2d1e');
          }
          emis.ctx.fillStyle = eGrad;
          emis.ctx.fillRect(gx + 2, glassY + 2, gw - 4, glassH - 4);

          if (hasBlinds) {
            const blindH = glassH * 0.34;
            emis.ctx.fillStyle = 'rgba(0,0,0,0.48)';
            emis.ctx.fillRect(gx + 2, glassY + 2, gw - 4, blindH);
          }
        } else if (isMonitorBlue) {
          emis.ctx.fillStyle = '#4f88c2';
          emis.ctx.fillRect(gx + gw * 0.25, glassY + glassH * 0.45, gw * 0.5, glassH * 0.36);
        }
      }
    }

    overlayNoise(diff.ctx, S, S, this.noiseTile, 0.08);

    return {
      map: this.finalizeTexture(diff.canvas, 'srgb'),
      roughnessMap: this.finalizeTexture(rough.canvas, 'linear'),
      metalnessMap: this.finalizeTexture(metal.canvas, 'linear'),
      bumpMap: this.finalizeTexture(bump.canvas, 'linear'),
      emissiveMap: this.finalizeTexture(emis.canvas, 'srgb'),
    };
  }

  /**
   * 2. Downtown Architectural Limestone / Concrete Piers with Deep Ribbon Windows (4 floors x 4 bays).
   * Matte carved stone (~0.84 roughness) contrasted against dark satin bronze frames (~0.34)
   * and ultra-smooth reflective glazing (~0.08).
   */
  private createDowntownStoneRibbonTextures() {
    const S = this.resolution;
    const rng = createRng(2202);
    const diff = createCanvas(S);
    const rough = createCanvas(S);
    const metal = createCanvas(S);
    const bump = createCanvas(S);
    const emis = createCanvas(S);

    const floors = 4;
    const cols = 4;
    const floorH = S / floors;
    const colW = S / cols;

    // Neutral light architectural limestone base (tinted by vertex color)
    diff.ctx.fillStyle = '#d4cfc6';
    diff.ctx.fillRect(0, 0, S, S);
    rough.ctx.fillStyle = 'rgb(218,218,218)'; // matte stone (~0.85)
    rough.ctx.fillRect(0, 0, S, S);
    metal.ctx.fillStyle = 'rgb(8,8,8)'; // non-metallic stone
    metal.ctx.fillRect(0, 0, S, S);
    bump.ctx.fillStyle = 'rgb(220,220,220)';
    bump.ctx.fillRect(0, 0, S, S);
    emis.ctx.fillStyle = '#000000';
    emis.ctx.fillRect(0, 0, S, S);

    // Precast stone panel joints & slight tonal variation per stone block
    const panelRows = floors * 2;
    const panelH = S / panelRows;
    for (let pr = 0; pr < panelRows; pr++) {
      const py = pr * panelH;
      for (let pc = 0; pc < cols; pc++) {
        const px = pc * colW;
        const delta = Math.round((rng() - 0.5) * 14);
        diff.ctx.fillStyle = `rgb(${210 + delta},${205 + delta},${196 + delta})`;
        diff.ctx.fillRect(px + 1, py + 1, colW - 2, panelH - 2);
      }
      diff.ctx.fillStyle = 'rgba(56,52,46,0.34)';
      diff.ctx.fillRect(0, py, S, Math.max(1.5, S / 512));
      bump.ctx.fillStyle = 'rgb(138,138,138)';
      bump.ctx.fillRect(0, py, S, Math.max(1.5, S / 512));
    }

    const spandrelTop = floorH * 0.22;
    const spandrelBot = floorH * 0.16;
    const pierW = colW * 0.22;

    for (let f = 0; f < floors; f++) {
      const fy = f * floorH;
      const winY = fy + spandrelTop;
      const winH = floorH - spandrelTop - spandrelBot;

      // Subtle architectural stringcourse ledge & under-shadow
      diff.ctx.fillStyle = '#e5e0d8';
      diff.ctx.fillRect(0, fy, S, Math.max(4, floorH * 0.06));
      diff.ctx.fillStyle = 'rgba(42,38,34,0.22)';
      diff.ctx.fillRect(0, fy + Math.max(4, floorH * 0.06), S, Math.max(3, floorH * 0.04));
      bump.ctx.fillStyle = 'rgb(246,246,246)';
      bump.ctx.fillRect(0, fy, S, Math.max(4, floorH * 0.06));

      for (let c = 0; c < cols; c++) {
        const wx = c * colW + pierW * 0.5;
        const ww = colW - pierW;
        const isLit = rng() < 0.45;
        const cool = rng() < 0.55;

        // Deep stone reveal & sill
        const sillH = Math.max(4, winH * 0.075);
        diff.ctx.fillStyle = '#ece7de';
        diff.ctx.fillRect(wx - 4, winY + winH, ww + 8, sillH);
        diff.ctx.fillStyle = 'rgba(32,28,24,0.24)';
        diff.ctx.fillRect(wx - 4, winY + winH + sillH, ww + 8, Math.max(3, sillH * 0.65));
        bump.ctx.fillStyle = 'rgb(248,248,248)';
        bump.ctx.fillRect(wx - 4, winY + winH, ww + 8, sillH);

        // Dark bronze/charcoal recessed frame (satin metal)
        const fPad = Math.max(3, S * 0.006);
        diff.ctx.fillStyle = '#2a3038';
        diff.ctx.fillRect(wx - fPad, winY - fPad, ww + fPad * 2, winH + fPad * 2);
        rough.ctx.fillStyle = 'rgb(92,92,92)';
        rough.ctx.fillRect(wx - fPad, winY - fPad, ww + fPad * 2, winH + fPad * 2);
        metal.ctx.fillStyle = 'rgb(188,188,188)';
        metal.ctx.fillRect(wx - fPad, winY - fPad, ww + fPad * 2, winH + fPad * 2);
        bump.ctx.fillStyle = 'rgb(132,132,132)';
        bump.ctx.fillRect(wx - fPad, winY - fPad, ww + fPad * 2, winH + fPad * 2);

        // Glass interior
        const gGrad = diff.ctx.createLinearGradient(wx, winY, wx, winY + winH);
        if (isLit) {
          gGrad.addColorStop(0, cool ? '#c2d8ea' : '#e6d3b2');
          gGrad.addColorStop(0.55, cool ? '#8fa8be' : '#b79f78');
          gGrad.addColorStop(1, '#4c5864');
        } else {
          gGrad.addColorStop(0, '#1c2b3a');
          gGrad.addColorStop(0.55, '#334c62');
          gGrad.addColorStop(1, '#203040');
        }
        diff.ctx.fillStyle = gGrad;
        diff.ctx.fillRect(wx, winY, ww, winH);

        // Top reveal shadow inside glass opening
        const rev = diff.ctx.createLinearGradient(wx, winY, wx, winY + winH * 0.22);
        rev.addColorStop(0, 'rgba(10,12,16,0.65)');
        rev.addColorStop(1, 'rgba(10,12,16,0)');
        diff.ctx.fillStyle = rev;
        diff.ctx.fillRect(wx, winY, ww, winH * 0.22);

        // Glossy glass roughness & slight reflection
        rough.ctx.fillStyle = 'rgb(22,22,22)'; // ~0.086
        rough.ctx.fillRect(wx, winY, ww, winH);
        metal.ctx.fillStyle = 'rgb(90,90,90)';
        metal.ctx.fillRect(wx, winY, ww, winH);
        bump.ctx.fillStyle = 'rgb(54,54,54)';
        bump.ctx.fillRect(wx, winY, ww, winH);

        // Center & third mullions
        const mW = Math.max(2, S * 0.005);
        diff.ctx.fillStyle = '#333a44';
        diff.ctx.fillRect(wx + ww * 0.5 - mW * 0.5, winY, mW, winH);
        diff.ctx.fillRect(wx, winY + winH * 0.34, ww, Math.max(1.5, mW * 0.65));
        rough.ctx.fillStyle = 'rgb(96,96,96)';
        rough.ctx.fillRect(wx + ww * 0.5 - mW * 0.5, winY, mW, winH);
        bump.ctx.fillStyle = 'rgb(176,176,176)';
        bump.ctx.fillRect(wx + ww * 0.5 - mW * 0.5, winY, mW, winH);

        if (isLit) {
          const eGrad = emis.ctx.createLinearGradient(wx, winY, wx, winY + winH);
          eGrad.addColorStop(0, cool ? '#d8ecff' : '#ffdda6');
          eGrad.addColorStop(0.65, cool ? '#8ab2d6' : '#c69a5c');
          eGrad.addColorStop(1, '#322d26');
          emis.ctx.fillStyle = eGrad;
          emis.ctx.fillRect(wx + 2, winY + 2, ww * 0.5 - 3, winH - 4);
          emis.ctx.fillRect(wx + ww * 0.5 + 2, winY + 2, ww * 0.5 - 3, winH - 4);
        }
      }
    }

    overlayNoise(diff.ctx, S, S, this.noiseTile, 0.2);
    overlayNoise(bump.ctx, S, S, this.noiseTile, 0.24);

    return {
      map: this.finalizeTexture(diff.canvas, 'srgb'),
      roughnessMap: this.finalizeTexture(rough.canvas, 'linear'),
      metalnessMap: this.finalizeTexture(metal.canvas, 'linear'),
      bumpMap: this.finalizeTexture(bump.canvas, 'linear'),
      emissiveMap: this.finalizeTexture(emis.canvas, 'srgb'),
    };
  }

  /**
   * 3. Residential Brick Masonry (4 floors x 4 bays per 12.8x12.8m tile).
   * Running-bond brick courses with mortar joints, subtle weathering streaks under sills,
   * recessed sash frames, sheer curtains/blinds, and cozy 2700K home lighting + rare blue TV glow.
   */
  private createResidentialBrickTextures() {
    const S = this.resolution;
    const rng = createRng(3303);
    const diff = createCanvas(S);
    const rough = createCanvas(S);
    const metal = createCanvas(S);
    const bump = createCanvas(S);
    const emis = createCanvas(S);

    // Mortar base (neutral so vertex color cleanly tints terracotta, warm red brick, or ochre sand)
    diff.ctx.fillStyle = '#aba196';
    diff.ctx.fillRect(0, 0, S, S);
    rough.ctx.fillStyle = 'rgb(232,232,232)'; // matte masonry (~0.91)
    rough.ctx.fillRect(0, 0, S, S);
    metal.ctx.fillStyle = 'rgb(6,6,6)';
    metal.ctx.fillRect(0, 0, S, S);
    bump.ctx.fillStyle = 'rgb(104,104,104)';
    bump.ctx.fillRect(0, 0, S, S);
    emis.ctx.fillStyle = '#000000';
    emis.ctx.fillRect(0, 0, S, S);

    // Crisp running-bond brick courses
    const brickRows = 36;
    const brickCols = 16;
    const bh = S / brickRows;
    const bw = S / brickCols;
    const mortar = Math.max(1, S / 512);

    for (let r = 0; r < brickRows; r++) {
      const offX = (r % 2) * (bw * 0.5);
      for (let c = -1; c <= brickCols; c++) {
        const bx = c * bw + offX + mortar * 0.5;
        const by = r * bh + mortar * 0.5;
        const d = Math.round((rng() - 0.5) * 30);
        diff.ctx.fillStyle = `rgb(${clampByte(214 + d)},${clampByte(198 + d - 4)},${clampByte(184 + d - 8)})`;
        diff.ctx.fillRect(bx, by, bw - mortar, bh - mortar);

        const rv = clampByte(216 + Math.round((rng() - 0.5) * 20));
        rough.ctx.fillStyle = `rgb(${rv},${rv},${rv})`;
        rough.ctx.fillRect(bx, by, bw - mortar, bh - mortar);

        const bv = clampByte(192 + Math.round((rng() - 0.5) * 24));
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

      // Carved stone horizontal belt course + subtle rainwater staining below
      const bandH = Math.max(5, floorH * 0.08);
      diff.ctx.fillStyle = '#d9d2c7';
      diff.ctx.fillRect(0, fy, S, bandH);
      const streak = diff.ctx.createLinearGradient(0, fy + bandH, 0, fy + bandH + floorH * 0.12);
      streak.addColorStop(0, 'rgba(38,32,26,0.28)');
      streak.addColorStop(1, 'rgba(38,32,26,0)');
      diff.ctx.fillStyle = streak;
      diff.ctx.fillRect(0, fy + bandH, S, floorH * 0.12);
      bump.ctx.fillStyle = 'rgb(245,245,245)';
      bump.ctx.fillRect(0, fy, S, bandH);

      for (let c = 0; c < cols; c++) {
        const cx = c * colW + colW * 0.21;
        const ww = colW * 0.58;
        const wy = fy + floorH * 0.22;
        const wh = floorH * 0.58;
        const roll = rng();
        const isLit = roll < 0.46;
        const isTvBlue = !isLit && rng() < 0.1;
        const hasCurtains = rng() < 0.58;

        // Stone lintel above & projecting windowsill below + drip stain
        const sillPad = Math.max(4, ww * 0.09);
        const sillH = Math.max(5, wh * 0.095);
        diff.ctx.fillStyle = '#e0d9ce';
        diff.ctx.fillRect(cx - sillPad, wy - sillH * 0.9, ww + sillPad * 2, sillH * 0.9);
        diff.ctx.fillRect(cx - sillPad, wy + wh, ww + sillPad * 2, sillH);
        const sillShadow = diff.ctx.createLinearGradient(
          cx,
          wy + wh + sillH,
          cx,
          wy + wh + sillH + floorH * 0.14
        );
        sillShadow.addColorStop(0, 'rgba(34,28,22,0.34)');
        sillShadow.addColorStop(1, 'rgba(34,28,22,0)');
        diff.ctx.fillStyle = sillShadow;
        diff.ctx.fillRect(cx - sillPad * 0.6, wy + wh + sillH, ww + sillPad * 1.2, floorH * 0.14);
        bump.ctx.fillStyle = 'rgb(250,250,250)';
        bump.ctx.fillRect(cx - sillPad, wy - sillH * 0.9, ww + sillPad * 2, sillH * 0.9);
        bump.ctx.fillRect(cx - sillPad, wy + wh, ww + sillPad * 2, sillH);

        // Deep recessed masonry reveal + painted wood/PVC window frame
        const frame = Math.max(3, ww * 0.08);
        diff.ctx.fillStyle = '#eeeae2';
        diff.ctx.fillRect(cx, wy, ww, wh);
        rough.ctx.fillStyle = 'rgb(148,148,148)';
        rough.ctx.fillRect(cx, wy, ww, wh);
        bump.ctx.fillStyle = 'rgb(145,145,145)';
        bump.ctx.fillRect(cx, wy, ww, wh);

        const gx = cx + frame;
        const gy = wy + frame;
        const gw = ww - frame * 2;
        const gh = wh - frame * 2;

        // Window glass
        const gGrad = diff.ctx.createLinearGradient(gx, gy, gx, gy + gh);
        if (isLit) {
          gGrad.addColorStop(0, '#f4dca8');
          gGrad.addColorStop(0.6, '#c79f68');
          gGrad.addColorStop(1, '#6e5234');
        } else {
          gGrad.addColorStop(0, '#1e2c38');
          gGrad.addColorStop(0.5, '#34495a');
          gGrad.addColorStop(1, '#1a2530');
        }
        diff.ctx.fillStyle = gGrad;
        diff.ctx.fillRect(gx, gy, gw, gh);

        // Deep top reveal shadow inside opening
        const topShad = diff.ctx.createLinearGradient(gx, gy, gx, gy + gh * 0.24);
        topShad.addColorStop(0, 'rgba(8,10,14,0.68)');
        topShad.addColorStop(1, 'rgba(8,10,14,0)');
        diff.ctx.fillStyle = topShad;
        diff.ctx.fillRect(gx, gy, gw, gh * 0.24);

        // Semi-transparent curtains / drapes on left/right edges
        if (hasCurtains) {
          const drapeW = gw * (0.22 + rng() * 0.14);
          diff.ctx.fillStyle = isLit ? 'rgba(255,238,205,0.42)' : 'rgba(205,198,186,0.28)';
          diff.ctx.fillRect(gx, gy, drapeW, gh);
          diff.ctx.fillRect(gx + gw - drapeW * 0.75, gy, drapeW * 0.75, gh);
        }

        // Crisp glossy glass roughness (~0.09)
        rough.ctx.fillStyle = 'rgb(24,24,24)';
        rough.ctx.fillRect(gx, gy, gw, gh);
        metal.ctx.fillStyle = 'rgb(76,76,76)';
        metal.ctx.fillRect(gx, gy, gw, gh);
        bump.ctx.fillStyle = 'rgb(52,52,52)';
        bump.ctx.fillRect(gx, gy, gw, gh);

        // 2x2 sash muntins over glass
        const muntin = Math.max(2, frame * 0.56);
        diff.ctx.fillStyle = '#e8e3da';
        diff.ctx.fillRect(gx + gw * 0.5 - muntin * 0.5, gy, muntin, gh);
        diff.ctx.fillRect(gx, gy + gh * 0.44 - muntin * 0.5, gw, muntin);
        rough.ctx.fillStyle = 'rgb(156,156,156)';
        rough.ctx.fillRect(gx + gw * 0.5 - muntin * 0.5, gy, muntin, gh);
        rough.ctx.fillRect(gx, gy + gh * 0.44 - muntin * 0.5, gw, muntin);
        bump.ctx.fillStyle = 'rgb(185,185,185)';
        bump.ctx.fillRect(gx + gw * 0.5 - muntin * 0.5, gy, muntin, gh);
        bump.ctx.fillRect(gx, gy + gh * 0.44 - muntin * 0.5, gw, muntin);

        // Warm 2700K amber/cream apartment light OR cool blue TV screen glow
        if (isLit) {
          const lum = 0.58 + rng() * 0.42;
          const eGrad = emis.ctx.createLinearGradient(gx, gy, gx, gy + gh);
          eGrad.addColorStop(
            0,
            `rgb(${clampByte(255 * lum)},${clampByte(214 * lum)},${clampByte(142 * lum)})`
          );
          eGrad.addColorStop(
            0.65,
            `rgb(${clampByte(220 * lum)},${clampByte(162 * lum)},${clampByte(88 * lum)})`
          );
          eGrad.addColorStop(1, '#4a321a');
          emis.ctx.fillStyle = eGrad;
          emis.ctx.fillRect(gx + 1, gy + 1, gw - 2, gh - 2);
          // Re-mask muntin bars cleanly so frame stays crisp in front of warm light
          emis.ctx.fillStyle = '#000000';
          emis.ctx.fillRect(gx + gw * 0.5 - muntin * 0.5, gy, muntin, gh);
          emis.ctx.fillRect(gx, gy + gh * 0.44 - muntin * 0.5, gw, muntin);
        } else if (isTvBlue) {
          emis.ctx.fillStyle = '#5c98d4';
          emis.ctx.fillRect(gx + gw * 0.16, gy + gh * 0.35, gw * 0.68, gh * 0.5);
        }
      }
    }

    overlayNoise(diff.ctx, S, S, this.noiseTile, 0.22);
    overlayNoise(bump.ctx, S, S, this.noiseTile, 0.25);

    return {
      map: this.finalizeTexture(diff.canvas, 'srgb'),
      roughnessMap: this.finalizeTexture(rough.canvas, 'linear'),
      metalnessMap: this.finalizeTexture(metal.canvas, 'linear'),
      bumpMap: this.finalizeTexture(bump.canvas, 'linear'),
      emissiveMap: this.finalizeTexture(emis.canvas, 'srgb'),
    };
  }

  /**
   * 4. Residential Modern Precast Concrete & Neoclassical Plaster (4 floors x 4 bays per 12.8x12.8m).
   * Clean panel seams, slim dark anthracite frames, subtle blinds, warm/neutral home lighting.
   */
  private createResidentialModernTextures() {
    const S = this.resolution;
    const rng = createRng(4404);
    const diff = createCanvas(S);
    const rough = createCanvas(S);
    const metal = createCanvas(S);
    const bump = createCanvas(S);
    const emis = createCanvas(S);

    const floors = 4;
    const cols = 4;
    const floorH = S / floors;
    const colW = S / cols;

    // Neutral plaster/concrete base (cleanly vertex-tinted to cream, light concrete, sand, or slate)
    diff.ctx.fillStyle = '#e2ddd4';
    diff.ctx.fillRect(0, 0, S, S);
    rough.ctx.fillStyle = 'rgb(214,214,214)'; // matte stucco/concrete (~0.84)
    rough.ctx.fillRect(0, 0, S, S);
    metal.ctx.fillStyle = 'rgb(8,8,8)';
    metal.ctx.fillRect(0, 0, S, S);
    bump.ctx.fillStyle = 'rgb(192,192,192)';
    bump.ctx.fillRect(0, 0, S, S);
    emis.ctx.fillStyle = '#000000';
    emis.ctx.fillRect(0, 0, S, S);

    // Subtle concrete architectural panel grid seams
    diff.ctx.strokeStyle = 'rgba(72,68,62,0.22)';
    diff.ctx.lineWidth = Math.max(1.5, S / 512);
    bump.ctx.strokeStyle = 'rgba(120,120,120,0.55)';
    bump.ctx.lineWidth = Math.max(1.5, S / 512);
    for (let c = 0; c < cols; c++) {
      const x = c * colW;
      diff.ctx.beginPath();
      diff.ctx.moveTo(x, 0);
      diff.ctx.lineTo(x, S);
      diff.ctx.stroke();
      bump.ctx.beginPath();
      bump.ctx.moveTo(x, 0);
      bump.ctx.lineTo(x, S);
      bump.ctx.stroke();
    }

    for (let f = 0; f < floors; f++) {
      const fy = f * floorH;

      // Crisp horizontal floor molding + subtle drip shadow
      const corniceH = Math.max(4, floorH * 0.07);
      diff.ctx.fillStyle = '#f2eee6';
      diff.ctx.fillRect(0, fy, S, corniceH);
      diff.ctx.fillStyle = 'rgba(55,52,48,0.18)';
      diff.ctx.fillRect(0, fy + corniceH, S, Math.max(3, corniceH * 0.55));
      bump.ctx.fillStyle = 'rgb(242,242,242)';
      bump.ctx.fillRect(0, fy, S, corniceH);

      for (let c = 0; c < cols; c++) {
        const cx = c * colW + colW * 0.16;
        const ww = colW * 0.68;
        const wy = fy + floorH * 0.19;
        const wh = floorH * 0.64;
        const isLit = rng() < 0.44;
        const warmHome = rng() < 0.76;
        const hasBlinds = rng() < 0.45;

        // Recessed shadow surround
        const pad = Math.max(2, ww * 0.045);
        diff.ctx.fillStyle = '#a49f96';
        diff.ctx.fillRect(cx - pad, wy - pad, ww + pad * 2, wh + pad * 2);

        // Dark charcoal satin aluminum frame
        const frame = Math.max(3, ww * 0.055);
        diff.ctx.fillStyle = '#2d343d';
        diff.ctx.fillRect(cx, wy, ww, wh);
        rough.ctx.fillStyle = 'rgb(92,92,92)';
        rough.ctx.fillRect(cx, wy, ww, wh);
        metal.ctx.fillStyle = 'rgb(184,184,184)';
        metal.ctx.fillRect(cx, wy, ww, wh);
        bump.ctx.fillStyle = 'rgb(130,130,130)';
        bump.ctx.fillRect(cx, wy, ww, wh);

        const gx = cx + frame;
        const gy = wy + frame;
        const gw = ww - frame * 2;
        const gh = wh - frame * 2;

        const gGrad = diff.ctx.createLinearGradient(gx, gy, gx, gy + gh);
        if (isLit) {
          gGrad.addColorStop(0, warmHome ? '#f4dfb8' : '#d2e4f4');
          gGrad.addColorStop(0.65, warmHome ? '#be9b6c' : '#8da5bc');
          gGrad.addColorStop(1, '#4b4740');
        } else {
          gGrad.addColorStop(0, '#1f2d3a');
          gGrad.addColorStop(0.55, '#3b5266');
          gGrad.addColorStop(1, '#22313e');
        }
        diff.ctx.fillStyle = gGrad;
        diff.ctx.fillRect(gx, gy, gw, gh);

        // Upper recessed soffit shadow
        const topShad = diff.ctx.createLinearGradient(gx, gy, gx, gy + gh * 0.22);
        topShad.addColorStop(0, 'rgba(10,12,16,0.62)');
        topShad.addColorStop(1, 'rgba(10,12,16,0)');
        diff.ctx.fillStyle = topShad;
        diff.ctx.fillRect(gx, gy, gw, gh * 0.22);

        if (hasBlinds) {
          const bh = gh * (0.25 + rng() * 0.32);
          diff.ctx.fillStyle = 'rgba(230,226,218,0.28)';
          diff.ctx.fillRect(gx, gy, gw, bh);
        }

        // Ultra-smooth reflective glass
        rough.ctx.fillStyle = 'rgb(20,20,20)';
        rough.ctx.fillRect(gx, gy, gw, gh);
        metal.ctx.fillStyle = 'rgb(88,88,88)';
        metal.ctx.fillRect(gx, gy, gw, gh);
        bump.ctx.fillStyle = 'rgb(52,52,52)';
        bump.ctx.fillRect(gx, gy, gw, gh);

        // Slim vertical divider bar
        const midW = Math.max(2, frame * 0.65);
        diff.ctx.fillStyle = '#2d343d';
        diff.ctx.fillRect(gx + gw * 0.5 - midW * 0.5, gy, midW, gh);
        rough.ctx.fillStyle = 'rgb(96,96,96)';
        rough.ctx.fillRect(gx + gw * 0.5 - midW * 0.5, gy, midW, gh);
        bump.ctx.fillStyle = 'rgb(176,176,176)';
        bump.ctx.fillRect(gx + gw * 0.5 - midW * 0.5, gy, midW, gh);

        if (isLit) {
          const lum = 0.6 + rng() * 0.4;
          const eGrad = emis.ctx.createLinearGradient(gx, gy, gx, gy + gh);
          if (warmHome) {
            eGrad.addColorStop(
              0,
              `rgb(${clampByte(255 * lum)},${clampByte(220 * lum)},${clampByte(154 * lum)})`
            );
            eGrad.addColorStop(
              0.65,
              `rgb(${clampByte(206 * lum)},${clampByte(158 * lum)},${clampByte(94 * lum)})`
            );
          } else {
            eGrad.addColorStop(
              0,
              `rgb(${clampByte(222 * lum)},${clampByte(238 * lum)},${clampByte(255 * lum)})`
            );
            eGrad.addColorStop(
              0.65,
              `rgb(${clampByte(148 * lum)},${clampByte(178 * lum)},${clampByte(208 * lum)})`
            );
          }
          eGrad.addColorStop(1, '#322b24');
          emis.ctx.fillStyle = eGrad;
          emis.ctx.fillRect(gx + 1, gy + 1, gw - 2, gh - 2);
          emis.ctx.fillStyle = '#000000';
          emis.ctx.fillRect(gx + gw * 0.5 - midW * 0.5, gy, midW, gh);
        }
      }
    }

    overlayNoise(diff.ctx, S, S, this.noiseTile, 0.18);
    overlayNoise(bump.ctx, S, S, this.noiseTile, 0.22);

    return {
      map: this.finalizeTexture(diff.canvas, 'srgb'),
      roughnessMap: this.finalizeTexture(rough.canvas, 'linear'),
      metalnessMap: this.finalizeTexture(metal.canvas, 'linear'),
      bumpMap: this.finalizeTexture(bump.canvas, 'linear'),
      emissiveMap: this.finalizeTexture(emis.canvas, 'srgb'),
    };
  }

  /**
   * 5. Coastal Art-Deco Resort & Villa Stucco (Miami / Beachfront & Park Edge).
   * Bright smooth stucco with Art-Deco fluted horizontal ribs, wide panoramic sliding
   * terrace glass doors, sheer white breezy resort curtains, and warm sunset/night interiors.
   */
  private createCoastalArtDecoTextures() {
    const S = this.resolution;
    const rng = createRng(5505);
    const diff = createCanvas(S);
    const rough = createCanvas(S);
    const metal = createCanvas(S);
    const bump = createCanvas(S);
    const emis = createCanvas(S);

    const floors = 4;
    const cols = 4;
    const floorH = S / floors;
    const colW = S / cols;

    // Bright smooth coastal stucco base (tinted cleanly to cream, mint, coral, or pure white)
    diff.ctx.fillStyle = '#f4f1ea';
    diff.ctx.fillRect(0, 0, S, S);
    rough.ctx.fillStyle = 'rgb(208,208,208)'; // smooth sun-baked stucco (~0.81)
    rough.ctx.fillRect(0, 0, S, S);
    metal.ctx.fillStyle = 'rgb(8,8,8)';
    metal.ctx.fillRect(0, 0, S, S);
    bump.ctx.fillStyle = 'rgb(196,196,196)';
    bump.ctx.fillRect(0, 0, S, S);
    emis.ctx.fillStyle = '#000000';
    emis.ctx.fillRect(0, 0, S, S);

    for (let f = 0; f < floors; f++) {
      const fy = f * floorH;

      // Iconic Art-Deco triple horizontal speed-lines / eyebrow relief band
      const bandH = Math.max(6, floorH * 0.11);
      diff.ctx.fillStyle = '#ffffff';
      diff.ctx.fillRect(0, fy, S, bandH);
      diff.ctx.fillStyle = 'rgba(40,54,64,0.16)';
      diff.ctx.fillRect(0, fy + bandH * 0.35, S, Math.max(1.5, S / 512));
      diff.ctx.fillRect(0, fy + bandH * 0.7, S, Math.max(1.5, S / 512));
      diff.ctx.fillRect(0, fy + bandH, S, Math.max(3, bandH * 0.32));
      bump.ctx.fillStyle = 'rgb(248,248,248)';
      bump.ctx.fillRect(0, fy, S, bandH);

      for (let c = 0; c < cols; c++) {
        const cx = c * colW + colW * 0.12;
        const ww = colW * 0.76;
        const wy = fy + floorH * 0.18;
        const wh = floorH * 0.68;
        const isLit = rng() < 0.5;

        // Crisp bright white aluminum coastal resort frame
        const frame = Math.max(3, ww * 0.05);
        diff.ctx.fillStyle = '#eef3f5';
        diff.ctx.fillRect(cx, wy, ww, wh);
        rough.ctx.fillStyle = 'rgb(98,98,98)';
        rough.ctx.fillRect(cx, wy, ww, wh);
        metal.ctx.fillStyle = 'rgb(165,165,165)';
        metal.ctx.fillRect(cx, wy, ww, wh);
        bump.ctx.fillStyle = 'rgb(142,142,142)';
        bump.ctx.fillRect(cx, wy, ww, wh);

        const gx = cx + frame;
        const gy = wy + frame;
        const gw = ww - frame * 2;
        const gh = wh - frame * 2;

        // Turquoise-tinted ocean-reflecting resort glass
        const gGrad = diff.ctx.createLinearGradient(gx, gy, gx, gy + gh);
        if (isLit) {
          gGrad.addColorStop(0, '#fae4bd');
          gGrad.addColorStop(0.55, '#d6b68a');
          gGrad.addColorStop(1, '#6c6258');
        } else {
          gGrad.addColorStop(0, '#1e4254');
          gGrad.addColorStop(0.5, '#3b748c');
          gGrad.addColorStop(1, '#234a5c');
        }
        diff.ctx.fillStyle = gGrad;
        diff.ctx.fillRect(gx, gy, gw, gh);

        // Breezy translucent white resort curtains on sides
        if (rng() < 0.68) {
          const cw = gw * 0.22;
          diff.ctx.fillStyle = 'rgba(255,252,246,0.34)';
          diff.ctx.fillRect(gx, gy, cw, gh);
          diff.ctx.fillRect(gx + gw - cw, gy, cw, gh);
        }

        // Top visor shadow
        const vShad = diff.ctx.createLinearGradient(gx, gy, gx, gy + gh * 0.25);
        vShad.addColorStop(0, 'rgba(10,18,24,0.52)');
        vShad.addColorStop(1, 'rgba(10,18,24,0)');
        diff.ctx.fillStyle = vShad;
        diff.ctx.fillRect(gx, gy, gw, gh * 0.25);

        rough.ctx.fillStyle = 'rgb(18,18,18)'; // ultra-glossy resort glass
        rough.ctx.fillRect(gx, gy, gw, gh);
        metal.ctx.fillStyle = 'rgb(96,96,96)';
        metal.ctx.fillRect(gx, gy, gw, gh);
        bump.ctx.fillStyle = 'rgb(52,52,52)';
        bump.ctx.fillRect(gx, gy, gw, gh);

        // Sliding terrace door center mullion
        const midW = Math.max(2, frame * 0.6);
        diff.ctx.fillStyle = '#e8eef0';
        diff.ctx.fillRect(gx + gw * 0.5 - midW * 0.5, gy, midW, gh);
        rough.ctx.fillStyle = 'rgb(104,104,104)';
        rough.ctx.fillRect(gx + gw * 0.5 - midW * 0.5, gy, midW, gh);

        if (isLit) {
          const lum = 0.64 + rng() * 0.36;
          const eGrad = emis.ctx.createLinearGradient(gx, gy, gx, gy + gh);
          eGrad.addColorStop(
            0,
            `rgb(${clampByte(255 * lum)},${clampByte(224 * lum)},${clampByte(164 * lum)})`
          );
          eGrad.addColorStop(
            0.7,
            `rgb(${clampByte(218 * lum)},${clampByte(172 * lum)},${clampByte(106 * lum)})`
          );
          eGrad.addColorStop(1, '#443426');
          emis.ctx.fillStyle = eGrad;
          emis.ctx.fillRect(gx + 1, gy + 1, gw - 2, gh - 2);
          emis.ctx.fillStyle = '#000000';
          emis.ctx.fillRect(gx + gw * 0.5 - midW * 0.5, gy, midW, gh);
        }
      }
    }

    overlayNoise(diff.ctx, S, S, this.noiseTile, 0.14);
    overlayNoise(bump.ctx, S, S, this.noiseTile, 0.16);

    return {
      map: this.finalizeTexture(diff.canvas, 'srgb'),
      roughnessMap: this.finalizeTexture(rough.canvas, 'linear'),
      metalnessMap: this.finalizeTexture(metal.canvas, 'linear'),
      bumpMap: this.finalizeTexture(bump.canvas, 'linear'),
      emissiveMap: this.finalizeTexture(emis.canvas, 'srgb'),
    };
  }

  /**
   * 6. Ground-Floor Storefront Atlas (4 cols x 2 rows = 8 detailed street-level shops & lobbies).
   * Features dark stone pilasters, kickplates, recessed shop windows with warm interior shelves,
   * glass entry doors with handles, and crisp readable backlit signs (COFFEE, MARKET 24H, HOTEL, etc.).
   */
  private createStorefrontAtlasTextures() {
    const S = this.resolution;
    const diff = createCanvas(S, S);
    const rough = createCanvas(S, S);
    const metal = createCanvas(S, S);
    const bump = createCanvas(S, S);
    const emis = createCanvas(S, S);

    const cellW = S / STOREFRONT_ATLAS_COLS;
    const cellH = S / STOREFRONT_ATLAS_ROWS;

    // Dark architectural granite surround base
    diff.ctx.fillStyle = '#333840';
    diff.ctx.fillRect(0, 0, S, S);
    rough.ctx.fillStyle = 'rgb(196,196,196)';
    rough.ctx.fillRect(0, 0, S, S);
    metal.ctx.fillStyle = 'rgb(28,28,28)';
    metal.ctx.fillRect(0, 0, S, S);
    bump.ctx.fillStyle = 'rgb(210,210,210)';
    bump.ctx.fillRect(0, 0, S, S);
    emis.ctx.fillStyle = '#000000';
    emis.ctx.fillRect(0, 0, S, S);

    for (let idx = 0; idx < STOREFRONT_COUNT; idx++) {
      const cfg = STOREFRONT_CATALOG[idx];
      const col = idx % STOREFRONT_ATLAS_COLS;
      const row = Math.floor(idx / STOREFRONT_ATLAS_COLS);
      const x0 = col * cellW;
      const y0 = row * cellH;

      const pillarW = cellW * 0.085;
      const fasciaH = cellH * 0.24;
      const kickH = cellH * 0.13;

      // Side granite pilasters & stone header fascia
      diff.ctx.fillStyle = '#3d434d';
      diff.ctx.fillRect(x0, y0, cellW, cellH);
      diff.ctx.fillStyle = '#505763';
      diff.ctx.fillRect(x0 + 2, y0 + 2, pillarW - 3, cellH - 4);
      diff.ctx.fillRect(x0 + cellW - pillarW + 1, y0 + 2, pillarW - 3, cellH - 4);

      // Signboard fascia box across upper 24%
      const signX = x0 + pillarW;
      const signY = y0 + cellH * 0.04;
      const signW = cellW - pillarW * 2;
      const signH = fasciaH - cellH * 0.06;

      diff.ctx.fillStyle = cfg.signBg;
      diff.ctx.fillRect(signX, signY, signW, signH);
      // Colored accent trim strip along bottom of signboard
      diff.ctx.fillStyle = cfg.accent;
      diff.ctx.fillRect(signX, signY + signH - Math.max(3, cellH * 0.015), signW, Math.max(3, cellH * 0.015));

      rough.ctx.fillStyle = 'rgb(112,112,112)';
      rough.ctx.fillRect(signX, signY, signW, signH);
      bump.ctx.fillStyle = 'rgb(240,240,240)';
      bump.ctx.fillRect(signX, signY, signW, signH);

      // Crisp readable typography on both diffuse & emissive maps
      const fontSize = Math.max(14, Math.round(cellW * (cfg.sign.length > 7 ? 0.125 : 0.165)));
      const fontSpec = `800 ${fontSize}px system-ui, -apple-system, sans-serif`;
      diff.ctx.save();
      diff.ctx.font = fontSpec;
      diff.ctx.textAlign = 'center';
      diff.ctx.textBaseline = 'middle';
      diff.ctx.fillStyle = cfg.signFg;
      diff.ctx.fillText(cfg.sign, signX + signW * 0.5, signY + signH * 0.48, signW * 0.92);
      diff.ctx.restore();

      emis.ctx.save();
      emis.ctx.fillStyle = cfg.signBg;
      emis.ctx.fillRect(signX, signY, signW, signH);
      emis.ctx.fillStyle = cfg.accent;
      emis.ctx.fillRect(signX, signY + signH - Math.max(3, cellH * 0.015), signW, Math.max(3, cellH * 0.015));
      emis.ctx.font = fontSpec;
      emis.ctx.textAlign = 'center';
      emis.ctx.textBaseline = 'middle';
      emis.ctx.fillStyle = cfg.signFg;
      emis.ctx.fillText(cfg.sign, signX + signW * 0.5, signY + signH * 0.48, signW * 0.92);
      emis.ctx.restore();

      // Main glass storefront opening (window + entry door)
      const openX = x0 + pillarW;
      const openY = y0 + fasciaH + cellH * 0.02;
      const openW = cellW - pillarW * 2;
      const openH = cellH - fasciaH - cellH * 0.03;

      // Dark metallic door/window framing
      diff.ctx.fillStyle = '#20262e';
      diff.ctx.fillRect(openX, openY, openW, openH);
      rough.ctx.fillStyle = 'rgb(88,88,88)';
      rough.ctx.fillRect(openX, openY, openW, openH);
      metal.ctx.fillStyle = 'rgb(198,198,198)';
      metal.ctx.fillRect(openX, openY, openW, openH);

      const frameT = Math.max(3, cellW * 0.02);
      const doorW = cfg.isResidentialEntry ? openW * 0.46 : openW * 0.34;
      const shopWinW = openW - doorW - frameT * 3;
      const shopWinX = openX + frameT;
      const shopWinY = openY + frameT;
      const shopWinH = openH - kickH - frameT * 2;
      const doorX = shopWinX + shopWinW + frameT;
      const doorY = openY + frameT;
      const doorH = openH - frameT * 2;

      // Warm lit display window interior
      const wGrad = diff.ctx.createLinearGradient(shopWinX, shopWinY, shopWinX, shopWinY + shopWinH);
      wGrad.addColorStop(0, '#fff2d8');
      wGrad.addColorStop(0.32, cfg.interiorWarm);
      wGrad.addColorStop(0.75, '#6a5b4e');
      wGrad.addColorStop(1, '#312b26');
      diff.ctx.fillStyle = wGrad;
      diff.ctx.fillRect(shopWinX, shopWinY, shopWinW, shopWinH);

      // Subtle interior display shelves / silhouettes inside shop window
      diff.ctx.fillStyle = 'rgba(26,22,20,0.45)';
      diff.ctx.fillRect(shopWinX, shopWinY + shopWinH * 0.52, shopWinW, Math.max(2, cellH * 0.014));
      diff.ctx.fillRect(shopWinX, shopWinY + shopWinH * 0.74, shopWinW, Math.max(2, cellH * 0.014));
      // Display counter silhouette
      diff.ctx.fillStyle = 'rgba(34,28,24,0.62)';
      diff.ctx.fillRect(shopWinX + shopWinW * 0.1, shopWinY + shopWinH * 0.78, shopWinW * 0.8, shopWinH * 0.22);
      // Warm hanging pendant lamps inside window
      diff.ctx.fillStyle = 'rgba(255,250,235,0.85)';
      diff.ctx.fillRect(shopWinX + shopWinW * 0.24, shopWinY + shopWinH * 0.14, shopWinW * 0.14, shopWinH * 0.08);
      diff.ctx.fillRect(shopWinX + shopWinW * 0.62, shopWinY + shopWinH * 0.14, shopWinW * 0.14, shopWinH * 0.08);

      // Glass door with metallic transom & vertical chrome handle
      const dGrad = diff.ctx.createLinearGradient(doorX, doorY, doorX, doorY + doorH);
      dGrad.addColorStop(0, cfg.interiorWarm);
      dGrad.addColorStop(0.6, '#505c68');
      dGrad.addColorStop(1, '#262d36');
      diff.ctx.fillStyle = dGrad;
      diff.ctx.fillRect(doorX + 2, doorY + 2, doorW - 4, doorH - 4);
      // Door kickplate & chrome handle
      diff.ctx.fillStyle = '#3c434d';
      diff.ctx.fillRect(doorX + 2, doorY + doorH - kickH * 0.85, doorW - 4, kickH * 0.8);
      diff.ctx.fillStyle = '#dce3ec';
      diff.ctx.fillRect(doorX + doorW * 0.18, doorY + doorH * 0.44, Math.max(2, cellW * 0.012), doorH * 0.18);

      // Stone kickplate below display window
      diff.ctx.fillStyle = '#2d323a';
      diff.ctx.fillRect(shopWinX - frameT * 0.5, shopWinY + shopWinH + frameT, shopWinW + frameT, kickH);

      // Ultra-glossy storefront glazing roughness & recessed bump
      rough.ctx.fillStyle = 'rgb(20,20,20)';
      rough.ctx.fillRect(shopWinX, shopWinY, shopWinW, shopWinH);
      rough.ctx.fillRect(doorX + 2, doorY + 2, doorW - 4, doorH - kickH);
      metal.ctx.fillStyle = 'rgb(96,96,96)';
      metal.ctx.fillRect(shopWinX, shopWinY, shopWinW, shopWinH);
      metal.ctx.fillRect(doorX + 2, doorY + 2, doorW - 4, doorH - kickH);
      bump.ctx.fillStyle = 'rgb(52,52,52)';
      bump.ctx.fillRect(shopWinX, shopWinY, shopWinW, shopWinH);
      bump.ctx.fillRect(doorX + 2, doorY + 2, doorW - 4, doorH - kickH);

      // Warm backlit interior glow on emissive map
      const eGrad = emis.ctx.createLinearGradient(shopWinX, shopWinY, shopWinX, shopWinY + shopWinH);
      eGrad.addColorStop(0, cfg.interiorWarm);
      eGrad.addColorStop(0.65, '#8c6e4b');
      eGrad.addColorStop(1, '#261e16');
      emis.ctx.fillStyle = eGrad;
      emis.ctx.fillRect(shopWinX + 2, shopWinY + 2, shopWinW - 4, shopWinH - 4);
      emis.ctx.fillStyle = 'rgba(255,228,176,0.52)';
      emis.ctx.fillRect(doorX + 4, doorY + 4, doorW - 8, doorH - kickH - 6);
    }

    overlayNoise(diff.ctx, S, S, this.noiseTile, 0.12);

    return {
      map: this.finalizeTexture(diff.canvas, 'srgb', false),
      roughnessMap: this.finalizeTexture(rough.canvas, 'linear', false),
      metalnessMap: this.finalizeTexture(metal.canvas, 'linear', false),
      bumpMap: this.finalizeTexture(bump.canvas, 'linear', false),
      emissiveMap: this.finalizeTexture(emis.canvas, 'srgb', false),
    };
  }

  /**
   * 7. Architectural Ashlar Granite / Travertine Stone (used for podiums, columns, cornices & parapets).
   */
  private createArchitecturalStoneTextures() {
    const S = Math.min(512, this.resolution);
    const rng = createRng(6606);
    const diff = createCanvas(S);
    const rough = createCanvas(S);
    const bump = createCanvas(S);

    diff.ctx.fillStyle = '#c8c4bc';
    diff.ctx.fillRect(0, 0, S, S);
    rough.ctx.fillStyle = 'rgb(206,206,206)';
    rough.ctx.fillRect(0, 0, S, S);
    bump.ctx.fillStyle = 'rgb(160,160,160)';
    bump.ctx.fillRect(0, 0, S, S);

    const rows = 8;
    const cols = 4;
    const rh = S / rows;
    const cw = S / cols;
    const seam = Math.max(1.5, S / 256);

    for (let r = 0; r < rows; r++) {
      const off = (r % 2) * (cw * 0.5);
      for (let c = -1; c <= cols; c++) {
        const x = c * cw + off + seam * 0.5;
        const y = r * rh + seam * 0.5;
        const d = Math.round((rng() - 0.5) * 18);
        diff.ctx.fillStyle = `rgb(${214 + d},${211 + d},${205 + d})`;
        diff.ctx.fillRect(x, y, cw - seam, rh - seam);
        const rv = clampByte(198 + Math.round((rng() - 0.5) * 24));
        rough.ctx.fillStyle = `rgb(${rv},${rv},${rv})`;
        rough.ctx.fillRect(x, y, cw - seam, rh - seam);
        const bv = clampByte(196 + Math.round((rng() - 0.5) * 20));
        bump.ctx.fillStyle = `rgb(${bv},${bv},${bv})`;
        bump.ctx.fillRect(x, y, cw - seam, rh - seam);
      }
    }

    overlayNoise(diff.ctx, S, S, this.noiseTile, 0.2);
    overlayNoise(bump.ctx, S, S, this.noiseTile, 0.24);

    return {
      map: this.finalizeTexture(diff.canvas, 'srgb'),
      roughnessMap: this.finalizeTexture(rough.canvas, 'linear'),
      bumpMap: this.finalizeTexture(bump.canvas, 'linear'),
    };
  }

  /**
   * 8. Downtown Panoramic 2-Story Lobby Glass (recessed behind granite stylobate columns).
   */
  private createLobbyGlassTextures() {
    const S = Math.min(512, this.resolution);
    const diff = createCanvas(S);
    const rough = createCanvas(S);
    const metal = createCanvas(S);
    const bump = createCanvas(S);
    const emis = createCanvas(S);

    // Tall bright marble & warm-lit lobby seen through tall glass mullions
    const grad = diff.ctx.createLinearGradient(0, 0, 0, S);
    grad.addColorStop(0, '#c6baa4');
    grad.addColorStop(0.28, '#8d8b8a');
    grad.addColorStop(0.65, '#46586a');
    grad.addColorStop(1, '#2a343e');
    diff.ctx.fillStyle = grad;
    diff.ctx.fillRect(0, 0, S, S);

    rough.ctx.fillStyle = 'rgb(18,18,18)'; // mirror-smooth lobby glazing (~0.07)
    rough.ctx.fillRect(0, 0, S, S);
    metal.ctx.fillStyle = 'rgb(104,104,104)';
    metal.ctx.fillRect(0, 0, S, S);
    bump.ctx.fillStyle = 'rgb(64,64,64)';
    bump.ctx.fillRect(0, 0, S, S);

    // Warm interior lobby ceiling cove & reception wall glow
    const eGrad = emis.ctx.createLinearGradient(0, 0, 0, S);
    eGrad.addColorStop(0, '#ffebd0');
    eGrad.addColorStop(0.45, '#d6b078');
    eGrad.addColorStop(0.85, '#68523a');
    eGrad.addColorStop(1, '#2c241d');
    emis.ctx.fillStyle = eGrad;
    emis.ctx.fillRect(0, 0, S, S);

    // Sleek dark bronze lobby mullions (4 tall glass panels + horizontal transom at 35%)
    const mW = Math.max(4, S * 0.02);
    const cols = 4;
    for (let c = 0; c <= cols; c++) {
      const mx = Math.min(S - mW, c * (S / cols));
      diff.ctx.fillStyle = '#252c35';
      diff.ctx.fillRect(mx, 0, mW, S);
      rough.ctx.fillStyle = 'rgb(96,96,96)';
      rough.ctx.fillRect(mx, 0, mW, S);
      metal.ctx.fillStyle = 'rgb(212,212,212)';
      metal.ctx.fillRect(mx, 0, mW, S);
      bump.ctx.fillStyle = 'rgb(230,230,230)';
      bump.ctx.fillRect(mx, 0, mW, S);
      emis.ctx.fillStyle = '#000000';
      emis.ctx.fillRect(mx, 0, mW, S);
    }

    const ty = S * 0.34;
    diff.ctx.fillStyle = '#252c35';
    diff.ctx.fillRect(0, ty, S, mW);
    rough.ctx.fillStyle = 'rgb(96,96,96)';
    rough.ctx.fillRect(0, ty, S, mW);
    bump.ctx.fillStyle = 'rgb(230,230,230)';
    bump.ctx.fillRect(0, ty, S, mW);
    emis.ctx.fillStyle = '#000000';
    emis.ctx.fillRect(0, ty, S, mW);

    return {
      map: this.finalizeTexture(diff.canvas, 'srgb'),
      roughnessMap: this.finalizeTexture(rough.canvas, 'linear'),
      metalnessMap: this.finalizeTexture(metal.canvas, 'linear'),
      bumpMap: this.finalizeTexture(bump.canvas, 'linear'),
      emissiveMap: this.finalizeTexture(emis.canvas, 'srgb'),
    };
  }

  /**
   * 9. Upgraded Bituminous Tar & Gravel Roof Membrane.
   */
  private createRoofMembraneTextures() {
    const S = Math.min(512, this.resolution);
    const rng = createRng(7707);
    const diff = createCanvas(S);
    const rough = createCanvas(S);
    const bump = createCanvas(S);

    diff.ctx.fillStyle = '#4e545e';
    diff.ctx.fillRect(0, 0, S, S);
    rough.ctx.fillStyle = 'rgb(234,234,234)';
    rough.ctx.fillRect(0, 0, S, S);
    bump.ctx.fillStyle = 'rgb(132,132,132)';
    bump.ctx.fillRect(0, 0, S, S);

    const rolls = 4;
    const rollW = S / rolls;
    for (let i = 0; i < rolls; i++) {
      const rx = i * rollW;
      diff.ctx.fillStyle = i % 2 === 0 ? 'rgba(255,255,255,0.035)' : 'rgba(0,0,0,0.045)';
      diff.ctx.fillRect(rx, 0, rollW, S);
      const seamW = Math.max(2, S * 0.008);
      diff.ctx.fillStyle = '#30353d';
      diff.ctx.fillRect(rx, 0, seamW, S);
      rough.ctx.fillStyle = 'rgb(162,162,162)';
      rough.ctx.fillRect(rx, 0, seamW, S);
      bump.ctx.fillStyle = 'rgb(178,178,178)';
      bump.ctx.fillRect(rx, 0, seamW, S);
    }

    for (let i = 0; i < 16; i++) {
      const wx = rng() * S;
      const wy = rng() * S;
      const wr = S * (0.08 + rng() * 0.14);
      const grad = diff.ctx.createRadialGradient(wx, wy, 0, wx, wy, wr);
      grad.addColorStop(0, 'rgba(24,28,34,0.2)');
      grad.addColorStop(1, 'rgba(0,0,0,0)');
      diff.ctx.fillStyle = grad;
      diff.ctx.fillRect(wx - wr, wy - wr, wr * 2, wr * 2);
    }

    overlayNoise(diff.ctx, S, S, this.noiseTile, 0.34);
    overlayNoise(bump.ctx, S, S, this.noiseTile, 0.42);

    return {
      map: this.finalizeTexture(diff.canvas, 'srgb'),
      roughnessMap: this.finalizeTexture(rough.canvas, 'linear'),
      bumpMap: this.finalizeTexture(bump.canvas, 'linear'),
    };
  }

  /**
   * 10. Crisp Procedural Helipad Marking Texture ("H" inside yellow safety circle).
   */
  private createHelipadTexture(): THREE.CanvasTexture {
    const S = this.isMobile ? 256 : 512;
    const { canvas, ctx } = createCanvas(S);

    // Dark concrete helipad surface
    ctx.fillStyle = '#383e47';
    ctx.fillRect(0, 0, S, S);
    overlayNoise(ctx, S, S, this.noiseTile, 0.2);

    // Outer dashed white safety perimeter border
    ctx.strokeStyle = '#d4dce6';
    ctx.lineWidth = S * 0.025;
    ctx.setLineDash([S * 0.08, S * 0.05]);
    ctx.strokeRect(S * 0.06, S * 0.06, S * 0.88, S * 0.88);
    ctx.setLineDash([]);

    // Iconic yellow circular landing ring
    ctx.strokeStyle = '#f5be2e';
    ctx.lineWidth = S * 0.048;
    ctx.beginPath();
    ctx.arc(S * 0.5, S * 0.5, S * 0.34, 0, Math.PI * 2);
    ctx.stroke();

    // Bold centered "H"
    ctx.fillStyle = '#f5be2e';
    const barW = S * 0.075;
    const hH = S * 0.36;
    const hW = S * 0.28;
    const hx0 = S * 0.5 - hW * 0.5;
    const hy0 = S * 0.5 - hH * 0.5;
    ctx.fillRect(hx0, hy0, barW, hH);
    ctx.fillRect(hx0 + hW - barW, hy0, barW, hH);
    ctx.fillRect(hx0, S * 0.5 - barW * 0.45, hW, barW * 0.9);

    return this.finalizeTexture(canvas, 'srgb', false);
  }

  /**
   * Smoothly syncs all window lights, ground-floor storefronts, skyscraper lobbies,
   * and Art-Deco/Crown neon accents with DayNightCycle's nightFactor (0 = day, 1 = night).
   * Strictly 0 allocations per frame.
   */
  public setNightFactor(nightFactor: number): void {
    const nf = Math.max(0, Math.min(1, nightFactor));
    const nfSmooth = nf * nf;

    // 1. Upper-floor apartment & office windows: strictly 0.0 during full day, vivid HDR at night
    const windowIntensity = nf <= 0.02 ? 0.0 : nfSmooth * 2.05;
    for (let i = 0; i < this.windowEmissiveMaterials.length; i++) {
      this.windowEmissiveMaterials[i].emissiveIntensity = windowIntensity;
    }

    // 2. Storefront interiors & illuminated signs: soft glow at dusk, crisp warm glow at night
    this.storefrontMat.emissiveIntensity = 0.04 + nf * 1.48;

    // 3. Downtown lobby warm backlighting
    this.lobbyGlassMat.emissiveIntensity = 0.08 + nf * 1.38;

    // 4. Skyscraper crown contours & Waterfront Art-Deco vertical neon strips (HDR Bloom at night!)
    this.neonAccentMat.emissiveIntensity = nf <= 0.06 ? 0.0 : nfSmooth * 2.45;

    // 5. Update shader uniform for night-depth interior shading
    for (let i = 0; i < this.facadeHandles.length; i++) {
      this.facadeHandles[i].uniforms.uFacadeNightFactor.value = nf;
    }
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const tex of this.textures) {
      tex.dispose();
    }
    for (const mat of this.materials) {
      mat.dispose();
    }
    this.textures.length = 0;
    this.materials.length = 0;
    this.windowEmissiveMaterials.length = 0;
    this.facadeHandles.length = 0;
  }
}
