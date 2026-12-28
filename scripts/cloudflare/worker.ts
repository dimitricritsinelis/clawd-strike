/// <reference types="@cloudflare/workers-types" />
import type { StagingEnv } from "./config.js";
import { handleStagingApi } from "../../server/cloudflareApi.js";
import { responseHeaders } from "./headers.js";

export default {
  async fetch(request, env, ctx): Promise<Response> {
    const response = await handleStagingApi(request, env.STAGING_DB.connectionString, task => ctx.waitUntil(task));
    for (const [key, value] of responseHeaders(env.CLAWD_RELEASE_SHA)) {
      response.headers.set(key, value);
    }
    response.headers.set("Cache-Control", "no-store");
    return response;
  },
} satisfies ExportedHandler<StagingEnv>;
