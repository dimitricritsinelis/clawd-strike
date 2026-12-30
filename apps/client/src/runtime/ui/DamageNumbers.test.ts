import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { PerspectiveCamera, Vector3 } from "three";
import { SANS_FONT } from "../../shared/uiFonts";
import {
  DamageNumbers, type DamageNumberHit,
  damageNumberOpacity,
  damageNumberPunchScale,
  damageNumberSize,
} from "./DamageNumbers";

function createFakeElement() {
  return {
    style: {}, setAttribute() {}, append() {}, remove() {},
  } as unknown as HTMLDivElement;
}

function setup(t: TestContext, width = 1600, height = 900, reducedMotion = false) {
  const globalRef = globalThis as unknown as { document?: unknown };
  const previous = globalRef.document;
  globalRef.document = { createElement: createFakeElement };
  t.after(() => { globalRef.document = previous; });
  const numbers = new DamageNumbers(createFakeElement());
  const camera = new PerspectiveCamera(75, width / height, .1, 1000);
  camera.position.y = 1.6;
  const waist = new Vector3(0, .96, -8);
  const body = { enemyId: "one", worldPos: { x: 0, y: 1.6, z: -8 }, waist, damage: 25, isHeadshot: false };
  const head = { ...body, damage: 100, isHeadshot: true };
  const draw = (dt: number) => {
    numbers.update(dt);
    numbers.render(width, height, reducedMotion);
  };
  const spawn = (hit: DamageNumberHit) => numbers.spawn(hit, camera);
  return { camera, numbers, spawn, entries: numbers["entries"], body, head, draw };
}

test("headshots punch harder, settle in 160 ms and stay larger than an equal body hit", () => {
  assert.equal(damageNumberPunchScale(0, false), 1.35);
  assert.equal(damageNumberPunchScale(0, true), 1.55);
  const mid = damageNumberPunchScale(.08, false);
  assert.ok(mid > 1 && mid < 1.175);
  assert.equal(damageNumberPunchScale(.16, true), 1);
  assert.equal(damageNumberPunchScale(.5, false), 1);
  assert.ok(damageNumberSize(13, false) < damageNumberSize(25, false));
  assert.ok(damageNumberSize(25, false) < damageNumberSize(100, false));
  assert.ok(damageNumberSize(100, false) < damageNumberSize(100, true));
  assert.equal(damageNumberSize(400, false), damageNumberSize(100, false));
});

test("full contrast through a burst, then a smooth fade and reuse without stale headshot styling", t => {
  const { numbers, spawn, entries, head, body, draw } = setup(t);
  assert.equal(numbers["root"].style.fontFamily, SANS_FONT);
  numbers.prewarm();
  spawn(head);
  draw(.1);
  const first = entries[0]!;
  assert.equal(first.age, 0);
  assert.equal(first.el.textContent, "100");
  assert.equal(first.el.className, "headshot");
  draw(.7);
  assert.equal(first.el.style.opacity, "1");
  draw(.27);
  assert.ok(Math.abs(Number(first.el.style.opacity) - .5) < .001);
  assert.equal(damageNumberOpacity(1.2), 0);
  draw(.24);
  assert.equal(entries.length, 0);
  spawn(body);
  draw(.016);
  assert.equal(entries[0]!.el, first.el);
  assert.equal(first.el.className, "");
  assert.equal(first.el.textContent, "25");
  assert.equal(first.el.style.opacity, "1");
  numbers.clear();
  assert.equal(entries.length, 0);
});

test("the initial waist projection survives target motion and camera turns", t => {
  const { camera, spawn, entries, body, draw } = setup(t, 1600, 900, true);
  spawn(body);
  body.waist.x += 2;
  draw(.016);
  const first = entries[0]!;
  assert.equal(first.x, 800);
  assert.ok(first.y > 495 && first.y < 498);
  const pose = first.el.style.transform;
  draw(.35);
  spawn(body);
  draw(.016);
  assert.ok(entries[0]!.x > 900);
  camera.rotation.y = Math.PI;
  draw(.1);
  assert.equal(first.el.style.transform, pose);
  assert.equal(first.el.hidden, false);
  spawn(body);
  assert.equal(entries.length, 2, "new hits behind the camera stay hidden");
});

test("a single long-range shot floats in a small arc below the marker through the fade", t => {
  const { spawn, entries, body, draw } = setup(t);
  body.waist.z = -25;
  spawn({ ...body, worldPos: { x: 0, y: 1.6, z: -25 } });
  let lastY = 450;
  for (let i = 0; i < 12; i++) {
    draw(.1);
    assert.ok(Math.abs(entries[0]!.x - 800) <= 7);
    if (i === 6) assert.ok(Math.abs(entries[0]!.x - 800) > 5);
    const { y, halfHeight } = entries[0]!;
    assert.ok(y >= lastY && y - halfHeight >= 462 && y < 500);
    lastY = y;
  }
});

test("automatic fire starts right on the target and stays in a tight group clear of the hit marker", t => {
  const { spawn, entries, body, draw } = setup(t);
  body.waist.y = 1.6;
  for (let i = 0; i < 4; i++) {
    spawn({ ...body, waist: body.waist.clone() });
    draw(.016);
    assert.equal(entries[0]!.x, 800);
    assert.ok(entries[0]!.y >= 462 && entries[0]!.y <= 476);
    for (let frame = 0; frame < 5; frame++) draw(.016);
  }
  assert.equal(entries.length, 4);
  assert.ok(entries.some(e => e.x < 790) && entries.some(e => e.x > 810));
  for (const [i, entry] of entries.entries()) {
    assert.ok(Math.abs(entry.x - 800) < 30);
    assert.ok(entry.y - entry.halfHeight >= 462 && entry.y <= 535);
    for (const other of entries.slice(i + 1)) {
      assert.ok(Math.abs(other.x - entry.x) >= other.halfWidth + entry.halfWidth
        || Math.abs(other.y - entry.y) >= other.halfHeight + entry.halfHeight);
    }
  }
});

test("nearby splash gives the direct hit priority and drifts from its own origin", t => {
  const { spawn, entries, body, draw } = setup(t);
  const neighbor = new Vector3(.4, .96, -8);
  spawn({ ...body, enemyId: "two", worldPos: { x: .4, y: 1.6, z: -8 }, waist: neighbor, damage: 40 });
  spawn(body);
  draw(.016);
  const [direct, splash] = entries;
  assert.equal(direct!.x, 800);
  assert.ok(splash!.x > 800 && splash!.y - splash!.halfHeight > direct!.y + direct!.halfHeight);
  const x = splash!.x;
  neighbor.x = 3;
  draw(.3);
  assert.ok(Math.abs(splash!.x - x) < 7);
  assert.ok(Math.abs(direct!.x - 800) < 7);
});

test("in a desktop burst each impact survives, with emphasis on the latest hit to that actor", t => {
  const { spawn, entries, body, head, draw } = setup(t);
  spawn(body);
  draw(.016);
  const first = entries[0]!;
  draw(.09);
  spawn({ ...body, enemyId: "other" });
  spawn({ ...body, damage: 22 });
  draw(0);
  assert.equal(first.el.style.opacity, "1", "no abrupt dimming on contact");
  draw(.016);
  assert.ok(Math.abs(Number(first.el.style.opacity) - .948) < .001);
  draw(.154);
  const [current, other, older] = entries;
  assert.equal(older, first);
  assert.equal(older.el.textContent, "25");
  assert.equal(current!.el.textContent, "22");
  assert.ok(older.halfHeight < current!.halfHeight);
  assert.ok(Number(older.el.style.opacity) > .4 && Number(older.el.style.opacity) < .6);
  assert.equal(other!.el.style.opacity, "1");
  assert.equal(current!.el.style.opacity, "1");
  spawn(head);
  draw(.016);
  draw(.18);
  assert.equal(entries[0]!.el.className, "headshot");
  assert.equal(entries[0]!.el.style.opacity, "1");
  assert.equal(entries.length, 4);
  draw(1.25);
  assert.equal(entries.length, 0);
  spawn(body);
  draw(.016);
  assert.equal(entries[0]!.el.style.opacity, "1");
});

test("a landscape headshot floats independently when the body falls away", t => {
  const { spawn, entries, head, draw } = setup(t, 844, 390);
  spawn(head);
  draw(.016);
  const initial = entries[0]!;
  const { x, y } = initial;
  assert.ok(y - initial.halfHeight >= 215);
  for (let i = 0; i < 11; i++) {
    head.waist.x += .4;
    head.waist.y -= .08;
    draw(.1);
    assert.ok(Math.abs(initial.x - x) <= 4);
    assert.ok(initial.y > y && initial.y < y + 16);
  }
  draw(.11);
  assert.equal(entries.length, 0);
});

test("a point-blank hit stays visible at the bottom when only the upper body is in view", t => {
  const { spawn, entries, head, draw } = setup(t);
  head.waist.z = -.7;
  spawn({ ...head, worldPos: { x: 0, y: 1.6, z: -.6 } });
  draw(.016);
  assert.equal(entries[0]!.el.hidden, false);
  assert.ok(entries[0]!.y > 860 && entries[0]!.y + entries[0]!.halfHeight < 900);
});

test("only visible numbers reserve nameplate space and release it as they fade", t => {
  const { numbers, camera, spawn, entries, body, draw } = setup(t, 1440, 900, true);
  spawn(body);
  draw(.016);
  const { x, y } = entries[0]!;
  assert.ok(numbers.overlaps(x, y, 30, 8));
  assert.ok(!numbers.overlaps(x, y - 32, 30, 8));
  camera.rotation.y = Math.PI;
  draw(.1);
  assert.ok(numbers.overlaps(x, y, 30, 8));
  camera.rotation.y = 0;
  draw(1);
  assert.ok(!numbers.overlaps(x, y, 30, 8));
});

test("reduced motion keeps distinct values without punch or drift", t => {
  const { spawn, entries, body, head, draw } = setup(t, 1440, 900, true);
  spawn(body);
  spawn(head);
  draw(.016);
  const poses = entries.map(e => e.el.style.transform);
  assert.equal(poses.length, 2);
  assert.notEqual(poses[0], poses[1]);
  draw(.6);
  assert.deepEqual(entries.map(e => e.el.style.transform), poses);
});

test("Bloodlust tallies rapid body hits per enemy and keeps headshots independent", t => {
  const { spawn, entries, body, head, draw } = setup(t);
  for (let i = 0; i < 4; i++) {
    spawn({ ...body, rapidFire: true });
    draw(.05);
    draw(.05);
    assert.equal(entries.length, 1);
    assert.equal(entries[0]!.el.textContent, String((i + 1) * 25));
  }
  spawn({ ...body, enemyId: "next", rapidFire: true });
  spawn({ ...head, rapidFire: true });
  draw(.016);
  assert.deepEqual(entries.map(e => [e.el.textContent, e.headshot]), [["100", true], ["25", false], ["100", false]]);
  draw(.2);
  spawn({ ...body, enemyId: "next", rapidFire: true });
  assert.equal(entries.length, 4);
});

test("One Tap keeps a centered first hit, spreading pierced targets across short rows", t => {
  const { spawn, entries, head, draw } = setup(t);
  for (let i = 3; i >= 0; i--) spawn({ ...head, enemyId: String(i), pierceIndex: i, isHeadshot: i === 0 });
  draw(.016);
  const [first, left, right, final] = entries;
  assert.equal(first!.x, 800);
  assert.ok(left!.x + left!.halfWidth < first!.x - first!.halfWidth);
  assert.ok(right!.x - right!.halfWidth > first!.x + first!.halfWidth);
  assert.ok(final!.y - final!.halfHeight > first!.y + first!.halfHeight);
});
