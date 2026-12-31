import { asRecord, asString } from "../materials/pbrManifest";
import type { WallMaterialLibrary } from "../materials/WallMaterialLibrary";
import {
  DefaultLoadingManager, Group, MeshStandardMaterial, NoColorSpace, RGBAFormat, RGFormat,
  Texture, UnsignedByteType, type Object3D,
} from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { disposeObjectRoot } from "../../utils/disposeObjectRoot";
import { createSharedTextureLoadingManager, preloadModelImages } from "./sharedGltfTextures";
import { fetchSceneMetadata, loadSceneModel, sceneAssetUrl } from "../sceneDelivery";

type PropModelManifestEntry = {
  id: string;
  url: string;
  scale: number;
};

export type PropModelLoadOptions = {
  modelIds?: ReadonlySet<string>;
  headlessAgent?: boolean;
  concurrency?: number;
  /** Lower values load first. Unranked entries keep manifest order. */
  priority?: ReadonlyMap<string, number>;
  signal?: AbortSignal;
  onModel?: (model: Object3D) => void;
  facadeNormals?: Promise<Pick<WallMaterialLibrary, "loadFacadeNormal"> | null>;
  requestObserver?: {
    expectChild?: (id: string) => void;
    start: (id: string) => void;
    complete: (id: string) => void;
    fail: (id: string, error: unknown) => void;
  };
};

/**
 * Warm albedo corrections for CC0 props whose source textures were authored for
 * a dim interior. The crate and the barrel are the bazaar's most repeated
 * timber props and both shipped near-black against sunlit limestone paving, so
 * the grounding closeup read as charcoal boxes rather than the honey-toned
 * softwood the reference shows. Multiplying the base colour keeps every texture
 * detail, wear pattern and normal response and only lifts the exposure the
 * source bakes in. Values stay per-channel so the lift is warm, not grey.
 */
const PROP_MODEL_ALBEDO_CORRECTION: Readonly<Record<string, readonly [number, number, number]>> = {
  ph_wooden_crate_01: [1.92, 1.66, 1.34],
  ph_wine_barrel_01: [1.86, 1.6, 1.3],
};

function asOptionalNumber(value: unknown, context: string): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error(`${context}: expected finite number`);
  }
  return value;
}

function parsePropModelManifest(value: unknown) {
  const root = asRecord(value, "models.json");
  const rawModels = root.models;
  if (!Array.isArray(rawModels)) {
    throw new Error("models.json.models must be an array");
  }

  const entries: PropModelManifestEntry[] = rawModels.map((item, index) => {
    const model = asRecord(item, `models[${index}]`);
    return {
      id: asString(model.id, `models[${index}].id`),
      url: asString(model.url, `models[${index}].url`),
      scale: Math.max(0.001, asOptionalNumber(model.scale, `models[${index}].scale`) ?? 1),
    };
  });
  return entries;
}

export class PropModelLibrary {
  private readonly templatesById: Map<string, Group>;

  private constructor(templatesById: Map<string, Group>) {
    this.templatesById = templatesById;
  }

  static async load(
    manifestUrl: string,
    options: PropModelLoadOptions = {},
  ): Promise<PropModelLibrary> {
    const resolvedManifestUrl = new URL(manifestUrl, window.location.href);
    const manifestRequestId = `model-manifest:${resolvedManifestUrl.toString()}`;
    options.requestObserver?.expectChild?.(manifestRequestId);
    options.requestObserver?.start(manifestRequestId);
    let response: Response;
    try {
      response = await fetchSceneMetadata(resolvedManifestUrl.toString(), options.signal);
      if (!response.ok) {
        throw new Error(`Failed to fetch prop manifest (${response.status} ${response.statusText})`);
      }
      options.requestObserver?.complete(manifestRequestId);
    } catch (error) {
      options.requestObserver?.fail(manifestRequestId, error);
      throw error;
    }

    const manifestJson: unknown = await response.json();
    const parsedEntries = parsePropModelManifest(manifestJson);
    const entries = options.modelIds
      ? parsedEntries.filter((entry) => options.modelIds?.has(entry.id))
      : parsedEntries;
    if (options.modelIds) {
      const selectedIds = new Set(entries.map((entry) => entry.id));
      const missingIds = [...options.modelIds].filter((id) => !selectedIds.has(id));
      if (missingIds.length > 0) {
        throw new Error(`Required registered prop models are missing: ${missingIds.sort().join(", ")}`);
      }
    }
    const { priority, signal } = options;
    if (priority) entries.sort((a, b) => (priority.get(a.id) ?? Infinity) - (priority.get(b.id) ?? Infinity));
    // Image URIs resolve through one cache shared by every library, so a finish
    // used by many facade GLBs is fetched, decoded and uploaded once.
    const loader = new GLTFLoader(createSharedTextureLoadingManager(options.headlessAgent)).register(parser => {
      // Embedded images have already downloaded. Let local blob decoding
      // finish like shared images when a mode switch cancels model requests.
      parser.textureLoader.manager = DefaultLoadingManager;
      return { name: "FinishEmbeddedImages" };
    });
    const templatesById = new Map<string, Group>();
    const preparedNormals = new Set<string>();

    let nextEntryIndex = 0;
    const cancel = () => {
      nextEntryIndex = entries.length;
      loader.manager.abort();
    };
    signal?.throwIfAborted();
    signal?.addEventListener("abort", cancel, { once: true });
    const loadNext = async (): Promise<void> => {
      while (nextEntryIndex < entries.length) {
        const entry = entries[nextEntryIndex++]!;
        const resolvedModelUrl = new URL(entry.url, resolvedManifestUrl).toString();
        const normals = !options.headlessAgent && options.facadeNormals && sceneAssetUrl(resolvedModelUrl) !== resolvedModelUrl
          ? options.facadeNormals : undefined;
        const requestId = `model:${entry.id}:${resolvedModelUrl}`;
        options.requestObserver?.expectChild?.(requestId);
        options.requestObserver?.start(requestId);
        let gltf;
        try {
          if (!options.headlessAgent) preloadModelImages(resolvedModelUrl);
          gltf = await loadSceneModel(loader, resolvedModelUrl);
          options.requestObserver?.complete(requestId);
        } catch (error) {
          options.requestObserver?.fail(requestId, error);
          throw error;
        }
        const root = new Group();
        root.name = `prop-template-${entry.id}`;

        const source = gltf.scene;
        root.userData = { ...source.userData };
        if (entry.scale !== 1) {
          source.scale.multiplyScalar(entry.scale);
        }

        const albedoCorrection = PROP_MODEL_ALBEDO_CORRECTION[entry.id];
        const preparedMaterials = new Set<object>();
        const twoChannel = new Set<Texture>();
        const fullColor = new Set<Texture>();
        source.traverse((node) => {
          const mesh = node as {
            isMesh?: boolean;
            castShadow?: boolean;
            receiveShadow?: boolean;
            material?: unknown;
          };
          if (!mesh.isMesh) return;
          mesh.castShadow = node.userData.bz04Shadow !== "receive";
          mesh.receiveShadow = true;
          const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
          for (const material of materials) {
            if (!material || typeof material !== "object") continue;
            if (preparedMaterials.has(material)) continue;
            preparedMaterials.add(material);
            // Only discard B if no material using this texture needs it.
            // Occlusion reads R, roughness reads G, metalness multiplies B.
            for (const [key, texture] of Object.entries(material)) {
              if (!(texture instanceof Texture) || texture.format !== RGBAFormat || texture.type !== UnsignedByteType
                || texture.colorSpace !== NoColorSpace) continue;
              const rg = material instanceof MeshStandardMaterial && (key === "aoMap" || key === "roughnessMap"
                || (key === "metalnessMap" && material.metalness === 0));
              (rg ? twoChannel : fullColor).add(texture);
            }
            const pbrMaterial = material as {
              isMeshStandardMaterial?: boolean;
              userData?: Record<string, unknown>;
              color?: { r: number; g: number; b: number };
              needsUpdate?: boolean;
            };
            if (pbrMaterial.isMeshStandardMaterial !== true || !pbrMaterial.userData) continue;
            pbrMaterial.userData.propModelId = entry.id;
            // A glTF facade needs the wall photo decoded in the opposite
            // orientation. Prime that shared source during model loading.
            // The assembled facade still chooses its sampler and fallback.
            const sourceId = pbrMaterial.userData.bz07SourceMaterial;
            if (normals && typeof sourceId === "string" && !preparedNormals.has(sourceId)
              && material instanceof MeshStandardMaterial && material.normalMap?.flipY === false) {
              const embedded = material.normalMap;
              preparedNormals.add(sourceId);
              void normals.then(walls => {
                if (!signal?.aborted) return walls?.loadFacadeNormal(sourceId, embedded);
              }).catch(() => {});
            }
            // GLTFLoader leaves embedded textures at anisotropy 1, which blurs every
            // receding facade and paving plane long before its mip level should.
            // Three clamps this to the device limit at upload.
            for (const slot of ["map", "normalMap", "roughnessMap", "metalnessMap", "aoMap"] as const) {
              const texture = (material as Partial<Record<typeof slot, { anisotropy: number } | null>>)[slot];
              if (texture) texture.anisotropy = 16;
            }
            if (!albedoCorrection || !pbrMaterial.color) continue;
            pbrMaterial.color.r *= albedoCorrection[0];
            pbrMaterial.color.g *= albedoCorrection[1];
            pbrMaterial.color.b *= albedoCorrection[2];
            pbrMaterial.needsUpdate = true;
          }
        });

        for (const texture of twoChannel) if (!fullColor.has(texture)) texture.format = RGFormat;
        root.add(source);
        templatesById.set(entry.id, root);
        if (!signal?.aborted) options.onModel?.(root);
      }
    };
    const requestedConcurrency = options.concurrency ?? Math.max(1, entries.length);
    const concurrency = Math.max(1, Math.min(entries.length || 1, Math.floor(requestedConcurrency)));
    const library = new PropModelLibrary(templatesById);
    const workers = Array.from({ length: concurrency }, () => loadNext());
    try {
      await Promise.all(workers);
      signal?.throwIfAborted();
      return library;
    } catch (error) {
      // Stop the queue and release any partial templates, including late decodes.
      cancel();
      void Promise.allSettled(workers).then(() => library.dispose());
      throw error;
    } finally {
      signal?.removeEventListener("abort", cancel);
    }
  }

  hasModel(id: string): boolean {
    return this.templatesById.has(id);
  }

  getModelCount(): number {
    return this.templatesById.size;
  }

  instantiate(id: string): Group {
    const template = this.templatesById.get(id);
    if (!template) {
      throw new Error(`Prop model '${id}' is not available`);
    }
    const clone = template.clone(true);
    clone.traverse((node) => {
      const mesh = node as { isMesh?: boolean; castShadow?: boolean; receiveShadow?: boolean };
      if (!mesh.isMesh) return;
      mesh.castShadow = node.userData.bz04Shadow !== "receive";
      mesh.receiveShadow = true;
    });
    return clone;
  }

  dispose(): void {
    for (const template of this.templatesById.values()) {
      disposeObjectRoot(template);
      template.clear();
    }
    this.templatesById.clear();
  }
}
