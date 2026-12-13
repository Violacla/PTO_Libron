\set VERBOSITY terse
-- Run after tests.sql (users exist). E1 = Alice, E2 = Bruno, A1 = Maman, A2 = Papa
\set E1 'set local role authenticated; select set_config(''request.jwt.claims'', ''{"sub":"00000000-0000-0000-0000-0000000000e1","aal":"aal1"}'', true) \\g /dev/null'
\set E2 'set local role authenticated; select set_config(''request.jwt.claims'', ''{"sub":"00000000-0000-0000-0000-0000000000e2","aal":"aal1"}'', true) \\g /dev/null'
\set A1 'set local role authenticated; select set_config(''request.jwt.claims'', ''{"sub":"00000000-0000-0000-0000-0000000000a1","aal":"aal2"}'', true) \\g /dev/null'

\echo ==== F1 admin sets Alice rest day = Monday (ok); admin sets OWN rest day (expect ERROR)
begin; :A1
update profiles set rest_days='{1}' where id='00000000-0000-0000-0000-0000000000e1' returning full_name, rest_days;
commit;
begin; :A1
update profiles set rest_days='{3}' where id='00000000-0000-0000-0000-0000000000a1';
rollback;

\echo ==== F2 counting for Alice, Mon 2027-03-01 .. Sat 03-06 (ouvrables, Monday = rest): expect 5
begin; :E1
select count_leave_days('2027-03-01','2027-03-06') as full_week,
       count_leave_days('2027-03-01','2027-03-06', true, false) as monday_pm_start_still_5,
       count_leave_days('2027-03-02','2027-03-06', true, false) as tue_pm_start_4_5,
       count_leave_days('2027-03-03','2027-03-03', false, true) as wed_morning_0_5,
       count_leave_days('2027-03-03','2027-03-03', true, true) as both_halves_0;
\echo ==== F3 Alice computing for Bruno gets her own rest days (no Monday rest for Bruno would be 6): expect 5
select count_leave_days('2027-03-01','2027-03-06', false, false, '00000000-0000-0000-0000-0000000000e2') as forced_self;
rollback;

\echo ==== F4 half-day requests: Wed morning ok, Wed afternoon ok, Wed morning again (expect ERROR overlap)
begin; :E2
insert into leave_requests(start_date,end_date,end_half) values ('2027-03-10','2027-03-10',true) returning days, start_half, end_half;
insert into leave_requests(start_date,end_date,start_half) values ('2027-03-10','2027-03-10',true) returning days, start_half, end_half;
commit;
begin; :E2
insert into leave_requests(start_date,end_date,end_half) values ('2027-03-10','2027-03-10',true);
rollback;
\echo ==== F5 single day with both halves (expect ERROR)
begin; :E2
insert into leave_requests(start_date,end_date,start_half,end_half) values ('2027-03-17','2027-03-17',true,true);
rollback;
\echo ==== F6 request only on Alice rest day Monday (expect ERROR 0 days)
begin; :E1
insert into leave_requests(start_date,end_date) values ('2027-03-08','2027-03-08');
rollback;

\echo ==== F7 colors: Alice picks (ok), changes again (expect ERROR once/year)
begin; :E1
select set_my_color('#1D6C94') is not null as ok;
commit;
begin; :E1
select set_my_color('#e57f7a');
rollback;
\echo ==== F8 Bruno picks Alice color (expect ERROR taken); picks another (ok); sees taken list
begin; :E2
select set_my_color('#1d6c94');
rollback;
begin; :E2
select set_my_color('#7d2ae8') is not null as ok; select * from taken_colors();
commit;
\echo ==== F9 Alice writes color directly (expect UPDATE 0 - no policy) / admin changes Alice color (expect ERROR)
begin; :E1
update profiles set color='#000000', color_changed_at=null where id='00000000-0000-0000-0000-0000000000e1';
rollback;
begin; :A1
update profiles set color='#000000' where id='00000000-0000-0000-0000-0000000000e1';
rollback;
\echo ==== F10 dashboard (postgres) override: reset Alice change date, then she can change (ok)
update profiles set color_changed_at = now() - interval '2 years' where full_name='Alice';
begin; :E1
select set_my_color('#e57f7a') is not null as ok_after_override;
commit;

\echo ==== F11 calendar: Bruno sees approved of others + own pending, not others pending
begin; :E1
insert into leave_requests(start_date,end_date) values ('2027-03-23','2027-03-24');
commit;
begin; :E2
select full_name, color, start_date, start_half, end_half, status from calendar_events('2027-01-01','2027-12-31');
rollback;
\echo ==== F12 calendar for admin: includes Alice pending
begin; :A1
select full_name, start_date, status from calendar_events('2027-03-20','2027-03-31');
rollback;
