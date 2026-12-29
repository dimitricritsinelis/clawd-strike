import { BufferAttribute, BufferGeometry, Group, Mesh, type MeshStandardMaterial, type TypedArray } from "three";

// These nine districts are static. Transfer their merged geometry once and
// bind the live wall materials on the main thread, in original draw order.
export type PreparedDistrict = {
  name: string;
  meshes: {
    name: string;
    index: TypedArray;
    attributes: { name: string; array: TypedArray; itemSize: number; normalized: boolean }[];
  }[];
};

export function exportDistricts(root: Group) {
  const transfer: ArrayBuffer[] = [];
  const districts: PreparedDistrict[] = root.children.map(group => ({
    name: group.name,
    meshes: group.children.map(mesh => {
      if (!(mesh instanceof Mesh)) throw new Error("Expected a district mesh");
      const geometry: BufferGeometry = mesh.geometry;
      const index = geometry.getIndex()!.array;
      transfer.push(index.buffer as ArrayBuffer);
      const attributes = Object.entries(geometry.attributes).map(([name, attribute]) => {
        const { array, itemSize, normalized } = attribute;
        transfer.push(array.buffer as ArrayBuffer);
        return { name, array, itemSize, normalized };
      });
      return { name: mesh.name, index, attributes };
    }),
  }));
  return { districts, transfer };
}

export function installDistricts(
  root: Group, districts: PreparedDistrict[], materials: Record<string, MeshStandardMaterial>, names: string[],
): boolean {
  // Only attach a complete result from the same district layout.
  if (districts.length !== names.length || districts.some((district, i) =>
    district.name !== "bazaar-" + names[i] || !district.meshes.length ||
    district.meshes.some(mesh => !materials[mesh.name.slice("r8-".length)]))) return false;
  const groups = districts.map(district => {
    const group = new Group();
    group.name = district.name;
    for (const { name, index, attributes } of district.meshes) {
      const material = materials[name.slice("r8-".length)]!;
      const geometry = new BufferGeometry();
      geometry.setIndex(new BufferAttribute(index, 1));
      for (const { name, array, itemSize, normalized } of attributes) {
        geometry.setAttribute(name, new BufferAttribute(array, itemSize, normalized));
      }
      geometry.computeBoundingSphere();
      const mesh = new Mesh(geometry, material);
      mesh.name = name;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.userData.renderOnly = true;
      group.add(mesh);
    }
    return group;
  });
  root.add(...groups);
  return true;
}

// Scope the result to this warmup's wall library. Never block map assembly:
// a slow worker, an unavailable worker or a failed import uses the normal path.
const pending = new WeakMap<object, () => PreparedDistrict[] | undefined>();

export function prepareDistricts(owner: object, signal: AbortSignal, start: () => Worker) {
  if (signal.aborted) return;
  let worker: Worker;
  try {
    worker = start();
  } catch {
    return;
  }
  let result: PreparedDistrict[] | undefined;
  function dispose() {
    worker.onmessage = null;
    worker.terminate();
    pending.delete(owner);
    signal.removeEventListener("abort", dispose);
    result = undefined;
  }
  worker.onmessage = ({ data }: MessageEvent<PreparedDistrict[]>) => {
    result = data;
    worker.terminate();
  };
  worker.onerror = event => {
    event.preventDefault();
    dispose();
  };
  worker.onmessageerror = dispose;
  signal.addEventListener("abort", dispose, { once: true });
  pending.set(owner, () => {
    const ready = result;
    dispose();
    return ready;
  });
  return dispose;
}

export function takeDistricts(owner: object | null) {
  return owner ? pending.get(owner)?.() : undefined;
}
