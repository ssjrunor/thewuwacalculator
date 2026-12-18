/*
  Author: Runor Ewhro
  description: the engine exports for the leaderboard service (@lb/scoring) and the node tools (tools/lib/engine.mjs):
               opening a ruleset, scoring builds in its scenarios, and comparing them in a rollout.
*/

// a published ruleset and the session that scores on it
export { LEADERBOARD_ENGINE_VER, ROTATION_GEN_VER } from './version'
export { canonicalJson } from '@/domain/leaderboard/canonical'
export { anchorsPath, openRuleset, readRulesetUnits, RulesetError, scenarioFiles, scenariosWithoutAnchors, sessionFiles } from './ruleset'
export type { OpenedRuleset, RulesetFiles } from './ruleset'
export { openScoringSession, ScoringDataConflict } from './scoringSession'
export type { ScoringSession } from './scoringSession'

// the inputs a ruleset is assembled from
export { scenarioDefs } from './scenarioDefs'
export type { ScenariosFile } from './scenarioDefs'
export { indexTeammateBuilds, teamSlotKey, teammateEchoes } from './teammateBuilds'
export type { ResolvedTeammate, TeammateBuildsFile } from './teammateBuilds'
export { assertActionPlan } from '@/domain/rotationActions/actionPlan'
export { resonatorForms } from '@/domain/rotationActions/identities'
export type { ActionPlan } from '@/domain/rotationActions/types'
export { hasScoringData } from './coverage'

// card + scenario -> scenario input -> CombatScenario
export { buildScenarioInput, convertCritRate } from './scenarioInput'
export type { ScenarioInputDeps } from './scenarioInput'
export { catalogDeps, scenarioInputDeps } from './scenarioInputDeps'
export { createScenario } from './scenario'
export { cardBuildStats, cardScenarioInput } from './cardScenario'
export { countEchoSets } from '@/domain/gameData/echoSetCounts'

// scoring: programs, the offline-anchor executor and the score
export { scenarioProgramSha, scoreScenario, scoreScenarioGroup } from './scoreScenario'
export type { ProgramMemo } from './programSource'
export { programShelf } from './rotationStore'
export type { ProgramShelf, RotationStore } from './rotationStore'
export { offlineAnchorExecutor } from './offlineExecutor'
export { programMeasures } from './measure'
export { anchorErRequirement, anchorStateFor, verifiedAnchorFor } from './offlineAnchors'
export { ER_REPAIR_RULE } from '@/engine/evaluation/erRepair'
export type { ErRepair } from '@/engine/evaluation/erRepair'
export { buildScore, overPerfect, validAnchors } from './scoreFormula'
export type { ScoreAnchors } from './scoreFormula'
export type { ExecutionGroup, ExecutionRequest, ExecutionResult, GroupScoringOptions, RotationExecutor, RotationGenerator, ScenarioScore,
  ScenarioScoringContext, ScoreDetail } from './types'
export { scenariosForResonator, scoreBuild } from './scoreBuild'

// the units a score read, for a rollout's comparison
export { isSharedUnit, readsHold, scenarioReads, SHARED_UNITS } from './scoreReads'
