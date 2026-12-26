-- Timeline events written before this fix stored `detail` as a JSON string instead of a
-- JSON object: the server called JSON.stringify and the database driver encoded the
-- result a second time. The console then could not read fields such as the write's date.
-- This turns those strings back into objects. It changes no content and is safe to re-run.
update ndr.events
set detail = (detail #>> '{}')::jsonb
where jsonb_typeof(detail) = 'string';
