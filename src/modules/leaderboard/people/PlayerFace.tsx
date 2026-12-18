/*
  Author: Runor Ewhro
  description: a player's avatar in its frame (under glass for an angel), or the first letter of their name, and the
               banner for a namecard.
*/

import type { RowLook } from '@/domain/leaderboard/api'
import type { ImageFrame } from '@/domain/leaderboard/documents'
import { lbApi } from '../core/api/client'
import { initialOf } from '../core/text'
import { AngelGlass } from './Angel'
import { Framed } from './Framed'

// `src` and `banner` are image addresses; `mono` renders the letter in the mono face
export function Avatar({ className, src, frame, banner = null, angel = false, name, mono = true }: {
  className: string
  src: string | null
  frame?: ImageFrame | null
  banner?: string | null
  angel?: boolean
  name: string | null | undefined
  mono?: boolean
}) {
  return src ? <Framed className={className} src={src} frame={frame}>{angel ? <AngelGlass src={src} frame={frame} banner={banner} /> : null}</Framed>
    : <span className={mono ? `${className} mono` : className}>{initialOf(name)}</span>
}

// a row look's avatar, with the letter from its display name, else the player's
export function LookAvatar({ look, name, className, mono }: { look: RowLook | null | undefined; name: string | null; className: string; mono?: boolean }) {
  return <Avatar className={className} src={look?.avatar ? lbApi.mediaUrl(look.avatar) : null} frame={look?.avatarFrame}
    banner={look?.banner ? lbApi.mediaUrl(look.banner) : null} angel={Boolean(look?.angel)} name={look?.displayName || name} mono={mono} />
}

// the background of an angel's namecard: the banner, or a plain one without it
export function NamecardBack({ look }: { look: RowLook }) {
  return look.banner ? <Framed className="k-nc-bg" src={lbApi.mediaUrl(look.banner)} frame={look.bannerFrame} /> : <span className="k-nc-bg" />
}
