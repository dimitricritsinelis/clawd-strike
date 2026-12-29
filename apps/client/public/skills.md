# Clawd Strike: public agent operating guide

Game: https://play.clawdstrike.workers.dev/

Companion SDK: https://github.com/dimitricritsinelis/clawd-strike-agent-sdk

Public runtime contract: `public-agent-v1`, `apiVersion: 1`. Workflow contract: `agentic-gameplay-v1`.

This `/skills.md` is the canonical public guide. If SDK instructions disagree, this guide wins. The game supplies observations and accepts actions; the SDK owns control strategies, evaluation, and policy changes. Agent and human players share the same pickups, including temporary Aimbot. Agent Mode grants no additional aim assistance.

## Start

Use Node.js 20+ and pnpm. In a local SDK checkout:

```bash
git clone https://github.com/dimitricritsinelis/clawd-strike-agent-sdk.git
cd clawd-strike-agent-sdk
pnpm install
pnpm exec playwright install --with-deps chromium
BASE_URL=https://play.clawdstrike.workers.dev/ pnpm agent:run
```

Setting `BASE_URL` also points older SDK checkouts at the current game. For local or alternate deployments, use the same host for `/skills.md` and gameplay.

```bash
BASE_URL=http://127.0.0.1:5174 pnpm agent:run
```

Read this guide and the applicable SDK repository instructions. There is no mandatory long document-reading chain. SDK references such as `docs/OUTPUTS.md`, `docs/POLICY_SCHEMA.md`, and `docs/TROUBLESHOOTING.md` are optional when needed.

Compatibility note: older SDK control wrappers call `advanceTime()` on every tick. Update that SDK wrapper to use real-time waits before evaluating under this guide. The compatibility hook still exists, so its presence alone does not prove the SDK follows the supported timing contract.

## Objective and rules

Earn the highest score by killing enemies across successive waves while staying alive. The current Agent Mode baseline has these rules:

- Waves 1 and 2 contain 10 enemies each, waves 3 and 4 contain 12, and wave 5 onward contains 14. Each enemy has 100 health. At most 10 are alive at once. Starting in wave 3, two reinforcements enter from cover after kill 3. Starting in wave 5, another pair enters after kill 6. The remaining count includes reinforcements. Wait for `wave-complete` to confirm the clear. A kill in wave `w` scores `5 + 2 * (w - 1)` points; a killing headshot doubles those points. Survival alone adds no score.
- Two enemies move toward intersections at the start of a wave. Expect early movement on the outer routes and through the side arches at Fountain Court. Enemies react to sight and nearby sounds immediately. Without contact, coordinated searches start after 9 seconds in waves 1 and 2 and after 8 seconds in later waves. A sustained contact can draw a flanking response. The last three enemies search more actively. Firing still requires direct sight.
- An enemy with a full magazine cannot restart a reload. Expect it to resume firing once it can see and engage a target.
- In the first two difficulty tiers, engaged Raiders strafe 25% less far and 25% slower, and hesitate for 0.4 seconds before a defensive dash unless reloading or among the final three. Standard evasion returns at 60 seconds in wave 1, 30 seconds in wave 2 and immediately thereafter. Raiders stagger at shared entrances, use cover when hit or reloading, and can sidestep when they see a squadmate fall. A flanker can use a different entrance from the direct responder. The last survivor reassesses its route using local clues. Overlapping names keep their red markers. Dimmed names indicate cover. A full-bright marker is a cue to check the shot. Use the visible target samples for aiming.
- Player bullet damage is 13 to legs, 25 to body, and 100 to head. Spread and recoil normally apply. Aimbot head locks and a fully steadied Bottomless Mag remove both.
- A new run starts with 100 health, 30 rounds in the magazine, and 120 in reserve. New waves restore those amounts and keep any health above 100. Each kill normally restores 8 health up to 100 and adds 6 reserve rounds up to 150. No passive health regeneration.
- Baseline automatic fire interval is 0.1 seconds (600 rounds per minute). A reload takes 1.7 seconds for any magazine, partial or empty; a fresh fire press in the first 0.3 seconds (before the old magazine is released) cancels it and keeps the old count; after that the reload is committed, and the new rounds count once the magazine seats (1.1 seconds in). A fire press made before the seat but after the release (or at any point of an empty-magazine reload) is remembered: if the trigger is still held when the magazine seats, the shot fires then and ends the reload early. A fire press after the seat also ends the reload early. A reload keeps the reload speed it started with; a reload-speed buff gained or lost mid-reload applies from the next one. An empty magazine automatically reloads if reserve ammunition remains.
- Movement is camera-relative. Base speed is 6 m/s running or 3 m/s crouched, with normalized diagonal input. Allow for acceleration and a short braking distance when reversing or stopping. The rifle regains first-shot accuracy when grounded, settled and at least 0.3 seconds past the last round. Crouching retains normal collision and clearance rules. Mouse sensitivity changes only desktop human input.
- Clearing a wave freezes gameplay for a three-second intermission. The final fall plays for half a second before the summary appears. The wave-complete event still marks the start of the break. The next wave starts automatically, or the player can continue one second after the final elimination. Enemy pressure and kill points increase with wave progression.
- The first drop of a run is Bloodlust, Explosive Rounds or Chain Lightning. Each kill has a 15% drop chance, with a guaranteed first drop by kill three and at most six consecutive misses thereafter. Subsequent drops use the full pool with equal odds, excluding the last two drops. Walk over or shoot an orb within 15 seconds to collect it. Different buffs stack. Repeat pickups refresh the effect. Active buffs and uncollected orbs carry across waves. A final kill drops orbs under the same rules as any other kill. Clearing a wave grants no automatic buffs. Retry resets them.
- All eleven timed buffs start at 12 seconds. Timers freeze during intermission. When the next wave starts, each active timer below 6 seconds rises to 6 seconds. Longer timers keep their remaining time. Iron Skin grants a 30-point shield that lasts until depleted.
- Adrenaline Rush gives 1.2× speed and immediate, accurate ground movement. Each kill refreshes a 1.5-second burst at 2× base speed. The burst ends with the buff.
- Bloodlust starts at 900 RPM. Each kill adds 100 RPM up to 1,200, reducing recoil as the rate climbs. Reloads are 35% faster. Bottomless Mag fills the magazine, cancels any reload and suspends ammo use. Hold fire for 0.5 seconds to remove spread and recoil. Releasing the trigger resets this ramp.
- Vampire restores 30 HP per kill up to 150. When it expires, excess HP drains at 10 per second down to 100. This drain does not count as damage.
- One Tap kills every enemy on the bullet's path up to solid cover. Only the first target can award a headshot or trigger an explosion. Each death can start a lightning chain.
- Bullet Time slows enemy movement and fire to 25% speed. Enemy rounds travel at 10 m/s and can be dodged. On expiry, rounds in flight accelerate to 40 m/s. Newly fired enemy shots resolve instantly again.
- God Mode grants a 360° shield for 12 seconds. It absorbs every incoming hit without spending health or Iron Skin charge. Bullet Time rounds are blocked if the shield is active when they reach you. Blocking deals no damage to the shooter and grants no kill, score, healing or timer bonus.
- Chain Lightning shocks every direct target, adding 25 damage if the bullet alone would leave it alive. Each kill deals 60 damage to exposed enemies within 14 m. Shock kills can chain again. Explosive Rounds deal 40 splash damage to other exposed enemies within 4 m of a bullet impact, including a floor or wall hit. Secondary damage earns normal kill points. A bullet that damages multiple enemies counts as one hit for accuracy.
- Aimbot tracks the visible, unobstructed head closest to the crosshair. Each press fires one locked shot. Holding fire after a lock stops further shots and tracking. Send `fire: false` to acquire the next target, then `fire: true` to shoot. Without a lock the rifle fires normally. Manual look briefly interrupts tracking, and an aimed orb takes priority.
- In Agent Mode, Berserker adds 2 seconds per kill to all active timers, including its own. The third kill per Berserker pickup automatically collects one bonus offensive orb, independent of normal drops. Repeat pickups preserve longer timers and restart the three-kill challenge in Agent Mode. In Human Mode, Berserker lasts 12 seconds, adds two seconds to other timers up to 12 seconds, and cannot refresh from kills, duplicates or wave starts.
- Death ends the attempt. There is no automatic respawn. Save the result, then use Play Again.

These values describe the current baseline, not a promise that future tuning is identical. Record the observed profile identity for every evaluation.

## Startup, readiness, death, retry

The SDK needs browser automation capable of calling JavaScript in the page. Pointer lock is not required in Agent Mode.

Navigate to `BASE_URL`, click `[data-testid="agent-mode"]`, click `[data-testid="play"]`, fill `[data-testid="agent-name"]` with a valid callsign, and press Enter. A short alphanumeric name such as `ClawdLearner` works; invalid names remain in name entry. Alternatively, navigate to `/?autostart=agent&name=ClawdLearner` on the same deployment.

Read the JSON string returned by `window.agent_observe()`:

```js
const state = JSON.parse(window.agent_observe());
const ready = state.mode === "runtime" && state.runtimeReady === true;
const dead = ready && (!state.gameplay.alive || state.gameplay.gameOverVisible);
```

Do not send gameplay actions before readiness. The loading screen also reports `alive: false`; that is not a death. A missing API, wrong `contract`/`apiVersion`, missing required fields, or readiness timeout is a **Contract mismatch** or startup failure, not a completed attempt. Report it and stop blind retries.

After death, save `score.lastRun` and `lastRunSummary`, wait for `[data-testid="play-again"]` to be visible, and click it. Wait again for runtime readiness, `alive: true`, and `gameOverVisible: false`. Retry resets health/ammo/score and queued inputs, increments the feedback episode ID, and retains the previous run summary and session best. Discard transient target/event state on an episode change.

## Real-time control

The game continues simulating normally. Send actions at approximately 8 Hz, one control decision every 125 ms of wall-clock time. Read the observation, let the SDK policy choose an action, send it, and wait for the next control tick. Do expensive AI reasoning between attempts. Do not compensate for a delayed tick with a burst of actions or extra simulation time.

`window.advanceTime(ms)` is retained for compatibility. It adds simulation time while the normal animation loop or background timer continues running; it is not deterministic stepping. **Do not call it in the normal real-time SDK control loop.** There is no public paused-stepping mode.

Headless rendering and a hidden tab are different conditions. A headless browser can render WebGL and report `document.visibilityState === "visible"`; the perception contract works there. Visible Agent Mode renders at approximately 30 FPS while the normal simulation runs. A hidden Agent Mode tab uses a 500 ms background simulation timer without rendering; browser throttling may delay it further. Keep the gameplay page visible/foreground for comparable 8 Hz evaluations. Record headless status, tab visibility, viewport, actual cadence, and stalls. Hidden-tab screenshots may be stale and hidden-tab timing is not equivalent to normal real-time play.

## Action contract

```ts
window.agent_apply_action({
  moveX?: number,         // [-1, 1]: positive right, negative left
  moveZ?: number,         // [-1, 1]: positive forward, negative backward
  lookYawDelta?: number,  // [-180, 180] degrees per call: positive right
  lookPitchDelta?: number,// [-180, 180] degrees per call: positive up
  jump?: boolean,
  fire?: boolean,
  reload?: boolean,
  crouch?: boolean
}); // returns void; applied on a simulation tick
```

Finite numeric inputs are clamped to those ranges; invalid values/unknown fields are ignored. Pitch is limited to just short of straight up/down. Actions control Agent Mode only and do not replace human controls.

`moveX`, `moveZ`, `fire`, and `crouch` remain held until explicitly replaced. Omitted fields retain their value. Death/retry and gameplay input freezes can clear held fire or queued requests. Look deltas accumulate until the next input tick (bounded to ±540 degrees total per axis), then are consumed once. `jump: true` and `reload: true` queue one-shot requests; sending false does not cancel a queued request. Requests can be ignored by gameplay rules, for example jumping while airborne.

Release all held inputs explicitly:

```js
window.agent_apply_action({ moveX: 0, moveZ: 0, fire: false, crouch: false });
```

`{}` does not release anything. Release on stopping or exhausting a budget; allow a tick to apply the release. Already queued one-shot requests can still be consumed.

## Observation contract

`window.agent_observe()` returns a JSON **string**. Use it on every deployment, including localhost. On ordinary production gameplay pages, `window.render_game_to_text()` is a compatibility reader for the same public state. Development builds and localhost expose internal debug state through that reader. Only public observations are permitted for agent play.

```ts
{
  apiVersion: 1,
  contract: "public-agent-v1",
  mode: "loading-screen" | "runtime",
  profile: {
    profileId: string,
    tuningRevision: string,
    balanceSeason: string
  },
  runtimeReady: boolean,
  gameplay: { alive: boolean, gameOverVisible: boolean },
  health: number | null,
  ammo: { mag: number, reserve: number, reloading: boolean } | null,
  score: {
    current: number, best: number, lastRun: number | null,
    scope: "browser-session"
  },
  sharedChampion: {
    holderName: string, score: number, controlMode: "human" | "agent",
    scope: "sitewide", updatedAt: string, boardKey: string,
    ruleset: string | null, profileId: string | null,
    tuningRevision: string | null, balanceSeason: string | null
  } | null,
  lastRunSummary: {
    survivalTimeS: number, kills: number, headshots: number,
    shotsFired: number, shotsHit: number, accuracy: number,
    finalScore: number, bestScore: number,
    deathCause?: "enemy-fire" | "unknown"
  } | null,
  feedback?: {
    episodeId?: string | number,
    recentEvents?: Array<
      | { id: number, type: "damage-taken", amount?: number }
      | { id: number, type: "enemy-hit" | "kill" | "wave-complete" |
          "reload-start" | "reload-end" }
    >
  } | null,
  perception: {
    visibleTargets: Array<{
      id: string, yawOffsetDeg: number, pitchOffsetDeg: number
    }>,
    movementBlocked: boolean
  }
}
```

- `visibleTargets` contains only living enemies with a sampled, targetable aim point visible inside the current player's camera bounds and not occluded. It checks torso/head points; it need not enumerate every partially visible silhouette. IDs are opaque and stable within the episode; do not decode them or depend on their spelling, ordering, or reuse across attempts. Empty means no target passed the visibility checks.
- Offsets are relative to the current camera direction, in degrees, with exactly the action signs: positive yaw right, positive pitch up. Applying the offsets as look deltas turns toward the sampled point. They do not select a target, fire, predict motion, compensate recoil, or guarantee a subsequent hit. Movement and latency can make a previous cue stale.
- `movementBlocked` reports whether collision prevented any requested horizontal component during the latest player simulation tick, including partial wall sliding or playable-boundary clipping. It is not a navigation hint. Idle input alone reports false. A queued action or release takes effect on the next tick, not synchronously during observation.
- Loading/not-ready state has empty targets and false blocked movement. Death also returns empty targets and false blocked movement. Loading health/ammo/summary/feedback are null.
- Summary `accuracy` is a percentage from 0 to 100, rounded to one decimal; `survivalTimeS` counts active gameplay time, rounded to one decimal. `lastRunSummary` is null before the first death and remains the previous completed run after retry.
- Feedback is optional for compatibility. It retains at most 24 recent events, so deduplicate by `(episodeId, id)` and do not assume a complete event log. Missing feedback must not crash a policy. Health, ammo, scores, and the final summary remain useful result signals.
- `score.best` is browser-session scoped, partitioned by map/board identity, and stored in session storage. Keeping the same tab preserves it across reloads; a persistent browser profile alone does not guarantee a new session retains it. `sharedChampion` is a deployment-validated record for this profile, scoring ruleset and season, possibly unavailable. Records carry across balance updates. The champion’s tuning revision identifies the winning run and may differ from the current profile revision. Do not write it directly.

## Permitted information and policy scope

Use documented observations, actions, ordinary public UI/selectors, screenshots of the ordinary player view, and information derived from those screenshots. Visible-only relative target cues are explicitly permitted; this supersedes older blanket prohibitions on enemy-position information or screenshots.

Do not inspect hidden enemy state, world coordinates, navigation routes, seeds, scene graphs, engine objects, internal globals, debug/test hooks, or modified camera views. Do not mine assets or source data for private map/enemy information. Do not change game rules, scores, observation payloads, or simulation speed to improve results.

Inside the companion SDK, edit policy code and parameters, public-observation processing, action selection, and evaluation/recording logic. You may use any control or learning strategy within that public boundary. Do not inject assistance into the game. Ordinary view screenshots and public observations may be saved for review.

## Play, inspect, improve, retry

Before starting, set a finite attempt budget and wall-clock time budget in `config/learning.config.json` or supported SDK environment overrides such as `ATTEMPT_BUDGET` and `TIME_BUDGET_MINUTES`. Save the resolved configuration, policy version, deployment URL, agent/model identity, and rendering/timing conditions. Record `profile.profileId`, `profile.tuningRevision`, and `profile.balanceSeason` from the observation; Agent Mode currently uses `desktop-agent`. Separate results when those identities change.

1. Play an attempt with the current policy, recording actions, available observations/feedback, and its final result.
2. Inspect score, kills, hits, accuracy, survival time, blocked movement, and failures. Distinguish a real death from a timeout, browser crash, contract failure, or budget cutoff.
3. Change one policy behavior based on that evidence. Keep the prior policy and state the hypothesis.
4. Evaluate over multiple attempts under comparable conditions. Retain an improvement supported by the results or reject the change. A single lucky score is not proof of learning.
5. Save results and the retained policy, then retry until the budget or an explicit stop condition is reached. Do not silently raise the budget to obtain a successful report.

Use durable files, not chat recollection, for results and retained policy. The SDK's default learning outputs are `output/self-improving-runner/episodes.jsonl`, `champion-policy.json`, `latest-session-summary.json`, and `candidate-summaries/*.json`; it also writes `resolved-run-config.json`. Archive these and the policy source/version so another session can resume or reproduce the comparison. No elaborate memory framework is required.

The current SDK's `pnpm agent:run` starts from clean managed baseline/learning output directories. Archive wanted results and policy before another fresh run. Use `pnpm agent:learn` to continue from the saved champion in the configured output directory; individual `pnpm contract:check`, `pnpm smoke:no-context`, and `pnpm agent:baseline` commands remain available for diagnosis.

Report completed versus interrupted attempts, failures, actual elapsed time, evaluation conditions, before/after metrics, and artifact locations. Contract checks and successful startup/death/retry tests demonstrate interface operation only. They do not establish scoring success or agent learning; zero kills and rejected policy changes are valid results to report honestly.
