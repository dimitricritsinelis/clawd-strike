import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { MeshStandardMaterial, RGBAFormat, RGFormat, Texture, TextureLoader } from "three";
import { resolveAuthoredWallShaderProfile, resolveWallShaderProfile } from "../../map/walls/wallShaderProfiles";
import {
  FloorMaterialLibrary,
  parseFloorMaterialManifest,
  resolveFloorTextureSetForQuality,
} from "./FloorMaterialLibrary";
import {
  compactWallMasks,
  parseWallMaterialManifest,
  resolveWallTextureSetForQuality,
} from "./WallMaterialLibrary";

const FLOOR_MANIFEST_URL = new URL(
  "../../../../public/assets/textures/environment/bazaar/floors/bazaar_floor_textures_pack_v4/materials.json",
  import.meta.url,
);
const MAP_SPEC_URL = new URL("../../../../public/maps/bazaar-map/map_spec.json", import.meta.url);
const WALL_MANIFEST_URL = new URL(
  "../../../../public/assets/textures/environment/bazaar/walls/bazaar_wall_textures_pack_v5/materials.json",
  import.meta.url,
);

function readJson(url: URL): unknown {
  return JSON.parse(readFileSync(fileURLToPath(url), "utf8")) as unknown;
}

function md5(url: URL): string {
  return createHash("md5").update(readFileSync(fileURLToPath(url))).digest("hex");
}

function floorEntry(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "test_floor",
    tileSizeM: 2,
    textures: {
      "1k": {
        albedo: "./floor_diff.jpg",
        normal: "./floor_nor_gl.jpg",
        arm: "./floor_arm.jpg",
      },
    },
    ...overrides,
  };
}

function wallEntry(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const textureSet = {
    albedo: "./wall_diff.jpg",
    normal: "./wall_nor_gl.jpg",
    arm: "./wall_arm.jpg",
  };
  return {
    id: "test_wall",
    tileSizeM: 2,
    textures: { "1k": textureSet, "2k": textureSet },
    ...overrides,
  };
}

test("all floor finishes keep ARM occlusion and roughness without sampling metalness at zero", async t => {
  Object.assign(globalThis, { window: { location: FLOOR_MANIFEST_URL } });
  t.after(() => { Reflect.deleteProperty(globalThis, "window"); });
  t.mock.method(globalThis, "fetch", async () => Response.json(readJson(FLOOR_MANIFEST_URL)));
  t.mock.method(TextureLoader.prototype, "loadAsync", async () => new Texture());
  const floors = await FloorMaterialLibrary.load(FLOOR_MANIFEST_URL.href);
  await floors.preloadAllTextures("2k");
  for (const id of floors.getMaterialIds()) {
    const material = floors.createStandardMaterial(id, "2k");
    assert.ok(material.aoMap, id);
    assert.equal(material.roughnessMap, material.aoMap, id);
    assert.equal(material.aoMap.format, RGFormat, id);
    assert.equal(material.map?.format, RGBAFormat, id);
    assert.equal(material.normalMap?.format, RGBAFormat, id);
    assert.equal(material.metalness, 0, id);
    assert.equal(material.metalnessMap, null, id);
  }
});

test("a floor image reused across roles cannot narrow its normal or color sampler", async t => {
  const url = new URL("https://assets.test/floor-alias/materials.json");
  Object.assign(globalThis, { window: { location: url } });
  t.after(() => { Reflect.deleteProperty(globalThis, "window"); });
  const channels = { albedo: "one.png", normal: "one.png", arm: "one.png" };
  t.mock.method(globalThis, "fetch", async () => Response.json({
    materials: [floorEntry({ textures: { "1k": channels } })],
  }));
  t.mock.method(TextureLoader.prototype, "loadAsync", async () => new Texture());
  const floors = await FloorMaterialLibrary.load(url.href);
  const early: Texture[] = [];
  await floors.preloadAllTextures("1k", { onTexture: texture => early.push(texture) });
  const material = floors.createStandardMaterial("test_floor", "1k");
  assert.equal(early.length, 3);
  assert.equal(material.aoMap?.format, RGFormat);
  assert.equal(material.normalMap?.format, RGBAFormat);
  assert.equal(material.map?.format, RGBAFormat);
  assert.notEqual(material.map?.colorSpace, material.normalMap?.colorSpace);
  assert.equal(early.includes(material.aoMap!), true);
});

test("wall finishes share RG8 only when every consumer can discard blue and alpha", () => {
  const wall = (mask: Texture) => {
    const material = new MeshStandardMaterial({ aoMap: mask, roughnessMap: mask, metalnessMap: mask, metalness: 0 });
    material.userData.wallAlbedoBoost = 1;
    return material;
  };
  const matte = new Texture(), mixed = new Texture(), normal = new Texture(), cutout = new Texture();
  const first = wall(matte), second = wall(matte), metal = wall(mixed), stone = wall(mixed);
  const aliased = wall(normal), clipped = wall(cutout);
  metal.metalness = .01;
  const other = new MeshStandardMaterial({ normalMap: normal, map: cutout });
  compactWallMasks(new Set([metal, first, second, stone, aliased, clipped, other]));
  assert.equal(first.aoMap?.format, RGFormat);
  assert.equal(first.aoMap?.source, matte.source);
  assert.equal(first.aoMap, second.roughnessMap);
  assert.equal(first.aoMap, second.metalnessMap);
  assert.equal(matte.format, RGBAFormat, "keep the original available to a later metallic wall");
  assert.equal(aliased.aoMap, normal);
  assert.equal(clipped.aoMap, cutout);
  assert.equal(stone.aoMap, mixed);
  assert.equal(metal.metalnessMap?.format, RGBAFormat);
});

test("production manifests expose truthful 1k QA variants and distinct facade families", () => {
  const floors = parseFloorMaterialManifest(readJson(FLOOR_MANIFEST_URL));
  const walls = parseWallMaterialManifest(readJson(WALL_MANIFEST_URL));

  for (const floor of floors) {
    const oneK = resolveFloorTextureSetForQuality(floor.textures, "1k", false);
    assert.equal(oneK.quality, "1k", `${floor.id} would upscale the 1k QA profile`);
  }
  for (const wall of walls) {
    const oneK = resolveWallTextureSetForQuality(wall.textures, "1k", false);
    assert.equal(oneK.quality, "1k", `${wall.id} would upscale the 1k QA profile`);
  }

  const v3WallIds = [
    "ph_sandstone_blocks_05",
    "ph_lime_plaster_sun",
    "ph_aged_plaster_ochre",
  ];
  assert.equal(v3WallIds.filter((id) => walls.some((entry) => entry.id === id)).length, 3);
  const limestone = walls.find((entry) => entry.id === "ph_sandstone_blocks_05");
  assert.ok(limestone);
  const limestone2k = limestone.textures["2k"];
  assert.ok(limestone2k);
  assert.match(limestone2k.albedo, /sandstone_blocks_05_diff_2k/);
  assert.doesNotMatch(limestone2k.albedo, /rustic_stone_wall_02/);

  const lime = walls.find((entry) => entry.id === "ph_lime_plaster_sun");
  const ochre = walls.find((entry) => entry.id === "ph_aged_plaster_ochre");
  assert.ok(lime);
  assert.ok(ochre);
  for (const entry of [limestone, lime, ochre]) {
    assert.ok(entry.tileSizeM > 0);
    assert.ok((entry.normalScale ?? 0) >= 0 && (entry.normalScale ?? 0) <= 1);
    assert.ok((entry.aoIntensity ?? 0) >= 0 && (entry.aoIntensity ?? 0) <= 1);
    assert.ok((entry.roughness ?? 0) >= 0 && (entry.roughness ?? 0) <= 1);
  }
  assert.notEqual(limestone.tintHex, lime.tintHex);
  assert.notEqual(lime.tintHex, ochre.tintHex);
  assert.notEqual(ochre.tintHex, limestone.tintHex);
  assert.notEqual(limestone2k.albedo, lime.textures["2k"]?.albedo);
  assert.notEqual(lime.textures["2k"]?.albedo, ochre.textures["2k"]?.albedo);
});

test("court limestone uses the authored flagstone family with honest quality fallback", () => {
  const floors = parseFloorMaterialManifest(readJson(FLOOR_MANIFEST_URL));
  const court = floors.find((entry) => entry.id === "court_limestone_flags_01");
  const lane = floors.find((entry) => entry.id === "large_sandstone_blocks_01");
  assert.ok(court);
  assert.ok(lane);

  for (const quality of ["1k", "2k"] as const) {
    const courtSet = court.textures[quality];
    assert.ok(courtSet);
    assert.match(courtSet.albedo, /court_flagstone_01\/court_flagstone_01_diff_/);
    assert.notEqual(courtSet.albedo, lane.textures[quality]?.albedo);
  }

  assert.equal(court.textures["4k"], undefined);
  assert.equal(resolveFloorTextureSetForQuality(court.textures, "4k").quality, "2k");
});

test("R7 courts and the overlapping North-East link use the approved quiet flags", () => {
  const runtimeSpec = readJson(MAP_SPEC_URL) as {
    zones: Array<{ id: string; floorMaterialId?: string }>;
  };
  const fountain = runtimeSpec.zones.find((zone) => zone.id === "FOUNTAIN_COURT");
  const north = runtimeSpec.zones.find((zone) => zone.id === "NORTH_COURT");
  const northEastLink = runtimeSpec.zones.find((zone) => zone.id === "LINK_NORTH_EAST");
  const teaLanding = runtimeSpec.zones.find((zone) => zone.id === "TEA_LANDING");
  const spawnB = runtimeSpec.zones.find((zone) => zone.id === "SPAWN_B_COURTYARD");
  const northWestLink = runtimeSpec.zones.find((zone) => zone.id === "LINK_NORTH_WEST");
  assert.equal(fountain?.floorMaterialId, "bz04_court_limestone_flags_01");
  assert.equal(north?.floorMaterialId, "bz04_court_limestone_flags_01");
  assert.equal(
    northEastLink?.floorMaterialId,
    north?.floorMaterialId,
    "the overlapping North-East connector must not expose a checked cobblestone tongue inside North Court",
  );
  assert.equal(teaLanding?.floorMaterialId, "bz04_court_limestone_flags_01");
  assert.equal(spawnB?.floorMaterialId, "bz04_court_limestone_flags_01");
  assert.equal(
    northWestLink?.floorMaterialId,
    "bz04_large_sandstone_blocks_01",
    "the North-West connector retains its service paving beside the limestone landing",
  );

  const floors = parseFloorMaterialManifest(readJson(FLOOR_MANIFEST_URL));
  const fountainMaterial = floors.find((entry) => entry.id === fountain?.floorMaterialId);
  const northMaterial = floors.find((entry) => entry.id === north?.floorMaterialId);
  assert.ok(fountainMaterial);
  assert.ok(northMaterial);
  assert.match(fountainMaterial.textures["1k"]?.albedo ?? "", /bz06_quiet_flags-albedo/);
  assert.match(northMaterial.textures["1k"]?.albedo ?? "", /bz06_quiet_flags-albedo/);
  assert.equal(fountainMaterial.tileSizeM, northMaterial.tileSizeM);
});

test("R7 Spice and Tea Ramp limestone flags remain distinct from Caravan service paving", () => {
  const runtimeSpec = readJson(MAP_SPEC_URL) as {
    zones: Array<{ id: string; floorMaterialId?: string }>;
  };
  const spice = runtimeSpec.zones.find((zone) => zone.id === "SPICE_STREET");
  const ramp = runtimeSpec.zones.find((zone) => zone.id === "TEA_RAMP");
  const caravan = runtimeSpec.zones.find((zone) => zone.id === "CARAVAN_COURT");
  const north = runtimeSpec.zones.find((zone) => zone.id === "NORTH_COURT");
  assert.equal(spice?.floorMaterialId, "bz04_court_limestone_flags_01");
  assert.equal(ramp?.floorMaterialId, "bz04_court_limestone_flags_01");
  assert.equal(caravan?.floorMaterialId, "bz04_large_sandstone_blocks_01");
  assert.equal(north?.floorMaterialId, "bz04_court_limestone_flags_01");

  const floors = parseFloorMaterialManifest(readJson(FLOOR_MANIFEST_URL));
  const spiceMaterial = floors.find((entry) => entry.id === spice?.floorMaterialId);
  const rampMaterial = floors.find((entry) => entry.id === ramp?.floorMaterialId);
  const caravanMaterial = floors.find((entry) => entry.id === caravan?.floorMaterialId);
  const northMaterial = floors.find((entry) => entry.id === north?.floorMaterialId);
  assert.ok(spiceMaterial);
  assert.ok(rampMaterial);
  assert.ok(caravanMaterial);
  assert.ok(northMaterial);
  assert.equal(spiceMaterial.tileSizeM, 2.15);
  assert.equal(spiceMaterial.tintHex, "#ffffff"); // Calibrated albedo is not tinted twice.
  assert.equal(spiceMaterial.albedoGamma, 1);
  assert.equal(spiceMaterial.normalScale, 0.4);
  assert.equal(spiceMaterial.aoIntensity, 0.25);
  assert.match(spiceMaterial.textures["1k"]?.albedo ?? "", /bz06_quiet_flags-albedo/);
  for (const quality of ["1k", "2k"] as const) {
    assert.equal(spiceMaterial.textures[quality]?.normal,
      `./red_sandstone_pavement/red_sandstone_pavement_nor_gl_${quality}.jpg`);
    assert.equal(spiceMaterial.textures[quality]?.arm,
      `./red_sandstone_pavement/red_sandstone_pavement_arm_${quality}.jpg`);
  }
  assert.match(rampMaterial.textures["1k"]?.albedo ?? "", /bz06_quiet_flags-albedo/);
  assert.equal(spiceMaterial.tileSizeM, rampMaterial.tileSizeM);
  assert.equal(spiceMaterial.tintHex, rampMaterial.tintHex);
  assert.notEqual(spiceMaterial.textures["1k"]?.albedo, caravanMaterial.textures["1k"]?.albedo);
  assert.equal(spiceMaterial.textures["1k"]?.albedo, northMaterial.textures["1k"]?.albedo);
});

test("no-upscale resolution is isolated to QA while normal fallback behavior remains compatible", () => {
  const floor4k = {
    albedo: "./floor_diff_4k.jpg",
    normal: "./floor_nor_gl_4k.jpg",
    arm: "./floor_arm_4k.jpg",
  };
  assert.equal(
    resolveFloorTextureSetForQuality({ "4k": floor4k }, "1k").quality,
    "4k",
    "normal gameplay must preserve its existing best-available fallback",
  );
  assert.throws(
    () => resolveFloorTextureSetForQuality({ "4k": floor4k }, "1k", false),
    /equal-or-lower/,
  );

  const wall2k = {
    albedo: "./wall_diff_2k.jpg",
    normal: "./wall_nor_gl_2k.jpg",
    arm: "./wall_arm_2k.jpg",
  };
  assert.equal(
    resolveWallTextureSetForQuality({ "2k": wall2k }, "1k").quality,
    "2k",
    "normal gameplay must preserve its existing best-available fallback",
  );
  assert.throws(
    () => resolveWallTextureSetForQuality({ "2k": wall2k }, "1k", false),
    /equal-or-lower/,
  );
});

test("rough pine timber is a licensed, dimensioned 1k material with deliberate quality fallback", () => {
  const walls = parseWallMaterialManifest(readJson(WALL_MANIFEST_URL));
  const timber = walls.find((entry) => entry.id === "ph_rough_pine_door");
  assert.ok(timber);
  assert.equal(timber.tileSizeM, 2);
  assert.deepEqual(Object.keys(timber.textures), ["1k"]);
  assert.equal(timber.source?.provider, "Poly Haven");
  assert.equal(timber.source?.assetId, "rough_pine_door");
  assert.equal(timber.source?.license, "CC0");
  assert.deepEqual(timber.source?.nativeDimensionsM, { width: 2, height: 2 });
  assert.equal(timber.source?.downloadedResolution, "1k");

  const oneK = timber.textures["1k"];
  assert.ok(oneK);
  assert.deepEqual(resolveWallTextureSetForQuality(timber.textures, "2k").textures, oneK);
  assert.equal(md5(new URL(oneK.albedo, WALL_MANIFEST_URL)), timber.source?.md5.albedo);
  assert.equal(md5(new URL(oneK.normal, WALL_MANIFEST_URL)), timber.source?.md5.normal);
  assert.equal(md5(new URL(oneK.arm, WALL_MANIFEST_URL)), timber.source?.md5.arm);

  const shaderProfile = resolveWallShaderProfile(timber.id, "detail");
  assert.ok((shaderProfile.macroColorAmplitude ?? 1) <= 0.02);
  assert.ok((shaderProfile.dirtDarken ?? 1) <= 0.05);
});

test("plaster shader profiles author localized wear without contaminating timber or trim", () => {
  const sunWashed = resolveWallShaderProfile("ph_lime_plaster_sun", "wall");
  const aged = resolveWallShaderProfile("ph_aged_plaster_ochre", "wall");
  const timber = resolveWallShaderProfile("ph_rough_pine_door", "wall");
  const trim = resolveWallShaderProfile("ph_band_lime_soft", "detail");

  for (const plaster of [sunWashed, aged]) {
    assert.equal(plaster.localizedWearEnabled, true);
    assert.ok((plaster.wearStreakStrength ?? 0) >= 0.1);
    assert.ok((plaster.wearChipStrength ?? 0) >= 0.1);
    assert.ok((plaster.wearRepairStrength ?? 0) >= 0.13);
    assert.ok((plaster.wearRoughnessBoost ?? 0) >= 0.12);
  }
  assert.notEqual(
    sunWashed.wearRepairColor,
    aged.wearRepairColor,
    "sun-washed and aged plaster collapsed to one repair tone",
  );
  assert.equal(timber.localizedWearEnabled, undefined);
  assert.equal(trim.localizedWearEnabled, undefined);

  assert.equal(resolveAuthoredWallShaderProfile("ph_lime_plaster_sun").localizedWearEnabled, true);
  assert.equal(resolveAuthoredWallShaderProfile("ph_rough_pine_door").localizedWearEnabled, undefined);
  assert.equal(resolveAuthoredWallShaderProfile("ph_band_lime_soft").localizedWearEnabled, undefined);
});

test("aged kit hardware uses a licensed, dimensioned 1k PBR material", () => {
  const walls = parseWallMaterialManifest(readJson(WALL_MANIFEST_URL));
  const metal = walls.find((entry) => entry.id === "ph_rusty_metal_02");
  assert.ok(metal);
  assert.equal(metal.tileSizeM, 1);
  assert.deepEqual(Object.keys(metal.textures), ["1k"]);
  assert.equal(metal.source?.provider, "Poly Haven");
  assert.equal(metal.source?.assetId, "rusty_metal_02");
  assert.equal(metal.source?.license, "CC0");
  assert.deepEqual(metal.source?.nativeDimensionsM, { width: 1, height: 1 });
  assert.equal(metal.source?.downloadedResolution, "1k");

  const oneK = metal.textures["1k"];
  assert.ok(oneK);
  assert.deepEqual(resolveWallTextureSetForQuality(metal.textures, "2k").textures, oneK);
  assert.equal(md5(new URL(oneK.albedo, WALL_MANIFEST_URL)), metal.source?.md5.albedo);
  assert.equal(md5(new URL(oneK.normal, WALL_MANIFEST_URL)), metal.source?.md5.normal);
  assert.equal(md5(new URL(oneK.arm, WALL_MANIFEST_URL)), metal.source?.md5.arm);
});

test("painted kit timber uses a licensed, dimensioned 1k PBR material", () => {
  const walls = parseWallMaterialManifest(readJson(WALL_MANIFEST_URL));
  const timber = walls.find((entry) => entry.id === "ph_worn_planks");
  assert.ok(timber);
  assert.equal(timber.tileSizeM, 1.4);
  assert.deepEqual(Object.keys(timber.textures), ["1k"]);
  assert.equal(timber.source?.provider, "Poly Haven");
  assert.equal(timber.source?.assetId, "worn_planks");
  assert.equal(timber.source?.license, "CC0");
  assert.deepEqual(timber.source?.nativeDimensionsM, { width: 1.4, height: 1.4 });
  assert.equal(timber.source?.downloadedResolution, "1k");

  const oneK = timber.textures["1k"];
  assert.ok(oneK);
  assert.deepEqual(resolveWallTextureSetForQuality(timber.textures, "2k").textures, oneK);
  assert.equal(md5(new URL(oneK.albedo, WALL_MANIFEST_URL)), timber.source?.md5.albedo);
  assert.equal(md5(new URL(oneK.normal, WALL_MANIFEST_URL)), timber.source?.md5.normal);
  assert.equal(md5(new URL(oneK.arm, WALL_MANIFEST_URL)), timber.source?.md5.arm);
});

test("floor manifest rejects out-of-range authored values instead of clamping", () => {
  assert.throws(
    () => parseFloorMaterialManifest({ materials: [floorEntry({ tileSizeM: 0.01 })] }),
    /expected number in range/,
  );
  assert.throws(
    () => parseFloorMaterialManifest({ materials: [floorEntry({ normalScale: 1.1 })] }),
    /expected number in range/,
  );
});

test("wall manifest rejects invalid values and duplicate ids", () => {
  assert.throws(
    () => parseWallMaterialManifest({ materials: [wallEntry({ tintHex: "ochre" })] }),
    /expected #RRGGBB/,
  );
  assert.throws(
    () => parseWallMaterialManifest({ materials: [wallEntry(), wallEntry()] }),
    /duplicate material id/,
  );
  assert.throws(
    () => parseWallMaterialManifest({
      materials: [wallEntry({
        source: {
          provider: "Poly Haven",
          assetId: "test_wall",
          url: "https://polyhaven.com/a/test_wall",
          license: "proprietary",
          nativeDimensionsM: { width: 2, height: 2 },
          downloadedResolution: "1k",
          md5: {
            albedo: "00000000000000000000000000000000",
            normal: "00000000000000000000000000000000",
            arm: "00000000000000000000000000000000",
          },
        },
      })],
    }),
    /must declare CC0/,
  );
});
