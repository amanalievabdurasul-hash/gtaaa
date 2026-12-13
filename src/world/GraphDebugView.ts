import * as THREE from 'three';
import { NavigationGraph } from '../ai/NavigationGraph';

const ROAD_LINE_Y = 0.25;
const TURN_LINE_Y = 0.28;
const ARROW_Y = 0.3;
const STOP_DOT_Y = 0.32;
const SIDEWALK_LINE_Y = 0.34;
const CROSSWALK_LINE_Y = 0.36;

/**
 * Ultra-lightweight 3D visualizer for NavigationGraph using only
 * 4 LineSegments + 2 InstancedMesh batches (6 draw calls when ON, 0 when OFF).
 * Hidden by default (visible = false) so it consumes zero GPU time during normal play.
 */
export class GraphDebugView {
  public readonly root = new THREE.Group();

  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly materials: THREE.Material[] = [];

  constructor(scene: THREE.Scene, graph: NavigationGraph) {
    this.root.name = 'NavigationGraphDebugView';
    this.root.visible = false;

    this.buildRoadLines(graph);
    this.buildDirectionArrows(graph);
    this.buildStopLineDots(graph);
    this.buildPedestrianLines(graph);

    scene.add(this.root);
  }

  private trackGeo<T extends THREE.BufferGeometry>(geo: T): T {
    this.geometries.push(geo);
    return geo;
  }

  private trackMat<T extends THREE.Material>(mat: T): T {
    this.materials.push(mat);
    return mat;
  }

  private buildRoadLines(graph: NavigationGraph): void {
    const lanePositions: number[] = [];
    const laneColors: number[] = [];
    const turnPositions: number[] = [];

    const cityColor = new THREE.Color(0x22d3ee); // Cyan for city streets
    const highwayColor = new THREE.Color(0x34d399); // Emerald green for 4-lane highway

    for (const edge of graph.roadEdges) {
      const from = graph.getRoadNode(edge.fromId);
      const to = graph.getRoadNode(edge.toId);
      if (!from || !to) continue;

      if (edge.kind === 'turn') {
        turnPositions.push(from.x, TURN_LINE_Y, from.z, to.x, TURN_LINE_Y, to.z);
      } else {
        lanePositions.push(from.x, ROAD_LINE_Y, from.z, to.x, ROAD_LINE_Y, to.z);
        const col = edge.isHighway ? highwayColor : cityColor;
        laneColors.push(col.r, col.g, col.b, col.r, col.g, col.b);
      }
    }

    if (lanePositions.length > 0) {
      const geo = this.trackGeo(new THREE.BufferGeometry());
      geo.setAttribute('position', new THREE.Float32BufferAttribute(lanePositions, 3));
      geo.setAttribute('color', new THREE.Float32BufferAttribute(laneColors, 3));
      geo.computeBoundingSphere();

      const mat = this.trackMat(
        new THREE.LineBasicMaterial({
          vertexColors: true,
          depthWrite: false,
        })
      );
      const lines = new THREE.LineSegments(geo, mat);
      lines.name = 'DebugRoadLanes';
      lines.renderOrder = 2;
      this.root.add(lines);
    }

    if (turnPositions.length > 0) {
      const geo = this.trackGeo(new THREE.BufferGeometry());
      geo.setAttribute('position', new THREE.Float32BufferAttribute(turnPositions, 3));
      geo.computeBoundingSphere();

      const mat = this.trackMat(
        new THREE.LineBasicMaterial({
          color: 0xfacc15, // Yellow for intersection turns
          depthWrite: false,
        })
      );
      const turnLines = new THREE.LineSegments(geo, mat);
      turnLines.name = 'DebugIntersectionTurns';
      turnLines.renderOrder = 3;
      this.root.add(turnLines);
    }
  }

  /**
   * Instanced directional cones placed on lane midpoints so right-hand traffic
   * direction is immediately readable from any camera angle (1 draw call).
   */
  private buildDirectionArrows(graph: NavigationGraph): void {
    const arrowNodes = graph.roadNodes.filter(
      (n) => !n.isTurnPoint && !n.isStopLine && n.id.endsWith('_mid')
    );
    if (arrowNodes.length === 0) return;

    // Cone tip points along +Z after rotateX(+PI/2)
    const coneGeo = this.trackGeo(new THREE.ConeGeometry(0.48, 1.5, 5));
    coneGeo.rotateX(Math.PI / 2);

    const coneMat = this.trackMat(
      new THREE.MeshBasicMaterial({
        color: 0xffffff,
        depthWrite: false,
      })
    );

    const inst = new THREE.InstancedMesh(coneGeo, coneMat, arrowNodes.length);
    inst.name = 'DebugLaneDirectionArrows';
    inst.renderOrder = 4;

    const dummy = new THREE.Object3D();
    const cityColor = new THREE.Color(0x38bdf8);
    const highwayColor = new THREE.Color(0x34d399);

    arrowNodes.forEach((node, idx) => {
      dummy.position.set(node.x, ARROW_Y, node.z);
      dummy.rotation.set(0, Math.atan2(node.dirX, node.dirZ), 0);
      dummy.scale.setScalar(1);
      dummy.updateMatrix();
      inst.setMatrixAt(idx, dummy.matrix);
      inst.setColorAt(idx, node.isHighway ? highwayColor : cityColor);
    });

    inst.instanceMatrix.needsUpdate = true;
    if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
    inst.computeBoundingSphere();
    this.root.add(inst);
  }

  /**
   * Instanced bright red stop-line discs at every intersection entry node (1 draw call).
   */
  private buildStopLineDots(graph: NavigationGraph): void {
    const stopNodes = graph.roadNodes.filter((n) => n.isStopLine);
    if (stopNodes.length === 0) return;

    const dotGeo = this.trackGeo(new THREE.CylinderGeometry(0.58, 0.58, 0.16, 10));
    const dotMat = this.trackMat(
      new THREE.MeshBasicMaterial({
        color: 0xef4444, // Crisp red stop-line markers
        depthWrite: false,
      })
    );

    const inst = new THREE.InstancedMesh(dotGeo, dotMat, stopNodes.length);
    inst.name = 'DebugStopLineMarkers';
    inst.renderOrder = 5;

    const dummy = new THREE.Object3D();
    stopNodes.forEach((node, idx) => {
      dummy.position.set(node.x, STOP_DOT_Y, node.z);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.setScalar(1);
      dummy.updateMatrix();
      inst.setMatrixAt(idx, dummy.matrix);
    });

    inst.instanceMatrix.needsUpdate = true;
    inst.computeBoundingSphere();
    this.root.add(inst);
  }

  /**
   * Orange lines for sidewalks/park/promenade paths + purple lines for crosswalks (2 draw calls).
   */
  private buildPedestrianLines(graph: NavigationGraph): void {
    const sidewalkPositions: number[] = [];
    const crosswalkPositions: number[] = [];

    for (const edge of graph.pedestrianEdges) {
      const from = graph.getPedestrianNode(edge.fromId);
      const to = graph.getPedestrianNode(edge.toId);
      if (!from || !to) continue;

      if (edge.isCrosswalk) {
        crosswalkPositions.push(
          from.x,
          CROSSWALK_LINE_Y,
          from.z,
          to.x,
          CROSSWALK_LINE_Y,
          to.z
        );
      } else {
        sidewalkPositions.push(
          from.x,
          SIDEWALK_LINE_Y,
          from.z,
          to.x,
          SIDEWALK_LINE_Y,
          to.z
        );
      }
    }

    if (sidewalkPositions.length > 0) {
      const geo = this.trackGeo(new THREE.BufferGeometry());
      geo.setAttribute('position', new THREE.Float32BufferAttribute(sidewalkPositions, 3));
      geo.computeBoundingSphere();

      const mat = this.trackMat(
        new THREE.LineBasicMaterial({
          color: 0xfb923c, // Orange for sidewalks, park paths, and promenade
          depthWrite: false,
        })
      );
      const lines = new THREE.LineSegments(geo, mat);
      lines.name = 'DebugPedestrianSidewalks';
      lines.renderOrder = 4;
      this.root.add(lines);
    }

    if (crosswalkPositions.length > 0) {
      const geo = this.trackGeo(new THREE.BufferGeometry());
      geo.setAttribute('position', new THREE.Float32BufferAttribute(crosswalkPositions, 3));
      geo.computeBoundingSphere();

      const mat = this.trackMat(
        new THREE.LineBasicMaterial({
          color: 0xc084fc, // Vivid violet/purple for pedestrian crosswalks
          depthWrite: false,
        })
      );
      const lines = new THREE.LineSegments(geo, mat);
      lines.name = 'DebugPedestrianCrosswalks';
      lines.renderOrder = 5;
      this.root.add(lines);
    }
  }

  public setVisible(visible: boolean): void {
    this.root.visible = visible;
  }

  public isVisible(): boolean {
    return this.root.visible;
  }

  public dispose(): void {
    for (const geo of this.geometries) {
      geo.dispose();
    }
    for (const mat of this.materials) {
      mat.dispose();
    }
    this.geometries.length = 0;
    this.materials.length = 0;
    this.root.clear();
  }
}
