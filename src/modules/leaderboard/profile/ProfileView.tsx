/*
  Author: Runor Ewhro
  description: a player's profile and every build they submitted, with the saved and account tabs on the viewer's own.
*/

import { Suspense, useEffect, useMemo, useState, type CSSProperties } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { Copy, ExternalLink, Link2, Palette, PenLine, Pin, PinOff, Search, VenetianMask } from 'lucide-react'
import type { MenuEntry } from '@/shared/ui/CtxMenu.tsx'
import type { PlayerProfileResponse } from '@/domain/leaderboard/api'
import { queryClient } from '@/shared/lib/queryClient'
import { lbApi } from '../core/api/client'
import { lbKeys, lbq } from '../core/api/queries'
import { canWrite, startActing, changed } from '../viewer/session'
import { failed } from '../core/toasts'
import { can } from '@/domain/leaderboard/permissions'
import { troubleOf } from '../viewer/sanctions'
import { isSection } from './account/sections'
import { errorText } from '../core/errors'
import { resName, wpnOf } from '../core/game'
import { pinOf, standingOf } from '../people/players'
import { playerPath, type Who } from '../core/routes'
import { pinsOnAccount, playerPinned, togglePlayerPin, usePins } from '../viewer/pins'
import { CopyIb, Ib } from '../core/ui/IconButtons'
import { TabButton } from '../core/ui/PageHead'
import { BuildHead } from '../build/cells'
import { BuildRow } from '../build/BuildRow'
import { Region } from '../core/ui/marks'
import { useScope } from '../core/scope'
import { useLbPref } from '../viewer/prefs'
import { openLooks } from '../viewer/looks'
import { PageMenu, type LinkAct } from '../menus/menus'
import { fmtUid, playerName } from '../core/text'
import { fromPlayer, type Row } from '../core/rows'
import { scroller, scrollUnder } from '../core/dom'
import { ProfileHeader } from './ProfileHeader'
import { seeRows } from '../core/seen'
import { useOpen } from '../viewer/open'
import { SavedView } from './SavedView'
import { applyDraft, beginDraft, editDraft, endDraft, MAX, pickImage, useDraftState } from '../people/draft'
import { accountAt, useProfileTab } from './tabs'
import { More } from './More'
import { SORT_BY, type Sort } from './sort'
import { Guest, NoUid } from './EmptyProfile'
import { AccountTab, ProfileEditor, tabLoading } from './lazyTabs'

// one player's list, with the resonator in place of the player
const OWN_LIST = { res: true, self: true }

// a decoded path, so an encoded and a typed unicode address compare equal
const plainPath = (path: string) => { try { return decodeURI(path) } catch { return path } }

export function ProfileView({ who, own }: { who: Who | null; own: boolean }) {
  const { me, session } = useScope()
  const { search: query, pathname } = useLocation()
  const navigate = useNavigate()
  const pins = usePins()
  const [sort, setSort] = useLbPref('profile', 'sort')
  const [tab, setTab] = useProfileTab(own)
  const [q, setQ] = useState('')
  // while a draft is open, the own profile shows it
  const drafting = useDraftState()
  const draft = own ? drafting.draft : null
  const editing = draft != null
  // drop the draft when the page unmounts
  useEffect(() => endDraft, [])
  const [open, setOpen, toggle] = useOpen()

  const uid = who?.uid ?? null, buildId = who?.buildId ?? '', slug = who?.slug
  // the own profile is read privately, with hidden builds across all the viewer's uids
  const myUids = own ? me?.uids ?? [] : []
  const focus = myUids[0] ?? null
  const ownUid = focus?.uid ?? null
  const ownRead = useQuery({ ...lbq.myProfile(), enabled: Boolean(ownUid) })
  const otherRead = useQuery({ ...lbq.player({ uid, buildId, slug }), enabled: !ownUid && Boolean(slug || uid || buildId) })
  const read = ownUid ? ownRead : otherRead
  const base: PlayerProfileResponse | null = read.data ?? null
  const profile = applyDraft(base, draft)
  const error = read.error
  // replace an address by uid, build or earlier slug with the account's current one (/leaderboard/p/<slug>); the
  // owner's own page stays at /me
  const home = base?.slug ? playerPath({ uid: null, buildId: '', slug: base.slug }) : null
  const moveTo = who && home && plainPath(pathname) !== plainPath(home) ? home : null
  useEffect(() => {
    if (!moveTo || !base?.slug) return
    if (!own) queryClient.setQueryData(lbKeys.player({ uid: null, buildId: '', slug: base.slug }), base)
    navigate(`${moveTo}${query}`, { replace: true })
  }, [moveTo, base, own, navigate, query])

  // the pin count and the viewer's own pin, by uid, or by a build when the uid is hidden
  const socialRef = profile ? profile.uid ?? profile.builds[0]?.buildId ?? null : null
  // the identifier a curator acts as the person by: their account's address, else their uid
  const actAs = profile && can(me?.account?.roles ?? [], 'accounts.act') ? profile.slug ? { slug: profile.slug } : profile.uid ? { uid: profile.uid } : null : null
  // undefined while loading; null when it could not be read
  const socialRead = useQuery({ ...lbq.playerSocial(socialRef ?? ''), enabled: Boolean(socialRef) })
  const social = socialRead.isError ? null : socialRead.data
  // an active mute, suspension or ban marks the Account tab
  const sanctionsRead = useQuery({ ...lbq.sanctions(), enabled: own && Boolean(me?.account) })
  const trouble = own ? troubleOf(me, sanctionsRead.data?.sanctions) : null
  const search = new URLSearchParams(query)

  const standing = useMemo(() => standingOf(profile), [profile])
  const rows = useMemo(() => base ? base.builds.map((b) => fromPlayer(base, b)) : [], [base])
  useEffect(() => seeRows(rows), [rows])
  // featured builds first, in the owner's order, then the rest by the selected sort
  const featured = profile?.profile?.featured
  const sorted = useMemo(() => {
    const lead = (x: Row) => { const i = featured?.indexOf(x.buildId) ?? -1; return i < 0 ? Infinity : i }
    const by = (a: Row, b: Row) => sort === 'res'
      ? resName(a.resonatorId).localeCompare(resName(b.resonatorId)) || SORT_BY.score(b) - SORT_BY.score(a)
      : SORT_BY[sort](b) - SORT_BY[sort](a)
    return [...rows].sort((a, b) => lead(a) - lead(b) || by(a, b))
  }, [rows, sort, featured])
  const term = q.trim().toLowerCase()
  const visible = term ? sorted.filter((x) => resName(x.resonatorId).toLowerCase().includes(term)
    || (x.weaponId ? wpnOf(x.weaponId)?.name.toLowerCase().includes(term) : false)) : sorted

  // wait for the session, because the signed-out state is unknown until it loads
  if (own && session === 'unknown') return <main className="lpage pf"><div className="empty">loading...</div></main>
  if (own && !me?.uids.length && !me?.account) return <Guest />
  if (own && !me?.uids.length) return me ? <NoUid me={me} /> : <Guest />
  if (error && !profile) return <main className="lpage pf"><div className="empty">{errorText(error)}</div></main>
  if (!profile) return <main className="lpage pf"><div className="empty">loading...</div></main>

  const name = playerName({ name: profile.name })
  const hidden = own ? Boolean(focus?.hideUid) : !profile.uid
  // only the owner can open an anonymous profile
  const anonymous = own && Boolean(focus?.anonymous)
  const shownUid = own ? ownUid : profile.uid
  const pin = pinOf(profile, standing)
  const pinned = pin ? playerPinned(pins, pin) : false
  const best = standing.best
  // add the viewer's own pin to the count, which was read before it
  const pinnedBy = social?.followers == null ? null
    : social.followers + (pinsOnAccount() && !own ? Number(pinned) - Number(social.following) : 0)
  const doc = profile.profile
  const linkPath = () => home ?? playerPath(profile.uid && !hidden ? { uid: profile.uid, buildId: '' }
    : { uid: null, buildId: best?.buildId ?? buildId })
  const linkTo = () => `${location.origin}${linkPath()}`
  // the page's background context menu with the profile's actions
  const pageEntries = (links: LinkAct): MenuEntry[] => draft ? [] : own ? [
    { id: 'profile:edit', label: 'Edit profile', icon: <PenLine size="1em" />, onSelect: editProfile },
    ...(canSave ? [{ id: 'profile:looks', label: 'Card looks', icon: <Palette size="1em" />, onSelect: () => openLooks() }] : []),
    ...(anonymous ? [] : [{ id: 'profile:copy', label: 'Copy link', icon: <Link2 size="1em" />, onSelect: () => links.copy(linkPath()) }]),
  ] : [
    ...(pin ? [{ id: 'profile:pin', label: pinned ? 'Unpin player' : 'Pin player', icon: pinned ? <PinOff size="1em" /> : <Pin size="1em" />, onSelect: () => togglePlayerPin(pin) }] : []),
    { id: 'profile:copy', label: 'Copy link', icon: <Link2 size="1em" />, onSelect: () => links.copy(linkPath()) },
  ]
  const avatar = doc?.avatar ? lbApi.mediaUrl(doc.avatar) : null
  const banner = doc?.banner ? lbApi.mediaUrl(doc.banner) : null
  const canSave = Boolean(me?.account)
  const shownName = doc?.displayName ?? name
  const editProfile = () => canWrite(me) ? base && beginDraft(base) : navigate(accountAt('signin'), { replace: true })
  const media = (pic: 'avatar' | 'banner') => drafting.busy === pic ? 'uploading' as const
    : draft?.[pic] && drafting.media.get(draft[pic]!) === 'pending' ? 'review' as const : null
  // a featured build opens its row in the list and scrolls it under the sticky bar and head
  const openFeatured = (id: string) => {
    setTab('builds')
    // an active filter can exclude the featured row
    setQ('')
    setOpen(id)
    requestAnimationFrame(() => requestAnimationFrame(() => {
      const el = scroller()?.querySelector<HTMLElement>(`[data-row="${CSS.escape(id)}"]`)
      if (el) scrollUnder(el, { gap: 12 })
    }))
  }

  // a player's accent sets their whole page's colours: the leaderboard colour (--res) and the app accent its controls
  // read
  const ink = doc?.accent ? { '--res': doc.accent, '--accent': doc.accent, '--accent-2': `color-mix(in srgb, ${doc.accent} 74%, var(--text))` } as CSSProperties : undefined
  return (
    <main className={`lpage pf${ink ? ' tint' : ''}`} style={ink}>
      <PageMenu entries={pageEntries} />
      <ProfileHeader angel={profile.angel ? { accent2: doc?.accent2 ?? null } : null} accent={doc?.accent ?? null} avatar={avatar} banner={banner} avatarFrame={doc?.avatarFrame} bannerFrame={doc?.bannerFrame} name={shownName} ign={shownName !== name ? name : null} joined={profile.firstSeenAt ?? null}
        meta={<><Region region={profile.region} />
          {own && myUids.length > 1 ? myUids.map((row) => (
            <span key={row.uid} className="pfb-uid">
              UID <b>{fmtUid(row.uid)}</b>
              <CopyIb small icon={Copy} label="Copy UID" text={() => row.uid} />
              {row.hideUid ? <em>hidden from others</em> : null}{row.anonymous ? <em>anonymous to others</em> : null}
            </span>
          )) : <>
            {shownUid && !(hidden && !own) ? <span className="pfb-uid">UID <b>{fmtUid(shownUid)}</b><CopyIb small icon={Copy} label="Copy UID" text={() => shownUid} />{own && hidden ? <em>hidden from others</em> : null}</span>
              : null}
            {anonymous ? <span className="pfb-uid"><em>anonymous to others</em></span> : null}
          </>}</>}
        bio={doc?.bio ?? null}
        links={doc?.links.length ? <div className="pfb-links">{doc.links.map((link) => (
          <a key={link.url} href={link.url} target="_blank" rel="noopener noreferrer nofollow ugc"><ExternalLink className="lu" aria-hidden="true" />{link.label}</a>
        ))}</div> : null}
        pinnedBy={social?.followers != null ? pinnedBy : null}
        tools={own ? <>
          <Ib icon={PenLine} label="Edit profile" onClick={editProfile} />
          {canSave ? <Ib icon={Palette} label="Card looks" onClick={() => openLooks()} /> : null}
          {anonymous ? null : <CopyIb icon={Link2} label="Copy link" text={linkTo} />}
        </> : <>
          {pin ? <Ib icon={Pin} label={pinned ? 'Unpin player' : 'Pin player'} on={pinned} className="txt" onClick={() => togglePlayerPin(pin)}>{pinned ? 'Pinned' : 'Pin'}</Ib> : null}
          <CopyIb icon={Link2} label="Copy link" text={linkTo} />
          {actAs ? <Ib icon={VenetianMask} label="Act as" onClick={() => startActing(actAs).catch(failed)} /> : null}
          {socialRef ? <More refKey={socialRef} social={social} /> : null}
        </>}
        rows={rows} featured={featured ?? []} open={tab === 'builds' ? open : null} onOpen={openFeatured}
        onEditFeatured={own ? editProfile : null}
        edit={draft ? {
          name: draft.displayName, onName: (displayName) => editDraft({ displayName }),
          bio: draft.bio, onBio: (bio) => editDraft({ bio }),
          links: draft.links, onLinks: (links) => editDraft({ links }),
          onFeature: (id) => editDraft(({ featured: f }) => ({ featured: f.includes(id) ? f.filter((x) => x !== id) : f.length < MAX.featured ? [...f, id] : f })),
          onFrame: (pic, frame) => editDraft({ [`${pic}Frame`]: frame }),
          onPick: pickImage, onClear: (pic) => editDraft({ [pic]: null, [`${pic}Frame`]: null }),
          status: { avatar: media('avatar'), banner: media('banner') },
        } : null} />

      {editing && profile ? <Suspense fallback={tabLoading}><ProfileEditor profile={profile} rows={rows} onSaved={(message) => changed(message)} /></Suspense> : <>

      <div className="av-bar">
        <div className="pf-tabs" role="tablist">
          <TabButton on={tab === 'builds'} onClick={() => setTab('builds')} count={rows.length}>{own ? 'Your builds' : 'Builds'}</TabButton>
          {own && canSave ? <TabButton on={tab === 'saved'} onClick={() => setTab('saved')}>Saved</TabButton> : null}
          {own ? <TabButton on={tab === 'account'} onClick={() => setTab('account')} bad={Boolean(trouble)} title={trouble ? 'your account has a running sanction' : undefined}>
            Account{trouble ? <i className="pf-dot" aria-label="needs attention" /> : null}</TabButton> : null}
        </div>
        {tab === 'builds' ? <label className="fld"><Search size={12} strokeWidth={2.4} /><input value={q} onChange={(event) => setQ(event.target.value)}
          placeholder="filter by resonator or weapon" autoComplete="off" aria-label="filter by resonator or weapon" /></label> : null}
      </div>
      {/* one boundary for every tab, which shows the current tab until the next one's code loads */}
      <Suspense fallback={tabLoading}><div key={tab} className="pf-room">
      {tab === 'saved' && own && canSave ? <SavedView />
        : tab === 'account' && own && me ? <AccountTab me={me} profile={profile} initialSection={isSection(search.get('s')) ? search.get('s') as never : null} />
        : <>
      <BuildHead o={OWN_LIST} sort={sort} onSort={(k) => setSort((cur) => cur === k ? 'score' : k as Sort)} />
      <div id="list">
        {visible.length ? visible.map((x, i) => (
          <BuildRow key={x.buildId} x={x} i={i} o={OWN_LIST} mine={own} open={open === x.buildId} onToggle={toggle} />
        )) : <div className="empty">{term && rows.length ? <>no matches. <button onClick={() => setQ('')}>Clear filter</button></>
          : own ? 'no builds yet' : 'nothing visible here yet'}</div>}
        {own && visible.length ? <div className="foot">that's all~</div> : null}
      </div>
      </>}
      </div></Suspense>
      </>}
    </main>
  )
}
