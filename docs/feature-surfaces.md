# Features and pages

## Home

Code: [src/modules/home](../src/modules/home). Home includes What's New, organized by release.

## Simulation

Code: [src/modules/simulation](../src/modules/simulation)

- `shell`: the route entry, shared providers, imports, and context menus
- `workspace`: the roster, rail, loadout, and shared board
- `features`: resonator, weapon, Echo, team, enemy, buff, inventory, import, and result features used on several pages
- `surfaces`: the pages below
- `model`, `lib`, and `ui`: presentation logic, helpers, and primitives
- `api`: the entry points other modules and the router may import

| Page | Purpose |
| --- | --- |
| [Modulation](../src/modules/simulation/surfaces/modulation) | Edits progression, weapon, Echoes, active states, and team, and shows live stats and damage. Build evaluation compares the active build with baseline, reference, and maximum builds |
| [Rotation](../src/modules/simulation/surfaces/rotation) | Builds, simulates, saves, imports, and shares ordered team actions |
| [Showcase](../src/modules/simulation/surfaces/showcase) | Customizes and exports a build card. Its preferences are saved as `showcaseCards` |
| [Optimizer](../src/modules/simulation/surfaces/optimizer) | Searches inventory and theoretical Echo combinations for a skill or rotation |
| [Suggestions](../src/modules/simulation/surfaces/suggestions) | Ranks main stat layouts, Sonata set plans, and weapons for a skill or rotation |

The shared workspace is in [workspace](../src/modules/simulation/workspace), the inventory in [features/inventory](../src/modules/simulation/features/inventory), and Echo editing in [features/echoes](../src/modules/simulation/features/echoes).

## Leaderboard

Code: [src/modules/leaderboard](../src/modules/leaderboard). It shows ranked builds, player profiles, and activity, and accepts build card submissions. It is its own page, but it loads the Simulation game data because it runs the same calculations.

## Read

Code: [src/modules/read](../src/modules/read). These are Guides, Docs, Changelog, Privacy, and Terms. The authored content is in `src/data/content`.

## Calibration and system

- [src/modules/calibration](../src/modules/calibration): appearance, preferences, exports, and data management
- [src/modules/system](../src/modules/system): Not Found and error pages

## Related docs

- [app-shell-and-routing.md](./app-shell-and-routing.md)
- [state-and-persistence.md](./state-and-persistence.md)
- [optimizer-and-suggestions.md](./optimizer-and-suggestions.md)
