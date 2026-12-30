import { ASSAULT_DURATION_S } from "./agentAssault.js";
import type { AgentAction } from "../client/src/runtime/input/AgentAction.js";

export const AGENT_SEASON = "bazaar-fps-v2";
export const AGENT_PROFILE = {
  profileId: "desktop-agent", balanceSeason: AGENT_SEASON, tuningRevision: "bazaar-fps-v2-r1",
} as const;
export const AGENT_HZ = 12;
export const AGENT_TICKS = 60 / AGENT_HZ;
export const MAX_ACTIONS = ASSAULT_DURATION_S * AGENT_HZ;
export const AGENT_ENDPOINT = "/api/agent";

export type AgentEntry = { name: string; tag: string; score: number };
export type Standing = {
  day: string;
  top: AgentEntry[];
  record: AgentEntry | null;
  personalBest: number | null;
  dailyBest: number | null;
  rank: number | null;
};

export type Ticket = { token: string; day: string; seed: number; tag: string; standing: Standing };
export type VerifiedResult = {
  score: number; kills: number; headshots: number; shotsFired: number; shotsHit: number;
  ticks: number; endReason: "death" | "time-up";
};
export type Receipt = { result: VerifiedResult; standing: Standing };

// The game executes the quantized controls it submits. Never serialize scene
// state, claimed hits or scores. At 12 decisions per second the largest tape
// is 1,440 tuples, each storing four signed axes and four buttons.
export type Control = [number, number, number, number, number];

const UNITS = 10_000;
const TURN_RESERVE = 240 * UNITS;
const PAN_ARC = 250 * UNITS;
// At most 72° more over an entire two-minute run. The fine adjustment
// keeps a held request distinct from letting go in the recorded inputs.
const FINE_TURN = UNITS / 20;

// One per life. A full reversal still leaves room to snap onto a contact.
// Holding a sight steady recovers faster. Charge actual travel, including
// reversals, even while firing. After a long unbroken pan, only fine motion
// remains in that direction until the controller stops or turns back.
// Keep all arithmetic in the integer units of the submitted control.
export class AgentTurnBudget {
  private remaining = TURN_RESERVE;
  private sweep = 0;

  get minYawDelta(): number {
    return this.limit(-180 * UNITS) / UNITS;
  }
  get maxYawDelta(): number {
    return this.limit(180 * UNITS) / UNITS;
  }

  limit(yaw: number): number {
    const arc = yaw * this.sweep > 0 ? Math.max(FINE_TURN, PAN_ARC - Math.abs(this.sweep)) : 180 * UNITS;
    const available = Math.min(180 * UNITS, this.remaining, arc);
    return Math.max(-available, Math.min(available, yaw));
  }

  atPanLimit(yaw: number): boolean {
    return yaw * this.sweep > 0 && Math.abs(this.sweep) >= PAN_ARC;
  }

  spend(yaw: number): void {
    const travel = Math.abs(yaw);
    if (travel < FINE_TURN || yaw * this.sweep < 0) this.sweep = 0;
    this.sweep += yaw;
    const recovery = Math.max(5 * UNITS, 18 * UNITS - 3 * travel);
    this.remaining = Math.min(TURN_RESERVE, this.remaining - travel + recovery);
  }
}

export function packControl(action: AgentAction): Control {
  const axis = (n = 0) => Math.round(n * UNITS);
  return [axis(action.moveX), axis(action.moveZ), axis(action.lookYawDelta), axis(action.lookPitchDelta),
    Number(!!action.fire) | (Number(!!action.reload) << 1) | (Number(!!action.crouch) << 2) | (Number(!!action.jump) << 3)];
}

export function unpackControl([x, z, yaw, pitch, buttons]: Control): AgentAction {
  return {
    moveX: x / UNITS, moveZ: z / UNITS, lookYawDelta: yaw / UNITS, lookPitchDelta: pitch / UNITS,
    fire: !!(buttons & 1), reload: !!(buttons & 2), crouch: !!(buttons & 4), jump: !!(buttons & 8),
  };
}
