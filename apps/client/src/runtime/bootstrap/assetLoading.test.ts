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
import { PropModelLibrary } from "../render/models/PropModelLibrary";
import { parseRuntimeUrlParams } from "../utils/UrlParams";
import { warmupRuntimeAssets } from "../warmup";
import { loadRuntimeMaterials } from "./assetLoading";

const location = new URL("http://assets.test/?vm=0&floorRes=1k");
const runtimeParams = parseRuntimeUrlParams(location.search);
const defaults = {
  runtimeParams, effectiveFloorQuality: runtimeParams.floorQuality, performanceSafeFallback: false,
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

    const { mapAssets } = await warmupRuntimeAssets();
    assert.ok(mapAssets);
    assert.equal(models.mock.callCount(), 0);
    const plan = createQaAssetPlan(mapAssets, "qa");
    function checkPreloads() {
      const expected = (ids: readonly string[]) => mobile ? [] : [[runtimeParams.floorQuality, new Set(ids)]];
      assert.deepEqual(floors.mock.calls.map(({ arguments: [tier, options] }) => [tier, options?.materialIds]),
        expected(plan.floorMaterialIds));
      assert.deepEqual(walls.mock.calls.map(({ arguments: [tier, options] }) => [tier, options?.materialIds]),
        expected(plan.wallMaterialIds));
    }
    checkPreloads();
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
