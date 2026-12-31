/*
  Author: Runor Ewhro
  description: the app's ai checks (platform/ai): the tasks, their modes and what a check returns. a task is one fixed
               question with a versioned prompt; the feature that runs it decides what the answer does.
*/

// card_name: the player name printed on a card's name line, read from a strip of the card
export type AiTask = 'card_name'
export const AI_TASKS: readonly AiTask[] = ['card_name']

// off: never runs. shadow: runs and is recorded and shown to staff, and decides nothing. on: the feature may act on it
export type AiMode = 'off' | 'shadow' | 'on'
export const AI_MODES: readonly AiMode[] = ['off', 'shadow', 'on']
// a task without a stored mode runs in shadow, so a new task is watched before it acts
export const DEFAULT_AI_MODE: AiMode = 'shadow'

// what the feature did with a check, recorded on its row for the agreement figures
export type AiOutcome = 'agreed' | 'disagreed' | 'filled' | 'suggested'

// a check's answer; null text means the model gave none
export interface AiAnswer {
  id: string
  task: AiTask
  mode: AiMode
  text: string | null
  // true when the answer came from an earlier check of the same input
  cached: boolean
}
