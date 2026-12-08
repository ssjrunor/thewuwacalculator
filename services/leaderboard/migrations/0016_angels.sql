-- Author: Runor Ewhro
-- description: angels: accounts staff mark by hand (lb angel). an angel's profile uses the premium look on every
--              surface that shows it: the profile head, the profiles list, the row namecard and the hover card, with
--              the mark beside the name. the flag is the whole entitlement; nothing is bought.

ALTER TABLE accounts ADD COLUMN angel INTEGER NOT NULL DEFAULT 0 CHECK (angel IN (0, 1));
CREATE INDEX accounts_angel ON accounts (id) WHERE angel = 1;
