// Graph — an Orbis-style 3D dependency graph: every source file is a node (size = lines,
// colour = language), arrows are imports between files, and faint branches show the folder
// structure so files that import nothing still sit with their neighbours.
import ForceGraph3D from "3d-force-graph";
import { buildTree, langColor, type DirNode } from "../detail";
import { toDay } from "../data";
import { compact, declutter, esc, observeSize, under, type ViewCtx, type VisualView } from "./common";
import { subtree } from "./codemap";

interface GN { id: string; name: string; kind: "file" | "dir" | "repo"; repo: string; path: string; lang?: string; loc: number; deg: number; inn: number; out: number; x?: number; y?: number; z?: number }
interface GL { source: string | GN; target: string | GN; kind: "dep" | "tree" }

export default function graph(ctx: ViewCtx): VisualView {
  const host = ctx.host;
  const el = document.createElement("div");
  el.className = "view-canvas";
  host.appendChild(el);
  const labels = document.createElement("div");
  labels.className = "city-labels";
  host.appendChild(labels);
  const empty = document.createElement("div");
  empty.className = "view-empty"; empty.hidden = true;
  host.appendChild(empty);
  const info = document.createElement("div");
  info.className = "view-card"; info.hidden = true;
  host.appendChild(info);

  let showTree = true;
  ctx.hud.innerHTML = `
    <div class="hud-row"><button class="chip-toggle small" id="grTree" aria-pressed="true"><span class="box"></span>Folder structure</button></div>
    <div class="hud-sub" id="grSub"></div>`;

  const fg = new ForceGraph3D(el, { controlType: "orbit", rendererConfig: { antialias: true, alpha: true, preserveDrawingBuffer: true } })
    .backgroundColor("#00000000")
    .showNavInfo(false)
    .nodeId("id")
    .nodeVal((n: object) => { const g = n as GN; return g.kind === "file" ? 1 + Math.sqrt(g.loc) / 4 : g.kind === "repo" ? 14 : 0.6; })
    .nodeRelSize(4.2)
    .nodeOpacity(0.95)
    .nodeResolution(12)
    .nodeLabel(() => "")
    .linkWidth((l: object) => ((l as GL).kind === "dep" ? 0.6 : 0))
    .linkDirectionalArrowLength((l: object) => ((l as GL).kind === "dep" ? 2.6 : 0))
    .linkDirectionalArrowRelPos(1)
    .linkDirectionalParticles((l: object) => ((l as GL).kind === "dep" ? 1 : 0))
    .linkDirectionalParticleWidth(1.4)
    .linkDirectionalParticleSpeed(0.006)
    .cooldownTicks(260)
    .warmupTicks(30);
  const renderer = fg.renderer() as unknown as { domElement: HTMLCanvasElement; getContext(): WebGLRenderingContext };

  let nodes: GN[] = [], links: GL[] = [];
  let hover: GN | null = null, selected: GN | null = null;
  const neigh = new Map<string, Set<string>>();
  let token = 0, disposed = false, raf = 0;
  let mouse = { x: 0, y: 0 };

  function colors() {
    const dark = ctx.dark();
    const lit = (n: GN) => !hover && !selected ? true : (n === hover || n === selected || neigh.get((hover ?? selected)!.id)?.has(n.id));
    fg.nodeColor((o: object) => {
      const n = o as GN;
      const base = n.kind === "file" ? langColor(n.lang, dark) : n.kind === "repo" ? (dark ? "#e6edf3" : "#1f2328") : (dark ? "#59636e" : "#9aa4b2");
      return lit(n) ? base : dark ? "#1e242c" : "#dde1e6";
    });
    fg.linkColor((o: object) => {
      const l = o as GL;
      const s = l.source as GN, t = l.target as GN;
      const focus = hover ?? selected;
      if (l.kind === "tree") return dark ? "rgba(120,140,170,0.18)" : "rgba(80,90,110,0.22)";
      if (focus && s !== focus && t !== focus) return dark ? "rgba(80,90,110,0.12)" : "rgba(80,90,110,0.12)";
      return focus ? (s === focus ? "#ffa657" : "#79c0ff") : dark ? "rgba(160,190,230,0.55)" : "rgba(40,80,140,0.55)";
    });
    fg.linkVisibility((o: object) => (o as GL).kind === "dep" || showTree);
    fg.linkDirectionalParticleColor(() => (dark ? "#ffd58a" : "#d9822b"));
  }

  ctx.hud.querySelector("#grTree")!.addEventListener("click", (e) => {
    showTree = !showTree;
    (e.currentTarget as HTMLElement).setAttribute("aria-pressed", String(showTree));
    build();
  });

  async function build() {
    const my = ++token;
    const sc = ctx.scope();
    const vis = sc.repo ? ctx.u().repos.filter((p) => p.name === sc.repo) : ctx.visible();
    const det = await ctx.details(vis.map((p) => p.name));
    if (my !== token || disposed) return;
    const avail = vis.filter((p) => det.get(p.name)).map((p) => p.name);
    if (!avail.length) {
      fg.graphData({ nodes: [], links: [] });
      empty.hidden = false;
      empty.innerHTML = sc.repo
        ? `<b>No import graph for ${esc(sc.repo)} yet</b><p>It's collected the next time the repo's Repo Timelapse workflow runs.</p>`
        : `<b>No import graphs yet</b><p>They're collected the next time each repo's workflow runs.</p>`;
      ctx.legend.innerHTML = ""; return;
    }
    empty.hidden = true;
    const names = avail;
    nodes = []; links = []; neigh.clear();
    const add = (a: string, b: string) => {
      if (!neigh.has(a)) neigh.set(a, new Set()); if (!neigh.has(b)) neigh.set(b, new Set());
      neigh.get(a)!.add(b); neigh.get(b)!.add(a);
    };
    let deps = 0;
    for (const name of names) {
      const d = det.get(name)!;
      const p = vis.find((r) => r.name === name)!;
      const tree = buildTree(d, toDay(p.raw.first_day));
      const root = (sc.repo ? subtree(tree.root, sc.path) : tree.root) ?? tree.root;
      const files = tree.files.filter((f) => under(f.path, sc.repo ? sc.path : ""));
      const repoId = `r:${name}`;
      const label = sc.repo && sc.path ? sc.path.split("/").pop()! + "/" : name;
      if (names.length > 1 || showTree) nodes.push({ id: repoId, name: label, kind: "repo", repo: name, path: sc.repo ? sc.path : "", loc: root.loc, deg: 0, inn: 0, out: 0 });
      const fileNode = new Map<number, GN>();
      for (const f of files) {
        const n: GN = { id: `f:${name}/${f.path}`, name: f.name, kind: "file", repo: name, path: f.path, lang: f.lang, loc: f.loc, deg: 0, inn: 0, out: 0 };
        nodes.push(n); fileNode.set(f.idx, n);
      }
      if (showTree || names.length > 1) {
        const walk = (dir: DirNode, parentId: string) => {
          for (const sub of dir.dirs.values()) {
            const id = `d:${name}/${sub.path}`;
            if (showTree) { nodes.push({ id, name: sub.name, kind: "dir", repo: name, path: sub.path, loc: sub.loc, deg: 0, inn: 0, out: 0 }); links.push({ source: parentId, target: id, kind: "tree" }); }
            walk(sub, showTree ? id : parentId);
          }
          for (const f of dir.files) links.push({ source: parentId, target: `f:${name}/${f.path}`, kind: "tree" });
        };
        walk(root, repoId);
      }
      for (const [a, b] of d.deps) {
        const s = fileNode.get(a), t = fileNode.get(b);
        if (!s || !t) continue;
        links.push({ source: s.id, target: t.id, kind: "dep" });
        s.out++; t.inn++; s.deg++; t.deg++; add(s.id, t.id); deps++;
      }
    }
    hover = selected = null; info.hidden = true;
    colors();
    fg.graphData({ nodes, links });
    const fileCount = nodes.filter((n) => n.kind === "file").length;
    (ctx.hud.querySelector("#grSub") as HTMLElement).textContent = `${compact(fileCount)} files · ${compact(deps)} import links`;
    let fitted = false;
    fg.onEngineStop(() => { if (!fitted && !disposed) { fitted = true; fg.zoomToFit(900, 30); } });
    setTimeout(() => { if (!fitted && !disposed) fg.zoomToFit(900, 30); }, 2500);
    legend();
    makeLabels();
  }

  function legend() {
    const m = new Map<string, number>();
    for (const n of nodes) if (n.kind === "file" && n.lang) m.set(n.lang, (m.get(n.lang) ?? 0) + 1);
    const top = [...m].sort((a, b) => b[1] - a[1]).slice(0, 8);
    ctx.legend.innerHTML = `<div class="lg-title">Node size = lines · arrows = imports · click a ${ctx.scope().repo ? "folder" : "repo or folder"} node to zoom in</div>
      <div class="lg-items">${top.map(([l]) => `<span><i style="background:${langColor(l, ctx.dark())}"></i>${esc(l)}</span>`).join("")}</div>`;
  }

  // labels for the most-imported files
  let labelled: { n: GN; el: HTMLDivElement }[] = [];
  function makeLabels() {
    labels.innerHTML = "";
    labelled = nodes.filter((n) => n.kind === "file" && n.inn > 0).sort((a, b) => b.inn - a.inn).slice(0, 10)
      .map((n) => { const e = document.createElement("div"); e.className = "city-label small"; e.textContent = n.name; labels.appendChild(e); return { n, el: e }; });
  }
  function placeLabels() {
    raf = requestAnimationFrame(placeLabels);
    const items: { el: HTMLElement; x: number; y: number }[] = [];
    for (const { n, el: e } of labelled) {
      if (n.x == null) { e.hidden = true; continue; }
      const c = fg.graph2ScreenCoords(n.x, n.y!, n.z!);
      e.hidden = false;
      items.push({ el: e, x: c.x, y: c.y - 8 });
    }
    declutter(items);
  }

  el.addEventListener("pointermove", (e) => { const r = host.getBoundingClientRect(); mouse = { x: e.clientX - r.left, y: e.clientY - r.top }; });
  fg.onNodeHover((o: object | null) => {
    hover = o as GN | null;
    el.style.cursor = hover ? "pointer" : "";
    colors();
    if (!hover) { ctx.tip.hide(); return; }
    const n = hover;
    ctx.tip.show(mouse.x, mouse.y, n.kind === "file"
      ? `<b>${esc(n.name)}</b><div class="tip-row muted">${esc(n.repo)}/${esc(n.path)}</div>
         <div class="tip-row"><span class="sw" style="background:${langColor(n.lang, ctx.dark())}"></span>${esc(n.lang ?? "")}</div>
         <div class="tip-grid"><span>Lines</span><b>${compact(n.loc)}</b><span>Imports</span><b>${n.out}</b><span>Imported by</span><b>${n.inn}</b></div>`
      : `<b>${esc(n.kind === "repo" ? n.name : n.path + "/")}</b><div class="tip-grid"><span>Lines</span><b>${compact(n.loc)}</b></div>`);
  });
  fg.onNodeClick((o: object) => {
    const n = o as GN;
    // repos and folders: zoom the whole view into them
    if (n.kind !== "file") {
      const sc = ctx.scope();
      if (!(n.repo === sc.repo && n.path === sc.path)) { ctx.tip.hide(); ctx.setScope(n.repo, n.path); return; }
    }
    selected = n; colors();
    const dist = 90;
    const r = Math.hypot(n.x!, n.y!, n.z!) || 1;
    fg.cameraPosition({ x: n.x! * (1 + dist / r), y: n.y! * (1 + dist / r), z: n.z! * (1 + dist / r) }, { x: n.x!, y: n.y!, z: n.z! }, 900);
    if (n.kind !== "file") { info.hidden = true; return; }
    const ids = neigh.get(n.id) ?? new Set();
    const imp = links.filter((l) => l.kind === "dep" && (l.source as GN) === n).map((l) => (l.target as GN));
    const by = links.filter((l) => l.kind === "dep" && (l.target as GN) === n).map((l) => (l.source as GN));
    info.hidden = false;
    info.innerHTML = `<div class="vc-head"><span class="sw" style="background:${langColor(n.lang, ctx.dark())}"></span><b>${esc(n.name)}</b><button class="vc-x" aria-label="Close">×</button></div>
      <p class="vc-desc">${esc(n.repo)}/${esc(n.path)} · ${compact(n.loc)} lines · ${ids.size} neighbour${ids.size === 1 ? "" : "s"}</p>
      ${imp.length ? `<div class="vc-list"><span>Imports</span>${imp.slice(0, 8).map((x) => `<code>${esc(x.path)}</code>`).join("")}${imp.length > 8 ? `<em>+${imp.length - 8} more</em>` : ""}</div>` : ""}
      ${by.length ? `<div class="vc-list"><span>Imported by</span>${by.slice(0, 8).map((x) => `<code>${esc(x.path)}</code>`).join("")}${by.length > 8 ? `<em>+${by.length - 8} more</em>` : ""}</div>` : ""}`;
    info.querySelector(".vc-x")!.addEventListener("click", () => { selected = null; info.hidden = true; colors(); });
  });
  fg.onBackgroundClick(() => { selected = null; info.hidden = true; colors(); });

  function resize() { fg.width(host.clientWidth).height(host.clientHeight); }
  const unobserve = observeSize(host, resize);
  resize();
  build();
  raf = requestAnimationFrame(placeLabels);

  return {
    timeAware: false,
    setDay() { /* latest snapshot only */ },
    update() { colors(); build(); },
    resize,
    destroy() {
      disposed = true; cancelAnimationFrame(raf); unobserve();
      (fg as unknown as { _destructor(): void })._destructor();
      el.remove(); labels.remove(); empty.remove(); info.remove();
    },
    canvas: () => renderer.domElement,
  };
}
