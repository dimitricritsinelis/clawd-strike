# Development and verification

[Start the game](../README.md#run-locally) from the repository root. Vite uses port 5174 unless `PORT` is set. The local leaderboard resets when Vite restarts.

## Choose a check

Run the smallest relevant case while iterating. A single network recovery test waits out the real startup deadline, so running browser smoke on every edit slows unrelated work. Keep that coverage in PR CI. Widen local checks when a change crosses systems or an earlier check fails. For documentation, check accuracy, links and the diff.

| Change | Example from the root |
|---|---|
| One test file | `pnpm test apps/client/src/runtime/game/LocalRunStats.test.ts` |
| Related tests | `pnpm test 'apps/client/src/runtime/input/*.test.ts'` |
| One browser feature | `pnpm test:e2e mobile-human-onboarding.spec.ts` |
| One browser scenario | `pnpm test:e2e runtime-boot.spec.ts -g "boots runtime in agent mode"` |
| Public gameplay | Update [skills.md](../apps/client/public/skills.md) and run `pnpm test:e2e public-agent-contract.spec.ts` |
| Type or module change | `pnpm typecheck` checks server, tooling, client, browser, worker and Playwright. Run `pnpm lint:unused` to check dependencies and exports. |
| Assets or animation | Use the [asset](assets.md) or [animation](weapons.md) checks for that asset. |

`pnpm test` runs all non-browser tests. `test:unit`, `test:tools` and `test:server` select one layer. Each accepts root-relative files or quoted globs and rejects unmatched selectors.

[PR CI](../.github/workflows/ci.yml) checks map freshness, types, unused code, non-browser tests, PostgreSQL, the production build and `pnpm test:e2e:smoke`. Smoke covers the cases tagged `@smoke`, including a real network deadline. The full browser suite and map review are separate.

## Focused browser checks

`pnpm test:e2e` runs all [browser specs](../apps/client/playwright/). Pass a filename or `file:line` to focus. Some specs import modules by URL. Run those specs if you move their targets.

The [wrapper](../apps/client/scripts/run-qa.mjs) owns an isolated Vite server. [Playwright](../apps/client/playwright.config.ts) uses local Chrome, one worker and 150 seconds per test. The wrapper timeout is 20 minutes (`PLAYWRIGHT_QA_TIMEOUT_MS`). To reproduce CI, install Chromium with `pnpm --filter @clawd-strike/client exec playwright install chromium` and set `CI=1` for the test. Set `PW_SOFTWARE_RENDERING=1` for SwiftShader.

For input changes, use `pnpm test:e2e:pointer-lock` and check movement, look and pointer reacquisition after restart with a mouse. Check touch response and frame rate on a phone after mobile or rendering changes. Report any unverified device, visual or audio behavior.

## Map and visual checks

Run `pnpm capture:details FOUNTAIN_COURT` from the repository root for street and close-up views. Supply one or more zone IDs or omit them to cover all 44 zones. The [detail script](../apps/client/scripts/capture-bazaar-details.mjs) uses the project QA texture profile, boots its own local server and writes review images under `artifacts/bazaar-details/`. It verifies the player reached the intended zone. These diagnostic views supplement the authored shot inventory. They cannot grant visual approval. [Detail review](map.md#detail-review)

Run `pnpm map:check` after map, placement or protected gameplay edits. It regenerates runtime maps, compares protected inputs with the task baseline or HEAD and checks placement clearance. A protected path causes a nonzero exit even if geometry matches. Inspect each diff and the [generated map](map.md). Report intentional edits and verify affected behavior. Never rebaseline to clear the report. `pnpm check:maps` only verifies freshness.

| Scope | Check |
|---|---|
| One path | `BAZAAR_ROUTE=main-a-to-b pnpm test:e2e:traversal:focused` |
| One view | `SHOT_IDS=SHOT_03_FOUNTAIN_COURT pnpm capture:shots` |
| Whole map | `pnpm test:e2e:traversal` runs all 18 routes, including three Garden Circuit paths in both directions. Use `test:e2e:traversal:blockout` to diagnose geometry. `pnpm capture:shots` captures all review views. |
| Full visual review | `pnpm qa:completion` checks three routes, camera coverage, asset readiness and performance. Compare relevant desktop and mobile frames or motion. |
| Extended release rehearsal | `pnpm qa:release` combines map freshness, non-browser tests, traversal, completion QA, bot smoke and build. |

`pnpm smoke:bots` keeps screenshots, observations and a report in `artifacts/playwright/`. It saves a full trace on failure. Set `CAPTURE_TRACE=1` to keep one on success.

Run `smoke:headshot-kill-perf`, `smoke:orb-scaling-perf` or `smoke:wave-ammo-reset` with `pnpm --filter @clawd-strike/client <command>` against dev port 5174. For `smoke:loading-screen-perf`, build first and run `pnpm --filter @clawd-strike/client preview --port 4174`.

For startup changes, run `pnpm test:e2e lobby-preparation.spec.ts human-boot-gate.spec.ts runtime-boot.spec.ts`. Compare a fresh direct start, a short menu visit and waiting for a fully prepared lobby. In automated Chrome, add `?bootGate=1` to exercise the same graphics preparation as a human. Measure from submission to the overlay disappearing separately from the five-second countdown. Verify full-quality views and moving frame times with the same viewport, device pixel ratio, seed and graphics profile.

## Real PostgreSQL integration

For store changes or CI failures, set `TEST_POSTGRES_URL` to a disposable local database named `clawdstrike_test` or `clawdstrike_test_<suffix>` on loopback or a local Unix socket. The role needs database creation rights. `pnpm test:postgres` creates a separate database and retains it for diagnosis. Without that URL the normal server suite skips this test and the required integration command fails. [Coverage and target restrictions](../server/realPostgres.integration.test.ts)
