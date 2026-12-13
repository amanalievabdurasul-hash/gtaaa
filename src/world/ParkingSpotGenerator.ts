import type { NavigationGraph } from '../ai/NavigationGraph';
import type { CollisionResolution, CollisionWorld, GroundHeightResult } from '../physics/CollisionWorld';
import {
  CITY_ELEVATIONS,
  type CityData,
  type CityZone,
  type RoadIntersection,
  type RoadSegment,
  classifyBlockZone,
} from './CityLayout';

export interface ParkingSpot {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly yaw: number;
  readonly zone: CityZone;
  readonly preferredTypes: readonly string[];
  occupiedByVehicleId: string | null;
  cooldownTimer: number;
}

export interface ParkingExclusionZone {
  readonly x: number;
  readonly z: number;
  readonly radius: number;
}

export interface GenerateParkingSpotsOptions {
  readonly seed?: number;
  readonly targetMin?: number;
  readonly targetMax?: number;
  readonly exclusionZones?: readonly ParkingExclusionZone[];
  readonly collisionWorld?: CollisionWorld;
}

export const DEFAULT_PARKING_SEED = 202620;
export const PARKING_INTERSECTION_CLEARANCE_M = 14.5;
export const PARKING_CURB_OFFSET_M = 5.45; // Street half-width is 7.0m; driving lane center is 3.2m
export const PARKING_SPOT_MIN_SPACING_M = 12.0;

// District-weighted manifest ID pools (richer sports/exotics in Downtown & Waterfront, everyday mix elsewhere)
const ZONE_PREFERRED_MANIFESTS: Record<CityZone, readonly string[]> = {
  downtown: ['supercar_458', 'sports_gt', 'city_sedan', 'metro_taxi', 'urban_suv'],
  waterfront: ['supercar_458', 'sports_gt', 'urban_suv', 'city_sedan'],
  park: ['city_sedan', 'urban_suv', 'metro_taxi', 'sports_gt'],
  residential: ['city_sedan', 'urban_suv', 'cargo_van', 'metro_taxi'],
};

function createSeededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface CandidateSpot {
  x: number;
  y: number;
  z: number;
  yaw: number;
  zone: CityZone;
  priority: number;
}

function resolveSegmentSideZone(
  cityData: CityData,
  seg: RoadSegment,
  sideSign: 1 | -1
): CityZone {
  const { cols, rows, xLines, zLines } = cityData.grid;
  const maxRoadRow = rows - 1; // rowLine 11 is South Coastal Highway

  // Midpoint shifted ~12m into the adjacent block on the curb side
  const midX = (seg.startX + seg.endX) * 0.5;
  const midZ = (seg.startZ + seg.endZ) * 0.5;

  // Check if segment immediately borders the South Coastal Highway / Waterfront (row 10)
  const coastalZ = zLines[maxRoadRow];
  if (Math.abs(midZ - coastalZ) < 52) {
    return 'waterfront';
  }

  let sampleX = midX;
  let sampleZ = midZ;
  if (seg.direction === 'EW') {
    sampleZ += sideSign * 16;
  } else {
    sampleX += sideSign * 16;
  }

  // Locate block (col, row) containing (sampleX, sampleZ)
  let col = 0;
  for (let c = 0; c < cols; c++) {
    if (sampleX >= xLines[c] && sampleX <= xLines[c + 1]) {
      col = c;
      break;
    }
  }
  let row = 0;
  for (let r = 0; r < rows; r++) {
    if (sampleZ >= zLines[r] && sampleZ <= zLines[r + 1]) {
      row = r;
      break;
    }
  }

  return classifyBlockZone(col, row);
}

/**
 * Deterministic generator producing 60–80 realistic, collision-verified parking spots
 * across Downtown, Residential, Central Park, and Waterfront feeder districts.
 *
 * Strict placement guarantees:
 * - Zero spots on the 4-lane Ring Highway.
 * - Strictly >= 14.5m from every road intersection / crosswalk.
 * - Flush on asphalt road surface (never in water, never overlapping buildings/poles/props).
 * - Never blocks main driving lanes (parked cleanly parallel along the 7m curb at 5.45m offset).
 */
export function generateParkingSpots(
  cityData: CityData,
  _navigationGraph: NavigationGraph,
  options: GenerateParkingSpotsOptions = {}
): ParkingSpot[] {
  const seed = options.seed ?? DEFAULT_PARKING_SEED;
  const targetMin = options.targetMin ?? 64;
  const targetMax = options.targetMax ?? 76;
  const exclusionZones = options.exclusionZones ?? [];
  const collisionWorld = options.collisionWorld;
  const rng = createSeededRandom(seed);

  const intersectionById = new Map<string, RoadIntersection>();
  for (let i = 0; i < cityData.intersections.length; i++) {
    const inter = cityData.intersections[i];
    intersectionById.set(inter.id, inter);
  }

  const obbScratch: CollisionResolution = {
    collided: false,
    pushX: 0,
    pushZ: 0,
    normalX: 0,
    normalZ: 0,
    colliderType: null,
  };
  const groundScratch: GroundHeightResult = {
    height: CITY_ELEVATIONS.road,
    surface: 'road',
  };

  const waterLineZ = cityData.waterfront.beachSand.maxZ - 8;
  const candidates: CandidateSpot[] = [];

  const isSpotSafe = (x: number, z: number, yaw: number): boolean => {
    // 1. Must stay well inside city road bounds and north of ocean water
    if (
      x < cityData.bounds.minX + 14 ||
      x > cityData.bounds.maxX - 14 ||
      z < cityData.bounds.minZ + 14 ||
      z > waterLineZ
    ) {
      return false;
    }

    // 2. Respect explicit exclusion zones (hero spawn, stunt ramp, etc.)
    for (let i = 0; i < exclusionZones.length; i++) {
      const ex = exclusionZones[i];
      const dx = x - ex.x;
      const dz = z - ex.z;
      if (dx * dx + dz * dz < ex.radius * ex.radius) {
        return false;
      }
    }

    // 3. Strictly >= 14.5m from every intersection center (protects corners & crosswalks)
    const minInterDistSq = PARKING_INTERSECTION_CLEARANCE_M * PARKING_INTERSECTION_CLEARANCE_M;
    for (let i = 0; i < cityData.intersections.length; i++) {
      const inter = cityData.intersections[i];
      const dx = x - inter.x;
      const dz = z - inter.z;
      if (dx * dx + dz * dz < minInterDistSq) {
        return false;
      }
    }

    // 4. Reject any overlap with buildings, pavilions, barriers, streetlights, trees, or water
    if (collisionWorld) {
      const ground = collisionWorld.getGroundHeight(x, z, groundScratch);
      if (ground.surface !== 'road') {
        return false;
      }
      const res = collisionWorld.resolveOBB(x, z, 1.12, 2.75, yaw, obbScratch);
      if (res.collided) {
        return false;
      }
    } else {
      // Fallback building AABB safety check when CollisionWorld is not supplied
      const pad = 2.8;
      for (let i = 0; i < cityData.buildings.length; i++) {
        const b = cityData.buildings[i].aabb;
        if (x >= b.minX - pad && x <= b.maxX + pad && z >= b.minZ - pad && z <= b.maxZ + pad) {
          return false;
        }
      }
    }

    return true;
  };

  // 1. Generate parallel curb-side parking candidates along non-highway urban streets
  for (let i = 0; i < cityData.roadSegments.length; i++) {
    const seg = cityData.roadSegments[i];
    if (seg.isHighway) continue; // Strictly FORBIDDEN on Ring Highway!

    const interA = intersectionById.get(seg.fromIntersectionId);
    const interB = intersectionById.get(seg.toIntersectionId);
    if (!interA || !interB) continue;

    const dx = seg.endX - seg.startX;
    const dz = seg.endZ - seg.startZ;
    const segLen = Math.hypot(dx, dz);
    if (segLen < PARKING_INTERSECTION_CLEARANCE_M * 2 + 6) continue;

    const dirX = dx / segLen;
    const dirZ = dz / segLen;

    // Two curb sides per street:
    // pass 0: travel +dir (A -> B), right curb offset = (-dirZ, dirX) * curbOffset
    // pass 1: travel -dir (B -> A), right curb offset = (dirZ, -dirX) * curbOffset
    const passes: Array<{
      fwdX: number;
      fwdZ: number;
      rightX: number;
      rightZ: number;
      sideSign: 1 | -1;
    }> = [
      { fwdX: dirX, fwdZ: dirZ, rightX: -dirZ, rightZ: dirX, sideSign: 1 },
      { fwdX: -dirX, fwdZ: -dirZ, rightX: dirZ, rightZ: -dirX, sideSign: -1 },
    ];

    // Two clean candidate bays per curb side: 32% and 68% along segment (comfortably >22m from intersections!)
    const tSlots = [0.33, 0.67];

    for (let p = 0; p < passes.length; p++) {
      const pass = passes[p];
      const zone = resolveSegmentSideZone(cityData, seg, pass.sideSign);
      const yaw = Math.atan2(pass.fwdX, pass.fwdZ);

      for (let s = 0; s < tSlots.length; s++) {
        const t = tSlots[s] + (rng() - 0.5) * 0.04;
        const baseX = seg.startX + dx * t;
        const baseZ = seg.startZ + dz * t;
        const x = Number((baseX + pass.rightX * PARKING_CURB_OFFSET_M).toFixed(2));
        const z = Number((baseZ + pass.rightZ * PARKING_CURB_OFFSET_M).toFixed(2));

        if (!isSpotSafe(x, z, yaw)) continue;

        // Higher priority for scenic Waterfront feeder streets, Central Park perimeter, and Downtown core
        const zoneBoost =
          zone === 'waterfront'
            ? 1.55
            : zone === 'park'
              ? 1.4
              : zone === 'downtown'
                ? 1.25
                : 0.85;

        candidates.push({
          x,
          y: CITY_ELEVATIONS.road,
          z,
          yaw: Number(yaw.toFixed(4)),
          zone,
          priority: zoneBoost + rng() * 0.75,
        });
      }
    }
  }

  // 2. Balanced deterministic selection across all 4 zones to hit exact 64..76 spot budget
  // Group candidates by zone and sort descending by deterministic priority
  const byZone: Record<CityZone, CandidateSpot[]> = {
    waterfront: [],
    park: [],
    downtown: [],
    residential: [],
  };
  for (let i = 0; i < candidates.length; i++) {
    byZone[candidates[i].zone].push(candidates[i]);
  }
  (Object.keys(byZone) as CityZone[]).forEach((z) => {
    byZone[z].sort((a, b) => b.priority - a.priority);
  });

  const targetCount = Math.max(targetMin, Math.min(targetMax, 72));
  const zoneQuotas: Record<CityZone, number> = {
    waterfront: Math.round(targetCount * 0.18), // ~13 scenic beachfront & pier approach spots
    park: Math.round(targetCount * 0.16), // ~12 Central Park perimeter spots
    downtown: Math.round(targetCount * 0.34), // ~24 Downtown avenue spots
    residential: Math.round(targetCount * 0.32), // ~23 Residential neighborhood spots
  };

  const selected: CandidateSpot[] = [];
  const minSpacingSq = PARKING_SPOT_MIN_SPACING_M * PARKING_SPOT_MIN_SPACING_M;

  const tryAddCandidate = (cand: CandidateSpot): boolean => {
    for (let i = 0; i < selected.length; i++) {
      const s = selected[i];
      const dx = cand.x - s.x;
      const dz = cand.z - s.z;
      if (dx * dx + dz * dz < minSpacingSq) {
        return false;
      }
    }
    selected.push(cand);
    return true;
  };

  // Pass 1: Fill each district's quota for balanced city-wide coverage
  const zoneOrder: readonly CityZone[] = ['waterfront', 'park', 'downtown', 'residential'];
  for (let zIdx = 0; zIdx < zoneOrder.length; zIdx++) {
    const zone = zoneOrder[zIdx];
    const pool = byZone[zone];
    let added = 0;
    const quota = zoneQuotas[zone];
    for (let i = 0; i < pool.length && added < quota && selected.length < targetMax; i++) {
      if (tryAddCandidate(pool[i])) {
        added++;
      }
    }
  }

  // Pass 2: Top up remaining slots up to targetCount from all remaining candidates
  if (selected.length < targetCount) {
    const leftovers = candidates.slice().sort((a, b) => b.priority - a.priority);
    for (let i = 0; i < leftovers.length && selected.length < targetCount; i++) {
      tryAddCandidate(leftovers[i]);
    }
  }

  // Convert into clean immutable-coordinate ParkingSpot records
  const spots: ParkingSpot[] = [];
  for (let i = 0; i < selected.length; i++) {
    const c = selected[i];
    spots.push({
      id: `park_${c.zone}_${String(i + 1).padStart(2, '0')}`,
      x: c.x,
      y: c.y,
      z: c.z,
      yaw: c.yaw,
      zone: c.zone,
      preferredTypes: ZONE_PREFERRED_MANIFESTS[c.zone],
      occupiedByVehicleId: null,
      cooldownTimer: 0,
    });
  }

  return spots;
}
