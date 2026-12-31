import { Matrix4, MeshStandardMaterial } from "three";
import type { WeaponId } from "../combat/CombatKit";
import { inspectionMarks } from "./WeaponMarks";
import { KitSurfaces } from "./KitSurfaces";

type Primary = Exclude<WeaponId, "ak47">;
const SOOT = 0x161b21, INK = 0x293039, STEEL = 0x414849, LIP = 0x555e63, PIN = 0x8d9288;
const PARKER = 0x393e42, LOWER = 0x333839, CORK = 0x514230, GRAPHITE = 0x2e3336;
const POLYMER = 0x282e31, RUBBER = 0x121415;
const SIGNAL = 0xd75630;

// Relative conductivity and roughness. Keep the polymer panels, phosphate,
// black oxide and exposed pins distinct even as they share one draw call.
const COATINGS = {
  [SOOT]: [.83, 1.16], [INK]: [.94, 1.10], [GRAPHITE]: [.86, 1.22],
  [LOWER]: [.89, 1.12], [PARKER]: [.97, .95], [STEEL]: [1, .81],
  [LIP]: [1, .72], [PIN]: [1, .84], [CORK]: [.21, 1.56], [0x3b3024]: [.21, 1.56],
  [POLYMER]: [.08, 1.57], [RUBBER]: [.02, 1.93], [SIGNAL]: [.11, 1.28], [0xa4b078]: [.12, 1.32],
} as const;

function machinedFinish() {
  const material = new MeshStandardMaterial({
    vertexColors: true, roughness: .465, metalness: .92,
  });
  material.name = "Anodized alloy";
  return material;
}

function machinedParts() {
  return new KitSurfaces(COATINGS, "rolled", "triplanar");
}

function pin(body: KitSurfaces, x: number, y: number, z: number, r = 3.6) {
  body.insetHead(STEEL, INK, SOOT, x, y, z, r, true);
}

/** Flush hardened receiver pins and the shallow groove left by the punch. */
function axle(body: KitSurfaces, x: number, y: number, z: number, r: number) {
  body.insetHead(STEEL, LOWER, INK, x, y, z, r, false);
}

function rail(body: KitSurfaces, x: number, y: number, n: number) {
  // The narrow web remains below the cut. Each raised land has two
  // undercut flanks that catch a different light from its flat crown.
  const centre = x + n * 5 - 5;
  body.box(INK, centre, y - 1.4, 0, n * 10, 5, 15.5);
  body.box(SOOT, centre, y + 1, 0, n * 10, 1.8, 17, .35);
  for (let i = 0; i < n; i++) {
    const middle = x + i * 10;
    body.section(PARKER, [[-7.7,y+1.2],[7.7,y+1.2],[10.7,y+3.7],[10.7,y+4.4],
      [8.9,y+6.2],[-8.9,y+6.2],[-10.7,y+4.4],[-10.7,y+3.7]], middle, 5.35, .38);
    if (i % 5 === 1) body.box(LIP, middle, y + 6.22, -5.3, 1.6, .14, 5, .04);
  }
}

function carbineLower(body: KitSurfaces) {
  const stop = -66;
  // Two-piece grip, beavertail, finger ledge and sprung trigger guard.
  body.plate(INK, [[-229, -76], [-181, -76], [-154, 18], [-158, 40], [-206, 40]], 0, 26, 3);
  body.box(GRAPHITE, -193, -29, 0, 41, 95, 30, 3, -.23);
  body.box(SOOT, -206, -76, 0, 52, 8, 33, 1.8);
  for (let i = 0; i < 10; i++) body.box(INK, -186 - i * 1.7, -1 - i * 7, 0, 37, 2, 31, .55);
  body.box(LOWER, (-155 + stop) / 2, 12, 0, stop + 164, 5, 13, 1);
  body.box(GRAPHITE, stop, 25, 0, 6, 31, 13, 1, -.17);
  body.box(LOWER, -126, 47, 0, 150, 20, 35, 1.9);
  body.rod(STEEL, "x", -286, 79, 0, 171, 16, 0, 24, 1.4);
  body.rod(INK, "x", -222, 79, 0, 18, 20);
  body.box(GRAPHITE, -350, 77, 0, 152, 54, 49, 5);
  body.box(INK, -394, 46, 0, 64, 49, 41, 4);
  body.box(SOOT, -429, 47, 0, 17, 116, 46, 3);
  // Selector, engraved stop marks and the captured pivot.
  body.rod(SOOT, "z", -162, 51, -18, 4, 9);
  body.rod(STEEL, "z", -162, 51, -21, 5, 7);
  body.box(INK, -174, 49, -22, 26, 7, 5, 1.5, .15);
  for (let i = 0; i < 6; i++) body.box(STEEL, -184 + i * 2, 47.5 + i * .31, -24.6, 1.1, 5, 1, .16, .15);
  body.box(SIGNAL, -151, 53, -19, 5, 1.5, 1, .2);
  body.box(PIN, -162, 62, -19, 1.3, 4, 1, .2);
}

function carbine(body: KitSurfaces) {
  carbineLower(body);
  // Forged upper, charging handle, pins and barrel nut.
  body.casing(PARKER, [[-218,80,35,30,11],[-212,80,42,36,14],[-183,80,42,36,14],
    [-170,79.5,41,34,16.9],[6,79.5,41,34,16.9],[21,80,43,38,14],[35,80,43,38,14]]);
  // The shoulders flare into the ring securing the barrel and rise
  // into the rail base. The rear relief leaves room for the latch.
  body.plate(LOWER, [[-209,89], [26,89], [35,103], [-205,103]], 0, 26, 2);
  body.box(INK, -102, 99, -12.76, 197, 1.4, 1.4, .54);
  // A shallow scalloped forging runs into the front collar. Leave the
  // bolt catch and its return path clear, below the raised shoulder.
  body.plate(PARKER, [[-148,91], [-125,89], [-16,87.8], [14,89], [16,94], [7,96], [-124,94], [-143,93]],
    -12.8, 4.05, .84);
  body.plate(LOWER, [[-12,80], [-6,77], [4,76], [18,80], [15,87], [-9,86]],
    -16.55, 2.46, .89);
  axle(body, 4, 82, -17.71, 2.01);
  body.plate(LOWER, [[-212,79],[-184,81],[-177,88],[-185,93],[-212,93]], -15, 6.7, 1.4);
  body.box(SOOT, -196, 88, -18.3, 19, 4, 1, 1.3);
  axle(body, -184, 87, -18.6, 2.3);
  body.box(INK, -213, 95, 0, 22, 8, 55, 2);
  body.plate(STEEL, [[-223,91],[-207,91],[-204,94],[-206,101],[-220,102],[-224,99]], -25, 14, 2);
  body.box(INK, -215, 96, -31.8, 14, 8, 1, .71);
  for (let i = 0; i < 4; i++) body.box(INK, -220 + i * 3, 96, -32, 1.45, 7, 1, .2);
  body.box(SOOT, -88, 58, 0, 231, 1.9, 35, .25);
  body.box(LOWER, -33, 48, 0, 128, 18, 35, 1.8);
  body.plate(LOWER, [[-71, 8], [11, 16], [16, 59], [-64, 59]], 0, 36, 1.7);
  body.box(STEEL, -30, 12, 0, 87, 8, 41, 1.8, .095);
  body.plate(LOWER, [[-73,10],[-65,11],[-61,49],[-66,56],[-72,48]], -17.6, 6, 1.4);
  body.box(INK, -29, 16.6, -18.3, 82, 1.2, 1.7, .49, .095);
  body.plate(LOWER, [[-192,40],[-177,40],[-157,44],[-153,51],[-155,56],[-200,57]], -17, 2, .79);
  for (const [x, y] of [[-197, 50], [-123, 49], [-99, 47], [19, 48]] as const) axle(body, x, y, -18, 3.35);
  // The raised fence follows the forged lower around the pivot.
  body.plate(LOWER, [[-18, 54], [7, 40], [22, 39], [28, 44], [28, 52], [21, 56], [-16, 58]], -17.4, 2.1, .44);
  body.box(LOWER, 18, 51, 0, 28, 17, 37, 3);
  // Reinforced cheeks flank the pivot. The paddle itself rocks on its pin.
  for (const x of [-72, -58]) body.box(LOWER, x, 57, -19.5, 5.2, 10, 7.5, 1.6);
  body.rod(STEEL, "x", -65, 59, -21, 20, 2.1, .9, 16, .3);
  body.box(INK, -52, 49, -19, 32, 7, 4, 1);
  body.rod(STEEL, "z", -38, 49, -21, 3, 4);
  body.box(SOOT, -26, 83, 16, 88, 18, 5, 2);
  body.box(INK, -25, 69, 22, 83, 15, 3, 1);
  body.rod(SOOT, "x", 38, 76, 0, 22, 23.5, 0, 32);
  body.rod(STEEL, "x", 35, 76, 0, 7, 25, 22, 32, .73);
  body.rod(GRAPHITE, "x", 44.3, 76, 0, 10, 26, 22, 32, .96);
  body.box(LOWER, 42, 65, -21, 18, 24, 10, 4);
  pin(body, 42, 70, -26, 4.1);
  pin(body, 42, 58, -26, 3.5);
  body.box(INK, 42, 64, -26, 16, 1.2, .6, .4);
  body.box(0x867151, 46, 73, -26.4, 4.5, 1.2, .59, .35, .62);
  body.box(INK, -94, 59, -17.35, 188, 1.4, 1.3, .44);
  body.box(PARKER, -110, 60, -17.44, 142, 1.05, 1, .3);
  body.plate(LOWER, [[-210,58], [17,58], [10,64], [-174,67], [-210,65]], 0, 34.4, 1.4);
  body.plate(PARKER, [[-188,65],[-171,65],[-162,68],[-161,74],[-177,81],[-190,78]], -16, 3.3, .92);
  body.rod(INK, "z", -176, 73, -17.9, .98, 3.1, 0, 20);
  body.rivet(LOWER, -176, 73, -18.4, 2.49, .78);
  body.box(INK, -126, 63.9, -16.8, 103, 1.12, 1.07, .42, -.015);
  body.box(LOWER, -38, 63, -17.42, 31, 7.2, 1.7, 1);
  body.box(SOOT, -45, 63, -18.32, 10, 3.6, .35, .16);
  body.rod(INK, "z", -22, 63, -18.27, .65, 1.6, 0, 16);
  // Free-standing quad rail with sand-coloured snap-on panels.
  body.rod(SOOT, "x", 153, 76, 0, 210, 15.5, 0, 24);
  body.casing(GRAPHITE, [[45,65,32,31,8],[53,65,36,36,9],[249,65,36,36,9],[257,65,32,33,8]]);
  body.box(LOWER, 150, 99, 0, 211, 7, 16, 1);
  for (const x of [49, 252]) body.casing(INK, [[x-4,87,28,39,10],[x+4,87,28,39,10]]);
  rail(body, -201, 104, 24);
  rail(body, 51, 104, 21);
  body.box(LOWER, 40, 102, 0, 9, 6, 17, 1.2);
  for (const s of [-1, 1]) {
    body.slots(PARKER, 150.5, 94.5, 13.5 * s, s < 0 ? Math.PI / 4 : 3 * Math.PI / 4,
      9, 22, 16, 15.5, 7.4, 3.9);
    body.box(LOWER, 152, 86, 18 * s, 200, 6.5, 4, .9);
    body.box(GRAPHITE, 152, 78, 17 * s, 200, 16, 4, 1);
    body.box(INK, 129, 68, 18.8 * s, 148, 35, 4, 1.5);
    body.box(CORK, 129, 68, 19.35 * s, 145, 33, 4, 1.9);
    body.box(0x3b3024, 128, 67, 21.3 * s, 132, 27, 1, .4);
    body.box(PARKER, 64, 68, 21 * s, 10, 14, 2, .7);
    for (let i = 0; i < 12; i++) {
      const x = 76 + i * 9.4 + (i >= 6 ? 8 : 0);
      body.box(CORK, x, 67, 21.7 * s, 6.9, 22, 1.9, 2.1, i >= 6 ? .22 : -.22);
    }
    body.box(INK, 128, 68, 21.7 * s, 3, 29, 2, .87);
    body.slots(LOWER, 226, 75, 20 * s, s < 0 ? 0 : Math.PI, 4, 12, 18, 7.5, 9, 2.4);
  }
  pin(body, 64, 68, -22, 3);
  body.rod(STEEL, "x", 262, 76, 0, 12, 23);
  // Triangular gas block with an open sight and protected front blade.
  body.rod(PARKER, "x", 347, 76, 0, 181, 10);
  body.rod(INK, "x", 294, 76, 0, 63, 15);
  body.box(STEEL, 286, 107, 0, 10, 61, 16, 1, -.51);
  body.box(STEEL, 307, 107, 0, 11, 60, 16, 1, .12);
  body.box(PARKER, 301, 134, 0, 23, 10, 19, 2);
  body.rod(INK, "y", 301, 139, 0, 3.5, 6.2, 0, 16);
  body.box(INK, 301, 145, 0, 4, 16, 3, .4);
  for (const s of [-1, 1]) {
    const wing = [[7,133],[10.5,133],[13.2,152],[13.2,156],[11,158],[9.6,156]] as const;
    body.section(PARKER, (s < 0 ? wing.slice().reverse() : wing).map(([u,y]) => [s*u,y]), 301, 13, .8);
  }
  body.rod(INK, "x", 343, 76, 0, 26, 9);
  body.rod(STEEL, "x", 422, 76, 0, 7, 12);
  body.rod(INK, "x", 449, 76, 0, 45, 13, 6, 20);
  for (let i = 0; i < 3; i++) body.rod(STEEL, "x", 430 + i * 5, 76, 0, 2, 13.5);
  for (const s of [-1, 1]) body.box(SOOT, 458, 76, 12.8 * s, 17, 6, 1, .45);
  // Low folding aperture and knurled windage wheel.
  body.section(INK, [[-15,107],[15,107],[15,112],[11,116],[-11,116],[-15,112]], -111, 55, 1.3);
  body.plate(STEEL, [[-138,104],[-89,104],[-86,108],[-89,113],[-97,115],[-128,115],[-138,112]], -15, 6, 1);
  body.box(SOOT, -111, 105, -11, 54, 2, 4, .4);
  pin(body, -127, 109, -19);
  pin(body, -99, 109, -19);
  body.box(LOWER, -117, 120, 0, 35, 12, 26, 2);
  body.rod(INK, "z", -120, 124, 0, 35, 8);
  body.rod(STEEL, "z", -120, 124, -19, 6, 11);
  body.rod(INK, "z", -120, 124, -23, 3, 8);
  body.rod(LIP, "z", -120, 124, -22.22, .58, 9.44, 8.53, 28, .22);
  body.rod(STEEL, "z", -120, 124, -24.7, 1, 3.8);
  body.rod(SOOT, "z", -120, 124, -25.28, .3, 2, 0, 6, 0);
  body.box(CORK, -120, 130, -24.58, .95, 3.6, .5, .16);
  for (let i = 0; i < 10; i++) {
    const a = i * Math.PI * .2;
    body.box(i === 0 ? PIN : LIP, -120 + 6 * Math.cos(a), 124 + 6 * Math.sin(a), -24.56, 2.4, .45, .4, .07, a);
  }
  for (let i = 0; i < 24; i++) {
    const t = i * Math.PI/12;
    body.box(PARKER, -120 + 11 * Math.cos(t), 124 + 11 * Math.sin(t), -19, 1.3, 1.3, 5, .16, t);
  }
  for (const s of [-1, 1]) {
    body.plate(INK, [[-134,118],[-103,118],[-105,129],[-112,141],[-116,146],[-120,148],[-125,148],
      [-129,146],[-132,142],[-134,135]], 11 * s, 4.8, 1.14);
    body.rod(STEEL, "x", -130, 129, 11 * s, 2.9, 1.9, .95, 16);
    // Witness cuts in the protective ears. Keep the actual peep open.
    body.rod(LOWER, "x", -134, 131, 11 * s, 1.1, 1.85, .92, 16, .25);
    body.rod(SOOT, "x", -134, 131, 11 * s, .85, .91, 0, 12, .08);
  }
  body.box(INK, -121, 130, 0, 9, 10, 9, 2, .22);
  body.box(LOWER, -123, 131, 0, 7, 12, 8, 1.1);
  body.rod(STEEL, "z", -122, 133, 0, 19, 2.4, 0, 12);
  body.rod(INK, "x", -126.6, 141, 0, 1.4, 6.1, 3.6, 36);
  body.rod(LOWER, "x", -127.3, 141, 0, .44, 5.1, 4.75, 36, .13);
  body.rod(SOOT, "x", -127.4, 141, 0, .57, 4.28, 3.58, 36, .19);
  body.box(SIGNAL, -126.53, 133.3, 0, .22, 2.7, .88, .08);
  body.box(SOOT, -133, 120, 0, 5.5, 3.8, 22, .46);
  // The index is cut into the fixed crossbar. The sight stem turns
  // behind it, leaving the hole and front post unobstructed.
  body.box(STEEL, -135.8, 120, 0, .56, 3.28, 20.2, .21);
  body.box(SOOT, -136.1, 120, 0, .24, 2.85, 19.5, .09);
  body.box(PIN, -134, 122.45, 0, 2.5, .73, .78, .21);
  body.plate(GRAPHITE, [[-133,134],[-129,132],[-119,137],[-115,143],[-120,146],[-125,146],[-130,143]],
    -13.45, 1.15, .42);
  body.plate(LOWER, [[-132,136],[-123,140],[-117,143],[-121,145],[-125,145],[-130,142]], -14, .43, .16);
  body.box(PIN, -124, 136.2, -13.76, .81, 3.2, .65, .18, -.35);
  body.rod(STEEL, "z", -134, 120, 0, 21, 1.25, 0, 12);
  for (let i = -5; i <= 5; i++) body.rod(INK, "z", -134, 120, i * 1.7, .71, 1.6, 0, 12, .12);
  body.rod(STEEL, "x", -123, 141, 0, 7, 7, 3.65, 36);
}

function compactNine(body: KitSurfaces, bolt: KitSurfaces) {
  // The compact has a swept, overmoulded grip and a single polymer chassis.
  body.plate(POLYMER, [[-224,-74], [-184,-74], [-158,8], [-157,39], [-200,49], [-213,-17]], 0, 31, 4.1);
  body.plate(RUBBER, [[-220,-66], [-190,-65], [-171,-1], [-180,17], [-201,18]], 0, 33, 3);
  body.box(RUBBER, -204, -73, 0, 46, 10, 36, 4);
  body.plate(POLYMER, [[-175,9], [-107,9], [-107,15], [-162,15]], 0, 15, 1.6);
  body.plate(POLYMER, [[-117,11], [-103,12], [-111,39], [-125,36]], 0, 17, 2);
  body.plate(POLYMER, [[-211,24], [-163,28], [-153,36], [-80,39], [-36,53], [-48,68], [-209,68]], 0, 40, 3.1);
  body.plate(POLYMER, [[-110,9], [-51,16], [-43,47], [-52,57], [-112,57]], 0, 37, 2.4);
  body.box(RUBBER, -81, 13, 0, 61, 7, 40, 1.8, .11);
  body.box(INK, -117, 23, 0, 6, 18, 21, 1, .25);
  for (const x of [-105,-52]) body.box(GRAPHITE, x, 30, -18.5, 3, 25, 2.5, 1.2, -.095);
  // Recessed safety drum with a swept, ribbed thumb shelf.
  body.rod(RUBBER, "z", -166, 48, -20, 2, 12);
  body.rod(GRAPHITE, "z", -166, 48, -21.7, 3.4, 9.4);
  body.rod(STEEL, "z", -166, 48, -23, 2.8, 5.1);
  body.plate(RUBBER, [[-171,43], [-160,45], [-159,48], [-176,56], [-191,57], [-189,49]], -24.6, 5.5, 1.6);
  for (let i = 0; i < 5; i++) body.box(POLYMER, -186 + i * 3, 53 - i * .84, -27.4, 1.6, 5.6, 1.3, .7, -.31);
  body.box(SIGNAL, -158, 45, -23.5, 6, 1.8, 1.5, .58, -.34);
  axle(body, -129, 47, -20.3, 3.9);
  axle(body, -58, 48, -20.3, 3.1);

  // Slender sliding stock struts run into recessed guideways. The rear
  // cap follows the round crown, with a rubber gasket under the return.
  for (const s of [-1,1]) {
    body.box(STEEL, -296, 69, 16 * s, 168, 13, 6, 2);
    body.box(INK, -293, 69, 19 * s, 147, 6, 1.5, 1);
  }
  body.plate(POLYMER, [[-402,11], [-381,11], [-365,71], [-370,83], [-396,83]], 0, 40, 3);
  body.box(RUBBER, -401, 47, 0, 14, 81, 41, 5, -.08);
  body.casing(STEEL, [[-218,79,42,37,16],[-213,79,46,40,19],[-28,79,46,40,19],[-21,79,41,36,16]]);
  body.casing(SOOT, [[-229,79,45,40,16],[-207,79,48,42,20],[-199,79,48,42,20]]);
  body.casing(INK, [[-237,79,33,28,12],[-235,79,40,36,16],[-232,79,46,42,19],[-229,79,49,45,21],
    [-227,79,50,46,21],[-205,79,50,46,21],[-203,79,48,44,21]]);
  body.casing(GRAPHITE, [[-229.5,79,49,45,21],[-228.9,79,50.2,46.2,21],[-228.1,79,50.2,46.2,21],[-227.7,79,49.8,45.8,21]]);
  body.casing(PARKER, [[-202,79,48,42,20],[-201,79,49,43,20],[-199,79,49,43,20],[-198,79,46.3,40.4,19]]);
  body.plate(INK, [[-232,52], [-202,52], [-202,76], [-207,83], [-229,83], [-232,80]], 0, 46.5, 2);
  body.box(SOOT, -220, 67, -23.2, 19, 25, 1.6, 3.8);
  body.box(PARKER, -220, 67, -24.1, 16.8, 22, 1.3, 3.5);
  body.rod(SOOT, "z", -220, 71, -24.8, 1.7, 6.7);
  body.rod(STEEL, "z", -220, 71, -25.4, 2.5, 5.7, 3.3, 24, .48);
  body.rod(INK, "z", -220, 71, -25.1, 1.7, 3.35, 0, 6);
  body.box(SIGNAL, -220, 77.4, -26.4, 1.15, 3.9, .54, .25);
  axle(body, -220, 60, -25, 2.4);
  // Captive return plug. A dark counterbore separates the slotted
  // end of the spring guide from the turned lip of the cap.
  body.rod(SOOT, "x", -237, 79, 0, 2.2, 14);
  body.rod(STEEL, "x", -238, 79, 0, 2.7, 13.2, 10.3, 32, .57);
  body.rod(GRAPHITE, "x", -238, 79, 0, 1.8, 9.5, 0, 28);
  body.box(SOOT, -239, 79, 0, .4, 2.3, 13, .2);
  body.box(SOOT, -216, 103.1, 0, 18.5, 3.5, 13, 1.3);
  body.box(STEEL, -217, 104.5, 0, 14.6, 1.8, 10.5, .61);
  for (let i = 0; i < 5; i++) body.box(PARKER, -222 + i * 2.56, 105.57, 0, 1.57, 1.1, 9.5, .39);
  // Rolled seam, spot welds and a sliding charging handle with a flared heel.
  body.box(INK, -115, 60, 0, 176, 9, 38, 2.5);
  body.box(PARKER, -116, 62.3, -19, 171, 3, 3.8, 1.2);
  // A pressed channel wraps the handle stem. Leave a real step down to
  // the sliding surfaces so the lip hides the far end when viewed obliquely.
  body.slots(INK, -119, 81, -22.9, 0, 1, 151, 14, 137, 8, 2.7);
  body.box(SOOT, -119, 81, -19.9, 147, 10, 1.1, 1.6);
  body.box(GRAPHITE, -149, 81, -20.45, 72, 6.1, .85, 1.8);
  body.section(INK, [[17,87],[22.9,87],[22.9,88],[22.5,88.8],[21.4,89.5],[18,90],[15,90]], -119, 151, .42);
  body.section(INK, [[17,70],[21,71],[22.9,73],[22.9,74],[17,74]], -119, 151, .42);
  for (const x of [-195,-43]) body.box(INK, x, 80.6, -20, 2.8, 16.5, 5.6, .65);
  body.box(INK, -78, 77, 19, 58, 21, 6, 1);
  for (const x of [-190, -169, -70, -49]) body.rivet(GRAPHITE, x, 68, -17.5, 2, 1.74);
  // The near handle and the ejection-side carrier share the same stroke.
  // Keep the stem in the 8 mm slot and the wide collar outside its lips.
  bolt.box(STEEL, -98, 81, -21.1, 23, 6.5, .9, .4);
  bolt.rod(STEEL, "z", -99, 81, -25, 10, 3.55);
  bolt.rod(GRAPHITE, "z", -99, 81, -25.2, 4, 7.4);
  bolt.rod(RUBBER, "z", -99, 81, -36, 17, 8);
  bolt.rod(POLYMER, "z", -99, 81, -44, 5, 10);
  bolt.rod(INK, "z", -99, 81, -46, 2, 6.5);
  pin(bolt, -99, 81, -47, 3.7);
  // The rubber grip flares towards the captive end. Recessed collars
  // separate it from the metal guide and the turned end cap.
  bolt.rod(SOOT, "z", -99, 81, -27.4, 2.1, 8.63, 0, 24, .54);
  bolt.rod(STEEL, "z", -99, 81, -46.42, .83, 8.7, 7.25, 24, .31);
  for (let i = 0; i < 4; i++) {
    bolt.rod(RUBBER, "z", -99, 81, -30 - i * 3.15, 2.25, 8.67 + i * .24, 0, 24, .59);
  }

  // Integral sight saddle. No top rail interrupts the rolled spine.
  body.casing(GRAPHITE, [[-180,97,7,26,3],[-172,98,12,34,5],[-117,98,12,34,5],[-108,97,7,26,3]]);
  body.plate(LOWER, [[-171,101],[-119,101],[-127,110],[-155,110],[-171,106]], 0, 33, 1.4);
  body.box(INK, -142, 112, 0, 33, 9, 29, 2);
  body.box(GRAPHITE, -161, 108, 0, 8.5, 3.4, 28, 1.3);
  body.box(INK, -165.23, 108, 0, .58, 2.81, 24, .24);
  body.box(LIP, -165.56, 108, 0, .23, 2.25, 1.35, .09);
  body.rod(STEEL, "z", -157, 110, 0, 23, 2.4);
  for (let i = 0; i < 5; i++) body.rod(INK, "z", -157, 110, -9 + i * 4.5, 2.5, 2.73, 0, 12);
  body.rod(INK, "x", -142, 124, 0, 15, 12, 8.4, 40, 1.2);
  body.rod(STEEL, "x", -150, 124, 0, 2.8, 11.1, 8.3, 40, .8);
  body.rod(SOOT, "x", -151.6, 124, 0, 1.6, 10, 7.5, 40);
  body.rod(GRAPHITE, "x", -150.6, 124, 0, 1.8, 7.9, 5.8, 40);
  for (const s of [-1, 1]) {
    body.plate(LOWER, [[-157,110],[-128,110],[-129,119],[-134,126],[-139,129],[-149,129],[-157,123]], 13.5 * s, 6, 1.1);
    body.rod(PARKER, "x", -155, 120, 13 * s, 4.4, 2.92, 0, 20, .26);
    body.rod(SOOT, "x", -157.3, 120, 13 * s, .61, 2.22, 0, 16, .15);
    body.rod(0xa4b078, "x", -157.65, 120, 13 * s, .32, 1.18, 0, 16, .12);
  }
  body.rod(INK, "z", -142, 118, -16, 4.2, 6.1);
  body.rod(PARKER, "z", -142, 118, -17.5, 2, 7.38, 6.16, 28, .34);
  for (let i = 0; i < 20; i++) {
    const theta = 2 * Math.PI * i / 20;
    body.box(INK, -142 + Math.cos(theta) * 7.23, 118 + Math.sin(theta) * 7.23, -17.5, .7, 1.15, 2.32, .18, theta);
  }
  body.rod(STEEL, "z", -142, 118, -19, 3.6, 5.25, 0, 24);
  body.rod(SOOT, "z", -142, 118, -20.85, .46, 3.8);
  body.box(PARKER, -142, 118, -21.12, 6.7, 1.26, .48, .2, -.69);
  for (const x of [-163, -126]) axle(body, x, 103.5, -16.5, 2.2);

  // Tapered shroud with a hand stop and inset rubber grip.
  body.rod(INK, "x", 37, 73, 0, 142, 16, 0, 24);
  body.casing(POLYMER, [[-43,71,37,36,10],[-36,71,51,43,12],[-30,71,53,43,12],[-27,63,37,43,9],
    [48,65,32,40,9],[65,65,34,41,9],[70,71,46,41,12],[79,71,44,39,11]]);
  body.casing(INK, [[-40,72,50,42,12],[-36,72,55,45,13],[-31,72,55,45,13],[-30,72,53,43,12]]);
  body.casing(INK, [[-29,87,14,14,3],[-24,87,17,15.6,3],[64,87,17,15.6,3],[72,85,17,14,3]]);
  for (const side of [-1,1]) {
    body.slots(POLYMER, 19, 87, 13.6 * side, side < 0 ? .83 : Math.PI - .83,
      5, 19, 19.6, 12, 8.6, 4.5);
    body.box(GRAPHITE, 19, 80, 19.1 * side, 96, 3.7, 3.5, .94);
    body.plate(RUBBER, [[-31,55],[-25,49.6],[-4,49.6],[55,54],[61,56],[62,69],[49,77],[-28,80]], 20 * side, 3.6, 1.3);
    for (let i = 0; i < 6; i++) body.box(POLYMER, -21 + i * 14, 66, 21.8 * side, 2.6, 20, 1.8, 1, -.41);
  }
  body.plate(POLYMER, [[62,51],[76,44],[81,46],[84,67],[68,76]], 0, 38, 3);
  body.rod(STEEL, "x", 89, 72, 0, 26, 20.5, 0, 28);
  body.box(INK, 88, 101, 0, 18, 28, 17, 3);
  body.rod(LOWER, "x", 88, 122, 0, 12, 16, 12.8, 32);
  body.rod(INK, "x", 82, 122, 0, 2, 16.4, 13.7, 32);
  body.rod(STEEL, "x", 80.9, 122, 0, 1, 15.8, 14.6, 32);
  body.box(GRAPHITE, 88, 104, 0, 19, 7, 19, 2);
  body.rod(INK, "x", 79, 99, 0, 4, 4.4, 2.6, 20);
  body.box(INK, 88, 116, 0, 6, 17, 5, .6);
  body.box(0xcade81, 84.8, 122, 0, 1, 5, 3, .15);
  body.rod(INK, "x", 128, 72, 0, 59, 14);
  body.rod(STEEL, "x", 107, 72, 0, 9, 16);
  body.rod(0x867151, "x", 139, 72, 0, 12, 17);
  body.rod(INK, "x", 175, 72, 0, 61, 18, 7, 24);
  for (let i = 0; i < 7; i++) body.rod(PARKER, "x", 148 + 4 * i, 72, 0, 2, 19);
  body.rod(STEEL, "x", 202, 72, 0, 4, 19, 10);
}

function magazine(compact: boolean) {
  const mag = machinedParts();
  const x = compact ? -80 : -30, w = compact ? 37 : 54, h = compact ? 193 : 175;
  const finish = compact ? GRAPHITE : STEEL;
  mag.box(finish, x, 47 - h/2, 0, w, h - 10, 24, 2);
  mag.box(INK, x, 52 - h, 0, w + 4, 8, 32, 1.2);
  mag.box(compact ? RUBBER : PARKER, x, 46 - h, 0, w + 2, 5, 30, 1.4);
  // Recessed follower, rear bridge and rolled feed lips. The fresh stack
  // sits above this tray, leaving the empty tray visible after release.
  mag.box(SOOT, x, 43, 0, w - 2, 3, 22, 1);
  mag.box(compact ? GRAPHITE : 0x867151, x, 45, 0, w - 6, 2.7, 19, .91);
  mag.box(finish, x - w/2 + 1, 48, 0, 2, 14, 22, .61);
  for (const side of [-1, 1]) {
    for (const i of compact ? [-1, 1] : [-2, 0, 2]) {
      mag.box(compact ? INK : LOWER, x + 10 * i, 45 - h/2, side * 12, 7, h - 26, 2, 1);
    }
    for (let i = 0; i < 4; i++) {
      const y = 65 - h + i * 13;
      mag.rod(LIP, "z", x + 5, y, side * 12, 2.2, 2.2, 1.5, 12, .18);
      mag.rod(SOOT, "z", x + 5, y, side * 12, 2.1, 1.5, 0, 12);
    }
    mag.plate(finish, [[x-w/2,39],[x+w/2,39],[x+w/2,46],[x+4,55],[x-w/2,55]], side * 11, 2.5, .53);
    mag.box(LIP, x-w/4, 55, side * 10, w/2, 2.6, 4, .94);
    mag.box(INK, x-7, 27, side * 12.75, 10, 5, 1.2, .6);
  }
  return mag;
}

function cartridges(compact: boolean) {
  const round = machinedParts();
  const centre = compact ? -80 : -42;
  const length = compact ? 18 : 34;
  const x = centre - (compact ? 4 : 7);
  for (const side of [-1, 1]) {
    const y = side > 0 ? 50.8 : 53.1;
    const z = side * 5;
    round.rod(0xb88b42, "x", x, y, z, length, 4.88, 0, 16);
    round.rod(0xb88b42, "x", x - length/2 - 1, y, z, 1.4, 4.96, 0, 16, .2);
    round.rod(0x867151, "x", x - length/2 - 1.7, y, z, .42, 2.3, 0, 12, .1);
    if (compact) {
      round.rod(0xd38453, "x", x + 13, y, z, 9, 4.38, 0, 16, 2.5);
    } else {
      round.rod(0xb88b42, "x", x + 19, y, z, 5, 3.67, 0, 16, 1);
      round.rod(0xd38453, "x", x + 25, y, z, 8, 3.28, 0, 16, 1.6);
      round.rod(0xd38453, "x", x + 30.5, y, z, 4, 1.87, 0, 16, 1.4);
    }
  }
  return round;
}

function boltRelease(material: MeshStandardMaterial) {
  const paddle = machinedParts();
  paddle.plate(INK, [[-3,-8], [3,-8], [4,11], [-4,11]], 0, 5, .85);
  paddle.rod(LOWER, "x", 0, 0, 0, 8.6, 3.3, 2.1, 16, .4);
  paddle.box(STEEL, 0, 15, -2, 15, 13, 6, 2);
  for (let i = -2; i <= 2; i++) paddle.box(INK, 0, 15 + i * 2, -5, 12, 1.12, 1, .31);
  paddle.box(GRAPHITE, 0, -6, -.5, 8.5, 6, 5.8, 1.6);
  const release = paddle.finish("Bolt release", material);
  release.position.set(-.065, .059, -.0215);
  return release;
}

export function makePrimary(id: Primary) {
  const compact = id === "smg";
  const material = machinedFinish();
  material.userData.metalFinish = id;
  const body = machinedParts();
  const bolt = machinedParts();
  const trigger = machinedParts();
  if (compact) compactNine(body, bolt);
  else carbine(body);
  bolt.box(LIP, compact ? -78 : -19, compact ? 77 : 83, compact ? 22 : 19, compact ? 49 : 71, 15, 3, 1);
  // Swept trigger, eased into the pivot and rounded at the toe.
  trigger.rod(LOWER, "z", -132, 37, 0, 9, 5);
  trigger.plate(STEEL, [[-133,24],[-128,25],[-126,34],[-126,39],[-135,39]], 0, 8, 1.1);
  trigger.plate(STEEL, [[-130,20],[-125,17],[-122,17],[-121,19],[-128,26],[-133,25]], 0, 7, 1.22);
  trigger.rod(STEEL, "z", -123.3, 18.4, 0, 7.1, 2.3, 0, 16);
  const receiver = body.finish(compact ? "Compact 9 mm" : "M4A1", material);
  const print = typeof document === "undefined" ? null : inspectionMarks(id);
  if (print) receiver.add(print);
  const mag = magazine(compact).finish("Box magazine", material);
  // The magazine walls rake forward below the well. Shearing the geometry
  // preserves the level floorplate and keeps the final stroke vertical.
  if (!compact) mag.geometry.applyMatrix4(new Matrix4().makeShear(0, 0, -.225, 0, 0, 0));
  const topRound = cartridges(compact).finish("Top round", material);
  mag.add(topRound);
  const parts = {
    receiver, mag, topRound, bolt: bolt.finish("Carrier", material), trigger: trigger.finish("Shoe", material),
  };
  const release = compact ? null : boltRelease(material);
  if (release) receiver.add(release);
  return {
    ...parts, material, release,
    dispose() {
      for (const part of Object.values(parts)) {
        part.removeFromParent();
        part.geometry.dispose();
      }
      release?.geometry.dispose();
      material.map?.dispose();
      material.dispose();
      print?.material.map?.dispose();
      print?.material.dispose();
      print?.geometry.dispose();
    },
  };
}

/** Fit original fastener centres and magazine stamping on the existing Slate
 * receiver. The sight shoe and hinge travel with the gun, never the bolt. */
export function makeSlateHardware() {
  const body = machinedParts();
  for (const [x, y] of [[-3.74, 51.98], [29.86, 70.74], [47.93, 70.26], [-174.37, 56.33], [-209.25, 69.93]] as const) {
    body.rod(SOOT, "z", x, y, -18.91, .51, 3.88, 0, 24, .13);
    body.rivet(PARKER, x, y, -18.93, 3.37, 1.8);
  }
  for (const [x, y] of [[-85.37, 49.14], [-68.62, 46.16], [-126.87, 41.31]] as const) {
    axle(body, x, y, -19.45, 3.85);
  }
  body.rod(INK, "z", -151, 60.8, -18.96, .8, 5.05, 0, 24);
  body.rod(STEEL, "z", -151, 60.8, -19.28, .69, 4.43, 0, 24, .23);
  body.rivet(LOWER, -151, 60.8, -19.59, 3.7, .68);
  body.box(INK, -30.1, 53.2, -18.83, 25.6, 9.5, .86, 2.35);
  body.box(SOOT, -30.1, 53.2, -19.24, 23.4, 7.8, .46, 2.45);
  body.box(LOWER, -30.1, 53.2, -19.47, 21.8, 6.42, .28, 2);
  for (const x of [-45.6, -17.5]) body.rod(GRAPHITE, "z", x, 60.8, -18.71, .2, 1.67, 0, 16, .08);
  // Fit a folded retaining clip to the rear cheek of the walnut. The
  // inside face follows the existing 18.17 mm shoulder, under the lip.
  body.plate(INK, [[57,48],[63,48],[65,54],[65,81],[64,86],[57,86]], -18.55, 1.55, .41);
  body.box(STEEL, 64.2, 67.2, -19.28, 1.51, 34.6, .65, .36);
  body.box(PARKER, 61, 86.38, -15.92, 7.1, 1.14, 6.35, .47);
  body.rivet(LOWER, 60.7, 62.7, -19.23, 1.83, .9);
  // Rear sight leaf. Keep the centre notch open.
  body.plate(GRAPHITE, [[40,101],[47,96],[75,97],[83,101],[82,109],[74,112],[44,110]], -9.17, 1.75, .57);
  body.plate(INK, [[44,101],[50,98],[75,99],[80,102],[78,107],[47,107]], -10.02, .52, .24);
  body.box(LOWER, 61, 110, -10.22, 26, 1.41, .82, .45, .052);
  axle(body, 73, 103.5, -10.49, 3.35);
  body.box(PARKER, 49, 119, -8.18, 8.9, 4.5, 3.2, .54);
  body.rod(INK, "z", 49, 123, -12.4, 1.7, 3.7, 0, 24);
  body.rivet(STEEL, 49, 123, -13.14, 2.55, .63);
  for (let i = 0; i < 5; i++) body.box(INK, 46 + 1.5 * i, 123, -13.72, .72, 4, .46, .22, .07);
  for (const side of [-1, 1]) {
    body.box(INK, 30.88, 126.5, 6.35 * side, 1, 4.5, 5.4, .45);
    body.box(PIN, 30.29, 127.4, 6.35 * side, .24, .95, 3.24, .09);
  }
  const mesh = body.finish("Slate captured hardware", machinedFinish());
  if (typeof document !== "undefined") mesh.add(inspectionMarks("ak47"));
  return mesh;
}
