/*
  Author: Runor Ewhro
  description: checks the leaderboard's edge pages: boards served as built, and build and player links given their own
               previews, unindexed.
*/

import { describe, expect, it } from 'vitest'
import { onLeaderboardPage, type LeaderboardPagesEnv } from '../leaderboardPages'

const PAGE = `<!doctype html><html><head>
<meta name="description" content="board" />
<meta name="robots" content="index,follow" />
<link rel="canonical" href="https://thewuwacalculator.com/leaderboard/jinhsi" />
<meta property="og:title" content="board" />
<meta property="og:description" content="board" />
<meta property="og:url" content="https://thewuwacalculator.com/leaderboard/jinhsi" />
<meta property="og:image" content="https://thewuwacalculator.com/a.jpg" />
<meta name="twitter:title" content="board" />
<meta name="twitter:description" content="board" />
<meta name="twitter:image" content="https://thewuwacalculator.com/a.jpg" />
<title>board</title></head><body></body></html>`

const html = () => new Response(PAGE, { headers: { 'content-type': 'text/html; charset=utf-8' } })

function env(api: Record<string, unknown>): LeaderboardPagesEnv & { asked: string[] } {
  const asked: string[] = []
  return {
    asked,
    ASSETS: { fetch: async (input) => { asked.push(new URL(String(input instanceof Request ? input.url : input)).pathname); return html() } },
    LEADERBOARD: {
      fetch: async (input) => {
        const path = new URL(input instanceof Request ? input.url : String(input)).pathname.replace('/api/lb', '')
        return path in api ? Response.json(api[path]) : new Response('no', { status: 404 })
      },
    },
  }
}

const get = (path: string) => new Request(`https://thewuwacalculator.com${path}`)

describe('leaderboard pages at the edge', () => {
  it('serves a board page as built', async () => {
    expect(await onLeaderboardPage(get('/leaderboard/jinhsi'), env({}))).toBeNull()
    expect(await onLeaderboardPage(get('/leaderboard'), env({}))).toBeNull()
  })

  it('gives a build link the build as its preview, unindexed', async () => {
    const response = await onLeaderboardPage(get('/leaderboard/jinhsi?build=b1'), env({
      '/builds/b1': {
        name: 'Rin', anonymous: false, snapshot: { resonator: { id: '1304' } },
        best: { rank: 3, total: 1250, score: 187.46, dpr: 512345.9 },
        stats: { critValue: 231.27 },
      },
    }))
    const text = await response!.text()
    expect(text).toContain("<title>Rin's Jinhsi, #3 of 1,250 | thewuwacalculator</title>")
    expect(text).toContain('#3 of 1,250')
    expect(text).toContain('build score 187.4%, 512,345 DPR, 231.2 Crit Value')
    expect(text).toContain('content="noindex,follow"')
    expect(text).toContain('href="https://thewuwacalculator.com/leaderboard/jinhsi?build=b1"')
    expect(text).toContain('/assets/app/social/boards/1304.jpg')
  })

  it('serves the board page as built when the build cannot be read', async () => {
    const response = await onLeaderboardPage(get('/leaderboard/jinhsi?build=gone'), env({}))
    expect(await response!.text()).toContain('<title>board</title>')
  })

  it('gives a player link the player, from the leaderboard shell', async () => {
    const e = env({
      '/players/500000001': {
        name: 'Rin',
        builds: [
          { resonatorId: '1304', rank: 40, total: 100 },
          { resonatorId: '1408', rank: 2, total: 50 },
        ],
      },
    })
    const response = await onLeaderboardPage(get('/leaderboard/player/500000001'), e)
    const text = await response!.text()
    expect(e.asked).toEqual(['/leaderboard'])
    expect(text).toContain('<title>Rin | Wuthering Waves builds | thewuwacalculator</title>')
    expect(text).toContain('2 builds, best: Aero Rover #2 of 50')
  })
})
