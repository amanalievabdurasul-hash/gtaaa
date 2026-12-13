import * as THREE from 'three';
import {
  type CarRigAssemblySpec,
  type DoorSideSpec,
  type ExtraChassisPart,
  extrudeSideProfile,
  makeBox,
  makeSlopedSlab,
  normalizeForMerge,
  safeMerge,
} from './SportsCarBuilder';
import { SUPERCAR_SPECS, VEHICLE_CATALOG } from './VehicleCatalog';
import type { VehicleMaterials } from './VehicleMaterials';

/**
 * Builds the main painted sculpted wedge hull of the custom mid-engine Italian V8 Supercar (458-inspired),
 * created 100% from scratch in procedural Three.js geometry:
 * - Low shark-nose front splitter lip & twin sculpted intake cheeks
 * - Deep concave hood with central aero crest & muscular arched fenders
 * - Recessed front doorway sill openings for live articulated frameless coupe doors
 * - Sweeping fastback roof & twin flying-buttress C-pillars framing a visible V8 engine bay
 * - Integrated ducktail rear aero spoiler & sculpted circular taillight recesses
 */
function buildSupercarPaintGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const zF = SUPERCAR_SPECS.frontAxleZ; // +1.34
  const zR = SUPERCAR_SPECS.rearAxleZ; // -1.32
  const rW = SUPERCAR_SPECS.wheelRadius; // 0.35

  // 1. Central aerodynamic monocoque tub (shark nose -> concave hood -> cockpit well -> recessed engine bay -> ducktail)
  const centerShape = new THREE.Shape();
  centerShape.moveTo(2.24, 0.19);
  centerShape.quadraticCurveTo(2.29, 0.3, 2.12, 0.42); // aggressive sharp shark nose
  centerShape.quadraticCurveTo(1.66, 0.54, 1.04, 0.66); // low sweeping front hood
  centerShape.lineTo(0.86, 0.68); // base of wraparound windshield
  // Cockpit interior recess
  centerShape.lineTo(0.72, 0.46);
  centerShape.lineTo(-0.56, 0.46);
  // Firewall bulkhead behind seats rising to engine deck
  centerShape.lineTo(-0.66, 0.86);
  // Recessed transparent V8 engine bay well (-0.72 .. -1.86)
  centerShape.lineTo(-0.74, 0.64);
  centerShape.lineTo(-1.82, 0.64);
  // Rising rear deck & integrated subtle ducktail lip spoiler
  centerShape.lineTo(-1.94, 0.85);
  centerShape.quadraticCurveTo(-2.16, 0.87, -2.24, 0.82); // sculpted ducktail crest
  centerShape.lineTo(-2.22, 0.44);
  centerShape.lineTo(-2.06, 0.2);
  centerShape.lineTo(2.1, 0.18);
  centerShape.closePath();
  parts.push(normalizeForMerge(extrudeSideProfile(centerShape, 1.16, 0, 0.044, 0.028, 3, 18)));

  // 2. Muscular sculpted left & right fenders with flared haunches, semicircular wheel arches & recessed doorway sill
  const fenderShape = new THREE.Shape();
  fenderShape.moveTo(2.15, 0.22);
  fenderShape.quadraticCurveTo(2.22, 0.39, 1.98, 0.54);
  fenderShape.quadraticCurveTo(1.62, 0.74, zF, 0.75); // high sculpted front fender arch crest
  fenderShape.quadraticCurveTo(0.96, 0.71, 0.72, 0.68);
  // Recessed frameless door sill opening (z = +0.72 .. -0.44)
  fenderShape.lineTo(0.72, 0.27);
  fenderShape.lineTo(-0.44, 0.27);
  fenderShape.lineTo(-0.44, 0.72);
  // Muscular mid-engine rear haunch climbing smoothly over wide rear wheel
  fenderShape.quadraticCurveTo(-0.92, 0.9, zR, 0.91);
  fenderShape.quadraticCurveTo(-1.86, 0.87, -2.21, 0.8);
  fenderShape.lineTo(-2.22, 0.42);
  fenderShape.lineTo(-2.06, 0.22);
  // Rear wheel arch cutout (wider rear tire clearance)
  fenderShape.lineTo(zR - 0.41, 0.22);
  fenderShape.absarc(zR, rW, 0.415, Math.PI + 0.28, -0.28, true);
  // Low sculpted aerodynamic rocker sill
  fenderShape.lineTo(zF - 0.39, 0.2);
  // Front wheel arch cutout
  fenderShape.absarc(zF, rW, 0.402, Math.PI + 0.28, -0.28, true);
  fenderShape.lineTo(2.15, 0.22);
  fenderShape.closePath();

  parts.push(normalizeForMerge(extrudeSideProfile(fenderShape, 0.34, 0.81, 0.042, 0.028, 3, 20)));
  parts.push(normalizeForMerge(extrudeSideProfile(fenderShape, 0.34, -0.81, 0.042, 0.028, 3, 20)));

  // 3. Sweeping sculpted rear fender shoulder blades & integrated ducktail outer tips
  const shoulderShape = new THREE.Shape();
  shoulderShape.moveTo(-0.48, 0.74);
  shoulderShape.quadraticCurveTo(-1.08, 0.95, -1.68, 0.9);
  shoulderShape.lineTo(-2.22, 0.82);
  shoulderShape.lineTo(-2.18, 0.72);
  shoulderShape.lineTo(-0.5, 0.67);
  shoulderShape.closePath();
  parts.push(normalizeForMerge(extrudeSideProfile(shoulderShape, 0.26, 0.67, 0.038, 0.026, 2, 12)));
  parts.push(normalizeForMerge(extrudeSideProfile(shoulderShape, 0.26, -0.67, 0.038, 0.026, 2, 12)));

  // 4. Sculpted teardrop double-bubble roof canopy (low 1.21m exotic roofline)
  const roofShape = new THREE.Shape();
  roofShape.moveTo(0.24, 1.13);
  roofShape.quadraticCurveTo(-0.18, 1.21, -0.72, 1.12);
  roofShape.lineTo(-0.76, 1.06);
  roofShape.lineTo(0.2, 1.07);
  roofShape.closePath();
  parts.push(normalizeForMerge(extrudeSideProfile(roofShape, 0.94, 0, 0.052, 0.028, 3, 14)));

  // 5. Slender raked A-pillars & iconic 458 flying-buttress C-pillars framing the glass V8 engine cover
  for (const side of [1, -1]) {
    const aPillar = new THREE.CylinderGeometry(0.028, 0.034, 0.84, 8);
    const pStart = new THREE.Vector3(side * 0.65, 0.68, 0.92);
    const pEnd = new THREE.Vector3(side * 0.5, 1.14, 0.21);
    const dir = new THREE.Vector3().subVectors(pEnd, pStart);
    const mid = new THREE.Vector3().addVectors(pStart, pEnd).multiplyScalar(0.5);
    aPillar.applyQuaternion(
      new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize())
    );
    aPillar.translate(mid.x, mid.y, mid.z);
    parts.push(normalizeForMerge(aPillar));

    // Flying buttress C-pillar sweeping gracefully from roof edge down to rear deck corners
    const buttressShape = new THREE.Shape();
    buttressShape.moveTo(-0.62, 1.13);
    buttressShape.quadraticCurveTo(-1.18, 1.04, -1.94, 0.86);
    buttressShape.lineTo(-1.98, 0.79);
    buttressShape.quadraticCurveTo(-1.16, 0.94, -0.66, 1.02);
    buttressShape.closePath();
    parts.push(
      normalizeForMerge(extrudeSideProfile(buttressShape, 0.14, side * 0.53, 0.024, 0.018, 2, 12))
    );

    // Sculpted front nose cheek bridge over lower side air intakes
    parts.push(
      normalizeForMerge(makeBox(0.36, 0.09, 0.34, side * 0.64, 0.41, 2.08, 0.24, side * -0.18, 0))
    );
  }

  // 6. Sculpted dual concave hood ridges flanking the low central front aero channel
  for (const side of [1, -1]) {
    const ridgeShape = new THREE.Shape();
    ridgeShape.moveTo(2.04, 0.42);
    ridgeShape.quadraticCurveTo(1.56, 0.58, 0.94, 0.69);
    ridgeShape.lineTo(0.94, 0.64);
    ridgeShape.lineTo(2.0, 0.38);
    ridgeShape.closePath();
    parts.push(
      normalizeForMerge(extrudeSideProfile(ridgeShape, 0.16, side * 0.4, 0.025, 0.018, 2, 10))
    );

    // 7. Rounded stamped wheel-arch flare lips framing front & rear tires (eliminates flat slab cutouts!)
    for (const [axleZ, archR] of [
      [zF, 0.405],
      [zR, 0.418],
    ] as const) {
      const archLip = new THREE.TorusGeometry(archR, 0.024, 8, 24, Math.PI * 0.92);
      archLip.rotateY(Math.PI / 2);
      archLip.rotateX(Math.PI * 0.04);
      archLip.translate(side * 0.985, rW, axleZ);
      parts.push(normalizeForMerge(archLip));
    }

    // 8. Sculpted curved lower-body tumblehome swell + contoured rear bumper corner wraps
    const rockerBulge = new THREE.CylinderGeometry(0.085, 0.105, 1.86, 10, 1, false, 0, Math.PI);
    rockerBulge.rotateX(Math.PI / 2);
    rockerBulge.rotateZ(side === 1 ? 0 : Math.PI);
    rockerBulge.scale(0.65, 1.15, 1.0);
    rockerBulge.translate(side * 0.955, 0.31, 0.02);
    parts.push(normalizeForMerge(rockerBulge));

    const rearCorner = new THREE.CylinderGeometry(0.15, 0.17, 0.42, 12, 1, false, 0, Math.PI * 0.55);
    rearCorner.rotateY(side === 1 ? Math.PI * 0.95 : -Math.PI * 0.5);
    rearCorner.translate(side * 0.835, 0.52, -2.09);
    parts.push(normalizeForMerge(rearCorner));

    // Rounded front bumper cheek wrap tapering cleanly into the shark nose
    const frontCorner = new THREE.CylinderGeometry(0.14, 0.16, 0.28, 12, 1, false, 0, Math.PI * 0.55);
    frontCorner.rotateY(side === 1 ? Math.PI * 0.02 : Math.PI * 0.45);
    frontCorner.translate(side * 0.81, 0.36, 2.02);
    parts.push(normalizeForMerge(frontCorner));
  }

  // 9. Sculpted full-width subtle curved ducktail rear deck lip crest
  const duckLip = new THREE.CylinderGeometry(0.032, 0.04, 1.82, 10);
  duckLip.rotateZ(Math.PI / 2);
  duckLip.scale(1.0, 0.65, 1.35);
  duckLip.translate(0, 0.845, -2.21);
  parts.push(normalizeForMerge(duckLip));

  return safeMerge(parts);
}

/**
 * Builds the deeply raked wraparound windshield, rear cockpit firewall glass, and quarter windows.
 * (The crystal-clear rear V8 engine deck glass is built as a separate ExtraChassisPart with clearEngineGlass!)
 */
function buildSupercarGlassGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  // Swept wraparound front windshield
  parts.push(normalizeForMerge(makeSlopedSlab(1.0, 1.28, 0.92, 0.68, 0.21, 1.14, 0.022)));
  // Vertical bulkhead glass separating cabin from the mid-mounted V8 engine bay
  parts.push(normalizeForMerge(makeSlopedSlab(0.86, 0.92, -0.72, 0.84, -0.66, 1.11, 0.02)));

  // Sleek triangular fixed rear quarter windows behind the coupe doors
  for (const side of [1, -1]) {
    const qShape = new THREE.Shape();
    qShape.moveTo(-0.44, 0.72);
    qShape.lineTo(-0.44, 1.09);
    qShape.lineTo(-0.68, 1.09);
    qShape.quadraticCurveTo(-0.92, 0.91, -0.84, 0.74);
    qShape.closePath();

    const winGeo = extrudeSideProfile(qShape, 0.018, 0, 0, 0, 1, 8);
    winGeo.translate(0, -0.72, 0);
    winGeo.rotateZ(side * 0.46);
    winGeo.translate(side * 0.68, 0.72, 0);
    parts.push(normalizeForMerge(winGeo));
  }

  return safeMerge(parts);
}

/**
 * Builds articulated frameless exotic coupe doors with sculpted lower aero intake channel,
 * sleek aerodynamic wing mirrors, flush handles, and contoured interior door panels.
 */
function buildSupercarDoorSide(side: 1 | -1, materials: VehicleMaterials): DoorSideSpec {
  const hingeX = side * 0.955;
  const hingeY = 0.49;
  const hingeZ = 0.72;
  const doorLen = 1.16; // z = +0.72 .. -0.44

  const paintParts: THREE.BufferGeometry[] = [];
  const panelShape = new THREE.Shape();
  panelShape.moveTo(-0.01, -0.2);
  panelShape.lineTo(-0.01, 0.2);
  panelShape.lineTo(-doorLen + 0.01, 0.24);
  panelShape.lineTo(-doorLen + 0.01, -0.2);
  panelShape.closePath();
  paintParts.push(
    normalizeForMerge(extrudeSideProfile(panelShape, 0.082, -side * 0.04, 0.016, 0.012, 2, 8))
  );
  // Sculpted upper door aero shoulder crest
  paintParts.push(
    normalizeForMerge(makeBox(0.055, 0.06, doorLen - 0.08, side * 0.012, 0.14, -doorLen * 0.5, 0.03, 0, 0))
  );
  // Sleek aerodynamic Italian wing mirror pod
  const mirrorCap = new THREE.SphereGeometry(0.064, 12, 8);
  mirrorCap.scale(1.55, 0.62, 1.3);
  mirrorCap.translate(side * 0.088, 0.295, -0.17);
  paintParts.push(normalizeForMerge(mirrorCap));

  // Frameless coupe side window sloping sharply inward to seal flush with roof rail & A-pillar
  const winShape = new THREE.Shape();
  winShape.moveTo(-0.04, 0.2);
  winShape.lineTo(-0.5, 0.66);
  winShape.lineTo(-doorLen + 0.03, 0.65);
  winShape.lineTo(-doorLen + 0.03, 0.23);
  winShape.closePath();
  const winGeo = extrudeSideProfile(winShape, 0.015, 0, 0, 0, 1, 6);
  winGeo.translate(0, -0.2, 0);
  winGeo.rotateZ(side * 0.62);
  winGeo.translate(-side * 0.135, 0.2, 0);

  // Flush carbon handle + sculpted mirror stalk + lower carbon intake blade
  const trimParts: THREE.BufferGeometry[] = [];
  trimParts.push(normalizeForMerge(makeBox(0.024, 0.022, 0.16, side * 0.024, 0.14, -0.94)));
  trimParts.push(
    normalizeForMerge(makeBox(0.16, 0.024, 0.046, side * 0.01, 0.255, -0.17, 0, 0, side * 0.26))
  );
  trimParts.push(
    normalizeForMerge(makeBox(0.032, 0.04, doorLen - 0.08, side * 0.022, -0.14, -doorLen * 0.52))
  );

  // Sculpted dark Alcantara interior door card & carbon armrest pull
  const intParts: THREE.BufferGeometry[] = [];
  intParts.push(
    normalizeForMerge(makeBox(0.055, 0.38, doorLen - 0.05, -side * 0.105, 0.01, -doorLen * 0.5))
  );
  intParts.push(normalizeForMerge(makeBox(0.068, 0.048, 0.44, -side * 0.14, -0.02, -0.6)));

  // Reflective chrome wing mirror glass insert facing backward
  const mirrorFace = new THREE.PlaneGeometry(0.135, 0.058);
  mirrorFace.rotateY(Math.PI);
  mirrorFace.translate(side * 0.088, 0.295, -0.252);

  return {
    hingeX,
    hingeY,
    hingeZ,
    doorLength: doorLen,
    handleOffsetY: 0.14,
    handleOffsetZ: -0.94,
    paintGeometry: safeMerge(paintParts),
    glassGeometry: normalizeForMerge(winGeo),
    trimGeometry: safeMerge(trimParts),
    interiorGeometry: safeMerge(intParts),
    extraPart: {
      name: `SupercarMirrorGlass_${side === 1 ? 'left' : 'right'}`,
      geometry: normalizeForMerge(mirrorFace),
      material: materials.mirrorGlass,
      castShadow: false,
      receiveShadow: false,
    },
  };
}

/**
 * Builds the driver-focused exotic cockpit (bolstered carbon bucket seats, F1 bridge console,
 * instrument binnacle, pedals, wheel-well backing drums, and dark engine bay surround).
 */
function buildSupercarInteriorGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const zF = SUPERCAR_SPECS.frontAxleZ;
  const zR = SUPERCAR_SPECS.rearAxleZ;

  // Sculpted wraparound cockpit dash & driver gauge pod
  parts.push(normalizeForMerge(makeBox(1.18, 0.17, 0.34, 0, 0.64, 0.62, -0.18, 0, 0)));
  parts.push(normalizeForMerge(makeBox(0.34, 0.095, 0.17, 0.34, 0.74, 0.56)));
  // Slim F1-style bridge center console
  parts.push(normalizeForMerge(makeBox(0.18, 0.2, 1.06, 0, 0.55, 0.02)));
  // Steering column
  const col = new THREE.CylinderGeometry(0.024, 0.03, 0.28, 8);
  col.rotateX(Math.PI / 2 - 0.32);
  col.translate(0.34, 0.68, 0.46);
  parts.push(normalizeForMerge(col));
  // Interior mirror
  parts.push(normalizeForMerge(makeBox(0.17, 0.042, 0.024, 0, 1.04, 0.34)));

  // Twin racing bucket seats with aggressive lateral bolsters
  for (const sx of [0.33, -0.33]) {
    parts.push(normalizeForMerge(makeBox(0.42, 0.095, 0.46, sx, 0.5, -0.05, 0.1, 0, 0)));
    parts.push(normalizeForMerge(makeBox(0.39, 0.54, 0.095, sx, 0.74, -0.28, -0.28, 0, 0)));
    parts.push(normalizeForMerge(makeBox(0.075, 0.4, 0.19, sx + 0.19, 0.69, -0.22, -0.28, 0, 0)));
    parts.push(normalizeForMerge(makeBox(0.075, 0.4, 0.19, sx - 0.19, 0.69, -0.22, -0.28, 0, 0)));
    parts.push(normalizeForMerge(makeBox(0.22, 0.17, 0.085, sx, 0.99, -0.38, -0.18, 0, 0)));
  }

  // Engine bay dark carbon tub floor & side shrouds (framing the visible red V8 engine!)
  parts.push(normalizeForMerge(makeBox(0.92, 0.06, 1.14, 0, 0.67, -1.28)));
  for (const side of [1, -1]) {
    parts.push(normalizeForMerge(makeBox(0.06, 0.22, 1.12, side * 0.44, 0.77, -1.28)));
    // Deep upper wheel-well liners strictly inboard of tires & above lower rocker sill
    parts.push(normalizeForMerge(makeBox(0.05, 0.36, 0.72, side * 0.64, 0.48, zF)));
    parts.push(normalizeForMerge(makeBox(0.05, 0.38, 0.75, side * 0.63, 0.49, zR)));
  }

  // Flat aerodynamic carbon undertray
  parts.push(normalizeForMerge(makeBox(1.58, 0.04, 4.24, 0, 0.165, -0.02)));
  return safeMerge(parts);
}

/**
 * Builds the aggressive carbon-fiber aero package inspired by the 458 Italia:
 * - Twin front mouth winglets + low splitter + dark radiator mesh
 * - Swept headlamp recessed dark housings
 * - Deep side rocker skirts + rear hip intake ducts
 * - Full-width perforated dark rear vent grille between the circular taillights
 * - Iconic 5-fin rear carbon Venturi diffuser
 */
function buildSupercarCarbonAeroGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];

  // 1. Low front aero splitter + vertical endplates
  parts.push(normalizeForMerge(makeBox(1.94, 0.036, 0.42, 0, 0.155, 2.08)));
  for (const side of [1, -1]) {
    parts.push(
      normalizeForMerge(makeBox(0.028, 0.095, 0.32, side * 0.96, 0.2, 2.06, 0, side * 0.12, 0))
    );
  }

  // 2. Signature wide front mouth grille + twin horizontal flexible aero winglets!
  parts.push(normalizeForMerge(makeBox(1.48, 0.19, 0.08, 0, 0.275, 2.23, 0.16, 0, 0)));
  parts.push(normalizeForMerge(makeBox(0.05, 0.19, 0.14, 0, 0.275, 2.24, 0.14, 0, 0))); // center nose pillar
  for (const side of [1, -1]) {
    // Signature 458 twin front aero winglets jutting inside the intake mouth
    parts.push(
      normalizeForMerge(makeBox(0.56, 0.022, 0.11, side * 0.42, 0.26, 2.26, 0.08, side * -0.1, 0))
    );
    // Recessed swept-back boomerang headlamp dark buckets climbing the front fenders
    parts.push(
      normalizeForMerge(
        makeBox(0.24, 0.055, 0.56, side * 0.74, 0.55, 1.88, 0.36, side * -0.12, side * 0.12)
      )
    );
    // Side rocker skirts + rear quarter brake-cooling intake scoops
    parts.push(normalizeForMerge(makeBox(0.16, 0.056, 1.9, side * 0.97, 0.165, 0.0)));
    parts.push(normalizeForMerge(makeBox(0.08, 0.18, 0.44, side * 0.96, 0.56, -0.78, 0, side * 0.08, 0)));
    parts.push(normalizeForMerge(makeBox(0.09, 0.022, 0.38, side * 0.985, 0.56, -0.78)));
    // Small aerodynamic intake gills flanking the rear engine glass cover
    for (let g = 0; g < 3; g++) {
      parts.push(
        normalizeForMerge(
          makeBox(0.14, 0.016, 0.075, side * 0.46, 0.92 - g * 0.036, -1.05 - g * 0.18, 0.18, 0, 0)
        )
      );
    }
    // Door shutlines
    parts.push(normalizeForMerge(makeBox(0.015, 0.42, 0.015, side * 0.965, 0.49, -0.445)));
    parts.push(normalizeForMerge(makeBox(0.015, 0.42, 0.015, side * 0.965, 0.49, 0.725)));
  }

  // Windshield wipers parked cleanly along cowl
  parts.push(normalizeForMerge(makeBox(0.46, 0.014, 0.018, 0.24, 0.7, 0.92, 0.46, -0.14, 0.05)));
  parts.push(normalizeForMerge(makeBox(0.44, 0.014, 0.018, -0.26, 0.7, 0.92, 0.46, -0.18, 0.06)));

  // 3. Sculpted carbon surround framing the perforated honeycomb rear fascia grille
  parts.push(normalizeForMerge(makeBox(1.88, 0.026, 0.075, 0, 0.78, -2.238)));
  parts.push(normalizeForMerge(makeBox(1.88, 0.026, 0.075, 0, 0.565, -2.238)));
  // Recessed dark taillight cylindrical housings flanking the honeycomb fascia
  for (const side of [1, -1]) {
    const bucket = new THREE.CylinderGeometry(0.118, 0.118, 0.055, 20);
    bucket.rotateX(Math.PI / 2);
    bucket.translate(side * 0.69, 0.71, -2.23);
    parts.push(normalizeForMerge(bucket));
  }
  // Rear license plate recess
  parts.push(normalizeForMerge(makeBox(0.53, 0.155, 0.025, 0, 0.49, -2.248)));

  // 4. Aggressive multi-tunnel carbon Venturi rear diffuser wrapping flush around triple center exhausts
  parts.push(normalizeForMerge(makeBox(1.9, 0.21, 0.19, 0, 0.25, -2.17, -0.14, 0, 0)));
  // Upper diffuser aero brow lip
  parts.push(normalizeForMerge(makeBox(1.9, 0.024, 0.12, 0, 0.355, -2.225)));
  for (const fx of [-0.78, -0.52, -0.25, 0.25, 0.52, 0.78]) {
    parts.push(normalizeForMerge(makeBox(0.02, 0.2, 0.22, fx, 0.225, -2.19, -0.08, 0, 0)));
  }
  // Rear carbon engine deck louvers frame & central carbon airbox spine
  parts.push(normalizeForMerge(makeBox(0.84, 0.022, 0.06, 0, 0.87, -1.88)));
  parts.push(normalizeForMerge(makeBox(0.32, 0.06, 0.32, 0, 0.81, -0.92)));

  return safeMerge(parts);
}

/**
 * Builds the unmistakable 458 Italia triple center-exit chrome exhausts, nose crest bar,
 * twin recessed circular taillight chrome bezels, and headlamp projector rings.
 */
function buildSupercarChromeGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];

  // Signature Triple Center-Exit Exhaust Pipes (tightly grouped at center of rear diffuser!)
  for (const ex of [-0.115, 0, 0.115]) {
    const pipe = new THREE.CylinderGeometry(0.043, 0.043, 0.15, 16, 1, true);
    pipe.rotateX(Math.PI / 2);
    pipe.translate(ex, 0.275, -2.235);
    parts.push(normalizeForMerge(pipe));

    const tipLip = new THREE.TorusGeometry(0.042, 0.008, 8, 16);
    tipLip.translate(ex, 0.275, -2.305);
    parts.push(normalizeForMerge(tipLip));
  }

  // Sculpted machined metallic bezel rings framing the twin circular rear taillights
  for (const side of [1, -1]) {
    const tailBezel = new THREE.TorusGeometry(0.112, 0.011, 8, 22);
    tailBezel.translate(side * 0.69, 0.71, -2.256);
    parts.push(normalizeForMerge(tailBezel));
  }

  // Polished center nose prancing emblem silhouette & rear script bar
  parts.push(normalizeForMerge(makeBox(0.055, 0.015, 0.085, 0, 0.44, 2.13, 0.28, 0, 0)));
  parts.push(normalizeForMerge(makeBox(0.18, 0.022, 0.018, 0, 0.7, -2.275)));
  // Machined aluminum fuel filler cap ring on left rear haunch
  const fuelCap = new THREE.CylinderGeometry(0.046, 0.046, 0.014, 14);
  fuelCap.rotateZ(Math.PI / 2 - 0.3);
  fuelCap.translate(0.93, 0.84, -1.04);
  parts.push(normalizeForMerge(fuelCap));
  // Chrome twin headlight projector reflector rings
  for (const side of [1, -1]) {
    for (const dz of [-0.04, 0.08]) {
      const ring = new THREE.TorusGeometry(0.032, 0.0055, 8, 14);
      ring.rotateX(0.28);
      ring.translate(side * 0.73, 0.54 - dz * 0.28, 1.97 + dz);
      parts.push(normalizeForMerge(ring));
    }
  }
  return safeMerge(parts);
}

/**
 * Builds the visible mid-mounted Italian V8 engine under the transparent rear glass cover:
 * - Crinkle Rosso Red dual intake manifolds with ribs (`engineRed`)
 * - Cast aluminum engine block, airbox & structural X-brace (`engineAlloy`)
 */
function buildSupercarV8EngineParts(materials: VehicleMaterials): ExtraChassisPart[] {
  const redParts: THREE.BufferGeometry[] = [];
  // Left & right iconic Rosso Red V8 intake plenums!
  for (const side of [1, -1]) {
    redParts.push(
      normalizeForMerge(makeBox(0.17, 0.11, 0.78, side * 0.175, 0.76, -1.26, 0.06, 0, side * -0.14))
    );
    // 4 sculpted intake runners per bank
    for (let c = 0; c < 4; c++) {
      redParts.push(
        normalizeForMerge(
          makeBox(0.09, 0.045, 0.075, side * 0.065, 0.78, -0.98 - c * 0.18, 0, 0, side * 0.18)
        )
      );
    }
  }

  const alloyParts: THREE.BufferGeometry[] = [];
  // Central silver intake valley, V8 block core & 8 individual alloy velocity intake trumpets
  alloyParts.push(normalizeForMerge(makeBox(0.18, 0.12, 0.84, 0, 0.73, -1.26)));
  alloyParts.push(normalizeForMerge(makeBox(0.56, 0.08, 0.88, 0, 0.69, -1.26)));
  for (const side of [1, -1]) {
    for (let c = 0; c < 4; c++) {
      const trumpet = new THREE.CylinderGeometry(0.022, 0.016, 0.075, 10);
      trumpet.rotateZ(side * 0.24);
      trumpet.translate(side * 0.085, 0.815, -1.0 - c * 0.175);
      alloyParts.push(normalizeForMerge(trumpet));
    }
  }
  // Aluminum rear shock-tower structural X-brace
  alloyParts.push(normalizeForMerge(makeBox(0.76, 0.026, 0.032, 0, 0.83, -1.66)));
  alloyParts.push(normalizeForMerge(makeBox(0.78, 0.02, 0.024, 0, 0.835, -1.42, 0, 0.42, 0)));
  alloyParts.push(normalizeForMerge(makeBox(0.78, 0.02, 0.024, 0, 0.835, -1.42, 0, -0.42, 0)));
  // Twin silver oil/coolant caps
  for (const cx of [0.16, -0.16]) {
    const cap = new THREE.CylinderGeometry(0.032, 0.032, 0.03, 10);
    cap.translate(cx, 0.82, -1.72);
    alloyParts.push(normalizeForMerge(cap));
  }

  // Clear crystal rear engine-bay showcase glass panel
  const engineGlass = normalizeForMerge(
    makeSlopedSlab(0.84, 0.74, -1.86, 0.86, -0.76, 1.07, 0.018)
  );

  // Perforated metallic honeycomb grilles (rear fascia between taillights + front radiator mouth!)
  const grilleParts: THREE.BufferGeometry[] = [];
  const rearFasciaMesh = new THREE.PlaneGeometry(1.86, 0.2);
  rearFasciaMesh.rotateY(Math.PI);
  rearFasciaMesh.translate(0, 0.67, -2.244);
  grilleParts.push(normalizeForMerge(rearFasciaMesh));

  const frontMouthMesh = new THREE.PlaneGeometry(1.46, 0.18);
  frontMouthMesh.rotateX(-0.16);
  frontMouthMesh.translate(0, 0.275, 2.248);
  grilleParts.push(normalizeForMerge(frontMouthMesh));

  // Deep soot-black hollow inner bores inside triple center exhaust pipes
  const exhaustBoreParts: THREE.BufferGeometry[] = [];
  for (const ex of [-0.115, 0, 0.115]) {
    const bore = new THREE.CylinderGeometry(0.035, 0.035, 0.08, 12);
    bore.rotateX(Math.PI / 2);
    bore.translate(ex, 0.275, -2.265);
    exhaustBoreParts.push(normalizeForMerge(bore));
  }

  // Crystal-clear curved polycarbonate outer covers for boomerang headlights & round taillights
  const opticCovers: THREE.BufferGeometry[] = [];
  for (const side of [1, -1]) {
    const headCover = makeBox(
      0.26,
      0.036,
      0.58,
      side * 0.745,
      0.58,
      1.89,
      0.36,
      side * -0.12,
      side * 0.12
    );
    opticCovers.push(normalizeForMerge(headCover));

    const tailDome = new THREE.SphereGeometry(0.105, 16, 10, 0, Math.PI * 2, 0, Math.PI * 0.48);
    tailDome.rotateX(-Math.PI / 2);
    tailDome.scale(1.0, 1.0, 0.45);
    tailDome.translate(side * 0.69, 0.71, -2.248);
    opticCovers.push(normalizeForMerge(tailDome));
  }

  // Iconic yellow Scuderia-style front fender crest shields (left & right fenders + nose)
  const badgeParts: THREE.BufferGeometry[] = [];
  for (const side of [1, -1]) {
    const shield = new THREE.BoxGeometry(0.012, 0.078, 0.065);
    shield.translate(side * 0.99, 0.61, 0.88);
    badgeParts.push(normalizeForMerge(shield));
  }
  const noseBadge = new THREE.BoxGeometry(0.055, 0.014, 0.068);
  noseBadge.rotateX(0.32);
  noseBadge.translate(0, 0.445, 2.135);
  badgeParts.push(normalizeForMerge(noseBadge));

  return [
    {
      name: 'SupercarV8RedPlenums',
      geometry: safeMerge(redParts),
      material: materials.engineRed,
      castShadow: false,
      receiveShadow: true,
    },
    {
      name: 'SupercarV8AlloyBlock',
      geometry: safeMerge(alloyParts),
      material: materials.engineAlloy,
      castShadow: false,
      receiveShadow: true,
    },
    {
      name: 'SupercarHoneycombGrilles',
      geometry: safeMerge(grilleParts),
      material: materials.grilleMesh,
      castShadow: false,
      receiveShadow: true,
    },
    {
      name: 'SupercarExhaustBores',
      geometry: safeMerge(exhaustBoreParts),
      material: materials.exhaustBore,
      castShadow: false,
      receiveShadow: false,
    },
    {
      name: 'SupercarEngineBayGlass',
      geometry: engineGlass,
      material: materials.clearEngineGlass,
      castShadow: false,
      receiveShadow: true,
      renderOrder: 2,
    },
    {
      name: 'SupercarOpticLensCovers',
      geometry: safeMerge(opticCovers),
      material: materials.opticLensGlass,
      castShadow: false,
      receiveShadow: false,
      renderOrder: 3,
    },
    {
      name: 'SupercarFenderCrests',
      geometry: safeMerge(badgeParts),
      material: materials.scuderiaBadge,
      castShadow: false,
      receiveShadow: false,
    },
  ];
}

function buildSupercarPlatesGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const rearPlate = new THREE.PlaneGeometry(0.48, 0.135);
  rearPlate.rotateY(Math.PI);
  rearPlate.translate(0, 0.49, -2.264);
  parts.push(normalizeForMerge(rearPlate));

  const frontPlate = new THREE.PlaneGeometry(0.42, 0.115);
  frontPlate.rotateX(-0.18);
  frontPlate.translate(0, 0.24, 2.285);
  parts.push(normalizeForMerge(frontPlate));
  return safeMerge(parts);
}

/**
 * Swept-back vertical-climbing teardrop LED DRL blades + twin projector lenses (458 signature!).
 */
function buildSupercarHeadlightsGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  for (const side of [1, -1]) {
    // Signature swept LED DRL eyebrow sweeping backward up the front fender
    parts.push(
      normalizeForMerge(
        makeBox(0.036, 0.022, 0.48, side * 0.81, 0.58, 1.88, 0.36, side * -0.1, side * 0.08)
      )
    );
    // Lower crisp front LED blade
    parts.push(
      normalizeForMerge(
        makeBox(0.22, 0.022, 0.06, side * 0.72, 0.49, 2.09, 0.42, side * -0.22, 0)
      )
    );
    // Twin circular Xenon/LED projector lenses
    for (const dz of [-0.04, 0.08]) {
      const lens = new THREE.CylinderGeometry(0.028, 0.028, 0.022, 12);
      lens.rotateX(Math.PI / 2 + 0.28);
      lens.translate(side * 0.73, 0.54 - dz * 0.28, 1.97 + dz);
      parts.push(normalizeForMerge(lens));
    }
  }
  return safeMerge(parts);
}

/**
 * Iconic sculpted twin circular recessed LED taillights (3D torus LED rings + inner brake globes!).
 */
function buildSupercarTaillightsGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  for (const side of [1, -1]) {
    // Outer luminous LED halo ring
    const ring = new THREE.TorusGeometry(0.095, 0.022, 8, 20);
    ring.translate(side * 0.69, 0.71, -2.255);
    parts.push(normalizeForMerge(ring));
    // Inner glowing red core disc
    const core = new THREE.CylinderGeometry(0.062, 0.062, 0.026, 16);
    core.rotateX(Math.PI / 2);
    core.translate(side * 0.69, 0.71, -2.255);
    parts.push(normalizeForMerge(core));
  }
  return safeMerge(parts);
}

function buildSupercarBrakeCenterGeometry(): THREE.BufferGeometry {
  return normalizeForMerge(makeBox(0.46, 0.022, 0.028, 0, 1.11, -0.76));
}

function buildSupercarReverseLightsGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  for (const side of [1, -1]) {
    parts.push(normalizeForMerge(makeBox(0.14, 0.028, 0.032, side * 0.36, 0.64, -2.268)));
  }
  return safeMerge(parts);
}

function buildSupercarTurnSignalGeometry(side: 1 | -1): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  parts.push(
    normalizeForMerge(makeBox(0.16, 0.018, 0.04, side * 0.82, 0.47, 2.08, 0.34, side * -0.24, 0))
  );
  parts.push(normalizeForMerge(makeBox(0.1, 0.015, 0.024, side * 1.045, 0.79, 0.56)));
  // Subtle amber ring segment tucked beside circular rear taillight
  parts.push(normalizeForMerge(makeBox(0.065, 0.028, 0.035, side * 0.83, 0.71, -2.265)));
  return safeMerge(parts);
}

/**
 * Builds the complete CarRigAssemblySpec for the brand-new from-scratch mid-engine Italian Supercar (458-inspired).
 */
export function buildSupercarAssemblySpec(materials: VehicleMaterials): CarRigAssemblySpec {
  const def = VEHICLE_CATALOG.supercar;
  return {
    vehicleType: 'supercar',
    displayName: def.displayName,
    rootName: 'VehicleRoot_supercar',
    specs: SUPERCAR_SPECS,
    wheelStyle: def.wheelStyle,
    paintFinish: def.paintFinish,
    paintPalette: def.paintPalette,
    defaultPaintHex: def.defaultPaintHex,
    plateText: def.defaultPlate,
    paintBodyGeometry: buildSupercarPaintGeometry(),
    glassGeometry: buildSupercarGlassGeometry(),
    interiorGeometry: buildSupercarInteriorGeometry(),
    trimGeometry: buildSupercarCarbonAeroGeometry(),
    trimMaterial: materials.carbonAero,
    chromeGeometry: buildSupercarChromeGeometry(),
    licensePlatesGeometry: buildSupercarPlatesGeometry(),
    headlightsGeometry: buildSupercarHeadlightsGeometry(),
    taillightsGeometry: buildSupercarTaillightsGeometry(),
    brakeCenterGeometry: buildSupercarBrakeCenterGeometry(),
    reverseLightsGeometry: buildSupercarReverseLightsGeometry(),
    turnLeftGeometry: buildSupercarTurnSignalGeometry(1),
    turnRightGeometry: buildSupercarTurnSignalGeometry(-1),
    extraParts: buildSupercarV8EngineParts(materials),
    gaugeClusterGeometry: normalizeForMerge(makeBox(0.3, 0.06, 0.015, 0.34, 0.735, 0.48, -0.18, 0, 0)),
    leftDoor: buildSupercarDoorSide(1, materials),
    rightDoor: buildSupercarDoorSide(-1, materials),
    steeringWheelPose: { x: 0.34, y: 0.72, z: 0.33, tiltX: -0.32, radius: 0.142 },
    driverSeatPose: { x: 0.33, hipY: 0.46, z: -0.11, reclineRad: 0.28, headroomY: 1.11 },
    headlightHeight: def.headlightHeight,
    headlightHalfSpan: def.headlightHalfSpan,
    headlightZ: def.headlightZ,
  };
}
