import assert from "node:assert/strict";
import test from "node:test";
import {
  DepthTexture, FloatType, HalfFloatType, NearestFilter, RedFormat, ShaderMaterial,
  WebGLRenderTarget, type WebGLRenderer,
} from "three";
import { SceneDepthGtaoPass } from "./SceneDepthGtaoPass";

function fixture(width = 2560, height = 1440) {
  const pass = new SceneDepthGtaoPass(width, height);
  pass.aoPixelRatio = 1;
  const depth = new DepthTexture(width, height);
  const world = new WebGLRenderTarget(width, height, { type: HalfFloatType, samples: 4, depthTexture: depth });
  const state = {
    supported: true, complete: true, fail: false, lost: false, validations: 0, errors: 0, removed: 0,
    target: world as WebGLRenderTarget | null,
  };
  const gl = {
    FRAMEBUFFER: 1, FRAMEBUFFER_COMPLETE: 2,
    checkFramebufferStatus() { state.validations++; return state.complete ? 2 : 3; },
    getError() { state.errors++; return 0x0505; },
    isContextLost: () => state.lost,
  };
  const renderer = {
    extensions: { has: () => state.supported }, getContext: () => gl,
    getRenderTarget: () => state.target,
    setRenderTarget(target: WebGLRenderTarget | null) {
      state.target = target;
      if (target && target !== world) {
        target.addEventListener("dispose", () => state.removed++);
        if (state.fail) throw new Error("allocation failed");
      }
    },
  } as unknown as WebGLRenderer;
  const calls: { target: WebGLRenderTarget; material: ShaderMaterial; depth: unknown }[] = [];
  Object.assign(pass, { renderFullscreen(_renderer: WebGLRenderer, material: ShaderMaterial, target: WebGLRenderTarget) {
    calls.push({ material, target, depth: material.uniforms.tDepth?.value });
  } });
  const resize = () => pass.prepareNativeDepth(renderer, world);
  const render = () => { calls.length = 0; pass.render(renderer, world, world); return calls; };
  return { pass, state, depth, world, resize, render };
}

test("native GTAO shares one validated R32F copy, restores the source depth and releases storage", () => {
  const { pass, state, depth, world, resize, render } = fixture();
  resize();
  assert.equal(state.target, world);
  const calls = render();
  const { target, material } = calls[0]!;
  assert.equal(target.width * target.height * 4, 14_745_600);
  assert.equal(target.texture.format, RedFormat);
  assert.equal(target.texture.type, FloatType);
  assert.equal(target.texture.minFilter, NearestFilter);
  assert.equal(target.texture.magFilter, NearestFilter);
  assert.equal(target.texture.generateMipmaps, false);
  assert.equal(target.depthBuffer, false);
  assert.equal(target.samples, 0);
  assert.equal(material.uniforms.sourceDepth!.value, depth);
  assert.equal(calls[1]!.depth, target.texture);
  assert.equal(calls[1]!.material, pass.gtaoMaterial);
  for (const call of calls.slice(2)) assert.equal(call.depth, depth);
  assert.equal(pass.gtaoMaterial.uniforms.tDepth!.value, depth);
  assert.ok(pass.fullscreenMaterials.includes(material));
  resize();
  assert.equal(render()[0]!.target, target);
  assert.equal(state.validations, 1);
  let disposed = false;
  material.addEventListener("dispose", () => { disposed = true; });
  pass.setDevicePixelRatio(2);
  resize();
  assert.equal(state.removed, 1);
  assert.equal(disposed, true);
  assert.equal(render()[0]!.depth, depth);
  pass.setDevicePixelRatio(1);
  resize();
  assert.equal(state.validations, 2);
  pass.dispose();
  assert.equal(state.removed, 2);
});

test("native GTAO leaves smaller, oversized and non-matching buffers untouched", () => {
  for (const [w, h] of [[1920, 1080], [2561, 1440], [3840, 2160]] as const) {
    const { resize, state, pass } = fixture(w, h);
    resize();
    assert.equal(state.validations, 0);
    assert.equal(pass.fullscreenMaterials.length, 3);
    pass.dispose();
  }
  const { pass, world, state, depth, resize, render } = fixture();
  pass.aoPixelRatio = .5;
  resize();
  pass.aoPixelRatio = 1;
  world.samples = 0;
  resize();
  world.samples = 4;
  state.supported = false;
  resize();
  assert.equal(state.validations, 0);
  assert.equal(render()[0]!.depth, depth);
  pass.dispose();
});

test("optional target failure restores the original framebuffer, retries no allocation, and preserves context loss", () => {
  for (const throws of [false, true]) {
    const { state, world, pass, depth, resize, render } = fixture();
    state.complete = false;
    state.fail = throws;
    resize();
    resize();
    assert.equal(state.target, world);
    assert.equal(state.removed, 1);
    assert.equal(state.errors, 1);
    assert.equal(render()[0]!.depth, depth);
    assert.equal(pass.fullscreenMaterials.length, 3);
    pass.dispose();
  }
  const { state, world, resize, pass } = fixture();
  state.lost = state.fail = true;
  assert.throws(resize, /allocation failed/);
  assert.equal(state.target, world);
  assert.equal(state.removed, 1);
  pass.dispose();
});
