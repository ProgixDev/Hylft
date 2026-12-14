-- Back-office admins: only these accounts may change admin-managed data.
create table if not exists public.admins (
  user_id    uuid primary key references auth.users (id) on delete cascade,
  created_at timestamptz not null default now()
);

alter table public.admins enable row level security;

-- An account can only see whether it is itself an admin
drop policy if exists admins_select_self on public.admins;
create policy admins_select_self on public.admins
  for select to authenticated
  using (user_id = auth.uid());

create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (select 1 from public.admins where user_id = auth.uid());
$$;

revoke execute on function public.is_admin() from public, anon;
grant execute on function public.is_admin() to authenticated;

-- Replace the featured exercise list in one go. p_ids order = display order.
create or replace function public.set_featured_exercises(p_ids uuid[])
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.is_admin() then
    raise exception 'not authorized' using errcode = '42501';
  end if;

  update public.exercises set featured_rank = null where featured_rank is not null;

  update public.exercises e
  set featured_rank = t.ord
  from unnest(p_ids) with ordinality as t(id, ord)
  where e.id = t.id;
end;
$$;

revoke execute on function public.set_featured_exercises(uuid[]) from public, anon;
grant execute on function public.set_featured_exercises(uuid[]) to authenticated;
