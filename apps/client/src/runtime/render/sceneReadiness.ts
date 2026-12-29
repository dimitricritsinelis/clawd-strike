import { yieldForInput } from "../map/world/sceneBuild";
import {
  DefaultLoadingManager,
  Frustum,
  Matrix4,
  type Material,
  type PerspectiveCamera,
  type Mesh,
  type Object3D,
  type Texture,
  type WebGLRenderer,
} from "three";

/**
 * Resolves once every load started through three's DefaultLoadingManager
 * (TextureLoader, GLTFLoader, …) has settled, or after timeoutMs. Count the
 * completed scene assembly as one item. Three now emits onLoad immediately
 * if idle, or when the last actual request finishes, even a single slow image.
 */
export function waitForPendingAssetLoads(
  timeoutMs: number,
  signal: AbortSignal,
): Promise<"idle" | "timed-out"> {
  signal.throwIfAborted();
  return new Promise((resolve) => {
    const manager = DefaultLoadingManager;
    const previousOnLoad = manager.onLoad;
    const finish = (result: "idle" | "timed-out"): void => {
      signal.removeEventListener("abort", onAbort);
      clearTimeout(timeoutId);
      manager.onLoad = previousOnLoad;
      resolve(result);
    };
    const onAbort = () => finish("timed-out");
    const timeoutId = setTimeout(onAbort, timeoutMs);
    signal.addEventListener("abort", onAbort, { once: true });
    manager.onLoad = () => {
      finish("idle");
      previousOnLoad?.();
    };
    manager.itemStart("scene-assembly");
    manager.itemEnd("scene-assembly");
  });
}

/**
 * Collects every texture referenced by materials in the scene plus the scene
 * environment/background. Render-target textures are excluded — they are
 * GPU-resident already and must not be re-initialised.
 */
export function collectSceneTextures(scene: Object3D, camera?: PerspectiveCamera, template = false): Texture[] {
  const textures = new Set<Texture>();
  const first = new Set<Material>();
  const rest = new Set<Material>();
  const frustum = camera
    ? new Frustum().setFromProjectionMatrix(new Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse))
    : null;
  const visit = (value: unknown): void => {
    const texture = value as Texture | null | undefined;
    if (texture?.isTexture && !texture.isRenderTargetTexture) textures.add(texture);
  };
  if ("environment" in scene) visit(scene.environment);
  if ("background" in scene) visit(scene.background);
  scene.traverse((object) => {
    const mesh = object as Mesh;
    const material = mesh.material;
    if (!material || (!Array.isArray(material) && first.has(material))) return;
    // compileSceneAsync has updated the world and camera matrices. Only
    // reorder uploads. Off-camera materials are still prepared at full quality.
    const batch = frustum && mesh.isMesh && mesh.frustumCulled && !frustum.intersectsObject(mesh)
      ? rest : first;
    if (Array.isArray(material)) for (const mat of material) batch.add(mat);
    else batch.add(material);
  });
  // Inspect the slots of each shared material once, even if it spans both
  // sides of the camera. A single visible placement gives it priority.
  for (const material of rest) first.add(material);
  for (const material of first) {
    // The wall library replaces named pack materials on placed facades.
    // If a template keeps one, the assembled-scene pass still covers it.
    if (template && material.name.startsWith("ph_")) continue;
    for (const value of Object.values(material)) visit(value);
  }
  return [...textures];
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
      const image = texture.image;
      const large = image && typeof image === "object" && "width" in image
        && typeof image.width === "number" && image.width >= 512;
      const allocated = large ? renderer.info.memory.textures : null;
      renderer.initTexture(texture);
      // During the hidden warmup there's no steady stream of frame swaps
      // to submit big uploads. Flush without waiting for GPU completion.
      if (allocated !== null && renderer.info.memory.textures > allocated) renderer.getContext().flush();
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

// Submit decoded model textures while other files are in flight. The final
// scene pass reuses these via Three and covers changes made during assembly.
export function prepareModelTextures(renderer: WebGLRenderer) {
  const controller = new AbortController();
  const { signal } = controller;
  const queued = new WeakSet<Texture>();
  let tail = Promise.resolve();
  const enqueueTextures = (textures: Texture[]) => {
    if (signal.aborted) return;
    // Assembled roots reuse many of the template textures. Distinct samplers
    // can share one source, so deduplicate by texture, never by image URL.
    const fresh = textures.filter(texture => {
      if (queued.has(texture)) return false;
      queued.add(texture);
      return true;
    });
    if (fresh.length === 0) return;
    tail = tail.then(async () => {
      if (signal.aborted) return;
      await yieldForInput();
      await uploadTexturesInBatches(renderer, fresh, signal);
    }).catch(() => {
      // Cancellation or driver failure leaves the final pass in control.
    });
  };
  return {
    enqueue(model: Object3D) {
      if (!signal.aborted) enqueueTextures(collectSceneTextures(model, undefined, model.name.startsWith("prop-template-")));
    },
    enqueueSurface: (texture: Texture) => enqueueTextures([texture]),
    dispose: () => controller.abort(),
  };
}

/** A Three render call only submits work. Wait once at launch for the GPU to
 * finish the draw without stalling input or forcing a full framebuffer read. */
export async function verifyFirstDraw(
  renderer: WebGLRenderer,
  signal: AbortSignal,
  software: boolean,
): Promise<void> {
  signal.throwIfAborted();
  const gl = renderer.getContext() as WebGL2RenderingContext;
  if (gl.isContextLost() || !renderer.info.render.calls || !renderer.info.render.triangles) {
    throw new Error("No world draw submitted");
  }
  // Software GL already fenced this frame in Renderer.waitForFrameReady().
  if (!software) {
    const fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    if (!fence) throw new Error("Could not fence first draw");
    try {
      gl.flush();
      const deadline = performance.now() + 10_000;
      for (;;) {
        signal.throwIfAborted();
        const status = gl.clientWaitSync(fence, 0, 0);
        if (status === gl.ALREADY_SIGNALED || status === gl.CONDITION_SATISFIED) break;
        if (status !== gl.TIMEOUT_EXPIRED || gl.isContextLost() || performance.now() >= deadline) {
          throw new Error("First draw failed to complete");
        }
        await new Promise<void>(resolve => setTimeout(resolve, 8));
      }
    } finally {
      gl.deleteSync(fence);
    }
  }
  const error = gl.getError();
  if (error !== gl.NO_ERROR || gl.isContextLost() || !gl.drawingBufferWidth || !gl.drawingBufferHeight
    || gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
    throw new Error(`First draw failed (GL error ${error})`);
  }
}
