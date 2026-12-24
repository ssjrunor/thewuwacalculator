/*
  Author: Runor Ewhro
  description: displays an uploaded profile image at its saved position and zoom.
*/

import type { CSSProperties, ReactNode } from 'react'
import type { ImageFrame } from '@/domain/app/profile'

const frameVars = (frame: ImageFrame | null | undefined): CSSProperties | undefined =>
  frame ? { '--fx': `${frame.x}%`, '--fy': `${frame.y}%`, '--fz': frame.zoom } as CSSProperties : undefined

// children render over the image inside the frame
export function Framed({ src, frame, className, children }: { src: string; frame?: ImageFrame | null; className: string; children?: ReactNode }) {
  return <span className={`frm ${className}`} style={frameVars(frame)}><img src={src} alt="" draggable={false} />{children}</span>
}
