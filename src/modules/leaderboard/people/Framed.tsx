/*
  Author: Runor Ewhro
  description: an uploaded profile image covering a frame of any shape, positioned and zoomed around the profile's
               chosen point. a frame class can set its own default point (--fx, --fy) for an image without framing.
*/

import type { CSSProperties, ReactNode } from 'react'
import type { ImageFrame } from '@/domain/leaderboard/documents'

const frameVars = (frame: ImageFrame | null | undefined): CSSProperties | undefined =>
  frame ? { '--fx': `${frame.x}%`, '--fy': `${frame.y}%`, '--fz': frame.zoom } as CSSProperties : undefined

// children render over the image inside the frame
export function Framed({ src, frame, className, children }: { src: string; frame?: ImageFrame | null; className: string; children?: ReactNode }) {
  return <span className={`frm ${className}`} style={frameVars(frame)}><img src={src} alt="" draggable={false} />{children}</span>
}
