-- 008: close the Supabase REST API (PostgREST) to app users.
-- Idempotent: safe to run more than once. Run AFTER 007_interview_quiet.sql.
--
-- The app reads and writes only through Prisma (server role, bypasses RLS); Supabase JS is used for email
-- sign-in only. The old policies let any signed-in Supabase user read every Job/JobSource row and edit their
-- own User/Profile/Application rows straight through the public anon key (e.g. set "telegramId" or "sourceIds").
-- RLS on with no policies = deny everything for anon and authenticated.

do $$
declare
  t record;
  p record;
begin
  for t in select c.relname from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p') loop
    execute format('alter table public.%I enable row level security', t.relname);
  end loop;
  for p in select tablename, policyname from pg_policies where schemaname = 'public' loop
    execute format('drop policy if exists %I on public.%I', p.policyname, p.tablename);
  end loop;
end $$;

-- Check: every row should show relrowsecurity = true and no policies should remain.
-- select relname, relrowsecurity from pg_class where relnamespace = 'public'::regnamespace and relkind = 'r';
-- select * from pg_policies where schemaname = 'public';
