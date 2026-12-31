import { join } from "node:path";
import { readFile } from "node:fs/promises";
import type { Plugin } from "vite";
import {
  AK47_MODEL_URL, FACADE_MANIFEST_URL, FLOOR_MANIFEST_URL, HEADSHOT_BANNER_URL,
  MARKET_AMBIENCE_URL, MOBILE_FACADE_TEXTURES, MOBILE_TEXTURE_SIZE,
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
    // The HTML preload scanner can start both modules before the lobby
    // script runs. Leave execution, WebGL checks and cancellation to main.
    transformIndexHtml(_html, { bundle }) {
      const runtime = Object.values(bundle ?? {}).find(chunk =>
        chunk.type === "chunk" && chunk.facadeModuleId?.endsWith("/src/runtime/bootstrap.ts"));
      if (!runtime || runtime.type !== "chunk") return [];
      return [runtime.fileName, ...runtime.imports.filter(file => {
        const chunk = bundle?.[file];
        return chunk?.type === "chunk" && !chunk.isEntry;
      })].map(file => ({
        tag: "link",
        attrs: { rel: "modulepreload", crossorigin: true, href: "/" + file },
      }));
    },
    async load(id) {
      if (id.endsWith("/src/loading-screen/ambientSources.ts")) {
        return `export { default as ambientOpus } from "../../public/loading-screen/assets/loading-ambient.ogg?url";
                export { default as ambientMp3 } from "../../public/loading-screen/assets/ClawdStriker_Audio_Loading_Trimmed.mp3?url";`;
      }
      if (!id.endsWith("/src/runtime/sceneAssets.ts")) return null;
      const modelImages: Record<string, string[]> = {};
      const assets = await packScene(sourceDir, cache, {
        facades: FACADE_MANIFEST_URL, props: PROP_MANIFEST_URL, walls: WALL_MANIFEST_URL, floors: FLOOR_MANIFEST_URL,
        directFolders: ["/assets/textures/environment/bazaar/foliage", "/assets/textures/environment/bazaar/textiles"],
        banner: HEADSHOT_BANNER_URL, characters: [AK47_MODEL_URL, RAIDER_MODEL_URL],
        headlessCharacter: RAIDER_MODEL_URL,
        market: MARKET_AMBIENCE_URL,
        mobile: { folder: MOBILE_FACADE_TEXTURES, size: MOBILE_TEXTURE_SIZE },
      }, (url, source) => {
        this.emitFile({ type: "asset", fileName: url.slice(1), source });
      }, (model, images) => { modelImages[model] = images; });
      // The map selects the catalogs, which in turn select the models. Deliver
      // both sets with the hashed runtime instead of two serial revalidations.
      const metadata: Record<string, string> = {};
      for (const path of [
        "/maps/bazaar-map/map_spec.json", "/maps/bazaar-map/shots.json",
        FLOOR_MANIFEST_URL, WALL_MANIFEST_URL, PROP_MANIFEST_URL, FACADE_MANIFEST_URL,
      ]) {
        const file = join(sourceDir, path);
        this.addWatchFile(file);
        metadata[path] = JSON.stringify(JSON.parse(await readFile(file, "utf8")));
      }
      return `export const sceneAssets = ${JSON.stringify(assets)};
              export const modelImages = ${JSON.stringify(modelImages)};
              export const sceneMetadata = ${JSON.stringify(metadata)};`;
    },
  };
}
