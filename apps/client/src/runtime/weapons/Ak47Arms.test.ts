import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { AnimationMixer, SkinnedMesh, Texture, Vector3 } from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { AK47_RELOAD_MARKS } from "./ak47ReloadMarks";

// Follow the same opposing cloth vertices through the roll. Recomputing a
// world-space bounding box would confuse foreshortening with skin collapse.
function sleeveWidths(mesh: SkinnedMesh, wrist: string) {
  const { skeleton, geometry } = mesh;
  const index = skeleton.bones.findIndex(bone => bone.name === wrist);
  assert.ok(index >= 0, wrist);
  const bind = skeleton.boneInverses[index]!.clone().multiply(mesh.bindMatrix);
  const position = geometry.getAttribute("position");
  const points = Array.from({ length: position.count }, (_, i) => ({
    i, p: new Vector3().fromBufferAttribute(position, i).applyMatrix4(bind),
  }));
  return [88, 103, 136, 181].flatMap(mm => {
    const ring = points.filter(({ p }) => Math.abs(p.y * 1000 + mm) < 1);
    assert.ok(ring.length >= 4, `${wrist} missing sleeve section at ${mm} mm`);
    return (["x", "z"] as const).map(axis => {
      ring.sort((a, b) => a.p[axis] - b.p[axis]);
      const left = ring[0]!.i, right = ring.at(-1)!.i;
      const point = (i: number) => mesh.getVertexPosition(i, new Vector3()).applyMatrix4(mesh.matrixWorld);
      const width = () => point(left).distanceTo(point(right));
      return { width, rest: width(), label: `${wrist} ${mm} mm ${axis}` };
    });
  });
}

test("the installed reload keeps sleeve volume, articulates both hands and uses distinct carries", async () => {
  const bytes = readFileSync(new URL("../../../public/assets/models/weapons/ak47-next/ak47.glb", import.meta.url));
  const loader = new GLTFLoader().register(() => ({ name: "HeadlessTextures", loadTexture: async () => new Texture() }));
  const { scene, animations } = await loader.parseAsync(Uint8Array.from(bytes).buffer, "");
  const mesh = (name: string) => {
    const object = scene.getObjectByName(name);
    assert.ok(object instanceof SkinnedMesh, name);
    return object;
  };
  const mixer = new AnimationMixer(scene);
  const clip = animations.find(a => a.name === "Reload");
  assert.ok(clip);
  const action = mixer.clipAction(clip).play();
  action.paused = true;
  const sample = (seconds: number) => {
    action.time = seconds;
    mixer.update(0);
    scene.updateMatrixWorld(true);
  };
  sample(0);
  const widths = [
    ...sleeveWidths(mesh("Tailored_ripstop_sleeve"), "SupportHand"),
    ...sleeveWidths(mesh("R_Tailored_ripstop_sleeve"), "GripHand"),
  ];
  for (let frame = 0; frame <= Math.round(clip.duration * 120); frame++) {
    sample(frame / 120);
    for (const { width, rest, label } of widths) {
      const ratio = width() / rest;
      assert.ok(Math.abs(ratio - 1) < .02, `${label} width ratio ${ratio} at frame ${frame}`);
    }
  }

  // Local rotations distinguish actual finger motion from moving the whole arm.
  const pose = (seconds: number) => {
    sample(seconds);
    return ["L_GloveAndForearm", "R_GloveAndForearm"].flatMap(name =>
      mesh(name).skeleton.bones.map(bone => ({ name: bone.name, rotation: bone.quaternion.clone().normalize() })));
  };
  const idle = pose(0), outgoing = pose(.40), incoming = pose(.90);
  const moved = (from: typeof idle, to: typeof idle, match: RegExp, degrees: number) =>
    from.filter(({ name, rotation }, i) => match.test(name) && rotation.angleTo(to[i]!.rotation) > degrees * Math.PI / 180).length;
  assert.equal(moved(idle, outgoing, /^Palm(Cup|Fold)$/, 1), 2, "palm cups under load");
  assert.ok(moved(idle, outgoing, /^R_(f_|thumb)/, .25) >= 2, "right fingers respond to the weight transfer");
  assert.ok(moved(idle, outgoing, /^L_(f_|thumb)/, 10) >= 5, "left fingers close");
  assert.ok(moved(outgoing, incoming, /^L_(f_|thumb)/, 1) >= 2, "the two carries have distinct finger poses");

  // Check the exported helpers actually deform the shell. An animated
  // bone with no skin weights made the glove look rigid in the player view.
  const shell = mesh("L_GloveAndForearm");
  const indices = shell.geometry.getAttribute("skinIndex");
  const weights = shell.geometry.getAttribute("skinWeight");
  for (const name of ["ThenarBulge", "DorsalArch", "WristGather"]) {
    const index = shell.skeleton.bones.findIndex(bone => bone.name === name);
    assert.ok(index >= 0, name);
    let influenced = 0;
    for (let i = 0; i < indices.count; i++) {
      for (let k = 0; k < 4; k++) {
        if (indices.getComponent(i, k) === index && weights.getComponent(i, k) > .1) influenced++;
      }
    }
    assert.ok(influenced >= 10, `${name} must move a patch of fabric`);
    const offset = (time: number) => {
      sample(time);
      return shell.skeleton.bones[index]!.position.clone();
    };
    const rest = offset(0);
    const pressed = offset(AK47_RELOAD_MARKS.latch + .02);
    assert.ok(pressed.distanceTo(rest) > .002, `${name} carries pressure`);
    assert.ok(pressed.distanceTo(offset(AK47_RELOAD_MARKS.newMagazineInView)) > .001, name);
    assert.ok(rest.distanceTo(offset(clip.duration)) < .00001, `${name} relaxes at idle`);
  }
});
