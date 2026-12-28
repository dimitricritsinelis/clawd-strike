import assert from "node:assert/strict";
import test from "node:test";
import { Vector3 } from "three";
import { EnemyController } from "../enemies/EnemyController";
import { WorldColliders } from "../sim/collision/WorldColliders";
import { GAMEPLAY_TUNINGS } from "../tuning/gameplayTuning";
import { Game, type WeaponShotPayload } from "./Game";

function range(positions: [number, number][], profile: keyof typeof GAMEPLAY_TUNINGS = "desktop-agent") {
  const shots: WeaponShotPayload[] = [];
  const buff: { mode: "sweep" | "snap" | "pickup" | null } = { mode: "sweep" };
  const game = new Game({
    controlMode: profile === "desktop-agent" ? "agent" : "human",
    gameplayTuning: GAMEPLAY_TUNINGS[profile], mapId: "bazaar-map", seedOverride: 7,
    deferInputBindings: true, mountEl: {} as HTMLElement, createEnvironmentMap: () => null,
    aimbot: () => buff.mode,
    onWeaponShot: shot => {
      shots.push(shot);
      const dir = new Vector3().copy(shot.direction);
      const result = game.resolvePlayerShot(dir, shot, {
        explosive: false, lightning: false, oneTap: false,
      })!;
      if (!shot.aimLocked) return;
      assert.ok(dir.distanceTo(game.camera.getWorldDirection(new Vector3())) < 1e-9);
      assert.equal(result.hits[0]?.isHeadshot, true);
      assert.ok(result.aimPoint);
      const glint = new Vector3().copy(result.aimPoint).project(game.camera);
      assert.ok(Math.hypot(glint.x, glint.y) < 1e-9);
      assert.equal(shot.patternYawDeg, 0);
    },
  });
  const world = new WorldColliders([
    { id: "floor", kind: "floor_slab", min: { x:-50, y:-1, z:-50 }, max: { x:50, y:0, z:50 } },
    { id: "back", kind: "wall", min: { x:-20, y:0, z:-13 }, max: { x:20, y:4, z:-12 } },
  ], { x: -50, y: -50, w: 100, h: 100 });
  game["worldColliders"] = world;
  game["playerController"].setWorld(world);
  game.debugSetPlayerPose({ x: 0, y: 0, z: 0 }, 0);
  game.setAspect(1.5);
  game.setPointerLocked(profile === "desktop-human");
  game.setMobileActive(profile === "mobile-human");
  const manager = game["enemyManager"]!;
  const enemies = positions.map(([x, z], i) => new EnemyController(String(i), String(i), x, z, i + 1));
  manager["controllers"] = enemies;
  manager["worldCollidersRef"] = world;
  manager.update = () => {}; // Keep targets fixed while the real game and weapon step.
  return { game, buff, shots, enemies };
}

for (const profile of ["desktop-human", "mobile-human", "desktop-agent"] as const) {
  test(`Aimbot sweeps, tracks and releases without pulling the trigger on ${profile}`, () => {
    const { game, buff, shots, enemies } = range([[4,-8]], profile);
    game.update(1 / 60);
    const first = game.getYawPitchDeg();
    assert.ok(first.yaw < 0 && first.yaw > -26);
    game.update(0);
    assert.deepEqual(game.getYawPitchDeg(), first);
    for (let i = 0; i < 10; i++) game.update(1 / 60);
    assert.ok(Math.abs(game.getYawPitchDeg().yaw + Math.atan(.5) * 180 / Math.PI) < 1e-8);
    enemies[0]!["position"].x += .1;
    game.update(1 / 60);
    const tracked = game.getYawPitchDeg();
    assert.ok(tracked.yaw < -27);
    buff.mode = null;
    enemies[0]!["position"].x += 1;
    game.update(.1);
    assert.deepEqual(game.getYawPitchDeg(), tracked);
    assert.equal(shots.length, 0);
  });
}

test("Aimbot holds off until release, then tracks the next head without firing", () => {
  const { game, shots, enemies, buff } = range([[1,-7],[2,-7],[3,-7]]);
  game.setWeaponFireInterval(.05);
  game.applyAgentAction({ fire: true, jump: true });
  game.update(1 / 60);
  assert.equal(shots[0]?.colliderId, "back");
  assert.ok(Math.abs(shots[0]!.hitPoint!.x - 12 / 7) < 1e-8);
  const first = game.getYawPitchDeg();
  for (let i = 0; i < 8; i++) {
    game.applyAgentAction({ fire: true });
    game.update(.1);
    assert.equal(game.getTrackedHead(), null);
    assert.equal(game.getYawPitchDeg().yaw, first.yaw);
  }
  assert.equal(game.getAmmoSnapshot().mag, 29);
  assert.deepEqual(enemies.map(e => e.getHealth()), [0,100,100]);
  for (let i = 1; i < 3; i++) {
    game.applyAgentAction({ fire: false });
    game.update(.1);
    assert.ok(game.getTrackedHead());
    assert.equal(shots.length, i);
    game.applyAgentAction({ fire: true });
    game.update(.1);
  }
  assert.deepEqual(shots.map(s => s.shotsThisFrame), [1,1,1]);
  assert.deepEqual(enemies.map(e => e.wasLastHitHeadshot()), [true,true,true]);
  assert.equal(game.getAmmoSnapshot().mag, 27);
  assert.ok(game.camera.getWorldDirection(new Vector3()).distanceTo(new Vector3().copy(shots[2]!.direction)) < 1e-9);
  const final = game.getYawPitchDeg();
  game.applyAgentAction({ fire: false });
  buff.mode = null;
  for (let i = 0; i < 10; i++) game.update(.1);
  assert.deepEqual(game.getYawPitchDeg(), final);
});

for (const profile of ["desktop-human", "mobile-human"] as const) {
  test(`Aimbot requires fresh presses with Bottomless Mag and Bloodlust on ${profile}`, () => {
    const { game, enemies, shots, buff } = range([[0,-5],[0,-9],[3,-7]], profile);
    game.setWeaponFreeReloads(true);
    game.setWeaponFireInterval(.05);
    buff.mode = "snap";
    const step = (held: boolean, pressed: boolean, dt = .1) => {
      if (profile === "mobile-human") {
        game.feedMobileInput({ fire: held, firePressed: pressed, jump: false, reload: false,
          crouch: false, moveX: 0, moveZ: 0, lookDeltaX: 0, lookDeltaY: 0 });
      } else {
        const event = { button: 0, preventDefault() {} } as MouseEvent;
        if (pressed) game["onMouseDown"](event);
        if (!held) game["onMouseUp"](event);
      }
      game.update(dt);
    };
    step(true, true, .01);
    step(true, false);
    step(true, false);
    assert.deepEqual(enemies.map(e => e.getHealth()), [0,100,100]);
    assert.equal(game.getTrackedHead(), null);
    step(false, false);
    assert.ok(game.getTrackedHead());
    step(true, true, .01);
    step(true, false);
    assert.deepEqual(enemies.map(e => e.getHealth()), [0,0,100]);
    step(false, true); // A whole tap between simulation frames.
    assert.deepEqual(shots.map(s => s.aimLocked), [true, true, true]);
    assert.equal(game.getAmmoSnapshot().mag, 30);
  });
}

test("a buffered Aimbot tap respects cooldown, and expiry restores ordinary automatic fire", () => {
  const { game, shots, buff } = range([[0,-6],[2,-6],[4,-6]]);
  game.setWeaponFireInterval(.1);
  game.applyAgentAction({ fire: true });
  game.update(.01);
  game.applyAgentAction({ fire: false });
  game.update(.01);
  game.applyAgentAction({ fire: true });
  game.update(.01);
  assert.equal(shots.length, 1);
  game.applyAgentAction({ fire: false });
  game.update(.08);
  assert.equal(shots.length, 2);
  game.update(.1);
  assert.ok(game.getTrackedHead());
  game.applyAgentAction({ fire: true });
  game.update(.01);
  game.update(.1);
  assert.equal(shots.length, 3);
  buff.mode = null;
  game.update(.1);
  game.update(.1);
  assert.deepEqual(shots.map(s => s.aimLocked), [true,true,true,false,false]);
});

test("manual look takes priority, a visible orb keeps the ray, and reduced motion skips the sweep", () => {
  const { game, shots, buff, enemies } = range([[3,-7]]);
  game.applyAgentAction({ lookYawDelta: -5 });
  game.update(1 / 60);
  game.update(.08);
  assert.equal(game.getYawPitchDeg().yaw, 5);
  buff.mode = "pickup";
  game.update(.1);
  game.applyAgentAction({ fire: true });
  game.update(.01);
  assert.equal(shots[0]?.aimLocked, false);
  assert.ok(shots[0]!.direction.x < 0);
  assert.equal(enemies[0]?.getHealth(), 100);
  game.applyAgentAction({ fire: false });
  buff.mode = "snap";
  game.update(.01);
  assert.ok(Math.abs(game.getYawPitchDeg().yaw + Math.atan(3 / 7) * 180 / Math.PI) < 1e-8);
});
