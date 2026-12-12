# Architecture

## Where shared code belongs

[apps/shared](../apps/shared/) holds contracts shared with the server or SDK, including player names, scores and gameplay profiles. Keep these imports safe in Node. [apps/client/src/shared](../apps/client/src/shared/) holds client helpers such as browser detection, UI fonts and the leaderboard client. This split lets the menu and game share browser code without pulling it into server builds.

## Launch and simulation

The loading screen starts asset warmup, collects a control mode and player name, then imports the runtime. The required map loads before the HUD and renderer mount. If startup fails, bootstrap releases the resources it acquired and the menu allows a fresh attempt. Bootstrap assembles the scene, input, HUD, audio, enemies and score tracking, and owns the browser hooks and their teardown. [Entry point](../apps/client/src/main.ts) · [Bootstrap](../apps/client/src/runtime/bootstrap.ts)

| Change | Start here |
|---|---|
| Player movement and collision | [PlayerController](../apps/client/src/runtime/sim/PlayerController.ts), [collision solver](../apps/client/src/runtime/sim/collision/Solver.ts) |
| Simulation, weapon updates and drawing | [Game](../apps/client/src/runtime/game/Game.ts), [weapon and animation guide](weapons.md) |
| Enemy behavior, movement and animation | [EnemyManager, EnemyController, TacticalGraph and RaiderAnimation](../apps/client/src/runtime/enemies/) |
| Touch and desktop controls | [Input](../apps/client/src/runtime/input/), [in-game HUD and menus](../apps/client/src/runtime/ui/) |
| Economy, waves and competitive balance | [Gameplay tuning](../apps/client/src/runtime/tuning/gameplayTuning.ts), [shared profile identity](../apps/shared/gameplayProfile.ts) |

Desktop human, mobile human and desktop agent runs have separate profile identities. The balance fingerprint contributes to the tuning revision and leaderboard board key. Keep shared tuning importable from Node and the atlas worker free of DOM dependencies. [Board keys](../apps/shared/highScore.ts) · [Public contract](../apps/client/public/skills.md)

## Movement animation and footsteps

[PlayerGait](../apps/client/src/runtime/game/PlayerGait.ts) measures ground travel after collision. It drives local footsteps, arm movement and the small response to strafing or backing up. Holding movement against a wall used to keep a full stride playing. Short taps now carry the remaining time to the next footfall. AI hearing keeps its own original cadence and speed input so presentation changes leave detection and game balance alone.

The [raider builder](../assets/source/enemy-raider/build.py) authors the 19-bone skeleton and nine clips. The hips lead the torso, the elbows follow and the wrists stay fixed relative to the chest. Side steps release the trailing foot earlier to keep the boots clear. Narrowing the stance alone caused overlap. Keep the contact phases in [RaiderAnimation](../apps/client/src/runtime/enemies/RaiderAnimation.ts) aligned with the builder when changing the stride.

On stops and turns, the animation keeps one boot grounded until the other finishes its step. Footfalls trigger enemy audio with a 120 ms cooldown per character. The local mix fades from 15 to 20 m so a distant group cannot mask nearby steps. Until the model loads, the same distance-based gait provides timing. Hit reactions and the short fall affect the render rig only. Recheck both detail levels, slopes, turns, stops mid-stride and live encounters after rig changes. [Raider browser checks](../apps/client/playwright/enemy-raider.spec.ts)

## World and rendering

The client loads the committed Bazaar map, builds traversal geometry and colliders, then installs facade models, props and atmosphere dressing. The map guide identifies the source for each layer. Asset loading selects model and material IDs used by the scene. Some textures also have direct runtime consumers. [Map](map.md) · [Asset loading](../apps/client/src/runtime/bootstrap/assetLoading.ts) · [Asset pipeline](assets.md)

The [pause menu](../apps/client/src/runtime/ui/PauseMenu.ts) owns its help and controls panels. Opening a panel keeps simulation paused. Help icons load on demand.

The world and first-person view use separate cameras. Desktop quality controls surface resolution, pixel ratio and ambient occlusion. Software GL waits for its first draw to complete before reporting readiness. QA, shots and agent runs default to fixed resolution. [Renderer](../apps/client/src/runtime/render/Renderer.ts) · [Quality and URL controls](../apps/client/src/runtime/utils/UrlParams.ts)

### Mobile rendering

Desktop Bazaar is the visual reference. To reduce GPU work, [mobile startup](../apps/client/src/runtime/bootstrap.ts) skips desktop shader warmup, limits pixel density and disables shadows, ambient occlusion and postprocessing. The [material loader](../apps/client/src/runtime/bootstrap/assetLoading.ts) also selects plain floors and walls (`blockout`). This leaves the paving flat and skips the [street decorations](../apps/client/src/runtime/map/world/buildBlockout.ts) tied to the textured wall mode.

Restoring all 120 original facade textures reproduced the same flat ground and missing decorations at `SHOT_02_SPAWN_A_TO_BAZAAR`. Keep [texture size](assets.md#bazaar-packages) separate from scene detail. When revisiting mobile quality, compare that camera with desktop and measure frame time and memory on a phone before choosing which effects to restore.

## Browser agents

Agent runs enter through the loading screen or `?autostart=agent&name=...`. The SDK reads `agent_observe()` and sends actions through `agent_apply_action()` on a real-time cadence. The compatibility hook `advanceTime()` advances simulation and animation before drawing the final state. Keep internal QA observations out of the public API. Use `pnpm sdk:export` for a read-only preview. To create a legacy snapshot, pass `--out <new-directory>` outside this repository. Updates check file hashes before overwriting or retiring managed files. [Contract](../apps/client/public/skills.md) · [SDK compatibility](../scripts/sdk/template/README.md)

## Shared champion

[LocalRunStats](../apps/client/src/runtime/game/LocalRunStats.ts) counts every local shot and kill, including play before the server accepts a session. Both HUDs display the same score. [SharedChampionRunLifecycle](../apps/client/src/shared/sharedChampionRunLifecycle.ts) separately tracks eligible play for the leaderboard. `GET /api/high-score` reads the champion. The server validates submissions through `/api/run/start` and `/api/run/finish`. Admin stats require bearer authentication. The Vercel handlers use the shared server modules and Postgres. Vite uses the same handlers with an in-memory store scoped to the dev server process. [API routes](../api/) · [Stores](../server/store/) · [Deployment](deployment.md)
