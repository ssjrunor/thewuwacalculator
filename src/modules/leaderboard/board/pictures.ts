/*
  Author: Runor Ewhro
  description: loads and decodes the boards' pictures, caching the last few, so a nearby board is drawn in its first
               frame.
*/

import type { BoardScene } from '../core/game'

export interface Pictures { pic: HTMLImageElement; scene: HTMLImageElement }

// the cache size: the board in view, the one on each side (preloaded by a resting pointer or a step) and the next of
// a run of steps. a board's two pictures decode to about 12 MB, and older ones are decoded again from the browser's
// cache
const KEPT = 4
const kept = new Map<BoardScene, Promise<Pictures>>()

const load = async (src: string) => { const img = new Image(); img.src = src; await img.decode(); return img }

export function picturesOf(scene: BoardScene): Promise<Pictures> {
  const asked = kept.get(scene) ?? Promise.all([load(scene.lens.src), load(scene.src)]).then(([pic, whole]) => ({ pic, scene: whole }))
  // newest last; a failed picture is requested again
  kept.delete(scene)
  kept.set(scene, asked)
  asked.catch(() => { if (kept.get(scene) === asked) kept.delete(scene) })
  for (const old of kept.keys()) { if (kept.size <= KEPT) break; kept.delete(old) }
  return asked
}
