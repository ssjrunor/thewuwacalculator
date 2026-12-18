/*
  Author: Runor Ewhro
  description: the pointer for the page-wide effects that follow it (an angel's namecards and avatar glass), with one
               listener and one shared frame. every effect measures before any writes, which avoids repeated layouts.
*/

export const pointer = { x: 0, y: 0, on: false }

interface FrameEffect {
  // measures the page; no writes
  read(): void
  // writes the measured values; returns true for another frame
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

// requests a frame for every effect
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
