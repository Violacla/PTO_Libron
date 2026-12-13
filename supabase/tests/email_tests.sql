\set VERBOSITY terse
\echo ---- M0 not configured: request still works, no mail
begin; set local role authenticated; select set_config('request.jwt.claims','{"sub":"00000000-0000-0000-0000-0000000000e2","aal":"aal1"}',true) \g /dev/null
insert into leave_requests(start_date,end_date) values ('2027-06-07','2027-06-08') returning id, status;
commit;
select count(*) as mails_sent from net.sent;
insert into vault.secrets values ('brevo_api_key','xkeysib-TEST'),('mail_from','pharmacie@example.fr'),('app_url','https://x.github.io/conges/');
\echo ---- M1 employee Bruno requests (comment with HTML) -> mail to both parents
begin; set local role authenticated; select set_config('request.jwt.claims','{"sub":"00000000-0000-0000-0000-0000000000e2","aal":"aal1"}',true) \g /dev/null
insert into leave_requests(start_date,end_date,end_half) values ('2027-07-05','2027-07-10',true) returning id;
commit;
\echo ---- M2 Maman (admin) requests -> mail only to Papa
begin; set local role authenticated; select set_config('request.jwt.claims','{"sub":"00000000-0000-0000-0000-0000000000a1","aal":"aal2"}',true) \g /dev/null
insert into leave_requests(start_date,end_date) values ('2027-08-02','2027-08-02');
commit;
\echo ---- M3 Papa approves Bruno -> mail to Bruno
begin; set local role authenticated; select set_config('request.jwt.claims','{"sub":"00000000-0000-0000-0000-0000000000a2","aal":"aal2"}',true) \g /dev/null
update leave_requests set status='approved', decision_note='Bonnes vacances' where start_date='2027-07-05';
commit;
\echo ---- M4 Bruno cancels his own pending -> no mail
begin; set local role authenticated; select set_config('request.jwt.claims','{"sub":"00000000-0000-0000-0000-0000000000e2","aal":"aal1"}',true) \g /dev/null
update leave_requests set status='cancelled' where start_date='2027-06-07';
commit;
\echo ---- M5 broken net (simulate failure) -> request still saved
alter function net.http_post(text,jsonb,jsonb,jsonb,int) rename to http_post_x;
begin; set local role authenticated; select set_config('request.jwt.claims','{"sub":"00000000-0000-0000-0000-0000000000e2","aal":"aal1"}',true) \g /dev/null
insert into leave_requests(start_date,end_date) values ('2027-09-06','2027-09-06') returning id, status;
commit;
alter function net.http_post_x(text,jsonb,jsonb,jsonb,int) rename to http_post;
\echo ---- M6 employee cannot call private functions (expect ERROR)
begin; set local role authenticated; select set_config('request.jwt.claims','{"sub":"00000000-0000-0000-0000-0000000000e2","aal":"aal1"}',true) \g /dev/null
select private.secret('brevo_api_key');
rollback;
\echo ---- RESULT: mails
select id, body->'to' as to_, body->>'subject' as subject from net.sent order by id;
\echo ---- HTML of mail 1 and 3
select body->>'htmlContent' from net.sent where id in (1,3) order by id;
