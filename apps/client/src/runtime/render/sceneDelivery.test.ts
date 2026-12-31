import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { type TestContext } from "node:test";
import { gzipSync } from "node:zlib";
import { BoxGeometry, Group, ImageBitmapLoader, LoadingManager, Mesh, MeshStandardMaterial,
  RepeatWrapping, RGBAFormat, RGFormat, Texture, TextureLoader } from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { FACADE_TEXTURES, MOBILE_FACADE_TEXTURES } from "../assetManifests";
import { resetMobileDetectionCacheForTest } from "../input/MobileDetect";
import { loadTiledTexture } from "../map/props/families/propsCore";
import { modelImages, sceneAssets, sceneMetadata } from "../sceneAssets";
import { fetchSceneMetadata, loadPropMap, loadSceneModel, loadSurfaceMap, preloadPropMaps, sceneAssetUrl } from "./sceneDelivery";
import { WallMaterialLibrary } from "./materials/WallMaterialLibrary";
import { createSharedTextureLoadingManager, loadGltfTexture, preloadModelImages } from "./models/sharedGltfTextures";
import { PropModelLibrary } from "./models/PropModelLibrary";

const model = "/assets/building.glb";
const image = "/assets/stone.png";
const packed = "/build/bazaar/model.bin";
const webp = "/build/bazaar/stone.webp";

test("tiled prop masks keep the two sampled channels without changing normals, color or typed data", t => {
  assert.equal(loadTiledTexture("/stub.jpg", [1, 1], "arm").format, RGBAFormat);
  Object.assign(globalThis, { document: {} });
  t.after(() => { Reflect.deleteProperty(globalThis, "document"); });
  t.mock.method(TextureLoader.prototype, "load", () => new Texture());
  const arm = loadTiledTexture("/tiled.jpg", [1, 1], "arm");
  const repeated = loadTiledTexture("/tiled.jpg", [4, 4], "arm");
  assert.equal(arm.format, RGFormat);
  assert.equal(repeated.format, RGFormat);
  assert.equal(repeated.source, arm.source);
  assert.equal(loadTiledTexture("/tiled.jpg", [1, 1], "normal").format, RGBAFormat);
  assert.equal(loadTiledTexture("/tiled.jpg", [1, 1], "color").format, RGBAFormat);
});

test("only nonmetallic glTF data maps with exclusively red and green consumers use RG8", async t => {
  Object.assign(globalThis, { window: { location: { href: "https://assets.test/" } } });
  t.after(() => { Reflect.deleteProperty(globalThis, "window"); });
  const narrow = new Texture(), metallic = new Texture(), normal = new Texture();
  const scene = new Group();
  const matte = new MeshStandardMaterial({
    metalness: 0, roughnessMap: narrow, metalnessMap: narrow, aoMap: narrow, normalMap: normal,
  });
  const shared = new MeshStandardMaterial({ metalness: 0, roughnessMap: metallic, aoMap: normal });
  const metal = new MeshStandardMaterial({ metalness: 0.5, metalnessMap: metallic });
  scene.add(new Mesh(new BoxGeometry(), [matte, shared]), new Mesh(new BoxGeometry(), metal));
  t.mock.method(globalThis, "fetch", async () => Response.json({ models: [{ id: "house", url: "house.glb" }] }));
  t.mock.method(GLTFLoader.prototype, "loadAsync", async () => ({ scene }));
  const models = await PropModelLibrary.load("/models.json");
  assert.equal(narrow.format, RGFormat);
  assert.equal(metallic.format, RGBAFormat);
  assert.equal(normal.format, RGBAFormat);
  models.dispose();
});

function installBuild(t: TestContext) {
  const location = new URL("https://assets.test/");
  Object.assign(globalThis, { location });
  Object.assign(sceneAssets, { [model]: packed, [image]: webp });
  t.after(() => {
    Reflect.deleteProperty(globalThis, "location");
    Reflect.deleteProperty(sceneAssets, model);
    Reflect.deleteProperty(sceneAssets, image);
  });
  return location;
}

test("delivery rewrites local build entries only, keeping QA and external URLs intact", t => {
  const location = installBuild(t);
  assert.equal(sceneAssetUrl("https://assets.test/assets/stone.png"), webp);
  for (const original of [image + "?v=2", model + "#other", "https://elsewhere.test" + image, "/missing.png"]) {
    assert.equal(sceneAssetUrl(original), original);
  }
  for (const search of ["?qa=1", "?qaProfile=cell-review"]) {
    location.search = search;
    assert.equal(sceneAssetUrl(model), model);
    assert.equal(sceneAssetUrl(image), image);
  }
});

test("built metadata stays versioned with the game and QA still observes the source requests", async t => {
  const location = installBuild(t);
  const path = "/maps/bazaar-map/map_spec.json";
  Object.assign(sceneMetadata, { [path]: JSON.stringify({ source: "build" }) });
  t.after(() => { Reflect.deleteProperty(sceneMetadata, path); });
  const network = t.mock.method(globalThis, "fetch", async () => Response.json({ source: "network" }));
  for (const url of [path, new URL(path, location).href]) {
    assert.deepEqual(await (await fetchSceneMetadata(url)).json(), { source: "build" });
  }
  await assert.rejects(fetchSceneMetadata(path, AbortSignal.abort()), { name: "AbortError" });
  assert.equal(network.mock.callCount(), 0);
  for (const url of [path + "?v=2", "https://other.test" + path, "/unknown.json"]) {
    assert.deepEqual(await (await fetchSceneMetadata(url)).json(), { source: "network" });
  }
  location.search = "?qa=1";
  assert.deepEqual(await (await fetchSceneMetadata(path)).json(), { source: "network" });
  assert.equal(network.mock.callCount(), 4);
});

test("compressed models parse natively, retry a corrupt stream once and honor cancellation", async t => {
  installBuild(t);
  const manager = new LoadingManager();
  const loader = new GLTFLoader(manager);
  const source = t.mock.method(loader, "loadAsync", async () => ({ scene: { name: "source" } }));
  const end = t.mock.method(manager, "itemEnd");
  const gz = gzipSync(JSON.stringify({ asset: { version: "2.0" }, scenes: [{ name: "packed" }] }));
  const request = t.mock.method(globalThis, "fetch", async () => new Response(gz));
  assert.equal((await loadSceneModel(loader, model)).scene.name, "packed");
  assert.equal(request.mock.calls[0]?.arguments[0], packed);
  assert.equal(source.mock.callCount(), 0);

  request.mock.mockImplementation(async () => new Response("corrupt"));
  assert.equal((await loadSceneModel(loader, model)).scene.name, "source");
  assert.deepEqual(source.mock.calls[0]?.arguments, [model]);

  request.mock.mockImplementation(async () => {
    manager.abort();
    throw new Error("request cancelled");
  });
  await assert.rejects(loadSceneModel(loader, model), { name: "AbortError" });
  assert.equal(source.mock.callCount(), 1);
  assert.equal(end.mock.callCount(), 3);
});

test("only selected models prepare their images during transfer and the parser reuses the decoded source", async t => {
  const location = installBuild(t);
  const catalog = "/assets/models.json";
  const surface = "/assets/active-facade.png";
  const unused = "/assets/unused.glb";
  const unusedPacked = "/build/bazaar/unused.bin";
  Object.assign(globalThis, { window: { location } });
  Object.assign(sceneAssets, { [unused]: unusedPacked });
  Object.assign(sceneMetadata, { [catalog]: JSON.stringify({ models: [
    { id: "house", url: model }, { id: "unused", url: unused },
  ] }) });
  Object.assign(modelImages, { [packed]: [surface], [unusedPacked]: ["/unused.png"] });
  t.after(() => {
    Reflect.deleteProperty(globalThis, "window");
    Reflect.deleteProperty(sceneAssets, unused);
    Reflect.deleteProperty(sceneMetadata, catalog);
    for (const path of [packed, unusedPacked]) Reflect.deleteProperty(modelImages, path);
  });
  const images: string[] = [];
  const decoded = new Texture();
  decoded.image = { width: 16, height: 16 };
  t.mock.method(TextureLoader.prototype, "load", (url: string, ready: (texture: Texture) => void) => {
    images.push(url);
    ready(decoded);
    return decoded;
  });
  location.search = "?qa=1";
  preloadModelImages(model);
  location.search = "";
  preloadModelImages(model + "?revision=1");
  assert.deepEqual(images, []);
  const transfers: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string) => {
    transfers.push(url);
    assert.deepEqual(images, [new URL(surface, location).href]);
    return new Response(gzipSync(JSON.stringify({ asset: { version: "2.0" }, scenes: [{}] })));
  });
  const library = await PropModelLibrary.load(catalog, { modelIds: new Set(["house"]) });
  assert.deepEqual(transfers, [packed]);
  assert.equal((await loadGltfTexture(surface)).image, decoded.image);
  assert.deepEqual(images, [new URL(surface, location).href]);
  library.dispose();
});

test("a headless model keeps the installed facade geometry and sight materials without priming a visible image", async t => {
  const location = installBuild(t);
  const catalog = "/assets/one-facade.json";
  const source = new URL("../../../public/assets/models/environment/bazaar/facades/unit-spawn-b-courtyard/bz04-shared-environment.glb", import.meta.url);
  const bytes = gzipSync(readFileSync(source));
  Object.assign(globalThis, { self: globalThis, window: { location } });
  Object.assign(sceneMetadata, { [catalog]: JSON.stringify({ models: [{ id: "house", url: model }] }) });
  Object.assign(modelImages, { [packed]: ["/assets/one-facade.png"] });
  t.after(() => {
    Reflect.deleteProperty(globalThis, "self");
    Reflect.deleteProperty(globalThis, "window");
    Reflect.deleteProperty(sceneMetadata, catalog);
    Reflect.deleteProperty(modelImages, packed);
  });
  t.mock.method(globalThis, "fetch", async (url: string) => {
    assert.equal(url, packed);
    return new Response(bytes);
  });
  const photos = t.mock.method(TextureLoader.prototype, "load", (_url: string, ready: (texture: Texture) => void) => {
    const texture = new Texture();
    texture.image = { width: 1024, height: 1024 };
    ready(texture);
    return texture;
  });
  async function inspect(headlessAgent: boolean) {
    const library = await PropModelLibrary.load(catalog, { headlessAgent });
    const root = library.instantiate("house");
    root.updateMatrixWorld(true);
    const meshes: unknown[] = [];
    let samplers = 0;
    root.traverse(node => {
      if (!(node instanceof Mesh)) return;
      const materials = Array.isArray(node.material) ? node.material : [node.material];
      meshes.push([node.name, node.visible, node.layers.mask, node.matrixWorld.toArray(),
        node.geometry.index?.array, node.geometry.getAttribute("position").array, node.geometry.groups,
        materials.map(material => {
          assert.ok(material instanceof MeshStandardMaterial);
          const textures = [material.map, material.normalMap, material.aoMap, material.roughnessMap, material.metalnessMap];
          return [material.name, material.side, material.visible, material.opacity, material.transparent, material.alphaTest,
            textures.map(texture => {
              if (!texture) return null;
              samplers++;
              assert.equal(texture.image === null, headlessAgent);
              return [texture.channel, texture.flipY, texture.wrapS, texture.wrapT, texture.colorSpace, texture.format];
            })];
        })]);
    });
    assert.ok(samplers > 0 && meshes.length > 0);
    library.dispose();
    return meshes;
  }
  const hidden = await inspect(true);
  assert.equal(photos.mock.callCount(), 0);
  assert.deepEqual(await inspect(false), hidden);
  assert.ok(photos.mock.callCount() > 0);
  assert.deepEqual(await inspect(true), hidden);
});

test("switching from lobby to agent shares a pending model download but each rig owns its scene", async t => {
  installBuild(t);
  const lobby = new GLTFLoader();
  const agent = new GLTFLoader();
  assert.equal(lobby.manager, agent.manager);
  const gz = gzipSync(JSON.stringify({ asset: { version: "2.0" }, scenes: [{ name: "weapon" }] }));
  const request = t.mock.method(globalThis, "fetch", async () => new Response(gz));
  const [first, second] = await Promise.all([loadSceneModel(lobby, model), loadSceneModel(agent, model)]);
  assert.equal(request.mock.callCount(), 1);
  assert.notEqual(first.scene, second.scene);
  first.scene.name = "disposed";
  assert.equal(second.scene.name, "weapon");

  // Completed downloads belong to the browser cache, not a permanent model cache.
  await loadSceneModel(agent, model);
  assert.equal(request.mock.callCount(), 2);
});

test("an abandoned transfer cannot cancel or replace a new manager's download", async t => {
  installBuild(t);
  const abandoned = new GLTFLoader(new LoadingManager());
  const active = new GLTFLoader(new LoadingManager());
  const gz = gzipSync(JSON.stringify({ asset: { version: "2.0" }, scenes: [{ name: "active" }] }));
  const request = t.mock.method(globalThis, "fetch", async () => new Response(gz));
  const fallback = t.mock.method(abandoned, "loadAsync", async () => assert.fail("cancelled fallback"));
  const stale = loadSceneModel(abandoned, model);
  const live = loadSceneModel(active, model);
  abandoned.manager.abort();
  await assert.rejects(stale, { name: "AbortError" });
  assert.equal((await live).scene.name, "active");
  assert.equal(fallback.mock.callCount(), 0);
  assert.equal(request.mock.calls[1]?.arguments[1]?.signal, active.manager.abortController.signal);
});

test("both asynchronous maps and repeated prop samplers recover from failed derivatives", async t => {
  installBuild(t);
  const loader = new TextureLoader();
  const stone = new Texture();
  const load = t.mock.method(loader, "loadAsync", async (url: string) => {
    if (url === webp) throw new Error("undecodable");
    return stone;
  });
  assert.equal(await loadSurfaceMap(loader, image), stone);
  assert.deepEqual(load.mock.calls.map(call => call.arguments[0]), [webp, image]);

  let fail!: () => void;
  const calls: string[] = [];
  t.mock.method(loader, "load", (url: string, onLoad?: (texture: Texture) => void, _progress?: unknown, onError?: () => void) => {
    calls.push(url);
    if (url === webp) fail = () => onError?.();
    else {
      stone.image = { width: 100, height: 30 };
      onLoad?.(stone);
    }
    return new Texture();
  });
  const prop = loadPropMap(loader, image);
  const repeated = prop.clone();
  fail();
  assert.deepEqual(calls, [webp, image]);
  assert.equal(prop.image, stone.image);
  assert.equal(repeated.image, stone.image);
});

test("upright maps decode once, with a DOM fallback for older browsers and source images for QA", async t => {
  const location = installBuild(t);
  const loader = new TextureLoader();
  const bitmap = { width: 1024, height: 1024 };
  Object.assign(globalThis, { createImageBitmap: async () => bitmap });
  t.after(() => { Reflect.deleteProperty(globalThis, "createImageBitmap"); });
  const decode = t.mock.method(ImageBitmapLoader.prototype, "loadAsync", async function (this: ImageBitmapLoader, url: string) {
    assert.equal(url, webp);
    assert.equal(this.options.imageOrientation, "flipY");
    assert.equal(this.options.premultiplyAlpha, "none");
    return bitmap;
  });
  const dom = new Texture();
  const requests = t.mock.method(loader, "loadAsync", async () => dom);
  preloadPropMaps([image]);
  assert.equal(decode.mock.callCount(), 1);
  const first = loadPropMap(loader, image);
  const repeated = first.clone();
  const surface = await loadSurfaceMap(loader, image);
  assert.equal(surface.image, bitmap);
  assert.equal(first.image, bitmap);
  assert.equal(repeated.image, bitmap);
  assert.equal(decode.mock.callCount(), 1);
  Reflect.deleteProperty(globalThis, "createImageBitmap");
  assert.equal(await loadSurfaceMap(loader, image), dom);
  Object.assign(globalThis, { createImageBitmap: async () => bitmap });
  location.search = "?qa=1";
  assert.equal(await loadSurfaceMap(loader, image), dom);
  assert.deepEqual(requests.mock.calls.map(call => call.arguments[0]), [webp, image]);
});

test("facade relief shares the unflipped glTF source and never loads unused wall colors", async t => {
  const location = installBuild(t);
  const path = "/assets/relief.jpg";
  const url = "/build/bazaar/relief.jpg";
  Object.assign(sceneAssets, { [path]: url });
  Object.assign(globalThis, { window: { location }, createImageBitmap: async () => ({}) });
  t.after(() => {
    Reflect.deleteProperty(globalThis, "window");
    Reflect.deleteProperty(globalThis, "createImageBitmap");
    Reflect.deleteProperty(sceneAssets, path);
  });
  const maps = { normal: path, albedo: "/unused.jpg", arm: "/unused-arm.jpg" };
  t.mock.method(globalThis, "fetch", async () => Response.json({
    materials: [{ id: "wall", tileSizeM: 1, textures: { "2k": maps } }],
  }));
  const photos = t.mock.method(TextureLoader.prototype, "loadAsync", async () => new Texture());
  const loads = t.mock.method(ImageBitmapLoader.prototype, "load", function (
    this: ImageBitmapLoader, requested: string, done: (image: unknown) => void,
  ) {
    assert.equal(requested, url);
    assert.notEqual(this.options.imageOrientation, "flipY");
    done({ width: 16, height: 16 });
  });
  const walls = await WallMaterialLibrary.load("/walls.json");
  const embedded = new Texture();
  embedded.flipY = false;
  embedded.wrapS = RepeatWrapping;
  embedded.channel = 1;
  const [a, b] = await Promise.all([walls.loadFacadeNormal("wall", embedded), walls.loadFacadeNormal("wall", embedded)]);
  assert.notEqual(a, b);
  assert.equal(a.source, b.source);
  assert.deepEqual([a.flipY, a.wrapS, a.wrapT, a.channel, a.anisotropy], [false, RepeatWrapping, embedded.wrapT, 1, 16]);
  assert.equal(loads.mock.callCount(), 1);
  assert.equal(photos.mock.callCount(), 0);
});

test("selected facade relief primes once while leaving authored maps usable through a failed upgrade", async t => {
  const location = installBuild(t);
  const catalog = "/assets/facades.json";
  Object.assign(globalThis, { window: { location } });
  Object.assign(sceneMetadata, { [catalog]: JSON.stringify({ models: [{ id: "house", url: model }] }) });
  t.after(() => {
    Reflect.deleteProperty(globalThis, "window");
    Reflect.deleteProperty(sceneMetadata, catalog);
  });
  const embedded = new Texture();
  embedded.flipY = false;
  const finish = new MeshStandardMaterial({ normalMap: embedded });
  finish.userData.bz07SourceMaterial = "plaster";
  const untextured = new MeshStandardMaterial();
  untextured.userData.bz07SourceMaterial = "skip";
  const scene = new Group();
  scene.add(new Mesh(new BoxGeometry(), [finish, finish.clone(), untextured]));
  t.mock.method(globalThis, "fetch", async () => new Response(gzipSync("house")));
  t.mock.method(GLTFLoader.prototype, "parseAsync", async () => ({ scene }));
  const prepare = t.mock.fn(async (_id: string, _normal: Texture) => { throw new Error("unavailable"); });
  const library = await PropModelLibrary.load(catalog, { facadeNormals: Promise.resolve({ loadFacadeNormal: prepare }) });
  assert.equal(prepare.mock.callCount(), 1);
  assert.deepEqual(prepare.mock.calls[0]?.arguments, ["plaster", embedded]);
  assert.equal(finish.normalMap, embedded);
  assert.equal(library.hasModel("house"), true);
  library.dispose();
});

test("mobile facades share derivatives, retry lossless then full, and keep QA on lossless", async t => {
  const location = installBuild(t);
  Object.assign(globalThis, { window: { location, ontouchstart: null } });
  t.mock.getter(globalThis, "navigator", () => ({ userAgent: "iPhone", maxTouchPoints: 1 }));
  resetMobileDetectionCacheForTest();
  const name = (id: string) => id.repeat(32) + ".png";
  const original = (id: string) => new URL(FACADE_TEXTURES + name(id), location).href;
  const mobile = (id: string) => MOBILE_FACADE_TEXTURES + name(id) + ".webp";
  const shared = "/build/bazaar/mobile.webp";
  const broken = "/build/bazaar/broken.webp";
  Object.assign(sceneAssets, { [mobile("a")]: shared, [mobile("b")]: shared, [mobile("c")]: broken });
  Object.assign(modelImages, { [packed]: [original("a"), original("b"), original("c")] });
  t.after(() => {
    resetMobileDetectionCacheForTest();
    Reflect.deleteProperty(globalThis, "window");
    Reflect.deleteProperty(modelImages, packed);
    for (const id of ["a", "b", "c"]) Reflect.deleteProperty(sceneAssets, mobile(id));
  });
  const calls: string[] = [];
  t.mock.method(TextureLoader.prototype, "load", (url: string, ready: (texture: Texture) => void,
    _progress: unknown, error: () => void) => {
    calls.push(url);
    const texture = new Texture();
    if (url === broken || url === mobile("c")) error();
    else ready(texture);
    return texture;
  });
  preloadModelImages(model);
  assert.deepEqual(calls, [shared, broken], "early mobile requests must use the selected derivative once");
  const [a, b] = await Promise.all([loadGltfTexture(original("a")), loadGltfTexture(original("b"))]);
  assert.equal(a.source, b.source);
  await loadGltfTexture(original("c"));
  location.search = "?qa=1";
  await loadGltfTexture(original("a"));
  assert.deepEqual(calls, [shared, broken, mobile("c"), original("c"), mobile("a")]);
});

test("two glTF materials share a single image retry before either is installed", async t => {
  const location = installBuild(t);
  const requests: string[] = [];
  const stone = new Texture();
  stone.image = { width: 512, height: 512 };
  t.mock.method(TextureLoader.prototype, "load", (url: string, onLoad?: (t: Texture) => void,
    _progress?: unknown, onError?: (e: Error) => void) => {
    requests.push(url);
    if (url === webp) onError?.(new Error("undecodable"));
    else onLoad?.(stone);
    return stone;
  });
  const load = () => new Promise<Texture>((resolve, reject) => {
    const handler = createSharedTextureLoadingManager().getHandler(image);
    assert.ok(handler);
    handler.load(image, value => {
      assert.ok(value instanceof Texture);
      resolve(value);
    }, undefined, reject);
  });
  const [a, b] = await Promise.all([load(), load()]);
  assert.deepEqual(requests, [webp, new URL(image, location).href]);
  assert.equal(a.image, stone.image);
  assert.notEqual(a, b);
  assert.equal(a.source, b.source);
});

test("a cancelled glTF consumer releases its parser while a live one still reports the same failed image", async t => {
  installBuild(t);
  const path = "/assets/cancelled.png";
  let fail!: (error: Error) => void;
  const requests = t.mock.method(TextureLoader.prototype, "load", (_url: string, _onLoad: unknown,
    _progress: unknown, onError: (error: Error) => void) => {
    fail = onError;
    return new Texture();
  });
  const load = (manager: LoadingManager) => new Promise<unknown>((resolve, reject) => {
    manager.getHandler(path)!.load(path, resolve, undefined, reject);
  });
  const abandoned = createSharedTextureLoadingManager();
  const stale = load(abandoned);
  const live = load(createSharedTextureLoadingManager());
  abandoned.abort();
  const error = new Error("image unavailable");
  fail(error);
  await Promise.all([assert.doesNotReject(stale), assert.rejects(live, error)]);
  assert.equal(requests.mock.callCount(), 1);
});
