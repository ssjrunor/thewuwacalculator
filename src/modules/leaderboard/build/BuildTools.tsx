/*
  Author: Runor Ewhro
  description: actions for an opened build: save, copy link and report, and look, hide and delete for the owner.
*/

import { useQuery } from '@tanstack/react-query'
import { Bookmark, BookmarkCheck, Eye, EyeOff, Flag, Link2, Trash2 } from 'lucide-react'
import { lbq } from '../core/api/queries'
import { buildPath } from '../core/routes'
import { savedHere, useLocalSaves } from '../viewer/saves'
import { useBuildActions } from '../menus/actions'
import { CopyIb, Ib } from '../core/ui/IconButtons'

export function BuildTools({ buildId, resonatorId, formId, uid, name, anonymous, mine, hidden, verified }: {
  buildId: string
  resonatorId: string
  formId: string
  uid: string | null
  // the player, for a build saved in this browser
  name: string | null
  anonymous?: boolean
  mine: boolean
  // hidden by the owner from everyone else
  hidden: boolean
  // read from a kuro card or verified by staff; only its owner can open an unverified build
  verified: boolean
}) {
  // the same actions as the build menus (menus/actions.tsx), which render the report form and delete confirm
  const act = useBuildActions()
  const read = useQuery(lbq.buildSocial(buildId))
  // signed out, saves are stored in this browser
  const local = useLocalSaves()
  const social = read.data ? act.signedIn ? read.data : { ...read.data, bookmarked: savedHere(local, buildId) } : null
  const target = { buildId, resonatorId, formId, uid, name, anonymous }
  const save = () => { if (act.signedIn && !social) return; void act.save(target) }
  // the build's share address, the same on every page; its preview is the build's, and it opens on the build's page
  // (page/BuildLink.tsx)
  const link = () => `${location.origin}${buildPath(buildId)}`

  return (
    <span className="xtl" onClick={(event) => event.stopPropagation()}>
      {mine ? <>
        <Ib small icon={hidden ? Eye : EyeOff} label={hidden ? 'Show to everyone' : 'Hide from everyone'} on={hidden} className={hidden ? 'on' : undefined} onClick={() => act.hide(buildId, hidden)} />
        {/* only a build visible to others, which excludes hidden and unverified ones */}
        {!hidden && verified ? <CopyIb small icon={Link2} label="Copy link" text={link} /> : null}
        <Ib small icon={Trash2} label="Delete" className="xtl-warn" onClick={() => act.remove(target)} />
      </> : <>
        <Ib small icon={social?.bookmarked ? BookmarkCheck : Bookmark} label={social?.bookmarked ? 'Saved' : 'Save'} on={social?.bookmarked} className={social?.bookmarked ? 'on' : undefined} onClick={save} />
        <CopyIb small icon={Link2} label="Copy link" text={link} />
        <i className="xtl-sep" />
        <Ib small icon={Flag} label="Report" className="xtl-warn" onClick={() => act.report(target)} />
      </>}
    </span>
  )
}
