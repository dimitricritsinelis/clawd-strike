import type { RuntimeBlockoutSpec } from "../map/spec/types";
import { DeterministicRng, hashString32 } from "../utils/Rng";
import { clamp01 } from "../utils/math";

// The market recording has two distinct calls near the start that sound
// like combat cues. Crossfade into quieter crowd noise from the same stereo take.
export function softenMarketCalls(samples: Float32Array, rate: number): void {
  const offset = Math.round(24 * rate);
  for (const center of [3.55, 9.55]) {
    const start = Math.round((center - .95) * rate);
    const end = Math.round((center + .95) * rate);
    if (end + offset > samples.length) continue;
    for (let i = start; i < end; i++) {
      const blend = Math.min(1, Math.min(i - start, end - i) / (.4 * rate));
      samples[i] = samples[i]! * Math.sqrt(1 - blend) + samples[i + offset]! * Math.sqrt(blend);
    }
  }
}

// Continue the end of the noise into the start, without a periodic dip to silence.
export function overlapWind(samples: Float32Array, extra: Float32Array): void {
  for (let i = 0; i < extra.length; i++) {
    const t = i / extra.length;
    samples[i] = Math.sqrt(1 - t) * extra[i]! + Math.sqrt(t) * samples[i]!;
  }
}

export function districtMix(spec: RuntimeBlockoutSpec, x: number, z: number) {
  const zone = spec.zones.find(({ rect: r }) => x >= r.x && x < r.x + r.w && z >= r.y && z < r.y + r.h);
  const family = spec.facadeProfiles?.find(p => p.id === zone?.facadeProfileId)?.family;
  const id = zone?.id;
  const covered = family === "covered_arcade";
  const court = family === "hero_courtyard";
  const stalls = id === "COVERED_SOUK" || id === "TEXTILE_ARCADE" || family === "active_merchant";
  const garden = id === "PALM_COURT";
  const fountain = id === "FOUNTAIN_COURT" && spec.dressingPlacements?.find(p => p.assetId === "ASSET_FOUNTAIN")?.position;
  const water = fountain
    ? clamp01(1.18 - Math.hypot(x - fountain.x, z - fountain.y) / 13)
    : id === "BATH_COURT" ? .28 : 0;
  return {
    wind: covered ? .31 : court ? 1 : .66,
    market: stalls ? 1.65 : garden ? .25 : court ? .73 : .57,
    water,
    birds: garden ? 1 : court ? .56 : 0,
    leaves: garden ? 1 : id === "GARDEN_ARCH" ? .32 : 0,
    cloth: covered ? .92 : stalls ? .48 : 0,
    copper: id === "COPPER_ROW" ? 1 : id === "COPPER_EAST" || id === "COPPER_WEST" ? .55 : 0,
    ceramics: id === "TEA_TERRACE" ? 1 : id === "TEA_RAMP" || id === "TEA_STAIRS" ? .36 : 0,
  };
}

// Low-rate mono loops, synthesized once per visited district. Different lengths
// keep the distant details from falling in step with each gust or crowd swell.
const seconds = { water: 6.4, leaves: 9.8, cloth: 8.3, birds: 19.7, ceramics: 15.6, copper: 16.7 };
type Detail = keyof typeof seconds;
const kinds = Object.keys(seconds) as Detail[];
const rate = 16000;
const tau = Math.PI * 2;

export function makeDetail(kind: Detail): Float32Array<ArrayBuffer> {
  const data = new Float32Array(Math.round(seconds[kind] * rate));
  const rng = new DeterministicRng(hashString32(kind));
  // Damped resonances, with a brief attack and optional rising pitch.
  const ring = (at: number, hz: number, level: number, decay: number, sweep = 0, target = data) => {
    const start = Math.round(at * rate);
    const length = Math.round(5 * decay * rate);
    const fade = Math.exp(-1 / (decay * rate));
    for (let j = 0; j < length; j++) {
      const i = (start + j) % target.length;
      const t = j / rate;
      target[i] = target[i]! + Math.sin(tau * t * (hz + sweep * t)) * level * Math.min(1, j / 8);
      level *= fade;
    }
  };

  if (kind === "water") {
    // Reuse short wavelets so entering the court needn't evaluate a sine
    // for every sample of every drop. Larger bubbles ring a little longer.
    const drops = Array.from({ length: 48 }, (_, i) => {
      const hz = 610 + 3280 * (i / 48) ** 2;
      const drop = new Float32Array(Math.ceil(rate * 20 / hz));
      ring(0, hz, 1, 4 / hz, rng.range(2700, 15600), drop);
      return drop;
    });
    let splash = 0;
    for (let i = 0; i < data.length; i++) {
      splash += .7 * (rng.range(-.008, .008) - splash);
      data[i] = splash;
    }
    for (let i = 0; i < data.length; i += rng.int(7, 58)) {
      const drop = drops[rng.int(0, drops.length)]!;
      const gain = rng.range(.002, .0115);
      for (let j = 0; j < drop.length; j++) {
        const index = (i + j) % data.length;
        data[index] = data[index]! + gain * drop[j]!;
      }
    }
  } else if (kind === "leaves" || kind === "cloth") {
    // Irregular breaths of air. An awning moves in larger, lower swells
    // than a bank of leaves, which catches the short gusts too.
    const cloth = kind === "cloth";
    let low = 0, high = 0, volume = 0, target = 0, next = 0;
    for (let i = 0; i < data.length; i++) {
      if (i === next) {
        target = rng.next() ** 2;
        next += cloth ? rng.int(1100, 5600) : rng.int(260, 2900);
      }
      volume += (target - volume) * (cloth ? .00055 : .00062);
      low += (rng.range(-1, 1) - low) * (cloth ? .14 : .58);
      high += (low - high) * (cloth ? .035 : .35);
      data[i] = (low - high) * (.18 + volume) * (cloth ? .033 : .019);
    }
    overlapWind(data, data.subarray(-rate / 4));
    return data.subarray(0, -rate / 4);
  } else if (kind === "birds") {
    for (const at of [1.6, 2.1, 8.8, 14.2, 14.55]) {
      const base = rng.range(1800, 2500);
      const chirps = rng.int(2, 4);
      for (let j = 0; j < chirps; j++) {
        const start = Math.round((at + j * .126) * rate);
        const n = Math.round(rng.range(.064, .114) * rate);
        const rise = rng.range(430, 850);
        let phase = 0;
        for (let i = 0; i < n; i++) {
          const u = i / n;
          phase += tau / rate * (base + rise * Math.sin(4.1 * u) + 120 * Math.sin(19 * u));
          data[start + i] = .0065 * Math.sin(Math.PI * u) ** 2 * Math.sin(phase);
        }
      }
    }
  } else {
    const copper = kind === "copper";
    const hits = copper ? [1.27, 1.7, 2.15, 7.32, 7.8, 13.1] : [1, 1.09, 3.3, 8.74, 8.96, 12.1];
    for (const at of hits) {
      const hz = copper ? rng.range(402, 430) : rng.range(1020, 1450);
      const gain = rng.range(.004, .008);
      // A broad strike precedes the inharmonic ring.
      const start = Math.round(at * rate);
      for (let i = 0; i < 500; i++) {
        data[start + i] = rng.range(-1, 1) * gain * 1.6 * Math.exp(-i / 86);
      }
      ring(at, hz, gain * .57, copper ? .077 : .032);
      ring(at, hz * 2.41, gain * .74, .041);
      ring(at, hz * 3.78, gain * .4, .018);
      ring(at, copper ? 195 : 388, gain, .008);
      if (copper) {
        ring(at, 1560, gain * .51, .04);
        ring(at, 2871, gain * .4, .054);
        ring(at, 3120, gain * .22, .1);
      }
    }
  }
  return data;
}

export class BazaarAmbience {
  readonly wind: GainNode;
  readonly market: GainNode;
  private readonly crowd: GainNode;
  private lastShotS = -Infinity;
  private readonly details = new Map<Detail, { source: AudioBufferSourceNode; gain: GainNode }>();
  private previous: ReturnType<typeof districtMix> | undefined;
  private lastX = Infinity;
  private lastZ = Infinity;

  constructor(private readonly ctx: AudioContext, private readonly output: GainNode) {
    this.wind = ctx.createGain();
    this.market = ctx.createGain();
    this.wind.connect(output);
    this.crowd = ctx.createGain();
    this.market.connect(this.crowd).connect(output);
  }

  // Locals and birds quiet down during nearby fire. Wind, water and cloth
  // continue at district levels. A burst extends the hush without pumping.
  reactToShot(): void {
    const now = this.ctx.currentTime;
    if (now - this.lastShotS < .18) return;
    this.lastShotS = now;
    const gain = this.crowd.gain;
    gain.cancelScheduledValues(now);
    gain.setTargetAtTime(.58, now, .085);
    gain.setTargetAtTime(1, now + 1.25, .85);
  }

  update(spec: RuntimeBlockoutSpec, x: number, z: number): void {
    if (Math.abs(x - this.lastX) < .25 && Math.abs(z - this.lastZ) < .25) return;
    this.lastX = x;
    this.lastZ = z;
    const mix = districtMix(spec, x, z);
    const now = this.ctx.currentTime;
    const previous = this.previous;
    this.previous = mix;
    if (previous?.wind !== mix.wind) this.wind.gain.setTargetAtTime(mix.wind, now, .38);
    if (previous?.market !== mix.market) this.market.gain.setTargetAtTime(mix.market, now, .38);
    for (const kind of kinds) {
      if (previous?.[kind] === mix[kind]) continue;
      let layer = this.details.get(kind);
      if (!layer && mix[kind] > 0) {
        const samples = makeDetail(kind);
        const source = this.ctx.createBufferSource();
        source.buffer = this.ctx.createBuffer(1, samples.length, rate);
        source.buffer.copyToChannel(samples, 0);
        source.loop = true;
        const gain = this.ctx.createGain();
        gain.gain.value = 0;
        const quiet = kind === "birds" || kind === "ceramics" || kind === "copper";
        source.connect(gain).connect(quiet ? this.crowd : this.output);
        source.start(now);
        layer = { source, gain };
        this.details.set(kind, layer);
      }
      layer?.gain.gain.setTargetAtTime(mix[kind], now, .38);
    }
  }

  dispose(): void {
    for (const { source, gain } of this.details.values()) {
      source.stop();
      source.disconnect();
      gain.disconnect();
    }
    this.details.clear();
    this.wind.disconnect();
    this.market.disconnect();
    this.crowd.disconnect();
  }
}
