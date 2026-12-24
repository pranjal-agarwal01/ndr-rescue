-- The server connects as this role. It can read and write rows in schema ndr and
-- nothing else. Run once per database, replacing the password placeholder.
--
--   create role ndr_app login password '<generated>';
--
grant usage on schema ndr to ndr_app;
grant select, insert, update, delete on all tables in schema ndr to ndr_app;
grant usage, select on all sequences in schema ndr to ndr_app;
grant execute on function ndr.take_token(text, double precision, double precision) to ndr_app;
alter default privileges in schema ndr grant select, insert, update, delete on tables to ndr_app;
alter default privileges in schema ndr grant usage, select on sequences to ndr_app;
alter role ndr_app set search_path = ndr;
revoke all on schema ndr from anon, authenticated;
