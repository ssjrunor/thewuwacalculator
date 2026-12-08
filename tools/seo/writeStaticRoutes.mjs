/*
  Author: Runor Ewhro
  description: vite builds this app as a single-page bundle, so every address starts from the same html shell. this
               script gives each page its own html after the client build: its title, description, canonical, social
               preview and structured data (from src/shared/lib/seoGraph.ts, the resolver the app uses), and a
               readable body for crawlers, link previews and readers without javascript, which the app replaces when
               it mounts. it also writes the sitemap, robots.txt, llms.txt and llms-full.txt.

               pages are written as <path>.html, never <path>/index.html: the asset host serves /modulation from
               modulation.html, and would redirect /modulation to /modulation/ for a folder index.

               --noindex (the beta build) marks every page noindex, sends X-Robots-Tag through _headers, and writes a
               robots.txt with no sitemap in place of the discovery files, so the beta host stays out of search.

               --sync-public (npm run seo:sync) also refreshes the committed files: the board and docs index the app
               imports (src/shared/lib/seoExtras.generated.json), each board's 1200x630 preview image, the public
               discovery files and index.html's head.
*/

import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { absoluteUrl, buildStructuredData, resolveRoute } from '../../src/shared/lib/seoGraph.ts'
import { docTopics } from '../../src/data/content/docsContent.ts'
import { gdCtgr } from '../../src/data/content/guidesContent.ts'
import { curChngEnts } from '../../src/data/content/changelogEntries.ts'
import { NOT_AFFILIATED, TOOLS, boardPage, docTopicSeo, pages } from './pageContent.mjs'

const root = process.cwd()
const publicDir = path.join(root, 'public')
const distDir = path.join(root, 'dist')
const extrasPath = path.join(root, 'src/shared/lib/seoExtras.generated.json')
const syncPublic = process.argv.includes('--sync-public')
const noindex = process.argv.includes('--noindex')

const config = JSON.parse(fs.readFileSync(path.join(root, 'src/shared/lib/seoRoutes.json'), 'utf8'))
const catalog = JSON.parse(fs.readFileSync(path.join(publicDir, 'data/live/resonators/catalog.json'), 'utf8'))
const boardArt = JSON.parse(fs.readFileSync(path.join(root, 'src/modules/leaderboard/model/boardArt.generated.json'), 'utf8'))

// html

function escapeAttr(value) {
  return String(value).replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
}

function escapeText(value) {
  return String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
}

const slugify = (value) => value.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')

const today = new Date().toISOString().slice(0, 10)

function gitDate(...files) {
  try {
    const out = execFileSync('git', ['log', '-1', '--format=%cs', '--', ...files], { cwd: root, encoding: 'utf8' }).trim()
    return out || today
  } catch {
    return today
  }
}

// boards: one per resonator, the rovers of one element sharing the lower id and a shared slug

const ROVER = /^Rover:\s*/

function boardName(name) {
  if (ROVER.test(name)) return `${name.replace(ROVER, '')} Rover`
  return name.replace(/:\s*/g, ' ')
}

function socialArtFor(id, isRover) {
  const key = isRover ? 'rover' : id
  const art = boardArt[key]
  if (!art) return null
  return { key, width: art[0], height: art[1], x: art[2], y: art[3], src: path.join(publicDir, `assets/game/resonators/art/${key}-full.webp`) }
}

function collectBoards() {
  const boards = {}
  const sorted = [...catalog].sort((a, b) => a.id.localeCompare(b.id))
  for (const resonator of sorted) {
    const isRover = ROVER.test(resonator.name)
    const slug = isRover ? `rover-${resonator.attribute}` : slugify(resonator.name)
    if (Object.values(boards).some((board) => board.slug === slug)) continue
    const art = socialArtFor(resonator.id, isRover)
    boards[resonator.id] = {
      id: resonator.id,
      slug,
      name: boardName(resonator.name),
      attribute: resonator.attribute,
      rarity: resonator.rarity,
      ...(art ? { image: `/assets/app/social/boards/${art.key}.jpg`, imageWidth: 1200, imageHeight: 630 } : {}),
    }
  }
  return boards
}

async function writeBoardImages(boards) {
  const { default: sharp } = await import('sharp')
  const outDir = path.join(publicDir, 'assets/app/social/boards')
  fs.mkdirSync(outDir, { recursive: true })
  const done = new Set()
  for (const board of Object.values(boards)) {
    const art = socialArtFor(board.id, board.slug.startsWith('rover-'))
    if (!art || done.has(art.key)) continue
    done.add(art.key)
    const out = path.join(outDir, `${art.key}.jpg`)
    if (fs.existsSync(out) || !fs.existsSync(art.src)) continue
    const source = sharp(art.src)
    const meta = await source.metadata()
    const scale = Math.max(1200 / meta.width, 630 / meta.height)
    const w = Math.round(meta.width * scale)
    const h = Math.round(meta.height * scale)
    const left = Math.min(Math.max(Math.round(art.x * w - 600), 0), w - 1200)
    // keep the head in the upper third
    const top = Math.min(Math.max(Math.round(art.y * h - 630 / 3), 0), h - 630)
    await sharp(art.src).resize(w, h).extract({ left, top, width: 1200, height: 630 })
      .jpeg({ quality: 82, mozjpeg: true }).toFile(out)
  }
}

function readExtras() {
  const boards = syncPublic || !fs.existsSync(extrasPath)
    ? collectBoards()
    : JSON.parse(fs.readFileSync(extrasPath, 'utf8')).boards
  const docs = docTopics.map((topic) => ({
    id: topic.id,
    title: docTopicSeo[topic.id]?.title ?? topic.title,
    description: docTopicSeo[topic.id]?.description ?? topic.abstract,
  }))
  const missing = catalog.filter((r) => !ROVER.test(r.name) && !boards[r.id])
  if (missing.length) console.warn(`[seo] boards missing from seoExtras.generated.json: ${missing.map((r) => r.name).join(', ')}. run npm run seo:sync`)
  return { boards, docTopics: docs }
}

// readable page bodies

const link = (href, text) => `<a href="${escapeAttr(href)}">${escapeText(text)}</a>`
const p = (text) => `<p>${escapeText(text)}</p>`
const list = (items) => `<ul>${items.map((item) => `<li>${item}</li>`).join('')}</ul>`

function renderFaq(faq) {
  if (!faq?.length) return ''
  return `<section><h2>Frequently asked questions</h2>${faq.map(([q, a]) => `<h3>${escapeText(q)}</h3>${p(a)}`).join('')}</section>`
}

function renderSections(sections = []) {
  return sections.map((section) => [
    '<section>',
    `<h2>${escapeText(section.h2)}</h2>`,
    ...(section.p ?? []).map(p),
    section.list ? list(section.list.map(escapeText)) : '',
    section.links?.length ? list(section.links.map(([text, href]) => link(href, text))) : '',
    '</section>',
  ].join('')).join('')
}

function renderDocBlock(block) {
  if (block.type === 'prose') return block.text.map(p).join('')
  if (block.type === 'formula') {
    return `<figure><figcaption>${escapeText(block.caption)} ${escapeText(block.title)}</figcaption><pre><code>${escapeText(block.lines.join('\n'))}</code></pre></figure>`
  }
  if (block.type === 'table') {
    const head = `<tr>${block.columns.map((c) => `<th>${escapeText(c)}</th>`).join('')}</tr>`
    const rows = block.rows.map((row) => `<tr>${row.map((c) => `<td>${escapeText(c)}</td>`).join('')}</tr>`).join('')
    return `<table><thead>${head}</thead><tbody>${rows}</tbody></table>`
  }
  return p(`${block.title}: a live table in the app.`)
}

function renderDocTopic(topic) {
  return topic.sections.map((section) => (
    `<section id="${escapeAttr(section.id)}"><h2>${escapeText(section.title)}</h2>${section.blocks.map(renderDocBlock).join('')}</section>`
  )).join('')
}

function renderGuideBlock(block) {
  switch (block.type) {
    case 'paragraph': return block.text.map(p).join('')
    case 'bullets':
    case 'warningList': return list(block.items.map(escapeText))
    case 'note': return p(block.text)
    case 'definitions': return `<dl>${block.items.map((i) => `<dt>${escapeText(i.term)}</dt><dd>${escapeText(i.description)}</dd>`).join('')}</dl>`
    case 'steps': return `<ol>${block.items.map((i) => `<li><strong>${escapeText(i.title)}</strong>: ${escapeText(i.description)}</li>`).join('')}</ol>`
    case 'example': return `<h4>${escapeText(block.title)}</h4>${[...block.setup, ...block.observation, ...block.takeaway].map(p).join('')}`
    case 'comparison': return `<table><thead><tr><th></th><th>${escapeText(block.leftLabel)}</th><th>${escapeText(block.rightLabel)}</th></tr></thead><tbody>${block.rows.map((r) => `<tr><th>${escapeText(r.label)}</th><td>${escapeText(r.left)}</td><td>${escapeText(r.right)}</td></tr>`).join('')}</tbody></table>`
    case 'statTable': return `<table><thead><tr><th>Stat</th><th>Structure</th><th>Meaning</th><th>Where</th></tr></thead><tbody>${block.rows.map((r) => `<tr><td>${escapeText(r.stat)}</td><td>${escapeText(r.structure)}</td><td>${escapeText(r.meaning)}</td><td>${escapeText(r.surfaces)}</td></tr>`).join('')}</tbody></table>`
    case 'image': return `<figure><img src="${escapeAttr(block.src)}" alt="${escapeAttr(block.alt)}" loading="lazy"><figcaption>${escapeText(block.caption)}</figcaption></figure>`
    case 'plate': return `<figure><img src="/assets/app/guides/${escapeAttr(block.shot)}.webp" alt="${escapeAttr(block.alt)}" width="${block.width}" height="${block.height}" loading="lazy"><figcaption><ol>${block.steps.map((s) => `<li><strong>${escapeText(s.title)}</strong>: ${escapeText(s.description)}</li>`).join('')}</ol></figcaption></figure>`
    default: return ''
  }
}

function renderGuides() {
  return gdCtgr.map((category) => [
    `<section id="${escapeAttr(category.id)}"><h2>${escapeText(category.title)}</h2>${p(category.summary)}`,
    ...category.articles.map((article) => [
      `<article id="${escapeAttr(`${category.id}-${article.id}`)}"><h3>${escapeText(article.title)}</h3>${p(article.summary)}`,
      ...article.sections.map((section) => `<h4>${escapeText(section.title)}</h4>${section.blocks.map(renderGuideBlock).join('')}`),
      '</article>',
    ].join('')),
    '</section>',
  ].join('')).join('')
}

const stripHtml = (html) => html.replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&nbsp;/g, ' ')
  .split('\n').map((line) => line.trim()).filter(Boolean)

function changelogDate(text) {
  const [d, m, y] = text.split('/').map(Number)
  return new Date(Date.UTC(y, m - 1, d))
}

function recentChanges(count) {
  return [...curChngEnts].sort((a, b) => changelogDate(b.date) - changelogDate(a.date)).slice(0, count)
}

function renderChangelog() {
  return recentChanges(12).map((entry) => {
    const iso = changelogDate(entry.date).toISOString().slice(0, 10)
    const title = entry.whatsNew?.title ?? entry.shortDesc ?? 'Update'
    const lines = entry.entries.flatMap((e) => stripHtml(e.content))
    return `<article><h2><time datetime="${iso}">${iso}</time> ${escapeText(title)}</h2>${lines.map(p).join('')}</article>`
  }).join('')
}

function boardsByName(boards) {
  return Object.values(boards).sort((a, b) => a.name.localeCompare(b.name))
}

function renderBody(route, extras) {
  const content = route.board
    ? boardPage(route.board, boardsByName(extras.boards).filter((b) => b.attribute === route.board.attribute && b.id !== route.board.id))
    : route.docTopic ? null : pages[route.path] ?? null
  const topic = route.docTopic ? docTopics.find((t) => t.id === route.docTopic.id) : null
  const h1 = topic ? route.title : content?.h1 ?? route.title
  const lead = topic ? [route.description, topic.abstract] : content?.lead ?? [route.description]

  const parts = [`<h1>${escapeText(h1)}</h1>`, ...lead.map(p)]
  if (content?.toolList) parts.push(`<section><h2>Tools</h2>${list(TOOLS.map((t) => `${link(t.href, t.name)}: ${escapeText(t.text)}`))}</section>`)
  parts.push(renderSections(content?.sections))
  if (content?.boardList || content?.resonatorList) {
    parts.push(`<section><h2>${content.resonatorList ? 'Resonator leaderboards' : 'Every board'}</h2>${list(boardsByName(extras.boards).map((b) => link(`/leaderboard/${b.slug}`, `${b.name} leaderboard`)))}</section>`)
  }
  if (content?.docList) {
    parts.push(`<section><h2>Topics</h2>${list(extras.docTopics.map((t) => `${link(`/docs/${t.id}`, t.title)}: ${escapeText(t.description)}`))}</section>`)
  }
  if (topic) parts.push(renderDocTopic(topic))
  if (content?.guides) parts.push(renderGuides())
  if (content?.changelog) parts.push(renderChangelog())
  parts.push(renderFaq(content?.faq))

  const crumbs = route.crumbs.length > 1
    ? `<nav aria-label="Breadcrumb"><ol>${route.crumbs.map((c) => `<li>${link(c.path, c.name)}</li>`).join('')}</ol></nav>`
    : ''
  const nav = `<nav aria-label="Main">${list([
    link('/', config.siteName),
    ...TOOLS.map((t) => link(t.href, t.name.split(':')[0])),
    link('/changelog', 'Changelog'),
  ])}</nav>`
  const footer = `<footer>${p(NOT_AFFILIATED)}${list([link('/privacy', 'Privacy Policy'), link('/terms', 'Terms of Service'), ...config.sameAs.map((url) => link(url, new URL(url).hostname.replace(/^www\./, '')))])}</footer>`

  return `<div data-seo-static><header>${nav}</header><main>${crumbs}<article>${parts.join('')}</article></main>${footer}</div>`
}

// structured data a page adds to the site's graph

function extraGraph(route, extras) {
  const content = route.board || route.docTopic ? (route.board ? boardPage(route.board, []) : null) : pages[route.path]
  const nodes = []
  if (content?.faq?.length) {
    nodes.push({
      '@type': 'FAQPage',
      '@id': `${route.canonicalUrl}#faq`,
      isPartOf: { '@id': `${route.canonicalUrl}#webpage` },
      mainEntity: content.faq.map(([q, a]) => ({ '@type': 'Question', name: q, acceptedAnswer: { '@type': 'Answer', text: a } })),
    })
  }
  if (content?.boardList) {
    nodes.push({
      '@type': 'ItemList',
      '@id': `${route.canonicalUrl}#boards`,
      name: 'Wuthering Waves character leaderboards',
      itemListElement: boardsByName(extras.boards).map((b, i) => ({
        '@type': 'ListItem', position: i + 1, name: `${b.name} leaderboard`, url: absoluteUrl(config, `/leaderboard/${b.slug}`),
      })),
    })
  }
  if (content?.toolList) {
    nodes.push({
      '@type': 'ItemList',
      '@id': `${route.canonicalUrl}#tools`,
      name: `${config.siteName} tools`,
      itemListElement: TOOLS.map((t, i) => ({ '@type': 'ListItem', position: i + 1, name: t.name, url: absoluteUrl(config, t.href) })),
    })
  }
  return nodes
}

// head

function upsertHeadTag(html, matcher, replacement) {
  if (matcher.test(html)) return html.replace(matcher, replacement)
  return html.replace(/<title>/i, `${replacement}\n    $&`)
}

const removeHeadTag = (html, matcher) => html.replace(new RegExp(`\\n?\\s*${matcher.source}`, matcher.flags), '')

function setMetaName(html, name, content) {
  const matcher = new RegExp(`<meta\\s+name="${name}"\\s+content="[^"]*"\\s*/?>`, 'i')
  if (content === null) return removeHeadTag(html, matcher)
  return upsertHeadTag(html, matcher, `<meta name="${name}" content="${escapeAttr(content)}" />`)
}

function setMetaProperty(html, property, content) {
  const matcher = new RegExp(`<meta\\s+property="${property}"\\s+content="[^"]*"\\s*/?>`, 'i')
  if (content === null) return removeHeadTag(html, matcher)
  return upsertHeadTag(html, matcher, `<meta property="${property}" content="${escapeAttr(content)}" />`)
}

function htmlForRoute(baseHtml, route, extras, { body = true } = {}) {
  const graph = buildStructuredData(config, route)
  graph['@graph'].push(...extraGraph(route, extras))
  const json = JSON.stringify(graph).replaceAll('</', '<\\/')
  const robots = noindex ? 'noindex,nofollow' : route.indexable ? 'index,follow,max-image-preview:large,max-snippet:-1' : 'noindex,follow'

  let html = baseHtml
  html = html.replace(/<title>.*?<\/title>/s, `<title>${escapeText(route.fullTitle)}</title>`)
  html = setMetaName(html, 'description', route.description)
  html = setMetaName(html, 'robots', robots)
  html = setMetaName(html, 'theme-color', config.themeColor)
  html = setMetaName(html, 'category', null)
  html = setMetaName(html, 'classification', null)
  html = setMetaName(html, 'keywords', config.siteKeywords.join(', '))
  html = setMetaName(html, 'application-name', config.siteName)
  html = setMetaName(html, 'apple-mobile-web-app-title', config.siteName)
  html = setMetaName(html, 'author', config.author.name)
  html = upsertHeadTag(html, /<link\s+rel="canonical"\s+href="[^"]*"\s*\/?>/i, `<link rel="canonical" href="${escapeAttr(route.canonicalUrl)}" />`)
  html = setMetaProperty(html, 'og:type', route.docTopic ? 'article' : 'website')
  html = setMetaProperty(html, 'og:site_name', config.siteName)
  html = setMetaProperty(html, 'og:title', route.fullTitle)
  html = setMetaProperty(html, 'og:description', route.description)
  html = setMetaProperty(html, 'og:url', route.canonicalUrl)
  html = setMetaProperty(html, 'og:image', route.imageUrl)
  html = setMetaProperty(html, 'og:image:alt', route.imageAlt)
  html = setMetaProperty(html, 'og:image:width', route.imageWidth === null ? null : String(route.imageWidth))
  html = setMetaProperty(html, 'og:image:height', route.imageHeight === null ? null : String(route.imageHeight))
  html = setMetaProperty(html, 'og:locale', config.locale)
  html = setMetaName(html, 'twitter:card', 'summary_large_image')
  html = setMetaName(html, 'twitter:title', route.fullTitle)
  html = setMetaName(html, 'twitter:description', route.description)
  html = setMetaName(html, 'twitter:image', route.imageUrl)
  html = setMetaName(html, 'twitter:image:alt', route.imageAlt)
  html = upsertHeadTag(
    html,
    /<script\s+type="application\/ld\+json"\s+data-seo-id="app-route">.*?<\/script>/s,
    `<script type="application/ld+json" data-seo-id="app-route">${json}</script>`,
  )

  // the readable body sits inside #root, which the app clears when it mounts
  html = html.replace(/\n?\s*<noscript data-seo-route="[^"]*">.*?<\/noscript>/s, '')
  html = html.replace(/<div id="root">.*?<\/div><!--\/root-->|<div id="root"><\/div>/s,
    `<div id="root">${body ? renderBody(route, extras) : ''}</div><!--/root-->`)
  return html
}

// discovery files

function allRoutes(extras) {
  const resolve = (p) => resolveRoute(config, extras, p)
  return [
    ...config.routes.map((r) => resolve(r.path)),
    ...boardsByName(extras.boards).map((b) => resolve(`/leaderboard/${b.slug}`)),
    ...extras.docTopics.map((t) => resolve(`/docs/${t.id}`)),
  ]
}

function lastmodFor(route) {
  const latestRelease = changelogDate(recentChanges(1)[0]?.date ?? '01/01/2026').toISOString().slice(0, 10)
  if (route.path.startsWith('/leaderboard')) return today
  if (route.path.startsWith('/docs')) return gitDate('src/data/content/docsContent.ts', 'tools/seo/pageContent.mjs')
  if (route.path === '/guides') return gitDate('src/data/content/guidesContent.ts')
  if (route.path === '/privacy') return gitDate('src/modules/read/pages/PrivacyPolicyPage.tsx')
  if (route.path === '/terms') return gitDate('src/modules/read/pages/TermsOfServicePage.tsx')
  return latestRelease > today ? today : latestRelease
}

function buildSitemap(extras) {
  const configByPath = new Map(config.routes.map((r) => [r.path, r]))
  const urls = allRoutes(extras).filter((r) => r.indexable).map((route) => {
    const own = configByPath.get(route.path)
    const priority = own?.priority ?? (route.board ? '0.7' : '0.6')
    const changefreq = own?.changefreq ?? (route.board ? 'daily' : 'monthly')
    return [
      '  <url>',
      `    <loc>${escapeText(route.canonicalUrl)}</loc>`,
      `    <lastmod>${lastmodFor(route)}</lastmod>`,
      `    <changefreq>${changefreq}</changefreq>`,
      `    <priority>${priority}</priority>`,
      '    <image:image>',
      `      <image:loc>${escapeText(route.imageUrl)}</image:loc>`,
      '    </image:image>',
      '  </url>',
    ].join('\n')
  })
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">',
    ...urls,
    '</urlset>',
    '',
  ].join('\n')
}

// ai crawlers are named so a host-level default that blocks them does not read as the site's wish
const AI_AGENTS = [
  'GPTBot', 'OAI-SearchBot', 'ChatGPT-User', 'ClaudeBot', 'Claude-User', 'Claude-SearchBot', 'anthropic-ai',
  'PerplexityBot', 'Perplexity-User', 'Google-Extended', 'Applebot', 'Applebot-Extended', 'Bingbot', 'DuckAssistBot',
  'meta-externalagent', 'MistralAI-User', 'cohere-ai', 'YouBot', 'CCBot', 'Amazonbot',
]

const PRIVATE_PATHS = ['/api/', '/leaderboard/me', '/leaderboard/staff', '/reader.html']

function buildRobots() {
  const rules = ['Allow: /', ...PRIVATE_PATHS.map((p) => `Disallow: ${p}`)]
  return [
    `# ${config.siteName}: ${config.siteUrl}/`,
    '# search engines and ai assistants are welcome to read and cite every public page.',
    '# a plain-text map for language models: /llms.txt (summary) and /llms-full.txt (full docs and guides).',
    '',
    'User-agent: *',
    'Content-Signal: search=yes, ai-input=yes, ai-train=yes',
    ...rules,
    '',
    ...AI_AGENTS.map((agent) => `User-agent: ${agent}`),
    ...rules,
    '',
    `Sitemap: ${config.siteUrl}/sitemap.xml`,
    '',
  ].join('\n')
}

const md = (href, text) => `[${text}](${absoluteUrl(config, href)})`

function buildLlms(extras) {
  return [
    `# ${config.siteName}`,
    '',
    `> ${config.appDescription}`,
    '',
    `${config.siteName} (${config.siteUrl}) is written as one word, all lowercase. It runs in the browser and needs no account. ${NOT_AFFILIATED}`,
    '',
    '## Tools',
    '',
    ...TOOLS.map((t) => `- ${md(t.href, t.name)}: ${t.text}`),
    '',
    '## Docs',
    '',
    ...extras.docTopics.map((t) => `- ${md(`/docs/${t.id}`, t.title)}: ${t.description}`),
    `- ${md('/llms-full.txt', 'Full docs and guides as plain text')}`,
    '',
    '## Leaderboards',
    '',
    ...boardsByName(extras.boards).map((b) => `- ${md(`/leaderboard/${b.slug}`, `${b.name} leaderboard`)}: the best ${b.name} builds, ranked by build score`),
    '',
    '## Optional',
    '',
    `- ${md('/guides', 'Guides')}: how to use each page`,
    `- ${md('/changelog', 'Changelog')}: updates and Wuthering Waves patch support`,
    `- ${md('/privacy', 'Privacy Policy')}`,
    `- ${md('/terms', 'Terms of Service')}`,
    '',
  ].join('\n')
}

function docBlockText(block) {
  if (block.type === 'prose') return block.text.join('\n\n')
  if (block.type === 'formula') return `${block.caption} ${block.title}\n\n\`\`\`\n${block.lines.join('\n')}\n\`\`\``
  if (block.type === 'table') {
    return [`| ${block.columns.join(' | ')} |`, `|${block.columns.map(() => ' --- ').join('|')}|`, ...block.rows.map((r) => `| ${r.join(' | ')} |`)].join('\n')
  }
  return `${block.title}: a live table in the app.`
}

function guideBlockText(block) {
  switch (block.type) {
    case 'paragraph': return block.text.join('\n\n')
    case 'bullets':
    case 'warningList': return block.items.map((i) => `- ${i}`).join('\n')
    case 'note': return `> ${block.text}`
    case 'definitions': return block.items.map((i) => `- **${i.term}**: ${i.description}`).join('\n')
    case 'steps': return block.items.map((i, n) => `${n + 1}. **${i.title}**: ${i.description}`).join('\n')
    case 'example': return [`**${block.title}**`, ...block.setup, ...block.observation, ...block.takeaway].join('\n\n')
    case 'comparison': return block.rows.map((r) => `- ${r.label}: ${block.leftLabel} ${r.left}; ${block.rightLabel} ${r.right}`).join('\n')
    case 'statTable': return block.rows.map((r) => `- **${r.stat}** (${r.structure}): ${r.meaning}. ${r.surfaces}`).join('\n')
    case 'image': return `![${block.alt}](${absoluteUrl(config, block.src)})`
    case 'plate': return [`![${block.alt}](${absoluteUrl(config, `/assets/app/guides/${block.shot}.webp`)})`, ...block.steps.map((s, n) => `${n + 1}. **${s.title}**: ${s.description}`)].join('\n')
    default: return ''
  }
}

function buildLlmsFull(extras) {
  const out = [buildLlms(extras), '', '# Site pages', '']
  for (const route of config.routes) {
    const content = pages[route.path]
    if (!content || route.noindex) continue
    out.push(`## ${content.h1}`, '', `URL: ${absoluteUrl(config, route.path)}`, '', ...content.lead.flatMap((l) => [l, '']))
    for (const section of content.sections ?? []) {
      out.push(`### ${section.h2}`, '', ...(section.p ?? []).flatMap((l) => [l, '']), ...(section.list ?? []).map((l) => `- ${l}`), '')
    }
    for (const [q, a] of content.faq ?? []) out.push(`**${q}** ${a}`, '')
  }
  out.push('# Docs', '')
  for (const topic of docTopics) {
    const seo = extras.docTopics.find((t) => t.id === topic.id)
    out.push(`## ${seo?.title ?? topic.title}`, '', `URL: ${absoluteUrl(config, `/docs/${topic.id}`)}`, '', topic.abstract, '')
    for (const section of topic.sections) {
      out.push(`### ${section.title}`, '', ...section.blocks.map(docBlockText).flatMap((t) => [t, '']))
    }
  }
  out.push('# Guides', '')
  for (const category of gdCtgr) {
    out.push(`## ${category.title}`, '', `URL: ${absoluteUrl(config, `/guides?category=${category.id}`)}`, '', category.summary, '')
    for (const article of category.articles) {
      out.push(`### ${article.title}`, '', article.summary, '')
      for (const section of article.sections) {
        out.push(`#### ${section.title}`, '', ...section.blocks.map(guideBlockText).filter(Boolean).flatMap((t) => [t, '']))
      }
    }
  }
  return out.join('\n')
}

// output

function writeFile(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  fs.writeFileSync(filePath, content)
}

// a host kept out of search: crawlers may read it, so they see each page's noindex
function writeUnlisted(dir) {
  for (const name of ['sitemap.xml', 'llms.txt', 'llms-full.txt']) fs.rmSync(path.join(dir, name), { force: true })
  writeFile(path.join(dir, 'robots.txt'), ['# a preview host: every page is noindex. the site is ' + config.siteUrl + '/', '',
    'User-agent: *', 'Allow: /', ''].join('\n'))
  fs.appendFileSync(path.join(dir, '_headers'), '\n/*\n  X-Robots-Tag: noindex, nofollow\n')
}

function writeDiscovery(dir, extras) {
  writeFile(path.join(dir, 'sitemap.xml'), buildSitemap(extras))
  writeFile(path.join(dir, 'robots.txt'), buildRobots())
  writeFile(path.join(dir, 'llms.txt'), buildLlms(extras))
  writeFile(path.join(dir, 'llms-full.txt'), buildLlmsFull(extras))
}

const extras = readExtras()

if (syncPublic) {
  await writeBoardImages(extras.boards)
  writeFile(extrasPath, `${JSON.stringify(extras, null, 2)}\n`)
  writeDiscovery(publicDir, extras)
  const sourceIndexPath = path.join(root, 'index.html')
  const sourceIndex = fs.readFileSync(sourceIndexPath, 'utf8')
  // the source shell has an empty root; the build writes each page's body
  writeFile(sourceIndexPath, htmlForRoute(sourceIndex, resolveRoute(config, extras, '/'), extras, { body: false }))
}

if (fs.existsSync(path.join(distDir, 'index.html'))) {
  if (noindex) writeUnlisted(distDir)
  else writeDiscovery(distDir, extras)
  const indexPath = path.join(distDir, 'index.html')
  const baseHtml = fs.readFileSync(indexPath, 'utf8')
  let written = 0
  for (const route of allRoutes(extras)) {
    const file = route.path === '/' ? indexPath : path.join(distDir, `${route.path.replace(/^\/+/, '')}.html`)
    writeFile(file, htmlForRoute(baseHtml, route, extras))
    written += 1
  }
  console.log(noindex ? `[seo] wrote ${written} noindex pages and robots.txt` : `[seo] wrote ${written} pages, sitemap.xml, robots.txt, llms.txt and llms-full.txt`)
}
