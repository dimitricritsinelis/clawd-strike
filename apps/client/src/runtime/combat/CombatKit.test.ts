import assert from "node:assert/strict";
import test from "node:test";
import { DeterministicRng } from "../utils/Rng";
import { dealKits, describeKit, KitRotation, kitFromId, type CombatKit } from "./CombatKit";

test("a session sees all nine pairings, both trios immediately and no consecutive repeats across decks", () => {
  let previous: CombatKit | undefined;
  const rng = new DeterministicRng(107);
  for (let i = 0; i < 500; i++) {
    const deck = dealKits(previous, () => rng.next());
    assert.equal(new Set(deck.map(k => k.weapon + k.squad)).size, 9);
    assert.equal(new Set(deck.slice(0, 3).map(k => k.weapon)).size, 3);
    assert.equal(new Set(deck.slice(0, 3).map(k => k.squad)).size, 3);
    for (const kit of deck) {
      assert.notEqual(kit.weapon, previous?.weapon);
      assert.notEqual(kit.squad, previous?.squad);
      previous = kit;
    }
  }
});

test("a cancelled preview cannot consume a draw, fixed QA cannot disturb the tab's rotation", t => {
  const memory = new Map<string, string>();
  const original = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
  Object.defineProperty(globalThis, "sessionStorage", {
    configurable: true, value: { getItem: (k: string) => memory.get(k), setItem: (k: string, v: string) => memory.set(k,v) },
  });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, "sessionStorage", original);
    else Reflect.deleteProperty(globalThis, "sessionStorage");
  });
  const first = new KitRotation("human");
  const staged = first.current;
  const retry = new KitRotation("human");
  assert.deepEqual(retry.start(), staged);
  assert.notEqual(retry.current.weapon, staged.weapon);
  const pinned = new KitRotation("human", kitFromId("m4-british"));
  assert.deepEqual(describeKit(pinned.start()), {
    weapon: "m4", squad: "british", rpm: 750, bodyDamage: 22, headDamage: 100, reloadS: 1.55,
  });
  assert.deepEqual(pinned.start(), pinned.current);
  new KitRotation("agent").start();
  assert.deepEqual(new KitRotation("human").current, retry.current);
  assert.equal(kitFromId("constructor"), undefined);
});

test("write-blocked storage keeps the next assignment through a failed warmup and a remount", t => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
  Object.defineProperty(globalThis, "sessionStorage", {
    configurable: true, value: { getItem: () => null, setItem: () => { throw new Error("Storage blocked"); } },
  });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, "sessionStorage", original);
    else Reflect.deleteProperty(globalThis, "sessionStorage");
  });
  const ignored = new KitRotation("agent").current;
  const replay = new KitRotation("agent");
  assert.deepEqual(replay.start(), ignored);
  assert.deepEqual(new KitRotation("agent").current, replay.current);
  assert.notEqual(replay.current.weapon, ignored.weapon);
});
