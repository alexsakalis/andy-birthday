-- Additive allowance top-ups. Existing requests and coupons are not changed by installation.
create function andy_v2_private.top_up(p_book text,p_key uuid,p_coupon text,p_amount integer) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor uuid:=auth.uid(); coupon andy_v2_private.coupons%rowtype; prior andy_v2_private.commands%rowtype; payload jsonb; result jsonb; used_count integer; new_max integer;
begin
 if actor is null or p_book is distinct from 'anndrea-birthday' or not exists(select 1 from andy_v2_private.memberships m where m.book_id=p_book and m.user_id=actor and m.role='admin' and m.active) then raise exception 'Administrator required' using errcode='42501'; end if;
 if p_key is null or p_coupon is null or length(p_coupon) not between 1 and 100 or p_amount is null or p_amount not between 1 and 100 then raise exception 'Invalid top-up' using errcode='22023';end if;
 perform 1 from andy_v2_private.books b where b.id=p_book for update;
 if not found then raise exception 'Book unavailable' using errcode='22023';end if;
 perform 1 from andy_v2_private.memberships m where m.book_id=p_book and m.user_id=actor and m.role='admin' and m.active for update;
 if not found then raise exception 'Administrator required' using errcode='42501';end if;
 payload:=jsonb_build_object('coupon_id',p_coupon,'amount',p_amount);
 select * into prior from andy_v2_private.commands c where c.book_id=p_book and c.actor_id=actor and c.request_key=p_key;
 if found then
 if prior.action is distinct from 'top_up' or prior.payload is distinct from payload then raise exception 'Request key was already used' using errcode='22023';end if;
 return prior.result;
 end if;
 select * into coupon from andy_v2_private.coupons c where c.book_id=p_book and c.id=p_coupon for update;
 if not found or coupon.archived or (coupon.expires_at is not null and coupon.expires_at<=now()) then raise exception 'Coupon is not available for top-up' using errcode='22023';end if;
 new_max:=coupon.max_uses+p_amount;
 if new_max>100 then raise exception 'Maximum of 100 uses per coupon' using errcode='22023';end if;
 select count(*) into used_count from andy_v2_private.requests r where r.book_id=p_book and r.coupon_id=p_coupon and r.status is distinct from 'cancelled';
 update andy_v2_private.coupons c set max_uses=new_max,definition=jsonb_set(c.definition,'{maxRedemptions}',to_jsonb(new_max),true) where c.book_id=p_book and c.id=p_coupon;
 result:=jsonb_build_object('coupon_id',p_coupon,'added_uses',p_amount,'previous_max',coupon.max_uses,'max_uses',new_max,'remaining_uses',greatest(0,new_max-used_count));
 insert into andy_v2_private.audit_events(book_id,actor_id,action,subject) values(p_book,actor,'top_up',coalesce(coupon.definition->>'title',p_coupon)||' (+'||p_amount::text||case when p_amount=1 then ' use)' else ' uses)' end);
 insert into andy_v2_private.commands(book_id,actor_id,request_key,action,payload,result) values(p_book,actor,p_key,'top_up',payload,result);
 return result;
end $$;
revoke all on function andy_v2_private.top_up(text,uuid,text,integer) from public,anon,authenticated,service_role;
grant execute on function andy_v2_private.top_up(text,uuid,text,integer) to authenticated;
create function public.andy_top_up(p_book text,p_key uuid,p_coupon text,p_amount integer) returns jsonb
language sql security invoker set search_path='' as $$ select andy_v2_private.top_up(p_book,p_key,p_coupon,p_amount) $$;
revoke all on function public.andy_top_up(text,uuid,text,integer) from public,anon,authenticated,service_role;
grant execute on function public.andy_top_up(text,uuid,text,integer) to authenticated;
