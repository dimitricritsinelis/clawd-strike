import { FACADE_MANIFEST_URL, PROP_MANIFEST_URL } from "../assetManifests";
import type { RuntimeMapAssets } from "../map/spec/types";
import { compiledPrefabModelIds, plannedPropModelIds } from "../qa/assetReadiness";
import { PropModelLibrary, type PropModelLoadOptions } from "../render/models/PropModelLibrary";
import type { RuntimeSpawnId } from "../utils/UrlParams";

export function facadeModelIds({ blockout }: RuntimeMapAssets): Set<string> {
  return new Set([
    ...(blockout.sectionModels ?? []).map(section => section.modelId),
    ...(blockout.authoredPlacements ?? []).map(placement => placement.modelId),
  ]);
}

// Positions here are design coordinates (X/Y on the ground, yaw 0 points north).
// Schedule near and forward-facing models first. A model can appear at many
// locations, so use its closest placement. No change to the set that renders.
function spawnPriorities({ blockout }: RuntimeMapAssets, spawn: RuntimeSpawnId): Map<string, number> {
  const priority = new Map<string, number>();
  const origin = blockout.authoredSpawns?.find(s =>
    s.kind === "player" && (s.id.includes(`SPAWN_${spawn}`) || s.zoneId.includes(`SPAWN_${spawn}`)));
  if (!origin) return priority;

  const { x: startX, y: startY } = origin;
  const yaw = origin.yawDeg * Math.PI / 180;
  const forwardX = Math.sin(yaw), forwardY = Math.cos(yaw);
  function rank(id: string, x: number, y: number) {
    const dx = x - startX, dy = y - startY;
    const forward = dx * forwardX + dy * forwardY;
    const lateral = Math.abs(dx * forwardY - dy * forwardX);
    const cost = Math.hypot(dx, dy) + lateral + Math.max(0, -forward);
    priority.set(id, Math.min(priority.get(id) ?? Infinity, cost));
  }
  for (const section of blockout.sectionModels ?? []) {
    rank(section.modelId, section.origin.x + section.sizeM.width / 2, section.origin.y + section.sizeM.depth / 2);
  }
  for (const { modelId, position } of blockout.authoredPlacements ?? []) {
    rank(modelId, position.x, position.y);
  }
  for (const { runtime, position } of blockout.dressingPlacements ?? []) {
    if (runtime.mode === "model") rank(runtime.id, position.x, position.y);
    for (const id of compiledPrefabModelIds(runtime.id)) rank(id, position.x, position.y);
  }
  return priority;
}

/** Begin both libraries when the map arrives. A failed speculative pack is
 * retried by the normal launch path. Never reuse libraries after teardown. */
export function warmModelLibraries(
  map: RuntimeMapAssets, spawn: RuntimeSpawnId, mobile: boolean,
  { onModel, facadeNormals, headlessAgent = false }: Pick<PropModelLoadOptions, "onModel" | "facadeNormals" | "headlessAgent"> = {},
) {
  const abort = new AbortController();
  const propIds = new Set(plannedPropModelIds(map, !mobile));
  const ids = facadeModelIds(map);
  const shared = {
    priority: spawnPriorities(map, spawn),
    headlessAgent,
    ...(onModel ? { onModel } : {}),
    signal: abort.signal,
  };
  const props = PropModelLibrary.load(PROP_MANIFEST_URL, {
    ...shared, modelIds: propIds, concurrency: mobile ? 1 : 2,
  }).catch(() => null);
  const facades = ids.size
    ? PropModelLibrary.load(FACADE_MANIFEST_URL, {
      ...shared, modelIds: ids, concurrency: mobile ? 2 : 4,
      ...(!mobile && facadeNormals ? { facadeNormals } : {}),
    }).catch(() => null)
    : Promise.resolve(null);

  const ready = Promise.all([props, facades]).then(([props, facades]) => ({ props, facades }));
  const release = () => {
    abort.abort();
    void props.then(library => library?.dispose());
    void facades.then(library => library?.dispose());
  };

  let owned = true;
  return {
    // Prop geometry can be prepared before the larger facade pack finishes.
    // The warmup still owns both libraries until claim() succeeds.
    props,
    claim(signal?: AbortSignal) {
      if (!owned) return null;
      owned = false;
      if (!signal) return ready;
      // A player switching modes must not wait on an abandoned decode.
      return new Promise<Awaited<typeof ready>>((resolve, reject) => {
        const cancel = () => {
          release();
          reject(signal.reason);
        };
        if (signal.aborted) return cancel();
        signal.addEventListener("abort", cancel, { once: true });
        void ready.then(result => {
          signal.removeEventListener("abort", cancel);
          resolve(result);
        });
      });
    },
    dispose() {
      if (!owned) return;
      owned = false;
      release();
    },
  };
}
