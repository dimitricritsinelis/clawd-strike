import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { PerspectiveCamera, Vector3 } from "three";
import { GAMEPLAY_TUNINGS } from "../tuning/gameplayTuning";
import type { WeaponViewModel } from "../weapons/Ak47AnimatedViewModel";
import { BuffVignette } from "./BuffVignette";
import { HealthHud } from "./HealthHud";
import { VampireSiphon } from "./VampireSiphon";

function setup(t: TestContext) {
  const reduced = { matches: false };
  const previous = { document: globalThis.document, window: globalThis.window };
  t.after(() => { Object.assign(globalThis, previous); });
  Object.assign(globalThis, {
    window: {
      matchMedia: () => reduced, devicePixelRatio: 1, innerWidth: 0,
      addEventListener() {}, removeEventListener() {}, clearTimeout() {},
    },
    document: { createElement: () => ({
      clientWidth: 1000, clientHeight: 600, style: { setProperty() {} },
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 60 }),
      setAttribute() {}, append() {}, remove() {}, getContext() { return null; },
    }) },
  });
  return { mount: document.createElement("div"), reduced };
}

test("Vampire keeps the last visible wrist through reload and directs new offscreen pickups to health", t => {
  const { mount } = setup(t);
  const camera = new PerspectiveCamera(70, 5/3, .1, 100);
  const fx = new VampireSiphon(mount, new HealthHud(mount));
  const source = [{ x: 0, y: 0, z: -8 }];
  const wrist = new Vector3(.5, -.5, 0);
  let visible = true;
  const model = {
    projectBuffPoint: (_anchor, out) => { out.copy(wrist); return visible; },
  } satisfies Partial<WeaponViewModel>;
  Object.assign(fx["canvas"], { getContext: () => ({ clearRect() {} }) });
  const targets: number[][] = [];
  fx["draw"] = (_ctx, _flight, _w, _h, _scale, x, y) => { targets.push([x,y]); };
  const advance = () => {
    targets.length = 0;
    fx.update(.06, camera, true, model as WeaponViewModel);
    return targets;
  };
  fx.collect(source, 30, camera);
  assert.deepEqual(advance(), [[750,450]]);
  wrist.set(.25, -.75, 0);
  assert.deepEqual(advance(), [[625,525]]);
  visible = false;
  wrist.y = -2;
  fx.collect(source, 20, camera);
  assert.deepEqual(advance(), [[625,525], [50,30]]);
  visible = true;
  wrist.set(.5, -.5, 0);
  assert.deepEqual(advance(), [[750,450], [50,30]]);
  fx.dispose();
});

test("simultaneous Vampire kills share one arrival and preserve the effective heal", t => {
  const { mount } = setup(t);
  const camera = new PerspectiveCamera(70, 5/3, .1, 100);
  const fx = new VampireSiphon(mount, new HealthHud(mount));
  const sources = [-2, 0, 2].map(x => ({ x, y: 0, z: -8 }));
  fx.collect(sources, 50, camera);
  assert.deepEqual(fx["flights"].map(f => f.trail), ["feeder", "feeder", "main"]);
  assert.equal(fx["gain"].textContent, "+50 HP");
  fx.collect(sources, 0, camera);
  assert.equal(fx["flights"].length, 4);
  assert.equal(fx["flights"].filter(f => f.trail === "main").length, 1);
  fx.dispose();
});

test("reduced motion keeps the Vampire gain, crimson reserve and shield without flying drops", t => {
  const { mount, reduced } = setup(t);
  reduced.matches = true;
  const health = new HealthHud(mount);
  const fx = new VampireSiphon(mount, health);
  const camera = new PerspectiveCamera();
  const source = [{ x: 0, y: 0, z: -8 }];
  const update = (hp: number) => health.update({ health: hp, overhealCap: 150, overshield: 17 }, .2);
  update(130);
  assert.equal(health["numericEl"].textContent, "130");
  assert.equal(health["reserve"].style.transform, "scaleX(0.6)");
  assert.equal(health["shield"].textContent, "17");
  fx.collect(source, 30, camera);
  fx.update(.016, camera, true);
  assert.equal(fx["gain"].hidden, false);
  assert.equal(fx["gain"].textContent, "+30 HP");
  assert.equal(fx["canvas"].hidden, true);
  assert.equal(health.cross.style.transform, "");
  fx.clear();
  fx.collect(source, .12, camera);
  fx.update(.016, camera, true);
  assert.equal(fx["gain"].hidden, true, "a fractional refill cannot display +0 HP");
  update(100);
  assert.equal(health["reserve"].hidden, true);
  assert.equal(health["shield"].textContent, "17");
  fx.dispose();
});

test("Adrenaline streaks match the kill speed gain and retain Assault's full burst", t => {
  const { mount, reduced } = setup(t);
  for (const profile of ["desktop-human", "mobile-human", "desktop-agent"] as const) {
    const fx = new BuffVignette(mount, GAMEPLAY_TUNINGS[profile].buffs);
    fx.activate("speed_boost");
    const wind = fx["activeBuffs"].get("speed_boost")!;
    const state = { rpm: 0, rushS: 0, shield: 1, bonusHp: 0, berserkerKills: 0, steady: 0, strafe: 1 };
    reduced.matches = false;
    fx.update(.1, 7.2, false, true, state);
    assert.ok(Math.abs(wind.travel - .15) < 1e-9);
    assert.ok(Math.abs(fx["speedPhase"] - .165) < 1e-9);
    const assault = profile === "desktop-agent";
    state.rushS = 1.5;
    fx.update(.1, assault ? 12 : 8.4, false, true, state);
    assert.ok(Math.abs(wind.travel - (assault ? .45 : .3375)) < 1e-9);
    assert.ok(Math.abs(fx["speedPhase"] - (assault ? .44 : .3575)) < 1e-9);
    reduced.matches = true;
    fx.update(.1, 8.4, false, true, state);
    assert.equal(wind.travel, 0);
    assert.equal(fx["motion"].hidden, true);
    fx.dispose();
  }
});

test("Berserker raises rifle glow through five kills without replacing a bonus pickup's color", t => {
  const { mount, reduced } = setup(t);
  const fx = new BuffVignette(mount);
  fx.activate("berserker");
  fx.activate("chain_lightning");
  const base = fx.glowPulse;
  fx.extend(1);
  const first = fx.glowPulse;
  fx.extend(5);
  const peak = fx.glowPulse;
  assert.ok(base < first && first < peak);
  fx.extend(10);
  fx.update(0);
  assert.equal(fx.glowPulse, peak);
  assert.equal(fx.dominantType, "chain_lightning");
  reduced.matches = true;
  const steady = fx.glowPulse;
  fx.update(.25);
  assert.equal(fx.glowPulse, steady);
  reduced.matches = false;
  fx.activate("berserker");
  assert.equal(fx.glowPulse, base);
  fx.dispose();
});

test("a kill in a sustained volley cannot switch the right edge for just one frame", t => {
  const { mount } = setup(t);
  const fx = new BuffVignette(mount);
  fx.activate("rapid_fire");
  fx.activate("unlimited_ammo");
  fx.activate("explosive_rounds");
  fx.update(.8);
  const support = () => fx["previousSupport"]?.type;
  assert.equal(support(), "unlimited_ammo");
  fx.kill();
  fx.update(1 / 30);
  for (let i = 0; i < 4; i++) {
    fx.shot(0, false);
    fx.update(1 / 30);
    assert.equal(support(), "rapid_fire");
  }
  fx.deactivate("rapid_fire");
  fx.update(.25);
  assert.equal(support(), "unlimited_ammo");
  fx.activate("chain_lightning");
  assert.equal(fx.dominantType, "chain_lightning");
  fx.dispose();
});

test("a combat event punches through the dimmest idle pulse, while reduced motion stays steady", t => {
  const { mount, reduced } = setup(t);
  const fx = new BuffVignette(mount);
  fx.activate("chain_lightning");
  fx.update(1.25);
  const before = fx["opacity"];
  fx.shock(1);
  fx.update(.04);
  assert.ok(fx["opacity"] >= 95 && fx["opacity"] > before);
  reduced.matches = true;
  fx.update(.3);
  const steady = fx["opacity"];
  fx.shock(3);
  fx.update(.04);
  assert.equal(fx["opacity"], steady);
  fx.dispose();
});
