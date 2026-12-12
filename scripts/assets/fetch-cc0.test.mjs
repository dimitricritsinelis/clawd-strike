import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

// Run the real CLI against an isolated checkout and offline Poly Haven responses.
function fixture(t, kind) {
  const root = mkdtempSync(path.join(tmpdir(), "cc0-intake-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const scripts = path.join(root, "scripts/assets");
  const command = `fetch-cc0-${kind}.mjs`;
  mkdirSync(path.join(scripts, "lib"), { recursive: true });
  for (const file of [command, "lib/polyHaven.mjs"]) {
    copyFileSync(new URL(file, import.meta.url), path.join(scripts, file));
  }
  const pack = path.join(root, "apps/client/public/assets", kind === "model"
    ? "models/environment/bazaar/props" : "textures/environment/bazaar/walls/bazaar_wall_textures_pack_v5");
  mkdirSync(pack, { recursive: true });
  if (kind === "model") {
    writeFileSync(path.join(pack, "models.json"), '{"models":[{"id":"ph_registered"}]}');
  } else {
    writeFileSync(path.join(pack, "sources.json"), '{"sourceFamilies":{"registered":{}}}');
    writeFileSync(path.join(pack, "materials.json"), '{"materials":[]}');
  }
  const mock = path.join(root, "mock.mjs");
  writeFileSync(mock, `
    import fs from "node:fs";
    import { syncBuiltinESMExports } from "node:module";
    if (process.argv.includes("rollback")) {
      const rename = fs.renameSync;
      fs.renameSync = (src, dest) => {
        if (dest.endsWith("materials.json")) throw new Error("simulated publish failure");
        rename(src, dest);
      };
      syncBuiltinESMExports();
    }
    globalThis.fetch = async url => {
      const id = url.split("/").at(-1);
      if (id === "offline") throw new Error("offline");
      if (url.includes("/info/")) return Response.json({ name: id, dimensions: [2000] });
      if (url.includes("/files/")) {
        const data = { url: "https://fixture/" + id + ".gltf" };
        const child = { url: "https://fixture/child", md5: id === "broken" ? "bad" : undefined };
        const include = { [id === "escape" ? "../outside" : "textures/file.jpg"]: child };
        const tier = file => ({ "1k": { jpg: file }, "2k": { png: file } });
        return Response.json({
          gltf: { "1k": { gltf: { ...data, include } } },
          Diffuse: tier(data), nor_gl: tier(child), arm: tier(data),
        });
      }
      return new Response("test");
    };
  `);
  const read = name => readFileSync(path.join(pack, name), "utf8");
  const snapshot = () => readdirSync(pack, { recursive: true, withFileTypes: true })
    .map(entry => [entry.name, entry.isFile() ? readFileSync(path.join(entry.parentPath, entry.name), "utf8") : null]);
  const run = (status, ...args) => {
    const result = spawnSync(process.execPath, ["--import", mock, path.join(scripts, command), ...args], { cwd: root, encoding: "utf8" });
    assert.equal(result.status, status, result.stderr || result.stdout);
    return result.stderr;
  };
  return { pack, read, run, snapshot };
}

for (const kind of ["model", "texture"]) {
  test(`${kind} rejects invalid paths, existing files and registered IDs`, t => {
    const { pack, run, snapshot } = fixture(t, kind);
    mkdirSync(path.join(pack, "existing"));
    writeFileSync(path.join(pack, "existing", "keep"), "untouched");
    const before = snapshot();
    const errors = run(1, "../parent", ".", "existing", "registered");
    assert.match(errors, /invalid Poly Haven ID/);
    assert.match(errors, /already exists/);
    assert.match(errors, /already registered/);
    run(1, "new", "--res", "../invalid");
    assert.deepEqual(snapshot(), before);
  });

  test(`${kind} keeps successful imports while reporting network and checksum failures`, t => {
    const { pack, read, run } = fixture(t, kind);
    const errors = run(1, "first", "offline", "broken", "last");
    assert.match(errors, /skipped offline: offline/);
    assert.match(errors, /download md5/);
    const names = kind === "model" ? ["models.json"] : ["materials.json", "sources.json"];
    assert.deepEqual(readdirSync(pack).sort(), ["first", "last", ...names].sort());
    const entries = JSON.parse(read(names[0]));
    const added = (entries.models ?? entries.materials).slice(-2);
    assert.deepEqual(added.map(entry => entry.id), ["ph_first", "ph_last"]);
    const md5 = "098f6bcd4621d373cade4e832627b4f6";
    if (kind === "model") {
      assert.equal(added[0].md5["first/textures/file.jpg"], md5);
      assert.equal(read(added[0].url), "test");
    } else {
      assert.equal(JSON.parse(read("sources.json")).sourceFamilies.first.md5["2k"].normal, md5);
      assert.equal(read(added[0].textures["1k"].albedo), "test");
    }
  });
}

test("model includes cannot leave their asset directory", t => {
  const { run, snapshot } = fixture(t, "model");
  const before = snapshot();
  assert.match(run(1, "escape"), /invalid asset path/);
  assert.deepEqual(snapshot(), before);
});

test("single-tier intake registers only the requested resolution and protects it on retry", t => {
  const { run, read, snapshot } = fixture(t, "texture");
  run(0, "stone_02", "--res", "1k");
  assert.deepEqual(Object.keys(JSON.parse(read("materials.json")).materials[0].textures), ["1k"]);
  const before = snapshot();
  assert.match(run(1, "stone_02"), /already exists/);
  assert.deepEqual(snapshot(), before);
});

test("failure to publish the second texture catalog restores the first byte for byte", t => {
  const { run, snapshot } = fixture(t, "texture");
  const before = snapshot();
  assert.match(run(1, "rollback", "--res", "1k"), /simulated publish failure/);
  assert.deepEqual(snapshot(), before);
});
