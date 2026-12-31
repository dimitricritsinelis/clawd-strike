import { FloorMaterialLibrary } from "../render/materials/FloorMaterialLibrary";
import { WallMaterialLibrary } from "../render/materials/WallMaterialLibrary";
import { PropModelLibrary } from "../render/models/PropModelLibrary";
import { FACADE_MANIFEST_URL, FLOOR_MANIFEST_URL, PROP_MANIFEST_URL, WALL_MANIFEST_URL } from "../assetManifests";
import { plannedFloorMaterialIds, plannedPropModelIds, plannedWallMaterialIds,
  qaFloorMaterialRequestId, qaPropModelRequestId, qaWallMaterialRequestId,
  type QaAssetPlan, type QaAssetReadinessTracker } from "../qa/assetReadiness";
import { facadeModelIds } from "./modelWarmup";
import type { RuntimeMapAssets } from "../map/spec/types";
import type { RuntimeWarmupAssets } from "../warmup";
import type { RuntimeFloorQuality, RuntimeUrlParams } from "../utils/UrlParams";

export async function loadRuntimeMaterials({
  runtimeParams, mobile, warmupAssets, mapAssets, headlessAgent = false,
  qaAssetPlan, qaAssetTracker, effectiveFloorQuality, appendWarning, signal,
}: {
  runtimeParams: RuntimeUrlParams;
  headlessAgent?: boolean;
  mobile: boolean;
  warmupAssets: Pick<RuntimeWarmupAssets, "floorMaterials" | "wallMaterials" | "models"> | null;
  mapAssets: RuntimeMapAssets;
  qaAssetPlan: QaAssetPlan | null;
  qaAssetTracker: QaAssetReadinessTracker | null;
  effectiveFloorQuality: RuntimeFloorQuality;
  appendWarning: (message: string) => void;
  signal?: AbortSignal;
}) {
  let resolvedFloorMode = runtimeParams.floorMode;
  if (mobile) {
    resolvedFloorMode = "blockout";
  }
  let floorMaterials = warmupAssets?.floorMaterials ? await warmupAssets.floorMaterials : null;
  signal?.throwIfAborted();
  const qaFloorRequestIds = qaAssetPlan?.floorMaterialIds.map(qaFloorMaterialRequestId) ?? [];
  if (resolvedFloorMode === "pbr") {
    try {
      if (qaAssetTracker && qaAssetPlan) {
        for (const requestId of qaFloorRequestIds) qaAssetTracker.start(requestId);
        const floorIds = new Set(qaAssetPlan.floorMaterialIds);
        floorMaterials = await FloorMaterialLibrary.load(FLOOR_MANIFEST_URL, {
          materialIds: floorIds,
          requestObserver: qaAssetTracker.observer,
        });
        const resolutions = await floorMaterials.preloadAllTextures(effectiveFloorQuality, {
          materialIds: floorIds,
          allowUpscale: false,
          requestObserver: qaAssetTracker.observer,
        });
        qaAssetTracker.addResolvedTextures(resolutions.map((resolution) => ({
          kind: "floor",
          materialId: resolution.materialId,
          requestedTier: resolution.requestedQuality,
          resolvedTier: resolution.resolvedQuality,
          urls: resolution.urls,
        })));
        for (const requestId of qaFloorRequestIds) qaAssetTracker.complete(requestId);
      } else if (!floorMaterials) {
        floorMaterials = await FloorMaterialLibrary.load(FLOOR_MANIFEST_URL, { headlessAgent });
        signal?.throwIfAborted();
        await floorMaterials.preloadAllTextures(effectiveFloorQuality, {
          materialIds: new Set(plannedFloorMaterialIds(mapAssets, null)),
        });
      }
    } catch (error) {
      signal?.throwIfAborted();
      if (qaAssetTracker) {
        for (const requestId of qaFloorRequestIds) qaAssetTracker.fail(requestId, error);
        qaAssetTracker.fail("floor-material-pack", error);
        throw new Error(
          `[qa-assets] floor material pack failed; capture is blocked: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
      floorMaterials = null;
      resolvedFloorMode = "blockout";
      appendWarning(
        `Failed to load floor PBR pack. Falling back to blockout floors.\n${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  signal?.throwIfAborted();
  let resolvedWallMode = runtimeParams.wallMode;
  if (mobile) {
    resolvedWallMode = "blockout";
  }
  let wallMaterials = warmupAssets?.wallMaterials ? await warmupAssets.wallMaterials : null;
  signal?.throwIfAborted();
  const qaWallRequestIds = qaAssetPlan?.wallMaterialIds.map(qaWallMaterialRequestId) ?? [];
  if (resolvedWallMode === "pbr") {
    try {
      const wallQuality = effectiveFloorQuality === "1k" ? "1k" : "2k";
      if (qaAssetTracker && qaAssetPlan) {
        for (const requestId of qaWallRequestIds) qaAssetTracker.start(requestId);
        const wallIds = new Set(qaAssetPlan.wallMaterialIds);
        wallMaterials = await WallMaterialLibrary.load(WALL_MANIFEST_URL, {
          materialIds: wallIds,
          requestObserver: qaAssetTracker.observer,
        });
        const resolutions = await wallMaterials.preloadAllTextures(wallQuality, {
          materialIds: wallIds,
          allowUpscale: false,
          requestObserver: qaAssetTracker.observer,
        });
        qaAssetTracker.addResolvedTextures(resolutions.map((resolution) => ({
          kind: "wall",
          materialId: resolution.materialId,
          requestedTier: resolution.requestedQuality,
          resolvedTier: resolution.resolvedQuality,
          urls: resolution.urls,
        })));
        for (const requestId of qaWallRequestIds) qaAssetTracker.complete(requestId);
      } else if (!wallMaterials) {
        wallMaterials = await WallMaterialLibrary.load(WALL_MANIFEST_URL, { headlessAgent });
        signal?.throwIfAborted();
        await wallMaterials.preloadAllTextures(wallQuality, {
          materialIds: new Set(plannedWallMaterialIds(mapAssets, null)),
        });
      }
    } catch (error) {
      signal?.throwIfAborted();
      if (qaAssetTracker) {
        for (const requestId of qaWallRequestIds) qaAssetTracker.fail(requestId, error);
        qaAssetTracker.fail("wall-material-pack", error);
        throw new Error(
          `[qa-assets] wall material pack failed; capture is blocked: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
      wallMaterials = null;
      resolvedWallMode = "blockout";
      appendWarning(
        `Failed to load wall PBR pack. Falling back to blockout walls.\n${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  signal?.throwIfAborted();
  const warmed = qaAssetTracker ? null : await warmupAssets?.models?.claim(signal);
  let propModels = warmed?.props ?? null;
  let facadeModels = warmed?.facades ?? null;
  const qaPropRequestIds = qaAssetPlan?.propModelIds.map(qaPropModelRequestId) ?? [];
  try {
    if (qaAssetTracker && qaAssetPlan) {
      for (const requestId of qaPropRequestIds) qaAssetTracker.start(requestId);
      propModels = await PropModelLibrary.load(PROP_MANIFEST_URL, {
        modelIds: new Set(qaAssetPlan.propModelIds),
        concurrency: 4,
        requestObserver: qaAssetTracker.observer,
      });
      for (const requestId of qaPropRequestIds) qaAssetTracker.complete(requestId);
    } else if (!propModels) {
      // Mobile has never loaded the R8 wall-foot clutter models; buildR8Clutter
      // skips records whose model is absent.
      signal?.throwIfAborted();
      propModels = await PropModelLibrary.load(PROP_MANIFEST_URL, {
        modelIds: new Set(plannedPropModelIds(mapAssets, !mobile)),
        headlessAgent,
        concurrency: mobile ? 1 : 2,
        ...(signal ? { signal } : {}),
      });
    }
  } catch (error) {
    // claim() handed off both packs. If a retry is interrupted, bootstrap
    // never receives the successful sibling to release it.
    if (signal?.aborted) facadeModels?.dispose();
    signal?.throwIfAborted();
    if (qaAssetTracker) {
      for (const requestId of qaPropRequestIds) qaAssetTracker.fail(requestId, error);
      qaAssetTracker.fail("prop-model-pack", error);
      throw new Error(
        `[qa-assets] prop model pack failed; capture is blocked: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
    appendWarning(
      `Failed to load the CC0 bazaar prop pack. Final-mode map readiness will fail rather than render placeholders.\n${error instanceof Error ? error.message : String(error)}`,
    );
  }

  // Authored section and facade GLBs render every frontage. Loaded on every
  // profile (mobile included); without them the map falls back to flat
  // blockout walls. Collision never depends on these models.
  const facadeIds = facadeModelIds(mapAssets);
  if (facadeIds.size > 0 && !facadeModels) {
    try {
      signal?.throwIfAborted();
      facadeModels = await PropModelLibrary.load(FACADE_MANIFEST_URL, {
        modelIds: facadeIds,
        headlessAgent,
        concurrency: mobile && !qaAssetTracker ? 2 : 4,
        ...(signal ? { signal } : {}),
        ...(qaAssetTracker ? { requestObserver: qaAssetTracker.observer } : {}),
      });
    } catch (error) {
      if (signal?.aborted || qaAssetTracker) propModels?.dispose();
      signal?.throwIfAborted();
      const message = error instanceof Error ? error.message : String(error);
      if (qaAssetTracker) {
        throw new Error(`[qa-assets] facade model pack failed; capture is blocked: ${message}`);
      }
      console.error(`[runtime:boot] authored facade models failed to load; rendering flat blockout walls: ${message}`);
      appendWarning(`Failed to load the authored facade models. Falling back to flat blockout walls.\n${message}`);
      wallMaterials = null;
      resolvedWallMode = "blockout";
    }
  }
  return { resolvedFloorMode, resolvedWallMode, floorMaterials, wallMaterials, propModels, facadeModels };
}
