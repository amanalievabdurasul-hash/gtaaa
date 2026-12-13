import * as THREE from 'three';
import type { TrafficLightPoleData, Vec3Tuple } from '../world/CityPropsBuilder';
import {
  type TrafficLightSystem,
  type TrafficSignalColor,
  getAxisSignalForPhase,
} from './TrafficLightSystem';

// Micro-offset forward along lens normal to guarantee ZERO Z-fighting against dark off-glass housing
const LENS_NORMAL_OFFSET_M = 0.015;
const HALO_NORMAL_OFFSET_M = 0.06;

/**
 * Generates a soft procedural radial glow CanvasTexture for single-draw-call night signal halos.
 */
function createTrafficHaloTexture(): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const size = 96;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  const half = size * 0.5;
  const grad = ctx.createRadialGradient(half, half, 0, half, half, half);
  grad.addColorStop(0.0, 'rgba(255, 255, 255, 1.0)');
  grad.addColorStop(0.22, 'rgba(255, 255, 255, 0.72)');
  grad.addColorStop(0.55, 'rgba(255, 255, 255, 0.22)');
  grad.addColorStop(1.0, 'rgba(255, 255, 255, 0.0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Step 23: High-performance 3D Traffic Light Lens & Night Halo Renderer.
 *
 * - Strictly ZERO THREE.PointLight instances.
 * - 4 Draw Calls total across the entire city:
 *   1) redLenses (InstancedMesh, HDR ruby red, toneMapped: false)
 *   2) yellowLenses (InstancedMesh, HDR warm amber, toneMapped: false)
 *   3) greenLenses (InstancedMesh, HDR emerald green, toneMapped: false)
 *   4) haloMesh (1 shared additive radial billboard InstancedMesh with per-instance color,
 *      opacity smoothly driven by DayNightCycle's nightFactor)
 * - Event-driven GPU updates: lens matrices only upload when a phase switches or a pole breaks/restores.
 * - Instant zero-scale hide on broken poles -> ZERO floating lights when a traffic light is knocked down!
 * - Strictly ZERO heap allocations inside update(camera).
 */
export class TrafficLightVisuals {
  public readonly root = new THREE.Group();
  public readonly redLenses: THREE.InstancedMesh | null = null;
  public readonly yellowLenses: THREE.InstancedMesh | null = null;
  public readonly greenLenses: THREE.InstancedMesh | null = null;
  public readonly haloMesh: THREE.InstancedMesh | null = null;

  private readonly system: TrafficLightSystem;
  private readonly poles: readonly TrafficLightPoleData[];
  private readonly lensGeo: THREE.CircleGeometry | null = null;
  private readonly haloGeo: THREE.PlaneGeometry | null = null;
  private readonly redMat: THREE.MeshBasicMaterial | null = null;
  private readonly yellowMat: THREE.MeshBasicMaterial | null = null;
  private readonly greenMat: THREE.MeshBasicMaterial | null = null;
  private readonly haloMat: THREE.MeshBasicMaterial | null = null;
  private readonly haloTex: THREE.CanvasTexture | null = null;

  // Cached active halo world position + active flag per pole (0 GC during camera billboard alignment)
  private readonly haloActive: Uint8Array;
  private readonly haloPosX: Float32Array;
  private readonly haloPosY: Float32Array;
  private readonly haloPosZ: Float32Array;

  // Precomputed visible matrices per pole (2 lenses per pole: [pole*2] = overhead, [pole*2+1] = side)
  private readonly redMatrices: THREE.Matrix4[] = [];
  private readonly yellowMatrices: THREE.Matrix4[] = [];
  private readonly greenMatrices: THREE.Matrix4[] = [];

  // Pre-allocated scratch math objects (0 GC)
  private readonly hiddenMat = new THREE.Matrix4().makeScale(0, 0, 0);
  private readonly dummyPos = new THREE.Vector3();
  private readonly dummyQuat = new THREE.Quaternion();
  private readonly dummyScale = new THREE.Vector3(1, 1, 1);
  private readonly dummyMat = new THREE.Matrix4();
  private readonly haloRedColor = new THREE.Color(0xff2c22);
  private readonly haloYellowColor = new THREE.Color(0xffb41f);
  private readonly haloGreenColor = new THREE.Color(0x1ef078);

  private nightFactor = 0;
  private halosNeedColorUpload = false;
  private disposed = false;

  constructor(scene: THREE.Scene, system: TrafficLightSystem) {
    this.root.name = 'TrafficLightVisualsRoot';
    this.system = system;
    this.poles = system.poles;

    const poleCount = this.poles.length;
    this.haloActive = new Uint8Array(poleCount);
    this.haloPosX = new Float32Array(poleCount);
    this.haloPosY = new Float32Array(poleCount);
    this.haloPosZ = new Float32Array(poleCount);

    if (poleCount === 0) {
      scene.add(this.root);
      return;
    }

    const totalLensInstances = poleCount * 2;
    this.lensGeo = new THREE.CircleGeometry(0.118, 12);

    // HDR linear-space un-tonemapped colors (> 1.35) so lenses pop in bright sunlight & softly bloom at night!
    this.redMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color().setRGB(2.05, 0.14, 0.11),
      toneMapped: false,
    });
    this.yellowMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color().setRGB(2.1, 1.42, 0.1),
      toneMapped: false,
    });
    this.greenMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color().setRGB(0.14, 1.98, 0.56),
      toneMapped: false,
    });

    this.redLenses = new THREE.InstancedMesh(this.lensGeo, this.redMat, totalLensInstances);
    this.redLenses.name = 'TrafficActiveLensesRed';
    this.redLenses.castShadow = false;
    this.redLenses.receiveShadow = false;
    this.redLenses.frustumCulled = false;

    this.yellowLenses = new THREE.InstancedMesh(this.lensGeo, this.yellowMat, totalLensInstances);
    this.yellowLenses.name = 'TrafficActiveLensesYellow';
    this.yellowLenses.castShadow = false;
    this.yellowLenses.receiveShadow = false;
    this.yellowLenses.frustumCulled = false;

    this.greenLenses = new THREE.InstancedMesh(this.lensGeo, this.greenMat, totalLensInstances);
    this.greenLenses.name = 'TrafficActiveLensesGreen';
    this.greenLenses.castShadow = false;
    this.greenLenses.receiveShadow = false;
    this.greenLenses.frustumCulled = false;

    // Precompute exact world matrices for every pole's red/yellow/green overhead & side lenses
    const upAxis = new THREE.Vector3(0, 1, 0);
    const buildLensMat = (
      pos: Vec3Tuple,
      normal: Vec3Tuple,
      yaw: number,
      scale: number
    ): THREE.Matrix4 => {
      const m = new THREE.Matrix4();
      this.dummyPos.set(
        pos.x + normal.x * LENS_NORMAL_OFFSET_M,
        pos.y + normal.y * LENS_NORMAL_OFFSET_M,
        pos.z + normal.z * LENS_NORMAL_OFFSET_M
      );
      this.dummyQuat.setFromAxisAngle(upAxis, yaw);
      this.dummyScale.set(scale, scale, scale);
      m.compose(this.dummyPos, this.dummyQuat, this.dummyScale);
      return m;
    };

    for (let i = 0; i < poleCount; i++) {
      const p = this.poles[i];
      // Overhead primary lens (scale 1.0) & secondary lower pole lens (scale 0.78)
      this.redMatrices.push(
        buildLensMat(p.redPos, p.lensNormal, p.yaw, 1.0),
        buildLensMat(p.sideRedPos, p.lensNormal, p.yaw, 0.78)
      );
      this.yellowMatrices.push(
        buildLensMat(p.yellowPos, p.lensNormal, p.yaw, 1.0),
        buildLensMat(p.sideYellowPos, p.lensNormal, p.yaw, 0.78)
      );
      this.greenMatrices.push(
        buildLensMat(p.greenPos, p.lensNormal, p.yaw, 1.0),
        buildLensMat(p.sideGreenPos, p.lensNormal, p.yaw, 0.78)
      );
    }

    this.root.add(this.redLenses);
    this.root.add(this.yellowLenses);
    this.root.add(this.greenLenses);

    // Single-Draw-Call Additive Night Halo Glow Billboard InstancedMesh
    this.haloGeo = new THREE.PlaneGeometry(1.45, 1.45);
    this.haloTex = createTrafficHaloTexture();
    this.haloMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      map: this.haloTex,
      transparent: true,
      opacity: 0.1,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      toneMapped: false,
    });

    this.haloMesh = new THREE.InstancedMesh(this.haloGeo, this.haloMat, poleCount);
    this.haloMesh.name = 'TrafficLightNightHalos';
    this.haloMesh.castShadow = false;
    this.haloMesh.receiveShadow = false;
    this.haloMesh.frustumCulled = false;
    this.haloMesh.renderOrder = 4;

    for (let i = 0; i < poleCount; i++) {
      this.haloMesh.setMatrixAt(i, this.hiddenMat);
      this.haloMesh.setColorAt(i, this.haloRedColor);
    }
    this.haloMesh.instanceMatrix.needsUpdate = true;
    if (this.haloMesh.instanceColor) {
      this.haloMesh.instanceColor.needsUpdate = true;
    }
    this.root.add(this.haloMesh);

    scene.add(this.root);

    // Initial full visual sync
    this.syncDirtyLenses(true);
  }

  /**
   * Smoothly scales night halo glow intensity from subtle daytime gleam (~0.08)
   * to rich atmospheric GTA V night bloom (~0.62). Called by DayNightCycle.
   */
  public setNightFactor(nightFactor: number): void {
    const nf = Math.max(0, Math.min(1, nightFactor));
    this.nightFactor = nf;
    if (this.haloMat) {
      this.haloMat.opacity = 0.1 + nf * nf * 0.64;
    }
  }

  /**
   * Updates active 3D lenses ONLY when an intersection phase switched or a pole broke/restored,
   * and aligns the single-draw-call halo billboards cleanly toward the active camera. Zero GC.
   */
  public update(camera: THREE.Camera): void {
    if (this.disposed || this.poles.length === 0) return;

    if (this.system.hasDirtyVisuals()) {
      this.syncDirtyLenses(false);
      this.system.clearDirtyVisuals();
    }

    // Orient active night halos to face camera cleanly (1 tiny zero-GC matrix pass)
    if (this.haloMesh) {
      const poleCount = this.poles.length;
      const haloScale = 0.72 + this.nightFactor * 0.68;
      this.dummyQuat.copy(camera.quaternion);
      this.dummyScale.set(haloScale, haloScale, haloScale);

      for (let i = 0; i < poleCount; i++) {
        if (this.haloActive[i] === 1) {
          this.dummyPos.set(this.haloPosX[i], this.haloPosY[i], this.haloPosZ[i]);
          this.dummyMat.compose(this.dummyPos, this.dummyQuat, this.dummyScale);
          this.haloMesh.setMatrixAt(i, this.dummyMat);
        } else {
          this.haloMesh.setMatrixAt(i, this.hiddenMat);
        }
      }
      this.haloMesh.instanceMatrix.needsUpdate = true;

      if (this.halosNeedColorUpload && this.haloMesh.instanceColor) {
        this.haloMesh.instanceColor.needsUpdate = true;
        this.halosNeedColorUpload = false;
      }
    }
  }

  private syncDirtyLenses(forceAll: boolean): void {
    if (!this.redLenses || !this.yellowLenses || !this.greenLenses) return;

    let anyLensChanged = false;
    const intersections = this.system.intersections;

    for (let i = 0; i < this.poles.length; i++) {
      const interIdx = this.system.getIntersectionIndexForPole(i);
      if (interIdx < 0) continue;
      const ctrl = intersections[interIdx];
      if (!forceAll && !ctrl.dirtyVisuals) continue;

      anyLensChanged = true;
      const pole = this.poles[i];
      const broken = this.system.isPoleBroken(i);
      const idx0 = i * 2;
      const idx1 = idx0 + 1;

      if (broken) {
        // Knocked-down pole: hide ALL 3 lenses and night halo immediately (ZERO floating lights!)
        this.redLenses.setMatrixAt(idx0, this.hiddenMat);
        this.redLenses.setMatrixAt(idx1, this.hiddenMat);
        this.yellowLenses.setMatrixAt(idx0, this.hiddenMat);
        this.yellowLenses.setMatrixAt(idx1, this.hiddenMat);
        this.greenLenses.setMatrixAt(idx0, this.hiddenMat);
        this.greenLenses.setMatrixAt(idx1, this.hiddenMat);
        this.haloActive[i] = 0;
        continue;
      }

      const color: TrafficSignalColor = getAxisSignalForPhase(ctrl.phase, pole.axis);
      const isRed = color === 'RED';
      const isYellow = color === 'YELLOW';
      const isGreen = color === 'GREEN';

      this.redLenses.setMatrixAt(idx0, isRed ? this.redMatrices[idx0] : this.hiddenMat);
      this.redLenses.setMatrixAt(idx1, isRed ? this.redMatrices[idx1] : this.hiddenMat);

      this.yellowLenses.setMatrixAt(idx0, isYellow ? this.yellowMatrices[idx0] : this.hiddenMat);
      this.yellowLenses.setMatrixAt(idx1, isYellow ? this.yellowMatrices[idx1] : this.hiddenMat);

      this.greenLenses.setMatrixAt(idx0, isGreen ? this.greenMatrices[idx0] : this.hiddenMat);
      this.greenLenses.setMatrixAt(idx1, isGreen ? this.greenMatrices[idx1] : this.hiddenMat);

      // Place overhead halo billboard directly at active lens + 0.06m along lens normal
      const activePos = isRed ? pole.redPos : isYellow ? pole.yellowPos : pole.greenPos;
      this.haloActive[i] = 1;
      this.haloPosX[i] = activePos.x + pole.lensNormal.x * HALO_NORMAL_OFFSET_M;
      this.haloPosY[i] = activePos.y + pole.lensNormal.y * HALO_NORMAL_OFFSET_M;
      this.haloPosZ[i] = activePos.z + pole.lensNormal.z * HALO_NORMAL_OFFSET_M;

      if (this.haloMesh) {
        this.haloMesh.setColorAt(
          i,
          isRed ? this.haloRedColor : isYellow ? this.haloYellowColor : this.haloGreenColor
        );
        this.halosNeedColorUpload = true;
      }
    }

    if (anyLensChanged) {
      this.redLenses.instanceMatrix.needsUpdate = true;
      this.yellowLenses.instanceMatrix.needsUpdate = true;
      this.greenLenses.instanceMatrix.needsUpdate = true;
    }
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.lensGeo?.dispose();
    this.haloGeo?.dispose();
    this.redMat?.dispose();
    this.yellowMat?.dispose();
    this.greenMat?.dispose();
    this.haloMat?.dispose();
    this.haloTex?.dispose();
    this.root.clear();
  }
}
