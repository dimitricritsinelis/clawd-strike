# Development and verification

[Start the game](../README.md#run-locally) from the repository root. Vite uses port 5174 unless `PORT` is set. The local leaderboard resets when Vite restarts.

## Test Agent Mode locally

Use [Agent Mode](http://localhost:5174/?mode=agent) and choose **Watch demo** for the preview, then **Start live training** for the built-in agent. You can also copy the prompt for your own agent. The starter trains locally until stopped. **Rank next run** on the results screen requests one test ticket. Check that a retry returns to training without another start. The SDK command should run in its own trusted working folder. The Vite score service is disposable. Restarting the server loses the local leaderboard. [Agent checks](agent-mode.md#verification) · [SDK guide](agent-sdk.md)

## Test a buff locally

Run `pnpm dev` and open [Test buffs](http://localhost:5174/?autostart=human&name=BuffTest&buffTest=1). Pick any buff to start playing immediately. Press **B** or choose **Test buffs** in the pause menu to freeze the game and choose again. A new choice replaces the active effects by default. Check **Stack with active buffs** to test combinations. **Clear all** resumes without any buffs.

The picker uses the normal pickup effects and simulation timers. It requires `buffTest=1` in Human mode on the local development server. Test runs skip the initial countdown and cannot submit scores or update session bests. Return to the lobby to play normally. Verify the picker with `pnpm test:e2e buff-picker.spec.ts` or `PW_POINTER_LOCK=1 pnpm test:e2e:headed buff-picker.spec.ts` for native mouse capture.

## Compare desktop combat kits

Use [M4A1 and British regulars](http://localhost:5174/?autostart=human&name=Review&kit=m4-british), [SMG and Brazilian recon](http://localhost:5174/?autostart=human&name=Review&kit=smg-brazilian) or [AK and Raiders](http://localhost:5174/?autostart=human&name=Review&kit=ak47-raiders). Any primary can pair with any squad. Remove the kit parameter for normal rotation. Locally these are unranked. Run `pnpm test:e2e combat-kits.spec.ts kit-viewmodel.spec.ts kit-audio.spec.ts` to verify retries, session isolation, animation and delayed speech. The two performance commands accept `--kit m4-british` or another fixed pairing and check the actual choice. Default measurements use `ak47-raiders` for a stable comparison.

For identity checks, compare the same position and light at 5, 12 and 18 m, with the HUD hidden. Hold the player gun fixed while varying the squad, then hold the squad fixed. For audio, start with one level-matched shot per gun. Test empty and partial reloads away from the previous shot’s decay. Keep cold guesses separate from trials after hearing a labeled example. A listener can match two takes correctly while swapping their weapon names. Check nearby calls against sustained fire and recheck the end of each voice line without firing.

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

[PR CI](../.github/workflows/ci.yml) checks map freshness, types, unused code, non-browser tests, PostgreSQL, the production build, `pnpm perf:check` and `pnpm test:e2e:smoke`. Smoke covers the cases tagged `@smoke`, including a real network deadline. The full browser suite and map review are separate.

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
| Extended release rehearsal | `pnpm qa:release` combines map freshness, non-browser tests, traversal, completion QA, bot smoke, build and both automatic and fixed-quality device checks. Requires local Chrome and an idle desktop GPU. |

`pnpm smoke:bots` keeps screenshots, observations and a report in `artifacts/playwright/`. It saves a full trace on failure. Set `CAPTURE_TRACE=1` to keep one on success.

Run `smoke:headshot-kill-perf`, `smoke:orb-scaling-perf` or `smoke:wave-ammo-reset` with `pnpm --filter @clawd-strike/client <command>` against dev port 5174. For `smoke:loading-screen-perf`, build first and run `pnpm --filter @clawd-strike/client preview --port 4174`.

For startup changes, run `pnpm test:e2e lobby-preparation.spec.ts human-boot-gate.spec.ts runtime-boot.spec.ts`. Compare a fresh direct start, a short menu visit and waiting for a fully prepared lobby. In automated Chrome, add `?bootGate=1` to exercise the same graphics preparation as a human. Measure from submission to the overlay disappearing separately from the five-second countdown. Verify full-quality views and moving frame times with the same viewport, device pixel ratio, seed and graphics profile.

## Performance of the built game

Run `pnpm build` first. To check a separate build, append `--dist artifacts/candidate/dist` to either performance command. Paths are relative to the repository root. The [runner](../apps/client/scripts/check-performance.mjs) serves that directory on loopback, applies the cache headers in `vercel.json` and isolates score and telemetry requests. It submits the Human form, keeps the game audio workload with browser output muted, and checks a new tab in the same temporary disk profile. A fresh incognito tab can evict the scene and invalidate the warm comparison.

**Every PR and push to main** runs `pnpm perf:check` in pinned Chromium with SwiftShader. Install the browser as described above. Software rendering checks the scene and downloads at 640 × 360. It cannot predict desktop FPS. CI retains `launch-performance` for seven days.

- The launch must transfer under 60 MB cold and under 8 MB on return through the first game click and its audio requests. A repeat may revalidate a cached file but must download no scene bodies. Source fallback requests fail even when served from cache. Resource Timing includes a header allowance. CDN compression and local cache eviction can change these figures.
- The default spawn allows up to 2 GiB of requested RG8, RGBA8 and sRGB8_ALPHA8 texture storage including mipmaps, 1,050 draws and 2.8 million triangles. The storage estimate excludes other formats, buffers and driver decisions. It does not measure VRAM residency. This Human view includes the rifle and ten enemies. Authored camera budgets still apply separately.
- Both CI and device checks require the default desktop HDR pipeline with ambient occlusion, grading and shadows. Direct canvas recovery keeps the game playable on limited devices but invalidates the benchmark.
- Missing assets, failed requests, console errors, renderer and runtime warnings, absent draws and a visibly empty world fail. Browser and SwiftShader warnings such as missing parallel shader compilation remain in the logs for review. The image check samples contrast, edges and saturation away from the HUD. Review the actual frames for visual quality.

**Before release**, run these hardware checks separately in Chrome with an idle GPU. They use a 100 Mbps download cap, 30 ms latency and device pixel ratio 1. Launch timing ends when the lobby disappears. The five-second menu test leaves the page untouched for the first 3.5 seconds to verify engine preloads and scene requests without a gesture. For changes near the 3 s return target, compare multiple fresh profile pairs on the same machine and report all misses. The return time includes the first verified frame and the lobby fade. Track the countdown separately.

| Command | What it measures |
|---|---|
| `pnpm perf:device` | Automatic desktop quality targeting 60 FPS. The report records adjustments to resolution, ambient occlusion and antialiasing. |
| `pnpm perf:device --fixed` | The same desktop workload at full quality with `dynres=0`. The run fails if any measured frame changes canvas size or a renderer report loses full-resolution AO, 4× world MSAA or grading. Use the same machine and Chrome version across builds. |
| `pnpm perf:device --weak` | Automatic quality targeting 30 FPS on a weaker machine. This checks real hardware and cannot simulate a slower device. |

| Check | Target | Fails the device check |
|---|---|---|
| Cold navigation with immediate submission | Under 10 s | Over 15 s |
| Remaining wait when submitting 5 s after navigation, including any input stall | Under 5 s | Over 8 s |
| New tab with a warm cache | Under 3 s | Over 5 s |
| Automatic movement at 1080p and 1440p with ten enemies | 60 FPS desktop, 30 FPS weaker | Average or median below 90% of target, or p95 frame gap over two target frames |
| Fixed countdown and movement at 1080p | 60 FPS | Average or median below 54 FPS, or p95 over 33.33 ms |
| Fixed countdown and movement at 1440p | 60 FPS | Average or median below 35 FPS, or p95 over 50 ms |
| First trigger at 1440p | No visible hitch | Any gap overlapping the opening 250 ms exceeds five target frames (83 ms desktop, 167 ms weaker) |
| 36 seconds of combat at 1440p | Same cadence as movement | Misses the movement limits or any gap exceeds six target frames (100 ms desktop, 200 ms weaker) |

The M3 Pro reference measured about 39 FPS at the opening camera with 1440p quality locked. The 35 FPS floor guards against regressions while the target stays at 60. A passing fixed run can still miss that target. Keep the automatic and fixed results separate. A native canvas can hide reductions in AO or MSAA.

Locked high-quality desktop Human play can copy resolved depth to an R32F texture for the horizon search. This avoids repeatedly sampling a slower depth attachment without changing the sample count, timing, radius or shadow math. The path requires explicit `dynres=0`, native 1× density, matching AO dimensions, 4× MSAA, a reported memory tier of at least 8 GB, a supported complete framebuffer, and a surface larger than 1080p but no larger than 2560 × 1440 by pixel count. At most 14.1 MiB is allocated. Auto, mobile, Agent, QA, software rendering and missing memory hints retain the original path. Revisit it if other GPU profiles lose frame time or the matched depth and ambient-shadow buffers diverge. Run `pnpm test apps/client/src/runtime/render/NativeDepth.test.ts apps/client/src/runtime/render/Renderer.test.ts` and both desktop measurements.

Device runs time the five-second countdown and eight seconds of movement without firing at each resolution. The countdown begins during the lobby fade and ends on the first submitted frame after the number disappears. Automatic quality can adjust during that window, so its countdown is reported separately from the movement limits. The [sustained combat test](../apps/client/scripts/check-performance.mjs) opens a separate Human tab, cycles WASD once per second and holds fire for two seconds out of every four. It revisits the same street views to exercise changing scene load. Camera resets do not count toward movement. Local damage protection keeps the player alive. The ammo HUD must show a first shot from a full magazine, a reload restoring rounds and continued fire after 20 seconds. Read the countdown HUD before requesting the full scene snapshot. Repeated debug serialization can block the very frames used to calibrate graphics. The combat JSON logs quality transitions on the same clock as the shots. Both combat and encounter reports retain every submission gap of at least 50 ms in `stalls`. Inspect overlapping browser long tasks, canvas size and quality changes before attributing stalls. The encounter offset starts at stack activation and combat uses the first trigger. These diagnostics run after sampling and leave the performance limits unchanged.

A separate 1080p encounter requires walking through an Adrenaline Rush orb and registering a real kill with Aimbot, Bottomless Mag, Explosive Rounds and Chain Lightning stacked. The local harness places the camera near seeded Raider positions and releases the trigger between shots. Both pickup and stacked fire must meet the normal cadence limits and six-frame worst-gap budget. This case supplements the 36-second reload test.

Each run writes a fresh directory under `artifacts/performance/`. Check `report.json` for quality changes, average and median FPS, and p95, p99 and worst gaps between frame submissions. `firstShotMs` measures mouse-down to the first submitted frame showing spent ammo. Compare `triggerMs` in `combat-1440.json` with the surrounding submissions. Keep both ends of each gap, including the submission before mouse-down. A single shader stall can disappear even at p99. Review request timings, long tasks and renderer logs. Keep screenshots, expensive state dumps and profiling outside timed runs.

Compare `fixed-*.png` at native resolution across builds on the same machine. These poses use the same seed with dynamic resolution disabled and HUD hidden in every device profile.

Keep the [limits](../apps/client/scripts/lib/launchPerformance.mjs) stable. Investigate misses on the same hardware and profile. A deliberate workload change needs matched reports, frame review and an explanation in the PR before adjusting a limit. Run `pnpm test apps/client/scripts/lib/launchPerformance.test.mjs` when changing the checks.

## Real PostgreSQL integration

For store changes or CI failures, set `TEST_POSTGRES_URL` to a disposable local database named `clawdstrike_test` or `clawdstrike_test_<suffix>` on loopback or a local Unix socket. The role needs database creation rights. `pnpm test:postgres` creates a separate database and retains it for diagnosis. Without that URL the normal server suite skips this test and the required integration command fails. [Coverage and target restrictions](../server/realPostgres.integration.test.ts)

For Human scoring tests use the isolated Vite server with the original kit and `?practice=0`. This development-only switch excludes fixed kits, automated clients and playtest assists. It cannot opt QA sessions into a production board. Test the actual five-second countdown, offline fallback, retries and review messages with `pnpm test:e2e shared-champion.spec.ts graphics-launch.spec.ts`.

Use `pnpm test:agent-budget` to exercise the production league code against instrumented storage without connecting to a service. It verifies a 5,000-start limit, rejects the next request, includes cleanup and overtime across midnight, and checks the [daily write budget](deployment.md#capacity-and-release-checks). It uses synthetic outcomes. Run `pnpm cloudflare:package` after a client build to verify real game replays locally in workerd.
