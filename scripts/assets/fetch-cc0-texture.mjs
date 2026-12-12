#!/usr/bin/env node
// Import new Poly Haven CC0 PBR families into the Bazaar wall pack.
import { fileURLToPath } from "node:url";
import { fetchAssets, metadata } from "./lib/polyHaven.mjs";

const MAPS = { albedo: [["Diffuse", "Color"], "diff"], normal: [["nor_gl"], "nor_gl"], arm: [["arm"], "arm"] };

await fetchAssets({
  pack: fileURLToPath(new URL("../../apps/client/public/assets/textures/environment/bazaar/walls/bazaar_wall_textures_pack_v5/", import.meta.url)),
  names: ["sources.json", "materials.json"],
  defaultRes: "1k,2k",
}, async ({ id, res, catalogs: [sources, materials], download }) => {
  const resolutions = res.split(",").sort();
  if (!["1k", "2k", "1k,2k"].includes(resolutions.join(","))) throw new Error("expected 1k, 2k or both");
  if (Object.hasOwn(sources.sourceFamilies, id) || materials.materials.some(material => material.id === `ph_${id}`)) {
    throw new Error("texture family already registered");
  }
  const [info, files] = await metadata(id);
  const tileSizeM = Array.isArray(info.dimensions) && info.dimensions[0] > 0 ? Number((info.dimensions[0] / 1000).toFixed(2)) : 2;
  const md5 = {};
  const textures = {};
  for (const tier of resolutions) {
    md5[tier] = {};
    textures[tier] = {};
    for (const [slot, [mapNames, suffix]] of Object.entries(MAPS)) {
      const mapName = mapNames.find((name) => files[name]?.[tier]);
      if (!mapName) throw new Error(`no ${mapNames.join("/")} map at ${tier}`);
      const variants = files[mapName][tier];
      const ext = variants.jpg ? "jpg" : "png";
      const file = variants[ext];
      if (!file?.url) throw new Error(`${mapName} ${tier} has no jpg/png download`);
      const filename = `${id}_${suffix}_${tier}.${ext}`;
      md5[tier][slot] = await download(file, filename);
      textures[tier][slot] = `./${id}/${filename}`;
    }
  }
  sources.sourceFamilies[id] = {
    source: `https://polyhaven.com/a/${id}`,
    license: "CC0-1.0",
    originalResolution: resolutions.at(-1),
    md5,
  };
  materials.materials.push({ id: `ph_${id}`, tileSizeM, tintHex: "#ffffff", textures });
  return `tile ${tileSizeM} m  (${info.name}, ${Object.keys(info.authors ?? {}).join(", ")}, CC0)`;
});
