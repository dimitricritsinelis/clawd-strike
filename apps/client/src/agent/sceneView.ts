import { Box3, Frustum, Matrix4, Vector3, type PerspectiveCamera } from "three";
import type { WorldColliders } from "../runtime/sim/collision/WorldColliders";

// An unlabelled monochrome view for the controller, including without WebGL.
// Perspective comes from the actual camera. Contrast is shared by architecture,
// equipment and characters. Nothing in the output designates a target or a joint.
const ROWS = 45;
const MAX_WIDTH = 159;
const RAMP = " .:-=+*#%@";
const SIZE = MAX_WIDTH * ROWS;
export class SceneView {
  private readonly shade = new Uint8Array(SIZE);
  private readonly depth = new Float32Array(SIZE);
  private readonly rays = new Float32Array(SIZE * 3);
  private readonly clip = new Matrix4();
  private readonly frustum = new Frustum();
  private readonly box = new Box3();
  private readonly point = new Vector3();
  private readonly eye = new Vector3();
  private readonly forward = new Vector3();
  private width = 0;
  private focal = 0;
  private scale = 0;

  begin(camera: PerspectiveCamera, world: WorldColliders | null) {
    camera.updateMatrixWorld(true);
    this.clip.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.clip);
    this.eye.setFromMatrixPosition(camera.matrixWorld);
    camera.getWorldDirection(this.forward);
    const e = camera.matrixWorld.elements;
    this.scale = camera.aspect * ROWS / 2;
    this.width = Math.min(MAX_WIDTH, 2 * Math.ceil(this.scale - .5) + 1);
    this.focal = camera.projectionMatrix.elements[5] * ROWS / 2;
    this.depth.fill(Infinity, 0, this.width * ROWS);
    for (let y = 0, i = 0; y < ROWS; y++) {
      const v = ((ROWS - 1) / 2 - y) / this.focal;
      for (let x = 0; x < this.width; x++, i++) {
        const u = (x - (this.width - 1) / 2) / this.focal;
        const dy = u * e[1] + v * e[5] - e[9];
        this.rays[3*i] = 1 / (u * e[0] + v * e[4] - e[8] || 1e-9);
        this.rays[3*i+1] = 1 / (dy || 1e-9);
        this.rays[3*i+2] = 1 / (u * e[2] + v * e[6] - e[10] || 1e-9);
        this.shade[i] = dy >= 0 ? 7 : dy < -.35 ? 4 : 5;
      }
    }
    for (const b of world?.colliders ?? []) {
      if (b.kind === "floor_slab") continue;
      this.box.min.set(b.minX, b.minY, b.minZ);
      this.box.max.set(b.maxX, b.maxY, b.maxZ);
      if (this.frustum.intersectsBox(this.box)) this.paintSurface(b.kind === "prop");
    }
  }

  // Project a bounding rectangle first. Intersect rays only inside it, keeping
  // the nearest opaque surface in a small, reusable depth buffer.
  private paintSurface(prop: boolean) {
    const { min, max } = this.box;
    const { width, eye, point, rays, depth, shade } = this;
    let x0 = width, x1 = 0, y0 = ROWS, y1 = 0;
    for (let corner = 0; corner < 8; corner++) {
      point.set(corner & 1 ? min.x : max.x, corner & 2 ? min.y : max.y, corner & 4 ? min.z : max.z);
      point.applyMatrix4(this.clip);
      if (point.z > 1 || point.z < -1) {
        x0 = y0 = 0;
        x1 = width - 1;
        y1 = ROWS - 1;
        break;
      }
      const x = point.x * this.scale + (width - 1) / 2, y = (1 - point.y) * ROWS / 2 - .5;
      x0 = Math.min(x0, x);
      x1 = Math.max(x1, x);
      y0 = Math.min(y0, y);
      y1 = Math.max(y1, y);
    }
    x0 = Math.max(0, Math.ceil(x0));
    x1 = Math.min(width - 1, Math.floor(x1));
    y0 = Math.max(0, Math.ceil(y0));
    y1 = Math.min(ROWS - 1, Math.floor(y1));
    const l = min.x - eye.x, r = max.x - eye.x, b = min.y - eye.y, t = max.y - eye.y;
    const n = min.z - eye.z, f = max.z - eye.z;
    for (let y = y0; y <= y1; y++) {
      for (let x = x0, i = y * width + x0; x <= x1; x++, i++) {
        const dx = rays[3*i]!, dy = rays[3*i+1]!, dz = rays[3*i+2]!;
        const tx = (dx < 0 ? r : l) * dx, ty = (dy < 0 ? t : b) * dy, tz = (dz < 0 ? f : n) * dz;
        const d = Math.max(tx,ty,tz);
        if (d <= 0 || d >= depth[i]! || d > Math.min((dx < 0 ? l : r) * dx, (dy < 0 ? b : t) * dy, (dz < 0 ? n : f) * dz)) continue;
        depth[i] = d;
        shade[i] = (prop ? 1 : 3) + (d === ty ? 2 : d === tx ? 1 : 0) + (d > 18 ? 1 : 0);
      }
    }
  }

  // Only visible mesh samples which passed the existing line-of-sight and
  // weapon checks can call this path. Don't reconstruct a hidden body.
  surface(position: Vector3, radius: number, luminance: number) {
    const { point, width, focal, eye, forward } = this;
    const distance = point.copy(position).sub(eye).dot(forward);
    if (distance <= 0) return;
    point.copy(position).applyMatrix4(this.clip);
    if (Math.abs(point.x) > 1 || Math.abs(point.y) > 1 || Math.abs(point.z) > 1) return;
    const cx = point.x * this.scale + (width - 1) / 2, cy = (1 - point.y) * ROWS / 2 - .5;
    const size = Math.max(.72, radius * focal / distance);
    for (let y = Math.max(0, Math.ceil(cy - size)); y <= Math.min(ROWS-1, cy + size); y++) {
      for (let x = Math.max(0, Math.ceil(cx - size)); x <= Math.min(width-1, cx + size); x++) {
        const index = y * width + x;
        if ((x-cx)**2 + (y-cy)**2 > size*size || distance > this.depth[index]! + .002) continue;
        this.shade[index] = luminance + (x < cx && size > 1 ? 1 : 0);
        this.depth[index] = distance;
      }
    }
  }

  rows(): string[] {
    const view: string[] = [];
    for (let y = 0; y < ROWS; y++) {
      let row = "";
      for (let x = 0; x < this.width; x++) row += RAMP[this.shade[y * this.width + x]!]!;
      view.push(row);
    }
    return view;
  }
}
