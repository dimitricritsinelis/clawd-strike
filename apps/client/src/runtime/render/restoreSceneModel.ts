// Inverse of scripts/lib/packSceneModel.mjs. The gzip checksum covers the
// header and payload. Throw on malformed blocks so loadSceneModel can retry
// the source URL. No glTF JSON parsing or persistent decode cache is needed.
export function restoreSceneModel(buffer: ArrayBuffer): ArrayBuffer {
  const input = new DataView(buffer);
  if (buffer.byteLength < 4 || input.getUint32(0) !== 0x425a4d31) return buffer; // BZM1
  const length = input.getUint32(4, true);
  const count = input.getUint32(8, true);
  let read = 12 + count * 12;
  // One distance byte per 32-bit word is the maximum possible expansion.
  if (length > (buffer.byteLength - read) * 4) throw new Error("Invalid model size");
  const source = new Uint8Array(buffer);
  const bytes = new Uint8Array(length);
  const output = new DataView(bytes.buffer);
  let write = 0;
  for (let block = 12; block < 12 + count * 12; block += 12) {
    const start = input.getUint32(block, true);
    const size = input.getUint32(block + 4, true);
    const kind = input.getUint32(block + 8, true);
    if (start < write || start + size > length) throw new Error("Invalid model block");
    bytes.set(source.subarray(read, read + start - write), write);
    read += start - write;
    if (kind === 1 && size % 2 === 0) {
      let low = 0, high = 0;
      for (let i = 0; i < size / 2; i++) {
        low += input.getUint8(read + i);
        high += input.getUint8(read + size / 2 + i);
        bytes[start + i * 2] = low;
        bytes[start + i * 2 + 1] = high;
      }
      read += size;
    } else if (kind === 2 && size % 4 === 0) {
      const codes = read;
      read += size / 4;
      for (let i = 0; i < size / 4; i++) {
        const distance = input.getUint8(codes + i);
        if (distance > i) throw new Error("Invalid model reference");
        const word = distance ? output.getUint32(start + (i - distance) * 4) : input.getUint32(read);
        output.setUint32(start + i * 4, word);
        if (!distance) read += 4;
      }
    } else if (kind === 3 && size % 8 === 0) {
      for (let i = start; i < start + size; i += 8) {
        const gray = input.getUint16(read);
        output.setUint16(i, gray);
        output.setUint16(i + 2, gray);
        output.setUint16(i + 4, gray);
        output.setUint16(i + 6, 65535);
        read += 2;
      }
    } else throw new Error("Invalid model filter");
    write = start + size;
  }
  if (length - write !== buffer.byteLength - read) throw new Error("Truncated model");
  bytes.set(source.subarray(read), write);
  return bytes.buffer;
}
