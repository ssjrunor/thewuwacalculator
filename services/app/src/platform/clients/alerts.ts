/*
  Author: Runor Ewhro
  description: posts to the staff channel's discord webhook (ALERT_WEBHOOK).
*/

const TIMEOUT_MS = 10_000
// discord's message limit
const MAX_LENGTH = 2000

// posts a message that mentions nobody; returns whether discord accepted it, and false without a webhook
export async function postWebhook(url: string | undefined, content: string): Promise<boolean> {
  if (!url) return false
  try {
    const response = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(TIMEOUT_MS),
      body: JSON.stringify({ content: content.slice(0, MAX_LENGTH), allowed_mentions: { parse: [] } }) })
    if (!response.ok) console.error('webhook refused', response.status)
    return response.ok
  } catch (error) {
    // the message only, because an error can include the webhook's address, which is its secret
    console.error('webhook not reached', error instanceof Error ? error.name : 'error')
    return false
  }
}
