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

[Surface fitting](../assets/source/enemy-raider/surface.py) checks skinning drift over every clip, fits smooth points to the HD contours and spends the remaining triangles on curved edges. Subdivision across steep changes in arm weights pinched the forearm in motion. Preserve the skinning check and inspect elbow folds and toe contact if either donor changes. The magazine is fixed in the rifle mesh. Keep both hands aligned to the fore-end and pistol grip and retain the barrel axis on MuzzleSocket. Include the rifle in both triangle budgets, 28,000 nearby and 8,000 at distance. Recheck wrist contact at both levels during recoil and turn transitions if the grip or weapon changes.

Keep the Blender scene, three reviewed texture exports, GLB and provenance together. Inspect the face straight on and from above with the rifle lowered, the fingers from both sides and the holster in a sprint. An aligned rifle can hide holes in a still. The map-only QA renderer substitutes fallback enemies, so also check a normal local match.

## Bazaar packages

To install a facade, supply `assets/source/<unit>/package.json` and every GLB named in it. From the repository root run `pnpm assets:facade apply <unit>`, then `pnpm map:check`. The installer updates the source map, facade catalog, GLBs and shared texture hashes. The guard regenerates the runtime map and checks protected gameplay and placement clearance. Review the changes together.

`pnpm assets:facade revert <unit>` restores the last apply from its local checkpoint in `artifacts/facade-packages/`. Run the map guard again after a revert. Use `pnpm assets:facade pack-textures` only when installed GLBs need their embedded images externalized. It processes the whole catalog without creating a checkpoint.

Desktop uses the original facade textures. On mobile the [loader](../apps/client/src/runtime/render/models/sharedGltfTextures.ts) tries a 512 px WebP copy first and retries the original on failure. In the December 2026 local preview this cut facade downloads from 191 to 73 MiB on an emulated phone. Revisit the size if close-ups lose important detail. The [mobile rendering settings](architecture.md#mobile-rendering) separately control paving, lighting and street decorations.

[Vite](../apps/client/scripts/mobileFacadeTextures.ts) generates the copies on demand in development and during builds in `dist`, keeping derived images out of Git. Resizing preserves proportions and lossless encoding preserves packed material channels. The generated `mobile-textures.json` beside the facade catalog records sources and checksums. Change the [versioned texture path](../apps/client/src/runtime/assetManifests.ts) when changing the recipe because these URLs are cached for a year.

For new Poly Haven assets use `pnpm assets:fetch-model <id> --res 1k` or `pnpm assets:fetch-texture <id> --res 1k,2k`. These populate the prop or wall catalog. Use new IDs containing letters, digits, underscores or hyphens, starting with a letter or digit. Both [importers](../scripts/assets/lib/polyHaven.mjs) stage each download, reject existing IDs and return a failing status if any import fails. Earlier successes remain installed.

Place a new prop through the source map’s asset registry and dressing clusters. Before retiring a file, trace model placements, shared textures and direct texture URLs through the [runtime loader](../apps/client/src/runtime/bootstrap/assetLoading.ts) and [asset plan](../apps/client/src/runtime/qa/assetReadiness.ts).

## Production delivery

The [scene delivery plugin](../apps/client/scripts/sceneDeliveryPlugin.ts) processes only build output. It adds content-addressed desktop GLBs and images under `/build/bazaar/`, reuses identical image sources across packs and leaves original files available for existing clients and mobile. The deployment's immutable build cache applies to these generated URLs. Keep the catalogs revalidated. Hashing the file contents means editing a texture invalidates its URL without flushing the entire map.

[The packer](../apps/client/scripts/sceneDelivery.mjs) accepts a full-resolution WebP only if it is smaller and every decoded RGBA byte matches, including RGB under transparent pixels. Encodes are cached locally by source digest and codec version. Delivery work increases the output directory size because originals are retained. Measure actual transferred bytes in a fresh browser context. Check the built site as well as dev, where models use source URLs.

## Attribution

Get owner approval before shipping new AI-generated meshes or images and include provenance and a notice entry. Record each shipped asset’s source URL or tracked repository path, author when known, license evidence, modifications and checksums in its catalog or provenance file. Add third-party credits to [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md). The [owner declaration](../assets/source/owner-created.provenance.json) covers the named character donor, audio and loading-screen assets. The rifle used by both character and viewmodel has its own license.

Run `pnpm test:tools` after catalog changes. Its [provenance tests](../apps/client/scripts/lib/asset-provenance.test.mjs) check Bazaar pack inventories, hashes and tracked source paths.
