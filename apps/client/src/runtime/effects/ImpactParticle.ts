import {
  Color,
  DynamicDrawUsage,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  Mesh,
  NormalBlending,
  PlaneGeometry,
  ShaderMaterial,
  type Scene,
  UniformsLib,
  UniformsUtils,
  Vector2,
  Vector3,
} from "three";
import { DeterministicRng } from "../utils/Rng";

export type ImpactSurface = "default" | "metal" | "brass" | "wood" | "water" | "soft" | "glass" | "plaster" | "ceramic" | "foliage";

export type ImpactParticleKind = "dust" | "flash" | "chip";

// Dust puff (world impacts). Normal blending so the puff reads as dust against
// sunlit plaster instead of glowing like the old additive sprite.
export const POOL_SIZE = 36;
export const PARTICLE_LIFETIME_S = 0.6;
const DUST_PER_IMPACT = 3;
const DRIFT_SPEED_MPS = 1.2;
// Air drag on the dust drift so the longer-lived puff hangs near the wall
// (about 0.33 m total travel) instead of sliding 0.7 m out over 0.6 s.
const DUST_DRAG_PER_S = 3;
const START_SCALE = 0.095;
export const END_SCALE = 0.56;
export const START_OPACITY = 0.55;
const DUST_OPACITY_EXPONENT = 1.5;
// About 15% darker than the old texture stops (210,195,168 / 200,185,155).
const DUST_COLOR_HEX = 0xb3a68f;

// One-frame muzzle-side "tick" of the bullet striking: off-white dust flash,
// orange only when the collider is metal.
const FLASH_POOL_SIZE = 12;
export const FLASH_SIZE_M = 0.105;
export const FLASH_LIFETIME_S = 0.04;
export const FLASH_DUST_HEX = 0xf2ede4;
export const FLASH_METAL_HEX = 0xffd08a;
const FLASH_OPACITY = 0.9;

// Debris chips thrown off the surface.
export const CHIPS_PER_IMPACT = 4;
const CHIP_POOL_SIZE = 48;
export const CHIP_SIZE_M = 0.032;
export const CHIP_SPEED_MIN_MPS = 1.5;
export const CHIP_SPEED_MAX_MPS = 3;
export const CHIP_LIFETIME_S = 0.5;
export const CHIP_GRAVITY_MPS2 = 9.8;
const CHIP_COLOR_HEX = 0x4d4538;

const CAPACITY = POOL_SIZE + FLASH_POOL_SIZE + CHIP_POOL_SIZE;

type Particle = {
  kind: ImpactParticleKind;
  basin: { x: number; z: number; radius: number } | null;
  active: boolean;
  /** Spawned since the last update: skip one aging step so it renders at least once. */
  fresh: boolean;
  age: number;
  life: number;
  /** Monotonic spawn order, used to steal the oldest slot when a pool is full. */
  serial: number;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  drag: number;
  gravity: number;
  trailS: number;
  length: number;
  thickness: number;
  floorY: number;
  bounced: boolean;
  startScale: number;
  endScale: number;
  startOpacity: number;
  r: number;
  g: number;
  b: number;
  scale: number;
  opacity: number;
};

export type ImpactParticleSnapshot = Readonly<Pick<Particle,
  "kind" | "basin" | "age" | "life" | "x" | "y" | "z" | "vx" | "vy" | "vz" | "trailS" | "scale" | "opacity" | "r" | "g" | "b"
  | "length" | "thickness" | "bounced">>;

type Vec3Like = { x: number; y: number; z: number };

const _color = new Color();
const _side = new Vector3();
const _up = new Vector3();

/** Opacity of a dust particle at normalized age t in [0, 1]. */
export function dustOpacityAt(t: number): number {
  const remaining = Math.max(0, 1 - Math.min(1, Math.max(0, t)));
  return START_OPACITY * remaining ** DUST_OPACITY_EXPONENT;
}

const VERTEX_SHADER = /* glsl */ `
uniform float smallView;
attribute vec4 particleOffset;
attribute vec4 particleColor;
attribute vec4 particleTrail;
attribute vec4 particleShape;
varying vec3 vShard;
varying float vSolid;
varying vec2 vUv;
varying vec4 vColor;
varying float vTrail;
varying vec3 vBasin;
#include <fog_pars_vertex>
void main() {
  vUv = uv;
  vColor = particleColor;
  vTrail = particleTrail.w;
  vBasin = vec3(0.);
  vec4 mvCenter = modelViewMatrix * vec4(particleOffset.xyz, 1.0);
  // Thicken the smallest silhouettes gradually across a street. The flight
  // path, water footprint and near-field scale stay in world units.
  float farMix = smoothstep(4., 20., -mvCenter.z * smallView);
  float size = particleOffset.w;
  vSolid = particleShape.x;
  vShard = vec3(0.);
  if (vSolid > 0.) {
    // Fold the four quad corners into a tetrahedron. Its alternating high
    // and low vertices and two independent spin axes give true moving facets.
    float phase = particleShape.z;
    float age = particleShape.w;
    vec2 angles = vec2(phase, phase * 2.3) + age * vec2(17. + 2. * phase, 12. + phase);
    vec2 c = cos(angles), s = sin(angles);
    vec3 chip = vec3(position.x * vSolid, position.y, position.x * position.y * 2. * particleShape.y);
    chip.x += position.y * sin(phase) * .34;
    chip.y *= 1. + position.x * .8 * cos(phase);
    chip.yz = mat2(c.x, s.x, -s.x, c.x) * chip.yz;
    chip.xy = mat2(c.y, s.y, -s.y, c.y) * chip.xy;
    vShard = chip;
    mvCenter += modelViewMatrix * vec4(chip * size * (1. + farMix * (1.05 + .6 * smallView)), 0.);
  } else if (vTrail < 0.) {
    // The ring lies in the water plane. Its screen ellipse and occlusion
    // come from the same projection and depth test as the basin.
    vec2 offset = vec2(position.x, -position.y) * particleOffset.w;
    mvCenter += modelViewMatrix * vec4(offset.x, .002, offset.y, 0.);
    vBasin = vec3(particleOffset.xz + offset - particleTrail.xy, particleTrail.z);
  } else if (vTrail > 0.0) {
    // Stretch debris along its projected velocity, keeping the leading
    // edge at the simulated position. End-on fragments remain visible.
    vec2 motion = (modelViewMatrix * vec4(particleTrail.xyz, 0.0)).xy;
    float speed = length(motion);
    vec2 axis = speed > 0.0001 ? motion / speed : vec2(1., 0.);
    size *= 1. + farMix * (1.05 + .6 * smallView);
    mvCenter.xy += axis * (position.x * size + (position.x - .5) * speed * vTrail)
      + vec2(-axis.y, axis.x) * position.y * size;
  } else {
    float angle = particleShape.z + particleShape.w * 1.3;
    float c = cos(angle), s = sin(angle);
    mvCenter.xy += mat2(c, s, -s, c) * position.xy * size * (1. + farMix * (smallView + .05));
  }
  gl_Position = projectionMatrix * mvCenter;
  vec4 mvPosition = mvCenter;
  #include <fog_vertex>
}
`;

const FRAGMENT_SHADER = /* glsl */ `
varying vec3 vShard;
varying float vSolid;
varying vec2 vUv;
varying vec4 vColor;
varying float vTrail;
varying vec3 vBasin;
#include <fog_pars_fragment>
void main() {
  vec2 p = vUv * 2.0 - 1.0;
  float d = length(p);
  vec3 tint = vColor.rgb;
  float a;
  if (vSolid > 0.) {
    vec3 face = normalize(cross(dFdx(vShard), dFdy(vShard)));
    float light = dot(face, vec3(.46, .76, -.46));
    tint *= .72 + .58 * light;
    a = 1.;
  } else if (vTrail < 0.) {
    if (dot(vBasin.xy, vBasin.xy) > vBasin.z * vBasin.z) discard;
    // A bright broken crest follows a darker trough. The foam in the
    // centre disperses well before the outward wave reaches the lip.
    float t = -vTrail - 1.;
    float chop = sin(p.x * 21. + t * 5.) * cos(p.y * 17. - t * 4.);
    float r = d + .038 * chop;
    float crest = 1. - smoothstep(.018, .088, abs(r - .80));
    float trough = 1. - smoothstep(.025, .115, abs(r - .69));
    float wake = 1. - smoothstep(.015, .067, abs(r - .51));
    float foam = (1. - smoothstep(.18, .65, r)) * (1. - smoothstep(.05, .4, t));
    tint = mix(tint, vec3(.012, .12, .15), trough);
    a = max(.55 * trough, (.98 + .29 * chop) * max(max(crest, wake * .52), foam));
  } else if (vTrail > 0.) {
    a = (1. - smoothstep(.54, 1., d)) * (.44 + .56 * vUv.x);
  } else {
    float billow = sin(p.x * 8. + p.y * 3.) * cos(p.y * 7. - p.x * 2.);
    float grit = sin(p.x * 25. - p.y * 8.) * cos(p.y * 19. + p.x * 9.);
    float edge = d + .14 * billow + .07 * grit;
    a = (1. - smoothstep(.09, .98, edge)) * (1. - smoothstep(.8, 1., d));
    tint *= .8 + .28 * p.y + .18 * d + .2 * billow + .09 * grit;
  }
  a *= vColor.a;
  if (a < 0.004) discard;
  gl_FragColor = vec4(tint, min(a, 1.));
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  #include <fog_fragment>
}
`;

/**
 * Pooled world-impact particles: dust puffs, a one-frame impact flash and
 * debris chips. All share one four-vertex instanced mesh, so any number of simultaneous impacts costs a
 * single draw call (none at rest).
 */
export class ImpactParticle {
  private readonly particles: Particle[];
  private readonly rng: DeterministicRng;
  private readonly geometry: InstancedBufferGeometry;
  private readonly material: ShaderMaterial;
  private readonly mesh: Mesh<InstancedBufferGeometry, ShaderMaterial>;
  private readonly offsets: InstancedBufferAttribute;
  private readonly colors: InstancedBufferAttribute;
  private readonly trails: InstancedBufferAttribute;
  private readonly shapes: InstancedBufferAttribute;
  private serial = 0;
  private activeCount = 0;

  constructor(scene: Scene, seed = 1) {
    this.rng = new DeterministicRng(seed);
    this.particles = [];
    for (let i = 0; i < CAPACITY; i++) {
      const kind: ImpactParticleKind = i < POOL_SIZE ? "dust" : i < POOL_SIZE + FLASH_POOL_SIZE ? "flash" : "chip";
      this.particles.push({
        kind, basin: null, active: false, fresh: false, age: 0, life: 1, serial: 0,
        x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, drag: 0, gravity: 0, trailS: 0,
        length: 0, thickness: 0, floorY: -Infinity, bounced: false,
        startScale: 0, endScale: 0, startOpacity: 0, r: 1, g: 1, b: 1, scale: 0, opacity: 0,
      });
    }

    const quad = new PlaneGeometry(1, 1);
    this.geometry = new InstancedBufferGeometry();
    // For a flat sprite the last two triangles face away and are culled.
    // Folded along both diagonals these same indices close the solid chip.
    this.geometry.setIndex([0, 2, 1, 2, 3, 1, 0, 1, 3, 0, 3, 2]);
    this.geometry.setAttribute("position", quad.getAttribute("position"));
    this.geometry.setAttribute("uv", quad.getAttribute("uv"));
    this.offsets = new InstancedBufferAttribute(new Float32Array(CAPACITY * 4), 4);
    this.offsets.setUsage(DynamicDrawUsage);
    this.colors = new InstancedBufferAttribute(new Float32Array(CAPACITY * 4), 4);
    this.colors.setUsage(DynamicDrawUsage);
    this.geometry.setAttribute("particleOffset", this.offsets);
    this.geometry.setAttribute("particleColor", this.colors);
    this.trails = new InstancedBufferAttribute(new Float32Array(CAPACITY * 4), 4);
    this.trails.setUsage(DynamicDrawUsage);
    this.geometry.setAttribute("particleTrail", this.trails);
    this.shapes = new InstancedBufferAttribute(new Float32Array(CAPACITY * 4), 4);
    this.shapes.setUsage(DynamicDrawUsage);
    this.geometry.setAttribute("particleShape", this.shapes);
    this.geometry.instanceCount = 0;

    const smallView = { value: 1 };
    this.material = new ShaderMaterial({
      vertexShader: VERTEX_SHADER,
      fragmentShader: FRAGMENT_SHADER,
      transparent: true,
      blending: NormalBlending,
      depthWrite: false,
      // Scene fog (Game sets Fog 60-175 m); the old SpriteMaterial was fogged.
      fog: true,
      uniforms: { ...UniformsUtils.clone(UniformsLib.fog), smallView },
    });

    this.mesh = new Mesh(this.geometry, this.material);
    this.mesh.name = "ImpactParticles";
    // The reticle is sized in CSS pixels. Let the plume clear it on short
    // landscape displays without enlarging the mark or the water ripple.
    const viewport = new Vector2();
    this.mesh.onBeforeRender = renderer => {
      smallView.value = Math.min(1.65, Math.max(1, 720 / renderer.getSize(viewport).y));
    };
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
    this.mesh.renderOrder = 2;
    scene.add(this.mesh);
  }

  /** World surface impact: dust puff, impact flash and debris chips. */
  emit(
    position: Vec3Like, normal: Vec3Like, surface: ImpactSurface = "default", basin: Particle["basin"] = null,
    direction?: Vec3Like, floorY = -Infinity, color?: Color,
  ): void {
    const rng = this.rng;
    const water = surface === "water";
    const brass = surface === "brass";
    const metal = surface === "metal" || brass;
    const wood = surface === "wood";
    const soft = surface === "soft";
    const glass = surface === "glass";
    const plaster = surface === "plaster";
    const ceramic = surface === "ceramic";
    const foliage = surface === "foliage";
    // Retain the incoming component parallel to the face. At a shallow
    // angle the plume and ejecta sweep downstream instead of facing the eye.
    const dot = direction ? direction.x * normal.x + direction.y * normal.y + direction.z * normal.z : 0;
    const tx = (direction?.x ?? 0) - dot * normal.x;
    const ty = (direction?.y ?? 0) - dot * normal.y;
    const tz = (direction?.z ?? 0) - dot * normal.z;
    const dustCount = metal || glass || foliage ? 0 : wood || ceramic ? 2 : DUST_PER_IMPACT;
    for (let n = 0; n < dustCount; n++) {
      const p = this.claim("dust");
      if (water && basin && n === 0) {
        this.place(p, position, .57);
        p.basin = basin;
        p.startScale = .19;
        p.endScale = 1.34;
        p.startOpacity = 1;
        this.tint(p, 0xd7fffa);
        continue;
      }
      // Slight random offset to the drift direction around the surface normal.
      const jx = rng.range(-.72, .72);
      const jy = rng.range(-.32, .95);
      const jz = rng.range(-.72, .72);
      this.place(p, position, water ? .21 : wood || soft || ceramic ? .34 : PARTICLE_LIFETIME_S);
      const drift = water ? 0 : 1.05;
      p.vx = (normal.x + jx + tx * drift) * DRIFT_SPEED_MPS;
      p.vy = (normal.y + jy + ty * drift) * DRIFT_SPEED_MPS;
      p.vz = (normal.z + jz + tz * drift) * DRIFT_SPEED_MPS;
      if (soft && n > 0) {
        // A couple of tumbling threads float away with the lint.
        p.length = rng.range(5, 9);
        p.thickness = .45;
        p.startScale = p.endScale = .009;
        p.gravity = 4;
        p.drag = 2;
        p.startOpacity = .92;
        this.tint(p, n === 1 ? 0xffefd0 : 0x654534);
        continue;
      }
      p.drag = DUST_DRAG_PER_S;
      p.startScale = water ? .15 : START_SCALE * 2;
      p.endScale = water ? .32 : wood || soft || ceramic ? .4 : plaster ? .65 : END_SCALE;
      p.startOpacity = soft ? .45 : water ? .89 : START_OPACITY;
      this.tint(p, water ? 0xd9fff9 : wood ? 0xe1ab6c : plaster ? 0xede0c8 : ceramic ? 0xd6b69a : DUST_COLOR_HEX);
      if (!water && color) {
        // Bright powder, a mixed middle layer and a darker skirt read
        // against both sunlit walls and the shadowed interiors of stalls.
        const light = n === 0 ? 1.65 : n === 1 ? .36 : 1.14;
        this.mixColor(p, color, .32, light);
      }
    }

    if (!foliage) {
      const flash = this.claim("flash");
      this.place(flash, position, FLASH_LIFETIME_S);
      flash.startScale = flash.endScale = metal ? .14 : FLASH_SIZE_M;
      flash.startOpacity = soft ? .28 : FLASH_OPACITY;
      this.tint(flash, brass ? 0xffed9a : metal ? FLASH_METAL_HEX : FLASH_DUST_HEX);
    }

    const chipCount = water ? 15 : metal ? 7 : soft ? 0 : ceramic || glass ? 6 : CHIPS_PER_IMPACT;
    // Stratify the fan around the normal so even four fragments separate
    // from the crosshair. A fresh phase and cone angle break up repetition.
    _up.copy(normal);
    if (Math.abs(normal.y) < .95) _side.set(normal.z, 0, -normal.x);
    else _side.set(0, -normal.z, normal.y);
    _side.normalize();
    _up.cross(_side);
    const phase = rng.next() * 2 * Math.PI;
    for (let n = 0; n < chipCount; n++) {
      const chip = this.claim("chip");
      this.place(chip, position, CHIP_LIFETIME_S);
      const sweep = metal ? 2.3 : 1.5;
      const theta = phase + (n + rng.range(-.3, .3)) * Math.PI * 2 / chipCount;
      const lift = rng.range(.4, 1.22);
      const side = Math.cos(theta), up = Math.sin(theta);
      const dx = normal.x * lift + _side.x * side + _up.x * up + tx * sweep;
      const dy = normal.y * lift + _side.y * side + _up.y * up + ty * sweep + .16;
      const dz = normal.z * lift + _side.z * side + _up.z * up + tz * sweep;
      const length = Math.hypot(dx, dy, dz) || 1;
      const speed = CHIP_SPEED_MIN_MPS + (CHIP_SPEED_MAX_MPS - CHIP_SPEED_MIN_MPS) * rng.next();
      chip.vx = (dx / length) * speed;
      chip.vy = (dy / length) * speed;
      chip.vz = (dz / length) * speed;
      chip.gravity = CHIP_GRAVITY_MPS2;
      chip.startScale = chip.endScale = CHIP_SIZE_M;
      chip.startOpacity = 1;
      if (water) {
        const angle = (n + rng.next()) * Math.PI * 2 / chipCount;
        // Short, broad jets form a crown at the surface. Finer drops break
        // free above it and fall back along independent ballistic arcs.
        const crown = n % 2 === 0;
        const outward = crown ? rng.range(.76, 1.16) : rng.range(.35, 1.15);
        chip.vx = Math.cos(angle) * outward;
        chip.vz = Math.sin(angle) * outward;
        chip.vy = crown ? rng.range(1.45, 2.05) : rng.range(1.9, 2.95);
        chip.life = crown ? .16 : 2 * chip.vy / CHIP_GRAVITY_MPS2;
        chip.startScale = crown ? .064 : rng.range(.022, .042);
        chip.endScale = .009;
        chip.trailS = crown ? .078 : .019;
        this.tint(chip, n % 3 ? 0xe6fffc : 0x72d4dc);
      } else if (metal) {
        chip.life = rng.range(.11, .19);
        chip.vx *= 3.3;
        chip.vy *= 3.3;
        chip.vz *= 3.3;
        chip.drag = 5;
        chip.startScale = .027;
        chip.endScale = .011;
        chip.trailS = .032;
        this.tint(chip, brass ? (n % 2 ? 0xffc04b : 0xfff2b2) : n % 2 ? 0xff832c : 0xffdb81);
        chip.r *= 3.5;
        chip.g *= 2;
      } else if (foliage) {
        chip.drag = 3;
        chip.gravity = 5;
        chip.length = rng.range(1.6, 3);
        chip.thickness = .14;
        this.tint(chip, n % 2 ? 0x56652b : 0x9ca64e);
        if (color) this.mixColor(chip, color, .35, 1);
      } else {
        chip.floorY = floorY;
        chip.thickness = wood ? .48 : glass || plaster ? .19 : ceramic ? .32 : rng.range(.48, .96);
        chip.length = wood ? rng.range(3.3, 5.2) : rng.range(1.2, 2.1);
        if (wood) chip.startScale = chip.endScale = .019;
        else chip.endScale = rng.range(.022, .038);
        // A fine streak of wood fibres accompanies the solid splinters.
        if (wood && !n) {
          chip.length = 0;
          chip.trailS = .033;
          chip.life = .15;
        }
        const light = n % 2 === 0;
        if (wood) this.tint(chip, light ? 0xffcd85 : 0x874422);
        else if (glass) this.tint(chip, light ? 0xfaffff : 0x88cadc);
        else if (ceramic) this.tint(chip, light ? 0xfff3d2 : 0x97472a);
        else if (plaster) this.tint(chip, light ? 0xfff2d6 : 0x9a704e);
        else this.tint(chip, light ? 0xe7d0a7 : CHIP_COLOR_HEX);
        if (color && !glass && !wood) this.mixColor(chip, color, ceramic && !light ? .68 : .22, 1);
      }
    }
    this.writeBuffers();
  }

  update(dt: number): void {
    if (this.activeCount === 0) return;
    const step = Number.isFinite(dt) && dt > 0 ? dt : 0;
    for (const p of this.particles) {
      if (!p.active) continue;
      if (p.fresh) {
        // Spawned mid-frame by a shot: the frame's full dt predates it, and a
        // 0.04 s flash would otherwise vanish unseen at low frame rates.
        p.fresh = false;
        continue;
      }
      p.age += step;
      if (p.age >= p.life) {
        p.active = false;
        continue;
      }
      if (p.gravity) {
        p.y += p.gravity * step * step * .5;
        p.vy -= p.gravity * step;
      }
      if (p.drag) {
        const damping = Math.exp(-p.drag * step);
        p.vx *= damping;
        p.vy *= damping;
        p.vz *= damping;
      }
      p.x += p.vx * step;
      p.y += p.vy * step;
      p.z += p.vz * step;
      if (p.y < p.floorY && p.vy < 0) {
        // One lossy bounce on the sampled landing plane. No scene queries
        // per particle, and no persistent debris after the next contact.
        if (p.bounced) {
          p.active = false;
          continue;
        }
        p.y = p.floorY;
        p.bounced = true;
        p.vy *= -.34;
        p.vx *= .62;
        p.vz *= .62;
      }
      this.shade(p);
    }
    this.writeBuffers();
  }

  clear(): void {
    for (const p of this.particles) p.active = false;
    this.rng.reset();
    this.serial = 0;
    this.writeBuffers();
  }

  dispose(scene: Scene): void {
    scene.remove(this.mesh);
    this.geometry.dispose();
    this.material.dispose();
  }

  /** Live particles, for tests and debug overlays. */
  getActiveParticles(kind?: ImpactParticleKind): ImpactParticleSnapshot[] {
    return this.particles.filter((p) => p.active && (kind === undefined || p.kind === kind));
  }

  /** Instances submitted in the next frame (always one draw call). */
  getInstanceCount(): number {
    return this.mesh.visible ? this.geometry.instanceCount : 0;
  }

  private claim(kind: ImpactParticleKind): Particle {
    // Each kind has its own slot range.
    let oldest: Particle | null = null;
    for (let i = 0; i < CAPACITY; i++) {
      const p = this.particles[i]!;
      if (p.kind !== kind) continue;
      if (!p.active) return p;
      if (!oldest || p.serial < oldest.serial) oldest = p;
    }
    // Pool full: steal the oldest so a sustained spray always shows its newest hit.
    return oldest!;
  }

  private place(p: Particle, position: Vec3Like, life: number): void {
    p.active = true;
    p.fresh = true;
    p.age = 0;
    p.life = life;
    p.serial = ++this.serial;
    p.x = position.x;
    p.y = position.y;
    p.z = position.z;
    p.vx = p.vy = p.vz = 0;
    p.drag = 0;
    p.gravity = 0;
    p.trailS = 0;
    p.length = p.thickness = 0;
    p.floorY = -Infinity;
    p.bounced = false;
    p.basin = null;
  }

  private tint(p: Particle, hex: number): void {
    _color.setHex(hex);
    p.r = _color.r;
    p.g = _color.g;
    p.b = _color.b;
    this.shade(p);
  }

  private mixColor(p: Particle, color: Color, fraction: number, gain: number): void {
    p.r = (p.r + (color.r - p.r) * fraction) * gain;
    p.g = (p.g + (color.g - p.g) * fraction) * gain;
    p.b = (p.b + (color.b - p.b) * fraction) * gain;
  }

  private shade(p: Particle): void {
    const t = Math.min(1, p.age / p.life);
    const growth = p.basin || p.endScale <= p.startScale ? t : 1 - (1 - t) ** 4;
    p.scale = p.startScale + (p.endScale - p.startScale) * growth;
    if (p.kind === "flash") {
      p.opacity = p.startOpacity;
    } else if (p.kind === "chip") {
      // Solid until the last 30% of life, then fade out.
      p.opacity = p.startOpacity * Math.min(1, (1 - t) / 0.3);
    } else {
      p.opacity = p.startOpacity * (1 - t) ** DUST_OPACITY_EXPONENT;
    }
  }

  private writeBuffers(): void {
    const offsets = this.offsets.array as Float32Array;
    const colors = this.colors.array as Float32Array;
    let count = 0;
    for (const p of this.particles) {
      if (!p.active) continue;
      const o = count * 4;
      offsets[o] = p.x;
      offsets[o + 1] = p.y;
      offsets[o + 2] = p.z;
      offsets[o + 3] = p.scale;
      colors[o] = p.r;
      colors[o + 1] = p.g;
      colors[o + 2] = p.b;
      colors[o + 3] = p.opacity;
      // A negative trail tags a horizontal wave. Reuse its motion data
      // for the basin footprint without another attribute or draw.
      if (p.basin) this.trails.setXYZW(count, p.basin.x, p.basin.z, p.basin.radius, -1 - p.age / p.life);
      else this.trails.setXYZW(count, p.vx, p.vy, p.vz, Math.min(p.age, p.trailS));
      this.shapes.setXYZW(count, p.length, p.thickness, (p.serial * 2.4) % 6.283, p.age);
      count++;
    }
    this.activeCount = count;
    this.geometry.instanceCount = count;
    this.mesh.visible = count > 0;
    if (count > 0) {
      for (const attr of [this.offsets, this.colors, this.trails, this.shapes]) {
        attr.clearUpdateRanges();
        attr.addUpdateRange(0, count * 4);
        attr.needsUpdate = true;
      }
    }
  }
}
