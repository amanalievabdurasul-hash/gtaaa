import type { NavigationGraph, RoadNode } from '../ai/NavigationGraph';
import type { CityData } from '../world/CityLayout';

export interface RoutePoint2D {
  x: number;
  z: number;
}

export interface GPSRoute {
  points: RoutePoint2D[];
  totalDistanceMeters: number;
  targetX: number;
  targetZ: number;
}

export interface GPSProgressResult {
  remainingMeters: number;
  offRouteMeters: number;
  arrived: boolean;
  closestSegmentIndex: number;
}

export type DistrictId =
  | 'downtown'
  | 'waterfront'
  | 'park'
  | 'highway'
  | 'residential';

export interface DistrictInfo {
  readonly id: DistrictId;
  readonly name: string;
  readonly subtitle: string;
}

export const DISTRICTS: Record<DistrictId, DistrictInfo> = {
  downtown: {
    id: 'downtown',
    name: 'DOWNTOWN',
    subtitle: 'Деловой центр',
  },
  waterfront: {
    id: 'waterfront',
    name: 'WATERFRONT & PIER',
    subtitle: 'Набережная и пирс',
  },
  park: {
    id: 'park',
    name: 'CENTRAL PARK',
    subtitle: 'Центральный парк',
  },
  highway: {
    id: 'highway',
    name: 'COASTAL HIGHWAY',
    subtitle: 'Кольцевое шоссе',
  },
  residential: {
    id: 'residential',
    name: 'RESIDENTIAL',
    subtitle: 'Жилой район',
  },
};

export const GPS_ARRIVAL_RADIUS_M = 20;
export const GPS_OFF_ROUTE_REROUTE_M = 45;

/**
 * Classifies any world (x, z) point into one of the 5 named GTA city districts (zero GC).
 */
export function classifyDistrictAt(cityData: CityData, x: number, z: number): DistrictInfo {
  const wf = cityData.waterfront;
  // 1. Waterfront, Beach, Piers, Ocean
  if (z >= wf.promenade.minZ - 2) {
    return DISTRICTS.waterfront;
  }

  // 2. Central Park (park-zoned city blocks & pond — not residential courtyard grass pads)
  const pond = cityData.park.pond;
  if (x >= pond.minX - 10 && x <= pond.maxX + 10 && z >= pond.minZ - 10 && z <= pond.maxZ + 10) {
    return DISTRICTS.park;
  }
  const gridBlocks = cityData.grid.blocks;
  for (let i = 0; i < gridBlocks.length; i++) {
    const b = gridBlocks[i];
    if (b.zone !== 'park') continue;
    if (
      x >= b.bounds.minX - 6 &&
      x <= b.bounds.maxX + 6 &&
      z >= b.bounds.minZ - 6 &&
      z <= b.bounds.maxZ + 6
    ) {
      return DISTRICTS.park;
    }
  }

  // 3. Perimeter Coastal Highway ring
  const segs = cityData.roadSegments;
  for (let i = 0; i < segs.length; i++) {
    const seg = segs[i];
    if (!seg.isHighway) continue;
    const hw = seg.width * 0.5 + 3;
    const minX = seg.direction === 'NS' ? seg.startX - hw : Math.min(seg.startX, seg.endX) - 3;
    const maxX = seg.direction === 'NS' ? seg.startX + hw : Math.max(seg.startX, seg.endX) + 3;
    const minZ = seg.direction === 'EW' ? seg.startZ - hw : Math.min(seg.startZ, seg.endZ) - 3;
    const maxZ = seg.direction === 'EW' ? seg.startZ + hw : Math.max(seg.startZ, seg.endZ) + 3;
    if (x >= minX && x <= maxX && z >= minZ && z <= maxZ) {
      return DISTRICTS.highway;
    }
  }

  // 4. Downtown vs Residential city blocks
  const blocks = cityData.grid.blocks;
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    if (
      x >= b.bounds.minX - 11 &&
      x <= b.bounds.maxX + 11 &&
      z >= b.bounds.minZ - 11 &&
      z <= b.bounds.maxZ + 11
    ) {
      if (b.zone === 'downtown') return DISTRICTS.downtown;
      if (b.zone === 'park') return DISTRICTS.park;
      if (b.zone === 'waterfront') return DISTRICTS.waterfront;
      return DISTRICTS.residential;
    }
  }

  return DISTRICTS.residential;
}

/**
 * Formats a GPS distance cleanly in Russian (e.g. "420 м" or "1.4 км").
 */
export function formatGpsDistance(meters: number): string {
  const m = Math.max(0, Math.round(meters));
  if (m >= 1000) {
    return `${(m / 1000).toFixed(1)} км`;
  }
  return `${m} м`;
}

interface AdjEdge {
  toIdx: number;
  cost: number;
}

/**
 * Computes distance squared from point (px, pz) to segment AB.
 */
function distSqPointToSegment(
  px: number,
  pz: number,
  ax: number,
  az: number,
  bx: number,
  bz: number
): number {
  const abx = bx - ax;
  const abz = bz - az;
  const lenSq = abx * abx + abz * abz;
  if (lenSq < 1e-6) {
    const dx = px - ax;
    const dz = pz - az;
    return dx * dx + dz * dz;
  }
  let t = ((px - ax) * abx + (pz - az) * abz) / lenSq;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  const cx = ax + t * abx;
  const cz = az + t * abz;
  const dx = px - cx;
  const dz = pz - cz;
  return dx * dx + dz * dz;
}

/**
 * Step 27: Fast One-Shot A* Road Pathfinder over `NavigationGraph` (`GPSPathfinder`).
 *
 * - Builds compact integer-indexed adjacency tables once at startup from `NavigationGraph`.
 * - Favors legal directed right-hand traffic edges (cost = distance * highwayBonus), with a
 *   penalized reverse fallback (cost * 2.2) so clicking on any sidewalk/opposite lane never fails.
 * - Caches the active route and provides zero-GC live progress/off-route/arrival queries.
 */
export class GPSPathfinder {
  private readonly nodes: readonly RoadNode[];
  private readonly adjacency: AdjEdge[][];
  private readonly nodeCount: number;

  // Reusable A* working buffers (zero GC per query)
  private readonly gScore: Float32Array;
  private readonly fScore: Float32Array;
  private readonly cameFrom: Int32Array;
  private readonly closed: Uint8Array;
  private readonly inOpen: Uint8Array;
  private readonly heap: Int32Array;

  private activeRoute: GPSRoute | null = null;
  private lastRouteTargetX = 0;
  private lastRouteTargetZ = 0;
  private hasTarget = false;

  constructor(graph: NavigationGraph) {
    this.nodes = graph.roadNodes;
    this.nodeCount = this.nodes.length;
    this.adjacency = new Array(this.nodeCount);
    for (let i = 0; i < this.nodeCount; i++) {
      this.adjacency[i] = [];
    }

    const idToIndex = new Map<string, number>();
    for (let i = 0; i < this.nodeCount; i++) {
      idToIndex.set(this.nodes[i].id, i);
    }

    // Populate primary directed road edges + subtle reverse fallback so every destination is reachable
    for (let i = 0; i < graph.roadEdges.length; i++) {
      const e = graph.roadEdges[i];
      const u = idToIndex.get(e.fromId);
      const v = idToIndex.get(e.toId);
      if (u === undefined || v === undefined || u === v) continue;

      // Slight preference (0.88x) for smooth highway segments so long cross-city routes feel GTA-authentic
      const forwardCost = e.length * (e.isHighway ? 0.88 : 1.0);
      this.adjacency[u].push({ toIdx: v, cost: forwardCost });

      // Soft bidirectional fallback (higher penalty so A* respects lanes unless destination requires short backtrack)
      this.adjacency[v].push({ toIdx: u, cost: e.length * 2.35 });
    }

    // Also link close parallel opposite lanes across medians (<= 11m) with a moderate U-turn penalty
    // so starting on the opposite side of a boulevard still connects cleanly.
    for (let i = 0; i < this.nodeCount; i++) {
      const a = this.nodes[i];
      for (let j = i + 1; j < this.nodeCount; j++) {
        const b = this.nodes[j];
        const dx = a.x - b.x;
        const dz = a.z - b.z;
        const dSq = dx * dx + dz * dz;
        if (dSq > 1 && dSq <= 121) {
          const d = Math.sqrt(dSq);
          this.adjacency[i].push({ toIdx: j, cost: d * 2.1 });
          this.adjacency[j].push({ toIdx: i, cost: d * 2.1 });
        }
      }
    }

    this.gScore = new Float32Array(this.nodeCount);
    this.fScore = new Float32Array(this.nodeCount);
    this.cameFrom = new Int32Array(this.nodeCount);
    this.closed = new Uint8Array(this.nodeCount);
    this.inOpen = new Uint8Array(this.nodeCount);
    this.heap = new Int32Array(Math.max(16, this.nodeCount * 2));
  }

  public getActiveRoute(): GPSRoute | null {
    return this.activeRoute;
  }

  public hasActiveWaypoint(): boolean {
    return this.hasTarget && this.activeRoute !== null;
  }

  public clearRoute(): void {
    this.activeRoute = null;
    this.hasTarget = false;
  }

  private findNearestRoadNodeIndex(x: number, z: number): number {
    let bestIdx = -1;
    let bestDistSq = Infinity;
    for (let i = 0; i < this.nodeCount; i++) {
      const n = this.nodes[i];
      const dx = n.x - x;
      const dz = n.z - z;
      const dSq = dx * dx + dz * dz;
      if (dSq < bestDistSq) {
        bestDistSq = dSq;
        bestIdx = i;
      }
    }
    return bestIdx;
  }

  /**
   * Computes and caches the shortest road path from `(startX, startZ)` to `(targetX, targetZ)`.
   */
  public computeRoute(
    startX: number,
    startZ: number,
    targetX: number,
    targetZ: number
  ): GPSRoute {
    this.lastRouteTargetX = targetX;
    this.lastRouteTargetZ = targetZ;
    this.hasTarget = true;

    const directDist = Math.hypot(targetX - startX, targetZ - startZ);
    if (this.nodeCount === 0 || directDist < 22) {
      const route: GPSRoute = {
        points: [
          { x: startX, z: startZ },
          { x: targetX, z: targetZ },
        ],
        totalDistanceMeters: directDist,
        targetX,
        targetZ,
      };
      this.activeRoute = route;
      return route;
    }

    const startIdx = this.findNearestRoadNodeIndex(startX, startZ);
    const goalIdx = this.findNearestRoadNodeIndex(targetX, targetZ);

    if (startIdx < 0 || goalIdx < 0 || startIdx === goalIdx) {
      const route: GPSRoute = {
        points: [
          { x: startX, z: startZ },
          { x: targetX, z: targetZ },
        ],
        totalDistanceMeters: directDist,
        targetX,
        targetZ,
      };
      this.activeRoute = route;
      return route;
    }

    // Reset A* arrays
    this.gScore.fill(Infinity);
    this.fScore.fill(Infinity);
    this.cameFrom.fill(-1);
    this.closed.fill(0);
    this.inOpen.fill(0);

    const goalNode = this.nodes[goalIdx];
    const heuristic = (idx: number) => {
      const n = this.nodes[idx];
      return Math.hypot(goalNode.x - n.x, goalNode.z - n.z) * 0.85;
    };

    let heapSize = 0;
    const heapPush = (nodeIdx: number) => {
      let i = heapSize++;
      this.heap[i] = nodeIdx;
      while (i > 0) {
        const parent = (i - 1) >> 1;
        if (this.fScore[this.heap[parent]] <= this.fScore[this.heap[i]]) break;
        const tmp = this.heap[parent];
        this.heap[parent] = this.heap[i];
        this.heap[i] = tmp;
        i = parent;
      }
    };

    const heapPop = (): number => {
      const top = this.heap[0];
      heapSize--;
      if (heapSize > 0) {
        this.heap[0] = this.heap[heapSize];
        let i = 0;
        while (true) {
          const left = i * 2 + 1;
          const right = left + 1;
          let smallest = i;
          if (left < heapSize && this.fScore[this.heap[left]] < this.fScore[this.heap[smallest]]) {
            smallest = left;
          }
          if (right < heapSize && this.fScore[this.heap[right]] < this.fScore[this.heap[smallest]]) {
            smallest = right;
          }
          if (smallest === i) break;
          const tmp = this.heap[i];
          this.heap[i] = this.heap[smallest];
          this.heap[smallest] = tmp;
          i = smallest;
        }
      }
      return top;
    };

    this.gScore[startIdx] = 0;
    this.fScore[startIdx] = heuristic(startIdx);
    this.inOpen[startIdx] = 1;
    heapPush(startIdx);

    let found = false;
    while (heapSize > 0) {
      const current = heapPop();
      if (this.closed[current]) continue;
      if (current === goalIdx) {
        found = true;
        break;
      }
      this.closed[current] = 1;

      const edges = this.adjacency[current];
      const baseG = this.gScore[current];
      for (let i = 0; i < edges.length; i++) {
        const edge = edges[i];
        const nb = edge.toIdx;
        if (this.closed[nb]) continue;

        const tentativeG = baseG + edge.cost;
        if (tentativeG < this.gScore[nb]) {
          this.cameFrom[nb] = current;
          this.gScore[nb] = tentativeG;
          this.fScore[nb] = tentativeG + heuristic(nb);
          this.inOpen[nb] = 1;
          if (heapSize < this.heap.length) {
            heapPush(nb);
          }
        }
      }
    }

    const points: RoutePoint2D[] = [{ x: startX, z: startZ }];

    if (found) {
      const revIdx: number[] = [];
      let cur = goalIdx;
      let guard = 0;
      while (cur !== -1 && guard < this.nodeCount + 4) {
        revIdx.push(cur);
        if (cur === startIdx) break;
        cur = this.cameFrom[cur];
        guard++;
      }
      for (let i = revIdx.length - 1; i >= 0; i--) {
        const n = this.nodes[revIdx[i]];
        const prev = points[points.length - 1];
        if (Math.hypot(n.x - prev.x, n.z - prev.z) >= 2.0) {
          points.push({ x: n.x, z: n.z });
        }
      }
    }

    const last = points[points.length - 1];
    if (Math.hypot(targetX - last.x, targetZ - last.z) >= 1.5) {
      points.push({ x: targetX, z: targetZ });
    }

    // Compute exact total polyline distance in meters
    let totalDist = 0;
    for (let i = 1; i < points.length; i++) {
      totalDist += Math.hypot(points[i].x - points[i - 1].x, points[i].z - points[i - 1].z);
    }

    const route: GPSRoute = {
      points,
      totalDistanceMeters: totalDist,
      targetX,
      targetZ,
    };
    this.activeRoute = route;
    return route;
  }

  /**
   * Reroutes from player's current position to the existing active waypoint.
   */
  public rerouteFrom(playerX: number, playerZ: number): GPSRoute | null {
    if (!this.hasTarget) return null;
    return this.computeRoute(playerX, playerZ, this.lastRouteTargetX, this.lastRouteTargetZ);
  }

  /**
   * Zero-GC evaluation of remaining distance, lateral off-route distance, and arrival (< 20m).
   */
  public evaluateProgress(
    playerX: number,
    playerZ: number,
    out: GPSProgressResult
  ): GPSProgressResult {
    const route = this.activeRoute;
    if (!route || route.points.length < 2) {
      out.remainingMeters = 0;
      out.offRouteMeters = 0;
      out.arrived = false;
      out.closestSegmentIndex = 0;
      return out;
    }

    const distToGoal = Math.hypot(route.targetX - playerX, route.targetZ - playerZ);
    if (distToGoal <= GPS_ARRIVAL_RADIUS_M) {
      out.remainingMeters = distToGoal;
      out.offRouteMeters = 0;
      out.arrived = true;
      out.closestSegmentIndex = route.points.length - 2;
      return out;
    }

    const pts = route.points;
    let bestSeg = 0;
    let bestDistSq = Infinity;
    for (let i = 0; i < pts.length - 1; i++) {
      const dSq = distSqPointToSegment(
        playerX,
        playerZ,
        pts[i].x,
        pts[i].z,
        pts[i + 1].x,
        pts[i + 1].z
      );
      if (dSq < bestDistSq) {
        bestDistSq = dSq;
        bestSeg = i;
      }
    }

    // Sum remaining segments from end of closest segment to target
    let rem = Math.hypot(pts[bestSeg + 1].x - playerX, pts[bestSeg + 1].z - playerZ);
    for (let i = bestSeg + 1; i < pts.length - 1; i++) {
      rem += Math.hypot(pts[i + 1].x - pts[i].x, pts[i + 1].z - pts[i].z);
    }

    out.remainingMeters = rem;
    out.offRouteMeters = Math.sqrt(bestDistSq);
    out.arrived = false;
    out.closestSegmentIndex = bestSeg;
    return out;
  }

  public dispose(): void {
    this.activeRoute = null;
    this.hasTarget = false;
  }
}
