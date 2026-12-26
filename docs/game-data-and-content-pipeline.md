# Game data and content

## Data files

Game data is JSON in `public/data/live` and `public/data/beta`, with the same files in both. These are checked in:

- `resonators/catalog.json`, `details.json`, `damage-entries.json`, and `sources.json`
- `weapons/catalog.json` and `sources.json`
- `echoes/catalog.json`, `sources.json`, and `stats.json`
- `sonata/sets.json` and `effects.json`
- `enemies/catalog.json` and `sources.json`

`tools/data/buildGameData.mjs` derives the rest from them, and Git ignores its output:

- `source-manifest.json`
- `resonators/picker-catalog.json`, `feature-ids.json`, and per-resonator `runtime-bundles/<id>.json` and `worker-bundles/<id>.json`
- `weapons/core-catalog.json` and per-weapon `runtime-bundles/<id>.json`
- `enemies/summary.json`

`tools/data/buildSources.mjs` runs it together with the generators for the changelog notice and for the board and docs index in `seoExtras.generated.json`. It runs after `npm install`, before `npm run dev` and every app build, and before every Vitest run (`vitest.globalSetup.ts`). After editing a source while the dev server is running, run `node tools/data/buildSources.mjs` yourself.

Dev and builds also run `tools/data/buildRuntimeAssets.mjs`, which makes the resized images in `public/assets/display`. The first run takes a few minutes, and later runs redo only changed images. Their index, `displayAssets.generated.json`, stays in Git so type checks and tests do not need the images.

Home and Read load only the core catalogs. Simulation pages and workers also load the detailed bundles for the resonators and weapons in use.

## Loading

- [src/data/gameData/index.ts](../src/data/gameData/index.ts)

1. The saved data mode selects `/data/live` or `/data/beta`.
2. Home and Read call `initCoreGameData()`. Simulation pages and the leaderboard call `initGameData()` for the saved team.
3. The catalogs load: resonators, details, weapons, Echoes, Echo stats, Sonata sets, enemies, and the source manifest.
4. Resonator and weapon bundles load when something needs them.
5. `GameDataSession` builds the registry from the source packages. Each user of a detailed bundle takes a lease on it, and a bundle with no leases is released.

Catalogs answer lookups by id: names, icons, static tables, and the details the UI and runtime setup need. The registry links each source to its states, conditions, effects, features, rotations, and skill data.

## Source packages

- A resonator package defines features, effects, rotations, states, and skills.
- A weapon package adds its passive to the registry.
- Echoes and Sonata sets add their effects through the same effect system.

The browser fetches these files directly.

## Authored content

Guides and changelog entries are in `src/data/content`.

The latest `curChngEnts` record is the app's update notice. Each entry has a unique `id`, which stays the same when its date or wording is corrected because dismissals are saved by entry ID. Edit `changelogEntries.ts`; the dev server and builds generate `currentChangelogNotice.generated.json` from it, and the shell imports only that small file.

## Related docs

- [architecture.md](./architecture.md)
- [calculation-and-runtime-engine.md](./calculation-and-runtime-engine.md)
- [deployment-and-operations.md](./deployment-and-operations.md)
