import { parseGlb } from "../../../../scripts/assets/lib/glbTextures.mjs";
import { gzipAsset } from "./gzipAsset.mjs";

// These are reversible filters for gzip, never changes to the model. See
// restoreSceneModel.ts for the matching decoder. Keep a plain gzip copy if
// filtering saves little enough that another GLB allocation isn't worthwhile.
const INDEX = 1, FLOAT = 2, GRAY = 3;

function filterView(bytes, accessor) {
  const { componentType, type } = accessor;
  if (componentType === 5123 && type === "SCALAR" && bytes.length % 2 === 0) {
    // Nearby triangles repeat the same index steps. Keep the low and high
    // byte deltas separate so the nearly constant high bytes form long runs.
    const data = Buffer.alloc(bytes.length);
    for (let i = 0; i < bytes.length; i += 2) {
      data[i / 2] = bytes[i] - (i ? bytes[i - 2] : 0);
      data[(bytes.length + i) / 2] = bytes[i + 1] - (i ? bytes[i - 1] : 0);
    }
    return { kind: INDEX, data };
  }
  if (componentType === 5126 && bytes.length % 4 === 0) {
    // Each word has one distance byte. Zero consumes a literal from the
    // following stream. Compare raw bits so even signed zeros stay distinct.
    const last = new Map();
    const data = Buffer.alloc(bytes.length);
    let literal = bytes.length / 4;
    for (let i = 0; i < bytes.length / 4; i++) {
      const word = bytes.readUInt32LE(i * 4);
      const distance = i - (last.get(word) ?? -256);
      if (distance <= 255) data[i] = distance;
      else {
        if (literal + 4 >= bytes.length) return;
        literal = data.writeUInt32LE(word, literal);
      }
      last.set(word, i);
    }
    return { kind: FLOAT, data: data.subarray(0, literal) };
  }
  if (componentType === 5123 && type === "VEC4" && bytes.length % 8 === 0) {
    // Many facade vertex colors are opaque 16-bit grayscale.
    const data = Buffer.alloc(bytes.length / 4);
    for (let i = 0; i < bytes.length; i += 8) {
      const red = bytes.readUInt16LE(i);
      if (red !== bytes.readUInt16LE(i + 2) || red !== bytes.readUInt16LE(i + 4)
        || bytes.readUInt16LE(i + 6) !== 65535) return;
      data.writeUInt16LE(red, i / 4);
    }
    return { kind: GRAY, data };
  }
}

export function packSceneModel(bytes) {
  const original = gzipAsset(bytes, { level: 7 });
  const { json, bin } = parseGlb(bytes);
  if (!bin) return original;
  const views = new Map();
  for (const accessor of json.accessors ?? []) {
    const view = json.bufferViews?.[accessor.bufferView];
    if (!view || view.buffer !== 0 || view.byteStride || view.byteLength < 512 || views.has(view)) continue;
    views.set(view, accessor);
  }
  const blocks = [];
  const parts = [];
  let cursor = 0;
  for (const [view, accessor] of [...views].sort(([a], [b]) => (a.byteOffset ?? 0) - (b.byteOffset ?? 0))) {
    const offset = view.byteOffset ?? 0;
    const start = bin.byteOffset - bytes.byteOffset + offset;
    const length = view.byteLength;
    if (start < cursor || offset + length > bin.length) continue;
    const filtered = filterView(bin.subarray(offset, offset + length), accessor);
    if (!filtered) continue;
    blocks.push({ start, length, kind: filtered.kind });
    parts.push(bytes.subarray(cursor, start), filtered.data);
    cursor = start + length;
  }
  if (!blocks.length) return original;
  const header = Buffer.alloc(12 + blocks.length * 12);
  header.write("BZM1");
  header.writeUInt32LE(bytes.length, 4);
  header.writeUInt32LE(blocks.length, 8);
  blocks.forEach(({ start, length, kind }, i) => {
    header.writeUInt32LE(start, 12 + i * 12);
    header.writeUInt32LE(length, 16 + i * 12);
    header.writeUInt32LE(kind, 20 + i * 12);
  });
  const packed = gzipAsset(Buffer.concat([header, ...parts, bytes.subarray(cursor)]), { level: 7 });
  return packed.length < original.length * 0.99 ? packed : original;
}
