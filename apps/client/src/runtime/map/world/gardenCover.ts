import type { RuntimeColliderAabb } from "../../sim/collision/WorldColliders";
import { gardenGates } from "../sections/gardenOpenings";
import type { RuntimeAnchorsSpec } from "../spec/types";

// The map anchors own centres, widths and heights. The long sides of these
// fixed, built-in pieces run north-south. Keep them solid at all detail levels.
const depths = new Map([
  ["COVER_PALM_BED", 8], ["COVER_DYE_VATS", 4],
  ["COVER_INDIGO_RETURN", 2],
]);

export function gardenCover(anchors: RuntimeAnchorsSpec): RuntimeColliderAabb[] {
  const result: RuntimeColliderAabb[] = [];
  function solid(id: string, x: number, z: number, w: number, d: number, y: number, top: number) {
    result.push({ id, kind: "prop",
      min: { x: x - w / 2, y, z: z - d / 2 }, max: { x: x + w / 2, y: top, z: z + d / 2 } });
  }
  for (const { id, pos, widthM, heightM } of anchors.anchors) {
    if (!widthM || !heightM) continue;
    const depth = depths.get(id);
    if (depth) solid(id, pos.x, pos.y, widthM, depth, pos.z, pos.z + heightM);
    if (id === "COVER_LOOM_RACK") {
      solid(id + "-bed", pos.x - widthM / 4, pos.y, widthM / 2, 5, pos.z, pos.z + 1.3);
      solid(id + "-beam", pos.x + widthM / 4, pos.y, widthM / 2, 5, pos.z, pos.z + heightM);
    }
    if (id === "COVER_PALM_BED") {
      solid("palm-south-trunk", -9.65, 61, 0.38, 0.38, heightM, heightM + 7.3);
      solid("palm-north-trunk", -8.84, 65.42, 0.38, 0.38, heightM, heightM + 5.1);
    }
    if (id === "COVER_BATH_BASIN") {
      // Fill the central cross, then step down each of the four bevels.
      const flat = widthM * (Math.SQRT2 - 1);
      solid(id, pos.x, pos.y, widthM, flat, pos.z, pos.z + heightM);
      const step = (widthM - flat) / 8;
      for (const side of [-1, 1]) {
        for (let n = 0; n < 4; n++) {
          const offset = (n + 0.5) * step;
          solid(id + "-" + side + "-" + n, pos.x, pos.y + side * (flat / 2 + offset),
            widthM - offset * 2, step, pos.z, pos.z + heightM);
        }
      }
    }
  }
  for (const { x, z, width, direction, depth, zone } of gardenGates) {
    // The solid header blocks high shots above the vault without closing
    // the threshold to the player capsule or the enemy navigation graph.
    const timber = x === 33 || x === 46 || zone === "COVERED_SOUK" || zone === "SERVICE_SOUTH";
    solid("portal-" + x + "-" + z, x + direction * depth / 2, z, depth, width, timber ? 3.66 : 4.18, 7);
  }
  return result;
}
