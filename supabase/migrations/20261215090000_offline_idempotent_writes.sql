-- Offline mode, phase 1 (docs/offline-plan.md §4.6)
--
-- The app now generates the row id of a workout / meal on the phone and may
-- send the same row several times (retries after a timeout, sync after being
-- offline). These functions make those writes idempotent and atomic:
--   * the first call inserts the row (and, for new app versions, counts the
--     routine as completed in the same transaction),
--   * any later call with the same id returns the existing row, changes nothing,
--   * an id that belongs to another user is rejected (23505 → HTTP 409).
-- Called by the NestJS server with the service role only.

-- ─── History ordering ──────────────────────────────────────────────────────
-- A workout synced days after it happened must appear at the time it was
-- done, not at the time it reached the server.
alter table public.workout_logs
  add column if not exists sort_at timestamptz
  generated always as (coalesce(start_time, created_at)) stored;

create index if not exists workout_logs_user_sort_idx
  on public.workout_logs (user_id, sort_at desc);

-- ─── Workouts ──────────────────────────────────────────────────────────────
-- p_count_routine: true only for app versions that stopped calling
-- POST /routines/:id/completed (they send their own id). Older versions still
-- call that endpoint, so counting here too would count every routine twice.
create or replace function public.log_workout(
  p_user_id uuid,
  p_row jsonb,
  p_count_routine boolean default false
)
returns public.workout_logs
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id text := nullif(p_row->>'id', '');
  v_routine_id text := nullif(p_row->>'routine_id', '');
  v_row public.workout_logs;
begin
  if v_id is null then
    raise exception 'log_workout: id is required' using errcode = '22023';
  end if;

  -- The routine may have been deleted while the workout waited offline:
  -- keep the workout, drop the link (the FK would otherwise reject it).
  if v_routine_id is not null
     and not exists (select 1 from routines where id = v_routine_id) then
    v_routine_id := null;
  end if;

  insert into workout_logs (
    id, user_id, name, workout_type, date, start_time, end_time,
    duration_minutes, calories_burned, source, routine_id,
    total_volume_kg, total_sets, completed_sets, exercise_count,
    exercises, notes
  ) values (
    v_id,
    p_user_id,
    p_row->>'name',
    coalesce(p_row->>'workout_type', 'general'),
    (p_row->>'date')::date,
    (p_row->>'start_time')::timestamptz,
    (p_row->>'end_time')::timestamptz,
    coalesce((p_row->>'duration_minutes')::numeric, 0),
    coalesce((p_row->>'calories_burned')::numeric, 0),
    coalesce(p_row->>'source', 'manual'),
    v_routine_id,
    coalesce((p_row->>'total_volume_kg')::numeric, 0),
    coalesce((p_row->>'total_sets')::integer, 0),
    coalesce((p_row->>'completed_sets')::integer, 0),
    coalesce((p_row->>'exercise_count')::integer, 0),
    -- JSON null must become SQL NULL, as before (-> keeps it as jsonb 'null')
    nullif(p_row->'exercises', 'null'::jsonb),
    p_row->>'notes'
  )
  on conflict (id) do nothing
  returning * into v_row;

  if found then
    -- New workout: count the routine in the same transaction, so a retry can
    -- never count it twice and a failure can never lose the count.
    -- Same access rule as routines.service#getRoutine: own routine, or a
    -- public admin routine.
    if p_count_routine and v_routine_id is not null then
      update routines
         set times_completed = times_completed + 1,
             last_used = now(),
             updated_at = now()
       where id = v_routine_id
         and deleted_at is null
         and (user_id = p_user_id or (is_admin_routine and is_public));
    end if;
    return v_row;
  end if;

  -- Already there: a retry from the same user returns the existing row
  select * into v_row from workout_logs where id = v_id and user_id = p_user_id;
  if not found then
    raise exception 'log_workout: id already used' using errcode = '23505';
  end if;
  return v_row;
end;
$$;

-- ─── Meals ─────────────────────────────────────────────────────────────────
create or replace function public.log_meal(p_user_id uuid, p_row jsonb)
returns public.alimentation_meals
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id text := nullif(p_row->>'id', '');
  v_row public.alimentation_meals;
begin
  if v_id is null then
    raise exception 'log_meal: id is required' using errcode = '22023';
  end if;

  insert into alimentation_meals (
    id, user_id, date, meal_type, food_id, food_name, image_url,
    servings, calories, protein, carbs, fat, logged_at
  ) values (
    v_id,
    p_user_id,
    (p_row->>'date')::date,
    p_row->>'meal_type',
    p_row->>'food_id',
    p_row->>'food_name',
    p_row->>'image_url',
    coalesce((p_row->>'servings')::numeric, 1),
    coalesce((p_row->>'calories')::numeric, 0),
    coalesce((p_row->>'protein')::numeric, 0),
    coalesce((p_row->>'carbs')::numeric, 0),
    coalesce((p_row->>'fat')::numeric, 0),
    -- When the meal was logged on the phone, not when it was synced
    coalesce((p_row->>'logged_at')::timestamptz, now())
  )
  on conflict (id) do nothing
  returning * into v_row;

  if found then
    return v_row;
  end if;

  select * into v_row from alimentation_meals where id = v_id and user_id = p_user_id;
  if not found then
    raise exception 'log_meal: id already used' using errcode = '23505';
  end if;
  return v_row;
end;
$$;

-- ─── Routine completion for old app versions ───────────────────────────────
-- POST /routines/:id/completed stays for apps that do not send routine_id
-- through log_workout yet; this replaces its read-then-write with one update.
create or replace function public.increment_routine_completed(p_user_id uuid, p_routine_id text)
returns public.routines
language sql
security definer
set search_path = public
as $$
  update routines
     set times_completed = times_completed + 1,
         last_used = now(),
         updated_at = now()
   where id = p_routine_id
     and deleted_at is null
     and (user_id = p_user_id or (is_admin_routine and is_public))
  returning *;
$$;

-- Server only: these take the user id as a parameter, so they must never be
-- callable with a user's own token.
revoke all on function public.log_workout(uuid, jsonb, boolean) from public, anon, authenticated;
revoke all on function public.log_meal(uuid, jsonb) from public, anon, authenticated;
revoke all on function public.increment_routine_completed(uuid, text) from public, anon, authenticated;
grant execute on function public.log_workout(uuid, jsonb, boolean) to service_role;
grant execute on function public.log_meal(uuid, jsonb) to service_role;
grant execute on function public.increment_routine_completed(uuid, text) to service_role;
