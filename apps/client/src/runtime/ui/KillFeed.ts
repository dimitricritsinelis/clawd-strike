import type { WeaponId } from "../combat/CombatKit";

const KILL_DISPLAY_S = 3;
const KILL_FADE_S = 0.4;
const MAX_ENTRIES = 4;

function createEntry() {
  const el = document.createElement("div");
  el.className = "hud-elimination";
  return { el, timerS: 0 };
}

type KillEntry = ReturnType<typeof createEntry>;

export class KillFeed {
  private readonly root = document.createElement("div");
  private readonly entries: KillEntry[] = [];
  private readonly free: KillEntry[] = [];

  constructor(scoreRoot: HTMLElement) {
    // Position against the score without measuring the page on every kill.
    this.root.className = "hud-kill-feed";
    this.root.setAttribute("role", "log");
    this.root.setAttribute("aria-label", "Kill feed");
    scoreRoot.append(this.root);
  }

  prewarm(count = 1): void {
    while (this.free.length < Math.min(count, MAX_ENTRIES)) this.free.push(createEntry());
  }

  addKill(enemyName: string, isHeadshot: boolean, weapon: WeaponId): void {
    if (this.entries.length === MAX_ENTRIES) this.recycleOldest();
    const entry = this.free.pop() ?? createEntry();
    entry.el.dataset.weapon = weapon;
    entry.el.classList.toggle("precision", isHeadshot);
    entry.el.setAttribute("aria-label", `${isHeadshot ? "Headshot" : "Kill"}, ${enemyName}`);
    entry.el.textContent = enemyName;
    entry.timerS = KILL_DISPLAY_S;
    this.root.prepend(entry.el);
    this.entries.unshift(entry);
  }

  update(deltaSeconds: number): void {
    for (const entry of this.entries) {
      entry.timerS -= deltaSeconds;
      if (entry.timerS < KILL_FADE_S) {
        entry.el.style.opacity = String(Math.max(0, entry.timerS / KILL_FADE_S));
      }
    }
    while (this.entries.length && this.entries[this.entries.length - 1]!.timerS <= 0) this.recycleOldest();
  }

  private recycleOldest(): void {
    const entry = this.entries.pop()!;
    entry.el.remove();
    entry.el.style.opacity = "";
    this.free.push(entry);
  }

  clear(): void {
    while (this.entries.length) this.recycleOldest();
  }

  dispose(): void {
    this.clear();
    this.free.length = 0;
    this.root.remove();
  }
}
