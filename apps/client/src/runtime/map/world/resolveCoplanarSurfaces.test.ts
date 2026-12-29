import assert from "node:assert/strict";
import test from "node:test";
import {
  BufferAttribute, BufferGeometry, Float32BufferAttribute, Group, InstancedMesh, InterleavedBuffer, InterleavedBufferAttribute,
  Matrix4, Mesh, MeshStandardMaterial, PerspectiveCamera, Scene, Uint16BufferAttribute, Vector3,
} from "three";
import { resolveCoplanarSurfaces, resolveCoplanarSurfacesSteps } from "./resolveCoplanarSurfaces";
import { buildNow } from "./sceneBuild";
import { collectVisibleAssetTelemetry } from "../../bootstrap/sceneTelemetry";
import type { Game } from "../../game/Game";

/** Axis-aligned quad in the z = `z` plane facing +Z, UVs following world x/y. */
function quad(x0: number, x1: number, y0: number, y1: number, z: number): BufferGeometry {
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new Float32BufferAttribute([x0, y0, z, x1, y0, z, x1, y1, z, x0, y1, z], 3));
  geometry.setAttribute("normal", new Float32BufferAttribute([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1], 3));
  geometry.setAttribute("uv", new Float32BufferAttribute([x0, y0, x1, y0, x1, y1, x0, y1], 2));
  geometry.setIndex([0, 1, 2, 0, 2, 3]);
  return geometry;
}

function triangles(mesh: Mesh): Vector3[][] {
  const geometry = mesh.geometry as BufferGeometry;
  const position = geometry.getAttribute("position");
  const index = geometry.index!;
  const out: Vector3[][] = [];
  for (let i = 0; i < index.count; i += 3) {
    out.push([0, 1, 2].map((k) => new Vector3().fromBufferAttribute(position, index.getX(i + k)).applyMatrix4(mesh.matrixWorld)));
  }
  return out;
}

function area(mesh: Mesh): number {
  return triangles(mesh).reduce((sum, [a, b, c]) => sum + new Vector3().subVectors(b!, a!).cross(new Vector3().subVectors(c!, a!)).length() / 2, 0);
}

/** True when any triangle of `mesh` covers the point (x, y) in its plane. */
function covers(mesh: Mesh, x: number, y: number): boolean {
  return triangles(mesh).some(([a, b, c]) => {
    const sign = (p: Vector3, q: Vector3) => (q.x - p.x) * (y - p.y) - (q.y - p.y) * (x - p.x);
    const s0 = sign(a!, b!), s1 = sign(b!, c!), s2 = sign(c!, a!);
    return (s0 > 0 && s1 > 0 && s2 > 0) || (s0 < 0 && s1 < 0 && s2 < 0);
  });
}

function world(...meshes: Mesh[]): Group {
  const root = new Group();
  root.add(...meshes);
  return root;
}

function fixture() {
  const wall = new InstancedMesh(quad(0, 4, 0, 3, 0), new MeshStandardMaterial(), 2);
  wall.castShadow = true;
  wall.setMatrixAt(1, new Matrix4().makeTranslation(10, 0, 0));
  const trim = new Mesh(quad(11, 12, 0, 3, 0.003), new MeshStandardMaterial());
  const panel = new Mesh(quad(11.5, 13, 1, 2, 0.004), new MeshStandardMaterial());
  return { wall, trim, panel, root: world(wall, trim, panel) };
}

function bakeFixture() {
  const { root } = fixture();
  let plan!: Uint32Array;
  const stats = buildNow(resolveCoplanarSurfacesSteps([root], undefined, data => { plan = data; }));
  return { root, stats, plan };
}

function buffers(group: Group) {
  const data: unknown[] = [];
  group.traverse(node => {
    if (!(node instanceof Mesh)) return;
    data.push(node.name, node.geometry.index?.array, node.geometry.groups);
    for (const key of Object.keys(node.geometry.attributes)) data.push(node.geometry.getAttribute(key).array);
    if (node instanceof InstancedMesh) data.push(node.instanceMatrix.array);
  });
  return data;
}

test("a matching plan skips the search and replays ordered cuts, extracted instances and shadow proxies", () => {
  const full = bakeFixture();
  const { root } = fixture();
  const replay = buildNow(resolveCoplanarSurfacesSteps([root], full.plan));
  assert.ok(full.stats.trianglesScanned > 0);
  assert.equal(replay.trianglesScanned, 0);
  assert.equal(replay.conflicts, full.stats.conflicts);
  assert.equal(replay.instancesExtracted, 1);
  assert.equal(replay.shadowProxies, 1);
  assert.deepEqual(buffers(root), buffers(full.root));
});

test("equivalent contiguous, normalized and interleaved positions produce byte-identical plans", () => {
  const xyz = [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0];
  const padded = new Float32Array([42, ...xyz, 17]);
  const interleaved = new InterleavedBuffer(new Float32Array([5, 0, 0, 0, 6, 1, 0, 0, 7, 1, 1, 0, 8, 0, 1, 0]), 4);
  const plans = [
    new Float32BufferAttribute(xyz, 3),
    new Uint16BufferAttribute(xyz.map(n => n * 65535), 3, true),
    new InterleavedBufferAttribute(interleaved, 3, 1),
    new BufferAttribute(padded.subarray(1, 13), 3),
  ].map(position => {
    const wall = new Mesh(quad(0, 1, 0, 1, 0).setAttribute("position", position), new MeshStandardMaterial());
    const trim = new Mesh(quad(0.25, 0.75, 0, 1, 0.002), new MeshStandardMaterial());
    let plan!: Uint32Array;
    const stats = buildNow(resolveCoplanarSurfacesSteps([world(wall, trim)], undefined, data => { plan = data; }));
    assert.ok(stats.conflicts > 0);
    return plan;
  });
  for (const plan of plans) assert.deepEqual(plan, plans[0]);
});

test("changed inputs, damaged records and truncated plans fall back before rewriting any instance", () => {
  const { plan } = bakeFixture();
  const edits: ((scene: ReturnType<typeof fixture>, data: Uint32Array) => void)[] = [
    ({ wall }) => { wall.setMatrixAt(1, new Matrix4().makeTranslation(30, 0, 0)); },
    ({ trim }) => { trim.position.z = 1; },
    ({ trim }) => { trim.geometry.getAttribute("position").setX(0, 14); },
    ({ trim }) => { trim.geometry.setIndex([0, 1, 3, 1, 2, 3]); },
    ({ trim }) => { trim.material.transparent = true; },
    ({ panel }) => { panel.castShadow = true; },
    ({ root }) => { root.children.reverse(); },
    (_, data) => { data[data.length - 1] = 9999; },
  ];
  for (const edit of edits) {
    const scene = fixture();
    const data = plan.slice();
    edit(scene, data);
    const expected = scene.root.clone(true);
    resolveCoplanarSurfaces([expected]);
    const stats = buildNow(resolveCoplanarSurfacesSteps([scene.root], data));
    assert.ok(stats.trianglesScanned > 0, String(edit));
    assert.deepEqual(buffers(scene.root), buffers(expected));
  }
  const stats = buildNow(resolveCoplanarSurfacesSteps([fixture().root], plan.slice(0, -1)));
  assert.ok(stats.trianglesScanned > 0);
});

test("a flush trim keeps its face and the wall run behind it is clipped away", () => {
  const wall = new Mesh(quad(0, 4, 0, 3, 0), new MeshStandardMaterial());
  const trim = new Mesh(quad(1, 1.5, 0, 3, 0), new MeshStandardMaterial());
  const trimGeometry = trim.geometry;
  const stats = resolveCoplanarSurfaces([world(wall, trim)]);

  assert.equal(trim.geometry, trimGeometry, "the detail surface wins untouched");
  assert.ok(Math.abs(area(wall) - (12 - 1.5)) < 1e-4, `wall keeps only the uncovered area, got ${area(wall)}`);
  assert.equal(covers(wall, 1.23, 1.47), false);
  assert.equal(covers(wall, 0.37, 1.13), true);
  assert.equal(covers(wall, 3.41, 2.77), true);
  assert.equal(stats.unresolvedConflicts, 0);
});

test("the surface in front wins even when it is larger", () => {
  const wall = new Mesh(quad(0, 1, 0, 1, 0), new MeshStandardMaterial());
  const course = new Mesh(quad(0, 4, 0, 1, 0.006), new MeshStandardMaterial());
  const courseGeometry = course.geometry;
  resolveCoplanarSurfaces([world(wall, course)]);
  assert.equal(course.geometry, courseGeometry);
  assert.ok(area(wall) < 1e-6, "the covered wall face is removed entirely");
});

test("clipped vertices carry interpolated attributes", () => {
  const wall = new Mesh(quad(0, 4, 0, 3, 0), new MeshStandardMaterial());
  const trim = new Mesh(quad(1, 1.5, 0.5, 2, 0), new MeshStandardMaterial());
  resolveCoplanarSurfaces([world(wall, trim)]);
  const geometry = wall.geometry as BufferGeometry;
  const position = geometry.getAttribute("position");
  const uv = geometry.getAttribute("uv");
  const normal = geometry.getAttribute("normal");
  for (let i = 0; i < position.count; i += 1) {
    assert.ok(Math.abs(uv.getX(i) - position.getX(i)) < 1e-5 && Math.abs(uv.getY(i) - position.getY(i)) < 1e-5, `uv ${i} follows position`);
    assert.ok(Math.abs(normal.getZ(i) - 1) < 1e-6, `normal ${i} stays unit +Z`);
  }
});

test("clipped geometry preserves index order, normalized interleaved channels and tangent handedness", () => {
  const wall = new Mesh(quad(0, 4, 0, 4, 0), new MeshStandardMaterial());
  const trim = new Mesh(quad(2, 4, 0, 4, 0.003), new MeshStandardMaterial());
  const packed = new InterleavedBuffer(new Uint8Array([42, 0, 0, 42, 255, 0, 42, 255, 255, 42, 0, 255]), 3);
  wall.geometry.setAttribute("channels", new InterleavedBufferAttribute(packed, 2, 1, true));
  wall.geometry.setAttribute("tangent", new Float32BufferAttribute([
    1, 0, 0, -1, 0, 1, 0, 1, 0, 1, 0, 1, 1, 0, 0, 1,
  ], 4));
  resolveCoplanarSurfaces([world(wall, trim)]);
  const channels = wall.geometry.getAttribute("channels");
  assert.equal(channels.normalized, true);
  assert.deepEqual(channels.array, new Uint8Array([
    0, 0, 255, 0, 255, 255, 0, 255,
    0, 0, 128, 0, 128, 0, 128, 128,
    0, 0, 128, 128, 128, 255, 0, 255,
  ]));
  assert.deepEqual(wall.geometry.index!.array, new Uint16Array([4, 5, 6, 4, 6, 7, 8, 9, 10, 8, 10, 11]));
  const tangent = wall.geometry.getAttribute("tangent");
  const diagonal = Math.fround(Math.SQRT1_2);
  for (let i = 4; i < tangent.count; i++) {
    const cut = wall.geometry.getAttribute("position").getX(i) === 2;
    assert.deepEqual([tangent.getX(i), tangent.getY(i), tangent.getZ(i), tangent.getW(i)],
      cut ? [diagonal, diagonal, 0, -1] : [1, 0, 0, -1]);
  }
});

test("surfaces farther apart than the fighting range, or facing away, are left alone", () => {
  const wall = new Mesh(quad(0, 4, 0, 3, 0), new MeshStandardMaterial());
  const panel = new Mesh(quad(1, 2, 0, 3, 0.02), new MeshStandardMaterial());
  const back = new Mesh(quad(1, 2, 0, 3, 0), new MeshStandardMaterial());
  back.rotation.y = Math.PI;
  back.position.x = 3;
  const wallGeometry = wall.geometry;
  const stats = resolveCoplanarSurfaces([world(wall, panel, back)]);
  assert.equal(wall.geometry, wallGeometry);
  assert.equal(stats.conflicts, 0);
});

test("translucent or alpha-tested covers never clip what shows through them", () => {
  const wall = new Mesh(quad(0, 4, 0, 3, 0), new MeshStandardMaterial());
  const glass = new Mesh(quad(1, 2, 0, 3, 0.002), new MeshStandardMaterial({ transparent: true, opacity: 0.5 }));
  const grille = new Mesh(quad(2, 3, 0, 3, 0.002), new MeshStandardMaterial({ alphaTest: 0.5 }));
  const wallGeometry = wall.geometry;
  resolveCoplanarSurfaces([world(wall, glass, grille)]);
  assert.equal(wall.geometry, wallGeometry);
});

test("shared template geometry is copied before a clone is clipped", () => {
  const shared = quad(0, 4, 0, 3, 0);
  const loser = new Mesh(shared, new MeshStandardMaterial());
  const elsewhere = new Mesh(shared, new MeshStandardMaterial());
  elsewhere.position.x = 50;
  const trim = new Mesh(quad(1, 1.5, 0, 3, 0.003), new MeshStandardMaterial());
  resolveCoplanarSurfaces([world(loser, elsewhere, trim)]);
  assert.notEqual(loser.geometry, shared);
  assert.equal(elsewhere.geometry, shared);
  assert.equal(shared.index!.count, 6);
});

test("flush faces resolve per surface pair instead of per triangle", () => {
  // Two walls over the same area with different triangulations: a per-triangle
  // rule would leave a patchwork of both finishes.
  const a = new Mesh(quad(0, 2, 0, 3, 0), new MeshStandardMaterial());
  const bGeometry = new BufferGeometry();
  bGeometry.setAttribute("position", new Float32BufferAttribute([0, 0, 0, 2, 0, 0, 2, 3, 0, 0, 3, 0], 3));
  bGeometry.setIndex([0, 1, 3, 1, 2, 3]);
  const b = new Mesh(bGeometry, new MeshStandardMaterial());
  resolveCoplanarSurfaces([world(a, b)]);
  const remaining = [area(a), area(b)].sort((x, y) => x - y);
  assert.ok(remaining[0]! < 1e-6 && Math.abs(remaining[1]! - 6) < 1e-6, `one finish survives whole, got ${remaining.join(", ")}`);
});

test("a losing instance is lifted out and clipped while its siblings stay instanced", () => {
  const material = new MeshStandardMaterial();
  const courses = new InstancedMesh(quad(0, 4, 0, 1, 0), material, 2);
  courses.setMatrixAt(0, new Matrix4());
  courses.setMatrixAt(1, new Matrix4().makeTranslation(20, 0, 0));
  const plinth = new Mesh(quad(1, 2, 0, 1, 0.004), new MeshStandardMaterial());
  const stats = resolveCoplanarSurfaces([world(courses, plinth)]);

  assert.equal(stats.instancesExtracted, 1);
  const collapsed = new Matrix4();
  courses.getMatrixAt(0, collapsed);
  assert.ok(collapsed.elements.slice(0, 11).every((value) => value === 0), "the losing instance is collapsed");
  const untouched = new Matrix4();
  courses.getMatrixAt(1, untouched);
  assert.equal(untouched.elements[12], 20);
  const extracted = courses.children.find((child) => child.name.includes("coplanar-extract")) as InstancedMesh;
  assert.ok(extracted);
  extracted.updateMatrixWorld(true);
  assert.equal(covers(extracted, 1.53, 0.47), false);
  assert.equal(covers(extracted, 3.23, 0.61), true);
});

test("a shadow caster that loses to a non-caster keeps its shadow through a proxy", () => {
  const wall = new Mesh(quad(0, 4, 0, 3, 0), new MeshStandardMaterial());
  wall.castShadow = true;
  const trim = new Mesh(quad(1, 1.5, 0, 3, 0.002), new MeshStandardMaterial());
  trim.castShadow = false;
  const root = world(wall, trim);
  const stats = resolveCoplanarSurfaces([root]);
  assert.equal(stats.shadowProxies, 1);
  const proxy = root.children.find((child) => child.name === "coplanar-shadow-proxy") as Mesh;
  assert.ok(proxy?.castShadow);
  assert.equal((proxy.material as MeshStandardMaterial).colorWrite, false);
});

test("clipping an instance preserves its visible QA identity and original placement transform", () => {
  const courses = new InstancedMesh(quad(-2, 2, -0.5, 0.5, 0), new MeshStandardMaterial(), 2);
  courses.setMatrixAt(0, new Matrix4().makeTranslation(20, 0, 0));
  courses.setMatrixAt(1, new Matrix4().makeTranslation(40, 0, 0));
  courses.castShadow = true;
  courses.receiveShadow = true;
  const record = {
    placementId: "cover", moduleId: "cover-goods", semanticClass: "cover",
    representation: "module", materialMode: "pbr", groundingGapM: 0,
    dimensions: { x: 4, y: 1, z: 0.1 }, shadowMode: "cast_receive",
  };
  const sibling = { ...record, placementId: "sibling" };
  courses.userData.visualQaInstances = [record, sibling];
  const trim = new Mesh(quad(18.5, 19, -0.5, 0.5, 0.004), new MeshStandardMaterial());
  const scene = new Scene();
  scene.add(courses, trim);
  const camera = new PerspectiveCamera(50, 1.6, 0.05, 100);
  camera.position.set(20, 0, 5);
  camera.lookAt(20, 0, 0);
  const game = { scene, camera, getRenderedPropPlacements: () => [] } as unknown as Game;
  const targets = new Set(["cover"]);
  const before = collectVisibleAssetTelemetry(game, null, targets);
  assert.equal(before.visibleAssets.length, 1);

  const stats = resolveCoplanarSurfaces([scene]);
  assert.equal(stats.instancesExtracted, 1);
  const after = collectVisibleAssetTelemetry(game, null, targets);
  assert.deepEqual(after, before, "the surviving visible geometry keeps the same identity and screen bounds");
  assert.equal(courses.userData.visualQaInstances[0], null, "the collapsed instance no longer owns telemetry");
  assert.equal(courses.userData.visualQaInstances[1], sibling, "unaffected instance keeps its original record");
});
