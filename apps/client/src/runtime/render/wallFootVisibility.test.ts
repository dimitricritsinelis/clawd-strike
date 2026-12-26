import assert from "node:assert/strict";
import test from "node:test";
import {
  BoxGeometry, BufferGeometry, DoubleSide, Float32BufferAttribute, FrontSide,
  Group, Mesh, MeshStandardMaterial, PerspectiveCamera, Scene,
} from "three";
import { buildNow } from "../map/world/sceneBuild";
import { Renderer } from "./Renderer";
import { buildWallFootVisibility } from "./wallFootVisibility";

const cached = { enabled: true, needsUpdate: false, autoUpdate: false };

function fixture() {
  const camera = new PerspectiveCamera(75, 16 / 9, 0.1, 100);
  camera.position.y = 1.5;
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new Float32BufferAttribute([-4, 0, 0, 4, 0, 0, 0, 6, 0], 3));
  const wall = new Mesh(geometry, new MeshStandardMaterial({ name: "bz10_textile_sand", side: DoubleSide }));
  const section = new Group();
  section.position.z = -3;
  section.add(wall);
  const root = new Group().add(section);
  const props = new Group();
  props.name = "r8-clutter";
  const item = (x: number, z: number, renderOnly = true) => {
    const object = new Group().add(new Mesh(new BoxGeometry(0.25, 0.25, 0.25)));
    object.position.set(x, 1.5, z);
    object.userData.renderOnly = renderOnly;
    props.add(object);
    return object;
  };
  const behind = item(0, -6);
  const prepare = () => {
    root.updateMatrixWorld(true);
    props.updateMatrixWorld(true);
    return buildNow(buildWallFootVisibility(root, props));
  };
  return { camera, wall, section, item, behind, prepare };
}

test("only a prop entirely behind one installed triangle can be hidden during a draw", () => {
  const { camera, item, behind, prepare } = fixture();
  const edge = item(5.93, -6);
  const opening = item(7, -6);
  const foreground = item(0, -2);
  const cover = item(0, -6, false);
  const disabled = item(1, -6);
  disabled.visible = false;
  const visibility = prepare()!;
  visibility.beforeDraw(camera, cached);
  assert.equal(behind.visible, false);
  for (const object of [edge, opening, foreground, cover]) assert.equal(object.visible, true);
  visibility.restore();
  assert.equal(behind.visible, true);
  assert.equal(disabled.visible, false);
  camera.position.z = -2.95;
  visibility.beforeDraw(camera, cached);
  assert.equal(behind.visible, true, "the near clip can cut away a wall");
  camera.position.z = -4;
  visibility.beforeDraw(camera, cached);
  assert.equal(behind.visible, true, "the eye has crossed the wall");
});

test("shadow refresh, disabled facades and cutouts keep all casters", () => {
  const { camera, wall, section, behind, prepare } = fixture();
  const visibility = prepare()!;
  visibility.beforeDraw(camera, { ...cached, needsUpdate: true });
  assert.equal(behind.visible, true);
  visibility.beforeDraw(camera, { ...cached, autoUpdate: true });
  assert.equal(behind.visible, true);
  section.visible = false;
  visibility.beforeDraw(camera, cached);
  assert.equal(behind.visible, true);
  section.visible = true;
  wall.layers.set(1);
  visibility.beforeDraw(camera, cached);
  assert.equal(behind.visible, true);
  wall.layers.set(0);
  wall.material.transparent = true;
  assert.equal(prepare(), null);
  wall.material.transparent = false;
  wall.material.alphaTest = 0.5;
  assert.equal(prepare(), null);
  wall.material.alphaTest = 0;
  wall.material.side = FrontSide;
  assert.equal(prepare(), null);
  wall.material.side = DoubleSide;
  wall.geometry.setDrawRange(0, 0);
  assert.equal(prepare(), null);
});

test("fixed storefront bounds reject offscreen strips only for the main draw", () => {
  const { camera, section, prepare } = fixture();
  section.name = "map-section-models";
  const strip = new Mesh(new BoxGeometry(0.2, 12, 0.2), new MeshStandardMaterial());
  strip.position.set(6, 1.5, 0);
  const disabled = strip.clone();
  disabled.visible = false;
  const dynamic = strip.clone();
  dynamic.frustumCulled = false;
  section.add(strip, disabled, dynamic);
  const visibility = prepare()!;
  visibility.beforeDraw(camera, cached);
  assert.equal(strip.visible, false);
  assert.equal(dynamic.visible, true);
  visibility.restore();
  assert.equal(strip.visible, true);
  assert.equal(disabled.visible, false);
  visibility.beforeDraw(camera, { ...cached, needsUpdate: true });
  assert.equal(strip.visible, true);
  camera.lookAt(6, 1.5, -3);
  visibility.beforeDraw(camera, cached);
  assert.equal(strip.visible, true);
  visibility.restore();
});

test("visibility is restored before drawing the rifle and after an interrupted world draw", () => {
  const { camera, behind, prepare } = fixture();
  const visibility = prepare();
  const world = new Scene(), rifle = new Scene();
  const subject = Object.create(Renderer.prototype) as Renderer;
  const draws: boolean[] = [];
  Object.assign(subject, {
    renderer: {
      info: { reset() {} }, shadowMap: cached, clearDepth() {},
      render() { draws.push(behind.visible); },
    },
  });
  subject.renderWithViewModel(world, camera, rifle, camera, true, visibility);
  assert.deepEqual(draws, [false, true]);
  Object.assign(subject, { worldPass: {}, composer: { render() { throw new Error("draw interrupted"); } } });
  assert.throws(() => subject.renderWithViewModel(world, camera, rifle, camera, true, visibility), /draw interrupted/);
  assert.equal(behind.visible, true);
});
