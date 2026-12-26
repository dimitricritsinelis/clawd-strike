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
} from "three";
import { DeterministicRng } from "../utils/Rng";

export type ImpactSurface = "default" | "metal" | "wood" | "water" | "soft" | "glass";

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
const START_SCALE = 0.08;
export const END_SCALE = 0.5;
export const START_OPACITY = 0.55;
const DUST_OPACITY_EXPONENT = 1.5;
// About 15% darker than the old texture stops (210,195,168 / 200,185,155).
const DUST_COLOR_HEX = 0xb3a68f;

// One-frame muzzle-side "tick" of the bullet striking: off-white dust flash,
// orange only when the collider is metal.
const FLASH_POOL_SIZE = 12;
export const FLASH_SIZE_M = 0.06;
export const FLASH_LIFETIME_S = 0.04;
export const FLASH_DUST_HEX = 0xf2ede4;
export const FLASH_METAL_HEX = 0xffd08a;
const FLASH_OPACITY = 0.9;

// Debris chips thrown off the surface.
export const CHIPS_PER_IMPACT = 4;
const CHIP_POOL_SIZE = 48;
export const CHIP_SIZE_M = 0.012;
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
  "kind" | "basin" | "age" | "life" | "x" | "y" | "z" | "vx" | "vy" | "vz" | "trailS" | "scale" | "opacity" | "r" | "g" | "b">>;

type Vec3Like = { x: number; y: number; z: number };

const _color = new Color();

/** Opacity of a dust particle at normalized age t in [0, 1]. */
export function dustOpacityAt(t: number): number {
  const remaining = Math.max(0, 1 - Math.min(1, Math.max(0, t)));
  return START_OPACITY * remaining ** DUST_OPACITY_EXPONENT;
}

const VERTEX_SHADER = /* glsl */ `
attribute vec4 particleOffset;
attribute vec4 particleColor;
attribute vec4 particleTrail;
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
  if (vTrail < 0.) {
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
    mvCenter.xy += axis * (position.x * particleOffset.w + (position.x - .5) * speed * vTrail)
      + vec2(-axis.y, axis.x) * position.y * particleOffset.w;
  } else {
    mvCenter.xy += position.xy * particleOffset.w;
  }
  gl_Position = projectionMatrix * mvCenter;
  vec4 mvPosition = mvCenter;
  #include <fog_vertex>
}
`;

const FRAGMENT_SHADER = /* glsl */ `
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
  if (vTrail < 0.) {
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
    float edge = d + .10 * sin(p.x * 8. + p.y * 3.) * cos(p.y * 7. - p.x * 2.);
    a = .94 * (1. - smoothstep(.07, 1., edge));
    tint *= .69 + .31 * p.y + .32 * d;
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
 * debris chips. Every particle lives in one instanced
 * camera-facing quad mesh, so any number of simultaneous impacts costs a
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
        startScale: 0, endScale: 0, startOpacity: 0, r: 1, g: 1, b: 1, scale: 0, opacity: 0,
      });
    }

    const quad = new PlaneGeometry(1, 1);
    this.geometry = new InstancedBufferGeometry();
    this.geometry.index = quad.index;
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
    this.geometry.instanceCount = 0;

    this.material = new ShaderMaterial({
      vertexShader: VERTEX_SHADER,
      fragmentShader: FRAGMENT_SHADER,
      transparent: true,
      blending: NormalBlending,
      depthWrite: false,
      // Scene fog (Game sets Fog 60-175 m); the old SpriteMaterial was fogged.
      fog: true,
      uniforms: UniformsUtils.clone(UniformsLib.fog),
    });

    this.mesh = new Mesh(this.geometry, this.material);
    this.mesh.name = "ImpactParticles";
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
    this.mesh.renderOrder = 2;
    scene.add(this.mesh);
  }

  /** World surface impact: dust puff, impact flash and debris chips. */
  emit(position: Vec3Like, normal: Vec3Like, surface: ImpactSurface = "default", basin: Particle["basin"] = null): void {
    const rng = this.rng;
    const water = surface === "water";
    const metal = surface === "metal";
    const wood = surface === "wood";
    const soft = surface === "soft";
    const glass = surface === "glass";
    const dustCount = metal || glass ? 0 : wood || soft ? 2 : DUST_PER_IMPACT;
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
      const jx = (rng.next() - 0.5) * .86;
      const jy = rng.range(-.21, .53);
      const jz = (rng.next() - 0.5) * .86;
      this.place(p, position, water ? .21 : wood || soft ? .34 : PARTICLE_LIFETIME_S);
      p.vx = (normal.x + jx) * DRIFT_SPEED_MPS;
      p.vy = (normal.y + jy) * DRIFT_SPEED_MPS;
      p.vz = (normal.z + jz) * DRIFT_SPEED_MPS;
      p.drag = DUST_DRAG_PER_S;
      p.startScale = water ? .15 : START_SCALE * 2;
      p.endScale = water ? .32 : wood || soft ? .4 : END_SCALE;
      p.startOpacity = soft ? .25 : water ? .89 : START_OPACITY;
      this.tint(p, water ? 0xd9fff9 : wood ? 0xe1ab6c : DUST_COLOR_HEX);
    }

    const flash = this.claim("flash");
    this.place(flash, position, FLASH_LIFETIME_S);
    flash.startScale = flash.endScale = metal ? .12 : FLASH_SIZE_M;
    flash.startOpacity = soft ? .28 : FLASH_OPACITY;
    this.tint(flash, metal ? FLASH_METAL_HEX : FLASH_DUST_HEX);

    const chipCount = water ? 15 : metal ? 7 : soft ? 0 : CHIPS_PER_IMPACT;
    for (let n = 0; n < chipCount; n++) {
      const chip = this.claim("chip");
      this.place(chip, position, CHIP_LIFETIME_S);
      // Cone around the normal, wide enough that chips fan out visibly.
      const dx = normal.x + (rng.next() - 0.5) * 1.4;
      const dy = normal.y + (rng.next() - 0.5) * 1.4 + 0.35;
      const dz = normal.z + (rng.next() - 0.5) * 1.4;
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
        chip.life = rng.range(.085, .18);
        chip.vx *= 3.3;
        chip.vy *= 3.3;
        chip.vz *= 3.3;
        chip.drag = 5;
        chip.startScale = .022;
        chip.endScale = .008;
        chip.trailS = .024;
        this.tint(chip, n % 2 ? 0xff832c : 0xffdb81);
        chip.r *= 3.5;
        chip.g *= 2;
      } else {
        chip.trailS = wood ? .024 : .012;
        chip.endScale = wood ? .025 : .035;
        this.tint(chip, wood ? (n % 2 ? 0xa76437 : 0xf6bc72) : glass ? 0xb8ecff : n % 3 ? CHIP_COLOR_HEX : 0xe7d0a7);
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
      if (p.gravity) p.vy -= p.gravity * step;
      if (p.drag) {
        const damping = Math.exp(-p.drag * step);
        p.vx *= damping;
        p.vy *= damping;
        p.vz *= damping;
      }
      p.x += p.vx * step;
      p.y += p.vy * step;
      p.z += p.vz * step;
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

  /** Instanced quads submitted in the next frame (always one draw call). */
  getInstanceCount(): number {
    return this.mesh.visible ? this.geometry.instanceCount : 0;
  }

  private claim(kind: ImpactParticleKind): Particle {
    // Each kind has its own slot range.
    let oldest: Particle | null = null;
    for (let i = 0; i < CAPACITY; i++) {
      const p = this.particles[i]!;
      const slotKind = i < POOL_SIZE ? "dust" : i < POOL_SIZE + FLASH_POOL_SIZE ? "flash" : "chip";
      if (slotKind !== kind) continue;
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
    p.basin = null;
  }

  private tint(p: Particle, hex: number): void {
    _color.setHex(hex);
    p.r = _color.r;
    p.g = _color.g;
    p.b = _color.b;
    this.shade(p);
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
      count++;
    }
    this.activeCount = count;
    this.geometry.instanceCount = count;
    this.mesh.visible = count > 0;
    if (count > 0) {
      this.offsets.clearUpdateRanges();
      this.offsets.addUpdateRange(0, count * 4);
      this.offsets.needsUpdate = true;
      this.colors.clearUpdateRanges();
      this.colors.addUpdateRange(0, count * 4);
      this.colors.needsUpdate = true;
      this.trails.clearUpdateRanges();
      this.trails.addUpdateRange(0, count * 4);
      this.trails.needsUpdate = true;
    }
  }
}
