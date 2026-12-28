import assert from "node:assert/strict";
import test from "node:test";
import { InstancedBufferGeometry, Mesh, Scene, ShaderMaterial, Vector3 } from "three";
import { BuffImpactFx } from "./BuffImpactFx";

test("a direct shock frames the raider from either viewing axis and shares its flash with the first bounce", () => {
  const scene = new Scene();
  const fx = new BuffImpactFx(scene);
  const mesh = scene.children[0] as Mesh<InstancedBufferGeometry, ShaderMaterial>;
  const geometry = mesh.geometry;
  const starts = geometry.getAttribute("iStart");
  const ends = geometry.getAttribute("iEnd");
  const chest = new Vector3(2, 1.08, 4);
  for (const facing of [new Vector3(0, 0, 1), new Vector3(-1, 0, 0)]) {
    fx.shock(chest, chest.clone().addScaledVector(facing, 10));
    assert.equal(geometry.instanceCount, 32 + 16 + 9);
    const strokes = geometry.getAttribute("iStroke");
    for (const [i, root] of [4, 10, 20, 27].entries()) {
      const fork = 32 + i * 4;
      assert.deepEqual(new Vector3().fromBufferAttribute(starts, fork), new Vector3().fromBufferAttribute(starts, root));
      assert.equal(strokes.getX(fork), strokes.getX(root));
      assert.ok(strokes.getW(fork + 3) < strokes.getZ(fork) / 4);
    }
    const right = new Vector3(facing.z, 0, -facing.x);
    for (const first of [0, 16]) {
      const top = new Vector3().fromBufferAttribute(starts, first).sub(chest);
      const shoulder = new Vector3().fromBufferAttribute(ends, first + 7).sub(chest);
      const bottom = new Vector3().fromBufferAttribute(ends, first + 15).sub(chest);
      assert.ok(top.y > .6 && bottom.y < -.8);
      assert.ok(top.dot(facing) > 0 && bottom.dot(facing) > 0);
      assert.ok(shoulder.dot(right) * (first ? 1 : -1) > .35);
      for (let i = first + 1; i < first + 16; i++) {
        assert.deepEqual(new Vector3().fromBufferAttribute(starts, i), new Vector3().fromBufferAttribute(ends, i - 1));
      }
    }
    fx.lightning(chest, new Vector3(16, 1.08, 4));
    assert.equal(geometry.instanceCount, 32 + 16 + 9 + 64 + 9);
    assert.equal(scene.children.length, 1);
    fx.update(.33);
    assert.equal(mesh.visible, false);
  }
  fx.dispose();
});

test("a crowded chain trims forks while keeping every strike and its delayed contact", t => {
  const scene = new Scene();
  const fx = new BuffImpactFx(scene);
  t.after(() => fx.dispose());
  const mesh = scene.children[0] as Mesh<InstancedBufferGeometry, ShaderMaterial>;
  const { geometry } = mesh;
  const chest = new Vector3(0, 1, -5);
  fx.shock(chest, new Vector3(), true);
  assert.equal(geometry.instanceCount, 32 + 9);
  for (const [order, x] of [-9, 9].entries()) {
    const target = new Vector3(x, 1, -5);
    const start = geometry.instanceCount;
    fx.lightning(chest, target, order, true);
    assert.equal(geometry.instanceCount - start, 32 + (order ? 8 : 16) + 9);
    assert.deepEqual(new Vector3().fromBufferAttribute(geometry.getAttribute("iEnd"), start + 31), target);
    assert.equal(geometry.getAttribute("iStart").getW(start), Math.fround(order * .032));
  }
  fx.update(.33);
  assert.ok(mesh.visible);
  fx.update(.03);
  assert.equal(mesh.visible, false);
});

test("reduced motion retains steady shock strokes without a contact flash or sparks", () => {
  const scene = new Scene();
  const fx = new BuffImpactFx(scene);
  Object.defineProperty(fx, "reducedMotion", { value: { matches: true } });
  const mesh = scene.children[0] as Mesh<InstancedBufferGeometry, ShaderMaterial>;
  fx.shock(new Vector3(0, 1, -4), new Vector3());
  assert.equal(mesh.material.uniforms.uReduced!.value, true);
  assert.equal(mesh.geometry.instanceCount, 32);
  fx.update(0);
  assert.equal(mesh.visible, true);
  fx.update(.33);
  assert.equal(mesh.visible, false);
  fx.dispose();
});
