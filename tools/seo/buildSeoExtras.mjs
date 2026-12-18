/*
  Author: Runor Ewhro
  description: lists the leaderboard boards and docs topics with their search titles, for the app's page heads, the
               preview pictures and the static pages (src/shared/lib/seoExtras.generated.json, not in git).
*/

import { readFile, writeFile } from 'node:fs/promises'
import { docTopics } from '../../src/data/content/docsContent.ts'
import { docTopicSeo } from './pageContent.mjs'

const catalogFile = new URL('../../public/data/live/resonators/catalog.json', import.meta.url)
const extrasFile = new URL('../../src/shared/lib/seoExtras.generated.json', import.meta.url)

// boards: one per resonator, the rovers of one element sharing the lower id and a shared slug

const ROVER = /^Rover:\s*/

const slugify = (value) => value.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')

function boardName(name) {
  if (ROVER.test(name)) return `${name.replace(ROVER, '')} Rover`
  return name.replace(/:\s*/g, ' ')
}

function collectBoards(catalog) {
  const boards = {}
  const sorted = [...catalog].sort((a, b) => a.id.localeCompare(b.id))
  for (const resonator of sorted) {
    const isRover = ROVER.test(resonator.name)
    const slug = isRover ? `rover-${resonator.attribute}` : slugify(resonator.name)
    if (Object.values(boards).some((board) => board.slug === slug)) continue
    boards[resonator.id] = {
      id: resonator.id,
      slug,
      name: boardName(resonator.name),
      attribute: resonator.attribute,
      rarity: resonator.rarity,
    }
  }
  return boards
}

export async function buildSeoExtras() {
  const extras = {
    boards: collectBoards(JSON.parse(await readFile(catalogFile, 'utf8'))),
    docTopics: docTopics.map((topic) => ({
      id: topic.id,
      title: docTopicSeo[topic.id]?.title ?? topic.title,
      description: docTopicSeo[topic.id]?.description ?? topic.abstract,
    })),
  }
  const json = `${JSON.stringify(extras, null, 2)}\n`
  if (json !== await readFile(extrasFile, 'utf8').catch(() => null)) await writeFile(extrasFile, json)
  return extras
}
