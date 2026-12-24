import { FloorMaterialLibrary } from "./render/materials/FloorMaterialLibrary";
import { preloadEnemyVisualAssets } from "./enemies/EnemyVisual";
import { isMobileDevice } from "./input/MobileDetect";
import { loadMap } from "./map/spec/loadMap";
import type { RuntimeMapAssets } from "./map/spec/types";
import { WallMaterialLibrary } from "./render/materials/WallMaterialLibrary";
import { parseRuntimeUrlParams } from "./utils/UrlParams";
import { createAk47ViewModel, type WeaponViewModel } from "./weapons/Ak47AnimatedViewModel";
import { plannedFloorMaterialIds, plannedWallMaterialIds, resolveQaAssetProfile } from "./qa/assetReadiness";
import { FLOOR_MANIFEST_URL, WALL_MANIFEST_URL } from "./assetManifests";
import { warmModelLibraries } from "./bootstrap/modelWarmup";
import { shouldSpeculate } from "./bootstrap/speculation";
import { waitForWarmupBeforeDeadline } from "./bootstrap/warmupDeadline";

// Bound speculative prefetch; bootstrap still owns required asset loading.
const RUNTIME_WARMUP_TIMEOUT_MS = 20_000;

export type RuntimeWarmupAssets = {
  mapAssets: RuntimeMapAssets | null;
  models?: ReturnType<typeof warmModelLibraries>;
  floorMaterials: FloorMaterialLibrary | null;
  wallMaterials: WallMaterialLibrary | null;
  viewModel: WeaponViewModel | null;
  enemyVisualsReady: boolean;
  timedOut: boolean;
};

function createEmptyWarmupAssets(timedOut: boolean): RuntimeWarmupAssets {
  return {
    mapAssets: null,
    floorMaterials: null,
    wallMaterials: null,
    viewModel: null,
    enemyVisualsReady: false,
    timedOut,
  };
}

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

async function performWarmup(search: string, result: RuntimeWarmupAssets): Promise<RuntimeWarmupAssets> {
  const parsed = parseRuntimeUrlParams(search);
  // Map-review runs build a dependency plan only after the compiled map is
  // available. Starting broad gameplay warmup here would defeat that plan and
  // reintroduce enemy/viewmodel failure modes into deterministic captures.
  if (resolveQaAssetProfile(search) !== null) {
    return createEmptyWarmupAssets(false);
  }
  const mobile = isMobileDevice();
  let floorMaterials: FloorMaterialLibrary | null = null;
  let wallMaterials: WallMaterialLibrary | null = null;
  let viewModel: WeaponViewModel | null = null;
  let enemyVisualsReady = false;
  const warmupTasks: Promise<void>[] = [];

  // The map decides which floor and wall materials to preload; bootstrap reuses
  // it. On failure bootstrap loads it again and reports the error.
  const mapLoad = loadMap(parsed.mapId);
  warmupTasks.push(mapLoad.then((assets) => {
    // Do not hold up the initial handoff on whole-map model downloads.
    // The boot loader waits for these same requests when it needs the scene.
    if (result.timedOut) return;
    result.mapAssets = assets;
    result.models = warmModelLibraries(assets, parsed.spawn, mobile);
  }, () => undefined));

  // Mobile always renders blockout floors and walls.
  const lobbyImages = allowLobbyImagesToFinish();
  if (parsed.floorMode === "pbr" && !mobile) {
    warmupTasks.push((async () => {
      try {
        floorMaterials = await FloorMaterialLibrary.load(FLOOR_MANIFEST_URL);
        await lobbyImages;
        await floorMaterials.preloadAllTextures(parsed.floorQuality, {
          materialIds: new Set(plannedFloorMaterialIds(await mapLoad)),
        });
      } catch (error) {
        floorMaterials = null;
        console.warn(
          `[runtime:warmup] failed to preload floor textures: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    })());
  }

  if (parsed.wallMode === "pbr" && !mobile) {
    warmupTasks.push((async () => {
      try {
        const wallQuality = parsed.floorQuality === "1k" ? "1k" : "2k";
        wallMaterials = await WallMaterialLibrary.load(WALL_MANIFEST_URL);
        await lobbyImages;
        await wallMaterials.preloadAllTextures(wallQuality, {
          materialIds: new Set(plannedWallMaterialIds(await mapLoad)),
        });
      } catch (error) {
        wallMaterials = null;
        console.warn(
          `[runtime:warmup] failed to preload wall textures: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    })());
  }

  if (parsed.vm) {
    warmupTasks.push((async () => {
      let warmedViewModel: WeaponViewModel | null = null;
      try {
        warmedViewModel = createAk47ViewModel();
        await warmedViewModel.load();
        viewModel = warmedViewModel;
        warmedViewModel = null;
      } catch (error) {
        warmedViewModel?.dispose();
        viewModel = null;
        console.warn(
          `[runtime:warmup] failed to preload AK viewmodel: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    })());
  }

  warmupTasks.push((async () => {
    try {
      await preloadEnemyVisualAssets();
      enemyVisualsReady = true;
    } catch (error) {
      enemyVisualsReady = false;
      console.warn(
        `[runtime:warmup] failed to preload enemy visuals: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  })());

  await Promise.all(warmupTasks);

  return {
    ...result,
    floorMaterials,
    wallMaterials,
    viewModel,
    enemyVisualsReady,
    timedOut: false,
  };
}

export function disposeWarmupAssets(assets: RuntimeWarmupAssets | null): void {
  assets?.models?.dispose();
  assets?.viewModel?.dispose();
}

export async function warmupRuntimeAssets(
  { requested = false } = {},
): Promise<RuntimeWarmupAssets> {
  if (!requested && !shouldSpeculate()) return createEmptyWarmupAssets(false);
  const partial = createEmptyWarmupAssets(false);
  const timeoutResult = await waitForWarmupBeforeDeadline(
    performWarmup(window.location.search, partial),
    RUNTIME_WARMUP_TIMEOUT_MS,
    (assets) => {
      // Bootstrap has already taken the fallback path and will load its own
      // weapon. The late speculative model has no owner. Floor/wall textures
      // and enemy templates use shared caches that bootstrap still reuses.
      assets.viewModel?.dispose();
    },
  );

  if (timeoutResult === null) {
    console.warn(`[runtime:warmup] timed out after ${RUNTIME_WARMUP_TIMEOUT_MS}ms; continuing runtime startup`);
    // A slow weapon or material must not restart already-running model work.
    // The caller owns the models, including disposal of an abandoned launch.
    partial.timedOut = true;
    return partial;
  }

  return timeoutResult;
}
