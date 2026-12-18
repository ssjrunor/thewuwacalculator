/*
  Author: Runor Ewhro
  description: the app's side of page identity. the route config and the generated board and docs entries
               (tools/seo/buildSeoExtras.mjs) go through the same resolver the static page writer uses.
*/

import seoConfig from '@/shared/lib/seoRoutes.json'
import seoExtras from '@/shared/lib/seoExtras.generated.json'
import {
  absoluteUrl,
  buildStructuredData as buildGraph,
  resolveRoute,
  type ResolvedSeoRoute,
  type SeoConfig,
  type SeoExtras,
} from '@/shared/lib/seoGraph'

export type { ResolvedSeoRoute } from '@/shared/lib/seoGraph'

export const SEO_CONFIG = seoConfig as SeoConfig
export const SEO_EXTRAS = seoExtras as SeoExtras

export const makeAbsoluteUrl = (path: string): string => absoluteUrl(SEO_CONFIG, path)

export const resolveSeoRoute = (pathname: string): ResolvedSeoRoute => resolveRoute(SEO_CONFIG, SEO_EXTRAS, pathname)

export const buildStructuredData = (route: ResolvedSeoRoute) => buildGraph(SEO_CONFIG, route)
