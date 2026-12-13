import * as THREE from 'three';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import * as SkeletonUtils from 'three/examples/jsm/utils/SkeletonUtils.js';
import { DRACO_DECODER_URL, type VehicleManifestEntry } from './VehicleManifest';

export type WheelSlotIndex = 0 | 1 | 2 | 3; // 0: FL, 1: FR, 2: RL, 3: RR

export interface WheelAnchorMetric {
  readonly slot: WheelSlotIndex;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly radius: number;
}

export interface LoadedVehicleAsset {
  readonly manifestId: string;
  readonly sourceUrl: string;
  /** Normalized chassis scene (+Z forward, ground contact bottom at y = 0, centered XZ) with wheel nodes detached. */
  readonly chassisVisual: THREE.Group;
  /** 4 detached wheel visual containers [FL, FR, RL, RR], each centered strictly at its axle hub (0, 0, 0). */
  readonly wheelVisuals: readonly [THREE.Group, THREE.Group, THREE.Group, THREE.Group];
  /** Measured wheel hub anchors & radii in normalized car coordinates (+Z forward, y = 0 at tire bottom). */
  readonly wheelAnchors: readonly [
    WheelAnchorMetric,
    WheelAnchorMetric,
    WheelAnchorMetric,
    WheelAnchorMetric,
  ];
  /** Measured normalized chassis dimensions (meters). */
  readonly measuredLength: number;
  readonly measuredWidth: number;
  readonly measuredHeight: number;
  /** Cloned body clearcoat PBR materials that support live color switching. */
  readonly paintMaterials: THREE.MeshPhysicalMaterial[];
  /** Native GLB emissive optics materials (e.g. Projector_Glass, Taillight_Glass, Turn_Signal_LED). */
  readonly headlightMaterials: THREE.MeshStandardMaterial[];
  readonly taillightMaterials: THREE.MeshStandardMaterial[];
  readonly turnSignalMaterials: THREE.MeshStandardMaterial[];
  readonly hasNativeOptics: boolean;
  /** Optional interior steering wheel node for synchronized steering animation. */
  readonly steeringWheelNode: THREE.Object3D | null;
  readonly isGlb: boolean;
  dispose(): void;
}

export interface AssetLoadingProgress {
  readonly loading: boolean;
  readonly loadedCount: number;
  readonly totalCount: number;
  readonly currentLabel: string;
}

interface CachedGlbTemplate {
  readonly url: string;
  readonly scene: THREE.Object3D;
}

/**
 * Pure wheel-node classifier matching popular GLB conventions:
 * - Three.js ferrari.glb: wheel_fl, wheel_fr, wheel_rl, wheel_rr
 * - Kenney Car Kit: wheel-front-left, wheel-front-right, wheel-back-left, wheel-back-right
 * - Sketchbook / generic: Wheel_FL, FrontLeftWheel, tire_rr, fl_wheel, etc.
 */
export function matchWheelSlot(nodeName: string): WheelSlotIndex | null {
  if (!nodeName) return null;
  const normalized = nodeName.trim().toLowerCase();

  // Exclude non-wheel parts that happen to contain steering wheel or wheel arch
  if (
    normalized.includes('steering') ||
    normalized.includes('steer') ||
    normalized.includes('arch') ||
    normalized.includes('well') ||
    normalized.includes('house')
  ) {
    return null;
  }

  // Exact/delimited short tokens (wheel_fl, Wheel-FR, fl_wheel, tire_rl, etc.)
  const hasWheelHint =
    normalized.includes('wheel') ||
    normalized.includes('tire') ||
    normalized.includes('tyre') ||
    normalized.includes('rim');

  if (/(^|[_\-\s.])fl($|[_\-\s.])/.test(normalized) || normalized === 'wheel_fl') {
    return hasWheelHint || normalized === 'fl' ? 0 : null;
  }
  if (/(^|[_\-\s.])fr($|[_\-\s.])/.test(normalized) || normalized === 'wheel_fr') {
    return hasWheelHint || normalized === 'fr' ? 1 : null;
  }
  if (/(^|[_\-\s.])(rl|bl)($|[_\-\s.])/.test(normalized) || normalized === 'wheel_rl') {
    return hasWheelHint || normalized === 'rl' || normalized === 'bl' ? 2 : null;
  }
  if (/(^|[_\-\s.])(rr|br)($|[_\-\s.])/.test(normalized) || normalized === 'wheel_rr') {
    return hasWheelHint || normalized === 'rr' || normalized === 'br' ? 3 : null;
  }

  if (!hasWheelHint) return null;

  const isFront = normalized.includes('front') || normalized.includes('fwd');
  const isRear =
    normalized.includes('rear') || normalized.includes('back') || normalized.includes('rwd');
  const isLeft = normalized.includes('left');
  const isRight = normalized.includes('right');

  if (isFront && isLeft) return 0;
  if (isFront && isRight) return 1;
  if (isRear && isLeft) return 2;
  if (isRear && isRight) return 3;

  return null;
}

/**
 * Classifies a wheel hub position in normalized +Z-forward coordinates (+X = driver left, -X = driver right).
 */
export function classifyWheelSlotByPosition(x: number, z: number): WheelSlotIndex {
  if (z >= 0) {
    return x >= 0 ? 0 : 1; // FL (+X, +Z), FR (-X, +Z)
  }
  return x >= 0 ? 2 : 3; // RL (+X, -Z), RR (-X, -Z)
}

function isBodyPaintMaterialName(matName: string, meshName: string): boolean {
  const n = matName.trim().toLowerCase();
  const m = meshName.trim().toLowerCase();
  return (
    n === 'body' ||
    n === 'body_color' ||
    n === 'paint' ||
    n === 'carpaint' ||
    n === 'car_paint' ||
    n === 'body_paint' ||
    n.includes('paint') ||
    n.includes('body_color') ||
    m === 'body'
  );
}

function isHeadlightMaterialName(matName: string): boolean {
  const n = matName.trim().toLowerCase();
  return n.includes('projector') || n.includes('headlight') || n === 'lights';
}

function isTaillightMaterialName(matName: string): boolean {
  const n = matName.trim().toLowerCase();
  return n.includes('taillight') || n.includes('brake_light') || n === 'lights_red';
}

function isTurnSignalMaterialName(matName: string): boolean {
  const n = matName.trim().toLowerCase();
  return n.includes('turn_signal') || n.includes('indicator') || n.includes('blinker');
}

function isShadowHelperMeshName(name: string): boolean {
  const n = name.trim().toLowerCase();
  return n === 'shadow' || n.includes('shadowplane') || n.includes('ao_plane');
}

/**
 * Universal GLB Vehicle Asset Loader with Draco decompression, template caching via SkeletonUtils.clone,
 * automatic metric Box3 normalization (+Z forward, y = 0 tire bottom), clearcoat PBR paint binding,
 * and automatic 4-wheel detachment into hub-centered containers for CANNON.RaycastVehicle.
 */
export class VehicleAssetLoader {
  private readonly gltfLoader: GLTFLoader;
  private readonly dracoLoader: DRACOLoader;
  private readonly templateCache = new Map<string, Promise<CachedGlbTemplate | null>>();
  private readonly isMobile: boolean;
  private readonly isSoftwareGl: boolean;
  private disposed = false;

  constructor(options: { isMobile?: boolean; isSoftwareGl?: boolean } = {}) {
    this.isMobile = options.isMobile ?? false;
    this.isSoftwareGl = options.isSoftwareGl ?? false;

    this.dracoLoader = new DRACOLoader();
    this.dracoLoader.setDecoderPath(DRACO_DECODER_URL);
    this.dracoLoader.setCrossOrigin('anonymous');

    this.gltfLoader = new GLTFLoader();
    this.gltfLoader.setDRACOLoader(this.dracoLoader);
    this.gltfLoader.setCrossOrigin('anonymous');
  }

  private loadTemplate(url: string): Promise<CachedGlbTemplate | null> {
    const existing = this.templateCache.get(url);
    if (existing) return existing;

    const promise = new Promise<CachedGlbTemplate | null>((resolve) => {
      if (this.disposed) {
        resolve(null);
        return;
      }

      this.gltfLoader.load(
        url,
        (gltf) => {
          if (this.disposed) {
            resolve(null);
            return;
          }
          const rootScene = gltf.scene || gltf.scenes[0];
          if (!rootScene) {
            resolve(null);
            return;
          }
          resolve({ url, scene: rootScene });
        },
        undefined,
        () => {
          // Graceful offline/CDN fallback: return null cleanly without throwing unhandled rejections
          resolve(null);
        }
      );
    });

    this.templateCache.set(url, promise);
    return promise;
  }

  /**
   * Loads (or clones from cache) a vehicle .glb matching the manifest entry, normalizes it to
   * metric real-world scale facing +Z, detaches the 4 wheel nodes into hub-centered containers,
   * and binds clearcoat PBR paint materials. Returns null if no GLB URL is configured or unreachable.
   */
  public async loadVehicle(
    manifest: VehicleManifestEntry,
    paintHex?: number
  ): Promise<LoadedVehicleAsset | null> {
    if (this.disposed || manifest.modelUrls.length === 0) {
      return null;
    }

    let template: CachedGlbTemplate | null = null;
    for (let i = 0; i < manifest.modelUrls.length; i++) {
      const url = manifest.modelUrls[i];
      template = await this.loadTemplate(url);
      if (template) break;
    }

    if (!template || this.disposed) {
      return null;
    }

    return this.buildNormalizedAsset(template, manifest, paintHex ?? manifest.defaultPaintHex);
  }

  private buildNormalizedAsset(
    template: CachedGlbTemplate,
    manifest: VehicleManifestEntry,
    paintHex: number
  ): LoadedVehicleAsset {
    const cloned = SkeletonUtils.clone(template.scene);

    // Hide any baked ground shadow plane meshes if present in the GLB
    cloned.traverse((obj) => {
      if (obj instanceof THREE.Mesh && isShadowHelperMeshName(obj.name)) {
        obj.visible = false;
      }
    });

    // Wrap with yaw offset so the normalized car faces strictly +Z
    const yawWrapper = new THREE.Group();
    yawWrapper.name = `${manifest.id}_yaw_wrapper`;
    yawWrapper.rotation.y = manifest.modelYawOffsetRad;
    yawWrapper.add(cloned);
    yawWrapper.updateMatrixWorld(true);

    // Measure raw bounding box after yaw alignment
    const rawBox = new THREE.Box3().setFromObject(yawWrapper);
    const rawSize = new THREE.Vector3();
    const rawCenter = new THREE.Vector3();
    rawBox.getSize(rawSize);
    rawBox.getCenter(rawCenter);

    const rawLength = Math.max(0.1, rawSize.z);
    const uniformScale = manifest.targetLength / rawLength;

    // Normalize scale & align bottom strictly to y = 0, centered on X/Z
    const normRoot = new THREE.Group();
    normRoot.name = `${manifest.id}_normalized`;
    yawWrapper.scale.setScalar(uniformScale);
    yawWrapper.position.set(
      -rawCenter.x * uniformScale,
      -rawBox.min.y * uniformScale,
      -rawCenter.z * uniformScale
    );
    normRoot.add(yawWrapper);
    normRoot.updateMatrixWorld(true);

    // Measure normalized dimensions
    const normBox = new THREE.Box3().setFromObject(normRoot);
    const normSize = new THREE.Vector3();
    normBox.getSize(normSize);

    // Find top-most wheel nodes matching naming conventions (avoid picking child meshes of an already matched wheel group)
    const candidateWheels: Array<{ node: THREE.Object3D; hintSlot: WheelSlotIndex }> = [];
    const matchedAncestors = new Set<THREE.Object3D>();

    const collectWheels = (node: THREE.Object3D) => {
      const slot = matchWheelSlot(node.name);
      if (slot !== null) {
        candidateWheels.push({ node, hintSlot: slot });
        matchedAncestors.add(node);
        return; // Don't recurse inside a matched wheel assembly
      }
      for (let i = 0; i < node.children.length; i++) {
        collectWheels(node.children[i]);
      }
    };
    collectWheels(cloned);

    // Detach each matched wheel into a hub-centered container [FL, FR, RL, RR]
    const wheelVisuals: [THREE.Group, THREE.Group, THREE.Group, THREE.Group] = [
      new THREE.Group(),
      new THREE.Group(),
      new THREE.Group(),
      new THREE.Group(),
    ];
    wheelVisuals[0].name = `${manifest.id}_wheel_FL`;
    wheelVisuals[1].name = `${manifest.id}_wheel_FR`;
    wheelVisuals[2].name = `${manifest.id}_wheel_RL`;
    wheelVisuals[3].name = `${manifest.id}_wheel_RR`;

    const wheelAnchors: [
      WheelAnchorMetric,
      WheelAnchorMetric,
      WheelAnchorMetric,
      WheelAnchorMetric,
    ] = [
      {
        slot: 0,
        x: manifest.frontHalfTrack,
        y: manifest.wheelRadius,
        z: manifest.frontAxleZ,
        radius: manifest.wheelRadius,
      },
      {
        slot: 1,
        x: -manifest.frontHalfTrack,
        y: manifest.wheelRadius,
        z: manifest.frontAxleZ,
        radius: manifest.wheelRadius,
      },
      {
        slot: 2,
        x: manifest.rearHalfTrack,
        y: manifest.wheelRadius,
        z: manifest.rearAxleZ,
        radius: manifest.wheelRadius,
      },
      {
        slot: 3,
        x: -manifest.rearHalfTrack,
        y: manifest.wheelRadius,
        z: manifest.rearAxleZ,
        radius: manifest.wheelRadius,
      },
    ];

    const usedSlots = new Set<WheelSlotIndex>();
    const wBox = new THREE.Box3();
    const wCenter = new THREE.Vector3();
    const wSize = new THREE.Vector3();
    const worldPos = new THREE.Vector3();
    const worldQuat = new THREE.Quaternion();
    const worldScale = new THREE.Vector3();

    for (let i = 0; i < candidateWheels.length; i++) {
      const { node, hintSlot } = candidateWheels[i];
      normRoot.updateMatrixWorld(true);
      wBox.setFromObject(node);
      if (wBox.isEmpty()) continue;

      wBox.getCenter(wCenter);
      wBox.getSize(wSize);

      // Spatial classification overrides swapped naming if needed (guarantees +X = left, +Z = front)
      let slot = classifyWheelSlotByPosition(wCenter.x, wCenter.z);
      if (usedSlots.has(slot)) {
        slot = hintSlot;
      }
      if (usedSlots.has(slot)) continue;
      usedSlots.add(slot);

      const radius = Math.max(0.24, Math.min(0.6, wSize.y * 0.5));
      wheelAnchors[slot] = {
        slot,
        x: wCenter.x,
        y: wCenter.y,
        z: wCenter.z,
        radius,
      };

      // Extract exact normalized world transform of wheel node, then center around hub (0, 0, 0)
      node.getWorldPosition(worldPos);
      node.getWorldQuaternion(worldQuat);
      node.getWorldScale(worldScale);

      node.parent?.remove(node);

      const pivotCorrection = new THREE.Group();
      pivotCorrection.position.set(
        worldPos.x - wCenter.x,
        worldPos.y - wCenter.y,
        worldPos.z - wCenter.z
      );
      pivotCorrection.quaternion.copy(worldQuat);
      pivotCorrection.scale.copy(worldScale);
      node.position.set(0, 0, 0);
      node.quaternion.identity();
      node.scale.set(1, 1, 1);
      pivotCorrection.add(node);

      wheelVisuals[slot].add(pivotCorrection);
    }

    // Clone & upgrade body paint material to clearcoat PBR + bind native GLB optics & steering wheel
    const clonedMaterials: THREE.Material[] = [];
    const paintMaterials: THREE.MeshPhysicalMaterial[] = [];
    const headlightMaterials: THREE.MeshStandardMaterial[] = [];
    const taillightMaterials: THREE.MeshStandardMaterial[] = [];
    const turnSignalMaterials: THREE.MeshStandardMaterial[] = [];
    const materialCloneCache = new Map<THREE.Material, THREE.Material>();
    let steeringWheelNode: THREE.Object3D | null = null;

    const processMaterials = (rootObj: THREE.Object3D, isWheel: boolean) => {
      rootObj.traverse((child) => {
        if (!isWheel && !steeringWheelNode && child.name.toLowerCase() === 'steering_wheel') {
          steeringWheelNode = child;
        }
        if (!(child instanceof THREE.Mesh)) return;
        if (!child.visible) return;

        const nameLower = child.name.toLowerCase();
        const isGlass = nameLower.includes('glass') || nameLower.includes('window');
        child.castShadow = !this.isSoftwareGl && !isGlass;
        child.receiveShadow = !this.isSoftwareGl;

        const mapOne = (mat: THREE.Material): THREE.Material => {
          const cached = materialCloneCache.get(mat);
          if (cached) return cached;

          if (!isWheel && isBodyPaintMaterialName(mat.name, child.name)) {
            const pbr = new THREE.MeshPhysicalMaterial({
              name: mat.name || 'body_paint',
              color: new THREE.Color(paintHex),
              metalness: 0.78,
              roughness: 0.2,
              clearcoat: this.isMobile ? 0.65 : 1.0,
              clearcoatRoughness: 0.06,
              envMapIntensity: 1.35,
            });
            materialCloneCache.set(mat, pbr);
            clonedMaterials.push(pbr);
            paintMaterials.push(pbr);
            return pbr;
          }

          const matClone = mat.clone();
          if (matClone instanceof THREE.MeshStandardMaterial) {
            const mLower = matClone.name.toLowerCase();
            if (!isWheel && isHeadlightMaterialName(matClone.name)) {
              matClone.emissive = new THREE.Color(0xfff5dc);
              matClone.emissiveIntensity = 0.6;
              headlightMaterials.push(matClone);
            } else if (!isWheel && isTaillightMaterialName(matClone.name)) {
              matClone.emissive = new THREE.Color(0xff1818);
              matClone.emissiveIntensity = 0.55;
              taillightMaterials.push(matClone);
            } else if (!isWheel && isTurnSignalMaterialName(matClone.name)) {
              matClone.emissive = new THREE.Color(0xff9a00);
              matClone.emissiveIntensity = 0.0;
              turnSignalMaterials.push(matClone);
            } else if (mLower.includes('glass')) {
              matClone.transparent = true;
              matClone.opacity = 0.52;
              matClone.roughness = 0.08;
              matClone.metalness = 0.15;
            } else if (mLower.includes('chrome') || mLower.includes('rim')) {
              matClone.metalness = Math.max(matClone.metalness, 0.85);
              matClone.roughness = Math.min(matClone.roughness, 0.22);
            }
          }
          materialCloneCache.set(mat, matClone);
          clonedMaterials.push(matClone);
          return matClone;
        };

        if (Array.isArray(child.material)) {
          child.material = child.material.map(mapOne);
        } else if (child.material) {
          child.material = mapOne(child.material);
        }
      });
    };

    processMaterials(normRoot, false);
    for (let i = 0; i < 4; i++) {
      processMaterials(wheelVisuals[i], true);
    }

    const hasNativeOptics =
      headlightMaterials.length > 0 || taillightMaterials.length > 0;

    return {
      manifestId: manifest.id,
      sourceUrl: template.url,
      chassisVisual: normRoot,
      wheelVisuals,
      wheelAnchors,
      measuredLength: normSize.z,
      measuredWidth: normSize.x,
      measuredHeight: normSize.y,
      paintMaterials,
      headlightMaterials,
      taillightMaterials,
      turnSignalMaterials,
      hasNativeOptics,
      steeringWheelNode,
      isGlb: true,
      dispose: () => {
        for (let i = 0; i < clonedMaterials.length; i++) {
          clonedMaterials[i].dispose();
        }
        clonedMaterials.length = 0;
        paintMaterials.length = 0;
        headlightMaterials.length = 0;
        taillightMaterials.length = 0;
        turnSignalMaterials.length = 0;
      },
    };
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    const pendingTemplates = Array.from(this.templateCache.values());
    this.templateCache.clear();

    const disposeMaterialMaps = (mat: THREE.Material) => {
      const record = mat as unknown as Record<string, unknown>;
      const mapKeys = [
        'map',
        'normalMap',
        'roughnessMap',
        'metalnessMap',
        'aoMap',
        'emissiveMap',
        'alphaMap',
        'bumpMap',
        'clearcoatNormalMap',
      ];
      for (let i = 0; i < mapKeys.length; i++) {
        const tex = record[mapKeys[i]];
        if (tex && typeof (tex as THREE.Texture).dispose === 'function') {
          (tex as THREE.Texture).dispose();
        }
      }
      mat.dispose();
    };

    for (let i = 0; i < pendingTemplates.length; i++) {
      void pendingTemplates[i].then((tpl) => {
        if (!tpl) return;
        tpl.scene.traverse((obj) => {
          const mesh = obj as THREE.Mesh;
          if (!mesh.isMesh) return;
          mesh.geometry?.dispose();
          if (Array.isArray(mesh.material)) {
            for (let m = 0; m < mesh.material.length; m++) {
              disposeMaterialMaps(mesh.material[m]);
            }
          } else if (mesh.material) {
            disposeMaterialMaps(mesh.material);
          }
        });
      });
    }

    this.dracoLoader.dispose();
  }
}
