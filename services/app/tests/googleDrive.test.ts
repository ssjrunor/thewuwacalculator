/*
  Author: Runor Ewhro
  description: checks drive sync's google token responses: request validation, upstream error passthrough, and the
               token request's form.
*/

import { afterEach, describe, expect, it, vi } from 'vitest'
import { exchangeCode, fieldsOf, refreshToken } from '../src/platform/features/google/drive.ts'
import { googleRoutes } from '../src/platform/features/google/routes.ts'

const CLIENT = { clientId: 'client-id', clientSecret: 'client-secret', redirectUri: '' }

describe('google OAuth server contract', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('accepts only POST requests', () => {
    expect(googleRoutes.map(([method, path]) => `${method} ${path}`)).toEqual(['POST /exchange-code', 'POST /refresh-token'])
  })

  it('rejects exchange requests without an authorization code', async () => {
    await expect(
      exchangeCode(CLIENT, fieldsOf('{}')),
    ).resolves.toEqual({
      body: { error: 'Missing authorization code' },
      status: 400,
    })
  })

  it('treats malformed exchange payloads as empty input', async () => {
    await expect(
      exchangeCode(CLIENT, fieldsOf('{')),
    ).resolves.toEqual({
      body: { error: 'Missing authorization code' },
      status: 400,
    })
  })

  it('returns a configuration error when refresh credentials are missing', async () => {
    await expect(
      refreshToken({ redirectUri: '' }, fieldsOf(JSON.stringify({ refresh_token: 'refresh-token' }))),
    ).resolves.toEqual({
      body: { error: 'Google OAuth server credentials are not configured' },
      status: 500,
    })
  })

  it('treats malformed refresh payloads as empty input', async () => {
    await expect(
      refreshToken(CLIENT, fieldsOf('{')),
    ).resolves.toEqual({
      body: { error: 'Missing refresh token' },
      status: 400,
    })
  })

  it('exchanges a code and falls back to the configured redirect uri', async () => {
    // an exchange makes two requests: the token endpoint, then userinfo with the returned access token for the user's
    // identity
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ access_token: 'access-token' }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ email: 'test@example.com' }),
      })

    vi.stubGlobal('fetch', fetchMock)

    const result = await exchangeCode({ ...CLIENT, redirectUri: 'https://example.com/callback' }, fieldsOf(JSON.stringify({ code: 'auth-code' })))

    expect(result.status).toBe(200)
    expect(result.body).toEqual({
      access_token: 'access-token',
      user: { email: 'test@example.com' },
    })
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      'https://oauth2.googleapis.com/token',
      expect.objectContaining({
        body: expect.stringContaining('redirect_uri=https%3A%2F%2Fexample.com%2Fcallback'),
        method: 'POST',
      }),
    )
  })

  it('returns upstream exchange details when google rejects the code', async () => {
    // google's error payload is returned in details, which separates invalid codes from local validation or
    // configuration failures
    const fetchMock = vi.fn().mockResolvedValueOnce({
      ok: false,
      json: async () => ({ error: 'invalid_grant' }),
    })

    vi.stubGlobal('fetch', fetchMock)

    await expect(
      exchangeCode(CLIENT, fieldsOf(JSON.stringify({ code: 'bad-code' }))),
    ).resolves.toEqual({
      body: {
        details: { error: 'invalid_grant' },
        error: 'Failed to exchange Google authorization code',
      },
      status: 400,
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('refreshes access tokens with form-encoded credentials', async () => {
    // refresh uses the same token endpoint as exchange but sends the refresh
    // token grant and returns google's token json without adding user data
    const fetchMock = vi.fn().mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        access_token: 'fresh-access-token',
        expires_in: 3600,
      }),
    })

    vi.stubGlobal('fetch', fetchMock)

    const result = await refreshToken(CLIENT, fieldsOf(JSON.stringify({ refresh_token: 'refresh-token' })))

    expect(result).toEqual({
      body: {
        access_token: 'fresh-access-token',
        expires_in: 3600,
      },
      status: 200,
    })
    expect(fetchMock).toHaveBeenCalledWith(
      'https://oauth2.googleapis.com/token',
      expect.objectContaining({
        body: expect.stringContaining('refresh_token=refresh-token'),
        method: 'POST',
      }),
    )
  })
})
