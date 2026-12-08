/*
  Author: Runor Ewhro
  description: the boards' pictures, loaded and decoded. the last few are kept, so a board the viewer is about to open
               is drawn in its first frame.
*/

import type { BoardScene } from '../../model/format'

export interface Pictures { pic: HTMLImageElement; scene: HTMLImageElement }

// the board in view, the ones either side (warmed by a resting pointer or a step) and the one a run of steps reaches
// next. a board's two pictures decode to about 12 MB, so older ones are let go and decode again from the browser's
// cache
const KEPT = 4
const kept = new Map<BoardScene, Promise<Pictures>>()

const load = async (src: string) => { const img = new Image(); img.src = src; await img.decode(); return img }

export function picturesOf(scene: BoardScene): Promise<Pictures> {
  const asked = kept.get(scene) ?? Promise.all([load(scene.lens.src), load(scene.src)]).then(([pic, whole]) => ({ pic, scene: whole }))
  // the newest is last, and a failed one is asked for again
  kept.delete(scene)
  kept.set(scene, asked)
  asked.catch(() => { if (kept.get(scene) === asked) kept.delete(scene) })
  for (const old of kept.keys()) { if (kept.size <= KEPT) break; kept.delete(old) }
  return asked
}
