import {
  AdditiveBlending, DoubleSide, DynamicDrawUsage, InstancedBufferAttribute, InstancedBufferGeometry,
  Mesh, PlaneGeometry, ShaderMaterial, Vector3, type PerspectiveCamera, type Scene,
} from "three";
import type { EnemyProjectiles } from "../enemies/EnemyProjectiles";

const CAPACITY = 128;

/** One depth-tested draw for live Bullet Time rounds and their wakes. */
export class IncomingRoundFx {
  private readonly heads = new InstancedBufferAttribute(new Float32Array(CAPACITY * 3), 3).setUsage(DynamicDrawUsage);
  private readonly tails = new InstancedBufferAttribute(new Float32Array(CAPACITY * 3), 3).setUsage(DynamicDrawUsage);
  private readonly mesh: Mesh<InstancedBufferGeometry, ShaderMaterial>;
  private readonly temp = new Vector3();
  readonly ripple = new Vector3();

  constructor(scene: Scene, private readonly visible: (point: Vector3) => boolean) {
    const geometry = new InstancedBufferGeometry();
    const quad = new PlaneGeometry();
    geometry.index = quad.index;
    geometry.setAttribute("position", quad.getAttribute("position"));
    geometry.setAttribute("head", this.heads);
    geometry.setAttribute("tail", this.tails);
    const material = new ShaderMaterial({
      transparent: true, depthWrite: false, blending: AdditiveBlending, side: DoubleSide, forceSinglePass: true,
      uniforms: { reduced: { value: false } },
      vertexShader: /* glsl */ `
        attribute vec3 head, tail;
        uniform bool reduced;
        varying vec2 vPoint;
        varying float vWake, vFade;
        void main() {
          vec4 p = modelViewMatrix * vec4(head, 1.);
          vFade = smoothstep(.06, .28, -p.z);
          vPoint = position.xy * 2.;
          // Project the tail into the head's plane so near-axial shots
          // retain a round, white-hot tip even when the wake foreshortens.
          vec4 q = modelViewMatrix * vec4(tail, 1.);
          vec2 span = q.xy * p.z / min(-.09, q.z) - p.xy;
          float len = q.z < -.09 ? length(span) : 0.;
          vec2 axis = len > .00001 ? span / len : vec2(1., 0.);
          float radius = clamp(-p.z * .011, .036, .17);
          float wake = reduced ? 0. : min(len / radius, 36.);
          vPoint.x += (.5 + position.x) * wake;
          p.xy += (axis * vPoint.x + vec2(-axis.y, axis.x) * vPoint.y) * radius;
          vWake = wake;
          gl_Position = projectionMatrix * p;
        }
      `,
      fragmentShader: /* glsl */ `
        varying vec2 vPoint;
        varying float vWake, vFade;
        void main() {
          float d = length(vPoint);
          float glow = exp(-4.5*d);
          float core = 1. - smoothstep(.11, .32, d);
          float fade = vFade;
          float along = clamp(vPoint.x / max(vWake, .001), 0., 1.);
          float trail = exp(-abs(vPoint.y) * (5. + along*7.)) * (1.-along) * smoothstep(-.32, .05, vPoint.x);
          glow += trail * 1.45 * smoothstep(.0, .5, vWake);
          float tip = max(0., max(-vPoint.x, vPoint.x - vWake));
          fade *= 1. - smoothstep(.63, .99, length(vec2(tip, vPoint.y)));
          vec3 tint = vec3(.12, 1.65, 3.6);
          gl_FragColor = vec4(tint * glow + vec3(3.2) * core, fade);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      `,
    });
    this.mesh = new Mesh(geometry, material);
    this.mesh.name = "IncomingRounds";
    this.mesh.frustumCulled = false;
    this.mesh.raycast = () => {};
    scene.add(this.mesh);
    this.clear();
  }

  draw(rounds: EnemyProjectiles["active"], camera: PerspectiveCamera, reduced: boolean): void {
    let count = 0;
    this.ripple.z = 0;
    if (rounds.length && !reduced) camera.updateMatrixWorld();
    for (const { position: p, direction, travelled } of rounds) {
      if (count >= CAPACITY) break;
      const q = this.temp.copy(p).addScaledVector(direction, -Math.min(travelled, 2.1));
      this.heads.setXYZ(count, p.x, p.y, p.z);
      this.tails.setXYZ(count++, q.x, q.y, q.z);
      if (reduced) continue;
      // Only disturb the air around the closest on-screen threat.
      const depth = q.copy(p).applyMatrix4(camera.matrixWorldInverse).z;
      if (depth > -.32) continue;
      const radius = Math.min(.07, -.15 * camera.projectionMatrix.elements[5]! / depth);
      if (radius <= this.ripple.z) continue;
      q.applyMatrix4(camera.projectionMatrix);
      // The post pass has no depth test of its own.
      if (Math.abs(q.x) < 1 && Math.abs(q.y) < 1 && this.visible(p)) {
        this.ripple.set(.5 + q.x*.5, .5 + q.y*.5, radius);
      }
    }
    this.mesh.visible = count > 0;
    this.mesh.geometry.instanceCount = count;
    if (!count) return;
    this.mesh.material.uniforms.reduced!.value = reduced;
    for (const attribute of [this.heads, this.tails]) {
      attribute.clearUpdateRanges();
      attribute.addUpdateRange(0, count * 3);
      attribute.needsUpdate = true;
    }
  }

  warmup(): () => void {
    this.mesh.visible = true;
    this.mesh.geometry.instanceCount = 1;
    this.heads.setXYZ(0, 0, 0, 0);
    this.tails.setXYZ(0, 0, 0, 0);
    return () => this.clear();
  }

  clear(): void {
    this.mesh.visible = false;
    this.mesh.geometry.instanceCount = this.ripple.z = 0;
  }

  dispose(): void {
    this.mesh.removeFromParent();
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
  }
}
