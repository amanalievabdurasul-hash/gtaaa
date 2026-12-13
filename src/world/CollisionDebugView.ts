import * as THREE from 'three';
import { CollisionWorld } from '../physics/CollisionWorld';
import type { DynamicVehicleObstacle } from '../player/playerMath';

const MAX_DEBUG_VEHICLES = 16;
// Each vehicle renders 2 stepped wire boxes (lower body + upper cabin) = 24 segments = 48 vertices = 144 floats
const FLOATS_PER_VEHICLE = 24 * 2 * 3;

/**
 * Low-draw-call 3D visualizer for CollisionWorld + live dynamic vehicle OBBs:
 * - Lime green: exact building AABB hitboxes
 * - Warm amber-gold: promenade parapets, pier/pond railings & highway Jersey barriers
 * - Bright cyan: ALL city street props (lamps, traffic lights, tree/palm trunks, benches, bins, hydrants, signs)
 * - Bright magenta: live dynamic vehicle OBB + stepped cabin wireframes
 * - Bright red: perimeter map boundaries & ocean shoreline barrier
 * - Subtle sky-blue: 28m SpatialHashGrid broad-phase cells
 * Hidden by default (visible = false) so it costs 0 GPU draw calls when OFF.
 */
export class CollisionDebugView {
  public readonly root = new THREE.Group();

  private geometry: THREE.BufferGeometry | null = null;
  private material: THREE.LineBasicMaterial | null = null;
  private vehicleGeo: THREE.BufferGeometry | null = null;
  private vehicleMat: THREE.LineBasicMaterial | null = null;
  private vehiclePosAttr: THREE.BufferAttribute | null = null;
  private vehiclePositions: Float32Array | null = null;

  constructor(scene: THREE.Scene, collisionWorld: CollisionWorld) {
    this.root.name = 'CollisionWorldDebugView';
    this.root.visible = false;

    this.buildSingleBatchLines(collisionWorld);
    this.buildDynamicVehicleLines();
    scene.add(this.root);
  }

  private buildSingleBatchLines(collisionWorld: CollisionWorld): void {
    const positions: number[] = [];
    const colors: number[] = [];

    const buildingColor = new THREE.Color(0x4ade80); // Crisp lime-green building AABBs
    const barrierColor = new THREE.Color(0xfbbf24); // Warm amber-gold parapets, railings & Jersey barriers
    const propColor = new THREE.Color(0x22d3ee); // Bright cyan street prop hitboxes
    const boundaryColor = new THREE.Color(0xf87171); // Bright red map / waterline walls
    const gridColor = new THREE.Color(0x38bdf8); // Sky-blue SpatialHashGrid lines

    const pushSeg = (
      x0: number,
      y0: number,
      z0: number,
      x1: number,
      y1: number,
      z1: number,
      col: THREE.Color
    ) => {
      positions.push(x0, y0, z0, x1, y1, z1);
      colors.push(col.r, col.g, col.b, col.r, col.g, col.b);
    };

    const pushWireBox = (
      minX: number,
      maxX: number,
      minY: number,
      maxY: number,
      minZ: number,
      maxZ: number,
      col: THREE.Color
    ) => {
      // Bottom rectangle
      pushSeg(minX, minY, minZ, maxX, minY, minZ, col);
      pushSeg(maxX, minY, minZ, maxX, minY, maxZ, col);
      pushSeg(maxX, minY, maxZ, minX, minY, maxZ, col);
      pushSeg(minX, minY, maxZ, minX, minY, minZ, col);
      // Top rectangle
      pushSeg(minX, maxY, minZ, maxX, maxY, minZ, col);
      pushSeg(maxX, maxY, minZ, maxX, maxY, maxZ, col);
      pushSeg(maxX, maxY, maxZ, minX, maxY, maxZ, col);
      pushSeg(minX, maxY, maxZ, minX, maxY, minZ, col);
      // Vertical corners
      pushSeg(minX, minY, minZ, minX, maxY, minZ, col);
      pushSeg(maxX, minY, minZ, maxX, maxY, minZ, col);
      pushSeg(maxX, minY, maxZ, maxX, maxY, maxZ, col);
      pushSeg(minX, minY, maxZ, minX, maxY, maxZ, col);
    };

    // 1. Exact building, barrier & city prop AABB hitboxes (+0.03m visual nudge)
    const eps = 0.03;
    for (const c of collisionWorld.colliders) {
      if (c.type !== 'building' && c.type !== 'barrier' && c.type !== 'prop') continue;
      const col =
        c.type === 'prop'
          ? propColor
          : c.type === 'barrier'
            ? barrierColor
            : buildingColor;
      pushWireBox(
        c.minX - eps,
        c.maxX + eps,
        c.minY + 0.03,
        c.maxY + eps,
        c.minZ - eps,
        c.maxZ + eps,
        col
      );
    }

    // 2. Red perimeter map boundary & ocean shoreline barrier fence
    const wb = collisionWorld.worldBounds;
    const fenceRails = [0.5, 4.5, 9.0];
    for (const fy of fenceRails) {
      pushSeg(wb.minX, fy, wb.minZ, wb.maxX, fy, wb.minZ, boundaryColor);
      pushSeg(wb.maxX, fy, wb.minZ, wb.maxX, fy, wb.maxZ, boundaryColor);
      pushSeg(wb.maxX, fy, wb.maxZ, wb.minX, fy, wb.maxZ, boundaryColor);
      pushSeg(wb.minX, fy, wb.maxZ, wb.minX, fy, wb.minZ, boundaryColor);
    }

    const postStep = 40;
    for (let x = wb.minX; x <= wb.maxX; x += postStep) {
      pushSeg(x, 0.2, wb.minZ, x, 9.0, wb.minZ, boundaryColor);
      pushSeg(x, 0.2, wb.maxZ, x, 9.0, wb.maxZ, boundaryColor);
    }
    for (let z = wb.minZ; z <= wb.maxZ; z += postStep) {
      pushSeg(wb.minX, 0.2, z, wb.minX, 9.0, z, boundaryColor);
      pushSeg(wb.maxX, 0.2, z, wb.maxX, 9.0, z, boundaryColor);
    }

    // 3. SpatialHashGrid 28m broad-phase cell lines at y = 0.28
    const cellSize = collisionWorld.grid.cellSize;
    const gridMinX = Math.floor(wb.minX / cellSize) * cellSize;
    const gridMaxX = Math.ceil(wb.maxX / cellSize) * cellSize;
    const gridMinZ = Math.floor(wb.minZ / cellSize) * cellSize;
    const gridMaxZ = Math.ceil(wb.maxZ / cellSize) * cellSize;
    const gridY = 0.28;

    for (let gx = gridMinX; gx <= gridMaxX; gx += cellSize) {
      pushSeg(gx, gridY, gridMinZ, gx, gridY, gridMaxZ, gridColor);
    }
    for (let gz = gridMinZ; gz <= gridMaxZ; gz += cellSize) {
      pushSeg(gridMinX, gridY, gz, gridMaxX, gridY, gz, gridColor);
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    geo.computeBoundingSphere();

    const mat = new THREE.LineBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0.85,
      depthWrite: false,
    });

    const lines = new THREE.LineSegments(geo, mat);
    lines.name = 'DebugCollidersAndGrid';
    lines.renderOrder = 6;

    this.geometry = geo;
    this.material = mat;
    this.root.add(lines);
  }

  private buildDynamicVehicleLines(): void {
    const arr = new Float32Array(MAX_DEBUG_VEHICLES * FLOATS_PER_VEHICLE);
    const geo = new THREE.BufferGeometry();
    const attr = new THREE.BufferAttribute(arr, 3);
    attr.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('position', attr);
    geo.setDrawRange(0, 0);

    const mat = new THREE.LineBasicMaterial({
      color: 0xf43f5e, // Crisp rose-magenta live vehicle OBBs
      transparent: true,
      opacity: 0.95,
      depthWrite: false,
    });

    const lines = new THREE.LineSegments(geo, mat);
    lines.name = 'DebugVehicleOBBs';
    lines.frustumCulled = false;
    lines.renderOrder = 7;

    this.vehicleGeo = geo;
    this.vehicleMat = mat;
    this.vehiclePosAttr = attr;
    this.vehiclePositions = arr;
    this.root.add(lines);
  }

  /**
   * Updates live rotated OBB + stepped cabin wireframes for all fleet vehicles (zero GC).
   * Skips work completely when debug view is hidden.
   */
  public updateVehicles(obstacles: readonly DynamicVehicleObstacle[]): void {
    if (!this.root.visible || !this.vehicleGeo || !this.vehiclePosAttr || !this.vehiclePositions) {
      return;
    }

    const arr = this.vehiclePositions;
    const count = Math.min(obstacles.length, MAX_DEBUG_VEHICLES);
    let ptr = 0;

    const writeBox = (
      cx: number,
      cz: number,
      ux: number,
      uz: number,
      vx: number,
      vz: number,
      minLX: number,
      maxLX: number,
      minY: number,
      maxY: number,
      minLZ: number,
      maxLZ: number
    ) => {
      // 4 corners in world XZ
      const x0 = cx + ux * minLX + vx * minLZ;
      const z0 = cz + uz * minLX + vz * minLZ;
      const x1 = cx + ux * maxLX + vx * minLZ;
      const z1 = cz + uz * maxLX + vz * minLZ;
      const x2 = cx + ux * maxLX + vx * maxLZ;
      const z2 = cz + uz * maxLX + vz * maxLZ;
      const x3 = cx + ux * minLX + vx * maxLZ;
      const z3 = cz + uz * minLX + vz * maxLZ;

      const push = (ax: number, ay: number, az: number, bx: number, by: number, bz: number) => {
        arr[ptr++] = ax;
        arr[ptr++] = ay;
        arr[ptr++] = az;
        arr[ptr++] = bx;
        arr[ptr++] = by;
        arr[ptr++] = bz;
      };

      // Bottom
      push(x0, minY, z0, x1, minY, z1);
      push(x1, minY, z1, x2, minY, z2);
      push(x2, minY, z2, x3, minY, z3);
      push(x3, minY, z3, x0, minY, z0);
      // Top
      push(x0, maxY, z0, x1, maxY, z1);
      push(x1, maxY, z1, x2, maxY, z2);
      push(x2, maxY, z2, x3, maxY, z3);
      push(x3, maxY, z3, x0, maxY, z0);
      // Vertical pillars
      push(x0, minY, z0, x0, maxY, z0);
      push(x1, minY, z1, x1, maxY, z1);
      push(x2, minY, z2, x2, maxY, z2);
      push(x3, minY, z3, x3, maxY, z3);
    };

    for (let i = 0; i < count; i++) {
      const obs = obstacles[i];
      const cosY = Math.cos(obs.yaw);
      const sinY = Math.sin(obs.yaw);
      const ux = cosY;
      const uz = -sinY;
      const vx = sinY;
      const vz = cosY;

      const lowerTop = obs.groundY + (obs.profile ? obs.profile.hoodHeight : obs.height * 0.62);
      const roofTop = obs.groundY + (obs.profile ? obs.profile.roofHeight : obs.height);
      const cabinFrontZ = obs.profile ? obs.profile.cabinFrontZ : obs.halfLength * 0.34;
      const cabinRearZ = obs.profile ? obs.profile.cabinRearZ : -obs.halfLength * 0.56;

      // 1. Lower full chassis OBB (bumper-to-bumper exact footprint)
      writeBox(
        obs.x,
        obs.z,
        ux,
        uz,
        vx,
        vz,
        -obs.halfWidth,
        obs.halfWidth,
        obs.groundY + 0.08,
        lowerTop,
        -obs.halfLength,
        obs.halfLength
      );

      // 2. Stepped upper cabin greenhouse OBB
      writeBox(
        obs.x,
        obs.z,
        ux,
        uz,
        vx,
        vz,
        -obs.halfWidth * 0.84,
        obs.halfWidth * 0.84,
        lowerTop,
        roofTop,
        cabinRearZ,
        cabinFrontZ
      );
    }

    this.vehicleGeo.setDrawRange(0, ptr / 3);
    this.vehiclePosAttr.needsUpdate = true;
  }

  public setVisible(visible: boolean): void {
    this.root.visible = visible;
  }

  public isVisible(): boolean {
    return this.root.visible;
  }

  public dispose(): void {
    this.geometry?.dispose();
    this.material?.dispose();
    this.vehicleGeo?.dispose();
    this.vehicleMat?.dispose();
    this.geometry = null;
    this.material = null;
    this.vehicleGeo = null;
    this.vehicleMat = null;
    this.vehiclePosAttr = null;
    this.vehiclePositions = null;
    this.root.clear();
  }
}
