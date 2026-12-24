#!/usr/bin/env node
/*
  Author: Runor Ewhro
  description: moderation and health commands for a terminal, over the deployed api's /admin routes (lib/admin.mjs: an
               access service token and LB_API_ORIGIN).
*/

// usage: node services/app/tools/admin.mjs <command> [args] [--api ORIGIN] [--json]
// health [--hours N]: pipeline numbers for the last N hours (default 24)
// submit <link or card name> [--wait]: submit a card without turnstile; --wait waits until its read ends
// reports: open reports, oldest first
// resolve <reportId> [--hide] [--block] [--note TEXT]
// dismiss <reportId> [--note TEXT]
// hide <buildId>: take a build off every board
// restore <buildId>: show a hidden build again
// block <cardId>: refuse the card's link permanently (its build is hidden separately)

import { parseArgs } from 'node:util'
import { adminClient, apiOrigin, readSubmissions } from './lib/admin.mjs'

const { values, positionals } = parseArgs({ allowPositionals: true, options: {
  api: { type: 'string' }, json: { type: 'boolean' }, hours: { type: 'string' }, hide: { type: 'boolean' },
  block: { type: 'boolean' }, wait: { type: 'boolean' }, note: { type: 'string' }, help: { type: 'boolean' },
} })

const USAGE = `Usage: admin.mjs <command> [args] [--api ORIGIN] [--json]
  health [--hours N]
  submit <link or card name> [--wait]
  reports
  resolve <reportId> [--hide] [--block] [--note TEXT]
  dismiss <reportId> [--note TEXT]
  hide <buildId>
  restore <buildId>
  block <cardId>
`

const [command, subject] = positionals
const needsSubject = ['submit', 'resolve', 'dismiss', 'hide', 'restore', 'block']
if (values.help || !command || (needsSubject.includes(command) && !subject)) {
  process.stdout.write(USAGE)
  process.exit(values.help ? 0 : 1)
}

const client = adminClient({ origin: apiOrigin({ api: values.api, remote: true }), remote: true })
const { admin } = client
const print = (value) => console.log(JSON.stringify(value, null, 2))

function printHealth(report) {
  const counts = (record) => Object.entries(record ?? {}).map(([key, n]) => `${key} ${n}`).join(', ') || 'none'
  const when = (at) => new Date(at).toISOString().replace('T', ' ').slice(0, 16)
  console.log(`last ${report.windowHours}h`)
  console.log(`  cards     stuck pending ${report.cards.stuckPending}; refused ${counts(report.cards.refused)}`)
  for (const card of report.cards.recentRefused ?? []) {
    console.log(`    ${when(card.at)}  ${card.id}  ${card.reason}${card.uid ? `  uid ${card.uid}` : ''}` +
      `${card.evidence ? `  ${card.evidence}` : ''}${card.imageKept ? '' : '  (image erased)'}`)
  }
  console.log(`  dead      ${counts(report.deadLetters)}`)
  const { jobs } = report.scoring
  console.log(`  scoring   ${report.scoring.rulesetId ?? 'no live ruleset'}` +
    (jobs ? `: ${jobs.scored} scored, ${jobs.failed} failed, ${jobs.scoring} scoring` : '') + `; error rows ${report.scoring.errorRows}`)
  console.log(`  reports   ${report.reports.open} open`)
  console.log(`  sessions  ${report.sessions.live} live`)
  const alarms = [
    report.cards.stuckPending && 'cards stuck pending',
    report.cards.refused?.read_failed && 'reads failing',
    Object.keys(report.deadLetters).length && 'dead letters',
  ].filter(Boolean)
  console.log(alarms.length ? `  look at: ${alarms.join(', ')}` : '  all quiet')
  return alarms.length
}

function printReports({ reports }) {
  if (!reports.length) return console.log('no open reports')
  for (const report of reports) {
    console.log(`${report.id}  ${new Date(report.createdAt).toISOString()}  ${report.reason}  build ${report.buildId}` +
      (report.assignedTo ? `  taken by ${report.assignedTo}` : '') +
      (report.details ? `\n    ${report.details}` : ''))
  }
}

switch (command) {
  case 'health': {
    const report = await admin('GET', `/health${values.hours ? `?hours=${Number(values.hours)}` : ''}`)
    if (values.json) print(report)
    // exits 3 when something needs attention, so a scheduled check can alert on it
    else if (printHealth(report)) process.exitCode = 3
    break
  }
  case 'submit':
    await readSubmissions(client, [subject], { wait: values.wait === true, out: console.log })
    break
  case 'reports': {
    const reports = await admin('GET', '/reports')
    if (values.json) print(reports)
    else printReports(reports)
    break
  }
  case 'resolve':
  case 'dismiss':
    print(await admin('POST', `/reports/${subject}`, {
      status: command === 'resolve' ? 'resolved' : 'dismissed', resolution: values.note ?? null,
      hideBuild: values.hide === true, blockCard: values.block === true,
    }))
    break
  case 'hide': print(await admin('POST', `/builds/${subject}/hide`, {})); break
  case 'restore': print(await admin('POST', `/builds/${subject}/restore`, {})); break
  case 'block': print(await admin('POST', `/cards/${subject}/block`, {})); break
  default:
    process.stdout.write(USAGE)
    process.exitCode = 1
}
