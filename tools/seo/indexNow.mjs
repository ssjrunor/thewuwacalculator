/*
  Author: Runor Ewhro
  description: tells IndexNow search engines (Bing, Yandex, Seznam, Naver, and through Bing the ai assistants that
               search with it) that the site changed, right after a deploy. it sends every sitemap url; the key file
               public/<key>.txt proves the site sent it. a failure is reported and never fails the deploy.
*/

import fs from 'node:fs'
import path from 'node:path'

const root = process.cwd()
const { key } = JSON.parse(fs.readFileSync(path.join(root, 'tools/seo/indexnow.json'), 'utf8'))
const { siteUrl } = JSON.parse(fs.readFileSync(path.join(root, 'src/shared/lib/seoRoutes.json'), 'utf8'))
const sitemap = fs.readFileSync(path.join(root, 'dist/sitemap.xml'), 'utf8')
const urlList = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]).filter((url) => url.startsWith(siteUrl))

try {
  const response = await fetch('https://api.indexnow.org/indexnow', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify({ host: new URL(siteUrl).host, key, keyLocation: `${siteUrl}/${key}.txt`, urlList }),
  })
  console.log(`[indexnow] ${response.status} for ${urlList.length} urls`)
} catch (error) {
  console.warn(`[indexnow] not sent: ${error instanceof Error ? error.message : error}`)
}
