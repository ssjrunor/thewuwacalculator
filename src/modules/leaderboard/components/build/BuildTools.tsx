/*
  Author: Runor Ewhro
  description: actions for an opened build: save, copy link and report, and look, hide and delete for the owner.
*/

import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Bookmark, BookmarkCheck, Eye, EyeOff, Flag, Link2, Trash2 } from 'lucide-react'
import type { BuildSocialResponse } from '@/domain/leaderboard/api'
import { queryClient } from '@/shared/lib/queryClient'
import { mainPortal } from '@/shared/lib/portalTarget'
import { ConfirmHost } from '@/shared/ui/ConfirmationModal'
import { useConfirm } from '@/shared/hooks/useConfirmation'
import { lbApi } from '../../api/client'
import { invalidate, lbKeys, lbq } from '../../api/queries'
import { LbModal } from '../../chrome/LbModal'
import { errorText } from '../../model/cardTrack'
import { resName } from '../../model/format'
import { useScope } from '../../state/ctx'
import { SAVE_CAP, savedHere, toggleLocalSave, useLocalSaves } from '../../model/saves'
import { CopyIb, Ib } from '../IconButtons'
import { ReportBuild } from './ReportBuild'
import { said } from '../../chrome/toasts'

export function BuildTools({ buildId, resonatorId, formId, uid, name, anonymous, mine, hidden }: {
  buildId: string
  resonatorId: string
  formId: string
  uid: string | null
  // the player, for a build saved in this browser
  name: string | null
  anonymous?: boolean
  mine: boolean
  // the owner hid it from everyone else
  hidden: boolean
}) {
  const { me, playerTo, changed, toast } = useScope()
  const signedIn = Boolean(me?.account)
  const read = useQuery(lbq.buildSocial(buildId))
  // signed out, saves are kept in this browser
  const local = useLocalSaves()
  const social = read.data ? signedIn ? read.data : { ...read.data, bookmarked: savedHere(local, buildId) } : null
  const [report, setReport] = useState(false)
  // the report form mounts on first open and stays mounted so the modal can play its exit
  const [reportAsked, setReportAsked] = useState(false)
  if (report && !reportAsked) setReportAsked(true)
  const confirmation = useConfirm()

  const setSocial = (change: (s: BuildSocialResponse) => BuildSocialResponse) =>
    queryClient.setQueryData<BuildSocialResponse>(lbKeys.buildSocial(buildId), (s) => s ? change(s) : s)

  const save = () => {
    if (!signedIn) {
      const on = toggleLocalSave({ buildId, resonatorId, formId, player: { uid, buildId, name, ...(anonymous ? { anonymous } : {}) } })
      if (on == null) toast(said.savesFull(SAVE_CAP), true)
      else toast(on ? said.buildSavedHere : said.buildUnsaved)
      return
    }
    if (!social) return
    const was = social
    setSocial((s) => ({ ...s, bookmarked: !was.bookmarked }))
    ;(was.bookmarked ? lbApi.unsave(buildId) : lbApi.save(buildId)).then(() => {
      void invalidate(lbKeys.bookmarks())
      toast(was.bookmarked ? said.buildUnsaved : said.buildSaved)
    }, (e: unknown) => { setSocial(() => was); toast(errorText(e), true) })
  }
  const link = () => `${location.origin}${playerTo({ uid, buildId })}?build=${buildId}`

  const hide = () => {
    lbApi.setHidden(buildId, !hidden).then(() => changed(said.build(hidden)),
      (e: unknown) => toast(errorText(e), true))
  }
  const remove = () => confirmation.confirm({
    title: 'Delete this build?',
    message: `only you can resubmit this ${resName(resonatorId)} card again.`,
    confirmLabel: 'Cool, delete.',
    cancelLabel: 'Keep it',
    variant: 'danger',
    onConfirm: () => {
      lbApi.deleteBuild(buildId).then(() => changed(said.buildDeleted), (e: unknown) => toast(errorText(e), true))
    },
  })

  return (
    <span className="xtl" onClick={(event) => event.stopPropagation()}>
      {mine ? <>
        <Ib small icon={hidden ? Eye : EyeOff} label={hidden ? 'Show to everyone' : 'Hide from everyone'} on={hidden} className={hidden ? 'on' : undefined} onClick={hide} />
        <Ib small icon={Trash2} label="Delete" className="xtl-warn" onClick={remove} />
        <ConfirmHost control={confirmation} portalTarget={mainPortal()} />
      </> : <>
        <Ib small icon={social?.bookmarked ? BookmarkCheck : Bookmark} label={social?.bookmarked ? 'Saved' : 'Save'} on={social?.bookmarked} className={social?.bookmarked ? 'on' : undefined} onClick={save} />
        <CopyIb small icon={Link2} label="Copy link" text={link} />
        <i className="xtl-sep" />
        <Ib small icon={Flag} label="Report" className="xtl-warn" onClick={() => setReport(true)} />
        {reportAsked ? (
          <LbModal open={report} onClose={() => setReport(false)} over={resName(resonatorId)} title="Report this build" className="lrp">
            <ReportBuild key={buildId} buildId={buildId} onClose={() => setReport(false)} />
          </LbModal>
        ) : null}
      </>}
    </span>
  )
}
