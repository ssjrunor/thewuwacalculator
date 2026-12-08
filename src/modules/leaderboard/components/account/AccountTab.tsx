/*
  Author: Runor Ewhro
  description: the Account tab of the viewer's profile: logins, uids, privacy, blocks, sanctions and account deletion.
*/

import { useEffect, useState, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { LogOut, Shield } from 'lucide-react'
import type { LoginProvider, MeResponse, OwnSanction, PlayerProfileResponse } from '@/domain/leaderboard/api'
import type { ProfileDoc } from '@/domain/leaderboard/documents'
import { queryClient } from '@/shared/lib/queryClient'
import { mainPortal } from '@/shared/lib/portalTarget'
import { ConfirmHost } from '@/shared/ui/ConfirmationModal'
import { useConfirm } from '@/shared/hooks/useConfirmation'
import { APP_ROUTES } from '@/shared/lib/appRoutes'
import { lbApi } from '../../api/client'
import { invalidate, lbKeys, lbq } from '../../api/queries'
import { noteViewerChanged } from '../../chrome/chrome'
import { Claim, MARK, NAME, day, here } from '../../chrome/SignIn'
import { errorText } from '../../model/cardTrack'
import { dayText, initialOf } from '../../model/format'
import { fmtUid } from '../../model/listed'
import { playerName } from '../../model/players'
import { KIND, TROUBLE_WORD, covers, running, troubleOf } from '../../model/standing'
import { useScope } from '../../state/ctx'
import { said } from '../../chrome/toasts'

export type Section = 'signin' | 'uids' | 'privacy' | 'blocked' | 'status' | 'leave'
const SECTIONS: Section[] = ['signin', 'uids', 'privacy', 'blocked', 'status', 'leave']
export const isSection = (value: string | null): value is Section => SECTIONS.includes(value as Section)
const MAX_APPEAL = 2000

function Row({ mark, label, sub, hi, children }: { mark?: ReactNode; label: ReactNode; sub?: ReactNode; hi?: boolean; children?: ReactNode }) {
  return (
    <div className={`acr-r${hi ? ' hi' : ''}`}>
      {mark}
      <span className="acr-l"><b>{label}</b>{sub ? <small>{sub}</small> : null}</span>
      {children}
    </div>
  )
}

function Switch({ on, label, busy, onChange }: { on: boolean; label: string; busy?: boolean; onChange: (on: boolean) => void }) {
  return (
    <button type="button" role="switch" className={`acr-sw${on ? ' on' : ''}`} aria-checked={on} aria-label={label} disabled={busy} onClick={() => onChange(!on)}>
      <span>{on ? 'Shown' : 'Hidden'}</span><i aria-hidden="true" />
    </button>
  )
}

function Appeal({ s, onSent }: { s: OwnSanction; onSent: () => void }) {
  const [open, setOpen] = useState(false)
  const [body, setBody] = useState('')
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<string | null>(null)
  if (!open) return <div className="acr-apl"><button type="button" className="act" onClick={() => setOpen(true)}>Appeal</button></div>
  const send = () => {
    if (!body.trim()) return
    setBusy(true)
    setNote(null)
    lbApi.appeal(s.id, body.trim()).then(() => { setBody(''); setOpen(false); onSent() }, (e: unknown) => setNote(errorText(e))).finally(() => setBusy(false))
  }
  return (
    <form className="acr-apl open" onSubmit={(event) => { event.preventDefault(); send() }}>
      <textarea value={body} maxLength={MAX_APPEAL} rows={4} autoFocus placeholder="what should staff reconsider?" aria-label="Appeal" onChange={(event) => setBody(event.target.value)} />
      <div className="acr-apl-f">
        {note ? <span className="bad" role="alert">{note}</span> : <span>{body.length} / {MAX_APPEAL}</span>}
        <button type="button" className="act" onClick={() => setOpen(false)}>Cancel</button>
        <button type="submit" className="act go" disabled={busy || !body.trim()}>Send appeal</button>
      </div>
    </form>
  )
}

function Sanction({ s, now, onSent }: { s: OwnSanction; now: number; onSent: () => void }) {
  const live = running(s, now)
  const a = s.appeal
  return (
    <section className={`acr-sx${live ? ' live' : ''}`}>
      <header><b>{KIND[s.kind]}</b><span className={`acr-tag${live ? ' on' : ''}`}>{s.liftedAt ? 'Lifted' : live ? 'Active' : 'Ended'}</span><time>{dayText(s.createdAt)}</time></header>
      <Row label="Reason"><span className="acr-v">{s.reason}</span></Row>
      <Row label="Covers"><span className="acr-v">{covers(s)}</span></Row>
      {s.kind !== 'warn' ? <Row label="Until"><span className="acr-v">{s.liftedAt ? `lifted ${dayText(s.liftedAt)}` : s.expiresAt ? dayText(s.expiresAt) : 'until staff lift it'}</span></Row> : null}
      {a ? <Row label={a.status === 'open' ? 'Appeal sent' : a.status === 'granted' ? 'Appeal granted' : 'Appeal denied'} sub={dayText(a.decidedAt ?? a.createdAt)}>
        <span className="acr-v">{a.response ? <>{a.response}</> : <q>{a.body}</q>}</span></Row> : null}
      {live && a?.status !== 'open' ? <Appeal s={s} onSent={onSent} /> : null}
    </section>
  )
}

export function AccountTab({ me, profile, initialSection }: {
  me: MeResponse
  // the viewer's own profile, for the pin count switch
  profile: PlayerProfileResponse | null
  initialSection: Section | null
}) {
  const { changed, toast, go } = useScope()
  const account = me.account
  const sanctionsRead = useQuery({ ...lbq.sanctions(), enabled: Boolean(account) })
  const sanctions = sanctionsRead.data?.sanctions ?? null
  const blocksRead = useQuery({ ...lbq.blocks(), enabled: Boolean(account) })
  const blocks = blocksRead.data?.players ?? null
  const [offered, setOffered] = useState<LoginProvider[] | null | 'failed'>(null)
  useEffect(() => {
    if (offered) return
    lbApi.providers().then((r) => setOffered(r.providers), () => setOffered('failed'))
  }, [offered])
  // read once per load, so "running" stays stable while the viewer reads it
  const [now] = useState(() => Date.now())
  const trouble = troubleOf(me, sanctions, now)
  const [picked, setPicked] = useState<Section | null>(initialSection)
  // a link to another section (?s=) reseeds the pick
  const [seed, setSeed] = useState(initialSection)
  if (seed !== initialSection) { setSeed(initialSection); setPicked(initialSection) }
  const section: Section = picked ?? (trouble ? 'status' : 'signin')
  const [uidPick, setUidPick] = useState<string | null>(null)
  const focus = me.uids.find((u) => u.uid === uidPick) ?? me.uids[0] ?? null
  const [busy, setBusy] = useState(false)
  const confirmation = useConfirm()

  const run = (act: () => Promise<unknown>, done: string, after?: () => void) => {
    setBusy(true)
    act().then(() => { after?.(); changed(done) }, (e: unknown) => toast(errorText(e), true)).finally(() => setBusy(false))
  }

  const have = account?.logins.map((l) => l.provider) ?? []
  const left = Array.isArray(offered) ? offered.filter((p) => !have.includes(p)) : []
  const followers = profile?.profile?.privacy.followers ?? true
  const setFollowers = (on: boolean) => {
    const doc: ProfileDoc = { links: [], featured: [], ...(profile?.profile ?? {}), privacy: { followers: on } }
    run(() => lbApi.putProfile(doc), said.pinCount(on))
  }
  const patch = (uid: string, change: { hideUid?: boolean; anonymous?: boolean }, done: string) => run(() => lbApi.patchUid(uid, change), done)
  const unlink = (uid: string, linked: boolean) => confirmation.confirm({
    title: linked ? 'Unlink this UID?' : 'Let go of this UID?',
    message: `we will unlink UID ${fmtUid(uid)} from ${linked ? 'your account' : 'this browser'}. its builds stay. you can claim the UID again if you wish.`,
    confirmLabel: linked ? 'Unlink' : 'Let go',
    onConfirm: () => linked ? run(() => lbApi.unlinkUid(uid), said.uidUnlinked) : run(() => lbApi.release(uid), said.uidReleased),
  })
  const deleteAccount = () => confirmation.confirm({
    title: 'Delete your account?',
    message: 'pins, saves, card looks, presets and uploads are deleted for good. all builds stay on their UID profile. this cannot be undone.',
    confirmLabel: 'ffs delete it PLEASE!',
    cancelLabel: 'Keep it',
    variant: 'danger',
    onConfirm: () => {
      setBusy(true)
      lbApi.deleteAccount().then(() => { toast(said.accountDeleted); void noteViewerChanged(); go(APP_ROUTES.leaderboard) },
        (e: unknown) => toast(errorText(e), true)).finally(() => setBusy(false))
    },
  })
  const signOut = () => run(() => lbApi.logout(), said.signedOut)
  const unblock = (id: string) => {
    setBusy(true)
    lbApi.unblock(id).then((r) => { queryClient.setQueryData(lbKeys.blocks(), r); toast(said.unblocked) }, (e: unknown) => toast(errorText(e), true)).finally(() => setBusy(false))
  }

  const index: Array<{ key: Section; word: string; read: string; bad?: boolean }> = [
    { key: 'signin', word: 'Sign-in', read: account ? have.map((p) => NAME[p]).join(', ') : 'Card session' },
    { key: 'uids', word: 'UIDs', read: String(me.uids.length) },
    { key: 'privacy', word: 'Privacy', read: !focus ? '' : focus.anonymous ? 'Anonymous' : focus.hideUid ? 'UID hidden' : 'UID shown' },
    ...(account ? [
      { key: 'blocked' as const, word: 'Blocked', read: blocks ? String(blocks.length) : '' },
      { key: 'status' as const, word: 'Status', read: trouble ? TROUBLE_WORD[trouble] : sanctions ? 'Clear' : '', bad: Boolean(trouble) },
    ] : []),
    { key: 'leave', word: 'Leave', read: '' },
  ]

  const stop = account?.suspension ?? null
  const pane: Record<Section, [string, ReactNode, ReactNode]> = {
    signin: ['Sign-in', '', <>
      {account?.logins.map((l) => (
        <Row key={l.provider} mark={<span className={`acr-mk ${l.provider}`} aria-hidden="true">{MARK[l.provider]}</span>} label={NAME[l.provider]} sub={`last used ${day(l.lastUsedAt)}`}>
          {account.logins.length > 1 ? <button type="button" className="act" disabled={busy} onClick={() => run(() => lbApi.removeLogin(l.provider), said.loginRemoved(NAME[l.provider]))}>Remove</button>
            : <span className="acr-ok">Linked</span>}
        </Row>
      ))}
      {left.map((p) => (
        <Row key={p} mark={<span className={`acr-mk ${p}`} aria-hidden="true">{MARK[p]}</span>} label={NAME[p]} sub="not linked">
          <a className="act" href={lbApi.signInUrl(p, here())}>{account ? `Link ${NAME[p]}` : `Continue with ${NAME[p]}`}</a>
        </Row>
      ))}
      {offered === 'failed' ? <p className="acr-q" role="alert">sign-in options didn't load. <button type="button" className="lk" onClick={() => setOffered(null)}>Try again</button></p>
        : !offered ? <p className="acr-q">loading...</p>
        : !offered.length && !account ? <p className="acr-q">account sign-in isn't available here</p> : null}
    </>],
    uids: ['UIDs', '', <>
      {me.uids.map((u) => (
        <Row key={u.uid} hi={u.uid === focus?.uid && me.uids.length > 1} mark={<span className="acr-mk" aria-hidden="true">{initialOf(u.name)}</span>}
          label={u.name ?? 'Unnamed'} sub={`UID ${fmtUid(u.uid)}, ${u.linked ? 'on this account' : 'this browser only'}`}>
          <button type="button" className="act" disabled={busy} onClick={() => unlink(u.uid, u.linked)}>{u.linked ? 'Unlink' : 'Let go'}</button>
        </Row>
      ))}
      <div className="acr-claim">
        <span className="acr-l"><b>Claim {me.uids.length ? 'another' : 'a'} UID</b><small>card under 15 minutes old</small></span>
        <Claim />
      </div>
    </>],
    privacy: ['Privacy', '', <>
      {me.uids.length > 1 ? <div className="acr-pick" role="radiogroup" aria-label="UID">
        {me.uids.map((u) => <button key={u.uid} type="button" role="radio" aria-checked={u.uid === focus?.uid} className={u.uid === focus?.uid ? 'on' : ''} onClick={() => setUidPick(u.uid)}>{fmtUid(u.uid)}</button>)}
      </div> : null}
      {focus ? <>
        <Row label="UID" sub="masked on your builds when hidden">
          <Switch on={!focus.hideUid} label="Show UID" busy={busy} onChange={(on) => patch(focus.uid, { hideUid: !on }, said.uid(on))} />
        </Row>
        <Row label="Profile" sub="anon on the boards when hidden">
          <Switch on={!focus.anonymous} label="Show profile" busy={busy} onChange={(on) => patch(focus.uid, { anonymous: !on }, said.profile(on))} />
        </Row>
      </> : null}
      {account ? <Row label="Pin count" sub="on your profile">
        <Switch on={followers} label="Show pin count" busy={busy || !profile} onChange={setFollowers} />
      </Row> : null}
    </>],
    blocked: ['Blocked', "don't worry, we won't snitch.", <>
      {blocksRead.isError && !blocks ? <p className="acr-q" role="alert">{errorText(blocksRead.error)}</p>
        : !blocks ? <p className="acr-q">loading...</p>
        : !blocks.length ? <p className="acr-q">nobody blocked, how peaceful</p>
        : blocks.map((b) => (
          <Row key={b.id} mark={<span className="acr-mk" aria-hidden="true">{initialOf(playerName(b))}</span>} label={playerName(b)} sub={`since ${dayText(b.at)}`}>
            <button type="button" className="act" disabled={busy} onClick={() => unblock(b.id)}>Unblock</button>
          </Row>
        ))}
    </>],
    status: ['Status', stop ? <>{stop.kind === 'ban' ? 'banned' : 'suspended'} {stop.expiresAt ? `until ${dayText(stop.expiresAt)}` : 'until staff lift it'}.</>
      : trouble === 'muted' ? 'muted. profile edits, looks and uploads are paused for now.'
      : '', <>
      {sanctionsRead.isError && !sanctions ? <p className="acr-q" role="alert">{errorText(sanctionsRead.error)}</p>
        : !sanctions ? <p className="acr-q">loading...</p>
        : !sanctions.length ? <p className="acr-q"><Shield className="lu" aria-hidden="true" />all clear (^_^)</p>
        : sanctions.map((s) => <Sanction key={s.id} s={s} now={now} onSent={() => { toast(said.appealSent); void invalidate(lbKeys.sanctions()) }} />)}
    </>],
    leave: ['Leave', account ? "signing out keeps everything. deleting the account can't be undone." : "signing out forgets this browser's UIDs.", <>
      <Row label="Sign out" sub="this browser only"><button type="button" className="act" disabled={busy} onClick={signOut}><LogOut className="lu" aria-hidden="true" />Sign out</button></Row>
      {account ? <Row label={<span className="bad">Delete account</span>} sub="pins, saves, looks and uploads go">
        <button type="button" className="act danger" disabled={busy} onClick={deleteAccount}>Delete</button>
      </Row> : null}
    </>],
  }
  const [title, lead, body] = pane[section]

  return (
    <div className="acr">
      <nav className="acr-ix" aria-label="Account">
        {index.map((entry) => (
          <button key={entry.key} type="button" className={`${entry.key === section ? 'on' : ''}${entry.bad ? ' bad' : ''}`}
            aria-current={entry.key === section ? 'true' : undefined} onClick={() => setPicked(entry.key)}>
            <span>{entry.word}</span><small>{entry.read}</small>
          </button>
        ))}
      </nav>
      <div className="acr-pane" key={section}>
        <h3>{title}</h3>
        {lead ? <p>{lead}</p> : null}
        <div className="acr-rows">{body}</div>
      </div>
      <ConfirmHost control={confirmation} portalTarget={mainPortal()} />
    </div>
  )
}

type GuestSection = 'signin' | 'uids' | 'here'
const GUEST_SECTIONS: GuestSection[] = ['signin', 'uids', 'here']
export const isGuestSection = (value: string | null): value is GuestSection => GUEST_SECTIONS.includes(value as GuestSection)

// the Account tab signed out: the ways in, a UID claim, and what this browser stores until an account claims it
export function GuestAccount({ pins, saves, initialSection }: { pins: number; saves: number; initialSection: GuestSection | null }) {
  const [offered, setOffered] = useState<LoginProvider[] | null | 'failed'>(null)
  useEffect(() => {
    if (offered) return
    lbApi.providers().then((r) => setOffered(r.providers), () => setOffered('failed'))
  }, [offered])
  const [section, setSection] = useState<GuestSection>(initialSection ?? 'signin')
  // a link to another section (?s=) reseeds the pick
  const [seed, setSeed] = useState(initialSection)
  if (seed !== initialSection) { setSeed(initialSection); if (initialSection) setSection(initialSection) }
  const count = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`

  const index: Array<{ key: GuestSection; word: string; read: string }> = [
    { key: 'signin', word: 'Sign-in', read: 'Signed out' },
    { key: 'uids', word: 'UIDs', read: '0' },
    { key: 'here', word: 'This browser', read: count(pins + saves, 'item') },
  ]
  const pane: Record<GuestSection, [string, string, ReactNode]> = {
    signin: ['Sign-in', '', <>
      {Array.isArray(offered) ? offered.map((p) => (
        <Row key={p} mark={<span className={`acr-mk ${p}`} aria-hidden="true">{MARK[p]}</span>} label={NAME[p]} sub="not linked">
          <a className="act go" href={lbApi.signInUrl(p, here())}>Continue with {NAME[p]}</a>
        </Row>
      )) : null}
      {offered === 'failed' ? <p className="acr-q" role="alert">sign-in options didn't load. <button type="button" className="lk" onClick={() => setOffered(null)}>Try again</button></p>
        : !offered ? <p className="acr-q">loading...</p>
        : !offered.length ? <p className="acr-q">account sign-in isn't available here</p> : null}
    </>],
    uids: ['UIDs', '', <>
      <div className="acr-claim">
        <span className="acr-l"><b>Claim a UID</b><small>card under 15 minutes old</small></span>
        <Claim />
      </div>
    </>],
    here: ['This browser', '', <>
      <Row label="Pins" sub="boards and players you follow"><span className="acr-v">{count(pins, 'pin')}</span></Row>
      <Row label="Saved builds"><span className="acr-v">{count(saves, 'build')}</span></Row>
      <Row label="Looks" sub="accent, avatar, banner and card looks"><span className="acr-v">needs an account</span></Row>
      <Row label="Inbox" sub="new scores, lost #1 spots and staff notes"><span className="acr-v">needs an account</span></Row>
    </>],
  }
  const [title, lead, body] = pane[section]
  return (
    <div className="acr">
      <nav className="acr-ix" aria-label="Account">
        {index.map((entry) => (
          <button key={entry.key} type="button" className={entry.key === section ? 'on' : ''}
            aria-current={entry.key === section ? 'true' : undefined} onClick={() => setSection(entry.key)}>
            <span>{entry.word}</span><small>{entry.read}</small>
          </button>
        ))}
      </nav>
      <div className="acr-pane" key={section}>
        <h3>{title}</h3>
        {lead ? <p>{lead}</p> : null}
        <div className="acr-rows">{body}</div>
      </div>
    </div>
  )
}
