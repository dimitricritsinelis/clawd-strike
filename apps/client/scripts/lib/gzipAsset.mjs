import { gzipSync } from "node:zlib";

// RFC 1952 byte 9 identifies the compressor's OS. Use the Unix marker from
// Linux CI so the same immutable asset keeps its URL on macOS builds too.
export function gzipAsset(bytes, options) {
  const packed = gzipSync(bytes, options);
  packed[9] = 3;
  return packed;
}
