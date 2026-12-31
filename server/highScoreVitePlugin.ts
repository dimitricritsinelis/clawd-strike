import { randomBytes } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Connect, Plugin, PreviewServer, ViteDevServer } from "vite";
import {
  handleSharedChampionStatsDailyRequest,
  handleSharedChampionStatsNamesRequest,
  handleSharedChampionStatsOverviewRequest,
  handleSharedChampionStatsRunsRequest,
} from "./highScoreAdminApi";
import { handleSharedChampionRequest } from "./highScoreApi";
import {
  handleSharedChampionRunCheckpointRequest, MAX_CHECKPOINT_BODY_BYTES, MAX_START_BODY_BYTES, MAX_RUN_BODY_BYTES,
  handleSharedChampionRunFinishRequest,
  handleSharedChampionRunStartRequest,
} from "./highScoreRunApi";
import { createInMemorySharedChampionStore } from "./highScoreStoreImpl";

import { handleAgentCourse, handleAgentRequest, AGENT_MAX_BYTES } from "./agent/api";
import { AGENT_COURSE_ENDPOINT } from "../apps/shared/agentRanked";
import { createMemoryAgentStore } from "./agent/store";

const ranked = createMemoryAgentStore();
const devStore = createInMemorySharedChampionStore();

type SharedChampionRouteHandler = (
  request: Request,
  store: typeof devStore,
) => Promise<Response>;

const routeHandlers = new Map<string, SharedChampionRouteHandler>([
  [AGENT_COURSE_ENDPOINT, async request => handleAgentCourse(request)],
  ["/api/agent", request => handleAgentRequest(request, ranked)],
  ["/api/high-score", handleSharedChampionRequest],
  ["/api/run/start", handleSharedChampionRunStartRequest],
  ["/api/run/checkpoint", handleSharedChampionRunCheckpointRequest],
  ["/api/run/finish", handleSharedChampionRunFinishRequest],
  ["/api/admin/stats/overview", handleSharedChampionStatsOverviewRequest],
  ["/api/admin/stats/runs", handleSharedChampionStatsRunsRequest],
  ["/api/admin/stats/names", handleSharedChampionStatsNamesRequest],
  ["/api/admin/stats/daily", handleSharedChampionStatsDailyRequest],
]);

async function readRequestBody(request: IncomingMessage): Promise<string | undefined> {
  if (request.method === "GET" || request.method === "HEAD") {
    return undefined;
  }

  const chunks: Buffer[] = [];
  const path = request.url?.split("?")[0];
  const limit = path === "/api/agent" ? AGENT_MAX_BYTES : path === "/api/run/checkpoint" ? MAX_CHECKPOINT_BODY_BYTES
    : path === "/api/run/start" ? MAX_START_BODY_BYTES : MAX_RUN_BODY_BYTES;
  let size = 0;
  for await (const chunk of request) {
    size += Buffer.byteLength(chunk);
    if (size > limit) throw new RangeError("Payload too large");
    if (typeof chunk === "string") {
      chunks.push(Buffer.from(chunk));
      continue;
    }
    chunks.push(chunk);
  }

  if (chunks.length === 0) return undefined;
  return Buffer.concat(chunks).toString("utf8");
}

async function toWebRequest(request: IncomingMessage): Promise<Request> {
  const body = await readRequestBody(request);
  const origin = `http://${request.headers.host ?? "127.0.0.1:5174"}`;
  const url = new URL(request.url ?? "/", origin);

  const init: RequestInit = {
    method: request.method ?? "GET",
    headers: request.headers as HeadersInit,
  };
  if (body) {
    init.body = body;
  }

  return new Request(url.toString(), init);
}

async function writeWebResponse(response: Response, rawResponse: ServerResponse): Promise<void> {
  rawResponse.statusCode = response.status;
  rawResponse.statusMessage = response.statusText;
  response.headers.forEach((value, key) => {
    rawResponse.setHeader(key, value);
  });
  const payload = Buffer.from(await response.arrayBuffer());
  rawResponse.end(payload);
}

export function createSharedChampionDevPlugin(): Plugin {
  function install(server: ViteDevServer | PreviewServer, preview = false) {
    server.middlewares.use(async (
      request: IncomingMessage,
      response: ServerResponse,
      next: Connect.NextFunction,
    ) => {
      const pathname = request.url ? new URL(request.url, "http://127.0.0.1").pathname : "";

      const handler = routeHandlers.get(pathname);
      if (!handler || (preview && pathname !== "/api/agent" && pathname !== AGENT_COURSE_ENDPOINT)) {
        next();
        return;
      }

      try {
        const webRequest = await toWebRequest(request);
        const webResponse = await handler(webRequest, devStore);
        await writeWebResponse(webResponse, response);
      } catch (error) {
        if (error instanceof RangeError && error.message === "Payload too large") {
          response.writeHead(413).end();
          return;
        }
        console.error("[shared-champion] dev middleware failed", error);
        response.statusCode = 500;
        response.setHeader("content-type", "application/json; charset=utf-8");
        response.setHeader("cache-control", "no-store");
        response.end(JSON.stringify({ error: "Shared champion dev middleware failed." }));
      }
    });
  }
  return {
    name: "shared-champion-dev-api",
    configureServer(server) { install(server); },
    configurePreviewServer(server) {
      // Vite preview sets NODE_ENV=production. Its local memory board needs a
      // fresh process-only key. No development key is accepted by the Worker.
      process.env.PRIVACY_HASH_SECRET = randomBytes(32).toString("hex");
      install(server, true);
    },
  };
}
