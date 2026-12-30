import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Data3DTexture, Group, Mesh, MeshStandardMaterial, PlaneGeometry, ShaderLib } from "three";
import { applySurfaceWeathering, classifySurfaceMaterial } from "../../render/materials/surfaceWeathering";
import { Batches, buildStreetAtmosphere, clothGrid, STREET_ATMOSPHERE } from "./buildStreetAtmosphere";
import { dressDistricts } from "./buildDistricts";

type Surface = { rect: { x: number; y: number; w: number; h: number } };
const runtimeSpec = JSON.parse(readFileSync(new URL("../../../../public/maps/bazaar-map/map_spec.json", import.meta.url), "utf8")) as {
  traversalSurfaces: Surface[];
};

test("Surface weathering classifies by material kind, not by unit name", () => {
  assert.equal(classifySurfaceMaterial("bz10_textile_plaster", false), "plaster");
  assert.equal(classifySurfaceMaterial("bz11_rug_timber", false), "timber");
  assert.equal(classifySurfaceMaterial("bz10_textile_cloth", false), null);
  assert.equal(classifySurfaceMaterial("bz04_levantine_rug_project_original", false), null);
  assert.equal(classifySurfaceMaterial("bz12_stock_ceramic_pot", false), null);
  assert.equal(classifySurfaceMaterial("ph_bz04_painted_plaster_warm", false), "plaster");
  assert.equal(classifySurfaceMaterial("ph_bz04_stone_trim_sandstone", false), "masonry");
  assert.equal(classifySurfaceMaterial("bz04_craft_dark_iron", false), null);
  assert.equal(classifySurfaceMaterial("anything", true), "floor");
});

test("Street atmosphere records keep the BZ-04 clearance contract", () => {
  for (const a of STREET_ATMOSPHERE.awnings) {
    assert.ok(a.frontZ - a.valanceM >= 2.45 - 1e-6, `${a.id} valance below 2.45 m`);
  }
  for (const c of STREET_ATMOSPHERE.clutter) {
    assert.ok(c.projectionM <= 0.3 + 1e-6, `${c.id} projects ${c.projectionM} m`);
  }
  const floorUnder = (x: number, y: number): boolean => runtimeSpec.traversalSurfaces.some(({ rect }) => (
    x >= rect.x - 0.3 && x <= rect.x + rect.w + 0.3 && y >= rect.y - 0.3 && y <= rect.y + rect.h + 0.3
  ));
  for (const p of STREET_ATMOSPHERE.palms) {
    assert.ok(!floorUnder(p.pos[0], p.pos[1]), `${p.id} stands on playable floor`);
  }
  for (const s of STREET_ATMOSPHERE.spans) {
    const lowest = Math.min(s.a[2], s.b[2]) - s.sagM - s.dropM;
    assert.ok(lowest >= 4.2 - 1e-6, `${s.id} hangs to ${lowest.toFixed(2)} m`);
  }
});

test("Street atmosphere builds render-only merged meshes", () => {
  const root = buildStreetAtmosphere({
    seed: 7,
    wallMaterials: null,
    wallQuality: "1k",
    palmQuality: "1k",
    floorTopY: 0,
    data: { ...STREET_ATMOSPHERE, palms: [] },
  });
  const meshes: Mesh[] = [];
  root.traverse((node) => {
    if ((node as Mesh).isMesh) meshes.push(node as Mesh);
  });
  assert.ok(meshes.length >= 8, "expected one merged mesh per material family");
  for (const mesh of meshes) {
    assert.equal(mesh.userData.renderOnly, true);
    const position = mesh.geometry.getAttribute("position");
    for (let i = 0; i < position.count; i += 1) {
      assert.ok(Number.isFinite(position.getX(i)) && Number.isFinite(position.getY(i)) && Number.isFinite(position.getZ(i)));
    }
  }
});

test("installed cloth and lanterns share a bounded breeze with stationary attachment points", () => {
  const breezeTime = { value: 0 };
  const root = buildStreetAtmosphere({
    seed: 7, wallMaterials: null, wallQuality: "1k", palmQuality: "1k", floorTopY: 0,
    data: { ...dressDistricts(STREET_ATMOSPHERE), palms: [] }, breezeTime,
  });
  const moving = new Set<string>();
  root.traverse(mesh => {
    if (!(mesh instanceof Mesh)) return;
    const position = mesh.geometry.getAttribute("position");
    const breeze = mesh.geometry.getAttribute("breeze");
    if (!breeze) return;
    moving.add(mesh.name);
    const shader = { ...ShaderLib.standard, uniforms: {} as Record<string, unknown> };
    assert.ok(mesh.material instanceof MeshStandardMaterial);
    mesh.material.onBeforeCompile(shader as never, {} as never);
    assert.equal(shader.uniforms.uBreezeS, breezeTime);
    assert.match(shader.vertexShader, /transformed \+= breeze.xyz/);
    assert.match(shader.vertexShader, /smoothstep\(0\., \.75, uBreezeS\)/);
    assert.equal(position.count, breeze.count);
    let peak = 0, pinned = 0;
    for (let i = 0; i < breeze.count; i++) {
      const travel = Math.hypot(breeze.getX(i), breeze.getY(i), breeze.getZ(i));
      assert.ok(Number.isFinite(breeze.getW(i)));
      if (travel < 1e-6) pinned++;
      peak = Math.max(peak, travel);
    }
    assert.ok(peak > .005 && peak <= (mesh.name === "r8-cloth" ? .085 : .035), mesh.name);
    if (mesh.name === "r8-cloth" || mesh.name === "r8-iron") assert.ok(pinned > 0);
  });
  assert.deepEqual(moving, new Set(["r8-cloth", "r8-iron", "r8-brass", "r8-pierced", "r8-glass"]));
});

test("desktop roof haze uses the existing fog depth only after world placement", () => {
  function compile(desktop: boolean) {
    const material = new MeshStandardMaterial();
    material.name = "bz10_textile_plaster";
    applySurfaceWeathering(new Mesh(undefined, material), desktop
      ? { indirectLight: { sky: new Data3DTexture(), fragment: "" } } : {});
    const shader = { ...ShaderLib.standard, uniforms: {} };
    material.onBeforeCompile(shader as never, {} as never);
    return shader;
  }
  const desktop = compile(true);
  const depth = desktop.vertexShader.indexOf("vFogDepth +=");
  assert.ok(depth > desktop.vertexShader.indexOf("#include <fog_vertex>"));
  assert.ok(depth > desktop.vertexShader.indexOf("vR8World ="));
  assert.match(desktop.vertexShader, /clamp\(\(vR8World.y - 4.0\)/);
  assert.equal(desktop.fragmentShader.match(/#include <fog_fragment>/g)?.length, 1);
  assert.doesNotMatch(compile(false).vertexShader, /vFogDepth \+=/);
});

test("mineral highlights reuse the installed detail normal after the roughness map", () => {
  const material = new MeshStandardMaterial();
  material.name = "ph_bz04_stone_trim_sandstone";
  applySurfaceWeathering(new Mesh(undefined, material), {});
  const shader = { ...ShaderLib.standard, uniforms: {} };
  material.onBeforeCompile(shader as never, {} as never);
  const text = shader.fragmentShader;
  assert.equal(text.match(/texture2D\(uR8DetailNormal/g)?.length, 1);
  assert.ok(text.indexOf("roughnessFactor + nearGrain") > text.indexOf("#include <roughnessmap_fragment>"));
});

test("Market dressing touches stay few, shallow below head height and on their counters", () => {
  const market = STREET_ATMOSPHERE.market!;
  assert.ok(market, "market records are present");
  assert.ok(market.wallArt.length > 0 && market.wallArt.length <= 30, `${market.wallArt.length} wall pieces`);
  assert.ok(market.lanterns.length <= 8 && market.counterGoods.length <= 24);
  for (const a of market.wallArt) {
    const bottom = a.zTop - a.heightM;
    if (bottom < 2.2) assert.ok(a.projectionM <= 0.3 + 1e-6, `${a.id} projects ${a.projectionM} m at ${bottom.toFixed(2)} m`);
  }
  for (const c of market.lanterns) assert.ok(c.bottomAboveFloorM >= 2.2 - 1e-6, `${c.id} hangs to ${c.bottomAboveFloorM} m`);
  for (const g of market.counterGoods) assert.ok(g.projectionM <= g.counterFrontM + 1e-6, `${g.id} overhangs its counter`);
  // Market materials are finishes of their own; the wall weathering must skip them.
  for (const name of ["r8_market_rug", "r8_market_tile", "r8_market_brass", "r8_market_lantern", "r8_market_glass", "r8_market_stock", "r8_market_ceramic", "r8_market_sack", "r8_market_iron"]) {
    assert.equal(classifySurfaceMaterial(name, false), null, name);
  }
});

test("both awning corners join the cloth, side panel and moving hem at the bar", () => {
  const root = buildStreetAtmosphere({
    seed: 7, wallMaterials: null, wallQuality: "1k", palmQuality: "1k", floorTopY: 0,
    breezeTime: { value: 1 },
    data: {
      mapId: "bazaar-map", wallKit: [], rooftop: [], spans: [], decals: [], clutter: [], palms: [],
      awnings: [{ id: "weaver", center: [0, 0], inward: [0, 1], widthM: 3, depthM: 1.74,
        topZ: 3.46, frontZ: 2.865, valanceM: .243, color: "#316569", stripe: "#48887a", scallop: true }],
    },
  });
  const cloth = root.getObjectByName("r8-cloth");
  assert.ok(cloth instanceof Mesh);
  const p = cloth.geometry.getAttribute("position"), breeze = cloth.geometry.getAttribute("breeze");
  for (const x of [-1.5, 1.5]) {
    const edge = Array.from({ length: p.count }, (_, i) => i)
      .filter(i => p.getX(i) === x && p.getZ(i) > 1.7);
    const top = edge.filter(i => Math.abs(p.getY(i) - 2.865) < 1e-5);
    assert.equal(top.length, 3);
    assert.equal(new Set(edge.map(i => p.getZ(i))).size, 1);
    const bottom = Math.min(...edge.map(i => p.getY(i)));
    assert.equal(edge.filter(i => p.getY(i) === bottom).length, 2);
    for (const i of edge) assert.ok(Math.hypot(breeze.getX(i), breeze.getY(i), breeze.getZ(i)) < 1e-6);
  }
});

test("the weave follows the measured length around a folded lip after batching", () => {
  const panel = new PlaneGeometry(.4, .6, 1, 2);
  const p = panel.getAttribute("position");
  for (let i = 4; i < 6; i++) p.setXYZ(i, p.getX(i), 0, .15);
  panel.computeVertexNormals();
  const batches = new Batches();
  batches.add("cloth", clothGrid(panel, 2).translate(23, 1, 55));
  const root = new Group();
  batches.build(root, { cloth: new MeshStandardMaterial() }, new Set());
  const sheet = root.children[0];
  assert.ok(sheet instanceof Mesh);
  const uv = sheet.geometry.getAttribute("uv");
  assert.equal(uv.getX(0), uv.getX(4));
  assert.equal(uv.getX(1), uv.getX(5));
  assert.ok(uv.getX(1) > uv.getX(0));
  const long = uv.getY(0) - uv.getY(2), short = uv.getY(2) - uv.getY(4);
  assert.ok(short > 0 && Math.abs(long / short - 2) < 1e-5);
});
