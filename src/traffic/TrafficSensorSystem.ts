import type { CollisionWorld, CollisionResolution, GroundHeightResult } from '../physics/CollisionWorld';

export type TrafficObstacleKind =
  | 'traffic'
  | 'traffic_crashed'
  | 'player_car'
  | 'parked_car'
  | 'player_foot'
  | 'pedestrian'
  | 'fallen_prop';

/**
 * Lightweight zero-GC descriptor for fallen destructible street props (streetlamps,
 * traffic poles, benches) that lie across a road lane.
 */
export interface FallenPropObstacle {
  readonly id: string;
  readonly x: number;
  readonly z: number;
  readonly yaw: number;
  readonly halfWidth: number;
  readonly halfLength: number;
}

export interface TrafficObstacleEntry {
  id: string;
  kind: TrafficObstacleKind;
  x: number;
  z: number;
  yaw: number;
  sinYaw: number;
  cosYaw: number;
  vx: number;
  vz: number;
  speedMs: number;
  halfWidth: number;
  halfLength: number;
  radius: number;
  isStationary: boolean;
  isInIntersection: boolean;
  edgeIndex: number;
  priorityId: number;
  _queryStamp: number;
}

export interface TrafficSensorQuery {
  selfId: string;
  selfPriorityId: number;
  x: number;
  z: number;
  yaw: number;
  speedMs: number;
  halfWidth: number;
  halfLength: number;
  activeEdgeIndex: number;
  isInIntersection: boolean;
  distanceToStopLine: number;
  /** Optional curve-ahead look point (for upcoming or active Bezier turns) */
  hasCurveLookAhead: boolean;
  curveMidX: number;
  curveMidZ: number;
  curveDirX: number;
  curveDirZ: number;
  /** Intersection center ahead (when approaching stop-line <= 18m) */
  hasJunctionAhead: boolean;
  junctionCenterX: number;
  junctionCenterZ: number;
}

export interface TrafficSensorResult {
  hasObstacle: boolean;
  gapMeters: number;
  obstacleKind: TrafficObstacleKind | null;
  obstacleId: string | null;
  obstacleSpeedMs: number;
  obstacleIsStationary: boolean;
  /** Signed lateral position of obstacle in ego local frame (+X = left, -X = right) */
  obstacleLateralOffset: number;
  /** True when pedestrian/player on foot is directly ahead in the road corridor */
  pedestrianHazard: boolean;
  /** True when cross-traffic or player occupies the upcoming intersection */
  junctionConflict: boolean;
  junctionStopDistance: number;
  /** Dynamic forward lookahead distance used for this scan (meters) */
  lookAheadMeters: number;
  /** 3-zone forward fan occupancy */
  leftZoneBlocked: boolean;
  centerZoneBlocked: boolean;
  rightZoneBlocked: boolean;
  /** Closest hit world coordinates (for 1-Draw-Call AI debug rays) */
  hitX: number;
  hitZ: number;
}

export interface DetourCorridorResult {
  safe: boolean;
  /** Signed offset in ego right/left frame (+ = left of lane center, - = right of lane center) */
  targetLateralOffset: number;
  direction: 'left' | 'right' | 'none';
}

export const TRAFFIC_SENSOR_CELL_SIZE = 18.0;
const MAX_DYNAMIC_OBSTACLES = 256;
const CELL_KEY_BIAS = 2048;
const CELL_KEY_STRIDE = 4096;
const DETOUR_CANDIDATE_SHIFTS: readonly number[] = [2.65, 3.35, 4.0, -2.65, -3.35];
const DETOUR_PROBE_FRACS: readonly number[] = [0.15, 0.42, 0.72, 1.0];

function packCellKey(cx: number, cz: number): number {
  return (cx + CELL_KEY_BIAS) * CELL_KEY_STRIDE + (cz + CELL_KEY_BIAS);
}

export function computeDynamicLookAheadMeters(speedMs: number): number {
  const raw = 12.0 + Math.max(0, speedMs) * 1.4;
  return raw < 14.0 ? 14.0 : raw > 42.0 ? 42.0 : raw;
}

export function createTrafficSensorResult(): TrafficSensorResult {
  return {
    hasObstacle: false,
    gapMeters: Infinity,
    obstacleKind: null,
    obstacleId: null,
    obstacleSpeedMs: 0,
    obstacleIsStationary: false,
    obstacleLateralOffset: 0,
    pedestrianHazard: false,
    junctionConflict: false,
    junctionStopDistance: Infinity,
    lookAheadMeters: 14,
    leftZoneBlocked: false,
    centerZoneBlocked: false,
    rightZoneBlocked: false,
    hitX: 0,
    hitZ: 0,
  };
}

export function createDetourCorridorResult(): DetourCorridorResult {
  return {
    safe: false,
    targetLateralOffset: 0,
    direction: 'none',
  };
}

/**
 * Lightweight zero-GC Spatial Hash & 3-zone forward/curve/intersection/detour sensor
 * system for city traffic drivers (Step 22).
 *
 * - Cell size: 18m. All entry structs & bucket arrays are pre-allocated and reused every frame.
 * - Detects all 5 obstacle classes without any Three.js mesh raycasts:
 *   1) Other traffic vehicles (CRUISING, stopped, DYNAMIC_CRASHED)
 *   2) Player car & active parked/spawned cars on the carriageway
 *   3) Player on foot stepping onto or crossing the road
 *   4) Fallen destructible street props (streetlamps, poles, benches)
 *   5) Cross-traffic / vehicles occupying an upcoming intersection
 */
export class TrafficSensorSystem {
  public readonly cellSize: number;
  private readonly invCellSize: number;

  private readonly entries: TrafficObstacleEntry[] = [];
  private entryCount = 0;

  private readonly buckets = new Map<number, number[]>();
  private readonly activeCellKeys: number[] = [];
  private queryStamp = 0;

  // Scratch buffers for CollisionWorld curb/building checks (0 GC)
  private readonly groundScratch: GroundHeightResult = { height: 0, surface: 'road' };
  private readonly resolveScratch: CollisionResolution = {
    collided: false,
    pushX: 0,
    pushZ: 0,
    normalX: 0,
    normalZ: 0,
    colliderType: null,
  };

  constructor(cellSize = TRAFFIC_SENSOR_CELL_SIZE) {
    this.cellSize = Math.max(8, cellSize);
    this.invCellSize = 1 / this.cellSize;

    for (let i = 0; i < MAX_DYNAMIC_OBSTACLES; i++) {
      this.entries.push({
        id: '',
        kind: 'traffic',
        x: 0,
        z: 0,
        yaw: 0,
        sinYaw: 0,
        cosYaw: 1,
        vx: 0,
        vz: 0,
        speedMs: 0,
        halfWidth: 1,
        halfLength: 2.2,
        radius: 2.4,
        isStationary: false,
        isInIntersection: false,
        edgeIndex: -1,
        priorityId: 0,
        _queryStamp: 0,
      });
    }
  }

  /**
   * Resets the spatial hash for the current frame without releasing or allocating any arrays.
   */
  public beginFrame(): void {
    for (let i = 0; i < this.activeCellKeys.length; i++) {
      const bucket = this.buckets.get(this.activeCellKeys[i]);
      if (bucket) {
        bucket.length = 0;
      }
    }
    this.activeCellKeys.length = 0;
    this.entryCount = 0;
  }

  public getObstacleCount(): number {
    return this.entryCount;
  }

  /**
   * Inserts a dynamic obstacle into the 18m Spatial Hash (0 allocations).
   */
  public addObstacle(
    id: string,
    kind: TrafficObstacleKind,
    x: number,
    z: number,
    yaw: number,
    vx: number,
    vz: number,
    halfWidth: number,
    halfLength: number,
    isInIntersection = false,
    edgeIndex = -1,
    priorityId = 0
  ): void {
    if (this.entryCount >= MAX_DYNAMIC_OBSTACLES) return;

    const idx = this.entryCount++;
    const e = this.entries[idx];
    const speedMs = Math.hypot(vx, vz);
    const radius = Math.hypot(halfWidth, halfLength);

    e.id = id;
    e.kind = kind;
    e.x = x;
    e.z = z;
    e.yaw = yaw;
    e.sinYaw = Math.sin(yaw);
    e.cosYaw = Math.cos(yaw);
    e.vx = vx;
    e.vz = vz;
    e.speedMs = speedMs;
    e.halfWidth = halfWidth;
    e.halfLength = halfLength;
    e.radius = radius;
    e.isStationary = speedMs < 0.75;
    e.isInIntersection = isInIntersection;
    e.edgeIndex = edgeIndex;
    e.priorityId = priorityId;
    e._queryStamp = 0;

    const minCx = Math.floor((x - radius) * this.invCellSize);
    const maxCx = Math.floor((x + radius) * this.invCellSize);
    const minCz = Math.floor((z - radius) * this.invCellSize);
    const maxCz = Math.floor((z + radius) * this.invCellSize);

    for (let cx = minCx; cx <= maxCx; cx++) {
      for (let cz = minCz; cz <= maxCz; cz++) {
        const key = packCellKey(cx, cz);
        let bucket = this.buckets.get(key);
        if (!bucket) {
          bucket = [];
          this.buckets.set(key, bucket);
        }
        if (bucket.length === 0) {
          this.activeCellKeys.push(key);
        }
        bucket.push(idx);
      }
    }
  }

  private nextStamp(): number {
    this.queryStamp = (this.queryStamp + 1) | 0;
    if (this.queryStamp <= 0) {
      this.queryStamp = 1;
      for (let i = 0; i < this.entryCount; i++) {
        this.entries[i]._queryStamp = 0;
      }
    }
    return this.queryStamp;
  }

  /**
   * Executes the 3-zone forward sweep + curve lookahead + intersection conflict scan
   * for a single traffic vehicle into `out` (strictly 0 heap allocations).
   */
  public scanForward(query: TrafficSensorQuery, out: TrafficSensorResult): TrafficSensorResult {
    const lookAhead = computeDynamicLookAheadMeters(query.speedMs);

    out.hasObstacle = false;
    out.gapMeters = Infinity;
    out.obstacleKind = null;
    out.obstacleId = null;
    out.obstacleSpeedMs = 0;
    out.obstacleIsStationary = false;
    out.obstacleLateralOffset = 0;
    out.pedestrianHazard = false;
    out.junctionConflict = false;
    out.junctionStopDistance = Infinity;
    out.lookAheadMeters = lookAhead;
    out.leftZoneBlocked = false;
    out.centerZoneBlocked = false;
    out.rightZoneBlocked = false;

    const fwdX = Math.sin(query.yaw);
    const fwdZ = Math.cos(query.yaw);
    // In Three.js (+Z forward, +X left, +Y yaw): left unit vector = (cos(yaw), -sin(yaw))
    const leftX = fwdZ;
    const leftZ = -fwdX;

    out.hitX = query.x + fwdX * (query.halfLength + lookAhead);
    out.hitZ = query.z + fwdZ * (query.halfLength + lookAhead);

    // Compute world AABB covering ego forward corridor (+ optional turn curve + junction)
    const reach = lookAhead + query.halfLength + 4.0;
    const endX = query.x + fwdX * reach;
    const endZ = query.z + fwdZ * reach;
    let minX = Math.min(query.x, endX) - 7.5;
    let maxX = Math.max(query.x, endX) + 7.5;
    let minZ = Math.min(query.z, endZ) - 7.5;
    let maxZ = Math.max(query.z, endZ) + 7.5;

    if (query.hasCurveLookAhead) {
      const cEndX = query.curveMidX + query.curveDirX * 14.0;
      const cEndZ = query.curveMidZ + query.curveDirZ * 14.0;
      minX = Math.min(minX, query.curveMidX - 6, cEndX - 6);
      maxX = Math.max(maxX, query.curveMidX + 6, cEndX + 6);
      minZ = Math.min(minZ, query.curveMidZ - 6, cEndZ - 6);
      maxZ = Math.max(maxZ, query.curveMidZ + 6, cEndZ + 6);
    }
    if (query.hasJunctionAhead) {
      minX = Math.min(minX, query.junctionCenterX - 12.5);
      maxX = Math.max(maxX, query.junctionCenterX + 12.5);
      minZ = Math.min(minZ, query.junctionCenterZ - 12.5);
      maxZ = Math.max(maxZ, query.junctionCenterZ + 12.5);
    }

    const minCx = Math.floor(minX * this.invCellSize);
    const maxCx = Math.floor(maxX * this.invCellSize);
    const minCz = Math.floor(minZ * this.invCellSize);
    const maxCz = Math.floor(maxZ * this.invCellSize);

    const stamp = this.nextStamp();

    // 3-zone lane corridor half-widths (center + left edge + right edge)
    const egoHalfW = query.halfWidth;
    const laneSweepHalfW = egoHalfW + 0.32; // slight safety cushion beyond mirrors
    const zoneSplit = egoHalfW * 0.42;

    for (let cx = minCx; cx <= maxCx; cx++) {
      for (let cz = minCz; cz <= maxCz; cz++) {
        const bucket = this.buckets.get(packCellKey(cx, cz));
        if (!bucket || bucket.length === 0) continue;

        for (let i = 0; i < bucket.length; i++) {
          const obs = this.entries[bucket[i]];
          if (obs._queryStamp === stamp) continue;
          obs._queryStamp = stamp;

          if (obs.id === query.selfId) continue;

          const dx = obs.x - query.x;
          const dz = obs.z - query.z;

          // --- A. Forward 3-zone corridor check in ego heading frame ---
          const localFwd = dx * fwdX + dz * fwdZ;
          const localLeft = dx * leftX + dz * leftZ;

          // Project obstacle's oriented bounding box (OBB) extents onto ego forward & lateral axes!
          // Handles cars parked crosswise (90 deg) or diagonally across the lane accurately!
          const obsFwdExtent =
            Math.abs(obs.sinYaw * fwdX + obs.cosYaw * fwdZ) * obs.halfLength +
            Math.abs(obs.cosYaw * fwdX - obs.sinYaw * fwdZ) * obs.halfWidth;
          const obsLatExtent =
            Math.abs(obs.sinYaw * leftX + obs.cosYaw * leftZ) * obs.halfLength +
            Math.abs(obs.cosYaw * leftX - obs.sinYaw * leftZ) * obs.halfWidth;

          const bumperGap = localFwd - query.halfLength - obsFwdExtent;

          // Slight extra lateral sensitivity for pedestrians / player on foot stepping into road
          const extraPedMargin =
            obs.kind === 'player_foot' || obs.kind === 'pedestrian' ? 0.55 : 0.0;
          const latCorridor = laneSweepHalfW + obsLatExtent + extraPedMargin;

          let hitsPath = false;
          let effectiveGap = bumperGap;
          let effectiveLat = localLeft;

          if (bumperGap > -1.2 && bumperGap <= lookAhead && Math.abs(localLeft) <= latCorridor) {
            // Check relative heading to avoid phantom braking for oncoming cars on adjacent lane
            // (ONLY ignore if obstacle is a cruising traffic car going strictly opposite AND laterally separated)
            const headingDot = fwdX * obs.sinYaw + fwdZ * obs.cosYaw;
            const isStrictOncomingTraffic =
              obs.kind === 'traffic' &&
              !obs.isStationary &&
              headingDot < -0.65 &&
              Math.abs(localLeft) > egoHalfW + obs.halfWidth * 0.55;

            if (!isStrictOncomingTraffic) {
              hitsPath = true;
            }
          }

          // --- B. Curve-ahead secondary sweep when turning at an intersection ---
          if (!hitsPath && query.hasCurveLookAhead && obs.kind !== 'parked_car') {
            const cdx = obs.x - query.curveMidX;
            const cdz = obs.z - query.curveMidZ;
            const cFwd = cdx * query.curveDirX + cdz * query.curveDirZ;
            const cLeft = cdx * query.curveDirZ - cdz * query.curveDirX;
            const cObsFwd =
              Math.abs(obs.sinYaw * query.curveDirX + obs.cosYaw * query.curveDirZ) *
                obs.halfLength +
              Math.abs(obs.cosYaw * query.curveDirX - obs.sinYaw * query.curveDirZ) *
                obs.halfWidth;
            const cObsLat =
              Math.abs(obs.sinYaw * query.curveDirZ - obs.cosYaw * query.curveDirX) *
                obs.halfLength +
              Math.abs(obs.cosYaw * query.curveDirZ + obs.sinYaw * query.curveDirX) *
                obs.halfWidth;

            const distToCurveMid = Math.hypot(
              query.curveMidX - query.x,
              query.curveMidZ - query.z
            );
            const curveGap = distToCurveMid + cFwd - query.halfLength - cObsFwd;
            if (
              cFwd > -1.0 &&
              curveGap > -0.5 &&
              curveGap <= Math.min(lookAhead, 24.0) &&
              Math.abs(cLeft) <= laneSweepHalfW + cObsLat + extraPedMargin
            ) {
              const headingDotCurve =
                query.curveDirX * obs.sinYaw + query.curveDirZ * obs.cosYaw;
              const oncomingOnCurve =
                obs.kind === 'traffic' &&
                !obs.isStationary &&
                headingDotCurve < -0.65 &&
                Math.abs(cLeft) > egoHalfW + obs.halfWidth * 0.5;
              if (!oncomingOnCurve) {
                hitsPath = true;
                effectiveGap = curveGap;
                effectiveLat = cLeft;
              }
            }
          }

          if (hitsPath) {
            const clampedGap = Math.max(0, effectiveGap);
            // Update 3-zone occupancy flags (left / center / right)
            if (effectiveLat + obsLatExtent >= zoneSplit) out.leftZoneBlocked = true;
            if (effectiveLat - obsLatExtent <= -zoneSplit) out.rightZoneBlocked = true;
            if (Math.abs(effectiveLat) <= zoneSplit + obsLatExtent) out.centerZoneBlocked = true;

            if (
              (obs.kind === 'player_foot' || obs.kind === 'pedestrian') &&
              clampedGap <= Math.min(lookAhead, 24.0)
            ) {
              out.pedestrianHazard = true;
            }

            if (clampedGap < out.gapMeters) {
              out.hasObstacle = true;
              out.gapMeters = clampedGap;
              out.obstacleKind = obs.kind;
              out.obstacleId = obs.id;
              // Project obstacle velocity along our forward travel axis for accurate IDM closing rate
              const projSpeed =
                obs.kind === 'player_foot' ||
                obs.kind === 'pedestrian' ||
                obs.kind === 'fallen_prop'
                  ? 0
                  : Math.max(0, obs.vx * fwdX + obs.vz * fwdZ);
              out.obstacleSpeedMs = projSpeed;
              out.obstacleIsStationary = obs.isStationary;
              out.obstacleLateralOffset = effectiveLat;
              out.hitX = obs.x;
              out.hitZ = obs.z;
            }
          }

          // --- C. Intersection Conflict Check (YIELDING_JUNCTION) ---
          if (
            query.hasJunctionAhead &&
            !query.isInIntersection &&
            query.distanceToStopLine >= 0.2 &&
            query.distanceToStopLine <= 16.5 &&
            (obs.kind === 'traffic' || obs.kind === 'traffic_crashed' || obs.kind === 'player_car')
          ) {
            const jdx = obs.x - query.junctionCenterX;
            const jdz = obs.z - query.junctionCenterZ;
            const jDistSq = jdx * jdx + jdz * jdz;
            if (jDistSq <= 10.5 * 10.5) {
              const headingDot = fwdX * obs.sinYaw + fwdZ * obs.cosYaw;
              const isCrossOrOccupied =
                obs.kind === 'player_car' ||
                obs.kind === 'traffic_crashed' ||
                obs.isInIntersection ||
                Math.abs(headingDot) < 0.55;

              if (isCrossOrOccupied) {
                // Avoid symmetric deadlock if two bots are both stopped at opposite entries:
                // yield to moving cross-traffic, player, crashed car, or already-inside-junction traffic.
                const obsMovingOrInside =
                  obs.kind !== 'traffic' || obs.isInIntersection || obs.speedMs > 1.2 || obs.priorityId < query.selfPriorityId;
                if (obsMovingOrInside) {
                  out.junctionConflict = true;
                  if (query.distanceToStopLine < out.junctionStopDistance) {
                    out.junctionStopDistance = query.distanceToStopLine;
                  }
                }
              }
            }
          }
        }
      }
    }

    return out;
  }

  /**
   * Evaluates whether a safe lateral detour around a stationary obstacle is possible
   * WITHOUT mounting sidewalks, hitting buildings/barriers, or colliding with adjacent/oncoming cars.
   *
   * Prioritizes shifting toward the center of the road (left side in right-hand traffic: +lateralOffset)
   * and falls back to right side (-lateralOffset) if clear on road asphalt.
   */
  public evaluateDetourCorridor(
    query: TrafficSensorQuery,
    collisionWorld: CollisionWorld | null,
    out: DetourCorridorResult,
    blockingObstacleId: string | null = null
  ): DetourCorridorResult {
    out.safe = false;
    out.targetLateralOffset = 0;
    out.direction = 'none';

    // Never start a lateral detour inside an intersection or right on top of a stop line
    if (query.isInIntersection || query.distanceToStopLine < 5.5) {
      return out;
    }

    const fwdX = Math.sin(query.yaw);
    const fwdZ = Math.cos(query.yaw);
    // +X local = left of lane (center of two-way street in right-hand traffic)
    const leftX = fwdZ;
    const leftZ = -fwdX;

    // Scale corridor probe reach cleanly so cars approaching an intersection can still pass a stopped player
    const maxProbeDist = Number.isFinite(query.distanceToStopLine)
      ? Math.min(20.0, Math.max(9.0, query.distanceToStopLine - 1.5))
      : 20.0;

    for (let c = 0; c < DETOUR_CANDIDATE_SHIFTS.length; c++) {
      const shift = DETOUR_CANDIDATE_SHIFTS[c];
      let corridorClear = true;

      // 1. Static geometry & curb check: every probe along shifted corridor + outer wheel edge MUST stay on 'road'
      if (collisionWorld) {
        const edgeSign = shift > 0 ? 1 : -1;
        const outerEdgeShift = shift + edgeSign * (query.halfWidth + 0.25);

        for (let p = 0; p < DETOUR_PROBE_FRACS.length; p++) {
          const dist = Math.max(2.0, maxProbeDist * DETOUR_PROBE_FRACS[p]);
          const px = query.x + fwdX * dist + leftX * shift;
          const pz = query.z + fwdZ * dist + leftZ * shift;
          const gCenter = collisionWorld.getGroundHeight(px, pz, this.groundScratch);
          if (gCenter.surface !== 'road') {
            corridorClear = false;
            break;
          }

          // Check outer wheel edge to guarantee tires NEVER mount the sidewalk curb
          const ox = query.x + fwdX * dist + leftX * outerEdgeShift;
          const oz = query.z + fwdZ * dist + leftZ * outerEdgeShift;
          const gOuter = collisionWorld.getGroundHeight(ox, oz, this.groundScratch);
          if (gOuter.surface !== 'road') {
            corridorClear = false;
            break;
          }

          // Check buildings, barriers, and active static street props
          const col = collisionWorld.resolveCircle(
            px,
            pz,
            query.halfWidth + 0.35,
            this.resolveScratch
          );
          if (col.collided) {
            corridorClear = false;
            break;
          }
        }
      }

      if (!corridorClear) continue;

      // 2. Dynamic corridor check via Spatial Hash: forward passing corridor + rear blind spot
      const corEndDist = Math.max(16.0, maxProbeDist + 4.0);
      const corStartX = query.x - fwdX * 6.5 + leftX * shift;
      const corStartZ = query.z - fwdZ * 6.5 + leftZ * shift;
      const corEndX = query.x + fwdX * corEndDist + leftX * shift;
      const corEndZ = query.z + fwdZ * corEndDist + leftZ * shift;

      const minCx = Math.floor((Math.min(corStartX, corEndX) - 4.0) * this.invCellSize);
      const maxCx = Math.floor((Math.max(corStartX, corEndX) + 4.0) * this.invCellSize);
      const minCz = Math.floor((Math.min(corStartZ, corEndZ) - 4.0) * this.invCellSize);
      const maxCz = Math.floor((Math.max(corStartZ, corEndZ) + 4.0) * this.invCellSize);

      const stamp = this.nextStamp();

      for (let cx = minCx; cx <= maxCx && corridorClear; cx++) {
        for (let cz = minCz; cz <= maxCz && corridorClear; cz++) {
          const bucket = this.buckets.get(packCellKey(cx, cz));
          if (!bucket || bucket.length === 0) continue;

          for (let i = 0; i < bucket.length; i++) {
            const obs = this.entries[bucket[i]];
            if (obs._queryStamp === stamp) continue;
            obs._queryStamp = stamp;
            if (obs.id === query.selfId) continue;

            const dx = obs.x - query.x;
            const dz = obs.z - query.z;
            const localFwd = dx * fwdX + dz * fwdZ;
            const localLeft = dx * leftX + dz * leftZ;

            const obsFwdExt =
              Math.abs(obs.sinYaw * fwdX + obs.cosYaw * fwdZ) * obs.halfLength +
              Math.abs(obs.cosYaw * fwdX - obs.sinYaw * fwdZ) * obs.halfWidth;
            const obsLatExt =
              Math.abs(obs.sinYaw * leftX + obs.cosYaw * leftZ) * obs.halfLength +
              Math.abs(obs.cosYaw * leftX - obs.sinYaw * leftZ) * obs.halfWidth;

            const inLongRange =
              localFwd + obsFwdExt >= -6.0 && localFwd - obsFwdExt <= corEndDist;
            const latDistToShift = Math.abs(localLeft - shift);

            // For the stationary obstacle we are actively steering around, verify the chosen shift
            // clears its outer profile cleanly (smaller margin so wider shifts like 3.35-4.0m pass
            // angled/sideways player cars instead of rejecting all detours!).
            const isTargetBlocker = blockingObstacleId !== null && obs.id === blockingObstacleId;
            const requiredClearance = isTargetBlocker
              ? query.halfWidth + obsLatExt + 0.12
              : query.halfWidth + obsLatExt + 0.55;

            if (inLongRange && latDistToShift <= requiredClearance) {
              corridorClear = false;
              break;
            }
          }
        }
      }

      if (corridorClear) {
        out.safe = true;
        out.targetLateralOffset = shift;
        out.direction = shift > 0 ? 'left' : 'right';
        return out;
      }
    }

    return out;
  }
}
