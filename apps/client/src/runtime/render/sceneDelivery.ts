import { ImageBitmapLoader, Texture, TextureLoader } from "three";
import type { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { sceneAssets, sceneMetadata } from "../sceneAssets";
import { resolveQaAssetProfile } from "../utils/UrlParams";
import { restoreSceneModel } from "./restoreSceneModel";
import { MARKET_AMBIENCE_URL } from "../assetManifests";

// Keep QA on the authored sources. A URL outside this origin or with a
// caller-supplied version must not silently resolve to a different file.
function packedEntry(table: Readonly<Record<string, string>>, original: string): string | undefined {
  if (typeof location === "undefined") return;
  const url = new URL(original, location.href);
  if (url.origin !== location.origin || url.search || url.hash) return;
  const packed = table[url.pathname];
  if (packed && !resolveQaAssetProfile(location.search)) return packed;
}

export function sceneAssetUrl(original: string): string {
  return packedEntry(sceneAssets, original) ?? original;
}

export async function fetchSceneMetadata(original: string, signal?: AbortSignal): Promise<Response> {
  signal?.throwIfAborted();
  const json = packedEntry(sceneMetadata, original);
  // Keep every parser, URL base, and validation step on the original path.
  return json ? new Response(json) : fetch(original, { cache: "no-cache", signal: signal ?? null });
}

async function inflate(url: string, signal?: AbortSignal): Promise<ArrayBuffer> {
  const response = await fetch(url, { signal: signal ?? null });
  if (!response.ok || !response.body) throw new Error(`Packed asset transfer failed (${response.status})`);
  return new Response(response.body.pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
}

export async function loadMarketAmbience(): Promise<ArrayBuffer> {
  const packed = sceneAssetUrl(MARKET_AMBIENCE_URL);
  if (packed !== MARKET_AMBIENCE_URL && typeof DecompressionStream !== "undefined") {
    try {
      const deltas = new Uint8Array(await inflate(packed));
      if (deltas.length < 44 || deltas.length % 4) throw new Error("Invalid audio length");
      const wav = new ArrayBuffer(deltas.length);
      const words = new DataView(wav);
      for (let i = 0; i < deltas.length; i += 2) {
        const delta = deltas[i / 2]! | (deltas[(deltas.length + i) / 2]! << 8);
        words.setUint16(i, delta + (i < 4 ? 0 : words.getUint16(i - 4, true)), true);
      }
      if (words.getUint32(0) === 0x52494646 && words.getUint32(8) === 0x57415645) return wav;
    } catch { /* Keep the original file as the fallback for a missing or corrupt derivative. */ }
  }
  const response = await fetch(MARKET_AMBIENCE_URL);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.arrayBuffer();
}

// A mode switch can start another rifle load while the lobby download is
// still running. Share only the bytes, and only within one cancellation scope.
const modelTransfers = new WeakMap<AbortSignal, Map<string, Promise<ArrayBuffer>>>();

function loadPackedBytes(url: string, signal: AbortSignal): Promise<ArrayBuffer> {
  const transfers = modelTransfers.get(signal) ?? new Map<string, Promise<ArrayBuffer>>();
  const pending = transfers.get(url);
  if (pending) return pending;

  const transfer = inflate(url, signal).then(restoreSceneModel).finally(() => transfers.delete(url));
  transfers.set(url, transfer);
  modelTransfers.set(signal, transfers);
  return transfer;
}

export async function loadSceneModel(loader: GLTFLoader, original: string, alternate?: string) {
  const packed = (alternate && packedEntry(sceneAssets, alternate)) || sceneAssetUrl(original);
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
