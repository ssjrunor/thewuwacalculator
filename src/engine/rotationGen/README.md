# Action interpretation

This TypeScript module translates a prescribed `ActionPlan` and a supplied `CombatScenario` into the calculator's condition
and feature program. It runs the casts as prescribed, without choosing a rotation, calculating damage or checking whether
the submitted build can afford them.

```ts
const environment = await createInterpreterEnvironment({
  mode: 'beta', gameData: loadGameData, interpretationData: loadInterpretationData,
})
const result = await interpretTeamActions(environment, actionPlan, scenario)
```

Loaders receive logical paths without `.json`. Game-data paths are relative to the ruleset's `manifest.files.gameData`, and
translation paths are relative to `manifest.files.interpreter`. Runtime code imports no Node, filesystem, ingest or bundled
JSON data.

Authored plan seats and timeline keys use the source's order. App scenarios put the context resonator at member zero. The
interpreter matches the two by resonator identity, replays callbacks and timelines in authored seat order, and emits a
context-first scenario with stable member IDs. The plan or timeline selects the initial on-field member independently of
member zero. `src/engine/leaderboard/version.ts` versions this boundary (`rotation-gen-beta-11`) and the scoring engine
(`lb-engine-beta-13`).

Rotation execution ignores standing calculator routes for Active Other buffs. The first executed active-resonator condition
sets the opening recipient for buffs already on, and each later activation captures the active recipient at that point.
Swaps leave that recipient pinned, and explicit target conditions override it. Without an active-resonator condition, the
scenario's initial on-field member supplies the opening. A source cannot receive its own Active Other buff, so its fallback
is the first other teammate.

The action plan supplies casts, swaps, waits and selected Outro/Intro handoffs. A swap with no `response` is a physical
switch. A swap with `{outro, intro}` executes those two prescribed responses regardless of Concerto. Assembly copies the
handoffs and final closing response from the pinned Riley solve. The I.R.I.S. importer records the casts and swaps
in the timeline, including the partial last pass. The submitted weapon and build do not affect them.

## Reference timelines

A plan with `timelines` replays the reference's own solve and does not time the steps itself (`events/timeline.ts`,
diagnostics `timingModel: 'reference-timeline'`). The capture records one timeline per context seat and sequence (S0 to S6,
teammates at their authored sequences):

- The casts and how many of their hits landed.
- Swaps and Tune Breaks.
- The kit states and negative statuses the solve held.
- Status ticks, heals and shields.
- Controls such as Tune Strain and Unison Boon.

None of this depends on the submitted build. Off-Tune comes only from the team's own actions against a fixed enemy, so the
reference's timing is used as it is.

`owns` lists, per resonator, the kit effects the timelines govern. Those effects, every negative status and the break debuffs
become plain holders the timeline sets. Kit rules that cast, inflict, heal, shield or share (`queueAction`, `applyStatus`,
`heal`, `grantUnisonBoon` and the like) are dropped, as are operations on governed effects. Every other kit rule still
runs. So do all weapon, Echo and Sonata rules, which react to the replayed casts, hits, statuses, heals, breaks and swaps.
Values still come from the calculator's catalog: features for damage, `enemy.combat.*` and `enemy.status.*` for what the
editor can write. A status or control the editor cannot write is replayed for gear but not emitted (`timelineSkipped`).

Recorded heals refresh equipment effects for their authored duration. A gap between recorded heals can expire those
effects, so replay does not make healing-triggered buffs permanent.

### Conditions around a cast

A state event written in the same frame as its seat's short cast (60 frames or less) counts as that cast's outcome, so its
condition is written after the cast's features.

- `standingControls` start on in the preamble when the control they depend on is on (Shattered Hours in Tune Strain mode),
  or always when they depend on none (Void Particle).
- `strainPayoutControls` (Draw and Sunder, Shattered Hours, Decoupling, Spectral Analysis) follow Tune Strain - Interfered on
  the target, whichever kit holds it, so they turn on at the break.
- `attachedControls` have no place on the timeline. Each is attached, as a condition, to the feature of the hit that spends
  its effect (Denia's Shifting Applied, on the team's first Shifting hit).

A count in a select control is written as its option id.

The reference reads a cast's held state at its hits, so a state the cast itself spends (Unison, spent by the Unison Outro) is
dropped just ahead of that cast. The condition stays there, since the cast's damage is computed without it, but the cast's
own rules run with the spent state restored. The Unison Outro can then hand the shared Unison Intro marker to the member who
answers it. A nameless reference state names no kit effect and is skipped.

Timeline stack holders mapped to a state control whose final path segment is `consumed` are treated as per-cast consumption
counters. The interpreter finds the stack delta spent by a cast and attaches that value only to the damage feature whose
formula reads the control. Other stack states, including cumulative counters such as `blaze_consumed`, follow their held
total. An explicit `held: true` stack projection also retains a captured input for its buff's lifetime, even when its UI label
says "Consumed", as with Camellya's Sweet Dream Crimson Bud count.

### Storage

Timelines are stored packed (frame gaps, one shared string table per plan). A run with an identical timeline stores only the
first run's key (`src/domain/rotationActions/timelines.ts`). Plans without timelines use the step timing below.

## Kit translations

Character schema 2 contains feature bindings, event timing and classifications, condition transitions, status changes, queued
follow-ups and effect lifetimes. The roster has 61 translations. A refresh preserves eight directly reviewed ones, including
the I.R.I.S. kits for Chixia, Aalto and Lumi. The others are projected from Riley's pinned callbacks, including
individual hit hooks and lifecycle events.

Generated kits contain only counters and markers that can affect output. This includes packed note and rune stores and bounded
Forte counters when a callback reads them to choose an effect or follow-up. Prescribed casts run whether or not they are
affordable. Damage formulas, energy budgets, stamina, combo prerequisites and numerical sequence bonuses are outside these
kits. Catalog controls supply numerical effects. Feature bindings can specify repeated packets, such as Jianxin's 15
continuous Liberation hits plus its explosion.

Offline conversion compiles a bounded source language into the portable rule operations, then removes writes and markers
without an output dependency. Source code and native simulation objects are not in the packaged data.

Negative Status applications are output-producing operations. Held enemy-debuff callbacks run on teammate hits with the
debuff owner's attribution, so Chisa's Snare builds Havoc Bane and feeds Kumokiri's stack and maximum-stack bonus triggers.
Member-specific infliction checks use that attribution, so only the debuff's owner counts as the inflictor.

Chisa S1's Unseen Snare is a sequence-gated `Basic - Unseen Snare (S1)` action with fixed damage of 61,803, bound in the
generated kit. It does not model Riley's target HP floor or once-per-target limit.

## Coverage

Coverage is checked while consuming selected actions, aliases, handoffs and fired follow-ups. A missing required transition or
feature returns `unsupported` with the resonator, action and originating step. Unused actions and higher-sequence branches do
not block unrelated cases. Unsupported callbacks sit at their actual phase and conditions, and the runtime data has no
duplicate readiness report.

An offline coverage audit replayed the prescribed plans with native teammate presets, their selected resonance modes and an
empty custom-target opening, and can run the emitted programs through the calculator. Submitted Echo combinations can reach
other branches, which are checked as they are consumed.

An effect audit on 2026-11-04 compared the buff grants of the 166 teams prescribed then with Riley's final traced fights. The
omissions it found came from the kit conversion (unread helper functions, markers rechecked after their removal, Forte gains
dropped despite a reader, teammate Tune Breaks filtered from team listeners) and were fixed there. The one presence mismatch
left with a control binding was Undulating Mist in `t507`: with full-animation timing, Transcendent Dance ended at frame 2,284,
before Suisui's next Intro at 3,879.

## Gear

Gear definitions in `src/data/rotationGen/gear/triggers.json` contain activation events, durations, stacks, recipients and
control bindings. Rank and piece variants share identical definitions. They contain no raw gear descriptions or damage
curves. The small source-Tune-Break-Boost snapshot supports Neonlight Leap's explicit source-value control and evaluates no
damage.

Equipped main Echoes trigger buffs and events, and their damage features are omitted, including Roccia's equipped-Echo
replacement. Character attacks classified as Echo damage retain their damage features. With five distinct Midnight Veil pieces,
each Outro also emits the wearer's catalog-backed Havoc Outro burst after the handoff. The incoming Havoc buff stays a
separate condition.

## The emitted program

Execution preserves opening modes, explicit false and zero controls, and enemy counters. The program preamble is the editor's
Generate Preamble: `rotationStateChoices` and `openingWrites` in `src/engine/rotation/openingChoices.ts` give both the same
states, order and defaults. A choice that always has one of its options (a resonance mode) opens at the seat's value, and
every other state opens at its default.

Rotations write only states the editor offers. An enemy status the team resolves at a fixed stack count (Glacio Chafe as
Glacio Bite with Hiyuki) gets no stack writes. The generator does not infer explicit target-route overrides from Riley's
trace. Effect recipient changes follow the calculator's target-scope rules as the active resonator changes. A replay that
needs any other write is `unsupported` with code `not-editor-authorable`.

A skill whose hits play back to back, with no other node between them, and cover its hit table exactly is written as its
parent feature (`editor/foldHits.ts`). Interrupted or partial runs retain their per-hit features. The same feature played back
to back then becomes one node with the summed multiplier (`foldRepeats`). A resume mark may only lead such a run. Nothing
folds after a Tune Break that no resume mark ends, where the default resume counts feature nodes.

Rover namespaces follow the supplied form without changing opaque action or packet IDs. Input scenarios are unchanged.

## Timing limits

Full-animation timing reports unimplemented cancel tags. Aggregate features also have reported limitations for simultaneous
hits and outgoing tails.
