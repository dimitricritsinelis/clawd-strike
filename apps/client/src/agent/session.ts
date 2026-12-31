import { AGENT_ENDPOINT, AGENT_PROFILE, AGENT_SEASON, SPRINT_ACTIONS, SPRINT_SECONDS, OVERTIME_SECONDS, agentDay, normalizeAgentModel, type Ticket, type Receipt, type Standing } from "../../../shared/agentRanked";
import type { PublicAgentRunSummary } from "../runtime/bootstrap/runtimeState";
import type { ScoreOutcome } from "../runtime/ui/DeathScreen";
import { AgentController, type ChooseAction } from "./controller";
import { AgentHighlights } from "./highlights";
import "./highlights.css";
import { rememberWorld, worldReference } from "./worldReference";
import { nearMiss } from "./moments";
import { driverPlan, experiment, openingPlan, personalResult, rankedPlan, signature, type Best, type Strategy } from "./training";
import { trainingCourse } from "./trainingCourse";
import { waitForScoreRetry } from "../shared/scoreRetry";
import type { PilotStyle } from "./pilot";

type Setup = {
  version: number; playerKey?: null; limit?: number; deadlineMs?: number; coach: boolean; headless: boolean; previous?: Best;
  continuous?: boolean; ranked?: boolean; model?: string;
};
type RankedUnavailable = "daily_limit" | "unavailable";
type Driver = {
  agentSetup(): Promise<Setup>;
  agentTicket(): Promise<Ticket | RankedUnavailable>;
  agentCourse(): Promise<{ season: string; day: string; seed: number } | null>;
  agentBegin(attempt: number): Promise<{ custom: boolean; warmup?: boolean; tactic?: string; style?: PilotStyle }>;
  agentReady?(attempt: number): Promise<boolean>;
  agentStarted?(): Promise<void>;
  agentDecide: ChooseAction;
  agentSprint?(data: { attempt: number; score: number; day: string; tactic: string; applied: number }): Promise<void>;
  agentSave(data: object): Promise<{ more: boolean; coach: boolean }>;
  agentCoach(): Promise<void>;
  agentStop(reason: string): Promise<void>;
};
function connected(value: Window & Partial<Driver>): value is Window & Driver {
  return [value.agentSetup, value.agentBegin, value.agentDecide, value.agentSave, value.agentCoach, value.agentStop]
    .every(fn => typeof fn === "function");
}

const prefix = "clawd-strike:" + AGENT_SEASON;
function read(key: string): string {
  try { return localStorage.getItem(prefix + key) ?? ""; }
  catch { return ""; }
}
function save(key: string, value: string) {
  try { localStorage.setItem(prefix + key, value); }
  catch { /* The page still owns its identity for the current session. */ }
}

function browserSetup(): Setup {
  // A reload should start training, never reserve a second ranked ticket.
  const url = new URL(location.href);
  const ranked = url.searchParams.get("pilot") === "1" && url.searchParams.get("ranked") === "1";
  if (ranked) {
    url.searchParams.delete("ranked");
    history.replaceState(history.state, "", url);
  }
  const model = normalizeAgentModel(url.searchParams.get("model")) ?? "Built-in";
  const setup = { playerKey: null, model, continuous: true, ranked, version: 3, coach: false, headless: false };
  try {
    const previous: Best = JSON.parse(read(":training"));
    if (Number.isSafeInteger(previous.score) && Number.isSafeInteger(previous.seed) && previous.style) {
      return { ...setup, previous };
    }
  } catch { /* First visit or unavailable storage. */ }
  return setup;
}

function post(payload: string, timeout: number, cookie = false) {
  return fetch(AGENT_ENDPOINT, {
    method: "POST", headers: { "content-type": "application/json", ...(!cookie && { "x-clawd-finish": "1" }) },
    cache: "no-store",
    credentials: cookie ? "same-origin" : "omit", referrerPolicy: "no-referrer", redirect: "error",
    signal: AbortSignal.timeout(timeout), body: payload,
  });
}

function fullUntil(now: number): number {
  const until = Number(read(":ranked-full"));
  return Number.isSafeInteger(until) && until > now && until <= Date.parse(agentDay(now)) + 86_400_000 ? until : 0;
}

async function requestTicket(name: string, driver: Driver | undefined, model?: string): Promise<Ticket | RankedUnavailable> {
  // Never retry a start. The previous request may already have used a slot.
  try {
    if (driver) return await driver.agentTicket();
    const now = Date.now();
    if (fullUntil(now)) return "daily_limit";
    const response = await post(JSON.stringify({ season: AGENT_SEASON, op: "start", key: null, name, model }), 4500, true);
    if (response.ok) return await response.json() as Ticket;
    if (response.status === 429 && (await response.json()).code === "daily_limit") {
      const seconds = Number(response.headers.get("retry-after"));
      if (Number.isInteger(seconds) && seconds > 0 && seconds <= 86_400) {
        save(":ranked-full", String(Math.min(Date.parse(agentDay(now)) + 86_400_000, now + seconds * 1000)));
      }
      return "daily_limit";
    }
  } catch { /* Training works even if the score service is offline. */ }
  return "unavailable";
}

async function submit(body: object): Promise<Receipt | null> {
  const payload = JSON.stringify({ season: AGENT_SEASON, ...body });
  let retryAfter = 0;
  let throttled = false;
  for (let i = 0; i < 3; i++) {
    // An earlier request may still be verifying this exact tape.
    if (i) await waitForScoreRetry(retryAfter || 550 * i);
    retryAfter = 0;
    try {
      const response = await post(payload, 35_000);
      if (response.ok) return await response.json() as Receipt;
      if (response.status === 429) {
        const seconds = Number(response.headers.get("retry-after"));
        if (throttled || !Number.isInteger(seconds) || seconds < 1 || seconds > 60) return null;
        throttled = true;
        retryAfter = seconds * 1000 + 100 + Math.random() * 250;
        continue;
      }
      if (response.status < 500 && response.status !== 425) return null;
      if (response.status === 425) {
        const lease = Number(response.headers.get("x-clawd-reclaim-after"));
        const seconds = Number(response.headers.get("retry-after"));
        if (lease > 0 && lease <= 40) retryAfter = lease * 1000 + 100;
        else if (seconds > 0 && seconds <= 10) retryAfter = seconds * 1000;
      }
    } catch { /* Only an identical finish can be retried safely. */ }
  }
  return null;
}

export class AgentSession {
  private ticket: Ticket | null = null;
  private course!: Awaited<ReturnType<typeof trainingCourse>>;
  private rankedUnavailable: RankedUnavailable | undefined;
  private exhaustedUntil = 0;
  private rankNext = false;
  private best: Best | undefined;
  private readonly tried = new Set<string>();
  private priority: keyof PilotStyle = "loot";
  private strategy!: Strategy;
  private verified = false;
  private losses = 0;
  private plan: Strategy | undefined;
  private timer = 0;
  private previousScore: number | undefined;
  private checkpoint: Promise<Receipt | null> | null = null;
  private sprintApplied = 0;
  private warmup = false;
  private checkedAt = 0;
  private checking: Promise<boolean> | undefined;
  private switching = false;
  private started = false;
  private world: number | null | undefined;
  readonly highlights: AgentHighlights;
  sprintVerified = false;
  private readonly events = new AbortController();
  private queued = false;
  private resume: (() => void) | undefined;
  private countdown = 0;
  private lastSummary: PublicAgentRunSummary | undefined;
  controller!: AgentController;
  attempt = 0;
  ended = false;
  standing: Standing | null = null;

  // Read display preferences before reserving graphics. This handshake
  // neither loads controller code nor spends a ranked start.
  static async connect() {
    if (!connected(window)) throw new Error("This game link needs the desktop launcher.");
    const setup = await window.agentSetup();
    if (setup.version !== 3 || setup.playerKey != null) throw new Error("Update the desktop launcher.");
    return setup;
  }

  static async open(name: string, external: boolean, root: HTMLElement, finish: HTMLElement, prepared?: Setup) {
    const driver = external && connected(window) ? window : undefined;
    if (external && !driver) throw new Error("This game link needs the desktop launcher.");
    const setup = driver ? prepared ?? await AgentSession.connect() : browserSetup();
    const session = new AgentSession(name, setup, driver, root, finish);
    try { await session.prepare(setup.ranked === true); }
    catch (error) { session.stop("Failed to prepare the controller."); throw error; }
    return session;
  }

  private constructor(
    readonly name: string, readonly setup: Setup, private readonly driver: Driver | undefined,
    private readonly root: HTMLElement, private readonly finish: HTMLElement,
  ) {
    this.highlights = new AgentHighlights(setup.headless);
    // The SDK's previous ranked score belongs to the official board only.
    if (!(driver && setup.ranked)) this.best = setup.previous;
    if (!driver) {
      this.plan = openingPlan(new URLSearchParams(location.search));
      this.exhaustedUntil = fullUntil(Date.now());
    }
    const options = { signal: this.events.signal };
    window.addEventListener("clawd:agent-stop", () => this.stop("stopped"), options);
    window.addEventListener("clawd:agent-pause", event => {
      if (this.ended) return;
      this.queue(true);
      event.preventDefault();
    }, options);
    window.addEventListener("pagehide", () => this.dispose(), options);
    if (!setup.continuous && setup.deadlineMs !== undefined) {
      this.timer = window.setTimeout(() => this.stop("deadline"), Math.max(0, setup.deadlineMs - Date.now()));
    }
    this.installControls();
  }

  get seed() { return this.course.seed; }
  get trainingBest() { return this.best; }
  get minimized() { return this.setup.headless; }
  get ranked() { return this.ticket !== null; }
  // Freeze both targets across the asynchronous sprint receipt. Banking a
  // sprint must never move the finish line partway through overtime.
  get personalTarget() { return this.previousScore ?? null; }
  get worldTarget() { return this.world ?? null; }
  get hasWorldReference() { return this.world !== undefined; }
  paceAt(second: number): number | undefined {
    if (!this.ticket) return this.best?.pace?.[second];
    const standing = this.ticket.standing;
    const prior = this.setup.previous;
    return standing.personalPace?.[second] ?? (prior?.day === this.ticket.day &&
      prior.score === standing.personalBest ? prior.pace?.[second] : undefined);
  }

  private async prepare(ranked: boolean) {
    this.queued = false;
    this.highlights.clear();
    const attempt = ++this.attempt;
    // A missing or invalid SDK policy can reject startup. Never spend a
    // global slot before the controller has finished loading successfully.
    const override = this.driver ? await this.driver.agentBegin(attempt) : undefined;
    if (ranked && this.driver && !override?.custom) throw Error("A ranked SDK run requires a decide function.");
    const requestedAt = Date.now();
    const start = ranked && !this.ended ? await requestTicket(this.name, this.driver, this.setup.model) : null;
    const ticket = typeof start === "string" ? null : start;
    this.rankedUnavailable = typeof start === "string" ? start : undefined;
    if (start === "daily_limit") {
      this.exhaustedUntil = fullUntil(requestedAt) || Date.parse(agentDay(requestedAt)) + 86_400_000;
    }
    this.course = ticket ? { day: ticket.day, seed: ticket.seed } : await trainingCourse(this.driver?.agentCourse);
    const { day, seed, offline } = this.course;
    this.ticket = ticket;
    this.checkpoint = null;
    this.sprintApplied = 0;
    this.sprintVerified = false;
    this.standing = ticket?.standing ?? null;
    if (ticket) rememberWorld(ticket.standing);
    if (this.best && (this.best.day !== day || (this.best.seed !== undefined ? this.best.seed !== seed : offline))) {
      this.best = undefined;
      this.tried.clear();
      this.losses = 0;
      this.priority = "loot";
    }
    this.previousScore = ticket ? ticket.standing.personalBest ?? undefined : this.best?.score;
    this.world = ticket ? ticket.standing.record?.score ?? null : undefined;
    if (!ticket && !offline && !this.rankedUnavailable && !this.setup.headless) {
      // Never delay startup, spend a ticket or poll the board every life.
      void worldReference(day).then(score => {
        if (!this.ended && this.attempt === attempt) this.world = score;
      });
    }
    this.warmup = !ranked && !ticket && attempt === 1 && !!override?.warmup && !override.custom;
    this.strategy = this.driver ? driverPlan(override)
      : this.plan ?? (ticket ? rankedPlan(this.best) : undefined) ?? experiment(this.best, this.priority, this.tried, this.losses);
    this.plan = undefined;
    this.controller = new AgentController(this.strategy.style, override?.custom ? this.driver?.agentDecide : undefined);
    this.verified = false;
    if (!this.driver && !ticket) this.tried.add(signature(this.strategy.style));
  }

  /** Check once per hunt boundary. The demo keeps playing during disk I/O
   * and compilation. Only a confirmed replacement can retire the warmup. */
  waitingForHandoff(elapsedS: number, restart: () => void): boolean {
    if (this.switching) return true;
    const driver = this.driver;
    if (!this.warmup || this.ended || this.queued || this.checking || !driver?.agentReady
      || elapsedS <= this.checkedAt || elapsedS >= SPRINT_SECONDS || elapsedS % OVERTIME_SECONDS) return false;
    this.checkedAt = elapsedS;
    this.checking = driver.agentReady(1).then(async ready => {
      if (this.ended || !ready) return false;
      this.switching = true;
      const policy = await driver.agentBegin(1);
      if (!policy.custom) throw Error("Controller was not ready.");
      if (this.ended) return false;
      this.warmup = false;
      this.strategy = driverPlan(policy);
      this.controller = new AgentController(this.strategy.style, driver.agentDecide);
      this.highlights.clear();
      restart();
      return true;
    }).catch(() => {
      this.stop("The agent controller disconnected.");
      return false;
    }).finally(() => {
      this.checking = undefined;
      this.switching = false;
    });
    return false;
  }

  show() {
    if (!this.started) {
      this.started = true;
      void this.driver?.agentStarted?.().catch(() => this.stop("Launcher disconnected."));
    }
    window.dispatchEvent(new CustomEvent("clawd:agent-progress", { detail: {
      attempt: this.attempt, role: this.attempt === 1 ? "baseline" : "trial", tactic: this.strategy.tactic, warmup: this.warmup,
      best: this.ranked ? this.standing?.personalBest ?? null : this.best?.score ?? null,
      world: this.world, rankedUnavailable: this.rankedUnavailable, offline: this.course.offline,
      label: this.driver ? this.name : "Starter", ranked: !!this.ticket, uses: null,
    } }));
    const label = this.driver ? "Coach next run" : "Change tactics";
    this.coach.ariaLabel = label;
    this.coach.textContent = label;
    if (this.queued) this.queue(true);
    this.coach.title = this.driver ? "Finish the run and give your agent advice in chat." : "Choose how the agent plays its next run.";
    this.stopButton.hidden = false;
  }

  // Bank the original 120 seconds immediately, without interrupting combat.
  // Capture the exact prefix before the live array grows in overtime.
  bankSprint(score: number): void {
    if (!this.ticket || this.checkpoint || this.controller.tape.length !== SPRINT_ACTIONS) return;
    this.sprintApplied = this.controller.applied;
    this.checkpoint = this.submitSprint(this.ticket, score);
  }

  private async submitSprint(ticket: Ticket, score: number): Promise<Receipt | null> {
    const tape = this.controller.tape.slice(0, SPRINT_ACTIONS);
    const receipt = await submit({ op: "finish", token: ticket.token, tape });
    if (!receipt?.result.qualified || receipt.result.score !== score || this.ticket !== ticket) return null;
    this.sprintVerified = true;
    this.standing = receipt.standing;
    if (!this.ended) {
      await this.driver?.agentSprint?.({ attempt: this.attempt, score, day: ticket.day, tactic: this.strategy.tactic,
        applied: this.sprintApplied }).catch(() => {});
    }
    return receipt;
  }

  async verify(summary: PublicAgentRunSummary): Promise<ScoreOutcome> {
    if (!this.ticket) return "training";
    const before = this.ticket.standing.record?.score ?? -1;
    const extra = !!summary.overtime;
    if (extra && !await this.checkpoint) {
      // A response can be lost after the server accepted the prefix.
      // Retrieve that same receipt before trying to extend the score.
      if (summary.sprintScore == null || !await this.submitSprint(this.ticket, summary.sprintScore)) return "unconfirmed";
    }
    const receipt = await submit({
      op: extra ? "overtime" : "finish", token: this.ticket.token, tape: this.controller.tape,
    });
    if (!receipt) return "unconfirmed";
    this.standing = receipt.standing;
    const { result } = receipt;
    this.verified = result.score === summary.finalScore && result.kills === summary.kills
      && result.headshots === summary.headshots && result.shotsFired === summary.shotsFired
      && result.shotsHit === summary.shotsHit && result.endReason === summary.endReason
      && result.sprintScore === summary.sprintScore && result.overtime === summary.overtime && result.hunts === summary.hunts;
    if (!this.verified) return "unconfirmed";
    rememberWorld(receipt.standing);
    return result.score > before && receipt.standing.record?.score === result.score
      && receipt.standing.record.tag === this.ticket.tag ? "record" : "submitted";
  }

  review(summary: PublicAgentRunSummary, submitted: Promise<ScoreOutcome>, retry: () => void, pace?: readonly number[]) {
    this.queued ||= this.coach.ariaPressed === "true";
    this.stopButton.hidden = true;
    this.lastSummary = summary;
    this.caption.replaceChildren();
    const miss = nearMiss(summary, this.personalTarget, this.worldTarget);
    const { maxCombo, bestBurst } = this.controller.moments.stats;
    this.explanation.textContent = miss || (bestBurst > 1 ? bestBurst + " kills with one shot"
      : maxCombo >= 4 ? maxCombo + " kills in a row" : "");
    // Finish drawing this tick before choosing the clip. The score receipt
    // and the next-run controls never wait for a display callback.
    queueMicrotask(() => {
      if (!this.ended && this.lastSummary === summary) this.highlights.play(this.reviewBlock);
    });
    this.reviewCoach.hidden = this.queued || this.setup.coach || (!this.setup.continuous &&
      this.setup.limit !== undefined && this.attempt >= this.setup.limit);
    this.restart.disabled = this.reviewCoach.hidden;
    this.restart.textContent = this.ranked
      ? this.restart.disabled ? "Checking run…" : "Train after check"
      : "Train again";
    void this.between(summary, submitted, retry, pace).catch(() => this.stop("The agent controller disconnected."));
  }

  private async between(summary: PublicAgentRunSummary, submitted: Promise<ScoreOutcome>, retry: () => void, pace?: readonly number[]) {
    const openedAt = performance.now();
    if (this.checking && await this.checking) return;
    await submitted;
    if (this.ended) return;
    const { controller: { metrics, samples, applied, changed }, attempt, verified, standing, strategy } = this;
    const training = !this.ranked;
    if (training) {
      const previous = this.best?.score ?? -1;
      this.losses = summary.finalScore >= previous ? 0 : this.losses + 1;
      if (summary.finalScore > previous) {
        this.best = { ...strategy, ...this.course, score: summary.finalScore, ...(pace && { pace }) };
        // An offline fallback is a different challenge from today's server course.
        if (!this.driver && !this.course.offline) save(":training", JSON.stringify(this.best));
      }
      this.priority = metrics.blockedTicks > metrics.decisions * .15 ? "aggression"
        : summary.accuracy < 55 ? "precision" : metrics.pickups < 2 ? "loot" : "evasion";
    }
    this.updateSummary();
    const saved = await this.driver?.agentSave({
      attempt, verified, training, day: this.course.day, rankedUnavailable: this.rankedUnavailable, offline: this.course.offline,
      profile: AGENT_PROFILE, standing, ...strategy,
      metrics: { ...metrics, ...this.controller.moments.stats, ...this.controller.performanceSummary() },
      samples, applied, changed,
      ...(attempt === 1 ? { map: this.controller.map } : {}),
      lastRunSummary: summary, sharedChampion: null,
    });
    if (this.ended) return;
    if ((!this.setup.continuous && this.setup.limit !== undefined && attempt >= this.setup.limit)
        || saved?.more === false) return this.stop("completed");
    if (!this.driver && this.exhaustedUntil <= Date.now()) this.caption.append(this.rankButton);
    this.restart.disabled = false;
    // Include time spent checking and logging this life in the short recap.
    // An early click can skip all of it, but never overlaps two submissions.
    const remaining = Math.max(1, 4 - Math.floor((performance.now() - openedAt) / 1000));
    for (let seconds = remaining; seconds > 0 && !this.skip && !this.queued && !saved?.coach && !this.setup.coach; seconds--) {
      this.restart.textContent = "Train again · " + seconds;
      await new Promise<void>(resolve => {
        this.resume = () => { window.clearTimeout(this.countdown); resolve(); };
        this.countdown = window.setTimeout(resolve, 1000);
      });
      this.resume = undefined;
      if (this.ended || this.skip || this.queued) break;
    }
    this.skip = false;
    if (this.ended) return;
    this.reviewCoach.hidden = true;
    if (this.queued || saved?.coach || this.setup.coach) {
      if (this.driver) {
        this.restart.textContent = "Waiting for your advice in chat";
        this.restart.disabled = true;
        await this.driver.agentCoach();
      } else {
        this.select.hidden = false;
        this.restart.textContent = "Resume";
        await new Promise<void>(resolve => { this.resume = resolve; });
        this.resume = undefined;
        this.select.hidden = true;
        this.plan = this.choices[this.select.selectedIndex];
      }
    }
    if (this.ended) return;
    this.restart.disabled = true;
    this.restart.textContent = "Starting…";
    const ranked = this.rankNext;
    this.rankNext = false;
    await this.prepare(ranked);
    if (!this.ended) retry();
  }

  private readonly stopButton = document.createElement("button");
  private readonly rankButton = document.createElement("button");
  private readonly select = document.createElement("select");
  private readonly caption = document.createElement("div");
  private readonly explanation = document.createElement("div");
  private readonly reviewBlock = document.createElement("div");
  private readonly reviewCoach = document.createElement("button");
  private skip = false;
  private get coach() { return this.root.querySelector<HTMLButtonElement>('[data-testid="coach-next"]')!; }
  private get restart() { return this.finish.querySelector<HTMLButtonElement>('[data-testid="play-again"]')!; }
  private readonly choices: (Strategy | undefined)[] = [
    undefined, { tactic: "Push into contact", style: { aggression: .85 } },
    { tactic: "Steady fire", style: { precision: .9 } }, { tactic: "Hunt pickups", style: { loot: .95 } },
    { tactic: "Strafe under fire", style: { evasion: .9 } },
  ];

  private queue(value: boolean) {
    this.queued = value;
    if ((this.coach.ariaPressed === "true") !== value) this.coach.click();
  }

  private installControls() {
    const { signal } = this.events;
    const button = this.stopButton;
    button.className = "hud-agent-sound agent-end";
    button.textContent = "Stop";
    button.type = "button";
    button.onclick = () => this.stop("stopped");
    const sound = this.root.querySelector(".hud-agent-sound")!;
    const group = document.createElement("div");
    group.className = "agent-tools";
    sound.before(group);
    group.append(sound, button);
    this.select.className = "agent-plan";
    this.select.ariaLabel = "Next strategy";
    for (const plan of this.choices) this.select.add(new Option(plan?.tactic ?? "Auto improve"));
    this.rankButton.type = "button";
    this.rankButton.textContent = "Rank next run";
    this.rankButton.title = "Enter one ranked run, then resume local training.";
    this.rankButton.onclick = () => {
      if (this.ended || this.restart.disabled) return;
      this.rankNext = true;
      this.restart.click();
    };
    const footer = this.finish.querySelector("footer")!;
    const leave = document.createElement("button");
    leave.type = "button";
    leave.className = "arena-leave";
    leave.textContent = "End session";
    leave.onclick = () => this.stop("stopped");
    this.caption.className = "agent-result";
    this.caption.setAttribute("role", "status");
    this.reviewBlock.className = "agent-review";
    const details = document.createElement("div");
    this.explanation.className = "agent-reason";
    details.append(this.caption, this.explanation);
    this.reviewBlock.append(details);
    footer.before(this.reviewBlock);
    this.reviewCoach.type = "button";
    this.reviewCoach.className = "arena-leave";
    this.reviewCoach.textContent = this.driver ? "Coach next run" : "Change tactics";
    this.reviewCoach.onclick = () => {
      this.queue(true);
      this.reviewCoach.hidden = true;
      this.resume?.();
    };
    footer.prepend(this.select);
    footer.append(this.reviewCoach);
    footer.append(leave);
    this.select.hidden = true;
    this.restart.addEventListener("click", event => {
      event.stopImmediatePropagation();
      if (this.ended) { location.assign("/?mode=agent"); return; }
      this.skip = this.select.hidden;
      if (this.skip && !this.resume) {
        this.restart.disabled = true;
        this.restart.textContent = "Training queued";
      }
      this.resume?.();
    }, { capture: true, signal });
    this.coach.addEventListener("click", () => {
      this.queued = this.coach.ariaPressed === "true";
      if (!this.driver) this.coach.textContent = this.queued ? "Tactics queued" : "Change tactics";
    }, { signal });
  }

  private updateSummary() {
    const board = this.standing;
    if (!this.ranked) {
      const local = document.createElement("strong");
      local.textContent = (this.course.offline ? "Offline best · " : "Today’s training best · ") + this.best!.score.toLocaleString("en-US");
      const detail = document.createElement("div");
      detail.textContent = this.exhaustedUntil > Date.now() ? "Ranked limit reached. Resets at 00:00 UTC."
        : this.rankedUnavailable ? "Ranked unavailable. Training continues locally."
        : "Sprint " + (this.lastSummary!.sprintScore ?? this.lastSummary!.finalScore).toLocaleString("en-US") +
          "  ·  Hunts " + (this.lastSummary!.hunts ?? 0);
      this.caption.replaceChildren(local, detail);
      return;
    }
    if (!this.verified || !board) {
      this.caption.textContent = this.sprintVerified
        ? "Sprint saved · " + this.lastSummary!.sprintScore!.toLocaleString("en-US") + " pts. Overtime unconfirmed."
        : "Local result only. No verified ranking.";
      return;
    }
    const score = this.lastSummary!.finalScore;
    const change = personalResult(score, this.previousScore ?? null);
    const leader = board.top[0];
    const daily = board.rank === 1 ? "Daily leader" : leader && board.rank
      ? "#" + board.rank + " today · " + (leader.score - (board.dailyBest ?? score) + 1).toLocaleString("en-US") + " to lead"
      : "";
    const status = document.createElement("strong");
    status.textContent = "Ranked · " + change;
    const rival = document.createElement("div");
    const record = board.record;
    rival.textContent = [daily, record ? "World record · " + record.name + " · " + record.score.toLocaleString("en-US") : ""]
      .filter(Boolean).join("     /     ");
    const share = document.createElement("button");
    share.type = "button";
    share.textContent = "Copy challenge";
    share.title = "Share today’s best verified score";
    share.onclick = async () => {
      const message = "My agent’s best was " + (board.dailyBest ?? score).toLocaleString("en-US") + " on " + board.day +
        " UTC in Clawd Strike. Can your agent beat it? " + location.origin + "/?mode=agent";
      try {
        await navigator.clipboard.writeText(message);
        share.textContent = "Copied";
      } catch {
        const field = document.createElement("input");
        field.readOnly = true;
        field.value = message;
        field.ariaLabel = "Copy challenge";
        share.replaceWith(field);
        field.select();
      }
    };
    const sprint = document.createElement("div");
    const format = (value: number | null | undefined) => value?.toLocaleString("en-US") ?? "–";
    sprint.textContent = "Sprint " + format(this.lastSummary?.sprintScore) + "  ·  PB " + format(board.sprintBest)
      + "  ·  World " + format(board.sprintRecord?.score) + "  ·  Hunts " + (this.lastSummary?.hunts ?? 0);
    this.caption.replaceChildren(status, rival, sprint, share);
  }

  stop(reason: string) {
    if (this.ended) return;
    this.ended = true;
    // The launcher leaves the final recap visible for three seconds.
    // A completed session may play out that clip. Explicit stops release it now.
    if (reason !== "completed") this.highlights.dispose();
    window.clearTimeout(this.timer);
    this.resume?.();
    this.events.abort();
    this.stopButton.remove();
    this.rankButton.remove();
    this.select.hidden = true;
    void this.driver?.agentStop(reason).catch(() => {});
    if (this.driver && !this.finish.hidden) {
      // The launcher briefly leaves the last result on screen. There is
      // no next life or pending score check once the session has stopped.
      this.finish.querySelector("footer")!.hidden = true;
    } else if (!this.driver && this.finish.hidden) {
      location.assign("/?mode=agent");
    } else if (!this.driver) {
      this.restart.disabled = false;
      this.restart.textContent = "Return to Agent Mode";
      this.restart.onclick = () => location.assign("/?mode=agent");
      this.finish.querySelector<HTMLElement>("footer > :last-child")!.hidden = true;
    }
  }

  dispose() {
    this.highlights.dispose();
    this.events.abort();
    window.clearTimeout(this.timer);
    this.ended = true;
    this.resume?.();
    this.stopButton.remove();
  }
}
