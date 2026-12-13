import * as CANNON from 'cannon-es';
import * as THREE from 'three';
import type { FallenPropObstacle } from '../traffic/TrafficSensorSystem';
import type { TrafficLightSystem } from '../traffic/TrafficLightSystem';
import type { VehicleInstance } from '../vehicles/VehicleFactory';
import type {
  CityPropsBuilder,
  DestructiblePropVisualKind,
} from '../world/CityPropsBuilder';
import type { CityPropsLayoutData } from '../world/CityPropsLayout';
import type { CollisionWorld } from './CollisionWorld';
import {
  PHYSICS_GROUP_GROUND,
  PHYSICS_GROUP_VEHICLE,
  type PhysicsWorld,
} from './PhysicsWorld';

export interface DestructibleManagerOptions {
  readonly isMobile?: boolean;
  readonly headless?: boolean;
}

export interface DestructiblePropRecord {
  readonly id: string;
  readonly kind: DestructiblePropVisualKind;
  readonly instanceIndex: number;
  readonly colliderId: string;
  readonly poleId: string | null;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly yaw: number;
  readonly scale: number;
  readonly radius: number;
  readonly height: number;
  readonly halfWidth: number;
  readonly halfLength: number;
  readonly centerY: number;
  readonly massKg: number;
  readonly breakSpeedMs: number;
  broken: boolean;
  brokenAgeSec: number;
  activeSlotIndex: number;
}

interface DynamicPropSlot {
  active: boolean;
  recordIndex: number;
  ageSec: number;
  centerY: number;
  body: CANNON.Body;
  group: THREE.Group;
  primaryMesh: THREE.Mesh;
  extraMesh: THREE.Mesh;
}

interface BreakSpark {
  active: boolean;
  age: number;
  life: number;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
}

const CELL_SIZE = 24.0;
const INV_CELL_SIZE = 1 / CELL_SIZE;
const CELL_BIAS = 2048;
const CELL_STRIDE = 4096;
const RESTORE_MIN_AGE_SEC = 16.0;
const RESTORE_MIN_DIST_SQ = 115.0 * 115.0;
const MAX_SPARKS = 44;

function packCell(cx: number, cz: number): number {
  return (cx + CELL_BIAS) * CELL_STRIDE + (cz + CELL_BIAS);
}

/**
 * Knockable Street Furniture & Signal Physics Manager (GTA V style).
 *
 * - Manages all breakable streetlights, traffic light masts, street signs, fire hydrants,
 *   and trash bins via a zero-GC 24m spatial grid.
 * - On vehicle collision: immediately hides the static InstancedMesh prop, disables its
 *   CollisionWorld collider, notifies TrafficLightSystem (`onTrafficLightBroken(poleId, true)`)
 *   so lenses & halos vanish with ZERO floating lights, spawns a pooled cannon-es dynamic body
 *   with realistic tumble & electrical sparks, and exports fallen poles to TrafficManager.
 * - Automatically restores knocked-down poles once the player drives >115m away (`onTrafficLightBroken(poleId, false)`).
 * - Strictly ZERO heap allocations inside update(dt).
 */
export class DestructibleManager {
  public readonly root = new THREE.Group();
  public readonly records: DestructiblePropRecord[] = [];

  private readonly scene: THREE.Scene | null;
  private readonly propsBuilder: CityPropsBuilder | null;
  private readonly collisionWorld: CollisionWorld;
  private readonly physicsWorld: PhysicsWorld;
  private trafficLightSystem: TrafficLightSystem | null;
  private readonly headless: boolean;

  private readonly cells = new Map<number, number[]>();
  private readonly recordIndexByPoleId = new Map<string, number>();
  private readonly recordIndexByColliderId = new Map<string, number>();
  private onBenchBrokenCallback: ((propId: string) => void) | null = null;
  private onPropDestroyedCallback:
    | ((rec: DestructiblePropRecord, impactSpeedMs: number, involvesPlayer: boolean) => void)
    | null = null;
  private readonly brokenRecordIndices: number[] = [];
  private readonly slots: DynamicPropSlot[] = [];

  // Pre-allocated fallen prop export array for TrafficManager.setFallenProps (0 GC)
  private readonly fallenPropPool: {
    id: string;
    x: number;
    z: number;
    yaw: number;
    halfWidth: number;
    halfLength: number;
  }[] = [];
  private readonly activeFallenProps: FallenPropObstacle[] = [];

  // Lightweight 1-Draw-Call electrical break sparks (0 Draw Calls when idle!)
  private readonly sparks: BreakSpark[] = [];
  private readonly sparkGeo: THREE.BoxGeometry | null = null;
  private readonly sparkMat: THREE.MeshBasicMaterial | null = null;
  private readonly sparkMesh: THREE.InstancedMesh | null = null;
  private activeSparkCount = 0;

  // Pre-allocated scratch math (0 GC)
  private readonly hiddenMat = new THREE.Matrix4().makeScale(0, 0, 0);
  private readonly dummyPos = new THREE.Vector3();
  private readonly dummyQuat = new THREE.Quaternion();
  private readonly dummyScale = new THREE.Vector3(1, 1, 1);
  private readonly dummyMat = new THREE.Matrix4();
  private readonly eulerScratch = new THREE.Euler(0, 0, 0, 'YXZ');
  private readonly fallbackGeo: THREE.BoxGeometry | null = null;
  private readonly fallbackMat: THREE.MeshStandardMaterial | null = null;
  private rngState = 23092026;
  private disposed = false;

  constructor(
    scene: THREE.Scene | null,
    propsLayout: CityPropsLayoutData,
    propsBuilder: CityPropsBuilder | null,
    collisionWorld: CollisionWorld,
    physicsWorld: PhysicsWorld,
    trafficLightSystem: TrafficLightSystem | null = null,
    options: DestructibleManagerOptions = {}
  ) {
    this.root.name = 'DestructiblesRoot';
    this.scene = scene;
    this.propsBuilder = propsBuilder;
    this.collisionWorld = collisionWorld;
    this.physicsWorld = physicsWorld;
    this.trafficLightSystem = trafficLightSystem;
    this.headless = options.headless ?? scene === null;

    this.populateRecords(propsLayout);

    const maxSlots = options.isMobile ? 10 : 18;
    if (!this.headless) {
      this.fallbackGeo = new THREE.BoxGeometry(0.24, 1.0, 0.24);
      this.fallbackMat = new THREE.MeshStandardMaterial({ color: 0x3b424d, roughness: 0.5 });
    }

    for (let i = 0; i < maxSlots; i++) {
      const body = new CANNON.Body({
        mass: 90,
        type: CANNON.Body.DYNAMIC,
        material: this.physicsWorld.chassisMaterial,
        linearDamping: 0.22,
        angularDamping: 0.34,
        allowSleep: true,
        sleepSpeedLimit: 0.25,
        sleepTimeLimit: 1.4,
        collisionFilterGroup: PHYSICS_GROUP_VEHICLE,
        collisionFilterMask: PHYSICS_GROUP_GROUND | PHYSICS_GROUP_VEHICLE,
      });
      body.addShape(new CANNON.Box(new CANNON.Vec3(0.22, 2.2, 0.22)));

      const group = new THREE.Group();
      group.visible = false;
      const primaryMesh = new THREE.Mesh(
        this.fallbackGeo ?? undefined,
        this.fallbackMat ?? undefined
      );
      primaryMesh.castShadow = !options.isMobile;
      primaryMesh.receiveShadow = false;
      const extraMesh = new THREE.Mesh(
        this.fallbackGeo ?? undefined,
        this.fallbackMat ?? undefined
      );
      extraMesh.visible = false;
      group.add(primaryMesh);
      group.add(extraMesh);
      this.root.add(group);

      this.slots.push({
        active: false,
        recordIndex: -1,
        ageSec: 0,
        centerY: 2.2,
        body,
        group,
        primaryMesh,
        extraMesh,
      });

      this.fallenPropPool.push({
        id: '',
        x: 0,
        z: 0,
        yaw: 0,
        halfWidth: 0.4,
        halfLength: 2.4,
      });
    }

    // 1-Draw-Call electrical spark burst pool
    if (!this.headless) {
      this.sparkGeo = new THREE.BoxGeometry(0.08, 0.08, 0.34);
      this.sparkMat = new THREE.MeshBasicMaterial({
        color: 0xffd26a,
        transparent: true,
        opacity: 0.96,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        toneMapped: false,
      });
      this.sparkMesh = new THREE.InstancedMesh(this.sparkGeo, this.sparkMat, MAX_SPARKS);
      this.sparkMesh.name = 'DestructibleSparks';
      this.sparkMesh.castShadow = false;
      this.sparkMesh.receiveShadow = false;
      this.sparkMesh.frustumCulled = false;
      this.sparkMesh.visible = false;

      for (let i = 0; i < MAX_SPARKS; i++) {
        this.sparks.push({
          active: false,
          age: 0,
          life: 0.35,
          x: 0,
          y: 0,
          z: 0,
          vx: 0,
          vy: 0,
          vz: 0,
        });
        this.sparkMesh.setMatrixAt(i, this.hiddenMat);
      }
      this.sparkMesh.instanceMatrix.needsUpdate = true;
      this.root.add(this.sparkMesh);
    }

    if (this.scene) {
      this.scene.add(this.root);
    }
  }

  public setTrafficLightSystem(system: TrafficLightSystem | null): void {
    this.trafficLightSystem = system;
  }

  public setOnBenchBrokenCallback(cb: ((propId: string) => void) | null): void {
    this.onBenchBrokenCallback = cb;
  }

  public isPropBroken(colliderId: string): boolean {
    const idx = this.recordIndexByColliderId.get(colliderId);
    if (idx === undefined) return false;
    return this.records[idx].broken;
  }

  public knockDownPropByColliderId(
    colliderId: string,
    impactVx = 10,
    impactVz = 0
  ): boolean {
    const idx = this.recordIndexByColliderId.get(colliderId);
    if (idx === undefined) return false;
    return this.breakRecord(idx, impactVx, impactVz, null);
  }

  private nextRand(): number {
    let x = this.rngState;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.rngState = x >>> 0;
    return (this.rngState & 0xfffffff) / 0x10000000;
  }

  private insertRecord(rec: DestructiblePropRecord): void {
    const idx = this.records.length;
    this.records.push(rec);
    this.recordIndexByColliderId.set(rec.colliderId, idx);
    if (rec.poleId) {
      this.recordIndexByPoleId.set(rec.poleId, idx);
    }
    const cx = Math.floor(rec.x * INV_CELL_SIZE);
    const cz = Math.floor(rec.z * INV_CELL_SIZE);
    const key = packCell(cx, cz);
    let bucket = this.cells.get(key);
    if (!bucket) {
      bucket = [];
      this.cells.set(key, bucket);
    }
    bucket.push(idx);
  }

  private populateRecords(layout: CityPropsLayoutData): void {
    // 1. Streetlights (height 6.5m, weighty metal pole ~115kg, shears cleanly on vehicle impact!)
    for (let i = 0; i < layout.streetlights.length; i++) {
      const p = layout.streetlights[i];
      this.insertRecord({
        id: `destruct_lamp_${i + 1}`,
        kind: 'streetlight',
        instanceIndex: i,
        colliderId: `prop_lamp_${i + 1}`,
        poleId: null,
        x: p.x,
        y: p.y,
        z: p.z,
        yaw: p.rotationY,
        scale: p.scale,
        radius: 0.34,
        height: 6.45 * p.scale,
        halfWidth: 0.24,
        halfLength: 2.85,
        centerY: 3.1 * p.scale,
        massKg: 115,
        breakSpeedMs: 1.9,
        broken: false,
        brokenAgeSec: 0,
        activeSlotIndex: -1,
      });
    }

    // 2. Traffic light masts (height 5.6m, L-arm signal ~145kg, notifies TrafficLightSystem!)
    for (let i = 0; i < layout.trafficLights.length; i++) {
      const tl = layout.trafficLights[i];
      this.insertRecord({
        id: `destruct_tl_${i + 1}`,
        kind: 'traffic_light',
        instanceIndex: i,
        colliderId: `prop_tl_${i + 1}`,
        poleId: tl.id,
        x: tl.x,
        y: tl.y,
        z: tl.z,
        yaw: tl.rotationY,
        scale: 1.0,
        radius: 0.36,
        height: 5.55,
        halfWidth: 0.28,
        halfLength: 2.6,
        centerY: 2.75,
        massKg: 145,
        breakSpeedMs: 2.1,
        broken: false,
        brokenAgeSec: 0,
        activeSlotIndex: -1,
      });
    }

    // 3. Street signs (height 2.75m, lightweight 28kg)
    for (let i = 0; i < layout.streetSigns.length; i++) {
      const s = layout.streetSigns[i];
      this.insertRecord({
        id: `destruct_sign_${i + 1}`,
        kind: 'street_sign',
        instanceIndex: i,
        colliderId: `prop_sign_${i + 1}`,
        poleId: null,
        x: s.x,
        y: s.y,
        z: s.z,
        yaw: s.rotationY,
        scale: s.scale,
        radius: 0.24,
        height: 2.75 * s.scale,
        halfWidth: 0.2,
        halfLength: 1.3,
        centerY: 1.35 * s.scale,
        massKg: 28,
        breakSpeedMs: 1.2,
        broken: false,
        brokenAgeSec: 0,
        activeSlotIndex: -1,
      });
    }

    // 4. Fire hydrants (height 0.86m, cast iron 45kg)
    for (let i = 0; i < layout.fireHydrants.length; i++) {
      const h = layout.fireHydrants[i];
      this.insertRecord({
        id: `destruct_hydrant_${i + 1}`,
        kind: 'fire_hydrant',
        instanceIndex: i,
        colliderId: `prop_hydrant_${i + 1}`,
        poleId: null,
        x: h.x,
        y: h.y,
        z: h.z,
        yaw: h.rotationY,
        scale: h.scale,
        radius: 0.28,
        height: 0.86 * h.scale,
        halfWidth: 0.24,
        halfLength: 0.42,
        centerY: 0.43 * h.scale,
        massKg: 45,
        breakSpeedMs: 2.2,
        broken: false,
        brokenAgeSec: 0,
        activeSlotIndex: -1,
      });
    }

    // 5. Urban trash bins (height 0.95m, 22kg)
    for (let i = 0; i < layout.trashBins.length; i++) {
      const b = layout.trashBins[i];
      this.insertRecord({
        id: `destruct_bin_${i + 1}`,
        kind: 'trash_bin',
        instanceIndex: i,
        colliderId: `prop_bin_${i + 1}`,
        poleId: null,
        x: b.x,
        y: b.y,
        z: b.z,
        yaw: b.rotationY,
        scale: b.scale,
        radius: 0.32,
        height: 0.95 * b.scale,
        halfWidth: 0.3,
        halfLength: 0.45,
        centerY: 0.46 * b.scale,
        massKg: 22,
        breakSpeedMs: 1.1,
        broken: false,
        brokenAgeSec: 0,
        activeSlotIndex: -1,
      });
    }

    // 6. Park & promenade wooden benches (width 1.92m, 48kg — notifies PedestrianManager on hit!)
    for (let i = 0; i < layout.benches.length; i++) {
      const bn = layout.benches[i];
      this.insertRecord({
        id: `destruct_bench_${i + 1}`,
        kind: 'bench',
        instanceIndex: i,
        colliderId: `prop_bench_${i + 1}`,
        poleId: null,
        x: bn.x,
        y: bn.y,
        z: bn.z,
        yaw: bn.rotationY,
        scale: bn.scale,
        radius: 0.72,
        height: 0.92 * bn.scale,
        halfWidth: 0.94,
        halfLength: 0.36,
        centerY: 0.45 * bn.scale,
        massKg: 48,
        breakSpeedMs: 1.5,
        broken: false,
        brokenAgeSec: 0,
        activeSlotIndex: -1,
      });
    }
  }

  public getFallenPropObstacles(): readonly FallenPropObstacle[] {
    return this.activeFallenProps;
  }

  public getBrokenCount(): number {
    return this.brokenRecordIndices.length;
  }

  /**
   * Programmatically knocks down a traffic light by its `poleId` (also useful for deterministic tests).
   */
  public knockDownTrafficLightById(
    poleId: string,
    impactVx = 12,
    impactVz = 0
  ): boolean {
    const idx = this.recordIndexByPoleId.get(poleId);
    if (idx === undefined) return false;
    return this.breakRecord(idx, impactVx, impactVz, null);
  }

  /**
   * Programmatically restores a traffic light pole by its `poleId`.
   */
  public restoreTrafficLightById(poleId: string): boolean {
    const idx = this.recordIndexByPoleId.get(poleId);
    if (idx === undefined) return false;
    const rec = this.records[idx];
    if (!rec.broken) return false;
    this.restoreRecord(idx);
    const bPos = this.brokenRecordIndices.indexOf(idx);
    if (bPos >= 0) {
      this.brokenRecordIndices.splice(bPos, 1);
    }
    return true;
  }

  public setOnPropDestroyedCallback(
    cb: ((rec: DestructiblePropRecord, impactSpeedMs: number, involvesPlayer: boolean) => void) | null
  ): void {
    this.onPropDestroyedCallback = cb;
  }

  /**
   * Main per-frame update: detects vehicle hits against intact poles/signs, syncs pooled
   * fallen cannon-es bodies with Three.js meshes, updates fallen obstacle export, and restores
   * old broken props once the player drives >115m away. Strictly 0 GC allocations.
   */
  public update(
    dt: number,
    vehicles: readonly VehicleInstance[],
    playerX: number,
    playerZ: number,
    activePlayerVehicleId: string | null = null
  ): void {
    if (this.disposed || dt <= 0) return;

    // 1. Check active moving vehicles against nearby intact knockable props
    for (let v = 0; v < vehicles.length; v++) {
      const veh = vehicles[v];
      if (!veh.rig.root.visible || veh.isSleeping) continue;

      const vx = veh.physics.getVelocityX();
      const vz = veh.physics.getVelocityZ();
      const speedSq = vx * vx + vz * vz;
      if (speedSq < 0.9 * 0.9) continue;

      const speed = Math.sqrt(speedSq);
      const px = veh.physics.getPositionX();
      const py = veh.physics.getPositionY();
      const pz = veh.physics.getPositionZ();
      if (py > 4.2 || py < -1.5) continue;

      const yaw = veh.physics.getYaw();
      const cosY = Math.cos(yaw);
      const sinY = Math.sin(yaw);
      const halfW = veh.specs.halfWidth + 0.14;
      const halfL = veh.specs.halfLength + 0.18;

      const envR = halfL + 1.0;
      const minCx = Math.floor((px - envR) * INV_CELL_SIZE);
      const maxCx = Math.floor((px + envR) * INV_CELL_SIZE);
      const minCz = Math.floor((pz - envR) * INV_CELL_SIZE);
      const maxCz = Math.floor((pz + envR) * INV_CELL_SIZE);

      for (let cx = minCx; cx <= maxCx; cx++) {
        for (let cz = minCz; cz <= maxCz; cz++) {
          const bucket = this.cells.get(packCell(cx, cz));
          if (!bucket) continue;

          for (let i = 0; i < bucket.length; i++) {
            const recIdx = bucket[i];
            const rec = this.records[recIdx];
            if (rec.broken) continue;
            if (speed < rec.breakSpeedMs) continue;

            // Transform prop center into vehicle local frame
            const dx = rec.x - px;
            const dz = rec.z - pz;
            const localX = dx * cosY - dz * sinY;
            const localZ = dx * sinY + dz * cosY;

            const ex = Math.max(0, Math.abs(localX) - halfW);
            const ez = Math.max(0, Math.abs(localZ) - halfL);
            if (ex * ex + ez * ez <= rec.radius * rec.radius) {
              const involvesPlayer =
                activePlayerVehicleId !== null && veh.id === activePlayerVehicleId;
              this.breakRecord(
                recIdx,
                vx,
                vz,
                veh.raycastCar?.chassisBody ?? null,
                involvesPlayer
              );
            }
          }
        }
      }
    }

    // 2. Sync active dynamic fallen meshes with cannon-es bodies & rebuild fallen obstacle list
    this.activeFallenProps.length = 0;
    let fallenExportCount = 0;

    for (let s = 0; s < this.slots.length; s++) {
      const slot = this.slots[s];
      if (!slot.active) continue;
      slot.ageSec += dt;

      const bp = slot.body.position;
      const bq = slot.body.quaternion;
      slot.group.position.set(bp.x, bp.y, bp.z);
      slot.group.quaternion.set(bq.x, bq.y, bq.z, bq.w);

      // Export large fallen poles (streetlights & traffic lights) resting near road surface to Traffic AI
      const rec = this.records[slot.recordIndex];
      if (
        rec &&
        (rec.kind === 'streetlight' || rec.kind === 'traffic_light') &&
        bp.y < 1.8 &&
        bp.y > -0.6 &&
        fallenExportCount < this.fallenPropPool.length
      ) {
        this.dummyQuat.set(bq.x, bq.y, bq.z, bq.w);
        this.eulerScratch.setFromQuaternion(this.dummyQuat, 'YXZ');
        const out = this.fallenPropPool[fallenExportCount++];
        out.id = rec.id;
        out.x = bp.x;
        out.z = bp.z;
        out.yaw = this.eulerScratch.y;
        out.halfWidth = 0.42;
        out.halfLength = rec.halfLength;
        this.activeFallenProps.push(out);
      }
    }

    // 3. Age broken props and restore cleanly once player drives far away (>115m)
    for (let i = this.brokenRecordIndices.length - 1; i >= 0; i--) {
      const recIdx = this.brokenRecordIndices[i];
      const rec = this.records[recIdx];
      rec.brokenAgeSec += dt;

      if (rec.brokenAgeSec >= RESTORE_MIN_AGE_SEC) {
        const dx = rec.x - playerX;
        const dz = rec.z - playerZ;
        if (dx * dx + dz * dz >= RESTORE_MIN_DIST_SQ) {
          this.restoreRecord(recIdx);
          this.brokenRecordIndices.splice(i, 1);
        }
      }
    }

    // 4. Update electrical impact sparks (0 Draw Calls when idle)
    if (this.activeSparkCount > 0) {
      this.updateSparks(dt);
    }
  }

  private acquireSlot(): number {
    let oldestIdx = 0;
    let oldestAge = -1;
    for (let i = 0; i < this.slots.length; i++) {
      if (!this.slots[i].active) return i;
      if (this.slots[i].ageSec > oldestAge) {
        oldestAge = this.slots[i].ageSec;
        oldestIdx = i;
      }
    }
    // Recycle oldest active dynamic fallen prop cleanly (keep its record marked broken until player leaves!)
    this.releaseSlot(oldestIdx);
    return oldestIdx;
  }

  private releaseSlot(slotIdx: number): void {
    const slot = this.slots[slotIdx];
    if (!slot.active) return;
    slot.active = false;
    slot.group.visible = false;
    this.physicsWorld.world.removeBody(slot.body);
    if (slot.recordIndex >= 0 && slot.recordIndex < this.records.length) {
      const rec = this.records[slot.recordIndex];
      if (rec.activeSlotIndex === slotIdx) {
        rec.activeSlotIndex = -1;
      }
    }
    slot.recordIndex = -1;
  }

  private breakRecord(
    recIdx: number,
    impactVx: number,
    impactVz: number,
    hittingCarBody: CANNON.Body | null,
    involvesPlayer = false
  ): boolean {
    const rec = this.records[recIdx];
    if (!rec || rec.broken) return false;

    rec.broken = true;
    rec.brokenAgeSec = 0;
    this.brokenRecordIndices.push(recIdx);

    // 1. Immediately hide static InstancedMesh prop & disable static CollisionWorld collider
    this.propsBuilder?.setPropInstanceHidden(rec.kind, rec.instanceIndex, true);
    this.collisionWorld.setColliderDisabled(rec.colliderId, true);

    // 2. If traffic light, IMMEDIATELY notify TrafficLightSystem so TrafficLightVisuals hides lenses & halo!
    if (rec.kind === 'traffic_light' && rec.poleId && this.trafficLightSystem) {
      this.trafficLightSystem.onTrafficLightBroken(rec.poleId, true);
    }

    // 2B. If bench, IMMEDIATELY notify PedestrianManager so any seated pedestrian stands up!
    if (rec.kind === 'bench' && this.onBenchBrokenCallback) {
      this.onBenchBrokenCallback(rec.colliderId);
    }

    // 2C. Notify CityIncidentBus subscriber (prop_destroyed / hydrant_burst)
    if (this.onPropDestroyedCallback) {
      this.onPropDestroyedCallback(rec, Math.hypot(impactVx, impactVz), involvesPlayer);
    }

    // 3. Apply realistic weighty speed retention bump to hitting car (never stops dead, feels metallic!)
    if (hittingCarBody) {
      const carMass = Math.max(850, hittingCarBody.mass);
      const dampFactor = 1 - Math.min(0.14, Math.max(0.025, rec.massKg / (carMass * 1.45)));
      hittingCarBody.velocity.x *= dampFactor;
      hittingCarBody.velocity.z *= dampFactor;
    }

    // 4. Spawn pooled cannon-es rigid body & Three.js mesh for dramatic tumble!
    const slotIdx = this.acquireSlot();
    const slot = this.slots[slotIdx];
    slot.active = true;
    slot.recordIndex = recIdx;
    slot.ageSec = 0;
    slot.centerY = rec.centerY;
    rec.activeSlotIndex = slotIdx;

    // Configure cannon-es body dimensions & mass to match knocked-down prop
    const body = slot.body;
    body.mass = rec.massKg;
    body.shapes.length = 0;
    body.shapeOffsets.length = 0;
    body.shapeOrientations.length = 0;
    const halfH = Math.max(0.35, rec.height * 0.46);
    body.addShape(new CANNON.Box(new CANNON.Vec3(rec.halfWidth, halfH, rec.halfWidth)));
    body.updateMassProperties();

    body.position.set(rec.x, rec.y + rec.centerY + 0.08, rec.z);
    body.quaternion.setFromAxisAngle(new CANNON.Vec3(0, 1, 0), rec.yaw);

    const speed = Math.hypot(impactVx, impactVz);
    const dirX = speed > 0.1 ? impactVx / speed : Math.sin(rec.yaw);
    const dirZ = speed > 0.1 ? impactVz / speed : Math.cos(rec.yaw);
    const launchSpeed = Math.min(22, Math.max(4.5, speed * 0.78));
    const liftY = rec.kind === 'streetlight' || rec.kind === 'traffic_light' ? 2.6 : 3.8;

    body.velocity.set(dirX * launchSpeed, liftY + Math.min(3.5, speed * 0.14), dirZ * launchSpeed);

    // Base shear torque: pole tips away from the car in the impact direction!
    const tipTorque = Math.min(6.2, Math.max(2.6, speed * 0.36));
    body.angularVelocity.set(
      dirZ * tipTorque + (this.nextRand() - 0.5) * 1.4,
      (this.nextRand() - 0.5) * 2.2,
      -dirX * tipTorque + (this.nextRand() - 0.5) * 1.4
    );
    body.wakeUp();
    this.physicsWorld.world.addBody(body);

    // Bind exact shared geometry & material from CityPropsBuilder onto pooled visual mesh
    if (!this.headless) {
      const asset = this.propsBuilder?.getDestructibleVisualAsset(rec.kind);
      if (asset) {
        slot.primaryMesh.geometry = asset.geometry;
        slot.primaryMesh.material = asset.material;
        slot.primaryMesh.position.set(0, -rec.centerY, 0);
        slot.primaryMesh.scale.setScalar(rec.scale);
        if (asset.extraGeometry && asset.extraMaterial) {
          slot.extraMesh.geometry = asset.extraGeometry;
          slot.extraMesh.material = asset.extraMaterial;
          slot.extraMesh.position.set(0, -rec.centerY, 0);
          slot.extraMesh.scale.setScalar(rec.scale);
          slot.extraMesh.visible = true;
        } else {
          slot.extraMesh.visible = false;
        }
      }
      slot.group.position.set(body.position.x, body.position.y, body.position.z);
      slot.group.quaternion.set(
        body.quaternion.x,
        body.quaternion.y,
        body.quaternion.z,
        body.quaternion.w
      );
      slot.group.visible = true;

      // Electrical & metallic sparks at sheared base
      if (rec.kind === 'streetlight' || rec.kind === 'traffic_light' || rec.kind === 'fire_hydrant') {
        this.spawnSparks(rec.x, rec.y + 0.55, rec.z, dirX, dirZ, rec.kind === 'fire_hydrant' ? 8 : 14);
      }
    }

    return true;
  }

  private restoreRecord(recIdx: number): void {
    const rec = this.records[recIdx];
    if (!rec || !rec.broken) return;

    if (rec.activeSlotIndex >= 0) {
      this.releaseSlot(rec.activeSlotIndex);
    }

    rec.broken = false;
    rec.brokenAgeSec = 0;

    this.propsBuilder?.setPropInstanceHidden(rec.kind, rec.instanceIndex, false);
    this.collisionWorld.setColliderDisabled(rec.colliderId, false);

    if (rec.kind === 'traffic_light' && rec.poleId && this.trafficLightSystem) {
      this.trafficLightSystem.onTrafficLightBroken(rec.poleId, false);
    }
  }

  private spawnSparks(
    x: number,
    y: number,
    z: number,
    dirX: number,
    dirZ: number,
    count: number
  ): void {
    if (!this.sparkMesh) return;
    let spawned = 0;
    for (let i = 0; i < this.sparks.length && spawned < count; i++) {
      const sp = this.sparks[i];
      if (sp.active) continue;
      sp.active = true;
      sp.age = 0;
      sp.life = 0.28 + this.nextRand() * 0.28;
      sp.x = x + (this.nextRand() - 0.5) * 0.25;
      sp.y = y + this.nextRand() * 0.45;
      sp.z = z + (this.nextRand() - 0.5) * 0.25;
      const spread = 2.5 + this.nextRand() * 6.5;
      const angle = this.nextRand() * Math.PI * 2;
      sp.vx = dirX * 3.5 + Math.cos(angle) * spread;
      sp.vy = 2.6 + this.nextRand() * 5.2;
      sp.vz = dirZ * 3.5 + Math.sin(angle) * spread;
      spawned++;
      this.activeSparkCount++;
    }
    if (this.activeSparkCount > 0) {
      this.sparkMesh.visible = true;
    }
  }

  private updateSparks(dt: number): void {
    if (!this.sparkMesh) return;
    let live = 0;
    for (let i = 0; i < this.sparks.length; i++) {
      const sp = this.sparks[i];
      if (!sp.active) {
        this.sparkMesh.setMatrixAt(i, this.hiddenMat);
        continue;
      }
      sp.age += dt;
      if (sp.age >= sp.life) {
        sp.active = false;
        this.sparkMesh.setMatrixAt(i, this.hiddenMat);
        continue;
      }
      sp.vy -= 14.5 * dt;
      sp.x += sp.vx * dt;
      sp.y = Math.max(0.05, sp.y + sp.vy * dt);
      sp.z += sp.vz * dt;
      const fade = 1 - sp.age / sp.life;
      this.dummyPos.set(sp.x, sp.y, sp.z);
      this.dummyQuat.setFromAxisAngle(
        THREE.Object3D.DEFAULT_UP,
        Math.atan2(sp.vx, sp.vz)
      );
      this.dummyScale.set(fade, fade, 0.5 + fade * 1.1);
      this.dummyMat.compose(this.dummyPos, this.dummyQuat, this.dummyScale);
      this.sparkMesh.setMatrixAt(i, this.dummyMat);
      live++;
    }
    this.activeSparkCount = live;
    this.sparkMesh.visible = live > 0;
    this.sparkMesh.instanceMatrix.needsUpdate = true;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (let i = 0; i < this.slots.length; i++) {
      if (this.slots[i].active) {
        this.physicsWorld.world.removeBody(this.slots[i].body);
        this.slots[i].active = false;
      }
    }
    this.sparkGeo?.dispose();
    this.sparkMat?.dispose();
    this.fallbackGeo?.dispose();
    this.fallbackMat?.dispose();
    this.cells.clear();
    this.recordIndexByPoleId.clear();
    this.brokenRecordIndices.length = 0;
    this.activeFallenProps.length = 0;
    this.root.clear();
  }
}
