-- Author: Runor Ewhro
-- description: allows one login per provider on an account, also created by 0001_init.sql (hence `IF NOT EXISTS`).
--              the index fails to build while an account has two logins of one provider; SELECT account_id, provider
--              FROM account_logins GROUP BY account_id, provider HAVING COUNT(*) > 1 lists them
CREATE UNIQUE INDEX IF NOT EXISTS account_logins_one_per_provider ON account_logins (account_id, provider);
