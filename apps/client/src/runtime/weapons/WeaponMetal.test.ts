import assert from "node:assert/strict";
import test from "node:test";
import { BoxGeometry, Raycaster, Vector3 } from "three";
import { makePrimary, makeSlateHardware } from "./KitModels";
import { makeMetalGrain, receiverRelief } from "./WeaponMetal";

test("the near vent openings and compact slide channel have clearance below their rims", () => {
  for (const id of ["m4", "smg"] as const) {
    const model = makePrimary(id);
    const mesh = model.receiver;
    const ray = new Raycaster();
    const depth = (x: number, y: number, z: number, tilt: number) => {
      const outward = new Vector3(0, Math.sin(tilt), -Math.cos(tilt));
      const start = new Vector3(x, y, z).addScaledVector(outward, 60).multiplyScalar(.001);
      ray.set(start, outward.negate());
      const hit = ray.intersectObject(mesh, false)[0];
      assert.ok(hit, "the handguard needs a solid interior");
      return hit.distance * 1000 - 60;
    };
    const compact = id === "smg";
    const [y, z, tilt] = compact ? [87, -13.6, .83] as const : [94.5, -13.5, Math.PI / 4] as const;
    const pitch = compact ? 19 : 22;
    for (let i = 0; i < (compact ? 5 : 9); i++) {
      const x = (compact ? -19 : 62.5) + i * pitch;
      const web = depth(x + (i === 0 ? .46 : -.46) * pitch, y, z, tilt);
      assert.ok(Math.abs(web) < .05, "the web must meet the outer surface");
      assert.ok(depth(x, y, z, tilt) - web > 3, `${id} vent ${i} is obstructed`);
    }
    if (compact) {
      for (const x of [-161, -73]) {
        assert.ok(depth(x, 81, -22.9, 0) - depth(x, 87, -22.9, 0) > 1.8);
      }
    }
    assert.equal(mesh.geometry.groups.length, 0, "one draw for fixed hardware");
    model.dispose();
  }
});

test("milled hardware keeps a stable fine grain separate from the wear and uneven oxide", () => {
  const texture = makeMetalGrain();
  const pixels = texture.image.data;
  assert.ok(pixels instanceof Uint8Array);
  assert.deepEqual(pixels, makeMetalGrain().image.data);
  let marks = 0, grit = 0, broad = 0;
  for (let i = 4; i < pixels.length; i += 4) {
    if (pixels[i + 3]! > 0) marks++;
    grit += Math.abs(pixels[i]! - pixels[i - 4]!);
    broad += Math.abs(pixels[i + 2]! - pixels[i - 2]!);
  }
  assert.ok(marks > 100 && marks < pixels.length * .01, "keep isolated handling marks");
  assert.ok(grit > 12 * broad && broad > 0, "resolve both fine and broad variation");
  assert.ok(texture.generateMipmaps);
});

test("receiver contact bake finds occluded seats, exposed edges and clean flats", () => {
  for (const id of ["m4", "smg"] as const) {
    const model = makePrimary(id);
    const geometry = model.receiver.geometry;
    const profile = geometry.getAttribute("surfaceProfile");
    assert.equal(profile.count, geometry.getAttribute("position").count);
    assert.equal(profile.itemSize, 4);
    assert.ok(profile.normalized && profile.array instanceof Uint8Array);
    assert.ok(!geometry.hasAttribute("uv"), "local projection needs no UV stream");
    const relief = receiverRelief([geometry], id);
    const pixels = relief.image.data;
    assert.ok(pixels instanceof Uint8Array);
    let seats = 0, edges = 0, flats = 0, rubbed = 0;
    for (let i = 0; i < pixels.length; i += 4) {
      if (pixels[i]! < 45) continue;
      if (pixels[i + 1]! > 75) seats++;
      if (pixels[i + 2]! > 90) edges++;
      if (pixels[i + 3]! > 100) rubbed++;
      if (pixels[i + 1]! < 10 && pixels[i + 2]! === 0) flats++;
    }
    assert.ok(seats > 1000 && edges > 1000 && flats > 10000, id);
    assert.ok(rubbed > 1500 && rubbed < flats, "polish stays local to bearing surfaces");
    let triangles = 0;
    for (const part of [model.receiver, model.mag, model.bolt, model.trigger, model.topRound, model.release]) {
      if (part) triangles += part.geometry.index!.count / 3;
    }
    assert.ok(triangles <= (id === "m4" ? 41028 : 30000), id + " moving and rigid hardware");
    model.dispose();
    relief.dispose();
  }
  const hardware = makeSlateHardware();
  const geometry = hardware.geometry;
  assert.ok(geometry.getAttribute("surfaceProfile").count > 0);
  assert.ok(geometry.index!.count / 3 <= 6044, "AK fastener and sight budget");
  assert.equal(geometry.groups.length, 0, "keep the fasteners in one draw");
  hardware.geometry.dispose();
  hardware.material.dispose();
});

test("a high ridge at the handguard cannot cast a contact shadow across the stock", () => {
  // Put two flat plates at opposite boundaries of the half-mm projection.
  const stock = new BoxGeometry(.02, .04, .01).translate(-.23, .08, -.01);
  const grip = new BoxGeometry(.02, .04, .03).translate(.262, .08, -.025);
  const map = receiverRelief([stock, grip]);
  const pixels = map.image.data;
  assert.ok(pixels instanceof Uint8Array);
  for (let x = 0; x < 12; x++) {
    const k = (160 * map.image.width + x) * 4;
    assert.ok(pixels[k]! > 55);
    assert.equal(pixels[k + 1], 0);
  }
  map.dispose();
  stock.dispose();
  grip.dispose();
});
