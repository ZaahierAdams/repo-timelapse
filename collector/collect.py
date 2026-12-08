#!/usr/bin/env python3
"""
Repo Timelapse collector.

Walks the full git history of every repo and produces a daily time series of:
  - commits   (non-merge commits on any branch, by author date)
  - loc       (lines in source-code files on the default branch, generated/vendored files excluded)
  - size      (bytes of all tracked files on the default branch)
  - langs     (loc split by language)

Usage:
  python collect.py --clones DIR [--repos-json FILE] --out stats.json
  python collect.py --clones DIR --fetch --owner NAME --out stats.json   (needs GH_TOKEN)

Nothing here prints repository names unless --verbose is passed, so CI logs stay clean.
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import re
import subprocess
import sys
import urllib.request
from collections import defaultdict
from pathlib import Path
from zoneinfo import ZoneInfo

TZ = ZoneInfo(os.environ.get("TIMELAPSE_TZ", "Africa/Johannesburg"))

# ---------------------------------------------------------------- classification
LANGS = {
    ".ts": "TypeScript", ".tsx": "TypeScript", ".mts": "TypeScript", ".cts": "TypeScript",
    ".js": "JavaScript", ".jsx": "JavaScript", ".mjs": "JavaScript", ".cjs": "JavaScript",
    ".py": "Python", ".cs": "C#", ".dart": "Dart", ".kt": "Kotlin", ".kts": "Kotlin",
    ".java": "Java", ".swift": "Swift", ".m": "Objective-C", ".mm": "Objective-C",
    ".html": "HTML", ".htm": "HTML", ".css": "CSS", ".scss": "CSS", ".sass": "CSS", ".less": "CSS",
    ".sql": "SQL", ".sh": "Shell", ".bash": "Shell", ".ps1": "PowerShell",
    ".vue": "Vue", ".svelte": "Svelte", ".astro": "Astro",
    ".go": "Go", ".rs": "Rust", ".php": "PHP", ".rb": "Ruby",
    ".c": "C", ".h": "C", ".cpp": "C++", ".cc": "C++", ".hpp": "C++",
    ".glsl": "Shaders", ".frag": "Shaders", ".vert": "Shaders", ".wgsl": "Shaders",
    ".gd": "GDScript", ".lua": "Lua", ".r": "R", ".ipynb": None,  # notebooks are JSON blobs
}
EXCLUDED_DIRS = {
    "node_modules", "dist", "build", "out", ".next", ".nuxt", ".expo", ".output", "coverage",
    ".dart_tool", "Pods", "vendor", ".gradle", "__pycache__", ".venv", "venv", "env",
    "target", "bin", "obj", "Library", "Temp", "Logs", ".vercel", ".svelte-kit", ".turbo",
    "generated", "__generated__", ".cache", "public/build", "www", "platforms",
}
# Vendored front-end libraries: "libs/" anywhere; "lib/" only under a web-asset folder
# (Flutter/Dart keep real code in a top-level lib/, so plain "lib" is never excluded on its own).
VENDOR_DIRS = {"libs", "third_party", "thirdparty", "bower_components", "jspm_packages", "external",
               "jimu.js", "arcgis_js_api"}
WEB_ASSET_PARENTS = {"wwwroot", "static", "public", "assets", "js", "scripts", "content", "www"}
# well-known libraries committed as files, matched as "<lib>.js", "<lib>-1.2.3.js", "<lib>.min.css"…
VENDOR_FILE_RE = re.compile(
    r"^(jquery(-ui)?|bootstrap|d3|moment(-with-locales|-timezone)?|echarts|lodash|underscore|fullcalendar|"
    r"(jquery\.)?datatables|chart|popper|select2|leaflet|font-?awesome|angular|vue(\.global)?|"
    r"react(-dom)?(\.development|\.production)|highcharts|three(\.module)?|pdf(\.worker)?|sweetalert2?|toastr|"
    r"modernizr|normalize|animate|axios|knockout|backbone|handlebars|mustache|require|"
    r"plotly|mapbox-gl|ol|openlayers|filesaver|xlsx(\.full)?|jszip|socket\.io)"
    r"([.-][0-9][\w.-]*)?(\.(min|slim|bundle|esm|umd|full|all))*\.(js|css|mjs)$",
    re.IGNORECASE,
)
SCRATCH_DIRS = {"_to_delete", "to_delete", "tmp", "temp", "claude outputs", "_archive", "archive", "backup", "backups"}
EXCLUDED_FILES = {
    "package-lock.json", "yarn.lock", "pnpm-lock.yaml", "bun.lockb", "bun.lock", "pubspec.lock",
    "Podfile.lock", "composer.lock", "Cargo.lock", "poetry.lock", "Gemfile.lock",
}
EXCLUDED_SUFFIXES = (
    ".min.js", ".min.css", ".map", ".g.dart", ".freezed.dart", ".pb.go", ".bundle.js",
    ".chunk.js", "-lock.json", ".designer.cs", "modelsnapshot.cs",  # EF / WinForms generated
)


def language_of(path: str) -> str | None:
    parts = path.split("/")
    name = parts[-1]
    lname = name.lower()
    if name in EXCLUDED_FILES or lname.endswith(EXCLUDED_SUFFIXES) or VENDOR_FILE_RE.match(name):
        return None
    prev = ""
    for p in parts[:-1]:
        lp = p.lower()
        # vendored/build output, hidden folders (.tmp-assets, browser profiles…), scratch folders
        if (p in EXCLUDED_DIRS or p.startswith(".") or lp in SCRATCH_DIRS or lp in VENDOR_DIRS
                or (lp == "lib" and prev in WEB_ASSET_PARENTS)):
            return None
        prev = lp
    dot = name.rfind(".")
    if dot <= 0:
        return None
    return LANGS.get(name[dot:].lower())


# ---------------------------------------------------------------- git helpers
def git(repo: Path, *args: str) -> str:
    return subprocess.run(
        ["git", "-C", str(repo), *args], check=True, capture_output=True, text=True,
        encoding="utf-8", errors="replace",
    ).stdout


def local_day(iso: str) -> str:
    return dt.datetime.fromisoformat(iso).astimezone(TZ).date().isoformat()


def default_branch(repo: Path, hint: str | None) -> tuple[str, str] | None:
    """Return (branch name, git ref) for the default branch, in a bare clone or a CI checkout."""
    def ok(ref: str) -> bool:
        try:
            git(repo, "rev-parse", "--verify", "--quiet", ref)
            return True
        except subprocess.CalledProcessError:
            return False
    if hint:
        for ref in (f"refs/remotes/origin/{hint}", f"refs/heads/{hint}"):
            if ok(ref):
                return hint, ref
    try:
        ref = git(repo, "symbolic-ref", "HEAD").strip()
        if ok(ref):
            return ref.removeprefix("refs/heads/"), ref
    except subprocess.CalledProcessError:
        pass
    heads = git(repo, "for-each-ref", "--format=%(refname)", "refs/heads").split()
    return (heads[0].removeprefix("refs/heads/"), heads[0]) if heads else None


def commits_per_day(repo: Path) -> dict[str, int]:
    out = git(repo, "log", "--all", "--no-merges", "--format=%H\t%aI")
    seen, per_day = set(), defaultdict(int)
    for line in out.splitlines():
        h, _, iso = line.partition("\t")
        if h in seen or not iso:
            continue
        seen.add(h)
        per_day[local_day(iso)] += 1
    return per_day


def snapshots(repo: Path, branch: str):
    out = git(
        repo, "log", branch, "--first-parent", "--reverse", "--no-renames",
        "--diff-merges=first-parent", "--numstat", "--format=@@%H\t%cI",
    )
    langs: dict[str, int] = defaultdict(int)
    result: dict[str, dict] = {}
    cur_day = None

    def close_day():
        if cur_day is not None:
            result[cur_day]["langs"] = {k: v for k, v in langs.items() if v > 0}
            result[cur_day]["loc"] = sum(result[cur_day]["langs"].values())

    for line in out.splitlines():
        if line.startswith("@@"):
            sha, _, iso = line[2:].partition("\t")
            day = local_day(iso)
            if cur_day is not None and day < cur_day:
                day = cur_day
            if day != cur_day:
                close_day()
                cur_day = day
                result.setdefault(day, {"add": 0, "del": 0})
            result[day]["sha"] = sha
            continue
        if not line.strip() or cur_day is None:
            continue
        a, r, path = line.split("\t", 2)
        if a == "-":
            continue
        lang = language_of(path)
        if not lang:
            continue
        a, r = int(a), int(r)
        langs[lang] += a - r
        result[cur_day]["add"] += a
        result[cur_day]["del"] += r
    close_day()
    return result


def tree_size(repo: Path, sha: str) -> int:
    total = 0
    for line in git(repo, "ls-tree", "-r", "-l", sha).splitlines():
        meta = line.split("\t", 1)[0].split()
        if len(meta) == 4 and meta[1] == "blob" and meta[3] != "-":
            total += int(meta[3])
    return total


# ---------------------------------------------------------------- file-level detail
# Powers the Evolution (Gource-style), Code map (CodeCharta-style) and Graph (import graph) views:
#   files  : source files at HEAD of the default branch -> [path index, lines, language index, commits]
#   events : every first-parent commit on the default branch -> [day offset, [path index*3 + op]]
#            op 0 = added, 1 = modified, 2 = deleted (source files only)
#   deps   : import links between HEAD files -> [from file index, to file index]
MAX_FILES = 6000
MAX_CHANGES = 80_000
MAX_BLOB = 1_500_000
DEP_LANGS = {"TypeScript", "JavaScript", "Dart", "Python", "Vue", "Svelte", "Astro", "HTML", "CSS"}
JS_IMPORT_RE = re.compile(
    r"""(?:\bimport\s[^'"`;]*?\bfrom\s*|\bexport\s[^'"`;]*?\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*|\bimport\s+)['"]([^'"\n]+)['"]""")
DART_IMPORT_RE = re.compile(r"""^\s*(?:import|export|part)\s+['"]([^'"]+)['"]""", re.M)
PY_IMPORT_RE = re.compile(r"""^\s*(?:from\s+(\.*[\w.]*)\s+import\s+([\w*, ()]+)|import\s+([\w.]+))""", re.M)
HTML_REF_RE = re.compile(r"""<(?:script|link|img)\b[^>]*?\b(?:src|href)\s*=\s*['"]([^'"#?]+)""", re.I)
CSS_IMPORT_RE = re.compile(r"""@import\s+(?:url\()?\s*['"]?([^'")\s;]+)""")
RESOLVE_EXTS = ("", ".ts", ".tsx", ".js", ".jsx", ".mjs", ".vue", ".svelte", ".dart", ".py", ".css", ".scss",
                "/index.ts", "/index.tsx", "/index.js", "/index.jsx", "/__init__.py")


def read_blobs(repo: Path, shas: list[str]) -> list[bytes | None]:
    """Contents of many blobs with one git process."""
    proc = subprocess.Popen(["git", "-C", str(repo), "cat-file", "--batch"],
                            stdin=subprocess.PIPE, stdout=subprocess.PIPE)
    out: list[bytes | None] = []
    try:
        for sha in shas:
            proc.stdin.write(sha.encode() + b"\n"); proc.stdin.flush()
            header = proc.stdout.readline().split()
            if len(header) < 3:
                out.append(None); continue
            size = int(header[2])
            data = proc.stdout.read(size); proc.stdout.read(1)
            out.append(data if size <= MAX_BLOB else None)
    finally:
        proc.stdin.close(); proc.wait()
    return out


def norm_path(p: str) -> str:
    parts: list[str] = []
    for seg in p.split("/"):
        if seg in ("", "."):
            continue
        if seg == "..":
            if parts:
                parts.pop()
            continue
        parts.append(seg)
    return "/".join(parts)


def import_specs(path: str, lang: str, text: str) -> list[str]:
    """Repo-relative candidate paths this file imports (external packages are skipped)."""
    here = path.rsplit("/", 1)[0] if "/" in path else ""
    out: list[str] = []
    if lang in ("TypeScript", "JavaScript", "Vue", "Svelte", "Astro"):
        for m in JS_IMPORT_RE.finditer(text):
            spec = m.group(1)
            if spec.startswith("."):
                out.append(norm_path(f"{here}/{spec}"))
            elif spec.startswith(("@/", "~/")):  # common src/ alias
                out += [norm_path(f"src/{spec[2:]}"), norm_path(spec[2:])]
            elif spec.startswith("/"):
                out.append(norm_path(spec))
    elif lang == "Dart":
        for m in DART_IMPORT_RE.finditer(text):
            spec = m.group(1)
            if spec.startswith("dart:"):
                continue
            if spec.startswith("package:"):
                rest = spec.split("/", 1)[1] if "/" in spec else ""
                out.append("lib/" + rest)  # matched by suffix later (packages may sit in a sub-folder)
            else:
                out.append(norm_path(f"{here}/{spec}"))
    elif lang == "Python":
        for m in PY_IMPORT_RE.finditer(text):
            mod = m.group(1) or m.group(3) or ""
            if mod.startswith("."):
                dots = len(mod) - len(mod.lstrip("."))
                base = here.split("/") if here else []
                base = base[: max(0, len(base) - (dots - 1))]
                tail = mod.lstrip(".").replace(".", "/")
                if tail:
                    out.append(norm_path("/".join(base + [tail])))
                else:  # from . import a, b
                    for name in re.findall(r"\w+", m.group(2) or ""):
                        out.append(norm_path("/".join(base + [name])))
            elif mod:
                out.append(mod.replace(".", "/"))
    elif lang == "HTML":
        for m in HTML_REF_RE.finditer(text):
            spec = m.group(1)
            if "://" not in spec and not spec.startswith("//") and not spec.startswith("data:"):
                out.append(norm_path(spec if spec.startswith("/") else f"{here}/{spec}"))
    elif lang == "CSS":
        for m in CSS_IMPORT_RE.finditer(text):
            spec = m.group(1)
            if "://" not in spec:
                out.append(norm_path(f"{here}/{spec}"))
    return out


def detail(repo: Path, ref: str, first_day: str) -> dict:
    day0 = dt.date.fromisoformat(first_day)
    # ---- files at HEAD
    entries = []
    for line in git(repo, "ls-tree", "-r", "-l", ref).splitlines():
        meta, path = line.split("\t", 1)
        mode, typ, sha, size = meta.split()
        if typ != "blob" or size == "-":
            continue
        lang = language_of(path)
        if lang:
            entries.append((path, sha, lang, int(size)))
    truncated = len(entries) > MAX_FILES
    if truncated:
        entries = sorted(entries, key=lambda e: -e[3])[:MAX_FILES]
    blobs = read_blobs(repo, [e[1] for e in entries])

    paths: list[str] = []
    pidx: dict[str, int] = {}

    def P(p: str) -> int:
        i = pidx.get(p)
        if i is None:
            i = pidx[p] = len(paths)
            paths.append(p)
        return i

    langs: list[str] = []
    lidx: dict[str, int] = {}
    files, texts = [], []
    for (path, _sha, lang, _size), data in zip(entries, blobs):
        if data is None or b"\0" in data[:8000]:
            continue
        loc = data.count(b"\n") + (1 if data and not data.endswith(b"\n") else 0)
        if lang not in lidx:
            lidx[lang] = len(langs); langs.append(lang)
        files.append([P(path), loc, lidx[lang], 0])
        texts.append((path, lang, data))

    # ---- per-commit file changes (Gource-style log)
    # every non-merge commit reachable from the default branch, oldest first (merged PR
    # branches show their individual commits, as in Gource)
    log = git(repo, "log", ref, "--no-merges", "--date-order", "--reverse", "--no-renames",
              "--name-status", "--format=@@%aI")
    events: list[list] = []
    changes = 0
    churn: dict[str, int] = defaultdict(int)
    cur = None
    for line in log.splitlines():
        if line.startswith("@@"):
            off = max(0, (dt.datetime.fromisoformat(line[2:]).astimezone(TZ).date() - day0).days)
            cur = [off, []]
            events.append(cur)
            continue
        if not line.strip() or cur is None or changes >= MAX_CHANGES:
            continue
        status, _, path = line.partition("\t")
        op = {"A": 0, "M": 1, "D": 2}.get(status[:1], 1)
        if not language_of(path):
            continue
        cur[1].append(P(path) * 3 + op)
        churn[path] += 1
        changes += 1
    events = sorted((e for e in events if e[1]), key=lambda e: e[0])
    for f in files:
        f[3] = churn.get(paths[f[0]], 0)

    # ---- import links between HEAD files
    by_path = {paths[f[0]]: i for i, f in enumerate(files)}
    by_noext: dict[str, int] = {}
    for p, i in by_path.items():
        stem = p.rsplit(".", 1)[0]
        by_noext.setdefault(stem, i)
    deps: set[tuple[int, int]] = set()
    for i, (path, lang, data) in enumerate(texts):
        if lang not in DEP_LANGS:
            continue
        try:
            text = data.decode("utf-8", "replace")
        except Exception:
            continue
        for cand in import_specs(path, lang, text):
            j = None
            for ext in RESOLVE_EXTS:
                j = by_path.get(cand + ext)
                if j is not None:
                    break
            if j is None:
                j = by_noext.get(cand)
            if j is None and re.search(r"\.(m?jsx?|cjs)$", cand):  # ESM TypeScript imports "./x.js" for x.ts
                j = by_noext.get(cand.rsplit(".", 1)[0])
            if j is None and lang in ("Dart", "Python"):  # package-relative: match by suffix
                for ext in (".dart", ".py", "/__init__.py"):
                    suffix = "/" + cand + ext
                    j = next((k for p, k in by_path.items() if p.endswith(suffix) or p == cand + ext), None)
                    if j is not None:
                        break
            if j is not None and j != i:
                deps.add((i, j))
        if len(deps) > 40_000:
            break

    return {
        "v": 1, "langs": langs, "paths": paths, "files": files, "events": events,
        "deps": sorted(deps), "truncated": truncated or changes >= MAX_CHANGES,
    }


def tags(repo: Path) -> list[dict]:
    out = git(repo, "for-each-ref", "refs/tags", "--format=%(refname:short)\t%(creatordate:iso-strict)")
    res = []
    for line in out.splitlines():
        name, _, iso = line.partition("\t")
        if iso:
            res.append({"name": name, "d": local_day(iso)})
    return res


def collect_repo(repo: Path, meta: dict) -> dict | None:
    found = default_branch(repo, meta.get("default_branch"))
    if not found:
        return None
    branch, ref = found
    cpd = commits_per_day(repo)
    snaps = snapshots(repo, ref)
    days = sorted(set(cpd) | set(snaps))
    if not days:
        return None
    series = []
    last_loc, last_size, last_langs = 0, 0, {}
    for d in days:
        s = snaps.get(d)
        if s:
            last_loc = s["loc"]
            last_langs = s["langs"]
            last_size = tree_size(repo, s["sha"])
        series.append({
            "d": d,
            "c": cpd.get(d, 0),
            "a": s["add"] if s else 0,
            "r": s["del"] if s else 0,
            "loc": last_loc,
            "size": last_size,
            "langs": last_langs if s else None,  # only emitted when it changed
        })
    for row in series:
        if row["langs"] is None:
            del row["langs"]
    try:
        extra = {"detail": detail(repo, ref, days[0])}
    except Exception as e:  # file-level views are a bonus; never lose the main stats over them
        print(f"detail skipped: {type(e).__name__}", file=sys.stderr)
        extra = {}
    return {
        "name": meta["name"],
        "private": meta.get("private", True),
        "language": meta.get("language"),
        "description": meta.get("description"),
        "created_at": meta.get("created_at"),
        "pushed_at": meta.get("pushed_at"),
        "archived": meta.get("archived", False),
        "default_branch": branch,
        "first_day": days[0],
        "total_commits": sum(cpd.values()),
        "series": series,
        "tags": tags(repo),
        **extra,
    }


# ---------------------------------------------------------------- GitHub
def gh_get(url: str, token: str):
    req = urllib.request.Request(url, headers={
        "Authorization": f"Bearer {token}", "Accept": "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "repo-timelapse",
    })
    with urllib.request.urlopen(req) as r:
        return json.load(r)


def list_repos(token: str, owner: str) -> list[dict]:
    repos, page = [], 1
    while True:
        batch = gh_get(f"https://api.github.com/user/repos?affiliation=owner&per_page=100&page={page}", token)
        repos += batch
        if len(batch) < 100:
            break
        page += 1
    keep = []
    for r in repos:
        if r["owner"]["login"].lower() != owner.lower() or r.get("fork"):
            continue
        keep.append({k: r.get(k) for k in (
            "name", "private", "language", "description", "created_at", "pushed_at",
            "archived", "default_branch", "size")})
    return keep


def sync_clone(clones: Path, owner: str, name: str, token: str) -> Path:
    dest = clones / f"{name}.git"
    url = f"https://x-access-token:{token}@github.com/{owner}/{name}.git"
    if dest.exists():
        subprocess.run(["git", "-C", str(dest), "fetch", "--quiet", "--prune", "--tags", url,
                        "+refs/heads/*:refs/heads/*"], check=True, capture_output=True)
    else:
        subprocess.run(["git", "clone", "--bare", "--quiet", url, str(dest)], check=True, capture_output=True)
    return dest


# ---------------------------------------------------------------- main
def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--clones", type=Path, help="folder of bare clones named <repo>.git")
    ap.add_argument("--single", type=Path, help="collect one checked-out repo (CI mode)")
    ap.add_argument("--meta-json", type=Path, help="GitHub repo metadata for --single")
    ap.add_argument("--repos-json", type=Path, help="metadata list (as returned by GitHub)")
    ap.add_argument("--fetch", action="store_true", help="list + clone/fetch repos via GH_TOKEN")
    ap.add_argument("--owner", default=os.environ.get("GITHUB_REPOSITORY_OWNER", ""))
    ap.add_argument("--exclude", default=os.environ.get("TIMELAPSE_EXCLUDE", ""),
                    help="comma-separated repo names to skip")
    ap.add_argument("--out", required=True, type=Path)
    ap.add_argument("--verbose", action="store_true")
    args = ap.parse_args()

    if args.single:
        meta = json.loads(args.meta_json.read_text()) if args.meta_json else {"name": args.single.name}
        meta = {k: meta.get(k) for k in (
            "name", "private", "language", "description", "created_at", "pushed_at", "archived", "default_branch")}
        res = collect_repo(args.single, meta)
        args.out.write_text(json.dumps({
            "generated_at": dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds"),
            "tz": str(TZ), "repo": res,
        }, separators=(",", ":")))
        print("collected" if res else "no history on the default branch", file=sys.stderr)
        return 0

    if not args.clones:
        ap.error("--clones or --single is required")
    args.clones.mkdir(parents=True, exist_ok=True)
    excluded = {x.strip().lower() for x in args.exclude.split(",") if x.strip()}

    if args.fetch:
        token = os.environ["GH_TOKEN"]
        metas = list_repos(token, args.owner)
    elif args.repos_json:
        metas = json.loads(args.repos_json.read_text())
    else:
        metas = [{"name": p.name.removesuffix(".git")} for p in sorted(args.clones.glob("*.git"))]

    out_repos, failed = [], 0
    for i, meta in enumerate(metas, 1):
        if meta["name"].lower() in excluded or meta.get("size") == 0:
            continue
        label = meta["name"] if args.verbose else f"repo {i}/{len(metas)}"
        try:
            path = (sync_clone(args.clones, args.owner, meta["name"], os.environ["GH_TOKEN"])
                    if args.fetch else args.clones / f"{meta['name']}.git")
            res = collect_repo(path, meta)
            if res:
                out_repos.append(res)
            print(f"ok   {label}", file=sys.stderr)
        except Exception as e:  # keep going; one bad repo shouldn't kill the run
            failed += 1
            print(f"FAIL {label}: {type(e).__name__}", file=sys.stderr)

    out = {
        "generated_at": dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds"),
        "tz": str(TZ),
        "owner": args.owner,
        "repos": sorted(out_repos, key=lambda r: r["first_day"]),
    }
    args.out.write_text(json.dumps(out, separators=(",", ":")))
    print(f"{len(out_repos)} repos collected, {failed} failed", file=sys.stderr)
    return 1 if failed and not out_repos else 0


if __name__ == "__main__":
    sys.exit(main())
