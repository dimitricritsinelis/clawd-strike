import { DeterministicRng } from "../utils/Rng";

export const CALLSIGNS = [
  "Dune", "Mirage", "Nomad", "Sable", "Oasis", "Wadi", "Dust", "Grit", "Scorch", "Sirocco",
  "Gale", "Shamal", "Squall", "Vortex", "Zephyr", "Khamsin", "Tempest", "Cyclone", "Haze", "Thunder",
  "Ash", "Blaze", "Cinder", "Ember", "Flare", "Spark", "Smoke", "Torch", "Char", "Kiln",
  "Flint", "Onyx", "Basalt", "Shale", "Marble", "Quartz", "Jasper", "Slate", "Granite", "Obsidian",
  "Amber", "Garnet", "Topaz", "Opal", "Ruby", "Jade", "Ochre", "Indigo", "Umber", "Cobalt",
  "Jackal", "Fennec", "Oryx", "Ibex", "Falcon", "Asp", "Caracal", "Kestrel", "Vulture", "Scorpion",
  "Canyon", "Ridge", "Mesa", "Crag", "Summit", "Gorge", "Basin", "Bluff", "Ravine", "Peak",
  "Dawn", "Dusk", "Eclipse", "Solar", "Zenith", "Solstice", "Shadow", "Halo", "Glare", "Shade",
  "Orion", "Sirius", "Vega", "Altair", "Rigel", "Comet", "Nova", "Meteor", "Polaris", "Crescent",
  "Brass", "Copper", "Bronze", "Iron", "Steel", "Silver", "Rust", "Anvil", "Forge", "Alloy",
  "Scout", "Ranger", "Warden", "Sentry", "Guide", "Tracker", "Drifter", "Outrider", "Bandit", "Rover",
  "Saffron", "Sumac", "Pepper", "Clove", "Henna", "Silk", "Myrrh", "Cedar", "Thorn", "Acacia",
] as const;

// Keep label variation independent of AI, spawns and cosmetics such as audio.
export class RaiderCallsigns {
  private remaining: string[] = [];
  private previous: readonly string[] = [];
  private readonly rng: DeterministicRng;

  constructor(seed = crypto.getRandomValues(new Uint32Array(1))[0]!) {
    this.rng = new DeterministicRng(seed);
  }

  nextReserve(inUse: readonly string[]): string {
    if (!this.remaining.some(name => !inUse.includes(name))) this.remaining = [...CALLSIGNS];
    const choices = this.remaining.filter(name => !inUse.includes(name));
    const name = choices[this.rng.int(0, choices.length)]!;
    this.remaining.splice(this.remaining.indexOf(name), 1);
    this.previous = [name];
    return name;
  }

  nextWave(size: number): readonly string[] {
    if (!Number.isInteger(size) || size > CALLSIGNS.length / 2 || size < 1) throw new Error("Invalid callsign count");
    const names: string[] = [];
    for (let slot = 0; slot < size; slot++) {
      if (this.remaining.length === 0) this.remaining = [...CALLSIGNS];
      // The first wave after a refill must exclude the last wave of the old pool.
      const choices = this.remaining.filter(n => !this.previous.includes(n) && !names.includes(n));
      const name = choices[this.rng.int(0, choices.length)]!;
      this.remaining.splice(this.remaining.indexOf(name), 1);
      names.push(name);
    }
    this.previous = names;
    return names;
  }
}
