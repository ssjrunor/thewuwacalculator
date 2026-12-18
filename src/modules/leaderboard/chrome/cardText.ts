/*
  Author: Runor Ewhro
  description: checks whether pasted text is a card, which opens the submit sheet from anywhere in the app.
*/

// a kuro card address, the same in discord's media proxy, or a card's 40-character file name
const CARD_TEXT = /kurogames-global\.com\/back\/|^\s*<?https:\/\/images-ext-\d+\.discordapp\.net\/.*kurogames|^\s*[0-9a-f]{40}(?:\s*\(\d{1,3}\))?(?:\.(?:jpe?g|png|webp))?\s*$/i
export const looksLikeCard = (text: string) => text.length <= 2048 && CARD_TEXT.test(text)
