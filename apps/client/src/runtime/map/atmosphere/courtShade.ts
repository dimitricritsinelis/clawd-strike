import { BufferGeometry, Color, Float32BufferAttribute, Vector3 } from "three";
import { box, tube, type Batches } from "./buildStreetAtmosphere";

// A cross-cut sail leaves an oblique wedge of sun on the fountain. The
// centre stretches down while each edge bows toward the tension centre.
// Hem, selvedge and sun-faded panels share the awnings' woven material.
export function buildCourtShade(batches: Batches) {
  sail(batches, [new Vector3(21, 5.74, 31.7), new Vector3(33.21, 6.37, 32), new Vector3(36, 5.39, 38.64)], "#98462c", "#e7c997");
  sail(batches, [new Vector3(39, 6.8, 81.5), new Vector3(38.56, 7.95, 92), new Vector3(30.61, 8.037, 92)], "#244c54", "#d8975b");
}

function sail(batches: Batches, anchors: [Vector3, Vector3, Vector3], border: string, field: string) {
  const center = new Vector3().add(anchors[0]!).add(anchors[1]!).add(anchors[2]!).multiplyScalar(1 / 3);
  const corners = anchors.map(p => p.clone().lerp(center, 0.12));
  const verts: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];
  const count = 60;
  for (const [i, p] of anchors.entries()) {
    batches.add("iron", box(0.15, 0.19, 0.15, p.x, p.y, p.z));
    batches.add("cable", tube([p, p.clone().lerp(corners[i]!, 0.5), corners[i]!], 0.021));
  }
  for (let row = 0; row <= count; row++) {
    const columns = count - row;
    for (let col = 0; col <= columns; col++) {
      const x = col / count;
      const y = row / count;
      const z = 1 - x - y;
      const p = new Vector3().addScaledVector(corners[0]!, x)
        .addScaledVector(corners[1]!, y).addScaledVector(corners[2]!, z);
      const tension = (x * y + x * z + y * z) * 3;
      p.lerp(center, tension * 0.178);
      p.y -= tension * (0.81 + 0.031 * Math.sin(70 * x + 3 * y) + 0.019 * Math.sin(91 * z));
      const hem = Math.min(col, row, columns - col);
      const dye = new Color(hem <= 1 ? border : hem === 3 ? "#c78d39" : field);
      dye.multiplyScalar(0.98 - 0.08 * (Math.floor(col / 6) % 2) - (col % 6 === 0 ? 0.06 : 0));
      const i = verts.length / 3;
      verts.push(p.x, p.y, p.z);
      colors.push(dye.r, dye.g, dye.b);
      if (col < columns) indices.push(i, i + 1, i + columns + 1);
      if (col + 1 < columns) indices.push(i + 1, i + columns + 2, i + columns + 1);
    }
  }
  const cloth = new BufferGeometry();
  cloth.setAttribute("position", new Float32BufferAttribute(verts, 3));
  cloth.setAttribute("color", new Float32BufferAttribute(colors, 3));
  cloth.setIndex(indices);
  cloth.computeVertexNormals();
  batches.add("cloth", cloth);
}
