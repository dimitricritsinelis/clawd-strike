import { Mesh, MeshPhysicalMaterial, MeshStandardMaterial, type Object3D, Vector3, Vector4 } from "three";

// The trim atlas is shared. Keep the authored grain, seams and roughness
// variations under distinct surface responses for suede, rubber and binding.
type Finish = {
  roughness: number;
  normal: number;
  sheen?: number;
  specular?: number;
};
const KNIT: Finish = { roughness: .94, normal: 1.10, sheen: .03, specular: .35 };
const TEXTILES: Record<string, Finish> = {
  "Urban Breacher glove": KNIT,
  "Right Urban Breacher glove": KNIT,
  "Graphite suede reinforcement": { roughness: .92, normal: 1.03, sheen: .025, specular: .32 },
  "Moulded knuckle guard": { roughness: .88, normal: .88 },
  "Navy rolled binding": { roughness: .92, normal: 1, sheen: .025, specular: .4 },
  "Saddle leather closure": { roughness: .87, normal: 1.12, sheen: .028, specular: .48 },
  "Khaki ripstop sleeve": { roughness: .96, normal: 1.22, sheen: .04, specular: .4 },
};

// Add a soft, local contact shadow to the nearby surfaces. The skinned hand
// follows its animation, including interruptions, without a second grip clock
// or a screen-space pass. Radius includes the falloff in view-space metres.
const CONTACTS = [
  ["L_thumb02", .031], ["L_thumb03", .030], ["L_f_index03", .025],
  ["L_f_middle03", .025], ["L_f_ring02", .028], ["L_f_index01", .039],
  ["R_thumb03", .031], ["R_f_middle03", .029], ["R_f_ring03", .028],
  ["R_f_pinky03", .026], ["R_f_index02", .023],
] as const;

function installContactShade(root: Object3D, materials: MeshStandardMaterial[]): void {
  const bones = CONTACTS.map(([name, radius]) => {
    const bone = root.getObjectByName(name);
    if (!bone) throw new Error(`Missing glove joint for contact shading: ${name}`);
    return { bone, falloff: 1 / (radius * radius) };
  });
  const centres = bones.map(() => new Vector4());
  const point = new Vector3();
  for (const material of materials) {
    material.onBeforeRender = (_renderer, _scene, camera) => {
      for (let i = 0; i < bones.length; i++) {
        const { bone, falloff } = bones[i]!;
        point.setFromMatrixPosition(bone.matrixWorld).applyMatrix4(camera.matrixWorldInverse);
        centres[i]!.set(point.x, point.y, point.z, falloff);
      }
    };
    material.customProgramCacheKey = () => "ak47-contact-shade";
    material.onBeforeCompile = shader => {
      shader.uniforms.handContacts = { value: centres };
      shader.fragmentShader = `uniform vec4 handContacts[${bones.length}];\n` + shader.fragmentShader.replace(
        "#include <opaque_fragment>",
        `float contact = 0.0;
        for (int i = 0; i < ${bones.length}; ++i) {
          vec3 delta = handContacts[i].xyz + vViewPosition;
          float proximity = max(0.0, 1.0 - dot(delta, delta) * handContacts[i].w);
          contact = max(contact, proximity * proximity);
        }
        outgoingLight *= 1.0 - 0.72 * contact;
        #include <opaque_fragment>`,
      );
    };
  }
}

/** Finishes the imported materials in place, preserving the glove's idle AO hook. */
export function applyFirstPersonFinish(root: Object3D) {
  const unique = new Set<MeshStandardMaterial>();
  let leather: MeshStandardMaterial | undefined;
  root.traverse(object => {
    if (!(object instanceof Mesh)) return;
    // The donor shares one material between palm and back. Separate their
    // specular response without duplicating any textures or changing the UVs.
    if (object.name.endsWith("Dorsal_reinforcement") && object.material instanceof MeshStandardMaterial) {
      leather ??= object.material.clone();
      object.material = leather;
    }
    for (const material of Array.isArray(object.material) ? object.material : [object.material]) {
      if (material instanceof MeshStandardMaterial) unique.add(material);
    }
  });
  const heldSurfaces: MeshStandardMaterial[] = [];
  const clothing: MeshStandardMaterial[] = [];
  for (const material of unique) {
    const cloth = TEXTILES[material.name];
    if (cloth) {
      clothing.push(material);
      material.roughness = material === leather ? .69 : cloth.roughness;
      material.normalScale.setScalar(cloth.normal);
      if (material instanceof MeshPhysicalMaterial && cloth.sheen !== undefined) {
        material.sheenColor.setScalar(cloth.sheen);
        material.sheenRoughness = .56;
        material.specularIntensity = material === leather ? .8 : cloth.specular ?? 1;
      }
    } else if (material.name === "Brushed graphite panel" || material.name === "Satin graphite trim") {
      material.metalness = .72;
      material.color.setRGB(1.15, 1.16, 1.18);
      material.roughness = 1;
      material.normalScale.setScalar(.86);
      heldSurfaces.push(material);
    } else if (material.name === "Material_44") {
      material.metalness = .79;
      material.roughness = 1.02;
      material.normalScale.setScalar(.81);
      heldSurfaces.push(material);
    } else if (material.name === "Oiled walnut handguard") {
      material.color.setRGB(1.11, .88, .70);
      material.roughness = 1;
      material.normalScale.setScalar(.94);
      heldSurfaces.push(material);
    } else if (material.name === "Waxed flax stitching" || material.name === "Olive topstitch thread") {
      clothing.push(material);
      material.color.setHex(material.name === "Waxed flax stitching" ? 0x686b6d : 0x58636b);
    }
  }
  installContactShade(root, heldSurfaces);
  return { heldSurfaces, clothing };
}
