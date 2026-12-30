import { Mesh, MeshStandardMaterial, Vector3, type BufferGeometry, type Object3D } from "three";
import { makeMetalGrain } from "../weapons/WeaponMetal";
import { KitSurfaces } from "../weapons/KitSurfaces";
import type { SquadId } from "../combat/CombatKit";

// One indexed draw for the whole service carbine. In the upper-body rig
// both hands and the dropped weapon use the muzzle as their common frame.
// Keep the same grip, butt, magazine and muzzle contacts on both detail tiers.
const steel = 0x393f43, rail = 0x535d60, rubber = 0x1f2020, lip = 0x757a79;
const sand = 0x615a4a, olive = 0x474438, dark = 0x343736, lens = 0x27191b;
const coatings = {
  [steel]: [.68, .45], [rail]: [.78, .39], [lip]: [.92, .32], [dark]: [.66, .48],
  [olive]: [.12, .69], [sand]: [.04, .82], [rubber]: [.02, .87], [lens]: [.43, .16],
} as const;
let grain: ReturnType<typeof makeMetalGrain> | undefined;
const carbines = new WeakMap<BufferGeometry, BufferGeometry>();

function buildCarbine(gun: Mesh, muzzle: Object3D, material: MeshStandardMaterial) {
  const parts = new KitSurfaces(coatings, "rolled");
  // Sliding stock with an open triangular brace, padded comb and toe.
  parts.rod(steel, "x", -783, -2, 0, 194, 14, 0, 10, 0);
  parts.rod(rail, "x", -716, -2, 0, 17, 17, 0, 10, 0);
  parts.plate(olive, [[-953,-24],[-831,-22],[-784,-10],[-784,8],[-953,16]], 0, 37, 1.8);
  parts.plate(olive, [[-963,-87],[-936,-79],[-904,-15],[-954,9]], 0, 32, 1);
  parts.box(rubber,-964,-39,0,14,112,37,1.2,.11);
  parts.box(olive,-886,-50,0,136,14,20,.9,.44);
  parts.box(dark,-842,-27,0,61,9,13,0,.09);
  // Receiver, captured pins, bolt cover and fire selector.
  parts.rod(steel,"x",-588,0,0,258,21,0,12,1.3);
  parts.plate(steel,[[-694,-46],[-506,-46],[-469,-22],[-469,8],[-689,8],[-710,-8]],0,39,1.1);
  parts.box(rubber,-677,14,0,70,10,47,0);
  parts.box(rail,-582,-9,20,103,16,4,.5);
  parts.box(rubber,-582,-7,22.5,86,7,2,0);
  parts.box(rail,-619,-22,-21,15,31,5,0);
  parts.box(rubber,-621,-15,-25,18,13,5,0);
  parts.rod(lip,"z",-666,-29,0,46,6,0,8,0);
  parts.box(rail,-676,-29,-24,24,7,5,0);
  for (const x of [-694,-545,-484]) parts.rod(lip,"z",x,-32,0,41,3.8,0,7,0);
  parts.plate(dark,[[-711,-143],[-677,-154],[-645,-47],[-689,-43]],0,32,1);
  parts.box(rubber,-627,-74,0,77,6,15,0);
  parts.box(rubber,-592,-60,0,6,30,15,0);
  parts.box(steel,-641,-55,0,5,19,7,0,.24);
  // Straight well with a slight taper to the field magazine.
  parts.plate(steel,[[-575,-78],[-485,-66],[-479,-34],[-581,-34]],0,40,1);
  parts.plate(dark,[[-545,-206],[-478,-217],[-497,-66],[-564,-74]],0,27,1);
  parts.box(dark,-512,-211,0,72,12,31,1,-.14);
  for (const x of [-545,-526,-507]) parts.box(rail,x+6,-141,0,3,110,29,0,-.13);
  parts.box(olive,-515,-174,0,68,13,29.5,0,-.12);
  // Slotted rail shroud and heat shields at the supporting hand.
  parts.rod(rail,"x",-468,0,0,31,23,0,10,1);
  parts.rod(steel,"x",-314,-2,0,289,21,0,10,1);
  // A rail cover closes the gap under the palm as it wraps.
  parts.box(dark,-358,-22,0,180,12,27,.85);
  parts.box(rail,-434,22,0,532,6,19,0);
  for (let x = -689; x < -175; x += 14) parts.box(rail,x,27,0,8,5,23,0);
  for(const side of [-1,1]) {
    parts.box(olive,-334,-4,side*19,184,26,6,1);
    for(let i=0;i<9;i++) parts.box(sand,-411+i*19,-4,side*22,4,22,2,0);
    for(let i=0;i<4;i++) parts.box(rubber,-440+i*72,12,side*16,34,6,4,0);
    for(let i=0;i<3;i++) parts.box(rubber,-231+i*21,-4,side*20,14,8,3,0);
  }
  parts.rod(steel,"x",-98,-4,0,164,8,0,10,0);
  parts.rod(rail,"x",-162,-4,0,23,14,0,10,0);
  parts.rod(dark,"x",-29,-4,0,35,12,0,10,0);
  parts.rod(steel,"x",-10,-4,0,20,13,7,10,.9);
  // Hooded optic, mounting clamp, adjuster, objective glass and raised post.
  parts.box(dark,-595,34,0,95,13,32,1);
  parts.rod(olive,"x",-592,54,0,94,21,0,12,1.5);
  parts.rod(rubber,"x",-639,54,0,18,22,0,12,.9);
  parts.rod(steel,"x",-543,54,0,21,23,17,12,.7);
  parts.rod(lens,"x",-544,54,0,3,17,0,12,0);
  parts.rod(rail,"x",-554,54,0,4,23,0,12,0);
  parts.rod(dark,"x",-627,54,0,6,22,0,12,0);
  parts.rod(steel,"x",-649,54,0,3,18,14,12,0);
  parts.rod(lens,"x",-648,54,0,2,14,0,12,0);
  for (const x of [-617, -564]) parts.rod(lip,"z",x,35,0,37,4.6,0,7,0);
  parts.rod(dark,"y",-587,82,0,6,13,0,10,0);
  parts.rod(dark,"z",-584,56,27,5,12,0,10,0);
  parts.rod(rail,"z",-581,56,-22,12,10,0,8,0);
  parts.rod(rubber,"x",-141,-4,0,8,10,0,8,0);
  for (let i=0;i<5;i++) parts.box(rubber,-516,-147+i*3.2,14,14,1.2,1,0,-.12);
  parts.rod(rail,"y",-587,77,0,11,11,0,8,0);
  parts.rod(rail,"z",-584,56,18,18,11,0,8,0);
  parts.box(steel,-199,37,0,10,23,8,0);
  parts.rod(rubber,"x",-199,54,0,12,11,7,8,0);
  const geometry = parts.finish("Service carbine", material).geometry;
  gun.updateMatrix();
  muzzle.updateMatrix();
  geometry.setAttribute("machined", geometry.getAttribute("position").clone());
  geometry.applyMatrix4(gun.matrix.clone().invert().multiply(muzzle.matrix));
  return geometry;
}

/** Work on an actor's own material. The GLB and the rifle used by other
 * actors must stay unchanged even when a review changes kit in place. */
export class SquadRifle {
  readonly material: MeshStandardMaterial;
  private readonly original: BufferGeometry;
  private readonly finish: MeshStandardMaterial;
  private squad: SquadId | undefined;
  private readonly foreEnd = new Vector3();
  private readonly grip = new Vector3();

  constructor(private readonly gun: Mesh<BufferGeometry, MeshStandardMaterial>, private readonly muzzle: Object3D) {
    this.original = gun.geometry;
    this.finish = gun.material;
    this.material = gun.material = this.finish.clone();
    // Palm centres from the installed grip in hand-bone space. Neither
    // the radio gesture nor a dropped weapon should leave a dark imprint.
    const support = muzzle.parent?.getObjectByName("Hand_L");
    const trigger = muzzle.parent?.getObjectByName("Hand_R");
    if (!support || !trigger) throw new Error("Squad rifle needs both rigged hands");
    this.material.onBeforeRender = (_renderer, _scene, camera) => {
      this.foreEnd.set(-.008, .162, .048).applyMatrix4(support.matrixWorld).applyMatrix4(camera.matrixWorldInverse);
      this.grip.set(-.023, .133, -.004).applyMatrix4(trigger.matrixWorld).applyMatrix4(camera.matrixWorldInverse);
    };
    this.setSquad("raiders");
  }

  setSquad(id: SquadId): void {
    if (this.squad === id) return;
    this.squad = id;
    const m = this.material;
    const { transparent, opacity } = m;
    m.copy(this.finish);
    m.onBeforeCompile = this.finish.onBeforeCompile;
    m.customProgramCacheKey = this.finish.customProgramCacheKey;
    m.transparent = transparent;
    m.opacity = opacity;
    m.needsUpdate = true;
    this.gun.geometry = this.original;
    if (id === "british") {
      let shape = carbines.get(this.original);
      if (!shape) {
        shape = buildCarbine(this.gun, this.muzzle, m);
        carbines.set(this.original, shape);
      }
      this.gun.geometry = shape;
      m.map = m.normalMap = m.aoMap = m.metalnessMap = m.roughnessMap = null;
      m.color.setHex(0xffffff);
      m.vertexColors = true;
      m.customProgramCacheKey = () => "squad-carbine";
      m.onBeforeCompile = shader => {
        // The stock and handguard are matte, while machined controls catch
        // the sun. A single filtered grain sample serves all ten rifles.
        shader.uniforms.grain = { value: grain ??= makeMetalGrain() };
        shader.vertexShader = "attribute vec3 surfaceProfile; attribute vec3 machined; varying vec3 bore; varying vec3 finish; varying vec2 milling;\n" +
          shader.vertexShader.replace("#include <begin_vertex>", "#include <begin_vertex>\nfinish = surfaceProfile; milling = uv; bore = machined;");
        shader.fragmentShader = "uniform sampler2D grain; varying vec3 bore; varying vec3 finish; varying vec2 milling;\n" +
          shader.fragmentShader.replace("#include <metalnessmap_fragment>", `#include <metalnessmap_fragment>
            vec4 marks = texture2D(grain, milling);
            float wear = clamp(finish.x * (.24 + .56 * marks.b) + marks.a * .49, 0., 1.) * finish.y;
            vec3 part = bore * 1000.;
            float lip = part.y + 73. - .134*(part.x+535.);
            float contact = smoothstep(0.,9.,abs(lip)) * smoothstep(0.,6.,abs(part.y-21.));
            float lower = smoothstep(-94.,-79.,part.y)*(1.-smoothstep(-45.,-40.,part.y));
            float opening = abs(part.x+580.);
            float slot = max(opening-49., abs(part.y+9.)-8.);
            if (part.z>0.) contact *= .58+.42*smoothstep(0.,5.,slot);
            diffuseColor.rgb *= (.55+.31*marks.b+.33*marks.r) * (.52+.48*contact) * (1.-.28*lower);
            if (part.y < -82. && part.x > -585.) {
              float track = part.x+525.+.13*(part.y+140.);
              float groove = abs(mod(track+9.5,19.)-9.5);
              float channel = smoothstep(1.3,3.7,groove);
              diffuseColor.rgb *= (.57+.52*channel)*(.65+.35*smoothstep(0.,16.,abs(part.y+85.)));
            }
            // A stamped receiver panel and grease along the
            // underside of the rail.
            vec2 stamp = vec2(part.x+585.,part.y+32.);
            float border = max(abs(stamp.x)-24.,abs(stamp.y)-5.);
            float aa = max(.34,fwidth(part.x));
            float marking = (1.-smoothstep(0.,aa,abs(border)))*.24;
            float cuts = step(.44,fract(stamp.x*.28))*step(.28,fract(stamp.x*.17));
            marking += cuts*(1.-smoothstep(-3.,-1.,border))*.18;
            diffuseColor.rgb += vec3(.103,.10,.085)*marking*(1.-smoothstep(1.5,4.,aa));
            diffuseColor.rgb *= .75+.25*smoothstep(0.,6.,abs(part.y-16.));
            // Turned adjustment cap with an inset coin slot. Fade the
            // milling out before it can crawl at engagement distance.
            if (abs(part.z)>26. && part.y>42.) {
              vec2 knob = vec2(part.x + 584.,part.y - 56.);
              float ring = length(knob);
              float cut = abs(dot(knob, vec2(.65,.76)));
              float line = (1.-smoothstep(.4,1.+aa,cut))*(1.-smoothstep(6.,8.,ring));
              float bevel = 1.-smoothstep(.2,1.+aa,abs(ring-8.6));
              diffuseColor.rgb *= 1. + (bevel - .79*line)*(1.-smoothstep(.9,3.2,aa));
            }
            if (finish.z<.19) {
              float rim = length(vec2(part.y-54.,part.z));
              diffuseColor.rgb = mix(vec3(.081,.018,.011),vec3(.004,.009,.014),smoothstep(1.,16.,rim));
              diffuseColor.rgb += vec3(.070,.092,.104)*(1.-smoothstep(.1,4.,abs(part.y+.6*part.z-58.)));
            }
            diffuseColor.rgb = mix(diffuseColor.rgb, vec3(.25, .255, .25), wear);
            metalnessFactor = min(1., finish.y + wear);
            roughnessFactor = clamp(finish.z + .27*(marks.b-.5) - .19*wear,.13,.94);
          `);
      };
    } else if (id === "brazilian") {
      // The scout keeps the worn wood donor and wraps the magazine and
      // stock. Project the woven bands in rifle space, including on a fall.
      this.gun.updateMatrix();
      this.muzzle.updateMatrix();
      const toBarrel = this.muzzle.matrix.clone().invert().multiply(this.gun.matrix);
      m.color.setRGB(1.12, 1.04, .91);
      m.customProgramCacheKey = () => "scout-wrap";
      m.onBeforeCompile = shader => {
        shader.uniforms.grain = { value: grain ??= makeMetalGrain() };
        shader.uniforms.toBarrel = { value: toBarrel };
        shader.vertexShader = "uniform mat4 toBarrel; varying vec3 stock;\n" +
          shader.vertexShader.replace("#include <begin_vertex>", "#include <begin_vertex>\nstock = (toBarrel * vec4(position,1.)).xyz;");
        shader.fragmentShader = "uniform sampler2D grain; varying vec3 stock;\n" +
          shader.fragmentShader.replace("#include <metalnessmap_fragment>", `#include <metalnessmap_fragment>
            vec4 fiber = texture2D(grain, stock.xy * 9.);
            float across = stock.y + .145 - .36 * (stock.x+.49);
            float along = stock.x + .87 + .11 * stock.y;
            float band = stock.x < -.74 ? along : across;
            float gap = min(abs(band)-.013,abs(band+.024)-.012);
            float margin = max(.0006, fwidth(band)*.7);
            float wrap = 1. - smoothstep(-margin,margin,gap+.003*(fiber.b-.5));
            if (stock.x > -.74 && (stock.x < -.58 || stock.x > -.39 || stock.y > -.082)) wrap = 0.;
            float seam = 1.-smoothstep(.0,.0016+margin,abs(band+.011));
            float weave = .48 + .64*fiber.r + .27*fiber.b - .38*seam;
            weave += .18*(1.-smoothstep(.0,.0014+margin,abs(band+.009)));
            diffuseColor.rgb = mix(diffuseColor.rgb, vec3(.22,.167,.078) * weave, wrap);
            metalnessFactor *= 1. - wrap;
            roughnessFactor = mix(min(1.,roughnessFactor*1.12), .87, wrap);
          `);
      };
    }
    const finish = m.onBeforeCompile;
    const key = m.customProgramCacheKey();
    m.customProgramCacheKey = () => key + ":squad-grip";
    m.onBeforeCompile = (shader, renderer) => {
      finish.call(m, shader, renderer);
      shader.uniforms.uForeEnd = { value: this.foreEnd };
      shader.uniforms.uGrip = { value: this.grip };
      // Restore the blue-black finish in shade without adding lights or
      // binding another environment map. Keep the walnut and wrap matte.
      shader.fragmentShader = "uniform vec3 uForeEnd, uGrip;\n" + shader.fragmentShader
        .replace("#include <lights_physical_fragment>", /* glsl */ `
          float steel = smoothstep(.22,.77,metalnessFactor);
          diffuseColor.rgb += vec3(.005,.006,.007) * steel;
          roughnessFactor = mix(roughnessFactor,clamp(roughnessFactor,.32,.80),steel);
          #include <lights_physical_fragment>
        `)
        .replace("#include <aomap_fragment>", /* glsl */ `
          #include <aomap_fragment>
          reflectedLight.indirectSpecular *= 1. + 1.25 * steel;
          reflectedLight.indirectDiffuse *= 1.35;
        `)
        .replace("#include <opaque_fragment>", /* glsl */ `
          vec3 palm = vViewPosition + uForeEnd;
          vec3 grip = vViewPosition + uGrip;
          float proximity = max(0., 1. - min(dot(palm,palm)*134., dot(grip,grip)*195.));
          outgoingLight *= 1. - .76 * proximity * proximity;
          #include <opaque_fragment>
        `);
    };
  }
}
