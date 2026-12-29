import assert from "node:assert/strict";
import test from "node:test";
import { gunzipSync } from "node:zlib";
import { writeGlb } from "../../../../scripts/assets/lib/glbTextures.mjs";
import { restoreSceneModel } from "../../src/runtime/render/restoreSceneModel.ts";
import { gzipAsset } from "./gzipAsset.mjs";
import { packSceneModel } from "./packSceneModel.mjs";

function fixture() {
  const count = 4095;
  const indices = Buffer.alloc(count * 2);
  const positions = Buffer.alloc(count * 12);
  const gray = Buffer.alloc(count * 8);
  for (let i = 0; i < count; i++) {
    indices.writeUInt16LE((i * 11) % count, 2 * i);
    positions.writeFloatLE(i % 37, 12 * i);
    positions.writeFloatLE(i % 2 ? 0 : -0, 12 * i + 4);
    positions.writeFloatLE(-Math.PI, 12 * i + 8);
    for (const component of [0, 2, 4]) gray.writeUInt16LE((i * 117) % 65536, 8 * i + component);
    gray.writeUInt16LE(65535, 8 * i + 6);
  }
  const color = Buffer.from(gray);
  color.writeUInt16LE(3, color.length - 4);
  const bin = Buffer.concat([indices, Buffer.from([11, 12]), positions, gray, color, Buffer.from("image payload")]);
  const position = indices.length + 2;
  return writeGlb({
    buffers: [{ byteLength: bin.length }],
    bufferViews: [
      { buffer: 0, byteLength: indices.length },
      { buffer: 0, byteOffset: position, byteLength: positions.length },
      { buffer: 0, byteOffset: position + positions.length, byteLength: gray.length },
      { buffer: 0, byteOffset: position + positions.length + gray.length, byteLength: color.length },
    ],
    accessors: [
      { bufferView: 1, componentType: 5126, type: "VEC3", count },
      { bufferView: 0, componentType: 5123, type: "SCALAR", count },
      { bufferView: 2, componentType: 5123, type: "VEC4", count },
      { bufferView: 3, componentType: 5123, type: "VEC4", count },
      { bufferView: 1, componentType: 5126, type: "VEC3", count },
    ],
  }, bin);
}

const arrayBuffer = bytes => Uint8Array.from(bytes).buffer;

test("model filters preserve signed zeros, shared views, colored vertices, padding and embedded bytes", () => {
  const bytes = fixture();
  const original = Buffer.from(bytes);
  const packed = packSceneModel(bytes);
  assert.ok(packed.length < gzipAsset(original, { level: 7 }).length);
  assert.equal(packed[9], 3);
  const data = gunzipSync(packed);
  assert.equal(data.readUInt32LE(8), 3, "only indices, positions and grayscale should be filtered");
  assert.deepEqual(Buffer.from(restoreSceneModel(arrayBuffer(data))), original);
  assert.deepEqual(bytes, original);
  assert.deepEqual(packSceneModel(bytes), packed);
});

test("models without useful filters keep their original gzip and need no second allocation", () => {
  const bytes = writeGlb({ asset: { version: "2.0" } });
  assert.deepEqual(packSceneModel(bytes), gzipAsset(bytes, { level: 7 }));
  const raw = arrayBuffer(bytes);
  assert.equal(restoreSceneModel(raw), raw);
});

test("corrupt model lengths, overlaps, filters and backward references reject before parsing", () => {
  const data = gunzipSync(packSceneModel(fixture()));
  const prefix = 12 + data.readUInt32LE(8) * 12;
  const position = data.readUInt32LE(24);
  assert.throws(() => restoreSceneModel(arrayBuffer(data.subarray(0, -1))));
  for (const [offset, value] of [[4, 0xffffffff], [8, 0xffffffff], [24, 0], [20, 4], [prefix + position, 1]]) {
    const invalid = Buffer.from(data);
    invalid.writeUInt32LE(value, offset);
    assert.throws(() => restoreSceneModel(arrayBuffer(invalid)), /Invalid model/);
  }
});
