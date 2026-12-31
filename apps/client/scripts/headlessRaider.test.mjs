import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { gunzipSync } from "node:zlib";
import { assertSameAccessors, parseGlb } from "../../../scripts/assets/lib/glbTextures.mjs";
import { RAIDER_MODEL_URL } from "../src/runtime/assetManifests.ts";
import { restoreSceneModel } from "../src/runtime/render/restoreSceneModel.ts";
import { createSharedTextureLoadingManager } from "../src/runtime/render/models/sharedGltfTextures.ts";
import { packScene } from "./sceneDelivery.mjs";

test("only the windowless Raider skips image payloads and the entire rig and material layout survive", async t => {
  const dir = await mkdtemp(join(tmpdir(), "raider-delivery-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const source = await readFile(new URL("../public" + RAIDER_MODEL_URL, import.meta.url));
  await mkdir(join(dir, dirname(RAIDER_MODEL_URL)), { recursive: true });
  await writeFile(join(dir, RAIDER_MODEL_URL), source);
  await mkdir(join(dir, "textures"));
  await writeFile(join(dir, "empty.json"), '{"materials":[],"models":[]}');
  const emitted = new Map();
  const entries = await packScene(dir, join(dir, "cache"), {
    walls: "empty.json", floors: "empty.json", props: "empty.json", facades: "empty.json",
    characters: [RAIDER_MODEL_URL], headlessCharacter: RAIDER_MODEL_URL,
  }, (url, bytes) => emitted.set(url, bytes));
  const unpack = path => Buffer.from(restoreSceneModel(Uint8Array.from(gunzipSync(emitted.get(entries[path]))).buffer));
  assert.ok(unpack(RAIDER_MODEL_URL).equals(source));
  const rig = unpack(RAIDER_MODEL_URL + ".rig");
  assert.ok(rig.length < source.length / 2);
  assertSameAccessors(source, rig);
  const full = parseGlb(source).json, compact = parseGlb(rig).json;
  for (const key of ["animations", "skins", "meshes", "nodes", "materials", "textures", "samplers", "scenes"]) {
    assert.deepEqual(compact[key], full[key], key);
  }
  const manager = createSharedTextureLoadingManager(true);
  assert.equal(compact.images.length, full.images.length);
  for (const image of compact.images) {
    assert.equal(image.bufferView, undefined);
    const loader = manager.getHandler(image.uri);
    assert.ok(loader, "all image slots must be handled locally");
    let blank;
    loader.load(image.uri, texture => { blank = texture; });
    assert.ok(blank?.isTexture && !blank.image);
  }
});
