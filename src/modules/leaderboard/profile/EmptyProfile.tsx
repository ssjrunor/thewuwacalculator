/*
  Author: Runor Ewhro
  description: the own profile without builds to show: signed out, or signed in without a uid, with the uid claim and
               the account.
*/

import { Suspense } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { LogIn } from 'lucide-react'
import type { MeResponse } from '@/domain/leaderboard/api'
import { Ib } from '../core/ui/IconButtons'
import { Rule, TabButton } from '../core/ui/PageHead'
import { usePins } from '../viewer/pins'
import { useLocalSaves } from '../viewer/saves'
import { openSubmit } from '../viewer/submit'
import { isGuestSection, isSection } from './account/sections'
import { ProfileHeader } from './ProfileHeader'
import { AccountTab, GuestAccount, tabLoading } from './lazyTabs'
import { SavedView } from './SavedView'
import { accountAt, useProfileTab } from './tabs'

// the signed-out profile, with a sign-in prompt on the parts that require an account; saves are stored in this
// browser
export function Guest() {
  const [tab, setTab] = useProfileTab(true)
  const location = useLocation()
  const navigate = useNavigate()
  const saves = useLocalSaves()
  const pins = usePins()
  const section = new URLSearchParams(location.search).get('s')
  const toAccount = (to: 'signin' | 'uids') => navigate(accountAt(to), { replace: true })
  return (
    <main className="lpage pf">
      <ProfileHeader angel={null} accent={null} avatar={null} banner={null} name="sightseer" ign={null} joined={null}
        meta={<span className="pfb-uid"><em>now who are you...?</em></span>}
        bio={null}
        links={null} pinnedBy={null}
        tools={<Ib icon={LogIn} label="Sign in" className="txt go" onClick={() => toAccount('signin')}>Sign in</Ib>}
        rows={[]} featured={[]} open={null} onOpen={() => {}} onEditFeatured={null} />
      <div className="av-bar">
        <div className="pf-tabs" role="tablist">
          <TabButton on={tab === 'builds'} onClick={() => setTab('builds')}>Your builds</TabButton>
          <TabButton on={tab === 'saved'} onClick={() => setTab('saved')} count={saves.length || undefined}>Saved</TabButton>
          <TabButton on={tab === 'account'} onClick={() => setTab('account')}>Account</TabButton>
        </div>
      </div>
      <div key={tab} className="pf-room">
        {tab === 'saved' ? <SavedView local />
          : tab === 'account' ? <Suspense fallback={tabLoading}><GuestAccount pins={pins.boards.length + pins.players.length} saves={saves.length}
            initialSection={isGuestSection(section) ? section : null} /></Suspense>
          : <div className="empty">you have no linked UID, <button type="button" onClick={() => toAccount('uids')}>claim one</button> if you haven't or <button type="button"
            onClick={() => toAccount('signin')}>sign in</button></div>}
      </div>
    </main>
  )
}

// shown for a signed-in account without a uid, above the account
export function NoUid({ me }: { me: MeResponse }) {
  const location = useLocation()
  const navigate = useNavigate()
  const section = new URLSearchParams(location.search).get('s')
  return (
    <main className="lpage pf">
      <section className="k-band gate">
        <Rule word="Your profile" />
        <h1 className="pg-h1">Claim a UID</h1>
        <div className="gate-acts">
          <button type="button" className="act go" onClick={() => navigate(accountAt('uids'), { replace: true })}>Claim a UID</button>
          <button type="button" className="act" onClick={() => openSubmit()}>Submit a build</button>
        </div>
      </section>
      <div className="av-bar"><div className="pf-tabs" role="tablist"><TabButton on onClick={() => undefined}>Account</TabButton></div></div>
      <Suspense fallback={tabLoading}><AccountTab me={me} profile={null} initialSection={isSection(section) ? section : null} /></Suspense>
    </main>
  )
}
