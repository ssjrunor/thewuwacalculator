/*
  Author: Runor Ewhro
  description: resolves a path to its page identity (title, description, canonical, image, robots) and builds its
               structured data. it has no imports, because the app and the build's static page writer
               (tools/seo/writeStaticRoutes.mjs) both load it.
*/

export interface SeoRoute {
  path: string
  title: string
  description: string
  priority: string
  changefreq?: string
  socialImage?: string
  socialImageAlt?: string
  // a crumb name shorter than the title
  crumb?: string
  // the page's parent route, for the breadcrumb trail
  parent?: string
  // the schema.org type of the page itself
  pageType?: string
  // the page is reachable and not indexed
  noindex?: boolean
}

export interface SeoBoard {
  id: string
  slug: string
  name: string
  attribute: string
  rarity: number
}

export interface SeoDocTopic {
  id: string
  title: string
  description: string
}

export interface SeoConfig {
  siteUrl: string
  siteName: string
  homeTitle: string
  alternateNames: string[]
  defaultDescription: string
  appDescription: string
  siteCategory: string
  siteKeywords: string[]
  socialImage: string
  socialImageAlt: string
  logo: string
  themeColor: string
  locale: string
  sameAs: string[]
  author: { name: string; url: string; sameAs: string[] }
  featureList: string[]
  game: { name: string; url: string; sameAs: string[] }
  routes: SeoRoute[]
}

export interface SeoExtras {
  boards: Record<string, SeoBoard>
  docTopics: SeoDocTopic[]
}

export interface ResolvedSeoRoute {
  path: string
  title: string
  fullTitle: string
  description: string
  canonicalUrl: string
  // set only for a page with its own picture
  imageUrl: string | null
  imageAlt: string | null
  imageWidth: number | null
  imageHeight: number | null
  indexable: boolean
  pageType: string
  crumbs: Array<{ name: string; path: string }>
  board: SeoBoard | null
  docTopic: SeoDocTopic | null
}

const LEADERBOARD = '/leaderboard'
const DOCS = '/docs'

// a path on the site as an absolute url; absolute urls are returned as they are
export function absoluteUrl(config: SeoConfig, path: string): string {
  if (/^https?:\/\//i.test(path)) return path
  return `${config.siteUrl}${path.startsWith('/') ? path : `/${path}`}`
}

// a pathname without trailing slashes, '/' for the root
export function normalizePath(pathname: string): string {
  if (pathname === '/' || pathname === '') return '/'
  return pathname.replace(/\/+$/, '') || '/'
}

// the board a leaderboard path segment names by its slug
export function boardForSegment(boards: Record<string, SeoBoard>, segment: string): SeoBoard | null {
  return Object.values(boards).find((board) => board.slug === segment) ?? null
}

export const boardTitle = (board: SeoBoard) => `${board.name} Leaderboard`

export const boardDescription = (board: SeoBoard) => `The best ${board.name} builds, ranked by damage.`

// the composed preview pictures (1200x630): the site worker draws a board's from its current standings, and the build
// draws a docs topic's (tools/og)
export const boardImagePath = (board: SeoBoard) => `/og/board/${board.slug}.png`
export const docTopicImagePath = (topic: SeoDocTopic) => `/assets/og/docs/${topic.id}.png`

// the breadcrumb trail to `path`, root first, walking each route's parent (the root when none is set); the root
// crumb is the site name
function crumbsFor(config: SeoConfig, path: string, title: string, crumb?: string) {
  const byPath = new Map(config.routes.map((route) => [route.path, route]))
  const trail: Array<{ name: string; path: string }> = []
  let at: SeoRoute | undefined = byPath.get(path)
  const seen = new Set<string>()
  let name = crumb ?? at?.crumb ?? title
  let current = path
  while (!seen.has(current)) {
    seen.add(current)
    trail.unshift({ name, path: current })
    const parent: string | undefined = at?.parent ?? (current === '/' ? undefined : '/')
    if (!parent) break
    at = byPath.get(parent)
    name = at?.crumb ?? at?.title ?? config.siteName
    current = parent
  }
  if (trail[0]?.path === '/') trail[0].name = config.siteName
  return trail
}

// completes a resolved route with its full title, canonical and image urls, and breadcrumbs; a route under a parent
// outside the config (a board, a docs topic) continues that parent's trail
function finish(
  config: SeoConfig,
  base: Omit<ResolvedSeoRoute, 'fullTitle' | 'canonicalUrl' | 'imageUrl' | 'crumbs'> & { image: string | null; crumb?: string; parent?: string },
): ResolvedSeoRoute {
  const { image, crumb, parent, ...rest } = base
  // append the app's name to a title that does not contain it
  const fullTitle = rest.path === '/' ? config.homeTitle
    : rest.title.includes(config.siteName) ? rest.title : `${rest.title} | ${config.siteName}`
  let crumbs = crumbsFor(config, rest.path, rest.title, crumb)
  if (parent && crumbs.length < 3) {
    crumbs = [...crumbsFor(config, parent, parent), { name: crumb ?? rest.title, path: rest.path }]
  }
  return {
    ...rest,
    fullTitle,
    canonicalUrl: absoluteUrl(config, rest.path === '/' ? '/' : rest.path),
    imageUrl: image ? absoluteUrl(config, image) : null,
    imageAlt: image ? rest.imageAlt : null,
    imageWidth: image ? rest.imageWidth : null,
    imageHeight: image ? rest.imageHeight : null,
    crumbs,
  }
}

// a path's page identity: known routes from the config, leaderboard boards and docs topics from the extras, and any
// other path as reachable and not indexed
export function resolveRoute(config: SeoConfig, extras: SeoExtras, pathname: string): ResolvedSeoRoute {
  const path = normalizePath(pathname)
  const route = config.routes.find((r) => r.path === path)

  if (route) {
    return finish(config, {
      path: route.path,
      title: route.title,
      description: route.description,
      image: route.socialImage ?? null,
      imageAlt: route.socialImageAlt ?? null,
      imageWidth: 1200,
      imageHeight: 630,
      indexable: !route.noindex,
      pageType: route.pageType ?? 'WebPage',
      crumb: route.crumb,
      parent: route.parent,
      board: null,
      docTopic: null,
    })
  }

  const parts = path.split('/').filter(Boolean)

  if (`/${parts[0]}` === LEADERBOARD && parts.length === 2) {
    const board = boardForSegment(extras.boards, parts[1])
    if (board) {
      return finish(config, {
        path: `${LEADERBOARD}/${board.slug}`,
        title: boardTitle(board),
        description: boardDescription(board),
        image: boardImagePath(board),
        imageAlt: `${board.name} leaderboard`,
        imageWidth: 1200,
        imageHeight: 630,
        indexable: true,
        pageType: 'CollectionPage',
        crumb: board.name,
        parent: `${LEADERBOARD}/boards`,
        board,
        docTopic: null,
      })
    }
  }

  if (`/${parts[0]}` === DOCS && parts.length === 2) {
    const topic = extras.docTopics.find((t) => t.id === parts[1])
    if (topic) {
      return finish(config, {
        path: `${DOCS}/${topic.id}`,
        title: topic.title,
        description: topic.description,
        image: docTopicImagePath(topic),
        imageAlt: topic.title,
        imageWidth: 1200,
        imageHeight: 630,
        indexable: true,
        pageType: 'TechArticle',
        crumb: topic.title,
        parent: DOCS,
        board: null,
        docTopic: topic,
      })
    }
  }

  // player profiles and other leaderboard pages share the leaderboard's text without an index entry or picture; the
  // site worker sets a player's or build's own
  const inLeaderboard = `/${parts[0]}` === LEADERBOARD
  const lb = config.routes.find((r) => r.path === LEADERBOARD)
  return finish(config, {
    path,
    title: inLeaderboard && lb ? lb.title : config.homeTitle,
    description: inLeaderboard && lb ? lb.description : config.defaultDescription,
    image: null,
    imageAlt: null,
    imageWidth: 1200,
    imageHeight: 630,
    indexable: false,
    pageType: 'WebPage',
    board: null,
    docTopic: null,
  })
}

// every page's structured data: the site, the app and its maker, then this page with its breadcrumb trail
export function buildStructuredData(config: SeoConfig, route: ResolvedSeoRoute) {
  const site = config.siteUrl
  const id = (fragment: string) => `${site}/#${fragment}`
  const pageId = `${route.canonicalUrl}#webpage`
  const game = {
    '@type': 'VideoGame',
    '@id': id('game'),
    name: config.game.name,
    url: config.game.url,
    sameAs: config.game.sameAs,
  }

  const page: Record<string, unknown> = {
    '@type': route.pageType === 'TechArticle' ? 'WebPage' : route.pageType,
    '@id': pageId,
    url: route.canonicalUrl,
    name: route.title,
    headline: route.title,
    description: route.description,
    isPartOf: { '@id': id('website') },
    about: [{ '@id': id('app') }, { '@id': id('game') }],
    ...(route.imageUrl ? { primaryImageOfPage: { '@type': 'ImageObject', url: route.imageUrl } } : {}),
    breadcrumb: { '@id': `${route.canonicalUrl}#breadcrumb` },
    inLanguage: 'en',
  }
  if (route.path === '/') page.mainEntity = { '@id': id('app') }

  const graph: Array<Record<string, unknown>> = [
    {
      '@type': 'WebSite',
      '@id': id('website'),
      url: `${site}/`,
      name: config.siteName,
      alternateName: config.alternateNames,
      description: config.defaultDescription,
      publisher: { '@id': id('organization') },
      inLanguage: 'en',
    },
    {
      '@type': 'Organization',
      '@id': id('organization'),
      name: config.siteName,
      alternateName: config.alternateNames,
      url: `${site}/`,
      logo: { '@type': 'ImageObject', url: absoluteUrl(config, config.logo), width: 512, height: 512 },
      sameAs: config.sameAs,
      founder: { '@id': id('developer') },
    },
    {
      '@type': 'Person',
      '@id': id('developer'),
      name: config.author.name,
      url: config.author.url,
      sameAs: config.author.sameAs,
    },
    {
      '@type': 'WebApplication',
      '@id': id('app'),
      name: config.siteName,
      alternateName: config.alternateNames,
      url: `${site}/`,
      description: config.appDescription,
      applicationCategory: 'GameApplication',
      applicationSubCategory: 'Damage calculator, Echo optimizer and build leaderboard for Wuthering Waves',
      operatingSystem: 'Any',
      browserRequirements: 'Requires JavaScript',
      image: absoluteUrl(config, config.socialImage),
      screenshot: absoluteUrl(config, config.socialImage),
      featureList: config.featureList,
      keywords: config.siteKeywords.join(', '),
      isAccessibleForFree: true,
      offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' },
      author: { '@id': id('developer') },
      publisher: { '@id': id('organization') },
      about: { '@id': id('game') },
      isPartOf: { '@id': id('website') },
      inLanguage: 'en',
    },
    game,
    page,
    {
      '@type': 'BreadcrumbList',
      '@id': `${route.canonicalUrl}#breadcrumb`,
      itemListElement: route.crumbs.map((crumb, index) => ({
        '@type': 'ListItem',
        position: index + 1,
        name: crumb.name,
        item: absoluteUrl(config, crumb.path),
      })),
    },
  ]

  if (route.docTopic) {
    graph.push({
      '@type': 'TechArticle',
      '@id': `${route.canonicalUrl}#article`,
      headline: route.title,
      description: route.description,
      url: route.canonicalUrl,
      mainEntityOfPage: { '@id': pageId },
      author: { '@id': id('developer') },
      publisher: { '@id': id('organization') },
      about: { '@id': id('game') },
      ...(route.imageUrl ? { image: route.imageUrl } : {}),
      proficiencyLevel: 'Expert',
      inLanguage: 'en',
    })
  }

  if (route.board) {
    graph.push({
      '@type': 'Thing',
      '@id': `${route.canonicalUrl}#resonator`,
      name: route.board.name,
      description: `${route.board.name}, a ${route.board.rarity}-star ${capitalize(route.board.attribute)} Resonator in Wuthering Waves.`,
      isPartOf: { '@id': id('game') },
    })
    page.about = [{ '@id': `${route.canonicalUrl}#resonator` }, { '@id': id('game') }]
  }

  return { '@context': 'https://schema.org', '@graph': graph }
}

function capitalize(value: string): string {
  return value ? value[0].toUpperCase() + value.slice(1) : value
}
