import type { NavigationGraph, RoadEdge, RoadNode, TurnKind } from '../ai/NavigationGraph';
import type { CollisionWorld, GroundHeightResult } from '../physics/CollisionWorld';
import type { CityData, CityZone } from '../world/CityLayout';

export type TrafficRoadZone = 'highway' | 'downtown' | 'waterfront' | 'residential';
export type TrafficTurnSignal = 'off' | 'left' | 'right';

export interface TrafficSpawnEdge {
  readonly index: number;
  readonly edge: RoadEdge;
  readonly fromNode: RoadNode;
  readonly toNode: RoadNode;
  readonly midX: number;
  readonly midZ: number;
  readonly dirX: number;
  readonly dirZ: number;
  readonly length: number;
  readonly zone: TrafficRoadZone;
  readonly isHighway: boolean;
}

export interface TrafficIntersectionBranch {
  readonly turnType: TurnKind;
  readonly exitNodeIndex: number;
  readonly exitStraightEdgeIndex: number; // -1 if exit node has no straight outgoing edge
  readonly p0x: number;
  readonly p0z: number;
  readonly p1x: number;
  readonly p1z: number;
  readonly p2x: number;
  readonly p2z: number;
  readonly p3x: number;
  readonly p3z: number;
  readonly approxLength: number;
}

export interface TrafficGraphIndex {
  readonly nodes: readonly RoadNode[];
  readonly nodeIdToIndex: ReadonlyMap<string, number>;
  readonly spawnEdges: readonly TrafficSpawnEdge[];
  /** Maps fromNodeIndex -> outgoing straight TrafficSpawnEdge index (-1 if none). */
  readonly straightEdgeFromNode: Int32Array;
  /** Precomputed intersection transition arcs (straight/left/right) keyed by stop-line node index. */
  readonly branchesFromStopNode: ReadonlyArray<readonly TrafficIntersectionBranch[]>;
}

export interface CubicBezierSample {
  x: number;
  z: number;
  dx: number;
  dz: number;
  ddx: number;
  ddz: number;
}

export interface TrafficFollowerPose {
  x: number;
  y: number;
  z: number;
  yaw: number;
  vx: number;
  vz: number;
  speedMs: number;
  yawRateRad: number;
  steerRad: number;
  turnSignal: TrafficTurnSignal;
  isBraking: boolean;
  isInTurn: boolean;
  distanceToStopLine: number;
  activeStraightEdgeIndex: number;
  progressAlongEdge: number;
  lateralOffset: number;
  decelerationMs2: number;
}

// Road-type speed targets (km/h) before per-driver ±12% variation
export const TRAFFIC_SPEED_KMH: Record<TrafficRoadZone, number> = {
  highway: 96, // ±12% -> ~84.5–107.5 km/h
  downtown: 51.5, // ±12% -> ~45.3–57.7 km/h
  waterfront: 51.5, // ±12% -> ~45.3–57.7 km/h
  residential: 39, // ±12% -> ~34.3–43.7 km/h
};

export const TRAFFIC_TURN_SPEED_KMH = 25; // ±12% -> ~22–28 km/h for 90-degree turns
export const TRAFFIC_SIGNAL_LOOKAHEAD_M = 18.0; // Turn signal activates ~18m before intersection turn
export const TRAFFIC_CORNER_BRAKE_LOOKAHEAD_M = 24.0; // Smooth pre-corner slowdown distance

const KMH_TO_MS = 1 / 3.6;

/**
 * Computes road-type base target speed in km/h with per-driver ±12% variation.
 */
export function computeRoadTargetSpeedKmh(
  zone: TrafficRoadZone,
  driverSpeedFactor: number
): number {
  const clampedFactor = Math.max(0.88, Math.min(1.12, driverSpeedFactor));
  return TRAFFIC_SPEED_KMH[zone] * clampedFactor;
}

/**
 * Evaluates a 2D Cubic Bezier curve along with its 1st and 2nd derivatives in-place (0 GC).
 */
export function evaluateCubicBezier2D(
  p0x: number,
  p0z: number,
  p1x: number,
  p1z: number,
  p2x: number,
  p2z: number,
  p3x: number,
  p3z: number,
  t: number,
  out: CubicBezierSample
): CubicBezierSample {
  const u = 1 - t;
  const uu = u * u;
  const uuu = uu * u;
  const tt = t * t;
  const ttt = tt * t;

  out.x = uuu * p0x + 3 * uu * t * p1x + 3 * u * tt * p2x + ttt * p3x;
  out.z = uuu * p0z + 3 * uu * t * p1z + 3 * u * tt * p2z + ttt * p3z;

  // First derivative B'(t)
  out.dx =
    3 * uu * (p1x - p0x) +
    6 * u * t * (p2x - p1x) +
    3 * tt * (p3x - p2x);
  out.dz =
    3 * uu * (p1z - p0z) +
    6 * u * t * (p2z - p1z) +
    3 * tt * (p3z - p2z);

  // Second derivative B''(t)
  out.ddx = 6 * u * (p2x - 2 * p1x + p0x) + 6 * t * (p3x - 2 * p2x + p1x);
  out.ddz = 6 * u * (p2z - 2 * p1z + p0z) + 6 * t * (p3z - 2 * p2z + p1z);

  return out;
}

/**
 * Computes signed front wheel steering angle (radians, + = left turn, - = right turn)
 * from 2D curve velocity (dx, dz) and acceleration (ddx, ddz) via Ackermann wheelbase geometry.
 * In Three.js (+Z forward, +X left, +Y yaw): left turn curves from +Z toward +X (dx * ddz - dz * ddx < 0? Let's verify!).
 * Wait: for yaw(t) = atan2(dx, dz), d(yaw)/dt = (dz * ddx - dx * ddz) / (dx^2 + dz^2)!
 * Left turn increases yaw (+Y CCW), so positive steerRad has the exact sign of (dz * ddx - dx * ddz)!
 */
export function computeCurvatureSteerRad(
  dx: number,
  dz: number,
  ddx: number,
  ddz: number,
  wheelbase: number,
  maxSteerRad = 0.56
): number {
  const speedSq = dx * dx + dz * dz;
  if (speedSq < 1e-6) return 0;
  const speed = Math.sqrt(speedSq);
  // Signed curvature kappa = d(yaw)/ds = (dz * ddx - dx * ddz) / |v|^3
  const kappa = (dz * ddx - dx * ddz) / (speedSq * speed);
  const rawSteer = Math.atan(wheelbase * kappa);
  return Math.max(-maxSteerRad, Math.min(maxSteerRad, rawSteer));
}

/**
 * Checks whether a candidate spawn position lies inside the camera's forward anti-pop-in cone.
 */
export function isSpawnPointInForwardAntiPopCone(
  focusX: number,
  focusZ: number,
  camFwdX: number,
  camFwdZ: number,
  candX: number,
  candZ: number,
  antiPopRadius: number,
  cosHalfCone = 0.52 // ~58 deg half-angle (~116 deg forward FOV cone)
): boolean {
  const dx = candX - focusX;
  const dz = candZ - focusZ;
  const distSq = dx * dx + dz * dz;
  if (distSq >= antiPopRadius * antiPopRadius || distSq < 1e-4) {
    return false;
  }
  const fwdLen = Math.hypot(camFwdX, camFwdZ);
  if (fwdLen < 1e-4) return false;
  const invDist = 1 / Math.sqrt(distSq);
  const dot = (dx * invDist * camFwdX + dz * invDist * camFwdZ) / fwdLen;
  return dot > cosHalfCone;
}

/**
 * Classifies a world (x, z) point into a TrafficRoadZone using CityData blocks & waterfront proximity.
 */
function classifyRoadZone(
  x: number,
  z: number,
  isHighway: boolean,
  cityData: CityData
): TrafficRoadZone {
  if (isHighway) return 'highway';

  // Waterfront promenade coastal avenue check
  const promMinZ = cityData.waterfront.promenade.minZ;
  if (z >= promMinZ - 55) {
    return 'waterfront';
  }

  // Find nearest urban block to determine downtown vs residential
  let bestZone: CityZone = 'residential';
  let bestDistSq = Infinity;
  const blocks = cityData.grid.blocks;
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    const cx = (b.bounds.minX + b.bounds.maxX) * 0.5;
    const cz = (b.bounds.minZ + b.bounds.maxZ) * 0.5;
    const dx = x - cx;
    const dz = z - cz;
    const dSq = dx * dx + dz * dz;
    if (dSq < bestDistSq) {
      bestDistSq = dSq;
      bestZone = b.zone;
    }
  }

  if (bestZone === 'downtown' || bestZone === 'park') return 'downtown';
  if (bestZone === 'waterfront') return 'waterfront';
  return 'residential';
}

function estimateCubicBezierLength(
  p0x: number,
  p0z: number,
  p1x: number,
  p1z: number,
  p2x: number,
  p2z: number,
  p3x: number,
  p3z: number
): number {
  const sample: CubicBezierSample = { x: 0, z: 0, dx: 0, dz: 0, ddx: 0, ddz: 0 };
  let total = 0;
  let prevX = p0x;
  let prevZ = p0z;
  const steps = 10;
  for (let i = 1; i <= steps; i++) {
    evaluateCubicBezier2D(p0x, p0z, p1x, p1z, p2x, p2z, p3x, p3z, i / steps, sample);
    total += Math.hypot(sample.x - prevX, sample.z - prevZ);
    prevX = sample.x;
    prevZ = sample.z;
  }
  return Math.max(0.5, total);
}

/**
 * Builds a precomputed, allocation-free routing index over NavigationGraph once at startup.
 * Collapses intermediate intersection turn-point chains into single smooth C1 Cubic Bezier arcs
 * matching exact entry/exit lane tangents.
 */
export function buildTrafficGraphIndex(
  navGraph: NavigationGraph,
  cityData: CityData
): TrafficGraphIndex {
  const nodes = navGraph.roadNodes;
  const nodeIdToIndex = new Map<string, number>();
  for (let i = 0; i < nodes.length; i++) {
    nodeIdToIndex.set(nodes[i].id, i);
  }

  // Adjacency list of outgoing edges per node
  const outgoingEdges: RoadEdge[][] = new Array(nodes.length);
  for (let i = 0; i < nodes.length; i++) {
    outgoingEdges[i] = [];
  }
  for (let i = 0; i < navGraph.roadEdges.length; i++) {
    const e = navGraph.roadEdges[i];
    const fromIdx = nodeIdToIndex.get(e.fromId);
    if (fromIdx !== undefined) {
      outgoingEdges[fromIdx].push(e);
    }
  }

  // Mark nodes that are mid-block waypoints (incoming non-stop-line 'lane' edge)
  const isMidBlockNode = new Uint8Array(nodes.length);
  for (let i = 0; i < navGraph.roadEdges.length; i++) {
    const edge = navGraph.roadEdges[i];
    if (edge.kind !== 'lane') continue;
    const fromIdx = nodeIdToIndex.get(edge.fromId);
    const toIdx = nodeIdToIndex.get(edge.toId);
    if (fromIdx === undefined || toIdx === undefined) continue;
    if (!nodes[fromIdx].isStopLine && !nodes[toIdx].isStopLine) {
      isMidBlockNode[toIdx] = 1;
    }
  }

  const spawnEdges: TrafficSpawnEdge[] = [];
  const straightEdgeFromNode = new Int32Array(nodes.length).fill(-1);

  for (let i = 0; i < navGraph.roadEdges.length; i++) {
    const edge = navGraph.roadEdges[i];
    if (edge.kind !== 'lane') continue;
    const fromIdx = nodeIdToIndex.get(edge.fromId);
    let toIdx = nodeIdToIndex.get(edge.toId);
    if (fromIdx === undefined || toIdx === undefined) continue;

    const fromNode = nodes[fromIdx];
    // Start only at intersection exit lane starts (exclude stop-line connectors and mid-block waypoints)
    if (fromNode.isStopLine || isMidBlockNode[fromIdx]) continue;

    // Follow consecutive straight lane edges (start -> mid -> stop) to the intersection stop-line node
    let guard = 0;
    while (!nodes[toIdx].isStopLine && guard < 6) {
      const nextOut = outgoingEdges[toIdx];
      let nextLaneTo: number | undefined;
      for (let k = 0; k < nextOut.length; k++) {
        if (nextOut[k].kind === 'lane') {
          nextLaneTo = nodeIdToIndex.get(nextOut[k].toId);
          break;
        }
      }
      if (nextLaneTo === undefined) break;
      toIdx = nextLaneTo;
      guard++;
    }

    const toNode = nodes[toIdx];
    const dx = toNode.x - fromNode.x;
    const dz = toNode.z - fromNode.z;
    const len = Math.hypot(dx, dz);
    if (len < 2.0) continue;

    const midX = (fromNode.x + toNode.x) * 0.5;
    const midZ = (fromNode.z + toNode.z) * 0.5;
    const zone = classifyRoadZone(midX, midZ, edge.isHighway, cityData);

    const spawnIdx = spawnEdges.length;
    spawnEdges.push({
      index: spawnIdx,
      edge,
      fromNode,
      toNode,
      midX,
      midZ,
      dirX: dx / len,
      dirZ: dz / len,
      length: len,
      zone,
      isHighway: edge.isHighway,
    });
    straightEdgeFromNode[fromIdx] = spawnIdx;
  }

  // Precompute smooth intersection transition arcs from every stop-line node (straight, left, right)
  const branchesFromStopNode: TrafficIntersectionBranch[][] = new Array(nodes.length);
  for (let i = 0; i < nodes.length; i++) {
    branchesFromStopNode[i] = [];
  }

  for (let stopIdx = 0; stopIdx < nodes.length; stopIdx++) {
    const stopNode = nodes[stopIdx];
    if (!stopNode.isStopLine) continue;

    const out = outgoingEdges[stopIdx];
    for (let k = 0; k < out.length; k++) {
      const firstEdge = out[k];
      const turnType: TurnKind = firstEdge.turnType ?? 'straight';

      // Walk through intermediate turn points (if any) until reaching the intersection exit node
      let curNodeIdx = nodeIdToIndex.get(firstEdge.toId);
      let guard = 0;
      while (curNodeIdx !== undefined && nodes[curNodeIdx].isTurnPoint && guard < 8) {
        const nextEdges = outgoingEdges[curNodeIdx];
        if (nextEdges.length === 0) break;
        curNodeIdx = nodeIdToIndex.get(nextEdges[0].toId);
        guard++;
      }
      if (curNodeIdx === undefined) continue;

      const exitNode = nodes[curNodeIdx];
      const p0x = stopNode.x;
      const p0z = stopNode.z;
      const p3x = exitNode.x;
      const p3z = exitNode.z;

      const chord = Math.hypot(p3x - p0x, p3z - p0z);
      if (chord < 0.5) continue;

      // Tangent-continuous C1 Cubic Bezier control points along exact lane directions
      const handleLen = turnType === 'straight' ? chord * 0.33 : chord * 0.44;
      const p1x = p0x + stopNode.dirX * handleLen;
      const p1z = p0z + stopNode.dirZ * handleLen;
      const p2x = p3x - exitNode.dirX * handleLen;
      const p2z = p3z - exitNode.dirZ * handleLen;

      const approxLength = estimateCubicBezierLength(p0x, p0z, p1x, p1z, p2x, p2z, p3x, p3z);

      branchesFromStopNode[stopIdx].push({
        turnType,
        exitNodeIndex: curNodeIdx,
        exitStraightEdgeIndex: straightEdgeFromNode[curNodeIdx],
        p0x,
        p0z,
        p1x,
        p1z,
        p2x,
        p2z,
        p3x,
        p3z,
        approxLength,
      });
    }
  }

  return {
    nodes,
    nodeIdToIndex,
    spawnEdges,
    straightEdgeFromNode,
    branchesFromStopNode,
  };
}

/**
 * Pure, zero-GC mathematical path follower driving a traffic vehicle along directed
 * NavigationGraph lanes and C1-smooth Cubic Bezier intersection turn curves.
 *
 * Includes Step 22/23 extension hooks:
 * - externalSpeedLimit (m/s)
 * - throttleOverride (0..1)
 * - stopAtDistance(distMeters | null)
 * - isApproachingStopLine()
 * - automatic turnSignal ('off' | 'left' | 'right') 18m before turns
 */
export class TrafficPathFollower {
  private readonly graphIndex: TrafficGraphIndex;
  private readonly collisionWorld: CollisionWorld | null;

  // Active segment state: either cruising a straight lane edge or traversing an intersection Bezier arc
  private mode: 'straight' | 'intersection' = 'straight';
  private activeStraightEdge: TrafficSpawnEdge | null = null;
  private plannedBranch: TrafficIntersectionBranch | null = null;
  private activeBranch: TrafficIntersectionBranch | null = null;

  // Curve progress & kinematics
  private distanceOnSpan = 0;
  private spanLength = 1;
  private speedMs = 0;
  private yaw = 0;
  private prevYaw = 0;
  private yawRateRad = 0;
  private steerRad = 0;
  private x = 0;
  private y = 0;
  private z = 0;
  private vx = 0;
  private vz = 0;
  private isBraking = false;
  private turnSignal: TrafficTurnSignal = 'off';

  // Vehicle / driver traits
  private driverSpeedFactor = 1.0; // 0.88 .. 1.12 (±12%)
  private wheelbase = 2.75;
  private maxSteerRad = 0.54;
  private accelRateMs2 = 4.2;
  private brakeRateMs2 = 7.5;
  private rngState = 1337;

  // Step 22 / 23 control hooks
  public externalSpeedLimit: number | null = null; // m/s (null = unrestricted)
  public throttleOverride = 1.0; // 0..1 multiplier
  public targetLateralOffset = 0; // signed meters (+ = left of lane center, - = right)
  public turnSignalOverride: TrafficTurnSignal | null = null;
  public brakeLightOverride: boolean | null = null;
  private currentLateralOffset = 0;
  private lateralVelMs = 0;
  private lastDecelMs2 = 0;
  private stopDistanceM: number | null = null; // distance ahead to brake to 0 m/s

  // Zero-GC scratch buffers
  private readonly bezierScratch: CubicBezierSample = {
    x: 0,
    z: 0,
    dx: 0,
    dz: 0,
    ddx: 0,
    ddz: 0,
  };
  private readonly groundScratch: GroundHeightResult = {
    height: 0,
    surface: 'road',
  };

  constructor(
    graphIndex: TrafficGraphIndex,
    collisionWorld: CollisionWorld | null = null,
    seed = 202621
  ) {
    this.graphIndex = graphIndex;
    this.collisionWorld = collisionWorld;
    let s = ((seed | 0) + 0x9e3779b9) >>> 0;
    s = Math.imul(s ^ (s >>> 16), 0x85ebca6b) >>> 0;
    s = Math.imul(s ^ (s >>> 13), 0xc2b2ae35) >>> 0;
    this.rngState = (s ^ (s >>> 16)) >>> 0 || 1;
  }

  private nextRand(): number {
    // Fast deterministic xorshift32 PRNG (0 allocations)
    let x = this.rngState;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.rngState = x >>> 0;
    return (this.rngState & 0xfffffff) / 0x10000000;
  }

  public configureVehicle(wheelbase: number, maxSteerRad = 0.54, driverSpeedFactor?: number): void {
    this.wheelbase = Math.max(1.8, wheelbase);
    this.maxSteerRad = Math.max(0.35, Math.min(0.65, maxSteerRad));
    if (driverSpeedFactor !== undefined) {
      this.driverSpeedFactor = Math.max(0.88, Math.min(1.12, driverSpeedFactor));
    } else {
      this.driverSpeedFactor = 0.88 + this.nextRand() * 0.24;
    }
  }

  /**
   * Step 23 Traffic Light / Step 22 Stop-Line hook: commands smooth braking to come
   * to a complete stop `distanceMeters` ahead (or `null` to resume normal driving).
   */
  public stopAtDistance(distanceMeters: number | null): void {
    this.stopDistanceM = distanceMeters === null ? null : Math.max(0, distanceMeters);
  }

  public setAccelerationLimits(accelMs2: number, brakeMs2: number): void {
    this.accelRateMs2 = Math.max(1.5, Math.min(8.5, accelMs2));
    this.brakeRateMs2 = Math.max(2.5, Math.min(16.5, brakeMs2));
  }

  public setTargetLateralOffset(offsetMeters: number): void {
    this.targetLateralOffset = Math.max(-4.4, Math.min(4.4, offsetMeters));
  }

  public getLateralOffset(): number {
    return this.currentLateralOffset;
  }

  public getCurrentRoadZone(): TrafficRoadZone {
    return this.activeStraightEdge ? this.activeStraightEdge.zone : 'downtown';
  }

  public getDesiredCruiseSpeedMs(): number {
    return computeRoadTargetSpeedKmh(this.getCurrentRoadZone(), this.driverSpeedFactor) * KMH_TO_MS;
  }

  public isInIntersectionSpan(): boolean {
    return this.mode === 'intersection';
  }

  /**
   * Populates upcoming turn curve lookahead & intersection center coordinates for
   * TrafficSensorSystem without heap allocations.
   */
  public fillSensorLookAhead(out: {
    hasCurveLookAhead: boolean;
    curveMidX: number;
    curveMidZ: number;
    curveDirX: number;
    curveDirZ: number;
    hasJunctionAhead: boolean;
    junctionCenterX: number;
    junctionCenterZ: number;
  }): void {
    out.hasCurveLookAhead = false;
    out.hasJunctionAhead = false;

    if (this.mode === 'intersection' && this.activeBranch) {
      const b = this.activeBranch;
      const curT = this.spanLength > 1e-4 ? this.distanceOnSpan / this.spanLength : 0;
      const aheadT = Math.min(0.95, curT + 0.35);
      const s = evaluateCubicBezier2D(
        b.p0x,
        b.p0z,
        b.p1x,
        b.p1z,
        b.p2x,
        b.p2z,
        b.p3x,
        b.p3z,
        aheadT,
        this.bezierScratch
      );
      const len = Math.hypot(s.dx, s.dz);
      if (len > 1e-4) {
        out.hasCurveLookAhead = true;
        out.curveMidX = s.x;
        out.curveMidZ = s.z;
        out.curveDirX = s.dx / len;
        out.curveDirZ = s.dz / len;
      }
      return;
    }

    if (this.mode === 'straight' && this.activeStraightEdge && this.plannedBranch) {
      const rem = this.spanLength - this.distanceOnSpan;
      const b = this.plannedBranch;
      if (rem <= 18.0) {
        // Intersection center sits midway between entry stop-line (p0) and exit node (p3)
        out.hasJunctionAhead = true;
        out.junctionCenterX = (b.p0x + b.p3x) * 0.5;
        out.junctionCenterZ = (b.p0z + b.p3z) * 0.5;
      }
      if (b.turnType !== 'straight' && rem <= 16.0) {
        const s = evaluateCubicBezier2D(
          b.p0x,
          b.p0z,
          b.p1x,
          b.p1z,
          b.p2x,
          b.p2z,
          b.p3x,
          b.p3z,
          0.55,
          this.bezierScratch
        );
        const len = Math.hypot(s.dx, s.dz);
        if (len > 1e-4) {
          out.hasCurveLookAhead = true;
          out.curveMidX = s.x;
          out.curveMidZ = s.z;
          out.curveDirX = s.dx / len;
          out.curveDirZ = s.dz / len;
        }
      }
    }
  }

  public clearExternalOverrides(): void {
    this.externalSpeedLimit = null;
    this.throttleOverride = 1.0;
    this.stopDistanceM = null;
    this.targetLateralOffset = 0;
    this.currentLateralOffset = 0;
    this.lateralVelMs = 0;
    this.turnSignalOverride = null;
    this.brakeLightOverride = null;
    this.lastDecelMs2 = 0;
  }

  /**
   * Returns true if cruising on a straight lane approaching an intersection stop line within `maxDistMeters`.
   */
  public isApproachingStopLine(maxDistMeters = 22.0): boolean {
    if (this.mode !== 'straight' || !this.activeStraightEdge) return false;
    const rem = this.spanLength - this.distanceOnSpan;
    return rem >= 0 && rem <= maxDistMeters && this.activeStraightEdge.toNode.isStopLine;
  }

  public getDistanceToStopLine(): number {
    if (this.mode !== 'straight' || !this.activeStraightEdge || !this.activeStraightEdge.toNode.isStopLine) {
      return Infinity;
    }
    return Math.max(0, this.spanLength - this.distanceOnSpan);
  }

  public getActiveStraightEdgeIndex(): number {
    return this.mode === 'straight' && this.activeStraightEdge
      ? this.activeStraightEdge.index
      : -1;
  }

  public getProgressAlongEdge(): number {
    return this.spanLength > 1e-4 ? this.distanceOnSpan / this.spanLength : 0;
  }

  public getTurnSignal(): TrafficTurnSignal {
    return this.turnSignal;
  }

  public getSpeedMs(): number {
    return this.speedMs;
  }

  public getDriverSpeedFactor(): number {
    return this.driverSpeedFactor;
  }

  public isActive(): boolean {
    return this.activeStraightEdge !== null || this.activeBranch !== null;
  }

  /**
   * Places the follower cleanly on a directed straight lane edge at normalized fraction `t` (0..1)
   * with smooth initial cruising speed so spawned traffic never starts from a standstill!
   */
  public resetOnSpawnEdge(
    spawnEdgeIndex: number,
    fraction = 0.25,
    initialSpeedFactor = 0.85,
    driverSpeedFactor?: number
  ): boolean {
    const edge = this.graphIndex.spawnEdges[spawnEdgeIndex];
    if (!edge) return false;

    if (driverSpeedFactor !== undefined) {
      this.driverSpeedFactor = Math.max(0.88, Math.min(1.12, driverSpeedFactor));
    } else {
      this.driverSpeedFactor = 0.88 + this.nextRand() * 0.24;
    }

    this.clearExternalOverrides();
    this.mode = 'straight';
    this.activeStraightEdge = edge;
    this.activeBranch = null;
    this.spanLength = edge.length;
    const clampedT = Math.max(0.05, Math.min(0.85, fraction));
    this.distanceOnSpan = clampedT * edge.length;

    this.pickNextBranchFromStopNode(edge.toNode.id);

    const cruiseSpeedMs = computeRoadTargetSpeedKmh(edge.zone, this.driverSpeedFactor) * KMH_TO_MS;
    this.speedMs = cruiseSpeedMs * Math.max(0.25, Math.min(1.0, initialSpeedFactor));

    this.x = edge.fromNode.x + (edge.toNode.x - edge.fromNode.x) * clampedT;
    this.z = edge.fromNode.z + (edge.toNode.z - edge.fromNode.z) * clampedT;
    this.yaw = Math.atan2(edge.dirX, edge.dirZ);
    this.prevYaw = this.yaw;
    this.yawRateRad = 0;
    this.steerRad = 0;
    this.vx = edge.dirX * this.speedMs;
    this.vz = edge.dirZ * this.speedMs;
    this.isBraking = false;
    this.updateTurnSignalState();
    this.syncGroundHeight();
    return true;
  }

  /**
   * Re-attaches an upright crashed vehicle onto the closest NavigationGraph straight lane
   * at its EXACT current world position (via currentLateralOffset) so it recovers smoothly
   * back into cruising traffic with ZERO teleport or sudden snap!
   */
  public attachNearWorldPose(worldX: number, worldZ: number, worldYaw: number): boolean {
    const edges = this.graphIndex.spawnEdges;
    if (edges.length === 0) return false;

    const fwdX = Math.sin(worldYaw);
    const fwdZ = Math.cos(worldYaw);

    let bestAlignedIdx = -1;
    let bestAlignedScore = Infinity;
    let bestAlignedProj = 0;
    let bestAlignedLat = 0;

    let bestFallbackIdx = -1;
    let bestFallbackDistSq = Infinity;
    let bestFallbackProj = 0;
    let bestFallbackLat = 0;

    for (let i = 0; i < edges.length; i++) {
      const e = edges[i];
      const relX = worldX - e.fromNode.x;
      const relZ = worldZ - e.fromNode.z;
      const proj = relX * e.dirX + relZ * e.dirZ;
      if (proj < -4.0 || proj > e.length + 4.0) continue;

      const clampedProj = Math.max(0.5, Math.min(Math.max(0.5, e.length - 1.5), proj));
      const px = e.fromNode.x + e.dirX * clampedProj;
      const pz = e.fromNode.z + e.dirZ * clampedProj;
      const dx = worldX - px;
      const dz = worldZ - pz;
      const distSq = dx * dx + dz * dz;
      if (distSq > 11.0 * 11.0) continue;

      // Signed lateral offset (+ = left of lane center)
      const leftX = e.dirZ;
      const leftZ = -e.dirX;
      const lat = dx * leftX + dz * leftZ;
      const headingDot = fwdX * e.dirX + fwdZ * e.dirZ;

      if (headingDot > 0.15 && distSq <= 9.0 * 9.0) {
        const score = distSq + (1 - headingDot) * 14.0;
        if (score < bestAlignedScore) {
          bestAlignedScore = score;
          bestAlignedIdx = i;
          bestAlignedProj = clampedProj;
          bestAlignedLat = lat;
        }
      }
      if (distSq < bestFallbackDistSq) {
        bestFallbackDistSq = distSq;
        bestFallbackIdx = i;
        bestFallbackProj = clampedProj;
        bestFallbackLat = lat;
      }
    }

    const chosenIdx = bestAlignedIdx >= 0 ? bestAlignedIdx : bestFallbackIdx;
    if (chosenIdx < 0) return false;

    const edge = edges[chosenIdx];
    const chosenProj = bestAlignedIdx >= 0 ? bestAlignedProj : bestFallbackProj;
    const chosenLat = bestAlignedIdx >= 0 ? bestAlignedLat : bestFallbackLat;

    // Never recover off-road or beyond a sensible lateral correction envelope
    if (Math.abs(chosenLat) > 6.5) return false;

    this.clearExternalOverrides();
    this.mode = 'straight';
    this.activeStraightEdge = edge;
    this.activeBranch = null;
    this.spanLength = edge.length;
    this.distanceOnSpan = chosenProj;
    this.pickNextBranchFromStopNode(edge.toNode.id);

    // Keep exact current lateral offset so ZERO teleport occurs; follower smoothly steers back to 0!
    this.currentLateralOffset = chosenLat;
    this.targetLateralOffset = 0;
    this.lateralVelMs = 0;
    this.speedMs = 0.35;

    const leftX = edge.dirZ;
    const leftZ = -edge.dirX;
    this.x = edge.fromNode.x + edge.dirX * chosenProj + leftX * this.currentLateralOffset;
    this.z = edge.fromNode.z + edge.dirZ * chosenProj + leftZ * this.currentLateralOffset;
    this.yaw = Math.atan2(edge.dirX, edge.dirZ);
    this.prevYaw = this.yaw;
    this.yawRateRad = 0;
    this.steerRad = 0;
    this.vx = edge.dirX * this.speedMs;
    this.vz = edge.dirZ * this.speedMs;
    this.isBraking = false;
    this.updateTurnSignalState();
    this.syncGroundHeight();
    return true;
  }

  private pickNextBranchFromStopNode(stopNodeId: string): void {
    const stopIdx = this.graphIndex.nodeIdToIndex.get(stopNodeId);
    if (stopIdx === undefined) {
      this.plannedBranch = null;
      return;
    }
    const branches = this.graphIndex.branchesFromStopNode[stopIdx];
    if (!branches || branches.length === 0) {
      this.plannedBranch = null;
      return;
    }
    if (branches.length === 1) {
      this.plannedBranch = branches[0];
      return;
    }

    // Weighted choice: prefer continuing straight (~58%) so highway & avenue flow feels organic,
    // while still distributing lively left/right turns (~42%) across intersections!
    let totalWeight = 0;
    for (let i = 0; i < branches.length; i++) {
      const b = branches[i];
      // Slightly avoid dead-end branches if alternatives exist
      const hasExit = b.exitStraightEdgeIndex >= 0 ? 1.0 : 0.1;
      const baseW = b.turnType === 'straight' ? 2.4 : 1.0;
      totalWeight += baseW * hasExit;
    }

    let r = this.nextRand() * totalWeight;
    for (let i = 0; i < branches.length; i++) {
      const b = branches[i];
      const hasExit = b.exitStraightEdgeIndex >= 0 ? 1.0 : 0.1;
      const baseW = b.turnType === 'straight' ? 2.4 : 1.0;
      r -= baseW * hasExit;
      if (r <= 0) {
        this.plannedBranch = b;
        return;
      }
    }
    this.plannedBranch = branches[branches.length - 1];
  }

  private updateTurnSignalState(): void {
    if (this.turnSignalOverride !== null) {
      this.turnSignal = this.turnSignalOverride;
      return;
    }

    if (this.mode === 'intersection' && this.activeBranch) {
      if (this.activeBranch.turnType === 'left') {
        this.turnSignal = 'left';
      } else if (this.activeBranch.turnType === 'right') {
        this.turnSignal = 'right';
      } else {
        this.turnSignal = 'off';
      }
      return;
    }

    if (this.mode === 'straight' && this.plannedBranch && this.plannedBranch.turnType !== 'straight') {
      const rem = this.spanLength - this.distanceOnSpan;
      if (rem <= TRAFFIC_SIGNAL_LOOKAHEAD_M) {
        this.turnSignal = this.plannedBranch.turnType === 'left' ? 'left' : 'right';
        return;
      }
    }
    this.turnSignal = 'off';
  }

  private syncGroundHeight(): void {
    if (this.collisionWorld) {
      const g = this.collisionWorld.getGroundHeight(this.x, this.z, this.groundScratch);
      this.y = g.height;
    } else {
      this.y = 0;
    }
  }

  /**
   * Advances vehicle along directed lanes & Cubic Bezier intersection arcs.
   * Returns false only if the route reached an unexpected dead-end (caller should recycle to pool).
   * Strictly ZERO GC allocations.
   */
  public update(dt: number, outPose: TrafficFollowerPose): boolean {
    if (dt <= 0 || (!this.activeStraightEdge && !this.activeBranch)) {
      this.writePose(outPose);
      return this.isActive();
    }

    const safeDt = Math.min(dt, 0.05);
    this.prevYaw = this.yaw;

    // 1. Compute desired target speed from road zone + upcoming turn curvature + external hooks
    const zone: TrafficRoadZone = this.activeStraightEdge
      ? this.activeStraightEdge.zone
      : 'downtown';
    let targetSpeedMs = computeRoadTargetSpeedKmh(zone, this.driverSpeedFactor) * KMH_TO_MS;

    const turnSpeedMs = TRAFFIC_TURN_SPEED_KMH * this.driverSpeedFactor * KMH_TO_MS;

    if (this.mode === 'intersection' && this.activeBranch) {
      if (this.activeBranch.turnType !== 'straight') {
        // Hold smooth 22–28 km/h through apex, then smoothly begin accelerating in final 30% of turn
        const tArc = this.spanLength > 1e-4 ? this.distanceOnSpan / this.spanLength : 0;
        if (tArc > 0.72) {
          const exitBlend = (tArc - 0.72) / 0.28;
          targetSpeedMs = turnSpeedMs + (targetSpeedMs - turnSpeedMs) * exitBlend * 0.55;
        } else {
          targetSpeedMs = Math.min(targetSpeedMs, turnSpeedMs);
        }
      }
    } else if (
      this.mode === 'straight' &&
      this.plannedBranch &&
      this.plannedBranch.turnType !== 'straight'
    ) {
      const rem = this.spanLength - this.distanceOnSpan;
      if (rem < TRAFFIC_CORNER_BRAKE_LOOKAHEAD_M) {
        const approach01 = Math.max(0, Math.min(1, rem / TRAFFIC_CORNER_BRAKE_LOOKAHEAD_M));
        const cornerTarget = turnSpeedMs + (targetSpeedMs - turnSpeedMs) * (approach01 * approach01);
        targetSpeedMs = Math.min(targetSpeedMs, cornerTarget);
      }
    }

    // Apply Step 22/23 external hooks
    targetSpeedMs *= Math.max(0, Math.min(1, this.throttleOverride));
    if (this.externalSpeedLimit !== null) {
      targetSpeedMs = Math.min(targetSpeedMs, Math.max(0, this.externalSpeedLimit));
    }
    if (this.stopDistanceM !== null) {
      // Smooth kinematic braking envelope: v = sqrt(2 * a * d)
      const safeStopSpeed =
        this.stopDistanceM <= 0.35
          ? 0
          : Math.sqrt(2 * (this.brakeRateMs2 * 0.55) * (this.stopDistanceM - 0.35));
      targetSpeedMs = Math.min(targetSpeedMs, safeStopSpeed);
    }

    // 2. Integrate speed smoothly with natural acceleration/braking rates
    const prevSpeed = this.speedMs;
    const speedDelta = targetSpeedMs - this.speedMs;
    if (speedDelta > 0) {
      const maxAccel = this.accelRateMs2 * safeDt;
      this.speedMs += Math.min(speedDelta, maxAccel);
      this.lastDecelMs2 = 0;
      this.isBraking = false;
    } else if (speedDelta < 0) {
      const maxBrake = this.brakeRateMs2 * safeDt;
      const appliedDrop = Math.min(-speedDelta, maxBrake);
      this.speedMs -= appliedDrop;
      this.lastDecelMs2 = safeDt > 1e-5 ? appliedDrop / safeDt : 0;
      this.isBraking = this.lastDecelMs2 > 1.5 || (this.speedMs < 0.8 && targetSpeedMs < 0.3);
    } else {
      this.lastDecelMs2 = 0;
      this.isBraking = false;
    }
    if (this.speedMs < 0) this.speedMs = 0;
    if (this.brakeLightOverride !== null) {
      this.isBraking = this.brakeLightOverride || this.lastDecelMs2 > 1.5;
    }
    void prevSpeed;

    // 3. Advance arc-length distance along active span and seamlessly transition across edges
    let stepDist = this.speedMs * safeDt;
    if (this.stopDistanceM !== null) {
      this.stopDistanceM = Math.max(0, this.stopDistanceM - stepDist);
    }

    // Smooth lateral detour integration (proportional to forward motion so stopped cars don't slide sideways!)
    const effectiveLateralTarget = this.mode === 'intersection' ? 0 : this.targetLateralOffset;
    const latErr = effectiveLateralTarget - this.currentLateralOffset;
    if (Math.abs(latErr) > 0.004 && this.speedMs > 0.25) {
      const maxLatRate = Math.min(2.45, Math.max(0.85, this.speedMs * 0.62));
      const desiredLatVel = Math.max(-maxLatRate, Math.min(maxLatRate, latErr * 2.4));
      const velBlend = 1 - Math.exp(-8.5 * safeDt);
      this.lateralVelMs += (desiredLatVel - this.lateralVelMs) * velBlend;
      const nextLat = this.currentLateralOffset + this.lateralVelMs * safeDt;
      if ((latErr > 0 && nextLat > effectiveLateralTarget) || (latErr < 0 && nextLat < effectiveLateralTarget)) {
        this.currentLateralOffset = effectiveLateralTarget;
        this.lateralVelMs = 0;
      } else {
        this.currentLateralOffset = nextLat;
      }
    } else {
      this.lateralVelMs *= Math.exp(-10 * safeDt);
      if (Math.abs(latErr) <= 0.004) {
        this.currentLateralOffset = effectiveLateralTarget;
      }
    }

    let transitions = 0;
    while (stepDist > 0 && transitions < 4) {
      const rem = this.spanLength - this.distanceOnSpan;
      if (stepDist < rem) {
        this.distanceOnSpan += stepDist;
        stepDist = 0;
      } else {
        stepDist -= rem;
        transitions++;
        if (!this.advanceToNextSpan()) {
          this.writePose(outPose);
          return false;
        }
      }
    }

    // 4. Evaluate world (x, z), tangent heading, and analytic curvature steering
    const t = this.spanLength > 1e-4 ? Math.max(0, Math.min(1, this.distanceOnSpan / this.spanLength)) : 0;

    if (this.mode === 'straight' && this.activeStraightEdge) {
      const e = this.activeStraightEdge;
      // Left normal in Three.js (+Z fwd, +X left): leftX = dirZ, leftZ = -dirX
      const leftX = e.dirZ;
      const leftZ = -e.dirX;
      this.x = e.fromNode.x + (e.toNode.x - e.fromNode.x) * t + leftX * this.currentLateralOffset;
      this.z = e.fromNode.z + (e.toNode.z - e.fromNode.z) * t + leftZ * this.currentLateralOffset;

      const baseYaw = Math.atan2(e.dirX, e.dirZ);
      const latYawOffset =
        Math.abs(this.lateralVelMs) > 0.04 && this.speedMs > 0.35
          ? Math.max(-0.42, Math.min(0.42, Math.atan2(this.lateralVelMs, Math.max(1.8, this.speedMs))))
          : 0;
      this.yaw = baseYaw + latYawOffset;
      this.vx = e.dirX * this.speedMs + leftX * this.lateralVelMs;
      this.vz = e.dirZ * this.speedMs + leftZ * this.lateralVelMs;

      const targetSteer = Math.max(-this.maxSteerRad, Math.min(this.maxSteerRad, latYawOffset * 1.15));
      const steerDamp = 1 - Math.exp(-10 * safeDt);
      this.steerRad += (targetSteer - this.steerRad) * steerDamp;
    } else if (this.mode === 'intersection' && this.activeBranch) {
      const b = this.activeBranch;
      const sample = evaluateCubicBezier2D(
        b.p0x,
        b.p0z,
        b.p1x,
        b.p1z,
        b.p2x,
        b.p2z,
        b.p3x,
        b.p3z,
        t,
        this.bezierScratch
      );
      const tanLen = Math.hypot(sample.dx, sample.dz);
      if (tanLen > 1e-5) {
        const dirX = sample.dx / tanLen;
        const dirZ = sample.dz / tanLen;
        const leftX = dirZ;
        const leftZ = -dirX;
        this.x = sample.x + leftX * this.currentLateralOffset;
        this.z = sample.z + leftZ * this.currentLateralOffset;
        this.yaw = Math.atan2(dirX, dirZ);
        this.vx = dirX * this.speedMs;
        this.vz = dirZ * this.speedMs;
      } else {
        this.x = sample.x;
        this.z = sample.z;
      }
      const targetSteer =
        b.turnType === 'straight'
          ? 0
          : computeCurvatureSteerRad(
              sample.dx,
              sample.dz,
              sample.ddx,
              sample.ddz,
              this.wheelbase,
              this.maxSteerRad
            );
      const steerDamp = 1 - Math.exp(-12 * safeDt);
      this.steerRad += (targetSteer - this.steerRad) * steerDamp;
    }

    // Wrap shortest yaw delta for clean angularVelocity.y reporting to cannon-es kinematic body
    let dYaw = this.yaw - this.prevYaw;
    while (dYaw > Math.PI) dYaw -= Math.PI * 2;
    while (dYaw < -Math.PI) dYaw += Math.PI * 2;
    this.yawRateRad = safeDt > 1e-5 ? dYaw / safeDt : 0;

    this.updateTurnSignalState();
    this.syncGroundHeight();
    this.writePose(outPose);
    return true;
  }

  private advanceToNextSpan(): boolean {
    if (this.mode === 'straight') {
      if (!this.plannedBranch) {
        this.activeStraightEdge = null;
        this.activeBranch = null;
        return false;
      }
      this.mode = 'intersection';
      this.activeBranch = this.plannedBranch;
      this.plannedBranch = null;
      this.distanceOnSpan = 0;
      this.spanLength = this.activeBranch.approxLength;
      return true;
    }

    // Finished intersection Bezier arc -> enter outgoing straight lane edge
    const finishedBranch = this.activeBranch;
    if (!finishedBranch || finishedBranch.exitStraightEdgeIndex < 0) {
      this.activeStraightEdge = null;
      this.activeBranch = null;
      return false;
    }
    const nextEdge = this.graphIndex.spawnEdges[finishedBranch.exitStraightEdgeIndex];
    if (!nextEdge) {
      this.activeStraightEdge = null;
      this.activeBranch = null;
      return false;
    }

    this.mode = 'straight';
    this.activeStraightEdge = nextEdge;
    this.activeBranch = null;
    this.distanceOnSpan = 0;
    this.spanLength = nextEdge.length;
    this.pickNextBranchFromStopNode(nextEdge.toNode.id);
    return true;
  }

  private writePose(out: TrafficFollowerPose): void {
    out.x = this.x;
    out.y = this.y;
    out.z = this.z;
    out.yaw = this.yaw;
    out.vx = this.vx;
    out.vz = this.vz;
    out.speedMs = this.speedMs;
    out.yawRateRad = this.yawRateRad;
    out.steerRad = this.steerRad;
    out.turnSignal = this.turnSignal;
    out.isBraking = this.isBraking;
    out.isInTurn = this.mode === 'intersection' && this.activeBranch?.turnType !== 'straight';
    out.distanceToStopLine = this.getDistanceToStopLine();
    out.activeStraightEdgeIndex = this.getActiveStraightEdgeIndex();
    out.progressAlongEdge = this.getProgressAlongEdge();
    out.lateralOffset = this.currentLateralOffset;
    out.decelerationMs2 = this.lastDecelMs2;
  }
}
