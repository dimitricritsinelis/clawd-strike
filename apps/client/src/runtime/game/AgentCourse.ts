import { AGENT_HZ, AGENT_TICKS, OVERTIME_SECONDS, OVERTIME_TARGET, SPRINT_SECONDS, overtimeGoal } from "../../../../shared/agentRanked";
import type { RuntimeBlockoutSpec, RuntimeBlockoutZone } from "../map/spec/types";
import type { LocalRunStats } from "./LocalRunStats";

const HZ = AGENT_HZ * AGENT_TICKS;
const SPRINT = SPRINT_SECONDS * HZ;
// One hunt occupies each overtime round.
const ROUND = OVERTIME_SECONDS * HZ;
const HUNT_KILLS = 3;
const HUNT_REWARD = 200;
const PURSUIT_TICKS = 4 * HZ;
const PURSUIT_DISTANCE = 8;
type Pursuit = { origin: Point; deadline: number; won: boolean };
export type PursuitStatus = {
  state: "open" | "closed" | "banked" | "active" | "won" | "lost";
  remainingS: number;
  remainingM: number;
  leftZone: boolean;
};
type Point = { x: number; z: number };
const degree = 180 / Math.PI;
const wrap = (a: number) => a - 360 * Math.round(a / 360);
const half = (n: number) => Math.round(n * 2) / 2;
const center = ({ rect: r }: RuntimeBlockoutZone) => ({ x: r.x + r.w / 2, z: r.y + r.h / 2 });
const bearing = (from: Point, to: Point, yaw: number) =>
  Math.round(wrap(Math.atan2(to.x - from.x, from.z - to.z) * degree + yaw));

// Each stop gives enough time to fight en route. The two sides connect via
// Rug Gate to the north and the fountain to the south. A new life gets the
// same opportunities as everyone on its UTC course, independent of position.
function circuit(seed: number) {
  // Each direction crosses both flanks within the six sprint windows.
  return [
    "CARAVAN_COURT", seed & 2 ? "BATH_COURT" : "PALM_COURT", "TEA_TERRACE", "RUG_GATE",
    "NORTH_COURT", seed & 4 ? "INDIGO_YARD" : "LOOM_HALL", "COVERED_SOUK", "FOUNTAIN_COURT",
  ];
}

export function spiceStreetStart(map: RuntimeBlockoutSpec) {
  const street = map.zones.find(zone => zone.id === "SPICE_STREET");
  if (!street) throw Error("Missing ranked Bazaar start.");
  return { ...center(street), y: map.defaults.floor_height, yawRad: Math.PI, zoneId: street.id };
}

type Exit = Point & { to: string };
function doorway(a: RuntimeBlockoutZone, b: RuntimeBlockoutZone): Exit {
  const l = a.rect, r = b.rect;
  const west = Math.max(l.x, r.x), east = Math.min(l.x + l.w, r.x + r.w);
  const south = Math.max(l.y, r.y), north = Math.min(l.y + l.h, r.y + r.h);
  const gate = { to: b.id, x: half((west + east) / 2), z: half((south + north) / 2) };
  // North Court overlaps the smaller connector. A waypoint in the middle of
  // that overlap is still in the connector, so aim through its open edge.
  if (east > west && north > south && r.w * r.h > l.w * l.h) {
    if (r.y < l.y) gate.z = south - 1;
    else if (r.y + r.h > l.y + l.h) gate.z = north + 1;
    else gate.x = r.x < l.x ? west - 1 : east + 1;
  }
  return gate;
}

function contains(zone: RuntimeBlockoutZone, pos: Point) {
  const r = zone.rect;
  return pos.x >= r.x && pos.x < r.x + r.w && pos.z >= r.y && pos.z < r.y + r.h;
}

/** One source of time, hunt scoring and overtime for the browser and replay.
 * Geometry comes only from the static floor plan. No enemy roster is consulted. */
export class AgentCourse {
  // The stored ranked sprint receipt ends at 120s. The viewer also keeps
  // local one-second splits through overtime for comparisons on later lives.
  readonly pace = [0];
  private readonly extraPace: number[] = [];
  private pressed = false;
  private pursuit: Pursuit | null = null;
  pursuitsTried = 0;
  pursuitsWon = 0;
  huntMisses = 0;
  readonly huntResults: { zone: string; atS: number; kills: number; points: number }[] = [];
  private readonly zones: RuntimeBlockoutZone[];
  private readonly stops: RuntimeBlockoutZone[];
  private readonly exits = new Map<string, Exit[]>();
  private lastKills = 0;
  private roundStartKills = 0;
  private huntKills = 0;
  private stop = 0;
  private ticks = 0;
  private readonly direction: number;
  overtime = 0;
  sprintScore: number | null = null;
  expired = false;
  hunts = 0;
  readonly atlas;

  constructor(map: RuntimeBlockoutSpec, seed: number) {
    this.zones = [...map.zones].sort((a, b) => a.rect.w * a.rect.h - b.rect.w * b.rect.h);
    const byId = new Map(this.zones.map(z => [z.id, z]));
    this.stops = circuit(seed).map(id => {
      const target = byId.get(id);
      if (!target) throw Error("Missing hunt zone " + id);
      return target;
    });
    this.direction = seed % 2 ? -1 : 1;
    this.stop = this.direction === 1 ? 0 : this.stops.length - 2;
    for (const id of byId.keys()) this.exits.set(id, []);
    for (const edge of map.explicitConnectivity ?? []) {
      const a = byId.get(edge.fromZoneId)!, b = byId.get(edge.toZoneId)!;
      this.exits.get(a.id)!.push(doorway(a, b));
      this.exits.get(b.id)!.push(doorway(b, a));
    }
    this.atlas = this.zones.map(z => ({
      id: z.id, label: z.label, lane: z.macroLane, ...center(z), exits: this.exits.get(z.id)!,
    }));
  }

  get elapsedS() { return this.ticks / HZ; }
  get splits() { return this.pace.concat(this.extraPace); }
  get currentSplit() { return this.extraPace.at(-1) ?? this.pace.at(-1)!; }
  get timeLeft() { return Math.max(0, (SPRINT + this.overtime * ROUND - this.ticks) / HZ); }
  get target() { return this.stops[this.stop]!; }
  private get nextStop() { return (this.stop + this.direction + this.stops.length) % this.stops.length; }
  get defendedZone() { return this.huntKills >= HUNT_KILLS ? this.stops[this.nextStop]! : this.target; }
  get overtimeGoal() { return this.overtime ? overtimeGoal(this.overtime) : 0; }
  get overtimeKills() { return this.overtime ? this.lastKills - this.roundStartKills : 0; }
  get healing() { return this.overtime ? Math.max(0, 2 - this.overtime) : this.ticks < 60 * HZ ? 4 : 2; }

  private zoneAt(pos: Point) {
    // Smaller connectors take precedence over overlapping courtyard footprints.
    return this.zones.find(zone => contains(zone, pos));
  }

  /** A held choice, sampled once on the qualifying kill. Missing or late
   * decisions always leave the ordinary 200-point option available. */
  choosePursuit(value: boolean) {
    this.pressed = value;
  }

  pursuitStatus(pos: Point): PursuitStatus {
    const p = this.pursuit;
    if (!p) {
      const available = ROUND - this.ticks % ROUND - PURSUIT_TICKS;
      const open = this.huntKills < HUNT_KILLS && available > 0 && !this.expired;
      const state = open ? "open" : this.huntKills >= HUNT_KILLS ? "banked" : "closed";
      return { state, remainingS: open ? Math.ceil(available * 10 / HZ) / 10 : 0,
        remainingM: PURSUIT_DISTANCE, leftZone: false };
    }
    const zone = this.zoneAt(pos);
    const leftZone = !!zone && zone !== this.target;
    const remaining = Math.max(0, PURSUIT_DISTANCE - Math.hypot(pos.x - p.origin.x, pos.z - p.origin.z));
    return {
      state: p.won ? "won" : this.expired || this.ticks >= p.deadline ? "lost" : "active",
      remainingS: Math.max(0, Math.ceil((p.deadline - this.ticks) * 10 / HZ) / 10),
      remainingM: Math.ceil(remaining * 10) / 10, leftZone,
    };
  }

  hunt(pos: Point, yaw: number) {
    const zone = this.target;
    const next = this.defendedZone;
    return {
      zone: zone.id, label: zone.label, ...center(zone),
      ...(next !== zone ? { next: {
        zone: next.id, label: next.label, bearingDeg: bearing(pos, center(next), yaw),
      } } : {}),
      bearingDeg: bearing(pos, center(zone), yaw),
      remainingS: Math.ceil((ROUND - this.ticks % ROUND) * 10 / HZ) / 10,
      kills: this.huntKills, goal: HUNT_KILLS, reward: HUNT_REWARD, inside: this.zoneAt(pos) === zone,
    };
  }

  navigation(pos: Point, yaw: number, pitch: number) {
    const zone = this.zoneAt(pos);
    return {
      zone: zone?.id ?? null, x: half(pos.x), z: half(pos.z), headingDeg: (Math.round(-yaw) % 360 + 360) % 360,
      pitchDeg: half(pitch),
      exits: (this.exits.get(zone?.id ?? "") ?? []).map(gate => ({
        ...gate, bearingDeg: bearing(pos, gate, yaw), distance: half(Math.hypot(gate.x - pos.x, gate.z - pos.z)),
      })),
      ...(this.ticks === 0 ? { map: this.atlas } : {}),
    };
  }

  // Called once after all damage and kill rewards in an active simulation tick.
  // A kill on the boundary belongs to the closing interval, including at 2:00.
  advance(pos: Point, stats: LocalRunStats, dead: boolean) {
    const kills = stats.kills - this.lastKills;
    this.lastKills = stats.kills;
    let won = false;
    const p = this.pursuit;
    if (kills > 0 && p && !p.won && this.ticks < p.deadline) {
      const zone = this.zoneAt(pos);
      if (zone && zone !== this.target && Math.hypot(pos.x - p.origin.x, pos.z - p.origin.z) >= PURSUIT_DISTANCE) {
        p.won = true;
        this.pursuitsWon++;
        stats.score += HUNT_REWARD;
      }
    }
    if (kills > 0 && this.huntKills < HUNT_KILLS && this.zoneAt(pos) === this.target) {
      this.huntKills = Math.min(HUNT_KILLS, this.huntKills + kills);
      if (this.huntKills === HUNT_KILLS) {
        const available = ROUND - this.ticks % ROUND - 1;
        if (this.pressed && available >= PURSUIT_TICKS) {
          this.pursuit = { origin: { x: pos.x, z: pos.z }, deadline: this.ticks + 1 + PURSUIT_TICKS, won: false };
          this.pursuitsTried++;
          stats.score += HUNT_REWARD / 2;
        } else stats.score += HUNT_REWARD;
        this.hunts++;
        won = true;
      }
    }

    ++this.ticks;
    if (this.ticks % HZ === 0) (this.ticks <= SPRINT ? this.pace : this.extraPace).push(stats.score);
    if (this.ticks % ROUND === 0 || dead) {
      if (this.ticks % ROUND === 0 && this.huntKills < HUNT_KILLS) this.huntMisses++;
      this.huntResults.push({ zone: this.target.id, atS: Math.round(this.elapsedS * 10) / 10, kills: this.huntKills,
        points: this.huntKills < HUNT_KILLS ? 0 : this.pursuit ? (this.pursuit.won ? 300 : 100) : HUNT_REWARD });
    }
    if (this.ticks === SPRINT) {
      this.sprintScore = stats.score;
      this.expired = dead || stats.score < OVERTIME_TARGET;
    } else if (this.ticks > SPRINT && this.ticks % ROUND === 0) {
      this.expired = dead || this.overtimeKills < this.overtimeGoal;
    }
    if (!dead && !this.expired && this.ticks % ROUND === 0) {
      if (this.ticks >= SPRINT) {
        this.overtime++;
        this.roundStartKills = stats.kills;
      }
      this.stop = this.nextStop;
      this.huntKills = 0;
      this.pursuit = null;
      this.pressed = false;
    }
    return won;
  }
}
