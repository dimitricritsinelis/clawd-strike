import {
  DataTexture, LinearFilter, LinearMipmapLinearFilter, RepeatWrapping,
  type BufferGeometry, type MeshStandardMaterial,
} from "three";
import { DeterministicRng } from "../utils/Rng";

function mipmapped(bytes: Uint8Array, width: number, height: number) {
  const texture = new DataTexture(bytes, width, height);
  texture.generateMipmaps = true;
  texture.minFilter = LinearMipmapLinearFilter;
  texture.magFilter = LinearFilter;
  texture.anisotropy = 8;
  texture.needsUpdate = true;
  return texture;
}

/** Independent channels for stipple, drawing marks, oil and exposed scratches.
 * Fixed seed and periodic sampling keep the treatment attached during motion. */
export function makeMetalGrain() {
  const rng = new DeterministicRng(0x62e394);
  const n = 512;
  const map = new Uint8Array(n * n * 4);
  const grid = Float32Array.from({ length: 64 * 64 }, () => rng.next());
  function patch(x: number, y: number, pitch: number) {
    const ix = Math.floor(x / pitch), iy = Math.floor(y / pitch);
    const u = x / pitch - ix, v = y / pitch - iy, m = n / pitch - 1;
    const a = iy * 64, b = ((iy + 1) & m) * 64, j = (ix + 1) & m;
    return (grid[a + ix]! * (1 - u) + grid[a + j]! * u) * (1 - v)
      + (grid[b + ix]! * (1 - u) + grid[b + j]! * u) * v;
  }
  for (let y = 0; y < n; y++) {
    const stroke = rng.next();
    for (let x = 0; x < n; x++) {
      const k = (y * n + x) * 4;
      map[k] = rng.next() * 255;
      map[k + 1] = (stroke * .64 + rng.next() * .36) * 255;
      map[k + 2] = 255 * (.44 * patch(x, y, 64) + .34 * patch(x, y, 32) + .22 * patch(x, y, 8));
    }
  }
  for (let i = 0; i < 280; i++) {
    const x = rng.int(0, n), y = rng.int(0, n);
    const angle = rng.range(-1, 1) * (i % 4 ? .17 : 1.52);
    const span = 4 + Math.floor(75 * rng.next() ** 5);
    const cut = rng.range(.17, .75);
    for (let j = 0; j < span; j++) {
      const u = Math.floor(x + j * Math.cos(angle)) & 511;
      const v = Math.floor(y + j * Math.sin(angle)) & 511;
      const k = (v * n + u) * 4;
      const amount = cut * Math.min(1, j * .25, (span - j) * .33) * rng.range(.55, 1);
      map[k + 3] = amount * 255;
      map[k] = (1 - amount) * map[k]!;
    }
  }
  const texture = mipmapped(map, n, n);
  texture.wrapS = texture.wrapT = RepeatWrapping;
  return texture;
}

// A half-millimetre depth field of the camera-facing side. It supplies short
// contact shadows under hardware and discontinuous wear on proud edges. The
// moving bolt, magazine and hands stay out of this static receiver bake.
const W = 1024, H = 320;
export function receiverRelief(geometries: readonly BufferGeometry[]) {
  const depth = new Float32Array(W * H);
  for (const geometry of geometries) {
    const pos = geometry.getAttribute("position"), index = geometry.index;
    const count = index?.count ?? pos.count;
    for (let i = 0; i < count; i += 3) {
      const a = index ? index.getX(i) : i, b = index ? index.getX(i + 1) : i + 1, c = index ? index.getX(i + 2) : i + 2;
      const za = -pos.getZ(a) * 1000, zb = -pos.getZ(b) * 1000, zc = -pos.getZ(c) * 1000;
      if (Math.max(za, zb, zc) <= 0) continue;
      const ax = pos.getX(a) * 2000 + 480, bx = pos.getX(b) * 2000 + 480, cx = pos.getX(c) * 2000 + 480;
      const ay = pos.getY(a) * 2000, by = pos.getY(b) * 2000, cy = pos.getY(c) * 2000;
      const du = bx - ax, dv = by - ay, eu = cx - ax, ev = cy - ay;
      const det = du * ev - dv * eu;
      if (det >= -1e-5) continue;
      const xmin = Math.max(0, Math.floor(Math.min(ax, bx, cx))), xmax = Math.min(W, Math.ceil(Math.max(ax, bx, cx)));
      const ymin = Math.max(0, Math.floor(Math.min(ay, by, cy))), ymax = Math.min(H, Math.ceil(Math.max(ay, by, cy)));
      for (let y = ymin; y < ymax; y++) {
        for (let x = xmin; x < xmax; x++) {
          const dx = x + .5 - ax, dy = y + .5 - ay;
          const u = (dx * ev - dy * eu) / det, v = (dy * du - dx * dv) / det;
          if (u < 0 || v < 0 || u + v > 1) continue;
          const k = y * W + x;
          depth[k] = Math.max(depth[k]!, za + u * (zb - za) + v * (zc - za));
        }
      }
    }
  }
  const bytes = new Uint8Array(W * H * 4);
  const directions = [1, -1, W, -W, W - 1, W + 1, -W - 1, 1 - W];
  for (let k = 0; k < depth.length; k++) {
    const z = depth[k]!;
    if (z <= 0) continue;
    let cavity = 0, edge = 0;
    for (const d of directions) {
      const lip = (depth[k + d] ?? 0) - z;
      const slope = Math.max(lip * 1.8, ((depth[k + 5 * d] ?? 0) - z) * .41,
        ((depth[k + 16 * d] ?? 0) - z) * .115);
      cavity += Math.min(1, Math.max(0, slope - .09));
      edge += Math.min(1, Math.max(0, -lip - .25));
    }
    bytes[4 * k] = z * 4;
    bytes[4 * k + 1] = Math.min(255, cavity * 58);
    bytes[4 * k + 2] = Math.min(255, edge * 101);
    bytes[4 * k + 3] = 255;
  }
  // Average only the contact channel. Preserve the narrow chipped lip.
  for (let k = W + 1; k < depth.length - W - 1; k++) {
    const b = 4 * k + 1;
    depth[k] = (bytes[b]! * 4 + bytes[b - 4]! + bytes[b + 4]! + bytes[b + 4 * W]! + bytes[b - 4 * W]!) / 8;
  }
  for (let k = W + 1; k < depth.length - W - 1; k++) bytes[4 * k + 1] = depth[k]!;
  return mipmapped(bytes, W, H);
}

const SHADING = /* glsl */ `
  vec3 localN = normalize(millNormal);
  vec3 weights = localN * localN;
  vec3 p = millPoint * 1000.;
  vec3 uv = p / 116.;
  // The drawn tube carries fine circumferential marks. The forged upper
  // has a longer draw along X and a finer blasted surface across it.
  #ifdef ROLLED_COMPACT
    uv = p / vec3(246.,134.,134.);
    vec4 fine = texture2D(millGrain, uv.yx) * weights.z
              + texture2D(millGrain, uv.zx) * weights.y
              + texture2D(millGrain, uv.zy) * weights.x;
  #else
    #ifdef FORGED_CARBINE
      uv = p / vec3(142.,87.,87.);
    #endif
    vec4 fine = texture2D(millGrain, uv.xy) * weights.z
              + texture2D(millGrain, uv.xz) * weights.y
              + texture2D(millGrain, uv.zy) * weights.x;
  #endif
  vec4 field = texture2D(millGrain, vec2(p.x + p.z*.53, p.y - p.z*.78) / 243.);
  vec2 reliefUv = (p.xy + vec2(240.,0.)) / vec2(512.,160.);
  vec4 relief = texture2D(millRelief, reliefUv);
  float face = smoothstep(.32,.94,-localN.z) * (1. - smoothstep(.42,5.8,abs(p.z + relief.r * 63.75)));
  face *= smoothstep(0.,9.,p.y) * smoothstep(-240.,-235.,p.x) * (1. - smoothstep(269.,272.,p.x));
  float oil = clamp(.46 * fine.b + .76 * field.b - .11,0.,1.);
  float grain = (fine.r - .5) * .48 + (fine.g - .5) * .52;
  float scoring = (fine.a + field.a * .42) * (.34 + .6*field.b);
  float edge = max(millPart.x, face * relief.b);
  // Soften the underside of the finish beside a ridge without turning
  // each exposed edge into a uniform silver outline.
  float exposed = smoothstep(.26,.77,oil + grain * .47);
  // Keep wear concentrated on the charging path, hand contact and exposed
  // shoulders. Polymer has an irregular mould grain, never a silver bevel.
  float polymer = 1. - smoothstep(.24,.68,millPart.y);
  // Only the bearing faces, proud folds and handled edges polish through.
  // Break the strip at changes of finish instead of outlining every bevel.
  #ifdef FORGED_CARBINE
    float mount = smoothstep(103.,108.,p.y) * (1. - smoothstep(110.,115.,p.y));
    float catchPad = 1. - smoothstep(2.,16.,length(p.xy - vec2(-66.,65.)));
    float handling = max(catchPad, mount * .67);
  #elif defined(ROLLED_COMPACT)
    float runner = 1. - smoothstep(3.,8.,abs(p.y - 81.));
    float channel = (1. - smoothstep(63.,72.,abs(p.x + 119.))) * smoothstep(19.,21.,-p.z);
    channel *= 1. - smoothstep(21.,22.,-p.z);
    float handling = max(channel * runner, 1. - smoothstep(0.,5.,abs(p.x + 201.)));
  #else
    float folded = 1. - smoothstep(.7,5.8,abs(p.y - 81.));
    float handling = max(folded, 1. - smoothstep(0.,7.,abs(p.y - 41.)));
  #endif
  float rubbed = smoothstep(.39,.71,field.b*.69 + fine.b*.31 + grain*.21);
  float chip = smoothstep(.56,.79,oil + .59 * (fine.r - .5));
  float buffed = edge * (.015 + (.22 + .58 * handling) * exposed * (.16 + .84 * rubbed) + .49 * chip);
  buffed *= 1. - .81 * polymer;
  float tooth = (fine.r - .5) * (1. + .36 * (field.b - .5));
  float wear = min(.84,(buffed * .79 + scoring * (.13 + .88 * exposed) * (.48 + .52 * rubbed)) * millPart.y);
  wear *= (1. - polymer);
  float grounded = smoothstep(.35,.92,-localN.z) * smoothstep(9.,22.,p.y) * smoothstep(-237.,-225.,p.x);
  float cavity = max(face * relief.g, .68 * grounded * relief.g *
    (1. - smoothstep(1.,8.,abs(p.z + relief.r * 63.75))));
  // The near-side depth bake cannot see under the shoulder of the rail
  // or the curved crown. Keep that bounce out of the fixed joints too.
  #ifdef FORGED_CARBINE
    float rail = 1. - smoothstep(0.,6.,length(max(vec2(abs(p.x + 111.) - 28., abs(p.z) - 16.), 0.)));
    float jaw = rail * (1. - smoothstep(0.,4.,abs(p.y - 109.)));
    float shoulder = (1. - smoothstep(0.,6.,abs(p.y-102.))) * (1. - smoothstep(10.,16.,abs(p.z)));
    float web = (1. - smoothstep(0.,3.6,abs(p.y - 105.))) * smoothstep(8.,10.,abs(p.z));
    cavity = max(cavity, .82 * max(jaw, max(shoulder,web)) * step(-209.,p.x) * step(p.x,256.));
  #elif defined(ROLLED_COMPACT)
    float saddle = length(max(vec2(abs(p.x + 144.) - 30., abs(p.z) - 14.),0.));
    float underSight = (1. - smoothstep(0.,9.,saddle)) * (1. - smoothstep(0.,8.,abs(p.y - 98.)));
    float cap = (1. - smoothstep(0.,5.,abs(p.x + 202.))) * smoothstep(63.,75.,p.y);
    cavity = max(cavity,.84 * max(underSight,cap));
  #endif
  float seam = smoothstep(.01,.8,edge) * (.44 + .56*exposed);
  float cut = clamp(seam * .14 + scoring, 0., 1.);
  vec3 baseSteel = diffuseColor.rgb * (1.0 + .55 * grain + (oil - .5) * 1.37);
  baseSteel *= 1. + polymer * (.62 * tooth + .32 * (fine.b - .5));
  diffuseColor.rgb = mix(baseSteel,vec3(.29,.308,.319),wear);
  float graze = pow(1. - clamp(dot(normal, normalize(vViewPosition)),0.,1.), 3.);
  float steel = smoothstep(.76,.94,millPart.y);
  roughnessFactor = clamp(roughnessFactor * millPart.z + (oil - .5) * .39 + grain * .23
                   - .145 * buffed - .10 * cut + .10 * cavity
                   + .08 * graze * (1. - rubbed) - .10 * graze * steel * rubbed,.25,.93);
  metalnessFactor = mix(metalnessFactor * millPart.y,.97,wear);
  // Perturb the normal in a stable local frame. A weak longitudinal grain
  // stays visible on the flats while the stamped cover retains its relief.
  vec3 slope = vec3(fine.r - .5, fine.g - .5, field.g - .5) * .069;
  slope += vec3(.008,.052,-.023) * scoring;
  slope += polymer * vec3(tooth, field.r - .5, fine.r - .5) * .17;
  #ifdef FORGED_CARBINE
    float forging = smoothstep(.77,.88,millPart.y) * (1. - smoothstep(.97,1.,millPart.y));
    float lower = forging * (1. - smoothstep(56.,61.,p.y));
    diffuseColor.rgb *= mix(vec3(.8,.86,.88),vec3(1.07,1.03,.89),lower) + .23 * polymer;
    roughnessFactor = mix(roughnessFactor, .355 + .17 * lower + .25 * grain
                    + .25 * (oil - .5) - .085 * buffed, .69 * forging);
    slope.y += .071 * (fine.g - .5) * forging;
  #elif defined(ROLLED_COMPACT)
    float drawn = (1. - polymer) * smoothstep(58.,73.,p.y) * (1. - smoothstep(99.,112.,p.y));
    diffuseColor.rgb *= mix(vec3(.84,.83,.81),vec3(.69,.77,.88),drawn);
    roughnessFactor = mix(roughnessFactor, .354 + .27 * grain + .21 * (oil - .5), .69 * drawn);
    slope.x += .092 * (fine.g - .5) * drawn;
    // A narrow bright witness strip sits inside the recessed slide.
    float track = channel * (1. - smoothstep(.15,1.15,abs(abs(p.y - 81.) - 2.32)));
    diffuseColor.rgb += track * (.04 + .18 * rubbed) * (1. - polymer);
    roughnessFactor -= .07 * track;
    // Light catches the raised ribs on the pull, even when the channel
    // below sits in shade. Keep the groove between neighbouring ribs dark.
    float pull = smoothstep(27.,29.,-p.z) * (1. - smoothstep(40.5,42.,-p.z));
    float rib = smoothstep(8.,8.7,length(p.xy - vec2(-99.,81.)));
    diffuseColor.rgb += vec3(.024,.022,.018) * pull * rib * polymer;
  #else
    float stamp = smoothstep(78.,94.,p.y);
    float gloss = stamp * (.18 + .82 * rubbed);
    diffuseColor.rgb *= mix(vec3(1.04,1.06,1.10), vec3(.82,.89,.97), stamp);
    roughnessFactor = clamp(roughnessFactor - gloss * .11 + .06 * (1. - stamp), .25, .89);
    #ifdef STAMPED_COVER
      // Preserve the soft shoulders of the three pressed ribs. Light catches
      // the outer roll before it falls into the shallow crease at its foot.
      float across = p.x - .14 * (p.y - 109.);
      vec3 stamps = across - vec3(-136.2,-63.1,9.7);
      float nearest = abs(stamps.x) < abs(stamps.y) ? stamps.x : stamps.y;
      if (abs(stamps.z) < abs(nearest)) nearest = stamps.z;
      float rib = smoothstep(100.5,106.,p.y) * (1. - smoothstep(1.5,3.7,abs(nearest)));
      float roll = rib * (1. - smoothstep(.4,1.6,abs(abs(nearest)-1.1)));
      cavity = max(cavity, .47 * rib * smoothstep(1.35,2.24,abs(nearest)));
      diffuseColor.rgb += vec3(.094,.098,.11) * roll * (.15 + .85 * exposed);
      roughnessFactor = max(.27, roughnessFactor - .08 * roll);
      slope.x += .22 * nearest * roll;
    #endif
  #endif
  #if defined(FORGED_CARBINE) || defined(ROLLED_COMPACT)
    // Rubber and glass-filled furniture scatter light across a broader
    // angle than either bright tools or the stamped and forged coatings.
    float rubber = 1. - smoothstep(.02,.075,millPart.y);
    float rubbedGrip = polymer * edge * (.31 + .69 * rubbed);
    diffuseColor.rgb *= 1. - .19 * rubber + .41 * rubbedGrip;
    roughnessFactor = mix(roughnessFactor, .70 + .13 * rubber + .19 * tooth
                        + .12 * (fine.b - .5) - .23 * rubbedGrip, .81 * polymer);
    slope *= 1. + .57 * polymer;
  #endif
  normal = normalize(normal + normalMatrix * (slope - localN * dot(slope,localN)));
`;

export function installMetal(material: MeshStandardMaterial, grain: DataTexture, relief: DataTexture, built: boolean) {
  const compile = material.onBeforeCompile;
  const finish = material.userData.metalFinish;
  const define = finish === "m4" ? "#define FORGED_CARBINE\n" : finish === "smg" ? "#define ROLLED_COMPACT\n"
    : material.name === "Satin graphite trim" ? "#define STAMPED_COVER\n" : "";
  const key = material.customProgramCacheKey() + (built ? "-milled" : "-blued") + define;
  material.customProgramCacheKey = () => key;
  material.onBeforeCompile = (shader, renderer) => {
    compile.call(material, shader, renderer);
    shader.uniforms.millGrain = { value: grain };
    shader.uniforms.millRelief = { value: relief };
    const varyings = "varying vec3 millPoint, millNormal, millPart;\n";
    shader.vertexShader = varyings + (built ? "attribute vec3 surfaceProfile;\n" : "") + shader.vertexShader.replace(
      "#include <begin_vertex>", `#include <begin_vertex>
      millPoint = position;
      millNormal = normal;
      millPart = ${built ? "surfaceProfile" : "vec3(0.,1.,1.)"};`);
    shader.fragmentShader = define + varyings + "uniform sampler2D millGrain, millRelief; uniform mat3 normalMatrix;\n" + shader.fragmentShader
      .replace("#include <normal_fragment_maps>", "#include <normal_fragment_maps>\n" + SHADING)
      .replace("#include <opaque_fragment>", "outgoingLight *= 1. - .76 * cavity;\n#include <opaque_fragment>");
  };
}

/** Keep the long walnut figure on the original unwrap. The pore normal and
 * oil response use rifle space so they cross the seams on the rounded lip. */
export function installWalnut(material: MeshStandardMaterial, grain: DataTexture) {
  const compile = material.onBeforeCompile;
  const key = material.customProgramCacheKey() + "-walnut";
  material.customProgramCacheKey = () => key;
  material.onBeforeCompile = (shader, renderer) => {
    compile.call(material, shader, renderer);
    shader.uniforms.walnutGrain = { value: grain };
    shader.vertexShader = "varying vec3 woodPoint, woodNormal;\n" + shader.vertexShader.replace(
      "#include <begin_vertex>", "#include <begin_vertex>\nwoodPoint = position * 1000.; woodNormal = normal;");
    shader.fragmentShader = "varying vec3 woodPoint, woodNormal; uniform sampler2D walnutGrain; uniform mat3 normalMatrix;\n"
      + shader.fragmentShader.replace("#include <normal_fragment_maps>", `
      #include <normal_fragment_maps>
      vec2 grainUV = vec2(woodPoint.x, woodPoint.y + .37 * woodPoint.z);
      float wave = texture2D(walnutGrain, grainUV / vec2(320.,174.)).b - .5;
      grainUV.y += wave * 2.4;
      vec4 pores = texture2D(walnutGrain, grainUV / vec2(220.,56.));
      // Growth rings cross the end of the stock. Compress them toward the
      // ferrules and let the grain on the long faces run into the bevel.
      float endGrain = smoothstep(.38, .92, abs(woodNormal.x));
      vec2 radius = (woodPoint.yz - vec2(59., -.62)) * vec2(1., .86);
      float arc = length(radius) + wave * 1.64;
      float line = sin(arc * 3.1) * (1. - smoothstep(.4, 1.45, fwidth(arc)));
      float rings = mix(pores.g - .5, .56 * line + .34 * (pores.r - .5), endGrain);
      float dry = smoothstep(.1,.89,pores.b + rings * .67 + wave * .48);
      // The fitted stock spans 59.95–225.38 mm. Seat the end grain in
      // the ferrules and round the sharp upper shoulder into a rubbed lip.
      float rear = woodPoint.x - 59.95;
      float front = 225.38 - woodPoint.x;
      float seam = smoothstep(.4,14.,min(rear,front) + wave * 1.6);
      float flank = smoothstep(.52,.92,abs(woodNormal.z));
      float lip = smoothstep(82.8,86.5,woodPoint.y) * flank;
      float crown = clamp((woodPoint.y - 65.) / 18., -1., 1.) * flank;
      float grip = 1. - smoothstep(13.,56.,abs(woodPoint.x - 151.));
      float burnish = max(.82 * grip * flank, smoothstep(69., 81., woodPoint.y)) * seam;
      float rubbed = burnish * smoothstep(.22,.87,dry + wave * .88 + rings * .14);
      float scuff = lip * smoothstep(.56,.81,pores.b + rings * .68) + .42 * pores.a;
      diffuseColor.rgb = pow(diffuseColor.rgb,vec3(1.08,1.14,1.15))
        * vec3(.91,.94,.88) * (.39 + .61 * seam) * (.77 + .43 * dry + .3 * rings)
        * (1. - .12 * endGrain + .1 * burnish + .08 * crown);
      diffuseColor.rgb = mix(diffuseColor.rgb * (1. - .24 * rubbed), vec3(.41,.212,.086), .49 * scuff);
      roughnessFactor = clamp(.49 + .16 * dry + wave * .22 + rings * .1 + .11 * endGrain
                       - .112 * burnish - .117 * rubbed + .15 * scuff, .39, .77);
      vec3 relief = vec3((pores.r - .5)*.025, rings*.108, wave*.08);
      relief.y += .19 * crown + .23 * lip;
      relief.x -= .36 * flank * (1. - smoothstep(0.,3.6,rear));
      // The palm swell was exported with split normals on both shoulders.
      // Ease it into the parallel flats, retaining the scanned pore normal
      // and the hard edge at the metal ferrule. The section is .62 mm off-axis.
      vec3 donor = normalize(woodNormal);
      float depth = abs(woodPoint.z + .62) - 17.55;
      float shoulder = smoothstep(54.,62.,woodPoint.y) * (1. - smoothstep(75.5,79.,woodPoint.y))
                     * smoothstep(.44,.58,abs(donor.z));
      float curve = smoothstep(0.,1.84,min(depth,4.11 - depth));
      vec3 cheek = vec3(0., 0., sign(donor.z));
      vec3 rounded = normalize(mix(donor, cheek, shoulder * (1. - .64 * curve)));
      normal = normalize(normal + normalMatrix * relief
                        + normalize(normalMatrix * rounded) - normalize(normalMatrix * donor));
      `);
  };
}
