import { yieldForInput } from "../map/world/sceneBuild";
import {
  DefaultLoadingManager,
  Frustum,
  Matrix4,
  type PerspectiveCamera,
  type Mesh,
  type Scene,
  type Texture,
  type WebGLRenderer,
} from "three";

/**
 * Resolves once every load started through three's DefaultLoadingManager
 * (TextureLoader, GLTFLoader, …) has settled, or after timeoutMs. The manager
 * only fires onLoad when an active queue drains, so an idle queue is detected
 * by a short quiet window instead.
 */
export function waitForPendingAssetLoads(
  timeoutMs: number,
  quietMs = 400,
): Promise<"idle" | "timed-out"> {
  return new Promise((resolve) => {
    const manager = DefaultLoadingManager;
    const previousOnStart = manager.onStart;
    const previousOnLoad = manager.onLoad;
    const previousOnProgress = manager.onProgress;
    let quietTimerId = 0;
    let timeoutId = 0;
    // The manager's callbacks report cumulative itemsLoaded/itemsTotal.
    // onProgress only fires on item COMPLETION, so a single slow in-flight
    // load produces no events; once any callback has shown a gap, the quiet
    // timer must defer to onLoad instead of declaring idle.
    let knownPendingGap = false;
    const finish = (result: "idle" | "timed-out"): void => {
      window.clearTimeout(quietTimerId);
      window.clearTimeout(timeoutId);
      manager.onStart = previousOnStart;
      manager.onLoad = previousOnLoad;
      manager.onProgress = previousOnProgress;
      resolve(result);
    };
    const armQuietTimer = (): void => {
      window.clearTimeout(quietTimerId);
      quietTimerId = window.setTimeout(() => {
        if (knownPendingGap) {
          armQuietTimer();
          return;
        }
        finish("idle");
      }, quietMs);
    };
    manager.onStart = (url, itemsLoaded, itemsTotal) => {
      previousOnStart?.(url, itemsLoaded, itemsTotal);
      knownPendingGap = itemsLoaded < itemsTotal;
      armQuietTimer();
    };
    manager.onLoad = () => {
      previousOnLoad?.();
      finish("idle");
    };
    manager.onProgress = (url, itemsLoaded, itemsTotal) => {
      previousOnProgress?.(url, itemsLoaded, itemsTotal);
      knownPendingGap = itemsLoaded < itemsTotal;
      armQuietTimer();
    };
    timeoutId = window.setTimeout(() => finish("timed-out"), timeoutMs);
    armQuietTimer();
  });
}

/**
 * Collects every texture referenced by materials in the scene plus the scene
 * environment/background. Render-target textures are excluded — they are
 * GPU-resident already and must not be re-initialised.
 */
export function collectSceneTextures(scene: Scene, camera?: PerspectiveCamera): Texture[] {
  const first = new Set<Texture>();
  const rest = new Set<Texture>();
  const frustum = camera
    ? new Frustum().setFromProjectionMatrix(new Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse))
    : null;
  const visit = (value: unknown, batch: Set<Texture>): void => {
    const texture = value as Texture | null | undefined;
    if (texture?.isTexture && !texture.isRenderTargetTexture) batch.add(texture);
  };
  visit(scene.environment, first);
  visit(scene.background, first);
  scene.traverse((object) => {
    const mesh = object as Mesh;
    const material = mesh.material;
    if (!material) return;
    // compileSceneAsync has updated the world and camera matrices. Only
    // reorder uploads. Off-camera materials are still prepared at full quality.
    const batch = frustum && mesh.isMesh && mesh.frustumCulled && !frustum.intersectsObject(mesh)
      ? rest : first;
    for (const mat of Array.isArray(material) ? material : [material]) {
      for (const value of Object.values(mat)) visit(value, batch);
    }
  });
  for (const texture of rest) first.add(texture);
  return [...first];
}

/** Small uploads share a task. Large uploads hand control back immediately.
 * The finite deadline preserves startup on slow drivers and background tabs. */
export async function uploadTexturesInBatches(
  renderer: WebGLRenderer,
  textures: readonly Texture[],
  signal?: AbortSignal,
): Promise<number> {
  const start = performance.now();
  let sliceStart = start;
  let uploaded = 0;
  for (const [index, texture] of textures.entries()) {
    signal?.throwIfAborted();
    if (performance.now() - start > 6000) break;
    try {
      renderer.initTexture(texture);
      uploaded++;
    } catch {
      // Let the renderer retry this individual texture on first use.
    }
    if (index + 1 < textures.length && performance.now() - sliceStart >= 6) {
      await yieldForInput();
      sliceStart = performance.now();
    }
  }
  return uploaded;
}
