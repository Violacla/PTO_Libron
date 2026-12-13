\set VERBOSITY terse
begin; set local role authenticated; select set_config('request.jwt.claims','{"sub":"00000000-0000-0000-0000-0000000000e2","aal":"aal1"}',true) \g /dev/null
\echo Bruno (no rest day). Mon 2027-03-01 .. Sat 03-06: expect 5.5
select count_leave_days('2027-03-01','2027-03-06') as mon_sat,
\echo Sat alone: 0.5 | Sat afternoon only: 0 | Sat morning (end_half): 0.5 | Fri pm -> Sat: 1 | Mon..next Mon (2 weeks span): 5.5+1=6.5
       count_leave_days('2027-03-06','2027-03-06') as sat,
       count_leave_days('2027-03-06','2027-03-06', true, false) as sat_pm,
       count_leave_days('2027-03-06','2027-03-06', false, true) as sat_am,
       count_leave_days('2027-03-05','2027-03-06', true, false) as fri_pm_to_sat,
       count_leave_days('2027-03-01','2027-03-08') as mon_to_mon;
rollback;
\echo ouvrés mode: Saturday not counted -> Mon..Sat = 5
update settings set count_saturdays=false;
begin; set local role authenticated; select set_config('request.jwt.claims','{"sub":"00000000-0000-0000-0000-0000000000e2","aal":"aal1"}',true) \g /dev/null
select count_leave_days('2027-03-01','2027-03-06') as ouvres;
rollback;
update settings set count_saturdays=true;
\echo Saturday-afternoon-only request rejected (0 days) - expect ERROR
begin; set local role authenticated; select set_config('request.jwt.claims','{"sub":"00000000-0000-0000-0000-0000000000e2","aal":"aal1"}',true) \g /dev/null
insert into leave_requests(start_date,end_date,start_half) values ('2027-03-13','2027-03-13',true);
rollback;
