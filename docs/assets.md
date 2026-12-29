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

[Surface fitting](../assets/source/enemy-raider/surface.py) checks skinning drift over every clip, fits smooth points to the HD contours and spends the remaining triangles on curved edges. Subdivision across steep changes in arm weights pinched the forearm in motion. Preserve the skinning check and inspect elbow folds and toe contact if either donor changes. The magazine is fixed in the rifle mesh. Keep both hands aligned to the fore-end and pistol grip while alive and retain the barrel axis on MuzzleSocket. Bind each cuff opening to its own wrist before blending the sleeves into the vest. The trigger wrist overlaps the mask in rifle space, so selecting by position alone pulled a spike across the chest when the hand released. Check both detail levels with the rifle dropped as well as shouldered. Include the rifle in both triangle budgets, 28,000 nearby and 8,000 at distance. Recheck wrist contact at both levels during recoil and turn transitions if the grip or weapon changes.

The rig carries two independent finger shapes, `Release_L` and `Release_R`, on both mesh tiers. Add them after surface fitting so the living glove positions stay unchanged. Keep both weights zero on export and reset. Check the support and trigger hand separately at half and full release.

To change the six falls, edit [falls.py](../assets/source/enemy-raider/falls.py) and run the following after building the Raider.

```sh
/Applications/Blender.app/Contents/MacOS/Blender -b --factory-startup --python-exit-code 1 --python assets/source/enemy-raider/falls.py
```

This saves an editable action review in `artifacts/raider-falls/falls.blend` and writes [raiderFalls.json](../apps/client/src/runtime/enemies/raiderFalls.json). Each 30 Hz sample gives travel and hip height in metres, then the pelvis, spine, chest and head angles in radians. Keep these one-shot controls separate from the nine looping GLB clips. Review the final motion in game because the runtime supplies stride, joint contacts and rifle release.

Keep the Blender scene, three reviewed texture exports, GLB and provenance together. Inspect the face straight on and from above with the rifle lowered, the fingers from both sides and the holster in a sprint. An aligned rifle can hide holes in a still. The map-only QA renderer substitutes fallback enemies, so also check a normal local match.

## Bazaar packages

To install a facade, supply `assets/source/<unit>/package.json` and every GLB named in it. From the repository root run `pnpm assets:facade apply <unit>`, then `pnpm map:check`. The installer updates the source map, facade catalog, GLBs and shared texture hashes. The guard regenerates the runtime map and checks protected gameplay and placement clearance. Review the changes together.

`pnpm assets:facade revert <unit>` restores the last apply from its local checkpoint in `artifacts/facade-packages/`. Run the map guard again after a revert. Use `pnpm assets:facade pack-textures` only when installed GLBs need their embedded images externalized. It processes the whole catalog without creating a checkpoint.

Desktop keeps the facade color maps at their authored 1K resolution. On mobile the [loader](../apps/client/src/runtime/render/models/sharedGltfTextures.ts) tries a 512 px WebP copy first and retries the original on failure. Revisit the size if close-ups lose important detail. The [mobile rendering settings](architecture.md#mobile-rendering) separately control paving, lighting and street decorations.

[Vite](../apps/client/scripts/mobileFacadeTextures.ts) generates the copies on demand in development and during builds in `dist`, keeping derived images out of Git. Resizing preserves proportions and lossless encoding preserves packed material channels. The generated `mobile-textures.json` beside the facade catalog records sources and checksums. Change the [versioned texture path](../apps/client/src/runtime/assetManifests.ts) when changing the recipe because these URLs are cached for a year.

For new Poly Haven assets use `pnpm assets:fetch-model <id> --res 1k` or `pnpm assets:fetch-texture <id> --res 1k,2k`. These populate the prop or wall catalog. Use new IDs containing letters, digits, underscores or hyphens, starting with a letter or digit. Both [importers](../scripts/assets/lib/polyHaven.mjs) stage each download, reject existing IDs and return a failing status if any import fails. Earlier successes remain installed.

Place a new prop through the source map’s asset registry and dressing clusters. Before retiring a file, trace model placements, shared textures and direct texture URLs through the [runtime loader](../apps/client/src/runtime/bootstrap/assetLoading.ts) and [asset plan](../apps/client/src/runtime/qa/assetReadiness.ts).

## Production delivery

Use a consistent Unix gzip header for packed models and coplanar plans. The OS marker alone changed 56 model URLs across macOS and Linux builds. Mode switches can overlap two rifle loads. Share the in-flight download and decompression within the same cancellation scope, then parse independent scenes so teardown cannot invalidate the new player's rifle. Keep the original asset retry for genuine transfer failures.

The [Vite plugin](../apps/client/scripts/sceneDeliveryPlugin.ts) builds a URL table into the game bundle. Each generated file under `/build/bazaar/` is named by its content hash and can be cached for a year. Identical images share a URL across models, material packs and direct prop references. The original catalogs still revalidate. Keep the originals available for development, QA, older clients and retries.

The [gameplay preload list](../apps/client/src/runtime/qa/assetReadiness.ts) follows the materials the map draws. It includes paving selected by zones, transition courses and sand. Facade profiles supply wall, trim and timber slots. An authored normal upgrade requests only relief, keeping the facade’s baked color and surface channels. QA still checks all declared slots and legacy finishes. Revisit the preload list if a builder starts sampling another slot or applying one of those finishes directly.

The [packer](../apps/client/scripts/sceneDelivery.mjs) shares embedded scenery images and combines each single-buffer glTF prop into a GLB. Model delivery uses gzip in binary files. The [loader](../apps/client/src/runtime/render/sceneDelivery.ts) decompresses them with the browser's native stream API. A missing decoder, failed transfer or corrupt file selects the source model. This keeps geometry, animations and the entire rifle and Raider files intact without adding a worker or WebAssembly decoder. Serve these binary files as stored, without a `Content-Encoding: gzip` header.

When a player switches modes, cancel pending model downloads and let already downloaded images finish decoding. Three.js reports interrupted image decodes as texture errors. Discard the cancelled library after its workers settle. Each active library sharing an image must still receive any genuine load error. The [public agent tests](../apps/client/playwright/public-agent-contract.spec.ts) cover navigation and switching modes during preparation.

Desktop color maps use WebP up to 2048 px on the long edge. Normal maps use up to 1536 px and packed occlusion, roughness and metalness maps use up to 1024 px. Both use JPEG with 4:4:4 sampling to avoid blurring independent channels together. The packer keeps aspect ratios, never enlarges a map, and keeps the source if re-encoding costs more bytes. Cutout textures and unclassified images require a pixel-identical conversion, including hidden RGB. The HUD banner keeps full alpha. Local encoding caches include the source digest, channel, codec versions and encoding settings.

Run `pnpm test apps/client/scripts/sceneDelivery.test.mjs apps/client/src/runtime/render/sceneDelivery.test.ts` after changing delivery. Compare a built Human launch with and without cached files. Include game audio with `?audio=1`. Check stonework, fabric, paving at grazing angles and the nearest weapon details at matching camera poses. Inspect the original textures alongside the built versions before reducing sizes further. Use browser transfer counts for the download budget because build output includes the fallback files.

Blender uses the [stained glass panel](../assets/source/stained_glass_panel_001/SOURCE.md) when exporting facade models. Keep these source images outside the public directory. The exported facades carry the runtime materials. Revisit this if the renderer starts loading a panel directly.

## Attribution

Get owner approval before shipping new AI-generated meshes or images and include provenance and a notice entry. Record each shipped asset’s source URL or tracked repository path, author when known, license evidence, modifications and checksums in its catalog or provenance file. Add third-party credits to [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md). The [owner declaration](../assets/source/owner-created.provenance.json) covers the named character donor, audio and loading-screen assets. The rifle used by both character and viewmodel has its own license.

Run `pnpm test:tools` after catalog changes. Its [provenance tests](../apps/client/scripts/lib/asset-provenance.test.mjs) check Bazaar pack inventories, hashes and tracked source paths.
