import assert from "node:assert/strict";
import test from "node:test";
import { InstancedBufferAttribute, InstancedBufferGeometry, Mesh, Scene, ShaderMaterial, Vector3 } from "three";
import { BuffImpactFx } from "./BuffImpactFx";

test("Bottomless emits one depth-tested gold strand per round, including in a stack", () => {
  const scene = new Scene();
  const fx = new BuffImpactFx(scene);
  const mesh = scene.children[0] as Mesh<InstancedBufferGeometry, ShaderMaterial>;
  const { geometry } = mesh;
  const start = new Vector3(.1, -.2, -.5), end = new Vector3(.2, 1, -4);
  fx.tracer(start, end, "aimbot");
  fx.tracer(start, end, "unlimited_ammo");
  fx.tracer(start, end, "unlimited_ammo");
  const ends = geometry.getAttribute("iEnd");
  assert.equal(mesh.material.depthTest, true);
  assert.equal(geometry.instanceCount, 3);
  assert.notEqual(ends.getW(0), ends.getW(1));
  assert.ok(new Vector3().fromBufferAttribute(ends, 2).distanceTo(end) < 1e-6);
  fx.clear();
  Object.defineProperty(fx, "reducedMotion", { value: { matches: true } });
  fx.tracer(start, end, "unlimited_ammo");
  assert.equal(geometry.instanceCount, 0);
  fx.dispose();
});

test("sustained fire retires expired draws without dropping delayed lightning or slowed debris", t => {
  const scene = new Scene();
  const fx = new BuffImpactFx(scene);
  t.after(() => fx.dispose());
  const mesh = scene.children[0] as Mesh<InstancedBufferGeometry, ShaderMaterial>;
  const { geometry } = mesh;
  const source = new Vector3(1, 2, 3), target = new Vector3(1, 2, 10);
  const attributes = ["iStart", "iEnd", "iStroke"].map(name => geometry.getAttribute(name));
  for (const slow of [false, true]) {
    for (let i = 0; i < 8; i++) fx.explosion(source.setX(3 * i));
    fx.lightning(source, target, 3);
    const first = geometry.instanceCount;
    fx.update(.3, slow ? .15 : .3);
    fx.explosion(target);
    fx.tracer(source, target, "unlimited_ammo");
    const end = geometry.instanceCount;
    const tail = attributes.map(attr => attr.array.slice(4 * first, 4 * end));
    fx.update(slow ? .14 : .11, .1);
    assert.equal(geometry.instanceCount, end);
    fx.update(0);
    assert.equal(geometry.instanceCount, end);
    fx.update(.05);
    assert.equal(geometry.instanceCount, end - first);
    for (const [i, attr] of attributes.entries()) {
      assert.ok(attr instanceof InstancedBufferAttribute);
      assert.deepEqual(attr.array.slice(0, (end - first) * 4), tail[i]);
      assert.deepEqual(attr.updateRanges, [{ start: 0, count: (end - first) * 4 }]);
    }
    fx.aimGlint(target);
    assert.equal(geometry.instanceCount, end - first + 1);
    fx.update(.4);
    assert.equal(mesh.visible, false);
  }
});

test("a wrapped burst keeps new shots alive while old pool slots expire", t => {
  const scene = new Scene();
  const fx = new BuffImpactFx(scene);
  t.after(() => fx.dispose());
  const { geometry } = scene.children[0] as Mesh<InstancedBufferGeometry, ShaderMaterial>;
  const point = new Vector3();
  const capacity = geometry.getAttribute("iStart").count;
  for (let i = 0; i < 10; i++) fx.explosion(point.setX(i * 2));
  fx.update(.2);
  for (let i = 0; i < 110; i++) fx.explosion(point.setX(i * 2));
  fx.update(.1);
  assert.equal(geometry.instanceCount, capacity);
  fx.aimGlint(point.setX(-1));
  fx.update(.2);
  assert.equal(geometry.instanceCount, 1);
  assert.equal(geometry.getAttribute("iStart").getX(0), -1);
});

test("the hidden launch draw warms the same buffers without changing the first live impact", () => {
  const scene = new Scene();
  const fx = new BuffImpactFx(scene);
  const reference = new BuffImpactFx(scene);
  const mesh = scene.children[0] as Mesh<InstancedBufferGeometry, ShaderMaterial>;
  const cold = scene.children[1] as Mesh<InstancedBufferGeometry, ShaderMaterial>;
  const geometry = mesh.geometry;
  const done = fx.warmup();
  assert.equal(mesh.visible, true);
  assert.equal(geometry.instanceCount, 1);
  assert.ok(mesh.material.uniforms.uTime!.value - geometry.getAttribute("iStart").getW(0) > .32);
  done();
  assert.equal(mesh.visible, false);
  assert.equal(geometry.instanceCount, 0);
  const hit = new Vector3(4, 2, 8);
  fx.explosion(hit);
  reference.explosion(hit);
  assert.equal(mesh.geometry, geometry);
  assert.equal(geometry.instanceCount, cold.geometry.instanceCount);
  for (const name of ["iStart", "iEnd", "iStroke"]) {
    const warmed = geometry.getAttribute(name);
    const original = cold.geometry.getAttribute(name);
    assert.ok(warmed instanceof InstancedBufferAttribute && original instanceof InstancedBufferAttribute);
    assert.deepEqual(warmed.array, original.array);
    assert.deepEqual(warmed.updateRanges, original.updateRanges);
  }
  fx.dispose();
  reference.dispose();
});

test("each round pins one fireball to the resolved hit and reduced motion keeps only that cue", (t) => {
  const scene = new Scene();
  const fx = new BuffImpactFx(scene);
  t.after(() => fx.dispose());
  const preference = { matches: true };
  Object.defineProperty(fx, "reducedMotion", { value: preference });
  const mesh = scene.children[0] as Mesh<InstancedBufferGeometry, ShaderMaterial>;
  const geometry = mesh.geometry;
  const starts = geometry.getAttribute("iStart");
  const ends = geometry.getAttribute("iEnd");
  const wall = new Vector3(4, 2, 8);
  const normal = new Vector3(0, 0, -1);
  fx.explosion(wall, normal);
  assert.equal(mesh.material.uniforms.uReduced!.value, true);
  assert.equal(geometry.instanceCount, 1);
  const fireball = ends.getW(0);
  assert.deepEqual(new Vector3().fromBufferAttribute(starts, 0), wall);
  assert.deepEqual(new Vector3().fromBufferAttribute(ends, 0), wall);
  fx.update(.25);
  assert.equal(mesh.visible, false);

  preference.matches = false;
  fx.explosion(wall, normal);
  fx.update(.1);
  const raider = new Vector3(3, 1.5, 6);
  fx.explosion(raider);
  assert.equal(mesh.material.uniforms.uReduced!.value, false);
  const cores = [];
  const planes = geometry.getAttribute("iStroke");
  for (let i = 0; i < geometry.instanceCount; i++) {
    if (ends.getW(i) !== fireball) continue;
    const center = new Vector3().fromBufferAttribute(starts, i);
    assert.deepEqual(new Vector3().fromBufferAttribute(ends, i), center);
    assert.equal(planes.getW(i), center.equals(wall) ? 1 : 0);
    if (center.equals(wall)) assert.deepEqual(new Vector3().fromBufferAttribute(planes, i), normal);
    cores.push([center, starts.getW(i)]);
  }
  assert.deepEqual(cores, [[wall, 0], [raider, Math.fround(.1)]]);
});

test("low hits light the ground while bursts thin only at the same point", () => {
  const scene = new Scene();
  const fx = new BuffImpactFx(scene);
  const mesh = scene.children[0] as Mesh<InstancedBufferGeometry, ShaderMaterial>;
  const { geometry } = mesh;
  const starts = geometry.getAttribute("iStart");
  const strokes = geometry.getAttribute("iStroke");
  const point = new Vector3(4, 2.22, 8);
  fx.explosion(point, undefined, .22);
  assert.equal(geometry.instanceCount, 38);
  assert.deepEqual(new Vector3().fromBufferAttribute(starts, 0), new Vector3(4, 2, 8));
  assert.ok(new Vector3().fromBufferAttribute(starts, 10).distanceTo(point) < 1e-6);
  assert.equal(strokes.getW(10), Math.fround(1.22));
  fx.update(.05, .01);
  fx.explosion(point, undefined, .22);
  assert.equal(geometry.instanceCount, 38 + 18);
  assert.ok(strokes.getY(38) < strokes.getY(0));
  fx.explosion(new Vector3(8, 2.22, 8));
  assert.equal(geometry.instanceCount, 38 + 18 + 38);
  assert.equal(strokes.getW(56), 0);
  fx.update(.15, .03);
  fx.explosion(new Vector3(8, 2.22, 8), undefined, undefined, true);
  assert.equal(geometry.instanceCount, 38 + 18 + 38 + 20);
  let disposed = false;
  fx["blastNoise"].addEventListener("dispose", () => { disposed = true; });
  fx.dispose();
  assert.equal(disposed, true);
});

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

test("a stacked shot preserves both colors and firing paths without displacing damage", () => {
  const scene = new Scene();
  const fx = new BuffImpactFx(scene);
  const mesh = scene.children[0] as Mesh<InstancedBufferGeometry, ShaderMaterial>;
  const at = new Vector3(.22, .41, -.5), head = new Vector3(2, 1.6, -6);
  fx.tracer(at, head, "aimbot");
  fx.rail(at, [head], new Vector3(4, 1.6, -12));
  fx.tracer(head, at, "unlimited_ammo");
  const { geometry } = mesh;
  const starts = geometry.getAttribute("iStart"), ends = geometry.getAttribute("iEnd");
  const last = geometry.instanceCount - 1;
  assert.ok(last > 2);
  assert.equal(new Set([ends.getW(0), ends.getW(1), ends.getW(last)]).size, 3);
  for (const i of [0, 1]) {
    assert.ok(new Vector3().fromBufferAttribute(starts, i).distanceTo(at) < 1e-6);
    assert.ok(new Vector3().fromBufferAttribute(ends, i).distanceTo(head) < 1e-6);
  }
  assert.ok(new Vector3().fromBufferAttribute(starts, last).distanceTo(head) < 1e-6);
  assert.ok(new Vector3().fromBufferAttribute(ends, last).distanceTo(at) < 1e-6);
  fx.update(.3);
  assert.equal(mesh.visible, false);
  fx.lightning(at, head, 3);
  assert.ok(starts.getW(0) > .09);
  fx.update(.33);
  assert.equal(mesh.visible, true);
  fx.update(.1);
  assert.equal(mesh.visible, false);
  Object.defineProperty(fx, "reducedMotion", { value: { matches: true } });
  fx.lock(head);
  fx.rail(at, [head], new Vector3(4, 1.6, -12));
  fx.tracer(at, head, "aimbot");
  fx.tracer(at, head, "unlimited_ammo");
  assert.equal(geometry.instanceCount, 0);
  fx.dispose();
});

test("the orange rail links every entry and stops at cover, including a shot without targets", () => {
  const scene = new Scene();
  const fx = new BuffImpactFx(scene);
  const mesh = scene.children[0] as Mesh<InstancedBufferGeometry, ShaderMaterial>;
  const { geometry } = mesh;
  const starts = geometry.getAttribute("iStart"), ends = geometry.getAttribute("iEnd");
  const muzzle = new Vector3(.2, 1.3, -.5), wall = new Vector3(0, 1.6, -12);
  const contacts = [-4, -6, -10].map(z => new Vector3(0, 1.6, z));
  fx.rail(muzzle, contacts, wall);
  const path = [muzzle, ...contacts, wall];
  let segment = 0;
  for (let i = 0; i < geometry.instanceCount; i++) {
    if (ends.getW(i) !== ends.getW(0)) continue;
    assert.ok(new Vector3().fromBufferAttribute(starts, i).distanceTo(path[segment]!) < 1e-6);
    assert.ok(new Vector3().fromBufferAttribute(ends, i).distanceTo(path[++segment]!) < 1e-6);
  }
  assert.equal(segment, path.length - 1);
  fx.update(0);
  assert.equal(mesh.visible, true);
  fx.update(.3);
  assert.equal(mesh.visible, false);
  fx.rail(muzzle, [], wall);
  assert.equal(geometry.instanceCount, 1);
  assert.ok(new Vector3().fromBufferAttribute(ends, 0).distanceTo(wall) < 1e-6);
  fx.dispose();
});
