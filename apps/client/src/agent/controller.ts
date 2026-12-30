import type { PerspectiveCamera } from "three";
import {
  AGENT_HZ, AGENT_TICKS, AgentTurnBudget, packControl, unpackControl, type Control,
} from "../../../shared/agentRanked";
import type { PublicAgentObserveState } from "../runtime/bootstrap/runtimeState";
import { normalizeAgentAction, type AgentAction } from "../runtime/input/AgentAction";
import { createPilot, type PilotStyle } from "./pilot";

type Sample = { tick: number; observation: PublicAgentObserveState; action: AgentAction };
type Decision = {
  baseline: AgentAction; observation: PublicAgentObserveState; at: number; reply?: AgentAction | null;
  lead?: { yaw: number; tilt: number; until: number };
};
export type ChooseAction = (obs: PublicAgentObserveState, baseline: AgentAction, timing: { tick: number; minYawDelta: number; maxYawDelta: number }) =>
  Promise<AgentAction | null>;

// Spread a 5-tick look input over a short ease-in and ease-out. Adjacent
// movements overlap, so an uninterrupted pan still travels at constant speed.
// Remaining fraction of the angle at each 60 Hz simulation boundary.
const LOOK_REMAINDER = [1, .95, .8, .6, .4, .2, .05, 0] as const;
const LOOK_RADIANS = Math.PI / 1_800_000;
const DECISION_MS = 42;

// A controller that keeps demanding the same sweep can pin itself against
// the pan limit indefinitely. Give only the empty-view search back to the
// pilot. Never substitute its aim on a visible target, a pickup or a flick.
export class SearchTurns {
  private held = 0;

  choose(turns: AgentTurnBudget, yaw: number, pilotYaw: number, sight: PublicAgentObserveState["perception"]) {
    const limited = turns.limit(yaw);
    if (sight.visibleTargets.length || sight.visibleOrbs?.length || !yaw) {
      this.held = 0;
      return limited;
    }
    if (yaw !== this.held) this.held = 0;
    if (yaw !== limited && turns.atPanLimit(yaw)) this.held = yaw;
    return this.held ? turns.limit(pilotYaw) : limited;
  }
}

// Optional code runs in the SDK. Never hold up the clock for a slow model or
// allow a late reply to steer a different frame. Default control is local.
export class AgentController {
  readonly tape: Control[] = [];
  readonly samples: Sample[] = [];
  readonly metrics = { decisions: 0, peakKillsPer10s: 0, damageTaken: 0, pickups: 0, blockedTicks: 0, limitedTurns: 0 };
  private readonly turns = new AgentTurnBudget();
  private readonly search = new SearchTurns();
  private readonly kills: number[] = [];
  private readonly pilot;
  private pending: Decision | null = null;
  private ticks = 0;
  private settled = 0;
  applied = 0;
  changed = 0;

  constructor(style: PilotStyle, private readonly custom?: ChooseAction) {
    this.pilot = createPilot(style);
  }

  get awaitingReply(): boolean {
    return this.pending !== null && this.pending.reply === undefined;
  }

  // Only a bullet leaving the barrel needs exact visual alignment. Holding
  // the trigger through cooldown or a reload must not bypass interpolation.
  settleView(): void {
    this.settled = this.tape.length;
  }

  present(camera: PerspectiveCamera, draw: () => void, fraction = 0, nowMs = performance.now()) {
    let yaw = 0, tilt = 0;
    for (let i = this.tape.length - 1; i >= this.settled; i--) {
      const age = this.ticks - i * AGENT_TICKS;
      if (age >= LOOK_REMAINDER.length - 1) break;
      const remaining = LOOK_REMAINDER[age]! * (1 - fraction) + LOOK_REMAINDER[age + 1]! * fraction;
      const command = this.tape[i]!;
      yaw += command[2] * remaining;
      tilt += command[3] * remaining;
    }
    const lead = this.pending?.lead;
    if (lead) {
      const t = Math.max(0, Math.min(1, 1 - (lead.until - nowMs) / DECISION_MS));
      yaw += (-lead.yaw - yaw) * t;
      tilt += (-lead.tilt - tilt) * t;
    }
    if (!yaw && !tilt) return draw();
    const { x, y, z } = camera.rotation;
    const pitch = Math.max(-Math.PI / 2, Math.min(Math.PI / 2, x - tilt * LOOK_RADIANS));
    try {
      camera.rotation.set(pitch, y + yaw * LOOK_RADIANS, z);
      camera.updateMatrixWorld(true);
      draw();
    } finally {
      camera.rotation.set(x, y, z);
      camera.updateMatrixWorld(true);
    }
  }

  recordKill() {
    this.kills.push(this.ticks);
    while (this.kills[0]! <= this.ticks - 10 * 60) this.kills.shift();
    this.metrics.peakKillsPer10s = Math.max(this.metrics.peakKillsPer10s, this.kills.length);
  }

  // Called before, and only before, a scheduled simulation tick. A false
  // result leaves the tick due on the next wake. Five frames share one input.
  ready(observe: () => PublicAgentObserveState, apply: (input: AgentAction) => void, wake: () => void, tickDueMs?: number): boolean {
    if (this.ticks % AGENT_TICKS !== 0) {
      this.ticks++;
      return true;
    }
    const tick = this.tape.length;
    let decision = this.pending;
    if (!decision) {
      const observation = observe();
      const baseline = this.pilot.decide(observation, this.turns);
      decision = { baseline, observation, at: performance.now() };
      if (this.custom) {
        const request = decision;
        this.pending = request;
        const reply = (value: AgentAction | null) => {
          if (this.pending !== request) return;
          request.reply = performance.now() - request.at < DECISION_MS ? normalizeAgentAction(value) : null;
          wake();
        };
        const { minYawDelta, maxYawDelta } = this.turns;
        void this.custom(observation, baseline, { tick, minYawDelta, maxYawDelta }).then(reply, () => reply(null));
        return false;
      }
    }
    const now = performance.now();
    if (this.pending && decision.reply === undefined && now - decision.at < DECISION_MS) return false;
    const { baseline, observation, reply } = decision;
    const control = packControl(reply ?? baseline);
    // A controller may turn and shoot in a single decision. Use the unused
    // portion of that same decision window to show the approach. Its deadline
    // is tied to the simulation clock, never reset by a new frame or reply.
    // No extra observation, shot or physics step. Late and hidden views skip it.
    if (tickDueMs !== undefined && now < tickDueMs + DECISION_MS && (control[4] & 1)) {
      const yaw = this.turns.limit(control[2]);
      if (Math.max(Math.abs(yaw), Math.abs(control[3])) >= 120_000) {
        decision.lead ??= { yaw, tilt: control[3], until: tickDueMs + DECISION_MS };
        decision.reply ??= null;
        this.pending = decision;
        return false;
      }
    }
    this.pending = null;
    const base = packControl(baseline);
    const yaw = this.search.choose(this.turns, control[2], base[2], observation.perception);
    if (yaw !== control[2]) this.metrics.limitedTurns++;
    control[2] = yaw;
    if (reply) {
      this.applied++;
      base[2] = this.turns.limit(base[2]);
      if (control.some((v, i) => v !== base[i])) this.changed++;
    }
    this.turns.spend(yaw);
    this.tape.push(control);
    if (decision.lead) this.settleView();
    const action = unpackControl(control);
    apply(action);
    this.metrics.decisions++;
    if (observation.perception.movementBlocked) this.metrics.blockedTicks++;
    if (tick % (AGENT_HZ / 2) === 0) {
      if (this.samples.length === 24) this.samples.shift();
      this.samples.push({ tick, observation, action });
    }
    this.ticks++;
    return true;
  }
}
