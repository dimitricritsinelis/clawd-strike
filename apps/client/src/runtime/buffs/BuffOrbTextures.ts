import { CanvasTexture, Data3DTexture, LinearFilter, RedFormat, RepeatWrapping } from "three";
import { DeterministicRng } from "../utils/Rng";

type Point = [number, number];

/** Three independent sets of forks share one RGB mask. The core shader
 * bends and lights each set separately, including the softer mip levels. */
export function createDischarges(): CanvasTexture | null {
  if (typeof document === "undefined") return null;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 512;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  // Composite onto opaque black so partially covered pixels retain intensity
  // when the browser converts the canvas back to straight alpha for upload.
  ctx.fillStyle = "black";
  ctx.fillRect(0, 0, 512, 512);
  ctx.lineCap = ctx.lineJoin = "round";
  ctx.globalCompositeOperation = "lighter";
  ctx.translate(256, 256);
  ctx.scale(128, 128);

  const rng = new DeterministicRng(27181);
  const offset = () => rng.range(-1, 1);
  const point = (a: number, r: number): Point => [r * Math.cos(a), r * Math.sin(a)];

  function subdivide(path: Point[], a: Point, b: Point, depth: number, spread: number): void {
    if (depth === 0) {
      path.push(b);
      return;
    }
    const middle: Point = [
      (a[0] + b[0]) * .5 + spread * offset(),
      (a[1] + b[1]) * .5 + spread * offset(),
    ];
    subdivide(path, a, middle, depth - 1, spread * .56);
    subdivide(path, middle, b, depth - 1, spread * .56);
  }

  const stroke = (a: Point, b: Point, spread: number, alpha: number, fork = false): void => {
    const path = [a];
    subdivide(path, a, b, fork ? 4 : 5, spread);
    ctx.globalAlpha = alpha;
    ctx.lineWidth = (fork ? .0045 : .007) * rng.range(.68, 1.32);
    ctx.beginPath();
    ctx.moveTo(...a);
    for (let i = 1; i < path.length; i++) ctx.lineTo(...path[i]!);
    ctx.stroke();
    if (fork) return;

    const angle = Math.atan2(b[1] - a[1], b[0] - a[0]);
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    for (let j = 0; j < 3; j++) {
      const start = path[rng.int(1, path.length - 2)]!;
      const extent = length * rng.range(.15, .62);
      const [dx, dy] = point(angle + offset() * 1.25, extent);
      stroke(start, [start[0] + dx, start[1] + dy], extent * .24, alpha * rng.range(.34, .84), true);
    }
  };

  for (const channel of ["#ff0000", "#00ff00", "#0000ff"]) {
    ctx.strokeStyle = ctx.fillStyle = channel;
    const phase = rng.next() * Math.PI;
    for (let i = 0; i < 8; i++) {
      const angle = phase + i * Math.PI / 4 + offset() * .13;
      const start = point(angle, .99 + .017 * offset());
      const end = point(angle + rng.range(.32, .7), rng.range(.915, 1.035));
      stroke(start, end, .086, rng.range(.69, 1));
      if (i % 3 === 0) stroke(start, point(angle + .22 * offset(), rng.range(1.14, 1.51)), .082, .72);
      if (i % 4 === 0) stroke(start, point(angle + .37 * offset(), rng.range(.23, .73)), .098, .7);
      for (let k = 0; k < 2; k++) {
        stroke(start, point(angle + .35 * offset(), 1.05 + rng.next() ** 2 * .31), .043, .21, true);
      }
    }
    for (let i = 0; i < 95; i++) {
      const pos = point(rng.next() * 2 * Math.PI, .915 + rng.next() ** 2 * .74);
      ctx.globalAlpha = rng.range(.2, 1);
      ctx.beginPath();
      ctx.arc(...pos, .0016 + rng.next() ** 3 * .0067, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  return new CanvasTexture(canvas);
}

/** A shared 32 KiB tile. Hardware interpolation replaces eight random
 * corner samples for every octave of the animated storm. */
export function createStormNoise(): Data3DTexture {
  const size = 32;
  const rng = new DeterministicRng(582);
  const data = new Uint8Array(size ** 3);
  for (let i = 0; i < data.length; i++) data[i] = rng.int(0, 255);
  const texture = new Data3DTexture(data, size, size, size);
  texture.format = RedFormat;
  texture.wrapS = texture.wrapT = texture.wrapR = RepeatWrapping;
  texture.minFilter = texture.magFilter = LinearFilter;
  texture.needsUpdate = true;
  return texture;
}
