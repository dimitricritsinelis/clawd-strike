import { BufferGeometry, Float32BufferAttribute, MathUtils, Vector3, type MeshStandardMaterial, type SkinnedMesh, type Vector2 } from "three";
import { fitExtremities } from "./UniformGeometry";

type Point = [number, number, number];
type Profile = [height: number, depth: number, width: number, shade?: number];
type Bone = string | [string, string, number];
const { cos, sin, PI } = Math;
const { smoothstep, lerp } = MathUtils;
const signPow = (x: number, power: number) => Math.sign(x) * Math.pow(Math.abs(x), power);

// Swatches from wardrobe.py in atlas pixels. Last component selects the
// dye. The low four bits of fabric hold baked shadow under hems and straps.
const fabrics = {
  shirt: [1716, 3356, 132, 1], roll: [1716, 3356, 132, 2], canvas: [1716, 3356, 132, 3],
  tape: [418, 782, 78, 4], hide: [2496, 452, 72, 5], scarf: [1716, 3356, 132, 6],
  skin: [296, 1384, 14, 7], face: [296, 1384, 14, 8], hair: [1716, 3356, 132, 9],
  brass: [136, 1448, 14, 10], edge: [2278, 1830, 74, 11], flag: [2136, 172, 128, 12],
  iron: [216, 1384, 14, 13], webbing: [418, 782, 78, 14], twill: [1716, 3356, 132, 15],
  // The brass swatch and sleeve chart are far apart. Share a selector
  // so the cloth still fits in the same byte as its occlusion gradient.
  sleeve: [1716, 3356, 132, 10],
} as const;
type Fabric = keyof typeof fabrics;

// Coordinates are millimetres in the donor's rifle-ready pose, +X forward.
// Build the new upper body once per LOD. All panels share the Raider atlas,
// bone palette and material, including the slung bag and rolled sleeves.
class Scout {
  private readonly points: number[] = [];
  private readonly uv: number[] = [];
  private readonly joints: number[] = [];
  private readonly weights: number[] = [];
  private readonly indices: number[] = [];
  private readonly fabric: number[] = [];
  private readonly seams: [number, number][] = [];
  private readonly fine: boolean;
  private readonly bones: string[];

  constructor(private readonly mesh: SkinnedMesh) {
    this.fine = mesh.name === "Raider_High";
    this.bones = mesh.skeleton.bones.map(b => b.name);
  }

  private vertex(p: Point, bone: Bone, material: Fabric, u: number, v: number, shade = 1): number {
    const [x, y, r, dye] = fabrics[material];
    this.points.push(p[0] * .001, p[1] * .001, p[2] * .001);
    this.uv.push((x + r * (2 * u - 1)) / 4096, (y + r * (1 - 2 * v)) / 4096);
    this.fabric.push(dye * 16 + Math.round(15 * MathUtils.clamp(shade, 0, 1)));
    const [a, b, t] = typeof bone === "string" ? [bone, bone, 0] as const : bone;
    const first = this.bones.indexOf(a), second = this.bones.indexOf(b);
    if (first < 0 || second < 0) throw new Error("Missing scout joint " + a + "/" + b);
    this.joints.push(...(t > .5 ? [second, first] : [first, second]), 0, 0);
    this.weights.push(Math.max(t, 1 - t), Math.min(t, 1 - t), 0, 0);
    return this.fabric.length - 1;
  }

  private grid(rows: number, n: number, sample: (row: number, u: number, v: number) => number, closed = true): void {
    let previous: number[] = [];
    for (let i = 0; i < rows; ++i) {
      const ring: number[] = [];
      for (let j = 0; j <= n; ++j) {
        const index = sample(i, j / n, i / (rows - 1));
        if (j && i) this.indices.push(previous[j - 1]!, ring[j - 1]!, index, previous[j - 1]!, index, previous[j]!);
        ring.push(index);
      }
      if (closed) this.seams.push([ring[0]!, ring[n]!]);
      previous = ring;
    }
  }

  // The soft edges of the pouches, straps, loops and metal fittings all
  // follow a bevelled cross-section swept along their centre line.
  private tube(path: Point[], axis: Point, width: number, height: number, material: Fabric,
    bone: Bone, power = .48, count = this.fine ? 8 : 4): void {
    const points = path.map(p => new Vector3(...p));
    const tangent = new Vector3(), a = new Vector3(), b = new Vector3(), point = new Vector3();
    const cap = this.fine ? .8 : .96;
    this.grid(path.length + 2, count, (i, u, v) => {
      const k = MathUtils.clamp(i - 1, 0, path.length - 1);
      tangent.subVectors(points[Math.min(k + 1, path.length - 1)]!, points[Math.max(k - 1, 0)]!).normalize();
      b.crossVectors(a.set(...axis), tangent).normalize();
      a.crossVectors(tangent, b);
      const angle = 2 * PI * u + PI / 4, scale = !i || i > path.length ? .001 : cap;
      point.copy(points[k]!).addScaledVector(a, width * .5 * scale * signPow(cos(angle), power))
        .addScaledVector(b, height * .5 * scale * signPow(sin(angle), power));
      return this.vertex(point.toArray(), bone, material, u, v, !k ? .68 : 1);
    });
  }

  private torso(): void {
    const cuts: Profile[] = this.fine ? [
      [847, 151, 186, .36], [866, 212, 236, .5], [882, 227, 237, .94], [903, 214, 236, .77],
      [910, 197, 222, .43], [926, 216, 228, .8], [953, 206, 220, .71], [966, 188, 219, .35],
      [1028, 175, 209, .42], [1044, 186, 219, .68], [1057, 187, 217], [1076, 168, 211, .67],
      [1095, 165, 206, .5], [1131, 162, 209, .54], [1180, 164, 217, .68], [1242, 168, 230, .8],
      [1294, 171, 240], [1356, 175, 246], [1400, 165, 249], [1455, 154, 239],
      [1483, 144, 217], [1506, 137, 194], [1525, 121, 142, .7], [1533, 89, 98, .53], [1539, 1, 1, .3],
    ] : [[845, 151, 186, .36], [881, 229, 237], [963, 197, 218, .43], [1048, 189, 217, .87],
    [1100, 166, 209, .51], [1225, 167, 230, .71], [1356, 175, 246], [1455, 154, 239],
    [1506, 137, 194], [1533, 89, 98, .58], [1539, 1, 1, .3]];
    // The spine rotates toward the support arm. Cut each shoulder seam
    // along the diagonal between the actual upper arm pivots.
    const cut = (height: number, angle: number, depth: number, width: number, extra = 0): Point => {
      const t = smoothstep(height, 905, 1510);
      const c = cos(angle), s = sin(angle), twist = .22 + .22 * t;
      const crease = sin(7 * angle + .013 * height) + .49 * sin(13 * angle - .017 * height);
      const rumple = sin(8 * s + height * .047 + 1.7 * c) * sin(3 * angle - .027 * height);
      const fold = 8 * crease * (1 - .32 * t) + 8 * rumple * (1 - smoothstep(height, 1280, 1450));
      // Taper the centre ring into the scarf. Carrying full-height folds
      // to the very last row poked two sharp points out behind the neck.
      const collar = smoothstep(height,1517,1539);
      const margin = fold*(1-collar) + extra;
      const x = signPow(c, .84) * (depth + margin), z = signPow(s, .84) * (width + margin);
      return [lerp(-34, 68, t) + 30*collar + cos(twist) * x - sin(twist) * z,
      height + (1 - t) * (17 * s + 10 * sin(4 * angle + .009 * height)) + t * (6 * s - 6 * c)*(1-collar),
      lerp(-45, 5, t) + 26*collar + sin(twist) * x + cos(twist) * z];
    };
    const joint = (y: number): Bone => y < 1050 ? ["Pelvis", "Spine", smoothstep(y, 935, 1050)]
      : ["Spine", "Chest", smoothstep(y, 1080, 1320)];
    this.grid(cuts.length, this.fine ? 40 : 11, (i, u, v) => {
      const [y, d, w, shade] = cuts[i]!;
      const angle = 2 * PI * (u - .5);
      const grad = (shade ?? 1) * (.87 + .13 * cos(5 * angle + v * 25));
      return this.vertex(cut(y, angle, d, w), joint(y), "shirt", u, v, grad);
    });
    // Follow the shirt surface across the waist, over each shoulder and
    // down to a single asymmetric anchor on the opposite hip.
    const surface = (y: number, angle: number, extra: number): Point => {
      const row = cuts.findIndex(([h]) => h >= y);
      const [low, d0, w0] = cuts[row - 1]!, [high, d1, w1] = cuts[row]!;
      const t = (y - low) / (high - low);
      return cut(y, angle, lerp(d0, d1, t), lerp(w0, w1, t), extra);
    };
    this.grid(this.fine ? 7 : 4, this.fine ? 36 : 12, (i, u, v) => {
      const y = 966 + MathUtils.clamp((v - .16) * 1.5, 0, 1) * 66;
      const [x, h, z] = surface(y, 2 * PI * u, v < .1 || v > .9 ? -17 : (this.fine ? 18 : 28));
      return this.vertex([x, h + 10 * sin(2 * PI * u) - 4 * cos(2 * PI * u), z], joint(y), "hide", u, v, i === 0 ? .56 : 1);
    });
    if (this.fine) {
      // The shirt placket follows the same curve as the front seam, with
      // a folded collar above it. Hide its ends under the scarf and belt.
      const path = [1020, 1050, 1125, 1180, 1242, 1294, 1356, 1400, 1455, 1480];
      this.grid(path.length, 4, (i, u, v) => {
        const y = path[i]!;
        return this.vertex(surface(y, (u - .5) * .183 - .18, 9 - 11 * Math.abs(2 * u - 1)), joint(y), "shirt", u, v,
          (u === 0 || u === 1) ? .32 : .77);
      }, false);
      for (const y of [1255, 1342, 1419]) {
        const p = surface(y, -.18, 9);
        this.tube([p, [p[0] + 7, p[1], p[2]]], [0, 1, 0], 21, 21, "iron", joint(y), 1, 6);
      }
      // Left collar turned over, right collar caught below the sling.
      this.tube([[181, 1496, -88], [218, 1487, -54], [239, 1441, -12], [227, 1411, 19]],
        [1, 0, 0], 22, 79, "shirt", "Chest");
      this.tube([[146, 1516, 141], [177, 1496, 119], [208, 1463, 99], [211, 1424, 88]],
        [1, 0, 0], 21, 71, "shirt", "Chest");
    }
    for (const side of [-1, 1]) {
      const path = this.fine ? [1014, 1060, 1125, 1170, 1225, 1291, 1356, 1403, 1455, 1483, 1503, 1517]
        : [1014, 1060, 1225, 1356, 1455, 1517];
      const across = side > 0;
      for (const back of [false, true]) {
        this.grid(path.length, this.fine ? 5 : 2, (i, u, v) => {
          const y = path[i]!;
          const a = lerp(across ? -.85 : -.9, side * (across ? .93 : .86), smoothstep(y, 1030, 1480));
          const inset = i === 0 || i === path.length - 1 ? -16 : 0;
          const bearing = back ? PI - a : a;
          const delta = (u - .5) * (across ? .4 : .26);
          const p = surface(y, bearing + delta, 13 + (across ? 7 : 0) - 8 * Math.abs(2 * u - 1) + inset);
          return this.vertex(p, joint(y), across ? "edge" : "tape", u, v, Math.abs(u - .5) > .46 ? .55 : 1);
        }, false);
      }
    }
  }

  private arm(right: boolean): void {
    const side = right ? "_R" : "_L";
    const upper = "UpperArm" + side, lower = "Forearm" + side;
    const shoulder = right ? new Vector3(-25, 1465, 205) : new Vector3(166, 1464, -195);
    const elbow = right ? new Vector3(75, 1285, 352) : new Vector3(438, 1273, -38);
    // Centre the final ring on grip.py's wrist closure, not the palm pivot.
    const wrist = right ? new Vector3(265, 1423, 246) : new Vector3(605, 1376, 141);
    const profile: Profile[] = this.fine ? [
      [-.42, .1, .1, .53], [-.36, 53, 54, .64], [-.25, 83, 80], [-.11, 102, 100], [.08, 109, 103],
      [.19, 104, 96], [.38, 98, 91], [.49, 90, 84, .8], [.54, 89, 83], [.59, 76, 71, .56],
      [.61, 91, 84], [.67, 89, 84, .89], [.69, 80, 78, .48], [.71, 91, 85], [.79, 85, 79, .94], [.81, 78, 75, .69], [.83, 55, 54, .36],
    ] : [[-.36, .1, .1], [-.23, 91, 86], [.12, 105, 99], [.5, 91, 84], [.75, 91, 86], [.84, 47, 47, .36]];
    const axis = new Vector3().subVectors(elbow, shoulder).normalize();
    const a = new Vector3(), b = new Vector3(), p = new Vector3();
    const frame = (dir: Vector3) => {
      b.crossVectors(a.set(0, 1, 0), dir).normalize();
      a.crossVectors(dir, b).normalize();
    };
    frame(axis);
    this.grid(profile.length, this.fine ? 20 : 8, (i, u, v) => {
      const [t, w, h, shade] = profile[i]!;
      const angle = 2 * PI * u, fold = smoothstep(t, -.4, .2) * (6 * sin(5 * angle + t * 9) + 4 * cos(7 * angle - t * 7));
      const roll = smoothstep(t, .42, .62);
      const k = t + smoothstep(t, -.4, .18) * ((this.fine ? .042 : .018) * sin(3 * angle + t * 7) * (1 - .76 * roll)
        + t * (.051 * cos(angle + 1.3) - (right ? .002 : .093))) + .024 * roll * cos(2 * angle - .8);
      p.lerpVectors(shoulder, elbow, k).addScaledVector(a, (w + fold) * cos(angle)).addScaledVector(b, (h + fold) * sin(angle));
      const shift = 1 - smoothstep(t, -.06, .51);
      p.y -= 33 * shift;
      p.z += (right ? -1 : 1) * 18 * shift;
      const bone: Bone = ["Shoulder" + side, upper, smoothstep(t, -.27, .43)];
      return this.vertex(p.toArray(), bone, "sleeve", u, v, shade);
    });
    // Stitched unit flash on the outside of the right sleeve.
    if (right) {
      this.grid(this.fine ? 5 : 3, this.fine ? 8 : 4, (_i, u, v) => {
        const angle = -.61 + 1.05 * (u - .5);
        const t = .19 + v * .26;
        const radius = lerp(111, 103, v) - 6 * Math.abs(u - .5) + 5 * sin(5 * angle + t * 9) + 3 * cos(7 * angle - t * 7);
        p.lerpVectors(shoulder, elbow, t).addScaledVector(a, radius * cos(angle)).addScaledVector(b, (radius - 5) * sin(angle));
        const shift = 1 - smoothstep(t, -.06, .51);
        p.y -= 33 * shift;
        p.z -= 18 * shift;
        return this.vertex(p.toArray(), ["Shoulder" + side, upper, smoothstep(t, -.27, .43)], "flag", u, v);
      }, false);
    }
    // Bare elbow, flexor mass and the two tapering tendons at the wrist.
    const skin: Profile[] = this.fine ? [
      [.55, 45, 44, .4], [.73, 66, 66, .52], [.84, 63, 57, .81], [.93, 56, 51], [1, 52, 49], [1.07, 52, 50],
      [1.16, 55, 51], [1.26, 57, 52], [1.38, 54, 50], [1.55, 46, 44], [1.71, 40, 38],
      [1.85, 40, 38], [1.94, 38, 37, .66], [2.04, 34, 32, .48],
    ] : [[.6, 50, 47, .4], [.81, 60, 56], [.91, 59, 55], [1, 61, 58], [1.10, 63, 56], [1.26, 67, 62], [1.55, 52, 49], [1.9, 38, 36], [2.05, 32, 30, .54]];
    const forward = new Vector3().subVectors(wrist, elbow).normalize();
    // Keep one continuous bend plane. Reprojecting world up for every
    // cross-section twists the inside of the elbow during a radio call.
    const bend = new Vector3().crossVectors(axis, forward).normalize();
    const dir = new Vector3(), crease = new Vector3();
    this.grid(skin.length, this.fine ? 24 : 8, (i, u, v) => {
      const [t, w, h, shade] = skin[i]!;
      const mix = smoothstep(t, .68, 1.35);
      dir.lerpVectors(axis, forward, smoothstep(t, .64, 1.36)).normalize();
      b.copy(bend);
      a.crossVectors(dir, b);
      if (t <= 1) p.lerpVectors(shoulder, elbow, t);
      else p.lerpVectors(elbow, wrist, t - 1);
      const angle = 2 * PI * u;
      // Round the olecranon but preserve the crease on the inside.
      const fillet = Math.max(0, .34 - Math.abs(t - 1));
      crease.subVectors(forward, axis).multiplyScalar((right ? 151 : 173) * fillet * fillet);
      p.add(crease);
      const flex = sin(3 * angle + .9 * t) * 1.5 + .84 * sin(6 * angle + .1 * t);
      const forearm = smoothstep(t,.99,1.26)*(1-smoothstep(t,1.57,1.85));
      const extensor = Math.max(0,cos(angle-.61-.66*(t-1)))**3 * forearm;
      const tendon = Math.max(0,cos(2*angle+.37))**5 * smoothstep(t,1.37,1.77);
      // The olecranon and the ridge of the ulna form a firm outside edge.
      // Keep the softer inside of the elbow clear when the arm folds up.
      const point = Math.max(0,cos(angle))**6 * Math.exp(-((t-1)**2)/.009);
      const fold = Math.max(0,-cos(angle))**2 * Math.exp(-((t-1-.04*sin(angle))**2)/.008);
      const ridge = Math.max(0,cos(angle+.34))**8 * forearm;
      const taper = 1 - .04*forearm - .19*fold + .17*extensor + .07*tendon + .24*point + .085*ridge;
      const underCuff = smoothstep(t,right ? .71 : .62,right ? .95 : .85);
      const wristShadow = smoothstep(t,right ? 1.72 : 1.39,right ? 1.92 : 1.54);
      p.addScaledVector(a, (w + flex) * taper * cos(angle)).addScaledVector(b, (h + flex) * taper * sin(angle));
      return this.vertex(p.toArray(), t < 1.55 ? [upper, lower, mix] : [lower, "Hand" + side, smoothstep(t, 1.64, 1.92)], "skin", u, v,
        (shade??1)*(1-.39*fold)*(.58+.42*underCuff)*(1-.42*wristShadow)*(.95+.09*extensor));
    });
    if (!this.fine) {
      // The coarse donor glove omits the binding from grip.py.
      frame(forward);
      this.grid(4, 6, (i, u, v) => {
        const r = (right ? 60 : 51) - (i === 0 || i === 3 ? 26 : 0);
        p.copy(wrist).addScaledVector(forward, 45 * (v - .6))
          .addScaledVector(a, r * cos(2 * PI * u)).addScaledVector(b, r * sin(2 * PI * u));
        return this.vertex(p.toArray(), "Hand" + side, "hide", u, v);
      });
    }
    if (!right) {
      frame(forward);
      const wrap = this.fine ? [1.49, 1.54, 1.58, 1.62, 1.67, 1.71, 1.77, 1.83] : [1.49, 1.59, 1.75, 1.83];
      this.grid(wrap.length, this.fine ? 14 : 8, (i, u, v) => {
        const angle = 2 * PI * u, t = wrap[i]! + .027 * sin(angle + v * 5);
        const r = lerp(57, 46, v) + (i % 2) * 3 - (!i || i === wrap.length - 1 ? 14 : 0);
        p.lerpVectors(elbow, wrist, t - 1).addScaledVector(a, r * cos(angle)).addScaledVector(b, r * sin(angle));
        return this.vertex(p.toArray(), [lower, "Hand" + side, smoothstep(t, 1.64, 1.92)], "edge", u, v, i % 2 ? .86 : .59);
      });
    }
  }

  private head(): void {
    const head = "Head";
    // The eye sockets recede behind the brow and bridge. The kerchief
    // catches the bridge at its highest point and droops at the temples.
    const face: Profile[] = this.fine ? [
      [1521, 41, 37, .32], [1558, 83, 66], [1588, 103, 82], [1602, 107, 87], [1610, 106, 87],
      [1615, 104, 86], [1618, 104, 86], [1621, 104, 86], [1625, 104, 86], [1628, 104, 86],
      [1635, 107, 87], [1641, 108, 86], [1653, 108, 85], [1677, 106, 84, .58], [1701, 93, 79, .48],
    ] : [[1523, 40, 38], [1588, 105, 83], [1618, 104, 86], [1646, 110, 86], [1701, 94, 79, .54]];
    this.grid(face.length, this.fine ? 48 : 18, (i, u, v) => {
      const [y, d, w, shade] = face[i]!;
      // Spend the ring on the visible part of the face under the brim.
      const az = 2 * u - 1;
      const angle = this.fine ? az + Math.sign(az) * (PI - 1) * az ** 8 : az * PI;
      const c = cos(angle), s = sin(angle);
      const nose = Math.max(c, 0) ** 55 * (5 + 19 * (1 - smoothstep(y, 1591, 1632)));
      const z = 111 + w*s + 12*c - 25*(1-smoothstep(y,1535,1580));
      const eye = Math.abs(z-123)-34;
      const socket = Math.exp(-((eye/28)**2)) * smoothstep(c,.55,.78);
      const brow = Math.exp(-(((y-1635)/7)**2));
      const cheek = Math.exp(-(((y-1605)/10)**2));
      const hollow = Math.exp(-(((y-1621)/12)**2));
      const globe = Math.exp(-((eye/15)**2)) * Math.exp(-(((y-1621)/6)**2));
      const lid = y === 1625 ? 2.7 : y === 1618 ? 1.6 : 0;
      // Seat the eyelids inside the rim of the orbit, sloping up towards
      // the temple. Keep the lid and eye paint centred on the same arc.
      const depth = 226+d*signPow(c,.72)+nose+socket*(9*brow + 6*cheek - 12*hollow + 9*globe + lid);
      const lift = socket * (.13*eye + brow*(.14*eye - .006*eye*eye) - lid*eye*eye*.003);
      const tuck = 1 - smoothstep(c,.08,.45);
      return this.vertex([depth + 6*tuck,y+lift,z - 5*s*tuck],head,"face",u,v,
        (shade??1)*(.25+.75*smoothstep(c,.24,.66)));
    });
    // Short curls fill the nape and meet the bandanna behind the ears.
    const hair: Profile[] = [[1546, 66, 53], [1564, 91, 78], [1612, 118, 100], [1655, 124, 104], [1700, 110, 96]];
    this.grid(hair.length, this.fine ? 30 : 8, (i, u, v) => {
      // Turn the cut edge into the temples. The first and last columns
      // used to end in midair, showing the street through the sideburns.
      const edge = Math.min(u, 1-u);
      const [y, d, w] = hair[i]!, a = 1.04 + u * (2 * PI - 2.08), tuft = 4 * cos(15 * a + 5 * v);
      const inset = 25 * (1 - smoothstep(edge, 0, .032));
      return this.vertex([220 + (d + tuft - inset) * cos(a), y + tuft,
        111 + (w + tuft - inset) * sin(a) + 12 * cos(a) - 23 * (1 - smoothstep(y, 1540, 1590))], head, "hair", u, v);
    }, false);
    if (this.fine) for (const side of [-1, 1]) {
      // Roll the helix over the ear insert. The lobe touches the scarf,
      // while the top of the ear sweeps back into the hair.
      const ear = [[.68,82,.39],[1,99,.77],[.95,109,1],[.74,111,.95],[.63,104,.50],[.06,103,.38]] as const;
      this.grid(ear.length,14,(i,u,v)=>{
        const [r,w,dye] = ear[i]!, a = -side*2*PI*u;
        const across = r*cos(a), rise = r*sin(a);
        return this.vertex([229+16*across*(1+.29*rise)-7*rise,1610+26*rise,
          111+side*(w+4*rise-3*across)],head,"skin",u,v,dye);
      });
      this.tube([[230, 1606, 111 + side * 96], [230, 1606, 111 + side * 111]],
        [0, 1, 0], 24, 16, "iron", head, .69);
    }
    const folds: Profile[] = this.fine ? [
      [1423, 143, 156, .45], [1446, 166, 171], [1457, 159, 168, .6], [1464, 169, 163], [1479, 151, 145, .6],
      [1491, 144, 134], [1502, 136, 124, .61], [1509, 141, 120], [1524, 130, 112, .72],
      [1544, 116, 96], [1554, 112, 95, .76], [1567, 117, 94], [1573, 113, 94, .76],
      [1580, 119, 96], [1584, 118, 95], [1587, 109, 87, .6],
    ] : [[1424, 142, 155, .46], [1459, 169, 169], [1508, 141, 120], [1547, 131, 104], [1586, 122, 98]];
    this.grid(folds.length, this.fine ? 32 : 14, (i, u, v) => {
      const [y, d, w, shade] = folds[i]!, angle = 2 * PI * (u - .5), c = cos(angle), s = sin(angle);
      const t = smoothstep(y, 1420, 1550), nose = Math.max(c, 0) ** 26 * smoothstep(y, 1530, 1590);
      const hem = smoothstep(y,1565,1587);
      const pleat = 6 * sin(3 * angle + v * 6) * (1 - .75 * t) + 4 * s + 4 * sin(angle + v * 8);
      const tension = sin(y*.18 + 3*s + .7*sin(5*angle)) * (1 - hem);
      const pinch = (1 - smoothstep(y,1535,1567)) * smoothstep(y,1495,1535);
      const drop = (1 - t) * (72 - 50 * Math.max(0, c) ** 3);
      // Tuck the right cheek under the jaw, above the comb of the butt.
      const cheek = smoothstep(s, -.22, .86) * (1 - smoothstep(y, 1518, 1588));
      const gather = (1 - smoothstep(y, 1504, 1578)) * (.26 + .14 * cheek);
      return this.vertex([lerp(102, 225, t) + (d + 4*tension - 16*pinch) * c * (1 - gather * .47) + 20 * nose,
      y + drop + pleat + 15 * nose + 6 * cheek + 7 * hem * s*s,
      lerp(37, 111, t) + (w + 3*tension) * s * (.84 + .16 * t - gather * .76) + 12 * c - 23 * cheek + 3 * s * smoothstep(y, 1550, 1580)], ["Chest", head, t], "scarf", u, v, shade);
    });
  }

  private boonie(): void {
    const hat: Profile[] = this.fine ? [
      [1662, 86, 73, .25], [1658, 143, 126, .43], [1655, 174, 151, .58], [1649, 190, 170, .73],
      [1652, 201, 175], [1659, 201, 174], [1662, 191, 171, .88], [1663, 183, 160], [1667, 146, 129],
      [1670, 126, 113, .62], [1678, 127, 115, .57], [1703, 125, 107, .84], [1718, 126, 107, .63],
      [1739, 116, 98], [1759, 114, 92], [1768, 104, 86], [1771, 92, 76], [1763, 61, 50, .68], [1766, 2, 2, .86],
    ] : [[1661, 86, 73, .3], [1652, 200, 172, .72], [1661, 201, 172], [1670, 129, 115, .6],
    [1718, 126, 109], [1766, 107, 89], [1764, 2, 2]];
    const shape = (y: number, d: number, w: number, angle: number): Point => {
      const c = cos(angle), s = sin(angle), brim = smoothstep(d, 126, 193);
      const bend = (14 * c - 20 * s + 10 * sin(3 * angle + .52) - 7 * cos(4 * angle)) * brim;
      const crown = smoothstep(y,1717,1755) * smoothstep(w,2,86);
      const crimp = 3 * sin(5 * angle + y * .03) + 2 * cos(9 * angle - y * .035)
        - crown * 11 * Math.max(0,cos(3*angle+.76))**4;
      return [222 + (d + crimp) * c, y + 7 * c + 4 * sin(2 * angle) + bend + crimp * .57, 112 + (w + crimp) * s + 11 * c];
    };
    this.grid(hat.length, this.fine ? 38 : 16, (i, u, v) => {
      const [y, d, w, shade] = hat[i]!;
      return this.vertex(shape(y, d, w, 2 * PI * u), "Head", "roll", u, v, shade);
    });
    // Match the crown's angular samples so the brim cannot cut across
    // the topstitching between columns.
    this.grid(2, this.fine ? 38 : 14, (_i, u, v) =>
      this.vertex(shape(1681 + v * 34, 131 - v * 2, 118 - v * 5, u * 2 * PI), "Head", "hide", u, v));
    if (!this.fine) return;
    for (let i = 0; i < 12; ++i) {
      const a = PI * i / 6 + .14;
      this.tube([shape(1673, 121, 107, a), shape(1685, 133, 120, a), shape(1712, 132, 116, a), shape(1721, 117, 100, a)],
        [-sin(a), 0, cos(a)], 22, 8, "tape", "Head", .36, 4);
    }
    for (const side of [-1, 1]) {
      const a = side * 1.57;
      this.tube([shape(1736, 110, 94, a), shape(1736, 121, 106, a)], [1, 0, 0], 13, 13, "brass", "Head", 1);
    }
  }

  private rig(): void {
    // Canvas utility roll at the small of the back. Retain the pack bone
    // for the bag's settling motion and contact against low obstacles.
    const bag: Point[] = [[-196, 1057, -222], [-227, 1097, -169], [-231, 1146, -65], [-194, 1199, 66], [-137, 1219, 141]];
    this.tube(bag, [0, 1, 0], 228, 234, "canvas", "Pack", .64, this.fine ? 16 : 7);
    this.tube([[-279, 1119, -218], [-321, 1177, -143], [-303, 1228, -52], [-245, 1269, 95]],
      [0, 1, 0], 105, 54, "hide", "Pack");
    for (const z of (this.fine ? [-150, 24] : [24])) {
      const x = z < 0 ? -257 : -227, y = z < 0 ? 1116 : 1182;
      this.tube([[x + 41, y + 48, z], [x - 38, y + 92, z], [x - 89, y + 61, z], [x - 96, y - 64, z],
      [x - 50, y - 99, z], [x + 34, y - 79, z]], [0, 0, 1], 46, 17, "tape", "Pack");
    }
    // A slung bedroll with compressed bands and soft, rolled ends.
    // Keep both straps on the same local axes as the gathered cloth.
    const axis = new Vector3(.39,.32,.86).normalize();
    const up = new Vector3(0,1,0).projectOnPlane(axis).normalize();
    const back = new Vector3().crossVectors(axis,up);
    const point = new Vector3();
    const blanket = (t:number,a:number,r:number):Point => {
      const sway = Math.sin(PI*t);
      point.set(-361+125*t,1132+141*t,-292+364*t).addScaledVector(back,61*sway);
      point.y-=21*sway;
      point.addScaledVector(up,r*cos(a)).addScaledVector(back,-r*sin(a)*1.09);
      return point.toArray();
    };
    const folds = this.fine ? [0,.007,.025,.057,.12,.18,.22,.27,.31,.40,.55,.66,.72,.78,.84,.9,.95,.98,.993,1]
      : [0,.03,.13,.25,.37,.51,.64,.78,.94,1];
    this.grid(folds.length,this.fine ? 20 : 16,(i,u,v)=>{
      const t=folds[i]!, a=2*PI*u, end=Math.min(t,1-t);
      const hem=smoothstep(end,0,.033), pinch=1-smoothstep(Math.abs(end-.25),.03,.082);
      const r=(84+5*sin(a*3+9*t)+3*cos(7*a-6*t)-10*pinch) * Math.min(1,hem+.73) * (end === 0 ? .001 : 1);
      return this.vertex(blanket(t,a,r),"Pack","roll",u,v,.71+.17*sin(a*3+3*t)+.11*hem-.18*pinch);
    });
    for (const t of [.25,.75]) {
      this.grid(this.fine ? 6 : 4,16,(_i,u,v)=>{
        const edge=v===0||v===1;
        return this.vertex(blanket(t+(v-.5)*.096,u*2*PI,edge ? 61 : 88),"Pack","webbing",u,v,edge ? .51 : 1);
      });
      if(this.fine) this.tube([blanket(t,-1.13,84),blanket(t,-1.39,92),blanket(t,-1.64,85)],
        axis.toArray(),53,18,"brass","Pack",.46);
    }
    // PTT, wire and the shoulder pad. A compressed pad under the switch
    // takes first contact when the scout drops onto his leading side.
    this.tube([[222, 1367, -108], [216, 1413, -137], [272, 1473, -139], [240, 1529, -149], [165, 1563, -148], [92, 1543, -157], [53, 1499, -181], [20, 1428, -146]],
      [.35, 0, -1], 83, 51, "webbing", "Chest");
    this.tube([[256, 1468, -150], [275, 1501, -148], [246, 1535, -149]],
      [.34, 0, -1], 74, 43, "iron", "Chest", .33);
    if (this.fine) {
      this.tube([[264, 1494, -149], [294, 1510, -153], [268, 1539, -155]],
        [.34, 0, -1], 51, 16, "webbing", "Chest", .36);
      this.tube([[253, 1521, -148], [250, 1540, -146], [243, 1550, -134], [232, 1555, -115],
        [215, 1556, -91], [189, 1552, -63], [160, 1537, -26], [130, 1502, 12]],
        [1, 0, 0], 9, 9, "iron", "Chest", 1, 6);
    }
    if (this.fine) {
      for (const dy of [0, 8, 16]) this.tube([[286 - dy * .7, 1509 + dy, -167], [296 - dy * .7, 1512 + dy, -155], [291 - dy * .7, 1514 + dy, -141]],
        [0, 1, 0], 6, 6, "iron", "Chest", .8, 4);
    }
    this.tube([[172, 1271, 117], [183, 1296, 159], [168, 1348, 187]], [-.66, .64, -.4], 91, 51, "hide", "Chest");
    if (this.fine) {
      this.tube([[129, 975, -25], [164, 982, -18], [164, 1007, -17], [135, 1015, -18]], [0, 0, 1], 89, 17, "brass", "Pelvis");
      this.tube([[156, 979, -18], [173, 996, -17], [158, 1011, -17]], [0, 0, 1], 63, 11, "webbing", "Pelvis");
    }
    // Loose tail folded back through the belt.
    this.tube([[-30, 1038, 173], [-33, 1017, 187], [-44, 970, 193], [-59, 939, 184], [-64, 916, 173]],
      [1, 0, 0], 44, 13, "webbing", "Pelvis");
    // Two canvas pouches, offset rather than a full plate carrier.
    for (const z of [-76, 21]) {
      const x = z > 0 ? 164 : 185;
      this.tube([[x - 7, 1056, z], [x, 1086, z], [x + 9, 1190, z + 14], [x + 5, 1203, z + 19]],
        [-.2, 0, 1], 111, 106, "canvas", "Spine");
      this.tube([[x + 49, 1148, z + 8], [x + 56, 1201, z + 17], [x + 12, 1220, z + 15], [x - 19, 1206, z + 16]],
        [-.2, 0, 1], 116, 24, "hide", "Spine");
      if (this.fine) {
        this.tube([[x + 54, 1161, z + 12], [x + 68, 1161, z + 12]], [0, 1, 0], 19, 19, "brass", "Spine", 1);
      }
    }
  }

  private trousers(): void {
    // Worn, loose twill. One leg is rolled high and tied. The opposite
    // hem hangs over the eyelets. Both follow the same ankle and toe roll.
    const seat = [[728,-44,89,111],[760,-58,152,196],[806,-53,189,229],
      [856,-40,203,250],[902,-34,199,239],[949,-25,152,188]] as const;
    this.grid(seat.length,this.fine ? 30 : 10,(i,u,v)=>{
      const [y,x,d,w] = seat[i]!, a=2*PI*u;
      return this.vertex([x+d*cos(a),y+13*sin(a*3),-12+w*sin(a)],"Pelvis","twill",u,v,.78);
    });
    for (const side of [-1,1]) {
      const left = side < 0;
      const suffix = left ? "_L" : "_R", foot = "Foot"+suffix, shin = "Shin"+suffix, thigh = "Thigh"+suffix;
      const z = 160*side;
      const shaft = [[97,93,57],[128,114,75],[169,104,69],[211,108,78],[232,106,77],[243,76,58]] as const;
      this.grid(shaft.length,this.fine ? 18 : 7,(i,u,v)=>{
        const [y,d,w] = shaft[i]!, angle=2*PI*u;
        return this.vertex([-7+d*cos(angle),y+(left?46:4)*smoothstep(y,135,227)+5*cos(2*angle),z+w*sin(angle)],foot,"hide",u,v);
      });
      // Offset the gathers in height and around the side seam. Deepest
      // compression occurs behind the knee, with longer folds at the hip.
      const cut: Profile[] = [
        [180,81,54,.53],[192,99,71,.64],[206,108,84,.78],[211,127,96,.85],[225,129,99],
        [236,121,94,.76],[243,110,87,.48],[249,118,96,.86],[266,111,89,.65],
        [279,132,108],[297,128,110],[312,116,103,.78],[332,131,109],[362,133,106],
        [403,120,97,.77],[435,124,104],[448,117,101,.67],[467,122,100],
        [483,111,96,.75],[507,111,105],[532,116,109],[553,122,109],[571,116,105,.8],
        [587,128,110],[610,136,105],[634,138,108],[658,151,111],[705,153,114],
        [746,158,121],[770,161,128,.86],[790,176,130],[812,183,139,.81],[839,192,148],
        [872,184,140],[916,169,117,.6],[948,115,85,.43],
      ];
      const rows = this.fine ? cut : [0,2,4,6,9,12,14,17,19,21,24,26,28,30,32,34,35].map(i=>cut[i]!);
      this.grid(rows.length,this.fine ? 28 : 8,(i,u,v)=>{
        const [base,d,w,shade]=rows[i]!, angle=2*PI*(u-.5);
        const cuff = 1-smoothstep(base,232,378);
        const y=base+(left ? 57 : 3)*cuff;
        const x = y<525 ? Math.max(0,(y-232)*.57) : 168-(y-525)*.43;
        const t=smoothstep(y,660,932);
        const a=angle+side*.53+.006*y;
        const crease=sin(a*3+sin(a*2)*1.6+.047*y)*cos(a*2-.032*y);
        const ripple=sin(4*a+1.3*sin(a*6)+.034*y);
        const ease=(6*ripple+10*crease)*(1-.64*cuff);
        const h = y + 9*sin(2*a+.009*y)+7*crease+8*sin(a)*cuff;
        const p:Point = [x+(d+ease)*cos(angle)-12*t,h,z*(1-.41*t)+(w+ease)*sin(angle)];
        const bone:Bone = y<364 ? [foot,shin,smoothstep(y,245,346)] :
          y<693 ? [shin,thigh,smoothstep(y,405,597)] : [thigh,"Pelvis",smoothstep(y,762,944)];
        return this.vertex(p,bone,"twill",u,v,(shade??1)*(.89+.16*crease+.10*ripple));
      });
      if (left) {
        // Floppy map pocket with a folded leather tab and one missing stud.
        this.tube([[125,618,-212],[113,643,-247],[73,721,-249],[51,772,-227]],
          [1,.45,0],207,95,"twill",thigh,.52,this.fine ? 16 : 6);
        this.tube([[93,691,-281],[70,755,-294],[57,787,-244],[56,780,-203]],
          [1,.36,0],206,34,"canvas",thigh,.54,this.fine ? 12 : 4);
        if (this.fine) {
          this.tube([[44,772,-276],[50,744,-308],[71,681,-299],[80,671,-278]],
            [1,.33,0],32,11,"hide",thigh);
          this.tube([[67,704,-301],[67,704,-310]],[1,0,0],18,18,"brass",thigh,1,10);
        }
      } else {
        // A single weathered tie crosses the repair on the right knee.
        this.grid(this.fine ? 7 : 4,this.fine ? 22 : 8,(_i,u,v)=>{
          const a=2*PI*u, y=580+47*v+14*sin(a+.4), rim=v===0||v===1;
          const x=141+(rim?89:140+3*sin(9*v))*cos(a);
          return this.vertex([x,y,z+(rim?72:113)*sin(a)],[shin,thigh,smoothstep(y,405,597)],"webbing",u,v,rim ? .49 : .94);
        });
        if(this.fine) this.tube([[109,602,255],[121,581,280],[124,549,273],[106,533,267]],
          [1,0,0],46,19,"webbing",thigh);
      }
      if (this.fine) {
        const h=left ? 231 : 162;
        this.tube([[-74,h-34,z],[-111,h-12,z],[-117,h+21,z],[-86,h+26,z]],
          [0,0,1],36,18,"hide",foot);
      }
    }
  }

  build(): BufferGeometry {
    this.trousers();
    this.torso();
    this.rig();
    this.head();
    this.boonie();
    this.arm(false);
    this.arm(true);
    const { points, uv, joints, weights, indices, fabric: finish } = this;
    const trim = new BufferGeometry();
    trim.setAttribute("position", new Float32BufferAttribute(points, 3));
    trim.setIndex(indices);
    trim.computeVertexNormals();
    const normal = trim.getAttribute("normal"), n = new Vector3(), other = new Vector3();
    for (const [a, b] of this.seams) {
      n.fromBufferAttribute(normal, a).add(other.fromBufferAttribute(normal, b)).normalize();
      for (const i of [a, b]) normal.setXYZ(i, n.x, n.y, n.z);
    }

    return fitExtremities(this.mesh, { points, uv, joints, weights, indices, finish, normals: Array.from(normal.array) }, false);
  }
}

export function buildBrazilian(mesh: SkinnedMesh): BufferGeometry {
  return new Scout(mesh).build();
}

// Dye the knit and canvas swatches, leaving their authored weave normals,
// seams and roughness intact. The ripstop print stays in bind space.
const SCOUT = /* glsl */ `
  #include <map_fragment>
  vec3 p = vRest.xyz;
  float channel = vRest.w*255.;
  float panel = floor((channel+.1)/16.);
  bool sleeve = panel == 10. && vMapUv.y > .75;
  float skyBounce = p.y>.94 ? 1.05 : .38;
  if(panel==2. || panel==6.) skyBounce = 1.86;
  if(panel==8.) skyBounce = 1.54;
  if(panel==7.) skyBounce = .52;
  if(panel==11. || panel==4.) skyBounce = 1.48;
  float shade = .17 + .83*mod(channel,16.)/15.;
  vec3 base = diffuseColor.rgb;
  float value = dot(base,vec3(.4,.45,.15));
  vec2 tex = vec2(p.z + p.x*.72, p.y + .36*p.x - .17*p.z);
  // Use the cut pattern around the sleeve instead of projecting the
  // shirt through its side. Whole repeat counts close the inside seam.
  if (sleeve) tex = (vMapUv*4096.-vec2(1716.,3356.))/264.;
  vec4 printInk = texture2D(uLeaves, tex*(sleeve ? 1. : 1.85)+uSquad.y);
  float leaf = printInk.r, dirt = printInk.b, grain = printInk.a;
  float wear = .68+.31*dirt+.25*grain;
  float grit = smoothstep(.6,.89,grain+.16*dirt-.14*leaf);
  vec3 patina = vec3(.067,.049,.023)*grit;
  float cotton = clamp(value*38.,.31,1.6)*wear;
  vec3 skin = vec3(.149,.076,.047)*(.84+.28*uSquad.y)*(.95+.05*grain+.05*dirt);
  float cornea = 0.;
  if (panel < .5) {
    if (p.y>1.2) diffuseColor.rgb = mix(base,vec3(.82,.59,.32)*value,.57)*(.69+.34*wear);
    else {
      float toe = smoothstep(.145,.225,p.x);
      float mud = (1.-smoothstep(.032,.142,p.y)) * (.38+.61*dirt);
      diffuseColor.rgb = base*vec3(.61,.58,.48)*wear+vec3(.059,.042,.024)*mud;
      diffuseColor.rgb += toe*patina*.43;
    }
  } else {
    vec3 dye = base;
    if (panel < 2.5 || sleeve) {
      dye = mix(vec3(.012,.027,.030),vec3(.082,.112,.081),smoothstep(.22,.86,leaf*.69+.25*printInk.g+.16*uSquad.y));
      dye = mix(dye,vec3(.037,.044,.023),smoothstep(.66,.80,printInk.g-.26*leaf));
      vec2 st = (vMapUv*4096.-vec2(1716.,3356.))/132.;
      float hem = max(smoothstep(.89,.94,abs(st.x)),smoothstep(.77,.92,st.y));
      float scuff = smoothstep(.66,.92,grain+.16*leaf-.15*dirt);
      vec3 dust = vec3(.131,.095,.063);
      dye = mix(dye,dust,(.14+.53*uSquad.x)*scuff*(.13+hem));
      if(sleeve) {
        // The doubled cuff is the reverse of the shirt fabric. Keep the
        // stitching on the turn, clear of the front of the shirt.
        float inside = 1.-smoothstep(-.29,-.19,st.y);
        float hemline = abs(st.y+.72+.018*(dirt-.5));
        float thread = 1.-smoothstep(.009,.037,hemline);
        dye = mix(dye,dye*.81+vec3(.032,.032,.024),inside);
        dye = mix(dye,dust,(.24+.26*grain)*thread);
        dye *= .74+.26*smoothstep(.0,.058,abs(hemline-.09));
      }
      if (panel==2.) {
        dye = mix(dye,vec3(.106,.091,.049),.28+scuff*.2);
        if(p.y>1.56){
          // A washed canvas crown with a turned-down binding, or a dark
          // field cover with a folded olive brim. Keep the eyelets clear.
          float brim = length((p.xz-vec2(.222,.112))/vec2(1.13,1.));
          if(uFinish.x==1.) {
            float binding = smoothstep(.150,.165,brim+.006*dirt);
            dye = mix(vec3(.215,.173,.092)*(.66+.57*leaf),dye*.44,binding);
          } else if(uFinish.x==2.) {
            dye = mix(dye*.25,vec3(.068,.077,.039)*wear,smoothstep(.123,.142,brim));
          }
          float rim = 1.-smoothstep(.002,.012,abs(brim-.169));
          dye = mix(dye,dust,.68*rim*wear);
          float seam = abs(fract(st.y*20.)-.5);
          float thread = smoothstep(.01,.16,seam);
          dye *= 1.-.45*(1.-thread)*(1.-smoothstep(.14,.34,fwidth(st.y)*20.));
        }
      }
      float fold = .5+.5*sin(st.y*33.+2.*sin(7.*st.x+st.y*8.));
      dye *= mix(1.,cotton,.75) * (.85+.28*dirt) * (.90+.16*fold);
      if(panel==2. && p.y<1.45) {
        // Blanket bound along the loose edge and rolled in at each end.
        float seam = abs(st.x-.23);
        dye *= .93-.33*(1.-smoothstep(.0,.033,seam))+.26*(1.-smoothstep(.01,.033,abs(seam-.046)));
        if(abs(st.y)>.87) {
          vec3 end = st.y>0. ? vec3(-.361,1.132,-.292) : vec3(-.236,1.273,.072);
          float turn = length(p-end)*65.;
          float crease = abs(fract(turn)-.5);
          dye *= .68+(.31*smoothstep(.05,.25,crease)+.24*(1.-smoothstep(.0,.16,abs(crease-.28))))
            *(1.-smoothstep(.28,.6,fwidth(turn)));
        }
      }
    } else if (panel < 3.5) {
      dye = vec3(.145,.112,.065)*cotton*(.66+.55*leaf);
    } else if (panel < 4.5) {
      dye = vec3(.069,.060,.031)*value*11.*wear;
    } else if (panel < 5.5) {
      vec2 leather = (vMapUv*4096.-vec2(2496.,452.))/72.;
      float hem = smoothstep(.64,.76,abs(leather.y));
      float stitch = 1.-smoothstep(.011,.06,abs(abs(leather.y)-.72));
      float thread = smoothstep(.28,.39,fract(leather.x*93.));
      dye = base*.81*wear + patina*(.2+hem);
      if(p.y>1.65 && uFinish.x==2.) {
        // Twill wound over the old leather hatband, under the sewn loops.
        float wrap = abs(leather.y+.28*leather.x);
        dye = mix(vec3(.183,.144,.081),vec3(.047,.042,.024),smoothstep(.49,.64,wrap))*wear;
      }
      dye += vec3(.09,.05,.027)*stitch*thread;
      dye *= 1.-.44*(1.-smoothstep(.0,.078,abs(abs(leather.y)-.81)));
    } else if (panel < 6.5) {
      vec2 st = (vMapUv*4096.-vec2(1716.,3356.))/132.;
      vec2 plaid = abs(fract(st*vec2(10.,3.5))-.5);
      float fade = smoothstep(.05,.85,st.y+.3*dirt);
      dye = mix(vec3(.085,.015,.012),vec3(.169,.066,.043),fade*uSquad.x)*cotton;
      dye *= .78 + .22*smoothstep(.025,.14,min(plaid.x,plaid.y));
      dye += vec3(.016,.011,.008)*smoothstep(.45,.50,max(plaid.x,plaid.y));
      // Broad diagonal turns stay visible when the rifle hides the chin.
      // Use rest coordinates so the fold lines agree on both scarf grids.
      if(uFinish.y>.5) {
        float fold = p.y-1.548+(p.z-.11)*(uFinish.y==1. ? .37 : -.32)+.007*(dirt-.5);
        float seam = smoothstep(-.005,.006,fold);
        vec3 lining = uFinish.y==1. ? vec3(.201,.124,.065) : vec3(.024,.023,.019);
        dye = mix(dye,lining*cotton,seam);
        dye *= .56+.44*smoothstep(.001,.009,abs(fold));
      }
      float welt = st.y+.83;
      dye *= 1.-.38*(1.-smoothstep(.0,.065,abs(welt)));
      dye += vec3(.029,.018,.013)*(1.-smoothstep(.005,.033,abs(welt+.04)))*wear;
      float edge = 1.-smoothstep(.004,.023,abs(welt+.068));
      dye += vec3(.052,.037,.017)*edge*step(.29,fract(st.x*36.));
    } else if (panel < 7.5) {
      vec2 st = (vMapUv*4096.-vec2(296.,1384.))/14.;
      dye = skin;
      if (p.y<1.52) {
        // The skin grid starts at the outside of the bend. Carry a warm
        // elbow and cooler wrist along the arm as the hand rolls over.
        float along = (1.-st.y)*.5;
        float outside = .5-.5*cos(3.141593*st.x);
        float elbow = 1.-smoothstep(.015,.17,abs(along-.31));
        float palm = smoothstep(.57,.89,along)*(1.-outside);
        float sinew = cos(9.425*st.x+3.*along)*smoothstep(.40,.73,along);
        dye *= mix(vec3(1.),vec3(1.04,.80,.74),elbow*outside);
        dye *= mix(vec3(1.),vec3(.94,1.06,1.15),palm);
        float freckle = smoothstep(.62,.86,grain-.23*dirt+.14*leaf);
        dye *= .945+.038*sinew+.074*grain+.04*dirt-.071*freckle;
        dye *= 1.-.19*elbow*(1.-outside);
      } else {
        // The raised edge of the ear catches light above the radio insert.
        vec2 ear = vec2(p.x-.224+.28*(p.y-1.611),p.y-1.611)/vec2(.014,.023);
        float helix = length(ear);
        dye *= vec3(1.03,.87,.78)*(.53+.47*smoothstep(.59,.93,helix));
        dye += vec3(.031,.013,.008)*(1.-smoothstep(.04,.20,abs(helix-.87)));
      }
    } else if (panel < 8.5) {
      dye = skin;
      vec2 q = vec2(abs(p.z-.123)-.034,p.y-1.621);
      if (p.x>.24) {
        float socket = length(q/vec2(.034,.019));
        dye *= .48+.52*smoothstep(.20,1.14,socket);
        dye *= .41+.53*(1.-smoothstep(-.016,.031,q.y));
        float y = q.y-.13*q.x;
        // Draw the inner ends of the brows down and towards the nose.
        // The outer ends stay anchored above the temples.
        float inner = 1.-smoothstep(-.018,.016,q.x);
        float side = sign(p.z-.123);
        float arch = y-.013-(.025+.067*uSquad.x)*q.x+6.*q.x*q.x+.002*(uSquad.y-.5);
        arch += .0016*side*(uSquad.x-.5);
        arch += (uEyes.z-.5)*(.0041*inner-.0009);
        float hair = abs(arch+.002*(grain-.5))+.42*max(0.,abs(q.x+.0022*(uEyes.z-.5))-.017);
        dye *= .20+.80*smoothstep(.001,.0046+.0017*uSquad.y,hair+.001*grain);
        float pinch = abs(q.x+.026-.18*y);
        dye *= 1.-.29*uEyes.z*(1.-smoothstep(.0003,.003,pinch))*smoothstep(.0,.012,y)*(1.-smoothstep(.017,.029,y));
        // Upper and lower lids have different curvature. Clip the iris
        // beneath the lid and filter its reflection at playing distance.
        float feather = max(.00055,.45*fwidth(y));
        float falloff = 1.-smoothstep(.012,.021,abs(q.x));
        float arc = 1.-min(2.,q.x*q.x*4400.);
        float shut = -.0021*arc-.032*q.x;
        float lower = mix((-.0039+.00095*uEyes.z)*arc-.026*q.x,shut,uEyes.y);
        float upper = mix((.0045+.0011*uSquad.y-.001*uEyes.z)*arc-.050*q.x,shut,uEyes.y);
        float cover = max(y-upper,lower-y);
        float waterline = abs(y-lower+.0012);
        float fold = abs(y-upper-.0028-.0012*uEyes.y);
        dye *= 1.-(.49-.25*uEyes.y)*falloff*(1.-smoothstep(.0,.0016+feather,fold));
        dye += vec3(.027,.017,.009)*falloff*(1.-uEyes.y)*(1.-smoothstep(.0,.001+feather,waterline));
        dye *= 1.-.64*falloff*(1.-smoothstep(.0005,.002+feather,abs(y-upper)));
        vec2 iris = q+vec2(.001+.0028*side*uEyes.x,-.00055-.002*uEyes.w)+vec2(.0004,.0007)*uEyes.y;
        float radius = length(iris);
        vec3 eye = mix(vec3(.005,.003,.002),vec3(.044,.021,.008),smoothstep(.0020,.0045,radius));
        eye *= 1.-.6*smoothstep(.0044,.0058,radius);
        vec3 sclera = mix(vec3(.114,.093,.078),vec3(.081,.034,.022),smoothstep(.007,.015,abs(q.x)));
        eye = mix(eye,sclera,smoothstep(.0055-feather,.0055+feather,radius));
        eye *= .51+.49*smoothstep(.0,.005,upper-y);
        float reflection = length(iris-vec2(.0019*side,.0011));
        eye += vec3(.149,.157,.165)*(1.-smoothstep(.0002,.0012+feather,reflection))*min(1.,.00075/feather);
        // Kill the wet highlight when the lids meet, even when a whole
        // eyelid covers less than one pixel on the distance mesh.
        cornea = (1.-smoothstep(-feather,feather,cover))*(1.-smoothstep(.86,1.,uEyes.y));
        dye = mix(dye,eye,cornea);
        float bag = abs(y+.005+.003*arc);
        dye *= 1.-.28*falloff*(1.-smoothstep(.0004,.0024+feather,bag));
        float streak = abs(q.y+.025-.24*q.x+.005*(grain-.5));
        dye *= 1.-(.27+.38*uSquad.x)*smoothstep(-.018,.005,q.x)*(1.-smoothstep(.003,.010,streak));
        float temple = smoothstep(.016,.046,q.x);
        dye *= 1.-.47*temple+.15*(grain-.5)+.07*(dirt-.5);
      }
    } else if (panel < 9.5) {
      dye = vec3(.021,.013,.008)*cotton*(.42+grain);
    } else if (panel == 10.) {
      // A dark inset through the back of each brass blanket keeper.
      if (p.x<-.2) {
        vec2 uv = (vMapUv*4096.-vec2(136.,1448.))/14.;
        float bar = abs(abs(uv.y)-.24);
        dye *= .38+.51*smoothstep(.025,.092,bar)+.21*grain;
      }
    } else if (panel > 10.5 && panel < 11.5) {
      dye = base*vec3(.67,.63,.52)*wear + patina*.48;
      if(p.x>.41) {
        vec2 band = (vMapUv*4096.-vec2(2278.,1830.))/74.;
        float hem = abs(abs(band.y)-.63);
        dye *= .71+.26*smoothstep(.02,.12,hem)+.17*grain;
      } else if(uFinish.y>.5) {
        // Edge-bound sling. Both faces use the same transverse UV.
        float edge = abs((vMapUv.x*4096.-2278.)/74.);
        vec3 facing = uFinish.y==1. ? vec3(.031,.030,.018) : vec3(.253,.187,.093);
        dye = mix(facing*wear,dye,smoothstep(.57,.76,edge));
      }
    } else if (panel > 11.5 && panel < 12.5) {
      vec2 uv = (vMapUv*4096.-vec2(2136.,172.))/128.;
      float margin = max(abs(uv.x),abs(uv.y));
      vec3 badge = mix(vec3(.031,.078,.044),vec3(.315,.229,.073),1.-smoothstep(.8,.86,abs(uv.x)+abs(uv.y)));
      badge = mix(badge,vec3(.016,.030,.048),1.-smoothstep(.34,.38,length(uv*vec2(1.4,1.))));
      float ribbon = abs(uv.y+.16*uv.x+.045-.57*uv.x*uv.x);
      badge += vec3(.182,.151,.103)*(1.-smoothstep(.026,.063,ribbon))*(1.-smoothstep(.21,.27,abs(uv.x)));
      dye = mix(badge,vec3(.018,.017,.012),smoothstep(.85,.89,margin))*wear*(.71+12.*value);
    } else if (panel == 13.) {
      dye = vec3(.022,.023,.021)*wear;
    } else if (panel == 15.) {
      vec2 st=(vMapUv*4096.-vec2(1716.,3356.))/132.;
      float seam=abs(abs(st.x)-.50);
      float edge=smoothstep(.004,.021,seam);
      float wash=smoothstep(.34,.76,leaf+.26*dirt);
      float wearAtKnee=(1.-smoothstep(.035,.14,abs(p.y-.498))) * smoothstep(.187,.264,p.x);
      dye=mix(vec3(.045,.052,.037),vec3(.098,.098,.062),wash) * cotton;
      dye*=.61+.39*edge+.19*(1.-smoothstep(.003,.011,abs(seam-.024)));
      dye+=vec3(.073,.054,.027)*wearAtKnee*wear*(.28+uSquad.x);
      dye+=patina*(.16+.52*(1.-smoothstep(.23,.36,p.y)));
    } else if (panel > 13.5) {
      dye = vec3(.089,.069,.043)*wear*(.28+6.*value)+patina*.4;
    }
    diffuseColor.rgb = dye * shade;
  }
`;

export function shadeBrazilian(shader: Parameters<MeshStandardMaterial["onBeforeCompile"]>[0], _dye: Vector2): void {
  shader.vertexShader = "uniform vec4 uEyes;\n" +
    shader.vertexShader.replace("#include <begin_vertex>", /* glsl */ `
      #include <begin_vertex>
      // Move only the face rows. Roll the lid over the globe before
      // skinning, leaving the scarf, head bone and hit volumes untouched.
      if (fabric > 127.5/255. && fabric < 143.5/255. && position.x > .24) {
        float eye = abs(position.z-.123)-.034;
        float y = position.y-1.621-.13*eye;
        float socket = 1.-smoothstep(.012,.027,abs(eye));
        float brow = (uEyes.z-.28)*(1.-smoothstep(.002,.009,abs(y-.014)));
        float lid = uEyes.y*(1.-smoothstep(.001,.006,abs(y-.003)));
        transformed.xy += socket*(vec2(.0011,-.0017)*brow + vec2(.0006,-.00105)*lid);
      }
    `);
  shader.fragmentShader = "uniform vec4 uEyes;\n" + shader.fragmentShader;
  shader.fragmentShader = shader.fragmentShader.replace("#include <map_fragment>", SCOUT)
    .replace("#include <normal_fragment_maps>", "#include <normal_fragment_maps>\n" +
      "if(panel == 7. || panel == 8.) normal = normalize(mix(nonPerturbedNormal,normal,.19));")
    .replace("#include <roughnessmap_fragment>", "#include <roughnessmap_fragment>\n" +
      "if(panel == 7. || panel == 8.) roughnessFactor = mix(.60+.11*grain,.31,cornea); else if(panel == 13.) roughnessFactor = .36; else if(panel == 5. || panel == 0.) roughnessFactor = .53+.19*dirt;");
}
