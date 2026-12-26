import assert from "node:assert/strict";
import test from "node:test";
import { BufferAttribute, BufferGeometry, Group, InterleavedBuffer, InterleavedBufferAttribute, Mesh } from "three";
import { openGardenGates } from "./gardenOpenings";

function cut(source: BufferGeometry) {
  const mesh = new Mesh(source);
  // Put the service gate's back plane at local x = 4 and its centre at z = 0.
  openGardenGates(new Group().add(mesh), "SERVICE_SOUTH", 0.4, 24.5);
  assert.ok(mesh.visible);
  assert.notEqual(mesh.geometry, source);
  return mesh.geometry;
}

test("garden cuts preserve coplanar faces, winding and interpolated vertex channels", () => {
  const vertices = new InterleavedBuffer(new Float32Array([
    4, 1, 0, 0,   4, 2, 0, 1,   4, 1, 1, 2,
    3, 1, 0, 3,   3, 2, 0, 4,   3, 1, 1, 5,
    5, 1, 0, 6,
  ]), 4);
  const source = new BufferGeometry()
    .setAttribute("position", new InterleavedBufferAttribute(vertices, 3, 0))
    .setAttribute("weight", new InterleavedBufferAttribute(vertices, 1, 3))
    .setAttribute("shade", new BufferAttribute(new Uint16Array([1, 2, 3, 4, 0, 65535, 32768]), 1, true))
    .setAttribute("signed", new BufferAttribute(new Int8Array([-128, -127, 127, 0, -127, 127, 0]), 1, true))
    .setIndex([0, 1, 2,  3, 4, 5,  6, 4, 5,  6, 1, 2]);

  const result = cut(source);
  assert.deepEqual(result.index!.array, new Uint16Array([0, 1, 2, 7, 6, 8, 6, 1, 2]));
  assert.deepEqual(result.getAttribute("position").array.slice(-6), new Float32Array([4, 1, 0.5, 4, 1.5, 0]));
  assert.deepEqual(result.getAttribute("weight").array, new Float32Array([0, 1, 2, 3, 4, 5, 6, 5.5, 5]));
  assert.ok(result.getAttribute("shade").normalized);
  assert.deepEqual(result.getAttribute("shade").array, new Uint16Array([1, 2, 3, 4, 0, 65535, 32768, 49152, 16384]));
  assert.deepEqual(result.getAttribute("signed").array, new Int8Array([-127, -127, 127, 0, -127, 127, 0, 64, -63]));
  assert.equal(source.getAttribute("signed").array[0], -128);
});

test("garden cuts promote indices when an intersection reaches the reserved 16-bit value", () => {
  const positions = new Float32Array(65534 * 3);
  positions.set([5, 1, 0, 3, 2, 0, 3, 1, 1]);
  const geometry = new BufferGeometry().setAttribute("position", new BufferAttribute(positions, 3)).setIndex([0, 1, 2]);
  assert.deepEqual(cut(geometry).index!.array, new Uint32Array([65534, 0, 65535]));
});
