import assert from "node:assert/strict";
import test from "node:test";
import { Vector3 } from "three";
import { WEAPONS } from "../combat/CombatKit";
import { casingGeometry, SHOT_EFFECTS, stepBrass, stepSmoke } from "./WeaponShotEffects";

test("the compact ejects a straight case while both rifle cases have their own shoulder and open mouth", () => {
  const proportions = [];
  for (const id of ["ak47", "m4", "smg"] as const) {
    const geometry = casingGeometry(id);
    const rows = geometry.parameters.points;
    const length = Math.max(...rows.map(p => p.y)) - Math.min(...rows.map(p => p.y));
    const radius = Math.max(...rows.map(p => p.x));
    const lip = rows.at(-4)!;
    const well = rows.at(-2)!;
    assert.ok(lip.y - well.y > .003 && lip.x > well.x, id + " has a recessed mouth");
    assert.ok((id === "smg" ? lip.x > .94 * radius : lip.x < .80 * radius), id + " silhouette");
    proportions.push(length / (2 * radius));
    const colors = geometry.getAttribute("color");
    assert.equal(colors.count, geometry.getAttribute("position").count);
    assert.ok(colors.getX(rows.length - 2) < colors.getX(rows.length - 4) * .1, "dark interior");
    assert.equal(geometry.groups.length, 0, "one material per case");
    assert.ok(geometry.index!.count / 3 <= 240, "preserve the original triangle budget");
    geometry.dispose();
  }
  const [ak, carbine, compact] = proportions;
  assert.ok(compact! < 2 && ak! > 3 && carbine! > 4);
});

test("brass falls under gravity and the smoke jet slows into an upward drift at every frame rate", () => {
  for (const id of ["ak47", "m4", "smg"] as const) {
    const { brass, smoke, flash } = SHOT_EFFECTS[id];
    assert.ok(flash.seconds < 60 / WEAPONS[id].rpm, "clear the flash before the next regular round");
    assert.ok(smoke.seconds <= .55 && flash.seconds <= .06, "bound the active effects");
    for (const hz of [30, 60, 120, 240]) {
      const pos = new Vector3(), vapor = new Vector3();
      const velocity = new Vector3(brass.right, brass.up, brass.back);
      const jet = new Vector3(0, smoke.rise, -smoke.forward);
      for (let i = 0; i < hz / 5; i++) {
        stepBrass(pos, velocity, 1 / hz);
        stepSmoke(vapor, jet, smoke.drag, 1 / hz);
      }
      assert.ok(Math.abs(pos.x - .2 * brass.right) < 1e-9);
      assert.ok(Math.abs(pos.y - (.2 * brass.up - .5 * 9.81 * .2 ** 2)) < 1e-9);
      assert.ok(velocity.y < 0 && jet.y > 0 && jet.y < smoke.rise);
      const distance = smoke.forward / smoke.drag * (1 - Math.exp(-smoke.drag * .2));
      assert.ok(Math.abs(vapor.z + distance) < 1e-9);
      const paused = [pos.clone(), velocity.clone(), vapor.clone(), jet.clone()];
      stepBrass(pos, velocity, 0);
      stepSmoke(vapor, jet, smoke.drag, 0);
      assert.deepEqual([pos, velocity, vapor, jet], paused);
    }
  }
});
