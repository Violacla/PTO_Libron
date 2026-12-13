-- =====================================================================
--  Congés Pharmacie — database schema for Supabase
--  Paste this whole file into Supabase > SQL Editor > New query > Run.
--  Safe to run once on an empty project.
--
--  Security model
--   * Every table has Row Level Security (RLS): the database itself
--     decides who sees / changes what. The web page cannot bypass it.
--   * "Admin" powers (approve, refuse, adjust balances, settings) need
--     role = 'admin' AND a login completed with 2FA (aal2).
--   * An admin can never approve, refuse or adjust their OWN leave.
--   * requested_at is always set by the server clock (now()).
--   * New accounts start INACTIVE: an admin must activate them.
--   * Every change is written to audit_log (read-only, admins only).
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------

create table public.settings (
  id              int primary key default 1 check (id = 1),
  days_per_month  numeric(5,3) not null default 2.5 check (days_per_month between 0 and 5),
  count_saturdays boolean not null default true,   -- true = jours ouvrables, false = jours ouvrés
  saturday_half   boolean not null default true,   -- Saturday = morning only: a Saturday counts 0.5
  tracking_start  date not null default date_trunc('month', current_date)::date,
  updated_at      timestamptz not null default now()
);
insert into public.settings default values;

create table public.profiles (
  id          uuid primary key references auth.users(id) on delete cascade,
  full_name   text not null default '' check (char_length(full_name) <= 100),
  role        text not null default 'employee' check (role in ('admin', 'employee')),
  start_date  date,                                  -- hiring date (null = tracking start)
  active      boolean not null default false,        -- must be activated by an admin
  rest_days   smallint[] not null default '{}'       -- weekly rest days, ISO: 1 = Monday … 6 = Saturday
              check (rest_days <@ array[1,2,3,4,5,6,7]::smallint[]),
  color       text check (color ~ '^#[0-9a-f]{6}$'),  -- calendar color, chosen by the person
  color_changed_at timestamptz,                      -- max one change per 365 days (except from the dashboard)
  created_at  timestamptz not null default now()
);
create unique index profiles_color_unique on public.profiles (color) where color is not null;

create table public.leave_requests (
  id            bigint generated always as identity primary key,
  employee_id   uuid not null default auth.uid() references public.profiles(id) on delete cascade,
  leave_type    text not null default 'conges_payes'
                check (leave_type in ('conges_payes', 'sans_solde', 'autre')),
  start_date    date not null,
  end_date      date not null,
  start_half    boolean not null default false,   -- true = starts in the afternoon
  end_half      boolean not null default false,   -- true = ends at noon
  days          numeric(5,1) not null default 0 check (days >= 0),
  status       text not null default 'pending'
                check (status in ('pending', 'approved', 'refused', 'cancelled')),
  requested_at  timestamptz not null default now(),
  requested_by  uuid,
  decided_by    uuid references public.profiles(id),
  decided_at    timestamptz,
  decision_note text check (char_length(decision_note) <= 500),
  check (end_date >= start_date),
  check (end_date - start_date <= 62),
  check (not (start_date = end_date and start_half and end_half))
);
create index leave_requests_employee_idx on public.leave_requests (employee_id);
create index leave_requests_status_idx   on public.leave_requests (status);

create table public.balance_adjustments (
  id          bigint generated always as identity primary key,
  employee_id uuid not null references public.profiles(id) on delete cascade,
  days        numeric(5,2) not null check (days <> 0),
  reason      text not null check (char_length(reason) between 1 and 300),
  created_by  uuid references public.profiles(id),
  created_at  timestamptz not null default now()
);
create index balance_adjustments_employee_idx on public.balance_adjustments (employee_id);

create table public.audit_log (
  id         bigint generated always as identity primary key,
  at         timestamptz not null default now(),
  actor      uuid,
  table_name text not null,
  row_id     text,
  action     text not null,
  old_data   jsonb,
  new_data   jsonb
);

-- ---------------------------------------------------------------------
-- 2. Helper functions
-- ---------------------------------------------------------------------

-- Is the caller's own account active?
create or replace function public.is_active_user()
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.profiles where id = auth.uid() and active
  );
$$;

-- Is the caller an active admin who logged in WITH 2FA?
create or replace function public.is_admin()
returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce((auth.jwt() ->> 'aal') = 'aal2', false)
     and exists (
       select 1 from public.profiles
       where id = auth.uid() and role = 'admin' and active
     );
$$;

-- The caller's own profile (used by the UI)
create or replace function public.my_profile()
returns table (id uuid, full_name text, role text, active boolean, rest_days smallint[], color text, color_changed_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select id, full_name, role, active, rest_days, color, color_changed_at from public.profiles where id = auth.uid();
$$;

-- Choose my calendar color: at most once per 365 days.
-- (Only the Supabase dashboard can override this.)
create or replace function public.set_my_color(p_color text)
returns timestamptz language plpgsql security definer set search_path = '' as $$
declare last timestamptz; cur text;
begin
  if auth.uid() is null or not public.is_active_user() then raise exception 'Non autorisé.'; end if;
  p_color := lower(p_color);
  if p_color !~ '^#[0-9a-f]{6}$' then raise exception 'Couleur invalide.'; end if;
  select color, color_changed_at into cur, last from public.profiles where id = auth.uid();
  if cur = p_color then return last; end if;
  if cur is not null and last is not null and last > now() - interval '365 days' then
    raise exception 'Couleur déjà changée cette année. Prochain changement possible le %.',
      to_char((last + interval '365 days') at time zone 'Europe/Paris', 'DD/MM/YYYY');
  end if;
  if exists (select 1 from public.profiles where color = p_color and id <> auth.uid()) then
    raise exception 'Cette couleur est déjà prise par un collègue.';
  end if;
  update public.profiles set color = p_color, color_changed_at = now() where id = auth.uid();
  return now();
end $$;

-- Colors already taken (to grey them out in the picker)
create or replace function public.taken_colors()
returns table (color text)
language sql stable security definer set search_path = '' as $$
  select color from public.profiles where color is not null and id <> auth.uid() and public.is_active_user();
$$;

-- Easter Sunday (Gregorian, anonymous algorithm)
create or replace function public.easter_sunday(y int)
returns date language plpgsql immutable set search_path = '' as $$
declare a int; b int; c int; d int; e int; f int; g int; h int; i int; k int; l int; m int;
begin
  a := y % 19; b := y / 100; c := y % 100; d := b / 4; e := b % 4;
  f := (b + 8) / 25; g := (b - f + 1) / 3; h := (19 * a + b - d - g + 15) % 30;
  i := c / 4; k := c % 4; l := (32 + 2 * e + 2 * i - h - k) % 7;
  m := (a + 11 * h + 22 * l) / 451;
  return make_date(y, (h + l - 7 * m + 114) / 31, ((h + l - 7 * m + 114) % 31) + 1);
end $$;

-- French public holidays (jours fériés, metropolitan France)
create or replace function public.is_fr_holiday(d date)
returns boolean language plpgsql immutable set search_path = '' as $$
declare e date := public.easter_sunday(extract(year from d)::int);
begin
  return to_char(d, 'MM-DD') in ('01-01','05-01','05-08','07-14','08-15','11-01','11-11','12-25')
      or d in (e + 1, e + 39, e + 50);   -- lundi de Pâques, Ascension, lundi de Pentecôte
end $$;

-- Number of leave days between two dates (inclusive), for one person.
-- Never counts: Sundays, public holidays, the person's weekly rest days.
-- Saturdays count only in "jours ouvrables" mode, and only 0.5 (morning) if saturday_half.
-- p_start_half = starts in the afternoon (first day = 0.5)
-- p_end_half   = ends at noon (last day = 0.5)
create or replace function public.count_leave_days(
  p_start date, p_end date,
  p_start_half boolean default false, p_end_half boolean default false,
  p_employee uuid default null)
returns numeric language plpgsql stable security definer set search_path = '' as $$
declare
  emp uuid := coalesce(p_employee, auth.uid());
  rest smallint[];
  total numeric := 0;
  w numeric;
  d date;
begin
  if p_start is null or p_end is null or p_end < p_start then return 0; end if;
  if p_start = p_end and p_start_half and p_end_half then return 0; end if;
  -- an employee may only compute for themselves
  if emp is distinct from auth.uid() and auth.uid() is not null and not public.is_admin() then
    emp := auth.uid();
  end if;
  select coalesce(p.rest_days, '{}') into rest from public.profiles p where p.id = emp;
  rest := coalesce(rest, '{}');

  for d in select g::date from generate_series(p_start, p_end, interval '1 day') g loop
    if extract(isodow from d) = 7
       or (extract(isodow from d) = 6 and not (select count_saturdays from public.settings where id = 1))
       or extract(isodow from d)::smallint = any (rest)
       or public.is_fr_holiday(d) then
      continue;
    end if;
    if extract(isodow from d) = 6 and (select saturday_half from public.settings where id = 1) then
      -- Saturday worked in the morning only: 0.5, or 0 if the leave starts that afternoon
      w := case when d = p_start and p_start_half then 0 else 0.5 end;
    else
      w := 1;
      if d = p_start and p_start_half then w := w - 0.5; end if;
      if d = p_end and p_end_half then w := w - 0.5; end if;
    end if;
    total := total + w;
  end loop;
  return total;
end $$;

-- Half-day slots, used to detect overlaps (morning of a day = 2n, afternoon = 2n+1)
create or replace function public.slot_range(s date, e date, sh boolean, eh boolean)
returns int4range language sql immutable set search_path = '' as $$
  select int4range((s - date '2000-01-01') * 2 + case when sh then 1 else 0 end,
                   (e - date '2000-01-01') * 2 + case when eh then 0 else 1 end, '[]');
$$;

-- ---------------------------------------------------------------------
-- 3. New account => inactive employee profile (role never taken from signup data)
-- ---------------------------------------------------------------------

create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into public.profiles (id, full_name, role, active)
  values (new.id, coalesce(nullif(new.raw_user_meta_data ->> 'full_name', ''), new.email), 'employee', false);
  return new;
end $$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- ---------------------------------------------------------------------
-- 4. Business rules (triggers). Rules apply to app users only;
--    the Supabase dashboard (postgres role) can still fix anything.
-- ---------------------------------------------------------------------

create or replace function public.leave_requests_before_insert()
returns trigger language plpgsql set search_path = '' as $$
begin
  if current_user not in ('authenticated', 'anon') then return new; end if;

  if new.employee_id is distinct from auth.uid() and not public.is_admin() then
    raise exception 'Vous ne pouvez créer une demande que pour vous-même.';
  end if;

  if not exists (select 1 from public.profiles where id = new.employee_id and active) then
    raise exception 'Compte inactif.';
  end if;

  -- Server decides: request date, status, decision fields, day count
  new.requested_at  := now();
  new.requested_by  := auth.uid();
  new.status        := 'pending';
  new.decided_by    := null;
  new.decided_at    := null;
  new.decision_note := null;
  if new.start_date = new.end_date and new.start_half and new.end_half then
    raise exception 'Une demi-journée : choisissez soit le matin, soit l''après-midi.';
  end if;
  new.days := public.count_leave_days(new.start_date, new.end_date, new.start_half, new.end_half, new.employee_id);

  if new.days = 0 then
    raise exception 'Aucun jour décompté dans cette période (dimanches, jours fériés, jours de repos).';
  end if;

  if exists (
    select 1 from public.leave_requests r
    where r.employee_id = new.employee_id
      and r.status in ('pending', 'approved')
      and public.slot_range(r.start_date, r.end_date, r.start_half, r.end_half)
       && public.slot_range(new.start_date, new.end_date, new.start_half, new.end_half)
  ) then
    raise exception 'Cette période chevauche une demande existante.';
  end if;

  return new;
end $$;

create trigger leave_requests_before_insert
  before insert on public.leave_requests
  for each row execute function public.leave_requests_before_insert();


create or replace function public.leave_requests_before_update()
returns trigger language plpgsql set search_path = '' as $$
declare
  me uuid := auth.uid();
  admin boolean := public.is_admin();
begin
  if current_user not in ('authenticated', 'anon') then return new; end if;

  -- These never change after the request is made
  if new.employee_id  is distinct from old.employee_id
  or new.requested_at is distinct from old.requested_at
  or new.requested_by is distinct from old.requested_by
  or new.leave_type   is distinct from old.leave_type
  or new.start_date   is distinct from old.start_date
  or new.end_date     is distinct from old.end_date
  or new.start_half   is distinct from old.start_half
  or new.end_half     is distinct from old.end_half then
    raise exception 'Ces champs ne sont pas modifiables. Annulez et refaites une demande.';
  end if;

  -- Day count correction: admin only, never on own request
  if new.days is distinct from old.days and (not admin or old.employee_id = me) then
    raise exception 'Seul l''autre responsable peut corriger le nombre de jours.';
  end if;

  if not admin then
    new.decision_note := old.decision_note;
  end if;

  if new.status = old.status then
    if not admin then
      raise exception 'Modification non autorisée.';
    end if;
    new.decided_by := old.decided_by;
    new.decided_at := old.decided_at;
    return new;
  end if;

  if old.status = 'pending' and new.status in ('approved', 'refused') then
    if not admin then
      raise exception 'Seul un responsable connecté avec la double authentification peut valider.';
    end if;
    if old.employee_id = me then
      raise exception 'Vous ne pouvez pas valider votre propre demande.';
    end if;
  elsif old.status = 'pending' and new.status = 'cancelled' then
    if old.employee_id <> me and not admin then
      raise exception 'Modification non autorisée.';
    end if;
  elsif old.status = 'approved' and new.status = 'cancelled' then
    if not admin then
      raise exception 'Un congé validé ne peut être annulé que par un responsable.';
    end if;
  else
    raise exception 'Changement de statut non autorisé (% -> %).', old.status, new.status;
  end if;

  new.decided_by := me;
  new.decided_at := now();
  return new;
end $$;

create trigger leave_requests_before_update
  before update on public.leave_requests
  for each row execute function public.leave_requests_before_update();


create or replace function public.balance_adjustments_before_insert()
returns trigger language plpgsql set search_path = '' as $$
begin
  if current_user not in ('authenticated', 'anon') then return new; end if;
  if new.employee_id = auth.uid() then
    raise exception 'Vous ne pouvez pas ajuster votre propre solde.';
  end if;
  new.created_by := auth.uid();
  new.created_at := now();
  return new;
end $$;

create trigger balance_adjustments_before_insert
  before insert on public.balance_adjustments
  for each row execute function public.balance_adjustments_before_insert();


create or replace function public.profiles_before_update()
returns trigger language plpgsql set search_path = '' as $$
begin
  if current_user not in ('authenticated', 'anon') then return new; end if;
  if new.id is distinct from old.id or new.created_at is distinct from old.created_at then
    raise exception 'Modification non autorisée.';
  end if;
  if old.id = auth.uid() and (new.role is distinct from old.role or new.active is distinct from old.active) then
    raise exception 'Vous ne pouvez pas modifier votre propre rôle ou statut.';
  end if;
  if old.id = auth.uid() and new.rest_days is distinct from old.rest_days then
    raise exception 'Vos jours de repos doivent être réglés par l''autre responsable.';
  end if;
  -- Colors change only through set_my_color() (1x/year) or the dashboard
  if new.color is distinct from old.color or new.color_changed_at is distinct from old.color_changed_at then
    raise exception 'La couleur se choisit par chaque personne dans l''onglet Calendrier.';
  end if;
  return new;
end $$;

create trigger profiles_before_update
  before update on public.profiles
  for each row execute function public.profiles_before_update();


create or replace function public.settings_before_update()
returns trigger language plpgsql set search_path = '' as $$
begin
  new.id := 1;
  new.updated_at := now();
  return new;
end $$;

create trigger settings_before_update
  before update on public.settings
  for each row execute function public.settings_before_update();

-- ---------------------------------------------------------------------
-- 5. Audit log (every insert/update/delete on business tables)
-- ---------------------------------------------------------------------

create or replace function public.audit_trigger()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into public.audit_log (actor, table_name, row_id, action, old_data, new_data)
  values (
    auth.uid(),
    tg_table_name,
    case when tg_op = 'DELETE' then (to_jsonb(old) ->> 'id') else (to_jsonb(new) ->> 'id') end,
    tg_op,
    case when tg_op in ('UPDATE', 'DELETE') then to_jsonb(old) end,
    case when tg_op in ('INSERT', 'UPDATE') then to_jsonb(new) end
  );
  return coalesce(new, old);
end $$;

create trigger audit_leave_requests after insert or update or delete on public.leave_requests
  for each row execute function public.audit_trigger();
create trigger audit_balance_adjustments after insert or update or delete on public.balance_adjustments
  for each row execute function public.audit_trigger();
create trigger audit_profiles after insert or update or delete on public.profiles
  for each row execute function public.audit_trigger();
create trigger audit_settings after update on public.settings
  for each row execute function public.audit_trigger();

-- ---------------------------------------------------------------------
-- 6. Read functions used by the app
-- ---------------------------------------------------------------------

-- Balances: admins see everyone, others see only themselves.
create or replace function public.get_balances()
returns table (
  employee_id uuid, full_name text, role text, active boolean, start_date date,
  accrued numeric, adjustments numeric, taken numeric, pending numeric, available numeric
)
language sql stable security definer set search_path = '' as $$
  with s as (select * from public.settings where id = 1),
  p as (
    select pr.*,
           greatest(coalesce(pr.start_date, s.tracking_start), s.tracking_start) as acc_start,
           s.days_per_month
    from public.profiles pr, s
    where pr.id = auth.uid() or public.is_admin()
  ),
  b as (
    select p.id, p.full_name, p.role, p.active, p.start_date,
      case when current_date < p.acc_start then 0
           else (extract(year from age(current_date, p.acc_start)) * 12
               + extract(month from age(current_date, p.acc_start))) * p.days_per_month
      end::numeric as accrued,
      coalesce((select sum(a.days) from public.balance_adjustments a where a.employee_id = p.id), 0) as adjustments,
      coalesce((select sum(r.days) from public.leave_requests r
                where r.employee_id = p.id and r.status = 'approved' and r.leave_type = 'conges_payes'), 0) as taken,
      coalesce((select sum(r.days) from public.leave_requests r
                where r.employee_id = p.id and r.status = 'pending' and r.leave_type = 'conges_payes'), 0) as pending
    from p
  )
  select id, full_name, role, active, start_date,
         round(accrued, 2), adjustments, taken, pending,
         round(accrued + adjustments - taken - pending, 2)
  from b
  order by full_name;
$$;

-- Calendar: everyone sees approved leave (name, color, dates only).
-- Pending requests are visible to managers and to their author.
create or replace function public.calendar_events(p_from date, p_to date)
returns table (employee_id uuid, full_name text, color text, start_date date, end_date date,
               start_half boolean, end_half boolean, status text)
language sql stable security definer set search_path = '' as $$
  select p.id, p.full_name, p.color, r.start_date, r.end_date, r.start_half, r.end_half, r.status
  from public.leave_requests r
  join public.profiles p on p.id = r.employee_id
  where public.is_active_user()
    and r.end_date >= p_from and r.start_date <= p_to
    and (r.status = 'approved'
         or (r.status = 'pending' and (public.is_admin() or r.employee_id = auth.uid())))
  order by r.start_date, p.full_name;
$$;

-- Legend for the calendar: active people and their colors
create or replace function public.calendar_people()
returns table (employee_id uuid, full_name text, color text)
language sql stable security definer set search_path = '' as $$
  select id, full_name, color from public.profiles where active and public.is_active_user() order by full_name;
$$;

-- Names for display (admins only)
create or replace function public.people()
returns table (id uuid, full_name text)
language sql stable security definer set search_path = '' as $$
  select id, full_name from public.profiles where public.is_admin() or id = auth.uid();
$$;

-- Tiny query used by the GitHub "keep-alive" job so the free project never pauses.
create or replace function public.keepalive()
returns int language sql stable security definer set search_path = '' as $$
  select count(*)::int from public.settings;
$$;

-- ---------------------------------------------------------------------
-- 7. Row Level Security
-- ---------------------------------------------------------------------

alter table public.settings            enable row level security;
alter table public.profiles            enable row level security;
alter table public.leave_requests      enable row level security;
alter table public.balance_adjustments enable row level security;
alter table public.audit_log           enable row level security;

create policy settings_read  on public.settings for select to authenticated using (true);
create policy settings_write on public.settings for update to authenticated
  using (public.is_admin()) with check (public.is_admin());

create policy profiles_read  on public.profiles for select to authenticated
  using (id = auth.uid() or public.is_admin());
create policy profiles_write on public.profiles for update to authenticated
  using (public.is_admin()) with check (public.is_admin());

create policy leave_read   on public.leave_requests for select to authenticated
  using (employee_id = auth.uid() or public.is_admin());
create policy leave_insert on public.leave_requests for insert to authenticated
  with check ((employee_id = auth.uid() and public.is_active_user()) or public.is_admin());
create policy leave_update on public.leave_requests for update to authenticated
  using ((employee_id = auth.uid() and public.is_active_user()) or public.is_admin())
  with check ((employee_id = auth.uid() and public.is_active_user()) or public.is_admin());

create policy adj_read   on public.balance_adjustments for select to authenticated
  using (employee_id = auth.uid() or public.is_admin());
create policy adj_insert on public.balance_adjustments for insert to authenticated
  with check (public.is_admin());

create policy audit_read on public.audit_log for select to authenticated
  using (public.is_admin());

-- ---------------------------------------------------------------------
-- 8. Explicit grants (required on new Supabase projects).
--    No delete anywhere: nothing can be erased from the app.
-- ---------------------------------------------------------------------

revoke all on all tables    in schema public from anon, authenticated;
revoke all on all sequences in schema public from anon, authenticated;
revoke execute on all functions in schema public from public, anon, authenticated;

grant usage on schema public to anon, authenticated;

grant select, update            on public.settings            to authenticated;
grant select, update            on public.profiles            to authenticated;
grant select, insert, update    on public.leave_requests      to authenticated;
grant select, insert            on public.balance_adjustments to authenticated;
grant select                    on public.audit_log           to authenticated;

grant execute on function
  public.is_active_user(), public.is_admin(), public.my_profile(),
  public.easter_sunday(int), public.is_fr_holiday(date),
  public.count_leave_days(date, date, boolean, boolean, uuid), public.slot_range(date, date, boolean, boolean),
  public.get_balances(), public.calendar_events(date, date), public.calendar_people(), public.people(),
  public.set_my_color(text), public.taken_colors()
to authenticated;

grant execute on function public.keepalive() to anon, authenticated;
