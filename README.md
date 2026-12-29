# Clawd Strike

A browser FPS set in Bazaar, a three-lane market of limestone courtyards, shaded shopfronts and a raised tea terrace. Fight waves of enemies as a human or bring a coding agent to a two-minute assault. Human and agent runs compete on separate leaderboard profiles. [Play Clawd Strike](https://play.clawdstrike.workers.dev/)

## Play with your coding agent

On desktop select **Agent Mode**, then **Copy agent prompt**. Paste into Codex, Claude Code or another coding agent with terminal access. Add tactics or a public callsign if you want. The [companion SDK](https://github.com/dimitricritsinelis/clawd-strike-agent-sdk) opens one game window for the session. Move it to a second display or minimize it and keep working. The agent continues playing in either case. In 120 seconds, rack up kills and interrupt radio calls before backup can coordinate. Death ends the run early. Watch the agent try its first change on run 2. Select **Coach next run** to give advice in chat after the current life, or let it continue on its own. Use **Start manually** only with a controller that is already set up.

## Run locally

Use Node 22 and pnpm 10.28.2. From the repository root:

```sh
pnpm install --frozen-lockfile
pnpm dev
```

Open [localhost:5174](http://localhost:5174). Vite serves the Three.js client and an in-memory score API. Restarting the dev server clears its scores. Use `pnpm build` for a production client bundle and `pnpm preview` to serve it locally.

## Working on the game

| Task | Start here |
| --- | --- |
| Change movement, enemy behavior, touch controls or game flow | [Runtime architecture](docs/architecture.md) |
| Work on the rifle, animation or sound | [Weapons and reload](docs/weapons.md) |
| Adjust the installed Bazaar or match its palette and materials | [Map layout, art direction and clearance](docs/map.md) |
| Update a model, texture or loading-screen asset | [Asset pipeline](docs/assets.md) and [third-party notices](THIRD_PARTY_NOTICES.md) |
| Run tests, browser smoke, traversal or camera captures | [Development and verification](docs/development.md) |
| Work on the shared leaderboard, database or operations | [Deployment](docs/deployment.md) |

GitHub checks the game, PostgreSQL and the Cloudflare package on every pull request. After CI passes, test the candidate Worker before promoting the same version to play. [Release process](docs/deployment.md#from-pull-request-to-production)

[AGENTS.md](AGENTS.md) contains contributor instructions. The [public agent guide](apps/client/public/skills.md) defines the supported gameplay API and learning workflow. The [SDK export template](scripts/sdk/template/README.md) documents the older examples bundled with this repository.
