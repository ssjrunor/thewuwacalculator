# State and persistence

## Saved state

- [src/domain/entities/appState.ts](../src/domain/entities/appState.ts)
- [src/application/state/store.ts](../src/application/state/store.ts)
- [src/engine/runtime/schema.ts](../src/engine/runtime/schema.ts)
- [src/application/persistence/storage.ts](../src/application/persistence/storage.ts)
- [src/application/persistence/scenarioRecords.ts](../src/application/persistence/scenarioRecords.ts)
- [src/application/persistence/persistenceCoordinator.ts](../src/application/persistence/persistenceCoordinator.ts)
- [src/application/persistence/storageCodec.ts](../src/application/persistence/storageCodec.ts)
- [src/application/persistence/legacyMigration.ts](../src/application/persistence/legacyMigration.ts)

Each domain is saved separately:

| Root | Contents | Domains |
| --- | --- | --- |
| `ui` | Appearance, layout, page and editor preferences, and picker memory | `ui.appearance`, `ui.layout`, `ui.showcaseCards`, `ui.savedRotationPreferences`, `ui.leaderboard` |
| `combat` | Scenarios and the selected scenario | `combat.workspace` |
| `simulation` | Optimizer settings and suggestion state | `simulation.optimizerSettings`, `simulation.suggestions` |
| `library` | Saved Echoes, builds, rotations, and scenarios | `library.echoes`, `library.builds`, `library.rotations`, `library.scenarios` |

## Runtime inputs

- [src/engine/runtime/runtimeAdapters.ts](../src/engine/runtime/runtimeAdapters.ts)
- [src/engine/runtime/runtimeMaterialization.ts](../src/engine/runtime/runtimeMaterialization.ts)
- [src/engine/runtime/combatGraph.ts](../src/engine/runtime/combatGraph.ts)

Runtime adapters convert a scenario's members, team assignments, controls, and conditions into calculation inputs for the resonator and each teammate. Selectors pass those inputs to the engine.

## Unsaved state

[optimizerRunStore](../src/application/state/optimizerRunStore.ts) stores optimizer progress and results. [inventoryUiStore](../src/application/state/inventoryUiStore.ts) stores inventory panel state.

## Writing and recovery

Changed domains are written after a short delay, and immediately when the page is hidden or closed. If one domain fails to write, the failure is reported and the others are still saved.

Most domains are validated with Zod when they load. Showcase cards and scenario records have their own readers. Data under older version keys is migrated, and recovery records are written for data that cannot be read.

## Related docs

- [architecture.md](./architecture.md)
- [app-shell-and-routing.md](./app-shell-and-routing.md)
- [feature-surfaces.md](./feature-surfaces.md)
