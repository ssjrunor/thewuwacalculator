/*
  Author: Runor Ewhro
  description: the workers ai provider: asks a vision model about one image through the AI binding and returns its
               text and the neurons it cost. the only code that knows the binding's request and answer shapes.
*/

import { toBase64 } from '../shared/codec.ts'

// the AI binding's one call this app uses; typed narrowly, because the installed workers types predate the models
export interface AiBinding {
  run(model: string, input: unknown): Promise<unknown>
}

export interface VisionAnswer {
  text: string | null
  neurons: number
}

interface ChatAnswer {
  choices?: Array<{ message?: { content?: string | null } }>
  response?: string | null
  usage?: { neurons?: number }
}

// one image and one prompt; `thinking` lets a model that reasons answer after it, which reads hard text better
export async function askVision(ai: AiBinding, model: string, image: { bytes: Uint8Array; type: string }, prompt: string,
  options: { thinking: boolean; maxTokens: number }): Promise<VisionAnswer> {
  const answer = await ai.run(model, {
    max_tokens: options.maxTokens,
    ...(options.thinking ? {} : { chat_template_kwargs: { enable_thinking: false } }),
    messages: [{ role: 'user', content: [
      { type: 'image_url', image_url: { url: `data:${image.type};base64,${toBase64(image.bytes)}` } },
      { type: 'text', text: prompt },
    ] }],
  }) as ChatAnswer
  const text = answer.choices?.[0]?.message?.content ?? answer.response ?? null
  return { text: text?.trim() || null, neurons: answer.usage?.neurons ?? 0 }
}
