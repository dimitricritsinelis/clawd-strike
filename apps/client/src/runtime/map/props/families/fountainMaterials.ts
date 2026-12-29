import {
  DataTexture,
  LinearFilter,
  LinearMipmapLinearFilter,
  MeshPhysicalMaterial,
  RepeatWrapping,
  SRGBColorSpace,
} from "three";

export const FOUNTAIN_SURFACE_Y = 0.342;
export const JET_IMPACT_RADIUS = 0.707;
export const RIPPLE_SCROLL_PER_FRAME = { x: 0.00045, y: 0.00031 } as const;
const FRESNEL_STRENGTH = 0.42;

function tiledTexture(name: string, data: Uint8Array, size: number): DataTexture {
  const map = new DataTexture(data, size, size);
  map.name = name;
  map.wrapS = map.wrapT = RepeatWrapping;
  map.magFilter = LinearFilter;
  map.minFilter = LinearMipmapLinearFilter;
  map.generateMipmaps = true;
  map.needsUpdate = true;
  return map;
}

// One repeating star and four adjoining half lozenges. Folding each quadrant
// across its diagonal keeps the narrow ivory straps continuous at every seam.
export function createGlazedFountainTileTexture(desktopFinishes = false): DataTexture {
  const size = 192;
  const data = new Uint8Array(size * size * 4);
  const lapis = [26, 58, 91];
  const peacock = [20, 127, 126];
  const seaGreen = [48, 161, 148];
  const ivory = [238, 225, 189];
  const honey = [214, 148, 60];
  const grout = [89, 78, 60];
  for (let y = 0; y < size; ++y) {
    for (let x = 0; x < size; ++x) {
      const u = Math.abs((x + 0.5) / size - 0.5);
      const v = Math.abs((y + 0.5) / size - 0.5);
      const long = Math.max(u, v);
      const short = Math.min(u, v);
      const star = Math.min(long, (long + short) * Math.SQRT1_2);
      const kite = short * 0.68 + (0.5 - long);
      const border = 0.5 - v;
      let pigment = lapis;
      if (border < 0.016) pigment = honey;
      else if (border < 0.027) pigment = grout;
      else if (border < 0.045) pigment = ivory;
      else if (star < 0.065) pigment = honey;
      else if (star < 0.086) pigment = ivory;
      else if (star < 0.195) pigment = long > short * 2.414 ? peacock : seaGreen;
      else if (star < 0.22) pigment = lapis;
      else if (star < 0.25) pigment = ivory;
      else if (star < 0.265) pigment = grout;
      else if (star < 0.31) pigment = honey;
      else if (star < 0.33) pigment = ivory;
      else if (kite < 0.065) pigment = honey;
      else if (kite < 0.095) pigment = ivory;
      else if (long + short > 0.73) pigment = peacock;
      const flecks = ((x * 37 + y * 61 + x * y * 3) % 19) - 9;
      const glaze = 0.96 + Math.sin(x * 0.21 + y * 0.08) * 0.055
        + Math.cos(y * 0.27 - x * 0.05) * 0.045 + flecks * 0.006;
      const i = (y * size + x) * 4;
      for (let k = 0; k < 3; ++k) data[i + k] = Math.min(255, pigment[k]! * glaze);
      // Linear roughness shares the colour mip chain, so a distant grout
      // line softens the reflection even at a fraction of a pixel.
      data[i + 3] = desktopFinishes ? (pigment === grout ? 235 : 54 + (1 - glaze) * 95) : 255;
    }
  }
  const texture = tiledTexture("fountain-star-ceramic", data, size);
  texture.colorSpace = SRGBColorSpace;
  texture.anisotropy = 4;
  return texture;
}

// Integral periods make the two scrolling layers seamless. Mip filtering
// suppresses the fine glints when the fountain is only a few pixels across.
function rippleNormals(): DataTexture {
  const size = 96;
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = x / size * Math.PI * 2;
      const v = y / size * Math.PI * 2;
      const dx = Math.sin(2 * u + v) * 0.17 + Math.sin(5 * u - 4 * v) * 0.11
        + Math.cos(9 * u + 4 * v + Math.sin(5 * v)) * 0.05;
      const dy = Math.cos(u - 3 * v) * 0.15 + Math.sin(2 * u + 5 * v) * 0.13
        + Math.sin(6 * u - 11 * v + Math.cos(3 * u)) * 0.06;
      const i = (y * size + x) * 4;
      const scale = 127 / Math.hypot(dx, dy, 1);
      data[i] = 128 + scale * dx;
      data[i + 1] = 128 + scale * dy;
      data[i + 2] = 128 + scale;
      data[i + 3] = 255;
    }
  }
  const normal = tiledTexture("procedural-fountain-ripple-normal", data, size);
  normal.repeat.set(2.4, 2.4);
  return normal;
}

export function createFountainWaterMaterial(): MeshPhysicalMaterial {
  // Keep the floor visible without transmission, which would draw the entire
  // opaque scene again for the benefit of two small pools.
  const material = new MeshPhysicalMaterial({
    color: 0x529a98,
    opacity: 0.33,
    transparent: true,
    depthWrite: false,
    roughness: 0.155,
    clearcoat: 0.35,
    clearcoatRoughness: 0.19,
    ior: 1.333,
    envMapIntensity: 0.35,
    specularIntensity: 0.75,
    normalMap: rippleNormals(),
  });
  material.onBeforeCompile = (shader) => {
    const varyings = "varying vec3 vBasin;\nvarying vec2 vScroll;\n";
    shader.vertexShader = varyings + shader.vertexShader.replace(
      "#include <begin_vertex>",
      `#include <begin_vertex>
       vBasin = position;
       vScroll = normalMapTransform[2].xy;
       // Keep the exit and impact fixed. Slight variations in the strand
       // radius travel down the free arc as the stream accelerates.
       float arc = smoothstep(0.35, 0.43, position.y) * (1. - smoothstep(0.65, 0.74, position.y));
       float pulse = sin(75. * position.y + vScroll.x * 2. * PI * 254.);
       transformed += normal * arc * (0.0026 * pulse - 0.0018);`,
    );
    shader.fragmentShader = varyings + shader.fragmentShader.replace(
      "#include <normal_fragment_maps>",
      `
        // Fold the four impact points onto a single radial coordinate.
        vec2 p = abs(vBasin.xz);
        vec2 impact = p.x > p.y ? vec2(${JET_IMPACT_RADIUS}, 0.) : vec2(0., ${JET_IMPACT_RADIUS});
        // Pool UV +V runs toward local -Z.
        vec2 delta = (p - impact) * sign(vBasin.xz) * vec2(1., -1.);
        float r = length(delta);
        float phase = vScroll.x * (2. * PI * 96.);
        float fall = smoothstep(${FOUNTAIN_SURFACE_Y} + 0.016, 0.4, vBasin.y)
          * (1. - smoothstep(0.82, 0.91, vBasin.y));
        float atten = (1. - smoothstep(0.0, 0.27, r))
          * (1. - smoothstep(0.4, 0.49, vBasin.y));
        float wave = sin(r * 97. - phase) * atten;
        vec2 a = texture2D(normalMap, vNormalMapUv + vScroll * 2.).xy * 2. - 1.;
        vec2 b = texture2D(normalMap, vNormalMapUv.yx - vScroll.yx * 5.).yx * 2. - 1.;
        vec2 slope = a * 0.48 + b * 0.26 + wave * 0.18 * delta / max(0.001, r);
        normal = normalize(tbn * vec3(slope, 1.));
        nonPerturbedNormal = normal;
      `,
    ).replace(
      "#include <opaque_fragment>",
      `
        float fresnel = pow(1. - saturate(dot(normalize(vViewPosition), normal)), 3.);
        float glint = smoothstep(0.13, 0.31, slope.x + slope.y);
        float foam = atten * (1. - smoothstep(0.01, 0.074, r));
        float stream = dot(vBasin.xz, vec2(3.51, 5.31));
        float surge = sin(vBasin.y * 61. + phase + stream);
        float streak = sin(vBasin.y * 98. + phase * 2. + surge * 1.2 + stream + a.x * 2.);
        float sparkle = smoothstep(-0.6, 0.93, 0.7 * streak + 0.4 * surge + b.y);
        outgoingLight *= 1. - 0.37 * fall;
        outgoingLight += vec3(0.74, 0.89, 1.) * (
          fresnel * ${FRESNEL_STRENGTH} + glint * (0.19 + 0.56 * atten)
          + foam * (0.19 + 0.5 * sparkle) + fall * (0.04 + sparkle * 1.25)
        );
        diffuseColor.a += 0.16 * fresnel + 0.16 * foam + (sparkle * 0.34 - 0.125) * fall;
        #include <opaque_fragment>
      `,
    );
  };
  material.customProgramCacheKey = () => "fountain-water-ripples-v2";
  material.userData.fountainWaterShader = {
    response: "view-dependent-fresnel",
    fresnelStrength: FRESNEL_STRENGTH,
    rippleNormal: "procedural-scrolling",
  };
  return material;
}
