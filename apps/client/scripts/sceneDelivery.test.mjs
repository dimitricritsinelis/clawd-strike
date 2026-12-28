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
    textures: [{ source: 1 }], materials: [{ pbrMetallicRoughness: { baseColorTexture: { index: 0 } } }],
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
  const build = () => packScene(dir, join(dir, "cache"), paths, (url, bytes) => {
    if (url.endsWith(".bin")) assert.equal(bytes[9], 3, "gzip OS marker matches the Linux release");
    const hash = createHash("sha256").update(bytes).digest("hex").slice(0, 32);
    assert.equal(url.split("/").at(-1).split(".")[0], hash);
    published.set(url, bytes);
  });
  const urls = await build();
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
  }
});
