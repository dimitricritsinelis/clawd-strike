import { ExtrudeGeometry, Shape, Vector3, type BufferGeometry, type Vector2 } from "three";
import { box, srgb, wallFrame, type Batches, type Vec2 } from "./buildStreetAtmosphere";

export const stone = "courtStone";
export const wood = "courtWood";
export const iron = "courtMetal";
export const glaze = "courtGlaze";
export const limestone = "#efd7ab";
export const ochre = "#c59663";
export const walnut = "#814d31";
export const bronze = "#594136";

export function face(batches: Batches, x: number, y: number, z: number, inward: Vec2) {
  const frame = wallFrame(new Vector3(x, y, z), inward);
  const add = (key: string, tint: string, shape: BufferGeometry) =>
    batches.tinted(key, shape, srgb(tint), frame);
  return {
    add,
    colored: (key: string, shape: BufferGeometry) => batches.add(key, shape, frame),
    block(key: string, tint: string, w: number, h: number, d: number, u: number, v: number, out: number) {
      add(key, tint, box(w, h, d, u, v, out));
    },
  };
}

export type Face = ReturnType<typeof face>;

export function cutStone(points: Vector2[], depth: number, bevel = 0): ExtrudeGeometry {
  return new ExtrudeGeometry(new Shape(points), {
    depth, bevelEnabled: bevel > 0, bevelSize: bevel, bevelThickness: bevel, bevelSegments: 1,
  }).translate(0, 0, -depth / 2);
}
