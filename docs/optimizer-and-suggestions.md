# Optimizer and suggestions

Suggestions and the optimizer use the same scenario, team, enemy, effects, and formulas as the rest of Simulation.

## Suggestions

- [src/engine/suggestions/core.ts](../src/engine/suggestions/core.ts)
- [src/engine/suggestions/mainStat](../src/engine/suggestions/mainStat)
- [src/engine/suggestions/setPlan](../src/engine/suggestions/setPlan)
- [src/engine/suggestions/weapon](../src/engine/suggestions/weapon)
- [src/engine/suggestions/worker.ts](../src/engine/suggestions/worker.ts)
- [src/modules/simulation/surfaces/suggestions/results](../src/modules/simulation/surfaces/suggestions/results)

Results depend on the selected skill or rotation, the current runtime, and the state of set conditions.

## Optimizer

- [src/engine/optimizer/engine.ts](../src/engine/optimizer/engine.ts)
- [src/engine/optimizer/compiler](../src/engine/optimizer/compiler)
- [src/engine/optimizer/search](../src/engine/optimizer/search)
- [src/engine/optimizer/results](../src/engine/optimizer/results)
- [src/engine/optimizer/workers](../src/engine/optimizer/workers)

1. compile the start payload into a prepared optimizer payload
2. count the legal combinations
3. choose the candidate main Echoes
4. search each candidate group in workers, on the GPU where it is available
5. turn the compact results into loadouts

## Compile

Compiling turns app state into packed input for the search: the filtered inventory, locked main Echo candidates, the result limit, and the packed context for a target skill or a rotation.

## CPU and GPU

- [src/engine/optimizer/cpu](../src/engine/optimizer/cpu)
- [src/engine/optimizer/gpu](../src/engine/optimizer/gpu)
- [src/engine/optimizer/shaders](../src/engine/optimizer/shaders)

The CPU search supports every workload. The GPU search handles supported target and rotation workloads: it packs the context into buffers, dispatches the compute pipelines, and reduces the candidates. The worker code chooses between them and reports progress to the store.

## Workers

- [pool.ts](../src/engine/optimizer/workers/pool.ts)
- [poolScheduler.ts](../src/engine/optimizer/workers/poolScheduler.ts)
- [progressTracker.ts](../src/engine/optimizer/workers/progressTracker.ts)
- [jobPreparation.ts](../src/engine/optimizer/workers/jobPreparation.ts)
- [compile.worker.ts](../src/engine/optimizer/workers/compile.worker.ts)
- [task.worker.ts](../src/engine/optimizer/workers/task.worker.ts)

## Results

- [collector.ts](../src/engine/optimizer/results/collector.ts)
- [materialize.ts](../src/engine/optimizer/results/materialize.ts)

## Store

- [src/application/state/storeOptimizerRuntime.ts](../src/application/state/storeOptimizerRuntime.ts)
- [src/application/state/store.ts](../src/application/state/store.ts)
- [src/application/state/optimizerSlice.ts](../src/application/state/optimizerSlice.ts)
- [src/application/state/optimizerRunStore.ts](../src/application/state/optimizerRunStore.ts)

The store starts and stops the compile worker, invalidates old runs, sets batch sizes, records progress, and applies a chosen result to the live runtime.

## Related docs

- [architecture.md](./architecture.md)
- [calculation-and-runtime-engine.md](./calculation-and-runtime-engine.md)
- [feature-surfaces.md](./feature-surfaces.md)
