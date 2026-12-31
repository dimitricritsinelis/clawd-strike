export const PLAY_ORIGIN = "https://play.clawdstrike.workers.dev";

// A browser or proxy can combine repeated headers. Any opt-out wins.
export function privacyOptOut(value: string | undefined | null): boolean {
  return value?.split(",").some(part => ["1", "yes"].includes(part.trim().toLowerCase())) ?? false;
}

// Only these coarse, independent buckets may be written to the performance log.
export const LAUNCH_TIMES = ["<1s", "1-3s", "3-5s", "5-10s", "10-20s", "20-40s", "40s+"] as const;
export const FRAME_RATES = ["<20", "20-29", "30-44", "45-54", "55-89", "90+"] as const;
export const PLAY_FAILURES = ["webgl", "first-draw", "context-lost", "timeout", "startup", "loop-stopped"] as const;
export const DEVICES = ["desktop", "mobile"] as const;
export const FRAME_TIMES = ["<=17", "18-25", "26-34", "35-50", "51-100", "101+", "short"] as const;
export const STALL_COUNTS = ["0", "1-2", "3-5", "6+", "short"] as const;
export const RENDER_SCALE = ["below1x", "1x", "above1x", "unknown"] as const;

type Ready = ["ready", typeof LAUNCH_TIMES[number], typeof LAUNCH_TIMES[number], typeof FRAME_RATES[number] | "short"];
export type Device = typeof DEVICES[number];

export type PlayReport =
  | Ready
  | [...Ready, Device, typeof FRAME_TIMES[number], typeof FRAME_TIMES[number], typeof STALL_COUNTS[number], typeof RENDER_SCALE[number]]
  | ["failed", typeof PLAY_FAILURES[number]]
  | ["failed", typeof PLAY_FAILURES[number], Device];
