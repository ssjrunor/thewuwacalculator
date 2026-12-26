# Calculation and runtime engine

## Execution

- [src/engine/pipeline/index.ts](../src/engine/pipeline/index.ts)
- [src/engine/pipeline/buildCombatContext.ts](../src/engine/pipeline/buildCombatContext.ts)
- [src/engine/pipeline/simulateRotation.ts](../src/engine/pipeline/simulateRotation.ts)
- [src/engine/pipeline/prepareRuntimeSkill.ts](../src/engine/pipeline/prepareRuntimeSkill.ts)
- [src/engine/rotation/execute.ts](../src/engine/rotation/execute.ts)

1. build or reuse a combat graph
2. select a target slot
3. build a combat context for that slot
4. resolve effects, stats, and routing
5. prepare runtime skills and rows
6. simulate direct results or a rotation
7. optionally record a trace of each rotation node

`runResSmlt()` takes an active runtime and team context. `runCmbtGrphS()` takes an existing graph and a target slot. Both prepare the graph and combat context, then call `smltRot()`.

## Combat graph

- [src/domain/entities/combatGraph.ts](../src/domain/entities/combatGraph.ts)
- [src/engine/runtime/combatGraph.ts](../src/engine/runtime/combatGraph.ts)

The combat graph lists the participants by slot, with each one's runtime state and selected targets. It is built for a calculation and never saved.

## Combat context

- [src/engine/pipeline/buildCombatContext.ts](../src/engine/pipeline/buildCombatContext.ts)

The combat context contains the resolved inputs for the formulas: the active runtime, effects from the team, selected targets, enemy state, and the stat and effect maps derived from them.

## Formulas and effects

- [src/engine/formulas](../src/engine/formulas)
- [src/engine/effects](../src/engine/effects)
- [src/engine/resolvers](../src/engine/resolvers)

The effect layer determines which modifiers apply. The formula layer applies their numbers: final stats, direct damage, Tune Rupture, negative effects, and modifiers limited to certain skills or damage types.

Negative effects are defined in [src/engine/gameData/negativeEffects.ts](../src/engine/gameData/negativeEffects.ts) and calculated in [src/engine/formulas/negativeEffects.ts](../src/engine/formulas/negativeEffects.ts).

## Skills and rows

- [src/engine/pipeline/prepareRuntimeSkill.ts](../src/engine/pipeline/prepareRuntimeSkill.ts)
- [src/engine/pipeline/resolveSkill.ts](../src/engine/pipeline/resolveSkill.ts)

Skill preparation combines a feature definition from the registry with the runtime state. The result is the resolved rows that the UI and rotation summaries read.

## Rotations

- [src/engine/rotation/execute.ts](../src/engine/rotation/execute.ts)
- [src/engine/pipeline/simulateRotation.ts](../src/engine/pipeline/simulateRotation.ts)

Rotations use the same combat context and skill resolution as every other calculation. A run returns personal totals, team totals, breakdown rows, and, when requested, an entry for each node.

## Related docs

- [architecture.md](./architecture.md)
- [state-and-persistence.md](./state-and-persistence.md)
- [optimizer-and-suggestions.md](./optimizer-and-suggestions.md)
