import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { WEAPONS } from "../combat/CombatKit";
import { squadClips } from "./squadClips";
import { squadTake, type SquadCue, type SquadVoice } from "./squadTakes";
import { reloadAudioSchedule } from "./WeaponAudio";

for (const squad of ["british", "brazilian"] as const) {
  test(squad + " covers the Raider cue set with aligned cuts and alternating takes", () => {
    const audio = readFileSync(new URL(`../../../public/assets/audio/squad/${squad}.mp3`, import.meta.url));
    const { clips, sha256 } = JSON.parse(readFileSync(new URL(
      `../../../../../assets/source/audio/${squad}-calls.provenance.json`, import.meta.url,
    ), "utf8"));
    assert.equal(createHash("sha256").update(audio).digest("hex"), sha256);
    const expected = new Map<string, number>();
    for (const actor of ["A", "G"] as const) {
      for (const [cue, variants] of Object.entries(squadClips[actor])) expected.set(actor + cue, variants.length);
    }
    const seen = new Map<string, number>();
    let cursor = 0;
    for (const { actor, cue, offsetMs, durationMs } of clips as Array<{
      actor: SquadVoice; cue: SquadCue; offsetMs: number; durationMs: number;
    }>) {
      const source = actor === "A" ? "enemy_wolf" : "enemy_ghost";
      const key = actor + cue;
      const index = seen.get(key) ?? 0;
      const take = squadTake(cue, source, index - 1, squad);
      assert.deepEqual(take, { variant: index, offset: offsetMs / 1000, duration: durationMs / 1000 });
      if (cue === "contact" && index === 1) assert.equal(squadTake("eyesOn", source, undefined, squad)?.offset, take.offset);
      assert.equal(offsetMs, cursor);
      assert.ok(durationMs > 300 && durationMs < 2200);
      cursor += durationMs;
      seen.set(key, index + 1);
    }
    assert.deepEqual(seen, expected);
  });
}

test("reload sound follows magazine, bolt and return marks at normal and buffed speeds", () => {
  for (const weapon of ["ak47", "m4", "smg"] as const) {
    const marks = WEAPONS[weapon].reload;
    for (const speed of [1, 1.35]) for (const empty of [false, true]) {
      const schedule = reloadAudioSchedule(weapon, empty, marks.end / speed);
      for (const mark of ["release", "hook", "latch", "handOnHandguard", "readyEmpty"] as const) {
        const at = schedule.find(event => event.mark === mark)?.atS;
        if (mark === "readyEmpty" && !(empty && weapon === "m4")) assert.equal(at, undefined);
        else assert.ok(at !== undefined && Math.abs(at - marks[mark] / speed) < .0001, weapon + " " + mark);
      }
      assert.ok(schedule.every(({ atS }) => atS >= 0 && atS < marks.end / speed));
    }
  }
});

test("the shipped kit recordings have 20 separate reports and 15 clean mechanical contacts", () => {
  const wav = readFileSync(new URL("../../../public/assets/audio/weapons/kits.wav", import.meta.url));
  const record = JSON.parse(readFileSync(new URL("../../../../../assets/source/audio/kits.provenance.json", import.meta.url), "utf8"));
  assert.equal(createHash("sha256").update(wav).digest("hex"), record.sha256);
  const rate = wav.readUInt32LE(24);
  assert.equal(rate, 32000);
  const samples = new Int16Array(wav.buffer, wav.byteOffset + 44, (wav.length - 44) / 2);
  const frames = rate * .12;
  assert.equal(samples.length, 35 * frames);
  const takes = [];
  for (let i = 0; i < 35; i++) {
    const clip = samples.subarray(i * frames, (i + 1) * frames);
    assert.ok(clip.subarray(0, rate * .006).some(x => Math.abs(x) > 2000), "late onset on cut " + i);
    assert.ok(clip.every(x => Math.abs(x) <= 29200));
    assert.equal(clip.at(-1), 0);
    const energy = clip.reduce((s, x) => s + x * x, 0);
    for (const previous of takes) {
      const dot = clip.reduce((s, x, j) => s + x * previous.clip[j]!, 0);
      assert.ok(Math.abs(dot) < .85 * Math.sqrt(energy * previous.energy), "repeated take " + i);
    }
    takes.push({ clip, energy });
  }
});
