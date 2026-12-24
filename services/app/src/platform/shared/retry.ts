/*
  Author: Runor Ewhro
  description: retry rules of the queue consumers: the delay before each attempt, and whether a repeated failure comes
               from the message or from storage being down.
*/

const FIRST_DELAY_S = 30
const LONGEST_DELAY_S = 3600

// attempts after which a failure with working storage is the message's fault, and the message is settled as failed
export const OWN_ATTEMPTS = 3

// seconds before the next attempt: 30 s doubling to an hour, so a queue's 12 retries (wrangler.jsonc) span 6 hours
export const backoffSeconds = (attempts: number): number =>
  Math.min(LONGEST_DELAY_S, FIRST_DELAY_S * 2 ** Math.max(0, Math.min(attempts, 20) - 1))

// whether D1 and a bucket respond
export async function storageUp(db: D1Database, bucket: R2Bucket): Promise<boolean> {
  try {
    await Promise.all([db.prepare('SELECT 1 AS up').first(), bucket.head('storage-check')])
    return true
  } catch {
    return false
  }
}

// D1's messages for a lost connection, a restart or a full queue (developers.cloudflare.com/d1, debug D1), apart from
// those for a bad statement
const D1_DOWN = /D1.*(network connection lost|overloaded|too many requests queued|reset|transient issue|internal error|exceeded timeout)/i

// whether storage failed the call: D1 was down, or a Durable Object call was lost (a deploy, a network loss, a full
// object) before its method's own error
export const isTransient = (error: unknown): boolean => {
  const failure = error as { retryable?: boolean; overloaded?: boolean; message?: string } | null
  return failure?.retryable === true || failure?.overloaded === true || D1_DOWN.test(String(failure?.message ?? ''))
}

// whether the same call can run again at once; an overloaded object or database needs time
export const worthRepeating = (error: unknown): boolean =>
  isTransient(error) && (error as { overloaded?: boolean }).overloaded !== true && !/overloaded|queued/i.test(String((error as Error).message))

// whether a message that failed this attempt is settled as failed now
export const failsForGood = async (error: unknown, attempts: number, up: () => Promise<boolean>): Promise<boolean> =>
  attempts >= OWN_ATTEMPTS && !isTransient(error) && await up()
