/*
  Author: Runor Ewhro
  description: the scorer thread count for a machine: one core is left for workerd and the api, and each thread gets 2
               GB of memory, up to 6 threads.
*/

// a thread uses about 0.5 GB at most (2026-11-17: 30 MB heap with its session open, under 300 MB at the peak of the
//   longest scoring, the rest engine and isolate)
// an 8 GB, 8 core mac gets 4; a second pool beside a running one (a scorer check's beside dev:full's) gets at most 2

export const THREAD_BYTES = 2 * 1024 ** 3
export const MAX_THREADS = 6

export const poolSize = (cores, memoryBytes) =>
  Math.max(1, Math.min(MAX_THREADS, cores - 1, Math.floor(memoryBytes / THREAD_BYTES)))

export const BESIDE_THREADS = 2
export const besidePoolSize = (cores, memoryBytes) => Math.min(BESIDE_THREADS, poolSize(cores, memoryBytes))
