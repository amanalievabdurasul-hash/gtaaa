import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { NavigationGraph } from '../ai/NavigationGraph';
import type { CityData } from './CityLayout';
import {
  CityPropsLayoutData,
  PropTransform,
  TrafficLightPlacement,
  TreePropPlacement,
  generateCityPropsLayout,
} from './CityPropsLayout';

export interface CityPropsBuilderOptions {
  isMobile?: boolean;
}

export type TrafficLightAxis = 'NS' | 'EW';

export interface Vec3Tuple {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

export interface TrafficLightPoleData {
  readonly poleId: string;
  readonly instanceIndex: number;
  readonly intersectionId: string;
  readonly axis: TrafficLightAxis;
  readonly isHighway: boolean;
  readonly worldPos: Vec3Tuple;
  readonly yaw: number;
  readonly approachDirX: number;
  readonly approachDirZ: number;
  readonly lensNormal: Vec3Tuple;
  readonly redPos: Vec3Tuple;
  readonly yellowPos: Vec3Tuple;
  readonly greenPos: Vec3Tuple;
  readonly sideRedPos: Vec3Tuple;
  readonly sideYellowPos: Vec3Tuple;
  readonly sideGreenPos: Vec3Tuple;
}

export type DestructiblePropVisualKind =
  | 'streetlight'
  | 'traffic_light'
  | 'street_sign'
  | 'fire_hydrant'
  | 'trash_bin'
  | 'bench';

export interface DestructibleVisualAsset {
  readonly geometry: THREE.BufferGeometry;
  readonly material: THREE.Material;
  readonly extraGeometry?: THREE.BufferGeometry;
  readonly extraMaterial?: THREE.Material;
}

/**
 * Helper: normalizes geometry to non-indexed with position + normal (no UV mismatch)
 * so mergeGeometries combines clean multi-part primitives reliably.
 */
function prepPart(geo: THREE.BufferGeometry): THREE.BufferGeometry {
  const nonIndexed = geo.index ? geo.toNonIndexed() : geo;
  if (nonIndexed !== geo) geo.dispose();
  if (!nonIndexed.attributes.normal) {
    nonIndexed.computeVertexNormals();
  }
  // Drop UV so all merged sub-parts have identical attribute layout
  if (nonIndexed.attributes.uv) {
    nonIndexed.deleteAttribute('uv');
  }
  return nonIndexed;
}

function mergeParts(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const normalized = parts.map(prepPart);
  const merged = mergeGeometries(normalized, false);
  for (const p of normalized) {
    p.dispose();
  }
  if (!merged) {
    throw new Error('Failed to merge CityPropsBuilder prototype geometry parts');
  }
  merged.computeBoundingSphere();
  return merged;
}

/**
 * Builds all urban street furniture, lighting, traffic signals, multi-cluster park trees,
 * curved Miami waterfront palms, highway Jersey barriers, benches, bins, hydrants, and signs
 * strictly via THREE.InstancedMesh (16 Draw Calls total across the entire 1000x1000m city).
 */
export class CityPropsBuilder {
  public readonly root = new THREE.Group();
  public readonly layout: CityPropsLayoutData;
  public readonly trafficLights: readonly TrafficLightPlacement[];
  public readonly trafficLightPoles: readonly TrafficLightPoleData[];

  // Exposed references for Step 10 (Night Streetlights + Light Pools), Step 23 (Traffic Light Visuals),
  // and DestructibleManager (instant hide/restore + shared geometry reuse)
  public readonly streetlightLampMaterial: THREE.MeshStandardMaterial;
  public readonly streetlightPoleMesh: THREE.InstancedMesh | null = null;
  public readonly streetlightLampMesh: THREE.InstancedMesh | null = null;
  public readonly streetlightLightPoolMesh: THREE.InstancedMesh | null = null;
  public readonly trafficLightPoleMesh: THREE.InstancedMesh | null = null;
  public readonly trafficLightOffGlassMesh: THREE.InstancedMesh | null = null;
  public readonly trafficRedMesh: THREE.InstancedMesh | null = null;
  public readonly trafficYellowMesh: THREE.InstancedMesh | null = null;
  public readonly trafficGreenMesh: THREE.InstancedMesh | null = null;
  public readonly trashBinMesh: THREE.InstancedMesh | null = null;
  public readonly fireHydrantMesh: THREE.InstancedMesh | null = null;
  public readonly streetSignMesh: THREE.InstancedMesh | null = null;
  public readonly benchWoodMesh: THREE.InstancedMesh | null = null;
  public readonly benchMetalMesh: THREE.InstancedMesh | null = null;

  private readonly destructibleAssets = new Map<DestructiblePropVisualKind, DestructibleVisualAsset>();
  private readonly hideMatScratch = new THREE.Matrix4().makeScale(0, 0, 0);
  private readonly restoreDummy = new THREE.Object3D();

  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly materials: THREE.Material[] = [];
  private readonly textures: THREE.Texture[] = [];
  private streetlightPoolMaterial: THREE.MeshBasicMaterial | null = null;
  private readonly isMobile: boolean;

  constructor(
    scene: THREE.Scene,
    cityData: CityData,
    navigationGraph: NavigationGraph,
    options: CityPropsBuilderOptions = {}
  ) {
    this.root.name = 'CityPropsRoot';
    this.isMobile = options.isMobile ?? false;

    this.layout = generateCityPropsLayout(cityData, navigationGraph);
    this.trafficLights = this.layout.trafficLights;
    this.trafficLightPoles = this.buildTrafficLightPoleMetadata(this.layout.trafficLights);

    this.streetlightLampMaterial = this.trackMaterial(
      new THREE.MeshStandardMaterial({
        color: 0xe9eef2,
        emissive: 0xffdf9e,
        emissiveIntensity: 0.15, // Subtle warm glow in daylight; Step 10 ramps this up at night
        roughness: 0.25,
        metalness: 0.1,
      })
    );

    const lampMeshes = this.buildStreetlights(this.layout.streetlights);
    this.streetlightPoleMesh = lampMeshes.poles;
    this.streetlightLampMesh = lampMeshes.lamps;
    this.streetlightLightPoolMesh = lampMeshes.pools;

    const signalMeshes = this.buildTrafficLights(this.layout.trafficLights);
    this.trafficLightPoleMesh = signalMeshes.poles;
    this.trafficLightOffGlassMesh = signalMeshes.offGlass;
    this.trafficRedMesh = null;
    this.trafficYellowMesh = null;
    this.trafficGreenMesh = null;

    this.buildUrbanTrees(this.layout.parkTrees);
    this.buildWaterfrontPalms(this.layout.palms);
    const benchMeshes = this.buildBenches(this.layout.benches);
    this.benchWoodMesh = benchMeshes.wood;
    this.benchMetalMesh = benchMeshes.metal;
    this.trashBinMesh = this.buildTrashBins(this.layout.trashBins);
    this.buildHighwayBarriers(this.layout.highwayBarriers);
    this.fireHydrantMesh = this.buildFireHydrants(this.layout.fireHydrants);
    this.streetSignMesh = this.buildStreetSigns(this.layout.streetSigns);

    scene.add(this.root);
  }

  /**
   * Precomputes exact world-space 3D coordinates of all 3 overhead lenses, 3 lower side lenses,
   * outward lens normal, and road axis ('NS' | 'EW') for every installed traffic light pole.
   */
  private buildTrafficLightPoleMetadata(
    items: readonly TrafficLightPlacement[]
  ): TrafficLightPoleData[] {
    const out: TrafficLightPoleData[] = [];
    for (let i = 0; i < items.length; i++) {
      const t = items[i];
      const sinY = Math.sin(t.rotationY);
      const cosY = Math.cos(t.rotationY);
      const toWorld = (lx: number, ly: number, lz: number): Vec3Tuple => ({
        x: t.x + lx * cosY + lz * sinY,
        y: t.y + ly,
        z: t.z - lx * sinY + lz * cosY,
      });

      const axis: TrafficLightAxis =
        Math.abs(t.approachDirZ) >= Math.abs(t.approachDirX) ? 'NS' : 'EW';

      out.push({
        poleId: t.id,
        instanceIndex: i,
        intersectionId: t.intersectionId,
        axis,
        isHighway: t.isHighway,
        worldPos: { x: t.x, y: t.y, z: t.z },
        yaw: t.rotationY,
        approachDirX: t.approachDirX,
        approachDirZ: t.approachDirZ,
        lensNormal: { x: sinY, y: 0, z: cosY },
        // Overhead main housing lenses (local x = -2.35, z = 0.22 front face)
        redPos: toWorld(-2.35, 5.3, 0.22),
        yellowPos: toWorld(-2.35, 5.02, 0.22),
        greenPos: toWorld(-2.35, 4.74, 0.22),
        // Secondary lower pole-mounted lenses (local x = 0, z = 0.31 front face)
        sideRedPos: toWorld(0, 3.58, 0.31),
        sideYellowPos: toWorld(0, 3.35, 0.31),
        sideGreenPos: toWorld(0, 3.12, 0.31),
      });
    }
    return out;
  }

  public getDestructibleVisualAsset(
    kind: DestructiblePropVisualKind
  ): DestructibleVisualAsset | undefined {
    return this.destructibleAssets.get(kind);
  }

  /**
   * Hides or restores a single static InstancedMesh prop (0 heap allocations) when knocked down
   * or respawned by DestructibleManager.
   */
  public setPropInstanceHidden(
    kind: DestructiblePropVisualKind,
    index: number,
    hidden: boolean
  ): void {
    const dummy = this.restoreDummy;

    if (kind === 'streetlight') {
      const t = this.layout.streetlights[index];
      if (!t) return;
      if (hidden) {
        if (this.streetlightPoleMesh) {
          this.streetlightPoleMesh.setMatrixAt(index, this.hideMatScratch);
          this.streetlightPoleMesh.instanceMatrix.needsUpdate = true;
        }
        if (this.streetlightLampMesh) {
          this.streetlightLampMesh.setMatrixAt(index, this.hideMatScratch);
          this.streetlightLampMesh.instanceMatrix.needsUpdate = true;
        }
        if (this.streetlightLightPoolMesh) {
          this.streetlightLightPoolMesh.setMatrixAt(index, this.hideMatScratch);
          this.streetlightLightPoolMesh.instanceMatrix.needsUpdate = true;
        }
      } else {
        dummy.position.set(t.x, t.y, t.z);
        dummy.rotation.set(0, t.rotationY, 0);
        dummy.scale.setScalar(t.scale);
        dummy.updateMatrix();
        if (this.streetlightPoleMesh) {
          this.streetlightPoleMesh.setMatrixAt(index, dummy.matrix);
          this.streetlightPoleMesh.instanceMatrix.needsUpdate = true;
        }
        if (this.streetlightLampMesh) {
          this.streetlightLampMesh.setMatrixAt(index, dummy.matrix);
          this.streetlightLampMesh.instanceMatrix.needsUpdate = true;
        }
        if (this.streetlightLightPoolMesh) {
          const px = t.x + Math.sin(t.rotationY) * 2.15;
          const pz = t.z + Math.cos(t.rotationY) * 2.15;
          dummy.position.set(px, 0.03, pz);
          dummy.rotation.set(0, 0, 0);
          dummy.scale.setScalar(t.scale);
          dummy.updateMatrix();
          this.streetlightLightPoolMesh.setMatrixAt(index, dummy.matrix);
          this.streetlightLightPoolMesh.instanceMatrix.needsUpdate = true;
        }
      }
      return;
    }

    if (kind === 'traffic_light') {
      const t = this.layout.trafficLights[index];
      if (!t) return;
      if (hidden) {
        if (this.trafficLightPoleMesh) {
          this.trafficLightPoleMesh.setMatrixAt(index, this.hideMatScratch);
          this.trafficLightPoleMesh.instanceMatrix.needsUpdate = true;
        }
        if (this.trafficLightOffGlassMesh) {
          this.trafficLightOffGlassMesh.setMatrixAt(index, this.hideMatScratch);
          this.trafficLightOffGlassMesh.instanceMatrix.needsUpdate = true;
        }
      } else {
        dummy.position.set(t.x, t.y, t.z);
        dummy.rotation.set(0, t.rotationY, 0);
        dummy.scale.setScalar(1);
        dummy.updateMatrix();
        if (this.trafficLightPoleMesh) {
          this.trafficLightPoleMesh.setMatrixAt(index, dummy.matrix);
          this.trafficLightPoleMesh.instanceMatrix.needsUpdate = true;
        }
        if (this.trafficLightOffGlassMesh) {
          this.trafficLightOffGlassMesh.setMatrixAt(index, dummy.matrix);
          this.trafficLightOffGlassMesh.instanceMatrix.needsUpdate = true;
        }
      }
      return;
    }

    if (kind === 'bench') {
      const t = this.layout.benches[index];
      if (!t) return;
      if (hidden) {
        if (this.benchWoodMesh) {
          this.benchWoodMesh.setMatrixAt(index, this.hideMatScratch);
          this.benchWoodMesh.instanceMatrix.needsUpdate = true;
        }
        if (this.benchMetalMesh) {
          this.benchMetalMesh.setMatrixAt(index, this.hideMatScratch);
          this.benchMetalMesh.instanceMatrix.needsUpdate = true;
        }
      } else {
        dummy.position.set(t.x, t.y, t.z);
        dummy.rotation.set(0, t.rotationY, 0);
        dummy.scale.setScalar(t.scale);
        dummy.updateMatrix();
        if (this.benchWoodMesh) {
          this.benchWoodMesh.setMatrixAt(index, dummy.matrix);
          this.benchWoodMesh.instanceMatrix.needsUpdate = true;
        }
        if (this.benchMetalMesh) {
          this.benchMetalMesh.setMatrixAt(index, dummy.matrix);
          this.benchMetalMesh.instanceMatrix.needsUpdate = true;
        }
      }
      return;
    }

    let mesh: THREE.InstancedMesh | null = null;
    let t: PropTransform | undefined;
    if (kind === 'street_sign') {
      mesh = this.streetSignMesh;
      t = this.layout.streetSigns[index];
    } else if (kind === 'fire_hydrant') {
      mesh = this.fireHydrantMesh;
      t = this.layout.fireHydrants[index];
    } else if (kind === 'trash_bin') {
      mesh = this.trashBinMesh;
      t = this.layout.trashBins[index];
    }
    if (!mesh || !t) return;

    if (hidden) {
      mesh.setMatrixAt(index, this.hideMatScratch);
    } else {
      dummy.position.set(t.x, t.y, t.z);
      dummy.rotation.set(0, t.rotationY, 0);
      dummy.scale.setScalar(t.scale);
      dummy.updateMatrix();
      mesh.setMatrixAt(index, dummy.matrix);
    }
    mesh.instanceMatrix.needsUpdate = true;
  }

  private trackGeometry<T extends THREE.BufferGeometry>(geo: T): T {
    this.geometries.push(geo);
    return geo;
  }

  private trackMaterial<T extends THREE.Material>(mat: T): T {
    this.materials.push(mat);
    return mat;
  }

  private createInstanced(
    name: string,
    geometry: THREE.BufferGeometry,
    material: THREE.Material,
    transforms: readonly PropTransform[],
    castShadow: boolean,
    receiveShadow: boolean
  ): THREE.InstancedMesh | null {
    if (transforms.length === 0) return null;

    const mesh = new THREE.InstancedMesh(geometry, material, transforms.length);
    mesh.name = name;
    mesh.castShadow = castShadow;
    mesh.receiveShadow = receiveShadow;

    const dummy = new THREE.Object3D();
    for (let i = 0; i < transforms.length; i++) {
      const t = transforms[i];
      dummy.position.set(t.x, t.y, t.z);
      dummy.rotation.set(0, t.rotationY, 0);
      dummy.scale.setScalar(t.scale);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
    }

    mesh.instanceMatrix.needsUpdate = true;
    mesh.computeBoundingSphere();
    this.root.add(mesh);
    return mesh;
  }

  /**
   * Generates a soft radial warm-amber glow texture for single-draw-call road light pools.
   */
  private createLightPoolTexture(): THREE.CanvasTexture | null {
    if (typeof document === 'undefined') return null;
    const size = 128;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    const half = size * 0.5;
    const grad = ctx.createRadialGradient(half, half, 0, half, half, half);
    grad.addColorStop(0.0, 'rgba(255, 224, 162, 1.0)');
    grad.addColorStop(0.28, 'rgba(255, 200, 120, 0.62)');
    grad.addColorStop(0.62, 'rgba(255, 174, 88, 0.2)');
    grad.addColorStop(1.0, 'rgba(0, 0, 0, 0.0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.needsUpdate = true;
    this.textures.push(tex);
    return tex;
  }

  /**
   * 1. Streetlights (height ~6.5m, outreach arm along local +Z strictly over road).
   * 3 Draw Calls max (2 by day, +1 additive road light pool InstancedMesh at dusk/night).
   */
  private buildStreetlights(
    items: readonly PropTransform[]
  ): {
    poles: THREE.InstancedMesh | null;
    lamps: THREE.InstancedMesh | null;
    pools: THREE.InstancedMesh | null;
  } {
    if (items.length === 0) return { poles: null, lamps: null, pools: null };

    const base = new THREE.CylinderGeometry(0.17, 0.23, 0.48, 8);
    base.translate(0, 0.24, 0);

    const pole = new THREE.CylinderGeometry(0.075, 0.125, 6.1, 8);
    pole.translate(0, 3.45, 0);

    // Angled outreach cantilever arm pointing strictly toward local +Z (the road)
    const arm = new THREE.BoxGeometry(0.1, 0.1, 1.75);
    arm.rotateX(-0.09);
    arm.translate(0, 6.45, 0.85);

    // Structural diagonal gusset brace
    const brace = new THREE.BoxGeometry(0.06, 0.06, 0.85);
    brace.rotateX(-0.62);
    brace.translate(0, 6.12, 0.36);

    // Sculpted luminaire hood
    const hood = new THREE.BoxGeometry(0.34, 0.12, 0.74);
    hood.translate(0, 6.53, 1.56);

    const poleGeo = this.trackGeometry(mergeParts([base, pole, arm, brace, hood]));
    const poleMat = this.trackMaterial(
      new THREE.MeshStandardMaterial({
        color: 0x3b424d,
        roughness: 0.44,
        metalness: 0.68,
      })
    );

    // Separate emissive lamp diffuser right beneath the hood
    const lampGeo = this.trackGeometry(new THREE.BoxGeometry(0.24, 0.06, 0.56));
    lampGeo.translate(0, 6.45, 1.56);

    this.destructibleAssets.set('streetlight', {
      geometry: poleGeo,
      material: poleMat,
      extraGeometry: lampGeo,
      extraMaterial: this.streetlightLampMaterial,
    });

    const poles = this.createInstanced('StreetlightPoles', poleGeo, poleMat, items, true, false);
    const lamps = this.createInstanced(
      'StreetlightLamps',
      lampGeo,
      this.streetlightLampMaterial,
      items,
      false,
      false
    );

    // Single-draw-call additive light pools projected onto the road asphalt at y = 0.03
    const poolGeo = this.trackGeometry(new THREE.PlaneGeometry(12.4, 12.4));
    poolGeo.rotateX(-Math.PI / 2);

    const poolTex = this.createLightPoolTexture();
    const poolMat = this.trackMaterial(
      new THREE.MeshBasicMaterial({
        color: 0xffd28a,
        map: poolTex,
        transparent: true,
        opacity: 0,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -1,
      })
    );
    this.streetlightPoolMaterial = poolMat;

    const poolMesh = new THREE.InstancedMesh(poolGeo, poolMat, items.length);
    poolMesh.name = 'StreetlightLightPools';
    poolMesh.castShadow = false;
    poolMesh.receiveShadow = false;
    poolMesh.visible = false; // Zero draw calls during daytime!
    poolMesh.renderOrder = 2;

    const dummy = new THREE.Object3D();
    for (let i = 0; i < items.length; i++) {
      const t = items[i];
      // Project pool directly beneath the luminaire hood over the road lane
      const px = t.x + Math.sin(t.rotationY) * 2.15;
      const pz = t.z + Math.cos(t.rotationY) * 2.15;
      dummy.position.set(px, 0.03, pz);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.setScalar(t.scale);
      dummy.updateMatrix();
      poolMesh.setMatrixAt(i, dummy.matrix);
    }
    poolMesh.instanceMatrix.needsUpdate = true;
    poolMesh.computeBoundingSphere();
    this.root.add(poolMesh);

    return { poles, lamps, pools: poolMesh };
  }

  /**
   * 2. Traffic Lights (height ~5.6m, L-shaped cantilever arm along local -X over approaching lanes,
   * 3-lens dark smoked off-glass housings facing local +Z so active HDR lenses from
   * TrafficLightVisuals illuminate cleanly on top with zero Z-fighting).
   * 2 Draw Calls: Pole+Housing + Dark Off-Glass Lenses.
   */
  private buildTrafficLights(items: readonly TrafficLightPlacement[]): {
    poles: THREE.InstancedMesh | null;
    offGlass: THREE.InstancedMesh | null;
  } {
    if (items.length === 0) return { poles: null, offGlass: null };

    const base = new THREE.CylinderGeometry(0.19, 0.25, 0.42, 8);
    base.translate(0, 0.21, 0);

    const mast = new THREE.CylinderGeometry(0.09, 0.14, 5.25, 8);
    mast.translate(0, 2.95, 0);

    // Horizontal L-arm extending along local -X strictly over the approaching road lane
    const arm = new THREE.CylinderGeometry(0.068, 0.095, 2.75, 8);
    arm.rotateZ(Math.PI / 2);
    arm.translate(-1.35, 5.45, 0);

    // Overhead primary signal housing box at x = -2.35
    const mainHousing = new THREE.BoxGeometry(0.4, 1.06, 0.3);
    mainHousing.translate(-2.35, 5.02, 0.04);

    // Top visors above the 3 main lenses
    const visorTop = new THREE.BoxGeometry(0.32, 0.05, 0.16);
    visorTop.translate(-2.35, 5.41, 0.24);
    const visorMid = new THREE.BoxGeometry(0.32, 0.05, 0.16);
    visorMid.translate(-2.35, 5.13, 0.24);
    const visorBot = new THREE.BoxGeometry(0.32, 0.05, 0.16);
    visorBot.translate(-2.35, 4.85, 0.24);

    // Secondary lower pole-mounted housing for near-side visibility
    const sideHousing = new THREE.BoxGeometry(0.32, 0.86, 0.24);
    sideHousing.translate(0, 3.35, 0.16);

    const poleGeo = this.trackGeometry(
      mergeParts([base, mast, arm, mainHousing, visorTop, visorMid, visorBot, sideHousing])
    );
    const poleMat = this.trackMaterial(
      new THREE.MeshStandardMaterial({
        color: 0x2c323b,
        roughness: 0.42,
        metalness: 0.62,
      })
    );

    // Unlit smoked dark-glass lenses (all 6 sockets merged into 1 Draw Call; TrafficLightVisuals renders lit HDR lenses 0.015m ahead!)
    const offGlassParts: THREE.BufferGeometry[] = [];
    for (const mainY of [5.3, 5.02, 4.74]) {
      const mainLens = new THREE.CylinderGeometry(0.105, 0.105, 0.04, 10);
      mainLens.rotateX(Math.PI / 2);
      mainLens.translate(-2.35, mainY, 0.195);
      offGlassParts.push(mainLens);
    }
    for (const sideY of [3.58, 3.35, 3.12]) {
      const sideLens = new THREE.CylinderGeometry(0.082, 0.082, 0.04, 10);
      sideLens.rotateX(Math.PI / 2);
      sideLens.translate(0, sideY, 0.285);
      offGlassParts.push(sideLens);
    }

    const offGlassGeo = this.trackGeometry(mergeParts(offGlassParts));
    const offGlassMat = this.trackMaterial(
      new THREE.MeshStandardMaterial({
        color: 0x15191f,
        roughness: 0.24,
        metalness: 0.18,
      })
    );

    this.destructibleAssets.set('traffic_light', {
      geometry: poleGeo,
      material: poleMat,
      extraGeometry: offGlassGeo,
      extraMaterial: offGlassMat,
    });

    const transforms: PropTransform[] = items.map((t) => ({
      x: t.x,
      y: t.y,
      z: t.z,
      rotationY: t.rotationY,
      scale: 1,
    }));

    const poles = this.createInstanced('TrafficLightPoles', poleGeo, poleMat, transforms, true, false);
    const offGlass = this.createInstanced(
      'TrafficLightOffGlass',
      offGlassGeo,
      offGlassMat,
      transforms,
      false,
      false
    );

    return { poles, offGlass };
  }

  /**
   * 3A. Multi-cluster Urban & Park Trees (trunk + forked boughs + 3 volumetric canopy clusters
   * with scale, rotation, and natural green instanceColor variation).
   * 2 Draw Calls: Trunks + Multi-Cluster Canopies.
   */
  private buildUrbanTrees(items: readonly TreePropPlacement[]): void {
    if (items.length === 0) return;

    const mainTrunk = new THREE.CylinderGeometry(0.24, 0.44, 3.9, 7);
    mainTrunk.translate(0, 1.95, 0);

    const branchA = new THREE.CylinderGeometry(0.11, 0.19, 1.9, 6);
    branchA.rotateZ(0.45);
    branchA.rotateY(0.4);
    branchA.translate(-0.52, 4.15, 0.26);

    const branchB = new THREE.CylinderGeometry(0.11, 0.18, 1.75, 6);
    branchB.rotateZ(-0.42);
    branchB.rotateY(-0.5);
    branchB.translate(0.48, 4.2, -0.28);

    const trunkGeo = this.trackGeometry(mergeParts([mainTrunk, branchA, branchB]));
    const trunkMat = this.trackMaterial(
      new THREE.MeshStandardMaterial({
        color: 0x674b36,
        roughness: 0.92,
        metalness: 0.02,
      })
    );

    // 3 overlapping volumetric foliage clusters for a rich natural silhouette
    const crownTop = new THREE.IcosahedronGeometry(2.3, 1);
    crownTop.scale(1.06, 0.92, 1.04);
    crownTop.translate(0.05, 6.2, -0.05);

    const crownLeft = new THREE.IcosahedronGeometry(1.75, 1);
    crownLeft.scale(1.12, 0.86, 1.0);
    crownLeft.translate(-1.35, 5.05, 0.72);

    const crownRight = new THREE.IcosahedronGeometry(1.68, 1);
    crownRight.scale(1.02, 0.88, 1.12);
    crownRight.translate(1.22, 5.2, -0.78);

    const canopyGeo = this.trackGeometry(mergeParts([crownTop, crownLeft, crownRight]));
    const canopyMat = this.trackMaterial(
      new THREE.MeshStandardMaterial({
        color: 0xffffff,
        roughness: 0.86,
        metalness: 0.02,
      })
    );

    this.createInstanced('CityTreeTrunks', trunkGeo, trunkMat, items, !this.isMobile, true);
    const canopyInst = this.createInstanced(
      'CityTreeCanopies',
      canopyGeo,
      canopyMat,
      items,
      true,
      true
    );

    if (canopyInst) {
      const palette = [0x3d7c40, 0x4b8d46, 0x346d39, 0x59944c, 0x458242];
      const color = new THREE.Color();
      for (let i = 0; i < items.length; i++) {
        color.setHex(palette[items[i].colorIndex % palette.length]);
        canopyInst.setColorAt(i, color);
      }
      if (canopyInst.instanceColor) canopyInst.instanceColor.needsUpdate = true;
    }
  }

  /**
   * 3B. Miami/GTA Waterfront Palms (gracefully curved segmented trunk + 7 fanned arching fronds).
   * 2 Draw Calls: Curved Trunks + Fanned Fronds.
   */
  private buildWaterfrontPalms(items: readonly TreePropPlacement[]): void {
    if (items.length === 0) return;

    // 5 curved segments ascending from (0, 0, 0) to (0.78, 8.5, 0.16)
    const segSpecs = [
      { x: 0.04, y: 0.9, z: 0.01, rTop: 0.3, rBot: 0.38, h: 1.85, rz: -0.05 },
      { x: 0.17, y: 2.65, z: 0.04, rTop: 0.25, rBot: 0.3, h: 1.85, rz: -0.1 },
      { x: 0.37, y: 4.4, z: 0.08, rTop: 0.21, rBot: 0.25, h: 1.85, rz: -0.13 },
      { x: 0.6, y: 6.12, z: 0.12, rTop: 0.18, rBot: 0.21, h: 1.85, rz: -0.11 },
      { x: 0.77, y: 7.82, z: 0.15, rTop: 0.15, rBot: 0.18, h: 1.75, rz: -0.07 },
    ];

    const trunkParts = segSpecs.map((s) => {
      const seg = new THREE.CylinderGeometry(s.rTop, s.rBot, s.h, 7);
      seg.rotateZ(s.rz);
      seg.translate(s.x, s.y, s.z);
      return seg;
    });

    const trunkGeo = this.trackGeometry(mergeParts(trunkParts));
    const trunkMat = this.trackMaterial(
      new THREE.MeshStandardMaterial({
        color: 0x8a6d50,
        roughness: 0.9,
        metalness: 0.02,
      })
    );

    // 7 arching fanned palm fronds radiating from the curved trunk crown
    const crownX = 0.82;
    const crownY = 8.62;
    const crownZ = 0.16;
    const frondParts: THREE.BufferGeometry[] = [];

    // Coconut/crown hub
    const hub = new THREE.DodecahedronGeometry(0.32, 0);
    hub.translate(crownX, crownY - 0.05, crownZ);
    frondParts.push(hub);

    const frondCount = 7;
    for (let f = 0; f < frondCount; f++) {
      const yaw = (f / frondCount) * Math.PI * 2 + 0.18;
      const pitchInner = f % 2 === 0 ? -0.32 : -0.18;
      const pitchOuter = f % 2 === 0 ? 0.28 : 0.42;

      // Inner rising frond section
      const inner = new THREE.BoxGeometry(0.68, 0.08, 1.75);
      inner.translate(0, 0, 0.85);
      inner.rotateX(pitchInner);
      inner.rotateY(yaw);
      inner.translate(crownX, crownY, crownZ);
      frondParts.push(inner);

      // Outer drooping arched tip
      const outer = new THREE.BoxGeometry(0.46, 0.06, 1.55);
      outer.translate(0, 0, 0.75);
      outer.rotateX(pitchOuter);
      outer.translate(0, Math.sin(-pitchInner) * 1.65, Math.cos(pitchInner) * 1.65);
      outer.rotateY(yaw);
      outer.translate(crownX, crownY, crownZ);
      frondParts.push(outer);
    }

    const frondGeo = this.trackGeometry(mergeParts(frondParts));
    const frondMat = this.trackMaterial(
      new THREE.MeshStandardMaterial({
        color: 0xffffff,
        roughness: 0.78,
        metalness: 0.04,
      })
    );

    this.createInstanced('WaterfrontPalmTrunks', trunkGeo, trunkMat, items, !this.isMobile, true);
    const frondInst = this.createInstanced(
      'WaterfrontPalmFronds',
      frondGeo,
      frondMat,
      items,
      true,
      true
    );

    if (frondInst) {
      const palmGreens = [0x4c9145, 0x579e4a, 0x3f833e, 0x62a44e];
      const color = new THREE.Color();
      for (let i = 0; i < items.length; i++) {
        color.setHex(palmGreens[items[i].colorIndex % palmGreens.length]);
        frondInst.setColorAt(i, color);
      }
      if (frondInst.instanceColor) frondInst.instanceColor.needsUpdate = true;
    }
  }

  /**
   * 4A. Park & Promenade Benches (height ~0.9m, width ~1.95m).
   * 2 Draw Calls: Timber Slats + Cast-Iron Frame.
   */
  private buildBenches(items: readonly PropTransform[]): {
    wood: THREE.InstancedMesh | null;
    metal: THREE.InstancedMesh | null;
  } {
    if (items.length === 0) return { wood: null, metal: null };

    const seatA = new THREE.BoxGeometry(1.92, 0.06, 0.16);
    seatA.translate(0, 0.45, 0.14);
    const seatB = new THREE.BoxGeometry(1.92, 0.06, 0.16);
    seatB.translate(0, 0.45, -0.05);

    const backA = new THREE.BoxGeometry(1.92, 0.14, 0.05);
    backA.rotateX(-0.18);
    backA.translate(0, 0.68, -0.2);
    const backB = new THREE.BoxGeometry(1.92, 0.14, 0.05);
    backB.rotateX(-0.18);
    backB.translate(0, 0.85, -0.23);

    const woodGeo = this.trackGeometry(mergeParts([seatA, seatB, backA, backB]));
    const woodMat = this.trackMaterial(
      new THREE.MeshStandardMaterial({
        color: 0x8c5e3c,
        roughness: 0.82,
        metalness: 0.04,
      })
    );

    const metalParts: THREE.BufferGeometry[] = [];
    for (const sx of [-0.78, 0.78]) {
      const frontLeg = new THREE.BoxGeometry(0.07, 0.44, 0.07);
      frontLeg.translate(sx, 0.22, 0.18);
      const backLeg = new THREE.BoxGeometry(0.07, 0.88, 0.07);
      backLeg.translate(sx, 0.44, -0.22);
      const seatBar = new THREE.BoxGeometry(0.07, 0.06, 0.48);
      seatBar.translate(sx, 0.42, -0.02);
      const armRest = new THREE.BoxGeometry(0.07, 0.05, 0.42);
      armRest.translate(sx, 0.62, 0.0);
      metalParts.push(frontLeg, backLeg, seatBar, armRest);
    }

    const metalGeo = this.trackGeometry(mergeParts(metalParts));
    const metalMat = this.trackMaterial(
      new THREE.MeshStandardMaterial({
        color: 0x2a3038,
        roughness: 0.48,
        metalness: 0.65,
      })
    );

    this.destructibleAssets.set('bench', {
      geometry: woodGeo,
      material: woodMat,
      extraGeometry: metalGeo,
      extraMaterial: metalMat,
    });
    const wood = this.createInstanced('CityBenchesWood', woodGeo, woodMat, items, !this.isMobile, true);
    const metal = this.createInstanced('CityBenchesMetal', metalGeo, metalMat, items, false, true);
    return { wood, metal };
  }

  /**
   * 4B. Urban Trash Bins (height ~0.95m). 1 Draw Call.
   */
  private buildTrashBins(items: readonly PropTransform[]): THREE.InstancedMesh | null {
    if (items.length === 0) return null;

    const body = new THREE.CylinderGeometry(0.24, 0.21, 0.74, 8);
    body.translate(0, 0.37, 0);

    const collar = new THREE.CylinderGeometry(0.27, 0.27, 0.06, 8);
    collar.translate(0, 0.74, 0);

    const dome = new THREE.CylinderGeometry(0.18, 0.26, 0.18, 8);
    dome.translate(0, 0.86, 0);

    const binGeo = this.trackGeometry(mergeParts([body, collar, dome]));
    const binMat = this.trackMaterial(
      new THREE.MeshStandardMaterial({
        color: 0x34423b,
        roughness: 0.56,
        metalness: 0.42,
      })
    );

    this.destructibleAssets.set('trash_bin', { geometry: binGeo, material: binMat });
    return this.createInstanced('CityTrashBins', binGeo, binMat, items, false, true);
  }

  /**
   * 4C. Ring Highway Concrete Jersey Barriers (length 4.0m, height 0.95m). 1 Draw Call.
   */
  private buildHighwayBarriers(items: readonly PropTransform[]): void {
    if (items.length === 0) return;

    // Authentic beveled New Jersey concrete barrier cross-section extruded along local Z
    const shape = new THREE.Shape();
    shape.moveTo(-0.32, 0);
    shape.lineTo(0.32, 0);
    shape.lineTo(0.32, 0.14);
    shape.lineTo(0.16, 0.38);
    shape.lineTo(0.12, 0.94);
    shape.lineTo(-0.12, 0.94);
    shape.lineTo(-0.16, 0.38);
    shape.lineTo(-0.32, 0.14);
    shape.closePath();

    const extrude = new THREE.ExtrudeGeometry(shape, {
      depth: 4.0,
      bevelEnabled: false,
      steps: 1,
    });
    extrude.translate(0, 0, -2.0);
    const barrierGeo = this.trackGeometry(mergeParts([extrude]));

    const barrierMat = this.trackMaterial(
      new THREE.MeshStandardMaterial({
        color: 0xb6bbc0,
        roughness: 0.88,
        metalness: 0.04,
      })
    );

    this.createInstanced(
      'HighwayBarriers',
      barrierGeo,
      barrierMat,
      items,
      !this.isMobile,
      true
    );
  }

  /**
   * 4D. Classic Red Fire Hydrants (height ~0.86m). 1 Draw Call.
   */
  private buildFireHydrants(items: readonly PropTransform[]): THREE.InstancedMesh | null {
    if (items.length === 0) return null;

    const base = new THREE.CylinderGeometry(0.17, 0.2, 0.12, 8);
    base.translate(0, 0.06, 0);

    const barrel = new THREE.CylinderGeometry(0.13, 0.14, 0.56, 8);
    barrel.translate(0, 0.4, 0);

    const capRim = new THREE.CylinderGeometry(0.16, 0.16, 0.06, 8);
    capRim.translate(0, 0.7, 0);

    const dome = new THREE.CylinderGeometry(0.06, 0.13, 0.12, 8);
    dome.translate(0, 0.79, 0);

    const sideNozzles = new THREE.CylinderGeometry(0.055, 0.055, 0.38, 6);
    sideNozzles.rotateZ(Math.PI / 2);
    sideNozzles.translate(0, 0.52, 0);

    const frontNozzle = new THREE.CylinderGeometry(0.065, 0.065, 0.14, 6);
    frontNozzle.rotateX(Math.PI / 2);
    frontNozzle.translate(0, 0.48, 0.12);

    const hydrantGeo = this.trackGeometry(
      mergeParts([base, barrel, capRim, dome, sideNozzles, frontNozzle])
    );
    const hydrantMat = this.trackMaterial(
      new THREE.MeshStandardMaterial({
        color: 0xc22b2b,
        roughness: 0.42,
        metalness: 0.28,
      })
    );

    this.destructibleAssets.set('fire_hydrant', { geometry: hydrantGeo, material: hydrantMat });
    return this.createInstanced('CityFireHydrants', hydrantGeo, hydrantMat, items, false, true);
  }

  /**
   * 4E. Urban Street / Intersection Signs (height ~2.75m). 1 Draw Call.
   */
  private buildStreetSigns(items: readonly PropTransform[]): THREE.InstancedMesh | null {
    if (items.length === 0) return null;

    const post = new THREE.CylinderGeometry(0.036, 0.042, 2.5, 6);
    post.translate(0, 1.25, 0);

    // Octagonal street sign plate facing local +Z
    const plate = new THREE.CylinderGeometry(0.36, 0.36, 0.04, 8);
    plate.rotateX(Math.PI / 2);
    plate.rotateZ(Math.PI / 8);
    plate.translate(0, 2.42, 0.04);

    const signGeo = this.trackGeometry(mergeParts([post, plate]));
    const signMat = this.trackMaterial(
      new THREE.MeshStandardMaterial({
        color: 0xc93b36,
        roughness: 0.46,
        metalness: 0.34,
      })
    );

    this.destructibleAssets.set('street_sign', { geometry: signGeo, material: signMat });
    return this.createInstanced('CityStreetSigns', signGeo, signMat, items, false, false);
  }

  /**
   * Hook for Step 10 (Day/Night cycle): smoothly ramps streetlight emissive intensity.
   */
  public setStreetlightGlow(intensity: number): void {
    this.streetlightLampMaterial.emissiveIntensity = Math.max(0, intensity);
  }

  /**
   * Drives both HDR streetlight diffuser bulbs (catches UnrealBloomPass) and single-draw-call
   * additive road light pools smoothly with nightFactor (0 = day, 1 = night). Zero allocations.
   */
  public setNightLighting(nightFactor: number): void {
    const nf = Math.max(0, Math.min(1, nightFactor));
    // Push emissiveIntensity > 1.0 at night so lamps glow warmly through UnrealBloomPass
    this.streetlightLampMaterial.emissiveIntensity = 0.12 + nf * 3.6;

    if (this.streetlightPoolMaterial && this.streetlightLightPoolMesh) {
      const poolVisible = nf > 0.015;
      this.streetlightLightPoolMesh.visible = poolVisible;
      this.streetlightPoolMaterial.opacity = poolVisible ? nf * nf * 0.52 : 0;
    }
  }

  public dispose(): void {
    for (const geo of this.geometries) {
      geo.dispose();
    }
    for (const mat of this.materials) {
      mat.dispose();
    }
    for (const tex of this.textures) {
      tex.dispose();
    }
    this.geometries.length = 0;
    this.materials.length = 0;
    this.textures.length = 0;
    this.streetlightPoolMaterial = null;
    this.root.clear();
  }
}
