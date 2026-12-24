/*
  Author: Runor Ewhro
  description: checks which leaderboard and rotation links the edge rewrites and which it serves as built.
*/

import { describe, expect, it, vi } from 'vitest'

// stub the renderer because the page metadata tests run without the worker's WASM bundle
vi.mock('satori/yoga.wasm', () => ({ default: {} }))
vi.mock('@resvg/resvg-wasm/index_bg.wasm', () => ({ default: {} }))

import { onLeaderboardPage, type LeaderboardPagesEnv } from '../leaderboardPages'
import { onSharePage } from '../sharePages'
import { readSharedRotation } from '../og/route'

const PAGE = `<!doctype html><html><head>
<meta name="description" content="board" />
<meta name="robots" content="index,follow" />
<meta name="theme-color" content="#101820" />
<link rel="canonical" href="https://thewuwacalculator.com/leaderboard/jinhsi" />
<meta property="og:title" content="board" />
<meta property="og:description" content="board" />
<meta property="og:url" content="https://thewuwacalculator.com/leaderboard/jinhsi" />
<meta property="og:type" content="website" />
<meta property="og:image" content="https://thewuwacalculator.com/a.jpg" />
<meta property="og:image:alt" content="board" />
<meta property="og:image:width" content="1200" />
<meta property="og:image:height" content="630" />
<meta name="twitter:card" content="summary_large_image" />
<meta name="twitter:title" content="board" />
<meta name="twitter:description" content="board" />
<meta name="twitter:image" content="https://thewuwacalculator.com/a.jpg" />
<meta name="twitter:image:alt" content="board" />
<title>board</title></head><body></body></html>`

const html = () => new Response(PAGE, { headers: { 'content-type': 'text/html; charset=utf-8' } })

function env(api: Record<string, unknown>): LeaderboardPagesEnv & { asked: string[] } {
  const asked: string[] = []
  return {
    asked,
    ASSETS: { fetch: async (input) => { asked.push(new URL(String(input instanceof Request ? input.url : input)).pathname); return html() } },
    SERVER: {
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

  it('rewrites a build link, and responds when the build cannot be read', async () => {
    const build = {
      buildId: 'b1', name: 'Rin', anonymous: false,
      snapshot: { resonator: { id: '1304', sequence: 2 }, weapon: { id: null }, echoes: [] },
      best: { rank: 3, total: 1250, score: 187.46, dpr: 512345.9, scenario: null },
      stats: { critValue: 231.27 }, card: null,
    }
    expect(await onLeaderboardPage(get('/leaderboard/jinhsi?build=b1'), env({ '/builds/b1': build }))).not.toBeNull()
    expect(await onLeaderboardPage(get('/leaderboard/jinhsi?build=gone'), env({}))).not.toBeNull()
  })

  it('rewrites a player link from the leaderboard shell', async () => {
    const e = env({
      '/players/500000001': { name: 'Rin', builds: [{ resonatorId: '1304' }, { resonatorId: '1408' }], profile: null },
    })
    expect(await onLeaderboardPage(get('/leaderboard/player/500000001'), e)).not.toBeNull()
    expect(e.asked).toEqual(['/leaderboard'])
  })

  it('opens every profile address with an open build from the same shell', async () => {
    const api = {
      '/builds/b1': {
        buildId: 'b1', name: 'Rin', anonymous: false,
        snapshot: { resonator: { id: '1304', sequence: 2 }, weapon: { id: null }, echoes: [] },
        best: { rank: 3, total: 1250, score: 187.46, scenario: null }, stats: null, card: null,
      },
      '/people/rin': { name: 'Rin', builds: [], profile: { bio: 'x' } },
    }
    for (const path of ['/leaderboard/p/rin?build=b1', '/leaderboard/me?build=b1', '/leaderboard/build/b1', '/leaderboard?build=b1']) {
      const e = env(api)
      expect(await onLeaderboardPage(get(path), e)).not.toBeNull()
      // the uploads page is served as built, and every other leaderboard address opens the same shell
      expect(e.asked).toEqual(['/leaderboard'])
    }
  })
})

const ROTATION = (preview?: unknown) => JSON.stringify({
  source: 'wuwa-calculator', kind: 'rotation-export', version: 2,
  rotation: { name: 'x', scenario: { team: { members: [{ resonatorId: '1304' }, { resonatorId: '1505' }] } } },
  ...(preview ? { preview } : {}),
})

describe('shared rotation links', () => {
  const shareEnv = (raw: string | null) => ({
    ASSETS: { fetch: async () => html() },
    SHARES: { get: async () => raw },
  })
  const TOKEN = 'abcdefghijklmnop'

  it('reads the team from the preview, or the scenario without one', () => {
    expect(readSharedRotation(ROTATION())).toMatchObject({ team: ['1304', '1505'], total: null })
    const shared = readSharedRotation(ROTATION({ total: 100, members: [{ id: '1505', avg: 30 }, { id: '1304', avg: 70 }] }))!
    expect(shared.team).toEqual(['1505', '1304'])
    expect(shared.total).toBe(100)
    expect(shared.damage.get('1304')).toBe(70)
    expect(readSharedRotation('{"kind":"build"}')).toBeNull()
    expect(readSharedRotation('not json')).toBeNull()
  })

  it('rewrites a shared rotation link and serves other modulation addresses as built', async () => {
    expect(await onSharePage(get(`/modulation?s=${TOKEN}`), shareEnv(ROTATION()))).not.toBeNull()
    expect(await onSharePage(get('/modulation'), shareEnv(ROTATION()))).toBeNull()
    expect(await onSharePage(get('/modulation?s=short'), shareEnv(ROTATION()))).toBeNull()
    expect(await onSharePage(get(`/modulation?s=${TOKEN}`), shareEnv(null))).not.toBeNull()
  })
})
