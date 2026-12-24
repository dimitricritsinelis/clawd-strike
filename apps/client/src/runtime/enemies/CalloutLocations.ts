import type { RuntimeBlockoutSpec } from "../map/spec/types";

type Point = { x: number; z: number };

function inside(map: RuntimeBlockoutSpec, id: string, point: Point): boolean {
  const r = map.zones.find(zone => zone.id === id)?.rect;
  return !!r && point.x >= r.x && point.x < r.x + r.w && point.z >= r.y && point.z < r.y + r.h;
}

// Called only for a first-hand sighting. The two landmark props are well
// off the centres of their zones, especially the gate at the northern edge.
export function contactLandmark(
  map: RuntimeBlockoutSpec | null, speaker: Point, target: Point,
): "fountain" | "gate" | "leftArch" | null {
  if (!map) return null;
  for (const prop of map.dressingPlacements ?? []) {
    const { x, y: z } = prop.position;
    if (prop.assetId === "ASSET_FOUNTAIN" && Math.hypot(x - target.x, z - target.z) <= 4
      && inside(map, prop.zoneId, target)) return "fountain";
    // The rug gate spans the lane. Include approaches from either side.
    if (prop.assetId === "ASSET_BZ04_RUG_GATE" && Math.abs(z - target.z) <= 2.5
      && Math.abs(x - target.x) <= prop.dimensionsM.width / 2
      && (inside(map, prop.zoneId, target) || inside(map, "SPAWN_B_COURTYARD", target))) return "gate";
  }
  if (inside(map, "ORANGE_GATE", target) || inside(map, "INDIGO_GATE", target)) return "gate";

  // Facing east (+X), Three's camera right points along +Z. Only call
  // the souk's low-Z arch from inside the hall with the target to the left.
  const arch = map.zones.find(zone => zone.id === "SOUK_ARCH")?.rect;
  if (arch && inside(map, "COVERED_SOUK", speaker) && speaker.x < arch.x - 2 && speaker.z > target.z
    && target.x >= arch.x - 1 && target.x <= arch.x + arch.w / 2
    && target.z >= arch.y && target.z <= arch.y + arch.h) return "leftArch";
  return null;
}

// A search order refers to the speaker's surroundings, never to the hidden player.
export function canSearchStalls(map: RuntimeBlockoutSpec | null, speaker: Point): boolean {
  return !!map && (inside(map, "SPICE_STREET", speaker) || inside(map, "TEXTILE_ARCADE", speaker)
    || inside(map, "COVERED_SOUK", speaker));
}
