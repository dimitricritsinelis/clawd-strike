import { SquadRifle } from "./SquadRifle";
import { SquadUniform } from "./SquadUniform";
import { supportSamples } from "./RaiderSupport";
import { FALL_SETTLED_S } from "./RaiderFall";
import type { WorldColliders } from "../sim/collision/WorldColliders";
import { resolveEnemyHitDamage } from "../combat/enemyHitZone";
import type { SquadId } from "../combat/CombatKit";
import { RAIDER_MODEL_URL } from "../assetManifests";
import { registerActorShadow } from "../render/ActorShadows";
import { loadSceneModel } from "../render/sceneDelivery";
import {
  AdditiveBlending,
  BackSide,
  CanvasTexture,
  Vector4,
  CylinderGeometry,
  DetachedBindMode,
  DoubleSide,
  FrontSide,
  Group,
  Mesh,
  MeshStandardMaterial,
  SkinnedMesh,
  MathUtils,
  Object3D,
  Quaternion,
  Scene,
  Sphere,
  SphereGeometry,
  Sprite,
  SpriteMaterial,
  Vector3,
  type AnimationClip,
} from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { clone as cloneSkeleton } from "three/examples/jsm/utils/SkeletonUtils.js";
import { disposeObjectRoot } from "../utils/disposeObjectRoot";
import { EnemyNameplate } from "./EnemyNameplate";
import type { RaiderPose } from "./RaiderPosture";
import type { TraversalSurfaceResolver } from "../sim/TraversalSurfaceResolver";
import {
  FLINCH_PITCH_RAD,
  FLINCH_YAW_RAD,
  FlinchSpring,
  RaiderAnimation,
  RaiderMotion,
  resolveHitReactionFrame,
} from "./RaiderAnimation";

// Budget ratchet for future asset swaps: at 10 enemies per wave, a model above
// this leaves the whole wave near half the map's remaining tri headroom.
//
// Pinned just above the shipping Raider_Low plus rifle count so a
// heavier re-export actually trips it. Keep this in step with the asset: a
// threshold at or above whatever ships can never fire and protects nothing,
// which is exactly how the earlier 30,000 sat uselessly above a 24,986-tri
// model for an entire release cycle.
const MODEL_MAX_TRIS_WARN = 8_000;
const MODEL_FACING_FIXUP_YAW_RAD = Math.PI * 0.5;

const BODY_RADIUS_M = 0.28;
const BODY_HEIGHT_M = 1.2;
const HEAD_RADIUS_M = 0.18;
const HEAD_Y_OFFSET = 1.4;
const FALLBACK_MUZZLE_X_OFFSET = 0.24;
const FALLBACK_MUZZLE_Y_OFFSET = 1.1;
const FALLBACK_MUZZLE_Z_OFFSET = 0.38;

const BODY_COLOR = 0x2a2e2a;
const HEAD_COLOR = 0x3a2e28;

const MUZZLE_FLASH_DURATION_S = 0.085;

// Short pulse on the struck raider, independent of its authored lighting.
export const HIT_FLASH_DURATION_S = 0.07;

// Only the temporary loading capsule uses a rigid tip. The rig articulates in world space.
const RAIDER_LIFETIME_S = 3.65;
const FADE_START_S = 3.12;
export const DEATH_DURATION_S = 0.55;
export const DEATH_FALL_DURATION_S = 0.4;
export const DEATH_FALL_RAD = 80 * Math.PI / 180;
export const DEATH_SINK_M = 0.15;

/** Render-only reaction to a hit; direction is the bullet's horizontal travel. */
export type EnemyVisualHitReaction = Readonly<{
  oneTap?: boolean;
  dirX: number;
  dirZ: number;
  headshot: boolean;
  /** Bullet entry point, when known; picks the twist side of a head-on hit. */
  hitX?: number;
  hitY?: number;
  hitZ?: number;
}>;

/** Fall angle (ease-in over 0.4 s), sink (ease-in over the full 0.55 s) and visibility at time t after death. */
export function resolveDeathPose(elapsedS: number): { fallRad: number; sinkM: number; visible: boolean } {
  const t = Math.max(0, elapsedS);
  const fall = Math.min(1, t / DEATH_FALL_DURATION_S);
  const sink = Math.min(1, t / DEATH_DURATION_S);
  return { fallRad: DEATH_FALL_RAD * fall * fall, sinkM: DEATH_SINK_M * sink * sink, visible: t < DEATH_DURATION_S };
}

type FlashableMaterial = MeshStandardMaterial;
// A local catch of light on disturbed fibres. Preserve the actor's silhouette
// and shadow even on the first frame of a hit.
const HIT_RESPONSE = /* glsl */ `
  if (uHit.w > 0.0) {
    vec3 viewDir = normalize(vViewPosition);
    // Entry points are on the combat box. Measure across the shot line, so
    // the depth gap between that box and a bent limb doesn't hide the hit.
    vec3 entry = (viewMatrix * vec4(uHit.xyz, 1.0)).xyz;
    vec3 offset = entry - viewDir * dot(entry, viewDir);
    float spot = 1.0 - smoothstep(0.0, 0.032, dot(offset, offset));
    outgoingLight += uHit.w * spot * (0.38 * outgoingLight + vec3(.041,.033,.023));
  }
  #include <opaque_fragment>
`;

/**
 * Gives one cloned model its own copies of the (template-shared) lit
 * materials so a hit can drive a local shader uniform without touching
 * any other enemy. Textures and shader programs stay shared; draw calls are
 * unchanged. Returns the per-instance clones.
 */
export function instanceEnemyMaterials(root: Object3D): FlashableMaterial[] {
  const clones = new Map<FlashableMaterial, FlashableMaterial>();
  const own = (material: unknown): unknown => {
    if (!(material instanceof MeshStandardMaterial)) return material;
    let clone = clones.get(material);
    if (!clone) {
      clone = material.clone();
      // Material.copy drops shader hooks; keep any so the clone shares the program.
      clone.onBeforeCompile = material.onBeforeCompile;
      clone.customProgramCacheKey = material.customProgramCacheKey;
      clones.set(material, clone);
    }
    return clone;
  };
  root.traverse((child) => {
    // The rifle fades with the body but stays outside the hit pulse.
    if (!(child instanceof Mesh) || child.name === "Raider_Rifle") return;
    child.material = Array.isArray(child.material)
      ? child.material.map((material) => own(material))
      : own(child.material);
  });
  return [...clones.values()];
}

const _fallAxis = new Vector3();
const _fallQuat = new Quaternion();
const _yawQuat = new Quaternion();
const _up = new Vector3(0, 1, 0);
const _head = new Vector3();
let enemyVisualModelStreamingEnabled = true;

type EnemyModelTemplate = {
  template: Object3D;
  animations: AnimationClip[];
};

let enemyModelTemplate: Promise<EnemyModelTemplate> | null = null;

export async function preloadEnemyVisualAssets(): Promise<Object3D> {
  const warmupLoader = new GLTFLoader();
  return (await loadEnemyModelTemplate(warmupLoader)).template;
}

export function setEnemyVisualModelStreamingEnabled(enabled: boolean): void {
  enemyVisualModelStreamingEnabled = enabled;
}

// Metal can defer specialization until the first draw with blending on
// the actual world target. Submit a tiny transparent copy during the hidden
// boot frame. Only the material is private. Keep the texture, vertex layout
// and skin identical to the live draw and leave the depth buffer untouched.
function primeFade(scene: Scene, mesh: Mesh, material: MeshStandardMaterial): () => void {
  const copy = mesh.clone(false);
  const fade = material.clone();
  fade.onBeforeCompile = material.onBeforeCompile;
  fade.customProgramCacheKey = material.customProgramCacheKey;
  fade.opacity = 0;
  fade.depthWrite = false;
  copy.material = fade;
  copy.name = "Raider fade warmup";
  copy.visible = true;
  copy.frustumCulled = copy.castShadow = false;
  copy.scale.setScalar(.0001);
  if (copy instanceof SkinnedMesh) {
    copy.bindMode = DetachedBindMode;
    copy.boundingSphere = new Sphere();
  }
  const release = () => {
    if (!copy.parent) return;
    copy.removeFromParent();
    fade.dispose();
  };
  copy.onAfterRender = (renderer, world, camera, geometry) => {
    const target = renderer.getRenderTarget();
    try {
      // Automatic quality can switch from MSAA to the single-sample
      // resolve buffer during countdown. Metal uses separate pipelines for
      // those two targets, even though WebGL reports the same linked shader.
      if (target && target.samples > 0 && !renderer.extensions.has("WEBGL_multisampled_render_to_texture")) {
        const samples = target.samples;
        try {
          target.samples = 0;
          renderer.setRenderTarget(target);
          // Match Three's back and front passes for the double-sided rifle.
          if (fade.side === DoubleSide && !fade.forceSinglePass) {
            fade.side = BackSide;
            fade.needsUpdate = true;
            renderer.renderBufferDirect(camera, world, geometry, fade, copy, null);
            fade.side = FrontSide;
            fade.needsUpdate = true;
          }
          renderer.renderBufferDirect(camera, world, geometry, fade, copy, null);
        } finally {
          target.samples = samples;
          renderer.setRenderTarget(target);
        }
      }
    } finally {
      release();
    }
  };
  scene.add(copy);
  return release;
}

// Three submits the programs synchronously, then waits for linking. Use one
// clone for the fade variants while its squadmates compile the opaque ones.
// Restore the materials before the first draw, even if submission fails.
export function withRaiderFadeWarmup(scene: Scene, compile: () => Promise<void>): Promise<void> {
  const changed = new Set<MeshStandardMaterial>();
  const parts: { mesh: Mesh; material: MeshStandardMaterial }[] = [];
  try {
    for (const name of ["Raider_High", "Raider_Low", "Raider_Rifle"]) {
      const mesh = scene.getObjectByName(name);
      if (!(mesh instanceof Mesh)) continue;
      for (const material of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
        if (!(material instanceof MeshStandardMaterial) || material.transparent) continue;
        parts.push({ mesh, material });
        changed.add(material);
        material.transparent = true;
      }
    }
    const pending = compile();
    const releases = parts.map(({ mesh, material }) => primeFade(scene, mesh, material));
    return pending.catch(error => {
      for (const release of releases) release();
      throw error;
    });
  } finally {
    for (const material of changed) {
      material.transparent = false;
      material.needsUpdate = true;
    }
  }
}

function loadEnemyModelTemplate(sharedGltfLoader: GLTFLoader): Promise<EnemyModelTemplate> {
  if (enemyModelTemplate) return enemyModelTemplate;

  const promise = loadSceneModel(sharedGltfLoader, RAIDER_MODEL_URL)
    .then((gltf) => {
      gltf.scene.updateMatrixWorld(true);

      if (!gltf.scene.getObjectByName("MuzzleSocket") || gltf.animations.length !== 10) {
        throw new Error("Raider candidate is missing its rig, socket or animation set");
      }
      // The asset ships pre-optimized (LOD and texture sizing happen offline in
      // assets/source/enemy-raider/build.py); runtime decimation is forbidden
      // here: three's SimplifyModifier tears UV seams open and shreds the silhouette.
      const triangleCount = (name: string): number => {
        const mesh = gltf.scene.getObjectByName(name) as Mesh | undefined;
        if (!mesh?.isMesh) throw new Error(`Raider candidate missing ${name}`);
        return (mesh.geometry.index?.count ?? mesh.geometry.getAttribute("position").count) / 3;
      };
      const rifleTris = triangleCount("Raider_Rifle");
      for (const [name, budget] of [["Raider_Low", MODEL_MAX_TRIS_WARN], ["Raider_High", 28_000]] as const) {
        const tris = triangleCount(name) + rifleTris;
        if (tris > budget) throw new Error(`Raider ${name} exceeds ${budget} triangles`);
      }
      // Preserve garment and leather detail at oblique viewing angles.
      // Three clamps this to the device's supported anisotropy at upload.
      gltf.scene.traverse((child) => {
        if (child instanceof SkinnedMesh) supportSamples(child);
        if (!(child instanceof Mesh)) return;
        // Keep the same atlas and shader at distance. Reduce the fine weave's
        // specular breakup as it approaches subpixel scale on the far mesh.
        if (child.name === "Raider_Low" && child.material instanceof MeshStandardMaterial) {
          child.material = child.material.clone();
          child.material.normalScale.multiplyScalar(.68);
        }
        for (const material of Array.isArray(child.material) ? child.material : [child.material]) {
          if (!(material instanceof MeshStandardMaterial)) continue;
          if ((child.name === "Raider_High" || child.name === "Raider_Low") && material.roughnessMap) {
            // The garment bake packs local occlusion into the existing ORM
            // red channel. Only attenuate indirect light in recessed areas.
            material.aoMap = material.roughnessMap;
            material.aoMapIntensity = .82;
          }
          for (const texture of [material.map, material.normalMap, material.roughnessMap, material.metalnessMap]) {
            if (texture) texture.anisotropy = 4;
          }
        }
      });
      return { template: gltf.scene, animations: gltf.animations };
    })
    .catch((error) => {
      // Allow retry if the first load fails.
      enemyModelTemplate = null;
      throw error;
    });

  enemyModelTemplate = promise;
  return promise;
}

function createMuzzleFlashTexture(): CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext("2d")!;
  const g = ctx.createRadialGradient(64, 64, 8, 64, 64, 64);
  g.addColorStop(0,    "rgba(255,250,214,1)");
  g.addColorStop(0.22, "rgba(255,214,132,0.98)");
  g.addColorStop(0.65, "rgba(255,134,50,0.44)");
  g.addColorStop(1,    "rgba(255,80,10,0)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 128);
  const tex = new CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

export class EnemyVisual {
  ownsRenderedObject(object: Object3D): boolean {
    for (let current: Object3D | null = object; current; current = current.parent) {
      if (current === this.root) return true;
    }
    return false;
  }

  private readonly root: Group;
  private readonly bodyMesh: Mesh;
  private readonly headMesh: Mesh;
  private readonly bodyMat: MeshStandardMaterial;
  private readonly headMat: MeshStandardMaterial;
  private modelRoot: Group | null = null;
  private animation: RaiderAnimation | null = null;
  private uniform: SquadUniform | null = null;
  private squadRifle: SquadRifle | null = null;
  private squad: SquadId = "raiders";
  private readonly fallbackMotion = new RaiderMotion();
  private footstep = false;
  private disposed = false;
  readonly nameSprite: EnemyNameplate;
  private waist: Object3D;
  private renderVisible = true;
  private nearOpacity = 1;
  private readonly muzzleAnchor: Group;

  // Death fall
  private fadingOut = false;
  private deathElapsedS = 0;
  private deathYaw = 0;
  private deathBaseY = 0;
  private readonly deathFallAxis = new Vector3(1, 0, 0);

  // Hit reaction
  private readonly hitPulse = new Vector4(0, 0, 0, 0);
  private instanceMaterials: FlashableMaterial[] = [];
  private hitFlashTimerS = 0;
  /**
   * Set when a flash starts mid-frame. EnemyManager triggers the flash and
   * then ages it in the same update, before anything renders, so the first
   * aging step is skipped: the peak is always drawn once, at any frame rate.
   */
  private hitFlashFresh = false;
  private yaw = 0;
  /** Root-tilt flinch for the fallback capsule, which has no raider rig. */
  private readonly rootFlinch = new FlinchSpring();
  private readonly rootFlinchAxis = new Vector3(1, 0, 0);
  private rootFlinchTwist: 1 | -1 = 1;
  private nextFallbackTwist: 1 | -1 = 1;

  // Muzzle flash (sprite-only — no PointLight to avoid per-light reshading cost)
  private muzzleFlash: Sprite | null = null;
  private muzzleFlashMat: SpriteMaterial | null = null;
  private muzzleFlashTex: CanvasTexture | null = null;
  private muzzleTimerS = 0;
  private muzzleBaseScale = 1;
  private muzzleRandState = 0xdeadbeef;

  constructor(name: string, scene: Scene, sharedGltfLoader: GLTFLoader) {
    this.root = new Group();

    // Body — cylinder (foot at y=0, top at y=BODY_HEIGHT_M)
    const bodyGeo = new CylinderGeometry(BODY_RADIUS_M, BODY_RADIUS_M, BODY_HEIGHT_M, 8);
    this.bodyMat = new MeshStandardMaterial({
      color: BODY_COLOR,
      roughness: 0.85,
      metalness: 0.05,
    });
    this.bodyMesh = new Mesh(bodyGeo, this.bodyMat);
    this.waist = this.bodyMesh;
    this.bodyMesh.position.y = BODY_HEIGHT_M * 0.5; // center cylinder at half height
    this.root.add(this.bodyMesh);

    // Head — sphere
    const headGeo = new SphereGeometry(HEAD_RADIUS_M, 8, 6);
    this.headMat = new MeshStandardMaterial({
      color: HEAD_COLOR,
      roughness: 0.85,
      metalness: 0.05,
    });
    this.headMesh = new Mesh(headGeo, this.headMat);
    this.headMesh.position.y = HEAD_Y_OFFSET;
    this.root.add(this.headMesh);
    // The fallback capsule already owns its materials.
    this.trackFlash(this.bodyMat);
    this.trackFlash(this.headMat);

    this.nameSprite = new EnemyNameplate(name, this.headMesh, HEAD_RADIUS_M);
    this.root.add(this.nameSprite);

    this.muzzleAnchor = new Group();
    this.muzzleAnchor.position.set(FALLBACK_MUZZLE_X_OFFSET, FALLBACK_MUZZLE_Y_OFFSET, FALLBACK_MUZZLE_Z_OFFSET);
    this.root.add(this.muzzleAnchor);

    // Create muzzle flash regardless of model load state.
    this.muzzleFlashTex = createMuzzleFlashTexture();
    this.muzzleFlashMat = new SpriteMaterial({
      map: this.muzzleFlashTex,
      transparent: true,
      depthWrite: false,
      depthTest: false,
      blending: AdditiveBlending,
      opacity: 0,
    });
    this.muzzleFlash = new Sprite(this.muzzleFlashMat);
    this.muzzleFlash.visible = false;
    this.muzzleFlash.renderOrder = 100;
    this.muzzleFlash.position.set(0, 0, 0);
    this.muzzleFlash.scale.setScalar(0.15);
    this.muzzleAnchor.add(this.muzzleFlash);

    // Load enemy GLB once, then clone per enemy instance.
    // This avoids repeated glTF parse/texture setup work per spawn.
    if (enemyVisualModelStreamingEnabled) {
      loadEnemyModelTemplate(sharedGltfLoader).then((templateData) => {
        if (this.disposed) return;
        // Clone skeleton for independent transforms. The hit flash needs its
        // own pulse, so this instance gets material clones; the
        // template's shared materials are never modified. Textures and
        // programs remain shared.
        const modelInstance = cloneSkeleton(templateData.template);
        this.instanceMaterials = instanceEnemyMaterials(modelInstance);
        for (const material of this.instanceMaterials) this.trackFlash(material);
        const rifle = modelInstance.getObjectByName("Raider_Rifle");
        if (rifle instanceof Mesh && rifle.material instanceof MeshStandardMaterial) {
          this.squadRifle = new SquadRifle(rifle, modelInstance.getObjectByName("MuzzleSocket")!);
          this.instanceMaterials.push(this.squadRifle.material);
        }

        // Authored metre scale and foot origin; weapon length and animated bounds
        // must never recenter or resize the character away from its hitbox.
        this.modelRoot = new Group();
        if (this.nearOpacity < 1) this.setOpacity(this.nearOpacity);
        this.modelRoot.rotation.y = MODEL_FACING_FIXUP_YAW_RAD;
        this.modelRoot.add(modelInstance);
        this.animation = new RaiderAnimation(modelInstance, templateData.animations, this.nameSprite.actorName);
        this.uniform = new SquadUniform(modelInstance, this.nameSprite.actorName);
        this.setSquad(this.squad);
        this.fallbackMotion.reset();
        this.footstep = false;
        this.muzzleFlashMat!.depthTest = true;
        this.muzzleAnchor.position.set(0, 0, 0);
        modelInstance.getObjectByName("MuzzleSocket")!.add(this.muzzleAnchor);
        this.root.add(this.modelRoot);
        registerActorShadow(this.root, modelInstance);

        this.bodyMesh.visible = false;
        this.headMesh.visible = false;
        this.nameSprite.head = modelInstance.getObjectByName("Head") ?? this.headMesh;
        this.waist = modelInstance.getObjectByName("Pelvis") ?? this.bodyMesh;
        this.nameSprite.crownOffset = 0.25;
      }).catch((error: unknown) => {
        // Model load failed — fallback body/head remain visible.
        console.warn("[enemy-visual] model load failed", error);
      });
    }

    scene.add(this.root);
  }

  setSquad(id: SquadId): void {
    this.squad = id;
    this.uniform?.setSquad(id);
    this.squadRifle?.setSquad(id);
    this.animation?.setSquad(id);
  }

  update(x: number, y: number, z: number, yaw: number, isAlive: boolean,
    dt = 0, grounded = true, surfaces?: TraversalSurfaceResolver, viewerDistanceM?: number, pose?: RaiderPose): void {
    this.footstep = false;
    if (this.fadingOut) return;
    this.root.visible = isAlive && this.renderVisible;
    if (!isAlive) return;

    this.fadeNearCamera(viewerDistanceM ?? Infinity);
    this.yaw = yaw;
    this.root.position.set(x, y, z);
    this.root.rotation.set(0, yaw, 0);
    if (this.animation) {
      this.animation.update(this.root.position, yaw, dt, grounded, surfaces, viewerDistanceM, pose);
      this.uniform?.look(dt, !!pose?.engaged, pose?.aimYaw ?? 0);
      this.footstep = this.animation.stepped;
    } else {
      this.footstep = this.fallbackMotion.update(this.root.position, yaw, dt, grounded) && this.fallbackMotion.stepped;
      this.applyRootFlinch(dt);
    }
  }

  waistAtImpact(): Vector3 {
    return this.waist.getWorldPosition(new Vector3());
  }

  getHeadCenter(out: Vector3): Vector3 {
    const center = this.nameSprite.head.getWorldPosition(out);
    if (this.modelRoot) center.y += .095;
    return center;
  }

  consumeFootstep(): boolean {
    const landed = this.footstep;
    this.footstep = false;
    return landed;
  }

  /**
   * Flinch and flash for a non-lethal hit. The rig loads the struck region;
   * other models tilt the whole root about the feet.
   */
  triggerHitReaction(reaction: EnemyVisualHitReaction): void {
    if (this.fadingOut) return;
    this.beginHitFlash(reaction);
    const frame = this.resolveReactionFrame(reaction);
    if (!frame) return;
    if (this.animation) {
      const zone = reaction.headshot ? "head" : reaction.hitY === undefined ? "body"
        : resolveEnemyHitDamage(reaction.hitY, this.root.position.y).zone;
      this.animation.hit(frame.leanAxisX, frame.leanAxisZ, frame.twistSign, zone);
    } else {
      this.rootFlinchAxis.set(frame.leanAxisX, 0, frame.leanAxisZ).normalize();
      this.rootFlinchTwist = frame.twistSign;
      this.rootFlinch.kick();
    }
  }

  /** Remaining hit-flash strength in [0, 1] (tests and debug). */
  getHitFlashAmount(): number {
    return this.hitFlashTimerS / HIT_FLASH_DURATION_S;
  }

  reset(): void {
    this.animation?.reset(this.nameSprite.actorName);
    this.uniform?.fit(this.nameSprite.actorName);
    this.nearOpacity = 1;
    this.setOpacity(1);
    this.fallbackMotion.reset();
    this.footstep = false;
    this.fadingOut = false;
    this.deathElapsedS = 0;
    this.root.rotation.set(0, this.yaw, 0);
    this.rootFlinch.reset();
    this.hitFlashTimerS = 0;
    this.hitFlashFresh = false;
    this.hitPulse.w = this.getHitFlashAmount();
    this.root.visible = this.renderVisible;
    this.nameSprite.visible = false;

    this.bodyMat.opacity = 1;
    this.headMat.opacity = 1;

    this.muzzleTimerS = 0;
    this.muzzleBaseScale = 1;
    if (this.muzzleFlash) this.muzzleFlash.visible = false;
    if (this.muzzleFlashMat) this.muzzleFlashMat.opacity = 0;
  }

  setRenderVisible(visible: boolean): void {
    this.renderVisible = visible;
    this.root.visible = visible && !this.fadingOut && this.nearOpacity > 0;
  }

  /** Without a shot direction fall backward from the current facing. */
  startDeathFade(reaction: EnemyVisualHitReaction | null = null, world?: WorldColliders): void {
    if (this.fadingOut) return;
    this.fadingOut = true;
    this.footstep = false;
    this.deathElapsedS = 0;
    this.deathYaw = this.yaw;
    this.deathBaseY = this.root.position.y;
    this.root.visible = this.renderVisible;
    this.nameSprite.visible = false;
    // Kill any muzzle flash immediately
    if (this.muzzleFlash) this.muzzleFlash.visible = false;
    this.muzzleTimerS = 0;
    this.rootFlinch.reset();

    const frame = reaction ? this.resolveReactionFrame(reaction) : null;
    if (frame) {
      this.deathFallAxis.set(frame.leanAxisX, 0, frame.leanAxisZ).normalize();
    } else {
      // Backward = -forward = (sin yaw, 0, cos yaw); lean axis = up x backward.
      this.deathFallAxis.set(Math.cos(this.yaw), 0, -Math.sin(this.yaw));
    }
    const entrySide = reaction?.hitX === undefined || reaction.hitZ === undefined ? 0
      : (reaction.hitX - this.root.position.x) * Math.cos(this.yaw)
        - (reaction.hitZ - this.root.position.z) * Math.sin(this.yaw);
    this.animation?.die(this.deathFallAxis.x, this.deathFallAxis.z, reaction?.headshot ?? false, frame?.twistSign,
      reaction?.hitY === undefined ? 1.2 : reaction.hitY - this.root.position.y, world, entrySide, reaction?.oneTap);
    if (reaction) this.beginHitFlash(reaction);
    this.applyDeathPose();
  }

  /** Returns true when the death fall is complete and the body is hidden. */
  updateDeathFade(dt: number, eye?: Vector3): boolean {
    if (!this.fadingOut) return false;

    const previous = this.deathElapsedS;
    if (previous >= RAIDER_LIFETIME_S) return true;
    this.deathElapsedS += Math.max(0, Number.isFinite(dt) ? dt : 0);
    this.advanceHitFlash(dt);
    const visible = this.applyDeathPose(previous);
    if (visible && eye && this.deathElapsedS < FADE_START_S) {
      // A forward fall can carry the hood through the camera even with
      // stationary feet a metre away. Follow the animated head for close falls.
      const nearby = this.root.position.distanceToSquared(eye) < 10;
      if (nearby || this.nearOpacity < 1) {
        this.fadeNearCamera(nearby ? this.nameSprite.head.getWorldPosition(_head).distanceTo(eye) : Infinity);
      }
    }
    return !visible;
  }

  getMuzzlePosition(out: Vector3): Vector3 {
    return this.muzzleAnchor.getWorldPosition(out);
  }

  triggerShotFx(): void {
    this.animation?.shoot();
    if (!this.muzzleFlash || !this.muzzleFlashMat) return;

    this.muzzleTimerS = MUZZLE_FLASH_DURATION_S;
    this.muzzleFlash.visible = true;
    // Slightly larger sprite to compensate for removed PointLight bounce
    this.muzzleBaseScale = 1.1 + this.nextRand() * 0.4;
    this.muzzleFlash.scale.setScalar(0.15 * this.muzzleBaseScale);
    this.muzzleFlashMat.opacity = 1.0;
    this.muzzleFlashMat.rotation = (this.nextRand() - 0.5) * Math.PI * 0.7;
  }

  updateFx(dt: number): void {
    this.advanceHitFlash(dt);
    if (this.muzzleTimerS <= 0) {
      if (this.muzzleFlash) this.muzzleFlash.visible = false;
      return;
    }
    this.muzzleTimerS = Math.max(0, this.muzzleTimerS - dt);
    const lifeT = this.muzzleTimerS / MUZZLE_FLASH_DURATION_S;
    if (this.muzzleFlash) {
      this.muzzleFlash.visible = lifeT > 0;
      this.muzzleFlashMat!.opacity = lifeT * lifeT;
      this.muzzleFlash.scale.setScalar(0.15 * this.muzzleBaseScale * (1 + (1 - lifeT) * 0.26));
    }
  }

  dispose(scene: Scene): void {
    this.disposed = true;
    this.animation?.dispose();
    this.animation = null;
    this.uniform = null;
    scene.remove(this.root);
    if (this.modelRoot) {
      // The cloned model shares geometry/materials/textures with the module
      // template cache; disposing them here would force three to re-upload
      // everything on the next spawn. Detach before the recursive dispose.
      this.root.remove(this.modelRoot);
      this.modelRoot = null;
    }
    disposeObjectRoot(this.root);
    this.nameSprite.disposeTextures();
    if (this.muzzleFlashTex) {
      this.muzzleFlashTex.dispose();
      this.muzzleFlashTex = null;
    }
    if (this.muzzleFlashMat) {
      this.muzzleFlashMat.dispose();
      this.muzzleFlashMat = null;
    }
    // Per-instance clones only; their textures belong to the shared template.
    for (const material of this.instanceMaterials) material.dispose();
    this.instanceMaterials = [];
  }

  private trackFlash(material: FlashableMaterial): void {
    const previous = material.onBeforeCompile;
    const key = material.customProgramCacheKey();
    material.customProgramCacheKey = () => key + ":raider-hit-v1";
    material.onBeforeCompile = (shader, renderer) => {
      previous.call(material, shader, renderer);
      shader.uniforms.uHit = { value: this.hitPulse };
      shader.fragmentShader = "uniform vec4 uHit;\n" +
        shader.fragmentShader.replace("#include <opaque_fragment>", HIT_RESPONSE);
    };
  }

  private beginHitFlash(reaction: EnemyVisualHitReaction): void {
    this.hitFlashTimerS = HIT_FLASH_DURATION_S;
    this.hitFlashFresh = true;
    const p = this.root.position;
    this.hitPulse.set(reaction.hitX ?? p.x, reaction.hitY ?? p.y + (reaction.headshot ? 1.67 : 1.1),
      reaction.hitZ ?? p.z, 1);
  }

  private advanceHitFlash(dt: number): void {
    if (this.hitFlashTimerS <= 0) return;
    if (this.hitFlashFresh) {
      this.hitFlashFresh = false;
      return;
    }
    this.hitFlashTimerS = Math.max(0, this.hitFlashTimerS - Math.max(0, Number.isFinite(dt) ? dt : 0));
    this.hitPulse.w = this.getHitFlashAmount();
  }

  private resolveReactionFrame(reaction: EnemyVisualHitReaction) {
    const hasPoint = reaction.hitX !== undefined && reaction.hitZ !== undefined;
    const frame = resolveHitReactionFrame(
      this.yaw, reaction.dirX, reaction.dirZ, this.nextFallbackTwist,
      hasPoint ? reaction.hitX! - this.root.position.x : 0,
      hasPoint ? reaction.hitZ! - this.root.position.z : 0,
    );
    if (frame && frame.twistSign === this.nextFallbackTwist) {
      this.nextFallbackTwist = this.nextFallbackTwist === 1 ? -1 : 1;
    }
    return frame;
  }

  private applyRootFlinch(dt: number): void {
    this.rootFlinch.step(Math.min(Math.max(0, dt), 0.1));
    const flinch = this.rootFlinch.amount();
    if (flinch === 0) return;
    // Tilt about the feet (the root origin), then twist about vertical.
    _yawQuat.setFromAxisAngle(_up, this.yaw + flinch * FLINCH_YAW_RAD * this.rootFlinchTwist);
    _fallQuat.setFromAxisAngle(this.rootFlinchAxis, flinch * FLINCH_PITCH_RAD);
    this.root.quaternion.copy(_fallQuat).multiply(_yawQuat);
  }

  // The hood leans beyond the movement bounds. Fade before the near plane
  // exposes its interior. Continue updating the pose, feet and simulated hits.
  private fadeNearCamera(distance: number): void {
    if (distance >= .68 && this.nearOpacity === 1) return;
    const opacity = MathUtils.smoothstep(distance, .45, .68);
    if (opacity === 0) this.root.visible = false;
    if (opacity !== this.nearOpacity) {
      this.nearOpacity = opacity;
      this.setOpacity(opacity);
    }
  }

  private setOpacity(opacity: number): void {
    for (const material of this.modelRoot ? this.instanceMaterials : [this.bodyMat, this.headMat]) {
      material.opacity = opacity;
      if (material.transparent !== (opacity < 1)) {
        material.transparent = opacity < 1;
        material.needsUpdate = true;
      }
    }
  }

  private applyDeathPose(previous = 0): boolean {
    if (this.animation?.isFrozen()) {
      const visible = this.deathElapsedS < RAIDER_LIFETIME_S;
      this.root.visible = visible && this.renderVisible;
      // Once the weapon and limbs settle, only the final fade needs updates.
      if (visible && previous < FALL_SETTLED_S) {
        this.animation.updateFall(this.deathElapsedS);
        this.uniform?.followHood(this.deathElapsedS - previous);
      }
      if (visible && this.deathElapsedS > FADE_START_S) {
        const opacity = 1 - MathUtils.smoothstep(this.deathElapsedS, FADE_START_S, RAIDER_LIFETIME_S);
        this.setOpacity(opacity);
        this.animation.fadeContactShadows(opacity);
      }
      return visible;
    }
    const pose = resolveDeathPose(this.deathElapsedS);
    _fallAxis.copy(this.deathFallAxis);
    _yawQuat.setFromAxisAngle(_up, this.deathYaw);
    _fallQuat.setFromAxisAngle(_fallAxis, pose.fallRad);
    this.root.quaternion.copy(_fallQuat).multiply(_yawQuat);
    this.root.position.y = this.deathBaseY - pose.sinkM;
    this.root.visible = pose.visible && this.renderVisible;
    return pose.visible;
  }

  private nextRand(): number {
    this.muzzleRandState = (Math.imul(this.muzzleRandState, 1664525) + 1013904223) >>> 0;
    return this.muzzleRandState / 0x1_0000_0000;
  }
}
