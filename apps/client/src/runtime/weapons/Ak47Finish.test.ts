import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  Group, Matrix4, Mesh, MeshPhysicalMaterial, MeshStandardMaterial, PerspectiveCamera, Scene, ShaderLib,
  SkinnedMesh, Texture, Triangle, Vector3, type Object3D, type WebGLRenderer,
} from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { applyFirstPersonFinish, fitUniform } from "./Ak47Finish";

async function loadModel() {
  const bytes = readFileSync(new URL("../../../public/assets/models/weapons/ak47-next/ak47.glb", import.meta.url));
  const loader = new GLTFLoader().register(() => ({ name: "HeadlessTextures", loadTexture: async () => new Texture() }));
  const { scene } = await loader.parseAsync(Uint8Array.from(bytes).buffer, "");
  return scene;
}

test("the installed gloves share a stitched draw per hand and keep the bonded kit lighter", async () => {
  const scene = await loadModel();
  const counts = () => ({ draws: 0, vertices: 0, triangles: 0 });
  const thread = counts(), cloth = counts();
  scene.traverse(mesh => {
    if (!(mesh instanceof SkinnedMesh)) return;
    assert.ok(mesh.material instanceof MeshStandardMaterial);
    const cost = mesh.material.name === "Waxed flax stitching" ? thread : cloth;
    const positions = mesh.geometry.getAttribute("position"), indices = mesh.geometry.index;
    assert.ok(indices);
    cost.draws++;
    cost.vertices += positions.count;
    cost.triangles += indices.count / 3;
    if (cost === thread) {
      // Projecting both edges of the stitch onto a narrow cuff seam used
      // to leave collapsed triangles. Check the exported area in mm².
      const face = new Triangle();
      for (let i = 0; i < indices.count; i += 3) {
        face.a.fromBufferAttribute(positions, indices.getX(i));
        face.b.fromBufferAttribute(positions, indices.getX(i + 1));
        face.c.fromBufferAttribute(positions, indices.getX(i + 2));
        assert.ok(face.getArea() * 1e6 > .005, mesh.name + " has a collapsed stitch");
      }
    }
  });
  assert.equal(thread.draws, 2);
  assert.ok(thread.triangles > 0 && thread.triangles < 9000);
  // The SMG hides the waxed seams. Count the common mesh separately so
  // moving detail from the seams to the cuffs cannot mask an SMG regression.
  assert.ok(cloth.draws <= 30 && cloth.vertices < 62000 && cloth.triangles < 92000, JSON.stringify(cloth));
  assert.ok(cloth.vertices + thread.vertices < 75000 && cloth.triangles + thread.triangles < 100000);
});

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

test("cloth contact tracks the displayed magazine through the exchange, hidden interval and kit change", async () => {
  const root = await loadModel();
  const rig = root.getObjectByName("AK47_Rig")!;
  const old = root.getObjectByName("Magazine")!, fresh = root.getObjectByName("MagazineSpare")!;
  const glove = root.getObjectByName("L_GloveAndForearm")!;
  assert.ok(glove instanceof SkinnedMesh && glove.material instanceof MeshStandardMaterial);
  const { clothing } = applyFirstPersonFinish(root);
  const kit = fitUniform(clothing, new Texture(), root);
  const scene = new Scene(), camera = new PerspectiveCamera();
  scene.add(root, camera);
  camera.position.set(-3, .92, 1.74);
  camera.rotation.set(.3, .87, -.2);
  root.scale.setScalar(.9);
  rig.rotation.set(.21, -.14, .75);
  const info = { render: { frame: 0 } };
  const renderer = { info } as WebGLRenderer;
  const material = glove.material;
  const shader = { ...ShaderLib.standard, uniforms: {} } as Parameters<typeof material.onBeforeCompile>[0];
  material.onBeforeCompile(shader, renderer);
  const rendered = (part?: Object3D) => {
    info.render.frame++;
    scene.updateMatrixWorld(true);
    material.onBeforeRender(renderer, scene, camera, glove.geometry, glove, root);
    const local = (object: Object3D, uniform: string) => {
      const transform = shader.uniforms[uniform]!.value;
      assert.ok(transform instanceof Matrix4);
      return new Vector3(.02, -.08, .01).applyMatrix4(object.matrixWorld)
        .applyMatrix4(camera.matrixWorldInverse).applyMatrix4(transform);
    };
    const point = new Vector3(.02, -.08, .01);
    assert.ok(local(rig, "viewToGun").distanceTo(point) < 1e-6);
    if (part) assert.ok(local(part, "viewToMagazine").distanceTo(point) < 1e-6);
    else assert.ok(local(rig, "viewToMagazine").length() > 1, "parked magazine still shadows glove");
  };
  rendered(old);
  old.scale.setScalar(.0005);
  rendered();
  fresh.scale.setScalar(1);
  fresh.position.set(-.17, -.12, -.04);
  fresh.rotation.z = -.64;
  rendered(fresh);
  for (const id of [1, 2]) {
    kit.value = id;
    const box = new Group();
    box.name = "Box magazine";
    box.position.set(.05, -.21 * id, -.02);
    rig.add(box);
    rendered(box);
    box.visible = false;
    rendered();
    box.removeFromParent();
  }
  kit.value = 0;
  old.scale.setScalar(1);
  fresh.scale.setScalar(.0005);
  rendered(old);
});
