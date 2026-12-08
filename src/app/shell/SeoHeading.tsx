/*
  Author: Runor Ewhro
  description: the page's heading for pages whose design has none (home and the simulation surfaces): read by
               screen readers and search engines, never seen. other pages draw their own h1.
*/

import { useLocation } from 'react-router-dom'
import { APP_ROUTES, surfaceAt } from '@/shared/lib/appRoutes'
import { resolveSeoRoute, SEO_CONFIG } from '@/shared/lib/seoMetadata'

export function SeoHeading() {
  const { pathname } = useLocation()
  const home = pathname === APP_ROUTES.home
  if (!home && !surfaceAt(pathname)) return null
  const route = resolveSeoRoute(pathname)
  return <h1 className="seo-heading">{home ? `${SEO_CONFIG.siteName}: ${route.title}` : route.title}</h1>
}
