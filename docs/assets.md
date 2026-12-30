# Asset maintenance

[assets/source](../assets/source/README.md) holds Blender sources and audio provenance. [apps/client/assets-src](../apps/client/assets-src/) holds map build inputs and loading-screen masters. Vite copies `apps/client/public/` into the build. Put review renders and intermediate exports in ignored `artifacts/`.

## Changing a shipped asset

| Asset | Edit or build | Verify |
|---|---|---|
| Bazaar facades and props | Use the package and catalog workflow below. | Run `pnpm map:check` and review the affected route and camera views. See [Bazaar](map.md). |
| First-person weapon and reload | Follow the [weapon export guide](weapons.md) for the retained Blender scene, reload marks and clip. | Run the weapon viewmodel spec and inspect a full reload and interruptions. |
| Enemy raider | Run the [Blender builder](../assets/source/enemy-raider/build.py) against the retained character and rifle donors. It writes the source scene, runtime GLB and provenance. | Run the [raider spec](../apps/client/playwright/enemy-raider.spec.ts) for mesh tiers, sockets and motion. |
| Loading screen | Edit the [masters and manifest](../apps/client/assets-src/loading-screen/), then run `pnpm assets:loading-screen`. This replaces the generated output directory. | Run `pnpm assets:loading-screen:verify` for file inventory, runtime references and size budgets. Check desktop and mobile layouts. |
| Audio | Keep source credits and processing records under [assets/source/audio](../assets/source/audio/). | Run the [weapon audio spec](../apps/client/playwright/weapon-audio.spec.ts) for weapon changes and listen in game. |

Run Blender builders in a separate headless process. For the raider on macOS, run the following from the repository root.

```sh
/Applications/Blender.app/Contents/MacOS/Blender -b --factory-startup --python-exit-code 1 --python assets/source/enemy-raider/build.py
```

The Raider builder uses Blender's bundled NumPy and OpenImageIO, plus Node and the client's installed sharp dependency. [Wardrobe](../assets/source/enemy-raider/wardrobe.py) projects the approved weave, leather grain, stitches and seam relief at 8K, then filters and renormalizes the result for 4K color and normal maps and a 2K surface map. This preserves the existing GPU texture footprint. The [resampling step](../assets/source/enemy-raider/resample.cjs) uses the original 4K donor. [Grip](../assets/source/enemy-raider/grip.py) fits the gloves and closes the mask. Dedicated panels for the glove, mask and equipment use space outside the donor UV islands. Reusing the small trim swatches for fingers previously left only about 37 pixels across a glove surface. The red channel in the shared surface map stores baked ambient occlusion. [EnemyVisual](../apps/client/src/runtime/enemies/EnemyVisual.ts) uses that channel for indirect light, and damps the weave normals at distance to reduce shimmer.

[Surface fitting](../assets/source/enemy-raider/surface.py) checks skinning drift over every clip, fits smooth points to the HD contours and spends the remaining triangles on curved edges. Subdivision across steep changes in arm weights pinched the forearm in motion. Preserve the skinning check and inspect elbow folds and toe contact if either donor changes. The magazine is fixed in the rifle mesh. Keep both hands aligned to the fore-end and pistol grip while alive and retain the barrel axis on MuzzleSocket. The Agent Assault radio call is the exception. During the 1.25-second transmission [RaiderPosture](../apps/client/src/runtime/enemies/RaiderPosture.ts) guides the support hand up to the earpiece and back with the arm solver. The trigger hand stays seated. Verify the reach, elbow bend and return on both detail levels when the rig changes. Bind each cuff opening to its own wrist before blending the sleeves into the vest. The trigger wrist overlaps the mask in rifle space, so selecting by position alone pulled a spike across the chest when the hand released. Check both detail levels with the rifle dropped as well as shouldered. Include the rifle in both triangle budgets, 28,000 nearby and 8,000 at distance. Recheck wrist contact at both levels during recoil and turn transitions if the grip or weapon changes.

The rig carries two independent finger shapes, `Release_L` and `Release_R`, on both mesh tiers. Add them after surface fitting so the living glove positions stay unchanged. Keep both weights zero on export and reset. Check the support and trigger hand separately at half and full release.

To change the six falls, edit [falls.py](../assets/source/enemy-raider/falls.py) and run the following after building the Raider.

```sh
/Applications/Blender.app/Contents/MacOS/Blender -b --factory-startup --python-exit-code 1 --python assets/source/enemy-raider/falls.py
```

This saves an editable action review in `artifacts/raider-falls/falls.blend` and writes [raiderFalls.json](../apps/client/src/runtime/enemies/raiderFalls.json). Each 30 Hz sample gives travel and hip height in metres, then the pelvis, spine, chest and head angles in radians. Keep these one-shot controls separate from the ten looping GLB clips. Review the final motion in game because the runtime supplies stride, joint contacts and rifle release.

Check the [movement targets](raider-motion.md) before editing the skeleton. Run `pnpm test apps/client/src/runtime/enemies/RaiderLocomotion.test.ts apps/client/src/runtime/enemies/RaiderAnimation.test.ts apps/client/src/runtime/enemies/RaiderFall.test.ts` and `pnpm test:e2e enemy-raider.spec.ts`. Inspect the actual sole, shoulder, wrist and muzzle through direction changes, the radio reach and release against a wall. The [runtime guide](architecture.md) explains the transition from a planted boot to a free swing. The running leap and trailing cloak belong to the studio study only. Adding a traversal action or changing the playable silhouette would require a separate gameplay and clearance review.

Keep the Blender scene, three reviewed texture exports, GLB and provenance together. Inspect the face straight on and from above with the rifle lowered, the fingers from both sides and the holster in a sprint. An aligned rifle can hide holes in a still. The map-only QA renderer substitutes fallback enemies, so also check a normal local match.

The two [opposing uniforms](../assets/source/enemy-raider/uniforms.md) use the installed character rig and atlas. Check their trim ranges, radio hand position, head silhouettes, sleeves, falls and grips at both detail levels after a donor export. The [new primaries](../assets/source/kit-viewmodels.provenance.json) share the first-person arm rig. Follow the [practice kit guide](weapons.md#bazaar-practice-kits) for motion and audio checks.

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

The [packer](../apps/client/scripts/sceneDelivery.mjs) shares scenery images and embeds each single-buffer glTF prop’s buffer without changing geometry. Before gzip, [packSceneModel](../apps/client/scripts/lib/packSceneModel.mjs) separates 16-bit index deltas, references nearby repeated float bit patterns and collapses only exactly opaque grayscale vertex colors. Keep plain gzip when the savings are below 1%. [Restoration](../apps/client/src/runtime/render/restoreSceneModel.ts) reconstructs the entire GLB before parsing. The original rifle and Raider files, including their textures, must round-trip byte for byte. Serve these binary files without a Content-Encoding header. Missing decoder support, a failed transfer or invalid data selects the original source.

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

Run `pnpm test apps/client/scripts/sceneDelivery.test.mjs apps/client/scripts/lib/packSceneModel.test.mjs apps/client/src/runtime/render/sceneDelivery.test.ts` after changing delivery. Compare a built Human launch with and without cached files. Include game audio with `?audio=1`. Check stonework, fabric, paving at grazing angles and the nearest weapon details at matching camera poses. Inspect the original textures alongside the built versions before reducing sizes further. Use browser transfer counts for the download budget because build output includes the fallback files.

Blender uses the [stained glass panel](../assets/source/stained_glass_panel_001/SOURCE.md) when exporting facade models. Keep these source images outside the public directory. The exported facades carry the runtime materials. Revisit this if the renderer starts loading a panel directly.

## Attribution

Get owner approval before shipping new AI-generated meshes or images and include provenance and a notice entry. Record each shipped asset’s source URL or tracked repository path, author when known, license evidence, modifications and checksums in its catalog or provenance file. Add third-party credits to [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md). The [owner declaration](../assets/source/owner-created.provenance.json) covers the named character donor, audio and loading-screen assets. The rifle used by both character and viewmodel has its own license.

Run `pnpm test:tools` after catalog changes. Its [provenance tests](../apps/client/scripts/lib/asset-provenance.test.mjs) check Bazaar pack inventories, hashes and tracked source paths.
