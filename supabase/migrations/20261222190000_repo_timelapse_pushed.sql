-- For the central collector (via the ingest function, service role only): when each stored repo was last pushed.
create or replace function public.repo_timelapse_pushed()
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_object_agg(name, data->>'pushed_at'), '{}'::jsonb) from repo_stats.repos;
$$;
revoke all on function public.repo_timelapse_pushed() from public, anon, authenticated;
grant execute on function public.repo_timelapse_pushed() to service_role;
