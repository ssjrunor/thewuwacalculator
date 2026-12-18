/*
  Author: Runor Ewhro
  description: mounts the card look editor while it is open, and loads its code on first open.
*/

import { lazy, Suspense } from 'react'
import { useLooks } from '../../viewer/looks'

const LookEditor = lazy(async () => ({ default: (await import('./LookEditor')).LookEditor }))

export function LookEditorLayer() {
  const opened = useLooks()
  return opened ? <Suspense fallback={null}><LookEditor initial={opened.res} /></Suspense> : null
}
