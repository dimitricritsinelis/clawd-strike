import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { type TestContext } from "node:test";
import { Group, Texture, TextureLoader } from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { FACADE_MANIFEST_URL, PROP_MANIFEST_URL } from "../assetManifests";
import { EnemyManager } from "../enemies/EnemyManager";
import { Game } from "../game/Game";
import { resetMobileDetectionCacheForTest } from "../input/MobileDetect";
import { loadMap } from "../map/spec/loadMap";
import { createQaAssetPlan, plannedFloorMaterialIds, plannedPropModelIds, plannedWallMaterialIds, QaAssetReadinessTracker } from "../qa/assetReadiness";
import { FloorMaterialLibrary } from "../render/materials/FloorMaterialLibrary";
import { WallMaterialLibrary } from "../render/materials/WallMaterialLibrary";
import { PropModelLibrary, type PropModelLoadOptions } from "../render/models/PropModelLibrary";
import { DESKTOP_HUMAN_GAMEPLAY_TUNING } from "../tuning/gameplayTuning";
import { parseRuntimeUrlParams } from "../utils/UrlParams";
import { warmupRuntimeAssets } from "../warmup";
import { facadeModelIds, warmModelLibraries } from "./modelWarmup";
import { shouldSpeculate } from "./speculation";
import { loadRuntimeMaterials } from "./assetLoading";

const location = new URL("http://assets.test/?vm=0&floorRes=1k");
const runtimeParams = parseRuntimeUrlParams(location.search);
const defaults = {
  runtimeParams, effectiveFloorQuality: runtimeParams.floorQuality,
  warmupAssets: null, appendWarning: assert.fail,
};

// Serve the shipped map and manifests locally. Leave image and mesh decoding to browser tests.
function serveMap(t: TestContext, mapGate?: Promise<void>) {
  Object.assign(globalThis, { window: { location, ontouchstart: null } });
  t.after(() => { Reflect.deleteProperty(globalThis, "window"); });
  t.mock.method(globalThis, "fetch", async (url: string) => {
    const path = new URL(url, location).pathname;
    if (path.endsWith("/map_spec.json")) await mapGate;
    return new Response(readFileSync(new URL(`../../../public${path}`, import.meta.url)));
  });
}

function gate() {
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  return { release, pending };
}

test("explicit headless warmup and cold retries keep floor and wall samplers isolated from visible sessions", async t => {
  serveMap(t);
  t.after(resetMobileDetectionCacheForTest);
  Object.assign(window, { location: new URL("http://headless-switch.test/?autostart=agent&floorRes=1k") });
  t.mock.getter(globalThis, "navigator", () => ({ userAgent: "Desktop", maxTouchPoints: 0 }));
  t.mock.method(GLTFLoader.prototype, "loadAsync", async () => ({ scene: new Group() }));
  t.mock.method(console, "warn", (message: string) => assert.match(message, /failed to preload enemy visuals/));
  const pixels = { width: 1024, height: 1024 };
  const load = t.mock.method(TextureLoader.prototype, "loadAsync", async () => {
    const texture = new Texture();
    texture.image = pixels;
    return texture;
  });
  const warmup = await warmupRuntimeAssets({ requested: true, headlessAgent: true });
  t.after(() => warmup.dispose());
  await warmup.enemyVisualsReady;
  assert.equal(warmup.viewModel, undefined);
  const { mapAssets } = warmup;
  assert.ok(mapAssets);
  const floor = plannedFloorMaterialIds(mapAssets, null)[0]!;
  const wall = plannedWallMaterialIds(mapAssets, null)[0]!;
  const boot = async (headlessAgent: boolean, warmupAssets: typeof warmup | null = null) => {
    const assets = await loadRuntimeMaterials({
      ...defaults, headlessAgent, warmupAssets, mapAssets, mobile: false, qaAssetPlan: null, qaAssetTracker: null,
    });
    assert.equal(assets.resolvedFloorMode, "pbr");
    assert.equal(assets.resolvedWallMode, "pbr");
    assert.ok(assets.floorMaterials && assets.wallMaterials && assets.propModels && assets.facadeModels);
    const result = [
      assets.floorMaterials.createStandardMaterial(floor, "1k"),
      assets.wallMaterials.createStandardMaterial(wall, "1k"),
    ];
    assets.propModels.dispose();
    assets.facadeModels.dispose();
    return result;
  };
  const primed = await boot(true, warmup);
  const retry = await boot(true);
  assert.equal(load.mock.callCount(), 0);
  const visible = await boot(false);
  assert.ok(load.mock.callCount() > 0);
  const hiddenAgain = await boot(true);
  for (const [i, material] of visible.entries()) {
    for (const slot of ["map", "normalMap", "roughnessMap", "aoMap"] as const) {
      const displayed = material[slot];
      assert.ok(displayed);
      assert.equal(displayed.image, pixels);
      for (const headless of [primed, retry, hiddenAgain]) {
        const sampler = headless[i]![slot];
        assert.ok(sampler);
        assert.equal(sampler.image, null);
        for (const key of ["wrapS", "wrapT", "anisotropy", "format", "colorSpace"] as const) {
          assert.equal(sampler[key], displayed[key]);
        }
      }
    }
  }
});

for (const mobile of [false, true]) {
  test(`${mobile ? "mobile" : "desktop"} warmup and cold boot load only planned materials and props`, async (t) => {
    serveMap(t);
    t.after(resetMobileDetectionCacheForTest);
    t.mock.getter(globalThis, "navigator", () => mobile
      ? { userAgent: "iPhone", maxTouchPoints: 1 }
      : { userAgent: "Desktop", maxTouchPoints: 0 });
    t.mock.method(GLTFLoader.prototype, "loadAsync", async () => ({ scene: new Group() }));
    // Empty scenes cannot supply the enemy rig. Reject any other warmup warning.
    t.mock.method(console, "warn", (message: string) => assert.match(message, /failed to preload enemy visuals/));
    const floors = t.mock.method(FloorMaterialLibrary.prototype, "preloadAllTextures", async () => []);
    const walls = t.mock.method(WallMaterialLibrary.prototype, "preloadAllTextures", async () => []);
    const models = t.mock.method(PropModelLibrary, "load");

    const warmupAssets = await warmupRuntimeAssets();
    t.after(() => warmupAssets.dispose());
    await Promise.all([warmupAssets.floorMaterials, warmupAssets.wallMaterials, warmupAssets.enemyVisualsReady]);
    const { mapAssets } = warmupAssets;
    assert.ok(mapAssets);
    assert.deepEqual(models.mock.calls.map(c => c.arguments[0]), [PROP_MANIFEST_URL, FACADE_MANIFEST_URL]);
    assert.deepEqual(models.mock.calls[0]!.arguments[1]?.modelIds, new Set(plannedPropModelIds(mapAssets, !mobile)));
    assert.deepEqual(models.mock.calls[1]!.arguments[1]?.modelIds, facadeModelIds(mapAssets));
    const plan = createQaAssetPlan(mapAssets, "qa");
    // These legacy finishes are checked by QA but aren't drawn by the shipped
    // map. Keep this expectation independent of the runtime's slot filter.
    const qaOnlyFloors = ["cobblestone_pavement", "red_sandstone_pavement"];
    const qaOnlyWalls = [
      "ph_band_beige_001", "ph_band_beige_002", "ph_band_lime_soft", "ph_band_plastered", "ph_beige_wall_001",
    ];
    for (const id of qaOnlyFloors) assert.ok(plan.floorMaterialIds.includes(id), id);
    for (const id of qaOnlyWalls) assert.ok(plan.wallMaterialIds.includes(id), id);
    function checkPreloads(qa = false) {
      const expected = (ids: readonly string[]) => mobile ? [] : [[runtimeParams.floorQuality, new Set(ids)]];
      assert.deepEqual(floors.mock.calls.map(({ arguments: [tier, options] }) => [tier, options?.materialIds]),
        expected(plan.floorMaterialIds.filter(id => qa || !qaOnlyFloors.includes(id))));
      assert.deepEqual(walls.mock.calls.map(({ arguments: [tier, options] }) => [tier, options?.materialIds]),
        expected(plan.wallMaterialIds.filter(id => qa || !qaOnlyWalls.includes(id))));
    }
    checkPreloads();
    const warm = await loadRuntimeMaterials({ ...defaults, warmupAssets, mobile, mapAssets, qaAssetPlan: null, qaAssetTracker: null });
    checkPreloads();
    assert.equal(models.mock.callCount(), 2, "reuse both in-flight libraries at launch");
    assert.equal(warm.propModels?.getModelCount(), plannedPropModelIds(mapAssets, !mobile).length);
    assert.equal(warm.facadeModels?.getModelCount(), facadeModelIds(mapAssets).size);
    models.mock.resetCalls();
    floors.mock.resetCalls();
    walls.mock.resetCalls();
    await loadRuntimeMaterials({ ...defaults, mobile, mapAssets, qaAssetPlan: null, qaAssetTracker: null });
    checkPreloads();
    const props = models.mock.calls.filter(call => call.arguments[0] === PROP_MANIFEST_URL);
    assert.deepEqual(props.map(call => call.arguments[1]?.modelIds), [new Set(plannedPropModelIds(mapAssets, !mobile))]);
    floors.mock.resetCalls();
    walls.mock.resetCalls();
    await loadRuntimeMaterials({
      ...defaults, mobile, mapAssets, qaAssetPlan: plan, qaAssetTracker: new QaAssetReadinessTracker(plan, 20_000),
    });
    checkPreloads(true);
  });
}

test("Bazaar queues only the seven 2K wall color maps used by the assembled scene", async t => {
  serveMap(t);
  t.after(resetMobileDetectionCacheForTest);
  t.mock.getter(globalThis, "navigator", () => ({ userAgent: "Desktop", maxTouchPoints: 0 }));
  t.mock.method(GLTFLoader.prototype, "loadAsync", async () => ({ scene: new Group() }));
  t.mock.method(console, "warn", (message: string) => assert.match(message, /failed to preload enemy visuals/));
  t.mock.method(TextureLoader.prototype, "loadAsync", async () => new Texture());

  for (const tier of ["2k", "1k"] as const) {
    Object.assign(window, { location: new URL(`?vm=0&floors=blockout&floorRes=${tier}`, location) });
    const queued: Texture[] = [];
    const warm = await warmupRuntimeAssets({
      modelTextures: { enqueue() {}, enqueueSurface(texture) { queued.push(texture); }, dispose() {} },
    });
    t.after(() => warm.dispose());
    const walls = await warm.wallMaterials;
    assert.ok(walls);
    // Actual mesh bindings, including tinted aliases of the street detail maps.
    // Beige walls are covered by models. The planters have their own sampler.
    const materials = [
      "ph_sandstone_blocks_05", "ph_whitewashed_brick", "ph_sandstone_blocks_06",
      "ph_aged_plaster_ochre", "ph_worn_plaster_ochre", "ph_bz04_painted_plaster_warm", "ph_brick_4_desert",
    ];
    const expected = tier === "2k" ? materials.map(id => walls.createStandardMaterial(id, tier).map) : [];
    assert.equal(queued.length, expected.length);
    for (const texture of expected) assert.ok(texture && queued.includes(texture));
  }
});

test("the map and props hand off during surface, facade and enemy downloads", async t => {
  serveMap(t);
  t.after(resetMobileDetectionCacheForTest);
  const surfaces = gate(), facades = gate(), enemy = gate();
  t.mock.method(GLTFLoader.prototype, "loadAsync", async (url: string) => {
    if (url.includes("/facades/")) await facades.pending;
    if (url.endsWith("/raider.glb")) await enemy.pending;
    return { scene: new Group() };
  });
  t.mock.method(console, "warn", (message: string) => assert.match(message, /failed to preload enemy visuals/));
  const floors = t.mock.method(FloorMaterialLibrary.prototype, "preloadAllTextures", async () => {
    await surfaces.pending;
    return [];
  });
  const walls = t.mock.method(WallMaterialLibrary.prototype, "preloadAllTextures", async () => {
    await surfaces.pending;
    return [];
  });
  const warmupAssets = await warmupRuntimeAssets();
  t.after(() => warmupAssets.dispose());
  const { mapAssets, models } = warmupAssets;
  assert.ok(mapAssets && models);
  const props = await models.props;
  assert.ok(props);
  let ready = false;
  const materials = loadRuntimeMaterials({
    ...defaults, warmupAssets, mapAssets, mobile: false, qaAssetPlan: null, qaAssetTracker: null,
  }).then(result => {
    ready = true;
    return result;
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(ready, false);
  surfaces.release();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(ready, false, "facades still gate the blockout");
  facades.release();
  const loaded = await materials;
  assert.equal(loaded.propModels, props);
  assert.ok(loaded.facadeModels && loaded.floorMaterials && loaded.wallMaterials);
  assert.equal(floors.mock.callCount(), 1);
  assert.equal(walls.mock.callCount(), 1);
  enemy.release();
  assert.equal(await warmupAssets.enemyVisualsReady, false, "the empty fixture has no enemy rig");
  loaded.propModels.dispose();
  loaded.facadeModels.dispose();
});

test("disposing after map handoff prevents late surface batches and model retries", async t => {
  serveMap(t);
  t.after(resetMobileDetectionCacheForTest);
  const manifest = gate();
  const load = FloorMaterialLibrary.load;
  t.mock.method(FloorMaterialLibrary, "load", async (url: string) => {
    await manifest.pending;
    return load(url);
  });
  const floors = t.mock.method(FloorMaterialLibrary.prototype, "preloadAllTextures", async () => []);
  t.mock.method(WallMaterialLibrary.prototype, "preloadAllTextures", async () => []);
  t.mock.method(GLTFLoader.prototype, "loadAsync", async () => ({ scene: new Group() }));
  t.mock.method(console, "warn", (message: string) => assert.match(message, /failed to preload enemy visuals/));
  const warmupAssets = await warmupRuntimeAssets();
  assert.ok(warmupAssets.mapAssets && warmupAssets.models);
  warmupAssets.dispose();
  manifest.release();
  assert.equal(await warmupAssets.floorMaterials, null);
  assert.equal(floors.mock.callCount(), 0);
  assert.equal(warmupAssets.models.claim(), null);
});

test("staged props attach once in the same order and spawning waits for the template", async t => {
  serveMap(t);
  const map = await loadMap(runtimeParams.mapId);
  // Exercise the installed blockout and authored colliders without WebGL or images.
  map.blockout.dressingPlacements = [];
  const propModels = await PropModelLibrary.load(PROP_MANIFEST_URL, { modelIds: new Set() });
  const materials = {
    resolvedFloorMode: "blockout", resolvedWallMode: "blockout", floorQuality: "1k",
    floorMaterials: null, wallMaterials: null, propModels, facadeModels: null,
  } as const;
  Object.assign(window, { removeEventListener() {} });
  Object.assign(globalThis, { document: { removeEventListener() {} } });
  t.after(() => { Reflect.deleteProperty(globalThis, "document"); });
  const createGame = () => new Game({
    gameplayTuning: DESKTOP_HUMAN_GAMEPLAY_TUNING, controlMode: "human",
    mapId: map.blockout.mapId, seedOverride: null, deferInputBindings: true,
    mountEl: {} as HTMLElement, createEnvironmentMap: () => null,
  });
  const staged = createGame(), direct = createGame();
  try {
    const spawn = t.mock.method(EnemyManager.prototype, "spawn", () => {});
    const { signal } = new AbortController();
    const root = await staged.prepareProps(map, propModels, signal);
    assert.equal(root.parent, null);
    await staged.prepareMapSpecs(map, materials, { signal, coplanar: {} });
    await direct.prepareMapSpecs(map, materials);
    assert.equal(staged.getBulletDecalSurfaceRoots()[1], root);
    assert.deepEqual(staged.scene.children.map(obj => obj.name), direct.scene.children.map(obj => obj.name));
    assert.ok(staged.getColliderCount() > 0);
    assert.equal(staged.getColliderCount(), direct.getColliderCount());
    assert.deepEqual(staged.getPlayerPosition(), direct.getPlayerPosition());
    assert.equal(spawn.mock.callCount(), 0);
    staged.spawnEnemies();
    direct.spawnEnemies();
    assert.equal(spawn.mock.callCount(), 2);
    assert.deepEqual(spawn.mock.calls[0]?.arguments[1], spawn.mock.calls[1]?.arguments[1]);
  } finally {
    staged.teardown();
    direct.teardown();
    propModels.dispose();
  }
});

test("cancelling while the map is pending starts no late texture or model requests", async t => {
  let releaseMap!: () => void;
  serveMap(t, new Promise<void>(resolve => { releaseMap = resolve; }));
  t.after(resetMobileDetectionCacheForTest);
  t.mock.getter(globalThis, "navigator", () => ({ userAgent: "Desktop", maxTouchPoints: 0 }));
  t.mock.method(GLTFLoader.prototype, "loadAsync", async () => ({ scene: new Group() }));
  t.mock.method(console, "warn", (message: string) => assert.match(message, /failed to preload enemy visuals/));
  const floors = t.mock.method(FloorMaterialLibrary.prototype, "preloadAllTextures", async () => []);
  const walls = t.mock.method(WallMaterialLibrary.prototype, "preloadAllTextures", async () => []);
  const models = t.mock.method(PropModelLibrary, "load");
  const controller = new AbortController();
  const pending = warmupRuntimeAssets({ signal: controller.signal });
  // Let both manifests resolve while the map still owns the material selection.
  await new Promise(resolve => setImmediate(resolve));
  controller.abort();
  await assert.rejects(pending, { name: "AbortError" });
  releaseMap();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(floors.mock.callCount(), 0);
  assert.equal(walls.mock.callCount(), 0);
  assert.equal(models.mock.callCount(), 0);
});

test("cancelling a floor manifest retry starts no texture batch or wall retry", async t => {
  serveMap(t);
  const mapAssets = await loadMap(runtimeParams.mapId);
  const controller = new AbortController();
  const floors = t.mock.method(FloorMaterialLibrary.prototype, "preloadAllTextures", async () => []);
  const walls = t.mock.method(WallMaterialLibrary, "load");
  t.mock.method(WallMaterialLibrary.prototype, "preloadAllTextures", async () => []);
  const pending = loadRuntimeMaterials({
    ...defaults, mapAssets, mobile: false, qaAssetPlan: null, qaAssetTracker: null, signal: controller.signal,
  });
  controller.abort();
  await assert.rejects(pending, { name: "AbortError" });
  assert.equal(floors.mock.callCount(), 0);
  assert.equal(walls.mock.callCount(), 0);
});

test("QA records the failed facade GLB and blocks capture", async (t) => {
  serveMap(t);
  const mapAssets = await loadMap(runtimeParams.mapId);
  const qaAssetPlan = createQaAssetPlan(mapAssets, "qa", { floorPbr: false, wallPbr: false, bazaarProps: false });
  const qaAssetTracker = new QaAssetReadinessTracker(qaAssetPlan, 20_000);
  t.mock.method(GLTFLoader.prototype, "loadAsync", async () => { throw new Error("missing GLB"); });
  await assert.rejects(loadRuntimeMaterials({
    ...defaults, mobile: true, mapAssets, qaAssetPlan, qaAssetTracker,
  }), /facade model pack failed; capture is blocked: missing GLB/);
  const state = qaAssetTracker.state();
  assert.ok(state.observedChildRequests.includes(`model-manifest:${new URL(FACADE_MANIFEST_URL, location)}`));
  assert.ok(state.failed.some(({ id, message }) => id.startsWith("model:") && id.includes("/facades/") && message === "missing GLB"));
  assert.equal(state.ready, false);
});

test("both entry points start local scenery first without omitting distant zones", async t => {
  serveMap(t);
  const map = await loadMap(runtimeParams.mapId);
  for (const spawn of ["A", "B"] as const) {
    const requests: string[] = [];
    const loader = t.mock.method(GLTFLoader.prototype, "loadAsync", async (url: string) => {
      requests.push(url);
      return { scene: new Group() };
    });
    const warmed = warmModelLibraries(map, spawn, false);
    const claim = warmed.claim()!;
    assert.equal(warmed.claim(), null);
    warmed.dispose(); // cleanup is inert once ownership passes to the runtime
    const { props, facades } = await claim;
    assert.ok(props && facades);
    const facadeRequests = requests.filter(url => url.includes("/facades/"));
    assert.match(facadeRequests[0]!, new RegExp("unit-spawn-" + spawn.toLowerCase() + "-courtyard"));
    assert.equal(facadeRequests.length, facadeModelIds(map).size);
    assert.equal(requests.length, props.getModelCount() + facades.getModelCount());
    loader.mock.restore();
  }
});

test("speculation honors browser hints and explicit requests still load all assets", async t => {
  assert.equal(shouldSpeculate({}), true);
  assert.equal(shouldSpeculate({ deviceMemory: 4, connection: { effectiveType: "4g" } }), true);
  assert.equal(shouldSpeculate({ deviceMemory: 2 }), false);
  for (const effectiveType of ["slow-2g", "2g", "3g"]) assert.equal(shouldSpeculate({ connection: { effectiveType } }), false);
  assert.equal(shouldSpeculate({ connection: { effectiveType: "3g" } }, { desktop: true }), true);
  assert.equal(shouldSpeculate({ connection: { saveData: true } }, { desktop: true }), false);
  assert.equal(shouldSpeculate({ deviceMemory: 2 }, { desktop: true }), false);
  serveMap(t);
  t.after(resetMobileDetectionCacheForTest);
  t.mock.getter(globalThis, "navigator", () => ({ userAgent: "Desktop", maxTouchPoints: 0, connection: { saveData: true } }));
  const models = t.mock.method(PropModelLibrary, "load");
  t.mock.method(GLTFLoader.prototype, "loadAsync", async () => ({ scene: new Group() }));
  t.mock.method(console, "warn", (message: string) => assert.match(message, /failed to preload enemy visuals/));
  t.mock.method(FloorMaterialLibrary.prototype, "preloadAllTextures", async () => []);
  t.mock.method(WallMaterialLibrary.prototype, "preloadAllTextures", async () => []);
  assert.equal((await warmupRuntimeAssets()).mapAssets, null);
  assert.equal(models.mock.callCount(), 0);
  const requested = await warmupRuntimeAssets({ requested: true });
  assert.ok(requested.mapAssets && await requested.floorMaterials && await requested.wallMaterials);
  assert.equal(models.mock.callCount(), 2);
  requested.dispose();
});

test("model queues overlap with bounded concurrency and stop on a discarded warmup", async t => {
  serveMap(t);
  const map = await loadMap(runtimeParams.mapId);
  const pending: Array<() => void> = [];
  const started: string[] = [];
  const loader = t.mock.method(GLTFLoader.prototype, "loadAsync", async (url: string) => {
    started.push(url);
    await new Promise<void>(resolve => pending.push(resolve));
    return { scene: new Group() };
  });
  const warm = warmModelLibraries(map, "A", false);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(started.filter(url => url.includes("/props/")).length, 2);
  assert.equal(started.filter(url => url.includes("/facades/")).length, 4);
  warm.dispose();
  assert.equal(warm.claim(), null);
  pending.forEach(resolve => resolve());
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(loader.mock.callCount(), 6);
});

test("failed speculative pack retries once while the successful library is reused", async t => {
  serveMap(t);
  const mapAssets = await loadMap(runtimeParams.mapId);
  const load = PropModelLibrary.load;
  let props = 0;
  let facades = 0;
  t.mock.method(PropModelLibrary, "load", async (url: string, options?: PropModelLoadOptions) => {
    if (url === FACADE_MANIFEST_URL && ++facades === 1) throw new Error("transient network failure");
    if (url === PROP_MANIFEST_URL) props++;
    return load(url, options);
  });
  t.mock.method(GLTFLoader.prototype, "loadAsync", async () => ({ scene: new Group() }));
  const models = warmModelLibraries(mapAssets, "A", true);
  const loaded = await loadRuntimeMaterials({
    ...defaults, mobile: true, mapAssets, qaAssetPlan: null, qaAssetTracker: null,
    warmupAssets: { models },
  });
  assert.equal(props, 1);
  assert.equal(facades, 2);
  assert.ok(loaded.propModels && loaded.facadeModels);
});

for (const missing of [PROP_MANIFEST_URL, FACADE_MANIFEST_URL]) {
  test(`cancelling a retry of ${missing} releases the other claimed library once`, async t => {
    serveMap(t);
    const mapAssets = await loadMap(runtimeParams.mapId);
    const retained = await PropModelLibrary.load(PROP_MANIFEST_URL, { modelIds: new Set() });
    const released = t.mock.method(retained, "dispose");
    const controller = new AbortController();
    let attempts = 0;
    t.mock.method(PropModelLibrary, "load", async (url: string) => {
      if (url !== missing) return retained;
      if (++attempts === 1) throw new Error("transient network failure");
      controller.abort();
      throw controller.signal.reason;
    });
    const models = warmModelLibraries(mapAssets, "A", true);
    await assert.rejects(loadRuntimeMaterials({
      ...defaults, mobile: true, mapAssets, qaAssetPlan: null, qaAssetTracker: null,
      warmupAssets: { models }, signal: controller.signal,
    }), { name: "AbortError" });
    models.dispose();
    assert.equal(attempts, 2);
    assert.equal(released.mock.callCount(), 1);
  });
}

test("changing modes mid-decode immediately cancels handoff and a fresh load succeeds", async t => {
  serveMap(t);
  const mapAssets = await loadMap(runtimeParams.mapId);
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const loader = t.mock.method(GLTFLoader.prototype, "loadAsync", async () => {
    await gate;
    return { scene: new Group() };
  });
  const controller = new AbortController();
  const discarded = warmModelLibraries(mapAssets, "A", false).claim(controller.signal)!;
  await new Promise(resolve => setImmediate(resolve));
  controller.abort();
  await assert.rejects(discarded, { name: "AbortError" });
  release();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(loader.mock.callCount(), 6);
  const next = await warmModelLibraries(mapAssets, "A", false).claim();
  assert.equal(next?.facades?.getModelCount(), facadeModelIds(mapAssets).size);
  assert.equal(next?.props?.getModelCount(), plannedPropModelIds(mapAssets, true).length);
});
