import { expect, test } from "@playwright/test";

test("surface impacts clear the reticle, retain contrast at range and batch a full spray", async ({ page }) => {
  await page.route("**/impact-test", route => route.fulfill({ contentType: "text/html", body: "<body></body>" }));
  await page.goto("/impact-test");
  const result = await page.evaluate(async () => {
    const three = "/node_modules/.vite/deps/three.js";
    const effects = "/src/runtime/effects/BulletHoleManager.ts";
    const { Scene, AmbientLight, Mesh, MeshBasicMaterial, PlaneGeometry, PerspectiveCamera, WebGLRenderer } =
      await import(three) as typeof import("three");
    const { BulletHoleManager, MAX_DECALS } = await import(effects) as typeof import("../src/runtime/effects/BulletHoleManager");
    const scene = new Scene();
    const renderer = new WebGLRenderer({ antialias: false });
    renderer.setSize(1600, 900);
    const camera = new PerspectiveCamera(75, 16 / 9, .1, 100);
    const wall = new Mesh(new PlaneGeometry(6, 6), new MeshBasicMaterial({ name: "sandstone", color: 0x927558 }));
    scene.add(wall, new AmbientLight(0xffffff, Math.PI));
    const holes = new BulletHoleManager(scene, 7, { getSurfaceRoots: () => [wall] });
    const mark = scene.getObjectByName("bullet-hole-decals")!;
    // Wait for the actual worker textures so a blank placeholder cannot pass.
    const deadline = performance.now() + 10000;
    while (!mark.visible && performance.now() < deadline) await new Promise(requestAnimationFrame);
    const gl = renderer.getContext();
    const pixels = new Uint8Array(96 * 96 * 4);
    function draw(distance: number) {
      camera.position.z = distance;
      renderer.render(scene, camera);
      gl.readPixels(752, 402, 96, 96, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      return renderer.info.render.calls;
    }
    const baseline = draw(10);
    const clear = pixels.slice();
    function contrast(outside: number) {
      let count = 0;
      for (let i = 0; i < pixels.length; i += 4) {
        const x = (i / 4) % 96 - 47.5, y = Math.floor(i / 384) - 47.5;
        if (Math.hypot(x, y) >= outside && Math.abs(pixels[i]! - clear[i]!) > 30) count++;
      }
      return count;
    }
    const shoot = () => holes.spawnFromShot(camera.position, { x: 0, y: 0, z: -1 }, null, 100);
    shoot();
    holes.update(0);
    holes.update(.14);
    const impactCalls = draw(10) - baseline;
    const plume = contrast(12);
    holes.update(1);
    const markCalls = draw(10) - baseline;
    const ten = contrast(0);
    draw(20);
    const twenty = contrast(0);
    for (let i = 0; i < MAX_DECALS; i++) shoot();
    const sprayCalls = draw(20) - baseline;
    holes.clear();
    draw(10);
    const cleared = contrast(0);
    holes.dispose(scene);
    wall.geometry.dispose();
    wall.material.dispose();
    renderer.dispose();
    return { plume, ten, twenty, impactCalls, markCalls, sprayCalls, cleared };
  });
  expect(result.plume, JSON.stringify(result)).toBeGreaterThan(8);
  expect(result.ten).toBeGreaterThanOrEqual(4);
  expect(result.twenty).toBeGreaterThanOrEqual(1);
  expect(result).toMatchObject({ impactCalls: 2, markCalls: 1, sprayCalls: 2, cleared: 0 });
});
