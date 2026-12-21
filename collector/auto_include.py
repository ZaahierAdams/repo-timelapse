#!/usr/bin/env python3
"""
Auto-include new repos: adds templates/repo-timelapse.yml as .github/workflows/repo-timelapse.yml
to every repo of OWNER that doesn't have it yet. That commit is a push, so the repo sends its
first stats straight away and on every push after that.

Skipped: forks, archived repos, empty repos (a commit would get in the way of a first push from a
local copy), repos named in TIMELAPSE_EXCLUDE, and repos where the file existed once and was
deleted (that's how a repo is taken out, so it is never put back).

Needs GH_TOKEN: a fine-grained token for all of OWNER's repos with Contents and Workflows
read/write. Without it the script does nothing. It prints counts only, never repo names,
because this repo's Actions logs are public.
"""
from __future__ import annotations

import base64
import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

API = "https://api.github.com"
PATH = ".github/workflows/repo-timelapse.yml"
OWNER = os.environ.get("OWNER", "ZaahierAdams")
TOKEN = os.environ.get("GH_TOKEN", "")
EXCLUDE = {x.strip().lower() for x in os.environ.get("TIMELAPSE_EXCLUDE", "").split(",") if x.strip()}
DRY = os.environ.get("DRY_RUN") == "1"


def gh(method: str, url: str, body: dict | None = None) -> tuple[int, object]:
    req = urllib.request.Request(url if url.startswith("http") else API + url, method=method,
                                 data=json.dumps(body).encode() if body is not None else None)
    req.add_header("Authorization", f"Bearer {TOKEN}")
    req.add_header("Accept", "application/vnd.github+json")
    req.add_header("X-GitHub-Api-Version", "2022-11-28")
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            raw = r.read()
            return r.status, (json.loads(raw) if raw else None)
    except urllib.error.HTTPError as e:
        raw = e.read()
        try:
            return e.code, json.loads(raw)
        except ValueError:
            return e.code, None


def repos() -> list[dict]:
    out, page = [], 1
    while True:
        code, data = gh("GET", f"/user/repos?affiliation=owner&per_page=100&page={page}")
        if code != 200 or not isinstance(data, list):
            sys.exit(f"::error::listing repos failed (HTTP {code}); check the token's repository access")
        out += data
        if len(data) < 100:
            return out
        page += 1


def main() -> int:
    if not TOKEN:
        print("::notice::No REPO_TIMELAPSE_INSTALLER token set, so new repos aren't added automatically. See the README.")
        return 0
    template = (Path(__file__).resolve().parent.parent / "templates" / "repo-timelapse.yml").read_bytes()
    counts = {"has": 0, "added": 0, "fork/archived": 0, "empty": 0, "excluded": 0, "removed by you": 0, "failed": 0}
    for r in repos():
        if r["owner"]["login"].lower() != OWNER.lower():
            continue
        name, full = r["name"], r["full_name"]
        if r.get("fork") or r.get("archived"):
            counts["fork/archived"] += 1; continue
        if name.lower() in EXCLUDE:
            counts["excluded"] += 1; continue
        q = urllib.parse.quote
        code, _ = gh("GET", f"/repos/{full}/contents/{PATH}")
        if code == 200:
            counts["has"] += 1; continue
        # empty repo: the commits API answers 409
        code, _ = gh("GET", f"/repos/{full}/commits?per_page=1")
        if code == 409:
            counts["empty"] += 1; continue
        # the file was there before and got deleted: respect that
        code, hist = gh("GET", f"/repos/{full}/commits?per_page=1&path={q(PATH)}")
        if code == 200 and hist:
            counts["removed by you"] += 1; continue
        if DRY:
            counts["added"] += 1; continue
        code, _ = gh("PUT", f"/repos/{full}/contents/{PATH}", {
            "message": "Add Repo Timelapse stats workflow\n\nAdded automatically so this repo shows up in Repo Timelapse.",
            "content": base64.b64encode(template).decode(),
            "branch": r["default_branch"],
        })
        if code in (200, 201):
            counts["added"] += 1
        else:
            counts["failed"] += 1
            print(f"::warning::adding the workflow to a repo failed (HTTP {code})")
    print("Repos: " + ", ".join(f"{k} {v}" for k, v in counts.items() if v))
    return 1 if counts["failed"] else 0


if __name__ == "__main__":
    sys.exit(main())
