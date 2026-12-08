// File-level detail for the visual views (Evolution, Code map, Graph).
// Collected per repo by collector/collect.py and fetched lazily, one batch per view.

export interface RawDetail {
  v: number;
  langs: string[];
  paths: string[];
  /** [path index, lines, language index, commits touching it] — source files at HEAD */
  files: [number, number, number, number][];
  /** [day offset from the repo's first day, [path index * 3 + op]] — op 0 add, 1 modify, 2 delete */
  events: [number, number[]][];
  /** [from file index, to file index] — imports between HEAD files */
  deps: [number, number][];
  truncated?: boolean;
}

type Fetcher = (names: string[]) => Promise<Record<string, RawDetail | null>>;
const cache = new Map<string, Promise<RawDetail | null>>();
let fetcher: Fetcher = async () => ({});

export function setDetailFetcher(f: Fetcher) { fetcher = f; cache.clear(); }
export function clearDetailCache() { cache.clear(); }

/** Detail for each name (null where none was collected yet). Batched and cached. */
export async function loadDetails(names: string[]): Promise<Map<string, RawDetail | null>> {
  const missing = names.filter((n) => !cache.has(n));
  if (missing.length) {
    const batch = fetcher(missing).catch(() => ({} as Record<string, RawDetail | null>));
    for (const n of missing) cache.set(n, batch.then((r) => r[n] ?? null));
  }
  const out = new Map<string, RawDetail | null>();
  await Promise.all(names.map(async (n) => out.set(n, await cache.get(n)!)));
  return out;
}

// ---------------------------------------------------------------- language colours
// GitHub's (linguist) colours, so the views read the same as a repo's language bar.
const LANG_COLORS: Record<string, string> = {
  TypeScript: "#3178c6", JavaScript: "#f1e05a", Python: "#3572a5", "C#": "#178600", Dart: "#00b4ab",
  Kotlin: "#a97bff", Java: "#b07219", Swift: "#f05138", "Objective-C": "#438eff", HTML: "#e34c26",
  CSS: "#663399", SQL: "#e38c00", Shell: "#89e051", PowerShell: "#012456", Vue: "#41b883",
  Svelte: "#ff3e00", Astro: "#ff5a03", Go: "#00add8", Rust: "#dea584", PHP: "#4f5d95", Ruby: "#701516",
  C: "#555555", "C++": "#f34b7d", Shaders: "#5686a5", GDScript: "#355570", Lua: "#000080", R: "#198ce7",
  HLSL: "#aace60", JSON: "#8a8a8a",
};
export function langColor(lang: string | null | undefined, dark = true): string {
  const c = lang ? LANG_COLORS[lang] : undefined;
  if (c) {
    // a few linguist colours vanish on a dark background; lift them
    if (dark && (lang === "PowerShell" || lang === "Lua" || lang === "C")) return "#8aa0c8";
    return c;
  }
  // stable fallback hue from the name
  let h = 0;
  for (const ch of lang ?? "?") h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return `hsl(${h % 360} 55% ${dark ? 62 : 45}%)`;
}

// ---------------------------------------------------------------- derived structures
export interface FileNode { path: string; name: string; loc: number; lang: string; commits: number; born: number; idx: number }
export interface DirNode { path: string; name: string; dirs: Map<string, DirNode>; files: FileNode[]; loc: number }

/** Folder tree of the HEAD files; `born` is the day (absolute) each file first appeared. */
export function buildTree(d: RawDetail, day0: number): { root: DirNode; files: FileNode[] } {
  const bornAt = new Map<number, number>();
  for (const [off, codes] of d.events) {
    for (const c of codes) {
      const p = Math.floor(c / 3);
      if (!bornAt.has(p)) bornAt.set(p, off);
    }
  }
  const root: DirNode = { path: "", name: "", dirs: new Map(), files: [], loc: 0 };
  const files: FileNode[] = [];
  d.files.forEach(([pi, loc, li, commits], idx) => {
    const path = d.paths[pi];
    const parts = path.split("/");
    let dir = root;
    root.loc += loc;
    for (let k = 0; k < parts.length - 1; k++) {
      let next = dir.dirs.get(parts[k]);
      if (!next) {
        next = { path: parts.slice(0, k + 1).join("/"), name: parts[k], dirs: new Map(), files: [], loc: 0 };
        dir.dirs.set(parts[k], next);
      }
      next.loc += loc;
      dir = next;
    }
    const f: FileNode = {
      path, name: parts[parts.length - 1], loc, lang: d.langs[li] ?? "?", commits, idx,
      born: day0 + (bornAt.get(pi) ?? 0),
    };
    dir.files.push(f);
    files.push(f);
  });
  return { root, files };
}

/** Language of any path (by extension), for files that no longer exist at HEAD. */
export function langOfPath(d: RawDetail, path: string): string {
  const ext = path.slice(path.lastIndexOf(".")).toLowerCase();
  for (const [pi, , li] of d.files) if (d.paths[pi].toLowerCase().endsWith(ext)) return d.langs[li];
  return "?";
}
