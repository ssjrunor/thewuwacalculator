/*
  Author: Runor Ewhro
  description: the one json encoding the leaderboard hashes: object keys sorted,
               array order kept, one trailing newline. rulesets, action plans
               and generated programs are all hashed over this text, so the
               same value always has the same hash. web crypto only, so it runs
               in workers and node alike.
*/

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value != null && typeof value === 'object' && !Array.isArray(value)

// sort object keys recursively while preserving array order and the trailing newline used by published hashes
export function canonicalJson(value: unknown): string {
  return `${encode(value, '')}\n`
}

// the text JSON.stringify gives a value whose objects were rebuilt with sorted keys, written directly, because a
// replacer runs once per value and on an action plan (millions of small arrays) dominates a ruleset's assembly time.
// a rebuilt object lists its array-index keys first in numeric order, then the rest sorted, and so does this
const INDEX_KEY = /^(?:0|[1-9]\d{0,9})$/
const isIndexKey = (key: string) => INDEX_KEY.test(key) && Number(key) < 4294967295

function orderedKeys(entry: Record<string, unknown>): string[] {
  const keys = Object.keys(entry).sort()
  const indices = keys.filter(isIndexKey)
  if (!indices.length) return keys
  return [...indices.sort((a, b) => Number(a) - Number(b)), ...keys.filter((key) => !isIndexKey(key))]
}

const hasToJson = (value: object) => typeof (value as { toJSON?: unknown }).toJSON === 'function'

// whether JSON.stringify already writes a value canonically: every object's keys are in canonical order (an object
// lists its index keys first in numeric order by itself, so only the rest are compared) and nothing converts itself
function inOrder(value: unknown): boolean {
  if (value === null || typeof value !== 'object') return true
  if (hasToJson(value)) return false
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index += 1) {
      const item: unknown = value[index]
      if (item !== null && typeof item === 'object' && !inOrder(item)) return false
    }
    return true
  }
  // its own keys first, so an unordered object fails before its values are walked
  const names = Object.keys(value)
  let last: string | null = null
  for (const name of names) {
    if (isIndexKey(name)) continue
    if (last !== null && !(last < name)) return false
    last = name
  }
  for (const name of names) if (!inOrder((value as Record<string, unknown>)[name])) return false
  return true
}

function encode(value: unknown, key: string): string | undefined {
  if (value != null && typeof value === 'object' && hasToJson(value)) value = (value as { toJSON(key: string): unknown }).toJSON(key)
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  // most stored values were read from canonical text and need no reordering
  if (inOrder(value)) return JSON.stringify(value)
  if (Array.isArray(value)) {
    let out = '['
    for (let index = 0; index < value.length; index += 1) {
      if (index) out += ','
      out += encode(value[index], String(index)) ?? 'null'
    }
    return `${out}]`
  }
  if (!isRecord(value)) return JSON.stringify(value)
  let out = '{'
  for (const name of orderedKeys(value)) {
    const text = encode(value[name], name)
    if (text === undefined) continue
    out += `${out.length > 1 ? ',' : ''}${JSON.stringify(name)}:${text}`
  }
  return `${out}}`
}

const toHex = (buffer: ArrayBuffer): string =>
  [...new Uint8Array(buffer)].map((byte) => byte.toString(16).padStart(2, '0')).join('')

export async function sha256Hex(data: string | Uint8Array<ArrayBuffer>): Promise<string> {
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data
  return toHex(await crypto.subtle.digest('SHA-256', bytes))
}
