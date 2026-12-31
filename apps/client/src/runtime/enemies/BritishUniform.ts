import { MathUtils, Vector3, type Vector2, type BufferGeometry, type MeshStandardMaterial, type SkinnedMesh } from "three";
import { fitExtremities } from "./UniformGeometry";

// Pattern in millimetres. X faces forward, Y is up. The stock shoulder is
// pulled back and the support shoulder leads, even in the neutral frame.
type Point = [number, number, number];
type Section = [x: number, y: number, z: number, radius: number, breadth?: number];
type Profile = [number, number];
const vec = (p: Point) => new Vector3(...p);
const UP: Point = [0, 1, 0], FORWARD: Point = [1, 0, 0];
const FRONT: Point = [.903, 0, .43], REAR: Point = [-.903, 0, -.43];
const { smoothstep, clamp } = MathUtils;
const CAMO = 2, CORDURA = 3, SLING = 4, RUBBER = 5, EDGE = 6,
  HARD = 7, BINDING = 8, FLAG = 9, LENS = 10, KNIT = 11, PATCH = 12, POLYMER = 13, POUCH = 14, STRAPS = 15;
const CANVAS = [2278, 1830, 74], STRAP = [418, 782, 78], HIDE = [2496, 452, 72],
  GRAIN = [2136, 172, 126], MASK = [1716, 3356, 132], STEEL = [216, 1384, 14];
const FABRICS = [CANVAS, CANVAS, CANVAS, HIDE, STRAP, GRAIN, HIDE, STEEL, STRAP, CANVAS,
  STEEL, MASK, GRAIN, GRAIN, CANVAS, STRAP] as const;
const rounded = (n: number, exponent: number) => Math.sign(n) * Math.abs(n) ** exponent;

class BritishKit {
  readonly points: number[] = [];
  readonly uv: number[] = [];
  readonly joints: number[] = [];
  readonly weights: number[] = [];
  readonly indices: number[] = [];
  readonly finish: number[] = [];
  private readonly bones = new Map<string, number>();
  private readonly near: boolean;
  private bone = 0;
  private blendBone = 0;
  private blend = 0;

  constructor(private readonly mesh: SkinnedMesh) {
    this.near = mesh.name === "Raider_High";
    mesh.skeleton.bones.forEach((b, i) => this.bones.set(b.name, i));
  }

  private bind(a: string, b = a, mix = 0): void {
    const first = this.bones.get(a), second = this.bones.get(b);
    if (first === undefined || second === undefined) throw new Error("British uniform needs the complete Raider rig");
    this.bone = first;
    this.blendBone = second;
    this.blend = mix;
  }

  private point(p: Vector3, material: number, u: number, v: number, tone = 9): number {
    const [x, y, size] = FABRICS[material]!;
    this.uv.push((x! + u * size!) / 4096, (y! - v * size!) / 4096);
    this.points.push(p.x * .001, p.y * .001, p.z * .001);
    this.joints.push(this.bone, this.blendBone, 0, 0);
    this.weights.push(1 - this.blend, this.blend, 0, 0);
    this.finish.push(16 * material + clamp(Math.round(tone), 0, 15));
    return this.finish.length - 1;
  }

  private bridge(a: number[], b: number[], closed = true): void {
    for (let i = closed ? 0 : 1; i < a.length; i++) {
      const j = (i + a.length - 1) % a.length;
      this.indices.push(a[j]!, a[i]!, b[i]!, b[i]!, b[j]!, a[j]!);
    }
  }

  private cap(row: number[]): void {
    for (let i = 2; i < row.length; i++) this.indices.push(row[0]!, row[i - 1]!, row[i]!);
  }

  /** Sweep fabric around a centreline. Blend the joint weights on the same
   * continuous surface through the inside fold of the elbow. */
  private loft(path: Section[], material: number, segments: number, guide: Point = FORWARD,
    shape = 1, pose?: (index: number, angle: number, p: Vector3) => number, vertical = false): void {
    const n = this.near ? segments : Math.max(5, Math.floor(segments * .50));
    const centres = path.map(([x,y,z]) => new Vector3(x,y,z));
    let previous: number[] = [];
    for (let i = 0; i < path.length; i++) {
      const centre = centres[i]!, [,,,rx, rz = rx] = path[i]!;
      const axis = vertical ? vec(UP) : new Vector3().subVectors(
        centres[Math.min(i+1, path.length-1)]!, centres[Math.max(0, i-1)]!).normalize();
      const u = vec(guide).projectOnPlane(axis).normalize(), v = new Vector3().crossVectors(axis, u);
      const row = [];
      for (let j = 0; j < n; j++) {
        const angle = 2 * Math.PI * j / n, c = rounded(Math.cos(angle), shape), s = rounded(Math.sin(angle), shape);
        const p = centre.clone().addScaledVector(u, rx*c).addScaledVector(v, rz*s);
        const tone = pose?.(i, angle, p) ?? (i === 0 ? 4 : 9);
        row.push(this.point(p, material, c, 2*i/(path.length-1)-1, tone));
      }
      if (previous.length) this.bridge(previous, row);
      else this.cap(row.slice().reverse());
      previous = row;
    }
    this.cap(previous);
  }

  /** The flat face and bevel have distinct normals and UVs, so fabric weave
   * and piping stop at their seam instead of smearing over the corners. */
  private pad(base: Point, normal: Point, up: Point, width: number, height: number, depth: number,
    material: number, edge = material, taper = 0): void {
    const n = vec(normal).normalize(), x = vec(up).cross(n).normalize(), y = n.clone().cross(x);
    const shape: Profile[] = this.near && Math.min(width, height) > 48
      ? [[-1,-.7],[-.95,-.9],[-.77,-1],[.77,-1],[.95,-.9],[1,-.7],[1,.7],[.95,.9],[.77,1],[-.77,1],[-.95,.9],[-1,.7]]
      : !this.near && Math.min(width,height)<112 ? [[-1,-1],[1,-1],[1,1],[-1,1]]
        : [[-1,-.72],[-.75,-1],[.75,-1],[1,-.72],[1,.72],[.75,1],[-.75,1],[-1,.72]];
    const flap = material === CORDURA && width > 100 && height < 110;
    const pouch = material === POUCH && base[1] > 1050;
    const lean = Math.sin(base[0]*.039 + base[2]*.024);
    const loop = (d: number, scale: number, id: number, tone: number) => shape.map(([u,v]) => {
      // The flap corners curl away from the loaded pouch. Its gusset
      // gathers at the mouth and bulges against the magazine below it.
      const pull = flap ? d/depth * u*u * (1-.52*v) : 0;
      const pinch = pouch ? d/depth * (v+.4*lean*u) : 0;
      return this.point(vec(base).addScaledVector(n,d - 4*pull - 5*pinch*u*u)
        .addScaledVector(x,u*width*.5*scale*(1-Math.max(0,v)*taper) - 3*u*pinch)
        .addScaledVector(y,v*height*.5*scale + (6+4*u*lean)*pull + 4*lean*u*pinch),
        id, u, v, tone - 2*pull - 2*pinch);
    });
    const bottom = loop(0,.90,edge,4);
    const top = loop(depth, .90, edge, 10);
    if (this.near) {
      const bevel = loop(Math.max(depth*.63,depth-9),1,edge,8);
      this.bridge(bottom, bevel);
      this.bridge(bevel, top);
    } else this.bridge(bottom, top);
    const face = loop(depth,.9,material,6);
    if (this.near && width>72 && height>72) {
      const crown = loop(depth+Math.min(6,depth*.16),.73,material,10);
      this.bridge(face,crown);
      if (flap || pouch) {
        const middle = this.point(vec(base).addScaledVector(n, depth + (flap ? 4 : 9)),material,0,0,10);
        for(let i=0;i<crown.length;i++) this.indices.push(middle,crown[i]!,crown[(i+1)%crown.length]!);
      } else this.cap(crown);
    } else this.cap(face);
  }

  private tubing(path: Point[], radius: number, material: number, guide: Point = UP): void {
    this.loft(path.map(([x,y,z]) => [x,y,z,radius]), material, 7, guide);
  }

  // The shoulder, plate and waist loops wrap around tailored fabric.
  // Keep the edge rows below the garment so the narrow binding stays
  // seated even while its support is flexing.
  private tape(path: Point[], width: Point, lift: Point, material = SLING): void {
    let previous: number[] = [];
    for (let i=0;i<path.length;i++) {
      const p=vec(path[i]!);
      const row = (this.near ? [-1,-.85,.85,1] : [-1,1]).map(k => {
        const turn = Math.abs(k) === 1 && this.near;
        const bias = this.near && (i===0 || i===path.length-1) ? -.5 : turn ? .10 : 1;
        return this.point(p.clone().addScaledVector(vec(width),k*.5).addScaledVector(vec(lift),bias),material,
          k,2*i/(path.length-1)-1, turn ? 3 : 10);
      });
      if (previous.length) this.bridge(row,previous,false);
      previous=row;
    }
  }

  private jacket(): void {
    const rib: Section[] = [
      [-17,807,-25,122,157],[-24,859,-25,186,227],[-17,921,-28,177,225],[-15,978,-16,184,226],
      [0,1018,-8,186,228],[0,1032,-8,172,211],[18,1180,6,167,214],[38,1330,10,169,225],
      [55,1430,5,155,226],[72,1495,4,130,205],[80,1531,20,113,140],
    ];
    this.loft(rib,CAMO,24,FRONT,.8,(i,angle,p)=>{
      if (p.y < 1080) this.bind("Pelvis","Spine",smoothstep(p.y,961,1080));
      else this.bind("Spine","Chest",smoothstep(p.y,1090,1370));
      p.y += (i > 1 ? 7 : 1) * Math.sin(angle*3);
      return i < 3 ? 5 : 8 + 2*Math.sin(angle*4);
    },true);
    this.bind("Pelvis");
    this.loft([[-16,905,-24,184,235],[-16,922,-24,197,246],[-16,981,-24,194,241],
      [-16,993,-24,169,216]],STRAPS,24,FRONT,.77,undefined,true);
    // Curved buckle, webbing keeper and utility pouch on the left hip.
    this.pad([102,952,42],FRONT,UP,113,55,81,HARD,RUBBER);
    this.pad([-107,916,-172],[-.33,0,-.94],UP,128,136,112,POUCH,EDGE,.08);
    this.pad([-141,952,-263],[-.33,0,-.94],UP,125,59,35,SLING,EDGE);
    if (this.near) {
      this.pad([171,952,75],FRONT,UP,39,33,11,POLYMER,RUBBER);
      for (const side of [-1,1]) {
        const off=side*38;
        this.pad([167+.43*off,952,73-.90*off],FRONT,UP,13,38,17,RUBBER,EDGE);
      }
    }
    // Sewn keepers secure the belt. Shift the compression pouch
    // to the firing side to clear the low radio on the other hip.
    for (const side of [-1,1]) {
      const out:Point = [-.43*side,0,.90*side];
      for (const shift of [-73,73]) {
        if (!this.near) continue;
        this.pad([-16-.43*side*211+shift*.9,949,-24+.9*side*211+.43*shift],
          out,UP,38,85,38,BINDING,EDGE);
      }
    }
    this.pad([-154,940,93],[-.7,0,.71],UP,107,140,122,POUCH,EDGE);
    this.pad([-223,965,163],[-.7,0,.71],UP,115,76,37,CORDURA,BINDING);
    if(this.near) this.pad([-248,934,188],[-.7,0,.71],UP,32,53,14,HARD,EDGE);
    this.bind("Chest");
    this.loft([[89,1424,40,138,125],[129,1494,70,140,125],[156,1548,85,129,117],
      [178,1587,97,90,82]],KNIT,18,FRONT,1,undefined,true);
    this.loft([[67,1457,33,133,137],[109,1492,60,153,152],[128,1531,68,140,146],
      [122,1538,74,112,112]],CORDURA,20,FRONT,.75,undefined,true);
  }

  private sleeves(): void {
    for (const left of [false,true]) {
      const suffix = left ? "_L" : "_R", side = left ? -1 : 1;
      const shoulder = left ? [166,1464,-195] : [-25,1465,205];
      const elbow = left ? [438,1273,-38] : [75,1285,352];
      // The cuff meets the installed glove above the wrist pivot.
      const wrist = left ? [602,1377,136] : [263,1413,250];
      const start = new Vector3(...shoulder), middle = new Vector3(...elbow), end = new Vector3(...wrist);
      const upper = "UpperArm"+suffix, fore = "Forearm"+suffix, hand = "Hand"+suffix;
      const span = this.near ? 28 : 10;
      const path: Section[] = [];
      const profile = [62,87,99,97,93,91,87,88,84,86,82,88,84,82,83,83,78,73,71,76,71,67,70,66,60,58,52,54,45];
      for (let i=0;i<=span;i++) {
        const t=i/span, a=clamp(t*2.1-.19,-.18,1), b=clamp((t-.56)/.44,0,1);
        const p=start.clone().lerp(middle,a).lerp(end,b);
        if (i===0) p.y+=14;
        const r=profile[Math.round(t*28)]!;
        path.push([p.x,p.y,p.z,r,r*(.97+.04*Math.sin(t*11))]);
      }
      // A single reference axis keeps the growing creases from winding
      // around the arm at full flexion and preserves the shoulder badge.
      const guide: Point = left ? [0,.8,-1] : [0,.8,1];
      const normal = vec(guide);
      this.loft(path,CAMO,20,guide,.91,(i,angle,p)=>{
        const t = i/span;
        if (t<.17) this.bind("Shoulder"+suffix,upper,smoothstep(t,0,.17));
        else if(t<.82) this.bind(upper,fore,smoothstep(t,.48,.655));
        else this.bind(fore,hand,smoothstep(t,.85,1));
        // Diagonal tension lines converge on the crook of the arm. The
        // outer shoulder stays taut beneath the stitched unit flash.
        const bend = smoothstep(t,.26,.54)*(1-smoothstep(t,.61,.92));
        const crease = Math.sin(t*53+2.6*Math.cos(angle*2+t*7)+angle)*Math.sin(t*21-angle);
        const roll = Math.sin(t*51+1.8*Math.cos(angle+side*t*6));
        const ripple = (7*crease+6*roll)*bend + 3*crease*smoothstep(t,.12,.35);
        if (this.near) p.lerp(vec(path[i]!.slice(0,3) as Point),-ripple/path[i]![3]);
        const d = (this.near ? 4 : 2) * crease * smoothstep(t,.21,.45);
        p.addScaledVector(normal, d*Math.cos(angle));
        if (left && t < .35) {
          // Drape over the radio backing. Keep the rigid switch seated
          // against the yoke when the clavicle draws the sleeve forward.
          const drape = 1 - smoothstep(Math.hypot(p.x-227,p.y-1540,p.z+160), 22, 95);
          p.x += drape * 11;
          p.y += drape * 20;
          p.z += drape * 7;
        }
        return 9+1.7*crease+3*roll*bend-4*smoothstep(t,.88,1);
      });
      this.bind(fore,hand,.63);
      const cuff = end.clone().lerp(middle,.15);
      this.loft([.31,.27,.085,.05].map((t,i)=>{
        const p=end.clone().lerp(middle,t);
        return [p.x,p.y,p.z,i===1 ? 70 : i===2 ? 58 : 53];
      }),BINDING,16,guide);
      this.bind(upper);
      const out = vec([-.22,.25,side]).projectOnPlane(start.clone().sub(middle).normalize()).normalize();
      const badge = start.clone().lerp(middle,.33).addScaledVector(out,60);
      const up = start.clone().sub(middle).normalize();
      this.pad(badge.toArray(),out.toArray(),up.toArray(),136,144,36,PATCH,CORDURA);
      this.pad(badge.clone().addScaledVector(out,37).addScaledVector(up,14).toArray(),
        out.toArray(),up.toArray(),106,63,6,FLAG,EDGE);
      if (!this.near) continue;
      this.pad(badge.clone().addScaledVector(out,37).addScaledVector(up,-39).toArray(),
        out.toArray(),up.toArray(),74,24,7,SLING,RUBBER);
      this.bind(fore,hand,.63);
      const tab = vec([0,.88,side*.4]);
      this.pad(cuff.clone().addScaledVector(tab,43).toArray(),tab.toArray(),FORWARD,49,34,22,RUBBER,EDGE);
    }
  }

  private armor(): void {
    this.bind("Spine","Chest",.34);
    this.loft([[13,1040,-6,178,222],[10,1069,-6,190,230],
      [27,1237,1,200,233],[45,1273,9,186,223]],CORDURA,24,FRONT,.75,undefined,true);
    this.bind("Chest");
    this.loft([[12,1148,0,171,224],[18,1209,4,201,240],[51,1318,18,199,236],
      [63,1431,25,198,217],[75,1493,30,170,200],[77,1512,30,136,181]],
      CORDURA,22,FRONT,.68,undefined,true);
    // Pitch the plate toward the sternum to tuck the lower corners
    // behind the outer magazine pouches through the aim twist.
    this.pad([145,1308,64],[.903,-.135,.43],UP,343,378,98,STRAPS,SLING,.21);
    this.pad([245,1398,109],FRONT,UP,184,63,28,PATCH,EDGE);
    for (const side of [-1,1]) {
      const a = 135*side;
      const shoulder: Point[] = [[197-.43*a,1340,99+.90*a],[240-.43*a,1402,106+.90*a],
        [234-.43*a,1455,106+.90*a],[193-.43*a,1507,90+.90*a],
        [131-.43*a,1549,65+.90*a],[88-.43*a,1554,45+.90*a],[26-.43*a,1542,7+.90*a],
        [-54-.43*a,1505,-28+.90*a],[-125-.43*a,1418,-63+.90*a]];
      this.tape(shoulder,[-32,0,68],[6,7,3],BINDING);
      // A continuous padded shoulder yoke joins the rear of the plate
      // to the sloped front, covering the strap anchor on either side.
      const yoke:Section[] = [[-84-.43*a,1447,-36+.90*a,26,49],[41-.43*a,1510,18+.90*a,33,55],
        [100-.43*a,1514,44+.90*a,40,62],[170-.43*a,1480,79+.90*a,40,56],
        [211-.43*a,1438,96+.90*a,30,51]];
      this.loft(yoke,SLING,12,UP,.64);
      this.pad([201-.43*a,1438,94+.90*a],FRONT,UP,83,80,46,POLYMER,RUBBER);
      if(this.near) this.pad([242-.43*a,1442,115+.90*a],FRONT,UP,49,38,11,SLING,EDGE);
    }
    this.bind("Spine","Chest",.39);
    for (const side of [-1,0,1]) {
      const p = new Vector3(145-7*Math.abs(side),1160+side*5,67).addScaledVector(vec([.43,0,-.90]),side*106);
      const normal:Point = [.903+.037*side,0,.43-.08*side];
      const height = side===0 ? 163 : side<0 ? 176 : 170;
      const depth = side===0 ? 137 : side<0 ? 127 : 131;
      const tilt: Point = [.045*side,1,-.072*side];
      this.pad(p.toArray(),normal,tilt,111,height,depth,POUCH,EDGE,.055);
      const face=p.clone().addScaledVector(vec(normal),depth-1);
      const lid=face.clone().addScaledVector(vec(tilt),height*.5-30);
      this.pad(lid.toArray(),normal,tilt,113,82,21,CORDURA,EDGE,.04);
      const tab=lid.clone().addScaledVector(vec(tilt),-44).addScaledVector(vec(normal),18);
      this.pad(tab.toArray(),normal,tilt,28,72,9,SLING,EDGE);
      if (this.near) {
        const keeper = tab.clone().addScaledVector(vec(tilt),-17).addScaledVector(vec(normal),7);
        this.pad(keeper.toArray(),normal,tilt,33,19,7,HARD,RUBBER);
        this.tape([0,-18,-32,-42].map((t,i)=>keeper.clone().addScaledVector(vec(tilt),t)
          .addScaledVector(vec(normal),[4,9,7,-12][i]!).toArray()),[10,0,-21],[3,0,1.5],BINDING);
      }
    }
    // A push-to-talk switch ties the radio lead to the shoulder strap.
    this.bind("Chest");
    this.pad([191,1460,-164],[.71,.38,-.60],[0,1,0],85,161,57,POLYMER,RUBBER,.12);
    this.pad([196,1371,-54],FRONT,[.2,1,0],65,92,42,POLYMER,RUBBER);
    if (this.near) {
      this.pad([243,1374,-42],FRONT,UP,47,38,10,STRAPS,RUBBER);
      this.tubing([[238,1376,-59],[243,1402,-91],[236,1472,-120],[194,1522,-148],
        [119,1541,-152],[57,1539,-146],[-44,1513,-175],[-136,1460,-165],[-188,1385,-197]],7,RUBBER,[0,0,1]);
    }
    this.bind("Spine");
    for (const side of [-1,1]) {
      const out: Point = [-.43 * side,0,.90 * side];
      const p: Point = [18-71*side,1163,142*side];
      this.pad(p,out,UP,188,172,126,POUCH,EDGE,.08);
      this.pad(vec(p).addScaledVector(vec(out),112).add(new Vector3(0,43,0)).toArray(),
        out,UP,184,83,24,CORDURA,SLING);
      if(this.near) this.pad(vec(p).addScaledVector(vec(out),129).toArray(),
        out,UP,35,60,10,SLING,EDGE);
    }
  }

  private pack(): void {
    this.bind("Pack");
    const pack: Section[] = [[-147,1094,-62,113,163],[-161,1118,-76,137,191],
      [-192,1163,-88,144,190],[-195,1240,-92,145,187],[-194,1312,-92,146,188],
      [-184,1380,-87,139,178],[-169,1455,-80,124,165],[-150,1498,-71,128,148],[-119,1510,-54,96,112]];
    this.loft(pack,CORDURA,30,REAR,.40,(i,a,p)=>{
      const crease = Math.sin(a*4+i*.7);
      p.y += 5*crease;
      p.x += 4*crease;
      return 8+2*crease;
    },true);
    // Side-mounted radio fits between the carrier and the hydration bag.
    this.pad([-150,1345,-190],REAR,UP,113,231,145,POLYMER,EDGE,.1);
    if(this.near) {
      this.pad([-247,1456,-246],REAR,UP,84,54,49,HARD,EDGE);
      this.tubing([[-247,1458,-256],[-253,1491,-266],[-249,1544,-281],[-240,1627,-275]],7,RUBBER,[0,0,1]);
      this.tubing([[-247,1451,-256],[-253,1491,-266]],13,POLYMER,[0,0,1]);
    }
    this.pad([-278,1277,-141],REAR,UP,272,216,124,POUCH,EDGE,.04);
    this.pad([-365,1342,-181],REAR,UP,266,95,39,CORDURA,EDGE,.03);
    this.pad([-268,1452,-126],REAR,UP,160,50,34,PATCH,EDGE);
    for(const side of [-1,1]) {
      const z=side*81, x=-z*.46;
      this.tape([[-202+x,1116,-103+z],[-287+x,1146,-133+z],[-372+x,1189,-185+z],[-379+x,1262,-193+z],
        [-393+x,1336,-196+z],[-369+x,1381,-182+z],[-311+x,1402,-150+z],
        [-271+x,1471,-122+z],[-163+x,1481,-83+z]],[16,0,-35],[-7,0,-3],BINDING);
      this.pad([-365+x,1287,-185+z],REAR,UP,50,62,39,HARD,RUBBER);
      if(this.near) this.pad([-392+x,1289,-197+z],REAR,UP,33,34,18,SLING,RUBBER);
    }
    // Compression straps pass around the actual bag, with rigid
    // adjusters anchored at the side seams. A single flat ribbon can
    // disappear from the side when the fabric bulges in a turn.
    for(const side of [-1,1]) {
      const out:Point=[.43*side,0,-.903*side];
      for(const y of [1188,1365]) {
        const upper=y>1300, width=upper ? 188 : 199, depth=upper ? 147 : 152;
        const cx=upper ? -187 : -193, cz=upper ? -88 : -91;
        const join:Point[]=[];
        const n=this.near ? 13 : 7;
        for(let j=0;j<=n;j++) {
          const angle=.12+j*2.63/n;
          const scale=j===0 || j===n ? .75 : 1;
          const z=width*rounded(Math.sin(angle),.40)*scale*side;
          const x=depth*rounded(Math.cos(angle),.40)*scale;
          join.push([cx-.903*x+.43*z,y+9*Math.cos(angle),cz-.43*x-.903*z]);
        }
        this.tape(join,[0,-side*32,0],[out[0]*4,0,out[2]*4],SLING);
        const buckle = vec([cx-24,y,cz-12]).addScaledVector(vec(out),width-13);
        this.pad(buckle.toArray(),out,UP,65,50,27,RUBBER,EDGE);
        if(this.near) {
          this.pad(buckle.clone().addScaledVector(vec(out),25).toArray(),out,UP,48,29,9,CORDURA,EDGE);
          this.pad(buckle.clone().addScaledVector(vec(out),32).toArray(),out,UP,10,36,6,HARD,RUBBER);
        }
      }
      if(this.near){
        this.tape([[-124,1460,-59],[-185,1504,-88],[-236,1496,-112],[-269,1446,-128],
          [-291,1391,-138],[-317,1352,-151]].map(([x,y,z])=>[x!+.43*side*84,y!,z!-.903*side*84]),
          [-17,0,36],[-8,8,-4],SLING);
      }
    }
    if(this.near) {
      this.loft([[-136,1463,-161,12,18],[-160,1513,-149,14,24],[-196,1531,-136,14,24],
        [-241,1531,-41,14,24],[-231,1501,-10,14,24],[-217,1454,-3,11,18]],BINDING,10,REAR,.66);
    }
  }

  private helmet(): void {
    this.bind("Head");
    // A shaped knitted face sock fits the cheek weld. The lower edge turns
    // into the standing collar, leaving space behind the trigger thumb.
    const mask: Section[] = [[163,1445,90,94,86],[192,1471,105,101,76],[205,1498,111,108,73],
      [215,1512,111,122,80],[226,1532,113,124,87],[230,1547,116,123,94],[230,1559,116,122,99],
      [229,1576,116,121,102],[225,1591,115,123,106],[223,1601,114,125,106],[213,1647,109,135,108],
      [208,1684,110,131,113],[206,1733,110,106,91]];
    this.loft(this.near ? mask : [0,1,3,4,6,9,10,11,12].map(i=>mask[i]!),KNIT, this.near ? 28 : 18,[.993,0,.12],.92,
      (_,a,p)=>{
        const y=p.y, s=Math.sin(a), c=Math.max(0,Math.cos(a));
        const bridge=smoothstep(y,1541,1583)*(1-smoothstep(y,1591,1637));
        const cheek=smoothstep(y,1494,1534)*(1-smoothstep(y,1578,1601));
        const tension=cheek*Math.sin(.20*y-5*Math.abs(s)+1.2*s);
        p.x+=24*bridge*c**22 + 7*cheek*c**9 + 4*tension*c;
        p.z+=s*(5*tension-5*cheek*c);
        p.y+=3*Math.sin(3*a+y*.05)+14*s*s*(1-smoothstep(y,1498,1559));
        return y<1498 ? 3 : 9;
      },true);
    const shell: Section[] = this.near
      ? [[223,1641,111,154,108],[224,1649,111,186,136],[223,1663,111,188,139],
        [220,1707,111,170,134],[214,1743,111,150,123],[210,1768,111,117,101],
        [209,1788,111,77,64],[207,1796,111,39,36]]
      : [[223,1638,111,160,110],[224,1645,111,191,145],[218,1725,111,171,130],
        [210,1782,111,102,91],[207,1796,111,44,39]];
    const form = (_:number, angle:number, p:Vector3) => {
      const lower = 1-smoothstep(p.y,1659,1719);
      // Raise the sides over the ear seals and tuck the leading rim back
      // above the lens. The rear lip remains over the nape.
      p.y+=lower*(19*Math.cos(angle) + 29*Math.sin(angle)**4);
      p.x+=lower*21*Math.max(0,Math.cos(angle))**2;
      return 10-4*lower;
    };
    this.loft(shell,CAMO,36,[.993,0,.12],.9,form,true);
    if (this.near) {
      this.loft([[223,1632,111,162,115],[224,1644,111,191,142],[223,1654,111,190,142]],
        RUBBER,26,[.993,0,.12],.90,form,true);
      this.loft([[223,1671,111,190,144],[220,1695,111,182,141]],
        SLING,26,[.993,0,.12],.90,form,true);
      this.pad([391,1711,134],[.90,.41,.12],UP,82,81,17,POLYMER,RUBBER,.29);
      this.pad([403,1715,135],[.90,.41,.12],UP,43,51,17,HARD,RUBBER,.14);
      this.pad([419,1719,137],[.90,.41,.12],UP,26,24,7,RUBBER,EDGE);
      for (const side of [-1,1]) {
        this.pad([403-4*side,1707,135+29*side],[.90,.41,.12],UP,9,24,7,RUBBER,HARD,.19);
      }
      this.pad([101,1667,93],[-1,0,-.12],UP,133,67,68,PATCH,SLING);
    }
    this.visor();
    for(const side of [-1,1]) {
      const out: Point = [-.12*side,0,side];
      const base = vec([200,1612,113+93*side]);
      if (this.near) {
        // An oval seal compressed against the head, with a recessed
        // channel below the rigid outer cup.
        this.loft([[200,1612,113+82*side,53,53],[199,1612,113+100*side,70,63],
          [197,1612,113+115*side,69,62],[196,1612,113+122*side,61,55],
          [195,1612,113+132*side,64,58]],RUBBER,16,UP,.77,
          i=>[3,9,8,4,8][i]!);
      } else this.pad(base.toArray(),out,UP,117,127,40,EDGE,RUBBER,.08);
      this.pad(base.clone().addScaledVector(vec(out),36).toArray(),out,UP,106,113,25,POLYMER,EDGE,.12);
      if(this.near) {
        this.pad(base.clone().addScaledVector(vec(out),59).toArray(),out,UP,83,89,10,HARD,EDGE,.22);
        this.pad([201,1698,111+126*side],out,UP,173,39,20,POLYMER,RUBBER,.1);
        this.pad([208,1695,111+143*side],out,UP,111,16,9,STRAPS,EDGE);
        for(const k of [-1,1]) {
          const a=187+41*k;
          this.tubing([[a,1693,111+145*side],[a+1,1662,111+152*side],
            [a+4,1633,111+161*side],[a+4,1602,111+158*side]],4,POLYMER,FORWARD);
          this.pad([a+4,1604,111+151*side],out,UP,21,20,14,RUBBER,EDGE);
        }
      }
    }
    this.tubing([[226,1599,-47],[263,1553,-46],[299,1526,-28],[327,1517,12],[348,1517,61]],
      5,RUBBER,UP);
    this.loft([[337,1516,45,8],[346,1517,52,13],[357,1520,83,13],[356,1520,92,9]],RUBBER,10,UP);
  }

  private visor(): void {
    const n = this.near ? 36 : 14;
    for (const lens of [false,true]) {
      let previous: number[] = [];
      const rows = lens ? (this.near ? [-1,-.59,.12,.68,1] : [-1,0,1]) : [-1.16,-.95,1,1.16];
      for (const t of rows) {
        const row = [];
        for (let i=0;i<=n;i++) {
          const u=i*2/n-1;
          const a=u*(lens?1.064:1.36), c=Math.cos(a), s=Math.sin(a);
          const nose=1-smoothstep(Math.abs(u),.028,.31);
          const m=lens?1.015:Math.abs(t)>1 ? .86 : 1;
          const curve = 1.-.48*smoothstep(Math.abs(u),.63,1.);
          const wrap = 1.-.062*t*t;
          const point=new Vector3(223+(154+5*(1.-t*t)-3*t)*m*c,1620+(lens?23:30)*t*curve+
            Math.max(0,-t)*(lens?19:22)*nose+9*s*s-3*nose,111+120*m*s*wrap+18*c);
          row.push(this.point(point,lens?LENS:RUBBER,u,t));
        }
        if (previous.length) this.bridge(row,previous,false);
        previous=row;
      }
    }

  }

  private trousers(): void {
    // The seat turns with the belt. Its low curved edge disappears between
    // the thighs as the lead hip opens, even at the top of a stair.
    this.bind("Pelvis");
    this.loft([[-22,718,-8,83,100],[-38,748,-8,145,186],[-39,804,-8,185,223],
      [-27,882,-8,199,239],[-15,954,-8,161,192]],CAMO,20,FORWARD,.86,undefined,true);
    for (const side of [-1,1]) {
      const suffix = side < 0 ? "_L" : "_R";
      const foot = "Foot"+suffix, shin = "Shin"+suffix, thigh = "Thigh"+suffix;
      const z = 160 * side;
      this.bind(foot);
      // High padded gaiter and leather instep, bound rigidly below the
      // calf. The two compression bands sit proud of the tongue.
      this.loft([[-4,97,z,84,57],[-8,136,z,112,76],[-9,191,z,104,71],
        [0,247,z,101,77],[5,278,z,94,68],[10,292,z,70,55]],RUBBER,18,FORWARD,.83,undefined,true);
      for (const y of this.near ? [179,233] : [222]) {
        this.loft([[-4,y-21,z,92,67],[-5,y-14,z,112,80],[-3,y+14,z,111,80],
          [-3,y+21,z,94,66]],BINDING,14,FORWARD,.8,undefined,true);
        if (this.near) this.pad([52,y,z+side*48],[.45,0,side],UP,43,38,26,HARD,RUBBER);
      }
      // Pressed legs with a bloused hem, a shaped calf, paired darts at
      // the knee and a flat field beneath the sloping cargo flap.
      const cut: Section[] = [
        [5,246,z,80,61],[7,257,z,102,82],[12,271,z,104,83],[16,278,z,93,77],
        [26,292,z,117,94],[38,309,z,115,96],[59,327,z,100,86],[70,344,z,112,96],
        [103,398,z,114,97],[119,425,z,105,91],[129,444,z,115,99],[138,463,z,109,93],
        [149,485,z,117,101],[163,519,z,112,98],[167,548,z,115,98],[158,573,z,127,101],
        [152,590,z,113,92],[143,612,z,129,103],[137,628,z,123,98],[127,650,z,136,107],
        [101,701,z*.94,151,111],[79,750,z*.87,161,119],[41,801,z*.78,180,129],
        [10,822,z*.72,179,136],[-13,852,z*.69,186,139],[-16,904,z*.59,183,125],
        [-21,935,z*.56,150,110],
      ];
      const rows = this.near ? cut : [0,2,4,7,8,11,13,15,17,20,22,24,26].map(i=>cut[i]!);
      this.loft(rows,CAMO,this.near ? 28 : 16,FORWARD,.93,(_i,a,p)=>{
        const y = p.y;
        if (y<370) this.bind(foot,shin,smoothstep(y,245,347));
        else if (y<705) this.bind(shin,thigh,smoothstep(y,418,611));
        else this.bind(thigh,"Pelvis",smoothstep(y,761,941));
        const phase = side*.93 + y*.057;
        const fold = Math.sin(phase + 2*Math.sin(a*2 + phase*.21)) * Math.sin(a*3 + y*.021);
        const dart = Math.sin(a*4+phase*.81);
        const slack = (this.near ? 8 : 4) * smoothstep(y,253,315);
        p.x += Math.cos(a)*slack*(fold+.45*dart);
        p.z -= Math.sin(a)*slack*(fold+.51*dart);
        p.y += 8*Math.sin(a*2+side+.015*y)+5*fold;
        return y < 280 ? 5 : 8.7 + 2.4*fold + dart - 3*smoothstep(y,843,935);
      },true);
      this.bind(thigh);
      const out:Point = [.07,0,side], slope:Point = [-.40,1,0];
      this.pad([78,735,side*218],out,slope,179,165,51,POUCH,EDGE,.06);
      this.pad([63,777,side*259],out,slope,179,78,26,CAMO,BINDING,.06);
      if (this.near) {
        for (const k of [-1,1]) {
          this.pad([75+k*50,746+k*20,side*276],out,slope,27,57,12,BINDING,EDGE);
          this.pad([80+k*50,736+k*20,side*284],out,slope,18,18,7,HARD,RUBBER);
        }
        // Recessed stretch channels continue behind each hard knee cup.
        for (const y of [441,599]) {
          this.bind(shin,thigh,smoothstep(y,418,611));
          const x = y < 500 ? 125 : 150;
          this.loft([[x,y-24,z,94,73],[x,y-16,z,124,106],[x,y+16,z,126,106],
            [x,y+24,z,96,81]],BINDING,20,FORWARD,.94,undefined,true);
        }
      }
    }
  }

  // Turn all four edges under the trouser surface on the same flex axis.
  private kneePads(): void {
    for (const side of [-1,1]) {
      const left=side<0;
      const rows = this.near ? 12 : 6, width = this.near ? 9 : 5;
      let previous:number[]=[];
      for (let i=0; i<=rows; i++) {
        const v=2*i/rows-1, y=520+99*v;
        const flex=smoothstep(y,418,611);
        this.bind(left?"Shin_L":"Shin_R",left?"Thigh_L":"Thigh_R",flex);
        const row=[];
        for(let j=0; j<=width; j++) {
          const u=2*j/width-1;
          const wrap=1.-.34*v**4;
          const turn=32*u*u+76*u**6+80*v**6;
          const x=308+13*v-25*v*v-turn;
          row.push(this.point(new Vector3(x,y,side*160+u*wrap*100),POLYMER,u,v,
            11-5*v**6-5*u**6));
        }
        if(previous.length) this.bridge(row,previous,false);
        previous=row;
      }
    }
  }

  build(): BufferGeometry {
    this.jacket();
    this.sleeves();
    this.armor();
    this.pack();
    this.helmet();
    this.kneePads();

    this.trousers();
    return fitExtremities(this.mesh,this,true);
  }
}

export function buildBritish(mesh: SkinnedMesh): BufferGeometry {
  return new BritishKit(mesh).build();
}

// All dye calculations are in linear light. Colour and normal detail
// remain attached to the bind surface as the sleeves bend.
// Sample all three bind planes. A single planar projection produces
// streaking on the outside of a flexed sleeve and the crown of the helmet.
const CLOTH = /* glsl */ `
  varying vec3 vFace;
  vec4 printAt(vec3 p) {
    vec3 w = vFace*vFace;
    w /= max(.001, w.x+w.y+w.z);
    return w.x*texture2D(uLeaves,p.zy) + w.y*texture2D(uLeaves,p.xz) + w.z*texture2D(uLeaves,p.xy);
  }
`;

const WEAVE = /* glsl */ `
  #include <map_fragment>
  float region = floor((vRest.w * 255.0 + .1) / 16.0);
  float tone = mod(vRest.w * 255.,16.)/9.;
  vec3 p = vRest.xyz;
  // Keep the camouflage legible below the carrier in open shade. The
  // uniform pass attenuates this bounce at seams and in direct sunlight.
  float skyBounce = p.y > .93 ? 1.12 : .68;
  if(region==2.) skyBounce = 1.65;
  if(region==11. || region==8. || region==14.) skyBounce = 1.15;
  if(p.y>1.59 && (region==5. || region==2.)) skyBounce = 1.94;
  if(region==10.) skyBounce = .5;
  vec3 sampleColor = diffuseColor.rgb;
  float grain = dot(sampleColor,vec3(.43,.45,.12));
  vec2 uv = vMapUv*4096.;
  vec2 local = (uv-vec2(2278.,1830.))/vec2(74.,-74.);
  vec3 field = p + vec3(.13,.43,.07)*uSquad.y;
  vec4 fabric = printAt(field*vec3(1.86,2.78,1.94));
  float shrub = fabric.r, branch = fabric.g, fleck = fabric.b;
  vec3 printColor = mix(vec3(.023,.037,.021),vec3(.078,.078,.042),smoothstep(.38,.55,shrub+.128*(branch-.5)));
  printColor = mix(printColor,vec3(.124,.090,.053),smoothstep(.55,.62,branch-.23*shrub));
  printColor = mix(printColor,vec3(.068,.043,.020),smoothstep(.76,.84,branch-.11*shrub));
  printColor = mix(printColor,vec3(.012,.019,.009),1.0-smoothstep(.23,.31,branch+.18*shrub));
  printColor = mix(printColor,vec3(.216,.184,.121),smoothstep(.86,.94,fleck+.15*shrub-.08*branch));
  vec3 khaki = mix(vec3(.055,.064,.037),vec3(.138,.113,.062),.2+.52*uSquad.y);
  float mottled = .74 + .21*branch + .14*fleck + .15*fabric.a;
  float faded = .88 + .12*tone;
  if(region<.5){
    if (p.y<.25) {
      float edge = .041+.024*smoothstep(.15,.265,p.x);
      float cap = smoothstep(.149,.174,p.x-.002*fleck);
      vec3 suede = grain * vec3(.44,.41,.29);
      vec3 rubber = vec3(.020,.022,.018)*(.58+grain*6.);
      diffuseColor.rgb = mix(rubber,suede,(1.-cap*.8)*smoothstep(edge,edge+.004,p.y));
    } else {
      diffuseColor.rgb = mix(sampleColor,grain * vec3(.55,.65,.46),.69);
    }
  } else {
    vec3 albedo = khaki;
    float detail = clamp(.63+grain*3.15,.35,1.28);
    if(region<2.5) {
      albedo = printColor;
      if(p.y<.89) {
        float seam=abs(p.x-.17+.42*abs(p.y-.524));
        float fieldEdge=1.-smoothstep(.002,.006,abs(seam-.009));
        albedo*=.65+.35*smoothstep(.0,.006,seam)+.27*fieldEdge;
        albedo*=.78+.22*smoothstep(.236,.33,p.y);
      }
    }
    else if(region<3.5) albedo = mix(khaki*1.15,printColor,.33);
    else if(region<4.5) albedo = khaki*1.36;
    else if(region<5.5) { albedo = vec3(.024,.024,.020); detail = .85+grain*6.; }
    else if(region<6.5) albedo = khaki*.48;
    else if(region<7.5) {
      albedo = vec3(.07,.068,.055);
      detail = .81+grain*3.;
      if (p.y>1.56 && p.y<1.66 && abs(p.z-.111)>.147) {
        // Recessed speaker grille and a turned edge on the ear cup.
        vec2 cup = (uv-vec2(216.,1384.))/14.;
        float aa = max(.015,.55*fwidth(cup.y));
        float lip = max(abs(cup.x),abs(cup.y));
        float slot = max(abs(cup.x)-.59,abs(fract(4.*cup.y)-.5)-.17);
        float vent = (1.-smoothstep(-aa,aa,slot))*(1.-smoothstep(.37,.46,abs(cup.y)));
        albedo *= .73+.39*smoothstep(.70,.86,lip)-.58*vent*(1.-smoothstep(.04,.18,aa));
        albedo += vec3(.037,.034,.028)*(1.-smoothstep(.004,.04+aa,abs(lip-.79)));
      }
    }
    else if(region<8.5) albedo = khaki*.64;
    else if(region<9.5) {
      // Woven shoulder flash. The offset narrow saltire changes side at
      // the vertical centre, leaving broad and narrow pale diagonals.
      float border = min(1.-abs(local.x),1.-abs(local.y));
      float edge = max(.012,.65*fwidth(local.y));
      float diagonal = local.y - sign(local.y*local.x)*local.x;
      vec3 red = vec3(.255,.058,.037), white = vec3(.43,.396,.297), navy = vec3(.025,.044,.060);
      vec3 thread = mix(white,navy,smoothstep(.215-edge,.215+edge,abs(diagonal)));
      float offset = abs(diagonal - sign(local.x)*.063);
      thread = mix(red,thread,smoothstep(.061-edge,.061+edge,offset));
      float crossWidth = min(abs(local.x)*1.71,abs(local.y));
      thread = mix(white,thread,smoothstep(.325-edge,.325+edge,crossWidth));
      thread = mix(red,thread,smoothstep(.196-edge,.196+edge,crossWidth));
      float rib = 1.+.12*sin(local.y*102.)*(1.-smoothstep(.015,.034,edge));
      albedo = mix(vec3(.044,.047,.026),thread * rib, smoothstep(.056-edge,.056+edge,border));
    } else if(region<10.5) {
      float lens = smoothstep(.055,.153,abs(p.z-.126)*10. + (p.y-1.622)*2.);
      albedo = mix(vec3(.013),vec3(.009,.019,.025),lens);
      detail = 1.;
    } else if(region<11.5) {

      float pass = smoothstep(1.528,1.54,p.y)*(1.-smoothstep(1.578,1.593,p.y));
      float cheek = abs(p.z-.129);
      float seam = cheek-.045-(p.y-1.57)*.29-.021*smoothstep(1.57,1.604,p.y);
      vec2 cells=vec2(p.z*132.,(p.y-.25*cheek)*136.);
      cells.x+=.5*mod(floor(cells.y),2.);
      float vent = (1.-smoothstep(.12,.27,length(fract(cells)-.5))) * (1.-smoothstep(.35,.78,fwidth(cells.y)));
      albedo = mix(vec3(.049,.051,.037),khaki*.94,pass*(1.-smoothstep(-.012,.008,seam)));
      albedo *= 1.-.61*pass*vent*(1.-smoothstep(-.011,-.004,seam));
      albedo *= .55+.45*smoothstep(.0,.003,abs(seam))+.19*(1.-smoothstep(.0,.002,abs(seam-.004)));
      float gather = p.y-.52*cheek+.002*branch;
      float chin = abs(gather-1.528);
      albedo *= .62 + .38*smoothstep(.0,.008,chin) + .14*smoothstep(.015,.04,chin);
      albedo *= 1.+.14*sin(301.*gather)*smoothstep(.027,.077,cheek);
      detail = .58 + 17.*grain;
    } else if(region<12.5) {
      vec2 panelUv = abs((uv-vec2(2136.,172.))/126.);
      float hem = max(panelUv.x,panelUv.y);
      float recess = smoothstep(.68,.75,hem);
      albedo = vec3(.044,.041,.029)*(.76+.32*recess-.43*(1.-smoothstep(.0,.055,abs(hem-.70))));
      detail = .84+grain*8.;
      if(p.x>.19 || p.x<-.25) {
        // Two short sewn identification tabs on the plate and pack.
        float tab = max(abs(panelUv.x-.45)-.114,panelUv.y-.39);
        albedo += vec3(.084,.072,.047)*(1.-smoothstep(.0,.06,tab));
      }
    }
    else if(region<13.5) {
      albedo = vec3(.069,.065,.048);
      detail = .76+grain*9.;
      if (p.y < .7) {
        vec2 knee = (uv-vec2(2136.,172.))/126.;
        float arc = abs(knee.x) + .14*knee.y*knee.y;
        float rim = 1.-smoothstep(.69,.8,arc);
        float ribs = smoothstep(.33,.41,abs(fract((knee.y+.17*arc*arc)*2.95)-.5));
        albedo = mix(khaki*.52,vec3(.075,.074,.058)*(.79+.36*ribs),rim);
      }
    }
    else if (region < 14.5) {
      // Darted front pocket, twin piping and worn edges.
      float side = abs(local.x);
      float seam = smoothstep(.0,.025,abs(side-.82));
      float dart = cos(8.*local.y+5.*sin(local.x*7.))*pow(side,3.);
      float crease = local.y-.42*side+.11*sin(7.*local.x)+.05*branch;
      float fold = 1.-smoothstep(.0,.13,abs(crease+.74));
      float rolled = 1.-smoothstep(.0,.15,abs(crease+.59));
      float piping = 1.-smoothstep(.0,.032,abs(side-.75));
      float stitch = step(.38,fract(local.y*17.)) * (1.-smoothstep(.0,.037,abs(side-.69)));
      float fadedEdge = smoothstep(.53,.91,side)*smoothstep(.31,.74,fleck);
      albedo = khaki * (.56+.24*seam+.15*dart-.19*fold+.14*rolled-.26*piping+.26*stitch);
      if(uFinish.y>.5) {
        // A second layer of canvas inside the existing pocket piping.
        vec3 facing = uFinish.y==1. ? vec3(.024,.027,.016) : vec3(.152,.125,.076);
        albedo = mix(facing*(.65+.35*seam+.19*rolled-.19*fold),albedo,smoothstep(.68,.77,side));
      }
      albedo += vec3(.063,.046,.026)*fadedEdge*(.23+uSquad.x);
    } else {
      vec2 webbing = (uv-vec2(418.,782.))/78.;
      float strip = abs(fract(webbing.y*2.2+.009*sin(8.*webbing.x))-.5);
      float hem = smoothstep(.30,.36,strip);
      float bar = abs(fract(webbing.x*2.1)-.5);
      float rib = smoothstep(.01,.10,bar);
      float lip = 1.-smoothstep(.0,.029,abs(strip-.269));
      float thread = step(.33,fract(webbing.x*37.))*(1.-smoothstep(0.,.025,abs(strip-.21)));
      albedo = khaki * (.31 + .56*(1.-hem)*rib + .15*rib + .21*lip + .19*thread);
      detail = .90+grain;
      if (p.y < 1.) {
        float angle = atan(p.z+.024,p.x+.016);
        float buckle = abs(fract(2.228*angle+.07)-.5);
        float seam = abs(abs(p.y-.951)-.021);
        float rim = 1.-smoothstep(.0006,.002,seam);
        albedo = khaki * (.67 + .15*smoothstep(.0,.012,abs(p.y-.951)) + .17*rim);
        albedo *= .76 + .37*smoothstep(.108,.145,buckle);
      }
    }
    if (region==2.) {
      // Sun on the helmet crown, shoulders and knees. The sheltered
      // cloth beneath the plate keeps its original print contrast.
      float exposure = smoothstep(1.31,1.59,p.y)+.72*(1.-smoothstep(.04,.16,abs(p.y-.52)));
      albedo = mix(albedo,vec3(.19,.168,.11),.39*uSquad.x*exposure*(.31+.69*branch));
      if(p.y>1.60 && uFinish.x>.5) {
        // Follow the shell under the mount and strap. Filter the broad
        // scrim diamonds back to their average as the helmet recedes.
        vec2 dome = p.xz-vec2(.22,.111);
        if(uFinish.x==1.) {
          vec2 net = vec2(dome.x+dome.y,dome.x-dome.y)*14.;
          vec2 cell = abs(fract(net)-.5);
          float cord = 1.-smoothstep(.023,.079,min(cell.x,cell.y));
          float blur = smoothstep(.19,.62,length(fwidth(net)));
          albedo = mix(albedo*.64,vec3(.104,.088,.055)*mottled,mix(cord,.19,blur));
        } else {
          float seam = abs(dome.y-.12*dome.x)-.071;
          albedo = mix(vec3(.207,.172,.097)*mottled,albedo,smoothstep(-.006,.006,seam));
          albedo *= .43+.57*smoothstep(.002,.011,abs(seam));
        }
      }
      float clothSeam = abs(p.y-1.304 + .25*(p.z-.16) - .17*(p.x-.13));
      float fadedSeam = 1.-smoothstep(.001,.004,abs(clothSeam-.006));
      albedo *= 1. + .25*fadedSeam;
    }
    if (region==4. || region==8. || region==3.) {
      vec2 band=(uv-vec2(418.,782.))/78.;
      if (region==3.) band=(uv-vec2(2496.,452.))/72.;
      float stitch=abs(abs(band.x)-.78);
      if(region==8. && uFinish.y>.5) {
        vec3 web = uFinish.y==1. ? vec3(.202,.164,.102) : vec3(.018,.021,.014);
        albedo = mix(web,albedo,smoothstep(.68,.84,abs(band.x)));
      }
      if(region==3. && p.y<1.365) {
        float fold=band.y+.74-.12*band.x*band.x;
        albedo*=.75+.25*smoothstep(-.16,.02,fold)+.20*(1.-smoothstep(.0,.055,abs(fold)));
      }
      float thread=(1.-smoothstep(.015,.045,stitch))*step(.22,fract(band.y*16.));
      albedo *= .92+.38*thread-.23*(1.-smoothstep(.0,.048,abs(stitch-.055)));
    }
    // Cloth darkens into the underarm and quartermaster's belt, and
    // where the carrier meets a sleeve. Keep the glove and insignia clean.
    if (region == 2. || region == 3.) {
      float shadow = (1.-smoothstep(.12,.36,abs(p.x))) * (1.-smoothstep(.14,.34,abs(p.z))) *
        smoothstep(.98,1.08,p.y) * (1.-smoothstep(1.35,1.52,p.y));
      albedo *= 1.-.43*shadow;
    }
    diffuseColor.rgb = albedo * detail * mottled * mix(.34,1.,clamp(tone,0.,1.)) * faded;
  }
`;

const GLASS = /* glsl */ `
  if (region == 10.) {
    vec3 viewDir = normalize(vViewPosition);
    vec3 r = inverseTransformDirection(reflect(-viewDir, nonPerturbedNormal),viewMatrix);
    // Reflect a broad strip of sky above a warmer street. The glass is
    // shaded by its frame along the true curved edge, including the nose.
    float horizon = smoothstep(-.065,.06,r.y);
    float rim = pow(1.-clamp(dot(viewDir,nonPerturbedNormal),0.,1.),3.);
    float shade = smoothstep(.0,.12,abs(r.y-.54-.25*r.x));
    horizon *= .47+.53*shade;
    // Only the lower part of the lens sees direct sun under the helmet rim.
    float underBrim = smoothstep(1.603,1.641,p.y);
    outgoingLight -= reflectedLight.directSpecular * (.41+.43*underBrim);
    float skylight = clamp(25.*length(reflectedLight.indirectDiffuse)+12.*length(reflectedLight.directDiffuse),.48,1.);
    vec3 coating = mix(vec3(.027,.060,.087),vec3(.068,.045,.024),uSquad.y);
    float glare = 1.-smoothstep(.022,.14,abs(r.y-.25+.10*r.x));
    outgoingLight += skylight*coating*(.12+horizon+1.3*rim+.68*glare);
    outgoingLight += skylight*vec3(.061,.039,.022)*(1.-smoothstep(.018,.055,abs(r.y+.062)))*(.58+.62*rim);
    vec2 visor = abs((uv-vec2(216.,1384.))/14.);
    float edge = max(visor.x,visor.y);
    float lip = 1.-smoothstep(.01,.069+fwidth(edge),abs(edge-.91));
    outgoingLight *= 1.-.73*smoothstep(.66,.94,edge);
    outgoingLight += coating*lip*skylight*.72;
  }
  #include <opaque_fragment>
`;

export function shadeBritish(shader: Parameters<MeshStandardMaterial["onBeforeCompile"]>[0], _dye: Vector2): void {
  shader.vertexShader = "varying vec3 vFace;\n" +
    shader.vertexShader.replace("#include <begin_vertex>", "#include <begin_vertex>\n vFace = normal;");
  shader.fragmentShader = shader.fragmentShader.replace("void main() {", CLOTH + "void main() {").replace("#include <map_fragment>", WEAVE)
    .replace("#include <opaque_fragment>", GLASS)
    .replace("#include <roughnessmap_fragment>", /* glsl */ `
      #include <roughnessmap_fragment>
      if (region > 1.5) {
        float textile = region == 3. || region == 14. ? .74 : .84;
        roughnessFactor = textile + .11*(fleck-.5);
        if (region == 10.) roughnessFactor = .29;
        if (region == 7.) roughnessFactor = .39 + .12*branch;
        if (region == 13. || region == 5.) roughnessFactor = .56 + .13*fleck;
      }
    `);
}
