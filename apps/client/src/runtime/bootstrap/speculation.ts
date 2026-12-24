type BrowserHints = {
  connection?: { saveData?: boolean; effectiveType?: string };
  deviceMemory?: number;
};

/** Respect explicit data saving and avoid speculative GPU/asset work on
 * constrained devices. Browsers without hints use the normal warmup path. */
export function shouldSpeculate(hints: BrowserHints = navigator as BrowserHints): boolean {
  const { connection, deviceMemory } = hints;
  return !connection?.saveData
    && (deviceMemory === undefined || deviceMemory > 2)
    && !["slow-2g", "2g", "3g"].includes(connection?.effectiveType ?? "");
}
