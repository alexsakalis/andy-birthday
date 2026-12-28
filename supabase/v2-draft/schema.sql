-- V2 DEVELOPMENT DRAFT. DO NOT APPLY TO PRODUCTION.
-- Rehearse on isolated local Supabase; generate a versioned migration via CLI only after tests.
-- Existing coupon_book_state is intentionally untouched.
begin;
create schema if not exists andy_v2_private;
revoke all on schema andy_v2_private from public, anon, authenticated;
grant usage on schema andy_v2_private to authenticated, service_role;

create table andy_v2_private.books (
  id text primary key,
  name text not null,
  created_at timestamptz not null default now()
);
create table andy_v2_private.memberships (
  book_id text not null references andy_v2_private.books(id),
  user_id uuid not null references auth.users(id),
  role text not null check (role in ('admin','recipient')),
  active boolean not null default true,
  display_name text not null,
  welcome_opened boolean not null default false,
  secret_discovered boolean not null default false,
  music_enabled boolean not null default false,
  primary key (book_id,user_id)
);
create unique index one_active_recipient on andy_v2_private.memberships(book_id)
  where role='recipient' and active;
create table andy_v2_private.coupons (
  book_id text not null references andy_v2_private.books(id),
  id text not null,
  definition jsonb not null check (jsonb_typeof(definition)='object'),
  max_uses integer not null check (max_uses between 1 and 10000),
  sort_order integer not null default 0,
  archived boolean not null default false,
  hidden boolean not null default false,
  secret boolean not null default false,
  requires_wish boolean not null default false,
  expires_at timestamptz,
  primary key (book_id,id)
);
create table andy_v2_private.requests (
  id uuid primary key default gen_random_uuid(),
  book_id text not null references andy_v2_private.books(id),
  coupon_id text,
  recipient_id uuid,
  kind text not null check (kind in ('coupon','wish')),
  coupon_snapshot jsonb,
  note text,
  -- Imported events may have unknown historical actor/time/status.
  redeemed_at timestamptz,
  status text check (status in ('pending','acknowledged','planned','completed','cancelled')),
  planned_at timestamptz,
  legacy_key text,
  legacy_payload jsonb,
  foreign key (book_id,coupon_id) references andy_v2_private.coupons(book_id,id),
  foreign key (book_id,recipient_id) references andy_v2_private.memberships(book_id,user_id),
  unique (book_id,legacy_key),
  check ((kind='coupon' and coupon_id is not null and coupon_snapshot is not null)
      or (kind='wish' and coupon_id is null)),
  check (legacy_key is not null or (recipient_id is not null and redeemed_at is not null and status is not null))
);
create index requests_book_coupon_status on andy_v2_private.requests(book_id,coupon_id,status);
create index requests_book_recipient on andy_v2_private.requests(book_id,recipient_id,redeemed_at desc);
create table andy_v2_private.status_history (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null references andy_v2_private.requests(id),
  actor_id uuid not null references auth.users(id),
  previous_status text,
  new_status text not null check (new_status in ('pending','acknowledged','planned','completed','cancelled')),
  planned_at timestamptz,
  occurred_at timestamptz not null default now()
);
create index history_request_idx on andy_v2_private.status_history(request_id,occurred_at);
create table andy_v2_private.notifications (
  id uuid primary key default gen_random_uuid(),
  book_id text not null references andy_v2_private.books(id),
  recipient_id uuid not null,
  request_id uuid not null references andy_v2_private.requests(id),
  event_id uuid not null references andy_v2_private.status_history(id),
  event_type text not null check (event_type in ('redeemed','wish_submitted','cancelled','acknowledged','planned','completed')),
  created_at timestamptz not null default now(),
  read_at timestamptz,
  foreign key (book_id,recipient_id) references andy_v2_private.memberships(book_id,user_id),
  unique (recipient_id,event_id)
);
create index notifications_recipient_idx on andy_v2_private.notifications(book_id,recipient_id,read_at,created_at desc);
create table andy_v2_private.notification_preferences (
  book_id text not null,
  user_id uuid not null,
  email_enabled boolean not null default false,
  push_enabled boolean not null default false,
  primary key (book_id,user_id),
  foreign key (book_id,user_id) references andy_v2_private.memberships(book_id,user_id)
);
create table andy_v2_private.delivery_outbox (
  notification_id uuid not null references andy_v2_private.notifications(id),
  channel text not null check (channel in ('email','push')),
  status text not null default 'queued' check (status in ('queued','processing','sent','failed')),
  attempts integer not null default 0 check (attempts>=0),
  next_attempt_at timestamptz not null default now(),
  lease_until timestamptz,
  delivered_at timestamptz,
  primary key (notification_id,channel)
);
create index delivery_due_idx on andy_v2_private.delivery_outbox(status,next_attempt_at);
create table andy_v2_private.commands (
  book_id text not null,
  actor_id uuid not null,
  request_key uuid not null,
  action text not null,
  payload jsonb not null,
  result jsonb not null,
  created_at timestamptz not null default now(),
  primary key (book_id,actor_id,request_key),
  foreign key (book_id,actor_id) references andy_v2_private.memberships(book_id,user_id)
);
create table andy_v2_private.legacy_snapshots (
  source_book_id text primary key,
  original_row jsonb not null,
  captured_at timestamptz not null default now()
);
-- No direct browser table privileges. RLS denies direct user access as defense in depth.
do $$
declare t text;
begin
  foreach t in array array['books','memberships','coupons','requests','status_history','notifications','notification_preferences','delivery_outbox','commands','legacy_snapshots'] loop
    execute format('alter table andy_v2_private.%I enable row level security',t);
    execute format('revoke all on table andy_v2_private.%I from public, anon, authenticated',t);
    execute format('grant select, insert, update on table andy_v2_private.%I to service_role',t);
  end loop;
end $$;

-- Only called by checked command; no EXECUTE grant to client roles.
create function andy_v2_private.emit_event(
  p_book text,p_request uuid,p_event uuid,p_type text,p_target_role text,p_target_user uuid default null
) returns void language plpgsql security invoker set search_path='' as $$
begin
  insert into andy_v2_private.notifications(book_id,recipient_id,request_id,event_id,event_type)
    select p_book,m.user_id,p_request,p_event,p_type
    from andy_v2_private.memberships m
    where m.book_id=p_book and m.active and m.role=p_target_role
      and (p_target_user is null or m.user_id=p_target_user)
    on conflict(recipient_id,event_id) do nothing;
  insert into andy_v2_private.delivery_outbox(notification_id,channel)
    select n.id,c.channel
    from andy_v2_private.notifications n
    join andy_v2_private.notification_preferences p
      on p.book_id=n.book_id and p.user_id=n.recipient_id
    cross join lateral (values ('email',p.email_enabled),('push',p.push_enabled)) c(channel,enabled)
    where n.event_id=p_event and c.enabled
    on conflict do nothing;
end $$;
revoke all on function andy_v2_private.emit_event(text,uuid,uuid,text,text,uuid) from public,anon,authenticated;

-- Private implementation deliberately uses definer rights to restrict all writes to this
-- operation. Identity comes only from the verified Supabase JWT, never from payload.
-- All book mutations lock the same book row, serializing capacity checks and retries.
create function andy_v2_private.command(
  p_book text,p_key uuid,p_action text,p_payload jsonb
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
  actor uuid := auth.uid();
  member andy_v2_private.memberships%rowtype;
  coupon andy_v2_private.coupons%rowtype;
  req andy_v2_private.requests%rowtype;
  old_cmd andy_v2_private.commands%rowtype;
  event_id uuid;
  previous text;
  target text;
  plan_at timestamptz;
  used_count integer;
  note_text text;
  result jsonb;
  definition_data jsonb;
  coupon_key text;
  max_count integer;
  flag_name text;
begin
  if actor is null or p_key is null or p_book is null or p_action is null
     or p_payload is null or jsonb_typeof(p_payload)<>'object' or octet_length(p_payload::text)>32000 then
    raise exception 'invalid request' using errcode='22023';
  end if;
  select * into member from andy_v2_private.memberships
    where book_id=p_book and user_id=actor and active;
  if not found then raise exception 'not authorized' using errcode='42501'; end if;
  perform 1 from andy_v2_private.books where id=p_book for update;
  -- Recheck after acquiring lock, including preference state.
  select * into member from andy_v2_private.memberships
    where book_id=p_book and user_id=actor and active for update;
  if not found then raise exception 'not authorized' using errcode='42501'; end if;
  select * into old_cmd from andy_v2_private.commands
    where book_id=p_book and actor_id=actor and request_key=p_key;
  if found then
    if old_cmd.action<>p_action or old_cmd.payload<>p_payload then
      raise exception 'idempotency key reused with different command' using errcode='22023';
    end if;
    return old_cmd.result;
  end if;

  if p_action in ('redeem','wish') then
    if member.role<>'recipient' then raise exception 'not authorized' using errcode='42501'; end if;
    if p_payload ? 'note' and jsonb_typeof(p_payload->'note') not in ('string','null') then
      raise exception 'invalid note' using errcode='22023';
    end if;
    note_text := nullif(btrim(p_payload->>'note'),'');
    if char_length(coalesce(note_text,''))>2000 then raise exception 'note too long' using errcode='22023'; end if;
    if p_action='redeem' then
      select * into coupon from andy_v2_private.coupons where book_id=p_book and id=p_payload->>'coupon_id';
      if not found or coupon.archived or coupon.hidden or (coupon.secret and not member.secret_discovered)
        or (coupon.expires_at is not null and coupon.expires_at<=now()) then
        raise exception 'coupon unavailable' using errcode='22023';
      end if;
      select count(*) into used_count from andy_v2_private.requests
        where book_id=p_book and coupon_id=coupon.id and status is distinct from 'cancelled';
      if used_count>=coupon.max_uses then raise exception 'coupon fully redeemed' using errcode='22023'; end if;
      if coupon.requires_wish and note_text is null then raise exception 'wish required' using errcode='22023'; end if;
      insert into andy_v2_private.requests(book_id,coupon_id,recipient_id,kind,coupon_snapshot,note,redeemed_at,status)
        values(p_book,coupon.id,actor,'coupon',coupon.definition,note_text,now(),'pending') returning * into req;
      target := case when coupon.requires_wish then 'wish_submitted' else 'redeemed' end;
    else
      if note_text is null then raise exception 'wish required' using errcode='22023'; end if;
      insert into andy_v2_private.requests(book_id,recipient_id,kind,note,redeemed_at,status)
        values(p_book,actor,'wish',note_text,now(),'pending') returning * into req;
      target := 'wish_submitted';
    end if;
    insert into andy_v2_private.status_history(request_id,actor_id,new_status)
      values(req.id,actor,'pending') returning id into event_id;
    perform andy_v2_private.emit_event(p_book,req.id,event_id,target,'admin');
    result := jsonb_build_object('request_id',req.id,'status',req.status,'redeemed_at',req.redeemed_at,
      'remaining_uses',case when p_action='redeem' then coupon.max_uses-used_count-1 else null end);
  elsif p_action in ('cancel','set_status') then
    select * into req from andy_v2_private.requests where book_id=p_book and id=(p_payload->>'request_id')::uuid;
    if not found or (member.role='recipient' and req.recipient_id is distinct from actor) then
      raise exception 'request unavailable' using errcode='42501';
    end if;
    previous := req.status;
    if p_action='cancel' then
      target := 'cancelled';
      if member.role='recipient' and previous is distinct from 'pending' then
        raise exception 'request cannot be cancelled' using errcode='22023';
      end if;
    else
      if member.role<>'admin' then raise exception 'not authorized' using errcode='42501'; end if;
      target := p_payload->>'status';
      if target is null or target not in ('acknowledged','planned','completed','cancelled') then
        raise exception 'invalid status' using errcode='22023';
      end if;
    end if;
    if previous is null or previous in ('completed','cancelled')
      or (target='acknowledged' and previous<>'pending') then
      raise exception 'invalid status transition' using errcode='22023';
    end if;
    if target='planned' and p_payload ? 'planned_at' then plan_at := (p_payload->>'planned_at')::timestamptz;
    elsif target='planned' then plan_at := req.planned_at;
    else plan_at := null; end if;
    if previous=target and req.planned_at is not distinct from plan_at then
      result := jsonb_build_object('request_id',req.id,'status',req.status,'planned_at',req.planned_at);
    else
      update andy_v2_private.requests set status=target,planned_at=plan_at where id=req.id returning * into req;
      insert into andy_v2_private.status_history(request_id,actor_id,previous_status,new_status,planned_at)
        values(req.id,actor,previous,target,plan_at) returning id into event_id;
      perform andy_v2_private.emit_event(p_book,req.id,event_id,target,
        case when member.role='recipient' then 'admin' else 'recipient' end,
        case when member.role='admin' then req.recipient_id else null end);
      result := jsonb_build_object('request_id',req.id,'status',req.status,'planned_at',req.planned_at);
    end if;
  elsif p_action='preferences' then
    -- Only own experience preferences, never role or membership changes.
    if (p_payload ? 'welcome_opened' and jsonb_typeof(p_payload->'welcome_opened')<>'boolean')
      or (p_payload ? 'music_enabled' and jsonb_typeof(p_payload->'music_enabled')<>'boolean')
      or (p_payload ? 'secret_discovered' and jsonb_typeof(p_payload->'secret_discovered')<>'boolean') then
      raise exception 'invalid preferences' using errcode='22023';
    end if;
    update andy_v2_private.memberships set
      welcome_opened=welcome_opened or coalesce((p_payload->>'welcome_opened')::boolean,false),
      music_enabled=coalesce((p_payload->>'music_enabled')::boolean,music_enabled),
      secret_discovered=secret_discovered or coalesce((p_payload->>'secret_discovered')::boolean,false)
      where book_id=p_book and user_id=actor;
    result := jsonb_build_object('ok',true);
  elsif p_action='notification_preferences' then
    if (p_payload ? 'email_enabled' and jsonb_typeof(p_payload->'email_enabled')<>'boolean')
      or (p_payload ? 'push_enabled' and jsonb_typeof(p_payload->'push_enabled')<>'boolean') then
      raise exception 'invalid notification preferences' using errcode='22023';
    end if;
    insert into andy_v2_private.notification_preferences(book_id,user_id,email_enabled,push_enabled)
      values(p_book,actor,coalesce((p_payload->>'email_enabled')::boolean,false),coalesce((p_payload->>'push_enabled')::boolean,false))
      on conflict(book_id,user_id) do update set
      email_enabled=coalesce((p_payload->>'email_enabled')::boolean,andy_v2_private.notification_preferences.email_enabled),
      push_enabled=coalesce((p_payload->>'push_enabled')::boolean,andy_v2_private.notification_preferences.push_enabled);
    result := jsonb_build_object('ok',true);
  elsif p_action='save_coupon' then
    if member.role<>'admin' then raise exception 'not authorized' using errcode='42501'; end if;
    coupon_key := p_payload->>'coupon_id';
    definition_data := p_payload->'definition';
    if coupon_key is null or coupon_key !~ '^[a-z0-9][a-z0-9_-]{0,99}
    update andy_v2_private.notifications set read_at=now()
      where book_id=p_book and recipient_id=actor and read_at is null
      and ((p_payload->>'all')='true' or id=(p_payload->>'notification_id')::uuid);
    result := jsonb_build_object('ok',true);
  else
    raise exception 'unsupported command' using errcode='22023';
  end if;
  insert into andy_v2_private.commands(book_id,actor_id,request_key,action,payload,result)
    values(p_book,actor,p_key,p_action,p_payload,result);
  return result;
end $$;
revoke all on function andy_v2_private.command(text,uuid,text,jsonb) from public,anon,authenticated;
grant execute on function andy_v2_private.command(text,uuid,text,jsonb) to authenticated;

create function andy_v2_private.snapshot(p_book text) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare actor uuid := auth.uid(); member andy_v2_private.memberships%rowtype;
begin
  if actor is null then raise exception 'not authorized' using errcode='42501'; end if;
  select * into member from andy_v2_private.memberships
    where book_id=p_book and user_id=actor and active;
  if not found then raise exception 'not authorized' using errcode='42501'; end if;
  return jsonb_build_object(
    'role',member.role,'display_name',member.display_name,'welcome_opened',member.welcome_opened,
    'notification_preferences',coalesce((select jsonb_build_object('email_enabled',p.email_enabled,'push_enabled',p.push_enabled)
      from andy_v2_private.notification_preferences p where p.book_id=p_book and p.user_id=actor),'{"email_enabled":false,"push_enabled":false}'::jsonb),
    'secret_discovered',member.secret_discovered,'music_enabled',member.music_enabled,
    'coupons',coalesce((select jsonb_agg(jsonb_build_object('id',c.id,'definition',c.definition,
      'max_uses',c.max_uses,'archived',c.archived,'hidden',c.hidden,'secret',c.secret,
      'expires_at',c.expires_at,'requires_wish',c.requires_wish,
      'remaining_uses',greatest(0,c.max_uses-(select count(*) from andy_v2_private.requests r
        where r.book_id=p_book and r.coupon_id=c.id and r.status is distinct from 'cancelled'))) order by c.sort_order,c.id)
      from andy_v2_private.coupons c where c.book_id=p_book
      and (member.role='admin' or (not c.hidden and not c.archived and (not c.secret or member.secret_discovered)))), '[]'::jsonb),
    'requests',coalesce((select jsonb_agg(jsonb_build_object('id',r.id,'kind',r.kind,'coupon_id',r.coupon_id,
      'coupon_snapshot',r.coupon_snapshot,'note',r.note,'status',r.status,'redeemed_at',r.redeemed_at,
      'planned_at',r.planned_at,'recipient_id',r.recipient_id) order by r.redeemed_at desc nulls last,r.id)
      from andy_v2_private.requests r where r.book_id=p_book and (member.role='admin' or r.recipient_id=actor)), '[]'::jsonb),
    'notifications',coalesce((select jsonb_agg(to_jsonb(n) order by n.created_at desc)
      from andy_v2_private.notifications n where n.book_id=p_book and n.recipient_id=actor), '[]'::jsonb)
  );
end $$;
revoke all on function andy_v2_private.snapshot(text) from public,anon,authenticated;
grant execute on function andy_v2_private.snapshot(text) to authenticated;

-- Exposed RPCs are invoker wrappers; privileged implementations are in a non-exposed schema.
create function public.andy_v2_command(p_book text,p_key uuid,p_action text,p_payload jsonb)
returns jsonb language sql security invoker set search_path=''
as $$ select andy_v2_private.command(p_book,p_key,p_action,p_payload) $$;
create function public.andy_v2_snapshot(p_book text)
returns jsonb language sql stable security invoker set search_path=''
as $$ select andy_v2_private.snapshot(p_book) $$;
revoke all on function public.andy_v2_command(text,uuid,text,jsonb) from public,anon,authenticated;
revoke all on function public.andy_v2_snapshot(text) from public,anon,authenticated;
grant execute on function public.andy_v2_command(text,uuid,text,jsonb) to authenticated;
grant execute on function public.andy_v2_snapshot(text) to authenticated;
commit;

       or definition_data is null or jsonb_typeof(definition_data)<>'object'
       or jsonb_typeof(p_payload->'max_uses') is distinct from 'number' then
      raise exception 'invalid coupon definition' using errcode='22023';
    end if;
    max_count := (p_payload->>'max_uses')::integer;
    if max_count<1 or max_count>10000 then raise exception 'invalid allowance' using errcode='22023'; end if;
    foreach flag_name in array array['title','description','couponNumber','category','icon','variant','indicatorStyle'] loop
      if jsonb_typeof(definition_data->flag_name) is distinct from 'string'
         or nullif(btrim(definition_data->>flag_name),'') is null
         or char_length(definition_data->>flag_name)>4000 then
        raise exception 'invalid coupon text' using errcode='22023';
      end if;
    end loop;
    foreach flag_name in array array['hidden','archived','secret','requires_wish'] loop
      if p_payload ? flag_name and jsonb_typeof(p_payload->flag_name)<>'boolean' then
        raise exception 'invalid coupon visibility' using errcode='22023';
      end if;
    end loop;
    select count(*) into used_count from andy_v2_private.requests
      where book_id=p_book and coupon_id=coupon_key and status is distinct from 'cancelled';
    if max_count<used_count then raise exception 'allowance below recorded usage' using errcode='22023'; end if;
    definition_data:=definition_data || jsonb_build_object('id',coupon_key,'maxRedemptions',max_count,
      'requiresSecret',coalesce((p_payload->>'secret')::boolean,false),
      'requiresWish',coalesce((p_payload->>'requires_wish')::boolean,false));
    insert into andy_v2_private.coupons(book_id,id,definition,max_uses,sort_order,archived,hidden,secret,requires_wish,expires_at)
      values(p_book,coupon_key,definition_data,max_count,coalesce((p_payload->>'sort_order')::integer,0),
        coalesce((p_payload->>'archived')::boolean,false),coalesce((p_payload->>'hidden')::boolean,false),
        coalesce((p_payload->>'secret')::boolean,false),coalesce((p_payload->>'requires_wish')::boolean,false),
        (p_payload->>'expires_at')::timestamptz)
      on conflict(book_id,id) do update set definition=excluded.definition,max_uses=excluded.max_uses,
        sort_order=excluded.sort_order,archived=excluded.archived,hidden=excluded.hidden,secret=excluded.secret,
        requires_wish=excluded.requires_wish,expires_at=excluded.expires_at;
    result := jsonb_build_object('coupon_id',coupon_key,'remaining_uses',max_count-used_count);
  elsif p_action='archive_coupon' then
    if member.role<>'admin' then raise exception 'not authorized' using errcode='42501'; end if;
    update andy_v2_private.coupons set archived=true where book_id=p_book and id=p_payload->>'coupon_id';
    if not found then raise exception 'coupon unavailable' using errcode='22023'; end if;
    result := jsonb_build_object('ok',true);
  elsif p_action='read_notifications' then
    update andy_v2_private.notifications set read_at=now()
      where book_id=p_book and recipient_id=actor and read_at is null
      and ((p_payload->>'all')='true' or id=(p_payload->>'notification_id')::uuid);
    result := jsonb_build_object('ok',true);
  else
    raise exception 'unsupported command' using errcode='22023';
  end if;
  insert into andy_v2_private.commands(book_id,actor_id,request_key,action,payload,result)
    values(p_book,actor,p_key,p_action,p_payload,result);
  return result;
end $$;
revoke all on function andy_v2_private.command(text,uuid,text,jsonb) from public,anon,authenticated;
grant execute on function andy_v2_private.command(text,uuid,text,jsonb) to authenticated;

create function andy_v2_private.snapshot(p_book text) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare actor uuid := auth.uid(); member andy_v2_private.memberships%rowtype;
begin
  if actor is null then raise exception 'not authorized' using errcode='42501'; end if;
  select * into member from andy_v2_private.memberships
    where book_id=p_book and user_id=actor and active;
  if not found then raise exception 'not authorized' using errcode='42501'; end if;
  return jsonb_build_object(
    'role',member.role,'display_name',member.display_name,'welcome_opened',member.welcome_opened,
    'secret_discovered',member.secret_discovered,'music_enabled',member.music_enabled,
    'coupons',coalesce((select jsonb_agg(jsonb_build_object('id',c.id,'definition',c.definition,
      'max_uses',c.max_uses,'archived',c.archived,'hidden',c.hidden,'secret',c.secret,
      'expires_at',c.expires_at,'requires_wish',c.requires_wish,
      'remaining_uses',greatest(0,c.max_uses-(select count(*) from andy_v2_private.requests r
        where r.book_id=p_book and r.coupon_id=c.id and r.status is distinct from 'cancelled'))) order by c.sort_order,c.id)
      from andy_v2_private.coupons c where c.book_id=p_book
      and (member.role='admin' or (not c.hidden and not c.archived and (not c.secret or member.secret_discovered)))), '[]'::jsonb),
    'requests',coalesce((select jsonb_agg(jsonb_build_object('id',r.id,'kind',r.kind,'coupon_id',r.coupon_id,
      'coupon_snapshot',r.coupon_snapshot,'note',r.note,'status',r.status,'redeemed_at',r.redeemed_at,
      'planned_at',r.planned_at,'recipient_id',r.recipient_id) order by r.redeemed_at desc nulls last,r.id)
      from andy_v2_private.requests r where r.book_id=p_book and (member.role='admin' or r.recipient_id=actor)), '[]'::jsonb),
    'notifications',coalesce((select jsonb_agg(to_jsonb(n) order by n.created_at desc)
      from andy_v2_private.notifications n where n.book_id=p_book and n.recipient_id=actor), '[]'::jsonb)
  );
end $$;
revoke all on function andy_v2_private.snapshot(text) from public,anon,authenticated;
grant execute on function andy_v2_private.snapshot(text) to authenticated;

-- Exposed RPCs are invoker wrappers; privileged implementations are in a non-exposed schema.
create function public.andy_v2_command(p_book text,p_key uuid,p_action text,p_payload jsonb)
returns jsonb language sql security invoker set search_path=''
as $$ select andy_v2_private.command(p_book,p_key,p_action,p_payload) $$;
create function public.andy_v2_snapshot(p_book text)
returns jsonb language sql stable security invoker set search_path=''
as $$ select andy_v2_private.snapshot(p_book) $$;
revoke all on function public.andy_v2_command(text,uuid,text,jsonb) from public,anon,authenticated;
revoke all on function public.andy_v2_snapshot(text) from public,anon,authenticated;
grant execute on function public.andy_v2_command(text,uuid,text,jsonb) to authenticated;
grant execute on function public.andy_v2_snapshot(text) to authenticated;
commit;
