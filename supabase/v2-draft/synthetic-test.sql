-- Synthetic integration test. Run only on an isolated local Supabase instance
-- after applying schema.sql and creating three synthetic auth users through local Auth.
-- psql variables: recipient_id, admin_id, outsider_id (UUIDs). Never use real accounts.
\set ON_ERROR_STOP on
begin;
insert into andy_v2_private.books(id,name) values('__v2_test__','Synthetic fixture');
insert into andy_v2_private.memberships(book_id,user_id,role,display_name)
values ('__v2_test__',:'recipient_id','recipient','Test recipient'),('__v2_test__',:'admin_id','admin','Test admin');
insert into andy_v2_private.coupons(book_id,id,definition,max_uses)
values ('__v2_test__','fixture','{"title":"Synthetic coupon"}',1);
select set_config('request.jwt.claim.sub',:'recipient_id',true);
select set_config('request.jwt.claims',json_build_object('sub',:'recipient_id','role','authenticated')::text,true);
set local role authenticated;
do $$
declare a jsonb; b jsonb;
begin
 a:=public.andy_v2_command('__v2_test__','10000000-0000-4000-8000-000000000001','redeem','{"coupon_id":"fixture"}');
 b:=public.andy_v2_command('__v2_test__','10000000-0000-4000-8000-000000000001','redeem','{"coupon_id":"fixture"}');
 if a is distinct from b or a->>'remaining_uses' is distinct from '0' then raise exception 'idempotency or allowance failed'; end if;
 begin
  perform public.andy_v2_command('__v2_test__','10000000-0000-4000-8000-000000000002','redeem','{"coupon_id":"fixture"}');
  raise exception 'over-redemption allowed';
 exception when invalid_parameter_value then null; end;
 begin
  perform public.andy_v2_command('__v2_test__','10000000-0000-4000-8000-000000000003','set_status',
   jsonb_build_object('request_id',a->>'request_id','status','completed'));
  raise exception 'recipient could complete request';
 exception when insufficient_privilege then null; end;
 begin
  perform 1 from andy_v2_private.requests;
  raise exception 'private table accessible';
 exception when insufficient_privilege then null; end;
end $$;
reset role;
do $$ begin
 if (select count(*) from andy_v2_private.requests where book_id='__v2_test__')<>1 then raise exception 'duplicate persisted'; end if;
 if (select count(*) from andy_v2_private.notifications where book_id='__v2_test__')<>1 then raise exception 'notification missing or duplicate'; end if;
end $$;
select set_config('request.jwt.claim.sub',:'outsider_id',true);
select set_config('request.jwt.claims',json_build_object('sub',:'outsider_id','role','authenticated')::text,true);
set local role authenticated;
do $$ begin
 begin
  perform public.andy_v2_snapshot('__v2_test__');
  raise exception 'outsider was allowed to read';
 exception when insufficient_privilege then null; end;
end $$;
reset role;
select set_config('request.jwt.claim.sub',:'recipient_id',true);
select set_config('request.jwt.claims',json_build_object('sub',:'recipient_id','role','authenticated')::text,true);
set local role authenticated;
do $$
declare snapshot jsonb; request_id uuid; r jsonb;
begin
 snapshot:=public.andy_v2_snapshot('__v2_test__');
 request_id:=(snapshot->'requests'->0->>'id')::uuid;
 perform public.andy_v2_command('__v2_test__','10000000-0000-4000-8000-000000000004','cancel',jsonb_build_object('request_id',request_id));
 r:=public.andy_v2_command('__v2_test__','10000000-0000-4000-8000-000000000005','redeem','{"coupon_id":"fixture"}');
 if r->>'remaining_uses' is distinct from '0' then raise exception 'cancellation did not restore use'; end if;
end $$;
reset role;
do $$ begin
 if (select count(*) from andy_v2_private.requests where book_id='__v2_test__')<>2 then raise exception 'history was lost'; end if;
 if (select count(*) from andy_v2_private.notifications where book_id='__v2_test__')<>3 then raise exception 'notification count mismatch'; end if;
end $$;
rollback;
