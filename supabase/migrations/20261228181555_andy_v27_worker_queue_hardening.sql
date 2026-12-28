revoke all on schema net from public,anon,authenticated;
revoke all on all tables in schema net from public,anon,authenticated;
revoke execute on all functions in schema net from public,anon,authenticated;
do $$ begin perform vault.update_secret((select id from vault.secrets where name='andy_push_worker_token'),encode(extensions.gen_random_bytes(32),'hex'));end $$;
