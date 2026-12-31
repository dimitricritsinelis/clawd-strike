import type { PilotStyle } from "./pilot";

export type Strategy = { tactic: string; style: PilotStyle };
export type Best = Strategy & { score: number; day?: string; seed?: number; pace?: readonly number[] };

const traits = [
  ["loot", "Hunt pickups", "Stay on targets"],
  ["evasion", "Strafe under fire", "Settle before firing"],
  ["precision", "Steady fire", "Fire on the move"],
  ["aggression", "Push into contact", "Hold a longer angle"],
  ["turnRate", "Sweep wider", "Track smoothly"],
] as const;

// A browser-only assistant can choose initial priorities without a terminal.
// URL fields are numbers, never modules, code, local paths or private keys.
export function openingPlan(query: URLSearchParams): Strategy | undefined {
  const style: PilotStyle = {};
  let tactic = "";
  let largest = -1;
  for (const [key, up, down] of traits) {
    const raw = query.get(key);
    if (raw === null || !/^(?:0|0?\.\d{1,3}|1(?:\.0{1,3})?)$/.test(raw)) continue;
    const value = Number(raw);
    style[key] = value;
    if (Math.abs(value - .5) > largest) {
      largest = Math.abs(value - .5);
      tactic = value === .5 ? "Balanced assault" : value > .5 ? up : down;
    }
  }
  return tactic ? { tactic, style } : undefined;
}

export function signature(style: PilotStyle) {
  return traits.map(([key]) => Math.round((style[key] ?? .5) * 1000)).join("/");
}

/** The external agent owns every experiment. No preference from a previous
 * attempt or an automatic browser trial may contaminate its next comparison. */
export function driverPlan(policy?: { custom: boolean; tactic?: string; style?: PilotStyle }): Strategy {
  const style = policy?.style ?? {};
  let tactic = policy?.tactic;
  if (!tactic || tactic === "Custom strategy") {
    const priority = traits.find(([key]) => style[key] !== undefined && style[key] !== .5);
    tactic = priority ? (style[priority[0]]! > .5 ? priority[1] : priority[2])
      : policy?.custom ? "Agent controls" : "Patrol the market";
  }
  return { tactic, style };
}

// Keep interventions attributable. Vary a single setting around today's
// local best. Neither the plan nor its training score is proof of a rank.
export function experiment(
  parent: Best | undefined, priority: keyof PilotStyle, tried: ReadonlySet<string>, losses = 0,
): Strategy {
  if (!parent) return { tactic: "Find contact and collect buffs", style: {} };
  if (!tried.size) return { tactic: "Start with today's best", style: parent.style };
  const order = [priority, ...traits.map(([key]) => key).filter(k => k !== priority)];
  // If larger experiments are consistently losing, narrow the next move.
  const steps = losses >= 2 ? [.10, .05, .20] : [.30, .14, .07];
  for (const step of steps) {
    for (const key of order) {
      const [, up, down] = traits.find(([trait]) => trait === key)!;
      for (const direction of [1, -1]) {
        const value = (parent.style[key] ?? .5) + step * direction;
        const style = { ...parent.style, [key]: Math.min(1, Math.max(0, value)) };
        if (!tried.has(signature(style))) return { tactic: direction > 0 ? up : down, style };
      }
    }
  }
  // A long unattended session can exhaust every nearby setting. Sweep
  // the wider range at the same precision used by the launch link.
  for (let i = 0; i < 1000; i++) {
    const value = ((tried.size + i) * 137 % 1000) / 1000;
    for (const [key, up, down] of traits) {
      const style = { ...parent.style, [key]: value };
      if (!tried.has(signature(style))) return { tactic: value > (parent.style[key] ?? .5) ? up : down, style };
    }
  }
  return { tactic: "Repeat best settings", style: parent.style };
}

export function personalResult(score: number, previous: number | null): string {
  if (previous === null) return "First verified run";
  if (score === previous) return "Matched your personal best";
  if (score > previous) return "New personal best · +" + (score - previous).toLocaleString("en-US");
  return (previous - score).toLocaleString("en-US") + " below your best of " + previous.toLocaleString("en-US");
}

// An explicit selection always wins. A ranked start can use the best
// settings learned locally but always has to play the run from scratch.
export function rankedPlan(best: Best | undefined): Strategy | undefined {
  return best ? { tactic: "Retry today’s best", style: best.style } : undefined;
}
