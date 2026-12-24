/*
  Author: Runor Ewhro
  description: a short message in the app's toast corner, and the one for a failed request to the app's server.
*/

import { useTstStr } from '@/shared/util/toastStore'
import { errorText } from '@/application/server/errors'

export function notify(text: string, bad = false) {
  useTstStr.getState().show({ content: text, variant: bad ? 'error' : 'success' })
}

// shows a failed request's message
export const failed = (error: unknown) => notify(errorText(error), true)
