# Repo Timelapse

An animated, private dashboard of my GitHub repos: **commits**, **lines of code** and **repo size** over time. Each metric has an animated version (exportable as MP4/WebM) and a static version (exportable as PNG/SVG/CSV).

**Live:** https://zaahieradams.github.io/repo-timelapse/ (Google sign-in; only `zaahier.ada@gmail.com` can see data)

This repo is public, but it only holds code. The stats, which include private repo names, live in Supabase behind Google sign-in.

## How it works

```
 push to any of my repos
   └─ .github/workflows/repo-timelapse.yml  (3-line caller, no secrets)
        └─ uses ZaahierAdams/repo-timelapse/.github/workflows/repo-stats.yml@main
             ├─ checks out that repo's full history with its own built-in GITHUB_TOKEN
             ├─ collector/collect.py --single  → commits / lines / size / languages per day
             └─ POST + GitHub OIDC token ──▶ Supabase edge function ──▶ repo_stats.repos (private schema)
                                                                              │ public.repo_timelapse_get()
                                       GitHub Pages ◀── Vite app ◀── signed-in browser (owner's Google identity only)
```

There are **no personal access tokens and no secrets**. The ingest function accepts a repo's stats only when GitHub signs a token saying they came from the reusable workflow above, on `main` of this repo, running in a repo owned by `ZaahierAdams` (owner id `58355846`). The repo's name and visibility come from that signed token, never from the request body.

- **`collector/collect.py`** builds a daily series per repo straight from git:
  - **Commits:** non-merge commits on any branch, dated by author time (Africa/Johannesburg).
  - **Lines of code:** a running sum of `git log --numstat` along the default branch's first-parent history, counting source files only. Lockfiles, minified or generated files (including EF `*.Designer.cs`), build output, `node_modules`, vendored libraries (`libs/`, `wwwroot/lib/`, `third_party/`, committed copies of jQuery, Bootstrap, D3, Moment, ECharts …), hidden folders and scratch/backup folders (`_to_delete`, `Claude outputs`, `backup`, …) are excluded. Flutter's top-level `lib/` is real code and is counted. At HEAD this matches an actual line count of the same files.
  - **Size:** total bytes of all tracked files (`git ls-tree -l`) at the end of each active day, assets included.
  - **Languages:** lines of code per language, snapshotted daily.
- **`supabase/`** contains the schema and RPCs (`migrations/`) and the ingest function. Both are deployed to the Nest-app Supabase project. The data sits in its own `repo_stats` schema, which the Supabase API doesn't expose.
- **`web/`** is a Vite + TypeScript app with a hand-written Canvas renderer, and is deployed to GitHub Pages by `deploy.yml`.

## Views

Five tabs share the same repo selection, date range and playhead:

- **Timeline**: the animated line chart, language mix and daily-commit heatmap.
- **City** (after [Git City](https://github.com/srizzon/git-city) and CodeCharta): each repo is a building. Height follows the selected metric, width follows lines of code, colour is the main language, and the windows light up when the repo had commits in the last two weeks. Buildings rise on their first commit, and a ring pulses off the roof on each commit day. Click a building for details and links to its Code map, Graph or GitHub page.
- **Evolution** (after [Gource](https://gource.io/)): you're at the centre, and every repo branches out into its folders and files. Files sprout when added, flash when changed and fade when deleted, with beams from your avatar to whatever was touched. Drag to pan, scroll to zoom, double-click to re-centre.
- **Code map** (after [CodeCharta](https://codecharta.com/)): a 3D treemap of one repo, or of all selected repos side by side. Folders are plates and files are blocks: footprint = lines, height = times changed (or lines), colour = language, age or hotspots. Files appear as the playhead reaches the day they were added.
- **Graph** (after Orbis): a 3D import graph. Files are nodes, arrows are imports, and faint branches show the folder structure. Hover to see a file's neighbours, click to fly to it.

**Zooming in.** City, Evolution, Code map and Graph share one zoom level, shown as a breadcrumb at the top left (all repos › repo › folder › …):

- Click a repo or folder to step into it. In City, double-click a building or use **Step inside**. Use ↑ or the breadcrumb to step back out, or the repo name in the breadcrumb to jump straight to any repo.
- Inside a repo, City's buildings are that repo's folders and files, growing with its commit history. Evolution becomes that repo's own Gource-style replay, and Code map and Graph show just that folder.
- While you're inside a repo, the "From first selected repo" range starts at that repo's first commit, so its history plays from the beginning.

Every view exports a PNG snapshot, and the time-based ones can record a video of the whole timelapse. Keys <kbd>1</kbd>–<kbd>5</kbd> switch tabs.

The file-level views use a `detail` block that the collector adds per repo: source files at HEAD (lines, language, commit count), every non-merge commit's added, changed and deleted files, and imports resolved between files (TypeScript/JavaScript, Dart, Python, HTML, CSS). A repo gets it the next time its workflow runs.

## Sound and effects

Playback is meant to feel like a highlight reel:

- **Music**: a synthwave soundtrack generated live with Web Audio (no audio files). It follows the playhead: it builds as the timelapse goes on, gets busier when lots is being committed, powers down when you pause and lands on a big chord at the end.
- **Sound effects**, all in key and on the beat: each repo has its own bell note for commits, a new repo lands with a boom, round-number milestones get a fanfare, overtakes get a whoosh, and record days and streaks get a run of notes. In **Evolution**, added files ring, changed files tick and deleted files zap.
- **On screen**: sparks from every line tip, shockwaves when a repo starts, banners for milestones (1k, 2.5k, 5k, 10k … lines; 10, 25, 50, 100 … commits), callouts for overtakes, new leaders, record days and streaks, a commit combo counter, confetti, and a finale with the final total. Evolution adds bursts, glowing beams and a files-in-flight meter.
- The speaker button in the top bar switches **music** and **sound effects** on and off separately and sets the volume (<kbd>M</kbd> mutes). Browsers only allow sound after a click or key press, so it starts on your first interaction. The choice is remembered on this browser.
- Video exports include the sound when it's on.
- If a device can't keep up during playback, the effects lighten automatically. Set `localStorage["rt-fx"] = "full"` to keep everything on. With *reduce motion* switched on in the OS, the big motion effects are skipped.

## Features

- Animated line race: lines draw forward behind a moving date cursor, the y-axis rescales smoothly, labels follow each line's tip, and a new repo appears with a shockwave on its first commit. The summary tiles count up with the playhead.
- Static view with a crosshair tooltip showing every repo's value on the hovered day.
- **Cumulative** or **per week** (commits per week, or net change in lines or size per week), plus log scale and an all-repos total line.
- Date range presets and custom ranges. The default, **From first selected repo**, starts on the first commit of the earliest repo that's switched on, so ticking an old repo stretches the timeline back to it. On a first visit only repos with commits since May 2026 are switched on.
- Playback at 0.25×, 0.5×, 1×, 2×, 4×, 10× and 20×.
- On desktop the whole dashboard fits one screen: the chart fills the height that's left, with the live language mix and the daily commit heatmap in a column beside it. Smaller screens stack and scroll.
- Summary tiles, plus a data table (table icon, top right).
- Stays current on its own: it checks for new pushes every minute while the tab is visible (and whenever you come back to it), and the *Updated …* button in the top bar checks right away. A GitHub icon links to your profile.
- Exports:
  - PNG (3200×1800) and SVG.
  - CSV of the current view.
  - Video in 16:9, 1:1 and 9:16 (MP4 where the browser supports it, otherwise WebM), with the effects and, when sound is on, the soundtrack.
- **Repos** picker in the toolbar: sort by newest (default), oldest or name, search, tick repos on or off, **Only** to show just one (click it again to bring the rest back), All / None / Invert (limited to the search matches when you've typed one), and a switch for idle repos. Enter in the search box shows only the top match. Your selection is remembered on this browser.
- The URL keeps the current view, so links are shareable; a shared link's repo selection takes precedence over the remembered one.
- Keyboard: <kbd>M</kbd> sound on/off, <kbd>Space</kbd> play/pause, <kbd>←</kbd>/<kbd>→</kbd> step a day (hold <kbd>Shift</kbd> for a week), <kbd>Home</kbd> restart, <kbd>Esc</kbd> closes menus.

## Install as an app

The site is a PWA. On Android or desktop Chrome/Edge, use the install icon in the top bar (or the browser's *Install app* menu). On iPhone or iPad, open it in Safari and choose **Share → Add to Home Screen**. The service worker caches only the app's own files; sign-in and the stats always come live from Supabase.

## How stats are collected

Stats reach Supabase in two ways, and you don't need to do anything for either:

- **Fast path (uses your private Actions minutes):** each repo has `.github/workflows/repo-timelapse.yml`, which runs on pushes to its default branch. Stats land within about a minute. Pushes to other branches skip it, so they cost nothing.
- **Fallback (free):** the [Collect stats](.github/workflows/collect-all.yml) workflow runs every 15 minutes in this public repo. Public repos' Actions minutes are free, so the private-repo budget doesn't affect it. It asks Supabase what it already has and collects only repos pushed since. When the Actions budget is used up, GitHub won't start the fast path, and this catches up within 15 minutes. It also picks up brand-new repos on its own.

New repos are included automatically. The collector reads them straight away, and [Auto-include new repos](.github/workflows/auto-include.yml) adds the fast-path workflow file to them within the hour (empty repos after their first push).

Both use the `REPO_TIMELAPSE_INSTALLER` secret, a fine-grained token for all repositories with **Contents** and **Workflows** set to *Read and write*. Set it up once: on GitHub, go to **Settings → Developer settings → Fine-grained tokens**, then add the token to this repo under **Settings → Secrets and variables → Actions**. When it expires, generate a new one and replace the secret. To re-collect everything, open **Actions → Collect stats → Run workflow** and tick *Re-collect every repo*.

To keep a repo out, list it in the Actions variable `TIMELAPSE_EXCLUDE` (comma-separated names), then run `select public.repo_timelapse_delete_repo('<name>');` in Supabase.

## Classic version

The switch in the top bar flips to the classic version: the app as it was before the sound-and-effects update. It is built from the [`classic`](../../tree/classic) branch and served from `/repo-timelapse/classic/`. The choice is remembered on that browser. Both versions share the same sign-in and data.

## Local development

```bash
cd web && npm install
# with real auth:
npm run dev                       # http://localhost:5173/repo-timelapse/
# with a local stats file and no auth (dev only):
python ../collector/collect.py --clones ~/clones --out __local/stats.json   # bare clones named <repo>.git
open "http://localhost:5173/repo-timelapse/?local=1"
```

`web/__local/` is gitignored, so stats never land in this public repo.
