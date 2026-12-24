import { join } from "node:path";
import sharp from "sharp";
import type { Plugin } from "vite";
import { FACADE_MANIFEST_URL, FLOOR_MANIFEST_URL, PROP_MANIFEST_URL, WALL_MANIFEST_URL } from "../src/runtime/assetManifests";
import { packScene } from "./sceneDelivery.mjs";

export function sceneDelivery(): Plugin {
  let cache: string;
  return {
    name: "scene-delivery",
    apply: "build",
    configResolved(config) {
      cache = join(config.cacheDir, `scene-lossless-v1-${sharp.versions.sharp}-${sharp.versions.webp}`);
    },
    async writeBundle({ dir }) {
      if (!dir) throw new Error("Scene delivery requires a build directory");
      await packScene(dir, cache, {
        facades: FACADE_MANIFEST_URL, props: PROP_MANIFEST_URL, walls: WALL_MANIFEST_URL, floors: FLOOR_MANIFEST_URL,
      });
    },
  };
}
