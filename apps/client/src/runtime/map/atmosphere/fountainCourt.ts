import type { Batches, StreetAtmosphere } from "./buildStreetAtmosphere";
import { datePalm } from "./datePalm";
import { buildCourtHall } from "./courtHall";
import { buildCourtPassages } from "./courtPassages";
import { buildCourtShops } from "./courtShops";

// The hall takes over the old utility roof, tile strip and paired condensers.
// Keep the frozen atmosphere intact for other districts and tooling.
export function dressCourt(data: StreetAtmosphere): StreetAtmosphere {
  const market = data.market;
  if (!market) throw new Error("Fountain Court requires the installed market dressing");
  return {
    ...data,
    wallKit: data.wallKit.filter(k => !/^R8_AC_F_(W_HALL|NW|E_LOGGIA-RECEPTION)/.test(k.id)),
    decals: data.decals.filter(d => !/^R8_DECAL_AC_F_(W_HALL|NW|E_LOGGIA-RECEPTION)/.test(d.id)),
    rooftop: data.rooftop.filter(r => !/^R8_ROOF_F_(W_HALL|E_HOUSE)_/.test(r.id)),
    market: {
      ...market,
      wallArt: [
        // The hall rosettes and the rug stall ledger replace these strips.
        ...market.wallArt.filter(a => a.id !== "R8M_TILE_F_W_HALL-PRINCIPAL" && a.id !== "R8M_TILE_T_W_ARCH1" && a.id !== "R8M_SILLRUG_F_E_LOGGIA-L1-W1"),
        { id: "indigo-showroom", kind: "rug", center: [34.39, 32], inward: [0, 1], zTop: 2.91,
          widthM: 1.19, heightM: 1.93, projectionM: 0.11, variant: 1, seed: 3805 },
        { id: "textile-sample", kind: "rug", center: [23.53, 49.29], inward: [1, 0], zTop: 2.5,
          widthM: 0.78, heightM: 1.255, projectionM: 0.08, variant: 4, seed: 771 },
        { id: "textile-sample-east", kind: "rug", center: [35.83, 50.31], inward: [-1, 0], zTop: 2.52,
          widthM: 0.95, heightM: 1.435, projectionM: 0.08, variant: 0, seed: 642 },
      ],
      counterGoods: [...market.counterGoods, {
        id: "folded-samples", group: "textile", kind: "rug_stack", pos: [23.8, 50.898, 0.94],
        inward: [1, 0], seed: 11, projectionM: 0.1, counterFrontM: 0.15,
      }],
      lanterns: [...market.lanterns, ...[41.98, 47.02].map((z, i) => ({
        id: "hall-brass-" + i, center: [20, z] as [number, number], inward: [1, 0] as [number, number],
        mountZ: 4.2, armM: 0.73, bottomAboveFloorM: 2.72,
        lanterns: [{ outM: 0.72, chainM: 0.51, heightM: 0.96, radiusM: 0.235, glass: "#ffce71" }],
      }))],
    },
    awnings: [
      ...data.awnings,
      { id: "indigo-awning", center: [34.23, 32], inward: [0, 1], widthM: 2.02, depthM: 1.18,
        topZ: 3.41, frontZ: 2.92, valanceM: 0.242, color: "#266661", stripe: "#497e77", scallop: true },
      { id: "textile-ochre", center: [24, 49.95], inward: [1, 0], widthM: 3.18, depthM: 1.65,
        topZ: 3.05, frontZ: 2.8, valanceM: 0.24, color: "#b25831", stripe: null, scallop: true },
      { id: "textile-madder", center: [35, 50.09], inward: [-1, 0], widthM: 3.59, depthM: 1.99,
        topZ: 3.81, frontZ: 3.12, valanceM: 0.21, color: "#a63e2d", stripe: null, scallop: true },
    ],
  };
}

export function buildFountainCourt(batches: Batches) {
  buildCourtHall(batches);
  buildCourtPassages(batches);
  buildCourtShops(batches);
  datePalm(batches, 22.54, 6.276, 47.26, 9, 1.91);
  datePalm(batches, 36.95, 10.08, 46.98, 7, 2.77);
}
