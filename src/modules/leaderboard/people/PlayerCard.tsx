/*
  Author: Runor Ewhro
  description: a player's hover card: banner, avatar, names, uid, bio, and their featured or best builds. the viewer's
               own card reads their private profile or open draft.
*/

import type { CSSProperties } from 'react'
import { useQuery } from '@tanstack/react-query'
import { lbApi } from '../core/api/client'
import { lbq } from '../core/api/queries'
import { gradeInk, resName, resThumb } from '../core/game'
import { formOf, playerRun, unrankedWord } from '../core/rows'
import type { Who } from '../core/routes'
import { useScope } from '../core/scope'
import { fmtUid, initialOf, pct1, playerName } from '../core/text'
import { Region } from '../core/ui/marks'
import { playerPinned, usePins } from '../viewer/pins'
import { ownsPlayer } from '../viewer/session'
import { useMyProfile } from '../viewer/useMyProfile'
import { AngelLight, AngelMark, angelVars, ButtonFace } from './Angel'
import { applyDraft, useDraft } from './draft'
import { Framed } from './Framed'
import { Avatar } from './PlayerFace'

// a build's standing on its board as a bar length, 0 to 100
const standingBar = (rank: number | null, total: number) => rank != null ? (1 - (rank - 1) / Math.max(1, total)) * 100 : 0

export function PlayerCard({ who, name }: { who: Who; name: string | null }) {
  const { me } = useScope()
  const pins = usePins()
  const own = ownsPlayer(me, who)
  // read the viewer's own profile privately, with images pending approval, or the draft while they edit it
  const ownRead = applyDraft(useMyProfile(own), useDraft())
  const otherRead = useQuery({ ...lbq.player(who), enabled: !own }).data ?? null
  const p = own ? ownRead : otherRead
  const ref = p ? p.uid ?? p.builds[0]?.buildId ?? null : null
  const social = useQuery({ ...lbq.playerSocial(ref ?? ''), enabled: Boolean(ref) }).data ?? null

  if (!p) return (
    <div className="pvc-card wait">
      <div className="pvc-top"><span className="pvc-av mono">{initialOf(name)}</span>
        <div className="pvc-nm"><h3>{name ?? 'Player'}</h3><div className="pvc-meta"><span>loading...</span></div></div></div>
    </div>
  )

  const doc = p.profile
  const accent = doc?.accent ?? null
  const banner = doc?.banner ? lbApi.mediaUrl(doc.banner) : null
  const avatar = doc?.avatar ? lbApi.mediaUrl(doc.avatar) : null
  const shown = doc?.displayName ?? playerName({ name: p.name ?? name })
  const ign = doc?.displayName && p.name && doc.displayName !== p.name ? p.name : null
  const angel = Boolean(p.angel)
  const tuned = Boolean(accent || banner || angel)
  // the profile header's builds: featured first, then each other board's best
  const { picked, run } = playerRun(p.builds, doc?.featured ?? [], (b) => b.drawnAt)
  const shownBuilds = run.slice(0, picked.length ? 4 : 3)
  const atTop = p.builds.filter((b) => b.rank === 1).length
  const pinnedBy = social?.followers ?? 0
  const pinned = !own && playerPinned(pins, who)

  return (
    <div className={`pvc-card${tuned ? ' tuned' : ''}${angel ? ' ang agb' : ''}`}
      style={{ ...(accent ? { '--me': accent } : {}), ...(angel ? angelVars(accent, doc?.accent2) : {}) } as CSSProperties}>
      {angel ? <><ButtonFace /><AngelLight /></> : null}
      <div className="pvc-top">
        {banner ? <Framed className="pvc-ban" src={banner} frame={doc?.bannerFrame} /> : <span className="pvc-ban wash" />}
        <Avatar className="pvc-av" src={avatar} frame={doc?.avatarFrame} banner={banner} angel={angel} name={shown} />
        <div className="pvc-nm">
          {angel ? <div className="pvc-hl"><h3>{shown}</h3><AngelMark entry /></div> : <h3>{shown}</h3>}
          <div className="pvc-meta"><Region region={p.region} />{p.uid ? <span>UID {fmtUid(p.uid)}</span> : null}{ign ? <span>aka {ign}</span> : null}{pinned ? <span className="pvc-pin">PINNED</span> : null}</div>
        </div>
        {doc?.bio ? <p className="pvc-bio">{doc.bio}</p> : null}
      </div>
      <div className="pvc-body">
        <div className="pvc-h">{picked.length ? 'Featured' : 'Best builds'}<span><b>{p.builds.length}</b> builds</span><span><b>{atTop}</b> at #1</span>
          {pinnedBy > 0 ? <span><b>{pinnedBy}</b> pin{pinnedBy > 1 ? 's' : ''}</span> : null}</div>
        {shownBuilds.length ? (
          <div className="pvc-feat" style={{ '--n': Math.max(3, shownBuilds.length) } as CSSProperties}>{shownBuilds.map((b, i) => (
            <div key={b.buildId} style={{ '--i': i, '--g': gradeInk(b.score), '--p': `${standingBar(b.rank, b.total).toFixed(0)}%` } as CSSProperties}>
              <img src={resThumb(formOf(b))} alt={resName(b.resonatorId)} decoding="async" />
              <b>{b.score != null ? pct1(b.score) : '-'}</b>
              <em>{b.rank != null ? `#${b.rank}/${b.total}` : unrankedWord(b)?.toLowerCase()}</em><i />
            </div>))}
          </div>
        ) : <div className="pvc-rel"><span>no scored builds here</span></div>}
        {own ? <div className="pvc-rel"> <span>your profile</span></div> : null}
      </div>
    </div>
  )
}
