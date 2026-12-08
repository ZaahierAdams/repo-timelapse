-- Repo Timelapse: file-level detail (files at HEAD, per-commit file changes, import links)
-- travels inside each repo's data under the "detail" key. The main getter leaves it out so the
-- dashboard stays light; the visualisations fetch it per repo. A tiny version call lets the
-- page poll for new pushes without downloading everything.

create or replace function repo_stats.viewer_ok()
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from auth.identities i
    join repo_stats.allowed_viewers v on v.email = lower(i.identity_data->>'email')
    where i.user_id = auth.uid()
      and i.provider = 'google'
      and coalesce((i.identity_data->>'email_verified')::boolean, false)
  );
$$;
revoke all on function repo_stats.viewer_ok() from public, anon, authenticated;

create or replace function public.repo_timelapse_get()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare latest timestamptz;
begin
  if not repo_stats.viewer_ok() then raise exception 'not authorized' using errcode = '42501'; end if;
  select max(updated_at) into latest from repo_stats.repos;
  return jsonb_build_object(
    'generated_at', latest, 'updated_at', latest,
    'data', jsonb_build_object(
      'generated_at', latest, 'tz', 'Africa/Johannesburg', 'owner', 'ZaahierAdams',
      'repos', coalesce((
        select jsonb_agg((r.data - 'detail') || jsonb_build_object('has_detail', r.data ? 'detail')
                         order by r.data->>'first_day')
        from repo_stats.repos r), '[]'::jsonb)
    )
  );
end; $$;
revoke all on function public.repo_timelapse_get() from public, anon;
grant execute on function public.repo_timelapse_get() to authenticated;

-- file-level detail for the named repos: { "<repo>": { files, paths, events, deps, ... } }
create or replace function public.repo_timelapse_get_detail(repo_names text[])
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not repo_stats.viewer_ok() then raise exception 'not authorized' using errcode = '42501'; end if;
  return coalesce((
    select jsonb_object_agg(r.name, r.data->'detail')
    from repo_stats.repos r
    where r.name = any(repo_names) and r.data ? 'detail'
  ), '{}'::jsonb);
end; $$;
revoke all on function public.repo_timelapse_get_detail(text[]) from public, anon;
grant execute on function public.repo_timelapse_get_detail(text[]) to authenticated;

-- cheap "has anything changed?" probe for auto-refresh
create or replace function public.repo_timelapse_version()
returns timestamptz language plpgsql stable security definer set search_path = '' as $$
begin
  if not repo_stats.viewer_ok() then raise exception 'not authorized' using errcode = '42501'; end if;
  return (select max(updated_at) from repo_stats.repos);
end; $$;
revoke all on function public.repo_timelapse_version() from public, anon;
grant execute on function public.repo_timelapse_version() to authenticated;
