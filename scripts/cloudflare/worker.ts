/// <reference types="@cloudflare/workers-types" />
import type { PlayEnv } from "./config.js";
import { handleCloudflareApi } from "../../server/cloudflareApi.js";
import { responseHeaders } from "./headers.js";

export default {
  async fetch(request, env, ctx): Promise<Response> {
    const response = await handleCloudflareApi(request, env.SCORES.connectionString, task => ctx.waitUntil(task));
    for (const [key, value] of responseHeaders(env.CLAWD_RELEASE_SHA)) {
      response.headers.set(key, value);
    }
    response.headers.set("Cache-Control", "no-store");
    return response;
  },
} satisfies ExportedHandler<PlayEnv>;
