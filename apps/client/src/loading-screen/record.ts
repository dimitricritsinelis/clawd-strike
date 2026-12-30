import type { AgentEntry } from "../../../shared/agentRanked";
import type { GameplayProfileId } from "../../../shared/gameplayProfile";
import { formatSharedChampionScore, type SharedChampionSnapshot } from "../../../shared/highScore";

const BOARD_NAMES: Record<GameplayProfileId, string> = {
  "desktop-human": "Desktop",
  "mobile-human": "Mobile",
  "desktop-agent": "Agent",
};

export function createLobbyRecord() {
  const root = document.querySelector<HTMLElement>("#lobby-record")!;
  const pair = root.querySelector<HTMLElement>(".record-pair")!;
  const board = root.querySelector<HTMLElement>("#record-board")!;
  const name = root.querySelector<HTMLElement>(".record-name")!;
  const score = root.querySelector<HTMLElement>(".record-score")!;
  const status = root.querySelector<HTMLElement>(".record-status")!;
  const target = document.querySelector<HTMLElement>("#record-target")!;

  function clear() {
    pair.hidden = true;
    board.textContent = name.textContent = score.textContent = target.textContent = status.textContent = "";
  }

  function show(label: string, champion: { holderName: string; score: number } | null, state: string) {
    if (!champion && state !== "ready") {
      clear();
      status.textContent = state === "unavailable" ? "Record unavailable" : "Loading record…";
      return;
    }

    status.textContent = "";
    board.textContent = label;
    // The unclaimed display is local to the menu. The shared board stays empty.
    const holder = champion?.holderName ?? "Unclaimed";
    name.textContent = holder;
    score.textContent = formatSharedChampionScore(champion?.score ?? 0);
    pair.classList.toggle("unclaimed", !champion);
    // Size from the strings only. Never measure layout during scene preparation.
    pair.classList.toggle("wide", holder.length > 9);
    const ems = Array.from(holder, letter =>
      /[WM]/.test(letter) ? 1.1 : /[a-lno-vxyz0-9]/.test(letter) ? .67 : .95);
    pair.style.setProperty("--letters", String(ems.reduce((sum, width) => sum + width, 0)));
    pair.style.setProperty("--digits", String(score.textContent.length));
    target.textContent = champion
      ? `Score ${formatSharedChampionScore(champion.score + 1)} or more to take the lead.`
      : "";
    pair.hidden = false;
  }

  function update(profile: GameplayProfileId, snapshot: SharedChampionSnapshot) {
    const title = profile === "desktop-agent" ? "Practice archive" : BOARD_NAMES[profile] + " champion";
    show(title, snapshot.champion, snapshot.status);
  }

  function daily(leader: AgentEntry | null, state: "loading" | "ready" | "unavailable") {
    show("Daily Agent leader", leader && { holderName: leader.name, score: leader.score }, state);
  }

  return { update, daily, clear };
}
