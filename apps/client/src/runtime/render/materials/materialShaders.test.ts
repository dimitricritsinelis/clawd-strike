import assert from "node:assert/strict";
import test from "node:test";
import { MeshStandardMaterial, ShaderLib, type WebGLProgramParametersWithUniforms, type WebGLRenderer } from "three";
import { applyFloorShaderTweaks } from "./applyFloorShaderTweaks";
import { applyWallShaderTweaks, type WallShaderTweakOptions } from "./applyWallShaderTweaks";

function compile(material: MeshStandardMaterial) {
  const shader = { ...ShaderLib.standard, uniforms: {} } as WebGLProgramParametersWithUniforms;
  material.onBeforeCompile(shader, {} as WebGLRenderer);
  return {
    key: material.customProgramCacheKey(),
    source: [shader.vertexShader, shader.fragmentShader],
    uniforms: shader.uniforms,
  };
}

test("floors share programs across uniform values but retain macro and earlier shader variants", () => {
  const floor = (boost: number, seed: number, macro: number, patched = false) => {
    const material = new MeshStandardMaterial();
    if (patched) material.onBeforeCompile = shader => { shader.vertexShader += "\n// earlier patch"; };
    applyFloorShaderTweaks(material, {
      albedoBoost: boost, albedoGamma: boost, dustStrength: boost / 2, macroColorAmplitude: macro, macroSeed: seed,
    });
    return compile(material);
  };
  const a = floor(0.8, 1, 0.1);
  const b = floor(1.1, 7, 0.2);
  assert.equal(a.key, b.key);
  assert.deepEqual(a.source, b.source);
  assert.equal(a.uniforms.uFloorMacroSeed!.value, 1);
  assert.equal(b.uniforms.uFloorMacroSeed!.value, 7);
  assert.notEqual(a.key, floor(0.8, 1, 0.1, true).key);
  const flat = floor(0.8, 1, 0);
  assert.notEqual(flat.key, a.key);
  assert.equal(flat.key, floor(1.1, 7, 0).key);
});

test("wall program keys track the generated GLSL while each finish keeps its own uniforms", () => {
  const wall = (options: Partial<WallShaderTweakOptions>) => {
    const material = new MeshStandardMaterial();
    applyWallShaderTweaks(material, { albedoBoost: 1, ...options });
    return compile(material);
  };
  const features = {
    dirtEnabled: true, dustColorAmount: 0.1, topBleachAmount: 0.1, localizedWearEnabled: true,
    wearChipStrength: 0.2, contactDarkenAmount: 0.1, useLocalCoords: true, macroColorAmplitude: 0.1,
  };
  const a = wall(features);
  const b = wall({
    ...features, albedoBoost: 1.4, macroSeed: 42, tileSizeM: 3, uvOffset: { x: 1, y: 2 },
    dirtHeightM: 1, floorTopY: 0.5, wearChipStrength: 0.1, contactDarkenDepth: 0.2,
    dustColor: 0xff9944, topBleachAmount: 0.17,
  });
  assert.equal(a.key, b.key);
  assert.deepEqual(a.source, b.source);
  assert.deepEqual(a.uniforms.uWallUvOffset!.value, { x: 0, y: 0 });
  assert.deepEqual(b.uniforms.uWallUvOffset!.value, { x: 1, y: 2 });
  const keys = new Set([a.key]);
  for (const disabled of [
    { dirtEnabled: false }, { dustColorAmount: 0 }, { topBleachAmount: 0 }, { wearChipStrength: 0 },
    { contactDarkenAmount: 0 }, { useLocalCoords: false }, { macroColorAmplitude: 0 },
  ]) {
    const other = wall({ ...features, ...disabled });
    assert.notDeepEqual(other.source, a.source);
    assert.ok(!keys.has(other.key), `shader collision for ${JSON.stringify(disabled)}`);
    keys.add(other.key);
  }
});
