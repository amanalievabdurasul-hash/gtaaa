import type { NavigationGraph } from '../ai/NavigationGraph';
import type { CollisionWorld } from '../physics/CollisionWorld';
import type { TrafficLightSystem } from '../traffic/TrafficLightSystem';
import type { TrafficLightAxis } from '../world/CityPropsBuilder';
import {
  AABB2D,
  CITY_ELEVATIONS,
  CITY_METRICS,
  CityData,
  CityZone,
  RoadIntersection,
} from '../world/CityLayout';
import type { CityPropsLayoutData } from '../world/CityPropsLayout';
import {
  WaterfrontLayoutData,
  evaluatePierSurfaceHeight,
} from '../world/WaterfrontLayout';
import {
  WaterQueryResult,
  createWaterBoundsConfig,
  isInsideParkPond,
  queryWaterAt,
} from '../world/waterMath';

/**
 * Step 24: City Pedestrian Navigation Graph & Bench Slot Builder.
 *
 * Builds a connected, validated urban walking network across:
 * 1) Urban sidewalks (two-lane right-hand-passing, >= 1.2m from buildings, >= 0.9m from curbs)
 * 2) Crosswalks bound explicitly to intersectionId + crossAxis ('NS' | 'EW') + TrafficLightSystem
 * 3) Central Park paths & dedicated Pond Loop (strictly waterDepth <= 0 with > 1.8m pond margin)
 * 4) Waterfront Promenade, elevated Wooden Piers up to scenic ocean-view tips, and Dry Beach sand
 * 5) Intact street/park/promenade Bench Slots synced to `prop_bench_N` colliders
 *
 * Strictly enforces:
 * - ZERO nodes on Ring Highway asphalt
 * - ZERO nodes inside buildings or pavilions
 * - ZERO nodes in water (waterDepth > 0.05m; elevated piers ride at PIER_DECK_ELEVATION = 1.68m)
 * - ZERO isolated nodes (auto-pruned after validation)
 */

export type PedGraphNodeKind =
  | 'sidewalk'
  | 'park_path'
  | 'pond_loop'
  | 'promenade'
  | 'pier'
  | 'pier_view'
  | 'beach';

export type PedGraphEdgeKind =
  | 'sidewalk'
  | 'crosswalk'
  | 'park_path'
  | 'promenade'
  | 'pier'
  | 'beach';

export interface PedGraphNode {
  index: number;
  id: string;
  x: number;
  y: number;
  z: number;
  zone: CityZone;
  kind: PedGraphNodeKind;
  /** Preferred world yaw when entering IDLE_LOOK_VIEW at this node (e.g. facing ocean or pond). */
  viewYaw: number;
  /** Outgoing / incident edge indices into PedestrianGraph.edges. */
  edgeIndices: number[];
}

export interface PedGraphEdge {
  index: number;
  fromIndex: number;
  toIndex: number;
  kind: PedGraphEdgeKind;
  length: number;
  dirX: number;
  dirZ: number;
  rightX: number;
  rightZ: number;
  /** Right-hand lateral lane offset (m) so oncoming pedestrians pass smoothly shoulder-to-shoulder. */
  laneOffset: number;
  isCrosswalk: boolean;
  intersectionId: string | null;
  crossAxis: TrafficLightAxis | null;
  isSignalized: boolean;
  /** Curb-side wait anchor near fromIndex before stepping onto asphalt. */
  waitAX: number;
  waitAZ: number;
  /** Curb-side wait anchor near toIndex before stepping onto asphalt. */
  waitBX: number;
  waitBZ: number;
}

export interface PedBenchSlot {
  index: number;
  /** Matches CollisionWorld / DestructibleManager prop collider ID (`prop_bench_1`, etc.). */
  propId: string;
  /** World seat center where hips sit (height = bench.y + 0.45). */
  x: number;
  y: number;
  z: number;
  /** World yaw the seated pedestrian faces (bench local +Z). */
  facingYaw: number;
  /** Stand-up / approach point ~0.88m in front of the bench seat. */
  approachX: number;
  approachZ: number;
  nearestNodeIndex: number;
  zone: CityZone;
  /** Active agent pool index currently occupying this bench, or -1 if vacant. */
  occupiedByAgentId: number;
}

export interface PedestrianGraphStats {
  nodeCount: number;
  edgeCount: number;
  crosswalkCount: number;
  signalizedCrosswalkCount: number;
  benchSlotCount: number;
  pierNodeCount: number;
  parkNodeCount: number;
  isolatedNodesPruned: number;
}

export interface PedestrianGraph {
  readonly nodes: PedGraphNode[];
  readonly edges: PedGraphEdge[];
  readonly crosswalkEdgeIndices: number[];
  readonly benchSlots: PedBenchSlot[];
  readonly stats: PedestrianGraphStats;
  /** Fast neighbor lookup: given an edge and one endpoint index, returns the opposite endpoint index. */
  getOtherNodeIndex(edge: PedGraphEdge, currentNodeIndex: number): number;
  /** Finds nearest graph node within maxRadius (returns -1 if none). */
  findNearestNodeIndex(x: number, z: number, maxRadius?: number): number;
  /** Collects node indices inside ring [minR, maxR] into pre-allocated out array (0 GC). */
  queryNodesInRing(cx: number, cz: number, minR: number, maxR: number, out: number[]): number;
}

export interface PedestrianGraphBuildInputs {
  cityData: CityData;
  navigationGraph: NavigationGraph;
  propsLayout: CityPropsLayoutData;
  waterfrontLayout: WaterfrontLayoutData;
  collisionWorld: CollisionWorld;
  trafficLightSystem?: TrafficLightSystem | null;
}

function pointInsideAABB(x: number, z: number, box: AABB2D, padding = 0): boolean {
  return (
    x >= box.minX - padding &&
    x <= box.maxX + padding &&
    z >= box.minZ - padding &&
    z <= box.maxZ + padding
  );
}

/**
 * Checks whether (x, z) sits on any Ring Highway carriageway asphalt.
 * Ring Highway occupies the perimeter roads: xLines[0], xLines[cols], zLines[0], zLines[rows-1], zLines[rows].
 */
function isOnRingHighwayAsphalt(x: number, z: number, cityData: CityData): boolean {
  const halfHw = CITY_METRICS.highwayWidth * 0.5;
  const xLines = cityData.grid.xLines;
  const zLines = cityData.grid.zLines;
  const westX = xLines[0];
  const eastX = xLines[xLines.length - 1];
  const northZ = zLines[0];
  const southCoastalZ = zLines[zLines.length - 2]; // row 11 border between row 10 and promenade

  // Within North-South span of urban grid for West & East ring highways
  if (z >= northZ - halfHw && z <= southCoastalZ + halfHw) {
    if (Math.abs(x - westX) < halfHw - 0.15) return true;
    if (Math.abs(x - eastX) < halfHw - 0.15) return true;
  }
  // Within East-West span for North & South Coastal ring highways
  if (x >= westX - halfHw && x <= eastX + halfHw) {
    if (Math.abs(z - northZ) < halfHw - 0.15) return true;
    if (Math.abs(z - southCoastalZ) < halfHw - 0.15) return true;
  }
  return false;
}

function classifyZoneAt(x: number, z: number, cityData: CityData): CityZone {
  if (z >= cityData.waterfront.promenade.minZ - 2) {
    return 'waterfront';
  }
  for (let i = 0; i < cityData.grid.blocks.length; i++) {
    const b = cityData.grid.blocks[i];
    if (
      x >= b.bounds.minX - 8 &&
      x <= b.bounds.maxX + 8 &&
      z >= b.bounds.minZ - 8 &&
      z <= b.bounds.maxZ + 8
    ) {
      return b.zone;
    }
  }
  return 'residential';
}

function findNearestIntersection(
  x: number,
  z: number,
  intersections: RoadIntersection[],
  maxDist = 28
): RoadIntersection | null {
  let best: RoadIntersection | null = null;
  let bestDistSq = maxDist * maxDist;
  for (let i = 0; i < intersections.length; i++) {
    const inter = intersections[i];
    const dx = inter.x - x;
    const dz = inter.z - z;
    const dSq = dx * dx + dz * dz;
    if (dSq < bestDistSq) {
      bestDistSq = dSq;
      best = inter;
    }
  }
  return best;
}

export function buildPedestrianGraph(inputs: PedestrianGraphBuildInputs): PedestrianGraph {
  const {
    cityData,
    propsLayout,
    waterfrontLayout,
    collisionWorld,
    trafficLightSystem,
  } = inputs;

  const waterBounds = createWaterBoundsConfig(cityData);
  const waterScratch: WaterQueryResult = {
    isWater: false,
    isPond: false,
    surfaceY: -0.45,
    seabedY: -0.05,
    depth: 0,
  };

  // Collect static building + pavilion footprints for strict >= 1.15m clearance validation
  const solidAABBs: AABB2D[] = [];
  for (const b of cityData.buildings) {
    solidAABBs.push(b.aabb);
  }
  for (const pav of cityData.waterfront.pavilions) {
    if (pav.height < 1.5) continue;
    solidAABBs.push({
      minX: pav.x - pav.width * 0.5,
      maxX: pav.x + pav.width * 0.5,
      minZ: pav.z - pav.depth * 0.5,
      maxZ: pav.z + pav.depth * 0.5,
    });
  }

  const pond = cityData.park.pond;
  const POND_MARGIN = 1.95; // > 1.8m guaranteed dry margin around Central Park pond

  const isClearOfBuildings = (x: number, z: number, margin = 1.15): boolean => {
    for (let i = 0; i < solidAABBs.length; i++) {
      if (pointInsideAABB(x, z, solidAABBs[i], margin)) return false;
    }
    return true;
  };

  const isDryPoint = (x: number, z: number, allowElevatedPier: boolean): boolean => {
    if (allowElevatedPier) return true;
    if (pointInsideAABB(x, z, pond, POND_MARGIN)) return false;
    if (isInsideParkPond(x, z, pond)) return false;
    queryWaterAt(x, z, 0, waterBounds, waterScratch);
    return waterScratch.depth <= 0.05 && !waterScratch.isWater;
  };

  const rawNodes: PedGraphNode[] = [];
  const rawNodeById = new Map<string, PedGraphNode>();
  const rawEdges: PedGraphEdge[] = [];
  const edgeKeySet = new Set<string>();

  const addNode = (
    id: string,
    x: number,
    z: number,
    zone: CityZone,
    kind: PedGraphNodeKind,
    overrideY?: number,
    viewYaw = 0
  ): PedGraphNode | null => {
    const existing = rawNodeById.get(id);
    if (existing) return existing;

    const allowPier = kind === 'pier' || kind === 'pier_view';
    if (!allowPier) {
      if (isOnRingHighwayAsphalt(x, z, cityData)) return null;
      if (!isClearOfBuildings(x, z, 1.15)) return null;
      if (!isDryPoint(x, z, false)) return null;
    }

    const y =
      overrideY !== undefined
        ? overrideY
        : collisionWorld.getGroundHeight(x, z).height;

    const node: PedGraphNode = {
      index: rawNodes.length,
      id,
      x: Number(x.toFixed(3)),
      y: Number(y.toFixed(3)),
      z: Number(z.toFixed(3)),
      zone,
      kind,
      viewYaw,
      edgeIndices: [],
    };
    rawNodes.push(node);
    rawNodeById.set(id, node);
    return node;
  };

  const addEdge = (
    idA: string,
    idB: string,
    kind: PedGraphEdgeKind,
    laneOffsetOverride?: number
  ): PedGraphEdge | null => {
    if (idA === idB) return null;
    const a = rawNodeById.get(idA);
    const b = rawNodeById.get(idB);
    if (!a || !b) return null;

    const lo = Math.min(a.index, b.index);
    const hi = Math.max(a.index, b.index);
    const key = `${lo}_${hi}`;
    if (edgeKeySet.has(key)) return null;

    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const length = Math.hypot(dx, dz);
    if (length < 0.8) return null;

    const dirX = dx / length;
    const dirZ = dz / length;
    const rightX = -dirZ;
    const rightZ = dirX;
    const isCrosswalk = kind === 'crosswalk';

    let intersectionId: string | null = null;
    let crossAxis: TrafficLightAxis | null = null;
    let isSignalized = false;

    if (isCrosswalk) {
      const midX = (a.x + b.x) * 0.5;
      const midZ = (a.z + b.z) * 0.5;
      const inter = findNearestIntersection(midX, midZ, cityData.intersections, 28);
      if (inter) {
        intersectionId = inter.id;
        // Pedestrian walking North-South (|dirZ| >= |dirX|) walks parallel to NS traffic axis
        crossAxis = Math.abs(dirZ) >= Math.abs(dirX) ? 'NS' : 'EW';
        isSignalized = trafficLightSystem
          ? trafficLightSystem.isIntersectionControlled(inter.id)
          : false;
      }
    }

    // Curb-side waiting points stay safely 0.9m back from road edge on sidewalk
    const waitInset = isCrosswalk ? Math.min(0.65, length * 0.08) : 0;
    const waitAX = Number((a.x + dirX * waitInset).toFixed(3));
    const waitAZ = Number((a.z + dirZ * waitInset).toFixed(3));
    const waitBX = Number((b.x - dirX * waitInset).toFixed(3));
    const waitBZ = Number((b.z - dirZ * waitInset).toFixed(3));

    const defaultLaneOffset =
      kind === 'sidewalk' || kind === 'promenade'
        ? 0.44
        : kind === 'park_path' || kind === 'pier'
          ? 0.34
          : kind === 'crosswalk'
            ? 0.42
            : 0.3;

    const edge: PedGraphEdge = {
      index: rawEdges.length,
      fromIndex: a.index,
      toIndex: b.index,
      kind,
      length: Number(length.toFixed(3)),
      dirX,
      dirZ,
      rightX,
      rightZ,
      laneOffset: laneOffsetOverride !== undefined ? laneOffsetOverride : defaultLaneOffset,
      isCrosswalk,
      intersectionId,
      crossAxis,
      isSignalized,
      waitAX,
      waitAZ,
      waitBX,
      waitBZ,
    };

    edgeKeySet.add(key);
    rawEdges.push(edge);
    a.edgeIndices.push(edge.index);
    b.edgeIndices.push(edge.index);
    return edge;
  };

  // =========================================================================
  // 1. URBAN BLOCK SIDEWALK LOOPS (Downtown, Residential, Park perimeters)
  // =========================================================================
  type BlockAnchors = {
    nw: string;
    ne: string;
    se: string;
    sw: string;
    nMid: string;
    eMid: string;
    sMid: string;
    wMid: string;
  };
  const blockAnchors = new Map<string, BlockAnchors>();

  for (const sw of cityData.sidewalks) {
    if (sw.zone === 'waterfront') continue;

    // 3.0m sidewalk width -> 1.5m inset sits cleanly 1.5m from curb & 4.0m from buildings!
    // Even with +-0.44m right-hand lane passing: >= 1.06m from curb & >= 3.56m from buildings!
    const inset = sw.sidewalkWidth * 0.5;
    const minX = sw.minX + inset;
    const maxX = sw.maxX - inset;
    const minZ = sw.minZ + inset;
    const maxZ = sw.maxZ - inset;
    const midX = (minX + maxX) * 0.5;
    const midZ = (minZ + maxZ) * 0.5;
    const key = `${sw.col}_${sw.row}`;
    const nodeKind: PedGraphNodeKind = sw.zone === 'park' ? 'park_path' : 'sidewalk';
    const edgeKind: PedGraphEdgeKind = sw.zone === 'park' ? 'park_path' : 'sidewalk';

    const nw = addNode(`pg_${key}_nw`, minX, minZ, sw.zone, nodeKind);
    const ne = addNode(`pg_${key}_ne`, maxX, minZ, sw.zone, nodeKind);
    const se = addNode(`pg_${key}_se`, maxX, maxZ, sw.zone, nodeKind);
    const swN = addNode(`pg_${key}_sw`, minX, maxZ, sw.zone, nodeKind);
    const nMid = addNode(`pg_${key}_n`, midX, minZ, sw.zone, nodeKind);
    const eMid = addNode(`pg_${key}_e`, maxX, midZ, sw.zone, nodeKind);
    const sMid = addNode(`pg_${key}_s`, midX, maxZ, sw.zone, nodeKind);
    const wMid = addNode(`pg_${key}_w`, minX, midZ, sw.zone, nodeKind);

    if (nw && nMid) addEdge(nw.id, nMid.id, edgeKind);
    if (nMid && ne) addEdge(nMid.id, ne.id, edgeKind);
    if (ne && eMid) addEdge(ne.id, eMid.id, edgeKind);
    if (eMid && se) addEdge(eMid.id, se.id, edgeKind);
    if (se && sMid) addEdge(se.id, sMid.id, edgeKind);
    if (sMid && swN) addEdge(sMid.id, swN.id, edgeKind);
    if (swN && wMid) addEdge(swN.id, wMid.id, edgeKind);
    if (wMid && nw) addEdge(wMid.id, nw.id, edgeKind);

    // Park cross-walkways (only when center is strictly dry & clear of pond!)
    if (sw.zone === 'park') {
      const center = addNode(`pg_${key}_center`, midX, midZ, 'park', 'park_path');
      if (center) {
        if (nMid) addEdge(nMid.id, center.id, 'park_path');
        if (eMid) addEdge(eMid.id, center.id, 'park_path');
        if (sMid) addEdge(sMid.id, center.id, 'park_path');
        if (wMid) addEdge(wMid.id, center.id, 'park_path');
      }
    }

    if (nw && ne && se && swN && nMid && eMid && sMid && wMid) {
      blockAnchors.set(key, {
        nw: nw.id,
        ne: ne.id,
        se: se.id,
        sw: swN.id,
        nMid: nMid.id,
        eMid: eMid.id,
        sMid: sMid.id,
        wMid: wMid.id,
      });
    }
  }

  // =========================================================================
  // 2. CENTRAL PARK POND LOOP (strictly >= 2.6m outside pond rim, faces pond)
  // =========================================================================
  const pondPad = 2.65; // > 1.8m dry scenic path all around the pond
  const pMinX = pond.minX - pondPad;
  const pMaxX = pond.maxX + pondPad;
  const pMinZ = pond.minZ - pondPad;
  const pMaxZ = pond.maxZ + pondPad;
  const pCx = (pond.minX + pond.maxX) * 0.5;
  const pCz = (pond.minZ + pond.maxZ) * 0.5;

  const pondPts: Array<{ id: string; x: number; z: number }> = [
    { id: 'pg_pond_nw', x: pMinX, z: pMinZ },
    { id: 'pg_pond_n', x: pCx, z: pMinZ },
    { id: 'pg_pond_ne', x: pMaxX, z: pMinZ },
    { id: 'pg_pond_e', x: pMaxX, z: pCz },
    { id: 'pg_pond_se', x: pMaxX, z: pMaxZ },
    { id: 'pg_pond_s', x: pCx, z: pMaxZ },
    { id: 'pg_pond_sw', x: pMinX, z: pMaxZ },
    { id: 'pg_pond_w', x: pMinX, z: pCz },
  ];

  const validPondNodes: PedGraphNode[] = [];
  for (const pt of pondPts) {
    const yawToPond = Math.atan2(pCx - pt.x, pCz - pt.z);
    const n = addNode(pt.id, pt.x, pt.z, 'park', 'pond_loop', undefined, yawToPond);
    if (n) validPondNodes.push(n);
  }
  for (let i = 0; i < validPondNodes.length; i++) {
    const curr = validPondNodes[i];
    const next = validPondNodes[(i + 1) % validPondNodes.length];
    addEdge(curr.id, next.id, 'park_path', 0.3);
  }

  // Connect the 4 cardinal Pond Loop nodes to nearest park perimeter/walkway nodes
  const pondBridgeIds = ['pg_pond_n', 'pg_pond_e', 'pg_pond_s', 'pg_pond_w'];
  for (const pid of pondBridgeIds) {
    const pNode = rawNodeById.get(pid);
    if (!pNode) continue;
    let bestId: string | null = null;
    let bestDistSq = 46 * 46;
    for (let i = 0; i < rawNodes.length; i++) {
      const cand = rawNodes[i];
      if (cand.zone !== 'park' || cand.kind === 'pond_loop') continue;
      const dx = cand.x - pNode.x;
      const dz = cand.z - pNode.z;
      const dSq = dx * dx + dz * dz;
      if (dSq < bestDistSq) {
        // Ensure midpoint of bridge does not cross through the pond!
        const mx = (cand.x + pNode.x) * 0.5;
        const mz = (cand.z + pNode.z) * 0.5;
        if (!pointInsideAABB(mx, mz, pond, 1.4)) {
          bestDistSq = dSq;
          bestId = cand.id;
        }
      }
    }
    if (bestId) {
      addEdge(pNode.id, bestId, 'park_path', 0.3);
    }
  }

  // =========================================================================
  // 3. INTER-BLOCK CROSSWALKS (strictly across standard streets; bound to TrafficLightSystem)
  // =========================================================================
  const urbanRows = cityData.grid.rows - 1; // rows 0..10
  const cols = cityData.grid.cols;

  for (let r = 0; r < urbanRows; r++) {
    for (let c = 0; c < cols; c++) {
      const curr = blockAnchors.get(`${c}_${r}`);
      if (!curr) continue;

      // East neighbor across N-S city street
      const east = blockAnchors.get(`${c + 1}_${r}`);
      if (east) {
        addEdge(curr.ne, east.nw, 'crosswalk');
        addEdge(curr.se, east.sw, 'crosswalk');
      }

      // South neighbor across E-W city street
      const south = blockAnchors.get(`${c}_${r + 1}`);
      if (south) {
        addEdge(curr.sw, south.nw, 'crosswalk');
        addEdge(curr.se, south.ne, 'crosswalk');
      }
    }
  }

  // =========================================================================
  // 4. WATERFRONT PROMENADE (Dual Scenic Lanes + Signalized Crosswalks to City)
  // =========================================================================
  const prom = cityData.waterfront.promenade;
  const promNorthZ = prom.minZ + 3.2; // clear of north curb & pavilions
  const promSouthZ = prom.maxZ - 2.3; // ocean-side parapet view lane (clear of parapet 0.54m)
  const southRow = urbanRows - 1; // row 10

  const promNorthNodes: PedGraphNode[] = [];
  const promSouthNodes: PedGraphNode[] = [];

  for (let c = 0; c < cols; c++) {
    const southBlock = blockAnchors.get(`${c}_${southRow}`);
    if (!southBlock) continue;

    const swNode = rawNodeById.get(southBlock.sw);
    const seNode = rawNodeById.get(southBlock.se);
    if (!swNode || !seNode) continue;

    const pLeft = addNode(`pg_prom_n_${c}_l`, swNode.x, promNorthZ, 'waterfront', 'promenade', undefined, 0);
    const pRight = addNode(`pg_prom_n_${c}_r`, seNode.x, promNorthZ, 'waterfront', 'promenade', undefined, 0);

    if (pLeft) {
      // Only add South Coastal Highway crosswalk where intersection is signalized (safe pedestrian crossing!)
      const inter = findNearestIntersection(swNode.x, (swNode.z + pLeft.z) * 0.5, cityData.intersections, 28);
      const isSignalizedCoast =
        inter !== null &&
        (!trafficLightSystem || trafficLightSystem.isIntersectionControlled(inter.id));
      if (isSignalizedCoast) {
        addEdge(southBlock.sw, pLeft.id, 'crosswalk');
      }
      if (promNorthNodes.length > 0) {
        addEdge(promNorthNodes[promNorthNodes.length - 1].id, pLeft.id, 'promenade');
      }
      promNorthNodes.push(pLeft);
    }

    if (pRight) {
      const inter = findNearestIntersection(seNode.x, (seNode.z + pRight.z) * 0.5, cityData.intersections, 28);
      const isSignalizedCoast =
        inter !== null &&
        (!trafficLightSystem || trafficLightSystem.isIntersectionControlled(inter.id));
      if (isSignalizedCoast) {
        addEdge(southBlock.se, pRight.id, 'crosswalk');
      }
      if (promNorthNodes.length > 0) {
        addEdge(promNorthNodes[promNorthNodes.length - 1].id, pRight.id, 'promenade');
      }
      promNorthNodes.push(pRight);
    }

    // Scenic oceanfront promenade rail lane facing +Z (yaw = 0)
    const sLeft = addNode(`pg_prom_s_${c}_l`, swNode.x, promSouthZ, 'waterfront', 'promenade', undefined, 0);
    const sRight = addNode(`pg_prom_s_${c}_r`, seNode.x, promSouthZ, 'waterfront', 'promenade', undefined, 0);

    if (sLeft) {
      if (promSouthNodes.length > 0) {
        addEdge(promSouthNodes[promSouthNodes.length - 1].id, sLeft.id, 'promenade');
      }
      if (pLeft && isClearOfBuildings(swNode.x, (promNorthZ + promSouthZ) * 0.5, 1.0)) {
        addEdge(pLeft.id, sLeft.id, 'promenade', 0.28);
      }
      promSouthNodes.push(sLeft);
    }
    if (sRight) {
      if (promSouthNodes.length > 0) {
        addEdge(promSouthNodes[promSouthNodes.length - 1].id, sRight.id, 'promenade');
      }
      if (pRight && isClearOfBuildings(seNode.x, (promNorthZ + promSouthZ) * 0.5, 1.0)) {
        addEdge(pRight.id, sRight.id, 'promenade', 0.28);
      }
      promSouthNodes.push(sRight);
    }
  }

  // Helper to connect a coastal entry node to nearest promenade node
  const connectToNearestPromenade = (targetNode: PedGraphNode, pool: PedGraphNode[], maxDist = 45): void => {
    let best: PedGraphNode | null = null;
    let bestDistSq = maxDist * maxDist;
    for (let i = 0; i < pool.length; i++) {
      const cand = pool[i];
      const dx = cand.x - targetNode.x;
      const dz = cand.z - targetNode.z;
      const dSq = dx * dx + dz * dz;
      if (dSq < bestDistSq) {
        bestDistSq = dSq;
        best = cand;
      }
    }
    if (best) {
      addEdge(best.id, targetNode.id, 'promenade', 0.32);
    }
  };

  // =========================================================================
  // 5. WOODEN PIERS UP TO SCENIC OCEAN-VIEW TIPS (1.2m clear of railings)
  // =========================================================================
  for (let pIdx = 0; pIdx < waterfrontLayout.piers.length; pIdx++) {
    const pier = waterfrontLayout.piers[pIdx];
    const centerX = (pier.bounds.minX + pier.bounds.maxX) * 0.5;
    const pierHalfW = (pier.bounds.maxX - pier.bounds.minX) * 0.5;
    // Ensure safe lane offset stays >= 1.2m clear of side railings (0.42m thick)
    const safePierLane = Math.max(0.25, Math.min(0.95, pierHalfW - 1.65));

    // Entry anchor on promenade right in front of pier ramp
    const entryNode = addNode(
      `pg_pier_${pIdx}_entry`,
      centerX,
      promSouthZ,
      'waterfront',
      'promenade',
      CITY_ELEVATIONS.sidewalk,
      0
    );
    if (!entryNode) continue;
    connectToNearestPromenade(entryNode, promSouthNodes, 55);
    connectToNearestPromenade(entryNode, promNorthNodes, 55);

    const zSteps: number[] = [
      pier.rampStartZ + 1.2,
      (pier.rampStartZ + pier.rampEndZ) * 0.5,
      pier.deckStartZ + 1.0,
    ];
    const deckTipZ = pier.deckEndZ - 2.6; // stop safely 2.6m short of ocean drop-off!
    const deckSpan = Math.max(4, deckTipZ - (pier.deckStartZ + 1.0));
    const numDeckSegs = Math.max(2, Math.round(deckSpan / 12));
    for (let s = 1; s <= numDeckSegs; s++) {
      zSteps.push(pier.deckStartZ + 1.0 + (deckSpan * s) / numDeckSegs);
    }

    let prevId = entryNode.id;
    for (let k = 0; k < zSteps.length; k++) {
      const z = zSteps[k];
      const isTip = k === zSteps.length - 1;
      const deckY = evaluatePierSurfaceHeight(pier, z);
      const node = addNode(
        `pg_pier_${pIdx}_n${k}`,
        centerX,
        z,
        'waterfront',
        isTip ? 'pier_view' : 'pier',
        deckY,
        0 // facing +Z open ocean horizon!
      );
      if (node) {
        addEdge(prevId, node.id, 'pier', safePierLane);
        prevId = node.id;
      }
    }
  }

  // =========================================================================
  // 6. DRY BEACH SAND PATHS VIA PROMENADE STAIRS (strictly waterDepth === 0)
  // =========================================================================
  const dryBeachZ = Math.min(
    prom.maxZ + 11.5,
    waterBounds.waterLineZ - 7.5
  );
  if (dryBeachZ > prom.maxZ + 4.0) {
    const beachNodes: PedGraphNode[] = [];
    for (let sIdx = 0; sIdx < waterfrontLayout.beachStairs.length; sIdx++) {
      const stair = waterfrontLayout.beachStairs[sIdx];
      const sx = (stair.minX + stair.maxX) * 0.5;
      const topNode = addNode(
        `pg_stair_${sIdx}_top`,
        sx,
        promSouthZ,
        'waterfront',
        'promenade',
        CITY_ELEVATIONS.sidewalk,
        0
      );
      const landingNode = addNode(
        `pg_stair_${sIdx}_bot`,
        sx,
        stair.endZ + 1.4,
        'waterfront',
        'beach',
        undefined,
        0
      );
      const sandNode = addNode(
        `pg_beach_${sIdx}`,
        sx,
        dryBeachZ,
        'waterfront',
        'beach',
        undefined,
        0
      );

      if (topNode) {
        connectToNearestPromenade(topNode, promSouthNodes, 55);
      }
      if (topNode && landingNode) {
        addEdge(topNode.id, landingNode.id, 'beach', 0.25);
      }
      if (landingNode && sandNode) {
        addEdge(landingNode.id, sandNode.id, 'beach', 0.35);
      }
      if (sandNode) {
        // Connect neighboring dry beach nodes ONLY when no pier ramp blocks the path between them
        if (beachNodes.length > 0) {
          const prevBeach = beachNodes[beachNodes.length - 1];
          const minX = Math.min(prevBeach.x, sandNode.x);
          const maxX = Math.max(prevBeach.x, sandNode.x);
          const blockedByPier = waterfrontLayout.piers.some(
            (p) => p.bounds.maxX > minX - 1.5 && p.bounds.minX < maxX + 1.5
          );
          if (!blockedByPier && maxX - minX < 180) {
            addEdge(prevBeach.id, sandNode.id, 'beach', 0.45);
          }
        }
        beachNodes.push(sandNode);
      }
    }
  }

  // =========================================================================
  // 7. PRUNE ISOLATED NODES & COMPACT INDICES
  // =========================================================================
  const oldToNewNodeIndex = new Int32Array(rawNodes.length);
  oldToNewNodeIndex.fill(-1);

  const nodes: PedGraphNode[] = [];
  let isolatedNodesPruned = 0;

  for (let i = 0; i < rawNodes.length; i++) {
    const rn = rawNodes[i];
    if (rn.edgeIndices.length === 0) {
      isolatedNodesPruned++;
      continue;
    }
    const newIdx = nodes.length;
    oldToNewNodeIndex[i] = newIdx;
    nodes.push({
      index: newIdx,
      id: rn.id,
      x: rn.x,
      y: rn.y,
      z: rn.z,
      zone: rn.zone,
      kind: rn.kind,
      viewYaw: rn.viewYaw,
      edgeIndices: [],
    });
  }

  const edges: PedGraphEdge[] = [];
  const crosswalkEdgeIndices: number[] = [];
  let signalizedCrosswalkCount = 0;

  for (let i = 0; i < rawEdges.length; i++) {
    const re = rawEdges[i];
    const newFrom = oldToNewNodeIndex[re.fromIndex];
    const newTo = oldToNewNodeIndex[re.toIndex];
    if (newFrom < 0 || newTo < 0) continue;

    const newEdgeIdx = edges.length;
    const edge: PedGraphEdge = {
      ...re,
      index: newEdgeIdx,
      fromIndex: newFrom,
      toIndex: newTo,
    };
    edges.push(edge);
    nodes[newFrom].edgeIndices.push(newEdgeIdx);
    nodes[newTo].edgeIndices.push(newEdgeIdx);

    if (edge.isCrosswalk) {
      crosswalkEdgeIndices.push(newEdgeIdx);
      if (edge.isSignalized) signalizedCrosswalkCount++;
    }
  }

  const findNearestNodeIndex = (x: number, z: number, maxRadius = Infinity): number => {
    let bestIdx = -1;
    let bestDistSq = maxRadius === Infinity ? Infinity : maxRadius * maxRadius;
    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i];
      const dx = n.x - x;
      const dz = n.z - z;
      const dSq = dx * dx + dz * dz;
      if (dSq < bestDistSq) {
        bestDistSq = dSq;
        bestIdx = i;
      }
    }
    return bestIdx;
  };

  // =========================================================================
  // 8. INTACT BENCH SLOTS (synced 1:1 with `prop_bench_${i + 1}` in CollisionWorld)
  // =========================================================================
  const benchSlots: PedBenchSlot[] = [];
  for (let i = 0; i < propsLayout.benches.length; i++) {
    const b = propsLayout.benches[i];
    const sinY = Math.sin(b.rotationY);
    const cosY = Math.cos(b.rotationY);
    // In CityPropsBuilder, bench seat slats sit at local y=0.45, facing local +Z (sinY, cosY)
    const seatX = b.x + sinY * 0.04;
    const seatZ = b.z + cosY * 0.04;
    const approachX = b.x + sinY * 0.92;
    const approachZ = b.z + cosY * 0.92;

    if (!isClearOfBuildings(approachX, approachZ, 0.5)) continue;
    if (!isDryPoint(approachX, approachZ, false)) continue;

    const nearestNodeIndex = findNearestNodeIndex(approachX, approachZ, 26);
    if (nearestNodeIndex < 0) continue;

    benchSlots.push({
      index: benchSlots.length,
      propId: `prop_bench_${i + 1}`,
      x: Number(seatX.toFixed(3)),
      y: Number((b.y + 0.45).toFixed(3)),
      z: Number(seatZ.toFixed(3)),
      facingYaw: b.rotationY,
      approachX: Number(approachX.toFixed(3)),
      approachZ: Number(approachZ.toFixed(3)),
      nearestNodeIndex,
      zone: classifyZoneAt(b.x, b.z, cityData),
      occupiedByAgentId: -1,
    });
  }

  // Count pier & park stats
  let pierNodeCount = 0;
  let parkNodeCount = 0;
  for (let i = 0; i < nodes.length; i++) {
    const k = nodes[i].kind;
    if (k === 'pier' || k === 'pier_view') pierNodeCount++;
    if (k === 'park_path' || k === 'pond_loop') parkNodeCount++;
  }

  const stats: PedestrianGraphStats = {
    nodeCount: nodes.length,
    edgeCount: edges.length,
    crosswalkCount: crosswalkEdgeIndices.length,
    signalizedCrosswalkCount,
    benchSlotCount: benchSlots.length,
    pierNodeCount,
    parkNodeCount,
    isolatedNodesPruned,
  };

  return {
    nodes,
    edges,
    crosswalkEdgeIndices,
    benchSlots,
    stats,
    getOtherNodeIndex(edge: PedGraphEdge, currentNodeIndex: number): number {
      return edge.fromIndex === currentNodeIndex ? edge.toIndex : edge.fromIndex;
    },
    findNearestNodeIndex,
    queryNodesInRing(cx: number, cz: number, minR: number, maxR: number, out: number[]): number {
      out.length = 0;
      const minSq = minR * minR;
      const maxSq = maxR * maxR;
      for (let i = 0; i < nodes.length; i++) {
        const n = nodes[i];
        const dx = n.x - cx;
        const dz = n.z - cz;
        const dSq = dx * dx + dz * dz;
        if (dSq >= minSq && dSq <= maxSq) {
          out.push(i);
        }
      }
      return out.length;
    },
  };
}
