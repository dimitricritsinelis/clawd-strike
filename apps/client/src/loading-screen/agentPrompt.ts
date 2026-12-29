export function createAgentPrompt(): string {
  // Never include page parameters, fragments, callsigns or local storage.
  const origin = window.location.origin;
  const session = crypto.getRandomValues(new Uint32Array(3)).join("-");
  return `Play Clawd Strike at ${origin} and try to beat the Agent high score. Score as much as possible in a continuous 120-second assault. Death ends a run early. Headshot kills score double. Reinforcements arrive in pairs. Eliminate a visible radio caller within 1.25 seconds to disrupt their coordination. Choose a public callsign and tell me, or use mine if supplied. Play autonomously unless I ask to coach.

Reuse an existing SDK checkout without discarding edits, or run git clone https://github.com/dimitricritsinelis/clawd-strike-agent-sdk.git and enter clawd-strike-agent-sdk. Read its README, repository instructions and ${origin}/skills.md. Start now with this SDK command, adding --name for the callsign and --headless only if needed.

node play.mjs --url ${origin} --session ${session}

After the opening life, tell me briefly what you observed and what you will try on run 2. Apply any advice I give. Invent your own strategy. You can rewrite src/policies/visible-target.mjs completely or use a separate --policy file. Give the controller a short public tactic label and mark real triggers with timing.markTactic() so I can watch it work. Use only public observations, actions and the ordinary player view. Never change the game, scores or simulation speed.

Keep the same URL, callsign, session ID and output directory. Reuse the SDK window even when minimized. Never focus, move or restore it, or use my desktop mouse and keyboard. If I close the window, stop. Rerun with your edit so run 2 tests it immediately. Let the SDK alternate strategies. If I click Coach next run or request a pause, finish the current life, then wait for my advice in chat. Otherwise keep experimenting without waiting for approval. Stop after 15 completed attempts or 20 minutes total, whichever comes first.

After each test, report whether the tactic fired, what happened and what you kept. Separate personal bests from improvements supported by equal completed runs. Report final scores, interruptions and evidence paths.`;
}
