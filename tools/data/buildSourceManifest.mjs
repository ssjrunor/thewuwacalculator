/*
  Author: Runor Ewhro
  description: lists every game data source and feature id, for checks that need no full registry.
*/

export function sourceManifest(packages, sets) {
  const sources = [
    ...packages.map((entry) => entry.source),
    ...sets.map((entry) => ({ type: 'echoSet', id: String(entry.id) })),
  ].sort((left, right) => `${left.type}:${left.id}`.localeCompare(`${right.type}:${right.id}`))
  const featureIds = [...new Set([...packages, ...sets].flatMap((entry) =>
    (entry.features ?? []).map((feature) => feature.id)))].sort()
  return { sources, featureIds }
}
