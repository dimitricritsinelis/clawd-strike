import { intersectsAabb } from "../sim/collision/Aabb";
import type { WorldColliders, WorldColliderEntry } from "../sim/collision/WorldColliders";
import type { DeterministicRng } from "../utils/Rng";
import type { EnemyController, EnemyDirective, EnemyTarget } from "./EnemyController";
import { clearRaiderPath, type Steering } from "./RaiderFormation";
import { ENEMY_HEIGHT_M } from "./enemyDimensions";
import { OVERTIME_SECONDS } from "../../../../shared/agentRanked";

type Move = "duck" | "feint" | "jump" | "push";
const WINDUP_S = .20;
export const ASSAULT_JUMP_MPS = 5;

/** Leave space for a rotation, then tighten the stagger near the deadline.
 * This changes only spacing between new bursts. No shots are cancelled,
 * encounters delayed, or extra attackers spawned. */
export function assaultBurstSpacing(elapsedS: number): number {
  if (elapsedS < OVERTIME_SECONDS) return 1;
  const phase = (elapsedS + 1e-8) % OVERTIME_SECONDS;
  return phase < 2 ? 1.5 : phase >= OVERTIME_SECONDS - 4 ? .8 : 1;
}

/** One life, one private movement stream. Only the target already acquired
 * through normal vision can start a move. Once committed, it has a fixed
 * direction and duration even if the player shifts aim or ducks away. */
export class AssaultTactics {
  private readonly obstacles: WorldColliderEntry[] = [];
  private move: Move | null = null;
  private age = 0;
  private duration = 0;
  private rest = 0;
  private jumpRest = 0;
  private landing = 0;
  private health = Infinity;
  private hurt = 0;
  private contact = 0;
  private held = 0;
  private lastX = 0;
  private lastZ = 0;
  private phase = 0;
  private cut = 0;
  private vx = 0;
  private vz = 0;
  private readonly delay: number;
  crouch = 0;
  launch = false;
  steering = false;
  x = 0;
  z = 0;

  constructor(private readonly rng: DeterministicRng) {
    this.delay = rng.range(.16, .29);
  }

  step(dt: number, bot: EnemyController, order: EnemyDirective, visible: EnemyTarget | null,
    world: WorldColliders, neighbors?: Steering): void {
    const tier = order.tier;
    this.launch = this.steering = false;
    this.jumpRest -= dt;
    this.rest -= dt;
    this.hurt -= dt;
    if (Number.isFinite(this.health) && bot.getHealth() < this.health && this.hurt <= 0) {
      // A landed round buys a response after a reaction delay. Incoming
      // rounds cannot restart this timer or cancel a committed move.
      this.hurt = .8;
      if (!this.move) this.rest = this.delay;
    }
    this.health = bot.getHealth();
    if (!visible) this.contact = this.held = 0;
    else {
      const target = visible.position;
      if (!this.contact || (target.x - this.lastX) ** 2 + (target.z - this.lastZ) ** 2 > 1.5 ** 2) {
        this.held = 0;
        this.lastX = target.x;
        this.lastZ = target.z;
      }
      this.held += dt;
      this.contact += dt;
    }

    if (this.move && this.age >= this.duration) {
      this.move = null;
      this.rest = this.rng.range(.38, .8) + (5 - tier) * .29;
    }
    if (!this.move && visible && bot.isGrounded() && this.crouch === 0 && this.rest <= 0
      && this.contact >= this.delay + (5 - tier) * .055) {
      this.choose(bot, order, visible, world, neighbors);
    }

    let phase = Math.max(0, this.phase - dt / .19);
    if (this.move) {
      const before = this.age;
      this.age += dt;
      const reverse = this.move === "feint" && this.age >= this.cut;
      if (this.move === "jump") {
        // Sample the wind-up on the action clock. Integrating a rise and
        // waiting for exactly zero could skip takeoff at some frame rates.
        this.launch = before + 1e-9 < WINDUP_S && this.age + 1e-9 >= WINDUP_S && bot.isGrounded();
        if (this.age + 1e-9 < WINDUP_S) phase = .34 * Math.sin(Math.PI * this.age / WINDUP_S);
        else if (!bot.isGrounded()) this.landing = this.age;
        else if (this.landing && this.age - this.landing < .25) phase = .42 * Math.sin(Math.PI * (this.age - this.landing) / .25);
        else phase = 0;
      } else if ((this.move === "duck" && this.age < this.duration - .19)
        || (reverse && tier >= 4 && this.age < this.cut + .28)) {
        phase = Math.min(1, this.phase + dt / .16);
      }
      this.steering = true;
      this.x = reverse ? -this.vx : this.vx;
      this.z = reverse ? -this.vz : this.vz;
    }
    if (phase < this.phase) {
      // Stay low until the whole body can clear an overhead obstruction.
      const body = bot.getAabb();
      const clearance = { ...body, minY: body.maxY, maxY: body.minY + ENEMY_HEIGHT_M };
      world.queryCandidates(clearance, this.obstacles);
      if (this.obstacles.some(o => intersectsAabb(clearance, o))) {
        phase = this.phase;
        this.launch = false;
      }
    }
    this.phase = phase;
    this.crouch = this.phase * this.phase * (3 - 2 * this.phase);
  }

  private choose(bot: EnemyController, order: EnemyDirective, visible: EnemyTarget, world: WorldColliders, neighbors?: Steering): void {
    const p = bot.getPosition();
    const dx = visible.position.x - p.x, dz = visible.position.z - p.z;
    const distance = Math.hypot(dx, dz);
    if (distance < 1.5) return;
    const fx = dx / distance, fz = dz / distance;
    const roll = this.rng.next();
    const exposed = this.hurt > 0 || (order.role === "anchor" && order.allowFire);
    const press = distance > 7 && (this.held > 1.1 || !order.allowFire || order.role === "flanker");
    // The point man can fire low. A partner without a shooting slot uses
    // that time to close the gap on a different line, especially vs a hold.
    let move: Move = roll < (exposed ? .54 : .22) ? "duck"
      : order.tier >= 3 && distance < 24 && this.jumpRest <= 0 && roll > .76 ? "jump"
      : press && roll > .4 ? "push" : "feint";
    const lateral = move === "push" ? 2.35 : move === "duck" ? 1.34 : 3.3;
    const forward = move === "push" ? 2.85 : 0;
    const duration = move === "push" ? 1.04 : move === "jump" ? 1 : this.rng.range(.79, 1.04);
    let side = this.rng.next() < .5 ? -1 : 1;
    // Contacts come from the formation's local, unobstructed sight check.
    for (const ally of neighbors?.contacts ?? []) {
      const offset = ally.z * fx - ally.x * fz;
      if (Math.abs(offset) > .2) { side = -Math.sign(offset); break; }
    }
    const clear = (sign: number, length: number) => clearRaiderPath(world, this.obstacles, p,
      p.x + (fx * forward - fz * lateral * sign) * length,
      p.z + (fz * forward + fx * lateral * sign) * length, move === "jump" ? .66 : 0);
    const path = move === "feint" ? .52 : duration;
    if (!clear(side, path)) {
      if (clear(-side, path)) side *= -1;
      else side = 0;
    }
    if (!side) move = "duck";
    this.age = 0;
    this.landing = 0;
    this.cut = this.rng.range(.26, .39);
    this.duration = duration;
    this.move = move;
    this.vx = side ? fx * forward - fz * lateral * side : 0;
    this.vz = side ? fz * forward + fx * lateral * side : 0;
    if (move === "jump") this.jumpRest = this.rng.range(3.2, 5.2);
  }
}
