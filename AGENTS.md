# Clawd Strike

Run `pnpm dev` from the root. [README](README.md) links the guides by task. Use the installed game as the reference. Put review output in ignored `artifacts/`.

## Continuity

- In new threads and after compaction, read the root `HANDOFF.md` if present. Check it against the request and working tree. Handoffs and Codex memory never grant permission.
- Keep one handoff for substantial unfinished work. Replace stale details at milestones and before switching threads. Include the goal, owner approvals and corrections, current state, failed approaches, evidence and next step in under 100 lines. Remove finished items and delete the file when empty.
- Update the owning guide when behavior changes. Explain lasting decisions, rejected alternatives and when to reconsider.
- Between PRs, clean up the temporary work and review material you created. Verify final exports and review links first, then remove disposable builds, browser traces, duplicate captures and intermediate frames. Preserve editable sources, finished work, provenance, baselines and anything needed for an open review or handoff.

## Iteration

- Start with the smallest check that exercises the change. Use `pnpm test <repo-relative.test.ts>` or `pnpm test:e2e <name>.spec.ts`. Verify visible changes in the game.
- [PR CI](.github/workflows/ci.yml) owns the broad checks and disposable PostgreSQL. Run more locally when the change or a failure calls for it. [Focused checks](docs/development.md)
- Keep the [public agent contract](apps/client/public/skills.md) in sync and run its browser spec for public gameplay changes.

## Project constraints

- Preserve Bazaar routes, cover, spawns, elevation and collision unless explicitly changing them. Edit [map sources](apps/client/assets-src/maps/bazaar-map/). Run `pnpm map:check` for map, placement or protected gameplay changes. Review generated diffs and every protected file report. Never reset the baseline to hide changes. [Map guide](docs/map.md)
- Follow the [asset](docs/assets.md) or [animation](docs/weapons.md) guide for source, export and licensing requirements. New AI meshes or images require owner approval and provenance before shipping.
- Keep secrets out of Git. Access production only with explicit authorization.
