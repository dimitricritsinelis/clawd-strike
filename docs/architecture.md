# Architecture

## Where shared code belongs

[apps/shared](../apps/shared/) holds contracts shared with the server or SDK, including player names, scores and gameplay profiles. Keep these imports safe in Node. [apps/client/src/shared](../apps/client/src/shared/) holds client helpers such as browser detection, UI fonts and the leaderboard client. This split lets the menu and game share browser code without pulling it into server builds.

## Launch and simulation

[Launch](../apps/client/src/main.ts) starts the map, artwork, weapon and raider warmup from the menu. [Model preparation](../apps/client/src/runtime/bootstrap/modelWarmup.ts) schedules props and facades together in bounded queues, prioritizing the selected spawn and direction. Map and model requests start immediately. The floor and wall texture batches let the browser finish loading the lobby first, with a 400 ms cap for stalled menu art. Otherwise those image elements can prolong the browser’s loading indicator. Save-data, slow-network and low-memory hints defer heavy requests until submission. Invalid agent links also wait for correction to avoid starting model decodes just before navigation. On desktop and touch devices, human graphics preparation begins as soon as the lobby has painted. Direct links use the same name form with the validated name filled in and start immediately. They have no time during name entry to hide the wait.

[Bootstrap](../apps/client/src/runtime/bootstrap.ts) builds one inert scene behind the lobby. It waits for a valid player name before it exposes the runtime API, activates controls or begins a competitive run. A switch to Agent mode cancels any speculative human scene. The lobby keeps its public API during preparation. Submission locks the form in place without showing loading text, a progress bar or a busy cursor. Once ready, the lobby alone fades away over the rendered game so the page background never flashes through. Reduced motion skips the fade. Reserve the banner for errors that need player action. A failed launch releases its resources so the player can retry.

[Scene construction](../apps/client/src/runtime/map/world/sceneBuild.ts) uses the same steps for synchronous map tools and sliced human startup. Yield to ordinary browser tasks between steps so the menu can paint and take input. Compile the world against the composer's actual render target and the first-person weapon against the canvas. The browser initializes the weapon and spawn-visible textures first, follows with off-camera assets, and draws a hidden frame. Keep the full-resolution scene, the existing timeout protections and the final draw. Deferring expensive uploads until combat would trade launch time for stutters.

| Change | Start here |
|---|---|
| Player movement and collision | [PlayerController](../apps/client/src/runtime/sim/PlayerController.ts), [collision solver](../apps/client/src/runtime/sim/collision/Solver.ts) |
| Simulation, weapon updates and drawing | [Game](../apps/client/src/runtime/game/Game.ts), [weapon and animation guide](weapons.md) |
| Enemy behavior, movement and animation | [EnemyManager, EnemyController, TacticalGraph and RaiderAnimation](../apps/client/src/runtime/enemies/) |
| Touch and desktop controls | [Input](../apps/client/src/runtime/input/), [in-game HUD and menus](../apps/client/src/runtime/ui/) |
| Economy, waves and competitive balance | [Gameplay tuning](../apps/client/src/runtime/tuning/gameplayTuning.ts), [shared profile identity](../apps/shared/gameplayProfile.ts) |

Desktop human, mobile human and desktop agent runs have separate profile identities. The balance fingerprint contributes to the tuning revision and leaderboard board key. Keep shared tuning importable from Node and the atlas worker free of DOM dependencies. [Board keys](../apps/shared/highScore.ts) · [Public contract](../apps/client/public/skills.md)

## Enemy search and pursuit

[EnemyController](../apps/client/src/runtime/enemies/EnemyController.ts) checks magazine capacity and reserve whenever a reload starts. A cached tactical order can still say RELOAD on the frame that finishes a refill. Restarting the timer on that order used to keep a fully loaded enemy out of combat. Leave the planner's timing independent of the ammunition check.

Garden Circuit keeps ten enemies per wave. [Shared tuning](../apps/client/src/runtime/tuning/gameplayTuning.ts) starts a search after nine seconds in the first two waves and eight thereafter. Contact can occur earlier. [EnemyManager](../apps/client/src/runtime/enemies/EnemyManager.ts) reserves separate rooms, sends roamers to opposite outer lanes and lets each searcher check its destination before marking it clear. With three survivors the squad immediately replans, using its pressure pace between rooms and favouring busy junctions when it lacks a lead. Damage, reaction times and simultaneous fire limits still follow the normal tier. Check gaps between encounters and the time to reach the last enemies before reconsidering wave size.

Only the initial start is known. Sightings stay local until a delayed radio report arrives. A gunshot needs a living listener to be relayed. Footsteps stay local. Reports describe a nearby navigation point and keep the original observation time. The last footstep expires after at most three seconds and other clues after eight. Repeated reports from one room can send one responder toward the contact and another to a different door. [Tactical paths](../apps/client/src/runtime/enemies/TacticalGraph.ts) weight distance in metres and exclude the room interior on the approach to the alternate door. Treating a long connection as a flat cost of one previously made a trip through Dyers Alley cheaper than the nearby souk arch.

### Raider spacing

[RaiderFormation](../apps/client/src/runtime/enemies/RaiderFormation.ts) snapshots living raiders before movement. Nearby runners on similar courses can form a temporary group of up to four. A pair staggers, a third opens the other shoulder and a fourth trails. A wall limits them to one open side and a narrow passage compresses them into a file. Keep the group local. A blocked sightline, incompatible height, diverging route or active engagement cancels the pull. A small preference for the existing lead prevents swaps on nearly level starts.

Spacing is a steering preference applied before acceleration. Every raider keeps its own waypoint and speed limit. Close neighbors ease off or pass one another even outside a formation. Keep the 0.6 m body collision limit and wall solver as the final constraints. Increasing the physical radius to spread runners would block narrow routes. The standard spacing is 1.45 m. Revision r8 separates records under these movement rules.

## Combat HUD

[Sightline](../apps/client/src/runtime/ui/combatHud.css) keeps health and ammunition in the lower corners and the elapsed wave timer centered. Health and ammo use numbers. The progress bar below ammo appears only during a reload and disappears on completion or cancellation. Health includes Iron Skin, with the warning color driven by health alone.

[ScoreHud](../apps/client/src/runtime/ui/ScoreHud.ts) shows score above kills and headshots on both desktop and touch. Session best and world champion appear only in Pause under Records. The public API still reports them and the death screen still reports the completed run. The [kill feed](../apps/client/src/runtime/ui/KillFeed.ts) sits under the score and shows the most recent four eliminations for three seconds. Each row shows just the kill symbol and enemy name. The total score above the feed includes all bonuses. A white rifle marks a standard kill and a gold target marks a headshot. The original headshot artwork scales with the viewport below the timer to keep the crosshair clear.

[Buff captions](../apps/client/src/runtime/ui/BuffTextHud.ts) show active effects and remaining seconds. Persistent Iron Skin shows remaining shield points. Keep the clock clear of icons and check four simultaneous effects against the touch controls when changing spacing.

## Enemy nameplates

[Raider callsigns](../apps/client/src/runtime/enemies/RaiderCallsigns.ts) rotate ten at a time on each spawn. A session uses all 120 before refilling, excluding the previous wave when picking the first ten after a refill. Retrying in the same session continues the rotation. New sessions use an independent random seed. Keep the existing spawn IDs stable because they drive AI, formation preferences and voices. The kill feed and the nameplate share the current callsign.

[Enemy names](../apps/client/src/runtime/enemies/EnemyNameplate.ts) intentionally remain visible through walls so players can find fights quickly on Garden Circuit. Each label follows the animated head. The nearer name takes priority when labels overlap. Keep the other red Vs visible at the projected crowns, separating only colliding markers by the smallest available horizontal offset. Prefer the previous side on a near tie to avoid jitter. Keep this separate from enemy perception, public targeting and bullet collision, which still respect cover.

## Movement animation and footsteps

[PlayerGait](../apps/client/src/runtime/game/PlayerGait.ts) measures ground travel after collision. It drives local footsteps, arm movement and the small response to strafing or backing up. Holding movement against a wall used to keep a full stride playing. Short taps now carry the remaining time to the next footfall. Enemy hearing retains its own cadence and crouch attenuation. It measures actual horizontal travel so pressing against a wall stays silent.

The [Raider builder](../assets/source/enemy-raider/build.py) authors a 20-bone skeleton and nine clips. It solves poses before attaching each action and repeats the first sample at the end. Evaluating active Blender tracks during the solve used to put idle transforms into the first frame of every gait. The hips lead, the spine steadies the rifle and the wrists keep their grip. The pack follows the upper straps with a delayed swing. The hard holster follows the thigh so it keeps its shape while the trousers flex.

[RaiderPosture](../apps/client/src/runtime/enemies/RaiderPosture.ts) shares the aim correction between the chest and rifle. The muzzle socket's local +X follows the barrel. Solve using the actual offset to avoid aiming past a nearby target. Both grip targets follow the same rifle transform. Each arm solves its own elbow bend, so the stock can recoil first and the shoulders can absorb the kick a little later. The head steadies the gaze and the pack trails turns. The spawn position offsets each Raider's breathing without drawing from the simulation's random sequence.

The enemy keeps a permanent two-handed grip. Magazine count, reserve and reload timers remain in [EnemyController](../apps/client/src/runtime/enemies/EnemyController.ts). A reload still blocks firing while the Raider continues to aim or carry the weapon according to sight. The old visual exchange clipped the support glove and interfered with the more frequent aiming and movement poses. Keep reload state out of the pose inputs. Enemy sound cues, shot rays, spread and hitboxes are independent of the rig.

[RaiderAnimation](../apps/client/src/runtime/enemies/RaiderAnimation.ts) measures travel after collision. Combining the forward and lateral distances with their stride lengths keeps diagonal cadence between the two straight gaits. Adding their rates made diagonal steps too fast. The walking clips keep each foot down for 56% of a cycle forward or backward and 50% sideways. Staggered sidesteps keep the boots clear. Runs allow both feet off the floor. When changing a stride, match the contact windows in Blender and the runtime.

On direction changes, the supporting boot pivots around its current sole contact while the free foot clears the ground. A sidestep banks the sole and shortens the leading step, leaving room for the trailing boot. Forward swing tucks the heel under the knee and eases back to the authored contact. Faster turns shorten the time on one foot. Simply narrowing both lanes made the cuffs intersect. Resolved velocity drives a small, damped weight shift on acceleration and braking. Slow reversals use the blended direction so a brief lateral step cannot keep the old boot under load. The swing widens before diagonal touchdown. An overextended leg releases its toe early and the pelvis recovers gradually to avoid a sudden drop and snap back. On stops the Raider finishes the open step and keeps a staggered stance for a restart. Each boot has a slope-aligned contact shadow that rotates with the foot and fades as the sole lifts. Heel and forefoot shading share one plane per boot. This keeps the sun shadow map cached.

Waiting for the direction blend to finish let the boot slide. The browser test measures a rigid sole point independently of the animation's contact flag at 30, 60 and 120 Hz. If adjusting foot roll or stride timing, check for a second landing just before the cycle wraps, and verify the stop, peek and diagonal blends at both detail levels.

Footfalls trigger enemy audio with a 120 ms cooldown per character. The local mix fades from 15 to 20 m so a distant group cannot mask nearby steps. Until the model loads, the same distance-based gait provides timing. Hit reactions and the short fall affect the render rig only. Recheck both detail levels, slopes, turns, stops mid-stride and live encounters after rig changes. [Raider browser checks](../apps/client/playwright/enemy-raider.spec.ts)

## World and rendering

The client loads the committed Bazaar map, builds traversal geometry and colliders, then installs facade models, props and atmosphere dressing. The map guide identifies the source for each layer. Asset loading selects model and material IDs used by the scene. Some textures also have direct runtime consumers. [Map](map.md) · [Asset loading](../apps/client/src/runtime/bootstrap/assetLoading.ts) · [Asset pipeline](assets.md)

Desktop Bazaar builds a two-channel [lighting volume](../apps/client/src/runtime/map/atmosphere/bazaarLight.ts) once during world assembly. The red channel estimates visible sky beneath the installed overhangs. The green channel estimates reflected sunlight from nearby paving using the scene sun direction and the height of each traversal surface. The material shader samples both with one filtered lookup. The grid uses ⅓ m cells, so ambient occlusion still supplies close contact shadows. Rebuild the volume if the sun direction or overhead geometry changes.

The [pause menu](../apps/client/src/runtime/ui/PauseMenu.ts) uses the Courtyard side panel for navigation, How to play and Controls. Records and [Wave clear](../apps/client/src/runtime/ui/RoundEndScreen.ts) share the centered Mosaic panel. Escape returns to the parent screen first. Pausing freezes the five-second break, including its two-second wait before Continue. Wave results use the current wave's score. The combat HUD tracks the entire run.

Only collecting or shooting a dropped orb grants a buff. Drops from the last kill carry over like other drops. Ten headshots still score double per kill and give no automatic effects. Keep the drop list, captions and guide synchronized through [BUFF_TYPES](../apps/client/src/runtime/buffs/BuffTypes.ts) and [BuffDisplayCopy](../apps/client/src/runtime/ui/BuffDisplayCopy.ts). The pickup-only balance revision separates these runs from records earned under earlier rules.

The world and first-person view use separate cameras. Desktop quality controls surface resolution, pixel ratio and ambient occlusion. Software GL waits for its first draw to complete before reporting readiness. QA, shots and agent runs default to fixed resolution. [Renderer](../apps/client/src/runtime/render/Renderer.ts) · [Quality and URL controls](../apps/client/src/runtime/utils/UrlParams.ts)

The two intermediate ambient occlusion targets store only single-channel half-float visibility. The shared beauty depth supplies the surface positions. The grading pass writes tone-mapped sRGB to the canvas using Three.js shader chunks. Keep it last to avoid another full-size HDR read and write. AO-only rendering retains the separate output pass. [Dynamic resolution](../apps/client/src/runtime/render/DynamicResolution.ts) uses the larger of the median and mean frame time after discarding one outlier per window. A median alone allowed recurring missed refreshes to trigger resolution increases. The controller waits six seconds before trying a higher ratio and backs off if it cannot sustain the target. Compare moving gameplay at both adaptive and fixed resolution when tuning it.

### Mobile rendering

Desktop Bazaar is the visual reference. To reduce GPU work, [mobile startup](../apps/client/src/runtime/bootstrap.ts) prepares the mobile rendering path, limits pixel density and disables shadows, ambient occlusion and postprocessing. The [material loader](../apps/client/src/runtime/bootstrap/assetLoading.ts) also selects plain floors and walls (`blockout`). The base paving stays flat and the older street decorations tied to textured walls are omitted. [Garden Circuit](../apps/client/src/runtime/map/world/buildBlockout.ts) keeps the new courtyards, portals and cover on mobile with simplified finishes.

Restoring all 120 original facade textures reproduced the same flat ground and missing decorations at `SHOT_02_SPAWN_A_TO_BAZAAR`. Keep [texture size](assets.md#bazaar-packages) separate from scene detail. When revisiting mobile quality, compare that camera with desktop and measure frame time and memory on a phone before choosing which effects to restore.

## Browser agents

Agent runs enter through the loading screen or `?autostart=agent&name=...`. The SDK reads `agent_observe()` and sends actions through `agent_apply_action()` on a real-time cadence. The compatibility hook `advanceTime()` advances simulation and animation before drawing the final state. Keep internal QA observations out of the public API. Use `pnpm sdk:export` for a read-only preview. To create a legacy snapshot, pass `--out <new-directory>` outside this repository. Updates check file hashes before overwriting or retiring managed files. [Contract](../apps/client/public/skills.md) · [SDK compatibility](../scripts/sdk/template/README.md)

## Shared champion

[LocalRunStats](../apps/client/src/runtime/game/LocalRunStats.ts) counts every local shot and kill, including play before the server accepts a session. Both HUDs display the same score. [SharedChampionRunLifecycle](../apps/client/src/shared/sharedChampionRunLifecycle.ts) separately tracks eligible play for the leaderboard. `GET /api/high-score` reads the champion. The server validates submissions through `/api/run/start` and `/api/run/finish`. Admin stats require bearer authentication. The Vercel handlers use the shared server modules and Postgres. Vite uses the same handlers with an in-memory store scoped to the dev server process. [API routes](../api/) · [Stores](../server/store/) · [Deployment](deployment.md)
