import assert from "node:assert/strict";
import test from "node:test";
import { Group, Mesh, MeshStandardMaterial } from "three";
import { buildNow } from "../world/sceneBuild";
import { buildDistrictSteps } from "./buildDistricts";
import { exportDistricts, prepareDistricts, takeDistricts, type PreparedDistrict } from "./districtGeometry";

function build(prepared?: PreparedDistrict[]) {
  const root = new Group();
  const std = (name: string) => Object.assign(new MeshStandardMaterial(), { name });
  const packed = (_: string, name: string) => std(name);
  buildNow(buildDistrictSteps(root, { std, packed }, std("cloth"), "all", prepared));
  return root;
}

test("transferred district geometry keeps every vertex, index, material binding and draw in order", () => {
  const source = build();
  const expected = exportDistricts(source);
  const received = structuredClone(expected.districts, { transfer: expected.transfer });
  assert.ok(expected.transfer.every(buffer => buffer.byteLength === 0));
  const actual = build(received);
  const reference = build();
  assert.equal(actual.children.length, 9);
  assert.deepEqual(exportDistricts(actual).districts, exportDistricts(reference).districts);
  for (const [i, group] of actual.children.entries()) {
    for (const [j, mesh] of group.children.entries()) {
      const original = reference.children[i]!.children[j];
      assert.ok(mesh instanceof Mesh && original instanceof Mesh);
      assert.equal(mesh.geometry.index.array, received[i]!.meshes[j]!.index);
      assert.equal(mesh.material.name, original.material.name);
      assert.deepEqual(mesh.geometry.boundingSphere, original.geometry.boundingSphere);
      assert.deepEqual(mesh.userData, original.userData);
      assert.equal(mesh.castShadow, original.castShadow);
      assert.equal(mesh.receiveShadow, original.receiveShadow);
    }
  }
});

test("a district warmup is single-use, scoped to its owner and never blocks a late or failed launch", () => {
  const owner = {};
  const controller = new AbortController();
  const { signal } = controller;
  let stopped = false;
  const worker = { terminate() { stopped = true; } } as Worker;
  const start = () => {
    stopped = false;
    prepareDistricts(owner, signal, () => worker);
  };
  prepareDistricts(owner, signal, () => { throw new Error("blocked"); });
  assert.equal(takeDistricts(owner), undefined);
  start();
  assert.equal(takeDistricts(owner), undefined);
  assert.equal(stopped, true);
  start();
  worker.onerror!(new Event("error") as ErrorEvent);
  assert.equal(stopped, true);
  assert.equal(takeDistricts(owner), undefined);
  start();
  const data: PreparedDistrict[] = [];
  worker.onmessage!(new MessageEvent("message", { data }));
  assert.equal(takeDistricts({}), undefined);
  assert.equal(takeDistricts(owner), data);
  assert.equal(takeDistricts(owner), undefined);
  start();
  controller.abort();
  assert.equal(stopped, true);
  assert.equal(takeDistricts(owner), undefined);
});
