/*
  Author: Runor Ewhro
  description: normalizes the value of a select control for both rotation executors.
*/

import type { SourceState } from '@/domain/gameData/contracts'

// numeric select controls use their numeric representation in both executors
export function normalizeRotationSelect(
  definition: SourceState | undefined,
  value: string | number | boolean | undefined,
): string | number | boolean {
  if (definition?.kind !== 'select') {
    return value ?? ''
  }

  const normalized = value === '' || value === undefined
    ? definition.defaultValue
    : value
  if (normalized === undefined) {
    return ''
  }

  const optionIds = [
    ...(definition.options ?? []),
    ...(definition.optionsWhen ?? []).flatMap((entry) => entry.options),
  ].map((option) => option.id)
  const numericOptions = optionIds.length > 0 && optionIds.every((id) => (
    id.trim() !== '' && Number.isFinite(Number(id))
  ))
  if (numericOptions && typeof normalized === 'string' && normalized.trim() !== '') {
    const numericValue = Number(normalized)
    if (optionIds.includes(normalized) && Number.isFinite(numericValue)) {
      return numericValue
    }
  }

  return normalized
}
