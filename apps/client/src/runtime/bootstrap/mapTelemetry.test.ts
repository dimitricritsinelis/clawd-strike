import assert from "node:assert/strict";
import test from "node:test";
import {
  Bone, BoxGeometry, Float32BufferAttribute, Group, MeshBasicMaterial,
  PerspectiveCamera, Raycaster, Scene, Skeleton, SkinnedMesh, Uint16BufferAttribute, Vector3,
} from "three";
import { collectVisibleAnchorIds } from "./mapTelemetry";

test("an inspection before the first draw leaves the posed character visible to later rays", () => {
  const geometry = new BoxGeometry(1, 2, 1);
  const n = geometry.getAttribute("position").count;
  geometry.setAttribute("skinIndex", new Uint16BufferAttribute(new Uint16Array(4 * n), 4));
  const weights = new Float32Array(4 * n);
  for (let i = 0; i < weights.length; i += 4) weights[i] = 1;
  geometry.setAttribute("skinWeight", new Float32BufferAttribute(weights, 4));
  const body = new SkinnedMesh(geometry, new MeshBasicMaterial());
  const bone = new Bone();
  const group = new Group();
  group.add(body, bone);
  body.bind(new Skeleton([bone]));
  const scene = new Scene();
  scene.add(group);
  const camera = new PerspectiveCamera(60, 1, .1, 100);
  // Between frames the animation has moved the bones while the mesh
  // transform still belongs to the previous pose.
  group.position.set(37, 0, -5);
  bone.updateWorldMatrix(true, false);
  camera.position.set(37, 0, 0);
  camera.updateMatrixWorld();
  const anchor = { id: "door", zone: "lane", type: "landmark", pos: { x: 37, y: -10, z: -.5 } };
  const visible = collectVisibleAnchorIds([anchor], [anchor.id], scene, camera);
  scene.updateMatrixWorld(true);
  const ray = new Raycaster(camera.position, new Vector3(0, 0, -1));
  assert.equal(ray.intersectObject(body)[0]?.distance, 4.5);
  assert.equal(visible.has(anchor.id), false);
  assert.ok(body.boundingSphere && body.boundingSphere.center.length() < 1);
});
