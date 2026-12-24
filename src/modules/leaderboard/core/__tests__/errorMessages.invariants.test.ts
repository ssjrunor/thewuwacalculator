/*
  Author: Runor Ewhro
  description: checks that API error responses reach the leaderboard as server errors.
*/

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ApiError } from '@/domain/app/api'
import { lbApi } from '../api/client'
import { ServerError } from '@/application/server/client'

afterEach(() => vi.restoreAllMocks())

// construct the service error response from the shared ApiError contract
const STATUS = { rate_limited: 429, duplicate: 409, muted: 403, bad_request: 400 } as const
const errorResponse = (code: keyof typeof STATUS, message: string) =>
  new Response(JSON.stringify({ error: { code, message } } satisfies ApiError), { status: STATUS[code], headers: { 'content-type': 'application/json' } })

describe('leaderboard error responses', () => {
  it.each(Object.keys(STATUS) as (keyof typeof STATUS)[])('reads a %s response as a server error', async (code) => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(errorResponse(code, 'x'))
    const error = await lbApi.submit({ input: 'card', turnstileToken: 'test' }).catch((failure: unknown) => failure)
    expect(error).toBeInstanceOf(ServerError)
  })
})
