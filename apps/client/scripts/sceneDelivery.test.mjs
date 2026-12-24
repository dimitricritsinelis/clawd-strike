import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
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
  };
  const png = await sharp({ create: { width: 256, height: 256, channels: 3, background: "#c08c45" } }).png().toBuffer();
  const name = sharedTextureName(png, "image/png");
  const canonical = "/facades/textures/" + name;
  await save(canonical, png);
  const facade = writeGlb({ images: [{ uri: "../textures/" + name }] });
  await save("/facades/building/house.glb", facade);
  await save(paths.facades, { models: [{ url: "building/house.glb" }] });

  const vertices = Buffer.from(new Float32Array([2, 3, 5]).buffer);
  const embedded = writeGlb({
    buffers: [{ byteLength: vertices.length + png.length }],
    bufferViews: [{ buffer: 0, byteLength: vertices.length }, { buffer: 0, byteOffset: vertices.length, byteLength: png.length }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 1, type: "VEC3" }],
    images: [{ bufferView: 1, mimeType: "image/png" }],
  }, Buffer.concat([vertices, png]));
  await save("/props/gate.glb", embedded);
  await save("/props/pot.gltf", { images: [{ uri: "pot.png" }] });
  await save("/props/pot.png", png);
  await save(paths.props, { models: [{ url: "gate.glb" }, { url: "pot.gltf" }] });
  const jpeg = await sharp(png).jpeg().toBuffer();
  const sharedJpg = "/facades/textures/" + sharedTextureName(jpeg, "image/jpeg");
  await save(sharedJpg, jpeg);
  await save("/walls/stone.jpg", jpeg);
  await save(paths.walls, { materials: [{ textures: { "1k": { albedo: "./stone.jpg" } } }] });
  await save(paths.floors, { materials: [] });
  await packScene(dir, join(dir, "cache"), paths);

  const props = JSON.parse(await read(paths.props));
  const facades = JSON.parse(await read(paths.facades));
  const desktop = facades.desktopImages[canonical];
  const webp = await read(desktop);
  assert.equal(desktop, "/build/bazaar/" + sharedTextureName(webp, "image/webp"));
  assert.equal(props.desktopImages["/props/pot.png"], desktop);
  assert.deepEqual(await sharp(png).raw().toBuffer(), await sharp(webp).raw().toBuffer());
  assert.equal(JSON.parse(await read(paths.walls)).materials[0].textures["1k"].albedo, sharedJpg);
  assert.equal(props.models[0].url, "gate.glb");
  assert.deepEqual(await read("/props/gate.glb"), embedded);
  assert.deepEqual(await read("/facades/building/house.glb"), facade);
  const packedGate = await read(props.models[0].desktopUrl);
  assertSameAccessors(embedded, packedGate);
  assert.ok(packedGate.length < embedded.length);
  for (const model of [props.models[0], facades.models[0]]) {
    assert.match(model.desktopUrl, /^\/build\/bazaar\/[a-f0-9]{32}\.glb$/);
    const { json } = parseGlb(await read(model.desktopUrl));
    assert.equal(json.images[0].uri, canonical);
  }
});
