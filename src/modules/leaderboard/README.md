# Leaderboard UI

`src/modules/leaderboard` is the leaderboard's front end, a feature running on the app. The app's own parts are outside it: the property
(`src/app/property.ts`), the server client, app reads and status hooks (`src/application/server/`), and the account
(`src/application/account/`: session, sign-in, inbox, acting bar, return params). `chrome/register.tsx` registers the leaderboard's pages,
Discord results and inbox kinds with the account.

The module is organised by feature. `layers.test.ts` checks the dependency rule: a folder imports only from its own folder or
from layers to its left.

`core, media → hover → viewer → menus → people → build → (board | boards | activity | profiles | profile | staff | previews) → chrome → page → entry`

- Folders on one layer do not import each other. That covers `core` and `media`, and the seven page folders.
- Anything two pages share moves down a layer.
- `entry/` has what the app imports from the module. The app uses `entry/page`, `entry/head`, `entry/submitBar`, `entry/submit` and
  `entry/prefetch` for routing and chrome. `core/api/` is the fetch client.
- The leaderboard and the OG worker read board artwork metadata from `src/data/leaderboard/boardArt.generated.json`.

## Where code goes

| Folder | Contents |
| --- | --- |
| `core/api/` | fetch client (`lbApi`, on the app's `call`), query keys and options (`lbKeys`, `lbq`, invalidation, route loader), board view batching, pulse, persistence |
| `core/` | `routes` (paths, `viewOf`; light enough for the route loader), `rows` (`Listed`/`Row`), `game` (names, faces, art, colours), `text` (every formatter, `playerName`), `errors` (`noRuleset`), `toasts` (`messages`, and the app's `notify` and `failed`), `dom` (scroller, sticky-bar measuring, `useKeys`, `useScrollFrame`, `useDebounced`), `motion`, `scope` (`ScopeCtx`), `seen`, `boardFilter` |
| `core/ui/` | `Ref` links and `useGoClick`, icon buttons, `PageHead` (`Rule`, `PageTitle`, `TabButton`), `marks` (`Standing`, `Region`, `Seq`, `Grade`), `hoverMarks` (the `data-pv`/`data-kh`/`data-sd` marks), `LbModal` |
| `media/` | image preparation for uploads (gif, animated webp) |
| `hover/` | the pointer-intent reader and the shared pointer frame |
| `viewer/` | the viewer's leaderboard actions (`session`: `changed`, `actAsPlayer`), submit sheet state, `useMyProfile`, sanctions, pins, saves, looks opener, open row (`useOpen`), prefs, board step order |
| `menus/` | context menus for builds, players and boards, build actions, the report form |
| `people/` | how a player shows: `PlayerFace` (avatar, namecard back), angel parts, `Framed`, `look`, `players` (standing), `ProfileRow`, `PlayerCard`, the profile `draft` |
| `build/` | `BuildRow` and its `cells`, the opened build (`BuildDetail`, `cardLoad`, `cardBuild`, `LbCard`, card tools) |
| `board/` | `BoardView` with its hooks (`useBoardPages`, `useErList`), dials (`ringDial`, `ballDial`, `dialHover`), `TeamWeaponFilters`, `BoardFilters`, `BoardScrollbar`, list, pins, filters, menus |
| `boards/`, `activity/`, `profiles/`, `staff/` | one page each, with its own parts |
| `profile/` | `ProfileView` with `tabs`, `EmptyProfile`, `lazyTabs`, `More`, `sort`, header and editor, `account/`, `looks/` |
| `previews/` | the page's hover layers: previews, kit hover, stat panel |
| `chrome/` | header tools (submit, paste), `register` (the leaderboard's registrations with the app's account), submit bar, the service notices (`ServiceDock`: the platter and the Dock; `serviceText`, `noticeParts`), FAQ, card tracking, sticky bars |
| `page/` | the page shell: `LeaderboardPage`, navigation, finder, pinned list, `go`, `ready`, `BuildLink` |
| `entry/` | what the app imports: the page (`page`), header tools (`head`), the submit bar and its hook (`submitBar`, `submit`), and route prefetch (`prefetch`) |

## Styles

`src/styles/pages/leaderboard/index.css` loads with the page. Its import order is the cascade: `scope`, `page`, `board`,
`rows`, `lists`, `build`, `staff`, `profile`, `hover`, `looks`, `angel`.

- Each feature has its own file. A rule shared across pages is in the file of the rules written before it, because its position
  sets which rule wins.
- `chrome.css` has the header's leaderboard tools and loads with the app, from `styles/index.css`. `notice.css` loads after it
  and has the glass of the submit bar, the notice platter and the Dock.
- Some class names are built in template strings and class lists, so a selector can look unused in a plain search.
- `.reduce-animation` and `.no-entrance-anim` on an ancestor switch motion off. Media queries do not.

## Shared helpers

| Need | Use |
| --- | --- |
| An external store (`useSyncExternalStore`) | `shared/lib/externalStore`: `createStore(initial)` and `useStore(store, pick?)`. It notifies only when the value changes. |
| localStorage JSON | `shared/lib/localJson`: `readLocal(key, fallback)` and `writeLocal(key, value)`, where `null` removes the key |
| An error toast | `application/ui/notify`: `failed(e)` |
| A toast after a change the viewer made | `viewer/session`: `changed(message?)`, which runs `invalidateLb` and then `notify` |
| A plain toast or a playful line | `application/ui/notify`: `notify`; `core/toasts`: `messages` |
| Keyboard shortcuts | `core/dom`: `useKeys(onKey, { on, ignore, capture })`. It skips key presses in fields through `isDtblVntTgt`. |
| Work on scroll or resize | `core/dom`: `useScrollFrame(onFrame, deps, { resize })`, throttled to one call per frame. `resize: true` is for work that measures layout. |
| Scrolling a row under the sticky bars | `core/dom`: `scrollUnder(el, { gap, instant })`, which measures the bars (`coversOf`, `underBars`) |
| A debounced value | `core/dom`: `useDebounced(value, ms)` |
| Reduced motion, rem to px, the scroll root | `core/dom`: `reduced`, `remPx`, `scroller` |
| A spring or easing | `core/motion`: `springStep`, `frameDt`, `clamp`, `lerp`, `eio`, `eout` |
| A number, percent, count or date | `core/text`: `grp`, `compact`, `pct1`, `cmp`, `share`, `shareSpan`, `entries`, `plural`, `hm`, `dayLabel`, `dayText`, `monthDay`, `dayKey`, `agoLong`, `agoText`, `fmtUid`, `initialOf` |
| A player's display name | `core/text`: `playerName(who)`, which gives `'anon'` for an anonymous player and `'Unnamed'` when there's no name. `{ name }` alone ignores anonymity. |
| An error's message | `core/errors`: `errorText`, `noRuleset` |
| A link that navigates on plain click | `core/ui/Ref`: `Ref`, `BoardRef`, `PlayerRef`, `useGoClick` |
| A page heading, rule or tab | `core/ui/PageHead`: `Rule`, `PageTitle`, `TabButton`. `TabButton` shows its count whenever it isn't `null`, so `0` shows and `undefined` hides it. |
| Standing, region, sequence and grade marks | `core/ui/marks` |
| Hover attributes on a row | `core/ui/hoverMarks`: `pvBoard`, `pvPlayer`, `khCell`, `khMate`, `khWeapon`, `khSet`, `sdCell`, `bindPanelRow` |
| Avatar under glass or a namecard back | `people/PlayerFace`: `Avatar`, `LookAvatar`, `NamecardBack` |
| A player's look on a row or a draft | `people/look`: `lookOf(doc, angel)` |
| The viewer's own profile | `viewer/useMyProfile(on)`. A disabled query still returns cached data, so this hook applies the gate itself. |
| Session, acting and permissions | `application/account/session`: `useSession`, `sessionOf`, `ownsUid`, `ownsPlayer`, `canWrite`, `startActing`, `stopActing`, `viewerChanged`; `viewer/session`: `skipsSubmitCheck`, `actAsPlayer` |
| Submit sheet, questions and sent stack | `viewer/submit` |
| A `?signin=`, `?discord=` or `?act=` return | `application/account/useReturnParam` |
| Card loading and async values | `build/cardLoad`: `loadCard`, `loadCell`, `loadDetail`, `useComputed` |
| The profiles first page | `profiles/query`: `profilesQuery` |
| Board paths | `core/routes`: `boardPath`, `boardOfPath`, `playerPath`, `buildPath`, `viewOf`, `sameView` |
| Query keys | `core/api/queries`: `lbKeys`. `lbKeys.every(kind)` invalidates a whole kind. |
| Request errors | `application/server/client`: the shared `failureOf(status, body)` |

`playerRun` (`core/rows`) picks the builds a profile header or player card shows, and `stepOrder` (`viewer/boardRun`) is the order the board
page steps through boards.

## Loading and exports

### Lazy files

StaffView (`page/LeaderboardPage`), BuildDetail (`build/BuildRow`), ProfileEditor, AccountTab and GuestAccount (`profile/lazyTabs`),
LookEditor (`profile/looks/LookEditorLayer`) and ReportBuild (`menus/actions`) load on demand. The app shell loads SubmitBar through
`entry/submitBar`, and `application/account/AccountTools` loads the Inbox. Other files import only types from them, since one value import
adds the whole file to the importing chunk. The `isSection` guards are in `profile/account/sections.ts`, apart from AccountTab, for this
reason.

### Route loader

`prefetchLb` runs from the app's entry, outside the page chunk. `core/api/queries` and `core/routes` import only light modules: seo
metadata, app routes, `domain/leaderboard/identity` and `domain/app/people`. A component, CSS or heavy model in either would grow the entry
chunk.

### Scope context

`ScopeCtx` (`core/scope`) has what the page provides: `me`, `session`, `mine`, `boards`, `live`, `go`, `leaving`, `playerTo` and `warm`.
Plain helpers such as `notify` and `changed` are imported directly. `Nav` and `Finder` read `useScope()`. A page warms another view's data
with `ctx.warm(view)`, because pages sit to the left of `page` in the layer order and cannot import `page/ready`.

## Names other code reads

| Kind | Names |
| --- | --- |
| attributes and classes read by CSS or other modules | `data-row`, `data-pv*`, `data-kh*`, `data-sd`, `data-stuck`, `data-fold`, `.main-content`, view-transition names |
| query keys, matched by prefix on invalidation | `['lb', ...]`, and the app's `['app', ...]` |
| persisted queries | `lb.answers.v1`, and the app's `app.me.v1` |
| localStorage | `lb-pins-v1`, `lb-pins-local-edits`, `lb-pins-merged`, `lb-saves-v1` |
| parameters | `?build=`, `?kind=`, `?s=`, `?signin=`, `?discord=`, `?act=` |
| board art | `src/data/leaderboard/boardArt.generated.json`, written by the board art builder and read by `src/cloudflare/og/route.ts` |

A changed shape gets a new key version, and data under the old key is dropped.

## Behaviour

- "Top x%" rounds up, through `shareSpan`.
- The profiles search updates 220 ms after the last key press, including when it is cleared.
- Sticky-bar offsets are measured. Bars that fold publish `data-fold`, which the measurement reads.

## Checks

`npx vitest run src/modules/leaderboard` includes the layer test. `npx vite build` shows the entry chunk's size and the separate lazy
chunks. Request counts, computed styles and signed-in flows such as the staff queues have no automated check. `npm run dev:prod-lb` runs
the pages against beta data.
