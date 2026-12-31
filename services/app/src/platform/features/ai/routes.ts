/*
  Author: Runor Ewhro
  description: the staff view of the ai checks (platform/ai): each task's mode, model and today's figures, and setting
               a task's mode. a task starts in shadow, and turning it on lets its feature act on its answers.
*/

import type { StaffAiResponse } from '@app/contract/api'
import { HttpError, json, readJsonBody } from '../../http/envelope.ts'
import { authorize, staffAudit as audit } from '../../auth/staff.ts'
import type { Route, RouteContext } from '../../http/router.ts'
import { aiMode, aiSummary, setAiModeStatement } from '../../db/aiChecks.ts'
import { AI_MODES, AI_TASKS, type AiMode, type AiTask } from '../../shared/ai.ts'
import { AI_TASK_DEFS } from '../../ai/tasks.ts'
import { DAY_MS } from '../../shared/time.ts'

// GET /admin/ai
async function listAiTasks(context: RouteContext): Promise<Response> {
  await authorize(context, 'health.read')
  const db = context.env.DB
  const since = context.now - (context.now % DAY_MS)
  const tasks = await Promise.all(AI_TASKS.map(async (task) => {
    const def = AI_TASK_DEFS[task]
    return { task, mode: await aiMode(db, task), model: def.model, promptVer: def.promptVer, dailyNeurons: def.dailyNeurons,
      ...await aiSummary(db, task, since) }
  }))
  return json({ tasks } satisfies StaffAiResponse)
}

// POST /admin/ai/:task { mode }
async function setAiTaskMode(context: RouteContext): Promise<Response> {
  const who = await authorize(context, 'service.manage')
  const task = AI_TASKS.find((name) => name === context.params.task) as AiTask | undefined
  if (!task) throw new HttpError('not_found', 'no such ai check')
  const body = await readJsonBody(context.request)
  const mode = AI_MODES.find((name) => name === body.mode) as AiMode | undefined
  if (!mode) throw new HttpError('bad_request', `mode is one of ${AI_MODES.join(', ')}`)
  const db = context.env.DB
  await db.batch([setAiModeStatement(db, task, mode, context.now),
    audit(context, who, { action: 'ai.mode', subjectKind: 'ai_task', subjectId: task, data: { mode } })])
  return json({ ok: true, task, mode })
}

export const routes: Route[] = [
  ['GET', '/admin/ai', listAiTasks],
  ['POST', '/admin/ai/:task', setAiTaskMode],
]
