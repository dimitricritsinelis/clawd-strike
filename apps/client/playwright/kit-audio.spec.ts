import { expect, test } from "@playwright/test";

test("changing kits ignores late speech and selects each side independently", async ({ page }) => {
  await page.route("**/__kit_listen", route => route.fulfill({ contentType: "text/html", body: "<body></body>" }));
  await page.goto("/__kit_listen");
  const result = await page.evaluate(async () => {
    const url = "/src/runtime/audio/WeaponAudio.ts";
    const { WeaponAudio } = await import(url);
    const original = window.AudioContext;
    const fetch = window.fetch;
    const requests: string[] = [];
    let release!: () => void;
    const hold = new Promise<void>(resolve => { release = resolve; });
    window.fetch = async (input, init) => {
      const path = String(input);
      if (path.includes("/audio/squad/")) requests.push(path.split("/").pop()!);
      if (path.endsWith("british.mp3")) await hold;
      return fetch(input, init);
    };
    const ctx = new OfflineAudioContext(2, 44100 * 4, 44100);
    window.AudioContext = function () {
      return new Proxy(ctx, { get(target, key) {
        if (key === "state") return "running";
        const value = Reflect.get(target, key, target);
        return typeof value === "function" ? value.bind(target) : value;
      } });
    } as unknown as typeof AudioContext;
    try {
      const audio = new WeaponAudio();
      audio.setCombatKit({ weapon: "m4", squad: "british" });
      audio.ensureAudioGraph();
      audio.ensureBuffersLoaded();
      const delayed = audio.voiceLoadPromise;
      await audio.loadPromise;
      const m4 = audio.shotVariants[0];
      const british = audio.enemyVariants[0].enemyClose;
      audio.setCombatKit({ weapon: "m4", squad: "brazilian" });
      const samePlayer = audio.shotVariants[0].close === m4.close && audio.shotVariants[0].tail === m4.tail;
      const scout = audio.enemyVariants[0].enemyClose;
      audio.setCombatKit({ weapon: "smg", squad: "brazilian" });
      await audio.voiceLoadPromise;
      const active = audio.squadVoices;
      const smg = audio.shotVariants[0];
      release();
      await delayed;
      const keptCurrent = active && active === audio.squadVoices;
      const options = { sourceId: "enemy_wolf", distanceM: 5 };
      const call = audio.playEnemyCall("fountain", options);
      audio.setCombatKit({ weapon: "ak47", squad: "brazilian" });
      const ak = audio.shotVariants[0];
      const takes = [ak, m4, smg];
      const distinct = new Set(takes.map(take => take.close.getChannelData(0).reduce(
        (sum: number, x: number) => sum + x * x, 0,
      ))).size;
      const rooms = new Set(takes.map(take => take.tail)).size;
      const opponents = new Set([british, scout, ak.enemyClose]).size;
      const independent = samePlayer && audio.enemyVariants[0].enemyClose === scout;
      const unchanged = takes.every(take => take.enemyClose === ak.enemyClose && take.enemyTail === ak.enemyTail);
      const output = await ctx.startRendering();
      return { requests, keptCurrent, distinct, rooms, opponents, independent, unchanged, played: !!call && output.getChannelData(0).some(x => x !== 0) };
    } finally {
      release();
      window.fetch = fetch;
      window.AudioContext = original;
    }
  });
  expect(result.requests).toEqual(["british.mp3", "brazilian.mp3"]);
  expect(result.keptCurrent).toBe(true);
  expect(result.played).toBe(true);
  expect(result.distinct).toBe(3);
  expect(result.rooms).toBe(3);
  expect(result.opponents).toBe(3);
  expect(result.independent).toBe(true);
  expect(result.unchanged).toBe(true);
});

test("restart from Raiders loads the kit bank once and schedules the selected action on each mark", async ({ page }) => {
  let requests = 0;
  await page.route("**/weapons/kits.wav", route => { requests++; return route.continue(); });
  await page.route("**/__kit_swap", route => route.fulfill({ contentType: "text/html", body: "<body></body>" }));
  await page.goto("/__kit_swap");
  const result = await page.evaluate(async () => {
    const url = "/src/runtime/audio/WeaponAudio.ts";
    const combat = "/src/runtime/combat/CombatKit.ts";
    const { WeaponAudio } = await import(url);
    const { WEAPONS } = await import(combat);
    const original = window.AudioContext;
    const ctx = new OfflineAudioContext(2, 48000 * 14, 48000);
    let time = 0;
    window.AudioContext = function () {
      return new Proxy(ctx, { get(target, key) {
        if (key === "state") return "running";
        if (key === "currentTime") return time;
        const value = Reflect.get(target, key, target);
        return typeof value === "function" ? value.bind(target) : value;
      } });
    } as unknown as typeof AudioContext;
    try {
      const audio = new WeaponAudio();
      audio.ensureAudioGraph();
      audio.ensureBuffersLoaded();
      await audio.loadPromise;
      const skipped = !audio.kitLoadPromise;
      const actions = new Set<AudioBuffer>();
      const bolts: string[] = [];
      const errors: number[] = [];
      for (const weapon of ["ak47", "m4", "smg"]) {
        await audio.setCombatKit({ weapon, squad: "raiders" });
        const marks = WEAPONS[weapon].reload;
        for (const empty of [false, true]) {
          const speed = empty ? 1.35 : 1;
          audio.playReloadStart(marks.end / speed, empty);
          for (const voice of audio.reloadVoices) {
            if (voice.id === "magSeat" || voice.id === "magRelease") actions.add(voice.source.buffer);
            if (voice.id === "boltRelease") {
              bolts.push(weapon + "/" + empty);
              actions.add(voice.source.buffer);
            }
            if (["magRelease", "magSeat", "boltRelease"].includes(voice.id)) {
              errors.push(Math.abs(voice.hitTime - time - marks[voice.mark] / speed));
            }
          }
          time += 2;
          audio.playReloadEnd();
        }
      }
      return { skipped, actions: actions.size, bolts, maxError: Math.max(...errors), marks: errors.length };
    } finally { window.AudioContext = original; }
  });
  expect(requests).toBe(1);
  expect(result.skipped).toBe(true);
  expect(result.actions).toBe(11); // Six seats, four releases (AK alternates) and one bolt.
  expect(result.bolts).toEqual(["m4/true"]);
  expect(result.marks).toBe(13);
  expect(result.maxError).toBeLessThan(.0001);
});

test("nearby open calls briefly reduce sustained fire, especially in the speech band", async ({ page }) => {
  await page.route("**/__kit_mix", route => route.fulfill({ contentType: "text/html", body: "<body></body>" }));
  await page.goto("/__kit_mix");
  const levels = await page.evaluate(async () => {
    const url = "/src/runtime/audio/WeaponAudio.ts";
    const { WeaponAudio } = await import(url);
    const original = window.AudioContext;
    const ctx = new OfflineAudioContext(2, 48000 * 5, 48000);
    let time = 0;
    window.AudioContext = function () {
      return new Proxy(ctx, { get(target, key) {
        if (key === "state") return "running";
        if (key === "currentTime") return time;
        const value = Reflect.get(target, key, target);
        return typeof value === "function" ? value.bind(target) : value;
      } });
    } as unknown as typeof AudioContext;
    try {
      const audio = new WeaponAudio();
      audio.ensureAudioGraph();
      audio.ensureBuffersLoaded();
      await audio.voiceLoadPromise;
      audio.masterGain.disconnect();
      // Bypass the limiter and use two stable probe tones to read each
      // live EQ independently, without the speech entering the measurement.
      const merger = ctx.createChannelMerger(2);
      merger.connect(ctx.destination);
      for (const [i, { input, eq: filter }] of [audio.playerSustain, audio.enemySustain].entries()) {
        filter.disconnect();
        filter.connect(merger, 0, i);
        for (const frequency of [150, 2150]) {
          const osc = ctx.createOscillator();
          osc.frequency.value = frequency;
          osc.connect(input);
          osc.start();
        }
      }
      const options = { sourceId: "enemy_wolf", distanceM: 5 };
      time = .25; audio.playEnemyCall("fountain", { ...options, occluded: true, solid: true });
      time = .55; audio.playEnemyCall("fountain", { ...options, distanceM: 28 });
      time = 1; audio.playEnemyCall("fountain", options);
      time = 2.5;
      await audio.setCombatKit({ weapon: "m4", squad: "raiders" });
      audio.playEnemyCall("fountain", options);
      const out = await ctx.startRendering();
      return [0, 1].map(channel => {
        const samples = out.getChannelData(channel);
        const db = (at: number, hz: number) => {
          let sin = 0, cos = 0;
          for (let i = 0; i < 4800; i++) {
            const angle = i * hz * 2 * Math.PI / 48000;
            const value = samples[Math.round(at * 48000) + i]!;
            sin += value * Math.sin(angle);
            cos += value * Math.cos(angle);
          }
          return 20 * Math.log10(Math.hypot(sin, cos) / 2400);
        };
        return { wall: db(.35, 2150), far: db(.7, 2150), open: db(1.11, 2150), low: db(1.11, 150), m4: db(2.61, 2150), end: db(4.75, 2150) };
      });
    } finally { window.AudioContext = original; }
  });
  for (const [i, level] of levels.entries()) {
    expect(level.open).toBeCloseTo(i === 0 ? -8.5 : -6.5, 1);
    expect(level.m4).toBeCloseTo(-6.5, 1);
    expect(level.low).toBeCloseTo(i === 0 ? -2.60 : -2.57, 1);
    for (const other of [level.wall, level.far, level.end]) expect(Math.abs(other)).toBeLessThan(.1);
  }
});

test("a 140 ms follow-up stays on the sustain bus after the 120 ms source ends", async ({ page }) => {
  await page.route("**/__kit_bursts", route => route.fulfill({ contentType: "text/html", body: "<body></body>" }));
  await page.goto("/__kit_bursts");
  const result = await page.evaluate(async () => {
    const url = "/src/runtime/audio/WeaponAudio.ts";
    const { WeaponAudio } = await import(url);
    const original = window.AudioContext;
    const ctx = new OfflineAudioContext(2, 48000 * 3, 48000);
    let time = 0;
    window.AudioContext = function () {
      return new Proxy(ctx, { get(target, key) {
        if (key === "state") return "running";
        if (key === "currentTime") return time;
        const value = Reflect.get(target, key, target);
        return typeof value === "function" ? value.bind(target) : value;
      } });
    } as unknown as typeof AudioContext;
    try {
      const audio = new WeaponAudio();
      audio.setCombatKit({ weapon: "m4", squad: "british" });
      audio.ensureAudioGraph();
      audio.ensureBuffersLoaded();
      await audio.loadPromise;
      // Track the actual connections to the live mixer. Each player shot
      // has a direct voice plus a wet return. Enemy layers share one send.
      const buses = [audio.playerGunGain, audio.playerSustain.input, audio.enemyGunGain, audio.enemySustain.input];
      const routes: number[][] = [];
      const active = new Set<AudioNode>();
      const createGain = ctx.createGain.bind(ctx);
      ctx.createGain = () => {
        const gain = createGain();
        const connect = gain.connect.bind(gain);
        gain.connect = ((target: AudioNode) => {
          const bus = buses.indexOf(target);
          if (bus >= 0) routes.at(-1)!.push(bus);
          active.add(gain);
          return connect(target);
        }) as GainNode["connect"];
        const disconnect = gain.disconnect.bind(gain);
        gain.disconnect = () => { active.delete(gain); disconnect(); };
        return gain;
      };
      const shots = (at: number) => {
        time = at;
        routes.push([]);
        audio.playAk47Shot(at);
        audio.playAk47ShotQuiet({ sourceId: "test", distanceM: 8 });
      };
      shots(0);
      const firstEnd = ctx.suspend(.14);
      const nextKit = ctx.suspend(.4);
      const rendering = ctx.startRendering();
      await firstEnd;
      // Verify both source.onended callbacks removed the close voices.
      const ended = !audio.playerBurst.close && !audio.enemyBursts.get("test")?.close;
      shots(.14);
      shots(.36);
      await ctx.resume();
      await nextKit;
      time = .4;
      await audio.setCombatKit({ weapon: "smg", squad: "brazilian" });
      shots(.49);
      await ctx.resume();
      const output = await rendering;
      return {
        routes, ended, active: active.size, enemies: audio.enemyBursts.size,
        player: Object.keys(audio.playerBurst), heard: output.getChannelData(0).some(x => x !== 0),
      };
    } finally { window.AudioContext = original; }
  });
  expect(result.ended).toBe(true);
  expect(result.heard).toBe(true);
  expect(result.routes).toEqual([[0, 1, 2], [1, 1, 3], [0, 1, 2], [0, 1, 2]]);
  expect(result.active).toBe(0);
  expect(result.enemies).toBe(0);
  expect(result.player).toEqual([]);
});

test("street and arcade keep the direct shot, with different releases and spatial hits", async ({ page }) => {
  await page.route("**/__kit_room", route => route.fulfill({ contentType: "text/html", body: "<body></body>" }));
  await page.goto("/__kit_room");
  const result = await page.evaluate(async () => {
    const url = "/src/runtime/audio/WeaponAudio.ts";
    const { WeaponAudio, createShotEnclosureSampler } = await import(url);
    const enclosure = createShotEnclosureSampler(await (await fetch("/maps/bazaar-map/map_spec.json")).json());
    const original = window.AudioContext;
    const rate = 48000;
    const ctx = new OfflineAudioContext(2, rate * 14, rate);
    let at = 0;
    window.AudioContext = function () {
      return new Proxy(ctx, { get(target, key) {
        if (key === "state") return "running";
        if (key === "currentTime") return at;
        const value = Reflect.get(target, key, target);
        return typeof value === "function" ? value.bind(target) : value;
      } });
    } as unknown as typeof AudioContext;
    try {
      // Separate graphs because a kit switch disconnects the pending burst
      // before an offline context has started rendering it.
      const kits = [new WeaponAudio(), new WeaponAudio()];
      for (const [i, weapon] of ["m4", "smg"].entries()) {
        const audio = kits[i];
        audio.setCombatKit({ weapon, squad: "raiders" });
        audio.ensureAudioGraph();
        audio.ensureBuffersLoaded();
        await Promise.all([audio.loadPromise, audio.voiceLoadPromise]);
        for (const cover of [enclosure(28, 7), enclosure(47, 41)]) {
          at = .25 + i * 4 + cover * 2;
          audio.variationState = 0x12345678;
          audio.unusedPlayerTakes.length = 0;
          audio.lastPlayerVariant = -1;
          audio.playAk47Shot(at, cover);
        }
      }
      const audio = kits[0];
      const listener = { matrixWorld: { elements: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] } };
      for (const [time, x, z, head] of [[8, -4, -3, false], [8.5, 4, -3, true], [9, -20, -15, false]] as const) {
        at = time;
        audio.playHitThud(head, { x, y: 0, z }, listener);
      }
      // Compare the same recorded voice and line in the street and under an arcade.
      const caller = { sourceId: "enemy_wolf", distanceM: 5 };
      at = 10; audio.playEnemyCall("whichSide", { ...caller, enclosure: 0 });
      at = 12; audio.playEnemyCall("whichSide", { ...caller, enclosure: 1 });
      at = 13.55;
      audio.playEnemyCall("contact", caller);
      const confirmation = audio.playEnemyCall("eyesOn", caller);
      const next = audio.playEnemyCall("contact", caller);
      const data = await ctx.startRendering();
      const segment = (t: number, duration: number, ch = 0) =>
        data.getChannelData(ch).subarray(Math.round(t * rate), Math.round((t + duration) * rate));
      const power = (v: Float32Array) => v.reduce((s, x) => s + x * x, 0);
      const measure = (t: number, ch: number) => {
        const v = segment(t, .22, ch);
        const energy = power(v);
        const edge = v.reduce((s, x, i) => s + (x - (v[i - 1] ?? 0)) ** 2, 0) / energy;
        return { energy, edge, onset: v.findIndex(x => Math.abs(x) > .0001) / rate };
      };
      const change = (start: number, length: number) => {
        const open = segment(start, length), covered = segment(start + 2, length);
        return power(open.map((x, i) => x - covered[i]!)) / power(open);
      };
      return {
        freshContact: confirmation.offset !== next.offset,
        rooms: [.25, 4.25].map(t => ({ attack: change(t, .017), release: change(t + .13, .32),
          decay: power(segment(t + .28, .36)) / power(segment(t, .1)) })),
        body: measure(8, 0), head: measure(8.5, 1), far: measure(9, 0),
        rightBody: measure(8, 1), leftHead: measure(8.5, 0), voiceChange: change(10, 1.5),
      };
    } finally { window.AudioContext = original; }
  });
  for (const room of result.rooms) {
    expect(room.attack).toBeLessThan(1e-7);
    expect(room.release).toBeGreaterThan(.25);
    expect(room.decay).toBeGreaterThan(.001);
  }
  expect(result.freshContact).toBe(true);
  expect(result.voiceChange).toBeGreaterThan(.01);
  expect(result.body.energy).toBeGreaterThan(result.rightBody.energy * 10);
  expect(result.head.energy).toBeGreaterThan(result.leftHead.energy * 10);
  expect(result.far.energy).toBeLessThan(result.body.energy * .55);
  expect(result.far.onset).toBeGreaterThan(result.body.onset + .01);
  expect(result.far.onset).toBeLessThan(.06);
  expect(result.head.edge).toBeGreaterThan(result.body.edge * 1.5);
});
