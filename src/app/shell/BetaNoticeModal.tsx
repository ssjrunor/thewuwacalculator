/*
  Author: Runor Ewhro
  description: requires a timed acknowledgement of the beta notice once per day.
*/

import { useCallback, useEffect, useRef, useState } from 'react'
import { FlaskConical, TimerReset } from 'lucide-react'
import { AppModal } from '@/shared/ui/AppModal'
import { ModalShell } from '@/shared/ui/AppModalShell'
import { MODAL_EXIT_MS } from '@/shared/ui/useAppModal'
import {
  acknowledgeBetaNotice,
  closeBetaNotice,
  isBetaNoticeAcknowledgedToday,
} from '@/application/persistence/betaNotice'
import { APP_DISCORD } from '@/app/property'

const NOTICE_DELAY_MS = 10000
const COUNTDOWN_TICK_MS = 100
const DISCORD_URL = APP_DISCORD.invite

function countdownLabel(seconds: number) {
  return `${seconds} second${seconds === 1 ? '' : 's'}`
}

export function BetaNoticeModal() {
  const unlockAtRef = useRef<number | null>(null)
  const closeTimerRef = useRef<number | null>(null)
  const [secondsLeft, setSecondsLeft] = useState(NOTICE_DELAY_MS / 1000)
  const [canConfirm, setCanConfirm] = useState(false)
  const [closing, setClosing] = useState(false)
  const [dismissed, setDismissed] = useState(isBetaNoticeAcknowledgedToday)

  useEffect(() => {
    if (dismissed) return

    // measure elapsed time independently of timer delays in background tabs
    const unlockAt = performance.now() + NOTICE_DELAY_MS
    unlockAtRef.current = unlockAt

    const updateCountdown = () => {
      const remaining = Math.max(0, unlockAt - performance.now())
      setSecondsLeft(Math.ceil(remaining / 1000))

      if (remaining === 0) {
        setCanConfirm(true)
        window.clearInterval(interval)
      }
    }

    const interval = window.setInterval(updateCountdown, COUNTDOWN_TICK_MS)

    return () => {
      window.clearInterval(interval)
      if (closeTimerRef.current !== null) {
        window.clearTimeout(closeTimerRef.current)
      }
      unlockAtRef.current = null
    }
  }, [dismissed])

  const confirm = useCallback(() => {
    const unlockAt = unlockAtRef.current
    if (!canConfirm || unlockAt === null || performance.now() < unlockAt) {
      return
    }

    acknowledgeBetaNotice()
    setClosing(true)
    closeTimerRef.current = window.setTimeout(() => {
      setDismissed(true)
      closeBetaNotice()
      closeTimerRef.current = null
    }, MODAL_EXIT_MS)
  }, [canConfirm])

  if (dismissed) {
    return null
  }

  return (
    <AppModal
      state={{ visible: true, open: !closing, closing }}
      variant="beta-notice"
      ariaLabel="Welcome to the leaderboard beta"
      ariaDscrBy="beta-notice-description"
      dismissible={false}
      onClose={() => undefined}
    >
      <ModalShell className="bnm__frame">
        <header className="amdl__head">
          <span className="amdl__lead bnm__lead" aria-hidden="true">
            <FlaskConical />
          </span>
          <span className="amdl__title">
            <span className="amdl__over">Leaderboard beta</span>
            <h2 id="beta-notice-title">Hewo~!</h2>
          </span>
          <span className="amdl__fill" />
          <span
            id="beta-notice-countdown"
            className={`amdl__tag bnm__countdown${canConfirm ? ' is-accent' : ''}`}
            aria-live="polite"
          >
            <TimerReset aria-hidden="true" />
            {canConfirm ? 'Ready' : countdownLabel(secondsLeft)}
          </span>
        </header>

        <div className="amdl__pane bnm__body">
          <div id="beta-notice-description" className="amdl__prose bnm__intro">
            <p>bonjour, thanks for trying the leaderboard before at the WIP stage. Submit your builds, read the faqs, poke around the boards and profiles, and break whatever you can.</p>
            <p>
              This is an early preview intended to help shape the new experience. Expect parts of it to change while the beta is public
            </p>
            <p>IMPORTANT! for your sake and for mine, use this on a computer and not a mobile device. i cannot guarantee what you'll see on mobile if you do. (my best guess is that it looks ass)</p>
            <p>
              Found something broken or weird? Tell me on the{' '}
              <a href={DISCORD_URL} target="_blank" rel="noopener noreferrer">Discord</a>, i can't read your mind.
            </p>
          </div>

          <section className="amdl__grp" aria-labelledby="beta-notice-before-title">
            <h3 id="beta-notice-before-title" className="amdl__grp-name">
              Before you continue
            </h3>
            <ul className="bnm__points">
              <li>Scores can change when the scoring ruleset updates.</li>
              <li>Builds from uploaded images stay private until you submit it's bot card image address or staff verifies them.</li>
              <li>Boards, builds and accounts may be reset before the main release.</li>
              <li>some of you may find your builds on here already.</li>
            </ul>
          </section>
        </div>

        <footer className="amdl__foot">
          <button
            type="button"
            className="amdl__act is-go bnm__confirm"
            onClick={confirm}
            disabled={!canConfirm}
            aria-describedby="beta-notice-countdown"
          >
            I understand
          </button>
        </footer>
      </ModalShell>
    </AppModal>
  )
}
