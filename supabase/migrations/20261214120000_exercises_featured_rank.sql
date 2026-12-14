-- Hand-picked exercises shown first in the app's exercise picker.
-- featured_rank: 1 = first. NULL = normal exercise (A–Z list).
alter table public.exercises
  add column if not exists featured_rank integer;

create index if not exists exercises_featured_rank_idx
  on public.exercises (featured_rank)
  where featured_rank is not null;

-- ── Featured list ──────────────────────────────────────────────────────────
-- Edit this list to change which exercises come first and in what order,
-- then re-run this block. Names are matched case-insensitively.
update public.exercises set featured_rank = null where featured_rank is not null;

with featured(name, rank) as (
  values
    ('barbell bench press',            1),
    ('barbell full squat',             2),
    ('barbell deadlift',               3),
    ('pull-up',                        4),
    ('push-up',                        5),
    ('cable pulldown',                 6),
    ('dumbbell incline bench press',   7),
    ('barbell bent over row',          8),
    ('cable seated row',               9),
    ('dumbbell seated shoulder press', 10),
    ('barbell curl',                   11),
    ('dumbbell hammer curl',           12),
    ('cable pushdown',                 13),
    ('dumbbell lateral raise',         14),
    ('lever leg extension',            15),
    ('lever lying leg curl',           16),
    ('sled 45° leg press (side pov)',  17),
    ('barbell romanian deadlift',      18),
    ('dumbbell lunge',                 19),
    ('barbell incline bench press',    20),
    ('chest dip',                      21),
    ('dumbbell fly',                   22),
    ('barbell seated overhead press',  23),
    ('dumbbell one arm bent-over row', 24),
    ('lever standing calf raise',      25),
    ('crunch floor',                   26),
    ('barbell glute bridge',           27),
    ('dumbbell biceps curl',           28),
    ('cable lateral raise',            29),
    ('assisted pull-up',               30)
)
update public.exercises e
set featured_rank = f.rank
from featured f
where lower(e.name) = lower(f.name);

-- ── Check: which names matched (and which didn't) ─────────────────────────
-- Any row with matched = false needs its name fixed to the exact DB name.
with featured(name) as (
  values
    ('barbell bench press'), ('barbell full squat'), ('barbell deadlift'),
    ('pull-up'), ('push-up'), ('cable pulldown'),
    ('dumbbell incline bench press'), ('barbell bent over row'),
    ('cable seated row'), ('dumbbell seated shoulder press'), ('barbell curl'),
    ('dumbbell hammer curl'), ('cable pushdown'), ('dumbbell lateral raise'),
    ('lever leg extension'), ('lever lying leg curl'), ('sled 45° leg press (side pov)'),
    ('barbell romanian deadlift'), ('dumbbell lunge'),
    ('barbell incline bench press'), ('chest dip'), ('dumbbell fly'),
    ('barbell seated overhead press'), ('dumbbell one arm bent-over row'),
    ('lever standing calf raise'), ('crunch floor'), ('barbell glute bridge'),
    ('dumbbell biceps curl'), ('cable lateral raise'), ('assisted pull-up')
)
select f.name,
       exists (select 1 from public.exercises e where lower(e.name) = lower(f.name)) as matched
from featured f
order by matched, f.name;
