/*
  Author: Runor Ewhro
  description: resolves Tune level scaling and the enemy Off-Tune multiplier for Tune damage and Hack.
*/

const TUNERPTRLVLS = [
  0,
  0.79767224179,
  0.84771124357,
  0.89715387464,
  0.8983761775,
  0.89285714286,
  0.94794966643,
  0.9957360175,
  1.04963860536,
  1.10295108464,
  1.14912313071,
  1.25357268214,
  1.30495202357,
  1.38163169536,
  1.43183394786,
  1.48154123321,
  1.55617326286,
  1.63638444893,
  1.68438427,
  1.78821528607,
  2.1212000425,
  2.53133513,
  2.67879716143,
  2.83713818107,
  2.96352732821,
  3.34365337036,
  3.49678223571,
  3.98517048214,
  4.54089106429,
  4.84743316071,
  5.33506671786,
  5.84203146786,
  6.30348665714,
  6.79026096071,
  7.29623493571,
  7.80960111429,
  8.31875718929,
  8.82954376071,
  9.36487490357,
  9.94829136786,
  10.52513335,
  10.65161013571,
  11.44401922857,
  12.175324675,
  13.01167365714,
  14.00687136071,
  15.37812305357,
  16.79421768571,
  18.36341973214,
  20.03004336429,
  21.79315476071,
  23.65184484286,
  25.71236329286,
  27.81259283929,
  30.05865633929,
  32.44920402143,
  35.03576501786,
  37.71119407143,
  40.57975992857,
  43.58740710714,
  46.78511185714,
  50.11923246429,
  53.64047842857,
  57.34727314286,
  61.28958217857,
  65.36273857143,
  69.71931964286,
  74.25489928571,
  79.01897442857,
  83.95900975,
  89.2254345,
  94.66433603571,
  100.37505189286,
  106.35550775,
  112.60367685714,
  119.11757885714,
  125.89527835714,
  133.03405192857,
  140.38289003571,
  148.088338,
  156.09865396429,
  164.46077660714,
  173.17225185714,
  182.18188914286,
  191.53638482143,
  201.28197392857,
  211.41603064286,
  221.93598514286,
  232.79115539286,
  244.12358060714,
  255.83427675,
] as const

// round the resonator level and clamp it to the table’s range of 1 to 90
export function getTuneLevel(level: number): number {
  const numeric = Number(level)
  const clamped = Math.max(1, Math.min(90, Number.isFinite(numeric) ? Math.round(numeric) : 1))
  return TUNERPTRLVLS[clamped] ?? TUNERPTRLVLS[1]
}

// use the neutral factor for hits such as Lucielle’s S1 that ignore the target’s Off-Tune Level
export function tuneDamageFactor(enemyClass: number, ignoresOffTune = false): number {
  return ignoresOffTune ? 1 : getEnemyMaxOffTune(enemyClass)
}

export function getEnemyMaxOffTune(enemyClass: number): number {
  const classMultiplier = enemyClass === 3 || enemyClass === 4 ? 14 : enemyClass === 2 ? 3 : 1
  // multiply in tenths to retain the gauge’s single decimal place
  return (classMultiplier * 28) / 10
}
