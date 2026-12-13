import * as THREE from 'three';
import {
  type CarRigAssemblySpec,
  type DoorSideSpec,
  type ExtraChassisPart,
  buildSportsCarAssemblySpec,
  extrudeSideProfile,
  makeBox,
  makeSlopedSlab,
  normalizeForMerge,
  safeMerge,
} from './SportsCarBuilder';
import { buildSupercarAssemblySpec } from './SupercarBuilder';
import {
  SEDAN_SPECS,
  SUV_SPECS,
  TAXI_SPECS,
  VAN_SPECS,
  VEHICLE_CATALOG,
  type VehicleClassId,
} from './VehicleCatalog';
import type { VehicleMaterials } from './VehicleMaterials';

// ──────────────────────────────────────────────────────────────────────────────
// Shared Interior & Wheel-Well Helper
// ──────────────────────────────────────────────────────────────────────────────

function buildCabinInterior(
  specs: {
    frontAxleZ: number;
    rearAxleZ: number;
    wheelRadius: number;
    halfWidth: number;
    clearance: number;
    length: number;
  },
  floorY: number,
  seatZFront: number,
  seatZRear: number | null,
  dashZ: number,
  dashY: number,
  cabinWidth: number
): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const halfTrackInboard = specs.halfWidth - 0.31;

  // Dashboard & driver binnacle
  parts.push(normalizeForMerge(makeBox(cabinWidth, 0.2, 0.34, 0, dashY, dashZ, -0.1, 0, 0)));
  parts.push(normalizeForMerge(makeBox(0.36, 0.1, 0.16, 0.34, dashY + 0.1, dashZ - 0.06)));

  // Steering column (rotating steering wheel is mounted dynamically on CarRig!)
  const col = new THREE.CylinderGeometry(0.028, 0.034, 0.28, 8);
  col.rotateX(Math.PI / 2 - 0.28);
  col.translate(0.34, dashY + 0.04, dashZ - 0.12);
  parts.push(normalizeForMerge(col));

  // Center console shifter + interior rearview mirror
  parts.push(normalizeForMerge(makeBox(0.22, 0.2, 0.92, 0, floorY + 0.18, seatZFront + 0.15)));
  parts.push(normalizeForMerge(makeBox(0.18, 0.046, 0.026, 0, dashY + 0.44, dashZ - 0.16)));

  // Front seats
  for (const sx of [0.34, -0.34]) {
    parts.push(normalizeForMerge(makeBox(0.46, 0.12, 0.46, sx, floorY + 0.12, seatZFront)));
    parts.push(
      normalizeForMerge(makeBox(0.44, 0.56, 0.12, sx, floorY + 0.42, seatZFront - 0.2, -0.18, 0, 0))
    );
    parts.push(
      normalizeForMerge(makeBox(0.24, 0.18, 0.09, sx, floorY + 0.74, seatZFront - 0.26, -0.12, 0, 0))
    );
  }

  // Rear bench seat (sedan, taxi, SUV)
  if (seatZRear !== null) {
    parts.push(
      normalizeForMerge(makeBox(cabinWidth * 0.92, 0.14, 0.48, 0, floorY + 0.14, seatZRear))
    );
    parts.push(
      normalizeForMerge(
        makeBox(cabinWidth * 0.92, 0.54, 0.12, 0, floorY + 0.44, seatZRear - 0.22, -0.16, 0, 0)
      )
    );
  }

  // Deep dark inner wheel-well backing liners strictly inboard of tires & above floor pan
  const linerR = specs.wheelRadius + 0.03;
  const linerH = linerR * 0.92;
  const linerCenterY = Math.max(specs.clearance + linerH * 0.5 + 0.04, specs.wheelRadius + linerR * 0.34);
  for (const side of [1, -1]) {
    parts.push(
      normalizeForMerge(
        makeBox(0.06, linerH, linerR * 1.78, side * halfTrackInboard, linerCenterY, specs.frontAxleZ)
      )
    );
    parts.push(
      normalizeForMerge(
        makeBox(0.06, linerH, linerR * 1.78, side * halfTrackInboard, linerCenterY, specs.rearAxleZ)
      )
    );
  }

  // Underbody flat floor pan
  parts.push(
    normalizeForMerge(
      makeBox(specs.halfWidth * 1.56, 0.05, specs.length * 0.88, 0, specs.clearance + 0.03, 0)
    )
  );

  return safeMerge(parts);
}

// ──────────────────────────────────────────────────────────────────────────────
// 1. CITY SEDAN & TAXI BASE (Classic 3-Box 4-Door Executive Silhouette)
// ──────────────────────────────────────────────────────────────────────────────

function buildSedanOrTaxiAssembly(
  materials: VehicleMaterials,
  isTaxi: boolean
): CarRigAssemblySpec {
  const def = isTaxi ? VEHICLE_CATALOG.taxi : VEHICLE_CATALOG.sedan;
  const specs = isTaxi ? TAXI_SPECS : SEDAN_SPECS;
  const zF = specs.frontAxleZ; // +1.42
  const zR = specs.rearAxleZ; // -1.40
  const rW = specs.wheelRadius; // 0.34

  // --- Paint Body (3-box sedan: clear hood, roomy 4-door cabin, distinct protruding trunk) ---
  const paintParts: THREE.BufferGeometry[] = [];

  // Center monocoque spine (width 1.18m + bevel)
  const centerShape = new THREE.Shape();
  centerShape.moveTo(2.3, 0.26);
  centerShape.quadraticCurveTo(2.36, 0.52, 2.22, 0.72); // crisp vertical sedan nose
  centerShape.quadraticCurveTo(1.78, 0.82, 1.06, 0.88); // long executive hood
  centerShape.lineTo(0.92, 0.9); // cowl
  // Recessed cockpit interior well
  centerShape.lineTo(0.78, 0.56);
  centerShape.lineTo(-1.12, 0.56);
  // Distinct 3-box protruding trunk deck
  centerShape.lineTo(-1.26, 0.94);
  centerShape.lineTo(-2.22, 0.9);
  centerShape.quadraticCurveTo(-2.34, 0.84, -2.34, 0.44); // vertical rear deck
  centerShape.lineTo(-2.22, 0.25);
  centerShape.lineTo(2.18, 0.24);
  centerShape.closePath();
  paintParts.push(normalizeForMerge(extrudeSideProfile(centerShape, 1.22, 0, 0.045, 0.03, 3, 16)));

  // Left & right 4-door fenders with semicircular wheel-arch cutouts + front doorway opening
  const fenderShape = new THREE.Shape();
  fenderShape.moveTo(2.26, 0.27);
  fenderShape.quadraticCurveTo(2.33, 0.54, 2.2, 0.74);
  fenderShape.quadraticCurveTo(1.76, 0.85, 1.04, 0.89);
  fenderShape.lineTo(0.86, 0.895);
  // Recessed front doorway sill opening (z = +0.86 .. -0.14)
  fenderShape.lineTo(0.86, 0.34);
  fenderShape.lineTo(-0.14, 0.34);
  fenderShape.lineTo(-0.14, 0.91);
  fenderShape.lineTo(-1.25, 0.93); // clean horizontal executive beltline
  fenderShape.lineTo(-2.22, 0.89);
  fenderShape.lineTo(-2.31, 0.42);
  fenderShape.lineTo(-2.18, 0.26);
  // Rear arch cutout
  fenderShape.lineTo(zR - 0.4, 0.26);
  fenderShape.absarc(zR, rW, 0.405, Math.PI + 0.22, -0.22, true);
  // Rocker sill
  fenderShape.lineTo(zF - 0.4, 0.25);
  // Front arch cutout
  fenderShape.absarc(zF, rW, 0.405, Math.PI + 0.22, -0.22, true);
  fenderShape.lineTo(2.26, 0.27);
  fenderShape.closePath();

  paintParts.push(normalizeForMerge(extrudeSideProfile(fenderShape, 0.28, 0.76, 0.04, 0.028, 3, 18)));
  paintParts.push(
    normalizeForMerge(extrudeSideProfile(fenderShape, 0.28, -0.76, 0.04, 0.028, 3, 18))
  );
  // Sculpted wheel-arch lip beads around front & rear arches
  for (const side of [1, -1]) {
    for (const axleZ of [zF, zR]) {
      const archLip = new THREE.TorusGeometry(0.408, 0.018, 6, 20, Math.PI * 0.92);
      archLip.rotateY(Math.PI / 2);
      archLip.rotateX(Math.PI * 0.04);
      archLip.translate(side * 0.915, rW, axleZ);
      paintParts.push(normalizeForMerge(archLip));
    }
  }

  // Roomy 4-door sedan roof canopy (height 1.44m)
  const roofShape = new THREE.Shape();
  roofShape.moveTo(0.46, 1.38);
  roofShape.quadraticCurveTo(-0.18, 1.445, -0.92, 1.38);
  roofShape.lineTo(-0.96, 1.31);
  roofShape.lineTo(0.44, 1.31);
  roofShape.closePath();
  paintParts.push(normalizeForMerge(extrudeSideProfile(roofShape, 1.18, 0, 0.05, 0.028, 3, 12)));

  // Twin sculpted executive hood power creases + roof shark-fin antenna
  for (const side of [1, -1]) {
    paintParts.push(
      normalizeForMerge(makeBox(0.055, 0.02, 1.06, side * 0.42, 0.84, 1.62, 0.11, side * -0.05, 0))
    );
  }
  const sedanFin = new THREE.Shape();
  sedanFin.moveTo(-0.68, 1.38);
  sedanFin.lineTo(-0.84, 1.455);
  sedanFin.lineTo(-0.88, 1.375);
  sedanFin.closePath();
  paintParts.push(normalizeForMerge(extrudeSideProfile(sedanFin, 0.024, 0, 0.004, 0.004, 1, 4)));

  // A-pillars & C-pillars (mirrors now live on the articulated front doors!)
  for (const side of [1, -1]) {
    // A-pillar
    const aPillar = new THREE.CylinderGeometry(0.032, 0.036, 0.72, 8);
    const pA0 = new THREE.Vector3(side * 0.72, 0.89, 1.0);
    const pA1 = new THREE.Vector3(side * 0.61, 1.38, 0.44);
    const dA = new THREE.Vector3().subVectors(pA1, pA0);
    const mA = new THREE.Vector3().addVectors(pA0, pA1).multiplyScalar(0.5);
    aPillar.applyQuaternion(
      new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dA.normalize())
    );
    aPillar.translate(mA.x, mA.y, mA.z);
    paintParts.push(normalizeForMerge(aPillar));

    // C-pillar
    const cShape = new THREE.Shape();
    cShape.moveTo(-0.84, 1.38);
    cShape.lineTo(-1.38, 0.93);
    cShape.lineTo(-1.54, 0.92);
    cShape.lineTo(-1.02, 1.37);
    cShape.closePath();
    paintParts.push(
      normalizeForMerge(extrudeSideProfile(cShape, 0.13, side * 0.65, 0.025, 0.02, 2, 6))
    );
  }

  // --- Tinted Glass Greenhouse (front door glass lives on articulated doors!) ---
  const glassParts: THREE.BufferGeometry[] = [];
  // Windshield
  glassParts.push(normalizeForMerge(makeSlopedSlab(1.22, 1.42, 0.98, 0.89, 0.44, 1.37, 0.024)));
  // Rear windshield
  glassParts.push(normalizeForMerge(makeSlopedSlab(1.2, 1.38, -1.44, 0.93, -0.92, 1.36, 0.024)));
  // Rear side windows behind B-pillar (-0.14 .. -1.36)
  for (const side of [1, -1]) {
    const winShape = new THREE.Shape();
    winShape.moveTo(-0.14, 0.91);
    winShape.lineTo(-0.14, 1.35);
    winShape.lineTo(-0.88, 1.35);
    winShape.lineTo(-1.36, 0.94);
    winShape.closePath();
    const wGeo = extrudeSideProfile(winShape, 0.024, 0, 0, 0, 1, 6);
    wGeo.translate(0, -0.9, 0);
    wGeo.rotateZ(side * 0.2);
    wGeo.translate(side * 0.75, 0.9, 0);
    glassParts.push(normalizeForMerge(wGeo));
  }

  // --- Articulated Hinged Front Doors (left & right) ---
  const buildSedanDoorSide = (side: 1 | -1): DoorSideSpec => {
    const hingeX = side * 0.895;
    const hingeY = 0.62;
    const hingeZ = 0.86;
    const doorLen = 1.0; // z = +0.86 .. -0.14

    const dPaint: THREE.BufferGeometry[] = [];
    const pShape = new THREE.Shape();
    pShape.moveTo(-0.01, -0.27);
    pShape.lineTo(-0.01, 0.275);
    pShape.lineTo(-doorLen + 0.01, 0.285);
    pShape.lineTo(-doorLen + 0.01, -0.27);
    pShape.closePath();
    dPaint.push(normalizeForMerge(extrudeSideProfile(pShape, 0.085, -side * 0.045, 0.016, 0.012, 2, 6)));
    // Painted mirror pod attached to front corner of door
    dPaint.push(normalizeForMerge(makeBox(0.16, 0.09, 0.11, side * 0.085, 0.33, -0.14)));

    const wShape = new THREE.Shape();
    wShape.moveTo(-0.01, 0.28);
    wShape.lineTo(-0.41, 0.72);
    wShape.lineTo(-doorLen + 0.01, 0.72);
    wShape.lineTo(-doorLen + 0.01, 0.29);
    wShape.closePath();
    const dGlass = extrudeSideProfile(wShape, 0.018, 0, 0, 0, 1, 6);
    dGlass.translate(0, -0.28, 0);
    dGlass.rotateZ(side * 0.2);
    dGlass.translate(-side * 0.062, 0.28, 0);

    const dTrim: THREE.BufferGeometry[] = [];
    dTrim.push(normalizeForMerge(makeBox(0.14, 0.03, 0.06, -side * 0.01, 0.3, -0.14)));
    dTrim.push(normalizeForMerge(makeBox(0.032, 0.032, 0.15, side * 0.024, 0.18, -0.8)));
    dTrim.push(normalizeForMerge(makeBox(0.025, 0.055, doorLen - 0.04, side * 0.022, -0.16, -doorLen * 0.5)));

    const dInt: THREE.BufferGeometry[] = [];
    dInt.push(normalizeForMerge(makeBox(0.055, 0.52, doorLen - 0.05, -side * 0.11, 0.0, -doorLen * 0.5)));
    dInt.push(normalizeForMerge(makeBox(0.065, 0.055, 0.38, -side * 0.145, -0.02, -0.52)));

    let extraPart: ExtraChassisPart | undefined;
    if (isTaxi) {
      const strip = new THREE.PlaneGeometry(doorLen - 0.02, 0.24);
      strip.rotateY(side === 1 ? Math.PI / 2 : -Math.PI / 2);
      strip.translate(side * 0.028, 0.04, -doorLen * 0.5);
      extraPart = {
        name: `TaxiDoorStripe_${side === 1 ? 'left' : 'right'}`,
        geometry: normalizeForMerge(strip),
        material: materials.taxiStripe,
        castShadow: false,
        receiveShadow: true,
      };
    }

    return {
      hingeX,
      hingeY,
      hingeZ,
      doorLength: doorLen,
      handleOffsetY: 0.18,
      handleOffsetZ: -0.8,
      paintGeometry: safeMerge(dPaint),
      glassGeometry: normalizeForMerge(dGlass),
      trimGeometry: safeMerge(dTrim),
      interiorGeometry: safeMerge(dInt),
      extraPart,
    };
  };

  // --- Interior & Wheel-Well Liners ---
  const interiorGeo = buildCabinInterior(specs, 0.48, 0.12, -0.68, 0.76, 0.84, 1.34);

  // --- Trim (bumpers, grille mesh, B-pillars, rear handles, wipers, taxi bumper guards) ---
  const trimParts: THREE.BufferGeometry[] = [];
  // Front radiator grille insert
  trimParts.push(normalizeForMerge(makeBox(0.88, 0.24, 0.08, 0, 0.58, 2.34)));
  // Windshield wipers
  trimParts.push(normalizeForMerge(makeBox(0.48, 0.014, 0.018, 0.24, 0.91, 1.0, 0.45, -0.14, 0.05)));
  trimParts.push(normalizeForMerge(makeBox(0.46, 0.014, 0.018, -0.26, 0.91, 1.0, 0.45, -0.18, 0.06)));
  // Lower front bumper air dam (bigger matte bumper on Taxi for utility feel)
  trimParts.push(
    normalizeForMerge(
      makeBox(1.86, isTaxi ? 0.26 : 0.16, 0.18, 0, isTaxi ? 0.34 : 0.29, 2.31)
    )
  );
  // Rear lower bumper valence
  trimParts.push(
    normalizeForMerge(
      makeBox(1.86, isTaxi ? 0.26 : 0.18, 0.16, 0, isTaxi ? 0.34 : 0.31, -2.32)
    )
  );
  // Rear plate recess + lower diffuser fin strips
  trimParts.push(normalizeForMerge(makeBox(0.54, 0.16, 0.03, 0, 0.58, -2.365)));
  trimParts.push(normalizeForMerge(makeBox(0.5, 0.145, 0.03, 0, 0.36, 2.385)));
  for (const fx of [-0.34, -0.12, 0.12, 0.34]) {
    trimParts.push(normalizeForMerge(makeBox(0.022, 0.11, 0.08, fx, 0.25, -2.36)));
  }

  if (isTaxi) {
    // Authentic urban push-bumper / nudger bar assembly on Taxi front nose + whip antenna
    for (const side of [1, -1]) {
      trimParts.push(normalizeForMerge(makeBox(0.075, 0.42, 0.12, side * 0.44, 0.52, 2.43)));
    }
    trimParts.push(normalizeForMerge(makeBox(0.92, 0.05, 0.06, 0, 0.64, 2.45)));
    trimParts.push(normalizeForMerge(makeBox(0.92, 0.05, 0.06, 0, 0.4, 2.45)));
    // Roof rear radio whip antenna
    const whip = new THREE.CylinderGeometry(0.004, 0.008, 0.55, 6);
    whip.rotateX(-0.18);
    whip.translate(0.52, 1.18, -1.96);
    trimParts.push(normalizeForMerge(whip));
  }

  for (const side of [1, -1]) {
    // B-pillar divider between front & rear doors
    trimParts.push(
      normalizeForMerge(makeBox(0.055, 0.45, 0.11, side * 0.72, 1.13, -0.14, 0, 0, side * 0.2))
    );
    // Rear door handle & rear rubbing strip (front handle + strip live on articulated door!)
    trimParts.push(normalizeForMerge(makeBox(0.03, 0.03, 0.15, side * 0.945, 0.8, -0.78)));
    trimParts.push(normalizeForMerge(makeBox(0.025, 0.055, 0.98, side * 0.942, 0.46, -0.65)));
    // Front headlamp dark housing + lower fog-lamp intake bezel
    trimParts.push(normalizeForMerge(makeBox(0.42, 0.14, 0.14, side * 0.68, 0.68, 2.27)));
    trimParts.push(normalizeForMerge(makeBox(0.28, 0.1, 0.08, side * 0.68, 0.34, 2.34)));
    // Rear taillight housing
    trimParts.push(normalizeForMerge(makeBox(0.48, 0.16, 0.09, side * 0.68, 0.76, -2.33)));
  }

  // --- Chrome Trim (multi-bar executive grille, hood badge, beltline accent, twin exhaust tips) ---
  const chromeParts: THREE.BufferGeometry[] = [];
  chromeParts.push(normalizeForMerge(makeBox(0.94, 0.028, 0.06, 0, 0.71, 2.36)));
  chromeParts.push(normalizeForMerge(makeBox(0.94, 0.028, 0.06, 0, 0.45, 2.36)));
  chromeParts.push(normalizeForMerge(makeBox(0.03, 0.28, 0.06, 0.46, 0.58, 2.36)));
  chromeParts.push(normalizeForMerge(makeBox(0.03, 0.28, 0.06, -0.46, 0.58, 2.36)));
  for (const gy of [0.51, 0.58, 0.645]) {
    chromeParts.push(normalizeForMerge(makeBox(0.88, 0.018, 0.06, 0, gy, 2.37)));
  }
  const badge = new THREE.CylinderGeometry(0.042, 0.042, 0.022, 12);
  badge.rotateX(Math.PI / 2);
  badge.translate(0, 0.58, 2.395);
  chromeParts.push(normalizeForMerge(badge));
  // Rear trunk chrome bar
  chromeParts.push(normalizeForMerge(makeBox(1.12, 0.026, 0.03, 0, 0.72, -2.365)));
  // Twin exhaust tips with rolled lip rings
  for (const ex of [-0.54, 0.54]) {
    const pipe = new THREE.CylinderGeometry(0.044, 0.044, 0.14, 12, 1, true);
    pipe.rotateX(Math.PI / 2);
    pipe.translate(ex, 0.25, -2.38);
    chromeParts.push(normalizeForMerge(pipe));
    const lip = new THREE.TorusGeometry(0.042, 0.007, 6, 12);
    lip.translate(ex, 0.25, -2.445);
    chromeParts.push(normalizeForMerge(lip));
  }
  if (!isTaxi) {
    // Executive chrome window beltline trim + fog lamp surrounds
    for (const side of [1, -1]) {
      chromeParts.push(normalizeForMerge(makeBox(0.02, 0.024, 2.22, side * 0.77, 0.91, -0.22)));
      chromeParts.push(normalizeForMerge(makeBox(0.22, 0.018, 0.02, side * 0.68, 0.39, 2.385)));
    }
  }

  // --- License Plates ---
  const plateParts: THREE.BufferGeometry[] = [];
  const rearPlate = new THREE.PlaneGeometry(0.5, 0.14);
  rearPlate.rotateY(Math.PI);
  rearPlate.translate(0, 0.58, -2.385);
  plateParts.push(normalizeForMerge(rearPlate));
  const frontPlate = new THREE.PlaneGeometry(0.46, 0.13);
  frontPlate.translate(0, 0.36, 2.405);
  plateParts.push(normalizeForMerge(frontPlate));

  // --- Optics ---
  const headParts: THREE.BufferGeometry[] = [];
  const tailParts: THREE.BufferGeometry[] = [];
  const revParts: THREE.BufferGeometry[] = [];
  const turnLParts: THREE.BufferGeometry[] = [];
  const turnRParts: THREE.BufferGeometry[] = [];

  for (const side of [1, -1]) {
    headParts.push(normalizeForMerge(makeBox(0.36, 0.085, 0.06, side * 0.68, 0.69, 2.33)));
    // Lower bumper LED fog lamps
    headParts.push(normalizeForMerge(makeBox(0.16, 0.038, 0.04, side * 0.68, 0.34, 2.385)));
    tailParts.push(normalizeForMerge(makeBox(0.44, 0.085, 0.045, side * 0.68, 0.78, -2.365)));
    tailParts.push(normalizeForMerge(makeBox(0.16, 0.024, 0.04, side * 0.26, 0.77, -2.368)));
    revParts.push(normalizeForMerge(makeBox(0.18, 0.038, 0.04, side * 0.56, 0.71, -2.368)));

    const turnList = side === 1 ? turnLParts : turnRParts;
    turnList.push(normalizeForMerge(makeBox(0.12, 0.045, 0.06, side * 0.84, 0.65, 2.32)));
    turnList.push(normalizeForMerge(makeBox(0.16, 0.042, 0.045, side * 0.8, 0.71, -2.368)));
  }

  const brakeCenterGeo = normalizeForMerge(makeBox(0.44, 0.028, 0.035, 0, 1.31, -0.98));

  // --- Shared Sedan/Taxi Details: Honeycomb Radiator Mesh, Dark Exhaust Bores & Clear Headlight Lenses ---
  const extraParts: ExtraChassisPart[] = [];
  let taxiSignGeometry: THREE.BufferGeometry | undefined;

  const sedanGrille = new THREE.PlaneGeometry(0.86, 0.22);
  sedanGrille.translate(0, 0.58, 2.382);
  extraParts.push({
    name: 'SedanHoneycombGrille',
    geometry: normalizeForMerge(sedanGrille),
    material: materials.grilleMesh,
    castShadow: false,
    receiveShadow: true,
  });

  const sedanExhaustBores: THREE.BufferGeometry[] = [];
  for (const ex of [-0.54, 0.54]) {
    const bore = new THREE.CylinderGeometry(0.035, 0.035, 0.08, 10);
    bore.rotateX(Math.PI / 2);
    bore.translate(ex, 0.25, -2.41);
    sedanExhaustBores.push(normalizeForMerge(bore));
  }
  extraParts.push({
    name: 'SedanExhaustBores',
    geometry: safeMerge(sedanExhaustBores),
    material: materials.exhaustBore,
    castShadow: false,
    receiveShadow: false,
  });

  const sedanLensCovers: THREE.BufferGeometry[] = [];
  for (const side of [1, -1]) {
    sedanLensCovers.push(normalizeForMerge(makeBox(0.4, 0.12, 0.04, side * 0.68, 0.685, 2.352)));
  }
  extraParts.push({
    name: 'SedanHeadlightCovers',
    geometry: safeMerge(sedanLensCovers),
    material: materials.opticLensGlass,
    castShadow: false,
    receiveShadow: false,
    renderOrder: 3,
  });

  if (isTaxi) {
    // Procedural checkerboard + "METRO CAB 408" decal strips on rear doors (front door strips live on hinged doors!)
    const stripeParts: THREE.BufferGeometry[] = [];
    const leftStripe = new THREE.PlaneGeometry(0.98, 0.24);
    leftStripe.rotateY(Math.PI / 2);
    leftStripe.translate(0.952, 0.66, -0.64);
    stripeParts.push(normalizeForMerge(leftStripe));

    const rightStripe = new THREE.PlaneGeometry(0.98, 0.24);
    rightStripe.rotateY(-Math.PI / 2);
    rightStripe.translate(-0.952, 0.66, -0.64);
    stripeParts.push(normalizeForMerge(rightStripe));

    extraParts.push({
      name: 'TaxiCheckerboardStripes',
      geometry: safeMerge(stripeParts),
      material: materials.taxiStripe,
      castShadow: false,
      receiveShadow: true,
    });

    // Sculpted 3D Taxi Roof Lightbox Mount (dark base) + Illuminated "TAXI" Sign Faces
    const mountParts: THREE.BufferGeometry[] = [];
    mountParts.push(normalizeForMerge(makeBox(0.56, 0.045, 0.24, 0, 1.445, -0.1)));
    extraParts.push({
      name: 'TaxiSignBaseMount',
      geometry: safeMerge(mountParts),
      material: materials.mattePlastic,
      castShadow: true,
      receiveShadow: true,
    });

    const signParts: THREE.BufferGeometry[] = [];
    // Sculpted beveled 3D glowing TAXI roof lightbox
    const signCore = new THREE.BoxGeometry(0.52, 0.165, 0.185);
    signCore.translate(0, 1.545, -0.1);
    signParts.push(normalizeForMerge(signCore));
    taxiSignGeometry = safeMerge(signParts);

    // Interior glowing amber taxi fare meter mounted on center dash
    extraParts.push({
      name: 'TaxiDashFareMeter',
      geometry: normalizeForMerge(makeBox(0.12, 0.065, 0.05, 0.0, 0.96, 0.66)),
      material: materials.amberMarker,
      castShadow: false,
      receiveShadow: false,
    });
  }

  return {
    vehicleType: def.type,
    displayName: def.displayName,
    rootName: `VehicleRoot_${def.type}`,
    specs,
    wheelStyle: def.wheelStyle,
    paintFinish: def.paintFinish,
    paintPalette: def.paintPalette,
    defaultPaintHex: def.defaultPaintHex,
    plateText: def.defaultPlate,
    paintBodyGeometry: safeMerge(paintParts),
    glassGeometry: safeMerge(glassParts),
    interiorGeometry: interiorGeo,
    trimGeometry: safeMerge(trimParts),
    trimMaterial: isTaxi ? materials.mattePlastic : materials.carbonAero,
    chromeGeometry: safeMerge(chromeParts),
    licensePlatesGeometry: safeMerge(plateParts),
    headlightsGeometry: safeMerge(headParts),
    taillightsGeometry: safeMerge(tailParts),
    brakeCenterGeometry: brakeCenterGeo,
    reverseLightsGeometry: safeMerge(revParts),
    turnLeftGeometry: safeMerge(turnLParts),
    turnRightGeometry: safeMerge(turnRParts),
    extraParts: extraParts.length > 0 ? extraParts : undefined,
    taxiSignGeometry,
    gaugeClusterGeometry: normalizeForMerge(makeBox(0.3, 0.06, 0.015, 0.34, 0.92, 0.66, -0.1, 0, 0)),
    leftDoor: buildSedanDoorSide(1),
    rightDoor: buildSedanDoorSide(-1),
    steeringWheelPose: { x: 0.34, y: 0.92, z: 0.5, tiltX: -0.28, radius: 0.15 },
    driverSeatPose: { x: 0.34, hipY: 0.6, z: 0.06, reclineRad: 0.18, headroomY: 1.36 },
    headlightHeight: def.headlightHeight,
    headlightHalfSpan: def.headlightHalfSpan,
    headlightZ: def.headlightZ,
  };
}

// ──────────────────────────────────────────────────────────────────────────────
// 2. OFF-ROAD / URBAN SUV (Boxy Tall Silhouette, Big Wheels, Arch Flares, Spare Tire)
// ──────────────────────────────────────────────────────────────────────────────

function buildSuvAssembly(materials: VehicleMaterials): CarRigAssemblySpec {
  const def = VEHICLE_CATALOG.suv;
  const specs = SUV_SPECS;
  const zF = specs.frontAxleZ; // +1.48
  const zR = specs.rearAxleZ; // -1.46
  const rW = specs.wheelRadius; // 0.43

  const paintParts: THREE.BufferGeometry[] = [];

  // Center boxy SUV monocoque spine (high clearance 0.30m, tall upright hood & vertical tailgate)
  const centerShape = new THREE.Shape();
  centerShape.moveTo(2.34, 0.4);
  centerShape.lineTo(2.38, 1.02); // bold upright front nose
  centerShape.lineTo(2.26, 1.14); // squared hood lip
  centerShape.lineTo(1.12, 1.18); // long flat muscular hood
  // Cabin well
  centerShape.lineTo(0.95, 0.72);
  centerShape.lineTo(-1.82, 0.72);
  // Vertical rear tailgate wall
  centerShape.lineTo(-1.98, 1.14);
  centerShape.lineTo(-2.34, 1.12);
  centerShape.lineTo(-2.36, 0.42);
  centerShape.lineTo(-2.15, 0.36);
  centerShape.lineTo(2.15, 0.36);
  centerShape.closePath();
  paintParts.push(normalizeForMerge(extrudeSideProfile(centerShape, 1.38, 0, 0.045, 0.032, 3, 12)));

  // Left & right boxy SUV flanks with generous off-road wheel-arch cutouts + front doorway opening
  const sideShape = new THREE.Shape();
  sideShape.moveTo(2.32, 0.42);
  sideShape.lineTo(2.36, 1.04);
  sideShape.lineTo(2.24, 1.16);
  sideShape.lineTo(0.92, 1.17);
  // Recessed front doorway sill opening (z = +0.92 .. -0.12)
  sideShape.lineTo(0.92, 0.48);
  sideShape.lineTo(-0.12, 0.48);
  sideShape.lineTo(-0.12, 1.175);
  sideShape.lineTo(-2.26, 1.18); // bold straight beltline all the way to tailgate
  sideShape.lineTo(-2.34, 1.1);
  sideShape.lineTo(-2.34, 0.44);
  sideShape.lineTo(-2.12, 0.38);
  // Rear off-road wheel-arch cutout
  sideShape.lineTo(zR - 0.5, 0.38);
  sideShape.absarc(zR, rW, 0.505, Math.PI + 0.12, -0.12, true);
  // High rocker sill
  sideShape.lineTo(zF - 0.5, 0.38);
  // Front off-road wheel-arch cutout
  sideShape.absarc(zF, rW, 0.505, Math.PI + 0.12, -0.12, true);
  sideShape.lineTo(2.32, 0.42);
  sideShape.closePath();
  paintParts.push(normalizeForMerge(extrudeSideProfile(sideShape, 0.28, 0.85, 0.038, 0.025, 2, 16)));
  paintParts.push(
    normalizeForMerge(extrudeSideProfile(sideShape, 0.28, -0.85, 0.038, 0.025, 2, 16))
  );

  // Full-length boxy SUV roof canopy (height 1.82m)
  const roofShape = new THREE.Shape();
  roofShape.moveTo(0.68, 1.78);
  roofShape.lineTo(0.55, 1.83);
  roofShape.lineTo(-2.08, 1.83);
  roofShape.lineTo(-2.22, 1.74);
  roofShape.lineTo(-2.18, 1.68);
  roofShape.lineTo(0.64, 1.68);
  roofShape.closePath();
  paintParts.push(normalizeForMerge(extrudeSideProfile(roofShape, 1.48, 0, 0.048, 0.03, 3, 10)));

  // Upright A-pillars & D-pillars (boxy off-road mirrors live on the articulated doors!)
  for (const side of [1, -1]) {
    // A-pillar
    const aPillar = new THREE.CylinderGeometry(0.038, 0.044, 0.72, 8);
    const p0 = new THREE.Vector3(side * 0.84, 1.15, 1.08);
    const p1 = new THREE.Vector3(side * 0.76, 1.78, 0.64);
    const dir = new THREE.Vector3().subVectors(p1, p0);
    const mid = new THREE.Vector3().addVectors(p0, p1).multiplyScalar(0.5);
    aPillar.applyQuaternion(
      new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize())
    );
    aPillar.translate(mid.x, mid.y, mid.z);
    paintParts.push(normalizeForMerge(aPillar));

    // Sturdy rear D-pillar
    paintParts.push(normalizeForMerge(makeBox(0.14, 0.62, 0.24, side * 0.8, 1.46, -2.14, 0.14, 0, 0)));
  }

  // Sculpted hood power bulge for rugged off-road character
  paintParts.push(normalizeForMerge(makeBox(0.92, 0.045, 0.96, 0, 1.195, 1.66, 0.03, 0, 0)));

  // Painted body-color center cap on rear mounted spare wheel cover
  const spareCap = new THREE.CylinderGeometry(0.32, 0.32, 0.14, 18);
  spareCap.rotateX(Math.PI / 2);
  spareCap.translate(0, 1.02, -2.51);
  paintParts.push(normalizeForMerge(spareCap));

  // --- Tinted SUV Greenhouse (rear side glass only; front door glass moves with door!) ---
  const glassParts: THREE.BufferGeometry[] = [];
  glassParts.push(normalizeForMerge(makeSlopedSlab(1.48, 1.62, 1.06, 1.16, 0.64, 1.76, 0.026)));
  glassParts.push(normalizeForMerge(makeSlopedSlab(1.44, 1.54, -2.3, 1.18, -2.16, 1.75, 0.026)));
  for (const side of [1, -1]) {
    const winShape = new THREE.Shape();
    winShape.moveTo(-0.12, 1.18);
    winShape.lineTo(-0.12, 1.73);
    winShape.lineTo(-2.02, 1.73);
    winShape.lineTo(-2.08, 1.18);
    winShape.closePath();
    const wGeo = extrudeSideProfile(winShape, 0.026, 0, 0, 0, 1, 6);
    wGeo.translate(0, -1.18, 0);
    wGeo.rotateZ(side * 0.12);
    wGeo.translate(side * 0.89, 1.18, 0);
    glassParts.push(normalizeForMerge(wGeo));
  }

  const buildSuvDoorSide = (side: 1 | -1): DoorSideSpec => {
    const hingeX = side * 0.99;
    const hingeY = 0.82;
    const hingeZ = 0.92;
    const doorLen = 1.04; // z = +0.92 .. -0.12

    const dPaint: THREE.BufferGeometry[] = [];
    const pShape = new THREE.Shape();
    pShape.moveTo(-0.01, -0.33);
    pShape.lineTo(-0.01, 0.345);
    pShape.lineTo(-doorLen + 0.01, 0.35);
    pShape.lineTo(-doorLen + 0.01, -0.33);
    pShape.closePath();
    dPaint.push(normalizeForMerge(extrudeSideProfile(pShape, 0.09, -side * 0.048, 0.016, 0.012, 2, 6)));
    // Boxy off-road side mirror mounted on door
    dPaint.push(normalizeForMerge(makeBox(0.19, 0.13, 0.12, side * 0.12, 0.42, -0.12)));

    const wShape = new THREE.Shape();
    wShape.moveTo(-0.01, 0.35);
    wShape.lineTo(-0.28, 0.9);
    wShape.lineTo(-doorLen + 0.01, 0.9);
    wShape.lineTo(-doorLen + 0.01, 0.35);
    wShape.closePath();
    const dGlass = extrudeSideProfile(wShape, 0.02, 0, 0, 0, 1, 6);
    dGlass.translate(0, -0.35, 0);
    dGlass.rotateZ(side * 0.12);
    dGlass.translate(-side * 0.062, 0.35, 0);

    const dTrim: THREE.BufferGeometry[] = [];
    dTrim.push(normalizeForMerge(makeBox(0.038, 0.042, 0.17, side * 0.024, 0.22, -0.82)));
    dTrim.push(normalizeForMerge(makeBox(0.14, 0.032, 0.06, side * 0.01, 0.39, -0.12)));

    const dInt: THREE.BufferGeometry[] = [];
    dInt.push(normalizeForMerge(makeBox(0.055, 0.62, doorLen - 0.05, -side * 0.115, 0.0, -doorLen * 0.5)));
    dInt.push(normalizeForMerge(makeBox(0.065, 0.06, 0.42, -side * 0.15, -0.02, -0.54)));

    const mirrorFace = new THREE.PlaneGeometry(0.16, 0.1);
    mirrorFace.rotateY(Math.PI);
    mirrorFace.translate(side * 0.12, 0.42, -0.184);

    return {
      hingeX,
      hingeY,
      hingeZ,
      doorLength: doorLen,
      handleOffsetY: 0.22,
      handleOffsetZ: -0.82,
      paintGeometry: safeMerge(dPaint),
      glassGeometry: normalizeForMerge(dGlass),
      trimGeometry: safeMerge(dTrim),
      interiorGeometry: safeMerge(dInt),
      extraPart: {
        name: `SuvMirrorGlass_${side === 1 ? 'left' : 'right'}`,
        geometry: normalizeForMerge(mirrorFace),
        material: materials.mirrorGlass,
        castShadow: false,
        receiveShadow: false,
      },
    };
  };

  // --- Interior ---
  const interiorGeo = buildCabinInterior(specs, 0.68, 0.22, -0.78, 0.86, 1.12, 1.54);

  // --- Heavy Matte-Black Plastic Cladding (arch flares, running boards, bumpers, roof rails, spare tire ring) ---
  const trimParts: THREE.BufferGeometry[] = [];
  // Chunky off-road front & rear steel/plastic bumpers with skid plate angle
  trimParts.push(normalizeForMerge(makeBox(2.08, 0.28, 0.24, 0, 0.48, 2.38)));
  trimParts.push(normalizeForMerge(makeBox(2.08, 0.28, 0.22, 0, 0.48, -2.38)));
  // Bold front grille surround & vertical bars
  trimParts.push(normalizeForMerge(makeBox(1.16, 0.36, 0.1, 0, 0.88, 2.39)));
  // Spare tire outer heavy rubber ring mounted on tailgate!
  const spareTire = new THREE.TorusGeometry(0.32, 0.11, 10, 20);
  spareTire.translate(0, 1.02, -2.47);
  trimParts.push(normalizeForMerge(spareTire));

  for (const side of [1, -1]) {
    // Heavy black fender arch flares (front + rear!)
    for (const axleZ of [zF, zR]) {
      const flareShape = new THREE.Shape();
      flareShape.absarc(axleZ, rW, 0.56, 0.05, Math.PI - 0.05, false);
      flareShape.absarc(axleZ, rW, 0.485, Math.PI - 0.05, 0.05, true);
      flareShape.closePath();
      trimParts.push(
        normalizeForMerge(extrudeSideProfile(flareShape, 0.11, side * 1.0, 0.015, 0.012, 2, 16))
      );
    }
    // Side running boards / rock sliders between arches
    trimParts.push(normalizeForMerge(makeBox(0.22, 0.075, 1.92, side * 1.01, 0.36, 0.01)));
    // Blacked-out B-pillar & C-pillar window dividers
    trimParts.push(normalizeForMerge(makeBox(0.06, 0.56, 0.12, side * 0.87, 1.46, -0.12)));
    trimParts.push(normalizeForMerge(makeBox(0.06, 0.56, 0.14, side * 0.87, 1.46, -1.16)));
    // Roof luggage rails + twin crossbars!
    trimParts.push(normalizeForMerge(makeBox(0.055, 0.055, 2.38, side * 0.64, 1.88, -0.78)));
    trimParts.push(normalizeForMerge(makeBox(0.055, 0.08, 0.09, side * 0.64, 1.83, 0.32)));
    trimParts.push(normalizeForMerge(makeBox(0.055, 0.08, 0.09, side * 0.64, 1.83, -1.9)));
    // Rear door handle + headlamp/taillight buckets (front handle lives on articulated door!)
    trimParts.push(normalizeForMerge(makeBox(0.035, 0.04, 0.17, side * 1.03, 1.04, -0.84)));
    trimParts.push(normalizeForMerge(makeBox(0.38, 0.22, 0.12, side * 0.78, 0.94, 2.36)));
    trimParts.push(normalizeForMerge(makeBox(0.18, 0.42, 0.1, side * 0.88, 0.98, -2.36)));
  }
  // Windshield wipers + roof crossbars + expedition roof LED bar housing + front A-bar bullbar
  trimParts.push(normalizeForMerge(makeBox(0.52, 0.016, 0.02, 0.28, 1.19, 1.07, 0.35, -0.14, 0.04)));
  trimParts.push(normalizeForMerge(makeBox(0.5, 0.016, 0.02, -0.28, 1.19, 1.07, 0.35, -0.18, 0.05)));
  trimParts.push(normalizeForMerge(makeBox(1.32, 0.038, 0.07, 0, 1.89, -0.18)));
  trimParts.push(normalizeForMerge(makeBox(1.32, 0.038, 0.07, 0, 1.89, -1.32)));
  // Matte hood power-bulge heat vent + expedition roof LED lightbar housing + rear tow hitch
  trimParts.push(normalizeForMerge(makeBox(0.52, 0.024, 0.2, 0, 1.225, 1.64)));
  trimParts.push(normalizeForMerge(makeBox(1.06, 0.068, 0.08, 0, 1.88, 0.44)));
  trimParts.push(normalizeForMerge(makeBox(0.14, 0.1, 0.16, 0, 0.34, -2.52)));
  // Heavy tubular front off-road bullbar (A-bar) + rear mudflaps behind all 4 wheels
  for (const side of [1, -1]) {
    const barLeg = new THREE.CylinderGeometry(0.03, 0.03, 0.56, 8);
    barLeg.rotateZ(side * 0.14);
    barLeg.translate(side * 0.52, 0.72, 2.52);
    trimParts.push(normalizeForMerge(barLeg));
    // Front & rear rubber mudflaps
    trimParts.push(normalizeForMerge(makeBox(0.28, 0.22, 0.026, side * 0.88, 0.26, zF - 0.48)));
    trimParts.push(normalizeForMerge(makeBox(0.28, 0.24, 0.026, side * 0.88, 0.27, zR - 0.48)));
    // Round bullbar auxiliary foglamp housings
    const auxPod = new THREE.CylinderGeometry(0.078, 0.07, 0.07, 12);
    auxPod.rotateX(Math.PI / 2);
    auxPod.translate(side * 0.3, 0.76, 2.54);
    trimParts.push(normalizeForMerge(auxPod));
  }
  const bullTop = new THREE.CylinderGeometry(0.032, 0.032, 0.98, 8);
  bullTop.rotateZ(Math.PI / 2);
  bullTop.translate(0, 0.96, 2.52);
  trimParts.push(normalizeForMerge(bullTop));
  const bullMid = new THREE.CylinderGeometry(0.024, 0.024, 1.04, 8);
  bullMid.rotateZ(Math.PI / 2);
  bullMid.translate(0, 0.68, 2.53);
  trimParts.push(normalizeForMerge(bullMid));

  // --- Chrome / Silver Skid Plate, Spare Wheel Rim Ring & Vertical Grille Bars ---
  const chromeParts: THREE.BufferGeometry[] = [];
  // Silver front under-bumper skid plate + spare tire stainless bezel ring
  chromeParts.push(normalizeForMerge(makeBox(1.22, 0.14, 0.16, 0, 0.37, 2.43, 0.36, 0, 0)));
  const spareRing = new THREE.TorusGeometry(0.32, 0.014, 6, 20);
  spareRing.translate(0, 1.02, -2.575);
  chromeParts.push(normalizeForMerge(spareRing));
  // 5 bold vertical Jeep/Rover-style grille slots
  for (let i = -2; i <= 2; i++) {
    chromeParts.push(normalizeForMerge(makeBox(0.045, 0.32, 0.05, i * 0.2, 0.88, 2.43)));
  }
  chromeParts.push(normalizeForMerge(makeBox(1.12, 0.035, 0.05, 0, 1.04, 2.43)));
  chromeParts.push(normalizeForMerge(makeBox(1.12, 0.035, 0.05, 0, 0.72, 2.43)));

  // --- Plates ---
  const plateParts: THREE.BufferGeometry[] = [];
  const rearPlate = new THREE.PlaneGeometry(0.46, 0.14);
  rearPlate.rotateY(Math.PI);
  rearPlate.translate(0.55, 0.72, -2.41);
  plateParts.push(normalizeForMerge(rearPlate));
  const frontPlate = new THREE.PlaneGeometry(0.46, 0.13);
  frontPlate.translate(0, 0.52, 2.51);
  plateParts.push(normalizeForMerge(frontPlate));

  // --- Optics ---
  const headParts: THREE.BufferGeometry[] = [];
  const tailParts: THREE.BufferGeometry[] = [];
  const revParts: THREE.BufferGeometry[] = [];
  const turnLParts: THREE.BufferGeometry[] = [];
  const turnRParts: THREE.BufferGeometry[] = [];

  for (const side of [1, -1]) {
    headParts.push(normalizeForMerge(makeBox(0.3, 0.14, 0.06, side * 0.78, 0.96, 2.41)));
    // Auxiliary round off-road bullbar fog lamp lenses
    const fogLens = new THREE.CylinderGeometry(0.062, 0.062, 0.02, 12);
    fogLens.rotateX(Math.PI / 2);
    fogLens.translate(side * 0.3, 0.76, 2.58);
    headParts.push(normalizeForMerge(fogLens));
    tailParts.push(normalizeForMerge(makeBox(0.14, 0.32, 0.05, side * 0.88, 1.04, -2.405)));
    revParts.push(normalizeForMerge(makeBox(0.12, 0.075, 0.045, side * 0.88, 0.83, -2.405)));
    const tList = side === 1 ? turnLParts : turnRParts;
    tList.push(normalizeForMerge(makeBox(0.12, 0.06, 0.06, side * 0.92, 0.86, 2.4)));
    tList.push(normalizeForMerge(makeBox(0.12, 0.06, 0.045, side * 0.88, 0.92, -2.408)));
  }
  // Roof expedition LED lightbar strip
  headParts.push(normalizeForMerge(makeBox(0.96, 0.038, 0.024, 0, 1.88, 0.485)));

  // Twin red recovery tow hooks on SUV front bumper
  const towHookParts: THREE.BufferGeometry[] = [];
  for (const side of [1, -1]) {
    const hook = new THREE.TorusGeometry(0.034, 0.011, 6, 12);
    hook.rotateY(Math.PI / 2);
    hook.translate(side * 0.56, 0.42, 2.52);
    towHookParts.push(normalizeForMerge(hook));
  }
  const suvGrille = new THREE.PlaneGeometry(1.12, 0.32);
  suvGrille.translate(0, 0.88, 2.442);
  const suvLensCovers: THREE.BufferGeometry[] = [];
  for (const side of [1, -1]) {
    suvLensCovers.push(normalizeForMerge(makeBox(0.34, 0.18, 0.04, side * 0.78, 0.94, 2.432)));
  }

  const suvExtraParts: ExtraChassisPart[] = [
    {
      name: 'SuvFrontRecoveryHooks',
      geometry: safeMerge(towHookParts),
      material: materials.engineRed,
      castShadow: false,
      receiveShadow: true,
    },
    {
      name: 'SuvHoneycombGrille',
      geometry: normalizeForMerge(suvGrille),
      material: materials.grilleMesh,
      castShadow: false,
      receiveShadow: true,
    },
    {
      name: 'SuvHeadlightCovers',
      geometry: safeMerge(suvLensCovers),
      material: materials.opticLensGlass,
      castShadow: false,
      receiveShadow: false,
      renderOrder: 3,
    },
  ];

  const brakeCenterGeo = normalizeForMerge(makeBox(0.42, 0.035, 0.04, 0, 1.78, -2.23));

  return {
    vehicleType: def.type,
    displayName: def.displayName,
    rootName: 'VehicleRoot_suv',
    specs,
    wheelStyle: def.wheelStyle,
    paintFinish: def.paintFinish,
    paintPalette: def.paintPalette,
    defaultPaintHex: def.defaultPaintHex,
    plateText: def.defaultPlate,
    paintBodyGeometry: safeMerge(paintParts),
    glassGeometry: safeMerge(glassParts),
    interiorGeometry: interiorGeo,
    trimGeometry: safeMerge(trimParts),
    trimMaterial: materials.mattePlastic,
    chromeGeometry: safeMerge(chromeParts),
    licensePlatesGeometry: safeMerge(plateParts),
    headlightsGeometry: safeMerge(headParts),
    taillightsGeometry: safeMerge(tailParts),
    brakeCenterGeometry: brakeCenterGeo,
    reverseLightsGeometry: safeMerge(revParts),
    turnLeftGeometry: safeMerge(turnLParts),
    turnRightGeometry: safeMerge(turnRParts),
    extraParts: suvExtraParts,
    gaugeClusterGeometry: normalizeForMerge(makeBox(0.34, 0.065, 0.016, 0.34, 1.2, 0.75, -0.1, 0, 0)),
    leftDoor: buildSuvDoorSide(1),
    rightDoor: buildSuvDoorSide(-1),
    steeringWheelPose: { x: 0.34, y: 1.2, z: 0.6, tiltX: -0.28, radius: 0.16 },
    driverSeatPose: { x: 0.34, hipY: 0.82, z: 0.16, reclineRad: 0.16, headroomY: 1.72 },
    headlightHeight: def.headlightHeight,
    headlightHalfSpan: def.headlightHalfSpan,
    headlightZ: def.headlightZ,
  };
}

// ──────────────────────────────────────────────────────────────────────────────
// 3. COMMERCIAL DELIVERY VAN (Tall High-Roof Box, Short Nose, "METRO CARGO" Livery)
// ──────────────────────────────────────────────────────────────────────────────

function buildVanAssembly(materials: VehicleMaterials): CarRigAssemblySpec {
  const def = VEHICLE_CATALOG.van;
  const specs = VAN_SPECS;
  const zF = specs.frontAxleZ; // +1.62
  const zR = specs.rearAxleZ; // -1.54
  const rW = specs.wheelRadius; // 0.37

  const paintParts: THREE.BufferGeometry[] = [];

  // 1. Short Sloped Front Nose + Tall Windowless Rear Cargo Box (height 2.28m!)
  const centerShape = new THREE.Shape();
  centerShape.moveTo(2.5, 0.36);
  centerShape.lineTo(2.54, 0.94); // short commercial nose
  centerShape.quadraticCurveTo(2.44, 1.18, 2.02, 1.32); // short sloped hood
  // Front cab recess
  centerShape.lineTo(1.88, 0.72);
  centerShape.lineTo(0.68, 0.72);
  // Solid cargo bulkhead rising cleanly to full van roof height (2.26m)
  centerShape.lineTo(0.62, 2.24);
  centerShape.lineTo(-2.46, 2.24);
  centerShape.quadraticCurveTo(-2.58, 2.22, -2.58, 2.06);
  centerShape.lineTo(-2.58, 0.38);
  centerShape.lineTo(-2.36, 0.32);
  centerShape.lineTo(2.34, 0.32);
  centerShape.closePath();
  paintParts.push(normalizeForMerge(extrudeSideProfile(centerShape, 1.44, 0, 0.048, 0.032, 3, 12)));

  // 2. Front Cab Roof Cap + sculpted aerodynamic roof wind fairing over driver compartment
  const cabRoofShape = new THREE.Shape();
  cabRoofShape.moveTo(1.52, 2.16);
  cabRoofShape.quadraticCurveTo(1.22, 2.26, 0.56, 2.26);
  cabRoofShape.lineTo(0.56, 2.12);
  cabRoofShape.lineTo(1.48, 2.08);
  cabRoofShape.closePath();
  paintParts.push(normalizeForMerge(extrudeSideProfile(cabRoofShape, 1.72, 0, 0.045, 0.03, 2, 10)));
  // Aerodynamic cab top spoiler/deflector lip
  paintParts.push(normalizeForMerge(makeBox(1.52, 0.08, 0.24, 0, 2.29, 0.76, -0.26, 0, 0)));

  // 3. Left & Right Lower Body Flanks + Tall Solid Cargo Side Walls with Front Cab Doorway Opening
  const sideWallShape = new THREE.Shape();
  sideWallShape.moveTo(2.48, 0.38);
  sideWallShape.lineTo(2.52, 0.96);
  sideWallShape.lineTo(2.0, 1.3);
  sideWallShape.lineTo(1.86, 1.3);
  // Front cab doorway cutout (z = +1.86 .. +0.68)
  sideWallShape.lineTo(1.86, 0.44);
  sideWallShape.lineTo(0.68, 0.44);
  sideWallShape.lineTo(0.66, 1.3); // bottom of front cab bulkhead
  sideWallShape.lineTo(0.62, 2.22); // tall vertical solid cargo body starts right behind front doors!
  sideWallShape.lineTo(-2.52, 2.22);
  sideWallShape.lineTo(-2.56, 0.4);
  sideWallShape.lineTo(-2.34, 0.34);
  // Rear arch cutout
  sideWallShape.lineTo(zR - 0.44, 0.34);
  sideWallShape.absarc(zR, rW, 0.445, Math.PI + 0.16, -0.16, true);
  // Cargo sill
  sideWallShape.lineTo(zF - 0.44, 0.34);
  // Front arch cutout
  sideWallShape.absarc(zF, rW, 0.445, Math.PI + 0.16, -0.16, true);
  sideWallShape.lineTo(2.48, 0.38);
  sideWallShape.closePath();

  paintParts.push(
    normalizeForMerge(extrudeSideProfile(sideWallShape, 0.25, 0.87, 0.036, 0.025, 2, 16))
  );
  paintParts.push(
    normalizeForMerge(extrudeSideProfile(sideWallShape, 0.25, -0.87, 0.036, 0.025, 2, 16))
  );

  // Stamped horizontal reinforcement ribs on cargo flanks + A-pillars
  for (const side of [1, -1]) {
    const aPillar = new THREE.CylinderGeometry(0.038, 0.044, 0.96, 8);
    const p0 = new THREE.Vector3(side * 0.88, 1.28, 1.98);
    const p1 = new THREE.Vector3(side * 0.84, 2.14, 1.48);
    const dir = new THREE.Vector3().subVectors(p1, p0);
    const mid = new THREE.Vector3().addVectors(p0, p1).multiplyScalar(0.5);
    aPillar.applyQuaternion(
      new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize())
    );
    aPillar.translate(mid.x, mid.y, mid.z);
    paintParts.push(normalizeForMerge(aPillar));

    // Stamped sheet-metal cargo side ribs for unmistakable commercial van detail
    paintParts.push(normalizeForMerge(makeBox(0.03, 0.045, 2.86, side * 1.015, 2.02, -0.98)));
    paintParts.push(normalizeForMerge(makeBox(0.03, 0.045, 2.86, side * 1.015, 1.22, -0.98)));
  }

  // --- Glass (tall upright windshield; front cab door windows live on articulated cab doors!) ---
  const glassParts: THREE.BufferGeometry[] = [];
  glassParts.push(normalizeForMerge(makeSlopedSlab(1.66, 1.76, 1.98, 1.28, 1.48, 2.13, 0.026)));

  const buildVanDoorSide = (side: 1 | -1): DoorSideSpec => {
    const hingeX = side * 0.99;
    const hingeY = 0.87;
    const hingeZ = 1.86;
    const doorLen = 1.18; // z = +1.86 .. +0.68

    const dPaint: THREE.BufferGeometry[] = [];
    const pShape = new THREE.Shape();
    pShape.moveTo(-0.01, -0.42);
    pShape.lineTo(-0.01, 0.43);
    pShape.lineTo(-doorLen + 0.01, 0.43);
    pShape.lineTo(-doorLen + 0.01, -0.42);
    pShape.closePath();
    dPaint.push(normalizeForMerge(extrudeSideProfile(pShape, 0.085, -side * 0.045, 0.016, 0.012, 2, 6)));

    const wShape = new THREE.Shape();
    wShape.moveTo(-0.01, 0.43);
    wShape.lineTo(-0.38, 1.22);
    wShape.lineTo(-doorLen + 0.02, 1.22);
    wShape.lineTo(-doorLen + 0.02, 0.43);
    wShape.closePath();
    const dGlass = extrudeSideProfile(wShape, 0.02, -side * 0.055, 0, 0, 1, 6);

    const dTrim: THREE.BufferGeometry[] = [];
    // Tall commercial dual-arm wing mirror attached to door
    dTrim.push(normalizeForMerge(makeBox(0.14, 0.28, 0.09, side * 0.14, 0.61, -0.14)));
    dTrim.push(normalizeForMerge(makeBox(0.18, 0.03, 0.04, side * 0.03, 0.69, -0.14)));
    dTrim.push(normalizeForMerge(makeBox(0.18, 0.03, 0.04, side * 0.03, 0.51, -0.14)));
    // Cab door handle + lower molding
    dTrim.push(normalizeForMerge(makeBox(0.038, 0.042, 0.16, side * 0.024, 0.25, -0.96)));
    dTrim.push(normalizeForMerge(makeBox(0.04, 0.16, doorLen - 0.06, side * 0.022, -0.31, -doorLen * 0.5)));

    const dInt: THREE.BufferGeometry[] = [];
    dInt.push(normalizeForMerge(makeBox(0.055, 0.78, doorLen - 0.05, -side * 0.11, 0.0, -doorLen * 0.5)));
    dInt.push(normalizeForMerge(makeBox(0.065, 0.06, 0.42, -side * 0.145, 0.0, -0.58)));

    const mirrorFace = new THREE.PlaneGeometry(0.11, 0.24);
    mirrorFace.rotateY(Math.PI);
    mirrorFace.translate(side * 0.14, 0.61, -0.188);

    return {
      hingeX,
      hingeY,
      hingeZ,
      doorLength: doorLen,
      handleOffsetY: 0.25,
      handleOffsetZ: -0.96,
      paintGeometry: safeMerge(dPaint),
      glassGeometry: normalizeForMerge(dGlass),
      trimGeometry: safeMerge(dTrim),
      interiorGeometry: safeMerge(dInt),
      extraPart: {
        name: `VanMirrorGlass_${side === 1 ? 'left' : 'right'}`,
        geometry: normalizeForMerge(mirrorFace),
        material: materials.mirrorGlass,
        castShadow: false,
        receiveShadow: false,
      },
    };
  };

  // --- Interior (cab only, no rear passenger bench) ---
  const interiorGeo = buildCabinInterior(specs, 0.72, 1.15, null, 1.78, 1.24, 1.62);

  // --- Matte Rugged Commercial Trim (bumpers, double-door seam, side rubbing strips, wipers) ---
  const trimParts: THREE.BufferGeometry[] = [];
  // Heavy commercial front & rear matte plastic bumpers + rear loading step
  trimParts.push(normalizeForMerge(makeBox(2.06, 0.34, 0.24, 0, 0.48, 2.54)));
  trimParts.push(normalizeForMerge(makeBox(2.06, 0.34, 0.22, 0, 0.46, -2.56)));
  trimParts.push(normalizeForMerge(makeBox(1.42, 0.08, 0.28, 0, 0.36, -2.62)));
  // Windshield wipers
  trimParts.push(normalizeForMerge(makeBox(0.58, 0.018, 0.02, 0.32, 1.32, 1.98, 0.32, -0.12, 0.04)));
  trimParts.push(normalizeForMerge(makeBox(0.56, 0.018, 0.02, -0.32, 1.32, 1.98, 0.32, -0.15, 0.05)));
  // Front radiator grille
  trimParts.push(normalizeForMerge(makeBox(1.16, 0.34, 0.08, 0, 0.88, 2.55)));
  // Rear vertical double cargo door center split seam + hinges + rear handle
  trimParts.push(normalizeForMerge(makeBox(0.032, 1.64, 0.035, 0, 1.42, -2.6)));
  trimParts.push(normalizeForMerge(makeBox(0.045, 0.14, 0.045, -0.09, 1.18, -2.61)));
  for (const hy of [0.88, 1.88]) {
    trimParts.push(normalizeForMerge(makeBox(0.08, 0.08, 0.05, 0.96, hy, -2.6)));
    trimParts.push(normalizeForMerge(makeBox(0.08, 0.08, 0.05, -0.96, hy, -2.6)));
  }

  for (const side of [1, -1]) {
    // Heavy protective lower body side molding on cargo body + sliding cargo door track rail
    trimParts.push(normalizeForMerge(makeBox(0.04, 0.16, 1.66, side * 1.02, 0.56, -0.22)));
    trimParts.push(normalizeForMerge(makeBox(0.032, 0.04, 1.25, side * 1.025, 1.28, -1.35)));
    // Headlamp/taillight housings
    trimParts.push(normalizeForMerge(makeBox(0.36, 0.22, 0.1, side * 0.78, 0.88, 2.53)));
    trimParts.push(normalizeForMerge(makeBox(0.16, 0.58, 0.09, side * 0.9, 1.18, -2.57)));
  }

  // --- Chrome (simple front emblem & exhaust tip) ---
  const chromeParts: THREE.BufferGeometry[] = [];
  chromeParts.push(normalizeForMerge(makeBox(0.96, 0.03, 0.04, 0, 0.94, 2.59)));
  chromeParts.push(normalizeForMerge(makeBox(0.96, 0.03, 0.04, 0, 0.82, 2.59)));
  const exhaust = new THREE.CylinderGeometry(0.042, 0.042, 0.16, 10, 1, true);
  exhaust.rotateX(Math.PI / 2);
  exhaust.translate(-0.62, 0.3, -2.6);
  chromeParts.push(normalizeForMerge(exhaust));

  // --- License Plates ---
  const plateParts: THREE.BufferGeometry[] = [];
  const rearPlate = new THREE.PlaneGeometry(0.48, 0.14);
  rearPlate.rotateY(Math.PI);
  rearPlate.translate(-0.46, 0.86, -2.615);
  plateParts.push(normalizeForMerge(rearPlate));
  const frontPlate = new THREE.PlaneGeometry(0.48, 0.135);
  frontPlate.translate(0, 0.48, 2.67);
  plateParts.push(normalizeForMerge(frontPlate));

  // --- Optics (tall vertical commercial rear taillight columns + high 3rd brake lamp) ---
  const headParts: THREE.BufferGeometry[] = [];
  const tailParts: THREE.BufferGeometry[] = [];
  const revParts: THREE.BufferGeometry[] = [];
  const turnLParts: THREE.BufferGeometry[] = [];
  const turnRParts: THREE.BufferGeometry[] = [];

  for (const side of [1, -1]) {
    headParts.push(normalizeForMerge(makeBox(0.3, 0.14, 0.055, side * 0.78, 0.9, 2.57)));
    tailParts.push(normalizeForMerge(makeBox(0.12, 0.36, 0.048, side * 0.9, 1.28, -2.61)));
    revParts.push(normalizeForMerge(makeBox(0.11, 0.085, 0.048, side * 0.9, 0.96, -2.61)));
    const tList = side === 1 ? turnLParts : turnRParts;
    tList.push(normalizeForMerge(makeBox(0.11, 0.055, 0.055, side * 0.9, 0.8, 2.56)));
    tList.push(normalizeForMerge(makeBox(0.11, 0.085, 0.048, side * 0.9, 1.07, -2.61)));
  }

  const brakeCenterGeo = normalizeForMerge(makeBox(0.46, 0.04, 0.04, 0, 2.18, -2.6));

  // --- Commercial "METRO CARGO" Livery Panels on Left & Right Cargo Flanks ---
  const liveryParts: THREE.BufferGeometry[] = [];
  const leftLivery = new THREE.PlaneGeometry(2.56, 0.68);
  leftLivery.rotateY(Math.PI / 2);
  leftLivery.translate(1.032, 1.62, -0.96);
  liveryParts.push(normalizeForMerge(leftLivery));

  const rightLivery = new THREE.PlaneGeometry(2.56, 0.68);
  rightLivery.rotateY(-Math.PI / 2);
  rightLivery.translate(-1.032, 1.62, -0.96);
  liveryParts.push(normalizeForMerge(rightLivery));

  // 3 amber cab roof clearance marker lights above windshield
  const markerParts: THREE.BufferGeometry[] = [];
  for (const mx of [-0.42, 0, 0.42]) {
    markerParts.push(normalizeForMerge(makeBox(0.085, 0.036, 0.045, mx, 2.225, 1.49)));
  }

  // Reflective red/white diagonal safety hazard chevron strip across rear van bumper
  const chevronPlane = new THREE.PlaneGeometry(1.88, 0.13);
  chevronPlane.rotateY(Math.PI);
  chevronPlane.translate(0, 0.51, -2.675);

  const vanGrille = new THREE.PlaneGeometry(1.12, 0.3);
  vanGrille.translate(0, 0.88, 2.592);
  const vanLensCovers: THREE.BufferGeometry[] = [];
  for (const side of [1, -1]) {
    vanLensCovers.push(normalizeForMerge(makeBox(0.34, 0.18, 0.04, side * 0.78, 0.89, 2.592)));
  }

  const extraParts: ExtraChassisPart[] = [
    {
      name: 'VanCargoLiveryPanels',
      geometry: safeMerge(liveryParts),
      material: materials.vanLivery,
      castShadow: false,
      receiveShadow: true,
    },
    {
      name: 'VanRoofClearanceMarkers',
      geometry: safeMerge(markerParts),
      material: materials.amberMarker,
      castShadow: false,
      receiveShadow: false,
    },
    {
      name: 'VanRearHazardChevron',
      geometry: normalizeForMerge(chevronPlane),
      material: materials.hazardChevron,
      castShadow: false,
      receiveShadow: true,
    },
    {
      name: 'VanHoneycombGrille',
      geometry: normalizeForMerge(vanGrille),
      material: materials.grilleMesh,
      castShadow: false,
      receiveShadow: true,
    },
    {
      name: 'VanHeadlightCovers',
      geometry: safeMerge(vanLensCovers),
      material: materials.opticLensGlass,
      castShadow: false,
      receiveShadow: false,
      renderOrder: 3,
    },
  ];

  return {
    vehicleType: def.type,
    displayName: def.displayName,
    rootName: 'VehicleRoot_van',
    specs,
    wheelStyle: def.wheelStyle,
    paintFinish: def.paintFinish,
    paintPalette: def.paintPalette,
    defaultPaintHex: def.defaultPaintHex,
    plateText: def.defaultPlate,
    paintBodyGeometry: safeMerge(paintParts),
    glassGeometry: safeMerge(glassParts),
    interiorGeometry: interiorGeo,
    trimGeometry: safeMerge(trimParts),
    trimMaterial: materials.mattePlastic,
    chromeGeometry: safeMerge(chromeParts),
    licensePlatesGeometry: safeMerge(plateParts),
    headlightsGeometry: safeMerge(headParts),
    taillightsGeometry: safeMerge(tailParts),
    brakeCenterGeometry: brakeCenterGeo,
    reverseLightsGeometry: safeMerge(revParts),
    turnLeftGeometry: safeMerge(turnLParts),
    turnRightGeometry: safeMerge(turnRParts),
    extraParts,
    gaugeClusterGeometry: normalizeForMerge(makeBox(0.34, 0.068, 0.016, 0.34, 1.32, 1.66, -0.1, 0, 0)),
    leftDoor: buildVanDoorSide(1),
    rightDoor: buildVanDoorSide(-1),
    steeringWheelPose: { x: 0.34, y: 1.32, z: 1.52, tiltX: -0.34, radius: 0.17 },
    driverSeatPose: { x: 0.34, hipY: 0.88, z: 1.12, reclineRad: 0.12, headroomY: 2.08 },
    headlightHeight: def.headlightHeight,
    headlightHalfSpan: def.headlightHalfSpan,
    headlightZ: def.headlightZ,
  };
}

/**
 * Dispatcher building the exact CarRigAssemblySpec for any of the 6 vehicle classes.
 */
export function buildVehicleAssemblySpec(
  type: VehicleClassId,
  materials: VehicleMaterials
): CarRigAssemblySpec {
  switch (type) {
    case 'supercar':
      return buildSupercarAssemblySpec(materials);
    case 'sports':
      return buildSportsCarAssemblySpec(materials);
    case 'sedan':
      return buildSedanOrTaxiAssembly(materials, false);
    case 'suv':
      return buildSuvAssembly(materials);
    case 'van':
      return buildVanAssembly(materials);
    case 'taxi':
      return buildSedanOrTaxiAssembly(materials, true);
    case 'police':
      return buildSedanOrTaxiAssembly(materials, false);
  }
}
