import { AGENT_ENDPOINT, AGENT_PROFILE, AGENT_SEASON, type Ticket, type Receipt, type Standing } from "../../../shared/agentRanked";
import type { PublicAgentRunSummary } from "../runtime/bootstrap/runtimeState";
import type { ScoreOutcome } from "../runtime/ui/DeathScreen";
import { AgentController, type ChooseAction } from "./controller";
import { closingPlan, experiment, openingPlan, personalResult, signature, type Best, type Strategy } from "./training";
import type { PilotStyle } from "./pilot";

type Setup = {
  version: number; playerKey: string | null; limit: number; deadlineMs: number; coach: boolean; headless: boolean; previous?: Best;
};
type Driver = {
  agentSetup(): Promise<Setup>;
  agentBegin(attempt: number): Promise<{ custom: boolean; tactic?: string; style?: PilotStyle }>;
  agentDecide: ChooseAction;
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
  // Browser installs get a server-generated HttpOnly cookie. The optional
  // local plan is a convenience for experimentation, never proof of identity.
  const setup = { playerKey: null, limit: 5, deadlineMs: Date.now() + 12 * 60_000, version: 1, coach: false, headless: false };
  try {
    const previous: Best = JSON.parse(read(":best"));
    if (Number.isSafeInteger(previous.score) && previous.style) return { ...setup, previous };
  } catch { /* First visit or unavailable storage. */ }
  return setup;
}

async function submit<T>(body: object, attempts: number): Promise<T | null> {
  const payload = JSON.stringify({ season: AGENT_SEASON, ...body });
  for (let i = 0; i < attempts; i++) {
    if (i) await new Promise(resolve => setTimeout(resolve, 550 * i));
    try {
      const response = await fetch(AGENT_ENDPOINT, {
        method: "POST", headers: { "content-type": "application/json" }, cache: "no-store",
        credentials: "key" in body && body.key === null ? "same-origin" : "omit", referrerPolicy: "no-referrer", redirect: "error",
        signal: AbortSignal.timeout(attempts === 1 ? 4500 : 10_000), body: payload,
      });
      if (response.ok) return await response.json() as T;
      if (response.status < 500 && response.status !== 425) return null;
    } catch { /* Only an identical finish can be retried safely. */ }
  }
  return null;
}

export class AgentSession {
  private ticket: Ticket | null = null;
  private best: Best | undefined;
  private readonly tried = new Set<string>();
  private priority: keyof PilotStyle = "loot";
  private strategy!: Strategy;
  private verified = false;
  private losses = 0;
  private plan: Strategy | undefined;
  private timer = 0;
  private previousScore: number | undefined;
  private readonly events = new AbortController();
  private queued = false;
  private resume: (() => void) | undefined;
  private countdown = 0;
  private lastSummary: PublicAgentRunSummary | undefined;
  controller!: AgentController;
  attempt = 0;
  ended = false;
  standing: Standing | null = null;

  static async open(name: string, external: boolean, root: HTMLElement, finish: HTMLElement) {
    const driver = external && connected(window) ? window : undefined;
    if (external && !driver) throw new Error("This game link needs the desktop launcher.");
    const setup = driver ? await driver.agentSetup() : browserSetup();
    if (setup.version !== 1) throw new Error("Update the desktop launcher.");
    const session = new AgentSession(name, setup, driver, root, finish);
    try { await session.prepare(); }
    catch (error) { session.stop("Failed to prepare the controller."); throw error; }
    return session;
  }

  private constructor(
    readonly name: string, readonly setup: Setup, private readonly driver: Driver | undefined,
    private readonly root: HTMLElement, private readonly finish: HTMLElement,
  ) {
    this.best = setup.previous;
    if (!driver) this.plan = openingPlan(new URLSearchParams(location.search));
    const options = { signal: this.events.signal };
    window.addEventListener("clawd:agent-stop", () => this.stop("stopped"), options);
    window.addEventListener("clawd:agent-pause", event => {
      if (this.ended) return;
      this.queue(true);
      event.preventDefault();
    }, options);
    window.addEventListener("pagehide", () => this.dispose(), options);
    this.timer = window.setTimeout(() => this.stop("deadline"), Math.max(0, setup.deadlineMs - Date.now()));
    this.installControls();
  }

  get seed() { return this.ticket?.seed ?? 1; }
  get minimized() { return this.setup.headless; }

  private async prepare() {
    this.queued = false;
    const attempt = ++this.attempt;
    const [ticket, override] = await Promise.all([
      submit<Ticket>({ op: "start", key: this.setup.playerKey, name: this.name }, 1),
      this.driver?.agentBegin(attempt),
    ]);
    this.ticket = ticket;
    this.standing = ticket?.standing ?? null;
    if (this.best && ticket && (this.best.day !== ticket.day || this.best.score !== ticket.standing.dailyBest)) {
      this.best = undefined;
      this.tried.clear();
      this.losses = 0;
    }
    this.previousScore = this.standing?.personalBest ?? undefined;
    const closing = !this.driver && attempt === this.setup.limit ? closingPlan(this.best, this.losses) : undefined;
    const pick = this.plan ?? closing ?? experiment(this.best, this.priority, this.tried, this.losses);
    this.plan = undefined;
    this.strategy = { tactic: override?.tactic ?? pick.tactic, style: { ...pick.style, ...override?.style } };
    this.controller = new AgentController(this.strategy.style, override?.custom ? this.driver?.agentDecide : undefined);
    this.verified = false;
    this.tried.add(signature(this.strategy.style));
  }

  show() {
    window.dispatchEvent(new CustomEvent("clawd:agent-progress", { detail: {
      attempt: this.attempt, role: this.attempt === 1 ? "baseline" : "trial", tactic: this.strategy.tactic,
      best: this.standing?.personalBest ?? this.best?.score ?? null, world: this.standing?.record?.score ?? null,
      label: this.driver ? this.name : "Starter", ranked: !!this.ticket, uses: null,
    } }));
    const label = this.driver ? "Coach next run" : "Change tactics";
    this.coach.ariaLabel = label;
    this.coach.textContent = label;
    if (this.queued) this.queue(true);
    this.coach.title = this.driver ? "Finish the run and give your agent advice in chat." : "Choose how the agent plays its next run.";
    this.stopButton.hidden = false;
  }

  async verify(summary: PublicAgentRunSummary): Promise<ScoreOutcome> {
    if (!this.ticket) return "test";
    const before = this.standing?.record?.score ?? -1;
    const receipt = await submit<Receipt>({ op: "finish", token: this.ticket.token, tape: this.controller.tape }, 3);
    if (!receipt) return "unconfirmed";
    this.standing = receipt.standing;
    const { result } = receipt;
    this.verified = result.score === summary.finalScore && result.kills === summary.kills
      && result.headshots === summary.headshots && result.shotsFired === summary.shotsFired
      && result.shotsHit === summary.shotsHit && result.endReason === summary.endReason;
    if (!this.verified) return "unconfirmed";
    return result.score > before && receipt.standing.record?.tag === this.ticket.tag ? "record" : "submitted";
  }

  review(summary: PublicAgentRunSummary, submitted: Promise<ScoreOutcome>, retry: () => void) {
    this.queued ||= this.coach.ariaPressed === "true";
    this.stopButton.hidden = true;
    this.lastSummary = summary;
    this.restart.disabled = true;
    this.caption.replaceChildren();
    this.restart.textContent = "Checking run…";
    void this.between(summary, submitted, retry).catch(() => this.stop("The agent controller disconnected."));
  }

  private async between(summary: PublicAgentRunSummary, submitted: Promise<ScoreOutcome>, retry: () => void) {
    await submitted;
    if (this.ended) return;
    const { controller: { metrics, samples, applied, changed }, attempt, verified, standing, strategy } = this;
    const gained = summary.finalScore > (this.best?.score ?? -1);
    if (verified) this.losses = gained || summary.finalScore === this.best?.score ? 0 : this.losses + 1;
    if (verified && gained && this.ticket) {
      this.best = { ...strategy, score: summary.finalScore, day: this.ticket.day };
      if (!this.driver) save(":best", JSON.stringify(this.best));
    }
    this.priority = metrics.blockedTicks > metrics.decisions * .15 ? "aggression"
      : summary.accuracy < 55 ? "precision" : metrics.pickups < 2 ? "loot" : "evasion";
    this.updateSummary();
    const saved = await this.driver?.agentSave({
      attempt, verified, profile: AGENT_PROFILE, standing, ...strategy, metrics, samples, applied, changed,
      lastRunSummary: summary, sharedChampion: null,
    });
    if (this.ended) return;
    if (attempt >= this.setup.limit || saved?.more === false) return this.stop("completed");
    this.restart.disabled = false;
    for (let seconds = 6; seconds > 0 && !this.queued && !saved?.coach && !this.setup.coach; seconds--) {
      this.restart.textContent = "Next run · " + seconds;
      await new Promise<void>(resolve => {
        this.resume = () => { window.clearTimeout(this.countdown); resolve(); };
        this.countdown = window.setTimeout(resolve, 1000);
      });
      this.resume = undefined;
      if (this.ended || this.skip || this.queued) break;
    }
    this.skip = false;
    if (this.ended) return;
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
    await this.prepare();
    if (!this.ended) retry();
  }

  private readonly stopButton = document.createElement("button");
  private readonly select = document.createElement("select");
  private readonly caption = document.createElement("div");
  private skip = false;
  private get coach() { return this.root.querySelector<HTMLButtonElement>('[data-testid="coach-next"]')!; }
  private get restart() { return this.finish.querySelector<HTMLButtonElement>('[data-testid="play-again"]')!; }
  private readonly choices: (Strategy | undefined)[] = [
    undefined, { tactic: "Push into contact", style: { aggression: .85 } },
    { tactic: "Line up headshots", style: { precision: .9 } }, { tactic: "Hunt pickups", style: { loot: .95 } },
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
    const footer = this.finish.querySelector("footer")!;
    const leave = document.createElement("button");
    leave.type = "button";
    leave.className = "arena-leave";
    leave.textContent = "End session";
    leave.onclick = () => this.stop("stopped");
    this.caption.className = "agent-result";
    this.caption.setAttribute("role", "status");
    footer.before(this.caption);
    footer.prepend(this.select);
    footer.append(leave);
    this.select.hidden = true;
    this.restart.addEventListener("click", event => {
      event.stopImmediatePropagation();
      if (this.ended) { location.assign("/?mode=agent"); return; }
      this.skip = this.select.hidden;
      this.resume?.();
    }, { capture: true, signal });
    this.coach.addEventListener("click", () => {
      this.queued = this.coach.ariaPressed === "true";
      if (!this.driver) this.coach.textContent = this.queued ? "Tactics queued" : "Change tactics";
    }, { signal });
  }

  private updateSummary() {
    const board = this.standing;
    if (!this.verified || !board) {
      this.caption.textContent = "Local result only. No verified ranking.";
      return;
    }
    const score = this.lastSummary!.finalScore;
    const change = personalResult(score, this.previousScore ?? null);
    const leader = board.top[0];
    const daily = board.rank === 1 ? "Daily leader" : leader && board.rank
      ? "#" + board.rank + " today · " + (leader.score - (board.dailyBest ?? score) + 1).toLocaleString("en-US") + " to lead"
      : "";
    const status = document.createElement("strong");
    status.textContent = change;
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
    this.caption.replaceChildren(status, rival, share);
  }

  stop(reason: string) {
    if (this.ended) return;
    this.ended = true;
    window.clearTimeout(this.timer);
    this.resume?.();
    this.events.abort();
    this.stopButton.remove();
    this.select.hidden = true;
    void this.driver?.agentStop(reason).catch(() => {});
    if (!this.driver && this.finish.hidden) {
      location.assign("/?mode=agent");
    } else if (!this.driver) {
      this.restart.disabled = false;
      this.restart.textContent = "Return to Agent Mode";
      this.restart.onclick = () => location.assign("/?mode=agent");
      this.finish.querySelector<HTMLElement>("footer > :last-child")!.hidden = true;
    }
  }

  dispose() {
    this.events.abort();
    window.clearTimeout(this.timer);
    this.ended = true;
    this.resume?.();
    this.stopButton.remove();
  }
}
