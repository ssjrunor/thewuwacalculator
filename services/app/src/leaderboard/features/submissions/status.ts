/*
  Author: Runor Ewhro
  description: a submission's status for the app: refused (with the reason), pending, reading, or its build and scoring
               progress. a card whose build was deleted shows as refused until it is sent again.
*/

import type { SubmissionStatusResponse } from '@lb/contract/api'
import type { ApiEnv } from '../../../env.ts'
import type { ErrorCode } from '../../../platform/http/envelope.ts'
import type { SubmissionRecord } from '../../submissions/registry.ts'
import { parseBuildId } from '../../../platform/shared/ids.ts'
import { boardOf } from '../../shared/stubs.ts'

// the current board row of the build a read submission created
async function placedBuild(env: Pick<ApiEnv, 'BOARDS'>, submission: SubmissionRecord) {
  const key = submission.build ? parseBuildId(submission.build) : null
  if (!key) return null
  const [row] = await boardOf(env, key.resonator).standings(key.resonator, [key.local])
  return row ? { id: submission.build!, row } : null
}

// whether the build created from a submission was deleted
export const buildDeleted = async (env: Pick<ApiEnv, 'BOARDS'>, submission: SubmissionRecord): Promise<boolean> =>
  (await placedBuild(env, submission))?.row.state === 'deleted'

export async function submissionStatus(env: Pick<ApiEnv, 'BOARDS'>, submission: SubmissionRecord): Promise<SubmissionStatusResponse> {
  if (submission.status === 'blocked') return { cardId: submission.id, status: 'rejected', rejectReason: 'blocked' }
  if (submission.status === 'rejected') {
    return { cardId: submission.id, status: 'rejected', rejectReason: (submission.reject_reason ?? 'unreadable') as ErrorCode }
  }
  if (submission.status === 'pending') return { cardId: submission.id, status: 'pending' }
  const build = await placedBuild(env, submission)
  if (!build) return { cardId: submission.id, status: 'reading' }
  if (build.row.state === 'deleted') return { cardId: submission.id, status: 'rejected', rejectReason: 'deleted' }
  const read = { buildId: build.id, resonatorId: build.row.formId, verified: build.row.verified }
  if (build.row.state !== 'active') return { cardId: submission.id, status: 'scored', ...read, active: false }
  // every stored build is scored as itself, and a verified one is ranked when its score is in
  const status = build.row.scoring ? 'scoring' : build.row.cellKey != null ? 'scored' : 'insufficient_data'
  return { cardId: submission.id, status, ...read, active: true }
}
