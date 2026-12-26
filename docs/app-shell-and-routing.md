# App shell and routing

## Startup

- [src/main.tsx](../src/main.tsx)
- [src/app/AppRoot.tsx](../src/app/AppRoot.tsx)
- [src/app/providers/AppProviders.tsx](../src/app/providers/AppProviders.tsx)

The game data for the current route loads before `AppRoot` mounts. Providers for saving, theme, wallpaper, font, tooltips, context menus, and selection actions then wrap the router. Google OAuth wraps only the Calibration page, where the Drive backup controls are.

## Routes

- [src/shared/lib/appRoutes.ts](../src/shared/lib/appRoutes.ts)
- [src/app/router/routeTable.tsx](../src/app/router/routeTable.tsx)
- [src/app/nav/routeChunks.ts](../src/app/nav/routeChunks.ts)

| Group | Routes |
| --- | --- |
| Home | `/` |
| Simulation | `/modulation`, `/rotation`, `/showcase`, `/optimizer`, `/suggestions` |
| Leaderboard | `/leaderboard` and the pages under it |
| Read | `/guides`, `/docs`, `/docs/:topic`, `/changelog`, `/privacy`, `/terms` |
| Settings | `/calibration` |

What's New is a section of Home, at `/#whatsnew`. These addresses redirect:

| Address | Goes to |
| --- | --- |
| `/home` | `/` |
| `/settings` | `/calibration` |
| `/changelog/whatsnew` | What's New on Home |
| `/calculator`, `/progression` | `/modulation` |
| `/calculator/optimizer`, `/calculator/benchmark`, `/calculator/rotation` | the matching Simulation page |

## Simulation workspace

[SimulationPage.tsx](../src/modules/simulation/shell/SimulationPage.tsx) sets up the providers every Simulation page uses. Modulation, Showcase, Optimizer, and Suggestions share one route that stays mounted while you move between them, and [BuildWorkspaceSurface.tsx](../src/modules/simulation/workspace/BuildWorkspaceSurface.tsx) renders them.

Pages are lazy loaded. A tool's chunk starts loading when the user shows intent to open it.

## Shell

- [src/app/shell/AppLayout.tsx](../src/app/shell/AppLayout.tsx)
- [src/app/shell/ChromeHeader.tsx](../src/app/shell/ChromeHeader.tsx)
- [src/application/navigation/appIndex.ts](../src/application/navigation/appIndex.ts)

`AppLayout` renders the layout, global overlays, the roster area, and the page outlet, and runs the effects that follow a route change. `ChromeHeader` renders the header.

## Related docs

- [architecture.md](./architecture.md)
- [feature-surfaces.md](./feature-surfaces.md)
- [state-and-persistence.md](./state-and-persistence.md)
