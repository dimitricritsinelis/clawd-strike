import { Mesh, SkinnedMesh, Vector3, type Bone, type BufferGeometry, type Matrix4, type Object3D } from "three";
import type { WorldColliderEntry } from "../sim/collision/WorldColliders";
import type { FallGround } from "./RaiderRagdoll";

type SupportSample = {
  index: number;
  bind: Vector3 | null;
  influences: { offset: number; weight: number }[];
  leg: boolean;
};
type Samples = { matrix: Matrix4; body: SupportSample[]; edge: SupportSample[] };
const cache = new WeakMap<BufferGeometry, Samples>();

/** Share the outer support vertices of each skin region across clones. The
 * final contact pass only needs those points, not the entire character. */
export function supportSamples(mesh: SkinnedMesh): Samples {
  const geometry = mesh.geometry;
  const cached = cache.get(geometry);
  if (cached?.matrix.equals(mesh.bindMatrix)) return cached;
  const position = geometry.getAttribute("position");
  const joints = geometry.getAttribute("skinIndex");
  const weights = geometry.getAttribute("skinWeight");
  const body = new Map<number, number[]>();
  const edge = new Map<string, number[]>();
  for (let i = 0; i < position.count; i++) {
    let main = 0;
    for (let k = 1; k < 4; k++) if (weights.getComponent(i, k) > weights.getComponent(i, main)) main = k;
    const joint = joints.getComponent(i, main);
    const name = mesh.skeleton.bones[joint]!.name;
    const y = position.getY(i);
    // A sleeve seam or either shoulder of the vest can be lowest mid-roll.
    const band = name.startsWith("UpperArm") ? Math.floor(position.getX(i) * 20)
      : name === "Chest" && y >= 1.5 ? Math.sign(position.getX(i)) : 0;
    const key = joint * 64 + band;
    if (!body.has(key)) body.set(key, []);
    body.get(key)!.push(i);
    // A tread or cover edge can catch the middle of the pack, vest,
    // trouser leg or fingers even when both ends are clear.
    if (name === "Chest" || name === "Pack" || name.includes("Thigh") || name.startsWith("Hand")) {
      const slice = name.includes("Thigh") ? Math.floor(y * 6) : Math.floor(y * 20) * 2 + Number(position.getZ(i) > 0);
      const section = `${joint}:${slice}:${name === "Chest" && position.getX(i) < 0}`;
      if (!edge.has(section)) edge.set(section, []);
      edge.get(section)!.push(i);
    }
  }
  const selected = new Set<number>();
  const result: Samples = { matrix: mesh.bindMatrix.clone(), body: [], edge: [] };
  const morphs = geometry.morphAttributes.position;
  for (const groups of [body, edge]) for (const group of groups.values()) {
    for (let x = -1; x <= 1; x++) for (let y = -1; y <= 1; y++) for (let z = -1; z <= 1; z++) {
      if (!x && !y && !z) continue;
      let maximum = -Infinity, index = 0;
      for (const i of group) {
        const h = x * position.getX(i) + y * position.getY(i) + z * position.getZ(i);
        if (h > maximum) { maximum = h; index = i; }
      }
      if (selected.has(index)) continue;
      selected.add(index);
      const influences = [];
      for (let i = 0; i < 4; i++) {
        const weight = weights.getComponent(index, i);
        if (weight) influences.push({ offset: joints.getComponent(index, i) * 16, weight });
      }
      const leg = influences.some(m => /Thigh|Shin|Foot/.test(mesh.skeleton.bones[m.offset / 16]!.name));
      // Only the opening gloves change shape. Cache the other bind
      // positions across actors and reapply their bone weights each tick.
      const changes = morphs && (!geometry.morphTargetsRelative || morphs.some(
        m => m.getX(index) || m.getY(index) || m.getZ(index)));
      const bind = changes ? null : new Vector3().fromBufferAttribute(position, index).applyMatrix4(mesh.bindMatrix);
      (groups === body ? result.body : result.edge).push({ index, influences, leg, bind });
    }
  }
  result.edge = result.body.concat(result.edge);
  cache.set(geometry, result);
  return result;
}

export class RaiderSupport {
  private readonly skins;
  private readonly point = new Vector3();
  private readonly bind = new Vector3();
  private readonly delta = new Vector3();

  constructor(model: Object3D, private readonly ground: FallGround, nearEdge: boolean) {
    this.skins = ["Raider_High", "Raider_Low"].flatMap(name => {
      const mesh = model.getObjectByName(name);
      if (!(mesh instanceof SkinnedMesh)) return [];
      const samples = supportSamples(mesh);
      return [{ mesh, samples: nearEdge ? samples.edge : samples.body }];
    });
  }

  fit(pelvis: Bone, origin: Vector3, recheck: boolean, wall?: WorldColliderEntry, compression = 0): number {
    const { delta, point, ground } = this;
    delta.setScalar(0);
    const heightOnly = !ground.solids.length && ground.level;
    pelvis.updateWorldMatrix(true, true);
    for (const { mesh, samples } of this.skins) {
      // Reuse the palette for the whole support cloud. The wrist weights
      // follow the same finger morphs as the visible mesh. Reading the world
      // transforms directly also works between draws and after a teleport.
      mesh.skeleton.update();
      const m = mesh.skeleton.boneMatrices;
      for (const { index, influences, leg, bind } of samples) {
        if (recheck && !leg) continue;
        const { x, y, z } = bind ?? Mesh.prototype.getVertexPosition.call(mesh, index, this.bind).applyMatrix4(mesh.bindMatrix);
        if (heightOnly) {
          // Open flat ground needs only the vertical component of the
          // same skinned samples. Keep the full solve near cover or steps.
          let height = 0;
          for (const { offset: i, weight } of influences) {
            height += weight * (m[i+1]! * x + m[i+5]! * y + m[i+9]! * z + m[i+13]!);
          }
          delta.y = Math.max(delta.y, origin.y - height);
          continue;
        }
        point.setScalar(0);
        for (const { offset: i, weight } of influences) {
          point.x += weight * (m[i]! * x + m[i+4]! * y + m[i+8]! * z + m[i+12]!);
          point.y += weight * (m[i+1]! * x + m[i+5]! * y + m[i+9]! * z + m[i+13]!);
          point.z += weight * (m[i+2]! * x + m[i+6]! * y + m[i+10]! * z + m[i+14]!);
        }
        if (point.y < origin.y + 1) delta.y = Math.max(delta.y, ground.floor(point) - point.y);
        for (const b of ground.solids) {
          if (point.y >= b.maxY || point.y <= b.minY || point.x < b.minX || point.x > b.maxX ||
              point.z < b.minZ || point.z > b.maxZ) continue;
          const x = Math.max(b.minX - origin.x, origin.x - b.maxX);
          const z = Math.max(b.minZ - origin.z, origin.z - b.maxZ);
          const gap = Math.max(x, z);
          const depth = x > z ? (origin.x < b.minX ? point.x - b.minX : b.maxX - point.x)
            : (origin.z < b.minZ ? point.z - b.minZ : b.maxZ - point.z);
          if (gap < 0) {
            delta.y = Math.max(delta.y, b.maxY - point.y);
            continue;
          }
          // At the lip, a point can be equally far inside both planes.
          // Fade the secondary correction through the corner so crossing
          // the diagonal cannot switch the whole body between two axes.
          const rise = b.maxY - point.y;
          const push = Math.min(depth, Math.max(0, 2 * rise - depth)) - (b === wall ? compression : 0);
          delta.y = Math.max(delta.y, Math.min(rise, 2 * depth - rise));
          if (x > z && push > Math.abs(delta.x)) {
            delta.x = origin.x < b.minX ? -push : push;
          } else if (x <= z && push > Math.abs(delta.z)) {
            delta.z = origin.z < b.minZ ? -push : push;
          }
        }
      }
    }
    // Leave a few millimetres of compression in soft clothing.
    delta.y = Math.max(0, delta.y - .004);
    if (delta.lengthSq() < 1e-8) return 0;
    pelvis.getWorldPosition(point).add(delta);
    pelvis.position.copy(pelvis.parent!.worldToLocal(point));
    pelvis.updateWorldMatrix(false, true);
    return delta.lengthSq();
  }
}
