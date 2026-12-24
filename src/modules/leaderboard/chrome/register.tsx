/*
  Author: Runor Ewhro
  description: what the leaderboard adds to the app's account: where the viewer's own pages are (its profile), the
               inbox kinds it sends (scored builds, lost #1 places), and the discord lines for the roles its scores
               grant (the server's features/discord/roles.ts tiers).
*/

import { Check, Crown } from 'lucide-react'
import type { NotificationItem } from '@/domain/app/api'
import { sharedResonatorId } from '@/domain/leaderboard/identity'
import { num, registerInboxKinds, str } from '@/application/account/inboxKinds'
import { registerDiscordResults, setAccountPlaces } from '@/application/account/places'
import { boardPath, LB } from '../core/routes'
import { pct1 } from '../core/text'
import { resFace, resName, scoreInk } from '../core/game'
import { messages } from '../core/toasts'

setAccountPlaces({
  home: (buildId) => buildId ? `${LB}/me?build=${buildId}` : `${LB}/me`,
  account: (section) => section ? `${LB}/me/account?s=${section}` : `${LB}/me/account`,
})

registerDiscordResults({
  solon: [messages.discordSolon, false],
  son: [messages.discordSon, false],
  none: [messages.discordNone, false],
})

const boardOf = (n: NotificationItem) => n.resonatorId ?? str(n.data as Record<string, unknown> | null, 'resonatorId')
const faceOf = (n: NotificationItem) => { const board = boardOf(n); const res = n.formId ?? (board && sharedResonatorId(board)); return res ? resFace(res) : null }
const named = (n: NotificationItem) => { const res = boardOf(n); return res ? <b>{resName(res)}</b> : <b>build</b> }
const home = (n: NotificationItem) => n.buildId ? `${LB}/me?build=${n.buildId}` : `${LB}/me`

registerInboxKinds({
  scored: { glyph: Check, face: faceOf, to: home, line: (n) => {
    const d = n.data as Record<string, unknown> | null
    const score = num(d, 'score'), rank = num(d, 'rank'), total = num(d, 'total')
    return <>your {named(n)} was scored! {score != null ? <em style={scoreInk(score)}>{pct1(score)}</em> : null}
      <small>{rank != null && total ? `#${rank} of ${total}` : 'unranked'}</small></>
  } },
  dethroned: { glyph: Crown, bad: true, face: faceOf, to: (n) => n.resonatorId ? boardPath(n.resonatorId) : home(n), line: (n) => {
    const score = num(n.data as Record<string, unknown> | null, 'score')
    return <><b>{n.actor?.name ?? 'Someone'}</b> took #1 on {boardOf(n) ? named(n) : 'a board'}{score != null ? <> with <em style={scoreInk(score)}>{pct1(score)}</em></> : null}</>
  } },
})
