import assert from "node:assert/strict";
import test from "node:test";
import {
  DirectionalLight, Matrix4, MeshStandardMaterial, Quaternion, ShaderChunk, ShaderLib, Texture, Vector2, Vector3, Vector4, WebGLRenderTarget,
  type WebGLRenderer,
} from "three";
import { StreetReflections } from "./StreetReflections";
import field from "./bazaarRadiance.json";

test("a packed glove reuses its filtered ORM sample without aliasing separate texture channels", () => {
  const rig = new StreetReflections();
  const combined = new Texture(), separate = new Texture();
  function program(ao: Texture, metal: Texture) {
    const material = new MeshStandardMaterial({ aoMap: ao, roughnessMap: combined, metalnessMap: metal });
    rig.install(material, false);
    const shader = { ...ShaderLib.standard, uniforms: {} } as Parameters<typeof material.onBeforeCompile>[0];
    material.onBeforeCompile(shader, {} as WebGLRenderer);
    const source = shader.fragmentShader
      .replace("#include <roughnessmap_fragment>", ShaderChunk.roughnessmap_fragment)
      .replace("#include <aomap_fragment>", ShaderChunk.aomap_fragment)
      .replace("#include <metalnessmap_fragment>", ShaderChunk.metalnessmap_fragment);
    material.dispose();
    return source;
  }
  const packed = program(combined, combined);
  assert.match(packed, /vec4 texelRoughness = texture2D/);
  assert.match(packed, /ambientOcclusion = \( texelRoughness\.r/);
  assert.match(packed, /texelMetalness = texelRoughness/);
  assert.doesNotMatch(packed, /texture2D\( (metalnessMap|aoMap)/);
  assert.match(program(separate, combined), /texture2D\( aoMap/);
  assert.match(program(combined, separate), /texture2D\( metalnessMap/);
  assert.match(packed, /if \(directLight.visible\) RE_Direct/);
  combined.dispose();
  separate.dispose();
  rig.dispose();
});

function setup(reflective: boolean) {
  const rig = new StreetReflections();
  const mat = new MeshStandardMaterial();
  rig.install(mat, reflective);
  const shader = { ...ShaderLib.standard, uniforms: {} } as Parameters<typeof mat.onBeforeCompile>[0];
  mat.onBeforeCompile(shader, {} as WebGLRenderer);
  return { rig, fragment: shader.fragmentShader, get: (key: string) => shader.uniforms[key]!.value };
}

test("the active probe blend is normalized and stable through a walking turn", () => {
  const { rig, fragment, get } = setup(true);
  const texture = get("streetMap");
  assert.ok(fragment.includes("streetSample(uv, streetIds.x"), "Check the glTF reflection shader hook");
  assert.equal(texture.image.data.length, field.width * field.height * 4 * field.probes.length);
  const previous = new Float64Array(field.probes.length);
  const current = new Float64Array(field.probes.length);
  const ids = get("streetIds") as Vector4;
  const weights = get("streetWeights") as Vector4;
  function sample(x: number, z: number, first: boolean) {
    rig.update(x, z, true, 1);
    assert.ok(Math.abs(weights.x + weights.y + weights.z + weights.w - 1) < 1e-6);
    current.fill(0);
    for (let j = 0; j < 4; j++) {
      const index = ids.getComponent(j);
      assert.ok(index >= 0 && index < field.probes.length);
      current[index] = weights.getComponent(j);
    }
    if (!first) assert.ok(current.every((w,k) => Math.abs(w - previous[k]!) < .1), `reflection jump at ${x}, ${z}`);
    previous.set(current);
  }
  for (let i = 0; i <= 1600; i++) sample(27.5, 6 + i * .05, i === 0);
  // Four nearly equidistant corners used to swap pairs across a single step.
  for (let i = 0; i <= 200; i++) sample(26 + i * .02, 40.013913, i === 0);
  rig.update(27, 42, false, 0);
  assert.deepEqual(get("streetExposure"), new Vector2(0, 1));
  rig.dispose();
});

test("the canopy uses the camera pose, keeps the sun cache and skips reflective sampling on fabric", () => {
  const { rig, fragment, get } = setup(false);
  assert.ok(!fragment.includes("streetSample"));
  assert.ok(fragment.includes("getShadow(streetSun"), "Check the directional-light shader hook");
  const { shadow } = new DirectionalLight();
  const eye = new Vector3(19,1.65,34);
  const q = new Quaternion().setFromAxisAngle(new Vector3(0,1,0), 1.6);
  assert.ok(!rig.setShadow(shadow, eye, q));
  shadow.map = new WebGLRenderTarget(4,4);
  shadow.matrix.makeScale(.04,.07,.08);
  assert.ok(rig.setShadow(shadow, eye, q));
  const p = new Vector3(.09,-.12,-.54);
  const world = p.clone().applyQuaternion(q).add(eye).applyMatrix4(shadow.matrix);
  assert.ok(p.applyMatrix4(get("streetSunMatrix") as Matrix4).distanceTo(world) < 1e-6);
  assert.equal(get("streetSun"), shadow.map.texture);
  assert.ok(!rig.setShadow(null, eye, q));
  assert.equal(get("streetSun"), null);
  rig.dispose();
  shadow.dispose();
});
