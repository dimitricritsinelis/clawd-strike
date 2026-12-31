import assert from "node:assert/strict";
import test from "node:test";
import { PerspectiveCamera, Vector3 } from "three";
import { agentScreen, screenCell } from "./sight";

test("screen cells cover the current view at stable coarse resolution without angle or depth", () => {
  const camera = new PerspectiveCamera(75, 16 / 9, .1, 100);
  const screen = agentScreen(camera);
  assert.deepEqual(screen, { width: 113, height: 63, verticalFovDeg: 75 });
  const cell = (x: number, y: number, z = 0) => screenCell(screen, { x, y, z }, camera.aspect);
  assert.deepEqual(cell(0, 0), { x: 56, y: 31 });
  assert.deepEqual(cell(-1, 1), { x: 0, y: 0 });
  assert.deepEqual(cell(1, -1), { x: 112, y: 62 });
  for (const v of [-.008, 0, .008]) assert.deepEqual(cell(v, v, v), cell(0, 0));
  for (const v of [-1.01, 1.01, NaN, Infinity]) {
    assert.equal(cell(v, 0), null);
    assert.equal(cell(0, v), null);
    assert.equal(cell(0, 0, v), null);
  }
  const projected = new Vector3(1, 1, -8).project(camera);
  const point = screenCell(screen, projected, camera.aspect)!;
  assert.ok(point.x > 56 && point.y < 31);
  camera.aspect = 4 / 3;
  assert.equal(agentScreen(camera).width, 85);
  camera.aspect = 20;
  assert.equal(agentScreen(camera).width, 255, "a wider window cannot increase resolution indefinitely");
});

test("one pixel of window chrome cannot move targets or change the central sight grid", () => {
  const view = (height: number) => {
    const camera = new PerspectiveCamera(75, 1280 / height, .1, 100);
    const screen = agentScreen(camera);
    const points = Array.from({ length: 181 }, (_, i) => new Vector3((i - 90) / 10, -1, -9));
    return { screen, cells: points.map(point => screenCell(screen, point.project(camera), camera.aspect)) };
  };
  assert.deepEqual(view(721), view(720));
  assert.deepEqual(view(719), view(720));
});

test("the left and right frustum edges agree when the grid exactly spans the view", () => {
  const camera = new PerspectiveCamera(75, 1, .1, 100);
  const edge = (x: number) => screenCell(agentScreen(camera), { x, y: 0, z: 0 }, camera.aspect);
  assert.deepEqual(edge(-1), { x: 0, y: 31 });
  assert.deepEqual(edge(1), { x: 62, y: 31 });
  camera.aspect = 5;
  assert.equal(edge(-1), null);
  assert.equal(edge(1), null);
});
