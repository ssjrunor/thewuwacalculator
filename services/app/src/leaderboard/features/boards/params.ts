/*
  Author: Runor Ewhro
  description: parses the query parameters of the public board reads: resonator, team, weapon, sequence, server,
               offset, limit, Energy Regen range with its cursor, and pinned players.
*/

import { ER_STEP } from '@lb/contract/api'
import { canonicalResonatorId } from '@lb/contract/identity'
import { HttpError } from '../../../platform/http/envelope.ts'
import { parseBuildId } from '../../../platform/shared/ids.ts'
import type { ErCursor, ErRange, FacetPick, SrFilter } from '../../shared/board.ts'

const MAX_LIMIT = 100

const DEFAULT_LIMIT = 50

// the deepest offset a page may start at
const MAX_OFFSET = 10_000_000

const optionalText = (params: URLSearchParams, name: string, pattern: RegExp): string | null => {
  const value = params.get(name)
  if (value == null || value === '') return null
  if (!pattern.test(value)) throw new HttpError('bad_request', `bad ${name}`)
  return value
}

export function parseResonator(resonatorId: string): number {
  if (!/^\d{4}$/.test(resonatorId)) throw new HttpError('bad_request', "who's that resonator?")
  return Number(canonicalResonatorId(resonatorId))
}

// a sequence and a server: a server digit (5-9) less four is its region key (leaderboard/board/store.ts regionKey)
export function parseSrFilter(params: URLSearchParams): SrFilter {
  const sequence = optionalText(params, 'sequence', /^[0-6]$/)
  const region = optionalText(params, 'region', /^[5-9]$/)
  return { seq: sequence == null ? null : Number(sequence), region: region == null ? null : Number(region) - 4 }
}

export interface BoardQuery {
  resonator: number
  pick: FacetPick
  filter: SrFilter
  offset: number
  limit: number
  // an Energy Regen range in bands, and the position its page continues from
  er?: ErRange
  after?: ErCursor | null
}

// the highest Energy Regen bound a request can set, in percent
const ER_BOUND_MAX = 1000

// an Energy Regen range (erMin, erMax in percent, multiples of ER_STEP) as bands; null without one
function parseErRange(params: URLSearchParams): ErRange | null {
  const bound = (name: string): number | null => {
    const text = optionalText(params, name, /^\d{1,4}$/)
    if (text == null) return null
    const value = Number(text)
    if (value % ER_STEP || value > ER_BOUND_MAX) throw new HttpError('bad_request', `${name} is a multiple of ${ER_STEP} up to ${ER_BOUND_MAX}`)
    return value / ER_STEP
  }
  const lo = bound('erMin')
  const hi = bound('erMax')
  if (lo == null && hi == null) return null
  if (lo != null && hi != null && hi <= lo) throw new HttpError('bad_request', 'erMax is above erMin')
  return { lo: lo ?? 0, hi: hi ?? Number.MAX_SAFE_INTEGER }
}

// an Energy Regen page's cursor (erCursorText): ns, build and the range's rows before it
function parseErCursor(params: URLSearchParams): ErCursor | null {
  const text = optionalText(params, 'after', /^-?\d{1,16}\.\d{1,12}\.\d{1,9}$/)
  if (text == null) return null
  const [ns, build, before] = text.split('.').map(Number)
  if (![ns, build, before].every(Number.isSafeInteger)) throw new HttpError('bad_request', 'bad after')
  return { ns, build, before }
}

export function parseBoardQuery(resonatorId: string, params: URLSearchParams): BoardQuery {
  const limit = Number(params.get('limit') ?? DEFAULT_LIMIT)
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) throw new HttpError('bad_request', `limit is 1 to ${MAX_LIMIT}`)
  const offset = Number(params.get('offset') ?? 0)
  if (!Number.isInteger(offset) || offset < 0 || offset > MAX_OFFSET) throw new HttpError('bad_request', 'bad offset')
  const weapon = optionalText(params, 'weapon', /^\d{8}$/)
  const er = parseErRange(params)
  const after = parseErCursor(params)
  if (er && offset) throw new HttpError('bad_request', 'an Energy Regen range pages with after, not offset')
  if (after && !er) throw new HttpError('bad_request', 'after continues an Energy Regen range')
  return {
    resonator: parseResonator(resonatorId),
    pick: { team: optionalText(params, 'team', /^\d{4}(-\d{4}){2}$/), weapon: weapon == null ? null : Number(weapon) },
    filter: parseSrFilter(params), offset, limit, ...(er ? { er, after } : {}),
  }
}

// at most this many pins in one request: the pin cap (leaderboard/db/social.ts FOLLOW_CAP)
const PIN_REFS_MAX = 500

// the requested pinned players: uids (`u`) and, for players who hide their uid, one of their builds (`b`), each comma
// separated
export function parsePinRefs(params: URLSearchParams): { uids: string[]; builds: string[] } {
  const list = (name: string) => [...new Set((params.get(name) ?? '').split(',').filter(Boolean))]
  const uids = list('u'), builds = list('b')
  if (uids.some((uid) => !/^\d{9}$/.test(uid)) || builds.some((id) => !parseBuildId(id))) throw new HttpError('bad_request', 'bad pins')
  if (uids.length + builds.length > PIN_REFS_MAX) throw new HttpError('bad_request', `up to ${PIN_REFS_MAX} pins at once`)
  return { uids, builds }
}
