# Leaderboard service

Each Wuthering Waves resonator has a separate leaderboard. You can submit a Kuro card without
signing in and rank several builds under one UID. To hide or delete a build, [claim the UID](#ownership-and-visibility).

For example, [Aalto](SCENARIOS.md#aalto-1403) has four teams and four weapons. If you submit a card
with Static Mist, you get 16 scores, one for each team and weapon combination. Your main rank depends
on your best Static Mist score. Filter by The Last Dance and you'll see your best score with that
weapon, even if it's higher than the one on the main board.

See [SCENARIOS.md](SCENARIOS.md) for the teams and weapons in this branch. To check what's deployed,
request `GET /api/lb/rulesets/live`. For sign-in, account settings, moderation and deployment, see the
[app service README](../../README.md).

## Score

A **scenario** is a resonator, team, weapon and rotation. A **cell** is one build's result for one
scenario. Select both a team and a weapon to compare builds under the same conditions.

For scoring, every character and weapon is level 90. All skills and traces are maxed. Use the
Echoes from the card and the weapon specified in the scenario.

| Setting | Value |
| --- | --- |
| Sequence | S6 for four-stars. For other resonators, the card's sequence unless the scenario sets `contextSequence` |
| Weapon rank | R1 for limited five-stars, R5 for standard five-stars and lower rarities |
| Rotation | One opener and three loop passes |

The original team plans came from `Riley31415/wuwa_calc`. The Chixia, Aalto and Lumi rotations
come from I.R.I.S. encounters.

### Damage and reference builds

We rank builds by **total team damage** relative to three reference builds for the same scenario
and scoring sequence. The DPR column shows the submitted resonator's personal damage per rotation,
averaged over the loop passes. Personal DPR has no effect on rank.

The three reference damage values, called *anchors* in the code, are calculated offline.

| Reference build | Score at that damage |
| --- | ---: |
| No Echoes equipped | 0% |
| Best build within the benchmark stat budget | 100% |
| Best legal build found by the optimizer | 200% |

Scores increase linearly between each pair of anchors. Suppose the benchmark team deals 800,000
damage and the perfect team deals 1,000,000. At 850,000 damage, the score is **125%**.

Damage below the baseline scores 0%. Scores above 200% stay on the board with a flag for review.
In that case, the submitted build exceeded the best result found during optimization.

See [scoreFormula.ts](../../../../src/engine/leaderboard/scoreFormula.ts) and
[scorePercent](../../../../src/engine/evaluation/stats.ts).

### Energy Regen

If the resonator can't cast a Liberation on time, even with combat buffs, we recalculate team
damage with enough ER to meet the requirement. The [repair options](../../../../src/engine/evaluation/erRepair.ts)
include swapping substat rolls and changing a 3-cost main stat. If no legal repair works, the score is 0%.

The score after repair is based on the adjusted team damage. The personal DPR and skill breakdown
still reflect the original Echoes. When reproducing the score, use `damage` and the three anchors.

For `need` scenarios, the reference values are spaced 0.4 percentage points apart across the team's
ER range. Use the highest step at or below the build's ER. Below the range, use the lowest step.
The `search` and `none` modes each have one reference set per sequence. See
[offlineAnchors.ts](../../../../src/engine/leaderboard/offlineAnchors.ts).

### Teammate builds

Your teammates have fixed builds for each team. You can check their weapons, sequences, Echo sets
and main Echoes in [SCENARIOS.md](SCENARIOS.md).

The original presets use Prydwen's five recommended substats per Echo at the second-lowest roll,
except for flat ATK and DEF at the lowest roll. For ER-dependent buffs, we added ER up to the cap.
Later presets also use S0R1 and I.R.I.S. builds.

Some scenarios specify a teammate's excess CRIT Rate in `critExcess`. During
[scenario setup](../../../../src/engine/leaderboard/scenarioInput.ts), we convert each excess percentage
point from that teammate's Echo substats into two points of CRIT DMG. This adjustment doesn't affect
the submitted Echoes.

### Endstate Matrix

Each ruleset includes its own Endstate Matrix data. A personal enhancement multiplies that character's
damage independently of Final DMG. For team bonuses that trigger on Resonance Liberation, the timing
of the cast determines which attacks get the bonus. Use the `matrix` field from `GET /api/lb/rulesets/live`
to check the effects for the active ruleset. For older packages without a catalog, `matrix` is `{}`.

### Which score counts

For the main board, take the highest score among the [eligible weapons](board/weaponMatch.ts).
Stop at the first match in steps 1–3. If none of the matching cells scored successfully, use step 4.

1. If the card's weapon is on the board, use only that weapon.
2. Otherwise, use the board weapons with the same secondary stat **and** the same value at max level.
3. If the value doesn't match any weapon, use all weapons with that secondary stat.
4. For an unknown weapon, no match or no successful match, consider all successful cells.

With a team or weapon filter, take the best successful cell within the filter. With both filters
set, there's only one cell. For `unsupported` and `error` cells, check `reason`. Their score is `null`.

For tied cells within **one build**, use the higher team damage, then the first scenario ID
in string order. **Different builds** with equal stored scores share a rank. If two builds
tie for first, the next build ranks third.

[Score storage](shared/score.ts) uses integer units of 0.0001 percentage points. We truncate after
scaling by 10,000, with a small tolerance for floating-point error near an integer.

## Cards

Prefix the short routes below with `/api/lb`. Request and response types are in
[api.ts](../../../../src/domain/leaderboard/api.ts).

### Submit a card

Send a Kuro link, a Discord media proxy URL for that card, or a saved filename to `POST /cards`.
Replace the sample filename and token with your own.

```json
{
  "input": "ab0123456789abcdef0123456789abcdef012345.jpeg",
  "turnstileToken": "<token>"
}
```

A new submission returns HTTP `202` and a `cardId`. For a duplicate, expect HTTP `200`
with `duplicate: true` and the current status. Poll `GET /cards/:id` with the `cardId`. Once you have
a `buildId`, use it for build details.

For several cards, send `POST /cards/batch` with `inputs` (an array of up to 10 distinct inputs) and
one `turnstileToken`. Each input counts toward the limit of 10 cards per minute per IP. After the initial
checks, each result has its own `ok` flag and either `card` or `error`, in input order.

[Link parsing](submissions/link.ts) accepts Kuro paths of the form
`https://wutheringwaves-dc.kurogames-global.com/back/<prefix>/<id>.jpeg`. The ID is 40 lowercase hex
characters. Use the first two as the prefix. Direct URLs also support `.jpg` and `.png`. From a
saved filename, we reconstruct the Kuro `.jpeg` URL even if Discord saved the file as WebP.

Before downloading an image, the API checks for a stored card using a keyed hash of the normalized
URL. A missing image can require another download. The [default limits](submissions/fetch.ts)
are 8 seconds and 4 MiB. Kuro must return HTTP 200, a valid `Last-Modified` date and JPEG or PNG
data. Redirects fail.

### Image uploads

**Direct uploads are disabled by default.** Set `CARD_UPLOADS_OPEN=1` on the API Worker to enable
`POST /cards/image?name=<filename>`. Send the image bytes as the body and the Turnstile token in
`x-turnstile-token`.

For a Kuro filename, the API tries to download the original card first. It uses the uploaded file
only if the name is unrecognized or the download fails with `fetch_failed`. Use JPEG or PNG,
1120 to 3840 pixels wide, within 1% of 16:9. The default size limit is 4 MiB.

A build scored from the uploaded file stays unlisted until staff verify it or someone submits a
matching Kuro card. Verification keeps the original build ID and scores.

### Submission status

| `status` | What to check |
| --- | --- |
| `pending`, `reading` | Poll the card ID again. |
| `scoring` | The response includes a build ID. Some cells may still be missing. |
| `scored` | Check `verified`, `active` and visibility settings if the build is missing from the board. |
| `insufficient_data` | Scoring finished without a usable cell. Check the scenario results. |
| `rejected` | Inspect `rejectReason`. For example, `read_failed` means the read job ran out of retries. |

The [reader](../../../../src/reader/main.ts) compares text on the card with stored images of known
stat names, costs, rolls and levels. For inconclusive matches it uses OCR. Empty Echo slots are valid.
For occupied slots, [buildRead.ts](../../../../src/engine/echoParser/buildRead.ts) requires exact
substat values.

| Read issue | Cause |
| --- | --- |
| `not_bot_card` | Wrong size or missing Kuro card frame |
| `uid_unverified` | The two UID reads were incomplete or disagreed |
| `resonator_unresolved` | No unique resonator match |
| `echo_unresolved` | Unknown Echo, set or main stat |
| `substat_not_exact` | The value would need rounding to a legal roll |
| `substat_unread` | At least one printed line is missing from the read |

If the UID is the only issue, [ingestion](features/read/ingest.ts) can recover a UID that differs from the
read by at most one digit. The first check is against UIDs in the submitter's session. If none match and the
name is clear, the second check is against stored players with that name. Only a unique match qualifies. For an
ambiguous result, staff can review the Kuro image and enter the UID manually.

A missing name or unreadable weapon can result in a flag on an accepted build. The optional
[`card_name` check](features/read/nameCheck.ts) uses a crop of the name line. In active mode,
one matching read confirms a questionable name. Filling a missing name requires two matching reads.
In shadow mode, staff see the suggestion and the original read stays unchanged. After a parser update, hourly
maintenance retries reported cards. A clean read can resolve the report automatically.

## Ownership and visibility

Anyone can submit a valid card. To claim its UID, send `POST /auth/card` with `input` and
`turnstileToken`. The default freshness window is 15 minutes from Kuro's `Last-Modified` time.

Kuro can reuse an older image for an unchanged build. If a card you just requested is already
too old, change the build in game and request another card. Check the timestamp on the new file.
The original card may still be valid for scoring. Its date doesn't tell you what's equipped now.

A signed-out claim lasts 30 days in that browser. Signing in links the UID to the account.
If a new claim moves a UID off an account, the previous account gets a notification.

- **Hide a build** with `PATCH /builds/:id` and `{"hidden": true}`. Set `hidden` to `false` to
  list it again using the stored scores.
- **Delete a build** with `DELETE /builds/:id`. This removes its entries and scores. Anyone can
  submit the same card again as a new build. A retry of the old queue message won't restore it.
- **Hide a UID** to omit the UID and region from public rows while keeping the player name.
  **Anonymous mode** omits the UID, name and profile link but keeps the region.

To hide or delete a build, use a session linked to its UID. Public rows normally include the UID.
The original card image, read evidence, link hash and moderation records are private.
See [row fields](features/boards/rows.ts) and [build access](features/builds/lifecycle.ts).

Your [Discord role tier](features/register.ts) depends on your highest public score across linked UIDs.
Tier 2 starts at 150% and tier 1 at 140%. Otherwise the tier is 0.

## Board API

This request lists up to 20 Aalto builds with Static Mist and ER from 120% up to, but excluding, 130%.

```http
GET /api/lb/boards/1403?weapon=21030015&erMin=120&erMax=130&limit=20
```

Use `teamKey` from the live scenario data for the `team` parameter. The short team IDs in
[SCENARIOS.md](SCENARIOS.md) have a different format. Other filters include `sequence` (0–6)
and `region` (the first UID digit, 5–9). The default page size is 50, with a maximum of 100.

Use a zero-based `offset` for ordinary pages. When filtering by ER, omit `offset` and pass the
previous page's `next` value as `after`. Both ER bounds must be multiples of five between 0 and
1000. This interval is independent of the 0.4-point interval used for scoring.

| GET route | Returns |
| --- | --- |
| `/boards` | Board index |
| `/boards/:resonatorId/view` | First page, score distribution, filter counts and stat sample |
| `/builds/:id` | Build, scores and ranks by scenario |
| `/builds/:id/cells/:scenarioId` | One scenario's inputs and damage breakdown |
| `/builds/:id/cells/:scenarioId/benchmarks` | Reference builds for that result |
| `/players/me/profile` | The current player's builds, including hidden ones |
| `/activity`, `/activity/rows` | Recent uploads and paginated activity |

A verified upload can appear in activity before scoring finishes. For public activity requests,
we cache results in 15-second windows and may return a copy up to two minutes old during refresh.
`GET /activity/rows?mine=1` bypasses that cache.

## Workers and storage

The [API Worker](../../wrangler.jsonc) handles HTTP requests and reads the card images in R2.
The [scorer Worker](../../wrangler.scorer.jsonc) uses the parsed `BuildSnapshot` and ruleset data.
Only the API Worker has access to the card bucket.

| Queue | Max batch | Work |
| --- | ---: | --- |
| `lb-read` | 10 | Parse cards on a shared browser page |
| `lb-score` | 1 | Score a new build across scenarios in parallel using `ScorePool` |
| `lb-score-bulk` | 2 | Reuse results or score groups of builds during rollouts and rescoring |
| `lb-read-dlq`, `lb-score-dlq` | 10 | Record failed reads or cell errors after retries |

Card records are split across 16 `CardRegistryDO` instances by link hash. Each resonator has one
[BoardDO](board/BoardDO.ts) with its own SQLite database. Within a UID, we match active builds
by resonator, sequence, weapon ID, main Echo and the remaining Echoes. Reordering the other Echoes
doesn't create a new build. See [`scoredKey`](board/model.ts).

Each new build needs a scoring job for the live ruleset and another for any rollout in progress. Queue
messages can arrive more than once. We count a cell once per job generation, ignore results from
old generations and accept a late success in place of an earlier failure.

Board updates and pending D1 changes go into SQLite in the same [transaction](board/store.ts).
On each [board alarm](board/alarm.ts), pending changes in the outbox are applied to `boards`,
`player_boards` and `recent_uploads` in D1. Detailed results go to R2.

| Storage | Data |
| --- | --- |
| [Board SQLite](board/schema.ts) | Builds, jobs, ranked entries, counts and packed scores (23 bytes per cell) |
| [D1](../../migrations/0001_init.sql) | Rulesets, players, social features, reports and copies of board data |
| R2 `twc-lb-cards` | Images and read evidence, including parser version |
| R2 `twc-lb-data` | Ruleset files, stored rotation programs and build details |

## Rulesets

A ruleset is a versioned set of scoring inputs in R2. It includes game data, team presets, rotation
plans, scenarios and offline anchors. Each manifest records file hashes and the required engine and
generator versions. Deploying new data under `public/data` leaves existing leaderboard scores unchanged.

Before scoring, we check the manifest against [version.ts](../../../../src/engine/leaderboard/version.ts)
and verify file hashes on load. To investigate a discrepancy with the calculator, start with the live
ruleset's game version, the scenario weapon and rank, the scoring sequence, and any ER repair.

### Rollouts

During a scheduled rollout, [RolloutGovernor](features/rulesets/governor/RolloutGovernor.ts) puts
the leaderboard in read-only mode and limits the work in progress on each board. All boards switch
to the new ruleset together. The read-only period ends after standings and D1 updates finish.
Cleanup of the previous tables runs in batches.

If a board hasn't changed, the only step at activation is to rename its existing tables.
For changed boards, compare the recorded inputs for each cell with the new ruleset.

| Change | Calculation |
| --- | --- |
| Same inputs | Reuse the score |
| Only the anchors changed | Recalculate the score from stored damage |
| Different ER repair required | Recalculate damage and score |

After a scoring code change, we also rescore a sample of existing builds. The
[verdict for each scenario](features/rulesets/checks.ts) adds a further condition for
[reusing a cell](scorer/reuse.ts).

| Verdict | Eligible cells |
| --- | --- |
| `same` | Any that pass the input checks |
| `program` | Only those that also reproduce the original rotation program hash |
| `differs` | None, including scenarios with no samples |

### Group scoring

During bulk scoring, builds that differ only in CRIT DMG can often share a rotation program.
If generating the rotation requires the full Echo stats, those stats are part of the cache key.

[Rotation storage](../../../../src/engine/leaderboard/rotationStore.ts) uses the generator code hash
and scenario inputs to look up programs in R2. The [Echo key](../../../../src/domain/leaderboard/programKey.ts)
includes the main Echo, distinct pieces per set, Tune Break Boost and any paired transformation.

- Group limits are 200 builds or an estimated 60 seconds of work. The default wait for a partial
  group is 5 seconds (`GROUP_WAIT_MS`).
- With at least eight builds left in the same context, we compare the compiled result for the
  first build with a replay. If the results match, we use compiled evaluation for the rest.
- The default verification rates are 2% for regenerating shared programs (`LB_PROGRAM_CHECK`)
  and 2% for replaying compiled measurements (`LB_DAMAGE_CHECK`). On mismatch, log the discrepancy
  and use the full calculation.
- Bulk results can omit the skill breakdown until someone requests it. Set `LB_LEAN_BULK=0` for
  full detail during bulk scoring.

## Configuration

The checked-in [API Worker configuration](../../wrangler.jsonc) has these defaults. Check deployment
overrides before comparing environments.

| Variable | Default | Use |
| --- | --- | --- |
| `READER_URL` | `https://beta.thewuwacalculator.com/reader` | Page for browser-based card reads |
| `READ_MODE` | `beta` | Game data for the reader |
| `CARD_MAX_BYTES` | `4194304` | Maximum image size |
| `FRESH_CARD_MAX_AGE_S` | `900` | Maximum card age for a UID claim |
| `REFUSED_IMAGE_KEEP_DAYS` | `30` | Retention period for rejected images |

`KURO_CARD_HOST` and `KURO_CARD_PATH_PREFIX` restrict card fetches to the configured Kuro host and path.
Each IP can submit up to 10 cards and file up to 5 reports per minute. Use `POST /reports` to
report a card. Staff with `lb.cards.moderate` can skip Turnstile on card submissions. The same
submission limit applies.

## Tests

Run these from the repository root with the project dependencies installed.

```sh
npx vitest run services/app/tests
npx vitest run src/engine/leaderboard/__tests__ src/domain/leaderboard/__tests__
npm --prefix services/app run typecheck
```

For API changes, check the [contract tests](../../tests/contract.test.ts). For changes to Endstate
Matrix effects, the [engine tests](../../../../src/engine/leaderboard/__tests__/matrix.test.ts)
cover personal multipliers and the timing of team bonuses in replay and compiled scoring.
