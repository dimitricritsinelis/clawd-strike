import type { AgentEntry } from "../../../shared/agentRanked";
import { formatSharedChampionScore } from "../../../shared/highScore";

const VISIBLE = 4;

export function createAgentBoard() {
  const root = document.querySelector<HTMLElement>("#agent-board")!;
  const table = root.querySelector("table")!;
  const leader = table.querySelector<HTMLTableSectionElement>("#agent-leader")!;
  const list = table.querySelector<HTMLTableSectionElement>("#agent-standings")!;
  const crown = document.querySelector(".record-crown")!;
  const status = root.querySelector<HTMLElement>("#agent-board-status")!;
  const controls = root.querySelector<HTMLElement>(".rank-controls")!;
  const previous = controls.querySelector<HTMLButtonElement>("button:first-child")!;
  const next = controls.querySelector<HTMLButtonElement>("button:last-child")!;
  const range = controls.querySelector<HTMLElement>("#agent-range")!;
  const events = new AbortController();
  const options = { signal: events.signal };

  // The crowned row lives outside the scrollport. Offset zero starts at rank 2.
  function offset() {
    const height = list.rows[0]?.offsetHeight;
    return height ? Math.max(0, Math.min(list.rows.length - VISIBLE, Math.round(list.scrollTop / height))) : 0;
  }

  function updateRange() {
    if (controls.hidden) return;
    const first = offset();
    const last = first + VISIBLE;
    previous.disabled = first === 0;
    next.disabled = last >= list.rows.length;
    const label = `${first + 2}–${last + 1} of ${list.rows.length + 1}`;
    if (range.textContent !== label) range.textContent = label;
  }

  function move(delta: number) {
    if (controls.hidden) return;
    list.scrollTo({ top: (offset() + delta) * list.rows[0]!.offsetHeight });
  }

  previous.addEventListener("click", () => move(-1), options);
  next.addEventListener("click", () => move(1), options);
  list.addEventListener("scroll", updateRange, options);
  // Wheel input over the fixed rows should also move the standings.
  table.addEventListener("wheel", event => {
    if (controls.hidden || list.contains(event.target as Node) || event.ctrlKey || !event.deltaY) return;
    event.preventDefault();
    const unit = event.deltaMode === WheelEvent.DOM_DELTA_PIXEL ? 1 : list.rows[0]!.offsetHeight;
    list.scrollBy({ top: event.deltaY * unit, behavior: "instant" });
  }, { ...options, passive: false });
  list.addEventListener("keydown", event => {
    const jumps: Record<string, number> = {
      ArrowUp: -1, ArrowDown: 1, PageUp: -VISIBLE, PageDown: VISIBLE,
      Home: -list.rows.length, End: list.rows.length,
    };
    if (!Object.hasOwn(jumps, event.key)) return;
    event.preventDefault();
    move(jumps[event.key]!);
  }, options);

  function show(entries: AgentEntry[], message = "No ranked runs yet") {
    leader.replaceChildren();
    list.replaceChildren();
    entries.slice(0, 10).forEach(({ name, model, score }, index) => {
      const row = (index === 0 ? leader : list).insertRow();
      const rank = row.insertCell();
      if (index === 0) {
        rank.setAttribute("aria-label", "1");
        rank.append(crown.cloneNode(true));
      } else rank.textContent = String(index + 1);
      for (const value of [name, model || "Unknown", formatSharedChampionScore(score)]) {
        const cell = row.insertCell();
        cell.textContent = cell.title = value;
      }
    });
    status.textContent = entries.length ? "" : message;
    table.hidden = !entries.length;
    controls.hidden = list.rows.length <= VISIBLE;
    list.tabIndex = controls.hidden ? -1 : 0;
    list.scrollTo({ top: 0, behavior: "instant" });
    updateRange();
  }

  return { show, dispose: () => events.abort() };
}
