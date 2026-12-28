/** The drop pool and the order used for buff captions and the guide. */
export const BUFF_TYPES = [
  "speed_boost", "rapid_fire", "unlimited_ammo", "health_boost",
  "vampire", "one_tap", "god_mode",
  "chain_lightning", "explosive_rounds", "bullet_time", "aimbot", "berserker",
] as const;

export type BuffType = (typeof BUFF_TYPES)[number];

export type BuffDefinition = {
  type: BuffType;
  name: string;
  /** Electric discharges and HUD accent (sRGB). */
  orbColor: number;
  /** Bazaar palette for the storm inside the orb (sRGB). */
  orbEmissive: number;
  vignetteColor: string; // HUD accent color, matches orbColor
};

/** The first regular drop of a run always gives the player an offensive option. */
export const OPENING_DROP = {
  byKill: 3,
  types: ["rapid_fire", "explosive_rounds", "chain_lightning"],
} as const satisfies { byKill: number; types: readonly BuffType[] };

/** Nominal per-kill chance before the dry-streak safeguard is applied. */
export const BUFF_DROP_CHANCE = 0.15;
/** A seventh would-be miss is converted into a drop, so every wave drops at least once. */
export const MAX_CONSECUTIVE_BUFF_NON_DROPS = 6;

export const BUFF_DEFINITIONS: Record<BuffType, BuffDefinition> = {
  speed_boost: {
    type: "speed_boost",
    name: "Adrenaline Rush",
    orbColor: 0x3fd3c6,
    orbEmissive: 0x018578, // Turquoise tile
    vignetteColor: "63, 211, 198",
  },
  rapid_fire: {
    type: "rapid_fire",
    name: "Bloodlust",
    orbColor: 0xa968e8,
    orbEmissive: 0x7224ba, // Amethyst
    vignetteColor: "169, 104, 232",
  },
  unlimited_ammo: {
    type: "unlimited_ammo",
    name: "Bottomless Mag",
    orbColor: 0xffb330,
    orbEmissive: 0xbd6208, // Saffron
    vignetteColor: "255, 179, 48",
  },
  health_boost: {
    type: "health_boost",
    name: "Iron Skin",
    orbColor: 0x45d27f,
    orbEmissive: 0x066d44, // Emerald
    vignetteColor: "69, 210, 127",
  },
  vampire: {
    type: "vampire",
    name: "Vampire",
    orbColor: 0xff497e,
    orbEmissive: 0xbc124a, // Pomegranate
    vignetteColor: "255, 73, 126",
  },
  one_tap: {
    type: "one_tap",
    name: "One Tap",
    orbColor: 0xff843d,
    orbEmissive: 0xbd3e0a, // Fired clay
    vignetteColor: "255, 132, 61",
  },
  god_mode: {
    type: "god_mode",
    name: "God Mode",
    orbColor: 0x60caff,
    orbEmissive: 0x1467b8, // Azure
    vignetteColor: "96, 202, 255",
  },
  chain_lightning: {
    type: "chain_lightning",
    name: "Chain Lightning",
    orbColor: 0x99aaff,
    orbEmissive: 0x3727a5, // Lapis
    vignetteColor: "153, 170, 255",
  },
  explosive_rounds: {
    type: "explosive_rounds",
    name: "Explosive Rounds",
    orbColor: 0xffeb5e,
    orbEmissive: 0xdb9e06, // Sunlit brass
    vignetteColor: "255, 235, 94",
  },
  bullet_time: {
    type: "bullet_time",
    name: "Bullet Time",
    orbColor: 0xaffaff,
    orbEmissive: 0x88b4c8, // Silver cyan
    vignetteColor: "175, 250, 255",
  },
  aimbot: {
    type: "aimbot",
    name: "Aimbot",
    orbColor: 0xb2ed59,
    orbEmissive: 0x619421, // Pistachio
    vignetteColor: "178, 237, 89",
  },
  berserker: {
    type: "berserker",
    name: "Berserker",
    orbColor: 0xff6054,
    orbEmissive: 0xbd1e08, // Vermilion
    vignetteColor: "255, 96, 84",
  },
};

/** Orb 3D parameters */
export const ORB_RADIUS_M = 0.35;
export const ORB_BOB_AMPLITUDE_M = 0.15;
export const ORB_BOB_FREQUENCY_HZ = 0.44;
export const ORB_PICKUP_RADIUS_M = 1.0;
export const ORB_LIFETIME_S = 15;
export const ORB_SPAWN_HEIGHT_OFFSET_M = 1.0;
