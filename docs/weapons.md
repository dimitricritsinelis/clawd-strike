# Weapon gameplay and animation

The game uses separate modules for ammunition and reload state, firing cadence, first-person animation and visual motion. Wave ammunition comes from the gameplay profile. Use the public contract for player-facing values and update it with balance changes. [Weapon modules](../apps/client/src/runtime/weapons/) · [Gameplay tuning](../apps/client/src/runtime/tuning/gameplayTuning.ts) · [Hit zones](../apps/client/src/runtime/combat/enemyHitZone.ts) · [Public contract](../apps/client/public/skills.md)

## Reload behavior

Gameplay, the Blender clip and reload audio share one timeline. The base duration is 1.7 seconds for partial and empty magazines. Reload-speed buffs scale the whole timeline. The support hand and magazine follow one authored clip. [Reload marks](../apps/client/src/runtime/weapons/ak47ReloadMarks.ts) · [Ammunition state](../apps/client/src/runtime/weapons/Ak47Weapon.ts)

| Fresh fire input | Result at base speed |
|---|---|
| Before `release` (0.30 s) | With rounds left, cancel and fire from the old magazine. An empty magazine remembers the press. |
| From `release` until `latch` (1.10 s) | Remember the press and fire at the latch if the trigger is still held. |
| From `latch` to `end` (1.70 s) | The new ammunition has committed once. A fresh press skips the remaining animation and fires. |

Idle and Reload share an endpoint pose. When a reload stops, the viewmodel follows the clip backward before release and forward afterward. A new `reloadSerial` lets a restarted reload catch up without blending through the model. Reload audio schedules cues from the same marks. [Viewmodel](../apps/client/src/runtime/weapons/Ak47AnimatedViewModel.ts) · [Audio](../apps/client/src/runtime/audio/WeaponAudio.ts) · [Foley sources](../assets/source/audio/reload-foley.provenance.json)

## Blender source and export

To export the retained, finished scene, run from the repository root with Blender on PATH:

```sh
blender --background --python-exit-code 1 --python assets/source/ak47/build.py
```

The [exporter](../assets/source/ak47/build.py) checks the authored marks and glove finish, then installs `ak47.glb` and provenance under `apps/client/public/assets/models/weapons/ak47-next/`. Its `--blend` option selects the input scene. The output still goes to the runtime asset directory.

For a reload edit, bake the clip from the finished scene in a headless process, then run the exporter above. A scratch output path is useful for comparing the motion before installing it.

```sh
blender --background --python-exit-code 1 --python assets/source/ak47/viewmodel_v2.py -- --reload-only --out assets/source/ak47/ak47.blend
```

### Hands and clothing

The [two authored poses](../assets/source/ak47/grips/reload-fit.json) have independent wrist transforms and finger angles. The first pose presents the back of the glove upright. The second enters on a flatter diagonal and rolls inward. Check their projected wrist angles from the player camera. The old poses looked similar despite different joint values. The hand returns at 1.50 seconds, giving the fingers an extra 100 ms to curl and release without moving the ammunition update or extending the reload. Check the index and middle fingers together during this turn. Delaying just one finger caused them to cross.

[Glove sculpting](../assets/source/ak47/glove_sculpt.py) reshapes the shell and its sewn layers together. The two left palm joints cup the hand. Three helper joints move the thumb base, the arch across the hand and the folds at the wrist under load. The reinforced panel takes the skin weights of the knit directly below it. Keeping its original weights let the cloth poke through at peak flexion. Judge the thumb gusset from the player camera in both holds. The old tip touched while daylight showed through behind it. The sculpt runs once per arm on a finished base. To change the sculpt, start with the glove-finished scene before that step. Rebaking a finished scene preserves its fitted shape.

[Sleeve tailoring](../assets/source/ak47/arm_tailoring.py) rebuilds the cloth and stitches from the cuff rim on each reload bake. Blending a large twist between just two bones squeezed the sleeve in the exported game. Twelve helper joints per arm distribute twist and elbow bend. Keep the rings used by the [sleeve regression](../apps/client/src/runtime/weapons/Ak47Arms.test.ts) when changing the pattern.

Rebuilding the original mesh, finish and rig starts from the v1 scene.

1. In a shallow checkout missing the v1 revision, run `git fetch --depth=1 origin 828ad9c88762b0303a7a7a62b0c43bc19ddaf443`. Extract the source into a separate scratch directory with `git show 828ad9c:assets/source/ak47/ak47.blend > /path/to/scratch/v1.blend`.
2. Run [viewmodel_v2.py](../assets/source/ak47/viewmodel_v2.py) with headless Blender and `-- --in <scratch-v1.blend> --out assets/source/ak47/ak47.blend`. It uses the [grip data](../assets/source/ak47/grips/) and [hand pose calibration](../assets/source/ak47/hand_pose.py).
3. Run [glove_finish.py](../assets/source/ak47/glove_finish.py) through headless Blender on the reauthored scene. Retain that base if changing the sculpt.
4. Run the reload bake above to fit the finished gloves and sleeves, then export.

The Python tools parse TypeScript literals for `AK47_RELOAD_DURATION_S`, `AK47_RELOAD_MARKS = Object.freeze({...})`, `BASE_POSITION = new Vector3(...)`, `BASE_ROLL`, `VIEWMODEL_SCALE`, `viewModelCamera = new PerspectiveCamera(...)` and `this.modelRoot.rotation.y = Math.PI / 2`. Update the readers when changing declaration syntax. Use a separate headless process for authoring to protect an open Blender scene.

## Materials, effects and sound

The [texture pass](../assets/source/ak47/finish_materials.py) runs in memory at export. A 2000 by 320 texture covers the broad panel and a separate 1664 by 768 texture covers the curved trim and fittings. Enlarging the old atlas left the detail soft. The thumb gusset and suede creases use joint coordinates so they cross UV seams. The right-hand contact shading uses vertex colours to keep the left glove's shared atlas clean. Keep active colour export enabled. Revisit these masks if the unwrap, reinforcement or thumb geometry changes. The [runtime finish](../apps/client/src/runtime/weapons/Ak47Finish.ts) separates the leather and matte palm responses while sharing maps. Compare both idle and held poses in shade and sunlight, then turn through the strongest reflection to check glare. Narrow displays adjust only first-person framing.

The flash combines a short irregular core with a separately fading glow and three smoke masks. Inspect the effect against shade and direct sun, including light spill on the cuff.

### Sound

The [sound pass](../apps/client/src/runtime/audio/ak47AudioDsp.ts) centres [five recorded attacks](../assets/source/audio/attacks.provenance.json) over a short stereo recording. Its low frequencies ring slightly longer than the bright edge. The previous synthetic bass note and narrow attack sounded hollow on repeated hits. A filtered early reflection now connects the body to the room sound. Keep the source cuts short enough to exclude the metallic echo baked into the original recording. If the attack file fails to load, the onset of the room recording supplies the transient.

Compare singles and bursts at matched loudness, then listen with the market and enemy voices active. The [audio spec](../apps/client/playwright/weapon-audio.spec.ts) checks the brightness of repeated hits, the falloff of a single hit and separation at fast cadence. These measurements use a 48 kHz browser render. Recheck the reload bus calibration after changing the shot envelope, since the compressor affects the peak balance. Enemy sounds keep their positional filtering and use a separate, thinner voice. The two alternating cloth takes and reload accents share a short reflection and follow the event clock through pauses and cancellations.

[WeaponAudio](../apps/client/src/runtime/audio/WeaponAudio.ts) shuffles all five player takes before reusing one and fades each earlier voice under the next one, leaving the last release intact. It uses the simulation timestamp to space events delivered on the same frame. Catch-up can add up to 100 ms of scheduling delay. The first sound plays immediately. Covered arcade zones add two damped stereo reflections. Check the zone profiles if the map's covered areas change. Revisit the timing cap if the simulation step changes.

Reload sounds use a softer contact underneath the main accents and a longer layer of fabric movement. A separate gain envelope lowers the market dialogue by 3.6 dB during a reload and releases it on completion, pause or cancellation. Wind and footstep levels stay unchanged.

### Bazaar and squad sound

[BazaarAmbience](../apps/client/src/runtime/audio/BazaarAmbience.ts) fades the wind, market and six locally synthesized details as the player changes districts. Water follows the placed fountain. Covered areas soften the wind, while the souk keeps its crowd. Two isolated calls in the original crowd recording sounded like nearby enemies, so the decoder crossfades those moments into quieter portions of the same recording. Check the 12-second wind seam and 48-second market loop after any edit.

[EnemyCalls](../apps/client/src/runtime/enemies/EnemyCalls.ts) reacts to sightings, hits, firing, reloads and movement orders. Starts are at least three seconds apart. A nearby teammate with a different voice can answer once inside that gap, at most once per ten seconds. The reply waits for the first clip’s duration on the simulation clock and checks life, separation and audibility again before playback. A confirming spotter must still see the player. Speaker and category cooldowns are ten seconds. The speech never changes targeting or movement. Radio reports stay silent.

[Landmark calls](../apps/client/src/runtime/enemies/CalloutLocations.ts) use the actual sighting position and authored geometry. The fountain and gate lines are local to their landmarks. The left arch depends on the approach. The call to check stalls refers to the speaker’s own surroundings. Recheck these conditions after changes to Bazaar geometry.

[Squad takes](../apps/client/src/runtime/audio/squadTakes.ts) assigns the Easygoing or Rough and Ready voice by stable enemy ID, independently of the rotating callsign. The two voices cover all 24 selected lines and additional reactions in 58 recordings. They replace the original three voices throughout combat. The [clip table](../apps/client/src/runtime/audio/squadClips.ts) uses variable lengths in milliseconds so short calls can get prompt replies. Keep the table and [provenance](../assets/source/audio/squad-calls.provenance.json) synchronized with the MP3. Voice loading is independent of the rifle and missed calls are discarded. Check all cuts with the [squad mix](../apps/client/playwright/squad-audio.spec.ts) at 44.1 kHz alongside the weapon spec at 48 kHz.

Shots, steps, magazine releases and calls share listener direction and wall checks. The enemy rifle carries more low midrange and uses stronger attenuation before its limiter so cover remains audible at close range. The kill sound has a 12 dB trim before compression for approximately 8 dB less output. Empty trigger sounds have a 6 dB trim. Recheck both if compressor settings change.

## Verification

Run the relevant weapon unit tests and both focused browser specs. The viewmodel spec measures thumb contact, magazine visibility, glove intersection, trigger framing and cancel/restart continuity. Listen to shots, reload interruptions and ambient balance after audio edits. These specs run outside the CI smoke subset. [Viewmodel spec](../apps/client/playwright/weapon-viewmodel.spec.ts) · [Audio spec](../apps/client/playwright/weapon-audio.spec.ts) · [Test commands](development.md#focused-browser-checks)

Inspect the untextured shapes in motion, then review normal-speed gameplay with sound in shade and direct sun. Watch both holds around 0.43 and 0.90 seconds and the open palm on the return. Use the [CS2 animation reference](https://www.youtube.com/watch?v=Iu7Yv1gi41I&t=94s) to judge overlapping motion and follow-through.

The held-grip check samples 38 poses on the exported glove. Each fingertip must come within 1.5 mm of the prop and the thumb pad within 2 mm. The camera checks cover both projected thumb segments, dorsal knuckles, wrist direction, thumb opposition and background showing through the thumb web. The collision scan covers the reach through the return at 240 Hz. These checks can catch clipping or a missed contact. The shaded view is essential for judging pressure, material separation and timing.
