import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { squadClips } from "./squadClips";
import { squadTake, squadVoice, type SquadCue } from "./squadTakes";

test("the installed two-voice recording matches every cut and all 24 approved lines", () => {
  const audio = readFileSync(new URL("../../../public/assets/audio/squad/calls.mp3", import.meta.url));
  const provenance = JSON.parse(readFileSync(new URL(
    "../../../../../assets/source/audio/squad-calls.provenance.json", import.meta.url,
  ), "utf8"));
  assert.equal(createHash("sha256").update(audio).digest("hex"), provenance.sha256);
  const expected = new Set([..."abcd"].flatMap(set => [1, 2, 3, 4, 5, 6].map(line => set + line)));
  let cursor = 0;
  for (const { id, actor, cue, offsetMs, durationMs } of provenance.clips) {
    if (id) assert.ok(expected.delete(id), id);
    const source = actor === "A" ? "enemy_wolf" : "enemy_ghost";
    assert.equal(squadVoice(source), actor);
    const first = squadTake(cue as SquadCue, source)!;
    const next = squadTake(cue as SquadCue, source, first.variant)!;
    assert.ok([first, next].some(t => Math.round(t.offset * 1000) === offsetMs && Math.round(t.duration * 1000) === durationMs));
    assert.equal(offsetMs, cursor);
    cursor += durationMs;
  }
  assert.equal(expected.size, 0);
  assert.equal(provenance.clips.length, Object.values(squadClips).flatMap(bank => Object.values(bank).flat()).length);
});

test("a raider keeps its voice and alternates contact takes", () => {
  for (const source of ["enemy_wolf", "enemy_ghost"]) {
    const first = squadTake("contact", source)!;
    const second = squadTake("contact", source, first.variant)!;
    assert.notEqual(first.offset, second.offset);
    assert.equal(squadTake("eyesOn", source)?.offset, second.offset);
    assert.equal(squadTake("contact", source, second.variant)?.offset, first.offset);
  }
  assert.equal(squadTake("always", "enemy_wolf"), null);
  assert.equal(squadTake("stillWithMe", "enemy_ghost"), null);
});
