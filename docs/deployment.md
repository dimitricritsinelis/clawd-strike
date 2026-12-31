# Deployment and operations

[Play Clawd Strike](https://play.clawdstrike.workers.dev/) is served by the Cloudflare Worker `play`. The account subdomain is `clawdstrike`. Native static assets serve the game, captions and 1080p videos. The Worker handles the API and optionally streams the 1440p demo from private R2. [Configuration](../scripts/cloudflare/config.ts) · [Package builder](../scripts/cloudflare/build.ts) · [API adapter](../server/cloudflareApi.ts)

## From pull request to production

1. GitHub tests each pull request with a disposable PostgreSQL instance, the browser suite and a built Human launch. CI also validates a Cloudflare package offline with a placeholder database ID. It has no deployment credentials.
2. Merge after the required `build` check passes. Wait for the push CI run on main. Use a clean checkout with Node 22, pnpm 10.28.2, the authenticated GitHub CLI and the Cloudflare CLI (tested with `cf` 1.4.0). Check that `cf` selects the game account. After release approval, prepare the [1440p videos](#1440p-demo-videos) only when enabling R2 or updating either R2 object. Then run the commands below.
3. The [release command](../scripts/cloudflare/release.mjs) checks main and CI, packages the game, uploads a candidate without assigning traffic and verifies its revision, training course, leaderboards, public guide, gameplay and, when enabled, both [1440p videos](#1440p-demo-videos). Version URLs must be enabled. They share live bindings, so never run synthetic score finishes, migrations or load tests against them. The gameplay check starts a session and fires.
4. Only the verified version is promoted, after checking that neither main nor the current deployment changed during testing. Confirm the live revision and scoreboard. GitHub continues the scheduled [uptime](../.github/workflows/uptime.yml) and [gameplay](../.github/workflows/public-agent-smoke.yml) checks. Releasing from an authenticated machine keeps long-lived hosting tokens out of CI.

```sh
pnpm install --frozen-lockfile
pnpm cloudflare:release
```

For diagnosis, `pnpm cloudflare:build` takes `HYPERDRIVE_ID` and builds the Vite client and the Worker. `cf deploy --prebuilt --dry-run` inspects the result. Never deploy the CI placeholder. Cloudflare Build Output v1 lets the game keep its existing Vite build and lets the server use the Workers-compatible PostgreSQL driver. Shared headers are read from `vercel.json`, which also disables automatic Vercel builds.

### 1440p demo videos

A deployment without R2 continues to serve 1080p. The release script passes `DEMO_R2=0` to both Vite and the package builder until you opt in. After the first R2 release it automatically detects the live `DEMO_MEDIA` binding and passes `DEMO_R2=1` to both steps. A mismatched bucket stops the release.

Both 1440p encodes exceed the [25 MiB static asset limit](https://developers.cloudflare.com/workers/platform/limits/#static-assets). They are always excluded from the Worker’s static assets. Keep the R2 bucket `clawd-strike-media` private. The `DEMO_MEDIA` binding streams only the two URLs in the release’s `DEMOS` manifest, including byte ranges for seeking. The [package builder](../scripts/cloudflare/build.ts) maps each URL to the file’s SHA-256 digest plus `.mp4`. The 1080p videos and captions remain static. Local Vite serves all files directly.

For an authorized 1440p rollout, create the bucket once with `cf r2 buckets create --name clawd-strike-media`. From the verified checkout, run the following for new or changed movies only. Add `--dry-run` to preview each command without uploading.

```sh
for file in apps/client/public/agent-demo.1440.mp4 apps/client/public/agent-demo.1440.av1.mp4; do
  key=$(node -e 'process.stdout.write(require("node:crypto").createHash("sha256").update(require("node:fs").readFileSync(process.argv[1])).digest("hex"))' "$file") || exit 1
  cf r2 objects put "$key.mp4" --bucket-name clawd-strike-media --file "$file" --content-type video/mp4 || exit 1
done
```

After both uploads, run `DEMO_R2=1 pnpm cloudflare:release` for the first 1440p release. Subsequent releases use the normal command. The release checks each candidate’s first 32 bytes, full length, media type, ETag and revision before promotion. Retain the older objects so a rollback keeps working. Unrelated releases reuse the same objects.

### Recovery

Keep the previous Worker version ID from the release log. If a rollout fails after promotion, restore that verified version in Workers & Pages under Deployments. Check the homepage, `/api/high-score` and gameplay again. Verify the guide from the exact revision in `X-Clawd-Revision`. A version rollback does not change the database or reverse migrations. Retain compatible APIs and schema changes for open tabs. In-flight asset downloads may need a page reload across a rollout.

The former Vercel game is paused and disconnected from GitHub. Its original Neon database is closed to new connections and defaults to read-only. It is a historical recovery copy. Never resume old writes or point traffic back to it. The separate museum remains on Vercel with its own deployment cleanup and checks.

## Database and server environment

The live `play` Worker connects through its `SCORES` binding to Hyperdrive `clawd-strike-production`. It uses the restricted `clawd_production_api` role on the `clawdstrike_production` database in the Neon project `clawd-strike-production`, branch `main` (PostgreSQL 16, AWS us-east-1). **These are live player records.** Use a disposable local database for tests. Pre-cutover rows remain in a separate private schema.

For authorized maintenance use the Neon CLI profile `clawd-strike-production`. The managed administrator login `clawdstrike_staging_owner` is the only naming exception. **It owns production data.** Neon prevented an in-place administrator rename. Retain that identity to preserve object ownership, grants and existing administrative access. Never bind this login to a Worker.

Releases follow the Hyperdrive ID already bound to the live Worker. The release script verifies the production names and disabled query caching before packaging. If these checks fail, verify the live binding and database identity before updating the release configuration. A name match by itself cannot establish that a database holds the current player history.

- Keep query caching disabled. Token claims, limits and immediate readbacks require consistent state. The Worker opens a request-scoped pool and closes it after responding. Only the restricted gameplay role is bound. Apply schema changes with a separate owner connection before releasing dependent code.
- Keep `PRIVACY_HASH_SECRET` in Worker secrets. Reuse it across versions. Public submissions default to enabled. The game API has no admin routes. Use the private database tools for reporting.
- Vite development uses an in-memory store. [Connection selection](../server/store/connection.ts) for authorized offline maintenance prefers `POSTGRES_URL_NON_POOLING`, `DATABASE_URL_UNPOOLED`, then the write settings. Use a disposable local database for [integration tests](development.md#real-postgresql-integration).
- Inspect options with `pnpm <command> -- --help`. `db:export` creates a private audit workbook, `db:reconcile` writes schema and data changes and `db:validate-constraints` validates constraints. Confirm the target and backup before any writes. Never commit private exports or connection details.

## Run history upgrade

Before deploying the updated game to a database with restricted gameplay permissions, apply the following as the schema owner. The standard [schema maintenance](../server/store/sql.ts) includes both changes on owner-managed installs. Check that the gameplay role can insert and read both columns. Existing table-wide grants cover new columns.

```sql
ALTER TABLE shared_champion_runs
  ADD COLUMN IF NOT EXISTS buff_usage JSONB,
  ADD COLUMN IF NOT EXISTS extra_kills INTEGER CHECK (extra_kills BETWEEN 0 AND kills);
```

Accepted finishes include these values in the same insert as the score. Private run history and audit exports expose the summary. Compare `buff_usage->'byType'->'berserker'` and `buff_usage->>'longestFivePlusMs'` across matching profiles and revisions. SQL null means unavailable data. `extra_kills` counts enemies beyond the first on each multi-kill shot.

New human tokens last six hours from issue. Previously issued sessions retain their original expiry. Deploy the server and matching client together to keep profile validation in sync. A rejected finish with no stored summary cannot be reconstructed from the token.

### Human score admission and recovery

Before publishing the new Human handlers, confirm the live binding and a restorable backup, then run [human-run-upgrade.sql](../server/store/human-run-upgrade.sql) as schema owner on the existing v5 database. Use one transaction with a short lock timeout and include these grants.

```sql
GRANT SELECT, INSERT, UPDATE, DELETE
  ON shared_champion_rate_limits, shared_champion_rejections
  TO clawd_production_api;
```

The upgrade adds columns, indexes and compact rolling quota and rejection tables. It imports reservations visible at migration time. An older Worker can still write the old log between migration and cutover. For strict continuity, drain legacy submissions for a full rolling minute before opening the new path. It preserves prior runs, old receipts and active tokens. If grants are column-specific, verify that gameplay can read and update the new token columns and insert all history columns. The gameplay role needs no DDL or UPDATE on history. Use a separate operator role for decisions. Verify backups on disposable infrastructure before cutover. On rollback leave the additions in place. The previous code cannot enforce new receipt or review semantics, so pause competitive writes if rollback would compromise them.

The Human client requests a ticket during countdown or restart. Combat can wait up to two extra seconds. An unavailable start leaves that entire life local and displays a notice. QA, nonstandard starting conditions, automation, damage protection and practice kits remain unranked. The server independently binds the ticket to a valid map, name, profile and tuning revision. It validates timing, shot and kill counts and recomputes the score. A declaration of the correct setup cannot establish which client actually ran.

A Human submission claims its token, saves the validated history, updates an eligible record and writes the audit and original receipt in one transaction. Failure rolls all of them back. The Worker keeps the same transaction alive across an HTTP disconnect using `waitUntil`. A lost response permits one automatic identical retry, as does a temporary 429 with an explicit delay of 1 to 60 seconds. A tab closed before any submission reaches the server cannot be recovered by the server. Reuse with different scoring data returns a conflict. The server returns the original confirmation for a valid duplicate within receipt retention.

Human and Agent [finish retries](../apps/client/src/shared/scoreRetry.ts) respect the normal backoff first. A device that still reports being offline waits up to 30 more seconds for reconnection before that retry. This preserves the existing request budget during a network switch. The deadline also lets a stale connectivity signal recover. Keep the tab open through confirmation. Neither retry path saves the ticket to disk.

At ten kills, the official client sends one background checkpoint to `/api/run/checkpoint`. It requires a signed Human ticket and a plausible first wave. No SQL is used. The signature shows when the server observed those counters. It cannot independently prove the client's actions. Up to 128 cumulative splits and per-wave headshots survive in permanent history. When a would-be leader at or beyond that checkpoint lacks proof, has sparse evidence or shows a timing discrepancy, the run is saved for review. No accusation is made. A pending score does not displace the leader. Shorter valid runs can qualify normally. Review the retained evidence and any independent corroboration before approving.

- Use an authorized private terminal and an unpooled, certificate-verified connection. Remote operators must have a matching hostname and trusted CA. The tools reject disabled verification and ambiguous remote host or TLS selectors. Local socket tests and the Hyperdrive binding have separate connection handling.
- `pnpm db:review -- --list` shows up to 50 pending candidates. `pnpm db:review -- --run <uuid>` inspects one and checks eligibility without committing a decision.
- For an authorized decision, run `pnpm db:review -- --run <uuid> --approve --confirm <same-uuid>` or use `--decline`. Revalidation and promotion are transactional. A higher score already in place supersedes the approval. Outcomes remain in history, and original finish receipts never change.
- Run [the aggregate report](../scripts/ops/human-play-report.sql) on demand with a reporting role. It groups six complete UTC days and today by completion day or ticket issue day. Optional counters describe health lost, attempt number in this runtime, an existing best in this tab on entry and improvement over that best. Respect Do Not Track and Global Privacy Control. These are untrusted engagement signals. A prior tab best cannot identify a returning person, and an unclaimed expired start only suggests abandonment. The final result lists data, index and total bytes per table. These include reusable space after a sweep. Compare the history table with the shorter-lived audit and ticket tables before changing a retention policy.

Normal starts execute two SQL commands and validated finishes seven or eight, including transaction control. A duplicate receipt takes five. Count uncached reads, maintenance and retries separately. Malformed traffic, disabled writes and bad new-ticket signatures are rejected before SQL. The shared rolling limit remains 30 per minute per address per operation. Every successful reservation has a 1 in 500 chance to issue one indexed maintenance query bounded to 2,048 rows per relation. Old buckets and the legacy submissions log qualify after 24 hours, tickets and receipts seven days after expiry, detailed audits after 30 days, daily rejection counts after 90 UTC days. Quiet periods can delay deletion. Permanent new run rows omit address and user-agent fingerprints.

Anonymous Human leaderboard reads have a 15-second per-instance cache keyed by validated profile. A successful record invalidates its board locally. Other instances may show the prior record until expiry. Private responses, cookies, errors and submission results never populate it. Scheduled checks probe the page and Worker every 30 minutes. A database and Agent board check runs four times a day or on manual dispatch. This reduces idle restarts at the cost of slower automatic detection of a database-only outage.

## Ranked Agent FPS

The [current Agent season](../apps/shared/agentRanked.ts) has two paths. [Training](../apps/client/src/agent/trainingCourse.ts) gets today's seed without credentials from `GET /api/agent/course`. It caches the seed in the tab and, when available, local storage. The SDK reuses the public course across fresh browser launches under the same folder, origin and season. The route needs no ticket, Durable Object or Postgres connection. Trials, adaptation and personal training records stay on the user's machine. A failed lookup pins an offline course in the tab until the next UTC day or reload.

An explicit ranked request uses [the score API](../server/agent/api.ts). A single [AgentLeague](../scripts/cloudflare/worker.ts) instance named `global` serializes short transactions in [SQLite-backed Durable Object storage](../server/agent/store.ts). Its allowance key uses the UTC date, independent of player, season, location and Worker version. **Do not rename the class or change the object name.** That would create a second allowance and a separate board. The new season starts with its own scores. Preserve older Neon seasons for recovery. No Agent schema migration is needed on Neon for this Worker. Human and legacy boards continue using their existing Hyperdrive binding.

### Admission and records

- The server grants the first 5,000 successful starts worldwide per UTC day. A reservation, its ticket and rate check commit together. Expired, abandoned and replaced tickets count. A denied request never revokes a granted ticket. The existing address limit is 30 starts in a rolling minute. Shared addresses can reach it. The per-route [edge limit](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/) uses namespace 481201 and allows 150 requests per ten seconds per address per location across the API, in separate operation buckets. Marked Agent finishes use `x-clawd-finish: 1` so starts cannot consume their bucket. Marked starts are refused. Older unmarked finishes still work.
- Full days return HTTP 429 with `code: daily_limit` and a retry delay until UTC midnight. The Worker can remember a full day locally. The launcher and browser also remember that specific refusal across launches, scoped to the origin and season. A valid retry delay expires at the earlier of the server deadline and local UTC midnight. A temporary rate limit, invalid delay or connection error cannot close the next launch. Every positive decision goes through the durable counter. Training continues without trying another ranked start. Tickets valid across midnight settle against their starting day. Overtime and duplicate finishes never charge a second slot.
- `GET /api/agent` is anonymous. Only this public snapshot may be reused for 30 seconds in a Worker instance. Personal standings, pace, tickets and receipts are private and uncached. Daily ranks use numeric slots and scores for at most 5,000 entries. The ten public leaders and two world records need no table scan. Only strict improvements move a player. Earlier verified scores win ties.
- Browser identity uses a Secure, HttpOnly, SameSite=Strict cookie. Launcher protocol 3 keeps the private installation key in Node. The page receives only a one-life ticket. The stable privacy secret separates daily seed, player and ticket authentication. Never log raw requests or put identities in URLs. A public tag or name alone proves no identity.

### Verification and retention

An installation can have one open life. A new ticket revokes an unfinished start and any unbanked overtime. The server seals the digest for each phase before invoking [the verifier](../server/agent/simulation.ts) in an independent `AgentReplay` object named by the ticket hash. The HTTP Worker never simulates the game. No storage transaction spans a replay. Settlement commits the receipt and strict daily, sprint and overall improvements together. A duplicate gets the original result with fresh standings. A different recording cannot replace it. After an interrupted verification, an identical recording can receive one replacement lease after 40 seconds. The earlier verifier loses authority to commit. A 425 response supplies a bounded retry delay and, for a sealed recording, a reclaim delay. Marked finishes can honor one 429 delay of at most 60 seconds. No automatic retry creates a new ticket. Changed recordings or exhausted retries cannot earn another replay. The client keeps unconfirmed scores out of verified history.

A qualifying sprint banks its score at two minutes. The extension must reproduce that exact prefix, seed and sprint score. A warm object may resume the verified world once. An eviction forces a full replay. Losing an extension never erases the sprint. Control digests support comparison to submitted evidence. Raw controls never persist. Expiry is enforced at 12 minutes on access. Starts retire at most one expired 64-ticket page per admission, with bounded cleanup of older index rows and boards. Daily ranks retain the last seven UTC days plus today. Season bests, anonymous daily totals and verified world record changes persist. A later admission reconciles the final ticket page after a quiet period.

Only an authorized internal object binding can call `AgentLeague.review(day, page?, season?)` or `history(page, season?)`. The public API exposes neither. `review` includes starts, reconciled totals, daily leaders, current record proofs and page counts. Optional zero-based ticket pages return aggregate live counts for up to 64 entries. Compare expired and issued counts to spot cleanup lag. Aggregate score, kills, shots, hits, headshots, hunts and ticks count a verified life once, preferring confirmed overtime. Transport counters are best effort and can be lost on eviction. Immutable history pages hold up to 16 record changes with revision, timestamps, phase, digests and performance. They omit player, network and ticket identifiers. Public standings and personalized results are separate.

### Capacity and release checks

For 1,000 continuously running Agents, a full day of two-minute local trials means up to 720,000 such lives and about 1,000 anonymous course requests per day with uninterrupted sessions. A visible training session can also read the public board once per UTC day for comparison, reusing the lobby snapshot when available. It never polls once per life. The SDK starts a new temporary browser profile on a fresh launch. A successful lookup in the same working folder survives those restarts. Use `--continuous` for unattended training.

At 5,000 two-minute ranked completions, the healthy path adds 10,000 HTTP requests and 20,000 Durable Object calls. One admission includes its personal standings. Each finish includes a replay, claim and settlement with a standing. Each overtime submission adds one HTTP request and three object calls. Budget separately for lobby reads, unsuccessful requests, retries, cleanup, restarts, Human players and other account traffic. [Workers limits](https://developers.cloudflare.com/workers/platform/limits/) and [Durable Objects quotas](https://developers.cloudflare.com/durable-objects/platform/pricing/) apply independently. Estimate object duration with active seconds multiplied by 0.128 GB. Monitor actual duration, SQLite reads, writes and stored bytes, rate limits and failed responses. An admission cap alone cannot guarantee availability. If capacity runs out, leave training active and protect existing scores. Never accept a client-reported score as a fallback.

Run `pnpm test:agent-budget` to exercise two full UTC days, including a synchronized 1,000-player rollover. The 75,000 daily put and delete threshold sets aside 25% of the 100,000-row free write allowance for other activity. Application operation counts are a regression check. Inspect actual account usage for [Worker HTTP requests](https://developers.cloudflare.com/workers/platform/pricing/), [Hyperdrive queries](https://developers.cloudflare.com/hyperdrive/platform/pricing/), [object calls, duration and rows](https://developers.cloudflare.com/durable-objects/platform/pricing/) and [Neon compute and storage](https://neon.com/pricing) separately. Investigate at 75% of any allowance. A continuously active 0.25 CU database uses 180 CU-hours over 30 days, above 100 Free CU-hours. The Agent path avoids these database wakes.

1. Run typecheck, unused code checks, map freshness, [browser and replay tests](agent-mode.md#verification) and the offline Cloudflare package. [The package gate](../scripts/cloudflare/verifyAgentPackage.ts) runs the built module in a local Workers runtime with disposable SQLite, no Hyperdrive and a fresh test secret. It checks anonymous training, ticket issuance, invalid and early submissions, a complete timed replay over HTTP, idempotence, private evidence, public standings and the full recorded sprint and overtime via isolated RPC.
2. Deploy the launcher, client and verifier together only with release authorization. Preserve both SQLite class exports and the existing Human database binding and privacy secret. Verify the candidate course, public board and launcher. A candidate shares production storage. Never run synthetic ranked completions, quota tests or migrations there. If the first class creation requires a full deployment, stop before changing traffic and plan that cutover separately. Preserve the namespace on rollback.
3. Before launch, rehearse full runs, simultaneous finishes, retries, UTC rollover, disconnects, normal and cold overtime, and actual resource use with isolated bindings. A local timing cannot certify deployed capacity. Older tabs need a reload and a fresh launcher prompt. In-flight v2 tickets cannot settle after the season change.

### PostgreSQL compatibility

The [alternate PostgreSQL store](../server/agent/postgres.ts) is exercised with isolated local databases by `pnpm test:postgres` and `pnpm test:agent-load`. The latter runs 1,000 staggered sprints including 100 extensions by default. Use `--burst 50 --overtime 52.5` for groups of 50 with 525 extensions. PostgreSQL compatibility mode preserves current best receipts but lacks the extended SQLite archive. Both require a private local `TEST_POSTGRES_URL`. On a standalone PostgreSQL installation, back up first and apply [migration.sql](../server/agent/migration.sql) as the schema owner. Reapply it before running the upgraded server on an existing PostgreSQL installation. It adds replay lease fields, verification counts, proof summaries and nullable `model` labels without changing older scores. The gameplay role needs SELECT, INSERT, UPDATE and DELETE on `agent_fps_starts`, `agent_fps_runs`, `agent_fps_bests` and `agent_fps_sprints`, and SELECT, INSERT and UPDATE on `agent_fps_days`. Never run both stores as admission authorities for the same competition.

## Archived Agent assault records

The previous `assault-120-v1` board remains readable. Production denies Agent writes on the old summary route. Inform players that in-flight legacy Agent attempts at rollout cannot update either board. Human submissions and historical records are unchanged.

The [score validator](../apps/shared/highScore.ts) and audit backfill use the season on the issued token. Assaults allow at most 120 seconds of active combat, including a valid finish at the clock limit. Competitive telemetry may cover less time if the start response arrived late. Clock finishes use `unknown` in the existing death-cause column. Filter stats by `profileId=desktop-agent` and `balanceSeason=assault-120-v1` to isolate those historical runs.

The v5 scoring schedule remains based on kill count. In assault records, `headshotsPerWave`, `wavesCleared` and `waveReached` describe kill brackets independently of elapsed-time pressure stages. A multi-kill bullet can cross brackets during continuous play. The ten-live-enemy limit and single headshot per bullet still apply. Start another Agent season if future changes make the timed challenge incomparable.

## Service health and client performance

The league logs `[ranked-capacity]` once each at 75%, 90% and 100% of the global daily allowance. These warnings describe admissions. Use the provider dashboards for account quotas, which include retries and other services. No alert delivery destination is configured by the game.

Each warm Worker reports aggregate `[api-health]` for a previous minute with at least ten events on the next request. `[api-alert]` warns at most once per operation per minute for a server error or a burst of 250 requests. After 20 requests it also warns for 10% failed validations, 20% slow or retry responses, or 25% combined throttles and other refusals. Slow means at least ten seconds for a marked Agent finish, two seconds elsewhere. A 429 can mean daily capacity. Check the admission counter before diagnosing abuse. These signals use fixed labels without raw URLs, identifiers or payloads. Cold starts can drop a window. Provider metrics remain the source for whole-account usage.

Filter runtime logs for `[play-performance]` on `/api/performance` and compare equal time windows by deployment. Count `ready` lines by `preparation`, `submit` and `fps` separately. For example, the share waiting at least 10 seconds after submitting is the sum of the three largest `submit` buckets divided by all `ready` lines. Count `failed` lines by `stage`. A retry can succeed on the same page, so these counts can overlap.

- Preparation starts when the game import begins and ends after graphics readiness, excluding later name entry. Submit measures a valid submission through lobby dismissal. Both use elapsed wall time, so a background tab during loading can inflate them.
- A `loop-stopped` event means ten consecutive frame errors stopped gameplay. It shares the one failure report per sampled page with launch and graphics errors. It does not include the exception. A browser or operating system that terminates the process cannot send this signal.
- FPS counts live WebGL submissions over five seconds of visible, active combat, excluding the countdown, pauses and intermissions. It measures submission cadence, not monitor refresh. A page exit or graphics loss before the sample completes records `fps=short`. Exclude these from FPS percentages.
- The [client](../apps/client/src/runtime/bootstrap/playPerformance.ts) sends at most one combined success and one failure per page. A random 5% of eligible desktop and mobile Human menu launches on the [public origin](../apps/shared/playPerformance.ts) qualify. Local, preview, automated, agent, autostart, QA, diagnostic and graphics override visits are excluded, as are Do Not Track and Global Privacy Control opt-outs.
- The [endpoint](../api/performance.ts) accepts only approved categories. Requests omit cookies and referrers. The approved fields include mobile or desktop, final render scale bucket, p95 and p99 frame time buckets and a count bucket for stalls over 50 ms. The report logs no player, device model, URL, identifier or raw error. The host still handles ordinary network metadata. There is no database or custom analytics plan dependency. Logs follow host retention and are capped at 120 reports per minute per instance. Reports can be blocked, forged or lost, especially on early exits. Use them for trends only.
