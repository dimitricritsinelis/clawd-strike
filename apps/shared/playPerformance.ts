export const PLAY_ORIGIN = "https://play.clawdstrike.workers.dev";

// Only these coarse, independent buckets may be written to the performance log.
export const LAUNCH_TIMES = ["<1s", "1-3s", "3-5s", "5-10s", "10-20s", "20-40s", "40s+"] as const;
export const FRAME_RATES = ["<20", "20-29", "30-44", "45-54", "55-89", "90+"] as const;
export const PLAY_FAILURES = ["webgl", "first-draw", "context-lost", "timeout", "startup"] as const;

export type PlayReport =
  | ["ready", typeof LAUNCH_TIMES[number], typeof LAUNCH_TIMES[number], typeof FRAME_RATES[number] | "short"]
  | ["failed", typeof PLAY_FAILURES[number]];
