/**
 * Offline Float32 DSP that rebuilds the AK-47 gunshot layers from the shipped
 * recordings (attacks, fire_close_01, fire_tail_01, reload) and the magazine-only
 * reload events from the CC0 cuts in reload-foley.wav. It runs
 * once after decoding, has no Web Audio dependency, and is deterministic so a
 * node measurement script and the browser build identical buffers.
 */

type Channels = Float32Array[];

type Ak47ShotVariantData = {
  /** Player close layer: varied attack, stereo body and mechanical click. */
  close: Channels;
  /** Separate, drier enemy take, mono so StereoPanner stays equal-power. */
  enemyClose: Float32Array;
  /** Independent left and right reflection windows. */
  tail: Channels;
  /** Mono room tail for enemies. */
  enemyTail: Float32Array;
  playbackRate: number;
  tailPlaybackRate: number;
  tailDelayS: number;
  closeGain: number;
  tailGain: number;
};

/** Magazine-only reload events (no charging handle, no bolt, no ground impact). */
export type Ak47ReloadEventId =
  | "liftCloth"
  | "magRelease"
  | "slideOut"
  | "dropSwish"
  | "grabCloth"
  | "hookTick"
  | "magSeat"
  | "settleRattle"
  | "readySlap"
  | "readyCloth";

/** One reload event: round-robin variants, each with the offset of its transient. */
type Ak47ReloadEventClip = { variants: Float32Array[]; hitOffsetsS: number[] };
export type Ak47ReloadFoley = Record<Ak47ReloadEventId, Ak47ReloadEventClip>;

type Ak47DspStats = {
  closeClippedSamples: number;
  tailClippedSamples: number;
  closeOnsetS: number;
  tailOnsetS: number;
};

/** Output peak after normalization: -1 dBFS of headroom. */
export const AK47_DSP_PEAK = 0.89;

type BiquadType = "lowpass" | "highpass" | "bandpass" | "highshelf" | "lowshelf";

/** RBJ-cookbook biquad applied in place (direct form I). */
function biquadInPlace(
  data: Float32Array,
  sampleRate: number,
  type: BiquadType,
  frequencyHz: number,
  q = Math.SQRT1_2,
  gainDb = 0,
): Float32Array {
  const w0 = (2 * Math.PI * Math.min(frequencyHz, sampleRate * 0.45)) / sampleRate;
  const cos = Math.cos(w0);
  const sin = Math.sin(w0);
  const alpha = sin / (2 * q);
  const a = Math.pow(10, gainDb / 40);
  let b0: number, b1: number, b2: number, a0: number, a1: number, a2: number;
  switch (type) {
    case "lowpass":
      b0 = (1 - cos) / 2; b1 = 1 - cos; b2 = (1 - cos) / 2;
      a0 = 1 + alpha; a1 = -2 * cos; a2 = 1 - alpha;
      break;
    case "highpass":
      b0 = (1 + cos) / 2; b1 = -(1 + cos); b2 = (1 + cos) / 2;
      a0 = 1 + alpha; a1 = -2 * cos; a2 = 1 - alpha;
      break;
    case "bandpass":
      b0 = alpha; b1 = 0; b2 = -alpha;
      a0 = 1 + alpha; a1 = -2 * cos; a2 = 1 - alpha;
      break;
    case "highshelf": {
      const s = 2 * Math.sqrt(a) * alpha;
      b0 = a * ((a + 1) + (a - 1) * cos + s);
      b1 = -2 * a * ((a - 1) + (a + 1) * cos);
      b2 = a * ((a + 1) + (a - 1) * cos - s);
      a0 = (a + 1) - (a - 1) * cos + s;
      a1 = 2 * ((a - 1) - (a + 1) * cos);
      a2 = (a + 1) - (a - 1) * cos - s;
      break;
    }
    case "lowshelf": {
      const s = 2 * Math.sqrt(a) * alpha;
      b0 = a * ((a + 1) - (a - 1) * cos + s);
      b1 = 2 * a * ((a - 1) - (a + 1) * cos);
      b2 = a * ((a + 1) - (a - 1) * cos - s);
      a0 = (a + 1) + (a - 1) * cos + s;
      a1 = -2 * ((a - 1) + (a + 1) * cos);
      a2 = (a + 1) + (a - 1) * cos - s;
      break;
    }
  }
  b0 /= a0; b1 /= a0; b2 /= a0; a1 /= a0; a2 /= a0;
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < data.length; i += 1) {
    const x0 = data[i]!;
    const y0 = b0 * x0 + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1; x1 = x0; y2 = y1; y1 = y0;
    data[i] = y0;
  }
  return data;
}

function peakOf(channels: readonly Float32Array[]): number {
  let peak = 0;
  for (const channel of channels) for (let i = 0; i < channel.length; i += 1) peak = Math.max(peak, Math.abs(channel[i]!));
  return peak;
}

function scaleInPlace(channels: readonly Float32Array[], gain: number): void {
  for (const channel of channels) for (let i = 0; i < channel.length; i += 1) channel[i] = channel[i]! * gain;
}

/**
 * Reconstructs runs of near-full-scale samples with a cubic Hermite spline
 * through the unclipped neighbours. The reconstructed value keeps the run's
 * sign and never falls below the flattened sample. Returns the repaired count.
 */
function declipInPlace(data: Float32Array, relativeThreshold = 0.985): number {
  let peak = 0;
  for (let i = 0; i < data.length; i += 1) peak = Math.max(peak, Math.abs(data[i]!));
  if (peak < 0.5) return 0;
  const threshold = peak * relativeThreshold;
  // Brick-walled sources hide the true peak; cap overshoot at +3.5 dB.
  const ceiling = peak * 1.5;
  let repaired = 0;
  let i = 2;
  while (i < data.length - 2) {
    const value = data[i]!;
    if (Math.abs(value) < threshold) { i += 1; continue; }
    const sign = Math.sign(value);
    let end = i;
    while (end < data.length - 2 && Math.abs(data[end]!) >= threshold && Math.sign(data[end]!) === sign) end += 1;
    const before = i - 1;
    const after = end;
    const span = after - before;
    const y0 = data[before]!, y1 = data[after]!;
    const m0 = (y0 - data[before - 1]!) * span;
    const m1 = (data[Math.min(data.length - 1, after + 1)]! - y1) * span;
    for (let k = i; k < end; k += 1) {
      const t = (k - before) / span;
      const t2 = t * t, t3 = t2 * t;
      const hermite = (2 * t3 - 3 * t2 + 1) * y0 + (t3 - 2 * t2 + t) * m0
        + (-2 * t3 + 3 * t2) * y1 + (t3 - t2) * m1;
      const magnitude = Math.min(ceiling, Math.max(Math.abs(data[k]!), sign * hermite));
      data[k] = sign * magnitude;
      repaired += 1;
    }
    i = end;
  }
  return repaired;
}

function findOnset(channels: readonly Float32Array[], fraction = 0.1): number {
  const threshold = peakOf(channels) * fraction;
  const length = channels[0]!.length;
  for (let i = 0; i < length; i += 1) {
    for (const channel of channels) if (Math.abs(channel[i]!) > threshold) return i;
  }
  return 0;
}

function toStereo(channels: readonly Float32Array[]): Channels {
  const left = channels[0]!;
  const right = channels[1] ?? left;
  return [left.slice(), right.slice()];
}

function downmix(channels: readonly Float32Array[]): Float32Array {
  const out = new Float32Array(channels[0]!.length);
  for (const channel of channels) for (let i = 0; i < out.length; i += 1) out[i] = out[i]! + channel[i]! / channels.length;
  return out;
}

function slice(data: Float32Array, start: number, length: number): Float32Array {
  const out = new Float32Array(Math.max(1, length));
  for (let i = 0; i < out.length; i += 1) out[i] = data[start + i] ?? 0;
  return out;
}

/** Raised-cosine fades; a zero fade-in keeps the transient untouched. */
function fade(data: Float32Array, fadeInFrames: number, fadeOutFrames: number): Float32Array {
  const n = data.length;
  for (let i = 0; i < fadeInFrames && i < n; i += 1) data[i] = data[i]! * (0.5 - 0.5 * Math.cos((Math.PI * i) / fadeInFrames));
  for (let i = 0; i < fadeOutFrames && i < n; i += 1) {
    const index = n - 1 - i;
    data[index] = data[index]! * (0.5 - 0.5 * Math.cos((Math.PI * i) / fadeOutFrames));
  }
  return data;
}

function mixInto(target: Float32Array, source: Float32Array, offset: number, gain: number): void {
  for (let i = 0; i < source.length; i += 1) {
    const index = offset + i;
    if (index < 0 || index >= target.length) continue;
    target[index] = target[index]! + source[i]! * gain;
  }
}

function createRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Each slot holds a different recorded attack, followed by silence for resampling. */
const ATTACK_SLOT_S = 0.16;
const AK47_SHOT_RECIPES = [
  { bodyOffsetS: 0.002, tailStartS: .158, delayS: .031, rate: 1.000, tailRate: .99 },
  { bodyOffsetS: .012, tailStartS: .192, delayS: .038, rate: .984, tailRate: 1.02 },
  { bodyOffsetS: .005, tailStartS: .134, delayS: .034, rate: 1.012, tailRate: 1.00 },
  { bodyOffsetS: .007, tailStartS: .217, delayS: .029, rate: .973, tailRate: .97 },
  { bodyOffsetS: .009, tailStartS: .179, delayS: .041, rate: 1.023, tailRate: .98 },
] as const;

/** Source window (seconds, in reload.mp3) used as the gunshot mechanism layer. */
const AK47_RELOAD_SOURCE_CUTS = {
  /** Shortest clean metallic click (6 ms decay) in the magazine rock-out rattle. */
  shotMech: { from: 0.2255, to: 0.2505 },
} as const;

function cutReloadClip(reload: Float32Array, sampleRate: number, from: number, to: number, fadeOutS: number): Float32Array {
  const preRoll = Math.round(0.002 * sampleRate);
  const start = Math.max(0, Math.round(from * sampleRate) - preRoll);
  const clip = slice(reload, start, Math.round(to * sampleRate) - start);
  biquadInPlace(clip, sampleRate, "highpass", 90);
  return fade(clip, Math.round(0.0015 * sampleRate), Math.round(fadeOutS * sampleRate));
}

function synthCloth(
  sampleRate: number,
  seed: number,
  durationS: number,
  centerHz: number,
  attackS: number,
): Float32Array {
  const rng = createRng(seed);
  const length = Math.round(durationS * sampleRate);
  const out = new Float32Array(length);
  for (let i = 0; i < length; i += 1) out[i] = rng() * 2 - 1;
  biquadInPlace(out, sampleRate, "bandpass", centerHz, 0.8);
  biquadInPlace(out, sampleRate, "lowpass", 4200);
  // Rustle texture: slow random amplitude grains on a soft swell and decay.
  const grainFrames = Math.max(1, Math.round(0.012 * sampleRate));
  let current = rng(), next = rng();
  for (let i = 0; i < length; i += 1) {
    if (i % grainFrames === 0) { current = next; next = rng(); }
    const grain = current + (next - current) * ((i % grainFrames) / grainFrames);
    const t = i / sampleRate;
    const envelope = t < attackS
      ? 0.5 - 0.5 * Math.cos((Math.PI * t) / attackS)
      : Math.exp(-(t - attackS) / Math.max(0.01, (durationS - attackS) * 0.35));
    out[i] = out[i]! * envelope * (0.45 + 0.55 * grain);
  }
  return fade(out, 0, Math.round(0.01 * sampleRate));
}

/**
 * Cuts packed in reload-foley.wav (seconds at any decode rate). Built offline
 * from CC0 recordings, see assets/source/audio/reload-foley.provenance.json: each cut is filtered,
 * faded and peak-normalised to 0.89. hitS is the transient inside the cut
 * (0 for cloth, which is aligned by its start).
 */
const AK47_RELOAD_FOLEY_LAYOUT = {
  liftCloth: { startS: 0.02, endS: 0.24, hitS: 0 },
  releaseClick: { startS: 0.26, endS: 0.309773, hitS: 0.001995 },
  slideOut: { startS: 0.329773, endS: 0.490635, hitS: 0.002812 },
  grabCloth: { startS: 0.510635, endS: 0.740635, hitS: 0 },
  hookTick: { startS: 0.760635, endS: 0.796463, hitS: 0.002109 },
  seatClickA: { startS: 0.816463, endS: 0.843469, hitS: 0.000658 },
  seatChunkA: { startS: 0.863469, endS: 0.966463, hitS: 0.001746 },
  seatClickB: { startS: 0.986463, endS: 1.013469, hitS: 0.000499 },
  seatChunkB: { startS: 1.033469, endS: 1.100159, hitS: 0.002562 },
  settleRattle: { startS: 1.120159, endS: 1.28542, hitS: 0.001973 },
  readySlap: { startS: 1.30542, endS: 1.422018, hitS: 0.001995 },
  readyCloth: { startS: 1.442018, endS: 1.642018, hitS: 0 },
} as const;

type Ak47ReloadFoleyCut = keyof typeof AK47_RELOAD_FOLEY_LAYOUT;

/**
 * Hero magazine seat ("ka-CHUNK"), layered on the recorded steel click (1.0):
 * the recorded magazine hit for the chunk, a short falling thump for weight, a
 * band-passed knock for the polymer/steel body and a faint steel ring. Thump
 * and knock stay short (tau <= 18 ms) so the body never reads as a kick drum.
 */
const AK47_SEAT_RECIPE = {
  preRollS: 0.002,
  lengthS: 0.2,
  chunkGain: 1.3,
  /** Extra decay on the recorded chunk after its hit, so the seat stops dead. */
  chunkTauS: 0.088,
  thump: { startHz: 260, endHz: 170, sweepTauS: 0.012, tauS: 0.018, gain: 0.7, delayS: 0.0015 },
  knock: { centerHz: 380, q: 1.2, tauS: 0.011, gain: 0.55 },
  ring: { partials: [[2369, 1], [991, 0.5], [6029, 0.25]] as const, tauS: 0.035, gain: 0.075 },
} as const;

type TimedClip = { data: Float32Array; hitS: number };

function normalizeTo(data: Float32Array, peak: number): Float32Array {
  scaleInPlace([data], peak / Math.max(1e-9, peakOf([data])));
  return data;
}

function firstHitS(data: Float32Array, sampleRate: number): number {
  const threshold = peakOf([data]) * 0.35;
  for (let i = 0; i < data.length; i += 1) if (Math.abs(data[i]!) >= threshold) return i / sampleRate;
  return 0;
}

function spriteCut(sprite: Float32Array, sampleRate: number, id: Ak47ReloadFoleyCut): TimedClip {
  const cut = AK47_RELOAD_FOLEY_LAYOUT[id];
  const start = Math.round(cut.startS * sampleRate);
  return { data: slice(sprite, start, Math.round(cut.endS * sampleRate) - start), hitS: cut.hitS };
}

/** Decaying exponential envelope with a 0.3 ms raised-cosine onset. */
function decay(t: number, tauS: number): number {
  const onset = t < 0.0003 ? 0.5 - 0.5 * Math.cos((Math.PI * t) / 0.0003) : 1;
  return onset * Math.exp(-t / tauS);
}

/** Noise click for the synthesized fallback: filtered burst plus a short ring. */
function synthClick(sampleRate: number, seed: number, highpassHz: number, tauS: number, ringHz: number, lengthS = 0.06): TimedClip {
  const rng = createRng(seed);
  const pre = Math.round(0.002 * sampleRate);
  const data = new Float32Array(Math.round(lengthS * sampleRate));
  for (let i = pre; i < data.length; i += 1) data[i] = rng() * 2 - 1;
  biquadInPlace(data, sampleRate, "highpass", highpassHz);
  for (let i = pre; i < data.length; i += 1) {
    const t = (i - pre) / sampleRate;
    data[i] = data[i]! * decay(t, tauS) + 0.25 * Math.sin(2 * Math.PI * ringHz * t) * decay(t, tauS * 3);
  }
  return { data: fade(data, 0, Math.round(0.008 * sampleRate)), hitS: pre / sampleRate };
}

/** Airy toss swish: band-passed noise sweeping up, soft swell, no impact. */
function synthSwish(sampleRate: number, seed: number): Float32Array {
  const rng = createRng(seed);
  const length = Math.round(0.2 * sampleRate);
  const out = new Float32Array(length);
  for (let i = 0; i < length; i += 1) out[i] = rng() * 2 - 1;
  // Two overlapping bands give a moving "whff" without a pitched sweep.
  const low = biquadInPlace(out.slice(), sampleRate, "bandpass", 900, 0.9);
  const high = biquadInPlace(out, sampleRate, "bandpass", 2600, 0.9);
  for (let i = 0; i < length; i += 1) {
    const u = i / length;
    // Turn the attack into a short tail. Clamping a full sine cycle to pi
    // left the last 30% of the previous swish completely silent.
    const swell = u < .35 ? Math.sin(Math.PI * .5 * u / .35) ** 2 : Math.exp(-(u - .35) * 6);
    out[i] = swell * ((1 - u) * low[i]! + (0.35 + u) * high[i]!);
  }
  biquadInPlace(out, sampleRate, "lowpass", 5000);
  return fade(out, Math.round(0.01 * sampleRate), Math.round(0.02 * sampleRate));
}

/** Builds the hero seat from a click and an optional recorded chunk, aligned on their transients. */
function buildAk47MagSeat(click: TimedClip, chunk: TimedClip | null, sampleRate: number, seed: number): TimedClip {
  const recipe = AK47_SEAT_RECIPE;
  const pre = Math.round(recipe.preRollS * sampleRate);
  const out = new Float32Array(Math.round(recipe.lengthS * sampleRate));
  mixInto(out, normalizeTo(click.data.slice(), 1), pre - Math.round(click.hitS * sampleRate), 1);
  if (chunk) {
    const data = normalizeTo(chunk.data.slice(), 1);
    const hit = Math.round(chunk.hitS * sampleRate);
    for (let i = hit; i < data.length; i += 1) data[i] = data[i]! * Math.exp(-(i - hit) / sampleRate / recipe.chunkTauS);
    mixInto(out, data, pre - hit, recipe.chunkGain);
  }

  const { thump, knock, ring } = recipe;
  let phase = 0;
  const thumpStart = pre + Math.round(thump.delayS * sampleRate);
  for (let i = thumpStart; i < out.length; i += 1) {
    const t = (i - thumpStart) / sampleRate;
    const frequency = thump.endHz + (thump.startHz - thump.endHz) * Math.exp(-t / thump.sweepTauS);
    phase += (2 * Math.PI * frequency) / sampleRate;
    out[i] = out[i]! + thump.gain * decay(t, thump.tauS) * Math.sin(phase);
  }
  const rng = createRng(seed);
  const noise = new Float32Array(out.length - pre);
  for (let i = 0; i < noise.length; i += 1) noise[i] = rng() * 2 - 1;
  normalizeTo(biquadInPlace(noise, sampleRate, "bandpass", knock.centerHz, knock.q), 1);
  const ringNorm = ring.partials.reduce((sum, [, weight]) => sum + weight, 0);
  for (let i = 0; i < noise.length; i += 1) {
    const t = i / sampleRate;
    let tone = 0;
    for (const [hz, weight] of ring.partials) tone += weight * Math.sin(2 * Math.PI * hz * t);
    out[pre + i] = out[pre + i]! + knock.gain * decay(t, knock.tauS) * noise[i]!
      + ring.gain * decay(t, ring.tauS) * (tone / ringNorm);
  }
  fade(out, 0, Math.round(0.012 * sampleRate));
  normalizeTo(out, AK47_DSP_PEAK);
  return { data: out, hitS: firstHitS(out, sampleRate) };
}

/**
 * Builds every reload event from reload-foley.wav (mono). Each clip is
 * normalised to AK47_DSP_PEAK so the runtime can set event levels in dB
 * against the shot peak. Without the sprite every event is synthesized.
 */
export function buildAk47ReloadFoley(sprite: Float32Array | null, sampleRate: number): Ak47ReloadFoley {
  const cut = (id: Ak47ReloadFoleyCut, fallback: () => TimedClip): TimedClip => (sprite ? spriteCut(sprite, sampleRate, id) : fallback());
  const cloth = (seed: number, centerHz: number): TimedClip => ({ data: synthCloth(sampleRate, seed, 0.2, centerHz, 0.03), hitS: 0 });
  const seats = sprite
    ? [
      buildAk47MagSeat(spriteCut(sprite, sampleRate, "seatClickA"), spriteCut(sprite, sampleRate, "seatChunkA"), sampleRate, 71),
      buildAk47MagSeat(spriteCut(sprite, sampleRate, "seatClickB"), spriteCut(sprite, sampleRate, "seatChunkB"), sampleRate, 73),
    ]
    : [
      buildAk47MagSeat(synthClick(sampleRate, 71, 1500, 0.004, 2369), null, sampleRate, 71),
      buildAk47MagSeat(synthClick(sampleRate, 73, 1700, 0.0035, 2410), null, sampleRate, 73),
    ];
  // Soften bright edges and give every hard contact the same short,
  // damped reflections. Bake them into each cut so cancelling a voice
  // stops its entire sound, including the release, on the same clock.
  const contact = (clip: TimedClip): Float32Array => {
    const dry = clip.data;
    biquadInPlace(dry, sampleRate, "highshelf", 3800, Math.SQRT1_2, -2.5);
    const out = new Float32Array(dry.length + Math.round(.051 * sampleRate));
    const wet = biquadInPlace(dry.slice(), sampleRate, "lowpass", 3100);
    mixInto(out, dry, 0, 1);
    mixInto(out, wet, Math.round(.009 * sampleRate), .21);
    mixInto(out, wet, Math.round(.023 * sampleRate), -.13);
    mixInto(out, wet, Math.round(.049 * sampleRate), .085);
    return normalizeTo(fade(out, 0, Math.round(.007 * sampleRate)), AK47_DSP_PEAK);
  };
  const single = (clip: TimedClip): Ak47ReloadEventClip => ({
    variants: [contact(clip)], hitOffsetsS: [clip.hitS],
  });
  // Give the smaller contacts a common, muted body. Reuse the two
  // recorded knocks, but leave each cue's original attack in front.
  const knocks = sprite ? (["seatChunkA", "seatChunkB"] as const).map(id => {
    const knock = spriteCut(sprite, sampleRate, id).data;
    biquadInPlace(knock, sampleRate, "lowpass", 840);
    return normalizeTo(fade(knock, 0, Math.round(.055 * sampleRate)), 1);
  }) : [];
  const layered = (clip: TimedClip, strength: number, delayS: number): Ak47ReloadEventClip => {
    if (!knocks.length) return single(clip);
    const start = Math.round((clip.hitS + delayS) * sampleRate);
    const variants = knocks.map(knock => {
      const data = new Float32Array(Math.max(start + knock.length, clip.data.length));
      data.set(clip.data);
      mixInto(data, knock, start, strength);
      return contact({ data, hitS: clip.hitS });
    });
    return { variants, hitOffsetsS: variants.map(() => clip.hitS) };
  };
  // A second, softer recorded fold trails the main rustle. Alternate which
  // fold leads without resampling or changing the transient clock.
  const rustle = (main: TimedClip, second: TimedClip, delayS: number): Ak47ReloadEventClip => {
    if (!sprite) return single(main);
    const take = (a: TimedClip, b: TimedClip, offset: number) => {
      const start = Math.round(offset * sampleRate);
      const out = new Float32Array(Math.max(a.data.length, start + b.data.length));
      // Compress the quiet cloth between folds without moving their peaks.
      const drag = synthCloth(sampleRate, start, out.length / sampleRate, 740, .086);
      mixInto(out, normalizeTo(drag, .22), 0, 1);
      mixInto(out, a.data, 0, 1);
      mixInto(out, b.data, start, .72);
      biquadInPlace(out, sampleRate, "highshelf", 3900, Math.SQRT1_2, -3);
      for (let i = 0; i < out.length; i++) out[i] = Math.tanh(2.15 * out[i]!);
      return normalizeTo(fade(out, 0, Math.round(.032 * sampleRate)), AK47_DSP_PEAK);
    };
    return {
      variants: [take(main, second, delayS), take(second, main, delayS * .75)],
      hitOffsetsS: [0, 0],
    };
  };
  const lift = cut("liftCloth", () => cloth(11, 1500));
  const grab = cut("grabCloth", () => cloth(37, 1700));
  const ready = cut("readyCloth", () => cloth(43, 900));
  return {
    liftCloth: rustle(lift, ready, .044),
    magRelease: layered(cut("releaseClick", () => synthClick(sampleRate, 13, 1800, 0.004, 2400)), .31, .007),
    slideOut: single(cut("slideOut", () => ({ data: synthCloth(sampleRate, 17, 0.15, 2500, 0.004), hitS: 0.002 }))),
    dropSwish: single({ data: synthSwish(sampleRate, 23), hitS: 0 }),
    grabCloth: rustle(grab, lift, .135),
    hookTick: layered(cut("hookTick", () => synthClick(sampleRate, 29, 2500, 0.003, 3200)), .32, .012),
    magSeat: { variants: seats.map(contact), hitOffsetsS: seats.map((seat) => seat.hitS) },
    settleRattle: single(cut("settleRattle", () => synthClick(sampleRate, 31, 1200, 0.012, 1850, 0.12))),
    readySlap: layered(cut("readySlap", () => synthClick(sampleRate, 41, 250, 0.02, 520, 0.1)), .55, .004),
    readyCloth: rustle(ready, grab, .122),
  };
}

// Short pitches are baked at load time. Leave the transient's pre-roll in
// place so every action keeps the same mark across playback rates.
function pitchCut(data: Float32Array, speed: number, preRoll = 0): Float32Array {
  const result = new Float32Array(data.length);
  for (let i = 0; i < result.length; i++) {
    const at = i < preRoll ? i : preRoll + (i - preRoll) * speed;
    const j = Math.floor(at);
    if (j >= data.length) break;
    result[i] = data[j]! * (1 - (at - j)) + (data[j + 1] ?? 0) * (at - j);
  }
  return result;
}

function finishContact(data: Float32Array, rate: number, power: number): Float32Array {
  const scale = 1 / Math.max(1e-9, peakOf([data]));
  for (let i = 0; i < data.length; i++) {
    const x = data[i]! * scale * Math.min(1, (data.length - 1 - i) / (.005 * rate));
    data[i] = AK47_DSP_PEAK * Math.sign(x) * Math.abs(x) ** power;
  }
  return data;
}

// Fold the existing CC0 fabric and loose metal into the padded impact
// at decode time. Only a single short mono voice needs to play on a hit.
export function dressVestImpact(dry: Float32Array, sprite: Float32Array, rate: number): Float32Array {
  const cloth = pitchCut(spriteCut(sprite, rate, "grabCloth").data, 1.85);
  const buckle = pitchCut(spriteCut(sprite, rate, "settleRattle").data, 1.34);
  mixInto(dry, biquadInPlace(cloth, rate, "lowpass", 4350), 0, .41);
  mixInto(dry, biquadInPlace(buckle, rate, "lowpass", 3800), Math.round(.024 * rate), .4);
  return finishContact(dry, rate, .80);
}

/** Drive the hollow metal modes with the contact. The lug and rear latch
 * are distinct strikes, both on the existing magazine-only timeline. */
export function shapeAkContact(data: Float32Array, id: Ak47ReloadEventId, bank: Ak47ReloadFoley, rate: number) {
  const band = (hz: number, q: number) => biquadInPlace(data.slice(), rate, "bandpass", hz, q);
  if (id === "grabCloth" || id === "readyCloth") {
    const cloth = mixBand(data, .44, band(560, .65), .76);
    return finishContact(cloth, rate, 1.37);
  }
  if (id !== "magRelease" && id !== "hookTick" && id !== "magSeat") return data;
  const out = new Float32Array(data.length);
  const seat = id === "magSeat";
  const mode = (hz: number, q: number, delay: number, gain: number) =>
    mixInto(out, normalizeTo(band(hz, q), AK47_DSP_PEAK), Math.round(rate * delay), gain);
  mixInto(out, data, 0, .96);
  mode(seat ? 194 : 291, 6, .001, seat ? .61 : .34);
  mode(seat ? 448 : 582, 13, .0015, .32);
  mode(seat ? 1165 : 1395, 26, .003, .21);
  mode(2783, 38, .0005, .14);
  if (seat) mixInto(out, pitchCut(bank.settleRattle.variants[0]!, .77), Math.round(.017 * rate), .28);
  if (id === "hookTick") {
    const slide = biquadInPlace(bank.slideOut.variants[0]!.slice(), rate, "bandpass", 1245, .61);
    mixInto(out, slide, Math.round(.015 * rate), .41);
    // Leave a clean gap before the latch even at 1.35x reload speed.
    fade(out.subarray(0, Math.round(.08 * rate)), 0, Math.round(.024 * rate));
    out.fill(0, Math.round(.08 * rate));
  }
  return finishContact(out, rate, 1.37);
}

function mixBand(a: Float32Array, levelA: number, b: Float32Array, levelB: number) {
  const out = new Float32Array(a.length);
  mixInto(out, a, 0, levelA);
  mixInto(out, b, 0, levelB);
  return out;
}

/** The short polymer magazine drags against the grip, then stops against
 * a padded heel. The scrape borrows the same two glove textures as the hand. */
export function shapeSmgContact(data: Float32Array, id: Ak47ReloadEventId, rate: number,
  grab: Float32Array, ready: Float32Array) {
  const sleeve = id === "liftCloth" || id === "grabCloth" || id === "readyCloth" || id === "dropSwish";
  const drag = id === "slideOut" || id === "hookTick";
  const speed = drag ? 1.08 : id === "magSeat" ? 1.29 : 1.17;
  const cut = sleeve ? data : pitchCut(data, speed, Math.round(.002 * rate));
  const band = (hz: number, q: number) => biquadInPlace(cut.slice(), rate, "bandpass", hz, q);
  const out = sleeve ? mixBand(band(760, .77), 1, band(1840, .95), .24)
    : mixBand(band(1700, .79), .7, band(3720, .78), .25);
  if (!sleeve) mixInto(out, band(860, 1.5), 0, .15);
  const decay = rate * (sleeve ? .119 : drag ? .050 : .024);
  for (let i = 0; i < out.length; i++) out[i] = out[i]! * Math.exp(-i / decay);
  if (id === "magSeat") {
    mixInto(out, band(760, 1.06), 0, .32);
    mixInto(out, band(1260, .75), Math.round(.008 * rate), .15);
  } else if (drag) {
    const scrape = normalizeTo(biquadInPlace(grab.slice(), rate, "bandpass", 2520, .72), AK47_DSP_PEAK);
    const rub = normalizeTo(biquadInPlace(ready.slice(), rate, "bandpass", 1090, 1.08), AK47_DSP_PEAK);
    for (let i = 0; i < out.length; i++) {
      const pressure = Math.sin(Math.PI * i / out.length) ** 1.45;
      out[i] = out[i]! + (scrape[i]! * .58 + rub[i]! * .36) * pressure;
    }
  }
  return finishContact(out, rate, .71);
}

/** Match the body across source takes, keeping transient peaks below the same ceiling. */
function shapeAttack(channels: Channels, rate: number, target: number): void {
  const n = Math.round(rate * .065);
  let energy = 0;
  for (const channel of channels) for (let i = 0; i < n; i++) energy += channel[i]! ** 2;
  const gain = target / Math.max(.001, Math.sqrt(energy / (n * channels.length)));
  for (const channel of channels) {
    for (let i = 0; i < channel.length; i++) channel[i] = AK47_DSP_PEAK * Math.tanh(channel[i]! * gain);
  }
}

/** Reflect the actual muzzle take off the two sides of the street. Each
 * successive path is darker and more diffuse. Keep only a little of the
 * original outdoor air under the returns. No live convolution per bullet. */
export function kitReflections(shot: Float32Array, air: Channels, rate: number, weapon: "m4" | "smg"): Channels {
  const compact = weapon === "smg";
  const wall = biquadInPlace(shot.slice(), rate, "highpass", compact ? 205 : 144);
  biquadInPlace(wall, rate, "lowpass", compact ? 2100 : 4250);
  const room = air.map(channel => {
    const bed = channel.slice(0, Math.round(rate * (compact ? 1.06 : 1.44)));
    biquadInPlace(bed, rate, "lowpass", compact ? 1570 : 3300);
    scaleInPlace([bed], compact ? .68 : .8);
    return fade(bed, 0, Math.round(rate * .2));
  });
  // Offsets relative to the first reflected path. Stagger the returns
  // between ears, with later and softer returns from the far facades.
  for (const [ms, side, gain] of [
    [8, 0, .32], [23, 1, .29], [49, 0, .22], [71, 1, .18], [93, 1, .12],
    [113, 0, .16], [144, 1, .124], [161, 0, .09], [201, 1, .073], [238, 0, .063],
  ] as const) {
    const level = gain * (compact ? 1.1 * Math.exp(-ms / 160) : .94);
    const start = Math.round(rate * ms / 1000);
    mixInto(room[side]!, wall, start, level);
    mixInto(room[1 - side]!, wall, start + Math.round(.0005 * rate), level * .45);
    if (side === 1) biquadInPlace(wall, rate, "lowpass", compact ? 1500 : 2900);
  }
  return room;
}

/** Shape independent copies of the five recorded attacks on a kit change.
 * The M4 carries a sharp upper edge over a chesty report. The 9 mm has a
 * much shorter, rounded pulse and a quick pair of mechanical contacts.
 * Neither change reaches the enemy rifle or the shared room recording. */
export function shapeKitAttack(channels: Channels, rate: number, weapon: "m4" | "smg", take: number): void {
  const compact = weapon === "smg";
  const cycling = synthClick(rate, 120 + take, compact ? 1250 : 2600, .004, compact ? 1060 : 2360);
  for (const channel of channels) {
    biquadInPlace(channel, rate, "highpass", compact ? 175 : 95);
    biquadInPlace(channel, rate, "lowpass", compact ? 3400 : 10500);
    const body = biquadInPlace(channel.slice(), rate, "bandpass", compact ? 540 : 260, 1.2);
    mixInto(channel, body, 0, compact ? .68 : .36);
    if (!compact) biquadInPlace(channel, rate, "highshelf", 2400, Math.SQRT1_2, 3.5);
    const sustain = rate * (compact ? .012 : .022);
    const decay = rate * (compact ? .016 : .031);
    for (let i = Math.round(sustain); i < channel.length; i++) {
      channel[i] = channel[i]! * Math.exp((sustain - i) / decay);
    }
    if (compact) mixInto(channel, cycling.data, Math.round(rate * .017), .22);
    mixInto(channel, cycling.data, Math.round(rate * (.033 + take * .001)), compact ? .36 : .25);
  }
  shapeAttack(channels, rate, compact ? .57 : .59);
}

export type Ak47ShotBuildResult = { variants: Ak47ShotVariantData[]; stats: Ak47DspStats };

/**
 * The same build split into ~10 ms steps (one per variation) so the runtime
 * can yield to the frame loop between them.
 */
export function* ak47ShotVariantSteps(
  closeInput: readonly Float32Array[],
  tailInput: readonly Float32Array[],
  reloadInput: readonly Float32Array[] | null,
  sampleRate: number,
  attacks?: Float32Array,
): Generator<void, Ak47ShotBuildResult, void> {
  const close = toStereo(closeInput);
  const closeClipped = close.reduce((sum, channel) => sum + declipInPlace(channel), 0);
  scaleInPlace(close, AK47_DSP_PEAK / Math.max(1e-6, peakOf(close)));
  const tailMono = downmix(toStereo(tailInput));
  const tailClipped = declipInPlace(tailMono);
  scaleInPlace([tailMono], AK47_DSP_PEAK / Math.max(1e-6, peakOf([tailMono])));

  const preRoll = Math.round(0.0008 * sampleRate);
  const closeOnset = Math.max(0, findOnset(close) - preRoll);
  const tailOnset = Math.max(0, findOnset([tailMono]) - preRoll);

  let mech: Float32Array | null = null;
  if (reloadInput) {
    const cut = AK47_RELOAD_SOURCE_CUTS.shotMech;
    mech = cutReloadClip(downmix(reloadInput), sampleRate, cut.from, cut.to, 0.008);
    biquadInPlace(mech, sampleRate, "highpass", 1800);
    biquadInPlace(mech, sampleRate, "highpass", 1800);
    scaleInPlace([mech], 1 / Math.max(1e-6, peakOf([mech])));
  }

  yield;
  const frames = (seconds: number) => Math.round(seconds * sampleRate);
  const variants: Ak47ShotVariantData[] = [];
  const attack = (index: number): Float32Array => {
    const slot = index % AK47_SHOT_RECIPES.length;
    const start = frames(slot * ATTACK_SLOT_S);
    // A missing or partial sprite falls back to the original transient only.
    const clip = attacks && attacks.length >= start + frames(.14)
      ? slice(attacks, start, frames(.14))
      : slice(tailMono, tailOnset, frames(.14));
    biquadInPlace(clip, sampleRate, "highpass", 65);
    // Taper the direct sound early enough for a separate onset at 80 ms.
    return normalizeTo(fade(clip, 0, frames(.121)), 1);
  };

  for (const [index, recipe] of AK47_SHOT_RECIPES.entries()) {
    // Keep the five different onsets in the centre. Carry the stereo
    // recording through the hit, fading out before its metallic echo.
    const hit = attack(index);
    const start = closeOnset + frames(recipe.bodyOffsetS);
    const player = close.map((channel, ear) => {
      const body = slice(channel, start, frames(.105));
      biquadInPlace(body, sampleRate, "highpass", 48);
      biquadInPlace(body, sampleRate, "highshelf", 3150, Math.SQRT1_2, -5.25);
      biquadInPlace(body, sampleRate, "lowpass", 11200);
      fade(body, frames(.00065), frames(.090));

      // Let the recorded lows decay a little longer than the bright edge.
      // A pitched oscillator here made the burst sound like a drum roll.
      const low = slice(channel, start, hit.length);
      biquadInPlace(low, sampleRate, "lowpass", 230);
      fade(low, frames(.004), frames(.115));
      const out = hit.slice();
      mixInto(out, body, frames(.0008), .76);
      mixInto(out, low, 0, .20);
      // A low, short reflection joins the body to the room decay.
      // Keep it behind the initial edge and inside the same voice so
      // the next event can duck both parts together.
      const delay = frames(.066);
      const early = slice(channel, start + frames(.027), hit.length - delay);
      biquadInPlace(early, sampleRate, "highpass", 90);
      biquadInPlace(early, sampleRate, "lowpass", 1700);
      fade(early, frames(.024), frames(.046));
      mixInto(out, early, delay, .45);
      if (mech) mixInto(out, mech, frames(.036 + index * .002), ear ? .115 : .14);
      return out;
    });

    // Let a little of the recorded low midrange carry the enemy attack.
    // Keep it mono and offset the take so it still separates from the player.
    const enemy = attack(index + 2);
    const air = slice(tailMono, tailOnset + frames(.119 + recipe.bodyOffsetS), frames(.103));
    fade(air, frames(.004), frames(.061));
    mixInto(enemy, air, frames(.009), .55);
    biquadInPlace(enemy, sampleRate, "highpass", 150);
    biquadInPlace(enemy, sampleRate, "highshelf", 3100, Math.SQRT1_2, 3);
    fade(enemy, 0, frames(.012));
    shapeAttack(player, sampleRate, .66);
    shapeAttack([enemy], sampleRate, .86);

    // Keep a low, diffuse release independent of the short, direct layer.
    // Offset the two windows in the mono recording, avoiding a hard echo.
    // The wide rise follows the attack. During a burst the next voice
    // ducks this swell, while the final voice blooms unimpeded.
    const room = (offset: number) => {
      const clip = slice(tailMono, tailOnset + frames(recipe.tailStartS + offset), frames(1.55));
      biquadInPlace(clip, sampleRate, "highpass", 92);
      biquadInPlace(clip, sampleRate, "lowpass", 5000);
      for (let i = 0; i < clip.length; i += 1) clip[i] = clip[i]! * Math.exp(-i / (sampleRate * .92));
      return normalizeTo(fade(clip, frames(.063), frames(.28)), AK47_DSP_PEAK);
    };
    const left = room(0), right = room(.013 + index * .003);
    variants.push({
      close: player, enemyClose: enemy, tail: [left, right], enemyTail: left,
      playbackRate: recipe.rate, tailPlaybackRate: recipe.tailRate, tailDelayS: recipe.delayS,
      closeGain: .95, tailGain: .56,
    });
    yield;
  }

  return {
    variants,
    stats: {
      closeClippedSamples: closeClipped,
      tailClippedSamples: tailClipped,
      closeOnsetS: closeOnset / sampleRate,
      tailOnsetS: tailOnset / sampleRate,
    },
  };
}
