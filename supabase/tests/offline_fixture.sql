-- Minimal copy of the production tables used by the offline functions
-- (columns and constraints as of 14/12/2026), plus fixtures.
create role anon; create role authenticated; create role service_role;
create schema auth; create table auth.users (id uuid primary key);
create table public.user_profiles (id uuid primary key references auth.users(id));
create table public.routines (
  id text primary key, user_id uuid, name text not null, description text default '',
  difficulty text, target_muscles text[] default '{}', exercises jsonb not null default '[]',
  estimated_duration int default 0, times_completed int not null default 0, last_used timestamptz,
  is_public bool not null default false, is_admin_routine bool not null default false,
  category text, sub_category text, duration_days int, color_hex text,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  deleted_at timestamptz, wallpaper_url text);
create table public.workout_logs (
  id text primary key, user_id uuid not null references user_profiles(id) on delete cascade,
  name text not null, workout_type text not null default 'general', date date not null,
  start_time timestamptz, end_time timestamptz, duration_minutes numeric not null default 0,
  calories_burned numeric not null default 0,
  source text not null default 'manual' check (source in ('manual','routine','health_connect','apple_health')),
  routine_id text references routines(id) on delete set null,
  total_volume_kg numeric not null default 0, total_sets int not null default 0,
  completed_sets int not null default 0, exercise_count int not null default 0,
  exercises jsonb, notes text, created_at timestamptz not null default now());
create index workout_logs_user_created_idx on workout_logs (user_id, created_at desc);
create table public.alimentation_meals (
  id text primary key, user_id uuid not null references auth.users(id) on delete cascade,
  date date not null, meal_type text not null check (meal_type in ('breakfast','lunch','snack','dinner')),
  food_id text, food_name text not null, servings numeric not null default 1,
  calories numeric not null default 0, protein numeric not null default 0, carbs numeric not null default 0,
  fat numeric not null default 0, logged_at timestamptz not null default now(), image_url text);
insert into auth.users values ('11111111-1111-1111-1111-111111111111'),('22222222-2222-2222-2222-222222222222');
insert into user_profiles select id from auth.users;
insert into routines (id,user_id,name) values ('r-own','11111111-1111-1111-1111-111111111111','Push');
insert into routines (id,user_id,name) values ('r-other','22222222-2222-2222-2222-222222222222','Pull');
insert into routines (id,name,is_admin_routine,is_public) values ('r-admin','Admin',true,true);
insert into workout_logs (id,user_id,name,date) values ('old-1','11111111-1111-1111-1111-111111111111','Old',current_date);
