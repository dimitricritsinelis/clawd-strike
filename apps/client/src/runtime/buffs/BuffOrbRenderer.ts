import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  CircleGeometry,
  Color,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  Mesh,
  PlaneGeometry,
  ShaderMaterial,
  UniformsLib,
  UniformsUtils,
  type Material,
  type PerspectiveCamera,
  type Scene,
  type Texture,
} from "three";
import type { BuffOrb } from "./BuffOrb";
import { createDischarges, createStormNoise } from "./BuffOrbTextures";
import {
  BUFF_DEFINITIONS,
  BUFF_TYPES,
  ORB_BOB_AMPLITUDE_M,
  ORB_BOB_FREQUENCY_HZ,
  ORB_SPAWN_HEIGHT_OFFSET_M,
} from "./BuffTypes";

// Buffs share an instanced storm, ground light and pickup trails. Only
// spawns, pickups and slot reuse touch the per-instance GPU attributes.
type Clock = { value: number };
type Motion = { value: boolean };

const INITIAL_CAPACITY = 24;
const CAPACITY_CHUNK = 8;
const NEVER = 1.0e6;
// An extra storm pattern on the same instanced quads, with no new materials.
const CHARGED_ONE_TAP = BUFF_TYPES.length;

/** Seconds for the orb to rise out of the drop point and settle. */
const SPAWN_S = 0.55;
/** Seconds for the orb to collapse after pickup. */
const COLLECT_S = 0.3;
/** Seconds the pickup sparks live; the slot is recycled after this. */
const BURST_S = 0.62;
const WARN_S = 2.5;
const EXPIRE_OUT_S = 0.35;
const SPARK_COUNT = 14;
const HOVER_TRAVEL = ORB_SPAWN_HEIGHT_OFFSET_M - .14;
const HOVER_BOB = ORB_BOB_AMPLITUDE_M / 3;
const SINK = .2;

/** Match orbCenterAt for the one-shot transfer from a pickup to the hands. */
export function orbCenterY(orb: BuffOrb): number {
  const age = orb.getAge();
  const rise = 1 - (1 - Math.min(1, age / SPAWN_S)) ** 3;
  const bob = Math.sin(age * 2 * Math.PI * ORB_BOB_FREQUENCY_HZ + orb.bobPhase) * HOVER_BOB * rise;
  const sink = 1 - Math.min(1, Math.max(0, (orb.getLifetime() - age) / EXPIRE_OUT_S));
  return orb.spawnY - HOVER_TRAVEL * (1 - rise) + bob - sink * SINK;
}

function glslFloat(value: number): string {
  const text = String(value);
  return text.includes(".") || text.includes("e") ? text : `${text}.0`;
}

// Shared by every layer: per-slot attributes and the animation state machine.
const ORB_STATE_GLSL = /* glsl */ `
uniform float uOrbTime;
uniform bool uReduced;
attribute vec3 iOrigin;
attribute vec3 iColor;
attribute vec4 iDeep; // RGB storm color, W indexes the internal current
attribute vec4 iTimes; // spawn, end, collect, phase

const float ORB_TAU = 6.28318530718;
const float ORB_SPAWN_S = ${glslFloat(SPAWN_S)};
const float ORB_COLLECT_S = ${glslFloat(COLLECT_S)};
const float ORB_BURST_S = ${glslFloat(BURST_S)};
const float ORB_WARN_S = ${glslFloat(WARN_S)};
const float ORB_EXPIRE_OUT_S = ${glslFloat(EXPIRE_OUT_S)};
const float ORB_BOB_M = ${glslFloat(HOVER_BOB)};
const float ORB_BOB_HZ = ${glslFloat(ORB_BOB_FREQUENCY_HZ)};
const float ORB_HOVER_M = ${glslFloat(ORB_SPAWN_HEIGHT_OFFSET_M)};

struct OrbState {
  vec3 center;
  float scale;
  float glow;
  float collect;
};

float orbEaseOutCubic(float x) {
  float y = 1.0 - x;
  return 1.0 - y * y * y;
}

float orbEaseOutBack(float x) {
  float y = x - 1.0;
  return 1.0 + 2.70158 * y * y * y + 1.70158 * y * y;
}

vec3 orbCenterAt(float t) {
  float age = max(t - iTimes.x, 0.0);
  float rise = orbEaseOutCubic(clamp(age / ORB_SPAWN_S, 0.0, 1.0));
  float bob = uReduced ? 0.0 : sin(age * ORB_TAU * ORB_BOB_HZ + iTimes.w) * ORB_BOB_M * rise;
  float sink = 1.0 - clamp((iTimes.y - t) / ORB_EXPIRE_OUT_S, 0.0, 1.0);
  return iOrigin + vec3(0., -${glslFloat(HOVER_TRAVEL)} * (1. - rise) + bob - sink * ${glslFloat(SINK)}, 0.);
}

OrbState orbState() {
  OrbState s;
  float t = uOrbTime;
  float age = t - iTimes.x;
  float toEnd = iTimes.y - t;
  float collectAge = t - iTimes.z;
  float visible = step(0.0, age) * step(0.0, toEnd) * step(collectAge, ORB_COLLECT_S);
  float p = clamp(age / ORB_SPAWN_S, 0.0, 1.0);
  float c = clamp(collectAge / ORB_COLLECT_S, 0.0, 1.0);
  float leaving = clamp(toEnd / ORB_EXPIRE_OUT_S, 0.0, 1.0);
  s.center = orbCenterAt(min(t, iTimes.z));
  s.scale = visible
    * mix(0.2, 1.0, uReduced ? p : orbEaseOutBack(p))
    * leaving * leaving * (3.0 - 2.0 * leaving)
    * (1.0 - smoothstep(0.0, 1.0, c))
    * smoothstep(0.18, 0.68, distance(cameraPosition, s.center));
  float warn = 1.0 - clamp(toEnd / ORB_WARN_S, 0.0, 1.0);
  float blink = uReduced ? 0.75 : 0.5 + 0.5 * sin(toEnd * 12.0);
  float spawnFlash = (1.0 - p) * (1.0 - p);
  float collectFlash = 4.0 * c * (1.0 - c);
  s.glow = (uReduced ? 1.0 : 1.0 + 0.42 * spawnFlash + 0.45 * collectFlash)
    * (1.0 - warn * 0.6 * blink);
  s.collect = c;
  return s;
}

vec4 projectStorm(OrbState orb, vec2 offset) {
  vec4 center = viewMatrix * vec4(orb.center, 1.0);
  // Bound projected area during a walk-over before the simulation collects it.
  center.xy += offset * orb.scale * clamp(-center.z / 1.25, 0.0, 1.0);
  return center;
}
`;

// Additive layers fade toward black in fog instead of toward the fog color.
const ADDITIVE_FOG_GLSL = /* glsl */ `
#ifdef USE_FOG
  #ifdef FOG_EXP2
    float orbFog = 1.0 - exp(-fogDensity * fogDensity * vFogDepth * vFogDepth);
  #else
    float orbFog = smoothstep(fogNear, fogFar, vFogDepth);
  #endif
  orbColor *= 1.0 - orbFog;
#endif
`;

// Instances share a draw, so three.js cannot sort translucent cores within
// it. For stacks, seed depth just inside the rim before adding the filaments.
function createOcclusionMaterial(time: Clock, reduced: Motion): ShaderMaterial {
  return new ShaderMaterial({
    name: "occlusion",
    uniforms: { uOrbTime: time, uReduced: reduced },
    transparent: true,
    colorWrite: false,
    vertexShader: /* glsl */ `
${ORB_STATE_GLSL}
void main() {
  gl_Position = projectionMatrix * projectStorm(orbState(), position.xy);
}`,
    fragmentShader: "void main() { gl_FragColor = vec4(0.0); }",
  });
}

function createStormMaterial(time: Clock, reduced: Motion, arcs: Texture | null, noise: Texture): ShaderMaterial {
  const material = new ShaderMaterial({
    name: "storm",
    uniforms: UniformsUtils.merge([UniformsLib.fog]),
    fog: true,
    transparent: true,
    premultipliedAlpha: true,
    depthWrite: false,
    vertexShader: /* glsl */ `
#include <common>
#include <fog_pars_vertex>
${ORB_STATE_GLSL}
varying vec2 vPosition;
varying vec3 vBright, vDeep;
varying float vTime, vGlow;
varying vec3 vKnots[6];
flat varying float vPower;

void main() {
  OrbState orb = orbState();
  vPosition = position.xy;
  vec4 mvPosition = projectStorm(orb, vPosition * .31);
  vBright = iColor;
  vDeep = iDeep.rgb;
  vPower = iDeep.w;
  vTime = iTimes.w * 3.1 + (uReduced ? 0.0 : uOrbTime - iTimes.x + orb.collect * 0.33);
  vGlow = orb.glow;
  // The six transient bright points are shared by every pixel of this orb.
  for (int i = 0; i < 6; i++) {
    float phase = float(i);
    float t = vTime;
    float a = phase*2.4 + t*(.18 + .08*sin(phase*34.)) + .22*sin(t*1.3 + phase);
    vec2 center = vec2(cos(a), sin(a)) * (.991 + .029*sin(t*4.8 + phase*2.1));
    float strength = .22 + .78*pow(.5 + .5*cos(9.*t + phase*8.22), 3.);
    vKnots[i] = vec3(center, strength);
  }
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
}`,
    fragmentShader: /* glsl */ `
#include <common>
#include <fog_pars_fragment>
varying vec2 vPosition;
varying vec3 vBright, vDeep;
varying float vTime, vGlow;
varying vec3 vKnots[6];
flat varying float vPower;
uniform sampler2D uArcs;
uniform highp sampler3D uNoise;

mat2 rotate2(float a) {
  float c = cos(a), s = sin(a);
  return mat2(c, -s, s, c);
}

float noiseAt(vec3 p) {
  return texture(uNoise, p * (1.0 / 32.0)).r;
}

float turbulence(vec3 p) {
  float density = 0.0;
  float weight = 0.5;
  for (int i = 0; i < 4; i++) {
    density += weight * noiseAt(p);
    weight *= 0.5;
    p = mat3(0., .8, .6, -.8, .36, -.48, -.6, -.48, .64) * p * 2.13 + vec3(7.5, 11.1, 2.8);
  }
  return density;
}

vec3 rays(vec2 coord, float bias) {
  return texture2D(uArcs, coord * .25 + .5, bias).rgb * 1.28;
}

${BUFF_TYPES.map((type, i) => `const float POWER_${type} = ${i}.0;`).join("\n")}
const float POWER_charged = ${glslFloat(CHARGED_ONE_TAP)};
// Preserve the light in a filament smaller than a pixel at long range.
float filament(float offset, float width, float pixel) {
  float d = offset / max(width, .7 * pixel);
  return min(1., width / pixel) * (exp(-d*d) + .16 * exp(-.05*d*d));
}

// One path per instance, behind the shared electric rim. The sphere's
// gas and projected thickness bend the currents as they pass through it.
float current(vec2 p, float z, float r, float t, float drift, float pixel) {
  vec2 q = p + drift * vec2(.13, -.09);
  float a = atan(q.y, q.x);
  if (vPower == POWER_speed_boost) {
    // Wind shears with accelerating tips.
    vec2 s = rotate2(.72) * q;
    float x = (s.x + .26*z + drift*.14) * 3.8;
    float tail = fract(.65*s.y - 1.35*t + 2.4*sin(floor(x)+.5));
    return filament(fract(x)-.5, .064, pixel*3.8) * (.08 + 1.25*tail*tail) * smoothstep(0., .12, 1.-tail);
  }
  if (vPower == POWER_rapid_fire) {
    float spiral = 2.*a + 9.*r - t*3.8 + 2.4*drift;
    float flare = .55 + .45*cos(t*6. - 5.*r);
    return (.24 + .55*flare) * filament(sin(spiral), .19, pixel*10.) * smoothstep(.08,.43,r);
  }
  if (vPower == POWER_unlimited_ammo) {
    // Fresh beads run up a double helix.
    vec2 s = rotate2(-.45) * q;
    float u = s.x*3.6 + 2.7*t + drift*.43;
    float d = abs(s.y) - .24*abs(sin(u));
    float bead = filament(cos(u), .25, 3.*pixel);
    return filament(d, .022 + .035*bead, pixel) * (.22 + .6*bead);
  }
  if (vPower == POWER_health_boost) {
    // Edges where the two most exposed faces of a tumbling crystal meet.
    vec3 crystal = vec3(p,z);
    crystal.xz = rotate2(.48*t)*crystal.xz;
    crystal.yz = rotate2(.27*t)*crystal.yz;
    vec3 face = abs(crystal);
    float high = max(face.x,max(face.y,face.z));
    float second = max(min(face.x,face.y),min(max(face.x,face.y),face.z));
    return (.21 + .55*face.y) * filament(high-second, .031, pixel) + .066*face.x*face.x;
  }
  if (vPower == POWER_vampire) {
    // Globules stretch into flowing wakes as they circulate.
    float vein = length(q) - .53 - .095*sin(2.*a + 1.6*t) - .09*drift;
    float u = 3.*(a - t*1.6);
    float head = filament(sin(u*.5), .22, 3.*pixel);
    float wake = pow(.5 + .5*cos(u+.82),3.);
    return filament(vein, .018 + .025*wake + .068*head, pixel) * (.13 + .92*head + .47*wake);
  }
  if (vPower == POWER_one_tap || vPower == POWER_charged) {
    vec2 s = rotate2(.68+.08*sin(t)) * p;
    float snap = .45 + .55*pow(.5+.5*cos(t*4.), 5.);
    float lance = filament(s.x + .085*drift, .014, pixel);
    return snap * (lance + .85*filament(length(s),.11,pixel) + .16*filament(s.y,.026,pixel)*z);
  }
  if (vPower == POWER_god_mode) {
    // A drifting aurora with a bright horizon.
    vec2 s = rotate2(-.35) * p;
    float veil = s.y - .24*sin(s.x*4. + t) - drift*.2;
    float rays = .5 + .5*cos(34.*s.x + 6.*drift + t*2.);
    return .52*filament(veil,.027,pixel) + .3*rays*rays*exp(-abs(veil)*3.);
  }
  if (vPower == POWER_chain_lightning) {
    // Pull the existing fork networks through the center in alternating bursts.
    vec2 storm = rotate2(.36*t)*p + drift*.21;
    vec3 flash = smoothstep(vec3(-.45),vec3(.82),sin(t*vec3(6.2,7.1,8.6)+vec3(0.,2.,4.)));
    return .94*dot(rays(storm*.92+vec2(.89,0.),-.35) + rays(storm*.92-vec2(.89,0.),-.35), .22+flash);
  }
  if (vPower == POWER_explosive_rounds) {
    // Sparks fly off an unstable center with staggered fuses.
    float sector = a * (18. / PI2);
    float spark = fract(sin(floor(sector)*31.) * 21.41);
    float head = fract(1.07*t + spark);
    float at = fract(sector) - mix(.28,.72,spark);
    float burst = filament(at,.094, pixel*4.) * filament(r-head,.14,pixel);
    return .52*burst + (.18 + .84*pow(.5+.5*sin(t*6.7),4.))*filament(r,.18,pixel);
  }
  if (vPower == POWER_bullet_time) {
    // Suspended motes almost frozen inside the live rim.
    vec2 field = rotate2(.053*t) * p * 5.2;
    // Sample texel centers so neighboring motes do not line up. Keep each
    // glow inside its cell to avoid hard edges in the suspended cloud.
    vec3 seed = vec3(floor(field), 0.) * 3. + .5;
    vec2 pos = vec2(noiseAt(seed), noiseAt(seed+7.));
    float size = noiseAt(seed+13.);
    float d = length(fract(field) - (.21+.58*pos));
    float halo = 1. - smoothstep(.025, .21, d);
    return halo * filament(d, .044 + .073*size, 5.2*pixel) * (.16 + size*size);
  }
  if (vPower == POWER_aimbot) {
    vec2 focus = q - .17*vec2(sin(1.6*t),cos(1.2*t));
    float dist = length(focus);
    float line = sin(atan(focus.y,focus.x)*3.+dist+.4*t);
    float lock = fract(dist + .91*t);
    return filament(dist,.095,pixel) + .73*filament(line,.105,3.*pixel)*filament(lock-.48,.23,pixel);
  }
  // Berserker: a heartbeat pushes new tongues through the rising fire.
  float beat = .5+.5*cos(t*5.8);
  float fire = .26 + .37*beat - p.y - abs(q.x)*1.08 + drift*1.23;
  float embers = filament(fire-.32, .052, pixel) + .8*filament(fire+.13, .046, pixel);
  return (.18 + .36*beat) * embers + .18*beat*smoothstep(0.,.53,fire);
}
void main() {
  vec2 p = vPosition;
  float r = length(p);
  float pixel = fwidth(p.x);
  float w = max(.009, .72 * fwidth(r));

  // Sample a rotating hemisphere. Twisting by depth keeps the surface and
  // the submerged currents moving at different speeds.
  float t = vTime;
  float curl = .5;
  vec3 core = vec3(0.);
  if (r < 1.09) {
    float z = sqrt(max(0., 1. - r*r));
    vec3 sphere = vec3(p, z);
    float flow = vPower == POWER_bullet_time ? .12*t : t;
    sphere.xz = rotate2(.43*flow) * sphere.xz;
    sphere.xy = rotate2(.44*sin(.6*flow) + 1.75*z) * sphere.xy;
    curl = turbulence(sphere * 2.2 + vec3(.18*flow, .19*flow, 0.));
    float mist = turbulence(sphere * 3.15 + vec3(.35*flow, 0., .31*flow) + curl*3.8);
    float f = mist + .5*curl;
    float veins = pow(max(0., 1. - abs(f-.88)*4.), 4.);
    float jet = pow(smoothstep(.5, .92, f), 3.) * (.65 + .35*mist);
    float veil = .024 + .235*jet + .057*veins;
    float fresnel = pow(1. - z, 3.);
    core = vec3(.0012, .0006, .0025) + vDeep * (veil + .08*fresnel)
      + vBright * (.014*jet + .012*veins*jet);
    float currentLight = max(0., current(p, z, r, t, mist + curl - .97, pixel))
      * (1. - smoothstep(.72, .96, r));
    core += vBright * currentLight * .62 + vec3(.38,.31,.26) * currentLight*currentLight;
  }

  // Broken, luminous rim and thin wisps beyond it.
  float a = atan(p.y, p.x);
  float d = r - 1. + .013*sin(a*5. + .3*t) + .013*(curl - .5);
  float smoke = turbulence(vec3(rotate2(t*-.49 + 1.7*r) * p * 4.4, 1.35*t));
  float charge = .57 + .25*sin(4.*a + t*2.8) + .18*sin(a*9. - t*2.6);
  float streamer = pow(smoothstep(.38, .78, smoke), 1.4);
  vec3 light = mix(vDeep, vBright, .3);
  vec3 air = light * exp(-abs(d)*5.) * (.097 + .64*streamer) * (.35 + .7*charge);
  float line = (.5 + charge*.92) * exp(-abs(d)*1.1/w);
  float rimHot = pow(clamp(.35*charge + smoke, 0., 1.), 7.);
  float corona = exp(-abs(d)*26.) * (.026 + rimHot*.53);
  air += vBright * (line*.44 + corona) + vec3(.84, .77, .63) * line * rimHot*.52;

  // Drive separate forks in opposite directions. Sample the same mip chain
  // again at lower resolution for a tight glow without a postprocessing pass.
  vec2 bend = vec2(noiseAt(vec3(p*8.4, t*4.5)), noiseAt(vec3(p*7.6, -t*4.6))) - .5;
  vec2 arc = rotate2(.19*t)*p + .041*bend;
  vec2 arc2 = rotate2(-.27*t + .75)*vec2(-p.x, p.y) + .062*bend;
  vec3 pulse = .05 + .95 * smoothstep(vec3(-.4), vec3(.92),
    sin(t*vec3(7.7, 9.3, 12.8) + vec3(0., 1.2, 3.8) + p.xyx*4.7));
  float amp = .74 + .34*sin(t*18.2) + .25*sin(t*31.);
  float beams = dot(rays(arc, -.55), pulse) + .22*dot(rays(arc2, -.45), pulse.zxy);
  float bloom = dot(rays(arc, 1.5), pulse) + .22*dot(rays(arc2, 1.5), pulse.zxy);
  float hot = 0.;
  for (int i = 0; i < 6; i++) {
    vec2 offset = p - vKnots[i].xy;
    float h = dot(offset, offset);
    hot += vKnots[i].z * (.0015/(h + .0004) + .095*exp(-h*32.));
  }

  vec3 discharge = mix(vBright, vDeep, .24) * (beams*1.47 + bloom*1.28 + hot*.89);
  discharge += mix(vBright, vec3(1., .90, .74), .54) * (beams*beams*1.88 + hot*hot*.83);
  float farCharge = smoothstep(.017, .064, pixel);
  float filaments = dot(rays(arc2*1.057, -.38), pulse.yzx);
  discharge += mix(vDeep, vBright, .56) * (filaments*1.15 + beams*.42) * (1.-smoothstep(.68, .98, r));
  discharge *= 1. + .42*farCharge;
  float cover = (1. - smoothstep(-w, w, d)) * .973;
  float plasma = pow(smoothstep(.33, .88, .6*smoke + .4*curl), 1.8);
  vec3 energy = air + discharge * (.48*amp + .51) * (.77 + .23*exp(-abs(d)*2.8));
  energy += mix(vBright, vDeep, .59) * (.013 + .056*farCharge) * exp(-abs(d)*8.);
  energy += light * plasma * .044 * exp(-abs(d)*3.2);
  vec3 orbColor = (core * cover + energy*vGlow) * (1. - smoothstep(1.52, 1.8, r));
  if (vPower == POWER_charged) {
    // A white-blue diamond and twin chevrons stay legible with motion off.
    float frame = filament(abs(p.x) + abs(p.y) - 1.58, .055, pixel);
    float chevrons = filament(abs(p.y + .8*abs(p.x) - .15) - .26, .072, pixel)
      * (1. - smoothstep(.39, .52, abs(p.x)));
    orbColor += vec3(.56, 1., 1.4) * (frame + 1.4*chevrons) * vGlow;
  }
  ${ADDITIVE_FOG_GLSL}
  #ifdef USE_FOG
    cover *= 1. - orbFog;
  #endif
  gl_FragColor = vec4(orbColor, cover);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`,
  });
  material.uniforms.uOrbTime = time;
  material.uniforms.uReduced = reduced;
  material.uniforms.uArcs = { value: arcs };
  material.uniforms.uNoise = { value: noise };
  return material;
}

function createPoolMaterial(timeUniform: Clock, reduced: Motion): ShaderMaterial {
  const material = new ShaderMaterial({
    name: "pool",
    uniforms: UniformsUtils.merge([UniformsLib.fog]),
    fog: true,
    transparent: true,
    depthWrite: false,
    blending: AdditiveBlending,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
    vertexShader: /* glsl */ `
#include <common>
#include <fog_pars_vertex>
${ORB_STATE_GLSL}
varying vec2 vPool;
varying vec3 vColor;
varying float vStrength;

void main() {
  OrbState orb = orbState();
  float size = 1.86 * min(orb.scale, 1.0);
  float groundY = iOrigin.y - ORB_HOVER_M + 0.02;
  vec3 world = vec3(orb.center.x + position.x * size, groundY, orb.center.z - position.y * size);
  vec4 mvPosition = viewMatrix * vec4(world, 1.0);
  vPool = position.xy * 2.0;
  vColor = mix(iColor, iDeep.rgb, 0.31);
  float height = clamp((orb.center.y - groundY) / ORB_HOVER_M, 0.3, 1.6);
  vStrength = orb.glow * (1.0 - orb.collect) / height;
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
}`,
    fragmentShader: /* glsl */ `
#include <common>
#include <fog_pars_fragment>
varying vec2 vPool;
varying vec3 vColor;
varying float vStrength;

void main() {
  float r = dot(vPool, vPool);
  float pool = (0.06 * exp(-5.0*r) + 0.22 * exp(-24.0*r)) * (1.0 - smoothstep(0.56, 1.0, r));
  vec3 orbColor = vColor * pool * vStrength;
  ${ADDITIVE_FOG_GLSL}
  gl_FragColor = vec4(orbColor, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`,
  });
  material.uniforms.uOrbTime = timeUniform;
  material.uniforms.uReduced = reduced;
  return material;
}

function createSparkMaterial(timeUniform: Clock, reduced: Motion): ShaderMaterial {
  const material = new ShaderMaterial({
    name: "sparks",
    uniforms: UniformsUtils.merge([UniformsLib.fog]),
    fog: true,
    transparent: true,
    depthWrite: false,
    blending: AdditiveBlending,
    vertexShader: /* glsl */ `
#include <common>
#include <fog_pars_vertex>
${ORB_STATE_GLSL}
attribute float aSpark;
varying vec2 vUv;
varying vec3 vColor;
varying float vStrength;

void main() {
  float age = uOrbTime - iTimes.z;
  if (uReduced || age < 0.0 || age > ORB_BURST_S) {
    gl_Position = vec4(0.0, 0.0, 2.0, 1.0);
    return;
  }
  vec3 h = fract(vec3(0.755, 0.57, 0.438) * aSpark + iTimes.w * vec3(0.673, 0.283, 0.797));
  float t = iTimes.z - iTimes.x;
  float life = fract(h.x + t * (0.37 + 0.32 * h.y));
  float orbit = h.y * ORB_TAU + t * (0.78 + 0.55 * h.z);
  // Gather into the core. The hand transfer owns the outward motion.
  float gather = smoothstep(.05 * h.y, ORB_COLLECT_S + .08*h.z, age);
  float angle = orbit + gather * 1.34;
  vec2 dir = vec2(cos(angle), sin(angle));
  float radius = (.34 + .12*h.z + .1*life*life) * (1. - .92*gather);
  float fade = 1. - smoothstep(.10, ORB_BURST_S - .13*h.y, age);
  float size = (.032 + .023*h.y) * fade;
  vec2 offset = dir * (radius + position.y * size * (1. + 2.4*gather));
  offset += vec2(dir.y, -dir.x) * size * position.x;
  vec4 mvPosition = viewMatrix * vec4(orbCenterAt(iTimes.z), 1.);
  mvPosition.xy += offset * clamp(-mvPosition.z / 1.25, 0., 1.);
  vUv = uv;
  vColor = mix(iColor, vec3(1.0), 0.18 * h.y);
  vStrength = (.62 + .34*h.x) * fade;
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
}`,
    fragmentShader: /* glsl */ `
#include <common>
#include <fog_pars_fragment>
varying vec2 vUv;
varying vec3 vColor;
varying float vStrength;

void main() {
  float d = length(vUv - 0.5) * 2.0;
  float falloff = 1.0 - clamp(d, 0.0, 1.0);
  vec3 orbColor = vColor * falloff * falloff * vStrength;
  ${ADDITIVE_FOG_GLSL}
  gl_FragColor = vec4(orbColor, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`,
  });
  material.uniforms.uOrbTime = timeUniform;
  material.uniforms.uReduced = reduced;
  return material;
}

function createSparkGeometry(): BufferGeometry {
  const positions = new Float32Array(SPARK_COUNT * 4 * 3);
  const uvs = new Float32Array(SPARK_COUNT * 4 * 2);
  const sparkIds = new Float32Array(SPARK_COUNT * 4);
  const indices: number[] = [];
  const corners = [[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]] as const;
  for (let spark = 0; spark < SPARK_COUNT; spark += 1) {
    for (let corner = 0; corner < 4; corner += 1) {
      const vertex = spark * 4 + corner;
      positions[vertex * 3] = corners[corner]![0];
      positions[vertex * 3 + 1] = corners[corner]![1];
      uvs[vertex * 2] = corners[corner]![0] + 0.5;
      uvs[vertex * 2 + 1] = corners[corner]![1] + 0.5;
      sparkIds[vertex] = spark;
    }
    const base = spark * 4;
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(positions, 3));
  geometry.setAttribute("uv", new BufferAttribute(uvs, 2));
  geometry.setAttribute("aSpark", new BufferAttribute(sparkIds, 1));
  geometry.setIndex(indices);
  return geometry;
}

type SlotAttributes = {
  origin: InstancedBufferAttribute;
  color: InstancedBufferAttribute;
  deep: InstancedBufferAttribute;
  times: InstancedBufferAttribute;
};

function createSlotAttributes(capacity: number, previous?: SlotAttributes): SlotAttributes {
  const make = (itemSize: number, old?: InstancedBufferAttribute): InstancedBufferAttribute => {
    const array = new Float32Array(capacity * itemSize);
    if (old) {
      array.set(old.array as Float32Array);
    }
    return new InstancedBufferAttribute(array, itemSize);
  };
  const attributes = {
    origin: make(3, previous?.origin),
    color: make(3, previous?.color),
    deep: make(4, previous?.deep),
    times: make(4, previous?.times),
  };
  const times = attributes.times.array as Float32Array;
  const firstNew = previous ? previous.times.count : 0;
  for (let slot = firstNew; slot < capacity; slot += 1) {
    times[slot * 4] = NEVER;
    times[slot * 4 + 1] = -NEVER;
    times[slot * 4 + 2] = NEVER;
  }
  return attributes;
}

// Convert the full drop pool to linear space once, before any orb spawns.
const ORB_COLORS = new Map(BUFF_TYPES.map((type, index) => [type, {
  index,
  bright: new Color(BUFF_DEFINITIONS[type].orbColor),
  deep: new Color(BUFF_DEFINITIONS[type].orbEmissive),
}] as const));

export class BuffOrbRenderer {
  private readonly scene: Scene;
  private readonly arcs = createDischarges();
  private readonly noise = createStormNoise();
  private readonly motionPreference = typeof window === "undefined" ? null : window.matchMedia("(prefers-reduced-motion: reduce)");
  private readonly reduced = { value: this.motionPreference?.matches ?? false };
  private burstUntil = 0;
  private readonly sparks: Mesh;
  private readonly occlusion: Mesh;
  private readonly timeUniform = { value: 0 };
  private readonly layers: Mesh<InstancedBufferGeometry, Material>[] = [];
  private readonly materials: Material[] = [];
  private attributes: SlotAttributes;
  private capacity: number;
  /** Seconds at which a slot no longer draws anything; NaN when free. */
  private releaseAt: Float64Array;
  private slotOwner: (BuffOrb | null)[];
  private freeSlots: number[] = [];
  private liveSlots = 0;
  private highWater = 0;
  private warmupSlot = -1;

  constructor(scene: Scene, initialCapacity = INITIAL_CAPACITY) {
    this.scene = scene;
    this.capacity = Math.max(1, initialCapacity);
    this.attributes = createSlotAttributes(this.capacity);
    this.releaseAt = new Float64Array(this.capacity).fill(Number.NaN);
    this.slotOwner = new Array<BuffOrb | null>(this.capacity).fill(null);
    for (let slot = this.capacity - 1; slot >= 0; slot -= 1) this.freeSlots.push(slot);

    const time = this.timeUniform;
    const disc = new CircleGeometry(.298, 16);
    const quadBase = new PlaneGeometry(1, 1);
    // Trim empty corners before the fragment work. The visible radius is 1,
    // and even the longest sparks end at 1.8.
    const storm = new CircleGeometry(1.82, 16);
    const sparkBase = createSparkGeometry();
    const specs: [BufferGeometry, Material][] = [
      [disc, createOcclusionMaterial(time, this.reduced)],
      [quadBase, createPoolMaterial(time, this.reduced)],
      [storm, createStormMaterial(time, this.reduced, this.arcs, this.noise)],
      [sparkBase, createSparkMaterial(time, this.reduced)],
    ];
    for (const [base, material] of specs) {
      const geometry = new InstancedBufferGeometry().copy(base as InstancedBufferGeometry);
      geometry.instanceCount = 0;
      const mesh = new Mesh(geometry, material);
      mesh.name = `buff-orb-${material.name}`;
      mesh.frustumCulled = false;
      mesh.renderOrder = 1 + this.layers.length;
      mesh.raycast = () => {}; // Pickup rays use the simulation bounds.
      mesh.matrixAutoUpdate = false;
      mesh.visible = false;
      this.layers.push(mesh);
      this.materials.push(material);
      scene.add(mesh);
    }
    this.occlusion = this.layers[0]!;
    this.sparks = this.layers[3]!;
    disc.dispose();
    storm.dispose();
    quadBase.dispose();
    sparkBase.dispose();
    this.bindAttributes();
  }

  getCapacity(): number {
    return this.capacity;
  }

  spawn(orb: BuffOrb): void {
    if (orb.renderSlot >= 0) return;
    const slot = this.allocateSlot();
    const colors = ORB_COLORS.get(orb.getBuffType())!;
    const position = orb.getPosition();
    const now = this.timeUniform.value;
    const end = now + orb.getLifetime() - orb.getAge();
    this.writeVec3(this.attributes.origin, slot, position.x, position.y, position.z);
    this.writeVec3(this.attributes.color, slot, colors.bright.r, colors.bright.g, colors.bright.b);
    this.writeCore(slot, orb.charged ? { deep: colors.deep, index: CHARGED_ONE_TAP } : colors);
    this.writeTimes(slot, now - orb.getAge(), end, NEVER, orb.bobPhase);
    this.slotOwner[slot] = orb;
    this.releaseAt[slot] = end;
    orb.renderSlot = slot;
  }

  /** Starts the pickup collapse and sparks; the slot frees itself when they finish. */
  collect(orb: BuffOrb): void {
    const slot = orb.renderSlot;
    if (slot < 0) return;
    orb.renderSlot = -1;
    this.slotOwner[slot] = null;
    const now = this.timeUniform.value;
    const times = this.attributes.times.array as Float32Array;
    times[slot * 4 + 1] = Math.max(times[slot * 4 + 1]!, now + COLLECT_S);
    times[slot * 4 + 2] = now;
    this.markDirty(this.attributes.times, slot);
    this.releaseAt[slot] = now + BURST_S;
    this.burstUntil = now + BURST_S;
    this.sparks.visible = !this.reduced.value;
  }

  /** Frees an orb's slot without a burst (expiry or clearing). */
  remove(orb: BuffOrb): void {
    const slot = orb.renderSlot;
    if (slot < 0) return;
    orb.renderSlot = -1;
    this.freeSlot(slot);
  }

  clear(): void {
    for (let slot = 0; slot < this.capacity; slot += 1) {
      const owner = this.slotOwner[slot];
      if (owner) owner.renderSlot = -1;
      if (!Number.isNaN(this.releaseAt[slot]!)) this.freeSlot(slot);
    }
    this.warmupSlot = -1;
    this.burstUntil = 0;
  }

  update(deltaSeconds: number): void {
    const now = this.timeUniform.value + deltaSeconds;
    this.timeUniform.value = now;
    if (this.liveSlots === 0) return;
    this.reduced.value = this.motionPreference?.matches ?? false;
    this.sparks.visible = this.showTrails();
    for (let slot = 0; slot < this.highWater; slot += 1) {
      const releaseAt = this.releaseAt[slot]!;
      if (!Number.isNaN(releaseAt) && releaseAt <= now && this.slotOwner[slot] === null && slot !== this.warmupSlot) {
        this.freeSlot(slot);
      }
    }
  }

  /**
   * Shows one idle orb in front of the camera so boot-time compilation and
   * the hidden warmup render build every orb program and upload its buffers.
   * The returned function removes it.
   */
  warmup(camera: PerspectiveCamera): () => void {
    if (this.warmupSlot < 0) {
      const slot = this.allocateSlot();
      const forward = camera.getWorldDirection(camera.position.clone());
      const colors = ORB_COLORS.get(BUFF_TYPES[0])!;
      this.writeVec3(
        this.attributes.origin,
        slot,
        camera.position.x + forward.x * 4,
        camera.position.y - 0.35,
        camera.position.z + forward.z * 4,
      );
      this.writeVec3(this.attributes.color, slot, colors.bright.r, colors.bright.g, colors.bright.b);
      this.writeCore(slot, colors);
      const now = this.timeUniform.value;
      this.writeTimes(slot, now - 1, now + NEVER, NEVER, 0);
      this.releaseAt[slot] = now + NEVER;
      this.warmupSlot = slot;
      this.sparks.visible = this.occlusion.visible = true;
    }
    return () => {
      if (this.warmupSlot >= 0) {
        this.freeSlot(this.warmupSlot);
        this.warmupSlot = -1;
      }
    };
  }

  dispose(): void {
    for (const mesh of this.layers) {
      this.scene.remove(mesh);
      mesh.geometry.dispose();
    }
    for (const material of this.materials) material.dispose();
    this.arcs?.dispose();
    this.noise.dispose();
    this.layers.length = 0;
    this.materials.length = 0;
    this.liveSlots = 0;
    this.highWater = 0;
  }

  private allocateSlot(): number {
    if (this.freeSlots.length === 0) this.grow();
    // Lowest free slot first keeps the drawn range compact.
    let bestIndex = 0;
    for (let index = 1; index < this.freeSlots.length; index += 1) {
      if (this.freeSlots[index]! < this.freeSlots[bestIndex]!) bestIndex = index;
    }
    const slot = this.freeSlots[bestIndex]!;
    this.freeSlots[bestIndex] = this.freeSlots[this.freeSlots.length - 1]!;
    this.freeSlots.pop();
    this.liveSlots += 1;
    this.setHighWater(Math.max(slot + 1, this.highWater));
    return slot;
  }

  private freeSlot(slot: number): void {
    if (Number.isNaN(this.releaseAt[slot]!)) return;
    this.releaseAt[slot] = Number.NaN;
    this.slotOwner[slot] = null;
    this.writeTimes(slot, NEVER, -NEVER, NEVER, 0);
    this.freeSlots.push(slot);
    this.liveSlots -= 1;
    let highWater = this.highWater;
    while (highWater > 0 && Number.isNaN(this.releaseAt[highWater - 1]!)) highWater -= 1;
    this.setHighWater(highWater);
  }

  private showTrails(): boolean {
    return this.warmupSlot >= 0 || (!this.reduced.value && this.timeUniform.value < this.burstUntil);
  }

  private setHighWater(highWater: number): void {
    this.highWater = highWater;
    for (const mesh of this.layers) {
      mesh.geometry.instanceCount = highWater;
      mesh.visible = highWater > 0;
    }
    this.sparks.visible = highWater > 0 && this.showTrails();
    this.occlusion.visible = this.liveSlots > 1;
  }

  private grow(): void {
    const nextCapacity = this.capacity + CAPACITY_CHUNK;
    this.attributes = createSlotAttributes(nextCapacity, this.attributes);
    const releaseAt = new Float64Array(nextCapacity).fill(Number.NaN);
    releaseAt.set(this.releaseAt);
    this.releaseAt = releaseAt;
    for (let slot = nextCapacity - 1; slot >= this.capacity; slot -= 1) {
      this.slotOwner.push(null);
      this.freeSlots.push(slot);
    }
    this.capacity = nextCapacity;
    for (const mesh of this.layers) {
      // Release the old per-slot buffers before binding the larger ones.
      mesh.geometry.dispose();
    }
    this.bindAttributes();
  }

  private bindAttributes(): void {
    for (const mesh of this.layers) {
      const geometry = mesh.geometry;
      geometry.setAttribute("iOrigin", this.attributes.origin);
      geometry.setAttribute("iColor", this.attributes.color);
      geometry.setAttribute("iDeep", this.attributes.deep);
      geometry.setAttribute("iTimes", this.attributes.times);
      geometry.instanceCount = this.highWater;
    }
  }

  private writeCore(slot: number, { deep, index }: { deep: Color; index: number }): void {
    this.attributes.deep.setXYZW(slot, deep.r, deep.g, deep.b, index);
    this.markDirty(this.attributes.deep, slot);
  }

  private writeVec3(attribute: InstancedBufferAttribute, slot: number, x: number, y: number, z: number): void {
    const array = attribute.array as Float32Array;
    array[slot * 3] = x;
    array[slot * 3 + 1] = y;
    array[slot * 3 + 2] = z;
    this.markDirty(attribute, slot);
  }

  private writeTimes(slot: number, spawn: number, end: number, collect: number, phase: number): void {
    const array = this.attributes.times.array as Float32Array;
    array[slot * 4] = spawn;
    array[slot * 4 + 1] = end;
    array[slot * 4 + 2] = collect;
    array[slot * 4 + 3] = phase;
    this.markDirty(this.attributes.times, slot);
  }

  private markDirty(attribute: InstancedBufferAttribute, slot: number): void {
    attribute.addUpdateRange(slot * attribute.itemSize, attribute.itemSize);
    attribute.needsUpdate = true;
  }
}
