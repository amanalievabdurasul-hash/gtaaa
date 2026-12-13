import * as THREE from 'three';

const GROUND_SIZE = 1000; // 1000 x 1000 meters
const GRID_CELL_METERS = 10; // 1 cell = 10 meters
const TILE_METERS = 100; // 10x10 cells per texture repeat

const SKY_HORIZON_COLOR = 0xcad7e4;
const SKY_ZENITH_COLOR = 0x5584bc;
const SKY_GROUND_COLOR = 0x7e8792;

/**
 * Temporary proving ground scene (Step 1) for verifying scale (10m grid),
 * daylight PBR lighting, directional shadows, atmospheric fog, and FPS.
 */
export class TestScene {
  public readonly root = new THREE.Group();

  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly materials: THREE.Material[] = [];
  private readonly textures: THREE.Texture[] = [];

  constructor(scene: THREE.Scene, maxAnisotropy: number, shadowMapSize = 2048) {
    this.root.name = 'TestSceneRoot';

    // Horizon-matched atmospheric fog so the 1000m plane dissolves cleanly into the sky
    scene.background = new THREE.Color(SKY_HORIZON_COLOR);
    scene.fog = new THREE.Fog(SKY_HORIZON_COLOR, 140, 490);

    this.buildSkyDome();
    this.buildLighting(shadowMapSize);
    this.buildGroundPlane(maxAnisotropy);
    this.buildOriginReference();
    this.buildScaleTestBlocks();

    scene.add(this.root);
  }

  private trackGeometry<T extends THREE.BufferGeometry>(geo: T): T {
    this.geometries.push(geo);
    return geo;
  }

  private trackMaterial<T extends THREE.Material>(mat: T): T {
    this.materials.push(mat);
    return mat;
  }

  private trackTexture<T extends THREE.Texture>(tex: T): T {
    this.textures.push(tex);
    return tex;
  }

  /**
   * Procedural daylight atmospheric sky dome matching the horizon fog color.
   */
  private buildSkyDome(): void {
    const skyGeo = this.trackGeometry(new THREE.SphereGeometry(900, 32, 16));
    const skyMat = this.trackMaterial(
      new THREE.ShaderMaterial({
        side: THREE.BackSide,
        depthWrite: false,
        fog: false,
        uniforms: {
          uZenithColor: { value: new THREE.Color(SKY_ZENITH_COLOR) },
          uHorizonColor: { value: new THREE.Color(SKY_HORIZON_COLOR) },
          uGroundColor: { value: new THREE.Color(SKY_GROUND_COLOR) },
        },
        vertexShader: `
          varying vec3 vWorldDirection;
          void main() {
            vWorldDirection = normalize(position);
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          }
        `,
        fragmentShader: `
          uniform vec3 uZenithColor;
          uniform vec3 uHorizonColor;
          uniform vec3 uGroundColor;
          varying vec3 vWorldDirection;
          void main() {
            float h = vWorldDirection.y;
            vec3 col = h >= 0.0
              ? mix(uHorizonColor, uZenithColor, pow(clamp(h, 0.0, 1.0), 0.55))
              : mix(uHorizonColor, uGroundColor, pow(clamp(-h, 0.0, 1.0), 0.45));
            gl_FragColor = vec4(col, 1.0);
          }
        `,
      })
    );

    const skyDome = new THREE.Mesh(skyGeo, skyMat);
    skyDome.name = 'SkyDome';
    skyDome.frustumCulled = false;
    this.root.add(skyDome);
  }

  /**
   * Warm directional sunlight with soft shadows + cool/warm HemisphereLight fill.
   */
  private buildLighting(shadowMapSize: number): void {
    const hemiLight = new THREE.HemisphereLight(0x9bc8f7, 0x524f49, 0.68);
    hemiLight.position.set(0, 120, 0);
    this.root.add(hemiLight);

    // Primary warm sun key light with tight orthographic shadow frustum
    const sunLight = new THREE.DirectionalLight(0xfff0d4, 2.05);
    sunLight.position.set(85, 118, 68);
    sunLight.castShadow = true;

    const shadowBounds = 95;
    sunLight.shadow.mapSize.width = shadowMapSize;
    sunLight.shadow.mapSize.height = shadowMapSize;
    sunLight.shadow.camera.near = 15;
    sunLight.shadow.camera.far = 320;
    sunLight.shadow.camera.left = -shadowBounds;
    sunLight.shadow.camera.right = shadowBounds;
    sunLight.shadow.camera.top = shadowBounds;
    sunLight.shadow.camera.bottom = -shadowBounds;
    sunLight.shadow.bias = -0.0004;
    sunLight.shadow.normalBias = 0.03;
    sunLight.shadow.radius = 2.5;

    this.root.add(sunLight);
    this.root.add(sunLight.target);

    // Subtle cool sky bounce / rim directional light (unshadowed) for crisp architectural edges
    const rimLight = new THREE.DirectionalLight(0xb8d7ff, 0.42);
    rimLight.position.set(-70, 55, -80);
    this.root.add(rimLight);
  }

  /**
   * Generates a crisp procedural 100m x 100m tile texture where every cell = 10m x 10m,
   * paired with a subtle micro-surface bump map for architectural realism.
   */
  private createGridTextures(maxAnisotropy: number): {
    colorMap: THREE.CanvasTexture;
    bumpMap: THREE.CanvasTexture;
  } {
    const size = 1024;
    const cellsPerTile = TILE_METERS / GRID_CELL_METERS; // 10 cells
    const cellPx = size / cellsPerTile; // 102.4px per 10m cell

    // 1. Albedo grid texture
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d')!;

    // Calibrated architectural mid-slate concrete base (prevents blown-out floor under daylight)
    ctx.fillStyle = '#9aa3ad';
    ctx.fillRect(0, 0, size, size);

    // Subtle alternating 10m checkerboard tint for effortless spatial depth reading
    for (let gx = 0; gx < cellsPerTile; gx++) {
      for (let gz = 0; gz < cellsPerTile; gz++) {
        if ((gx + gz) % 2 === 0) {
          ctx.fillStyle = 'rgba(255, 255, 255, 0.055)';
          ctx.fillRect(gx * cellPx, gz * cellPx, cellPx, cellPx);
        }
      }
    }

    // Subtle 5m half-cell hairline ticks
    ctx.strokeStyle = 'rgba(30, 41, 59, 0.14)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let i = 0; i < cellsPerTile; i++) {
      const mid = (i + 0.5) * cellPx;
      ctx.moveTo(mid, 0);
      ctx.lineTo(mid, size);
      ctx.moveTo(0, mid);
      ctx.lineTo(size, mid);
    }
    ctx.stroke();

    // Primary 10m grid lines (1 cell = 10m)
    ctx.strokeStyle = 'rgba(23, 33, 47, 0.45)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    for (let i = 1; i < cellsPerTile; i++) {
      const pos = i * cellPx;
      ctx.moveTo(pos, 0);
      ctx.lineTo(pos, size);
      ctx.moveTo(0, pos);
      ctx.lineTo(size, pos);
    }
    ctx.stroke();

    // Major 100m block boundary lines (drawn on edges so tile repeats seamlessly)
    ctx.strokeStyle = 'rgba(15, 23, 42, 0.78)';
    ctx.lineWidth = 4;
    ctx.strokeRect(0, 0, size, size);

    // Subtle cross-ticks at 10m intersections for calibration feel
    ctx.fillStyle = 'rgba(15, 23, 42, 0.55)';
    for (let gx = 0; gx <= cellsPerTile; gx++) {
      for (let gz = 0; gz <= cellsPerTile; gz++) {
        const px = gx * cellPx;
        const pz = gz * cellPx;
        ctx.fillRect(px - 2.5, pz - 2.5, 5, 5);
      }
    }

    const colorMap = this.trackTexture(new THREE.CanvasTexture(canvas));
    colorMap.colorSpace = THREE.SRGBColorSpace;
    colorMap.wrapS = THREE.RepeatWrapping;
    colorMap.wrapT = THREE.RepeatWrapping;
    const repeats = GROUND_SIZE / TILE_METERS; // 10 repeats across 1000m
    colorMap.repeat.set(repeats, repeats);
    colorMap.anisotropy = maxAnisotropy;

    // 2. Micro-grain bump texture (linear space)
    const bumpCanvas = document.createElement('canvas');
    bumpCanvas.width = 256;
    bumpCanvas.height = 256;
    const bCtx = bumpCanvas.getContext('2d')!;
    const imgData = bCtx.createImageData(256, 256);
    const data = imgData.data;
    // Deterministic pseudo-random concrete speckle
    let seed = 1337;
    for (let i = 0; i < data.length; i += 4) {
      seed = (seed * 16807) % 2147483647;
      const v = 115 + (seed % 34);
      data[i] = v;
      data[i + 1] = v;
      data[i + 2] = v;
      data[i + 3] = 255;
    }
    bCtx.putImageData(imgData, 0, 0);

    const bumpMap = this.trackTexture(new THREE.CanvasTexture(bumpCanvas));
    bumpMap.wrapS = THREE.RepeatWrapping;
    bumpMap.wrapT = THREE.RepeatWrapping;
    bumpMap.repeat.set(80, 80);
    bumpMap.anisotropy = Math.min(4, maxAnisotropy);

    return { colorMap, bumpMap };
  }

  private buildGroundPlane(maxAnisotropy: number): void {
    const { colorMap, bumpMap } = this.createGridTextures(maxAnisotropy);

    const groundGeo = this.trackGeometry(
      new THREE.PlaneGeometry(GROUND_SIZE, GROUND_SIZE, 1, 1)
    );
    const groundMat = this.trackMaterial(
      new THREE.MeshStandardMaterial({
        color: 0xffffff,
        map: colorMap,
        bumpMap,
        bumpScale: 0.03,
        roughness: 0.88,
        metalness: 0.04,
      })
    );

    const ground = new THREE.Mesh(groundGeo, groundMat);
    ground.name = 'ProvingGround1000m';
    ground.rotation.x = -Math.PI / 2;
    ground.receiveShadow = true;
    this.root.add(ground);
  }

  /**
   * Subtle origin axes marker (10m length on +X/+Z and 4m on +Y) so developers
   * can verify world orientation and the 10m cell unit immediately.
   */
  private buildOriginReference(): void {
    const originGroup = new THREE.Group();
    originGroup.name = 'OriginReference';

    const axisThickness = 0.09;
    const xMat = this.trackMaterial(
      new THREE.MeshStandardMaterial({ color: 0xd94848, roughness: 0.4, metalness: 0.1 })
    );
    const zMat = this.trackMaterial(
      new THREE.MeshStandardMaterial({ color: 0x3b82f6, roughness: 0.4, metalness: 0.1 })
    );
    const yMat = this.trackMaterial(
      new THREE.MeshStandardMaterial({ color: 0x22c55e, roughness: 0.4, metalness: 0.1 })
    );
    const hubMat = this.trackMaterial(
      new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.35, metalness: 0.6 })
    );

    const xGeo = this.trackGeometry(new THREE.BoxGeometry(10, axisThickness, axisThickness));
    const xAxis = new THREE.Mesh(xGeo, xMat);
    xAxis.position.set(5, 0.06, 0);
    originGroup.add(xAxis);

    const zGeo = this.trackGeometry(new THREE.BoxGeometry(axisThickness, axisThickness, 10));
    const zAxis = new THREE.Mesh(zGeo, zMat);
    zAxis.position.set(0, 0.06, 5);
    originGroup.add(zAxis);

    const yGeo = this.trackGeometry(new THREE.CylinderGeometry(0.05, 0.05, 4, 12));
    const yAxis = new THREE.Mesh(yGeo, yMat);
    yAxis.position.set(0, 2.02, 0);
    originGroup.add(yAxis);

    const hubGeo = this.trackGeometry(new THREE.CylinderGeometry(0.45, 0.5, 0.12, 20));
    const hub = new THREE.Mesh(hubGeo, hubMat);
    hub.position.set(0, 0.06, 0);
    originGroup.add(hub);

    this.root.add(originGroup);
  }

  /**
   * Soft radial contact shadow decal placed flush beneath calibration blocks
   * (y = 0.025 with polygonOffset to avoid Z-fighting) so figure-ground grounding
   * remains crystal clear even on software WebGL without dynamic shadow maps.
   */
  private createContactShadowTexture(): THREE.CanvasTexture {
    const size = 128;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d')!;

    const grad = ctx.createRadialGradient(
      size / 2,
      size / 2,
      size * 0.15,
      size / 2,
      size / 2,
      size * 0.5
    );
    grad.addColorStop(0, 'rgba(15, 23, 42, 0.42)');
    grad.addColorStop(0.7, 'rgba(15, 23, 42, 0.18)');
    grad.addColorStop(1, 'rgba(15, 23, 42, 0.0)');

    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);

    return this.trackTexture(new THREE.CanvasTexture(canvas));
  }

  private addContactShadow(
    parent: THREE.Group,
    width: number,
    depth: number,
    shadowMat: THREE.MeshBasicMaterial
  ): void {
    const geo = this.trackGeometry(new THREE.PlaneGeometry(width * 1.32, depth * 1.32));
    const plane = new THREE.Mesh(geo, shadowMat);
    plane.rotation.x = -Math.PI / 2;
    plane.position.y = 0.025;
    plane.renderOrder = 1;
    parent.add(plane);
  }

  /**
   * 6 multi-part architectural & vehicle scale calibration blocks for testing
   * shadows, proportions, and camera flight clearance.
   */
  private buildScaleTestBlocks(): void {
    const contactShadowTex = this.createContactShadowTexture();
    const contactShadowMat = this.trackMaterial(
      new THREE.MeshBasicMaterial({
        map: contactShadowTex,
        transparent: true,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -1,
      })
    );

    // Shared calibrated PBR materials with distinct roughness/metalness contrast
    const concreteMat = this.trackMaterial(
      new THREE.MeshStandardMaterial({
        color: 0xd8d5ce,
        roughness: 0.84,
        metalness: 0.04,
      })
    );
    const slateMat = this.trackMaterial(
      new THREE.MeshStandardMaterial({
        color: 0x4b5563,
        roughness: 0.52,
        metalness: 0.18,
      })
    );
    const darkSteelMat = this.trackMaterial(
      new THREE.MeshStandardMaterial({
        color: 0x1f2937,
        roughness: 0.34,
        metalness: 0.72,
      })
    );
    const warmTerracottaMat = this.trackMaterial(
      new THREE.MeshStandardMaterial({
        color: 0xb97a56,
        roughness: 0.78,
        metalness: 0.05,
      })
    );
    const glazedAccentMat = this.trackMaterial(
      new THREE.MeshStandardMaterial({
        color: 0x2a4359,
        roughness: 0.16,
        metalness: 0.62,
      })
    );
    const amberVehicleMat = this.trackMaterial(
      new THREE.MeshStandardMaterial({
        color: 0xd9822b,
        roughness: 0.3,
        metalness: 0.45,
      })
    );
    const cobaltVehicleMat = this.trackMaterial(
      new THREE.MeshStandardMaterial({
        color: 0x2b6cb0,
        roughness: 0.24,
        metalness: 0.58,
      })
    );

    const addBoxPart = (
      group: THREE.Group,
      w: number,
      h: number,
      d: number,
      x: number,
      y: number,
      z: number,
      mat: THREE.Material
    ) => {
      const geo = this.trackGeometry(new THREE.BoxGeometry(w, h, d));
      const mesh = new THREE.Mesh(geo, mat);
      mesh.position.set(x, y, z);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      group.add(mesh);
    };

    // 1. High-Rise Scale Block (~36m tall, 14m x 14m footprint)
    const highRise = new THREE.Group();
    highRise.name = 'TestBlock_HighRise_36m';
    highRise.position.set(-22, 0, -24);
    this.addContactShadow(highRise, 15, 15, contactShadowMat);
    addBoxPart(highRise, 14.8, 3.6, 14.8, 0, 1.8, 0, slateMat); // Base lobby plinth
    addBoxPart(highRise, 13.6, 26.4, 13.6, 0, 16.8, 0, concreteMat); // Main tower shaft
    addBoxPart(highRise, 13.9, 1.4, 13.9, 0, 14.0, 0, glazedAccentMat); // Mid mechanical band
    addBoxPart(highRise, 13.9, 1.4, 13.9, 0, 26.0, 0, glazedAccentMat); // Upper band
    addBoxPart(highRise, 11.4, 4.4, 11.4, 0, 32.2, 0, slateMat); // Stepped crown
    addBoxPart(highRise, 6.2, 1.8, 6.2, -1.5, 35.3, 1.0, darkSteelMat); // Rooftop core
    this.root.add(highRise);

    // 2. Mid-Rise Residential Scale Block (~18m tall, 20m x 12m footprint)
    const midRise = new THREE.Group();
    midRise.name = 'TestBlock_MidRise_18m';
    midRise.position.set(22, 0, -22);
    this.addContactShadow(midRise, 21, 13, contactShadowMat);
    addBoxPart(midRise, 20.4, 2.4, 12.4, 0, 1.2, 0, slateMat); // Foundation plinth
    addBoxPart(midRise, 19.6, 13.8, 11.6, 0, 9.3, 0, warmTerracottaMat); // Main 5-story volume
    addBoxPart(midRise, 20.6, 0.8, 12.6, 0, 16.6, 0, concreteMat); // Roof cornice overhang
    addBoxPart(midRise, 8.0, 2.0, 6.0, 4.0, 17.8, -1.0, darkSteelMat); // Penthouse service block
    this.root.add(midRise);

    // 3. Low-Rise Commercial Scale Block (~9m tall, 16m x 11m footprint)
    const lowRise = new THREE.Group();
    lowRise.name = 'TestBlock_Commercial_9m';
    lowRise.position.set(-25, 0, 14);
    this.addContactShadow(lowRise, 17, 12, contactShadowMat);
    addBoxPart(lowRise, 16.0, 7.8, 11.0, 0, 3.9, 0, concreteMat); // Main commercial hall
    addBoxPart(lowRise, 16.6, 0.9, 11.6, 0, 8.25, 0, slateMat); // Parapet cap
    addBoxPart(lowRise, 12.0, 0.35, 2.6, 0, 3.6, 6.4, darkSteelMat); // Entrance canopy overhang
    addBoxPart(lowRise, 11.4, 2.8, 0.3, 0, 1.5, 5.52, glazedAccentMat); // Storefront glazing band
    this.root.add(lowRise);

    // 4. Overpass / Clearance Portal Block (~6.6m tall, 22m wide span, 4.8m clear underpass)
    const overpass = new THREE.Group();
    overpass.name = 'TestBlock_Overpass_6.6m';
    overpass.position.set(22, 0, 8);
    this.addContactShadow(overpass, 23, 8, contactShadowMat);
    addBoxPart(overpass, 2.6, 4.8, 6.2, -9.0, 2.4, 0, concreteMat); // Left support pier
    addBoxPart(overpass, 2.6, 4.8, 6.2, 9.0, 2.4, 0, concreteMat); // Right support pier
    addBoxPart(overpass, 22.0, 1.3, 6.8, 0, 5.45, 0, slateMat); // Bridge deck span
    addBoxPart(overpass, 22.0, 0.55, 0.35, 0, 6.38, 3.22, darkSteelMat); // Front guardrail
    addBoxPart(overpass, 22.0, 0.55, 0.35, 0, 6.38, -3.22, darkSteelMat); // Back guardrail
    this.root.add(overpass);

    // 5. Heavy Truck / Bus Scale Block (~3.4m tall, 2.6m x 10.4m)
    const truckScale = new THREE.Group();
    truckScale.name = 'TestBlock_TruckScale_3.4m';
    truckScale.position.set(-6, 0, 1);
    truckScale.rotation.y = Math.PI * 0.08;
    this.addContactShadow(truckScale, 3.2, 11.0, contactShadowMat);
    addBoxPart(truckScale, 2.35, 0.65, 9.8, 0, 0.55, 0, darkSteelMat); // Lower chassis / axle clearance
    addBoxPart(truckScale, 2.55, 2.5, 7.2, 0, 2.15, -1.3, concreteMat); // Cargo box volume
    addBoxPart(truckScale, 2.48, 2.1, 2.3, 0, 1.92, 3.65, amberVehicleMat); // Forward cab volume
    addBoxPart(truckScale, 2.25, 0.72, 0.18, 0, 2.28, 4.8, glazedAccentMat); // Windshield block
    this.root.add(truckScale);

    // 6. Passenger Sedan Scale Block (~1.48m tall, 1.9m x 4.6m)
    const sedanScale = new THREE.Group();
    sedanScale.name = 'TestBlock_SedanScale_1.5m';
    sedanScale.position.set(-1, 0, 15);
    sedanScale.rotation.y = Math.PI * 0.22;
    this.addContactShadow(sedanScale, 2.4, 5.2, contactShadowMat);
    addBoxPart(sedanScale, 1.76, 0.32, 4.2, 0, 0.34, 0, darkSteelMat); // Underbody / wheel clearance
    addBoxPart(sedanScale, 1.9, 0.62, 4.6, 0, 0.78, 0, cobaltVehicleMat); // Lower body beltline
    addBoxPart(sedanScale, 1.54, 0.48, 2.25, 0, 1.24, -0.2, glazedAccentMat); // Cabin greenhouse
    addBoxPart(sedanScale, 1.5, 0.08, 1.85, 0, 1.48, -0.2, cobaltVehicleMat); // Roof cap
    this.root.add(sedanScale);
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
    this.root.clear();
  }
}
