create function andy_v2_private.media_allowed(admin_only boolean)
returns boolean language sql stable security definer set search_path='' as $$
select exists(select 1 from andy_v2_private.memberships m where m.book_id='anndrea-birthday' and m.user_id=(select auth.uid()) and m.active and (not admin_only or m.role='admin'))
$$;
revoke all on function andy_v2_private.media_allowed(boolean) from public,anon,authenticated;
grant execute on function andy_v2_private.media_allowed(boolean) to authenticated;
insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values ('andy-private-media','andy-private-media',false,15728640,array['image/jpeg','image/png','image/webp','audio/mpeg']);
create policy andy_media_read on storage.objects for select to authenticated using (
bucket_id='andy-private-media' and name in ('photo-1','photo-2','photo-3','photo-4','photo-5','photo-6','music') and (select andy_v2_private.media_allowed(false)));
create policy andy_media_insert on storage.objects for insert to authenticated with check (
bucket_id='andy-private-media' and name in ('photo-1','photo-2','photo-3','photo-4','photo-5','photo-6','music') and (select andy_v2_private.media_allowed(true)));
create policy andy_media_update on storage.objects for update to authenticated using (
bucket_id='andy-private-media' and name in ('photo-1','photo-2','photo-3','photo-4','photo-5','photo-6','music') and (select andy_v2_private.media_allowed(true)))
with check (bucket_id='andy-private-media' and name in ('photo-1','photo-2','photo-3','photo-4','photo-5','photo-6','music') and (select andy_v2_private.media_allowed(true)));
create policy andy_media_delete on storage.objects for delete to authenticated using (
bucket_id='andy-private-media' and name in ('photo-1','photo-2','photo-3','photo-4','photo-5','photo-6','music') and (select andy_v2_private.media_allowed(true)));
create function public.andy_v2_media() returns jsonb language sql stable security invoker set search_path='' as $$
select coalesce(jsonb_agg(jsonb_build_object('id',o.name,'caption',left(coalesce(o.user_metadata->>'caption',''),500),'updated_at',o.updated_at,'mime',o.metadata->>'mimetype','size',o.metadata->>'size') order by o.name),'[]'::jsonb)
from storage.objects o where o.bucket_id='andy-private-media' and o.name in ('photo-1','photo-2','photo-3','photo-4','photo-5','photo-6','music')
and o.archived_at is null and not coalesce(o.is_delete_marker,false)
$$;
revoke all on function public.andy_v2_media() from public,anon,authenticated;
grant execute on function public.andy_v2_media() to authenticated;
