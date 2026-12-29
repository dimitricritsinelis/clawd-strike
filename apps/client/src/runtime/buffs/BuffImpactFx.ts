import {
  CustomBlending, DynamicDrawUsage, InstancedBufferAttribute, InstancedBufferGeometry,
  Mesh, OneFactor, OneMinusSrcAlphaFactor, PlaneGeometry, ShaderMaterial, Vector3, type Scene,
} from "three";
import { BLAST_FRAGMENT, createBlastNoise } from "./BuffBlast";
import { DeterministicRng } from "../utils/Rng";

type Point = Readonly<{ x: number; y: number; z: number }>;
// Ten enemies can connect at most 45 pairs. Each link uses at most 32
// trunk segments, 4 eight-segment forks and 18 contact particles.
const CAPACITY = 4096;
const RETIRE_BATCH = 256;
const LIFETIME_S = 0.24;
const ARC_S = 0.32;
const BOLT = 0;
const SPARK = 1;
const FIREBALL = 2;
const CORONA = 3;
const ION = 4;
const GLINT = 5;
const WAVE = 6;
const DUST = 7;
const CHIP = 8;
const COPPER = 9;
const SEEK = 10;
const PIERCE = 12;
const LOCK = 13;
const GOLD = 14;
const BLAST_S = 0.29;
const EMBER = 15;

/** One depth-tested draw for all active arcs, hot cores and outward-flying sparks. */
export class BuffImpactFx {
  private readonly starts = new InstancedBufferAttribute(new Float32Array(CAPACITY * 4), 4).setUsage(DynamicDrawUsage);
  private readonly ends = new InstancedBufferAttribute(new Float32Array(CAPACITY * 4), 4).setUsage(DynamicDrawUsage);
  private readonly strokes = new InstancedBufferAttribute(new Float32Array(CAPACITY * 4), 4).setUsage(DynamicDrawUsage);
  private readonly mesh: Mesh<InstancedBufferGeometry, ShaderMaterial>;
  private readonly rng = new DeterministicRng(731);
  private readonly clock = { value: 0 };
  private readonly blastNoise = createBlastNoise();
  private readonly lastBlast = new Vector3();
  private lastBlastAt = -1;
  private readonly debrisClock = { value: 0 };
  private debrisExpiresAt = 0;
  private readonly trunk = Array.from({ length: 33 }, () => new Vector3());
  private readonly fork = Array.from({ length: 9 }, () => new Vector3());
  private readonly offset = new Vector3();
  private readonly reducedMotion = typeof window !== "undefined" ? window.matchMedia("(prefers-reduced-motion: reduce)") : null;
  private readonly contacts: Point[] = [];
  private readonly next = new Vector3();
  private cursor = 0;
  private expiresAt = 0;
  private pendingRetirement: { count: number; effects: number; debris: number } | null = null;

  constructor(scene: Scene) {
    const quad = new PlaneGeometry();
    const geometry = new InstancedBufferGeometry();
    geometry.index = quad.index;
    geometry.setAttribute("position", quad.getAttribute("position"));
    geometry.setAttribute("uv", quad.getAttribute("uv"));
    geometry.setAttribute("iStart", this.starts);
    geometry.setAttribute("iEnd", this.ends);
    geometry.setAttribute("iStroke", this.strokes);
    geometry.instanceCount = 0;

    const material = new ShaderMaterial({
      transparent: true,
      depthWrite: false,
      // Premultiplied color lets opaque stone chips, absorbing dust and
      // additive sparks (zero coverage) share a single draw.
      blending: CustomBlending,
      blendSrc: OneFactor,
      blendDst: OneMinusSrcAlphaFactor,
      uniforms: { uBlastNoise: { value: this.blastNoise }, uTime: this.clock, uDebrisTime: this.debrisClock, uReduced: { value: false } },
      vertexShader: /* glsl */ `
        attribute vec4 iStart; // world position, birth time
        attribute vec4 iEnd;   // world position, effect kind
        attribute vec4 iStroke; // arc distances and widths, or the fireball's contact plane
        uniform float uTime, uDebrisTime;
        // For blasts iStroke.xyz carries the plane normal times its strength.
        // W is zero for an airborne burst or 1 + the height above contact.
        float blastContact(vec3 delta) {
          if (iStroke.w == 0.) return 1.;
          return dot(delta, mat3(viewMatrix) * normalize(iStroke.xyz)) + (iStroke.w - 1.);
        }
        uniform bool uReduced;
        varying float vAlong, vAge, vArcHalf;
        // Shared vertices move together on the return stroke. Keep contacts pinned.
        vec3 restrike(vec3 point, float along) {
          vec3 wave = sin(point.yzx * 19.1 + point.zxy * 7.7);
          return point + wave * (.081 * sin(3.14159 * along));
        }
        varying vec2 vUv;
        varying float vKind, vFade, vSeed;
        void main() {
          vKind = iEnd.w;
          bool arc = vKind == ${BOLT}.0;
          bool debris = vKind == ${EMBER}.0 || vKind == ${DUST}.0 || vKind == ${CHIP}.0 || vKind == ${SPARK}.0;
          vAge = (debris ? uDebrisTime : uTime) - iStart.w;
          float life = vKind >= ${WAVE}.0 ? ${BLAST_S} : ${LIFETIME_S};
          float t = clamp(vAge / (arc ? ${ARC_S} : life), 0.0, 1.0);
          vSeed = fract(dot(iEnd.xyz, vec3(4.1, 3.7, 5.3)));
          vAlong = mix(iStroke.x, iStroke.y, uv.x);
          vUv = uv * 2.0 - 1.0;
          vArcHalf = 0.;
          vFade = 1.0 - t;
          if (vAge < 0.0 || t >= 1.0) {
            gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
            return;
          }
          vec3 a = iStart.xyz;
          vec3 b = iEnd.xyz;
          if (arc && !uReduced) {
            float bend = smoothstep(.074, .108, vAge) - .36 * smoothstep(.145, .215, vAge);
            a = mix(a, restrike(a, iStroke.x), bend);
            b = mix(b, restrike(b, iStroke.y), bend);
          }
          if (vKind == ${EMBER}.0) {
            vec3 travel = b - a;
            float head = clamp(t * (.95 + .58 * vSeed), 0., 1.);
            float tail = max(0., head - .15);
            b = a + travel * (head * (2. - head));
            a += travel * (tail * (2. - tail));
            b.y -= .47 * head * head;
            a.y -= .47 * tail * tail;
            vFade = 1. - smoothstep(.36, .96, head);
          } else if (vKind == ${SPARK}.0 || vKind == ${ION}.0) {
            vec3 travel = b - a;
            a.y -= 0.28 * t * t;
            b = a + travel * (1.0 - 0.65 * vFade * vFade);
            a += travel * (1.0 - vFade * vFade);
          }
          vec4 start = modelViewMatrix * vec4(a, 1.0);
          vec4 end = modelViewMatrix * vec4(b, 1.0);
          vec4 p = mix(start, end, uv.x);
          bool gold = vKind == ${GOLD}.0;
          if (gold || (vKind >= ${COPPER}.0 && vKind <= ${SEEK}.0)) {
            float tail = gold ? smoothstep(.18, .34, t) : min(.96, t * 1.62);
            // Leave the full rail in place as it fades. Retracting the tail
            // in world space shrinks a long shot to a dot in a single frame.
            if (vKind == ${COPPER}.0) tail = 0.;
            p = mix(start, end, mix(tail, 1., uv.x));
            vec2 delta = start.xy * end.z - end.xy * start.z;
            vec2 side = vec2(-delta.y, delta.x) / max(length(delta), .00001);
            float width = gold ? .009 : (vKind == ${COPPER}.0 ? .016 : .005);
            p.xy += side * vUv.y * min(gold ? .21 : .085, -p.z * width);
            vFade *= smoothstep(.26, .6, -p.z) * (1. - smoothstep(.14, .61, t));
            if (gold) {
              // Interpolate across the beam in screen space. Otherwise the
              // near muzzle pulls the bright core off-center at the far end.
              vUv.y *= -p.z;
              vFade *= 1. - smoothstep(.08, .32, t);
            }
          } else if (vKind == ${PIERCE}.0 || vKind == ${LOCK}.0) {
            p.xyz *= 1. - min(.34, .24 / max(.01, -p.z));
            float size = vKind == ${LOCK}.0 ? .035 * (1. - .62*t) : .025 + .074*(1. - vFade*vFade);
            p.xy += vUv * min(.66, -p.z * size);
          } else if (vKind == ${GLINT}.0) {
            // The head point lies inside the skull. Bias toward the eye
            // along its sightline to preserve the exact projected center.
            p.xyz *= 1.0 - min(0.4, 0.24 / max(-p.z, 0.01));
            p.xy += vUv * clamp(-p.z * 0.079, 0.24, 0.84) * (0.55 + 0.45 * vFade);
            vFade *= uReduced ? 0.5 : 1.0;
          } else if (vKind == ${WAVE}.0) {
            p = start;
            float radius = min(.5 + (1. - pow(vFade, 2.6)) * 2.8, max(0., -p.z) * .42);
            if (dot(b, b) > .5) {
              vec3 axis = abs(b.y) < .92 ? vec3(0,1,0) : vec3(1,0,0);
              vec3 tangent = normalize(cross(axis, b));
              vec3 plane = tangent * vUv.x + cross(b, tangent) * vUv.y;
              p += modelViewMatrix * vec4(plane * radius + b * .025, 0.);
            } else {
              p.xyz *= 1. - min(.2, .26 / max(-p.z, .01));
              p.xy += vUv * radius * .58;
              vFade *= .35;
            }
            vSeed = fract(dot(a, vec3(7.03, 3.37, 9.44)) + iStart.w * 3.7);
            vFade *= length(iStroke.xyz);
          } else if (vKind == ${DUST}.0 || vKind == ${CHIP}.0) {
            bool dust = vKind == ${DUST}.0;
            float shift = dust ? .16 * fract(vSeed * 19.3) : .045 * vSeed;
            float u = clamp((t - shift) / (1. - shift), 0., 1.);
            float blow = 1. - pow(1. - u, 3.1);
            p = mix(start, end, dust ? blow : u * (1.24 - .24 * u));
            p.xyz += viewMatrix[1].xyz * (dust ? .26 * u * u : -.46 * u * u);
            float angle = vSeed * 6.28 + u * (dust ? 1. : 10.);
            vec2 sprite = mat2(cos(angle), sin(angle), -sin(angle), cos(angle)) * vUv;
            float radius = min(max(0., -p.z) * .118, (.12 + .5 * blow + .16 * u) * (.65 + .47 * vSeed));
            p.xy += sprite * (dust ? radius : .022 + .046 * vSeed);
            if (dust) {
              vAlong = blastContact(p.xyz - start.xyz);
              vFade = smoothstep(0., .16, u) * (1. - smoothstep(.43, 1., u)) * length(iStroke.xyz);
            }
          } else if (vKind == ${CORONA}.0) {
            p.xy += vUv * min(.50 + .24*t, max(0., -p.z*.13));
            p.z += .32;
            vFade *= .75 + .25 * vFade;
          } else if (vKind == ${FIREBALL}.0) {
            // The center remains on the hit ray as each lobe grows, even
            // near the edge of the screen or at point-blank range.
            p.xyz *= 1. - min(.2, .3 / max(-p.z, .01));
            float depth = max(0., -p.z);
            float radius = min(depth * .185, clamp(depth * .037, 1.29, 1.8));
            float power = length(iStroke.xyz);
            float scale = .64 + .36 * power + .17 * smoothstep(.72, 1., power);
            float growth = uReduced ? .53 : (1. - .68 * pow(vFade, 6.)) * scale;
            p.xy += vUv * radius * growth;
            vAlong = blastContact(p.xyz - start.xyz);
            vSeed = fract(vSeed + iStart.w * 3.71);
            vFade = uReduced ? .45 * vFade : power * min(1., vFade * 2.38);
          } else {
            // Expand each world segment perpendicular to its projected direction.
            vec2 delta = start.xy * end.z - end.xy * start.z;
            vec2 side = vec2(-delta.y, delta.x) / max(length(delta), 0.00001);
            if (arc) {
              // Rounded, overlapping ends keep hard bends continuous. Work in
              // projected radii so the hot channel stays narrow at arm's length.
              float width = mix(iStroke.z, iStroke.w, uv.x);
              float radius = clamp(-p.z * .021, .025, .28) * width;
              float span = length(delta) / max(.01, -start.z - end.z);
              vArcHalf = span / max(.0001, radius);
              vSeed = width;
              p.xy += radius * (side * vUv.y + vec2(side.y, -side.x) * vUv.x * .58);
              vUv.x *= vArcHalf + .58;
              vFade *= smoothstep(.2, 1.2, -p.z);
            } else {
              float radius = vKind == ${ION}.0 ? 0.023 : 0.066;
              if (vKind == ${EMBER}.0) radius = clamp(-p.z * .0035, .021, .061) * (.45 + uv.x * .79);
              p.xy += side * vUv.y * radius * (0.6 + 0.4 * vFade);
            }
          }
          if ((vKind >= ${GLINT}.0 && vKind < ${COPPER}.0) || vKind == ${FIREBALL}.0 || vKind == ${EMBER}.0 || vKind == ${SPARK}.0) {
            vFade *= smoothstep(0.22, 1.42, -p.z);
          }
          gl_Position = projectionMatrix * p;
        }
      `,
      fragmentShader: /* glsl */ `
        ${BLAST_FRAGMENT}
        varying vec2 vUv;
        varying float vKind, vFade, vSeed;
        varying float vAlong, vAge, vArcHalf;
        uniform bool uReduced;
        void main() {
          float d = abs(vUv.y);
          float coverage = 0.0;
          if (vKind == ${GOLD}.0) {
            d *= gl_FragCoord.w;
            vec3 strand = vec3(2.6, 1.35, .06) * exp(-4. * d) + vec3(1.5, .96, .4) * exp(-12. * d);
            gl_FragColor = vec4(strand, vFade);
          } else if (vKind >= ${COPPER}.0 && vKind <= ${SEEK}.0) {
            vec3 tint = vKind == ${COPPER}.0 ? vec3(5., .64, .018)
                      : vec3(.55, 2., .065);
            float tip = smoothstep(.6, .96, vUv.x);
            float line = exp(-4. * d) + 1.24 * exp(-17. * d);
            gl_FragColor = vec4(tint * line + vec3(1.8 * tip * exp(-7.*d)), vFade * (.72 + .28 * vUv.x));
          } else if (vKind == ${PIERCE}.0) {
            float r = length(vUv);
            float shock = exp(-32. * abs(r - .76));
            float streak = exp(-25.*d) * (1.-smoothstep(.0, .98, abs(vUv.x)));
            gl_FragColor = vec4(vec3(3.8,.55,.03) * (shock + streak) + vec3(3.2,1.6,.8) * exp(-7.*r), vFade*vFade);
          } else if (vKind == ${LOCK}.0) {
            // Four short glints draw in toward the confirmed lock, leaving
            // the eyes and the player's reticle clear.
            float r = length(vUv);
            float facets = exp(-13. * abs(abs(vUv.x) - d));
            gl_FragColor = vec4(vec3(.76, 3., .12) * facets, vFade * smoothstep(.38,.52,r) * (1.-smoothstep(.62,.94,r)));
          } else if (vKind == ${BOLT}.0) {
            // The white leader crosses first. A shorter, cooler return stroke
            // follows the same junctions, with weaker branches fading sooner.
            float dist = length(vec2(max(0., abs(vUv.x) - vArcHalf), vUv.y));
            float primary = smoothstep(.44, .93, vSeed);
            float age = vAge - .042 * vAlong;
            float leader = smoothstep(-.021, .004, age);
            float echo = exp(-abs(age - .115) * 33.);
            float charge = uReduced ? .85 : leader * (.40 + .69 * exp(-max(0., age)*29.) + .97*echo);
            float heat = min(1.42, charge * (.97 + .42 * primary));
            float core = 1. - smoothstep(.022, .116, dist);
            float corona = exp(-5.9 * dist * dist);
            float alpha = min(1., heat * 1.4) * vFade * (1. + .65 * (1. - vFade) * primary);
            // Fine channels extinguish first as the targets fall away.
            float endTime = mix(.215, .32, smoothstep(.6, 1., vSeed));
            if (!uReduced) alpha *= 1. - smoothstep(.14, endTime, vAge);
            vec3 plasma = vec3(.044, .024, .52) * corona
                        + vec3(.01, .64, 1.8) * exp(-7.4 * dist)
                        + vec3(2.6, 3.4, 4.6) * core;
            // The outer indigo absorbs a little of the sunlit wall beneath it.
            coverage = .69 * corona;
            gl_FragColor = vec4(plasma * heat, alpha);
          } else if (vKind == ${CORONA}.0) {
            float r = length(vUv);
            float contact = 1.4 * exp(-14. * r) + 1.7 * exp(-39. * d - 4. * abs(vUv.x))
                          + .34 * exp(-32. * abs(vUv.x) - 4. * d);
            vec3 hot = vec3(.04,.12,.8) * exp(-7. * r*r) + vec3(.72,1.86,3.5) * contact;
            gl_FragColor = vec4(hot, vFade);
          } else if (vKind == ${GLINT}.0) {
            float r = length(vUv);
            float flare = exp(-32.0 * d) + exp(-38.0 * abs(vUv.x)) * max(0.0, 0.75 - r);
            vec3 lime = vec3(1.2, 3.6, .065) * (flare + exp(-5.0 * r));
            gl_FragColor = vec4(lime + vec3(2.6) * exp(-15.0 * r), vFade * max(0.0, 1.0 - r));
          } else if (vKind == ${FIREBALL}.0) {
            float age = uReduced ? 0. : vAge / ${LIFETIME_S};
            gl_FragColor = ignition(vUv, age, vSeed, vAlong);
            gl_FragColor.a *= vFade;
            coverage = .97;
          } else if (vKind == ${WAVE}.0) {
            vec4 sand = sandFront(vUv, vAge / ${BLAST_S}, vSeed);
            gl_FragColor = vec4(sand.rgb, vFade);
            coverage = sand.a;
          } else if (vKind == ${DUST}.0) {
            gl_FragColor = blastDust(vUv, vAge, vSeed, vAlong);
            gl_FragColor.a *= vFade;
            coverage = .98;
          } else if (vKind == ${CHIP}.0) {
            vec2 q = vUv;
            float edge = max(max(abs(q.x * .81 + q.y * .39), abs(q.y * 1.69 - .14 * q.x)), abs(q.x * .74 - q.y * 1.13 + .17));
            float facet = smoothstep(.12, .21, q.y + .31 * q.x);
            vec3 stone = mix(vec3(.049, .028, .018), vec3(.58, .34, .14), facet);
            float spark = (1. - smoothstep(.04, .187, vAge)) * smoothstep(.39, .76, vSeed);
            gl_FragColor = vec4(stone + spark * vec3(4.3, .85, .028), (1. - smoothstep(.62, .8, edge)) * min(1., vFade * 2.8));
            coverage = .99;
          } else if (vKind == ${EMBER}.0) {
            float filament = exp(-4.1 * d) * (.10 + .9 * smoothstep(-1., .75, vUv.x));
            float tip = 1. - smoothstep(.06, .57, length(vec2((vUv.x - .68) * 2.1, vUv.y)));
            gl_FragColor = vec4(vec3(6.2, 1.03, .009) * filament + vec3(4.5, 2.42, .46) * tip, vFade);
          } else {
            d = length(vec2(vUv.x, vUv.y * (1.6 - vUv.x)));
            float halo = max(0.0, 1.0 - d);
            float core = 1.0 - smoothstep(0.0, 0.25, d);
            vec3 tint = vKind == ${ION}.0 ? vec3(0.15, 1.2, 3.0) : vec3(4.5, 0.86, 0.045);
            gl_FragColor = vec4(tint * halo * halo + core * 1.6, vFade);
          }
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
          gl_FragColor.rgb *= gl_FragColor.a;
          gl_FragColor.a *= coverage;
        }
      `,
    });
    this.mesh = new Mesh(geometry, material);
    this.mesh.name = "BuffImpactFx";
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
    this.mesh.raycast = () => {}; // Do not obstruct agent perception.
    scene.add(this.mesh);
  }

  /** Draw one already expired instance during the hidden launch frame.
   * Linking the shader alone leaves the first hit to allocate all three buffers. */
  warmup(): () => void {
    this.clock.value = ARC_S + 1;
    this.mesh.geometry.instanceCount = 1;
    this.mesh.visible = true;
    return () => this.clear();
  }

  /** Midpoint displacement gives a large bend with progressively finer kinks. */
  private discharge(path: Vector3[], steps: number, amplitude: number, start: number, end: number, width: number, lift = 0): void {
    for (let stride = steps; stride >= 2; stride /= 2) {
      for (let i = 0; i < steps; i += stride) {
        const point = path[i + stride / 2]!;
        point.lerpVectors(path[i]!, path[i + stride]!, .5);
        point.x += amplitude * this.rng.range(-1, 1);
        point.y += amplitude * this.rng.range(-1, 1);
        point.z += amplitude * this.rng.range(-1, 1);
      }
      amplitude *= steps === 32 ? .71 : .62;
    }
    // Bend across the open space between targets. Unlike a fixed arch,
    // the first split and peak move with the geometry of each discharge.
    if (lift) {
      for (let i = 1; i < steps; i++) {
        const u = i / steps;
        path[i]!.y += 4 * u * (1 - u) * lift * (1 + .28 * Math.sin(12 * u + lift * 4));
      }
    }
    const taper = path === this.trunk ? .18 : .85;
    for (let i = 0; i < steps; i++) {
      const u = i / steps;
      const v = (i + 1) / steps;
      this.strokes.setXYZW(this.cursor, start + (end - start) * u, start + (end - start) * v,
        width * (1 - taper * u), width * (1 - taper * v));
      this.emit(path[i]!, path[i + 1]!, BOLT);
    }
  }

  /** A heavy stroke and a fainter return across the visible side of the
   * body. Keep both paths pinned to the shoulders and boots. */
  shock(chest: Point, viewer: Point, crowded = false): void {
    const first = this.cursor;
    const facing = this.offset.set(viewer.x - chest.x, 0, viewer.z - chest.z).normalize();
    const reduced = this.reducedMotion?.matches ?? false;
    const main = this.rng.next() < .5 ? 1 : -1;
    const path = this.trunk;
    for (const side of [-1, 1]) {
      const x = facing.z * side, z = -facing.x * side;
      const heavy = side === main;
      const width = (heavy ? 1.02 : .63) * (crowded ? .79 : 1);
      const reach = this.rng.range(.37, .55);
      const foot = heavy ? -.16 : .31;
      const start = path[0]!, end = path[8]!;
      const center = this.next.copy(chest).addScaledVector(facing, .36);
      start.set(center.x + .17 * x, center.y + .64, center.z + .17 * z);
      end.set(center.x + reach * x, center.y + (heavy ? .18 : -.04), center.z + reach * z);
      this.discharge(path, 8, .215, 0, .4, width);
      start.copy(end);
      end.set(center.x + foot * x, center.y - .94, center.z + foot * z);
      this.discharge(path, 8, .245, .4, 1, width * .92);
    }
    if (!reduced) {
      if (!crowded) {
        // Reuse the real vertices of the two channels, including their
        // propagation distance, so the forks never separate on the return.
        for (const segment of [4, 10, 20, 27]) {
          const index = (first + segment) % CAPACITY;
          const side = segment < 16 ? -1 : 1;
          const along = this.strokes.getX(index);
          const root = this.fork[0]!.fromBufferAttribute(this.starts, index);
          this.fork[4]!.set(root.x + facing.z * side * .27, root.y + (along < .4 ? .29 : -.33),
            root.z - facing.x * side * .27);
          this.discharge(this.fork, 4, .113, along, along + .16, .51);
        }
      }
      this.contact(chest);
    }
    this.publish(first, true);
  }

  lightning(from: Point, to: Point, order = 0, crowded = false): void {
    const first = this.cursor;
    const reduced = this.reducedMotion?.matches ?? false;
    const length = this.trunk[0]!.copy(from).distanceTo(to);
    const steps = length < 2.5 ? 16 : 32;
    this.trunk[steps]!.copy(to);
    const lift = Math.min(.82, .17 + length * .143) * this.rng.range(.57, 1.1);
    const primary = order === 0;
    this.discharge(this.trunk, steps, Math.min(1.04, length * .15), 0, 1,
      primary ? 1.13 : .94, lift);
    if (reduced) {
      this.publish(first, true);
      return;
    }

    // Preserve every true link. Spend fewer offshoots on overlapping chains
    // and explosions, especially at the contact hidden by the blast.
    const forks = crowded ? (primary ? 2 : 1) : 4;
    for (let i = 1; i <= forks; i++) {
      const u = (i + this.rng.range(-.32, .32)) / (forks + 1);
      const index = Math.floor(steps * u);
      const point = this.trunk[index]!;
      const reach = Math.min(length * .44, 1.72) * this.rng.range(.55, 1) * (crowded ? .73 : 1);
      this.offset.set(this.rng.range(-.75, .75), (i % 2 ? -1 : 1) * this.rng.range(.39, .86),
        this.rng.range(-.75, .75));
      this.fork[0]!.copy(point);
      const tip = this.fork[8]!.lerpVectors(point, to, i % 2 ? .13 : .19).addScaledVector(this.offset, reach);
      tip.y = Math.max(tip.y, Math.min(from.y, to.y) - .82);
      const along = index / steps;
      this.discharge(this.fork, 8, reach * .24, along, along + .2 * (1 - along), .59);
    }
    this.contact(from);
    this.contact(to);
    // Only the discharge is staggered. Damage already resolved in this tick.
    const delay = Math.min(order, 3) * .032;
    if (delay > 0) {
      for (let i = first; i !== this.cursor; i = (i + 1) % CAPACITY) {
        this.starts.setW(i, this.clock.value + delay);
      }
      this.expiresAt = Math.max(this.expiresAt, this.clock.value + delay + ARC_S);
    }
    this.publish(first, true);
  }

  private contact(point: Point): void {
    // A direct shock and several bounces can share the same contact flash.
    if (this.contacts.some(p => p.x === point.x && p.y === point.y && p.z === point.z)) return;
    this.contacts.push(point);
    this.emit(point, point, CORONA);
    for (let i = 0; i < 8; i++) {
      const angle = i * 2.4;
      this.next.set(Math.cos(angle), this.rng.range(-1, 1), Math.sin(angle))
        .multiplyScalar(this.rng.range(.42, .98)).add(point);
      this.emit(point, this.next, ION);
    }
  }

  aimGlint(point: Point): void {
    const first = this.cursor;
    this.emit(point, point, GLINT);
    this.publish(first);
  }

  lock(point: Point): void {
    if (this.reducedMotion?.matches) return;
    const first = this.cursor;
    this.emit(point, point, LOCK);
    this.publish(first);
  }

  tracer(from: Point, to: Point, type: "aimbot" | "unlimited_ammo"): void {
    if (this.reducedMotion?.matches) return;
    const first = this.cursor;
    this.emit(from, to, type === "unlimited_ammo" ? GOLD : SEEK);
    this.publish(first);
  }

  rail(from: Point, contacts: readonly Point[], end: Point): void {
    if (this.reducedMotion?.matches) return;
    const first = this.cursor;
    for (const to of contacts) {
      this.emit(from, to, COPPER);
      from = to;
      this.emit(to, to, PIERCE);
      for (let i = 0; i < 7; i++) {
        const angle = i * 2.4;
        this.next.set(Math.cos(angle), Math.sin(angle), Math.sin(angle*2.))
          .multiplyScalar(this.rng.range(.22, .54)).add(to);
        this.emit(to, this.next, SPARK);
      }
    }
    this.emit(from, end, COPPER);
    this.publish(first);
  }

  explosion(point: Point, surfaceNormal?: Point, blastHeight?: number, crowded = false): void {
    const first = this.cursor;
    const normal = this.offset.set(0, 0, 0);
    if (surfaceNormal) normal.copy(surfaceNormal).normalize();
    // A low hit casts light on the paving underneath the raider. The hot
    // core stays on the bullet contact, even on raised walkways.
    const low = !surfaceNormal && blastHeight !== undefined && blastHeight < .52;
    const height = low ? blastHeight : 0;
    if (low) normal.set(0, 1, 0);
    const plane = normal.lengthSq() > .5;
    const contact = (power: number) => this.strokes.setXYZW(this.cursor,
      plane ? normal.x * power : power, normal.y * power, normal.z * power, plane ? 1 + height : 0);
    if (this.reducedMotion?.matches) {
      contact(1);
      this.emit(point, point, FIREBALL);
      this.publish(first, true);
      return;
    }
    // Repeated rounds at the same spot need just one full plume. Keep
    // the first hit at a new target as distinct as the first shot fired.
    const repeat = this.clock.value - this.lastBlastAt < .14 && this.lastBlast.distanceToSquared(point) < 2.25;
    this.lastBlast.copy(point);
    this.lastBlastAt = this.clock.value;
    const power = (repeat ? .56 : 1) * (crowded ? .72 : 1);
    contact(power);
    const foot = height > 0 ? this.next.copy(point).addScaledVector(normal, -height) : point;
    this.emit(foot, normal, WAVE);
    const phase = this.rng.range(0, Math.PI * 2);
    // Reflect the outgoing directions into the exposed hemisphere. Spread
    // every group separately so even the small debris covers the full arc.
    const scatter = (kind: number, count: number, min: number, max: number) => {
      for (let i = 0; i < count; i++) {
        const angle = phase + i * 2.4 + kind;
        const y = (2 * i + 1) / count - 1;
        const radius = Math.sqrt(1 - y * y);
        const dir = this.next.set(radius * Math.cos(angle), y, radius * Math.sin(angle));
        if (dir.dot(normal) < 0) dir.reflect(normal);
        if (kind === DUST) {
          if (i % 3 !== 0) dir.addScaledVector(normal, -.835 * dir.dot(normal)).normalize();
          contact(power);
        }
        dir.multiplyScalar(this.rng.range(min, max)).add(point);
        this.emit(point, dir, kind);
      }
    };
    scatter(DUST, repeat ? 3 : crowded ? 5 : 9, .52, 1.53);
    contact(power);
    this.emit(point, point, FIREBALL);
    scatter(CHIP, repeat || crowded ? 4 : 9, .67, 1.70);
    scatter(EMBER, repeat || crowded ? 9 : 18, 1.32, 2.76);
    this.publish(first, true);
  }

  // Upload the emitted range once per burst. A glint changes 32 bytes
  // instead of rewriting 128 KiB of pooled endpoints.
  private publish(first: number, strokes = false): void {
    if (this.cursor < first) this.pendingRetirement = null; // Ring wrapped over the old prefix.
    this.mesh.material.uniforms.uReduced!.value = this.reducedMotion?.matches ?? false;
    for (const attribute of strokes ? [this.starts, this.ends, this.strokes] : [this.starts, this.ends]) {
      if (this.cursor < first) {
        attribute.addUpdateRange(first * 4, (CAPACITY - first) * 4);
        if (this.cursor) attribute.addUpdateRange(0, this.cursor * 4);
      } else {
        attribute.addUpdateRange(first * 4, (this.cursor - first) * 4);
      }
      attribute.needsUpdate = true;
    }
  }

  private emit(a: Point, b: Point, kind: number): void {
    const debris = kind === EMBER || kind === DUST || kind === CHIP || kind === SPARK;
    this.starts.setXYZW(this.cursor, a.x, a.y, a.z, debris ? this.debrisClock.value : this.clock.value);
    this.ends.setXYZW(this.cursor, b.x, b.y, b.z, kind);
    this.cursor = (this.cursor + 1) % CAPACITY;
    this.mesh.geometry.instanceCount = Math.min(CAPACITY, this.mesh.geometry.instanceCount + 1);
    const life = kind === BOLT ? ARC_S : kind >= WAVE ? BLAST_S : LIFETIME_S;
    if (debris) this.debrisExpiresAt = Math.max(this.debrisExpiresAt, this.debrisClock.value + life);
    else this.expiresAt = Math.max(this.expiresAt, this.clock.value + life);
    this.mesh.visible = true;
  }

  update(dt: number, debrisDt = dt): void {
    if (!this.mesh.visible || dt <= 0) return;
    this.contacts.length = 0;
    this.clock.value += dt;
    this.debrisClock.value += debrisDt;
    if (this.clock.value >= this.expiresAt && this.debrisClock.value >= this.debrisExpiresAt) return this.clear();

    // Sustained fire can outlast every particle without ever emptying the
    // pool. Retire a whole prefix once both its clocks have elapsed. This
    // keeps the draw compact without scanning or moving particles each tick.
    const { geometry } = this.mesh;
    const batch = this.pendingRetirement;
    if (batch && this.clock.value >= batch.effects && this.debrisClock.value >= batch.debris) {
      for (const attribute of [this.starts, this.ends, this.strokes]) {
        attribute.array.copyWithin(0, batch.count * 4, this.cursor * 4);
        attribute.clearUpdateRanges();
        attribute.addUpdateRange(0, (this.cursor - batch.count) * 4);
        attribute.needsUpdate = true;
      }
      this.cursor -= batch.count;
      geometry.instanceCount = this.cursor;
      this.pendingRetirement = null;
    }
    if (!this.pendingRetirement && geometry.instanceCount >= RETIRE_BATCH) {
      this.pendingRetirement = { count: this.cursor, effects: this.expiresAt, debris: this.debrisExpiresAt };
    }
  }

  clear(): void {
    this.mesh.visible = false;
    this.mesh.geometry.instanceCount = 0;
    this.pendingRetirement = null;
    this.contacts.length = 0;
    this.starts.clearUpdateRanges();
    this.ends.clearUpdateRanges();
    this.strokes.clearUpdateRanges();
    this.cursor = this.clock.value = this.expiresAt = 0;
    this.debrisClock.value = this.debrisExpiresAt = 0;
    this.lastBlastAt = -1;
  }

  dispose(): void {
    this.mesh.removeFromParent();
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
    this.blastNoise.dispose();
  }
}
