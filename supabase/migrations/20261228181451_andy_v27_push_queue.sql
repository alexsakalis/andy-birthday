
create extension if not exists pg_cron;
create extension if not exists pg_net with schema extensions;
select vault.create_secret(encode(extensions.gen_random_bytes(32),'hex'),'andy_push_worker_token','Dedicated Andy push worker authentication');
create table andy_v2_private.push_config (
 singleton boolean primary key default true check(singleton),
 public_key text not null check(public_key ~ '^[A-Za-z0-9_-]{87}$')
);
create table andy_v2_private.push_devices (
 id uuid primary key,
 user_id uuid not null references auth.users(id),
 endpoint text not null unique,
 subscription jsonb not null,
 active boolean not null default true,
 updated_at timestamptz not null default now()
);
create table andy_v2_private.push_jobs (
 id uuid primary key default gen_random_uuid(),
 user_id uuid not null references auth.users(id),
 device_id uuid not null references andy_v2_private.push_devices(id),
 notification_id uuid references andy_v2_private.notifications(id),
 test boolean not null default false,
 state text not null default 'queued' check(state in ('queued','sending','accepted','failed','expired')),
 attempts integer not null default 0 check(attempts between 0 and 5),
 next_at timestamptz not null default now(),
 lease_until timestamptz,
 last_error text,
 created_at timestamptz not null default now(),
 unique(notification_id,device_id)
);
create index andy_push_due_idx on andy_v2_private.push_jobs(state,next_at);
create index andy_push_user_idx on andy_v2_private.push_jobs(user_id,created_at desc);
create index andy_push_devices_user_idx on andy_v2_private.push_devices(user_id) where active;
alter table andy_v2_private.push_config enable row level security;
alter table andy_v2_private.push_devices enable row level security;
alter table andy_v2_private.push_jobs enable row level security;
revoke all on andy_v2_private.push_config,andy_v2_private.push_devices,andy_v2_private.push_jobs from public,anon,authenticated,service_role;

create function andy_v2_private.enqueue_push() returns trigger language plpgsql security definer set search_path='' as $$
begin
 insert into andy_v2_private.push_jobs(user_id,device_id,notification_id)
 select new.recipient_id,d.id,new.id from andy_v2_private.push_devices d
 where d.user_id=new.recipient_id and d.active and new.book_id='anndrea-birthday'
 and exists(select 1 from andy_v2_private.memberships m where m.book_id=new.book_id and m.user_id=d.user_id and m.active)
 on conflict(notification_id,device_id) do nothing;
 return new;
end $$;
revoke all on function andy_v2_private.enqueue_push() from public,anon,authenticated,service_role;
create trigger andy_enqueue_push after insert on andy_v2_private.notifications for each row execute function andy_v2_private.enqueue_push();

create function andy_v2_private.push_user(p_action text,p_device uuid,p_subscription jsonb default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare actor uuid:=auth.uid(); ep text; pub text; authkey text; exists_device boolean; jid uuid;
begin
 if actor is null or p_device is null or not exists(select 1 from andy_v2_private.memberships where book_id='anndrea-birthday' and user_id=actor and active) then raise exception 'not authorized' using errcode='42501';end if;
 if p_action='status' then
 return jsonb_build_object('publicKey',(select public_key from andy_v2_private.push_config where singleton),
 'subscribed',exists(select 1 from andy_v2_private.push_devices where id=p_device and user_id=actor and active),
 'jobs',coalesce((select jsonb_agg(to_jsonb(x) order by x.created_at desc) from (select id,'push' as channel,test,state,attempts,last_error,created_at from andy_v2_private.push_jobs where user_id=actor order by created_at desc limit 30) x),'[]'::jsonb));
 elsif p_action='subscribe' then
 if not exists(select 1 from andy_v2_private.push_config where singleton) then raise exception 'push not configured' using errcode='22023';end if;
 ep:=p_subscription->>'endpoint'; pub:=p_subscription->'keys'->>'p256dh'; authkey:=p_subscription->'keys'->>'auth';
 if ep is null or length(ep)>2048 or ep !~ '^https://(fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|([a-zA-Z0-9-]+\.)*push\.apple\.com|wns\.windows\.com|([a-zA-Z0-9-]+\.)+notify\.windows\.com)/[^#[:space:]]+$'
 or pub is null or pub !~ '^[A-Za-z0-9_-]{87}$' or authkey is null or authkey !~ '^[A-Za-z0-9_-]{22}$' then raise exception 'invalid push subscription' using errcode='22023';end if;
 -- Serialize registration per account, enforce max active devices; never transfer another account's endpoint.
 perform 1 from andy_v2_private.memberships where book_id='anndrea-birthday' and user_id=actor for update;
 if exists(select 1 from andy_v2_private.push_devices where (id=p_device or endpoint=ep) and user_id<>actor) then raise exception 'device already registered' using errcode='42501';end if;
 if exists(select 1 from andy_v2_private.push_devices where endpoint=ep and id<>p_device) then raise exception 'device already registered' using errcode='22023';end if;
 if (select count(*) from andy_v2_private.push_devices where user_id=actor and active and id<>p_device)>=5 then raise exception 'device limit reached' using errcode='22023';end if;
 insert into andy_v2_private.push_devices(id,user_id,endpoint,subscription)
 values(p_device,actor,ep,jsonb_build_object('endpoint',ep,'keys',jsonb_build_object('p256dh',pub,'auth',authkey)))
 on conflict(id) do update set endpoint=excluded.endpoint,subscription=excluded.subscription,active=true,updated_at=now() where andy_v2_private.push_devices.user_id=actor;
 return jsonb_build_object('ok',true);
 elsif p_action='unsubscribe' then
 update andy_v2_private.push_devices set active=false,updated_at=now() where id=p_device and user_id=actor;
 update andy_v2_private.push_jobs set state='expired',last_error='Device disabled',lease_until=null where device_id=p_device and user_id=actor and state in ('queued','sending');
 return jsonb_build_object('ok',true);
 elsif p_action='test' then
 perform 1 from andy_v2_private.push_devices where id=p_device and user_id=actor and active for update;
 if not found then raise exception 'enable this device first' using errcode='22023';end if;
 if exists(select 1 from andy_v2_private.push_jobs where device_id=p_device and test and created_at>now()-interval '60 seconds') then raise exception 'test already queued recently' using errcode='22023';end if;
 insert into andy_v2_private.push_jobs(user_id,device_id,test) values(actor,p_device,true) returning id into jid;
 return jsonb_build_object('ok',true,'job',jid);
 else raise exception 'unsupported push action' using errcode='22023';end if;
end $$;
revoke all on function andy_v2_private.push_user(text,uuid,jsonb) from public,anon,authenticated,service_role;
grant execute on function andy_v2_private.push_user(text,uuid,jsonb) to authenticated;
create function public.andy_push_user(p_action text,p_device uuid,p_subscription jsonb default null)
returns jsonb language sql security invoker set search_path='' as $$ select andy_v2_private.push_user(p_action,p_device,p_subscription) $$;
revoke all on function public.andy_push_user(text,uuid,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.andy_push_user(text,uuid,jsonb) to authenticated;

create function andy_v2_private.push_worker(p_token text,p_action text,p_data jsonb default '{}'::jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare jwk text; job andy_v2_private.push_jobs%rowtype; lease timestamptz; outcome text; jid uuid;
begin
 if p_token is null or length(p_token)<>64 or not exists(select 1 from vault.decrypted_secrets where name='andy_push_worker_token' and decrypted_secret=p_token) then raise exception 'not authorized' using errcode='42501';end if;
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
end $$;
revoke all on function andy_v2_private.push_worker(text,text,jsonb) from public,anon,authenticated,service_role;
grant execute on function andy_v2_private.push_worker(text,text,jsonb) to service_role;
create function public.andy_push_worker(p_token text,p_action text,p_data jsonb default '{}'::jsonb)
returns jsonb language sql security invoker set search_path='' as $$select andy_v2_private.push_worker(p_token,p_action,p_data)$$;
revoke all on function public.andy_push_worker(text,text,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.andy_push_worker(text,text,jsonb) to service_role;
create function andy_v2_private.kick_push() returns bigint language plpgsql security definer set search_path='' as $$
declare tok text; req bigint;
begin
 if exists(select 1 from andy_v2_private.push_config) and not exists(select 1 from andy_v2_private.push_jobs where (state='queued' and next_at<=now()) or (state='sending' and lease_until<now())) then return null;end if;
 select decrypted_secret into strict tok from vault.decrypted_secrets where name='andy_push_worker_token';
 select net.http_post(url:='https://nohggqcbhwgiocgbdmii.supabase.co/functions/v1/andy-push-worker',headers:=jsonb_build_object('Content-Type','application/json','x-andy-worker',tok),body:='{}'::jsonb,timeout_milliseconds:=45000) into req;
 return req;
end $$;
revoke all on function andy_v2_private.kick_push() from public,anon,authenticated,service_role;

