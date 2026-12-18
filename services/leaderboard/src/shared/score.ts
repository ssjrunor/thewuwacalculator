/*
  Author: Runor Ewhro
  description: board score storage and ranking: a build score (an unclamped percentage) is stored as an integer `q` in
               1e-4 percent, the displayed precision, so equal displayed scores tie. the rank index counts q in
               BUCKETS fixed-width buckets with open-ended edges.
*/

// flags on a cell score, one bit each: past the perfect build, and lean (its breakdown is filled later). bit 1 is
// reserved, because stored rows can have it set
export const SCORE_FLAGS = { overPerfect: 2, lean: 4 } as const

// q units per score percent
const Q_PER_PERCENT = 10_000

// a build score (percent) as the ranking integer, truncated toward zero, so a score displayed from q equals the exact
// score truncated. float error under a millionth of a unit rounds to the nearest unit
export function toQ(score: number): number {
  if (!Number.isFinite(score)) throw new Error(`score: ${score} is not a finite score`)
  const scaled = score * Q_PER_PERCENT
  const near = Math.round(scaled)
  return Math.abs(scaled - near) <= 1e-6 ? near : Math.trunc(scaled)
}

// the displayed score for a q
export function fromQ(q: number): number {
  return q / Q_PER_PERCENT
}

// the rank index's bucket count, and the mapping from q: bucket = (q + Q_OFFSET) >> BUCKET_SHIFT, clamped
export const BUCKETS = 4096
export const BUCKET_SHIFT = 10
export const Q_OFFSET = 1_000_000

// the bucket a q is counted in
export function bucketOf(q: number): number {
  const raw = Math.floor((q + Q_OFFSET) / (1 << BUCKET_SHIFT))
  return raw < 0 ? 0 : raw >= BUCKETS ? BUCKETS - 1 : raw
}

// lowest q of a bucket (-Infinity for the bottom bucket, which includes everything below)
export function bucketLow(bucket: number): number {
  return bucket <= 0 ? Number.NEGATIVE_INFINITY : bucket * (1 << BUCKET_SHIFT) - Q_OFFSET
}

// highest q of a bucket (Infinity for the top bucket, which includes everything above)
export function bucketHigh(bucket: number): number {
  return bucket >= BUCKETS - 1 ? Number.POSITIVE_INFINITY : (bucket + 1) * (1 << BUCKET_SHIFT) - Q_OFFSET - 1
}
