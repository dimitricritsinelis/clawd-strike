import { expect, test } from "@playwright/test";

test("the selected rig survives cancellation and swaps without stale geometry or sockets", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
  await page.route("**/kit-viewmodel", route => route.fulfill({ contentType: "text/html", body: "<body></body>" }));
  await page.goto("/kit-viewmodel");
  const result = await page.evaluate(async () => {
    const base = "/src/runtime/";
    const { createAk47ViewModel } = await import(base + "weapons/Ak47AnimatedViewModel.ts") as
      typeof import("../src/runtime/weapons/Ak47AnimatedViewModel");
    const { WEAPONS } = await import(base + "combat/CombatKit.ts") as typeof import("../src/runtime/combat/CombatKit");
    const three = "/node_modules/.vite/deps/three.js";
    const { WebGLRenderer } = await import(three) as typeof import("three");
    const renderer = new WebGLRenderer();
    renderer.setSize(480, 270);
    const vm = createAk47ViewModel();
    vm.setWeapon("m4");
    vm.setAspect(16 / 9);
    await vm.load();
    const camera = vm.viewModelCamera.clone(false);
    const scene = vm.viewModelScene;
    const draw = (dt = 0) => {
      vm.updateFromMainCamera(camera, dt);
      renderer.render(scene, vm.viewModelCamera);
    };
    let retired = 0;
    const magazineVisibility: boolean[][] = [];
    const sample = (id: keyof typeof WEAPONS) => {
      vm.setWeapon(id);
      draw();
      const { release, latch, end } = WEAPONS[id].reload;
      if (id === "ak47") {
        const record = () => {
          draw();
          magazineVisibility.push(["Magazine", "MagazineSpare"].map(name => scene.getObjectByName(name)!.visible));
        };
        record();
        vm.setAmmoState!({ mag: 20, reserve: 120, reloading: true, reloadT01: .5 });
        record();
        vm.reset!();
        record();
      }
      const wrist = scene.getObjectByName("SupportHand")!;
      const rig = scene.getObjectByName("AK47_Rig")!;
      const pose = () => rig.matrixWorld.clone().invert().multiply(wrist.matrixWorld);
      const initial = pose();
      const original = scene.getObjectByName("AK47_Rig_Surfaces")!.visible;
      const sockets = scene.getObjectByName("MuzzleSocket")!.position.toArray();
      const names = ["M4A1", "Compact 9 mm", "Box magazine"].filter(name => scene.getObjectByName(name));
      const mag = scene.getObjectByName("Box magazine");
      if (mag && "geometry" in mag) {
        (mag as import("three").Mesh).geometry.addEventListener("dispose", () => retired++);
      }
      const stop = (seconds: number) => {
        vm.setAmmoState!({ mag: 20, reserve: 120, reloading: true, reloadT01: seconds / end });
        draw();
        vm.setAmmoState!({ mag: 20, reserve: 120, reloading: false, reloadT01: 0 });
        for (let i = 0; i < 90; i++) vm.updateFromMainCamera(camera, 1 / 120);
        draw();
        const final = pose();
        return initial.elements.every((value, i) => Math.abs(value - final.elements[i]!) < .00001)
          && (!mag || mag.visible && mag.position.length() < 1e-6 && mag.quaternion.w === 1);
      };
      const before = stop(release - .035), after = stop(latch + .025);
      vm.setBuffGlow!("unlimited_ammo", 1, .1);
      vm.onBuffShot!(true, true);
      vm.triggerShotFx();
      draw(1 / 60);
      const flame = scene.getObjectByName("MuzzleFlame")!.visible;
      return { names, original, sockets, before, after, flame, retired };
    };
    const samples = (["m4", "smg", "ak47", "m4"] as const).map(sample);
    vm.dispose();
    renderer.dispose();
    return { samples, retired, magazineVisibility };
  });
  expect(errors).toEqual([]);
  expect(result.retired).toBe(3);
  expect(result.magazineVisibility).toEqual([[true, false], [false, true], [true, false]]);
  for (const sample of result.samples) {
    expect(sample.before && sample.after && sample.flame).toBe(true);
  }
  expect(result.samples[0]).toMatchObject({ names: ["M4A1", "Box magazine"], original: false, sockets: [.472, .076, 0] });
  expect(result.samples[1]).toMatchObject({ names: ["Compact 9 mm", "Box magazine"], original: false, sockets: [.206, .072, 0] });
  expect(result.samples[2]).toMatchObject({ names: [], original: true, sockets: [.489, .075, 0] });
  expect(result.samples[3]!.names).toEqual(result.samples[0]!.names);
});
