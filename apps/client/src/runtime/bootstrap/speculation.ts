type BrowserHints = {
  connection?: { saveData?: boolean; effectiveType?: string };
  deviceMemory?: number;
};

/** A slow desktop connection benefits most from starting during name entry.
 * Keep explicit data saving and low-memory protection on all devices. */
export function shouldSpeculate(hints: BrowserHints = navigator as BrowserHints, { desktop = false } = {}): boolean {
  const { connection, deviceMemory } = hints;
  return !connection?.saveData
    && (deviceMemory === undefined || deviceMemory > 2)
    && (desktop || !["slow-2g", "2g", "3g"].includes(connection?.effectiveType ?? ""));
}
