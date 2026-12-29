import { ImageBitmapLoader, Texture, TextureLoader } from "three";
import type { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { sceneAssets } from "../sceneAssets";
import { resolveQaAssetProfile } from "../utils/UrlParams";

// Keep QA on the authored sources. A URL outside this origin or with a
// caller-supplied version must not silently resolve to a different file.
export function sceneAssetUrl(original: string): string {
  if (typeof location === "undefined") return original;
  const url = new URL(original, location.href);
  if (url.origin !== location.origin || url.search || url.hash) return original;
  const packed = sceneAssets[url.pathname];
  return packed && !resolveQaAssetProfile(location.search) ? packed : original;
}

// A mode switch can start another rifle load while the lobby download is
// still running. Share only the bytes, and only within one cancellation scope.
const modelTransfers = new WeakMap<AbortSignal, Map<string, Promise<ArrayBuffer>>>();

function loadPackedBytes(url: string, signal: AbortSignal): Promise<ArrayBuffer> {
  const transfers = modelTransfers.get(signal) ?? new Map<string, Promise<ArrayBuffer>>();
  const pending = transfers.get(url);
  if (pending) return pending;

  const transfer = fetch(url, { signal }).then(response => {
    if (!response.ok || !response.body) throw new Error("Model transfer failed");
    const stream = response.body.pipeThrough(new DecompressionStream("gzip"));
    return new Response(stream).arrayBuffer();
  }).finally(() => transfers.delete(url));
  transfers.set(url, transfer);
  modelTransfers.set(signal, transfers);
  return transfer;
}

export async function loadSceneModel(loader: GLTFLoader, original: string) {
  const packed = sceneAssetUrl(original);
  if (packed === original || typeof DecompressionStream === "undefined") return loader.loadAsync(original);
  const { manager } = loader;
  const { signal } = manager.abortController;
  manager.itemStart(packed);
  try {
    const model = await loadPackedBytes(packed, signal);
    signal.throwIfAborted();
    return await loader.parseAsync(model, new URL(".", new URL(original, location.href)).href);
  } catch {
    // A cancelled warmup must never start another network request.
    signal.throwIfAborted();
    return loader.loadAsync(original);
  } finally {
    manager.itemEnd(packed);
  }
}

export function prefersImageBitmap(): boolean {
  if (typeof createImageBitmap === "undefined" || typeof navigator === "undefined") return false;
  // Same gate as GLTFLoader: older Safari and Firefox mishandle ImageBitmap options.
  const userAgent = navigator.userAgent;
  const safari = /^((?!chrome|android).)*safari/i.test(userAgent);
  const safariVersion = Number(userAgent.match(/Version\/(\d+)/)?.[1] ?? -1);
  const firefoxVersion = Number(userAgent.match(/Firefox\/(\d+)\./)?.[1] ?? -1);
  if (safari && safariVersion < 17) return false;
  if (userAgent.includes("Firefox") && firefoxVersion < 98) return false;
  return true;
}

// A DOM image can still spend 100 ms decoding a 2K photo during initTexture.
// Decode upright maps during loading. The glTF loader keeps its own cache
// because WebGL cannot flip an ImageBitmap during upload.
const upright = new Map<string, Promise<ImageBitmap>>();

function loadUpright(loader: TextureLoader, url: string) {
  let pending = upright.get(url);
  if (!pending) {
    pending = new ImageBitmapLoader(loader.manager)
      .setOptions({ imageOrientation: "flipY", premultiplyAlpha: "none" }).loadAsync(url);
    upright.set(url, pending);
    pending.catch(() => upright.delete(url));
  }
  return pending;
}

// Direct prop requests would otherwise wait for the last stage of map assembly.
// Preserve the ordinary loader and its source retry if this preparation fails.
export function preloadPropMaps(urls: readonly string[]): void {
  if (!prefersImageBitmap()) return;
  const loader = new TextureLoader();
  for (const url of urls) {
    const packed = sceneAssetUrl(url);
    if (packed !== url) void loadUpright(loader, packed).catch(() => {});
  }
}

export function loadSurfaceMap(loader: TextureLoader, original: string) {
  const packed = sceneAssetUrl(original);
  if (packed === original) return loader.loadAsync(original);
  if (prefersImageBitmap()) {
    return loadUpright(loader, packed).then(image => {
      const texture = new Texture(image);
      texture.needsUpdate = true;
      return texture;
    }, () => loader.loadAsync(original));
  }
  return loader.loadAsync(packed).catch(() => loader.loadAsync(original));
}

// Decorative props install the sampler before decoding completes. Update its
// existing Source so different repeats sharing that image also see the retry.
export function loadPropMap(loader: TextureLoader, original: string) {
  const packed = sceneAssetUrl(original);
  if (packed === original) return loader.load(original);
  const install = (image: unknown) => {
    texture.image = image;
    texture.needsUpdate = true;
  };
  const retry = () => loader.load(original, fallback => install(fallback.image));
  const bitmap = prefersImageBitmap();
  const texture = bitmap ? new Texture() : loader.load(packed, undefined, undefined, retry);
  if (bitmap) {
    // The bitmap loader finishes its own item before Promise callbacks run.
    // Keep the gate open through sampler assignment or the original retry.
    loader.manager.itemStart(original);
    void loadUpright(loader, packed).then(install, retry).finally(() => loader.manager.itemEnd(original));
  }
  return texture;
}
