#!/usr/bin/env python3
"""
Central collector: run on a schedule by .github/workflows/collect-all.yml in this (public) repo,
so collecting stats costs no private Actions minutes.

Lists every repo of OWNER (forks and TIMELAPSE_EXCLUDE skipped), asks the ingest function when
each stored repo was last pushed, and collects + uploads only repos pushed since. New repos are
picked up automatically. Uploads are proven with this workflow's GitHub OIDC token.

Needs GH_TOKEN (fine-grained, all repos, Contents: read). Prints counts only, never repo names,
because this repo's Actions logs are public.
"""
from __future__ import annotations

import datetime as dt
import json
import os
import sys
import tempfile
import urllib.error
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from collect import TZ, collect_repo, list_repos, sync_clone  # noqa: E402

INGEST = "https://kseznvlerqpdbabnxrja.supabase.co/functions/v1/repo-timelapse-ingest"
OWNER = os.environ.get("OWNER", "ZaahierAdams")
TOKEN = os.environ.get("GH_TOKEN", "")
EXCLUDE = {x.strip().lower() for x in os.environ.get("TIMELAPSE_EXCLUDE", "").split(",") if x.strip()}
FORCE = os.environ.get("FORCE_ALL") == "1"


def oidc() -> str:
    url = os.environ["ACTIONS_ID_TOKEN_REQUEST_URL"] + "&audience=repo-timelapse-ingest"
    req = urllib.request.Request(url, headers={"Authorization": f"bearer {os.environ['ACTIONS_ID_TOKEN_REQUEST_TOKEN']}"})
    with urllib.request.urlopen(req, timeout=30) as r:
        tok = json.load(r)["value"]
    print(f"::add-mask::{tok}")
    return tok


def ingest(method: str, body: dict | None = None):
    req = urllib.request.Request(INGEST, method=method, data=json.dumps(body, separators=(",", ":")).encode() if body else None)
    req.add_header("Authorization", f"Bearer {oidc()}")  # fresh each time: tokens are short-lived
    req.add_header("Content-Type", "application/json")
    with urllib.request.urlopen(req, timeout=120) as r:
        return json.load(r)


def main() -> int:
    if not TOKEN:
        print("::error::The REPO_TIMELAPSE_INSTALLER secret is missing, so private repos can't be read. See the README.")
        return 1
    stored: dict[str, str | None] = ingest("GET")["repos"]
    counts = {"unchanged": 0, "collected": 0, "removed (no history)": 0, "skipped": 0, "failed": 0}
    with tempfile.TemporaryDirectory() as tmp:
        clones = Path(tmp)
        for meta in list_repos(TOKEN, OWNER):
            name = meta["name"]
            # (not size == 0: GitHub reports size 0 for hours after a new repo's first push)
            if name.lower() in EXCLUDE:
                counts["skipped"] += 1; continue
            if not FORCE and name in stored and stored[name] == meta.get("pushed_at"):
                counts["unchanged"] += 1; continue
            try:
                res = collect_repo(sync_clone(clones, OWNER, name, TOKEN), meta)
                ingest("POST", {
                    "generated_at": dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds"),
                    "tz": str(TZ), "name": name, "repo": res,
                })
                counts["collected" if res else "removed (no history)"] += 1
            except (Exception, urllib.error.HTTPError) as e:  # one bad repo shouldn't stop the rest
                if meta.get("size") == 0:  # truly empty: nothing to clone yet, try again after its first push
                    counts["skipped"] += 1; continue
                counts["failed"] += 1
                print(f"::warning::a repo failed ({type(e).__name__}{f' HTTP {e.code}' if isinstance(e, urllib.error.HTTPError) else ''})")
    print("Repos: " + ", ".join(f"{k} {v}" for k, v in counts.items() if v))
    return 1 if counts["failed"] and not counts["collected"] else 0


if __name__ == "__main__":
    sys.exit(main())
