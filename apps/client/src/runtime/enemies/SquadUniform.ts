import {
  BufferAttribute, CanvasTexture, Matrix4, MeshStandardMaterial, Quaternion, RepeatWrapping, SkinnedMesh, Vector2, Vector3,
  type BufferGeometry, type Object3D, type Skeleton,
} from "three";
import type { SquadId } from "../combat/CombatKit";
import { DeterministicRng, hashString32 } from "../utils/Rng";
import { buildBritish, shadeBritish } from "./BritishUniform";
import { buildBrazilian, shadeBrazilian } from "./BrazilianUniform";
import { supportSamples } from "./RaiderSupport";
import occlusion from "./uniformOcclusion.json";

type Patterns = Partial<Record<SquadId, BufferGeometry>> & { raiders: BufferGeometry };
const patterns = new WeakMap<BufferGeometry, Patterns>();

// The two wrist tabs reuse tiny trim swatches. Work in their local UVs
// so the bartacks stay on the webbing when the fingers open on release.
const GLOVE = /* glsl */ `
  vec2 gloveUv = vMapUv * 4096.;
  if (abs(gloveUv.x-296.) < 20. && abs(gloveUv.y-1448.) < 20.) {
    bool left = gloveUv.x>305.;
    vec2 tab = left ? (gloveUv-vec2(310.18,1443.39))/vec2(4.25,4.61)
                    : (gloveUv-vec2(296.,1448.))/vec2(4.25,2.63);
    float edge = max(abs(tab.x),abs(tab.y));
    float aa = max(.015,fwidth(edge)*.52);
    float cord = abs(fract(tab.x*6.)-.5);
    float seam = abs(abs(tab.y)-.77);
    float thread = (1.-smoothstep(.018,.045+aa,seam))*smoothstep(.06,.22,cord);
    float binding = smoothstep(.63,.84,edge);
    float fibre = cos(52.*tab.y)*(1.-smoothstep(.03,.09,aa));
    diffuseColor.rgb *= vec3(.78,.83,.87)*(.92-.41*binding+.11*fibre);
    diffuseColor.rgb += vec3(.19,.14,.073)*thread*(1.-smoothstep(.07,.20,aa));
  } else if (abs(gloveUv.x-216.) < 20. && abs(gloveUv.y-1512.) < 20.) {
    diffuseColor.rgb *= vec3(.52,.70,.89);
  } else if (abs(gloveUv.x-1538.)<100. && abs(gloveUv.y-3946.)<100.) {
    float rib = abs(abs(gloveUv.y-3946.)-31.);
    diffuseColor.rgb *= (.41+.54*smoothstep(1.,13.,rib))*vec3(.85,.90,.98);
  }
`;

// Calibrated together against both LODs on the wall, steps, low lip and
// ramp. Independently randomising the pack and torso can prop up the hip.
type Fit = [build: number, face: number, fullness: number, hang: number, tilt: number];
const fits: Record<SquadId, Fit[]> = {
  british: [
    [-.25, -.72, -.13, -.60, 1], [.17, .40, 0, -.15, .30], [.33, .08, -.06, .15, .10],
    [.68, -.13, .17, -1, .63], [.50, -.20, 0, -.80, -.95],
  ],
  brazilian: [
    [-.25, -.72, -.13, -.60, 1], [-.52, -.10, -.15, .76, .82], [.03, .13, -.22, .60, -.20],
    [-1, .18, .55, .95, -1], [-.26, -.24, 0, -.87, -1],
  ],
  raiders: [
    [.13, -.90, .15, -.91, 1], [.33, -.70, .30, .44, .99], [-.20, .92, .40, 1, -.85],
    [.55, .65, .50, -.45, .15], [.10, .18, .72, .80, .40],
  ],
};

// The shared swatches have a flat occlusion channel. Supply the actual
// short-range visibility of the tailored panels, leaving donor AO alone.
function attachOcclusion(geometry: BufferGeometry, squad: "british" | "brazilian", high: boolean) {
  const bytes = atob(occlusion[squad][high ? "High" : "Low"].ambient);
  const values = new Uint8Array(geometry.getAttribute("position").count).fill(255);
  const start = geometry.userData.donorCount;
  // During a pattern refit, don't apply the previous cut's AO by accident.
  if (values.length - start === bytes.length) {
    for (let i = 0; i < bytes.length; i++) values[start + i] = bytes.charCodeAt(i);
  }
  geometry.setAttribute("panelSky", new BufferAttribute(values, 1, true));
}

// A seamless leaf print. Sample the bind position so the cloth pattern
// bends with the skin and remains registered through LOD transitions.
let cloth: CanvasTexture | undefined;
function leafPrint(): CanvasTexture {
  if (cloth) return cloth;
  const tile = document.createElement("canvas");
  tile.width = tile.height = 256;
  const ctx = tile.getContext("2d")!;
  ctx.fillStyle = "#888";
  ctx.fillRect(0, 0, 256, 256);
  let seed = 91;
  const random = () => (seed = Math.imul(1664525, seed) + 1013904223 >>> 0) / 0x100000000;
  for (let i = 0; i < 110; i++) {
    const x = 256 * random(), y = 256 * random(), r = 4 + 19 * (1 - i / 110);
    ctx.fillStyle = ["#222", "#bebebe", "#555", "#dedede", "#888"][i % 5]!;
    const angle = random() * 4 - 2;
    for (let n = 0; n < 7; n++) {
      const offset = (random() - .5) * r * 2.4;
      const a = x + offset * Math.cos(angle), b = y + offset * Math.sin(angle);
      const radius = r * (.18 + .6 * random());
      for (const dx of [-256, 0, 256]) for (const dy of [-256, 0, 256]) {
        if (a + dx < -r || b + dy < -r || a + dx > 256 + r || b + dy > 256 + r) continue;
        ctx.beginPath();
        ctx.ellipse(a + dx, b + dy, radius, .55 * radius, angle + n, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }
  cloth = new CanvasTexture(tile);
  cloth.wrapS = cloth.wrapT = RepeatWrapping;
  return cloth;
}

export class SquadUniform {
  private readonly dye = new Vector2();
  private readonly finish = new Vector2();
  private readonly eyes = new Vector2();
  private readonly hood = new Vector3();
  private readonly fold = new Vector3();
  private readonly neck = new Quaternion();
  private readonly headBind = new Quaternion();
  private readonly head: Object3D | undefined;
  private foldReady = false;
  private glanceTime = 0;
  private readonly binds = new Map<Skeleton, Matrix4[]>();
  private callsign = "";
  private squad: SquadId = "raiders";
  private readonly skins: SkinnedMesh[] = [];

  constructor(model: Object3D, name: string) {
    this.head = model.getObjectByName("Head");
    for (const part of ["Raider_High", "Raider_Low"]) {
      const mesh = model.getObjectByName(part);
      if (!(mesh instanceof SkinnedMesh && mesh.material instanceof MeshStandardMaterial)) continue;
      this.skins.push(mesh);
      // SkeletonUtils clones share the source inverse array. Detach once
      // per skeleton, retaining the unmodified bind for every future refit.
      const rig = mesh.skeleton;
      if (!this.binds.has(rig)) {
        this.binds.set(rig, rig.boneInverses);
        const head = rig.bones.findIndex(bone => bone === this.head);
        if (head >= 0) this.headBind.setFromRotationMatrix(rig.boneInverses[head]!).normalize();
        rig.boneInverses = rig.boneInverses.map(m => m.clone());
      }
      const material = mesh.material;
      const previous = material.onBeforeCompile;
      const key = material.customProgramCacheKey();
      material.customProgramCacheKey = () => key + ":" + this.squad;
      material.onBeforeCompile = (shader, renderer) => {
        previous.call(material, shader, renderer);
        shader.uniforms.uSquad = { value: this.dye };
        shader.uniforms.uFinish = { value: this.finish };
        const gloves = this.squad === "raiders"
          ? "vCloth.y>1.27 && vCloth.y<1.54 && vCloth.x>.21"
          : "vRest.w==0. && vRest.y>1.2";
        shader.fragmentShader = shader.fragmentShader.replace("#include <color_fragment>",
          `#include <color_fragment>\nif (${gloves}) { ${GLOVE} }`);
        shader.fragmentShader = "uniform vec2 uSquad, uFinish;\n" + shader.fragmentShader;
        if (this.squad === "raiders") {
          shader.uniforms.uHood = { value: this.hood };
          shader.vertexShader = "uniform vec3 uHood; varying vec3 vCloth;\n" +
            shader.vertexShader.replace("#include <begin_vertex>", /* glsl */ `
              #include <begin_vertex>
              vCloth = position;
              // Loose fabric at the nape only. Both the face opening and
              // shoulder seams are pinned, with a soft falloff at the crown.
              float nape = smoothstep(1.54,1.64,position.y)*(1.-smoothstep(1.66,1.77,position.y));
              nape *= smoothstep(-.16,-.03,position.x)*(1.-smoothstep(.07,.21,position.x));
              transformed += uHood*nape;
            `);
          shader.fragmentShader = "varying vec3 vCloth;\n" + shader.fragmentShader.replace("#include <map_fragment>", /* glsl */ `
            #include <map_fragment>
            // Bleach the crown and sleeve creases, keeping warm skin
            // clear of the sun-bleached canvas at the rolled cuff.
            float exposed = max(smoothstep(.43,.53,vCloth.x),smoothstep(.245,.27,vCloth.z)*
              smoothstep(.13,.18,vCloth.x)*(1.-smoothstep(.27,.30,vCloth.x)));
            exposed *= smoothstep(1.24,1.30,vCloth.y)*(1.-smoothstep(1.42,1.46,vCloth.y))
              * smoothstep(.04,.14,diffuseColor.r-1.64*diffuseColor.g);
            float coat = smoothstep(.08,.22,diffuseColor.r-diffuseColor.b)*(1.-exposed);
            diffuseColor.rgb *= mix(vec3(1.),vec3(.61,.68,.80),exposed);
            float crown = smoothstep(1.55,1.74,vCloth.y);
            float cuff = (1.-smoothstep(.03,.17,abs(vCloth.y-1.26))) * smoothstep(.21,.30,abs(vCloth.z));
            float rub = smoothstep(.16,.39,diffuseColor.r+.12*uSquad.y);
            float wash = coat*clamp(crown+cuff,0.,1.)*rub;
            diffuseColor.rgb *= 1.+wash*(uSquad.x-.5)*vec3(.65,.92,1.);
            diffuseColor.rgb += wash*uSquad.x*vec3(.035,.056,.061);
            // Follow the two curved hood seams and the elbow dart baked by
            // wardrobe.py. A contrasting canvas insert sits inside the seam.
            if (uFinish.x > .5) {
              float seam = abs(vCloth.z-.103-.24*(vCloth.x-.21))-.074-.13*(vCloth.y-1.70);
              float edge = max(.003,.5*fwidth(seam));
              float panel = smoothstep(-edge,edge,seam);
              float hood = coat*smoothstep(1.61,1.66,vCloth.y)*smoothstep(-.03,.02,vCloth.x);
              float binding = 1.-smoothstep(.004,.009+edge,abs(seam));
              diffuseColor.rgb *= 1.-hood*(.63*(uFinish.x<1.5 ? panel : 1.-panel)+.22*binding);
            }
            if (uFinish.y > .5) {
              float dart = vCloth.y-1.372+.35*vCloth.x;
              float sleeve = coat*smoothstep(.168,.205,abs(vCloth.z))*(1.-smoothstep(.09,.16,vCloth.x));
              float yoke = smoothstep(-.012,.012,dart)*(1.-smoothstep(1.49,1.54,vCloth.y));
              diffuseColor.rgb *= 1.-.62*sleeve*(uFinish.y<1.5 ? yoke : cuff*(1.-yoke));
            }
            // The fitted cheek panel and original face use separate UV
            // islands. Carry one ribbed mask and bound seam across both.
            float glass = 0., opening = 0.;
            if (vCloth.y>1.44 && vCloth.y<1.65 && vCloth.x>.29) {
              vec3 p = vCloth;
              float cheek = abs(p.z-.142+.16*(p.y-1.54));
              float sock = smoothstep(.29,.324,p.x)*(1.-smoothstep(.366,.381,p.x))
                * (1.-smoothstep(.075,.105,cheek))*smoothstep(1.44,1.49,p.y)*(1.-smoothstep(1.61,1.65,p.y));
              float welt = cheek - .036 + .21*(p.y-1.543);
              float fold = p.y-.30*cheek;
              float aa = max(.0005,.53*fwidth(fold));
              float rib = abs(fract(fold*128.)-.5);
              float vent = (1.-smoothstep(.09,.23,rib))*(1.-smoothstep(.0012,.0035,aa))
                * smoothstep(1.50,1.518,p.y)*(1.-smoothstep(1.55,1.56,p.y))*(1.-smoothstep(-.013,-.006,welt));
              float seam = smoothstep(.001,.004+aa,abs(welt));
              vec3 knit = mix(vec3(.028,.024,.019),vec3(.018,.018,.017),smoothstep(-aa,aa,welt));
              knit *= (.53+.47*seam-.39*vent)+.29*(1.-smoothstep(.0005,.0013+aa,abs(welt+.004)));
              float across = p.z-.128;
              opening = p.y-1.588+.285*across+1.24*across*across;
              float rim = max(abs(opening)-.013,max(1.566-p.y,cheek-.065));
              glass = sock*(1.-smoothstep(-aa,aa,rim));
              knit *= .42+.58*smoothstep(.002,.006+aa,abs(rim));
              diffuseColor.rgb = mix(diffuseColor.rgb,knit,sock*.91);
              diffuseColor.rgb = mix(diffuseColor.rgb,vec3(.052,.018,.004),glass);
            }
          `);
          shader.fragmentShader = shader.fragmentShader.replace("#include <roughnessmap_fragment>",
            "#include <roughnessmap_fragment>\nroughnessFactor = mix(roughnessFactor,.32,glass);");
          // The donor marks dark cloth beneath the holster as glossy.
          // Keep the actual brass snaps and clips on their own finish.
          shader.fragmentShader = shader.fragmentShader.replace("#include <metalnessmap_fragment>", /* glsl */ `
            #include <metalnessmap_fragment>
            float thigh = smoothstep(.47,.59,vCloth.y)*(1.-smoothstep(.92,.99,vCloth.y));
            thigh *= 1.-smoothstep(.09,.21,metalnessFactor);
            float leather = smoothstep(.15,.26,vCloth.z);
            roughnessFactor = max(roughnessFactor,thigh*(.83-.14*leather));
            diffuseColor.rgb += vec3(.014,.010,.006)*thigh*(1.-smoothstep(.01,.088,diffuseColor.r));
          `);
          shader.fragmentShader = shader.fragmentShader.replace("#include <aomap_fragment>", /* glsl */ `
            #include <aomap_fragment>
            // Suppress the broad white reflection on stretched fabric
            // under a rim light while retaining the shell's edge response.
            float twill = 1. - thigh*(.79-.24*leather);
            reflectedLight.directSpecular *= twill;
            reflectedLight.indirectSpecular *= twill;
          `);
          // Preserve the baked weave and seam normals. Diffuse fibre
          // scatter is strongest on the warm hood at grazing angles.
          shader.fragmentShader = shader.fragmentShader.replace("#include <opaque_fragment>", /* glsl */ `
            if (glass>0.) {
              vec3 reflectDir = inverseTransformDirection(reflect(-normalize(vViewPosition),nonPerturbedNormal),viewMatrix);
              float horizon = smoothstep(-.005,.009,opening+.004*reflectDir.y);
              float line = abs(opening+.008-.002*reflectDir.x);
              float light = clamp(25.*length(reflectedLight.indirectDiffuse+reflectedLight.directDiffuse),.39,1.);
              vec3 amber = mix(vec3(.042,.010,.003),vec3(.216,.069,.013),horizon);
              amber += vec3(.23,.12,.046)*(1.-smoothstep(.0003,.0025,line));
              outgoingLight = mix(outgoingLight,light*amber+.23*reflectedLight.indirectSpecular,.91*glass);
            }
            float fleece = (1.-exposed)*smoothstep(.022,.095,diffuseColor.r-diffuseColor.b)
              * smoothstep(.49,.78,roughnessFactor);
            float grazing = 1.-clamp(dot(normalize(vViewPosition),nonPerturbedNormal),0.,1.);
            outgoingLight += fleece*grazing*grazing*sqrt(max(outgoingLight,vec3(0.))) * vec3(.137,.112,.082);
            #include <opaque_fragment>
          `);
          return;
        }
        shader.uniforms.uLeaves = { value: leafPrint() };
        shader.vertexShader = "attribute float fabric, panelSky; varying float vPanelSky; varying vec4 vRest;\n" +
          shader.vertexShader.replace("#include <begin_vertex>", "#include <begin_vertex>\nvRest = vec4(position, fabric); vPanelSky = panelSky;");
        shader.fragmentShader = "varying float vPanelSky; varying vec4 vRest; uniform sampler2D uLeaves;\n" +
          shader.fragmentShader;
        if (this.squad === "british") shadeBritish(shader, this.dye);
        else {
          shader.uniforms.uEyes = { value: this.eyes };
          shadeBrazilian(shader, this.dye);
        }
        // Boost the existing sky bounce where the sun is blocked. Work
        // after occlusion so the contact shadows and cloth folds survive,
        // and fade the correction out as soon as direct light takes over.
        shader.fragmentShader = shader.fragmentShader.replace("#include <aomap_fragment>", /* glsl */ `
          #include <aomap_fragment>
          float direct = dot(reflectedLight.directDiffuse, vec3(.30,.59,.11));
          float albedo = dot(diffuseColor.rgb, vec3(.30,.59,.11));
          float cover = 1.-smoothstep(.035,.50,direct/max(.001,albedo));
          reflectedLight.indirectDiffuse *= (1.+cover*skyBounce) * mix(.38,1.,vPanelSky);
          reflectedLight.indirectSpecular *= mix(.23,1.,vPanelSky);
        `);
      };
    }
    this.fit(name);
  }

  /** Alter the skin in bind space only. The low-detail shadow and the fall
   * support solver use these same matrices. No joint or grip moves. */
  fit(name: string): void {
    this.callsign = name;
    this.foldReady = false;
    this.hood.setScalar(0);
    const rng = new DeterministicRng(hashString32(name));
    this.dye.set(rng.next(), rng.next());
    // Independent headwear and garment cuts, including when two actors
    // draw the same physical fit. Both LOD materials retain this vector.
    const finish = rng.fork("finish");
    this.finish.set(finish.int(0, 3), finish.int(0, 3));
    const choices = fits[this.squad];
    const [build, face, fullness, hang, tilt] = choices[rng.int(0, choices.length)]!;
    const scout = this.squad === "brazilian", regular = this.squad === "british";
    this.glanceTime = rng.range(0, 3);
    this.eyes.set(0, 0);
    const offset = new Matrix4();
    const pivot = new Vector3();
    const anchor = new Vector3();
    for (const [rig, source] of this.binds) {
      for (const [i, bone] of rig.bones.entries()) {
        if (bone.name === "Chest" || bone.name === "Spine") {
          const size = build * (bone.name === "Chest" ? 1 : .67);
          offset.makeScale(1 + .053 * size, 1, 1 + .104 * size);
        } else if (bone.name === "Head") {
          // Keep the cheek weld and vary the breadth of the face, the
          // fit of its headwear and the way the actor holds their head.
          offset.makeRotationX(tilt * (regular ? .028 : scout ? .089 : .066))
            .scale(new Vector3(1 + .034 * face, 1 - .039 * face, 1 + .094 * face));
          pivot.set(.215, 1.62, .112);
          offset.setPosition(pivot.sub(anchor.copy(pivot).applyMatrix4(offset)));
        } else if (bone.name === "Pack") {
          // Pivot at the harness. Keep the roll and its straps on one
          // axis, with less slack in the regular's compression webbing.
          offset.makeRotationX(hang * (regular ? .046 : scout ? .18 : .088))
            .scale(new Vector3(1 + .11 * fullness, 1 + .064 * fullness, 1 + .084 * fullness));
          pivot.set(-.16, scout ? 1.18 : 1.34, -.08);
          pivot.sub(anchor.copy(pivot).applyMatrix4(offset));
          pivot.y += hang * (regular ? .021 : .039);
          offset.setPosition(pivot);
        } else continue;
        rig.boneInverses[i]!.multiplyMatrices(source[i]!, offset);
      }
    }
  }

  /** Follow one fold 14 cm behind the head pivot in the chest frame.
   * Inverse rotation returns its lag to the original cloth coordinates,
   * before skinning. Walking forward alone cannot stretch the hood. */
  followHood(dt: number): void {
    if (this.squad !== "raiders" || !this.head || !(dt > 0)) return;
    this.neck.multiplyQuaternions(this.head.quaternion, this.headBind);
    const target = this.hood.set(-.14, .08, 0).applyQuaternion(this.neck);
    if (!this.foldReady) {
      this.fold.copy(target);
      this.foldReady = true;
    }
    this.fold.lerp(target, 1 - Math.exp(-dt * 18));
    target.negate().add(this.fold).clampLength(0, .008).applyQuaternion(this.neck.invert());
  }

  look(dt: number, tracking: boolean, yaw: number): void {
    if (this.squad === "raiders") return this.followHood(dt);
    if (this.squad !== "brazilian" || !(dt > 0)) return;
    this.glanceTime += dt;
    const target = tracking ? Math.max(-1, Math.min(1, yaw * 3)) : Math.sin(this.glanceTime * 2.2);
    this.eyes.x += (target - this.eyes.x) * (1 - Math.exp(-dt * 22));
    const age = this.glanceTime % (3.2 + 1.9 * this.dye.y);
    this.eyes.y = Math.max(0, 1 - Math.abs(age - .068) / .068);
  }

  setSquad(id: SquadId): void {
    if (id === this.squad) return;
    this.squad = id;
    this.fit(this.callsign);
    for (const mesh of this.skins) {
      const variants: Patterns = patterns.get(mesh.geometry) ?? { raiders: mesh.geometry };
      if (id !== "raiders" && !variants[id]) {
        mesh.geometry = variants.raiders;
        variants[id] = id === "british" ? buildBritish(mesh) : buildBrazilian(mesh);
        attachOcclusion(variants[id], id, mesh.name === "Raider_High");
        patterns.set(variants.raiders, variants);
        patterns.set(variants[id], variants);
      }
      mesh.geometry = variants[id]!;
      if (mesh.material instanceof MeshStandardMaterial) mesh.material.needsUpdate = true;
      supportSamples(mesh);
    }
  }
}
