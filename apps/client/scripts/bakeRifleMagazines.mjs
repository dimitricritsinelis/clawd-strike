// pnpm --filter @clawd-strike/client assets:rifle-magazines
// Reuse the installed vertex streams and texture coordinates.
// Bake the moving face lists and sealed receiver interiors offline.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { Texture, Triangle, Vector2, Vector3 } from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { buildCarbine } from "../src/runtime/enemies/SquadRifle.ts";

const bytes = readFileSync(new URL("../public/assets/models/characters/enemy_raider_next/raider.glb", import.meta.url));
const loader = new GLTFLoader().register(() => ({ name: "GeometryOnly", loadTexture: async () => new Texture() }));
const { scene } = await loader.parseAsync(Uint8Array.from(bytes).buffer, "");
scene.updateMatrixWorld(true);
const gun = scene.getObjectByName("Raider_Rifle");
const frame = scene.getObjectByName("MuzzleSocket").matrixWorld.clone().invert().multiply(gun.matrixWorld);
const { position, normal, uv } = gun.geometry.attributes;
const indices = Array.from(gun.geometry.index.array);
const body = indices.filter(i => i >= 198 && i <= 837);
const plate = indices.filter(i => i >= 3841 && i <= 3901);
assert.equal(body.length, 590 * 3);
assert.equal(plate.length, 24 * 3);
const p = Array.from({ length: position.count }, (_, i) => new Vector3().fromBufferAttribute(position, i).applyMatrix4(frame).multiplyScalar(1000));
const n = p.map((_, i) => new Vector3().fromBufferAttribute(normal, i).transformDirection(frame));
const uvAt = p.map((_, i) => new Vector2().fromBufferAttribute(uv, i));
const st = ([a,b,c]) => (uvAt[b].x-uvAt[a].x)*(uvAt[c].y-uvAt[a].y)-(uvAt[c].x-uvAt[a].x)*(uvAt[b].y-uvAt[a].y);
const normalAt = ([a,b,c]) => p[b].clone().sub(p[a]).cross(p[c].clone().sub(p[a])).normalize();

// Weld positions for topology, but preserve separate normal and UV charts.
const positions = new Map();
const id = p.map((point, i) => {
  const key = point.toArray().join();
  if (!positions.has(key)) positions.set(key, i);
  return positions.get(key);
});
let faces = Array.from({ length: body.length / 3 }, (_, i) => body.slice(3*i, 3*i+3));
const parent = p.map((_, i) => i);
const chart = i => parent[i] === i ? i : (parent[i] = chart(parent[i]));
for (const [a,b,c] of faces) parent[chart(a)] = parent[chart(b)] = chart(c);
const source = faces.map(t => new Triangle(...t.map(i => p[i])));
const offsets = new Map();
function error(a, b) {
  const key = Math.min(a,b) * p.length + Math.max(a,b);
  if (!offsets.has(key)) {
    const mid = p[a].clone().lerp(p[b], .5), q = new Vector3();
    offsets.set(key, Math.min(...source.map(t => t.closestPointToPoint(mid, q).distanceTo(mid))));
  }
  return offsets.get(key);
}
// Estimate silhouette loss in each direction as the outside edge moves.
const points = [...new Set(body.map(i => id[i]))];
const hull = Array.from({ length: 1800 }, (_, i) => {
  const a = i * 2.399963, z = 2*(i+.5)/1800-1, r = Math.sqrt(1-z*z);
  const axis = new Vector3(r*Math.cos(a), r*Math.sin(a), z);
  const order = points.slice().sort((a,b) => p[b].dot(axis)-p[a].dot(axis));
  return { axis, order, extent: p[order[0]].dot(axis) };
});

while (faces.length > 282) {
  const nodes = new Map();
  for (const face of faces) for (const i of face) {
    if (!nodes.has(id[i])) nodes.set(id[i], { edges: new Set(), charts: new Map(), faces: [], loss: 0 });
    const node = nodes.get(id[i]);
    node.charts.set(chart(i), i);
    node.faces.push({ i, face, unit: normalAt(face), area: st(face) });
    for (const j of face) if (i !== j) node.edges.add(id[j]);
  }
  for (const { axis, order, extent } of hull) {
    const a = order.find(i => nodes.has(i)), b = order.find(i => i !== a && nodes.has(i));
    nodes.get(a).loss = Math.max(nodes.get(a).loss, extent - p[b].dot(axis));
  }
  let best = Infinity, collapse;
  for (const [a, node] of nodes) for (const b of node.edges) {
    const dst = nodes.get(b), change = new Map();
    // Link condition prevents holes and pinched edges.
    if ([...node.edges].filter(i => dst.edges.has(i)).length !== 2) continue;
    let cost = 10 * node.loss + .001 * p[a].distanceToSquared(p[b]);
    for (const { i, face, unit, area } of node.faces) {
      if (face.some(k => id[k] === b)) continue;
      const j = dst.charts.get(chart(i));
      if (j === undefined) { cost = Infinity; break; }
      const t = face.map(k => k === i ? j : k), v = normalAt(t), dot = v.dot(unit);
      const average = n[t[0]].clone().add(n[t[1]]).add(n[t[2]]).normalize();
      if (dot < .04 || st(t)*area < 0 || average.dot(v) < -.001) { cost = Infinity; break; }
      const length = Math.max(...t.map(k => p[k].distanceTo(p[b])));
      const span = Math.max(...t.map(k => uvAt[k].distanceTo(uvAt[j])));
      const fit = Math.abs(p[a].clone().sub(p[b]).dot(v)) + (1-dot) + .8*n[i].distanceTo(n[j])
        + .2*Math.abs(Math.log(Math.max(.01, Math.abs(st(t)/area))));
      cost = Math.max(cost, ...t.map(k => 2.55*error(k,j)), fit + .002*Math.max(0,length-49)**2 + 60*Math.max(0,span-.10));
      change.set(i,j);
    }
    if (cost < best) { best = cost; collapse = { a, b, change }; }
  }
  assert.ok(collapse, "No manifold contraction remains");
  const { a, b, change } = collapse;
  faces = faces.filter(t => !(t.some(i => id[i] === a) && t.some(i => id[i] === b))).map(t => t.map(i => change.get(i) ?? i));
}
// At the top of the curved shell the donor has two sliver triangles
// whose three corners are collinear. Turn the shared diagonal into
// the adjacent patch on the same UV island to give each face area.
for (const [a,b,c,d] of [[328,332,296,335], [650,688,685,692]]) {
  const sliver = faces.find(t => t.includes(a) && t.includes(b) && t.includes(c));
  const neighbor = faces.find(t => t.includes(a) && t.includes(c) && t.includes(d));
  assert.ok(sliver && neighbor);
  sliver[sliver.indexOf(c)] = d;
  neighbor[neighbor.indexOf(a)] = b;
}
const curved = [...faces.flat(), ...plate];
assert.equal(curved.length, 306 * 3);
const edges = new Set();
for (let i=0; i<curved.length; i+=3) for (let j=0; j<3; j++) {
  const a = id[curved[i+j]], b = id[curved[i+(j+1)%3]];
  assert.ok(a !== b && !edges.has(a+"/"+b));
  edges.add(a+"/"+b);
}
for (const edge of edges) assert.ok(edges.has(edge.split("/").reverse().join("/")));


// Offline only. Supply the assembled source geometry and exclude every
// moving part from both sides of the enclosure test.
function hiddenFaces(geometry, moving) {
  const position = geometry.getAttribute("machined") ?? geometry.getAttribute("position");
  const points = Array.from({ length: position.count }, (_, i) =>
    [position.getX(i), position.getY(i), position.getZ(i)].map(x => x * 1000));
  const index = Array.from(geometry.index.array);
  const triangles = Array.from({ length: index.length / 3 }, (_, i) => index.slice(3*i, 3*i+3));
  // Normals and UVs split a closed extrusion into several islands. Use
  // identical positions only, never a tolerance weld across a real gap.
  const unique = new Map();
  const weld = points.map((v, i) => {
    const key = v.join();
    if (!unique.has(key)) unique.set(key, i);
    return unique.get(key);
  });
  const parent = weld.slice();
  const root = i => parent[i] === i ? i : (parent[i] = root(parent[i]));
  for (const [a,b,c] of triangles) parent[root(a)] = parent[root(b)] = root(c);
  const groups = new Map();
  const fixed = [];
  for (const [i, t] of triangles.entries()) {
    if (t.some(moving)) continue;
    const k = root(t[0]);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(t.map(j => weld[j]));
    fixed.push(i);
  }
  const sub = (a,b) => a.map((x, i) => x-b[i]);
  const dot = ([x,y,z], [u,v,w]) => x*u+y*v+z*w;
  const cross = ([x,y,z], [u,v,w]) => [y*w-z*v,z*u-x*w,x*v-y*u];
  const remove = new Set();
  for (const faces of groups.values()) {
    // Each edge needs exactly one reverse edge. The oriented planes of a
    // convex solid bound every one of its vertices from the outside.
    const edges = new Set();
    for (const f of faces) for (let j=0; j<3; j++) edges.add(f[j]+"/"+f[(j+1)%3]);
    if (edges.size !== 3*faces.length || [...edges].some(e => !edges.has(e.split("/").reverse().join("/")))) continue;
    const vertices = [...new Set(faces.flat())];
    if (vertices.length - edges.size/2 + faces.length !== 2) continue;
    const planes = faces.map(([i,j,k]) => {
      const a = points[i], n = cross(sub(points[j], a), sub(points[k], a));
      const length = Math.hypot(...n), offset = dot(a,n);
      return v => (dot(v,n)-offset)/length;
    });
    if (!planes.every(d => vertices.every(i => d(points[i]) <= .0001))) continue;
    // A triangle is inside this one convex body if all three corners
    // clear every plane. Reserve 0.01 mm for rounding at the boundary.
    const inside = points.map(p => planes.every(d => d(p) < -.01));
    for (const i of fixed) if (triangles[i].every(j => inside[j])) remove.add(i);
  }
  return [...remove].sort((a,b) => a-b);
}

const carbine = buildCarbine(gun, scene.getObjectByName("MuzzleSocket"), gun.material);
const moving = i => i >= 1470 && i < 1734;
const straight = Array.from(carbine.index.array).filter(moving);
assert.equal(straight.length, 136 * 3);
const hidden = [];
for (const i of hiddenFaces(carbine, moving)) {
  const range = hidden.at(-1);
  if (range?.[1] === i) range[1]++;
  else hidden.push([i, i + 1]);
}

function shape(geometry) {
  const hash = createHash("sha256");
  for (const attr of [geometry.attributes.position, geometry.attributes.normal, geometry.attributes.uv, geometry.index]) {
    hash.update(attr.array);
  }
  return hash.digest("hex");
}

const data = { rifle: shape(gun.geometry), carbine: shape(carbine), curved, straight, hidden };
writeFileSync(new URL("../src/runtime/enemies/magazineFaces.json", import.meta.url), JSON.stringify(data) + "\n");
console.log("Moving faces per magazine", curved.length / 3, straight.length / 3);
console.log("Sealed carbine faces", hidden.reduce((total, [a,b]) => total + b-a, 0));
