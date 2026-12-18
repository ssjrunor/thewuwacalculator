/*
  Author: Runor Ewhro
  description: re-encodes an animated picture as an animated webp in animatedWebp.worker.ts; the worker and its
               encoder load with the first animated picture.
*/

import type { AnimatedAnswer, AnimatedAsk } from './animatedWebp.worker'

export function animatedWebp(file: Blob, fit: number, bytes: number): Promise<AnimatedAnswer> {
  return file.arrayBuffer().then((data) => new Promise<AnimatedAnswer>((resolve) => {
    let worker: Worker
    try {
      worker = new Worker(new URL('./animatedWebp.worker.ts', import.meta.url), { type: 'module' })
    } catch {
      resolve({ none: 'unsupported' })
      return
    }
    const done = (answer: AnimatedAnswer) => { worker.terminate(); resolve(answer) }
    worker.onmessage = (event: MessageEvent<AnimatedAnswer>) => done(event.data)
    worker.onerror = (event) => done({ error: event.message || 'the converter stopped' })
    worker.postMessage({ data, type: file.type, fit, bytes } satisfies AnimatedAsk, [data])
  }))
}
