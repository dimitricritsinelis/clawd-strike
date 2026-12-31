import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { BoxGeometry, Group, InstancedMesh, Matrix4, Mesh, MeshStandardMaterial, PlaneGeometry, Scene, SphereGeometry, Vector3 } from "three";
import { BulletDecalSurfaces, createDecalSurfaceHit } from "./BulletDecalSurfaces";
import { BulletHoleManager } from "./BulletHoleManager";
import { GeometryBvh, type BvhInput, type BvhData } from "./decalSurfaceBvh";

class LocalBuilder {
  onmessage: ((event: { data: (BvhData | null)[] }) => void) | null = null;
  onerror: ((event: { preventDefault(): void }) => void) | null = null;
  onmessageerror: (() => void) | null = null;
  stopped = 0;
  messages = 0;
  reply: (() => void) | null = null;

  postMessage(data: (BvhInput | null)[], transfer: ArrayBuffer[]) {
    this.messages++;
    const input = structuredClone(data, { transfer });
    const response = input.map(item => item && GeometryBvh.prepare(item.positions, item.triangleVertices));
    const receive = this.onmessage;
    this.reply = () => receive?.({ data: structuredClone(response) });
  }

  terminate() { this.stopped++; }
}

function useBuilder(t: TestContext) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "Worker");
  const workers: LocalBuilder[] = [];
  Object.defineProperty(globalThis, "Worker", { configurable: true, value: class extends LocalBuilder {
    constructor() { super(); workers.push(this); }
  } });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, "Worker", previous);
    else Reflect.deleteProperty(globalThis, "Worker");
  });
  return workers;
}

function surfaces() {
  const root = new Group();
  const wall = new Mesh(new PlaneGeometry(6, 4, 48, 32), new MeshStandardMaterial({ name: "stone" }));
  const boxes = new InstancedMesh(new BoxGeometry(.7, .7, .7), new MeshStandardMaterial({ name: "wood" }), 2);
  boxes.setMatrixAt(0, new Matrix4().makeTranslation(1.3, 0, 1));
  boxes.setMatrixAt(1, new Matrix4().makeTranslation(-1.3, 0, 1));
  const bowl = new Mesh(new SphereGeometry(.56, 36, 20).toNonIndexed(), new MeshStandardMaterial({ name: "brass" }));
  bowl.position.set(0, -.12, 1.1);
  root.add(wall, boxes, bowl);
  return root;
}

function hits(index: BulletDecalSurfaces) {
  const results = [];
  for (let y = -8; y <= 8; y++) for (let x = -15; x <= 15; x++) {
    const origin = new Vector3(x * .2, y * .19, 4);
    const hit = createDecalSurfaceHit();
    results.push(index.raycast(origin, { x: 0, y: 0, z: -1 }, .1, 100, hit) ? hit : null);
  }
  return results;
}

test("worker BVHs match all original contacts and never detach source attributes", t => {
  const workers = useBuilder(t);
  const root = surfaces();
  const expected = hits(new BulletDecalSurfaces([root]));
  const index = new BulletDecalSurfaces([root], true);
  assert.equal(index.prebuild(100), false);
  const builder = workers[0]!;
  assert.equal(index.prebuild(100), false);
  assert.equal(builder.messages, 1, "only one batch may be in flight");
  builder.reply!();
  assert.equal(index.pendingBuildCount, 0);
  assert.equal(builder.stopped, 1);
  for (const mesh of root.children) {
    assert.ok(mesh instanceof Mesh);
    assert.ok(mesh.geometry.getAttribute("position").array.byteLength > 0);
    if (mesh.geometry.index) assert.ok(mesh.geometry.index.array.byteLength > 0);
  }
  assert.deepEqual(hits(index), expected);
});

test("a shot during preparation keeps its cached tree and abandoned batches cannot refill the scene", t => {
  const workers = useBuilder(t);
  const root = surfaces();
  const index = new BulletDecalSurfaces([root], true);
  index.prebuild(0);
  const builder = workers[0]!;
  const expected = hits(index);
  const trees = Array.from(index["bvhs"].values());
  builder.reply!();
  assert.deepEqual(Array.from(index["bvhs"].values()).map((tree, i) => tree === trees[i]), trees.map(() => true));
  index.prebuild(0);
  index.dispose();
  builder.reply!();
  assert.equal(builder.stopped, 1);
  assert.equal(index.pendingBuildCount, 0);
  assert.deepEqual(hits(new BulletDecalSurfaces([root])), expected);
});

test("a failed worker falls back to the original pending queue without retrying the worker", t => {
  const workers = useBuilder(t);
  const root = surfaces();
  const index = new BulletDecalSurfaces([root], true);
  index.prebuild(0);
  const pending = index.pendingBuildCount;
  workers[0]!.onerror!({ preventDefault() {} });
  assert.equal(index.pendingBuildCount, pending);
  assert.equal(index.prebuild(Infinity), true);
  assert.equal(workers.length, 1);
  assert.deepEqual(hits(index), hits(new BulletDecalSurfaces([root])));
});

test("map replacement and teardown release a partly built surface index", t => {
  const workers = useBuilder(t);
  const scene = new Scene();
  let roots = [surfaces()];
  const manager = new BulletHoleManager(scene, 23, { backgroundBuild: true, getSurfaceRoots: () => roots });
  manager.update(0);
  roots = [surfaces()];
  manager.update(0);
  assert.equal(workers[0]!.stopped, 1);
  workers[0]!.reply!();
  roots = [];
  manager.update(0);
  assert.equal(workers[1]!.stopped, 1);
  workers[1]!.reply!();
  roots = [surfaces()];
  manager.update(0);
  manager.dispose(scene);
  assert.equal(workers[2]!.stopped, 1);
  workers[2]!.reply!();
  assert.equal(scene.children.length, 0);
});

test("unrequested preparation uses the original builder even when workers are available", t => {
  const workers = useBuilder(t);
  const index = new BulletDecalSurfaces([surfaces()]);
  assert.equal(index.prebuild(Infinity), true);
  assert.equal(workers.length, 0);
});
