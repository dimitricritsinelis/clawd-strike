// Bake small world-aligned radiance samples from the installed game.
// Only the browser used here sees the scene hook.
import { writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { startQaServer } from "./lib/qaServer.mjs";
import { waitForRuntimeReady } from "./lib/runtimePlaywright.mjs";

const server = await startQaServer({ root: fileURLToPath(new URL("../", import.meta.url)) });
const browser = await chromium.launch({ channel: "chrome", headless: true, args: ["--enable-gpu", "--use-angle=metal", "--mute-audio"] });
try {
  const page = await browser.newPage({ viewport: { width: 960, height: 540 } });
  const base = new URL(server.baseUrl);
  await page.routeWebSocket("**", () => {});
  await page.route("**/*", route => new URL(route.request().url()).origin === base.origin ? route.continue() : route.abort());
  await page.route("**/src/runtime/bootstrap.ts*", async route => {
    const response = await route.fetch();
    const marker = "window.__debug_eliminate_all_bots =";
    const text = await response.text();
    if (!text.includes(marker)) throw new Error("Missing local debug surface");
    await route.fulfill({ response, body: text.replace(marker, "window.bake = {game, renderer}; " + marker)
      .replaceAll("window.requestAnimationFrame(animate)", "0") });
  });
  await page.goto(new URL("/?autostart=human&kit=ak47-raiders&name=Probe&seed=117&audio=0", base).href);
  await waitForRuntimeReady(page);
  const result = await page.evaluate(async threeUrl => {
    const { PerspectiveCamera, Vector3, WebGLRenderTarget, HalfFloatType, DataUtils } = await import(threeUrl);
    const { game, renderer } = window.bake;
    await window.advanceTime(5100);
    game.setEnemyVisualsVisible(false);
    game.setEnemyNameplatesVisible(false);
    const gl = renderer.getWebGLRenderer();
    const n = 48, width = 32, height = 16;
    const target = new WebGLRenderTarget(n, n, { type: HalfFloatType });
    const eye = new PerspectiveCamera(90, 1, .12, 145);
    const samples = new Uint16Array(n * n * 4);
    const faces = [[1,0,0],[-1,0,0],[0,1,0],[0,-1,0],[0,0,1],[0,0,-1]].map(direction => {
      const front = new Vector3(...direction);
      const up = front.y ? new Vector3(0, 0, -front.y) : new Vector3(0, 1, 0);
      const right = new Vector3().crossVectors(front, up);
      return { front, up, right, rgb: new Float32Array(n*n*3) };
    });

    // Integrate each patch over its solid angle with a soft specular lobe.
    // Stable directions and weights can be reused at every probe.
    const directions = faces.flatMap(face => Array.from({length:n*n}, (_,i) => {
      const ray = face.front.clone().addScaledVector(face.right, ((i%n)+.5)*2/n-1)
        .addScaledVector(face.up, (Math.floor(i/n)+.5)*2/n-1);
      const weight = 1 / ray.length()**3;
      return { data: face.rgb, offset: i*3, ray: ray.normalize(), weight };
    }));
    const kernel = Array.from({ length: width * height }, (_,i) => {
      const yaw = ((i%width)+.5)*Math.PI*2/width-Math.PI;
      const pitch = (Math.floor(i/width)+.5)*Math.PI/height-Math.PI/2;
      const v = new Vector3(Math.cos(pitch)*Math.cos(yaw), Math.sin(pitch), Math.cos(pitch)*Math.sin(yaw));
      const taps = [];
      let sum = 0;
      for (const t of directions) {
        const dot = t.ray.dot(v);
        if (dot < .88) continue;
        const w = t.weight * dot ** 49;
        sum += w;
        taps.push({ data: t.data, offset: t.offset, w });
      }
      for (const tap of taps) tap.w /= sum;
      return taps;
    });
    const probes = [];
    gl.setRenderTarget(target);
    const surfaces = game.blockoutSpec.traversalSurfaces;
    for (const { zoneId, rect, kind, elevationM } of surfaces) {
      if (kind !== "flat") continue;
      const points = zoneId === "FOUNTAIN_COURT" ? [[.28,.28],[.72,.28],[.30,.74],[.70,.74]]
        : rect.h > 13 ? [[.5,.24],[.5,.76]] : [[.5,.5]];
      for (const [u,v] of points) {
        const x = rect.x + rect.w*u, z = rect.y+rect.h*v;
        eye.position.set(x, elevationM+1.46, z);
        for (const face of faces) {
          eye.up.copy(face.up);
          eye.lookAt(eye.position.clone().add(face.front));
          gl.clear();
          gl.render(game.scene, eye);
          gl.readRenderTargetPixels(target, 0, 0, n, n, samples);
          for (let i=0; i<n*n; i++) for (let k=0;k<3;k++) {
            face.rgb[i*3+k] = Math.min(4, Math.max(0, DataUtils.fromHalfFloat(samples[4*i+k])));
          }
        }
        let encoded = "";
        for (const taps of kernel) {
          for (let k=0;k<3;k++) {
            let value=0;
            for (const t of taps) value+=t.w*t.data[t.offset+k];
            if (!Number.isFinite(value)) throw Error("Invalid radiance");
            encoded += String.fromCharCode(Math.round(127.5*Math.sqrt(value)));
          }
        }
        probes.push({ x, z, rgb: btoa(encoded) });
      }
    }
    gl.setRenderTarget(null);
    target.dispose();
    return { width, height, probes };
  }, "/node_modules/.vite/deps/three.js");
  console.log("Baked", result.probes.length, "Bazaar reflection probes");
  await writeFile(new URL("../src/runtime/weapons/bazaarRadiance.json", import.meta.url), JSON.stringify(result) + "\n");
} finally {
  await browser.close();
  await server.close();
}
