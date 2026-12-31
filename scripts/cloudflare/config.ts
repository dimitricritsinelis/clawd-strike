import { bindings, defineWorker, exports, type InferEnv } from "@cloudflare/config/public";

// Match the public workers.dev name. Hyperdrive connects to the dedicated game database.
export function playConfig(hyperdriveId: string, revision: string, demos?: Record<string, { key: string; size: number }>) {
  if (!/^[a-f0-9]{32}$/.test(hyperdriveId)) throw new Error("Set HYPERDRIVE_ID to the game Hyperdrive ID.");
  return defineWorker({
    name: "play",
    compatibilityDate: "2026-12-28",
    compatibilityFlags: ["nodejs_compat"],
    workersDev: true,
    previewUrls: true,
    exports: {
      AgentLeague: exports.durableObject({ storage: "sqlite" }),
      AgentReplay: exports.durableObject({ storage: "sqlite" }),
    },
    assets: { runWorkerFirst: ["/api/*", ...Object.keys(demos ?? {})] },
    placement: { region: "aws:us-east-1" },
    observability: {
      enabled: true,
      redactQueryString: true,
      logs: { enabled: true, invocationLogs: false },
      traces: { enabled: true, headSamplingRate: 0.01 },
    },
    env: {
      ...(demos && {
        DEMO_MEDIA: bindings.r2({ name: "clawd-strike-media" }),
        DEMOS: bindings.json(demos),
      }),
      SCORES: bindings.hyperdrive({ id: hyperdriveId }),
      AGENT_LIMIT: bindings.rateLimit({ namespace: "481201", simple: { limit: 150, period: 10 } }),
      PRIVACY_HASH_SECRET: bindings.secret(),
      NODE_ENV: bindings.text("production"),
      CLAWD_RELEASE_SHA: bindings.text(revision),
    },
  });
}

export type PlayEnv = InferEnv<ReturnType<typeof playConfig>>;
