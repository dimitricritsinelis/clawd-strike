import {
  Color,
  DataTexture,
  DynamicDrawUsage,
  FrontSide,
  InstancedBufferAttribute,
  InstancedMesh,
  LinearFilter,
  LinearMipmapLinearFilter,
  Matrix4,
  MeshStandardMaterial,
  NoColorSpace,
  PlaneGeometry,
  RGBAFormat,
  SRGBColorSpace,
  UnsignedByteType,
  Vector2,
  Vector3,
  type Object3D,
  type Scene,
  type WebGLProgramParametersWithUniforms,
} from "three";
import { DeterministicRng, deriveSubSeed } from "../utils/Rng";
import {
  BulletDecalSurfaces,
  createDecalSurfaceHit,
  type DecalSurfaceClass,
} from "./BulletDecalSurfaces";
import {
  BULLET_HOLE_ATLAS_ROWS,
  BULLET_HOLE_ATLAS_VARIANTS,
  BULLET_HOLE_MAX_DEPTH_UV,
  bulletHoleAtlasRow,
  generateBulletHoleAtlas,
  type BulletHoleAtlas,
} from "./bulletHoleAtlas";
import { ImpactParticle, type ImpactSurface } from "./ImpactParticle";

export const MAX_DECALS = 384;
/**
 * Decal quad edge length, including the faint powder halo. The punched core is
 * ~1.8 cm and the spall crater ~6 cm across on masonry, so a hole still reads
 * as a few dark pixels plus a light crater at 8-10 m.
 */
export const DECAL_SIZE_BASE_M = 0.22;
export const DECAL_SIZE_VARIATION = 0.2;
/** Per-surface scale: spall craters are wide, sheet metal and cloth punch clean. */
export const DECAL_CLASS_SIZE_SCALE: Record<DecalSurfaceClass, number> = {
  masonry: 1,
  wood: 0.9,
  metal: 0.62,
  glass: 1.3,
  soft: 0.6,
};
/**
 * Radius (fraction of the half-size) that must sit on flush surface. Beyond it
 * the texture is only faint powder that may overhang an edge harmlessly.
 */
const SUPPORT_RING_FRACTION: Record<DecalSurfaceClass, number> = {
  masonry: 0.5,
  wood: 0.55,
  metal: 0.4,
  glass: 0.6,
  soft: 0.35,
};
const SUPPORT_SCALES = [1, 0.78, 0.6, 0.45] as const;
const SUPPORT_PROBES = 8;
const DECAL_OFFSET_M = 0.003;
/** Nearest distance a bullet can mark (keeps holes off the player's own face). */
const SURFACE_SEARCH_NEAR_M = 0.05;
/**
 * The gameplay collider is a box around the art; recessed shop fronts sit up
 * to ~2.3 m behind theirs. A visible surface within this distance behind the
 * collider face is still what the player saw get hit.
 */
export const SURFACE_BEHIND_COLLIDER_TOLERANCE_M = 2.5;
const BVH_PREBUILD_BUDGET_MS = 2;
const TAU = Math.PI * 2;

// Linear-space colour of freshly split timber (tint for wood holes).
const FRESH_WOOD_LINEAR = new Color().setRGB(0.8, 0.62, 0.4);

type Vec3Like = { x: number; y: number; z: number };

export type ColliderShotHit = {
  distance: number;
  point: Vec3Like;
  normal: Vec3Like;
};

export type BulletHoleManagerOptions = {
  /** Only interactive clients with the desktop preparation window use a worker. */
  backgroundBuild?: boolean;
  onAtlasTexture?: (texture: DataTexture) => void;
  /** Render roots of the static world (blockout, facades, props). */
  getSurfaceRoots?: () => readonly Object3D[];
  /** The visible contact and outward normal, reused after this call. */
  onImpact?: (surface: ImpactSurface, position: Vec3Like, normal: Vec3Like) => void;
  reducedMotion?: Pick<MediaQueryList, "matches">;
};

export type LastDecalInfo = {
  placement: "surface" | "collider" | "none";
  surface: DecalSurfaceClass | null;
  objectName: string | null;
  scale: number;
};

// Scratch objects — reused every spawn to avoid allocation
const _normal = new Vector3();
const _tangent = new Vector3();
const _bitangent = new Vector3();
const _position = new Vector3();
const _helper = new Vector3();
const _basis = new Matrix4();
const _tint = new Color();
const _hit = createDecalSurfaceHit();
const _foliage = createDecalSurfaceHit();
const _ground = createDecalSurfaceHit();
const DOWN = { x: 0, y: -1, z: 0 };

// Sample a nearby landing plane once per shot, only for tumbling fragments.
// A short ray also finds elevated paving and step treads without assuming y=0.
function debrisFloor(surfaces: BulletDecalSurfaces): number {
  if (_hit.normal.y > .96) return _hit.point.y;
  if (_hit.impact === "metal" || _hit.impact === "brass" || _hit.impact === "soft") return -Infinity;
  _helper.copy(_hit.point).addScaledVector(_hit.normal, .25);
  if (surfaces.raycast(_helper, DOWN, .005, 1.7, _ground, false)
    && _ground.normal.y > .96 && _ground.surface !== "water" && _ground.point.y <= _hit.point.y) {
    return _ground.point.y;
  }
  return -Infinity;
}

/** Decal edge length for a uniform sample u in [0, 1). */
export function resolveDecalSizeM(u: number): number {
  return DECAL_SIZE_BASE_M * (1 + (u - 0.5) * 2 * DECAL_SIZE_VARIATION);
}

/**
 * Linear tint multiplied into the neutral atlas colours so the exposed crater,
 * powder and fibres match the struck material.
 */
function resolveDecalTint(surface: DecalSurfaceClass, surfaceColor: Color, out: Color): Color {
  switch (surface) {
    case "masonry":
      // Freshly exposed plaster/stone is lighter than the weathered face.
      return out.setRGB(
        surfaceColor.r + (1 - surfaceColor.r) * 0.3,
        surfaceColor.g + (1 - surfaceColor.g) * 0.3,
        surfaceColor.b + (1 - surfaceColor.b) * 0.3,
      );
    case "wood":
      return out.copy(surfaceColor).lerp(FRESH_WOOD_LINEAR, 0.45);
    case "soft":
      return out.copy(surfaceColor).multiplyScalar(0.92);
    case "metal":
    case "glass":
      return out.setRGB(1, 1, 1);
  }
}

function createAtlasTexture(width: number, height: number, data: Uint8Array, srgb: boolean): DataTexture {
  const texture = new DataTexture(data, width, height, RGBAFormat, UnsignedByteType);
  texture.colorSpace = srgb ? SRGBColorSpace : NoColorSpace;
  texture.generateMipmaps = width > 1;
  texture.minFilter = width > 1 ? LinearMipmapLinearFilter : LinearFilter;
  texture.magFilter = LinearFilter;
  texture.anisotropy = 8;
  texture.needsUpdate = true;
  return texture;
}

const VERTEX_PARS = /* glsl */ `
attribute vec2 decalCell;
varying vec2 vDecalCell;
varying vec3 vDecalViewTangent;
varying vec3 vDecalTangent;
varying vec3 vDecalBitangent;
`;

const VERTEX_MAIN = /* glsl */ `
vDecalCell = decalCell;
mat3 decalBasis = mat3( modelMatrix ) * mat3( instanceMatrix );
vec3 decalT = normalize( decalBasis[ 0 ] );
vec3 decalB = normalize( decalBasis[ 1 ] );
vec3 decalN = normalize( decalBasis[ 2 ] );
vec3 decalToEye = cameraPosition - ( modelMatrix * instanceMatrix * vec4( transformed, 1.0 ) ).xyz;
vDecalViewTangent = vec3( dot( decalToEye, decalT ), dot( decalToEye, decalB ), dot( decalToEye, decalN ) );
vDecalTangent = normalize( mat3( viewMatrix ) * decalT );
vDecalBitangent = normalize( mat3( viewMatrix ) * decalB );
`;

const FRAGMENT_PARS = /* glsl */ `
uniform vec2 decalGrid;
uniform float decalDepth;
varying vec2 vDecalCell;
varying vec3 vDecalViewTangent;
varying vec3 vDecalTangent;
varying vec3 vDecalBitangent;
`;

// Parallax occlusion mapping inside the decal's atlas cell: the crater walls
// occlude its floor at grazing angles, so the hole has real depth.
const FRAGMENT_PARALLAX = /* glsl */ `
vec2 dx = dFdx( vMapUv );
vec2 dy = dFdy( vMapUv );
// Screen footprint, independent of resolution. Below ~24 pixels across
// the quad, gradually trade subpixel parallax for a legible chipped edge.
float footprint = max( length(dx), length(dy) );
float farMark = smoothstep(.035, .105, footprint);
float detail = 1. - .30 * farMark;
vec2 decalGradX = dx * detail / decalGrid;
vec2 decalGradY = dy * detail / decalGrid;
vec2 decalLocalUv = .5 + (vMapUv - .5) * detail;
if (farMark < 1.) {
  vec3 viewTs = normalize( vDecalViewTangent );
  const int DECAL_STEPS = 14;
  float layer = 1.0 / float( DECAL_STEPS );
  vec2 shift = viewTs.xy / max( viewTs.z, 0.3 ) * decalDepth * layer * (1. - farMark);
  float layerDepth = 0.0;
  float surfaceDepth = 1.0 - textureGrad( normalMap, ( clamp( decalLocalUv, 0.0, 1.0 ) + vDecalCell ) / decalGrid, decalGradX, decalGradY ).a;
  vec2 prevUv = decalLocalUv;
  float prevGap = surfaceDepth;
  for ( int i = 0; i < DECAL_STEPS; i ++ ) {
    if ( layerDepth >= surfaceDepth ) break;
    prevUv = decalLocalUv;
    prevGap = surfaceDepth - layerDepth;
    decalLocalUv -= shift;
    layerDepth += layer;
    surfaceDepth = 1.0 - textureGrad( normalMap, ( clamp( decalLocalUv, 0.0, 1.0 ) + vDecalCell ) / decalGrid, decalGradX, decalGradY ).a;
  }
  float overshoot = max( layerDepth - surfaceDepth, 0.0 );
  decalLocalUv = mix( decalLocalUv, prevUv, overshoot / max( overshoot + prevGap, 1e-4 ) );
}
vec2 decalUv = ( clamp( decalLocalUv, 0.004, 0.996 ) + vDecalCell ) / decalGrid;
vec4 mark = textureGrad( map, decalUv, decalGradX, decalGradY );
// Preserve the dark bore as mip filtering mixes it with the bright rim.
// Keep the effect inside the tested footprint even on very narrow props.
float radius = length(vMapUv - .5);
float bore = farMark * (1. - smoothstep(.055, .16, radius));
float lip = farMark * (1. - smoothstep(.015, .102, abs(radius - .16))) * mark.a;
mark.rgb += vec3(.32, .28, .22) * lip;
mark.rgb = mix(mark.rgb, vec3(.009, .007, .005), bore);
mark.a = max(mark.a * (1. + farMark * .44), bore);
mark.a = min(1., mark.a) * (1. - smoothstep(.37, .5, radius));
diffuseColor *= mark;
`;

function patchDecalShader(shader: WebGLProgramParametersWithUniforms): void {
  shader.uniforms.decalGrid = { value: new Vector2(BULLET_HOLE_ATLAS_VARIANTS, BULLET_HOLE_ATLAS_ROWS) };
  shader.uniforms.decalDepth = { value: BULLET_HOLE_MAX_DEPTH_UV };
  shader.vertexShader = shader.vertexShader
    .replace("#include <common>", `#include <common>\n${VERTEX_PARS}`)
    .replace("#include <project_vertex>", `#include <project_vertex>\n${VERTEX_MAIN}`);
  shader.fragmentShader = shader.fragmentShader
    .replace("#include <common>", `#include <common>\n${FRAGMENT_PARS}`)
    .replace(
      "#include <map_fragment>",
      FRAGMENT_PARALLAX,
    )
    .replace(
      "#include <roughnessmap_fragment>",
      "float roughnessFactor = roughness * textureGrad( roughnessMap, decalUv, decalGradX, decalGradY ).g;",
    )
    .replace(
      "#include <metalnessmap_fragment>",
      "float metalnessFactor = metalness * textureGrad( metalnessMap, decalUv, decalGradX, decalGradY ).b;",
    )
    .replace(
      "#include <normal_fragment_maps>",
      `vec3 mapN = textureGrad( normalMap, decalUv, decalGradX, decalGradY ).xyz * 2.0 - 1.0;
mapN.xy *= normalScale;
normal = normalize( mat3( vDecalTangent, vDecalBitangent, normal ) * mapN );`,
    );
}

export class BulletHoleManager {
  private readonly mesh: InstancedMesh<PlaneGeometry, MeshStandardMaterial>;
  private readonly cells: InstancedBufferAttribute;
  private readonly rng: DeterministicRng;
  private readonly impactParticle: ImpactParticle;
  private readonly atlasSeed: number;
  private surfaces: BulletDecalSurfaces | null = null;
  private atlasReady = false;
  private atlasWorker: Worker | null = null;
  private nextIndex = 0;
  private count = 0;
  private lastDecal: LastDecalInfo = { placement: "none", surface: null, objectName: null, scale: 0 };

  constructor(scene: Scene, seed: number, private readonly options: BulletHoleManagerOptions = {}) {
    this.rng = new DeterministicRng(deriveSubSeed(seed, "bullet-holes"));
    this.atlasSeed = deriveSubSeed(seed, "bullet-hole-atlas");

    // 1x1 placeholders so the program compiles once with every map define;
    // the generated atlas replaces them without a recompile.
    const blank = () => createAtlasTexture(1, 1, new Uint8Array([0, 0, 0, 0]), false);
    const material = new MeshStandardMaterial({
      map: blank(),
      normalMap: blank(),
      roughnessMap: blank(),
      metalnessMap: blank(),
      roughness: 1,
      metalness: 1,
      transparent: true,
      alphaTest: 0.01,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -4,
      polygonOffsetUnits: -4,
      side: FrontSide,
    });
    material.name = "bullet-hole-decal";
    material.onBeforeCompile = patchDecalShader;
    material.customProgramCacheKey = () => "bullet-hole-decal-v3";

    const geometry = new PlaneGeometry(1, 1);
    this.cells = new InstancedBufferAttribute(new Float32Array(MAX_DECALS * 2), 2);
    this.cells.setUsage(DynamicDrawUsage);
    geometry.setAttribute("decalCell", this.cells);

    this.mesh = new InstancedMesh(geometry, material, MAX_DECALS);
    this.mesh.name = "bullet-hole-decals";
    this.mesh.instanceMatrix.setUsage(DynamicDrawUsage);
    this.mesh.instanceColor = new InstancedBufferAttribute(new Float32Array(MAX_DECALS * 3).fill(1), 3);
    this.mesh.instanceColor.setUsage(DynamicDrawUsage);
    this.mesh.count = 0;
    this.mesh.frustumCulled = false;
    this.mesh.receiveShadow = true;
    this.mesh.renderOrder = 1;
    // Headless runtimes (node tests) never render; skip the atlas there.
    this.mesh.visible = false;
    scene.add(this.mesh);

    this.impactParticle = new ImpactParticle(scene, deriveSubSeed(seed, "impact-particles"));
    this.requestAtlas();
  }

  private requestAtlas(): void {
    if (typeof document === "undefined") return;
    if (typeof Worker !== "undefined") {
      try {
        const worker = new Worker(new URL("./bulletHoleAtlas.worker.ts", import.meta.url), { type: "module" });
        worker.onmessage = (event: MessageEvent<BulletHoleAtlas>) => {
          this.applyAtlas(event.data);
          worker.terminate();
          this.atlasWorker = null;
        };
        worker.onerror = () => {
          worker.terminate();
          this.atlasWorker = null;
          this.ensureAtlasSync();
        };
        worker.postMessage({ seed: this.atlasSeed });
        this.atlasWorker = worker;
        return;
      } catch {
        // Fall through to building on first use.
      }
    }
  }

  private ensureAtlasSync(): void {
    if (this.atlasReady || typeof document === "undefined") return;
    this.applyAtlas(generateBulletHoleAtlas(this.atlasSeed));
  }

  private applyAtlas(atlas: BulletHoleAtlas): void {
    if (this.atlasReady) return;
    const material = this.mesh.material;
    const surface = createAtlasTexture(atlas.width, atlas.height, atlas.surface, false);
    material.map?.dispose();
    material.normalMap?.dispose();
    material.roughnessMap?.dispose();
    material.metalnessMap?.dispose();
    const color = createAtlasTexture(atlas.width, atlas.height, atlas.albedo, true);
    const normal = createAtlasTexture(atlas.width, atlas.height, atlas.normalHeight, false);
    material.map = color;
    material.normalMap = normal;
    material.roughnessMap = surface;
    material.metalnessMap = surface;
    // Queue only the finished atlas, once per texture, while the rest of
    // the scene is still loading. Roughness and metalness share a sampler.
    this.options.onAtlasTexture?.(color);
    this.options.onAtlasTexture?.(normal);
    this.options.onAtlasTexture?.(surface);
    this.atlasReady = true;
    this.mesh.visible = true;
  }

  private resolveSurfaces(): BulletDecalSurfaces | null {
    if (!this.options.getSurfaceRoots) return null;
    const roots = this.options.getSurfaceRoots();
    if (roots.length === 0) {
      this.surfaces?.dispose();
      this.surfaces = null;
      return null;
    }
    const current = this.surfaces;
    if (current && current.roots.length === roots.length && current.roots.every((root, i) => root === roots[i])) {
      return current;
    }
    current?.dispose();
    this.surfaces = new BulletDecalSurfaces([...roots], this.options.backgroundBuild);
    return this.surfaces;
  }

  /**
   * World shot that did not hit an enemy. Marks the first visible surface
   * along the bullet's path, up to just behind the gameplay collider it
   * struck (or the weapon's range when it struck none).
   */
  spawnFromShot(
    origin: Vec3Like,
    direction: Vec3Like,
    colliderHit: ColliderShotHit | null,
    maxDistance: number,
  ): void {
    const surfaces = this.resolveSurfaces();
    this.lastDecal = { placement: "none", surface: null, objectName: null, scale: 0 };
    if (surfaces) {
      const far = colliderHit ? colliderHit.distance + SURFACE_BEHIND_COLLIDER_TOLERANCE_M : maxDistance;
      const struck = surfaces.raycast(origin, direction, SURFACE_SEARCH_NEAR_M, far, _hit);
      // Non-blocking leaves may shed fragments on the way to the solid
      // contact. They never move the tracer endpoint or detonate a round.
      const openDistance = Math.min(struck ? _hit.distance : far, colliderHit?.distance ?? far);
      if (!this.options.reducedMotion?.matches
        && surfaces.raycastFoliage(origin, direction, SURFACE_SEARCH_NEAR_M, openDistance, _foliage)) {
        this.impactParticle.emit(_foliage.point, _foliage.normal, "foliage", null, direction, -Infinity, _foliage.color);
      }
      if (struck) {
        if (_hit.surface === "water") {
          // The tolerance for recessed shop fronts must never create a
          // splash behind a gameplay blocker. Water leaves no permanent mark.
          if (colliderHit && _hit.distance > colliderHit.distance) this.impact(colliderHit.point, colliderHit.normal, "default");
          else this.impact(_hit.point, _hit.normal, "water", _hit.basin);
          return;
        }
        if (!_hit.moving) {
          const tint = resolveDecalTint(_hit.surface, _hit.color, _tint);
          if (_hit.impact === "brass") tint.setRGB(1, .66, .24);
          const scale = this.placeDecal(_hit.point, _hit.normal, _hit.surface, tint, _hit.tangent, surfaces, direction, _hit.impact);
          if (scale) this.lastDecal = { placement: "surface", surface: _hit.surface, objectName: _hit.objectName, scale };
        }
        this.impact(_hit.point, _hit.normal, _hit.impact, null, direction, surfaces);
        return;
      }
      // Invisible blocker (clip box with no art near it): no hole in thin air.
      if (colliderHit) this.impact(colliderHit.point, colliderHit.normal, "default");
      return;
    }
    if (colliderHit) this.spawn(colliderHit.point, colliderHit.normal);
  }

  /**
   * Decal directly on a known point/normal (no surface lookup) plus dust puff,
   * impact flash and chips. Pass `surface: "metal"` for an orange flash.
   */
  spawn(
    hitPoint: Vec3Like,
    hitNormal: Vec3Like,
    options?: { surface?: "default" | "metal" },
  ): void {
    _position.set(hitPoint.x, hitPoint.y, hitPoint.z);
    _normal.set(hitNormal.x, hitNormal.y, hitNormal.z).normalize();
    const surface: DecalSurfaceClass = options?.surface === "metal" ? "metal" : "masonry";
    const scale = this.placeDecal(_position, _normal, surface, _tint.setRGB(0.55, 0.47, 0.36), null, null);
    this.lastDecal = { placement: "collider", surface, objectName: null, scale };
    this.impact(hitPoint, hitNormal, options?.surface ?? "default");
  }

  private impact(
    point: Vec3Like, normal: Vec3Like, surface: ImpactSurface, basin: typeof _hit.basin = null,
    direction?: Vec3Like, surfaces?: BulletDecalSurfaces,
  ): void {
    if (!this.options.reducedMotion?.matches) {
      this.impactParticle.emit(point, normal, surface, basin, direction,
        surfaces ? debrisFloor(surfaces) : -Infinity, surfaces ? _hit.color : undefined);
    }
    this.options.onImpact?.(surface, point, normal);
  }

  private placeDecal(
    point: Vector3,
    normal: Vector3,
    surface: DecalSurfaceClass,
    tint: Color,
    grain: Vector3 | null,
    surfaces: BulletDecalSurfaces | null,
    direction?: Vec3Like,
    impact?: ImpactSurface,
  ): number {
    // Queued instances become visible when the worker returns. Building
    // the entire atlas a second time on the first shot would stall combat.
    if (!this.atlasReady && !this.atlasWorker) this.ensureAtlasSync();
    _normal.copy(normal);

    const incidence = direction ? Math.abs(_normal.dot(direction)) : 1;
    const glance = Math.max(0, 1 - incidence / .85);
    let stretch = 1;
    if (direction && glance > 0 && surface !== "glass" && surface !== "soft" && surface !== "wood") {
      // The groove lengthens along the incoming path, never into the wall.
      _tangent.copy(direction).projectOnPlane(_normal).normalize();
      stretch += glance * glance * 1.65;
    } else if (surface === "wood" && grain && grain.lengthSq() > 0.5) {
      // Splinters always follow the grain, even on a glancing hit.
      _tangent.copy(grain);
      const jitter = (this.rng.next() - 0.5) * 0.24 + (this.rng.next() < 0.5 ? 0 : Math.PI);
      rotateAboutNormal(_tangent, _normal, jitter);
    } else {
      _helper.set(0, 1, 0);
      if (Math.abs(_normal.y) > 0.9) _helper.set(1, 0, 0);
      _tangent.crossVectors(_helper, _normal).normalize();
      rotateAboutNormal(_tangent, _normal, this.rng.next() * TAU);
    }
    _bitangent.crossVectors(_normal, _tangent);

    let size = resolveDecalSizeM(this.rng.next()) * DECAL_CLASS_SIZE_SCALE[surface];
    let fit = 1;
    if (surfaces) {
      const ring = size * 0.5 * (impact === "ceramic" ? .68 : SUPPORT_RING_FRACTION[surface]);
      _helper.copy(_tangent).multiplyScalar(stretch);
      fit = 0;
      for (const scale of SUPPORT_SCALES) {
        if (surfaces.ringIsSupported(point, _normal, _helper, _bitangent, ring * scale, SUPPORT_PROBES)) {
          fit = scale;
          break;
        }
      }
      if (!fit) return 0;
      size *= fit;
    }

    _position.copy(point).addScaledVector(_normal, DECAL_OFFSET_M);
    _basis.makeBasis(_tangent, _bitangent, _normal).scale(_helper.set(size * stretch, size, size)).setPosition(_position);

    const index = this.nextIndex;
    this.mesh.setMatrixAt(index, _basis);
    this.mesh.setColorAt(index, tint);
    const artwork = impact === "plaster" || impact === "ceramic" ? impact : surface;
    this.cells.setXY(index, this.rng.int(0, BULLET_HOLE_ATLAS_VARIANTS), bulletHoleAtlasRow(artwork));
    this.mesh.instanceMatrix.needsUpdate = true;
    this.mesh.instanceColor!.needsUpdate = true;
    this.cells.needsUpdate = true;

    if (this.count < MAX_DECALS) {
      this.count++;
      this.mesh.count = this.count;
    }
    this.nextIndex = (this.nextIndex + 1) % MAX_DECALS;
    return fit;
  }

  /** Live impact particles (tests and debug). */
  getImpactParticles(): ImpactParticle {
    return this.impactParticle;
  }

  /** Where and on what the most recent world hit left its mark (debug/QA). */
  getLastDecalInfo(): Readonly<LastDecalInfo> {
    return this.lastDecal;
  }

  getDecalCount(): number {
    return this.count;
  }

  update(dt: number): void {
    this.impactParticle.update(dt);
    // Index the world and build its BVHs in small slices ahead of the first
    // shots so a burst never waits on them.
    const surfaces = this.resolveSurfaces();
    if (surfaces && surfaces.pendingBuildCount > 0) surfaces.prebuild(BVH_PREBUILD_BUDGET_MS);
  }

  clear(): void {
    this.count = 0;
    this.nextIndex = 0;
    this.mesh.count = 0;
    this.rng.reset();
    this.impactParticle.clear();
    this.lastDecal = { placement: "none", surface: null, objectName: null, scale: 0 };
  }

  dispose(scene: Scene): void {
    this.surfaces?.dispose();
    this.surfaces = null;
    this.atlasWorker?.terminate();
    this.atlasWorker = null;
    scene.remove(this.mesh);
    this.mesh.geometry.dispose();
    const material = this.mesh.material;
    material.map?.dispose();
    material.normalMap?.dispose();
    material.roughnessMap?.dispose();
    material.dispose();
    this.impactParticle.dispose(scene);
  }
}

function rotateAboutNormal(vector: Vector3, normal: Vector3, angle: number): void {
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  // Rodrigues for a vector perpendicular to the unit axis.
  _helper.crossVectors(normal, vector);
  vector.multiplyScalar(cos).addScaledVector(_helper, sin).normalize();
}
