import test from "node:test";
import assert from "node:assert/strict";
import { PerspectiveCamera, Vector3 } from "three";
import { WorldColliders } from "../runtime/sim/collision/WorldColliders";
import { SceneView } from "./sceneView";

const wall = new WorldColliders([{
  kind: "wall", id: "bazaar-wall", min: { x: -1, y: -1, z: -3 }, max: { x: 1, y: 1, z: -2 },
}], { x: -10, y: -10, w: 20, h: 20 });

test("the view resets between observations, clips foreground cover and rejects off-camera samples", () => {
  const camera = new PerspectiveCamera(75, 16 / 9, .05, 200);
  const view = new SceneView();
  view.begin(camera, wall);
  const empty = view.rows();
  assert.equal(empty.length, 45);
  assert.ok(empty.every(row => row.length === 81 && /^[ .:=+*#%@-]+$/.test(row)));
  view.surface(new Vector3(0, 0, -6), .5, 1);
  view.surface(new Vector3(0, 0, 1), .5, 8);
  view.surface(new Vector3(-9, 0, -3), .5, 1);
  assert.deepEqual(view.rows(), empty);
  view.surface(new Vector3(0, 0, -1.5), .2, 1);
  const exposed = view.rows();
  assert.notDeepEqual(exposed, empty);
  view.surface(new Vector3(0, 0, -1.8), .1, 8);
  assert.deepEqual(view.rows(), exposed);
  view.begin(camera, wall);
  assert.deepEqual(view.rows(), empty);
  assert.notDeepEqual(view.rows(), exposed);
});

test("turning the real camera and resizing change the view deterministically, including ultra-wide bounds", () => {
  const camera = new PerspectiveCamera(75, 16 / 9, .05, 200);
  const view = new SceneView();
  function rows(aspect: number, yaw: number) {
    camera.aspect = aspect;
    camera.rotation.set(0, yaw, 0, "YXZ");
    camera.updateProjectionMatrix();
    view.begin(camera, wall);
    view.surface(new Vector3(4, 0, -4), .2, 2);
    return view.rows();
  }
  const original = rows(16 / 9, 0);
  assert.notDeepEqual(rows(16 / 9, Math.PI), original);
  assert.ok(rows(5, 0).every(row => row.length <= 160));
  const narrow = rows(1, 0);
  assert.deepEqual(narrow, original.map(line => line.slice(18, -18)));
  assert.deepEqual(rows(16 / 9, 0), original);
});
