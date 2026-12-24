import { expect, test } from "@playwright/test";

test("all squad calls decode, footsteps and reloads pan, and cover muffles the shooter", async ({ page }) => {
  await page.route("**/__squad_listen", route => route.fulfill({ contentType: "text/html", body: "<body></body>" }));
  await page.goto("/__squad_listen");
  const result = await page.evaluate(async () => {
    const moduleUrl = "/src/runtime/audio/WeaponAudio.ts";
    const { WeaponAudio } = await import(moduleUrl);
    const bankUrl = "/src/runtime/audio/squadClips.ts";
    const { squadClips } = await import(bankUrl);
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
        calls: times.map((at, i) => level(at, 0, times[i + 1] ?? time)),
        callPan: level(0) - level(0, 1), reloadPan: level(81, 1) - level(81), stepPan: level(83) - level(83, 1),
        wallLoss: level(85) - level(87), empty: level(89), kill: level(91), distantCall: level(93),
      };
    } finally {
      window.AudioContext = original;
      Math.random = random;
    }
  });
  expect(result.calls).toHaveLength(58);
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
});
