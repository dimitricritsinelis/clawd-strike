import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, rename, writeFile } from "node:fs/promises";
import { join, posix } from "node:path";
import { gzipAsset } from "./lib/gzipAsset.mjs";
import sharp from "sharp";
import { externalizeGlbImages, parseGlb, writeGlb } from "../../../scripts/assets/lib/glbTextures.mjs";

const digest = bytes => createHash("sha256").update(bytes).digest("hex").slice(0, 32);
const imageName = /^[0-9a-f]{32}\.(?:jpg|webp|png)$/;
const sizes = { albedo: 2048, normal: 1536, arm: 1024, ui: 2048 };
const color = { quality: 85, smartSubsample: true, alphaQuality: 100, effort: 3 };
const data = { quality: 85, chromaSubsampling: "4:4:4" };
const recipe = digest(JSON.stringify([sharp.versions, sizes, color, data]));

// Unclassified and cutout textures can carry data even under zero alpha.
export async function smallerLosslessWebp(source) {
  const metadata = await sharp(source).metadata();
  if (metadata.depth !== "uchar" || metadata.hasProfile || metadata.orientation || metadata.pages > 1) return null;
  const result = await sharp(source).webp({ lossless: true, effort: 2 }).toBuffer();
  if (result.length >= source.length) return null;
  const pixels = bytes => sharp(bytes).ensureAlpha().raw().toBuffer();
  const [before, after] = await Promise.all([pixels(source), pixels(result)]);
  return before.equals(after) ? result : null;
}

async function encode(source, role) {
  const image = sharp(source);
  const meta = await image.metadata();
  if (meta.depth !== "uchar" || meta.orientation || meta.pages > 1 || meta.space !== "srgb") return null;
  if (role === "lossless" || (role !== "ui" && meta.hasAlpha && !(await image.stats()).isOpaque)) {
    return smallerLosslessWebp(source);
  }
  // Keep full color detail on paving, walls and facades. ARM packs independent
  // channels, and normal maps store directions. Neither can use WebP's 4:2:0.
  image.resize(sizes[role], sizes[role], { fit: "inside", withoutEnlargement: true });
  const result = await (role === "albedo" || role === "ui" ? image.webp(color) : image.jpeg(data)).toBuffer();
  return result.length < source.length ? result : null;
}

async function cachedImage(source, role, cache) {
  const file = join(cache, recipe + "-" + role + "-" + digest(source));
  try {
    const cached = await readFile(file);
    return cached.length ? cached : null;
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  const bytes = await encode(source, role);
  // Two simultaneous builds can request the same source and encoding.
  const temp = file + "." + randomUUID();
  await writeFile(temp, bytes ?? Buffer.alloc(0));
  await rename(temp, file);
  return bytes;
}

function imageRoles(json) {
  const roles = new Map();
  const register = (texture, role) => {
    if (!texture) return;
    const index = json.textures[texture.index].source;
    roles.set(index, roles.has(index) && roles.get(index) !== role ? "lossless" : role);
  };
  for (const material of json.materials ?? []) {
    register(material.pbrMetallicRoughness?.baseColorTexture, "albedo");
    register(material.normalTexture, "normal");
    register(material.pbrMetallicRoughness?.metallicRoughnessTexture, "arm");
    register(material.occlusionTexture, "arm");
  }
  return roles;
}

// Source catalogs, QA and installed source assets stay untouched. A small URL
// table in the hashed game bundle selects immutable derivatives for this build.
export async function packScene(dir, cache, paths, emit) {
  const urls = {};
  const emitted = new Set();
  const read = url => readFile(join(dir, url));
  const publish = (bytes, ext) => {
    const url = "/build/bazaar/" + digest(bytes) + ext;
    if (!emitted.has(url)) emit(url, bytes);
    emitted.add(url);
    return url;
  };
  const images = new Map();
  const register = (url, role) => {
    const existing = images.get(url);
    const known = Object.hasOwn(sizes, role) && (!existing || existing === role);
    images.set(url, known ? role : "lossless");
  };
  for (const path of [paths.walls, paths.floors]) {
    const manifest = JSON.parse(await read(path));
    for (const material of manifest.materials) {
      for (const tier of Object.values(material.textures)) {
        for (const [channel, relative] of Object.entries(tier)) {
          register(posix.join(posix.dirname(path), relative), channel);
        }
      }
    }
  }
  for (const folder of paths.directFolders ?? []) {
    for (const file of await readdir(join(dir, folder), { recursive: true })) {
      if (!/\.(png|jpg|webp)$/.test(file)) continue;
      const role = file.includes("_nor_") ? "normal" : file.includes("_arm_") ? "arm"
        : /_(diff|albedo)[_.]/.test(file) ? "albedo" : "lossless";
      register(posix.join(folder, file.replaceAll("\\", "/")), role);
    }
  }
  if (paths.banner) register(paths.banner, "ui");

  const textureDir = posix.join(posix.dirname(paths.facades), "textures");
  const textures = new Set((await readdir(join(dir, textureDir))).filter(name => imageName.test(name)));
  const extracted = new Map();
  // Binary extension prevents static servers from treating the gzip container
  // as a negotiated Content-Encoding and decoding the same stream twice.
  const modelUrl = bytes => publish(gzipAsset(bytes, { level: 7 }), ".bin");
  for (const path of [paths.facades, paths.props]) {
    for (const model of JSON.parse(await read(path)).models) {
      const source = posix.join(posix.dirname(path), model.url);
      const resolve = uri => posix.join(posix.dirname(source), uri);
      const bytes = await read(source);
      const gltf = source.endsWith(".gltf");
      const packed = gltf ? null : externalizeGlbImages(bytes, "extracted/");
      const { json, bin } = gltf ? { json: JSON.parse(bytes) } : parseGlb(packed.glb);
      const roles = imageRoles(json);
      for (const [index, image] of (json.images ?? []).entries()) {
        if (!image.uri || image.uri.startsWith("data:")) continue;
        const name = posix.basename(image.uri);
        const embedded = packed?.textures.get(name);
        if (embedded && !textures.has(name)) {
          image.uri = publish(embedded, posix.extname(name));
          extracted.set(image.uri, embedded);
        } else {
          image.uri = embedded ? posix.join(textureDir, name) : resolve(image.uri);
        }
        register(image.uri, roles.get(index) ?? "lossless");
      }
      if (gltf) {
        // The installed .gltf props each have one external binary buffer.
        // Embed it untouched to avoid a dependent request on the critical path.
        const [buffer] = json.buffers ?? [];
        if (!buffer || json.buffers.length !== 1 || !buffer.uri || buffer.uri.startsWith("data:")) continue;
        const geometry = await read(resolve(buffer.uri));
        if (geometry.length !== buffer.byteLength) throw new Error("Invalid buffer length in " + source);
        delete buffer.uri;
        urls[source] = modelUrl(writeGlb(json, geometry));
      } else {
        urls[source] = modelUrl(writeGlb(json, bin));
      }
    }
  }
  // Preserve all character and first-person pixels, sockets and animation data.
  for (const path of paths.characters ?? []) urls[path] = modelUrl(await read(path));

  await mkdir(cache, { recursive: true });
  const pending = [...images.entries()];
  const worker = async () => {
    while (pending.length) {
      const [url, role] = pending.pop();
      const source = extracted.get(url) ?? await read(url);
      const bytes = await cachedImage(source, role, cache);
      if (bytes) urls[url] = publish(bytes, bytes[0] === 0xff ? ".jpg" : ".webp");
      else if (!extracted.has(url)) urls[url] = publish(source, posix.extname(url));
    }
  };
  await Promise.all(Array.from({ length: 4 }, worker));
  return Object.fromEntries(Object.entries(urls).sort(([a], [b]) => a.localeCompare(b)));
}
