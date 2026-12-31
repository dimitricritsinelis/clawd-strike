import type { PerspectiveCamera } from "three";
import {
  AGENT_HZ, AGENT_TICKS, AgentTurnBudget, packControl, unpackControl, type Control,
} from "../../../shared/agentRanked";
import type { PublicAgentObserveState } from "../runtime/bootstrap/runtimeState";
import { normalizeAgentAction, type AgentAction } from "../runtime/input/AgentAction";
import { LatencyHistogram } from "../shared/latencyHistogram";
import { createNavigator, createPilot, type PilotStyle } from "./pilot";
import { controllerView, type ControllerView } from "./observation";
import { AgentMoments } from "./moments";

type Sample = { tick: number; observation: ControllerView; action?: AgentAction };
type Decision = {
  baseline: AgentAction; observation: PublicAgentObserveState; at: number; reply?: AgentAction | null;
  lead?: { yaw: number; tilt: number; until: number };
};
export type ChooseAction = (obs: ControllerView, baseline: AgentAction, timing: { tick: number; minYawDelta: number; maxYawDelta: number }) =>
  Promise<AgentAction | null>;

// Spread a 5-tick look input over a short ease-in and ease-out. Adjacent
// movements overlap, so an uninterrupted pan still travels at constant speed.
// Remaining fraction of the angle at each 60 Hz simulation boundary.
const LOOK_REMAINDER = [1, .95, .8, .6, .4, .2, .05, 0, 0, 0] as const;
// A five-tick triangular blend damps alternating small corrections. Its
// overlapping velocities sum to one, so continuous travel does not pulse.
// Fade it out from 10 to 20 degrees so larger turns retain their quick lead.
const FINE_REMAINDER = [1, .96, .88, .76, .6, .4, .24, .12, .04, 0] as const;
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
  readonly moments = new AgentMoments();
  get clockTick() { return this.ticks; }
  get pursuitArmed() { return !!((this.tape.at(-1)?.[4] ?? 0) & 16); }
  readonly samples: Sample[] = [];
  map: NonNullable<PublicAgentObserveState["navigation"]>["map"];
  readonly metrics = { decisions: 0, peakKillsPer10s: 0, damageTaken: 0, pickups: 0, blockedTicks: 0, limitedTurns: 0, zonesVisited: 0, huntMisses: 0 };
  private readonly observationTime = new LatencyHistogram();
  private readonly decisionTime = new LatencyHistogram();
  private readonly frameTime = new LatencyHistogram();
  private lastPresented: number | null = null;
  private timeouts = 0;
  private graphicsLosses = 0;
  private readonly visited = new Set<string>();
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
    // A live policy owns combat for the entire life. Falling back after a
    // missed decision must also release a previously held trigger.
    this.pilot = custom ? createNavigator(style) : createPilot(style);
  }

  get awaitingReply(): boolean {
    return this.pending !== null && this.pending.reply === undefined;
  }

  // Only exported to the local SDK after a life. Never part of the input
  // recording, a policy observation, or a score request.
  performanceSummary() {
    return {
      observationP95Ms: this.observationTime.percentile(95), decisionP95Ms: this.decisionTime.percentile(95),
      decisionTimeouts: this.timeouts, frameIntervals: this.frameTime.count, frameStalls: this.frameTime.stalls,
      frameP95Ms: this.frameTime.percentile(95), frameP99Ms: this.frameTime.percentile(99), graphicsLosses: this.graphicsLosses,
    };
  }

  breakPresentation(graphicsLost = false): void {
    this.lastPresented = null;
    if (graphicsLost) this.graphicsLosses++;
  }

  // Only a bullet leaving the barrel needs exact visual alignment. Holding
  // the trigger through cooldown or a reload must not bypass interpolation.
  settleView(): void {
    this.settled = this.tape.length;
  }

  present(camera: PerspectiveCamera, draw: () => void, fraction = 0, nowMs = performance.now()) {
    if (this.lastPresented !== null && nowMs > this.lastPresented) this.frameTime.record(nowMs - this.lastPresented);
    this.lastPresented = nowMs;
    let yaw = 0, tilt = 0;
    for (let i = this.tape.length - 1; i >= this.settled; i--) {
      const age = this.ticks - i * AGENT_TICKS;
      if (age >= LOOK_REMAINDER.length - 1) break;
      const command = this.tape[i]!;
      const magnitude = Math.max(Math.abs(command[2]), Math.abs(command[3]));
      const fine = Math.min(1, Math.max(0, (200_000 - magnitude) / 100_000));
      const quick = LOOK_REMAINDER[age]! * (1 - fraction) + LOOK_REMAINDER[age + 1]! * fraction;
      const slow = FINE_REMAINDER[age]! * (1 - fraction) + FINE_REMAINDER[age + 1]! * fraction;
      const remaining = quick + (slow - quick) * fine;
      yaw += command[2] * remaining;
      tilt += command[3] * remaining;
    }
    const lead = this.pending?.lead;
    if (lead) {
      const phase = Math.max(0, Math.min(1, 1 - (lead.until - nowMs) / DECISION_MS));
      // Ease the endpoints of a flick even on back-to-back reversals.
      // A shorter, late-rendered approach never changes the shot deadline.
      const t = phase * phase * (3 - 2 * phase);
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

  recordKill(hp = 100) {
    this.moments.kill(this.ticks, hp);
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
      const start = performance.now();
      const observation = observe();
      this.observationTime.record(performance.now() - start);
      if (!tick) this.map = observation.navigation?.map;
      const baseline = this.pilot.decide(observation, this.turns);
      decision = { baseline, observation, at: performance.now() };
      if (this.custom) {
        const request = decision;
        this.pending = request;
        const reply = (value: AgentAction | null) => {
          if (this.pending !== request) return;
          const elapsed = performance.now() - request.at;
          this.decisionTime.record(elapsed);
          if (elapsed >= DECISION_MS) this.timeouts++;
          request.reply = elapsed < DECISION_MS ? normalizeAgentAction(value) : null;
          wake();
        };
        const { minYawDelta, maxYawDelta } = this.turns;
        void this.custom(controllerView(observation), { ...baseline }, { tick, minYawDelta, maxYawDelta }).then(reply, () => reply(null));
        return false;
      }
    }
    const now = performance.now();
    if (this.pending && decision.reply === undefined && now - decision.at < DECISION_MS) return false;
    if (this.pending && decision.reply === undefined) {
      this.decisionTime.record(now - decision.at);
      this.timeouts++;
    }
    const { baseline, observation, reply } = decision;
    const control = packControl(reply ? { ...baseline, ...reply } : baseline);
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
    this.moments.observe(observation.perception.visibleTargets.length > 0, observation.perception.movementBlocked);
    if (observation.navigation?.zone) {
      this.visited.add(observation.navigation.zone);
      this.metrics.zonesVisited = this.visited.size;
    }
    if (observation.perception.movementBlocked) this.metrics.blockedTicks++;
    // Uniform sampling only. Neither scene annotations nor starter commands
    // are a training signal, including on a failed or missing decision.
    if (tick % (AGENT_HZ / 2) === 0) {
      if (this.samples.length === 24) this.samples.shift();
      this.samples.push({ tick, observation: controllerView(observation), ...(this.custom ? { action } : {}) });
    }
    this.ticks++;
    return true;
  }
}
