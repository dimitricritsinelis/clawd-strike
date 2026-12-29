import { Group, MeshStandardMaterial } from "three";
import { buildDistricts } from "./buildDistricts";
import { exportDistricts } from "./districtGeometry";

// Vite module worker. Keep the same checked Three.js builders as the browser
// path, with no renderer, texture requests or DOM-dependent material library.
const root = new Group();
const plain = () => new MeshStandardMaterial();
buildDistricts(root, { std: plain, packed: plain }, plain(), "all");
const { districts, transfer } = exportDistricts(root);
self.postMessage(districts, { transfer });
