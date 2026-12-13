import { AABB2D, CITY_ELEVATIONS, CityData } from './CityLayout';

/**
 * Pure deterministic layout and static AABB collider calculator for Step 9:
 * - Promenade concrete seawall & low parapet sections (with wide beach staircases & pier openings)
 * - Scenic wooden piers (access ramp, timber deck, pilings, railings, pier lantern posts)
 * - Disjoint ocean shoreline water-barrier segments (leaving open access onto the piers!)
 * - Exact pier deck elevation for CollisionWorld.getGroundHeight(x, z)
 */

export const PIER_DECK_ELEVATION = 1.68; // ~2.13m above WATER_LEVEL (-0.45m) for dramatic dives & launches
export const PIER_RAMP_LENGTH = 9.8; // smooth ~8.7 deg drivable timber ramp from 0.18m promenade
export const PARAPET_HEIGHT = 0.88;
export const PARAPET_THICKNESS = 0.54;

export interface Box3DSpec {
  id: string;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  minZ: number;
  maxZ: number;
}

export interface BeachStairSpec {
  minX: number;
  maxX: number;
  startZ: number; // promenade edge
  endZ: number; // beach sand landing
  steps: number;
}

export interface PierLanternSpec {
  x: number;
  y: number;
  z: number;
  rotationY: number;
}

export interface WaterfrontPierSpec {
  id: string;
  bounds: AABB2D; // full footprint from promenade edge into ocean
  rampStartZ: number;
  rampEndZ: number;
  deckStartZ: number;
  deckEndZ: number;
  deckElevation: number;
  railingColliders: Box3DSpec[];
  lanterns: PierLanternSpec[];
}

export interface WaterfrontLayoutData {
  parapetSegments: Box3DSpec[];
  beachStairs: BeachStairSpec[];
  piers: WaterfrontPierSpec[];
  shorelineBarrierSegments: AABB2D[]; // disjoint water barriers leaving pier crossings open
  pondRailings: Box3DSpec[];
}

/**
 * Subtracts sorted non-overlapping 1D openings [openMin, openMax] from [rangeMin, rangeMax].
 */
function subtractOpenings1D(
  rangeMin: number,
  rangeMax: number,
  openings: Array<{ min: number; max: number }>,
  minSegLen = 1.5
): Array<{ min: number; max: number }> {
  const sorted = [...openings].sort((a, b) => a.min - b.min);
  const segments: Array<{ min: number; max: number }> = [];
  let cursor = rangeMin;

  for (const op of sorted) {
    const clampedStart = Math.max(rangeMin, op.min);
    const clampedEnd = Math.min(rangeMax, op.max);
    if (clampedStart - cursor >= minSegLen) {
      segments.push({ min: cursor, max: clampedStart });
    }
    if (clampedEnd > cursor) {
      cursor = clampedEnd;
    }
  }

  if (rangeMax - cursor >= minSegLen) {
    segments.push({ min: cursor, max: rangeMax });
  }

  return segments;
}

export function generateWaterfrontLayout(cityData: CityData): WaterfrontLayoutData {
  const { promenade, beachSand, piers: rawPiers } = cityData.waterfront;
  const promenadeEdgeZ = promenade.maxZ;
  const parapetMinZ = promenadeEdgeZ - PARAPET_THICKNESS;
  const parapetMaxZ = promenadeEdgeZ;
  const parapetMinY = CITY_ELEVATIONS.sidewalk;
  const parapetMaxY = CITY_ELEVATIONS.sidewalk + PARAPET_HEIGHT;

  // 1. Wide beach access staircases symmetrically placed along the promenade (clear of piers)
  const stairHalfW = 3.6; // 7.2m wide scenic beachfront stairs
  const candidateStairXs = [-385, -265, -95, 0, 95, 275, 385];
  const beachStairs: BeachStairSpec[] = [];
  const parapetOpenings: Array<{ min: number; max: number }> = [];

  for (const pier of rawPiers) {
    parapetOpenings.push({ min: pier.minX - 0.5, max: pier.maxX + 0.5 });
  }

  for (const sx of candidateStairXs) {
    if (sx - stairHalfW < promenade.minX + 12 || sx + stairHalfW > promenade.maxX - 12) {
      continue;
    }
    const overlapsPier = rawPiers.some(
      (p) => sx + stairHalfW + 4 > p.minX && sx - stairHalfW - 4 < p.maxX
    );
    if (overlapsPier) continue;

    beachStairs.push({
      minX: Number((sx - stairHalfW).toFixed(2)),
      maxX: Number((sx + stairHalfW).toFixed(2)),
      startZ: promenadeEdgeZ,
      endZ: Number((promenadeEdgeZ + 2.6).toFixed(2)),
      steps: 4,
    });
    parapetOpenings.push({ min: sx - stairHalfW, max: sx + stairHalfW });
  }

  // 2. Concrete promenade parapet segments between stairs and piers
  const rawSegments = subtractOpenings1D(promenade.minX, promenade.maxX, parapetOpenings, 2.0);
  const parapetSegments: Box3DSpec[] = rawSegments.map((seg, idx) => ({
    id: `wf_parapet_${idx + 1}`,
    minX: Number(seg.min.toFixed(2)),
    maxX: Number(seg.max.toFixed(2)),
    minY: parapetMinY,
    maxY: parapetMaxY,
    minZ: Number(parapetMinZ.toFixed(2)),
    maxZ: Number(parapetMaxZ.toFixed(2)),
  }));

  // 3. Detailed wooden piers with timber access ramps, railing colliders, and lanterns
  const piers: WaterfrontPierSpec[] = rawPiers.map((raw, idx) => {
    const id = `wf_pier_${idx + 1}`;
    const rampStartZ = Number(promenadeEdgeZ.toFixed(2));
    const rampEndZ = Number((promenadeEdgeZ + PIER_RAMP_LENGTH).toFixed(2));
    const deckStartZ = rampEndZ;
    const deckEndZ = Number(raw.maxZ.toFixed(2));
    const railThick = 0.42;
    const railTopY = PIER_DECK_ELEVATION + 1.08;

    const railingColliders: Box3DSpec[] = [
      // West side railing collider
      {
        id: `${id}_rail_w`,
        minX: Number(raw.minX.toFixed(2)),
        maxX: Number((raw.minX + railThick).toFixed(2)),
        minY: CITY_ELEVATIONS.sidewalk,
        maxY: railTopY,
        minZ: rampStartZ,
        maxZ: deckEndZ,
      },
      // East side railing collider
      {
        id: `${id}_rail_e`,
        minX: Number((raw.maxX - railThick).toFixed(2)),
        maxX: Number(raw.maxX.toFixed(2)),
        minY: CITY_ELEVATIONS.sidewalk,
        maxY: railTopY,
        minZ: rampStartZ,
        maxZ: deckEndZ,
      },
      // South ocean-end west corner mooring stub (leaves wide ~12m open launch/dive edge into deep water!)
      {
        id: `${id}_rail_s`,
        minX: Number(raw.minX.toFixed(2)),
        maxX: Number(Math.min(raw.maxX - 2.0, raw.minX + 3.0).toFixed(2)),
        minY: PIER_DECK_ELEVATION,
        maxY: railTopY,
        minZ: Number((deckEndZ - railThick).toFixed(2)),
        maxZ: deckEndZ,
      },
    ];

    // Scenic pier lantern posts along both sides every 18m
    const lanterns: PierLanternSpec[] = [];
    for (let lz = deckStartZ + 8; lz <= deckEndZ - 6; lz += 18) {
      lanterns.push(
        {
          x: Number((raw.minX + 0.55).toFixed(2)),
          y: PIER_DECK_ELEVATION,
          z: Number(lz.toFixed(2)),
          rotationY: Math.PI / 2,
        },
        {
          x: Number((raw.maxX - 0.55).toFixed(2)),
          y: PIER_DECK_ELEVATION,
          z: Number(lz.toFixed(2)),
          rotationY: -Math.PI / 2,
        }
      );
    }

    return {
      id,
      bounds: {
        minX: raw.minX,
        maxX: raw.maxX,
        minZ: rampStartZ,
        maxZ: deckEndZ,
      },
      rampStartZ,
      rampEndZ,
      deckStartZ,
      deckEndZ,
      deckElevation: PIER_DECK_ELEVATION,
      railingColliders,
      lanterns,
    };
  });

  // 4. Disjoint ocean shoreline barrier segments (leaving exact open gaps under pier decks!)
  const waterLineZ = Number((beachSand.maxZ - 4).toFixed(3));
  const worldMinX = Number((cityData.bounds.minX - 28).toFixed(3));
  const worldMaxX = Number((cityData.bounds.maxX + 28).toFixed(3));
  const pierWaterOpenings = rawPiers.map((p) => ({ min: p.minX, max: p.maxX }));
  const shorelineSpans = subtractOpenings1D(worldMinX, worldMaxX, pierWaterOpenings, 1.0);
  const shorelineBarrierSegments: AABB2D[] = shorelineSpans.map((s) => ({
    minX: Number(s.min.toFixed(2)),
    maxX: Number(s.max.toFixed(2)),
    minZ: waterLineZ,
    maxZ: Number((waterLineZ + 16).toFixed(2)),
  }));

  // 5. Sleek metal overlook railings around Central Park pond stone rim (leaving 2 scenic entry gaps)
  const pond = cityData.park.pond;
  const pondRailY0 = 0.33;
  const pondRailY1 = 1.18;
  const rimOffset = 0.65;
  const pondRailings: Box3DSpec[] = [
    {
      id: 'pond_rail_north',
      minX: Number((pond.minX - rimOffset).toFixed(2)),
      maxX: Number((pond.maxX + rimOffset).toFixed(2)),
      minY: pondRailY0,
      maxY: pondRailY1,
      minZ: Number((pond.minZ - rimOffset - 0.14).toFixed(2)),
      maxZ: Number((pond.minZ - rimOffset + 0.14).toFixed(2)),
    },
    {
      id: 'pond_rail_east',
      minX: Number((pond.maxX + rimOffset - 0.14).toFixed(2)),
      maxX: Number((pond.maxX + rimOffset + 0.14).toFixed(2)),
      minY: pondRailY0,
      maxY: pondRailY1,
      minZ: Number((pond.minZ - rimOffset).toFixed(2)),
      maxZ: Number((pond.maxZ + rimOffset).toFixed(2)),
    },
    {
      id: 'pond_rail_south',
      minX: Number((pond.minX - rimOffset).toFixed(2)),
      maxX: Number((pond.maxX + rimOffset).toFixed(2)),
      minY: pondRailY0,
      maxY: pondRailY1,
      minZ: Number((pond.maxZ + rimOffset - 0.14).toFixed(2)),
      maxZ: Number((pond.maxZ + rimOffset + 0.14).toFixed(2)),
    },
  ];

  return {
    parapetSegments,
    beachStairs,
    piers,
    shorelineBarrierSegments,
    pondRailings,
  };
}

/**
 * Computes exact surface elevation on a pier (smooth ramp from promenade 0.18m up to 0.68m deck).
 */
export function evaluatePierSurfaceHeight(pier: WaterfrontPierSpec, z: number): number {
  if (z <= pier.rampStartZ) return CITY_ELEVATIONS.sidewalk;
  if (z >= pier.rampEndZ) return pier.deckElevation;
  const t = (z - pier.rampStartZ) / Math.max(0.001, pier.rampEndZ - pier.rampStartZ);
  return CITY_ELEVATIONS.sidewalk + (pier.deckElevation - CITY_ELEVATIONS.sidewalk) * t;
}
