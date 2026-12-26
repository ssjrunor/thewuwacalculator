/*
  Author: Runor Ewhro
  description: defines public routes, redirects and simulation navigation settings.
*/

import { matchPath } from 'react-router-dom'

export const SIMULATION_ROUTES = {
  modulation: '/modulation',
  rotation: '/rotation',
  showcase: '/showcase',
  optimizer: '/optimizer',
  suggestions: '/suggestions',
  // a separate page from the simulation page; it runs the same calculations, so it uses the simulation data, hosts
  // and header tools
  leaderboard: '/leaderboard',
} as const

export const READ_ROUTES = {
  guides: '/guides',
  docs: '/docs',
  changelog: '/changelog',
  privacy: '/privacy',
  terms: '/terms',
} as const

export const APP_ROUTES = {
  root: '/',
  home: '/',
  calibration: '/calibration',
  leaderboard: SIMULATION_ROUTES.leaderboard,
  ...READ_ROUTES,
} as const

// redirect calculator links to modulation
export const LEGACY_CALCULATOR_ALIAS = '/calculator'

export const LEGACY_HOME_ROUTE = '/home'

// redirect settings links to calibration
export const LEGACY_SETTINGS_ROUTE = '/settings'

// preserve the optional release hash on redirect
export const LEGACY_WHATS_NEW_ROUTE = '/changelog/whatsnew'
export const WHATS_NEW_ACT = 'whatsnew'

export function whatsNewHref(entryId?: string | null): string {
  return `${APP_ROUTES.home}#${entryId ? `${WHATS_NEW_ACT}-${entryId}` : WHATS_NEW_ACT}`
}
export const LEGACY_PROGRESSION_ALIAS = '/progression'

export const LEGACY_NESTED_SIMULATION_ROUTES = {
  optimizer: '/calculator/optimizer',
  benchmark: '/calculator/benchmark',
  rotation: '/calculator/rotation',
} as const

export const APP_NAVIGATION = {
  home: { name: 'Home', to: APP_ROUTES.home },
  modulation: { name: 'Modulation', to: SIMULATION_ROUTES.modulation },
  rotation: { name: 'Rotation', to: SIMULATION_ROUTES.rotation },
  showcase: { name: 'Showcase', to: SIMULATION_ROUTES.showcase },
  optimizer: { name: 'Optimizer', to: SIMULATION_ROUTES.optimizer },
  suggestions: { name: 'Suggestions', to: SIMULATION_ROUTES.suggestions },
  leaderboard: { name: 'Leaderboard', to: SIMULATION_ROUTES.leaderboard },
  calibration: { name: 'Calibration', to: APP_ROUTES.calibration },
  guides: { name: 'Guides', to: APP_ROUTES.guides },
  docs: { name: 'Docs', to: APP_ROUTES.docs },
  changelog: { name: 'Changelog', to: APP_ROUTES.changelog },
  privacy: { name: 'Privacy Policy', to: APP_ROUTES.privacy },
  terms: { name: 'Terms of Service', to: APP_ROUTES.terms },
} as const

export type SimulationRoute = keyof typeof SIMULATION_ROUTES

const SIMULATION_ROUTE_KEYS = Object.keys(SIMULATION_ROUTES) as SimulationRoute[]

// define the simulation routes and navigation together, with a shared workspace and an optional roster
export type SimulationPane = 'workspace' | 'rotation'

interface SimulationSurfaceSpec {
  path: string
  pane: SimulationPane
  roster: boolean
}

export const SIMULATION_SURFACES = {
  modulation: { path: SIMULATION_ROUTES.modulation, pane: 'workspace', roster: true },
  optimizer: { path: SIMULATION_ROUTES.optimizer, pane: 'workspace', roster: true },
  showcase: { path: SIMULATION_ROUTES.showcase, pane: 'workspace', roster: true },
  suggestions: { path: SIMULATION_ROUTES.suggestions, pane: 'workspace', roster: true },
  rotation: { path: SIMULATION_ROUTES.rotation, pane: 'rotation', roster: true },
} as const satisfies Record<string, SimulationSurfaceSpec>

export type SimulationSurface = keyof typeof SIMULATION_SURFACES

export type WorkspaceSurface = {
  [K in SimulationSurface]: (typeof SIMULATION_SURFACES)[K]['pane'] extends 'workspace' ? K : never
}[SimulationSurface]

export const SIMULATION_SURFACE_IDS = Object.keys(SIMULATION_SURFACES) as SimulationSurface[]

export function isWorkspaceSurface(surface: SimulationSurface | null): surface is WorkspaceSurface {
  return surface !== null && SIMULATION_SURFACES[surface].pane === 'workspace'
}

// match navigation and preload targets with the router's trailing slash rules
export function surfaceAt(pathname: string): SimulationSurface | null {
  return SIMULATION_SURFACE_IDS.find((surface) => (
    matchPath({ path: SIMULATION_SURFACES[surface].path, end: true }, pathname) !== null
  )) ?? null
}

function matchesPath(pathname: string, route: string): boolean {
  return pathname === route || pathname.startsWith(`${route}/`)
}

export function isSimulationSurfaceRoute(
  pathname: string,
  surface: SimulationRoute,
): boolean {
  return matchesPath(pathname, SIMULATION_ROUTES[surface])
}

export function isLegacySimulationRoute(pathname: string): boolean {
  return [LEGACY_CALCULATOR_ALIAS, ...Object.values(LEGACY_NESTED_SIMULATION_ROUTES)]
    .some((route) => matchesPath(pathname, route))
}

export function isSimulationRoute(pathname: string): boolean {
  return SIMULATION_ROUTE_KEYS.some((surface) => isSimulationSurfaceRoute(pathname, surface))
    || isLegacySimulationRoute(pathname)
    || matchesPath(pathname, LEGACY_PROGRESSION_ALIAS)
}

export function isPersistentWorkspaceRoute(pathname: string): boolean {
  return isWorkspaceSurface(surfaceAt(pathname))
}

export function resolveLegacyRoute(pathname: string): string | null {
  if (pathname === LEGACY_HOME_ROUTE) return APP_ROUTES.home
  if (pathname === LEGACY_PROGRESSION_ALIAS || pathname === LEGACY_CALCULATOR_ALIAS) return SIMULATION_ROUTES.modulation

  for (const surface of ['optimizer', 'rotation'] as const) {
    const legacy = LEGACY_NESTED_SIMULATION_ROUTES[surface]
    if (!matchesPath(pathname, legacy)) continue
    return `${SIMULATION_ROUTES[surface]}${pathname.slice(legacy.length)}`
  }

  const legacyBenchmark = LEGACY_NESTED_SIMULATION_ROUTES.benchmark
  if (matchesPath(pathname, legacyBenchmark)) {
    return `${SIMULATION_ROUTES.modulation}${pathname.slice(legacyBenchmark.length)}`
  }

  return null
}
