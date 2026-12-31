# Leaderboard service

The leaderboard for Wuthering Waves builds, a feature on [the app's server](../../README.md). A player submits a Kuro build card, the
service reads it, scores the build in every team and weapon scenario its resonator has, and ranks it by score. Accounts, documents,
moderation and service notices are the platform's. [SCENARIOS.md](SCENARIOS.md) is the generated list of scored teams and weapons. Paths
starting with `src/leaderboard`, `migrations` or `tests` are inside `services/app`.

## Timeline

| Date | What happened |
|---|---|
| 2026-11-03 | scenarios and teammate builds derived; how Kuro makes and stores cards was tested |
| 2026-11-07 | the first production card was read |
| 2026-12-08 | the boards opened on the beta app, starting from the local leaderboard's builds and accounts |
| 2026-12-17 | the scoring engine was reduced to one executor |

## How a card becomes a score

```
player ── link ──► api worker ── fetch ──► Kuro (card image)
                      │
                      ├─► CardRegistryDO (16 shards: one row per card)   R2 CARDS (image, read evidence)
                      │
                      └─► lb-read ──► browser rendering ──► reader page (card parser)
                                                               │ BuildSnapshot
                                         api worker ◄──────────┘
                                           │ players (D1), place
                                           ▼
                                   BoardDO per resonator ── lb-score / lb-score-bulk ──► scorer worker
                                   builds, scores, ranks   ◄──────── recordScores ───────┘
                                           │ outbox                    (engine + rotation generator)
                                           ▼
                           D1 projections (boards, player_boards, recent_uploads)
                                           │
app (modules/leaderboard) ◄── /api/lb    boards, builds, profiles, activity
```

The API Worker has card intake, the read queue and the Durable Object classes `BoardDO`, `CardRegistryDO` and `RolloutGovernor`. The scorer
Worker has the engine and the score queues, and cannot reach card images.

1. **Submit.** `POST /cards` passes Turnstile and a rate limit, and the link is reduced to Kuro's address. A keyed hash of the address
   finds a card seen before, whose status is returned without a fetch. Otherwise the image is fetched, checked, stored and queued.
   `POST /cards/image` takes an uploaded image and joins at the same point.
2. **Read.** The queue consumer opens the reader page in Browser Rendering and gets a `BuildSnapshot`. A batch of up to 10 cards shares
   one page, and a bulk batch leaves its page up for the next.
3. **Place.** The build is matched to one the player already has, or stored as its own, on its resonator's board. It gets a scoring job
   on the live ruleset and on any ruleset rolling out.
4. **Score.** A new build's cells are scored side by side, each on its own object of the scoring pool (`ScorePool`). A cell is one
   scenario at the build's sequence.
5. **List.** The result that finishes the job picks the best cell, lists the build and queues the news. The board's alarm writes the
   detail object to R2 and applies the outbox to D1.

The app runs the same engine, so a leaderboard number matches what the calculator shows for the same build and rotation.

## Cards

The accepted inputs (`src/leaderboard/submissions/link.ts`) are the Kuro link
(`https://wutheringwaves-dc.kurogames-global.com/back/<2 hex>/<40 hex>.jpeg`), the same link inside Discord's media proxy, and the card's
file name alone, since the address follows from it. A link and a file name of one card give the same hash. The fetch follows no redirects,
times out after 8 seconds, and requires a `Last-Modified` date, a JPEG or PNG and at most `CARD_MAX_BYTES`.

An uploaded image named like a Kuro card is handled by that name. Any other makes an unverified build. Uploads are JPEG or PNG, 16:9, and
1120 to 3840 pixels wide.

In the 2026-11-03 tests, the Discord bot drew cards only for the account bound to the person running the command. It reused the file when
the build had not changed: running it for an unchanged Augusta build returned a file dated 2026-10-10, changing the build gave a new file
dated that moment, and reverting it brought the 2026-10-10 file back. Links do not expire. A card therefore proves a build was genuine,
`Last-Modified` is when that exact build was first drawn, and a recent date proves control of the account. Entries show that date, because a
card cannot show that the build is still equipped.

The reader (`src/reader/main.ts`, `src/engine/echoParser/buildRead.ts`) is stricter than the app's import and drops a value it is unsure of.
A read is refused for these reasons:

| Issue | Meaning | Outcome |
|---|---|---|
| `not_bot_card` | the card frame does not match the bot's, or the image is the wrong size | `unreadable` |
| `uid_unverified` | the two UID reads were not both complete and equal | `uid_unreadable` |
| `resonator_unresolved` | no single resonator matched | `unreadable` |
| `echo_unresolved` | an echo, its set or its main stat could not be identified | `unreadable` |
| `substat_not_exact` | a value needed a roll snap | `unreadable` |
| `substat_unread` | a printed substat gave no reading, or two rows collapsed into one | `unreadable` |

Cards with empty echo slots are accepted and scored with the echoes they have. An accepted read can have flags for staff (`ReadFlag`), such
as a blank name or an unread weapon. Costs, stat names, rolls and levels are compared with stored pictures
(`src/engine/echoParser/cardText.ts`), and OCR runs only on what no picture matches. Every read has the parser version
(`BUILD_PARSER_VER`) and is stored, so a newer parser can read a card again.

## Ownership

Submitting a card claims nothing. A UID is claimed with a card first drawn within the last 15 minutes (`FRESH_CARD_MAX_AGE_S`), which means
making a change in game and running the command. The newest fresh proof wins, and an account that loses a UID gets a notice. Signed out, a
claim session lasts 30 days, and signing in links it.

| Action | Needs |
|---|---|
| submitting or updating a build | any valid card |
| claiming a UID | a fresh card for it |
| deleting or hiding a build, hiding the UID, going anonymous | a session that has the UID |
| profile, card looks, bookmarks, presets, inbox, uploads, appeals | a signed-in account |
| pins | nothing: they are in the browser and merge at sign-in |

Every submitted build is ranked as itself, so a player can have several places on one board. Two cards are the same build when the UID,
resonator, sequence, weapon, first echo and the other four echoes match (`scoredKey` in `store.ts`). Hiding a build takes it off the boards
and its scores stay stored. A deleted build stays stored as deleted, and only its owner can submit it again.

Unverified builds come from uploaded images. They are scored and visible only to their owner and staff, with the rank they would take, until
the Kuro card arrives or staff confirm them.

The number sent for Discord linked roles is 2 for a best listed score of 150 or more (SOLON?!), 1 for 140 to 149 (SON?!), else 0
(`src/leaderboard/features/register.ts`).

## Scenarios

A scenario is the scored resonator, a team, a weapon at a fixed rank and the team's rotation. Limited five-star weapons are at R1 and
the rest at R5 (`weaponRank.ts`). A resonator has up to 5 teams and 4 weapons. There are 61 resonators, 259 member/team selections, 197
compositions and 956 scenarios, 3 to 20 per resonator.

The teams and rotations began as a copy of Riley's compositions (Riley31415/wuwa_calc). Chixia, Aalto and Lumi use composed I.R.I.S.
encounters. Each team has one action plan with an opener and three loop passes. `src/engine/rotationGen` interprets a plan for a scenario
into a rotation program. The same snapshot, scenario and ruleset give a byte-identical program, and each score records its hash.

The scored seat takes the card's echoes with the scenario's weapon. 4-star boards use Sequence 6 and other boards use the card's sequence.
Every member is level 90 with skills and traces maxed. The enemy is the calculator's evaluation enemy with the team's Tune Strain limit.

Scores include the Endstate Matrix's permanent enhancements. Each enhanced resonator deals its listed percent more total DMG, as a
multiplier of its own. Some also give the team a DMG Bonus for 30s after their Resonance Liberation, timed by the rotation. Every seat of
a scenario has its enhancement, and the build card has none. The table is game data (`data/matrix/catalog.json`, written by
`npm run ingest:matrix`), so each ruleset keeps its own copy, and an enhancement is part of its resonator's unit. `GET /rulesets/live`
serves the live ruleset's table as `matrix`, with the game's text for each enhancement; `matrixSeats` in `src/domain/leaderboard/matrix.ts`
resolves it onto a scenario's members. A ruleset packaged without the file has an empty table.

The rotations were compared with their sources on matched builds, with equipped Echo attacks excluded because the app does not run them.
Every member of the 206 Riley teams is within ±1% of Riley's damage for all 912 offered weapon variants. Chixia's five I.R.I.S. teams were
compared with The Last Dance R1, the one weapon the source uses. Chixia is within 0.06% and the other members within 0.4%, except Anna, who
deals 2.6% to 3.4% more. Without her weapon's unconditional 12% ATK, which the reference appears to leave out, Anna is within 0.06%. The
board keeps the full passive. A total can hide opposite errors between attacks, so connected attack families were compared separately.

The Aalto and Lumi reviews cover six verified encounters and four weapons per team. The I.R.I.S. comparisons use the encounter's weapon
and ordinary combat settings. Separate diagnostics account for source differences in Tune Break, Void Thunder and Cartethyia's
Wind's Indelible Imprint. The board uses the app's game effects and Matrix enhancements. [SCENARIOS.md](SCENARIOS.md) lists the teams.

<a id="teammate-builds"></a>

### Teammate builds

There are 582 seats with fixed, maxed builds across 175 stat layouts. They were derived on 2026-11-03 from Prydwen's Build tab for
each resonator. Later additions use the pinned S0R1 presets or I.R.I.S. builds, rounded to legal rolls.

| Part | How it was chosen |
|---|---|
| sets and main echo | the team's composition |
| weapon | Prydwen's top pick; limited five-stars R1, standard five-stars and below R5 |
| sequence | 4★ and Rovers S6, Verina S4, everyone else S0 |
| main stats | Prydwen per cost. The 4-cost crit main is whichever of CRIT Rate and CRIT DMG gives the higher expected crit. Both 3-costs are the element, except one element and one ATK% for Aemeath, Qingxiao, Camellya and Phoebe in Absolution, and two ATK% for Sigrika |
| substats | Prydwen's order, the best five per echo, at the second lowest of 8 rolls, or the lowest for flat ATK and DEF. Empty lines take a stat the kit cannot use for damage |
| Energy Regen | the cap where the kit's buff stops growing (Shorekeeper 250, Suisui, Mornye and Lily 260, Brant 280), else the lowest Prydwen recommends. Lucilla and Phrolova take none, and Sigrika ranks it as an ordinary substat |
| HP | Jingran to her 50,000 cap |
| CRIT Rate | Mornye to 20%. Hiyuki below 100% with Wishes of Quiet Snowfall's 25% added (96.8%) |
| healer sets | at full uptime. A healer who does not need one takes Prydwen's other set when a teammate already wears it |
| set exceptions | Lily wears Rejuvenating Glow, since she cannot trigger Halo of Starry Radiance. Halo wearers use Reactor Husk. Suoming beside Hsin on Heart of Sworn Vigil uses Soulfrayer |
| Lily | has no Prydwen guide, so she has Shorekeeper's stats with Heavy Attack DMG for Liberation DMG |

Thresholds were measured with every member maxed and every buff at max. Energy Regen substats were added one echo at a time, using the three
lowest rolls (6.8, 7.6, 8.4), until the smallest total reached the requirement. Where Prydwen lists it first on a 3-cost, that 3-cost switches
only when five lines fall short.

## Score

The score rates the team's total damage over the rotation against three reference builds for the same scenario, sequence and energy regen:

| Reference | Score |
|---|---|
| baseline, no echoes | 0% |
| bench, the best build inside the reference budget | 100% |
| perfect, the best legal build | 200% |

It is linear between them and uncapped (`scoreFormula.ts`). A score past 200% is flagged, because it means the perfect anchor missed a better
build. Rotation length does not change the score. The reference builds use the card's sequence, so the score rates echoes only.

The references are computed offline. An extraction stage fits each set plan and main echo with the app engine, a Rust stage optimizes the echo
stats, and the results are checked through the scorer. There is one anchor state per 0.4% of energy regen.

A resonator needs enough energy regen to have each Liberation in time, counting the buffs it gets in the fight. A build that is short is
scored as repaired inside its own budget (`src/engine/evaluation/erRepair.ts`), or 0 when no repair reaches the minimum. A repaired score is
at most the submitted build's.

A build's place on the main board is its best score among the weapons it ranks on: its own when the board scores it, else the board weapons
with the same stat, else all of them (`src/leaderboard/board/weaponMatch.ts`). Ties go to higher damage, then the lowest scenario id. Every
other cell is stored for the team and weapon filters.

DPR is the scored resonator's loop-averaged damage. It is shown beside the score and does not affect rank.

A scenario that cannot be generated or evaluated for a build is recorded as `unsupported` or `error`, with a reason and no numbers.

## Rulesets

A ruleset freezes everything a score depends on: engine and generator versions, action plans, a snapshot of the game data, scenarios, teammate
builds and anchors. It is a folder in R2 whose manifest lists each file's SHA-256, plus rows in D1. The code scores with `lb-engine-beta-13`
and `rotation-gen-beta-11`, and the scorer refuses a ruleset stamped with other versions. App deploys that change `public/data` do not change live
scores, since a ruleset has its own copy.

A change to any of it is a new ruleset, which is rolled out over every stored build and goes live on every board at once:

- A score is reused when nothing it reads changed, and rescaled when only its anchors moved (`src/leaderboard/scorer/reuse.ts`).
- When the scorer's code changed, stored scores are drawn and scored again with the new code. Each scenario gets a verdict: `same` reuses
  its scores, `program` reuses those whose generated program is unchanged, and `differs` scores again
  (`src/leaderboard/features/rulesets/checks.ts`).
- A board the new ruleset leaves as it is gets carried: it renames its tables at go-live and scores nothing.
- One Durable Object, `RolloutGovernor`, runs the rollout as a read-only window and sets each board's budget from what saturates. The
  previous ruleset's tables are deleted in slices afterwards.

## Group scoring

Generating the rotation program was 88% of a score's 696 ms, measured over 19,907 local cells. The program depends on only a few things about
the scored seat: form, sequence, main echo, set pieces and tune break boost (`src/domain/leaderboard/programKey.ts`). Builds that agree on them
share one, so 4,850 cells of the 267 real builds needed 1,782 programs. Bulk work uses that:

- A board stages bulk cells and cuts them into groups by program key, up to 200 builds or about 60 s of work.
- The scorer takes the group's program from the R2 store or generates it, and rebases it onto each build.
- With 8 or more builds on a context, the program is compiled once and measures the rest of the group. The first build is also replayed, and
  the compiled program is used only when the two agree.
- 2% of shared programs and 2% of compiled measurements are checked against a full run (`LB_PROGRAM_CHECK`, `LB_DAMAGE_CHECK`). A mismatch
  falls back to the full run and is logged.
- Bulk cells are scored lean: score, damage and DPR with no breakdown. The breakdown is filled the first time someone opens the build or page.

Scoring every real build both ways gave 0 differences over the 4,850 cells.

| Cell, on a laptop (2026-12-02, 150 builds, 2,504 cells) | CPU |
|---|---|
| generates its program | about 280 ms |
| finds a stored program | about 80 ms |
| bulk, in groups of 200 | 4 to 10 ms |
| bulk, in groups of 24 | 13 to 30 ms |

The estimate for 100k builds filled over six months was the $5 Workers plan plus $0.10 to $2.70 a month. Production scoring speed has not been
measured.

## Storage

Each resonator has a `BoardDO` with its own SQLite: builds, packed scores, jobs, ranked entries and an outbox to D1. Every live or rolling
ruleset has its own tables, so ending one is a drop:

| Table | Contents |
|---|---|
| `s<rs>` | a build's scores, one blob with 23 bytes per cell |
| `x<rs>` | failed cells and scores past perfect, for the health report |
| `w<rs>` | the scored seat's stats per weapon |
| `j<rs>` | a build's job and best cell |
| `d<rs>` | detail waiting to be written to R2 |
| `n<rs>` | bulk cells waiting for a group |
| `e<rs>` | entries: one per listed build for all, each team, each weapon and each cell |
| `c<rs>` | entry counts per facet, sequence and region, and score bucket |
| `k<rs>` | entry counts per energy regen band, for that filter |

Ranks and totals come from the counts plus a count inside one bucket, so a deep page costs the same as the first. Scores are integers
(`round(score * 1e4)`), so builds tie exactly when their shown scores do. A listed build takes about 2.2 KB, which puts 1.4M builds near a third
of the 10 GB limit of an object.

Cards are in 16 `CardRegistryDO` shards, picked by the link hash.

D1 (`migrations/0001_init.sql`) has the ruleset catalog, players, follows, bookmarks, reports, and projections written only from the boards'
outboxes.

R2 has two buckets:

| Bucket | Contents |
|---|---|
| `twc-lb-cards` | card images and read evidence; private, API Worker only |
| `twc-lb-data` | rulesets, files shared between them by hash, stored programs, each build's detail |

The queues deliver at least once, and a board counts a cell once per job generation:

| Queue | Work | Batch |
|---|---|---|
| `lb-read` | cards to read | 10 |
| `lb-score` | new builds: one job message each | 1 |
| `lb-score-bulk` | rollouts and rescores: groups and reuse messages | 2 |
| `lb-read-dlq`, `lb-score-dlq` | what failed for good; recorded as a refused card or an `error` cell | 10 |

## API

The routes are at `/api/lb`, with their types in `src/domain/leaderboard/api.ts`. Activity answers the last copy, up to 2 minutes old, while a
new one is made. Submitting is limited to 10 a minute per IP and reports to 5, both with Turnstile.

Card images, UIDs, link hashes, reports and the audit log are private. Kuro links are not stored. The code, schema, scenarios and limits are
public.

## Settings

| Var | Value | Meaning |
|---|---|---|
| `READER_URL` | `https://beta.thewuwacalculator.com/reader` | the page Browser Rendering opens |
| `READ_MODE` | `beta` | the game data the reader uses |
| `KURO_CARD_HOST`, `KURO_CARD_PATH_PREFIX` | `wutheringwaves-dc.kurogames-global.com`, `/back/` | where cards come from |
| `CARD_MAX_BYTES` | `4194304` | largest card |
| `FRESH_CARD_MAX_AGE_S` | `900` | how recent a claim's card is |
| `REFUSED_IMAGE_KEEP_DAYS` | `30` | how long a refused card's image is stored |

`GROUP_WAIT_MS`, `LB_PROGRAM_CHECK`, `LB_DAMAGE_CHECK` and `LB_LEAN_BULK` tune bulk scoring. `TRANSFER_OPEN` and `SEED_OPEN` open the transfer
and seed routes and are unset in production.

## Code

A board is a store (`leaderboard/board/store.ts`, one transaction per write) with a class per subject: `catalog`, `builds`, `jobs`, `groups`,
`scoring`, `details`, `entries`, `rebuild`, `walks`, `standings` and `seeds`. `BoardDO.ts` is its rpc surface and `alarm.ts` its background work.

The engine side is `src/engine/leaderboard`, which the server imports as `@lb/scoring`:

| Engine file | Subject |
|---|---|
| `ruleset.ts`, `scoringSession.ts` | opening a ruleset and pointing game data at its snapshot |
| `scenarioDefs.ts`, `scenarioInput.ts`, `scenario.ts` | the scenario list, and a build placed in one |
| `programSource.ts`, `rotationStore.ts`, `program.ts` | where a program comes from, and its hash |
| `run.ts`, `measure.ts`, `contribution.ts` | running a program, replayed or compiled, and the shown breakdown |
| `offlineExecutor.ts`, `offlineAnchors.ts`, `scoreFormula.ts` | damage against the anchors |
| `scoreScenario.ts`, `scoreBuild.ts`, `scoreReads.ts` | scoring a group or a build, and what a score read |

The stored-program key, the program hash and the detail object are fixed formats, because rollouts compare them with stored values. Code hashes
ignore comments and types.

## Tests

The board tests compare ranks and pages with `RANK()` under random work and check every query plan.

## Still open

- Production's D1 has two columns nothing reads, `rulesets.generator_fp` and `evaluation_fp`.
