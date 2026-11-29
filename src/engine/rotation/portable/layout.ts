/*
  Author: Runor Ewhro
  description: defines the stable candidate-input layout shared by portable
               rotation compilation and both execution backends.
*/
import { ECHOES_PER_SET, ECHO_STAT_STRIDE, SET_SLOT_COUNT } from '@/engine/search/layout/constants'

const setCounts = ECHOES_PER_SET * ECHO_STAT_STRIDE
const echoIds = setCounts + SET_SLOT_COUNT
const echoSets = echoIds + ECHOES_PER_SET
const mainId = echoSets + ECHOES_PER_SET
const presence = mainId + 2
const totals = presence + ECHOES_PER_SET
const selfMainEchoEffects = totals + ECHO_STAT_STRIDE

export const TEAM_INPUT = {
  echoStats: 0, setCounts, echoIds, echoSets, mainId, mainPosition: mainId + 1,
  presence, totals, selfMainEchoEffects, count: selfMainEchoEffects + 1,
} as const
export { ECHO_STAT_KEYS } from '@/engine/search/layout/echoLayout'
