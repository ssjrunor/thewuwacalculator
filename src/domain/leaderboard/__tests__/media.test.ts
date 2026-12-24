/*
  Author: Runor Ewhro
  description: checks the image dimensions accepted by the card reader.
*/

import { expect, it } from 'vitest'
import { CARD_IMAGE } from '@/domain/app/media'
import { CARD_HEIGHT, CARD_WIDTH, MAX_ASPECT_SKEW, MIN_CARD_WIDTH } from '@/engine/echoParser/cardRegions'

it('matches the shape the card reader accepts', () => {
  expect(CARD_IMAGE).toMatchObject({ aspect: CARD_WIDTH / CARD_HEIGHT, skew: MAX_ASPECT_SKEW, minWidth: MIN_CARD_WIDTH })
})
