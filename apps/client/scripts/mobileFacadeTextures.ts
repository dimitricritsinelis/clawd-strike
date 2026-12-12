import { createHash } from "node:crypto";
import { mkdir, readdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import sharp from "sharp";
import type { Plugin } from "vite";
import {
  FACADE_TEXTURE_NAME, FACADE_TEXTURES, MOBILE_FACADE_TEXTURES, MOBILE_TEXTURE_SIZE,
} from "../src/runtime/assetManifests";

// A single image can supply several independent material channels. Lossless
// WebP avoids chroma subsampling on normal, roughness and occlusion maps.
function resize(file: string): Promise<Buffer> {
  return sharp(file)
    .resize(MOBILE_TEXTURE_SIZE, MOBILE_TEXTURE_SIZE, { fit: "inside", withoutEnlargement: true })
    .webp({ lossless: true, effort: 2 })
    .toBuffer();
}

export function mobileFacadeTextures(): Plugin {
  let sourceDir: string;
  return {
    name: "mobile-facade-textures",
    configResolved(config) {
      sourceDir = join(config.publicDir, FACADE_TEXTURES);
    },
    configureServer(server) {
      // Desktop development never pays for mobile conversions. A source edit
      // produces a different content address, so the old cache key can't match.
      const cache = new Map<string, Promise<Buffer>>();
      server.middlewares.use(MOBILE_FACADE_TEXTURES, async (req, res, next) => {
        const name = /^\/(.+)\.webp(?:\?|$)/.exec(req.url ?? "")?.[1];
        if (!name || !FACADE_TEXTURE_NAME.test(name)) return next();
        try {
          const data = cache.get(name) ?? resize(join(sourceDir, name));
          cache.set(name, data);
          const image = await data;
          res.setHeader("Content-Type", "image/webp");
          res.end(image);
        } catch (error) {
          cache.delete(name);
          next(error);
        }
      });
    },
    async writeBundle({ dir }) {
      if (!dir) throw new Error("Mobile textures require a build directory");
      const output = join(dir, MOBILE_FACADE_TEXTURES);
      await mkdir(output, { recursive: true });
      const names = (await readdir(sourceDir)).filter(name => FACADE_TEXTURE_NAME.test(name)).sort();
      const textures = await Promise.all(names.map(async name => {
        const data = await resize(join(sourceDir, name));
        const file = `${name}.webp`;
        await writeFile(join(output, file), data);
        return { file, source: `${FACADE_TEXTURES}${name}`, sha256: createHash("sha256").update(data).digest("hex") };
      }));
      const generator = `sharp@${sharp.versions.sharp} fit inside ${MOBILE_TEXTURE_SIZE}px, lossless WebP`;
      // Keep the mutable catalog beside models.json, outside the immutable texture tree.
      const catalog = join(dir, dirname(FACADE_TEXTURES), "mobile-textures.json");
      await writeFile(catalog, JSON.stringify({ generator, folder: MOBILE_FACADE_TEXTURES, textures }) + "\n");
    },
  };
}
