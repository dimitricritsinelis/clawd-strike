# Deployment and operations

Vercel builds the Vite client and serves the shared-champion API from the same origin. The build runs `pnpm typecheck && pnpm build` and publishes `apps/client/dist`. Node and pnpm versions come from the root package. [Build settings and headers](../vercel.json) · [Upload exclusions](../.vercelignore) · [Package](../package.json)

## Parallel Cloudflare staging

Vercel remains the public game. The independent `clawd-strike-staging` Worker serves the same Vite build and public gameplay handlers. Keep the canonical SDK URL, the museum, production monitoring and the Vercel promotion gates intact while comparing both sites. Staging skips Insights, performance ingestion and admin routes. There is no forwarding to Vercel.

Staging uses its own Neon PostgreSQL 16 project in AWS us-east-1. Apply the shared schema to the staging database with its owner before a release that needs schema changes. Bind only the restricted gameplay role via Hyperdrive with query caching disabled. Start and finish must see current tokens and scores. The Worker creates a pool per request and closes it after responding. Schema setup stays outside the Worker. Keep `PRIVACY_HASH_SECRET` unique to staging in Worker secrets. Never use the production connection or a Vercel protection bypass when probing this site.

Use a clean checkout of the release with Node 22, pnpm and the Cloudflare `cf` CLI (tested with 1.4.0). Set `STAGING_HYPERDRIVE_ID` to the ID of the staging connection. CI validates packaging offline using an unbound placeholder and cannot deploy. For an authorized staging release, run these commands at the repository root.

```sh
pnpm install --frozen-lockfile
pnpm typecheck
pnpm staging:build
cf deploy --prebuilt --dry-run
cf deploy --prebuilt --tag "$(git rev-parse --short HEAD)"
```

On the first deployment only, supply `--secrets-file` with a private JSON file outside the repository containing the generated staging secret. Reuse the configured secret on updates. The build uses Cloudflare Build Output v1 so the Worker can use its own Node-compatible bundle without rebuilding the game with a different Vite version. Native static assets bypass the Worker. Security headers come from `vercel.json`.

Verify `X-Clawd-Revision` against the deployed commit. Use a fresh shell without Vercel credentials and the exact approved staging origin.

```sh
env -u VERCEL_AUTOMATION_BYPASS_SECRET SKILLS_URL=/skills.md BASE_URL="${STAGING_ORIGIN:?}" pnpm smoke:public
env -u VERCEL_AUTOMATION_BYPASS_SECRET SKILLS_URL=/skills.md BASE_URL="${STAGING_ORIGIN:?}" pnpm verify:skills
```

Verify a test run, rejected replay and the three profile reads on staging. Compare desktop, touch and agent sessions on both hosts. Retain the previous working version and verify old tabs can finish during a deployment before routing public traffic here. If needed, roll the staging Worker back separately. A code rollback does not undo schema changes.

## Database and server environment

Vite's development middleware uses an in-memory store. The deployed API uses Postgres. Configure server secrets on the intended deployment. The store picks the first non-empty connection value in each list. [Connection selection](../server/store/connection.ts) · [Request security](../server/highScoreSecurity.ts)

| Use | Preference order |
|---|---|
| Write | `POSTGRES_WRITE_URL`, `POSTGRES_URL`, `POSTGRES_URL_NON_POOLING`, `DATABASE_URL`, `NEON_DATABASE_URL` |
| Read | `POSTGRES_READ_URL`, then the write list |
| Maintenance | `POSTGRES_URL_NON_POOLING`, `DATABASE_URL_UNPOOLED`, `POSTGRES_WRITE_URL`, `POSTGRES_URL`, `DATABASE_URL`, `NEON_DATABASE_URL` |

Production privacy hashing requires a `PRIVACY_HASH_SECRET` of at least 32 characters. Set `STATS_ADMIN_TOKEN` to enable admin stats. Public run submission defaults to enabled and can be disabled with `SHARED_CHAMPION_ENABLE_PUBLIC_RUNS`. Use a disposable local database for [integration tests](development.md#real-postgresql-integration). Configure and verify backups and point-in-time recovery with the database provider.

Cold starts run schema setup under a transaction-scoped advisory lock. A connection pooler can assign consecutive standalone queries to different PostgreSQL sessions, leaving a session lock behind. Keep the lock and schema changes in one transaction. A five-second lock wait fails the attempt so a later request can retry cleanly.

## Operations

Inspect options with `pnpm <command> -- --help` before selecting a target. For the database commands, an explicit `--env-file` overrides ambient environment values. [Operations scripts](../scripts/ops/)

| Command | Effect |
|---|---|
| `db:export` | Exports a local audit workbook. Use `--out` for its destination and keep player data private. |
| `db:reconcile` | Writes schema maintenance and reconciliation changes to the selected database. |
| `db:validate-constraints` | Validates database constraints and updates their validation status. |
| `ops:stats` | Reads protected stats using `BASE_URL` and a bearer token from `STATS_ADMIN_TOKEN`. |

## Desktop performance

Filter runtime logs for `[play-performance]` on `/api/performance` and compare equal time windows by deployment. Count `ready` lines by `preparation`, `submit` and `fps` separately. For example, the share waiting at least 10 seconds after submitting is the sum of the three largest `submit` buckets divided by all `ready` lines. Count `failed` lines by `stage`. A retry can succeed on the same page, so these counts can overlap.

- Preparation starts when the game import begins and ends after graphics readiness, excluding later name entry. Submit measures a valid submission through lobby dismissal. Both use elapsed wall time, so a background tab during loading can inflate them.
- FPS counts live WebGL submissions over five seconds of visible, active combat, excluding the countdown, pauses and intermissions. It measures submission cadence, not monitor refresh. A page exit or graphics loss before the sample completes records `fps=short`. Exclude these from FPS percentages.
- The [client](../apps/client/src/runtime/bootstrap/playPerformance.ts) sends at most one combined success and one failure per page. Only desktop human menu launches on the [public origin](../apps/shared/playPerformance.ts) qualify. Local, preview, automated, agent, autostart, QA, diagnostic and graphics override visits are excluded, as are Do Not Track and Global Privacy Control opt-outs.
- The [endpoint](../api/performance.ts) accepts only approved categories. Requests omit cookies and referrers. The game logs no player, device, URL, identifier or raw error. The host still handles ordinary network metadata. There is no database or custom analytics plan dependency. Logs follow host retention and are capped at 120 reports per minute per instance. Reports can be blocked, forged or lost, especially on early exits. Use them for trends only.

## Deployment storage

The game and the [museum](https://clawd-strike-museum.vercel.app) share the Hobby storage allowance. [Git settings](../vercel.json) enable automatic game builds only on `main`. Develop and test locally. Publish the museum only when the staged static site changes. Its archive is separate and has no Vercel Git connection.

The [deployment cleanup workflow](../.github/workflows/deployment-cleanup.yml) runs on successful game deployments and promotions, checks standalone museum uploads hourly and checks both sites nightly. Manual runs default to a dry run. The [cleanup script](../scripts/ops/deployment-cleanup.mjs) recognizes only the two pinned project IDs, team and public domains. It resolves the live deployment before verification and again before each removal. If a release is pending, its replacement and the live release can coexist.

- Each job uses one project-scoped Vercel token from the `deployment-cleanup` GitHub environment, restricted to the `main` branch. Set `VERCEL_GAME_CLEANUP` for `clawd-strike` and `VERCEL_MUSEUM_CLEANUP` for `clawd-strike-museum`. Use [individual project scope](https://vercel.com/docs/accounts/access-tokens#project-scoped-access-token) and renew before expiry. Never use account or team tokens. The deployment protection bypass used by gameplay checks has a different purpose.
- With obsolete builds present, verify live gameplay and the leaderboard or load and switch museum exhibits. Failed checks leave history available for recovery. A manual run with **Apply** enabled repeats the same checks before removing older releases. The script ignores running builds, newer ready production candidates and fresh previews or failures created since the current release. After one day, abandoned previews and failures are eligible even if no release followed.
- The seven-day preview and 30-day production policies are a fallback. [Vercel retains recent deployments](https://vercel.com/docs/deployment-retention) beyond those windows. Review a skipped production candidate after rollback or failed promotion. Keep the Git history to rebuild older versions.

## From pull request to production

1. On a PR, GitHub runs the [CI job](../.github/workflows/ci.yml) without deploying a preview. The required GitHub check on `main` is `build`.
2. After merge, GitHub runs CI while Vercel builds the production candidate. CI always installs Chromium and runs `pnpm perf:check` against the built game. It skips the separate gameplay smoke suite only when a successful PR run tested the identical Git tree. Manual runs always run all gates. Vercel requires both `build` and `production-gameplay` before assigning the live domain.
3. Vercel sends `vercel.deployment.ready` to GitHub. The [gameplay workflow](../.github/workflows/public-agent-smoke.yml) opens the candidate through the real menu, waits for a live player and fires. The check passes when the magazine count drops and the browser reports no errors. It also compares the served `skills.md` with the deployed commit. Vercel keeps serving the previous version until both required checks pass.
4. After promotion, a half-hour [uptime check](../.github/workflows/uptime.yml) probes the homepage and leaderboard API. The daily and manual monitors repeat the same short gameplay check on the live URL. The PR browser suite covers death and restart. For map, animation or device-specific changes, run the additional [focused checks](development.md) before release.

The candidate check uses the immutable deployment URL and candidate SHA. After promotion, confirm which commit the authorized live URL serves. From a clean checkout of that commit, set `LIVE_URL` to the intended live origin and run the following at the repository root. The [verifier](../apps/client/scripts/verify-skills-contract.mjs) otherwise defaults to `http://127.0.0.1:5174/` and `apps/client/dist/skills.md`.

```sh
SKILLS_URL=/skills.md BASE_URL="${LIVE_URL:?Set the authorized live origin}" LOCAL_SKILLS_PATH=public/skills.md pnpm verify:skills
```

Testing the leaderboard on a PR preview requires a separate preview database. An unconfigured preview can play the game while its leaderboard endpoints return HTTP 503.

## Release settings and recovery

The Vercel Git integration must send repository dispatch events. Keep production domain auto-assignment enabled with both production Deployment Checks set to block domain assignment. The GitHub environment `production-smoke` allows the `main` branch and holds the project’s automation bypass secret. The smoke exchanges it for a browser cookie on the immutable deployment origin. Rotation requires updating the Vercel bypass and the GitHub environment secret together. [Deployment Checks](https://vercel.com/docs/deployment-checks)

On failure, open the linked GitHub run and its browser diagnostics. A retry must test the same candidate URL and commit. GitHub statuses follow the commit SHA. For a new build of previously released source, use a fresh commit so a previous build's passing status cannot count toward the new release.

If a promoted game regresses before cleanup, use **Instant Rollback** while the previous known-good build exists. After cleanup, restore the known-good source through a new PR and the regular release checks. Verify the live homepage, leaderboard read and gameplay afterward. Database changes have their own recovery path. [Vercel rollback](https://vercel.com/docs/deployments/instant-rollback)
