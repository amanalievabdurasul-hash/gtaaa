import * as THREE from 'three';
import { clampNumber } from '../camera/cameraMath';
import {
  type SeatedLegPoseResult,
  computeSeatedLegPose,
} from '../gameplay/vehicleInteractionMath';
import type { PlayerSwimMode } from './playerMath';

/**
 * Procedural 3D On-Foot Player Character (~1.78m tall, feet strictly grounded at y = 0.0).
 * Styled for the Vice-Bay sunlit open world (coral/navy coastal bomber jacket, white tee,
 * dark denim jeans, clean sneakers, sculpted head with dark hair & aviator shades).
 * Articulated hip, knee, shoulder, and torso pivots animate smoothly with ZERO GC per frame.
 */
export class PlayerModel {
  public readonly root = new THREE.Group();
  private readonly bodyRig = new THREE.Group();
  private readonly torsoGroup = new THREE.Group();
  private readonly headGroup = new THREE.Group();

  private readonly leftArmPivot = new THREE.Group();
  private readonly rightArmPivot = new THREE.Group();
  private readonly leftForearmPivot = new THREE.Group();
  private readonly rightForearmPivot = new THREE.Group();

  private readonly leftLegPivot = new THREE.Group();
  private readonly rightLegPivot = new THREE.Group();
  private readonly leftShinPivot = new THREE.Group();
  private readonly rightShinPivot = new THREE.Group();

  private readonly contactShadow: THREE.Mesh;
  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly materials: THREE.Material[] = [];
  private readonly textures: THREE.Texture[] = [];

  private stridePhase = 0;
  private swimPhase = 0;
  private idleClock = 0;
  private bailSpin = 0;
  private disposed = false;
  private readonly seatedLegScratch: SeatedLegPoseResult = {
    leftThighRotX: -1.68,
    rightThighRotX: -1.66,
    leftShinRotX: 0.2,
    rightShinRotX: 0.18,
    lowestRelY: 0,
  };

  constructor() {
    this.root.name = 'PlayerCharacterRoot';
    this.bodyRig.name = 'PlayerBodyRig';
    this.root.add(this.bodyRig);

    // Materials (clean matte-to-satin PBR palette matching Vice-Bay lighting)
    const skinMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xdca582,
        roughness: 0.72,
        metalness: 0.02,
      })
    );
    const hairMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x1c1816,
        roughness: 0.85,
        metalness: 0.04,
      })
    );
    const jacketMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x1e3554, // Deep coastal navy varsity/bomber jacket
        roughness: 0.7,
        metalness: 0.06,
      })
    );
    const jacketAccentMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xd94e34, // Warm Vice coral shoulder stripe & collar trim
        roughness: 0.62,
        metalness: 0.08,
      })
    );
    const shirtMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xedeff2,
        roughness: 0.82,
        metalness: 0.0,
      })
    );
    const jeansMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x263244,
        roughness: 0.88,
        metalness: 0.02,
      })
    );
    const shoeMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xe6e8ec,
        roughness: 0.6,
        metalness: 0.05,
      })
    );
    const soleMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x23262d,
        roughness: 0.9,
        metalness: 0.02,
      })
    );
    const shadesMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x0a0d12,
        roughness: 0.14,
        metalness: 0.85,
      })
    );

    // Grounded contact shadow disc at y = 0.02
    const shadowTex = this.createContactShadowTexture();
    const shadowMat = this.trackMat(
      new THREE.MeshBasicMaterial({
        map: shadowTex,
        transparent: true,
        opacity: 0.62,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -1,
      })
    );
    const shadowGeo = this.trackGeo(new THREE.PlaneGeometry(0.95, 0.95));
    shadowGeo.rotateX(-Math.PI / 2);
    this.contactShadow = new THREE.Mesh(shadowGeo, shadowMat);
    this.contactShadow.position.y = 0.022;
    this.contactShadow.renderOrder = 1;
    this.root.add(this.contactShadow);

    // 1. Pelvis & Torso Hierarchy (pelvis center at y = 0.92m)
    this.torsoGroup.position.set(0, 0.92, 0);
    this.bodyRig.add(this.torsoGroup);

    // Pelvis / waistband
    const pelvis = this.makeMesh(
      this.trackGeo(new THREE.BoxGeometry(0.32, 0.14, 0.2)),
      jeansMat,
      0,
      0.03,
      0
    );
    const belt = this.makeMesh(
      this.trackGeo(new THREE.BoxGeometry(0.335, 0.042, 0.215)),
      soleMat,
      0,
      0.09,
      0
    );
    this.torsoGroup.add(pelvis, belt);

    // Torso / Bomber Jacket
    const chest = this.makeMesh(
      this.trackGeo(new THREE.BoxGeometry(0.39, 0.44, 0.23)),
      jacketMat,
      0,
      0.32,
      0
    );
    // White inner tee front strip
    const shirtFront = this.makeMesh(
      this.trackGeo(new THREE.BoxGeometry(0.14, 0.41, 0.03)),
      shirtMat,
      0,
      0.31,
      0.108
    );
    // Coral varsity chest stripe & bomber collar
    const chestStripe = this.makeMesh(
      this.trackGeo(new THREE.BoxGeometry(0.402, 0.065, 0.238)),
      jacketAccentMat,
      0,
      0.43,
      0
    );
    const collar = this.makeMesh(
      this.trackGeo(new THREE.CylinderGeometry(0.095, 0.115, 0.06, 12)),
      jacketAccentMat,
      0,
      0.56,
      0
    );
    this.torsoGroup.add(chest, shirtFront, chestStripe, collar);

    // 2. Head, Hair & Aviator Sunglasses (neck base at torso +0.58 => world y ~1.50..1.78)
    this.headGroup.position.set(0, 0.59, 0);
    this.torsoGroup.add(this.headGroup);

    const neck = this.makeMesh(
      this.trackGeo(new THREE.CylinderGeometry(0.056, 0.062, 0.08, 10)),
      skinMat,
      0,
      0.03,
      0
    );
    const headGeo = this.trackGeo(new THREE.SphereGeometry(0.118, 14, 12));
    headGeo.scale(0.92, 1.08, 0.96);
    const headMesh = this.makeMesh(headGeo, skinMat, 0, 0.16, 0.01);

    // Sculpted hair cap
    const hairTopGeo = this.trackGeo(new THREE.SphereGeometry(0.123, 14, 10, 0, Math.PI * 2, 0, Math.PI * 0.56));
    hairTopGeo.scale(0.95, 1.05, 1.02);
    const hairTop = this.makeMesh(hairTopGeo, hairMat, 0, 0.175, -0.005);
    const hairBack = this.makeMesh(
      this.trackGeo(new THREE.BoxGeometry(0.18, 0.11, 0.1)),
      hairMat,
      0,
      0.14,
      -0.065
    );

    // Aviator sunglasses facing +Z
    const leftLens = this.makeMesh(
      this.trackGeo(new THREE.BoxGeometry(0.065, 0.036, 0.02)),
      shadesMat,
      0.042,
      0.165,
      0.112
    );
    const rightLens = this.makeMesh(
      this.trackGeo(new THREE.BoxGeometry(0.065, 0.036, 0.02)),
      shadesMat,
      -0.042,
      0.165,
      0.112
    );
    const shadesBridge = this.makeMesh(
      this.trackGeo(new THREE.BoxGeometry(0.15, 0.012, 0.02)),
      shadesMat,
      0,
      0.175,
      0.112
    );
    this.headGroup.add(neck, headMesh, hairTop, hairBack, leftLens, rightLens, shadesBridge);

    // 3. Articulated Arms (attached to torso shoulders at x = ±0.245, y = 0.48)
    const upperArmGeo = this.trackGeo(new THREE.CapsuleGeometry(0.056, 0.22, 5, 10));
    const forearmGeo = this.trackGeo(new THREE.CapsuleGeometry(0.046, 0.21, 5, 10));
    const handGeo = this.trackGeo(new THREE.SphereGeometry(0.046, 8, 8));

    const setupArm = (
      side: 1 | -1,
      shoulderPivot: THREE.Group,
      forearmPivot: THREE.Group
    ) => {
      shoulderPivot.position.set(side * 0.245, 0.48, 0);
      this.torsoGroup.add(shoulderPivot);

      const upper = this.makeMesh(upperArmGeo, jacketMat, 0, -0.14, 0);
      shoulderPivot.add(upper);

      forearmPivot.position.set(0, -0.28, 0);
      shoulderPivot.add(forearmPivot);

      const lower = this.makeMesh(forearmGeo, jacketMat, 0, -0.12, 0);
      const hand = this.makeMesh(handGeo, skinMat, 0, -0.27, 0.01);
      forearmPivot.add(lower, hand);
    };

    setupArm(1, this.leftArmPivot, this.leftForearmPivot);
    setupArm(-1, this.rightArmPivot, this.rightForearmPivot);

    // 4. Articulated Legs (hip pivots at y = 0.90; thigh 0.43 + shin 0.41 + shoe 0.06 = 0.90 => soles flush at y = 0.0!)
    const thighGeo = this.trackGeo(new THREE.CapsuleGeometry(0.074, 0.3, 5, 10));
    const shinGeo = this.trackGeo(new THREE.CapsuleGeometry(0.062, 0.29, 5, 10));
    const shoeUpperGeo = this.trackGeo(new THREE.BoxGeometry(0.115, 0.075, 0.24));
    const shoeSoleGeo = this.trackGeo(new THREE.BoxGeometry(0.122, 0.028, 0.255));

    const setupLeg = (
      side: 1 | -1,
      hipPivot: THREE.Group,
      shinPivot: THREE.Group
    ) => {
      hipPivot.position.set(side * 0.105, 0.9, 0);
      this.bodyRig.add(hipPivot);

      const thigh = this.makeMesh(thighGeo, jeansMat, 0, -0.21, 0);
      hipPivot.add(thigh);

      shinPivot.position.set(0, -0.43, 0);
      hipPivot.add(shinPivot);

      const shin = this.makeMesh(shinGeo, jeansMat, 0, -0.20, 0);
      const shoeUpper = this.makeMesh(shoeUpperGeo, shoeMat, 0, -0.422, 0.042);
      const shoeSole = this.makeMesh(shoeSoleGeo, soleMat, 0, -0.456, 0.042);
      shinPivot.add(shin, shoeUpper, shoeSole);
    };

    setupLeg(1, this.leftLegPivot, this.leftShinPivot);
    setupLeg(-1, this.rightLegPivot, this.rightShinPivot);
  }

  private trackGeo<T extends THREE.BufferGeometry>(geo: T): T {
    this.geometries.push(geo);
    return geo;
  }

  private trackMat<T extends THREE.Material>(mat: T): T {
    this.materials.push(mat);
    return mat;
  }

  private makeMesh(
    geo: THREE.BufferGeometry,
    mat: THREE.Material,
    x: number,
    y: number,
    z: number
  ): THREE.Mesh {
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(x, y, z);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    return mesh;
  }

  private createContactShadowTexture(): THREE.CanvasTexture {
    if (typeof document === 'undefined') {
      const data = new Uint8Array([0, 0, 0, 128]);
      const fallback = new THREE.DataTexture(data, 1, 1);
      fallback.needsUpdate = true;
      this.textures.push(fallback);
      return fallback as unknown as THREE.CanvasTexture;
    }
    const canvas = document.createElement('canvas');
    canvas.width = 128;
    canvas.height = 128;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      const grad = ctx.createRadialGradient(64, 64, 8, 64, 64, 58);
      grad.addColorStop(0, 'rgba(0, 0, 0, 0.72)');
      grad.addColorStop(0.55, 'rgba(0, 0, 0, 0.35)');
      grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, 128, 128);
    }
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.needsUpdate = true;
    this.textures.push(tex);
    return tex;
  }

  public setVisible(visible: boolean): void {
    this.root.visible = visible;
  }

  public isVisible(): boolean {
    return this.root.visible;
  }

  public setContactShadowVisible(visible: boolean): void {
    this.contactShadow.visible = visible;
  }

  /**
   * Resets auxiliary arm/leg Y/Z rotations when returning to standard locomotion.
   */
  private resetSecondaryJoints(): void {
    this.bodyRig.position.x = 0;
    this.bodyRig.position.z = 0;
    this.bodyRig.rotation.y = 0;
    this.torsoGroup.position.set(0, 0.92, 0);
    this.torsoGroup.rotation.z = 0;
    this.headGroup.rotation.x = 0;
    this.headGroup.rotation.z = 0;
    this.leftArmPivot.rotation.y = 0;
    this.leftArmPivot.rotation.z = 0;
    this.rightArmPivot.rotation.y = 0;
    this.rightArmPivot.rotation.z = 0;
    this.leftForearmPivot.rotation.y = 0;
    this.leftForearmPivot.rotation.z = 0;
    this.rightForearmPivot.rotation.y = 0;
    this.rightForearmPivot.rotation.z = 0;
    this.leftLegPivot.position.set(0.105, 0.9, 0);
    this.rightLegPivot.position.set(-0.105, 0.9, 0);
    this.leftLegPivot.rotation.y = 0;
    this.leftLegPivot.rotation.z = 0;
    this.rightLegPivot.rotation.y = 0;
    this.rightLegPivot.rotation.z = 0;
  }

  /**
   * Procedural pose for reaching out to grab & open or push shut a car door handle.
   * armSide: +1 = left arm reaches, -1 = right arm reaches.
   */
  public updateDoorInteractPose(
    dt: number,
    reach01: number,
    armSide: 1 | -1,
    pullAmount01: number
  ): void {
    if (this.disposed || !this.root.visible) return;
    this.idleClock += dt;
    this.contactShadow.visible = true;
    this.contactShadow.scale.setScalar(1.0);
    this.resetSecondaryJoints();

    const r = clampNumber(reach01, 0, 1);
    const p = clampNumber(pullAmount01, 0, 1);

    this.bodyRig.position.y = -0.02 * r;
    this.bodyRig.rotation.x = 0;
    this.bodyRig.rotation.z = 0;

    // Slight torso lean & twist into the door pull
    this.torsoGroup.rotation.x = 0.08 * r;
    this.torsoGroup.rotation.y = -armSide * (0.14 * r + 0.24 * p);
    this.headGroup.rotation.y = armSide * (0.08 * r + 0.14 * p);
    this.headGroup.rotation.x = 0.08 * r;

    // Planted athletic stance
    this.leftLegPivot.rotation.x = -0.08 * r;
    this.rightLegPivot.rotation.x = 0.08 * r;
    this.leftShinPivot.rotation.x = 0.14 * r;
    this.rightShinPivot.rotation.x = 0.12 * r;

    const activeShoulder = armSide === 1 ? this.leftArmPivot : this.rightArmPivot;
    const activeElbow = armSide === 1 ? this.leftForearmPivot : this.rightForearmPivot;
    const offShoulder = armSide === 1 ? this.rightArmPivot : this.leftArmPivot;
    const offElbow = armSide === 1 ? this.rightForearmPivot : this.leftForearmPivot;

    // Reaching arm lifts forward to door handle height and draws back as door swings
    activeShoulder.rotation.x = (-1.18 + 0.34 * p) * r;
    activeShoulder.rotation.z = armSide * (0.12 + 0.28 * p) * r;
    activeElbow.rotation.x = (-0.28 - 0.58 * p) * r;

    offShoulder.rotation.x = 0.12 * r;
    offElbow.rotation.x = -0.22 * r;
  }

  /**
   * Procedural pose for smoothly ducking under the roof frame and sliding into/out of the seat.
   * progress01: 0 = standing outside open doorway, 1 = seated inside driver's seat.
   */
  public updateBoardingPose(
    dt: number,
    progress01: number,
    entrySideSign: 1 | -1,
    duckAmount = 1.0,
    pelvisY = 0.42,
    floorPanY = 0.2
  ): void {
    if (this.disposed || !this.root.visible) return;
    this.idleClock += dt;
    this.contactShadow.visible = progress01 < 0.35;
    this.resetSecondaryJoints();

    const t = clampNumber(progress01, 0, 1);
    const duckBell = Math.sin(t * Math.PI) * duckAmount; // Peaks right as head passes under roof header
    const sitEase = t * t * (3 - 2 * t);

    // Lower bodyRig smoothly from standing (y=0) toward seated hip-origin offset (-0.90) as root moves to seat pelvisY
    this.bodyRig.position.y = -0.22 * duckBell - 0.9 * sitEase;
    this.bodyRig.rotation.x = 0;
    this.bodyRig.rotation.z = -entrySideSign * 0.1 * duckBell;

    // Duck torso & head cleanly under the car roofline, then settle upright/reclined against backrest
    this.torsoGroup.rotation.x = 0.44 * duckBell - 0.2 * sitEase;
    this.torsoGroup.rotation.y = entrySideSign * 0.28 * duckBell;
    this.headGroup.rotation.x = 0.26 * duckBell;
    this.headGroup.rotation.y = -entrySideSign * 0.18 * duckBell;

    // Leading leg swings cleanly into the pedal footwell using floor-safe target angles
    const targetLegs = computeSeatedLegPose(pelvisY, floorPanY, this.seatedLegScratch);
    const leadT = clampNumber(t * 1.25, 0, 1);
    const trailT = clampNumber((t - 0.18) / 0.82, 0, 1);
    const leftT = entrySideSign === 1 ? trailT : leadT;
    const rightT = entrySideSign === 1 ? leadT : trailT;

    this.leftLegPivot.rotation.x = targetLegs.leftThighRotX * leftT;
    this.rightLegPivot.rotation.x = targetLegs.rightThighRotX * rightT;
    this.leftShinPivot.rotation.x = targetLegs.leftShinRotX * leftT;
    this.rightShinPivot.rotation.x = targetLegs.rightShinRotX * rightT;

    // Hands guide onto steering wheel / door trim smoothly
    this.leftArmPivot.rotation.x = -0.45 * duckBell - 0.92 * sitEase;
    this.rightArmPivot.rotation.x = -0.65 * duckBell - 0.92 * sitEase;
    this.leftForearmPivot.rotation.x = -0.42 - 0.22 * sitEase;
    this.rightForearmPivot.rotation.x = -0.42 - 0.22 * sitEase;
  }

  /**
   * Procedural pose for the visibly seated driver inside the cabin behind the rotating steering wheel.
   * Hands track live steering input, legs stay cleanly inside the pedal footwell above the floor pan,
   * and head glances subtly into corners. Strictly 0 GC.
   */
  public updateSeatedDrivePose(
    dt: number,
    steerRad: number,
    speedNorm: number,
    reclineRad: number,
    pullDoor01 = 0,
    doorSideSign: 1 | -1 = 1,
    pelvisY = 0.42,
    floorPanY = 0.2
  ): void {
    if (this.disposed || !this.root.visible) return;
    this.idleClock += dt;
    this.contactShadow.visible = false;
    this.resetSecondaryJoints();

    // Seat pelvis directly at root origin (root is positioned at exact vehicle driverSeatPose!)
    this.bodyRig.position.set(0, -0.9, 0);
    this.bodyRig.rotation.set(0, 0, 0);

    // Subtle body sway during cornering & breathing
    const steerClamped = clampNumber(steerRad, -0.6, 0.6);
    const breath = Math.sin(this.idleClock * 2.2) * 0.008;
    this.torsoGroup.rotation.x = -reclineRad + breath;
    this.torsoGroup.rotation.z = steerClamped * 0.14 * clampNumber(speedNorm, 0.15, 1);
    this.torsoGroup.rotation.y = pullDoor01 > 0.01 ? doorSideSign * 0.26 * pullDoor01 : 0;

    // Driver glances subtly into turns
    this.headGroup.rotation.y = steerClamped * 0.45;
    this.headGroup.rotation.x = 0.08 + reclineRad * 0.45;

    // Floor-safe seated legs extended cleanly forward into the pedal footwell (zero protrusion below car!)
    const legs = computeSeatedLegPose(pelvisY, floorPanY, this.seatedLegScratch);
    this.leftLegPivot.rotation.x = legs.leftThighRotX;
    this.rightLegPivot.rotation.x = legs.rightThighRotX;
    this.leftLegPivot.rotation.z = 0.05;
    this.rightLegPivot.rotation.z = -0.05;
    this.leftShinPivot.rotation.x = legs.leftShinRotX;
    this.rightShinPivot.rotation.x = legs.rightShinRotX;

    // Hands gripping steering wheel rim and rotating asymmetrically with steering input
    const wheelTurn = steerClamped * 1.05;
    this.leftArmPivot.rotation.x = -0.96 - wheelTurn * 0.22;
    this.leftArmPivot.rotation.y = -0.22;
    this.leftArmPivot.rotation.z = 0.08 + Math.max(0, -wheelTurn) * 0.12;
    this.leftForearmPivot.rotation.x = -0.46 + wheelTurn * 0.12;

    this.rightArmPivot.rotation.x = -0.96 + wheelTurn * 0.22;
    this.rightArmPivot.rotation.y = 0.22;
    this.rightArmPivot.rotation.z = -0.08 - Math.max(0, wheelTurn) * 0.12;
    this.rightForearmPivot.rotation.x = -0.46 - wheelTurn * 0.12;

    // If reaching out to pull the door shut right after sitting down
    if (pullDoor01 > 0.01) {
      const p = clampNumber(pullDoor01, 0, 1);
      const reachShoulder = doorSideSign === 1 ? this.leftArmPivot : this.rightArmPivot;
      const reachElbow = doorSideSign === 1 ? this.leftForearmPivot : this.rightForearmPivot;
      reachShoulder.rotation.x = -0.78 * (1 - p) - 0.55 * p;
      reachShoulder.rotation.z = doorSideSign * (0.68 * p);
      reachElbow.rotation.x = -0.32 - 0.52 * p;
    }
  }

  /**
   * Procedurally animates idle breathing, walk/sprint stride cycle, jump pose, and GTA bail-out tumble.
   * Strictly ZERO heap allocations.
   */
  public updateAnimation(
    dt: number,
    speedNorm: number,
    isSprinting: boolean,
    isGrounded: boolean,
    verticalVel: number,
    isBailingOut: boolean
  ): void {
    if (this.disposed || !this.root.visible) return;
    this.idleClock += dt;

    if (isBailingOut) {
      this.contactShadow.visible = true;
      this.bailSpin += dt * 9.2;
      this.bodyRig.position.set(0, 0.36, 0);
      this.bodyRig.rotation.x = Math.PI * 0.48 + Math.sin(this.bailSpin * 0.5) * 0.22;
      this.bodyRig.rotation.z = this.bailSpin;
      this.torsoGroup.rotation.x = 0.55;
      this.torsoGroup.rotation.y = 0;
      this.headGroup.rotation.x = 0.35;
      this.leftArmPivot.rotation.x = -1.35;
      this.rightArmPivot.rotation.x = -1.35;
      this.leftArmPivot.rotation.z = 0.32;
      this.rightArmPivot.rotation.z = -0.32;
      this.leftForearmPivot.rotation.x = -1.1;
      this.rightForearmPivot.rotation.x = -1.1;
      this.leftLegPivot.rotation.x = -0.95;
      this.rightLegPivot.rotation.x = -0.82;
      this.leftShinPivot.rotation.x = 1.45;
      this.rightShinPivot.rotation.x = 1.35;
      this.contactShadow.scale.setScalar(1.3);
      return;
    }

    this.contactShadow.visible = true;
    this.resetSecondaryJoints();
    this.bodyRig.rotation.x = 0;
    this.bodyRig.rotation.z = 0;

    if (!isGrounded) {
      const airPitch = clampNumber(verticalVel * 0.04, -0.25, 0.25);
      this.bodyRig.position.y = 0;
      this.torsoGroup.rotation.x = 0.12 - airPitch * 0.4;
      this.torsoGroup.rotation.y = 0;
      this.leftLegPivot.rotation.x = -0.42;
      this.rightLegPivot.rotation.x = 0.28;
      this.leftShinPivot.rotation.x = 0.72;
      this.rightShinPivot.rotation.x = 0.48;
      this.leftArmPivot.rotation.x = -0.65;
      this.rightArmPivot.rotation.x = -0.35;
      this.leftForearmPivot.rotation.x = -0.55;
      this.rightForearmPivot.rotation.x = -0.55;
      this.contactShadow.scale.setScalar(0.72);
      return;
    }

    this.contactShadow.scale.setScalar(1.0);
    const moveFactor = clampNumber(speedNorm, 0, 1);

    if (moveFactor > 0.04) {
      const freq = isSprinting ? 11.4 : 7.6;
      this.stridePhase += dt * freq * (0.45 + moveFactor * 0.55);

      const swingAmp = (isSprinting ? 0.88 : 0.56) * moveFactor;
      const armAmp = (isSprinting ? 0.95 : 0.5) * moveFactor;
      const sinP = Math.sin(this.stridePhase);
      const cosP = Math.cos(this.stridePhase);

      this.leftLegPivot.rotation.x = sinP * swingAmp;
      this.rightLegPivot.rotation.x = -sinP * swingAmp;

      // Knee bends naturally during leg lift
      this.leftShinPivot.rotation.x = Math.max(0, -cosP) * (isSprinting ? 1.05 : 0.62) * moveFactor;
      this.rightShinPivot.rotation.x = Math.max(0, cosP) * (isSprinting ? 1.05 : 0.62) * moveFactor;

      // Opposite arm swing + bent elbows when sprinting
      this.leftArmPivot.rotation.x = -sinP * armAmp;
      this.rightArmPivot.rotation.x = sinP * armAmp;
      const elbowFlex = isSprinting ? -0.95 : -0.32;
      this.leftForearmPivot.rotation.x = elbowFlex - Math.max(0, sinP) * 0.25;
      this.rightForearmPivot.rotation.x = elbowFlex - Math.max(0, -sinP) * 0.25;

      // Subtle vertical stride bob & forward athletic lean
      const bob = Math.abs(Math.sin(this.stridePhase)) * (isSprinting ? 0.055 : 0.032) * moveFactor;
      this.bodyRig.position.y = bob;
      this.torsoGroup.rotation.x = (isSprinting ? 0.16 : 0.06) * moveFactor;
      this.torsoGroup.rotation.y = sinP * 0.08 * moveFactor;
      this.headGroup.rotation.y = -sinP * 0.05 * moveFactor;
    } else {
      // Relaxed idle breathing stance
      const breath = Math.sin(this.idleClock * 2.1);
      const decay = 1 - Math.exp(-10 * dt);
      this.bodyRig.position.y += (breath * 0.008 - this.bodyRig.position.y) * decay;
      this.torsoGroup.rotation.x += (0 - this.torsoGroup.rotation.x) * decay;
      this.torsoGroup.rotation.y += (0 - this.torsoGroup.rotation.y) * decay;
      this.headGroup.rotation.y += (Math.sin(this.idleClock * 0.65) * 0.06 - this.headGroup.rotation.y) * decay;

      this.leftLegPivot.rotation.x += (0 - this.leftLegPivot.rotation.x) * decay;
      this.rightLegPivot.rotation.x += (0 - this.rightLegPivot.rotation.x) * decay;
      this.leftShinPivot.rotation.x += (0 - this.leftShinPivot.rotation.x) * decay;
      this.rightShinPivot.rotation.x += (0 - this.rightShinPivot.rotation.x) * decay;

      this.leftArmPivot.rotation.x += (0.04 + breath * 0.02 - this.leftArmPivot.rotation.x) * decay;
      this.rightArmPivot.rotation.x += (0.04 - breath * 0.02 - this.rightArmPivot.rotation.x) * decay;
      this.leftForearmPivot.rotation.x += (-0.14 - this.leftForearmPivot.rotation.x) * decay;
      this.rightForearmPivot.rotation.x += (-0.14 - this.rightForearmPivot.rotation.x) * decay;
    }
  }

  /**
   * Procedurally animates water treading (swim_idle), horizontal breaststroke (swim_move),
   * and fast freestyle crawl with torso roll & flutter kicks (swim_sprint). Strictly 0 GC.
   */
  public updateSwimAnimation(
    dt: number,
    mode: PlayerSwimMode,
    speedNorm: number
  ): void {
    if (this.disposed || !this.root.visible) return;
    this.idleClock += dt;
    this.contactShadow.visible = false;
    this.resetSecondaryJoints();

    const moveFactor = clampNumber(speedNorm, 0, 1);

    if (mode === 'swim_idle') {
      // Upright water treading with rhythmic arm sculling and gentle leg kicks
      this.swimPhase += dt * 3.2;
      const s = Math.sin(this.swimPhase);
      const c = Math.cos(this.swimPhase);

      this.bodyRig.position.y = s * 0.038;
      this.bodyRig.rotation.x = 0.14;
      this.bodyRig.rotation.z = Math.sin(this.swimPhase * 0.5) * 0.04;

      this.torsoGroup.rotation.x = 0.08;
      this.torsoGroup.rotation.y = 0;
      this.headGroup.rotation.x = -0.14;
      this.headGroup.rotation.y = Math.sin(this.idleClock * 0.65) * 0.08;

      // Sculling breast-level arms keeping buoyant balance
      this.leftArmPivot.rotation.x = -0.52 + c * 0.24;
      this.rightArmPivot.rotation.x = -0.52 + c * 0.24;
      this.leftArmPivot.rotation.z = 0.58 + s * 0.34;
      this.rightArmPivot.rotation.z = -0.58 - s * 0.34;
      this.leftForearmPivot.rotation.x = -0.68 - Math.max(0, s) * 0.22;
      this.rightForearmPivot.rotation.x = -0.68 - Math.max(0, s) * 0.22;

      // Alternating treading kicks below surface
      this.leftLegPivot.rotation.x = -0.26 + s * 0.38;
      this.rightLegPivot.rotation.x = -0.26 - s * 0.38;
      this.leftShinPivot.rotation.x = 0.55 + Math.max(0, -s) * 0.42;
      this.rightShinPivot.rotation.x = 0.55 + Math.max(0, s) * 0.42;
      return;
    }

    if (mode === 'swim_move') {
      // Smooth horizontal breaststroke: wide symmetric arm sweep + frog kick
      this.swimPhase += dt * (4.4 + moveFactor * 1.8);
      const s = Math.sin(this.swimPhase);
      const c = Math.cos(this.swimPhase);

      // Pitch body horizontally (~64 deg) while lifting head cleanly above waterline
      this.bodyRig.position.y = 0.36 + s * 0.032;
      this.bodyRig.rotation.x = 1.12;
      this.bodyRig.rotation.z = 0;

      this.torsoGroup.rotation.x = -0.12 + c * 0.06;
      this.torsoGroup.rotation.y = 0;
      this.headGroup.rotation.x = -0.92;
      this.headGroup.rotation.y = 0;

      // Symmetric forward reach -> wide outward sweep -> tuck back to chest
      const sweepPitch = -1.65 + (1 - c) * 0.58;
      const sweepOut = 0.22 + (0.5 + 0.5 * s) * 0.92;
      this.leftArmPivot.rotation.x = sweepPitch;
      this.rightArmPivot.rotation.x = sweepPitch;
      this.leftArmPivot.rotation.z = sweepOut;
      this.rightArmPivot.rotation.z = -sweepOut;
      this.leftForearmPivot.rotation.x = -0.42 - Math.max(0, -s) * 0.65;
      this.rightForearmPivot.rotation.x = -0.42 - Math.max(0, -s) * 0.65;

      // Frog kick synced slightly behind arm pull
      const kick = Math.sin(this.swimPhase - 0.9);
      const kickFlex = Math.max(0, kick);
      this.leftLegPivot.rotation.x = -0.14 - kickFlex * 0.52;
      this.rightLegPivot.rotation.x = -0.14 - kickFlex * 0.52;
      this.leftLegPivot.rotation.z = 0.14 + kickFlex * 0.32;
      this.rightLegPivot.rotation.z = -0.14 - kickFlex * 0.32;
      this.leftShinPivot.rotation.x = 0.22 + kickFlex * 1.12;
      this.rightShinPivot.rotation.x = 0.22 + kickFlex * 1.12;
      return;
    }

    // swim_sprint: energetic freestyle crawl with alternating overhead windmill strokes, torso roll & flutter kicks
    this.swimPhase += dt * (7.2 + moveFactor * 2.2);
    const s = Math.sin(this.swimPhase);
    const flutter = Math.sin(this.swimPhase * 2.2);

    this.bodyRig.position.y = 0.42 + Math.abs(s) * 0.025;
    this.bodyRig.rotation.x = 1.24; // ~71 deg streamlined horizontal crawl
    this.bodyRig.rotation.z = s * 0.22; // authentic swimmer shoulder roll

    this.torsoGroup.rotation.x = -0.14;
    this.torsoGroup.rotation.y = s * 0.18;
    this.headGroup.rotation.x = -0.96;
    this.headGroup.rotation.y = -s * 0.12;

    // Alternating full overhead crawl strokes (left & right 180 deg out of phase)
    const leftAngle = -this.swimPhase;
    const rightAngle = -(this.swimPhase + Math.PI);
    this.leftArmPivot.rotation.x = leftAngle;
    this.rightArmPivot.rotation.x = rightAngle;
    this.leftArmPivot.rotation.z = 0.24;
    this.rightArmPivot.rotation.z = -0.24;
    this.leftForearmPivot.rotation.x = -0.35 - Math.max(0, Math.sin(this.swimPhase)) * 0.55;
    this.rightForearmPivot.rotation.x = -0.35 - Math.max(0, -Math.sin(this.swimPhase)) * 0.55;

    // Rapid alternating freestyle flutter kicks
    this.leftLegPivot.rotation.x = flutter * 0.42;
    this.rightLegPivot.rotation.x = -flutter * 0.42;
    this.leftShinPivot.rotation.x = 0.24 + Math.max(0, -flutter) * 0.38;
    this.rightShinPivot.rotation.x = 0.24 + Math.max(0, flutter) * 0.38;
  }

  public getStridePhase(): number {
    return this.stridePhase;
  }

  public getSwimPhase(): number {
    return this.swimPhase;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    for (const geo of this.geometries) geo.dispose();
    this.geometries.length = 0;

    for (const mat of this.materials) mat.dispose();
    this.materials.length = 0;

    for (const tex of this.textures) tex.dispose();
    this.textures.length = 0;

    this.root.clear();
    this.root.parent?.remove(this.root);
  }
}
