import type { BuildingData, CityBlock, CityData } from './CityLayout';

/**
 * Pure deterministic architectural blueprint generator for the entire city.
 * Transforms every CityData building footprint (WITHOUT altering coordinates or AABB colliders!)
 * into rich multi-tier district architecture (Downtown, Residential, Waterfront Art-Deco, Park Edge)
 * plus exact placement lists for instanced 3D facade & rooftop details.
 */

export type BuildingDistrictStyle =
  | 'downtown'
  | 'residential'
  | 'waterfront_resort'
  | 'park_edge';

export type FacadeMaterialBucket =
  | 'downtownGlass'
  | 'downtownStone'
  | 'residentialBrick'
  | 'residentialModern'
  | 'coastalDeco';

export type FaceDir = 'N' | 'S' | 'E' | 'W';

export interface RGBTuple {
  r: number;
  g: number;
  b: number;
}

export interface TierWallBoxSpec {
  bucket: FacadeMaterialBucket;
  cx: number;
  y0: number;
  y1: number;
  cz: number;
  width: number;
  depth: number;
  tint: RGBTuple;
  /** Whether to create a recessed parapet roof on top of this tier. */
  hasParapetRoof: boolean;
  parapetHeight: number;
  parapetThickness: number;
  parapetTint: RGBTuple;
  /** Optional overhanging cornice below the roof line. */
  corniceHeight: number;
  corniceOverhang: number;
}

export interface StoneBoxSpec {
  cx: number;
  cy: number;
  cz: number;
  width: number;
  height: number;
  depth: number;
  tint: RGBTuple;
  castShadow?: boolean;
}

export interface LobbyWallSpec {
  cx: number;
  y0: number;
  y1: number;
  cz: number;
  width: number;
  depth: number;
}

export interface StorefrontWallSpec {
  /** Building face direction where storefront strip sits. */
  face: FaceDir;
  /** Center X/Z of the wall face (slightly inset or flush with footprint wall). */
  x: number;
  z: number;
  y0: number;
  y1: number;
  span: number;
  /** Deterministic starting index into STOREFRONT_CATALOG. */
  startCatalogIndex: number;
  /** Step seed to vary adjacent shops naturally. */
  seedStep: number;
}

export interface NeonStripSpec {
  cx: number;
  cy: number;
  cz: number;
  width: number;
  height: number;
  depth: number;
  color: RGBTuple;
}

export interface HelipadSpec {
  cx: number;
  y: number;
  cz: number;
  size: number;
}

export interface InstancedTransformSpec {
  x: number;
  y: number;
  z: number;
  rotY: number;
  sx: number;
  sy: number;
  sz: number;
  color?: RGBTuple;
}

export interface AviationBeaconSpec {
  x: number;
  y: number;
  z: number;
  phase: number;
}

export interface BuildingArchitecturePlan {
  tierWalls: TierWallBoxSpec[];
  stoneBoxes: StoneBoxSpec[];
  lobbyWalls: LobbyWallSpec[];
  storefronts: StorefrontWallSpec[];
  neonStrips: NeonStripSpec[];
  helipads: HelipadSpec[];
  balconies: InstancedTransformSpec[];
  awnings: InstancedTransformSpec[];
  acUnits: InstancedTransformSpec[];
  roofHvac: InstancedTransformSpec[];
  roofBulkheads: InstancedTransformSpec[];
  waterTowers: InstancedTransformSpec[];
  roofAntennas: InstancedTransformSpec[];
  aviationBeacons: AviationBeaconSpec[];
}

/** Deterministic string -> 32-bit unsigned seed hash (FNV-1a). */
export function hashBuildingSeed(id: string, salt = 0): number {
  let h = (2166136261 ^ salt) >>> 0;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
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

function hexToRgb(hex: number): RGBTuple {
  return {
    r: ((hex >> 16) & 255) / 255,
    g: ((hex >> 8) & 255) / 255,
    b: (hex & 255) / 255,
  };
}

function pick<T>(rng: () => number, items: readonly T[]): T {
  return items[Math.floor(rng() * items.length) % items.length];
}

/**
 * Classifies each CityData building into one of 4 architectural districts without
 * altering CityLayout coordinates or colliders:
 * - Downtown core (`zone === 'downtown'`)
 * - Waterfront Art-Deco Resort (`row === 10`, facing Coastal Highway & Promenade)
 * - Park-Edge Boutique Residences (blocks directly bordering Central Park cols 2..3, rows 5..6)
 * - Classic Urban Residential neighborhoods
 */
export function classifyBuildingDistrict(building: BuildingData): BuildingDistrictStyle {
  if (building.zone === 'downtown') return 'downtown';
  const c = building.blockCol;
  const r = building.blockRow;
  if (r === 10) return 'waterfront_resort';
  const bordersParkWest = c === 1 && (r === 5 || r === 6);
  const bordersParkNorthSouth = (c === 2 || c === 3) && (r === 4 || r === 7);
  if (bordersParkWest || bordersParkNorthSouth) return 'park_edge';
  return 'residential';
}

/**
 * Determines which faces of a building face an outer street/promenade of its block.
 */
export function detectStreetFacingSides(
  building: BuildingData,
  block: CityBlock | undefined
): FaceDir[] {
  if (!block) return ['S', 'N'];
  const faces: FaceDir[] = [];
  const margin = 9.5;
  if (Math.abs(building.aabb.maxZ - block.buildableBounds.maxZ) < margin) faces.push('S');
  if (Math.abs(building.aabb.minZ - block.buildableBounds.minZ) < margin) faces.push('N');
  if (Math.abs(building.aabb.maxX - block.buildableBounds.maxX) < margin) faces.push('E');
  if (Math.abs(building.aabb.minX - block.buildableBounds.minX) < margin) faces.push('W');
  if (faces.length === 0) faces.push('S');
  return faces;
}

/**
 * Computes normalized blink intensity (0..1) for red rooftop aviation beacons at night.
 * Zero allocations; smooth realistic aviation double/single strobe pulse.
 */
export function computeAviationBeaconIntensity(
  timeSec: number,
  phaseOffset: number,
  nightFactor: number
): number {
  if (nightFactor <= 0.05) return 0;
  const cycle = ((timeSec * 0.72 + phaseOffset) % 1 + 1) % 1;
  // Crisp aviation pulse: bright flash over ~24% of cycle, smooth decay
  const pulse =
    cycle < 0.22
      ? Math.sin((cycle / 0.22) * Math.PI)
      : cycle < 0.34
        ? 0.18
        : 0.06;
  return nightFactor * (0.2 + 0.8 * pulse);
}

// Curated district palettes (kept realistic, high-contrast under ACESFilmicToneMapping)
const DOWNTOWN_GLASS_TINTS = [
  hexToRgb(0xd8e8f8), // crisp sky blue curtain wall
  hexToRgb(0x9cb2c6), // steel slate glass
  hexToRgb(0xb8d4dc), // sea-foam architectural glass
  hexToRgb(0x7c8ea0), // deep charcoal smoked glass
  hexToRgb(0xdcd4c6), // warm bronze champagne glass
] as const;

const DOWNTOWN_STONE_TINTS = [
  hexToRgb(0xeeeae0), // warm limestone
  hexToRgb(0xd8cec0), // travertine beige
  hexToRgb(0xc6ccd2), // cool architectural precast concrete
  hexToRgb(0xa89f94), // deep sandstone granite
] as const;

const RESIDENTIAL_BRICK_TINTS = [
  hexToRgb(0xc97b5d), // warm terracotta brick
  hexToRgb(0xb4634c), // classic red-brown urban brick
  hexToRgb(0xd9b388), // ochre sand brick
  hexToRgb(0xc29372), // dusty rose masonry
] as const;

const RESIDENTIAL_MODERN_TINTS = [
  hexToRgb(0xf0eadf), // neoclassical warm ivory stucco
  hexToRgb(0xe2d5c1), // sand-beige plaster
  hexToRgb(0xd5dce2), // modern light concrete
  hexToRgb(0xbec6cf), // urban slate panel-monolith
] as const;

const COASTAL_DECO_TINTS = [
  hexToRgb(0xfffaf0), // crisp Miami snow-white stucco
  hexToRgb(0xf8ebd4), // warm coastal cream
  hexToRgb(0xd4f0e4), // pastel Art-Deco mint
  hexToRgb(0xf7cfc0), // Miami sunset coral
  hexToRgb(0xeef5fa), // sea-breeze alabaster
] as const;

const AWNING_PALETTE = [
  hexToRgb(0x9e2f2f), // classic bistro crimson
  hexToRgb(0x1e5642), // cafe forest green
  hexToRgb(0x1f3d66), // coastal navy blue
  hexToRgb(0xc46b32), // warm terracotta awning
  hexToRgb(0x2a6b6e), // Miami teal
  hexToRgb(0x3a3f4a), // modern charcoal awning
] as const;

const NEON_PALETTE = [
  hexToRgb(0x38e2ff), // electric ocean cyan
  hexToRgb(0xff6b9d), // Miami flamingo coral-pink
  hexToRgb(0xffc966), // warm art-deco gold
  hexToRgb(0x52f2c8), // tropical mint neon
] as const;

const DARK_GRANITE = hexToRgb(0x454b54);
const MID_STONE = hexToRgb(0x8e9298);
const LIGHT_LIMESTONE = hexToRgb(0xdcd7ce);
const WARM_CREAM_TRIM = hexToRgb(0xf5efe4);
const CRISP_WHITE_TRIM = hexToRgb(0xf8fafc);

/**
 * Generates the complete deterministic multi-tier architectural & 3D instanced detail plan
 * for every building in CityData while keeping all colliders/footprints 100% intact.
 */
export function buildCityArchitecturePlan(cityData: CityData): BuildingArchitecturePlan {
  const plan: BuildingArchitecturePlan = {
    tierWalls: [],
    stoneBoxes: [],
    lobbyWalls: [],
    storefronts: [],
    neonStrips: [],
    helipads: [],
    balconies: [],
    awnings: [],
    acUnits: [],
    roofHvac: [],
    roofBulkheads: [],
    waterTowers: [],
    roofAntennas: [],
    aviationBeacons: [],
  };

  const blockMap = new Map<string, CityBlock>();
  for (const blk of cityData.grid.blocks) {
    blockMap.set(`${blk.col}_${blk.row}`, blk);
  }

  // Track candidate flat-topped tall Downtown towers for top 4 rooftop helipads
  const helipadCandidates: {
    height: number;
    cx: number;
    roofY: number;
    cz: number;
    minSpan: number;
  }[] = [];

  for (const bld of cityData.buildings) {
    const seed = hashBuildingSeed(bld.id, cityData.seed);
    const rng = createRng(seed);
    const style = classifyBuildingDistrict(bld);
    const block = blockMap.get(`${bld.blockCol}_${bld.blockRow}`);
    const streetFaces = detectStreetFacingSides(bld, block);

    if (style === 'downtown') {
      planDowntownSkyscraper(bld, rng, streetFaces, plan, helipadCandidates);
    } else if (style === 'waterfront_resort' || style === 'park_edge') {
      planCoastalArtDecoBuilding(bld, rng, style, streetFaces, plan);
    } else {
      planResidentialBuilding(bld, rng, streetFaces, plan);
    }
  }

  // Assign crisp procedural "H" helipads to the 4 tallest suitable flat-topped Downtown towers
  helipadCandidates.sort((a, b) => b.height - a.height);
  const helipadCount = Math.min(4, helipadCandidates.length);
  for (let i = 0; i < helipadCount; i++) {
    const c = helipadCandidates[i];
    const padSize = Math.min(11.5, Math.max(7.2, c.minSpan * 0.62));
    plan.helipads.push({
      cx: c.cx,
      y: c.roofY + 0.04,
      cz: c.cz,
      size: padSize,
    });
  }

  // Upgrade Waterfront promenade pavilions into crisp coastal café structures with overhangs
  for (let i = 0; i < cityData.waterfront.pavilions.length; i += 2) {
    const body = cityData.waterfront.pavilions[i];
    const roof = cityData.waterfront.pavilions[i + 1];
    if (!body) continue;
    const baseY = body.y - body.height * 0.5;
    plan.tierWalls.push({
      bucket: 'coastalDeco',
      cx: body.x,
      y0: baseY,
      y1: baseY + body.height,
      cz: body.z,
      width: body.width,
      depth: body.depth,
      tint: WARM_CREAM_TRIM,
      hasParapetRoof: true,
      parapetHeight: 0.45,
      parapetThickness: 0.3,
      parapetTint: CRISP_WHITE_TRIM,
      corniceHeight: 0,
      corniceOverhang: 0,
    });
    if (roof) {
      plan.stoneBoxes.push({
        cx: roof.x,
        cy: roof.y,
        cz: roof.z,
        width: roof.width,
        height: roof.height,
        depth: roof.depth,
        tint: hexToRgb(0xd47f62),
      });
    }
    // Add beachfront striped café awning on south-facing side of pavilion
    plan.awnings.push({
      x: body.x,
      y: baseY + 2.95,
      z: body.z + body.depth * 0.5 + 0.52,
      rotY: 0,
      sx: Math.min(7.5, body.width * 0.72),
      sy: 0.72,
      sz: 1.05,
      color: AWNING_PALETTE[i % AWNING_PALETTE.length],
    });
  }

  return plan;
}

/**
 * A) DOWNTOWN SKYSCRAPERS & BUSINESS CENTERS:
 * 1) 2-story Granite/Stone Stylobate (5.6-6.4m) with perimeter columns, recessed panoramic
 *    lobby glass, entrance canopy over main street face, and warm interior lobby glow.
 * 2) Ribbed main tower shaft with protruding vertical pilasters, horizontal mechanical slab
 *    belts, and stepped Manhattan/Miami setbacks at 65-80% height.
 * 3) Architectural roof crown with raised parapet walls (0.5m thick, 1.3-1.8m tall), recessed
 *    roof deck, night-glowing crown contour strip, rooftop HVAC/bulkhead, spire & blinking red beacon.
 */
function planDowntownSkyscraper(
  bld: BuildingData,
  rng: () => number,
  streetFaces: FaceDir[],
  plan: BuildingArchitecturePlan,
  helipadCandidates: { height: number; cx: number; roofY: number; cz: number; minSpan: number }[]
): void {
  const { minX, maxX, minZ, maxZ, minY } = bld.aabb;
  const width = maxX - minX;
  const depth = maxZ - minZ;
  const cx = (minX + maxX) * 0.5;
  const cz = (minZ + maxZ) * 0.5;
  const totalH = bld.height;

  const isGlassTower = rng() < 0.62;
  const bucket: FacadeMaterialBucket = isGlassTower ? 'downtownGlass' : 'downtownStone';
  const mainTint = isGlassTower
    ? pick(rng, DOWNTOWN_GLASS_TINTS)
    : pick(rng, DOWNTOWN_STONE_TINTS);
  const podiumTint = rng() < 0.55 ? DARK_GRANITE : LIGHT_LIMESTONE;
  const trimTint = isGlassTower ? DARK_GRANITE : LIGHT_LIMESTONE;

  // --- TIER 1: 2-Story Stylobate / Lobby Base (~5.6 - 6.4m) ---
  const podiumH = Math.min(6.4, Math.max(5.5, 5.6 + rng() * 0.8));
  const lobbyInset = 0.65;

  // Recessed panoramic lobby glass core
  plan.lobbyWalls.push({
    cx,
    y0: minY,
    y1: minY + podiumH - 0.65,
    cz,
    width: Math.max(4, width - lobbyInset * 2),
    depth: Math.max(4, depth - lobbyInset * 2),
  });

  // Heavy granite cornice entablature crowning the stylobate
  const entabH = 0.75;
  plan.stoneBoxes.push({
    cx,
    cy: minY + podiumH - entabH * 0.5,
    cz,
    width: width,
    height: entabH,
    depth: depth,
    tint: podiumTint,
  });

  // Low granite base kickplate along perimeter
  plan.stoneBoxes.push({
    cx,
    cy: minY + 0.28,
    cz,
    width: width - 0.1,
    height: 0.56,
    depth: depth - 0.1,
    tint: podiumTint,
  });

  // Perimeter stone/granite structural columns around the stylobate (strictly inside footprint!)
  const colSize = 0.72;
  const colH = podiumH - entabH;
  const colY = minY + colH * 0.5;
  const colsX = Math.max(3, Math.round(width / 5.4));
  const colsZ = Math.max(3, Math.round(depth / 5.4));

  for (let i = 0; i <= colsX; i++) {
    const t = i / colsX;
    const px = minX + colSize * 0.5 + t * (width - colSize);
    plan.stoneBoxes.push(
      { cx: px, cy: colY, cz: maxZ - colSize * 0.5, width: colSize, height: colH, depth: colSize, tint: podiumTint },
      { cx: px, cy: colY, cz: minZ + colSize * 0.5, width: colSize, height: colH, depth: colSize, tint: podiumTint }
    );
  }
  for (let j = 1; j < colsZ; j++) {
    const t = j / colsZ;
    const pz = minZ + colSize * 0.5 + t * (depth - colSize);
    plan.stoneBoxes.push(
      { cx: maxX - colSize * 0.5, cy: colY, cz: pz, width: colSize, height: colH, depth: colSize, tint: podiumTint },
      { cx: minX + colSize * 0.5, cy: colY, cz: pz, width: colSize, height: colH, depth: colSize, tint: podiumTint }
    );
  }

  // Sleek projecting entrance canopy over primary street-facing facade (y ~ 3.7m, projects 1.25m)
  const mainFace = streetFaces[0];
  const canopyW = Math.min(8.4, (mainFace === 'N' || mainFace === 'S' ? width : depth) * 0.44);
  const canopyProj = 1.25;
  const canopyY = minY + 3.65;
  if (mainFace === 'S') {
    plan.stoneBoxes.push({
      cx,
      cy: canopyY,
      cz: maxZ + canopyProj * 0.5 - 0.1,
      width: canopyW,
      height: 0.34,
      depth: canopyProj,
      tint: DARK_GRANITE,
    });
  } else if (mainFace === 'N') {
    plan.stoneBoxes.push({
      cx,
      cy: canopyY,
      cz: minZ - canopyProj * 0.5 + 0.1,
      width: canopyW,
      height: 0.34,
      depth: canopyProj,
      tint: DARK_GRANITE,
    });
  } else if (mainFace === 'E') {
    plan.stoneBoxes.push({
      cx: maxX + canopyProj * 0.5 - 0.1,
      cy: canopyY,
      cz,
      width: canopyProj,
      height: 0.34,
      depth: canopyW,
      tint: DARK_GRANITE,
    });
  } else {
    plan.stoneBoxes.push({
      cx: minX - canopyProj * 0.5 + 0.1,
      cy: canopyY,
      cz,
      width: canopyProj,
      height: 0.34,
      depth: canopyW,
      tint: DARK_GRANITE,
    });
  }

  // --- TIER 2 & 3: Stepped Tower Shaft + Structural Pilasters + Architectural Crown ---
  const shaftW = width * 0.92;
  const shaftD = depth * 0.92;
  const shaftBaseY = minY + podiumH;
  const remainingH = Math.max(18, totalH - podiumH);
  const hasSetback = rng() < 0.68 && remainingH > 26;
  const setbackFrac = 0.66 + rng() * 0.14; // 66% - 80% height

  let topCx = cx;
  let topCz = cz;
  let topW = shaftW;
  let topD = shaftD;
  let topRoofY = minY + totalH;
  let parapetH = 1.45;

  if (hasSetback) {
    const lowerH = remainingH * setbackFrac;
    const upperH = remainingH - lowerH;
    const lowerTopY = shaftBaseY + lowerH;

    // Lower main shaft with recessed setback terrace parapet
    plan.tierWalls.push({
      bucket,
      cx,
      y0: shaftBaseY,
      y1: lowerTopY,
      cz,
      width: shaftW,
      depth: shaftD,
      tint: mainTint,
      hasParapetRoof: true,
      parapetHeight: 1.05,
      parapetThickness: 0.45,
      parapetTint: trimTint,
      corniceHeight: 0.35,
      corniceOverhang: 0.18,
    });

    // Vertical structural corner & bay ribs (pilasters) along lower shaft
    addTowerPilasters(plan, cx, shaftBaseY, lowerTopY, cz, shaftW, shaftD, trimTint);

    // Mechanical horizontal belt midway up the lower shaft
    plan.stoneBoxes.push({
      cx,
      cy: shaftBaseY + lowerH * 0.52,
      cz,
      width: shaftW + 0.28,
      height: 1.15,
      depth: shaftD + 0.28,
      tint: trimTint,
    });

    // Upper setback tier
    const shrink = 0.72 + rng() * 0.08;
    const upperW = Math.max(8, shaftW * shrink);
    const upperD = Math.max(8, shaftD * shrink);
    parapetH = 1.35 + rng() * 0.45;

    plan.tierWalls.push({
      bucket,
      cx,
      y0: lowerTopY,
      y1: lowerTopY + upperH,
      cz,
      width: upperW,
      depth: upperD,
      tint: mainTint,
      hasParapetRoof: true,
      parapetHeight: parapetH,
      parapetThickness: 0.5,
      parapetTint: trimTint,
      corniceHeight: 0.42,
      corniceOverhang: 0.22,
    });

    addTowerPilasters(plan, cx, lowerTopY, lowerTopY + upperH, cz, upperW, upperD, trimTint);

    topW = upperW;
    topD = upperD;
    topRoofY = lowerTopY + upperH;
  } else {
    // Sleek monolithic shaft with pronounced vertical ribs & twin slab bands
    parapetH = 1.4 + rng() * 0.4;
    plan.tierWalls.push({
      bucket,
      cx,
      y0: shaftBaseY,
      y1: shaftBaseY + remainingH,
      cz,
      width: shaftW,
      depth: shaftD,
      tint: mainTint,
      hasParapetRoof: true,
      parapetHeight: parapetH,
      parapetThickness: 0.5,
      parapetTint: trimTint,
      corniceHeight: 0.48,
      corniceOverhang: 0.26,
    });

    addTowerPilasters(plan, cx, shaftBaseY, shaftBaseY + remainingH, cz, shaftW, shaftD, trimTint);

    // Two crisp horizontal architectural slab bands
    plan.stoneBoxes.push(
      {
        cx,
        cy: shaftBaseY + remainingH * 0.36,
        cz,
        width: shaftW + 0.28,
        height: 1.0,
        depth: shaftD + 0.28,
        tint: trimTint,
      },
      {
        cx,
        cy: shaftBaseY + remainingH * 0.72,
        cz,
        width: shaftW + 0.28,
        height: 1.0,
        depth: shaftD + 0.28,
        tint: trimTint,
      }
    );

    topW = shaftW;
    topD = shaftD;
    topRoofY = shaftBaseY + remainingH;
  }

  // Glowing night crown contour strip on ~55% of Downtown skyscrapers (subtle HDR Bloom!)
  if (rng() < 0.55) {
    const crownColor = rng() < 0.55 ? hexToRgb(0xdbeeff) : hexToRgb(0xffd78a);
    const stripY = topRoofY - 0.16;
    const stripH = 0.26;
    const stripT = 0.18;
    const hw = topW * 0.5 + 0.08;
    const hd = topD * 0.5 + 0.08;
    plan.neonStrips.push(
      { cx: topCx, cy: stripY, cz: topCz + hd, width: topW + 0.18, height: stripH, depth: stripT, color: crownColor },
      { cx: topCx, cy: stripY, cz: topCz - hd, width: topW + 0.18, height: stripH, depth: stripT, color: crownColor },
      { cx: topCx + hw, cy: stripY, cz: topCz, width: stripT, height: stripH, depth: topD + 0.18, color: crownColor },
      { cx: topCx - hw, cy: stripY, cz: topCz, width: stripT, height: stripH, depth: topD + 0.18, color: crownColor }
    );
  }

  // Recessed roof deck elevation (inside parapet walls)
  const roofDeckY = topRoofY - parapetH + 0.14;
  const usableW = Math.max(3, topW - 2.2);
  const usableD = Math.max(3, topD - 2.2);
  const minSpan = Math.min(usableW, usableD);

  // Tall flat-topped towers qualify for rooftop helipad (no clutter over center if chosen!)
  const hasSpire = totalH >= 58 && rng() < 0.58;
  if (!hasSpire && minSpan >= 10.5 && totalH >= 52) {
    helipadCandidates.push({
      height: totalH,
      cx: topCx,
      roofY: roofDeckY,
      cz: topCz,
      minSpan,
    });
    // Place perimeter HVAC along one roof edge so center stays open for "H" pad
    plan.roofHvac.push({
      x: topCx - usableW * 0.34,
      y: roofDeckY,
      z: topCz - usableD * 0.34,
      rotY: 0,
      sx: 1.15,
      sy: 1.05,
      sz: 1.15,
    });
  } else {
    // Rich mechanical penthouse + industrial HVAC chillers
    plan.roofBulkheads.push({
      x: topCx - usableW * 0.18,
      y: roofDeckY,
      z: topCz - usableD * 0.16,
      rotY: Math.floor(rng() * 4) * (Math.PI * 0.5),
      sx: Math.min(1.8, Math.max(0.95, usableW * 0.14)),
      sy: 1.25 + rng() * 0.4,
      sz: Math.min(1.6, Math.max(0.95, usableD * 0.14)),
    });
    plan.roofHvac.push(
      {
        x: topCx + usableW * 0.22,
        y: roofDeckY,
        z: topCz + usableD * 0.18,
        rotY: 0,
        sx: 1.25,
        sy: 1.1,
        sz: 1.25,
      },
      {
        x: topCx + usableW * 0.22,
        y: roofDeckY,
        z: topCz - usableD * 0.2,
        rotY: Math.PI * 0.5,
        sx: 1.0,
        sy: 0.95,
        sz: 1.0,
      }
    );
  }

  // Tall skyscraper spire/antenna + blinking red aviation warning beacon at tip
  if (hasSpire || totalH >= 68) {
    const spireH = 8.5 + rng() * 7.5;
    plan.roofAntennas.push({
      x: topCx,
      y: roofDeckY,
      z: topCz,
      rotY: rng() * Math.PI,
      sx: 1.15,
      sy: spireH / 10.0, // base antenna mesh is 10m tall
      sz: 1.15,
    });
    plan.aviationBeacons.push({
      x: topCx,
      y: roofDeckY + spireH + 0.18,
      z: topCz,
      phase: rng(),
    });
  } else if (totalH >= 50) {
    // Corner red aviation warning beacon on tall flat towers
    plan.aviationBeacons.push({
      x: topCx + topW * 0.46,
      y: topRoofY + 0.45,
      z: topCz + topD * 0.46,
      phase: rng(),
    });
  }
}

/**
 * Adds crisp vertical protruding corner & mid-bay pilasters to a skyscraper shaft
 * so facades catch raking sunlight and cast sculptural micro-relief.
 */
function addTowerPilasters(
  plan: BuildingArchitecturePlan,
  cx: number,
  y0: number,
  y1: number,
  cz: number,
  w: number,
  d: number,
  tint: RGBTuple
): void {
  const h = y1 - y0;
  const cy = (y0 + y1) * 0.5;
  const ribW = 0.42;
  const ribOut = 0.16;
  const hw = w * 0.5;
  const hd = d * 0.5;

  // 4 strong corner pilasters
  plan.stoneBoxes.push(
    { cx: cx - hw, cy, cz: cz - hd, width: ribW + ribOut, height: h, depth: ribW + ribOut, tint },
    { cx: cx + hw, cy, cz: cz - hd, width: ribW + ribOut, height: h, depth: ribW + ribOut, tint },
    { cx: cx - hw, cy, cz: cz + hd, width: ribW + ribOut, height: h, depth: ribW + ribOut, tint },
    { cx: cx + hw, cy, cz: cz + hd, width: ribW + ribOut, height: h, depth: ribW + ribOut, tint }
  );

  // Intermediate vertical mullions on wider faces (> 14m)
  if (w >= 14) {
    const count = w >= 24 ? 2 : 1;
    for (let i = 1; i <= count; i++) {
      const px = cx - hw + (i / (count + 1)) * w;
      plan.stoneBoxes.push(
        { cx: px, cy, cz: cz + hd + ribOut * 0.35, width: ribW * 0.72, height: h, depth: ribOut, tint },
        { cx: px, cy, cz: cz - hd - ribOut * 0.35, width: ribW * 0.72, height: h, depth: ribOut, tint }
      );
    }
  }
  if (d >= 14) {
    const count = d >= 24 ? 2 : 1;
    for (let i = 1; i <= count; i++) {
      const pz = cz - hd + (i / (count + 1)) * d;
      plan.stoneBoxes.push(
        { cx: cx + hw + ribOut * 0.35, cy, cz: pz, width: ribOut, height: h, depth: ribW * 0.72, tint },
        { cx: cx - hw - ribOut * 0.35, cy, cz: pz, width: ribOut, height: h, depth: ribW * 0.72, tint }
      );
    }
  }
}

/**
 * B) RESIDENTIAL MID-RISE APARTMENT BUILDINGS (4 distinct styles):
 * 1) Ground floor (~3.9m): dark stone plinth + metric-width street storefronts + entry canopy.
 * 2) Upper residential floors: bold floor cornice above 1st floor + wide roof cornice +
 *    3D instanced balconies (strictly y >= 4.5m) & wall AC units.
 * 3) Recessed parapet roof (~0.9m) with HVAC, elevator bulkhead, and classic wooden water tower
 *    on brick buildings!
 */
function planResidentialBuilding(
  bld: BuildingData,
  rng: () => number,
  streetFaces: FaceDir[],
  plan: BuildingArchitecturePlan
): void {
  const { minX, maxX, minZ, maxZ, minY } = bld.aabb;
  const width = maxX - minX;
  const depth = maxZ - minZ;
  const cx = (minX + maxX) * 0.5;
  const cz = (minZ + maxZ) * 0.5;
  const totalH = bld.height;

  const isBrick = rng() < 0.48;
  const bucket: FacadeMaterialBucket = isBrick ? 'residentialBrick' : 'residentialModern';
  const mainTint = isBrick
    ? pick(rng, RESIDENTIAL_BRICK_TINTS)
    : pick(rng, RESIDENTIAL_MODERN_TINTS);
  const plinthTint = isBrick ? DARK_GRANITE : MID_STONE;
  const corniceTint = isBrick ? LIGHT_LIMESTONE : WARM_CREAM_TRIM;

  // --- Ground Floor (~3.7 - 4.1m) ---
  const groundH = Math.min(4.1, Math.max(3.5, totalH * 0.32));
  const groundTopY = minY + groundH;

  // Solid stone/tile ground floor core
  plan.stoneBoxes.push({
    cx,
    cy: minY + groundH * 0.5,
    cz,
    width: width - 0.12,
    height: groundH,
    depth: depth - 0.12,
    tint: plinthTint,
  });

  // Prominent projecting stringcourse cornice separating 1st floor from apartments above
  plan.stoneBoxes.push({
    cx,
    cy: groundTopY + 0.18,
    cz,
    width: width + 0.24,
    height: 0.36,
    depth: depth + 0.24,
    tint: corniceTint,
  });

  // Street-facing storefront bays + colorful striped fabric awnings (y ~ 3.25m, > head height!)
  const startShopIdx = Math.floor(rng() * 8);
  const shopStep = 1 + Math.floor(rng() * 3);
  const awningColor = pick(rng, AWNING_PALETTE);
  const hasAwnings = rng() < 0.72;

  for (let i = 0; i < streetFaces.length; i++) {
    const face = streetFaces[i];
    const span = face === 'N' || face === 'S' ? width - 0.5 : depth - 0.5;
    if (span < 4.2) continue;

    const fx = face === 'E' ? maxX - 0.02 : face === 'W' ? minX + 0.02 : cx;
    const fz = face === 'S' ? maxZ - 0.02 : face === 'N' ? minZ + 0.02 : cz;

    plan.storefronts.push({
      face,
      x: fx,
      z: fz,
      y0: minY,
      y1: groundTopY - 0.05,
      span,
      startCatalogIndex: (startShopIdx + i * 2) % 8,
      seedStep: shopStep,
    });

    if (hasAwnings) {
      addFaceAwnings(plan, face, fx, fz, span, minY + Math.min(3.35, groundH - 0.55), awningColor);
    }
  }

  // --- Upper Living Floors + Wide Overhanging Roof Cornice + Recessed Parapet ---
  const upperW = width * 0.96;
  const upperD = depth * 0.96;
  const upperY0 = groundTopY + 0.36;
  const upperY1 = Math.max(upperY0 + 3.4, minY + totalH);
  const parapetH = 0.88;

  plan.tierWalls.push({
    bucket,
    cx,
    y0: upperY0,
    y1: upperY1,
    cz,
    width: upperW,
    depth: upperD,
    tint: mainTint,
    hasParapetRoof: true,
    parapetHeight: parapetH,
    parapetThickness: 0.44,
    parapetTint: corniceTint,
    corniceHeight: 0.42,
    corniceOverhang: 0.32,
  });

  // --- 3D Instanced Balconies (strictly y >= 4.5m!) & Wall AC Units ---
  const hasBalconies = rng() < 0.62 && upperY1 - upperY0 >= 4.2;
  const floorPitch = 3.2;
  if (hasBalconies) {
    // Place rhythmic balcony rows on primary street face (and optionally 2nd street face)
    const balconyFaceCount = Math.min(streetFaces.length, rng() < 0.45 ? 2 : 1);
    for (let fi = 0; fi < balconyFaceCount; fi++) {
      addFaceBalconies(
        plan,
        streetFaces[fi],
        cx,
        cz,
        upperW,
        upperD,
        upperY0,
        upperY1 - parapetH - 0.8,
        floorPitch,
        corniceTint,
        rng
      );
    }
  }

  // Wall-mounted AC units on non-balcony / side faces (strictly y >= 4.6m)
  if (rng() < 0.72 && upperY1 - upperY0 >= 4.0) {
    const allFaces: FaceDir[] = ['N', 'S', 'E', 'W'];
    const acFace = allFaces.find((f) => !streetFaces.includes(f)) ?? streetFaces[streetFaces.length - 1];
    addFaceAcUnits(plan, acFace, cx, cz, upperW, upperD, upperY0, upperY1 - parapetH - 1.2, floorPitch, rng);
  }

  // --- Detailed Rooftop Props (HVAC, Bulkheads, Classic Wooden Water Towers!) ---
  const roofDeckY = upperY1 - parapetH + 0.12;
  const usableW = Math.max(2.5, upperW - 2.4);
  const usableD = Math.max(2.5, upperD - 2.4);

  if (totalH > 12.5) {
    plan.roofBulkheads.push({
      x: cx - usableW * 0.2,
      y: roofDeckY,
      z: cz + usableD * 0.18,
      rotY: Math.floor(rng() * 4) * (Math.PI * 0.5),
      sx: 0.95,
      sy: 0.95,
      sz: 0.95,
    });
  }

  plan.roofHvac.push({
    x: cx + usableW * 0.22,
    y: roofDeckY,
    z: cz - usableD * 0.18,
    rotY: rng() < 0.5 ? 0 : Math.PI * 0.5,
    sx: 0.88,
    sy: 0.85,
    sz: 0.88,
  });

  // Iconic wooden-steel rooftop water towers on ~42% of brick residential mid-rises!
  if (isBrick && totalH >= 12.0 && usableW >= 7.5 && usableD >= 7.5 && rng() < 0.42) {
    plan.waterTowers.push({
      x: cx - usableW * 0.24,
      y: roofDeckY,
      z: cz - usableD * 0.22,
      rotY: rng() * Math.PI * 2,
      sx: 0.95 + rng() * 0.2,
      sy: 0.95 + rng() * 0.2,
      sz: 0.95 + rng() * 0.2,
    });
  }
}

/**
 * C) WATERFRONT & PARK-EDGE ART-DECO HOTELS & COASTAL VILLAS (Miami vibe):
 * - Pastel cream, mint, coral, and snow-white stucco
 * - Horizontal projecting "eyebrow" sun-visor ledges over floors
 * - Panoramic 3D terrace balconies
 * - Street-level café/hotel/lounge storefronts with resort awnings
 * - Soft vertical Art-Deco neon accent strips on waterfront hotels (row === 10)
 */
function planCoastalArtDecoBuilding(
  bld: BuildingData,
  rng: () => number,
  style: 'waterfront_resort' | 'park_edge',
  streetFaces: FaceDir[],
  plan: BuildingArchitecturePlan
): void {
  const { minX, maxX, minZ, maxZ, minY } = bld.aabb;
  const width = maxX - minX;
  const depth = maxZ - minZ;
  const cx = (minX + maxX) * 0.5;
  const cz = (minZ + maxZ) * 0.5;
  const totalH = bld.height;

  const mainTint = pick(rng, COASTAL_DECO_TINTS);
  const trimTint = CRISP_WHITE_TRIM;
  const isWaterfront = style === 'waterfront_resort';

  // --- Resort Ground Floor (~3.9m) ---
  const groundH = Math.min(4.0, Math.max(3.5, totalH * 0.3));
  const groundTopY = minY + groundH;

  plan.stoneBoxes.push({
    cx,
    cy: minY + groundH * 0.5,
    cz,
    width: width - 0.1,
    height: groundH,
    depth: depth - 0.1,
    tint: WARM_CREAM_TRIM,
  });

  // Crisp Art-Deco cantilevered eyebrow canopy band wrapping the 1st floor
  plan.stoneBoxes.push({
    cx,
    cy: groundTopY + 0.16,
    cz,
    width: width + 0.42,
    height: 0.32,
    depth: depth + 0.42,
    tint: trimTint,
  });

  // Resort cafés, lounges, hotels storefronts along street & waterfront faces
  const resortShops = [2, 0, 5, 1]; // HOTEL, COFFEE, LOUNGE, MARKET
  const awningColor = pick(rng, AWNING_PALETTE);
  for (let i = 0; i < streetFaces.length; i++) {
    const face = streetFaces[i];
    const span = face === 'N' || face === 'S' ? width - 0.5 : depth - 0.5;
    if (span < 4.2) continue;
    const fx = face === 'E' ? maxX - 0.02 : face === 'W' ? minX + 0.02 : cx;
    const fz = face === 'S' ? maxZ - 0.02 : face === 'N' ? minZ + 0.02 : cz;

    plan.storefronts.push({
      face,
      x: fx,
      z: fz,
      y0: minY,
      y1: groundTopY - 0.04,
      span,
      startCatalogIndex: resortShops[(i + Math.floor(rng() * 4)) % resortShops.length],
      seedStep: 1,
    });

    addFaceAwnings(plan, face, fx, fz, span, minY + Math.min(3.32, groundH - 0.52), awningColor);
  }

  // --- Upper Coastal Art-Deco Body + Horizontal Eyebrow Sun-Visors ---
  const upperW = width * 0.96;
  const upperD = depth * 0.96;
  const upperY0 = groundTopY + 0.32;
  const upperY1 = Math.max(upperY0 + 3.5, minY + totalH);
  const parapetH = 0.95;

  plan.tierWalls.push({
    bucket: 'coastalDeco',
    cx,
    y0: upperY0,
    y1: upperY1,
    cz,
    width: upperW,
    depth: upperD,
    tint: mainTint,
    hasParapetRoof: true,
    parapetHeight: parapetH,
    parapetThickness: 0.45,
    parapetTint: trimTint,
    corniceHeight: 0.4,
    corniceOverhang: 0.42,
  });

  // Iconic Miami Art-Deco horizontal "eyebrow" sun-visor ledges between floors
  const floorPitch = 3.3;
  for (let fy = upperY0 + floorPitch; fy < upperY1 - parapetH - 0.8; fy += floorPitch) {
    plan.stoneBoxes.push({
      cx,
      cy: fy,
      cz,
      width: upperW + 0.56,
      height: 0.22,
      depth: upperD + 0.56,
      tint: trimTint,
    });
  }

  // Iconic Art-Deco stepped vertical crown fin & vertical neon accent on Waterfront Hotels!
  const finFace: FaceDir = isWaterfront ? 'S' : streetFaces[0];
  const finH = upperY1 - upperY0 + 1.45;
  const finCy = upperY0 + finH * 0.5;
  if (finFace === 'S' || finFace === 'N') {
    const sign = finFace === 'S' ? 1 : -1;
    const fz = cz + sign * (upperD * 0.5 + 0.14);
    plan.stoneBoxes.push({
      cx,
      cy: finCy,
      cz: fz,
      width: 1.35,
      height: finH,
      depth: 0.36,
      tint: trimTint,
    });
    if (isWaterfront) {
      const neonCol = pick(rng, NEON_PALETTE);
      plan.neonStrips.push({
        cx,
        cy: finCy + 0.2,
        cz: fz + sign * 0.22,
        width: 0.22,
        height: finH - 0.7,
        depth: 0.12,
        color: neonCol,
      });
    }
  } else {
    const sign = finFace === 'E' ? 1 : -1;
    const fx = cx + sign * (upperW * 0.5 + 0.14);
    plan.stoneBoxes.push({
      cx: fx,
      cy: finCy,
      cz,
      width: 0.36,
      height: finH,
      depth: 1.35,
      tint: trimTint,
    });
    if (isWaterfront) {
      const neonCol = pick(rng, NEON_PALETTE);
      plan.neonStrips.push({
        cx: fx + sign * 0.22,
        cy: finCy + 0.2,
        cz,
        width: 0.12,
        height: finH - 0.7,
        depth: 0.22,
        color: neonCol,
      });
    }
  }

  // Panoramic resort balconies (strictly y >= 4.5m, flanking the center Art-Deco fin)
  for (let fi = 0; fi < Math.min(2, streetFaces.length); fi++) {
    addFaceBalconies(
      plan,
      streetFaces[fi],
      cx,
      cz,
      upperW,
      upperD,
      upperY0,
      upperY1 - parapetH - 0.8,
      floorPitch,
      trimTint,
      rng,
      streetFaces[fi] === finFace // avoid clipping central vertical fin!
    );
  }

  // Clean resort rooftop HVAC & stairwell bulkhead
  const roofDeckY = upperY1 - parapetH + 0.12;
  const usableW = Math.max(2.5, upperW - 2.4);
  const usableD = Math.max(2.5, upperD - 2.4);
  plan.roofHvac.push({
    x: cx + usableW * 0.2,
    y: roofDeckY,
    z: cz - usableD * 0.18,
    rotY: 0,
    sx: 0.85,
    sy: 0.8,
    sz: 0.85,
  });
  if (totalH > 11.5) {
    plan.roofBulkheads.push({
      x: cx - usableW * 0.18,
      y: roofDeckY,
      z: cz - usableD * 0.16,
      rotY: Math.PI * 0.5,
      sx: 0.9,
      sy: 0.9,
      sz: 0.9,
    });
  }
}

/**
 * Places striped/solid storefront fabric awnings along a street-facing wall at y ~ 3.25m
 * (above head height, projecting 1.05m from wall — strictly clear of sidewalks & roads).
 */
function addFaceAwnings(
  plan: BuildingArchitecturePlan,
  face: FaceDir,
  faceX: number,
  faceZ: number,
  span: number,
  awningY: number,
  color: RGBTuple
): void {
  const bayWidth = 4.5;
  const count = Math.max(1, Math.min(4, Math.floor(span / bayWidth)));
  const totalOccupied = count * bayWidth;
  const startOff = -totalOccupied * 0.5 + bayWidth * 0.5;
  const projHalf = 0.52; // 1.04m total projection from wall

  for (let i = 0; i < count; i++) {
    const along = startOff + i * bayWidth;
    if (face === 'S') {
      plan.awnings.push({
        x: faceX + along,
        y: awningY,
        z: faceZ + projHalf,
        rotY: 0,
        sx: bayWidth * 0.82,
        sy: 0.68,
        sz: 1.04,
        color,
      });
    } else if (face === 'N') {
      plan.awnings.push({
        x: faceX + along,
        y: awningY,
        z: faceZ - projHalf,
        rotY: Math.PI,
        sx: bayWidth * 0.82,
        sy: 0.68,
        sz: 1.04,
        color,
      });
    } else if (face === 'E') {
      plan.awnings.push({
        x: faceX + projHalf,
        y: awningY,
        z: faceZ + along,
        rotY: Math.PI * 0.5,
        sx: bayWidth * 0.82,
        sy: 0.68,
        sz: 1.04,
        color,
      });
    } else {
      plan.awnings.push({
        x: faceX - projHalf,
        y: awningY,
        z: faceZ + along,
        rotY: -Math.PI * 0.5,
        sx: bayWidth * 0.82,
        sy: 0.68,
        sz: 1.04,
        color,
      });
    }
  }
}

/**
 * Places rhythmic rows of 3D projecting balconies (strictly y >= 4.5m, projection ~1.05m)
 * aligned to the facade window bays.
 */
function addFaceBalconies(
  plan: BuildingArchitecturePlan,
  face: FaceDir,
  cx: number,
  cz: number,
  w: number,
  d: number,
  yStart: number,
  yEnd: number,
  floorPitch: number,
  slabTint: RGBTuple,
  rng: () => number,
  skipCenter = false
): void {
  const span = face === 'N' || face === 'S' ? w : d;
  if (span < 6.5) return;

  const bayPitch = 3.4;
  const maxCols = Math.min(4, Math.floor((span - 2.0) / bayPitch));
  if (maxCols < 1) return;

  const firstFloorY = Math.max(4.65, yStart + 0.18);
  const patternAlt = rng() < 0.35;

  for (let y = firstFloorY; y <= yEnd - 1.2; y += floorPitch) {
    for (let c = 0; c < maxCols; c++) {
      const frac = maxCols === 1 ? 0.5 : c / (maxCols - 1);
      const along = (frac - 0.5) * (span - 3.6);
      if (skipCenter && Math.abs(along) < 1.9) continue;
      if (patternAlt && (c + Math.round(y)) % 2 === 1 && maxCols >= 3) continue;

      const projOut = 0.52; // 1.05m deep balcony centered 0.52m outside wall face
      let bx = cx;
      let bz = cz;
      let rotY = 0;

      if (face === 'S') {
        bx = cx + along;
        bz = cz + d * 0.5 + projOut;
        rotY = 0;
      } else if (face === 'N') {
        bx = cx + along;
        bz = cz - d * 0.5 - projOut;
        rotY = Math.PI;
      } else if (face === 'E') {
        bx = cx + w * 0.5 + projOut;
        bz = cz + along;
        rotY = Math.PI * 0.5;
      } else {
        bx = cx - w * 0.5 - projOut;
        bz = cz + along;
        rotY = -Math.PI * 0.5;
      }

      plan.balconies.push({
        x: bx,
        y,
        z: bz,
        rotY,
        sx: 2.55,
        sy: 1.0,
        sz: 1.05,
        color: slabTint,
      });
    }
  }
}

/**
 * Places compact exterior AC condenser units next to upper-floor windows (strictly y >= 4.6m).
 */
function addFaceAcUnits(
  plan: BuildingArchitecturePlan,
  face: FaceDir,
  cx: number,
  cz: number,
  w: number,
  d: number,
  yStart: number,
  yEnd: number,
  floorPitch: number,
  rng: () => number
): void {
  const span = face === 'N' || face === 'S' ? w : d;
  if (span < 5.0) return;

  const firstY = Math.max(4.85, yStart + 0.55);
  const cols = Math.max(1, Math.min(3, Math.floor((span - 2.2) / 4.2)));

  for (let y = firstY; y <= yEnd - 0.8; y += floorPitch) {
    for (let c = 0; c < cols; c++) {
      if (rng() > 0.52) continue;
      const frac = cols === 1 ? 0.5 : c / (cols - 1);
      const along = (frac - 0.5) * (span - 3.0) + (rng() - 0.5) * 0.6;
      const out = 0.24;

      let ax = cx;
      let az = cz;
      let rotY = 0;
      if (face === 'S') {
        ax = cx + along;
        az = cz + d * 0.5 + out;
        rotY = 0;
      } else if (face === 'N') {
        ax = cx + along;
        az = cz - d * 0.5 - out;
        rotY = Math.PI;
      } else if (face === 'E') {
        ax = cx + w * 0.5 + out;
        az = cz + along;
        rotY = Math.PI * 0.5;
      } else {
        ax = cx - w * 0.5 - out;
        az = cz + along;
        rotY = -Math.PI * 0.5;
      }

      plan.acUnits.push({
        x: ax,
        y,
        z: az,
        rotY,
        sx: 1.0,
        sy: 1.0,
        sz: 1.0,
      });
    }
  }
}
