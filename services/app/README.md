# App service

The server behind thewuwacalculator: accounts and sign-in, documents, media, moderation, shares, Drive sync, service notices, and the
leaderboard, which is a feature on it with its own notes in [src/leaderboard/README.md](src/leaderboard/README.md). The privacy policy is
the app's `/privacy` page (`src/modules/read/pages/PrivacyPolicyPage.tsx`).

## Timeline

| Date | What happened |
|---|---|
| 2026-11-06 | the Cloudflare database, buckets and queues were created |
| 2026-12-17 | the server was restructured into layers |
| 2026-12-20 | the API and scorer were last deployed |
| 2026-12-23 | the server became the app's: accounts and the platform split from the leaderboard, and shares and drive sync moved in |
| 2026-12-24 | the D1 migrations were folded into one |

## Workers

| Worker | Entry | Work |
|---|---|---|
| `twc-leaderboard-api` | `src/entries/api.ts`, routed in `apiWorker.ts` | the HTTP API, the crons, the card read queue and the Durable Objects |
| `twc-leaderboard-scorer` | `src/entries/scorer.ts` | the leaderboard's engine and score queues |

The names are from when the server had only the leaderboard. Neither Worker has a public address: the site Worker forwards `/api/*` through
its `SERVER` binding.

The API Worker has two crons. The hourly one runs upkeep, copies the boards to backup storage once a day and posts alerts. The five-minute one
pushes due Discord roles, checks for urgent alerts and restarts a rollout alarm that was lost. Both are skipped while background work is
frozen, and alerts wait until planned work ends.

`src` has two halves. `platform/` is the app's server: accounts, sign-in, people, inbox, moderation, media, documents, service state, shares and
drive sync. `leaderboard/` is a feature on it. The platform imports nothing from the leaderboard, which registers its parts through
`platform/features/extensions.ts` from `leaderboard/features/register.ts`.

The platform calls a feature at nine points (`src/platform/features/extensions.ts`):

| Point | What the leaderboard registers |
|---|---|
| UID changes | updating its boards when a UID is hidden, anonymous or banned |
| Discord role | the build tier |
| readiness | its checks for `/readyz` |
| inbox builds | the resonator form of a build an item names |
| document checks | a profile's featured builds are from the account's UIDs |
| cited records | the report a sanction names |
| account deletion | the rows deleted with the account |
| unread counts | the follow feed |
| player refs | the SQL for a player's shown build, used when the UID is hidden |

`tests/extensions.test.ts` checks that every point is filled.

## API

The app's routes are at `/api` and the leaderboard's at `/api/lb`, where the app's also answer. The types are in `src/domain/app/api.ts` and
`src/domain/leaderboard/api.ts`. Public reads are edge-cached under a key made of what the answer depends on, such as a board's version, so a
change is not served stale.

`/admin/*` is behind Cloudflare Access. The app's Staff tab uses the same handlers at `/staff/*`, where a session with a staff role is checked
by permission (`src/platform/auth/staff.ts`). The session cookie is `twc_session`, HttpOnly, on `/api`, and only a hash of the token is stored.

| Area | Routes |
|---|---|
| session and sign-in | `/me`, `/auth/*` |
| account | `/account`, its logins, UIDs, documents and sanctions, `/account/google/drive` |
| images | `/media` |
| people | `/notifications`, `/blocks`, `/sanctions/:id/appeal` |
| Discord roles | `/discord/roles/*` |
| app tools | `/shares`, `/exchange-code`, `/refresh-token` |
| service state | `/status`, `/readyz`, `/healthz` |
| staff | `/admin/*`: accounts, roles, acting sessions, appeals, documents, media, sanctions, Discord and status |

Sign-in is limited to 10 a minute per IP. An error is a JSON envelope with a code and a message (`src/platform/http/envelope.ts`), apart from
shares and Drive sync, which use the bodies their clients read.

## Accounts

An account is a sign-in (Discord, Google or both, one login each) with any number of UIDs. It has one profile, filled once from the provider
and then edited by the player, and it lists the builds of all its UIDs. UIDs that are hidden or anonymous are left out of what others see.
Blocks are of the account, so they cover UIDs linked later. The address is `/leaderboard/p/<slug>`, made from the shown name (`slugOf` in
`src/domain/app/people.ts`). A replaced slug leads to the account for 30 days.

Sign-in is OAuth with PKCE. A login is found by the provider's stable user id. An account always has at least one login. Its session lasts
180 days and is extended while it is used. A browser that proves a UID without signing in gets a claim session of 30 days, and signing in
links it.

A feature supplies the proof that a UID belongs to someone, and the only proof so far is the leaderboard's fresh card. Unlinking a UID
removes its builds from the profile, and linking it again needs a new proof.

For Discord linked roles (`src/platform/features/discord/roles.ts`) the app sends Discord one number, which a feature supplies: the
leaderboard's build tier. The member's tokens are sealed with `SESSION_KEY`. A row is marked due when a standing, link or sign-in changes,
and a five-minute cron pushes the due rows. Rows are also rechecked hourly. A member who removes the app is found within about a week, when
the token refresh is refused.

Inbox notifications are written in the same batch as their subject. Repeats on one subject merge into one unread row, and items from blocked
accounts are left out.

## Documents and images

A document is one JSON body per kind and owner, sent whole and parsed by a shared schema (`src/domain/leaderboard/documents.ts`):

| Kind | Belongs to | Reviewed by staff |
|---|---|---|
| `profile` | an account | yes |
| `featured` | an account | no |
| `card` | an account's resonator | yes |
| `views` | an account | no |

An uploaded image is pending until a moderator approves it, and only its owner and staff can read it before that. Rejecting one erases its
bytes. The server reads the type and size from the bytes. Avatars and banners are at most 6 MB and card art 4 MB, and avatars and banners can
be GIFs (`src/domain/app/media.ts`). The number of images waiting for review at once depends on the account's record
(`src/domain/app/trust.ts`):

| Level | Account | Pending images |
|---|---|---|
| new | under 3 days old, no linked UID, or sanctioned in the last 30 days | 2 |
| member | everyone else | 12 |
| trusted | 30 days old with no sanction in 90, or staff | 30 |

## Staff and moderation

| Role | Rank | Can do |
|---|---|---|
| Curator | 30 | everything an Exec can, plus rulesets, roles, acting as an account, service notices, and posting without review |
| Exec | 20 | reports, builds, cards, documents, images, sanctions, history and health |
| Angel | 10 | nothing extra; it is a profile look |

Staff manage only roles and accounts ranked below their own. Cloudflare Access counts as the owner, above every role. Permissions are in
`src/domain/app/permissions.ts`.

Sanctions apply to a UID or an account. A warning is only recorded. A mute blocks documents, uploads and presets. A suspension blocks every
action until it expires, and a ban until it is lifted. A banned UID is off every list, and lifting the ban restores its builds from stored
scores. A sanctioned account can read its sanctions and appeal each one, with one open appeal at a time. Granting the appeal lifts the
sanction.

In an acting session a curator uses the app as an account or UID ranked below them, after signing in to Cloudflare Access. The session lasts
an hour. It cannot sign in, claim a UID or read a Drive token, and the audit log names the curator.

Every staff change is written to `audit_log` in the same batch as the change.

## Shares

`POST /shares` stores an app export in the `SHARES` KV namespace for 90 days and returns a token and link. Shares are anonymous, at most
512 KB, and limited to 60 an hour per client address. The site's share pages read the same namespace.

## Drive sync

Drive sync backs the app's browser data up to the player's own Google Drive. `/exchange-code` and `/refresh-token` get Google tokens and store
nothing. A player who signs in to an account with Google and allows app data can also sync from any browser: the refresh token is stored,
sealed, as the account's drive grant, and `/account/google/drive` returns a new access token. Signing in without the permission, removing the
Google login or deleting the account deletes the grant.

## Service state

Notices of planned work and incidents are in the `STATUS` KV namespace, apart from D1, so they work while D1 is down. A notice sets a mode: open,
read-only (writes get a 503) or closed. It can cover the whole app or only the leaderboard. A notice starts by the clock and ends when staff
end it. `/status`, `/healthz` and `/readyz` always answer, and staff who manage the service pass in every mode. With no readable state the
service is open.

When storage fails, a public read is answered with its last cached copy if there is one.

## Storage

| Store | Contents |
|---|---|
| D1 (`migrations/0001_init.sql`) | accounts, sessions, social data, documents, media rows, moderation, the audit log, and the leaderboard's catalog and projections |
| R2 `twc-lb-cards` | uploaded images under `media/`, beside the leaderboard's card images; private, API Worker only |
| R2 `twc-lb-backups` | copies of D1 and of the boards |
| KV `SHARES`, `STATUS` | shares, and the service state |

The leaderboard's boards, queues and `twc-lb-data` bucket are in its own notes.

## AI checks

The app asks a model only through `src/platform/ai`. A task (`tasks.ts`) is one fixed question: a model, a prompt, a prompt version and a
daily budget in Neurons. `run.ts` runs a task for a feature, and the feature decides what the answer does. `workersAi.ts` is the one file
that knows the Workers AI binding (`AI`).

| Task | Model | What it reads | Who decides |
|---|---|---|---|
| `card_name` | Workers AI `@cf/qwen/qwen3.8-27b`, thinking on | the player name line of a Kuro card | `leaderboard/features/read/nameCheck.ts` |

Every check is a row in `ai_checks`: the task, what it looked at (the input's SHA-256), the model, the prompt version, the answer, its cost
and what the feature did with it (`agreed`, `disagreed`, `filled`, `suggested`). The same input under the same task, model and prompt
version reuses its answer. A change to a model or a prompt takes a new prompt version.

Each task has a mode in `settings` (`ai_mode:<task>`): `off`, `shadow` or `on`. A task with no stored mode runs in shadow: its answers are
recorded and shown to staff, and decide nothing. `GET /staff/ai` lists each task with today's checks, failures, Neurons and outcomes.
`POST /staff/ai/:task { mode }` sets a mode (`service.manage`).

No binding, the off mode, a spent daily budget, an error or a call over 60 seconds answers nothing, and the feature's work goes to staff as
it would without a model. Checks run in queue consumers and never in a request; `card_name` runs in the read consumer. A feature acts on an
answer only when another source agrees with it, and otherwise the answer is a suggestion for staff.

### `card_name`

When the reader doubts a name, the reader page returns the name line with the read (`read.evidence.name`, a 1280 x 60 PNG cut from the card
at 1920 x 1080). A card that prints no name sends none. In `on` mode a name the check reads the same as the reader is confirmed, and a name
the reader missed is filled when two fresh checks read it the same. In shadow, or when they differ, the report keeps the check's reading in
`reports.suggestion`, and the report pane offers it to staff as the build's name. On 2026-12-29 it read 35 of 35 doubted names on reported
cards, then 34 of 35 on a second run (以撒 as 以撤). Without thinking it read 32, Llama 4 Scout read 28 and Mistral Small 3.1 read 21. A check
costs about 42 Neurons, and Workers AI gives 10,000 a day free.

## Settings

| Var | Value | Meaning |
|---|---|---|
| `APP_ORIGIN` | `https://beta.thewuwacalculator.com` | the host serving the boards |
| `SESSION_TTL_S`, `ACCOUNT_SESSION_TTL_S` | `2592000`, `15552000` | claim sessions 30 days, accounts 180 days |
| `VERSION_CACHE_S` | `5` | how long a read's version is reused |
| `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD` | set in `wrangler.jsonc` | admin sign-in |

`src/env.ts` has every binding, var and secret of both Workers.

## Layers

Inside each half a module imports from its own layer or a lower one, which `tests/layers.test.ts` checks:

| Layer | Folders | Contents |
|---|---|---|
| 0 | `shared/` | ids, codecs, hashes, R2 keys, queue messages, packed formats |
| 1 | `db/` | D1 statements, one file per table group |
| 2 | `leaderboard/{board,submissions,scorer}/` | the boards, the card registry and the scorer, which do not import each other |
| 3 | `platform/{http,auth,ai}/`, `clients/` | routing, cache, limits, sessions, staff, ai checks, outside services |
| 4 | `features/` | one folder per area, each with its route table |
| 5 | `entries/` | the Worker entries |

The server reaches the site only through `@app/property`, `@app/contract/*`, `@lb/contract/*`, `@lb/scoring` and `@lb/parser-version`, which
`eslint.config.js` enforces.

Stored data and the two Workers depend on the D1 and board schemas, Durable Object class names, the `BoardDO` rpc, R2 keys, queue messages,
routes and cookie names. `tests/contract.test.ts` compares them with snapshots in `tests/fixtures/contract`, so a change to one shows up as
a diff.

## Tests

`npx vitest run services/app` runs the service suite from the app root. It uses the real routes, consumers, boards and SQL on in-process bindings:
D1 and the Durable Objects on `node:sqlite`, R2 and queues in memory.

## Still open

- The app's routes answer at `/api/lb` as well as `/api`. Older browsers have an `lb_session` cookie limited to that path, and the tools and Access
  use `/api/lb/admin`.
- The share rate limit counts in KV, one write per share.
