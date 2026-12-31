/*
  Author: Runor Ewhro
  description: reads a submission's card image and places its build on its board. the read evidence (snapshot and
               confidence) is stored in CARDS and the outcome in the submission's registry shard; a refused read stores only those.
               a uid the reader could not confirm is filled from a uid it nearly matches (the submitter's, or a stored
               player of the card's name), and the read's doubts open one automatic report, which a later clean card
               or a re-read closes.
*/

import { canonicalJson, sha256Hex } from '@lb/contract/canonical'
import { canonicalResonatorId } from '@lb/contract/identity'
import type { ReadFlag, BuildReadResult } from '@lb/contract/read'
import type { BuildSnapshot } from '@lb/contract/snapshot'
import type { ApiEnv } from '../../../env.ts'
import { formatBuildId, parseBuildId } from '../../../platform/shared/ids.ts'
import { packSnapshot } from '../../shared/snapshotPack.ts'
import { addPlayerStatement, getPlayer, upsertPlayerStatement } from '../../../platform/db/identity.ts'
import {
  attachSubmissionReportsStatement, insertReportNoteStatement, insertReportStatement, narrowReportStatement, openCardCheckReports,
  openSubmissionReport, openUidCheckReports, type ReportCheck, reportChecks, type ReportRow, resolveReportStatement,
 suggestOnCardReportsStatement } from '../../db/moderation.ts'
import { auditStatement } from '../../../platform/db/audit.ts'
import { noteReaderVersion } from './readerVersion.ts'
import { checkName } from './nameCheck.ts'
import { stoppedBy } from '../../../platform/db/sanctions.ts'
import { nameDrawnAt, type SubmissionRecord } from '../../submissions/registry.ts'
import type { Placement } from '../../shared/board.ts'
import { loadCardImage } from '../../submissions/images.ts'
import { playerFacts } from '../people/players.ts'
import { boardOf, submissionRef, findSubmission } from '../../shared/stubs.ts'
import type { BuildReader } from '../../clients/reader.ts'
import { cardImageKey, buildReadKey } from '../../shared/r2.ts'
import { buildDeleted } from '../submissions/status.ts'

type IngestOutcome =
  | { kind: 'skipped'; reason: 'missing' | 'blocked' | 'deleted' | 'image_missing' | 'settled' }
  | { kind: 'rejected'; reason: 'uid_unreadable' | 'unreadable' | 'suspended'; read: BuildReadResult }
  | { kind: 'placed'; uid: string; buildId: string; resonatorId: string; placement: Placement; read: BuildReadResult }

// the fields that identify a repeated build: the build's stats, without its name or data version
export const snapshotHash = (snapshot: BuildSnapshot): Promise<string> =>
  sha256Hex(canonicalJson({ v: snapshot.v, uid: snapshot.uid, resonator: snapshot.resonator, weapon: snapshot.weapon,
    echoes: snapshot.echoes }))

interface IngestOptions {
  reader: BuildReader
  // uids in the submitter's session
  sessionUids?: string[]
  // whether the card itself proves control (a fresh card logging in)
  freshLogin?: boolean
  // read the submission only while it is pending (a requeued message)
  pendingOnly?: boolean
  now: number
}

type IngestEnv = Pick<ApiEnv, 'DB' | 'CARDS' | 'BOARDS' | 'CARD_REGISTRY' | 'AI'>

export async function ingestSubmission(env: IngestEnv, submissionId: string, options: IngestOptions): Promise<IngestOutcome> {
  const db = env.DB
  const found = await findSubmission(env, submissionId)
  if (!found) return { kind: 'skipped', reason: 'missing' }
  const { ref, card: submission } = found
  if (submission.status === 'blocked') return { kind: 'skipped', reason: 'blocked' }
  if (options.pendingOnly && submission.status !== 'pending') return { kind: 'skipped', reason: 'settled' }
  // a repeated read message leaves a deleted build deleted; submitting it again sets it pending
  if (submission.status === 'read' && !options.freshLogin && await buildDeleted(env, submission)) return { kind: 'skipped', reason: 'deleted' }
  const bytes = await loadCardImage(env.CARDS, cardImageKey(submission))
  if (!bytes) {
    // refuse a submission whose image never reached storage, so it is not queued again and can be sent again
    // (leaderboard/features/submissions/intake.ts)
    if (submission.status === 'pending') {
      await ref.stub.setStatus(ref.shard, submission.no, 'rejected', 'read_failed', null,
        { error: 'the card image never reached storage', owners: options.sessionUids ?? [] })
    }
    return { kind: 'skipped', reason: 'image_missing' }
  }

  const read = await options.reader(bytes, submission.content_type)
  // store the evidence before checking the result, so refused reads can be inspected
  await env.CARDS.put(buildReadKey(submission.id, read.parserVer), JSON.stringify(read), { httpMetadata: { contentType: 'application/json' } })
  await noteReaderVersion(db, read.parserVer, options.now)
  const resonatorId = read.snapshot ? canonicalResonatorId(read.snapshot.resonator.id) : read.resonatorId
  await ref.stub.recordRead(ref.shard, submission.no, { parserVer: read.parserVer, outcome: read.outcome,
    uid: read.uid && /^\d{9}$/.test(read.uid) ? Number(read.uid) : null, resonator: resonatorId ? Number(resonatorId) : null })
  const reject = async (reason: Extract<IngestOutcome, { kind: 'rejected' }>['reason']): Promise<IngestOutcome> => {
    await ref.stub.setStatus(ref.shard, submission.no, 'rejected', reason, null, { owners: options.sessionUids ?? [] })
    return { kind: 'rejected', reason, read }
  }
  if (read.outcome !== 'ok' || !read.snapshot || !read.uid || read.uid === '0' || !resonatorId) {
    // a read refused for its uid alone is placed under the one known uid it nearly matches
    const filled = read.awaitingUid ? await fillUid(db, read.awaitingUid, options.sessionUids ?? [], read.confidence.flags ?? []) : null
    if (read.awaitingUid && filled) {
      const placed = await placeRead(env, submission, { ...read, outcome: 'ok', uid: filled.uid, snapshot: { ...read.awaitingUid, uid: filled.uid } },
        { ...options, filledBy: filled.by })
      if (placed.kind === 'placed') {
        await auditStatement(db, { actorKind: 'system', actorId: null, action: 'card.uid_filled', subjectKind: 'card', subjectId: submission.id,
          data: { uid: filled.uid, read: read.awaitingUid.uid || null, by: filled.by, buildId: placed.buildId } }, options.now).run()
      }
      return placed
    }
    // a kuro card's submission refused for its uid alone opens a report for staff to enter the uid (POST /admin/cards/:id/uid)
    if (submission.source === 'kuro' && read.awaitingUid && !await openSubmissionReport(db, submission.id)) {
      const guess = /^\d{9}$/.test(read.awaitingUid.uid) ? ` (best read ${read.awaitingUid.uid})` : ''
      await insertReportStatement(db, { buildId: null, cardId: submission.id, subjectUid: null, reason: 'misread',
        details: `Automatic: the UID could not be read${guess}, so the card was refused. Everything else read; enter the UID from the card to place the build.`,
        checks: ['uid'] },
      options.now).statement.run()
    }
    // empty echo slots are read as part of the build, which leaves these two refusal reasons
    return reject(read.outcome === 'uid_unreadable' ? 'uid_unreadable' : 'unreadable')
  }
  return placeRead(env, submission, { ...read, snapshot: read.snapshot, uid: read.uid }, options)
}

// places an accepted read: stores the player, places the build on its board, settles the automatic reports a clean
// read answers, and reports doubts; `checks: false` (staff entered the uid) skips the reports. `filledBy` names where a
// uid the reader could not confirm came from
export async function placeRead(env: IngestEnv, submission: SubmissionRecord, given: BuildReadResult & { snapshot: BuildSnapshot; uid: string },
  options: Omit<IngestOptions, 'reader'> & { checks?: boolean; filledBy?: UidSource }): Promise<IngestOutcome> {
  const db = env.DB
  // a doubted name on a kuro card gets a second read before the player is stored, so a name it confirms or fills is the
  // one stored; staff entering a uid (checks: false) skip it
  const named = submission.source === 'kuro' && options.checks !== false ? await checkName(env, submission.id, given, options.now)
    : { read: given, suggestion: null }
  const read = { ...named.read, snapshot: named.read.snapshot ?? given.snapshot, uid: given.uid }
  const ref = submissionRef(env, submission.id)!
  const resonatorId = canonicalResonatorId(read.snapshot.resonator.id)
  const reject = async (reason: Extract<IngestOutcome, { kind: 'rejected' }>['reason']): Promise<IngestOutcome> => {
    await ref.stub.setStatus(ref.shard, submission.no, 'rejected', reason, null, { owners: options.sessionUids ?? [] })
    return { kind: 'rejected', reason, read }
  }
  const uid = read.uid
  const player = await getPlayer(db, uid)
  // a suspended or banned uid is refused; the submission can be read again after the sanction ends
  if (await stoppedBy(db, 'uid', uid, options.now)) return reject('suspended')
  // an unverified build does not rename the player; verification does (moderation/builds.ts)
  const verified = submission.source === 'kuro'
  await (verified ? upsertPlayerStatement(db, { uid, name: read.snapshot.name, nameAt: nameDrawnAt(submission) }, options.now)
    : addPlayerStatement(db, uid, options.now)).run()
  const facts = (await playerFacts(db, uid))!
  const resonator = Number(resonatorId)
  // the build is the submitter's own for a fresh-card login or a session with the uid on the card
  const { placement } = await boardOf(env, resonator).place(resonator, {
    uid: Number(uid), player: facts, card: submission.id, snap: packSnapshot(read.snapshot), snapHash: await snapshotHash(read.snapshot),
    seq: read.snapshot.resonator.sequence, drawnAt: submission.kuro_last_modified,
    owner: options.freshLogin === true || (options.sessionUids ?? []).includes(uid),
    verified, now: options.now,
  })
  const buildId = formatBuildId({ resonator, local: placement.local })
  await ref.stub.setPlaced(ref.shard, submission.no, Number(uid), resonator, buildId)
  // a new read that differs from the submission's earlier read replaces the build made from it
  const before = submission.build && submission.build !== buildId ? parseBuildId(submission.build) : null
  if (before) await boardOf(env, before.resonator).retireCardBuild(before.resonator, before.local, submission.id)
  if (options.checks === false) return { kind: 'placed', uid, buildId, resonatorId: String(resonator), placement, read }
  const stored = { name: player?.last_name ?? null, nameAt: player?.name_at ?? null }
  // the card's own automatic reports first: a uid now known, and doubts this read no longer has
  const covered = await settleCardReports(db, submission, buildId, uid, read, options)
  if (named.suggestion && covered.has('name')) await suggestOnCardReportsStatement(db, submission.id, buildId, named.suggestion).run()
  // a verified card that reads the name cleanly and decides the shown name settles earlier name doubts on the uid
  if (verified && decidesName(stored, nameDrawnAt(submission))) await settleNameReports(db, uid, read, submission.id, options.now)
  // doubts open one report for a moderator without blocking the build; an unverified build needs none, because staff
  // check it before it is public. a report the card already has carries the doubts it names
  const check = verified ? readCheckDetails(read, stored, nameDrawnAt(submission), !placement.repeated) : null
  if (check && check.checks.some((kind) => !covered.has(kind))) {
    await insertReportStatement(db, { buildId, cardId: submission.id, subjectUid: uid, reason: 'misread', details: check.details,
      checks: check.checks, suggestion: named.suggestion }, options.now).statement.run()
  }
  return { kind: 'placed', uid, buildId, resonatorId: String(resonator), placement, read }
}

// where a filled uid came from: a uid in the submitter's session, or a stored player with the card's name
export type UidSource = 'session' | 'name'

const UID = /^[1-9]\d{8}$/

// the uids at most one digit from a read uid: itself, one digit changed, a missing digit added or an extra one removed
export function uidNeighbours(read: string): string[] {
  const digits = read.replace(/\D/g, '')
  const near = new Set<string>()
  if (digits.length === 9) {
    near.add(digits)
    for (let index = 0; index < 9; index += 1) {
      for (let digit = 0; digit <= 9; digit += 1) near.add(digits.slice(0, index) + digit + digits.slice(index + 1))
    }
  } else if (digits.length === 8) {
    for (let index = 0; index <= 8; index += 1) {
      for (let digit = 0; digit <= 9; digit += 1) near.add(digits.slice(0, index) + digit + digits.slice(index))
    }
  } else if (digits.length === 10) {
    for (let index = 0; index < 10; index += 1) near.add(digits.slice(0, index) + digits.slice(index + 1))
  }
  return [...near].filter((uid) => UID.test(uid))
}

// name flags that leave a read name in doubt, or no name at all
const NAME_DOUBTS = new Set<ReadFlag>(['name_blank', 'name_obscured', 'name_unread', 'name_edge', 'name_unconfirmed'])

// players per IN list, under D1's 100 bound values with the name
const UID_LOOKUP = 90

// the uid for a card whose two uid reads disagreed: the one uid in the submitter's session at most one digit from the
// best read, else the one stored player within a digit whose name is the card's name read without doubt; null when
// none or several qualify
export async function fillUid(db: D1Database, card: BuildSnapshot, sessionUids: string[], flags: ReadFlag[]): Promise<{ uid: string; by: UidSource } | null> {
  const near = uidNeighbours(card.uid)
  if (!near.length) return null
  const nearSet = new Set(near)
  const held = [...new Set(sessionUids)].filter((uid) => nearSet.has(uid))
  if (held.length) return held.length === 1 ? { uid: held[0], by: 'session' } : null
  if (!card.name || flags.some((flag) => NAME_DOUBTS.has(flag))) return null
  const named: string[] = []
  for (let start = 0; start < near.length; start += UID_LOOKUP) {
    const part = near.slice(start, start + UID_LOOKUP)
    const { results } = await db.prepare(`SELECT uid FROM players WHERE last_name = ? AND uid IN (${part.map(() => '?').join(',')})`)
      .bind(card.name, ...part).all<{ uid: string }>()
    named.push(...results.map((row) => row.uid))
  }
  return named.length === 1 ? { uid: named[0], by: 'name' } : null
}

// the doubts a read leaves whatever the player's stored name: what a re-read has to clear to close a report's doubt
export function readDoubts(read: BuildReadResult): Set<ReportCheck> {
  const flags = read.confidence.flags ?? []
  const doubts = new Set<ReportCheck>()
  if ((read.snapshot ?? read.awaitingUid)?.name == null || flags.some((flag) => NAME_DOUBTS.has(flag))) doubts.add('name')
  for (const flag of flags) {
    const kind = BUILD_FLAGS[flag]?.[0]
    if (kind) doubts.add(kind)
  }
  return doubts
}

// whether a card's name replaces the stored one: a card drawn at or after the stored name's card, or any card for an
// undated name
const decidesName = (stored: { nameAt: number | null }, drawnAt: number) => stored.nameAt == null || drawnAt >= stored.nameAt

const automatic = (text: string) => `Automatic: ${text}`

// statements closing an automatic report, with its audit row
function resolveAutomatically(db: D1Database, report: ReportRow, resolution: string, now: number): D1PreparedStatement[] {
  return [resolveReportStatement(db, report.id, 'resolved', automatic(resolution), now),
    auditStatement(db, { actorKind: 'system', actorId: null, action: 'report.resolved', subjectKind: 'report', subjectId: report.id,
      data: { automatic: true } }, now)]
}

// statements leaving an automatic report open with fewer doubts, and a note saying which were settled
function narrowAutomatically(db: D1Database, report: ReportRow, left: ReportCheck[], buildId: string | null, note: string, now: number) {
  return [narrowReportStatement(db, report.id, left, buildId),
    insertReportNoteStatement(db, { reportId: report.id, author: 'automatic', body: note }, now).statement]
}

const UID_FILLED: Record<UidSource, string> = {
  session: 'the UID was filled from the submitter\'s own UID, one digit from the best read',
  name: 'the UID was filled from the one stored player with the card\'s name, one digit from the best read',
}

// settles the open automatic reports about this card on placing it: a uid report is closed now that the build has a
// uid, and a build report loses the doubts this read no longer has (a re-read with a newer reader), closing when none
// are left, and follows the card to its new build. returns the doubts the reports left open name, which this read
// does not report again
async function settleCardReports(db: D1Database, submission: SubmissionRecord, buildId: string, uid: string, read: BuildReadResult,
  options: { filledBy?: UidSource; now: number }): Promise<Set<ReportCheck>> {
  const covered = new Set<ReportCheck>()
  const reports = await openCardCheckReports(db, submission.id, [submission.build, buildId])
  if (!reports.length) return covered
  const doubts = readDoubts(read)
  const statements: D1PreparedStatement[] = []
  for (const report of reports) {
    const checks = reportChecks(report)
    if (checks.includes('uid')) {
      statements.push(...resolveAutomatically(db, report, `${options.filledBy ? UID_FILLED[options.filledBy] : `a re-read with reader ${read.parserVer} read the UID`}, and the build was placed as ${buildId}.`, options.now))
      continue
    }
    const left = checks.filter((kind) => doubts.has(kind))
    if (!left.length) {
      statements.push(...resolveAutomatically(db, report, `the card was read again with reader ${read.parserVer}, which left none of these doubts.`, options.now))
    } else {
      for (const kind of left) covered.add(kind)
      if (left.length < checks.length) {
        const settled = checks.filter((kind) => !left.includes(kind)).join(', ')
        statements.push(...narrowAutomatically(db, report, left, buildId, `Read again with reader ${read.parserVer}, which settled: ${settled}.`, options.now))
      } else if (report.build_id !== buildId) {
        statements.push(narrowReportStatement(db, report.id, left, buildId))
      }
    }
  }
  // the card's reports filed before it had a build move to its build
  statements.push(attachSubmissionReportsStatement(db, submission.id, buildId, uid))
  await db.batch(statements)
  return covered
}

// closes the name doubts of the uid's earlier automatic reports when a card reads the name without doubt: a report
// with nothing else closes, and one with other doubts keeps those
async function settleNameReports(db: D1Database, uid: string, read: BuildReadResult & { snapshot: BuildSnapshot }, cardId: string, now: number) {
  const name = read.snapshot.name
  if (name === null || (read.confidence.flags ?? []).some((flag) => NAME_DOUBTS.has(flag))) return
  const statements: D1PreparedStatement[] = []
  for (const report of await openUidCheckReports(db, uid)) {
    if (report.card_id === cardId) continue
    const checks = reportChecks(report)
    const left = checks.filter((kind) => kind !== 'name')
    if (left.length === checks.length) continue
    const settled = `a later card (${cardId}) read the player name as "${name}" without doubt`
    statements.push(...(left.length ? narrowAutomatically(db, report, left, null, `${settled}; the name is settled.`, now)
      : resolveAutomatically(db, report, `${settled}.`, now)))
  }
  if (statements.length) await db.batch(statements)
}

const MISSING_NAME: Partial<Record<ReadFlag, string>> = {
  name_blank: 'the card prints no player name',
  name_obscured: 'art behind the player name kept it from being read',
  name_unread: 'the player name could not be read',
}

// the fields the reader left blank, for staff to fill in (scoring maxes them all), without doubts the reader resolved
// (the resonator from the portrait, the weapon from the icon). a missing weapon is context only (null): every scenario
// scores with its own weapon, so it opens no report
const BUILD_FLAGS: Partial<Record<ReadFlag, [ReportCheck | null, string]>> = {
  level_unread: ['level', 'the resonator level was not read'],
  weapon_level_unread: ['weapon_level', 'the weapon level was not read'],
  weapon_unread: [null, 'the weapon was not read (scored with each scenario\'s weapon)'],
  skill_unread: ['skill', 'a skill level was not read'],
}

// the report for a read with doubts, or null: its text and the kinds of doubt it raises. `stored` is the player's name
// before this read with its card's first-drawn date, and `drawnAt` this card's. a name is reported when it changes the
// shown name, and the build's own doubts for a new build. a plain name change, a card that prints no name,
// one-character value corrections and a missing weapon are named in a report filed for another doubt, and open none
// alone
export function readCheckDetails(read: BuildReadResult, stored: { name: string | null; nameAt: number | null }, drawnAt: number,
  newBuild: boolean): { details: string; checks: ReportCheck[] } | null {
  const flags = read.confidence.flags ?? []
  const name = read.snapshot?.name ?? null
  const storedName = stored.name
  const renames = decidesName(stored, drawnAt)
  const notes: string[] = []
  const checks = new Set<ReportCheck>()

  if (name === null && storedName === null && newBuild) {
    const why = flags.map((flag) => MISSING_NAME[flag]).find(Boolean) ?? 'no player name was read'
    notes.push(`${why}, so the player shows as Unnamed`)
    // a card that prints no name leaves nothing to check or enter: a later card with a name sets it
    if (!flags.includes('name_blank')) checks.add('name')
  } else if (name !== null && name !== storedName && renames) {
    const edge = flags.includes('name_edge') ? ', and its edge punctuation may be a misread decoration such as "~"' : ''
    // a chinese card's non-latin name ("Λæα" read as "Λξεα") comes from one model, so staff check it in either case
    const unsure = flags.includes('name_unconfirmed') ? ', but no second read confirmed it, so it may be wrong' : ''
    if (storedName !== null) {
      // a plain name change is context only
      notes.push(`the player name changed from "${storedName}" to "${name}"${edge}${unsure}`)
      if (edge || unsure) checks.add('name')
    } else if (edge || unsure) {
      notes.push(`the player name was read as "${name}"${edge}${unsure}`)
      checks.add('name')
    }
  }

  if (newBuild) {
    const review = read.confidence.review ?? []
    if (review.length) {
      const values = review.map(({ slot, key }) => `echo ${slot + 1} ${key}`).join(', ')
      // context only: the reader corrects a value when exactly one legal roll fits, so a correction opens no report
      notes.push(`${review.length === 1 ? 'a value was' : `${review.length} values were`} corrected by one character (${values})`)
    }
    for (const flag of flags) {
      const doubt = BUILD_FLAGS[flag]
      if (!doubt) continue
      notes.push(doubt[1])
      if (doubt[0]) checks.add(doubt[0])
    }
  }

  if (!checks.size) return null
  return { details: automatic(`${notes.join('; ')}. The build was accepted; check the card if something looks wrong.`), checks: [...checks] }
}

export type { SubmissionRecord }
