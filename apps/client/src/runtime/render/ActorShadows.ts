import {
  BackSide, Color, DirectionalLight, Matrix4, Mesh, NoBlending, Scene, ShaderMaterial,
  SkinnedMesh, Sphere, Vector3, Vector4, WebGLRenderTarget,
  type Object3D, type PerspectiveCamera, type Texture, type WebGLRenderer,
} from "three";
import { SHARED_CHAMPION_WAVE_ENEMY_COUNT } from "../../../../shared/highScore";

// One local, sun-aligned depth map. Snap its origin to whole texels so a
// stationary silhouette does not crawl as the player walks past it.
const SIZE = 1280;
const WIDTH_M = 34;
const RANGE_M = 15;

type Actor = {
  body: SkinnedMesh; high: Object3D; rifle: Mesh;
  head: Object3D; chest: Object3D; pelvis: Object3D; left: Object3D; right: Object3D;
};
const actors = new WeakMap<Object3D, Actor>();

/** Resolve the rig once, never by searching the world during a draw. */
export function registerActorShadow(root: Object3D, model: Object3D): void {
  const body = model.getObjectByName("Raider_Low");
  const high = model.getObjectByName("Raider_High");
  const rifle = model.getObjectByName("Raider_Rifle");
  const head = model.getObjectByName("Head");
  const chest = model.getObjectByName("Chest");
  const pelvis = model.getObjectByName("Pelvis");
  const left = model.getObjectByName("Foot_L");
  const right = model.getObjectByName("Foot_R");
  if (body instanceof SkinnedMesh && high && rifle instanceof Mesh && head && chest && pelvis && left && right) {
    actors.set(root, { body, high, rifle, head, chest, pelvis, left, right });
  }
}

const vertexShader = /* glsl */ `
  #include <common>
  #include <morphtarget_pars_vertex>
  #include <skinning_pars_vertex>
  uniform mat4 worldToSun;
  uniform vec4 crop;
  void main() {
    #include <skinbase_vertex>
    #include <begin_vertex>
    #include <morphtarget_vertex>
    #include <skinning_vertex>
    vec3 sun = (worldToSun * modelMatrix * vec4(transformed, 1.)).xyz;
    gl_Position = vec4((sun.xy - crop.xy) * crop.zw * 2., sun.z * 2. - 1., 1.);
  }`;

const fragmentShader = /* glsl */ `
  #include <packing>
  uniform sampler2D viewDepth;
  uniform vec3 head;
  uniform vec3 chest;
  uniform vec3 pelvis;
  uniform vec3 leftFoot;
  uniform vec3 rightFoot;
  uniform float strength;
  bool exposed(vec3 probe) {
    return probe.z > 0. && texture2D(viewDepth, probe.xy).x >= probe.z;
  }
  void main() {
    // Never project a silhouette around a corner when the whole character
    // is behind cover. Probe the animated bones, including during a fall.
    // A fallen actor's boots can hide the entire torso from a low angle.
    if (!(exposed(head) || exposed(chest) || exposed(pelvis) || exposed(leftFoot) || exposed(rightFoot))) discard;
    gl_FragColor = vec4(packDepthToRGB(gl_FragCoord.z), strength);
  }`;

// The beauty depth contains the character itself. Compare against the
// camera-facing surface of each body part rather than the buried joint.
function probe(out: Vector3, bone: Object3D, radius: number, camera: PerspectiveCamera) {
  out.setFromMatrixPosition(bone.matrixWorld).applyMatrix4(camera.matrixWorldInverse);
  if (out.z >= -radius) return out.setScalar(-1);
  out.multiplyScalar(1 + radius / out.z).applyMatrix4(camera.projectionMatrix);
  if (Math.abs(out.x) >= 1 || Math.abs(out.y) >= 1) return out.setScalar(-1);
  return out.multiplyScalar(.5).addScalar(.5);
}

class Caster {
  private readonly head = new Vector3();
  private readonly chest = new Vector3();
  private readonly pelvis = new Vector3();
  private readonly leftFoot = new Vector3();
  private readonly rightFoot = new Vector3();
  readonly material = new ShaderMaterial({
    vertexShader, fragmentShader, side: BackSide, blending: NoBlending,
    uniforms: {
      head: { value: this.head }, chest: { value: this.chest }, pelvis: { value: this.pelvis },
      leftFoot: { value: this.leftFoot }, rightFoot: { value: this.rightFoot },
      worldToSun: { value: null }, crop: { value: null }, viewDepth: { value: null }, strength: { value: 1 },
    },
  });
  readonly body = new SkinnedMesh(undefined, this.material);
  // Keep the rigid and skinned programs bound to separate materials. Three
  // tracks the last program per material, including during async compilation.
  readonly rifle = new Mesh(undefined, this.material.clone());

  constructor(scene: Scene) {
    this.rifle.material.uniforms = this.material.uniforms;
    this.body.frustumCulled = this.rifle.frustumCulled = false;
    // Sorting does not need to skin every vertex for a new bounding sphere.
    this.body.boundingSphere = new Sphere();
    scene.add(this.body, this.rifle);
  }

  prepare(actor: Actor, view: PerspectiveCamera, depth: Texture, crop: Vector4, sun: Matrix4): boolean {
    const { body, rifle } = actor;
    if ((!body.visible && !actor.high.visible) || Array.isArray(body.material) || !body.material.visible) return false;
    const distance = this.chest.setFromMatrixPosition(actor.chest.matrixWorld).distanceTo(view.position);
    if (distance >= RANGE_M || body.material.opacity <= 0) return false;
    probe(this.head, actor.head, .17, view);
    probe(this.chest, actor.chest, .32, view);
    probe(this.pelvis, actor.pelvis, .23, view);
    probe(this.leftFoot, actor.left, .21, view);
    probe(this.rightFoot, actor.right, .21, view);
    if (this.head.z < 0 && this.chest.z < 0 && this.pelvis.z < 0 && this.leftFoot.z < 0 && this.rightFoot.z < 0) return false;
    this.bind(actor);
    this.configure(depth, crop, sun, body.material.opacity * Math.min(1, (RANGE_M - distance) / 3));
    this.rifle.visible = rifle.visible;
    return true;
  }

  configure(depth: Texture, crop: Vector4, sun: Matrix4, strength: number): void {
    const u = this.material.uniforms;
    u.worldToSun!.value = sun;
    u.crop!.value = crop;
    u.viewDepth!.value = depth;
    u.strength!.value = strength;
    this.body.visible = this.rifle.visible = true;
  }

  bind({ body, rifle }: Actor): void {
    // Share the current low LOD and pose, never reparent or toggle a real mesh.
    this.body.geometry = body.geometry;
    this.body.morphTargetInfluences = body.morphTargetInfluences;
    this.body.skeleton = body.skeleton;
    this.body.bindMatrix.copy(body.bindMatrix);
    this.body.bindMatrixInverse.copy(body.bindMatrixInverse);
    this.body.matrixWorld.copy(body.matrixWorld);
    this.rifle.geometry = rifle.geometry;
    this.rifle.morphTargetInfluences = rifle.morphTargetInfluences;
    this.rifle.matrixWorld.copy(rifle.matrixWorld);
  }
}

export const actorShadowGLSL = /* glsl */ `
  uniform sampler2D tActors;
  uniform sampler2D tSun;
  uniform mat4 clipToSun;
  uniform vec4 crop;
  uniform float sunRange;
  uniform float shadowNormalBias;
  uniform float shadowBias;
  float actorShadow(vec2 uv, float depth) {
    if (sunRange == 0.) return 0.;
    vec4 pos = clipToSun * vec4(vec3(uv, depth) * 2. - 1., 1.);
    vec3 sun = pos.xyz / pos.w;
    vec2 st = (sun.xy - crop.xy) * crop.zw + .5;
    // Reconstruct a receiver normal in the orthographic light frame.
    // Reject back-facing walls and keep detail inside the character's gear.
    vec3 local = vec3(st * ${WIDTH_M}., sun.z * sunRange);
    vec3 normal = cross(dFdx(local), dFdy(local));
    if (depth >= 1. || normal.z <= 0. || any(greaterThan(abs(st - .5), vec2(.495)))) return 0.;
    if (texture2D(tActors, st).a == 0.) return 0.;
    // Blend across the cached PCF penumbra. Only the direct part of the
    // existing illumination can be blocked, never the remaining skylight.
    normal = normalize(normal);
    vec3 receiver = sun - normal * vec3(1. / (crop.zw * ${WIDTH_M}.), 1. / sunRange) * shadowNormalBias;
    vec2 q = receiver.xy * vec2(textureSize(tSun, 0)) - .5;
    // Match Three's PCFSoftShadowMap footprint and normal bias at the
    // boundary. Using the central texel creates a dark line across boots.
    if (any(lessThan(q, vec2(1.))) || any(greaterThan(q, vec2(textureSize(tSun, 0)) - 3.))) return 0.;
    float light = 0.;
    for (int i = 0; i < 16; i++) {
      ivec2 delta = ivec2(i % 4, i / 4) - 1;
      vec2 weight = min(vec2(1.), 2. - abs(vec2(delta) - fract(q)));
      float blocker = unpackRGBAToDepth(texelFetch(tSun, ivec2(q) + delta, 0));
      light += weight.x * weight.y * step(receiver.z + shadowBias, blocker) / 9.;
    }
    if (light == 0.) return 0.;
    // Feather the projected silhouette with a compact tent filter. Test
    // each receiver against depth rather than assuming a flat floor.
    vec2 p = st * vec2(textureSize(tActors, 0)) - .5;
    ivec2 center = ivec2(floor(p + .5));
    vec2 f = p - vec2(center);
    float sum = 0.;
    float total = 0.;
    for (int i = 0; i < 9; i++) {
      ivec2 offset = ivec2(i % 3, i / 3) - 1;
      vec2 w = max(vec2(0.), 1.5 - abs(vec2(offset) - f));
      float weight = w.x * w.y * w.x * w.y;
      vec4 tap = texelFetch(tActors, center + offset, 0);
      float behind = (sun.z - unpackRGBToDepth(tap.rgb)) * sunRange;
      sum += weight * tap.a * smoothstep(.022, .235, behind);
      total += weight;
    }
    return sum / total * smoothstep(.03, .52, normal.z) * light / (.37 + .63 * light);
  }`;

export class ActorShadows {
  private readonly scene = new Scene();
  private readonly slots = Array.from({ length: SHARED_CHAMPION_WAVE_ENEMY_COUNT }, () => new Caster(this.scene));
  private readonly target = new WebGLRenderTarget(SIZE, SIZE);
  private readonly previousColor = new Color();
  private readonly center = new Vector3();
  private warmupPending = false;
  readonly uniforms = {
    tActors: { value: this.target.texture },
    tSun: { value: null as Texture | null },
    clipToSun: { value: new Matrix4() },
    crop: { value: new Vector4() },
    sunRange: { value: 0 },
    shadowBias: { value: 0 },
    shadowNormalBias: { value: 0 },
  };

  constructor() {
    this.scene.matrixWorldAutoUpdate = false;
  }

  /** Submit the actual squad's skin/morph and rigid programs alongside the
   * world. The first enemy in range can arrive well after the countdown. */
  compileAsync(renderer: WebGLRenderer, world: Scene, camera: PerspectiveCamera) {
    if (!renderer.shadowMap.enabled) return;
    for (const root of world.children) {
      const actor = actors.get(root);
      if (!actor) continue;
      for (const slot of this.slots) slot.bind(actor);
      const previous = renderer.getRenderTarget();
      try {
        renderer.setRenderTarget(this.target);
        this.warmupPending = true;
        return renderer.compileAsync(this.scene, camera);
      } finally {
        renderer.setRenderTarget(previous);
      }
    }
    return;
  }

  render(renderer: WebGLRenderer, world: Scene, camera: PerspectiveCamera, depth: Texture): void {
    const u = this.uniforms;
    u.sunRange.value = 0;
    if (!renderer.shadowMap.enabled) return;
    let sun: DirectionalLight | undefined;
    for (const child of world.children) {
      if (child instanceof DirectionalLight && child.castShadow && child.visible) { sun = child; break; }
    }
    if (!sun?.shadow.map) return;
    const { matrix, map, camera: light } = sun.shadow;
    const crop = u.crop.value;
    this.center.setFromMatrixPosition(camera.matrixWorld).applyMatrix4(matrix);
    const x = (light.right - light.left) / WIDTH_M, y = (light.top - light.bottom) / WIDTH_M;
    crop.set(Math.round(this.center.x * x * SIZE) / (x * SIZE),
      Math.round(this.center.y * y * SIZE) / (y * SIZE), x, y);
    let count = 0;
    for (const root of world.children) {
      if (!root.visible) continue;
      const actor = actors.get(root);
      if (actor && this.slots[count]!.prepare(actor, camera, depth, crop, matrix)) {
        if (++count === this.slots.length) break;
      }
    }
    if (!count) {
      if (!this.warmupPending) return;
      // Prime geometry uploads and the driver pipeline during the existing
      // hidden boot frame. Never include this draw in the world composite.
      this.slots[0]!.configure(depth, crop, matrix, 0);
    }
    this.warmupPending = false;
    for (let i = Math.max(1, count); i < this.slots.length; i++) {
      this.slots[i]!.body.visible = this.slots[i]!.rifle.visible = false;
    }
    u.tSun.value = map.texture;
    u.shadowBias.value = sun.shadow.bias;
    u.shadowNormalBias.value = sun.shadow.normalBias;
    u.clipToSun.value.multiplyMatrices(matrix, camera.matrixWorld).multiply(camera.projectionMatrixInverse);
    const previous = renderer.getRenderTarget();
    const alpha = renderer.getClearAlpha();
    renderer.getClearColor(this.previousColor);
    const autoClear = renderer.autoClear;
    try {
      renderer.setRenderTarget(this.target);
      renderer.setClearColor(0, 0);
      renderer.autoClear = true;
      renderer.render(this.scene, camera);
      if (count) u.sunRange.value = light.far - light.near;
    } finally {
      renderer.autoClear = autoClear;
      renderer.setClearColor(this.previousColor, alpha);
      renderer.setRenderTarget(previous);
    }
  }

  dispose(): void {
    this.target.dispose();
    for (const slot of this.slots) {
      slot.material.dispose();
      slot.rifle.material.dispose();
    }
  }
}
