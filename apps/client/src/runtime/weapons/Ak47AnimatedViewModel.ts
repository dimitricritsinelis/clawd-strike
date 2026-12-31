import { AK47_MODEL_URL } from "../assetManifests";
import type { BuffType } from "../buffs/BuffTypes";
import { loadSceneModel } from "../render/sceneDelivery";
import {
  AdditiveBlending, AmbientLight, AnimationMixer, CanvasTexture, Color,
  DirectionalLight, Group, HemisphereLight,
  LoopOnce, Mesh, MeshStandardMaterial, PerspectiveCamera, PointLight,
  Quaternion, Scene, ShaderChunk, Sprite, SpriteMaterial, SRGBColorSpace, Vector3,
  type AnimationAction, type DirectionalLightShadow, type IUniform, type Object3D, type SkinnedMesh, type Texture,
} from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { DeterministicRng } from "../utils/Rng";
import { createAk47BuffGlow, type BuffWeaponEvent } from "./Ak47BuffGlow";
import { applyFirstPersonFinish, fitUniform, installContactShade } from "./Ak47Finish";
import { Ak47Motion, type Ak47MotionShot } from "./Ak47Motion";
import type { Ak47AmmoSnapshot } from "./Ak47Weapon";
import { AK47_RELOAD_DURATION_S, AK47_RELOAD_MARKS } from "./ak47ReloadMarks";
import { WEAPONS, type WeaponId } from "../combat/CombatKit";
import { installMetal, installWalnut, makeMetalGrain, receiverRelief } from "./WeaponMetal";
import { makePrimary, makeSlateHardware } from "./KitModels";
import { KitReload, loadShoulder } from "./KitReload";
import { ViewModelArm } from "./ViewModelArm";
import { ak47FeelTuning } from "./ak47FeelTuning";
import type { ViewModelLighting } from "./viewModelLighting";
import { StreetReflections } from "./StreetReflections";
import { casingGeometry, SHOT_EFFECTS, stepBrass, stepSmoke } from "./WeaponShotEffects";

type WeaponAlignmentSnapshot = {
  loaded: boolean;
  dot: number;
  angleDeg: number;
};

export type WeaponViewModel = {
  readonly viewModelScene: Scene;
  readonly viewModelCamera: PerspectiveCamera;
  load: () => Promise<void>;
  setAspect: (aspect: number) => void;
  setFrameInput: (speedMps: number, grounded: boolean, mouseDeltaX: number, mouseDeltaY: number,
    rightMps?: number, forwardMps?: number, verticalMps?: number) => void;
  updateFromMainCamera: (mainCamera: PerspectiveCamera, deltaSeconds: number) => void;
  getAlignmentSnapshot: () => WeaponAlignmentSnapshot;
  dispose: () => void;
  /** Shot facts from the fire controller. */
  triggerShotFx: (event?: Ak47MotionShot, bloodlust?: number) => void;
  /** PlayerGait reports the expected interval in seconds at each footfall. */
  onFootstep?: (intervalS: number) => void;
  onLanding?: (impactMps: number) => void;
  setWeapon: (id: WeaponId) => void;
  setAmmoState?: (ammo: Ak47AmmoSnapshot) => void;
  setBuffGlow?: (type: BuffType | null, pulse: number, simDt?: number) => void;
  onBuffEvent?: (event: BuffWeaponEvent) => void;
  onBuffShot?: (bloodlust: boolean, bottomless: boolean) => void;
  /** Project an animated weapon anchor into NDC. False if hidden or outside the viewport. */
  projectBuffPoint?: (anchor: "wrist" | "thumb" | "muzzle", out: Vector3) => boolean;
  setEnvironment?: (environment: Texture | null, streetLighting?: boolean) => void;
  /** World light at the eye; null keeps the neutral studio rig (flat preset). */
  setWorldLighting?: (lighting: ViewModelLighting | null) => void;
  /**
   * Current muzzle-flash light strength (0..1). Writes the muzzle offset from
   * the camera, in world orientation, so the world can be lit by the shot.
   */
  getMuzzleFlash?: (outOffset: Vector3) => number;
  reset?: () => void;
};

export function createAk47ViewModel(): WeaponViewModel {
  return new Ak47AnimatedViewModel();
}

const BASE_POSITION = new Vector3(.147, -.128, -.30);
// Local sockets share the rig's +X bore axis. Keep each muzzle light and
// flame at the same scale, even after returning to the original loadout.
const MOUNTS = {
  ak47: { offset: new Vector3(), muzzle: [.489, .075, 0], ejection: [-.004, .090, .026], flame: 1, fabric: 0 },
  m4: { offset: new Vector3(-.012, -.018, -.028), muzzle: [.472, .076, 0], ejection: [-.019, .083, .026], flame: .84, fabric: 1 },
  smg: { offset: new Vector3(-.009, -.032, -.085), muzzle: [.206, .072, 0], ejection: [-.077, .077, .026], flame: .61, fabric: 2 },
} as const;
const BASE_ROLL = -.065;
const VIEWMODEL_SCALE = .90;
const FLASH_VARIANTS = 4;
/** Playtest: the flash read about a third too big. Scales the whole group, so it stays seated on the muzzle. */
const FLASH_SIZE = .7;
const CASING_LIFE_S = .9;
// Once clear of the port, brass can remain in the light's wider frustum
// for most of its flight. Retire that shadow before the next rapid shot.
const CASING_CONTACT_S = .05;
const SMOKE_LIFE_S = .55;
const RAD_TO_DEG = 180 / Math.PI;
/**
 * Normalised window in which the left hand is off the handguard, so the idle
 * contact occlusion fades: it lifts off just after leaveHandguard and is back
 * on at handOnHandguard.
 */
const HAND_AWAY: readonly [number, number, number, number] = [
  (AK47_RELOAD_MARKS.leaveHandguard + .04) / AK47_RELOAD_DURATION_S,
  (AK47_RELOAD_MARKS.leaveHandguard + .12) / AK47_RELOAD_DURATION_S,
  (AK47_RELOAD_MARKS.handOnHandguard - .08) / AK47_RELOAD_DURATION_S,
  AK47_RELOAD_MARKS.handOnHandguard / AK47_RELOAD_DURATION_S,
];
const RELOAD_CLIP = "Reload";
/**
 * The Reload clip starts and ends on the Idle pose, so the viewmodel switches
 * between the two actions only at those ends and never cross-fades joints: a
 * per-joint blend between the magazine grip and the handguard grip sweeps the
 * glove through the rifle and the magazine. When a reload stops early the clip
 * itself plays the hand home instead:
 * - before the release mark (old magazine still seated) it plays backwards to
 *   its start, the reach undone;
 * - from the release on it plays forwards to its end, through the authored
 *   seat, grip-open and handguard return (a fire press after the latch).
 * Rates are multiples of the clip's own speed, reached over RETURN_RAMP_S.
 */
const RETURN_BACKWARD_RATE = 2;
const RETURN_FORWARD_RATE = 3;
const RETURN_RAMP_S = .05;
/** A reload that starts while the hand is still going home plays up to it at this rate. */
const CATCH_UP_RATE = 4;
function kitMotion(id: WeaponId) {
  if (id === "ak47") return new Ak47Motion();
  const { motion } = ak47FeelTuning;
  const { kick, sway } = motion;
  const compact = id === "smg";
  return new Ak47Motion({
    ...motion,
    kick: {
      ...kick,
      firstShotResetS: WEAPONS[id].resetS,
      backSpring: { frequency: compact ? 55 : 47, damping: .71 },
      pitchSpring: { frequency: compact ? 45 : 39, damping: .65 },
      rollSpring: { frequency: compact ? 34 : 30, damping: .58 },
    },
    sway: compact ? { ...sway, lookLagS: .014, spring: { frequency: 16, damping: .72 } } : sway,
  });
}

/**
 * The glove's glTF occlusion (ORM red) is permanent. Its ORM blue channel (metallic factor 0) holds the idle
 * contact occlusion from the handguard, multiplied in by `contactOcclusion` and faded out while the hand is away.
 */
const CONTACT_OCCLUSION_FRAGMENT = ShaderChunk.aomap_fragment.replace(
  "* aoMapIntensity + 1.0;",
  "* aoMapIntensity + 1.0;\n\tambientOcclusion *= mix( 1.0, texture2D( metalnessMap, vMetalnessMapUv ).b, contactOcclusion );",
);

function installContactOcclusion(material: MeshStandardMaterial): IUniform<number> {
  if (CONTACT_OCCLUSION_FRAGMENT === ShaderChunk.aomap_fragment) throw new Error("three.js aomap_fragment changed; update the glove contact occlusion");
  const contact: IUniform<number> = { value: 1 };
  material.userData.contactOcclusion = contact;
  material.customProgramCacheKey = () => "ak47-glove-contact-occlusion";
  material.onBeforeCompile = (shader) => {
    shader.uniforms.contactOcclusion = contact;
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nuniform float contactOcclusion;")
      .replace("#include <aomap_fragment>", CONTACT_OCCLUSION_FRAGMENT);
  };
  return contact;
}

function handAway(t01: number): number {
  const [outStart, outEnd, backStart, backEnd] = HAND_AWAY;
  const leave = Math.min(1, Math.max(0, (t01 - outStart) / (outEnd - outStart)));
  const back = Math.min(1, Math.max(0, (t01 - backStart) / (backEnd - backStart)));
  return leave * (1 - back);
}

function noiseSampler(seed: number): (x: number, y: number) => number {
  const random = new DeterministicRng(seed);
  const noise = Float32Array.from({ length: 32 * 32 }, () => random.next());
  return (x, y) => {
    const ix = Math.floor(x), iy = Math.floor(y);
    const fx = x - ix, fy = y - iy;
    const a = noise[(iy & 31) * 32 + (ix & 31)]!;
    const b = noise[(iy & 31) * 32 + ((ix + 1) & 31)]!;
    const c = noise[((iy + 1) & 31) * 32 + (ix & 31)]!;
    const d = noise[((iy + 1) & 31) * 32 + ((ix + 1) & 31)]!;
    return (a + (b - a) * fx) * (1 - fy) + (c + (d - c) * fx) * fy;
  };
}

/** Shared radial domain for the short-lived sprite maps. All detail is baked
 * once on load. The last pixels taper to transparency even after distortion. */
function effectTexture(size: number, paint: (data: Uint8ClampedArray, i: number, x: number, y: number, r: number) => void): CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  const pixels = ctx.createImageData(size, size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = 2 * x / (size - 1) - 1, v = 2 * y / (size - 1) - 1;
      const r = Math.hypot(u, v);
      if (r >= 1) continue;
      const i = (y * size + x) * 4;
      paint(pixels.data, i, u, v, r);
      if (r > .84) pixels.data[i + 3] = pixels.data[i + 3]! * (1 - r) / .16;
    }
  }
  ctx.putImageData(pixels, 0, 0);
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  return texture;
}

/** A broken, asymmetrical silhouette with a warm fringe. The bright core
 * uses ordinary alpha so a sunlit backdrop cannot bleach out its detail. */
function flashTexture(variant: number): CanvasTexture {
  const sample = noiseSampler(0x47f1a6 + variant * 101);
  const rng = new DeterministicRng(0x5a11 + variant);
  // One long tongue breaks the circular silhouette. The short ones curl
  // away independently. Taper each tip instead of fading a whole orange disc.
  const tongues = Array.from({ length: 3 + variant }, (_, i) => {
    const a = i * 2.4 + rng.range(-.55, .55);
    return {
      x: Math.cos(a), y: Math.sin(a), curve: rng.range(-.2, .2),
      width: rng.range(.035, .099), length: i === 0 ? .78 : rng.range(.22, .64),
    };
  });
  return effectTexture(256, (data, i, x, y, r) => {
    const warp = .036 + r * .32;
    const u = x + (sample(x * 7, y * 7) - .5) * warp;
    const v = y + (sample(y * 6 + 13, x * 6) - .5) * warp;
    const turbulence = .7 * sample(u * 15, v * 15) + .3 * sample(x * 43, y * 43) - .5;
    let heat = Math.exp(-33 * (u * u + v * v));
    for (const tongue of tongues) {
      const t = (u * tongue.x + v * tongue.y) / tongue.length;
      if (t <= 0 || t >= 1) continue;
      const width = tongue.width * (1.12 - t) + .012;
      const cross = (u * tongue.y - v * tongue.x + tongue.curve * t * (1 - t)) / width;
      // High-frequency breaks in the cooler tips, a continuous hot centre.
      const tip = 1 + t * 2.7 * turbulence;
      heat = Math.max(heat, Math.exp(-cross * cross) * (1.1 - .77 * t) * tip);
    }
    heat = Math.min(1, heat * (1 + turbulence * 1.22));
    data[i] = 255;
    data[i + 1] = 84 + 169 * heat;
    data[i + 2] = 11 + 206 * heat * heat;
    data[i + 3] = 255 * Math.max(0, 2.3 * heat - .31);
  });
}

function smokeTexture(variant: number): CanvasTexture {
  const sample = noiseSampler(0x5307e + 131 * variant);
  return effectTexture(144, (data, i, x, y, r) => {
    const u = x + .58 * (sample(x * 2, y * 2) - .5);
    const v = y + .58 * (sample(y * 2, x * 2 + 8) - .5);
    const body = sample(u * 3.5, v * 3.5);
    const wisps = sample(u * 12, v * 9) * .7 + sample(x * 27, y * 24) * .3;
    const density = Math.max(0, 1.56 * body + .86 * wisps - .74);
    data[i] = 215; data[i + 1] = 219; data[i + 2] = 223;
    data[i + 3] = 255 * density * (1 - r * r) ** 1.6;
  });
}

class Ak47AnimatedViewModel implements WeaponViewModel {
  readonly viewModelScene = new Scene();
  readonly viewModelCamera = new PerspectiveCamera(54, 1, .01, 10);
  private narrowView = 0;
  private readonly weaponRoot = new Group();
  private readonly modelRoot = new Group();
  private motion = new Ak47Motion();
  private readonly millGrain = makeMetalGrain();
  private akRelief: Texture | null = null;
  private kitRelief: Texture | null = null;
  private weapon: WeaponId = "ak47";
  private kitReload: KitReload | null = null;
  private arms: ViewModelArm[] = [];
  private emptyReload = false;
  private uniformKit: IUniform<number> | null = null;
  private readonly reducedMotion = typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)");
  private readonly rng = new DeterministicRng(0x47f1a5);
  private readonly alignment: WeaponAlignmentSnapshot = { loaded: false, dot: -1, angleDeg: 180 };
  private readonly flashTextures = Array.from({ length: FLASH_VARIANTS }, (_, i) => flashTexture(i));
  private readonly flashCoreMaterial = new SpriteMaterial({
    map: this.flashTextures[0]!, alphaTest: .015, transparent: true, depthWrite: false, toneMapped: false,
  });
  private readonly flashCore = new Sprite(this.flashCoreMaterial);
  // A dimmer second sheet travels beyond the hot centre on the next
  // frames. Both sheets share the baked maps but break up independently.
  private readonly flashPlume = new Sprite(new SpriteMaterial({
    map: this.flashTextures[1]!, color: 0xff9c47, alphaTest: .025, transparent: true,
    depthWrite: false, blending: AdditiveBlending, toneMapped: false,
  }));
  // Only the faint surrounding light adds to the scene.
  private readonly glowMap = effectTexture(64, (data, i, _x, _y, r) => {
    data[i] = data[i + 1] = data[i + 2] = 255;
    data[i + 3] = 255 * Math.exp(-5 * r * r);
  });
  private readonly flashGlowMaterial = new SpriteMaterial({
    map: this.glowMap, color: 0xffa83f, transparent: true, depthWrite: false, blending: AdditiveBlending, toneMapped: false,
  });
  private readonly flashGlow = new Sprite(this.flashGlowMaterial);
  private readonly flash = new Group();
  private readonly flashLight = new PointLight(0xffb565, 0, .65, 2);
  private caseGeometry = casingGeometry("ak47");
  private readonly caseMaterial = new MeshStandardMaterial({ color: 0xc38e44, metalness: .86, roughness: .29, vertexColors: true });
  private readonly smokeMaps = Array.from({ length: 3 }, (_, i) => smokeTexture(i));
  /** Casings and smoke live in the world-oriented scene, not on the camera, so turning never drags them. */
  private readonly cases = Array.from({ length: 10 }, () => ({
    mesh: new Mesh(this.caseGeometry, this.caseMaterial), velocity: new Vector3(), spin: new Vector3(), rate: 0, age: CASING_LIFE_S,
  }));
  private readonly smoke = Array.from({ length: 8 }, (_, i) => ({
    sprite: new Sprite(new SpriteMaterial({ map: this.smokeMaps[i % this.smokeMaps.length]!, transparent: true, depthWrite: false, opacity: 0 })),
    velocity: new Vector3(), age: SMOKE_LIFE_S, spin: 0, width: 0,
  }));
  private readonly key = new DirectionalLight(0xffeedc, 1.8);
  private readonly fill = new DirectionalLight(0xfff1dc, .35);
  private readonly edge = new DirectionalLight(0xe3eeff, 0);
  private buffGlow: ReturnType<typeof createAk47BuffGlow> | null = null;
  private readonly bounce = new Color(0xfff1de);
  private readonly skylight = new Color(0xdbeaff);
  private readonly hemi = new HemisphereLight(0xf2eee6, 0x554d43, .7);
  private readonly ambient = new AmbientLight(0xffffff, 0);
  private worldLit = false;
  private readonly street = new StreetReflections();
  private streetLit = false;
  private worldShadow: DirectionalLightShadow | null = null;
  private sunVisibility = 1;
  private readonly lighting = {
    sunDirection: new Vector3(), sunColor: new Color(), sunIntensity: 0, sunVisible: true,
    environmentIntensity: 0, hemiIntensity: 0,
  };
  private lookDeltaX = 0;
  private lookDeltaY = 0;
  private readonly cameraForward = new Vector3();
  private readonly barrelForward = new Vector3();
  private readonly worldQuaternion = new Quaternion();
  private readonly cameraPosition = new Vector3();
  private readonly cameraDelta = new Vector3();
  private hasCameraPosition = false;
  private model: Object3D | null = null;
  private readonly magazines: Object3D[] = [];
  private magazinesWarmed = false;
  private muzzle: Object3D | null = null;
  private ejection: Object3D | null = null;
  private mixer: AnimationMixer | null = null;
  private idleAction: AnimationAction | null = null;
  private fireAction: AnimationAction | null = null;
  private reloadAction: AnimationAction | null = null;
  private readonly idleContact: IUniform<number>[] = [];
  private readonly idleContactMaterials: MeshStandardMaterial[] = [];
  private loadPromise: Promise<void> | null = null;
  private disposed = false;
  private speed = 0;
  private rightMps = 0;
  private forwardMps = 0;
  private verticalMps = 0;
  private grounded = true;
  private flashAge = 1;
  private flashStrength = 0;
  private flashAmount = 0;
  // Visibility hides the idle effect. Its transforms must remain invertible
  // for world-to-local queries even before the first shot.
  private flashScale = .42;
  private flashVariant = -1;
  private shotPending = false;
  private caseIndex = 0;
  private smokeIndex = 0;
  private reloading = false;
  /** Gameplay reload position on the clip, in clip seconds. */
  private reloadTargetS = 0;
  /** Shown clip time; equals reloadTargetS except while going home or catching up. */
  private clipTimeS = 0;
  /** The Reload action is shown (weight 1) instead of Idle. */
  private reloadShown = false;
  /** Playing the hand home: -1 backwards to the clip start, 1 forwards to its end, 0 not. */
  private returnDirection: -1 | 0 | 1 = 0;
  private returnElapsedS = 0;
  /** A reload started while the hand was going home: play up to its position, then follow it. */
  private catchingUp = false;
  /** Last Ak47AmmoSnapshot.reloadSerial seen; a change means a new reload started. */
  private reloadSerial: number | undefined = undefined;

  constructor() {
    this.weaponRoot.name = "AK47_AnimatedPose";
    this.weaponRoot.position.copy(BASE_POSITION);
    this.weaponRoot.rotation.z = BASE_ROLL;
    this.weaponRoot.scale.setScalar(VIEWMODEL_SCALE);
    this.modelRoot.rotation.y = Math.PI / 2;
    this.weaponRoot.add(this.modelRoot);
    this.viewModelCamera.add(this.weaponRoot);
    this.viewModelScene.add(this.viewModelCamera);
    this.flash.visible = false;
    this.flash.name = "MuzzleFlame";
    this.flashCore.position.x = .025;
    this.flashCore.renderOrder = 1;
    this.flashPlume.position.x = .08;
    this.flashGlow.position.x = .05;
    // Keep the light in the rig at zero intensity between shots. Hiding it
    // with the flame would recompile the rifle and glove shaders on first fire.
    this.flashLight.position.x = .12 * FLASH_SIZE;
    this.flash.add(this.flashGlow, this.flashPlume, this.flashCore);
    // The key follows the world sun in scene space (the camera sits at the origin with the
    // player's orientation), so the rifle is lit from where the map is lit.
    this.key.position.set(-.6, 1.5, .8);
    this.key.castShadow = true;
    this.key.shadow.mapSize.set(2048, 2048);
    Object.assign(this.key.shadow.camera, { left: -.65, right: .65, top: .65, bottom: -.65, near: .1, far: 4 });
    this.key.shadow.camera.updateProjectionMatrix();
    this.key.shadow.bias = -.00003;
    this.key.shadow.normalBias = .0005;
    this.key.shadow.radius = 2;
    // Keep the skylight in world space. Turning should move highlights over
    // the glove and metal instead of pinning a reflection to the camera.
    this.fill.position.set(.95, .93, -.06);
    this.edge.position.set(-.17, .6, 1);
    this.viewModelScene.add(this.key, this.key.target, this.fill, this.edge, this.hemi, this.ambient);
    // The world caches its shadows. This separate scene contains moving hands
    // and attachments, whose contact shadows must follow every rendered pose.
    this.viewModelScene.onBeforeRender = (renderer) => {
      renderer.shadowMap.needsUpdate = true;
      // The clip parks one magazine at 0.05% scale. Keep both for the
      // warmup draw, then skip the parked one in both shadow and colour.
      if (this.magazinesWarmed) {
        for (const mag of this.magazines) mag.visible = mag.scale.x > .001;
      }
    };
    // The bare sky alone makes a rotating case look like a solid yellow
    // tube. Borrow the receiver's baked street light as it tumbles.
    this.street.install(this.caseMaterial);
    for (const item of this.cases) {
      item.mesh.visible = false;
      item.mesh.castShadow = true;
      item.mesh.scale.setScalar(VIEWMODEL_SCALE);
      this.viewModelScene.add(item.mesh);
    }
    for (const item of this.smoke) {
      item.sprite.visible = false;
      this.viewModelScene.add(item.sprite);
    }
  }

  load(): Promise<void> {
    if (this.loadPromise) return this.loadPromise;
    this.loadPromise = loadSceneModel(new GLTFLoader(), AK47_MODEL_URL).then((gltf) => {
      this.model = gltf.scene;
      if (this.disposed) { this.disposeModel(); return; }
      this.muzzle = gltf.scene.getObjectByName("MuzzleSocket") ?? null;
      this.ejection = gltf.scene.getObjectByName("EjectionSocket") ?? null;
      const clip = (name: string) => gltf.animations.find((candidate) => candidate.name === name);
      const idle = clip("Idle");
      const fire = clip("Fire");
      const reload = clip(RELOAD_CLIP);
      if (!this.muzzle || !this.ejection || !idle || !fire || !reload) {
        this.disposeModel();
        throw new Error(`AK47 viewmodel requires MuzzleSocket, EjectionSocket, Idle, Fire and ${RELOAD_CLIP}`);
      }
      this.modelRoot.add(gltf.scene);
      gltf.scene.traverse((object) => {
        const mesh = object as Mesh;
        if (!mesh.isMesh) return;
        mesh.frustumCulled = false;
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        for (const material of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
          const pbr = material as MeshStandardMaterial;
          if (pbr.name === "Urban Breacher glove" && pbr.aoMap && pbr.metalnessMap && !this.idleContactMaterials.includes(pbr)) {
            this.idleContactMaterials.push(pbr);
            this.idleContact.push(installContactOcclusion(pbr));
          }
          // The sleeve and receiver are viewed at grazing angles. Preserve
          // their fine material detail instead of blurring it into mip bands.
          for (const value of Object.values(material)) {
            if (value && typeof value === "object" && "isTexture" in value) {
              (value as Texture).anisotropy = 16;
            }
          }
        }
      });
      const finish = applyFirstPersonFinish(gltf.scene);
      this.magazines.push(gltf.scene.getObjectByName("Magazine")!, gltf.scene.getObjectByName("MagazineSpare")!);
      gltf.scene.getObjectByName("MagazineSpare_Surfaces")!.onAfterRender = () => { this.magazinesWarmed = true; };
      const solid = gltf.scene.getObjectByName("AK47_Rig_Surfaces")!;
      const hardware = makeSlateHardware();
      solid.add(hardware);
      installContactShade(gltf.scene, [hardware.material]);
      finish.heldSurfaces.push(hardware.material);
      const relief = receiverRelief(solid.children.filter(o => o instanceof Mesh).map(o => o.geometry));
      this.akRelief = relief;
      for (const surface of finish.heldSurfaces) {
        if (surface.name === "Oiled walnut handguard") installWalnut(surface, this.millGrain);
        else installMetal(surface, this.millGrain, relief, surface === hardware.material);
      }
      this.uniformKit = fitUniform(finish.clothing, this.millGrain, gltf.scene);
      for (const material of finish.heldSurfaces) this.street.install(material);
      for (const material of finish.clothing) this.street.install(material, false);
      this.buffGlow = createAk47BuffGlow(gltf.scene, this.viewModelCamera, this.glowMap, this.caseMaterial, finish);
      this.muzzle.add(this.flash, this.flashLight);
      this.mixer = new AnimationMixer(gltf.scene);
      this.idleAction = this.mixer.clipAction(idle);
      this.idleAction.play().paused = true;
      this.fireAction = this.mixer.clipAction(fire).setLoop(LoopOnce, 1);
      this.fireAction.clampWhenFinished = true;
      this.reloadAction = this.mixer.clipAction(reload).setLoop(LoopOnce, 1);
      this.reloadAction.clampWhenFinished = true;
      this.reloadAction.play().paused = true;
      this.applyReloadTime();
      this.mixer.update(0);
      this.arms = [new ViewModelArm(gltf.scene, true), new ViewModelArm(gltf.scene, false)];
      this.alignment.loaded = true;
      if (this.weapon !== "ak47") this.fitWeapon();
    });
    return this.loadPromise;
  }

  setWeapon(id: WeaponId): void {
    if (id === this.weapon) return;
    this.weapon = id;
    this.motion = kitMotion(id);
    if (this.model) this.fitWeapon();
  }

  private fitWeapon(): void {
    const root = this.model!;
    const id = this.weapon;
    this.kitReload?.dispose();
    this.kitReload = null;
    this.kitRelief?.dispose();
    this.kitRelief = null;
    this.reset();
    for (const name of ["AK47_Rig_Surfaces", "Trigger_Surfaces", "Bolt_Surfaces", "Magazine_Surfaces",
      "MagazineSpare_Surfaces", "MagazineSpare_TopRound"]) root.getObjectByName(name)!.visible = id === "ak47";
    const mount = MOUNTS[id];
    this.uniformKit!.value = mount.fabric;
    // Bonded edges on the compact glove replace the sewn bindings.
    root.traverse(part => {
      if (part instanceof Mesh && part.material.name === "Waxed flax stitching") part.visible = id !== "smg";
    });
    this.muzzle!.position.fromArray(mount.muzzle);
    this.ejection!.position.fromArray(mount.ejection);
    this.flashLight.position.x = .12 * FLASH_SIZE * mount.flame;
    this.fireAction!.timeScale = WEAPONS[id].rpm / 600;
    this.caseGeometry.dispose();
    this.caseGeometry = casingGeometry(id);
    for (const item of this.cases) item.mesh.geometry = this.caseGeometry;
    if (id !== "ak47") {
      const parts = makePrimary(id);
      installContactShade(root, [parts.material]);
      const relief = receiverRelief([parts.receiver.geometry], id);
      this.kitRelief = relief;
      installMetal(parts.material, this.millGrain, relief, true);
      this.street.install(parts.material);
      this.buffGlow!.addWeapon(parts.material, id === "smg");
      this.kitReload = new KitReload(id, root, parts);
      for (const arm of this.arms) arm.restore();
      this.kitReload.update(0, false);
      for (const arm of this.arms) arm.apply(this.motion.armPose);
    }
  }

  setAspect(aspect: number): void {
    // Keep the wrist and its return arc in the portrait frame without
    // changing the world camera, player's aim or the landscape framing.
    this.narrowView = Math.min(1, Math.max(0, (1.05 - aspect) / .59));
    this.viewModelCamera.aspect = aspect;
    this.viewModelCamera.zoom = 1 - .32 * this.narrowView;
    this.viewModelCamera.updateProjectionMatrix();
  }

  setEnvironment(environment: Texture | null, streetLighting = true): void {
    // The world owns this PMREM texture; the viewmodel borrows it without disposing it.
    this.viewModelScene.environment = environment;
    this.streetLit = !!environment && streetLighting;
    if (!this.worldLit) this.viewModelScene.environmentIntensity = .25;
  }

  setWorldLighting(lighting: ViewModelLighting | null): void {
    this.worldLit = lighting !== null;
    this.worldShadow = lighting?.sunShadow ?? null;
    if (!lighting) {
      this.key.color.set(0xffeedc);
      this.key.intensity = 1.8;
      this.key.position.set(-.6, 1.5, .8);
      this.hemi.color.set(0xf2eee6);
      this.hemi.groundColor.set(0x554d43);
      this.hemi.intensity = .7;
      this.ambient.intensity = 0;
      this.viewModelScene.environmentIntensity = .25;
      return;
    }
    this.lighting.sunDirection.copy(lighting.sunDirection);
    this.lighting.sunColor.copy(lighting.sunColor);
    this.lighting.sunIntensity = lighting.sunIntensity;
    this.lighting.sunVisible = lighting.sunVisible;
    this.hemi.color.copy(lighting.skyColor).lerp(this.skylight, .55);
    this.hemi.groundColor.copy(lighting.groundColor).lerp(this.bounce, .32);
    this.lighting.hemiIntensity = lighting.hemiIntensity;
    this.ambient.color.copy(lighting.ambientColor).lerp(this.bounce, .6);
    this.ambient.intensity = lighting.ambientIntensity;
    this.lighting.environmentIntensity = lighting.environmentIntensity;
  }

  setFrameInput(speedMps: number, grounded: boolean, mouseDeltaX: number, mouseDeltaY: number,
    rightMps = 0, forwardMps = 0, verticalMps = 0): void {
    this.speed = speedMps;
    this.rightMps = rightMps;
    this.forwardMps = forwardMps;
    this.verticalMps = verticalMps;
    this.grounded = grounded;
    this.lookDeltaX = mouseDeltaX;
    this.lookDeltaY = mouseDeltaY;
  }

  setAmmoState(ammo: Ak47AmmoSnapshot): void {
    this.reloading = ammo.reloading;
    if (ammo.reloading) this.emptyReload = !!ammo.emptyReload;
    const duration = WEAPONS[this.weapon].reload.end;
    if (ammo.reloading) this.reloadTargetS = Math.min(1, Math.max(0, ammo.reloadT01)) * duration;
    // A new reload while the previous one is still shown, e.g. a pre-release
    // press that fires the last round and reloads on the same frame.
    const serial = ammo.reloadSerial;
    const restarted = ammo.reloading && this.reloadShown && serial !== undefined
      && this.reloadSerial !== undefined && serial !== this.reloadSerial;
    if (serial !== undefined) this.reloadSerial = serial;
    if (!this.reloadShown) {
      // Clip time 0 is the Idle pose, so a new reload switches over at once.
      if (ammo.reloading) {
        this.reloadShown = true;
        this.clipTimeS = this.reloadTargetS;
      }
    } else if (restarted || !ammo.reloading) {
      // Stopped or restarted: the hand goes home along the clip (see RETURN_*).
      if (this.returnDirection === 0) this.startReturn(duration);
      this.catchingUp = false;
    } else if (this.returnDirection === 0 && !this.catchingUp) {
      // Follows gameplay exactly, including scrubbed (hand-built) snapshots.
      this.clipTimeS = this.reloadTargetS;
    }
    this.applyReloadTime();
  }

  private startReturn(duration: number): void {
    this.returnElapsedS = 0;
    if (this.clipTimeS <= 1e-4) this.finishReturn(0);
    else if (this.clipTimeS >= duration - 1e-4) this.finishReturn(duration);
    else this.returnDirection = this.clipTimeS < WEAPONS[this.weapon].reload.release ? -1 : 1;
  }

  /** The hand is home (clip start or end, both the Idle pose). */
  private finishReturn(clipTimeS: number): void {
    this.returnDirection = 0;
    if (this.reloading) {
      this.clipTimeS = 0;
      this.catchingUp = this.reloadTargetS > 0;
      if (!this.catchingUp) this.clipTimeS = this.reloadTargetS;
    } else {
      this.clipTimeS = clipTimeS;
      this.reloadShown = false;
    }
  }

  /** Advances a return or catch-up on the render clock. */
  private advanceReloadClip(dt: number): void {
    const duration = WEAPONS[this.weapon].reload.end;
    if (this.returnDirection !== 0) {
      const forward = this.returnDirection > 0;
      const peak = forward ? RETURN_FORWARD_RATE : RETURN_BACKWARD_RATE;
      this.returnElapsedS += dt;
      const ramp = Math.min(1, this.returnElapsedS / RETURN_RAMP_S);
      // Forwards continues the clip's own motion, so it starts at 1x; backwards reverses it from rest.
      const rate = forward ? 1 + (peak - 1) * ramp : peak * ramp;
      this.clipTimeS += this.returnDirection * rate * dt;
      if (forward && this.clipTimeS >= duration) this.finishReturn(duration);
      else if (!forward && this.reloading && this.clipTimeS <= this.reloadTargetS) {
        // Going back met the new reload coming forward: follow it from here.
        this.returnDirection = 0;
        this.clipTimeS = this.reloadTargetS;
      } else if (!forward && this.clipTimeS <= 0) this.finishReturn(0);
    } else if (this.catchingUp) {
      this.clipTimeS += CATCH_UP_RATE * dt;
      if (this.clipTimeS >= this.reloadTargetS) {
        this.clipTimeS = this.reloadTargetS;
        this.catchingUp = false;
      }
    }
    this.applyReloadTime();
  }

  /** Clip time, action weights and the idle contact occlusion. */
  private applyReloadTime(): void {
    const action = this.reloadAction;
    if (action) {
      action.paused = true;
      action.time = this.kitReload?.handTime(this.clipTimeS, this.emptyReload) ?? this.clipTimeS;
    }
    const shown = this.reloadShown ? 1 : 0;
    this.idleAction?.setEffectiveWeight(1 - shown);
    action?.setEffectiveWeight(shown);
    const away = handAway((action?.time ?? 0) / AK47_RELOAD_DURATION_S) * shown;
    for (const contact of this.idleContact) contact.value = 1 - away;
  }

  onFootstep(intervalS: number): void {
    this.motion.onFootstep(intervalS);
  }

  onLanding(impactMps: number): void {
    this.motion.onLanding(impactMps);
  }

  triggerShotFx(event?: Ak47MotionShot, bloodlust = 0): void {
    if (!this.alignment.loaded) return;
    const reduced = this.reducedMotion && this.reducedMotion.matches;
    const { flash, brass, smoke: vapor } = SHOT_EFFECTS[this.weapon];
    this.motion.shot(event);
    this.fireAction?.reset().play();
    this.flashAge = 0;
    this.shotPending = true;
    this.flash.visible = true;
    this.flashVariant = (this.flashVariant + this.rng.int(1, FLASH_VARIANTS)) % FLASH_VARIANTS;
    this.flashCoreMaterial.map = this.flashTextures[this.flashVariant]!;
    const turn = this.rng.range(-1, 1);
    this.flashCoreMaterial.rotation = reduced ? turn * Math.PI : flash.angle + flash.spread * turn;
    this.flashPlume.material.map = this.flashTextures[(this.flashVariant + 1) % FLASH_VARIANTS]!;
    this.flashPlume.material.rotation = this.flashCoreMaterial.rotation + 1.4;
    this.flashPlume.material.color.setHex(reduced ? 0xff9c47 : flash.tint);
    this.flash.scale.setScalar(FLASH_SIZE * MOUNTS[this.weapon].flame);
    this.flashScale = this.rng.range(.34, .44);
    this.flashStrength = this.rng.range(.8, 1);
    this.viewModelCamera.updateMatrixWorld(true);
    const casing = this.cases[this.caseIndex++ % this.cases.length]!;
    this.ejection!.getWorldPosition(casing.mesh.position);
    // Keep the low, unboosted arc in reduced motion. Otherwise leave the
    // port along the rifle's own axis and tumble around one constant axis.
    if (reduced) {
      casing.velocity.set(this.rng.range(1.1, 1.55), this.rng.range(.55, .9), this.rng.range(.05, .35))
        .applyQuaternion(this.viewModelCamera.quaternion);
      casing.spin.set(this.rng.range(-8, 8), this.rng.range(14, 26), this.rng.range(18, 32));
      casing.rate = 0;
      casing.mesh.quaternion.copy(this.viewModelCamera.quaternion);
      casing.mesh.rotateZ(Math.PI / 2 + this.rng.range(-.25, .25));
    } else {
      casing.velocity.set(brass.right + this.rng.range(-.17 - .3 * bloodlust, .17 + .45 * bloodlust),
        brass.up + this.rng.range(-.13 + .2 * bloodlust, .13 + 1.35 * bloodlust),
        brass.back + this.rng.range(-.13 - .46 * bloodlust, .13)).applyQuaternion(this.viewModelCamera.quaternion);
      casing.spin.set(this.rng.range(.74, 1.12), this.rng.range(-.38, .42), this.rng.range(.25, .80));
      casing.rate = brass.tumble * casing.spin.length() * (1 + .65 * bloodlust);
      casing.spin.normalize();
      this.ejection!.getWorldQuaternion(casing.mesh.quaternion);
      casing.mesh.rotateZ(-Math.PI / 2 + this.rng.range(-.19, .19));
    }
    casing.age = 0;
    casing.mesh.castShadow = true;
    casing.mesh.visible = true;
    const smoke = this.smoke[this.smokeIndex++ % this.smoke.length]!;
    this.muzzle!.getWorldPosition(smoke.sprite.position);
    if (reduced) {
      smoke.velocity.set(this.rng.range(-.15, .08), this.rng.range(.15, .32), this.rng.range(-.42, -.2))
        .applyQuaternion(this.viewModelCamera.quaternion);
    } else {
      smoke.velocity.set(vapor.forward * this.rng.range(.78, 1.22), vapor.rise * this.rng.range(.74, 1.18),
        this.rng.range(-vapor.fan, vapor.fan)).applyQuaternion(this.muzzle!.getWorldQuaternion(this.worldQuaternion));
    }
    smoke.spin = this.rng.range(-1.5, 1.5);
    smoke.sprite.material.rotation = reduced ? this.rng.range(-Math.PI, Math.PI) : this.rng.range(-.92, .16);
    smoke.width = reduced ? this.rng.range(.13, .21) : vapor.width * this.rng.range(.8, 1.17);
    smoke.age = 0;
  }

  getMuzzleFlash(outOffset: Vector3): number {
    if (!this.muzzle || !this.flash.visible) return 0;
    this.flashLight.getWorldPosition(outOffset);
    return this.flashAmount;
  }

  updateFromMainCamera(mainCamera: PerspectiveCamera, deltaSeconds: number): void {
    const dt = Number.isFinite(deltaSeconds) ? Math.max(0, Math.min(.1, deltaSeconds)) : 0;
    // Intentional look input excludes gameplay recoil and camera shake.
    this.motion.reducedMotion = this.reducedMotion && this.reducedMotion.matches;
    this.motion.update(dt, this.speed, this.grounded,
      dt > 0 ? -this.lookDeltaX * .002 / dt : 0,
      dt > 0 ? -this.lookDeltaY * .002 / dt : 0,
      this.rightMps, this.forwardMps, this.verticalMps);
    this.lookDeltaX = this.lookDeltaY = 0;
    this.viewModelCamera.quaternion.copy(mainCamera.quaternion);
    // Casings and smoke stay where they were thrown while the player moves.
    if (this.hasCameraPosition) this.cameraDelta.copy(mainCamera.position).sub(this.cameraPosition);
    else this.cameraDelta.set(0, 0, 0);
    this.cameraPosition.copy(mainCamera.position);
    this.hasCameraPosition = true;
    if (this.cameraDelta.lengthSq() > 4) this.cameraDelta.set(0, 0, 0);
    const pose = this.motion.pose;
    this.weaponRoot.position.set(BASE_POSITION.x + pose.x, BASE_POSITION.y + pose.y, BASE_POSITION.z + pose.z);
    this.weaponRoot.position.add(MOUNTS[this.weapon].offset);
    this.weaponRoot.position.x -= .061 * this.narrowView;
    this.weaponRoot.position.y -= .075 * this.narrowView;
    this.weaponRoot.rotation.set(pose.pitch, pose.yaw, BASE_ROLL + pose.roll);
    this.advanceReloadClip(dt);
    if (this.reloadShown && !this.motion.reducedMotion) {
      loadShoulder(this.weaponRoot, this.weapon, this.clipTimeS, this.emptyReload, this.viewModelCamera.aspect);
    }
    for (const arm of this.arms) arm.restore();
    // Keep the bolt's first visible pose even when a slow frame spans its entire cycle.
    this.mixer?.update(this.shotPending ? Math.min(dt, 1 / 60) : dt);
    this.kitReload?.update(this.reloadShown ? this.clipTimeS : 0, this.emptyReload);
    for (const arm of this.arms) arm.apply(this.motion.armPose);
    if (!this.shotPending) this.flashAge += dt;
    this.shotPending = false;
    const reduced = this.motion.reducedMotion;
    const { flash, smoke: vapor } = SHOT_EFFECTS[this.weapon];
    const life = Math.max(0, 1 - this.flashAge / (reduced ? .06 : flash.seconds));
    this.flash.visible = life > 0;
    const glow = life * life * this.flashStrength;
    this.flashAmount = glow * (reduced ? 1 : flash.spill);
    // The tips peel off as the core expands. Keep the spill in step with
    // the short pulse, then let the independently moving smoke take over.
    const core = this.flashScale * (.97 + .22 * (1 - life));
    if (reduced) this.flashCore.scale.setScalar(core);
    else this.flashCore.scale.set(core * flash.width, core * flash.height, core);
    this.flashCoreMaterial.alphaTest = .015 + .12 * (1 - life);
    this.flashCoreMaterial.opacity = (.62 + .38 * this.flashStrength) * life ** 2.7;
    this.flashPlume.position.x = .08 + (reduced ? .14 : flash.travel) * (1 - life);
    const plume = this.flashScale * (.95 + .42 * (1 - life));
    if (reduced) this.flashPlume.scale.setScalar(plume);
    else this.flashPlume.scale.set(plume * flash.height, plume * flash.width, plume);
    this.flashPlume.material.opacity = (.30 + .85 * (1 - life)) * glow;
    this.flashGlow.scale.setScalar(this.flashScale * (1.22 + .49 * (1 - life)));
    this.flashGlowMaterial.opacity = .21 * this.flashAmount;
    this.flashLight.intensity = (.19 + .09 * this.sunVisibility) * this.flashAmount;
    this.updateLighting(dt);
    for (const casing of this.cases) {
      if (casing.age >= CASING_LIFE_S) continue;
      casing.age += dt;
      if (casing.rate) {
        stepBrass(casing.mesh.position, casing.velocity, dt);
        casing.mesh.rotateOnAxis(casing.spin, casing.rate * dt);
        casing.mesh.castShadow = casing.age <= CASING_CONTACT_S;
      } else {
        casing.velocity.y -= dt * 9.81;
        casing.mesh.position.addScaledVector(casing.velocity, dt);
        casing.mesh.rotateX(casing.spin.x * dt);
        casing.mesh.rotateY(casing.spin.y * dt);
        casing.mesh.rotateZ(casing.spin.z * dt);
      }
      casing.mesh.position.sub(this.cameraDelta);
      // Below the eye by a body height it has hit the ground out of view.
      casing.mesh.visible = casing.age < CASING_LIFE_S && casing.mesh.position.y > -1.4;
      if (!casing.mesh.visible) casing.age = CASING_LIFE_S;
    }
    const smokeLife = reduced ? SMOKE_LIFE_S : vapor.seconds;
    for (const smoke of this.smoke) {
      if (smoke.age >= SMOKE_LIFE_S) continue;
      smoke.age += dt;
      if (smoke.age >= smokeLife) {
        smoke.age = SMOKE_LIFE_S;
        smoke.sprite.visible = false;
        smoke.sprite.material.opacity = 0;
        continue;
      }
      const t = smoke.age / smokeLife;
      if (reduced) {
        smoke.velocity.multiplyScalar(Math.exp(-dt * 2.5));
        smoke.velocity.y += dt * .08;
        smoke.sprite.position.addScaledVector(smoke.velocity, dt);
      } else stepSmoke(smoke.sprite.position, smoke.velocity, vapor.drag, dt);
      smoke.sprite.position.sub(this.cameraDelta);
      smoke.sprite.visible = smoke.age > .03;
      const width = .046 + Math.sqrt(t) * smoke.width;
      // The high-velocity carbine puff stretches along the bore first.
      // The compact vents a short curl. Both rise as the gas slows.
      const jet = reduced ? 0 : vapor.forward * (1 - t) ** 2;
      smoke.sprite.scale.set(width * (1 + .66 * jet), width * (1.05 + 1.18 * t - .67 * jet), 1);
      const spinPhase = reduced ? t : t - .5 * dt / smokeLife;
      smoke.sprite.material.rotation += smoke.spin * dt * (2.4 - 2.2 * spinPhase);
      const swell = Math.min(1, (smoke.age - .03) / .055);
      smoke.sprite.material.opacity = Math.max(0, swell) * (1 - t) ** 1.65 * (reduced ? .43 : vapor.opacity);
      const shade = .56 + .44 * this.sunVisibility;
      const heat = reduced ? 0 : (1 - t) ** 4;
      smoke.sprite.material.color.setRGB(shade, shade * (1 - .08 * heat), shade * (1 - .2 * heat));
    }
    this.viewModelCamera.updateMatrixWorld(true);
    this.buffGlow?.update();
    mainCamera.getWorldDirection(this.cameraForward);
    this.modelRoot.getWorldQuaternion(this.worldQuaternion);
    this.barrelForward.set(1, 0, 0).applyQuaternion(this.worldQuaternion);
    this.alignment.dot = Math.max(-1, Math.min(1, this.cameraForward.dot(this.barrelForward)));
    this.alignment.angleDeg = Math.acos(this.alignment.dot) * RAD_TO_DEG;
  }

  setBuffGlow(type: BuffType | null, pulse: number, simDt = 0): void {
    this.buffGlow?.set(type, pulse, simDt, !!this.reducedMotion && this.reducedMotion.matches);
  }

  onBuffEvent(event: BuffWeaponEvent): void {
    this.buffGlow?.event(event);
  }

  onBuffShot(bloodlust: boolean, bottomless: boolean): void {
    this.buffGlow?.shot(bloodlust, bottomless);
  }

  projectBuffPoint(anchor: "wrist" | "thumb" | "muzzle", out: Vector3): boolean {
    if (!this.buffGlow || !this.muzzle) return false;
    if (anchor === "muzzle") out.setFromMatrixPosition(this.muzzle.matrixWorld).applyMatrix4(this.viewModelCamera.matrixWorldInverse);
    else this.buffGlow.handPoint(anchor, out);
    if (out.z >= -this.viewModelCamera.near) return false;
    out.applyMatrix4(this.viewModelCamera.projectionMatrix);
    return Math.abs(out.x) <= 1 && Math.abs(out.y) <= 1;
  }

  private updateLighting(dt: number): void {
    const mapped = this.street.setShadow(this.streetLit ? this.worldShadow : null, this.cameraPosition,
      this.viewModelCamera.quaternion);
    if (!this.worldLit) {
      this.street.update(0, 0, false, 0);
      this.fill.color.set(0xfff1dc);
      this.fill.intensity = .35;
      this.edge.intensity = 0;
      return;
    }
    // Ease between sun and shade so crossing a shadow edge does not pop.
    const target = this.lighting.sunVisible ? 1 : 0;
    this.sunVisibility += (target - this.sunVisibility) * (1 - Math.exp(-dt * 7));
    // Exposed metal reflects far more sky and warm stone than it does
    // under awnings. A fixed environment made the top edge look painted on.
    const lit = this.sunVisibility;
    this.street.update(this.cameraPosition.x, this.cameraPosition.z, this.streetLit, lit);
    this.viewModelScene.environmentIntensity = this.lighting.environmentIntensity * (1.90 + 1.50 * lit);
    this.hemi.intensity = this.lighting.hemiIntensity * (.97 + .37 * lit);
    this.key.color.copy(this.lighting.sunColor).lerp(this.bounce, .64);
    this.key.intensity = this.lighting.sunIntensity * (mapped ? .655 : .085 + .57 * lit);
    // Subtle warm fill on the shadow side and a cool grazing highlight
    // in shade so the silhouette survives a dark wall.
    this.fill.color.copy(this.bounce).lerp(this.hemi.groundColor, .24);
    this.fill.intensity = this.streetLit ? .29 + .43 * lit : .55 + .55 * lit;
    this.edge.intensity = this.streetLit ? .24 + .18 * lit : .44 + .22 * lit;
    this.key.position.copy(this.lighting.sunDirection).multiplyScalar(2);
    this.key.target.position.set(0, 0, 0);
    this.key.target.updateMatrixWorld();
  }

  getAlignmentSnapshot(): WeaponAlignmentSnapshot { return this.alignment; }

  reset(): void {
    this.onBuffEvent("clear");
    this.motion.reset();
    this.speed = this.rightMps = this.forwardMps = this.verticalMps = 0;
    this.grounded = true;
    this.rng.reset();
    for (const arm of this.arms) arm.restore();
    this.mixer?.stopAllAction();
    this.idleAction?.reset().play();
    if (this.idleAction) this.idleAction.paused = true;
    this.reloadAction?.reset().play();
    if (this.reloadAction) this.reloadAction.paused = true;
    this.reloading = false;
    this.emptyReload = false;
    this.reloadTargetS = 0;
    this.clipTimeS = 0;
    this.reloadShown = false;
    this.returnDirection = 0;
    this.returnElapsedS = 0;
    this.catchingUp = false;
    this.reloadSerial = undefined;
    this.applyReloadTime();
    this.mixer?.update(0);
    this.kitReload?.update(0, false);
    // A restart can draw this frame before the next camera tick.
    for (const arm of this.arms) arm.apply(this.motion.armPose);
    this.flashAge = 1;
    this.flashStrength = this.flashAmount = 0;
    this.flashVariant = -1;
    this.shotPending = false;
    this.lookDeltaX = this.lookDeltaY = 0;
    this.caseIndex = this.smokeIndex = 0;
    this.hasCameraPosition = false;
    this.flash.visible = false;
    this.flashLight.intensity = 0;
    for (const item of this.cases) { item.age = CASING_LIFE_S; item.mesh.visible = false; }
    for (const item of this.smoke) {
      item.age = SMOKE_LIFE_S;
      item.sprite.visible = false;
      item.sprite.material.opacity = 0;
    }
  }

  private disposeModel(): void {
    this.kitReload?.dispose();
    this.kitReload = null;
    this.kitRelief?.dispose();
    this.kitRelief = null;
    this.buffGlow?.dispose();
    this.buffGlow = null;
    this.flash.removeFromParent();
    this.flashLight.removeFromParent();
    const textures = new Set<Texture>();
    const materials = new Set<MeshStandardMaterial>();
    this.model?.traverse((object) => {
      const mesh = object as Mesh;
      if (!mesh.isMesh) return;
      if ((mesh as SkinnedMesh).isSkinnedMesh) (mesh as SkinnedMesh).skeleton.dispose();
      mesh.geometry.dispose();
      for (const material of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
        materials.add(material as MeshStandardMaterial);
        for (const value of Object.values(material)) {
          if (value && typeof value === "object" && "isTexture" in value) textures.add(value as Texture);
        }
      }
    });
    for (const texture of textures) texture.dispose();
    for (const material of materials) material.dispose();
    this.model?.removeFromParent();
    this.arms.length = 0;
    this.idleContactMaterials.length = 0;
    this.idleContact.length = 0;
    this.magazines.length = 0;
    this.model = null;
  }

  dispose(): void {
    this.disposed = true;
    this.reset();
    if (this.model) this.mixer?.uncacheRoot(this.model);
    this.disposeModel();
    for (const texture of this.flashTextures) texture.dispose();
    this.glowMap.dispose();
    this.millGrain.dispose();
    this.street.dispose();
    this.akRelief?.dispose();
    this.flashCoreMaterial.dispose();
    this.flashPlume.material.dispose();
    this.flashGlowMaterial.dispose();
    this.caseGeometry.dispose();
    this.caseMaterial.dispose();
    for (const texture of this.smokeMaps) texture.dispose();
    for (const item of this.smoke) item.sprite.material.dispose();
    this.viewModelScene.traverse((object) => {
      if (object instanceof DirectionalLight) object.shadow.dispose();
    });
    this.viewModelScene.environment = null;
    this.viewModelScene.clear();
  }
}
