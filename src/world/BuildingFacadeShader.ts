import * as THREE from 'three';

/**
 * Lightweight onBeforeCompile shader extension for MeshStandardMaterial / MeshPhysicalMaterial.
 * Adds two photorealistic architectural effects with zero loops and full WebGL2/mobile safety:
 *
 * 1) Ground Ambient Occlusion: smoothly darkens wall bases across the bottom ~3.5m above the
 *    sidewalk (0.68 -> 1.0), eliminating the "toy/floating block" look and anchoring every building.
 * 2) Subtle 1-Step 3D Interior Room Parallax (Fake Interior Mapping): activates strictly on glossy
 *    window glass pixels (detected from roughnessFactor < 0.28) to render a recessed 3D room
 *    (ceiling, floor, back wall, side walls, subtle ceiling luminaire) that shifts naturally with
 *    viewing angle as the player drives or orbits around buildings.
 */

export interface BuildingFacadeShaderOptions {
  /** World Y where sidewalks meet building walls (default 0.18). */
  groundAoMinY?: number;
  /** Vertical falloff distance of contact occlusion in meters (default 3.5). */
  groundAoHeight?: number;
  /** Minimum brightness factor right at ground contact (default 0.68). */
  groundAoMinFactor?: number;
  /** Enables 3D interior room parallax on glossy glass pixels (0 = off, 1 = full). */
  parallaxStrength?: number;
  /** Window grid cells per 1.0 UV tile: [columns, floors]. */
  windowGrid?: [number, number];
  /** Warm vs cool interior room palette bias (0 = cool office, 1 = warm residential). */
  warmInteriorBias?: number;
  /** Simplified light weight tuning for mobile GPUs (still keeps Ground AO + lightweight depth). */
  isMobile?: boolean;
}

export interface BuildingFacadeShaderUniforms {
  uGroundAoMinY: { value: number };
  uGroundAoHeight: { value: number };
  uGroundAoMinFactor: { value: number };
  uParallaxStrength: { value: number };
  uWindowGrid: { value: THREE.Vector2 };
  uWarmBias: { value: number };
  uFacadeNightFactor: { value: number };
}

export interface EnhancedFacadeHandle {
  material: THREE.MeshStandardMaterial;
  uniforms: BuildingFacadeShaderUniforms;
}

/**
 * Attaches Ground Ambient Occlusion and optional 3D Interior Room Parallax to a
 * MeshStandardMaterial (or MeshPhysicalMaterial) via onBeforeCompile with a deterministic
 * customProgramCacheKey so Three.js shares compiled WebGL programs across materials.
 */
export function enhanceBuildingFacadeMaterial(
  material: THREE.MeshStandardMaterial,
  options: BuildingFacadeShaderOptions = {}
): EnhancedFacadeHandle {
  const isMobile = options.isMobile ?? false;
  const rawParallax = options.parallaxStrength ?? 0.0;
  const parallaxStrength = isMobile ? rawParallax * 0.72 : rawParallax;
  const grid = options.windowGrid ?? [4, 4];

  const uniforms: BuildingFacadeShaderUniforms = {
    uGroundAoMinY: { value: options.groundAoMinY ?? 0.18 },
    uGroundAoHeight: { value: options.groundAoHeight ?? 3.5 },
    uGroundAoMinFactor: { value: options.groundAoMinFactor ?? 0.68 },
    uParallaxStrength: { value: parallaxStrength },
    uWindowGrid: { value: new THREE.Vector2(grid[0], grid[1]) },
    uWarmBias: { value: options.warmInteriorBias ?? 0.45 },
    uFacadeNightFactor: { value: 0.0 },
  };

  const enableParallax = parallaxStrength > 0.001;
  const cacheKey = enableParallax ? 'building_facade_ao_parallax_v1' : 'building_facade_ao_only_v1';

  material.customProgramCacheKey = () => cacheKey;

  material.onBeforeCompile = (shader) => {
    shader.uniforms.uGroundAoMinY = uniforms.uGroundAoMinY;
    shader.uniforms.uGroundAoHeight = uniforms.uGroundAoHeight;
    shader.uniforms.uGroundAoMinFactor = uniforms.uGroundAoMinFactor;
    shader.uniforms.uParallaxStrength = uniforms.uParallaxStrength;
    shader.uniforms.uWindowGrid = uniforms.uWindowGrid;
    shader.uniforms.uWarmBias = uniforms.uWarmBias;
    shader.uniforms.uFacadeNightFactor = uniforms.uFacadeNightFactor;

    // 1. Vertex shader: export world position, world normal & raw UV for facade depth/AO
    shader.vertexShader = shader.vertexShader.replace(
      '#include <common>',
      `#include <common>
      varying vec3 vFacadeWorldPos;
      varying vec3 vFacadeWorldNormal;
      varying vec2 vFacadeUv;`
    );

    shader.vertexShader = shader.vertexShader.replace(
      '#include <worldpos_vertex>',
      `#include <worldpos_vertex>
      vec4 facadeWp = vec4( transformed, 1.0 );
      #ifdef USE_INSTANCING
        facadeWp = instanceMatrix * facadeWp;
      #endif
      facadeWp = modelMatrix * facadeWp;
      vFacadeWorldPos = facadeWp.xyz;
      mat3 facadeNormalMat = mat3( modelMatrix );
      #ifdef USE_INSTANCING
        facadeNormalMat = facadeNormalMat * mat3( instanceMatrix );
      #endif
      vFacadeWorldNormal = normalize( facadeNormalMat * objectNormal );
      vFacadeUv = uv;`
    );

    // 2. Fragment shader: uniforms & helper
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <common>',
      `#include <common>
      varying vec3 vFacadeWorldPos;
      varying vec3 vFacadeWorldNormal;
      varying vec2 vFacadeUv;
      uniform float uGroundAoMinY;
      uniform float uGroundAoHeight;
      uniform float uGroundAoMinFactor;
      uniform float uParallaxStrength;
      uniform vec2 uWindowGrid;
      uniform float uWarmBias;
      uniform float uFacadeNightFactor;

      float facadeCellHash( vec2 p ) {
        return fract( sin( dot( p, vec2( 127.1, 311.7 ) ) ) * 43758.5453 );
      }`
    );

    // 3. Inject Ground AO (+ 1-step analytic interior room parallax on glossy window glass)
    const parallaxBlock = enableParallax
      ? `
      float verticalWallMask = 1.0 - smoothstep( 0.55, 0.85, abs( vFacadeWorldNormal.y ) );
      float glassMask = smoothstep( 0.30, 0.14, roughnessFactor ) * verticalWallMask * uParallaxStrength;
      if ( glassMask > 0.01 ) {
        vec3 nW = normalize( vFacadeWorldNormal );
        vec3 upW = vec3( 0.0, 1.0, 0.0 );
        vec3 rightW = normalize( cross( upW, nW ) );
        vec3 viewW = normalize( cameraPosition - vFacadeWorldPos );

        float viewDotN = max( 0.24, abs( dot( viewW, nW ) ) );
        vec2 viewTang = vec2( dot( viewW, rightW ), dot( viewW, upW ) ) / viewDotN;

        // Per-window cell space [0..1] x [0..1]
        vec2 gridUv = vFacadeUv * uWindowGrid;
        vec2 cellId = floor( gridUv );
        vec2 cellLocal = fract( gridUv );
        float roomSeed = facadeCellHash( cellId + floor( vFacadeWorldPos.xz * 0.07 ) );

        // 1-step analytic ray intersection into recessed room box (depth = 0.72)
        float roomDepth = 0.72;
        vec2 rayStep = -viewTang;
        vec2 raySign = vec2( rayStep.x >= 0.0 ? 1.0 : -1.0, rayStep.y >= 0.0 ? 1.0 : -1.0 );
        vec2 invDir = 1.0 / ( raySign * max( abs( rayStep ), vec2( 0.001 ) ) );
        vec2 targetBound = step( vec2( 0.0 ), rayStep );
        vec2 tEdge = ( targetBound - cellLocal ) * invDir;
        float tHit = min( min( tEdge.x, tEdge.y ), roomDepth );
        vec2 hitUv = clamp( cellLocal + rayStep * tHit, 0.0, 1.0 );

        // Identify hit interior surface: back wall vs ceiling vs floor vs side wall
        float isBackWall = step( roomDepth - 0.02, tHit );
        float isCeiling = ( 1.0 - isBackWall ) * step( tEdge.y, tEdge.x ) * step( 0.5, hitUv.y );
        float isFloor = ( 1.0 - isBackWall ) * step( tEdge.y, tEdge.x ) * ( 1.0 - step( 0.5, hitUv.y ) );

        // Subtle architectural interior shading (bright ceiling, mid-tone back wall, darker floor)
        vec3 warmWall = vec3( 0.30, 0.25, 0.20 );
        vec3 coolWall = vec3( 0.18, 0.24, 0.30 );
        vec3 roomBase = mix( coolWall, warmWall, clamp( uWarmBias + ( roomSeed - 0.5 ) * 0.35, 0.0, 1.0 ) );

        float ceilingLightStrip = smoothstep( 0.34, 0.18, abs( hitUv.x - 0.5 ) ) * smoothstep( 0.15, 0.55, tHit / roomDepth );
        vec3 roomColor = roomBase * ( 0.78 + 0.32 * hitUv.y );
        roomColor = mix( roomColor, roomBase * 1.48 + vec3( 0.18, 0.17, 0.15 ) * ceilingLightStrip, isCeiling );
        roomColor = mix( roomColor, roomBase * 0.42, isFloor );
        roomColor = mix( roomColor, roomBase * ( 0.70 + 0.25 * ( 1.0 - abs( hitUv.x - 0.5 ) * 1.4 ) ), isBackWall );

        // Subtle interior vertical wall divider silhouette on part of rooms
        float wallDivider = smoothstep( 0.02, 0.0, abs( hitUv.x - ( 0.32 + roomSeed * 0.36 ) ) ) * isBackWall;
        roomColor *= ( 1.0 - wallDivider * 0.22 );

        // Blend recessed 3D room depth cleanly behind glass while keeping sky Fresnel crisp
        float fresnelGrazing = pow( 1.0 - clamp( abs( dot( viewW, nW ) ), 0.0, 1.0 ), 3.0 );
        float interiorVis = glassMask * ( 0.46 - fresnelGrazing * 0.30 );
        diffuseColor.rgb = mix( diffuseColor.rgb, roomColor, clamp( interiorVis, 0.0, 0.55 ) );
      }`
      : '';

    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <roughnessmap_fragment>',
      `#include <roughnessmap_fragment>
      float facadeGroundT = clamp( ( vFacadeWorldPos.y - uGroundAoMinY ) / max( 0.01, uGroundAoHeight ), 0.0, 1.0 );
      float facadeGroundAo = mix( uGroundAoMinFactor, 1.0, smoothstep( 0.0, 1.0, facadeGroundT ) );
      diffuseColor.rgb *= facadeGroundAo;
      ${parallaxBlock}`
    );

    // 4. Gently modulate interior room emissive depth at night so lit windows feel deeper
    if (enableParallax) {
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
        if ( uFacadeNightFactor > 0.02 && uParallaxStrength > 0.01 ) {
          float vMask = 1.0 - smoothstep( 0.55, 0.85, abs( vFacadeWorldNormal.y ) );
          vec2 eCell = fract( vFacadeUv * uWindowGrid );
          // Subtle warm ceiling bounce gradient inside lit rooms
          float roomDepthGrad = mix( 0.82, 1.18, smoothstep( 0.15, 0.85, eCell.y ) );
          totalEmissiveRadiance *= mix( 1.0, roomDepthGrad, vMask * 0.65 );
        }`
      );
    }
  };

  material.needsUpdate = true;

  return { material, uniforms };
}
