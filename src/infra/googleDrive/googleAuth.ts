/*
  Author: Runor Ewhro
  description: stores browser-side google oauth tokens and refreshes access tokens through the server. tokens from the
               signed-in account's drive grant (google sign-in) include the account id and are renewed by the account,
               and their refresh token never reaches the browser.
*/

import { getGglAuthNd } from './googleAuthEndpoints'

export interface StrdGglUser {
  email?: string
  name?: string
  picture?: string
  sub?: string
}

export interface StrdGglTkns {
  access_token: string
  refresh_token?: string
  expires_in?: number
  token_type?: string
  scope?: string
  issued_at: number
  user?: StrdGglUser | null
  // the account whose drive grant issued these tokens (google sign-in)
  account?: string
}

const GGLTKNSSTORE = 'wwcalc.googleTokens'

// reads the cached google oauth tokens from local storage.
export function getStrdGglTk(): StrdGglTkns | null {
  try {
    const raw = localStorage.getItem(GGLTKNSSTORE)
    if (!raw) {
      return null
    }

    return JSON.parse(raw) as StrdGglTkns
  } catch (error) {
    console.warn('failed to parse cached google tokens', error)
    return null
  }
}

// writes the latest google oauth tokens back into local storage.
export function setStrdGglTk(tokens: StrdGglTkns): void {
  localStorage.setItem(GGLTKNSSTORE, JSON.stringify(tokens))
}

// clears all cached google oauth state.
export function clrStrdGglTk(): void {
  localStorage.removeItem(GGLTKNSSTORE)
}

// a fresh access token from the signed-in account's drive grant, or null when the account has none (signed out, or
// drive not approved at google sign-in)
export async function getAccDrvTkn(account: string): Promise<StrdGglTkns | null> {
  const response = await fetch(getGglAuthNd('account/google/drive'), {
    method: 'POST',
    credentials: 'include',
  })

  if (response.status === 401 || response.status === 404) {
    return null
  }

  if (!response.ok) {
    throw new Error('Google Drive did not answer. Try again in a moment.')
  }

  const tokens = await response.json() as Omit<StrdGglTkns, 'issued_at' | 'account'>
  return { ...tokens, issued_at: Date.now(), account }
}

// whether a stored token is expired or close to it. tokens refresh a little early, so in-flight drive requests finish
// before the exact expiry
function isNearXpry(tokens: StrdGglTkns): boolean {
  const safeXpryScnd = Number(tokens.expires_in) || 3600
  return Date.now() >= tokens.issued_at + safeXpryScnd * 1000 - 60_000
}

// refreshes the access token when the cached token is missing or near expiry.
export async function rfrsGglCcssT(
  curCcssTkn?: string | null,
): Promise<string | null> {
  const tokens = getStrdGglTk()
  if (tokens?.account) {
    if (!isNearXpry(tokens)) {
      return tokens.access_token
    }

    const renewed = await getAccDrvTkn(tokens.account)
    if (!renewed) {
      clrStrdGglTk()
      return null
    }

    setStrdGglTk(renewed)
    return renewed.access_token
  }

  if (!tokens?.access_token || !tokens.refresh_token) {
    return curCcssTkn ?? tokens?.access_token ?? null
  }

  if (!isNearXpry(tokens)) {
    return tokens.access_token
  }

  const response = await fetch(getGglAuthNd('refresh-token'), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      refresh_token: tokens.refresh_token,
    }),
  })

  if (!response.ok) {
    console.error('failed to refresh google access token', await response.text())
    clrStrdGglTk()
    return null
  }

  const refreshed = await response.json() as Partial<StrdGglTkns>
  const nextTokens: StrdGglTkns = {
    ...tokens,
    ...refreshed,
    issued_at: Date.now(),
  }

  setStrdGglTk(nextTokens)
  return nextTokens.access_token
}
