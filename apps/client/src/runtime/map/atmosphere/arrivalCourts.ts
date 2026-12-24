import { textilesForSale } from "./merchantGoods";
import { CylinderGeometry, RingGeometry, SphereGeometry, TorusGeometry, Vector2, Vector3 } from "three";
import { box, tube, type Batches, type StreetAtmosphere, type Vec2 } from "./buildStreetAtmosphere";
import { bronze, cutStone, face, glaze, iron, limestone, ochre, stone, walnut, wood, type Face } from "./courtGeometry";
import { cascade } from "./courtGarden";
import { jug, oriel, plantedSill } from "./courtShops";
import { drape, indigo, madder, verdigris } from "./eastTextiles";
import { datePalm } from "./datePalm";

const lapis = "#24516b";
const celadon = "#39766a";
const ivory = "#fff0cb";
const cedar = "#af7340";
const gold = "#daaa59";

export function dressArrivals(data: StreetAtmosphere): StreetAtmosphere {
  const blocked = /AC_(A_S_GATE|A_NW_RETURN|B_N_HOUSE|B_N_POTTER|B_E_STORE|B_W_HOUSE|B_S_EAST)|METER_A_S_GATE|CABLE_B_S_WEST|CABLE_(A_S_GATE|A_NW_RETURN|A_NE_RETURN)/;
  const market = data.market!;
  const lantern = (x: number, z: number, inward: Vec2, mount: number) => ({
    id: "arrival-lamp-" + x + "-" + z, center: [x, z] as Vec2, inward, mountZ: mount,
    armM: 0.76, bottomAboveFloorM: mount - 1.12,
    lanterns: [{ outM: 0.76, chainM: 0.45, heightM: 0.67, radiusM: 0.181, glass: "#ffca66" }],
  });
  return {
    ...data,
    wallKit: data.wallKit.filter(k => !blocked.test(k.id)),
    decals: data.decals.filter(d => !blocked.test(d.id)),
    rooftop: data.rooftop.filter(r => !/ROOF_(A_S_GATE|A_NW_RETURN|A_NE_RETURN|B_N_HOUSE|B_N_POTTER|B_S_EAST)_/.test(r.id)),
    awnings: [
      ...data.awnings.filter(a => a.id !== "R8_AWNING_A_S_GATE-PRINCIPAL"),
      { id: "olive-merchant", center: [36.33, 14], inward: [0, -1], widthM: 4.1, depthM: 1.79,
        topZ: 3.59, frontZ: 2.931, valanceM: 0.228, color: "#9e4027", stripe: null, scallop: true },
      { id: "blue-store", center: [39, 4.65], inward: [-1, 0], widthM: 2.84, depthM: 1.313,
        topZ: 3.096, frontZ: 2.803, valanceM: 0.215, color: "#35627a", stripe: "#407284", scallop: true },
    ],
    market: {
      ...market,
      lanterns: [...market.lanterns,
        lantern(25.57, 0, [0, 1], 3.67), lantern(30.43, 0, [0, 1], 3.67),
        lantern(20.53, 14, [0, -1], 3.79)],
    },
  };
}

// A recessed fanlight with projecting archivolt. The dark screen and
// radial muntins sit behind the cut stones at both shallow service bays.
function fan(f: Face, x: number, sill: number, r: number, color: string) {
  const y = sill + 1.02;
  const arc = (radius: number) => Array.from({ length: 17 }, (_, i) => {
    const a = i * Math.PI / 16;
    return new Vector2(x + radius * Math.cos(a), y + radius * Math.sin(a));
  });
  f.add(wood, "#33231c", cutStone([new Vector2(x+r,sill), ...arc(r), new Vector2(x-r,sill)], 0.056).translate(0,0,0.03));
  f.add(stone, limestone, cutStone([...arc(r + 0.117), ...arc(r - 0.019).reverse()], 0.186, 0.008).translate(0,0,0.097));
  for (let j = 1; j <= 7; j++) {
    const a = j * Math.PI / 8;
    f.add(wood, cedar, box(r, 0.034, 0.04, r / 2).rotateZ(a).translate(x, y, 0.086));
  }
  for (const s of [-1,1]) {
    f.block(stone, limestone, 0.126, 1.025, 0.194, x + s*(r+0.051), sill+0.51, 0.1);
    for (let i=0; i<9; i++) f.add(wood, color, box(r-0.055, 0.109, 0.043)
      .rotateX(-0.42).translate(x+s*r*0.5, sill+0.073+i*0.108, 0.104));
  }
  f.block(wood, walnut, 0.059, 1.014, 0.093, x, sill+0.507, 0.092);
  f.block(stone, ivory, 2*r+0.38, 0.111, 0.255, x, sill-0.05, 0.129);
  f.block(stone, ochre, 2*r+0.32, 0.082, 0.215, x, y, 0.109);
}

function hood(f: Face, width: number, depth: number, planted: boolean, seed: number) {
  const n = Math.ceil(width / 1.72);
  for (let i=0; i<=n; i++) {
    const x = (i/n-0.5)*(width-0.53);
    f.block(wood, walnut, 0.113, 0.78, 0.14, x, -0.34, 0.065);
    f.block(wood, cedar, 0.139, 0.139, depth, x, -0.07, depth/2);
    f.add(wood, walnut, box(0.09, Math.hypot(depth * 0.76, 0.53), 0.09)
      .rotateX(Math.atan2(depth*0.76, 0.53)).translate(x, -0.399, depth*0.407));
  }
  f.block(wood, walnut, width, 0.15, depth, 0, 0.061, depth/2);
  f.block(wood, cedar, width+0.122, 0.064, depth+0.09, 0, 0.165, depth/2+0.045);
  for(let i=0; i<Math.floor(width/0.18); i++)
    f.block(wood, cedar, 0.068, 0.09, 0.105, (i+0.5)*0.18-width/2, 0.074, depth);
  if (planted) {
    f.block(stone, ochre, width-0.232, 0.196, 0.37, 0, 0.29, depth-0.15);
    cascade(f, 0, 0.42, depth+0.05, width-0.32, 0.937, seed, seed%2 === 0);
  }
}

// Studs and ring pulls follow the two differently sized existing recessed
// doors. All joinery stays behind the outer reveal.
function doors(f: Face, half: number, h: number, out: number) {
  for (const s of [-1,1]) {
    for (const dx of [0.063, half-0.067]) f.block(wood, cedar, 0.088, h, 0.095, s*dx, h/2, out);
    for (const y of [0.18,h*0.33,h*0.72,h-0.16]) {
      f.block(wood, cedar, half, 0.136, 0.1, half*s/2, y, out);
      f.block(iron, bronze, half-0.041, 0.068, 0.029, half*s/2, y, out+0.062);
      for (let i=0;i<5;i++) f.add(iron, gold, new SphereGeometry(0.025,6,4)
        .translate(s*(0.11+(half-0.22)*i/4),y,out+0.081));
    }
    f.add(iron, bronze, box(0.198,0.198,0.09).rotateZ(Math.PI/4).translate(s*0.244,1.403,out));
    f.add(iron, gold, new SphereGeometry(0.052,8,5).translate(s*0.244,1.4,out+0.073));
    f.add(iron, gold, new TorusGeometry(0.085,0.016,6,18).translate(s*0.244,1.32,out+0.102));
  }
}

function rosette(f: Face, x: number, y: number, r: number) {
  f.add(stone, ochre, new CylinderGeometry(r, r*1.1, 0.107, 12).rotateX(Math.PI/2).translate(x,y,0.054));
  f.add(glaze, lapis, new CylinderGeometry(r*0.86, r*0.885, 0.055, 24).rotateX(Math.PI/2).translate(x,y,0.119));
  f.add(iron, gold, new RingGeometry(r*0.745,r*0.803,32).translate(x,y,0.153));
  for (let i=0;i<8;i++) {
    const a=i*Math.PI/4;
    f.add(glaze, ivory, box(0.198*r,0.47*r,0.022,0,0.364*r,0).rotateZ(a).translate(x,y,0.153));
  }
  f.add(iron, gold, new SphereGeometry(r*0.179,10,6).translate(x,y,0.166));
}

// The west pier of Rug Gate has a 2.35 m wide blind plaster inset.
// A recessed public water niche anchors the unused vertical panel. Its
// half-bowl sits within the plinth and the original route stays clear.
function drinkingNiche(b: Batches) {
  const f = face(b, 18.65, 0, 77.94, [0, 1]);
  const arc = (r: number) => Array.from({ length: 17 }, (_, i) => {
    const t = i * Math.PI / 16;
    return new Vector2(r * Math.cos(t), 2.536 + r * Math.sin(t));
  });
  f.add(glaze, "#215456", cutStone([new Vector2(0.742,1.04), ...arc(0.742),
    new Vector2(-0.742,1.04)], 0.059).translate(0, 0, 0.034));
  f.add(stone, ivory, cutStone([...arc(0.946), ...arc(0.714).reverse()], 0.178, 0.009).translate(0, 0, 0.094));
  for (const side of [-1, 1]) {
    f.block(stone, limestone, 0.216, 1.527, 0.203, side * 0.828, 1.768, 0.103);
    f.block(stone, ochre, 0.31, 0.123, 0.244, side * 0.828, 2.497, 0.125);
    for (let i=0; i<7; i++) {
      f.add(glaze, i % 2 === 0 ? "#b58648" : limestone, box(0.105,0.105,0.034)
        .rotateZ(Math.PI / 4).translate(side * 0.576, 1.339 + i * 0.185, 0.068));
    }
  }
  rosette(f, 0, 2.589, 0.405);
  f.add(iron, gold, new CylinderGeometry(0.141,0.128,0.085,16).rotateX(Math.PI / 2).translate(0,1.583,0.105));
  f.add(iron, bronze, tube([new Vector3(0,1.582,0.114), new Vector3(0,1.566,0.23),
    new Vector3(0,1.47,0.265)], 0.032, 9));
  f.block(stone, ochre, 1.936, 0.123, 0.28, 0, 1.042, 0.149);
  f.add(stone, limestone, new CylinderGeometry(0.487,0.212,0.212,18).scale(1,1,0.584).translate(0,1.103,0.063));
  f.add(glaze, "#457a79", new CylinderGeometry(0.418,0.425,0.015,18).scale(1,1,0.579).translate(0,1.211,0.061));
  hood(face(b,18.65,4.434,77.94,[0,1]),2.133,0.965,false,7);
  f.block(stone, ochre, 2.071, 0.185, 0.189, 0, 0.896, 0.155);
  for (const side of [-1,1]) {
    f.block(stone, limestone, 0.286, 0.81, 0.218, side * 0.784, 0.404, 0.167);
    f.block(stone, ochre, 0.373, 0.127, 0.261, side * 0.784, 0.065, 0.159);
  }
  const high = face(b,18.65,5.39,77.94,[0,1]);
  fan(high, 0, 0.214, 0.563, celadon);
  high.block(stone, limestone, 2.334, 0.112, 0.26, 0, 2.286, 0.114);
}

function exchange(b: Batches) {
  const f = face(b,28,0,0,[0,1]);
  doors(f,1.37,2.858,-0.156);
  // Carved ablaq returns follow the existing pointed timber opening.
  for (const side of [-1, 1]) {
    function point(t: number, r: number) {
      return new Vector2(side * (1 - t) * (1.48 + r),
        3.061 + 1.203 * t + 0.12 * Math.sin(t * Math.PI) + r * t);
    }
    for (let i = 0; i < 8; i++) {
      const a = (i + 0.036) / 8, e = (i + 0.964) / 8;
      const thickness = 0.312 - 0.188 * e;
      f.add(stone, i % 2 ? "#c08453" : ivory, cutStone([point(a,0), point(e,0),
        point(e,thickness), point(a,thickness+0.023)],0.212,0.006).translate(0,0,0.119));
    }
    for (const x of [1.482, 1.641]) {
      f.add(stone, limestone, new CylinderGeometry(0.076,0.085,2.66,10).translate(side*x,1.551,0.186));
    }
    for (const h of [0.131,2.903]) f.block(stone,ochre,0.39,0.17,0.281,side*1.571,h,0.142);
    f.block(stone,ivory,0.443,0.083,0.298,side*1.571,3.015,0.149);
  }
  // The two niches and original columns determine the rhythm of the lintel.
  for (const side of [-1,1]) {
    const x = side*1.49;
    f.block(stone, limestone, 0.297, 2.941, 0.149, side * 1.575, 1.477, 0.074);

    const path=Array.from({length:13},(_,i)=>new Vector3(x*(1-i/12),3.061+1.203*i/12+0.12*Math.sin(i*Math.PI/12),0.118));
    f.add(stone,limestone,tube(path,0.108,8));
    rosette(f,side*2.082,2.229,0.354);
    plantedSill(face(b,28+side*4.55,5.83,0,[0,1]),side===1?404:311,side===1);
  }
  // The old gate had a bare horizontal band under the roof truss.
  // Its narrow glazed strip terminates inside the struts.
  for (const side of [-1, 1]) f.block(wood, walnut, 0.769, 0.219, 0.118, side*0.69, 4.49, 0.061);
  for (let j = -4; j <= 4; j++) {
    if (Math.abs(j) < 2) continue;
    f.add(glaze, j % 2 ? celadon : ivory, box(0.129,0.129,0.041)
      .rotateZ(Math.PI / 4).translate(j*0.227,4.49,0.132));
  }
  // Deep enclosed upper balcony, supported off the existing beam.
  oriel(face(b,28,6.173,0,[0,1]),4,1.012);
  f.block(stone,limestone,7.08,0.174,0.342,0,5.4,0.17);
  f.block(glaze,celadon,6.94,0.071,0.202,0,5.521,0.109);
  for(const x of [-4.66,4.66]) {
    const crown=face(b,28+x,10.96,-1.32,[0,1]);
    crown.block(stone,ochre,1.72,1.24,1.7,0,0.62,0);
    crown.block(stone,limestone,1.895,0.18,1.856,0,1.32,0);
    for (let j=-2;j<=2;j++) crown.block(wood, bronze,0.131,0.59,0.025,j*0.277,0.858,0.851);
    crown.add(stone,ivory,new SphereGeometry(0.824,20,10,0,Math.PI*2,0,Math.PI/2).translate(0,1.407,0));
    crown.add(iron,gold,new CylinderGeometry(0.018,0.094,0.495,8).translate(0,2.374,0));
  }
}

// Herb and olive stalls mark the two sides of the southern arrival.
export function buildSouthCourt(b: Batches) {
  exchange(b);
  const niche = face(b, 23.45, 1.1, 0, [0, 1]);
  for (const side of [-1,1]) jug(niche, side * 0.384, 0, -0.094, 0.367, side > 0 ? ivory : lapis, false);
  jug(niche, 0, 0, -0.092, 0.642, celadon, true);
  niche.block(wood, walnut, 1.514, 0.132, 0.286, 0, 1.124, -0.144);
  for (let i = 0; i < 4; i++) jug(niche, (i - 1.5) * 0.339, 1.19, -0.121, 0.254 + i * 0.032, "#b96935", i % 2 === 1);

  const w = face(b,19,0,14,[0,-1]);
  fan(w,0,0.92,0.66,celadon);
  oriel(face(b,19,4.024,14,[0,-1]),2,0.991);
  cascade(w,-0.19,6.479,1.275,1.903,1.213,227,false);
  w.block(stone, ochre,2.118,0.243,0.533,0,6.451,0.982);
  const olive = face(b,36.15,0,14,[0,-1]);
  for (const side of [-1,1]) {
    fan(olive,side*0.739,0.963,0.537,celadon);
    olive.block(stone,limestone,0.185,3.315,0.181,side*1.939,1.659,0.096);
    olive.block(stone,ochre,0.247,0.212,0.251,side*1.939,3.349,0.128);
  }
  olive.block(stone,limestone,4.1,0.13,0.331,0,3.492,0.162);
  hood(face(b,36,6.68,14,[0,-1]),3.168,0.92,true,231);
  // Alternating cut stones return around the Spice Street corners.
  for (const side of [-1, 1]) {
    const quoin = face(b, side > 0 ? 33.134 : 20.856, 0, 14, [0,-1]);
    for (let j=0;j<13;j++) quoin.block(stone, j % 4 ? limestone : ochre, j % 2 ? 0.305 : 0.387,
      0.473, j % 2 ? 0.153 : 0.134, 0,0.242+j*0.479,0.062);
    for (const y of [0.183, 3.33, 6.24]) quoin.block(stone, ivory, 0.486,0.137,0.229,0,y,0.116);
  }
  plantedSill(face(b,36.77,4.13,0,[0,1]),32,true);
  plantedSill(face(b,17,4.134,6.5,[1,0]),38,false);
  hood(face(b,17,6.252,4.05,[1,0]),6.422,1.015,true,324);
  oriel(face(b,39,4.346,4.91,[-1,0]),3,0.896);
  // Samples suspended inside the recessed dyer's window, behind the grille.
  const dyer = face(b,39,0,4.69,[-1,0]);
  dyer.block(wood, cedar, 2.314, 0.06, 0.07, 0, 2.403, -0.348);
  for (const side of [-1, 1]) dyer.block(iron, bronze, 0.028, 0.453, 0.038, side*0.874, 2.611, -0.348);
  for (let i=0; i<4; i++) drape(dyer, (i-1.5)*0.462, 2.397, -0.326, 0.427, i%2?1.033:0.821, [indigo, madder, "#bc863d", verdigris][i]!);
  datePalm(b,35.74,10.38,15.08,23,2.24);
}

// Rose plaster and a crenellated parapet distinguish the north end. The
// pierced balcony, shutters and existing shop openings stay in view.
export function buildNorthCourt(b: Batches) {
  drinkingNiche(b);
  // An awning above the old exit pier shades the water point. A
  // contrasting tile course caps its blank attic panel.
  const pier = face(b,18.65,0,77.94,[0,1]);
  pier.block(stone, limestone, 2.674, 0.134, 0.311, 0, 8.725, 0.12);
  for (let j = -6; j <= 6; j++) {
    pier.block(glaze, j % 2 ? celadon : "#ce994e", 0.179, 0.115, 0.121, j * 0.186, 8.583, 0.058);
  }
  const house=face(b,27.65,0,92,[0,-1]);
  doors(house,0.648,1.963,-0.316);
  for (const s of [-1,1]) {
    house.block(stone,limestone,0.159,1.96,0.175,s*0.756,0.98,0.092);
    house.block(stone,ochre,0.22,0.121,0.256,s*0.756,1.95,0.133);
    house.add(stone,limestone,tube([new Vector3(s*0.757,1.992,0.106),new Vector3(s*0.446,2.49,0.106),new Vector3(0,2.963,0.106)],0.082,7));
    plantedSill(face(b,27.65+2.10*s,4.016,92,[0,-1]),99+s,s<0);
    for (const x of [1.79,2.54]) house.block(stone,ivory,0.071,1.975,0.116,x*s,8.316,0.055);
  }
  hood(face(b,27.65,6.345,92,[0,-1]),3.46,1.205,true,824);
  rosette(house,0,8.63,0.648);
  house.block(stone,limestone,6.34,0.17,0.272,0,9.682,0.123);
  house.block(glaze,lapis,6.215,0.085,0.195,0,9.813,0.09);
  house.block(stone,ochre,6.43,0.24,0.408,0,10.817,0.191);
  for(let i=-5;i<=5;i++){
    const merlon = cutStone([new Vector2(-0.191,0),new Vector2(0.191,0),new Vector2(0.19,0.298),
      new Vector2(0.097,0.412),new Vector2(0,0.609),new Vector2(-0.097,0.412),new Vector2(-0.19,0.298)],0.341,0.014);
    house.add(stone,limestone,merlon.translate(i*0.56,10.925,0));
  }
  hood(face(b,33.5,6.285,92,[0,-1]),4.465,1.171,true,473);
  oriel(face(b,39,4.048,83.52,[-1,0]),2,0.842);
  plantedSill(face(b,39,3.933,90.2,[-1,0]),65,false);
  hood(face(b,17,6.12,83.6,[1,0]),3.99,0.86,true,621);
  hood(face(b,17,4.759,89.081,[1,0]),4.518,0.97,true,45);
  const potter=face(b,20.676,0,92,[0,-1]);
  for (let i=0; i<4; i++) jug(potter, -0.680+i*0.45,0.94,-0.021,[0.408,0.52,0.34,0.456][i]!,
    [lapis,"#be622e",celadon,ivory][i]!,i%2===1);
  for (let i = 0; i < 3; i++) jug(potter, -0.505 + 0.503 * i, 0.94, -0.359,
    [0.679, 0.542, 0.591][i]!, [ivory, lapis, "#c47638"][i]!, i !== 2);
  hood(face(b,20.708,6.204,92,[0,-1]),4.257,1.099,true,384);
  const linen = face(b,39,0,90.2,[-1,0]);
  textilesForSale(face(b,39,0.94,90.2,[-1,0]), "linen");
  linen.block(wood, walnut, 1.861, 0.069, 0.06, 0, 2.32, -0.225);
  for (const s of [-1,1]) linen.block(iron, bronze, 0.023, 0.48, 0.032, s*0.796, 2.56, -0.225);
  for (let i=0; i<3; i++) drape(linen, (i-1)*0.513, 2.319, -0.231, 0.461, i===1?0.495:0.593, [lapis, "#9c482a", celadon][i]!);
  datePalm(b,20.36,10.08,93.17,5,2.526);
  plantedSill(face(b,37.65,4.135,78,[0,1]),63,true);
}
