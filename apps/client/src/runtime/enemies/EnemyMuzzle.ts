import { AdditiveBlending, DataTexture, LinearFilter, LinearMipmapLinearFilter, Sprite, SpriteMaterial } from "three";
import { DeterministicRng, hashString32 } from "../utils/Rng";

// A single small mask for the whole squad. Use a solid hot centre so
// the cue survives minification, with broken tongues at close range.
function flashMap(): DataTexture {
  const size = 128, data = new Uint8Array(size * size * 4);
  const rng = new DeterministicRng(0x85fd4);
  const rays = [.93, .51, .74, .46, .82, .66, .43].map((length, i) => {
    const angle = i * (2 * Math.PI / 7) + rng.range(-.34, .34);
    return { length, x: Math.cos(angle), y: Math.sin(angle), width: rng.range(.055, .135) };
  });
  for (let j = 0; j < size; j++) for (let i = 0; i < size; i++) {
    const x = (i + .5) / (size / 2) - 1, y = (j + .5) / (size / 2) - 1;
    const r2 = x * x + y * y;
    if (r2 >= 1) continue;
    const noise = .07 * Math.sin(27 * x + 4 * Math.sin(12 * y)) + rng.range(-.09, .09);
    let flame = 0;
    for (const ray of rays) {
      const t = (x * ray.x + y * ray.y) / ray.length;
      if (t < 0 || t >= 1) continue;
      const cross = (y * ray.x - x * ray.y) / (ray.width * (1.1 - t) + .015);
      const lip = cross + .31 * Math.sin(11 * t + ray.x * 5) + 2 * noise;
      flame = Math.max(flame, (1 - t * t) * Math.max(0, 1 - lip * lip));
    }
    const core = Math.exp(-r2 * 19);
    const heat = Math.min(1, 1.52 * core + flame * (.66 + noise));
    const k = 4 * (j * size + i);
    data[k] = 255;
    data[k + 1] = 68 + heat * 187;
    data[k + 2] = 8 + heat * heat * 211;
    data[k + 3] = 255 * Math.min(1, heat + (.21 + noise * .44) * (1 - r2) ** 4);
  }
  const map = new DataTexture(data, size, size);
  map.magFilter = LinearFilter;
  map.minFilter = LinearMipmapLinearFilter;
  map.generateMipmaps = true;
  map.needsUpdate = true;
  return map;
}

let shared: DataTexture | undefined;
let users = 0;
const DURATION_S = .060;

/** Attached to the real muzzle. No moving light or per-shot allocation. */
export class EnemyMuzzle extends Sprite {
  private readonly rng: DeterministicRng;
  private age = 0;
  private fresh = false;
  private width = 0;

  constructor(name: string) {
    super(new SpriteMaterial({
      map: shared ??= flashMap(), transparent: true, depthWrite: false,
      depthTest: false, blending: AdditiveBlending, opacity: 0,
    }));
    users++;
    this.rng = new DeterministicRng(hashString32(name));
    this.visible = false;
    this.renderOrder = 100;
  }

  fire(): void {
    this.visible = this.fresh = true;
    this.age = 0;
    this.width = this.rng.range(.202, .254);
    this.scale.setScalar(this.width);
    this.material.rotation = this.rng.range(0, Math.PI * 2);
    this.material.color.setRGB(1.95, 1.49, 1.15);
    this.material.opacity = 1;
  }

  advance(dt: number): void {
    if (!this.visible) return;
    // The firing update precedes presentation. Its time was spent on
    // the previous pose, so show the fresh core once before cooling it.
    if (this.fresh) { this.fresh = false; return; }
    if (!(dt > 0)) return;
    this.age += dt;
    if (this.age >= DURATION_S) { this.stop(); return; }
    const life = 1 - this.age / DURATION_S;
    this.material.opacity = life * life;
    this.material.color.setRGB(1.95, .62 + .87 * life, .28 + .87 * life);
    this.scale.setScalar(this.width * (1 + .31 * (1 - life)));
  }

  stop(): void {
    this.visible = this.fresh = false;
    this.material.opacity = 0;
  }

  dispose(): void {
    if (!this.material.map) return;
    this.removeFromParent();
    this.material.map = null;
    this.material.dispose();
    if (--users === 0) {
      shared?.dispose();
      shared = undefined;
    }
  }
}
