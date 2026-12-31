import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  AnimationMixer, BackSide, BoxGeometry, DoubleSide, InstancedMesh, Matrix4, Mesh, MeshBasicMaterial,
  PerspectiveCamera, PlaneGeometry, Scene, SkinnedMesh, Texture, Vector3, type Intersection,
} from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { PerceptionRaycaster } from "./perceptionHits";
import { EnemyManager } from "./EnemyManager";
import { EnemyController } from "./EnemyController";
import { EnemyVisual } from "./EnemyVisual";
import { WorldColliders } from "../sim/collision/WorldColliders";

function comparable(hit: Intersection) {
  return [hit.object.id, hit.distance, hit.faceIndex, hit.face?.materialIndex, hit.instanceId];
}

test("perception matches Three across merged cover, sides, clipping, instances and draw ranges", () => {
  const ray = new PerceptionRaycaster(new Vector3(0, 0, 5), new Vector3(0, 0, -1), .1, 10);
  const plane = new PlaneGeometry(8, 4, 32, 24);
  const cover = new Mesh(plane, new MeshBasicMaterial());
  cover.scale.set(1.5, .7, 1);
  cover.rotation.y = .36;
  const rear = new Mesh(plane.toNonIndexed(), new MeshBasicMaterial({ side: DoubleSide }));
  rear.position.z = -2;
  const instances = new InstancedMesh(new BoxGeometry(), new MeshBasicMaterial(), 2);
  instances.setMatrixAt(0, new Matrix4().makeTranslation(1, 0, 2));
  instances.setMatrixAt(1, new Matrix4().makeTranslation(2, 0, 1));
  const ignored = new Mesh(plane, new MeshBasicMaterial());
  ignored.raycast = () => {};
  const meshes = [cover, rear, instances, ignored];
  for (const mesh of meshes) mesh.updateMatrixWorld();
  const compare = () => {
    const expected = ray.intersectObjects(meshes, false).map(comparable);
    assert.deepEqual(ray.perceptionHits(meshes).map(comparable), expected);
    return expected;
  };
  assert.ok(compare().length >= 2);
  for (let i = 0; i < 30; i++) {
    ray.ray.origin.set(i * .21 - 3, Math.sin(i * .42), 5);
    compare();
  }
  ray.ray.origin.set(1, .2, 5);
  cover.material.side = BackSide;
  compare();
  cover.material.side = DoubleSide;
  plane.setDrawRange(192, 384);
  compare();
  plane.setDrawRange(0, Infinity);
  ray.near = 4;
  ray.far = 6;
  assert.equal(compare().length, 1);
  plane.translate(12, 0, 0);
  assert.equal(compare().length, 0);
  plane.translate(-12, 0, 0);
  assert.equal(compare().length, 1);
  plane.index!.array.reverse();
  plane.index!.needsUpdate = true;
  compare();
  cover.layers.set(2);
  assert.equal(compare().length, 0);
});

test("perception samples both installed Raider skins once per indexed vertex and follows each live pose", async () => {
  const bytes = readFileSync(new URL("../../../public/assets/models/characters/enemy_raider_next/raider.glb", import.meta.url));
  const loader = new GLTFLoader().register(() => ({ name: "HeadlessTextures", loadTexture: async () => new Texture() }));
  const { scene, animations } = await loader.parseAsync(Uint8Array.from(bytes).buffer, "");
  const mixer = new AnimationMixer(scene);
  mixer.clipAction(animations[0]!).play();
  const ray = new PerceptionRaycaster(new Vector3(0, 1.2, 4), new Vector3(0, 0, -1), .1, 5);
  for (const name of ["Raider_High", "Raider_Low"]) {
    const mesh = scene.getObjectByName(name);
    assert.ok(mesh instanceof SkinnedMesh);
    let reads = 0;
    const get = mesh.getVertexPosition.bind(mesh);
    mesh.getVertexPosition = (index, point) => { reads++; return get(index, point); };
    const distances = new Set<number>();
    for (const [t, x, y] of [[0, 0, 1.1], [.17, 0, 1.1], [.34, .03, 1.62], [.51, .7, 1.2]] as const) {
      mixer.setTime(t);
      scene.updateMatrixWorld(true);
      ray.ray.origin.set(x, y, 4);
      const expected: Intersection[] = ray.intersectObject(mesh, false);
      if (expected.length) distances.add(expected[0]!.distance);
      reads = 0;
      assert.deepEqual(ray.perceptionHits([mesh]).map(comparable), expected.map(comparable));
      assert.ok(reads <= mesh.geometry.getAttribute("position").count);
    }
    assert.ok(distances.size > 1, "the fixture must exercise different rendered surfaces");
  }
});

test("an empty or blocked view skips the mesh pass, while each clear observation refreshes it exactly once", t => {
  const scene = new Scene();
  const manager = new EnemyManager(scene);
  const camera = new PerspectiveCamera(75, 1, .1, 100);
  camera.position.set(0, 1.6, 0);
  const boundary = { x: -10, y: -10, w: 20, h: 20 };
  const world = new WorldColliders([], boundary);
  const label = new EnemyController("test", "Test", 0, -7, 1);
  const mesh = new Mesh(new BoxGeometry(.6, 1.8, .6), new MeshBasicMaterial());
  mesh.position.set(0, .9, -7);
  scene.add(mesh);
  const visual = Object.create(EnemyVisual.prototype);
  visual.root = mesh;
  manager["controllers"] = [label];
  manager["visuals"] = [visual];
  manager["worldCollidersRef"] = world;
  const update = t.mock.method(scene, "updateMatrixWorld");
  const walk = t.mock.method(scene, "traverseVisible");
  camera.rotation.y = Math.PI;
  assert.deepEqual(manager.getVisibleTargets(camera, true), []);
  camera.rotation.y = 0;
  manager["worldCollidersRef"] = new WorldColliders([
    { id: "wall", kind: "wall", min: { x: -2, y: 0, z: -4 }, max: { x: 2, y: 3, z: -3 } },
  ], boundary);
  assert.deepEqual(manager.getVisibleTargets(camera, true), []);
  assert.equal(update.mock.callCount(), 0);
  assert.equal(walk.mock.callCount(), 0);
  manager["worldCollidersRef"] = world;
  assert.equal(manager.getVisibleTargets(camera, true).length, 1);
  assert.equal(walk.mock.callCount(), 1);
  mesh.visible = false;
  assert.deepEqual(manager.getVisibleTargets(camera, true), []);
  assert.equal(walk.mock.callCount(), 2);
  mesh.visible = true;
  mesh.position.x = 3;
  assert.deepEqual(manager.getVisibleTargets(camera, true), []);
  assert.equal(update.mock.callCount(), 3);
});

test("multiple rays share a pose, never a previous observation or another actor's vertices", async () => {
  const bytes = readFileSync(new URL("../../../public/assets/models/characters/enemy_raider_next/raider.glb", import.meta.url));
  const loader = new GLTFLoader().register(() => ({ name: "HeadlessTextures", loadTexture: async () => new Texture() }));
  const { scene, animations } = await loader.parseAsync(Uint8Array.from(bytes).buffer, "");
  const mixer = new AnimationMixer(scene);
  mixer.clipAction(animations[0]!).play();
  const high = scene.getObjectByName("Raider_High");
  const low = scene.getObjectByName("Raider_Low");
  assert.ok(high instanceof SkinnedMesh && low instanceof SkinnedMesh);
  const subjects = [high, low];
  const ray = new PerceptionRaycaster(new Vector3(0, 1.2, 4), new Vector3(0, 0, -1), .1, 5);
  const reads = [0, 0];
  subjects.forEach((mesh, i) => {
    const get = mesh.getVertexPosition.bind(mesh);
    mesh.getVertexPosition = (index, point) => { reads[i] = reads[i]! + 1; return get(index, point); };
  });
  for (const t of [.1, .4]) {
    mixer.setTime(t);
    scene.updateMatrixWorld(true);
    const heights = [1.1, 1.2, 1.58];
    const expected = heights.map(y => {
      ray.ray.origin.y = y;
      return ray.intersectObjects(subjects, false).map(comparable);
    });
    assert.ok(expected[0]!.length);
    reads.fill(0);
    const observation = ray.beginObservation();
    for (const [index, y] of heights.entries()) {
      ray.ray.origin.y = y;
      assert.deepEqual(ray.perceptionHits(subjects, observation).map(comparable), expected[index]);
    }
    for (const [i, mesh] of subjects.entries()) {
      assert.ok(reads[i]! > 0);
      assert.ok(reads[i]! <= mesh.geometry.getAttribute("position").count);
    }
  }
});
