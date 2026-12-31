import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, rename, writeFile } from "node:fs/promises";
import { join, posix } from "node:path";
import { packSceneModel } from "./lib/packSceneModel.mjs";
import { gzipAsset } from "./lib/gzipAsset.mjs";
import sharp from "sharp";
import { externalizeGlbImages, parseGlb, writeGlb } from "../../../scripts/assets/lib/glbTextures.mjs";

const digest = bytes => createHash("sha256").update(bytes).digest("hex").slice(0, 32);
const imageName = /^[0-9a-f]{32}\.(?:jpg|webp|png)$/;
const sizes = { albedo: 2048, normal: 1536, arm: 1024, ui: 2048 };
const color = { quality: 85, smartSubsample: true, alphaQuality: 100, effort: 3 };
// Progressive scan ordering packs the same quantized coefficients more tightly.
const data = { quality: 85, chromaSubsampling: "4:4:4", progressive: true, optimiseScans: true };
const mobileColor = { ...color, quality: 98 };
const mobileLossless = { lossless: true, effort: 2 };
const mobileLimits = { maxDelta: 12, minPsnr: 45 };
const recipe = digest(JSON.stringify([sharp.versions, sizes, color, data, mobileColor, mobileLossless, mobileLimits]));
// Albedo carries visible grain. Normal and ARM store independent channels,
// so they must never share a subsampled chroma plane.
// Pin the encoder metric. With automatic tuning, libheif changed the
// error distribution enough to send dozens of maps to much larger fallbacks.
const avifColor = { quality: 58, chromaSubsampling: "4:2:0", effort: 5, tune: "ssim" };
const avifData = { quality: 53, chromaSubsampling: "4:4:4", effort: 5, tune: "ssim" };
const surfaceLimits = {
  albedo: { maxDelta: 48, minPsnr: 36 },
  normal: { maxDelta: 56, minPsnr: 30 },
  arm: { maxDelta: 56, minPsnr: 34 },
};
const halfLimits = {
  albedo: { maxDelta: 28, minPsnr: 42 },
  data: { maxDelta: 32, minPsnr: 40 },
};
// Near the acceptance floor, plaster can lose grain and packed masks can
// lose edge contrast. Spend some of the saved bytes on a second encoding.
const detailTargets = {
  albedo: { minPsnr: 36.2, maxDelta: 44, quality: 68 },
  arm: { minPsnr: 34.3, maxDelta: 37, quality: 63 },
};
const compactBytes = 64 * 1024;
const imageThreads = 1;
const surfaceRecipe = digest(JSON.stringify([recipe, avifColor, avifData, surfaceLimits, halfLimits, imageThreads]));
const detailRecipe = digest(JSON.stringify([surfaceRecipe, detailTargets, compactBytes]));

// Preserve the existing lossless mobile files for QA, older builds and retries.
export function resizeMobileFacade(source, size) {
  return sharp(source).resize(size, size, { fit: "inside", withoutEnlargement: true })
    .webp(mobileLossless).toBuffer();
}

// Measure against the same resized pixels a mobile player would see. High
// average fidelity alone can hide local errors on sharp colored edges.
async function smallerMobileColor(lossless) {
  const image = sharp(lossless);
  if ((await image.metadata()).hasAlpha) return null;
  const result = await image.webp(mobileColor).toBuffer();
  if (result.length >= lossless.length) return null;
  const pixels = bytes => sharp(bytes).raw().toBuffer();
  const [before, after] = await Promise.all([pixels(lossless), pixels(result)]);
  return measureCandidate(before, after, mobileLimits) ? result : null;
}

function measureCandidate(before, after, { maxDelta, minPsnr }) {
  if (before.length !== after.length) return null;
  let squared = 0, peak = 0;
  for (let i = 0; i < before.length; i++) {
    const delta = before[i] - after[i];
    peak = Math.max(peak, Math.abs(delta));
    if (peak > maxDelta) return null;
    squared += delta * delta;
  }
  const psnr = 10 * Math.log10(255 ** 2 * before.length / squared);
  return psnr >= minPsnr ? { psnr, peak } : null;
}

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
  const size = Math.min(sizes[role], Math.max(meta.width, meta.height));
  const resized = edge => sharp(source).resize(edge, edge, { fit: "inside", withoutEnlargement: true });
  const standard = edge => (role === "albedo" || role === "ui"
    ? resized(edge).webp(color) : resized(edge).jpeg(data)).toBuffer();
  const fallback = await standard(size);
  const limit = Math.min(fallback.length, source.length);

  // Keep small images, narrow strips and the full-alpha HUD on their existing
  // path. Measure every candidate against the source at the delivery cap.
  const scale = size / Math.max(meta.width, meta.height);
  if (role !== "ui" && size >= 1024 && Math.min(meta.width, meta.height) * scale >= 512) {
    const { data: pixels, info } = await resized(size).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    const measure = async (bytes, limits) => {
      if (bytes.length >= limit) return null;
      const sample = await sharp(bytes).resize(info.width, info.height, { fit: "fill", kernel: "linear" })
        .removeAlpha().raw().toBuffer();
      return measureCandidate(pixels, sample, limits);
    };
    // Only remove the finest mip when bilinear sampling recovers the detail.
    // A stricter color limit preserves fine timber grain at close range.
    const half = await standard(Math.ceil(size / 2));
    if (await measure(half, role === "albedo" ? halfLimits.albedo : halfLimits.data)) return half;
    const settings = role === "albedo" ? avifColor : avifData;
    const full = await resized(size).removeAlpha().avif(settings).toBuffer();
    const accepted = await measure(full, surfaceLimits[role]);
    if (accepted) {
      const target = detailTargets[role];
      if (target && (accepted.psnr < target.minPsnr || (full.length <= compactBytes && accepted.peak > target.maxDelta))) {
        // Tiny masks can afford the full color quality. Keep data at 4:4:4.
        const quality = full.length <= compactBytes / 2 ? detailTargets.albedo.quality : target.quality;
        const detail = await resized(size).removeAlpha().avif({ ...settings, quality }).toBuffer();
        const improved = await measure(detail, surfaceLimits[role]);
        if (improved && improved.psnr > accepted.psnr) return detail;
      }
      return full;
    }
  }
  return fallback.length < source.length ? fallback : null;
}

async function cachedImage(cache, source, role, encodeImage) {
  const version = Object.hasOwn(detailTargets, role) ? detailRecipe : role === "normal" ? surfaceRecipe : recipe;
  const file = join(cache, version + "-" + role + "-" + digest(source));
  try {
    const cached = await readFile(file);
    return cached.length ? cached : null;
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  const bytes = await encodeImage();
  // Two simultaneous builds can request the same source and encoding.
  const temp = file + "." + randomUUID();
  await writeFile(temp, bytes ?? Buffer.alloc(0));
  await rename(temp, file);
  return bytes;
}

function imageRoles(json, materials = json.materials ?? []) {
  const roles = new Map();
  const register = (texture, role) => {
    if (!texture) return;
    const index = json.textures[texture.index].source;
    roles.set(index, roles.has(index) && roles.get(index) !== role ? "lossless" : role);
  };
  for (const material of materials) {
    const opaque = !material.alphaMode || material.alphaMode === "OPAQUE";
    register(material.pbrMetallicRoughness?.baseColorTexture, opaque ? "albedo" : "lossless");
    register(material.normalTexture, "normal");
    register(material.pbrMetallicRoughness?.metallicRoughnessTexture, "arm");
    register(material.occlusionTexture, "arm");
  }
  return roles;
}

// GLTFLoader parses every scene, but skips unattached nodes and materials.
// Only start photos for the meshes the parser is about to request.
function activeModelImages(json) {
  const pending = (json.scenes ?? []).flatMap(scene => scene.nodes ?? []);
  const visited = new Set(), used = new Set();
  while (pending.length) {
    const index = pending.pop();
    if (visited.has(index)) continue;
    visited.add(index);
    const node = json.nodes[index];
    if (node.children) pending.push(...node.children);
    for (const primitive of json.meshes?.[node.mesh]?.primitives ?? []) used.add(primitive.material);
  }
  const materials = (json.materials ?? []).filter((_, index) => used.has(index));
  return [...imageRoles(json, materials).keys()].map(index => json.images?.[index]?.uri)
    .filter(uri => uri?.startsWith("/") && /\.(?:png|jpe?g|webp)$/i.test(uri));
}

// Source catalogs, QA and installed source assets stay untouched. A small URL
// table in the hashed game bundle selects immutable derivatives for this build.
export async function packScene(dir, cache, paths, emit, onModelImages) {
  const urls = {};
  const emitted = new Set();
  const read = url => readFile(join(dir, url));
  if (paths.market) {
    // Keep the complete WAV, including its header, bit-exact. Adjacent
    // stereo frames have similar samples. Group the deltas by byte plane
    // so native gzip can compress the mostly quiet high bytes.
    const wav = await read(paths.market);
    if (wav.length % 4 === 0) {
      const planes = Buffer.alloc(wav.length);
      for (let i = 0; i < wav.length; i += 2) {
        const delta = wav.readUInt16LE(i) - (i < 4 ? 0 : wav.readUInt16LE(i - 4));
        planes[i / 2] = delta;
        planes[(wav.length + i) / 2] = delta >> 8;
      }
      const bytes = gzipAsset(planes);
      if (bytes.length < wav.length) {
        urls[paths.market] = "/build/audio/market-" + digest(bytes) + ".bin";
        emit(urls[paths.market], bytes);
      }
    }
  }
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
  const modelUrl = bytes => publish(packSceneModel(bytes), ".bin");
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
      // Start the active model's referenced photos alongside its geometry.
      // Keep the source URLs so mobile and fallback selection stay in the loader.
      if (onModelImages) {
        const images = activeModelImages(json);
        if (images.length) onModelImages(urls[source], images);
      }
    }
  }
  // Preserve all character and first-person pixels, sockets and animation data.
  for (const path of paths.characters ?? []) {
    const source = await read(path);
    urls[path] = modelUrl(source);
    if (path === paths.headlessCharacter) {
      // The windowless loader supplies texture slots locally. Keep all
      // material, animation and mesh data, including both levels of detail.
      const rig = externalizeGlbImages(source, "headless/");
      if (rig.changed) urls[path + ".rig"] = modelUrl(rig.glb);
    }
  }

  await mkdir(cache, { recursive: true });
  const pending = new Set(images.keys());
  if (paths.mobile) for (const name of textures) pending.add(posix.join(textureDir, name));
  const queue = [...pending];
  const mobileEntries = [];
  const worker = async () => {
    while (queue.length) {
      const url = queue.pop();
      const source = extracted.get(url) ?? await read(url);
      const role = images.get(url);
      if (paths.mobile && posix.dirname(url) === textureDir && textures.has(posix.basename(url))) {
        const { folder, size } = paths.mobile;
        const file = posix.basename(url) + ".webp";
        const mobile = posix.join(folder, file);
        const lossless = await cachedImage(cache, source, "mobile-" + size, () => resizeMobileFacade(source, size));
        const sha256 = createHash("sha256").update(lossless).digest("hex");
        emit(mobile, lossless);
        mobileEntries.push({ file, source: url, sha256 });
        // Only opaque color gets a candidate. Data channels, cutouts and
        // unclassified maps stay lossless.
        if (role === "albedo") {
          const color = await cachedImage(cache, lossless, "mobile-color", () => smallerMobileColor(lossless));
          if (color) urls[mobile] = publish(color, ".webp");
        }
      }
      if (!role) continue;
      const bytes = await cachedImage(cache, source, role, () => encode(source, role));
      if (bytes) {
        const ext = bytes[0] === 0xff ? ".jpg" : bytes.toString("ascii", 4, 12) === "ftypavif" ? ".avif" : ".webp";
        urls[url] = publish(bytes, ext);
      } else if (!extracted.has(url)) urls[url] = publish(source, posix.extname(url));
    }
  };
  // libheif changes AVIF tiling with the host's CPU count. Keep four images
  // in flight but pin the threads per image to make content hashes portable.
  const previousThreads = sharp.concurrency();
  sharp.concurrency(imageThreads);
  try {
    await Promise.all(Array.from({ length: 4 }, worker));
  } finally {
    sharp.concurrency(previousThreads);
  }
  if (paths.mobile) {
    const { folder, size } = paths.mobile;
    // Stable ordering is important when identical copies finish out of order.
    mobileEntries.sort((a, b) => a.file.localeCompare(b.file));
    const first = new Map();
    for (const { file, sha256 } of mobileEntries) {
      const url = posix.join(folder, file);
      if (urls[url]) continue;
      if (first.has(sha256)) urls[url] = first.get(sha256);
      else first.set(sha256, url);
    }
    const generator = `sharp@${sharp.versions.sharp} fit inside ${size}px, lossless WebP`;
    emit(posix.join(posix.dirname(paths.facades), "mobile-textures.json"),
      Buffer.from(JSON.stringify({ generator, folder, textures: mobileEntries }) + "\n"));
  }
  return Object.fromEntries(Object.entries(urls).sort(([a], [b]) => a.localeCompare(b)));
}
