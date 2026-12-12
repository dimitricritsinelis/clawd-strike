#!/usr/bin/env node
// Import new Poly Haven CC0 props for use in the Bazaar asset registry.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { fetchAssets, metadata } from "./lib/polyHaven.mjs";

await fetchAssets({
  pack: fileURLToPath(new URL("../../apps/client/public/assets/models/environment/bazaar/props/", import.meta.url)),
  names: ["models.json"],
  defaultRes: "1k",
}, async ({ id, res, catalogs: [manifest], download }) => {
  if (!/^[1-9][0-9]*k$/.test(res)) throw new Error("expected one model resolution, e.g. 1k");
  if (manifest.models.some(model => model.id === `ph_${id}`)) throw new Error("model already registered");
  const [info, files] = await metadata(id);
  const gltf = files.gltf?.[res]?.gltf;
  if (!gltf?.url) throw new Error(`no gltf download at ${res}`);
  const filename = path.basename(new URL(gltf.url).pathname);
  const url = `${id}/${filename}`;
  const md5 = { [url]: await download(gltf, filename) };
  for (const [relative, file] of Object.entries(gltf.include ?? {})) {
    md5[`${id}/${relative}`] = await download(file, relative);
  }
  manifest.models.push({ id: `ph_${id}`, url, scale: 1, source: `https://polyhaven.com/a/${id}`, license: "CC0-1.0", md5 });
  const size = Array.isArray(info.dimensions) ? info.dimensions.map((mm) => (mm / 1000).toFixed(2)).join(" x ") : "?";
  return `${size} m  (${info.name}, ${Object.keys(info.authors ?? {}).join(", ")}, CC0)`;
});
