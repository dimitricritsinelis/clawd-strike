import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Mesh, MeshPhysicalMaterial, MeshStandardMaterial, Texture } from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { applyFirstPersonFinish } from "./Ak47Finish";

async function loadModel() {
  const bytes = readFileSync(new URL("../../../public/assets/models/weapons/ak47-next/ak47.glb", import.meta.url));
  const loader = new GLTFLoader().register(() => ({ name: "HeadlessTextures", loadTexture: async () => new Texture() }));
  const { scene } = await loader.parseAsync(Uint8Array.from(bytes).buffer, "");
  return scene;
}

test("the installed glove keeps its idle occlusion and shares atlas data across different finishes", async () => {
  const scene = await loadModel();
  const surface = (name: string): MeshStandardMaterial => {
    const mesh = scene.getObjectByName(name);
    assert.ok(mesh instanceof Mesh && mesh.material instanceof MeshStandardMaterial, name);
    return mesh.material;
  };

  const glove = surface("L_GloveAndForearm");
  const idleHook = () => {};
  glove.onBeforeCompile = idleHook;
  const sleeve = surface("Tailored_ripstop_sleeve");
  const held = surface("Magazine_Surfaces");
  const originalHook = held.onBeforeCompile;

  applyFirstPersonFinish(scene);
  assert.equal(surface("L_GloveAndForearm"), glove);
  assert.equal(glove.onBeforeCompile, idleHook);
  assert.notEqual(held.onBeforeCompile, originalHook, "moving contact shading installed");
  const leather = surface("Dorsal_reinforcement");
  const palm = surface("Palm_heel_suede_overlay");
  assert.equal(surface("R_Dorsal_reinforcement"), leather);
  assert.ok(leather.roughness < palm.roughness && palm.roughness < sleeve.roughness);
  assert.ok(leather instanceof MeshPhysicalMaterial && palm instanceof MeshPhysicalMaterial);
  assert.ok(palm.specularIntensity < leather.specularIntensity, "the palm print stays more matte than the back");
  for (const map of ["map", "normalMap", "roughnessMap", "aoMap"] as const) {
    assert.ok(palm[map]);
    assert.equal(leather[map], palm[map], map);
  }

  // The right fingers rest against a different surface from the left.
  // Keep their local contact bake off the shared atlas.
  const right = scene.getObjectByName("R_Palm_heel_suede_overlay");
  assert.ok(right instanceof Mesh);
  const rightPalm = surface(right.name);
  assert.equal(rightPalm.map, palm.map);
  assert.equal(rightPalm.vertexColors, true);
  assert.equal(palm.vertexColors, false);
  for (const name of ["Tailored_ripstop_sleeve", "L_GloveAndForearm", "Dorsal_reinforcement"]) {
    const mesh = scene.getObjectByName(name);
    assert.ok(mesh instanceof Mesh);
    const fold = mesh.geometry.getAttribute("clothFold");
    assert.ok(fold.normalized && fold.array instanceof Int8Array, "one signed byte per vertex");
    assert.equal(fold.count, mesh.geometry.getAttribute("position").count);
    const range = Array.from({ length: fold.count }, (_, i) => fold.getX(i));
    assert.ok(Math.min(...range) < -.5 && Math.max(...range) > .5, name + " has ridges and valleys");
  }
  const colors = right.geometry.getAttribute("color");
  const values = Array.from({ length: colors.count }, (_, i) => colors.getX(i));
  assert.ok(Math.min(...values) < .5 && Math.max(...values) > .9, "both contact and exposed cloth");
});

test("the camera-facing panel fills its own atlas and retains moving contact shade", async () => {
  const scene = await loadModel();
  const surfaces = scene.getObjectByName("AK47_Rig_Surfaces");
  assert.ok(surfaces);
  const find = (name: string) => {
    const mesh = surfaces.children.find(child => child instanceof Mesh && child.material.name === name);
    assert.ok(mesh instanceof Mesh && mesh.material instanceof MeshStandardMaterial, name);
    return mesh;
  };
  const panel = find("Brushed graphite panel");
  const trim = find("Satin graphite trim");
  const body = find("Material_44");
  const original = panel.material.onBeforeCompile;
  const trimOriginal = trim.material.onBeforeCompile;
  applyFirstPersonFinish(scene);
  assert.notEqual(panel.material.onBeforeCompile, original);
  assert.notEqual(trim.material.onBeforeCompile, trimOriginal);
  for (const map of ["map", "normalMap", "roughnessMap"] as const) {
    assert.ok(panel.material[map]);
    assert.notEqual(panel.material[map], body.material[map], map);
    assert.ok(trim.material[map]);
    assert.notEqual(trim.material[map], body.material[map], map);
    assert.notEqual(trim.material[map], panel.material[map], map);
  }
  // Reverting to the old UV strip puts all the detail into the top 6%.
  const uv = panel.geometry.getAttribute("uv");
  const rows = Array.from({ length: uv.count }, (_, i) => uv.getY(i));
  assert.ok(Math.max(...rows) - Math.min(...rows) > .8, "panel uses most of its own vertical resolution");
});
