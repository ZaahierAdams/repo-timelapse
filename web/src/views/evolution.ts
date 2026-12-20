// Evolution — a Gource-style animation of the whole portfolio.
// You sit at the centre; each repo branches out into its folders and files. As the playhead
// moves, files sprout when they're added, flash when they're changed and fade out when deleted,
// with beams from your avatar to whatever was touched that day.
import { forceLink, forceManyBody, forceRadial, forceSimulation, type Simulation, type SimulationLinkDatum, type SimulationNodeDatum } from "d3-force";
import { langColor, type RawDetail } from "../detail";
import { fmtDate, toDay, type Prepared } from "../data";
import { compact, esc, observeSize, under, type ViewCtx, type VisualView } from "./common";

type Kind = "root" | "repo" | "dir" | "file";
interface N extends SimulationNodeDatum {
  id: string; kind: Kind; name: string; parent: N | null; repo: string; lang?: string; color: string; path: string;
  flash: number; flashColor: string; dying: number; children: number; r: number;
}
type L = SimulationLinkDatum<N> & { source: N; target: N };
interface Ev { day: number; repo: string; codes: number[] }

const ADD = "#7ee787", MOD = "#ffa657", DEL = "#ff7b72";

export default function evolution(ctx: ViewCtx): VisualView {
  const host = ctx.host;
  const canvas = document.createElement("canvas");
  canvas.className = "view-canvas";
  host.appendChild(canvas);
  const g = canvas.getContext("2d")!;
  ctx.hud.innerHTML = `<div class="hud-date" id="evDate"></div><div class="hud-sub" id="evSub"></div>`;

  const nodes: N[] = [];
  const links: L[] = [];
  const byId = new Map<string, N>();
  const root: N = mk("root", "", "you", null, "", "#ffffff");
  root.fx = 0; root.fy = 0;
  const sim: Simulation<N, L> = forceSimulation<N, L>(nodes)
    .force("link", forceLink<N, L>(links).distance((l) => (l.target.kind === "file" ? 7 : l.target.kind === "dir" ? 22 : 80)).strength((l) => (l.target.kind === "repo" ? 0.3 : 0.9)))
    .force("charge", forceManyBody<N>().strength((n) => (n.kind === "file" ? -5 : n.kind === "dir" ? -45 : n.kind === "repo" ? -420 : -200)).theta(0.95).distanceMax(500))
    // repos settle on a ring around you, each growing its own tree outwards
    .force("ring", forceRadial<N>((n) => (n.kind === "repo" ? ringR(n) : 0)).strength((n) => (n.kind === "repo" ? 0.12 : 0)))
    .alphaDecay(0.015).velocityDecay(0.35)
    .stop();

  let details = new Map<string, RawDetail | null>();
  let events: Ev[] = [];
  let evPtr = 0, processedDay = -Infinity;
  let day = ctx.day(), playing = false, disposed = false, raf = 0;
  let W = 800, H = 500, dpr = 1;
  const cam = { x: 0, y: 0, k: 1 }, camT = { x: 0, y: 0, k: 1 };
  let manual = false;
  const beams: { a: N; b: N; t: number; color: string }[] = [];
  const dev = { x: 0, y: 0, tx: 0, ty: 0 };
  const avatar = new Image();
  let avatarOk = false;
  if (ctx.avatar) { avatar.crossOrigin = "anonymous"; avatar.referrerPolicy = "no-referrer"; avatar.onload = () => { avatarOk = true; }; avatar.src = ctx.avatar; }
  let token = 0;
  let noDetail: string[] = [];
  // effects (world-space sparks and shockwaves, screen-space flash and shake)
  interface Spark { x: number; y: number; vx: number; vy: number; life: number; max: number; color: string; r: number }
  const sparks: Spark[] = [];
  const waves: { x: number; y: number; t: number; max: number; color: string; r1: number }[] = [];
  const floats: { x: number; y: number; t: number; text: string; color: string }[] = [];
  const trail: { x: number; y: number }[] = [];
  let shakeA = 0, flashA = 0, flashC = "#ffffff", activity = 0, activityPop = 0;
  const stars = Array.from({ length: 260 }, () => ({ x: Math.random(), y: Math.random(), z: 0.15 + Math.random() * 0.85, tw: Math.random() * 6.28 }));
  const reduced = () => ctx.reducedMotion();
  function spray(x: number, y: number, color: string, n: number, speed: number) {
    if (reduced() || sparks.length > 1400) return;
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2, v = (speed * (0.3 + Math.random() * 0.7)) / cam.k;
      sparks.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, life: 0, max: 0.5 + Math.random() * 0.7, color, r: 1 + Math.random() * 1.8 });
    }
  }
  const panOf = (wx: number) => Math.max(-0.8, Math.min(0.8, ((wx - cam.x) * cam.k) / Math.max(1, W / 2)));
  let langCount = new Map<string, number>();

  function mk(kind: Kind, id: string, name: string, parent: N | null, repo: string, color: string): N {
    const n: N = { id, kind, name, parent, repo, color, path: "", flash: 0, flashColor: color, dying: 0, children: 0, r: 2 };
    if (parent) {
      const a = Math.random() * Math.PI * 2;
      n.x = (parent.x ?? 0) + Math.cos(a) * 6; n.y = (parent.y ?? 0) + Math.sin(a) * 6;
      parent.children++;
      links.push({ source: parent, target: n });
    } else { n.x = 0; n.y = 0; }
    nodes.push(n); byId.set(id, n);
    return n;
  }
  function remove(n: N) {
    const i = nodes.indexOf(n); if (i >= 0) nodes.splice(i, 1);
    byId.delete(n.id);
    const li = links.findIndex((l) => l.target === n); if (li >= 0) links.splice(li, 1);
    if (n.parent) {
      n.parent.children--;
      if (n.parent.kind === "dir" && n.parent.children <= 0) remove(n.parent);
    }
  }

  // zoomed into a repo (or a folder in it): that node sits at the centre instead of you
  let scoped = false, prefix = "";
  function repoNode(p: Prepared) {
    let n = byId.get(`r:${p.name}`);
    if (!n) {
      const label = scoped && prefix ? prefix.split("/").pop()! + "/" : p.name;
      n = mk("repo", `r:${p.name}`, label, scoped ? null : root, p.name, p.color ?? "#9aa4b2");
      n.r = 5; n.path = scoped ? prefix : "";
      if (scoped) { n.fx = 0; n.fy = 0; }
      else { const a = (hash(p.name) % 360) * Math.PI / 180; n.x = Math.cos(a) * 60; n.y = Math.sin(a) * 60; }
    }
    return n;
  }
  function fileNode(repo: N, path: string, lang: string): N {
    const id = `f:${repo.repo}/${path}`;
    let n = byId.get(id);
    if (n) return n;
    const rel = prefix ? path.slice(prefix.length + 1) : path;
    const parts = rel.split("/");
    let parent = repo;
    for (let i = 0; i < parts.length - 1; i++) {
      const full = (prefix ? prefix + "/" : "") + parts.slice(0, i + 1).join("/");
      const did = `d:${repo.repo}/${full}`;
      let d = byId.get(did);
      if (!d) { d = mk("dir", did, parts[i], parent, repo.repo, "#8b949e"); d.r = 1.4; d.path = full; }
      parent = d;
    }
    n = mk("file", id, parts[parts.length - 1], parent, repo.repo, langColor(lang, ctx.dark()));
    n.lang = lang; n.path = path;
    n.r = 2.3;
    langCount.set(lang, (langCount.get(lang) ?? 0) + 1);
    return n;
  }

  const langCache = new Map<string, Map<string, string>>();
  function langOf(repo: string, d: RawDetail, path: string) {
    let m = langCache.get(repo);
    if (!m) {
      m = new Map();
      for (const [pi, , li] of d.files) {
        const p = d.paths[pi]; const ext = p.slice(p.lastIndexOf(".")).toLowerCase();
        if (!m.has(ext)) m.set(ext, d.langs[li]);
      }
      langCache.set(repo, m);
    }
    return m.get(path.slice(path.lastIndexOf(".")).toLowerCase()) ?? "?";
  }

  function reset() {
    nodes.length = 0; links.length = 0; byId.clear(); beams.length = 0; langCount = new Map();
    nodes.push(root); byId.set("", root); root.children = 0;
    evPtr = 0; processedDay = -Infinity;
  }

  const pool = () => { const sc = ctx.scope(); return sc.repo ? ctx.u().repos.filter((p) => p.name === sc.repo) : ctx.visible(); };
  async function load() {
    const my = ++token;
    const sc = ctx.scope();
    scoped = !!sc.repo; prefix = sc.repo ? sc.path : "";
    const vis = pool();
    details = await ctx.details(vis.map((p) => p.name));
    if (my !== token || disposed) return;
    const evs: Ev[] = [];
    noDetail = [];
    for (const p of vis) {
      const d = details.get(p.name);
      if (!d) { noDetail.push(p.name); continue; }
      const base = toDay(p.raw.first_day);
      for (const [off, codes] of d.events) evs.push({ day: base + off, repo: p.name, codes });
    }
    evs.sort((a, b) => a.day - b.day);
    events = evs;
    reset();
    advance(day, false);
    sim.alpha(1);
    for (let i = 0; i < 80; i++) sim.tick();
    legend();
  }

  /** apply everything up to `to`; animate only the last stretch */
  function advance(to: number, animate: boolean) {
    const vis = pool();
    const byName = new Map(vis.map((p) => [p.name, p]));
    if (to < processedDay) { reset(); animate = false; }
    // repos appear on their first commit
    const bornNow: { n: N; p: Prepared }[] = [];
    for (const p of vis) if (p.born <= to && !byId.has(`r:${p.name}`)) {
      const n = repoNode(p);
      if (animate && p.born >= Math.floor(to) - 1) bornNow.push({ n, p });
    }
    let nAdd = 0, nMod = 0, nDel = 0;
    for (const n of [...nodes]) if (n.kind === "repo" && (!byName.has(n.repo) || byName.get(n.repo)!.born > to)) removeRepo(n.repo);
    const flashFrom = animate ? Math.floor(to) - 1 : Infinity;
    let touched: N[] = [];
    while (evPtr < events.length && events[evPtr].day <= to) {
      const e = events[evPtr++];
      const p = byName.get(e.repo); const d = details.get(e.repo);
      if (!p || !d) continue;
      const rn = repoNode(p);
      const live = animate && e.day >= flashFrom;
      for (const c of e.codes) {
        const path = d.paths[Math.floor(c / 3)], op = c % 3;
        if (prefix && !under(path, prefix) || path === prefix) continue;
        const id = `f:${e.repo}/${path}`;
        if (op === 2) {
          const n = byId.get(id);
          if (n) {
            if (live) { n.dying = 1; n.flash = 1; n.flashColor = DEL; touched.push(n); nDel++; spray(n.x ?? 0, n.y ?? 0, DEL, 5, 70); }
            else removeFile(n);
          }
          continue;
        }
        const isNew = !byId.has(id);
        const n = fileNode(rn, path, langOf(e.repo, d, path));
        n.dying = 0;
        if (live) {
          n.flash = 1; n.flashColor = op === 0 ? ADD : MOD; touched.push(n);
          if (op === 0 || isNew) { nAdd++; spray(n.x ?? 0, n.y ?? 0, n.color, 7, 120); } else nMod++;
        }
      }
      if (live) { rn.flash = 1; rn.flashColor = "#ffffff"; }
    }
    // repos without file history pulse on their commit days
    if (animate) {
      const i = Math.floor(to) - ctx.u().day0;
      for (const p of vis) if (p.commits[i] > 0 && !scoped) { const rn = byId.get(`r:${p.name}`); if (rn && rn.flash < 0.3) { rn.flash = 1; rn.flashColor = "#ffffff"; } }
    }
    processedDay = to;
    // births: a shockwave, a flash in the repo's colour, and a boom
    for (const { n, p } of bornNow) {
      waves.push({ x: n.x ?? 0, y: n.y ?? 0, t: 0, max: 1.3, color: n.color, r1: 260 });
      waves.push({ x: n.x ?? 0, y: n.y ?? 0, t: -0.15, max: 1.0, color: "#ffffff", r1: 140 });
      spray(n.x ?? 0, n.y ?? 0, n.color, 60, 320);
      shakeA = Math.max(shakeA, 9); flashA = Math.max(flashA, 0.22); flashC = n.color;
      ctx.sound.birth(p.slot, panOf(n.x ?? 0));
    }
    if (animate && (nAdd || nMod || nDel)) {
      const tc = touched.length ? touched.reduce((a, n) => a + (n.x ?? 0), 0) / touched.length : 0;
      ctx.sound.files(nAdd, nMod, nDel, panOf(tc));
      activity += nAdd + nMod + nDel; activityPop = 1;
      if (nAdd + nMod + nDel >= 4 && touched.length) {
        const ty = touched.reduce((a, n) => a + (n.y ?? 0), 0) / touched.length;
        floats.push({ x: tc, y: ty, t: 0, text: nAdd >= nMod ? `+${nAdd + nMod} files` : `${nAdd + nMod + nDel} changed`, color: nAdd >= nMod ? ADD : MOD });
        if (floats.length > 6) floats.shift();
      }
      if (nAdd + nMod + nDel >= 25) shakeA = Math.max(shakeA, 4);
    }
    if (touched.length) {
      if (touched.length > 60) touched = touched.filter((_, i) => i % Math.ceil(touched.length / 60) === 0);
      let cx = 0, cy = 0;
      for (const n of touched) { cx += n.x ?? 0; cy += n.y ?? 0; beams.push({ a: n, b: n, t: 1, color: n.flashColor }); }
      dev.tx = cx / touched.length + 30; dev.ty = cy / touched.length - 30;
    }
    if (beams.length > 160) beams.splice(0, beams.length - 160);
    sim.nodes(nodes);
    (sim.force("link") as ReturnType<typeof forceLink<N, L>>).links(links);
  }
  function removeFile(n: N) {
    const lang = n.lang ?? "?";
    langCount.set(lang, Math.max(0, (langCount.get(lang) ?? 1) - 1));
    remove(n);
  }
  function removeRepo(repo: string) {
    for (const n of [...nodes]) if (n.repo === repo && n.kind === "file") removeFile(n);
    const rn = byId.get(`r:${repo}`); if (rn) remove(rn);
  }

  // ---------------------------------------------------------------- render
  const sprites = new Map<string, HTMLCanvasElement>();
  function glow(color: string) {
    let s = sprites.get(color);
    if (!s) {
      s = document.createElement("canvas"); s.width = s.height = 64;
      const c = s.getContext("2d")!;
      const gr = c.createRadialGradient(32, 32, 0, 32, 32, 32);
      gr.addColorStop(0, color); gr.addColorStop(0.25, color); gr.addColorStop(1, "rgba(0,0,0,0)");
      c.globalAlpha = 0.9; c.fillStyle = gr; c.fillRect(0, 0, 64, 64);
      sprites.set(color, s);
    }
    return s;
  }

  function fitCamera(dt: number) {
    if (!manual && nodes.length > 1) {
      const xs = nodes.map((n) => n.x ?? 0).sort((a, b) => a - b), ys = nodes.map((n) => n.y ?? 0).sort((a, b) => a - b);
      const q = (a: number[], p: number) => a[Math.min(a.length - 1, Math.max(0, Math.floor(a.length * p)))];
      const x0 = q(xs, 0.01), x1 = q(xs, 0.99), y0 = q(ys, 0.01), y1 = q(ys, 0.99);
      const k = Math.min(W / Math.max(120, x1 - x0 + 80), H / Math.max(120, y1 - y0 + 80), 4);
      camT.x = (x0 + x1) / 2; camT.y = (y0 + y1) / 2; camT.k = k;
    }
    const e = 1 - Math.exp(-dt * 2.2);
    cam.x += (camT.x - cam.x) * e; cam.y += (camT.y - cam.y) * e; cam.k += (camT.k - cam.k) * e;
  }

  let lastT = 0, lastHud = 0, hoverN: N | null = null;
  function frame(t: number) {
    if (disposed) return;
    raf = requestAnimationFrame(frame);
    const dt = lastT ? Math.min(0.1, (t - lastT) / 1000) : 0.016;
    lastT = t;
    sim.alphaTarget(playing ? 0.08 : 0.02);
    if (sim.alpha() > 0.005) sim.tick();
    fitCamera(dt);
    const dark = ctx.dark();
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.globalCompositeOperation = "source-over";
    // deep-space backdrop with a slow parallax star field
    const bg = g.createRadialGradient(W / 2, H * 0.45, 0, W / 2, H * 0.45, Math.max(W, H) * 0.75);
    if (dark) { bg.addColorStop(0, "#0d1330"); bg.addColorStop(0.55, "#070a1a"); bg.addColorStop(1, "#020308"); }
    else { bg.addColorStop(0, "#ffffff"); bg.addColorStop(1, "#e8ebf3"); }
    g.fillStyle = bg;
    g.fillRect(0, 0, W, H);
    if (dark) {
      for (const st of stars) {
        const px = (((st.x * W - cam.x * cam.k * 0.04 * st.z) % W) + W) % W;
        const py = (((st.y * H - cam.y * cam.k * 0.04 * st.z) % H) + H) % H;
        g.globalAlpha = (0.25 + 0.5 * st.z) * (0.6 + 0.4 * Math.sin(t / 700 + st.tw));
        g.fillStyle = st.z > 0.8 ? "#cfe0ff" : "#8ea2d8";
        g.fillRect(px, py, st.z * 1.6, st.z * 1.6);
      }
      g.globalAlpha = 1;
    }
    activity *= Math.exp(-dt / 1.2); activityPop *= Math.exp(-dt * 7);
    shakeA *= Math.exp(-dt * 7); flashA *= Math.exp(-dt * 4.5);
    if (shakeA > 0.2 && !reduced()) g.translate((Math.random() - 0.5) * shakeA, (Math.random() - 0.5) * shakeA);
    g.translate(W / 2, H / 2); g.scale(cam.k, cam.k); g.translate(-cam.x, -cam.y);
    const inv = 1 / cam.k;

    // branches
    g.lineWidth = Math.max(0.4, 0.8 * inv);
    g.strokeStyle = dark ? "rgba(140,160,190,0.22)" : "rgba(60,70,90,0.22)";
    g.beginPath();
    for (const l of links) {
      if (l.target.kind === "file") continue;
      g.moveTo(l.source.x!, l.source.y!); g.lineTo(l.target.x!, l.target.y!);
    }
    g.stroke();
    g.strokeStyle = dark ? "rgba(140,160,190,0.10)" : "rgba(60,70,90,0.12)";
    g.beginPath();
    for (const l of links) {
      if (l.target.kind !== "file") continue;
      g.moveTo(l.source.x!, l.source.y!); g.lineTo(l.target.x!, l.target.y!);
    }
    g.stroke();

    // files (glow sprites on dark, flat dots on light)
    if (dark) g.globalCompositeOperation = "lighter";
    for (const n of nodes) {
      if (n.kind !== "file") continue;
      n.flash = Math.max(0, n.flash - dt * 1.4);
      if (n.dying > 0) { n.dying -= dt * 1.2; if (n.dying <= 0) { removeFile(n); continue; } }
      const a = n.dying > 0 ? n.dying : 1;
      const r = n.r * (1 + n.flash * 1.8);
      const col = n.flash > 0.05 ? n.flashColor : n.color;
      g.globalAlpha = a;
      if (dark) g.drawImage(glow(col), n.x! - r * 2.2, n.y! - r * 2.2, r * 4.4, r * 4.4);
      else { g.fillStyle = col; g.beginPath(); g.arc(n.x!, n.y!, r, 0, Math.PI * 2); g.fill(); }
    }
    g.globalAlpha = 1;

    // sparks
    for (let i = sparks.length - 1; i >= 0; i--) {
      const sp = sparks[i];
      sp.life += dt;
      if (sp.life >= sp.max) { sparks[i] = sparks[sparks.length - 1]; sparks.pop(); continue; }
      sp.vx *= Math.exp(-dt * 2.4); sp.vy *= Math.exp(-dt * 2.4);
      sp.x += sp.vx * dt; sp.y += sp.vy * dt;
      const a = 1 - sp.life / sp.max;
      g.globalAlpha = a;
      if (dark) { const rr = sp.r * 3 * inv; g.drawImage(glow(sp.color), sp.x - rr, sp.y - rr, rr * 2, rr * 2); }
      else { g.fillStyle = sp.color; g.beginPath(); g.arc(sp.x, sp.y, sp.r * inv, 0, Math.PI * 2); g.fill(); }
    }
    g.globalAlpha = 1;

    // beams from the developer to touched files: a soft glow, a bright core and a pulse riding out
    dev.x += (dev.tx - dev.x) * (1 - Math.exp(-dt * 3)); dev.y += (dev.ty - dev.y) * (1 - Math.exp(-dt * 3));
    if (dark) g.globalCompositeOperation = "lighter";
    for (let i = beams.length - 1; i >= 0; i--) {
      const b = beams[i];
      b.t -= dt * 1.6;
      if (b.t <= 0 || !byId.has(b.b.id)) { beams.splice(i, 1); continue; }
      const bx = b.b.x!, by = b.b.y!;
      g.strokeStyle = b.color;
      g.globalAlpha = b.t * 0.25; g.lineWidth = 4 * inv;
      g.beginPath(); g.moveTo(dev.x, dev.y); g.lineTo(bx, by); g.stroke();
      g.globalAlpha = b.t * 0.85; g.lineWidth = 1.1 * inv;
      g.beginPath(); g.moveTo(dev.x, dev.y); g.lineTo(bx, by); g.stroke();
      const k = Math.min(1, (1 - b.t) * 2.2);
      const px = dev.x + (bx - dev.x) * k, py = dev.y + (by - dev.y) * k;
      g.globalAlpha = b.t; const pr = 5 * inv;
      if (dark) g.drawImage(glow(b.color), px - pr, py - pr, pr * 2, pr * 2);
      else { g.fillStyle = b.color; g.beginPath(); g.arc(px, py, 1.6 * inv, 0, Math.PI * 2); g.fill(); }
    }
    g.globalAlpha = 1;
    g.globalCompositeOperation = "source-over";

    // repos + hub
    for (const n of nodes) {
      if (n.kind !== "repo") continue;
      n.flash = Math.max(0, n.flash - dt * 1.2);
      const r = (n.children ? 5 : 3.2) * (1 + n.flash * 0.8) * Math.max(1, inv * 0.8);
      g.fillStyle = n.color; g.beginPath(); g.arc(n.x!, n.y!, r, 0, Math.PI * 2); g.fill();
      if (n.flash > 0.05) { g.strokeStyle = n.flashColor; g.globalAlpha = n.flash; g.lineWidth = 2 * inv; g.beginPath(); g.arc(n.x!, n.y!, r + 6 * (1 - n.flash) + 3, 0, Math.PI * 2); g.stroke(); g.globalAlpha = 1; }
    }
    const hubR = 9 * Math.max(1, inv * 0.7);
    if (!scoped) {
      const pulse = 1 + Math.min(1, activity / 30) * 0.6 + Math.sin(t / 400) * 0.06;
      const hg = g.createRadialGradient(0, 0, 0, 0, 0, hubR * 3 * pulse);
      hg.addColorStop(0, dark ? "rgba(140,170,255,0.55)" : "rgba(60,90,200,0.25)"); hg.addColorStop(1, "rgba(140,170,255,0)");
      g.fillStyle = hg; g.beginPath(); g.arc(0, 0, hubR * 3 * pulse, 0, Math.PI * 2); g.fill();
      g.fillStyle = dark ? "#1c2340" : "#dfe3ea"; g.beginPath(); g.arc(0, 0, hubR, 0, Math.PI * 2); g.fill();
    }

    // developer avatar: comet trail + a colour-cycling aura that swells with activity
    const ar = 11 * inv;
    if (events.length || nodes.length > 1) {
      trail.push({ x: dev.x, y: dev.y }); if (trail.length > 26) trail.shift();
      if (!reduced()) {
        if (dark) g.globalCompositeOperation = "lighter";
        trail.forEach((p, i) => {
          const a = i / trail.length;
          // hues snap to 12 steps so the glow sprite cache stays small
          const hue = Math.round(((t / 20 + i * 6) % 360) / 30) * 30;
          const col = `hsl(${hue} 95% ${dark ? 65 : 50}%)`;
          const rr = ar * (0.35 + a * 0.9);
          g.globalAlpha = a * (dark ? 0.55 : 0.35);
          if (dark) g.drawImage(glow(col), p.x - rr, p.y - rr, rr * 2, rr * 2);
          else { g.fillStyle = col; g.beginPath(); g.arc(p.x, p.y, rr * 0.45, 0, Math.PI * 2); g.fill(); }
        });
        g.globalCompositeOperation = "source-over";
        const sw = ar * (1.9 + Math.min(1.2, activity / 25) + activityPop * 0.5);
        const au = g.createRadialGradient(dev.x, dev.y, ar * 0.8, dev.x, dev.y, sw);
        const hue = (t / 15) % 360;
        au.addColorStop(0, `hsla(${hue},95%,65%,${dark ? 0.7 : 0.45})`); au.addColorStop(1, `hsla(${(hue + 80) % 360},95%,65%,0)`);
        g.globalAlpha = 1; g.fillStyle = au; g.beginPath(); g.arc(dev.x, dev.y, sw, 0, Math.PI * 2); g.fill();
      }
      g.save(); g.beginPath(); g.arc(dev.x, dev.y, ar, 0, Math.PI * 2); g.closePath();
      if (avatarOk) { g.clip(); g.drawImage(avatar, dev.x - ar, dev.y - ar, ar * 2, ar * 2); }
      else { g.fillStyle = "#e6edf3"; g.fill(); }
      g.restore();
      g.strokeStyle = dark ? "#fff" : "#111"; g.lineWidth = 1.5 * inv; g.beginPath(); g.arc(dev.x, dev.y, ar, 0, Math.PI * 2); g.stroke();
    }

    // labels in screen space
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.textAlign = "center"; g.textBaseline = "bottom";
    g.font = "600 12px Inter, system-ui, sans-serif";
    const sx = (x: number) => (x - cam.x) * cam.k + W / 2, sy = (y: number) => (y - cam.y) * cam.k + H / 2;
    // repo names: busiest first, skipping any that would overlap
    const placed: [number, number, number, number][] = [];
    const repoNodes = nodes.filter((n) => n.kind === "repo").sort((a, b) => Number(b === hoverN) - Number(a === hoverN) || b.flash - a.flash || b.children - a.children);
    for (const n of repoNodes) {
      if (!n.children && n !== hoverN && n.flash < 0.05) continue; // no file history: label only while active
      const x = sx(n.x!), y = sy(n.y!) - 9;
      const w = g.measureText(n.name).width + 8;
      const box: [number, number, number, number] = [x - w / 2, y - 15, x + w / 2, y + 1];
      if (placed.some(([a, b2, c, d]) => box[0] < c && box[2] > a && box[1] < d && box[3] > b2)) continue;
      placed.push(box);
      g.lineWidth = 3; g.strokeStyle = dark ? "rgba(5,7,10,0.85)" : "rgba(244,245,242,0.9)"; g.strokeText(n.name, x, y);
      g.fillStyle = dark ? (n.children ? "#e6edf3" : "#8b949e") : (n.children ? "#1f2328" : "#6e7781"); g.fillText(n.name, x, y);
    }
    if (cam.k > 1.3) {
      g.font = "500 10.5px Inter, system-ui, sans-serif";
      for (const n of nodes) {
        if (n.kind !== "dir" || n.children < 4) continue;
        g.fillStyle = dark ? "rgba(200,210,225,0.6)" : "rgba(40,50,65,0.6)";
        g.fillText(n.name, sx(n.x!), sy(n.y!) - 4);
      }
    }
    // shockwaves (screen-space radius so they read at any zoom)
    for (let i = waves.length - 1; i >= 0; i--) {
      const w = waves[i];
      w.t += dt;
      if (w.t >= w.max) { waves.splice(i, 1); continue; }
      if (w.t < 0) continue;
      const p = w.t / w.max, e = 1 - (1 - p) ** 3;
      g.globalAlpha = (1 - p) * 0.95; g.strokeStyle = w.color; g.lineWidth = 6 * (1 - p) + 0.5;
      g.beginPath(); g.arc(sx(w.x), sy(w.y), 8 + w.r1 * e, 0, Math.PI * 2); g.stroke();
    }
    g.globalAlpha = 1;
    for (let i = floats.length - 1; i >= 0; i--) {
      const f = floats[i];
      f.t += dt;
      if (f.t > 1.4) { floats.splice(i, 1); continue; }
      const pop = f.t < 0.15 ? 0.6 + f.t / 0.15 * 0.5 : 1.1 - Math.min(0.1, (f.t - 0.15) * 0.3);
      g.globalAlpha = f.t < 1 ? 1 : 1 - (f.t - 1) / 0.4;
      g.font = `800 ${15 * pop}px "Space Grotesk Variable", Inter, system-ui, sans-serif`;
      g.lineWidth = 4; g.strokeStyle = dark ? "rgba(0,0,0,0.7)" : "rgba(255,255,255,0.9)";
      const fx = sx(f.x), fy = sy(f.y) - 16 - f.t * 30;
      g.strokeText(f.text, fx, fy); g.fillStyle = f.color; g.fillText(f.text, fx, fy);
    }
    g.globalAlpha = 1;
    // activity meter, top right
    const act = Math.round(activity);
    if (act >= 6 && !reduced()) {
      g.save();
      g.translate(W - 18, 34); g.scale(1 + activityPop * 0.3, 1 + activityPop * 0.3);
      g.textAlign = "right"; g.textBaseline = "middle";
      const hue = (120 + Math.min(act, 120) * 1.6) % 360;
      g.font = `800 30px "Space Grotesk Variable", Inter, system-ui, sans-serif`;
      g.lineJoin = "round"; g.lineWidth = 9; g.strokeStyle = `hsl(${hue} 95% 60% / ${dark ? 0.3 : 0.18})`;
      g.strokeText(`⚡${act}`, 0, 0);
      g.fillStyle = `hsl(${hue} 95% ${dark ? 66 : 45}%)`;
      g.fillText(`⚡${act}`, 0, 0);
      g.font = "700 10px Inter, system-ui, sans-serif"; g.fillStyle = dark ? "rgba(255,255,255,0.7)" : "rgba(0,0,0,0.55)";
      g.fillText("FILES IN FLIGHT", 0, 23);
      g.restore();
    }
    if (flashA > 0.01 && !reduced()) { g.globalAlpha = flashA * (dark ? 0.5 : 0.3); g.fillStyle = flashC; g.fillRect(0, 0, W, H); g.globalAlpha = 1; }
    if (hoverN && byId.has(hoverN.id)) {
      g.strokeStyle = dark ? "#fff" : "#000"; g.lineWidth = 1.5;
      g.beginPath(); g.arc(sx(hoverN.x!), sy(hoverN.y!), 7, 0, Math.PI * 2); g.stroke();
    }
    if (t - lastHud > 150) { hud(); lastHud = t; }
  }

  function hud() {
    const d = Math.min(Math.floor(day), ctx.range()[1]);
    const files = nodes.filter((n) => n.kind === "file").length;
    const repos = nodes.filter((n) => n.kind === "repo").length;
    (ctx.hud.querySelector("#evDate") as HTMLElement).textContent = fmtDate(d);
    (ctx.hud.querySelector("#evSub") as HTMLElement).textContent = `${repos} repo${repos === 1 ? "" : "s"} · ${compact(files)} files`;
  }
  function legend() {
    const top = [...langCount].filter(([, c]) => c > 0).sort((a, b) => b[1] - a[1]).slice(0, 8);
    ctx.legend.innerHTML = `
      <div class="lg-items">${top.map(([l]) => `<span><i style="background:${langColor(l, ctx.dark())}"></i>${esc(l)}</span>`).join("")}</div>
      <div class="lg-items lg-ops"><span><i style="background:${ADD}"></i>added</span><span><i style="background:${MOD}"></i>changed</span><span><i style="background:${DEL}"></i>deleted</span></div>
      ${noDetail.length ? `<div class="lg-note">${noDetail.length} repo${noDetail.length === 1 ? " has" : "s have"} no file history yet (it's collected on the next push)</div>` : ""}`;
  }

  // ---------------------------------------------------------------- interaction: pan / zoom / hover
  let drag: { x: number; y: number; cx: number; cy: number } | null = null;
  const toWorld = (ex: number, ey: number) => {
    const r = canvas.getBoundingClientRect();
    return { x: (ex - r.left - W / 2) / cam.k + cam.x, y: (ey - r.top - H / 2) / cam.k + cam.y, sx: ex - r.left, sy: ey - r.top };
  };
  canvas.addEventListener("wheel", (e) => {
    e.preventDefault(); manual = true;
    const w = toWorld(e.clientX, e.clientY);
    const f = Math.exp(-e.deltaY * 0.0015);
    camT.k = cam.k = Math.max(0.05, Math.min(12, cam.k * f));
    camT.x = cam.x = w.x - (w.sx - W / 2) / cam.k; camT.y = cam.y = w.y - (w.sy - H / 2) / cam.k;
  }, { passive: false });
  canvas.addEventListener("pointerdown", (e) => { drag = { x: e.clientX, y: e.clientY, cx: cam.x, cy: cam.y }; canvas.setPointerCapture(e.pointerId); });
  canvas.addEventListener("pointerup", (e) => {
    const wasDrag = drag && Math.abs(e.clientX - drag.x) + Math.abs(e.clientY - drag.y) > 4;
    drag = null;
    if (wasDrag || !hoverN) return;
    // click a repo or folder to zoom into it; click the centre node to step back out
    const n = hoverN;
    if (n.kind === "dir") ctx.setScope(n.repo, n.path);
    else if (n.kind === "repo") {
      if (!scoped) ctx.setScope(n.repo, "");
      else if (prefix) ctx.setScope(n.repo, prefix.includes("/") ? prefix.slice(0, prefix.lastIndexOf("/")) : "");
      else ctx.setScope(null);
    }
  });
  canvas.addEventListener("dblclick", () => { manual = false; });
  canvas.addEventListener("pointermove", (e) => {
    if (drag && (Math.abs(e.clientX - drag.x) + Math.abs(e.clientY - drag.y) > 3)) {
      manual = true;
      camT.x = cam.x = drag.cx - (e.clientX - drag.x) / cam.k; camT.y = cam.y = drag.cy - (e.clientY - drag.y) / cam.k;
      ctx.tip.hide(); return;
    }
    const w = toWorld(e.clientX, e.clientY);
    let best: N | null = null, bd = (14 / cam.k) ** 2;
    for (const n of nodes) {
      if (n.kind === "root") continue;
      const d = (n.x! - w.x) ** 2 + (n.y! - w.y) ** 2;
      if (d < bd) { bd = d; best = n; }
    }
    hoverN = best;
    if (!best) { ctx.tip.hide(); return; }
    const path = best.path;
    canvas.style.cursor = best.kind === "repo" || best.kind === "dir" ? "pointer" : "";
    ctx.tip.show(w.sx, w.sy, best.kind === "repo"
      ? `<b>${esc(best.name)}</b><div class="tip-row">${best.children} item${best.children === 1 ? "" : "s"} · ${scoped ? "click to step out" : "click to zoom in"}</div>`
      : `<b>${esc(best.name)}</b><div class="tip-row muted">${esc(best.repo)}/${esc(best.kind === "dir" ? path + "/" : path)}</div>${best.kind === "dir" ? `<div class="tip-row">click to zoom in</div>` : ""}
         ${best.lang ? `<div class="tip-row"><span class="sw" style="background:${best.color}"></span>${esc(best.lang)}</div>` : ""}`);
  });
  canvas.addEventListener("pointerleave", () => { hoverN = null; ctx.tip.hide(); });

  function resize() {
    W = host.clientWidth; H = host.clientHeight; dpr = Math.min(2, devicePixelRatio);
    canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
  }
  const unobserve = observeSize(host, resize);
  resize();
  reset();
  load();
  raf = requestAnimationFrame(frame);

  return {
    timeAware: true,
    ownsSound: true,
    setDay(d, isPlaying) {
      const prev = day;
      day = d; playing = isPlaying;
      if (!events.length && !nodes.length) return;
      if (Math.floor(d) !== Math.floor(prev) || d < processedDay) {
        const jump = Math.abs(d - prev) > 45 && !isPlaying;
        advance(d, !jump);
        sim.alpha(Math.max(sim.alpha(), 0.25));
        if (jump) for (let i = 0; i < 60; i++) sim.tick();
        legend();
      }
    },
    update() { langCache.clear(); load(); },
    resize,
    destroy() { disposed = true; cancelAnimationFrame(raf); unobserve(); sim.stop(); canvas.remove(); },
    canvas: () => canvas,
  };
}

/** repos with files sit further out so their trees have room; empty ones stay on an inner ring */
function ringR(n: { children: number }) { return n.children ? 230 : 120; }
function hash(s: string) { let h = 2166136261; for (const c of s) h = Math.imul(h ^ c.charCodeAt(0), 16777619); return h >>> 0; }
