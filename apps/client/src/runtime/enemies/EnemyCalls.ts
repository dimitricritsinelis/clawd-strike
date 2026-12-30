import { createShotEnclosureSampler, type EnemyAk47ShotOptions, type WeaponAudio } from "../audio/WeaponAudio";
import { squadVoice, type SquadCue } from "../audio/squadTakes";
import type { RuntimeBlockoutSpec } from "../map/spec/types";
import { canSearchStalls, contactLandmark } from "./CalloutLocations";
import type { EnemyController, EnemyTarget } from "./EnemyController";

type MovementCall = "flank" | "push" | "search";
export type EnemyCallKind = MovementCall | "contact" | "fire" | "reload" | "lost" | "down" | "pressure";

type Signals = {
  sight: boolean;
  firing: boolean;
  hit: boolean;
  reloading: boolean;
  movement: MovementCall | null;
};

type Speaker = {
  lastSeenS: number | null;
  lastShotS: number;
  reloading: boolean;
  movement: MovementCall | null;
  nextCallS: number;
};

// An urgent warning can beat a closer patrol call, but prefer a nearby,
// unobstructed speaker when several raiders react on the same frame.
const PRIORITY_M: Record<EnemyCallKind, number> = {
  contact: 20, down: 15, reload: 13, pressure: 12, flank: 10, lost: 9, push: 6, fire: 4, search: 0,
};

const CALL_RANGE_M = 24;
type Raider = Pick<EnemyController, "id" | "isDead" | "getPosition" | "getMag" | "isReloading" | "getYaw" | "hasDirectSight">;
type Spatial = (source: Raider) => EnemyAk47ShotOptions;
type Reply = { from: Raider; partner: Raider; at: number; cue: SquadCue };

function distance(a: Raider, b: Raider): number {
  const p = a.getPosition(), q = b.getPosition();
  return Math.hypot(p.x - q.x, p.z - q.z);
}

// A second generic sighting is useful from a different angle. Two men
// looking down the same lane don't need to announce the same contact.
function crossfire(a: Raider, b: Raider, player: EnemyTarget): boolean {
  const p = a.getPosition(), q = b.getPosition(), t = player.position;
  const ax = p.x - t.x, az = p.z - t.z, bx = q.x - t.x, bz = q.z - t.z;
  return ax * bx + az * bz < .92 * Math.hypot(ax, az) * Math.hypot(bx, bz);
}

// Only split left/right when the pair is facing the same way with the
// answering raider on the caller's right. Never steer a bot to fit a line.
function onRight(from: Raider, partner: Raider): boolean {
  const p = from.getPosition(), q = partner.getPosition(), yaw = from.getYaw();
  return Math.cos(partner.getYaw() - yaw) > .7 &&
    (q.x - p.x) * Math.cos(yaw) - (q.z - p.z) * Math.sin(yaw) > .65;
}

export class EnemyCalls {
  private readonly speakers = new Map<string, Speaker>();
  private readonly nextKindS = new Map<EnemyCallKind, number>();
  private nextCallS = 0;
  private nextExchangeS = 0;
  private lastContact: SquadCue | null = null;
  private lastExchange: EnemyCallKind | null = null;
  private enclosure: ReturnType<typeof createShotEnclosureSampler> | null = null;
  private reply: Reply | null = null;
  private candidate: { kind: EnemyCallKind; options: EnemyAk47ShotOptions; score: number } | null = null;

  retire(id: string): void {
    this.speakers.delete(id);
    if (this.reply?.from.id === id || this.reply?.partner.id === id) this.reply = null;
    if (this.candidate?.options.sourceId === id) this.candidate = null;
  }

  private speaker(id: string): Speaker {
    let speaker = this.speakers.get(id);
    if (!speaker) {
      speaker = { lastSeenS: null, lastShotS: -Infinity, reloading: false, movement: null, nextCallS: 0 };
      this.speakers.set(id, speaker);
    }
    return speaker;
  }

  // Observe edges even while out of earshot or on cooldown. Walking closer
  // must never replay an old sighting or the start of a magazine change.
  observe(id: string, now: number, signals: Signals): EnemyCallKind | null {
    const speaker = this.speaker(id);
    const contact = signals.sight && speaker.lastSeenS === null;
    // A brief peek behind a pillar should not produce a lost/reacquired pair.
    const lost = !signals.sight && speaker.lastSeenS !== null && now - speaker.lastSeenS >= .65;
    const openingFire = signals.firing && now - speaker.lastShotS >= 1.8;
    const reload = signals.reloading && !speaker.reloading;
    const movement = speaker.movement !== signals.movement ? signals.movement : null;
    if (signals.sight) speaker.lastSeenS = now;
    else if (lost) speaker.lastSeenS = null;
    if (signals.firing) speaker.lastShotS = now;
    speaker.reloading = signals.reloading;
    speaker.movement = signals.movement;

    if (reload) return "reload";
    if (contact) return "contact";
    if (signals.hit) return "pressure";
    if (signals.reloading) return null;
    if (lost) return "lost";
    if (openingFire) return "fire";
    return movement;
  }

  canSpeak(kind: EnemyCallKind, id: string, now: number, distanceM: number): boolean {
    return distanceM < CALL_RANGE_M && now >= this.nextCallS
      && now >= (this.nextKindS.get(kind) ?? 0) && now >= this.speaker(id).nextCallS;
  }

  consider(kind: EnemyCallKind, options: EnemyAk47ShotOptions): void {
    if (options.occluded && options.distanceM > 14) return;
    const score = PRIORITY_M[kind] - options.distanceM - (options.occluded ? 8 : 0);
    if (!this.candidate || score > this.candidate.score) this.candidate = { kind, options, score };
  }

  take(now: number) {
    const winner = this.candidate;
    if (!winner) return null;
    this.candidate = null;
    this.nextCallS = now + 3;
    // Successive arrivals at the same doorway should not shout "Contact!"
    // in turn just because a different raider has the floor.
    this.nextKindS.set(winner.kind, now + 10);
    this.speaker(winner.options.sourceId).nextCallS = now + 10;
    return winner;
  }

  private listener(from: Raider, cue: SquadCue, now: number, raiders: readonly Raider[], spatial: Spatial) {
    const voice = squadVoice(from.id);
    let partner: Raider | undefined;
    let nearest = cue === "search" || cue === "push" || cue === "flank" ? 5 : 10;
    for (const other of raiders) {
      if (other.isDead() || other.isReloading() || squadVoice(other.id) === voice
        || now < this.speaker(other.id).nextCallS) continue;
      if (cue === "search" && (other.hasDirectSight() || now - this.speaker(other.id).lastShotS < 1)) continue;
      if ((cue === "contact" || cue === "lost" || cue === "down") && !other.hasDirectSight()) continue;
      const gap = distance(from, other);
      if (gap >= nearest) continue;
      const target = spatial(other);
      if (target.occluded || target.distanceM >= CALL_RANGE_M) continue;
      nearest = gap;
      partner = other;
    }
    return partner;
  }

  // Replies use simulation time. Resolve the speaker's position again on
  // delivery so death, a new obstruction or a separated pair can cancel it.
  dispatch(now: number, audio: Pick<WeaponAudio, "playEnemyCall">, raiders: readonly Raider[], player: EnemyTarget,
    running: boolean, map: RuntimeBlockoutSpec | null, spatial: Spatial): void {
    const winner = this.take(now);
    if (player.health <= 0) {
      this.reply = null;
      return;
    }
    if (!winner && !this.reply) return;
    if (map) this.enclosure ??= createShotEnclosureSampler(map);
    if (this.reply && now >= this.reply.at) {
      const { from, partner, at, cue } = this.reply;
      this.reply = null;
      if (now - at > .25 || from.isDead() || partner.isDead() || partner.isReloading()
        || ((cue === "eyesOn" || cue === "fire") && !partner.hasDirectSight())
        || distance(from, partner) > 12 || (cue === "rightMine" && !onRight(from, partner))) return;
      if (cue === "always" && (partner.hasDirectSight() || from.hasDirectSight())) return;
      const options = spatial(partner);
      const pos = partner.getPosition();
      options.enclosure = this.enclosure?.(pos.x, pos.z) ?? 0;
      if (options.distanceM >= CALL_RANGE_M || options.occluded) return;
      // A partner who acquired the player during a landmark call can
      // confirm the sighting. Decide at delivery, after rechecking cover.
      const response = audio.playEnemyCall(cue === "whichSide" && partner.hasDirectSight() ? "eyesOn" : cue, options);
      // The longer empty-magazine exchanges can outlast the three-second
      // gap. Don't let a third speaker talk over the end of the reply.
      if (response) this.nextCallS = Math.max(this.nextCallS, now + response.duration);
      this.speaker(partner.id).nextCallS = now + 10;
      return;
    }
    if (!winner) return;
    const { kind, options } = winner;
    const from = raiders.find(r => r.id === options.sourceId);
    if (!from || from.isDead()) return;
    const pos = from.getPosition();
    let cue: SquadCue = kind;
    const voice = squadVoice(from.id);
    if (kind === "contact" && from.hasDirectSight()) {
      const detail = contactLandmark(map, pos, player.position) ?? (running ? "running" : kind);
      cue = detail === this.lastContact ? kind : detail;
      this.lastContact = cue;
    } else if (kind === "search" && canSearchStalls(map, pos)) cue = "stalls";
    else if (kind === "reload" && from.getMag() === 0 && voice === "G") cue = "dry";

    // Prefer a single voice. At most once per ten seconds allow a nearby
    // teammate with the other voice to answer inside the three-second gap.
    const canPair = cue === "fountain" || cue === "gate" || cue === "contact" || kind === "reload" ||
      cue === "lost" || cue === "down" || cue === "pressure" ||
      (voice === "A" && (cue === "search" || cue === "push" || cue === "flank"));
    // Keep check-ins close and out of a firefight. Don't repeat a scripted
    // exchange when the same situation comes up again.
    const quiet = cue === "search" || cue === "push" || cue === "flank";
    const canAnswer = canPair && !options.occluded && now >= this.nextExchangeS && this.lastExchange !== kind
      && (!quiet || (!from.hasDirectSight() && now - this.speaker(from.id).lastShotS > 1));
    const partner = canAnswer ? this.listener(from, cue, now, raiders, spatial) : undefined;
    let answer: SquadCue | undefined;
    if (partner) {
      if (kind === "reload" || (cue === "pressure" && voice === "G")) answer = "covering";
      else if (cue === "lost") answer = "eyesOn";
      else if (cue === "down" && partner.hasDirectSight()) answer = "fire";
      else if (cue === "fountain" || cue === "gate") answer = "whichSide";
      else if (voice === "A") {
        if (cue === "search") { cue = "stillWithMe"; answer = "always"; }
        if (cue === "push" && !from.hasDirectSight()) { cue = "sayWhen"; answer = "now"; }
        if (cue === "flank" && onRight(from, partner)) { cue = "takeLeft"; answer = "rightMine"; }
      }
    }
    options.enclosure = this.enclosure?.(pos.x, pos.z) ?? 0;
    const take = audio.playEnemyCall(cue, options);
    if (take) this.lastExchange = null;
    if (!take || !partner) return;
    if (cue === "contact" && take.variant === 0 && crossfire(from, partner, player)) answer = "eyesOn";
    if (kind === "pressure" && voice === "A") answer = take.variant === 1 ? "notForLong" : "getDown";
    if (!answer) return;
    this.lastExchange = kind;
    // Tactical replies come straight back. A nearby check-in leaves a
    // beat, and answering from across the street takes a little longer.
    const pause = (quiet ? .046 : kind === "pressure" ? .006 : .024)
      + Math.max(0, distance(from, partner) - 2) * .019;
    this.reply = { from, partner, cue: answer, at: now + take.duration + pause };
    this.nextExchangeS = now + 10;
  }
}
