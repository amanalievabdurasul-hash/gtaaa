import type { NavigationGraph } from '../ai/NavigationGraph';
import { AABB2D, CITY_ELEVATIONS, CityData, SidewalkData } from './CityLayout';

/**
 * Pure deterministic placement generator for all Step 7 street props:
 * - Streetlights along sidewalk curbs facing strictly toward roads
 * - L-shaped Traffic Lights at major intersection stop lines facing approaching traffic
 * - Multi-cluster Urban/Park Trees & Curved Miami Waterfront Palms
 * - Park & Promenade Benches and Trash Bins
 * - Ring Highway Concrete Jersey Barriers
 * - Fire Hydrants & Street Signs
 *
 * Strictly enforces:
 * - Zero props standing on road asphalt
 * - Zero props intersecting any building or pavilion AABB
 */

export interface PropTransform {
  x: number;
  y: number;
  z: number;
  rotationY: number;
  scale: number;
}

export interface TreePropPlacement extends PropTransform {
  colorIndex: number;
}

export interface TrafficLightPlacement {
  id: string;
  intersectionId: string;
  x: number;
  y: number;
  z: number;
  rotationY: number; // local +Z faces approaching traffic; local -X arm extends over lanes
  approachDirX: number; // unit direction vehicles travel as they approach this signal
  approachDirZ: number;
  isHighway: boolean;
}

export interface CityPropsLayoutData {
  streetlights: PropTransform[];
  trafficLights: TrafficLightPlacement[];
  parkTrees: TreePropPlacement[];
  palms: TreePropPlacement[];
  benches: PropTransform[];
  trashBins: PropTransform[];
  highwayBarriers: PropTransform[];
  fireHydrants: PropTransform[];
  streetSigns: PropTransform[];
}

function createRng(seed: number): () => number {
  let state = (seed ^ 0x51a7f3c9) >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pointInsideAABB(x: number, z: number, box: AABB2D, padding = 0): boolean {
  return (
    x >= box.minX - padding &&
    x <= box.maxX + padding &&
    z >= box.minZ - padding &&
    z <= box.maxZ + padding
  );
}

function collectObstacleAABBs(cityData: CityData): AABB2D[] {
  const boxes: AABB2D[] = [];
  for (const b of cityData.buildings) {
    boxes.push(b.aabb);
  }
  for (const p of cityData.waterfront.pavilions) {
    boxes.push({
      minX: p.x - p.width * 0.5,
      maxX: p.x + p.width * 0.5,
      minZ: p.z - p.depth * 0.5,
      maxZ: p.z + p.depth * 0.5,
    });
  }
  boxes.push(cityData.park.pond);
  return boxes;
}

function isClearOfObstacles(x: number, z: number, obstacles: AABB2D[], margin: number): boolean {
  for (let i = 0; i < obstacles.length; i++) {
    if (pointInsideAABB(x, z, obstacles[i], margin)) return false;
  }
  return true;
}

function findContainingSidewalk(
  x: number,
  z: number,
  sidewalks: SidewalkData[],
  insetMargin = 0.25
): SidewalkData | null {
  for (let i = 0; i < sidewalks.length; i++) {
    const sw = sidewalks[i];
    if (
      x >= sw.minX + insetMargin &&
      x <= sw.maxX - insetMargin &&
      z >= sw.minZ + insetMargin &&
      z <= sw.maxZ - insetMargin
    ) {
      return sw;
    }
  }
  return null;
}

export function generateCityPropsLayout(
  cityData: CityData,
  navigationGraph: NavigationGraph
): CityPropsLayoutData {
  const rng = createRng(cityData.seed + 707);
  const obstacles = collectObstacleAABBs(cityData);
  const sidewalkY = CITY_ELEVATIONS.sidewalk;

  const streetlights: PropTransform[] = [];
  const trafficLights: TrafficLightPlacement[] = [];
  const parkTrees: TreePropPlacement[] = [];
  const palms: TreePropPlacement[] = [];
  const benches: PropTransform[] = [];
  const trashBins: PropTransform[] = [];
  const highwayBarriers: PropTransform[] = [];
  const fireHydrants: PropTransform[] = [];
  const streetSigns: PropTransform[] = [];

  // ---------------------------------------------------------------------------
  // 1. STREETLIGHTS (along sidewalk curbs, inset 0.55m, step ~28m, facing road)
  // ---------------------------------------------------------------------------
  const curbInset = 0.55;
  const lampSpacing = 28;
  const cornerClearance = 15; // stay clear of intersection crosswalks & traffic lights

  for (const sw of cityData.sidewalks) {
    if (sw.zone === 'waterfront') {
      // Coastal promenade lamps along the northern edge facing South Coastal Highway (-Z)
      const z = sw.minZ + curbInset;
      for (let x = sw.minX + 18; x <= sw.maxX - 18; x += lampSpacing) {
        if (!isClearOfObstacles(x, z, obstacles, 1.0)) continue;
        streetlights.push({
          x: Number(x.toFixed(2)),
          y: sidewalkY,
          z: Number(z.toFixed(2)),
          rotationY: Math.PI, // arm points -Z toward highway
          scale: 1.0,
        });
      }
      continue;
    }

    const spanX = sw.maxX - sw.minX;
    const spanZ = sw.maxZ - sw.minZ;

    // Helper to sample balanced points along an edge [start + clearance .. end - clearance]
    const sampleEdge = (minVal: number, maxVal: number): number[] => {
      const usable = maxVal - minVal - cornerClearance * 2;
      if (usable < 4) return [(minVal + maxVal) * 0.5];
      const count = Math.max(2, Math.floor(usable / lampSpacing) + 1);
      const step = count > 1 ? usable / (count - 1) : 0;
      const out: number[] = [];
      for (let i = 0; i < count; i++) {
        out.push(minVal + cornerClearance + i * step);
      }
      return out;
    };

    const xs = sampleEdge(sw.minX, sw.maxX);
    const zs = sampleEdge(sw.minZ, sw.maxZ);

    // North curb (arm faces -Z -> rotY = Math.PI)
    for (const x of xs) {
      const z = sw.minZ + curbInset;
      if (isClearOfObstacles(x, z, obstacles, 0.8)) {
        streetlights.push({ x: Number(x.toFixed(2)), y: sidewalkY, z: Number(z.toFixed(2)), rotationY: Math.PI, scale: 1 });
      }
    }
    // South curb (arm faces +Z -> rotY = 0)
    for (const x of xs) {
      const z = sw.maxZ - curbInset;
      if (isClearOfObstacles(x, z, obstacles, 0.8)) {
        streetlights.push({ x: Number(x.toFixed(2)), y: sidewalkY, z: Number(z.toFixed(2)), rotationY: 0, scale: 1 });
      }
    }
    // West curb (arm faces -X -> rotY = -Math.PI / 2)
    if (spanZ > 24) {
      for (const z of zs) {
        const x = sw.minX + curbInset;
        if (isClearOfObstacles(x, z, obstacles, 0.8)) {
          streetlights.push({ x: Number(x.toFixed(2)), y: sidewalkY, z: Number(z.toFixed(2)), rotationY: -Math.PI / 2, scale: 1 });
        }
      }
      // East curb (arm faces +X -> rotY = Math.PI / 2)
      for (const z of zs) {
        const x = sw.maxX - curbInset;
        if (isClearOfObstacles(x, z, obstacles, 0.8)) {
          streetlights.push({ x: Number(x.toFixed(2)), y: sidewalkY, z: Number(z.toFixed(2)), rotationY: Math.PI / 2, scale: 1 });
        }
      }
    }
    void spanX;
  }

  // ---------------------------------------------------------------------------
  // 2. TRAFFIC LIGHTS (at major intersection stop lines from NavigationGraph)
  // ---------------------------------------------------------------------------
  const intersectionById = new Map(cityData.intersections.map((i) => [i.id, i]));
  const majorIntersections = new Set<string>();

  for (const inter of cityData.intersections) {
    // Major signalized intersections:
    // - Downtown core grid (cols 3..9, rows 2..8)
    // - Main arterial avenues every 2nd block + Ring Highway junctions
    const inDowntownCore = inter.col >= 3 && inter.col <= 9 && inter.row >= 2 && inter.row <= 8;
    const isMajorArterial =
      (inter.col % 2 === 0 && inter.row % 2 === 0) ||
      (inter.isHighway && (inter.col % 2 === 0 || inter.row % 2 === 0));
    if (inDowntownCore || isMajorArterial) {
      majorIntersections.add(inter.id);
    }
  }

  const placedSignalKeys = new Set<string>();
  let signalCounter = 0;

  for (const node of navigationGraph.roadNodes) {
    if (!node.isStopLine || node.laneIndex !== 0 || !node.intersectionId) continue;
    if (!majorIntersections.has(node.intersectionId)) continue;

    const inter = intersectionById.get(node.intersectionId);
    if (!inter) continue;

    const dirX = node.dirX;
    const dirZ = node.dirZ;
    // Right-hand perpendicular vector relative to travel direction
    const rightX = -dirZ;
    const rightZ = dirX;

    const interHalfAlong = Math.abs(dirX) > 0.5 ? inter.roadWidthZ * 0.5 : inter.roadWidthX * 0.5;
    const roadHalfCross = Math.abs(dirX) > 0.5 ? inter.roadWidthX * 0.5 : inter.roadWidthZ * 0.5;

    // Place signal pole on the near right-hand sidewalk corner, 0.75m inside curb and 1.1m before intersection edge
    const px = inter.x - dirX * (interHalfAlong + 1.1) + rightX * (roadHalfCross + 0.75);
    const pz = inter.z - dirZ * (interHalfAlong + 1.1) + rightZ * (roadHalfCross + 0.75);

    // Must sit cleanly inside an actual raised sidewalk (avoids floating on outer terrain apron)
    const sw = findContainingSidewalk(px, pz, cityData.sidewalks, 0.35);
    if (!sw) continue;
    if (!isClearOfObstacles(px, pz, obstacles, 0.9)) continue;

    const dedupKey = `${Math.round(px * 2)}_${Math.round(pz * 2)}`;
    if (placedSignalKeys.has(dedupKey)) continue;
    placedSignalKeys.add(dedupKey);

    // Lenses face toward approaching traffic (-dirX, -dirZ); local -X mast arm reaches over the road!
    const rotationY = Math.atan2(-dirX, -dirZ);

    trafficLights.push({
      id: `tl_${++signalCounter}`,
      intersectionId: inter.id,
      x: Number(px.toFixed(2)),
      y: sidewalkY,
      z: Number(pz.toFixed(2)),
      rotationY: Number(rotationY.toFixed(4)),
      approachDirX: dirX,
      approachDirZ: dirZ,
      isHighway: node.isHighway,
    });
  }

  // ---------------------------------------------------------------------------
  // 3. TREES (Central Park & Residential) + MIAMI PALMS (Waterfront & Beach)
  // ---------------------------------------------------------------------------
  for (let i = 0; i < cityData.park.trees.length; i++) {
    const t = cityData.park.trees[i];
    if (!isClearOfObstacles(t.x, t.z, obstacles, 1.4)) continue;
    parkTrees.push({
      x: t.x,
      y: t.y,
      z: t.z,
      rotationY: t.rotationY,
      scale: t.scale,
      colorIndex: i % 5,
    });
  }

  const isNearAnyPier = (px: number, pz: number, margin: number): boolean => {
    for (const pier of cityData.waterfront.piers) {
      if (pointInsideAABB(px, pz, pier, margin)) {
        return true;
      }
    }
    return false;
  };

  for (let i = 0; i < cityData.waterfront.palms.length; i++) {
    const p = cityData.waterfront.palms[i];
    if (!isClearOfObstacles(p.x, p.z, obstacles, 1.3)) continue;
    if (isNearAnyPier(p.x, p.z, 4.5)) continue;
    palms.push({
      x: p.x,
      y: p.y,
      z: p.z,
      rotationY: p.rotationY,
      scale: p.scale,
      colorIndex: i % 4,
    });
  }

  // Add extra sunlit coastal palms scattered naturally along the sandy beachfront
  const beach = cityData.waterfront.beachSand;
  const prom = cityData.waterfront.promenade;
  for (let x = prom.minX + 24; x <= prom.maxX - 24; x += 38) {
    const px = x + (rng() - 0.5) * 14;
    const pz = prom.maxZ + 6 + rng() * Math.min(18, beach.maxZ - prom.maxZ - 14);
    if (isNearAnyPier(px, pz, 4.5)) continue;
    palms.push({
      x: Number(px.toFixed(2)),
      y: CITY_ELEVATIONS.ground,
      z: Number(pz.toFixed(2)),
      rotationY: Number((rng() * Math.PI * 2).toFixed(2)),
      scale: Number((0.92 + rng() * 0.34).toFixed(2)),
      colorIndex: Math.floor(rng() * 4),
    });
  }

  // ---------------------------------------------------------------------------
  // 4. BENCHES & TRASH BINS (Central Park walkways + Waterfront Promenade)
  // ---------------------------------------------------------------------------
  // Central Park benches along horizontal & vertical park walkways
  for (const sw of cityData.sidewalks) {
    if (sw.zone !== 'park') continue;
    const midX = (sw.minX + sw.maxX) * 0.5;
    const midZ = (sw.minZ + sw.maxZ) * 0.5;

    const benchSpots: Array<{ x: number; z: number; rotY: number }> = [
      { x: midX - 12, z: midZ - 3.3, rotY: 0 }, // facing south toward E-W path
      { x: midX + 12, z: midZ - 3.3, rotY: 0 },
      { x: midX - 12, z: midZ + 3.3, rotY: Math.PI }, // facing north toward E-W path
      { x: midX - 3.3, z: midZ - 12, rotY: Math.PI / 2 }, // facing east toward N-S path
      { x: midX + 3.3, z: midZ + 12, rotY: -Math.PI / 2 }, // facing west toward N-S path
    ];

    for (const spot of benchSpots) {
      if (!isClearOfObstacles(spot.x, spot.z, obstacles, 1.8)) continue;
      benches.push({
        x: Number(spot.x.toFixed(2)),
        y: CITY_ELEVATIONS.parkGrass,
        z: Number(spot.z.toFixed(2)),
        rotationY: spot.rotY,
        scale: 1,
      });

      // Place a neat trash bin beside ~60% of park benches
      if (rng() < 0.65) {
        const sideX = Math.cos(spot.rotY) * 1.65;
        const sideZ = -Math.sin(spot.rotY) * 1.65;
        const bx = spot.x + sideX;
        const bz = spot.z + sideZ;
        if (isClearOfObstacles(bx, bz, obstacles, 1.2)) {
          trashBins.push({
            x: Number(bx.toFixed(2)),
            y: CITY_ELEVATIONS.parkGrass,
            z: Number(bz.toFixed(2)),
            rotationY: spot.rotY,
            scale: 1,
          });
        }
      }
    }
  }

  // Waterfront Promenade benches & trash bins facing the Ocean (+Z)
  const promBenchZ = prom.maxZ - 2.3;
  for (let x = prom.minX + 20; x <= prom.maxX - 20; x += 24) {
    if (!isClearOfObstacles(x, promBenchZ, obstacles, 1.8)) continue;
    // Keep pier entrances unobstructed
    let nearPier = false;
    for (const pier of cityData.waterfront.piers) {
      if (x >= pier.minX - 2 && x <= pier.maxX + 2) {
        nearPier = true;
        break;
      }
    }
    if (nearPier) continue;

    benches.push({
      x: Number(x.toFixed(2)),
      y: sidewalkY,
      z: Number(promBenchZ.toFixed(2)),
      rotationY: 0, // faces +Z toward ocean
      scale: 1,
    });

    if (Math.round(x) % 48 < 24) {
      trashBins.push({
        x: Number((x + 1.75).toFixed(2)),
        y: sidewalkY,
        z: Number(promBenchZ.toFixed(2)),
        rotationY: 0,
        scale: 1,
      });
    }
  }

  // Select Downtown sidewalk trash bins near mid-block curbs
  for (let i = 0; i < streetlights.length; i += 5) {
    const lamp = streetlights[i];
    // Shift 1.4m perpendicular along curb
    const tx = lamp.x + Math.cos(lamp.rotationY) * 1.35;
    const tz = lamp.z - Math.sin(lamp.rotationY) * 1.35;
    const sw = findContainingSidewalk(tx, tz, cityData.sidewalks, 0.45);
    if (!sw || sw.zone !== 'downtown') continue;
    if (!isClearOfObstacles(tx, tz, obstacles, 1.0)) continue;
    trashBins.push({
      x: Number(tx.toFixed(2)),
      y: sidewalkY,
      z: Number(tz.toFixed(2)),
      rotationY: lamp.rotationY,
      scale: 1,
    });
  }

  // ---------------------------------------------------------------------------
  // 5. HIGHWAY CONCRETE JERSEY BARRIERS (outer shoulder of Ring Highway)
  // ---------------------------------------------------------------------------
  // Placed cleanly along the OUTER curb shoulder (0.55m outside outer highway asphalt edge)
  // along North, West, and East Ring Highway legs, stopping cleanly at intersections!
  const barrierLen = 4.2;
  const barrierGap = 4.4;
  const xLines = cityData.grid.xLines;
  const zLines = cityData.grid.zLines;
  const maxRoadRow = cityData.grid.rows - 1;
  const hwyHalfW = 10; // highwayWidth = 20m
  const barrierShoulderOffset = hwyHalfW + 0.55; // safely off road asphalt (10.55m from centerline)

  for (const seg of cityData.roadSegments) {
    if (!seg.isHighway) continue;
    const from = intersectionById.get(seg.fromIntersectionId)!;
    const to = intersectionById.get(seg.toIntersectionId)!;

    if (seg.direction === 'EW') {
      const isNorthLeg = Math.abs(seg.startZ - zLines[0]) < 1;
      if (!isNorthLeg) continue; // South Coastal Highway borders open Waterfront Promenade + crosswalks!

      const x0 = from.x + from.roadWidthZ * 0.5 + 3.2;
      const x1 = to.x - to.roadWidthZ * 0.5 - 3.2;
      const zOuter = seg.startZ - barrierShoulderOffset;

      for (let cursor = x0 + barrierLen * 0.5; cursor + barrierLen * 0.5 <= x1; cursor += barrierGap) {
        highwayBarriers.push({
          x: Number(cursor.toFixed(2)),
          y: CITY_ELEVATIONS.ground,
          z: Number(zOuter.toFixed(2)),
          rotationY: Math.PI / 2, // length along X
          scale: 1,
        });
      }
    } else {
      const isWestLeg = Math.abs(seg.startX - xLines[0]) < 1;
      const isEastLeg = Math.abs(seg.startX - xLines[cityData.grid.cols]) < 1;
      if (!isWestLeg && !isEastLeg) continue;

      const z0 = from.z + from.roadWidthX * 0.5 + 3.2;
      const z1 = to.z - to.roadWidthX * 0.5 - 3.2;
      const xOuter = isWestLeg
        ? seg.startX - barrierShoulderOffset
        : seg.startX + barrierShoulderOffset;

      for (let cursor = z0 + barrierLen * 0.5; cursor + barrierLen * 0.5 <= z1; cursor += barrierGap) {
        highwayBarriers.push({
          x: Number(xOuter.toFixed(2)),
          y: CITY_ELEVATIONS.ground,
          z: Number(cursor.toFixed(2)),
          rotationY: 0, // length along Z
          scale: 1,
        });
      }
    }
  }

  // Also add sleek concrete median/promenade safety bollards along the South Coastal Highway
  // strictly in the mid-block stretches between pedestrian crosswalks!
  const southHighwayZ = zLines[maxRoadRow];
  const southCurbBarrierZ = southHighwayZ + hwyHalfW + 0.65; // safely on the north lip of Waterfront Promenade
  for (let c = 0; c < cityData.grid.cols; c++) {
    const segStartX = xLines[c] + (c === 0 ? 10 : 7) + 6.5;
    const segEndX = xLines[c + 1] - (c + 1 === cityData.grid.cols ? 10 : 7) - 6.5;
    for (
      let cursor = segStartX + barrierLen * 0.5;
      cursor + barrierLen * 0.5 <= segEndX;
      cursor += barrierGap * 1.5
    ) {
      if (!isClearOfObstacles(cursor, southCurbBarrierZ, obstacles, 1.2)) continue;
      highwayBarriers.push({
        x: Number(cursor.toFixed(2)),
        y: sidewalkY,
        z: Number(southCurbBarrierZ.toFixed(2)),
        rotationY: Math.PI / 2,
        scale: 1,
      });
    }
  }

  // ---------------------------------------------------------------------------
  // 6. FIRE HYDRANTS & STREET SIGNS (at urban block corners clear of signals)
  // ---------------------------------------------------------------------------
  for (const sw of cityData.sidewalks) {
    if (sw.zone === 'waterfront') continue;

    // Fire hydrant near NW or SE corner (~0.75m from curb, 6.2m down from corner)
    if ((sw.col + sw.row) % 2 === 0) {
      const hx = sw.minX + 0.75;
      const hz = sw.minZ + 6.2;
      if (isClearOfObstacles(hx, hz, obstacles, 0.8)) {
        fireHydrants.push({
          x: Number(hx.toFixed(2)),
          y: sidewalkY,
          z: Number(hz.toFixed(2)),
          rotationY: Math.PI / 2,
          scale: 1,
        });
      }
    } else {
      const hx = sw.maxX - 0.75;
      const hz = sw.maxZ - 6.2;
      if (isClearOfObstacles(hx, hz, obstacles, 0.8)) {
        fireHydrants.push({
          x: Number(hx.toFixed(2)),
          y: sidewalkY,
          z: Number(hz.toFixed(2)),
          rotationY: -Math.PI / 2,
          scale: 1,
        });
      }
    }

    // Street / Stop / Speed-limit signs on non-signalized or alternate corners (6.5m before corner)
    if ((sw.col * 3 + sw.row) % 2 === 1) {
      const sx = sw.maxX - 0.75;
      const sz = sw.minZ + 7.5;
      if (isClearOfObstacles(sx, sz, obstacles, 0.8)) {
        streetSigns.push({
          x: Number(sx.toFixed(2)),
          y: sidewalkY,
          z: Number(sz.toFixed(2)),
          rotationY: 0, // faces approaching southbound traffic (+Z)
          scale: 1,
        });
      }
    }
    if ((sw.col + sw.row * 3) % 3 === 0) {
      const sx = sw.minX + 7.5;
      const sz = sw.maxZ - 0.75;
      if (isClearOfObstacles(sx, sz, obstacles, 0.8)) {
        streetSigns.push({
          x: Number(sx.toFixed(2)),
          y: sidewalkY,
          z: Number(sz.toFixed(2)),
          rotationY: -Math.PI / 2, // faces approaching eastbound traffic (-X)
          scale: 1,
        });
      }
    }
  }

  return {
    streetlights,
    trafficLights,
    parkTrees,
    palms,
    benches,
    trashBins,
    highwayBarriers,
    fireHydrants,
    streetSigns,
  };
}
