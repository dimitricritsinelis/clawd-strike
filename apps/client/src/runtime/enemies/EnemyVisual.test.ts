import assert from "node:assert/strict";
import test from "node:test";
import {
  BackSide, BoxGeometry, DataTexture, DoubleSide, FrontSide, Group, Mesh, MeshStandardMaterial, Object3D, Quaternion,
  Scene, ShaderLib, SkinnedMesh, Vector3, WebGLRenderTarget, type Material, type Vector4, type WebGLRenderer,
} from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import {
  DEATH_DURATION_S,
  DEATH_FALL_DURATION_S,
  DEATH_FALL_RAD,
  DEATH_SINK_M,
  EnemyVisual,
  HIT_FLASH_DURATION_S,
  instanceEnemyMaterials,
  resolveDeathPose,
  setEnemyVisualModelStreamingEnabled,
  withRaiderFadeWarmup,
} from "./EnemyVisual";

const noop: any = new Proxy(function () {}, {
  get: (_target, key) => {
    if (key === "measureText") return (name: string) => ({ width: name.length * 30 });
    return key === Symbol.toPrimitive ? undefined : noop;
  },
  apply: () => noop,
  set: () => true,
});
(globalThis as { document?: unknown }).document ??= {
  createElement: () => ({ width: 0, height: 0, getContext: () => noop }),
};
// Headless: exercise the capsule fallback, which uses the root-tilt flinch.
setEnemyVisualModelStreamingEnabled(false);

test("shader warmup covers both Raider fade and opaque programs without changing the first draw", async () => {
  const scene = new Scene();
  const parts = ["Raider_High", "Raider_Low", "Raider_Rifle"];
  const squad = [0, 1].map(() => parts.map(name => {
    const mesh = new Mesh(new BoxGeometry(), new MeshStandardMaterial());
    mesh.name = name;
    scene.add(mesh);
    return mesh.material;
  }));
  const pending = withRaiderFadeWarmup(scene, async () => {
    assert.ok(squad[0]!.every(m => m.transparent));
    assert.ok(squad[1]!.every(m => !m.transparent));
  });
  assert.ok(squad.flat().every(m => !m.transparent && m.opacity === 1));
  await pending;
  assert.throws(() => withRaiderFadeWarmup(scene, () => { throw new Error("compile failed"); }), /compile failed/);
  assert.ok(squad.flat().every(m => !m.transparent));
  assert.ok(squad[0]!.every(m => m.version === 2));
  assert.ok(squad[1]!.every(m => m.version === 0));
});

test("the hidden frame draws the fade once without changing live depth, shadows or geometry", async () => {
  const scene = new Scene();
  const actor = new Group();
  const material = new MeshStandardMaterial();
  material.customProgramCacheKey = () => "test-raider";
  material.onBeforeCompile = () => {};
  const body = new SkinnedMesh(new BoxGeometry(), material);
  body.name = "Raider_Low";
  body.visible = false;
  body.castShadow = true;
  actor.add(body);
  scene.add(actor);
  let disposed = 0;
  body.geometry.addEventListener("dispose", () => assert.fail("shared geometry released"));
  material.addEventListener("dispose", () => assert.fail("live material released"));
  await withRaiderFadeWarmup(scene, async () => {});
  const draw = scene.children[1];
  assert.ok(draw instanceof SkinnedMesh && draw.material instanceof MeshStandardMaterial);
  assert.equal(draw.geometry, body.geometry);
  assert.equal(draw.material.onBeforeCompile, material.onBeforeCompile);
  assert.equal(draw.material.customProgramCacheKey(), "test-raider");
  assert.ok(draw.visible && !draw.frustumCulled && !draw.castShadow);
  assert.ok(draw.material.transparent && !draw.material.depthWrite && draw.material.opacity === 0);
  assert.ok(!body.visible && body.castShadow && !material.transparent && material.depthWrite);
  draw.material.addEventListener("dispose", () => { disposed++; });
  const direct = { getRenderTarget: () => null } as unknown as WebGLRenderer;
  draw.onAfterRender(direct, scene, noop, draw.geometry, draw.material, noop);
  assert.equal(disposed, 1);
  assert.deepEqual(scene.children, [actor]);
  await assert.rejects(withRaiderFadeWarmup(scene, async () => { throw new Error("link failed"); }), /link failed/);
  assert.deepEqual(scene.children, [actor]);
});

test("the fade warms both rifle faces on the resolve target and always restores MSAA", async () => {
  const scene = new Scene();
  const gun = new Mesh(new BoxGeometry(), new MeshStandardMaterial({ side: DoubleSide }));
  gun.name = "Raider_Rifle";
  scene.add(gun);
  const target = new WebGLRenderTarget(32, 32, { samples: 4 });
  for (const mode of ["explicit", "implicit", "failed"] as const) {
    const samples: number[] = [], faces: number[] = [];
    const renderer = {
      getRenderTarget: () => target,
      extensions: { has: () => mode === "implicit" },
      setRenderTarget: () => samples.push(target.samples),
      renderBufferDirect(_camera: unknown, _world: unknown, _geometry: unknown, material: Material) {
        assert.equal(target.samples, 0);
        faces.push(material.side);
        if (mode === "failed") throw new Error("draw failed");
      },
    } as unknown as WebGLRenderer;
    await withRaiderFadeWarmup(scene, async () => {});
    const draw = scene.children[1];
    assert.ok(draw instanceof Mesh);
    const finish = () => draw.onAfterRender(renderer, scene, noop, draw.geometry, draw.material, noop);
    if (mode === "failed") assert.throws(finish, /draw failed/);
    else finish();
    assert.deepEqual(faces, mode === "implicit" ? [] : mode === "failed" ? [BackSide] : [BackSide, FrontSide]);
    assert.deepEqual(samples, mode === "implicit" ? [] : [0, 4]);
    assert.equal(target.samples, 4);
    assert.equal(gun.material.side, DoubleSide);
    assert.deepEqual(scene.children, [gun]);
  }
  target.dispose();
});

function createVisual(): { visual: EnemyVisual; root: Object3D; bodyMat: MeshStandardMaterial } {
  const scene = new Scene();
  const visual = new EnemyVisual("Test", scene, new GLTFLoader());
  const root = scene.children[0]!;
  const body = root.children.find((child) => child instanceof Mesh) as Mesh<BoxGeometry, MeshStandardMaterial>;
  return { visual, root, bodyMat: body.material };
}

function hitPulse(material: MeshStandardMaterial): Vector4 {
  const shader = { uniforms: {} as Record<string, { value: Vector4 }>, fragmentShader: ShaderLib.standard.fragmentShader };
  material.onBeforeCompile(shader as never, noop);
  assert.match(shader.fragmentShader, /if \(uHit\.w > 0\.0\)/);
  return shader.uniforms.uHit!.value;
}

function worldUp(object: Object3D): Vector3 {
  return new Vector3(0, 1, 0).applyQuaternion(object.getWorldQuaternion(new Quaternion()));
}

test("muzzle masks are shared, independent per shot and released with the last visual", () => {
  const scene = new Scene();
  const a = new EnemyVisual("Dune", scene, new GLTFLoader());
  const b = new EnemyVisual("Torch", scene, new GLTFLoader());
  const first = a["muzzleFlash"], second = b["muzzleFlash"];
  const map = first.material.map!;
  assert.ok(map instanceof DataTexture && map === second.material.map && first.material !== second.material);
  assert.equal(map.image.width, 128);
  assert.equal(map.image.height, 128);
  let disposed = 0;
  map.addEventListener("dispose", () => disposed++);
  a.triggerShotFx();
  assert.ok(first.visible && !second.visible);
  b.triggerShotFx();
  assert.notEqual(first.material.rotation, second.material.rotation);
  a.dispose(scene);
  assert.equal(disposed, 0);
  assert.equal(second.material.map, map);
  b.dispose(scene);
  assert.equal(disposed, 1);
});

test("enemy shots draw a peak before the fade and clear cleanly on death and reuse", () => {
  for (const fps of [10, 20, 30, 60, 120, 144]) {
    const scene = new Scene();
    const actor = new EnemyVisual("Dune", scene, new GLTFLoader());
    const flash = actor["muzzleFlash"];
    const dt = 1 / fps;
    actor.update(0, 0, -5, 0, true, dt);
    actor.triggerShotFx();
    actor.updateFx(dt);
    assert.ok(flash.visible);
    assert.equal(flash.material.opacity, 1, "first frame at " + fps);
    const start = flash.scale.x;
    actor.updateFx(0);
    assert.equal(flash.scale.x, start);
    actor.updateFx(.03);
    assert.ok(flash.scale.x > start);
    assert.ok(Math.abs(flash.material.opacity - .25) < 1e-6);
    actor.triggerShotFx();
    actor.updateFx(dt);
    assert.equal(flash.material.opacity, 1);
    actor.updateFx(.06);
    assert.equal(flash.material.opacity, 0);
    assert.equal(flash.visible, false);
    actor.triggerShotFx();
    actor.startDeathFade();
    actor.triggerShotFx();
    assert.ok(!flash.visible);
    actor.reset();
    assert.ok(!flash.visible);
    actor.triggerShotFx();
    actor.updateFx(dt);
    assert.ok(flash.visible);
    actor.dispose(scene);
  }
});

test("each shot samples the waist once, independent of travel, the fall and slot reuse", () => {
  const { visual } = createVisual();
  visual.update(1, 0, -10, 0, true);
  const first = visual.waistAtImpact();
  visual.update(2, .5, -10, 0, true);
  const second = visual.waistAtImpact();
  assert.deepEqual(first.toArray(), [1, .6, -10]);
  assert.deepEqual(second.toArray(), [2, 1.1, -10]);
  visual.startDeathFade();
  visual.updateDeathFade(.3);
  assert.ok(visual.waistAtImpact().y < second.y);
  visual.reset();
  visual.update(-4, 0, -12, 0, true);
  assert.equal(visual.waistAtImpact().x, -4);
  assert.deepEqual(second.toArray(), [2, 1.1, -10]);
});

test("a point-blank pass hides the hood interior without moving the model or losing a death transition", () => {
  const { visual, root, bodyMat } = createVisual();
  const approach = (distance: number) => visual.update(3, 1, 8, 0, true, 1 / 60, true, undefined, distance);
  approach(.75);
  assert.equal(bodyMat.transparent, false);
  approach(.56);
  assert.ok(bodyMat.transparent && bodyMat.opacity > 0 && bodyMat.opacity < 1);
  approach(.38);
  assert.equal(root.visible, false);
  assert.deepEqual(root.position.toArray(), [3, 1, 8]);
  approach(.72);
  assert.equal(root.visible, true);
  assert.equal(bodyMat.transparent, false);
  assert.equal(bodyMat.opacity, 1);
  approach(.07);
  visual.startDeathFade();
  const eye = visual.nameSprite.head.getWorldPosition(new Vector3());
  visual.updateDeathFade(.05, eye);
  assert.equal(root.visible, false);
  visual.updateDeathFade(.4, eye);
  assert.equal(root.visible, true);
  assert.equal(bodyMat.opacity, 1);
  visual.reset();
  visual.setRenderVisible(false);
  approach(2);
  assert.equal(root.visible, false);
});

test("the falling hood fades at the eye even when the feet are outside the near fade", () => {
  const { visual, root, bodyMat } = createVisual();
  visual.update(0, 0, 0, 0, true);
  visual.startDeathFade();
  visual.updateDeathFade(.18);
  const eye = visual.nameSprite.head.getWorldPosition(new Vector3());
  assert.ok(eye.distanceTo(root.position) > .75);
  visual.updateDeathFade(0, eye);
  assert.equal(root.visible, false);
  visual.updateDeathFade(.01, eye.addScalar(5));
  assert.equal(root.visible, true);
  assert.equal(bodyMat.opacity, 1);
});

test("while the rig loads, offscreen footsteps follow travel and can only be consumed once", () => {
  const { visual } = createVisual();
  visual.setRenderVisible(false);
  let count = 0;
  for (let i = 0; i <= 60; i++) {
    visual.update(0, 0, -3 * i / 60, 0, true, 1 / 60);
    if (visual.consumeFootstep()) count++;
    assert.equal(visual.consumeFootstep(), false);
  }
  assert.equal(count, 3);
  for (let i = 0; i < 60; i++) {
    visual.update(0, 0, -3, 0, true, 1 / 60);
    assert.equal(visual.consumeFootstep(), false);
  }
  visual.reset();
  visual.update(0, 0, 10, 0, true, 1 / 60);
  assert.equal(visual.consumeFootstep(), false);
});

test("death fall eases in to 80 deg over 0.4 s, sinks 0.15 m and hides at 0.55 s", () => {
  assert.equal(resolveDeathPose(0).fallRad, 0);
  assert.ok(Math.abs(resolveDeathPose(DEATH_FALL_DURATION_S / 2).fallRad - DEATH_FALL_RAD / 4) < 1e-12, "ease-in");
  assert.ok(Math.abs(resolveDeathPose(DEATH_FALL_DURATION_S).fallRad - DEATH_FALL_RAD) < 1e-12);
  assert.ok(Math.abs(resolveDeathPose(DEATH_DURATION_S - 1e-9).sinkM - DEATH_SINK_M) < 1e-6);
  assert.equal(resolveDeathPose(DEATH_DURATION_S - 1e-3).visible, true);
  assert.equal(resolveDeathPose(DEATH_DURATION_S).visible, false);
  assert.ok(Math.abs(DEATH_FALL_RAD - 80 * Math.PI / 180) < 1e-12);
  assert.equal(DEATH_DURATION_S, 0.55);
});

test("a killed enemy tips over about its feet along the shot, then disappears", () => {
  const { visual, root } = createVisual();
  visual.update(3, 0.5, -2, 0, true, 1 / 60);
  // Shot from the front of a -Z-facing enemy travels +Z.
  visual.startDeathFade({ dirX: 0, dirZ: 1, headshot: false });
  const frames: Vector3[] = [];
  let hiddenAt = -1;
  for (let frame = 1; frame <= 40; frame++) {
    const done = visual.updateDeathFade(1 / 60);
    frames.push(worldUp(root));
    if (done && hiddenAt < 0) hiddenAt = frame / 60;
  }
  // 6 frames (0.1 s) in, the body is visibly tilting; by 0.4 s it lies at 80 deg.
  const early = frames[5]!;
  assert.ok(early.z > 0 && early.z < Math.sin(DEATH_FALL_RAD), `${early.z}`);
  const landed = frames[Math.round(DEATH_FALL_DURATION_S * 60) - 1]!;
  assert.ok(Math.abs(Math.acos(landed.y) - DEATH_FALL_RAD) < 1e-3);
  assert.ok(landed.z > 0.9, "falls away from the shooter");
  assert.ok(hiddenAt >= DEATH_DURATION_S && hiddenAt < DEATH_DURATION_S + 1 / 60 + 1e-9, `${hiddenAt}`);
  assert.equal(root.visible, false);
  // Feet stay the pivot: the root origin only sinks.
  assert.ok(Math.abs(root.position.x - 3) < 1e-12 && Math.abs(root.position.z + 2) < 1e-12);
  assert.ok(Math.abs(root.position.y - (0.5 - DEATH_SINK_M)) < 1e-9);

  visual.reset();
  visual.update(3, 0.5, -2, 0, true, 1 / 60);
  assert.equal(root.visible, true);
  assert.ok(worldUp(root).angleTo(new Vector3(0, 1, 0)) < 1e-9, "respawn stands upright");
  assert.equal(root.position.y, 0.5);
});

test("without a shot direction the body falls straight back from its facing", () => {
  const { visual, root } = createVisual();
  const yaw = Math.PI / 2; // forward = -X, backward = +X
  visual.update(0, 0, 0, yaw, true, 1 / 60);
  visual.startDeathFade(null);
  for (let frame = 0; frame < 24; frame++) visual.updateDeathFade(1 / 60);
  const up = worldUp(root);
  assert.ok(up.x > 0.9 && Math.abs(up.z) < 1e-9, `${up.x},${up.z}`);
});

test("a hit flashes this enemy for 70 ms and tilts the fallback root away from the shot", () => {
  const { visual, root, bodyMat } = createVisual();
  const other = createVisual();
  visual.update(0, 0, 0, 0, true, 1 / 60);
  other.visual.update(0, 0, 0, 0, true, 1 / 60);
  const pulse = hitPulse(bodyMat);
  const otherPulse = hitPulse(other.bodyMat);
  assert.equal(pulse.w, 0);
  visual.triggerHitReaction({ dirX: 0, dirZ: 1, headshot: false, hitX: 0, hitY: 1.02, hitZ: -.3 });
  assert.deepEqual(pulse.toArray(), [0, 1.02, -.3, 1], "peak centered on the impact");
  assert.equal(otherPulse.w, 0);
  assert.equal(bodyMat.emissive.getHex(), 0, "authored emissive stays untouched");
  assert.equal(other.bodyMat.emissive.getHex(), 0, "other enemies never flash");
  let maxLean = 0;
  for (let frame = 0; frame < 6; frame++) {
    visual.update(0, 0, 0, 0, true, 1 / 120);
    visual.updateFx(1 / 120);
    maxLean = Math.max(maxLean, worldUp(root).z);
  }
  assert.ok(maxLean > Math.sin(5 * Math.PI / 180) && maxLean < Math.sin(7 * Math.PI / 180), `${maxLean}`);
  visual.updateFx(HIT_FLASH_DURATION_S);
  assert.equal(visual.getHitFlashAmount(), 0);
  assert.equal(pulse.w, 0);
  assert.equal(bodyMat.emissive.getHex(), 0);
  for (let frame = 0; frame < 60; frame++) visual.update(0, 0, 0, 0, true, 1 / 60);
  assert.ok(worldUp(root).angleTo(new Vector3(0, 1, 0)) < 0.2 * Math.PI / 180);
});

test("the hit flash peak is drawn on the hit frame at any frame rate (runtime call order)", () => {
  // EnemyManager calls triggerHitReaction, then update, then updateFx(dt) in
  // the same loop iteration; the render happens after updateFx.
  for (const fps of [120, 60, 30, 20]) {
    const dt = 1 / fps;
    const { visual, bodyMat } = createVisual();
    visual.update(0, 0, 0, 0, true, dt);
    visual.triggerHitReaction({ dirX: 0, dirZ: 1, headshot: false });
    visual.update(0, 0, 0, 0, true, dt);
    visual.updateFx(dt);
    assert.equal(visual.getHitFlashAmount(), 1, `${fps} fps first rendered frame`);
    const pulse = hitPulse(bodyMat);
    assert.equal(pulse.w, 1, `${fps} fps shader peak`);
    assert.equal(bodyMat.emissive.getHex(), 0);
    let frames = 1;
    while (visual.getHitFlashAmount() > 0 && frames < 100) {
      visual.updateFx(dt);
      frames++;
    }
    assert.equal(frames, 1 + Math.ceil(HIT_FLASH_DURATION_S / dt - 1e-9), `${fps} fps lasts 70 ms`);
  }
});

test("a killing hit also draws its flash peak before the first death-fade step ages it", () => {
  for (const fps of [60, 20]) {
    const dt = 1 / fps;
    const { visual, bodyMat } = createVisual();
    visual.update(0, 0, 0, 0, true, dt);
    visual.startDeathFade({ dirX: 0, dirZ: 1, headshot: true });
    visual.updateDeathFade(dt);
    assert.equal(visual.getHitFlashAmount(), 1, `${fps} fps`);
    const pulse = hitPulse(bodyMat);
    assert.equal(pulse.w, 1);
    assert.equal(bodyMat.emissive.getHex(), 0);
    visual.updateDeathFade(dt);
    assert.ok(visual.getHitFlashAmount() < 1);
    assert.ok(pulse.w < 1);
    visual.reset();
    assert.equal(pulse.w, 0);
  }
});

test("per-instance materials leave the shared template untouched", () => {
  const shared = new MeshStandardMaterial({ color: 0x808080 });
  const template = new Group();
  const high = new Mesh(new BoxGeometry(), shared);
  const low = new Mesh(new BoxGeometry(), shared);
  const rifle = new Mesh(new BoxGeometry(), shared);
  rifle.name = "Raider_Rifle";
  template.add(high, low, rifle);
  const clones = instanceEnemyMaterials(template);
  assert.equal(clones.length, 1, "LODs sharing a material share one clone");
  assert.notEqual(high.material, shared);
  assert.equal(rifle.material, shared, "the weapon stays outside the pulse");
  assert.equal(high.material, low.material);
  (high.material as MeshStandardMaterial).emissive.setRGB(1, 1, 1);
  assert.equal(shared.emissive.getHex(), 0);
  assert.equal((high.material as MeshStandardMaterial).map, shared.map);
});
