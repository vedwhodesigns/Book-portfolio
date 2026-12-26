-- Review (REVIEW.md): films, their cuts, shots, storyboard panels and notes. The live database already has these tables,
-- made by hand on 9 Dec 2026; this file lets a fresh one be built. Safe to re-run: nothing is dropped or rewritten.
create table if not exists postroom.review_films (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique,
  title text not null,
  brand text,
  idea_id uuid references postroom.plan_ideas(id) on delete set null,
  folder text,                                   -- relative file names are read from here
  words jsonb not null default '[]'::jsonb,      -- the word clock: [{w, s, e}]
  status text not null default 'active' check (status in ('active', 'approved', 'archived')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table postroom.review_films add column if not exists captions jsonb;  -- the owner's caption look; null until one is saved

create table if not exists postroom.review_versions (
  id uuid primary key default gen_random_uuid(),
  film_id uuid not null references postroom.review_films(id) on delete cascade,
  n int not null,                                -- v1, v2, …
  label text,                                    -- animatic, rough, final…
  file text not null,                            -- path of the mp4
  note text,
  duration_s double precision,
  shots jsonb,                                   -- the shot timings of this cut
  words jsonb,                                   -- the word clock of this cut
  created_at timestamptz not null default now(),
  unique (film_id, n)
);

create table if not exists postroom.review_shots (
  id uuid primary key default gen_random_uuid(),
  film_id uuid not null references postroom.review_films(id) on delete cascade,
  key text not null,                             -- S1, T07, …
  idx int not null default 0,
  name text,
  start_s double precision not null default 0,
  end_s double precision not null default 0,
  vo text,
  still text,
  status text not null default 'review' check (status in ('review', 'changes', 'approved')),
  locked boolean not null default false,         -- a locked shot is never changed by the pipeline
  locked_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (film_id, key)
);

create table if not exists postroom.review_panels (
  id uuid primary key default gen_random_uuid(),
  film_id uuid not null references postroom.review_films(id) on delete cascade,
  idx double precision not null default 0,       -- order on the storyboard; fractions fit between two panels
  shot_key text,
  image text,                                    -- photo of a paper sketch
  sketch text,                                   -- finger sketch
  vo text,
  start_s double precision,
  end_s double precision,
  note text,
  created_by text not null default 'owner',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists review_panels_film_idx on postroom.review_panels (film_id);

create table if not exists postroom.review_notes (
  id uuid primary key default gen_random_uuid(),
  film_id uuid not null references postroom.review_films(id) on delete cascade,
  version_id uuid references postroom.review_versions(id) on delete set null,
  target text not null default 'frame' check (target in ('frame', 'shot', 'panel', 'word', 'film')),
  shot_key text,
  panel_id uuid references postroom.review_panels(id) on delete set null,
  word text,
  t double precision,                            -- seconds into the cut
  text text,
  drawing text,
  voice text,
  transcript text,
  transcript_status text not null default 'none' check (transcript_status in ('none', 'pending', 'done', 'failed')),
  attachments jsonb not null default '[]'::jsonb, -- [{kind, file | url, label}]
  status text not null default 'new' check (status in ('new', 'fixing', 'fixed', 'approved', 'rejected')),
  reply text,
  reply_media jsonb not null default '[]'::jsonb,
  log jsonb not null default '[]'::jsonb,         -- who did what and when
  author text not null default 'owner',
  replied_at timestamptz,
  decided_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists review_notes_film_idx on postroom.review_notes (film_id);

-- Row Level Security as on every other table; an access rule that is already there stays as it is.
do $$
declare t text;
begin
  foreach t in array array['review_films', 'review_versions', 'review_shots', 'review_panels', 'review_notes'] loop
    execute format('alter table postroom.%I enable row level security', t);
    if exists (select 1 from pg_roles where rolname = 'postroom_app') then
      if not exists (select 1 from pg_policies where schemaname = 'postroom' and tablename = t and policyname = 'postroom_app_all') then
        execute format('create policy postroom_app_all on postroom.%I for all to postroom_app using (true) with check (true)', t);
      end if;
      execute format('grant select, insert, update, delete on postroom.%I to postroom_app', t);
    end if;
  end loop;
end $$;
