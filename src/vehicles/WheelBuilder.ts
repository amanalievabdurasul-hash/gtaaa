import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { VehicleSpecs } from './vehicleMath';
import type { VehicleMaterials } from './VehicleMaterials';

export type WheelStyle = 'supercar_star' | 'sport' | 'sedan' | 'suv_offroad' | 'van_utility';
export type WheelSlotId = 'FL' | 'FR' | 'RL' | 'RR';

export interface WheelRigNode {
  readonly id: WheelSlotId;
  readonly isFront: boolean;
  readonly isLeft: boolean;
  readonly widthScale: number;
  readonly basePosition: THREE.Vector3;
  /** Controls suspension vertical travel (position.y) and front steering (rotation.y) */
  readonly steerPivot: THREE.Group;
  /** Stationary brake rotor + caliper assembly (never spins with wheel roll) */
  readonly brakeAssembly: THREE.Group;
  /** Rotating tire + alloy/steel rim group (spins around local X axis) */
  readonly wheelSpinGroup: THREE.Group;
}

export interface WheelGeometrySet {
  readonly cacheKey: string;
  readonly style: WheelStyle;
  readonly tire: THREE.BufferGeometry;
  readonly rim: THREE.BufferGeometry;
  readonly brake: THREE.BufferGeometry;
}

function normalizeForMerge(
  source: THREE.BufferGeometry,
  withVertexColor?: THREE.Color
): THREE.BufferGeometry {
  const g = source.index ? source.toNonIndexed() : source.clone();
  if (!g.attributes.normal) {
    g.computeVertexNormals();
  }
  const posCount = g.attributes.position.count;
  if (!g.attributes.uv) {
    g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(posCount * 2), 2));
  }
  for (const attrName of Object.keys(g.attributes)) {
    if (attrName !== 'position' && attrName !== 'normal' && attrName !== 'uv') {
      if (!(withVertexColor && attrName === 'color')) {
        g.deleteAttribute(attrName);
      }
    }
  }
  if (withVertexColor) {
    const colors = new Float32Array(posCount * 3);
    for (let i = 0; i < posCount; i++) {
      colors[i * 3] = withVertexColor.r;
      colors[i * 3 + 1] = withVertexColor.g;
      colors[i * 3 + 2] = withVertexColor.b;
    }
    g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  }
  source.dispose();
  return g;
}

function safeMerge(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const merged = mergeGeometries(parts, false);
  for (const p of parts) p.dispose();
  if (!merged) {
    throw new Error('Failed to merge procedural wheel geometries.');
  }
  merged.computeBoundingSphere();
  return merged;
}

/**
 * Builds profiled rubber tire geometry with rounded shoulders tailored to each vehicle class
 * (low-profile sports, medium-profile sedan, chunky off-road SUV, tall utility van).
 * Axle lies along local X so outer bottom touches exactly -radius.
 */
function buildTireGeometry(style: WheelStyle, radius: number, width: number): THREE.BufferGeometry {
  const hw = width * 0.5;
  const rimRatio =
    style === 'supercar_star'
      ? 0.7
      : style === 'sport'
        ? 0.67
        : style === 'sedan'
          ? 0.62
          : style === 'suv_offroad'
            ? 0.54
            : 0.56;
  const rRim = radius * rimRatio;
  const shoulderDrop =
    style === 'supercar_star'
      ? 0.028
      : style === 'suv_offroad'
        ? 0.045
        : style === 'sport'
          ? 0.032
          : 0.038;
  const treadFlatRatio =
    style === 'suv_offroad'
      ? 0.78
      : style === 'van_utility'
        ? 0.76
        : style === 'supercar_star'
          ? 0.74
          : 0.72;

  const pts: THREE.Vector2[] = [
    new THREE.Vector2(rRim, -hw * 0.84),
    new THREE.Vector2(radius - shoulderDrop, -hw),
    new THREE.Vector2(radius - 0.008, -hw * 0.88),
    new THREE.Vector2(radius, -hw * treadFlatRatio),
    new THREE.Vector2(radius, hw * treadFlatRatio),
    new THREE.Vector2(radius - 0.008, hw * 0.88),
    new THREE.Vector2(radius - shoulderDrop, hw),
    new THREE.Vector2(rRim, hw * 0.84),
    new THREE.Vector2(rRim, -hw * 0.84),
  ];

  const segments = style === 'suv_offroad' ? 24 : 26;
  const geo = new THREE.LatheGeometry(pts, segments);
  geo.rotateZ(-Math.PI / 2);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Builds class-authentic wheel rim geometry (outer face points toward +X for left wheels).
 */
function buildRimGeometry(style: WheelStyle, radius: number, width: number): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const hw = width * 0.44;

  if (style === 'supercar_star') {
    const rOuter = radius * 0.72;
    const rInner = rOuter * 0.92;

    const barrel = new THREE.CylinderGeometry(rOuter, rOuter * 0.96, hw * 1.96, 28, 1, true);
    barrel.rotateZ(Math.PI / 2);
    parts.push(normalizeForMerge(barrel));

    // Stepped forged double outer lip ring for crisp sunlit rim highlights
    const outerLip = new THREE.TorusGeometry(rOuter - 0.008, 0.013, 8, 28);
    outerLip.rotateY(Math.PI / 2);
    outerLip.translate(hw * 0.95, 0, 0);
    parts.push(normalizeForMerge(outerLip));

    const stepLip = new THREE.TorusGeometry(rOuter - 0.022, 0.008, 6, 28);
    stepLip.rotateY(Math.PI / 2);
    stepLip.translate(hw * 0.84, 0, 0);
    parts.push(normalizeForMerge(stepLip));

    const innerRing = new THREE.TorusGeometry(rOuter * 0.27, 0.012, 8, 18);
    innerRing.rotateY(Math.PI / 2);
    innerRing.translate(hw * 0.44, 0, 0);
    parts.push(normalizeForMerge(innerRing));

    // Recessed center hub & domed forged center cap
    const hub = new THREE.CylinderGeometry(rOuter * 0.22, rOuter * 0.25, 0.08, 16);
    hub.rotateZ(Math.PI / 2);
    hub.translate(hw * 0.3, 0, 0);
    parts.push(normalizeForMerge(hub));

    const capDome = new THREE.CylinderGeometry(rOuter * 0.11, rOuter * 0.13, 0.022, 14);
    capDome.rotateZ(Math.PI / 2);
    capDome.translate(hw * 0.5, 0, 0);
    parts.push(normalizeForMerge(capDome));

    // Iconic forged 5-spoke concave Italian twin-flank star blades + 5 titanium lugs
    for (let i = 0; i < 5; i++) {
      const baseAngle = (i / 5) * Math.PI * 2;
      const lug = new THREE.CylinderGeometry(0.0085, 0.0085, 0.026, 6);
      lug.rotateZ(Math.PI / 2);
      lug.translate(
        hw * 0.48,
        Math.cos(baseAngle + 0.314) * rOuter * 0.155,
        Math.sin(baseAngle + 0.314) * rOuter * 0.155
      );
      parts.push(normalizeForMerge(lug));

      const spokeLen = rInner - rOuter * 0.18;
      // Sculpted concave central blade tapering slightly outward
      const mainSpoke = new THREE.BoxGeometry(0.022, spokeLen, 0.032);
      mainSpoke.rotateZ(-0.28);
      mainSpoke.translate(hw * 0.55, rOuter * 0.18 + spokeLen * 0.5, 0);
      mainSpoke.rotateX(baseAngle);
      parts.push(normalizeForMerge(mainSpoke));

      for (const s of [-1, 1]) {
        const edgeRib = new THREE.BoxGeometry(0.014, spokeLen * 0.92, 0.013);
        edgeRib.rotateZ(-0.29);
        edgeRib.translate(hw * 0.6, rOuter * 0.2 + spokeLen * 0.47, s * 0.017);
        edgeRib.rotateX(baseAngle + s * 0.035);
        parts.push(normalizeForMerge(edgeRib));
      }
    }
    return safeMerge(parts);
  }

  if (style === 'sport') {
    const rOuter = radius * 0.69;
    const rInner = rOuter * 0.91;

    const barrel = new THREE.CylinderGeometry(rOuter, rOuter, hw * 1.9, 24, 1, true);
    barrel.rotateZ(Math.PI / 2);
    parts.push(normalizeForMerge(barrel));

    const outerLip = new THREE.TorusGeometry(rOuter - 0.01, 0.014, 8, 24);
    outerLip.rotateY(Math.PI / 2);
    outerLip.translate(hw * 0.92, 0, 0);
    parts.push(normalizeForMerge(outerLip));

    const hub = new THREE.CylinderGeometry(rOuter * 0.23, rOuter * 0.25, 0.07, 14);
    hub.rotateZ(Math.PI / 2);
    hub.translate(hw * 0.32, 0, 0);
    parts.push(normalizeForMerge(hub));

    // 5 concave Y-split twin spokes (10 forged spokes) + 5 lug bolts
    for (let i = 0; i < 5; i++) {
      const baseAngle = (i / 5) * Math.PI * 2;
      const lug = new THREE.CylinderGeometry(0.0085, 0.0085, 0.025, 6);
      lug.rotateZ(Math.PI / 2);
      lug.translate(hw * 0.48, Math.cos(baseAngle) * rOuter * 0.145, Math.sin(baseAngle) * rOuter * 0.145);
      parts.push(normalizeForMerge(lug));
      for (const fork of [-1, 1]) {
        const spokeLen = rInner - rOuter * 0.16;
        const spoke = new THREE.BoxGeometry(0.018, spokeLen, 0.02);
        spoke.rotateZ(-0.22);
        spoke.translate(hw * 0.56, rOuter * 0.16 + spokeLen * 0.5, fork * 0.022);
        spoke.rotateX(baseAngle + fork * 0.14);
        parts.push(normalizeForMerge(spoke));
      }
    }
    return safeMerge(parts);
  }

  if (style === 'sedan') {
    const rOuter = radius * 0.64;
    const rInner = rOuter * 0.9;

    const barrel = new THREE.CylinderGeometry(rOuter, rOuter, hw * 1.85, 22, 1, true);
    barrel.rotateZ(Math.PI / 2);
    parts.push(normalizeForMerge(barrel));

    const outerLip = new THREE.TorusGeometry(rOuter - 0.01, 0.013, 8, 22);
    outerLip.rotateY(Math.PI / 2);
    outerLip.translate(hw * 0.88, 0, 0);
    parts.push(normalizeForMerge(outerLip));

    const hub = new THREE.CylinderGeometry(rOuter * 0.26, rOuter * 0.28, 0.065, 14);
    hub.rotateZ(Math.PI / 2);
    hub.translate(hw * 0.45, 0, 0);
    parts.push(normalizeForMerge(hub));

    // Refined 10-spoke machined executive turbine blades + 5 lug nuts
    for (let i = 0; i < 5; i++) {
      const la = (i / 5) * Math.PI * 2;
      const lug = new THREE.CylinderGeometry(0.008, 0.008, 0.022, 6);
      lug.rotateZ(Math.PI / 2);
      lug.translate(hw * 0.58, Math.cos(la) * rOuter * 0.16, Math.sin(la) * rOuter * 0.16);
      parts.push(normalizeForMerge(lug));
    }
    for (let i = 0; i < 10; i++) {
      const angle = (i / 10) * Math.PI * 2;
      const spokeLen = rInner - rOuter * 0.2;
      const spoke = new THREE.BoxGeometry(0.018, spokeLen, 0.022);
      spoke.rotateZ(-0.16);
      spoke.translate(hw * 0.62, rOuter * 0.2 + spokeLen * 0.5, 0);
      spoke.rotateX(angle);
      parts.push(normalizeForMerge(spoke));
    }
    return safeMerge(parts);
  }

  if (style === 'suv_offroad') {
    const rOuter = radius * 0.57;
    const rInner = rOuter * 0.86;

    const barrel = new THREE.CylinderGeometry(rOuter, rOuter, hw * 1.9, 22, 1, true);
    barrel.rotateZ(Math.PI / 2);
    parts.push(normalizeForMerge(barrel));

    // Thick beadlock outer rim ring
    const outerLip = new THREE.TorusGeometry(rOuter - 0.012, 0.019, 8, 22);
    outerLip.rotateY(Math.PI / 2);
    outerLip.translate(hw * 0.9, 0, 0);
    parts.push(normalizeForMerge(outerLip));

    // Heavy rugged center lock hub
    const hub = new THREE.CylinderGeometry(rOuter * 0.28, rOuter * 0.31, 0.095, 12);
    hub.rotateZ(Math.PI / 2);
    hub.translate(hw * 0.42, 0, 0);
    parts.push(normalizeForMerge(hub));

    // 6 chunky deep-dish off-road spokes + 6 heavy lug bolts
    for (let i = 0; i < 6; i++) {
      const angle = (i / 6) * Math.PI * 2;
      const lug = new THREE.CylinderGeometry(0.011, 0.011, 0.03, 6);
      lug.rotateZ(Math.PI / 2);
      lug.translate(hw * 0.6, Math.cos(angle) * rOuter * 0.19, Math.sin(angle) * rOuter * 0.19);
      parts.push(normalizeForMerge(lug));
      const spokeLen = rInner - rOuter * 0.22;
      const spoke = new THREE.BoxGeometry(0.028, spokeLen, 0.048);
      spoke.rotateZ(-0.24);
      spoke.translate(hw * 0.54, rOuter * 0.22 + spokeLen * 0.5, 0);
      spoke.rotateX(angle);
      parts.push(normalizeForMerge(spoke));
    }
    // 12 outer beadlock perimeter bolts for authentic off-road hardware
    for (let i = 0; i < 12; i++) {
      const ba = (i / 12) * Math.PI * 2;
      const bolt = new THREE.CylinderGeometry(0.007, 0.007, 0.018, 6);
      bolt.rotateZ(Math.PI / 2);
      bolt.translate(hw * 0.94, Math.cos(ba) * (rOuter - 0.016), Math.sin(ba) * (rOuter - 0.016));
      parts.push(normalizeForMerge(bolt));
    }
    return safeMerge(parts);
  }

  // 'van_utility': stamped commercial steel wheel with solid recessed dish + lug ring
  const rOuter = radius * 0.58;
  const barrel = new THREE.CylinderGeometry(rOuter, rOuter, hw * 1.82, 20, 1, true);
  barrel.rotateZ(Math.PI / 2);
  parts.push(normalizeForMerge(barrel));

  const outerLip = new THREE.TorusGeometry(rOuter - 0.01, 0.015, 8, 20);
  outerLip.rotateY(Math.PI / 2);
  outerLip.translate(hw * 0.86, 0, 0);
  parts.push(normalizeForMerge(outerLip));

  // Stamped steel inner face disc
  const steelFace = new THREE.CylinderGeometry(rOuter * 0.88, rOuter * 0.94, 0.024, 20);
  steelFace.rotateZ(Math.PI / 2);
  steelFace.translate(hw * 0.52, 0, 0);
  parts.push(normalizeForMerge(steelFace));

  // Raised center commercial hub cap
  const centerCap = new THREE.CylinderGeometry(rOuter * 0.34, rOuter * 0.4, 0.068, 14);
  centerCap.rotateZ(Math.PI / 2);
  centerCap.translate(hw * 0.72, 0, 0);
  parts.push(normalizeForMerge(centerCap));

  // 8 stamped ventilation ribs around the dish
  for (let i = 0; i < 8; i++) {
    const angle = (i / 8) * Math.PI * 2;
    const rib = new THREE.BoxGeometry(0.02, rOuter * 0.34, 0.026);
    rib.translate(hw * 0.65, rOuter * 0.64, 0);
    rib.rotateX(angle);
    parts.push(normalizeForMerge(rib));
  }

  return safeMerge(parts);
}

/**
 * Builds stationary brake rotor + caliper hardware geometry (1 vertex-colored Draw Call).
 */
function buildBrakeAssemblyGeometry(style: WheelStyle, radius: number): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const scale = radius / 0.35;
  const rotorColor =
    style === 'supercar_star' ? new THREE.Color(0xb2bac4) : new THREE.Color(0xc5cdd7);
  const hatColor = new THREE.Color(0x363d47);
  const bobbinColor = new THREE.Color(0xd2dae4);
  const caliperColor =
    style === 'supercar_star'
      ? new THREE.Color(0xf5b800) // Giallo Modena yellow carbon-ceramic racing caliper
      : style === 'sport'
        ? new THREE.Color(0xe61c24) // Red Brembo racing caliper
        : style === 'suv_offroad'
          ? new THREE.Color(0x4a525e) // Heavy gunmetal caliper
          : new THREE.Color(0x88929f); // Clean silver OEM caliper
  const caliperRibColor = caliperColor.clone().multiplyScalar(0.82);

  const rotorRadius =
    (style === 'supercar_star'
      ? 0.205
      : style === 'van_utility'
        ? 0.148
        : style === 'suv_offroad'
          ? 0.168
          : 0.184) * scale;
  const rotor = new THREE.CylinderGeometry(rotorRadius, rotorRadius, 0.028, 24);
  rotor.rotateZ(Math.PI / 2);
  rotor.translate(-0.01, 0, 0);
  parts.push(normalizeForMerge(rotor, rotorColor));

  // Anodized aluminum floating rotor bell + 8 perimeter floating bobbins
  const hat = new THREE.CylinderGeometry(rotorRadius * 0.48, rotorRadius * 0.53, 0.048, 16);
  hat.rotateZ(Math.PI / 2);
  hat.translate(-0.003, 0, 0);
  parts.push(normalizeForMerge(hat, hatColor));

  if (style === 'supercar_star' || style === 'sport') {
    for (let b = 0; b < 8; b++) {
      const ba = (b / 8) * Math.PI * 2;
      const bobbin = new THREE.CylinderGeometry(0.006 * scale, 0.006 * scale, 0.036, 6);
      bobbin.rotateZ(Math.PI / 2);
      bobbin.translate(
        0.002,
        Math.cos(ba) * rotorRadius * 0.53,
        Math.sin(ba) * rotorRadius * 0.53
      );
      parts.push(normalizeForMerge(bobbin, bobbinColor));
    }
  }

  // Sculpted 6-piston monobloc brake caliper + twin outer bridge ribs
  const calShape = new THREE.Shape();
  calShape.absarc(0, 0, rotorRadius * 1.13, Math.PI * 0.7, Math.PI * 1.3, false);
  calShape.absarc(0, 0, rotorRadius * 0.7, Math.PI * 1.3, Math.PI * 0.7, true);
  calShape.closePath();

  const caliper = new THREE.ExtrudeGeometry(calShape, {
    depth: 0.068,
    curveSegments: 10,
    bevelEnabled: true,
    bevelThickness: 0.008,
    bevelSize: 0.008,
    bevelSegments: 2,
  });
  caliper.translate(0, 0, -0.034);
  caliper.rotateY(-Math.PI / 2);
  caliper.translate(0.009, 0, 0);
  parts.push(normalizeForMerge(caliper, caliperColor));

  // Structural caliper piston ribs
  for (const ang of [Math.PI * 0.84, Math.PI, Math.PI * 1.16]) {
    const rib = new THREE.BoxGeometry(0.076, 0.016 * scale, 0.024 * scale);
    rib.rotateX(ang);
    rib.translate(
      0.012,
      Math.sin(ang) * rotorRadius * 0.94,
      Math.cos(ang) * rotorRadius * 0.94
    );
    parts.push(normalizeForMerge(rib, caliperRibColor));
  }

  return safeMerge(parts);
}

/**
 * Shared geometry cache for all vehicle wheels across the fleet & future traffic pools.
 * Multiple vehicles sharing a WheelStyle + dimensions reuse identical BufferGeometries
 * with zero redundant GPU allocations.
 */
export class WheelGeometryCache {
  private readonly cache = new Map<string, WheelGeometrySet>();

  public acquire(style: WheelStyle, radius: number, frontWidth: number): WheelGeometrySet {
    const cacheKey = `${style}_${radius.toFixed(3)}_${frontWidth.toFixed(3)}`;
    const existing = this.cache.get(cacheKey);
    if (existing) return existing;

    const set: WheelGeometrySet = {
      cacheKey,
      style,
      tire: buildTireGeometry(style, radius, frontWidth),
      rim: buildRimGeometry(style, radius, frontWidth),
      brake: buildBrakeAssemblyGeometry(style, radius),
    };
    this.cache.set(cacheKey, set);
    return set;
  }

  public getCacheSize(): number {
    return this.cache.size;
  }

  public dispose(): void {
    for (const entry of this.cache.values()) {
      entry.tire.dispose();
      entry.rim.dispose();
      entry.brake.dispose();
    }
    this.cache.clear();
  }
}

export function getRimMaterialForStyle(
  materials: VehicleMaterials,
  style: WheelStyle
): THREE.MeshStandardMaterial {
  switch (style) {
    case 'supercar_star':
      return materials.alloyRimSupercar;
    case 'sport':
      return materials.alloyRim;
    case 'sedan':
      return materials.alloyRimSedan;
    case 'suv_offroad':
      return materials.alloyRimSuv;
    case 'van_utility':
      return materials.steelRimVan;
  }
}

export interface BuiltWheelRig {
  readonly wheels: Record<WheelSlotId, WheelRigNode>;
  readonly wheelList: readonly WheelRigNode[];
  readonly tireInstanced: THREE.InstancedMesh;
  readonly rimInstanced: THREE.InstancedMesh;
  readonly brakeInstanced: THREE.InstancedMesh;
  readonly geometrySet: WheelGeometrySet;
}

/**
 * Builds the strict 4-wheel rig hierarchy (`steerPivot -> brakeAssembly & wheelSpinGroup`)
 * and 3 GPU-instanced render meshes (only 3 Draw Calls per vehicle for all 4 wheels).
 * Wheel bottoms rest strictly on local y = 0.0 (`steerPivot.position.y === specs.wheelRadius`).
 */
export function buildWheelRig(
  root: THREE.Group,
  wheelsGroup: THREE.Group,
  specs: VehicleSpecs,
  style: WheelStyle,
  materials: VehicleMaterials,
  geometryCache: WheelGeometryCache
): BuiltWheelRig {
  const rWheel = specs.wheelRadius;
  const fHalfTrack = specs.frontTrackWidth * 0.5;
  const rHalfTrack = specs.rearTrackWidth * 0.5;
  const rearScale = specs.rearTireWidth / specs.frontTireWidth;

  const createWheelNode = (
    id: WheelSlotId,
    x: number,
    z: number,
    isFront: boolean,
    isLeft: boolean,
    widthScale: number
  ): WheelRigNode => {
    const steerPivot = new THREE.Group();
    steerPivot.name = `WheelSteerPivot_${id}`;
    steerPivot.position.set(x, rWheel, z);

    const brakeAssembly = new THREE.Group();
    brakeAssembly.name = `BrakeAssembly_${id}`;
    steerPivot.add(brakeAssembly);

    const wheelSpinGroup = new THREE.Group();
    wheelSpinGroup.name = `WheelSpinGroup_${id}`;
    steerPivot.add(wheelSpinGroup);

    wheelsGroup.add(steerPivot);

    return {
      id,
      isFront,
      isLeft,
      widthScale,
      basePosition: new THREE.Vector3(x, rWheel, z),
      steerPivot,
      brakeAssembly,
      wheelSpinGroup,
    };
  };

  const wheelFL = createWheelNode('FL', fHalfTrack, specs.frontAxleZ, true, true, 1.0);
  const wheelFR = createWheelNode('FR', -fHalfTrack, specs.frontAxleZ, true, false, 1.0);
  const wheelRL = createWheelNode('RL', rHalfTrack, specs.rearAxleZ, false, true, rearScale);
  const wheelRR = createWheelNode('RR', -rHalfTrack, specs.rearAxleZ, false, false, rearScale);

  const wheels: Record<WheelSlotId, WheelRigNode> = {
    FL: wheelFL,
    FR: wheelFR,
    RL: wheelRL,
    RR: wheelRR,
  };
  const wheelList: readonly WheelRigNode[] = [wheelFL, wheelFR, wheelRL, wheelRR];

  const geometrySet = geometryCache.acquire(style, specs.wheelRadius, specs.frontTireWidth);
  const rimMaterial = getRimMaterialForStyle(materials, style);

  const tireInstanced = new THREE.InstancedMesh(geometrySet.tire, materials.tireRubber, 4);
  tireInstanced.name = 'CarWheelsTiresInstanced';
  tireInstanced.castShadow = true;
  tireInstanced.receiveShadow = true;
  tireInstanced.frustumCulled = false;

  const rimInstanced = new THREE.InstancedMesh(geometrySet.rim, rimMaterial, 4);
  rimInstanced.name = 'CarWheelsRimsInstanced';
  rimInstanced.castShadow = true;
  rimInstanced.receiveShadow = true;
  rimInstanced.frustumCulled = false;

  const brakeInstanced = new THREE.InstancedMesh(geometrySet.brake, materials.brakeHardware, 4);
  brakeInstanced.name = 'CarWheelsBrakesInstanced';
  brakeInstanced.castShadow = false;
  brakeInstanced.receiveShadow = true;
  brakeInstanced.frustumCulled = false;

  root.add(tireInstanced, rimInstanced, brakeInstanced);

  return {
    wheels,
    wheelList,
    tireInstanced,
    rimInstanced,
    brakeInstanced,
    geometrySet,
  };
}
