import {
  AdditiveBlending, BufferAttribute, BufferGeometry, Color, Points, PointsMaterial,
  Sprite, SpriteMaterial, Vector3, Vector4,
  type Camera, type MeshStandardMaterial, type Object3D, type Texture,
} from "three";
import { BUFF_DEFINITIONS, type BuffType } from "../buffs/BuffTypes";
import type { applyFirstPersonFinish } from "./Ak47Finish";

export type BuffWeaponEvent = "pickup" | "heal" | "kill" | "clear";
const FADE_S = .22;
const RECEIVE_S = .32;
const SIPHON_S = .39;

// The glove is the source. Keep the fabric dark between folds and let the
// stitching and grazing edges catch the brightest part of the pulse.
const CLOTH = /* glsl */ `
  float luminance = min(.17, dot(outgoingLight, vec3(.23, .61, .16)));
  float rim = 1. - saturate(dot(normal, geometryViewDir));
  rim = rim * rim * rim;
  float glow = .525 * (.002 + luminance * .79) + 3.53 * rim * (.14 + luminance * 3.);
  outgoingLight += buffLight.rgb * glow + glint * (.234 * rim * rim * rim);
  // The heal lands on the cuff. Kill surges wash over both forearms.
  if (surge.x + surge.y + surge.w > 0.) {
    float cuff = length(wristLight.xyz + vViewPosition);
    float front = abs(min(cuff, length(gripLight.xyz + vViewPosition)) - surge.z);
    float wave = 1. - smoothstep(.0, .115, front);
    float fiber = .056 + 1.65 * luminance + .60 * rim;
    vec3 receive = glint * surge.x + vec3(1., .014, .114) * surge.y;
    outgoingLight += fiber * (receive * (1. - smoothstep(.025, .125, cuff))
                            + vec3(1., .037, .018) * surge.w * (.24 + wave));
  }
`;

// View-space position and radius of each patch on the animated gloves, in metres.
// Specular falloff depends on how closely the reflected ray passes the patch.
const REFLECTIONS = /* glsl */ `
  varying vec2 coverLocal;
  uniform float isCover;
  uniform vec4 palmLight, thumbLight;
  uniform vec3 volley;

  float reflectedPatch(vec4 patchLight, vec3 ray, vec3 n, float rough) {
    vec3 delta = patchLight.xyz + vViewPosition;
    float radius = patchLight.w;
    float d2 = dot(delta, delta);
    float t = max(0., dot(delta, ray));
    float miss = max(0., d2 - t*t);
    float size2 = radius*radius + t*t * rough;
    float projected = size2 / (size2 + miss);
    float facing = saturate((dot(n, delta) + radius) * inversesqrt(d2 + radius*radius));
    float attenuation = .008 / (.008 + d2);
    float specular = projected * projected * projected * min(1., t * 75.);
    return attenuation * facing * (2.67 * specular + .115 * attenuation);
  }
`;

const WEAPON = /* glsl */ `
  vec3 ray = reflect(-geometryViewDir, normal);
  float spread = roughnessFactor * roughnessFactor * .128;
  float response = reflectedPatch(palmLight, ray, normal, spread)
             + .43 * reflectedPatch(wristLight, ray, normal, spread)
             + 1.24 * reflectedPatch(thumbLight, ray, normal, spread)
             + .43 * reflectedPatch(gripLight, ray, normal, spread);
  float gloss = 1. - roughnessFactor;
  float grain = clamp(.22 + dot(outgoingLight, vec3(3.4, 6., 1.6)), .24, 1.65);
  grain *= .5 + gloss * gloss * 2.1;
  outgoingLight += buffLight.rgb * response * mix(.085, .91, metalnessFactor) * grain;

  // Twin glints. The ridge and lower lip on the curved cover reflect the
  // player's wider aura. Bound the highlights in the model's rest coordinates
  // to leave the flat receiver panel, rear sight and walnut clear.
  float band = smoothstep(.087, .093, coverLocal.y) * (1. - smoothstep(.017, .043, coverLocal.x)) * isCover;
  float front = smoothstep(.092, .123, coverLocal.x) * (1. - smoothstep(.194, .248, coverLocal.x))
              * smoothstep(.077, .1, coverLocal.y);
  if (band + front > 0.) {
    vec3 delta = thumbLight.xyz + vViewPosition;
    float arm = saturate(.55 + .51 / (1. + dot(delta, delta) * 25.));
    float steel = smoothstep(.05, .5, metalnessFactor) * clamp(.34 + .67 * grain, .54, 1.6);
    float incidence = max(0., dot(ray, normalize(vec3(.17, .60, -1.))));
    float sheen = pow(incidence, 18.);
    float gleam = sheen * sheen * sheen;
    float upper = saturate((coverLocal.y - .089) * 35.5);
    float h = upper + .042 * (ray.y - .3);
    float ridge = (h - .921) * 13.;
    float lip = (h - .229) * 9.;
    float twin = .715 * sheen + .108 * exp(-lip*lip) + .21 * exp(-ridge*ridge);
    float tube = .47 * sheen + .115 * gleam + .05 * smoothstep(.48, .74, upper);
    outgoingLight += steel * (buffLight.rgb * (band * arm * twin + front * tube)
                             + glint * (band * arm * .16 * gleam));
    // Bloodlust leaves the dark centre of the cover exposed even at full charge.
    outgoingLight += vec3(.41, .057, 1.) * volley.z * band * steel * twin * .75;
  }
  // Heat climbs from the exposed barrel into the gas tube with sustained fire.
  // Keep the sight post and the wood below it readable against the flare.
  if (volley.z > 0. && coverLocal.x > .218) {
    float tube = smoothstep(.051, .067, coverLocal.y) * (1. - smoothstep(.103, .118, coverLocal.y));
    float hot = volley.z * smoothstep(.218, .48 - .195 * volley.z, coverLocal.x);
    vec3 ember = mix(vec3(.8, .013, .18), vec3(1.6, .24, .028), hot * hot);
    outgoingLight += ember * (hot * tube * metalnessFactor * (.34 + .68 * grain));
  }
  // The ribbed magazine sits below the receiver. A narrow gold reflection
  // travels up toward the well, including under a different dominant buff.
  if (volley.x > 0. && coverLocal.x > -.064 && coverLocal.x < .089 && coverLocal.y < .04) {
    float offset = coverLocal.y - volley.y + .115 * coverLocal.x;
    float crest = 1. - smoothstep(0., .009, abs(offset));
    float tail = 1. - smoothstep(0., .036, abs(offset - .002));
    // Follow the curve of the stamping with two offset filaments. Energy
    // runs into the well even as the main band wraps back to the foot.
    float rib = coverLocal.x + .025 - 4.7 * coverLocal.y * coverLocal.y;
    float rails = 1. - smoothstep(.0006, .004, abs(abs(rib) - .017));
    float flow = .5 + .5 * cos(104. * offset + 91. * rib);
    outgoingLight += volley.x * grain * metalnessFactor
                   * (vec3(1., .344, .019) * tail + vec3(.83, .54, .17) * crest
                     + vec3(1.5, .68, .039) * rails * (.13 + flow*flow));
  }
`;

/** Attach once, before the first warmup draw. Changing buffs only updates uniforms. */
export function createAk47BuffGlow(root: Object3D, camera: Camera, map: Texture,
  caseMaterial: MeshStandardMaterial,
  { heldSurfaces, clothing }: ReturnType<typeof applyFirstPersonFinish>) {
  const joint = (name: string) => {
    const bone = root.getObjectByName(name);
    if (!bone) throw new Error(`Missing buff light joint: ${name}`);
    return bone;
  };
  const thumbBase = joint("L_thumb01"), thumbMid = joint("L_thumb02"), thumbTip = joint("L_thumb03");
  const wrist = joint("L_forearm001"), grip = joint("R_thumb02"), middle = joint("R_f_middle01");
  const bolt = joint("Bolt");
  const palmLight = new Vector4(0, 0, 0, .0291), wristLight = new Vector4(0, 0, 0, .03492);
  const thumbLight = new Vector4(0, 0, 0, .02037), gripLight = new Vector4(0, 0, 0, .03298);
  const buffLight = new Vector4(0, 0, 0, 0);
  const surge = new Vector4(0, 0, 0, 0), volley = new Vector3();
  const uniforms = {
    buffLight: { value: buffLight }, palmLight: { value: palmLight }, wristLight: { value: wristLight },
    thumbLight: { value: thumbLight }, gripLight: { value: gripLight },
    surge: { value: surge }, volley: { value: volley },
  };

  function install(material: MeshStandardMaterial, weapon: boolean, compact = false): void {
    const compile = material.onBeforeCompile;
    const key = material.customProgramCacheKey() + (compact ? "-compact-glints" : weapon ? "-twin-glints" : "-glove-glow");
    material.customProgramCacheKey = () => key;
    material.onBeforeCompile = (shader, renderer) => {
      Object.assign(shader.uniforms, uniforms);
      if (weapon) {
        shader.uniforms.isCover = { value: Number(material.name === "Satin graphite trim" || material.name === "Anodized alloy") };
        // Map the short barrel and rearward magazine to the shared heat
        // and feed effects in the shader's rest space.
        const local = compact ? "vec2(position.x * 1.55 + .095, position.y)" : "position.xy";
        shader.vertexShader = "varying vec2 coverLocal;\n" + shader.vertexShader.replace(
          "#include <begin_vertex>", "#include <begin_vertex>\ncoverLocal = " + local + ";");
        shader.fragmentShader = shader.fragmentShader.replace("void main() {", REFLECTIONS + "\nvoid main() {");
      }
      const output = "#include <opaque_fragment>";
      shader.fragmentShader = "uniform vec4 buffLight, wristLight, gripLight, surge;\n" + shader.fragmentShader.replace(
        output, `if (buffLight.a > 0.) {
          vec3 glint = mix(buffLight.rgb, vec3(buffLight.a), .46);
          ${weapon ? WEAPON : CLOTH}
        }
        ${output}`);
      // Preserve idle occlusion and apply the animated grip shadow over the reflection.
      compile.call(material, shader, renderer);
    };
  }
  for (const material of heldSurfaces) install(material, true);
  for (const material of clothing) install(material, false);

  function halo(size: number) {
    const sprite = new Sprite(new SpriteMaterial({
      map, opacity: 0, transparent: true, depthWrite: false, blending: AdditiveBlending, toneMapped: false,
    }));
    sprite.position.z = -.3;
    sprite.scale.set(size, size, 1);
    camera.add(sprite);
    return sprite;
  }
  const cuff = halo(.185), thumb = halo(.13);
  // One small burst anchored to the moving bolt. Submit its transparent points
  // with the hand halos during startup, then hide the batch between volleys.
  const sparkGeometry = new BufferGeometry();
  sparkGeometry.setAttribute("position", new BufferAttribute(new Float32Array([
    -.044, .024, 0, -.022, .037, -.005, .012, .023, -.01, .021, .012, -.013,
  ]), 3));
  const sparks = new Points(sparkGeometry, new PointsMaterial({
    color: 0xc688ff, size: .017, opacity: 0, transparent: true, depthWrite: false,
    blending: AdditiveBlending, toneMapped: false,
  }));
  // Give each fleck a short, bright filament along its projected flight path.
  sparks.material.onBeforeCompile = shader => {
    const axis = "varying vec2 flight;\n";
    shader.vertexShader = axis + shader.vertexShader.replace("#include <project_vertex>", `
      #include <project_vertex>
      vec3 origin = modelViewMatrix[3].xyz;
      vec2 drift = mvPosition.xy * origin.z - origin.xy * mvPosition.z;
      flight = vec2(drift.x, -drift.y) / max(length(drift), .000001);`);
    shader.fragmentShader = axis + shader.fragmentShader.replace("#include <map_particle_fragment>", `
      vec2 p = gl_PointCoord - .5;
      float along = dot(p, flight);
      float width = abs(dot(p, vec2(flight.y, -flight.x)) + .029 * sin(21. * along));
      float core = (1. - smoothstep(.0, .09, width)) * (1. - smoothstep(.0, .48, abs(along)));
      diffuseColor.rgb += .65 * core;
      diffuseColor.a *= .38 * exp(-22. * dot(p,p)) + core;`);
  };
  sparks.position.set(0, .12, 0);
  bolt.add(sparks);
  let warmed = false;
  sparks.onAfterRender = () => { warmed = true; };

  const color = new Color(), from = new Vector3(), to = new Vector3();
  const previous = new Vector4(), haloColor = new Color();
  let current: BuffType | null = null;
  let fade = 0, pickupAge = Infinity, healAge = Infinity, killAge = Infinity, streak = 0;
  let burstAge = Infinity, heat = 0, feedAge = Infinity, feedPhase = 0;

  function patch(target: Vector4, start: Object3D, end: Object3D, t: number): void {
    from.setFromMatrixPosition(start.matrixWorld);
    to.setFromMatrixPosition(end.matrixWorld);
    from.lerp(to, t).applyMatrix4(camera.matrixWorldInverse);
    target.set(from.x, from.y, from.z, target.w);
  }

  function clearReactions(): void {
    pickupAge = healAge = killAge = burstAge = feedAge = Infinity;
    streak = heat = fade = feedPhase = 0;
    volley.setScalar(0);
    surge.setScalar(0);
    sparks.material.opacity = 0;
    sparks.visible = !warmed;
    caseMaterial.emissive.setHex(0);
  }

  function clear(): void {
    clearReactions();
    current = null;
    buffLight.setScalar(0);
    cuff.material.opacity = thumb.material.opacity = 0;
    cuff.visible = thumb.visible = !warmed;
  }

  function reactions(dt: number): void {
    pickupAge += dt;
    healAge += dt;
    killAge += dt;
    const arrival = Math.max(0, 1 - Math.abs(pickupAge - RECEIVE_S) / .17);
    const heal = Math.max(0, 1 - Math.abs(healAge - SIPHON_S) / .19);
    const rage = Math.max(0, 1 - killAge / .46);
    surge.set(arrival * arrival, 2.2 * heal * heal, .27 * (1 - rage), streak * rage);

    // Keep the flow continuous across automatic fire, never restart a wave
    // mid-magazine. Each shot feeds the tail for another quarter second.
    feedAge += dt;
    if (feedAge < .32) feedPhase = (feedPhase + dt / .29) % 1;
    const feed = Math.min(1, Math.max(0, (.32 - feedAge) / .15));
    caseMaterial.emissive.setRGB(.65 * feed, .26 * feed, .015 * feed);
    burstAge += dt;
    heat = Math.max(0, heat - dt * 1.24);
    volley.set(feed, -.092 + feedPhase * .157, heat);
    const travel = Math.min(1, burstAge / .105);
    sparks.visible = !warmed || travel < 1 && heat > .2;
    if (sparks.visible) {
      sparks.position.set(.012, .119 - .012 * travel * travel, -.009);
      sparks.scale.setScalar(.1 + travel);
      sparks.material.opacity = Math.min(1, 1.65 * heat) * (1 - travel * travel);
    }
  }

  return {
    addWeapon(material: MeshStandardMaterial, compact: boolean) { install(material, true, compact); },
    event(event: BuffWeaponEvent): void {
      switch (event) {
        case "pickup": pickupAge = 0; break;
        case "heal": healAge = 0; break;
        case "kill":
          streak = Math.min(2.1, 1.12 + streak * .64 * Math.max(0, 1 - killAge / 2.5));
          killAge = 0;
          break;
        case "clear": clear(); break;
      }
    },
    shot(bloodlust: boolean, bottomless: boolean): void {
      if (bloodlust) {
        heat = Math.min(1, heat + .28);
        burstAge = 0;
      }
      if (bottomless) {
        if (feedAge >= .32) feedPhase = 0;
        feedAge = 0;
      }
    },
    set(type: BuffType | null, pulse: number, dt: number, reduced: boolean) {
      if (!type && !current && !thumb.visible) return;
      if (type !== current) {
        previous.copy(buffLight);
        fade = buffLight.w > 0 ? FADE_S : 0;
        if (type) {
          // Bloodlust's approved violet compensates for the warm light in Bazaar.
          color.setHex(type === "rapid_fire" ? 0xab4bff : BUFF_DEFINITIONS[type].orbColor);
          const peak = Math.max(color.r, color.g, color.b);
          const luma = .213 * color.r + .715 * color.g + .072 * color.b;
          color.multiplyScalar(1 / (peak + .5 * Math.max(0, luma - .26 * peak)));
        } else {
          pickupAge = Infinity;
        }
        current = type;
      }
      if (reduced) clearReactions();
      fade = Math.max(0, fade - dt);
      if (!type && !fade) {
        clear();
        return;
      }
      if (!reduced) reactions(dt);
      const enter = Math.min(1, pickupAge / RECEIVE_S);
      const power = type ? (.62 + .76 * pulse) * (.45 + .55 * enter + .41 * surge.x) : 0;
      const peak = Math.max(color.r, color.g, color.b);
      buffLight.set(color.r * power, color.g * power, color.b * power, power * peak);
      if (fade) {
        const t = fade / FADE_S;
        buffLight.lerp(previous, t * t * (3 - 2 * t));
      }
      // Preserve hue when blending the departing light back to a previous buff.
      const strength = buffLight.w / peak;
      haloColor.setRGB(buffLight.x, buffLight.y, buffLight.z).multiplyScalar(1 / Math.max(.001, strength));
      cuff.material.color.copy(haloColor).multiply(haloColor).lerp(haloColor, .25);
      thumb.material.color.copy(cuff.material.color);
      cuff.visible = thumb.visible = true;
      cuff.material.opacity = .256 * strength;
      thumb.material.opacity = .32 * strength;
    },
    handPoint(anchor: "wrist" | "thumb", out: Vector3) {
      const point = anchor === "wrist" ? wristLight : thumbLight;
      if (buffLight.w <= 0) {
        if (anchor === "wrist") patch(wristLight, wrist, thumbBase, .53);
        else patch(thumbLight, thumbMid, thumbTip, .76);
      }
      out.set(point.x, point.y, point.z);
    },
    update() {
      if (buffLight.w <= 0) return;
      patch(palmLight, thumbBase, wrist, .13);
      patch(wristLight, wrist, thumbBase, .53);
      patch(thumbLight, thumbMid, thumbTip, .76);
      patch(gripLight, grip, middle, .23);
      cuff.position.set(wristLight.x, wristLight.y, wristLight.z - .018);
      thumb.position.set(thumbLight.x, thumbLight.y, thumbLight.z - .024);
    },
    dispose() {
      camera.remove(cuff, thumb);
      sparks.removeFromParent();
      sparks.material.dispose();
      sparkGeometry.dispose();
      cuff.material.dispose();
      thumb.material.dispose();
    },
  };
}
