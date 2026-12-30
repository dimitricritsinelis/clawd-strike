import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { parseAnchorsSpec, parseBlockoutSpec } from "../map/spec/parseMapSpec";
import type { RuntimeBlockoutSpec } from "../map/spec/types";
import { rayVsAabb } from "../sim/collision/rayVsAabb";
import { ENEMY_HALF_WIDTH_M } from "./EnemyController";
import { ENEMY_HEIGHT_M } from "./enemyDimensions";
import {
  buildTacticalGraph,
  findTacticalPath,
  findZoneForPoint,
} from "./TacticalGraph";

function makeElevatedGraphSpec(): RuntimeBlockoutSpec {
  return {
    mapId: "bazaar-map",
    formatVersion: "3.0",
    mapCenter: { x: 12, y: 8 },
    playable_boundary: { x: 0, y: 0, w: 24, h: 18 },
    defaults: {
      wall_height: 6,
      wall_thickness: 0.35,
      ceiling_height: 8,
      floor_height: 0,
    },
    wall_details: { style: "bazaar" },
    zones: [
      {
        id: "WEST_GROUND",
        type: "side_hall",
        rect: { x: 0, y: 0, w: 8, h: 8 },
        label: "Ground",
        notes: "",
        surfaceId: "SURFACE_GROUND",
        macroLane: "west",
      },
      {
        id: "WEST_RAMP",
        type: "connector",
        rect: { x: 8, y: 0, w: 8, h: 8 },
        label: "Ramp",
        notes: "",
        surfaceId: "SURFACE_RAMP",
        macroLane: "west",
      },
      {
        id: "WEST_TERRACE",
        type: "side_hall",
        rect: { x: 16, y: 0, w: 8, h: 8 },
        label: "Terrace",
        notes: "",
        surfaceId: "SURFACE_TERRACE",
        macroLane: "west",
      },
      {
        id: "MAIN_DISCONNECTED",
        type: "main_lane_segment",
        rect: { x: 8, y: 10, w: 8, h: 8 },
        label: "Disconnected",
        notes: "",
        surfaceId: "SURFACE_DISCONNECTED",
        macroLane: "main",
      },
    ],
    exterior_wall_patches: [],
    traversalSurfaces: [
      {
        id: "SURFACE_GROUND",
        zoneId: "WEST_GROUND",
        kind: "flat",
        rect: { x: 0, y: 0, w: 8, h: 8 },
        elevationM: 0,
      },
      {
        id: "SURFACE_RAMP",
        zoneId: "WEST_RAMP",
        kind: "ramp",
        rect: { x: 8, y: 0, w: 8, h: 8 },
        axis: "x",
        startElevationM: 0,
        endElevationM: 1.4,
      },
      {
        id: "SURFACE_TERRACE",
        zoneId: "WEST_TERRACE",
        kind: "flat",
        rect: { x: 16, y: 0, w: 8, h: 8 },
        elevationM: 1.4,
      },
      {
        id: "SURFACE_DISCONNECTED",
        zoneId: "MAIN_DISCONNECTED",
        kind: "flat",
        rect: { x: 8, y: 10, w: 8, h: 8 },
        elevationM: 0,
      },
    ],
    explicitConnectivity: [
      {
        fromZoneId: "WEST_GROUND",
        toZoneId: "WEST_RAMP",
        transitionSurfaceId: "SURFACE_RAMP",
        cost: 1,
      },
      {
        fromZoneId: "WEST_RAMP",
        toZoneId: "WEST_TERRACE",
        transitionSurfaceId: "SURFACE_RAMP",
        cost: 1.25,
      },
    ],
    constraints: {
      min_path_width_main_lane: 6,
      min_path_width_side_halls: 4.5,
    },
  };
}

test("builds elevated tactical nodes from authored surfaces and macro lanes", () => {
  const graph = buildTacticalGraph(makeElevatedGraphSpec(), null);
  assert.equal(graph.nodeById.get("zone:WEST_GROUND")?.y, 0);
  assert.ok(Math.abs((graph.nodeById.get("zone:WEST_RAMP")?.y ?? -1) - 0.7) < 1e-9);
  assert.equal(graph.nodeById.get("zone:WEST_TERRACE")?.y, 1.4);
  assert.equal(graph.nodeById.get("zone:WEST_TERRACE")?.lane, "west");
  assert.equal(findZoneForPoint(graph, 18, 3, 1.4)?.id, "WEST_TERRACE");
});

test("uses explicit weighted connectivity instead of inferred rectangle proximity", () => {
  const graph = buildTacticalGraph(makeElevatedGraphSpec(), null);
  assert.deepEqual(graph.zoneAdjacency.get("WEST_GROUND"), ["WEST_RAMP"]);
  assert.deepEqual(graph.zoneAdjacency.get("MAIN_DISCONNECTED"), []);

  const path = findTacticalPath(
    graph,
    graph.zoneCenterNodeIds.get("WEST_GROUND") ?? null,
    graph.zoneCenterNodeIds.get("WEST_TERRACE") ?? null,
  );
  assert.equal(path[0], "zone:WEST_GROUND");
  assert.equal(path.at(-1), "zone:WEST_TERRACE");
  assert.ok(path.some((nodeId) => graph.nodeById.get(nodeId)?.zoneId === "WEST_RAMP"));
});

test("places authored transition nodes on the declared transition surface", () => {
  const graph = buildTacticalGraph(makeElevatedGraphSpec(), null);

  const groundToRamp = graph.nodeById.get("edge:WEST_GROUND->WEST_RAMP");
  const rampFromGround = graph.nodeById.get("edge:WEST_RAMP->WEST_GROUND");
  assert.deepEqual(
    { x: groundToRamp?.x, y: groundToRamp?.y, z: groundToRamp?.z },
    { x: 8, y: 0, z: 4 },
  );
  assert.deepEqual(
    { x: rampFromGround?.x, y: rampFromGround?.y, z: rampFromGround?.z },
    { x: 8, y: 0, z: 4 },
  );

  const rampToTerrace = graph.nodeById.get("edge:WEST_RAMP->WEST_TERRACE");
  const terraceFromRamp = graph.nodeById.get("edge:WEST_TERRACE->WEST_RAMP");
  assert.deepEqual(
    { x: rampToTerrace?.x, y: rampToTerrace?.y, z: rampToTerrace?.z },
    { x: 16, y: 1.4, z: 4 },
  );
  assert.deepEqual(
    { x: terraceFromRamp?.x, y: terraceFromRamp?.y, z: terraceFromRamp?.z },
    { x: 16, y: 1.4, z: 4 },
  );
});

test("each Bazaar route clears the walls and solid cover, including the offset Garden Circuit gates", () => {
  const source = JSON.parse(readFileSync(new URL("../../../public/maps/bazaar-map/map_spec.json", import.meta.url), "utf8"));
  const anchors = parseAnchorsSpec(source);
  const graph = buildTacticalGraph(parseBlockoutSpec(source), anchors);
  type Point = [number, number, number];
  const snapshot = new URL("../map/world/mapColliders.snapshot.json", import.meta.url);
  const { colliders }: { colliders: { min: Point; max: Point; id: string }[] } = JSON.parse(readFileSync(snapshot, "utf8"));
  // Expand the installed collision boxes by a raider's body dimensions.
  // Test the full segment from the feet of each node to its neighbours.
  const obstacles = colliders.map(({ min, max, id }) => ({
    id,
    minX: min[0] - ENEMY_HALF_WIDTH_M, maxX: max[0] + ENEMY_HALF_WIDTH_M,
    minY: min[1] - ENEMY_HEIGHT_M, maxY: max[1],
    minZ: min[2] - ENEMY_HALF_WIDTH_M, maxZ: max[2] + ENEMY_HALF_WIDTH_M,
  }));
  for (const anchor of anchors.anchors.filter(a => a.id.startsWith("NAV_"))) {
    const key = anchor.id.slice(4);
    const target = graph.nodeById.get("anchor:" + key) ?? graph.nodeById.get("zone:" + key);
    assert.ok(target && target.tags.includes("garden-circuit"), anchor.id);
    assert.equal(target.zoneId, anchor.zone);
    assert.deepEqual([target.x, target.z], [anchor.pos.x, anchor.pos.y]);
    assert.equal(graph.nodeById.has("anchor:" + anchor.id), false, "approach replaces a waypoint");
  }
  const visited = new Set(["zone:SPAWN_A_COURTYARD"]);
  for (const id of visited) {
    const a = graph.nodeById.get(id)!;
    for (const other of a.adjacency) {
      const b = graph.nodeById.get(other)!;
      visited.add(other);
      assert.ok(b.adjacency.includes(id), `${id} missing return from ${other}`);
      if (other < id) continue;
      for (const box of obstacles) {
        const hit = rayVsAabb(a.x, a.y, a.z, b.x - a.x, b.y - a.y, b.z - a.z, 1, box);
        assert.equal(hit, Infinity, `${id} to ${other} hits ${box.id}`);
      }
    }
  }
  assert.equal(visited.size, graph.nodes.length, "every waypoint reachable from spawn A");
});

test("the souk uses the nearby arch by default and can reach the drying hall flank from outside", () => {
  const source = JSON.parse(readFileSync(new URL("../../../public/maps/bazaar-map/map_spec.json", import.meta.url), "utf8"));
  const graph = buildTacticalGraph(parseBlockoutSpec(source), parseAnchorsSpec(source));
  const direct = findTacticalPath(graph, "zone:COVERED_SOUK", "zone:INDIGO_YARD");
  assert.ok(direct.includes("edge:INDIGO_YARD->SOUK_ARCH"), "taking the long detour through Dyers Alley");
  const entrance = "edge:INDIGO_YARD->DRYING_HALL";
  const flank = findTacticalPath(graph, "zone:COVERED_SOUK", entrance, true);
  assert.equal(flank.at(-1), entrance);
  assert.ok(flank.includes("zone:DRYING_HALL"));
  assert.ok(flank.slice(0, -1).every(id => graph.nodeById.get(id)!.zoneId !== "INDIGO_YARD"));
});

test("sparse path search keeps sorted tie order, shorter discoveries and disconnected fallback", () => {
  const graph = buildTacticalGraph(makeElevatedGraphSpec(), null);
  const id = (index: number) => graph.nodes[index]!.id;
  // Node 2 is reached first, but node 1 wins their equal cost by original
  // node order. Its route to 3 improves on the expensive direct edge.
  graph.links = graph.nodes.map(() => []);
  graph.links[0] = [{ to: 2, cost: 1 }, { to: 3, cost: 8 }, { to: 1, cost: 1 }];
  graph.links[1] = graph.links[2] = [{ to: 3, cost: 2 }];
  assert.deepEqual(findTacticalPath(graph, id(0), id(3)), [id(0), id(1), id(3)]);
  assert.deepEqual(findTacticalPath(graph, id(0), id(4)), [id(0)]);
  assert.deepEqual(findTacticalPath(graph, id(0), "unknown"), [id(0)]);
  assert.deepEqual(findTacticalPath(graph, id(0), id(0)), [id(0)]);
  assert.deepEqual(findTacticalPath(graph, id(0), null), []);
});
