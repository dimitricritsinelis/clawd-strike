import {
  BufferGeometry, CanvasTexture, Float32BufferAttribute, Mesh, MeshStandardMaterial, SRGBColorSpace,
} from "three";
import type { WeaponId } from "../combat/CombatKit";
import { DeterministicRng } from "../utils/Rng";

/** One engraved overlay draw per visible rifle. The index lines are struck
 * into the controls, so the text and its shadow share the same flat seat. */
export function inspectionMarks(id: WeaponId) {
  const canvas = document.createElement("canvas");
  canvas.width = 512;
  canvas.height = id === "ak47" ? 256 : 512;
  const pen = canvas.getContext("2d")!;
  const pos: number[] = [], uv: number[] = [], indices: number[] = [];
  const mark = (x: number, y: number, z: number, w: number, h: number, text: string,
    pigment = "#a09f91", size = 65, rear = false) => {
    const i = pos.length / 3;
    const top = (i / 4) * 64;
    const width = Math.min(canvas.width, Math.ceil(w / h * 64));
    pen.font = "bold " + size + "px monospace";
    pen.textBaseline = "middle";
    pen.textAlign = "center";
    if (rear) {
      // Graduations on the rear crossbar. Leave a gutter at each edge
      // so adjacent atlas rows stay out of the fine marks in the mip chain.
      for (let j = -6; j <= 6; j++) {
        const height = j % 3 === 0 ? 44 : 24;
        pen.fillStyle = j === 0 ? "#cb9655" : pigment;
        pen.fillRect((.5 + j / 14) * width - 4, top + 10, 8, height);
      }
    } else {
      pen.fillStyle = "#101215";
      pen.fillText(text, width / 2, top + 31, width - 10);
      pen.fillStyle = "#c7c3ad";
      pen.fillText(text, width / 2, top + 36, width - 10);
      pen.fillStyle = pigment;
      pen.fillText(text, width / 2, top + 34, width - 10);
    }
    const a = (x + w / 2) * .001, b = (x - w / 2) * .001;
    const c = (y + h / 2) * .001, d = (y - h / 2) * .001;
    const face = (z - .075) * .001;
    if (rear) pos.push(face, c, b, face, c, a, face, d, a, face, d, b);
    else pos.push(a, c, face, b, c, face, b, d, face, a, d, face);
    const u = width / canvas.width, v = 1 - top / canvas.height;
    const bottom = v - 64 / canvas.height;
    uv.push(0, v, u, v, u, bottom, 0, bottom);
    indices.push(i, i + 3, i + 2, i, i + 2, i + 1);
  };

  if (id === "ak47") {
    mark(-31, 66, -18.67, 43, 5.4, "◁  73  04128", "#87867e");
    mark(-101, 47, -18.67, 11, 3.8, "КА", "#575550");
    mark(56, 103, -10.28, 14, 3.65, "04128", "#82827b");

  } else if (id === "m4") {
    mark(-33, 35, -18, 32, 5.3, "M4A1");
    mark(-33, 29, -18, 32, 4.5, "CAL  5.56 MM", "#73776f");
    mark(-33, 23.5, -18, 32, 4.2, "C  047261", "#838781");
    mark(-153, 74, -17, 12, 3.2, "SEMI");
    mark(-139, 49.8, -17.5, 13, 3.3, "AUTO");
    mark(-181, 53.5, -18, 12, 3.1, "SAFE");
    mark(0, 120, -136.22, 18.6, 2.7, "", "#c3c0a8", 65, true);

  } else {
    mark(-79, 35, -18.5, 37, 5.2, "SMG   9×19");
    mark(-79, 27, -18.5, 28, 3.9, "09  481335", "#73776e");
    mark(-143, 67, -19, 27, 3.6, "△   K07", "#858078");
    mark(-150, 54, -20, 5, 4.5, "1", "#b09672");
    mark(-148, 44, -20, 5, 4.5, "A", "#b05839");
    mark(-143, 105, -16.5, 18, 3, "0  2  4");
    mark(0, 108, -165.52, 21, 2.6, "", "#b4b2a4", 65, true);
  }
  const random = new DeterministicRng(0x211024);
  pen.globalCompositeOperation = "destination-out";
  for (let i = 0; i < canvas.height * 3; i++) {
    pen.fillStyle = "rgba(0,0,0," + random.range(.25, .81) + ")";
    pen.fillRect(random.int(0, canvas.width), random.int(0, canvas.height), random.range(1, 8), random.range(1, 4));
  }
  const map = new CanvasTexture(canvas);
  map.colorSpace = SRGBColorSpace;
  map.anisotropy = 8;
  const geometry = new BufferGeometry();
  geometry.setIndex(indices);
  geometry.setAttribute("position", new Float32BufferAttribute(pos, 3));
  geometry.setAttribute("uv", new Float32BufferAttribute(uv, 2));
  geometry.computeVertexNormals();
  const print = new Mesh(geometry, new MeshStandardMaterial({
    map, transparent: true, opacity: .83, depthWrite: false, metalness: .56, roughness: .56,
  }));
  print.name = "Inspection marks";
  print.receiveShadow = true;
  return print;
}
