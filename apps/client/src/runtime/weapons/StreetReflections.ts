import {
  DataArrayTexture, LinearFilter, LinearMipmapLinearFilter, RepeatWrapping,
  Matrix4, ShaderChunk, Vector2, Vector4, type DirectionalLightShadow, type MeshStandardMaterial,
  type Quaternion, type Texture, type Vector3,
} from "three";
import field from "./bazaarRadiance.json";

// Use all four sides at a courtyard crossing. The fifth nearest point
// sets a support radius so a probe fades to zero before its slot changes.
export class StreetReflections {
  private readonly indices = new Vector4();
  private readonly weights = new Vector4();
  private readonly distances = new Float64Array(5);
  private readonly order = new Uint8Array(5);
  private readonly atlas: DataArrayTexture;
  private readonly exposure = new Vector2(0, 1);
  private readonly shadow = { value: null as Texture | null };
  private readonly sunMatrix = new Matrix4();
  private readonly shadowSize = new Vector2();

  constructor() {
    const { width, height, probes } = field;
    const bytes = new Uint8Array(width * height * 4 * probes.length);
    let k = 0;
    for (const probe of probes) {
      const b = atob(probe.rgb);
      for (let i = 0; i < b.length; i += 3) {
        bytes[k++] = b.charCodeAt(i);
        bytes[k++] = b.charCodeAt(i + 1);
        bytes[k++] = b.charCodeAt(i + 2);
        bytes[k++] = 255;
      }
    }
    const map = this.atlas = new DataArrayTexture(bytes, width, height, probes.length);
    map.name = "Bazaar reflected light";
    map.generateMipmaps = true;
    map.magFilter = LinearFilter;
    map.minFilter = LinearMipmapLinearFilter;
    map.wrapS = RepeatWrapping;
    map.needsUpdate = true;
  }

  // The gun camera has the player's orientation but a local origin.
  // Compose the transform on the CPU, once for the full rig. Borrow the
  // static sun depth without rendering the city into the hand shadow map.
  setShadow(sun: DirectionalLightShadow | null, position: Vector3, rotation: Quaternion): boolean {
    this.shadow.value = sun?.map?.texture ?? null;
    if (!sun || !this.shadow.value) {
      this.shadowSize.setScalar(0);
      return false;
    }
    this.sunMatrix.makeRotationFromQuaternion(rotation).setPosition(position).premultiply(sun.matrix);
    this.shadowSize.copy(sun.mapSize);
    return true;
  }

  update(x: number, z: number, active: boolean, lit: number): void {
    if (!active) {
      this.exposure.set(0, 1);
      return;
    }
    this.exposure.set(.74 + .37 * lit, .66 - .36 * lit);
    const d = this.distances, ids = this.order;
    d.fill(Infinity);
    for (let i = 0; i < field.probes.length; i++) {
      const p = field.probes[i]!;
      const distance = (x - p.x) ** 2 + (z - p.z) ** 2;
      if (distance >= d[4]!) continue;
      let j = 4;
      while (j > 0 && distance < d[j - 1]!) {
        d[j] = d[j - 1]!;
        ids[j] = ids[j - 1]!;
        --j;
      }
      d[j] = distance;
      ids[j] = i;
    }
    this.indices.set(ids[0]!, ids[1]!, ids[2]!, ids[3]!);
    const w = this.weights;
    for (let j = 0; j < 4; j++) {
      w.setComponent(j, (1 - d[j]! / d[4]!) ** 2 / (4 + d[j]!));
    }
    const sum = w.x + w.y + w.z + w.w;
    if (sum > 1e-9) w.multiplyScalar(1 / sum);
    else w.setScalar(.25);
  }

  install(material: MeshStandardMaterial, reflective = true): void {
    const compile = material.onBeforeCompile;
    // GLTFLoader binds the same packed texture to up to three slots.
    // Reuse the filtered roughness sample only for identical UV transforms.
    const packed = !!material.roughnessMap && material.roughnessMap === material.metalnessMap;
    const occlusion = packed && material.roughnessMap === material.aoMap;
    const key = material.customProgramCacheKey() + (reflective ? "-street" : "-canopy")
      + (occlusion ? "-orm" : packed ? "-rm" : "");
    material.customProgramCacheKey = () => key;
    material.onBeforeCompile = (shader, renderer) => {
      compile.call(material, shader, renderer);
      if (packed) {
        // The glove also reads the blue channel for its animated grip shadow.
        shader.fragmentShader = shader.fragmentShader
          .replace("#include <metalnessmap_fragment>", ShaderChunk.metalnessmap_fragment)
          .replaceAll("texture2D( metalnessMap, vMetalnessMapUv )", "texelRoughness");
        if (occlusion) shader.fragmentShader = shader.fragmentShader
          .replace("#include <aomap_fragment>", ShaderChunk.aomap_fragment)
          .replace("texture2D( aoMap, vAoMapUv )", "texelRoughness");
      }
      shader.uniforms.streetSun = this.shadow;
      shader.uniforms.streetSunSize = { value: this.shadowSize };
      shader.uniforms.streetSunMatrix = { value: this.sunMatrix };
      shader.fragmentShader = "uniform sampler2D streetSun; uniform vec2 streetSunSize; uniform mat4 streetSunMatrix;\n" +
        shader.fragmentShader.replace("#include <lights_fragment_begin>", SUN);
      if (!reflective) return;
      shader.uniforms.streetMap = { value: this.atlas };
      shader.uniforms.streetIds = { value: this.indices };
      shader.uniforms.streetWeights = { value: this.weights };
      shader.uniforms.streetExposure = { value: this.exposure };
      shader.fragmentShader = shader.fragmentShader.replace("#include <envmap_physical_pars_fragment>",
        STREET + ShaderChunk.envmap_physical_pars_fragment.replace("return envMapColor.rgb * envMapIntensity;", /* glsl */ `
          vec3 sky = envMapColor.rgb * envMapIntensity;
          if (streetExposure.x <= 0.0) return sky;
          vec2 uv = equirectUv(reflectVec);
          float level = clamp((roughness-.28)*4.1, 0., 2.6);
          vec3 localLight = streetSample(uv, streetIds.x, level) * streetWeights.x
            + streetSample(uv, streetIds.y, level) * streetWeights.y
            + streetSample(uv, streetIds.z, level) * streetWeights.z
            + streetSample(uv, streetIds.w, level) * streetWeights.w;
          return streetExposure.y * sky + streetExposure.x * localLight;
        `));
    };
  }

  dispose(): void {
    this.atlas.dispose();
  }
}

// Decode before interpolating between probes. The baked lobe is narrow
// enough for worn edges. Mips broaden it for matte paint and walnut.
const STREET = /* glsl */ `
  uniform highp sampler2DArray streetMap;
  uniform vec4 streetIds, streetWeights;
  uniform vec2 streetExposure;
  vec3 streetSample(vec2 uv, float layer, float level) {
    vec3 s = textureLod(streetMap, vec3(uv,layer), level).rgb;
    return 4. * s * s;
  }
`;

// Only the directional key casts a shadow. Keep a small bounce term under
// canvas while the direct light follows the actual outline of the awning.
// A key facing away from the surface contributes zero irradiance. Avoid
// both shadow kernels there. The muzzle light remains installed to keep
// the program warm and skips the lighting calculation between shots.
const SUN = ShaderChunk.lights_fragment_begin.replace(
  "getDirectionalLightInfo( directionalLight, directLight );", /* glsl */ `
  getDirectionalLightInfo( directionalLight, directLight );
  #ifndef USE_CLEARCOAT
    directLight.visible = dot(geometryNormal, directLight.direction) > 0.;
  #endif
  `).replace(
  "directionalLightShadow = directionalLightShadows[ i ];", /* glsl */ `
  directionalLightShadow = directionalLightShadows[ i ];
  if (directLight.visible && streetSunSize.x > 0.) {
    directLight.color *= getShadow(streetSun, streetSunSize, .87, -.00008, 1.,
      streetSunMatrix * vec4(geometryPosition, 1.));
  }`).replaceAll("RE_Direct( directLight,", "if (directLight.visible) RE_Direct( directLight,");
