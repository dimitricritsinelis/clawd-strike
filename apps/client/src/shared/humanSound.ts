// The Human runtime can be prepared before the player touches the lobby
// speaker. Read the latest choice at handoff, even if storage is disabled.
const KEY = "clawd-strike:human-muted";
let choice: boolean | undefined;

export function humanMuted(defaultMuted: boolean, forced: boolean): boolean {
  if (choice !== undefined) return choice;
  if (forced || defaultMuted) return defaultMuted;
  try {
    return sessionStorage.getItem(KEY) === "1";
  } catch {
    return defaultMuted;
  }
}

export function setHumanMuted(muted: boolean): void {
  choice = muted;
  // Never opt a later automated run into sound.
  try {
    if (muted) sessionStorage.setItem(KEY, "1");
    else sessionStorage.removeItem(KEY);
  } catch { /* The in-page choice still applies. */ }
}
