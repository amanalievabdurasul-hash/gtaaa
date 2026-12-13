import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { VehicleClassId, VehiclePaintFinish } from './VehicleCatalog';
import {
  CAR_PAINT_PRESETS,
  type CarPaintPreset,
  SPORTS_CAR_SPECS,
  type TurnSignalMode,
  type VehicleSpecs,
  computeDemoRigPose,
  computeTurnSignalBlink,
} from './vehicleMath';
import { type CarOpticsMaterials, VehicleMaterials } from './VehicleMaterials';
import {
  WheelGeometryCache,
  type WheelRigNode,
  type WheelSlotId,
  type WheelStyle,
  buildWheelRig,
} from './WheelBuilder';

export type { WheelRigNode, WheelSlotId };

export interface ExtraChassisPart {
  readonly name: string;
  readonly geometry: THREE.BufferGeometry;
  readonly material: THREE.Material;
  readonly castShadow: boolean;
  readonly receiveShadow: boolean;
  readonly renderOrder?: number;
}

export interface DoorSideSpec {
  readonly hingeX: number;
  readonly hingeY: number;
  readonly hingeZ: number;
  readonly doorLength: number;
  readonly handleOffsetY: number;
  readonly handleOffsetZ: number;
  readonly paintGeometry: THREE.BufferGeometry;
  readonly glassGeometry?: THREE.BufferGeometry;
  readonly trimGeometry?: THREE.BufferGeometry;
  readonly interiorGeometry?: THREE.BufferGeometry;
  readonly extraPart?: ExtraChassisPart;
}

export interface SteeringWheelPose {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly tiltX: number;
  readonly radius: number;
}

export interface DriverSeatPose {
  readonly x: number;
  readonly hipY: number;
  readonly z: number;
  readonly reclineRad: number;
  readonly headroomY: number;
}

export interface CarRigAssemblySpec {
  readonly vehicleType: VehicleClassId;
  readonly displayName: string;
  readonly rootName: string;
  readonly specs: VehicleSpecs;
  readonly wheelStyle: WheelStyle;
  readonly paintFinish: VehiclePaintFinish;
  readonly paintPalette: readonly CarPaintPreset[];
  readonly defaultPaintHex: number;
  readonly plateText: string;
  readonly paintBodyGeometry: THREE.BufferGeometry;
  readonly glassGeometry: THREE.BufferGeometry;
  readonly interiorGeometry: THREE.BufferGeometry;
  readonly trimGeometry: THREE.BufferGeometry;
  readonly trimMaterial: THREE.Material;
  readonly chromeGeometry: THREE.BufferGeometry;
  readonly licensePlatesGeometry: THREE.BufferGeometry;
  readonly headlightsGeometry: THREE.BufferGeometry;
  readonly taillightsGeometry: THREE.BufferGeometry;
  readonly brakeCenterGeometry: THREE.BufferGeometry;
  readonly reverseLightsGeometry: THREE.BufferGeometry;
  readonly turnLeftGeometry: THREE.BufferGeometry;
  readonly turnRightGeometry: THREE.BufferGeometry;
  readonly extraParts?: readonly ExtraChassisPart[];
  readonly taxiSignGeometry?: THREE.BufferGeometry;
  readonly gaugeClusterGeometry?: THREE.BufferGeometry;
  readonly leftDoor?: DoorSideSpec;
  readonly rightDoor?: DoorSideSpec;
  readonly steeringWheelPose: SteeringWheelPose;
  readonly driverSeatPose: DriverSeatPose;
  readonly headlightHeight: number;
  readonly headlightHalfSpan: number;
  readonly headlightZ: number;
}

export interface SportsCarOptions {
  assembly?: CarRigAssemblySpec;
  paintHex?: number;
  plateText?: string;
  isMobile?: boolean;
  isSoftwareGl?: boolean;
  wheelGeometryCache?: WheelGeometryCache;
  enableSpotLights?: boolean;
  /** When true, skips building internal instanced wheels (used when hosted inside RaycastCar). */
  skipWheels?: boolean;
}

export function normalizeForMerge(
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

export function safeMerge(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const merged = mergeGeometries(parts, false);
  for (const p of parts) p.dispose();
  if (!merged) {
    throw new Error('Failed to merge procedural vehicle geometries.');
  }
  merged.computeBoundingSphere();
  return merged;
}

/**
 * Helper to extrude a side-view 2D silhouette drawn in (u = carZ, v = carY)
 * across width along carX, centered at xCenter.
 */
export function extrudeSideProfile(
  shape: THREE.Shape,
  width: number,
  xCenter: number,
  bevelThickness = 0.04,
  bevelSize = 0.03,
  bevelSegments = 3,
  curveSegments = 16
): THREE.BufferGeometry {
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: width,
    steps: 1,
    curveSegments,
    bevelEnabled: bevelThickness > 0 && bevelSize > 0,
    bevelThickness,
    bevelSize,
    bevelSegments,
  });
  geo.translate(0, 0, -width * 0.5);
  geo.rotateY(-Math.PI / 2);
  geo.translate(xCenter, 0, 0);
  return geo;
}

export function makeBox(
  w: number,
  h: number,
  d: number,
  x: number,
  y: number,
  z: number,
  rx = 0,
  ry = 0,
  rz = 0
): THREE.BufferGeometry {
  const geo = new THREE.BoxGeometry(w, h, d);
  if (rx !== 0) geo.rotateX(rx);
  if (ry !== 0) geo.rotateY(ry);
  if (rz !== 0) geo.rotateZ(rz);
  geo.translate(x, y, z);
  return geo;
}

export function makeSlopedSlab(
  widthTop: number,
  widthBottom: number,
  zBottom: number,
  yBottom: number,
  zTop: number,
  yTop: number,
  thickness: number
): THREE.BufferGeometry {
  const dz = zTop - zBottom;
  const dy = yTop - yBottom;
  const length = Math.hypot(dz, dy);
  const angle = Math.atan2(dy, dz);

  const shape = new THREE.Shape();
  shape.moveTo(-widthBottom * 0.5, 0);
  shape.lineTo(widthBottom * 0.5, 0);
  shape.lineTo(widthTop * 0.5, length);
  shape.lineTo(-widthTop * 0.5, length);
  shape.closePath();

  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: thickness,
    bevelEnabled: false,
  });
  geo.translate(0, 0, -thickness * 0.5);
  geo.rotateX(Math.PI / 2 - angle);
  geo.translate(0, yBottom, zBottom);
  return geo;
}

function buildCarPaintGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const zF = SPORTS_CAR_SPECS.frontAxleZ;
  const zR = SPORTS_CAR_SPECS.rearAxleZ;

  const centerShape = new THREE.Shape();
  centerShape.moveTo(2.21, 0.23);
  centerShape.quadraticCurveTo(2.24, 0.36, 2.06, 0.46);
  centerShape.quadraticCurveTo(1.62, 0.59, 1.02, 0.71);
  centerShape.lineTo(0.86, 0.73);
  centerShape.lineTo(0.74, 0.52);
  centerShape.lineTo(-0.56, 0.52);
  centerShape.lineTo(-0.72, 0.87);
  centerShape.quadraticCurveTo(-1.45, 0.84, -2.12, 0.77);
  centerShape.quadraticCurveTo(-2.19, 0.71, -2.19, 0.42);
  centerShape.lineTo(-2.05, 0.22);
  centerShape.lineTo(2.08, 0.2);
  centerShape.closePath();
  parts.push(normalizeForMerge(extrudeSideProfile(centerShape, 1.22, 0, 0.048, 0.032, 3, 18)));

  const fenderShape = new THREE.Shape();
  fenderShape.moveTo(2.12, 0.25);
  fenderShape.quadraticCurveTo(2.17, 0.43, 1.94, 0.55);
  fenderShape.quadraticCurveTo(1.58, 0.755, zF, 0.76);
  fenderShape.quadraticCurveTo(0.95, 0.735, 0.72, 0.705);
  // Real recessed doorway sill opening (z = +0.72 .. -0.46) revealed when hinged door opens!
  fenderShape.lineTo(0.72, 0.3);
  fenderShape.lineTo(-0.46, 0.3);
  fenderShape.lineTo(-0.46, 0.73);
  fenderShape.quadraticCurveTo(-0.92, 0.89, zR, 0.895);
  fenderShape.quadraticCurveTo(-1.82, 0.855, -2.14, 0.77);
  fenderShape.lineTo(-2.18, 0.38);
  fenderShape.lineTo(-2.05, 0.23);
  fenderShape.lineTo(zR - 0.39, 0.23);
  fenderShape.absarc(zR, 0.35, 0.408, Math.PI + 0.3, -0.3, true);
  fenderShape.lineTo(zF - 0.38, 0.21);
  fenderShape.absarc(zF, 0.35, 0.398, Math.PI + 0.28, -0.28, true);
  fenderShape.lineTo(2.12, 0.25);
  fenderShape.closePath();

  parts.push(normalizeForMerge(extrudeSideProfile(fenderShape, 0.31, 0.805, 0.042, 0.03, 3, 20)));
  parts.push(normalizeForMerge(extrudeSideProfile(fenderShape, 0.31, -0.805, 0.042, 0.03, 3, 20)));

  const haunchShoulder = new THREE.Shape();
  haunchShoulder.moveTo(-0.55, 0.74);
  haunchShoulder.quadraticCurveTo(-1.1, 0.94, -1.6, 0.88);
  haunchShoulder.lineTo(-2.14, 0.78);
  haunchShoulder.lineTo(-2.12, 0.7);
  haunchShoulder.lineTo(-0.55, 0.68);
  haunchShoulder.closePath();
  parts.push(normalizeForMerge(extrudeSideProfile(haunchShoulder, 0.2, 0.68, 0.04, 0.03, 2, 12)));
  parts.push(normalizeForMerge(extrudeSideProfile(haunchShoulder, 0.2, -0.68, 0.04, 0.03, 2, 12)));

  const roofShape = new THREE.Shape();
  roofShape.moveTo(0.28, 1.14);
  roofShape.quadraticCurveTo(-0.14, 1.215, -0.74, 1.125);
  roofShape.lineTo(-0.78, 1.07);
  roofShape.lineTo(0.24, 1.08);
  roofShape.closePath();
  parts.push(normalizeForMerge(extrudeSideProfile(roofShape, 0.96, 0, 0.055, 0.03, 3, 14)));

  for (const side of [1, -1]) {
    const aPillar = new THREE.CylinderGeometry(0.032, 0.038, 0.81, 8);
    const pStart = new THREE.Vector3(side * 0.66, 0.72, 0.92);
    const pEnd = new THREE.Vector3(side * 0.52, 1.15, 0.24);
    const dir = new THREE.Vector3().subVectors(pEnd, pStart);
    const mid = new THREE.Vector3().addVectors(pStart, pEnd).multiplyScalar(0.5);
    const quat = new THREE.Quaternion().setFromUnitVectors(
      new THREE.Vector3(0, 1, 0),
      dir.clone().normalize()
    );
    aPillar.applyQuaternion(quat);
    aPillar.translate(mid.x, mid.y, mid.z);
    parts.push(normalizeForMerge(aPillar));

    const cShape = new THREE.Shape();
    cShape.moveTo(-0.62, 1.14);
    cShape.quadraticCurveTo(-1.12, 1.05, -1.68, 0.86);
    cShape.lineTo(-1.72, 0.8);
    cShape.quadraticCurveTo(-1.12, 0.96, -0.64, 1.04);
    cShape.closePath();
    parts.push(normalizeForMerge(extrudeSideProfile(cShape, 0.12, side * 0.57, 0.025, 0.02, 2, 12)));
  }

  const hoodCrest = new THREE.Shape();
  hoodCrest.moveTo(2.04, 0.44);
  hoodCrest.quadraticCurveTo(1.52, 0.585, 0.96, 0.705);
  hoodCrest.lineTo(0.96, 0.66);
  hoodCrest.lineTo(2.02, 0.41);
  hoodCrest.closePath();
  parts.push(normalizeForMerge(extrudeSideProfile(hoodCrest, 0.68, 0, 0.04, 0.02, 2, 10)));

  // Sculpted rounded wheel-arch flare lips + smooth lower rocker tumblehome swell
  for (const side of [1, -1]) {
    for (const [axleZ, archR] of [
      [zF, 0.402],
      [zR, 0.412],
    ] as const) {
      const lip = new THREE.TorusGeometry(archR, 0.022, 8, 22, Math.PI * 0.92);
      lip.rotateY(Math.PI / 2);
      lip.rotateX(Math.PI * 0.04);
      lip.translate(side * 0.972, 0.35, axleZ);
      parts.push(normalizeForMerge(lip));
    }
    // Contoured rear bumper wraparound corners
    const corner = new THREE.CylinderGeometry(0.16, 0.175, 0.44, 12, 1, false, 0, Math.PI * 0.55);
    corner.rotateY(side === 1 ? Math.PI * 0.95 : -Math.PI * 0.5);
    corner.translate(side * 0.81, 0.48, -2.06);
    parts.push(normalizeForMerge(corner));
  }

  // Sculpted roof shark-fin antenna + dual fender crown creases
  const finShape = new THREE.Shape();
  finShape.moveTo(-0.56, 1.13);
  finShape.lineTo(-0.72, 1.195);
  finShape.lineTo(-0.75, 1.12);
  finShape.closePath();
  parts.push(normalizeForMerge(extrudeSideProfile(finShape, 0.022, 0, 0.004, 0.004, 1, 4)));

  return safeMerge(parts);
}

function buildGlassGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  parts.push(normalizeForMerge(makeSlopedSlab(1.04, 1.28, 0.91, 0.725, 0.24, 1.155, 0.022)));
  parts.push(normalizeForMerge(makeSlopedSlab(0.96, 1.06, -1.56, 0.855, -0.71, 1.135, 0.022)));

  // Fixed rear quarter glass behind door latch (-0.46 .. -0.84)
  for (const side of [1, -1]) {
    const qShape = new THREE.Shape();
    qShape.moveTo(-0.46, 0.73);
    qShape.lineTo(-0.46, 1.11);
    qShape.lineTo(-0.68, 1.11);
    qShape.quadraticCurveTo(-0.88, 0.92, -0.82, 0.75);
    qShape.closePath();

    const winGeo = extrudeSideProfile(qShape, 0.02, 0, 0, 0, 1, 8);
    winGeo.translate(0, -0.72, 0);
    winGeo.rotateZ(side * 0.36);
    winGeo.translate(side * 0.67, 0.72, 0);
    parts.push(normalizeForMerge(winGeo));
  }

  return safeMerge(parts);
}

/**
 * Builds articulated hinged door meshes (paint outer skin, side mirror cap, tilted side window glass,
 * handle + mirror stalk trim, dark sculpted inner door card & armrest) in hinge-local coordinates.
 */
function buildSportsCarDoorSide(side: 1 | -1, materials: VehicleMaterials): DoorSideSpec {
  const hingeX = side * 0.945;
  const hingeY = 0.5;
  const hingeZ = 0.72;
  const doorLen = 1.18; // z = +0.72 down to -0.46

  // Painted outer door panel (in hinge-local coords: z in [-doorLen, 0], x near 0..-side*0.12)
  const paintParts: THREE.BufferGeometry[] = [];
  const panelShape = new THREE.Shape();
  panelShape.moveTo(-0.01, -0.19);
  panelShape.lineTo(-0.01, 0.21);
  panelShape.lineTo(-doorLen + 0.01, 0.23);
  panelShape.lineTo(-doorLen + 0.01, -0.19);
  panelShape.closePath();
  const doorSkin = extrudeSideProfile(panelShape, 0.08, -side * 0.04, 0.016, 0.012, 2, 8);
  paintParts.push(normalizeForMerge(doorSkin));

  // Painted aerodynamic side mirror housing mounted on front corner of door
  const mirrorCap = new THREE.SphereGeometry(0.068, 12, 8);
  mirrorCap.scale(1.45, 0.68, 1.25);
  mirrorCap.translate(side * 0.075, 0.305, -0.16);
  paintParts.push(normalizeForMerge(mirrorCap));

  // Door window glass (frameless sports coupe glass seated flush in door beltline slot, sloping into roofline)
  const winShape = new THREE.Shape();
  winShape.moveTo(-0.04, 0.21);
  winShape.lineTo(-0.48, 0.66);
  winShape.lineTo(-doorLen + 0.03, 0.65);
  winShape.lineTo(-doorLen + 0.03, 0.22);
  winShape.closePath();
  const winGeo = extrudeSideProfile(winShape, 0.016, 0, 0, 0, 1, 6);
  winGeo.translate(0, -0.21, 0);
  winGeo.rotateZ(side * 0.56);
  winGeo.translate(-side * 0.125, 0.21, 0);

  // Exterior handle + mirror stalk + lower door sill accent
  const trimParts: THREE.BufferGeometry[] = [];
  trimParts.push(normalizeForMerge(makeBox(0.028, 0.024, 0.16, side * 0.025, 0.15, -0.96)));
  trimParts.push(
    normalizeForMerge(makeBox(0.14, 0.026, 0.052, 0, 0.26, -0.16, 0, 0, side * 0.26))
  );
  // Subtle sculpted character crease strip on lower door
  trimParts.push(normalizeForMerge(makeBox(0.022, 0.03, doorLen - 0.06, side * 0.02, -0.13, -doorLen * 0.5)));

  // Sculpted dark interior door card + armrest pad cleanly covering inside face
  const intParts: THREE.BufferGeometry[] = [];
  intParts.push(
    normalizeForMerge(makeBox(0.055, 0.38, doorLen - 0.05, -side * 0.105, 0.01, -doorLen * 0.5))
  );
  intParts.push(
    normalizeForMerge(makeBox(0.065, 0.05, 0.44, -side * 0.14, -0.02, -0.62))
  );

  // Reflective rear-facing wing mirror glass insert
  const mirrorFace = new THREE.PlaneGeometry(0.125, 0.062);
  mirrorFace.rotateY(Math.PI);
  mirrorFace.translate(side * 0.075, 0.305, -0.242);

  return {
    hingeX,
    hingeY,
    hingeZ,
    doorLength: doorLen,
    handleOffsetY: 0.15,
    handleOffsetZ: -0.96,
    paintGeometry: safeMerge(paintParts),
    glassGeometry: normalizeForMerge(winGeo),
    trimGeometry: safeMerge(trimParts),
    interiorGeometry: safeMerge(intParts),
    extraPart: {
      name: `SportsDoorMirrorGlass_${side === 1 ? 'left' : 'right'}`,
      geometry: normalizeForMerge(mirrorFace),
      material: materials.mirrorGlass,
      castShadow: false,
      receiveShadow: false,
    },
  };
}

function buildInteriorAndLinersGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const zF = SPORTS_CAR_SPECS.frontAxleZ;
  const zR = SPORTS_CAR_SPECS.rearAxleZ;

  parts.push(normalizeForMerge(makeBox(1.18, 0.18, 0.34, 0, 0.66, 0.62, -0.18, 0, 0)));
  parts.push(normalizeForMerge(makeBox(0.32, 0.09, 0.16, 0.34, 0.75, 0.56)));
  parts.push(normalizeForMerge(makeBox(0.22, 0.22, 1.08, 0, 0.58, 0.02)));

  for (const sx of [0.33, -0.33]) {
    parts.push(normalizeForMerge(makeBox(0.42, 0.1, 0.44, sx, 0.54, -0.05, 0.08, 0, 0)));
    parts.push(normalizeForMerge(makeBox(0.4, 0.54, 0.1, sx, 0.77, -0.28, -0.26, 0, 0)));
    parts.push(normalizeForMerge(makeBox(0.07, 0.38, 0.18, sx + 0.19, 0.72, -0.22, -0.26, 0, 0)));
    parts.push(normalizeForMerge(makeBox(0.07, 0.38, 0.18, sx - 0.19, 0.72, -0.22, -0.26, 0, 0)));
    parts.push(normalizeForMerge(makeBox(0.24, 0.17, 0.09, sx, 1.02, -0.37, -0.18, 0, 0)));
  }

  // Steering column (rotating steering wheel is mounted dynamically on CarRig!)
  const steeringCol = new THREE.CylinderGeometry(0.025, 0.032, 0.28, 8);
  steeringCol.rotateX(Math.PI / 2 - 0.32);
  steeringCol.translate(0.34, 0.7, 0.47);
  parts.push(normalizeForMerge(steeringCol));

  // Center gear shifter, infotainment display bezel & interior rearview mirror
  parts.push(normalizeForMerge(makeBox(0.024, 0.14, 0.024, 0.02, 0.66, 0.24, 0.12, 0, 0)));
  parts.push(normalizeForMerge(makeBox(0.2, 0.11, 0.024, 0, 0.72, 0.56, -0.22, 0, 0)));
  parts.push(normalizeForMerge(makeBox(0.18, 0.045, 0.026, 0, 1.06, 0.36)));
  parts.push(normalizeForMerge(makeBox(0.02, 0.07, 0.02, 0, 1.1, 0.34)));

  for (const side of [1, -1]) {
    parts.push(normalizeForMerge(makeBox(0.05, 0.36, 0.72, side * 0.64, 0.48, zF)));
    parts.push(normalizeForMerge(makeBox(0.05, 0.37, 0.74, side * 0.64, 0.49, zR)));
  }

  parts.push(normalizeForMerge(makeBox(1.56, 0.04, 4.18, 0, 0.185, -0.02)));
  return safeMerge(parts);
}

function buildCarbonAeroGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];

  parts.push(normalizeForMerge(makeBox(1.94, 0.042, 0.44, 0, 0.18, 2.06)));
  for (const side of [1, -1]) {
    parts.push(normalizeForMerge(makeBox(0.032, 0.11, 0.34, side * 0.97, 0.225, 2.04, 0, side * 0.12, 0)));
  }

  parts.push(normalizeForMerge(makeBox(1.06, 0.17, 0.08, 0, 0.29, 2.23, 0.18, 0, 0)));
  parts.push(normalizeForMerge(makeBox(0.98, 0.02, 0.09, 0, 0.3, 2.255)));
  parts.push(normalizeForMerge(makeBox(0.98, 0.016, 0.08, 0, 0.245, 2.255)));
  for (const side of [1, -1]) {
    parts.push(normalizeForMerge(makeBox(0.42, 0.15, 0.1, side * 0.73, 0.28, 2.15, 0.15, side * -0.22, 0)));
    parts.push(
      normalizeForMerge(makeBox(0.34, 0.055, 0.34, side * 0.77, 0.505, 1.98, 0.44, side * -0.16, side * 0.06))
    );
    // Dual sculpted carbon hood heat-extractor vents
    parts.push(normalizeForMerge(makeBox(0.22, 0.018, 0.36, side * 0.38, 0.615, 1.38, 0.24, side * -0.06, 0)));
    // Fender aero louver gills behind front wheel arch
    for (let g = 0; g < 3; g++) {
      parts.push(
        normalizeForMerge(
          makeBox(0.022, 0.12, 0.028, side * 0.965, 0.5 + g * 0.022, 0.86 - g * 0.045, 0.22, 0, 0)
        )
      );
    }
  }

  const sideIntakeShape = new THREE.Shape();
  sideIntakeShape.moveTo(-0.48, 0.41);
  sideIntakeShape.lineTo(-0.62, 0.69);
  sideIntakeShape.lineTo(-0.96, 0.73);
  sideIntakeShape.lineTo(-0.92, 0.43);
  sideIntakeShape.closePath();

  for (const side of [1, -1]) {
    parts.push(normalizeForMerge(makeBox(0.16, 0.062, 1.88, side * 0.965, 0.185, -0.01)));
    parts.push(normalizeForMerge(extrudeSideProfile(sideIntakeShape, 0.075, side * 0.985, 0.012, 0.012, 2, 6)));
    parts.push(normalizeForMerge(makeBox(0.085, 0.022, 0.34, side * 1.005, 0.57, -0.74, 0.06, 0, 0)));
    // Door shutline frame pillars (front & rear jambs)
    parts.push(normalizeForMerge(makeBox(0.016, 0.44, 0.016, side * 0.96, 0.51, -0.465)));
    parts.push(normalizeForMerge(makeBox(0.016, 0.44, 0.016, side * 0.96, 0.51, 0.725)));
    parts.push(normalizeForMerge(makeBox(0.03, 0.28, 0.07, side * 0.63, 0.93, -0.69, 0, 0, side * 0.34)));
  }
  // Dual aerodynamic windshield wipers parked cleanly along front cowl
  parts.push(normalizeForMerge(makeBox(0.46, 0.014, 0.018, 0.24, 0.75, 0.92, 0.45, -0.14, 0.05)));
  parts.push(normalizeForMerge(makeBox(0.44, 0.014, 0.018, -0.26, 0.75, 0.92, 0.45, -0.18, 0.06)));

  parts.push(normalizeForMerge(makeBox(1.88, 0.22, 0.18, 0, 0.28, -2.21, -0.18, 0, 0)));
  for (const fx of [-0.66, -0.24, 0.24, 0.66]) {
    parts.push(normalizeForMerge(makeBox(0.026, 0.18, 0.28, fx, 0.24, -2.22, -0.1, 0, 0)));
  }
  parts.push(normalizeForMerge(makeBox(1.9, 0.155, 0.075, 0, 0.65, -2.225)));
  parts.push(normalizeForMerge(makeBox(0.53, 0.16, 0.02, 0, 0.465, -2.238)));
  parts.push(normalizeForMerge(makeBox(0.49, 0.145, 0.02, 0, 0.27, 2.265, -0.14, 0, 0)));

  const wingShape = new THREE.Shape();
  wingShape.moveTo(0.13, 0.025);
  wingShape.quadraticCurveTo(0.0, 0.048, -0.14, 0.012);
  wingShape.lineTo(-0.14, -0.008);
  wingShape.quadraticCurveTo(0.0, 0.01, 0.13, -0.005);
  wingShape.closePath();
  const wingBlade = extrudeSideProfile(wingShape, 1.66, 0, 0.006, 0.006, 2, 10);
  wingBlade.translate(0, 0.98, -2.07);
  parts.push(normalizeForMerge(wingBlade));

  for (const side of [1, -1]) {
    parts.push(normalizeForMerge(makeBox(0.03, 0.22, 0.16, side * 0.44, 0.87, -2.02, 0.22, 0, 0)));
    parts.push(normalizeForMerge(makeBox(0.022, 0.11, 0.3, side * 0.84, 0.99, -2.07, 0.06, 0, 0)));
  }

  for (let i = 0; i < 6; i++) {
    const lz = -0.88 - i * 0.125;
    const ly = 0.89 - i * 0.014;
    const lw = 0.92 - i * 0.02;
    parts.push(normalizeForMerge(makeBox(lw, 0.018, 0.075, 0, ly, lz, 0.24, 0, 0)));
  }

  return safeMerge(parts);
}

function buildChromeTrimGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  for (const ex of [-0.54, -0.41, 0.41, 0.54]) {
    const outerPipe = new THREE.CylinderGeometry(0.046, 0.046, 0.16, 14, 1, true);
    outerPipe.rotateX(Math.PI / 2);
    outerPipe.translate(ex, 0.285, -2.26);
    parts.push(normalizeForMerge(outerPipe));

    const lip = new THREE.TorusGeometry(0.043, 0.007, 6, 14);
    lip.translate(ex, 0.285, -2.335);
    parts.push(normalizeForMerge(lip));
  }

  // Front carbon splitter stainless tie-rods
  for (const side of [1, -1]) {
    const rod = new THREE.CylinderGeometry(0.006, 0.006, 0.14, 6);
    rod.rotateX(-0.18);
    rod.translate(side * 0.42, 0.25, 2.23);
    parts.push(normalizeForMerge(rod));
  }
  // Machined aluminum fuel filler cap ring on left rear haunch
  const fuelCap = new THREE.CylinderGeometry(0.048, 0.048, 0.016, 12);
  fuelCap.rotateZ(Math.PI / 2 - 0.35);
  fuelCap.translate(0.92, 0.85, -1.06);
  parts.push(normalizeForMerge(fuelCap));
  // Rear motorsport tow-ring eye
  const towEye = new THREE.TorusGeometry(0.024, 0.006, 6, 12);
  towEye.rotateX(Math.PI / 2);
  towEye.translate(-0.74, 0.26, -2.28);
  parts.push(normalizeForMerge(towEye));

  parts.push(normalizeForMerge(makeBox(0.065, 0.014, 0.08, 0, 0.48, 2.09, 0.26, 0, 0)));
  parts.push(normalizeForMerge(makeBox(0.24, 0.018, 0.018, 0, 0.745, -2.255)));
  return safeMerge(parts);
}

function buildLicensePlatesGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const rearPlate = new THREE.PlaneGeometry(0.5, 0.14);
  rearPlate.rotateY(Math.PI);
  rearPlate.translate(0, 0.465, -2.252);
  parts.push(normalizeForMerge(rearPlate));

  const frontPlate = new THREE.PlaneGeometry(0.46, 0.125);
  frontPlate.rotateX(-0.14);
  frontPlate.translate(0, 0.27, 2.278);
  parts.push(normalizeForMerge(frontPlate));
  return safeMerge(parts);
}

function buildHeadlightsGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  for (const side of [1, -1]) {
    parts.push(
      normalizeForMerge(makeBox(0.32, 0.02, 0.055, side * 0.76, 0.485, 2.11, 0.42, side * -0.22, side * -0.06))
    );
    parts.push(
      normalizeForMerge(makeBox(0.028, 0.02, 0.26, side * 0.9, 0.535, 1.98, 0.44, side * -0.12, 0))
    );
    for (const dx of [-0.055, 0.055]) {
      const lens = new THREE.CylinderGeometry(0.028, 0.028, 0.022, 12);
      lens.rotateX(Math.PI / 2 + 0.28);
      lens.translate(side * 0.76 + dx, 0.525, 2.02);
      parts.push(normalizeForMerge(lens));
    }
  }
  return safeMerge(parts);
}

function buildTaillightsGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  parts.push(normalizeForMerge(makeBox(1.86, 0.036, 0.038, 0, 0.675, -2.26)));
  for (const side of [1, -1]) {
    parts.push(normalizeForMerge(makeBox(0.35, 0.062, 0.042, side * 0.75, 0.65, -2.26)));
  }
  return safeMerge(parts);
}

function buildBrakeCenterGeometry(): THREE.BufferGeometry {
  return normalizeForMerge(makeBox(0.42, 0.024, 0.03, 0, 1.135, -0.74));
}

function buildReverseLightsGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  for (const side of [1, -1]) {
    parts.push(normalizeForMerge(makeBox(0.18, 0.026, 0.035, side * 0.44, 0.595, -2.26)));
  }
  return safeMerge(parts);
}

function buildTurnSignalSideGeometry(side: 1 | -1): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  parts.push(
    normalizeForMerge(makeBox(0.18, 0.018, 0.045, side * 0.85, 0.465, 2.09, 0.34, side * -0.26, 0))
  );
  parts.push(normalizeForMerge(makeBox(0.11, 0.016, 0.025, side * 1.04, 0.805, 0.62)));
  parts.push(normalizeForMerge(makeBox(0.28, 0.026, 0.04, side * 0.76, 0.6, -2.262)));
  return safeMerge(parts);
}

function buildSportsCarExtraParts(materials: VehicleMaterials): ExtraChassisPart[] {
  // Perforated honeycomb front mouth & rear vent grilles
  const grilleParts: THREE.BufferGeometry[] = [];
  const frontMesh = new THREE.PlaneGeometry(1.02, 0.16);
  frontMesh.rotateX(-0.18);
  frontMesh.translate(0, 0.29, 2.275);
  grilleParts.push(normalizeForMerge(frontMesh));

  const rearMesh = new THREE.PlaneGeometry(1.82, 0.14);
  rearMesh.rotateY(Math.PI);
  rearMesh.translate(0, 0.65, -2.266);
  grilleParts.push(normalizeForMerge(rearMesh));

  // Deep matte-black hollow inner exhaust bores for all 4 quad tips
  const boreParts: THREE.BufferGeometry[] = [];
  for (const ex of [-0.54, -0.41, 0.41, 0.54]) {
    const bore = new THREE.CylinderGeometry(0.036, 0.036, 0.08, 12);
    bore.rotateX(Math.PI / 2);
    bore.translate(ex, 0.285, -2.295);
    boreParts.push(normalizeForMerge(bore));
  }

  // Crystal-clear aerodynamic polycarbonate outer headlight lens covers
  const lensParts: THREE.BufferGeometry[] = [];
  for (const side of [1, -1]) {
    const cover = makeBox(0.35, 0.04, 0.36, side * 0.77, 0.535, 2.0, 0.44, side * -0.16, side * 0.06);
    lensParts.push(normalizeForMerge(cover));
  }

  return [
    {
      name: 'SportsHoneycombGrilles',
      geometry: safeMerge(grilleParts),
      material: materials.grilleMesh,
      castShadow: false,
      receiveShadow: true,
    },
    {
      name: 'SportsExhaustBores',
      geometry: safeMerge(boreParts),
      material: materials.exhaustBore,
      castShadow: false,
      receiveShadow: false,
    },
    {
      name: 'SportsHeadlightCovers',
      geometry: safeMerge(lensParts),
      material: materials.opticLensGlass,
      castShadow: false,
      receiveShadow: false,
      renderOrder: 3,
    },
  ];
}

/**
 * Builds the default Hero Sports Car assembly spec consumed by CarRig & VehicleBuilders.
 */
export function buildSportsCarAssemblySpec(materials: VehicleMaterials): CarRigAssemblySpec {
  return {
    vehicleType: 'sports',
    displayName: 'Спорткар',
    rootName: 'VehicleRoot_sports',
    specs: SPORTS_CAR_SPECS,
    wheelStyle: 'sport',
    paintFinish: 'metallic',
    paintPalette: CAR_PAINT_PRESETS,
    defaultPaintHex: CAR_PAINT_PRESETS[0].hex,
    plateText: 'SUN 777',
    paintBodyGeometry: buildCarPaintGeometry(),
    glassGeometry: buildGlassGeometry(),
    interiorGeometry: buildInteriorAndLinersGeometry(),
    trimGeometry: buildCarbonAeroGeometry(),
    trimMaterial: materials.carbonAero,
    chromeGeometry: buildChromeTrimGeometry(),
    licensePlatesGeometry: buildLicensePlatesGeometry(),
    headlightsGeometry: buildHeadlightsGeometry(),
    taillightsGeometry: buildTaillightsGeometry(),
    brakeCenterGeometry: buildBrakeCenterGeometry(),
    reverseLightsGeometry: buildReverseLightsGeometry(),
    turnLeftGeometry: buildTurnSignalSideGeometry(1),
    turnRightGeometry: buildTurnSignalSideGeometry(-1),
    extraParts: buildSportsCarExtraParts(materials),
    gaugeClusterGeometry: normalizeForMerge(makeBox(0.28, 0.058, 0.015, 0.34, 0.745, 0.48, -0.18, 0, 0)),
    leftDoor: buildSportsCarDoorSide(1, materials),
    rightDoor: buildSportsCarDoorSide(-1, materials),
    steeringWheelPose: { x: 0.34, y: 0.74, z: 0.34, tiltX: -0.32, radius: 0.145 },
    driverSeatPose: { x: 0.33, hipY: 0.48, z: -0.1, reclineRad: 0.26, headroomY: 1.13 },
    headlightHeight: 0.56,
    headlightHalfSpan: 0.72,
    headlightZ: 2.1,
  };
}

/**
 * Physics-ready Procedural Vehicle Rig (`CarRig`) supporting all 5 fleet classes via CarRigAssemblySpec.
 */
export class CarRig {
  public readonly root = new THREE.Group();
  public readonly chassisGroup = new THREE.Group();
  public readonly wheelsGroup = new THREE.Group();
  public readonly wheels: Record<WheelSlotId, WheelRigNode>;
  public readonly wheelList: readonly WheelRigNode[];
  public readonly specs: VehicleSpecs;
  public readonly vehicleType: VehicleClassId;
  public readonly displayName: string;
  public readonly driverSeatPose: DriverSeatPose;
  public readonly steeringWheelPose: SteeringWheelPose;
  public readonly leftDoorPivot = new THREE.Group();
  public readonly rightDoorPivot = new THREE.Group();
  public readonly steeringWheelGroup = new THREE.Group();

  private readonly paintMaterial: THREE.MeshPhysicalMaterial;
  private readonly paintPalette: readonly CarPaintPreset[];
  private readonly optics: CarOpticsMaterials;
  private readonly ownedGeometries: THREE.BufferGeometry[] = [];
  private readonly ownedWheelCache: WheelGeometryCache | null;

  private readonly tireInstanced: THREE.InstancedMesh | null;
  private readonly rimInstanced: THREE.InstancedMesh | null;
  private readonly brakeInstanced: THREE.InstancedMesh | null;
  private readonly skipWheels: boolean;

  private readonly brakeCenterMesh: THREE.Mesh;
  private readonly reverseMesh: THREE.Mesh;
  private readonly turnLeftMesh: THREE.Mesh;
  private readonly turnRightMesh: THREE.Mesh;
  private readonly gaugeClusterMesh: THREE.Mesh | null;
  private readonly headlightBeamMesh: THREE.Mesh;
  private readonly headlightVolumetricGroup = new THREE.Group();
  private readonly headlightFlareGroup = new THREE.Group();
  private readonly hasTaxiSign: boolean;
  private readonly hasGaugeCluster: boolean;
  private readonly spotLights: THREE.SpotLight[] = [];

  // Door spring-damper kinematics (radians, 0 = closed, >0 = open outward)
  private leftDoorAngle = 0;
  private leftDoorVel = 0;
  private leftDoorTarget = 0;
  private rightDoorAngle = 0;
  private rightDoorVel = 0;
  private rightDoorTarget = 0;
  private leftDoorSpec: DoorSideSpec | null = null;
  private rightDoorSpec: DoorSideSpec | null = null;

  // Mutable state (zero allocations per frame)
  private autoHeadlightIntensity = 0;
  private manualHeadlightsOn = false;
  private engineRunning = true;
  private spotLightsEnabled = true;
  private welcomeBlinkTimer = 0;
  private braking = false;
  private reversing = false;
  private turnSignalMode: TurnSignalMode = 'off';
  private demoActive = false;
  private elapsedSec = 0;
  private paintIndex = 0;
  private customPaintPreset: CarPaintPreset | null = null;
  private disposed = false;

  // Scratch matrices & structs reused every frame (0 GC)
  private readonly matSteerScratch = new THREE.Matrix4();
  private readonly matChildScratch = new THREE.Matrix4();
  private readonly matFlipY = new THREE.Matrix4().makeRotationY(Math.PI);
  private readonly matScaleScratch = new THREE.Matrix4();
  private readonly blinkScratch = { leftActive: false, rightActive: false };
  private readonly demoScratch = {
    steerRad: 0,
    spinDeltaRad: 0,
    heave: 0,
    pitch: 0,
    roll: 0,
  };

  constructor(materials: VehicleMaterials, options: SportsCarOptions = {}) {
    const assembly = options.assembly ?? buildSportsCarAssemblySpec(materials);
    const isMobile = options.isMobile ?? false;
    const isSoftwareGl = options.isSoftwareGl ?? false;

    this.vehicleType = assembly.vehicleType;
    this.displayName = assembly.displayName;
    this.specs = assembly.specs;
    this.driverSeatPose = assembly.driverSeatPose;
    this.steeringWheelPose = assembly.steeringWheelPose;
    this.paintPalette =
      assembly.paintPalette.length > 0 ? assembly.paintPalette : CAR_PAINT_PRESETS;
    this.spotLightsEnabled = options.enableSpotLights ?? true;

    const initialHex = options.paintHex ?? assembly.defaultPaintHex;
    const matchedIdx = this.paintPalette.findIndex((p) => p.hex === initialHex);
    this.paintIndex = matchedIdx >= 0 ? matchedIdx : 0;

    this.root.name = assembly.rootName;
    this.chassisGroup.name = 'ChassisGroup';
    this.wheelsGroup.name = 'WheelsGroup';
    this.leftDoorPivot.name = 'LeftDoorPivot';
    this.rightDoorPivot.name = 'RightDoorPivot';
    this.steeringWheelGroup.name = 'SteeringWheelGroup';
    this.root.add(this.chassisGroup);
    this.root.add(this.wheelsGroup);

    this.paintMaterial = materials.createCarPaintMaterial(initialHex, assembly.paintFinish);
    this.optics = materials.createCarOpticsMaterials();
    const plateMat = materials.getLicensePlateMaterial(options.plateText ?? assembly.plateText);

    const addChassisMesh = (
      name: string,
      geo: THREE.BufferGeometry,
      mat: THREE.Material,
      castShadow: boolean,
      receiveShadow: boolean
    ): THREE.Mesh => {
      this.ownedGeometries.push(geo);
      const mesh = new THREE.Mesh(geo, mat);
      mesh.name = name;
      mesh.castShadow = castShadow;
      mesh.receiveShadow = receiveShadow;
      // Static child of chassisGroup: freeze local matrix to eliminate redundant per-frame recomputation
      mesh.matrixAutoUpdate = false;
      mesh.updateMatrix();
      this.chassisGroup.add(mesh);
      return mesh;
    };

    addChassisMesh('CarPaintBody', assembly.paintBodyGeometry, this.paintMaterial, true, true);
    const glassMesh = addChassisMesh(
      'CarTintedGlass',
      assembly.glassGeometry,
      materials.glass,
      false,
      true
    );
    glassMesh.renderOrder = 2;
    addChassisMesh(
      'CarInteriorAndLiners',
      assembly.interiorGeometry,
      materials.interiorDark,
      false,
      true
    );
    addChassisMesh('CarTrim', assembly.trimGeometry, assembly.trimMaterial, true, true);
    addChassisMesh('CarChromeTrim', assembly.chromeGeometry, materials.chromeTrim, false, true);
    addChassisMesh(
      'CarLicensePlates',
      assembly.licensePlatesGeometry,
      plateMat,
      false,
      true
    );

    if (assembly.extraParts) {
      for (const extra of assembly.extraParts) {
        const extraMesh = addChassisMesh(
          extra.name,
          extra.geometry,
          extra.material,
          extra.castShadow,
          extra.receiveShadow
        );
        if (extra.renderOrder !== undefined) {
          extraMesh.renderOrder = extra.renderOrder;
        }
      }
    }

    this.hasTaxiSign = Boolean(assembly.taxiSignGeometry);
    if (assembly.taxiSignGeometry) {
      addChassisMesh(
        'TaxiRoofSignLED',
        assembly.taxiSignGeometry,
        this.optics.taxiSign,
        true,
        false
      );
    }

    this.hasGaugeCluster = Boolean(assembly.gaugeClusterGeometry);
    if (assembly.gaugeClusterGeometry) {
      this.gaugeClusterMesh = addChassisMesh(
        'CarGaugeClusterLED',
        assembly.gaugeClusterGeometry,
        this.optics.gaugeCluster,
        false,
        false
      );
      this.gaugeClusterMesh.visible = false;
    } else {
      this.gaugeClusterMesh = null;
    }

    // Mount live articulated left & right front doors
    const attachDoor = (
      side: 'left' | 'right',
      pivot: THREE.Group,
      spec: DoorSideSpec | undefined
    ) => {
      if (!spec) return;
      if (side === 'left') this.leftDoorSpec = spec;
      else this.rightDoorSpec = spec;
      pivot.position.set(spec.hingeX, spec.hingeY, spec.hingeZ);
      this.chassisGroup.add(pivot);

      const addDoorMesh = (
        name: string,
        geo: THREE.BufferGeometry,
        mat: THREE.Material,
        castShadow: boolean,
        renderOrder = 0
      ) => {
        this.ownedGeometries.push(geo);
        const m = new THREE.Mesh(geo, mat);
        m.name = name;
        m.castShadow = castShadow;
        m.receiveShadow = true;
        if (renderOrder > 0) m.renderOrder = renderOrder;
        m.matrixAutoUpdate = false;
        m.updateMatrix();
        pivot.add(m);
      };

      addDoorMesh(`DoorPaint_${side}`, spec.paintGeometry, this.paintMaterial, true);
      if (spec.glassGeometry) {
        addDoorMesh(`DoorGlass_${side}`, spec.glassGeometry, materials.glass, false, 2);
      }
      if (spec.trimGeometry) {
        addDoorMesh(`DoorTrim_${side}`, spec.trimGeometry, assembly.trimMaterial, true);
      }
      if (spec.interiorGeometry) {
        addDoorMesh(`DoorInterior_${side}`, spec.interiorGeometry, materials.interiorDark, false);
      }
      if (spec.extraPart) {
        addDoorMesh(
          spec.extraPart.name,
          spec.extraPart.geometry,
          spec.extraPart.material,
          spec.extraPart.castShadow
        );
      }
    };

    attachDoor('left', this.leftDoorPivot, assembly.leftDoor);
    attachDoor('right', this.rightDoorPivot, assembly.rightDoor);

    // Mount live rotating interior steering wheel (turns smoothly with front wheel steering!)
    const sw = assembly.steeringWheelPose;
    const swPivot = new THREE.Group();
    swPivot.name = 'SteeringWheelMount';
    swPivot.position.set(sw.x, sw.y, sw.z);
    swPivot.rotation.x = sw.tiltX;
    swPivot.add(this.steeringWheelGroup);
    this.chassisGroup.add(swPivot);

    const swRimParts: THREE.BufferGeometry[] = [];
    swRimParts.push(normalizeForMerge(new THREE.TorusGeometry(sw.radius, 0.017, 8, 22)));
    const swHub = new THREE.CylinderGeometry(0.038, 0.04, 0.036, 12);
    swHub.rotateX(Math.PI / 2);
    swRimParts.push(normalizeForMerge(swHub));
    // 3 sporty steering wheel spokes (left, right, bottom)
    swRimParts.push(normalizeForMerge(makeBox(sw.radius * 1.84, 0.022, 0.018, 0, -0.01, -0.004)));
    swRimParts.push(normalizeForMerge(makeBox(0.024, sw.radius * 0.92, 0.018, 0, -sw.radius * 0.48, -0.004)));
    const swGeo = safeMerge(swRimParts);
    this.ownedGeometries.push(swGeo);
    const swMesh = new THREE.Mesh(swGeo, materials.interiorDark);
    swMesh.name = 'SteeringWheelMesh';
    this.steeringWheelGroup.add(swMesh);

    const swBadgeParts: THREE.BufferGeometry[] = [];
    const swBadgeGeo = new THREE.CylinderGeometry(0.018, 0.018, 0.012, 10);
    swBadgeGeo.rotateX(Math.PI / 2);
    swBadgeGeo.translate(0, 0, -0.018);
    swBadgeParts.push(normalizeForMerge(swBadgeGeo));

    // Machined aluminum column shift paddles on sporty vehicles
    if (assembly.vehicleType === 'supercar' || assembly.vehicleType === 'sports') {
      for (const side of [1, -1]) {
        swBadgeParts.push(
          normalizeForMerge(makeBox(0.024, 0.088, 0.008, side * (sw.radius * 0.66), 0.014, 0.026))
        );
      }
      // Red motorsport 12-o'clock top-center steering band
      const markerGeo = new THREE.TorusGeometry(sw.radius, 0.0185, 6, 8, 0.18);
      markerGeo.rotateZ(Math.PI * 0.5 - 0.09);
      this.ownedGeometries.push(markerGeo);
      const markerMesh = new THREE.Mesh(markerGeo, materials.engineRed);
      markerMesh.name = 'SteeringWheelTopMarker';
      this.steeringWheelGroup.add(markerMesh);
    }

    const mergedSwAccent = safeMerge(swBadgeParts);
    this.ownedGeometries.push(mergedSwAccent);
    const swBadgeMesh = new THREE.Mesh(mergedSwAccent, materials.chromeTrim);
    swBadgeMesh.name = 'SteeringWheelEmblem';
    this.steeringWheelGroup.add(swBadgeMesh);

    addChassisMesh(
      'CarHeadlightsLED',
      assembly.headlightsGeometry,
      this.optics.headlightLed,
      false,
      false
    );
    addChassisMesh(
      'CarTaillightsLED',
      assembly.taillightsGeometry,
      this.optics.taillightLed,
      false,
      false
    );
    this.brakeCenterMesh = addChassisMesh(
      'CarBrakeCenterLED',
      assembly.brakeCenterGeometry,
      this.optics.brakeCenterLed,
      false,
      false
    );
    this.brakeCenterMesh.visible = false;
    this.reverseMesh = addChassisMesh(
      'CarReverseLED',
      assembly.reverseLightsGeometry,
      this.optics.reverseLed,
      false,
      false
    );
    this.reverseMesh.visible = false;

    this.turnLeftMesh = addChassisMesh(
      'CarTurnLeftLED',
      assembly.turnLeftGeometry,
      this.optics.turnLeftLed,
      false,
      false
    );
    this.turnLeftMesh.visible = false;
    this.turnRightMesh = addChassisMesh(
      'CarTurnRightLED',
      assembly.turnRightGeometry,
      this.optics.turnRightLed,
      false,
      false
    );
    this.turnRightMesh.visible = false;

    // Grounded contact shadow scaled cleanly to vehicle footprint
    const contactGeo = new THREE.PlaneGeometry(this.specs.width + 0.56, this.specs.length + 0.6);
    contactGeo.rotateX(-Math.PI / 2);
    this.ownedGeometries.push(contactGeo);
    const contactMesh = new THREE.Mesh(contactGeo, materials.contactShadow);
    contactMesh.name = 'CarContactShadow';
    contactMesh.position.set(0, 0.025, 0);
    contactMesh.renderOrder = 1;
    contactMesh.matrixAutoUpdate = false;
    contactMesh.updateMatrix();
    this.root.add(contactMesh);

    // Photorealistic asymmetric low-beam asphalt road projection
    const beamGeo = new THREE.PlaneGeometry(7.8, 24.0);
    beamGeo.rotateX(-Math.PI / 2);
    beamGeo.translate(0, 0, this.specs.halfLength + 11.4);
    this.ownedGeometries.push(beamGeo);
    this.headlightBeamMesh = new THREE.Mesh(beamGeo, this.optics.headlightBeam);
    this.headlightBeamMesh.name = 'CarHeadlightRoadBeam';
    this.headlightBeamMesh.position.set(0, 0.038, 0);
    this.headlightBeamMesh.visible = false;
    this.headlightBeamMesh.renderOrder = 3;
    this.root.add(this.headlightBeamMesh);

    // Subtle 3D volumetric headlight air-haze shafts anchored directly to left/right optics
    const coneLen = 6.2;
    const coneGeo = new THREE.CylinderGeometry(0.075, 0.68, coneLen, 14, 1, true);
    // Align cylinder so narrow apex sits at z=0 and widens along +Z
    coneGeo.rotateX(-Math.PI / 2);
    coneGeo.translate(0, 0, coneLen * 0.5);
    this.ownedGeometries.push(coneGeo);
    this.headlightVolumetricGroup.name = 'CarHeadlightVolumetricCones';
    this.headlightVolumetricGroup.visible = false;

    // Crisp xenon/LED optical lens flare quads directly over each headlight lens
    const flareGeo = new THREE.PlaneGeometry(0.78, 0.42);
    this.ownedGeometries.push(flareGeo);
    this.headlightFlareGroup.name = 'CarHeadlightOpticalFlares';
    this.headlightFlareGroup.visible = false;

    for (const side of [1, -1]) {
      const cone = new THREE.Mesh(coneGeo, this.optics.headlightCone);
      cone.position.set(
        side * assembly.headlightHalfSpan,
        assembly.headlightHeight - 0.02,
        assembly.headlightZ + 0.03
      );
      // Flattened low-beam profile pitched gently downward onto the road surface
      cone.scale.set(1.18, 0.34, 1.0);
      cone.rotation.set(side < 0 ? 0.105 : 0.125, side * 0.032, 0);
      cone.renderOrder = 4;
      cone.matrixAutoUpdate = false;
      cone.updateMatrix();
      this.headlightVolumetricGroup.add(cone);

      const flareFront = new THREE.Mesh(flareGeo, this.optics.headlightFlare);
      flareFront.position.set(
        side * assembly.headlightHalfSpan,
        assembly.headlightHeight,
        assembly.headlightZ + 0.06
      );
      flareFront.renderOrder = 5;
      flareFront.matrixAutoUpdate = false;
      flareFront.updateMatrix();
      this.headlightFlareGroup.add(flareFront);

      const flareAngled = new THREE.Mesh(flareGeo, this.optics.headlightFlare);
      flareAngled.position.set(
        side * assembly.headlightHalfSpan,
        assembly.headlightHeight,
        assembly.headlightZ + 0.06
      );
      flareAngled.rotation.y = side * 0.52;
      flareAngled.renderOrder = 5;
      flareAngled.matrixAutoUpdate = false;
      flareAngled.updateMatrix();
      this.headlightFlareGroup.add(flareAngled);
    }
    this.chassisGroup.add(this.headlightVolumetricGroup);
    this.chassisGroup.add(this.headlightFlareGroup);

    // Desktop SpotLights (strictly enabled ONLY on the active driven car via setSpotLightsEnabled)
    if (!isMobile && !isSoftwareGl) {
      for (const side of [1, -1]) {
        const isRightLamp = side < 0;
        const spot = new THREE.SpotLight(0xf6faff, 0, 54, isRightLamp ? 0.58 : 0.52, 0.72, 1.42);
        spot.castShadow = false;
        spot.position.set(
          side * assembly.headlightHalfSpan,
          assembly.headlightHeight,
          assembly.headlightZ + 0.05
        );
        spot.target.position.set(
          side * (assembly.headlightHalfSpan * 0.78) + (isRightLamp ? -0.9 : 0.0),
          -0.25,
          isRightLamp ? 20.5 : 16.5
        );
        this.chassisGroup.add(spot);
        this.chassisGroup.add(spot.target);
        this.spotLights.push(spot);
      }
    }

    // 4-wheel rig via shared WheelGeometryCache (skipped when RaycastCar drives wheels directly!)
    this.skipWheels = Boolean(options.skipWheels);
    if (this.skipWheels) {
      this.ownedWheelCache = null;
      const makeStub = (id: WheelSlotId, isFront: boolean, isLeft: boolean): WheelRigNode => ({
        id,
        isFront,
        isLeft,
        widthScale: 1,
        basePosition: new THREE.Vector3(),
        steerPivot: new THREE.Group(),
        brakeAssembly: new THREE.Group(),
        wheelSpinGroup: new THREE.Group(),
      });
      this.wheels = {
        FL: makeStub('FL', true, true),
        FR: makeStub('FR', true, false),
        RL: makeStub('RL', false, true),
        RR: makeStub('RR', false, false),
      };
      this.wheelList = [this.wheels.FL, this.wheels.FR, this.wheels.RL, this.wheels.RR];
      this.tireInstanced = null;
      this.rimInstanced = null;
      this.brakeInstanced = null;
    } else {
      const wheelCache = options.wheelGeometryCache ?? new WheelGeometryCache();
      this.ownedWheelCache = options.wheelGeometryCache ? null : wheelCache;
      const wheelRig = buildWheelRig(
        this.root,
        this.wheelsGroup,
        this.specs,
        assembly.wheelStyle,
        materials,
        wheelCache
      );
      this.wheels = wheelRig.wheels;
      this.wheelList = wheelRig.wheelList;
      this.tireInstanced = wheelRig.tireInstanced;
      this.rimInstanced = wheelRig.rimInstanced;
      this.brakeInstanced = wheelRig.brakeInstanced;
      this.syncWheelInstances();
    }

    this.refreshOpticsState();
  }

  public syncWheelInstances(): void {
    if (this.skipWheels || !this.tireInstanced || !this.rimInstanced || !this.brakeInstanced) {
      return;
    }
    for (let i = 0; i < 4; i++) {
      const w = this.wheelList[i];
      w.steerPivot.updateMatrix();
      w.brakeAssembly.updateMatrix();
      w.wheelSpinGroup.updateMatrix();

      this.matSteerScratch.copy(w.steerPivot.matrix);

      this.matChildScratch.multiplyMatrices(this.matSteerScratch, w.brakeAssembly.matrix);
      if (!w.isLeft) {
        this.matChildScratch.multiply(this.matFlipY);
      }
      this.brakeInstanced.setMatrixAt(i, this.matChildScratch);

      this.matChildScratch.multiplyMatrices(this.matSteerScratch, w.wheelSpinGroup.matrix);
      if (!w.isLeft) {
        this.matChildScratch.multiply(this.matFlipY);
      }
      if (w.widthScale !== 1.0) {
        this.matScaleScratch.makeScale(w.widthScale, 1, 1);
        this.matChildScratch.multiply(this.matScaleScratch);
      }
      this.tireInstanced.setMatrixAt(i, this.matChildScratch);
      this.rimInstanced.setMatrixAt(i, this.matChildScratch);
    }

    this.tireInstanced.instanceMatrix.needsUpdate = true;
    this.rimInstanced.instanceMatrix.needsUpdate = true;
    this.brakeInstanced.instanceMatrix.needsUpdate = true;
  }

  public hasActiveAnimations(): boolean {
    if (this.welcomeBlinkTimer > 0 || this.turnSignalMode !== 'off' || this.demoActive) {
      return true;
    }
    if (
      Math.abs(this.leftDoorAngle - this.leftDoorTarget) > 0.001 ||
      Math.abs(this.leftDoorVel) > 0.002 ||
      Math.abs(this.rightDoorAngle - this.rightDoorTarget) > 0.001 ||
      Math.abs(this.rightDoorVel) > 0.002
    ) {
      return true;
    }
    return false;
  }

  public setEngineRunning(running: boolean): void {
    if (this.disposed) return;
    this.engineRunning = running;
    this.refreshOpticsState();
  }

  public setSpotLightsEnabled(enabled: boolean): void {
    if (this.disposed) return;
    this.spotLightsEnabled = enabled;
    this.refreshOpticsState();
  }

  /**
   * Brief double amber unlock flash when the player begins entering this vehicle.
   */
  public triggerWelcomeBlink(): void {
    if (this.disposed) return;
    this.welcomeBlinkTimer = 0.56;
    this.applyTurnSignalBlink();
  }

  public setHeadlights(intensity01: number): void {
    if (this.disposed) return;
    this.autoHeadlightIntensity = THREE.MathUtils.clamp(intensity01, 0, 1);
    this.refreshOpticsState();
  }

  public setManualHeadlights(enabled: boolean): void {
    if (this.disposed) return;
    this.manualHeadlightsOn = enabled;
    this.refreshOpticsState();
  }

  public isManualHeadlightsOn(): boolean {
    return this.manualHeadlightsOn;
  }

  public setBraking(isBraking: boolean): void {
    if (this.disposed) return;
    this.braking = isBraking;
    this.refreshOpticsState();
  }

  public isBraking(): boolean {
    return this.braking;
  }

  public setReversing(isReversing: boolean): void {
    if (this.disposed) return;
    this.reversing = isReversing;
    this.refreshOpticsState();
  }

  public setTurnSignal(mode: TurnSignalMode): void {
    if (this.disposed) return;
    this.turnSignalMode = mode;
    this.applyTurnSignalBlink();
  }

  public getTurnSignal(): TurnSignalMode {
    return this.turnSignalMode;
  }

  /**
   * Sets front steering angle using realistic Ackermann steering geometry
   * (inner wheel turns sharper than outer wheel) and rotates the interior steering wheel.
   */
  public setSteerAngle(radians: number): void {
    if (this.disposed) return;
    const clamped = THREE.MathUtils.clamp(
      radians,
      -this.specs.maxSteerRad,
      this.specs.maxSteerRad
    );
    if (Math.abs(clamped) < 1e-4) {
      this.wheels.FL.steerPivot.rotation.y = 0;
      this.wheels.FR.steerPivot.rotation.y = 0;
    } else {
      const absA = Math.abs(clamped);
      const turnRadius = this.specs.wheelbase / Math.tan(absA);
      const halfTrack = this.specs.frontTrackWidth * 0.5;
      const inner = Math.atan(this.specs.wheelbase / Math.max(0.6, turnRadius - halfTrack));
      const outer = Math.atan(this.specs.wheelbase / (turnRadius + halfTrack));
      if (clamped > 0) {
        // Left turn (+Y): FL (+X) is inner wheel, FR (-X) is outer wheel
        this.wheels.FL.steerPivot.rotation.y = inner;
        this.wheels.FR.steerPivot.rotation.y = outer;
      } else {
        // Right turn (-Y): FR (-X) is inner wheel, FL (+X) is outer wheel
        this.wheels.FL.steerPivot.rotation.y = -outer;
        this.wheels.FR.steerPivot.rotation.y = -inner;
      }
    }
    // Rotate visible interior steering wheel proportionally (~2.6 turns lock-to-lock)
    this.steeringWheelGroup.rotation.z = -clamped * 5.2;
    this.syncWheelInstances();
  }

  /**
   * Applies individual 4-wheel vertical suspension travel offsets (meters relative to rest ride height)
   * so each tire independently tracks curbs, sidewalks, ramps, and body roll inside its wheel arch.
   */
  public setWheelSuspensionOffsets(fl: number, fr: number, rl: number, rr: number): void {
    if (this.disposed) return;
    const maxTravel = Math.min(0.11, this.specs.wheelRadius * 0.28);
    this.wheels.FL.steerPivot.position.y =
      this.wheels.FL.basePosition.y + THREE.MathUtils.clamp(fl, -maxTravel, maxTravel);
    this.wheels.FR.steerPivot.position.y =
      this.wheels.FR.basePosition.y + THREE.MathUtils.clamp(fr, -maxTravel, maxTravel);
    this.wheels.RL.steerPivot.position.y =
      this.wheels.RL.basePosition.y + THREE.MathUtils.clamp(rl, -maxTravel, maxTravel);
    this.wheels.RR.steerPivot.position.y =
      this.wheels.RR.basePosition.y + THREE.MathUtils.clamp(rr, -maxTravel, maxTravel);
    this.syncWheelInstances();
  }

  /**
   * Commands an articulated vehicle door to swing smoothly to targetAngleRad (0 = closed, ~1.08 = open).
   */
  public setDoorTarget(side: 'left' | 'right', targetAngleRad: number, impulseVel = 0): void {
    if (this.disposed) return;
    const clamped = THREE.MathUtils.clamp(targetAngleRad, 0, 1.38);
    if (side === 'left') {
      this.leftDoorTarget = clamped;
      this.leftDoorVel += impulseVel;
    } else {
      this.rightDoorTarget = clamped;
      this.rightDoorVel += impulseVel;
    }
  }

  public setDoorAngleImmediate(side: 'left' | 'right', angleRad: number): void {
    if (this.disposed) return;
    const clamped = THREE.MathUtils.clamp(angleRad, 0, 1.38);
    if (side === 'left') {
      this.leftDoorAngle = clamped;
      this.leftDoorTarget = clamped;
      this.leftDoorVel = 0;
      this.leftDoorPivot.rotation.y = -clamped;
    } else {
      this.rightDoorAngle = clamped;
      this.rightDoorTarget = clamped;
      this.rightDoorVel = 0;
      this.rightDoorPivot.rotation.y = clamped;
    }
  }

  public getDoorAngle(side: 'left' | 'right'): number {
    return side === 'left' ? this.leftDoorAngle : this.rightDoorAngle;
  }

  public getDoorSpec(side: 'left' | 'right'): DoorSideSpec | null {
    return side === 'left' ? this.leftDoorSpec : this.rightDoorSpec;
  }

  public spinWheels(deltaRadians: number): void {
    if (this.disposed || deltaRadians === 0) return;
    for (let i = 0; i < 4; i++) {
      this.wheelList[i].wheelSpinGroup.rotation.x += deltaRadians;
    }
    this.syncWheelInstances();
  }

  public spinAxles(frontDeltaRad: number, rearDeltaRad: number): void {
    if (this.disposed || (frontDeltaRad === 0 && rearDeltaRad === 0)) return;
    this.wheels.FL.wheelSpinGroup.rotation.x += frontDeltaRad;
    this.wheels.FR.wheelSpinGroup.rotation.x += frontDeltaRad;
    this.wheels.RL.wheelSpinGroup.rotation.x += rearDeltaRad;
    this.wheels.RR.wheelSpinGroup.rotation.x += rearDeltaRad;
    this.syncWheelInstances();
  }

  public setSuspensionPose(heave: number, pitch: number, roll: number): void {
    if (this.disposed) return;
    this.chassisGroup.position.y = heave;
    this.chassisGroup.rotation.x = pitch;
    this.chassisGroup.rotation.z = roll;
  }

  public setPaintColor(hex: number, customName?: string): void {
    if (this.disposed) return;
    this.paintMaterial.color.setHex(hex);
    const idx = this.paintPalette.findIndex((p) => p.hex === hex);
    if (idx >= 0 && !customName) {
      this.paintIndex = idx;
      this.customPaintPreset = null;
    } else {
      const cssHex = `#${(hex & 0xffffff).toString(16).padStart(6, '0')}`;
      this.customPaintPreset = {
        id: `custom_${(hex & 0xffffff).toString(16).padStart(6, '0')}`,
        name: customName ?? (idx >= 0 ? this.paintPalette[idx].name : 'Custom'),
        hex,
        cssHex,
      };
    }
  }

  public cyclePaintColor(): CarPaintPreset {
    this.customPaintPreset = null;
    this.paintIndex = (this.paintIndex + 1) % this.paintPalette.length;
    const preset = this.paintPalette[this.paintIndex];
    this.setPaintColor(preset.hex);
    return preset;
  }

  public getCurrentPaintPreset(): CarPaintPreset {
    return this.customPaintPreset ?? this.paintPalette[this.paintIndex];
  }

  public setDemoMode(active: boolean): void {
    if (this.disposed) return;
    this.demoActive = active;
    if (!active) {
      this.setSteerAngle(0);
      this.setSuspensionPose(0, 0, 0);
    }
  }

  public isDemoMode(): boolean {
    return this.demoActive;
  }

  public update(dt: number): void {
    if (this.disposed) return;
    if (dt > 0) {
      this.elapsedSec += dt;
    }

    if (this.welcomeBlinkTimer > 0 && dt > 0) {
      this.welcomeBlinkTimer = Math.max(0, this.welcomeBlinkTimer - dt);
      this.applyTurnSignalBlink();
    } else if (this.turnSignalMode !== 'off') {
      this.applyTurnSignalBlink();
    }

    // Smooth spring-damper articulated door hinge simulation (0 GC)
    if (dt > 0) {
      const clampedDt = Math.min(dt, 0.05);
      const stepDoor = (angle: number, vel: number, target: number): [number, number] => {
        if (Math.abs(angle - target) < 0.001 && Math.abs(vel) < 0.002) {
          return [target, 0];
        }
        const k = target < 0.01 ? 84 : 58;
        const c = target < 0.01 ? 14.5 : 11.2;
        const accel = (target - angle) * k - vel * c;
        let nextVel = vel + accel * clampedDt;
        let nextAngle = angle + nextVel * clampedDt;
        if (nextAngle < 0) {
          nextAngle = 0;
          nextVel = 0;
        } else if (nextAngle > 1.38) {
          nextAngle = 1.38;
          nextVel = -nextVel * 0.25;
        }
        return [nextAngle, nextVel];
      };

      if (
        this.leftDoorAngle > 0 ||
        this.leftDoorTarget > 0 ||
        Math.abs(this.leftDoorVel) > 0.001
      ) {
        const [a, v] = stepDoor(this.leftDoorAngle, this.leftDoorVel, this.leftDoorTarget);
        this.leftDoorAngle = a;
        this.leftDoorVel = v;
        // Left (+X) door hinged at front (+Z) swings outward with NEGATIVE Y rotation
        this.leftDoorPivot.rotation.y = -a;
      }

      if (
        this.rightDoorAngle > 0 ||
        this.rightDoorTarget > 0 ||
        Math.abs(this.rightDoorVel) > 0.001
      ) {
        const [a, v] = stepDoor(this.rightDoorAngle, this.rightDoorVel, this.rightDoorTarget);
        this.rightDoorAngle = a;
        this.rightDoorVel = v;
        // Right (-X) door hinged at front (+Z) swings outward with POSITIVE Y rotation
        this.rightDoorPivot.rotation.y = a;
      }
    }

    if (this.demoActive && dt > 0) {
      const demo = computeDemoRigPose(this.elapsedSec, dt, this.demoScratch);
      this.setSteerAngle(demo.steerRad);
      for (let i = 0; i < 4; i++) {
        this.wheelList[i].wheelSpinGroup.rotation.x += demo.spinDeltaRad;
      }
      this.chassisGroup.position.y = demo.heave;
      this.chassisGroup.rotation.x = demo.pitch;
      this.chassisGroup.rotation.z = demo.roll;
      this.syncWheelInstances();
    }
  }

  private refreshOpticsState(): void {
    const activeHeadlight = this.manualHeadlightsOn
      ? 1.0
      : this.engineRunning
        ? this.autoHeadlightIntensity
        : this.autoHeadlightIntensity * 0.45;

    const drlBase = this.engineRunning ? 1.05 : 0.25;
    this.optics.headlightLed.emissiveIntensity = drlBase + activeHeadlight * 3.8;

    const showBeams = activeHeadlight > 0.08 && (this.engineRunning || this.manualHeadlightsOn);
    this.headlightBeamMesh.visible = showBeams;
    this.optics.headlightBeam.opacity = showBeams ? 0.16 + activeHeadlight * 0.44 : 0;

    this.headlightVolumetricGroup.visible = showBeams;
    this.optics.headlightCone.opacity = showBeams ? 0.014 + activeHeadlight * 0.052 : 0;

    this.headlightFlareGroup.visible = showBeams;
    this.optics.headlightFlare.opacity = showBeams ? 0.22 + activeHeadlight * 0.58 : 0;

    const spotIntensity = this.spotLightsEnabled && showBeams ? activeHeadlight * 68 : 0;
    for (let i = 0; i < this.spotLights.length; i++) {
      this.spotLights[i].intensity = spotIntensity;
    }

    const tailBase = (this.engineRunning ? 0.4 : 0.15) + activeHeadlight * 1.65;
    this.optics.taillightLed.emissiveIntensity = this.braking ? 4.8 : tailBase;
    this.optics.brakeCenterLed.emissiveIntensity = this.braking ? 4.4 : 0.0;
    this.brakeCenterMesh.visible = this.braking;

    if (this.hasTaxiSign) {
      // Taxi lightbox glows brightly at dusk/night (bloom-ready!) and softly in daylight
      this.optics.taxiSign.emissiveIntensity = 0.28 + this.autoHeadlightIntensity * 2.55;
    }

    if (this.hasGaugeCluster && this.gaugeClusterMesh) {
      this.gaugeClusterMesh.visible = this.engineRunning;
      this.optics.gaugeCluster.emissiveIntensity = this.engineRunning
        ? 0.95 + this.autoHeadlightIntensity * 1.15
        : 0.0;
    }

    this.reverseMesh.visible = this.reversing;
    this.optics.reverseLed.emissiveIntensity = this.reversing ? 3.4 : 0.0;
  }

  private applyTurnSignalBlink(): void {
    if (this.welcomeBlinkTimer > 0) {
      const pulse = Math.floor(this.welcomeBlinkTimer / 0.14) % 2 === 0;
      const intensity = pulse ? 3.8 : 0.0;
      this.optics.turnLeftLed.emissiveIntensity = intensity;
      this.optics.turnRightLed.emissiveIntensity = intensity;
      this.turnLeftMesh.visible = pulse;
      this.turnRightMesh.visible = pulse;
      return;
    }

    const blink = computeTurnSignalBlink(
      this.elapsedSec,
      this.turnSignalMode,
      this.blinkScratch
    );
    this.optics.turnLeftLed.emissiveIntensity = blink.leftActive ? 3.8 : 0.0;
    this.optics.turnRightLed.emissiveIntensity = blink.rightActive ? 3.8 : 0.0;
    this.turnLeftMesh.visible = blink.leftActive;
    this.turnRightMesh.visible = blink.rightActive;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    for (const geo of this.ownedGeometries) {
      geo.dispose();
    }
    this.ownedGeometries.length = 0;

    this.ownedWheelCache?.dispose();
    this.paintMaterial.dispose();
    this.optics.dispose();

    this.chassisGroup.clear();
    this.wheelsGroup.clear();
    this.root.clear();
    this.root.parent?.remove(this.root);
  }
}

/**
 * Legacy helper constructing the hero supercar with cached VehicleMaterials.
 */
export class SportsCarBuilder {
  private readonly materials: VehicleMaterials;

  constructor(materials: VehicleMaterials) {
    this.materials = materials;
  }

  public build(options: SportsCarOptions = {}): CarRig {
    return new CarRig(this.materials, options);
  }
}
