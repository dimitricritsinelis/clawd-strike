// Diagnostic views, separate from the authored signoff inventory. Every zone
// gets a street view and a second view across or underneath its dressing.
import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startQaServer } from "./lib/qaServer.mjs";
import {
  attachConsoleRecorder, closeBrowserResources, gotoAgentRuntime, launchBrowserProcess,
  renderRuntimeFrame, SHIP_QA_SEARCH_PARAMS,
} from "./lib/runtimePlaywright.mjs";

// World X, north, look X, look north, pitch in degrees. Heights come from
// the installed traversal surfaces, including the slope beneath the stairs.
const views = {
  ORANGE_GATE: [[1,24.5,-7,24.5,7], [-4,24.5,6.5,24.5,8]],
  BATH_STEPS: [[-7.5,23,-8,38,7], [-8,26,-1,24,5]],
  BATH_COURT: [[-6.2,29.5,-11,41,9], [-3.2,38,-14,35,9], [-8.4,43,-10.5,35.5,-8]],
  BATH_ENTRY: [[-1.4,40.5,8,40.5,7], [2.5,40.5,-11,40.5,8]],
  GARDEN_ARCH: [[-8,47,-8,67,8], [-8,49,-8,32,7]],
  PALM_COURT: [[-2,53.6,-10,65,9], [-12,54,0,70,9], [-4,73,-9,52,8]],
  PALM_SOUTH: [[2,53.5,-11,54,6], [-0.5,53.5,6,54,8]],
  PALM_NORTH: [[2,72.5,-11,71,7], [-0.5,72.5,6,72,6]],
  INDIGO_GATE: [[54.1,24.5,66,26,8], [58,24.4,46,25,5]],
  INDIGO_YARD: [[60,23,67,37,7], [71.2,23,58,34,8], [66,38.9,62,24,5]],
  SOUK_ARCH: [[58,35.5,47,35.5,6], [54,35.5,69,36,6]],
  DRYING_HALL: [[66,41.5,66,53,5], [65.4,53,66,25,7]],
  INDIGO_TURN: [[55,52.5,67,52.5,5], [61.5,52.7,48,52,6]],
  LOOM_ARCH: [[60,56,61,70,5], [60,59,60,51,7]],
  LOOM_HALL: [[60,61,67,70,8], [68,71,59,64,5], [61,69,65,64,-7]],
  LOOM_ENTRY: [[56,68,49,68,8], [54,68,66,69,5]],
  COPPER_WEST: [[37,28,29,28,9], [34,28,41,28,6]],
  COPPER_ROW: [[40,28,40,17,7], [40,17.7,40,31,8]],
  COPPER_EAST: [[45,18,39,18,7], [43,18,49,18,8]],
  SPAWN_A_COURTYARD: [[28,7,28,15,6], [26.7,5,28,0,11], [35,6,39,4,10], [28.75,12.7,27.5,2,-13]],
  SPICE_STREET: [[28,15,26,27,9], [23,25.7,21,25.7,0], [23,16.3,21,16.3,11], [24.1,22.7,21,23,1], [23.3,29.5,23,27.56,-32]],
  FOUNTAIN_COURT: [
    [28.4,32.6,23,44,8], [23.38,42,20,41.8,45], [22.8,42.3,22,47,49],
    [28,45.3,22,47.5,37], [26.3,43.8,24.5,43.5,-25],
  ],
  TEXTILE_ARCADE: [[28.5,48.6,29,61,10], [27,55,24,55,3], [27.2,49.4,24,49.95,1], [30.6,60.1,35,61,13], [33.1,49.66,35.1,49.9,-4]],
  RUG_GATE: [[28,65,28,75,10], [27.5,71.5,27.5,77.1,21]],
  SPAWN_B_COURTYARD: [[28,85,28,76,8], [27.5,83,27.5,77.1,22], [31,86,36,92,24], [37.6,90.89,39,90,-11], [19.76,81.76,18.68,78,11], [28.2,79.6,28,90,-11]],
  LINK_SOUTH_WEST: [[16,10.5,5,10,7], [11,11,17,10,9]],
  SERVICE_SOUTH: [[6,12,6.6,28,9], [7,18,3,22,5]],
  CARAVAN_COURT: [[13.7,38.5,3,39,9], [6.4,34,3,41,10], [4.3,39.8,15,41,10], [5.21,32.2,5,34.23,-32]],
  LINK_WEST_MID: [[16.15,38.46,25,39,6], [19.22,38.5,17,40.3,12]],
  SERVICE_NORTH: [[6.3,78,6.9,65,9], [8.8,59,3,59.5,19], [7,66.41,3,65,33]],
  TEA_RAMP: [[14.5,49,15,58,10], [14.5,54,18,47,13]],
  TEA_TERRACE: [[14.5,56.5,14.5,66,8], [16.42,65,11.5,60.5,27], [16.34,57.64,19,58,-4]],
  TEA_STAIRS: [[15,66.3,15,74,2], [14.8,70.9,19,68,12]],
  TEA_LANDING: [[15.8,74.3,15,65,10], [14.45,74.1,21,72.35,8]],
  LINK_WEST_UPPER: [[20,74,14,74,6], [19.55,73.1,20.7,76.5,24]],
  LINK_NORTH_WEST: [[10.5,78,16.5,80,10], [16,79,15.4,81,10]],
  LINK_SOUTH_EAST: [[40,10.6,51,10.9,7], [44.2,11.4,39,10.3,6]],
  DYERS_ALLEY: [[49.5,13,49,28,8], [49,19.1,53,21.5,7]],
  COVERED_SOUK: [[42,41,53,40,7], [50,44,53,41,6], [49.1,34.56,53,34.6,3]],
  LINK_EAST_MID: [[39,41.5,22,43,3], [36.15,41.55,39.2,43.3,6]],
  DYERS_DOGLEG: [[48,48.6,49,62,7], [49.1,54,53,55,27]],
  NORTH_COURT: [[49,63,46,78,8], [47.6,74,49.5,80,20], [45.4,75.6,42,68,12]],
  LINK_EAST_UPPER: [[34.2,69,48,69,8], [40.6,69,37,69,12]],
  LINK_NORTH_EAST: [[39.5,78,52,77,8], [44,79.3,39,78.6,6]],
};

const root = fileURLToPath(new URL("../", import.meta.url));
const map = JSON.parse(await readFile(path.join(root, "public/maps/bazaar-map/map_spec.json"), "utf8"));
const selected = process.argv.slice(2);
const zones = selected.length ? selected : map.zones.map(zone => zone.id);
const out = path.resolve(root, "../../artifacts/bazaar-details", String(Date.now()));
for (const zone of zones) {
  if (!Object.hasOwn(views, zone)) throw new Error(`No detail cameras for ${zone}`);
}
await mkdir(out, { recursive: true });
const server = await startQaServer({ root, baseUrlOverride: null });
let browser;
try {
  browser = await launchBrowserProcess({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
  const recorder = attachConsoleRecorder(page);
  await gotoAgentRuntime(page, {
    baseUrl: server.baseUrl, extraSearchParams: { ...SHIP_QA_SEARCH_PARAMS, seed: 726 },
  });
  await page.addStyleTag({ content: "body *{visibility:hidden!important} [data-testid=game-canvas]{visibility:visible!important}" });
  for (const zone of zones) {
    const surface = map.traversalSurfaces.find(s => s.zoneId === zone);
    const { x: left, y: south, w, h } = surface.rect;
    for (const [i, [x, z, tx, tz, pitchDeg]] of views[zone].entries()) {
      const u = (x - left) / w, v = (z - south) / h;
      if (Math.min(u, v) < 0 || Math.max(u, v) > 1) throw new Error(`Camera outside ${zone}`);
      const y = surface.kind === "flat" ? surface.elevationM : surface.startElevationM
        + (surface.endElevationM - surface.startElevationM) * (surface.axis === "x" ? u : v);
      const yawDeg = Math.atan2(x - tx, z - tz) * 180 / Math.PI;
      await page.evaluate(pose => window.__debug_set_player_pose(pose), { x, y, z, yawDeg, pitchDeg });
      await renderRuntimeFrame(page);
      const actual = await page.evaluate(() => window.__qa_route_state().player.zoneId);
      if (actual !== zone) throw new Error(`${zone} view ${i} landed in ${actual}`);
      await page.screenshot({ path: path.join(out, `${zone}-${i + 1}.png`) });
    }
  }
  if (recorder.counts().errorCount) throw new Error("Runtime errors during detail capture");
  console.log(`Review ${zones.length} zones in ${out}`);
} finally {
  try { if (browser) await closeBrowserResources({ browser }); }
  finally { await server.close(); }
}
