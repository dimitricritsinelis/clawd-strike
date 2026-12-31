import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { gunzipSync } from "node:zlib";
import { createHash } from "node:crypto";
import sharp from "sharp";
import { assertSameAccessors, parseGlb, sharedTextureName, writeGlb } from "../../../scripts/assets/lib/glbTextures.mjs";
import { packScene, smallerLosslessWebp } from "./sceneDelivery.mjs";
import { FLOOR_MANIFEST_URL, MARKET_AMBIENCE_URL, PROP_MANIFEST_URL } from "../src/runtime/assetManifests.ts";
import { sceneAssets } from "../src/runtime/sceneAssets.ts";
import { loadMarketAmbience } from "../src/runtime/render/sceneDelivery.ts";

test("the compressed crowd loop restores every WAV byte and retries the source on corruption", async t => {
  const dir = await mkdtemp(join(tmpdir(), "market-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const wav = await readFile(new URL("../public" + MARKET_AMBIENCE_URL, import.meta.url));
  await mkdir(join(dir, dirname(MARKET_AMBIENCE_URL)), { recursive: true });
  await writeFile(join(dir, MARKET_AMBIENCE_URL), wav);
  await mkdir(join(dir, "textures"));
  await writeFile(join(dir, "empty.json"), '{"materials":[],"models":[]}');
  const output = new Map();
  const paths = { walls: "empty.json", floors: "empty.json", props: "empty.json", facades: "empty.json", market: MARKET_AMBIENCE_URL };
  const urls = await packScene(dir, join(dir, "cache"), paths, (url, bytes) => output.set(url, bytes));
  const compressed = output.get(urls[MARKET_AMBIENCE_URL]);
  assert.ok(compressed.length < wav.length);
  globalThis.location = new URL("https://test.local/");
  Object.assign(sceneAssets, urls);
  t.after(() => {
    delete globalThis.location;
    delete sceneAssets[MARKET_AMBIENCE_URL];
  });
  let fail = false;
  const request = t.mock.method(globalThis, "fetch", async url => new Response(
    url === MARKET_AMBIENCE_URL ? wav : fail ? new Uint8Array(3) : compressed,
  ));
  assert.deepEqual(Buffer.from(await loadMarketAmbience()), wav);
  assert.equal(request.mock.callCount(), 1);
  fail = true;
  assert.deepEqual(Buffer.from(await loadMarketAmbience()), wav);
  assert.equal(request.mock.callCount(), 3);
  assert.equal(request.mock.calls.at(-1).arguments[0], MARKET_AMBIENCE_URL);
});

test("a lossless encoder must preserve RGB hidden by fully transparent pixels", async () => {
  const transparent = await sharp({
    create: { width: 128, height: 128, channels: 4, background: { r: 246, g: 193, b: 70, alpha: 0 } },
  }).png().toBuffer();
  assert.equal(await smallerLosslessWebp(transparent), null);
});

test("packed desktop GLBs share textures without changing geometry or source assets", async t => {
  const dir = await mkdtemp(join(tmpdir(), "scene-delivery-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const save = async (url, data) => {
    const path = join(dir, url);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, Buffer.isBuffer(data) ? data : JSON.stringify(data));
  };
  const read = url => readFile(join(dir, url));
  const paths = {
    walls: "/walls/materials.json", floors: "/floors/materials.json",
    facades: "/facades/models.json", props: "/props/models.json",
    characters: ["/character.glb"],
  };
  const png = await sharp({ create: { width: 256, height: 256, channels: 3, background: "#c08c45" } }).png().toBuffer();
  const name = sharedTextureName(png, "image/png");
  const canonical = "/facades/textures/" + name;
  await save(canonical, png);
  const jpeg = await sharp(png).jpeg().toBuffer();
  const jpgName = sharedTextureName(jpeg, "image/jpeg");
  const sharedJpg = "/facades/textures/" + jpgName;
  await save(sharedJpg, jpeg);
  const facade = writeGlb({
    images: [{ uri: "../textures/" + name }, { uri: "../textures/" + jpgName }],
    scenes: [{ nodes: [0] }], nodes: [{ children: [1] }, { mesh: 0 }, { mesh: 1 }],
    meshes: [{ primitives: [{ material: 0 }] }, { primitives: [{ material: 1 }] }],
    textures: [{ source: 1 }, { source: 0 }],
    materials: [{ pbrMetallicRoughness: { baseColorTexture: { index: 0 } } }, { normalTexture: { index: 1 } }],
  });
  await save("/facades/building/house.glb", facade);
  await save(paths.facades, { models: [{ url: "building/house.glb" }] });

  const vertices = Buffer.from(new Float32Array([2, 3, 5]).buffer);
  const embedded = writeGlb({
    buffers: [{ byteLength: vertices.length + png.length }],
    bufferViews: [{ buffer: 0, byteLength: vertices.length }, { buffer: 0, byteOffset: vertices.length, byteLength: png.length }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 1, type: "VEC3" }],
    images: [{ bufferView: 1, mimeType: "image/png" }],
  }, Buffer.concat([vertices, png]));
  await save("/character.glb", embedded);
  await save("/props/gate.glb", embedded);
  await save("/props/pot.gltf", {
    images: [{ uri: "pot.png" }], buffers: [{ uri: "pot.bin", byteLength: vertices.length }],
  });
  await save("/props/pot.bin", vertices);
  await save("/props/pot.png", png);
  await save(paths.props, { models: [{ url: "gate.glb" }, { url: "pot.gltf" }] });
  await save("/walls/stone.jpg", jpeg);
  await save(paths.walls, { materials: [{ textures: { "1k": { albedo: "./stone.jpg" } } }] });
  await save(paths.floors, { materials: [] });
  const published = new Map();
  const dependencies = new Map();
  const build = () => packScene(dir, join(dir, "cache"), paths, (url, bytes) => {
    if (url.endsWith(".bin")) assert.equal(bytes[9], 3, "gzip OS marker matches the Linux release");
    const hash = createHash("sha256").update(bytes).digest("hex").slice(0, 32);
    assert.equal(url.split("/").at(-1).split(".")[0], hash);
    published.set(url, bytes);
  }, (model, images) => dependencies.set(model, images));
  const urls = await build();
  assert.deepEqual([...dependencies], [[urls["/facades/building/house.glb"], [sharedJpg]]],
    "only referenced materials of packed scenery may start image requests");
  assert.deepEqual(await build(), urls, "a cached rebuild retains identical content addresses");

  const props = JSON.parse(await read(paths.props));
  const desktop = urls[canonical];
  const webp = published.get(desktop);
  assert.equal(desktop, "/build/bazaar/" + sharedTextureName(webp, "image/webp"));
  assert.equal(urls["/props/pot.png"], desktop);
  assert.deepEqual(await sharp(png).raw().toBuffer(), await sharp(webp).raw().toBuffer());
  assert.equal(urls["/walls/stone.jpg"], urls[sharedJpg]);
  assert.equal(JSON.parse(await read(paths.walls)).materials[0].textures["1k"].albedo, "./stone.jpg");
  assert.equal(props.models[0].url, "gate.glb");
  assert.deepEqual(await read("/props/gate.glb"), embedded);
  assert.deepEqual(await read("/facades/building/house.glb"), facade);
  const unpack = source => gunzipSync(published.get(urls[source]));
  assert.deepEqual(unpack("/character.glb"), embedded);
  const pot = parseGlb(unpack("/props/pot.gltf"));
  assert.deepEqual(pot.bin, vertices);
  assert.equal(pot.json.buffers[0].uri, undefined);
  assert.equal(pot.json.images[0].uri, "/props/pot.png");
  const packedGate = unpack("/props/gate.glb");
  assertSameAccessors(embedded, packedGate);
  assert.ok(packedGate.length < embedded.length);
  for (const path of ["/props/gate.glb", "/facades/building/house.glb"]) {
    assert.match(urls[path], /^\/build\/bazaar\/[a-f0-9]{32}\.bin$/);
    const { json } = parseGlb(unpack(path));
    assert.equal(json.images[0].uri, canonical);
  }

  await save("/props/pot.bin", Buffer.from([1, 2, 3]));
  await assert.rejects(build(), /Invalid buffer length in .*pot.gltf/);
});

test("desktop color stays sharp and independent data channels are never chroma subsampled", async t => {
  const dir = await mkdtemp(join(tmpdir(), "scene-pbr-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const paths = {
    walls: "/walls.json", floors: "/floors.json", facades: "/facades.json", props: "/props.json",
  };
  await mkdir(join(dir, "textures"));
  const urls = { albedo: "color.png", normal: "normal.png", arm: "arm.png" };
  await writeFile(join(dir, paths.walls), JSON.stringify({ materials: [{ textures: { "2k": urls } }] }));
  await writeFile(join(dir, paths.floors), '{"materials":[]}');
  for (const file of [paths.facades, paths.props]) await writeFile(join(dir, file), '{"models":[]}');
  // A long, thin map catches both aspect ratio errors and accidental upscaling.
  const raw = Buffer.alloc(2048 * 128 * 3);
  for (let i = 0; i < raw.length; i++) raw[i] = (i * 101 + (i >> 7)) % 256;
  const png = await sharp(raw, { raw: { width: 2048, height: 128, channels: 3 } }).png({ compressionLevel: 0 }).toBuffer();
  for (const filename of Object.values(urls)) await writeFile(join(dir, filename), png);
  const emitted = new Map();
  const map = await packScene(dir, join(dir, "cache"), paths, (url, bytes) => emitted.set(url, bytes));
  const metadata = path => sharp(emitted.get(map[path])).metadata();
  const albedo = await metadata("/color.png");
  assert.deepEqual([albedo.format, albedo.width, albedo.height], ["webp", 2048, 128]);
  for (const [url, width] of [["/normal.png", 1536], ["/arm.png", 1024]]) {
    const meta = await metadata(url);
    assert.deepEqual([meta.format, meta.chromaSubsampling, meta.width, meta.height], ["jpeg", "4:4:4", width, width / 16]);
    assert.equal(meta.isProgressive, true);
    const sequential = await sharp(png).resize(width).jpeg({ quality: 85, chromaSubsampling: "4:4:4" }).toBuffer();
    const pixels = bytes => sharp(bytes).raw().toBuffer();
    assert.deepEqual(await pixels(emitted.get(map[url])), await pixels(sequential));
  }
});

test("installed stone, sand and crate textures stay inside the AVIF detail and transfer budgets", async t => {
  const dir = await mkdtemp(join(tmpdir(), "scene-stone-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(join(dir, "textures"));
  await writeFile(join(dir, "empty.json"), '{"materials":[],"models":[]}');
  const pack = new URL("../public" + FLOOR_MANIFEST_URL, import.meta.url);
  const props = new URL("../public" + PROP_MANIFEST_URL, import.meta.url);
  const maps = {
    albedo: "medieval_blocks_05/medieval_blocks_05_diff_1k.jpg",
    normal: "sand_drift_01/sand_drift_01_nor_gl_1k.jpg",
    arm: "wooden_crate_01/textures/wooden_crate_01_arm_1k.jpg",
  };
  await writeFile(join(dir, "floor.json"), JSON.stringify({ materials: [{ textures: { "1k": maps } }] }));
  for (const [role, path] of Object.entries(maps)) {
    await mkdir(join(dir, dirname(path)), { recursive: true });
    await writeFile(join(dir, path), await readFile(new URL(path, role === "arm" ? props : pack)));
  }
  const published = new Map();
  const urls = await packScene(dir, join(dir, "cache"), {
    floors: "/floor.json", walls: "/empty.json", props: "/empty.json", facades: "/empty.json",
  }, (url, bytes) => published.set(url, bytes));
  let total = 0;
  for (const [role, path] of Object.entries(maps)) {
    const url = urls["/" + path];
    assert.match(url, /\.avif$/);
    const encoded = published.get(url);
    if (role === "arm") assert.ok(encoded.length < 115_000);
    else total += encoded.length;
    const original = await sharp(join(dir, path)).raw().toBuffer();
    const decoded = await sharp(encoded).raw().toBuffer();
    assert.equal(decoded.length, original.length, "the high frequency detail must stay at full resolution");
    let peak = 0, squared = 0;
    for (let i = 0; i < decoded.length; i++) {
      const error = decoded[i] - original[i];
      peak = Math.max(peak, Math.abs(error));
      squared += error * error;
    }
    assert.ok(peak <= (role === "albedo" ? 48 : 56));
    const psnr = 10 * Math.log10(255 ** 2 * original.length / squared);
    assert.ok(psnr >= { albedo: 36, normal: 30, arm: 38.8 }[role], `${role} at ${psnr} dB`);
    if (role !== "albedo") {
      const config = encoded.indexOf("av1C");
      assert.ok(config > 0);
      assert.equal(encoded[config + 6] & 0x0c, 0, "data channels require AV1 chroma subsampling X and Y both off");
    }
  }
  // The floor inputs alone grew from 483 KB to 818 KB under automatic tuning.
  assert.ok(total < 500_000, `Unexpected fallback or encoder growth (${total} bytes)`);
});

test("desktop surface packing checks detail, outliers and independent channels before changing delivery", async t => {
  const dir = await mkdtemp(join(tmpdir(), "scene-detail-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const paths = {
    walls: "/walls.json", floors: "/floors.json", facades: "/facades.json", props: "/props.json",
  };
  await mkdir(join(dir, "textures"));
  for (const file of [paths.facades, paths.props]) await writeFile(join(dir, file), '{"models":[]}');
  await writeFile(join(dir, paths.floors), '{"materials":[]}');
  const materials = [
    { textures: { "1k": { albedo: "soft.png", normal: "relief.png", arm: "surface.png" } } },
    { textures: { "1k": { albedo: "edge.png", arm: "cutout.png" } } },
  ];
  await writeFile(join(dir, paths.walls), JSON.stringify({ materials }));
  const width = 1024, height = 512;
  const pixels = Buffer.alloc(width * height * 3);
  const input = () => sharp(pixels, { raw: { width, height, channels: 3 } });
  const save = name => input().png({ compressionLevel: 0 }).toFile(join(dir, name));
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = (y * width + x) * 3;
    pixels[i] = 128 + Math.round(22 * Math.sin(y / 54) + 11 * Math.sin(x / 57));
    pixels[i + 1] = 128 + Math.round(14 * Math.cos(x / 73));
    pixels[i + 2] = 245;
  }
  await save("soft.png");
  pixels.set([255, 0, 0], 303);
  await save("edge.png");
  await input().ensureAlpha(0.5).png().toFile(join(dir, "cutout.png"));
  // Alternating red and green values would collapse under 4:2:0 sampling.
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = (y * width + x) * 3;
    pixels[i] = x % 2 ? 100 : 156;
    pixels[i + 1] = y % 2 ? 100 : 156;
    pixels[i + 2] = 241;
  }
  await save("relief.png");
  await save("surface.png");
  const emitted = new Map();
  const build = (cache = "cache") => packScene(dir, join(dir, cache), paths, (url, bytes) => emitted.set(url, bytes));
  const previousThreads = sharp.concurrency();
  t.after(() => sharp.concurrency(previousThreads));
  sharp.concurrency(4);
  const urls = await build();
  assert.equal(sharp.concurrency(), 4);
  assert.deepEqual(await build(), urls);
  sharp.concurrency(2);
  assert.deepEqual(await build("clean-cache"), urls, "a different host CPU count must not change content hashes");
  assert.equal(sharp.concurrency(), 2);
  const packed = name => sharp(emitted.get(urls["/" + name]));
  const soft = await packed("soft.png").metadata();
  assert.deepEqual([soft.width, soft.height], [512, 256]);
  const edge = await packed("edge.png").metadata();
  assert.deepEqual([edge.width, edge.height], [width, height]);
  assert.deepEqual(await packed("cutout.png").raw().toBuffer(), await sharp(join(dir, "cutout.png")).raw().toBuffer());
  assert.equal(urls["/relief.png"], urls["/surface.png"]);
  assert.match(urls["/relief.png"], /^\/build\/bazaar\/[\da-f]{32}\.avif$/);
  assert.equal(emitted.get(urls["/relief.png"]).toString("ascii", 4, 12), "ftypavif");
  assert.equal((await packed("relief.png").metadata()).compression, "av1");
  const { data, info } = await packed("relief.png").raw().toBuffer({ resolveWithObject: true });
  assert.deepEqual([info.width, info.height, info.channels], [width, height, 3]);
  assert.ok(data.every((value, i) => Math.abs(value - pixels[i]) < 20));

  await writeFile(join(dir, paths.walls), JSON.stringify({
    materials: [{ textures: { "1k": { normal: "missing.png" } } }],
  }));
  await assert.rejects(build(), { code: "ENOENT" });
  assert.equal(sharp.concurrency(), 2, "restore the caller's worker settings on errors");
});

test("mobile delivery shares exact duplicates and gates only opaque color against the legacy pixels", async t => {
  const dir = await mkdtemp(join(tmpdir(), "scene-mobile-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const paths = {
    walls: "/walls.json", floors: "/floors.json", facades: "/facades.json", props: "/props.json",
    mobile: { folder: "/textures/mobile-v1/", size: 128 },
  };
  await mkdir(join(dir, "textures"));
  for (const url of [paths.walls, paths.floors]) await writeFile(join(dir, url), '{"materials":[]}');
  await writeFile(join(dir, paths.props), '{"models":[]}');
  await writeFile(join(dir, paths.facades), '{"models":[{"url":"house.glb"}]}');

  const pixels = Buffer.alloc(128 * 64 * 3);
  let seed = 11;
  for (let i = 0; i < pixels.length; i += 3) {
    seed = (seed * 16807) % 2147483647;
    const gray = Math.round(112 + 42 * Math.sin(i / 1900) + 32 * Math.cos(i / 145) + seed % 4);
    pixels.fill(gray, i, i + 3);
  }
  const input = () => sharp(pixels, { raw: { width: 128, height: 64, channels: 3 } });
  const maps = [
    await input().png().toBuffer(), await input().png({ compressionLevel: 0 }).toBuffer(),
    await input().png({ compressionLevel: 2 }).toBuffer(), await input().ensureAlpha(0.5).png().toBuffer(),
    await input().png({ compressionLevel: 4 }).toBuffer(),
  ];
  // One high-contrast seam is enough to reject a candidate, even if the rest is accurate.
  pixels.set([255, 0, 0], 123);
  maps.push(await input().png().toBuffer());
  const names = maps.map(png => sharedTextureName(png, "image/png"));
  assert.equal(new Set(names).size, maps.length);
  for (const [index, png] of maps.entries()) await writeFile(join(dir, "textures", names[index]), png);
  const materials = maps.map((_, index) => ({
    pbrMetallicRoughness: { baseColorTexture: { index } },
  }));
  materials[1] = { normalTexture: { index: 1 } };
  materials[2].occlusionTexture = { index: 2 };
  materials[4].alphaMode = "MASK";
  await writeFile(join(dir, "house.glb"), writeGlb({
    images: names.map(name => ({ uri: "textures/" + name })),
    textures: names.map((_, source) => ({ source })), materials,
  }));
  const emitted = new Map();
  const build = () => packScene(dir, join(dir, "cache"), paths, (url, bytes) => emitted.set(url, bytes));
  const urls = await build();
  assert.deepEqual(await build(), urls);
  const legacy = names.map(name => paths.mobile.folder + name + ".webp");
  const selected = legacy.map(url => urls[url] ?? url);
  const catalog = JSON.parse(emitted.get("/mobile-textures.json"));
  assert.equal(catalog.textures.length, maps.length);
  for (const [index, png] of maps.entries()) {
    const original = await sharp(png).resize(128, 128, { fit: "inside", withoutEnlargement: true })
      .webp({ lossless: true, effort: 2 }).toBuffer();
    assert.deepEqual(emitted.get(legacy[index]), original);
    if (index !== 0) assert.deepEqual(emitted.get(selected[index]), original);
  }
  assert.equal(selected[1], selected[2]);
  assert.equal(selected[1], selected[4]);
  assert.match(selected[0], /^\/build\/bazaar\/.+\.webp$/);
  const result = emitted.get(selected[0]);
  assert.ok(result.length < emitted.get(legacy[0]).length);
  const before = await sharp(maps[0]).raw().toBuffer();
  const after = await sharp(result).raw().toBuffer();
  assert.equal(before.length, after.length);
  const error = before.map((v, i) => Math.abs(v - after[i]));
  assert.ok(error.every(value => value <= 12));
  assert.ok(10 * Math.log10(255 ** 2 * error.length / error.reduce((sum, v) => sum + v ** 2, 0)) >= 45);
});
