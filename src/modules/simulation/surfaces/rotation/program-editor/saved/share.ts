/*
  Author: Runor Ewhro
  description: builds and parses saved-rotation share documents with compatibility metadata.
*/

import type { SavedRotation } from '@/domain/entities/inventoryStorage.ts'
import type { RotationComparisonSummary } from '@/domain/entities/rotationSummary.ts'
import { createRemoteShare, encShareLink, encShareText } from '@/shared/lib/shareCodec.ts'

export function slugifyRotationFileName(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

export function makeRotationExportPayload(entry: SavedRotation) {
  return {
    source: 'wuwa-calculator',
    kind: 'rotation-export',
    version: 2,
    exportedAt: new Date().toISOString(),
    rotation: {
      name: entry.name,
      duration: entry.duration,
      note: entry.note,
      scenario: structuredClone(entry.scenario),
    },
  }
}

export interface RotationShare {
  token: string
  link: string
  remote: boolean
}

// the data for a shared link's preview image: the team and each member's average damage; importers ignore it
export interface RotationSharePreview {
  total: number
  members: Array<{ id: string; avg: number }>
}

export function rotationSharePreview(summary: RotationComparisonSummary | null | undefined): RotationSharePreview | null {
  const members = summary?.members
  if (!summary || !members?.length || !(summary.total.avg > 0)) return null
  return { total: summary.total.avg, members: members.map((member) => ({ id: member.id, avg: member.contribution.avg })) }
}

export async function makeRotationShare(entry: SavedRotation, summary?: RotationComparisonSummary | null): Promise<RotationShare> {
  const payload = makeRotationExportPayload(entry)
  const preview = rotationSharePreview(summary)
  // included only in the server copy, so the link form stays short
  const remote = await createRemoteShare(preview ? { ...payload, preview } : payload)
  if (remote) {
    return { token: remote.token, link: remote.url, remote: true }
  }
  return {
    token: encShareText(payload),
    link: encShareLink(payload),
    remote: false,
  }
}
