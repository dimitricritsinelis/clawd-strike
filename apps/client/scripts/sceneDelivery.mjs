import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, rename, writeFile } from "node:fs/promises";
import { join, posix } from "node:path";
import sharp from "sharp";
import { externalizeGlbImages, parseGlb, writeGlb } from "../../../scripts/assets/lib/glbTextures.mjs";

const digest = bytes => createHash("sha256").update(bytes).digest("hex").slice(0, 32);
const output = "/build/bazaar/";
const imageName = /^[0-9a-f]{32}\.(?:jpg|webp|png)$/;

// Do not change resolution, profile or even the hidden RGB of transparent
// pixels. Only ship the WebP when it is smaller AND decodes identically.
export async function smallerLosslessWebp(source) {
  const metadata = await sharp(source).metadata();
  if (metadata.depth !== "uchar" || metadata.hasProfile || metadata.orientation || metadata.pages > 1) return null;
  const result = await sharp(source).webp({ lossless: true, effort: 2 }).toBuffer();
  if (result.length >= source.length) return null;
  const pixels = bytes => sharp(bytes).ensureAlpha().raw().toBuffer();
  const [before, after] = await Promise.all([pixels(source), pixels(result)]);
  return before.equals(after) ? result : null;
}

// Cache the expensive encode locally. Include the source digest and codec
// versions in the cache key. Public URLs always hash the actual output bytes.
async function encode(source, cache) {
  const file = join(cache, digest(source) + ".webp");
  try {
    const cached = await readFile(file);
    return cached.length ? cached : null;
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  const bytes = await smallerLosslessWebp(source);
  // A cancelled or concurrent build must never publish a partial WebP.
  const temp = file + "." + process.pid;
  await writeFile(temp, bytes ?? Buffer.alloc(0));
  await rename(temp, file);
  return bytes;
}

export async function packScene(dir, cache, { facades, props, walls, floors }) {
  const textureDir = posix.join(posix.dirname(facades), "textures");
  const files = (await readdir(join(dir, textureDir))).filter(name => imageName.test(name)).sort();
  const textures = new Map(files.map(name => [name, posix.join(textureDir, name)]));
  const desktopImages = {};
  const read = url => readFile(join(dir, url));
  const emit = async (bytes, ext) => {
    const url = output + digest(bytes) + ext;
    await writeFile(join(dir, url), bytes);
    return url;
  };
  await Promise.all([mkdir(join(dir, output), { recursive: true }), mkdir(cache, { recursive: true })]);
  // Bounded concurrency keeps the current mobile texture build within budget.
  const pngs = files.filter(name => name.endsWith(".png"));
  const worker = async () => {
    while (pngs.length) {
      const url = textures.get(pngs.pop());
      const compressed = await encode(await read(url), cache);
      if (compressed) desktopImages[url] = await emit(compressed, ".webp");
    }
  };
  await Promise.all(Array.from({ length: 4 }, worker));

  // The existing material URLs remain valid for direct map references.
  // Reuse matching facade JPEGs in the desktop wall and floor packs.
  for (const path of [walls, floors]) {
    const manifest = JSON.parse(await read(path));
    const seen = new Map();
    for (const material of manifest.materials) {
      for (const tier of Object.values(material.textures)) {
        for (const [channel, relative] of Object.entries(tier)) {
          if (!relative.endsWith(".jpg")) continue;
          if (!seen.has(relative)) {
            const original = posix.join(posix.dirname(path), relative);
            const name = digest(await read(original)) + ".jpg";
            seen.set(relative, textures.get(name) ?? relative);
          }
          tier[channel] = seen.get(relative);
        }
      }
    }
    await writeFile(join(dir, path), JSON.stringify(manifest));
  }

  // Keep original models and MD5 inventories for mobile, QA, and fallback.
  // Canonicalize image URIs before emitting the new content-addressed GLBs.
  for (const path of [facades, props]) {
    const manifest = JSON.parse(await read(path));
    for (const model of manifest.models) {
      const source = posix.join(posix.dirname(path), model.url);
      const bytes = await read(source);
      if (source.endsWith(".gltf")) {
        for (const image of JSON.parse(bytes).images ?? []) {
          if (!image.uri || image.uri.startsWith("data:")) continue;
          const original = posix.join(posix.dirname(source), image.uri);
          const name = digest(await read(original)) + posix.extname(original);
          const shared = textures.get(name);
          if (shared) desktopImages[original] = desktopImages[shared] ?? shared;
        }
        continue;
      }
      const packed = externalizeGlbImages(bytes, "extracted/");
      const { json, bin } = parseGlb(packed.glb);
      for (const image of json.images ?? []) {
        const name = posix.basename(image.uri);
        const extracted = packed.textures.get(name);
        image.uri = extracted
          ? textures.get(name) ?? await emit(extracted, posix.extname(name))
          : posix.join(posix.dirname(source), image.uri);
      }
      model.desktopUrl = await emit(writeGlb(json, bin), ".glb");
    }
    manifest.desktopImages = Object.fromEntries(Object.entries(desktopImages).sort(([a], [b]) => a.localeCompare(b)));
    await writeFile(join(dir, path), JSON.stringify(manifest));
  }
}
