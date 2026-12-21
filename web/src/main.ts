import "@fontsource-variable/inter";
import "@fontsource-variable/space-grotesk";
import "./style.css";
import { createClient, type User } from "@supabase/supabase-js";
import {
  buildView, commitsPerDay, fmtBytes, fmtCompact, fmtDate, fmtInt, fmtMetric, fmtMonth, fmtSigned, fromDay,
  fmtMonthYear, kpis, languageMix, METRIC_LABEL, prepare, toDay, valueAt,
  type Dataset, type Metric, type Mode, type Prepared, type Universe, type View,
} from "./data";
import { drawFrame, indexFromX, logFloor, yTarget, type FrameOpts, type Layout, type Theme } from "./chart";
import { bestVideoType, download, exportPNG, exportSVG, recordVideo, withAudio } from "./export";
import { sound } from "./audio";
import { getLook, goLook } from "./look";
import { TimelineFx, type FxSound } from "./fx";
import { clearDetailCache, loadDetails, setDetailFetcher, type RawDetail } from "./detail";
import type { Tab, ViewCtx, ViewFactory, VisualView } from "./views/common";

// visual views load on demand (three.js etc. only when a 3D view is opened)
const VIEWS: Record<Exclude<Tab, "timeline">, () => Promise<{ default: ViewFactory }>> = {
  city: () => import("./views/city"),
  evolution: () => import("./views/evolution"),
  codemap: () => import("./views/codemap"),
  graph: () => import("./views/graph"),
};
const TABS: { id: Tab; label: string; hint: string }[] = [
  { id: "timeline", label: "Timeline", hint: "Line chart of commits, lines and size over time" },
  { id: "city", label: "City", hint: "Every repo as a building that grows over time" },
  { id: "evolution", label: "Evolution", hint: "Gource-style: files sprouting and changing, commit by commit" },
  { id: "codemap", label: "Code map", hint: "CodeCharta-style 3D map of a repo's folders and files" },
  { id: "graph", label: "Graph", hint: "3D graph of which files import which" },
];
const REFRESH_MS = 60_000;

// ---------------------------------------------------------------- config
const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL || "https://kseznvlerqpdbabnxrja.supabase.co";
const SUPABASE_KEY = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY || "sb_publishable_K7TTcCndu0D0zieZrCTIeQ_n187w5rn";
const ALLOWED_EMAIL = "zaahier.ada@gmail.com";
// On a first visit (nothing remembered, no h= in the URL) only repos with commits since this day
// are selected; the timeline then starts at the earliest selected repo.
const FIRST_VISIT_ACTIVE_SINCE = "2026-05-01";
const CREDIT = "Repo Timelapse · github.com/ZaahierAdams";

// Categorical palette (validated set; slot order is the CVD-safety mechanism — don't reorder).
const PALETTE = {
  light: ["#2a78d6", "#eb6834", "#1baf7a", "#eda100", "#e87ba4", "#008300", "#6250d6", "#e34948"],
  dark: ["#3987e5", "#d95926", "#199e70", "#c98500", "#d55181", "#0ca30c", "#9085e9", "#e66767"],
};

const sb = createClient(SUPABASE_URL, SUPABASE_KEY, {
  auth: { persistSession: true, detectSessionInUrl: true, flowType: "pkce", storageKey: "repo-timelapse-auth" },
});

const app = document.getElementById("app")!;
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

const ICON = {
  mark: `<svg class="mark" viewBox="0 0 32 32" aria-hidden="true"><defs><linearGradient id="mkg" x1="0" y1="1" x2="1" y2="0"><stop offset="0" stop-color="#4cc9f0"/><stop offset=".5" stop-color="#a78bfa"/><stop offset="1" stop-color="#ff5ea8"/></linearGradient></defs><rect x=".5" y=".5" width="31" height="31" rx="9" fill="var(--surface-2)" stroke="url(#mkg)"/><path class="mk-line" d="M6 23 L12 16 L17 19 L26 8" fill="none" stroke="url(#mkg)" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round" pathLength="1"/><circle class="mk-dot" cx="26" cy="8" r="3" fill="#fff"/></svg>`,
  google: `<svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true"><path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z"/><path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/><path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z"/><path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z"/></svg>`,
  play: `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 2.5v11l9-5.5z" fill="currentColor"/></svg>`,
  pause: `<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="3.5" y="2.5" width="3" height="11" rx="1" fill="currentColor"/><rect x="9.5" y="2.5" width="3" height="11" rx="1" fill="currentColor"/></svg>`,
  restart: `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 8a5 5 0 1 0 1.5-3.6M3 2.5V5h2.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
  loop: `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 7V6a2 2 0 0 1 2-2h8l-2-2M13.5 9v1a2 2 0 0 1-2 2h-8l2 2" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
  download: `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 2.5v8M4.5 7 8 10.5 11.5 7M3 13.5h10" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
  calendar: `<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="2.5" y="3.5" width="11" height="10" rx="2" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M2.5 6.5h11M5.5 2v3M10.5 2v3" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>`,
  sun: `<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="3" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M8 1.5v1.5M8 13v1.5M1.5 8H3M13 8h1.5M3.4 3.4l1 1M11.6 11.6l1 1M3.4 12.6l1-1M11.6 4.4l1-1" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>`,
  moon: `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M13 9.5A5.5 5.5 0 0 1 6.5 3a5.5 5.5 0 1 0 6.5 6.5z" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/></svg>`,
  out: `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M6 3H4a1.5 1.5 0 0 0-1.5 1.5v7A1.5 1.5 0 0 0 4 13h2M10 5l3 3-3 3M13 8H6.5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
  repos: `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 2.2 14 5 8 7.8 2 5z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/><path d="M2 8l6 2.8L14 8M2 11l6 2.8 6-2.8" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
  search: `<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="7" cy="7" r="4.25" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="m10.2 10.2 3.3 3.3" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>`,
  table: `<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="2.5" y="3" width="11" height="10" rx="1.8" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M2.5 6.5h11M2.5 9.8h11M6.5 6.5V13" stroke="currentColor" stroke-width="1.4"/></svg>`,
  install: `<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="4" y="1.5" width="8" height="13" rx="1.8" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M8 4.5v5M6 7.7 8 9.7l2-2" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
  close: `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="m4 4 8 8M12 4l-8 8" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>`,
  github: `<svg viewBox="0 0 16 16" aria-hidden="true"><path fill="currentColor" d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0 0 16 8c0-4.42-3.58-8-8-8z"/></svg>`,
  refresh: `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M13.5 8A5.5 5.5 0 1 1 11.9 4.1M13.5 2v3.5H10" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
  speaker: `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 6h2.2L8 3.2v9.6L4.7 10H2.5z" fill="currentColor"/><path d="M10.5 5.6a3.4 3.4 0 0 1 0 4.8M12.3 3.8a6 6 0 0 1 0 8.4" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>`,
  muted: `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 6h2.2L8 3.2v9.6L4.7 10H2.5z" fill="currentColor"/><path d="m10.5 6 3.5 4M14 6l-3.5 4" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>`,
  music: `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M6 12.2V3.6l7-1.6v8.4" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/><circle cx="4.4" cy="12.2" r="1.8" fill="currentColor"/><circle cx="11.4" cy="10.6" r="1.8" fill="currentColor"/></svg>`,
  spark: `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 1.5 9.4 6.6 14.5 8 9.4 9.4 8 14.5 6.6 9.4 1.5 8 6.6 6.6z" fill="currentColor"/></svg>`,
  chev: `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="m4.5 6.5 3.5 3.5 3.5-3.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
  image: `<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="2" y="2.5" width="12" height="11" rx="2" fill="none" stroke="currentColor" stroke-width="1.4"/><circle cx="6" cy="6.3" r="1.3" fill="currentColor"/><path d="m2.5 12 3.8-3.6 2.6 2.4 1.9-1.7 2.7 2.6" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/></svg>`,
  vector: `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 13 13 3" stroke="currentColor" stroke-width="1.4"/><rect x="1.5" y="11.5" width="3" height="3" rx=".6" fill="none" stroke="currentColor" stroke-width="1.3"/><rect x="11.5" y="1.5" width="3" height="3" rx=".6" fill="none" stroke="currentColor" stroke-width="1.3"/></svg>`,
  video: `<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="1.5" y="3.5" width="9.5" height="9" rx="2" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="m11 7 3.5-2v6L11 9" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/></svg>`,
  csv: `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 1.5h5.5L13 5v8.5a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-11a1 1 0 0 1 1-1z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/><path d="M5.5 8.5h5M5.5 11h5" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>`,
  tTimeline: `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2 13.5h12M3 11l3-4 3 2 4-5.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
  tCity: `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M1.5 14h13M3 14V7h3.5v7M6.5 14V3h4v11M10.5 14V8.5H13V14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/></svg>`,
  tEvolution: `<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="1.8" fill="currentColor"/><path d="M8 8 3.5 3.5M8 8l5-2M8 8l-1 5.5M8 8l4.5 3.5" stroke="currentColor" stroke-width="1.2"/><circle cx="3" cy="3" r="1.3" fill="currentColor"/><circle cx="13.5" cy="5.6" r="1.3" fill="currentColor"/><circle cx="6.8" cy="14" r="1.3" fill="currentColor"/><circle cx="13" cy="12" r="1.3" fill="currentColor"/></svg>`,
  tCodemap: `<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="1.5" y="1.5" width="13" height="13" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M8.5 1.5v13M8.5 8h6M1.5 10h7M4.8 10v4.5" stroke="currentColor" stroke-width="1.3"/></svg>`,
  tGraph: `<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="3.5" cy="4" r="2" fill="none" stroke="currentColor" stroke-width="1.4"/><circle cx="12.5" cy="3.5" r="1.6" fill="none" stroke="currentColor" stroke-width="1.4"/><circle cx="11" cy="12.5" r="2" fill="none" stroke="currentColor" stroke-width="1.4"/><circle cx="4" cy="12" r="1.4" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M5.4 4.6 10.9 3.8M4.6 5.8l5.4 5M11.9 5l-.6 5.5M5.4 12l3.6.4" stroke="currentColor" stroke-width="1.2"/></svg>`,
};
const TAB_ICON: Record<Tab, string> = {
  timeline: ICON.tTimeline, city: ICON.tCity, evolution: ICON.tEvolution, codemap: ICON.tCodemap, graph: ICON.tGraph,
};

// Desktop "fit" layout: chart, language mix and daily commits share one screen, no page scroll.
// Keep in sync with the matching @media block in style.css.
const FIT = matchMedia("(min-width: 1024px) and (min-height: 620px)");
const HIDDEN_KEY = "rt-hidden";
const shortDate = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
function fmtRange(a: number, b: number) {
  const ya = new Date(a * 86_400_000).getUTCFullYear(), yb = new Date(b * 86_400_000).getUTCFullYear();
  return ya === yb ? `${shortDate.format(new Date(a * 86_400_000))} – ${fmtDate(b)}` : `${fmtDate(a)} – ${fmtDate(b)}`;
}

// ---------------------------------------------------------------- gate screens
function gate(inner: string) {
  app.innerHTML = `<main class="gate"><div class="gate-card">${inner}</div></main>`;
}
function renderLoading(msg = "Loading your repos…") {
  gate(`<div class="spinner"></div><p style="margin:16px 0 0">${esc(msg)}</p>`);
}
function renderSignIn(note = "") {
  gate(`
    <div class="gate-mark">${ICON.mark}</div>
    <h1>Repo Timelapse</h1>
    <p>Commits, lines of code and repo size across every repo, animated over time.</p>
    <button class="btn-google" id="g">${ICON.google}<span>Continue with Google</span></button>
    <div class="gate-foot">${note ? esc(note) : "Private dashboard. Only the owner's Google account can see the data."}</div>`);
  document.getElementById("g")!.onclick = async () => {
    const redirectTo = location.origin + import.meta.env.BASE_URL;
    const { error } = await sb.auth.signInWithOAuth({
      provider: "google",
      options: { redirectTo, queryParams: { prompt: "select_account", login_hint: ALLOWED_EMAIL } },
    });
    if (error) renderSignIn(error.message);
  };
}
function renderDenied(email: string | undefined) {
  gate(`
    <div class="gate-mark">${ICON.mark}</div>
    <h1>This dashboard is private</h1>
    <p>${email ? `You're signed in as <b>${esc(email)}</b>, which doesn't have access.` : "This account doesn't have access."}</p>
    <button class="btn-google" id="so">Sign in with a different account</button>`);
  document.getElementById("so")!.onclick = async () => { await sb.auth.signOut(); renderSignIn(); };
}
function renderError(msg: string) {
  gate(`<h1>Something went wrong</h1><p>${esc(msg)}</p><button class="btn-google" id="rt">Try again</button>`);
  document.getElementById("rt")!.onclick = () => location.reload();
}

// ---------------------------------------------------------------- installable app (PWA)
if ("serviceWorker" in navigator && import.meta.env.PROD) {
  addEventListener("load", () => navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`).catch(() => {}));
}
interface InstallPrompt extends Event { prompt(): Promise<void>; userChoice: Promise<{ outcome: string }> }
let installPrompt: InstallPrompt | null = null;
const standalone = () => matchMedia("(display-mode: standalone)").matches || (navigator as { standalone?: boolean }).standalone === true;
const isIOS = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const syncInstall = () => {
  const b = document.getElementById("installBtn");
  if (b) b.hidden = standalone() || !(installPrompt || isIOS());
};
addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); installPrompt = e as InstallPrompt; syncInstall(); });
addEventListener("appinstalled", () => { installPrompt = null; syncInstall(); });

// ---------------------------------------------------------------- boot
const LOCAL = import.meta.env.DEV && new URLSearchParams(location.search).has("local");
/** Latest dataset (also used by auto-refresh). */
async function loadDataset(): Promise<Dataset> {
  if (LOCAL) return (await (await fetch(`${import.meta.env.BASE_URL}__local/stats.json`, { cache: "no-store" })).json()) as Dataset;
  const res = await sb.rpc("repo_timelapse_get");
  if (res.error) throw Object.assign(new Error(res.error.message), { code: res.error.code });
  return (res.data as { data: Dataset }).data;
}
/** Cheap "anything new?" probe: the newest upload time. */
async function dataVersion(): Promise<string | null> {
  if (LOCAL) return (await loadDataset()).generated_at;
  const res = await sb.rpc("repo_timelapse_version");
  return res.error ? null : (res.data as string | null);
}
setDetailFetcher(async (names) => {
  if (LOCAL) {
    const all = (await (await fetch(`${import.meta.env.BASE_URL}__local/detail.json`)).json()) as Record<string, RawDetail>;
    return Object.fromEntries(names.map((n) => [n, all[n] ?? null]));
  }
  const res = await sb.rpc("repo_timelapse_get_detail", { repo_names: names });
  if (res.error) throw new Error(res.error.message);
  return res.data as Record<string, RawDetail>;
});

async function boot() {
  renderLoading("Checking sign-in…");
  if (LOCAL) return start(await loadDataset(), null);
  const { data: { session }, error } = await sb.auth.getSession();
  if (error) return renderSignIn(error.message);
  if (!session) return renderSignIn();
  const email = session.user.email?.toLowerCase();
  if (email !== ALLOWED_EMAIL) return renderDenied(email);
  // classic chosen: hand over now that any sign-in redirect has been completed here
  if (getLook() === "classic") return goLook("classic");
  renderLoading();
  let ds: Dataset;
  try { ds = await loadDataset(); } catch (e) {
    if ((e as { code?: string }).code === "42501") return renderDenied(email);
    return renderError((e as Error).message);
  }
  if (!ds?.repos?.length) return renderError("No stats yet. Push to any repo to send its first stats.");
  // tidy the URL after the OAuth redirect
  if (location.search.includes("code=")) history.replaceState(null, "", location.pathname);
  start(ds, session.user);
}
sb.auth.onAuthStateChange((evt) => { if (evt === "SIGNED_OUT") renderSignIn(); });
boot().catch((e) => renderError(String(e?.message ?? e)));

// ---------------------------------------------------------------- app state
type ViewKind = "animated" | "static";
type Preset = "auto" | "30d" | "90d" | "ytd" | "12m" | "all" | "custom";
interface State {
  metric: Metric; mode: Mode; preset: Preset; from: number; to: number;
  log: boolean; total: boolean; idle: boolean; view: ViewKind; hidden: Set<string>; speed: number; loop: boolean;
  tab: Tab; focus: string | null; path: string;
}
const PRESETS: { id: Preset; label: string; short?: string }[] = [
  { id: "auto", label: "From first selected repo", short: "From first repo" },
  { id: "30d", label: "Last 30 days" },
  { id: "90d", label: "Last 90 days" },
  { id: "ytd", label: "Year to date" },
  { id: "12m", label: "Last 12 months" },
  { id: "all", label: "All time" },
];
function resolvePreset(p: Preset, u: Universe, st: State): [number, number] {
  const t = u.day1;
  const y = new Date(t * 86_400_000).getUTCFullYear();
  switch (p) {
    case "auto": { // starts on the first commit of the earliest repo that's switched on
      // zoomed into one repo in a visual view: that repo's own lifetime
      const focus = st.tab !== "timeline" && st.focus ? u.repos.find((r) => r.name === st.focus) : undefined;
      if (focus) return [focus.born, t];
      const borns = u.repos.filter((r) => !st.hidden.has(r.name)).map((r) => r.born);
      return [borns.length ? Math.min(...borns) : u.day0, t];
    }
    case "30d": return [t - 29, t];
    case "90d": return [t - 89, t];
    case "ytd": return [toDay(`${y}-01-01`), t];
    case "12m": return [t - 364, t];
    case "all": return [u.day0, t];
    default: return [st.from, st.to];
  }
}

function readState(u: Universe): State {
  const q = new URLSearchParams(location.search);
  const st: State = {
    metric: (["commits", "loc", "size"].includes(q.get("m") ?? "") ? q.get("m") : "loc") as Metric,
    mode: q.get("mode") === "w" ? "period" : "cumulative",
    preset: (q.get("p") as Preset) || "auto",
    from: 0, to: 0,
    log: q.get("log") === "1", total: q.get("tot") === "1", idle: q.get("idle") === "1",
    view: q.get("v") === "s" ? "static" : "animated",
    // the URL wins (shared links); otherwise the last selection on this browser
    hidden: new Set(q.has("h") ? (q.get("h") ?? "").split(",").filter(Boolean) : loadHidden() ?? firstVisitHidden(u)),
    speed: Number(q.get("spd")) || 1, loop: q.get("loop") === "1",
    tab: (TABS.some((t) => t.id === q.get("tab")) ? q.get("tab") : "timeline") as Tab,
    focus: q.get("repo"),
    path: q.get("repo") ? q.get("path") ?? "" : "",
  };
  if (!PRESETS.some((p) => p.id === st.preset) && st.preset !== "custom") st.preset = "auto";
  if (!SPEEDS.includes(st.speed)) st.speed = 1;
  if (st.preset === "custom" && q.get("from") && q.get("to")) { st.from = toDay(q.get("from")!); st.to = toDay(q.get("to")!); }
  else { if (st.preset === "custom") st.preset = "auto"; [st.from, st.to] = resolvePreset(st.preset, u, st); }
  return st;
}
function writeState(st: State) {
  const q = new URLSearchParams();
  if (st.metric !== "loc") q.set("m", st.metric);
  if (st.mode === "period") q.set("mode", "w");
  if (st.preset !== "auto") q.set("p", st.preset);
  if (st.preset === "custom") { q.set("from", fromDay(st.from)); q.set("to", fromDay(st.to)); }
  if (st.log) q.set("log", "1");
  if (st.total) q.set("tot", "1");
  if (st.idle) q.set("idle", "1");
  if (st.view === "static") q.set("v", "s");
  if (st.hidden.size) q.set("h", [...st.hidden].join(","));
  if (st.speed !== 1) q.set("spd", String(st.speed));
  if (st.loop) q.set("loop", "1");
  if (st.tab !== "timeline") q.set("tab", st.tab);
  if (st.focus && st.tab !== "timeline") { q.set("repo", st.focus); if (st.path) q.set("path", st.path); }
  if (new URLSearchParams(location.search).has("local")) q.set("local", "1");
  const s = q.toString();
  history.replaceState(null, "", location.pathname + (s ? `?${s}` : ""));
  try { localStorage.setItem(HIDDEN_KEY, JSON.stringify([...st.hidden])); } catch { /* private mode */ }
}
function loadHidden(): string[] | null {
  try {
    const raw = localStorage.getItem(HIDDEN_KEY);
    if (raw == null) return null;
    const v = JSON.parse(raw);
    return Array.isArray(v) ? v.filter((x) => typeof x === "string") : null;
  } catch { return null; }
}
function firstVisitHidden(u: Universe): string[] {
  const since = toDay(FIRST_VISIT_ACTIVE_SINCE) - u.day0;
  return u.repos.filter((p) => {
    for (let i = Math.max(0, since); i < p.commits.length; i++) if (p.commits[i] > 0) return false;
    return true;
  }).map((p) => p.name);
}
const SPEEDS = [0.25, 0.5, 1, 2, 4, 10, 20];
type SortKey = "new" | "old" | "name";
const SORT_KEY = "rt-repo-sort";
function loadSort(): SortKey {
  try { const v = localStorage.getItem(SORT_KEY); if (v === "old" || v === "name") return v; } catch { /* */ }
  return "new";
}
/** When the repo came into being: its GitHub creation date or its first commit, whichever is earlier. */
function createdDay(p: Prepared) {
  return p.raw.created_at ? Math.min(toDay(p.raw.created_at), p.born) : p.born;
}

// ---------------------------------------------------------------- theme
function isDark() {
  const t = document.documentElement.dataset.theme;
  return t ? t === "dark" : matchMedia("(prefers-color-scheme: dark)").matches;
}
function readTheme(): Theme {
  const cs = getComputedStyle(document.documentElement);
  const v = (n: string) => cs.getPropertyValue(n).trim();
  return {
    dark: isDark(), surface: v("--surface"), plane: v("--plane"), ink: v("--ink"), ink2: v("--ink-2"),
    muted: v("--muted"), grid: v("--grid"), axis: v("--axis"), neutralSeries: v("--muted"), ring: v("--ring"),
  };
}

// ---------------------------------------------------------------- the app
function start(ds: Dataset, user: User | null) {
  let u = prepare(ds, isDark() ? PALETTE.dark : PALETTE.light);
  const st = readState(u);
  const ghBase = `https://github.com/${ds.owner || "ZaahierAdams"}`;
  let theme = readTheme();

  const avatar = user?.user_metadata?.avatar_url as string | undefined;
  app.innerHTML = `
  <div class="shell">
    <header class="topbar">
      <div class="brand">${ICON.mark}<span class="brand-name">Repo <em>Timelapse</em></span></div>
      <nav class="tabs" id="tabs" aria-label="Views">
        ${TABS.map((t) => `<button class="tab" data-tab="${t.id}" title="${t.hint}">${TAB_ICON[t.id]}<span>${t.label}</span></button>`).join("")}
        <span class="tab-ink" aria-hidden="true"></span>
      </nav>
      <div class="spacer"></div>
      <button class="updated" id="refreshBtn" title="Check for new data">${ICON.refresh}<span id="updated"></span></button>
      <div class="sound">
        <button class="icon-btn sound-btn" id="soundBtn" title="Sound (M)" aria-label="Sound settings" aria-haspopup="dialog" aria-expanded="false"></button>
        <div class="popover sound-pop" id="soundPop" hidden role="dialog" aria-label="Sound">
          <div class="sp-head">${ICON.spark}<b>Sound</b><span class="sp-hint" id="soundHint"></span></div>
          <label class="switch-row"><span class="sw-ico">${ICON.music}</span><span class="sw-txt"><b>Music</b><small>A soundtrack that builds with the action</small></span><input type="checkbox" class="switch" id="musicSw"></label>
          <label class="switch-row"><span class="sw-ico">${ICON.spark}</span><span class="sw-txt"><b>Sound effects</b><small>Commits, new repos, milestones, overtakes, files</small></span><input type="checkbox" class="switch" id="sfxSw"></label>
          <label class="vol-row"><span class="sw-ico">${ICON.speaker}</span><input type="range" id="volIn" min="0" max="100" step="1" aria-label="Volume"><span class="num" id="volVal"></span></label>
          <div class="sp-foot">Press <kbd>M</kbd> to mute or unmute</div>
        </div>
      </div>
      <a class="icon-btn" id="ghLink" href="${ghBase}" target="_blank" rel="noopener" title="Your GitHub profile" aria-label="Open GitHub profile">${ICON.github}</a>
      <button class="icon-btn" id="installBtn" title="Install as an app" aria-label="Install as an app" hidden>${ICON.install}</button>
      <button class="icon-btn" id="tableBtn" title="Data table &amp; how it's measured" aria-label="Open data table" aria-haspopup="dialog">${ICON.table}</button>
      <label class="look-toggle" title="Switch to the classic version (before sound and effects)"><span>Classic</span><input type="checkbox" class="switch" id="lookSw" aria-label="Classic version"></label>
      <button class="icon-btn" id="themeBtn" title="Toggle light / dark" aria-label="Toggle theme"></button>
      ${user ? `<div class="user">${avatar ? `<img class="avatar" src="${esc(avatar)}" alt="" referrerpolicy="no-referrer">` : ""}
        <button class="icon-btn" id="signOut" title="Sign out" aria-label="Sign out">${ICON.out}</button></div>` : ""}
    </header>

    <div class="filters" role="toolbar" aria-label="Chart controls">
      <div class="seg" id="metricSeg" role="group" aria-label="Metric">
        <button data-v="commits">Commits</button><button data-v="loc">Lines of code</button><button data-v="size">Repo size</button>
      </div>
      <div class="seg" id="modeSeg" role="group" aria-label="Aggregation">
        <button data-v="cumulative">Cumulative</button><button data-v="period">Per week</button>
      </div>
      <div class="range">
        <button class="range-btn" id="rangeBtn" aria-haspopup="dialog" aria-expanded="false">${ICON.calendar}<span id="rangeLabel"></span></button>
        <div class="popover" id="rangePop" hidden role="dialog" aria-label="Date range">
          <div id="presetList"></div>
          <div class="custom">
            <label>From <input type="date" id="fromIn"></label>
            <label>To <input type="date" id="toIn"></label>
            <button class="btn" id="applyRange">Apply custom range</button>
          </div>
        </div>
      </div>
      <div class="picker">
        <button class="range-btn" id="reposBtn" aria-haspopup="dialog" aria-expanded="false">${ICON.repos}<span>Repos</span><span class="badge num" id="reposBadge"></span></button>
        <div class="popover repo-pop" id="reposPop" hidden role="dialog" aria-label="Repos to show">
          <label class="rp-search">${ICON.search}<input type="search" id="repoSearch" placeholder="Filter repos" autocomplete="off" spellcheck="false" aria-label="Filter repos"></label>
          <div class="rp-bar">
            <div class="mini-seg" id="rpSort" role="group" aria-label="Sort repos">
              <button data-s="new">Newest</button><button data-s="old">Oldest</button><button data-s="name">A–Z</button>
            </div><span class="spacer"></span>
            <button class="link-btn" data-a="all">All</button><button class="link-btn" data-a="none">None</button><button class="link-btn" data-a="invert">Invert</button>
          </div>
          <div class="rp-list" id="repoList"></div>
          <div class="rp-foot"><span class="muted" id="rpCount"></span>
            <label id="idleLbl" title="Repos with no commits in the selected range"><input type="checkbox" class="cb" id="idleChk"><span>Include idle repos</span><span class="muted" id="idleNote"></span></label></div>
        </div>
      </div>
      <button class="chip-toggle" id="logT"><span class="box"></span>Log scale</button>
      <button class="chip-toggle" id="totT"><span class="box"></span>All-repos total</button>
      <div class="grow"></div>
      <div class="seg" id="viewSeg" role="group" aria-label="View">
        <button data-v="animated">Animated</button><button data-v="static">Static</button>
      </div>
    </div>

    <section class="kpis" id="kpis" aria-label="Summary for the selected range"></section>

    <div class="main">
    <section class="card chart-card">
      <div class="chart-wrap" id="wrap">
        <canvas id="cv" role="img" aria-label="Line chart"></canvas>
        <div class="tooltip" id="tip" hidden></div>
      </div>
      <div class="player" id="player">
        <button class="play-btn" id="playBtn" aria-label="Play"></button>
        <button class="icon-btn restart" id="restartBtn" title="Restart (Home)" aria-label="Restart">${ICON.restart}</button>
        <div class="scrub"><input type="range" id="scrub" min="0" max="1000" value="0" step="1" aria-label="Timeline position"></div>
        <span class="static-note" id="staticNote">Hover the chart for exact values on any day.</span>
        <span class="date" id="pDate"></span>
        <select class="speed" id="speed" aria-label="Playback speed">
          ${SPEEDS.map((v) => `<option value="${v}">${v}×</option>`).join("")}
        </select>
        <button class="icon-btn loop" id="loopBtn" title="Loop" aria-label="Loop" aria-pressed="false">${ICON.loop}</button>
        <div class="menu">
          <button class="export-btn" id="exportBtn" title="Export" aria-haspopup="menu" aria-expanded="false">${ICON.download}<span>Export</span>${ICON.chev}</button>
          <div class="popover export-pop" id="exportPop" hidden role="menu">
            <div class="xp-group" data-for="timeline">
              <div class="menu-label">Image</div>
              <button class="menu-item" data-x="png">${ICON.image}<span>PNG<small>High-res still · 3200×1800</small></span></button>
              <button class="menu-item" data-x="svg">${ICON.vector}<span>SVG<small>Vector, for slides and print</small></span></button>
              <div class="menu-label">Animated video</div>
              <button class="menu-item" data-x="v169">${ICON.video}<span>Landscape 16:9<small>1920×1080</small></span></button>
              <button class="menu-item" data-x="v11">${ICON.video}<span>Square 1:1<small>1080×1080</small></span></button>
              <button class="menu-item" data-x="v916">${ICON.video}<span>Vertical 9:16<small>1080×1920 · stories</small></span></button>
              <div class="menu-label">Data</div>
              <button class="menu-item" data-x="csv">${ICON.csv}<span>CSV<small>Values behind the chart</small></span></button>
            </div>
            <div class="xp-group" data-for="visual">
              <div class="menu-label">This view</div>
              <button class="menu-item" data-x="snap">${ICON.image}<span>Snapshot<small>PNG of what's on screen</small></span></button>
              <button class="menu-item" data-x="rec" data-time="1">${ICON.video}<span>Record the timelapse<small>Plays from the start and saves a video</small></span></button>
            </div>
          </div>
        </div>
      </div>
    </section>

    <aside class="side">
      <div class="card panel lang-panel" id="langPanel">
        <h3>Language mix</h3>
        <div class="panel-sub" id="langSub"></div>
        <div id="langs"></div>
      </div>
      <div class="card panel heat-panel" id="heatPanel">
        <h3>Daily commits</h3>
        <div class="panel-sub" id="heatSub"></div>
        <div class="heat-wrap" id="heatWrap">
          <div class="heat-days"><span></span><span>Mon</span><span></span><span>Wed</span><span></span><span>Fri</span><span></span><span></span></div>
          <div class="heat-scroll" id="heatScroll"><div class="heat" id="heat"></div></div>
        </div>
        <div class="heat-legend">Less <span class="cell" style="background:var(--heat-0)"></span><span class="cell" style="background:var(--heat-1)"></span><span class="cell" style="background:var(--heat-2)"></span><span class="cell" style="background:var(--heat-3)"></span><span class="cell" style="background:var(--heat-4)"></span> More</div>
      </div>
    </aside>
    <section class="card stage" id="stage" hidden>
      <div class="stage-host" id="stageHost"></div>
      <div class="stage-hud"><nav class="crumbs" id="crumbs" aria-label="Zoom level"></nav><div class="view-hud" id="stageHud"></div></div>
      <div class="stage-legend" id="stageLegend"></div>
      <div class="vtip" id="vtip" hidden></div>
      <div class="stage-loading" id="stageLoading" hidden><span class="spinner"></span>Loading view…</div>
      <div class="stage-player" id="stagePlayer"></div>
    </section>
    </div>
  </div>
  <div class="modal-back" id="tableModal" hidden>
    <div class="modal sheet" role="dialog" aria-modal="true" aria-labelledby="tTitle">
      <div class="sheet-head">
        <h3 id="tTitle">Data table</h3><span class="muted" id="tSub"></span><span class="spacer"></span>
        <button class="icon-btn" id="tClose" aria-label="Close">${ICON.close}</button>
      </div>
      <div class="tbl-wrap"><table id="tbl"></table></div>
      <div class="notes">
        <b>Commits</b> are non-merge commits on any branch, dated by author time (${esc(u.tz)}).
        <b>Lines of code</b> count lines in source files on the default branch (TypeScript, JavaScript, Python, Kotlin, Java, Swift, Dart, C#, SQL, HTML, CSS and more). Lockfiles, minified or generated files, build output, <code>node_modules</code>, vendored libraries (jQuery, Bootstrap, D3… in <code>libs/</code> or <code>wwwroot/lib/</code>), hidden folders and scratch or backup folders like <code>_to_delete</code> are excluded.
        <b>Repo size</b> is the total size of all tracked files on the default branch, including assets.
        Each repo sends fresh stats on every push, via a GitHub Action that replays its full git history.
      </div>
    </div>
  </div>
  <div class="modal-back" id="modal" hidden>
    <div class="modal" role="dialog" aria-modal="true" aria-labelledby="mTitle">
      <h3 id="mTitle">Recording video…</h3>
      <p id="mText">Keep this tab open and visible while it records in real time.</p>
      <div class="progress"><div id="mBar"></div></div>
      <button class="btn ghost" id="mCancel">Cancel</button>
    </div>
  </div>`;

  const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
  const canvas = $<HTMLCanvasElement>("cv");
  const ctx = canvas.getContext("2d")!;
  const wrap = $("wrap"), tip = $("tip");
  const scrub = $<HTMLInputElement>("scrub");

  // ---------------------------------------------------------------- derived
  let view!: View;
  let candidates: Prepared[] = [];   // repos that exist in range (and are active unless idle shown)
  let idleCount = 0;
  let cursor = 0, yAnim = 1, playing = false, holdT = 0, hoverIndex: number | null = null;
  let W = 800, H = 440, L: Layout | null = null, raf = 0, lastTs = 0, lastUi = 0;

  // ---------------------------------------------------------------- effects + sound
  const reducedMQ = matchMedia("(prefers-reduced-motion: reduce)");
  const fx = new TimelineFx(sound, reducedMQ.matches);
  // other tabs: the same event detector, sound only (views that make their own activity sounds opt out)
  const bgSink: FxSound = {
    commit: (sl, c, p) => { if (active?.ownsSound) sound.pulse(Math.min(8, c)); else sound.commit(sl, c, p); },
    birth: (sl, p) => { if (!active?.ownsSound) sound.birth(sl, p); },
    milestone: (l) => sound.milestone(l), overtake: (l, p) => sound.overtake(l, p),
    fanfare: (n) => sound.fanfare(n), finale: () => sound.finale(), pulse: (n) => sound.pulse(n),
  };
  const bgFx = new TimelineFx(bgSink, true);
  let exporting = false;
  let liteFx = false, frameAvg = 1 / 60, slowFrames = 0;
  // localStorage "rt-fx" = "full" keeps every effect on even on a slow device
  const forceFullFx = (() => { try { return localStorage.getItem("rt-fx") === "full"; } catch { return false; } })();

  const activeInRange = (p: Prepared) => {
    if (p.born > st.to) return false;
    for (let d = Math.max(st.from, u.day0); d <= Math.min(st.to, u.day1); d++) {
      const i = d - u.day0;
      if (p.commits[i] > 0 || p.added[i] > 0 || p.removed[i] > 0) return true;
    }
    return false;
  };
  const visible = () => candidates.filter((p) => !st.hidden.has(p.name));
  const daysPerSecond = () => {
    const span = Math.max(1, st.to - st.from);
    return (span / Math.min(40, Math.max(8, span * 0.075))) * st.speed;
  };
  const cursorDay = () => view.xs[Math.floor(cursor)] + (cursor % 1) * view.step;
  const lastIndex = () => Math.max(0, view.xs.length - 1);

  function recompute(resetAnim: boolean) {
    // keep the playhead on the same date if the range moves under it (auto range + toggles)
    const prevDay = view ? cursorDay() : 0, wasAtEnd = !view || cursor >= lastIndex();
    if (st.preset === "auto") [st.from, st.to] = resolvePreset("auto", u, st);
    const exists = u.repos.filter((p) => p.born <= st.to);
    // in auto mode the range grows to include whatever is selected, so there are no "idle" repos
    const working = st.preset === "auto" ? exists : exists.filter(activeInRange);
    idleCount = exists.length - working.length;
    candidates = (st.idle ? exists : working).sort((a, b) => a.born - b.born || a.name.localeCompare(b.name));
    view = buildView(u, visible(), st.metric, st.mode, st.from, st.to, st.total);
    if (st.view === "static") cursor = lastIndex();
    else if (resetAnim) { cursor = 0; holdT = 0; }
    else if (wasAtEnd) cursor = lastIndex();
    else cursor = Math.max(0, Math.min(lastIndex(), (prevDay - view.xs[0]) / view.step));
    yAnim = yTarget(view, cursor, st.log);
    writeState(st);
    syncControls(); lastKpiDay = -1; renderPicker(); renderHeatmap();
    if (!$("tableModal").hidden) renderTable();
    draw(); updateLive(true);
    if (active) { active.update(); active.setDay(cursorDay(), playing); }
  }

  // ---------------------------------------------------------------- drawing
  function frameOpts(extra: Partial<FrameOpts> = {}): FrameOpts {
    return {
      width: W, height: H, cursor, yMax: yAnim, log: st.log, logMin: logFloor(view), animated: st.view === "animated",
      daysPerSecond: daysPerSecond(), hoverIndex: playing ? null : hoverIndex, scale: W < 640 ? 0.85 : 1, ...extra,
    };
  }
  function draw() {
    const dpr = window.devicePixelRatio || 1;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const anim = st.view === "animated";
    if (anim) { ctx.fillStyle = theme.surface; ctx.fillRect(0, 0, W, H); ctx.save(); fx.pre(ctx); }
    L = drawFrame(ctx, view, frameOpts(), theme);
    if (anim) { ctx.restore(); fx.heads = L.heads ?? []; fx.draw(ctx, W, H, L, theme.dark, W < 640 ? 0.85 : 1); }
  }
  function resize() {
    W = wrap.clientWidth;
    if (FIT.matches) {
      // the chart takes whatever height the viewport leaves; the canvas is absolutely
      // positioned so it never feeds back into the wrapper's size
      wrap.style.height = "";
      H = Math.max(240, wrap.clientHeight);
    } else {
      H = Math.round(W < 640 ? Math.max(380, W * 1.0) : Math.min(620, Math.max(380, W * 0.5)));
      H = Math.min(H, Math.max(260, innerHeight - 80)); // landscape phones: keep the chart on screen
      wrap.style.height = `${H}px`;
    }
    const dpr = window.devicePixelRatio || 1;
    const cw = Math.round(W * dpr), ch = Math.round(H * dpr);
    if (canvas.width !== cw || canvas.height !== ch) { canvas.width = cw; canvas.height = ch; }
    if (view) { draw(); fitLangs(); }
  }

  function easeY(dt: number) {
    const target = yTarget(view, cursor, st.log);
    const k = 1 - Math.exp(-dt * 5);
    if (st.log) yAnim = 10 ** (Math.log10(yAnim) + (Math.log10(target) - Math.log10(yAnim)) * k);
    else yAnim += (target - yAnim) * k;
    return Math.abs(target - yAnim) / target > 0.002;
  }

  function loop(ts: number) {
    const dt = lastTs ? Math.min(0.1, (ts - lastTs) / 1000) : 0;
    lastTs = ts;
    if (playing) {
      if (cursor >= lastIndex()) {
        holdT += dt;
        if (st.loop && holdT > 1.6) { cursor = 0; holdT = 0; yAnim = yTarget(view, 0, st.log); }
        else if (!st.loop) { playing = false; syncPlay(); }
      } else {
        cursor = Math.min(lastIndex(), cursor + (dt * daysPerSecond()) / view.step);
      }
    }
    const anim = st.view === "animated";
    // if playback can't hold ~30 fps for a couple of seconds, drop to lighter effects for this session
    if (playing && dt > 0 && !liteFx) {
      frameAvg = frameAvg * 0.96 + dt * 0.04;
      slowFrames = frameAvg > 0.034 ? slowFrames + 1 : 0;
      if (slowFrames > 75 && !forceFullFx) {
        liteFx = true; fx.lite = true; document.body.classList.add("lite");
      }
    }
    if (anim) {
      if (st.tab === "timeline") fx.step(dt, view, u, cursorDay(), playing, W, H, L);
      else bgFx.step(dt, view, u, cursorDay(), playing, W, H, null);
    }
    sound.setPlaying((playing && anim) || exporting);
    sound.progress(lastIndex() ? cursor / lastIndex() : 0);
    const settling = easeY(dt);
    if (st.tab === "timeline") draw();
    else active?.setDay(cursorDay(), playing);
    if (ts - lastUi > 90 || !playing) { updateLive(false); lastUi = ts; }
    if (playing || settling || (st.tab === "timeline" && anim && fx.busy)) raf = requestAnimationFrame(loop);
    else { raf = 0; lastTs = 0; }
  }
  function kick() { if (!raf) { lastTs = 0; raf = requestAnimationFrame(loop); } }

  function play() {
    if (st.view !== "animated") return;
    if (cursor >= lastIndex()) { cursor = 0; holdT = 0; yAnim = yTarget(view, 0, st.log); }
    playing = true; hoverIndex = null; tip.hidden = true; syncPlay(); kick();
  }
  function pause() { playing = false; syncPlay(); if (!exporting) sound.setPlaying(false); }
  function syncPlay() {
    const b = $("playBtn");
    b.innerHTML = playing ? ICON.pause : ICON.play;
    b.setAttribute("aria-label", playing ? "Pause" : "Play");
    b.classList.toggle("on", playing);
    document.body.classList.toggle("is-playing", playing);
  }

  // ---------------------------------------------------------------- live UI (follows the cursor)
  let lastHeatDay = -1, lastLangT = 0, lastKpiDay = -1;
  function updateLive(force: boolean) {
    const n = lastIndex();
    const p = n ? cursor / n : 1;
    scrub.value = String(Math.round(p * 1000));
    scrub.style.setProperty("--p", `${p * 100}%`);
    const cd = Math.floor(cursorDay());
    $("pDate").textContent = st.view === "animated" ? fmtDate(Math.min(cd, st.to)) : `${fmtDate(view.from)} – ${fmtDate(view.to)}`;
    // live values in the repo picker (only while it's open)
    if (!$("reposPop").hidden) {
      const byName = new Map(view.series.map((s) => [s.repo.name, s]));
      for (const el of $("repoList").querySelectorAll<HTMLElement>(".rp-row")) {
        const sr = byName.get(el.dataset.name!);
        const v = sr ? valueAt(sr, cursor) : NaN;
        el.querySelector(".val")!.textContent = sr && !Number.isNaN(v) ? fmtMetric(st.metric, v, true) : "";
      }
    }
    const now = performance.now();
    if (force || now - lastLangT > 180) { renderLangs(Math.min(cd, st.to)); lastLangT = now; }
    // the summary tiles count up with the playhead
    const kd = st.view === "animated" ? Math.min(cd, st.to) : st.to;
    if (force || kd !== lastKpiDay) { renderKpis(kd); lastKpiDay = kd; }
    if (force || cd !== lastHeatDay) { markHeat(cd); lastHeatDay = cd; }
  }

  // ---------------------------------------------------------------- controls
  function syncControls() {
    for (const [id, val] of [["metricSeg", st.metric], ["modeSeg", st.mode], ["viewSeg", st.view]] as const) {
      for (const b of $(id).querySelectorAll("button")) b.setAttribute("aria-pressed", String(b.dataset.v === val));
    }
    $("logT").setAttribute("aria-pressed", String(st.log));
    $("totT").setAttribute("aria-pressed", String(st.total));
    $("loopBtn").setAttribute("aria-pressed", String(st.loop));
    $("loopBtn").style.color = st.loop ? "var(--ink)" : "";
    $<HTMLSelectElement>("speed").value = String(st.speed);
    $("player").classList.toggle("static", st.view === "static");
    const preset = PRESETS.find((p) => p.id === st.preset);
    $("rangeLabel").innerHTML = preset && st.preset !== "custom"
      ? `${preset.short ?? preset.label}<span class="rdates">${esc(fmtRange(st.from, st.to))}</span>` : esc(fmtRange(st.from, st.to));
    $("rangeBtn").title = `${fmtDate(st.from)} – ${fmtDate(st.to)}`;
    $("presetList").innerHTML = PRESETS.map((p) =>
      `<button class="preset" role="menuitemradio" aria-checked="${p.id === st.preset}" data-p="${p.id}"><span>${p.label}</span><span class="check">✓</span></button>`).join("");
    $<HTMLInputElement>("fromIn").value = fromDay(st.from);
    $<HTMLInputElement>("toIn").value = fromDay(st.to);
    $<HTMLInputElement>("fromIn").min = fromDay(u.day0); $<HTMLInputElement>("toIn").max = fromDay(u.day1);
    $("themeBtn").innerHTML = isDark() ? ICON.sun : ICON.moon;
    syncPlay();
    renderUpdated();
  }
  function renderUpdated() {
    const upd = new Date(u.generatedAt);
    const mins = Math.round((Date.now() - upd.getTime()) / 60_000);
    $("updated").textContent = `Updated ${mins < 1 ? "just now" : mins < 60 ? `${mins} min ago` : mins < 48 * 60 ? `${Math.round(mins / 60)} h ago` : `${Math.round(mins / 1440)} days ago`}`;
    $("refreshBtn").title = `Latest push received ${upd.toLocaleString()}. Checks for new data every minute — click to check now.`;
  }

  const segHandler = (id: string, fn: (v: string) => void) =>
    $(id).addEventListener("click", (e) => {
      const b = (e.target as HTMLElement).closest("button");
      if (b?.dataset.v) { sound.ui("click"); fn(b.dataset.v); }
    });
  segHandler("metricSeg", (v) => { st.metric = v as Metric; recompute(false); if (st.view === "animated" && !playing) kick(); });
  segHandler("modeSeg", (v) => { st.mode = v as Mode; recompute(true); if (st.view === "animated") play(); });
  segHandler("viewSeg", (v) => {
    st.view = v as ViewKind; pause();
    recompute(true);
    if (st.view === "animated") play();
  });
  $("logT").onclick = () => { st.log = !st.log; sound.ui(st.log ? "on" : "off"); recompute(false); };
  $("totT").onclick = () => { st.total = !st.total; sound.ui(st.total ? "on" : "off"); recompute(false); };
  $("loopBtn").onclick = () => { st.loop = !st.loop; syncControls(); writeState(st); };
  $<HTMLSelectElement>("speed").onchange = (e) => { st.speed = Number((e.target as HTMLSelectElement).value); writeState(st); };
  $("playBtn").onclick = () => (playing ? pause() : play());
  $("restartBtn").onclick = () => { cursor = 0; holdT = 0; yAnim = yTarget(view, 0, st.log); play(); };
  scrub.addEventListener("input", () => {
    pause();
    cursor = (Number(scrub.value) / 1000) * lastIndex();
    kick(); updateLive(false);
  });

  // popovers: one open at a time; outside click or Escape closes
  const POPS = [["rangePop", "rangeBtn"], ["reposPop", "reposBtn"], ["exportPop", "exportBtn"], ["soundPop", "soundBtn"]] as const;
  function setPop(id: string | null) {
    for (const [p, b] of POPS) {
      const open = p === id;
      $(p).hidden = !open;
      $(b).setAttribute("aria-expanded", String(open));
    }
  }
  const togglePop = (id: string) => setPop($(id).hidden ? id : null);
  const pop = $("rangePop");
  $("rangeBtn").onclick = (e) => { e.stopPropagation(); togglePop("rangePop"); };
  pop.addEventListener("click", (e) => {
    e.stopPropagation();
    const b = (e.target as HTMLElement).closest<HTMLElement>(".preset");
    if (!b) return;
    st.preset = b.dataset.p as Preset;
    [st.from, st.to] = resolvePreset(st.preset, u, st);
    pop.hidden = true; recompute(true); if (st.view === "animated") play();
  });
  $("applyRange").onclick = () => {
    const f = $<HTMLInputElement>("fromIn").value, t = $<HTMLInputElement>("toIn").value;
    if (!f || !t) return;
    let a = toDay(f), b = toDay(t);
    if (b < a) [a, b] = [b, a];
    st.preset = "custom"; st.from = Math.max(a, u.day0); st.to = Math.min(b, u.day1);
    pop.hidden = true; recompute(true); if (st.view === "animated") play();
  };
  document.addEventListener("click", () => setPop(null));

  // repo picker
  const reposPop = $("reposPop"), repoList = $("repoList"), search = $<HTMLInputElement>("repoSearch");
  $("reposBtn").onclick = (e) => {
    e.stopPropagation();
    togglePop("reposPop");
    if (!reposPop.hidden) { updateLive(false); if (matchMedia("(hover: hover)").matches) search.focus(); }
  };
  reposPop.addEventListener("click", (e) => e.stopPropagation());
  let beforeOnly: Set<string> | null = null;
  const applyHidden = () => { recompute(false); kick(); };
  const shownRows = () => [...repoList.querySelectorAll<HTMLElement>(".rp-row")].filter((r) => !r.hidden).map((r) => r.dataset.name!);
  repoList.addEventListener("change", (e) => {
    const cb = e.target as HTMLInputElement;
    const name = cb.closest<HTMLElement>(".rp-row")?.dataset.name;
    if (!name) return;
    if (cb.checked) st.hidden.delete(name); else st.hidden.add(name);
    applyHidden();
  });
  repoList.addEventListener("click", (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>(".only");
    if (!b) return;
    const name = b.closest<HTMLElement>(".rp-row")!.dataset.name!;
    const vis = visible();
    // "Only" on the repo that's already alone brings back the selection from before
    if (vis.length === 1 && vis[0].name === name) st.hidden = beforeOnly ?? new Set();
    else { beforeOnly = new Set(st.hidden); st.hidden = new Set(u.repos.map((p) => p.name).filter((n) => n !== name)); }
    applyHidden();
  });
  reposPop.querySelector(".rp-bar")!.addEventListener("click", (e) => {
    const a = (e.target as HTMLElement).closest<HTMLElement>("[data-a]")?.dataset.a;
    if (!a) return;
    const names = shownRows(); // a search narrows what All/None/Invert touch
    const filtered = search.value.trim() !== "";
    if (a === "all") { if (filtered) names.forEach((n) => st.hidden.delete(n)); else st.hidden.clear(); }
    else if (a === "none") names.forEach((n) => st.hidden.add(n));
    else names.forEach((n) => (st.hidden.has(n) ? st.hidden.delete(n) : st.hidden.add(n)));
    applyHidden();
  });
  search.addEventListener("input", filterPicker);
  $("rpSort").addEventListener("click", (e) => {
    const s = (e.target as HTMLElement).closest<HTMLElement>("[data-s]")?.dataset.s as SortKey | undefined;
    if (!s || s === sortKey) return;
    sortKey = s;
    try { localStorage.setItem(SORT_KEY, s); } catch { /* private mode */ }
    renderPicker(); repoList.scrollTop = 0; updateLive(false);
  });
  search.addEventListener("keydown", (e) => {
    if (e.key === "Enter") { // Enter shows only the top match
      const first = shownRows()[0];
      if (first) { beforeOnly = new Set(st.hidden); st.hidden = new Set(u.repos.map((p) => p.name).filter((n) => n !== first)); applyHidden(); }
    }
  });
  $<HTMLInputElement>("idleChk").onchange = (e) => { st.idle = (e.target as HTMLInputElement).checked; applyHidden(); };

  // data table dialog
  const tableModal = $("tableModal");
  const closeTable = () => { tableModal.hidden = true; $("tableBtn").focus(); };
  $("tableBtn").onclick = (e) => { e.stopPropagation(); setPop(null); renderTable(); tableModal.hidden = false; $("tClose").focus(); };
  $("tClose").onclick = closeTable;
  tableModal.addEventListener("click", (e) => { if (e.target === tableModal) closeTable(); });

  // theme
  $("themeBtn").onclick = () => {
    const next = isDark() ? "light" : "dark";
    document.documentElement.dataset.theme = next;
    try { localStorage.setItem("rt-theme", next); } catch { /* private mode */ }
    applyTheme();
  };
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", applyTheme);
  function applyTheme() {
    theme = readTheme();
    const pal = isDark() ? PALETTE.dark : PALETTE.light;
    u.repos.forEach((p) => { p.color = p.slot >= 0 ? pal[p.slot] : null; });
    syncControls(); renderPicker(); if (!tableModal.hidden) renderTable(); draw(); updateLive(true);
    active?.update();
  }
  // version switch: classic is the build from before the sound-and-effects update
  $<HTMLInputElement>("lookSw").onchange = () => { sound.setPlaying(false); goLook("classic"); };

  // sound controls
  const soundPop = $("soundPop");
  $("soundBtn").onclick = (e) => { e.stopPropagation(); togglePop("soundPop"); };
  soundPop.addEventListener("click", (e) => e.stopPropagation());
  $<HTMLInputElement>("musicSw").onchange = (e) => { const on = (e.target as HTMLInputElement).checked; sound.set({ music: on }); sound.ui(on ? "on" : "off"); };
  $<HTMLInputElement>("sfxSw").onchange = (e) => { const on = (e.target as HTMLInputElement).checked; sound.set({ sfx: on }); if (on) sound.ui("on"); };
  $<HTMLInputElement>("volIn").oninput = (e) => sound.set({ volume: Number((e.target as HTMLInputElement).value) / 100 });
  let unmuteTo = { music: true, sfx: true };
  function toggleMute() {
    const p = sound.prefs;
    if (p.music || p.sfx) { unmuteTo = { music: p.music, sfx: p.sfx }; sound.set({ music: false, sfx: false }); toast("Sound off"); }
    else { sound.set(unmuteTo); sound.ui("on"); toast("Sound on"); }
  }
  sound.on((p, ready) => {
    const any = p.music || p.sfx;
    const b = $("soundBtn");
    b.innerHTML = any ? ICON.speaker : ICON.muted;
    b.classList.toggle("locked", any && !ready);
    b.classList.toggle("live", any && ready);
    $<HTMLInputElement>("musicSw").checked = p.music;
    $<HTMLInputElement>("sfxSw").checked = p.sfx;
    $<HTMLInputElement>("volIn").value = String(Math.round(p.volume * 100));
    $<HTMLInputElement>("volIn").style.setProperty("--p", `${p.volume * 100}%`);
    $("volVal").textContent = `${Math.round(p.volume * 100)}`;
    $("soundHint").textContent = !any ? "Muted" : ready ? "On" : "Starts on your first click";
  });
  // browsers only allow sound after a gesture: the first click or key anywhere switches it on
  for (const ev of ["pointerdown", "keydown"]) addEventListener(ev, () => sound.unlock(), { capture: true, passive: true });

  if (user) $("signOut").onclick = () => sb.auth.signOut();
  syncInstall();
  $("installBtn").onclick = async () => {
    if (installPrompt) {
      const p = installPrompt; installPrompt = null;
      await p.prompt(); await p.userChoice.catch(() => null); syncInstall();
    } else if (isIOS()) toast("In Safari, tap Share, then “Add to Home Screen”", 5000);
  };

  // hover tooltip
  // a tap (touch) shows the tooltip too, not just mouse hover
  canvas.addEventListener("pointerdown", (e) => { if (e.pointerType !== "mouse") onPointer(e); });
  canvas.addEventListener("pointermove", onPointer);
  function onPointer(e: PointerEvent) {
    if (playing || !L) return;
    const r = canvas.getBoundingClientRect();
    const x = e.clientX - r.left, y = e.clientY - r.top;
    if (x < L.left - 8 || x > L.left + L.w + 8 || y < L.top - 20 || y > L.top + L.h + 10) { hideTip(); return; }
    const idx = indexFromX(view, L, x);
    if (idx > Math.ceil(cursor)) { hideTip(); return; }
    hoverIndex = idx; draw(); showTip(idx, x, y);
  }
  canvas.addEventListener("pointerleave", (e) => { if (e.pointerType === "mouse") hideTip(); }); // a tap's tooltip stays
  function hideTip() { if (hoverIndex !== null) { hoverIndex = null; draw(); } tip.hidden = true; }
  function showTip(idx: number, x: number, y: number) {
    const day = view.xs[idx];
    const rows = view.series
      .map((s) => ({ s, v: s.values[idx] }))
      .filter((r) => !Number.isNaN(r.v))
      .sort((a, b) => b.v - a.v);
    if (!rows.length) { tip.hidden = true; return; }
    const head = view.mode === "period" ? `Week of ${fmtDate(Math.max(day, view.from))}` : fmtDate(day);
    const f = (v: number) => (view.mode === "period" && st.metric !== "commits"
      ? fmtSigned(fmtMetric(st.metric, Math.abs(v)), v) : fmtMetric(st.metric, v));
    let html = `<div class="t-head">${head}</div>`;
    for (const r of rows.slice(0, 12)) {
      html += `<div class="t-row"><span class="dot" style="background:${r.s.repo.color ?? theme.neutralSeries}"></span><span class="name">${esc(r.s.repo.name)}</span><span class="val">${f(r.v)}</span></div>`;
    }
    if (rows.length > 12) html += `<div class="muted" style="font-size:11.5px;padding-top:2px">+${rows.length - 12} more</div>`;
    if (view.total) {
      const tv = view.total.values[idx];
      html += `<div class="t-row total"><span></span><span class="name">All repos</span><span class="val">${f(tv)}</span></div>`;
    }
    tip.innerHTML = html;
    tip.hidden = false;
    const tw = tip.offsetWidth, th = tip.offsetHeight;
    let left = x + 16; if (left + tw > W - 4) left = x - tw - 16;
    let top = y - th / 2; top = Math.max(4, Math.min(H - th - 4, top));
    tip.style.left = `${left}px`; tip.style.top = `${top}px`;
  }

  // ---------------------------------------------------------------- views (tabs)
  let active: VisualView | null = null, mountToken = 0;
  const stage = $("stage"), vtip = $("vtip"), chartCard = document.querySelector<HTMLElement>(".chart-card")!;
  const mainEl = document.querySelector<HTMLElement>(".main")!;
  const viewCtx: ViewCtx = {
    host: $("stageHost"), hud: $("stageHud"), legend: $("stageLegend"),
    u: () => u, visible: () => visible(), metric: () => st.metric, range: () => [st.from, st.to],
    day: () => cursorDay(), playing: () => playing, dark: isDark, owner: u.owner, avatar,
    details: loadDetails,
    tip: {
      show(x, y, html) {
        vtip.innerHTML = html; vtip.hidden = false;
        const sw = stage.clientWidth, sh = stage.clientHeight, tw = vtip.offsetWidth, th = vtip.offsetHeight;
        let left = x + 16; if (left + tw > sw - 6) left = x - tw - 16;
        vtip.style.left = `${Math.max(6, left)}px`;
        vtip.style.top = `${Math.max(6, Math.min(sh - th - 6, y - th / 2))}px`;
      },
      hide() { vtip.hidden = true; },
    },
    open: (t, repo) => { void setTab(t, repo ?? null); },
    githubUrl: (repo) => (repo ? `${ghBase}/${encodeURIComponent(repo)}` : ghBase),
    scope: () => ({ repo: st.focus, path: st.focus ? st.path : "" }),
    setScope: (repo, path = "") => setScope(repo, path),
    sound: {
      files: (a, m, d, p) => sound.files(a, m, d, p),
      birth: (sl, p) => sound.birth(sl, p),
      pulse: (n) => sound.pulse(n),
    },
    reducedMotion: () => reducedMQ.matches,
  };

  // ---------------------------------------------------------------- zoom level (shared by the visual views)
  function setScope(repo: string | null, path = "") {
    const repoChanged = repo !== st.focus;
    if (!repoChanged && path === st.path) return;
    st.focus = repo; st.path = repo ? path : "";
    vtip.hidden = true;
    renderCrumbs();
    recompute(false); // the auto range follows the repo you're in
    // entering a repo in a time-based view replays that repo's own history
    if (repoChanged && repo && active?.timeAware && st.view === "animated" &&
        !matchMedia("(prefers-reduced-motion: reduce)").matches) { cursor = 0; holdT = 0; active.setDay(cursorDay(), false); play(); }
  }
  function renderCrumbs() {
    const nav = $("crumbs");
    const repos = [...u.repos].sort((a, b) => b.born - a.born);
    const opts = [`<option value="">All repos</option>`, ...repos.map((p) =>
      `<option value="${esc(p.name)}"${p.name === st.focus ? " selected" : ""}>${esc(p.name)}${p.raw.has_detail === false ? " · no file map yet" : ""}</option>`)];
    const segs = st.focus && st.path ? st.path.split("/") : [];
    nav.innerHTML = `
      <button class="crumb home" data-depth="-1" title="All repos" aria-label="All repos"${st.focus ? "" : " aria-current=\"page\""}>${ICON.repos}</button>
      <span class="crumb-sep">›</span>
      <label class="crumb crumb-pick" title="Jump to a repo"><span>${esc(st.focus ?? "All repos")}</span>${ICON.chev}<select id="crumbRepo" aria-label="Repository">${opts.join("")}</select></label>
      ${segs.map((s, i) => `<span class="crumb-sep">›</span><button class="crumb" data-depth="${i}"${i === segs.length - 1 ? ' aria-current="page"' : ""}>${esc(s)}</button>`).join("")}
      ${st.focus ? `<button class="crumb up" data-depth="${segs.length - 2}" title="Up one level" aria-label="Up one level">↑</button>` : ""}`;
  }
  $("crumbs").addEventListener("change", (e) => {
    const v = (e.target as HTMLSelectElement).value;
    setScope(v || null, "");
  });
  $("crumbs").addEventListener("click", (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>("[data-depth]");
    if (!b) return;
    if (b.classList.contains("home")) { setScope(null); return; }
    const segs = st.path ? st.path.split("/") : [];
    if (b.classList.contains("up")) { if (segs.length) setScope(st.focus, segs.slice(0, -1).join("/")); else setScope(null); return; }
    setScope(st.focus, segs.slice(0, Number(b.dataset.depth) + 1).join("/"));
  });
  function moveInk() {
    const b = $("tabs").querySelector<HTMLElement>(`[data-tab="${st.tab}"]`);
    const ink = $("tabs").querySelector<HTMLElement>(".tab-ink")!;
    if (!b) return;
    ink.style.width = `${b.offsetWidth}px`;
    ink.style.transform = `translateX(${b.offsetLeft}px)`;
  }
  async function setTab(t: Tab, focus?: string | null) {
    if (focus !== undefined) { st.focus = focus; st.path = ""; }
    const changed = t !== st.tab || !active !== (t === "timeline");
    st.tab = t; writeState(st);
    document.body.dataset.tab = t;
    for (const b of $("tabs").querySelectorAll<HTMLElement>(".tab")) {
      if (b.dataset.tab === t) b.setAttribute("aria-current", "page"); else b.removeAttribute("aria-current");
    }
    moveInk();
    syncExportMenu();
    fx.reset(); bgFx.reset();
    if (!changed && active) { active.update(); return; }
    active?.destroy(); active = null;
    viewCtx.hud.innerHTML = ""; viewCtx.legend.innerHTML = ""; vtip.hidden = true;
    // a repo zoom changes the auto range between the Timeline and the visual views
    if (st.focus && st.preset === "auto") recompute(false);
    renderCrumbs();
    const visual = t !== "timeline";
    $("staticNote").textContent = {
      timeline: "Hover the chart for exact values on any day.",
      city: "Drag to orbit · scroll to zoom · click a building for details",
      evolution: "Drag to pan · scroll to zoom · double-click to re-centre",
      codemap: "Drag to orbit · scroll to zoom · hover a block for the file",
      graph: "",
    }[t];
    mainEl.classList.toggle("visual", visual);
    stage.hidden = !visual;
    (visual ? $("stagePlayer") : chartCard).appendChild($("player"));
    const entering = visual ? stage : mainEl;
    entering.classList.remove("enter"); void entering.offsetWidth; entering.classList.add("enter");
    if (!visual) { stage.classList.remove("no-time"); resize(); draw(); return; }
    const my = ++mountToken;
    $("stageLoading").hidden = false;
    try {
      const mod = await VIEWS[t]();
      if (my !== mountToken) return;
      const v = await mod.default(viewCtx);
      if (my !== mountToken) { v.destroy(); return; }
      active = v;
      stage.classList.toggle("no-time", !v.timeAware);
      // time-based views start from the beginning so they build up in front of you
      if (v.timeAware && st.view === "animated" && !playing && cursor >= lastIndex() &&
          !matchMedia("(prefers-reduced-motion: reduce)").matches) { cursor = 0; holdT = 0; play(); }
      v.setDay(cursorDay(), playing);
    } catch (err) {
      toast(`Couldn't open this view: ${(err as Error).message}`);
    } finally {
      if (my === mountToken) $("stageLoading").hidden = true;
    }
  }
  $("tabs").addEventListener("click", (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>(".tab");
    if (b && b.dataset.tab !== st.tab) { sound.ui("tab"); void setTab(b.dataset.tab as Tab); }
  });
  addEventListener("resize", moveInk);

  // ---------------------------------------------------------------- auto-refresh
  let version = Date.parse(u.generatedAt) || 0, refreshing = false;
  async function refresh(manual: boolean) {
    if (refreshing) return;
    refreshing = true;
    const btn = $("refreshBtn");
    btn.classList.add("spinning");
    try {
      const v = Date.parse((await dataVersion()) ?? "") || 0;
      if (v && v > version) {
        const fresh = await loadDataset();
        version = Date.parse(fresh.generated_at) || v;
        applyDataset(fresh);
        toast("New pushes loaded");
      } else if (manual) toast("You're up to date");
    } catch {
      if (manual) toast("Couldn't reach the server — try again in a moment");
    } finally {
      refreshing = false;
      setTimeout(() => btn.classList.remove("spinning"), 400);
      renderUpdated();
    }
  }
  function applyDataset(fresh: Dataset) {
    u = prepare(fresh, isDark() ? PALETTE.dark : PALETTE.light);
    clearDetailCache();
    pickerKeys = "";
    recompute(false);
  }
  $("refreshBtn").onclick = () => refresh(true);
  setInterval(() => { if (document.visibilityState === "visible") refresh(false); else renderUpdated(); }, REFRESH_MS);
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") refresh(false); });

  // keyboard
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      if (!tableModal.hidden) { closeTable(); return; }
      const open = POPS.find(([p]) => !$(p).hidden);
      if (open) { setPop(null); $(open[1]).focus(); }
      return;
    }
    if (!tableModal.hidden) return;
    const tag = (e.target as HTMLElement).tagName;
    if (tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA" || e.metaKey || e.ctrlKey) return;
    if (/^[1-5]$/.test(e.key) && !e.altKey) { if (TABS[Number(e.key) - 1].id !== st.tab) sound.ui("tab"); void setTab(TABS[Number(e.key) - 1].id); return; }
    if (e.key === "m" || e.key === "M") { toggleMute(); return; }
    if (e.code === "Space" && st.view === "animated") { e.preventDefault(); playing ? pause() : play(); }
    else if (e.key === "Home") { cursor = 0; holdT = 0; yAnim = yTarget(view, 0, st.log); kick(); updateLive(true); }
    else if ((e.key === "ArrowRight" || e.key === "ArrowLeft") && st.view === "animated") {
      pause();
      const stepIdx = e.shiftKey ? 7 / view.step : 1;
      cursor = Math.max(0, Math.min(lastIndex(), Math.round(cursor) + (e.key === "ArrowRight" ? stepIdx : -stepIdx)));
      kick(); updateLive(true);
    }
  });

  // ---------------------------------------------------------------- KPI tiles
  // Tiles are built once, then updated in place so numbers can count up and pulse.
  const kpiShown = new Map<string, number>();
  const kpiRaf = new Map<string, number>();
  const kpiBump = new Map<string, number>();
  function renderKpis(endDay = st.to) {
    const to = Math.max(st.from, Math.min(endDay, st.to));
    const k = kpis(u, visible(), st.from, to);
    const li = Math.min(to, u.day1) - u.day0;
    const loc = visible().reduce((sum, p) => { const v = to >= p.born ? p.loc[li] : NaN; return sum + (Number.isNaN(v) ? 0 : v); }, 0);
    const nRepos = visible().filter((p) => p.born <= to).length;
    const days = (n: number) => `${Math.round(n)} day${Math.round(n) === 1 ? "" : "s"}`;
    const tiles: { id: string; label: string; v: number | null; fmt: (v: number) => string; text?: string; sub: string; hue: number }[] = [
      { id: "commits", label: "Commits", v: k.commits, fmt: fmtInt, sub: `${fmtInt(k.activeDays)} active days`, hue: 200 },
      { id: "net", label: "Net lines", v: k.netLines, fmt: (v) => fmtSigned(fmtCompact(Math.abs(v)), v), hue: 150,
        sub: `<span class="up">+${fmtCompact(k.added)}</span> / <span class="down">−${fmtCompact(k.removed)}</span>` },
      { id: "loc", label: "Lines of code", v: loc, fmt: fmtCompact, sub: `across ${nRepos} repo${nRepos === 1 ? "" : "s"}`, hue: 265 },
      { id: "size", label: "Size growth", v: k.sizeDelta, fmt: (v) => fmtSigned(fmtBytes(Math.abs(v)), v), sub: "tracked files incl. assets", hue: 320 },
      { id: "streak", label: "Longest streak", v: k.longestStreak, fmt: days, hue: 25,
        sub: k.currentStreak ? `current: ${days(k.currentStreak)}` : `${k.newRepos} new repo${k.newRepos === 1 ? "" : "s"} started` },
      { id: "top", label: "Most active", v: null, fmt: String, text: k.topRepo ? esc(k.topRepo.name) : "–", hue: 45,
        sub: k.topRepo ? `${fmtInt(k.topRepo.commits)} commits · ${Math.round((k.topRepo.commits / Math.max(1, k.commits)) * 100)}% of all` : "no commits in range" },
    ];
    const host = $("kpis");
    if (host.children.length !== tiles.length) {
      host.innerHTML = tiles.map((t, i) => `<div class="kpi" data-k="${t.id}" style="--i:${i};--h:${t.hue}"><div class="label">${t.label}</div><div class="value num"></div><div class="sub"></div><span class="kpi-glow" aria-hidden="true"></span></div>`).join("");
      kpiShown.clear();
    }
    const live = playing && st.view === "animated";
    const now = performance.now();
    for (const t of tiles) {
      const el = host.querySelector<HTMLElement>(`[data-k="${t.id}"]`)!;
      const val = el.querySelector<HTMLElement>(".value")!;
      el.querySelector<HTMLElement>(".sub")!.innerHTML = t.sub;
      if (t.v === null) {
        if (val.innerHTML !== t.text) {
          val.innerHTML = t.text ?? "";
          if (live && kpiShown.has(t.id)) bump(el, t.id, now);
          kpiShown.set(t.id, 0);
        }
        continue;
      }
      const from = kpiShown.get(t.id);
      kpiShown.set(t.id, t.v);
      cancelAnimationFrame(kpiRaf.get(t.id) ?? 0);
      if (from === undefined || from === t.v || live || reducedMQ.matches) {
        val.textContent = t.fmt(t.v);
        if (live && from !== undefined && t.v > from) bump(el, t.id, now);
        continue;
      }
      const t0 = performance.now(), dur = 700, target = t.v;
      const stepK = (n: number) => {
        const p = Math.min(1, (n - t0) / dur), e = 1 - (1 - p) ** 4;
        val.textContent = t.fmt(from + (target - from) * e);
        if (p < 1) kpiRaf.set(t.id, requestAnimationFrame(stepK));
      };
      kpiRaf.set(t.id, requestAnimationFrame(stepK));
    }
  }
  function bump(el: HTMLElement, id: string, now: number) {
    if (now - (kpiBump.get(id) ?? 0) < 260) return;
    kpiBump.set(id, now);
    el.classList.remove("bump"); void el.offsetWidth; el.classList.add("bump");
  }

  // ---------------------------------------------------------------- repo picker
  let pickerKeys = "";
  let sortKey: SortKey = loadSort();
  function renderPicker() {
    const fromI = Math.max(st.from, u.day0) - u.day0, toI = Math.min(st.to, u.day1) - u.day0;
    const rc = new Map(candidates.map((p) => {
      let c = 0; for (let i = fromI; i <= toI; i++) c += p.commits[i];
      return [p.name, c] as const;
    }));
    const byAlpha = (a: Prepared, b: Prepared) => a.name.localeCompare(b.name, undefined, { sensitivity: "base", numeric: true });
    const rows = [...candidates].sort(
      sortKey === "name" ? byAlpha
      : sortKey === "old" ? (a, b) => createdDay(a) - createdDay(b) || byAlpha(a, b)
      : (a, b) => createdDay(b) - createdDay(a) || byAlpha(a, b));
    const keys = sortKey + "\n" + rows.map((p) => p.name).join("\n");
    if (keys !== pickerKeys) { // rebuild only when the set changes, so focus and scroll survive toggles
      pickerKeys = keys;
      repoList.innerHTML = rows.map((p) => {
        const idle = st.preset !== "auto" && rc.get(p.name) === 0;
        const made = createdDay(p);
        return `<div class="rp-row" data-name="${esc(p.name)}" title="${esc(p.raw.description ?? p.name)}${"\n"}Created ${fmtDate(made)}">
          <label><input type="checkbox" class="cb"><span class="dot"></span><span class="name">${esc(p.name)}</span>${idle ? `<span class="tag">idle</span>` : ""}<span class="when">${esc(fmtMonthYear(made))}</span></label>
          <span class="val num"></span><button type="button" class="only" aria-label="Show only ${esc(p.name)}">Only</button></div>`;
      }).join("") || `<div class="rp-empty">No repos have commits in this range.</div>`;
    }
    const byName = new Map(u.repos.map((p) => [p.name, p]));
    for (const row of repoList.querySelectorAll<HTMLElement>(".rp-row")) {
      const p = byName.get(row.dataset.name!)!;
      const on = !st.hidden.has(p.name);
      row.querySelector<HTMLInputElement>(".cb")!.checked = on;
      row.classList.toggle("off", !on);
      row.querySelector<HTMLElement>(".dot")!.style.background = on ? (p.color ?? theme.neutralSeries) : "";
    }
    filterPicker();
    const shown = visible().length, total = candidates.length;
    const badge = $("reposBadge");
    badge.textContent = shown === total ? String(total) : `${shown}/${total}`;
    badge.classList.toggle("partial", shown !== total);
    $("reposBtn").title = `${shown} of ${total} repos shown`;
    $("rpCount").textContent = `${shown} of ${total} shown`;
    $<HTMLInputElement>("idleChk").checked = st.idle;
    $("idleLbl").hidden = st.preset === "auto"; // auto range has no idle repos
    for (const b of $("rpSort").querySelectorAll<HTMLElement>("button")) b.setAttribute("aria-pressed", String(b.dataset.s === sortKey));
    $("idleNote").textContent = idleCount ? `(${idleCount})` : "";
  }
  function filterPicker() {
    const norm = (s: string) => s.toLowerCase().replace(/[-_.\s]+/g, "");
    const q = norm(search.value);
    let n = 0;
    for (const row of repoList.querySelectorAll<HTMLElement>(".rp-row")) {
      row.hidden = !!q && !norm(row.dataset.name!).includes(q);
      if (!row.hidden) n++;
    }
    let empty = repoList.querySelector<HTMLElement>(".rp-nomatch");
    if (!n && q && candidates.length) {
      if (!empty) { empty = Object.assign(document.createElement("div"), { className: "rp-empty rp-nomatch" }); repoList.appendChild(empty); }
      empty.textContent = `No repo matches “${search.value.trim()}”.`;
    } else empty?.remove();
  }

  // ---------------------------------------------------------------- language mix
  // In fit mode the panel stretches to the chart's height, so list as many languages as fit.
  let langCap = 8;
  function fitLangs() {
    let cap = 8;
    if (FIT.matches) {
      const side = document.querySelector<HTMLElement>(".side")!, panel = $("langPanel"), list = $("langs");
      const gap = parseFloat(getComputedStyle(side).rowGap) || 14;
      const padB = parseFloat(getComputedStyle(panel).paddingBottom) || 16;
      const row = list.querySelector<HTMLElement>(".lang-row")?.offsetHeight || 22;
      const avail = side.getBoundingClientRect().bottom - $("heatPanel").offsetHeight - gap - list.getBoundingClientRect().top - padB;
      cap = Math.max(4, Math.min(16, Math.floor(avail / row)));
    }
    if (cap !== langCap) { langCap = cap; if (view) renderLangs(Math.min(Math.floor(cursorDay()), st.to)); }
  }
  function renderLangs(day: number) {
    const mix = languageMix(u, visible(), day);
    const total = mix.reduce((s, [, v]) => s + v, 0);
    const keep = mix.length <= langCap ? mix.length : langCap - 1;
    const top = mix.slice(0, keep);
    const rest = mix.slice(keep).reduce((s, [, v]) => s + v, 0);
    if (rest > 0) top.push(["Other", rest]);
    const max = top[0]?.[1] ?? 1;
    $("langSub").textContent = total ? `${fmtInt(total)} lines on ${fmtDate(day)}` : `No code yet on ${fmtDate(day)}`;
    const host = $("langs");
    // reuse rows so the width transition animates during playback
    const rows = host.querySelectorAll<HTMLElement>(".lang-row");
    if (rows.length !== top.length) {
      host.innerHTML = top.map(() => `<div class="lang-row"><span class="lname"></span><div class="track"><div class="fill"></div></div><span class="lval num"></span></div>`).join("");
    }
    host.querySelectorAll<HTMLElement>(".lang-row").forEach((row, i) => {
      const [name, v] = top[i];
      row.querySelector(".lname")!.textContent = name;
      (row.querySelector(".fill") as HTMLElement).style.width = `${(v / max) * 100}%`;
      row.querySelector(".lval")!.innerHTML = `${fmtCompact(v)}<span>${Math.round((v / total) * 100)}%</span>`;
    });
  }

  // ---------------------------------------------------------------- heatmap
  let heatCells: { el: HTMLElement; day: number }[] = [];
  let heatWeeks = 1;
  // size cells so the whole range fits the panel's width; very long ranges fall back to scrolling
  function sizeHeat() {
    const avail = $("heatScroll").clientWidth;
    if (!avail) return;
    const maxC = FIT.matches && innerHeight < 760 ? 13 : 16;
    const gap = 2;
    const c = Math.max(6, Math.min(maxC, Math.floor((avail - (heatWeeks - 1) * gap) / heatWeeks)));
    const wrapEl = $("heatWrap");
    if (wrapEl.style.getPropertyValue("--c") !== `${c}px`) { wrapEl.style.setProperty("--c", `${c}px`); fitLangs(); }
  }
  function renderHeatmap() {
    const days = commitsPerDay(u, visible(), st.from, st.to);
    const nz = days.map((d) => d.c).filter((c) => c > 0).sort((a, b) => a - b);
    const q = (p: number) => nz.length ? nz[Math.min(nz.length - 1, Math.floor(p * nz.length))] : 1;
    const t1 = q(0.25), t2 = q(0.5), t3 = q(0.8);
    const level = (c: number) => (c <= 0 ? 0 : c <= t1 ? 1 : c <= t2 ? 2 : c <= t3 ? 3 : 4);
    const dow = (d: number) => (new Date(d * 86_400_000).getUTCDay() + 6) % 7;
    const start = st.from - dow(st.from);
    const host = $("heat");
    let html = "";
    heatCells = [];
    const byDay = new Map(days.map((d) => [d.day, d]));
    let lastMonth = -1;
    heatWeeks = Math.max(1, Math.floor((st.to - start) / 7) + 1);
    for (let w = start; w <= st.to; w += 7) {
      const labelDay = Math.max(w, st.from);
      const m = new Date(labelDay * 86_400_000).getUTCMonth();
      const showM = m !== lastMonth;
      html += `<span class="mlabel">${showM ? fmtMonth(labelDay) : ""}</span>`;
      if (showM) lastMonth = m;
      for (let i = 0; i < 7; i++) {
        const d = w + i;
        const rec = byDay.get(d);
        if (d < st.from || d > st.to || !rec) { html += `<span class="cell out"></span>`; continue; }
        const title = `${fmtDate(d)}: ${rec.c} commit${rec.c === 1 ? "" : "s"}${rec.byRepo.length ? "\n" + rec.byRepo.slice(0, 5).map(([n, c]) => `${n} · ${c}`).join("\n") : ""}`;
        html += `<span class="cell l${level(rec.c)}" data-d="${d}" title="${esc(title)}"></span>`;
      }
    }
    host.innerHTML = html;
    host.querySelectorAll<HTMLElement>(".cell[data-d]").forEach((el) => heatCells.push({ el, day: Number(el.dataset.d) }));
    const total = days.reduce((s, d) => s + d.c, 0);
    $("heatSub").textContent = `${fmtInt(total)} commits over ${fmtInt(days.length)} days`;
    sizeHeat();
    const sc = host.parentElement!;
    sc.scrollLeft = sc.scrollWidth;
    lastHeatDay = -1;
  }
  function markHeat(day: number) {
    const anim = st.view === "animated";
    for (const c of heatCells) {
      c.el.classList.toggle("future", anim && c.day > day);
      c.el.classList.toggle("cur", anim && c.day === day && cursor < lastIndex());
    }
    // when the range is wider than the panel, keep the playhead's week in view
    const sc = $("heatScroll");
    if (anim && sc.scrollWidth > sc.clientWidth + 1) {
      const cell = heatCells.find((c) => c.day === day) ?? heatCells[heatCells.length - 1];
      if (cell) {
        const target = cell.el.offsetLeft - sc.clientWidth * 0.6;
        sc.scrollLeft = Math.max(0, Math.min(sc.scrollWidth - sc.clientWidth, target));
      }
    }
  }

  // ---------------------------------------------------------------- table
  function renderTable() {
    const to = Math.min(st.to, u.day1) - u.day0;
    const fromI = Math.max(st.from, u.day0) - u.day0;
    const rows = candidates.map((p) => {
      let c = 0; for (let i = fromI; i <= to; i++) c += p.commits[i];
      const locEnd = p.loc[to], locStart = fromI > 0 ? p.loc[fromI - 1] : NaN;
      const dl = (Number.isNaN(locEnd) ? 0 : locEnd) - (Number.isNaN(locStart) ? 0 : locStart);
      return `<tr><td><span class="dot" style="background:${p.color ?? theme.neutralSeries}"></span>${esc(p.name)}</td>
        <td>${fmtDate(p.born)}</td><td>${fmtInt(c)}</td><td>${fmtInt(p.cumCommits[to])}</td>
        <td>${Number.isNaN(locEnd) ? "–" : fmtInt(locEnd)}</td><td>${fmtSigned(fmtInt(Math.abs(dl)), dl)}</td>
        <td>${Number.isNaN(p.size[to]) ? "–" : fmtBytes(p.size[to])}</td></tr>`;
    }).join("");
    $("tSub").textContent = `${fmtDate(st.from)} – ${fmtDate(st.to)} · ${candidates.length} repo${candidates.length === 1 ? "" : "s"}`;
    $("tbl").innerHTML = `<thead><tr><th>Repo</th><th>First commit</th><th>Commits in range</th><th>Commits total</th><th>Lines (end)</th><th>Δ lines in range</th><th>Size (end)</th></tr></thead><tbody>${rows}</tbody>`;
  }

  // ---------------------------------------------------------------- exports
  const exportPop = $("exportPop");
  $("exportBtn").onclick = (e) => { e.stopPropagation(); togglePop("exportPop"); };
  const stamp = () => `repo-timelapse-${st.metric}-${fromDay(st.from)}_${fromDay(st.to)}`;
  exportPop.addEventListener("click", async (e) => {
    e.stopPropagation();
    const b = (e.target as HTMLElement).closest<HTMLElement>(".menu-item");
    if (!b) return;
    setPop(null);
    const kind = b.dataset.x!;
    if (kind === "snap" || kind === "rec") {
      try { await (kind === "snap" ? snapshotView() : recordView()); }
      catch (err) { if ((err as Error).name !== "AbortError") toast((err as Error).message || "Export failed"); }
      return;
    }
    // A paused mid-timeline frame exports as that moment; otherwise export the complete chart.
    const moment = st.view === "animated" && !playing && cursor < lastIndex();
    const still = (ctx2: CanvasRenderingContext2D, w: number, h: number) => {
      const cur = moment ? cursor : lastIndex();
      drawFrame(ctx2, view, {
        ...frameOpts(), width: w, height: h, cursor: cur, animated: moment, scale: 1,
        yMax: moment ? yAnim : yTarget(view, cur, st.log), hoverIndex: null, showBrand: true, title: CREDIT,
      }, theme);
    };
    try {
      if (kind === "png") await exportPNG(still, 1600, 900, 2, `${stamp()}.png`);
      else if (kind === "svg") exportSVG(still, 1600, 900, `${stamp()}.svg`);
      else if (kind === "csv") exportCSV();
      else await exportVideo(kind);
    } catch (err) {
      if ((err as Error).name !== "AbortError") toast((err as Error).message || "Export failed");
    }
  });

  function syncExportMenu() {
    const visual = st.tab !== "timeline";
    for (const g of exportPop.querySelectorAll<HTMLElement>(".xp-group")) g.hidden = (g.dataset.for === "visual") !== visual;
    const rec = exportPop.querySelector<HTMLElement>('[data-x="rec"]')!;
    rec.hidden = !!active && !active.timeAware;
  }
  const viewStamp = () => `repo-timelapse-${st.tab}-${fromDay(Math.min(Math.floor(cursorDay()), st.to))}`;
  async function snapshotView() {
    const c = active?.canvas();
    if (!c) throw new Error("Nothing to capture yet");
    const blob = await new Promise<Blob | null>((res) => c.toBlob(res, "image/png"));
    if (!blob) throw new Error("Couldn't capture this view");
    download(blob, `${viewStamp()}.png`);
    toast("Snapshot saved");
  }
  /** Replays the timelapse from the start and records the view's canvas as it plays. */
  async function recordView() {
    const c = active?.canvas();
    const withSound = sound.ready && (sound.prefs.music || sound.prefs.sfx);
    const type = (withSound ? bestVideoType(true) : null) ?? bestVideoType();
    if (!c || !type) throw new Error("This browser can't record video. Try Chrome, Edge or Safari.");
    const av = withAudio(c.captureStream(60), type.mime.includes(",") ? sound.stream() : null);
    const stream = av.stream;
    const rec = new MediaRecorder(stream, { mimeType: type.mime, videoBitsPerSecond: 12_000_000 });
    const chunks: Blob[] = [];
    rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
    const done = new Promise<void>((res) => { rec.onstop = () => res(); });
    const duration = Math.max(4, (st.to - st.from) / daysPerSecond());
    const modal = $("modal"), bar = $("mBar");
    let cancelled = false;
    modal.hidden = false;
    $("mTitle").textContent = "Recording this view…";
    $("mText").textContent = `About ${Math.round(duration + 2)} s. Keep this tab open and visible; you can orbit or zoom while it records.`;
    $("mCancel").onclick = () => { cancelled = true; pause(); };
    // the modal sits over the stage; make it see-through so the recording isn't obscured
    modal.classList.add("recording");
    st.loop = false; syncControls();
    cursor = 0; holdT = 0;
    rec.start(250);
    play();
    const t0 = performance.now();
    await new Promise<void>((res) => {
      const tickRec = () => {
        bar.style.width = `${Math.min(100, ((performance.now() - t0) / 1000 / (duration + 2)) * 100)}%`;
        if (cancelled || (!playing && performance.now() - t0 > 1500)) { setTimeout(res, cancelled ? 0 : 1800); return; }
        requestAnimationFrame(tickRec);
      };
      requestAnimationFrame(tickRec);
    });
    rec.stop(); await done;
    av.stop();
    modal.hidden = true; modal.classList.remove("recording"); bar.style.width = "0";
    if (cancelled) return;
    download(new Blob(chunks, { type: type.mime.split(";")[0] }), `${viewStamp()}.${type.ext}`);
    toast("Video saved");
  }

  function exportCSV() {
    const head = ["date", ...view.series.map((s) => s.repo.name), ...(view.total ? ["all_repos"] : [])];
    const lines = [head.join(",")];
    view.xs.forEach((d, i) => {
      const vals = view.series.map((s) => (Number.isNaN(s.values[i]) ? "" : String(s.values[i])));
      if (view.total) vals.push(Number.isNaN(view.total.values[i]) ? "" : String(view.total.values[i]));
      lines.push([fromDay(d), ...vals].join(","));
    });
    download(new Blob([lines.join("\n")], { type: "text/csv" }), `${stamp()}${st.mode === "period" ? "-weekly" : ""}.csv`);
  }

  async function exportVideo(kind: string) {
    const type = bestVideoType();
    if (!type) throw new Error("This browser can't record video. Try Chrome, Edge or Safari.");
    const dims = kind === "v11" ? [1080, 1080, 1.45] : kind === "v916" ? [1080, 1920, 1.7] : [1920, 1080, 1.6];
    const [vw, vh, sc] = dims;
    const W2 = vw / sc, H2 = vh / sc; // draw in logical px, scaled up
    const n = lastIndex();
    const dps = daysPerSecond();
    const duration = Math.max(4, (st.to - st.from) / dps);
    let yv = yTarget(view, 0, st.log);
    pause();
    const withSound = sound.ready && (sound.prefs.music || sound.prefs.sfx);
    const vfx = new TimelineFx(withSound ? sound : null, reducedMQ.matches);
    const ac = new AbortController();
    const modal = $("modal"), bar = $("mBar");
    modal.hidden = false;
    $("mTitle").textContent = "Recording video…";
    $("mText").textContent = `${Math.round(duration + 2)} s ${type.ext.toUpperCase()} at ${vw}×${vh}${withSound ? ", with sound" : ""}. Keep this tab open and visible while it records.`;
    $("mCancel").onclick = () => ac.abort();
    if (withSound) { exporting = true; sound.setPlaying(true); }
    try {
      const { blob, ext } = await recordVideo({
        width: vw, height: vh, fps: 60, durationSec: duration, holdSec: 2, signal: ac.signal,
        onProgress: (p) => { bar.style.width = `${p * 100}%`; },
        audio: withSound ? sound.stream() : null,
        frame: (c, p, dt) => {
          const cur = p * n;
          const target = yTarget(view, cur, st.log);
          const k = dt === 0 ? 1 : 1 - Math.exp(-dt * 5);
          yv = st.log ? 10 ** (Math.log10(yv) + (Math.log10(target) - Math.log10(yv)) * k) : yv + (target - yv) * k;
          c.setTransform(sc, 0, 0, sc, 0, 0);
          c.fillStyle = theme.surface; c.fillRect(0, 0, W2, H2);
          c.save(); vfx.pre(c);
          const L2 = drawFrame(c, view, {
            width: W2, height: H2, cursor: cur, yMax: yv, log: st.log, logMin: logFloor(view), animated: true,
            daysPerSecond: dps, showBrand: true, title: CREDIT,
          }, theme);
          c.restore();
          vfx.heads = L2.heads ?? [];
          const day = view.xs[Math.floor(cur)] + (cur % 1) * view.step;
          if (dt > 0) vfx.step(dt, view, u, day, true, W2, H2, L2);
          if (withSound) sound.progress(p);
          vfx.draw(c, W2, H2, L2, theme.dark, 1);
        },
      });
      download(blob, `${stamp()}-${vw}x${vh}.${ext}`);
      toast("Video saved");
    } finally {
      modal.hidden = true; bar.style.width = "0";
      if (exporting) { exporting = false; sound.setPlaying(false); }
    }
  }

  function toast(msg: string, ms = 2600) {
    document.querySelectorAll(".toast").forEach((x) => x.remove());
    const t = Object.assign(document.createElement("div"), { className: "toast", textContent: msg });
    document.body.appendChild(t);
    setTimeout(() => { t.classList.add("out"); setTimeout(() => t.remove(), 260); }, ms);
  }

  // ---------------------------------------------------------------- go
  new ResizeObserver(() => resize()).observe(wrap);
  new ResizeObserver(() => sizeHeat()).observe($("heatScroll"));
  FIT.addEventListener("change", () => resize());
  resize();
  recompute(true);
  void setTab(st.tab);
  requestAnimationFrame(moveInk);
  document.fonts?.ready.then(() => { moveInk(); if (st.tab === "timeline") draw(); });
  if (st.view === "animated") {
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) { cursor = lastIndex(); yAnim = yTarget(view, cursor, st.log); draw(); updateLive(true); }
    else play();
  }
}
