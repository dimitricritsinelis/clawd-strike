import assert from "node:assert/strict";
import test from "node:test";
import { resolveEnemyHitDamage } from "./enemyHitZone";

test("enemy hit zones and damage are elevation-relative", () => {
  for (const feetY of [0, 1.4]) {
    assert.deepEqual(resolveEnemyHitDamage(feetY + 0.2, feetY), {
      zone: "legs",
      damage: 13,
      isHeadshot: false,
    });
    assert.deepEqual(resolveEnemyHitDamage(feetY + 0.9, feetY), {
      zone: "body",
      damage: 25,
      isHeadshot: false,
    });
    assert.deepEqual(resolveEnemyHitDamage(feetY + 1.6, feetY), {
      zone: "head",
      damage: 100,
      isHeadshot: true,
    });
  }
});

test("enemy hit-zone thresholds preserve strict boundary behavior", () => {
  assert.equal(resolveEnemyHitDamage(1.8 * 0.25, 0).zone, "body");
  assert.equal(resolveEnemyHitDamage(1.8 * 0.78, 0).zone, "body");
});

test("a crouch lowers the whole head zone without lowering the feet or changing damage", () => {
  for (const drop of [.08, .2, .4]) for (const feet of [0, 1.4, 1.95]) {
    const hit = (height: number) => resolveEnemyHitDamage(feet + height, feet, 25, drop);
    assert.equal(hit(.1).damage, 13);
    assert.equal(hit((1.8 - drop) * .25 + .001).zone, "body");
    assert.equal(hit(1.548 - drop - .001).damage, 25);
    assert.equal(hit(1.548 - drop + .001).damage, 100);
  }
});
