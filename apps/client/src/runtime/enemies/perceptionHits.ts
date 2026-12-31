import {
  Box3, BufferAttribute, Matrix4, Mesh, Ray, Raycaster, SkinnedMesh, Sphere, Vector3,
  type BufferGeometry, type Intersection,
} from "three";

// An indexed Raider shares vertices between faces. Use Three's own posed
// positions at full precision, once per vertex per synchronous observation.
// Neither hits nor visibility survive between rays. A new observation always
// samples the current pose, even when the spectator has stopped drawing.
class PerceptionSkin extends SkinnedMesh {
  private readonly poses = new WeakMap<SkinnedMesh, Pose>();
  private currentPose: Pose | undefined;
  private observation = 0;
  private source!: SkinnedMesh;

  sample(source: SkinnedMesh, raycaster: Raycaster, hits: Intersection[], observation: number) {
    this.observation = observation;
    this.currentPose = undefined;
    this.source = source;
    this.geometry = source.geometry;
    this.material = source.material;
    this.matrixWorld.copy(source.matrixWorld);
    // Keep Three's usual lazy sphere, including on rigs with frustum culling off.
    if (!source.boundingSphere) source.computeBoundingSphere();
    this.boundingSphere = source.boundingSphere;
    this.boundingBox = source.boundingBox;
    this.raycast(raycaster, hits);
  }

  private samplePose(): Pose {
    // Most actors miss the bounding sphere check. Allocate scratch only for
    // the meshes whose triangles Three actually visits.
    const count = this.geometry.getAttribute("position").count;
    let pose = this.poses.get(this.source);
    if (!pose || pose.sampled.length < count) {
      pose = { positions: new Float64Array(count * 3), sampled: new Uint8Array(count), observation: this.observation };
      this.poses.set(this.source, pose);
    } else if (pose.observation !== this.observation) {
      pose.sampled.fill(0);
      pose.observation = this.observation;
    }
    return pose;
  }

  override getVertexPosition(index: number, target: Vector3) {
    const pose = this.currentPose ??= this.samplePose();
    if (pose.sampled[index]) return target.fromArray(pose.positions, index * 3);
    this.source.getVertexPosition(index, target).toArray(pose.positions, index * 3);
    pose.sampled[index] = 1;
    return target;
  }
}

type Pose = { observation: number; positions: Float64Array; sampled: Uint8Array };

// Merged scenery has huge bounds. Consecutive triangles typically belong to
// the same detail. Cache only their local boxes, never visibility or hits.
const RUN = 64 * 3;
const runs = new WeakMap<BufferGeometry, {
  position: BufferAttribute; version: number; index: BufferAttribute | null;
  indexVersion: number | undefined; boxes: Box3[];
}>();
const local = new Ray();
const inverse = new Matrix4();
const sphere = new Sphere();
const vertex = new Vector3();

function runBounds(geometry: BufferGeometry, position: BufferAttribute) {
  const { index } = geometry;
  const cached = runs.get(geometry);
  if (cached && cached.position === position && cached.version === position.version
    && cached.index === index && cached.indexVersion === index?.version) return cached.boxes;
  const boxes: Box3[] = [];
  const count = (index ?? position).count;
  const vertices = position.array;
  const indices = index?.array;
  for (let start = 0; start < count; start += RUN) {
    const box = new Box3();
    const end = Math.min(start + RUN, count);
    for (let i = start; i < end; i++) {
      box.expandByPoint(vertex.fromArray(vertices, (indices ? indices[i]! : i) * 3));
    }
    boxes.push(box.expandByScalar(1e-6));
  }
  runs.set(geometry, { position, version: position.version, index, indexVersion: index?.version, boxes });
  return boxes;
}

export class PerceptionRaycaster extends Raycaster {
  private readonly subset = new Mesh();
  private readonly skin = new PerceptionSkin();
  private observation = 0;

  /** Share exact vertex samples only across the rays of this observation. */
  beginObservation(): number {
    return ++this.observation;
  }

  // Keep native sides, draw ranges, equal-depth ordering and custom raycasts.
  // Scratch meshes are never added to the scene or returned to the caller.
  perceptionHits(meshes: Mesh[], observation = this.beginObservation()) {
    const hits: Intersection[] = [];
    for (const mesh of meshes) {
      if (!mesh.layers.test(this.layers)) continue;
      const first = hits.length;
      if (mesh instanceof SkinnedMesh && mesh.raycast === SkinnedMesh.prototype.raycast && mesh.geometry.index) {
        this.skin.sample(mesh, this, hits, observation);
      } else if (!this.castRuns(mesh, hits)) {
        mesh.raycast(this, hits);
        continue;
      }
      for (let i = first; i < hits.length; i++) hits[i]!.object = mesh;
    }
    return hits.sort((a, b) => a.distance - b.distance);
  }

  private castRuns(mesh: Mesh, hits: Intersection[]): boolean {
    const { geometry, material } = mesh;
    const { index, drawRange } = geometry;
    const position = geometry.attributes.position;
    if (mesh.raycast !== Mesh.prototype.raycast || mesh.getVertexPosition !== Mesh.prototype.getVertexPosition
      || Array.isArray(material) || geometry.morphAttributes.position || !(position instanceof BufferAttribute)
      || !(position.array instanceof Float32Array) || position.itemSize !== 3 || index?.normalized
      || drawRange.start % 3 || (index ?? position).count < 4 * RUN || !geometry.boundingSphere) return false;

    sphere.copy(geometry.boundingSphere).applyMatrix4(mesh.matrixWorld);
    local.copy(this.ray).recast(this.near);
    if (!sphere.containsPoint(local.origin) && (!local.intersectSphere(sphere, vertex)
      || local.origin.distanceToSquared(vertex) > (this.far - this.near) ** 2)) return true;
    local.copy(this.ray).applyMatrix4(inverse.copy(mesh.matrixWorld).invert());
    if (geometry.boundingBox && !local.intersectsBox(geometry.boundingBox)) return true;
    const boxes = runBounds(geometry, position);
    const { subset } = this;
    subset.geometry.setIndex(index);
    subset.geometry.setAttribute("position", position);
    subset.geometry.boundingSphere = geometry.boundingSphere;
    subset.matrixWorld.copy(mesh.matrixWorld);
    subset.material = material;
    for (let i = 0; i < boxes.length; i++) {
      if (!local.intersectsBox(boxes[i]!)) continue;
      const start = Math.max(drawRange.start, i * RUN);
      while (boxes[i + 1] && local.intersectsBox(boxes[i + 1]!)) i++;
      const end = Math.min(drawRange.start + drawRange.count, (i + 1) * RUN);
      if (end <= start) continue;
      subset.geometry.setDrawRange(start, end - start);
      subset.raycast(this, hits);
    }
    return true;
  }
}
