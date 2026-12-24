import test from "node:test";
import assert from "node:assert/strict";
import { BoxGeometry, Mesh, MeshBasicMaterial, PerspectiveCamera, Scene, Texture, type WebGLRenderer } from "three";
import { collectSceneTextures, uploadTexturesInBatches } from "./sceneReadiness";

test("the spawn view uploads first, including a texture also referenced behind the camera", () => {
  const scene = new Scene();
  const camera = new PerspectiveCamera(60, 1, .1, 100);
  const far = new Texture(), shared = new Texture(), front = new Texture();
  for (const [z, map] of [[3, far], [3, shared], [-3, front], [-3, shared]] as const) {
    const mesh = new Mesh(new BoxGeometry(), new MeshBasicMaterial({ map }));
    mesh.position.z = z;
    scene.add(mesh);
  }
  scene.updateMatrixWorld();
  camera.updateMatrixWorld();
  assert.deepEqual(collectSceneTextures(scene, camera), [front, shared, far]);
});

test("uploads stop after cancelling a preparation and keep the first texture on the normal path", async t => {
  let time = 0;
  t.mock.method(performance, "now", () => time);
  const textures = [new Texture(), new Texture(), new Texture()];
  const uploaded: Texture[] = [];
  const renderer = { initTexture: (texture: Texture) => { uploaded.push(texture); time += 8; } } as unknown as WebGLRenderer;
  const controller = new AbortController();
  const pending = uploadTexturesInBatches(renderer, textures, controller.signal);
  assert.deepEqual(uploaded, textures.slice(0, 1));
  controller.abort();
  await assert.rejects(pending, { name: "AbortError" });
  uploaded.length = 0;
  assert.equal(await uploadTexturesInBatches(renderer, textures), 3);
  assert.deepEqual(uploaded, textures);
});
