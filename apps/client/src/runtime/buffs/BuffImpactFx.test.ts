import assert from "node:assert/strict";
import test from "node:test";
import { InstancedBufferAttribute, InstancedBufferGeometry, Mesh, Scene, ShaderMaterial, Vector3 } from "three";
import { BuffImpactFx } from "./BuffImpactFx";

test("blast debris stays on the exposed side, and glints use a single anchored quad", () => {
  const scene = new Scene();
  const fx = new BuffImpactFx(scene);
  const mesh = scene.children[0] as Mesh<InstancedBufferGeometry, ShaderMaterial>;
  const geometry = mesh.geometry;
  const starts = geometry.getAttribute("iStart");
  const ends = geometry.getAttribute("iEnd");
  const point = new Vector3(4, 2, 8);
  for (const normal of [new Vector3(0, 1, 0), new Vector3(0, 0, -1), new Vector3(.8, .6, 0)]) {
    fx.explosion(point, normal);
    assert.ok(geometry.instanceCount > 20 && geometry.instanceCount <= 48);
    // The first instance is the oriented pressure front.
    assert.ok(new Vector3().fromBufferAttribute(ends, 0).distanceTo(normal) < 1e-5);
    for (let i = 1; i < geometry.instanceCount; i++) {
      assert.deepEqual(new Vector3().fromBufferAttribute(starts, i), point);
      const trajectory = new Vector3().fromBufferAttribute(ends, i).sub(point);
      assert.ok(trajectory.dot(normal) >= -1e-5);
    }
    fx.update(.26);
    assert.ok(mesh.visible);
    fx.update(.04);
    assert.equal(mesh.visible, false);
  }
  fx.aimGlint(point);
  assert.equal(geometry.instanceCount, 1);
  for (const attribute of [starts, ends]) {
    assert.ok(attribute instanceof InstancedBufferAttribute);
    assert.deepEqual(new Vector3().fromBufferAttribute(attribute, 0), point);
    assert.deepEqual(attribute.updateRanges, [{ start: 0, count: 4 }]);
  }
  fx.update(.25);
  assert.equal(mesh.visible, false);
  fx.dispose();
});

test("depth-tested lightning and explosive impacts share a bounded pool and pause with the game", () => {
  const scene = new Scene();
  const fx = new BuffImpactFx(scene);
  const [mesh] = scene.children;
  assert.ok(mesh instanceof Mesh && mesh.geometry instanceof InstancedBufferGeometry);
  assert.ok(mesh.material instanceof ShaderMaterial && mesh.material.depthTest && !mesh.material.depthWrite);
  assert.equal(mesh.visible, false);

  const from = new Vector3(1, 2, 3);
  const to = new Vector3(9, 2, 3);
  fx.lightning(from, to);
  const geometry = mesh.geometry;
  const starts = geometry.getAttribute("iStart");
  const ends = geometry.getAttribute("iEnd");
  const links = geometry.instanceCount;
  const strokes = geometry.getAttribute("iStroke");
  let trunk = 1;
  while (trunk < links && strokes.getY(trunk - 1) !== 1) trunk++;
  assert.equal(trunk, 32);
  assert.equal(links, 32 + 4 * 8 + 18);
  assert.ok(strokes.getW(trunk - 1) < strokes.getZ(0));
  for (let fork = trunk; fork < trunk + 4 * 8; fork += 8) {
    const root = new Vector3().fromBufferAttribute(starts, fork);
    assert.ok(Array.from({ length: trunk }, (_, i) => new Vector3().fromBufferAttribute(starts, i)).some(p => p.equals(root)));
    assert.ok(strokes.getW(fork + 7) < strokes.getZ(fork) / 4);
  }
  assert.deepEqual(new Vector3().fromBufferAttribute(starts, 0), from);
  assert.deepEqual(new Vector3().fromBufferAttribute(ends, trunk - 1), to);
  assert.notEqual(ends.getY(0), from.y);
  for (let i = 1; i < trunk; i++) {
    assert.equal(strokes.getX(i), strokes.getY(i - 1));
    assert.deepEqual(new Vector3().fromBufferAttribute(starts, i), new Vector3().fromBufferAttribute(ends, i - 1));
  }

  fx.update(0.18);
  fx.explosion(to);
  assert.ok(geometry.instanceCount > links);
  assert.deepEqual(new Vector3().fromBufferAttribute(starts, links), to);
  fx.update(0.1);
  fx.update(0);
  assert.equal(mesh.visible, true);
  fx.update(0.2);
  assert.equal(mesh.visible, false);
  assert.equal(geometry.instanceCount, 0);

  for (let n = 0; n < 45; n++) fx.lightning(from, to);
  assert.equal(geometry.instanceCount, (links - 18) * 45 + 18, "shared contacts flash just once per frame");
  fx.update(.01);
  fx.lightning(from, to);
  assert.equal(geometry.instanceCount, (links - 18) * 45 + 18 + links);
  for (let n = 0; n < 100; n++) fx.explosion(to);
  assert.equal(scene.children.length, 1);
  assert.equal(geometry.instanceCount, starts.count);
  fx.clear();
  assert.equal(geometry.instanceCount, 0);
  assert.equal(mesh.visible, false);
  fx.dispose();
  assert.equal(scene.children.length, 0);
});
