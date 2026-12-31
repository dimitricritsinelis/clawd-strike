// Inspect by default. A write requires the same explicit UUID twice.
import { parseArgs } from "node:util";
import { Pool } from "pg";
import { loadEnv } from "./lib/envFile.js";
import { resolveSharedChampionReconcileConnectionString, resolveSslConfig } from "../../server/store/connection.js";
import { reviewHumanRecord } from "../../server/store/review.js";
import { databaseErrorCode } from "../../server/http.js";

const usage = `Review Human scores in a private operator terminal
  --list                                      Latest pending decisions (read-only)
  --run <uuid>                                Inspect evidence (read-only)
  --run <uuid> --approve --confirm <uuid>     Promote if still strictly higher
  --run <uuid> --decline --confirm <uuid>     Preserve history without promotion
Optional --env-file <path> selects a protected operator environment file.`;

async function main() {
  const { values } = parseArgs({
    args: process.argv.slice(2).filter(v => v !== "--"),
    options: {
      help: { type: "boolean", short: "h" }, list: { type: "boolean" }, run: { type: "string" },
      approve: { type: "boolean" }, decline: { type: "boolean" }, confirm: { type: "string" },
      "env-file": { type: "string" },
    },
  });
  if (values.help) { console.log(usage); return; }
  const write = values.approve || values.decline;
  const run = values.run;
  if ((values.approve && values.decline) || (values.list && (run || write)) ||
      (!values.list && (!run || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(run))) ||
      (write ? values.confirm !== run : values.confirm !== undefined)) {
    console.error(usage);
    process.exitCode = 1;
    return;
  }
  const connectionString = resolveSharedChampionReconcileConnectionString(loadEnv(values["env-file"] ?? null));
  const pool = new Pool({ connectionString, ssl: resolveSslConfig(connectionString), max: 1, connectionTimeoutMillis: 5000 });
  try {
    const result = values.list
      ? (await pool.query(`SELECT run_id, profile_id, score, review_reason, ended_at
            FROM shared_champion_runs WHERE review_status='pending' AND control_mode='human'
            ORDER BY ended_at DESC, run_id LIMIT 50`)).rows
      : await reviewHumanRecord(pool, run!, values.approve ? "approve" : values.decline ? "decline" : "inspect");
    console.log(JSON.stringify(result, null, 2));
  } finally { await pool.end(); }
}

main().catch(error => {
  // Never print a database error or unknown command-line value.
  console.error("Human record review failed. Check target, role, pending status and evidence.", databaseErrorCode(error));
  process.exitCode = 1;
});
