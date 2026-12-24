import { gardenGates, openGardenGates } from "./gardenOpenings";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Mesh, Raycaster, Texture, Vector3, type Group } from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { retireSectionFittings } from "./buildFacadeModels";

async function installed(unit: string) {
  const bytes = readFileSync(new URL(
    `../../../../public/assets/models/environment/bazaar/facades/unit-${unit}/unit-${unit}.glb`, import.meta.url,
  ));
  const loader = new GLTFLoader().register(() => ({ name: "HeadlessTextures", loadTexture: async () => new Texture() }));
  const { scene } = await loader.parseAsync(Uint8Array.from(bytes).buffer, "");
  return scene;
}

function counts(root: Group) {
  const byMaterial: Record<string, number> = {};
  root.traverseVisible(node => {
    if (node instanceof Mesh) {
      const name = node.material.name;
      byMaterial[name] = (byMaterial[name] ?? 0) + node.geometry.index.count / 3;
    }
  });
  return byMaterial;
}

const banner = { bz06_fine_linen: 2220, bz04_craft_dark_iron: 112 };
for (const [unit, removed, stock] of [
  ["fountain-court", { ...banner, bz09_fountain_timber: 24 }, {}],
  ["textile-arcade", { ...banner, bz10_textile_timber: 24 }, { bz06_cream_woven_cloth: 1024, bz10_textile_cloth: 496 }],
  ["covered-souk", {}, { bz21_souk_cloth: 1520 }],
  ["spawn-b-courtyard", {}, { bz06_cream_woven_cloth: 264, bz06_fine_linen: 860,
    bz05_b_ceramic: 2368, bz12_stock_ceramic_pot: 3592 }],
  ["spawn-a-courtyard", {}, { bz04_craft_ceramic: 1344 }],
  ["caravan-court", {}, { bz14_caravan_cloth: 12240 }],
  ["tea-terrace", {}, { bz17_tea_porcelain: 2688 }],
] as const) {
  test(`${unit} retires only the measured fittings and keeps stock when the replacement is disabled`, async () => {
    const scene = await installed(unit);
    const before = counts(scene);
    const id = "section_unit_" + unit.replaceAll("-", "_");
    for (const textured of [false, true]) {
      const model = scene.clone(true);
      const expected = { ...before };
      for (const [material, n] of Object.entries({ ...removed, ...(textured ? stock : {}) })) {
        expected[material] = before[material]! - Number(n);
        if (!expected[material]) delete expected[material];
      }
      retireSectionFittings(model, id, textured);
      assert.deepEqual(counts(model), expected);
      assert.deepEqual(counts(scene), before);
      retireSectionFittings(model, id, textured);
      assert.deepEqual(counts(model), expected);
    }
  });
}

test("all ten Garden Circuit thresholds are clear through the installed section meshes", async () => {
  const spec = JSON.parse(readFileSync(new URL("../../../../public/maps/bazaar-map/map_spec.json", import.meta.url), "utf8"));
  const ray = new Raycaster();
  assert.equal(gardenGates.length, 10);
  for (const zone of new Set(gardenGates.map(g => g.zone))) {
    const { origin } = spec.sectionModels.find((s: { zoneId: string }) => s.zoneId === zone);
    const source = await installed(zone.toLowerCase().replaceAll("_", "-"));
    const before = counts(source);
    const section = source.clone(true);
    openGardenGates(section, zone, origin.x, origin.y);
    section.position.set(origin.x, origin.z, origin.y);
    section.updateMatrixWorld(true);
    assert.deepEqual(counts(source), before, "opening a street mutated a shared building");
    const visible: Mesh[] = [];
    section.traverseVisible(node => { if (node instanceof Mesh) visible.push(node); });
    for (const { x, z, width, direction, depth } of gardenGates.filter(g => g.zone === zone)) {
      ray.far = depth + 1;
      for (const side of [-1, 1]) {
        for (const level of [0.15, 1.1, 1.7, 2.4]) {
          for (const offset of [-width / 2 + 0.32, 0, width / 2 - 0.32]) {
            ray.set(new Vector3(x + direction * (side === 1 ? -0.8 : depth + 0.2), level, z + offset),
              new Vector3(direction * side, 0, 0));
            const hits = ray.intersectObjects(visible, false);
            assert.equal(hits.length, 0, zone + " gate at " + z + " blocked at " + level + " m");
          }
        }
      }
    }
  }
});
