// Timeline effects: watches the playhead for things worth celebrating (a repo's first commit,
// round-number milestones, one repo overtaking another, record days, streaks, the finale) and
// turns them into particles, shockwaves, banners and sound. Drawn on top of the chart frame, so
// the same director also runs inside video exports.
import { fmtCompact, fmtDate, fmtMetric, type Metric, type Prepared, type Universe, type View } from "./data";
import type { Layout } from "./chart";

export interface FxSound {
  commit(slot: number, count: number, pan?: number): void;
  birth(slot: number, pan?: number): void;
  milestone(level: number): void;
  overtake(leader: boolean, pan?: number): void;
  fanfare(n: number): void;
  finale(): void;
  pulse(n: number): void;
}

interface P { x: number; y: number; vx: number; vy: number; life: number; max: number; r: number; color: string; kind: 0 | 1 | 2; rot: number; vr: number }
interface Ring { x: number; y: number; t: number; max: number; r0: number; r1: number; color: string; w: number }
interface Floater { x: number; y: number; text: string; color: string; t: number; max: number; size: number }
interface Callout { title: string; sub: string; color: string; color2?: string; t: number; max: number; icon: string }
interface Banner { title: string; sub: string; color: string; t: number; max: number; level: number }

const DISPLAY = `"Space Grotesk Variable", "Inter Variable", system-ui, sans-serif`;
const UI = `"Inter Variable", system-ui, sans-serif`;
const CONFETTI = ["#ff5ea8", "#ffd23f", "#3ee0a1", "#4cc9f0", "#a78bfa", "#ff8a3d", "#ffffff"];

function thresholds(metric: Metric, which: "total" | "repo"): number[] {
  const out: number[] = [];
  const k0 = metric === "commits" ? (which === "total" ? 1 : 1) : metric === "loc" ? 3 : 6;
  const steps = which === "total" ? [1, 2.5, 5] : [1, 5];
  for (let k = k0; k < k0 + 9; k++) for (const s of steps) out.push(s * 10 ** k);
  if (metric === "commits" && which === "total") out.unshift(10, 25, 50);
  return [...new Set(out)].sort((a, b) => a - b);
}
const UNIT: Record<Metric, string> = { commits: "COMMITS", loc: "LINES OF CODE", size: "OF CODE & ASSETS" };
const STREAKS = [3, 5, 7, 10, 14, 21, 30, 45, 60, 90, 100, 150, 200, 365];

export class TimelineFx {
  private parts: P[] = [];
  private rings: Ring[] = [];
  private floaters: Floater[] = [];
  private callouts: Callout[] = [];
  private banner: Banner | null = null;
  private shake = 0;
  private flash = 0;
  private flashColor = "#ffffff";
  private combo = 0;
  private comboShown = 0;
  private comboPop = 0;
  private time = 0;
  private rays = 0;
  // event state
  private lastDay = NaN;
  private milestoneNext = 0;
  private repoNext = new Map<string, number>();
  private ranks: string[] = [];
  private pairCool = new Map<string, number>();
  private bestDay = 0;
  private streak = 0;
  private finaleDone = false;
  private key = "";
  heads: NonNullable<Layout["heads"]> = [];

  /** fewer particles, for devices that can't keep up */
  lite = false;
  constructor(private sound: FxSound | null, private reduced = false) {}

  get busy() {
    return this.parts.length > 0 || this.rings.length > 0 || this.floaters.length > 0 || this.callouts.length > 0 || !!this.banner || this.flash > 0.01 || this.shake > 0.2;
  }

  /** forget history (new view, or the playhead jumped) without firing anything */
  private resync(view: View, u: Universe, at: number, playingKey: string) {
    this.key = playingKey;
    // at the very start, rewind one day so the first repo's birth still fires
    const day = at <= view.from + 0.001 ? view.from - 1 : at;
    this.lastDay = day;
    const tot = this.totalAt(view, u, day);
    const T = thresholds(this.metricOf(view), "total");
    this.milestoneNext = T.findIndex((x) => x > tot);
    this.repoNext.clear();
    const RT = thresholds(view.metric, "repo");
    for (const s of view.series) this.repoNext.set(s.repo.name, RT.findIndex((x) => x > this.repoVal(s.repo, view, u, day)));
    this.ranks = this.rank(view, u, day);
    this.bestDay = 0; this.streak = 0;
    for (let d = view.from; d <= day; d++) {
      const c = this.dayCommits(view, u, d);
      if (c > this.bestDay) this.bestDay = c;
      this.streak = c > 0 ? this.streak + 1 : 0;
    }
    this.finaleDone = day >= view.to;
  }
  reset() { this.key = ""; this.parts = []; this.rings = []; this.floaters = []; this.callouts = []; this.banner = null; this.combo = 0; }

  private metricOf(view: View): Metric { return view.mode === "period" ? "commits" : view.metric; }
  private repoVal(p: Prepared, view: View, u: Universe, day: number) {
    const i = Math.max(0, Math.min(u.day1, Math.floor(day)) - u.day0);
    if (day < p.born) return 0;
    const v = view.metric === "commits" ? p.cumCommits[i] : view.metric === "loc" ? p.loc[i] : p.size[i];
    return Number.isNaN(v) ? 0 : v;
  }
  private totalAt(view: View, u: Universe, day: number) {
    let s = 0;
    if (view.mode === "period") {
      // per-week mode: milestones count commits made within the range
      const i1 = Math.min(u.day1, Math.floor(day)) - u.day0, i0 = view.from - u.day0;
      for (const sr of view.series) for (let i = Math.max(0, i0); i <= i1; i++) s += sr.repo.commits[i];
      return s;
    }
    for (const sr of view.series) s += this.repoVal(sr.repo, view, u, day);
    return s;
  }
  private dayCommits(view: View, u: Universe, d: number) {
    const i = d - u.day0; let c = 0;
    if (i < 0 || d > u.day1) return 0;
    for (const sr of view.series) c += sr.repo.commits[i];
    return c;
  }
  private rank(view: View, u: Universe, day: number) {
    return view.series.filter((s) => day >= s.repo.born).map((s) => ({ n: s.repo.name, v: this.repoVal(s.repo, view, u, day) }))
      .filter((r) => r.v > 0).sort((a, b) => b.v - a.v).map((r) => r.n);
  }
  private head(name: string) { return this.heads.find((h) => h.name === name); }
  private panOf(x: number, W: number) { return Math.max(-0.8, Math.min(0.8, (x / Math.max(1, W)) * 2 - 1)); }

  /**
   * Advance one frame. `day` is the playhead in days, `playing` whether it's moving forward on
   * its own. Fires events for every day crossed since the last call.
   */
  step(dt: number, view: View, u: Universe, day: number, playing: boolean, W: number, H: number, L: Layout | null) {
    this.time += dt;
    const k = `${view.metric}|${view.mode}|${view.from}|${view.to}|${view.series.map((s) => s.repo.name).join(",")}`;
    const fwd = day - this.lastDay;
    if (k !== this.key || Number.isNaN(this.lastDay) || fwd < 0 || fwd > 45 || !playing) {
      if (k !== this.key || fwd < 0 || fwd > 45) this.resync(view, u, day, k);
      else this.lastDay = day;
    } else if (Math.floor(day) > Math.floor(this.lastDay)) {
      for (let d = Math.floor(this.lastDay) + 1; d <= Math.floor(day); d++) this.onDay(d, view, u, W, H, L);
      this.lastDay = day;
    } else this.lastDay = day;

    if (playing && !this.finaleDone && day >= view.to - 0.001) { this.finaleDone = true; this.onFinale(view, u, W, H, L); }
    if (!playing && day < view.to - 1) this.finaleDone = false;

    // comet trails behind each moving head
    if (playing && !this.reduced && !this.lite) {
      for (const h of this.heads) {
        if (h.total || Math.random() > 0.7) continue;
        this.parts.push({ x: h.x - Math.random() * 4, y: h.y + (Math.random() - 0.5) * 3, vx: -20 - Math.random() * 30, vy: (Math.random() - 0.5) * 18,
          life: 0, max: 0.5 + Math.random() * 0.4, r: 1 + Math.random() * 1.6, color: h.color, kind: 0, rot: 0, vr: 0 });
      }
    }
    this.sim(dt, H);
  }

  private onDay(d: number, view: View, u: Universe, W: number, H: number, L: Layout | null) {
    const metric = this.metricOf(view);
    // births
    for (const sr of view.series) {
      const p = sr.repo;
      if (p.born !== d || d < view.from) continue;
      const h = this.head(p.name);
      const x = h?.x ?? (L ? L.left + 20 : 60), y = h?.y ?? (L ? L.top + L.h - 10 : H - 60);
      const color = p.color ?? "#9aa4b2";
      this.burst(x, y, color, 46, 260);
      this.rings.push({ x, y, t: 0, max: 1.1, r0: 6, r1: 120, color, w: 5 });
      this.rings.push({ x, y, t: -0.12, max: 1.0, r0: 4, r1: 70, color: "#ffffff", w: 2 });
      this.shake = Math.max(this.shake, 7);
      this.flash = Math.max(this.flash, 0.16); this.flashColor = color;
      this.say({ title: p.name, sub: `First commit · ${fmtDate(d)}`, color, icon: "✦" });
      this.sound?.birth(p.slot, this.panOf(x, W));
    }
    // commits
    let dayTotal = 0;
    for (const sr of view.series) {
      const p = sr.repo, c = p.commits[d - u.day0] || 0;
      if (!c) continue;
      dayTotal += c;
      const h = this.head(p.name);
      if (h) {
        this.burst(h.x, h.y, h.color, Math.min(28, 5 + c * 3), 90 + c * 12);
        if (c >= 3) this.floaters.push({ x: h.x + 8, y: h.y - 10, text: `+${c}`, color: h.color, t: 0, max: 1.1, size: Math.min(22, 12 + c) });
        if (c >= 5) this.rings.push({ x: h.x, y: h.y, t: 0, max: 0.6, r0: 4, r1: 26 + c * 2, color: h.color, w: 2 });
      }
      this.sound?.commit(p.slot, c, h ? this.panOf(h.x, W) : 0);
    }
    if (dayTotal) { this.combo += dayTotal; this.comboPop = 1; }
    // headline milestones
    const T = thresholds(metric, "total");
    const tot = this.totalAt(view, u, d);
    let hit = -1;
    while (this.milestoneNext >= 0 && this.milestoneNext < T.length && tot >= T[this.milestoneNext]) { hit = this.milestoneNext; this.milestoneNext++; }
    if (hit >= 0) {
      const v = T[hit];
      const mag = Math.log10(v);
      const level = mag >= (metric === "commits" ? 3 : metric === "loc" ? 5 : 8) ? 3 : mag >= (metric === "commits" ? 2 : metric === "loc" ? 4 : 7) ? 2 : 1;
      const label = metric === "size" ? fmtMetric("size", v, true).toUpperCase() : fmtCompact(v).toUpperCase();
      this.banner = { title: label, sub: UNIT[metric], color: "#ffd23f", t: 0, max: [0, 1.25, 1.8, 2.4][level], level };
      this.confetti(W, [0, 50, 130, 220][level]);
      this.shake = Math.max(this.shake, 5 + level * 4);
      this.flash = Math.max(this.flash, 0.12 + level * 0.06); this.flashColor = "#fff3c4";
      this.sound?.milestone(level);
    }
    // per-repo milestones
    const RT = thresholds(view.metric, "repo");
    if (view.mode === "cumulative") for (const sr of view.series) {
      let ni = this.repoNext.get(sr.repo.name) ?? 0;
      if (ni < 0) continue;
      const v = this.repoVal(sr.repo, view, u, d);
      let crossed = -1;
      while (ni < RT.length && v >= RT[ni]) { crossed = ni; ni++; }
      this.repoNext.set(sr.repo.name, ni);
      if (crossed >= 0 && d > sr.repo.born) {
        const h = this.head(sr.repo.name);
        if (h) {
          this.rings.push({ x: h.x, y: h.y, t: 0, max: 0.9, r0: 8, r1: 60, color: h.color, w: 3 });
          this.floaters.push({ x: h.x, y: h.y - 18, text: fmtMetric(view.metric, RT[crossed], true), color: h.color, t: 0, max: 1.6, size: 20 });
          this.burst(h.x, h.y, h.color, 30, 200);
        }
      }
    }
    // overtakes (cumulative only: weekly values jitter)
    if (view.mode === "cumulative") {
      const now = this.rank(view, u, d);
      const prevPos = new Map(this.ranks.map((n, i) => [n, i]));
      for (let i = 0; i < Math.min(5, now.length); i++) {
        const name = now[i], was = prevPos.get(name);
        if (was === undefined || was <= i) continue;
        const passed = this.ranks[i];
        if (!passed || passed === name) continue;
        const pk = `${name}>${passed}`;
        if ((this.pairCool.get(pk) ?? -1) > this.time) continue;
        this.pairCool.set(pk, this.time + 4);
        const sr = view.series.find((s) => s.repo.name === name)!;
        const other = view.series.find((s) => s.repo.name === passed);
        const color = sr.repo.color ?? "#9aa4b2";
        const leader = i === 0;
        this.say({ title: leader ? `${name} takes the lead` : `${name} overtakes ${passed}`, sub: leader ? "New #1" : `Now #${i + 1}`, color, color2: other?.repo.color ?? undefined, icon: leader ? "♛" : "▲" });
        const h = this.head(name);
        if (h) { this.rings.push({ x: h.x, y: h.y, t: 0, max: 0.8, r0: 6, r1: leader ? 90 : 50, color, w: leader ? 4 : 2.5 }); this.burst(h.x, h.y, color, leader ? 50 : 24, leader ? 280 : 160); }
        if (leader) { this.shake = Math.max(this.shake, 6); this.flash = Math.max(this.flash, 0.1); this.flashColor = color; }
        this.sound?.overtake(leader, h ? this.panOf(h.x, W) : 0);
        break; // one per day keeps it readable
      }
      this.ranks = now;
    }
    // records + streaks
    if (dayTotal > this.bestDay) {
      const prev = this.bestDay;
      this.bestDay = dayTotal;
      if (prev >= 3 && d - view.from > (view.to - view.from) * 0.08) {
        this.say({ title: `Record day · ${dayTotal} commits`, sub: fmtDate(d), color: "#ff5ea8", icon: "★" });
        this.sound?.fanfare(Math.min(8, 3 + Math.floor(dayTotal / 4)));
      }
    }
    this.streak = dayTotal > 0 ? this.streak + 1 : 0;
    if (STREAKS.includes(this.streak)) {
      this.say({ title: `${this.streak}-day streak`, sub: "Committed every day", color: "#ff8a3d", icon: "🔥" });
      this.sound?.fanfare(Math.min(8, 2 + STREAKS.indexOf(this.streak)));
    }
  }

  private onFinale(view: View, u: Universe, W: number, H: number, L: Layout | null) {
    const tot = this.totalAt(view, u, view.to);
    const metric = this.metricOf(view);
    const val = metric === "size" ? fmtMetric("size", tot) : fmtCompact(tot);
    this.banner = { title: val, sub: `${UNIT[metric]} · ${view.series.length} REPO${view.series.length === 1 ? "" : "S"} · ${fmtDate(view.to).toUpperCase()}`, color: "#ffffff", t: 0, max: 3.4, level: 4 };
    this.confetti(W, 260);
    for (const h of this.heads) { this.burst(h.x, h.y, h.color, 50, 320); this.rings.push({ x: h.x, y: h.y, t: 0, max: 1.3, r0: 6, r1: 140, color: h.color, w: 4 }); }
    if (L) this.rings.push({ x: L.left + L.w / 2, y: L.top + L.h / 2, t: 0, max: 1.6, r0: 10, r1: Math.max(W, H), color: "#ffffff", w: 8 });
    this.shake = 14; this.flash = 0.45; this.flashColor = "#ffffff";
    this.sound?.finale();
  }

  private say(c: Omit<Callout, "t" | "max">) {
    this.callouts.unshift({ ...c, t: 0, max: 2.6 });
    if (this.callouts.length > 3) this.callouts.length = 3;
  }
  private burst(x: number, y: number, color: string, n: number, speed: number) {
    if (this.reduced) return;
    if (this.lite) n = Math.ceil(n * 0.35);
    n = Math.min(n, (this.lite ? 300 : 900) - this.parts.length);
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2, s = speed * (0.25 + Math.random() * 0.75);
      this.parts.push({ x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s - speed * 0.25, life: 0, max: 0.55 + Math.random() * 0.7,
        r: 1.2 + Math.random() * 2.4, color: Math.random() < 0.18 ? "#ffffff" : color, kind: Math.random() < 0.35 ? 1 : 0, rot: 0, vr: 0 });
    }
  }
  private confetti(W: number, n: number) {
    if (this.reduced) return;
    if (this.lite) n = Math.ceil(n * 0.4);
    n = Math.min(n, (this.lite ? 400 : 1100) - this.parts.length);
    for (let i = 0; i < n; i++) {
      const fromLeft = i % 2 === 0;
      this.parts.push({ x: fromLeft ? -10 : W + 10, y: 40 + Math.random() * 120, vx: (fromLeft ? 1 : -1) * (180 + Math.random() * 520), vy: -260 - Math.random() * 360,
        life: 0, max: 2.2 + Math.random() * 1.4, r: 3 + Math.random() * 4, color: CONFETTI[i % CONFETTI.length], kind: 2, rot: Math.random() * 6, vr: (Math.random() - 0.5) * 18 });
    }
    this.rays = 1;
  }

  private sim(dt: number, H: number) {
    for (let i = this.parts.length - 1; i >= 0; i--) {
      const p = this.parts[i];
      p.life += dt;
      if (p.life >= p.max || p.y > H + 40) { this.parts[i] = this.parts[this.parts.length - 1]; this.parts.pop(); continue; }
      const drag = p.kind === 2 ? 1.6 : 2.6;
      p.vx *= Math.exp(-drag * dt); p.vy *= Math.exp(-drag * dt);
      p.vy += (p.kind === 2 ? 420 : 160) * dt;
      p.x += p.vx * dt; p.y += p.vy * dt; p.rot += p.vr * dt;
    }
    for (let i = this.rings.length - 1; i >= 0; i--) { const r = this.rings[i]; r.t += dt; if (r.t >= r.max) this.rings.splice(i, 1); }
    for (let i = this.floaters.length - 1; i >= 0; i--) { const f = this.floaters[i]; f.t += dt; f.y -= 34 * dt; if (f.t >= f.max) this.floaters.splice(i, 1); }
    for (let i = this.callouts.length - 1; i >= 0; i--) { const c = this.callouts[i]; c.t += dt; if (c.t >= c.max) this.callouts.splice(i, 1); }
    if (this.banner) { this.banner.t += dt; if (this.banner.t >= this.banner.max) this.banner = null; }
    this.shake *= Math.exp(-dt * 7);
    this.flash *= Math.exp(-dt * 5);
    this.combo *= Math.exp(-dt / 1.1);
    this.comboShown += (this.combo - this.comboShown) * Math.min(1, dt * 10);
    this.comboPop *= Math.exp(-dt * 8);
    this.rays *= Math.exp(-dt * 0.9);
  }

  /** screen shake: call before drawing the chart frame */
  pre(ctx: CanvasRenderingContext2D) {
    if (this.shake < 0.15 || this.reduced) return;
    const a = this.shake;
    ctx.translate((Math.random() - 0.5) * a, (Math.random() - 0.5) * a);
  }

  /** everything on top of the chart */
  draw(ctx: CanvasRenderingContext2D, W: number, H: number, L: Layout | null, dark: boolean, s = 1) {
    ctx.save();
    // shockwaves
    for (const r of this.rings) {
      if (r.t < 0) continue;
      const p = r.t / r.max, e = 1 - (1 - p) ** 3;
      ctx.globalAlpha = (1 - p) * 0.9;
      ctx.strokeStyle = r.color; ctx.lineWidth = r.w * (1 - p) * s + 0.5;
      ctx.beginPath(); ctx.arc(r.x, r.y, (r.r0 + (r.r1 - r.r0) * e) * s, 0, Math.PI * 2); ctx.stroke();
    }
    // particles (additive on dark for a glow)
    ctx.globalCompositeOperation = dark ? "lighter" : "source-over";
    for (const p of this.parts) {
      const a = 1 - p.life / p.max;
      if (p.kind === 2) {
        ctx.globalCompositeOperation = "source-over";
        ctx.globalAlpha = Math.min(1, a * 2);
        ctx.fillStyle = p.color;
        ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.rot);
        ctx.scale(1, Math.abs(Math.cos(p.rot * 1.7)) + 0.15);
        ctx.fillRect(-p.r, -p.r * 0.45, p.r * 2, p.r * 0.9);
        ctx.restore();
        ctx.globalCompositeOperation = dark ? "lighter" : "source-over";
        continue;
      }
      ctx.globalAlpha = a * (dark ? 0.95 : 0.8);
      ctx.fillStyle = p.color;
      if (p.kind === 1) { // streak spark
        const len = Math.min(14, Math.hypot(p.vx, p.vy) * 0.035);
        const ang = Math.atan2(p.vy, p.vx);
        ctx.strokeStyle = p.color; ctx.lineWidth = p.r * 0.8 * s; ctx.lineCap = "round";
        ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(p.x - Math.cos(ang) * len, p.y - Math.sin(ang) * len); ctx.stroke();
      } else { ctx.beginPath(); ctx.arc(p.x, p.y, p.r * s * (0.4 + a * 0.6), 0, Math.PI * 2); ctx.fill(); }
    }
    ctx.globalCompositeOperation = "source-over";
    ctx.globalAlpha = 1;
    // floating numbers
    ctx.textAlign = "center"; ctx.textBaseline = "middle";
    for (const f of this.floaters) {
      const p = f.t / f.max;
      const pop = p < 0.15 ? 0.6 + (p / 0.15) * 0.6 : 1.2 - Math.min(0.2, (p - 0.15) * 0.6);
      ctx.globalAlpha = p < 0.7 ? 1 : 1 - (p - 0.7) / 0.3;
      ctx.font = `800 ${f.size * pop * s}px ${DISPLAY}`;
      ctx.lineWidth = 4 * s; ctx.strokeStyle = dark ? "rgba(0,0,0,0.65)" : "rgba(255,255,255,0.85)";
      ctx.strokeText(f.text, f.x, f.y); ctx.fillStyle = f.color; ctx.fillText(f.text, f.x, f.y);
    }
    ctx.globalAlpha = 1;
    if (L) this.drawCallouts(ctx, L, dark, s);
    if (L) this.drawCombo(ctx, L, dark, s);
    if (L && this.banner) this.drawBanner(ctx, W, H, L, dark, s);
    // flash
    if (this.flash > 0.01 && !this.reduced) {
      ctx.globalAlpha = this.flash * (dark ? 0.55 : 0.35);
      ctx.fillStyle = this.flashColor;
      ctx.fillRect(-20, -20, W + 40, H + 40);
    }
    ctx.restore();
  }

  private drawCallouts(ctx: CanvasRenderingContext2D, L: Layout, dark: boolean, s: number) {
    let y = L.top + 10 * s;
    const x0 = L.left + 12 * s;
    const narrow = L.w < 460;
    for (const c of narrow ? this.callouts.slice(0, 1) : this.callouts) {
      const inT = Math.min(1, c.t / 0.28), outT = Math.max(0, (c.t - (c.max - 0.35)) / 0.35);
      const e = 1 - (1 - inT) ** 3;
      const slide = (1 - e) * -60 * s - outT * 30 * s;
      const a = e * (1 - outT);
      ctx.font = `700 ${13.5 * s}px ${UI}`;
      const tw = ctx.measureText(c.title).width;
      ctx.font = `500 ${11 * s}px ${UI}`;
      const sw = ctx.measureText(c.sub).width;
      const w = Math.max(tw, sw) + 54 * s, h = 42 * s;
      const x = x0 + slide;
      ctx.globalAlpha = a;
      // glassy pill with a coloured edge
      ctx.fillStyle = dark ? "rgba(14,16,24,0.82)" : "rgba(255,255,255,0.9)";
      rr(ctx, x, y, w, h, 12 * s); ctx.fill();
      const g = ctx.createLinearGradient(x, y, x + w, y);
      g.addColorStop(0, c.color); g.addColorStop(1, c.color2 ?? c.color);
      ctx.strokeStyle = g; ctx.lineWidth = 1.5 * s; rr(ctx, x, y, w, h, 12 * s); ctx.stroke();
      ctx.globalAlpha = a * 0.3;
      ctx.fillStyle = c.color;
      rr(ctx, x + 5 * s, y + 5 * s, 32 * s, 32 * s, 10 * s); ctx.fill();
      ctx.globalAlpha = a;
      rr(ctx, x + 8 * s, y + 8 * s, 26 * s, 26 * s, 8 * s); ctx.fill();
      ctx.fillStyle = "#fff"; ctx.textAlign = "center"; ctx.textBaseline = "middle";
      ctx.font = `700 ${14 * s}px ${UI}`;
      ctx.fillText(c.icon, x + 21 * s, y + 21.5 * s);
      ctx.textAlign = "left"; ctx.textBaseline = "alphabetic";
      ctx.fillStyle = dark ? "#fff" : "#0b0b0b";
      ctx.font = `700 ${13.5 * s}px ${UI}`;
      ctx.fillText(c.title, x + 42 * s, y + 19 * s);
      ctx.fillStyle = dark ? "rgba(255,255,255,0.6)" : "rgba(0,0,0,0.55)";
      ctx.font = `500 ${11 * s}px ${UI}`;
      ctx.fillText(c.sub, x + 42 * s, y + 34 * s);
      y += (h + 8 * s) * e;
    }
    ctx.globalAlpha = 1;
  }

  private drawCombo(ctx: CanvasRenderingContext2D, L: Layout, dark: boolean, s: number) {
    const n = Math.round(this.comboShown);
    if (n < 6 || this.reduced || L.w < 460) return;
    const a = Math.min(1, (this.comboShown - 5) / 4);
    const scale = 1 + this.comboPop * 0.35;
    const x = L.left + L.w - 16 * s, y = L.top + 22 * s;
    ctx.save();
    ctx.translate(x, y); ctx.scale(scale, scale);
    ctx.globalAlpha = a;
    ctx.textAlign = "right"; ctx.textBaseline = "middle";
    const hue = (200 + Math.min(n, 80) * 2.2) % 360;
    ctx.font = `800 ${30 * s}px ${DISPLAY}`;
    const g = ctx.createLinearGradient(-140 * s, 0, 0, 0);
    g.addColorStop(0, `hsl(${hue} 95% 62%)`); g.addColorStop(1, `hsl(${(hue + 60) % 360} 95% 66%)`);
    // cheap glow: a wide soft stroke under the fill
    ctx.lineJoin = "round";
    ctx.strokeStyle = `hsl(${hue} 95% 60% / ${dark ? 0.35 : 0.2})`; ctx.lineWidth = 9 * s;
    ctx.strokeText(`×${n}`, 0, 0);
    ctx.fillStyle = g;
    ctx.fillText(`×${n}`, 0, 0);
    ctx.font = `700 ${10 * s}px ${UI}`;
    ctx.fillStyle = dark ? "rgba(255,255,255,0.7)" : "rgba(0,0,0,0.55)";
    ctx.fillText("COMMIT COMBO", 0, 27 * s);
    ctx.restore();
  }

  private drawBanner(ctx: CanvasRenderingContext2D, W: number, H: number, L: Layout, dark: boolean, s: number) {
    const b = this.banner!;
    const p = b.t / b.max;
    const inT = Math.min(1, b.t / 0.42);
    const back = (t: number) => { const c1 = 1.9, c3 = c1 + 1; return 1 + c3 * (t - 1) ** 3 + c1 * (t - 1) ** 2; };
    const sc = back(inT);
    const outT = Math.max(0, (p - 0.78) / 0.22);
    const a = Math.min(1, inT * 2) * (1 - outT);
    const cx = L.left + L.w / 2, cy = L.top + L.h * 0.42;
    // rotating light rays behind the number
    if (!this.reduced && b.level >= 2) {
      ctx.save();
      ctx.globalAlpha = a * (dark ? 0.13 : 0.08) * Math.min(1, b.level / 3);
      ctx.translate(cx, cy); ctx.rotate(this.time * 0.4);
      const R = Math.max(W, H);
      const g = ctx.createLinearGradient(0, 0, R, 0);
      g.addColorStop(0, b.color); g.addColorStop(1, "rgba(255,255,255,0)");
      ctx.fillStyle = g;
      for (let i = 0; i < 14; i++) {
        ctx.rotate((Math.PI * 2) / 14);
        ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(R, -R * 0.09); ctx.lineTo(R, R * 0.09); ctx.closePath(); ctx.fill();
      }
      ctx.restore();
    }
    ctx.save();
    ctx.translate(cx, cy); ctx.scale(sc, sc);
    ctx.globalAlpha = a;
    ctx.textAlign = "center"; ctx.textBaseline = "middle";
    const k = [0, 0.5, 0.72, 0.9, 1][Math.min(4, b.level)];
    const size = Math.min(L.w * 0.17 * k, L.h * 0.36 * k, 130 * k * s);
    ctx.font = `800 ${size}px ${DISPLAY}`;
    const tw = ctx.measureText(b.title).width;
    const g = ctx.createLinearGradient(-tw / 2, -size / 2, tw / 2, size / 2);
    const shift = (this.time * 0.6) % 1;
    const stops = b.level >= 4 ? ["#4cc9f0", "#a78bfa", "#ff5ea8", "#ffd23f", "#3ee0a1"] : ["#ffd23f", "#ff8a3d", "#ff5ea8", "#ffd23f"];
    stops.forEach((c, i) => g.addColorStop(((i / (stops.length - 1)) + shift) % 1, c));
    ctx.lineJoin = "round";
    ctx.strokeStyle = b.level >= 4 ? "rgba(167,139,250,0.35)" : "rgba(255,138,61,0.35)";
    ctx.lineWidth = size * 0.16;
    ctx.strokeText(b.title, 0, 0);
    ctx.lineWidth = Math.max(3, size * 0.05);
    ctx.strokeStyle = dark ? "rgba(0,0,0,0.5)" : "rgba(255,255,255,0.9)";
    ctx.strokeText(b.title, 0, 0);
    ctx.fillStyle = g;
    ctx.fillText(b.title, 0, 0);
    ctx.font = `700 ${Math.max(11, size * 0.16)}px ${UI}`;
    ctx.fillStyle = dark ? "rgba(255,255,255,0.85)" : "rgba(11,11,11,0.75)";
    // letter-spaced subtitle
    const sub = b.sub.split("").join("\u200A");
    ctx.fillText(sub, 0, size * 0.66);
    ctx.restore();
  }
}

function rr(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}
