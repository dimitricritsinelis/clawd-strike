import {
  BufferAttribute, Color, Mesh, MeshPhysicalMaterial, MeshStandardMaterial, Vector3, Vector4,
  type BufferGeometry, type Object3D, type Texture,
} from "three";

// The trim atlas is shared. Keep the authored grain, seams and roughness
// variations under distinct surface responses for suede, rubber and binding.
type Finish = {
  roughness: number;
  normal: number;
  sheen?: number;
  specular?: number;
};
const KNIT: Finish = { roughness: .89, normal: 1.28, sheen: .035, specular: .38 };
const TEXTILES: Record<string, Finish> = {
  "Urban Breacher glove": KNIT,
  "Right Urban Breacher glove": KNIT,
  "Graphite suede reinforcement": { roughness: .87, normal: 1.21, sheen: .046, specular: .39 },
  "Moulded knuckle guard": { roughness: .88, normal: .88 },
  "Navy rolled binding": { roughness: .92, normal: 1, sheen: .025, specular: .4 },
  "Saddle leather closure": { roughness: .87, normal: 1.12, sheen: .028, specular: .48 },
  "Khaki ripstop sleeve": { roughness: .96, normal: 1.22, sheen: .04, specular: .4 },
};

// Estimate signed curvature in the relaxed cloth. Raised folds catch the
// light and wear smooth, while the valleys retain some occlusion even in
// shade. One signed byte per vertex travels with the existing skin.
function weaveFolds(geometry: BufferGeometry): void {
  const index = geometry.index;
  if (!index || geometry.hasAttribute("clothFold")) return;
  const p = geometry.getAttribute("position"), n = geometry.getAttribute("normal");
  const weight = new Uint16Array(p.count), sum = new Float32Array(p.count);
  const edge = new Vector3(), change = new Vector3(), temp = new Vector3();
  for (let i = 0; i < index.count; i++) {
    const a = index.getX(i), b = index.getX(i % 3 === 2 ? i - 2 : i + 1);
    edge.fromBufferAttribute(p, a).sub(temp.fromBufferAttribute(p, b)).multiplyScalar(1000);
    change.fromBufferAttribute(n, a).sub(temp.fromBufferAttribute(n, b));
    const curvature = edge.dot(change) / Math.max(1, edge.lengthSq());
    sum[a]! += curvature;
    sum[b]! += curvature;
    weight[a]!++;
    weight[b]!++;
  }
  const folds = new Int8Array(p.count);
  for (let i = 0; i < folds.length; i++) {
    const curve = sum[i]! / Math.max(1, weight[i]!);
    folds[i] = Math.round(127 * Math.tanh(10 * (curve - .017)));
  }
  geometry.setAttribute("clothFold", new BufferAttribute(folds, 1, true));
}

// Add a soft, local contact shadow to the nearby surfaces. The skinned hand
// follows its animation, including interruptions, without a second grip clock
// or a screen-space pass. Radius includes the falloff in view-space metres.
const CONTACTS = [
  // Joint centres can sit a full phalanx away from the surface. Use the
  // exported grip pads on the fingertips, keeping the joints at the web.
  ["L_thumb02", .038], ["L_thumb03", .033], ["GripContact_thumb", .023],
  ["GripContact_f_index", .025], ["GripContact_f_middle", .023],
  ["GripContact_f_ring", .023], ["GripContact_f_pinky", .021], ["L_f_index01", .039],
  ["R_thumb03", .031], ["R_f_middle03", .029], ["R_f_ring03", .028],
  ["R_f_pinky03", .026], ["R_f_index02", .023],
] as const;

export function installContactShade(root: Object3D, materials: MeshStandardMaterial[]): void {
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
        outgoingLight *= 1.0 - 0.83 * contact;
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
      if (!(material instanceof MeshStandardMaterial)) continue;
      if (TEXTILES[material.name]) weaveFolds(object.geometry);
      unique.add(material);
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
      material.metalness = .93;
      material.color.setRGB(1.06, 1.10, 1.15);
      material.roughness = material.name === "Satin graphite trim" ? .83 : .92;
      material.normalScale.setScalar(.72);
      heldSurfaces.push(material);
    } else if (material.name === "Material_44") {
      material.metalness = .92;
      material.roughness = .86;
      material.normalScale.setScalar(.81);
      heldSurfaces.push(material);
    } else if (material.name === "Oiled walnut handguard") {
      material.color.setRGB(.96, .91, .77);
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

/** The cinch occupies its own cylindrical island at u > .55. Shade along
 * that grain so ribs and the wide olive tab follow the animated wrist. */
const WEAVE = /* glsl */ `
  if (vMapUv.x > .55) {
    float rib = cos(6.2831853 * vMapUv.y * 68.);
    float edge = smoothstep(.558, .567, vMapUv.x) * (1. - smoothstep(.642, .649, vMapUv.x));
    float tab = step(.573, vMapUv.x) * step(vMapUv.x, .635)
              * step(.21, vMapUv.y) * step(vMapUv.y, .81);
    cloth *= mix(.46, .83, edge) * (1. + rib * (compact ? .29 : .08));
    if (!compact) cloth *= 1. + .49 * tab;
  } else if (!compact) {
    vec2 fiber = vMapUv * 112.;
    vec2 seam = smoothstep(vec2(.38), vec2(.49), abs(fract(fiber) - .5));
    vec2 visible = 1. - smoothstep(vec2(.18), vec2(.45), fwidth(fiber));
    cloth *= 1. - .18 * dot(visible, seam);
  }`;

const FABRICS: Record<string, readonly [number, number]> = {
  "Urban Breacher glove": [0x806344, 0x3c454a],
  "Right Urban Breacher glove": [0x806344, 0x3c454a],
  "Graphite suede reinforcement": [0x513b28, 0x21282c],
  "Moulded knuckle guard": [0x332e26, 0x171b1d],
  "Navy rolled binding": [0x4c3e2c, 0x151a22],
  "Saddle leather closure": [0x4a452a, 0x262c32],
  "Khaki ripstop sleeve": [0x41442c, 0x25303c],
  "Olive topstitch thread": [0x827b53, 0x474e53],
  "Waxed flax stitching": [0x9e7e50, 0x56595a],
};

// Cuff and glove share the knit map. Only the cuff occupies this island.
// Put the end of the tab toward the camera and darken under the binding.
const CUFF = /* glsl */ `
  if (vMapUv.x > .74) {
    vec2 uv = vec2((vMapUv.x - .75) * 10., vMapUv.y);
    float rib = cos(6.2831853 * uv.y * 68.);
    float edge = smoothstep(.0, .1, uv.x) * (1. - smoothstep(.9, 1., uv.x));
    if (compact) {
      cloth *= (.51 + .19 * rib) * (.54 + .46 * edge);
      float piping = 1. - smoothstep(.016, .032, abs(uv.x - .22));
      cloth = mix(cloth, vec3(.22, .11, .035) * (.68 + .13 * rib), piping);
    } else {
      cloth *= vec3(.34, .42, .32) * (.8 + .13 * rib);
      float tab = step(.07, uv.x) * step(uv.x, .94) * step(.23, uv.y) * step(uv.y, .82);
      float seam = step(.855, uv.x) + step(uv.x, .15);
      float thread = step(.4, fract(uv.y * 78.));
      cloth *= 1. + tab * (.56 + .72 * seam * thread);
    }
  }`;

// Coordinates on the relaxed hand. Keep the pressure ribs and pull tab
// attached across the atlas cuts as the thumb opens and the wrist twists.
const PALM = /* glsl */ `
  if (compact) {
    float across = abs(restHand.x) + .37 * restHand.z;
    float pressure = smoothstep(-8., 4., across) * (1. - smoothstep(29., 43., across));
    float band = restHand.z - .36 * abs(restHand.x);
    float mask = smoothstep(-99., -91., band) * (1. - smoothstep(-47., -41., band));
    float groove = abs(fract(band / 12.) - .5);
    float flank = 1. - smoothstep(.29, .39, groove);
    cloth *= 1. - pressure * mask * (.63 * flank - .22 * smoothstep(.39, .48, groove));
  }`;
const CLOSURE = /* glsl */ `
  if (compact) {
    float band = abs(restHand.x) - .41 * restHand.z;
    float tabMask = smoothstep(7., 9., band) * (1. - smoothstep(19., 21., band));
    float bar = 1. - smoothstep(.18, .31, abs(fract(band / 4.) - .5));
    cloth = mix(cloth, vec3(.26, .094, .022) * (.59 + sqrt(value)), tabMask * bar);
  }`;

export function fitUniform(clothing: MeshStandardMaterial[], grain: Texture) {
  const kit = { value: 0 };
  for (const material of clothing) {
    const colours = FABRICS[material.name];
    if (!colours) continue;
    const compile = material.onBeforeCompile;
    const sleeve = material.name === "Khaki ripstop sleeve";
    const cuff = material.name.endsWith("Urban Breacher glove");
    const palm = material.name === "Graphite suede reinforcement";
    const closure = material.name === "Saddle leather closure";
    const key = material.customProgramCacheKey() + "-" + material.name;
    material.customProgramCacheKey = () => key;
    material.onBeforeCompile = (shader, renderer) => {
      compile.call(material, shader, renderer);
      shader.uniforms.uniformKit = kit;
      shader.uniforms.oliveFabric = { value: new Color(colours[0]) };
      shader.uniforms.graphiteFabric = { value: new Color(colours[1]) };
      if (TEXTILES[material.name] && material.map) {
        shader.uniforms.fabricGrain = { value: grain };
        shader.vertexShader = "attribute float clothFold; varying float vFold;\n" + shader.vertexShader.replace(
          "#include <begin_vertex>", "#include <begin_vertex>\nvFold = clothFold;");
        shader.fragmentShader = "varying float vFold; uniform sampler2D fabricGrain;\n" + shader.fragmentShader.replace(
          "#include <roughnessmap_fragment>", `
          #include <roughnessmap_fragment>
          // Sample the existing filtered micrograin along the textile UVs.
          // Keep the thread brighter on raised ridges and quiet in creases.
          vec3 yarn = texture2D(fabricGrain, vMapUv * ${sleeve ? "1.32" : cuff ? ".96" : ".45"}).rgb - .5;
          float nap = dot(yarn, vec3(.33,.12,.48));
          float valley = max(0.,-vFold);
          float crest = max(0.,vFold);
          diffuseColor.rgb *= 1. + nap - .50 * valley + .26 * crest;
          roughnessFactor = clamp(roughnessFactor + .08 * valley - .12 * crest + .22 * nap, .38, .98);
        `);
      }
      if (palm || closure) {
        shader.vertexShader = "varying vec3 restHand;\n" + shader.vertexShader.replace(
          "#include <begin_vertex>", "#include <begin_vertex>\nrestHand = position * 1000.;");
        shader.fragmentShader = "varying vec3 restHand;\n" + shader.fragmentShader;
      }
      shader.fragmentShader = "uniform float uniformKit; uniform vec3 oliveFabric, graphiteFabric;\n"
        + shader.fragmentShader.replace("#include <map_fragment>", `
        #include <map_fragment>
        if (uniformKit > .5) {
          bool compact = uniformKit > 1.5;
          float value = dot(diffuseColor.rgb, vec3(.21,.72,.07));
          vec3 cloth = compact ? graphiteFabric : oliveFabric;
          #ifdef USE_MAP
            // Preserve the original relief and dye variation in light suede.
            float response = compact ? .12 + 4.9 * pow(value,.64) : .09 + 7.4 * pow(value,.71);
            cloth *= clamp(response, .26, 1.48);
            ${sleeve ? WEAVE : cuff ? CUFF : palm ? PALM : closure ? CLOSURE : ""}
          #endif
          diffuseColor.rgb = cloth;
        }
        ${palm ? `
          // Compressed suede loses nap where the thumb rolls into the web.
          // Work in the relaxed glove frame so the crease stays sewn to it.
          vec2 pad = vec2(abs(restHand.x), restHand.z);
          float heel = 1. - smoothstep(.45, 1., length((pad - vec2(24., -31.)) / vec2(21., 31.)));
          float thumb = smoothstep(39., 66., pad.x);
          float press = max(thumb, heel);
          diffuseColor.rgb *= .88 + .29 * press;
        ` : ""}`);
      if (palm) {
        shader.fragmentShader = shader.fragmentShader.replace("#include <roughnessmap_fragment>",
          "#include <roughnessmap_fragment>\nroughnessFactor = clamp(roughnessFactor - .16 * press, .41, .96);");
      }
    };
  }
  return kit;
}
