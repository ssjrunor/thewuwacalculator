/*
  Author: Runor Ewhro
  description: the object keys of the two R2 buckets.
*/

// LB_DATA: rulesets (each file once under its sha256, the manifest under its ruleset), benchmark cards, gzipped
//   detail objects, the seed template and stored programs
// CARDS: card images, card reads and media uploads

import type { RulesetManifest } from '@lb/contract/ruleset'

// LB_DATA

// a file under the ruleset's own prefix: its manifest, or any file of a ruleset without content addressing
export const rulesetKey = (id: string, path: string) => `rulesets/${id}/${path}`

// a ruleset file, except the manifest, stored once under its sha256 and shared between rulesets
export const contentKey = (sha256: string) => `ruleset-files/${sha256}`

// a scenario's benchmark cards (ScenarioBenchmarksFile), stored outside the manifest for display only. `path` is
// '<resonator>/<team>-<weapon>.json'
export const benchmarksKey = (id: string, path: string) => `benchmarks/${id}/${path}`

// a build's detail object on a ruleset (shared/detail.ts DetailObject)
export const detailKey = (rulesetId: string, resonator: number | string, buildId: string) =>
  `${detailPrefix(rulesetId, resonator)}${buildId}.json.gz`

// every detail object of one board on one ruleset
export const detailPrefix = (rulesetId: string, resonator: number | string) => `detail/${rulesetId}/${resonator}/`

// the detail object a board's seeded builds share (features/devdata/seed.ts): a copy of a real build's
export const seedTemplateKey = (rulesetId: string, resonator: number | string) => `seed/${rulesetId}/${resonator}/template.json.gz`

// a stored program (src/engine/leaderboard/rotationStore.ts) by its content key, gzipped, with a plain json form that
// is also read. the bucket's lifecycle rule expires this prefix (OPERATIONS.md)
export const rotationKey = (key: string, { gzipped }: { gzipped: boolean }) => `rotation-store/${key}.json${gzipped ? '.gz' : ''}`

// a ruleset file's object: the manifest under its ruleset, any other file by its hash in the manifest, or under the
// ruleset's own prefix when there is no hashed object
export async function rulesetObject(bucket: R2Bucket, id: string, path: string,
  manifest: Pick<RulesetManifest, 'hashes'> | null): Promise<R2ObjectBody | null> {
  const sha = path === 'manifest.json' ? null : manifest?.hashes[path]?.sha256
  return (sha ? await bucket.get(contentKey(sha)) : null) ?? bucket.get(rulesetKey(id, path))
}

// CARDS

// a card's image under its public id and stored extension
export const cardImageKey = (card: { id: string; ext: string }) => `cards/${card.id}.${card.ext}`

// one reader version's read of a card (CardReadResult json)
export const cardReadKey = (cardId: string, parserVer: string) => `reads/${cardId}/${parserVer}.json`

// an uploaded media file (db/media.ts)
export const mediaKey = (id: string) => `media/${id}`
