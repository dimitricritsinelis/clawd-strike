import assert from "node:assert/strict";
import test from "node:test";
import { EnemyController, resolveEnemyTierProfile, type EnemyDirective } from "./EnemyController";
import { WorldColliders, type RuntimeColliderAabb } from "../sim/collision/WorldColliders";
import { DESKTOP_HUMAN_GAMEPLAY_TUNING } from "../tuning/gameplayTuning";
import { RaiderFormation } from "./RaiderFormation";

const spacing = DESKTOP_HUMAN_GAMEPLAY_TUNING.enemy.movement.formationSpacingM;
const wall = (x: number, end = 40): RuntimeColliderAabb => ({
  id: "side", kind: "wall", min: { x, y: 0, z: -40 }, max: { x: x + .2, y: 3, z: end },
});
function scene(...walls: RuntimeColliderAabb[]) {
  return new WorldColliders([
    { id: "floor", kind: "floor_slab", min: { x: -40, y: -1, z: -40 }, max: { x: 40, y: 0, z: 40 } },
    ...walls,
  ], { x: -40, y: -40, w: 80, h: 80 });
}

function runner(id: number, x: number, z: number, targetZ = 30) {
  const directive: EnemyDirective = {
    role: "rifler", state: "ROTATE", tier: 0, tierProfile: resolveEnemyTierProfile(0),
    assignedNodeId: null, targetNodeId: null, movePoint: { x: 0, z: targetZ }, holdPoint: null,
    focusPoint: null, peekOffsetM: 0, allowFire: false, aggressive: false,
    hasDirectSight: false, directiveAgeS: 0, debugReason: "formation test",
  };
  return { controller: new EnemyController("runner" + id, "runner", x, z, id), directive };
}

function march(orders: ReturnType<typeof runner>[], world = scene(), hz = 60) {
  const plan = new RaiderFormation();
  const bodies = orders.map(o => o.controller.getAabb());
  const dt = 1 / hz;
  return (seconds: number) => {
    for (let frame = 0; frame < Math.round(seconds * hz); frame++) {
      plan.plan(orders, world, dt, spacing);
      for (const { controller, directive } of orders) {
        const before = { ...controller.getPosition() };
        controller.step(dt, directive, [], world, bodies, () => {}, undefined, plan.get(controller.id));
        const p = controller.getPosition();
        assert.ok(Math.hypot(p.x - before.x, p.z - before.z) <= 3.15 * dt + 1e-6, "never teleport or sprint to a slot");
        for (const other of orders) {
          if (controller === other.controller) continue;
          const q = other.controller.getPosition();
          assert.ok(Math.hypot(q.x - p.x, q.z - p.z) >= .6 - 1e-6);
        }
      }
    }
    return orders.map(o => ({ ...o.controller.getPosition() }));
  };
}

for (const hz of [30, 60, 120]) {
  test(`nearby runners ease into pairs, wedges and diamonds at ${hz}Hz`, () => {
    for (const count of [2, 3, 4]) {
      const group = Array.from({ length: count }, (_, i) => runner(i, 0, -.75 * i));
      const advance = march(group, scene(), hz);
      const start = advance(.1);
      assert.ok(Math.abs(start[1]!.x) < .06, "formation pulls gradually");
      const positions = advance(2.4);
      const [lead, wing, opposite, rear] = positions;
      assert.ok(lead!.z > 7 && lead!.z > wing!.z);
      assert.ok(Math.abs(wing!.x) > .9);
      if (opposite) assert.ok(wing!.x * opposite.x < -.8, "shoulders open to different sides");
      if (rear) {
        assert.ok(Math.abs(rear.x) < .5);
        assert.ok(rear.z < Math.min(wing!.z, opposite!.z));
      }
    }
  });
}

test("a file stays inside the passage then opens into free space", () => {
  const move = march([runner(0, 0, 0), runner(1, 0, -.75), runner(2, 0, -1.5)], scene(wall(-.7, 5), wall(.5, 5)));
  const inside = move(1.5);
  assert.ok(inside.every(p => Math.abs(p.x) <= .2 && p.z < 5));
  assert.ok(inside[0]!.z - inside[1]!.z > 1 && inside[1]!.z - inside[2]!.z > 1);
  const outside = move(3);
  assert.ok(outside.every(p => p.z > 9));
  assert.ok(outside[1]!.x * outside[2]!.x < -.7);
});

test("the same team staggers to the open side of either wall", () => {
  for (const sign of [-1, 1]) {
    const move = march([runner(0, 0, 0), runner(1, 0, -.7), runner(2, 0, -1.4)], scene(wall(sign > 0 ? -.75 : .55)));
    const [lead, wing, trail] = move(3);
    assert.ok(wing!.x * sign > .8);
    assert.ok(Math.abs(trail!.x) < .4 && trail!.z < wing!.z && wing!.z < lead!.z);
  }
});

test("independent destinations, combat orders and solid cover break the link", () => {
  const a = runner(1, -.6, 0), b = runner(2, .6, -.5);
  const plan = new RaiderFormation();
  const open = scene();
  const steer = (world = open) => {
    plan.plan([a,b], world, .1, spacing);
    return plan.get(b.controller.id)!;
  };
  assert.notEqual(steer().z, 0);
  b.directive.hasDirectSight = true;
  assert.equal(steer().z, 0);
  b.directive.hasDirectSight = false;
  assert.equal(steer(scene(wall(-.1))).contacts.length, 0);
  assert.equal(steer(scene(wall(-.1))).x, 0);
  b.directive.movePoint = { x: 30, z: 0 };
  assert.equal(steer().z, 0);
  const [north, east] = march([a,b])(2);
  assert.ok(north!.z > 5 && east!.x > 5);
});

test("opposing runners pass and continue their own routes", () => {
  const [a, b] = march([runner(1, 0, -3), runner(2, 0, 3, -30)])(4);
  assert.ok(a!.z > 5 && b!.z < -5);
});

test("side-by-side runners agree on a lead when approaching the same door", () => {
  const [a, b] = march([runner(1, -.4, 0), runner(2, .4, 0)])(2);
  assert.ok(Math.abs(a!.z - b!.z) > .6);
  assert.ok(a!.x < b!.x && b!.x - a!.x > 1);
});

test("two converging routes stagger at the same entry and both get through", () => {
  for (const hz of [30, 60, 120]) {
    const orders = [runner(1, -1, 0, 4), runner(2, 1, 0, 4)];
    for (const order of orders) order.directive.approachingDoor = true;
    const advance = march(orders, scene(), hz);
    const arrivals: number[] = [];
    for (let tick = 0; tick < 3 * hz; tick++) {
      const positions = advance(1 / hz);
      for (const [i, p] of positions.entries()) {
        const { directive } = orders[i]!;
        if (directive.approachingDoor && Math.hypot(p.x, p.z - 4) < .6) {
          arrivals.push(tick / hz);
          directive.approachingDoor = false;
          directive.movePoint = { x: 0, z: 12 };
        }
      }
    }
    assert.equal(arrivals.length, 2);
    assert.ok(arrivals[1]! - arrivals[0]! > .4, JSON.stringify({ hz, arrivals }));
  }
});

test("a defensive step needs a clear path and solid cover against the threat", () => {
  const { controller } = runner(1, 0, 0);
  const plan = new RaiderFormation();
  const threat = { x: 0, y: 0, z: 8 };
  const shelter: RuntimeColliderAabb = {
    id: "shelter", kind: "wall", min: { x: .5, y: 0, z: 2 }, max: { x: 4, y: 3, z: 2.2 },
  };
  assert.equal(plan.defensiveStep(controller, threat, scene(), false), null);
  const step = plan.defensiveStep(controller, threat, scene(shelter), false);
  assert.ok(step && step.x > 1);
  assert.equal(plan.defensiveStep(controller, threat, scene(shelter, wall(.7)), false), null);
});
