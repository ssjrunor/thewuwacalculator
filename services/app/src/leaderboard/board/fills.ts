/*
  Author: Runor Ewhro
  description: fills lean cells with breakdowns from the scorer's POST /fill, for a requested build page or in the
               alarm for shown board pages. concurrent requests for a cell share one fill, and patches to one R2
               object run in sequence.
*/

import type { ApiEnv } from '../../env.ts'
import { formatBuildId } from '../../platform/shared/ids.ts'
import type { CellResult, } from '../shared/board.ts'
import type { GroupMessage } from '../shared/messages.ts'
import type { CellDetail, DetailObject } from '../shared/detail.ts'
import { gunzipJson, gzipJson, toBase64 } from '../../platform/shared/codec.ts'
import { detailKey } from '../shared/r2.ts'
import type { BoardStore } from './store.ts'

// a lean cell to fill: build, cell, and ruleset by its number here
interface FillItem { rs: number; local: number; cell: number }
// the most lean cells per alarm, and how long a fill may take before its cells can be requested again
const FILL_SLICE = 200
const FILL_TIMEOUT_MS = 60_000

const keyOf = (item: FillItem) => `${item.rs}:${item.local}:${item.cell}`

export class Fills {
  // lean cells requested by page reads for the alarm to fill (in memory only; a later page read requests them again)
  private readonly fillWanted = new Map<string, FillItem>()
  // fills in progress by cell, awaited by repeated requests
  private readonly filling = new Map<string, Promise<CellDetail | null>>()
  // per R2 detail object, a promise chain that serializes patches, so concurrent fills do not overwrite each other
  private readonly objectTurns = new Map<string, Promise<unknown>>()

  constructor(private readonly env: Pick<ApiEnv, 'LB_DATA' | 'SCORER'>) {}

  // whether cells are waiting for the alarm
  get waiting(): boolean {
    return this.fillWanted.size > 0
  }

  // requests a fill of a cell unless one is under way
  want(item: FillItem): void {
    const key = keyOf(item)
    if (!this.filling.has(key)) this.fillWanted.set(key, item)
  }

  // run the requested fills, a slice per alarm
  async wantedSlice(store: BoardStore): Promise<void> {
    if (!this.fillWanted.size) return
    const items = [...this.fillWanted.values()].slice(0, FILL_SLICE)
    for (const item of items) this.fillWanted.delete(`${item.rs}:${item.local}:${item.cell}`)
    await this.fill(store, items)
  }
  // rescores lean cells with breakdowns (the scorer's POST /fill), one request per cell, and records each detail in its
  // staged body or the build's R2 object; returns each item's detail, or nothing for cells that are not lean or
  // failed
  async fill(store: BoardStore, items: FillItem[]): Promise<Map<string, CellDetail | null>> {
    const out = new Map<string, CellDetail | null>()
    const waits: Array<Promise<void>> = []
    const fresh = new Map<number, FillItem[]>()
    for (const item of items) {
      const key = `${item.rs}:${item.local}:${item.cell}`
      const under = this.filling.get(key)
      if (under) waits.push(under.then((detail) => { out.set(key, detail) }))
      else (fresh.get(item.rs) ?? fresh.set(item.rs, []).get(item.rs)!).push(item)
    }
    for (const [rs, list] of fresh) {
      const info = store.ruleset(rs)
      if (!info) continue
      const lean = store.scoring.leanCells(rs, list)
      const byCell = new Map<number, typeof lean>()
      for (const entry of lean) (byCell.get(entry.cell) ?? byCell.set(entry.cell, []).get(entry.cell)!).push(entry)
      for (const [cell, builds] of byCell) {
        const message: GroupMessage = { k: 'g', res: store.resonator, rs, rid: info.id, cell, key: info.cells.get(cell)!.key, lane: 'bulk',
          builds: builds.map((entry) => ({ local: entry.local, gen: entry.gen, snap: toBase64(entry.snap) })) }
        const request = this.fillGroup(store, message)
        for (const entry of builds) {
          const key = `${rs}:${entry.local}:${cell}`
          const one = request.then((details) => details.get(entry.local) ?? null, () => null)
          this.filling.set(key, one)
          waits.push(one.then((detail) => { out.set(key, detail) }).finally(() => { this.filling.delete(key) }))
        }
      }
    }
    await Promise.all(waits)
    return out
  }
  // fill one group through the scorer and record each build's detail; returns the details by build
  private async fillGroup(store: BoardStore, message: GroupMessage): Promise<Map<number, CellDetail>> {
    const response = await this.env.SCORER!.fetch('https://scorer/fill', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify(message), signal: AbortSignal.timeout(FILL_TIMEOUT_MS) })
    if (!response.ok) throw new Error(`fill: ${response.status} ${await response.text()}`)
    const results = await response.json() as CellResult[]
    const details = new Map<number, CellDetail>()
    await Promise.all(results.map(async (result) => {
      if (result.status !== 'ok' || result.detail == null) return
      const detail = JSON.parse(result.detail) as CellDetail
      if (detail.lean || !detail.contribution) return
      if (await this.recordFill(store, result, detail)) details.set(result.local, detail)
    }))
    return details
  }
  // write a fill's detail beside its cell's stored detail: into the staged body, or into the build's R2 object, patched
  // one at a time
  private async recordFill(store: BoardStore, result: CellResult, detail: CellDetail): Promise<boolean> {
    const target = store.scoring.fillTarget(result.rs, result.local, result.gen, result.cell)
    if (target === 'staged') return store.scoring.filled(result.rs, result.local, result.gen, result.cell, result.detail!, result.dpr)
    if (target !== 'object') return false
    const objectId = store.details.detailIdOf(result.rs, result.local)
    const info = store.ruleset(result.rs)
    if (!objectId || !info) return false
    const buildId = formatBuildId({ resonator: store.resonator, local: result.local })
    const objectKey = detailKey(objectId, store.resonator, buildId)
    const turn = (this.objectTurns.get(objectKey) ?? Promise.resolve()).catch(() => undefined).then(async () => {
      const found = await this.env.LB_DATA.get(objectKey)
      if (!found) return false
      const object = await gunzipJson<DetailObject>(await found.arrayBuffer())
      object.cells[info.cells.get(result.cell)!.key] = detail
      await this.env.LB_DATA.put(objectKey, await gzipJson(object), { httpMetadata: { contentType: 'application/json', contentEncoding: 'gzip' } })
      return store.scoring.filled(result.rs, result.local, result.gen, result.cell, undefined, result.dpr)
    })
    this.objectTurns.set(objectKey, turn)
    try { return await turn } finally { if (this.objectTurns.get(objectKey) === turn) this.objectTurns.delete(objectKey) }
  }
}
