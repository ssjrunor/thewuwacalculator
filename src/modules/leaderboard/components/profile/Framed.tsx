/*
  Author: Runor Ewhro
  description: an uploaded profile image in a frame of any shape. the frame
               clips, and the image covers it, pinned at the profile's chosen
               point and zoomed around it. a frame class may set its own default
               point (--fx, --fy) for an unframed image.
*/

import type { CSSProperties, ReactNode } from 'react'
import type { ImageFrame } from '@/domain/leaderboard/documents'

export const frameVars = (frame: ImageFrame | null | undefined): CSSProperties | undefined =>
  frame ? { '--fx': `${frame.x}%`, '--fy': `${frame.y}%`, '--fz': frame.zoom } as CSSProperties : undefined

// children draw over the image inside the frame (an angel's glass)
export function Framed({ src, frame, className, children }: { src: string; frame?: ImageFrame | null; className: string; children?: ReactNode }) {
  return <span className={`frm ${className}`} style={frameVars(frame)}><img src={src} alt="" draggable={false} />{children}</span>
}
