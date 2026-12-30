import { expect, test } from "@playwright/test";
import { gotoAgentRuntime } from "../scripts/lib/runtimePlaywright.mjs";

test("Bazaar markers, public observations and AK rounds agree at cover", async ({ page }, info) => {
  await gotoAgentRuntime(page, {
    baseUrl: info.project.use.baseURL as string, agentName: "ArchProbe",
    extraSearchParams: { floorRes: "1k", god: 1, debug: 1, seed: 71 },
  });
  const cases = await page.evaluate(async () => {
    const managerUrl = "/src/runtime/enemies/EnemyManager.ts";
    const fireUrl = "/src/runtime/weapons/Ak47FireController.ts";
    const { EnemyManager } = await import(managerUrl);
    const { Ak47FireController } = await import(fireUrl);
    // Borrow the installed scene once. Keep the controlled positions and
    // identities private to this test, with no debug additions to the game.
    let manager: any, camera: any;
    const original = EnemyManager.prototype.getVisibleTargets;
    EnemyManager.prototype.getVisibleTargets = function (view: any) {
      manager = this;
      camera = view;
      return original.call(this, view);
    };
    const observe = () => JSON.parse(window.agent_observe!());
    try { observe(); } finally { EnemyManager.prototype.getVisibleTargets = original; }
    // The public clock wakes on observation. Keep these poses fixed while
    // comparing the same shot across the label, mesh and combat checks.
    manager.update = () => {};
    const { controllers, visuals, worldCollidersRef: world } = manager;
    visuals[0].nameSprite.rename("Marshall");
    visuals[1].nameSprite.rename("Cardinal");
    for (const enemy of controllers) enemy.applyDamage(999);
    for (const visual of visuals) visual.setRenderVisible(false);

    function place(slot: number, x: number, z: number) {
      const visual = visuals[slot];
      controllers[slot].reset(x, z, 1);
      visual.setRenderVisible(true);
      visual.reset();
      visual.update(x, 0, z, Math.atan2(x - camera.position.x, z - camera.position.z), true, 1 / 60);
      if (!visual.root.getObjectByName("Raider_High")) throw new Error("Expected the installed Raider");
    }

    function readMarker({ nameSprite: label }: any) {
      const image = label.material.map.image;
      const ctx = image.getContext("2d");
      const pixel = (x: number, y: number) => [...ctx.getImageData(x, y, 1, 1).data];
      return {
        visible: label.visible, named: label.nameVisible, opacity: label.material.opacity,
        centre: pixel(image.width / 2, image.height - 28),
        edge: pixel(image.width / 2, image.height - 35),
      };
    }

    // Seed a stationary first shot. The weapon clips the ray against the
    // installed map before the ordinary combat handler applies damage.
    function shoot(forward: any) {
      let hit = "no shot";
      new Ak47FireController({ seed: 1 }).update({
        world, origin: camera.position, forward, grounded: true, speedMps: 0, fireHeld: true, deltaSeconds: 1 / 60,
      }, (shot: any) => {
        const result = manager.resolvePlayerShot(camera, shot.direction, shot, { oneTap: false, explosive: false, lightning: false });
        hit = result.directHit ? (result.hits[0].isHeadshot ? "head" : "body") : shot.colliderId;
      });
      return hit;
    }

    function check(x: number, z: number, radio = false) {
      place(0, x, z);
      manager.assaultCall = radio ? { caller: controllers[0], endS: manager.getWaveElapsedS() + 1, zoneId: "FOUNTAIN_COURT" } : null;
      // The ranked pilot observes before the next draw.
      if (manager.agentSeed !== null) manager.getVisibleTargets(camera, true);
      manager.layoutNameplates(camera, innerHeight);
      const label = readMarker(visuals[0]);
      const other = readMarker(visuals[1]);
      manager.layoutNameplates(camera, innerHeight, () => true);
      const marker = readMarker(visuals[0]);
      const { perception: { visibleTargets }, assault } = observe();
      const cue = visibleTargets[0];
      const aim = camera.clone();
      aim.rotation.y -= (cue?.yawOffsetDeg ?? 0) * Math.PI / 180;
      aim.rotation.x += (cue?.pitchOffsetDeg ?? 0) * Math.PI / 180;
      const direction = cue ? aim.getWorldDirection(camera.position.clone())
        : camera.position.clone().set(x, 1.08, z).sub(camera.position).normalize();
      return { label, other, marker, visibleTargets, remaining: assault.callRemainingS, hit: shoot(direction) };
    }

    // Fountain Court's west passage spans x=15..20, z=36..41.
    window.__debug_set_player_pose!({ x: 24, y: 0, z: 38.5, yawDeg: 90, pitchDeg: 0 });
    const west = check(12, 38.5);
    const hidden = check(12, 33, true);
    const radio = check(12, 38.5, true);
    window.__debug_set_player_pose!({ x: 12, y: 0, z: 38.5, yawDeg: -90, pitchDeg: 0 });
    const east = check(24, 38.5);
    const behind = check(24, 44, true);
    // Indigo Return's 1.4 m cover blocks the chest, leaving the head.
    window.__debug_set_player_pose!({ x: 71, y: 0, z: 39, yawDeg: 0, pitchDeg: 0 });
    place(0, 71, 33);
    const chest = shoot(camera.position.clone().set(71, 1.08, 33).sub(camera.position).normalize());
    const head = check(71, 33);
    window.__debug_set_player_pose!({ x: 24, y: 0, z: 38.5, yawDeg: 90, pitchDeg: 0 });
    place(1, 14, 35.25);
    const overlap = check(12, 35.6);
    controllers[1].applyDamage(999);
    visuals[1].setRenderVisible(false);
    manager.setAgentSeed(71);
    const rankedRadio = check(12, 38.5, true);
    const rankedHidden = check(12, 33, true);
    return { west, hidden, radio, east, behind, chest, head, overlap, rankedRadio, rankedHidden };
  });
  const red = [255, 66, 55, 255], gold = [255, 220, 74, 255];
  for (const entry of [cases.west, cases.east, cases.radio, cases.overlap, cases.head]) {
    expect(entry.label).toMatchObject({ visible: true, named: true, opacity: 1, centre: entry === cases.radio ? gold : red });
    expect(entry.marker).toMatchObject({ visible: true, named: false, opacity: 1, centre: entry.label.centre });
    expect(entry.visibleTargets).toHaveLength(1);
    expect(entry.hit).toBe(entry === cases.head ? "head" : "body");
  }
  expect(cases.chest).toBe("COVER_INDIGO_RETURN");
  expect(cases.radio.visibleTargets[0].callingBackup).toBe(true);
  expect(cases.rankedRadio.visibleTargets[0].callingBackup).toBe(true);
  expect(cases.rankedRadio.label).toMatchObject({ visible: true, named: true, opacity: 1, centre: gold });
  expect(cases.rankedRadio.marker).toMatchObject({ visible: true, named: false, centre: gold });
  expect(cases.rankedHidden.visibleTargets).toEqual([]);
  expect(cases.rankedHidden.label.visible).toBe(false);
  expect(cases.rankedHidden.marker.visible).toBe(false);
  // Unranked play retains the installed 45% covered-plate opacity.
  for (const entry of [cases.hidden, cases.behind]) {
    expect(entry.label).toMatchObject({ visible: true, named: true, opacity: .45, edge: [255, 147, 132, 255] });
    expect(entry.label.centre[3]).toBe(0);
    expect(entry.marker.centre[3]).toBe(0);
    expect(entry.visibleTargets).toEqual([]);
    expect(entry.hit).toMatch(/^wall-/);
    expect(entry.remaining).toBeGreaterThan(0);
  }
  expect(cases.overlap.other).toMatchObject({ visible: true, named: false, opacity: .45 });
  expect(cases.overlap.other.centre[3]).toBe(0);
});
