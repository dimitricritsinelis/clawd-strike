import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { DataTexture, LinearMipmapLinearFilter, Mesh, MeshStandardMaterial, RepeatWrapping, ShaderLib,
  SkinnedMesh, Texture, Vector2, Vector3, Vector4 } from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { clone } from "three/examples/jsm/utils/SkeletonUtils.js";
import { SquadUniform } from "./SquadUniform";
import { SquadRifle } from "./SquadRifle";
import occlusion from "./uniformOcclusion.json";

async function loadSkin() {
  const bytes = readFileSync(new URL("../../../public/assets/models/characters/enemy_raider_next/raider.glb", import.meta.url));
  const loader = new GLTFLoader().register(() => ({ name: "GeometryOnly", loadTexture: async () => new Texture() }));
  const { scene } = await loader.parseAsync(Uint8Array.from(bytes).buffer, "");
  return scene;
}

async function scoutFace() {
  const scene = await loadSkin();
  const outfit = new SquadUniform(scene, "Dune");
  outfit.setSquad("brazilian");
  const controls = ["High", "Low"].map(tier => {
    const skin = scene.getObjectByName("Raider_" + tier);
    assert.ok(skin instanceof SkinnedMesh && skin.material instanceof MeshStandardMaterial);
    const shader = { ...ShaderLib.standard, uniforms: {} as Record<string, { value: unknown }> };
    skin.material.onBeforeCompile(shader as never, null as never);
    const eyes = shader.uniforms.uEyes!.value;
    assert.ok(eyes instanceof Vector4);
    return eyes;
  });
  assert.equal(controls[0], controls[1]);
  return { outfit, eyes: controls[0]!, head: scene.getObjectByName("Head")! };
}

test("the scout fixes on the target ahead of the brow and blinks at the same time across frame rates", async () => {
  const { outfit, eyes } = await scoutFace();
  const reference: Vector4[] = [];
  for (const hz of [30, 60, 120]) {
    outfit.fit("Dune");
    for (let frame = 1; frame <= 3 * hz; frame++) {
      const time = frame / hz;
      outfit.look(1 / hz, time > .6 && time <= 2, time <= 1.5 ? .25 : -.25);
      if (frame % (hz / 30)) continue;
      if (hz === 30) reference.push(eyes.clone());
      else assert.ok(eyes.clone().sub(reference[frame / (hz / 30) - 1]!).length() < 1e-8, "face at " + time);
      if (frame === 2 * hz / 3) assert.ok(eyes.x > .65 && eyes.z < .75);
      if (time === 2) assert.ok(eyes.x < -.74 && eyes.z > .99);
    }
    // After a full second of patrol, the previous target must not pull
    // the gaze off centre as the scout reacquires a new target.
    outfit.look(.06, true, 0);
    assert.ok(Math.abs(eyes.x) < .0001);
  }
  const first = reference.findIndex(face => face.y > 0);
  const closed = reference.findIndex(face => face.y === 1);
  const open = reference.findIndex((face, i) => i > closed && face.y === 0);
  assert.ok(first > 0 && first < closed && closed < open);
  assert.ok(open - closed > closed - first, "lid opens more slowly than it closes");
  assert.ok(reference.some((face, i) => i > 1 && face.x === reference[i - 1]!.x && face.z < .3), "hold a fixation");
});

test("fall sampling preserves an interrupted blink, releases the brow and resets without moving the head", async () => {
  const { outfit, eyes, head } = await scoutFace();
  const start = eyes.clone(), rest = head.quaternion.clone();
  for (let i = 0; i < 600 && eyes.y < .3; i++) outfit.look(1 / 120, true, .24);
  assert.ok(eyes.y >= .3 && eyes.y < .75 && eyes.x > .7);
  const hit = eyes.clone();
  outfit.settleFace(0);
  assert.ok(eyes.equals(hit));
  outfit.settleFace(.12);
  const partial = eyes.clone();
  assert.ok(partial.y > hit.y && partial.y < 1 && partial.z < hit.z && partial.w < hit.w);
  outfit.settleFace(.5);
  assert.equal(eyes.y, 1);
  assert.equal(eyes.z, 0);
  const settled = eyes.clone();
  outfit.settleFace(1.25);
  assert.ok(eyes.equals(settled));
  outfit.settleFace(.12);
  assert.ok(eyes.equals(partial));
  outfit.settleFace(0);
  assert.ok(eyes.equals(hit));
  outfit.settleFace(.5);
  outfit.fit("Dune");
  assert.ok(eyes.equals(start));
  for (const squad of ["raiders", "british"] as const) {
    outfit.setSquad(squad);
    outfit.settleFace(.4);
    assert.ok(eyes.equals(start));
  }
  outfit.setSquad("brazilian");
  assert.ok(eyes.equals(start));
  assert.ok(head.quaternion.equals(rest));
});

test("all kits stay within the previous draw and triangle budgets and share one filtered print tile", async () => {
  const scene = await loadSkin();
  const gun = scene.getObjectByName("Raider_Rifle");
  assert.ok(gun instanceof Mesh && gun.material instanceof MeshStandardMaterial);
  const rifle = new SquadRifle(gun, scene.getObjectByName("MuzzleSocket")!);
  const outfit = new SquadUniform(scene, "Dune");
  const limits = {
    raiders: { High: 27998, Low: 7929 },
    british: { High: 27964, Low: 7969 },
    brazilian: { High: 27922, Low: 7995 },
  };
  let tile: DataTexture | undefined;
  for (const squad of ["raiders", "british", "brazilian", "raiders"] as const) {
    outfit.setSquad(squad);
    rifle.setSquad(squad);
    for (const tier of ["High", "Low"] as const) {
      const skin = scene.getObjectByName("Raider_" + tier);
      assert.ok(skin instanceof SkinnedMesh && skin.material instanceof MeshStandardMaterial);
      assert.ok(gun.material instanceof MeshStandardMaterial);
      const triangles = (skin.geometry.index!.count + gun.geometry.index!.count) / 3;
      assert.ok(triangles <= limits[squad][tier], squad + " " + tier + " uses " + triangles);
      const shader = { ...ShaderLib.standard, uniforms: {} as Record<string, { value: unknown }> };
      skin.material.onBeforeCompile(shader as never, null as never);
      const print = shader.uniforms.uLeaves?.value;
      if (squad === "raiders") {
        assert.equal(print, undefined);
        continue;
      }
      assert.ok(print instanceof DataTexture);
      tile ??= print;
      assert.equal(print, tile, "both squads and detail levels must reuse the same print");
    }
  }
  assert.ok(tile && tile.generateMipmaps && tile.minFilter === LinearMipmapLinearFilter);
  assert.equal(tile.wrapS, RepeatWrapping);
  assert.equal(tile.wrapT, RepeatWrapping);
  const { width, height, data } = tile.image;
  assert.ok(data instanceof Uint8Array);
  assert.deepEqual([width, height, data.byteLength], [256, 256, 256*256*4]);
  for (let channel = 0; channel < 4; channel++) {
    const values = new Set<number>();
    for (let i = channel; i < data.length; i += 4) values.add(data[i]!);
    assert.ok(values.size >= 5, "missing print layer " + channel);
  }
});

test("callsigns refit both tiers on slot reuse without changing another actor, gloves or soles", async () => {
  const scene = await loadSkin();
  const actor = clone(scene);
  const source = (scene.getObjectByName("Raider_High") as SkinnedMesh).skeleton;
  const donor = source.boneInverses.map(m => m.clone());
  const outfit = new SquadUniform(actor, "Dune");
  const tiers = ["High", "Low"].map(tier => (actor.getObjectByName("Raider_" + tier) as SkinnedMesh));
  for (const squad of ["british", "brazilian", "raiders"] as const) {
    outfit.setSquad(squad);
    const cuts = new Set<string>();
    const meshes = tiers.map(mesh => mesh.geometry);
    const first = tiers[0]!.skeleton.boneInverses.map(m => m.clone());
    for (const name of ["Dune", "Mirage", "Nomad", "Wadi", "Gale"]) {
      outfit.fit(name);
      const bind = tiers[0]!.skeleton.boneInverses;
      cuts.add(JSON.stringify(bind));
      assert.deepEqual(tiers[1]!.skeleton.boneInverses, bind);
      for (const [i, bone] of source.bones.entries()) {
        if (!["Head", "Chest", "Spine", "Pack"].includes(bone.name)) assert.deepEqual(bind[i], donor[i]);
      }
      tiers.forEach((mesh, i) => assert.equal(mesh.geometry, meshes[i]));
    }
    assert.equal(cuts.size, 5);
    outfit.fit("Dune");
    assert.deepEqual(tiers[0]!.skeleton.boneInverses, first);
    assert.deepEqual(source.boneInverses, donor);
  }
});

test("same-fit actors keep different headwear and garment details after a slot refit", async () => {
  const scene = await loadSkin();
  const outfit = new SquadUniform(scene, "Cinder");
  const tiers = ["High", "Low"].map(tier => scene.getObjectByName("Raider_" + tier) as SkinnedMesh);
  // The compiled materials retain the same vectors as the pooled slot
  // changes hands. No per-callsign shader variant should be necessary.
  const trims = tiers.map(mesh => {
    const material = mesh.material;
    assert.ok(material instanceof MeshStandardMaterial);
    const shader = { ...ShaderLib.standard, uniforms: {} as Record<string, { value: unknown }> };
    material.onBeforeCompile(shader as never, null as never);
    const trim = shader.uniforms.uFinish!.value;
    assert.ok(trim instanceof Vector2);
    return trim;
  });
  assert.equal(trims[0], trims[1]);
  for (const squad of ["raiders", "british", "brazilian"] as const) {
    outfit.setSquad(squad);
    const original = trims[0]!.clone();
    const shape = tiers[0]!.skeleton.boneInverses.map(m => m.clone());
    outfit.fit("Dust");
    assert.deepEqual(tiers[0]!.skeleton.boneInverses, shape);
    assert.notEqual(trims[0]!.x, original.x);
    assert.notEqual(trims[0]!.y, original.y);
    outfit.fit("Cinder");
    assert.deepEqual(trims[0], original);
  }
});

test("the rear hood trails a neck turn, settles across frame rates and resets with its actor", async () => {
  const scene = await loadSkin();
  const actor = clone(scene);
  const outfit = new SquadUniform(actor, "Gale");
  const head = actor.getObjectByName("Head")!;
  const rest = head.quaternion.clone();
  const folds = ["High", "Low"].map(tier => {
    const material = (actor.getObjectByName("Raider_" + tier) as SkinnedMesh).material;
    assert.ok(material instanceof MeshStandardMaterial);
    const shader = { ...ShaderLib.standard, uniforms: {} as Record<string, { value: unknown }> };
    material.onBeforeCompile(shader as never, null as never);
    const fold = shader.uniforms.uHood!.value;
    assert.ok(fold instanceof Vector3);
    return fold;
  });
  const fold = folds[0]!;
  assert.equal(fold, folds[1]);
  for (const hz of [30, 60, 120]) {
    head.quaternion.copy(rest);
    outfit.fit("Gale");
    outfit.look(1 / hz, false, 0);
    actor.position.z -= 1;
    outfit.look(1 / hz, false, 0);
    assert.ok(fold.length() < 1e-8);
    head.rotateY(.45);
    const turned = head.quaternion.clone();
    outfit.look(1 / hz, false, 0);
    assert.ok(fold.z < -.005 && fold.length() <= .008001, "the cloth must trail the turn by at most 8 mm");
    for (let i = 0; i < hz / 2; i++) outfit.followHood(1 / hz);
    assert.ok(fold.length() < .00001);
    assert.ok(head.quaternion.equals(turned), "cloth must never steer the head");
    head.quaternion.copy(rest);
    outfit.look(1 / hz, false, 0);
    assert.ok(fold.z > .005);
    outfit.setSquad("british");
    assert.equal(fold.length(), 0);
    outfit.setSquad("raiders");
    outfit.look(1 / hz, false, 0);
    assert.equal(fold.length(), 0);
  }
});

test("the occlusion bake follows the current uniforms and never replaces donor shading", async () => {
  const scene = await loadSkin();
  const outfit = new SquadUniform(scene, "Lark");
  for (const id of ["british", "brazilian", "raiders"] as const) {
    outfit.setSquad(id);
    for (const tier of ["High", "Low"] as const) {
      const mesh = scene.getObjectByName("Raider_" + tier);
      assert.ok(mesh instanceof SkinnedMesh);
      const geo = mesh.geometry;
      const ao = geo.getAttribute("panelSky");
      if (id === "raiders") {
        assert.equal(ao, undefined);
        continue;
      }
      const hash = createHash("sha256");
      for (const a of [geo.getAttribute("position"), geo.getAttribute("normal"), geo.index!]) hash.update(a.array);
      const source = occlusion[id][tier];
      assert.equal(hash.digest("hex"), source.shape, "Run node --import tsx apps/client/scripts/bakeUniformOcclusion.mjs");
      const donor = geo.userData.donorCount;
      assert.ok(ao.normalized && ao.count === geo.getAttribute("position").count);
      assert.ok(ao.array.slice(0, donor).every((v: number) => v === 255));
      const expected = Buffer.from(source.ambient, "base64");
      assert.deepEqual(Buffer.from(ao.array.slice(donor)), expected);
      assert.ok(expected.includes(255) && expected.some(x => x < 128));
    }
  }
});
