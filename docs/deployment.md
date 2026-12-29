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

## Agent assault records

The [profile registry](../apps/shared/gameplayProfile.ts) assigns desktop agents to `assault-120-v1`. This opens a fresh Agent board using the existing schema. Both Human boards and earlier Agent seasons keep their records. On rollout a previously issued token can still finish under its original rules and board. New starts require the current profile.

The [score validator](../apps/shared/highScore.ts) and audit backfill use the season on the issued token. Assaults allow at most 120 seconds of active combat, including a valid finish at the clock limit. Competitive telemetry may cover less time if the start response arrived late. Clock finishes use `unknown` in the existing death-cause column. Filter stats by `profileId=desktop-agent` and `balanceSeason=assault-120-v1` to isolate this competition.

The v5 scoring schedule remains based on kill count. In assault records, `headshotsPerWave`, `wavesCleared` and `waveReached` describe kill brackets independently of elapsed-time pressure stages. A multi-kill bullet can cross brackets during continuous play. The ten-live-enemy limit and single headshot per bullet still apply. Start another Agent season if future changes make the timed challenge incomparable.

## Desktop performance

Filter runtime logs for `[play-performance]` on `/api/performance` and compare equal time windows by deployment. Count `ready` lines by `preparation`, `submit` and `fps` separately. For example, the share waiting at least 10 seconds after submitting is the sum of the three largest `submit` buckets divided by all `ready` lines. Count `failed` lines by `stage`. A retry can succeed on the same page, so these counts can overlap.

- Preparation starts when the game import begins and ends after graphics readiness, excluding later name entry. Submit measures a valid submission through lobby dismissal. Both use elapsed wall time, so a background tab during loading can inflate them.
- FPS counts live WebGL submissions over five seconds of visible, active combat, excluding the countdown, pauses and intermissions. It measures submission cadence, not monitor refresh. A page exit or graphics loss before the sample completes records `fps=short`. Exclude these from FPS percentages.
- The [client](../apps/client/src/runtime/bootstrap/playPerformance.ts) sends at most one combined success and one failure per page. Only desktop human menu launches on the [public origin](../apps/shared/playPerformance.ts) qualify. Local, preview, automated, agent, autostart, QA, diagnostic and graphics override visits are excluded, as are Do Not Track and Global Privacy Control opt-outs.
- The [endpoint](../api/performance.ts) accepts only approved categories. Requests omit cookies and referrers. The game logs no player, device, URL, identifier or raw error. The host still handles ordinary network metadata. There is no database or custom analytics plan dependency. Logs follow host retention and are capped at 120 reports per minute per instance. Reports can be blocked, forged or lost, especially on early exits. Use them for trends only.
