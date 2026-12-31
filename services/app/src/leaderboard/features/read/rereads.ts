/*
  Author: Runor Ewhro
  description: reads the cards of open automatic reports again once a newer card reader is live, so a doubt the new
               reader no longer has closes its report (ingest.ts settleCardReports). the reader is live when a read
               returns the parser version this api was built with; until one has, each pass reads one reported card as
               a probe, so the sweep starts without waiting on a player's card. each version is swept once.
*/

import { BUILD_PARSER_VER } from '@lb/parser-version'
import type { ApiEnv } from '../../../env.ts'
import { openCheckReports } from '../../db/moderation.ts'
import { buildRef } from '../builds/lifecycle.ts'
import { findSubmission } from '../../shared/stubs.ts'
import { buildDeleted } from '../submissions/status.ts'
import { sendReads } from './queue.ts'
import { READER_SEEN, REPORTS_SWEPT } from './readerVersion.ts'

// the most reports one sweep reads again; a sweep marks its version done, so reports past this wait for the next one
const SWEEP_REPORTS = 500
const ACTOR = 'system:report-rereads'

// the card a build was read from, or null when the build is gone
async function buildCard(env: RereadEnv, buildId: string): Promise<string | null> {
  try {
    const ref = buildRef(env, buildId)
    return (await ref.board.buildRecord(ref.resonator, ref.local))?.card ?? null
  } catch (error) {
    console.error('report reread: build not found', buildId, error)
    return null
  }
}

// whether a reported card can be read again with this version, setting a refused one back to pending
async function readyForSweep(env: RereadEnv, cardId: string): Promise<boolean> {
  const found = await findSubmission(env, cardId)
  if (!found) return false
  const { ref, card } = found
  if (card.status === 'blocked' || card.status === 'pending' || card.image_erased_at != null || card.read_ver === BUILD_PARSER_VER) return false
  if (card.status === 'rejected') await ref.stub.setStatus(ref.shard, ref.no, 'pending', null, ACTOR)
  else if (await buildDeleted(env, card)) return false
  return true
}

type RereadEnv = Pick<ApiEnv, 'DB' | 'BOARDS' | 'CARD_REGISTRY' | 'READ_QUEUE'>

// once a read has come back from this api's reader version, reads the cards of open automatic reports again with it;
// before then, reads one of them as a probe, whose read records the version for the next pass. returns the cards sent.
// a card already read with the version, blocked, without its image or with a deleted build is left out, and a refused
// card goes back to pending so its read can place a build
export async function rereadReportedCards(env: RereadEnv, now: number): Promise<number> {
  const db = env.DB
  const { results } = await db.prepare('SELECT key, value FROM settings WHERE key IN (?, ?)').bind(READER_SEEN, REPORTS_SWEPT)
    .all<{ key: string; value: string }>()
  const setting = new Map(results.map((row) => [row.key, row.value]))
  if (setting.get(REPORTS_SWEPT) === BUILD_PARSER_VER) return 0
  const live = setting.get(READER_SEEN) === BUILD_PARSER_VER

  const sent: string[] = []
  const seen = new Set<string>()
  for (const report of await openCheckReports(db, SWEEP_REPORTS)) {
    const cardId = report.card_id ?? (report.build_id ? await buildCard(env, report.build_id) : null)
    if (!cardId || seen.has(cardId)) continue
    seen.add(cardId)
    if (!await readyForSweep(env, cardId)) continue
    sent.push(cardId)
    if (!live) break
  }
  await sendReads(env, sent.map((cardId) => ({ cardId })))
  if (!live) {
    if (sent.length) console.log('report rereads: probing reader', BUILD_PARSER_VER, sent[0])
    return sent.length
  }
  await db.prepare(`INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
      ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`).bind(REPORTS_SWEPT, BUILD_PARSER_VER, now).run()
  if (sent.length) console.log('report rereads', BUILD_PARSER_VER, sent.length)
  return sent.length
}
