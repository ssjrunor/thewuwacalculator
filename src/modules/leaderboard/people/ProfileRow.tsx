/*
  Author: Runor Ewhro
  description: a profile's row in the profiles index, with its banner, avatar, name, uid, builds, dates, bio and pin
               button; also the profile editor's preview.
*/

import type { CSSProperties } from 'react'
import { Link } from 'react-router-dom'
import { Pin } from 'lucide-react'
import { ContextTrigger } from '@/application/context-menu/ContextTrigger'
import type { ProfileListRow } from '@/domain/leaderboard/api'
import { lbApi } from '../core/api/client'
import { useScope } from '../core/scope'
import { agoLong, dayText, fmtUid, playerName, plural } from '../core/text'
import { pvPlayer } from '../core/ui/hoverMarks'
import { Ib } from '../core/ui/IconButtons'
import { Region } from '../core/ui/marks'
import { useGoClick } from '../core/ui/Ref'
import { useLbMenu } from '../menus/menus'
import { playerPinned, togglePlayerPin, usePins } from '../viewer/pins'
import { AngelLight, AngelMark, angelVars } from './Angel'
import { Framed } from './Framed'
import { LookAvatar } from './PlayerFace'

export function ProfileRow({ x, own }: { x: ProfileListRow; own: boolean }) {
  const { playerTo } = useScope()
  const click = useGoClick()
  const pins = usePins()
  const look = x.look
  const name = playerName({ name: x.name })
  const who = { uid: x.uid, buildId: x.buildId, slug: x.slug }
  const to = playerTo(who)
  const pinned = playerPinned(pins, who)
  const menu = useLbMenu()
  const angel = Boolean(look?.angel)
  const face = <LookAvatar look={look} name={name} className="pix-av" mono={false} />
  return (
    <ContextTrigger asChild ownsLinks ariaLabel={`${name} actions`} getItems={() => menu.player({ ...who, name, faces: x.resonators })}>
    <div className={`pix-row${look?.accent ? ' tuned' : ''}${look?.banner ? ' bn' : ''}${angel ? ' ang' : ''}`}
      style={{ ...(look?.accent ? { '--pa': look.accent } : {}), ...(angel ? angelVars(look?.accent, look?.accent2) : {}) } as CSSProperties}>
      {look?.banner ? <Framed className="pix-bn" src={lbApi.mediaUrl(look.banner)} frame={look.bannerFrame} /> : null}
      {angel ? <i className="pix-scrim" aria-hidden="true" /> : null}
      <Link to={to} className="pix-hit" onClick={click(to)} {...pvPlayer({ ...who, name: look?.displayName ?? x.name })}>
        {angel ? <span className="pix-pho">{face}<AngelLight /></span> : face}
        {angel ? null : <i className="pix-div" aria-hidden="true" />}
        <span className="pix-id">
          <span className="pix-l1">
            <b className="pix-nm">{name}</b>{angel ? <AngelMark /> : null}
            {x.uid ? <span className="pix-tag"><Region region={x.region} />{fmtUid(x.uid)}</span> : null}
            {own ? <span className="k-you">You</span> : null}
          </span>
          <span className="pix-l2">
            <span className="pix-bc">{plural(x.builds, 'build')}</span>
            <span className="pix-at">uploaded {agoLong(x.lastSeenAt)}</span>
            <span className="pix-at">joined {dayText(x.firstSeenAt)}</span>
            {x.bio ? <span className="pix-bio">{x.bio}</span> : null}
          </span>
        </span>
      </Link>
      <Ib icon={Pin} className="pix-pin" label={pinned ? `Unpin ${name}` : `Pin ${name}`} on={pinned}
        onClick={() => togglePlayerPin({ ...who, name, faces: x.resonators })} />
    </div>
    </ContextTrigger>
  )
}
