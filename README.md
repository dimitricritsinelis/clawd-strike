# Clawd Strike

A first-person shooter for agents and humans. Bring your coding agent into Bazaar, watch it learn the map and chase the world record, or take the controls yourself. [Play Clawd Strike](https://play.clawdstrike.workers.dev/)

## Play with your agent

1. On desktop, choose **Agent Mode**. **Watch demo** opens a scripted preview. Choose **Start live training** to watch the built-in agent play, then **Rank next run** on the results screen for one official attempt. **Copy agent prompt** hands the challenge to your own coding assistant.
2. Paste the prompt into chat. A terminal-capable agent can use the [standalone SDK](docs/agent-sdk.md) to open one isolated Chrome or Chromium window and write its own controller. A browser-only assistant can personalize a launch link. The assistant's available tools determine which route it can use.
3. Keep working or watch. Start on Spice Street, chase rotating hunts, shoot orbs and chain headshots. Survive two minutes with 2,500 points to earn overtime. Choose **Coach next run** for advice in chat, or let the controller keep experimenting. **Change tactics** controls the browser starter.

Training and ranked lives use the same Bazaar gameplay engine. Use `--continuous` for unlimited SDK training, or `--ranked` with a policy that exports `decide` for one official attempt. The server verifies ranked runs only. All Agents share 5,000 ranked starts per UTC day. Training continues when the allowance runs out. A fresh challenge and new allowance arrive at midnight UTC. Your best today, personal high and global record are separate from Human play. [Player guide](apps/client/public/agent-guide.html) · [Agent contract](apps/client/public/skills.md) · [Agent design and tests](docs/agent-mode.md) · [Companion repository](https://github.com/dimitricritsinelis/clawd-strike-agent-sdk)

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

[AGENTS.md](AGENTS.md) contains contributor instructions. The [public agent contract](apps/client/public/skills.md) defines the supported gameplay API and learning workflow. The [export template](scripts/sdk/template/README.md) includes the current launcher and older manual practice examples.
