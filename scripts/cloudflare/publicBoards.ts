import {
  deriveSharedChampionBoardKey, parseSharedChampionGetResponse, parseSharedChampionRunFinishResponse, SITEWIDE_CHAMPION_BOARD_KEY,
  type SharedChampionGetResponse,
} from "../../apps/shared/highScore.js";
import { parseChampionReadIdentity } from "../../server/highScoreApi.js";
import { errorResponse, jsonResponse } from "../../server/http.js";

const MAX_AGE_MS = 15_000;

// Only anonymous GET results are reusable. Never cache live promises, HTTP
// objects, keys supplied by a caller, or the submission response itself.
export class PublicBoards {
  private readonly boards = new Map<string, { data: SharedChampionGetResponse; until: number }>();
  private generation = 0;

  async read(request: Request, load: () => Promise<Response>): Promise<Response> {
    const route = parseChampionReadIdentity(request);
    if (!route.valid) return errorResponse(400, "Invalid leaderboard.");
    if (request.method !== "GET" || request.headers.has("authorization") || request.headers.has("cookie")
      || request.headers.has("x-shared-champion-admin-token")) return load();
    const key = route.identity ? deriveSharedChampionBoardKey(route.identity) : SITEWIDE_CHAMPION_BOARD_KEY;
    const now = Date.now();
    const cached = this.boards.get(key);
    if (cached && cached.until > now) return jsonResponse(cached.data);
    const generation = this.generation;
    const response = await load();
    if (response.status !== 200 || response.headers.has("set-cookie")
      || response.headers.get("cache-control")?.includes("private")) return response;
    const raw = await response.clone().json().catch(() => null) as { champion?: unknown } | null;
    const data = parseSharedChampionGetResponse(raw);
    if (data && (raw?.champion === null || data.champion?.boardKey === key) && generation === this.generation) {
      this.boards.set(key, { data, until: now + MAX_AGE_MS });
    }
    return response;
  }

  async invalidateWinner(response: Response): Promise<void> {
    if (!response.ok) return;
    const result = parseSharedChampionRunFinishResponse(await response.clone().json().catch(() => null));
    if (result?.accepted && result.updated && result.champion) {
      this.generation++;
      this.boards.delete(result.champion.boardKey);
    }
  }
}
