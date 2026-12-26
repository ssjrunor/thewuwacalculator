/*
  Author: Runor Ewhro
  description: renders the authored privacy policy with shared legal-page metadata.
*/

import { useNavX } from '@/shared/navigation/useNavX'
import { ChevronLeft, Shield } from 'lucide-react'
import { CllpPageHeyf } from '@/shared/ui/CollapsiblePageHero'

export function PrvcPlcyPage() {
  const navigate = useNavX()

  return (
    <div className="page">
      <CllpPageHeyf
        variant="split"
        eyebrow="Legal"
        title="Privacy Policy"
        meta="Effective Date: 26 December 2026"
        layoutKey="privacy-hero"
        trailing={
          <button type="button" className="page-back-btn" onClick={() => navigate(-1)}>
            <ChevronLeft size="0.875rem" />
            Back
          </button>
        }
      />

      <div className="page-bento">
        <section className="page-tile page-tile--full">
          <div className="tile-header">
            <div className="tile-icon tile-icon--blue"><Shield /></div>
            <div className="tile-header-text">
              <h3>Your Privacy</h3>
              <p>How we handle your data</p>
            </div>
          </div>

          <div className="tile-prose">
            <p>
              thewuwacalculator is a fan-made tool designed to help users simulate and plan
              character builds. We value your privacy and aim to collect the minimum amount of personal
              information necessary to provide our services.
            </p>

            <h2>1. Data We Collect</h2>
            <ul>
              <li>
                <strong>Local Data Storage:</strong> Your calculator settings, team configurations, and
                preferences are stored locally in your browser using localStorage or similar methods. This
                data never leaves your device unless explicitly synced.
              </li>
              <li>
                <strong>Google Drive Sync (Optional):</strong> If you turn on Drive sync, or approve Drive
                access when signing in with Google, we access a private file in your{' '}
                <a
                  href="https://developers.google.com/drive/api/guides/appdata"
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  Google Drive AppData folder
                </a>{' '}
                to back up and restore your calculator data. When you connect Drive from the Calibration
                page, its access tokens stay in your browser. When you approve Drive at Google sign-in, we
                keep an encrypted refresh token on our server, so Drive sync works in any browser where you
                are signed in.
              </li>
              <li>
                <strong>Leaderboard Account (Optional):</strong> If you sign in with Discord or Google, we
                store the account ID that service gives us and your public profile from it: your name and
                avatar, plus your banner and accent colour from Discord. Copies of the avatar and banner
                images are stored on our server.
              </li>
              <li>
                <strong>Leaderboard Submissions:</strong> When you submit a Wuthering Waves character card,
                we store the card image, the UID and player name shown on it, and the build read from it.
                Submitted builds are public on the leaderboard. Card images are never shown publicly. We keep
                them, with the details our reader found, so a misread can be checked. Card images that cannot
                be read are deleted after 30 days. We do not store the card&apos;s link, only a keyed hash
                that recognises the same card again.
              </li>
              <li>
                <strong>Profile and Activity:</strong> The profile text, links and images you add, and the
                players and boards you follow, builds you bookmark, people you block, notifications, reports
                and appeals.
              </li>
              <li>
                <strong>Discord Linked Roles (Optional):</strong> If you connect linked roles from a Discord
                server, we keep your Discord ID and encrypted Discord tokens so we can update your role. We
                send Discord a number for the tier of your best listed build, and your profile address. If you
                remove the app in Discord, we delete these within about a week.
              </li>
              <li>
                <strong>Sign-in Cookie:</strong> One cookie keeps you signed in, or holding a UID you have
                claimed. We store only a hash of it. A sign-in lasts 180 days after you last use it, and a
                UID claimed without signing in lasts 30.
              </li>
              <li>
                <strong>Abuse Prevention:</strong> Your IP address is used to limit how often requests can
                be made, and is not stored with your account or builds. Cloudflare&apos;s request logs can
                hold it for a short time. Card submissions and reports pass a Cloudflare Turnstile bot check.
              </li>
            </ul>

            <p>We do <strong>not</strong> collect or store:</p>
            <ul>
              <li>Email addresses or passwords</li>
              <li>Any file in your Google Drive outside the app&apos;s own AppData folder</li>
              <li>Your Discord servers, friends or messages</li>
              <li>Non-anonymized tracking data</li>
            </ul>

            <h2>2. How Your Data is Used</h2>
            <p>We use your data to:</p>
            <ul>
              <li>Persist your preferences and character data between sessions</li>
              <li>Enable cloud backup and restore using Google Drive (if opted-in)</li>
              <li>Score and rank submitted builds, and show leaderboard profiles and notifications</li>
              <li>Keep the service safe through rate limits, bot checks and moderation</li>
            </ul>
            <p>
              We <strong>never sell</strong> your data. We share it only with the services that run the app:
              Cloudflare hosts our server and its storage, Google and Discord handle sign-in, and Google
              Drive holds your backups. Leaderboard builds and profiles are public by design.
            </p>
            <p>
              To fix problems, the site&apos;s curator can open a leaderboard account or UID and do what its
              owner can, except sign in or claim a UID. Each time is logged. Your account&apos;s Status shows
              how many times it was opened and when it last happened.
            </p>

            <h2>3. Data Security</h2>
            <p>
              All synced data is stored in the hidden AppData folder of your own Google Drive account. Only
              you and the app (with your permission) can access it.
            </p>
            <p>
              Leaderboard data is stored on Cloudflare. Google and Discord tokens are encrypted, and sign-in
              cookies are stored only as hashes. Our server data is backed up nightly, and backups are kept
              for 90 days.
            </p>

            <h2>4. Third-Party Services</h2>
            <p>
              We use <strong>Google OAuth</strong> for sign-in and AppData access. We request your basic
              profile (name and picture) and access to the app&apos;s AppData folder, which you can untick on
              Google&apos;s approval screen. We do not access your main Drive files.
            </p>
            <p>
              We use <strong>Discord OAuth</strong> for sign-in, with access to your public profile only.
            </p>
            <p>
              We use Google Analytics to measure overall site traffic. It loads on every visit and sets
              cookies with a random ID that recognise a returning browser. It records the pages you visit,
              referrers, your browser and device type, and your approximate location. Google Analytics does
              not log or store IP addresses. We do not link analytics to your leaderboard account, and we
              use it only for overall traffic figures. You can block it with your browser&apos;s cookie or
              tracker settings.
            </p>

            <h2>5. Your Rights</h2>
            <p>You may:</p>
            <ul>
              <li>Turn off Drive sync in any browser from the Calibration page</li>
              <li>
                Remove the app&apos;s access to your Google or Discord account at any time from that
                account&apos;s settings
              </li>
              <li>Remove a sign-in method or unlink a UID from your account</li>
              <li>Hide or delete your builds, hide your UID, or show as Anonymous on the leaderboard</li>
              <li>
                Delete your account. This removes your sign-in methods, profile, uploaded images, follows,
                bookmarks, blocks, notifications, appeals and stored tokens. Builds stay on the leaderboard
                under their UID, without your account. Moderation records are kept, and deleted data can
                remain in backups for up to 90 days.
              </li>
              <li>Delete all locally stored data via your browser</li>
              <li>Remove the synced backup from your Google Drive AppData folder</li>
            </ul>

            <p>
              For any concerns, contact me via{' '}
              <a href="mailto:i@ssjrunor.com?subject=Regarding%20the%20Calculator">email</a>.
            </p>

            <p className="page-last-updated">Last updated: 26 December 2026</p>
          </div>
        </section>
      </div>
    </div>
  )
}
