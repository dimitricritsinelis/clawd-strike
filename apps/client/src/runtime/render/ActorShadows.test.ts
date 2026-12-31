import assert from "node:assert/strict";
import test from "node:test";
import {
  Bone, Color, DepthTexture, DirectionalLight, Group, Mesh, MeshBasicMaterial, PerspectiveCamera, Scene, ShaderMaterial,
  Skeleton, SkinnedMesh, WebGLRenderTarget, type WebGLRenderer,
} from "three";
import { Renderer } from "./Renderer";
import { ActorShadows, registerActorShadow } from "./ActorShadows";

function fixture() {
  const world = new Scene();
  const camera = new PerspectiveCamera(75, 16 / 9, .1, 100);
  const sun = new DirectionalLight();
  sun.castShadow = true;
  sun.shadow.map = new WebGLRenderTarget(1, 1);
  const low = new SkinnedMesh(undefined, new MeshBasicMaterial());
  low.name = "Raider_Low";
  low.visible = false;
  low.morphTargetInfluences = [.47, .31];
  const high = new SkinnedMesh();
  high.name = "Raider_High";
  const rifle = new Mesh();
  rifle.name = "Raider_Rifle";
  const model = new Group().add(low, high, rifle);
  for (const name of ["Chest", "Pelvis", "Head", "Foot_L", "Foot_R"]) {
    const bone = new Bone();
    bone.name = name;
    model.add(bone);
  }
  low.bind(new Skeleton());
  const root = new Group().add(model);
  root.position.z = -5;
  world.add(sun, root);
  registerActorShadow(root, model);
  const pass = new ActorShadows();
  const depth = new DepthTexture(1, 1);
  const previous = new WebGLRenderTarget();
  const draws: Mesh[] = [];
  const renderer = {
    shadowMap: { enabled: true, autoUpdate: false, needsUpdate: false },
    autoClear: false,
    target: previous,
    color: new Color(0xabcdef),
    alpha: .5,
    getRenderTarget() { return this.target; },
    getClearAlpha() { return this.alpha; },
    getClearColor(color: Color) { return color.copy(this.color); },
    setRenderTarget(target: WebGLRenderTarget) { this.target = target; },
    setClearColor(color: Color | number, alpha: number) { this.color.set(color); this.alpha = alpha; },
    render(scene: Scene) {
      assert.notEqual(scene, world);
      assert.notEqual(this.target, sun.shadow.map);
      assert.equal(this.autoClear, true);
      assert.equal(this.alpha, 0);
      for (const item of scene.children) if (item.visible && item instanceof Mesh) draws.push(item);
    },
  };
  function draw() {
    draws.length = 0;
    world.updateMatrixWorld();
    pass.render(renderer as unknown as WebGLRenderer, world, camera, depth);
  }
  return { pass, renderer, draws, draw, root, high, low, rifle, previous, sun };
}

test("the local sun pass shares the low rig's live pose and fades without touching the beauty scene", () => {
  const { pass, renderer, draws, draw, high, low, rifle, sun } = fixture();
  try {
    draw();
    assert.equal(draws.length, 2);
    const skin = draws[0];
    assert.ok(skin instanceof SkinnedMesh && skin.material instanceof ShaderMaterial);
    assert.equal(skin.geometry, low.geometry);
    assert.equal(skin.skeleton, low.skeleton);
    assert.equal(skin.morphTargetInfluences, low.morphTargetInfluences);
    assert.equal(draws[1]?.geometry, rifle.geometry);
    assert.equal(skin.material.uniforms.strength!.value, 1);
    assert.ok(high.visible && !low.visible);
    assert.equal(pass.uniforms.tSun.value, sun.shadow.map?.texture);
    assert.deepEqual(renderer.shadowMap, { enabled: true, autoUpdate: false, needsUpdate: false });

    low.material.opacity = .4;
    rifle.visible = false;
    draw();
    assert.equal(draws.length, 1);
    assert.equal(skin.material.uniforms.strength!.value, .4);
  } finally { pass.dispose(); }
});

test("hidden, inactive, off-camera and distant actors cannot leave a stale projection", () => {
  const { pass, renderer, draws, draw, root, high } = fixture();
  try {
    draw();
    assert.ok(pass.uniforms.sunRange.value > 0);
    for (const hide of [
      () => { root.visible = false; },
      () => { root.visible = true; high.visible = false; },
      () => { high.visible = true; root.position.z = 5; },
      () => { root.position.z = -16; },
      () => { root.position.z = -5; renderer.shadowMap.enabled = false; },
    ]) {
      hide();
      draw();
      assert.equal(draws.length, 0);
      assert.equal(pass.uniforms.sunRange.value, 0);
    }
  } finally { pass.dispose(); }
});

test("local shadow draws restore the compositor state even on a renderer error", () => {
  const { pass, renderer, draw, previous } = fixture();
  try {
    renderer.render = () => { throw new Error("interrupted"); };
    assert.throws(draw, /interrupted/);
    assert.equal(renderer.target, previous);
    assert.equal(renderer.alpha, .5);
    assert.equal(renderer.color.getHex(), 0xabcdef);
    assert.equal(renderer.autoClear, false);
    assert.equal(pass.uniforms.sunRange.value, 0);
  } finally { pass.dispose(); }
});

test("boot prepares the actual morph and rigid programs even with every enemy hidden", async () => {
  const { pass, renderer, draws, draw, root, low, rifle, previous } = fixture();
  root.visible = false;
  let bound: WebGLRenderTarget | undefined;
  const webgl = Object.assign(renderer, {
    async compileAsync(scene: Scene) {
      bound = renderer.target;
      assert.notEqual(bound, previous);
      const skin = scene.children[0], gun = scene.children[1];
      assert.ok(skin instanceof SkinnedMesh && gun instanceof Mesh);
      assert.equal(skin.geometry, low.geometry);
      assert.equal(skin.morphTargetInfluences, low.morphTargetInfluences);
      assert.equal(gun.geometry, rifle.geometry);
      assert.notEqual(skin.material, gun.material);
      return scene;
    },
  });
  const subject = Object.create(Renderer.prototype) as Renderer;
  const fullscreenMaterials = [new ShaderMaterial()];
  let fullscreenCalls = 0;
  Object.assign(subject, {
    renderer: Object.assign(webgl, { info: {} }), aoPass: { actorShadows: pass, fullscreenMaterials },
  });
  const world = root.parent;
  assert.ok(world instanceof Scene);
  const compile = webgl.compileAsync;
  webgl.compileAsync = async scene => {
    if (scene === world) return world;
    if (scene instanceof Mesh) {
      assert.equal(scene.material, fullscreenMaterials);
      assert.equal(renderer.target, previous);
      fullscreenCalls++;
      return scene;
    }
    return compile(scene);
  };
  try {
    const preparing = subject.compileSceneAsync(world, new PerspectiveCamera(), null, null, false);
    assert.equal(fullscreenCalls, 1);
    assert.ok(bound);
    assert.equal(renderer.target, previous);
    await preparing;
    draw();
    assert.equal(draws.length, 2);
    const material = draws[0]?.material;
    assert.ok(material instanceof ShaderMaterial);
    assert.equal(material.uniforms.strength!.value, 0);
    assert.equal(pass.uniforms.sunRange.value, 0);
    assert.equal(root.visible, false);
    assert.equal(low.visible, false);
    draw();
    assert.equal(draws.length, 0, "no idle redraw after warmup");
    root.visible = true;
    draw();
    assert.equal(draws.length, 2);
    assert.ok(pass.uniforms.sunRange.value > 0);
    assert.equal(material.uniforms.strength!.value, 1);
  } finally { pass.dispose(); fullscreenMaterials[0]!.dispose(); }
});
