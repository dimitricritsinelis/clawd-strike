import assert from "node:assert/strict";
import test from "node:test";
import { PlayerController, RUN_SPEED_MPS } from "./PlayerController";
import { WorldColliders, type RuntimeColliderAabb } from "./collision/WorldColliders";

const idle = { forward: 0, right: 0, crouchHeld: false, jumpPressed: false };
const right = { ...idle, right: 1 };
const rates = [10, 30, 60, 144, 240];

function spawn(...obstacles: RuntimeColliderAabb[]): PlayerController {
  const player = new PlayerController();
  player.setWorld(new WorldColliders([
    { id: "floor", kind: "floor_slab", min: { x: -20, y: -1, z: -20 }, max: { x: 20, y: 0, z: 20 } },
    ...obstacles,
  ], { x: -20, y: -20, w: 40, h: 40 }));
  player.setSpawn(0, 0, 0);
  return player;
}

test("a run starts immediately and stops within 8 cm at every frame rate", () => {
  for (const fps of rates) {
    const player = spawn();
    for (let i = 0; i < fps; i++) {
      player.step(1 / fps, right, 0);
      if (i === 0) {
        assert.ok(player.getPosition().x > 0);
        assert.ok(player.getVelocity().x > 0 && player.getVelocity().x < RUN_SPEED_MPS);
      }
    }
    const x = player.getPosition().x;
    assert.ok(Math.abs(x - 5.862) < .001, `distance at ${fps} fps: ${x}`);
    assert.equal(player.getVelocity().x, RUN_SPEED_MPS);
    for (let i = 0; i < fps; i++) player.step(1 / fps, idle, 0);
    assert.ok(Math.abs(player.getPosition().x - x - .078) < .001);
    assert.equal(player.getHorizontalSpeedMps(), 0);
  }
});

test("a reversal responds in one 60 Hz frame without a stationary accuracy window", () => {
  const player = spawn();
  player.step(.1, right, 0);
  player.step(.1, right, 0);
  player.step(1 / 120, { ...right, right: -1 }, 0);
  assert.ok(player.getVelocity().x > 0 && player.getVelocity().x < 3);
  assert.equal(player.getHorizontalSpeedMps(), RUN_SPEED_MPS);
  player.step(1 / 120, { ...right, right: -1 }, 0);
  assert.ok(player.getVelocity().x < 0 && player.getVelocity().x > -.25);
  assert.equal(player.getHorizontalSpeedMps(), RUN_SPEED_MPS);
  player.step(.1, { ...right, right: -1 }, 0);
  player.step(.016, idle, 0);
  assert.ok(player.getHorizontalSpeedMps() > 1.5, "braking still incurs movement spread");
  player.step(.034, idle, 0);
  assert.ok(player.getHorizontalSpeedMps() < .16);
});

test("diagonals, analog input, speed buff expiry and crouching respect the active cap", () => {
  const player = spawn();
  player.setSpeedMultiplier(1.2);
  for (let frame = 0; frame < 15; frame++) player.step(1 / 60, { ...right, forward: 1 }, 0);
  const speed = () => Math.hypot(player.getVelocity().x, player.getVelocity().z);
  assert.ok(Math.abs(speed() - 7.2) < 1e-6);
  player.setSpeedMultiplier(1);
  player.step(1 / 60, right, 0);
  assert.ok(speed() <= 6);
  player.step(1 / 60, { ...right, crouchHeld: true }, 0);
  assert.ok(speed() <= 3);
  for (let frame = 0; frame < 15; frame++) player.step(1 / 60, { ...right, right: .25 }, 0);
  assert.equal(speed(), 1.5);
});

test("the eye eases in both directions, pauses cleanly and stays under a low ceiling", () => {
  for (const fps of [40, 80, 120, 240]) {
    const player = spawn();
    for (let frame = 0; frame < fps * .075; frame++) player.step(1 / fps, { ...idle, crouchHeld: true }, 0);
    assert.ok(Math.abs(player.getViewHeight() - 1.5) < 1e-6);
    const mid = player.getViewHeight();
    player.step(0, idle, 0);
    assert.equal(player.getViewHeight(), mid);
    for (let frame = 0; frame < fps * .075; frame++) player.step(1 / fps, idle, 0);
    assert.equal(player.getViewHeight(), 1.7);
  }
  const tunnel = spawn({ id: "overhang", kind: "prop", min: { x: .301, y: 1.45, z: -1 }, max: { x: 1, y: 2, z: 1 } });
  tunnel.step(1 / 60, { ...right, crouchHeld: true }, 0);
  tunnel.step(1 / 60, right, 0);
  assert.ok(tunnel.isCrouched());
  assert.ok(tunnel.getViewHeight() < 1.4);
  tunnel.setSpawn(0, 0, 0);
  assert.equal(tunnel.getViewHeight(), 1.7);
  assert.equal(tunnel.getVelocity().x, 0);
});

test("a jump reports its impact once even when a buffered jump leaves again in the landing frame", () => {
  for (const fps of rates) {
    const player = spawn();
    const impacts: number[] = [];
    for (let i = 0; i < fps * 1.5; i++) {
      player.step(1 / fps, { ...idle, jumpPressed: i === 0 || i === Math.round(.6 * fps) }, 0);
      const impact = player.getLandingSpeedMps();
      if (impact > 0) impacts.push(impact);
    }
    assert.equal(impacts.length, 2);
    assert.ok(impacts.every((impact) => impact > 6 && impact < 6.6));
    assert.equal(player.getGrounded(), true);
  }
});

test("a narrow doorway admits the full player, a thin prop blocks it and reversing clears the corner", () => {
  for (const fps of rates) {
    const player = spawn(
      { id: "left", kind: "wall", min: { x: .5, y: 0, z: -4 }, max: { x: .8, y: 3, z: -.31 } },
      { id: "right", kind: "wall", min: { x: .5, y: 0, z: .31 }, max: { x: .8, y: 3, z: 4 } },
      { id: "curb", kind: "prop", min: { x: 1.8, y: 0, z: -.5 }, max: { x: 1.83, y: .1, z: .5 } },
    );
    for (let i = 0; i < fps; i++) player.step(1 / fps, right, 0);
    assert.ok(Math.abs(player.getPosition().x - 1.5) < .001);
    assert.equal(player.getVelocity().x, 0);
    assert.equal(player.getMovementBlocked(), true);
    for (let i = 0; i < fps / 2; i++) player.step(1 / fps, { ...right, forward: 1 }, 0);
    assert.ok(player.getPosition().x > 2.5 && player.getPosition().z < -1.9, "slides around the prop");
    for (let i = 0; i < fps; i++) player.step(1 / fps, { ...right, right: -1 }, 0);
    assert.ok(Math.abs(player.getPosition().x - 1.1) < .001, "door jamb stops the return");
    player.step(1 / fps, right, 0);
    assert.ok(player.getPosition().x > 1.1001, "can reverse off the jamb immediately");
    assert.equal(player.getMovementBlocked(), false);
  }
});
