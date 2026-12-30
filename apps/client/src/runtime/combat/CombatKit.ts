import type { GameplayTuning } from "../tuning/gameplayTuning";
import { AK47_RELOAD_MARKS } from "../weapons/ak47ReloadMarks";

const weapons = ["ak47", "m4", "smg"] as const;
const squads = ["raiders", "british", "brazilian"] as const;
export type WeaponId = typeof weapons[number];
export type SquadId = typeof squads[number];
export type CombatKit = Readonly<{ weapon: WeaponId; squad: SquadId }>;

export const WEAPONS = {
  ak47: {
    name: "AK-47", rpm: 600, recoveryRate: 1, damage: 25,
    recoil: 1, resetS: .30, stationary: .20, moving: 1, bloom: .06, maxBloom: .70, recoveryS: .34,
    reload: { ...AK47_RELOAD_MARKS, readyEmpty: AK47_RELOAD_MARKS.latch },
  },
  m4: {
    name: "M4A1", rpm: 750, recoveryRate: 1.32, bloodlustStep: 75, damage: 22,
    recoil: .76, resetS: .22, stationary: .16, moving: .93, bloom: .04, maxBloom: .61, recoveryS: .23,
    reload: {
      release: .23, drop: .43, newMagazineInView: .62, hook: .84, latch: .97,
      readyEmpty: 1.16, handOnHandguard: 1.40, end: 1.55,
    },
  },
  smg: {
    name: "SMG", rpm: 960, recoveryRate: 1.12, bloodlustStep: 50, damage: 18,
    recoil: .54, resetS: .26, stationary: .29, moving: .53, bloom: .14, maxBloom: 1.70, recoveryS: .31,
    reload: {
      release: .22, drop: .43, newMagazineInView: .58, hook: .75, latch: .87,
      readyEmpty: .87, handOnHandguard: 1.20, end: 1.35,
    },
  },
} as const;

export function bloodlustRates(weapon: WeaponId, buffs: GameplayTuning["buffs"]) {
  if (weapon === "ak47") return { base: 60 / buffs.rapidFireIntervalS, step: buffs.rapidFireRpmPerKill };
  const step = WEAPONS[weapon].bloodlustStep;
  return { base: buffs.rapidFireMaxRpm - 3 * step, step };
}

export const SQUAD_NAMES = {
  raiders: "Bazaar Raiders", british: "British regulars", brazilian: "Brazilian recon",
} as const;

export const ORIGINAL_KIT: CombatKit = { weapon: "ak47", squad: "raiders" };

const pairs = weapons.flatMap(weapon => squads.map(squad => ({ weapon, squad })));

function compatible(a: CombatKit | undefined, b: CombatKit): boolean {
  return !a || (a.weapon !== b.weapon && a.squad !== b.squad);
}

// Only nine pairs. Backtrack over a shuffled list so we never need an
// unbounded random retry at the end of a deck.
export function dealKits(previous?: CombatKit, random = Math.random): CombatKit[] {
  const choices = [...pairs];
  for (let i = choices.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [choices[i], choices[j]] = [choices[j]!, choices[i]!];
  }
  const result: CombatKit[] = [];
  function complete(): boolean {
    if (result.length === choices.length) return true;
    for (const kit of choices) {
      if (result.includes(kit) || !compatible(result.at(-1) ?? previous, kit)) continue;
      if (result.length === 2 && !compatible(result[0], kit)) continue;
      result.push(kit);
      if (complete()) return true;
      result.pop();
    }
    return false;
  }
  if (!complete()) throw new Error("No valid combat kit order");
  return result;
}

export function kitFromId(value: string | null): CombatKit | undefined {
  return pairs.find(({ weapon, squad }) => value === weapon + "-" + squad);
}

export function describeKit({ weapon, squad }: CombatKit) {
  const { rpm, damage, reload } = WEAPONS[weapon];
  return { weapon, squad, rpm, bodyDamage: damage, headDamage: 100, reloadS: reload.end };
}

// A failed launch can recreate the runtime even when storage is blocked.
const volatileDecks = new Map<string, CombatKit[]>();

// Save the unplayed tail before preparing costly assets. A cancelled warmup
// or failed load must not quietly consume an assignment.
export class KitRotation {
  private readonly key: string;
  private remaining: CombatKit[] = [];

  constructor(mode: "agent" | "human", private readonly fixed?: CombatKit) {
    this.key = "clawd-strike:combat-kits:v1:" + mode;
    if (fixed) return;
    const fallback = volatileDecks.get(this.key);
    if (fallback) {
      this.remaining = fallback;
      return;
    }
    try {
      const ids = sessionStorage.getItem(this.key)?.split(",") ?? [];
      const kits = ids.map(kitFromId);
      if (kits.length && kits.every(k => k !== undefined) && new Set(kits).size === kits.length
        && kits.every((kit, i) => compatible(kits[i - 1], kit))) this.remaining = kits;
    } catch { /* The first draw can still start if storage is unreadable. */ }
    if (!this.remaining.length) this.save(dealKits());
  }

  get current(): CombatKit {
    return this.fixed ?? this.remaining[0]!;
  }

  start(): CombatKit {
    const kit = this.current;
    if (!this.fixed) this.save(this.remaining.length > 1 ? this.remaining.slice(1) : dealKits(kit));
    return kit;
  }

  private save(kits: CombatKit[]): void {
    this.remaining = kits;
    try {
      sessionStorage.setItem(this.key, kits.map(k => k.weapon + "-" + k.squad).join(","));
      volatileDecks.delete(this.key);
    } catch { volatileDecks.set(this.key, kits); }
  }
}
