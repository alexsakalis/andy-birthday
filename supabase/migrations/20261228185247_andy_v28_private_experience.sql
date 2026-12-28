create table andy_v2_private.experience (
 book_id text primary key references andy_v2_private.books(id),
 content jsonb not null check(jsonb_typeof(content)='object')
);
alter table andy_v2_private.experience enable row level security;
revoke all on andy_v2_private.experience from public,anon,authenticated,service_role;
CREATE OR REPLACE FUNCTION andy_v2_private.snapshot(p_book text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare actor uuid := auth.uid(); member andy_v2_private.memberships%rowtype;
begin
  if actor is null then raise exception 'not authorized' using errcode='42501'; end if;
  select * into member from andy_v2_private.memberships
    where book_id=p_book and user_id=actor and active;
  if not found then raise exception 'not authorized' using errcode='42501'; end if;
  return jsonb_build_object(
    'role',member.role,'display_name',member.display_name,'welcome_opened',member.welcome_opened,
    'experience',(select e.content from andy_v2_private.experience e where e.book_id=p_book),
    'notification_preferences',coalesce((select jsonb_build_object('email_enabled',p.email_enabled,'push_enabled',p.push_enabled)
      from andy_v2_private.notification_preferences p where p.book_id=p_book and p.user_id=actor),'{"email_enabled":false,"push_enabled":false}'::jsonb),
    'secret_discovered',member.secret_discovered,'music_enabled',member.music_enabled,
    'coupons',coalesce((select jsonb_agg(jsonb_build_object('id',c.id,'definition',c.definition,
      'max_uses',c.max_uses,'archived',c.archived,'hidden',c.hidden,'secret',c.secret,'sort_order',c.sort_order,
      'expires_at',c.expires_at,'requires_wish',c.requires_wish,
      'remaining_uses',greatest(0,c.max_uses-(select count(*) from andy_v2_private.requests r
        where r.book_id=p_book and r.coupon_id=c.id and r.status is distinct from 'cancelled'))) order by c.sort_order,c.id)
      from andy_v2_private.coupons c where c.book_id=p_book
      and (member.role='admin' or (not c.hidden and not c.archived and (not c.secret or member.secret_discovered)))), '[]'::jsonb),
    'requests',coalesce((select jsonb_agg(jsonb_build_object('id',r.id,'kind',r.kind,'coupon_id',r.coupon_id,
      'coupon_snapshot',r.coupon_snapshot,'note',r.note,'status',r.status,'redeemed_at',r.redeemed_at,
      'planned_at',r.planned_at,'recipient_id',r.recipient_id) order by r.redeemed_at desc nulls last,r.id)
      from andy_v2_private.requests r where r.book_id=p_book and (member.role='admin' or r.recipient_id=actor or (member.role='recipient' and r.recipient_id is null and r.legacy_key is not null))), '[]'::jsonb),
    'events',coalesce((select jsonb_agg(jsonb_build_object('id',h.id,'request_id',h.request_id,
      'status',h.new_status,'actor',m.role,'occurred_at',h.occurred_at) order by h.occurred_at desc,h.id)
      from andy_v2_private.status_history h join andy_v2_private.requests r on r.id=h.request_id
      join andy_v2_private.memberships m on m.book_id=r.book_id and m.user_id=h.actor_id
      where r.book_id=p_book and (member.role='admin' or r.recipient_id=actor)), '[]'::jsonb),
    'audit',case when member.role='admin' then coalesce((select jsonb_agg(jsonb_build_object('id',a.id,'actor',m.role,
      'action',a.action,'subject',a.subject,'occurred_at',a.occurred_at,'detail','{}') order by a.occurred_at desc,a.id)
      from andy_v2_private.audit_events a join andy_v2_private.memberships m on m.book_id=a.book_id and m.user_id=a.actor_id
      where a.book_id=p_book),'[]'::jsonb) else '[]'::jsonb end,
    'notifications',coalesce((select jsonb_agg(to_jsonb(n) order by n.created_at desc)
      from andy_v2_private.notifications n where n.book_id=p_book and n.recipient_id=actor), '[]'::jsonb)
  );
end $function$
;
revoke all on function andy_v2_private.snapshot(text) from public,anon;
grant execute on function andy_v2_private.snapshot(text) to authenticated;
