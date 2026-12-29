import { join } from "node:path";
import type { Plugin } from "vite";
import {
  FACADE_TEXTURE_NAME, FACADE_TEXTURES, MOBILE_FACADE_TEXTURES, MOBILE_TEXTURE_SIZE,
} from "../src/runtime/assetManifests";

import { resizeMobileFacade } from "./sceneDelivery.mjs";

export function mobileFacadeTextures(): Plugin {
  let sourceDir: string;
  return {
    name: "mobile-facade-textures",
    apply: "serve",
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
          const data = cache.get(name) ?? resizeMobileFacade(join(sourceDir, name), MOBILE_TEXTURE_SIZE);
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
  };
}
