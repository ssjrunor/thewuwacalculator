/*
  Author: Runor Ewhro
  description: the ai tasks: each one's model, prompt, prompt version and daily budget. changing a model or a prompt
               here changes its version, so earlier answers are not reused for the new one.
*/

import type { AiTask } from '../shared/ai.ts'

export interface AiTaskDef {
  model: string
  // changes with any change to the prompt or the settings below
  promptVer: string
  prompt: string
  thinking: boolean
  maxTokens: number
  // neurons a day before the task stops and its work goes to people; workers ai gives 10,000 a day free
  dailyNeurons: number
}

export const AI_TASK_DEFS: Record<AiTask, AiTaskDef> = {
  // qwen with thinking read 35 and 34 of 35 doubted names on reported cards (2026-12-29); without thinking 32, and llama
  // 4 scout 28, mistral small 21. a check costs about 42 neurons
  card_name: {
    model: '@cf/qwen/qwen3.8-27b',
    promptVer: 'card-name-1',
    prompt: 'This is the player-name line of a Wuthering Waves character card. After the label (玩家名稱： or Player ID: or '
      + 'プレイヤーネーム) comes the player name. Reply with only the name exactly as printed, keeping every character and '
      + 'punctuation mark, nothing else. Ignore the character art on the right.',
    thinking: true,
    maxTokens: 1500,
    dailyNeurons: 5000,
  },
}
