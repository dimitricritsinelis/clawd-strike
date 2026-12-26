import { DeterministicRng } from "../utils/Rng";

const SVG = "http://www.w3.org/2000/svg";

// Two narrow strips keep the center transparent. Build the branches once,
// then composite the same paths at the current pickup color and pulse strength.
export function createBuffVeins(): HTMLDivElement {
  const layer = document.createElement("div");
  layer.className = "hud-buff-veins";
  layer.setAttribute("aria-hidden", "true");
  const rng = new DeterministicRng(3421);
  for (let side = 0; side < 2; side++) {
    const strip = document.createElementNS(SVG, "svg");
    strip.setAttribute("viewBox", "0 0 160 900");
    strip.setAttribute("preserveAspectRatio", "none");
    const paths = ["", "", ""];
    function branch(x: number, y: number, length: number, slope: number, depth: number): void {
      let line = `M${x} ${y}`;
      const steps = depth === 0 ? 10 : 5;
      for (let i = 1; i <= steps; i++) {
        x += length / steps * rng.range(.45, 1.4);
        y += length / steps * (slope + rng.range(-.85, .85));
        line += ` L${Math.round(x)} ${Math.round(y)}`;
        if (depth < 2 && (i === 2 || i === 6)) {
          branch(Math.round(x), Math.round(y), length * rng.range(.3, .52),
            slope + (rng.next() < .5 ? -1 : 1) * rng.range(.8, 1.65), depth + 1);
        }
      }
      paths[depth] += line;
    }
    for (let y = 40; y < 900; y += 102) {
      branch(-5, y + rng.int(-35, 35), rng.range(55, 129), rng.range(-1.3, 1.3), 0);
    }
    for (const [depth, d] of paths.entries()) {
      const path = document.createElementNS(SVG, "path");
      path.setAttribute("d", d);
      path.setAttribute("stroke-width", String(2.6 / (depth + 1)));
      strip.append(path);
    }
    layer.append(strip);
  }
  return layer;
}
