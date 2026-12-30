# Deployment and operations

[Play Clawd Strike](https://play.clawdstrike.workers.dev/) is served by the Cloudflare Worker `play`. The account subdomain is `clawdstrike`. Native static assets serve the Vite build. Only API requests need Worker execution. [Configuration](../scripts/cloudflare/config.ts) · [Package builder](../scripts/cloudflare/build.ts) · [API adapter](../server/cloudflareApi.ts)

## From pull request to production

1. GitHub tests each pull request with a disposable PostgreSQL instance, the browser suite and a built Human launch. CI also validates a Cloudflare package offline with a placeholder database ID. It has no deployment credentials.
2. Merge after the required `build` check passes. Wait for the push CI run on main. Use a clean checkout with Node 22, pnpm 10.28.2, the authenticated GitHub CLI and the Cloudflare CLI (tested with `cf` 1.4.0). Check that `cf` selects the game account. After release approval, run the commands below.
3. The [release command](../scripts/cloudflare/release.mjs) checks main and CI, packages the game, uploads a candidate without assigning traffic and verifies its revision, leaderboard, public guide and gameplay. Version URLs must be enabled. They share live bindings, so never run synthetic score finishes, migrations or load tests against them. The gameplay check starts a session and fires.
4. Only the verified version is promoted, after checking that neither main nor the current deployment changed during testing. Confirm the live revision and scoreboard. GitHub continues the scheduled [uptime](../.github/workflows/uptime.yml) and [gameplay](../.github/workflows/public-agent-smoke.yml) checks. Releasing from an authenticated machine keeps long-lived hosting tokens out of CI.

```sh
pnpm install --frozen-lockfile
pnpm cloudflare:release
```

For diagnosis, `pnpm cloudflare:build` takes `HYPERDRIVE_ID` and builds the Vite client and the Worker. `cf deploy --prebuilt --dry-run` inspects the result. Never deploy the CI placeholder. Cloudflare Build Output v1 lets the game keep its existing Vite build and lets the server use the Workers-compatible PostgreSQL driver. Shared headers are read from `vercel.json`, which also disables automatic Vercel builds.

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

## Ranked Agent FPS

The `bazaar-fps-v2` season has its own [API](../server/agent/api.ts) and [store](../server/agent/postgres.ts). The public GET on `/api/agent` returns the top ten daily scores and world record. Only a verified FPS replay may affect these tables. [Design and controller boundary](agent-mode.md)

The new turn rules change which recordings qualify. Ship the launcher, game and verifier together. The existing season keys separate old unrestricted scores from the new board without deleting season bests or requiring a schema change. Older tabs must reload and agents need a fresh lobby prompt. In-flight v1 tickets cannot settle after cutover. Preserve the stored v1 results for rollback. Human records and unranked practice are unchanged.

### Before promotion

1. Check the server tests, SDK, browser coverage, `pnpm check:maps`, typecheck, lint, build and offline Worker package. Use `pnpm test:postgres` and `pnpm test:agent-load` only with an isolated local `TEST_POSTGRES_URL`. Both create new test databases. The load test needs several minutes and uses up to eight local CPU workers.
2. With release authorization and a verified backup, apply [migration.sql](../server/agent/migration.sql) as schema owner on PostgreSQL 16. It creates three separate tables and indexes. Reapplying it is safe. Grant the existing restricted gameplay role access to these tables. Do not grant ownership or schema creation.

   ```sql
   GRANT SELECT, INSERT, UPDATE, DELETE
     ON agent_fps_starts, agent_fps_runs, agent_fps_bests TO clawd_production_api;
   ```

3. Verify the Worker secret, origin database, grants, disabled query caching and encrypted database path. Confirm the provider's [Hyperdrive TLS configuration](https://developers.cloudflare.com/hyperdrive/configuration/tls-ssl-certificates-for-hyperdrive/) and [Neon encryption controls](https://neon.com/security) in the release account. Keep the privacy key stable across a season. Player identifiers, the daily seed and ticket authenticators are domain-separated HMACs. Rotation invalidates those associations. Keep keys out of URLs, analytics and logs.
4. Check that the deployment's [rate limit namespace](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/) 481201 is reserved for this workload. The edge allows 150 requests per ten seconds per address fingerprint per location. This approximate guard protects even anonymous reads. The database reserves at most 30 starts in a rolling minute per address. Shared addresses can reach this ceiling. Keep start and finish capacity separate from competitor identity.
5. Rehearse against a dedicated non-production binding before opening traffic. Check Worker CPU headroom, error rates, memory, active run starts, database lock/pool waits, confirmation latency, anonymous reads, simultaneous finishes and retry behavior. [Hyperdrive pools connections by transaction](https://developers.cloudflare.com/hyperdrive/concepts/connection-pooling/). Each finish claims its ticket before CPU work. No transaction stays open for the simulation. Verify the actual service plan and isolate scaling under load. A laptop measurement alone cannot certify deployed capacity.
6. Only after approval use the existing release path. The release checks the new public board and launcher in addition to the legacy routes. Never bank test scores against a Worker sharing the live database. Preserve the tables on rollback. A rollback reopens the older Agent behavior and its separate record path.

### What is verified and retained

The game uses one start and one finish per life. A 120-second life at 1,000 concurrent players averages about 8.3 starts and 8.3 full replays per second. Short lives increase request rates. The [load rehearsal](../scripts/agent-load.ts) pins its disposable store to a real two-minute Chrome recording and overlaps 1,000 sessions with staggered starts. It checks complete replay, personal readback and stored population. It excludes the public network and rendering. Watch queue delay and response time as well as success counts.

An installation may have one unclaimed ticket at a time. A new start revokes that installation’s old unfinished ticket. Run tokens expire after five minutes. The database atomically seals a control digest before simulation, commits the result and promotes strict improvements to both boards in one statement. An exact retry recovers the saved reply. A conflicting submission cannot overwrite the first. Failed validation never posts a score. A verifier crash before settlement can leave a ticket pending until expiry. Record this as unconfirmed. The SDK retains local evidence and can continue on a new ticket.

Browser starters use a Secure, HttpOnly, SameSite=Strict installation cookie. The SDK stores its own private installation key in the local working folder with restricted permissions. A callsign or public tag does not authenticate an identity. Storage holds keyed player/address digests, hashed tickets, issue and completion times, seed, control digest and verified outcome. Command bodies and SDK files stay out of database logs and archives. Indexed sweeps sample one in 64 starts and remove up to 256 expired runs, inactive address buckets and daily bests older than the seven prior UTC days. Season bests remain. Protect the public name and score history according to retention policy.

## Archived Agent assault records

The previous `assault-120-v1` board remains readable. Production denies Agent writes on the old summary route. Inform players that in-flight legacy Agent attempts at rollout cannot update either board. Human submissions and historical records are unchanged.

The [score validator](../apps/shared/highScore.ts) and audit backfill use the season on the issued token. Assaults allow at most 120 seconds of active combat, including a valid finish at the clock limit. Competitive telemetry may cover less time if the start response arrived late. Clock finishes use `unknown` in the existing death-cause column. Filter stats by `profileId=desktop-agent` and `balanceSeason=assault-120-v1` to isolate those historical runs.

The v5 scoring schedule remains based on kill count. In assault records, `headshotsPerWave`, `wavesCleared` and `waveReached` describe kill brackets independently of elapsed-time pressure stages. A multi-kill bullet can cross brackets during continuous play. The ten-live-enemy limit and single headshot per bullet still apply. Start another Agent season if future changes make the timed challenge incomparable.

## Desktop performance

Filter runtime logs for `[play-performance]` on `/api/performance` and compare equal time windows by deployment. Count `ready` lines by `preparation`, `submit` and `fps` separately. For example, the share waiting at least 10 seconds after submitting is the sum of the three largest `submit` buckets divided by all `ready` lines. Count `failed` lines by `stage`. A retry can succeed on the same page, so these counts can overlap.

- Preparation starts when the game import begins and ends after graphics readiness, excluding later name entry. Submit measures a valid submission through lobby dismissal. Both use elapsed wall time, so a background tab during loading can inflate them.
- FPS counts live WebGL submissions over five seconds of visible, active combat, excluding the countdown, pauses and intermissions. It measures submission cadence, not monitor refresh. A page exit or graphics loss before the sample completes records `fps=short`. Exclude these from FPS percentages.
- The [client](../apps/client/src/runtime/bootstrap/playPerformance.ts) sends at most one combined success and one failure per page. Only desktop human menu launches on the [public origin](../apps/shared/playPerformance.ts) qualify. Local, preview, automated, agent, autostart, QA, diagnostic and graphics override visits are excluded, as are Do Not Track and Global Privacy Control opt-outs.
- The [endpoint](../api/performance.ts) accepts only approved categories. Requests omit cookies and referrers. The game logs no player, device, URL, identifier or raw error. The host still handles ordinary network metadata. There is no database or custom analytics plan dependency. Logs follow host retention and are capped at 120 reports per minute per instance. Reports can be blocked, forged or lost, especially on early exits. Use them for trends only.
