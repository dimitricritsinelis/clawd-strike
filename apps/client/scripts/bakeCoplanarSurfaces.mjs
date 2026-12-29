// Run in an isolated Node process. Use the runtime model loaders, materials
// and placement rules, serving only installed files and skipping image decode.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { gzipAsset } from "./lib/gzipAsset.mjs";
import { Texture, TextureLoader } from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { loadRuntimeMaterials } from "../src/runtime/bootstrap/assetLoading.ts";
import { buildProps } from "../src/runtime/map/props/buildProps.ts";
import { loadMap } from "../src/runtime/map/spec/loadMap.ts";
import { buildBlockout } from "../src/runtime/map/world/buildBlockout.ts";
import { resolveCoplanarSurfacesSteps } from "../src/runtime/map/world/resolveCoplanarSurfaces.ts";
import { buildNow } from "../src/runtime/map/world/sceneBuild.ts";
import { resolveRuntimeSeed } from "../src/runtime/utils/Rng.ts";
import { parseRuntimeUrlParams } from "../src/runtime/utils/UrlParams.ts";

const [, , publicDir, profile] = process.argv;
const mobile = profile === "mobile";
const origin = "http://map.test/";
const local = url => readFile(join(publicDir, new URL(url, origin).pathname));
Object.assign(globalThis, {
  ProgressEvent: Event,
  window: { location: { href: origin } },
  fetch: async input => new Response(await local(input instanceof Request ? input.url : input)),
});
TextureLoader.prototype.loadAsync = async () => new Texture();
const loader = new GLTFLoader().register(() => ({ name: "HeadlessTextures", loadTexture: async () => new Texture() }));
GLTFLoader.prototype.loadAsync = async url => loader.parseAsync(Uint8Array.from(await local(url)).buffer, new URL(".", url).href);

const runtimeParams = parseRuntimeUrlParams("");
const { mapId, seed: seedOverride } = runtimeParams;
const floorQuality = mobile ? "1k" : runtimeParams.floorQuality;
const mapAssets = await loadMap(mapId);
const { blockout, anchors } = mapAssets;
const {
  propModels, facadeModels, floorMaterials, wallMaterials, resolvedFloorMode: floorMode, resolvedWallMode: wallMode,
} = await loadRuntimeMaterials({
  runtimeParams, mobile, warmupAssets: null, mapAssets, qaAssetPlan: null, qaAssetTracker: null,
  effectiveFloorQuality: floorQuality, appendWarning(message) { throw new Error(message); },
});
const roots = [
  buildBlockout(blockout, {
    seed: resolveRuntimeSeed(mapId, seedOverride), floorMode, wallMode, floorQuality,
    floorMaterials, wallMaterials, facadeModels, anchors,
  }).root,
  buildProps({ mapId, blockout, anchors, propModels, seedOverride, desktopFinishes: !mobile }).root,
];

// Start both paths from identical geometry. Changes to clipping, shadow
// proxies or instance extraction must produce identical buffers on replay.
const replay = roots.map(root => root.clone(true));
let plan;
const full = buildNow(resolveCoplanarSurfacesSteps(roots, undefined, data => { plan = data; }));
const cached = buildNow(resolveCoplanarSurfacesSteps(replay, plan));
assert.ok(full.conflicts > 0 && full.unresolvedConflicts === 0);
assert.equal(cached.trianglesScanned, 0);
assert.equal(cached.meshesRewritten, full.meshesRewritten);
function compare(a, b) {
  assert.equal(a.name, b.name);
  assert.equal(a.children.length, b.children.length);
  if (a.isMesh) {
    assert.deepEqual(a.instanceMatrix?.array, b.instanceMatrix?.array);
    assert.deepEqual(a.instanceColor?.array, b.instanceColor?.array);
    assert.deepEqual(a.geometry.groups, b.geometry.groups);
    assert.deepEqual(a.geometry.index?.array, b.geometry.index?.array);
    assert.deepEqual(Object.keys(a.geometry.attributes), Object.keys(b.geometry.attributes));
    for (const name of Object.keys(a.geometry.attributes)) {
      assert.deepEqual(a.geometry.attributes[name].array, b.geometry.attributes[name].array);
    }
  }
  a.children.forEach((child, i) => compare(child, b.children[i]));
}
roots.forEach((root, i) => compare(root, replay[i]));
process.stdout.write(gzipAsset(plan));
