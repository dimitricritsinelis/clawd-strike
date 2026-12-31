import { fetchSceneMetadata, loadSurfaceMap, sceneAssetUrl } from "../sceneDelivery";
import { loadGltfTexture } from "../models/sharedGltfTextures";
import {
  type PbrTextureSet,
  asRecord,
  asString,
  asNumberInRange,
  asOptionalNumberInRange,
  asOptionalString,
  parseOptionalTextureSet,
  parseTextureSet,
} from "./pbrManifest";
import {
  DataTexture,
  MeshStandardMaterial,
  NoColorSpace,
  RepeatWrapping,
  RGBAFormat,
  RGFormat,
  SRGBColorSpace,
  Texture,
  TextureLoader,
  UnsignedByteType,
  Vector2,
} from "three";

export type WallTextureQuality = "1k" | "2k";

/** Wall kits choose their final metalness after taking a material from the
 * library. Inspect all static uses before uploading, leaving the cached
 * original intact for other levels, rebuilds and metallic finishes. */
export function compactWallMasks(materials: ReadonlySet<MeshStandardMaterial>): void {
  const uses = new Map<Texture, MeshStandardMaterial[]>();
  for (const material of materials) {
    const arm = material.aoMap;
    if (material.userData.wallAlbedoBoost === undefined || !arm || material.roughnessMap !== arm
      || material.metalnessMap !== arm || arm.format !== RGBAFormat || arm.type !== UnsignedByteType
      || arm.colorSpace !== NoColorSpace || arm instanceof DataTexture) continue;
    const consumers = uses.get(arm) ?? [];
    consumers.push(material);
    uses.set(arm, consumers);
  }
  if (!uses.size) return;
  for (const material of materials) {
    for (const slot in material) {
      const texture = material[slot as keyof MeshStandardMaterial];
      if (!(texture instanceof Texture) || !uses.has(texture)) continue;
      if (slot === "aoMap" || slot === "roughnessMap" || (slot === "metalnessMap" && material.metalness === 0)) continue;
      uses.delete(texture);
    }
  }
  for (const [arm, consumers] of uses) {
    const mask = arm.clone();
    mask.format = RGFormat;
    for (const material of consumers) material.aoMap = material.roughnessMap = material.metalnessMap = mask;
  }
}

export type WallTextureSet = PbrTextureSet;

export type WallTextureResolution = {
  materialId: string;
  requestedQuality: WallTextureQuality;
  resolvedQuality: WallTextureQuality;
  urls: readonly string[];
};

export type WallMaterialLoadOptions = {
  headlessAgent?: boolean;
  materialIds?: ReadonlySet<string>;
  requestObserver?: WallTexturePreloadOptions["requestObserver"];
};

export type WallTexturePreloadOptions = {
  materialIds?: ReadonlySet<string>;
  allowUpscale?: boolean;
  earlyAlbedo?: { materialIds: readonly string[]; enqueue: (texture: Texture) => void };
  requestObserver?: {
    expectChild?: (id: string) => void;
    start: (id: string) => void;
    complete: (id: string) => void;
    fail: (id: string, error: unknown) => void;
  };
};

type WallMaterialSource = {
  provider: string;
  assetId: string;
  url: string;
  license: string;
  nativeDimensionsM: { width: number; height: number };
  downloadedResolution: WallTextureQuality;
  md5: WallTextureSet;
};

type WallMaterialEntry = {
  id: string;
  tileSizeM: number;
  tintHex?: string;
  albedoBoost?: number;
  roughness?: number;
  normalScale?: number;
  aoIntensity?: number;
  source?: WallMaterialSource;
  textures: Partial<Record<WallTextureQuality, WallTextureSet>>;
};

function parseWallMaterialSource(value: unknown, context: string): WallMaterialSource | undefined {
  if (value === undefined) return undefined;
  const record = asRecord(value, context);
  const nativeDimensions = asRecord(record.nativeDimensionsM, `${context}.nativeDimensionsM`);
  const downloadedResolution = asString(
    record.downloadedResolution,
    `${context}.downloadedResolution`,
  );
  if (downloadedResolution !== "1k" && downloadedResolution !== "2k") {
    throw new Error(`${context}.downloadedResolution: expected '1k' or '2k'`);
  }
  const url = asString(record.url, `${context}.url`);
  try {
    const parsedUrl = new URL(url);
    if (parsedUrl.protocol !== "https:") {
      throw new Error("expected HTTPS URL");
    }
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`${context}.url: invalid source URL (${detail})`);
  }

  const provider = asString(record.provider, `${context}.provider`);
  const license = asString(record.license, `${context}.license`);
  if (provider === "Poly Haven" && license !== "CC0") {
    throw new Error(`${context}.license: Poly Haven material must declare CC0`);
  }

  const md5 = parseTextureSet(record.md5, `${context}.md5`);
  for (const [mapName, checksum] of Object.entries(md5)) {
    if (!/^[0-9a-f]{32}$/.test(checksum)) {
      throw new Error(`${context}.md5.${mapName}: expected lowercase MD5 checksum`);
    }
  }

  return {
    provider,
    assetId: asString(record.assetId, `${context}.assetId`),
    url,
    license,
    nativeDimensionsM: {
      width: asNumberInRange(nativeDimensions.width, `${context}.nativeDimensionsM.width`, 0.05, 64),
      height: asNumberInRange(nativeDimensions.height, `${context}.nativeDimensionsM.height`, 0.05, 64),
    },
    downloadedResolution,
    md5,
  };
}

export function resolveWallTextureSetForQuality(
  textures: Partial<Record<WallTextureQuality, WallTextureSet>>,
  quality: WallTextureQuality,
  allowUpscale = true,
): { quality: WallTextureQuality; textures: WallTextureSet } {
  const preferredQualities: readonly WallTextureQuality[] = allowUpscale
    ? quality === "1k"
      ? ["1k", "2k"]
      : ["2k", "1k"]
    : quality === "1k"
      ? ["1k"]
      : ["2k", "1k"];
  for (const candidate of preferredQualities) {
    const resolved = textures[candidate];
    if (resolved) return { quality: candidate, textures: resolved };
  }
  const policy = allowUpscale ? "supported" : "equal-or-lower";
  throw new Error(`Material is missing an ${policy} wall texture variant for requested quality '${quality}'`);
}

function parseEntry(value: unknown, index: number): WallMaterialEntry {
  const context = `materials[${index}]`;
  const record = asRecord(value, context);
  const texturesRaw = asRecord(record.textures, `${context}.textures`);

  const tintHex = asOptionalString(record.tintHex, `${context}.tintHex`);
  const albedoBoost = asOptionalNumberInRange(record.albedoBoost, `${context}.albedoBoost`, 0, 2);
  const roughness = asOptionalNumberInRange(record.roughness, `${context}.roughness`, 0, 1);
  const normalScale = asOptionalNumberInRange(record.normalScale, `${context}.normalScale`, 0, 1);
  const aoIntensity = asOptionalNumberInRange(record.aoIntensity, `${context}.aoIntensity`, 0, 1);
  const source = parseWallMaterialSource(record.source, `${context}.source`);
  if (tintHex !== undefined && !/^#[0-9a-fA-F]{6}$/.test(tintHex)) {
    throw new Error(`${context}.tintHex: expected #RRGGBB hex color`);
  }

  const textures: Partial<Record<WallTextureQuality, WallTextureSet>> = {};
  const oneK = parseOptionalTextureSet(texturesRaw["1k"], `${context}.textures.1k`);
  const twoK = parseOptionalTextureSet(texturesRaw["2k"], `${context}.textures.2k`);
  if (oneK) textures["1k"] = oneK;
  if (twoK) textures["2k"] = twoK;
  if (!oneK && !twoK) {
    throw new Error(`${context}.textures: expected at least one of 1k or 2k`);
  }
  if (source && !textures[source.downloadedResolution]) {
    throw new Error(
      `${context}.source.downloadedResolution: '${source.downloadedResolution}' texture set is missing`,
    );
  }

  const entry: WallMaterialEntry = {
    id: asString(record.id, `${context}.id`),
    tileSizeM: asNumberInRange(record.tileSizeM, `${context}.tileSizeM`, 0.05, 64),
    textures,
  };

  if (tintHex !== undefined) entry.tintHex = tintHex;
  if (albedoBoost !== undefined) entry.albedoBoost = albedoBoost;
  if (roughness !== undefined) entry.roughness = roughness;
  if (normalScale !== undefined) entry.normalScale = normalScale;
  if (aoIntensity !== undefined) entry.aoIntensity = aoIntensity;
  if (source !== undefined) entry.source = source;
  return entry;
}

export function parseWallMaterialManifest(value: unknown): WallMaterialEntry[] {
  const root = asRecord(value, "materials.json");
  if (!Array.isArray(root.materials) || root.materials.length === 0) {
    throw new Error("materials.json.materials must be a non-empty array");
  }

  const parsed = root.materials.map((entry, index) => parseEntry(entry, index));
  const seenIds = new Set<string>();
  for (const entry of parsed) {
    if (seenIds.has(entry.id)) {
      throw new Error(`materials.json.materials: duplicate material id '${entry.id}'`);
    }
    seenIds.add(entry.id);
  }
  return parsed;
}

export class WallMaterialLibrary {
  private static readonly textureCache = new Map<string, Promise<Texture>>();
  private static readonly resolvedTextureCache = new Map<string, Texture>();

  private readonly materialIds: string[] = [];
  private readonly materialsById = new Map<string, WallMaterialEntry>();
  private readonly textureLoader = new TextureLoader();

  private readonly pending: Map<string, Promise<Texture>>;
  private readonly resolved: Map<string, Texture>;

  private constructor(private readonly baseDirUrl: string, materials: WallMaterialEntry[], private readonly headlessAgent = false) {
    // Empty CPU-scene samplers can never satisfy a later visible session.
    this.pending = headlessAgent ? new Map() : WallMaterialLibrary.textureCache;
    this.resolved = headlessAgent ? new Map() : WallMaterialLibrary.resolvedTextureCache;
    for (const material of materials) {
      this.materialIds.push(material.id);
      this.materialsById.set(material.id, material);
    }
  }

  static async load(
    manifestUrl: string,
    options: WallMaterialLoadOptions = {},
  ): Promise<WallMaterialLibrary> {
    const resolvedManifestUrl = new URL(manifestUrl, window.location.href);
    const requestId = `wall-manifest:${resolvedManifestUrl.toString()}`;
    options.requestObserver?.expectChild?.(requestId);
    options.requestObserver?.start(requestId);
    let response: Response;
    try {
      response = await fetchSceneMetadata(resolvedManifestUrl.toString());
      if (!response.ok) {
        throw new Error(`Failed to fetch wall manifest (${response.status} ${response.statusText})`);
      }
      options.requestObserver?.complete(requestId);
    } catch (error) {
      options.requestObserver?.fail(requestId, error);
      throw error;
    }

    const manifestJson: unknown = await response.json();
    const parsedMaterials = parseWallMaterialManifest(manifestJson);
    const materials = options.materialIds
      ? parsedMaterials.filter((entry) => options.materialIds?.has(entry.id))
      : parsedMaterials;
    if (options.materialIds) {
      const selectedIds = new Set(materials.map((entry) => entry.id));
      const missingIds = [...options.materialIds].filter((id) => !selectedIds.has(id));
      if (missingIds.length > 0) {
        throw new Error(`Required wall materials are missing: ${missingIds.sort().join(", ")}`);
      }
    }
    const baseDirUrl = new URL("./", resolvedManifestUrl).toString();
    return new WallMaterialLibrary(baseDirUrl, materials, options.headlessAgent);
  }

  getMaterialIds(): readonly string[] {
    return this.materialIds;
  }

  getTileSizeM(materialId: string): number {
    const entry = this.materialsById.get(materialId);
    if (!entry) throw new Error(`Wall material '${materialId}' not found`);
    return entry.tileSizeM;
  }

  async preloadAllTextures(
    quality: WallTextureQuality,
    options: WallTexturePreloadOptions = {},
  ): Promise<readonly WallTextureResolution[]> {
    const seenUrls = new Set<string>();
    const preloadTasks: Promise<Texture>[] = [];
    const resolutions: WallTextureResolution[] = [];
    // Tinted finishes share a texture. Match its URL before deduplication so
    // any alias in the normal preload plan can supply the exact same sampler.
    const earlyUrls = new Set<string>();
    if (quality === "2k" && options.earlyAlbedo) {
      for (const id of options.earlyAlbedo.materialIds) {
        const albedo = this.materialsById.get(id)?.textures["2k"]?.albedo;
        if (albedo) earlyUrls.add(this.resolveTextureUrl(albedo));
      }
    }

    const enqueueTexture = (relativeOrAbsoluteUrl: string, colorSpace: Texture["colorSpace"], aniso: number): void => {
      const resolvedUrl = this.resolveTextureUrl(relativeOrAbsoluteUrl);
      if (seenUrls.has(resolvedUrl)) return;
      seenUrls.add(resolvedUrl);
      const requestId = `wall-texture:${resolvedUrl}`;
      options.requestObserver?.expectChild?.(requestId);
      options.requestObserver?.start(requestId);
      preloadTasks.push(
        this.loadTexture(relativeOrAbsoluteUrl, colorSpace, aniso)
          .then((texture) => {
            if (earlyUrls.has(resolvedUrl)) options.earlyAlbedo?.enqueue(texture);
            options.requestObserver?.complete(requestId);
            return texture;
          })
          .catch((error: unknown) => {
            options.requestObserver?.fail(requestId, error);
            throw error;
          }),
      );
    };

    for (const entry of this.materialsById.values()) {
      if (options.materialIds && !options.materialIds.has(entry.id)) continue;
      const resolution = resolveWallTextureSetForQuality(
        entry.textures,
        quality,
        options.allowUpscale !== false,
      );
      const maps = resolution.textures;
      resolutions.push({
        materialId: entry.id,
        requestedQuality: quality,
        resolvedQuality: resolution.quality,
        urls: [maps.albedo, maps.normal, maps.arm].map((url) => this.resolveTextureUrl(url)),
      });
      enqueueTexture(maps.albedo, SRGBColorSpace, 16);
      // Normal and ARM sample at the same anisotropy as albedo. They were left at
      // 1 while albedo ran at 8, which meant every receding surface - the walls
      // down a street, the whole ground plane - had its relief blurred flat by
      // mip selection at grazing angles while its colour stayed sharp. That is a
      // map-wide deficit: measured high-pass detail was below target on 18 of
      // the 19 area primary cameras, typically by 30-50%. Raising these lifts it
      // on every camera at no tonal cost (Fountain Court +8.2%, Spawn-A +6.3%,
      // canopy +2.8%, mean luminance unchanged to the integer everywhere).
      enqueueTexture(maps.normal, NoColorSpace, 16);
      enqueueTexture(maps.arm, NoColorSpace, 16);
    }

    await Promise.all(preloadTasks);
    return resolutions;
  }

  createStandardMaterial(materialId: string, quality: WallTextureQuality): MeshStandardMaterial {
    const entry = this.materialsById.get(materialId);
    if (!entry) throw new Error(`Wall material '${materialId}' not found`);

    const maps = resolveWallTextureSetForQuality(entry.textures, quality).textures;
    const material = new MeshStandardMaterial({
      color: entry.tintHex ?? 0xffffff,
      roughness: entry.roughness ?? 0.95,
      metalness: 0,
      normalScale: new Vector2(entry.normalScale ?? 0.55, entry.normalScale ?? 0.55),
    });

    material.userData.wallAlbedoBoost = entry.albedoBoost ?? 1;
    if (!this.applyResolvedMaps(material, entry, maps)) {
      void this.applyMaps(material, entry, maps);
    }
    return material;
  }

  /** Loads (or reuses) a material's albedo/normal/ARM textures without creating a material. */
  loadTextureSet(materialId: string, quality: WallTextureQuality): Promise<{ albedo: Texture; normal: Texture; arm: Texture }> {
    const entry = this.materialsById.get(materialId);
    if (!entry) return Promise.reject(new Error(`Wall material '${materialId}' not found`));
    const maps = resolveWallTextureSetForQuality(entry.textures, quality).textures;
    return Promise.all([
      this.loadTexture(maps.albedo, SRGBColorSpace, 16),
      this.loadTexture(maps.normal, NoColorSpace, 16),
      this.loadTexture(maps.arm, NoColorSpace, 16),
    ]).then(([albedo, normal, arm]) => ({ albedo, normal, arm }));
  }

  /** The facade keeps its own baked albedo and ARM. Its UVs also run opposite
   * to those of wall meshes. ImageBitmap orientation is fixed when decoded. */
  async loadFacadeNormal(materialId: string, embedded: Texture): Promise<Texture> {
    const entry = this.materialsById.get(materialId);
    if (!entry) throw new Error(`Wall material '${materialId}' not found`);
    if (this.headlessAgent) return embedded;
    const { normal } = resolveWallTextureSetForQuality(entry.textures, "2k").textures;
    const url = this.resolveTextureUrl(normal);
    const texture = !embedded.flipY && sceneAssetUrl(url) !== url
      ? await loadGltfTexture(url)
      : (await this.loadTexture(normal, NoColorSpace)).clone();
    texture.flipY = embedded.flipY;
    texture.wrapS = embedded.wrapS;
    texture.wrapT = embedded.wrapT;
    texture.channel = embedded.channel;
    texture.anisotropy = 16;
    return texture;
  }

  private resolveTextureUrl(relativeOrAbsoluteUrl: string): string {
    return new URL(relativeOrAbsoluteUrl, this.baseDirUrl).toString();
  }

  private async applyMaps(
    material: MeshStandardMaterial,
    entry: WallMaterialEntry,
    maps: WallTextureSet,
  ): Promise<void> {
    try {
      const [albedoTex, normalTex, armTex] = await Promise.all([
        this.loadTexture(maps.albedo, SRGBColorSpace, 16),
        this.loadTexture(maps.normal, NoColorSpace, 16),
        this.loadTexture(maps.arm, NoColorSpace, 16),
      ]);

      this.assignMaps(material, entry, albedoTex, normalTex, armTex);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      console.warn(`[walls] failed to load PBR wall textures: ${detail}`);
    }
  }

  private applyResolvedMaps(
    material: MeshStandardMaterial,
    entry: WallMaterialEntry,
    maps: WallTextureSet,
  ): boolean {
    const albedoTex = this.getResolvedTexture(maps.albedo);
    const normalTex = this.getResolvedTexture(maps.normal);
    const armTex = this.getResolvedTexture(maps.arm);
    if (!albedoTex || !normalTex || !armTex) {
      return false;
    }

    this.assignMaps(material, entry, albedoTex, normalTex, armTex);
    return true;
  }

  private getResolvedTexture(relativeOrAbsoluteUrl: string): Texture | null {
    const resolvedUrl = this.resolveTextureUrl(relativeOrAbsoluteUrl);
    return this.resolved.get(resolvedUrl) ?? null;
  }

  private assignMaps(
    material: MeshStandardMaterial,
    entry: WallMaterialEntry,
    albedoTex: Texture,
    normalTex: Texture,
    armTex: Texture,
  ): void {
    material.map = albedoTex;
    material.normalMap = normalTex;
    material.aoMap = armTex;
    material.aoMapIntensity = entry.aoIntensity ?? 0.55;
    material.roughnessMap = armTex;
    material.metalnessMap = armTex;
    material.needsUpdate = true;
  }

  private loadTexture(url: string, colorSpace: Texture["colorSpace"], aniso = 16): Promise<Texture> {
    const resolvedUrl = this.resolveTextureUrl(url);
    let promise = this.pending.get(resolvedUrl);
    if (!promise) {
      const image = this.headlessAgent ? Promise.resolve(new Texture()) : loadSurfaceMap(this.textureLoader, resolvedUrl);
      promise = image.then((texture) => {
        texture.colorSpace = colorSpace;
        texture.wrapS = RepeatWrapping;
        texture.wrapT = RepeatWrapping;
        texture.anisotropy = aniso;
        texture.needsUpdate = true;
        this.resolved.set(resolvedUrl, texture);
        return texture;
      }).catch((error: unknown) => {
        this.pending.delete(resolvedUrl);
        this.resolved.delete(resolvedUrl);
        throw error;
      });
      this.pending.set(resolvedUrl, promise);
    }
    return promise;
  }
}
