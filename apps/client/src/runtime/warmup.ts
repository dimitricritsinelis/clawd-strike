import type { prepareModelTextures } from "./render/sceneReadiness";
import { FloorMaterialLibrary } from "./render/materials/FloorMaterialLibrary";
import { preloadEnemyVisualAssets } from "./enemies/EnemyVisual";
import { isMobileDevice } from "./input/MobileDetect";
import { loadMap } from "./map/spec/loadMap";
import { atmosphereAppliesTo, STREET_ATMOSPHERE } from "./map/atmosphere/buildStreetAtmosphere";
import { preloadPalmMaterials } from "./map/props/buildDecorativePalms";
import type { RuntimeMapAssets } from "./map/spec/types";
import { WallMaterialLibrary } from "./render/materials/WallMaterialLibrary";
import { parseRuntimeUrlParams } from "./utils/UrlParams";
import { createAk47ViewModel, type WeaponViewModel } from "./weapons/Ak47AnimatedViewModel";
import { preloadPropMaps } from "./render/sceneDelivery";
import { plannedFloorMaterialIds, plannedWallMaterialIds, QA_RENDERER_DIRECT_TEXTURE_URLS, resolveQaAssetProfile } from "./qa/assetReadiness";
import { FLOOR_MANIFEST_URL, WALL_MANIFEST_URL } from "./assetManifests";
import { warmModelLibraries } from "./bootstrap/modelWarmup";
import { shouldSpeculate } from "./bootstrap/speculation";
import { waitForStartup } from "./bootstrap/warmupDeadline";

// Keep the existing slow-start signal. The overall startup deadline owns
// cancellation, so crossing this mark never starts a competing download.
const RUNTIME_WARMUP_TIMEOUT_MS = 20_000;

export type RuntimeWarmupAssets = {
  mapAssets: RuntimeMapAssets | null;
  models?: ReturnType<typeof warmModelLibraries>;
  floorMaterials?: Promise<FloorMaterialLibrary | null>;
  wallMaterials?: Promise<WallMaterialLibrary | null>;
  viewModel?: Promise<WeaponViewModel | null>;
  enemyVisualsReady?: Promise<boolean>;
  timedOut: boolean;
  dispose(): void;
};

// Three's texture loader uses image elements. Starting dozens before window.load
// can keep the browser's tab spinner active long after the menu is usable.
// Fetch the map, manifests and models immediately, bounding the wait for slow menu art.
function allowLobbyImagesToFinish(): Promise<void> {
  if (typeof document === "undefined" || document.readyState === "complete") return Promise.resolve();
  return new Promise(resolve => {
    function finish() {
      window.removeEventListener("load", finish);
      window.clearTimeout(timeout);
      resolve();
    }
    const timeout = window.setTimeout(finish, 400);
    window.addEventListener("load", finish);
  });
}

type ModelTextures = ReturnType<typeof prepareModelTextures> | null;

/** Hand off the map immediately. Each consumer waits for just its dependencies. */
export async function warmupRuntimeAssets(
  { requested = false, signal = new AbortController().signal, modelTextures = null }: {
    requested?: boolean;
    signal?: AbortSignal;
    modelTextures?: ModelTextures;
  } = {},
): Promise<RuntimeWarmupAssets> {
  signal.throwIfAborted();
  // Map-review runs build their own deterministic plan from the compiled map.
  if ((!requested && !shouldSpeculate()) || resolveQaAssetProfile(window.location.search) !== null) {
    return { mapAssets: null, timedOut: false, dispose() {} };
  }
  const parsed = parseRuntimeUrlParams(window.location.search);
  const mobile = isMobileDevice();
  let disposed = false;
  let viewModel: WeaponViewModel | null = null;
  const stopped = () => disposed || signal.aborted;
  const result: RuntimeWarmupAssets = {
    mapAssets: null,
    timedOut: false,
    dispose() {
      disposed = true;
      clearTimeout(timeout);
      result.models?.dispose();
      viewModel?.dispose();
      viewModel = null;
    },
  };
  const timeout = setTimeout(() => { result.timedOut = true; }, RUNTIME_WARMUP_TIMEOUT_MS);
  const failed = (asset: string, error: unknown) => {
    if (!stopped()) {
      console.warn(`[runtime:warmup] failed to preload ${asset}: ${error instanceof Error ? error.message : String(error)}`);
    }
    return null;
  };

  // The map selects the material and model IDs. Bootstrap retries a failed map
  // before mounting UI. Keep the other requests alive through that retry.
  const mapLoad = loadMap(parsed.mapId).catch(() => null);
  const lobbyImages = allowLobbyImagesToFinish();
  if (parsed.floorMode === "pbr" && !mobile) {
    result.floorMaterials = Promise.all([FloorMaterialLibrary.load(FLOOR_MANIFEST_URL), mapLoad, lobbyImages])
      .then(async ([materials, map]) => {
        if (stopped() || !map) return null;
        await materials.preloadAllTextures(parsed.floorQuality, {
          ...(modelTextures ? { onTexture: modelTextures.enqueueSurface } : {}),
          materialIds: new Set(plannedFloorMaterialIds(map, null)),
        });
        return materials;
      }).catch(error => failed("floor textures", error));
  }

  if (parsed.wallMode === "pbr" && !mobile) {
    result.wallMaterials = Promise.all([WallMaterialLibrary.load(WALL_MANIFEST_URL), mapLoad, lobbyImages])
      .then(async ([materials, map]) => {
        if (stopped() || !map) return null;
        const wallQuality = parsed.floorQuality === "1k" ? "1k" : "2k";
        if (atmosphereAppliesTo(map.blockout.mapId) && STREET_ATMOSPHERE.palms.length) {
          preloadPalmMaterials(wallQuality);
          preloadPropMaps(QA_RENDERER_DIRECT_TEXTURE_URLS);
        }
        await materials.preloadAllTextures(wallQuality, {
          materialIds: new Set(plannedWallMaterialIds(map, null)),
        });
        return materials;
      }).catch(error => failed("wall textures", error));
  }

  if (parsed.vm) {
    result.viewModel = (async () => {
      try {
        viewModel = createAk47ViewModel();
        await viewModel.load();
        if (stopped()) return null;
        modelTextures?.enqueue(viewModel.viewModelScene);
        return viewModel;
      } catch (error) {
        viewModel?.dispose();
        viewModel = null;
        return failed("AK viewmodel", error);
      }
    })();
  }

  result.enemyVisualsReady = preloadEnemyVisualAssets().then(template => {
    if (stopped()) return false;
    modelTextures?.enqueue(template);
    return true;
  }).catch(error => {
    failed("enemy visuals", error);
    return false;
  });

  // Observe slow downloads without blocking the renderer or level assembly.
  void Promise.all([mapLoad, result.floorMaterials, result.wallMaterials, result.viewModel, result.enemyVisualsReady])
    .then(() => clearTimeout(timeout));

  try {
    result.mapAssets = await waitForStartup(mapLoad, signal);
    signal.throwIfAborted();
    if (result.mapAssets) {
      result.models = warmModelLibraries(result.mapAssets, parsed.spawn, mobile, modelTextures?.enqueue);
    }
    return result;
  } catch (error) {
    result.dispose();
    throw error;
  }
}
