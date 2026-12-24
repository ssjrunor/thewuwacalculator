/*
  Author: Runor Ewhro
  description: an oauth token request (a code exchange or a refresh), shared by sign-in (oauth.ts), discord's linked
               roles (platform/clients/discord.ts) and drive sync (platform/features/google/drive.ts). it imports nothing,
               so the vite dev server can load drive sync's code.
*/

// an oauth client's id and secret
export interface OAuthClient {
  clientId: string
  clientSecret: string
}

// google's token endpoint, for sign-in and for drive sync's tokens (features/google/drive.ts)
export const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token'

// a token request (a code exchange or a refresh) as a form post with the client's id and secret
export const tokenRequest = (url: string, client: OAuthClient, form: Record<string, string>, fetchImpl: typeof fetch = fetch): Promise<Response> =>
  fetchImpl(url, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
    body: new URLSearchParams({ ...form, client_id: client.clientId, client_secret: client.clientSecret }).toString() })
