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

function prefersImageBitmap(): boolean {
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

function loadSource(requestedUrl: string, images: ReadonlyMap<string, string>): Promise<Source<unknown>> {
  // Each GLB references the same texture relative to a different area folder.
  const parsed = typeof location === "undefined" ? null : new URL(requestedUrl, location.href);
  const original = parsed?.href ?? requestedUrl;
  const alternate = parsed && images.get(parsed.pathname);
  const key = alternate ? new URL(alternate, original).href : original;
  const existing = sourcesByUrl.get(key);
  if (existing) return existing;

  const prefix = typeof location === "undefined" ? "" : location.origin + FACADE_TEXTURES;
  const name = prefix && original.startsWith(prefix) ? original.slice(prefix.length) : "";
  // Share both the optimized request and its fallback. A missing or undecodable
  // derivative must not leave every model using this finish untextured.
  const preferred = FACADE_TEXTURE_NAME.test(name) && isMobileDevice()
    ? `${MOBILE_FACADE_TEXTURES}${name}.webp` : key;
  const pending = preferred !== original
    ? decodeSource(preferred).catch(() => decodeSource(original))
    : decodeSource(original);
  pending.catch(() => sourcesByUrl.delete(key));
  sourcesByUrl.set(key, pending);
  return pending;
}

/**
 * Hands GLTFLoader a new Texture per request that shares one decoded image.
 * three keys GPU uploads by Source and sampling parameters, so every model
 * using the same file and settings binds the same GL texture.
 */
class SharedImageTextureLoader {
  readonly isImageBitmapLoader = false;
  constructor(private readonly images: ReadonlyMap<string, string>) {}

  load(
    url: string,
    onLoad: (texture: Texture) => void,
    _onProgress?: unknown,
    onError?: (error: unknown) => void,
  ): void {
    loadSource(url, this.images).then((source) => {
      const texture = new Texture();
      texture.source = source;
      // Mark this texture for upload without re-uploading the shared source.
      texture.version += 1;
      onLoad(texture);
    }, (error) => onError?.(error));
  }
}

/**
 * Loading manager for GLTFLoader: routes glTF image URIs through the shared
 * cache and reports every item to the default manager, which the boot gate
 * watches.
 */
export function createSharedTextureLoadingManager(images: ReadonlyMap<string, string>): LoadingManager {
  const manager = new LoadingManager();
  manager.itemStart = (url) => DefaultLoadingManager.itemStart(url);
  manager.itemEnd = (url) => DefaultLoadingManager.itemEnd(url);
  manager.itemError = (url) => DefaultLoadingManager.itemError(url);
  manager.addHandler(IMAGE_URI, new SharedImageTextureLoader(images) as unknown as TextureLoader);
  return manager;
}
