import { AdditiveBlending, Color, InstancedBufferGeometry, Mesh, PlaneGeometry, ShaderMaterial,
  Vector3, Vector4, type PerspectiveCamera } from "three";
import type { WeaponViewModel } from "../weapons/Ak47AnimatedViewModel";
import { BUFF_DEFINITIONS, type BuffType } from "./BuffTypes";
import type { BuffOrb } from "./BuffOrb";
import { orbCenterY } from "./BuffOrbRenderer";

// Follow the collapsing orb until the tail lifts off. The free strands then
// follow the animated support hand even when the player turns or reloads.
const SLOTS = 3;
const THREADS = 9;
const ARRIVAL_S = .32;
const RELEASE_S = .32;
const FLIGHT_S = .46;

export class BuffTransfer {
  private readonly events = Array.from({ length: SLOTS }, () => new Vector4(0, 0, 1, 0));
  private readonly sources = this.events.map(() => new Vector3());
  private readonly colors = this.events.map(() => new Color());
  private readonly thumb = new Vector3();
  private readonly wrist = new Vector3();
  private readonly origin = new Vector3();
  private readonly mesh: Mesh<InstancedBufferGeometry, ShaderMaterial>;
  private cursor = 0;
  private remaining = 0;

  constructor(private readonly model: WeaponViewModel, private readonly reduced: MediaQueryList) {
    const strip = new PlaneGeometry(1, 1, 24, 1);
    const geometry = new InstancedBufferGeometry();
    geometry.index = strip.index;
    geometry.setAttribute("position", strip.getAttribute("position"));
    geometry.setAttribute("uv", strip.getAttribute("uv"));
    geometry.instanceCount = SLOTS * THREADS;
    const material = new ShaderMaterial({
      transparent: true, blending: AdditiveBlending, depthWrite: false, depthTest: false, toneMapped: false,
      uniforms: {
        uEvents: { value: this.events }, uColor: { value: this.colors },
        uThumb: { value: this.thumb }, uWrist: { value: this.wrist }, uAspect: { value: 1 },
      },
      vertexShader: /* glsl */ `
        uniform vec4 uEvents[${SLOTS}];
        uniform vec3 uColor[${SLOTS}], uThumb, uWrist;
        uniform float uAspect;
        varying vec3 vColor;
        varying float vLight;
        varying vec2 vUv;
        varying float vBonus;
        void main() {
          int slot = gl_InstanceID / ${THREADS};
          float strand = float(gl_InstanceID % ${THREADS});
          vec4 eventData = uEvents[slot];
          float life = eventData.z;
          if (life >= 1.) { gl_Position = vec4(2.,2.,0.,1.); return; }
          bool dissipate = eventData.w > .5;
          vBonus = eventData.w < -.5 && strand == 0. ? 1. : 0.;
          vec2 scale = vec2(uAspect, 1.);
          float phase = strand * 2.4;
          float head = life * (dissipate ? 1.38 : ${FLIGHT_S / ARRIVAL_S}) - .022 * strand;
          float tail = dissipate ? .16 : (strand < 2. ? .59 : .38);
          float t = clamp(head - (1. - uv.x) * tail, 0., 1.);
          if (vBonus > .5) t = clamp(head, 0., 1.);
          vec2 hand = mix(uThumb.xy, uWrist.xy, fract(.38 * strand)) * scale;
          vec2 start = eventData.xy * scale;
          vec2 end = hand;
          vec2 bow = vec2(.12 * sin(phase), -.11 + .14 * cos(phase));
          if (dissipate) {
            start = hand;
            end = start + vec2(.21 * cos(phase), .13 + .19 * fract(.43 * strand));
            bow = vec2(.045 * sin(phase), .018);
          }
          vec2 path = end - start;
          vec2 p = mix(start, end, t) + bow * (4. * t * (1. - t));
          vec2 tangent = path + 4. * bow * (1. - 2. * t);
          vec2 side = vec2(-tangent.y, tangent.x) / max(.001, length(tangent));
          float width = dissipate ? .006 : (strand < 2. ? .018 : .009);
          vUv = vec2(uv.x, uv.y * 2. - 1.);
          p += side * vUv.y * width * (.32 + uv.x);
          if (vBonus > .5) {
            // The leading strand carries the bonus orb itself into the glove.
            vUv = uv * 2. - 1.;
            p = mix(start, end, t) + bow * (4. * t * (1. - t)) + vUv * (.066 - .029 * t);
          }
          gl_Position = vec4(p / scale, 0., 1.);
          vColor = uColor[slot];
          vLight = smoothstep(0., .19, head) * (1. - smoothstep(.83, 1.29, head));
        }`,
      fragmentShader: /* glsl */ `
        varying vec3 vColor;
        varying float vLight;
        varying vec2 vUv;
        varying float vBonus;
        void main() {
          float radius = abs(vUv.y);
          float tail = smoothstep(0., .94, vUv.x) * (1. - smoothstep(.96, 1., vUv.x));
          float core = exp(-13. * radius);
          float bead = 1. - smoothstep(0., .38, length(vec2((vUv.x-.917)*6., vUv.y)));
          vec3 glow = vColor * (exp(-4. * radius) + core) + vec3(.42 * core + .85 * bead);
          gl_FragColor = vec4(glow, vLight * tail);
          if (vBonus > .5) {
            float r = length(vUv);
            float rim = exp(-22. * abs(r - .57));
            gl_FragColor = vec4(vColor * (1.5 + 2. * rim) + vec3(2.4 * exp(-6. * r)),
              vLight * (1. - smoothstep(.44, 1., r)));
          }
          #include <colorspace_fragment>
        }`,
    });
    this.mesh = new Mesh(geometry, material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 3;
    // Submit one clipped draw at boot to warm the same material and buffers.
    this.mesh.onAfterRender = () => { if (!this.remaining) this.mesh.visible = false; };
    model.viewModelScene.add(this.mesh);
  }

  start(type: BuffType, orb: BuffOrb | null): void {
    if (this.reduced.matches) return;
    if (orb) this.sources[this.cursor]!.set(orb.spawnX, orbCenterY(orb), orb.spawnZ);
    this.events[this.cursor]!.set(0, -1, 0, orb ? (orb.berserkerBonus ? -1 : 0) : 1);
    this.colors[this.cursor]!.setHex(BUFF_DEFINITIONS[type].orbColor);
    this.cursor = (this.cursor + 1) % SLOTS;
    this.remaining = Math.max(this.remaining, orb ? FLIGHT_S : RELEASE_S);
    this.mesh.visible = true;
  }

  update(dt: number, camera: PerspectiveCamera): void {
    if (!this.remaining) return;
    this.remaining -= dt;
    if (this.remaining <= 0 || this.reduced.matches) { this.clear(); return; }
    camera.updateMatrixWorld();
    for (const [i, event] of this.events.entries()) {
      if (event.z >= 1) continue;
      if (event.w <= 0 && event.z < .32 && dt > 0) {
        const p = this.origin.copy(this.sources[i]!).project(camera);
        // Walk-overs can slip behind the eye. Hold the last visible edge.
        if (Math.abs(p.z) <= 1 && Number.isFinite(p.x + p.y)) {
          p.clampScalar(-1, 1);
          event.x = p.x;
          event.y = p.y;
        }
      }
      // Both pickups (0) and bonus orbs (-1) must reach the cuff at ARRIVAL_S.
      event.z += dt / (event.w > 0 ? RELEASE_S : FLIGHT_S);
    }
    if (!this.model.projectBuffPoint?.("thumb", this.thumb)) this.thumb.set(.28, -.64, 0);
    if (!this.model.projectBuffPoint?.("wrist", this.wrist)) this.wrist.set(.21, -.94, 0);
    this.mesh.material.uniforms.uAspect!.value = this.model.viewModelCamera.aspect;
  }

  clear(): void {
    for (const event of this.events) event.z = 1;
    this.remaining = 0;
    this.mesh.visible = false;
  }

  dispose(): void {
    this.mesh.removeFromParent();
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
  }
}
