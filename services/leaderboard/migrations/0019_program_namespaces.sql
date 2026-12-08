-- Author: Runor Ewhro
-- description: stored rotation programs are keyed by the generator code that made them (rotationStore.ts). a
--              generator whose check (lb verify, api/moderation/checks.ts) found every sampled program unchanged
--              inherits the namespace of the generator it replaced, so the programs stored under it remain readable;
--              one whose programs changed has no row here and keys under its own hash. written when a rollout starts.

CREATE TABLE program_namespaces (
  generator   TEXT PRIMARY KEY,        -- a generator code hash (fingerprint.mjs generatorBundleHash)
  namespace   TEXT NOT NULL,           -- the generator hash its programs are stored under
  ruleset_id  TEXT NOT NULL,           -- the ruleset whose rollout found the programs unchanged
  at          INTEGER NOT NULL
);
