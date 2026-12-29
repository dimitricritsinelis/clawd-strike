import { buildNow, type BuildSteps } from "../world/sceneBuild";
import { buildGardenEast } from "./gardenEast";
import { buildGardenWest } from "./gardenWest";
import { buildGardenGates } from "./gardenGates";
import { onGate } from "../sections/gardenOpenings";
import { Group, Mesh, type MeshStandardMaterial } from "three";
import { Batches, type AtmosphereMaterialFactory, type StreetAtmosphere } from "./buildStreetAtmosphere";
import { installDistricts, type PreparedDistrict } from "./districtGeometry";
import { gardenMaterial } from "./courtGarden";
import { buildSouthCourt, buildNorthCourt, dressArrivals } from "./arrivalCourts";
import { buildFountainCourt, dressCourt } from "./fountainCourt";
import { buildMarketStreet, dressMarket } from "./marketStreet";
import { buildWestQuarter, dressWest } from "./westQuarter";
import { buildEastQuarter, dressEast } from "./eastQuarter";

export function dressDistricts(data: StreetAtmosphere): StreetAtmosphere {
  const dressed = [dressCourt, dressMarket, dressWest, dressEast, dressArrivals].reduce((scene, dress) => dress(scene), data);
  return {
    ...dressed,
    awnings: dressed.awnings.filter(a => !onGate(...a.center, a.widthM)),
    decals: dressed.decals.filter(d => !onGate(...d.center, d.widthM)),
    wallKit: dressed.wallKit.filter(w => {
      if (w.center) return !onGate(...w.center, w.size?.[0] ?? 0.3);
      if (w.horizontal || !w.clipsAlong?.length || w.fixed === undefined) return true;
      const start = w.clipsAlong[0]!, end = w.clipsAlong[w.clipsAlong.length - 1]!;
      return !onGate(w.fixed, (start + end) / 2, end - start);
    }),
    ...(dressed.market && { market: {
      ...dressed.market,
      wallArt: dressed.market.wallArt.filter(w => !onGate(...w.center, w.widthM)),
      counterGoods: dressed.market.counterGoods.filter(g => !onGate(g.pos[0], g.pos[1])),
      lanterns: dressed.market.lanterns.filter(l => !onGate(...l.center)),
    } }),
    clutter: dressed.clutter.filter(c => c.kind !== "gas" || /DYERS|SERVICE_SOUTH/.test(c.id)),
  };
}

// Share surface maps, but cull the districts independently on long lanes.
type DistrictSelection = "original" | "all" | "circuit";

export function buildDistricts(root: Group, materials: AtmosphereMaterialFactory, cloth: MeshStandardMaterial, include: DistrictSelection = "original"): void {
  buildNow(buildDistrictSteps(root, materials, cloth, include));
}

export function* buildDistrictSteps(
  root: Group, { packed, std }: AtmosphereMaterialFactory, cloth: MeshStandardMaterial, include: DistrictSelection,
  prepared?: PreparedDistrict[],
): BuildSteps<void> {
  const courtStone = packed("ph_bz04_painted_plaster_warm", "court_stone", "#ffffff",
    { tint: "#f2f6ff", gain: 1.86, tileScale: 0.83 });
  // The mobile circuit shares the builders but has no photographed finishes.
  const textured = include !== "circuit";
  const courtWood = packed("ph_bz04_weathered_brown_planks", "court_timber", "#ffffff",
    { tint: "#a6d4ff", gain: 11, tileScale: 1.65, roughness: textured ? 0.91 : 0.67 });
  courtWood.normalScale.setScalar(textured ? 0.36 : 0.21);
  const materials = {
    courtStone, courtWood, cloth,
    courtGlaze: std("court_glaze", "#ffffff", textured ? 0.21 : 0.26, textured ? 0 : 0.06),
    courtMetal: std("court_metal", "#ffffff", textured ? 0.34 : 0.43, textured ? 0.67 : 0.55),
    courtLeaves: gardenMaterial(),
  };
  const cast = new Set(Object.keys(materials));
  const original = { south: buildSouthCourt, north: buildNorthCourt, court: buildFountainCourt, market: buildMarketStreet, west: buildWestQuarter, east: buildEastQuarter };
  const circuit = { gardenEast: buildGardenEast, gardenWest: buildGardenWest, gardenGates: buildGardenGates };
  const districts = include === "all" ? { ...original, ...circuit } : include === "circuit" ? circuit : original;
  if (include === "all" && prepared && installDistricts(root, prepared, materials, Object.keys(districts))) return;
  for (const [name, build] of Object.entries(districts)) {
    const group = new Group();
    group.name = "bazaar-" + name;
    const batches = new Batches();
    const parts = build(batches);
    if (parts) yield* parts;
    yield;
    batches.build(group, materials, cast);
    // Warm sandstone on the caravan side, cooler limewash near the dye vats.
    // Tint just the masonry in the existing batch. Glazes, timber and goods
    // keep their authored colours, including in the untextured circuit.
    const west = name === "west" || name === "gardenWest";
    const east = name === "east" || name === "gardenEast";
    const stone = group.getObjectByName("r8-courtStone");
    if ((west || east) && stone instanceof Mesh) {
      const c = stone.geometry.getAttribute("color");
      for (let i = 0; i < c.count; i++) {
        c.setXYZ(i, c.getX(i) * (west ? 1.06 : .86), c.getY(i) * (west ? .96 : 1.01), c.getZ(i) * (west ? .80 : 1.17));
      }
    }
    root.add(group);
    yield;
  }
}
