// City — every repo is a building (in the spirit of Git City / CodeCharta).
// Height follows the selected metric (commits, lines or size), the footprint follows lines of
// code, the colour is the repo's main language, and windows light up while it's being worked on.
// Buildings rise from the ground as the playhead reaches each repo's first commit.
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";
import { langColor } from "../detail";
import { fmtDate, METRIC_LABEL, type Prepared } from "../data";
import { at, bytes, compact, declutter, esc, mainLang, metricAt, observeSize, recentCommits, type ViewCtx, type VisualView } from "./common";

const PLOT = 12;          // plot size incl. sidewalk
const MAX_H = 44;         // tallest building
const LIT_DAYS = 14;      // windows glow if there were commits this recently

interface Bldg {
  p: Prepared; group: THREE.Group; body: THREE.Mesh; mats: THREE.MeshStandardMaterial[];
  tex: THREE.CanvasTexture; x: number; z: number; h: number; fw: number; targetH: number; targetFw: number;
  glow: number; lang: string | null; lastPulseDay: number; label: HTMLDivElement;
}

function windowTexture(): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = 64; c.height = 128;
  const g = c.getContext("2d")!;
  g.fillStyle = "#000"; g.fillRect(0, 0, 64, 128);
  for (let y = 6; y < 128; y += 16) {
    for (let x = 6; x < 64; x += 14) {
      const on = Math.random() < 0.62;
      g.fillStyle = on ? `rgba(255, ${210 + Math.random() * 40 | 0}, ${140 + Math.random() * 60 | 0}, ${0.55 + Math.random() * 0.45})` : "#0a0a0a";
      g.fillRect(x, y, 8, 9);
    }
  }
  return c;
}

export default function city(ctx: ViewCtx): VisualView {
  const host = ctx.host;
  const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(Math.min(2, devicePixelRatio));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  host.appendChild(renderer.domElement);
  renderer.domElement.className = "view-canvas";

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(42, 1, 0.5, 4000);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.maxPolarAngle = Math.PI * 0.47;
  controls.minDistance = 20;
  controls.autoRotateSpeed = 0.55;

  const hemi = new THREE.HemisphereLight(0xffffff, 0x223344, 1);
  scene.add(hemi);
  const sun = new THREE.DirectionalLight(0xffffff, 1.6);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.bias = -0.0004;
  scene.add(sun, sun.target);

  const ground = new THREE.Mesh(new THREE.CircleGeometry(1, 96), new THREE.MeshStandardMaterial({ roughness: 1 }));
  ground.rotation.x = -Math.PI / 2;
  ground.receiveShadow = true;
  scene.add(ground);
  const plots = new THREE.Group();
  scene.add(plots);
  const city = new THREE.Group();
  scene.add(city);
  const fx = new THREE.Group();
  scene.add(fx);

  const composer = new EffectComposer(renderer);
  composer.addPass(new RenderPass(scene, camera));
  const bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), 0.85, 0.5, 0.72);
  composer.addPass(bloom);
  composer.addPass(new OutputPass());

  const labels = document.createElement("div");
  labels.className = "city-labels";
  host.appendChild(labels);
  const info = document.createElement("div");
  info.className = "view-card";
  info.hidden = true;
  host.appendChild(info);

  ctx.hud.innerHTML = `<div class="hud-date" id="cityDate"></div><div class="hud-sub" id="citySub"></div>`;
  const winCanvas = windowTexture();
  const bldgs = new Map<string, Bldg>();
  let selected: string | null = null, hovered: string | null = null;
  let day = ctx.day(), playing = false, raf = 0, disposed = false, extent = 60, firstFrame = true;
  const pulses: { mesh: THREE.Mesh; t: number }[] = [];

  function palette() {
    const dark = ctx.dark();
    scene.background = new THREE.Color(dark ? 0x07090d : 0xdfe7f0);
    scene.fog = new THREE.Fog(dark ? 0x07090d : 0xdfe7f0, extent * 2.2, extent * 6);
    (ground.material as THREE.MeshStandardMaterial).color.set(dark ? 0x11151c : 0xc9d2dc);
    hemi.color.set(dark ? 0x8aa0c8 : 0xffffff);
    hemi.groundColor.set(dark ? 0x0b0d12 : 0x8c96a3);
    hemi.intensity = dark ? 0.55 : 1.15;
    sun.color.set(dark ? 0x9fb4ff : 0xfff4e6);
    sun.intensity = dark ? 0.55 : 1.9;
    bloom.enabled = dark;
    bloom.strength = 0.9;
    for (const m of plots.children) ((m as THREE.Mesh).material as THREE.MeshStandardMaterial).color.set(dark ? 0x1b212b : 0xeef1f5);
    for (const b of bldgs.values()) styleBuilding(b);
  }

  function styleBuilding(b: Bldg) {
    const dark = ctx.dark();
    const col = new THREE.Color(langColor(b.lang, dark));
    if (!dark) col.lerp(new THREE.Color(0xffffff), 0.12);
    for (const [i, m] of b.mats.entries()) {
      m.color.copy(col);
      if (i === 2) m.color.offsetHSL(0, -0.05, dark ? 0.08 : 0.1); // roof
    }
  }

  // square spiral of plot coordinates around the centre: biggest repos downtown
  function spiral(n: number) {
    const pts: [number, number][] = [[0, 0]];
    let x = 0, z = 0, dx = 1, dz = 0, len = 1, step = 0, turns = 0;
    while (pts.length < n) {
      x += dx; z += dz; pts.push([x, z]); step++;
      if (step === len) { step = 0; [dx, dz] = [-dz, dx]; turns++; if (turns % 2 === 0) len++; }
    }
    return pts;
  }

  function rebuild() {
    const u = ctx.u(), vis = ctx.visible(), [, to] = ctx.range();
    const order = [...vis].sort((a, b) => at(u, b, b.loc, to) - at(u, a, a.loc, to) || a.born - b.born);
    const pts = spiral(order.length);
    const keep = new Set(order.map((p) => p.name));
    for (const [name, b] of bldgs) if (!keep.has(name)) { city.remove(b.group); b.label.remove(); b.tex.dispose(); bldgs.delete(name); }
    plots.clear();
    let maxR = 1;
    order.forEach((p, i) => {
      const [gx, gz] = pts[i];
      const x = gx * PLOT, z = gz * PLOT;
      maxR = Math.max(maxR, Math.hypot(x, z));
      const plot = new THREE.Mesh(new THREE.BoxGeometry(PLOT - 2.2, 0.25, PLOT - 2.2), new THREE.MeshStandardMaterial({ roughness: 0.95 }));
      plot.position.set(x, 0.12, z);
      plot.receiveShadow = true;
      plots.add(plot);
      let b = bldgs.get(p.name);
      if (!b) {
        const tex = new THREE.CanvasTexture(winCanvas);
        tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
        tex.colorSpace = THREE.SRGBColorSpace;
        const side = () => new THREE.MeshStandardMaterial({ roughness: 0.65, metalness: 0.15, emissive: 0xffd9a0, emissiveMap: tex, emissiveIntensity: 0 });
        const mats = [side(), side(), new THREE.MeshStandardMaterial({ roughness: 0.8 }), new THREE.MeshStandardMaterial(), side(), side()];
        const geo = new THREE.BoxGeometry(1, 1, 1);
        geo.translate(0, 0.5, 0);
        const body = new THREE.Mesh(geo, mats);
        body.castShadow = true; body.receiveShadow = true;
        body.userData.name = p.name;
        const group = new THREE.Group();
        group.add(body);
        city.add(group);
        const label = document.createElement("div");
        label.className = "city-label";
        label.textContent = p.name;
        labels.appendChild(label);
        b = { p, group, body, mats, tex, x, z, h: 0, fw: 0, targetH: 0, targetFw: 0, glow: 0, lang: null, lastPulseDay: -1, label };
        bldgs.set(p.name, b);
      }
      b.p = p; b.x = x; b.z = z;
      b.group.position.set(x, 0.25, z);
    });
    extent = maxR + PLOT;
    ground.scale.setScalar(extent * 3);
    sun.position.set(extent * 0.8, extent * 1.6, extent * 0.5);
    sun.shadow.camera.left = sun.shadow.camera.bottom = -extent * 1.2;
    sun.shadow.camera.right = sun.shadow.camera.top = extent * 1.2;
    sun.shadow.camera.far = extent * 5;
    sun.shadow.camera.updateProjectionMatrix();
    if (firstFrame) frame();
    palette();
    targets(true);
  }

  function frame() {
    const r = extent;
    camera.position.set(r * 0.95, r * 0.8 + 34, r * 1.05);
    controls.target.set(0, 6, 0);
    controls.maxDistance = r * 5;
    controls.update();
  }

  // target sizes for the playhead day; maxima from the end of the range so the city grows into its final shape
  function targets(snap = false) {
    const u = ctx.u(), m = ctx.metric(), [, to] = ctx.range();
    const list = [...bldgs.values()];
    const maxM = Math.max(1, ...list.map((b) => metricAt(u, b.p, m, to)));
    const maxL = Math.max(1, ...list.map((b) => at(u, b.p, b.p.loc, to)));
    for (const b of list) {
      const alive = b.p.born <= day;
      const v = metricAt(u, b.p, m, day), loc = at(u, b.p, b.p.loc, day);
      b.targetH = alive ? 1.2 + MAX_H * Math.sqrt(v / maxM) : 0;
      b.targetFw = alive ? 2.6 + (PLOT - 4.6 - 2.6) * Math.sqrt(loc / maxL) : 0;
      b.lang = mainLang(b.p, day);
      const lit = alive ? Math.min(1, recentCommits(u, b.p, day, LIT_DAYS) / 6) : 0;
      b.glow = lit;
      if (snap) { b.h = b.targetH; b.fw = b.targetFw; }
      styleBuilding(b);
      // commits today → a ring pulses off the roof
      const today = Math.floor(day);
      if (playing && alive && b.lastPulseDay !== today && b.p.commits[today - u.day0] > 0) {
        b.lastPulseDay = today;
        pulse(b);
      }
    }
  }

  function pulse(b: Bldg) {
    if (pulses.length > 40) return;
    const mat = new THREE.MeshBasicMaterial({ color: langColor(b.lang, true), transparent: true, opacity: 0.9, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, depthWrite: false });
    const ring = new THREE.Mesh(new THREE.RingGeometry(0.85, 1, 48), mat);
    ring.rotation.x = -Math.PI / 2;
    ring.position.set(b.x, b.h + 0.6, b.z);
    ring.scale.setScalar(b.fw * 0.6 + 0.5);
    fx.add(ring);
    pulses.push({ mesh: ring, t: 0 });
  }

  const ray = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  function pick(ev: PointerEvent): Bldg | null {
    const r = renderer.domElement.getBoundingClientRect();
    ndc.set(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(ndc, camera);
    const hit = ray.intersectObjects([...bldgs.values()].map((b) => b.body), false)[0];
    return hit ? bldgs.get(hit.object.userData.name) ?? null : null;
  }
  function tipHtml(b: Bldg) {
    const u = ctx.u(), d = Math.min(Math.floor(day), ctx.range()[1]);
    return `<b>${esc(b.p.name)}</b>
      <div class="tip-row"><span class="sw" style="background:${langColor(b.lang, ctx.dark())}"></span>${esc(b.lang ?? "—")}</div>
      <div class="tip-grid"><span>Commits</span><b>${compact(at(u, b.p, b.p.cumCommits, d))}</b>
      <span>Lines</span><b>${compact(at(u, b.p, b.p.loc, d))}</b><span>Size</span><b>${bytes(at(u, b.p, b.p.size, d))}</b>
      <span>Last 2 weeks</span><b>${recentCommits(u, b.p, d, LIT_DAYS)} commits</b></div>`;
  }
  const onMove = (ev: PointerEvent) => {
    const b = pick(ev);
    hovered = b?.p.name ?? null;
    renderer.domElement.style.cursor = b ? "pointer" : "";
    if (b) { const r = host.getBoundingClientRect(); ctx.tip.show(ev.clientX - r.left, ev.clientY - r.top, tipHtml(b)); }
    else ctx.tip.hide();
  };
  let downAt = 0;
  const onDown = () => { downAt = performance.now(); };
  const onUp = (ev: PointerEvent) => {
    if (performance.now() - downAt > 250) return; // a drag, not a click
    const b = pick(ev);
    select(b?.p.name ?? null);
  };
  renderer.domElement.addEventListener("pointermove", onMove);
  renderer.domElement.addEventListener("pointerleave", () => { hovered = null; ctx.tip.hide(); });
  renderer.domElement.addEventListener("pointerdown", onDown);
  renderer.domElement.addEventListener("pointerup", onUp);

  function select(name: string | null, fly = true) {
    selected = name;
    const b = name ? bldgs.get(name) : null;
    if (!b) { info.hidden = true; return; }
    const u = ctx.u(), d = Math.min(Math.floor(day), ctx.range()[1]);
    info.hidden = false;
    info.innerHTML = `
      <div class="vc-head"><span class="sw" style="background:${langColor(b.lang, ctx.dark())}"></span><b>${esc(b.p.name)}</b>
        <button class="vc-x" aria-label="Close">×</button></div>
      ${b.p.raw.description ? `<p class="vc-desc">${esc(b.p.raw.description)}</p>` : ""}
      <div class="tip-grid"><span>First commit</span><b>${fmtDate(b.p.born)}</b>
        <span>Commits</span><b>${compact(at(u, b.p, b.p.cumCommits, d))}</b>
        <span>Lines</span><b>${compact(at(u, b.p, b.p.loc, d))}</b><span>Size</span><b>${bytes(at(u, b.p, b.p.size, d))}</b></div>
      <div class="vc-actions">
        <button class="btn small" data-go="codemap">Code map</button>
        <button class="btn small" data-go="graph">Graph</button>
        <a class="btn small ghost" href="${ctx.githubUrl(b.p.name)}" target="_blank" rel="noopener">GitHub ↗</a>
      </div>`;
    info.querySelector(".vc-x")!.addEventListener("click", () => select(null));
    info.querySelectorAll<HTMLElement>("[data-go]").forEach((el) =>
      el.addEventListener("click", () => ctx.open(el.dataset.go as "codemap" | "graph", b.p.name)));
    if (fly) { flyTo.set(b.x, Math.max(6, b.targetH * 0.5), b.z); flying = 1.2; }
  }
  const flyTo = new THREE.Vector3();
  let flying = 0;

  const tmp = new THREE.Vector3();
  function placeLabels() {
    const r = host.getBoundingClientRect();
    // priority: hovered, selected, then tallest
    const list = [...bldgs.values()].filter((b) => b.h > 0.5)
      .sort((a, b) => Number(b.p.name === hovered) - Number(a.p.name === hovered) || Number(b.p.name === selected) - Number(a.p.name === selected) || b.h - a.h);
    const cap = r.width < 640 ? 6 : 14;
    const items: { el: HTMLElement; x: number; y: number }[] = [];
    for (const b of bldgs.values()) b.label.hidden = true;
    for (const b of list.slice(0, cap)) {
      tmp.set(b.x, b.h + 1.2, b.z).project(camera);
      if (tmp.z >= 1 || Math.abs(tmp.x) > 1.05 || Math.abs(tmp.y) > 1.05) continue;
      b.label.hidden = false;
      b.label.classList.toggle("on", b.p.name === hovered || b.p.name === selected);
      items.push({ el: b.label, x: (tmp.x + 1) / 2 * r.width, y: (1 - tmp.y) / 2 * r.height - 4 });
    }
    declutter(items);
  }

  function hud() {
    const [, to] = ctx.range();
    const d = Math.min(Math.floor(day), to);
    const u = ctx.u();
    const alive = [...bldgs.values()].filter((b) => b.p.born <= d);
    const lit = alive.filter((b) => recentCommits(u, b.p, d, LIT_DAYS) > 0).length;
    (ctx.hud.querySelector("#cityDate") as HTMLElement).textContent = fmtDate(d);
    (ctx.hud.querySelector("#citySub") as HTMLElement).textContent =
      `${alive.length} building${alive.length === 1 ? "" : "s"} · ${lit} lit up`;
  }

  function legend() {
    const u = ctx.u(), d = Math.min(Math.floor(day), ctx.range()[1]);
    const langs = new Map<string, number>();
    for (const b of bldgs.values()) if (b.p.born <= d && b.lang) langs.set(b.lang, (langs.get(b.lang) ?? 0) + at(u, b.p, b.p.loc, d));
    const top = [...langs].sort((a, b) => b[1] - a[1]).slice(0, 8);
    ctx.legend.innerHTML = `<div class="lg-title">Height = ${METRIC_LABEL[ctx.metric()].toLowerCase()} · width = lines · lit = commits in last 2 weeks</div>
      <div class="lg-items">${top.map(([l]) => `<span><i style="background:${langColor(l, ctx.dark())}"></i>${esc(l)}</span>`).join("")}</div>`;
  }

  let lastHud = 0, lastT = 0;
  function loop(t: number) {
    if (disposed) return;
    raf = requestAnimationFrame(loop);
    const dt = lastT ? Math.min(0.1, (t - lastT) / 1000) : 0.016;
    lastT = t;
    const k = 1 - Math.exp(-dt * 6);
    for (const b of bldgs.values()) {
      b.h += (b.targetH - b.h) * k;
      b.fw += (b.targetFw - b.fw) * k;
      const vis = b.h > 0.05;
      b.group.visible = vis;
      if (vis) {
        b.body.scale.set(b.fw, b.h, b.fw);
        b.tex.repeat.set(Math.max(1, Math.round(b.fw / 3.2)), Math.max(1, Math.round(b.h / 5)));
        const night = ctx.dark() ? 1 : 0.25;
        const boost = b.p.name === hovered || b.p.name === selected ? 0.5 : 0;
        for (const [i, m] of b.mats.entries()) if (i !== 2 && i !== 3) m.emissiveIntensity = (0.04 + b.glow * 0.75 + boost) * night;
      }
    }
    for (let i = pulses.length - 1; i >= 0; i--) {
      const pz = pulses[i];
      pz.t += dt;
      pz.mesh.scale.multiplyScalar(1 + dt * 1.6);
      pz.mesh.position.y += dt * 3;
      (pz.mesh.material as THREE.MeshBasicMaterial).opacity = Math.max(0, 0.9 - pz.t * 0.9);
      if (pz.t > 1) { fx.remove(pz.mesh); pz.mesh.geometry.dispose(); (pz.mesh.material as THREE.Material).dispose(); pulses.splice(i, 1); }
    }
    if (flying > 0) {
      controls.target.lerp(flyTo, 1 - Math.exp(-dt * 4));
      flying -= dt;
    }
    controls.autoRotate = playing && !selected;
    controls.update();
    if (ctx.dark()) composer.render(); else renderer.render(scene, camera);
    placeLabels();
    if (t - lastHud > 120) { hud(); lastHud = t; }
  }

  function resize() {
    const w = host.clientWidth, h = host.clientHeight;
    if (!w || !h) return;
    renderer.setSize(w, h, false);
    composer.setSize(w, h);
    bloom.resolution.set(w, h);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }
  const unobserve = observeSize(host, resize);
  resize();
  rebuild();
  firstFrame = false;
  legend();
  raf = requestAnimationFrame(loop);

  return {
    timeAware: true,
    setDay(d, isPlaying) {
      const changed = Math.floor(d) !== Math.floor(day);
      day = d; playing = isPlaying;
      if (changed) { targets(); legend(); if (selected) select(selected, false); }
    },
    update() { rebuild(); legend(); },
    resize,
    destroy() {
      disposed = true; cancelAnimationFrame(raf); unobserve();
      controls.dispose(); composer.dispose(); renderer.dispose();
      scene.traverse((o) => {
        const m = o as THREE.Mesh;
        m.geometry?.dispose();
        const mat = m.material as THREE.Material | THREE.Material[] | undefined;
        if (Array.isArray(mat)) mat.forEach((x) => x.dispose()); else mat?.dispose();
      });
      for (const b of bldgs.values()) b.tex.dispose();
      renderer.domElement.remove(); labels.remove(); info.remove();
    },
    canvas: () => renderer.domElement,
  };
}
