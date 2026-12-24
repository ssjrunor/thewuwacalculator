/*
  Author: Runor Ewhro
  description: renders the app header and route-specific controls.
*/

import { useState } from 'react'
import type { ReactNode } from 'react'
import Thewuwacalculator from '@/assets/thewuwacalculator.svg?react'
import { LINKS, SIMULATION_PAGES } from '@/application/navigation/appIndex'
import { APP_NAVIGATION } from '@/shared/lib/appRoutes'
import { AppGoRun } from '@/app/shell/AppGoRun'
import type { GoStop } from '@/app/shell/AppGoRun'
import { AppStamp } from '@/app/shell/AppStamp'
import { ThemeDrop } from '@/app/shell/ThemeDrop'
import { AxLink } from '@/shared/navigation/useNavX'
import { LinkGlyph } from '@/app/shell/linkGlyphs'
import { AppDrawer } from '@/app/shell/AppDrawer'
import { Tooltip } from '@/shared/ui/Tooltip'
import { AccountTools } from '@/application/account/AccountTools'
import { LbHeadTools, useServiceWord } from '@/modules/leaderboard/entry/head'

// header stops: the simulation surfaces, then the leaderboard
const HEAD_STOPS: GoStop[] = [
  ...SIMULATION_PAGES.map((page) => ({ key: page.id, name: page.name, to: page.to })),
  { key: 'leaderboard', name: APP_NAVIGATION.leaderboard.name, to: APP_NAVIGATION.leaderboard.to },
]

// one state field for both popups makes the drawer and the theme menu mutually exclusive
type HeadPop = 'drawer' | 'theme' | null

interface ChromeHeaderProps {
  at: string | null
  stamp?: () => void
  tools?: ReactNode
  onPort: (node: HTMLElement | null) => void
}

// the stamp on leaderboard pages, which shows the service's state while it is not fully open
function BoardStamp({ go }: { go?: () => void }) {
  return <AppStamp go={go} held={useServiceWord()} />
}

export function ChromeHeader({ at, stamp, tools, onPort }: ChromeHeaderProps) {
  const [pop, setPop] = useState<HeadPop>(null)

  return (
    <header className="ax-head">
      <AxLink className="ax-mark" to="/">
        <Thewuwacalculator className="ax-mark-glyph" aria-hidden="true" />
        <span className="ax-mark-word"><i>the</i>wuwa<i>calculator</i></span>
      </AxLink>

      <span className="ax-sep" aria-hidden="true" />

      <AppGoRun stops={HEAD_STOPS} at={at} />

      <div className="ax-tail">
        <div className="ax-port" ref={onPort} />

        <div className="ax-ctl">
          <AccountTools><LbHeadTools /></AccountTools>
          {tools}

          <ThemeDrop
            open={pop === 'theme'}
            onToggle={() => setPop((prev) => (prev === 'theme' ? null : 'theme'))}
            onClose={() => setPop(null)}
          />

          {LINKS.map((link) => (
            <Tooltip key={link.name} content={link.name} placement="bottom">
              <a className="ax-g"
                href={link.to}
                target="_blank"
                rel="noopener noreferrer"
                aria-label={link.name}
              >
                <LinkGlyph name={link.name} />
              </a>
            </Tooltip>
          ))}
        </div>

        <AppDrawer
          open={pop === 'drawer'}
          onToggle={() => setPop((prev) => (prev === 'drawer' ? null : 'drawer'))}
          onClose={() => setPop(null)}
        />

        <span className="ax-sep" aria-hidden="true" />

        {at === 'leaderboard' ? <BoardStamp go={stamp} /> : <AppStamp go={stamp} />}
      </div>
    </header>
  )
}
