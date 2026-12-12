import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";

async function request(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  return response;
}

export function metadata(id) {
  return Promise.all(["info", "files"].map(async (endpoint) =>
    (await request(`https://api.polyhaven.com/${endpoint}/${id}`)).json()));
}

async function download(directory, file, relative) {
  // Model include paths come from remote metadata. Keep every file under this new ID.
  if (relative.includes("\\") || relative.includes(":") || relative.split("/").some(part => !part || part === ".." || part === ".")) {
    throw new Error(`invalid asset path: ${relative}`);
  }
  const bytes = Buffer.from(await (await request(file.url)).arrayBuffer());
  const hash = createHash("md5").update(bytes).digest("hex");
  if (file.md5 && file.md5 !== hash) throw new Error(`${relative}: download md5 ${hash} does not match Poly Haven's ${file.md5}`);
  const dest = path.join(directory, relative);
  mkdirSync(path.dirname(dest), { recursive: true });
  writeFileSync(dest, bytes, { flag: "wx" });
  return hash;
}

function requireNewPath(target) {
  if (lstatSync(target, { throwIfNoEntry: false })) throw new Error(`${target} already exists`);
}

async function install(pack, names, id, res, register) {
  const target = path.join(pack, id);
  requireNewPath(target);
  const originals = names.map(name => readFileSync(path.join(pack, name), "utf8"));
  const catalogs = originals.map(text => JSON.parse(text));
  const stage = mkdtempSync(path.join(pack, ".intake-"));
  const files = path.join(stage, "files");
  try {
    const summary = await register({ id, res, catalogs, download: (file, relative) => download(files, file, relative) });
    // Prepare all replacements before publishing. Refuse stale writes after a long download.
    for (const [index, name] of names.entries()) {
      writeFileSync(path.join(stage, name), JSON.stringify(catalogs[index], null, 2) + "\n");
      // If a later rename fails, restore earlier catalogs without truncating live files.
      if (index < names.length - 1) writeFileSync(path.join(stage, name + ".original"), originals[index]);
      if (readFileSync(path.join(pack, name), "utf8") !== originals[index]) throw new Error(`${name} changed during intake`);
    }
    requireNewPath(target);
    renameSync(files, target);
    let published = 0;
    try {
      for (const name of names) {
        renameSync(path.join(stage, name), path.join(pack, name));
        published++;
      }
    } catch (error) {
      for (const name of names.slice(0, published)) renameSync(path.join(stage, name + ".original"), path.join(pack, name));
      renameSync(target, files);
      throw error;
    }
    console.log(`registered ph_${id}  ${summary}`);
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

export async function fetchAssets({ pack, names, defaultRes }, register) {
  const { positionals, values } = parseArgs({
    options: { res: { type: "string", default: defaultRes } },
    allowPositionals: true,
  });
  if (!positionals.length) {
    console.error(`usage: node ${path.basename(process.argv[1])} <polyhaven-id>... [--res ${defaultRes}]`);
    process.exitCode = 2;
    return;
  }
  for (const id of positionals) {
    try {
      if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(id)) throw new Error("invalid Poly Haven ID");
      await install(pack, names, id, values.res, register);
    } catch (error) {
      process.exitCode = 1;
      console.error(`skipped ${id}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}
