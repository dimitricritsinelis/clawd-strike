import { DataTexture, LinearFilter, RepeatWrapping } from "three";
import { DeterministicRng } from "../utils/Rng";

/** Four independent turbulence fields in one 16 KiB tile. Baked before the
 * hidden draw, never loaded from disk or generated during a firefight. */
export function createBlastNoise(): DataTexture {
  const rng = new DeterministicRng(34957);
  const data = new Uint8Array(64 * 64 * 4);
  for (let i = 0; i < data.length; i++) data[i] = rng.int(0, 255);
  const map = new DataTexture(data, 64, 64);
  map.wrapS = map.wrapT = RepeatWrapping;
  map.minFilter = map.magFilter = LinearFilter;
  map.needsUpdate = true;
  return map;
}

// The three passes through the noise field follow the moving gas. Main lobes
// roll away from the hit, then the thin seams cool before the heavier dust.
export const BLAST_FRAGMENT = /* glsl */ `
  uniform sampler2D uBlastNoise;

  vec4 turbulence(vec2 p) {
    return texture2D(uBlastNoise, (p + .5) / 64.);
  }

  vec3 ember(float heat) {
    vec3 color = mix(vec3(.045, .021, .016), vec3(1.84, .069, .002), smoothstep(.13, .51, heat));
    color = mix(color, vec3(4.4, .64, .018), smoothstep(.42, .87, heat));
    return mix(color, vec3(6.1, 3.35, .72), smoothstep(.79, 1.33, heat));
  }

  vec4 ignition(vec2 uv, float age, float seed, float contact) {
    vec2 q = uv - vec2(0., .16 * age);
    float r = length(q);
    vec2 dir = q / max(.12, r);
    vec2 flow = q * vec2(4.3, 3.6) + seed * 43. - (1.4 * dir + vec2(0., 1.85)) * age;
    vec4 curl = turbulence(flow * .79) - .5;
    vec4 folds = turbulence(flow * 1.3 + curl.xy * 1.9) - .5;
    vec4 seams = turbulence(flow * 4.8 + folds.zw * 2.6) - .5;
    float n = dot(vec3(curl.z, folds.x, seams.z), vec3(.41, .43, .16));
    float edge = r + .65 * n + .085 * seams.y - .27 * folds.y * smoothstep(.24, .63, r);
    float shell = (1. - smoothstep(.44, .69, edge)) * (1. - smoothstep(.79, .99, r));
    float opening = smoothstep(.28, .92, age) * .76;
    shell *= 1. - smoothstep(0., .13, opening - max(0., edge + .24 * seams.x));
    shell *= smoothstep(0., .22, contact + .15 * n);
    float burn = .85 - .35 * age - .65 * smoothstep(.5, 1., age);
    float heat = burn - .64 * r - 1.95 * n + .22 * folds.y + .17 * seams.y;
    float flash = exp(-18. * r * r) * (1. - smoothstep(.035, .31, age));
    return vec4(ember(heat) + vec3(4.8, 2.2, 1.22) * flash, shell);
  }

  // Illuminate individual patches of grit along the struck surface.
  vec4 sandFront(vec2 uv, float age, float seed) {
    float r = length(uv);
    vec2 dir = uv / max(.12, r);
    vec4 jets = turbulence(dir * 9. + seed * 31.);
    vec4 puffs = turbulence(uv * 8. - dir * (age * 2.65) + seed * 17.);
    float n = dot(puffs.xy, vec2(.61, .39));
    float front = r + .23 * (jets.r - .5) + .38 * (n - .5);
    float broken = smoothstep(.13, .46, front) * (1. - smoothstep(.58, .86, front))
                 * (1. - smoothstep(.78, .96, r));
    float streaks = broken * jets.g * jets.g * jets.g * puffs.a;
    float plume = broken * smoothstep(.3, .73, n) * smoothstep(.01, .36, age);
    vec3 dust = vec3(.55, .3, .118) * (.68 * plume + streaks);
    vec3 light = vec3(3.6, .73, .046) * exp(-7.2*r*r) * (.54 + .56 * n);
    return vec4(dust + light * (1. - age) * (1. - age), plume * .82);
  }

  vec4 blastDust(vec2 uv, float age, float seed, float contact) {
    float r = length(uv);
    vec2 flow = uv * 3.4 + seed * 27. - vec2(1.8, 4.8) * age;
    vec4 broad = turbulence(flow);
    vec4 fine = turbulence(2.85 * flow + broad.xy * 2.2);
    float n = dot(vec3(broad.z, fine.x, fine.w), vec3(.59, .26, .15)) - .5;
    float density = (1. - smoothstep(.25, .75, r + .8 * n)) * (1. - smoothstep(.78, .97, r));
    density *= smoothstep(-.005, .24, contact + .18 * n);
    float light = smoothstep(-.18, .17, n + .18 * r + .1 * uv.y);
    vec3 soot = mix(vec3(.041, .022, .013), vec3(.48, .31, .17), light);
    float heat = .67 - .9 * age - .55 * smoothstep(.087, .23, age)
               + .34 * sin(seed * 44.) - .61 * r - 1.52 * n;
    return vec4(mix(soot, ember(heat), smoothstep(.08, .39, heat)),
                density * mix(.54, .91, smoothstep(.08, .59, heat)));
  }
`;
