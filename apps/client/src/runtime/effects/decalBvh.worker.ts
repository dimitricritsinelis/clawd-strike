import { GeometryBvh, type BvhInput } from "./decalSurfaceBvh";

self.onmessage = ({ data }: MessageEvent<Array<BvhInput | null>>) => {
  const transfer: ArrayBuffer[] = [];
  const prepared = data.map(input => {
    const tree = input && GeometryBvh.prepare(input.positions, input.triangleVertices);
    if (tree) {
      for (const array of [tree.positions, tree.triangleVertices, tree.order, tree.nodeBounds, tree.nodeData]) {
        transfer.push(array.buffer as ArrayBuffer);
      }
    }
    return tree;
  });
  self.postMessage(prepared, { transfer });
};
