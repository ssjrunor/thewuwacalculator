/*
  Author: Runor Ewhro
  description: synchronizes route-specific seo metadata for the client-routed
               app shell.
*/

import { useEffect } from 'react'
import { useLocation } from 'react-router-dom'
import { buildStructuredData, resolveSeoRoute, SEO_CONFIG } from '@/shared/lib/seoMetadata'

function upsertMetaByName(name: string, content: string | null): void {
  let el = document.head.querySelector<HTMLMetaElement>(`meta[name="${name}"]`)
  if (content === null) { el?.remove(); return }
  if (!el) {
    el = document.createElement('meta')
    el.setAttribute('name', name)
    document.head.appendChild(el)
  }
  el.setAttribute('content', content)
}

function upsertMetaByProperty(property: string, content: string | null): void {
  let el = document.head.querySelector<HTMLMetaElement>(`meta[property="${property}"]`)
  if (content === null) { el?.remove(); return }
  if (!el) {
    el = document.createElement('meta')
    el.setAttribute('property', property)
    document.head.appendChild(el)
  }
  el.setAttribute('content', content)
}

function upsertLink(rel: string, href: string): void {
  let el = document.head.querySelector<HTMLLinkElement>(`link[rel="${rel}"]`)
  if (!el) {
    el = document.createElement('link')
    el.setAttribute('rel', rel)
    document.head.appendChild(el)
  }
  el.setAttribute('href', href)
}

function upsertJsonLd(id: string, data: unknown): void {
  let el = document.head.querySelector<HTMLScriptElement>(`script[type="application/ld+json"][data-seo-id="${id}"]`)
  if (!el) {
    el = document.createElement('script')
    el.setAttribute('type', 'application/ld+json')
    el.setAttribute('data-seo-id', id)
    document.head.appendChild(el)
  }
  el.textContent = JSON.stringify(data)
}

export function useSeoMeta() {
  const location = useLocation()

  useEffect(() => {
    if (typeof document === 'undefined') return

    const route = resolveSeoRoute(location.pathname)
    const robots = route.indexable ? 'index,follow,max-image-preview:large,max-snippet:-1' : 'noindex,follow'
    const width = route.imageWidth === null ? null : String(route.imageWidth)
    const height = route.imageHeight === null ? null : String(route.imageHeight)

    document.title = route.fullTitle
    upsertMetaByName('description', route.description)
    upsertMetaByName('robots', robots)
    upsertMetaByName('theme-color', SEO_CONFIG.themeColor)

    upsertLink('canonical', route.canonicalUrl)

    upsertMetaByProperty('og:type', route.docTopic ? 'article' : 'website')
    upsertMetaByProperty('og:site_name', SEO_CONFIG.siteName)
    upsertMetaByProperty('og:title', route.fullTitle)
    upsertMetaByProperty('og:description', route.description)
    upsertMetaByProperty('og:url', route.canonicalUrl)
    upsertMetaByProperty('og:image', route.imageUrl)
    upsertMetaByProperty('og:image:alt', route.imageAlt)
    upsertMetaByProperty('og:image:width', width)
    upsertMetaByProperty('og:image:height', height)
    upsertMetaByProperty('og:locale', SEO_CONFIG.locale)

    upsertMetaByName('twitter:card', route.imageUrl ? 'summary_large_image' : 'summary')
    upsertMetaByName('twitter:title', route.fullTitle)
    upsertMetaByName('twitter:description', route.description)
    upsertMetaByName('twitter:image', route.imageUrl)
    upsertMetaByName('twitter:image:alt', route.imageAlt)

    upsertJsonLd('app-route', buildStructuredData(route))
  }, [location.pathname])
}
