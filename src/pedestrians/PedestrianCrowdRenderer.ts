import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type {
  PedestrianAppearance,
  PedestrianReactionState,
  PedestrianState,
} from './PedestrianTypes';

/**
 * Step 24 + Step 25: High-Efficiency Articulated InstancedMesh Crowd Renderer.
 *
 * Renders the entire living city crowd (85-90 desktop / 42 mobile pedestrians) in
 * strictly 12 Draw Calls total (well under the <= 15 Draw Call budget):
 *  1) headMesh        (N)   - sculpted head + neck
 *  2) hairMesh        (N)   - hair volume / baseball cap silhouette
 *  3) torsoMesh       (N)   - tapered jacket/shirt torso
 *  4) pelvisMesh      (N)   - hips / waist
 *  5) upperArmMesh    (2*N) - left & right upper arms (shirt/jacket sleeve)
 *  6) forearmMesh     (2*N) - left & right forearms + hands (vertex-tinted cuff + skin)
 *  7) thighMesh       (2*N) - left & right thighs
 *  8) shinMesh        (2*N) - left & right calves + grounded sneakers/shoes (flush at y=0)
 *  9) backpackMesh    (N)   - optional backpack
 * 10) briefcaseMesh   (N)   - optional downtown leather briefcase
 * 11) phoneMesh       (N)   - optional smartphone (emissive screen glows at evening/night & filming)
 * 12) contactShadow   (N)   - soft radial ground contact shadow anchoring feet
 *
 * Strictly ZERO heap allocations inside updateAgentPose() / commitFrame().
 * instanceColor.needsUpdate is ONLY triggered on spawn/recycle!
 */

export interface PedestrianPoseInput {
  slotIndex: number;
  active: boolean;
  x: number;
  y: number;
  z: number;
  yaw: number;
  state: PedestrianState;
  gaitPhase: number; // continuous radians for smooth walk/jog stride
  idleTimer: number; // seconds for subtle head turns / breathing
  speedRatio: number; // 0..1 normalized speed for smooth stride amplitude
  appearance: PedestrianAppearance;
  // Step 25 reactive animation fields (optional for backwards compatibility)
  reactionState?: PedestrianReactionState;
  reactionTimer?: number;
  reactionDuration?: number;
  reactionThreatX?: number;
  reactionThreatZ?: number;
  dodgeSide?: number;
  panicCoverHead?: boolean;
  isGawkFilming?: boolean;
  knockAirborne?: boolean;
  knockLieSide?: number;
  bodyPitch?: number;
  bodyRoll?: number;
  bodyHeightOffset?: number;
}

export interface PedestrianCrowdRendererOptions {
  maxAgents: number;
  isMobile: boolean;
  isSoftwareRenderer?: boolean;
}

// Reference anatomical constants (heightScale = 1.0 corresponds to 1.75m tall person)
const HIP_HEIGHT = 0.88;
const THIGH_LEN = 0.43;
const SHIN_LEN = 0.45;
const HIP_HALF_WIDTH = 0.105;
const SHOULDER_HEIGHT_OFFSET = 0.52; // above pelvis pivot
const SHOULDER_HALF_WIDTH = 0.215;
const UPPER_ARM_LEN = 0.285;
const FOREARM_LEN = 0.275;

function setVertexColor(geom: THREE.BufferGeometry, r: number, g: number, b: number): THREE.BufferGeometry {
  const count = geom.attributes.position.count;
  const colors = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    colors[i * 3] = r;
    colors[i * 3 + 1] = g;
    colors[i * 3 + 2] = b;
  }
  geom.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return geom;
}

function normalizeForMerge(raw: THREE.BufferGeometry): THREE.BufferGeometry {
  const g = raw.index ? raw.toNonIndexed() : raw.clone();
  if (!g.attributes.normal) {
    g.computeVertexNormals();
  }
  // Remove UV so mergeGeometries never fails on mismatched optional attributes
  if (g.attributes.uv) {
    g.deleteAttribute('uv');
  }
  return g;
}

/**
 * Builds sculpted head + neck cylinder centered near head pivot (y=0 at neck base).
 */
function buildHeadGeometry(): THREE.BufferGeometry {
  const neck = normalizeForMerge(new THREE.CylinderGeometry(0.052, 0.058, 0.085, 8));
  neck.translate(0, 0.04, 0);

  const cranium = normalizeForMerge(new THREE.SphereGeometry(0.112, 10, 8));
  cranium.scale(0.92, 1.08, 0.98);
  cranium.translate(0, 0.165, 0.006);

  const merged = mergeGeometries([neck, cranium], false);
  neck.dispose();
  cranium.dispose();
  if (!merged) throw new Error('Failed to merge pedestrian head geometry');
  return merged;
}

/**
 * Builds rounded hair cap with subtle forward visor suggestion (scaled per hairstyle).
 */
function buildHairGeometry(): THREE.BufferGeometry {
  const crown = normalizeForMerge(
    new THREE.SphereGeometry(0.118, 10, 7, 0, Math.PI * 2, 0, Math.PI * 0.62)
  );
  crown.scale(0.95, 1.06, 1.02);
  crown.translate(0, 0.174, 0.002);

  const back = normalizeForMerge(new THREE.BoxGeometry(0.185, 0.095, 0.09));
  back.translate(0, 0.145, -0.068);

  const merged = mergeGeometries([crown, back], false);
  crown.dispose();
  back.dispose();
  if (!merged) throw new Error('Failed to merge pedestrian hair geometry');
  return merged;
}

/**
 * Builds tapered anatomical jacket/shirt torso with origin at pelvis/waist bottom (y=0 -> y=0.52).
 */
function buildTorsoGeometry(): THREE.BufferGeometry {
  const chest = normalizeForMerge(new THREE.CylinderGeometry(0.185, 0.148, 0.46, 10));
  chest.scale(1.12, 1.0, 0.68);
  chest.translate(0, 0.27, 0);

  const shoulders = normalizeForMerge(new THREE.CapsuleGeometry(0.088, 0.28, 4, 8));
  shoulders.rotateZ(Math.PI * 0.5);
  shoulders.scale(1.0, 0.85, 0.85);
  shoulders.translate(0, 0.47, 0);

  const merged = mergeGeometries([chest, shoulders], false);
  chest.dispose();
  shoulders.dispose();
  if (!merged) throw new Error('Failed to merge pedestrian torso geometry');
  return merged;
}

/**
 * Builds rounded hips/pelvis centered at y=0.
 */
function buildPelvisGeometry(): THREE.BufferGeometry {
  const hips = normalizeForMerge(new THREE.CylinderGeometry(0.148, 0.142, 0.17, 10));
  hips.scale(1.1, 1.0, 0.72);
  return hips;
}

/**
 * Builds upper arm hanging from shoulder pivot (y=0) down to elbow (y=-UPPER_ARM_LEN).
 */
function buildUpperArmGeometry(): THREE.BufferGeometry {
  const arm = new THREE.CapsuleGeometry(0.052, UPPER_ARM_LEN - 0.08, 4, 7);
  arm.translate(0, -UPPER_ARM_LEN * 0.5, 0);
  return arm;
}

/**
 * Builds forearm + rounded hand hanging from elbow pivot (y=0) down to fingertips (y=-FOREARM_LEN).
 * Vertex colors differentiate a soft sleeve cuff (upper) from skin tone (lower forearm + hand).
 */
function buildForearmGeometry(): THREE.BufferGeometry {
  const cuff = setVertexColor(
    normalizeForMerge(new THREE.CylinderGeometry(0.048, 0.044, 0.11, 7)),
    0.72,
    0.74,
    0.76
  );
  cuff.translate(0, -0.055, 0);

  const wrist = setVertexColor(
    normalizeForMerge(new THREE.CylinderGeometry(0.041, 0.036, 0.11, 7)),
    1.0,
    1.0,
    1.0
  );
  wrist.translate(0, -0.155, 0);

  const hand = setVertexColor(
    normalizeForMerge(new THREE.SphereGeometry(0.042, 7, 6)),
    1.0,
    1.0,
    1.0
  );
  hand.scale(0.85, 1.15, 0.95);
  hand.translate(0, -0.24, 0.008);

  const merged = mergeGeometries([cuff, wrist, hand], false);
  cuff.dispose();
  wrist.dispose();
  hand.dispose();
  if (!merged) throw new Error('Failed to merge pedestrian forearm geometry');
  return merged;
}

/**
 * Builds thigh hanging from hip pivot (y=0) down to knee (y=-THIGH_LEN).
 */
function buildThighGeometry(): THREE.BufferGeometry {
  const thigh = new THREE.CapsuleGeometry(0.072, THIGH_LEN - 0.11, 4, 8);
  thigh.translate(0, -THIGH_LEN * 0.5, 0);
  return thigh;
}

/**
 * Builds calf + sneaker/shoe hanging from knee pivot (y=0) down to sole flush at y=-SHIN_LEN!
 * Upper trouser uses (1,1,1) * legColor; shoe uses darker shade so footwear stands out cleanly.
 */
function buildShinWithShoeGeometry(): THREE.BufferGeometry {
  const calfLen = SHIN_LEN - 0.095;
  const calf = setVertexColor(
    normalizeForMerge(new THREE.CylinderGeometry(0.062, 0.048, calfLen, 8)),
    1.0,
    1.0,
    1.0
  );
  calf.translate(0, -calfLen * 0.5, 0);

  // Shoe upper (slightly forward along +Z)
  const shoeUpper = setVertexColor(
    normalizeForMerge(new THREE.BoxGeometry(0.095, 0.072, 0.21)),
    0.42,
    0.41,
    0.4
  );
  shoeUpper.translate(0, -SHIN_LEN + 0.06, 0.045);

  // Crisp rubber sole flush at y = -SHIN_LEN
  const shoeSole = setVertexColor(
    normalizeForMerge(new THREE.BoxGeometry(0.102, 0.026, 0.224)),
    0.72,
    0.71,
    0.69
  );
  shoeSole.translate(0, -SHIN_LEN + 0.013, 0.045);

  const merged = mergeGeometries([calf, shoeUpper, shoeSole], false);
  calf.dispose();
  shoeUpper.dispose();
  shoeSole.dispose();
  if (!merged) throw new Error('Failed to merge pedestrian shin geometry');
  return merged;
}

/**
 * Builds compact urban commuter backpack mounted behind upper torso.
 */
function buildBackpackGeometry(): THREE.BufferGeometry {
  const mainPack = normalizeForMerge(new THREE.BoxGeometry(0.28, 0.36, 0.14));
  mainPack.translate(0, 0, -0.07);

  const pocket = normalizeForMerge(new THREE.BoxGeometry(0.22, 0.16, 0.06));
  pocket.translate(0, -0.07, -0.15);

  const merged = mergeGeometries([mainPack, pocket], false);
  mainPack.dispose();
  pocket.dispose();
  if (!merged) throw new Error('Failed to merge pedestrian backpack geometry');
  return merged;
}

/**
 * Builds structured leather briefcase hanging down from handle pivot (y=0).
 */
function buildBriefcaseGeometry(): THREE.BufferGeometry {
  const body = normalizeForMerge(new THREE.BoxGeometry(0.09, 0.27, 0.38));
  body.translate(0, -0.19, 0);

  const handle = normalizeForMerge(new THREE.BoxGeometry(0.03, 0.055, 0.12));
  handle.translate(0, -0.03, 0);

  const merged = mergeGeometries([body, handle], false);
  body.dispose();
  handle.dispose();
  if (!merged) throw new Error('Failed to merge pedestrian briefcase geometry');
  return merged;
}

/**
 * Builds slim smartphone mesh centered at hand grip.
 */
function buildPhoneGeometry(): THREE.BufferGeometry {
  return new THREE.BoxGeometry(0.072, 0.135, 0.012);
}

/**
 * Procedural soft radial contact shadow texture anchoring pedestrian shoes to the ground.
 */
function createContactShadowTexture(): THREE.CanvasTexture {
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const grad = ctx.createRadialGradient(size * 0.5, size * 0.5, 2, size * 0.5, size * 0.5, size * 0.48);
    grad.addColorStop(0, 'rgba(10, 12, 16, 0.48)');
    grad.addColorStop(0.52, 'rgba(10, 12, 16, 0.22)');
    grad.addColorStop(1, 'rgba(10, 12, 16, 0.0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

export class PedestrianCrowdRenderer {
  public readonly group = new THREE.Group();
  public readonly maxAgents: number;
  public readonly drawCallCount = 12;

  private readonly isMobile: boolean;
  private readonly nearLodSq: number;
  private readonly midLodSq: number;

  // 12 InstancedMeshes (strictly <= 15 Draw Calls for entire crowd!)
  private readonly headMesh: THREE.InstancedMesh;
  private readonly hairMesh: THREE.InstancedMesh;
  private readonly torsoMesh: THREE.InstancedMesh;
  private readonly pelvisMesh: THREE.InstancedMesh;
  private readonly upperArmMesh: THREE.InstancedMesh; // 2*N
  private readonly forearmMesh: THREE.InstancedMesh; // 2*N
  private readonly thighMesh: THREE.InstancedMesh; // 2*N
  private readonly shinMesh: THREE.InstancedMesh; // 2*N
  private readonly backpackMesh: THREE.InstancedMesh;
  private readonly briefcaseMesh: THREE.InstancedMesh;
  private readonly phoneMesh: THREE.InstancedMesh;
  private readonly contactShadowMesh: THREE.InstancedMesh;

  private readonly phoneMat: THREE.MeshStandardMaterial;
  private readonly shadowTex: THREE.CanvasTexture;
  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly materials: THREE.Material[] = [];

  // Dirty flags flushed once per frame in commitFrame()
  private matrixDirty = false;
  private colorDirty = false;
  private frameCounter = 0;
  private disposed = false;

  // Pre-allocated zero-GC math scratch objects
  private readonly hiddenMat = new THREE.Matrix4().makeScale(0, 0, 0);
  private readonly tmpMat = new THREE.Matrix4();
  private readonly tmpPos = new THREE.Vector3();
  private readonly tmpQuat = new THREE.Quaternion();
  private readonly tmpScale = new THREE.Vector3();
  private readonly tmpEuler = new THREE.Euler(0, 0, 0, 'YXZ');
  private readonly tmpColor = new THREE.Color();

  // Joint world position scratch vectors
  private readonly pelvisPos = new THREE.Vector3();
  private readonly jointPos = new THREE.Vector3();
  private readonly childPos = new THREE.Vector3();
  private readonly handPos = new THREE.Vector3();
  private readonly tmpOffset = new THREE.Vector3();
  private readonly rootQuat = new THREE.Quaternion();
  private readonly yawOnlyQuat = new THREE.Quaternion();
  private readonly limbQuat = new THREE.Quaternion();
  private readonly localQuat = new THREE.Quaternion();
  private readonly jointLocalQuat = new THREE.Quaternion();

  constructor(options: PedestrianCrowdRendererOptions) {
    this.maxAgents = Math.max(1, options.maxAgents);
    this.isMobile = options.isMobile;
    this.group.name = 'PedestrianCrowdRenderer';

    // Distance thresholds for 60Hz / 30Hz / 15Hz staggered FK updates
    const nearDist = options.isMobile ? 28 : 42;
    const midDist = options.isMobile ? 70 : 95;
    this.nearLodSq = nearDist * nearDist;
    this.midLodSq = midDist * midDist;

    const enableMainShadows = !options.isSoftwareRenderer;
    const enableLimbShadows = !options.isSoftwareRenderer && !options.isMobile;

    // Matte realistic fabric & skin PBR materials (roughness 0.80-0.86, metalness 0.04)
    const matteSkinMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.76,
      metalness: 0.02,
    });
    const matteHairMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.84,
      metalness: 0.04,
    });
    const matteFabricMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.84,
      metalness: 0.04,
    });
    const matteForearmMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      vertexColors: true,
      roughness: 0.78,
      metalness: 0.03,
    });
    const matteShinMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      vertexColors: true,
      roughness: 0.82,
      metalness: 0.05,
    });
    const matteAccessoryMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.74,
      metalness: 0.08,
    });
    this.phoneMat = new THREE.MeshStandardMaterial({
      color: 0x1b2029,
      emissive: new THREE.Color(0x98ccff),
      emissiveIntensity: 0.35,
      roughness: 0.25,
      metalness: 0.2,
    });

    this.shadowTex = createContactShadowTexture();
    const shadowMat = new THREE.MeshBasicMaterial({
      map: this.shadowTex,
      transparent: true,
      depthWrite: false,
      opacity: 0.75,
    });

    this.materials.push(
      matteSkinMat,
      matteHairMat,
      matteFabricMat,
      matteForearmMat,
      matteShinMat,
      matteAccessoryMat,
      this.phoneMat,
      shadowMat
    );

    const headGeo = buildHeadGeometry();
    const hairGeo = buildHairGeometry();
    const torsoGeo = buildTorsoGeometry();
    const pelvisGeo = buildPelvisGeometry();
    const upperArmGeo = buildUpperArmGeometry();
    const forearmGeo = buildForearmGeometry();
    const thighGeo = buildThighGeometry();
    const shinGeo = buildShinWithShoeGeometry();
    const backpackGeo = buildBackpackGeometry();
    const briefcaseGeo = buildBriefcaseGeometry();
    const phoneGeo = buildPhoneGeometry();
    const shadowGeo = new THREE.PlaneGeometry(0.76, 0.76);
    shadowGeo.rotateX(-Math.PI * 0.5);

    this.geometries.push(
      headGeo,
      hairGeo,
      torsoGeo,
      pelvisGeo,
      upperArmGeo,
      forearmGeo,
      thighGeo,
      shinGeo,
      backpackGeo,
      briefcaseGeo,
      phoneGeo,
      shadowGeo
    );

    const N = this.maxAgents;
    const makeMesh = (
      geo: THREE.BufferGeometry,
      mat: THREE.Material,
      count: number,
      name: string,
      castShadow: boolean,
      receiveShadow: boolean
    ): THREE.InstancedMesh => {
      const m = new THREE.InstancedMesh(geo, mat, count);
      m.name = name;
      m.frustumCulled = false; // dynamic world-space instances across the city
      m.castShadow = castShadow;
      m.receiveShadow = receiveShadow;
      m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      for (let i = 0; i < count; i++) {
        m.setMatrixAt(i, this.hiddenMat);
      }
      m.instanceMatrix.needsUpdate = true;
      this.group.add(m);
      return m;
    };

    this.headMesh = makeMesh(headGeo, matteSkinMat, N, 'Peds_Head', enableLimbShadows, true);
    this.hairMesh = makeMesh(hairGeo, matteHairMat, N, 'Peds_Hair', false, true);
    this.torsoMesh = makeMesh(torsoGeo, matteFabricMat, N, 'Peds_Torso', enableMainShadows, true);
    this.pelvisMesh = makeMesh(pelvisGeo, matteFabricMat, N, 'Peds_Pelvis', enableLimbShadows, true);
    this.upperArmMesh = makeMesh(upperArmGeo, matteFabricMat, N * 2, 'Peds_UpperArm', enableLimbShadows, true);
    this.forearmMesh = makeMesh(forearmGeo, matteForearmMat, N * 2, 'Peds_Forearm', false, true);
    this.thighMesh = makeMesh(thighGeo, matteFabricMat, N * 2, 'Peds_Thigh', enableLimbShadows, true);
    this.shinMesh = makeMesh(shinGeo, matteShinMat, N * 2, 'Peds_Shin', enableLimbShadows, true);
    this.backpackMesh = makeMesh(backpackGeo, matteAccessoryMat, N, 'Peds_Backpack', false, true);
    this.briefcaseMesh = makeMesh(briefcaseGeo, matteAccessoryMat, N, 'Peds_Briefcase', false, true);
    this.phoneMesh = makeMesh(phoneGeo, this.phoneMat, N, 'Peds_Phone', false, false);
    this.contactShadowMesh = makeMesh(shadowGeo, shadowMat, N, 'Peds_ContactShadow', false, false);
    this.contactShadowMesh.renderOrder = 2;

    // Pre-initialize instanceColor buffers once (neutral white) so GPU attributes exist cleanly
    const white = new THREE.Color(0xffffff);
    for (let i = 0; i < N; i++) {
      this.headMesh.setColorAt(i, white);
      this.hairMesh.setColorAt(i, white);
      this.torsoMesh.setColorAt(i, white);
      this.pelvisMesh.setColorAt(i, white);
      this.backpackMesh.setColorAt(i, white);
      this.briefcaseMesh.setColorAt(i, white);
      this.upperArmMesh.setColorAt(i * 2, white);
      this.upperArmMesh.setColorAt(i * 2 + 1, white);
      this.forearmMesh.setColorAt(i * 2, white);
      this.forearmMesh.setColorAt(i * 2 + 1, white);
      this.thighMesh.setColorAt(i * 2, white);
      this.thighMesh.setColorAt(i * 2 + 1, white);
      this.shinMesh.setColorAt(i * 2, white);
      this.shinMesh.setColorAt(i * 2 + 1, white);
    }
    this.flushColorUpdates();
  }

  /**
   * Applies district clothing, skin, hair, and accessory colors ONLY on spawn/recycle!
   * Never called inside the per-frame gait loop.
   */
  public applyAppearance(slotIndex: number, app: PedestrianAppearance): void {
    if (slotIndex < 0 || slotIndex >= this.maxAgents) return;

    this.tmpColor.setHex(app.skinColor);
    this.headMesh.setColorAt(slotIndex, this.tmpColor);
    this.forearmMesh.setColorAt(slotIndex * 2, this.tmpColor);
    this.forearmMesh.setColorAt(slotIndex * 2 + 1, this.tmpColor);

    this.tmpColor.setHex(app.hairColor);
    this.hairMesh.setColorAt(slotIndex, this.tmpColor);

    this.tmpColor.setHex(app.torsoColor);
    this.torsoMesh.setColorAt(slotIndex, this.tmpColor);
    this.upperArmMesh.setColorAt(slotIndex * 2, this.tmpColor);
    this.upperArmMesh.setColorAt(slotIndex * 2 + 1, this.tmpColor);

    this.tmpColor.setHex(app.legColor);
    this.pelvisMesh.setColorAt(slotIndex, this.tmpColor);
    this.thighMesh.setColorAt(slotIndex * 2, this.tmpColor);
    this.thighMesh.setColorAt(slotIndex * 2 + 1, this.tmpColor);
    this.shinMesh.setColorAt(slotIndex * 2, this.tmpColor);
    this.shinMesh.setColorAt(slotIndex * 2 + 1, this.tmpColor);

    this.tmpColor.setHex(app.accessoryColor);
    this.backpackMesh.setColorAt(slotIndex, this.tmpColor);
    this.briefcaseMesh.setColorAt(slotIndex, this.tmpColor);

    this.colorDirty = true;
  }

  /**
   * Scales smartphone emissive glow smoothly for evening/night realism.
   */
  public setPhoneGlow(glowFactor: number): void {
    const g = glowFactor <= 0 ? 0 : glowFactor >= 1 ? 1 : glowFactor;
    this.phoneMat.emissiveIntensity = 0.25 + g * 1.45;
  }

  public setVisible(visible: boolean): void {
    this.group.visible = visible;
  }

  /**
   * Hides an inactive / despawned pedestrian slot cleanly with zero allocations.
   */
  public hideSlot(slotIndex: number): void {
    if (slotIndex < 0 || slotIndex >= this.maxAgents) return;
    this.headMesh.setMatrixAt(slotIndex, this.hiddenMat);
    this.hairMesh.setMatrixAt(slotIndex, this.hiddenMat);
    this.torsoMesh.setMatrixAt(slotIndex, this.hiddenMat);
    this.pelvisMesh.setMatrixAt(slotIndex, this.hiddenMat);
    this.backpackMesh.setMatrixAt(slotIndex, this.hiddenMat);
    this.briefcaseMesh.setMatrixAt(slotIndex, this.hiddenMat);
    this.phoneMesh.setMatrixAt(slotIndex, this.hiddenMat);
    this.contactShadowMesh.setMatrixAt(slotIndex, this.hiddenMat);

    const p0 = slotIndex * 2;
    const p1 = p0 + 1;
    this.upperArmMesh.setMatrixAt(p0, this.hiddenMat);
    this.upperArmMesh.setMatrixAt(p1, this.hiddenMat);
    this.forearmMesh.setMatrixAt(p0, this.hiddenMat);
    this.forearmMesh.setMatrixAt(p1, this.hiddenMat);
    this.thighMesh.setMatrixAt(p0, this.hiddenMat);
    this.thighMesh.setMatrixAt(p1, this.hiddenMat);
    this.shinMesh.setMatrixAt(p0, this.hiddenMat);
    this.shinMesh.setMatrixAt(p1, this.hiddenMat);
    this.matrixDirty = true;
  }

  /**
   * Decides whether a slot should evaluate full FK on this frame based on camera distance LOD:
   * - Active reaction within < 55m: full 60 Hz override (snappy dives, panic & falls!)
   * - < 42m (desktop) / < 28m (mobile): 60 Hz
   * - 42..95m / 28..70m: 30 Hz staggered
   * - > 95m / > 70m: 15 Hz staggered
   */
  public shouldUpdatePoseThisFrame(
    slotIndex: number,
    distSqToCamera: number,
    isActiveReaction = false
  ): boolean {
    if (isActiveReaction && distSqToCamera <= 3025) return true; // 55m^2
    if (distSqToCamera <= this.nearLodSq) return true;
    if (distSqToCamera <= this.midLodSq) {
      return (slotIndex & 1) === (this.frameCounter & 1);
    }
    return (slotIndex & 3) === (this.frameCounter & 3);
  }

  /**
   * Evaluates full articulated Forward Kinematics for a single pedestrian slot (0 GC).
   * Supports both Step 24 peaceful locomotion and all 8 Step 25 reactive survival states
   * via hierarchical rootQuat * localJointQuat transforms so diving/falling skeletons stay cohesive.
   */
  public updateAgentPose(pose: PedestrianPoseInput): void {
    const idx = pose.slotIndex;
    if (!pose.active) {
      this.hideSlot(idx);
      return;
    }

    const app = pose.appearance;
    const hScale = app.heightScale;
    const sScale = app.shoulderScale;
    const bScale = app.torsoBulkScale;
    const phase = pose.gaitPhase;
    const idleT = pose.idleTimer;
    const state = pose.state;
    const spd = pose.speedRatio;

    const reaction = pose.reactionState ?? 'NONE';
    const rTimer = pose.reactionTimer ?? 0;
    const rDur = Math.max(0.2, pose.reactionDuration ?? 1);
    const rProg = rTimer / rDur < 0 ? 0 : rTimer / rDur > 1 ? 1 : rTimer / rDur;
    const bodyPitch = pose.bodyPitch ?? 0;
    const bodyRoll = pose.bodyRoll ?? 0;
    const bodyHeightOffset = pose.bodyHeightOffset ?? 0;

    const isReactive = reaction !== 'NONE';
    const isSitting = !isReactive && state === 'SITTING_BENCH';
    const isJogging = !isReactive && state === 'JOGGING';
    const isPhoneIdle = !isReactive && state === 'IDLE_PHONE';
    const isMoving =
      !isReactive &&
      (state === 'WALKING' || state === 'JOGGING' || state === 'CROSSING_STREET');

    // -----------------------------------------------------------------------
    // 1. PROCEDURAL JOINT ANGLES BY FSM / REACTION STATE
    // -----------------------------------------------------------------------
    let bobY = 0;
    let torsoPitch = 0; // + leans forward, - leans back
    let torsoTwist = 0;
    let headPitch = 0; // + looks down, - looks up
    let headYaw = 0;

    let leftThighPitch = 0;
    let rightThighPitch = 0;
    let leftThighRoll = 0;
    let rightThighRoll = 0;
    let leftKneeBend = 0.04;
    let rightKneeBend = 0.04;

    let leftUpperArmPitch = 0;
    let rightUpperArmPitch = 0;
    let leftElbowBend = 0.14;
    let rightElbowBend = 0.14;
    let leftArmRoll = 0.05; // slight natural outward clearance
    let rightArmRoll = -0.05;

    let showPhoneInHand = false;
    let isFilmingPhone = false;
    let hideBriefcase = isSitting;
    let hipY = HIP_HEIGHT * hScale;
    let shadowGroundY = pose.y + 0.026;
    let shadowScale = 0.85 + hScale * 0.12;

    if (isReactive) {
      if (reaction === 'DODGE_DIVE') {
        // Athletic sideways dive & tuck-roll away from oncoming vehicle
        const side = pose.dodgeSide ?? 1;
        hideBriefcase = true;
        if (rProg < 0.58) {
          // Airborne extension phase
          const a = rProg / 0.58;
          hipY = (HIP_HEIGHT * (1 - a * 0.34)) * hScale + bodyHeightOffset;
          torsoPitch = 0.24;
          torsoTwist = side * 0.22;
          headPitch = -0.18;
          headYaw = -side * 0.35;
          leftUpperArmPitch = -1.65;
          rightUpperArmPitch = -1.45;
          leftElbowBend = 0.75;
          rightElbowBend = 0.85;
          leftArmRoll = 0.48;
          rightArmRoll = -0.48;
          leftThighPitch = 0.32;
          rightThighPitch = -0.25;
          leftKneeBend = 0.65;
          rightKneeBend = 0.82;
        } else {
          // Ground tuck-roll & spring recovery
          const b = (rProg - 0.58) / 0.42;
          const crouch = Math.sin(b * Math.PI);
          hipY = (HIP_HEIGHT * (0.58 + b * 0.32)) * hScale;
          torsoPitch = 0.42 * (1 - b * 0.5);
          headPitch = 0.25 * (1 - b);
          leftUpperArmPitch = -0.95 + b * 0.45;
          rightUpperArmPitch = -0.95 + b * 0.45;
          leftElbowBend = 1.35 - b * 0.4;
          rightElbowBend = 1.35 - b * 0.4;
          leftThighPitch = -0.85 * (1 - b * 0.4);
          rightThighPitch = -0.65 * (1 - b * 0.4);
          leftKneeBend = 1.45 * (1 - b * 0.45) + crouch * 0.2;
          rightKneeBend = 1.25 * (1 - b * 0.45) + crouch * 0.2;
        }
        shadowScale = 1.05;
      } else if (reaction === 'PANIC_FLEE') {
        // Urgent high-cadence sprint with forward lean, occasional head-shielding & glance back
        const s = Math.sin(phase);
        const c = Math.cos(phase);
        const strideAmp = 0.82 * Math.max(0.45, spd);
        bobY = Math.abs(s) * 0.085 * hScale - 0.03 * hScale;
        hipY = HIP_HEIGHT * hScale + bobY;
        torsoPitch = 0.26;
        torsoTwist = s * 0.18;

        // Occasional frightened glance over shoulder toward threat
        const glanceWave = Math.sin(rTimer * 1.45 + idx * 1.7);
        headYaw = glanceWave > 0.72 ? (glanceWave - 0.72) * 3.1 * ((idx & 1) ? 1 : -1) : -torsoTwist * 0.4;
        headPitch = -0.05;

        leftThighPitch = -s * strideAmp;
        rightThighPitch = s * strideAmp;
        leftKneeBend = Math.max(0.08, (c * 0.5 + 0.5) * 1.42 + (s < 0 ? 0.24 : 0.06));
        rightKneeBend = Math.max(0.08, (-c * 0.5 + 0.5) * 1.42 + (s > 0 ? 0.24 : 0.06));

        if (pose.panicCoverHead) {
          // Shielding head with both raised forearms while sprinting!
          leftUpperArmPitch = -2.35 + s * 0.12;
          rightUpperArmPitch = -2.35 - s * 0.12;
          leftElbowBend = 1.65;
          rightElbowBend = 1.65;
          leftArmRoll = 0.34;
          rightArmRoll = -0.34;
          hideBriefcase = true;
        } else {
          // Pumping sprint arms widely
          const armAmp = 1.05;
          leftUpperArmPitch = s * armAmp - 0.18;
          rightUpperArmPitch = -s * armAmp - 0.18;
          leftElbowBend = 1.55 + Math.max(0, -s) * 0.26;
          rightElbowBend = 1.55 + Math.max(0, s) * 0.26;
          leftArmRoll = 0.16;
          rightArmRoll = -0.16;
          if (app.hasBriefcase) {
            rightUpperArmPitch = -0.28 - s * 0.25;
            rightElbowBend = 0.45;
          }
        }
      } else if (reaction === 'STARTLE') {
        // Sudden shock flinch: torso recoils back, hands jerk up defensively in front of chest
        const shock = Math.sin(Math.min(1, rProg * 1.6) * Math.PI);
        hipY = HIP_HEIGHT * hScale - shock * 0.045 * hScale;
        torsoPitch = -0.14 * shock;
        headPitch = -0.12 * shock;
        headYaw = Math.sin(rTimer * 12) * 0.06 * shock;
        leftUpperArmPitch = -0.95 * shock - 0.15;
        rightUpperArmPitch = -1.05 * shock - 0.15;
        leftElbowBend = 1.45 * shock + 0.25;
        rightElbowBend = 1.45 * shock + 0.25;
        leftArmRoll = 0.28 * shock + 0.06;
        rightArmRoll = -0.28 * shock - 0.06;
        leftThighPitch = -0.16 * shock;
        rightThighPitch = 0.22 * shock;
        leftKneeBend = 0.24 * shock + 0.06;
        rightKneeBend = 0.18 * shock + 0.06;
      } else if (reaction === 'STUMBLE') {
        // Off-balance staggering steps with windmilling arms
        const s = Math.sin(phase * 1.25);
        const w = Math.sin(rProg * Math.PI);
        hipY = HIP_HEIGHT * hScale - w * 0.06 * hScale;
        torsoPitch = -0.18 * w;
        torsoTwist = s * 0.24;
        headPitch = 0.08;
        leftUpperArmPitch = -0.85 + s * 0.65;
        rightUpperArmPitch = -0.85 - s * 0.65;
        leftElbowBend = 0.55;
        rightElbowBend = 0.55;
        leftArmRoll = 0.68 * w + 0.14;
        rightArmRoll = -0.68 * w - 0.14;
        leftThighPitch = -s * 0.48;
        rightThighPitch = s * 0.48;
        leftKneeBend = 0.38 + Math.max(0, -s) * 0.35;
        rightKneeBend = 0.38 + Math.max(0, s) * 0.35;
      } else if (reaction === 'GAWK_CRASH') {
        // Safe sidewalk spectator watching crash — either filming vertically on phone or hand-on-head shock!
        bobY = Math.sin(rTimer * 2.0) * 0.006 * hScale;
        hipY = HIP_HEIGHT * hScale + bobY;
        torsoPitch = 0.04;
        headYaw = Math.sin(rTimer * 0.85 + idx) * 0.14;
        headPitch = -0.04;
        if (pose.isGawkFilming) {
          // Raising smartphone steadily at eye level to film the accident!
          rightUpperArmPitch = -1.28;
          rightElbowBend = 1.38;
          rightArmRoll = 0.22;
          leftUpperArmPitch = -1.08;
          leftElbowBend = 1.28;
          leftArmRoll = -0.18;
          headPitch = 0.05;
          showPhoneInHand = true;
          isFilmingPhone = true;
          hideBriefcase = true;
        } else {
          // Shocked spectator: one hand up near mouth/forehead, subtle head shake
          const gesture = Math.sin(rTimer * 1.8) * 0.08;
          leftUpperArmPitch = -1.55 + gesture;
          leftElbowBend = 1.72;
          leftArmRoll = 0.18;
          rightUpperArmPitch = app.hasBriefcase ? -0.04 : -0.35;
          rightElbowBend = app.hasBriefcase ? 0.08 : 0.72;
        }
      } else if (reaction === 'KNOCKED_DOWN') {
        // Analytical ballistic flight -> supine/side grounded sprawl at groundY + 0.14!
        hideBriefcase = true;
        showPhoneInHand = false;
        const airborne = pose.knockAirborne ?? false;
        const lieSide = pose.knockLieSide ?? 0;

        if (airborne) {
          // Wide ragdoll-style airborne flail
          const flail = Math.sin(rTimer * 11.0 + idx);
          hipY = 0.38 * hScale;
          torsoPitch = -0.18;
          headPitch = -0.22;
          leftUpperArmPitch = -1.75 + flail * 0.45;
          rightUpperArmPitch = -1.55 - flail * 0.45;
          leftElbowBend = 0.42;
          rightElbowBend = 0.55;
          leftArmRoll = 0.85;
          rightArmRoll = -0.85;
          leftThighPitch = -0.45 + flail * 0.32;
          rightThighPitch = 0.28 - flail * 0.25;
          leftThighRoll = 0.22;
          rightThighRoll = -0.22;
          leftKneeBend = 0.78;
          rightKneeBend = 0.52;
          shadowScale = 0.65;
        } else {
          // Resting flat on asphalt (pose.y is already ground.height + 0.14!)
          const breathe = Math.sin(rTimer * 2.2) * 0.025;
          hipY = 0.0;
          torsoPitch = breathe;
          headPitch = 0.12;
          headYaw = lieSide !== 0 ? lieSide * 0.35 : (idx & 1 ? 0.28 : -0.28);

          // Relaxed natural sprawled limbs
          leftUpperArmPitch = -0.65 + (idx & 1 ? -0.4 : 0.2);
          rightUpperArmPitch = -0.45 + (idx & 1 ? 0.15 : -0.35);
          leftElbowBend = 0.55;
          rightElbowBend = 0.68;
          leftArmRoll = 0.72;
          rightArmRoll = -0.68;

          leftThighPitch = -0.18;
          rightThighPitch = -0.06;
          leftThighRoll = 0.18;
          rightThighRoll = -0.15;
          leftKneeBend = 0.42 + (lieSide !== 0 ? 0.35 : 0);
          rightKneeBend = 0.18 + (lieSide !== 0 ? 0.25 : 0);

          shadowGroundY = pose.y - 0.112;
          shadowScale = 1.48;
        }
      } else if (reaction === 'GETTING_UP') {
        // Smooth 2-phase stand-up: Phase 1 (0..0.5) push off ground with hands & tuck knees; Phase 2 (0.5..1) rise upright
        hideBriefcase = true;
        if (rProg < 0.5) {
          const p = rProg / 0.5;
          hipY = (0.08 + p * 0.38) * hScale;
          torsoPitch = 0.45 * p;
          headPitch = 0.25 * (1 - p);
          leftUpperArmPitch = -1.15;
          rightUpperArmPitch = -1.15;
          leftElbowBend = 0.95 - p * 0.45;
          rightElbowBend = 0.95 - p * 0.45;
          leftArmRoll = 0.32;
          rightArmRoll = -0.32;
          leftThighPitch = -1.25 * p;
          rightThighPitch = -0.75 * p;
          leftKneeBend = 1.65 * p;
          rightKneeBend = 1.25 * p;
        } else {
          const p = (rProg - 0.5) / 0.5;
          const ease = 1 - (1 - p) * (1 - p);
          hipY = (0.46 + ease * (HIP_HEIGHT - 0.46)) * hScale;
          torsoPitch = 0.45 * (1 - ease);
          headPitch = 0.15 * (1 - ease);
          leftUpperArmPitch = -0.95 * (1 - ease);
          rightUpperArmPitch = -0.95 * (1 - ease);
          leftElbowBend = 0.55 * (1 - ease) + 0.18;
          rightElbowBend = 0.55 * (1 - ease) + 0.18;
          leftThighPitch = -1.25 * (1 - ease);
          rightThighPitch = -0.75 * (1 - ease);
          leftKneeBend = 1.65 * (1 - ease) + 0.06;
          rightKneeBend = 1.25 * (1 - ease) + 0.06;
        }
        shadowScale = 1.15 - rProg * 0.2;
      } else {
        // RECOVER_BREATH: bent slightly forward catching breath with hands near knees
        const heave = Math.sin(rTimer * 4.8);
        hipY = HIP_HEIGHT * hScale - 0.055 * hScale;
        torsoPitch = 0.36 + heave * 0.045;
        headPitch = 0.22 - heave * 0.03;
        headYaw = Math.sin(rTimer * 1.1) * 0.18;
        leftUpperArmPitch = -0.52;
        rightUpperArmPitch = -0.52;
        leftElbowBend = 0.35;
        rightElbowBend = 0.35;
        leftArmRoll = 0.08;
        rightArmRoll = -0.08;
        leftThighPitch = -0.18;
        rightThighPitch = -0.12;
        leftKneeBend = 0.28;
        rightKneeBend = 0.24;
      }
    } else if (isSitting) {
      // Seated naturally on bench slats (thighs forward, shins vertical, subtle breathing)
      hipY = 0.48;
      shadowScale = 0.92;
      torsoPitch = 0.06 + Math.sin(idleT * 1.6) * 0.015;
      leftThighPitch = -1.46;
      rightThighPitch = -1.42;
      leftKneeBend = 1.52;
      rightKneeBend = 1.48;
      headYaw = Math.sin(idleT * 0.45) * 0.24;
      if (app.hasPhone) {
        rightUpperArmPitch = -0.34;
        rightElbowBend = 1.25;
        leftUpperArmPitch = -0.22;
        leftElbowBend = 0.65;
        headPitch = 0.26;
        showPhoneInHand = true;
      } else {
        leftUpperArmPitch = -0.28;
        rightUpperArmPitch = -0.28;
        leftElbowBend = 0.72;
        rightElbowBend = 0.72;
        headPitch = 0.04;
      }
    } else if (isMoving) {
      const strideAmp = isJogging ? 0.64 : 0.44 * Math.max(0.35, spd);
      const armAmp = isJogging ? 0.82 : 0.42 * Math.max(0.35, spd);
      const s = Math.sin(phase);
      const c = Math.cos(phase);

      // Double-frequency vertical bounce (zero-mean grounded so feet never hover!)
      bobY = isJogging
        ? Math.abs(s) * 0.065 * hScale - 0.025 * hScale
        : Math.abs(s) * 0.028 * hScale - 0.012 * hScale;
      hipY = HIP_HEIGHT * hScale + bobY;

      torsoPitch = isJogging ? 0.14 : 0.045 * spd;
      torsoTwist = s * (isJogging ? 0.14 : 0.075);

      // Alternating stride: negative pitch swings leg forward (+Z)
      leftThighPitch = -s * strideAmp;
      rightThighPitch = s * strideAmp;

      // Natural knee flexion during swing-through phase (always >= 0.04)
      leftKneeBend = Math.max(0.05, (c * 0.5 + 0.5) * (isJogging ? 1.15 : 0.62) + (s < 0 ? 0.18 : 0.04));
      rightKneeBend = Math.max(0.05, (-c * 0.5 + 0.5) * (isJogging ? 1.15 : 0.62) + (s > 0 ? 0.18 : 0.04));

      // Counter-swing arms opposite to legs
      leftUpperArmPitch = s * armAmp;
      rightUpperArmPitch = -s * armAmp;
      leftElbowBend = isJogging ? 1.32 + Math.max(0, -s) * 0.28 : 0.22 + Math.max(0, -s) * 0.22;
      rightElbowBend = isJogging ? 1.32 + Math.max(0, s) * 0.28 : 0.22 + Math.max(0, s) * 0.22;

      // Carrying briefcase steadies the right arm naturally
      if (app.hasBriefcase) {
        rightUpperArmPitch = -s * 0.14;
        rightElbowBend = 0.08;
        rightArmRoll = -0.09;
      }

      headYaw = -torsoTwist * 0.55;
      headPitch = isJogging ? 0.06 : 0.02;
    } else if (isPhoneIdle) {
      // Standing while checking smartphone with gentle glance & subtle weight shift
      bobY = Math.sin(idleT * 1.9) * 0.005 * hScale;
      hipY = HIP_HEIGHT * hScale + bobY;
      torsoPitch = 0.06;
      headPitch = 0.34 + Math.sin(idleT * 1.1) * 0.03;
      headYaw = Math.sin(idleT * 0.6) * 0.08;
      rightUpperArmPitch = -0.44;
      rightElbowBend = 1.48;
      rightArmRoll = 0.16;
      leftUpperArmPitch = -0.14;
      leftElbowBend = 0.38;
      showPhoneInHand = true;
    } else if (state === 'WAITING_CROSSWALK') {
      // Impatiently glancing left/right at oncoming cars while waiting for green!
      bobY = Math.sin(idleT * 2.1) * 0.005 * hScale;
      hipY = HIP_HEIGHT * hScale + bobY;
      headYaw = Math.sin(idleT * 1.15) * 0.42;
      headPitch = 0.03;
      leftUpperArmPitch = -0.05;
      rightUpperArmPitch = app.hasBriefcase ? -0.02 : -0.05;
      leftElbowBend = 0.18;
      rightElbowBend = app.hasBriefcase ? 0.08 : 0.18;
      if (app.hasPhone && Math.sin(idleT * 0.35) > 0.35) {
        rightUpperArmPitch = -0.38;
        rightElbowBend = 1.38;
        headPitch = 0.24;
        showPhoneInHand = true;
      }
    } else if (state === 'IDLE_LOOK_VIEW') {
      // Scenic pause on pier / promenade / park pond looking slowly across horizon
      bobY = Math.sin(idleT * 1.5) * 0.005 * hScale;
      hipY = HIP_HEIGHT * hScale + bobY;
      torsoPitch = 0.05;
      headYaw = Math.sin(idleT * 0.42) * 0.46;
      headPitch = -0.04 + Math.sin(idleT * 0.28) * 0.04;
      leftUpperArmPitch = -0.12;
      rightUpperArmPitch = -0.12;
      leftElbowBend = 0.34;
      rightElbowBend = 0.34;
    } else {
      // IDLE_CHAT: expressive casual hand gesture & head nod
      bobY = Math.sin(idleT * 2.0) * 0.006 * hScale;
      hipY = HIP_HEIGHT * hScale + bobY;
      torsoTwist = Math.sin(idleT * 0.9) * 0.08;
      headYaw = Math.sin(idleT * 1.3) * 0.18;
      headPitch = Math.sin(idleT * 2.4) * 0.08;
      leftUpperArmPitch = -0.22 - Math.max(0, Math.sin(idleT * 2.2)) * 0.22;
      leftElbowBend = 0.65 + Math.sin(idleT * 2.2) * 0.28;
      rightUpperArmPitch = app.hasBriefcase ? -0.04 : -0.18 - Math.max(0, Math.cos(idleT * 1.9)) * 0.2;
      rightElbowBend = app.hasBriefcase ? 0.08 : 0.55 + Math.cos(idleT * 1.9) * 0.24;
    }

    // -----------------------------------------------------------------------
    // 2. ROOT & PELVIS WORLD POSE (hierarchical rootQuat supports full body pitch/roll!)
    // -----------------------------------------------------------------------
    this.pelvisPos.set(pose.x, pose.y + hipY, pose.z);
    this.tmpEuler.set(0, pose.yaw, 0);
    this.yawOnlyQuat.setFromEuler(this.tmpEuler);

    if (bodyPitch !== 0 || bodyRoll !== 0) {
      this.tmpEuler.set(bodyPitch, pose.yaw, bodyRoll);
      this.rootQuat.setFromEuler(this.tmpEuler);
    } else {
      this.rootQuat.copy(this.yawOnlyQuat);
    }

    // Pelvis matrix
    this.tmpScale.set(bScale * hScale, hScale, bScale * hScale);
    this.tmpMat.compose(this.pelvisPos, this.rootQuat, this.tmpScale);
    this.pelvisMesh.setMatrixAt(idx, this.tmpMat);

    // Contact shadow disc grounded flat on pavement
    this.tmpPos.set(pose.x, shadowGroundY, pose.z);
    this.tmpScale.set(shadowScale, 1, shadowScale);
    this.tmpMat.compose(this.tmpPos, this.yawOnlyQuat, this.tmpScale);
    this.contactShadowMesh.setMatrixAt(idx, this.tmpMat);

    // -----------------------------------------------------------------------
    // 3. TORSO, HEAD, HAIR, BACKPACK (composed relative to rootQuat)
    // -----------------------------------------------------------------------
    this.tmpEuler.set(torsoPitch, torsoTwist, 0);
    this.jointLocalQuat.setFromEuler(this.tmpEuler);
    this.limbQuat.copy(this.rootQuat).multiply(this.jointLocalQuat);

    this.tmpScale.set(sScale * bScale * hScale, hScale, bScale * hScale);
    this.tmpMat.compose(this.pelvisPos, this.limbQuat, this.tmpScale);
    this.torsoMesh.setMatrixAt(idx, this.tmpMat);

    // Neck base sits at top of torso along torso up-axis
    this.tmpOffset.set(0, SHOULDER_HEIGHT_OFFSET * hScale, 0).applyQuaternion(this.limbQuat);
    this.jointPos.copy(this.pelvisPos).add(this.tmpOffset);

    this.tmpEuler.set(torsoPitch * 0.4 + headPitch, torsoTwist * 0.5 + headYaw, 0);
    this.jointLocalQuat.setFromEuler(this.tmpEuler);
    this.localQuat.copy(this.rootQuat).multiply(this.jointLocalQuat);
    this.tmpScale.set(hScale, hScale, hScale);
    this.tmpMat.compose(this.jointPos, this.localQuat, this.tmpScale);
    this.headMesh.setMatrixAt(idx, this.tmpMat);

    // Hair / Cap sculpted variation
    if (app.hairStyle === 'bald') {
      this.hairMesh.setMatrixAt(idx, this.hiddenMat);
    } else {
      let hx = 1.0;
      let hy = 1.0;
      let hz = 1.0;
      if (app.hairStyle === 'bob') {
        hx = 1.06;
        hy = 1.18;
        hz = 1.1;
      } else if (app.hairStyle === 'bun') {
        hx = 0.98;
        hy = 1.24;
        hz = 1.14;
      } else if (app.hairStyle === 'cap') {
        hx = 1.06;
        hy = 0.92;
        hz = 1.32;
      }
      this.tmpScale.set(hx * hScale, hy * hScale, hz * hScale);
      this.tmpMat.compose(this.jointPos, this.localQuat, this.tmpScale);
      this.hairMesh.setMatrixAt(idx, this.tmpMat);
    }

    // Optional Backpack on upper back
    if (app.hasBackpack) {
      this.tmpOffset.set(0, 0.31 * hScale, -0.14 * bScale * hScale).applyQuaternion(this.limbQuat);
      this.childPos.copy(this.pelvisPos).add(this.tmpOffset);
      this.tmpScale.set(hScale, hScale, hScale);
      this.tmpMat.compose(this.childPos, this.limbQuat, this.tmpScale);
      this.backpackMesh.setMatrixAt(idx, this.tmpMat);
    } else {
      this.backpackMesh.setMatrixAt(idx, this.hiddenMat);
    }

    // -----------------------------------------------------------------------
    // 4. LEFT & RIGHT ARMS (UpperArm -> Forearm + Briefcase + Phone)
    // -----------------------------------------------------------------------
    const armSlotL = idx * 2;
    const armSlotR = armSlotL + 1;
    const shX = SHOULDER_HALF_WIDTH * sScale * hScale;
    const shY = 0.465 * hScale;
    const uArmLen = UPPER_ARM_LEN * hScale;
    const fArmLen = FOREARM_LEN * hScale;

    // --- LEFT ARM (+local X) ---
    this.tmpOffset.set(shX, shY, 0).applyQuaternion(this.limbQuat);
    this.jointPos.copy(this.pelvisPos).add(this.tmpOffset);
    this.tmpEuler.set(leftUpperArmPitch, torsoTwist, leftArmRoll);
    this.jointLocalQuat.setFromEuler(this.tmpEuler);
    this.localQuat.copy(this.rootQuat).multiply(this.jointLocalQuat);
    this.tmpScale.set(bScale * hScale, hScale, bScale * hScale);
    this.tmpMat.compose(this.jointPos, this.localQuat, this.tmpScale);
    this.upperArmMesh.setMatrixAt(armSlotL, this.tmpMat);

    // Left elbow position -> forearm
    this.tmpOffset.set(0, -uArmLen, 0).applyQuaternion(this.localQuat);
    this.childPos.copy(this.jointPos).add(this.tmpOffset);
    this.tmpEuler.set(leftUpperArmPitch - leftElbowBend, torsoTwist, leftArmRoll * 0.5);
    this.jointLocalQuat.setFromEuler(this.tmpEuler);
    this.localQuat.copy(this.rootQuat).multiply(this.jointLocalQuat);
    this.tmpMat.compose(this.childPos, this.localQuat, this.tmpScale);
    this.forearmMesh.setMatrixAt(armSlotL, this.tmpMat);

    // --- RIGHT ARM (-local X) ---
    this.tmpOffset.set(-shX, shY, 0).applyQuaternion(this.limbQuat);
    this.jointPos.copy(this.pelvisPos).add(this.tmpOffset);
    this.tmpEuler.set(rightUpperArmPitch, torsoTwist, rightArmRoll);
    this.jointLocalQuat.setFromEuler(this.tmpEuler);
    this.localQuat.copy(this.rootQuat).multiply(this.jointLocalQuat);
    this.tmpMat.compose(this.jointPos, this.localQuat, this.tmpScale);
    this.upperArmMesh.setMatrixAt(armSlotR, this.tmpMat);

    // Right elbow position -> forearm
    this.tmpOffset.set(0, -uArmLen, 0).applyQuaternion(this.localQuat);
    this.childPos.copy(this.jointPos).add(this.tmpOffset);
    this.tmpEuler.set(rightUpperArmPitch - rightElbowBend, torsoTwist, rightArmRoll * 0.4);
    this.jointLocalQuat.setFromEuler(this.tmpEuler);
    this.localQuat.copy(this.rootQuat).multiply(this.jointLocalQuat);
    this.tmpMat.compose(this.childPos, this.localQuat, this.tmpScale);
    this.forearmMesh.setMatrixAt(armSlotR, this.tmpMat);

    // Right hand tip world position for briefcase / smartphone
    this.tmpOffset.set(0, -fArmLen, 0.015 * hScale).applyQuaternion(this.localQuat);
    this.handPos.copy(this.childPos).add(this.tmpOffset);

    if (app.hasBriefcase && !hideBriefcase) {
      this.tmpEuler.set(rightUpperArmPitch * 0.35, 0, 0);
      this.jointLocalQuat.setFromEuler(this.tmpEuler);
      this.localQuat.copy(this.rootQuat).multiply(this.jointLocalQuat);
      this.tmpScale.set(hScale, hScale, hScale);
      this.tmpMat.compose(this.handPos, this.localQuat, this.tmpScale);
      this.briefcaseMesh.setMatrixAt(idx, this.tmpMat);
    } else {
      this.briefcaseMesh.setMatrixAt(idx, this.hiddenMat);
    }

    if (showPhoneInHand) {
      // Vertical upright phone aimed at crash when filming; tilted reading angle when browsing
      this.tmpEuler.set(isFilmingPhone ? 0.08 : -0.55, 0, 0);
      this.jointLocalQuat.setFromEuler(this.tmpEuler);
      this.localQuat.copy(this.rootQuat).multiply(this.jointLocalQuat);
      this.tmpScale.set(hScale, hScale, hScale);
      this.tmpMat.compose(this.handPos, this.localQuat, this.tmpScale);
      this.phoneMesh.setMatrixAt(idx, this.tmpMat);
    } else {
      this.phoneMesh.setMatrixAt(idx, this.hiddenMat);
    }

    // -----------------------------------------------------------------------
    // 5. LEFT & RIGHT LEGS (Thigh -> Shin + Grounded Shoe)
    // -----------------------------------------------------------------------
    const hipLat = HIP_HALF_WIDTH * hScale;
    const thighLen = THIGH_LEN * hScale;
    const legScaleY = isSitting ? 0.96 * hScale : hScale;
    this.tmpScale.set(bScale * hScale, legScaleY, bScale * hScale);

    // Left Hip (+local X rotated by rootQuat)
    this.tmpOffset.set(hipLat, 0, 0).applyQuaternion(this.rootQuat);
    this.jointPos.copy(this.pelvisPos).add(this.tmpOffset);
    this.tmpEuler.set(leftThighPitch, 0, leftThighRoll);
    this.jointLocalQuat.setFromEuler(this.tmpEuler);
    this.localQuat.copy(this.rootQuat).multiply(this.jointLocalQuat);
    this.tmpMat.compose(this.jointPos, this.localQuat, this.tmpScale);
    this.thighMesh.setMatrixAt(armSlotL, this.tmpMat);

    // Left Knee -> Shin + Shoe
    this.tmpOffset.set(0, -thighLen * (isSitting ? 0.96 : 1), 0).applyQuaternion(this.localQuat);
    this.childPos.copy(this.jointPos).add(this.tmpOffset);
    this.tmpEuler.set(leftThighPitch + leftKneeBend, 0, leftThighRoll * 0.5);
    this.jointLocalQuat.setFromEuler(this.tmpEuler);
    this.localQuat.copy(this.rootQuat).multiply(this.jointLocalQuat);
    this.tmpMat.compose(this.childPos, this.localQuat, this.tmpScale);
    this.shinMesh.setMatrixAt(armSlotL, this.tmpMat);

    // Right Hip (-local X rotated by rootQuat)
    this.tmpOffset.set(-hipLat, 0, 0).applyQuaternion(this.rootQuat);
    this.jointPos.copy(this.pelvisPos).add(this.tmpOffset);
    this.tmpEuler.set(rightThighPitch, 0, rightThighRoll);
    this.jointLocalQuat.setFromEuler(this.tmpEuler);
    this.localQuat.copy(this.rootQuat).multiply(this.jointLocalQuat);
    this.tmpMat.compose(this.jointPos, this.localQuat, this.tmpScale);
    this.thighMesh.setMatrixAt(armSlotR, this.tmpMat);

    // Right Knee -> Shin + Shoe
    this.tmpOffset.set(0, -thighLen * (isSitting ? 0.96 : 1), 0).applyQuaternion(this.localQuat);
    this.childPos.copy(this.jointPos).add(this.tmpOffset);
    this.tmpEuler.set(rightThighPitch + rightKneeBend, 0, rightThighRoll * 0.5);
    this.jointLocalQuat.setFromEuler(this.tmpEuler);
    this.localQuat.copy(this.rootQuat).multiply(this.jointLocalQuat);
    this.tmpMat.compose(this.childPos, this.localQuat, this.tmpScale);
    this.shinMesh.setMatrixAt(armSlotR, this.tmpMat);

    this.matrixDirty = true;
  }

  /**
   * Flushes dirty instanceMatrix (and dirty instanceColor ONLY when spawns occurred).
   */
  public commitFrame(): void {
    this.frameCounter = (this.frameCounter + 1) | 0;

    if (this.matrixDirty) {
      this.headMesh.instanceMatrix.needsUpdate = true;
      this.hairMesh.instanceMatrix.needsUpdate = true;
      this.torsoMesh.instanceMatrix.needsUpdate = true;
      this.pelvisMesh.instanceMatrix.needsUpdate = true;
      this.upperArmMesh.instanceMatrix.needsUpdate = true;
      this.forearmMesh.instanceMatrix.needsUpdate = true;
      this.thighMesh.instanceMatrix.needsUpdate = true;
      this.shinMesh.instanceMatrix.needsUpdate = true;
      this.backpackMesh.instanceMatrix.needsUpdate = true;
      this.briefcaseMesh.instanceMatrix.needsUpdate = true;
      this.phoneMesh.instanceMatrix.needsUpdate = true;
      this.contactShadowMesh.instanceMatrix.needsUpdate = true;
      this.matrixDirty = false;
    }

    if (this.colorDirty) {
      this.flushColorUpdates();
      this.colorDirty = false;
    }
  }

  private flushColorUpdates(): void {
    const meshes = [
      this.headMesh,
      this.hairMesh,
      this.torsoMesh,
      this.pelvisMesh,
      this.upperArmMesh,
      this.forearmMesh,
      this.thighMesh,
      this.shinMesh,
      this.backpackMesh,
      this.briefcaseMesh,
    ];
    for (let i = 0; i < meshes.length; i++) {
      const c = meshes[i].instanceColor;
      if (c) c.needsUpdate = true;
    }
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (let i = 0; i < this.geometries.length; i++) {
      this.geometries[i].dispose();
    }
    for (let i = 0; i < this.materials.length; i++) {
      this.materials[i].dispose();
    }
    this.shadowTex.dispose();
    this.group.clear();
  }
}
