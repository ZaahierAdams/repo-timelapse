// Shared contract between the app shell (main.ts) and the visual views.
import type { Metric, Prepared, Universe } from "../data";
import type { RawDetail } from "../detail";

export type Tab = "timeline" | "city" | "evolution" | "codemap" | "graph";

export interface ViewCtx {
  host: HTMLElement;          // fills the stage; views put their canvas here
  hud: HTMLElement;           // overlay for per-view controls (top-left)
  legend: HTMLElement;        // overlay for legends (bottom-left)
  u(): Universe;
  visible(): Prepared[];      // repos switched on in the picker
  metric(): Metric;
  range(): [number, number];
  day(): number;              // playhead (fractional days)
  playing(): boolean;
  dark(): boolean;
  owner: string;
  avatar?: string;
  details(names: string[]): Promise<Map<string, RawDetail | null>>;
  tip: { show(x: number, y: number, html: string): void; hide(): void };
  open(tab: Tab, repo?: string): void;
  githubUrl(repo?: string): string;
  /** what the visual views are zoomed into: everything, one repo, or a folder inside it */
  scope(): Scope;
  setScope(repo: string | null, path?: string): void;
  /** sound effects (null when sound is unavailable); views that use it set `ownsSound` */
  sound: ViewSound;
  reducedMotion(): boolean;
}
export interface ViewSound {
  files(add: number, mod: number, del: number, pan?: number): void;
  birth(slot: number, pan?: number): void;
  pulse(n: number): void;
}
export interface Scope { repo: string | null; path: string }
/** is `p` inside the folder `dir` ("" = repo root)? */
export const under = (p: string, dir: string) => !dir || p === dir || p.startsWith(dir + "/");

export interface VisualView {
  /** playhead moved (also called every frame while playing) */
  setDay(day: number, playing: boolean): void;
  /** selection, range, metric, theme or data changed */
  update(): void;
  resize(): void;
  destroy(): void;
  /** the canvas to snapshot / record */
  canvas(): HTMLCanvasElement | null;
  /** views that only show the latest snapshot hide the player */
  readonly timeAware: boolean;
  /** the view makes its own activity sounds (the shell then only adds the music and finale) */
  readonly ownsSound?: boolean;
}

export type ViewFactory = (ctx: ViewCtx) => VisualView | Promise<VisualView>;

// ---------------------------------------------------------------- helpers
export const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export function at(u: Universe, p: Prepared, arr: Float64Array, day: number) {
  const i = Math.max(0, Math.min(arr.length - 1, Math.floor(day) - u.day0));
  const v = arr[i];
  return Number.isNaN(v) ? 0 : v;
}
export function metricAt(u: Universe, p: Prepared, m: Metric, day: number) {
  return at(u, p, m === "commits" ? p.cumCommits : m === "loc" ? p.loc : p.size, day);
}
/** commits in the `n` days up to and including `day` */
export function recentCommits(u: Universe, p: Prepared, day: number, n: number) {
  const end = Math.min(p.commits.length - 1, Math.floor(day) - u.day0);
  let s = 0;
  for (let i = Math.max(0, end - n + 1); i <= end; i++) s += p.commits[i];
  return s;
}
export function mainLang(p: Prepared, day: number): string | null {
  const l = p.langsAt(Math.floor(day));
  let best: string | null = null, bv = 0;
  for (const [k, v] of Object.entries(l)) if (v > bv) { bv = v; best = k; }
  return best ?? p.raw.language;
}
export const compact = (n: number) =>
  n >= 1e6 ? `${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(n >= 1e4 ? 0 : 1)}k` : String(Math.round(n));
export const bytes = (n: number) =>
  n >= 1 << 30 ? `${(n / (1 << 30)).toFixed(1)} GB` : n >= 1 << 20 ? `${(n / (1 << 20)).toFixed(1)} MB` : `${Math.round(n / 1024)} KB`;

/** Read a CSS custom property from the document */
export const cssVar = (n: string) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();

/** Squarified treemap (Bruls et al.) of weighted items into a rectangle. */
export interface Rect { x: number; y: number; w: number; h: number }
export function squarify<T>(items: { w: number; v: T }[], r: Rect): { rect: Rect; v: T }[] {
  const out: { rect: Rect; v: T }[] = [];
  const total = items.reduce((s, i) => s + i.w, 0);
  if (!total || r.w <= 0 || r.h <= 0) return out;
  const scale = (r.w * r.h) / total;
  const rest = items.filter((i) => i.w > 0).sort((a, b) => b.w - a.w).map((i) => ({ a: i.w * scale, v: i.v }));
  let { x, y, w, h } = r;
  const worst = (row: { a: number }[], side: number) => {
    const s = row.reduce((t, i) => t + i.a, 0);
    let mx = 0, mn = Infinity;
    for (const i of row) { mx = Math.max(mx, i.a); mn = Math.min(mn, i.a); }
    return Math.max((side * side * mx) / (s * s), (s * s) / (side * side * mn));
  };
  let row: typeof rest = [];
  while (rest.length) {
    const side = Math.min(w, h);
    const next = rest[0];
    if (!row.length || worst([...row, next], side) <= worst(row, side)) { row.push(next); rest.shift(); continue; }
    lay();
  }
  if (row.length) lay();
  return out;
  function lay() {
    const s = row.reduce((t, i) => t + i.a, 0);
    if (w >= h) {
      const cw = s / h; let cy = y;
      for (const i of row) { const ch = i.a / cw; out.push({ rect: { x, y: cy, w: cw, h: ch }, v: i.v }); cy += ch; }
      x += cw; w -= cw;
    } else {
      const ch = s / w; let cx = x;
      for (const i of row) { const cw = i.a / ch; out.push({ rect: { x: cx, y, w: cw, h: ch }, v: i.v }); cx += cw; }
      y += ch; h -= ch;
    }
    row = [];
  }
}

/** Debounced resize observer helper */
export function observeSize(el: HTMLElement, fn: () => void) {
  let t = 0;
  const ro = new ResizeObserver(() => { cancelAnimationFrame(t); t = requestAnimationFrame(fn); });
  ro.observe(el);
  return () => ro.disconnect();
}

/** Place HTML labels in priority order, hiding any that would overlap one already placed.
 *  (x, y) is the anchor: the label's bottom-centre. */
export function declutter(items: { el: HTMLElement; x: number; y: number }[], pad = 3) {
  const placed: [number, number, number, number][] = [];
  for (const it of items) {
    const w = it.el.offsetWidth || 60, h = it.el.offsetHeight || 18;
    const x0 = it.x - w / 2, y0 = it.y - h, x1 = x0 + w, y1 = it.y;
    const hit = placed.some(([a, b, c, d]) => x0 < c + pad && x1 > a - pad && y0 < d + pad && y1 > b - pad);
    it.el.style.visibility = hit ? "hidden" : "";
    if (!hit) { placed.push([x0, y0, x1, y1]); it.el.style.transform = `translate(${x0}px, ${y0}px)`; }
  }
}
