-- stubs for pg_net + vault
create schema extensions; create schema net; create schema vault;
create table net.sent (id bigserial, url text, headers jsonb, body jsonb);
create function net.http_post(url text, body jsonb default '{}', params jsonb default '{}', headers jsonb default '{}', timeout_milliseconds int default 5000)
returns bigint language sql as $$ insert into net.sent(url,headers,body) values (url,headers,body) returning id $$;
create table vault.secrets (name text, decrypted_secret text);
create view vault.decrypted_secrets as select * from vault.secrets;
revoke all on schema net, vault from public;
