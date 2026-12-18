/*
  Author: Runor Ewhro
  description: small marks shared by every leaderboard list: a build's rank, the server code, the sequence chip and
               the score's grade letter.
*/

import type { CSSProperties } from 'react'
import { getBuildEvaluationGrade, getBuildEvaluationTone } from '@/domain/evaluation/buildPresentation'
import { regionCode, SEQ_HUE, SERVER_INK } from '../game'
import { unrankedWord, wouldBe, type Row } from '../rows'
import { compact, grp, share } from '../text'

// a build's rank; `of` adds the board size for lists across boards. an unranked build shows the reason, with the rank
// it would have if verified
export function Standing({ x, of }: { x: Pick<Row, 'rank' | 'total' | 'scoring' | 'verified' | 'wouldRank'>; of?: boolean }) {
  const why = unrankedWord(x)
  if (x.rank == null && x.wouldRank != null) {
    return <span className="rk ix wld" title={`would be ${wouldBe(x)} once verified`}>{grp(x.wouldRank)}<em>{why}</em></span>
  }
  if (x.rank == null) return <span className="rk ix unr">{why}</span>
  return (
    <span className={`rk ix${x.rank <= 3 ? ' top' : ''}`} title={x.total ? `Top ${share(x.rank, x.total)}%: #${grp(x.rank)} of ${grp(x.total)}` : `#${grp(x.rank)}`}>
      {grp(x.rank)}{of && x.total ? <em>of {compact(x.total)}</em> : null}
    </span>
  )
}

export function Region({ region }: { region: string | null }) {
  const code = regionCode(region)
  return code && region ? <span className="k-rg" style={{ '--rc': SERVER_INK[region] } as CSSProperties}>{code}</span> : null
}

export function Seq({ n, cls = '' }: { n: number; cls?: string }) {
  const hue = SEQ_HUE[n] ?? null
  return <span className={`k-sq${hue == null ? ' std' : ''}${cls ? ` ${cls}` : ''}`} style={hue == null ? undefined : { '--sqh': hue } as CSSProperties}>S{n}</span>
}

export function Grade({ score }: { score: number }) {
  const grade = getBuildEvaluationGrade(score)
  return grade ? <span className="k-g" style={{ '--gc': getBuildEvaluationTone(score).color } as CSSProperties}>{grade}</span> : null
}
