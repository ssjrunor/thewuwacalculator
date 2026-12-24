/*
  Author: Runor Ewhro
  description: the app's sign-in providers by name and mark, and the page a provider returns the browser to.
*/

import type { LoginProvider } from '@/domain/app/api'

export const NAME: Record<LoginProvider, string> = { discord: 'Discord', google: 'Google' }
export const MARK: Record<LoginProvider, string> = { discord: 'D', google: 'G' }

// where the provider redirects the browser: this page, without an earlier sign-in result
export function here(): string {
  const url = new URL(window.location.href)
  url.searchParams.delete('signin')
  return `${url.pathname}${url.search}`
}
