/*
  Author: Runor Ewhro
  description: rewrites a built page's head for a shared build, player or rotation at the edge, so its link preview
               describes it; the structured data and readable body are unchanged.
*/

export interface PageImage {
  url: string
  alt: string
  width: number
  height: number
}

export interface PageIdentity {
  title: string
  description: string
  url: string
  // none removes the page's picture tags
  image: PageImage | null
  // the link preview's edge colour (discord reads theme-color)
  color?: string
  type?: 'profile' | 'website'
}

export function escapeAttr(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
}

const IMAGE_TAGS = /\s*<meta\s+(?:name|property)="(?:og:image(?::[a-z]+)?|twitter:image(?::alt)?|twitter:card)"\s+content="[^"]*"\s*\/?>/gi

export function rewriteHead(html: string, page: PageIdentity): string {
  const title = escapeAttr(page.title)
  const description = escapeAttr(page.description)
  // escape $, which replacement strings read as a pattern
  const literal = (value: string) => value.replaceAll('$', '$$$$')
  const set = (pattern: RegExp, value: string) => { html = html.replace(pattern, value) }
  const meta = (keys: string, value: string) =>
    set(new RegExp(`(<meta\\s+(?:name|property)="(?:${keys})"\\s+content=")[^"]*"`, 'gi'), `$1${literal(value)}"`)
  set(/<title>.*?<\/title>/s, `<title>${literal(title)}</title>`)
  meta('description|og:description|twitter:description', description)
  meta('og:title|twitter:title', title)
  meta('og:url', escapeAttr(page.url))
  set(/(<link\s+rel="canonical"\s+href=")[^"]*"/i, `$1${literal(escapeAttr(page.url))}"`)
  // a shared build, player or rotation is not indexed
  meta('robots', 'noindex,follow')
  meta('og:type', page.type ?? 'website')
  if (page.color) meta('theme-color', escapeAttr(page.color))

  // replace the built page's picture tags with this page's
  html = html.replace(IMAGE_TAGS, '')
  const image = page.image
  const tags = image
    ? [
        `<meta property="og:image" content="${escapeAttr(image.url)}" />`,
        `<meta property="og:image:width" content="${image.width}" />`,
        `<meta property="og:image:height" content="${image.height}" />`,
        `<meta property="og:image:alt" content="${escapeAttr(image.alt)}" />`,
        '<meta name="twitter:card" content="summary_large_image" />',
        `<meta name="twitter:image" content="${escapeAttr(image.url)}" />`,
        `<meta name="twitter:image:alt" content="${escapeAttr(image.alt)}" />`,
      ]
    : ['<meta name="twitter:card" content="summary" />']
  return html.replace(/<\/head>/i, `    ${literal(tags.join('\n    '))}\n  </head>`)
}

// a page response with its head rewritten; a response that is not html is returned unchanged
export async function withIdentity(page: Response, identity: PageIdentity | null): Promise<Response> {
  if (!identity || !page.ok || !page.headers.get('content-type')?.includes('text/html')) return page
  const html = rewriteHead(await page.text(), identity)
  const headers = new Headers(page.headers)
  headers.delete('content-length')
  headers.delete('etag')
  headers.set('cache-control', 'public, max-age=0, must-revalidate')
  return new Response(html, { status: page.status, headers })
}
