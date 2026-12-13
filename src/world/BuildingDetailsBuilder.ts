import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import {
  AviationBeaconSpec,
  BuildingArchitecturePlan,
  InstancedTransformSpec,
  computeAviationBeaconIntensity,
} from './buildingArchitecture';

/**
 * InstancedMesh builder for all 3D architectural facade & rooftop details across the 1000x1000m city:
 * - 3D Balconies (concrete slab + dark metal/glass railing — 2 draw calls)
 * - Striped & solid sloped Storefront Awnings (1 draw call)
 * - Exterior Wall AC Condenser Units with fan louver texture (1 draw call)
 * - Rooftop Industrial HVAC / Chiller Units (1 draw call)
 * - Rooftop Elevator / Stairwell Bulkheads with service door (1 draw call)
 * - Classic Wooden-Steel Rooftop Water Towers on stilts (1 draw call)
 * - Skyscraper Roof Spires & Antennas (1 draw call)
 * - Rhythmically blinking Red Aviation Warning Beacons on tall towers (1 draw call, 0 GC update)
 *
 * Total across the ENTIRE city: strictly 9 Draw Calls!
 * Mobile shadow optimization: small props (AC units, HVAC, antennas, beacons) set castShadow = false
 * on mobile so the 1024x1024 shadow map stays crisp and fast at 60 FPS.
 */

export interface BuildingDetailsOptions {
  isMobile?: boolean;
  maxAnisotropy?: number;
}

function createCanvasTexture(
  w: number,
  h: number,
  draw: (ctx: CanvasRenderingContext2D, w: number, h: number) => void,
  anisotropy: number
): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    draw(ctx, w, h);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = Math.min(4, Math.max(1, anisotropy));
  tex.needsUpdate = true;
  return tex;
}

function paintVertexColor(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const col = new THREE.Color(hex);
  const count = geo.attributes.position.count;
  const arr = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    arr[i * 3] = col.r;
    arr[i * 3 + 1] = col.g;
    arr[i * 3 + 2] = col.b;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

function mergePartsClean(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const normalized = parts.map((p) => {
    const g = p.index ? p.toNonIndexed() : p.clone();
    p.dispose();
    return g;
  });
  const merged = mergeGeometries(normalized, false);
  for (const g of normalized) g.dispose();
  if (!merged) {
    throw new Error('Failed to merge BuildingDetailsBuilder composite geometry');
  }
  merged.computeBoundingSphere();
  return merged;
}

export class BuildingDetailsBuilder {
  public readonly root = new THREE.Group();

  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly materials: THREE.Material[] = [];
  private readonly textures: THREE.Texture[] = [];
  private readonly isMobile: boolean;

  private beaconMesh: THREE.InstancedMesh | null = null;
  private readonly beacons: AviationBeaconSpec[] = [];
  private elapsedSec = 0;
  private lastNightFactor = -1;
  private disposed = false;

  // Pre-allocated zero-GC scratch color for blinking red aviation beacons
  private readonly beaconColorScratch = new THREE.Color();

  constructor(plan: BuildingArchitecturePlan, options: BuildingDetailsOptions = {}) {
    this.root.name = 'CityBuildingDetailsRoot';
    this.isMobile = options.isMobile ?? false;
    const anisotropy = options.maxAnisotropy ?? 4;

    this.buildBalconies(plan.balconies);
    this.buildAwnings(plan.awnings, anisotropy);
    this.buildAcUnits(plan.acUnits, anisotropy);
    this.buildRoofHvac(plan.roofHvac, anisotropy);
    this.buildRoofBulkheads(plan.roofBulkheads, anisotropy);
    this.buildWaterTowers(plan.waterTowers, anisotropy);
    this.buildRoofAntennas(plan.roofAntennas);
    this.buildAviationBeacons(plan.aviationBeacons);
  }

  private trackGeo<T extends THREE.BufferGeometry>(g: T): T {
    this.geometries.push(g);
    return g;
  }

  private trackMat<T extends THREE.Material>(m: T): T {
    this.materials.push(m);
    return m;
  }

  private trackTex<T extends THREE.Texture>(t: T): T {
    this.textures.push(t);
    return t;
  }

  private populateInstances(
    mesh: THREE.InstancedMesh,
    specs: readonly InstancedTransformSpec[],
    useColors = false
  ): void {
    const dummy = new THREE.Object3D();
    const color = new THREE.Color();
    for (let i = 0; i < specs.length; i++) {
      const s = specs[i];
      dummy.position.set(s.x, s.y, s.z);
      dummy.rotation.set(0, s.rotY, 0);
      dummy.scale.set(s.sx, s.sy, s.sz);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
      if (useColors && s.color) {
        color.setRGB(s.color.r, s.color.g, s.color.b);
        mesh.setColorAt(i, color);
      }
    }
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.computeBoundingSphere();
  }

  /**
   * 1. 3D Projecting Balconies (2 Draw Calls total: Concrete Deck + Tinted Glass/Metal Railing).
   * Unit scale: width = 1.0, height = 1.0, depth = 1.0 (scaled per instance to ~2.55m x 1.0m x 1.05m).
   */
  private buildBalconies(specs: readonly InstancedTransformSpec[]): void {
    if (specs.length === 0) return;

    // Part A: Concrete balcony floor slab + underside drip fascia
    const slabParts: THREE.BufferGeometry[] = [];
    const mainSlab = new THREE.BoxGeometry(1.0, 0.18, 1.0);
    mainSlab.translate(0, 0.09, 0);
    slabParts.push(mainSlab);

    const lip = new THREE.BoxGeometry(1.04, 0.08, 1.04);
    lip.translate(0, 0.16, 0);
    slabParts.push(lip);

    const slabGeo = this.trackGeo(mergePartsClean(slabParts));
    const slabMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xffffff,
        roughness: 0.84,
        metalness: 0.04,
      })
    );
    const slabMesh = new THREE.InstancedMesh(slabGeo, slabMat, specs.length);
    slabMesh.name = 'InstancedBalconySlabs';
    slabMesh.castShadow = true;
    slabMesh.receiveShadow = true;
    this.populateInstances(slabMesh, specs, true);
    this.root.add(slabMesh);

    // Part B: Dark anodized metal railing frame + tinted architectural balustrade panel
    const railParts: THREE.BufferGeometry[] = [];
    const railH = 0.96;
    const baseY = 0.18;
    const topY = baseY + railH;

    // Top handrail (front + left + right)
    const frontRail = paintVertexColor(new THREE.BoxGeometry(1.0, 0.055, 0.055), 0x262d36);
    frontRail.translate(0, topY, 0.47);
    railParts.push(frontRail);

    const leftRail = paintVertexColor(new THREE.BoxGeometry(0.05, 0.055, 0.96), 0x262d36);
    leftRail.translate(-0.48, topY, 0);
    railParts.push(leftRail);

    const rightRail = paintVertexColor(new THREE.BoxGeometry(0.05, 0.055, 0.96), 0x262d36);
    rightRail.translate(0.48, topY, 0);
    railParts.push(rightRail);

    // 4 Corner & mid vertical stanchion posts
    const postXs = [-0.48, -0.16, 0.16, 0.48];
    for (const px of postXs) {
      const post = paintVertexColor(new THREE.BoxGeometry(0.036, railH, 0.036), 0x2b323b);
      post.translate(px, baseY + railH * 0.5, 0.47);
      railParts.push(post);
    }

    // Recessed tinted glass balustrade panel (front & sides)
    const frontGlass = paintVertexColor(new THREE.BoxGeometry(0.94, railH - 0.1, 0.02), 0x5c7f99);
    frontGlass.translate(0, baseY + railH * 0.48, 0.465);
    railParts.push(frontGlass);

    const sideGlassL = paintVertexColor(new THREE.BoxGeometry(0.02, railH - 0.1, 0.92), 0x5c7f99);
    sideGlassL.translate(-0.475, baseY + railH * 0.48, 0);
    railParts.push(sideGlassL);

    const sideGlassR = paintVertexColor(new THREE.BoxGeometry(0.02, railH - 0.1, 0.92), 0x5c7f99);
    sideGlassR.translate(0.475, baseY + railH * 0.48, 0);
    railParts.push(sideGlassR);

    const railGeo = this.trackGeo(mergePartsClean(railParts));
    const railMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xffffff,
        vertexColors: true,
        roughness: 0.22,
        metalness: 0.55,
        transparent: true,
        opacity: 0.84,
      })
    );
    const railMesh = new THREE.InstancedMesh(railGeo, railMat, specs.length);
    railMesh.name = 'InstancedBalconyRailings';
    railMesh.castShadow = !this.isMobile;
    railMesh.receiveShadow = true;
    this.populateInstances(railMesh, specs, false);
    this.root.add(railMesh);
  }

  /**
   * 2. Striped / Solid Sloped Fabric Storefront Awnings (1 Draw Call).
   */
  private buildAwnings(specs: readonly InstancedTransformSpec[], anisotropy: number): void {
    if (specs.length === 0) return;

    // Wedge prism awning with vertical front valance
    const shape = new THREE.Shape();
    shape.moveTo(-0.5, 0.48); // top back against wall
    shape.lineTo(0.5, -0.04); // front sloped lip
    shape.lineTo(0.5, -0.26); // front valance bottom
    shape.lineTo(0.44, -0.26);
    shape.lineTo(0.44, -0.06);
    shape.lineTo(-0.5, 0.36);
    shape.closePath();

    const extrude = new THREE.ExtrudeGeometry(shape, {
      depth: 1.0,
      bevelEnabled: false,
    });
    // Rotate so width is along X (-0.5..0.5) and projection goes toward +Z (-0.5..+0.5)
    extrude.translate(0, 0, -0.5);
    extrude.rotateY(-Math.PI * 0.5);
    extrude.computeVertexNormals();
    const geo = this.trackGeo(extrude);

    // Crisp fabric stripe pattern texture (multiplied cleanly by per-instance awning color!)
    const tex = this.trackTex(
      createCanvasTexture(
        128,
        128,
        (ctx, w, h) => {
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, w, h);
          ctx.fillStyle = '#c7c2ba';
          const stripes = 6;
          const sw = w / stripes;
          for (let i = 0; i < stripes; i += 2) {
            ctx.fillRect(i * sw, 0, sw * 0.46, h);
          }
          // Subtle bottom hem seam
          ctx.fillStyle = 'rgba(0,0,0,0.16)';
          ctx.fillRect(0, h - 8, w, 8);
        },
        anisotropy
      )
    );

    const mat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xffffff,
        map: tex,
        roughness: 0.88,
        metalness: 0.02,
      })
    );

    const mesh = new THREE.InstancedMesh(geo, mat, specs.length);
    mesh.name = 'InstancedStorefrontAwnings';
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    this.populateInstances(mesh, specs, true);
    this.root.add(mesh);
  }

  /**
   * 3. Exterior Wall-Mounted AC Condenser Units with fan grille texture (1 Draw Call).
   */
  private buildAcUnits(specs: readonly InstancedTransformSpec[], anisotropy: number): void {
    if (specs.length === 0) return;

    const parts: THREE.BufferGeometry[] = [];
    const body = new THREE.BoxGeometry(0.84, 0.58, 0.44);
    parts.push(body);
    // Steel wall mounting brackets underneath
    const brL = new THREE.BoxGeometry(0.06, 0.14, 0.42);
    brL.translate(-0.28, -0.34, -0.02);
    parts.push(brL);
    const brR = new THREE.BoxGeometry(0.06, 0.14, 0.42);
    brR.translate(0.28, -0.34, -0.02);
    parts.push(brR);

    const geo = this.trackGeo(mergePartsClean(parts));

    const tex = this.trackTex(
      createCanvasTexture(
        128,
        128,
        (ctx, w, h) => {
          ctx.fillStyle = '#d4d8dd';
          ctx.fillRect(0, 0, w, h);
          ctx.strokeStyle = '#9aa2ad';
          ctx.lineWidth = 4;
          ctx.strokeRect(4, 4, w - 8, h - 8);
          // Dark circular condenser fan grille
          ctx.fillStyle = '#2b313a';
          ctx.beginPath();
          ctx.arc(w * 0.36, h * 0.5, w * 0.28, 0, Math.PI * 2);
          ctx.fill();
          ctx.strokeStyle = '#6c7582';
          ctx.lineWidth = 2;
          for (let r = 8; r < w * 0.27; r += 8) {
            ctx.beginPath();
            ctx.arc(w * 0.36, h * 0.5, r, 0, Math.PI * 2);
            ctx.stroke();
          }
          // Side intake louver slats
          ctx.fillStyle = '#5b636e';
          for (let y = h * 0.22; y < h * 0.78; y += 9) {
            ctx.fillRect(w * 0.7, y, w * 0.2, 4);
          }
        },
        anisotropy
      )
    );

    const mat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xffffff,
        map: tex,
        roughness: 0.68,
        metalness: 0.28,
      })
    );

    const mesh = new THREE.InstancedMesh(geo, mat, specs.length);
    mesh.name = 'InstancedWallAcUnits';
    mesh.castShadow = !this.isMobile;
    mesh.receiveShadow = true;
    this.populateInstances(mesh, specs, false);
    this.root.add(mesh);
  }

  /**
   * 4. Rooftop Industrial HVAC / Chiller Units with dual fan shrouds (1 Draw Call).
   */
  private buildRoofHvac(specs: readonly InstancedTransformSpec[], anisotropy: number): void {
    if (specs.length === 0) return;

    const parts: THREE.BufferGeometry[] = [];
    // Base industrial steel skid + main box
    const skid = paintVertexColor(new THREE.BoxGeometry(3.1, 0.22, 2.0), 0x454d58);
    skid.translate(0, 0.11, 0);
    parts.push(skid);

    const housing = paintVertexColor(new THREE.BoxGeometry(2.9, 1.35, 1.85), 0xadb5bf);
    housing.translate(0, 0.9, 0);
    parts.push(housing);

    // Two top circular exhaust fan shrouds
    const fan1 = paintVertexColor(new THREE.CylinderGeometry(0.55, 0.58, 0.28, 12), 0x383f49);
    fan1.translate(-0.72, 1.7, 0);
    parts.push(fan1);

    const fan2 = paintVertexColor(new THREE.CylinderGeometry(0.55, 0.58, 0.28, 12), 0x383f49);
    fan2.translate(0.72, 1.7, 0);
    parts.push(fan2);

    // Side galvanized duct elbow
    const duct = paintVertexColor(new THREE.BoxGeometry(0.65, 0.72, 0.72), 0x8e98a4);
    duct.translate(1.75, 0.65, 0);
    parts.push(duct);

    const geo = this.trackGeo(mergePartsClean(parts));

    const tex = this.trackTex(
      createCanvasTexture(
        128,
        128,
        (ctx, w, h) => {
          ctx.fillStyle = '#d0d5dc';
          ctx.fillRect(0, 0, w, h);
          ctx.fillStyle = '#6c7582';
          for (let y = 14; y < h - 14; y += 14) {
            ctx.fillRect(10, y, w - 20, 5);
          }
        },
        anisotropy
      )
    );

    const mat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xffffff,
        vertexColors: true,
        map: tex,
        roughness: 0.64,
        metalness: 0.36,
      })
    );

    const mesh = new THREE.InstancedMesh(geo, mat, specs.length);
    mesh.name = 'InstancedRoofHvac';
    mesh.castShadow = !this.isMobile;
    mesh.receiveShadow = true;
    this.populateInstances(mesh, specs, false);
    this.root.add(mesh);
  }

  /**
   * 5. Rooftop Elevator / Stairwell Bulkheads with service door & cap lip (1 Draw Call).
   */
  private buildRoofBulkheads(specs: readonly InstancedTransformSpec[], anisotropy: number): void {
    if (specs.length === 0) return;

    const parts: THREE.BufferGeometry[] = [];
    const main = paintVertexColor(new THREE.BoxGeometry(4.2, 2.85, 3.4), 0xc5c1b8);
    main.translate(0, 1.425, 0);
    parts.push(main);

    const cap = paintVertexColor(new THREE.BoxGeometry(4.5, 0.24, 3.7), 0x5c636e);
    cap.translate(0, 2.95, 0);
    parts.push(cap);

    // Steel rooftop access door slightly protruding on +Z side
    const door = paintVertexColor(new THREE.BoxGeometry(1.08, 2.1, 0.1), 0x3b444f);
    door.translate(0.95, 1.05, 1.72);
    parts.push(door);

    const geo = this.trackGeo(mergePartsClean(parts));

    const tex = this.trackTex(
      createCanvasTexture(
        128,
        128,
        (ctx, w, h) => {
          ctx.fillStyle = '#d5d2cc';
          ctx.fillRect(0, 0, w, h);
          ctx.strokeStyle = 'rgba(70,74,82,0.22)';
          ctx.lineWidth = 2;
          for (let y = 0; y < h; y += 32) {
            ctx.beginPath();
            ctx.moveTo(0, y);
            ctx.lineTo(w, y);
            ctx.stroke();
          }
        },
        anisotropy
      )
    );

    const mat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xffffff,
        vertexColors: true,
        map: tex,
        roughness: 0.82,
        metalness: 0.1,
      })
    );

    const mesh = new THREE.InstancedMesh(geo, mat, specs.length);
    mesh.name = 'InstancedRoofBulkheads';
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    this.populateInstances(mesh, specs, false);
    this.root.add(mesh);
  }

  /**
   * 6. Iconic Classic Wooden-Steel Rooftop Water Towers on Stilts (1 Draw Call).
   */
  private buildWaterTowers(specs: readonly InstancedTransformSpec[], anisotropy: number): void {
    if (specs.length === 0) return;

    const parts: THREE.BufferGeometry[] = [];
    // 4 steel lattice support legs
    const legOff = 1.05;
    const legH = 2.55;
    const legCoords = [
      [-legOff, -legOff],
      [legOff, -legOff],
      [-legOff, legOff],
      [legOff, legOff],
    ];
    for (const [lx, lz] of legCoords) {
      const leg = paintVertexColor(new THREE.BoxGeometry(0.18, legH, 0.18), 0x3a4049);
      leg.translate(lx, legH * 0.5, lz);
      parts.push(leg);
    }

    // Horizontal steel platform deck
    const deck = paintVertexColor(new THREE.CylinderGeometry(1.72, 1.72, 0.2, 12), 0x454c56);
    deck.translate(0, legH + 0.1, 0);
    parts.push(deck);

    // Classic weathered cedar stave barrel
    const barrel = paintVertexColor(new THREE.CylinderGeometry(1.52, 1.56, 2.75, 14), 0x9e734e);
    barrel.translate(0, legH + 0.2 + 1.375, 0);
    parts.push(barrel);

    // Dark iron tension hoops around barrel
    for (const hy of [legH + 0.65, legH + 1.55, legH + 2.45]) {
      const hoop = paintVertexColor(new THREE.CylinderGeometry(1.59, 1.59, 0.1, 14), 0x2d323a);
      hoop.translate(0, hy, 0);
      parts.push(hoop);
    }

    // Conical dark shingled roof cap
    const cone = paintVertexColor(new THREE.ConeGeometry(1.78, 1.25, 14), 0x4e545c);
    cone.translate(0, legH + 2.95 + 0.625, 0);
    parts.push(cone);

    const geo = this.trackGeo(mergePartsClean(parts));

    const tex = this.trackTex(
      createCanvasTexture(
        128,
        128,
        (ctx, w, h) => {
          ctx.fillStyle = '#ddd6cc';
          ctx.fillRect(0, 0, w, h);
          ctx.fillStyle = 'rgba(45,32,20,0.22)';
          for (let x = 0; x < w; x += 8) {
            ctx.fillRect(x, 0, 2, h);
          }
        },
        anisotropy
      )
    );

    const mat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xffffff,
        vertexColors: true,
        map: tex,
        roughness: 0.85,
        metalness: 0.14,
      })
    );

    const mesh = new THREE.InstancedMesh(geo, mat, specs.length);
    mesh.name = 'InstancedWaterTowers';
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    this.populateInstances(mesh, specs, false);
    this.root.add(mesh);
  }

  /**
   * 7. Skyscraper Rooftop Spires & Broadcast Antennas (1 Draw Call, base height = 10.0m).
   */
  private buildRoofAntennas(specs: readonly InstancedTransformSpec[]): void {
    if (specs.length === 0) return;

    const parts: THREE.BufferGeometry[] = [];
    // Concrete/steel mounting plinth
    const base = paintVertexColor(new THREE.BoxGeometry(1.5, 0.9, 1.5), 0x4c5460);
    base.translate(0, 0.45, 0);
    parts.push(base);

    // Tapered structural spire mast (total 10.0m tall)
    const lowerMast = paintVertexColor(new THREE.CylinderGeometry(0.22, 0.42, 4.8, 8), 0x8f99a6);
    lowerMast.translate(0, 0.9 + 2.4, 0);
    parts.push(lowerMast);

    const upperMast = paintVertexColor(new THREE.CylinderGeometry(0.06, 0.2, 4.3, 8), 0xc4ccd6);
    upperMast.translate(0, 5.7 + 2.15, 0);
    parts.push(upperMast);

    // Communication crossbars / rings
    const ring1 = paintVertexColor(new THREE.CylinderGeometry(0.65, 0.65, 0.14, 8), 0x626c78);
    ring1.translate(0, 5.6, 0);
    parts.push(ring1);

    const bar = paintVertexColor(new THREE.BoxGeometry(2.1, 0.09, 0.09), 0xaeb7c2);
    bar.translate(0, 7.6, 0);
    parts.push(bar);

    const geo = this.trackGeo(mergePartsClean(parts));
    const mat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xffffff,
        vertexColors: true,
        roughness: 0.36,
        metalness: 0.72,
      })
    );

    const mesh = new THREE.InstancedMesh(geo, mat, specs.length);
    mesh.name = 'InstancedRoofAntennas';
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    this.populateInstances(mesh, specs, false);
    this.root.add(mesh);
  }

  /**
   * 8. Red Aviation Warning Beacons on Tall Skyscraper Tips (1 Draw Call, animated at night).
   * Uses toneMapped:false MeshBasicMaterial so per-instance HDR RGB (> 1.5) pulses cleanly with UnrealBloomPass.
   */
  private buildAviationBeacons(specs: readonly AviationBeaconSpec[]): void {
    if (specs.length === 0) return;
    this.beacons.push(...specs);

    const geo = this.trackGeo(new THREE.SphereGeometry(0.38, 8, 6));
    const mat = this.trackMat(
      new THREE.MeshBasicMaterial({
        color: 0xffffff,
        toneMapped: false,
      })
    );

    const mesh = new THREE.InstancedMesh(geo, mat, specs.length);
    mesh.name = 'InstancedAviationBeacons';
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    mesh.frustumCulled = false;

    const dummy = new THREE.Object3D();
    const initCol = new THREE.Color(0x5c1818);
    for (let i = 0; i < specs.length; i++) {
      const b = specs[i];
      dummy.position.set(b.x, b.y, b.z);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
      mesh.setColorAt(i, initCol);
    }
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.computeBoundingSphere();

    this.beaconMesh = mesh;
    this.root.add(mesh);
  }

  /**
   * Rhythmically pulses red aviation warning lights on skyscraper spires at night.
   * Strictly 0 heap allocations per frame!
   */
  public update(dt: number, nightFactor: number): void {
    if (this.disposed || !this.beaconMesh || this.beacons.length === 0) {
      return;
    }

    const nf = Math.max(0, Math.min(1, nightFactor));
    if (nf <= 0.05 && this.lastNightFactor <= 0.05 && this.lastNightFactor >= 0) {
      return;
    }
    this.lastNightFactor = nf;
    this.elapsedSec += dt;

    const col = this.beaconColorScratch;
    for (let i = 0; i < this.beacons.length; i++) {
      const b = this.beacons[i];
      if (nf <= 0.05) {
        // Subtle dark crimson aviation glass dome by day
        col.setRGB(0.38, 0.08, 0.08);
      } else {
        const intensity = computeAviationBeaconIntensity(this.elapsedSec, b.phase, nf);
        // HDR red > 1.8 at peak flash catches UnrealBloomPass beautifully against the night sky!
        col.setRGB(0.42 + intensity * 2.4, 0.06 + intensity * 0.22, 0.06 + intensity * 0.14);
      }
      this.beaconMesh.setColorAt(i, col);
    }
    if (this.beaconMesh.instanceColor) {
      this.beaconMesh.instanceColor.needsUpdate = true;
    }
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const g of this.geometries) g.dispose();
    for (const m of this.materials) m.dispose();
    for (const t of this.textures) t.dispose();
    this.geometries.length = 0;
    this.materials.length = 0;
    this.textures.length = 0;
    this.beacons.length = 0;
    this.beaconMesh = null;
    this.root.clear();
  }
}
