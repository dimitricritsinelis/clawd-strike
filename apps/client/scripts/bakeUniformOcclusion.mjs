// Run with node --import tsx apps/client/scripts/bakeUniformOcclusion.mjs
// Keep the hands and soles on their authored AO. Uniform vertices are in
// bind space, so this works independently of body pose and clip selection.
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { Box3, Ray, Texture, Triangle, Vector3 } from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { buildBrazilian } from "../src/runtime/enemies/BrazilianUniform.ts";
import { buildBritish } from "../src/runtime/enemies/BritishUniform.ts";

const limit = .115; // same local radius as wardrobe.py
const point = new Vector3();
const ray = new Ray();

// Split the mesh once so the ray work scales with local detail.
function partition(tris) {
  const box = new Box3();
  for (const t of tris) box.expandByPoint(t.a).expandByPoint(t.b).expandByPoint(t.c);
  if (tris.length < 10) return { box, tris };
  const dim = box.getSize(point);
  const axis = dim.x > dim.y && dim.x > dim.z ? "x" : dim.y > dim.z ? "y" : "z";
  const center = t => t.a[axis] + t.b[axis] + t.c[axis];
  tris.sort((a,b) => center(a)-center(b));
  const half = tris.length >> 1;
  return { box, left: partition(tris.slice(0,half)), right: partition(tris.slice(half)) };
}

function cast(tree, max) {
  if (tree.box.distanceToPoint(ray.origin) >= max || !ray.intersectsBox(tree.box)) return max;
  if (!tree.tris) return cast(tree.left, cast(tree.right, max));
  for (const {a,b,c} of tree.tris) {
    if (ray.intersectTriangle(a,b,c,false,point)) max = Math.min(max,ray.origin.distanceTo(point));
  }
  return max;
}

function bake(geo) {
  const p = geo.getAttribute("position"), n = geo.getAttribute("normal");
  const index = geo.index.array;
  const v = Array.from({length:p.count}, (_,i) => new Vector3().fromBufferAttribute(p,i));
  const tris = [];
  const start = geo.userData.donorCount;
  for (let i=0;i<index.length;i+=3) {
    if (index[i] >= start) tris.push(new Triangle(v[index[i]],v[index[i+1]],v[index[i+2]]));
  }
  const bounds = partition(tris);
  const samples = Array.from({length:64},(_,i) => {
    const r = Math.sqrt((i+.5)/64), a = 2.39996323*i;
    return [r*Math.cos(a),r*Math.sin(a),Math.sqrt(1-r*r)];
  });
  const bytes = Buffer.alloc(p.count-start);
  const N = new Vector3(), U = new Vector3(), V = new Vector3();
  for (let i=start; i<p.count; i++) {
    N.fromBufferAttribute(n,i).normalize();
    U.set(0,1,0);
    if (Math.abs(N.y)>.95) U.set(1,0,0);
    U.cross(N).normalize();
    V.crossVectors(N,U);
    ray.origin.copy(v[i]).addScaledVector(N,.0015);
    let blocked = 0;
    if (N.lengthSq() > 0) for (const [u,w,h] of samples) {
      ray.direction.copy(N).multiplyScalar(h).addScaledVector(U,u).addScaledVector(V,w);
      blocked += (1-cast(bounds,limit)/limit)**2;
    }
    bytes[i-start] = Math.round(255*(1-blocked/samples.length));
  }
  const hash = createHash("sha256");
  for (const data of [p.array,n.array,index]) hash.update(data);
  return { shape: hash.digest("hex"), ambient: bytes.toString("base64") };
}

const file = new URL("../public/assets/models/characters/enemy_raider_next/raider.glb",import.meta.url);
const loader = new GLTFLoader().register(()=>({name:"GeometryOnly",loadTexture:async()=>new Texture()}));
const {scene} = await loader.parseAsync(Uint8Array.from(await readFile(file)).buffer,"");
const result={};
for (const [squad,build] of [["british",buildBritish],["brazilian",buildBrazilian]]) {
  result[squad]={};
  for (const tier of ["High","Low"]) {
    const g = build(scene.getObjectByName("Raider_"+tier));
    result[squad][tier]=bake(g);
    console.log(squad,tier,g.getAttribute("position").count-g.userData.donorCount,"samples");
  }
}
await writeFile(new URL("../src/runtime/enemies/uniformOcclusion.json",import.meta.url),JSON.stringify(result)+"\n");
