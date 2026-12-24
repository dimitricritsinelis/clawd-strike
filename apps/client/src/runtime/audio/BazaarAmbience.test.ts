import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import type { RuntimeBlockoutSpec } from "../map/spec/types";
import { districtMix, makeDetail, overlapWind, softenMarketCalls } from "./BazaarAmbience";

const map: RuntimeBlockoutSpec = JSON.parse(readFileSync(
  new URL("../../../public/maps/bazaar-map/map_spec.json", import.meta.url), "utf8",
));

test("Bazaar districts follow current footprints and the off-centre fountain", () => {
  const spawn = districtMix(map, 28, 7);
  const souk = districtMix(map, 47, 41);
  const palm = districtMix(map, -9, 63);
  assert.ok(souk.wind < spawn.wind && souk.cloth > spawn.cloth);
  assert.ok(souk.market > spawn.market && palm.market < spawn.market);
  assert.ok(palm.birds > spawn.birds && palm.leaves > spawn.leaves);
  assert.equal(souk.copper + souk.ceramics + souk.water + souk.leaves + souk.birds, 0);
  assert.ok(districtMix(map, 40, 23).copper > 0);
  assert.ok(districtMix(map, 15, 61).ceramics > 0);
  const fountain = map.dressingPlacements!.find(p => p.assetId === "ASSET_FOUNTAIN")!;
  const near = districtMix(map, fountain.position.x + 2, fountain.position.y);
  const far = districtMix(map, 34, 37);
  assert.ok(near.water > far.water && far.water > 0);
  assert.equal(spawn.water, 0);
});

test("short calls in the installed crowd recede without muting the background", () => {
  const wav = readFileSync(new URL("../../../public/assets/audio/ambient/market-chatter.wav", import.meta.url));
  const rate = wav.readUInt32LE(24);
  assert.equal(wav.readUInt16LE(22), 2);
  const pcm = new Int16Array(wav.buffer, wav.byteOffset + 44, (wav.length - 44) / 2);
  for (const ch of [0, 1]) {
    const take = Float32Array.from({ length: pcm.length / 2 }, (_, i) => pcm[i * 2 + ch]! / 32768);
    const before = take.slice();
    softenMarketCalls(take, rate);
    for (const at of [3.55, 9.55]) {
      const energy = (data: Float32Array) => data.subarray((at - .28) * rate, (at + .28) * rate)
        .reduce((sum, v) => sum + v * v, 0);
      assert.ok(energy(take) < energy(before) * .32);
      assert.ok(energy(take) > energy(before) * .01);
    }
    assert.deepEqual(take.subarray(11 * rate), before.subarray(11 * rate));
  }
});

test("wind overlap keeps sound at the loop point and district details stay below the rifle", () => {
  const wind = new Float32Array(200).fill(.2);
  const extra = new Float32Array(50).fill(.15);
  overlapWind(wind, extra);
  assert.equal(wind[0], extra[0]);
  assert.ok(wind.every(v => v >= .15 && v <= .26));
  for (const kind of ["water", "leaves", "cloth", "birds", "ceramics", "copper"] as const) {
    const samples = makeDetail(kind);
    const peak = samples.reduce((p, v) => Math.max(p, Math.abs(v)), 0);
    assert.ok(peak > .005 && peak < .045, kind + " peak " + peak);
  }
});
