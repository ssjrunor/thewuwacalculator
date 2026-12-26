# Architecture

## Startup

- [src/main.tsx](../src/main.tsx)
- [src/data/gameData/index.ts](../src/data/gameData/index.ts)
- [src/app/AppRoot.tsx](../src/app/AppRoot.tsx)
- [src/app/providers/AppProviders.tsx](../src/app/providers/AppProviders.tsx)

1. The app reads the saved data mode (`live` or `beta`) and the resonators in the saved team.
2. Simulation routes and the leaderboard call `initGameData()` for those resonators. Other routes call `initCoreGameData()`, which loads the smaller core catalogs.
3. The loaders read resonators, weapons, Echoes, Sonata sets, and enemies from `public/data/<mode>` and build the registry from them.
4. `AppRoot` mounts once that data is ready. Until then the page shows a loader, or an error notice if loading fails.
5. `AppProviders` sets up saving, theme, wallpaper, font, tooltips, context menus, and floating selection actions.
6. `AppRoot` renders the router, and `AppLayout` renders the header, the global hosts, and the current page.

Detailed resonator and weapon bundles can load later. Code that needs one loads it through `GameDataSession` before rendering anything that depends on it.

## Layers

| Folder | Contents |
| --- | --- |
| `src/app` | Router setup, the shell, and global providers |
| `src/application` | The Zustand store and its selectors, persistence, imports, navigation, context menus, theme, media, accounts, and the server client |
| `src/data` | Game data loaders, set effects, guides, changelog, and scoring tables. It does not import the engine |
| `src/domain` | Profiles, runtimes, inventory entries, optimizer settings, enemy profiles, game data contracts, and domain services. It does not depend on app state, catalogs, or the engine |
| `src/engine` | Formulas, effects, simulation, rotations, suggestions, build evaluation, card reading, leaderboard scoring, and the optimizer. It is mostly framework agnostic |
| `src/infra` | Browser image storage, Google Drive, imports from other apps, analytics, and cookies |
| `src/cloudflare` | The site's Worker, with its link previews and share pages |
| `src/modules` | The pages: `home`, `read`, `simulation`, `leaderboard`, `calibration`, and `system` |
| `src/shared` | Modals, toasts, tooltips, and small helpers. It cannot import app or feature modules |
| `services/app` | The server, deployed separately |

Imports follow these rules:

- App source does not import files outside `src/`.
- The app imports a module, and one module imports another, only through an `api/` or route `pages/` entry.

## Responsive layout and mobile

`src/shared/responsive/policy.json` sets the app-wide layout widths, the media query that identifies a phone, and the routes with their own mobile shell. TypeScript reads it through the responsive policy module, and Vite substitutes the widths into CSS placeholders at build time. Media queries for a single component stay with that component.

`src/shared/responsive/mobileUi.ts` resolves the current mode and temporary overrides. Shared mobile components are in `src/shared/ui/mobile`, feature-specific ones are in each module's `mobile/` directory, and global mobile styles are in `src/styles/mobile`. They use the same state, domain rules, and saved data as the desktop UI. On phones the body is the page's scroller, so a page wider than the screen pans inside it, and fixed overlays and viewport units still measure the screen.

## Styles

- `base/`: reset, tokens, themes, and responsive overrides
- `app/`: the shell, route chrome, and navigation motion
- `ui/`: shared primitives such as modals, popups, menus, selects, toasts, loaders, and pickers
- `features/`: Simulation parts used on several pages, such as Echoes, teams, enemies, and weapons
- `surfaces/`: one folder per Simulation page
- `mobile/`: global phone-only styles
- `pages/`: Home, Read, Leaderboard, Calibration, and system pages

`src/styles/index.css` imports the global sheets in cascade order, and `src/index.css` imports only that file. A few large page sheets load with their component chunks.

Class names are short block codes (`amdl`, `pkr`, `wk`, `fcm`, `rte`) with BEM elements and modifiers (`fcm__item`, `wk-echo--empty`).

## Routes and the shell

- [src/app/router/routeTable.tsx](../src/app/router/routeTable.tsx)
- [src/app/shell/AppLayout.tsx](../src/app/shell/AppLayout.tsx)
- [src/app/shell/ChromeHeader.tsx](../src/app/shell/ChromeHeader.tsx)
- [src/modules/simulation/shell/SimulationPage.tsx](../src/modules/simulation/shell/SimulationPage.tsx)

Every page mounts under `AppLayout`. `ChromeHeader` renders the header, and `GlobalHosts` renders app-wide portals and notices. See [app-shell-and-routing.md](./app-shell-and-routing.md) for the routes.

## Game data and the registry

- [src/data/gameData/index.ts](../src/data/gameData/index.ts)
- [src/domain/gameData/contracts.ts](../src/domain/gameData/contracts.ts)
- [src/data/gameData/registry.ts](../src/data/gameData/registry.ts)

Catalogs are lookup tables for resonators, weapons, Echoes, Echo stats, Sonata sets, and enemies. The registry contains what the engine runs: source packages with their owners, states, conditions, effects, features, rotations, and skills. Resonators, weapons, Echoes, and sets all use the same effect system.

See [game-data-and-content-pipeline.md](./game-data-and-content-pipeline.md).

## State and persistence

- [src/application/state/store.ts](../src/application/state/store.ts)
- [src/application/state/scenarioSlice.ts](../src/application/state/scenarioSlice.ts)
- [src/application/state/resonatorSlice.ts](../src/application/state/resonatorSlice.ts)
- [src/application/state/inventorySlice.ts](../src/application/state/inventorySlice.ts)
- [src/application/state/optimizerSlice.ts](../src/application/state/optimizerSlice.ts)
- [src/application/state/uiSlice.ts](../src/application/state/uiSlice.ts)
- [src/application/state/optimizerRunStore.ts](../src/application/state/optimizerRunStore.ts)
- [src/application/state/inventoryUiStore.ts](../src/application/state/inventoryUiStore.ts)
- [src/engine/runtime/runtimeAdapters.ts](../src/engine/runtime/runtimeAdapters.ts)
- [src/engine/runtime/runtimeMaterialization.ts](../src/engine/runtime/runtimeMaterialization.ts)
- [src/application/persistence/storage.ts](../src/application/persistence/storage.ts)

The app saves combat scenarios, inventory, optimizer settings, and UI preferences, each in its own storage domain. Runtime adapters turn a saved scenario into the engine's inputs: the active resonator, the teammates, selected targets, and team slots. Optimizer progress, optimizer results, and inventory panel state are not saved.

See [state-and-persistence.md](./state-and-persistence.md).

## Simulation, optimizer, and leaderboard

- [src/engine/pipeline/index.ts](../src/engine/pipeline/index.ts)
- [src/engine/pipeline/buildCombatContext.ts](../src/engine/pipeline/buildCombatContext.ts)
- [src/engine/pipeline/simulateRotation.ts](../src/engine/pipeline/simulateRotation.ts)
- [src/engine/suggestions/core.ts](../src/engine/suggestions/core.ts)
- [src/engine/optimizer/engine.ts](../src/engine/optimizer/engine.ts)

Every calculation follows the same steps:

1. build or reuse a combat graph
2. build a combat context for the target slot
3. resolve effects and final stats
4. resolve skills, rows, and rotation outputs
5. return the results to the UI, or rank them

[Scenario preparation](../src/engine/pipeline/combatScenario.ts) passes the first on-field member, effect recipients, and encounter modifiers to the shared [combat graph setup](../src/engine/pipeline/rotationSetup.ts). Detailed runs and leaderboard scoring both use that setup. Offline anchor generation runs the scoring evaluator's prepared program and reads stat snapshots and damage terms through per-run options.

The rotation editor runs programs and reconciles drafts in [its execution hook](../src/modules/simulation/surfaces/rotation/program-editor/simulation/useProgramExecution.ts). [Saved-rotation comparisons](../src/modules/simulation/surfaces/rotation/program-editor/simulation/useSavedRotationRuns.ts) and [archive operations](../src/modules/simulation/surfaces/rotation/program-editor/saved/useSavedRotationActions.ts) are separate hooks with their own state.

The optimizer packs the inventory and runtime into compact payloads, counts the legal combinations, searches them on CPU or GPU workers, and turns the compact results back into loadouts.

See [calculation-and-runtime-engine.md](./calculation-and-runtime-engine.md) and [optimizer-and-suggestions.md](./optimizer-and-suggestions.md).

## Deployment

- [src/cloudflare/worker.ts](../src/cloudflare/worker.ts)
- [wrangler.jsonc](../wrangler.jsonc)
- [services/app/wrangler.jsonc](../services/app/wrangler.jsonc)

The site's Worker serves the build in `dist`, renders link previews for shared and leaderboard pages, and forwards every `/api` request to the server in `services/app` through a service binding. The server handles accounts, Google tokens, shares, service status, and the leaderboard.

See [deployment-and-operations.md](./deployment-and-operations.md).
