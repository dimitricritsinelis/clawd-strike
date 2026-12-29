import { prefersImageBitmap, sceneAssetUrl } from "../sceneDelivery";
import {
  DefaultLoadingManager,
  ImageBitmapLoader,
  LoadingManager,
  Source,
  Texture,
  TextureLoader,
} from "three";
import { FACADE_TEXTURE_NAME, FACADE_TEXTURES, MOBILE_FACADE_TEXTURES } from "../../assetManifests";
import { isMobileDevice } from "../../input/MobileDetect";

// glTF images referenced by URL. Installed facade GLBs point every finish at a
// content-addressed file under facades/textures/, so one image is shared by
// dozens of models.
const IMAGE_URI = /\.(?:png|jpe?g|webp)(?:\?.*)?$/i;

const sourcesByUrl = new Map<string, Promise<Source<unknown>>>();

function decodeSource(url: string): Promise<Source<unknown>> {
  return new Promise((resolve, reject) => {
    const done = (image: unknown): void => {
      const source = new Source(image);
      source.needsUpdate = true;
      resolve(source);
    };
    if (prefersImageBitmap()) {
      new ImageBitmapLoader(DefaultLoadingManager).load(url, done, undefined, reject);
    } else {
      new TextureLoader(DefaultLoadingManager).load(url, (texture) => done(texture.image), undefined, reject);
    }
  });
}

function loadSource(requestedUrl: string): Promise<Source<unknown>> {
  // Each GLB references the same texture relative to a different area folder.
  const parsed = typeof location === "undefined" ? null : new URL(requestedUrl, location.href);
  const original = parsed?.href ?? requestedUrl;
  const prefix = typeof location === "undefined" ? "" : location.origin + FACADE_TEXTURES;
  const name = prefix && original.startsWith(prefix) ? original.slice(prefix.length) : "";
  // Share both the optimized request and its fallback. A missing or undecodable
  // derivative must not leave every model using this finish untextured.
  const mobile = FACADE_TEXTURE_NAME.test(name) && isMobileDevice()
    ? `${MOBILE_FACADE_TEXTURES}${name}.webp` : null;
  const preferred = sceneAssetUrl(mobile ?? original);
  const existing = sourcesByUrl.get(preferred);
  if (existing) return existing;
  let pending = decodeSource(preferred);
  if (mobile && preferred !== mobile) pending = pending.catch(() => decodeSource(mobile));
  if (preferred !== original) pending = pending.catch(() => decodeSource(original));
  pending.catch(() => sourcesByUrl.delete(preferred));
  sourcesByUrl.set(preferred, pending);
  return pending;
}

// Facade normal upgrades and GLTFLoader share the same unflipped image. Three
// keys GPU uploads by Source and sampler, so don't dirty the shared Source.
export async function loadGltfTexture(url: string): Promise<Texture> {
  const source = await loadSource(url);
  const texture = new Texture();
  texture.source = source;
  texture.version += 1;
  return texture;
}

class SharedImageTextureLoader {
  readonly isImageBitmapLoader = false;
  constructor(private readonly signal: AbortSignal) {}

  load(
    url: string,
    onLoad: (texture: Texture) => void,
    _onProgress?: unknown,
    onError?: (error: unknown) => void,
  ): void {
    loadGltfTexture(url).then(onLoad, (error) => {
      // GLTFLoader logs every rejected image, including navigation aborts.
      // Only the discarded parser may finish empty so its resources can be
      // disposed. Other libraries sharing the same image still see failures.
      if (this.signal.aborted) onLoad(new Texture());
      else onError?.(error);
    });
  }
}

/**
 * Loading manager for GLTFLoader: routes glTF image URIs through the shared
 * cache and reports every item to the default manager, which the boot gate
 * watches.
 */
export function createSharedTextureLoadingManager(): LoadingManager {
  const manager = new LoadingManager();
  manager.itemStart = (url) => DefaultLoadingManager.itemStart(url);
  manager.itemEnd = (url) => DefaultLoadingManager.itemEnd(url);
  manager.itemError = (url) => DefaultLoadingManager.itemError(url);
  manager.addHandler(IMAGE_URI, new SharedImageTextureLoader(manager.abortController.signal) as unknown as TextureLoader);
  return manager;
}
