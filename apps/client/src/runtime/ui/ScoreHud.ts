import { ASSAULT_CALL_S } from "../../../../shared/agentAssault";
import type { CacheOffer } from "../buffs/BuffManager";
import type { PursuitStatus } from "../game/AgentCourse";
import type { RunScore } from "../game/LocalRunStats";
import { element } from "./menuElements";

type AgentStatus = {
  score: number;
  personalBest: number | null;
  worldRecord: number | null;
  hasWorldReference?: boolean;
  paceDelta: number | null;
  sprintScore?: number | null;
  sprintVerified?: boolean;
  ranked?: boolean;
  trainingBest?: number | null;
  overtimeTarget: number;
  overtime: number;
  overtimeKills?: number;
  overtimeGoal?: number;
  pursuit?: PursuitStatus;
  pursuitArmed?: boolean;
  cache?: CacheOffer | null;
  hunt: {
    label: string;
    next?: { label: string; bearingDeg: number };
    bearingDeg: number;
    remainingS: number;
    kills: number;
    goal: number;
    reward: number;
    inside: boolean;
  } | null;
};

const scoreFormat = new Intl.NumberFormat("en-US");

function readout(parent: HTMLElement, label: string, testId: string) {
  const row = element("div");
  const value = element("b");
  value.dataset.testid = testId;
  row.append(element("span", "", label), value);
  parent.append(row);
  return value;
}

/** Mounted only for managed Agent Mode. Keep the three scores in one column. */
class AgentReadouts {
  private readonly records = element("div", "hud-records");
  private readonly personal = readout(this.records, "Personal best", "agent-best");
  private readonly pace = readout(this.records, "PB pace", "agent-pace");
  private readonly world = readout(this.records, "World record", "agent-world");
  private readonly worldGap = readout(this.records, "Vs world", "agent-world-gap");
  private readonly goal = element("div", "hud-agent-goal");
  private readonly progress = element("i");
  private readonly requirement = element("span");
  private readonly hunt = element("div", "hud-hunt");
  private readonly bearing = element("i", "hunt-bearing");
  private readonly kind = element("small", "", "Hunt");
  private readonly destination = element("b");
  private readonly seconds = element("span");
  private readonly task = element("span");
  private readonly bounty = element("span");
  private readonly cache = element("div", "hud-agent-cache");
  private readonly cacheZone = element("b");
  private readonly cacheTime = element("span");
  private readonly cacheChoices = element("div", "hunt-detail");
  private rewardTime = 0;
  private lastBearing = NaN;
  private previous: AgentStatus | undefined;

  constructor(root: HTMLElement, wave: HTMLElement, radio?: HTMLElement) {
    root.classList.add("hud-agent-score");
    this.records.dataset.testid = "agent-records";
    root.querySelector(".hud-counts")!.before(this.records);
    this.goal.dataset.testid = "agent-goal";
    this.progress.setAttribute("aria-hidden", "true");
    this.goal.append(this.requirement, this.progress);
    root.append(this.goal);

    this.hunt.dataset.testid = "agent-hunt";
    this.hunt.setAttribute("role", "group");
    this.hunt.setAttribute("aria-label", "Hunt");
    this.bearing.setAttribute("role", "img");
    this.destination.setAttribute("role", "status");
    const heading = element("div", "hunt-heading");
    heading.append(this.bearing, this.kind, this.destination, this.seconds);
    const detail = element("div", "hunt-detail");
    detail.append(this.task, this.bounty);
    this.hunt.append(heading, detail);
    wave.insertBefore(this.hunt, radio ?? null);
    this.hunt.hidden = true;

    this.cache.dataset.testid = "agent-cache";
    this.cacheZone.setAttribute("role", "status");
    const cacheHeading = element("div", "hunt-heading");
    cacheHeading.append(element("small", "", "Cache"), this.cacheZone, this.cacheTime);
    this.cache.append(cacheHeading, this.cacheChoices);
    wave.insertBefore(this.cache, radio ?? null);
    this.cache.hidden = true;
  }

  reset() {
    this.previous = undefined;
    this.cache.hidden = this.hunt.hidden = this.records.hidden = this.goal.hidden = true;
    this.rewardTime = 0;
  }

  update(dt: number) {
    if (this.rewardTime <= 0) return;
    this.rewardTime = Math.max(0, this.rewardTime - dt);
    if (!this.rewardTime) this.hunt.hidden = true;
  }

  show(state: AgentStatus) {
    const old = this.previous;
    this.previous = state;
    if (!old) this.records.hidden = this.goal.hidden = false;
    this.showRecords(state, old);
    if (state.overtime !== old?.overtime || state.score !== old?.score || state.overtimeTarget !== old?.overtimeTarget ||
        state.overtimeKills !== old?.overtimeKills || state.overtimeGoal !== old?.overtimeGoal) {
      const extra = state.overtime > 0;
      const count = extra ? state.overtimeKills ?? 0 : state.score;
      const goal = extra ? state.overtimeGoal ?? 0 : state.overtimeTarget;
      const met = goal > 0 && count >= goal;
      const left = scoreFormat.format(Math.max(0, goal - count));
      if (!extra) this.requirement.textContent = met ? "Survive for overtime" : left + " to overtime";
      else this.requirement.textContent = met ? "Survive for next round" : `Next · ${count}/${goal} kills · ${left} left`;
      this.goal.classList.toggle("met", met);
      this.progress.style.transform = `scaleX(${goal ? Math.min(1, count / goal) : 0})`;
    }
    this.showHunt(state, old);
    this.showCache(state.cache, old?.cache);
  }

  private showRecords(state: AgentStatus, old?: AgentStatus) {
    const training = state.trainingBest !== undefined;
    const offline = state.ranked === false && !training;
    const best = training ? state.trainingBest! : state.personalBest;
    const world = state.worldRecord;
    const changed = !old || old.ranked !== state.ranked || old.trainingBest !== state.trainingBest
      || old.personalBest !== state.personalBest || old.worldRecord !== world || old.hasWorldReference !== state.hasWorldReference;
    if (changed) {
      const record = (score: number | null) => offline ? "Unavailable" : score == null ? "None yet" : scoreFormat.format(score);
      this.personal.previousElementSibling!.textContent = training ? "Training best" : "Personal best";
      this.personal.textContent = record(best);
      this.world.parentElement!.hidden = training && world == null && !state.hasWorldReference;
      this.world.textContent = state.hasWorldReference && world == null ? "Unclaimed" : record(world);
      this.pace.parentElement!.hidden = best == null;
      this.worldGap.parentElement!.hidden = offline || world == null;
    }
    if (!offline && world != null && (changed || old?.score !== state.score)) {
      const ahead = state.score - world;
      this.worldGap.dataset.pace = ahead > 0 ? "ahead" : ahead === 0 ? "even" : "behind";
      this.worldGap.textContent = ahead > 0 ? "+" + scoreFormat.format(ahead) + " ahead"
        : scoreFormat.format(1 - ahead) + (training ? " to beat" : " to lead");
    }
    // Compare matching splits even in overtime. Once the prior life runs out
    // of splits, explicitly label the comparison against its final score.
    const gap = !offline && state.paceDelta == null && best != null;
    if (changed || (state.paceDelta == null) !== (old?.paceDelta == null)) {
      this.pace.previousElementSibling!.textContent = (training ? "Training" : "PB") + (gap ? " gap" : " pace");
      this.pace.setAttribute("aria-description", gap ? "Points above or below the previous final score"
        : "Points ahead of or behind the previous best at the same time");
    }
    if (changed || old?.paceDelta !== state.paceDelta || (gap && old?.score !== state.score)) {
      const delta = offline || best == null ? null : state.paceDelta ?? state.score - best;
      this.pace.dataset.pace = !delta ? "even" : delta > 0 ? "ahead" : "behind";
      this.pace.textContent = delta == null ? "–" : delta === 0 ? "Even"
        : (delta > 0 ? "+" : "−") + scoreFormat.format(Math.abs(delta));
    }
  }

  private showCache(cache: AgentStatus["cache"], old: AgentStatus["cache"]) {
    if (!cache) {
      if (old) this.cache.hidden = true;
      return;
    }
    if (!old || old.zone !== cache.zone) {
      this.cache.hidden = false;
      this.cacheZone.textContent = cache.label;
      this.cacheChoices.textContent = `One Tap · Shoot ${cache.shootS}s · Walk ${cache.walkS}s`;
    }
    const seconds = Math.ceil(cache.remainingS);
    if (!old || seconds !== Math.ceil(old.remainingS)) {
      this.cacheTime.textContent = seconds + "s";
      this.cacheTime.classList.toggle("urgent", seconds <= 3);
    }
  }

  private showHunt(state: AgentStatus, previous?: AgentStatus) {
    const { hunt, pursuit } = state;
    const old = previous?.hunt;
    if (!hunt) {
      if (old && !this.rewardTime) this.hunt.hidden = true;
      return;
    }
    if (pursuit?.state === "active") {
      this.showPursuit(pursuit, previous?.pursuit, hunt.reward);
      return;
    }
    const complete = hunt.kills >= hunt.goal;
    if (complete) {
      // The third kill opens a pursuit. Only its resolution can show a reward.
      if (old?.label !== hunt.label || old.kills < old.goal || previous?.pursuit?.state !== pursuit?.state) {
        this.showReward(hunt, pursuit?.state);
        return;
      }
      if (this.rewardTime || !hunt.next) return;
    }
    const preview = complete ? hunt.next : undefined;
    const armed = !complete && pursuit?.state === "open" && state.pursuitArmed === true;
    const phase = preview ? "next" : hunt.inside ? "inside" : "seek";
    const fresh = this.hunt.hidden || this.hunt.dataset.state !== phase || old?.label !== hunt.label
      || armed !== (previous?.pursuit?.state === "open" && previous.pursuitArmed === true);
    if (fresh) {
      this.hunt.hidden = false;
      this.hunt.dataset.state = phase;
      this.kind.textContent = preview ? "Next" : armed ? "Pursuit" : "Hunt";
      this.destination.textContent = preview?.label ?? hunt.label;
      this.rewardTime = 0;
      this.seconds.hidden = false;
      if (!preview && hunt.inside) this.bearing.setAttribute("aria-label", "In zone");
    }
    if (fresh || hunt.kills !== old?.kills || hunt.goal !== old?.goal) {
      this.task.textContent = preview ? "Get in position" : `${hunt.inside ? "In zone" : "Enter zone"} · ${hunt.kills}/${hunt.goal} kills`;
    }
    if (fresh || hunt.reward !== old?.reward) {
      this.bounty.textContent = armed ? `+${hunt.reward / 2} or +${hunt.reward * 1.5}` : `+${scoreFormat.format(hunt.reward)} pts & buff`;
    }
    const seconds = Math.ceil(Math.max(0, hunt.remainingS));
    if (fresh || !old || seconds !== Math.ceil(old.remainingS)) {
      this.seconds.textContent = seconds + "s";
      this.seconds.classList.toggle("urgent", seconds <= 5);
    }
    if (preview || !hunt.inside) {
      const angle = Math.round((preview ?? hunt).bearingDeg / 5) * 5;
      if (fresh || angle !== this.lastBearing) {
        this.lastBearing = angle;
        this.bearing.style.setProperty("--bearing", angle + "deg");
        this.bearing.setAttribute("aria-label", angle === 0 ? "Straight ahead" : `${Math.abs(angle)} degrees ${angle > 0 ? "right" : "left"}`);
      }
    }
  }

  private showReward(hunt: NonNullable<AgentStatus["hunt"]>, result: PursuitStatus["state"] | undefined) {
    const total = hunt.reward * (result === "won" ? 1.5 : result === "lost" ? .5 : 1);
    const text = result === "won" ? "Pursuit won" : result === "lost" ? "Pursuit missed" : "Hunt complete";
    this.rewardTime = 1.5;
    this.hunt.hidden = false;
    this.hunt.dataset.state = result === "lost" ? "lost" : "won";
    this.kind.textContent = "Hunt";
    this.destination.textContent = hunt.label;
    this.seconds.hidden = true;
    this.bearing.setAttribute("aria-label", text);
    this.task.textContent = text;
    this.bounty.textContent = `+${scoreFormat.format(total)} pts & buff`;
  }

  private showPursuit(pursuit: PursuitStatus, old: PursuitStatus | undefined, reward: number) {
    const fresh = old?.state !== "active" || this.hunt.hidden;
    if (fresh) {
      this.rewardTime = 0;
      this.hunt.hidden = this.seconds.hidden = false;
      this.hunt.dataset.state = "pursuit";
      this.bearing.setAttribute("aria-label", "Pursuit active");
      this.kind.textContent = "Pursuit";
      this.bounty.textContent = `+${reward / 2} or +${reward * 1.5}`;
      this.seconds.classList.add("urgent");
    }
    if (fresh || pursuit.remainingS !== old.remainingS) this.seconds.textContent = pursuit.remainingS.toFixed(1) + "s";
    if (fresh || pursuit.leftZone !== old.leftZone || (pursuit.remainingM > 0) !== (old.remainingM > 0)) {
      this.destination.textContent = !pursuit.leftZone ? "Leave zone" : pursuit.remainingM > 0 ? "Keep moving" : "Kill now";
    }
    if (fresh || pursuit.leftZone !== old.leftZone || pursuit.remainingM !== old.remainingM) {
      this.task.textContent = pursuit.remainingM > 0 ? pursuit.remainingM + "m left · then kill"
        : pursuit.leftZone ? "Stay outside" : "Kill outside zone";
    }
  }
}

export class ScoreHud {
  readonly root = document.createElement("div");
  private readonly wave = document.createElement("div");
  private readonly waveLabel = document.createElement("strong");
  private readonly remaining = document.createElement("span");
  private lastWave = -1;
  private lastCount = -1;
  private readonly killsEl = document.createElement("span");
  private readonly killLabel = document.createTextNode(" Kills");
  private readonly headshotsEl = document.createElement("span");
  private readonly scoreEl = document.createElement("span");
  private flashTimerS = 0;
  private radio?: HTMLDivElement;
  private radioMeter?: HTMLDivElement;
  private radioNoticeS = 0;
  private agent?: AgentReadouts;
  private lastScore = 0;

  constructor(mountEl: HTMLElement, private readonly mobile: boolean) {
    this.root.dataset.testid = "score-hud";
    this.root.className = "combat-hud hud-score";
    if (mobile) this.root.classList.add("hud-touch");

    const points = document.createElement("div");
    points.className = "hud-points";
    this.scoreEl.dataset.testid = "score";
    points.append(this.scoreEl, " Score");

    const counts = document.createElement("div");
    counts.className = "hud-counts";
    this.headshotsEl.setAttribute("aria-label", "Headshots");
    counts.append(this.killsEl, this.killLabel, "  ·  ", this.headshotsEl, " HS");
    this.root.append(points, counts);
    this.reset();

    this.wave.className = mobile ? "combat-hud hud-wave hud-touch" : "combat-hud hud-wave";
    this.wave.append(this.waveLabel, this.remaining);
    mountEl.append(this.root, this.wave);
  }

  enableAssault(muted: boolean, setSound: (enabled: boolean) => void): void {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "hud-agent-sound";
    button.setAttribute("aria-label", "Agent sound");
    const show = (enabled: boolean) => {
      button.setAttribute("aria-pressed", String(enabled));
      button.textContent = enabled ? "Sound on" : "Sound off";
    };
    show(!muted);
    button.onclick = () => {
      const enabled = button.getAttribute("aria-pressed") !== "true";
      setSound(enabled);
      show(enabled);
    };
    this.radio = document.createElement("div");
    this.radio.className = "hud-radio";
    this.radio.dataset.testid = "assault-radio";
    this.radio.setAttribute("role", "status");
    this.radio.hidden = true;
    this.radioMeter = document.createElement("div");
    this.radioMeter.className = "hud-radio-meter";
    this.radioMeter.hidden = true;
    this.wave.append(button, this.radio, this.radioMeter);
  }

  reportCall(result: "started" | "completed" | "interrupted"): void {
    if (!this.radio || !this.radioMeter) return;
    this.radio.dataset.state = result;
    this.radio.textContent = result === "started" ? "Calling backup" : result === "interrupted" ? "Call cut" : "Backup inbound";
    this.radio.hidden = false;
    this.radioMeter.hidden = result !== "started";
    this.radioNoticeS = result === "started" ? 0 : 1.15;
  }

  setAssault(stage: number, alive: number, callRemainingS: number): void {
    if (this.lastWave !== stage) {
      this.waveLabel.textContent = "Stage " + stage;
      this.lastWave = stage;
    }
    if (this.lastCount !== alive) {
      this.remaining.textContent = alive + " active";
      this.lastCount = alive;
    }
    if (this.radioMeter && !this.radioMeter.hidden) {
      this.radioMeter.style.transform = `scaleX(${callRemainingS / ASSAULT_CALL_S})`;
    }
  }

  setAgentStatus(status: AgentStatus): void {
    this.agent ??= new AgentReadouts(this.root, this.wave, this.radio);
    this.agent.show(status);
    // Hunt bonuses can arrive independently of a kill notification.
    this.setScore(status.score);
  }

  setWave(wave: number, remaining: number): void {
    if (this.lastWave !== wave) {
      this.waveLabel.textContent = "Wave " + wave;
      this.lastWave = wave;
    }
    if (this.lastCount !== remaining) {
      this.remaining.textContent = remaining + " left";
      this.lastCount = remaining;
    }
  }

  showKill(stats: RunScore, isHeadshot: boolean): void {
    this.killsEl.textContent = String(stats.kills);
    this.killLabel.data = stats.kills === 1 ? " Kill" : " Kills";
    this.headshotsEl.textContent = String(stats.headshots);
    this.setScore(stats.score);
    this.root.classList.add("scored");
    this.root.classList.toggle("headshot", isHeadshot);
    this.flashTimerS = this.mobile ? 1.5 : 0.3;
  }

  reset(): void {
    this.radioNoticeS = 0;
    if (this.radio) this.radio.hidden = true;
    if (this.radioMeter) this.radioMeter.hidden = true;
    this.flashTimerS = 0;
    this.killsEl.textContent = "0";
    this.killLabel.data = " Kills";
    this.headshotsEl.textContent = "0";
    this.lastScore = 0;
    this.scoreEl.textContent = "0";
    this.agent?.reset();
    this.root.classList.remove("scored", "headshot");
  }

  update(deltaSeconds: number): void {
    this.agent?.update(deltaSeconds);
    if (this.radioNoticeS > 0 && this.radio) {
      this.radioNoticeS -= deltaSeconds;
      if (this.radioNoticeS <= 0) this.radio.hidden = true;
    }
    if (this.flashTimerS <= 0) return;
    this.flashTimerS = Math.max(0, this.flashTimerS - deltaSeconds);
    if (!this.flashTimerS) this.root.classList.remove("scored", "headshot");
  }

  dispose(): void {
    this.root.remove();
    this.wave.remove();
  }

  private setScore(score: number): void {
    if (score === this.lastScore) return;
    this.lastScore = score;
    this.scoreEl.textContent = scoreFormat.format(score);
  }
}
