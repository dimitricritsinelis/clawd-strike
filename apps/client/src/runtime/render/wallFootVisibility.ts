import {
  Box3, DoubleSide, Frustum, InstancedMesh, Matrix4, Mesh, MeshPhysicalMaterial, MeshStandardMaterial,
  Plane, SkinnedMesh, Vector3, type Object3D, type PerspectiveCamera, type WebGLRenderer,
} from "three";
import type { BuildSteps } from "../map/world/sceneBuild";

type Wall = {
  mesh: Mesh;
  a: Vector3;
  b: Vector3;
  c: Vector3;
  face: Plane;
  bounds: Box3;
};

function solid(mesh: Mesh): boolean {
  const m = mesh.material;
  return m instanceof MeshStandardMaterial && m.visible && m.side === DoubleSide
    && m.depthWrite && m.depthTest && m.colorWrite && m.opacity === 1 && !m.transparent
    && !m.alphaTest && !m.alphaMap && !m.alphaHash && !m.wireframe && !m.displacementMap
    && !m.clippingPlanes && !m.polygonOffset && !(m instanceof MeshPhysicalMaterial && m.transmission);
}

function visible(mesh: Mesh): boolean {
  for (let node: Object3D | null = mesh; node; node = node.parent) {
    if (!node.visible) return false;
  }
  return solid(mesh);
}

// Use only the opaque masonry of the installed facades. Their broad faces
// hide whole streets. Collision boxes can span gaps in the visible masonry.
function* collectWalls(root: Object3D): BuildSteps<Wall[]> {
  const meshes: Mesh[] = [];
  root.traverseVisible(node => {
    if (!(node instanceof Mesh) || node instanceof InstancedMesh || node instanceof SkinnedMesh) return;
    if (!node.morphTargetInfluences && solid(node)
      && /^bz\d+_.*(sand|plaster|stone|_red|pale_lime)/.test(node.material.name)) meshes.push(node);
  });
  const walls: Wall[] = [];
  const a = new Vector3(), b = new Vector3(), c = new Vector3();
  const normal = new Vector3(), edge = new Vector3();
  for (const mesh of meshes) {
    yield;
    const { index, drawRange } = mesh.geometry;
    const positions = mesh.geometry.getAttribute("position");
    const end = Math.min(index?.count ?? positions.count, drawRange.start + drawRange.count);
    for (let i = drawRange.start; i + 2 < end; i += 3) {
      a.fromBufferAttribute(positions, index?.getX(i) ?? i).applyMatrix4(mesh.matrixWorld);
      b.fromBufferAttribute(positions, index?.getX(i + 1) ?? i + 1).applyMatrix4(mesh.matrixWorld);
      c.fromBufferAttribute(positions, index?.getX(i + 2) ?? i + 2).applyMatrix4(mesh.matrixWorld);
      if (Math.min(a.y, b.y, c.y) > 2) continue;
      normal.subVectors(b, a).cross(edge.subVectors(c, a));
      // Vertical triangles of at least 2 m². Keep each face separate so a
      // door or a clipped triangle can never turn into a solid rectangle.
      if (Math.abs(normal.y) > 1e-4 || normal.lengthSq() < 16) continue;
      walls.push({
        mesh, a: a.clone(), b: b.clone(), c: c.clone(),
        face: new Plane().setFromCoplanarPoints(a, b, c),
        bounds: new Box3().setFromPoints([a, b, c]),
      });
    }
  }
  return walls;
}

type Goods = { object: Object3D; bounds: Box3; center: Vector3; half: Vector3 };

// Test the nearest corner of the entire padded box against the plane.
function inside(plane: Plane, side: number, { center, half }: Goods): boolean {
  const { x, y, z } = plane.normal;
  return side * plane.distanceToPoint(center) > Math.abs(x) * half.x + Math.abs(y) * half.y + Math.abs(z) * half.z;
}

export type WallFootVisibility = {
  beforeDraw: (camera: PerspectiveCamera, shadows: Pick<WebGLRenderer["shadowMap"], "enabled" | "autoUpdate" | "needsUpdate">) => void;
  restore: () => void;
};

export function* buildWallFootVisibility(root: Object3D, props: Object3D | null): BuildSteps<WallFootVisibility | null> {
  const goods = props?.getObjectByName("r8-clutter")?.children.filter(o => o.userData.renderOnly === true);
  if (!goods?.length) return null;
  const walls = yield* collectWalls(root);
  if (!walls.length) return null;
  const targets = goods.map(object => {
    const bounds = new Box3().setFromObject(object).expandByScalar(0.02);
    return { object, bounds, center: bounds.getCenter(new Vector3()), half: bounds.getSize(new Vector3()).multiplyScalar(0.5) };
  });
  // Long, narrow section meshes can pass Three's bounding sphere test
  // even when the whole storefront is behind the camera. Only this fixed,
  // rigid layer has immutable world bounds. Exclude wind and animated props.
  const facades: { object: Mesh; bounds: Box3 }[] = [];
  root.getObjectByName("map-section-models")?.traverseVisible(object => {
    if (!(object instanceof Mesh) || object instanceof InstancedMesh || object instanceof SkinnedMesh ||
        object.children.length || object.morphTargetInfluences || !object.frustumCulled ||
        !(object.material instanceof MeshStandardMaterial) || object.material.displacementMap) return;
    facades.push({ object, bounds: new Box3().setFromObject(object).expandByScalar(0.02) });
  });
  const frustum = new Frustum(), projection = new Matrix4(), eye = new Vector3();
  const ab = new Plane(), bc = new Plane(), ca = new Plane();
  const candidates: Goods[] = [];
  const hidden: Object3D[] = [];
  return {
    beforeDraw(camera, shadows) {
      // A shadow refresh sees every caster, including those behind the player.
      if (shadows.enabled && (shadows.autoUpdate || shadows.needsUpdate)) return;
      camera.updateMatrixWorld();
      eye.setFromMatrixPosition(camera.matrixWorld);
      frustum.setFromProjectionMatrix(projection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
      for (const { object, bounds } of facades) {
        if (object.visible && !frustum.intersectsBox(bounds)) {
          object.visible = false;
          hidden.push(object);
        }
      }
      candidates.length = 0;
      for (const target of targets) {
        if (target.object.visible && frustum.intersectsBox(target.bounds)) candidates.push(target);
      }
      // Keep walls that intersect the camera's near plane out of the test.
      const p = camera.projectionMatrix.elements;
      const near = camera.near * Math.hypot(1, (1 + Math.abs(p[8])) / p[0], (1 + Math.abs(p[9])) / p[5]);
      for (const { mesh, face, bounds, a, b, c } of walls) {
        if (!candidates.length) break;
        const distance = face.distanceToPoint(eye);
        if (Math.abs(distance) <= near || !frustum.intersectsBox(bounds) || !camera.layers.test(mesh.layers)) continue;
        // Behind the wall and strictly inside the three planes through its
        // edges and the eye. A partially visible prop keeps its full mesh.
        const side = distance < 0 ? 1 : -1;
        ab.setFromCoplanarPoints(eye, a, b);
        bc.setFromCoplanarPoints(eye, b, c);
        ca.setFromCoplanarPoints(eye, c, a);
        for (let i = candidates.length - 1; i >= 0; i--) {
          const target = candidates[i]!;
          if (inside(face, side, target) && inside(ab, side, target) && inside(bc, side, target) && inside(ca, side, target)) {
            if (!visible(mesh)) break;
            target.object.visible = false;
            hidden.push(target.object);
            candidates[i] = candidates[candidates.length - 1]!;
            candidates.pop();
          }
        }
      }
    },
    restore() {
      for (const object of hidden) object.visible = true;
      hidden.length = 0;
    },
  };
}
