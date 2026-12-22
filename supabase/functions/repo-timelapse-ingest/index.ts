// Repo Timelapse ingest.
// Two kinds of sender, each proven with a GitHub OIDC token (no shared secret exists anywhere):
//  - per-repo: a repo running ZaahierAdams/repo-timelapse/.github/workflows/repo-stats.yml@main on push
//    posts its own stats (the repo's identity comes from the token);
//  - central: ZaahierAdams/repo-timelapse's own collect-all.yml on main collects every repo on a schedule
//    (runs in the public repo, so it costs no private Actions minutes). It may GET what's stored
//    and POST any of the owner's repos (the repo's name comes from the payload).
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createRemoteJWKSet, jwtVerify } from "npm:jose@5.9.6";
import { createClient } from "npm:@supabase/supabase-js@2.49.1";

const ISSUER = "https://token.actions.githubusercontent.com";
const AUDIENCE = "repo-timelapse-ingest";
const OWNER = "ZaahierAdams";
const OWNER_ID = "58355846"; // survives renames, blocks look-alike accounts
// Only code from these exact workflows on main may send data.
const WORKFLOW = "ZaahierAdams/repo-timelapse/.github/workflows/repo-stats.yml@refs/heads/main";
const CENTRAL = "ZaahierAdams/repo-timelapse/.github/workflows/collect-all.yml@refs/heads/main";
const MAX_BYTES = 10 * 1024 * 1024;
const NAME_RE = /^[A-Za-z0-9._-]{1,100}$/;

const JWKS = createRemoteJWKSet(new URL(`${ISSUER}/.well-known/jwks`));

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method !== "POST" && req.method !== "GET") return json(405, { error: "method not allowed" });

  const token = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!token) return json(401, { error: "missing token" });

  let central = false, tokenRepo = "", visibility = "private";
  try {
    const { payload } = await jwtVerify(token, JWKS, { issuer: ISSUER, audience: AUDIENCE });
    const repository = String(payload.repository ?? "");
    if (payload.repository_owner_id !== OWNER_ID || !repository.startsWith(`${OWNER}/`)) {
      return json(403, { error: "workflow not allowed" });
    }
    if (payload.job_workflow_ref === CENTRAL && repository === `${OWNER}/repo-timelapse`) central = true;
    else if (payload.job_workflow_ref !== WORKFLOW) return json(403, { error: "workflow not allowed" });
    tokenRepo = repository.slice(OWNER.length + 1);
    visibility = String(payload.repository_visibility ?? "private");
  } catch {
    return json(401, { error: "invalid token" });
  }

  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  // central collector: what is stored, so it only collects repos pushed since
  if (req.method === "GET") {
    if (!central) return json(403, { error: "workflow not allowed" });
    const { data, error } = await sb.rpc("repo_timelapse_pushed");
    if (error) return json(500, { error: error.message });
    return json(200, { repos: data ?? {} });
  }

  if (Number(req.headers.get("content-length") ?? "0") > MAX_BYTES) return json(413, { error: "payload too large" });
  let body: { generated_at?: string; name?: string; repo?: Record<string, unknown> | null };
  try {
    body = await req.json();
  } catch {
    return json(400, { error: "invalid json" });
  }

  // identity: from the verified token (per-repo), or the payload (central collector only)
  let repoName = tokenRepo, isPrivate = visibility !== "public";
  if (central) {
    repoName = String(body.repo?.name ?? body.name ?? "");
    if (!NAME_RE.test(repoName)) return json(400, { error: "missing or invalid repo name" });
    isPrivate = body.repo?.private !== false;
  }

  // A repo with no history on its default branch is removed rather than shown empty.
  if (!body.repo) {
    const { error } = await sb.rpc("repo_timelapse_delete_repo", { repo_name: repoName });
    return error ? json(500, { error: error.message }) : json(200, { ok: true, repo: repoName, removed: true });
  }
  if (!Array.isArray(body.repo.series)) return json(400, { error: "repo.series must be an array" });

  const data = { ...body.repo, name: repoName, private: isPrivate };
  const { error } = await sb.rpc("repo_timelapse_upsert_repo", {
    repo_name: repoName, payload: data, generated: body.generated_at ?? null,
  });
  if (error) return json(500, { error: error.message });
  return json(200, { ok: true, repo: repoName, days: (body.repo.series as unknown[]).length });
});
