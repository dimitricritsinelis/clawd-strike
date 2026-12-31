# Asset maintenance

[assets/source](../assets/source/README.md) holds Blender sources and audio provenance. [apps/client/assets-src](../apps/client/assets-src/) holds map build inputs and loading-screen masters. Vite copies `apps/client/public/` into the build. Put review renders and intermediate exports in ignored `artifacts/`.

## Changing a shipped asset

| Asset | Edit or build | Verify |
|---|---|---|
| Bazaar facades and props | Use the package and catalog workflow below. | Run `pnpm map:check` and review the affected route and camera views. See [Bazaar](map.md). |
| First-person weapon and reload | Follow the [weapon export guide](weapons.md) for the retained Blender scene, reload marks and clip. | Run the weapon viewmodel spec and inspect a full reload and interruptions. |
| Enemy raider | Run the [Blender builder](../assets/source/enemy-raider/build.py) against the retained character and rifle donors. It writes the source scene, runtime GLB and provenance. | Run the [raider spec](../apps/client/playwright/enemy-raider.spec.ts) for mesh tiers, sockets and motion. |
| Loading screen | Edit the [masters and manifest](../apps/client/assets-src/loading-screen/), then run `pnpm assets:loading-screen`. This replaces the generated output directory. | Run `pnpm assets:loading-screen:verify` for file inventory, runtime references and size budgets. Check desktop and mobile layouts. |
| Agent demo | Keep both sizes of the AV1 and H.264 movies together with the [English captions](../apps/client/public/agent-demo.vtt). See [Six Buffs](#six-buffs). | Run `pnpm test:e2e agent-demo.spec.ts` and check the handoff to live training. |
| Audio | Keep source credits and processing records under [assets/source/audio](../assets/source/audio/). | Run the [weapon audio spec](../apps/client/playwright/weapon-audio.spec.ts) for weapon changes and listen in game. |

Run Blender builders in a separate headless process. For the raider on macOS, run the following from the repository root.

```sh
/Applications/Blender.app/Contents/MacOS/Blender -b --factory-startup --python-exit-code 1 --python assets/source/enemy-raider/build.py
```

The Raider builder uses Blender's bundled NumPy and OpenImageIO, plus Node and the client's installed sharp dependency. [Wardrobe](../assets/source/enemy-raider/wardrobe.py) projects the approved weave, leather grain, stitches and seam relief at 8K, then filters and renormalizes the result for 4K color and normal maps and a 2K surface map. This preserves the existing GPU texture footprint. The [resampling step](../assets/source/enemy-raider/resample.cjs) uses the original 4K donor. [Grip](../assets/source/enemy-raider/grip.py) fits the gloves and closes the mask. Dedicated panels for the glove, mask and equipment use space outside the donor UV islands. Reusing the small trim swatches for fingers previously left only about 37 pixels across a glove surface. The red channel in the shared surface map stores baked ambient occlusion. [EnemyVisual](../apps/client/src/runtime/enemies/EnemyVisual.ts) uses that channel for indirect light, and damps the weave normals at distance to reduce shimmer.

[Surface fitting](../assets/source/enemy-raider/surface.py) checks skinning drift over every clip, fits smooth points to the HD contours and spends the remaining triangles on curved edges. Subdivision across steep changes in arm weights pinched the forearm in motion. Preserve the skinning check and inspect elbow folds and toe contact if either donor changes. The rifle exports as one indexed mesh. Keep the magazine and baseplate disconnected from the receiver so [the reload](raider-motion.md#enemy-reloads) can move them independently. After a geometry change, verify the vertex ranges and run `pnpm --filter @clawd-strike/client assets:rifle-magazines`. Check the [rifle budgets](../assets/source/enemy-raider/uniforms.md) and both grips. Keep the trigger wrist on the pistol grip and retain the barrel axis on MuzzleSocket. The support hand leaves the fore-end for the reload and the Agent Assault radio call. During the 1.25-second transmission [RaiderPosture](../apps/client/src/runtime/enemies/RaiderPosture.ts) guides the support hand up to the earpiece and back with the arm solver. The trigger hand stays seated. Verify the reach, elbow bend and return on both detail levels when the rig changes. Bind each cuff opening to its own wrist before blending the sleeves into the vest. The trigger wrist overlaps the mask in rifle space, so selecting by position alone pulled a spike across the chest when the hand released. Check both detail levels with the rifle dropped as well as shouldered. Include the rifle in both triangle budgets, 28,000 nearby and 8,000 at distance. Recheck wrist contact at both levels during recoil and turn transitions if the grip or weapon changes.

The rig carries two independent finger shapes, `Release_L` and `Release_R`, on both mesh tiers. Add them after surface fitting so the living glove positions stay unchanged. Keep both weights zero on export and reset. Check the support and trigger hand separately at half and full release.

To change the six falls, edit [falls.py](../assets/source/enemy-raider/falls.py) and run the following after building the Raider.

```sh
/Applications/Blender.app/Contents/MacOS/Blender -b --factory-startup --python-exit-code 1 --python assets/source/enemy-raider/falls.py
```

This saves an editable action review in `artifacts/raider-falls/falls.blend` and writes [raiderFalls.json](../apps/client/src/runtime/enemies/raiderFalls.json). Each 30 Hz sample gives travel and hip height in metres, then the pelvis, spine, chest and head angles in radians. Keep these one-shot controls separate from the ten looping GLB clips. Review the final motion in game because the runtime supplies stride, joint contacts and rifle release.

Check the [movement targets](raider-motion.md) before editing the skeleton. Run `pnpm test apps/client/src/runtime/enemies/RaiderLocomotion.test.ts apps/client/src/runtime/enemies/RaiderAnimation.test.ts apps/client/src/runtime/enemies/RaiderFall.test.ts` and `pnpm test:e2e enemy-raider.spec.ts`. Inspect the actual sole, shoulder, wrist and muzzle through direction changes, the radio reach and release against a wall. The [runtime guide](architecture.md) explains the transition from a planted boot to a free swing. The running leap and trailing cloak belong to the studio study only. Adding a traversal action or changing the playable silhouette would require a separate gameplay and clearance review.

Keep the Blender scene, three reviewed texture exports, GLB and provenance together. Inspect the face straight on and from above with the rifle lowered, the fingers from both sides and the holster in a sprint. An aligned rifle can hide holes in a still. The map-only QA renderer substitutes fallback enemies, so also check a normal local match.

The two [opposing uniforms](../assets/source/enemy-raider/uniforms.md) use the installed character rig and atlas. Check their trim ranges, radio hand position, head silhouettes, sleeves, falls and grips at both detail levels after a donor export. The [new primaries](../assets/source/kit-viewmodels.provenance.json) share the first-person arm rig. Follow the [practice kit guide](weapons.md#bazaar-practice-kits) for motion and audio checks.

### Six Buffs

The Agent lobby plays a scripted, unranked showcase. The uncut camera follows authored movement, aim and trigger timings through Bazaar with the [M4A1 practice kit](../assets/source/kit-viewmodels.provenance.json) and [British squad](../assets/source/enemy-raider/uniforms.md). Enemy movements, incoming hits and orb drops are staged. The game resolves outgoing shots, pickups, buff stacks and kills. The player toolbar contains only Back and Start live training. The upper-left wordmark uses the claw from the loading screen logo, aligned with the buff icons. Keep the full badge on the closing frame. The live agent has its own kit and earns its drops during play.

The local editing project is in `artifacts/agent-showcase/`. Keep its camera master, 4K60 marketing export, frame log, edit timeline, capture and graphics scripts, stereo master and audio source notes for recuts. Use the native 4K capture for new marketing exports and the 1440p copies. Keep the 4K master outside the client. Both 1080p and 1440p ship at 60 FPS with the same stereo AAC track and fast-start MP4 layout. Downscaling to 720p blurred the overlays and distant targets. Prefer AV1 when the browser reports smooth playback and use H.264 otherwise. Replace captions when the edit changes. Never preload video or captions in the lobby.

Use the [existing game credits](../THIRD_PARTY_NOTICES.md) for the Bazaar scenery, logo and combat assets. The mix uses the game's British squad calls, weapon banks, market ambience, orb and UI recordings, plus the game's synthesized effects. It contains no music. Time the final shot to the recorded six-kill event and confirm that all six buff timers are active. A new run needs a new event log and mix.

### Voice masters

Preserve the dry studio folders `artifacts/callout-install/takes`, `artifacts/callout-lab/takes` and `artifacts/kit-audio/raw` with the original casting and direction records. The MP3 exports cannot replace these local inputs. From the root, run `python3 assets/source/audio/master_calls.py` with NumPy 2.4.6, SciPy 1.17.1 and SoundFile 0.14.0. The script reads the three tracked provenance files before overwriting the matching exports, tables and checksums. Compare both voices in each squad and verify timing in `squad-audio.spec.ts` and `kit-audio.spec.ts`. Preserve the original actor references when replacing a cut.

## Bazaar packages

To install a facade, supply `assets/source/<unit>/package.json` and every GLB named in it. From the repository root run `pnpm assets:facade apply <unit>`, then `pnpm map:check`. The installer updates the source map, facade catalog, GLBs and shared texture hashes. The guard regenerates the runtime map and checks protected gameplay and placement clearance. Review the changes together.

`pnpm assets:facade revert <unit>` restores the last apply from its local checkpoint in `artifacts/facade-packages/`. Run the map guard again after a revert. Use `pnpm assets:facade pack-textures` only when installed GLBs need their embedded images externalized. It processes the whole catalog without creating a checkpoint.

Desktop keeps the facade color maps at their authored 1K resolution. On mobile the [loader](../apps/client/src/runtime/render/models/sharedGltfTextures.ts) tries a 512 px WebP copy first and retries the original on failure. Revisit the size if close-ups lose important detail. The [mobile rendering settings](architecture.md#mobile-rendering) separately control paving, lighting and street decorations.

[Vite](../apps/client/scripts/mobileFacadeTextures.ts) generates lossless copies on demand in development. The production [packer](../apps/client/scripts/sceneDelivery.mjs) retains these files and their `mobile-textures.json` catalog for QA, fallback and older builds. Never change the bytes behind the [versioned texture path](../apps/client/src/runtime/assetManifests.ts) without changing its version.

For normal play, share byte-identical copies. Only opaque color maps can use smaller quality-98 WebP files. Compare decoded pixels against the 512 px lossless output. Require at least 45 dB RGB PSNR and no channel error above 12 out of 255. Keep cutouts, normal maps and packed material channels lossless. On failure try the original mobile URL before the full source. Recheck close-ups, distant facades and grazing views when changing the encoder.

For new Poly Haven assets use `pnpm assets:fetch-model <id> --res 1k` or `pnpm assets:fetch-texture <id> --res 1k,2k`. These populate the prop or wall catalog. Use new IDs containing letters, digits, underscores or hyphens, starting with a letter or digit. Both [importers](../scripts/assets/lib/polyHaven.mjs) stage each download, reject existing IDs and return a failing status if any import fails. Earlier successes remain installed.

Place a new prop through the source map’s asset registry and dressing clusters. Before retiring a file, trace model placements, shared textures and direct texture URLs through the [runtime loader](../apps/client/src/runtime/bootstrap/assetLoading.ts) and [asset plan](../apps/client/src/runtime/qa/assetReadiness.ts).

## Production delivery

Use a consistent Unix gzip header for packed models and coplanar plans. The OS marker alone changed 56 model URLs across macOS and Linux builds. Mode switches can overlap two rifle loads. Share the in-flight download and decompression within the same cancellation scope, then parse independent scenes so teardown cannot invalidate the new player's rifle. Keep the original asset retry for genuine transfer failures.

The [Vite plugin](../apps/client/scripts/sceneDeliveryPlugin.ts) packages the Bazaar map, shots and four catalogs in the hashed runtime to avoid two dependent revalidation steps. The same parsers and original URL bases still apply. Development, QA, explicit versions and unknown URLs keep the network path. Images under `/build/bazaar/` use content hashes to share identical bytes across models and materials. Vite also fingerprints the lobby audio to let repeat visits reuse range requests. Keep originals for older builds, development and retries.

The [gameplay preload list](../apps/client/src/runtime/qa/assetReadiness.ts) follows the materials the map draws. It includes paving selected by zones, transition courses and sand. Facade profiles supply wall, trim and timber slots. An authored normal upgrade requests only relief, keeping the facade’s baked color and surface channels. QA still checks all declared slots and legacy finishes. Revisit the preload list if a builder starts sampling another slot or applying one of those finishes directly.

The packer records the photos used by each prop and facade scene. When a model enters a loader slot, its shared images can decode while the geometry downloads. Keep the existing concurrency limits and let the image loader select the mobile variant and original retry. Starting the whole catalog at once would compete with lobby input and raise memory pressure on smaller devices. Yield between separately decoded groups and split each group into six millisecond batches. Combining groups delayed GPU uploads on cached launches. The final scene pass still prepares every remaining sampler and verifies the first draw.

High-detail facades start preparing their normal upgrades when the model and wall library are available. Keep separate glTF and upright image sources. WebGL cannot flip an ImageBitmap during upload, and waiting until map assembly to decode the second orientation delayed even cached starts. A failed upgrade leaves the original normal map in place.

The [packer](../apps/client/scripts/sceneDelivery.mjs) shares scenery images and embeds each single-buffer glTF prop’s buffer without changing geometry. Before gzip, [packSceneModel](../apps/client/scripts/lib/packSceneModel.mjs) separates 16-bit index deltas, references nearby repeated float bit patterns and collapses only exactly opaque grayscale vertex colors. Keep plain gzip when the savings are below 1%. [Restoration](../apps/client/src/runtime/render/restoreSceneModel.ts) reconstructs the entire GLB before parsing. The original rifle and Raider files, including their textures, must round-trip byte for byte. Serve these binary files without a Content-Encoding header. Missing decoder support, a failed transfer or invalid data selects the original source.

Only an explicitly windowless SDK session can skip presentation images. Its optional Raider derivative uses `externalizeGlbImages` to omit embedded pixels while retaining every accessor byte, socket, skin, morph, animation, UV and material layout. Only the windowless loader supplies empty texture slots. Keep its templates and scenery samplers separate from visible sessions, including a spectator who temporarily minimizes the game. The full packed Raider and rifle stay byte-exact. Run `pnpm test apps/client/scripts/headlessRaider.test.mjs apps/client/src/runtime/render/sceneDelivery.test.ts apps/client/src/runtime/bootstrap/assetLoading.test.ts` and compare sight contacts after any loader change.

The stereo market ambience uses a reversible byte-plane filter before gzip. [Scene delivery](../apps/client/src/runtime/render/sceneDelivery.ts) restores every WAV byte before Web Audio decoding and retries the original on failure. The mix, loop and fades are unchanged.

When a player switches modes, cancel pending model downloads and let already downloaded images finish decoding. Three.js reports interrupted image decodes as texture errors. Discard the cancelled library after its workers settle. Each active library sharing an image must still receive any genuine load error. The [public agent tests](../apps/client/playwright/public-agent-contract.spec.ts) cover navigation and switching modes during preparation.

Desktop maps retain long-edge caps of 2048 px for color, 1536 px for normals and 1024 px for packed occlusion, roughness and metalness. For opaque images with at least 1024 × 512 pixels after capping, compare each smaller encoding against the source at that cap. Compare a half-size file after bilinear reconstruction. Keep full size where it loses detail. At full size, use AVIF only when smaller and inside both limits. Otherwise keep the previous WebP, JPEG or source. Never subsample the independent channels of normal and packed maps. Cutout and unclassified textures retain the lossless path. The interface artwork retains alpha.

| Candidate | Minimum RGB PSNR | Maximum channel difference out of 255 |
|---|---:|---:|
| Half-size color | 42 dB | 28 |
| Half-size normal or packed | 40 dB | 32 |
| Full-size AVIF color | 36 dB | 48 |
| Full-size AVIF normal | 30 dB | 56 |
| Full-size AVIF packed | 34 dB | 56 |

The less restrictive 39 dB color trial softened timber. Check grain, relief and basket weave in matched camera captures when changing these limits. The packer fixes the encoder thread count because AVIF tiling can otherwise change hashes between machines. It restores the previous setting afterward. In prop templates, retain two GPU channels only if every use reads occlusion or roughness, or multiplies metalness by zero. Rifle and character materials are outside this path.

Pin AVIF to SSIM tuning at effort 5 with starting quality 58 for color and 53 for data. Automatic tuning in Sharp 0.35.5 put dozens of maps outside the acceptance limits and selected larger JPEG and WebP files. When a full-size color or surface map barely clears the PSNR floor, or a compact map has high edge error, try a higher-quality encoding. Keep it only if PSNR improves, all limits still pass and it stays smaller than both the source and the fallback. When upgrading the image library, compare a cold build, the installed stone and sand fixtures, and the source-relative error limits above. The cache key includes the encoder versions and settings. Rebuild the client and static package to publish the new content hashes.

Floor, palm and tiled prop masks use RG8 for occlusion and roughness, preserving the source resolution, mipmaps and filtering. Wall kits set metalness during assembly, so check every use of a shared wall mask first. A metallic surface or another slot needing color keeps the full texture. Keep the cached original available for a future build of the scene. Recheck each consumer and compare matching views before adding a shader that reads blue or alpha from these masks.

Run `pnpm test apps/client/scripts/sceneDelivery.test.mjs apps/client/scripts/lib/packSceneModel.test.mjs apps/client/src/runtime/render/sceneDelivery.test.ts` after changing delivery. Compare a built Human launch with and without cached files. Include game audio with `?audio=1`. Check stonework, fabric, paving at grazing angles and the nearest weapon details at matching camera poses. Inspect the original textures alongside the built versions before reducing sizes further. Use browser transfer counts for the download budget because build output includes the fallback files.

Blender uses the [stained glass panel](../assets/source/stained_glass_panel_001/SOURCE.md) when exporting facade models. Keep these source images outside the public directory. The exported facades carry the runtime materials. Revisit this if the renderer starts loading a panel directly.

## Attribution

Get owner approval before shipping new AI-generated meshes or images and include provenance and a notice entry. Record each shipped asset’s source URL or tracked repository path, author when known, license evidence, modifications and checksums in its catalog or provenance file. Add third-party credits to [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md). The [owner declaration](../assets/source/owner-created.provenance.json) covers the named character donor, audio and loading-screen assets. The rifle used by both character and viewmodel has its own license.

Run `pnpm test:tools` after catalog changes. Its [provenance tests](../apps/client/scripts/lib/asset-provenance.test.mjs) check Bazaar pack inventories, hashes and tracked source paths.
