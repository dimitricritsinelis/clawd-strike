import { join } from "node:path";
import type { Plugin } from "vite";
import {
  AK47_MODEL_URL, FACADE_MANIFEST_URL, FLOOR_MANIFEST_URL, HEADSHOT_BANNER_URL,
  PROP_MANIFEST_URL, RAIDER_MODEL_URL, WALL_MANIFEST_URL,
} from "../src/runtime/assetManifests";
import { packScene } from "./sceneDelivery.mjs";

export function sceneDelivery(): Plugin {
  let sourceDir: string;
  let cache: string;
  return {
    name: "scene-delivery",
    apply: "build",
    configResolved(config) {
      sourceDir = config.publicDir;
      cache = join(config.cacheDir, "scene-delivery-v2");
    },
    async load(id) {
      if (!id.endsWith("/src/runtime/sceneAssets.ts")) return null;
      const assets = await packScene(sourceDir, cache, {
        facades: FACADE_MANIFEST_URL, props: PROP_MANIFEST_URL, walls: WALL_MANIFEST_URL, floors: FLOOR_MANIFEST_URL,
        directFolders: ["/assets/textures/environment/bazaar/foliage", "/assets/textures/environment/bazaar/textiles"],
        banner: HEADSHOT_BANNER_URL, characters: [AK47_MODEL_URL, RAIDER_MODEL_URL],
      }, (url, source) => {
        this.emitFile({ type: "asset", fileName: url.slice(1), source });
      });
      return `export const sceneAssets = ${JSON.stringify(assets)};`;
    },
  };
}
