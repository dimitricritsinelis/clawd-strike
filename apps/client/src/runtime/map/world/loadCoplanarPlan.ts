import { isMobileDevice } from "../../input/MobileDetect";
import { resolveRuntimeSeed } from "../../utils/Rng";
import { coplanarPlans } from "./coplanarPlans";

/** Fetch alongside world assembly. Never wait for an optional optimization. */
export function loadCoplanarPlan(mapId: string, seedOverride: number | null, signal?: AbortSignal) {
  const pending: { plan?: Uint32Array } = {};
  if (!coplanarPlans || typeof DecompressionStream === "undefined" || mapId !== "bazaar-map"
    || resolveRuntimeSeed(mapId, seedOverride) !== resolveRuntimeSeed(mapId, null)) return pending;

  const url = isMobileDevice() ? coplanarPlans.mobile : coplanarPlans.desktop;
  void fetch(url, { signal: signal ?? null }).then(async response => {
    if (!response.ok || !response.body) return;
    const stream = response.body.pipeThrough(new DecompressionStream("gzip"));
    pending.plan = new Uint32Array(await new Response(stream).arrayBuffer());
  }).catch(() => {
    // Missing, late, cancelled and corrupt plans leave the live search intact.
  });
  return pending;
}
