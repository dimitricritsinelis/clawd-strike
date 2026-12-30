import type { BuffType } from "../../buffs/BuffTypes";
import { lerp } from "../../utils/math";

const SHOCK_INTERVAL_S = .24;
export const CHAIN_STEP_S = .085;

export type CombatState = {
  rpm: number;
  bloodlustIntensity?: number;
  rushS: number;
  berserkerKills: number;
  steady: number;
  strafe: number;
  shield: number;
  bonusHp: number;
};

/** One visual clock per pickup. The renderers read these values, never gameplay state. */
export class EdgeFrame {
  right = false;
  time = 0;
  alpha = 1;
  enter = 0;
  exit = 0;
  reduced = false;
  pulse = 0;
  travel = 0;
  heat = 0;
  speed = 0;
  strafe = 0;
  rush = 0;
  bloodlustStage = 0;
  rpmAge = Infinity;
  steady = 0;
  shield = 1;
  bonusHp = 0;
  kills = 0;
  locked = false;
  shotAge = Infinity;
  shotCount = 0;
  readonly rounds: { age: number; hits: number }[] = [];
  shockAge = Infinity;
  jumps = 0;
  charge = 0;
  private pendingJumps = 0;
  blastAge = Infinity;
  healAge = Infinity;
  killAge = Infinity;
  bonusAge = Infinity;
  armorAge = Infinity;
  lockAge = Infinity;
  passAge = Infinity;
  reaction = 0;
  glow!: (x: number, y: number, rx: number, ry: number, power: number, column?: number) => void;

  constructor(readonly type: BuffType, private readonly rushStrength = 1) {}

  shot(hits: number): void {
    this.shotCount++;
    this.shotAge = 0;
    if (this.type === "one_tap") {
      // At 1,200 RPM at most eleven 540 ms traces overlap. A later miss must
      // not erase a puncture from a shot that is still moving down the edge.
      if (this.rounds.length === 11) this.rounds.shift();
      this.rounds.push({ age: 0, hits });
      this.reaction = .48;
    } else if (this.type === "unlimited_ammo" || this.type === "rapid_fire" || this.type === "aimbot") {
      this.reaction = Math.max(this.reaction, .32);
    }
  }

  blast(): void {
    // The pressure front gets time to expand. Faster impacts fuel the fire.
    if (this.blastAge >= .36) this.blastAge = 0;
    this.heat = Math.min(1, this.heat + .34);
    this.reaction = .44;
  }

  private get cascadeDuration(): number {
    return SHOCK_INTERVAL_S + Math.min(4, this.jumps) * CHAIN_STEP_S;
  }

  shock(jumps: number): void {
    this.charge = 1;
    if (this.shockAge >= this.cascadeDuration) {
      this.jumps = jumps;
      this.shockAge = 0;
    } else if (this.shockAge < CHAIN_STEP_S) {
      this.jumps = Math.max(this.jumps, jumps);
    } else {
      // Let the current restrike finish. Merge further kills into one follow-up.
      this.pendingJumps = Math.max(this.pendingJumps, jumps);
    }
    this.reaction = Math.max(this.reaction, jumps ? .82 : .42);
  }

  /** Return whether the still artwork needs a new pose under reduced motion. */
  readCombat(state: CombatState | undefined, speed: number, dt: number): boolean {
    let changed = false;
    switch (this.type) {
      case "rapid_fire": {
        // The game supplies a quarter charge per tier. Standalone AK previews
        // can still drive the shutters with just a firing rate.
        const tier = state?.bloodlustIntensity === undefined
          ? ((state?.rpm ?? 0) - 900) / 100
          : state.bloodlustIntensity * 4 - 1;
        const stage = Math.max(0, Math.min(3, Math.round(tier)));
        changed = this.bloodlustStage !== stage;
        if (changed) this.rpmAge = stage > this.bloodlustStage ? 0 : Infinity;
        this.bloodlustStage = stage;
        break;
      }
      case "speed_boost": {
        const rush = (state?.rushS ?? 0) > 0 ? this.rushStrength : 0;
        changed = this.rush !== rush;
        this.rush = rush;
        this.speed = this.reduced ? 0 : Math.max(speed, this.speed - dt / .24);
        this.strafe = state?.strafe ?? 0;
        this.travel = this.reduced ? 0 : this.travel + dt * this.speed * lerp(1.5, 3, rush);
        break;
      }
      case "health_boost": {
        const shield = state?.shield ?? 1;
        changed = this.shield !== shield;
        this.shield = shield;
        break;
      }
      case "unlimited_ammo": {
        const steady = this.reduced ? Number(state?.steady === 1)
          : state?.steady || Math.max(0, this.steady - dt / .14);
        changed = this.steady !== steady;
        this.steady = steady;
        break;
      }
      case "vampire": {
        const hp = state?.bonusHp ?? 0;
        changed = this.bonusHp !== hp;
        this.bonusHp = hp;
        break;
      }
      case "berserker": {
        const kills = state?.berserkerKills ?? 0;
        changed = this.kills !== kills;
        this.kills = kills;
        break;
      }
    }
    return changed;
  }

  advance(dt: number, reduced: boolean): void {
    this.reduced = reduced;
    this.time = reduced ? 0 : this.time + dt;
    this.enter = reduced ? 1 : Math.min(1, this.enter + dt / .3);
    this.shotAge += dt;
    this.rpmAge += dt;
    if (this.rounds.length) {
      for (const round of this.rounds) round.age += dt;
      while (this.rounds.length && (reduced || this.rounds[0]!.age >= .54)) this.rounds.shift();
    }
    this.shockAge += dt;
    if (this.pendingJumps && this.shockAge >= this.cascadeDuration) {
      this.shockAge -= this.cascadeDuration;
      this.jumps = this.pendingJumps;
      this.pendingJumps = 0;
    }
    this.charge = Math.max(0, this.charge - dt / .34);
    this.blastAge += dt;
    this.killAge += dt;
    this.bonusAge += dt;
    this.healAge += dt;
    this.armorAge += dt;
    this.lockAge += dt;
    this.passAge += dt;
    this.heat = Math.max(0, this.heat - dt / .65);
    this.reaction = reduced ? 0 : Math.max(0, this.reaction - dt);
  }
}
