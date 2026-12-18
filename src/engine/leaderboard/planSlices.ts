/*
  Author: Runor Ewhro
  description: finds each team's plan in a single actions file on its raw bytes, because decoding the whole file as
               one string needs twice its size in memory and fails in workerd for large rulesets. json's structural
               characters are ascii, and utf-8 has no ascii bytes inside multi-byte characters.
*/

const decoder = new TextDecoder()

const QUOTE = 0x22, BACKSLASH = 0x5c, COLON = 0x3a, COMMA = 0x2c
const OPEN_OBJECT = 0x7b, CLOSE_OBJECT = 0x7d, OPEN_ARRAY = 0x5b, CLOSE_ARRAY = 0x5d
const isSpace = (byte: number | undefined) => byte === 0x20 || byte === 0x09 || byte === 0x0a || byte === 0x0d

// the byte after a string's closing quote, skipping each escaped byte
function stringEnd(bytes: Uint8Array, at: number): number {
  for (let index = at + 1, length = bytes.length; index < length; index += 1) {
    const byte = bytes[index]
    if (byte === BACKSLASH) index += 1
    else if (byte === QUOTE) return index + 1
  }
  throw new SyntaxError('unterminated string')
}

// a json value's end from its first byte: a string (with escapes), an object or array (by depth), or a bare literal.
// JSON.parse validates each piece; this is one flat loop, because it reads every byte of the actions file
function valueEnd(bytes: Uint8Array, at: number): number {
  const first = bytes[at]
  if (first === QUOTE) return stringEnd(bytes, at)
  if (first === OPEN_OBJECT || first === OPEN_ARRAY) {
    let depth = 0
    for (let index = at, length = bytes.length; index < length; index += 1) {
      const byte = bytes[index]
      if (byte === QUOTE) {
        for (index += 1; index < length; index += 1) {
          const inner = bytes[index]
          if (inner === BACKSLASH) index += 1
          else if (inner === QUOTE) break
        }
      } else if (byte === OPEN_OBJECT || byte === OPEN_ARRAY) depth += 1
      else if (byte === CLOSE_OBJECT || byte === CLOSE_ARRAY) {
        depth -= 1
        if (depth === 0) return index + 1
      }
    }
    throw new SyntaxError('unterminated object')
  }
  let index = at
  while (index < bytes.length) {
    const byte = bytes[index]
    if (byte === COMMA || byte === CLOSE_OBJECT || byte === CLOSE_ARRAY || isSpace(byte)) break
    index += 1
  }
  if (index === at) throw new SyntaxError('unexpected value')
  return index
}

const skipSpace = (bytes: Uint8Array, at: number) => {
  while (at < bytes.length && isSpace(bytes[at])) at += 1
  return at
}

// an object's members as [key, start, end] of each value's bytes
function members(bytes: Uint8Array, at: number): Array<[string, number, number]> {
  if (bytes[at] !== OPEN_OBJECT) throw new SyntaxError('expected an object')
  const out: Array<[string, number, number]> = []
  let index = skipSpace(bytes, at + 1)
  if (bytes[index] === CLOSE_OBJECT) return out
  for (;;) {
    const keyEnd = valueEnd(bytes, index)
    const key = JSON.parse(decoder.decode(bytes.subarray(index, keyEnd))) as unknown
    if (typeof key !== 'string') throw new SyntaxError('expected a key')
    index = skipSpace(bytes, keyEnd)
    if (bytes[index] !== COLON) throw new SyntaxError('expected :')
    const start = skipSpace(bytes, index + 1)
    const end = valueEnd(bytes, start)
    out.push([key, start, end])
    index = skipSpace(bytes, end)
    if (bytes[index] === COMMA) { index = skipSpace(bytes, index + 1); continue }
    if (bytes[index] === CLOSE_OBJECT) return out
    throw new SyntaxError('expected , or }')
  }
}

// an actions file's plans, each as a view of its json bytes, without decoding or parsing the whole file; a file the
// scan cannot follow is parsed whole, which throws on invalid json
export function planSlices(bytes: Uint8Array): Map<string, Uint8Array> {
  try {
    const start = skipSpace(bytes, 0)
    if (skipSpace(bytes, valueEnd(bytes, start)) !== bytes.length) throw new SyntaxError('trailing text')
    // a repeated key uses its last value, matching JSON.parse
    const plans = members(bytes, start).filter(([key]) => key === 'plans').at(-1)
    if (!plans) throw new SyntaxError('no plans')
    return new Map(members(bytes, plans[1]).map(([key, from, to]) => [key, bytes.subarray(from, to)]))
  } catch {
    const parsed = JSON.parse(decoder.decode(bytes)) as { plans?: Record<string, unknown> }
    const encoder = new TextEncoder()
    return new Map(Object.entries(parsed.plans ?? {}).map(([key, plan]) => [key, encoder.encode(JSON.stringify(plan))]))
  }
}
