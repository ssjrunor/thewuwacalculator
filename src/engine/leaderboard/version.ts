/*
  Author: Runor Ewhro
  description: the versions a ruleset is stamped with and a scorer checks. LEADERBOARD_ENGINE_VER changes with any
               change that can move a score (scenario creation, evaluation, the score formula), and ROTATION_GEN_VER
               with any change to rotation generation or its rule data. a scorer refuses a ruleset built for other
               versions.
*/

export const LEADERBOARD_ENGINE_VER = 'lb-engine-beta-13'
export const ROTATION_GEN_VER = 'rotation-gen-beta-11'
