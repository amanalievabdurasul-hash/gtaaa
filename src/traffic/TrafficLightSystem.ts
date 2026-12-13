import type { CityData, RoadIntersection } from '../world/CityLayout';
import type { TrafficLightAxis, TrafficLightPoleData } from '../world/CityPropsBuilder';
import type { TrafficGraphIndex } from './TrafficPathFollower';

export type TrafficSignalColor = 'GREEN' | 'YELLOW' | 'RED' | 'NONE';

export type TrafficLightPhase =
  | 'NS_GREEN'
  | 'NS_YELLOW'
  | 'ALL_RED_1'
  | 'EW_GREEN'
  | 'EW_YELLOW'
  | 'ALL_RED_2';

export interface TrafficEdgeSignalQuery {
  state: TrafficSignalColor;
  timeRemaining: number;
  intersectionId: string | null;
  axis: TrafficLightAxis | null;
  isBrokenAllPoles: boolean;
  /** Exact stop-line distance offset before intersection edge */
  stopLineX: number;
  stopLineZ: number;
}

export interface StopLineDebugSegment {
  readonly x: number;
  readonly z: number;
  readonly dirX: number;
  readonly dirZ: number;
  readonly halfWidth: number;
  readonly intersectionIndex: number;
  readonly axis: TrafficLightAxis;
}

export interface TrafficIntersectionControllerState {
  readonly id: string;
  readonly index: number;
  readonly x: number;
  readonly z: number;
  readonly col: number;
  readonly row: number;
  readonly isHighway: boolean;
  readonly nsGreenSec: number;
  readonly ewGreenSec: number;
  readonly yellowSec: number;
  readonly allRedSec: number;
  readonly cycleDurationSec: number;
  phase: TrafficLightPhase;
  phaseTimer: number;
  phaseDuration: number;
  dirtyVisuals: boolean;
  nsPoleIndices: number[];
  ewPoleIndices: number[];
  nsBrokenCount: number;
  ewBrokenCount: number;
}

interface EdgeSignalBinding {
  readonly intersectionIndex: number;
  readonly axis: TrafficLightAxis;
  readonly stopLineX: number;
  readonly stopLineZ: number;
}

const YELLOW_DURATION_SEC = 2.8;
const ALL_RED_DURATION_SEC = 1.3;
const PEDESTRIAN_MIN_GREEN_MARGIN_SEC = 3.5;

export function createTrafficEdgeSignalQuery(): TrafficEdgeSignalQuery {
  return {
    state: 'NONE',
    timeRemaining: 0,
    intersectionId: null,
    axis: null,
    isBrokenAllPoles: false,
    stopLineX: 0,
    stopLineZ: 0,
  };
}

/**
 * Pure phase evaluation helper: returns the active lamp color for a given axis ('NS' | 'EW')
 * during any of the 6 safe intersection cycle phases.
 */
export function getAxisSignalForPhase(
  phase: TrafficLightPhase,
  axis: TrafficLightAxis
): TrafficSignalColor {
  if (axis === 'NS') {
    if (phase === 'NS_GREEN') return 'GREEN';
    if (phase === 'NS_YELLOW') return 'YELLOW';
    return 'RED';
  }
  if (phase === 'EW_GREEN') return 'GREEN';
  if (phase === 'EW_YELLOW') return 'YELLOW';
  return 'RED';
}

/**
 * Computes deterministic Green Wave cycle start offset from intersection grid coordinates
 * so major corridors switch in realistic cascading waves rather than all in lockstep.
 */
export function computeGreenWaveOffsetSec(
  col: number,
  row: number,
  cycleDurationSec: number
): number {
  const raw = Math.abs(col * 7.5 + row * 11.0);
  return cycleDurationSec > 0 ? raw % cycleDurationSec : 0;
}

/**
 * Step 23: Central Living Traffic Light Controller across all signalized city intersections.
 *
 * - Runs a collision-free 6-phase cycle (NS_GREEN -> NS_YELLOW -> ALL_RED_1 -> EW_GREEN -> EW_YELLOW -> ALL_RED_2).
 * - Deterministic Green Wave phase staggering by city grid coordinates.
 * - O(1) zero-allocation queries for TrafficManager (`getSignalForEdge`) and Step 24 Pedestrians (`canPedestrianCross`).
 * - Tracks per-pole knocked-down state (`onTrafficLightBroken`) and marks `dirtyVisuals = true`
 *   strictly on phase transitions or pole destruction/restoration.
 */
export class TrafficLightSystem {
  public readonly poles: readonly TrafficLightPoleData[];
  public readonly intersections: readonly TrafficIntersectionControllerState[];
  public readonly stopLineDebugSegments: readonly StopLineDebugSegment[];

  private readonly intersectionById = new Map<string, TrafficIntersectionControllerState>();
  private readonly poleIndexById = new Map<string, number>();
  private readonly poleToIntersectionIndex: Int32Array;
  private readonly poleBrokenFlags: Uint8Array;
  private readonly edgeBindingsByIndex: (EdgeSignalBinding | null)[];
  private readonly edgeBindingsById = new Map<string, EdgeSignalBinding>();
  private dirtyVisualsAny = true;
  private disposed = false;

  constructor(
    cityData: CityData,
    poles: readonly TrafficLightPoleData[],
    graphIndex: TrafficGraphIndex
  ) {
    this.poles = poles;
    this.poleToIntersectionIndex = new Int32Array(poles.length).fill(-1);
    this.poleBrokenFlags = new Uint8Array(poles.length);

    const cityIntersectionById = new Map<string, RoadIntersection>();
    for (let i = 0; i < cityData.intersections.length; i++) {
      cityIntersectionById.set(cityData.intersections[i].id, cityData.intersections[i]);
    }

    // 1. Create intersection controllers ONLY for intersections that actually have signal poles installed
    const controllers: TrafficIntersectionControllerState[] = [];
    for (let p = 0; p < poles.length; p++) {
      const pole = poles[p];
      this.poleIndexById.set(pole.poleId, p);

      let ctrl = this.intersectionById.get(pole.intersectionId);
      if (!ctrl) {
        const cityInter = cityIntersectionById.get(pole.intersectionId);
        const col = cityInter?.col ?? 0;
        const row = cityInter?.row ?? 0;
        const isHighway = cityInter?.isHighway ?? pole.isHighway;
        const isDowntownCore = col >= 3 && col <= 9 && row >= 2 && row <= 8;

        // Importance-scaled green phases (13–17s): wider avenues/downtown get slightly longer greens
        const roadWidthNS = cityInter?.roadWidthZ ?? 14;
        const roadWidthEW = cityInter?.roadWidthX ?? 14;
        const baseNs = isHighway ? 16.5 : isDowntownCore ? 15.0 : 13.5;
        const baseEw = isHighway ? 15.5 : isDowntownCore ? 14.5 : 13.5;
        const nsGreenSec = Math.min(17.0, Math.max(13.0, baseNs + (roadWidthNS >= 16 ? 1.0 : 0)));
        const ewGreenSec = Math.min(17.0, Math.max(13.0, baseEw + (roadWidthEW >= 16 ? 1.0 : 0)));

        const cycleDurationSec =
          nsGreenSec + YELLOW_DURATION_SEC + ALL_RED_DURATION_SEC +
          ewGreenSec + YELLOW_DURATION_SEC + ALL_RED_DURATION_SEC;

        ctrl = {
          id: pole.intersectionId,
          index: controllers.length,
          x: cityInter?.x ?? pole.worldPos.x,
          z: cityInter?.z ?? pole.worldPos.z,
          col,
          row,
          isHighway,
          nsGreenSec,
          ewGreenSec,
          yellowSec: YELLOW_DURATION_SEC,
          allRedSec: ALL_RED_DURATION_SEC,
          cycleDurationSec,
          phase: 'NS_GREEN',
          phaseTimer: 0,
          phaseDuration: nsGreenSec,
          dirtyVisuals: true,
          nsPoleIndices: [],
          ewPoleIndices: [],
          nsBrokenCount: 0,
          ewBrokenCount: 0,
        };

        // Apply deterministic Green Wave phase offset so city intersections cascade organically
        const initialOffset = computeGreenWaveOffsetSec(col, row, cycleDurationSec);
        this.applyCycleTimeToController(ctrl, initialOffset);

        controllers.push(ctrl);
        this.intersectionById.set(ctrl.id, ctrl);
      }

      this.poleToIntersectionIndex[p] = ctrl.index;
      if (pole.axis === 'NS') {
        ctrl.nsPoleIndices.push(p);
      } else {
        ctrl.ewPoleIndices.push(p);
      }
    }

    this.intersections = controllers;

    // 2. Bind every incoming straight road edge in TrafficGraphIndex to its target signalized intersection & axis (O(1) array!)
    const edgeCount = graphIndex.spawnEdges.length;
    this.edgeBindingsByIndex = new Array<EdgeSignalBinding | null>(edgeCount).fill(null);
    const debugSegments: StopLineDebugSegment[] = [];

    for (let eIdx = 0; eIdx < edgeCount; eIdx++) {
      const edge = graphIndex.spawnEdges[eIdx];
      const stopNode = edge.toNode;
      if (!stopNode.isStopLine || !stopNode.intersectionId) continue;

      const ctrl = this.intersectionById.get(stopNode.intersectionId);
      if (!ctrl) continue;

      const axis: TrafficLightAxis =
        Math.abs(edge.dirZ) >= Math.abs(edge.dirX) ? 'NS' : 'EW';
      const binding: EdgeSignalBinding = {
        intersectionIndex: ctrl.index,
        axis,
        stopLineX: stopNode.x,
        stopLineZ: stopNode.z,
      };
      this.edgeBindingsByIndex[eIdx] = binding;
      this.edgeBindingsById.set(`${edge.fromNode.id}->${edge.toNode.id}`, binding);

      debugSegments.push({
        x: stopNode.x,
        z: stopNode.z,
        dirX: edge.dirX,
        dirZ: edge.dirZ,
        halfWidth: edge.isHighway ? 1.85 : 1.75,
        intersectionIndex: ctrl.index,
        axis,
      });
    }

    this.stopLineDebugSegments = debugSegments;
    this.dirtyVisualsAny = true;
  }

  private applyCycleTimeToController(
    ctrl: TrafficIntersectionControllerState,
    cycleTimeSec: number
  ): void {
    let t = cycleTimeSec % ctrl.cycleDurationSec;
    if (t < 0) t += ctrl.cycleDurationSec;

    if (t < ctrl.nsGreenSec) {
      ctrl.phase = 'NS_GREEN';
      ctrl.phaseTimer = t;
      ctrl.phaseDuration = ctrl.nsGreenSec;
      return;
    }
    t -= ctrl.nsGreenSec;

    if (t < ctrl.yellowSec) {
      ctrl.phase = 'NS_YELLOW';
      ctrl.phaseTimer = t;
      ctrl.phaseDuration = ctrl.yellowSec;
      return;
    }
    t -= ctrl.yellowSec;

    if (t < ctrl.allRedSec) {
      ctrl.phase = 'ALL_RED_1';
      ctrl.phaseTimer = t;
      ctrl.phaseDuration = ctrl.allRedSec;
      return;
    }
    t -= ctrl.allRedSec;

    if (t < ctrl.ewGreenSec) {
      ctrl.phase = 'EW_GREEN';
      ctrl.phaseTimer = t;
      ctrl.phaseDuration = ctrl.ewGreenSec;
      return;
    }
    t -= ctrl.ewGreenSec;

    if (t < ctrl.yellowSec) {
      ctrl.phase = 'EW_YELLOW';
      ctrl.phaseTimer = t;
      ctrl.phaseDuration = ctrl.yellowSec;
      return;
    }
    t -= ctrl.yellowSec;

    ctrl.phase = 'ALL_RED_2';
    ctrl.phaseTimer = t;
    ctrl.phaseDuration = ctrl.allRedSec;
  }

  private advancePhase(ctrl: TrafficIntersectionControllerState): void {
    switch (ctrl.phase) {
      case 'NS_GREEN':
        ctrl.phase = 'NS_YELLOW';
        ctrl.phaseDuration = ctrl.yellowSec;
        break;
      case 'NS_YELLOW':
        ctrl.phase = 'ALL_RED_1';
        ctrl.phaseDuration = ctrl.allRedSec;
        break;
      case 'ALL_RED_1':
        ctrl.phase = 'EW_GREEN';
        ctrl.phaseDuration = ctrl.ewGreenSec;
        break;
      case 'EW_GREEN':
        ctrl.phase = 'EW_YELLOW';
        ctrl.phaseDuration = ctrl.yellowSec;
        break;
      case 'EW_YELLOW':
        ctrl.phase = 'ALL_RED_2';
        ctrl.phaseDuration = ctrl.allRedSec;
        break;
      case 'ALL_RED_2':
        ctrl.phase = 'NS_GREEN';
        ctrl.phaseDuration = ctrl.nsGreenSec;
        break;
    }
    ctrl.dirtyVisuals = true;
    this.dirtyVisualsAny = true;
  }

  /**
   * Advances all intersection phase timers (0 GC allocations).
   */
  public update(dt: number): void {
    if (this.disposed || dt <= 0) return;
    const safeDt = Math.min(dt, 0.25);
    const list = this.intersections;

    for (let i = 0; i < list.length; i++) {
      const ctrl = list[i];
      ctrl.phaseTimer += safeDt;
      while (ctrl.phaseTimer >= ctrl.phaseDuration) {
        ctrl.phaseTimer -= ctrl.phaseDuration;
        this.advancePhase(ctrl);
      }
    }
  }

  /**
   * Called by DestructibleManager when a player or vehicle knocks down or restores a traffic light pole.
   */
  public onTrafficLightBroken(poleId: string, broken: boolean): void {
    const poleIndex = this.poleIndexById.get(poleId);
    if (poleIndex === undefined) return;
    this.setPoleBrokenByIndex(poleIndex, broken);
  }

  public setPoleBrokenByIndex(poleIndex: number, broken: boolean): void {
    if (poleIndex < 0 || poleIndex >= this.poles.length) return;
    const nextFlag = broken ? 1 : 0;
    if (this.poleBrokenFlags[poleIndex] === nextFlag) return;

    this.poleBrokenFlags[poleIndex] = nextFlag;
    const interIdx = this.poleToIntersectionIndex[poleIndex];
    if (interIdx >= 0) {
      const ctrl = this.intersections[interIdx];
      const delta = broken ? 1 : -1;
      if (this.poles[poleIndex].axis === 'NS') {
        ctrl.nsBrokenCount = Math.max(0, ctrl.nsBrokenCount + delta);
      } else {
        ctrl.ewBrokenCount = Math.max(0, ctrl.ewBrokenCount + delta);
      }
      ctrl.dirtyVisuals = true;
      this.dirtyVisualsAny = true;
    }
  }

  public isPoleBroken(poleIndex: number): boolean {
    if (poleIndex < 0 || poleIndex >= this.poleBrokenFlags.length) return false;
    return this.poleBrokenFlags[poleIndex] === 1;
  }

  public isPoleBrokenById(poleId: string): boolean {
    const idx = this.poleIndexById.get(poleId);
    return idx !== undefined ? this.poleBrokenFlags[idx] === 1 : false;
  }

  public getIntersectionIndexForPole(poleIndex: number): number {
    return poleIndex >= 0 && poleIndex < this.poleToIntersectionIndex.length
      ? this.poleToIntersectionIndex[poleIndex]
      : -1;
  }

  public hasDirtyVisuals(): boolean {
    return this.dirtyVisualsAny;
  }

  public clearDirtyVisuals(): void {
    if (!this.dirtyVisualsAny) return;
    for (let i = 0; i < this.intersections.length; i++) {
      this.intersections[i].dirtyVisuals = false;
    }
    this.dirtyVisualsAny = false;
  }

  /**
   * Forces a specific intersection phase (useful for deterministic testing & debugging).
   */
  public forceIntersectionPhase(
    intersectionId: string,
    phase: TrafficLightPhase,
    timerSec = 0
  ): boolean {
    const ctrl = this.intersectionById.get(intersectionId);
    if (!ctrl) return false;
    ctrl.phase = phase;
    ctrl.phaseTimer = Math.max(0, timerSec);
    ctrl.phaseDuration =
      phase === 'NS_GREEN'
        ? ctrl.nsGreenSec
        : phase === 'EW_GREEN'
          ? ctrl.ewGreenSec
          : phase === 'NS_YELLOW' || phase === 'EW_YELLOW'
            ? ctrl.yellowSec
            : ctrl.allRedSec;
    ctrl.dirtyVisuals = true;
    this.dirtyVisualsAny = true;
    return true;
  }

  /**
   * Fast O(1) array lookup for TrafficManager hot loop (zero GC).
   */
  public getSignalForEdgeIndex(
    edgeIndex: number,
    out: TrafficEdgeSignalQuery
  ): TrafficEdgeSignalQuery {
    const binding =
      edgeIndex >= 0 && edgeIndex < this.edgeBindingsByIndex.length
        ? this.edgeBindingsByIndex[edgeIndex]
        : null;
    return this.fillQueryFromBinding(binding, out);
  }

  /**
   * Fast O(1) map lookup by NavigationGraph edge ID string (zero GC when `out` is provided).
   */
  public getSignalForEdge(
    edgeId: string | number,
    out: TrafficEdgeSignalQuery = createTrafficEdgeSignalQuery()
  ): TrafficEdgeSignalQuery {
    if (typeof edgeId === 'number') {
      return this.getSignalForEdgeIndex(edgeId, out);
    }
    return this.fillQueryFromBinding(this.edgeBindingsById.get(edgeId) ?? null, out);
  }

  private fillQueryFromBinding(
    binding: EdgeSignalBinding | null,
    out: TrafficEdgeSignalQuery
  ): TrafficEdgeSignalQuery {
    if (!binding) {
      out.state = 'NONE';
      out.timeRemaining = 0;
      out.intersectionId = null;
      out.axis = null;
      out.isBrokenAllPoles = false;
      out.stopLineX = 0;
      out.stopLineZ = 0;
      return out;
    }

    const ctrl = this.intersections[binding.intersectionIndex];
    const axis = binding.axis;
    const totalAxisPoles =
      axis === 'NS' ? ctrl.nsPoleIndices.length : ctrl.ewPoleIndices.length;
    const brokenAxisPoles =
      axis === 'NS' ? ctrl.nsBrokenCount : ctrl.ewBrokenCount;
    const isBrokenAll = totalAxisPoles > 0 && brokenAxisPoles >= totalAxisPoles;

    out.state = getAxisSignalForPhase(ctrl.phase, axis);
    out.timeRemaining = Math.max(0, ctrl.phaseDuration - ctrl.phaseTimer);
    out.intersectionId = ctrl.id;
    out.axis = axis;
    out.isBrokenAllPoles = isBrokenAll;
    out.stopLineX = binding.stopLineX;
    out.stopLineZ = binding.stopLineZ;
    return out;
  }

  /**
   * Clean Step 24 Pedestrian API:
   * Returns true ONLY when the traffic axis parallel to the pedestrian crosswalk (`crossAxis`)
   * has a GREEN signal with > 3.5 seconds remaining, ensuring pedestrians never step onto
   * a crosswalk right as cross-traffic gets green!
   */
  public canPedestrianCross(intersectionId: string, crossAxis: TrafficLightAxis): boolean {
    const ctrl = this.intersectionById.get(intersectionId);
    if (!ctrl) return true; // Unsignalized residential crossing
    const axisColor = getAxisSignalForPhase(ctrl.phase, crossAxis);
    if (axisColor !== 'GREEN') return false;
    const remaining = ctrl.phaseDuration - ctrl.phaseTimer;
    return remaining > PEDESTRIAN_MIN_GREEN_MARGIN_SEC;
  }

  /**
   * Returns true if ALL traffic light poles for the given pedestrian crossAxis
   * at `intersectionId` have been knocked down (enabling cautious 1s crossing).
   */
  public isIntersectionControlled(intersectionId: string): boolean {
    return this.intersectionById.has(intersectionId);
  }

  public isAxisBrokenAllPoles(intersectionId: string, crossAxis: TrafficLightAxis): boolean {
    const ctrl = this.intersectionById.get(intersectionId);
    if (!ctrl) return false;
    const total = crossAxis === 'NS' ? ctrl.nsPoleIndices.length : ctrl.ewPoleIndices.length;
    const broken = crossAxis === 'NS' ? ctrl.nsBrokenCount : ctrl.ewBrokenCount;
    return total > 0 && broken >= total;
  }

  public getAxisSignalForIntersection(
    intersectionIndex: number,
    axis: TrafficLightAxis
  ): TrafficSignalColor {
    const ctrl = this.intersections[intersectionIndex];
    if (!ctrl) return 'NONE';
    return getAxisSignalForPhase(ctrl.phase, axis);
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.intersectionById.clear();
    this.poleIndexById.clear();
    this.edgeBindingsById.clear();
  }
}
