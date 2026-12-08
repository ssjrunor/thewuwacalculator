/*
  Author: Runor Ewhro
  description: a rover that is no particular build goes by its shared id: board
               links, teammates and faces name neither gender, and every id of
               the pair opens the one board.
*/

import { describe, expect, it } from 'vitest'
import { boardIdOf, sharedResonatorId } from '@/domain/leaderboard/identity'
import { boardFace, resFace, ROVER_PAIR_ART } from '../format'
import { boardOfPath, boardPath, formOf, matesOf } from '../listed'

describe('rover identity', () => {
  it('names both forms with one shared id and leaves other resonators alone', () => {
    expect(['1406', '1408', 'rover-aero'].map(sharedResonatorId)).toEqual(['rover-aero', 'rover-aero', 'rover-aero'])
    expect(['1406', '1408', 'rover-aero'].map(boardIdOf)).toEqual(['1406', '1406', '1406'])
    expect([sharedResonatorId('1409'), boardIdOf('1409')]).toEqual(['1409', '1409'])
  })

  it('gives the pair one board, addressed by name', () => {
    expect([boardPath('1406'), boardPath('1408'), boardPath('1409')]).toEqual(['/leaderboard/rover-aero', '/leaderboard/rover-aero', '/leaderboard/cartethyia'])
    expect(['rover-aero', 'cartethyia', '1406', '1408', '1409', 'profiles', ''].map(boardOfPath)).toEqual(['1406', '1409', null, null, null, null, null])
  })

  it('seats a rover teammate by the shared id and drops the scored rover', () => {
    expect(matesOf(['1406', '1407', '1409'], '1409')).toEqual(['rover-aero', '1407'])
    expect(matesOf(['1406', '1407', '1409'], '1408')).toEqual(['1407', '1409'])
  })

  it('shows a build in its own form and a board as the pair', () => {
    expect(formOf({ resonatorId: '1406', formId: '1408' })).toBe('1408')
    expect(formOf({ resonatorId: '1406' })).toBe('rover-aero')
    expect([resFace('rover-aero'), boardFace('1406')]).toEqual([ROVER_PAIR_ART.profile, ROVER_PAIR_ART.profile])
  })
})
