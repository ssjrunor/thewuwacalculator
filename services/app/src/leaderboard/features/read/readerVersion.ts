/*
  Author: Runor Ewhro
  description: records when the card reader serving reads is the version this api was built with, which starts the
               re-read of reported cards (rereads.ts).
*/

import { BUILD_PARSER_VER } from '@lb/parser-version'

// settings keys: the newest parser version a read returned, and the version whose reports were last read again
export const READER_SEEN = 'reader_parser_seen'
export const REPORTS_SWEPT = 'report_rereads_parser'

// the version this isolate last recorded, so a read writes the setting once per isolate
let recorded: string | null = null

// records that the reader serving reads is this api's version
export async function noteReaderVersion(db: D1Database, parserVer: string, now: number): Promise<void> {
  if (parserVer !== BUILD_PARSER_VER || recorded === parserVer) return
  await db.prepare(`INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
      ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at WHERE settings.value <> excluded.value`)
    .bind(READER_SEEN, parserVer, now).run()
  recorded = parserVer
}
