/*
  Author: Runor Ewhro
  description: handles Google Drive sign-in, redirect callbacks and token refresh. an account whose google sign-in
               approved drive turns drive on in every browser it signs in to, with no second google approval; turning
               drive off applies to this browser only.
*/

import { useCallback, useEffect, useState } from 'react'
import { googleLogout, useGoogleLogin as useGglLgn } from '@react-oauth/google'
import {
  clrStrdGglTk,
  getAccDrvTkn,
  getStrdGglTk,
  rfrsGglCcssT,
  setStrdGglTk,
  type StrdGglTkns,
  type StrdGglUser,
} from '@/infra/googleDrive/googleAuth'
import { getGglAuthNd } from '@/infra/googleDrive/googleAuthEndpoints'
import { useNavX, type NavX } from '@/shared/navigation/useNavX'
import { APP_GOOGLE } from '@/app/property'
import { refreshMe, useSession } from '@/application/account/session'

const DRIVE_SCOPES = APP_GOOGLE.driveScopes.join(' ')
const DRIVE_STATE_KEY = 'wwcalc.googleAuthState'
// the account whose drive grant was turned off in this browser
const ACC_DRV_OFF_KEY = 'wwcalc.accountDriveOff'

type GglAuthUxMod = 'popup' | 'redirect'

export type GglDrvUser = StrdGglUser

interface UseGglDrvAut {
  accessToken: string | null
  connect: () => void
  disconnect: () => void
  error: string | null
  isConfigured: boolean
  isConnected: boolean
  refresh: () => Promise<string | null>
  user: GglDrvUser | null
}

function getNtlGglAut(): Pick<UseGglDrvAut, 'accessToken' | 'user'> {
  const stored = getStrdGglTk()
  return {
    accessToken: stored?.access_token ?? null,
    user: stored?.user ?? null,
  }
}

function getGglClntId(): string {
  return import.meta.env.VITE_GOOGLE_CLIENT_ID || APP_GOOGLE.clientId
}

function getGglAuthUx(): GglAuthUxMod {
  return import.meta.env.VITE_GOOGLE_AUTH_UX === 'redirect' ? 'redirect' : 'popup'
}

function getGglRdrcUr(mode: GglAuthUxMod = getGglAuthUx()): string {
  // return to the current route after Google sign-in
  if (typeof window === 'undefined') {
    return import.meta.env.VITE_GOOGLE_REDIRECT_URI ?? ''
  }

  if (import.meta.env.VITE_GOOGLE_REDIRECT_URI) {
    return import.meta.env.VITE_GOOGLE_REDIRECT_URI
  }

  return mode === 'redirect'
    ? `${window.location.origin}${window.location.pathname}`
    : window.location.origin
}

function areGglSrsQl(
  left: GglDrvUser | null,
  right: GglDrvUser | null,
): boolean {
  if (left === right) {
    return true
  }

  if (!left || !right) {
    return false
  }

  return left.email === right.email
    && left.name === right.name
    && left.picture === right.picture
    && left.sub === right.sub
}

async function readGglAuthR(response: Response): Promise<Record<string, unknown>> {
  const text = await response.text()
  if (!text) {
    return {}
  }

  try {
    return JSON.parse(text) as Record<string, unknown>
  } catch {
    throw new Error(
      response.ok
        ? 'Google Drive sign-in returned an invalid response. Check that the Cloudflare /api routes are deployed.'
        : text,
    )
  }
}

function getGglAuthRr(payload: Record<string, unknown>, fallback: string): string {
  const error = typeof payload.error === 'string' ? payload.error : ''
  const details = payload.details && typeof payload.details === 'object'
    ? payload.details as Record<string, unknown>
    : null
  const detailError = typeof details?.error === 'string' ? details.error : ''
  const dtlDscr = typeof details?.error_description === 'string' ? details.error_description : ''

  return dtlDscr || detailError || error || fallback
}

function makeGoogleState(): string {
  return crypto.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`
}

function clrAuthQry(navigate: NavX): void {
  // remove OAuth parameters after the exchange to prevent a second exchange on refresh
  const url = new URL(window.location.href)
  url.searchParams.delete('code')
  url.searchParams.delete('scope')
  url.searchParams.delete('state')
  url.searchParams.delete('authuser')
  url.searchParams.delete('prompt')
  url.searchParams.delete('error')
  url.searchParams.delete('error_description')
  navigate(`${url.pathname}${url.search}${url.hash}`, { replace: true })
}

// the browser-side oauth flow and cached token for drive sync
export function useGglDrvAut(): UseGglDrvAut {
  const navigate = useNavX()
  const [initAuthStt] = useState(getNtlGglAut)
  const [accessToken, setAccTok] = useState<string | null>(initAuthStt.accessToken)
  const [user, setUser] = useState<GglDrvUser | null>(initAuthStt.user)
  const [error, setError] = useState<string | null>(null)
  const [authRqstStt] = useState(() => makeGoogleState())
  const sessionKnown = useSession((s) => s.known)
  const accountId = useSession((s) => s.me?.account?.id ?? null)
  const accountDrive = useSession((s) => Boolean(s.me?.account?.drive))

  const isConfigured = Boolean(getGglClntId())
  const authUxMode = getGglAuthUx()

  // tokens from the account's drive grant; false when the account has none
  const loadAccDrv = useCallback(async (account: string): Promise<boolean> => {
    const tokens = await getAccDrvTkn(account)
    if (!tokens) {
      return false
    }

    setStrdGglTk(tokens)
    setAccTok(tokens.access_token)
    setUser(tokens.user ?? null)
    return true
  }, [])

  useEffect(() => {
    if (!sessionKnown) {
      return
    }

    // remove tokens of an account that signed out or lost its grant; a browser's own drive connection remains
    const stored = getStrdGglTk()
    if (stored?.account) {
      if (stored.account === accountId && accountDrive) {
        return
      }

      clrStrdGglTk()
      window.setTimeout(() => {
        setAccTok(null)
        setUser(null)
      }, 0)
    } else if (stored) {
      return
    }

    if (!accountId || !accountDrive || localStorage.getItem(ACC_DRV_OFF_KEY) === accountId) {
      return
    }

    const loadTmrId = window.setTimeout(() => {
      void loadAccDrv(accountId).catch((loadError) => {
        console.error('failed to load the account google drive token', loadError)
      })
    }, 0)
    return () => window.clearTimeout(loadTmrId)
  }, [sessionKnown, accountId, accountDrive, loadAccDrv])

  const refresh = useCallback(async (): Promise<string | null> => {
    try {
      const nextToken = await rfrsGglCcssT(accessToken)
      if (!nextToken) {
        setAccTok(null)
        setUser(null)
        return null
      }

      const stored = getStrdGglTk()
      setAccTok((currentToken) => (currentToken === nextToken ? currentToken : nextToken))
      setUser((currentUser) => {
        const nextUser = stored?.user ?? currentUser ?? null
        return areGglSrsQl(currentUser, nextUser) ? currentUser : nextUser
      })
      return nextToken
    } catch (refreshError) {
      console.error('failed to refresh cached google drive token', refreshError)
      clrStrdGglTk()
      setAccTok(null)
      setUser(null)
      setError('Google Drive session expired. Sign in again to continue.')
      return null
    }
  }, [accessToken])

  useEffect(() => {
    // refresh immediately after mount and periodically while the app is open
    const rfrsTmrId = window.setTimeout(() => {
      void refresh()
    }, 0)

    const intervalId = window.setInterval(() => {
      void refresh()
    }, 30 * 60 * 1000)

    return () => {
      window.clearTimeout(rfrsTmrId)
      window.clearInterval(intervalId)
    }
  }, [refresh])

  const xchnAuthCode = useCallback(async (code: string, redirectUri: string): Promise<void> => {
    const response = await fetch(getGglAuthNd('exchange-code'), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        code,
        redirectUri,
      }),
    })
    const payload = await readGglAuthR(response)

    if (!response.ok) {
      throw new Error(getGglAuthRr(payload, 'Google Drive sign-in failed.'))
    }

    const tokens = payload as Omit<StrdGglTkns, 'issued_at'> & { user?: GglDrvUser | null }
    // stamp a local issue time for later expiry checks
    const nextTokens: StrdGglTkns = {
      ...tokens,
      issued_at: Date.now(),
    }

    setStrdGglTk(nextTokens)
    setAccTok(nextTokens.access_token)
    setUser(nextTokens.user ?? null)
  }, [])

  useEffect(() => {
    if (authUxMode !== 'redirect' || typeof window === 'undefined') {
      return
    }

    // exchange the authorization code once on return from Google
    const params = new URLSearchParams(window.location.search)
    const rdrcRrr = params.get('error')
    if (rdrcRrr) {
      window.setTimeout(() => {
        setError(params.get('error_description') ?? rdrcRrr)
      }, 0)
      clrAuthQry(navigate)
      return
    }

    const code = params.get('code')
    if (!code) {
      return
    }

    const xpctStt = sessionStorage.getItem(DRIVE_STATE_KEY)
    const rcvdStt = params.get('state')
    if (!xpctStt || !rcvdStt || xpctStt !== rcvdStt) {
      window.setTimeout(() => {
        setError('Google Drive sign-in state did not match. Try signing in again.')
      }, 0)
      sessionStorage.removeItem(DRIVE_STATE_KEY)
      clrAuthQry(navigate)
      return
    }

    sessionStorage.removeItem(DRIVE_STATE_KEY)
    const redirectUri = getGglRdrcUr('redirect')
    window.setTimeout(() => {
      void xchnAuthCode(code, redirectUri)
        .catch((loginError) => {
          console.error('failed to exchange google redirect auth code', loginError)
          setError(loginError instanceof Error ? loginError.message : 'Google Drive sign-in failed.')
        })
        .finally(() => clrAuthQry(navigate))
    }, 0)
  }, [authUxMode, navigate, xchnAuthCode])

  const connect = useGglLgn({
    flow: 'auth-code',
    scope: DRIVE_SCOPES,
    ux_mode: authUxMode,
    redirect_uri: getGglRdrcUr(authUxMode),
    state: authUxMode === 'redirect' ? authRqstStt : undefined,
    onSuccess: async (codeResponse) => {
      try {
        setError(null)
        await xchnAuthCode(codeResponse.code, getGglRdrcUr('popup'))
      } catch (loginError) {
        console.error('failed to exchange google auth code', loginError)
        setError(loginError instanceof Error ? loginError.message : 'Google Drive sign-in failed.')
      }
    },
    onError: (loginError) => {
      setError(loginError?.error_description ?? loginError?.error ?? 'Google Drive sign-in was cancelled or blocked.')
    },
    onNonOAuthError: (loginError) => {
      setError(loginError.type === 'popup_failed_to_open'
        ? 'Google Drive sign-in popup was blocked.'
        : `Google Drive sign-in was cancelled or blocked (${loginError.type}).`)
    },
  })

  const disconnect = () => {
    // leave the account's drive off in this browser until it is turned on again
    const account = getStrdGglTk()?.account
    if (account) {
      localStorage.setItem(ACC_DRV_OFF_KEY, account)
    }

    googleLogout()
    clrStrdGglTk()
    setAccTok(null)
    setUser(null)
    setError(null)
  }

  return {
    accessToken,
    connect: () => {
      if (!isConfigured) {
        setError('Set VITE_GOOGLE_CLIENT_ID before using Google Drive sync.')
        return
      }

      // the account's google sign-in approved drive, so no second approval is needed
      if (accountId && accountDrive) {
        localStorage.removeItem(ACC_DRV_OFF_KEY)
        setError(null)
        void loadAccDrv(accountId)
          .then((loaded) => {
            if (!loaded) {
              setError('Drive is no longer connected to your account. Turn it on again to connect it.')
              void refreshMe()
            }
          })
          .catch((loadError) => {
            setError(loadError instanceof Error ? loadError.message : 'Google Drive sign-in failed.')
          })
        return
      }

      if (authUxMode === 'redirect') {
        sessionStorage.setItem(DRIVE_STATE_KEY, authRqstStt)
        connect()
        return
      }

      connect()
    },
    disconnect,
    error,
    isConfigured,
    isConnected: Boolean(accessToken),
    refresh,
    user,
  }
}
