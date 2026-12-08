/*
  Author: Runor Ewhro
  description: the accepted shape of an uploaded card image is the one the card
               reader reads.
*/

import { expect, it } from 'vitest'
import { CARD_IMAGE } from '@/domain/leaderboard/media'
import { CARD_HEIGHT, CARD_WIDTH, MAX_ASPECT_SKEW, MIN_CARD_WIDTH } from '@/engine/echoParser/cardRegions'

it('matches the shape the card reader accepts', () => {
  expect(CARD_IMAGE).toMatchObject({ aspect: CARD_WIDTH / CARD_HEIGHT, skew: MAX_ASPECT_SKEW, minWidth: MIN_CARD_WIDTH })
})
