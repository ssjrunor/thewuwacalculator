/*
  Author: Runor Ewhro
  description: the pointer for the effects that follow it across the page (an angel's namecards turning, the glass
               over their avatars). one listener feeds them all, and they share one frame: every effect measures
               first and writes after, so no effect's writes force the next one's measures to lay the page out again.
*/

export const pointer = { x: 0, y: 0, on: false }

export interface FrameEffect {
  // measures the page; no writes
  read(): void
  // writes what it measured; true asks for another frame
  write(): boolean
}

const effects = new Set<FrameEffect>()
let raf = 0
let listening = false

function frame() {
  raf = 0
  for (const e of effects) e.read()
  let again = false
  for (const e of effects) again = e.write() || again
  if (again) wakeFrame()
}

// asks for a frame of every effect
export function wakeFrame() {
  if (!raf && effects.size) raf = requestAnimationFrame(frame)
}

function listen() {
  if (listening) return
  listening = true
  window.addEventListener('pointermove', (e: PointerEvent) => {
    pointer.x = e.clientX; pointer.y = e.clientY; pointer.on = e.pointerType !== 'touch'
    wakeFrame()
  }, { passive: true })
  document.addEventListener('pointerleave', () => { pointer.on = false; wakeFrame() })
  window.addEventListener('scroll', wakeFrame, { passive: true, capture: true })
}

// adds an effect to the shared frame; returns its removal
export function addFrameEffect(e: FrameEffect): () => void {
  listen()
  effects.add(e)
  return () => { effects.delete(e) }
}
