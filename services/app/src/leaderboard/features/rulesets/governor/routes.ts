/*
  Author: Runor Ewhro
  description: the staff routes of the rollout governor, for staff with lb.rulesets.manage: the running rollout with its
               boards' budgets (lb watch), a rollout's plan and estimate (lb rollout plan), and pause, resume, background
               and abort.
*/

import { authorize } from '../../../../platform/auth/staff.ts'
import { HttpError, json, readJsonBody } from '../../../../platform/http/envelope.ts'
import type { Route, RouteContext } from '../../../../platform/http/router.ts'
import { governorOf } from '../../../shared/governor.ts'
import { finishedRuns } from '../../../db/rolloutRuns.ts'
import { planRollout } from '../rollouts.ts'
import type { GovernorAction } from './RolloutGovernor.ts'
import { estimateOf, windowFor } from './phases.ts'

const ACTIONS: readonly GovernorAction[] = ['pause', 'resume', 'background', 'abort']

function governor(context: RouteContext) {
  const stub = governorOf(context.env)
  if (!stub) throw new HttpError('not_ready', 'the rollout governor is not bound')
  return stub
}

// GET /admin/rollout: the governor's run, with each board's budget and last report
async function getRollout(context: RouteContext): Promise<Response> {
  await authorize(context, 'lb.rulesets.manage')
  return json(await governor(context).view())
}

// GET /admin/rulesets/:id/rollout/plan?force=1&keep=0: the builds a rollout would score, the boards it would carry,
// and its expected length from the mean rate of the last runs that went live
async function getPlan(context: RouteContext): Promise<Response> {
  await authorize(context, 'lb.rulesets.manage')
  const { env, params, url } = context
  const plan = await planRollout(env, params.id, { force: url.searchParams.get('force') === '1', keep: url.searchParams.get('keep') !== '0' })
  const runs = await finishedRuns(env.DB, 3)
  const rates = runs.map((row) => row.mean_rate ?? 0)
  const estimateMs = estimateOf(plan.toScore, rates)
  return json({ ...plan, rates: runs.map((row) => ({ rulesetId: row.ruleset_id, rate: row.mean_rate, builds: row.builds })), estimateMs,
    windowMs: windowFor(estimateMs) })
}

// POST /admin/rulesets/:id/rollout/control { action }: pause, resume, background or abort the running rollout
async function controlRollout(context: RouteContext): Promise<Response> {
  await authorize(context, 'lb.rulesets.manage')
  const body = await readJsonBody(context.request)
  const action = ACTIONS.find((name) => name === body.action)
  if (!action) throw new HttpError('bad_request', `action is ${ACTIONS.join(', ')}`)
  return json(await governor(context).control(context.params.id, action))
}

export const routes: Route[] = [
  ['GET', '/admin/rollout', getRollout],
  ['GET', '/admin/rulesets/:id/rollout/plan', getPlan],
  ['POST', '/admin/rulesets/:id/rollout/control', controlRollout],
]
