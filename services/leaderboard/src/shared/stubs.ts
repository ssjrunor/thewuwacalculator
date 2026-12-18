/*
  Author: Runor Ewhro
  description: Durable Object stubs for the api and scorer: one board per resonator, and one registry shard per hex
               digit of a card's link hash.
*/

import type { ObjectBindings } from '../env.ts'
import { CARD_SHARDS, cardShardOf, parseCardId } from './ids.ts'

// a resonator's board
export function boardOf(env: Pick<ObjectBindings, 'BOARDS'>, resonator: number | string) {
  return env.BOARDS.get(env.BOARDS.idFromName(String(Number(resonator))))
}

// the registry shard for a hex link hash
export function shardOfLink(env: Pick<ObjectBindings, 'CARD_REGISTRY'>, linkHash: string) {
  const shard = cardShardOf(linkHash)
  return { shard, stub: shardStub(env, shard) }
}

export function shardStub(env: Pick<ObjectBindings, 'CARD_REGISTRY'>, shard: number) {
  return env.CARD_REGISTRY.get(env.CARD_REGISTRY.idFromName(shard.toString(16)))
}

// a card's shard stub and number from its public id, or null for an invalid id
export function cardRef(env: Pick<ObjectBindings, 'CARD_REGISTRY'>, cardId: string) {
  const key = parseCardId(cardId)
  return key ? { ...key, stub: shardStub(env, key.shard) } : null
}

// a card by its public id with its shard's stub and number, or null when there is no such card
export async function findCard(env: Pick<ObjectBindings, 'CARD_REGISTRY'>, cardId: string) {
  const ref = cardRef(env, cardId)
  const card = ref ? await ref.stub.get(ref.shard, ref.no) : null
  return ref && card ? { ref, card } : null
}

export const ALL_SHARDS = Array.from({ length: CARD_SHARDS }, (_, shard) => shard)
