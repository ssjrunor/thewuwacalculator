/*
  Author: Runor Ewhro
  description: checks that POST /media/link returns the image at an https link to a signed-in account, and refuses
               other links.
*/

import { describe, expect, it, vi } from 'vitest'
import { APP, PNG, env, setUpAccountHarness, signIn } from './accountHarness.ts'
import { handle } from '../src/entries/apiWorker.ts'

setUpAccountHarness()

// the route responds with image bytes, which the harness's call drops
async function link(url: unknown, cookie?: string) {
  const headers = new Headers({ origin: APP, 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.9' })
  if (cookie) headers.set('cookie', cookie)
  const response = await handle(new Request('https://api.example.test/api/lb/media/link', { method: 'POST', headers, body: JSON.stringify({ url }) }),
    env, { waitUntil: () => undefined, passThroughOnException: () => undefined } as never)
  return response
}

describe('POST /media/link', () => {
  it('hands back the linked image to a signed-in account', async () => {
    const { cookie } = await signIn('linker')
    const response = await link('https://cdn.discordapp.com/attachments/1/2/art.png', cookie!)
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('image/png')
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(PNG)
  })

  it('rejects signed-out requests, non-https links and pages', async () => {
    expect((await link('https://cdn.discordapp.com/x.png')).status).toBe(401)
    const { cookie } = await signIn('linker')
    const code = async (url: unknown) => ((await (await link(url, cookie!)).json()) as { error: { code: string } }).error.code
    expect(await code('http://cdn.discordapp.com/x.png')).toBe('bad_link')
    expect(await code('not a link')).toBe('bad_link')
    const harnessFetch = globalThis.fetch
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => String(input).startsWith('https://pages.example.test/')
      ? new Response('<html></html>', { headers: { 'content-type': 'text/html' } })
      : String(input).startsWith('https://gone.example.test/') ? new Response(null, { status: 404 }) : harnessFetch(input as RequestInfo, init))
    try {
      expect(await code('https://pages.example.test/post/1')).toBe('bad_image')
      expect(await code('https://gone.example.test/x.png')).toBe('fetch_failed')
    } finally {
      vi.stubGlobal('fetch', harnessFetch)
    }
  })
})
