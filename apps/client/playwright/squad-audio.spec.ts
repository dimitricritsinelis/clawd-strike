import { expect, test, type Page } from "@playwright/test";
import type { SquadId } from "../src/runtime/combat/CombatKit";

for (const squad of ["raiders", "british", "brazilian"] as const) {
  test(`${squad} squad calls decode, footsteps and reloads pan, and cover muffles the shooter`, async ({ page }) => {
    await checkSquadMix(page, squad);
  });
}

async function checkSquadMix(page: Page, squad: SquadId) {
  await page.route("**/__squad_listen", route => route.fulfill({ contentType: "text/html", body: "<body></body>" }));
  await page.goto("/__squad_listen");
  const result = await page.evaluate(async squad => {
    const moduleUrl = "/src/runtime/audio/WeaponAudio.ts";
    const { WeaponAudio } = await import(moduleUrl);
    const bankName = (squad === "raiders" ? "squad" : squad) + "Clips";
    const squadClips = (await import("/src/runtime/audio/" + bankName + ".ts"))[bankName];
    const original = window.AudioContext;
    const random = Math.random;
    const rate = 44100;
    const ctx = new OfflineAudioContext(2, rate * 96, rate);
    let time = 0;
    window.AudioContext = function () {
      return new Proxy(ctx, { get(target, key) {
        if (key === "currentTime") return time;
        if (key === "state") return "running";
        const value = Reflect.get(target, key, target);
        return typeof value === "function" ? value.bind(target) : value;
      } });
    } as unknown as typeof AudioContext;
    try {
      const audio = new WeaponAudio();
      audio.setCombatKit({ weapon: "ak47", squad });
      audio.ensureAudioGraph();
      audio.ensureBuffersLoaded();
      await Promise.all([audio.loadPromise, audio.voiceLoadPromise]);
      const options = { sourceId: "enemy_wolf", distanceM: 5, pan: -.8 };
      const times: number[] = [];
      for (const [voice, sourceId] of [["A", "enemy_wolf"], ["G", "enemy_ghost"]] as const) {
        const bank: Record<string, [number, number][]> = squadClips[voice];
        for (const [kind, clips] of Object.entries(bank)) {
          for (const [offset, duration] of clips) {
            const take = audio.playEnemyCall(kind, { ...options, sourceId });
            if (take?.offset !== offset / 1000 || take?.duration !== duration / 1000) {
              throw Error(`Wrong clip for ${voice} ${kind} at ${offset}`);
            }
            times.push(time);
            time += take.duration + .12;
          }
        }
      }
      if (time >= 81) throw Error("Extend the listen window before adding more calls");
      time = 81; audio.playEnemyReload({ ...options, pan: .8 });
      time = 83; audio.playEnemyFootstep(.25, options);
      Math.random = () => .5;
      time = 85; audio.playAk47ShotQuiet(options);
      time = 87; audio.playAk47ShotQuiet({ ...options, sourceId: "enemy_hawk", occluded: true });
      time = 89; audio.playDryFire();
      time = 91; audio.playKillDing();
      time = 93; audio.playEnemyCall("contact", { ...options, distanceM: 21 });
      const output = await ctx.startRendering();
      const level = (at: number, ch = 0, end = at + 1.44) => {
        const data = output.getChannelData(ch).subarray(at * rate, end * rate);
        return 20 * Math.log10(data.reduce((peak, x) => Math.max(peak, Math.abs(x)), 0));
      };
      return {
        calls: times.map((at, i) => level(at, 0, times[i + 1] ?? 81)),
        callPan: level(0) - level(0, 1), reloadPan: level(81, 1) - level(81), stepPan: level(83) - level(83, 1),
        wallLoss: level(85) - level(87), empty: level(89), kill: level(91), distantCall: level(93),
      };
    } finally {
      window.AudioContext = original;
      Math.random = random;
    }
  }, squad);
  expect(result.calls).toHaveLength(60);
  for (const peak of result.calls) {
    expect(peak).toBeGreaterThan(-47);
    expect(peak).toBeLessThan(-30);
  }
  expect(result.distantCall).toBeGreaterThan(-55);
  for (const pan of [result.callPan, result.stepPan, result.reloadPan]) expect(pan).toBeGreaterThan(10);
  expect(result.wallLoss).toBeGreaterThan(5);
  expect(result.empty).toBeLessThan(-30);
  expect(result.empty).toBeGreaterThan(-44);
  expect(result.kill).toBeLessThan(-29);
  expect(result.kill).toBeGreaterThan(-39);
}

test("buff pickups share one crackle for a stack, then release before the next pickup", async ({ page }) => {
  await page.route("**/__buff_listen", route => route.fulfill({ contentType: "text/html", body: "<body></body>" }));
  await page.goto("/__buff_listen");
  const result = await page.evaluate(async () => {
    const moduleUrl = "/src/runtime/audio/WeaponAudio.ts";
    const { WeaponAudio } = await import(moduleUrl);
    const original = window.AudioContext;
    const rate = 48000;
    const ctx = new OfflineAudioContext(2, rate * 6, rate);
    let time = 0, sources = 0;
    window.AudioContext = function () {
      return new Proxy(ctx, { get(target, key) {
        if (key === "currentTime") return time;
        if (key === "state") return "running";
        if (key === "createBufferSource" || key === "createOscillator") {
          return () => { sources++; return target[key](); };
        }
        const value = Reflect.get(target, key, target);
        return typeof value === "function" ? value.bind(target) : value;
      } });
    } as unknown as typeof AudioContext;
    try {
      const audio = new WeaponAudio();
      audio.setMuted(true);
      await audio.playBuffPickup("vampire");
      if (audio.audioContext) throw Error("Muted pickups must not open an audio context");
      audio.setMuted(false);
      audio.prewarmCombatFeedback();
      const layer = audio.buffPickupLayer;
      const before = sources;
      await audio.playBuffPickup("chain_lightning");
      if (layer !== audio.buffPickupLayer) throw Error("Pickup must reuse the prewarmed sample");
      const arcane = audio.pickupVoice.source.buffer;
      const single = sources - before;
      time = .05; await audio.playBuffPickup("one_tap");
      const stacked = sources - before;
      time = 2.5; await audio.playBuffPickup("health_boost");
      const repeated = sources - before;
      const previous = audio.pickupVoice;
      const defensive = previous.source.buffer;
      time = 2.85; await audio.playBuffPickup("vampire");
      const replaced = previous !== audio.pickupVoice;
      const blood = audio.pickupVoice.source.buffer;
      const families = [arcane, defensive, blood].map(buffer => buffer.getChannelData(0));
      const accents = new Set(families.map(channel => channel.subarray(0, rate / 2)
        .reduce((sum: number, v: number) => sum + v * v, 0)));
      const sameTail = families.every(channel => channel.subarray(rate).every((v: number, i: number) => v === families[0][rate + i]));
      const data = (await ctx.startRendering()).getChannelData(0);
      const peak = (start: number, end: number) => data.subarray(start * rate, end * rate)
        .reduce((max, sample) => Math.max(max, Math.abs(sample)), 0);
      return {
        single, stacked, repeated, replaced, accents: accents.size, sameTail, sources: sources - before,
        peak: peak(0, .5), tail: peak(.5, .95), flutter: peak(1.25, 1.5),
        silent: peak(2.15, 2.5), repeat: peak(2.5, 3), released: peak(5, 6),
      };
    } finally {
      window.AudioContext = original;
    }
  });
  expect(result.single).toBe(1);
  expect(result.stacked).toBe(result.single);
  expect(result.repeated).toBe(result.single * 2);
  expect(result.sources).toBe(result.single * 3);
  expect(result.replaced).toBe(true);
  expect(result.accents).toBe(3);
  expect(result.sameTail).toBe(true);
  expect(result.repeat).toBeGreaterThan(.01);
  expect(result.repeat).toBeLessThan(.04);
  expect(result.peak).toBeGreaterThan(.01);
  expect(result.peak).toBeLessThan(.04);
  expect(result.tail).toBeGreaterThan(.0001);
  expect(result.flutter).toBeGreaterThan(.0001);
  expect(result.silent).toBe(0);
  expect(result.released).toBe(0);
});

test("buff cues cap stacked impacts, release the rush and slow only enemy reports", async ({ page }) => {
  await page.route("**/__buff_motion", route => route.fulfill({ contentType: "text/html", body: "<body></body>" }));
  await page.goto("/__buff_motion");
  const result = await page.evaluate(async () => {
    const moduleUrl = "/src/runtime/audio/WeaponAudio.ts";
    const { WeaponAudio } = await import(moduleUrl);
    const rate = 48000;
    const ctx = new OfflineAudioContext(2, rate * 8, rate);
    const original = window.AudioContext;
    let now = 0;
    const voices: AudioBufferSourceNode[] = [];
    window.AudioContext = function () {
      return new Proxy(ctx, { get(target, key) {
        if (key === "currentTime") return now;
        if (key === "state") return "running";
        if (key === "createBufferSource") return () => {
          const voice = target.createBufferSource();
          voices.push(voice);
          return voice;
        };
        const value = Reflect.get(target, key, target);
        return typeof value === "function" ? value.bind(target) : value;
      } });
    } as unknown as typeof AudioContext;
    try {
      const audio = new WeaponAudio();
      audio.ensureResumedFromGesture();
      await Promise.all([audio.loadPromise, audio.buffPickupLayer]);
      const count = voices.length;
      for (let i = 0; i < 20; i++) audio.setBuffMotion(true, false);
      const loops = voices.length - count;
      now = .7;
      audio.setBuffMotion(false, false);
      now = 1.4;
      for (let i = 0; i < 10; i++) audio.playBuffImpact("shield");
      audio.playBuffImpact("break");
      const impacts = voices.length - count - loops;
      const rates = [];
      for (const slowed of [false, true, false]) {
        now += 1.6;
        audio.setBuffMotion(false, slowed);
        const previous = voices.length;
        audio.playAk47ShotQuiet({ sourceId: "enemy", distanceM: 9 });
        audio.playAk47Shot();
        rates.push(voices.slice(previous).map(voice => voice.playbackRate.value));
      }
      const samples = (await ctx.startRendering()).getChannelData(0);
      const peak = (from: number, to: number) => samples.subarray(from * rate, to * rate)
        .reduce((p, v) => Math.max(p, Math.abs(v)), 0);
      return { loops, impacts, rates, moving: peak(.3, .6), stopped: peak(1, 1.3), shield: peak(1.4, 1.9) };
    } finally { window.AudioContext = original; }
  });
  expect(result.loops).toBe(1);
  expect(result.moving).toBeGreaterThan(.001);
  expect(result.stopped).toBe(0);
  expect(result.impacts).toBe(2);
  expect(result.shield).toBeGreaterThan(.001);
  for (const [i, rates] of result.rates.entries()) {
    expect(rates).toHaveLength(4);
    for (const [index, rate] of rates.entries()) {
      const expected = i === 1 && index < 2 ? .66 : 1;
      expect(Math.abs(rate - expected)).toBeLessThan(.09);
    }
  }
});
