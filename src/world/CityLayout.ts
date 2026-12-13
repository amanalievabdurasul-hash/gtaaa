/**
 * Deterministic 2D/3D city layout generator (~1000x1000m, 12x12 blocks)
 * with 5 distinct GTA-style zones: Downtown, Residential, Park, Waterfront, and Ring Highway.
 * Exports clean cityData (intersections, roadSegments, sidewalks, building AABBs)
 * ready for Step 4/5 vehicle physics, collision detection, and traffic graphs.
 */

export type CityZone = 'downtown' | 'residential' | 'park' | 'waterfront';

export const DEFAULT_CITY_SEED = 202604;

// Strict vertical layering constants to eliminate mobile GPU Z-fighting
export const CITY_ELEVATIONS = {
  water: -0.45,
  ground: -0.05,
  road: 0.0,
  markings: 0.02,
  sidewalk: 0.18,
  buildingBase: 0.18,
  parkGrass: 0.2,
  parkPath: 0.22,
} as const;

export const CITY_METRICS = {
  cols: 12,
  rows: 12,
  blockSpan: 64, // curb-to-curb block dimension (m)
  roadWidth: 14, // standard 2-lane + shoulder street (m)
  highwayWidth: 20, // 4-lane perimeter ring highway (m)
  sidewalkWidth: 3, // raised sidewalk around every urban block (m)
  buildingSetback: 2.5, // extra setback inside sidewalk so buildings never touch roads (m)
} as const;

export interface AABB2D {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

export interface AABB3D extends AABB2D {
  minY: number;
  maxY: number;
}

export interface RoadIntersection {
  id: string;
  col: number;
  row: number;
  x: number;
  z: number;
  roadWidthX: number; // width of EW road passing through
  roadWidthZ: number; // width of NS road passing through
  isHighway: boolean;
  connectedSegmentIds: string[];
}

export interface RoadSegment {
  id: string;
  fromIntersectionId: string;
  toIntersectionId: string;
  startX: number;
  startZ: number;
  endX: number;
  endZ: number;
  length: number;
  width: number;
  direction: 'NS' | 'EW';
  isHighway: boolean;
  lanes: number;
}

export interface SidewalkData extends AABB2D {
  id: string;
  col: number;
  row: number;
  zone: CityZone;
  sidewalkWidth: number;
  elevation: number;
}

export type BuildingMaterialKey =
  | 'downtownGlass'
  | 'downtownLimestone'
  | 'downtownCharcoal'
  | 'downtownWarm'
  | 'residentialSand'
  | 'residentialCream'
  | 'residentialTerracotta'
  | 'residentialSlate'
  | 'accentDark'
  | 'accentRoof'
  | 'windowBand';

export interface BuildingPartSpec {
  x: number; // world center X
  y: number; // world center Y
  z: number; // world center Z
  width: number;
  height: number;
  depth: number;
  material: BuildingMaterialKey;
}

export interface BuildingData {
  id: string;
  blockCol: number;
  blockRow: number;
  zone: 'downtown' | 'residential';
  height: number;
  aabb: AABB3D;
  parts: BuildingPartSpec[];
}

export interface CityBlock {
  col: number;
  row: number;
  zone: CityZone;
  bounds: AABB2D; // outer curb footprint
  buildableBounds: AABB2D; // safely inset inside sidewalk + setback
}

export interface TreePlacement {
  x: number;
  y: number;
  z: number;
  scale: number;
  rotationY: number;
  kind: 'park' | 'palm';
}

export interface ParkFeatures {
  grassPads: AABB2D[];
  walkways: AABB2D[];
  pond: AABB2D;
  trees: TreePlacement[];
}

export interface WaterfrontFeatures {
  promenade: AABB2D;
  beachSand: AABB2D;
  ocean: AABB2D;
  piers: AABB2D[];
  pavilions: BuildingPartSpec[];
  palms: TreePlacement[];
}

export interface CityData {
  seed: number;
  bounds: AABB2D & { width: number; depth: number };
  elevations: typeof CITY_ELEVATIONS;
  grid: {
    cols: number;
    rows: number;
    xLines: number[];
    zLines: number[];
    blocks: CityBlock[];
  };
  intersections: RoadIntersection[];
  roadSegments: RoadSegment[];
  sidewalks: SidewalkData[];
  buildings: BuildingData[];
  park: ParkFeatures;
  waterfront: WaterfrontFeatures;
}

/**
 * Deterministic Mulberry32 PRNG so the same seed always yields the exact same city.
 */
function createSeededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randRange(rng: () => number, min: number, max: number): number {
  return min + rng() * (max - min);
}

function pick<T>(rng: () => number, list: readonly T[]): T {
  return list[Math.floor(rng() * list.length) % list.length];
}

/**
 * Determines which of the 4 interior block zones a (col, row) block belongs to.
 * - Row 11 (southern edge) is the Waterfront Beach & Promenade overlooking the Ocean Bay.
 * - Cols 4..7, Rows 4..7 form the central Downtown skyscraper district.
 * - Cols 2..3, Rows 5..6 form the 4-block Central Park right next to Downtown.
 * - Remaining urban blocks form the surrounding Residential neighborhoods.
 */
export function classifyBlockZone(col: number, row: number): CityZone {
  if (row === CITY_METRICS.rows - 1) {
    return 'waterfront';
  }
  if (col >= 4 && col <= 7 && row >= 4 && row <= 7) {
    return 'downtown';
  }
  if (col >= 2 && col <= 3 && row >= 5 && row <= 6) {
    return 'park';
  }
  return 'residential';
}

/**
 * Computes road centerline coordinates along an axis given road widths and block span.
 */
function buildAxisRoadLines(roadWidths: number[], blockSpan: number): number[] {
  const centers: number[] = [];
  let cursor = 0;
  for (let i = 0; i < roadWidths.length; i++) {
    const half = roadWidths[i] / 2;
    if (i === 0) {
      centers.push(half);
      cursor = roadWidths[i];
    } else {
      cursor += blockSpan;
      centers.push(cursor + half);
      cursor += roadWidths[i];
    }
  }
  // Center the grid around 0
  const totalSpan = cursor;
  const offset = totalSpan / 2;
  return centers.map((c) => Number((c - offset).toFixed(3)));
}

function buildDowntownBuilding(
  rng: () => number,
  id: string,
  col: number,
  row: number,
  minX: number,
  maxX: number,
  minZ: number,
  maxZ: number
): BuildingData {
  const width = maxX - minX;
  const depth = maxZ - minZ;
  const cx = (minX + maxX) / 2;
  const cz = (minZ + maxZ) / 2;

  // Taller skyscrapers nearer the very center of Downtown (col 5..6, row 5..6)
  const distFromCore = Math.hypot(col - 5.5, row - 5.5);
  const coreBoost = distFromCore < 1.3 ? 18 : distFromCore < 2.2 ? 8 : 0;
  const totalHeight = Number(
    Math.min(90, randRange(rng, 36, 74) + coreBoost).toFixed(2)
  );

  const primaryMat = pick(rng, [
    'downtownGlass',
    'downtownLimestone',
    'downtownCharcoal',
    'downtownWarm',
  ] as const);

  const baseY = CITY_ELEVATIONS.buildingBase;
  const parts: BuildingPartSpec[] = [];

  // 1. Podium / lobby base
  const podiumH = Math.min(7.5, totalHeight * 0.14);
  parts.push({
    x: cx,
    y: baseY + podiumH / 2,
    z: cz,
    width,
    height: podiumH,
    depth,
    material: 'accentDark',
  });

  // 2. Main tower shaft (slightly inset from podium)
  const shaftW = width * 0.92;
  const shaftD = depth * 0.92;
  const silhouetteRoll = rng();

  if (silhouetteRoll < 0.45) {
    // Stepped tiered skyscraper with crown & spire
    const lowerH = (totalHeight - podiumH) * 0.62;
    const upperH = (totalHeight - podiumH) * 0.28;
    const crownH = (totalHeight - podiumH) * 0.1;

    const lowerCenterY = baseY + podiumH + lowerH / 2;
    parts.push({
      x: cx,
      y: lowerCenterY,
      z: cz,
      width: shaftW,
      height: lowerH,
      depth: shaftD,
      material: primaryMat,
    });

    // Recessed window / mechanical band
    parts.push({
      x: cx,
      y: baseY + podiumH + lowerH * 0.55,
      z: cz,
      width: shaftW + 0.24,
      height: 1.8,
      depth: shaftD + 0.24,
      material: 'windowBand',
    });

    const upperW = shaftW * 0.76;
    const upperD = shaftD * 0.76;
    const upperBaseY = baseY + podiumH + lowerH;
    parts.push({
      x: cx,
      y: upperBaseY + upperH / 2,
      z: cz,
      width: upperW,
      height: upperH,
      depth: upperD,
      material: primaryMat,
    });

    const crownBaseY = upperBaseY + upperH;
    parts.push({
      x: cx,
      y: crownBaseY + crownH / 2,
      z: cz,
      width: upperW * 0.68,
      height: crownH,
      depth: upperD * 0.68,
      material: 'accentDark',
    });

    // Architectural spire on tallest towers
    if (totalHeight >= 60) {
      const spireH = randRange(rng, 7, 13);
      parts.push({
        x: cx,
        y: crownBaseY + crownH + spireH / 2,
        z: cz,
        width: 0.75,
        height: spireH,
        depth: 0.75,
        material: 'accentDark',
      });
    }
  } else if (silhouetteRoll < 0.8) {
    // Twin-stepped modern office slab
    const mainH = (totalHeight - podiumH) * 0.84;
    const topH = (totalHeight - podiumH) * 0.16;

    parts.push({
      x: cx,
      y: baseY + podiumH + mainH / 2,
      z: cz,
      width: shaftW,
      height: mainH,
      depth: shaftD,
      material: primaryMat,
    });

    // Two crisp horizontal facade bands
    parts.push({
      x: cx,
      y: baseY + podiumH + mainH * 0.35,
      z: cz,
      width: shaftW + 0.22,
      height: 1.6,
      depth: shaftD + 0.22,
      material: 'windowBand',
    });
    parts.push({
      x: cx,
      y: baseY + podiumH + mainH * 0.72,
      z: cz,
      width: shaftW + 0.22,
      height: 1.6,
      depth: shaftD + 0.22,
      material: 'windowBand',
    });

    // Asymmetric penthouse crown
    const topBaseY = baseY + podiumH + mainH;
    parts.push({
      x: cx + shaftW * 0.08,
      y: topBaseY + topH / 2,
      z: cz - shaftD * 0.08,
      width: shaftW * 0.64,
      height: topH,
      depth: shaftD * 0.64,
      material: 'accentRoof',
    });
  } else {
    // Sleek monolithic glass tower with chamfered cap
    const shaftH = totalHeight - podiumH - 2.4;
    parts.push({
      x: cx,
      y: baseY + podiumH + shaftH / 2,
      z: cz,
      width: shaftW,
      height: shaftH,
      depth: shaftD,
      material: primaryMat,
    });
    parts.push({
      x: cx,
      y: baseY + podiumH + shaftH + 1.2,
      z: cz,
      width: shaftW * 0.86,
      height: 2.4,
      depth: shaftD * 0.86,
      material: 'windowBand',
    });
  }

  return {
    id,
    blockCol: col,
    blockRow: row,
    zone: 'downtown',
    height: totalHeight,
    aabb: {
      minX,
      maxX,
      minZ,
      maxZ,
      minY: baseY,
      maxY: baseY + totalHeight,
    },
    parts,
  };
}

function buildResidentialBuilding(
  rng: () => number,
  id: string,
  col: number,
  row: number,
  minX: number,
  maxX: number,
  minZ: number,
  maxZ: number
): BuildingData {
  const width = maxX - minX;
  const depth = maxZ - minZ;
  const cx = (minX + maxX) / 2;
  const cz = (minZ + maxZ) / 2;

  const totalHeight = Number(randRange(rng, 8.5, 21.5).toFixed(2));
  const primaryMat = pick(rng, [
    'residentialSand',
    'residentialCream',
    'residentialTerracotta',
    'residentialSlate',
  ] as const);

  const baseY = CITY_ELEVATIONS.buildingBase;
  const parts: BuildingPartSpec[] = [];

  // Subtle foundation plinth
  const plinthH = 1.4;
  parts.push({
    x: cx,
    y: baseY + plinthH / 2,
    z: cz,
    width,
    height: plinthH,
    depth,
    material: 'accentRoof',
  });

  // Main residential body
  const bodyH = totalHeight - plinthH - 0.8;
  parts.push({
    x: cx,
    y: baseY + plinthH + bodyH / 2,
    z: cz,
    width: width * 0.96,
    height: bodyH,
    depth: depth * 0.96,
    material: primaryMat,
  });

  // Roof cornice / parapet cap
  parts.push({
    x: cx,
    y: baseY + plinthH + bodyH + 0.4,
    z: cz,
    width: width * 1.0,
    height: 0.8,
    depth: depth * 1.0,
    material: 'accentRoof',
  });

  // Occasional rooftop stairwell / terrace box on mid-rise apartments
  if (totalHeight > 14) {
    parts.push({
      x: cx - width * 0.14,
      y: baseY + totalHeight + 1.0,
      z: cz + depth * 0.12,
      width: Math.min(5.5, width * 0.32),
      height: 2.0,
      depth: Math.min(4.8, depth * 0.32),
      material: 'accentDark',
    });
  }

  return {
    id,
    blockCol: col,
    blockRow: row,
    zone: 'residential',
    height: totalHeight,
    aabb: {
      minX,
      maxX,
      minZ,
      maxZ,
      minY: baseY,
      maxY: baseY + totalHeight,
    },
    parts,
  };
}

/**
 * Generates the complete deterministic city layout and spatial metadata.
 */
export function generateCityLayout(seed = DEFAULT_CITY_SEED): CityData {
  const rng = createSeededRandom(seed);
  const { cols, rows, blockSpan, roadWidth, highwayWidth, sidewalkWidth, buildingSetback } =
    CITY_METRICS;

  // 13 N-S road centerlines (0 and 12 are the West & East 20m Ring Highway legs)
  const nsRoadWidths: number[] = [];
  for (let c = 0; c <= cols; c++) {
    nsRoadWidths.push(c === 0 || c === cols ? highwayWidth : roadWidth);
  }

  // 13 E-W road centerlines:
  // rowLine 0 = North 20m Ring Highway leg
  // rowLine 11 = South 20m Coastal Ring Highway leg (separating city from row 11 Waterfront Beach)
  // rowLine 12 = southern boundary of Waterfront strip (no asphalt road — open beach/shoreline!)
  const ewRoadWidths: number[] = [];
  for (let r = 0; r <= rows; r++) {
    if (r === 0 || r === rows - 1) {
      ewRoadWidths.push(highwayWidth);
    } else if (r === rows) {
      ewRoadWidths.push(0);
    } else {
      ewRoadWidths.push(roadWidth);
    }
  }

  const xLines = buildAxisRoadLines(nsRoadWidths, blockSpan);
  const zLines = buildAxisRoadLines(ewRoadWidths, blockSpan);

  // Playable city paved bounds (outer edge of West/East highways, North highway to South beach)
  const cityMinX = Number((xLines[0] - highwayWidth / 2).toFixed(3));
  const cityMaxX = Number((xLines[cols] + highwayWidth / 2).toFixed(3));
  const cityMinZ = Number((zLines[0] - highwayWidth / 2).toFixed(3));
  const cityMaxZ = Number(zLines[rows].toFixed(3));

  // 1. Intersections & Road Segments (rows 0..11 form the complete closed urban + ring highway graph)
  const intersections: RoadIntersection[] = [];
  const intersectionMap = new Map<string, RoadIntersection>();
  const roadSegments: RoadSegment[] = [];

  const maxRoadRow = rows - 1; // rowLine 11 is the South Coastal Highway

  for (let r = 0; r <= maxRoadRow; r++) {
    for (let c = 0; c <= cols; c++) {
      const id = `int_${c}_${r}`;
      const isHighway = c === 0 || c === cols || r === 0 || r === maxRoadRow;
      const intersection: RoadIntersection = {
        id,
        col: c,
        row: r,
        x: xLines[c],
        z: zLines[r],
        roadWidthX: ewRoadWidths[r],
        roadWidthZ: nsRoadWidths[c],
        isHighway,
        connectedSegmentIds: [],
      };
      intersections.push(intersection);
      intersectionMap.set(id, intersection);
    }
  }

  // Horizontal (EW) road segments
  for (let r = 0; r <= maxRoadRow; r++) {
    const width = ewRoadWidths[r];
    const isHighway = r === 0 || r === maxRoadRow;
    for (let c = 0; c < cols; c++) {
      const fromId = `int_${c}_${r}`;
      const toId = `int_${c + 1}_${r}`;
      const segId = `seg_ew_${c}_${r}`;
      const startX = xLines[c];
      const endX = xLines[c + 1];
      const z = zLines[r];

      roadSegments.push({
        id: segId,
        fromIntersectionId: fromId,
        toIntersectionId: toId,
        startX,
        startZ: z,
        endX,
        endZ: z,
        length: Number(Math.abs(endX - startX).toFixed(3)),
        width,
        direction: 'EW',
        isHighway,
        lanes: isHighway ? 4 : 2,
      });

      intersectionMap.get(fromId)!.connectedSegmentIds.push(segId);
      intersectionMap.get(toId)!.connectedSegmentIds.push(segId);
    }
  }

  // Vertical (NS) road segments
  for (let c = 0; c <= cols; c++) {
    const width = nsRoadWidths[c];
    const isHighway = c === 0 || c === cols;
    for (let r = 0; r < maxRoadRow; r++) {
      const fromId = `int_${c}_${r}`;
      const toId = `int_${c}_${r + 1}`;
      const segId = `seg_ns_${c}_${r}`;
      const x = xLines[c];
      const startZ = zLines[r];
      const endZ = zLines[r + 1];

      roadSegments.push({
        id: segId,
        fromIntersectionId: fromId,
        toIntersectionId: toId,
        startX: x,
        startZ,
        endX: x,
        endZ,
        length: Number(Math.abs(endZ - startZ).toFixed(3)),
        width,
        direction: 'NS',
        isHighway,
        lanes: isHighway ? 4 : 2,
      });

      intersectionMap.get(fromId)!.connectedSegmentIds.push(segId);
      intersectionMap.get(toId)!.connectedSegmentIds.push(segId);
    }
  }

  // 2. City Blocks, Sidewalks, Buildings, Park & Waterfront features
  const blocks: CityBlock[] = [];
  const sidewalks: SidewalkData[] = [];
  const buildings: BuildingData[] = [];
  const parkGrassPads: AABB2D[] = [];
  const parkWalkways: AABB2D[] = [];
  const parkTrees: TreePlacement[] = [];

  const totalInset = sidewalkWidth + buildingSetback;
  let buildingCounter = 0;

  let parkMinX = Infinity;
  let parkMaxX = -Infinity;
  let parkMinZ = Infinity;
  let parkMaxZ = -Infinity;

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const zone = classifyBlockZone(c, r);

      const minX = Number((xLines[c] + nsRoadWidths[c] / 2).toFixed(3));
      const maxX = Number((xLines[c + 1] - nsRoadWidths[c + 1] / 2).toFixed(3));
      const minZ = Number((zLines[r] + ewRoadWidths[r] / 2).toFixed(3));
      const maxZ = Number((zLines[r + 1] - ewRoadWidths[r + 1] / 2).toFixed(3));

      const bounds: AABB2D = { minX, maxX, minZ, maxZ };
      const buildableBounds: AABB2D = {
        minX: Number((minX + totalInset).toFixed(3)),
        maxX: Number((maxX - totalInset).toFixed(3)),
        minZ: Number((minZ + totalInset).toFixed(3)),
        maxZ: Number((maxZ - totalInset).toFixed(3)),
      };

      blocks.push({ col: c, row: r, zone, bounds, buildableBounds });

      if (zone === 'waterfront') {
        // Row 11 is handled as a continuous oceanfront promenade + beach strip below
        continue;
      }

      // Urban block raised sidewalk platform (y = 0.18)
      sidewalks.push({
        id: `sw_${c}_${r}`,
        col: c,
        row: r,
        zone,
        minX,
        maxX,
        minZ,
        maxZ,
        sidewalkWidth,
        elevation: CITY_ELEVATIONS.sidewalk,
      });

      if (zone === 'park') {
        parkMinX = Math.min(parkMinX, minX);
        parkMaxX = Math.max(parkMaxX, maxX);
        parkMinZ = Math.min(parkMinZ, minZ);
        parkMaxZ = Math.max(parkMaxZ, maxZ);

        // Lush green grass lawn inset by 3m sidewalk curb
        const grassBounds: AABB2D = {
          minX: minX + sidewalkWidth,
          maxX: maxX - sidewalkWidth,
          minZ: minZ + sidewalkWidth,
          maxZ: maxZ - sidewalkWidth,
        };
        parkGrassPads.push(grassBounds);

        // Crisp cross pedestrian footpaths across each park quadrant
        const midX = (grassBounds.minX + grassBounds.maxX) / 2;
        const midZ = (grassBounds.minZ + grassBounds.maxZ) / 2;
        parkWalkways.push(
          {
            minX: grassBounds.minX,
            maxX: grassBounds.maxX,
            minZ: midZ - 2.1,
            maxZ: midZ + 2.1,
          },
          {
            minX: midX - 2.1,
            maxX: midX + 2.1,
            minZ: grassBounds.minZ,
            maxZ: grassBounds.maxZ,
          }
        );

        // Cluster stylized park trees cleanly inside the 4 quadrant lawns (avoiding paths & pond)
        const isPondBlock = c === 2 && r === 5;
        const subOffsets = [
          [-14, -14],
          [14, -14],
          [-14, 14],
          [14, 14],
        ];
        for (const [ox, oz] of subOffsets) {
          if (isPondBlock && ox > 0 && oz > 0) continue; // keep pond clear
          const count = isPondBlock ? 2 : 3;
          for (let t = 0; t < count; t++) {
            const tx = midX + ox + randRange(rng, -7, 7);
            const tz = midZ + oz + randRange(rng, -7, 7);
            // Keep clear of walkways
            if (Math.abs(tx - midX) < 4.5 || Math.abs(tz - midZ) < 4.5) continue;
            parkTrees.push({
              x: Number(tx.toFixed(2)),
              y: CITY_ELEVATIONS.parkGrass,
              z: Number(tz.toFixed(2)),
              scale: Number(randRange(rng, 0.85, 1.35).toFixed(2)),
              rotationY: Number(randRange(rng, 0, Math.PI * 2).toFixed(2)),
              kind: 'park',
            });
          }
        }
        continue;
      }

      if (zone === 'downtown') {
        // Subdivide each 53m x 53m buildable downtown lot into 2x2 skyscraper footprints (with alley gap)
        const alleyGap = 4.5;
        const innerW = buildableBounds.maxX - buildableBounds.minX;
        const innerD = buildableBounds.maxZ - buildableBounds.minZ;
        const subW = (innerW - alleyGap) / 2;
        const subD = (innerD - alleyGap) / 2;

        // Occasional central landmark mega-tower occupying a 2x1 parcel
        const makeLandmark = (c === 5 && r === 5) || (c === 6 && r === 6);
        if (makeLandmark) {
          buildings.push(
            buildDowntownBuilding(
              rng,
              `bld_${++buildingCounter}`,
              c,
              r,
              buildableBounds.minX + 3,
              buildableBounds.maxX - 3,
              buildableBounds.minZ + 3,
              buildableBounds.maxZ - 3
            )
          );
        } else {
          for (let sx = 0; sx < 2; sx++) {
            for (let sz = 0; sz < 2; sz++) {
              const pad = randRange(rng, 0.5, 2.2);
              const bMinX = Number(
                (buildableBounds.minX + sx * (subW + alleyGap) + pad).toFixed(2)
              );
              const bMaxX = Number(
                (buildableBounds.minX + sx * (subW + alleyGap) + subW - pad).toFixed(2)
              );
              const bMinZ = Number(
                (buildableBounds.minZ + sz * (subD + alleyGap) + pad).toFixed(2)
              );
              const bMaxZ = Number(
                (buildableBounds.minZ + sz * (subD + alleyGap) + subD - pad).toFixed(2)
              );

              buildings.push(
                buildDowntownBuilding(
                  rng,
                  `bld_${++buildingCounter}`,
                  c,
                  r,
                  bMinX,
                  bMaxX,
                  bMinZ,
                  bMaxZ
                )
              );
            }
          }
        }
      } else if (zone === 'residential') {
        // Cozy residential block: perimeter buildings framing an open green courtyard in the center
        const innerW = buildableBounds.maxX - buildableBounds.minX;
        const innerD = buildableBounds.maxZ - buildableBounds.minZ;
        const gap = 5.5;
        const cellW = (innerW - gap) / 2;
        const cellD = (innerD - gap) / 2;

        // Subtle green courtyard lawn pad in the middle of each residential block
        parkGrassPads.push({
          minX: Number((buildableBounds.minX + innerW * 0.28).toFixed(2)),
          maxX: Number((buildableBounds.maxX - innerW * 0.28).toFixed(2)),
          minZ: Number((buildableBounds.minZ + innerD * 0.28).toFixed(2)),
          maxZ: Number((buildableBounds.maxZ - innerD * 0.28).toFixed(2)),
        });

        // 1–2 cozy courtyard trees per residential block
        const midX = (buildableBounds.minX + buildableBounds.maxX) / 2;
        const midZ = (buildableBounds.minZ + buildableBounds.maxZ) / 2;
        parkTrees.push({
          x: Number((midX + randRange(rng, -3, 3)).toFixed(2)),
          y: CITY_ELEVATIONS.parkGrass,
          z: Number((midZ + randRange(rng, -3, 3)).toFixed(2)),
          scale: Number(randRange(rng, 0.72, 1.05).toFixed(2)),
          rotationY: Number(randRange(rng, 0, Math.PI * 2).toFixed(2)),
          kind: 'park',
        });

        // Place 3–4 low/mid-rise buildings on the block corners (leaving an open yard gap)
        const skipCorner = Math.floor(rng() * 4);
        for (let sx = 0; sx < 2; sx++) {
          for (let sz = 0; sz < 2; sz++) {
            const cornerIdx = sx * 2 + sz;
            if (cornerIdx === skipCorner && rng() < 0.65) {
              continue; // open residential garden corner
            }

            const padX = randRange(rng, 1.2, 3.6);
            const padZ = randRange(rng, 1.2, 3.6);
            const bMinX = Number(
              (buildableBounds.minX + sx * (cellW + gap) + padX).toFixed(2)
            );
            const bMaxX = Number(
              (buildableBounds.minX + sx * (cellW + gap) + cellW - padX).toFixed(2)
            );
            const bMinZ = Number(
              (buildableBounds.minZ + sz * (cellD + gap) + padZ).toFixed(2)
            );
            const bMaxZ = Number(
              (buildableBounds.minZ + sz * (cellD + gap) + cellD - padZ).toFixed(2)
            );

            buildings.push(
              buildResidentialBuilding(
                rng,
                `bld_${++buildingCounter}`,
                c,
                r,
                bMinX,
                bMaxX,
                bMinZ,
                bMaxZ
              )
            );
          }
        }
      }
    }
  }

  // Central Park serene pond inside block (2, 5)
  const pondBlock = blocks.find((b) => b.col === 2 && b.row === 5)!;
  const pond: AABB2D = {
    minX: Number((pondBlock.bounds.minX + 34).toFixed(2)),
    maxX: Number((pondBlock.bounds.maxX - 7).toFixed(2)),
    minZ: Number((pondBlock.bounds.minZ + 34).toFixed(2)),
    maxZ: Number((pondBlock.bounds.maxZ - 7).toFixed(2)),
  };

  // 3. Waterfront: Continuous Coastal Promenade, Golden Beach, Piers & Ocean Bay
  const coastalRoadSouthEdge = Number((zLines[maxRoadRow] + highwayWidth / 2).toFixed(3));
  const promenadeDepth = 16;
  const beachDepth = 48;

  const promenade: AABB2D = {
    minX: cityMinX,
    maxX: cityMaxX,
    minZ: coastalRoadSouthEdge,
    maxZ: Number((coastalRoadSouthEdge + promenadeDepth).toFixed(3)),
  };

  // Register promenade as a sidewalk zone as well so pedestrian systems know about it
  sidewalks.push({
    id: 'sw_waterfront_promenade',
    col: 0,
    row: rows - 1,
    zone: 'waterfront',
    minX: promenade.minX,
    maxX: promenade.maxX,
    minZ: promenade.minZ,
    maxZ: promenade.maxZ,
    sidewalkWidth: promenadeDepth,
    elevation: CITY_ELEVATIONS.sidewalk,
  });

  const beachSand: AABB2D = {
    minX: cityMinX - 400,
    maxX: cityMaxX + 400,
    minZ: promenade.maxZ,
    maxZ: Number((promenade.maxZ + beachDepth).toFixed(3)),
  };

  const ocean: AABB2D = {
    minX: cityMinX - 900,
    maxX: cityMaxX + 900,
    minZ: Number((beachSand.maxZ - 6).toFixed(3)),
    maxZ: Number((beachSand.maxZ + 1100).toFixed(3)),
  };

  // Two scenic wooden piers stretching into the ocean bay
  const piers: AABB2D[] = [
    {
      minX: -195,
      maxX: -179,
      minZ: promenade.maxZ - 1,
      maxZ: beachSand.maxZ + 86,
    },
    {
      minX: 175,
      maxX: 191,
      minZ: promenade.maxZ - 1,
      maxZ: beachSand.maxZ + 96,
    },
  ];

  // Beachfront promenade lifeguard / café pavilions
  const pavilions: BuildingPartSpec[] = [];
  const pavilionXs = [-310, -90, 95, 315];
  for (const px of pavilionXs) {
    pavilions.push(
      {
        x: px,
        y: CITY_ELEVATIONS.sidewalk + 1.8,
        z: promenade.minZ + 8,
        width: 11,
        height: 3.6,
        depth: 6.5,
        material: 'residentialCream',
      },
      {
        x: px,
        y: CITY_ELEVATIONS.sidewalk + 3.9,
        z: promenade.minZ + 8,
        width: 13.4,
        height: 0.6,
        depth: 8.8,
        material: 'residentialTerracotta',
      }
    );
  }

  // Palm trees lining the coastal promenade
  const palms: TreePlacement[] = [];
  for (let px = cityMinX + 22; px <= cityMaxX - 22; px += 34) {
    // Keep clear of pavilions and piers
    if (pavilionXs.some((vx) => Math.abs(px - vx) < 12)) continue;
    palms.push({
      x: Number(px.toFixed(2)),
      y: CITY_ELEVATIONS.sidewalk,
      z: Number((promenade.maxZ - 3.2).toFixed(2)),
      scale: Number(randRange(rng, 0.9, 1.28).toFixed(2)),
      rotationY: Number(randRange(rng, 0, Math.PI * 2).toFixed(2)),
      kind: 'palm',
    });
  }

  return {
    seed,
    bounds: {
      minX: cityMinX,
      maxX: cityMaxX,
      minZ: cityMinZ,
      maxZ: cityMaxZ,
      width: Number((cityMaxX - cityMinX).toFixed(3)),
      depth: Number((cityMaxZ - cityMinZ).toFixed(3)),
    },
    elevations: CITY_ELEVATIONS,
    grid: {
      cols,
      rows,
      xLines,
      zLines,
      blocks,
    },
    intersections,
    roadSegments,
    sidewalks,
    buildings,
    park: {
      grassPads: parkGrassPads,
      walkways: parkWalkways,
      pond,
      trees: parkTrees,
    },
    waterfront: {
      promenade,
      beachSand,
      ocean,
      piers,
      pavilions,
      palms,
    },
  };
}
