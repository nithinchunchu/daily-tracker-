-- Run this once in your Supabase Dashboard -> SQL Editor -> New query
-- Sets up a private, per-user table for real-time sync across phone and laptop.

create table if not exists public.tracker_state (
  user_id uuid primary key references auth.users(id) on delete cascade,
  state jsonb not null,
  updated_at timestamptz not null default now(),
  device_id text not null default ''
);

alter table public.tracker_state enable row level security;

revoke all on public.tracker_state from anon;
grant select, insert, update on public.tracker_state to authenticated;

drop policy if exists "Users read own tracker_state" on public.tracker_state;
create policy "Users read own tracker_state"
  on public.tracker_state for select
  to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists "Users insert own tracker_state" on public.tracker_state;
create policy "Users insert own tracker_state"
  on public.tracker_state for insert
  to authenticated
  with check ((select auth.uid()) = user_id);

drop policy if exists "Users update own tracker_state" on public.tracker_state;
create policy "Users update own tracker_state"
  on public.tracker_state for update
  to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

do $$
begin
  alter publication supabase_realtime add table public.tracker_state;
exception
  when duplicate_object then null;
  when undefined_object then null;
end $$;
