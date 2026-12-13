import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';

export interface PostProcessingOptions {
  width: number;
  height: number;
  pixelRatio: number;
  isMobile?: boolean;
  isSoftwareGl?: boolean;
  enabled?: boolean;
  threshold?: number;
  strength?: number;
  radius?: number;
}

/**
 * Single-pass Cinematic Speed & Optical Finish shader inspired by Red Clay Chase's mFinal:
 * - Speed-driven peripheral radial motion streak (keeps center hero car 100% razor-sharp)
 * - Subtle optical lens corner chromatic fringe & impact pulse
 * - Adaptive micro-sharpening so buildings, road markings & chrome reflections pop cleanly
 * - Gentle dynamic cinema vignette
 */
const CINEMATIC_FINISH_SHADER = {
  uniforms: {
    tDiffuse: { value: null as THREE.Texture | null },
    uResolution: { value: new THREE.Vector2(1280, 720) },
    uSpeed: { value: 0.0 },
    uImpact: { value: 0.0 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform vec2 uResolution;
    uniform float uSpeed;
    uniform float uImpact;
    varying vec2 vUv;

    void main() {
      vec2 centered = vUv - 0.5;
      float r2 = dot(centered, centered);
      vec2 px = 1.0 / max(uResolution, vec2(1.0));

      vec3 col = texture2D(tDiffuse, vUv).rgb;

      // Subtle micro-sharpening in crisp center area (fades out under high-speed edge blur)
      float sharpWeight = (1.0 - smoothstep(0.08, 0.36, r2) * uSpeed) * 0.24;
      vec3 nb = (
        texture2D(tDiffuse, vUv + vec2(px.x, 0.0)).rgb +
        texture2D(tDiffuse, vUv - vec2(px.x, 0.0)).rgb +
        texture2D(tDiffuse, vUv + vec2(0.0, px.y)).rgb +
        texture2D(tDiffuse, vUv - vec2(0.0, px.y)).rgb
      ) * 0.25;
      col += clamp(col - nb, -0.14, 0.14) * sharpWeight;

      // Speed-driven radial motion streak + corner chromatic fringe at high speed or crash impact
      float edgeMask = smoothstep(0.055, 0.36, r2);
      float blurAmt = uSpeed * edgeMask;
      if (blurAmt > 0.008) {
        vec2 radialStep = centered * (0.011 * blurAmt);
        vec3 s1 = texture2D(tDiffuse, vUv - radialStep).rgb;
        vec3 s2 = texture2D(tDiffuse, vUv - radialStep * 2.0).rgb;
        vec3 s3 = texture2D(tDiffuse, vUv - radialStep * 3.0).rgb;
        col = col * 0.44 + (s1 + s2 + s3) * 0.18666;
      }

      float caAmt = (0.0012 + uSpeed * 0.0036 + uImpact * 0.0065) * edgeMask;
      if (caAmt > 0.0005) {
        vec2 caOffset = centered * caAmt;
        col.r = mix(col.r, texture2D(tDiffuse, vUv + caOffset).r, 0.72);
        col.b = mix(col.b, texture2D(tDiffuse, vUv - caOffset).b, 0.72);
      }

      // Delicate optical lens vignette that tightens smoothly at speed or crash impact
      float vig = 1.0 - r2 * (0.15 + uSpeed * 0.16 + uImpact * 0.24);
      col *= clamp(vig, 0.68, 1.0);

      gl_FragColor = vec4(col, 1.0);
    }
  `,
};

/**
 * Lightweight HDR EffectComposer wrapper (RenderPass -> UnrealBloomPass -> OutputPass -> CinematicFinishPass)
 * with instant zero-overhead bypass to direct `renderer.render(scene, camera)` when disabled.
 *
 * Uses HalfFloatType render target + OutputPass so ACESFilmicToneMapping and SRGBColorSpace
 * remain 100% faithful without color washout, while HDR emissive lamps/windows/glints bloom softly
 * and high-speed driving gains exhilarating peripheral motion & crisp micro-sharpening.
 */
export class PostProcessing {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.Camera;
  private readonly isMobile: boolean;
  private readonly isSoftwareGl: boolean;

  private readonly renderTarget: THREE.WebGLRenderTarget;
  private readonly composer: EffectComposer;
  private readonly renderPass: RenderPass;
  private readonly bloomPass: UnrealBloomPass;
  private readonly outputPass: OutputPass;
  private readonly cinematicPass: ShaderPass;

  private enabled: boolean;
  private disposed = false;

  /** True 3D scene draw calls & triangles (captured right after RenderPass before Bloom/Output quads) */
  public sceneDrawCalls = 0;
  public sceneTriangles = 0;

  constructor(
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    camera: THREE.Camera,
    options: PostProcessingOptions
  ) {
    this.renderer = renderer;
    this.scene = scene;
    this.camera = camera;
    this.isMobile = options.isMobile ?? false;
    this.isSoftwareGl = options.isSoftwareGl ?? false;
    this.enabled = options.enabled ?? !this.isMobile;

    const safeW = Math.max(1, Math.floor(options.width));
    const safeH = Math.max(1, Math.floor(options.height));

    // Half-float HDR render target preserves linear emissives > 1.0 before OutputPass tone mapping.
    // Hardware MSAA (samples: 4) on desktop GPU; 0 on mobile/software WebGL for fast fill-rate.
    const samples = !this.isMobile && !this.isSoftwareGl ? 4 : 0;
    this.renderTarget = new THREE.WebGLRenderTarget(safeW, safeH, {
      type: THREE.HalfFloatType,
      samples,
    });

    this.composer = new EffectComposer(this.renderer, this.renderTarget);
    this.composer.setPixelRatio(options.pixelRatio);
    this.composer.setSize(safeW, safeH);

    this.renderPass = new RenderPass(this.scene, this.camera);
    const originalRenderPassRender = this.renderPass.render.bind(this.renderPass);
    this.renderPass.render = (
      passRenderer,
      writeBuffer,
      readBuffer,
      deltaTime,
      maskActive
    ) => {
      originalRenderPassRender(passRenderer, writeBuffer, readBuffer, deltaTime, maskActive);
      this.sceneDrawCalls = passRenderer.info.render.calls;
      this.sceneTriangles = passRenderer.info.render.triangles;
    };
    this.composer.addPass(this.renderPass);

    // Delicate HDR bloom at half resolution (75% less GPU fill-rate with identical soft glow).
    const bloomScale = 0.5;
    this.bloomPass = new UnrealBloomPass(
      new THREE.Vector2(Math.max(1, Math.floor(safeW * bloomScale)), Math.max(1, Math.floor(safeH * bloomScale))),
      options.strength ?? 0.34,
      options.radius ?? 0.34,
      options.threshold ?? 1.45
    );
    this.composer.addPass(this.bloomPass);

    // Mandatory OutputPass converts linear HDR -> ACESFilmic -> SRGBColorSpace
    this.outputPass = new OutputPass();
    this.composer.addPass(this.outputPass);

    // Final lightweight speed-sense, optical vignette & micro-sharpen pass (LDR sRGB space)
    this.cinematicPass = new ShaderPass(CINEMATIC_FINISH_SHADER);
    (this.cinematicPass.uniforms.uResolution.value as THREE.Vector2).set(
      Math.max(1, safeW * options.pixelRatio),
      Math.max(1, safeH * options.pixelRatio)
    );
    this.composer.addPass(this.cinematicPass);
  }

  public isEnabled(): boolean {
    return this.enabled;
  }

  public setEnabled(enabled: boolean): void {
    this.enabled = enabled;
  }

  public setBloomParams(strength: number, threshold = 1.45, radius = 0.34): void {
    if (this.disposed) return;
    this.bloomPass.strength = strength;
    this.bloomPass.threshold = threshold;
    this.bloomPass.radius = radius;
  }

  /**
   * Zero-GC per-frame update of dynamic speed-sense edge streak & crash impact pulse.
   */
  public setSpeedEffects(speed01: number, impactFlash01: number): void {
    if (this.disposed) return;
    this.cinematicPass.uniforms.uSpeed.value = Math.max(0, Math.min(1, speed01));
    this.cinematicPass.uniforms.uImpact.value = Math.max(0, Math.min(1, impactFlash01));
  }

  public resize(width: number, height: number, pixelRatio: number): void {
    if (this.disposed) return;
    const safeW = Math.max(1, Math.floor(width));
    const safeH = Math.max(1, Math.floor(height));

    this.composer.setPixelRatio(pixelRatio);
    this.composer.setSize(safeW, safeH);

    const bloomScale = 0.5;
    this.bloomPass.resolution.set(
      Math.max(1, Math.floor(safeW * bloomScale)),
      Math.max(1, Math.floor(safeH * bloomScale))
    );
    (this.cinematicPass.uniforms.uResolution.value as THREE.Vector2).set(
      Math.max(1, safeW * pixelRatio),
      Math.max(1, safeH * pixelRatio)
    );
  }

  /**
   * Renders via EffectComposer when Bloom is enabled, or bypasses composer completely
   * with direct `renderer.render(scene, camera)` when disabled (zero overhead).
   */
  public render(): void {
    if (this.disposed) return;
    if (!this.enabled) {
      this.renderer.render(this.scene, this.camera);
      this.sceneDrawCalls = this.renderer.info.render.calls;
      this.sceneTriangles = this.renderer.info.render.triangles;
      return;
    }
    this.composer.render();
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    this.cinematicPass.dispose();
    this.bloomPass.dispose();
    this.outputPass.dispose();
    this.renderPass.dispose();
    this.composer.dispose();
    this.renderTarget.dispose();
  }
}
