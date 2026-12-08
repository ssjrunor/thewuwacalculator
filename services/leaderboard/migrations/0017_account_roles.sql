-- Author: Runor Ewhro
-- description: an account has any number of roles. moves the single `accounts.role` and the `accounts.angel` flag
--              into account_roles, one row per role; an account with none is a plain user. each role's grants, rank
--              and look are defined in the contract (src/domain/leaderboard/permissions.ts), which checks the role
--              names. `granted_by` names the staff member as the audit log does (`admin:<email>`, `account:<id>`), or
--              'migration' for the rows copied below. roles are renamed on copy: admin becomes curator, moderator
--              becomes exec.

CREATE TABLE account_roles (
  account_id     TEXT NOT NULL REFERENCES accounts (id),
  role           TEXT NOT NULL,
  granted_at     INTEGER NOT NULL,
  granted_by     TEXT NOT NULL,
  PRIMARY KEY (account_id, role)
) WITHOUT ROWID;
CREATE INDEX account_roles_role ON account_roles (role, granted_at);

INSERT INTO account_roles (account_id, role, granted_at, granted_by)
  SELECT id, CASE role WHEN 'admin' THEN 'curator' ELSE 'exec' END, created_at, 'migration' FROM accounts
  WHERE role IN ('moderator', 'admin');
INSERT INTO account_roles (account_id, role, granted_at, granted_by)
  SELECT id, 'angel', created_at, 'migration' FROM accounts WHERE angel = 1;

DROP INDEX accounts_angel;
ALTER TABLE accounts DROP COLUMN angel;
ALTER TABLE accounts DROP COLUMN role;
