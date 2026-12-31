import assert from "node:assert/strict";
import test from "node:test";
import { getGameplayProfileIdentity } from "../../apps/shared/gameplayProfile.js";
import { createSharedChampion } from "../../apps/shared/highScore.js";
import { jsonResponse } from "../../server/http.js";
import { PublicBoards } from "./publicBoards.js";

const url = "https://game.test/api/high-score";
const desktop = getGameplayProfileIdentity("desktop-human");
const mobile = getGameplayProfileIdentity("mobile-human");
const first = createSharedChampion({
  identity: desktop, controlMode: "human", holderName: "Rook", score: 240, updatedAt: new Date(0),
});
const readDesktop = new Request(url + "?" + new URLSearchParams(desktop));
const readMobile = new Request(url + "?" + new URLSearchParams(mobile));

test("the public board caches only a parsed champion, per profile, for 15 seconds", async t => {
  const boards = new PublicBoards();
  let time = 1;
  t.mock.method(Date, "now", () => time);
  let loads = 0;
  const load = async () => {
    loads++;
    return jsonResponse({ champion: { ...first, debug: "ignored" }, token: "ignored" });
  };
  assert.equal((await boards.read(new Request(url + "?profileId=bogus"), load)).status, 400);
  assert.equal(loads, 0);
  await boards.read(readDesktop, load);
  time += 14_999;
  const cached = await boards.read(new Request(readDesktop.url + "&utm_source=test"), load);
  assert.deepEqual(await cached.json(), { champion: first });
  assert.equal(cached.headers.get("cache-control"), "no-store");
  assert.equal(loads, 1);
  const empty = async () => jsonResponse({ champion: null });
  assert.deepEqual(await (await boards.read(readMobile, empty)).json(), { champion: null });
  assert.deepEqual(await (await boards.read(new Request(url), empty)).json(), { champion: null });
  time++;
  await boards.read(readDesktop, load);
  assert.equal(loads, 2);
});

test("new records invalidate only their own board, including reads that race the update", async () => {
  const boards = new PublicBoards();
  const winner = () => jsonResponse({ champion: first, accepted: true, updated: true, reason: null });
  const empty = async () => jsonResponse({ champion: null });
  await boards.read(readMobile, empty);
  await boards.read(readDesktop, async () => {
    await boards.invalidateWinner(winner());
    return empty();
  });
  const current = async () => jsonResponse({ champion: first });
  assert.deepEqual(await (await boards.read(readDesktop, current)).json(), { champion: first });
  await boards.invalidateWinner(new Response("invalid"));
  await boards.invalidateWinner(jsonResponse({ champion: first, accepted: true, updated: false, reason: null }));
  assert.deepEqual(await (await boards.read(readDesktop, empty)).json(), { champion: first });
  await boards.invalidateWinner(winner());
  assert.deepEqual(await (await boards.read(readDesktop, empty)).json(), { champion: null });
  assert.deepEqual(await (await boards.read(readMobile, current)).json(), { champion: null });
});

test("failed, private, malformed or mismatched reads cannot populate the cache", async () => {
  const boards = new PublicBoards();
  let loads = 0;
  for (const response of [
    new Response("", { status: 503 }), new Response("invalid"), jsonResponse({ champion: { holderName: null } }),
    jsonResponse({ champion: null }, { headers: { "set-cookie": "test=1" } }),
    jsonResponse({ champion: null }, { headers: { "cache-control": "private" } }),
    jsonResponse({ champion: first }), jsonResponse({ champion: first }),
  ]) {
    assert.equal(await boards.read(readMobile, async () => { loads++; return response; }), response);
  }
  assert.equal(loads, 7);
  await boards.read(readMobile, async () => jsonResponse({ champion: null }));
  for (const header of ["authorization", "cookie", "x-shared-champion-admin-token"]) {
    const request = new Request(readMobile, { headers: { [header]: "private" } });
    assert.equal((await boards.read(request, async () => new Response(null, { status: 401 }))).status, 401);
  }
});
