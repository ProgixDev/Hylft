-- Back-office access control: custom roles with permissions, team members,
-- audit log, and admin-only access to moderation tables.
--
-- Permission keys (kept in sync with admin/src/lib/permissions.ts):
--   dashboard.view
--   users.view, users.manage, users.delete
--   workouts.view, routines.view
--   exercises.view, exercises.edit
--   food.view, food.moderate
--   posts.view, posts.moderate
--   team.view, team.manage
--   audit.view
-- '*' grants everything (Super Admin).

-- ── Roles ──────────────────────────────────────────────────────────────────
create table if not exists public.admin_roles (
  id          uuid primary key default gen_random_uuid(),
  name        text not null unique,
  description text,
  permissions text[] not null default '{}',
  is_system   boolean not null default false,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

insert into public.admin_roles (name, description, permissions, is_system)
values ('Super Admin', 'Accès complet, y compris l''équipe et les rôles.', '{*}', true)
on conflict (name) do nothing;

-- ── Team members ───────────────────────────────────────────────────────────
-- admins was created empty by the previous migration, so NOT NULL is safe.
alter table public.admins
  add column if not exists email       text,
  add column if not exists role_id     uuid references public.admin_roles (id) on delete restrict,
  add column if not exists status      text not null default 'active',
  add column if not exists invited_by  uuid references auth.users (id) on delete set null,
  add column if not exists updated_at  timestamptz not null default now();

alter table public.admins alter column role_id set not null;

alter table public.admins drop constraint if exists admins_status_check;
alter table public.admins
  add constraint admins_status_check check (status in ('invited', 'active', 'disabled'));

-- ── Permission helpers ─────────────────────────────────────────────────────
create or replace function public.has_admin_permission(p_permission text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.admins a
    join public.admin_roles r on r.id = a.role_id
    where a.user_id = auth.uid()
      and a.status = 'active'
      and ('*' = any (r.permissions) or p_permission = any (r.permissions))
  );
$$;

create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.admins where user_id = auth.uid() and status = 'active'
  );
$$;

revoke execute on function public.has_admin_permission(text) from public, anon;
grant execute on function public.has_admin_permission(text) to authenticated;

-- ── Audit log ──────────────────────────────────────────────────────────────
create table if not exists public.admin_audit_log (
  id          bigint generated always as identity primary key,
  actor_id    uuid references auth.users (id) on delete set null,
  actor_email text,
  action      text not null,
  target_type text,
  target_id   text,
  details     jsonb not null default '{}',
  created_at  timestamptz not null default now()
);

create index if not exists admin_audit_log_created_at_idx
  on public.admin_audit_log (created_at desc);

-- Writes go through this function (or the server's service role) only
create or replace function public.log_admin_action(
  p_action text,
  p_target_type text default null,
  p_target_id text default null,
  p_details jsonb default '{}'
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.is_admin() then
    raise exception 'not authorized' using errcode = '42501';
  end if;
  insert into public.admin_audit_log (actor_id, actor_email, action, target_type, target_id, details)
  values (
    auth.uid(),
    (select email from auth.users where id = auth.uid()),
    p_action, p_target_type, p_target_id, coalesce(p_details, '{}')
  );
end;
$$;

revoke execute on function public.log_admin_action(text, text, text, jsonb) from public, anon;
grant execute on function public.log_admin_action(text, text, text, jsonb) to authenticated;

-- Log role changes made from the back office (client writes go through RLS)
create or replace function public.audit_admin_roles()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then
    return coalesce(new, old);
  end if;
  insert into public.admin_audit_log (actor_id, actor_email, action, target_type, target_id, details)
  values (
    auth.uid(),
    (select email from auth.users where id = auth.uid()),
    'role.' || lower(tg_op),
    'admin_role',
    coalesce(new.id, old.id)::text,
    jsonb_build_object(
      'name', coalesce(new.name, old.name),
      'permissions', coalesce(new.permissions, old.permissions)
    )
  );
  return coalesce(new, old);
end;
$$;

drop trigger if exists admin_roles_audit on public.admin_roles;
create trigger admin_roles_audit
  after insert or update or delete on public.admin_roles
  for each row execute function public.audit_admin_roles();

-- ── Featured exercises: now permission-based and audited ───────────────────
create or replace function public.set_featured_exercises(p_ids uuid[])
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.has_admin_permission('exercises.edit') then
    raise exception 'not authorized' using errcode = '42501';
  end if;

  update public.exercises set featured_rank = null where featured_rank is not null;

  update public.exercises e
  set featured_rank = t.ord
  from unnest(p_ids) with ordinality as t(id, ord)
  where e.id = t.id;

  perform public.log_admin_action(
    'exercises.featured.update', 'exercises', null,
    jsonb_build_object('count', coalesce(array_length(p_ids, 1), 0))
  );
end;
$$;

-- ── Accepting an invite ────────────────────────────────────────────────────
create or replace function public.accept_admin_invite()
returns void
language sql
security definer
set search_path = public
as $$
  update public.admins
  set status = 'active', updated_at = now()
  where user_id = auth.uid() and status = 'invited';
$$;

revoke execute on function public.accept_admin_invite() from public, anon;
grant execute on function public.accept_admin_invite() to authenticated;

-- ── App users list for the back office ─────────────────────────────────────
create or replace function public.admin_list_users(
  p_search text default null,
  p_limit integer default 25,
  p_offset integer default 0
)
returns table (
  id               uuid,
  email            text,
  created_at       timestamptz,
  last_sign_in_at  timestamptz,
  banned_until     timestamptz,
  username         text,
  display_name     text,
  avatar_url       text,
  workout_count    bigint,
  is_admin         boolean,
  total_count      bigint
)
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if not public.has_admin_permission('users.view') then
    raise exception 'not authorized' using errcode = '42501';
  end if;

  return query
  with filtered as (
    select u.id, u.email::text, u.created_at, u.last_sign_in_at, u.banned_until,
           p.username::text, p.display_name, p.avatar_url
    from auth.users u
    left join public.user_profiles p on p.id = u.id
    where p_search is null
       or p_search = ''
       or u.email ilike '%' || p_search || '%'
       or p.username::text ilike '%' || p_search || '%'
       or p.display_name ilike '%' || p_search || '%'
  )
  select f.id, f.email, f.created_at, f.last_sign_in_at, f.banned_until,
         f.username, f.display_name, f.avatar_url,
         (select count(*) from public.workout_logs w where w.user_id = f.id),
         exists (select 1 from public.admins a where a.user_id = f.id),
         count(*) over ()
  from filtered f
  order by f.created_at desc
  limit least(greatest(p_limit, 1), 100)
  offset greatest(p_offset, 0);
end;
$$;

revoke execute on function public.admin_list_users(text, integer, integer) from public, anon;
grant execute on function public.admin_list_users(text, integer, integer) to authenticated;

-- ── Row level security ─────────────────────────────────────────────────────
alter table public.admin_roles enable row level security;
alter table public.admin_audit_log enable row level security;

drop policy if exists admins_select_self on public.admins;
drop policy if exists admins_select on public.admins;
create policy admins_select on public.admins
  for select to authenticated
  using (user_id = auth.uid() or public.has_admin_permission('team.view'));
-- No client write policies on admins: invites/role changes go through the server

drop policy if exists admin_roles_select on public.admin_roles;
create policy admin_roles_select on public.admin_roles
  for select to authenticated
  using (public.is_admin());

drop policy if exists admin_roles_insert on public.admin_roles;
create policy admin_roles_insert on public.admin_roles
  for insert to authenticated
  with check (public.has_admin_permission('team.manage') and not is_system);

drop policy if exists admin_roles_update on public.admin_roles;
create policy admin_roles_update on public.admin_roles
  for update to authenticated
  using (public.has_admin_permission('team.manage') and not is_system)
  with check (public.has_admin_permission('team.manage') and not is_system);

drop policy if exists admin_roles_delete on public.admin_roles;
create policy admin_roles_delete on public.admin_roles
  for delete to authenticated
  using (public.has_admin_permission('team.manage') and not is_system);

drop policy if exists admin_audit_log_select on public.admin_audit_log;
create policy admin_audit_log_select on public.admin_audit_log
  for select to authenticated
  using (public.has_admin_permission('audit.view'));

-- Close the open moderation policies: only food moderators may write
drop policy if exists food_corrections_update_admin on public.food_corrections;
create policy food_corrections_update_admin on public.food_corrections
  for update to authenticated
  using (public.has_admin_permission('food.moderate'))
  with check (public.has_admin_permission('food.moderate'));

drop policy if exists verified_food_values_write on public.verified_food_values;
create policy verified_food_values_write on public.verified_food_values
  for all to authenticated
  using (public.has_admin_permission('food.moderate'))
  with check (public.has_admin_permission('food.moderate'));
