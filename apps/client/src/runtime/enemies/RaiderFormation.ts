import type { EnemyController, EnemyDirective } from "./EnemyController";
import type { WorldColliders, WorldColliderEntry } from "../sim/collision/WorldColliders";
import { intersectsAabb } from "../sim/collision/Aabb";
import { createLineOfSightScratch, hasLineOfSight } from "./enemyLineOfSight";
import { ENEMY_EYE_HEIGHT_M, ENEMY_HALF_WIDTH_M, ENEMY_HEIGHT_M } from "./enemyDimensions";
import { hashString32 } from "../utils/Rng";

type Order = { controller: EnemyController; directive: EnemyDirective };
type Point = { x: number; y: number; z: number };
type Contact = { x: number; z: number; distance: number; passing: boolean; receding: number };

export type Steering = {
  x: number;
  z: number;
  pace: number;
  contacts: Contact[];
};

function member(id: string) {
  return {
    id, side: hashString32(id) % 2 ? 1 : -1,
    pos: { x: 0, y: 0, z: 0 }, vx: 0, vz: 0,
    dx: 0, dz: 0, remaining: 0, leader: "", priorLeader: "",
    door: null as EnemyDirective["movePoint"], doorDistance: 0,
    steer: { x: 0, z: 0, pace: 1, contacts: [] as Contact[] },
  };
}
type Member = ReturnType<typeof member>;

// Work from one snapshot before anyone moves. Grouping never reads a player
// position, replaces a waypoint or changes the aim/fire order.
export class RaiderFormation {
  private readonly members = new Map<string, Member>();
  private readonly sight = createLineOfSightScratch();
  private readonly obstacles: WorldColliderEntry[] = [];
  private previousStepS = 0;

  reset(): void {
    this.members.clear();
    this.previousStepS = 0;
  }

  retire(id: string): void {
    this.members.delete(id);
    for (const member of this.members.values()) {
      if (member.leader === id) member.leader = "";
    }
  }

  plan(orders: readonly Order[], world: WorldColliders, dt: number, spacing: number): void {
    if (dt <= 0) return;
    const elapsed = this.previousStepS || dt;
    this.previousStepS = dt;
    const live = orders.map(({ controller, directive }) => {
      let m = this.members.get(controller.id);
      if (!m) {
        m = member(controller.id);
        this.members.set(m.id, m);
      } else {
        const current = controller.getPosition();
        m.vx = (current.x - m.pos.x) / elapsed;
        m.vz = (current.z - m.pos.z) / elapsed;
      }
      Object.assign(m.pos, controller.getPosition());
      m.steer.contacts.length = 0;
      m.steer.pace = 1;
      m.door = null;
      m.priorLeader = m.leader;
      m.leader = "";
      m.dx = m.dz = m.remaining = 0;
      const { movePoint, state } = directive;
      if (movePoint && !directive.hasDirectSight && !controller.isReloading()
        && (state === "ROTATE" || state === "INVESTIGATE" || state === "PRESSURE")) {
        const dx = movePoint.x - m.pos.x, dz = movePoint.z - m.pos.z;
        const length = Math.hypot(dx, dz);
        if (directive.approachingDoor && length < spacing * 3) {
          m.door = movePoint;
          m.doorDistance = length;
        }
        if (length > 1.2) {
          m.dx = dx / length;
          m.dz = dz / length;
          m.remaining = length;
        }
      }
      return m;
    });

    // A nearby pair may be on opposite sides of masonry or at different
    // elevations. Never coordinate through either, even though the HUD can.
    const neighbors = live.map(() => [] as Member[]);
    for (let i = 0; i < live.length; i++) {
      const a = live[i]!;
      for (let j = 0; j < i; j++) {
        const b = live[j]!;
        const dx = b.pos.x - a.pos.x, dz = b.pos.z - a.pos.z;
        const distance = Math.hypot(dx, dz);
        const linked = a.priorLeader && a.priorLeader === b.priorLeader;
        if (distance > spacing * (linked ? 2.65 : 2.05) || distance < .001
          || Math.abs(a.pos.y - b.pos.y) > .45
          || !hasLineOfSight(a.pos, .55, b.pos, .55, world, [], this.sight)) continue;

        // Different paths can converge at the same threshold. Stagger by
        // distance to the door even as shoulder steering fades out. Keep
        // walking so a stalled lead can never reserve a doorway indefinitely.
        if (a.door && b.door && a.door.x === b.door.x && a.door.z === b.door.z) {
          const gap = a.doorDistance - b.doorDistance;
          const trail = gap > 0 || (gap === 0 && a.id > b.id) ? a : b;
          trail.steer.pace = Math.min(trail.steer.pace, Math.max(.3, Math.abs(gap) / (spacing * 1.35)));
        }
        const dot = a.dx * b.dx + a.dz * b.dz;
        if (distance < spacing * 1.18) {
          const x = dx / distance, z = dz / distance;
          // Do not brake behind a teammate already moving away at our pace.
          a.steer.contacts.push({ x, z, distance, passing: dot < -.5 || !b.remaining,
            receding: Math.max(0, x * b.vx + z * b.vz) });
          b.steer.contacts.push({ x: -x, z: -z, distance, passing: dot < -.5 || !a.remaining,
            receding: Math.max(0, -x * a.vx - z * a.vz) });
        }
        if (dot >= (linked ? .72 : .84)) {
          neighbors[i]!.push(b);
          neighbors[j]!.push(a);
        }
      }
    }

    // Let the front runner keep their own pace. Reuse the current lead on
    // nearly level starts, so small strides cannot swap the entire formation.
    for (let i = 0; i < live.length; i++) {
      const lead = live[i]!;
      if (lead.leader || !neighbors[i]!.length) continue;
      const ahead = (m: Member) => (m.pos.x - lead.pos.x) * lead.dx + (m.pos.z - lead.pos.z) * lead.dz;
      // Measure along the shared heading. Two runners side by side aiming
      // at one door would otherwise both see the other as slightly ahead.
      const priority = (m: Member) => (
        (m.pos.x - lead.pos.x) * (lead.dx + m.dx) +
        (m.pos.z - lead.pos.z) * (lead.dz + m.dz)
      ) * .5 + (m.priorLeader === m.id ? .35 : 0);
      const group = neighbors[i]!.filter(m => !m.leader);
      if (!group.length || group.some(m => priority(m) > priority(lead))) continue;
      group.sort((a, b) => ahead(b) - ahead(a));
      group.length = Math.min(3, group.length);
      lead.leader = lead.id;
      const side = (m: Member) => (m.pos.z - lead.pos.z) * lead.dx - (m.pos.x - lead.pos.x) * lead.dz;
      // Preserve depth order in a file. In open ground, send the two
      // foremost followers to the shoulders they can reach without crossing.
      const firstSide = group.length > 1 && side(group[0]!) > side(group[1]!) ? 1 : -1;
      const left = clearRaiderPath(world, this.obstacles, lead.pos, lead.pos.x + lead.dz * spacing, lead.pos.z - lead.dx * spacing);
      const right = clearRaiderPath(world, this.obstacles, lead.pos, lead.pos.x - lead.dz * spacing, lead.pos.z + lead.dx * spacing);
      for (let k = 0; k < group.length; k++) {
        const m = group[k]!;
        m.leader = lead.id;
        const lateral = side(m);
        // One open shoulder gives staggered files along a wall. With two
        // shoulders, a third follower takes the rear of a loose diamond.
        let flank = 0;
        let lag = (k + 1) * .91;
        if (left !== right) {
          flank = k % 2 ? 0 : (left ? -1 : 1) * .84;
          lag = (k + 1) * .7;
        } else if (left && right) {
          if (group.length === 1) {
            if (Math.abs(lateral) > .25) m.side = Math.sign(lateral);
            flank = m.side * .86;
            lag = .58;
          } else {
            flank = k === 2 ? 0 : (k ? -firstSide : firstSide) * .94;
            lag = k === 2 ? 1.65 : .78;
          }
        }
        const targetSide = this.openSide(world, lead, m, flank * spacing, lateral);
        if (targetSide === 0 && flank !== 0) lag = (k + 1) * .91;
        const cross = Math.max(-1.25, Math.min(1.25, (targetSide - lateral) * 1.65));
        const forward = Math.max(-1.15, Math.min(.4, (-ahead(m) - lag * spacing) * 1.3));
        const weight = Math.min(1, (m.remaining - 1.2) / 1.5, (lead.remaining - 1.2) / 1.5);
        const blend = 1 - Math.exp(-dt / .32);
        m.steer.x += ((forward * lead.dx - cross * lead.dz) * weight - m.steer.x) * blend;
        m.steer.z += ((forward * lead.dz + cross * lead.dx) * weight - m.steer.z) * blend;
      }
    }
    for (const m of live) {
      if (!m.leader || m.leader === m.id) m.steer.x = m.steer.z = 0;
    }
  }

  get(id: string): Steering | undefined {
    return this.members.get(id)?.steer;
  }

  // A short, directly walkable step beats a long retreat to a node
  // labelled "cover". Only solid geometry can shelter a raider.
  defensiveStep(controller: EnemyController, threat: Point, world: WorldColliders, sidestep: boolean) {
    const p = controller.getPosition();
    const dx = p.x - threat.x, dz = p.z - threat.z;
    const length = Math.hypot(dx, dz);
    if (length < .01) return null;
    const exposed = (point: Point) => hasLineOfSight(threat, ENEMY_EYE_HEIGHT_M, point, ENEMY_EYE_HEIGHT_M,
      world, [], this.sight);
    if (!exposed(p)) return { x: p.x, z: p.z };
    const side = this.members.get(controller.id)?.side ?? 1;
    let escape = null;
    for (const width of [1.65, 2.8]) {
      for (const sign of [side, -side]) {
        const x = p.x + (dx * .55 - dz * sign * width) / length;
        const z = p.z + (dz * .55 + dx * sign * width) / length;
        if (!clearRaiderPath(world, this.obstacles, p, x, z)) continue;
        if (!exposed({ x, y: p.y, z })) return { x, z };
        if (sidestep) escape ??= { x, z };
      }
    }
    return escape;
  }

  private openSide(world: WorldColliders, lead: Member, m: Member, flank: number, lateral: number): number {
    if (!flank) return 0;
    const p = m.pos;
    for (const scale of [1, .65]) {
      const offset = flank * scale - lateral;
      const x = p.x + .65 * lead.dx - offset * lead.dz;
      const z = p.z + .65 * lead.dz + offset * lead.dx;
      if (clearRaiderPath(world, this.obstacles, p, x, z)) return flank * scale;
    }
    return 0;
  }
}

// Check an entire short step before committing to a side. A jumping raider
// also needs a clear arc and must never plan to vault a piece of cover.
export function clearRaiderPath(world: WorldColliders, obstacles: WorldColliderEntry[], p: Point,
  x: number, z: number, headroom = 0): boolean {
  const r = ENEMY_HALF_WIDTH_M;
  const bounds = world.playableBounds;
  if (x < bounds.minX + r || x > bounds.maxX - r || z < bounds.minZ + r || z > bounds.maxZ - r) return false;
  if (world.hasTraversalSurfaces) {
    const floor = world.traversalSurfaces.sample(x, z, p.y);
    if (!floor || Math.abs(floor.elevationM - p.y) > .35) return false;
  }
  const sweep = { minX: Math.min(x, p.x) - r, maxX: Math.max(x, p.x) + r,
    minY: p.y + (headroom ? .01 : .35), maxY: p.y + ENEMY_HEIGHT_M + headroom, minZ: Math.min(z, p.z) - r, maxZ: Math.max(z, p.z) + r };
  world.queryCandidates(sweep, obstacles);
  return !obstacles.some(o => intersectsAabb(sweep, o));
}
