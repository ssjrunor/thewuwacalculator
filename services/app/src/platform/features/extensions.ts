/*
  Author: Runor Ewhro
  description: the extension points for features running on the app. the platform stores accounts, people, moderation,
               discord and status, and calls the features registered here for uid change updates, the discord role
               metric, readiness checks, inbox builds, document checks, the rows deleted with an account and the
               account's unread counts. a feature registers once from its own entry (leaderboard/features/register.ts
               registerLeaderboard, called by the api worker entry); an unregistered point does nothing, so
               unfilledExtensions lists the empty points and a test checks that the entry fills them all.
*/

import type { ApiEnv } from '../../env.ts'
import type { MetadataRecord } from '../clients/discord.ts'
import { refSqlSet } from '../db/people.ts'

// a uid's settings or standing changed (hidden, anonymous, banned, unbanned): each feature updates what shows it
type UidChange = (env: ApiEnv, uid: string) => Promise<void>
const uidChanges: UidChange[] = []
export const onUidChange = (change: UidChange) => { uidChanges.push(change) }
export async function uidChanged(env: ApiEnv, uid: string): Promise<void> {
  for (const change of uidChanges) await change(env, uid)
}

// the discord linked role: one integer per account a role requirement matches, its metadata, and the word the app
// shows for each value after a connect (0 is 'none')
interface RoleMetric {
  metadata: MetadataRecord[]
  valuesOf: (env: Pick<ApiEnv, 'DB' | 'BOARDS'>, accountIds: string[]) => Promise<Map<string, number>>
  wordOf: (value: number) => string | null
}
const noRoleMetric: RoleMetric = { metadata: [], valuesOf: async () => new Map(), wordOf: () => null }
let roleMetric = noRoleMetric
export const setRoleMetric = (metric: RoleMetric) => { roleMetric = metric }
export const roleMetricOf = () => roleMetric

// a feature's readiness checks, each run under `passes` (a timeout and a logged failure)
export type Passes = (name: string, check: () => Promise<boolean>) => Promise<boolean>
type ReadyChecks = (env: ApiEnv, passes: Passes) => Promise<Record<string, boolean>>
const readyChecks: ReadyChecks[] = []
export const addReadyChecks = (checks: ReadyChecks) => { readyChecks.push(checks) }
export const featureReadyChecks = () => readyChecks

// the resonator form on each build an inbox item names
type BuildForms = (env: Pick<ApiEnv, 'BOARDS'>, ids: string[]) => Promise<(id: string) => string | null>
const noBuildForms: BuildForms = async () => () => null
let buildForms = noBuildForms
export const setBuildForms = (forms: BuildForms) => { buildForms = forms }
export const formsOfBuilds: BuildForms = (env, ids) => buildForms(env, ids)

// a check a feature runs on a document of a kind before it is stored; it throws an HttpError to refuse it
type DocumentCheck = (env: ApiEnv, accountId: string, doc: Record<string, unknown>) => Promise<void>
const documentChecks = new Map<string, DocumentCheck[]>()
export const addDocumentCheck = (kind: string, check: DocumentCheck) => {
  documentChecks.set(kind, [...documentChecks.get(kind) ?? [], check])
}
export async function checkDocument(env: ApiEnv, kind: string, accountId: string, doc: Record<string, unknown>): Promise<void> {
  for (const check of documentChecks.get(kind) ?? []) await check(env, accountId, doc)
}

// a record a sanction may cite (a report); a feature's lookup throws not_found for an id that names nothing
type CitedCheck = (db: D1Database, id: string) => Promise<void>
let citedCheck: CitedCheck | null = null
export const setCitedCheck = (check: CitedCheck) => { citedCheck = check }
export const checkCited = async (db: D1Database, id: string) => { await citedCheck?.(db, id) }

// the statements that delete a feature's rows of an account, batched with the account's deletion
type AccountRows = (db: D1Database, accountId: string) => D1PreparedStatement[]
const accountRows: AccountRows[] = []
export const onAccountDeletion = (rows: AccountRows) => { accountRows.push(rows) }
export const featureAccountRows = (db: D1Database, accountId: string) => accountRows.flatMap((rows) => rows(db, accountId))

// an account's unread counts beyond its inbox (the leaderboard's follow feed)
type Unread = (db: D1Database, account: { id: string; createdAt: number; feedSeenAt: number | null }) => Promise<number>
const unreads = new Map<string, Unread>()
export const addUnread = (name: string, count: Unread) => { unreads.set(name, count) }
export async function featureUnread(db: D1Database, account: Parameters<Unread>[1]): Promise<Record<string, number>> {
  const counts = await Promise.all([...unreads].map(async ([name, count]) => [name, await count(db, account)] as const))
  return Object.fromEntries(counts)
}

// the extension points no feature has filled, by name; the api worker fills every one (tests/extensions.test.ts)
export function unfilledExtensions(): string[] {
  const filled: Record<string, boolean> = {
    uidChange: uidChanges.length > 0,
    roleMetric: roleMetric !== noRoleMetric,
    readyChecks: readyChecks.length > 0,
    buildForms: buildForms !== noBuildForms,
    documentChecks: documentChecks.size > 0,
    citedCheck: citedCheck !== null,
    accountDeletion: accountRows.length > 0,
    unread: unreads.size > 0,
    refSql: refSqlSet(),
  }
  return Object.keys(filled).filter((name) => !filled[name])
}
