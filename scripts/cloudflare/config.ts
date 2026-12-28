import { bindings, defineWorker, type InferEnv } from "@cloudflare/config/public";

// This target never owns a custom domain, a Vercel URL, or production scores.
export function stagingConfig(hyperdriveId: string, revision: string) {
  if (!/^[a-f0-9]{32}$/.test(hyperdriveId)) throw new Error("Set STAGING_HYPERDRIVE_ID to the staging Hyperdrive ID.");
  return defineWorker({
    name: "clawd-strike-staging",
    compatibilityDate: "2026-12-28",
    compatibilityFlags: ["nodejs_compat"],
    workersDev: true,
    previewUrls: false,
    assets: { runWorkerFirst: ["/api/*"] },
    placement: { region: "aws:us-east-1" },
    observability: {
      enabled: true,
      redactQueryString: true,
      logs: { enabled: true, invocationLogs: false },
      traces: { enabled: true, headSamplingRate: 0.01 },
    },
    env: {
      STAGING_DB: bindings.hyperdrive({ id: hyperdriveId }),
      PRIVACY_HASH_SECRET: bindings.secret(),
      NODE_ENV: bindings.text("production"),
      CLAWD_RELEASE_SHA: bindings.text(revision),
    },
  });
}

export type StagingEnv = InferEnv<ReturnType<typeof stagingConfig>>;
