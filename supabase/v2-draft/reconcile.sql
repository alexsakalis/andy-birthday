-- READ-ONLY aggregate inventory for an authorized isolated restore.
-- Do not run writes or automatically upload device-local history.
begin read only;
select count(*) as book_rows, count(*) filter(where jsonb_typeof(redemptions) <> 'object') as malformed_books
from public.coupon_book_state;
with entries as (
  select s.id as book_id,e.key as coupon_id,e.value as history
  from public.coupon_book_state s
  cross join lateral jsonb_each(case when jsonb_typeof(s.redemptions)='object' then s.redemptions else '{}'::jsonb end) e
)
select count(*) as coupon_histories,
  count(*) filter(where jsonb_typeof(history) <> 'array') as malformed_histories,
  coalesce(sum(case when jsonb_typeof(history)='array' then jsonb_array_length(history) else 0 end),0) as total_raw_redemptions
from entries;
with entries as (
  select s.id as book_id,e.key as coupon_id,e.value as history
  from public.coupon_book_state s
  cross join lateral jsonb_each(case when jsonb_typeof(s.redemptions)='object' then s.redemptions else '{}'::jsonb end) e
), records as (
  select book_id,coupon_id,a.ordinality,a.value
  from entries cross join lateral jsonb_array_elements(case when jsonb_typeof(history)='array' then history else '[]'::jsonb end)
    with ordinality a(value,ordinality)
)
select coupon_id,count(*) as raw_count,
  count(*) filter(where jsonb_typeof(value) is distinct from 'object') as malformed_records,
  count(*) filter(where jsonb_typeof(value->'id') is distinct from 'string' or nullif(value->>'id','') is null) as missing_ids,
  count(*) filter(where jsonb_typeof(value->'redeemedAt') is distinct from 'string' or nullif(value->>'redeemedAt','') is null) as missing_timestamps
from records group by coupon_id order by coupon_id;
rollback;
