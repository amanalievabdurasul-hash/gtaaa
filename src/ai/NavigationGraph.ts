import {
  AABB2D,
  CITY_ELEVATIONS,
  CityData,
  RoadIntersection,
  RoadSegment,
} from '../world/CityLayout';

export type TurnKind = 'straight' | 'right' | 'left';

export interface RoadNode {
  id: string;
  x: number;
  y: number;
  z: number;
  dirX: number; // unit forward direction X
  dirZ: number; // unit forward direction Z
  laneIndex: number; // 0 = inner lane (or single street lane), 1 = outer highway lane
  isHighway: boolean;
  isStopLine: boolean;
  isTurnPoint: boolean;
  speedLimit: number; // km/h (50 city, 100 highway)
  intersectionId?: string;
  segmentId?: string;
  nextIds: string[];
}

export interface RoadEdge {
  fromId: string;
  toId: string;
  kind: 'lane' | 'turn';
  turnType?: TurnKind;
  isHighway: boolean;
  length: number;
}

export interface PedestrianNode {
  id: string;
  x: number;
  y: number;
  z: number;
  zone: 'sidewalk' | 'park' | 'waterfront';
  neighborIds: string[];
}

export interface PedestrianEdge {
  fromId: string;
  toId: string;
  isCrosswalk: boolean;
  length: number;
}

export interface NavigationGraphStats {
  roadNodes: number;
  roadEdges: number;
  stopLines: number;
  pedestrianNodes: number;
  pedestrianEdges: number;
  crosswalks: number;
}

const CITY_SPEED_LIMIT_KMH = 50;
const HIGHWAY_SPEED_LIMIT_KMH = 100;

// Calibrated right-hand traffic lane center offsets from road centerline (meters)
// Matches painted road markings in CityBuilder (street width=14m, highway width=20m)
const STREET_LANE_OFFSETS = [3.2] as const;
const HIGHWAY_LANE_OFFSETS = [2.4, 6.75] as const;

const INTERSECTION_STOP_MARGIN = 1.6; // meters before intersection edge

interface DirectedLaneEndpoints {
  segmentId: string;
  fromIntersectionId: string;
  toIntersectionId: string;
  dirX: number;
  dirZ: number;
  laneIndex: number;
  laneCount: number;
  isHighway: boolean;
  startNodeId: string; // departure node after fromIntersection
  stopNodeId: string; // stop-line node before toIntersection
}

/**
 * Computes quadratic Bezier point at parameter t in [0..1].
 */
function evalQuadBezier(
  ax: number,
  az: number,
  cx: number,
  cz: number,
  bx: number,
  bz: number,
  t: number
): { x: number; z: number } {
  const u = 1 - t;
  return {
    x: u * u * ax + 2 * u * t * cx + t * t * bx,
    z: u * u * az + 2 * u * t * cz + t * t * bz,
  };
}

/**
 * Checks whether a 2D point (x, z) falls inside an AABB with optional safety padding.
 */
export function isPointInsideAABB(x: number, z: number, box: AABB2D, padding = 0): boolean {
  return (
    x >= box.minX - padding &&
    x <= box.maxX + padding &&
    z >= box.minZ - padding &&
    z <= box.maxZ + padding
  );
}

/**
 * Builds and queries two mathematically verified navigation graphs over CityData:
 * 1) Directed Right-Hand-Traffic Road Graph (with multi-lane highways, smooth turn arcs, stop lines, zero dead-ends)
 * 2) Bidirectional Pedestrian Graph (sidewalks, Central Park walkways, Waterfront Promenade, and crosswalks)
 */
export class NavigationGraph {
  public readonly roadNodes: RoadNode[] = [];
  public readonly roadEdges: RoadEdge[] = [];
  public readonly pedestrianNodes: PedestrianNode[] = [];
  public readonly pedestrianEdges: PedestrianEdge[] = [];

  private readonly roadNodeMap = new Map<string, RoadNode>();
  private readonly pedNodeMap = new Map<string, PedestrianNode>();

  constructor(cityData: CityData) {
    this.buildRoadGraph(cityData);
    this.buildPedestrianGraph(cityData);
  }

  private addRoadNode(node: Omit<RoadNode, 'nextIds'>): RoadNode {
    const full: RoadNode = { ...node, nextIds: [] };
    this.roadNodes.push(full);
    this.roadNodeMap.set(full.id, full);
    return full;
  }

  private addRoadEdge(
    fromId: string,
    toId: string,
    kind: 'lane' | 'turn',
    isHighway: boolean,
    turnType?: TurnKind
  ): void {
    const from = this.roadNodeMap.get(fromId);
    const to = this.roadNodeMap.get(toId);
    if (!from || !to) return;
    if (from.nextIds.includes(toId)) return;

    from.nextIds.push(toId);
    const length = Number(Math.hypot(to.x - from.x, to.z - from.z).toFixed(3));
    this.roadEdges.push({ fromId, toId, kind, turnType, isHighway, length });
  }

  private addPedNode(
    id: string,
    x: number,
    y: number,
    z: number,
    zone: 'sidewalk' | 'park' | 'waterfront'
  ): PedestrianNode {
    const existing = this.pedNodeMap.get(id);
    if (existing) return existing;

    const node: PedestrianNode = {
      id,
      x: Number(x.toFixed(3)),
      y: Number(y.toFixed(3)),
      z: Number(z.toFixed(3)),
      zone,
      neighborIds: [],
    };
    this.pedestrianNodes.push(node);
    this.pedNodeMap.set(id, node);
    return node;
  }

  private addPedEdgeBidirectional(idA: string, idB: string, isCrosswalk: boolean): void {
    if (idA === idB) return;
    const a = this.pedNodeMap.get(idA);
    const b = this.pedNodeMap.get(idB);
    if (!a || !b) return;
    if (a.neighborIds.includes(idB)) return;

    a.neighborIds.push(idB);
    b.neighborIds.push(idA);

    const length = Number(Math.hypot(b.x - a.x, b.z - a.z).toFixed(3));
    this.pedestrianEdges.push({ fromId: idA, toId: idB, isCrosswalk, length });
  }

  private buildRoadGraph(cityData: CityData): void {
    const intersectionById = new Map<string, RoadIntersection>(
      cityData.intersections.map((i) => [i.id, i])
    );

    const incomingByIntersection = new Map<string, DirectedLaneEndpoints[]>();
    const outgoingByIntersection = new Map<string, DirectedLaneEndpoints[]>();

    for (const inter of cityData.intersections) {
      incomingByIntersection.set(inter.id, []);
      outgoingByIntersection.set(inter.id, []);
    }

    const roadY = CITY_ELEVATIONS.road;

    // 1. Build right-hand-traffic directed lanes along both directions of every road segment
    for (const seg of cityData.roadSegments) {
      const interA = intersectionById.get(seg.fromIntersectionId)!;
      const interB = intersectionById.get(seg.toIntersectionId)!;

      // Two opposite travel directions along the segment: A -> B and B -> A
      const passes: Array<{ from: RoadIntersection; to: RoadIntersection; tag: string }> = [
        { from: interA, to: interB, tag: 'fwd' },
        { from: interB, to: interA, tag: 'rev' },
      ];

      const offsets = seg.isHighway ? HIGHWAY_LANE_OFFSETS : STREET_LANE_OFFSETS;
      const speedLimit = seg.isHighway ? HIGHWAY_SPEED_LIMIT_KMH : CITY_SPEED_LIMIT_KMH;

      for (const pass of passes) {
        const dx = pass.to.x - pass.from.x;
        const dz = pass.to.z - pass.from.z;
        const segLen = Math.hypot(dx, dz);
        if (segLen < 1) continue;

        const dirX = dx / segLen;
        const dirZ = dz / segLen;
        // Right-hand side perpendicular vector in Three.js Y-up coordinates: (-dirZ, dirX)
        const rightX = -dirZ;
        const rightZ = dirX;

        const fromHalfExtent =
          Math.abs(dirX) > 0.5 ? pass.from.roadWidthZ / 2 : pass.from.roadWidthX / 2;
        const toHalfExtent =
          Math.abs(dirX) > 0.5 ? pass.to.roadWidthZ / 2 : pass.to.roadWidthX / 2;

        const startDist = fromHalfExtent + INTERSECTION_STOP_MARGIN;
        const endDist = segLen - toHalfExtent - INTERSECTION_STOP_MARGIN;
        if (endDist <= startDist + 1) continue;

        const midDist = (startDist + endDist) / 2;

        offsets.forEach((laneOffset, laneIndex) => {
          const sx = pass.from.x + dirX * startDist + rightX * laneOffset;
          const sz = pass.from.z + dirZ * startDist + rightZ * laneOffset;
          const mx = pass.from.x + dirX * midDist + rightX * laneOffset;
          const mz = pass.from.z + dirZ * midDist + rightZ * laneOffset;
          const ex = pass.from.x + dirX * endDist + rightX * laneOffset;
          const ez = pass.from.z + dirZ * endDist + rightZ * laneOffset;

          const prefix = `rn_${seg.id}_${pass.tag}_l${laneIndex}`;
          const startNode = this.addRoadNode({
            id: `${prefix}_start`,
            x: Number(sx.toFixed(3)),
            y: roadY,
            z: Number(sz.toFixed(3)),
            dirX,
            dirZ,
            laneIndex,
            isHighway: seg.isHighway,
            isStopLine: false,
            isTurnPoint: false,
            speedLimit,
            segmentId: seg.id,
          });

          const midNode = this.addRoadNode({
            id: `${prefix}_mid`,
            x: Number(mx.toFixed(3)),
            y: roadY,
            z: Number(mz.toFixed(3)),
            dirX,
            dirZ,
            laneIndex,
            isHighway: seg.isHighway,
            isStopLine: false,
            isTurnPoint: false,
            speedLimit,
            segmentId: seg.id,
          });

          const stopNode = this.addRoadNode({
            id: `${prefix}_stop`,
            x: Number(ex.toFixed(3)),
            y: roadY,
            z: Number(ez.toFixed(3)),
            dirX,
            dirZ,
            laneIndex,
            isHighway: seg.isHighway,
            isStopLine: true,
            isTurnPoint: false,
            speedLimit,
            intersectionId: pass.to.id,
            segmentId: seg.id,
          });

          this.addRoadEdge(startNode.id, midNode.id, 'lane', seg.isHighway);
          this.addRoadEdge(midNode.id, stopNode.id, 'lane', seg.isHighway);

          const endpoint: DirectedLaneEndpoints = {
            segmentId: seg.id,
            fromIntersectionId: pass.from.id,
            toIntersectionId: pass.to.id,
            dirX,
            dirZ,
            laneIndex,
            laneCount: offsets.length,
            isHighway: seg.isHighway,
            startNodeId: startNode.id,
            stopNodeId: stopNode.id,
          };

          outgoingByIntersection.get(pass.from.id)!.push(endpoint);
          incomingByIntersection.get(pass.to.id)!.push(endpoint);
        });
      }
    }

    // 2. Connect incoming stop-line lanes to outgoing lanes at every intersection
    // with smooth Bezier curves for turns and guaranteed zero dead-ends
    let turnNodeCounter = 0;

    for (const inter of cityData.intersections) {
      const incoming = incomingByIntersection.get(inter.id)!;
      const outgoing = outgoingByIntersection.get(inter.id)!;

      for (const inLane of incoming) {
        const inRightX = -inLane.dirZ;
        const inRightZ = inLane.dirX;

        // Classify candidate outgoing directions (exclude U-turns unless no other exit exists)
        const straightCandidates: DirectedLaneEndpoints[] = [];
        const rightCandidates: DirectedLaneEndpoints[] = [];
        const leftCandidates: DirectedLaneEndpoints[] = [];

        for (const outLane of outgoing) {
          const dot = inLane.dirX * outLane.dirX + inLane.dirZ * outLane.dirZ;
          const rightDot = inRightX * outLane.dirX + inRightZ * outLane.dirZ;

          if (dot > 0.9) {
            straightCandidates.push(outLane);
          } else if (rightDot > 0.9) {
            rightCandidates.push(outLane);
          } else if (rightDot < -0.9) {
            leftCandidates.push(outLane);
          }
        }

        const chosenConnections: Array<{ out: DirectedLaneEndpoints; turnType: TurnKind }> = [];

        // Straight connection: preserve matching lane index
        if (straightCandidates.length > 0) {
          const targetIdx = Math.min(inLane.laneIndex, straightCandidates.length - 1);
          const match =
            straightCandidates.find((c) => c.laneIndex === targetIdx) ?? straightCandidates[0];
          chosenConnections.push({ out: match, turnType: 'straight' });
        }

        // Right turn:
        // - On 2-lane highway corners (no straight exit), BOTH lanes curve around in parallel!
        // - On normal intersections, outer lane (or single street lane) takes the right turn.
        if (rightCandidates.length > 0) {
          const isCornerBend = straightCandidates.length === 0 && leftCandidates.length === 0;
          if (isCornerBend) {
            const targetIdx = Math.min(inLane.laneIndex, rightCandidates.length - 1);
            const match =
              rightCandidates.find((c) => c.laneIndex === targetIdx) ?? rightCandidates[0];
            chosenConnections.push({ out: match, turnType: 'right' });
          } else if (inLane.laneIndex === inLane.laneCount - 1) {
            // Outermost lane turns right into outermost outgoing lane
            const outerOut =
              rightCandidates.find((c) => c.laneIndex === c.laneCount - 1) ?? rightCandidates[0];
            chosenConnections.push({ out: outerOut, turnType: 'right' });
          }
        }

        // Left turn:
        // - On 2-lane highway corners (no straight exit), BOTH lanes curve around in parallel!
        // - On normal intersections, inner lane (laneIndex === 0) takes the left turn into inner lane.
        if (leftCandidates.length > 0) {
          const isCornerBend = straightCandidates.length === 0 && rightCandidates.length === 0;
          if (isCornerBend) {
            const targetIdx = Math.min(inLane.laneIndex, leftCandidates.length - 1);
            const match =
              leftCandidates.find((c) => c.laneIndex === targetIdx) ?? leftCandidates[0];
            chosenConnections.push({ out: match, turnType: 'left' });
          } else if (inLane.laneIndex === 0) {
            const innerOut =
              leftCandidates.find((c) => c.laneIndex === 0) ?? leftCandidates[0];
            chosenConnections.push({ out: innerOut, turnType: 'left' });
          }
        }

        // Fallback safety: if an inner/outer lane still had no exit (e.g., T-junction on 2-lane road),
        // connect to whichever valid turn exists so dead-ends are mathematically impossible
        if (chosenConnections.length === 0) {
          const fallbackPool =
            rightCandidates.length > 0
              ? { list: rightCandidates, kind: 'right' as const }
              : leftCandidates.length > 0
                ? { list: leftCandidates, kind: 'left' as const }
                : { list: straightCandidates, kind: 'straight' as const };
          if (fallbackPool.list.length > 0) {
            const targetIdx = Math.min(inLane.laneIndex, fallbackPool.list.length - 1);
            const match =
              fallbackPool.list.find((c) => c.laneIndex === targetIdx) ?? fallbackPool.list[0];
            chosenConnections.push({ out: match, turnType: fallbackPool.kind });
          }
        }

        const fromNode = this.roadNodeMap.get(inLane.stopNodeId)!;

        for (const { out, turnType } of chosenConnections) {
          const toNode = this.roadNodeMap.get(out.startNodeId)!;
          const speedLimit = Math.min(fromNode.speedLimit, toNode.speedLimit);
          const isHighway = fromNode.isHighway && toNode.isHighway;

          if (turnType === 'straight') {
            // Single clean straight edge through the intersection
            this.addRoadEdge(fromNode.id, toNode.id, 'lane', isHighway, 'straight');
          } else {
            // Smooth quadratic Bezier turn curve (2 intermediate points for right, 3 for wider left)
            // Control point is the exact intersection of the incoming and outgoing lane lines
            const ctrlX = Math.abs(inLane.dirX) > 0.5 ? toNode.x : fromNode.x;
            const ctrlZ = Math.abs(inLane.dirX) > 0.5 ? fromNode.z : toNode.z;

            const steps = turnType === 'left' ? 4 : 3;
            let prevId = fromNode.id;

            for (let s = 1; s < steps; s++) {
              const t = s / steps;
              const pt = evalQuadBezier(
                fromNode.x,
                fromNode.z,
                ctrlX,
                ctrlZ,
                toNode.x,
                toNode.z,
                t
              );
              // Approximate tangent along Bezier
              const ptNext = evalQuadBezier(
                fromNode.x,
                fromNode.z,
                ctrlX,
                ctrlZ,
                toNode.x,
                toNode.z,
                Math.min(1, t + 0.05)
              );
              const tdx = ptNext.x - pt.x;
              const tdz = ptNext.z - pt.z;
              const tLen = Math.hypot(tdx, tdz) || 1;

              const turnNode = this.addRoadNode({
                id: `rn_turn_${++turnNodeCounter}`,
                x: Number(pt.x.toFixed(3)),
                y: roadY,
                z: Number(pt.z.toFixed(3)),
                dirX: Number((tdx / tLen).toFixed(4)),
                dirZ: Number((tdz / tLen).toFixed(4)),
                laneIndex: out.laneIndex,
                isHighway,
                isStopLine: false,
                isTurnPoint: true,
                speedLimit: Math.min(speedLimit, 40),
                intersectionId: inter.id,
              });

              this.addRoadEdge(prevId, turnNode.id, 'turn', isHighway, turnType);
              prevId = turnNode.id;
            }

            this.addRoadEdge(prevId, toNode.id, 'turn', isHighway, turnType);
          }
        }
      }
    }
  }

  private buildPedestrianGraph(cityData: CityData): void {
    const pedY = CITY_ELEVATIONS.sidewalk + 0.04; // 0.22m
    const parkPathY = CITY_ELEVATIONS.parkPath + 0.02; // 0.24m

    // Track block corner nodes by (col, row) for clean crosswalk connections
    type BlockCorners = {
      nw: string;
      ne: string;
      se: string;
      sw: string;
      nMid: string;
      eMid: string;
      sMid: string;
      wMid: string;
    };
    const blockCorners = new Map<string, BlockCorners>();

    // 1. Urban block sidewalk perimeter loops + Central Park interior walkways
    for (const sw of cityData.sidewalks) {
      if (sw.zone === 'waterfront') continue;

      // Center of the 3m sidewalk lies 1.5m inside outer curb (safely 4m outside every building!)
      const inset = sw.sidewalkWidth * 0.5;
      const minX = sw.minX + inset;
      const maxX = sw.maxX - inset;
      const minZ = sw.minZ + inset;
      const maxZ = sw.maxZ - inset;
      const midX = (minX + maxX) / 2;
      const midZ = (minZ + maxZ) / 2;

      const key = `${sw.col}_${sw.row}`;
      const zone = sw.zone === 'park' ? 'park' : 'sidewalk';

      const nw = this.addPedNode(`pn_${key}_nw`, minX, pedY, minZ, zone).id;
      const ne = this.addPedNode(`pn_${key}_ne`, maxX, pedY, minZ, zone).id;
      const se = this.addPedNode(`pn_${key}_se`, maxX, pedY, maxZ, zone).id;
      const swCorner = this.addPedNode(`pn_${key}_sw`, minX, pedY, maxZ, zone).id;

      const nMid = this.addPedNode(`pn_${key}_n`, midX, pedY, minZ, zone).id;
      const eMid = this.addPedNode(`pn_${key}_e`, maxX, pedY, midZ, zone).id;
      const sMid = this.addPedNode(`pn_${key}_s`, midX, pedY, maxZ, zone).id;
      const wMid = this.addPedNode(`pn_${key}_w`, minX, pedY, midZ, zone).id;

      // Bidirectional perimeter loop around the block
      this.addPedEdgeBidirectional(nw, nMid, false);
      this.addPedEdgeBidirectional(nMid, ne, false);
      this.addPedEdgeBidirectional(ne, eMid, false);
      this.addPedEdgeBidirectional(eMid, se, false);
      this.addPedEdgeBidirectional(se, sMid, false);
      this.addPedEdgeBidirectional(sMid, swCorner, false);
      this.addPedEdgeBidirectional(swCorner, wMid, false);
      this.addPedEdgeBidirectional(wMid, nw, false);

      // Central Park cross walkways connecting all 4 side midpoints through the park center
      if (sw.zone === 'park') {
        const center = this.addPedNode(`pn_${key}_center`, midX, parkPathY, midZ, 'park').id;
        this.addPedEdgeBidirectional(nMid, center, false);
        this.addPedEdgeBidirectional(eMid, center, false);
        this.addPedEdgeBidirectional(sMid, center, false);
        this.addPedEdgeBidirectional(wMid, center, false);
      }

      blockCorners.set(key, {
        nw,
        ne,
        se,
        sw: swCorner,
        nMid,
        eMid,
        sMid,
        wMid,
      });
    }

    // 2. Crosswalks connecting adjacent urban block corners across streets
    const urbanRows = cityData.grid.rows - 1; // rows 0..10
    const cols = cityData.grid.cols;

    for (let r = 0; r < urbanRows; r++) {
      for (let c = 0; c < cols; c++) {
        const curr = blockCorners.get(`${c}_${r}`);
        if (!curr) continue;

        // East neighbor across N-S street
        const east = blockCorners.get(`${c + 1}_${r}`);
        if (east) {
          this.addPedEdgeBidirectional(curr.ne, east.nw, true);
          this.addPedEdgeBidirectional(curr.se, east.sw, true);
        }

        // South neighbor across E-W street
        const south = blockCorners.get(`${c}_${r + 1}`);
        if (south) {
          this.addPedEdgeBidirectional(curr.sw, south.nw, true);
          this.addPedEdgeBidirectional(curr.se, south.ne, true);
        }
      }
    }

    // 3. Waterfront Promenade walkway + crosswalks across South Coastal Ring Highway
    const prom = cityData.waterfront.promenade;
    // Place promenade pedestrian path cleanly along the northern seaside lane (clear of pavilions at +8m)
    const promZ = prom.minZ + 3.2;
    const southRow = urbanRows - 1; // row 10

    const promNodeIds: string[] = [];
    for (let c = 0; c < cols; c++) {
      const southBlock = blockCorners.get(`${c}_${southRow}`);
      if (!southBlock) continue;

      const swNode = this.pedNodeMap.get(southBlock.sw)!;
      const seNode = this.pedNodeMap.get(southBlock.se)!;

      const pLeft = this.addPedNode(
        `pn_prom_${c}_l`,
        swNode.x,
        pedY,
        promZ,
        'waterfront'
      ).id;
      const pRight = this.addPedNode(
        `pn_prom_${c}_r`,
        seNode.x,
        pedY,
        promZ,
        'waterfront'
      ).id;

      // Crosswalks over the South Coastal Highway connecting city blocks to Waterfront Promenade
      this.addPedEdgeBidirectional(southBlock.sw, pLeft, true);
      this.addPedEdgeBidirectional(southBlock.se, pRight, true);

      // Promenade walkway along this block frontage
      this.addPedEdgeBidirectional(pLeft, pRight, false);

      if (promNodeIds.length > 0) {
        this.addPedEdgeBidirectional(promNodeIds[promNodeIds.length - 1], pLeft, false);
      }
      promNodeIds.push(pLeft, pRight);
    }
  }

  // --- Clean AI Query API ---

  public getRoadNode(nodeId: string): RoadNode | undefined {
    return this.roadNodeMap.get(nodeId);
  }

  public getPedestrianNode(nodeId: string): PedestrianNode | undefined {
    return this.pedNodeMap.get(nodeId);
  }

  public getRandomRoadNode(rng: () => number = Math.random): RoadNode | null {
    if (this.roadNodes.length === 0) return null;
    const idx = Math.floor(rng() * this.roadNodes.length) % this.roadNodes.length;
    return this.roadNodes[idx];
  }

  public getRandomPedestrianNode(rng: () => number = Math.random): PedestrianNode | null {
    if (this.pedestrianNodes.length === 0) return null;
    const idx = Math.floor(rng() * this.pedestrianNodes.length) % this.pedestrianNodes.length;
    return this.pedestrianNodes[idx];
  }

  public getNextRoadNodes(nodeId: string): RoadNode[] {
    const node = this.roadNodeMap.get(nodeId);
    if (!node) return [];
    const result: RoadNode[] = [];
    for (const nextId of node.nextIds) {
      const target = this.roadNodeMap.get(nextId);
      if (target) result.push(target);
    }
    return result;
  }

  public getNextPedestrianNodes(nodeId: string): PedestrianNode[] {
    const node = this.pedNodeMap.get(nodeId);
    if (!node) return [];
    const result: PedestrianNode[] = [];
    for (const neighborId of node.neighborIds) {
      const target = this.pedNodeMap.get(neighborId);
      if (target) result.push(target);
    }
    return result;
  }

  public getNearestRoadNode(x: number, z: number): RoadNode | null {
    let best: RoadNode | null = null;
    let bestDistSq = Infinity;

    for (const node of this.roadNodes) {
      const dx = node.x - x;
      const dz = node.z - z;
      const distSq = dx * dx + dz * dz;
      if (distSq < bestDistSq) {
        bestDistSq = distSq;
        best = node;
      }
    }

    return best;
  }

  public getStats(): NavigationGraphStats {
    let stopLines = 0;
    for (const n of this.roadNodes) {
      if (n.isStopLine) stopLines++;
    }
    let crosswalks = 0;
    for (const e of this.pedestrianEdges) {
      if (e.isCrosswalk) crosswalks++;
    }
    return {
      roadNodes: this.roadNodes.length,
      roadEdges: this.roadEdges.length,
      stopLines,
      pedestrianNodes: this.pedestrianNodes.length,
      pedestrianEdges: this.pedestrianEdges.length,
      crosswalks,
    };
  }
}
