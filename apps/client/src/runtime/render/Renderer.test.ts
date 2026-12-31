import assert from "node:assert/strict";
import test from "node:test";
import { HalfFloatType, Mesh, PerspectiveCamera, RedFormat, Scene, ShaderMaterial, Vector2, type WebGLRenderer } from "three";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { attachComposerDepth, Renderer } from "./Renderer";
import { SceneDepthGtaoPass } from "./SceneDepthGtaoPass";
import { withinDesktopSampleBudget } from "./DynamicResolution";

test("software draw completion bounds queued frames without touching hardware submission", () => {
  const calls: string[] = [];
  let status = 0x911b; // TIMEOUT_EXPIRED
  const fence = {};
  const gl = {
    isContextLost: () => false,
    TIMEOUT_EXPIRED: 0x911b, WAIT_FAILED: 0x911d, SYNC_GPU_COMMANDS_COMPLETE: 0x9117,
    fenceSync: () => { calls.push("fence"); return fence; },
    flush: () => { calls.push("flush"); },
    clientWaitSync: (_fence: unknown, flags: number, timeout: number) => {
      assert.equal(flags, 0); assert.equal(timeout, 0, "polling must not block JavaScript");
      calls.push("poll"); return status;
    },
    deleteSync: () => { calls.push("delete"); },
  };
  const renderer = {
    info: { reset: () => {} },
    render: () => { calls.push("draw"); },
    getContext: () => gl,
  };
  const subject = Object.create(Renderer.prototype) as Renderer;
  Object.assign(subject, { renderer, softwareRendering: true, softwareFrameFence: null,
    dynamicResolution: null, composer: null, contextLost: false });
  const scene = new Scene();
  const camera = new PerspectiveCamera();
  assert.equal(subject.isFrameReady(), true);
  subject.renderWithViewModel(scene, camera, null, null, false);
  assert.deepEqual(calls, ["draw", "fence", "flush"]);
  assert.equal(subject.isFrameReady(), false, "an unfinished GPU frame prevents another real-time draw");
  status = 0x911a; // ALREADY_SIGNALED
  assert.equal(subject.isFrameReady(), true);
  assert.equal(calls.at(-1), "delete", "retired fences must be released");
  calls.length = 0;
  Object.assign(subject, { softwareRendering: false });
  subject.renderWithViewModel(scene, camera, null, null, false);
  assert.equal(subject.isFrameReady(), true);
  assert.deepEqual(calls, ["draw"], "hardware must retain its normal asynchronous submission");
});

test("AO reads the beauty depth and runs its horizon search on the CSS grid", () => {
  const renderer = {
    getPixelRatio: () => 2,
    getSize: (size: Vector2) => size.set(600, 400),
  };
  const composer = new EffectComposer(renderer as unknown as WebGLRenderer);
  const ao = new SceneDepthGtaoPass(1, 1);
  try {
    attachComposerDepth(composer);
    assert.ok(composer.renderTarget1.depthTexture && composer.renderTarget2.depthTexture,
      "both ping-pong targets must expose the depth the player sees");
    assert.equal((ao as unknown as { _renderGBuffer: boolean })._renderGBuffer, false,
      "AO must not re-render the world into its own G-buffer");
    for (const target of [ao.gtaoRenderTarget, ao.pdRenderTarget]) {
      assert.equal(target.texture.format, RedFormat);
      assert.equal(target.texture.type, HalfFloatType);
      assert.equal(target.depthBuffer, false);
    }
    ao.aoPixelRatio = 1;
    ao.setDevicePixelRatio(2);
    ao.setSize(1200, 800);
    assert.deepEqual([ao.width, ao.height], [1200, 800], "the pass keeps device-pixel dimensions");
    assert.deepEqual([ao.gtaoRenderTarget.width, ao.gtaoRenderTarget.height], [600, 400]);
    assert.deepEqual([ao.pdRenderTarget.width, ao.pdRenderTarget.height], [600, 400]);
    ao.setDevicePixelRatio(1);
    assert.deepEqual([ao.gtaoRenderTarget.width, ao.gtaoRenderTarget.height], [1200, 800],
      "at 1x the horizon search stays at full resolution");
  } finally {
    ao.dispose();
    composer.dispose();
  }
});

test("composer resize preserves supported MSAA and effective DPR across targets and AO", () => {
  const windowDescriptor = Object.getOwnPropertyDescriptor(globalThis, "window");
  const viewport = { devicePixelRatio: 2, innerWidth: 800, innerHeight: 500 };
  Object.defineProperty(globalThis, "window", { value: viewport, configurable: true });
  const mount = { clientWidth: 800, clientHeight: 500 };
  let pixelRatio = 1;
  let colorSamples: Int32Array | null = new Int32Array([8, 4, 2]);
  let depthSamples: Int32Array | null = new Int32Array([4, 2]);
  let queries = 0;
  const gl = {
    RENDERBUFFER: 0x8d41, RGBA16F: 0x881a, DEPTH_COMPONENT24: 0x81a6, SAMPLES: 0x80a9,
    getInternalformatParameter: (_target: number, format: number) => {
      queries += 1;
      return format === 0x881a ? colorSamples : depthSamples;
    },
  };
  let context: typeof gl | object = gl;
  const renderer = {
    capabilities: { maxSamples: 8 },
    getContext: () => context,
    getPixelRatio: () => pixelRatio,
    setPixelRatio: (value: number) => { pixelRatio = value; },
    getSize: (size: Vector2) => size.set(mount.clientWidth, mount.clientHeight),
    setSize: () => {},
  };
  const composer = new EffectComposer(renderer as unknown as WebGLRenderer);
  const ao = new SceneDepthGtaoPass(1, 1);
  composer.addPass(ao);
  const resolution = new Vector2();
  const subject = Object.create(Renderer.prototype) as Renderer;
  Object.assign(subject, {
    renderer, composer, aoPass: ao, mountEl: mount, effectiveMaxPixelRatio: 1.1,
    goldenPostPass: { uniforms: { resolution: { value: resolution } } },
  });
  const targets = [composer.renderTarget1, composer.renderTarget2];
  const disposals = [0, 0];
  targets.forEach((target, index) => target.addEventListener("dispose", () => { disposals[index]! += 1; }));
  try {
    subject.resize();
    assert.equal(pixelRatio, 1.1, "native Retina DPR must retain the existing cap");
    assert.deepEqual(targets.map(target => target.samples), [4, 4]);
    assert.ok(targets.every(target => Math.abs(target.width - 880) < 1e-6 && Math.abs(target.height - 550) < 1e-6));
    assert.ok(Math.abs(ao.width - 880) < 1e-6);
    assert.equal(ao.height, 550, "AO must not be reset to CSS dimensions");
    assert.deepEqual(resolution.toArray(), [800 * 1.1, 500 * 1.1]);

    colorSamples = new Int32Array([8, 4, 2]);
    depthSamples = new Int32Array([2]);
    renderer.capabilities.maxSamples = 3;
    const previousDisposals = [...disposals];
    subject.resize();
    assert.deepEqual(targets.map(target => target.samples), [2, 2], "use the shared format count below the hardware cap");
    assert.deepEqual(disposals, previousDisposals.map(count => count + 1), "sample changes at unchanged size must recreate both targets");
    const stableDisposals = [...disposals];
    subject.resize();
    assert.deepEqual(disposals, stableDisposals, "unchanged targets must not be discarded");

    const hardwareQueries = queries;
    Object.assign(subject, { softwareRendering: true });
    subject.resize();
    assert.deepEqual(targets.map(target => target.samples), [0, 0], "software HDR targets must avoid the stalled multisample resolve path");
    assert.equal(queries, hardwareQueries, "advertised software sample counts cannot establish resolve compatibility");
    Object.assign(subject, { softwareRendering: false });
    subject.resize();
    assert.deepEqual(targets.map(target => target.samples), [2, 2], "hardware MSAA remains enabled at the supported count");

    mount.clientWidth = 600; mount.clientHeight = 400;
    viewport.devicePixelRatio = 1;
    subject.resize();
    assert.ok(targets.every(target => target.width === 600 && target.height === 400));
    assert.deepEqual([ao.width, ao.height], [600, 400]);
    assert.deepEqual(resolution.toArray(), [600, 400]);

    Object.assign(subject, { effectiveMaxPixelRatio: 2 });
    viewport.devicePixelRatio = 3;
    const previousQueries = queries;
    subject.resize();
    assert.equal(pixelRatio, 2);
    assert.deepEqual(targets.map(target => target.samples), [0, 0], "actual supersampling retains the no-extra-AA policy");
    assert.equal(queries, previousQueries);
    assert.deepEqual([ao.width, ao.height], [1200, 800]);

    viewport.devicePixelRatio = 1;
    for (const [color, depth] of [[null, null], [[1], [1]], [[4], [2]]] as const) {
      colorSamples = color ? new Int32Array(color) : null;
      depthSamples = depth ? new Int32Array(depth) : null;
      subject.resize();
      assert.deepEqual(targets.map(target => target.samples), [0, 0], "unsupported, single-sample and incompatible formats must disable MSAA");
    }
    context = {};
    subject.resize();
    assert.deepEqual(targets.map(target => target.samples), [0, 0]);
  } finally {
    ao.dispose();
    composer.dispose();
    if (windowDescriptor) Object.defineProperty(globalThis, "window", windowDescriptor);
    else Reflect.deleteProperty(globalThis, "window");
  }
});

test("desktop Auto budgets the first 4K allocation and recalibrates when moving between displays", () => {
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  let stored: string | null = null;
  let reads = 0;
  const viewport = {
    devicePixelRatio: 1,
    location: { search: "" },
    localStorage: {
      getItem() {
        reads++;
        if (stored === "denied") throw new Error("storage unavailable");
        return stored;
      },
      setItem(_key: string, value: string) { stored = value; },
    },
  };
  Object.defineProperty(globalThis, "window", { value: viewport, configurable: true });
  const mount = { clientWidth: 3840, clientHeight: 2160, append() {} };
  const canvasSizes: number[][] = [];
  const hdrTargets: number[][] = [];
  let ratio = 1;
  const gl = {
    FRAMEBUFFER_COMPLETE: 0x8cd5,
    getContextAttributes: () => ({ antialias: false }),
    getInternalformatParameter: () => new Int32Array([4]),
    checkFramebufferStatus: () => 0x8cd5,
  };
  const renderer = {
    extensions: { has: () => true }, capabilities: { maxSamples: 4 }, shadowMap: {}, info: {},
    getContext: () => gl, getPixelRatio: () => ratio, setClearColor() {},
    getSize: (size: Vector2) => size.set(mount.clientWidth, mount.clientHeight),
    setDrawingBufferSize(width: number, height: number, dpr: number) {
      ratio = dpr;
      canvasSizes.push([width * dpr, height * dpr]);
    },
    setPixelRatio(dpr: number) { this.setDrawingBufferSize(mount.clientWidth, mount.clientHeight, dpr); },
    setSize(width: number, height: number) { this.setDrawingBufferSize(width, height, ratio); },
    getRenderTarget: () => null,
    setRenderTarget(target: { width: number; height: number; samples: number } | null) {
      if (target) hdrTargets.push([target.width, target.height, target.samples]);
    },
  };
  const create = (controlMode: "human" | "agent" = "human") => new Renderer(mount as unknown as HTMLElement, {
    controlMode, ao: true, post: true,
    maxPixelRatio: controlMode === "agent" ? 1.25 : undefined,
    graphics: {
      canvas: { dataset: {}, style: {} } as HTMLCanvasElement, renderer: renderer as unknown as WebGLRenderer,
      reducedGraphics: false, softwareRendering: false, rendererName: "test", dispose() {},
    },
  });
  try {
    assert.equal(withinDesktopSampleBudget(2560, 1440, 1), true);
    assert.equal(withinDesktopSampleBudget(3072, 1728, 1.25), false);
    const auto = create();
    assert.deepEqual(canvasSizes, [[2560, 1440]]);
    assert.deepEqual(hdrTargets, [[2560, 1440, 0], [2560, 1440, 0], [1920, 1080, 0], [1920, 1080, 0]]);
    mount.clientWidth = 1920;
    mount.clientHeight = 1080;
    auto.resize();
    assert.deepEqual(canvasSizes.at(-1), [1920, 1080]);
    assert.deepEqual(hdrTargets.at(-4), [1920, 1080, 4]);
    viewport.devicePixelRatio = 2;
    auto.resize();
    assert.deepEqual(canvasSizes.at(-1), [2560, 1440]);
    assert.deepEqual(hdrTargets.at(-4), [2560, 1440, 0]);
    auto.dispose();

    viewport.devicePixelRatio = 1;
    mount.clientWidth = 3840;
    mount.clientHeight = 2160;
    viewport.location.search = "?bootGate=1&audio=1";
    const recent = { viewport: "3840/2160/1/false", time: Date.now(), level: 6 };
    stored = JSON.stringify(recent);
    const returning = create();
    assert.deepEqual(canvasSizes.at(-1), [1920, 1080], "use a stable hint from the same viewport");
    viewport.devicePixelRatio = 2;
    returning.resize();
    assert.deepEqual(canvasSizes.at(-1), [2560, 1440], "DPR changes invalidate the hint even on an unchanged CSS grid");
    returning.dispose();
    viewport.devicePixelRatio = 1;
    for (stored of ["denied", "{", JSON.stringify({ ...recent, time: Date.now() - 86_400_001 })]) {
      const fresh = create();
      assert.deepEqual(canvasSizes.at(-1), [2560, 1440], "inaccessible, invalid or expired storage fails open");
      fresh.dispose();
    }

    const previousReads = reads;
    for (const option of ["floors=blockout", "walls=blockout", "vm=0", "map=other"]) {
      viewport.location.search = "?" + option;
      create().dispose();
    }
    viewport.location.search = "?ao=1";
    const pinned = create();
    assert.deepEqual(hdrTargets.at(-1), [2560, 1440, 0], "pinned AO keeps full draw resolution");
    pinned.dispose();
    viewport.location.search = "?dynres=0";
    const fixed = create();
    assert.deepEqual(hdrTargets.at(-4), [3840, 2160, 4]);
    fixed.dispose();
    viewport.location.search = "?autostart=agent&pilot=1";
    const spectator = create("agent");
    const aspect = spectator.getAspect();
    spectator.dispose();
    assert.deepEqual(canvasSizes.at(-1), [3840, 2160], "managed spectators retain full detail by default");
    viewport.location.search += "&dynres=1";
    const budgeted = create("agent");
    assert.equal(budgeted.getAspect(), aspect, "resolution controls cannot change the Agent camera");
    budgeted.dispose();
    assert.deepEqual(canvasSizes.at(-1), [2560, 1440], "spectators may opt into the desktop frame budget");
    mount.clientWidth = 1280;
    mount.clientHeight = 720;
    viewport.devicePixelRatio = 2;
    create("agent").dispose();
    assert.deepEqual(canvasSizes.at(-1), [1600, 900], "respect the managed spectator DPR ceiling");
    assert.equal(reads, previousReads, "explicit quality controls must never consult stored hints");
  } finally {
    if (previousWindow) Object.defineProperty(globalThis, "window", previousWindow);
    else Reflect.deleteProperty(globalThis, "window");
  }
});

test("adaptive resolution retains both AO buffers until their CSS grid changes", () => {
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", { configurable: true, value: { devicePixelRatio: 1 } });
  const mount = { clientWidth: 2560, clientHeight: 1440 };
  let pixelRatio = 1;
  const renderer = {
    getContext: () => ({}),
    getSize: (size: Vector2) => size.set(mount.clientWidth, mount.clientHeight),
    getPixelRatio: () => pixelRatio,
    setPixelRatio: (value: number) => { pixelRatio = value; },
    setSize: () => {},
  };
  const composer = new EffectComposer(renderer as unknown as WebGLRenderer);
  const ao = new SceneDepthGtaoPass(1, 1);
  composer.addPass(ao);
  const dynamicResolution = { pixelRatio: 1, aoPixelRatio: 0.5, allowMsaa: false };
  const subject = Object.create(Renderer.prototype) as Renderer;
  Object.assign(subject, { renderer, composer, aoPass: ao, dynamicResolution, mountEl: mount, effectiveMaxPixelRatio: 1 });
  try {
    subject.resize();
    const buffers = [ao.gtaoRenderTarget, ao.pdRenderTarget];
    const disposals = [0, 0];
    buffers.forEach((target, i) => target.addEventListener("dispose", () => { disposals[i]! += 1; }));
    for (const ratio of [0.875, 0.75, 0.875, 1]) {
      dynamicResolution.pixelRatio = ratio;
      subject.resize();
      assert.deepEqual([ao.width, ao.height], [2560 * ratio, 1440 * ratio]);
      assert.ok(buffers.every(target => target.width === 1280 && target.height === 720));
      assert.deepEqual([...disposals], [0, 0]);
    }
    mount.clientWidth = 1920;
    mount.clientHeight = 1080;
    dynamicResolution.pixelRatio = 0.875;
    subject.resize();
    assert.ok(buffers.every(target => target.width === 960 && target.height === 540));
    assert.deepEqual([...disposals], [1, 1]);
  } finally {
    ao.dispose();
    composer.dispose();
    if (previousWindow) Object.defineProperty(globalThis, "window", previousWindow);
    else Reflect.deleteProperty(globalThis, "window");
  }
});

test("AA probes reuse only a validated, bounded, single-sample resolve buffer", () => {
  const globals = ["window", "document"].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  Object.defineProperty(globalThis, "window", { configurable: true, value: { devicePixelRatio: 1 } });
  Object.defineProperty(globalThis, "document", { configurable: true, value: { visibilityState: "visible" } });
  try {
    for (const mode of ["resolve", "implicit", "still multisampled", "4K"]) {
      const width = mode === "4K" ? 3840 : 2560, height = width * 9 / 16;
      let bound: { samples: number } | null = null;
      let validations = 0, disposals = 0;
      const gl = {
        FRAMEBUFFER_COMPLETE: 0x8cd5,
        getInternalformatParameter: () => new Int32Array([4]),
        checkFramebufferStatus() { validations++; return this.FRAMEBUFFER_COMPLETE; },
        getParameter: () => mode === "still multisampled" ? 4 : bound?.samples,
      };
      const renderer = {
        capabilities: { maxSamples: 4 },
        extensions: { has: (name: string) => mode === "implicit" && name === "WEBGL_multisampled_render_to_texture" },
        getContext: () => gl,
        getPixelRatio: () => 1,
        getRenderTarget: () => bound,
        setRenderTarget: (target: typeof bound) => { bound = target; },
        getSize: (size: Vector2) => size.set(width, height),
        info: { reset() {} },
      };
      const composer = new EffectComposer(renderer as unknown as WebGLRenderer);
      composer.writeBuffer.depthBuffer = false;
      composer.render = () => {};
      const dynamicResolution = { pixelRatio: 1, allowMsaa: true, sample: () => true };
      const subject = Object.create(Renderer.prototype) as Renderer;
      Object.assign(subject, {
        renderer, composer, dynamicResolution, worldPass: {}, width, height,
        mountEl: { clientWidth: width, clientHeight: height }, effectiveMaxPixelRatio: 1,
      });
      subject.resize();
      assert.equal(composer.readBuffer.samples, 4);
      assert.equal(bound, null);
      const initialChecks = validations;
      composer.readBuffer.addEventListener("dispose", () => disposals++);
      for (const enabled of [false, true]) {
        dynamicResolution.allowMsaa = enabled;
        subject.renderWithViewModel(new Scene(), new PerspectiveCamera(), null, null, false);
        assert.equal(composer.readBuffer.samples, enabled ? 4 : 0);
      }
      assert.equal(disposals, mode === "resolve" ? 0 : 2, mode);
      assert.equal(validations === initialChecks, mode === "resolve", mode);
      composer.dispose();
    }
  } finally {
    for (const [key, descriptor] of globals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});

test("boot compiles the world against the compositor and the rifle against the canvas", async () => {
  const world = new Scene(), weapon = new Scene(), camera = new PerspectiveCamera();
  const target = {};
  let bound: object | null = null;
  const seen: Array<[Scene, object | null]> = [];
  const warmed: number[] = [];
  const renderer = {
    info: { programs: [0, 1].map(i => ({ getUniforms() {
      assert.equal(seen.length, 2, "wait for both sets of shaders before reflecting on programs");
      warmed.push(i);
    } })) },
    getRenderTarget: () => bound,
    setRenderTarget: (t: object | null) => { bound = t; },
    compileAsync: async (scene: Scene) => { seen.push([scene, bound]); },
  };
  const subject = Object.create(Renderer.prototype) as Renderer;
  Object.assign(subject, { renderer, composer: { readBuffer: target } });
  const preparing = subject.compileSceneAsync(world, camera, weapon, camera, true);
  assert.equal(bound, null, "restore the active render target even before compilation finishes");
  assert.deepEqual(seen, [[world, target], [weapon, null]], "submit both programs before the first wait");
  await preparing;
  assert.deepEqual(seen, [[world, target], [weapon, null]]);
  assert.deepEqual(warmed, [0, 1], "populate the shader caches even for materials hidden in the first view");
  renderer.compileAsync = () => { throw new Error("shader setup"); };
  await assert.rejects(subject.compileSceneAsync(world, camera, null, null, false), /shader setup/);
  assert.equal(bound, null);
});

test("boot links the three AO shaders offscreen and grading on the canvas before first draw", async () => {
  const aoPass = new SceneDepthGtaoPass(64, 64);
  const grading = new ShaderMaterial();
  const target = {};
  let bound: object | null = null;
  const seen: unknown[] = [];
  const renderer = {
    info: { programs: [] },
    getRenderTarget: () => bound,
    setRenderTarget: (t: object | null) => { bound = t; },
    compileAsync: async (object: Scene | Mesh) => {
      if (object instanceof Mesh) seen.push([object.material, bound]);
    },
  };
  const subject = Object.create(Renderer.prototype) as Renderer;
  Object.assign(subject, { renderer, composer: { readBuffer: target }, aoPass, goldenPostPass: { material: grading } });
  await subject.compileSceneAsync(new Scene(), new PerspectiveCamera(), null, null, false);
  assert.equal(aoPass.fullscreenMaterials.length, 3);
  assert.deepEqual(seen, [[aoPass.fullscreenMaterials, target], [[grading], null]]);
  assert.equal(bound, null);
  aoPass.dispose();
  grading.dispose();
});
