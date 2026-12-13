import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { CITY_ELEVATIONS, CityData } from './CityLayout';
import { createWorldUVBox } from './uvMapping';
import {
  PIER_DECK_ELEVATION,
  WaterfrontLayoutData,
  generateWaterfrontLayout,
} from './WaterfrontLayout';

export interface WaterfrontBuilderOptions {
  isMobile?: boolean;
  maxAnisotropy?: number;
}

interface WoodPlankTextureSet {
  map: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
  bumpMap: THREE.CanvasTexture;
}

function createMulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Generates a tileable procedural weathered timber pier-plank PBR texture set
 * (albedo SRGB, linear roughness & bump) using HTML5 Canvas — zero external files.
 */
function createWoodPlankTextures(size: number, maxAnisotropy: number): WoodPlankTextureSet {
  const albedoCanvas = document.createElement('canvas');
  const roughCanvas = document.createElement('canvas');
  const bumpCanvas = document.createElement('canvas');
  albedoCanvas.width = roughCanvas.width = bumpCanvas.width = size;
  albedoCanvas.height = roughCanvas.height = bumpCanvas.height = size;

  const aCtx = albedoCanvas.getContext('2d')!;
  const rCtx = roughCanvas.getContext('2d')!;
  const bCtx = bumpCanvas.getContext('2d')!;

  const rng = createMulberry32(90210);
  const plankRows = 16;
  const rowH = size / plankRows;

  // Base fill
  aCtx.fillStyle = '#8b684b';
  aCtx.fillRect(0, 0, size, size);
  rCtx.fillStyle = 'rgb(218, 218, 218)';
  rCtx.fillRect(0, 0, size, size);
  bCtx.fillStyle = 'rgb(138, 138, 138)';
  bCtx.fillRect(0, 0, size, size);

  for (let row = 0; row < plankRows; row++) {
    const y0 = row * rowH;
    const shade = (rng() - 0.5) * 26;
    const warm = (rng() - 0.5) * 14;
    const r = Math.max(92, Math.min(182, Math.round(146 + shade + warm)));
    const g = Math.max(70, Math.min(148, Math.round(112 + shade * 0.85)));
    const b = Math.max(52, Math.min(118, Math.round(82 + shade * 0.7 - warm * 0.4)));

    aCtx.fillStyle = `rgb(${r},${g},${b})`;
    aCtx.fillRect(0, y0 + 1, size, rowH - 2);

    const roughVal = Math.round(196 + rng() * 34);
    rCtx.fillStyle = `rgb(${roughVal},${roughVal},${roughVal})`;
    rCtx.fillRect(0, y0 + 1, size, rowH - 2);

    const bumpVal = Math.round(148 + (rng() - 0.5) * 26);
    bCtx.fillStyle = `rgb(${bumpVal},${bumpVal},${bumpVal})`;
    bCtx.fillRect(0, y0 + 1, size, rowH - 2);

    // Subtle horizontal coastal wood grain streaks
    const grainCount = 12;
    for (let gIdx = 0; gIdx < grainCount; gIdx++) {
      const gy = y0 + 2 + rng() * (rowH - 4);
      const alpha = 0.05 + rng() * 0.09;
      aCtx.fillStyle = rng() > 0.45 ? `rgba(48, 30, 18, ${alpha})` : `rgba(218, 194, 162, ${alpha})`;
      aCtx.fillRect(0, gy, size, Math.max(1, size * 0.0028));
      bCtx.fillStyle = `rgba(98, 98, 98, ${alpha * 1.4})`;
      bCtx.fillRect(0, gy, size, Math.max(1, size * 0.0028));
    }

    // Dark plank horizontal gap seam
    const seamH = Math.max(2, Math.round(size * 0.0045));
    aCtx.fillStyle = '#332419';
    aCtx.fillRect(0, y0, size, seamH);
    rCtx.fillStyle = 'rgb(245, 245, 245)';
    rCtx.fillRect(0, y0, size, seamH);
    bCtx.fillStyle = 'rgb(42, 42, 42)';
    bCtx.fillRect(0, y0, size, seamH);

    // Staggered vertical plank butt-joint + galvanized nail heads
    const jointX = Math.floor(((row * 0.37 + 0.19) % 1) * size);
    aCtx.fillStyle = '#3a291d';
    aCtx.fillRect(jointX, y0, seamH, rowH);
    bCtx.fillStyle = 'rgb(52, 52, 52)';
    bCtx.fillRect(jointX, y0, seamH, rowH);

    const nailR = Math.max(1.2, size * 0.003);
    aCtx.fillStyle = '#47433f';
    for (const nx of [jointX - rowH * 0.3, jointX + rowH * 0.35]) {
      const wrappedX = ((nx % size) + size) % size;
      aCtx.fillRect(wrappedX, y0 + rowH * 0.28, nailR, nailR);
      aCtx.fillRect(wrappedX, y0 + rowH * 0.7, nailR, nailR);
    }
  }

  const configure = (canvas: HTMLCanvasElement, isColor: boolean): THREE.CanvasTexture => {
    const tex = new THREE.CanvasTexture(canvas);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.anisotropy = Math.min(4, maxAnisotropy);
    tex.colorSpace = isColor ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    tex.needsUpdate = true;
    return tex;
  };

  return {
    map: configure(albedoCanvas, true),
    roughnessMap: configure(roughCanvas, false),
    bumpMap: configure(bumpCanvas, false),
  };
}

/**
 * Normalizes a BufferGeometry (non-indexed, position + normal + uv) so mergeGeometries never fails.
 */
function normalizeForMerge(raw: THREE.BufferGeometry): THREE.BufferGeometry {
  const geo = raw.index ? raw.toNonIndexed() : raw;
  if (raw.index) raw.dispose();

  if (!geo.getAttribute('normal')) {
    geo.computeVertexNormals();
  }
  if (!geo.getAttribute('uv')) {
    const count = geo.getAttribute('position').count;
    geo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(count * 2), 2));
  }
  for (const attrName of Object.keys(geo.attributes)) {
    if (attrName !== 'position' && attrName !== 'normal' && attrName !== 'uv') {
      geo.deleteAttribute(attrName);
    }
  }
  return geo;
}

/**
 * Builds an exact sloped timber ramp connecting the promenade (y = 0.18 at rampStartZ)
 * smoothly up to the pier deck (y = 0.68 at rampEndZ).
 */
function createPierRampGeometry(
  minX: number,
  maxX: number,
  rampStartZ: number,
  rampEndZ: number,
  startTopY: number,
  endTopY: number,
  thickness: number
): THREE.BufferGeometry {
  const width = maxX - minX;
  const dx = rampEndZ - rampStartZ;
  const dy = endTopY - startTopY;
  const length = Math.hypot(dx, dy);
  const angle = Math.atan2(dy, dx); // positive pitch when moving +Z

  const box = createWorldUVBox(0, -thickness * 0.5, 0, width, thickness, length, 4, 4);
  box.rotateX(-angle);
  box.translate(
    (minX + maxX) * 0.5,
    (startTopY + endTopY) * 0.5,
    (rampStartZ + rampEndZ) * 0.5
  );
  return normalizeForMerge(box);
}

/**
 * Builds the architectural shoreline & waterfront props in just 6 GPU Draw Calls:
 * 1. Concrete promenade seawall, low architectural parapets & wide beach staircases
 * 2. Procedural-wood planked piers + sloped entry ramps
 * 3. Cylindrical ocean support pilings & under-deck timber cross-beams
 * 4. Pier side/end safety railings + Central Park pond overlook metal railings
 * 5. InstancedMesh pier lantern poles
 * 6. InstancedMesh emissive pier lantern bulbs (ready for Step 10 night glow)
 */
export class WaterfrontBuilder {
  public readonly root = new THREE.Group();
  public readonly layout: WaterfrontLayoutData;

  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly materials: THREE.Material[] = [];
  private readonly woodTextures: WoodPlankTextureSet;
  private lanternGlassMat: THREE.MeshStandardMaterial | null = null;
  private disposed = false;

  constructor(
    scene: THREE.Scene,
    cityData: CityData,
    options: WaterfrontBuilderOptions = {}
  ) {
    this.root.name = 'CityWaterfrontRoot';
    const isMobile = options.isMobile ?? false;
    const maxAnisotropy = Math.min(4, options.maxAnisotropy ?? 4);

    this.layout = generateWaterfrontLayout(cityData);
    this.woodTextures = createWoodPlankTextures(isMobile ? 256 : 512, maxAnisotropy);

    this.buildSeawallParapetsAndStairs(cityData);
    this.buildPierDecksAndPilings();
    this.buildPierAndPondRailings(isMobile);
    this.buildPierLanterns(isMobile);

    scene.add(this.root);
  }

  private trackGeometry<T extends THREE.BufferGeometry>(geo: T): T {
    this.geometries.push(geo);
    return geo;
  }

  private trackMaterial<T extends THREE.Material>(mat: T): T {
    this.materials.push(mat);
    return mat;
  }

  private mergeAndTrack(parts: THREE.BufferGeometry[]): THREE.BufferGeometry | null {
    if (parts.length === 0) return null;
    const normalized = parts.map((p) => normalizeForMerge(p));
    const merged = mergeGeometries(normalized, false);
    for (const part of normalized) {
      part.dispose();
    }
    if (!merged) return null;
    merged.computeBoundingSphere();
    return this.trackGeometry(merged);
  }

  private createBox(
    cx: number,
    cy: number,
    cz: number,
    w: number,
    h: number,
    d: number,
    tileMeters = 4
  ): THREE.BufferGeometry {
    return createWorldUVBox(cx, cy, cz, w, h, d, tileMeters, tileMeters);
  }

  /**
   * 1. Concrete promenade seawall retaining bulkhead + low beveled parapet walls + beach staircases (1 draw call).
   */
  private buildSeawallParapetsAndStairs(cityData: CityData): void {
    const parts: THREE.BufferGeometry[] = [];
    const { promenade } = cityData.waterfront;
    const edgeZ = promenade.maxZ;
    const promW = promenade.maxX - promenade.minX;
    const promCx = (promenade.minX + promenade.maxX) * 0.5;

    // Continuous concrete seawall face anchoring the raised promenade onto the beach sand
    parts.push(
      this.createBox(
        promCx,
        CITY_ELEVATIONS.sidewalk - 0.34,
        edgeZ - 0.12,
        promW,
        0.68,
        0.78,
        6
      )
    );

    // Parapet segments with wider beveled architectural coping stone cap + rhythmic end pilasters
    for (const seg of this.layout.parapetSegments) {
      const w = seg.maxX - seg.minX;
      const h = seg.maxY - seg.minY;
      const d = seg.maxZ - seg.minZ;
      const cx = (seg.minX + seg.maxX) * 0.5;
      const cz = (seg.minZ + seg.maxZ) * 0.5;

      // Main concrete parapet body
      parts.push(this.createBox(cx, seg.minY + (h - 0.1) * 0.5, cz, w, h - 0.1, d * 0.84, 4));
      // Overhanging architectural coping cap slab
      parts.push(this.createBox(cx, seg.maxY - 0.05, cz, w + 0.12, 0.1, d + 0.12, 4));

      // Square stone end bollards framing every stair/pier opening
      const bollardW = 0.68;
      const bollardH = h + 0.16;
      parts.push(
        this.createBox(seg.minX + bollardW * 0.5, seg.minY + bollardH * 0.5, cz, bollardW, bollardH, bollardW, 4),
        this.createBox(seg.maxX - bollardW * 0.5, seg.minY + bollardH * 0.5, cz, bollardW, bollardH, bollardW, 4)
      );
    }

    // Wide concrete staircases descending smoothly from promenade down to beach sand
    for (const stair of this.layout.beachStairs) {
      const stairW = stair.maxX - stair.minX;
      const stairCx = (stair.minX + stair.maxX) * 0.5;
      const totalRun = stair.endZ - stair.startZ;
      const stepDepth = totalRun / stair.steps;
      const topY = CITY_ELEVATIONS.sidewalk;
      const bottomY = CITY_ELEVATIONS.ground - 0.04;

      for (let i = 0; i < stair.steps; i++) {
        const frac = (i + 1) / (stair.steps + 1);
        const treadTopY = topY - (topY - bottomY) * frac;
        const treadH = Math.max(0.12, treadTopY - (bottomY - 0.18));
        const treadCz = stair.startZ + (i + 0.5) * stepDepth;
        parts.push(
          this.createBox(stairCx, treadTopY - treadH * 0.5, treadCz, stairW, treadH, stepDepth + 0.06, 4)
        );
      }

      // Flanking low concrete stair cheek walls
      const cheekW = 0.34;
      const cheekH = 0.52;
      const cheekCz = (stair.startZ + stair.endZ) * 0.5;
      parts.push(
        this.createBox(stair.minX - cheekW * 0.45, bottomY + cheekH * 0.5, cheekCz, cheekW, cheekH, totalRun + 0.2, 4),
        this.createBox(stair.maxX + cheekW * 0.45, bottomY + cheekH * 0.5, cheekCz, cheekW, cheekH, totalRun + 0.2, 4)
      );
    }

    const merged = this.mergeAndTrack(parts);
    if (!merged) return;

    const concreteMat = this.trackMaterial(
      new THREE.MeshStandardMaterial({
        color: 0xd9d5cc,
        roughness: 0.86,
        metalness: 0.04,
      })
    );
    const mesh = new THREE.Mesh(merged, concreteMat);
    mesh.name = 'WaterfrontSeawallAndParapets';
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    this.root.add(mesh);
  }

  /**
   * 2 & 3. Wooden planked pier decks + ramps (1 draw call) and cylindrical ocean pilings + cross-beams (1 draw call).
   */
  private buildPierDecksAndPilings(): void {
    const deckParts: THREE.BufferGeometry[] = [];
    const pilingParts: THREE.BufferGeometry[] = [];
    const deckThickness = 0.26;

    for (const pier of this.layout.piers) {
      const { minX, maxX } = pier.bounds;
      const width = maxX - minX;
      const cx = (minX + maxX) * 0.5;

      // Sloped entry ramp connecting promenade (0.18m) up to pier deck (0.68m)
      deckParts.push(
        createPierRampGeometry(
          minX,
          maxX,
          pier.rampStartZ,
          pier.rampEndZ,
          CITY_ELEVATIONS.sidewalk,
          pier.deckElevation,
          deckThickness
        )
      );

      // Main planked timber deck platform
      const deckLen = pier.deckEndZ - pier.deckStartZ;
      const deckCz = (pier.deckStartZ + pier.deckEndZ) * 0.5;
      deckParts.push(
        this.createBox(
          cx,
          pier.deckElevation - deckThickness * 0.5,
          deckCz,
          width,
          deckThickness,
          deckLen,
          4
        )
      );

      // Longitudinal outer timber edge trim beams (curb stringers)
      const trimW = 0.32;
      const trimH = 0.34;
      deckParts.push(
        this.createBox(minX + trimW * 0.5, pier.deckElevation - 0.14, deckCz, trimW, trimH, deckLen, 4),
        this.createBox(maxX - trimW * 0.5, pier.deckElevation - 0.14, deckCz, trimW, trimH, deckLen, 4)
      );

      // Sturdy cylindrical timber pilings + transverse cross-beams reaching deep into -7.5m seabed
      const pilingTopY = pier.deckElevation - deckThickness;
      const pilingBottomY = -8.2;
      const pilingH = pilingTopY - pilingBottomY;
      const pilingCy = (pilingTopY + pilingBottomY) * 0.5;
      const pilingXs = [minX + 0.95, cx, maxX - 0.95];

      for (let pz = pier.deckStartZ + 1.5; pz <= pier.deckEndZ - 1.0; pz += 9.0) {
        for (const px of pilingXs) {
          const cyl = new THREE.CylinderGeometry(0.24, 0.29, pilingH, 8);
          cyl.translate(px, pilingCy, pz);
          pilingParts.push(cyl);
        }

        // Transverse timber cross-beam supporting the deck across each piling bent
        pilingParts.push(
          this.createBox(cx, pilingTopY - 0.18, pz, width - 0.4, 0.34, 0.36, 4)
        );
      }

      // Final end-cap piling bent at the ocean end of the pier
      const endPz = pier.deckEndZ - 0.9;
      for (const px of pilingXs) {
        const cyl = new THREE.CylinderGeometry(0.26, 0.31, pilingH, 8);
        cyl.translate(px, pilingCy, endPz);
        pilingParts.push(cyl);
      }
      pilingParts.push(
        this.createBox(cx, pilingTopY - 0.18, endPz, width - 0.4, 0.34, 0.38, 4)
      );
    }

    const mergedDecks = this.mergeAndTrack(deckParts);
    if (mergedDecks) {
      const deckMat = this.trackMaterial(
        new THREE.MeshStandardMaterial({
          color: 0xffffff,
          map: this.woodTextures.map,
          roughnessMap: this.woodTextures.roughnessMap,
          bumpMap: this.woodTextures.bumpMap,
          bumpScale: 0.055,
          roughness: 1.0,
          metalness: 0.03,
        })
      );
      const deckMesh = new THREE.Mesh(mergedDecks, deckMat);
      deckMesh.name = 'WaterfrontPierDecks';
      deckMesh.castShadow = true;
      deckMesh.receiveShadow = true;
      this.root.add(deckMesh);
    }

    const mergedPilings = this.mergeAndTrack(pilingParts);
    if (mergedPilings) {
      const pilingMat = this.trackMaterial(
        new THREE.MeshStandardMaterial({
          color: 0x574333,
          roughness: 0.92,
          metalness: 0.04,
        })
      );
      const pilingMesh = new THREE.Mesh(mergedPilings, pilingMat);
      pilingMesh.name = 'WaterfrontPierPilingsAndBeams';
      pilingMesh.castShadow = true;
      pilingMesh.receiveShadow = true;
      this.root.add(pilingMesh);
    }
  }

  /**
   * 4. Pier side/end railings + Central Park pond overlook metal railings (1 draw call).
   */
  private buildPierAndPondRailings(isMobile: boolean): void {
    const railParts: THREE.BufferGeometry[] = [];

    const addRailingRun = (
      x0: number,
      z0: number,
      x1: number,
      z1: number,
      baseY: number,
      height: number,
      postSpacing: number
    ) => {
      const dx = x1 - x0;
      const dz = z1 - z0;
      const len = Math.hypot(dx, dz);
      if (len < 0.2) return;

      const isXRun = Math.abs(dx) >= Math.abs(dz);
      const cx = (x0 + x1) * 0.5;
      const cz = (z0 + z1) * 0.5;

      // Top handrail + mid safety rail
      const railW = isXRun ? len : 0.1;
      const railD = isXRun ? 0.1 : len;
      railParts.push(
        this.createBox(cx, baseY + height, cz, railW, 0.08, railD, 4),
        this.createBox(cx, baseY + height * 0.52, cz, railW * 0.99, 0.05, railD * 0.99, 4)
      );

      // Vertical stanchion posts
      const segments = Math.max(1, Math.round(len / postSpacing));
      for (let i = 0; i <= segments; i++) {
        const t = i / segments;
        const px = x0 + dx * t;
        const pz = z0 + dz * t;
        railParts.push(
          this.createBox(px, baseY + height * 0.5, pz, 0.11, height, 0.11, 4)
        );
      }
    };

    // Pier railings (west, east, and ocean-end barrier)
    for (const pier of this.layout.piers) {
      const { minX, maxX } = pier.bounds;
      const railHeight = 1.02;
      const rxW = minX + 0.22;
      const rxE = maxX - 0.22;
      const rzEnd = pier.deckEndZ - 0.22;

      addRailingRun(rxW, pier.deckStartZ, rxW, rzEnd, PIER_DECK_ELEVATION, railHeight, 3.2);
      addRailingRun(rxE, pier.deckStartZ, rxE, rzEnd, PIER_DECK_ELEVATION, railHeight, 3.2);
      // Short west-corner safety railing stub matching rail_s collider, leaving wide open ocean dive/launch end
      const stubEndX = Math.min(rxE - 2.0, minX + 2.95);
      addRailingRun(rxW, rzEnd, stubEndX, rzEnd, PIER_DECK_ELEVATION, railHeight, 2.2);

      // Sturdy nautical mooring bollards framing the open ocean-end launch/dive opening
      railParts.push(
        this.createBox(stubEndX + 0.2, PIER_DECK_ELEVATION + 0.36, rzEnd, 0.32, 0.72, 0.32, 4),
        this.createBox(rxE - 0.12, PIER_DECK_ELEVATION + 0.36, rzEnd, 0.32, 0.72, 0.32, 4)
      );

      // Sloped side entry posts framing the access ramp
      for (const sideX of [rxW, rxE]) {
        railParts.push(
          this.createBox(sideX, CITY_ELEVATIONS.sidewalk + 0.55, pier.rampStartZ + 0.25, 0.16, 1.1, 0.16, 4),
          this.createBox(sideX, (CITY_ELEVATIONS.sidewalk + PIER_DECK_ELEVATION) * 0.5 + 0.55, (pier.rampStartZ + pier.rampEndZ) * 0.5, 0.14, 1.05, 0.14, 4)
        );
      }
    }

    // Central Park pond scenic metal overlook railings
    for (const pr of this.layout.pondRailings) {
      const w = pr.maxX - pr.minX;
      const d = pr.maxZ - pr.minZ;
      const h = pr.maxY - pr.minY;
      if (w >= d) {
        const cz = (pr.minZ + pr.maxZ) * 0.5;
        addRailingRun(pr.minX, cz, pr.maxX, cz, pr.minY, h, 3.4);
      } else {
        const cx = (pr.minX + pr.maxX) * 0.5;
        addRailingRun(cx, pr.minZ, cx, pr.maxZ, pr.minY, h, 3.4);
      }
    }

    const mergedRails = this.mergeAndTrack(railParts);
    if (!mergedRails) return;

    const railMat = this.trackMaterial(
      new THREE.MeshStandardMaterial({
        color: 0x3b444f,
        roughness: 0.48,
        metalness: 0.62,
      })
    );
    const railMesh = new THREE.Mesh(mergedRails, railMat);
    railMesh.name = 'WaterfrontPierAndPondRailings';
    railMesh.castShadow = !isMobile;
    railMesh.receiveShadow = true;
    this.root.add(railMesh);
  }

  /**
   * 5 & 6. Nautical pier lantern posts (1 InstancedMesh) + emissive lantern glass (1 InstancedMesh).
   */
  private buildPierLanterns(isMobile: boolean): void {
    const allLanterns = this.layout.piers.flatMap((p) => p.lanterns);
    if (allLanterns.length === 0) return;

    // Combined pole + pedestal + top hood geometry
    const baseGeo = new THREE.CylinderGeometry(0.14, 0.2, 0.42, 8);
    baseGeo.translate(0, 0.21, 0);
    const postGeo = new THREE.CylinderGeometry(0.065, 0.095, 2.75, 8);
    postGeo.translate(0, 1.75, 0);
    const collarGeo = new THREE.CylinderGeometry(0.24, 0.12, 0.14, 8);
    collarGeo.translate(0, 3.16, 0);
    const hoodGeo = new THREE.ConeGeometry(0.28, 0.24, 8);
    hoodGeo.translate(0, 3.68, 0);

    const mergedPoleGeo = this.mergeAndTrack([baseGeo, postGeo, collarGeo, hoodGeo]);
    if (!mergedPoleGeo) return;

    const poleMat = this.trackMaterial(
      new THREE.MeshStandardMaterial({
        color: 0x262e38,
        roughness: 0.42,
        metalness: 0.72,
      })
    );

    const glassGeo = this.trackGeometry(new THREE.CylinderGeometry(0.16, 0.14, 0.36, 8));
    glassGeo.translate(0, 3.4, 0);

    const glassMat = this.trackMaterial(
      new THREE.MeshStandardMaterial({
        color: 0xfff5dc,
        emissive: 0xffc76e,
        emissiveIntensity: 0.45,
        roughness: 0.2,
        metalness: 0.08,
      })
    );
    this.lanternGlassMat = glassMat;

    const poleInstanced = new THREE.InstancedMesh(mergedPoleGeo, poleMat, allLanterns.length);
    poleInstanced.name = 'WaterfrontPierLanternPoles';
    poleInstanced.castShadow = !isMobile;
    poleInstanced.receiveShadow = true;

    const glassInstanced = new THREE.InstancedMesh(glassGeo, glassMat, allLanterns.length);
    glassInstanced.name = 'WaterfrontPierLanternGlass';
    glassInstanced.castShadow = false;
    glassInstanced.receiveShadow = false;

    const dummy = new THREE.Object3D();
    for (let i = 0; i < allLanterns.length; i++) {
      const l = allLanterns[i];
      dummy.position.set(l.x, l.y, l.z);
      dummy.rotation.set(0, l.rotationY, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      poleInstanced.setMatrixAt(i, dummy.matrix);
      glassInstanced.setMatrixAt(i, dummy.matrix);
    }

    poleInstanced.instanceMatrix.needsUpdate = true;
    glassInstanced.instanceMatrix.needsUpdate = true;
    poleInstanced.computeBoundingSphere();
    glassInstanced.computeBoundingSphere();

    this.root.add(poleInstanced, glassInstanced);
  }

  /**
   * Night-glow hook for Step 10 Day/Night cycle (mirrors CityPropsBuilder.setStreetlightGlow).
   */
  public setLanternGlow(intensity: number): void {
    if (this.lanternGlassMat) {
      this.lanternGlassMat.emissiveIntensity = intensity;
    }
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    for (const geo of this.geometries) {
      geo.dispose();
    }
    for (const mat of this.materials) {
      mat.dispose();
    }
    this.woodTextures.map.dispose();
    this.woodTextures.roughnessMap.dispose();
    this.woodTextures.bumpMap.dispose();

    this.geometries.length = 0;
    this.materials.length = 0;
    this.lanternGlassMat = null;
    this.root.clear();
    this.root.parent?.remove(this.root);
  }
}
