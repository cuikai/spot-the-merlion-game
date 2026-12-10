-- Spot the Merlion — Supabase schema
-- Tables, RLS, RPCs, storage bucket and realtime.
-- Merlion coordinates live in puzzle_secrets, which has RLS on and no policies,
-- so the browser never sees them. Guesses are judged in the database.

create table if not exists public.puzzles (
  id uuid primary key default gen_random_uuid(),
  creator text not null default 'Anonymous',
  difficulty text not null default 'normal',
  ready boolean not null default false,
  created_at timestamptz not null default now()
);

create table if not exists public.puzzle_secrets (
  puzzle_id uuid primary key references public.puzzles(id) on delete cascade,
  x real not null,       -- 0..1 of image width (merlion centre)
  y real not null,       -- 0..1 of image height
  size real not null,    -- merlion width as a fraction of image width
  aspect real not null   -- image width / height
);

create table if not exists public.finds (
  id bigint generated always as identity primary key,
  puzzle_id uuid not null references public.puzzles(id) on delete cascade,
  nickname text not null,
  time_ms int not null,
  misses int not null default 0,
  created_at timestamptz not null default now()
);
create index if not exists finds_puzzle_time on public.finds (puzzle_id, time_ms);
create index if not exists finds_time on public.finds (time_ms);
create index if not exists puzzles_ready_created on public.puzzles (ready, created_at desc);

alter table public.puzzles enable row level security;
alter table public.puzzle_secrets enable row level security;
alter table public.finds enable row level security;

drop policy if exists "read ready puzzles" on public.puzzles;
create policy "read ready puzzles" on public.puzzles for select to anon, authenticated using (ready);
drop policy if exists "read finds" on public.finds;
create policy "read finds" on public.finds for select to anon, authenticated using (true);
-- No insert/update policies: writes only happen through the security-definer RPCs below.
-- Newer projects don't auto-grant table access to the API roles, so grant reads explicitly.
grant usage on schema public to anon, authenticated;
grant select on public.puzzles to anon, authenticated;
grant select on public.finds to anon, authenticated;
revoke all on public.puzzle_secrets from anon, authenticated;

-- Create a puzzle: the server picks where the Merlion hides.
create or replace function public.create_puzzle(p_creator text, p_aspect real, p_difficulty text default 'normal')
returns json
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid;
  v_aspect real := least(greatest(coalesce(p_aspect, 1), 0.4), 2.5);
  v_diff text := case when p_difficulty in ('easy','normal','hard') then p_difficulty else 'normal' end;
  v_size real;
  v_tint real;
  v_mx real;
  v_my real;
  v_x real;
  v_y real;
  v_name text := left(coalesce(nullif(trim(p_creator), ''), 'Anonymous'), 20);
begin
  v_size := case v_diff when 'easy' then 0.13 when 'hard' then 0.055 else 0.085 end;
  v_tint := case v_diff when 'easy' then 0.12 when 'hard' then 0.45 else 0.28 end;
  v_mx := v_size / 2 + 0.03;
  v_my := least(v_size * 1.2 * v_aspect / 2 + 0.03, 0.45);
  v_x := v_mx + random() * (1 - 2 * v_mx);
  v_y := v_my + random() * (1 - 2 * v_my);

  insert into puzzles (creator, difficulty) values (v_name, v_diff) returning id into v_id;
  insert into puzzle_secrets (puzzle_id, x, y, size, aspect) values (v_id, v_x, v_y, v_size, v_aspect);

  return json_build_object(
    'id', v_id, 'x', v_x, 'y', v_y, 'size', v_size, 'tint', v_tint,
    'rotation', (random() * 40 - 20), 'flip', random() < 0.5
  );
end;
$$;

-- Publish: only flips to ready once the image is really in storage.
create or replace function public.mark_ready(p_id uuid)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
  update puzzles set ready = true
  where id = p_id
    and exists (select 1 from storage.objects o where o.bucket_id = 'puzzles' and o.name = p_id::text || '.jpg');
  return found;
end;
$$;

-- Judge a tap. A hit is recorded on the leaderboard and reveals the spot.
create or replace function public.guess(
  p_puzzle uuid, p_x real, p_y real, p_nickname text, p_time_ms int, p_misses int default 0
)
returns json
language plpgsql
security definer
set search_path = public
as $$
declare
  s puzzle_secrets%rowtype;
  v_dist real;
  v_time int := greatest(coalesce(p_time_ms, 0), 300);
  v_rank int;
  v_total int;
begin
  select * into s from puzzle_secrets where puzzle_id = p_puzzle;
  if not found then
    raise exception 'puzzle not found';
  end if;

  v_dist := sqrt(power(p_x - s.x, 2) + power((p_y - s.y) / s.aspect, 2));
  if v_dist > s.size * 0.65 then
    return json_build_object('found', false);
  end if;

  insert into finds (puzzle_id, nickname, time_ms, misses)
  values (p_puzzle, left(coalesce(nullif(trim(p_nickname), ''), 'Anonymous'), 20), v_time, greatest(coalesce(p_misses, 0), 0));

  select count(*) into v_total from finds where puzzle_id = p_puzzle;
  select count(*) + 1 into v_rank from finds where puzzle_id = p_puzzle and time_ms < v_time;

  return json_build_object('found', true, 'x', s.x, 'y', s.y, 'size', s.size, 'rank', v_rank, 'total', v_total);
end;
$$;

revoke all on function public.create_puzzle(text, real, text) from public;
revoke all on function public.mark_ready(uuid) from public;
revoke all on function public.guess(uuid, real, real, text, int, int) from public;
grant execute on function public.create_puzzle(text, real, text) to anon, authenticated;
grant execute on function public.mark_ready(uuid) to anon, authenticated;
grant execute on function public.guess(uuid, real, real, text, int, int) to anon, authenticated;

-- Storage: public bucket for the cartoon images only (originals never leave the phone).
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('puzzles', 'puzzles', true, 3145728, array['image/jpeg'])
on conflict (id) do nothing;

-- Uploads only allowed for a puzzle that exists and is not yet published.
-- (Security definer, because RLS hides unpublished puzzles from anon.)
create or replace function public.is_pending_upload(p_name text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (select 1 from puzzles p where p.id::text || '.jpg' = p_name and p.ready = false);
$$;
revoke all on function public.is_pending_upload(text) from public;
grant execute on function public.is_pending_upload(text) to anon, authenticated;

drop policy if exists "upload puzzle images" on storage.objects;
create policy "upload puzzle images" on storage.objects
  for insert to anon, authenticated
  with check (
    bucket_id = 'puzzles'
    and name ~ '^[0-9a-f-]{36}\.jpg$'
    and public.is_pending_upload(name)
  );

-- Realtime: live "someone just found it" toasts.
do $$
begin
  alter publication supabase_realtime add table public.finds;
exception when duplicate_object then null;
end $$;

-- v2: rank and count by player, not by attempt.
-- Same nickname (case-insensitive) = same player, ranked by their best time; each "Anonymous" counts separately.
create or replace function public.guess(
  p_puzzle uuid, p_x real, p_y real, p_nickname text, p_time_ms int, p_misses int default 0
)
returns json
language plpgsql
security definer
set search_path = public
as $$
declare
  s puzzle_secrets%rowtype;
  v_dist real;
  v_time int := greatest(coalesce(p_time_ms, 0), 300);
  v_name text := left(coalesce(nullif(trim(p_nickname), ''), 'Anonymous'), 20);
  v_my int;
  v_rank int;
  v_total int;
begin
  select * into s from puzzle_secrets where puzzle_id = p_puzzle;
  if not found then
    raise exception 'puzzle not found';
  end if;

  v_dist := sqrt(power(p_x - s.x, 2) + power((p_y - s.y) / s.aspect, 2));
  if v_dist > s.size * 0.65 then
    return json_build_object('found', false);
  end if;

  insert into finds (puzzle_id, nickname, time_ms, misses)
  values (p_puzzle, v_name, v_time, greatest(coalesce(p_misses, 0), 0));

  if lower(v_name) = 'anonymous' then
    v_my := v_time;
  else
    select min(time_ms) into v_my from finds where puzzle_id = p_puzzle and lower(nickname) = lower(v_name);
  end if;

  with best as (
    select case when lower(nickname) = 'anonymous' then 'anon#' || id::text else lower(nickname) end as player,
           min(time_ms) as t
    from finds where puzzle_id = p_puzzle
    group by 1
  )
  select count(*), count(*) filter (where t < v_my) + 1 into v_total, v_rank from best;

  return json_build_object('found', true, 'x', s.x, 'y', s.y, 'size', s.size, 'rank', v_rank, 'total', v_total);
end;
$$;
revoke all on function public.guess(uuid, real, real, text, int, int) from public;
grant execute on function public.guess(uuid, real, real, text, int, int) to anon, authenticated;
