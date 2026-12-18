/*
  Author: Runor Ewhro
  description: reads a card and places its build on its board. the read evidence (snapshot and confidence) is stored
               in CARDS and the outcome in the card's registry shard; a refused read stores only those.
*/

import { canonicalJson, sha256Hex } from '@lb/contract/canonical'
import { canonicalResonatorId } from '@lb/contract/identity'
import type { CardReadFlag, CardReadResult } from '@lb/contract/read'
import type { BuildSnapshot } from '@lb/contract/snapshot'
import type { ApiEnv } from '../../env.ts'
import { formatBuildId, parseBuildId } from '../../shared/ids.ts'
import { packSnapshot } from '../../shared/snapshotPack.ts'
import { addPlayerStatement, getPlayer, upsertPlayerStatement } from '../../db/identity.ts'
import { insertReportStatement, openCardReport } from '../../db/moderation.ts'
import { stoppedBy } from '../../db/sanctions.ts'
import { cardNameAt, type CardRecord } from '../../cards/registry.ts'
import type { Placement } from '../../shared/board.ts'
import { loadCardImage } from '../../cards/images.ts'
import { playerFacts } from '../people/players.ts'
import { boardOf, cardRef, findCard } from '../../shared/stubs.ts'
import type { CardReader } from '../../clients/reader.ts'
import { cardImageKey, cardReadKey } from '../../shared/r2.ts'
import { buildDeleted } from '../cards/status.ts'

export type IngestOutcome =
  | { kind: 'skipped'; reason: 'missing' | 'blocked' | 'deleted' | 'image_missing' }
  | { kind: 'rejected'; reason: 'uid_unreadable' | 'unreadable' | 'suspended'; read: CardReadResult }
  | { kind: 'placed'; uid: string; buildId: string; resonatorId: string; placement: Placement; read: CardReadResult }

// the fields that identify a repeated build: the card's stats, without its name or data version
export const snapshotHash = (snapshot: BuildSnapshot): Promise<string> =>
  sha256Hex(canonicalJson({ v: snapshot.v, uid: snapshot.uid, resonator: snapshot.resonator, weapon: snapshot.weapon,
    echoes: snapshot.echoes }))

export interface IngestOptions {
  reader: CardReader
  // uids in the submitter's session
  sessionUids?: string[]
  // whether the card itself proves control (a fresh card logging in)
  freshLogin?: boolean
  now: number
}

type IngestEnv = Pick<ApiEnv, 'LB' | 'CARDS' | 'BOARDS' | 'CARD_REGISTRY'>

export async function ingestCard(env: IngestEnv, cardId: string, options: IngestOptions): Promise<IngestOutcome> {
  const db = env.LB
  const found = await findCard(env, cardId)
  if (!found) return { kind: 'skipped', reason: 'missing' }
  const { ref, card } = found
  if (card.status === 'blocked') return { kind: 'skipped', reason: 'blocked' }
  // a repeated read message leaves a deleted build deleted; a new submission sets the card pending
  if (card.status === 'read' && !options.freshLogin && await buildDeleted(env, card)) return { kind: 'skipped', reason: 'deleted' }
  const bytes = await loadCardImage(env.CARDS, cardImageKey(card))
  if (!bytes) {
    // refuse a card whose image never reached storage, so it is not queued again and can be sent again (cards/intake.ts)
    if (card.status === 'pending') await ref.stub.setStatus(ref.shard, card.no, 'rejected', 'read_failed')
    return { kind: 'skipped', reason: 'image_missing' }
  }

  const read = await options.reader(bytes, card.content_type)
  // store the evidence before checking the result, so refused reads can be inspected
  await env.CARDS.put(cardReadKey(card.id, read.parserVer), JSON.stringify(read), { httpMetadata: { contentType: 'application/json' } })
  const resonatorId = read.snapshot ? canonicalResonatorId(read.snapshot.resonator.id) : read.resonatorId
  await ref.stub.recordRead(ref.shard, card.no, { parserVer: read.parserVer, outcome: read.outcome,
    uid: read.uid && /^\d{9}$/.test(read.uid) ? Number(read.uid) : null, resonator: resonatorId ? Number(resonatorId) : null })
  const reject = async (reason: Extract<IngestOutcome, { kind: 'rejected' }>['reason']): Promise<IngestOutcome> => {
    await ref.stub.setStatus(ref.shard, card.no, 'rejected', reason)
    return { kind: 'rejected', reason, read }
  }
  if (read.outcome !== 'ok' || !read.snapshot || !read.uid || read.uid === '0' || !resonatorId) {
    // a kuro card refused for its uid alone opens a report for staff to enter the uid (POST /admin/cards/:id/uid)
    if (card.source === 'kuro' && read.awaitingUid && !await openCardReport(db, card.id)) {
      const guess = /^\d{9}$/.test(read.awaitingUid.uid) ? ` (best read ${read.awaitingUid.uid})` : ''
      await insertReportStatement(db, { buildId: null, cardId: card.id, subjectUid: null, reason: 'misread',
        details: `Automatic: the UID could not be read${guess}, so the card was refused. Everything else read; enter the UID from the card to place the build.` },
      options.now).statement.run()
    }
    // empty echo slots are read as part of the build, which leaves these two refusal reasons
    return reject(read.outcome === 'uid_unreadable' ? 'uid_unreadable' : 'unreadable')
  }
  return placeRead(env, card, { ...read, snapshot: read.snapshot, uid: read.uid }, options)
}

// places an accepted read: stores the player, places the build on its board, and reports doubts; `checks: false`
// (staff entered the uid) skips the report
export async function placeRead(env: IngestEnv, card: CardRecord, read: CardReadResult & { snapshot: BuildSnapshot; uid: string },
  options: Omit<IngestOptions, 'reader'> & { checks?: boolean }): Promise<IngestOutcome> {
  const db = env.LB
  const ref = cardRef(env, card.id)!
  const resonatorId = canonicalResonatorId(read.snapshot.resonator.id)
  const reject = async (reason: Extract<IngestOutcome, { kind: 'rejected' }>['reason']): Promise<IngestOutcome> => {
    await ref.stub.setStatus(ref.shard, card.no, 'rejected', reason)
    return { kind: 'rejected', reason, read }
  }
  const uid = read.uid
  const player = await getPlayer(db, uid)
  // a suspended or banned uid is refused; the card can be read again after the sanction ends
  if (await stoppedBy(db, 'uid', uid, options.now)) return reject('suspended')
  // an unverified card does not rename the player; verification does (moderation/builds.ts)
  const verified = card.source === 'kuro'
  await (verified ? upsertPlayerStatement(db, { uid, name: read.snapshot.name, nameAt: cardNameAt(card) }, options.now)
    : addPlayerStatement(db, uid, options.now)).run()
  const facts = (await playerFacts(db, uid))!
  const resonator = Number(resonatorId)
  // the build is the submitter's own for a fresh-card login or a session with the uid on the card
  const { placement } = await boardOf(env, resonator).place(resonator, {
    uid: Number(uid), player: facts, card: card.id, snap: packSnapshot(read.snapshot), snapHash: await snapshotHash(read.snapshot),
    seq: read.snapshot.resonator.sequence, drawnAt: card.kuro_last_modified,
    owner: options.freshLogin === true || (options.sessionUids ?? []).includes(uid),
    verified, now: options.now,
  })
  const buildId = formatBuildId({ resonator, local: placement.local })
  await ref.stub.setPlaced(ref.shard, card.no, Number(uid), resonator, buildId)
  // a new read that differs from the card's earlier read replaces the build made from it
  const before = card.build && card.build !== buildId ? parseBuildId(card.build) : null
  if (before) await boardOf(env, before.resonator).retireCardBuild(before.resonator, before.local, card.id)
  // doubts open one report for a moderator without blocking the build; an unverified build needs none, because staff
  // check it before it is public
  const details = options.checks === false || !verified ? null : readCheckDetails(read, { name: player?.last_name ?? null, nameAt: player?.name_at ?? null },
    cardNameAt(card), !placement.repeated)
  if (details) {
    await insertReportStatement(db, { buildId, subjectUid: uid, reason: 'misread', details }, options.now).statement.run()
  }
  return { kind: 'placed', uid, buildId, resonatorId: String(resonator), placement, read }
}

const MISSING_NAME: Partial<Record<CardReadFlag, string>> = {
  name_blank: 'the card prints no player name',
  name_obscured: 'art behind the player name kept it from being read',
  name_unread: 'the player name could not be read',
}

// the fields the reader left blank, for staff to fill in (scoring maxes them all), without doubts the reader resolved
// (the resonator from the portrait, the weapon from the icon)
const BUILD_FLAGS: Partial<Record<CardReadFlag, string>> = {
  level_unread: 'the resonator level was not read',
  weapon_level_unread: 'the weapon level was not read',
  weapon_unread: 'the weapon was not read (scored with each scenario\'s weapon)',
  skill_unread: 'a skill level was not read',
}

// the report text for a read with doubts, or null. `stored` is the player's name before this read with its card's
// first-drawn date, and `drawnAt` this card's. a name is reported when it changes the shown name, and the build's own
// doubts for a new build
export function readCheckDetails(read: CardReadResult, stored: { name: string | null; nameAt: number | null }, drawnAt: number,
  newBuild: boolean): string | null {
  const flags = read.confidence.flags ?? []
  const name = read.snapshot?.name ?? null
  const storedName = stored.name
  const renames = stored.nameAt == null || drawnAt >= stored.nameAt
  const notes: string[] = []

  if (name === null && storedName === null && newBuild) {
    const why = flags.map((flag) => MISSING_NAME[flag]).find(Boolean) ?? 'no player name was read'
    notes.push(`${why}, so the player shows as Unnamed`)
  } else if (name !== null && name !== storedName && renames) {
    const edge = flags.includes('name_edge') ? ', and its edge punctuation may be a misread decoration such as "~"' : ''
    // a chinese card's non-latin name ("Λæα" read as "Λξεα") comes from one model, so staff check it in either case
    const unsure = flags.includes('name_unconfirmed') ? ', but no second read confirmed it, so it may be wrong' : ''
    if (storedName !== null) notes.push(`the player name changed from "${storedName}" to "${name}"${edge}${unsure}`)
    else if (edge || unsure) notes.push(`the player name was read as "${name}"${edge}${unsure}`)
  }

  if (newBuild) {
    const review = read.confidence.review ?? []
    if (review.length) {
      const values = review.map(({ slot, key }) => `echo ${slot + 1} ${key}`).join(', ')
      notes.push(`${review.length === 1 ? 'a value was' : `${review.length} values were`} corrected by one character (${values})`)
    }
    for (const flag of flags) if (BUILD_FLAGS[flag]) notes.push(BUILD_FLAGS[flag])
  }

  if (!notes.length) return null
  return `Automatic: ${notes.join('; ')}. The build was accepted; check the card if something looks wrong.`
}

export type { CardRecord }
