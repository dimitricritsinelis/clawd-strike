import type { AgentCourse } from "../game/AgentCourse";
import type { BuffType } from "./BuffTypes";

/** Only the seeded course uses these windows. Local practice keeps its profile. */
export const AGENT_BUFF_SECONDS: Readonly<Record<BuffType, number>> = {
  speed_boost: 5,
  rapid_fire: 5,
  unlimited_ammo: 5,
  health_boost: 4,
  vampire: 4,
  one_tap: 3,
  god_mode: 3,
  chain_lightning: 5,
  explosive_rounds: 5,
  bullet_time: 3,
  aimbot: 0,
  berserker: 6,
};

export const AGENT_DEFENSE = ["health_boost", "god_mode", "vampire", "bullet_time"] as const satisfies readonly BuffType[];
export function agentDefense(type: BuffType) {
  return AGENT_DEFENSE.some(candidate => candidate === type);
}

/** Berserker rewards combining weapon and movement powers, never banking protection or pierce. */
export function agentFixedWindow(type: BuffType) {
  return type === "one_tap" || type === "berserker" || agentDefense(type);
}

export const CACHE_LIFETIME_S = 8;
export const CACHE_CHOICES = { shootS: 3, walkS: 6 } as const;
export type CacheOffer = { zone: string; label: string; remainingS: number } & typeof CACHE_CHOICES;
export type CacheOutcome = {
  zone: string;
  label: string;
  atS: number;
  choice: "shoot" | "walk" | "expired";
  durationS: number;
};

// All six hunt variants have a side route on the existing flat Bazaar floor.
// At the terrace, descend into Caravan Court and turn east instead of west.
const CACHE_ROOMS: Record<string, string> = {
  BATH_COURT: "GARDEN_ARCH",
  PALM_COURT: "GARDEN_ARCH",
  INDIGO_YARD: "INDIGO_GATE",
  LOOM_HALL: "DRYING_HALL",
  NORTH_COURT: "LINK_NORTH_EAST",
  TEA_TERRACE: "LINK_WEST_MID",
};

export function cacheSite(course: AgentCourse, seed: number) {
  if (course.elapsedS !== 25 && course.elapsedS !== 85) return null;
  const zone = CACHE_ROOMS[course.target.id];
  const room = course.atlas.find(entry => entry.id === zone);
  if (!room) throw Error("Missing cache route for " + course.target.id);
  // Course bits independent of circuit direction and regular drop streams.
  const variant = seed >>> (course.elapsedS === 25 ? 3 : 5);
  return {
    zone: room.id, label: room.label,
    x: room.x + (variant & 1 ? 1 : -1), y: 0, z: room.z + (variant & 2 ? .75 : -.75),
  };
}
