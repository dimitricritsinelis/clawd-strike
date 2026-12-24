/** The drop pool and the order used for buff captions and the guide. */
export const BUFF_TYPES = [
  "speed_boost", "rapid_fire", "unlimited_ammo", "health_boost",
] as const;

export type BuffType = (typeof BUFF_TYPES)[number];

export type BuffDefinition = {
  type: BuffType;
  name: string;
  /** Bright glass color of the dropped lantern orb (sRGB). */
  orbColor: number;
  /** Deep glass color at the orb's silhouette (sRGB). */
  orbEmissive: number;
  vignetteColor: string; // HUD accent color, matches orbColor
};

/** Nominal per-kill chance before the dry-streak safeguard is applied. */
export const BUFF_DROP_CHANCE = 0.15;
/** A seventh would-be miss is converted into a drop, so every 10-kill wave drops at least once. */
export const MAX_CONSECUTIVE_BUFF_NON_DROPS = 6;

export const BUFF_DEFINITIONS: Record<BuffType, BuffDefinition> = {
  speed_boost: {
    type: "speed_boost",
    name: "Adrenaline Rush",
    orbColor: 0x3fd3c6, // turquoise glass
    orbEmissive: 0x0b6f78,
    vignetteColor: "63, 211, 198",
  },
  rapid_fire: {
    type: "rapid_fire",
    name: "Bloodlust",
    orbColor: 0xa968e8, // amethyst glass
    orbEmissive: 0x4f2290,
    vignetteColor: "169, 104, 232",
  },
  unlimited_ammo: {
    type: "unlimited_ammo",
    name: "Bottomless Mag",
    orbColor: 0xffb330, // saffron glass
    orbEmissive: 0xa9530a,
    vignetteColor: "255, 179, 48",
  },
  health_boost: {
    type: "health_boost",
    name: "Iron Skin",
    orbColor: 0x45d27f, // emerald glass
    orbEmissive: 0x0f6b3d,
    vignetteColor: "69, 210, 127",
  },
};

/** Orb 3D parameters */
export const ORB_RADIUS_M = 0.35;
export const ORB_BOB_AMPLITUDE_M = 0.15;
export const ORB_BOB_FREQUENCY_HZ = 1.2;
export const ORB_PICKUP_RADIUS_M = 1.0;
export const ORB_LIFETIME_S = 15;
export const ORB_SPAWN_HEIGHT_OFFSET_M = 1.0;
