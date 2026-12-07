-- 009: session version on the user, so sessions can be revoked ("sign out everywhere", unlinking).
-- Idempotent: safe to run more than once. Run AFTER 008_lock_postgrest.sql, BEFORE the code that reads it deploys.

alter table "User" add column if not exists "sessionVersion" integer not null default 0;
