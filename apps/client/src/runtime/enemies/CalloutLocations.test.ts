import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PerspectiveCamera, Vector3 } from "three";
import { parseBlockoutSpec } from "../map/spec/parseMapSpec";
import { canSearchStalls, contactLandmark } from "./CalloutLocations";

const map = parseBlockoutSpec(JSON.parse(readFileSync(
  new URL("../../../public/maps/bazaar-map/map_spec.json", import.meta.url), "utf8",
)));
const souk = { x: 47, z: 40 };

test("landmark calls use the placed fountain and the gate approaches, not whole courtyards", () => {
  const call = (x: number, z: number) => contactLandmark(map, souk, { x, z });
  assert.equal(call(26.5, 42), "fountain");
  assert.equal(call(32, 39), null);
  assert.equal(call(27, 77), "gate");
  assert.equal(call(27, 79), "gate");
  assert.equal(call(27, 67), null);
  assert.equal(call(20.5, 75), null, "tea landing beside the gate");
  assert.equal(call(-1, 24), "gate");
  assert.equal(call(55, 24), "gate");
  assert.equal(contactLandmark({ ...map, dressingPlacements: [] }, souk, { x: 26.5, z: 42 }), null);
});

test("only the left entrance seen from within the souk earns the directional call", () => {
  const opening = { x: 54, z: 35.5 };
  const camera = new PerspectiveCamera();
  camera.position.set(souk.x, 1.6, souk.z);
  camera.lookAt(opening.x, 1.6, souk.z);
  camera.updateMatrixWorld();
  assert.ok(new Vector3(opening.x, 1.6, opening.z).project(camera).x < 0);
  assert.equal(contactLandmark(map, souk, opening), "leftArch");
  assert.equal(contactLandmark(map, { x: 47, z: 33 }, opening), null);
  assert.equal(contactLandmark(map, { x: 61, z: 35.5 }, opening), null);
  assert.equal(contactLandmark(map, souk, { x: 52.5, z: 40 }), null);
  assert.equal(contactLandmark(map, souk, { x: 58.5, z: 35.5 }), null);
  assert.equal(contactLandmark(null, souk, opening), null);
});

test("stall searches require a merchant area at the speaker's position", () => {
  assert.ok(canSearchStalls(map, souk));
  assert.ok(canSearchStalls(map, { x: 27, z: 23 }));
  assert.ok(canSearchStalls(map, { x: 30, z: 54 }));
  assert.ok(!canSearchStalls(map, { x: 27, z: 7 }));
  assert.ok(!canSearchStalls(null, souk));
});
