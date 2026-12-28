CREATE OR REPLACE FUNCTION andy_v2_private.push_worker(p_token text, p_action text, p_data jsonb DEFAULT '{}'::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare jwk text; job andy_v2_private.push_jobs%rowtype; lease timestamptz; outcome text; jid uuid;
begin
 if p_token is null or length(p_token)<>64 or not exists(select 1 from vault.decrypted_secrets where name='andy_push_worker_token' and decrypted_secret=p_token and updated_at>now()-interval '90 seconds') then raise exception 'not authorized' using errcode='42501';end if;
 if p_action='config' then
 select decrypted_secret into jwk from vault.decrypted_secrets where name='andy_push_vapid_jwk';
 return jsonb_build_object('jwk',jwk::jsonb);
 elsif p_action='init' then
 perform pg_advisory_xact_lock(8927143001);
 if not exists(select 1 from andy_v2_private.push_config where singleton) then
 if jsonb_typeof(p_data->'jwk')<>'object' or length(p_data->'jwk'->>'d')<>43 or p_data->>'publicKey' !~ '^[A-Za-z0-9_-]{87}$' then raise exception 'invalid VAPID key';end if;
 perform vault.create_secret((p_data->'jwk')::text,'andy_push_vapid_jwk','Andy Web Push VAPID signing key');
 insert into andy_v2_private.push_config(public_key) values(p_data->>'publicKey');
 end if;
 return jsonb_build_object('ok',true);
 elsif p_action='claim' then
 update andy_v2_private.push_jobs j set state='expired',last_error='Device disabled or message expired',lease_until=null
 where state in ('queued','sending') and (created_at<now()-interval '1 day' or attempts>=5 and (lease_until is null or lease_until<now())
 or not exists(select 1 from andy_v2_private.push_devices d join andy_v2_private.memberships m on m.user_id=d.user_id and m.book_id='anndrea-birthday' and m.active where d.id=j.device_id and d.active and d.user_id=j.user_id));
 select * into job from andy_v2_private.push_jobs j where j.attempts<5 and j.next_at<=now() and (j.state='queued' or j.state='sending' and j.lease_until<now()) order by j.next_at,j.created_at limit 1 for update skip locked;
 if not found then return null;end if;
 update andy_v2_private.push_jobs set state='sending',attempts=attempts+1,lease_until=now()+interval '90 seconds' where id=job.id returning lease_until into lease;
 return jsonb_build_object('id',job.id,'lease',lease,'attempts',job.attempts+1,'subscription',(select subscription from andy_v2_private.push_devices where id=job.device_id and active));
 elsif p_action='finish' then
 jid:=(p_data->>'id')::uuid;outcome:=p_data->>'outcome';
 if outcome not in ('accepted','expired','retry','failed') then raise exception 'invalid outcome';end if;
 select * into job from andy_v2_private.push_jobs where id=jid and state='sending' and lease_until=(p_data->>'lease')::timestamptz for update;
 if not found then return jsonb_build_object('ok',false);end if;
 if outcome='expired' then
 update andy_v2_private.push_devices set active=false where id=job.device_id;
 update andy_v2_private.push_jobs set state='expired',last_error='Subscription expired',lease_until=null where device_id=job.device_id and state in ('queued','sending');
 else
 update andy_v2_private.push_jobs set state=case when outcome='retry' and attempts<5 then 'queued' when outcome='retry' then 'failed' else outcome end,
 lease_until=null,next_at=now()+make_interval(secs=>60*attempts*attempts),
 last_error=case when outcome='accepted' then null when outcome='retry' then 'Temporary provider failure' else 'Provider rejected subscription' end where id=jid;
 end if;
 return jsonb_build_object('ok',true);
 else raise exception 'invalid worker command';end if;
end $function$
;
create or replace function andy_v2_private.kick_push() returns bigint language plpgsql security definer set search_path='' as $$
declare tok text; req bigint;
begin
 if not pg_try_advisory_xact_lock(8927143002) then return null;end if;
 if exists(select 1 from andy_v2_private.push_config) and not exists(select 1 from andy_v2_private.push_jobs where (state='queued' and next_at<=now()) or (state='sending' and lease_until<now())) then return null;end if;
 tok:=encode(extensions.gen_random_bytes(32),'hex');
 perform vault.update_secret((select id from vault.secrets where name='andy_push_worker_token'),tok);
 select net.http_post(url:='https://nohggqcbhwgiocgbdmii.supabase.co/functions/v1/andy-push-worker',headers:=jsonb_build_object('Content-Type','application/json','x-andy-worker',tok),body:='{}'::jsonb,timeout_milliseconds:=45000) into req;
 return req;
end $$;
revoke all on function andy_v2_private.kick_push() from public,anon,authenticated,service_role;
revoke all on function andy_v2_private.push_worker(text,text,jsonb) from public,anon,authenticated;
grant execute on function andy_v2_private.push_worker(text,text,jsonb) to service_role;
select cron.schedule('andy-push-delivery','* * * * *','select andy_v2_private.kick_push()');
