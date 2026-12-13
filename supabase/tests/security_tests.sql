\set ON_ERROR_STOP 0
\set VERBOSITY terse
-- Users: A1, A2 = parents (admins), E1, E2 = employees, X = stranger who signed up
insert into auth.users(id, email, raw_user_meta_data) values
 ('00000000-0000-0000-0000-0000000000a1','mum@x.fr','{"full_name":"Maman"}'),
 ('00000000-0000-0000-0000-0000000000a2','dad@x.fr','{"full_name":"Papa"}'),
 ('00000000-0000-0000-0000-0000000000e1','e1@x.fr','{"full_name":"Alice"}'),
 ('00000000-0000-0000-0000-0000000000e2','e2@x.fr','{"full_name":"Bruno"}'),
 ('00000000-0000-0000-0000-0000000000ff','x@x.fr','{"full_name":"Intrus"}');
-- Bootstrap (as dashboard / postgres)
update profiles set role='admin', active=true where full_name in ('Maman','Papa');
update profiles set active=true where full_name in ('Alice','Bruno');
update settings set tracking_start = date_trunc('month', current_date - interval '3 months');

\echo ---- T1 holidays: 2027 Easter = 28 March
select easter_sunday(2027) as easter_2027, is_fr_holiday('2027-05-06') as ascension_2027;
\echo ---- T2 days count Mon 2027-01-04 .. Sun 2027-01-10 (ouvrables -> 6)
select count_leave_days('2027-01-04','2027-01-10');

-- helper macros
\set E1 'set local role authenticated; select set_config(''request.jwt.claims'', ''{"sub":"00000000-0000-0000-0000-0000000000e1","aal":"aal1"}'', true);'
\set A1_1 'set local role authenticated; select set_config(''request.jwt.claims'', ''{"sub":"00000000-0000-0000-0000-0000000000a1","aal":"aal1"}'', true);'
\set A1 'set local role authenticated; select set_config(''request.jwt.claims'', ''{"sub":"00000000-0000-0000-0000-0000000000a1","aal":"aal2"}'', true);'
\set A2 'set local role authenticated; select set_config(''request.jwt.claims'', ''{"sub":"00000000-0000-0000-0000-0000000000a2","aal":"aal2"}'', true);'
\set X 'set local role authenticated; select set_config(''request.jwt.claims'', ''{"sub":"00000000-0000-0000-0000-0000000000ff","aal":"aal1"}'', true);'
\set ANON 'set local role anon; select set_config(''request.jwt.claims'', '''', true);'

\echo ---- T3 employee creates request with forged date/status -> server overrides (expect pending, today, 5 days)
begin; :E1
insert into leave_requests(start_date,end_date,status,requested_at,days) values ('2027-01-04','2027-01-08','approved','2020-01-01',99)
returning id, status, requested_at::date = current_date as today, days;
commit;

\echo ---- T4 employee tries to approve own request (expect ERROR)
begin; :E1
update leave_requests set status='approved' where id=1;
rollback;

\echo ---- T5 employee changes dates (expect ERROR)
begin; :E1
update leave_requests set end_date='2027-01-20' where id=1;
rollback;

\echo ---- T6 admin WITHOUT 2FA approves (expect 0 rows visible -> UPDATE 0)
begin; :A1_1
update leave_requests set status='approved' where id=1;
rollback;

\echo ---- T7 employee requests for someone else (expect ERROR)
begin; :E1
insert into leave_requests(employee_id,start_date,end_date) values ('00000000-0000-0000-0000-0000000000e2','2027-02-01','2027-02-02');
rollback;

\echo ---- T8 overlap (expect ERROR)
begin; :E1
insert into leave_requests(start_date,end_date) values ('2027-01-07','2027-01-12');
rollback;

\echo ---- T9 employee E1 cannot see others / admin tables (expect 0,0,0 rows; E2 none)
begin; :E1
select (select count(*) from profiles) as profiles_seen, (select count(*) from audit_log) as audit_seen,
       (select count(*) from get_balances()) as balances_seen;
rollback;

\echo ---- T10 stranger signup (inactive) cannot create request (expect ERROR)
begin; :X
insert into leave_requests(start_date,end_date) values ('2027-03-01','2027-03-02');
rollback;

\echo ---- T11 anon can do nothing but keepalive (expect ERROR then 1)
begin; :ANON
select count(*) from leave_requests;
rollback;
begin; :ANON
select keepalive();
rollback;

\echo ---- T12 admin with 2FA approves employee request (expect approved, decided_by a1)
begin; :A1
update leave_requests set status='approved', decision_note='OK' where id=1 returning status, decided_by, decided_at is not null as stamped;
commit;

\echo ---- T13 admin A1 creates own request, then tries to approve it (expect ERROR), A2 approves (ok)
begin; :A1
insert into leave_requests(start_date,end_date) values ('2027-04-05','2027-04-09') returning id, days;
commit;
begin; :A1
update leave_requests set status='approved' where id=2;
rollback;
begin; :A2
update leave_requests set status='approved' where id=2 returning id, status;
commit;

\echo ---- T14 admin adjusts own balance (expect ERROR) / other (ok)
begin; :A1
insert into balance_adjustments(employee_id,days,reason) values ('00000000-0000-0000-0000-0000000000a1',10,'test');
rollback;
begin; :A1
insert into balance_adjustments(employee_id,days,reason) values ('00000000-0000-0000-0000-0000000000e1',12.5,'Solde au démarrage') returning days, created_by;
commit;

\echo ---- T15 admin promotes self / deactivates self (expect ERROR)
begin; :A1
update profiles set active=false where id='00000000-0000-0000-0000-0000000000a1';
rollback;

\echo ---- T16 employee cancels own APPROVED leave (expect ERROR), employee cannot delete (expect ERROR)
begin; :E1
update leave_requests set status='cancelled' where id=1;
rollback;
begin; :E1
delete from leave_requests where id=1;
rollback;

\echo ---- T17 employee E1 balance: accrued 3 months*2.5=7.5 + 12.5 - 5 taken = 15
begin; :E1
select full_name, accrued, adjustments, taken, pending, available from get_balances();
rollback;

\echo ---- T18 employee E1 sets own role admin (expect UPDATE 0: no policy)
begin; :E1
update profiles set role='admin' where id='00000000-0000-0000-0000-0000000000e1';
rollback;

\echo ---- T19 team view for employee (names + dates only)
begin; :E1
select full_name, start_date, end_date, status from calendar_events('2027-01-01','2027-12-31');
rollback;

\echo ---- T20 audit log rows
select table_name, action, actor from audit_log order by id;
