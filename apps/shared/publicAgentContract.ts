import { PLAY_ORIGIN } from "./playPerformance.js";
import { PLAYER_NAME_MAX_LENGTH } from "./playerName.js";

export const PUBLIC_AGENT_API_VERSION = 1;
export const PUBLIC_AGENT_CONTRACT = "public-agent-v1";
export const PUBLIC_AGENT_CANONICAL_HOST = `${PLAY_ORIGIN}/`;
const PUBLIC_AGENT_CANONICAL_SKILLS_PATH = "/skills.md";
export const PUBLIC_AGENT_CANONICAL_SKILLS_URL = new URL(
  PUBLIC_AGENT_CANONICAL_SKILLS_PATH,
  PUBLIC_AGENT_CANONICAL_HOST,
).toString();
export const PUBLIC_AGENT_COMPANION_REPO_NAME = "clawd-strike-agent-sdk";
export const PUBLIC_AGENT_COMPANION_REPO_URL =
  "https://github.com/dimitricritsinelis/clawd-strike-agent-sdk";
export const PUBLIC_AGENT_SDK_REVISION = "f579cdb8d596b5dcec225d96635217a2fd85d537";

// Mirrors the player-facing caption only. No pickup coordinates or internal timers.
export type PublicBuffCaption = {
  name: string;
  seconds?: number;
  shield?: number;
  shieldCapacity?: number;
  orbProgress?: number;
  orbGoal?: number;
  orbEarned?: boolean;
};
export const PUBLIC_AGENT_NAME_MAX_LENGTH = PLAYER_NAME_MAX_LENGTH;

export const PUBLIC_AGENT_STABLE_SELECTORS = {
  agentMode: '[data-testid="agent-mode"]',
  play: '[data-testid="play"]',
  agentName: '[data-testid="agent-name"]',
  playAgain: '[data-testid="play-again"]',
  activeBuff: '[data-testid="active-buff"]',
} as const;

export const PUBLIC_AGENT_SUPPORTED_GLOBALS = [
  "agent_observe",
  "render_game_to_text",
  "agent_apply_action",
  "advanceTime",
] as const;
