import {
  authorizeStatsAdminRequest,
} from "./highScoreSecurity.js";
import {
  parseListLimit,
  parseRunStatsFilters,
  parseStatsFilters,
  toDailyResponse,
  toNamesResponse,
  toOverviewResponse,
  toRunsResponse,
  type SharedChampionStatsDailyResponse,
  type SharedChampionStatsNamesResponse,
  type SharedChampionStatsOverviewResponse,
  type SharedChampionStatsRunsResponse,
} from "./highScoreStats.js";
import type { SharedChampionStore } from "./highScoreStoreImpl.js";
import { errorResponse, jsonResponse } from "./http.js";

function statsHandler<T>(query: (store: SharedChampionStore, url: URL) => Promise<T>) {
  return async (request: Request, store: SharedChampionStore | null): Promise<Response> => {
    if (request.method !== "GET") return errorResponse(405, "Method not allowed.");
    if (!store) {
      return errorResponse(503, "Shared champion storage is unavailable. Configure supported Postgres write/read env vars.");
    }
    const auth = authorizeStatsAdminRequest(request);
    if (auth.ok !== true) return errorResponse(auth.status, auth.error);

    try {
      return jsonResponse(await query(store, new URL(request.url)));
    } catch (error) {
      return errorResponse(400, error instanceof Error ? error.message : "Invalid stats query.");
    }
  };
}

export const handleSharedChampionStatsOverviewRequest = statsHandler<SharedChampionStatsOverviewResponse>(
  async (store, url) => {
    const filters = parseStatsFilters(url);
    return toOverviewResponse(await store.getStatsOverview(filters), filters);
  },
);

export const handleSharedChampionStatsRunsRequest = statsHandler<SharedChampionStatsRunsResponse>(
  async (store, url) => {
    const filters = parseRunStatsFilters(url);
    const { items, nextCursor } = await store.listRuns(filters);
    return toRunsResponse({ items, nextCursor, filters });
  },
);

export const handleSharedChampionStatsNamesRequest = statsHandler<SharedChampionStatsNamesResponse>(
  async (store, url) => {
    const filters = parseStatsFilters(url);
    const limit = parseListLimit(url);
    const items = await store.listNames(filters, limit);
    return toNamesResponse({ items, limit, filters, cursor: null, nextCursor: null });
  },
);

export const handleSharedChampionStatsDailyRequest = statsHandler<SharedChampionStatsDailyResponse>(
  async (store, url) => {
    const filters = parseStatsFilters(url);
    const limit = parseListLimit(url);
    const items = await store.listDaily(filters, limit);
    return toDailyResponse({ items, limit, filters, cursor: null, nextCursor: null });
  },
);
