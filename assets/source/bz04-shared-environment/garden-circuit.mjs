// Refit the installed, textured skyline without rebuilding Blender finishes.
// From the repo root, run this with node, then apply the unit-spawn-b-courtyard
// facade package. The source shared scene is in the previous 56 m plan frame.
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { parseGlb, writeGlb } from "../../../scripts/assets/lib/glbTextures.mjs";

const root = new URL("../../../", import.meta.url);
const unit = "unit-spawn-b-courtyard";
const installed = new URL(`apps/client/public/assets/models/environment/bazaar/facades/${unit}/`, root);
const staging = new URL(`assets/source/${unit}/`, root);
const source = JSON.parse(readFileSync(new URL("apps/client/assets-src/maps/bazaar-map/map_spec.json", root)));
const { x, y, w, h } = source.global_dimensions.playable_boundary;
const { position, yawDeg } = source.authored_placements.find(p => p.modelId === "bz04_shared_environment");
assert.deepEqual([position.x, position.y, position.z, yawDeg], [28, 48, 0, 180]);
assert.equal(y, 0);
assert.equal(h, 92);
const filename = "bz04-shared-environment.glb";
const { json, bin } = parseGlb(readFileSync(new URL(filename, installed)));
const extras = json.scenes[json.scene].extras;
assert.ok(extras.bz04SharedEnvironment);
assert.equal(json.buffers.length, 1);
assert.ok(json.images.every(image => image.uri));

// Each building and its trims were batched by side. Assign absolute offsets
// to the nodes so rerunning the builder cannot accumulate a second shift.
const west = x, east = x + w - 56;
for (const node of json.nodes) {
  if (node.extras.bz04Target === "BG-GROUND") continue;
  const [primitive] = json.meshes[node.mesh].primitives;
  const { min, max } = json.accessors[primitive.attributes.POSITION];
  assert.ok(!node.matrix && !node.children && !node.rotation && !node.scale);
  if (max[0] < -28) node.translation = [west, 0, 0];
  else if (min[0] > 28) node.translation = [east, 0, 0];
  else assert.ok(max[2] < -48 || min[2] > 44, "Unexpected foreground mesh " + node.name);
}

// Subtract the complete walkable footprint from the surrounding ground so
// the two paving layers never meet at the same height inside a new lane.
const [ground] = json.meshes.find(mesh => mesh.name === "BG-GROUND").primitives;
const tileSize = json.materials[ground.material].extras.tileSizeM;
const { POSITION, NORMAL, TEXCOORD_0, COLOR_0 } = ground.attributes;
const color = json.bufferViews[json.accessors[COLOR_0].bufferView].byteOffset;
const tint = [0, 2, 4, 6].map(offset => bin.readUInt16LE(color + offset));
const positions = [], normals = [], uvs = [], colors = [], indices = [];
function pave(left, right, bottom, top) {
  if (top <= bottom) return;
  const i = positions.length / 3;
  for (const [u, v] of [[left, bottom], [left, top], [right, top], [right, bottom]]) {
    const dx = u - position.x, dz = v - position.y;
    positions.push(dx, 0, dz);
    normals.push(0, 1, 0);
    uvs.push(dx / tileSize, 1 + dz / tileSize);
    colors.push(...tint);
  }
  indices.push(i, i + 1, i + 2, i, i + 2, i + 3);
}
const rects = source.traversal_surfaces.map(s => s.rect);
const xs = [...new Set([x - 14, x + w + 14, ...rects.flatMap(r => [r.x, r.x + r.w])])].sort((a, b) => a - b);
rects.sort((a, b) => a.y - b.y);
for (let i = 1; i < xs.length; i++) {
  const left = xs[i - 1], right = xs[i];
  let bottom = position.y - 64;
  for (const r of rects) {
    if (r.x >= right || r.x + r.w <= left) continue;
    pave(left, right, bottom, r.y);
    bottom = Math.max(bottom, r.y + r.h);
  }
  pave(left, right, bottom, position.y + 64);
}

const replacement = new Map();
function update(index, data, size) {
  const accessor = json.accessors[index];
  assert.equal(accessor.byteOffset ?? 0, 0);
  assert.equal(accessor.componentType, data.BYTES_PER_ELEMENT === 4 ? 5126 : 5123);
  accessor.count = data.length / size;
  replacement.set(accessor.bufferView, Buffer.from(data.buffer));
}
assert.ok(positions.length / 3 <= 65535);
update(POSITION, new Float32Array(positions), 3);
update(NORMAL, new Float32Array(normals), 3);
update(TEXCOORD_0, new Float32Array(uvs), 2);
update(COLOR_0, new Uint16Array(colors), 4);
update(ground.indices, new Uint16Array(indices), 1);
json.accessors[POSITION].min = [-42 + west, 0, -64];
json.accessors[POSITION].max = [42 + east, 0, 64];
extras.bz04VisualBounds.min[0] = -42 + west;
extras.bz04VisualBounds.max[0] = 42 + east;

let offset = 0;
const chunks = [];
for (const [index, view] of json.bufferViews.entries()) {
  const data = replacement.get(index) ?? bin.subarray(view.byteOffset, view.byteOffset + view.byteLength);
  const pad = Buffer.alloc((4 - data.length % 4) % 4);
  chunks.push(data, pad);
  view.byteOffset = offset;
  view.byteLength = data.length;
  offset += data.length + pad.length;
}
json.buffers[0].byteLength = offset;

// Applying the package requires all three exports. Refuse to replace local
// staging work on the neighbouring courtyard or roof.
const output = writeGlb(json, Buffer.concat(chunks));
const pkg = JSON.parse(readFileSync(new URL("package.json", staging)));
for (const { file } of pkg.models) {
  const path = new URL(file, staging);
  const current = readFileSync(new URL(file, installed));
  const bytes = file === filename ? output : current;
  if (existsSync(path)) {
    const staged = readFileSync(path);
    if (bytes.equals(staged)) continue;
    assert.ok(current.equals(staged), "Unrelated staged work at " + path);
  }
  writeFileSync(path, bytes);
}
