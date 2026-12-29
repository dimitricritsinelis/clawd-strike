import { parseAnchorsSpec, parseBlockoutSpec, parseShotsSpec } from "./parseMapSpec";
import type { RuntimeMapAssets } from "./types";
import { fetchSceneMetadata } from "../../render/sceneDelivery";

async function fetchJson(url: string): Promise<unknown> {
  let response: Response;
  try {
    response = await fetchSceneMetadata(url);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`[map-load] ${url}: Network error: ${detail}`, { cause: error });
  }

  if (!response.ok) {
    throw new Error(`[map-load] ${url}: HTTP ${response.status} ${response.statusText}`.trim());
  }

  try {
    return await response.json();
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`[map-load] ${url}: Invalid JSON: ${detail}`, { cause: error });
  }
}

export async function loadMap(mapId: string): Promise<RuntimeMapAssets> {
  const mapSpecUrl = `/maps/${mapId}/map_spec.json`;
  const shotsUrl = `/maps/${mapId}/shots.json`;

  const [mapSpecJson, shotsJson] = await Promise.all([
    fetchJson(mapSpecUrl),
    fetchJson(shotsUrl),
  ]);

  try {
    return {
      blockout: parseBlockoutSpec(mapSpecJson, mapSpecUrl),
      anchors: parseAnchorsSpec(mapSpecJson, mapSpecUrl),
      shots: parseShotsSpec(shotsJson, shotsUrl),
    };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`[map-load] /maps/${mapId}/: ${detail}`, { cause: error });
  }
}
