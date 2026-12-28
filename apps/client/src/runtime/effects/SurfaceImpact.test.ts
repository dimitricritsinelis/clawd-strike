import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Scene, Vector3 } from "three";
import { buildProps } from "../map/props/buildProps";
import { parseAnchorsSpec, parseBlockoutSpec } from "../map/spec/parseMapSpec";
import { BulletHoleManager } from "./BulletHoleManager";
import { ImpactParticle } from "./ImpactParticle";

test("both installed pools splash, the rim chips, bronze sparks and a blocker stops the shot", () => {
  const raw = JSON.parse(readFileSync(new URL("../../../public/maps/bazaar-map/map_spec.json", import.meta.url), "utf8"));
  const blockout = parseBlockoutSpec(raw);
  blockout.dressingPlacements = (blockout.dressingPlacements ?? []).filter(p => p.runtime.id === "bazaar_fountain_octagonal");
  const { root } = buildProps({
    mapId: blockout.mapId, blockout, anchors: parseAnchorsSpec(raw), seedOverride: 1, propModels: null,
  });
  const scene = new Scene();
  const sounds: string[] = [];
  const reducedMotion = { matches: false };
  const holes = new BulletHoleManager(scene, 42, {
    getSurfaceRoots: () => [root], reducedMotion, onImpact: surface => sounds.push(surface),
  });
  const particles = holes.getImpactParticles();
  const shoot = (x: number, y: number, z: number, blocked = false) => {
    const origin = new Vector3(26.8, 1.62, z);
    const direction = new Vector3(x, y, z).sub(origin).normalize();
    const blocker = { distance: 1, point: origin.clone().addScaledVector(direction, 1), normal: { x: 1, y: 0, z: 0 } };
    holes.spawnFromShot(origin, direction, blocked ? blocker : null, 100);
  };
  for (const [x, y, z] of [[25.46, .342, 43.74], [24.9, .99, 43.6]] as const) {
    shoot(x, y, z);
    assert.equal(sounds.at(-1), "water", JSON.stringify(holes.getLastDecalInfo()));
    assert.equal(holes.getDecalCount(), 0);
    const droplets = particles.getActiveParticles("chip");
    assert.ok(droplets.length >= 6);
    assert.ok(droplets.every(p => Math.abs(p.y - y) < .001 && p.vy > 0));
    holes.update(.01);
    const before = droplets[0]!.y;
    holes.update(0);
    assert.equal(droplets[0]!.y, before);
    holes.update(.05);
    assert.ok(droplets[0]!.y > before);
    holes.clear();
  }
  shoot(25.46, .342, 43.74, true);
  assert.equal(sounds.at(-1), "default");
  assert.equal(holes.getDecalCount(), 0);
  shoot(25.84, .422, 43.74);
  assert.equal(sounds.at(-1), "default");
  assert.equal(holes.getDecalCount(), 1);
  shoot(25.18, .76, 43.5);
  assert.equal(holes.getLastDecalInfo().surface, "metal");
  assert.equal(sounds.at(-1), "brass", JSON.stringify(holes.getLastDecalInfo()));
  assert.ok(particles.getActiveParticles("chip").some(p => p.r > 1 && p.trailS > .02));
  holes.clear();
  reducedMotion.matches = true;
  shoot(25.46, .342, 43.74);
  assert.equal(sounds.at(-1), "water");
  assert.equal(particles.getInstanceCount(), 0);
  holes.dispose(scene);
  assert.equal(scene.children.length, 0);
});

test("metal, wood and cloth leave different debris inside the same fixed pool", () => {
  const scene = new Scene();
  const particles = new ImpactParticle(scene);
  const point = { x: 0, y: 1, z: 0 }, normal = { x: 0, y: 0, z: 1 };
  particles.emit(point, normal, "metal");
  assert.equal(particles.getActiveParticles("dust").length, 0);
  assert.ok(particles.getActiveParticles("chip").some(p => p.r > 1 && p.trailS > .02 && p.life < .2));
  particles.clear();
  particles.emit(point, normal, "wood");
  assert.ok(particles.getActiveParticles("chip").some(p => p.trailS > .015 && p.r > p.b));
  particles.clear();
  particles.emit(point, normal, "soft");
  assert.equal(particles.getActiveParticles("chip").length, 0);
  for (let i = 0; i < 100; i++) particles.emit(point, normal, i % 2 ? "water" : "metal");
  assert.equal(scene.children.length, 1);
  assert.ok(particles.getInstanceCount() <= 96);
  particles.update(.01);
  particles.update(.65);
  assert.equal(particles.getInstanceCount(), 0);
});

test("a ripple stays in its own basin, expands while playing and clears with the debris", () => {
  const raw = JSON.parse(readFileSync(new URL("../../../public/maps/bazaar-map/map_spec.json", import.meta.url), "utf8"));
  const blockout = parseBlockoutSpec(raw);
  blockout.dressingPlacements = (blockout.dressingPlacements ?? []).filter(p => p.runtime.id === "bazaar_fountain_octagonal");
  const { root } = buildProps({
    mapId: blockout.mapId, blockout, anchors: parseAnchorsSpec(raw), seedOverride: 1, propModels: null,
  });
  const scene = new Scene();
  const holes = new BulletHoleManager(scene, 1, { getSurfaceRoots: () => [root] });
  const particles = holes.getImpactParticles();
  for (const [x, y, z, radius] of [[25.46, .342, 43.74, 1.197], [24.9, .99, 43.6, .567]] as const) {
    const origin = new Vector3(26.8, 1.62, z);
    holes.spawnFromShot(origin, new Vector3(x, y, z).sub(origin).normalize(), null, 100);
    const ring = particles.getActiveParticles("dust").find(p => p.basin);
    assert.ok(ring?.basin);
    assert.equal(ring.basin.x, 24.5);
    assert.equal(ring.basin.z, 43.5);
    assert.ok(ring.basin.radius <= radius && ring.basin.radius >= radius - .01);
    const jets = particles.getActiveParticles("chip").filter(p => p.trailS > .05);
    assert.ok(jets.length >= 6 && jets.every(p => p.life < .2));
    const initial = ring.scale;
    holes.update(.016);
    holes.update(.14);
    assert.ok(ring.scale > initial * 2 && Math.abs(ring.y - y) < .001);
    const paused = ring.scale;
    holes.update(0);
    assert.equal(ring.scale, paused);
    holes.update(.48);
    assert.equal(particles.getInstanceCount(), 0);
    assert.equal(holes.getDecalCount(), 0);
  }
  holes.dispose(scene);
});

test("stone dust blooms early and throws fragments that contrast in light and shade", () => {
  const particles = new ImpactParticle(new Scene());
  particles.emit({ x: 0, y: 1, z: 0 }, { x: 0, y: 0, z: 1 });
  particles.update(.016);
  particles.update(.08);
  const chips = particles.getActiveParticles("chip");
  assert.ok(chips.every(p => p.scale > .02));
  assert.ok(chips.some(p => p.r < .12) && chips.some(p => p.r > .6));
  assert.ok(particles.getActiveParticles("dust").every(p => p.scale > .3 && p.opacity > .4));
});
