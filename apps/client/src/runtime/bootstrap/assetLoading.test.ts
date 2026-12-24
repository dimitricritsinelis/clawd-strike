import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { type TestContext } from "node:test";
import { Group } from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { FACADE_MANIFEST_URL, PROP_MANIFEST_URL } from "../assetManifests";
import { resetMobileDetectionCacheForTest } from "../input/MobileDetect";
import { loadMap } from "../map/spec/loadMap";
import { createQaAssetPlan, plannedPropModelIds, QaAssetReadinessTracker } from "../qa/assetReadiness";
import { FloorMaterialLibrary } from "../render/materials/FloorMaterialLibrary";
import { WallMaterialLibrary } from "../render/materials/WallMaterialLibrary";
import { PropModelLibrary, type PropModelLoadOptions } from "../render/models/PropModelLibrary";
import { parseRuntimeUrlParams } from "../utils/UrlParams";
import { disposeWarmupAssets, warmupRuntimeAssets } from "../warmup";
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
function serveMap(t: TestContext) {
  Object.assign(globalThis, { window: { location, ontouchstart: null } });
  t.after(() => { Reflect.deleteProperty(globalThis, "window"); });
  t.mock.method(globalThis, "fetch", async (url: string) => {
    const path = new URL(url, location).pathname;
    return new Response(readFileSync(new URL(`../../../public${path}`, import.meta.url)));
  });
}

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
    const { mapAssets } = warmupAssets;
    assert.ok(mapAssets);
    assert.deepEqual(models.mock.calls.map(c => c.arguments[0]), [PROP_MANIFEST_URL, FACADE_MANIFEST_URL]);
    assert.deepEqual(models.mock.calls[0]!.arguments[1]?.modelIds, new Set(plannedPropModelIds(mapAssets, !mobile)));
    assert.deepEqual(models.mock.calls[1]!.arguments[1]?.modelIds, facadeModelIds(mapAssets));
    const plan = createQaAssetPlan(mapAssets, "qa");
    function checkPreloads() {
      const expected = (ids: readonly string[]) => mobile ? [] : [[runtimeParams.floorQuality, new Set(ids)]];
      assert.deepEqual(floors.mock.calls.map(({ arguments: [tier, options] }) => [tier, options?.materialIds]),
        expected(plan.floorMaterialIds));
      assert.deepEqual(walls.mock.calls.map(({ arguments: [tier, options] }) => [tier, options?.materialIds]),
        expected(plan.wallMaterialIds));
    }
    checkPreloads();
    const warm = await loadRuntimeMaterials({ ...defaults, warmupAssets, mobile, mapAssets, qaAssetPlan: null, qaAssetTracker: null });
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
  });
}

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
  assert.ok(requested.mapAssets && requested.floorMaterials && requested.wallMaterials);
  assert.equal(models.mock.callCount(), 2);
  disposeWarmupAssets(requested);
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
    warmupAssets: { models, mapAssets, floorMaterials: null, wallMaterials: null, enemyVisualsReady: false, viewModel: null, timedOut: true },
  });
  assert.equal(props, 1);
  assert.equal(facades, 2);
  assert.ok(loaded.propModels && loaded.facadeModels);
});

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
