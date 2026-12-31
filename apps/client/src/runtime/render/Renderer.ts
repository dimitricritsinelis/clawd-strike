import {
  ACESFilmicToneMapping,
  Mesh,
  Object3D,
  OrthographicCamera,
  PCFSoftShadowMap,
  PMREMGenerator,
  PerspectiveCamera,
  PlaneGeometry,
  Scene,
  type ShaderMaterial,
  SRGBColorSpace,
  type Texture,
  Vector2,
  Vector3,
  type WebGLRenderer,
  WebGLRenderTarget,
  DepthTexture,
} from "three";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { ShaderPass } from "three/examples/jsm/postprocessing/ShaderPass.js";
import { SceneDepthGtaoPass } from "./SceneDepthGtaoPass";
import { resolveDesktopMaxPixelRatio, resolveDynamicResolution, type RuntimeControlMode } from "../utils/UrlParams";
import type { GraphicsContext } from "./graphicsContext";
import { DESKTOP_START_PIXELS, DynamicResolution, withinDesktopSampleBudget } from "./DynamicResolution";
import type { WallFootVisibility } from "./wallFootVisibility";


// ── Ambient-occlusion tuning constants ──────────────────────────────
// The sun leaves the shaded merchant frontages lit mostly
// by sky and bounce, so occlusion is what separates a reveal from the wall
// plane, a recess from its jamb and a stall's feet from the paving. GTAO
// resolves it at architectural distances. The radius follows the deepest
// feature that must read (1.0-2.0 m merchant bays); widening it to 2.0 m dimmed
// the paving more than it helped the bays.
const AO_RADIUS_M = 1.15;
const AO_THICKNESS_M = 0.5;
const AO_DISTANCE_EXPONENT = 1.0;
const AO_DISTANCE_FALLOFF = 1.0;
const AO_SCALE = 1.0;
const AO_SAMPLES = 24;
// Eased from 1.0 to cut crushed shade where props meet, while keeping contact
// darkening. The remaining shade deficit comes from missing multi-bounce GI
// (see SCENE_ENVIRONMENT_INTENSITY in Game.ts), not from this pass: taking it to
// 0 closed only 6-12% of each camera's gap.
const AO_BLEND_INTENSITY = 0.78;
// Give ordinary 1x displays some headroom only after reducing effects.
const DYNAMIC_RESOLUTION_FLOOR = 0.75;
// An RGBA16F color sample and depth sample use 12 bytes together. Retain
// at most the existing 1440p 4x attachments (~169 MiB) during AA probes.
const MAX_REUSABLE_SAMPLES = DESKTOP_START_PIXELS * 4;
const QUALITY_KEY = "clawdstrike:auto-quality:v1";

/** One local hint for the current viewport. No GPU identifier or device history. */
function qualityHistory(width: number, height: number, dpr: number, msaa: boolean) {
  const viewport = [width, height, dpr, msaa].join("/");
  let level: number | null = null;
  try {
    const saved = JSON.parse(window.localStorage.getItem(QUALITY_KEY) ?? "null");
    const age = Date.now() - saved?.time;
    if (saved?.viewport === viewport && age >= 0 && age < 86_400_000 && Number.isInteger(saved.level)) {
      level = saved.level;
    }
  } catch { /* Storage can be disabled or stale. */ }
  return {
    level,
    save(next: number) {
      // No sliding expiry: periodically take a fresh baseline even on a
      // device that always returns the same result in short sessions.
      if (next === level || (next === 0 && level === null)) return;
      level = next;
      try {
        window.localStorage.setItem(QUALITY_KEY, JSON.stringify({ viewport, level, time: Date.now() }));
      } catch { /* Stay adaptive for this run. */ }
    },
  };
}

function supportedWorldSamples(renderer: WebGLRenderer): number {
  const gl = renderer.getContext();
  if (!("getInternalformatParameter" in gl)) return 0;
  const limit = Math.min(4, renderer.capabilities.maxSamples);
  const colorSamples = gl.getInternalformatParameter(gl.RENDERBUFFER, gl.RGBA16F, gl.SAMPLES) as Int32Array | null;
  const depthSamples = gl.getInternalformatParameter(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, gl.SAMPLES) as Int32Array | null;
  let samples = 0;
  for (const count of colorSamples ?? []) {
    if (count > 1 && count <= limit && depthSamples?.includes(count)) samples = Math.max(samples, count);
  }
  return samples;
}

/**
 * AO reads the beauty pass's depth. Occluders are exactly what the
 * player sees: alpha-tested palm fronds only where they are opaque, canopy
 * cloth from below, and nothing that does not write depth.
 */
export function attachComposerDepth(composer: EffectComposer): void {
  for (const target of [composer.renderTarget1, composer.renderTarget2]) {
    if (target.depthBuffer && !target.depthTexture) target.depthTexture = new DepthTexture(target.width, target.height);
  }
}

const GOLDEN_POST_SHADER = {
  uniforms: {
    tDiffuse: { value: null },
    bulletRipple: { value: new Vector3() },
    resolution: { value: new Vector2(1, 1) },
    bloomStrength: { value: 0.015 },
    bloomThreshold: { value: 0.96 },
    vignetteStrength: { value: 0.012 },
    // Luma-weighted unsharp mask over the 4-neighbourhood. Restores texel
    // contrast lost to mip filtering and MSAA resolve without haloing edges:
    // the gain is clamped to a fraction of local contrast.
    sharpenStrength: { value: 0.32 },
    // R8 grade, applied in linear light before tone mapping: a gentle contrast
    // pivot around mid-grey and a small saturation lift so late-afternoon stone
    // reads rich rather than washed. Deliberately mild; not a colour filter.
    gradeContrast: { value: 1.07 },
    gradeSaturation: { value: 1.08 },
  },
  vertexShader: `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: `
    uniform sampler2D tDiffuse;
    uniform vec3 bulletRipple;
    uniform vec2 resolution;
    uniform float bloomStrength;
    uniform float bloomThreshold;
    uniform float vignetteStrength;
    uniform float sharpenStrength;
    uniform float gradeContrast;
    uniform float gradeSaturation;
    varying vec2 vUv;

    vec3 highlights(vec3 color) {
      float peak = max(max(color.r, color.g), color.b);
      return color * smoothstep(bloomThreshold, 1.0, peak);
    }

    void main() {
      vec2 texel = 1.0 / max(resolution, vec2(1.0));
      vec2 uv = vUv;
      if (bulletRipple.z > 0.) {
        // A narrow refractive ring around the incoming round, under the HUD.
        vec2 delta = uv - bulletRipple.xy;
        float radius = length(delta * resolution) / (bulletRipple.z * resolution.y);
        float band = 1. - smoothstep(.0, .31, abs(radius - .63));
        uv -= delta * (.067 * band);
      }
      vec3 base = texture2D(tDiffuse, uv).rgb;
      float baseLuma = dot(base, vec3(0.2126, 0.7152, 0.0722));
      if (sharpenStrength > 0.0) {
        vec3 n = texture2D(tDiffuse, uv + vec2(0.0, texel.y)).rgb
          + texture2D(tDiffuse, uv - vec2(0.0, texel.y)).rgb
          + texture2D(tDiffuse, uv + vec2(texel.x, 0.0)).rgb
          + texture2D(tDiffuse, uv - vec2(texel.x, 0.0)).rgb;
        vec3 detail = base - n * 0.25;
        float limit = 0.25 * max(baseLuma, 0.02);
        base = max(base + clamp(detail * sharpenStrength, vec3(-limit), vec3(limit)), vec3(0.0));
      }
      vec3 bloom = highlights(texture2D(tDiffuse, uv + vec2(texel.x * 2.0, 0.0)).rgb);
      bloom += highlights(texture2D(tDiffuse, uv - vec2(texel.x * 2.0, 0.0)).rgb);
      bloom += highlights(texture2D(tDiffuse, uv + vec2(0.0, texel.y * 2.0)).rgb);
      bloom += highlights(texture2D(tDiffuse, uv - vec2(0.0, texel.y * 2.0)).rgb);
      bloom *= 0.25 * bloomStrength;

      {
        float gl = dot(base, vec3(0.2126, 0.7152, 0.0722));
        base = mix(vec3(gl), base, gradeSaturation);
        base = max(0.18 * pow(max(base, vec3(0.0)) / 0.18, vec3(gradeContrast)), vec3(0.0));
      }
      vec2 centered = vUv * 2.0 - 1.0;
      float edge = smoothstep(0.35, 1.35, dot(centered, centered));
      float vignette = 1.0 - edge * vignetteStrength;
      gl_FragColor = vec4((base + bloom) * vignette, 1.0);
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
    }
  `,
};
type RendererOptions = {
  controlMode: RuntimeControlMode;
  graphics: GraphicsContext;
  ao: boolean;
  post: boolean;
  maxPixelRatio?: number | undefined;
  /** Match an intentionally capped spectator cadence to avoid a false slowdown. */
  targetFrameMs?: number | undefined;
  /** Adaptive floor for large touch displays; omitted keeps the desktop policy. */
  minPixelRatio?: number | undefined;
  disableShadows?: boolean | undefined;
};

export type RendererPerfInfo = {
  drawCalls: number;
  triangles: number;
  geometries: number;
  textures: number;
};

export class Renderer {
  readonly softwareRendering: boolean;
  readonly canvas: HTMLCanvasElement;
  readonly hasWebGL: boolean;
  private reducedGraphics: boolean;
  private softwareFrameFence: WebGLSync | null = null;

  isContextLost(): boolean {
    return this.renderer?.getContext().isContextLost() ?? false;
  }

  private readonly renderer: WebGLRenderer | null;
  private composer: EffectComposer | null = null;
  private worldPass: RenderPass | null = null;
  private aoPass: SceneDepthGtaoPass | null = null;
  private goldenPostPass: ShaderPass | null = null;
  private environmentTarget: WebGLRenderTarget | null = null;
  private width = 1;
  private height = 1;
  private effectiveMaxPixelRatio: number;
  private dynamicResolution: DynamicResolution | null = null;
  private readonly targetFrameMs: number;
  private readonly cacheNativeDepth: boolean;
  private readonly desktopAuto: { ao: boolean; composer: boolean; remember: boolean } | null = null;
  private reusableWorldSamples = 0;
  private lastPresentAtMs: number | null = null;
  constructor(private readonly mountEl: HTMLElement, options: RendererOptions) {
    const { renderer, rendererName, softwareRendering, reducedGraphics, canvas } = options.graphics;
    this.softwareRendering = softwareRendering;
    this.targetFrameMs = options.targetFrameMs ?? 1000 / 60;
    this.reducedGraphics = reducedGraphics || Boolean(renderer && !renderer.extensions.has("EXT_color_buffer_float"));
    this.effectiveMaxPixelRatio = this.reducedGraphics ? 1 : options.maxPixelRatio ?? resolveDesktopMaxPixelRatio(window.location.search);
    this.renderer = renderer;
    this.hasWebGL = Boolean(renderer);
    this.canvas = canvas;
    this.canvas.dataset.testid = "game-canvas";
    this.canvas.style.width = "100%";
    this.canvas.style.height = "100%";
    this.canvas.style.display = "block";
    this.canvas.style.touchAction = "none";

    this.mountEl.append(this.canvas);

    if (this.renderer) {
      this.renderer.outputColorSpace = SRGBColorSpace;
      this.renderer.toneMapping = ACESFilmicToneMapping;
      // Exposure is shared with the first-person pass. Balance the two
      // sides of the street with sun direction and local fill in the world.
      this.renderer.toneMappingExposure = 1.58;
      this.renderer.shadowMap.enabled = !options.disableShadows;
      this.renderer.shadowMap.type = PCFSoftShadowMap;
      this.renderer.shadowMap.autoUpdate = false;
      this.renderer.shadowMap.needsUpdate = true;
      // Safety net: if any transmissive material ever ships again, the hidden
      // opaque-scene pre-pass it forces renders at 1/16th the pixels instead of
      // full resolution. Gameplay materials should still keep transmission at 0.
      this.renderer.transmissionResolutionScale = 0.25;
      this.renderer.info.autoReset = false;
      this.renderer.setClearColor(0xE6D7C2, 1);
    }

    const mobile = options.minPixelRatio !== undefined;
    // Managed spectators have their own DPR ceiling. Only an explicit dynres=1
    // opts Agent mode into adaptation, and its calibration stays out of Human play.
    const adaptive = (mobile || options.maxPixelRatio === undefined || options.controlMode === "agent") && resolveDynamicResolution(window.location.search, {
      bypassQualityTier: mobile,
      controlMode: options.controlMode,
    });
    // A full-resolution depth copy is useful on locked, native 1440p.
    // Leave Auto, touch, QA, software GL and memory-constrained devices alone.
    const params = new URLSearchParams(window.location.search);
    this.cacheNativeDepth = options.controlMode === "human" && !mobile && !adaptive
      && !softwareRendering && !this.reducedGraphics && this.effectiveMaxPixelRatio === 2
      && params.get("dynres") === "0" && !["qa", "qaProfile", "shot"].some(key => params.has(key))
      && ((navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 0) >= 8;
    if (adaptive && !mobile && !softwareRendering && !this.reducedGraphics) {
      this.desktopAuto = {
        ao: options.ao && !params.has("ao"),
        composer: options.ao || options.post,
        remember: options.controlMode === "human" && !["quality", "gfx", "ao", "dynres", "aa", "dpr", "shadows", "floorRes", "floors", "walls", "vm", "map", "shot", "qa", "qaProfile"]
          .some(key => params.has(key)),
      };
    }
    this.resize();

    // ── Golden-hour composer (world-only; viewmodel is rendered directly after) ──
    if (this.renderer && !this.reducedGraphics && (options.ao || options.post)) {
      this.composer = new EffectComposer(this.renderer);
      // RenderPass always fills readBuffer. The fullscreen AO composite swaps
      // once, then grading swaps back. Without AO neither pass needs a swap.
      // Only the world therefore needs depth, MSAA or a multisample resolve.
      this.composer.writeBuffer.depthBuffer = false;
      const dpr = this.renderer.getPixelRatio();

      // Placeholder scene/camera — swapped each frame before render
      this.worldPass = new RenderPass(new Scene(), new PerspectiveCamera());
      this.composer.addPass(this.worldPass);

      if (options.ao) {
        // The full CSS grid resolves a 120 mm jamb reveal at 10 m. A
        // budgeted grid still uses full world depth for the upsample.
        attachComposerDepth(this.composer);
        const actorShadows = !mobile && !softwareRendering && this.renderer.shadowMap.enabled;
        this.aoPass = new SceneDepthGtaoPass(this.width, this.height, actorShadows);
        this.aoPass.aoPixelRatio = this.dynamicResolution?.aoPixelRatio ?? 1;
        this.aoPass.blendIntensity = AO_BLEND_INTENSITY;
        this.aoPass.updateGtaoMaterial({
          radius: AO_RADIUS_M,
          distanceExponent: AO_DISTANCE_EXPONENT,
          thickness: AO_THICKNESS_M,
          distanceFallOff: AO_DISTANCE_FALLOFF,
          scale: AO_SCALE,
          samples: AO_SAMPLES,
          screenSpaceRadius: false,
        });
        this.aoPass.setDevicePixelRatio(dpr, "composer");
        this.composer.addPass(this.aoPass);
      }

      if (options.post) {
        this.goldenPostPass = new ShaderPass(GOLDEN_POST_SHADER);
        this.goldenPostPass.needsSwap = options.ao;
        this.composer.addPass(this.goldenPostPass);
      } else {
        // With grading enabled its shader already writes ACES/sRGB straight
        // to the canvas, avoiding another full-resolution HDR round trip.
        this.composer.addPass(new OutputPass());
      }
      this.resize();
    }

    if (this.renderer && adaptive && !this.desktopAuto) {
      this.dynamicResolution = new DynamicResolution({
        targetFrameMs: this.targetFrameMs,
        maxPixelRatio: this.renderer.getPixelRatio(),
        minPixelRatio: options.minPixelRatio ?? DYNAMIC_RESOLUTION_FLOOR,
        ...(!mobile && { desktop: {
          ao: Boolean(this.aoPass) && !params.has("ao"),
          msaa: Boolean(this.composer?.readBuffer.samples),
        } }),
      });
    }
    console.info(`[renderer] ${JSON.stringify({
      renderer: rendererName,
      softwareRendering: this.softwareRendering,
      reducedGraphics: this.reducedGraphics,
      pixelRatioCap: this.effectiveMaxPixelRatio,
      shadows: this.renderer?.shadowMap.enabled ?? false,
      ao: this.aoPass !== null,
      post: this.goldenPostPass !== null,
      canvasAntialias: this.renderer?.getContext().getContextAttributes()?.antialias ?? false,
      composerSamples: this.composer
        ? [this.composer.renderTarget1.samples, this.composer.renderTarget2.samples]
        : [],
    })}`);
    this.logQuality();
  }

  private logQuality(): void {
    console.info(`[renderer:quality] ${JSON.stringify({
      pixelRatio: this.getCurrentPixelRatio(),
      aoPixelRatio: this.aoPass ? this.aoPass.gtaoRenderTarget.width / this.width : 0,
      composerSamples: this.composer?.readBuffer.samples ?? 0,
      post: Boolean(this.goldenPostPass),
    })}`);
  }

  /** The world grade runs before the hands and HUD. No extra fullscreen pass. */
  setTimeDilation(strength: number): void {
    if (this.goldenPostPass) {
      this.goldenPostPass.uniforms.gradeSaturation!.value = GOLDEN_POST_SHADER.uniforms.gradeSaturation.value - .23 * strength;
    }
  }

  setBulletRipple(ripple: Vector3): void {
    if (this.goldenPostPass) this.goldenPostPass.uniforms.bulletRipple!.value = ripple;
  }

  getAspect(): number {
    return this.width / this.height;
  }

  getWidth(): number {
    return this.width;
  }

  getHeight(): number {
    return this.height;
  }

  getPixelRatioCap(): number {
    return this.effectiveMaxPixelRatio;
  }

  getCurrentPixelRatio(): number {
    if (!this.renderer) return 1;
    return this.renderer.getPixelRatio();
  }

  requestShadowUpdate(): void {
    if (!this.renderer) return;
    this.renderer.shadowMap.needsUpdate = true;
  }

  /** Called only when an active Agent Mode session survives context loss. */
  restoreAgentView(): void {
    // The old context already destroyed this sync. Polling or deleting it
    // on the replacement context fails the first software-rendered frame.
    this.softwareFrameFence = null;
    this.requestShadowUpdate();
  }

  getPerfInfo(): RendererPerfInfo {
    if (!this.renderer) {
      return {
        drawCalls: 0,
        triangles: 0,
        geometries: 0,
        textures: 0,
      };
    }
    return {
      drawCalls: this.renderer.info.render.calls,
      triangles: this.renderer.info.render.triangles,
      geometries: this.renderer.info.memory.geometries,
      textures: this.renderer.info.memory.textures,
    };
  }

  resize(): void {
    this.reusableWorldSamples = 0;
    const nextWidth = Math.max(1, this.mountEl.clientWidth || window.innerWidth);
    const nextHeight = Math.max(1, this.mountEl.clientHeight || window.innerHeight);

    const sizeChanged = nextWidth !== this.width || nextHeight !== this.height;
    this.width = nextWidth;
    this.height = nextHeight;
    if (this.renderer) {
      const maxDpr = Math.min(window.devicePixelRatio || 1, this.effectiveMaxPixelRatio);
      // Resolve the starting level before allocating even the canvas. Moving
      // between displays must also drop the old screen's scale and timings.
      if (this.desktopAuto && (sizeChanged || maxDpr !== this.dynamicResolution?.levels[0])) {
        const pixels = nextWidth * nextHeight;
        const startPixelRatio = Math.min(maxDpr, Math.sqrt(DESKTOP_START_PIXELS / pixels));
        const effects = !this.reducedGraphics && this.desktopAuto.composer;
        const msaa = effects && maxDpr < 1.5 && withinDesktopSampleBudget(nextWidth, nextHeight, maxDpr)
          && supportedWorldSamples(this.renderer) > 0;
        this.dynamicResolution = new DynamicResolution({
          targetFrameMs: this.targetFrameMs,
          maxPixelRatio: maxDpr,
          minPixelRatio: Math.min(DYNAMIC_RESOLUTION_FLOOR, Math.sqrt(1920 * 1080 / pixels)),
          desktop: {
            ao: effects && this.desktopAuto.ao,
            msaa,
            startPixelRatio,
            history: effects && this.desktopAuto.remember
              ? qualityHistory(nextWidth, nextHeight, maxDpr, msaa) : undefined,
          },
        });
        this.resetFrameTiming();
      }
      const dpr = Math.min(maxDpr, this.dynamicResolution?.pixelRatio ?? Infinity);
      // Three's setPixelRatio also resizes the canvas. An AO-only change
      // should leave the world, weapon and drawing buffer untouched.
      if (this.desktopAuto && sizeChanged) {
        this.renderer.setDrawingBufferSize(nextWidth, nextHeight, dpr);
      } else {
        if (dpr !== this.renderer.getPixelRatio()) this.renderer.setPixelRatio(dpr);
        if (sizeChanged) this.renderer.setSize(nextWidth, nextHeight, false);
      }
      if (this.composer) {
        // Canvas MSAA does not cover composer targets. Both HDR color and
        // depth attachments must support the selected low-DPR sample count.
        // SwiftShader advertises compatible counts, but repeatedly resolving
        // multisampled HDR targets stalls its GL queue. Keep the single-sample
        // composer used before MSAA was introduced on software renderers.
        const samples = !this.softwareRendering && dpr < 1.5 && (this.dynamicResolution?.allowMsaa ?? true)
          ? supportedWorldSamples(this.renderer) : 0;
        for (const target of [this.composer.renderTarget1, this.composer.renderTarget2]) {
          const targetSamples = target.depthBuffer ? samples : 0;
          if (target.samples !== targetSamples) {
            target.dispose();
            target.samples = targetSamples;
          }
        }
        if (this.aoPass) {
          if (this.dynamicResolution) this.aoPass.aoPixelRatio = this.dynamicResolution.aoPixelRatio;
          this.aoPass.setDevicePixelRatio(dpr, "composer");
        }
        this.composer.setPixelRatio(dpr);
        this.composer.setSize(nextWidth, nextHeight);
        if (this.worldPass) this.validateComposer(this.renderer, this.composer);
        if (this.cacheNativeDepth && this.composer) this.aoPass?.prepareNativeDepth(this.renderer, this.composer.readBuffer);
      }
      this.goldenPostPass?.uniforms["resolution"]!.value.set(nextWidth * dpr, nextHeight * dpr);
      return;
    }

    // Headless / no-WebGL fallback: keep a correctly-sized canvas for layout and overlays.
    this.canvas.width = nextWidth;
    this.canvas.height = nextHeight;
  }

  /** Check the actual attachments once at allocation, never on the frame path. */
  private validateComposer(renderer: WebGLRenderer, composer: EffectComposer): void {
    const gl = renderer.getContext();
    const previous = renderer.getRenderTarget();
    const targets = [composer.readBuffer];
    if (this.aoPass) targets.push(composer.writeBuffer, this.aoPass.gtaoRenderTarget, this.aoPass.pdRenderTarget);
    try {
      for (const target of targets) {
        renderer.setRenderTarget(target);
        if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
          throw new Error("Incomplete HDR framebuffer");
        }
      }
      // In Three's explicit resolve path, a multisampled world target
      // already has a second, single-sample framebuffer for color and
      // depth. Validate both now so switching between them during play
      // needs neither a reallocation nor a synchronous driver query.
      const world = composer.readBuffer;
      if (world.samples > 0 && world.width * world.height * world.samples <= MAX_REUSABLE_SAMPLES
        && !renderer.extensions.has("WEBGL_multisampled_render_to_texture")) {
        const samples = world.samples;
        try {
          world.samples = 0;
          renderer.setRenderTarget(world);
          if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
            throw new Error("Incomplete HDR resolve framebuffer");
          }
          // If this backend keeps the multisampled framebuffer bound,
          // use the normal dispose/reallocate path on every change.
          if (gl.getParameter(gl.SAMPLES) === 0) this.reusableWorldSamples = samples;
        } finally {
          world.samples = samples;
        }
      }
    } catch (error) {
      if (gl.isContextLost()) throw error;
      console.warn("[renderer:recovery] HDR targets unavailable, rendering directly to canvas", gl.getError(), error);
      renderer.setRenderTarget(previous);
      this.disposeComposer();
      this.reducedGraphics = true;
      if (this.desktopAuto) this.dynamicResolution = null;
      this.effectiveMaxPixelRatio = 1;
      this.resize();
    } finally {
      renderer.setRenderTarget(previous);
    }
  }

  render(scene: Scene, camera: PerspectiveCamera): void {
    if (!this.renderer) return;
    this.renderer.info.reset();
    this.renderer.render(scene, camera);
    this.markSoftwareFrameSubmitted();
  }

  /** Poll without blocking JavaScript; software GL must not accumulate draws. */
  isFrameReady(): boolean {
    if (!this.softwareRendering || !this.renderer) return true;
    if (this.isContextLost()) return false;
    if (!this.softwareFrameFence) return true;
    const gl = this.renderer.getContext();
    if (!("clientWaitSync" in gl)) return true;
    const status = gl.clientWaitSync(this.softwareFrameFence, 0, 0);
    if (status === gl.TIMEOUT_EXPIRED) return false;
    gl.deleteSync(this.softwareFrameFence);
    this.softwareFrameFence = null;
    if (status === gl.WAIT_FAILED) throw new Error("Software GPU frame completion failed");
    return true;
  }

  async waitForFrameReady(timeoutMs = 9_000): Promise<void> {
    const deadline = performance.now() + timeoutMs;
    while (!this.isFrameReady()) {
      if (this.isContextLost()) throw new Error("Cannot render while the GPU context is lost");
      if (performance.now() >= deadline) throw new Error(`Software GPU frame exceeded ${timeoutMs}ms`);
      await new Promise<void>((resolve) => window.setTimeout(resolve, 16));
    }
  }

  private markSoftwareFrameSubmitted(): void {
    if (!this.softwareRendering || !this.renderer) return;
    const gl = this.renderer.getContext();
    if (!("fenceSync" in gl)) return;
    if (this.softwareFrameFence) gl.deleteSync(this.softwareFrameFence);
    this.softwareFrameFence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    if (!this.softwareFrameFence) throw new Error("Software GPU frame fence unavailable");
    gl.flush();
  }

  renderWithViewModel(
    worldScene: Scene,
    worldCamera: PerspectiveCamera,
    viewModelScene: Scene | null,
    viewModelCamera: PerspectiveCamera | null,
    renderViewModel: boolean,
    visibility?: WallFootVisibility | null,
    countdownS: number | null = 0,
  ): void {
    if (!this.renderer) return;
    this.renderer.info.reset();
    // Pause, intermission and death screens cannot establish gameplay cadence.
    if (this.desktopAuto && countdownS === null) this.resetFrameTiming();
    else this.updateDynamicResolution(countdownS ?? 0);

    try {
      visibility?.beforeDraw(worldCamera, this.renderer.shadowMap);
      if (this.composer && this.worldPass) {
        // Swap scene/camera into the passes for this frame
        this.worldPass.scene = worldScene;
        this.worldPass.camera = worldCamera;
        if (this.aoPass) {
          this.aoPass.scene = worldScene;
          this.aoPass.camera = worldCamera;
        }
        this.composer.render();
      } else {
        this.renderer.render(worldScene, worldCamera);
      }
    } finally {
      visibility?.restore();
    }

    if (renderViewModel && viewModelScene && viewModelCamera) {
      // Viewmodel rendered directly — no SSAO applied to weapon
      const prevAutoClear = this.renderer.autoClear;
      this.renderer.autoClear = false;
      this.renderer.clearDepth();
      this.renderer.render(viewModelScene, viewModelCamera);
      this.renderer.autoClear = prevAutoClear;
    }
    this.markSoftwareFrameSubmitted();
  }

  resetFrameTiming(): void {
    this.lastPresentAtMs = null;
  }

  markCombat(): void {
    if (this.desktopAuto) this.dynamicResolution?.markCombat(performance.now());
  }

  private updateDynamicResolution(countdownS: number): void {
    if (!this.dynamicResolution) return;
    if (document.visibilityState !== "visible") {
      this.lastPresentAtMs = null;
      return;
    }
    const now = performance.now();
    const interval = this.lastPresentAtMs === null ? 0 : now - this.lastPresentAtMs;
    this.lastPresentAtMs = now;
    if (this.dynamicResolution.sample(interval, now, this.desktopAuto ? countdownS : 0, this.reusableWorldSamples > 0)) {
      const world = this.composer?.readBuffer;
      const samples = this.dynamicResolution.allowMsaa ? this.reusableWorldSamples : 0;
      if (world && this.reusableWorldSamples && world.samples !== samples
        && this.dynamicResolution.pixelRatio === this.getCurrentPixelRatio()
        && (!this.aoPass || this.aoPass.aoPixelRatio === this.dynamicResolution.aoPixelRatio)) {
        world.samples = samples;
      } else {
        this.resize();
      }
      this.logQuality();
    }
  }

  async compileSceneAsync(
    worldScene: Scene,
    worldCamera: PerspectiveCamera,
    viewModelScene: Scene | null,
    viewModelCamera: PerspectiveCamera | null,
    renderViewModel: boolean,
  ): Promise<void> {
    if (!this.renderer) return;

    // The composer renders the world to a linear offscreen target. Compiling
    // it for the screen selects different color and tone-mapping shaders and
    // leaves their real compilation blocking the first draw.
    const renderer = this.renderer;
    const previous = renderer.getRenderTarget();
    // Full-screen passes draw independently of the scene lights. Submit
    // their programs while the world links, using the same output targets.
    const fullscreen = (materials: ShaderMaterial[]) => renderer.compileAsync(
      new Mesh(new PlaneGeometry(2, 2), materials), new OrthographicCamera(-1, 1, 1, -1, 0, 1),
    );
    let worldReady, aoReady;
    try {
      if (this.composer) renderer.setRenderTarget(this.composer.readBuffer);
      worldReady = renderer.compileAsync(worldScene, worldCamera);
      if (this.aoPass) aoReady = fullscreen(this.aoPass.fullscreenMaterials);
    } finally {
      if (this.composer) renderer.setRenderTarget(previous);
    }
    // The weapon targets the canvas. Its shaders can link while the world
    // programs are pending once the previous target has been restored.
    const weaponReady = renderViewModel && viewModelScene && viewModelCamera
      ? this.renderer.compileAsync(viewModelScene, viewModelCamera) : undefined;
    const shadowsReady = this.aoPass?.actorShadows?.compileAsync(this.renderer, worldScene, worldCamera);
    const gradeReady = this.goldenPostPass ? fullscreen([this.goldenPostPass.material]) : undefined;
    await Promise.all([worldReady, aoReady, weaponReady, shadowsReady, gradeReady]);
    // compileAsync waits for linking. Three still asks the driver about the
    // program on its first draw, stalling the queued frames for a material
    // first seen mid-burst. Populate its uniform and attribute caches here.
    for (const program of this.renderer.info.programs ?? []) program.getUniforms();
  }

  getWebGLRenderer(): WebGLRenderer | null {
    return this.renderer;
  }

  createPmremEnvironment(scene: Scene, position: Vector3): Texture | null {
    if (!this.renderer || this.reducedGraphics) return null;

    const startedAtMs = performance.now();
    const generator = new PMREMGenerator(this.renderer);

    // Neutralise the sky dome's artistic tint for the duration of this bake.
    // fromScene() renders the dome into the cubemap, and this map's shade is lit
    // almost entirely by the resulting PMREM, so any tint applied to the dome
    // silently became a lighting change: darkening the sky to match the targets
    // dropped the whole frame's median luminance from 92 to 86 and had to be
    // paid back by raising SCENE_ENVIRONMENT_INTENSITY. Baking the untinted dome
    // separates the two - the tint stays a visual property of the sky, while the
    // irradiance it contributes stays fixed.
    const skyMaterial = (scene.getObjectByName("desert-sky") as (Object3D & {
      material?: { uniforms?: Record<string, { value: unknown }> };
    }) | undefined)?.material;
    const skyTint = skyMaterial?.uniforms?.["skyTint"]?.value as
      | { x: number; y: number; z: number; set: (x: number, y: number, z: number) => void }
      | undefined;
    const savedTint = skyTint ? { x: skyTint.x, y: skyTint.y, z: skyTint.z } : null;
    skyTint?.set(1, 1, 1);

    try {
      const nextTarget = generator.fromScene(scene, 0, 0.1, 1500, {
        size: 256,
        position,
      });
      this.environmentTarget?.dispose();
      this.environmentTarget = nextTarget;
      console.info(
        `[runtime:ibl] generated desert-sky PMREM in ${(performance.now() - startedAtMs).toFixed(1)}ms`,
      );
      return nextTarget.texture;
    } catch (error) {
      console.warn("[runtime:ibl] failed to generate desert-sky PMREM; continuing without IBL", error);
      return null;
    } finally {
      if (skyTint && savedTint) skyTint.set(savedTint.x, savedTint.y, savedTint.z);
      generator.dispose();
    }
  }

  private disposeComposer(): void {
    if (!this.composer) return;
    for (const pass of this.composer.passes) pass.dispose();
    this.composer.dispose();
    this.composer = null;
    this.worldPass = null;
    this.aoPass = null;
    this.goldenPostPass = null;
  }

  dispose(): void {
    const gl = this.renderer?.getContext();
    if (this.softwareFrameFence && gl && "deleteSync" in gl) gl.deleteSync(this.softwareFrameFence);
    this.softwareFrameFence = null;
    this.environmentTarget?.dispose();
    this.environmentTarget = null;
    this.disposeComposer();
  }
}
