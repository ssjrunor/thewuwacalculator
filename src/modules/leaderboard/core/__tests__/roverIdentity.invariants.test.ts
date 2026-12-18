/*
  Author: Runor Ewhro
  description: checks that a rover without a particular build uses its shared id in board links, teammates and faces,
               and that every id of the pair opens the same board.
*/

import { describe, expect, it } from 'vitest'
import { boardIdOf, sharedResonatorId } from '@/domain/leaderboard/identity'
import { boardFace, resFace, ROVER_PAIR_ART } from '../game'
import { boardOfPath, boardPath } from '../routes'
import { formOf, matesOf } from '../rows'

describe('rover identity', () => {
  it('resolves both forms to one shared id and leaves other resonators unchanged', () => {
    expect(['1406', '1408', 'rover-aero'].map(sharedResonatorId)).toEqual(['rover-aero', 'rover-aero', 'rover-aero'])
    expect(['1406', '1408', 'rover-aero'].map(boardIdOf)).toEqual(['1406', '1406', '1406'])
    expect([sharedResonatorId('1409'), boardIdOf('1409')]).toEqual(['1409', '1409'])
  })

  it('returns one board for the pair, addressed by name', () => {
    expect([boardPath('1406'), boardPath('1408'), boardPath('1409')]).toEqual(['/leaderboard/rover-aero', '/leaderboard/rover-aero', '/leaderboard/cartethyia'])
    expect(['rover-aero', 'cartethyia', '1406', '1408', '1409', 'profiles', ''].map(boardOfPath)).toEqual(['1406', '1409', null, null, null, null, null])
  })

  it('uses the shared id for a rover teammate and excludes the scored rover', () => {
    expect(matesOf(['1406', '1407', '1409'], '1409')).toEqual(['rover-aero', '1407'])
    expect(matesOf(['1406', '1407', '1409'], '1408')).toEqual(['1407', '1409'])
  })

  it('returns a build\'s own form, and the pair for a board', () => {
    expect(formOf({ resonatorId: '1406', formId: '1408' })).toBe('1408')
    expect(formOf({ resonatorId: '1406' })).toBe('rover-aero')
    expect([resFace('rover-aero'), boardFace('1406')]).toEqual([ROVER_PAIR_ART.profile, ROVER_PAIR_ART.profile])
  })
})
