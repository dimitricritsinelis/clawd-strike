import assert from "node:assert/strict";
import test from "node:test";
import { EdgeFrame } from "./EdgeFrame";

test("each One Tap shot keeps its own target count through automatic fire and misses", () => {
  const rail = new EdgeFrame("one_tap");
  rail.shot(4);
  rail.advance(.05, false);
  rail.shot(0);
  rail.advance(.05, false);
  assert.deepEqual(rail.rounds, [{ age: .1, hits: 4 }, { age: .05, hits: 0 }]);
  for (let i = 0; i < 90; i++) {
    rail.shot(i % 4);
    rail.advance(.05, false);
    assert.ok(rail.rounds.length <= 11);
    assert.equal(rail.rounds.at(-1)?.hits, i % 4);
  }
  rail.advance(.54, false);
  assert.equal(rail.rounds.length, 0);
  rail.shot(1);
  rail.advance(.04, true);
  assert.equal(rail.rounds.length, 0);
});

test("a 1,200 RPM burst builds heat without rewinding each pressure wave", () => {
  const lava = new EdgeFrame("explosive_rounds");
  for (let i = 0; i < 8; i++) {
    lava.blast();
    lava.advance(.05, false);
  }
  assert.ok(lava.blastAge > .39);
  assert.ok(lava.heat > .9 && lava.heat <= 1);
  lava.blast();
  assert.equal(lava.blastAge, 0);
  lava.advance(.7, false);
  assert.equal(lava.heat, 0);
});

test("solo shocks can branch, finish and hand off to a later kill in the same burst", () => {
  const arc = new EdgeFrame("chain_lightning");
  arc.shock(0);
  arc.advance(.05, false);
  arc.shock(2);
  arc.advance(.1, false);
  arc.shock(0);
  assert.equal(arc.jumps, 2);
  assert.ok(arc.shockAge >= .15);
  arc.shock(4);
  arc.advance(.2, false);
  assert.equal(arc.jumps, 2);
  arc.advance(.09, false);
  assert.equal(arc.jumps, 4);
  assert.ok(arc.shockAge > 0 && arc.shockAge < .04);
  arc.advance(.8, false);
  assert.equal(arc.charge, 0);
  arc.shock(0);
  assert.equal(arc.jumps, 0);
  assert.equal(arc.shockAge, 0);
});

test("wind coasts to a stop and Bloodlust shutters only reopen on a new tier", () => {
  const wind = new EdgeFrame("speed_boost");
  const vents = new EdgeFrame("rapid_fire");
  const state = { rpm: 900, steady: 0, shield: 1, strafe: 1, bonusHp: 0, rushS: 1.5, berserkerKills: 0 };
  wind.readCombat(state, 1, .1);
  const moving = wind.travel;
  wind.readCombat(state, 0, .12);
  assert.ok(wind.travel > moving && wind.speed < 1);
  wind.readCombat(state, 0, .13);
  assert.equal(wind.speed, 0);
  vents.readCombat(state, 0, .1);
  assert.equal(vents.rpmAge, Infinity);
  state.rpm = 1000;
  vents.readCombat(state, 0, .1);
  assert.equal(vents.rpmAge, 0);
  vents.advance(.13, false);
  vents.readCombat(state, 0, .1);
  assert.equal(vents.rpmAge, .13);
});

test("Bloodlust opens a single shutter per tier regardless of the weapon's base RPM", () => {
  for (const rates of [[900, 1000, 1100, 1200], [975, 1050, 1125, 1200], [1050, 1100, 1150, 1200]]) {
    const vents = new EdgeFrame("rapid_fire");
    for (const [tier, rpm] of rates.entries()) {
      const state = {
        rpm, bloodlustIntensity: (tier + 1) / 4,
        steady: 0, shield: 1, strafe: 0, bonusHp: 0, rushS: 0, berserkerKills: 0,
      };
      assert.equal(vents.readCombat(state, 0, .1), tier > 0);
      assert.equal(vents.bloodlustStage, tier);
      assert.equal(vents.rpmAge, tier ? 0 : Infinity);
      vents.advance(.1, true);
      assert.equal(vents.readCombat(state, 0, .1), false);
      assert.equal(vents.rpmAge, tier ? .1 : Infinity);
    }
  }
});
