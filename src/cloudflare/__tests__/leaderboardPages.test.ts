/*
  Author: Runor Ewhro
  description: checks the edge pages: boards served as built, and build links, player links and shared rotations with
               their own words and picture, unindexed.
*/

import { describe, expect, it, vi } from 'vitest'

// stub the renderer, whose wasm only the worker bundle loads; these tests read page heads alone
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

  it('returns a build link with the build\'s title, picture and standing, unindexed', async () => {
    const response = await onLeaderboardPage(get('/leaderboard/jinhsi?build=b1'), env({
      '/builds/b1': {
        buildId: 'b1', name: 'Rin', anonymous: false,
        snapshot: { resonator: { id: '1304', sequence: 2 }, weapon: { id: null }, echoes: [] },
        best: { rank: 3, total: 1250, score: 187.46, dpr: 512345.9, scenario: null },
        stats: { critValue: 231.27 }, card: null,
      },
    }))
    const text = await response!.text()
    expect(text).toContain("<title>Rin's Jinhsi</title>")
    expect(text).toContain('content="#3 of 1,250, 187.4% build score."')
    expect(text).toContain('content="noindex,follow"')
    // the build's share address is its canonical address from every page
    expect(text).toContain('href="https://thewuwacalculator.com/leaderboard/build/b1"')
    expect(text).toMatch(/<meta property="og:image" content="https:\/\/thewuwacalculator\.com\/og\/build\/b1\.png\?v=[0-9a-z]+" \/>/)
    expect(text).toContain('<meta name="twitter:card" content="summary_large_image" />')
    // the built page's own picture is absent
    expect(text).not.toContain('/a.jpg')
    // the spectro colour is the link preview's edge
    expect(text).toContain('<meta name="theme-color" content="#f8e56c" />')
  })

  it('uses the player\'s profile name and accent for a build', async () => {
    const response = await onLeaderboardPage(get('/leaderboard/jinhsi?build=b1'), env({
      '/builds/b1': {
        buildId: 'b1', name: 'ingame', anonymous: false,
        snapshot: { resonator: { id: '1304', sequence: 0 }, weapon: { id: null }, echoes: [] }, best: null, stats: null, card: null,
      },
      '/builds/b1/player': { name: 'ingame', builds: [], profile: { displayName: 'Rin', accent: '#ff8800' } },
    }))
    const text = await response!.text()
    expect(text).toContain("<title>Rin's Jinhsi</title>")
    expect(text).toContain('content="S0 Jinhsi."')
    expect(text).toContain('<meta name="theme-color" content="#ff8800" />')
  })

  it('returns the board page as built when the build cannot be read', async () => {
    const response = await onLeaderboardPage(get('/leaderboard/jinhsi?build=gone'), env({}))
    expect(await response!.text()).toContain('<title>board</title>')
  })

  it('returns a player link with the player\'s title, from the leaderboard shell', async () => {
    const e = env({
      '/players/500000001': { name: 'Rin', builds: [{ resonatorId: '1304' }, { resonatorId: '1408' }], profile: null },
    })
    const response = await onLeaderboardPage(get('/leaderboard/player/500000001'), e)
    const text = await response!.text()
    expect(e.asked).toEqual(['/leaderboard'])
    expect(text).toContain('<title>Rin</title>')
    expect(text).toContain('content="2 builds on the leaderboards."')
    expect(text).toMatch(/og:image" content="https:\/\/thewuwacalculator\.com\/og\/player\/u\/500000001\.png\?v=/)
    expect(text).toContain('<meta property="og:type" content="profile" />')
  })

  it("describes an account's profile by its signature alone", async () => {
    const response = await onLeaderboardPage(get('/leaderboard/p/Rin'), env({
      '/people/rin': {
        name: 'ingame', slug: 'rin', builds: [{ resonatorId: '1304' }],
        profile: { displayName: 'Rin', bio: 'jinhsi enjoyer', accent: '#123456', banner: 'b-1', avatar: 'a-1' },
      },
    }))
    const text = await response!.text()
    expect(text).toContain('<title>Rin</title>')
    expect(text).toContain('<meta name="description" content="jinhsi enjoyer" />')
    expect(text).toMatch(/og:image" content="https:\/\/thewuwacalculator\.com\/og\/player\/p\/rin\.png\?v=/)
    expect(text).toContain('<meta name="theme-color" content="#123456" />')
    expect(text).toContain('href="https://thewuwacalculator.com/leaderboard/p/Rin"')
  })

  it('shares the open build wherever it is opened, a profile or me', async () => {
    const api = {
      '/builds/b1': {
        buildId: 'b1', name: 'Rin', anonymous: false,
        snapshot: { resonator: { id: '1304', sequence: 2 }, weapon: { id: null }, echoes: [] },
        best: { rank: 3, total: 1250, score: 187.46, scenario: null }, stats: null, card: null,
      },
      '/people/rin': { name: 'Rin', builds: [], profile: { bio: 'jinhsi enjoyer' } },
    }
    for (const path of ['/leaderboard/p/rin?build=b1', '/leaderboard/me?build=b1', '/leaderboard/build/b1', '/leaderboard?build=b1']) {
      const e = env(api)
      const text = await (await onLeaderboardPage(get(path), e))!.text()
      // the uploads page is served as built, and every other leaderboard address opens the same shell
      expect(e.asked).toEqual(['/leaderboard'])
      expect(text).toContain("<title>Rin's Jinhsi</title>")
      expect(text).toMatch(/og:image" content="https:\/\/thewuwacalculator\.com\/og\/build\/b1\.png\?v=/)
      expect(text).toContain('href="https://thewuwacalculator.com/leaderboard/build/b1"')
    }
  })

  it('uses the profile\'s player when its open build cannot be read', async () => {
    const response = await onLeaderboardPage(get('/leaderboard/p/rin?build=gone'), env({
      '/people/rin': { name: 'Rin', builds: [], profile: { bio: 'jinhsi enjoyer' } },
    }))
    const text = await response!.text()
    expect(text).toContain('<title>Rin</title>')
    expect(text).toMatch(/og\/player\/p\/rin\.png/)
  })

  it("changes a profile picture's address when its look changes", async () => {
    const page = async (bio: string) => (await (await onLeaderboardPage(get('/leaderboard/p/rin'), env({
      '/people/rin': { name: 'Rin', builds: [], profile: { bio } },
    })))!.text()).match(/og\/player\/p\/rin\.png\?v=([0-9a-z]+)/)![1]
    expect(await page('one')).not.toBe(await page('two'))
  })
})

const ROTATION = (preview?: unknown) => JSON.stringify({
  source: 'wuwa-calculator', kind: 'rotation-export', version: 2,
  rotation: { name: 'Jinhsi quickswap', scenario: { team: { members: [{ resonatorId: '1304' }, { resonatorId: '1505' }] } } },
  ...(preview ? { preview } : {}),
})

describe('shared rotation links', () => {
  const shareEnv = (raw: string | null) => ({
    ASSETS: { fetch: async () => html() },
    SHARES: { get: async () => raw },
  })
  const TOKEN = 'abcdefghijklmnop'

  it('reads the team from the preview, or the scenario without one', () => {
    expect(readSharedRotation(ROTATION())).toMatchObject({ name: 'Jinhsi quickswap', team: ['1304', '1505'], total: null })
    const shared = readSharedRotation(ROTATION({ total: 100, members: [{ id: '1505', avg: 30 }, { id: '1304', avg: 70 }] }))!
    expect(shared.team).toEqual(['1505', '1304'])
    expect(shared.total).toBe(100)
    expect(shared.damage.get('1304')).toBe(70)
    expect(readSharedRotation('{"kind":"build"}')).toBeNull()
    expect(readSharedRotation('not json')).toBeNull()
  })

  it('returns a shared rotation\'s name, team and picture', async () => {
    const response = await onSharePage(get(`/modulation?s=${TOKEN}`), shareEnv(ROTATION()))
    const text = await response!.text()
    expect(text).toContain('<title>Jinhsi quickswap</title>')
    expect(text).toContain('content="A team rotation for Jinhsi and Shorekeeper."')
    const image = text.match(/<meta property="og:image" content="([^"]+)" \/>/)?.[1]
    expect(image?.replace(/\?v=\d+$/, '')).toBe(`https://thewuwacalculator.com/og/share/${TOKEN}.png`)
    expect(image).toMatch(/\?v=\d+$/)
  })

  it('returns other modulation addresses as built', async () => {
    expect(await onSharePage(get('/modulation'), shareEnv(ROTATION()))).toBeNull()
    expect(await onSharePage(get('/modulation?s=short'), shareEnv(ROTATION()))).toBeNull()
    const unknown = await onSharePage(get(`/modulation?s=${TOKEN}`), shareEnv(null))
    expect(await unknown!.text()).toContain('<title>board</title>')
  })
})
