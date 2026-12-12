import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { AK47_DSP_PEAK, ak47ShotVariantSteps, buildAk47ReloadFoley } from "./ak47AudioDsp";

function build(rate: number, close: Float32Array, tail: Float32Array, attacks?: Float32Array) {
  const steps = ak47ShotVariantSteps([close], [tail], null, rate, attacks);
  let step = steps.next();
  while (!step.done) step = steps.next();
  return step.value.variants;
}

test("the installed attack takes are distinct and the direct sound ends before the old metallic echo", () => {
  const wav = readFileSync(new URL("../../../public/assets/audio/weapons/ak47/attacks.wav", import.meta.url));
  assert.equal(wav.toString("ascii", 0, 4), "RIFF");
  assert.equal(wav.readUInt16LE(20), 1);
  assert.equal(wav.readUInt16LE(22), 1);
  assert.equal(wav.readUInt16LE(34), 16);
  const rate = wav.readUInt32LE(24);
  const attacks = Float32Array.from(new Int16Array(wav.buffer, wav.byteOffset + 44, (wav.length - 44) / 2), x => x / 32768);
  // With the legacy recordings silent, any difference between the enemy
  // variants comes from the recorded attacks, independent of pitch jitter.
  const silence = new Float32Array(rate);
  const variants = build(rate, silence, silence, attacks);
  for (const [i, variant] of variants.entries()) {
    const hit = variant.enemyClose;
    assert.ok(hit.some(v => Math.abs(v) > .3));
    for (const channel of [...variant.close, hit]) {
      assert.ok(channel.length <= .15 * rate);
      assert.ok(channel.every(v => Math.abs(v) <= AK47_DSP_PEAK + 1e-6));
      assert.equal(Math.abs(channel.at(-1)!), 0);
    }
    for (const previous of variants.slice(0, i)) {
      const other = previous.enemyClose;
      let xy = 0, xx = 0, yy = 0;
      for (let j = 0; j < hit.length; j++) {
        xy += hit[j]! * other[j]!;
        xx += hit[j]! ** 2;
        yy += other[j]! ** 2;
      }
      assert.ok(Math.abs(xy / Math.sqrt(xx * yy)) < .8, "recorded attacks repeat");
    }
  }
});

test("missing or short attack audio falls back to an audible transient at common device rates", () => {
  for (const rate of [44100, 48000]) {
    const input = new Float32Array(rate);
    input[10] = .6;
    for (const sprite of [undefined, new Float32Array(5)]) {
      for (const { enemyClose, close } of build(rate, input, input, sprite)) {
        for (const layer of [enemyClose, ...close]) {
          assert.ok(layer.subarray(0, Math.round(rate * .005)).some(v => Math.abs(v) > .1));
          assert.ok(layer.every(Number.isFinite));
        }
      }
    }
  }
});

test("reload accents keep their transient and vary the softer contact underneath it", () => {
  const wav = readFileSync(new URL("../../../public/assets/audio/weapons/ak47/reload-foley.wav", import.meta.url));
  const rate = wav.readUInt32LE(24);
  const pcm = new Int16Array(wav.buffer, wav.byteOffset + 44, (wav.length - 44) / 2);
  const clips = buildAk47ReloadFoley(Float32Array.from(pcm, sample => sample / 32768), rate);
  for (const id of ["magRelease", "hookTick", "readySlap"] as const) {
    const { variants, hitOffsetsS } = clips[id];
    assert.equal(variants.length, 2);
    assert.equal(hitOffsetsS[0], hitOffsetsS[1], id);
    const a = variants[0]!, b = variants[1]!;
    let diff = 0;
    for (let i = Math.round(rate * .01); i < Math.min(a.length, b.length); i++) diff += (a[i]! - b[i]!) ** 2;
    assert.ok(diff > .01, id);
    for (const clip of variants) {
      assert.ok(clip.every(sample => Math.abs(sample) <= AK47_DSP_PEAK + 1e-6));
      assert.equal(Math.abs(clip.at(-1)!), 0);
    }
  }
});
