import { element } from "./menuElements";

const PROGRESS_EVENT = "clawd:agent-progress";

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

/** Optional spectator caption. Nothing here feeds gameplay, records or observations. */
export class AgentProgressHud {
  private readonly root = element("div", "combat-hud hud-agent-progress");
  private readonly run = element("strong");
  private readonly uses = element("span");
  private readonly best = element("span");
  private readonly tactic = element("div");
  private readonly coach = element("button");
  private readonly status = element("span", "agent-coach-tip");

  constructor(mountEl: HTMLElement) {
    this.root.hidden = true;
    this.root.dataset.testid = "agent-progress";
    const details = element("div", "agent-progress-details");
    details.append(this.run, this.uses, this.best);
    const caption = element("div");
    this.tactic.setAttribute("role", "status");
    caption.append(details, this.tactic);
    this.coach.type = "button";
    this.coach.dataset.testid = "coach-next";
    this.coach.setAttribute("aria-label", "Coach next run");
    this.coach.title = "Finish this run, then give your agent feedback in chat.";
    this.coach.onclick = () => this.setCoaching(this.coach.ariaPressed !== "true");
    this.status.setAttribute("role", "status");
    this.root.append(caption, this.coach, this.status);
    mountEl.append(this.root);
  }

  private setCoaching(enabled: boolean): void {
    this.coach.ariaPressed = String(enabled);
    this.coach.textContent = enabled ? "Coaching queued" : "Coach next run";
    this.status.textContent = enabled ? this.coach.title : "";
  }

  private readonly onProgress = (event: Event): void => {
    const data: unknown = event instanceof CustomEvent ? event.detail : null;
    if (!data || typeof data !== "object") return;
    const { attempt, role, tactic, uses, best, label: source, world, ranked } = data as Record<string, unknown>;
    if (!isCount(attempt) || !attempt || typeof tactic !== "string"
      || (role !== "trial" && role !== "champion" && role !== "baseline")
      || (uses != null && !isCount(uses)) || (best != null && !isCount(best))) return;
    const label = tactic.slice(0, 80).replace(/\s+/g, " ").trim();
    if (!label) return;

    this.run.textContent = `Run ${attempt} · ${role === "trial" ? "Trial" : role === "champion" ? "Saved" : "Baseline"}`;
    if (typeof source === "string") this.run.textContent = source.slice(0, 15) + " · Run " + attempt;
    this.uses.textContent = uses == null ? "" : `${uses} ${uses === 1 ? "use" : "uses"}`;
    this.best.textContent = best == null ? "" : `Best ${best.toLocaleString("en-US")}`;
    if (typeof ranked === "boolean") {
      this.uses.textContent = ranked ? isCount(best) ? "PB " + best.toLocaleString("en-US") : "Ranked" : "Practice";
      this.best.textContent = isCount(world) ? "World " + world.toLocaleString("en-US") : "";
    }
    // Do not re-announce the tactic on every counter update.
    if (this.tactic.textContent !== label) this.tactic.textContent = label;
    this.root.dataset.role = role;
    this.root.hidden = false;
  };

  start(): void {
    this.setCoaching(false);
    window.addEventListener(PROGRESS_EVENT, this.onProgress);
  }

  stop(): void {
    // The SDK reads the toggle after death. Only the next life clears it.
    this.root.hidden = true;
    window.removeEventListener(PROGRESS_EVENT, this.onProgress);
  }

  dispose(): void {
    this.stop();
    this.root.remove();
  }
}
