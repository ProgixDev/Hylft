-- Behaviour tests for supabase/migrations/20261215090000_offline_idempotent_writes.sql
-- Run with: supabase/tests/run-offline-tests.sh
do $$
declare
  u1 uuid := '11111111-1111-1111-1111-111111111111';
  u2 uuid := '22222222-2222-2222-2222-222222222222';
  r workout_logs; m alimentation_meals; rt routines; n int; ok bool;
  w jsonb := '{"id":"w-1","name":"Push day","date":"2026-12-14","start_time":"2026-12-14T18:00:00Z","end_time":"2026-12-14T19:00:00Z","duration_minutes":60,"calories_burned":300,"source":"routine","routine_id":"r-own","total_sets":10,"completed_sets":9,"exercise_count":3,"exercises":[{"name":"Bench","sets":[{"kg":60,"reps":8}]}]}';
begin
  -- 1. first insert creates the row and counts the routine once
  r := log_workout(u1, w, true);
  assert r.id = 'w-1' and r.user_id = u1 and r.routine_id = 'r-own', 'T1 row';
  assert jsonb_typeof(r.exercises) = 'array', 'T1 exercises stay jsonb array';
  select times_completed into n from routines where id = 'r-own';
  assert n = 1, 'T1 routine +1';

  -- 2. retry with same id: same row, no second count, no duplicate
  r := log_workout(u1, w || '{"name":"changed"}', true);
  assert r.name = 'Push day', 'T2 existing row returned unchanged';
  select count(*) into n from workout_logs where id = 'w-1';
  assert n = 1, 'T2 no duplicate';
  select times_completed into n from routines where id = 'r-own';
  assert n = 1, 'T2 routine still 1';

  -- 3. same id from another user → 23505, nothing changed
  ok := false;
  begin perform log_workout(u2, w); exception when unique_violation then ok := true; end;
  assert ok, 'T3 conflict for other user';
  select count(*) into n from workout_logs where user_id = u2;
  assert n = 0, 'T3 nothing inserted for u2';

  -- 4. routine of another user: workout saved, routine not counted
  r := log_workout(u1, w || '{"id":"w-2","routine_id":"r-other"}', true);
  select times_completed into n from routines where id = 'r-other';
  assert n = 0, 'T4 foreign routine untouched';

  -- 5. public admin routine is counted
  r := log_workout(u1, w || '{"id":"w-3","routine_id":"r-admin"}', true);
  select times_completed into n from routines where id = 'r-admin';
  assert n = 1, 'T5 admin routine +1';

  -- 6. routine deleted while offline: workout kept, link dropped
  r := log_workout(u1, w || '{"id":"w-4","routine_id":"r-gone"}');
  assert r.routine_id is null, 'T6 unknown routine nulled';

  -- 7. soft-deleted routine: workout kept, not counted
  update routines set deleted_at = now() where id = 'r-own';
  r := log_workout(u1, w || '{"id":"w-5"}', true);
  select times_completed into n from routines where id = 'r-own';
  assert n = 1, 'T7 soft-deleted routine not counted';
  update routines set deleted_at = null where id = 'r-own';

  -- 8. missing id rejected
  ok := false;
  begin perform log_workout(u1, w - 'id'); exception when sqlstate '22023' then ok := true; end;
  assert ok, 'T8 id required';

  -- 9. sort_at = start_time, falls back to created_at
  select sort_at = start_time into ok from workout_logs where id = 'w-1';
  assert ok, 'T9 sort_at from start_time';
  select sort_at = created_at into ok from workout_logs where id = 'old-1';
  assert ok, 'T9 sort_at falls back to created_at';

  -- 10. meals: insert, retry, conflict, logged_at kept
  m := log_meal(u1, '{"id":"m-1","date":"2026-12-14","meal_type":"lunch","food_name":"Rice","calories":200,"protein":4,"carbs":44,"fat":1,"logged_at":"2026-12-14T12:00:00Z"}');
  assert m.calories = 200 and m.logged_at = '2026-12-14T12:00:00Z', 'T10 meal row';
  m := log_meal(u1, '{"id":"m-1","date":"2026-12-14","meal_type":"lunch","food_name":"Other"}');
  assert m.food_name = 'Rice', 'T10 meal retry returns existing';
  select count(*) into n from alimentation_meals;
  assert n = 1, 'T10 no duplicate meal';
  ok := false;
  begin perform log_meal(u2, '{"id":"m-1","date":"2026-12-14","meal_type":"lunch","food_name":"x"}'); exception when unique_violation then ok := true; end;
  assert ok, 'T10 meal conflict';

  -- 11. legacy endpoint: atomic increment with same access rules
  rt := increment_routine_completed(u1, 'r-own');
  assert rt.times_completed = 2, 'T11 own +1';
  rt := increment_routine_completed(u1, 'r-other');
  assert rt.id is null, 'T11 foreign routine not returned';

  -- 13. old app versions (no client id → p_count_routine false): not counted here
  select times_completed into n from routines where id = 'r-admin';
  r := log_workout(u1, w || '{"id":"w-6","routine_id":"r-admin"}');
  assert r.routine_id = 'r-admin', 'T13 link kept';
  select times_completed into ok from (select times_completed = n as times_completed from routines where id = 'r-admin') t;
  assert ok, 'T13 legacy call does not count';

  -- 14. a workout without exercises stores SQL NULL, not a JSON null
  r := log_workout(u1, (w - 'exercises') || '{"id":"w-7","exercises":null,"routine_id":null}');
  assert r.exercises is null, 'T14 exercises JSON null stored as SQL NULL';
  r := log_workout(u1, (w - 'exercises' - 'routine_id') || '{"id":"w-8"}');
  assert r.exercises is null and r.routine_id is null, 'T14 missing keys';

  raise notice 'ALL 13 TESTS PASSED';
end $$;
-- 12. grants: only service_role can execute
select has_function_privilege('authenticated','public.log_workout(uuid,jsonb,boolean)','execute') as auth_can,
       has_function_privilege('anon','public.log_meal(uuid,jsonb)','execute') as anon_can,
       has_function_privilege('service_role','public.log_workout(uuid,jsonb,boolean)','execute') as service_can;
