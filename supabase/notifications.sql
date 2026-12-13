-- =====================================================================
--  Congés Pharmacie — email notifications (run AFTER schema.sql)
--
--  * New request          -> email to the managers (not to the requester)
--  * Approved / refused   -> email to the employee
--  * Approved leave cancelled by a manager -> email to the employee
--
--  Emails go through Brevo's API. The API key is kept encrypted in
--  Supabase Vault. If anything goes wrong with email, the leave request
--  itself still works: email errors never block the app.
-- =====================================================================

create extension if not exists pg_net with schema extensions;

-- Private schema: never exposed to the web API
create schema if not exists private;
revoke all on schema private from public, anon, authenticated;

-- Escape text for HTML (names / notes typed by users)
create or replace function private.h(t text)
returns text language sql immutable set search_path = '' as $$
  select replace(replace(replace(replace(coalesce(t, ''), '&', '&amp;'), '<', '&lt;'), '>', '&gt;'), '"', '&quot;');
$$;

create or replace function private.fmt_period(s date, e date, sh boolean default false, eh boolean default false)
returns text language sql immutable set search_path = '' as $$
  select case
    when s = e then 'le ' || to_char(s, 'DD/MM/YYYY')
                    || case when sh then ' (après-midi)' when eh then ' (matin)' else '' end
    else 'du ' || to_char(s, 'DD/MM/YYYY') || case when sh then ' (après-midi)' else '' end
      || ' au ' || to_char(e, 'DD/MM/YYYY') || case when eh then ' (midi)' else '' end
  end;
$$;

create or replace function private.secret(n text)
returns text language sql stable security definer set search_path = '' as $$
  select decrypted_secret from vault.decrypted_secrets where name = n limit 1;
$$;

-- Send one email via Brevo. p_to = [{"email": "...", "name": "..."}]
create or replace function private.send_mail(p_to jsonb, p_subject text, p_body_html text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  api_key text := private.secret('brevo_api_key');
  sender  text := private.secret('mail_from');
  app_url text := coalesce(private.secret('app_url'), '');
begin
  if api_key is null or sender is null or p_to is null or jsonb_array_length(p_to) = 0 then
    return;  -- email not configured yet: silently skip
  end if;
  perform net.http_post(
    url     := 'https://api.brevo.com/v3/smtp/email',
    headers := jsonb_build_object('api-key', api_key, 'Content-Type', 'application/json', 'accept', 'application/json'),
    body    := jsonb_build_object(
      'sender',  jsonb_build_object('email', sender, 'name', 'Congés Pharmacie'),
      'to',      p_to,
      'subject', p_subject,
      'htmlContent',
        '<div style="font-family:Arial,sans-serif;font-size:15px;color:#1d2a26;max-width:560px">'
        || p_body_html
        || case when app_url <> '' then
             '<p style="margin-top:24px"><a href="' || private.h(app_url) || '" '
             || 'style="background:#0f7a5c;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none">'
             || 'Ouvrir l''application</a></p>' else '' end
        || '<p style="color:#66756f;font-size:12px;margin-top:24px">Message automatique — ne pas répondre.</p></div>'
    )
  );
exception when others then
  raise warning 'Email non envoyé : %', sqlerrm;
end $$;

-- The trigger
create or replace function private.notify_leave()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  emp_name   text;
  emp_email  text;
  dec_name   text;
  recipients jsonb;
  what       text;
  type_label text := case new.leave_type when 'conges_payes' then 'Congés payés'
                                         when 'sans_solde' then 'Sans solde' else 'Autre absence' end;
  details    text;
begin
  select p.full_name, u.email into emp_name, emp_email
  from public.profiles p join auth.users u on u.id = p.id
  where p.id = new.employee_id;

  details := '<p><b>' || private.h(private.fmt_period(new.start_date, new.end_date, new.start_half, new.end_half)) || '</b> — '
          || replace(trim_scale(new.days)::text, '.', ',') || ' jour(s), ' || type_label || '</p>';

  -- 1. New request -> managers (except the requester)
  if tg_op = 'INSERT' then
    select coalesce(jsonb_agg(jsonb_build_object('email', u.email, 'name', p.full_name)), '[]'::jsonb)
      into recipients
    from public.profiles p join auth.users u on u.id = p.id
    where p.role = 'admin' and p.active and p.id <> new.employee_id and u.email is not null;

    perform private.send_mail(
      recipients,
      'Demande de congés : ' || emp_name || ' (' || private.fmt_period(new.start_date, new.end_date, new.start_half, new.end_half) || ')',
      '<p><b>' || private.h(emp_name) || '</b> demande un congé :</p>' || details
      || '<p style="color:#66756f">Demandé le ' || to_char(new.requested_at at time zone 'Europe/Paris', 'DD/MM/YYYY à HH24:MI') || '</p>'
      || '<p>Merci de valider ou refuser la demande dans l''application.</p>'
    );
    return new;
  end if;

  -- 2. Decision -> employee
  if new.status is distinct from old.status
     and (new.status in ('approved', 'refused')
          or (old.status = 'approved' and new.status = 'cancelled' and new.decided_by is distinct from new.employee_id)) then

    select full_name into dec_name from public.profiles where id = new.decided_by;
    what := case new.status when 'approved' then 'validé' when 'refused' then 'refusé' else 'annulé' end;

    perform private.send_mail(
      jsonb_build_array(jsonb_build_object('email', emp_email, 'name', emp_name)),
      'Votre congé est ' || what || ' (' || private.fmt_period(new.start_date, new.end_date, new.start_half, new.end_half) || ')',
      '<p>Bonjour ' || private.h(emp_name) || ',</p>'
      || '<p>Votre demande a été <b>' || what || 'e</b>'
      || case when dec_name is not null then ' par ' || private.h(dec_name) else '' end || ' :</p>'
      || details
      || case when new.decision_note is not null then '<p>Note : « ' || private.h(new.decision_note) || ' »</p>' else '' end
    );
  end if;
  return new;
exception when others then
  raise warning 'Notification ignorée : %', sqlerrm;
  return new;
end $$;

drop trigger if exists leave_requests_notify on public.leave_requests;
create trigger leave_requests_notify
  after insert or update on public.leave_requests
  for each row execute function private.notify_leave();

revoke execute on all functions in schema private from public, anon, authenticated;
