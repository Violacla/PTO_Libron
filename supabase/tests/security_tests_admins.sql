\set VERBOSITY terse
begin; set local role authenticated; select set_config('request.jwt.claims','{"sub":"00000000-0000-0000-0000-0000000000a1","aal":"aal2"}',true) \g /dev/null
\echo -- A1 approves own (expect ERROR)
update leave_requests set status='approved' where employee_id='00000000-0000-0000-0000-0000000000a1';
rollback;
begin; set local role authenticated; select set_config('request.jwt.claims','{"sub":"00000000-0000-0000-0000-0000000000a1","aal":"aal2"}',true) \g /dev/null
\echo -- A1 corrects own day count (expect ERROR)
update leave_requests set days=1 where employee_id='00000000-0000-0000-0000-0000000000a1';
rollback;
begin; set local role authenticated; select set_config('request.jwt.claims','{"sub":"00000000-0000-0000-0000-0000000000a2","aal":"aal2"}',true) \g /dev/null
\echo -- A2 approves A1 (expect approved)
update leave_requests set status='approved' where employee_id='00000000-0000-0000-0000-0000000000a1' returning status, decided_by;
\echo -- A2 sees all balances (expect 5 rows)
select full_name, role, active, available from get_balances();
commit;
