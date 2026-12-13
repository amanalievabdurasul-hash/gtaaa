import * as THREE from 'three';
import type { JumpRampSpec, PhysicsWorld } from '../physics/PhysicsWorld';

/**
 * Builds a clean, realistic urban stunt jump ramp (concrete wedge body, textured dark asphalt deck,
 * yellow/black hazard launch lip, steel side rails) and registers its exact angled static CANNON.Box
 * collider inside PhysicsWorld so 3D RaycastVehicle suspension compresses, launches, and lands cleanly.
 */
export class StuntRampBuilder {
  public readonly group = new THREE.Group();
  public readonly spec: JumpRampSpec;

  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly materials: THREE.Material[] = [];
  private readonly textures: THREE.Texture[] = [];
  private disposed = false;

  constructor(
    scene: THREE.Scene,
    physicsWorld: PhysicsWorld,
    spec: JumpRampSpec,
    options: { isSoftwareGl?: boolean } = {}
  ) {
    this.spec = spec;
    const isSoftwareGl = options.isSoftwareGl ?? false;

    this.group.name = `StuntRamp_${spec.id}`;
    this.group.position.set(spec.x, spec.groundY, spec.z);
    this.group.rotation.y = spec.yaw;

    // 1. Register exact matching static angled CANNON.Box collider
    physicsWorld.addJumpRamp(spec, true);

    // 2. Build extruded wedge geometry in local space:
    // Entry edge at z = -length/2 (y = 0), Launch lip at z = +length/2 (y = peakHeight)
    const halfW = spec.width * 0.5;
    const halfL = spec.length * 0.5;
    const h = spec.peakHeight;

    const wedgeShape = new THREE.Shape();
    wedgeShape.moveTo(-halfL, 0);
    wedgeShape.lineTo(halfL, 0);
    wedgeShape.lineTo(halfL, h);
    wedgeShape.closePath();

    const wedgeGeo = new THREE.ExtrudeGeometry(wedgeShape, {
      depth: spec.width,
      bevelEnabled: false,
    });
    // ExtrudeGeometry extrudes along +Z from 2D (X=zCoord, Y=yCoord); rotate so X -> +Z, Z -> +X centered
    wedgeGeo.translate(0, 0, -halfW);
    wedgeGeo.rotateY(-Math.PI / 2);
    wedgeGeo.computeVertexNormals();
    this.geometries.push(wedgeGeo);

    const concreteMat = new THREE.MeshStandardMaterial({
      color: 0x7c838b,
      roughness: 0.88,
      metalness: 0.05,
    });
    this.materials.push(concreteMat);

    const wedgeMesh = new THREE.Mesh(wedgeGeo, concreteMat);
    wedgeMesh.castShadow = !isSoftwareGl;
    wedgeMesh.receiveShadow = !isSoftwareGl;
    this.group.add(wedgeMesh);

    // 3. Top asphalt deck strip with yellow/black chevron hazard launch lip
    const slopeAngle = Math.atan2(h, spec.length);
    const hypLen = Math.hypot(spec.length, h);

    const deckTex = this.createRampDeckTexture();
    this.textures.push(deckTex);

    const deckMat = new THREE.MeshStandardMaterial({
      map: deckTex,
      roughness: 0.82,
      metalness: 0.06,
    });
    this.materials.push(deckMat);

    const deckGeo = new THREE.PlaneGeometry(spec.width - 0.16, hypLen);
    deckGeo.rotateX(-Math.PI / 2);
    this.geometries.push(deckGeo);

    const deckMesh = new THREE.Mesh(deckGeo, deckMat);
    // Offset slightly along top normal (+0.015m) to prevent any Z-fighting with wedge
    const cosA = Math.cos(slopeAngle);
    const sinA = Math.sin(slopeAngle);
    deckMesh.position.set(0, h * 0.5 + 0.015 * cosA, -0.015 * sinA);
    deckMesh.rotation.x = -slopeAngle;
    deckMesh.receiveShadow = !isSoftwareGl;
    this.group.add(deckMesh);

    // 4. Low steel side edge curbs along both sides of the ramp
    const railMat = new THREE.MeshStandardMaterial({
      color: 0xd99b18,
      roughness: 0.45,
      metalness: 0.35,
    });
    this.materials.push(railMat);

    const railGeo = new THREE.BoxGeometry(0.14, 0.16, hypLen);
    this.geometries.push(railGeo);

    for (const side of [-1, 1]) {
      const rail = new THREE.Mesh(railGeo, railMat);
      rail.position.set(
        side * (halfW - 0.07),
        h * 0.5 + 0.08 * cosA,
        -0.08 * sinA
      );
      rail.rotation.x = -slopeAngle;
      rail.castShadow = !isSoftwareGl;
      rail.receiveShadow = !isSoftwareGl;
      this.group.add(rail);
    }

    scene.add(this.group);
  }

  private createRampDeckTexture(): THREE.CanvasTexture {
    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 512;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      // Dark textured asphalt runway
      ctx.fillStyle = '#2d3138';
      ctx.fillRect(0, 0, 256, 512);

      // Subtle tire-wear longitudinal tracks
      ctx.fillStyle = 'rgba(20, 22, 26, 0.32)';
      ctx.fillRect(46, 0, 38, 512);
      ctx.fillRect(172, 0, 38, 512);

      // White painted runway chevrons pointing toward launch edge (bottom = +Z in UV after rotateX)
      ctx.fillStyle = 'rgba(240, 244, 248, 0.72)';
      for (let y = 120; y <= 360; y += 110) {
        ctx.beginPath();
        ctx.moveTo(128, y + 48);
        ctx.lineTo(188, y);
        ctx.lineTo(188, y + 22);
        ctx.lineTo(128, y + 70);
        ctx.lineTo(68, y + 22);
        ctx.lineTo(68, y);
        ctx.closePath();
        ctx.fill();
      }

      // High-visibility yellow/black hazard launch lip at the top edge
      const lipY = 446;
      ctx.fillStyle = '#f2b705';
      ctx.fillRect(0, lipY, 256, 66);
      ctx.fillStyle = '#181b20';
      for (let x = -64; x < 320; x += 48) {
        ctx.beginPath();
        ctx.moveTo(x, lipY);
        ctx.lineTo(x + 24, lipY);
        ctx.lineTo(x + 56, 512);
        ctx.lineTo(x + 32, 512);
        ctx.closePath();
        ctx.fill();
      }
    }

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    tex.needsUpdate = true;
    return tex;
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
    for (let i = 0; i < this.textures.length; i++) {
      this.textures[i].dispose();
    }
    this.group.clear();
    this.group.parent?.remove(this.group);
  }
}
