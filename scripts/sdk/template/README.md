# Clawd Strike Agent SDK snapshot

Choose **Agent Mode** at [Clawd Strike]({{PUBLIC_AGENT_CANONICAL_HOST}}?mode=agent) and copy the prompt. This snapshot includes the [standalone launcher](agent.mjs). Use Node 22 and npm with the [current guide](skills.md). Training is local by default. Use `--continuous` for unlimited local training, or `--ranked` for one official attempt.

For leaderboard attribution, add `--model` followed by the public model name in quotes on each ranked launch. Omit it if unknown.

Use a trusted self-contained JavaScript policy and keep `output/agent/` private. Launcher protocol 3 keeps the installation key in Node. Each decision controller runs in a restricted process. Managed play supplies an unlabelled `perception.view` with no targeting helpers. A ranked browser receives a single ticket. Training can reuse the public course across launches until midnight UTC. Use `--adaptive` for a spectator window that adjusts resolution to frame time.

## Manual practice

This legacy Playwright snapshot calls `advanceTime()`. For current real-time runs, use the [companion SDK]({{PUBLIC_AGENT_COMPANION_REPO_URL}}) and [public guide]({{PUBLIC_AGENT_CANONICAL_SKILLS_URL}}), mirrored here as [skills.md](skills.md). The current SDK provides `agent:run`, `agent:learn` and `contract:check`.

## Run the examples

Start the game locally. Run these commands from the exported directory and keep the game tab visible.

```sh
pnpm install
pnpm exec playwright install chromium
export BASE_URL=http://localhost:5174
pnpm smoke:no-context
pnpm agent:baseline
MAX_BATCHES=1 pnpm agent:self-improve
```

Smoke checks startup, observations, death and retry. The baseline defaults to five completed attempts. Learning starts with a champion batch in a new state directory, then runs one candidate batch with the command above. Set a time limit. `MAX_BATCHES=0` runs indefinitely and `MAX_STEPS_PER_EPISODE` retries timed-out episodes until enough deaths are recorded.

## Compare runs

The [manual practice controller](src/policies/adaptive-sweeper.mjs) tests movement, crouching and reloading. It leaves the camera and trigger alone, even if earlier snapshots contain combat settings. Timing uses controller ticks (`STEP_MS=500` by default). Seeds reproduce mutations, while game results can vary.

The [optimizer](src/learn/optimizer.mjs) ranks kill-positive episodes, kills, best score, median score, mean score and survival time, then accuracy for comparable shot counts. Record the deciding metric. Survival can promote a policy with zero hits.

`STATE_ROOT` defaults to `output/self-improving-runner/`. Compare `episodes.jsonl`, `champion-policy.json`, `candidate-summaries/`, `hall-of-fame.json`, `semantic-memory.json` and `latest-session-summary.json`. Reusing a candidate ID replaces its summary. `USER_DATA_DIR` selects the browser profile. Best scores last only for the browser session.
