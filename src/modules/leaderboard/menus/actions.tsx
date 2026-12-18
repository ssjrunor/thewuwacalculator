/*
  Author: Runor Ewhro
  description: the actions on one build (save, report, hide, delete), shared by an opened build's tools and the build
               menus. BuildActionsHost renders the report form and delete confirm once per page.
*/

import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import type { BuildSocialResponse, BookmarksResponse } from '@/domain/leaderboard/api'
import { queryClient } from '@/shared/lib/queryClient'
import { mainPortal } from '@/shared/lib/portalTarget'
import { ConfirmHost } from '@/shared/ui/ConfirmationModal'
import { useConfirm } from '@/shared/hooks/useConfirmation'
import { lbApi } from '../core/api/client'
import { invalidate, lbKeys, lbq } from '../core/api/queries'
import { LbModal } from '../core/ui/LbModal'
import { messages, notify, failed } from '../core/toasts'
import { resName } from '../core/game'
import { getLocalSaves, SAVE_CAP, savedHere, toggleLocalSave } from '../viewer/saves'
import { useScope } from '../core/scope'
import { changed } from '../viewer/session'

// load the report form on its first use
const ReportBuild = lazy(async () => ({ default: (await import('./ReportBuild')).ReportBuild }))

export interface BuildTarget {
  buildId: string
  resonatorId: string
  formId: string
  uid: string | null
  // the player, for a build saved in this browser
  name: string | null
  anonymous?: boolean
}

type Pick2 = Pick<BuildTarget, 'buildId' | 'resonatorId'>

// the page's one report form and delete confirm; null while no leaderboard page is mounted
let host: { report: (b: Pick2) => void; remove: (b: Pick2) => void } | null = null

// whether the viewer saved a build, from cached reads: the build's social read, the account's saved list, or this
// browser's saves when signed out; null when none is cached
export function savedNow(buildId: string, signedIn: boolean): boolean | null {
  if (!signedIn) return savedHere(getLocalSaves(), buildId)
  const social = queryClient.getQueryData<BuildSocialResponse>(lbKeys.buildSocial(buildId))
  if (social) return social.bookmarked
  const list = queryClient.getQueryData<BookmarksResponse>(lbKeys.bookmarks())
  return list ? list.builds.some((b) => b.buildId === buildId) : null
}

export function useBuildActions() {
  const { me } = useScope()
  const signedIn = Boolean(me?.account)
  return useMemo(() => {
    const setSocial = (buildId: string, change: (s: BuildSocialResponse) => BuildSocialResponse) =>
      queryClient.setQueryData<BuildSocialResponse>(lbKeys.buildSocial(buildId), (s) => s ? change(s) : s)

    const save = async (b: BuildTarget) => {
      if (!signedIn) {
        const on = toggleLocalSave({ buildId: b.buildId, resonatorId: b.resonatorId, formId: b.formId,
          player: { uid: b.uid, buildId: b.buildId, name: b.name, ...(b.anonymous ? { anonymous: b.anonymous } : {}) } })
        if (on == null) notify(messages.savesFull(SAVE_CAP), true)
        else notify(on ? messages.buildSavedHere : messages.buildUnsaved)
        return
      }
      // read the social state of an unopened build first, for the toggle's direction
      let was: BuildSocialResponse
      try { was = await queryClient.ensureQueryData(lbq.buildSocial(b.buildId)) } catch (e) { failed(e); return }
      setSocial(b.buildId, (s) => ({ ...s, bookmarked: !was.bookmarked }))
      ;(was.bookmarked ? lbApi.unsave(b.buildId) : lbApi.save(b.buildId)).then(() => {
        void invalidate(lbKeys.bookmarks())
        notify(was.bookmarked ? messages.buildUnsaved : messages.buildSaved)
      }, (e: unknown) => { setSocial(b.buildId, () => was); failed(e) })
    }

    const hide = (buildId: string, hidden: boolean) => {
      lbApi.setHidden(buildId, !hidden).then(() => changed(messages.build(hidden)), failed)
    }

    return {
      signedIn,
      save,
      hide,
      report: (b: Pick2) => host?.report(b),
      remove: (b: Pick2) => host?.remove(b),
    }
  }, [signedIn])
}

export function BuildActionsHost() {
  const [params, setParams] = useSearchParams()
  const confirmation = useConfirm()
  const [report, setReport] = useState<Pick2 | null>(null)
  // the form mounts on first open and stays on its last build, for the modal's exit animation
  const [shown, setShown] = useState<Pick2 | null>(null)
  if (report && report !== shown) setShown(report)

  const remove = (b: Pick2) => confirmation.confirm({
    title: 'Delete this build?',
    message: `only you can resubmit this ${resName(b.resonatorId)} card again.`,
    confirmLabel: 'Cool, delete.',
    cancelLabel: 'Keep it',
    variant: 'danger',
    onConfirm: () => {
      lbApi.deleteBuild(b.buildId).then(() => {
        // a deleted build closes its row and clears its cached reads, because an open ?build= of a deleted build otherwise
        // redirects between /me and its share address
        if (params.get('build') === b.buildId) setParams((prev) => { const next = new URLSearchParams(prev); next.delete('build'); return next }, { replace: true })
        for (const kind of ['build', 'build-social', 'cell', 'cell-benchmarks'] as const) queryClient.removeQueries({ queryKey: [...lbKeys.every(kind), b.buildId] })
        queryClient.removeQueries({ queryKey: lbKeys.player({ uid: null, buildId: b.buildId }) })
        changed(messages.buildDeleted)
      }, failed)
    },
  })

  // the delete reads the page's current ?build=, so the host calls the latest callback
  const latest = useRef(remove)
  useEffect(() => { latest.current = remove })
  useEffect(() => {
    host = { report: setReport, remove: (b) => latest.current(b) }
    return () => { host = null }
  }, [])

  return (
    <>
      <ConfirmHost control={confirmation} portalTarget={mainPortal()} />
      {shown ? (
        <LbModal open={report != null} onClose={() => setReport(null)} over={resName(shown.resonatorId)} title="Report this build" className="lrp">
          <Suspense fallback={null}><ReportBuild key={shown.buildId} buildId={shown.buildId} onClose={() => setReport(null)} /></Suspense>
        </LbModal>
      ) : null}
    </>
  )
}
