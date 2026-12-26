import {
  CustomBlending, DynamicDrawUsage, InstancedBufferAttribute, InstancedBufferGeometry,
  Mesh, OneFactor, OneMinusSrcAlphaFactor, PlaneGeometry, ShaderMaterial, Vector3, type Scene,
} from "three";
import { DeterministicRng } from "../utils/Rng";

type Point = Readonly<{ x: number; y: number; z: number }>;
// Ten enemies can connect at most 45 pairs. Each link uses at most 32
// trunk segments, 4 eight-segment forks and 18 contact particles.
const CAPACITY = 4096;
const LIFETIME_S = 0.24;
const ARC_S = 0.32;
const BOLT = 0;
const SPARK = 1;
const FLASH = 2;
const CORONA = 3;
const ION = 4;
const GLINT = 5;
const WAVE = 6;
const DUST = 7;
const CHIP = 8;
const BLAST_S = 0.29;

/** One depth-tested draw for all active arcs, hot cores and outward-flying sparks. */
export class BuffImpactFx {
  private readonly starts = new InstancedBufferAttribute(new Float32Array(CAPACITY * 4), 4).setUsage(DynamicDrawUsage);
  private readonly ends = new InstancedBufferAttribute(new Float32Array(CAPACITY * 4), 4).setUsage(DynamicDrawUsage);
  private readonly strokes = new InstancedBufferAttribute(new Float32Array(CAPACITY * 4), 4).setUsage(DynamicDrawUsage);
  private readonly mesh: Mesh<InstancedBufferGeometry, ShaderMaterial>;
  private readonly rng = new DeterministicRng(731);
  private readonly clock = { value: 0 };
  private readonly trunk = Array.from({ length: 33 }, () => new Vector3());
  private readonly fork = Array.from({ length: 9 }, () => new Vector3());
  private readonly offset = new Vector3();
  private readonly reducedMotion = typeof window !== "undefined" ? window.matchMedia("(prefers-reduced-motion: reduce)") : null;
  private readonly contacts: Point[] = [];
  private readonly next = new Vector3();
  private cursor = 0;
  private expiresAt = 0;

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
      uniforms: { uTime: this.clock, uReduced: { value: false } },
      vertexShader: /* glsl */ `
        attribute vec4 iStart; // world position, birth time
        attribute vec4 iEnd;   // world position, effect kind
        attribute vec4 iStroke; // distance along discharge, width at each end
        uniform float uTime;
        uniform bool uReduced;
        varying float vAlong, vAge;
        // Shared vertices move together on the return stroke. Keep contacts pinned.
        vec3 restrike(vec3 point, float along) {
          vec3 wave = sin(point.yzx * 19.1 + point.zxy * 7.7);
          return point + wave * (0.065 * sin(3.14159 * along));
        }
        varying vec2 vUv;
        varying float vKind, vFade, vSeed;
        void main() {
          vKind = iEnd.w;
          bool arc = vKind == ${BOLT}.0;
          vAge = uTime - iStart.w;
          float life = vKind >= ${WAVE}.0 ? ${BLAST_S} : ${LIFETIME_S};
          float t = clamp(vAge / (arc ? ${ARC_S} : life), 0.0, 1.0);
          vSeed = fract(dot(iEnd.xyz, vec3(4.1, 3.7, 5.3)));
          vAlong = mix(iStroke.x, iStroke.y, uv.x);
          vUv = uv * 2.0 - 1.0;
          vFade = 1.0 - t;
          if (t >= 1.0) {
            gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
            return;
          }
          vec3 a = iStart.xyz;
          vec3 b = iEnd.xyz;
          if (arc && !uReduced) {
            float bend = smoothstep(0.087, 0.119, vAge);
            a = mix(a, restrike(a, iStroke.x), bend);
            b = mix(b, restrike(b, iStroke.y), bend);
          }
          if (vKind == ${SPARK}.0 || vKind == ${ION}.0) {
            vec3 travel = b - a;
            a.y -= 0.28 * t * t;
            b = a + travel * (1.0 - 0.65 * vFade * vFade);
            a += travel * (1.0 - vFade * vFade);
          }
          vec4 start = modelViewMatrix * vec4(a, 1.0);
          vec4 end = modelViewMatrix * vec4(b, 1.0);
          vec4 p = mix(start, end, uv.x);
          if (vKind == ${GLINT}.0) {
            // The head point lies inside the skull. Bias toward the eye
            // along its sightline to preserve the exact projected center.
            p.xyz *= 1.0 - min(0.4, 0.24 / max(-p.z, 0.01));
            p.xy += vUv * clamp(-p.z * 0.079, 0.24, 0.84) * (0.55 + 0.45 * vFade);
            vFade *= uReduced ? 0.5 : 1.0;
          } else if (vKind == ${WAVE}.0) {
            // A struck wall or floor receives a planar pressure front.
            // Direct hits use a smaller camera-facing shell.
            p = start;
            float radius = 0.23 + (1.0 - vFade * vFade) * 2.35;
            if (dot(b,b) > 0.5) {
              vec3 axis = abs(b.y) < 0.92 ? vec3(0,1,0) : vec3(1,0,0);
              vec3 tangent = normalize(cross(axis, b));
              vec3 rim = tangent * vUv.x + cross(b, tangent) * vUv.y;
              p += modelViewMatrix * vec4(rim * radius + b * 0.028, 0.0);
            } else {
              p.xy += vUv * radius * 0.57;
              p.z += 0.14;
              vFade *= 0.62;
            }
          } else if (vKind == ${DUST}.0 || vKind == ${CHIP}.0) {
            bool dust = vKind == ${DUST}.0;
            p = mix(start, end, dust ? 1.0 - vFade * vFade * vFade : t);
            p.xyz += viewMatrix[1].xyz * (dust ? 0.45 * t : -0.41 * t * t);
            float angle = vSeed * 6.28 + t * (dust ? 1.4 : 9.0);
            vec2 sprite = mat2(cos(angle), sin(angle), -sin(angle), cos(angle)) * vUv;
            // Bound projected coverage at point blank, where overlapping
            // smoke otherwise shades the entire screen several times.
            p.xy += sprite * (dust ? min(max(0.0, -p.z) * 0.19, (0.32 + 0.55 * t) * (0.85 + 0.33 * vSeed))
                                   : 0.027 + 0.046 * vSeed);
            if (dust && uReduced) vFade *= 0.42;
          } else if (vKind == ${CORONA}.0) {
            p.xy += vUv * (0.49 + 0.14 * t);
            p.z += 0.28;
            vFade *= vFade;
          } else if (vKind == ${FLASH}.0) {
            p.xy += vUv * min(max(0.0, -p.z) * 0.46, 1.14 + 1.12 * t);
            p.z += 0.12;
            vFade *= vFade * vFade * (uReduced ? 0.28 : 1.0);
          } else {
            // Expand each world segment perpendicular to its projected direction.
            vec2 delta = start.xy * end.z - end.xy * start.z;
            vec2 side = vec2(-delta.y, delta.x) / max(length(delta), 0.00001);
            if (arc) {
              float width = mix(iStroke.z, iStroke.w, uv.x);
              // Limit near-camera thickness and retain a fine core at range.
              float radius = clamp(-p.z * 0.012, 0.042, 0.19) * width;
              p.xy += side * vUv.y * radius;
              p.xy += vec2(side.y, -side.x) * vUv.x * min(radius * 0.14, length(end.xyz - start.xyz) * 0.22);
            } else {
              float radius = vKind == ${ION}.0 ? 0.023 : 0.066;
              p.xy += side * vUv.y * radius * (0.6 + 0.4 * vFade);
            }
          }
          if (vKind >= ${GLINT}.0 || vKind == ${FLASH}.0 || vKind == ${SPARK}.0) {
            vFade *= smoothstep(0.22, 1.42, -p.z);
          }
          gl_Position = projectionMatrix * p;
        }
      `,
      fragmentShader: /* glsl */ `
        varying vec2 vUv;
        varying float vKind, vFade, vSeed;
        varying float vAlong, vAge;
        uniform bool uReduced;
        void main() {
          float d = abs(vUv.y);
          float coverage = 0.0;
          if (vKind == ${BOLT}.0) {
            float core = 1.0 - smoothstep(0.035, 0.15, d);
            float glow = max(0.0, 1.0 - d);
            vec3 plasma = vec3(0.18, 0.025, 1.2) * glow * glow
                        + vec3(0.02, 1.35, 2.6) * exp(-6.5 * d)
                        + vec3(2.7, 3.6, 4.0) * core;
            float front = smoothstep(-0.3, 0.0, vAge * 24.0 - vAlong);
            float echo = 1.0 - smoothstep(0.0, 0.065, abs(vAge - 0.12 - 0.035 * vAlong));
            float pulse = uReduced ? 0.85 : front * (0.38 + 0.78 * exp(-19.0 * vAge) + 1.65 * echo);
            gl_FragColor = vec4(plasma * pulse, vFade);
          } else if (vKind == ${CORONA}.0) {
            float r = length(vUv);
            float rays = exp(-22.0 * d) + 0.5 * exp(-25.0 * abs(vUv.x));
            float glow = exp(-4.3 * r) + rays * max(0.0, 1.0 - r);
            gl_FragColor = vec4(vec3(0.28, 0.86, 2.7) * glow, vFade);
          } else if (vKind == ${GLINT}.0) {
            float r = length(vUv);
            float flare = exp(-32.0 * d) + exp(-38.0 * abs(vUv.x)) * max(0.0, 0.75 - r);
            vec3 gold = vec3(4.2, 1.7, 0.06) * (flare + exp(-5.0 * r));
            gl_FragColor = vec4(gold + vec3(2.6) * exp(-15.0 * r), vFade * max(0.0, 1.0 - r));
          } else if (vKind == ${WAVE}.0) {
            float r = length(vUv);
            float front = smoothstep(0.65, 0.95, r) * (1.0 - smoothstep(0.95, 1.0, r));
            float heat = exp(-60.0 * abs(r - 0.945)) + 0.26 * front;
            gl_FragColor = vec4(vec3(1.4, 0.51, 0.15) * heat, vFade * vFade);
            coverage = front * 0.52;
          } else if (vKind == ${DUST}.0) {
            // Uneven expanding lobes cool from incandescent orange to a
            // darker veil of dust, leaving an open center as they separate.
            vec2 q = vUv + 0.13 * sin(vUv.yx * 7.0 + vSeed * 5.0);
            q += 0.06 * sin(q.yx * 19.0 + q.xy * 5.0);
            float r = length(q);
            float density = 1.0 - smoothstep(0.35, 0.86, r);
            float hot = max(0.0, 1.12 - vAge * 5.3 - r * 0.68);
            vec3 soot = vec3(0.083, 0.052, 0.043) * (0.38 + vSeed * 0.6 + r);
            gl_FragColor = vec4(soot + vec3(4.1, 0.52, 0.015) * hot * hot,
              density * vFade);
            coverage = 0.96;
          } else if (vKind == ${CHIP}.0) {
            float edge = abs(vUv.x + vUv.y * 0.35) + d * 1.65;
            gl_FragColor = vec4(vUv.y > vUv.x * 0.37
              ? vec3(0.045, 0.019, 0.01) : vec3(0.68, 0.26, 0.075),
              (1.0 - smoothstep(0.78, 1.0, edge)) * min(1.0, vFade * 2.0));
            coverage = 1.0;
          } else {
            d = vKind == ${FLASH}.0 ? length(vUv) : length(vec2(vUv.x, vUv.y * (1.6 - vUv.x)));
            float halo = max(0.0, 1.0 - d);
            float core = 1.0 - smoothstep(0.0, 0.25, d);
            vec3 tint = vKind == ${ION}.0 ? vec3(0.15, 1.2, 3.0) : vec3(2.0, 0.36, 0.025);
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

  /** Midpoint displacement gives a large bend with progressively finer kinks. */
  private discharge(path: Vector3[], steps: number, amplitude: number, start: number, end: number, width: number): void {
    for (let stride = steps; stride >= 2; stride /= 2) {
      for (let i = 0; i < steps; i += stride) {
        const point = path[i + stride / 2]!;
        point.lerpVectors(path[i]!, path[i + stride]!, .5);
        point.x += amplitude * this.rng.range(-1, 1);
        point.y += amplitude * this.rng.range(-1, 1);
        point.z += amplitude * this.rng.range(-1, 1);
      }
      amplitude *= .55;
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

  lightning(from: Point, to: Point): void {
    const first = this.cursor;
    const reduced = this.reducedMotion?.matches ?? false;
    const length = this.trunk[0]!.copy(from).distanceTo(to);
    const steps = length < 2.5 ? 16 : 32;
    this.trunk[steps]!.copy(to);
    this.discharge(this.trunk, steps, Math.min(.46, length * .105), 0, 1, 1);
    if (reduced) {
      this.publish(first, true);
      return;
    }

    for (let i = 1; i <= 4; i++) {
      const index = Math.floor(steps * (i + this.rng.range(-.32, .32)) / 5);
      const point = this.trunk[index]!;
      const reach = Math.min(length * .32, 1.2) * (i % 2 ? .48 : 1);
      this.offset.set(this.rng.range(-.55, .55), (i % 2 ? -1 : 1) * this.rng.range(.22, .7), this.rng.range(-.55, .55));
      this.fork[0]!.copy(point);
      this.fork[8]!.lerpVectors(point, to, i % 2 ? .07 : .18).addScaledVector(this.offset, reach);
      const along = index / steps;
      this.discharge(this.fork, 8, reach * .19, along, along + .2 * (1 - along), .58);
    }
    for (const contact of [from, to]) {
      // A single blast can shock the same raider from several directions.
      if (this.contacts.some(p => p.x === contact.x && p.y === contact.y && p.z === contact.z)) continue;
      this.contacts.push(contact);
      this.emit(contact, contact, CORONA);
      for (let i = 0; i < 8; i++) {
        const angle = i * 2.4;
        this.next.set(Math.cos(angle), this.rng.range(-1, 1), Math.sin(angle))
          .multiplyScalar(this.rng.range(.42, .98)).add(contact);
        this.emit(contact, this.next, ION);
      }
    }
    this.publish(first, true);
  }

  aimGlint(point: Point): void {
    const first = this.cursor;
    this.emit(point, point, GLINT);
    this.publish(first);
  }

  explosion(point: Point, surfaceNormal?: Point): void {
    const first = this.cursor;
    const reduced = this.reducedMotion?.matches ?? false;
    const normal = this.offset.set(0, 0, 0);
    if (surfaceNormal) normal.copy(surfaceNormal).normalize();
    if (!reduced) this.emit(point, normal, WAVE);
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
        dir.multiplyScalar(this.rng.range(min, max)).add(point);
        this.emit(point, dir, kind);
      }
    };
    scatter(DUST, reduced ? 3 : 9, 0.48, 1.44);
    this.emit(point, point, FLASH);
    if (!reduced) {
      scatter(CHIP, 9, 1.15, 2.56);
      scatter(SPARK, 18, 1.23, 2.37);
    }
    this.publish(first);
  }

  // Upload the emitted range once per burst. A glint changes 32 bytes
  // instead of rewriting 128 KiB of pooled endpoints.
  private publish(first: number, strokes = false): void {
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
    this.starts.setXYZW(this.cursor, a.x, a.y, a.z, this.clock.value);
    this.ends.setXYZW(this.cursor, b.x, b.y, b.z, kind);
    this.cursor = (this.cursor + 1) % CAPACITY;
    this.mesh.geometry.instanceCount = Math.min(CAPACITY, this.mesh.geometry.instanceCount + 1);
    const life = kind === BOLT ? ARC_S : kind >= WAVE ? BLAST_S : LIFETIME_S;
    this.expiresAt = Math.max(this.expiresAt, this.clock.value + life);
    this.mesh.visible = true;
  }

  update(dt: number): void {
    if (!this.mesh.visible || dt <= 0) return;
    this.contacts.length = 0;
    this.clock.value += dt;
    if (this.clock.value >= this.expiresAt) this.clear();
  }

  clear(): void {
    this.mesh.visible = false;
    this.mesh.geometry.instanceCount = 0;
    this.contacts.length = 0;
    this.starts.clearUpdateRanges();
    this.ends.clearUpdateRanges();
    this.strokes.clearUpdateRanges();
    this.cursor = this.clock.value = this.expiresAt = 0;
  }

  dispose(): void {
    this.mesh.removeFromParent();
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
  }
}
