import { Mesh, MeshStandardMaterial, Vector3, type BufferGeometry, type Object3D } from "three";
import { makeMetalGrain } from "../weapons/WeaponMetal";
import { RifleMagazine, prepareMagazines, trimCarbine } from "./RifleMagazine";
import type { TraversalSurfaceResolver } from "../sim/TraversalSurfaceResolver";
import { KitSurfaces } from "../weapons/KitSurfaces";
import type { SquadId } from "../combat/CombatKit";

// One indexed draw for the whole service carbine. In the upper-body rig
// both hands and the dropped weapon use the muzzle as their common frame.
// Keep the same grip, butt, magazine and muzzle contacts on both detail tiers.
const steel = 0x414749, rail = 0x525a5c, rubber = 0x232425, lip = 0x737779;
const sand = 0x645c4b, olive = 0x494638, dark = 0x333636, lens = 0x27191b;
const coatings = {
  [steel]: [.68, .45], [rail]: [.78, .39], [lip]: [.92, .32], [dark]: [.66, .48],
  [olive]: [.12, .69], [sand]: [.04, .82], [rubber]: [.02, .87], [lens]: [.43, .16],
} as const;
let grain: ReturnType<typeof makeMetalGrain> | undefined;
const carbines = new WeakMap<BufferGeometry, BufferGeometry>();

export function buildCarbine(gun: Mesh, muzzle: Object3D, material: MeshStandardMaterial) {
  const parts = new KitSurfaces(coatings, "rolled");
  // Sliding stock with an open triangular brace, padded comb and toe.
  parts.rod(steel, "x", -783, -2, 0, 194, 14, 0, 10, 0);
  parts.rod(rail, "x", -716, -2, 0, 17, 17, 0, 10, 0);
  parts.plate(olive, [[-960,-27],[-854,-28],[-792,-19],[-779,-9],[-779,8],[-791,14],[-967,16]], 0, 39, 1.8);
  parts.plate(olive, [[-963,-87],[-936,-79],[-907,-19],[-954,9]], 0, 32, 1);
  parts.box(rubber,-964,-39,0,14,112,37,1.2,.11);
  parts.plate(olive,[[-945,-83],[-815,-37],[-811,-18],[-937,-65]],0,21,1.1);
  parts.box(dark,-840,-34,0,53,10,27,0,.19);
  parts.rod(dark,"z",-933,-39,0,36,9,0,8,0);
  parts.rod(steel,"z",-828,-29,0,31,4.4,0,7,0);
  // Receiver, captured pins, bolt cover and fire selector.
  parts.rod(steel,"x",-588,0,0,258,21,0,12,1.3);
  parts.plate(steel,[[-685,-46],[-507,-46],[-469,-22],[-469,8],[-689,8],[-710,-8],[-701,-35]],0,39,1.1);
  parts.box(rubber,-677,14,0,70,10,47,0);
  parts.plate(rail,[[-633,-16],[-539,-16],[-531,-11],[-531,2],[-633,2]],20,5,.8);
  parts.box(rubber,-582,-6,22.5,86,10,2,0);
  parts.plate(dark,[[-654,-5],[-641,-13],[-636,1],[-644,8]],22,10,1.2);
  parts.rod(steel,"x",-585,-16,23,88,2.3,0,6,0);
  parts.box(rail,-619,-22,-21,15,31,5,0);
  parts.box(rubber,-621,-15,-25,18,13,5,0);
  parts.rod(lip,"z",-666,-29,0,46,6,0,8,0);
  parts.box(rail,-676,-29,-24,24,7,5,0);
  for (const x of [-694,-545,-484]) parts.rod(lip,"z",x,-32,0,41,3.8,0,7,0);
  parts.plate(dark,[[-711,-143],[-677,-154],[-645,-47],[-682,-42],[-690,-54]],0,32,1.7);
  parts.box(rubber,-694,-146,0,36,9,33,.8,-.31);
  parts.plate(rubber,[[-667,-78],[-604,-78],[-599,-72],[-658,-70]],0,15,.85);
  parts.plate(rubber,[[-609,-76],[-599,-75],[-583,-41],[-592,-41]],0,15,0);
  parts.plate(steel,[[-644,-63],[-640,-66],[-630,-52],[-633,-43],[-639,-43]],0,7,0);
  // Straight well with a slight taper to the field magazine.
  parts.plate(steel,[[-575,-78],[-485,-66],[-479,-34],[-581,-34]],0,40,1);
  parts.plate(rail,[[-576,-79],[-485,-67],[-484,-61],[-577,-73]],0,42,.85);
  parts.plate(dark,[[-545,-206],[-478,-217],[-497,-66],[-564,-74]],0,27,1);
  parts.box(dark,-512,-211,0,72,12,31,1,-.14);
  for (const x of [-544,-525,-506]) parts.box(rail,x,-141,0,4,119,29,0,.133);
  parts.box(olive,-515,-174,0,68,13,29.5,0,-.12);
  // Slotted rail shroud and heat shields at the supporting hand.
  parts.rod(rail,"x",-468,0,0,31,23,0,10,1);
  parts.section(steel,[[-12,-23],[12,-23],[21,-14],[21,10],[13,19],[-13,19],[-21,10],[-21,-14]],-314,289,1);
  // A rail cover closes the gap under the palm as it wraps.
  parts.box(dark,-358,-22,0,180,12,27,.85);
  parts.box(rail,-434,22,0,532,6,19,0);
  // The solid optic clamp takes the place of the teeth beneath it.
  for (let x = -689; x < -175; x += 14) {
    if (x > -643 && x < -547) continue;
    parts.plate(rail,[[x-5,24],[x+5,24],[x+3.5,29.5],[x-3.5,29.5]],0,23,0);
  }
  for(const side of [-1,1]) {
    parts.plate(olive,[[-430,-14],[-422,-18],[-251,-18],[-243,-12],[-243,6],[-250,9],[-424,9],[-430,5]],side*21,5,1);
    for (const x of [-417,-257]) parts.box(sand,x,-4,side*24,8,22,2,0);
  }
  for (const x of [-417,-257]) parts.rod(dark,"z",x,-4,0,52,3.2,0,7,0);
  parts.rod(steel,"x",-98,-4,0,164,8,0,10,0);
  parts.rod(rail,"x",-162,-4,0,23,14,0,10,0);
  parts.rod(dark,"x",-29,-4,0,35,12,0,10,0);
  parts.rod(steel,"x",-10,-4,0,20,13,7,10,.9);
  // Hooded optic, mounting clamp, adjuster, objective glass and raised post.
  parts.plate(dark,[[-643,24],[-547,24],[-547,35],[-557,42],[-631,42],[-643,35]],0,32,1);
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
  parts.rod(rail,"y",-587,77,0,11,11,0,8,0);
  parts.rod(rail,"z",-584,56,18,18,11,0,8,0);
  parts.plate(steel,[[-217,25],[-190,25],[-194,46],[-202,46]],0,14,1);
  parts.rod(rail,"z",-202,32,0,18,4,0,7,0);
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
  private readonly support: Object3D;
  private magazine: RifleMagazine | undefined;

  constructor(private readonly gun: Mesh<BufferGeometry, MeshStandardMaterial>, private readonly muzzle: Object3D) {
    this.original = gun.geometry;
    this.finish = gun.material;
    this.material = gun.material = this.finish.clone();
    // Palm centres from the installed grip in hand-bone space. Neither
    // the radio gesture nor a dropped weapon should leave a dark imprint.
    const support = muzzle.parent?.getObjectByName("Hand_L");
    const trigger = muzzle.parent?.getObjectByName("Hand_R");
    if (!support || !trigger) throw new Error("Squad rifle needs both rigged hands");
    this.support = support;
    this.material.onBeforeRender = (_renderer, _scene, camera) => {
      this.foreEnd.set(-.008, .162, .048).applyMatrix4(support.matrixWorld).applyMatrix4(camera.matrixWorldInverse);
      this.grip.set(-.023, .133, -.004).applyMatrix4(trigger.matrixWorld).applyMatrix4(camera.matrixWorldInverse);
    };
    this.setSquad("raiders");
  }

  reload(phase: number | undefined, draw: number, dt: number, position: Vector3, surfaces?: TraversalSurfaceResolver): void {
    if (!draw && this.gun.geometry !== this.magazine?.geometry) return;
    this.magazine ??= new RifleMagazine(this.gun, this.muzzle, this.support, this.gun.geometry, this.squad!);
    this.magazine.update(phase, draw, dt, position, surfaces);
  }

  reset(): void { this.magazine?.reset(); }
  release(): void { this.magazine?.release(); }
  fall(dt: number): void { this.magazine?.fall(dt); }

  dispose(): void {
    this.magazine?.dispose();
    this.magazine = undefined;
  }

  setSquad(id: SquadId): void {
    if (this.squad === id) return;
    this.dispose();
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
        trimCarbine(shape);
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
            float wear = clamp(finish.x * (.19 + .58 * marks.b) + marks.a * .54, 0., 1.) * finish.y;
            vec3 part = bore * 1000.;
            float aa = max(.32,.45*max(fwidth(part.x),fwidth(part.y)));
            float close = 1.-smoothstep(1.6,4.5,aa);
            float lip = part.y + 73. - .134*(part.x+535.);
            float contact = smoothstep(0.,9.,abs(lip)) * smoothstep(0.,6.,abs(part.y-21.));
            float lower = smoothstep(-94.,-79.,part.y)*(1.-smoothstep(-45.,-40.,part.y));
            float opening = abs(part.x+580.);
            float slot = max(opening-49., abs(part.y+9.)-8.);
            if (part.z>0.) contact *= .58+.42*smoothstep(0.,5.,slot);
            diffuseColor.rgb *= (.58+.31*marks.b+.29*marks.r+.15*marks.g) * (.52+.48*contact) * (1.-.22*lower);
            if (part.y < -82. && part.x > -585.) {
              float track = part.x+525.+.13*(part.y+140.);
              float groove = abs(mod(track+9.5,19.)-9.5);
              float channel = smoothstep(1.3,3.7,groove);
              float edge = 1.-smoothstep(.36,.86+aa,abs(groove-1.8));
              diffuseColor.rgb *= (.67+.39*channel+.41*edge*close)*(.62+.38*smoothstep(0.,16.,abs(part.y+85.)));
            } else if (part.x > -455. && part.x < -172. && abs(part.z)>13.) {
              // Rounded ventilation slots in both exposed shroud faces.
              // Use the same filter width for the grip's moulded ribs.
              float along = max(abs(mod(part.x+28.,32.)-16.),abs(part.x+316.)-112.);
              float top = length(vec2(max(0.,along-6.5),part.y-13.));
              float side = min(abs(part.x+442.),abs(abs(part.x+211.)-16.));
              float recess = min(top,length(vec2(max(0.,side-6.),part.y+4.)))-3.6;
              float inset = 1.-smoothstep(-aa,aa,recess);
              float rim = 1.-smoothstep(.0,1.+aa,abs(recess-1.));
              diffuseColor.rgb *= 1.-.85*inset+.43*rim*close;
              if (abs(part.z)>22.) {
                float rib = abs(mod(part.x+1.,13.)-6.5);
                float field = smoothstep(-1.,1.+aa,min(72.-abs(part.x+337.),10.-abs(part.y+4.)));
                float relief = smoothstep(1.-aa,2.+aa,rib);
                diffuseColor.rgb *= .92+field*(.44-.63*relief)*close;
              }
            } else if (part.x < -779.) {
              float cheek = max(abs(part.x+875.)-66.,abs(part.y+5.)-10.);
              float recess = abs(length(vec2(part.x+933.,part.y+39.))-6.);
              float comb = smoothstep(-aa,aa,cheek);
              diffuseColor.rgb *= .72+.28*comb+.24*(1.-smoothstep(0.,1.+aa,min(abs(cheek),recess)))*close;
            }
            // Fine stamps on the receiver and the selector's throw arc.
            if (part.x < -475. && part.x > -705. && part.y < -17. && part.y > -45.) {
              vec2 stamp = vec2(part.x+605.,part.y+31.);
              float border = max(abs(stamp.x)-21.,abs(stamp.y)-5.);
              float marking = (1.-smoothstep(0.,aa,abs(border)))*.24;
              float cuts = step(.44,fract(stamp.x*.28))*step(.28,fract(stamp.x*.17));
              marking += cuts*(1.-smoothstep(-3.,-1.,border))*.18;
              float arc = abs(length(vec2(part.x+666.,part.y+29.))-10.);
              marking += .35*(1.-smoothstep(.25,.95+aa,arc));
              diffuseColor.rgb += vec3(.112,.105,.085)*marking*close;
            }
            diffuseColor.rgb *= .75+.25*smoothstep(0.,6.,abs(part.y-16.));
            // Turned adjustment cap with an inset coin slot. Fade the
            // milling out before it can crawl at engagement distance.
            if (abs(part.z)>26. && part.y>42.) {
              vec2 knob = vec2(part.x + 584.,part.y - 56.);
              float ring = length(knob);
              float cut = abs(dot(knob, vec2(.65,.76)));
              float line = (1.-smoothstep(.4,1.+aa,cut))*(1.-smoothstep(6.,8.,ring));
              float bevel = 1.-smoothstep(.2,1.+aa,abs(ring-8.6));
              diffuseColor.rgb *= 1. + (bevel - .79*line)*close;
            }
            if (finish.z<.19) {
              float rim = length(vec2(part.y-54.,part.z));
              diffuseColor.rgb = mix(vec3(.081,.018,.011),vec3(.004,.009,.014),smoothstep(1.,16.,rim));
              diffuseColor.rgb += vec3(.094,.112,.121)*(1.-smoothstep(.1,4.,abs(part.y+.6*part.z-58.)));
              diffuseColor.rgb += vec3(.089,.028,.007)*(1.-smoothstep(.1,2.+aa,abs(rim-14.)))*close;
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
      // Project onto the authored metal so the wrap cannot slide when the magazine leaves the well.
      if (!this.original.hasAttribute("machined")) this.original.setAttribute("machined", this.original.getAttribute("position"));
      m.color.setRGB(1.12, 1.04, .91);
      m.customProgramCacheKey = () => "scout-wrap";
      m.onBeforeCompile = shader => {
        shader.uniforms.grain = { value: grain ??= makeMetalGrain() };
        shader.uniforms.toBarrel = { value: toBarrel };
        shader.vertexShader = "attribute vec3 machined; uniform mat4 toBarrel; varying vec3 stock;\n" +
          shader.vertexShader.replace("#include <begin_vertex>", "#include <begin_vertex>\nstock = (toBarrel * vec4(machined,1.)).xyz;");
        shader.fragmentShader = "uniform sampler2D grain; varying vec3 stock;\n" +
          shader.fragmentShader.replace("#include <metalnessmap_fragment>", `#include <metalnessmap_fragment>
            vec4 fiber = texture2D(grain, stock.xy * 9.);
            float across = stock.y + .145 - .36 * (stock.x+.49);
            float along = stock.x + .87 + .11 * stock.y;
            float band = stock.x < -.74 ? along : across;
            float overlap = band+.012+.045*(stock.x<-.74 ? stock.y : stock.x+.48);
            float gap = min(abs(band)-.013,abs(band+.024)-.012);
            float margin = max(.0006, fwidth(band)*.7);
            float wrap = 1. - smoothstep(-margin,margin,gap+.003*(fiber.b-.5));
            if (stock.x > -.74 && (stock.x < -.58 || stock.x > -.39 || stock.y > -.082)) wrap = 0.;
            float seam = 1.-smoothstep(.0,.0016+margin,abs(overlap));
            float fold = 1.-smoothstep(.0,.002+margin,abs(overlap-.002));
            float thread = 1.-smoothstep(.0,.0013+margin,abs(gap+.004));
            float weave = .44 + .55*fiber.r + .40*fiber.b - .49*seam + .29*fold;
            weave += .32*thread*smoothstep(.21,.72,fiber.g)*(1.-smoothstep(.001,.003,margin));
            vec3 canvas = mix(vec3(.135,.105,.058),vec3(.222,.164,.087),smoothstep(-margin,margin,overlap));
            diffuseColor.rgb = mix(diffuseColor.rgb, canvas * weave, wrap);
            metalnessFactor *= 1. - wrap;
            roughnessFactor = mix(min(1.,roughnessFactor*1.12), .87, wrap);
          `);
      };
    }
    // Pack the two magazine ranges once during setup, before the first firefight.
    prepareMagazines(this.gun.geometry, id === "british");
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
          float walnut = smoothstep(.008,.044,diffuseColor.r-1.61*diffuseColor.g)*(1.-steel);
          diffuseColor.rgb += vec3(.013,.015,.018)*steel + vec3(.018,.011,.006)*walnut;
          roughnessFactor = max(.54*walnut,mix(roughnessFactor,clamp(roughnessFactor,.35,.80),steel));
          metalnessFactor = min(metalnessFactor,.87);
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
