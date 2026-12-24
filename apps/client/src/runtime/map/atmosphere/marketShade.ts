import { Color, Float32BufferAttribute, PlaneGeometry } from "three";
import { box, type Batches } from "./buildStreetAtmosphere";
import { face, walnut, wood } from "./courtGeometry";

// The three installed membranes have a parabolic cross-section. Keep their
// originals as the sun-facing layer. Sew the valance into each lining so
// the market also has a finished underside when seen from the street.
function lining(
  batches: Batches, x: number, z: number, height: number, width: number, length: number, sag: number, tint: string,
) {
  const g = new PlaneGeometry(1, 1, 48, 16);
  const p = g.getAttribute("position");
  const colors: number[] = [];
  for (let i = 0; i < p.count; i++) {
    const col = i % 49;
    const u = col / 48;
    const row = Math.floor(i / 49);
    const v = Math.max(-1, Math.min(1, (row - 8) / 7));
    const hem = row === 0 || row === 16;
    const drape = 4 * u * (1 - u);
    const seam = 0.016 * Math.sin(u * 73 + v * 3) + 0.023 * Math.sin(u * 49 - v * 2);
    const fall = hem ? 0.08 + 0.073 * Math.abs(Math.sin(col * Math.PI / 4)) : 0;
    const y = height - sag * drape - 0.023 - fall - drape * (0.052 + seam) * (1 - v * v);
    p.setXYZ(i, x + u * width, y, z + v * (length / 2 - 0.009 + (hem ? 0.028 : 0)));
    const edge = Math.abs(row - 8);
    const shade = new Color(edge >= 7 ? "#87422c" : edge === 6 ? "#dda45c" : tint);
    shade.multiplyScalar((col % 4 === 0 ? 0.78 : 1) * (0.93 + seam * 1.4));
    colors.push(shade.r, shade.g, shade.b);
  }
  g.setAttribute("color", new Float32BufferAttribute(colors, 3));
  g.computeVertexNormals();
  batches.add("cloth", g);
}

// The installed shops have single-sided canopies, with the signboards out
// on their front rails. Add a shallow fabric underside behind the lettering.
function awning(batches: Batches, z: number, width: number, reach: number, top: number, front: number, tint: string) {
  const g = new PlaneGeometry(1, 1, 16, 6);
  const p = g.getAttribute("position");
  for (let i = 0; i < p.count; i++) {
    const u = i % 17 / 16;
    const v = Math.floor(i / 17) / 6;
    const drop = 4 * v * (1 - v) * (reach * 0.078 - 0.044 * Math.cos(u * Math.PI * 2));
    p.setXYZ(i, (u - 0.5) * width, top + v * (front - top) - drop - 0.024, v * reach);
  }
  g.computeVertexNormals();
  face(batches, 21, 0, z, [1, 0]).add("cloth", tint, g);
}

function sunbreak(batches: Batches) {
  // A double timber span carries split reed laths. The uneven gaps throw
  // broken bands of sunlight across the bolts and fabrics below.
  const f = face(batches, 29.5, 7.541, 61.491, [0, 1]);
  for (const side of [-1, 1]) {
    f.block(wood, walnut, 11.01, 0.22, 0.176, 0, 0, side * 1.184);
    for (const end of [-1, 1]) {
      f.block(wood, walnut, 0.19, 0.739, 0.195, end * 5.406, -0.367, side * 1.184);
      f.add(wood, "#ae784f", box(1.213, 0.119, 0.157).rotateZ(-end * 0.501)
        .translate(end * 4.853, -0.389, side * 1.184));
    }
  }
  for (let i = -20; i <= 20; i++) {
    if (i === 5 || i === -11 || i === -12 || i === 14) continue;
    const tilt = Math.sin(23 * i);
    const spacing = 0.054 * Math.sin(i * 0.89);
    f.add(wood, i % 2 ? "#af8454" : "#936746",
      box(0.102 + 0.04 * tilt, 0.07, 2.961 + 0.179 * tilt).rotateY(tilt * 0.022)
        .translate(i * 0.264 + spacing, 0.143, 0));
  }
}

export function buildMarketShade(batches: Batches) {
  lining(batches, 21, 18.7, 6.55, 12, 2.4, 0.68, "#f6d397");
  lining(batches, 21, 29, 6.7, 12, 2.4, 0.68, "#edc386");
  lining(batches, 24, 55.8, 7.9, 11, 2.5, 0.25, "#698e80");
  awning(batches, 16.27, 2.855, 2.087, 3.42, 2.8, "#c76a3a");
  awning(batches, 23, 2.741, 2.24, 3.48, 2.78, "#b4a169");
  awning(batches, 25.88, 2.741, 2.24, 3.48, 2.78, "#84a280");
  awning(batches, 66.4, 2.851, 0.996, 3.08, 2.86, "#a4422d");
  sunbreak(batches);
}
