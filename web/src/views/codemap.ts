// Code map — CodeCharta-style 3D treemap. Folders are stacked plates, files are blocks:
// footprint = lines of code, height = how often the file was changed (or its lines),
// colour = language, age or hotspot. Files appear as the playhead reaches the day they were added.
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { buildTree, langColor, type DirNode, type FileNode, type RawDetail } from "../detail";
import { fmtDate, toDay } from "../data";
import { compact, declutter, esc, observeSize, squarify, type Rect, type ViewCtx, type VisualView } from "./common";

/** the folder node at `path` inside a tree ("" = root) */
export function subtree(root: DirNode, path: string): DirNode | null {
  let d: DirNode | undefined = root;
  for (const seg of path ? path.split("/") : []) { d = d?.dirs.get(seg); if (!d) return null; }
  return d ?? null;
}

const SIZE = 200, PLATE = 0.7, MAX_H = 34;
type HeightBy = "commits" | "loc";
type ColorBy = "lang" | "age" | "hot";
interface Placed { f: FileNode; repo: string; rect: Rect; base: number }
interface Plate { path: string; repo: string; rect: Rect; y: number; depth: number; loc: number; name: string }

export default function codemap(ctx: ViewCtx): VisualView {
  const host = ctx.host;
  const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(Math.min(2, devicePixelRatio));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.domElement.className = "view-canvas";
  host.appendChild(renderer.domElement);
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(40, 1, 1, 5000);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true; controls.maxPolarAngle = Math.PI * 0.48;
  const hemi = new THREE.HemisphereLight(0xffffff, 0x445566, 1.1);
  const sun = new THREE.DirectionalLight(0xffffff, 1.5);
  sun.position.set(-120, 260, 160); sun.castShadow = true; sun.shadow.mapSize.set(2048, 2048);
  Object.assign(sun.shadow.camera, { left: -160, right: 160, top: 160, bottom: -160, far: 800 });
  scene.add(hemi, sun);
  const labels = document.createElement("div");
  labels.className = "city-labels";
  host.appendChild(labels);
  const empty = document.createElement("div");
  empty.className = "view-empty"; empty.hidden = true;
  host.appendChild(empty);

  let heightBy: HeightBy = "commits", colorBy: ColorBy = "lang";
  ctx.hud.innerHTML = `
    <div class="hud-row">
      <div class="mini-seg" id="cmH" aria-label="Height"><button data-v="commits">Height: changes</button><button data-v="loc">Height: lines</button></div>
    </div>
    <div class="hud-row">
      <div class="mini-seg" id="cmC" aria-label="Colour"><button data-v="lang">Language</button><button data-v="age">Age</button><button data-v="hot">Hotspots</button></div>
    </div>
    <div class="hud-sub" id="cmSub"></div>`;

  let files: Placed[] = [], plates: Plate[] = [];
  let fileMesh: THREE.InstancedMesh | null = null, plateMesh: THREE.InstancedMesh | null = null;
  let day = ctx.day(), disposed = false, raf = 0, token = 0;
  let maxC = 1, maxL = 1, minBorn = 0, maxBorn = 1;
  let available: string[] = [];
  const grow = new Float32Array(0);
  let growA = grow;
  const dummy = new THREE.Object3D();

  function setSeg(id: string, v: string) {
    for (const b of ctx.hud.querySelectorAll<HTMLElement>(`#${id} button`)) b.setAttribute("aria-pressed", String(b.dataset.v === v));
  }
  ctx.hud.querySelector("#cmH")!.addEventListener("click", (e) => {
    const v = (e.target as HTMLElement).closest<HTMLElement>("button")?.dataset.v as HeightBy | undefined;
    if (v) { heightBy = v; setSeg("cmH", v); layoutInstances(); }
  });
  ctx.hud.querySelector("#cmC")!.addEventListener("click", (e) => {
    const v = (e.target as HTMLElement).closest<HTMLElement>("button")?.dataset.v as ColorBy | undefined;
    if (v) { colorBy = v; setSeg("cmC", v); colorInstances(); legend(); }
  });
  setSeg("cmH", heightBy); setSeg("cmC", colorBy);

  async function build() {
    const my = ++token;
    const sc = ctx.scope();
    const all = ctx.u().repos;
    const pool = sc.repo ? all.filter((p) => p.name === sc.repo) : ctx.visible();
    const det = await ctx.details(pool.map((p) => p.name));
    if (my !== token || disposed) return;
    available = pool.filter((p) => det.get(p.name)).map((p) => p.name);
    const missing = pool.length - available.length;
    if (!available.length) {
      clear();
      empty.hidden = false;
      empty.innerHTML = sc.repo
        ? `<b>No file map for ${esc(sc.repo)} yet</b><p>It's collected the next time the repo's Repo Timelapse workflow runs.</p>`
        : `<b>No file maps yet</b><p>They're collected the next time each repo's workflow runs.${pool.length ? "" : " Switch some repos on in the Repos picker."}</p>`;
      ctx.legend.innerHTML = "";
      return;
    }
    empty.hidden = true;
    const trees = available.map((n) => {
      const p = all.find((r) => r.name === n)!;
      return { name: n, ...buildTree(det.get(n)!, toDay(p.raw.first_day)) };
    });
    files = []; plates = [];
    const rootRect: Rect = { x: -SIZE / 2, y: -SIZE / 2, w: SIZE, h: SIZE };
    if (sc.repo) {
      const sub = subtree(trees[0].root, sc.path);
      if (!sub) { ctx.setScope(sc.repo, ""); return; }
      placeDir(sub, trees[0].name, rootRect, 0, 0);
    } else {
      for (const { rect, v } of squarify(trees.map((t) => ({ w: t.root.loc, v: t })), rootRect)) {
        plates.push({ path: "", repo: v.name, rect: inset(rect, 0.8), y: 0, depth: 0, loc: v.root.loc, name: v.name });
        placeDir(v.root, v.name, inset(rect, 2.2), 1, PLATE);
      }
    }
    const fl = files.map((p) => p.f);
    maxC = Math.max(1, ...fl.map((f) => f.commits));
    maxL = Math.max(1, ...fl.map((f) => f.loc));
    minBorn = Math.min(...fl.map((f) => f.born)); maxBorn = Math.max(minBorn + 1, ...fl.map((f) => f.born));
    makeMeshes();
    frameCamera();
    (ctx.hud.querySelector("#cmSub") as HTMLElement).textContent =
      `${compact(fl.length)} files · ${compact(fl.reduce((s, f) => s + f.loc, 0))} lines${missing ? ` · ${missing} repo${missing === 1 ? "" : "s"} without a file map yet` : ""}`;
    legend();
  }

  function inset(r: Rect, p: number): Rect {
    const q = Math.min(p, r.w / 4, r.h / 4);
    return { x: r.x + q, y: r.y + q, w: r.w - 2 * q, h: r.h - 2 * q };
  }
  function placeDir(d: DirNode, repo: string, r: Rect, depth: number, base: number) {
    const items: { w: number; v: { dir?: DirNode; file?: FileNode } }[] = [
      ...[...d.dirs.values()].map((x) => ({ w: x.loc, v: { dir: x } })),
      ...d.files.map((f) => ({ w: Math.max(1, f.loc), v: { file: f } })),
    ];
    for (const { rect, v } of squarify(items, r)) {
      if (v.file) files.push({ f: v.file, repo, rect: inset(rect, Math.min(0.35, rect.w * 0.12, rect.h * 0.12)), base });
      else if (v.dir) {
        const pr = inset(rect, Math.min(0.9, rect.w * 0.06, rect.h * 0.06));
        plates.push({ path: v.dir.path, repo, rect: pr, y: base, depth, loc: v.dir.loc, name: v.dir.name });
        placeDir(v.dir, repo, inset(pr, Math.min(1.1, pr.w * 0.07, pr.h * 0.07)), depth + 1, base + PLATE);
      }
    }
  }

  function clear() {
    for (const m of [fileMesh, plateMesh]) if (m) { scene.remove(m); m.geometry.dispose(); (m.material as THREE.Material).dispose(); }
    fileMesh = plateMesh = null; labels.innerHTML = "";
  }
  function makeMeshes() {
    clear();
    const box = new THREE.BoxGeometry(1, 1, 1); box.translate(0, 0.5, 0);
    plateMesh = new THREE.InstancedMesh(box.clone(), new THREE.MeshStandardMaterial({ roughness: 0.9 }), Math.max(1, plates.length));
    plateMesh.receiveShadow = true;
    const dark = ctx.dark();
    const c = new THREE.Color();
    plates.forEach((p, i) => {
      dummy.position.set(p.rect.x + p.rect.w / 2, p.y, p.rect.y + p.rect.h / 2);
      dummy.scale.set(p.rect.w, PLATE, p.rect.h); dummy.updateMatrix();
      plateMesh!.setMatrixAt(i, dummy.matrix);
      const l = dark ? 0.12 + Math.min(5, p.depth) * 0.045 : 0.86 - Math.min(5, p.depth) * 0.06;
      plateMesh!.setColorAt(i, c.setHSL(0.6, dark ? 0.12 : 0.08, l));
    });
    plateMesh.count = plates.length;
    scene.add(plateMesh);
    fileMesh = new THREE.InstancedMesh(box, new THREE.MeshStandardMaterial({ roughness: 0.55, metalness: 0.05 }), Math.max(1, files.length));
    fileMesh.castShadow = true; fileMesh.receiveShadow = true;
    growA = new Float32Array(files.length);
    scene.add(fileMesh);
    colorInstances();
    layoutInstances(true);
    // labels for the largest folders (or repos)
    labels.innerHTML = "";
    const top = [...plates].filter((p) => p.depth <= 1).sort((a, b) => b.loc - a.loc).slice(0, 14);
    for (const p of top) {
      const el = document.createElement("div");
      el.className = "city-label small";
      el.textContent = p.depth === 0 ? p.name : `${p.name}/`;
      (el as HTMLDivElement & { _p?: Plate })._p = p;
      labels.appendChild(el);
    }
  }
  function colorInstances() {
    if (!fileMesh) return;
    const dark = ctx.dark();
    const c = new THREE.Color();
    files.forEach((p, i) => {
      if (colorBy === "lang") c.set(langColor(p.f.lang, dark));
      else if (colorBy === "age") c.setHSL(0.62 - 0.55 * ((p.f.born - minBorn) / (maxBorn - minBorn)), 0.65, dark ? 0.55 : 0.5);
      else { const t = Math.sqrt(p.f.commits / maxC); c.setHSL(0.33 - 0.33 * t, 0.7, dark ? 0.5 : 0.47); }
      fileMesh!.setColorAt(i, c);
    });
    fileMesh.instanceColor!.needsUpdate = true;
  }
  function height(f: FileNode) {
    return 0.4 + MAX_H * Math.sqrt((heightBy === "commits" ? f.commits / maxC : f.loc / maxL));
  }
  function layoutInstances(snap = false) {
    if (!fileMesh) return;
    files.forEach((p, i) => {
      const alive = p.f.born <= day ? 1 : 0;
      if (snap) growA[i] = alive;
      const s = growA[i];
      dummy.position.set(p.rect.x + p.rect.w / 2, p.base + PLATE, p.rect.y + p.rect.h / 2);
      dummy.scale.set(Math.max(0.05, p.rect.w * (s > 0 ? 1 : 0.001)), Math.max(0.001, height(p.f) * s), Math.max(0.05, p.rect.h * (s > 0 ? 1 : 0.001)));
      dummy.updateMatrix();
      fileMesh!.setMatrixAt(i, dummy.matrix);
    });
    fileMesh.instanceMatrix.needsUpdate = true;
    fileMesh.computeBoundingSphere();
  }
  function frameCamera() {
    camera.position.set(-SIZE * 0.55, SIZE * 0.78, SIZE * 0.95);
    controls.target.set(0, 4, 0);
    controls.maxDistance = SIZE * 3;
    controls.update();
  }

  function legend() {
    const dark = ctx.dark();
    if (colorBy === "lang") {
      const m = new Map<string, number>();
      for (const p of files) m.set(p.f.lang, (m.get(p.f.lang) ?? 0) + p.f.loc);
      const top = [...m].sort((a, b) => b[1] - a[1]).slice(0, 8);
      ctx.legend.innerHTML = `<div class="lg-title">Footprint = lines · height = ${heightBy === "commits" ? "times changed" : "lines"} · click a ${ctx.scope().repo ? "folder" : "repo or folder"} to zoom in</div>
        <div class="lg-items">${top.map(([l]) => `<span><i style="background:${langColor(l, dark)}"></i>${esc(l)}</span>`).join("")}</div>`;
    } else if (colorBy === "age") {
      ctx.legend.innerHTML = `<div class="lg-title">Colour = when the file was added</div>
        <div class="lg-ramp age"></div><div class="lg-ends"><span>${fmtDate(minBorn)}</span><span>${fmtDate(maxBorn)}</span></div>`;
    } else {
      ctx.legend.innerHTML = `<div class="lg-title">Colour = how often the file changes (hotspots in red)</div>
        <div class="lg-ramp hot"></div><div class="lg-ends"><span>rarely</span><span>${maxC} changes</span></div>`;
    }
  }

  // hover
  const ray = new THREE.Raycaster(), ndc = new THREE.Vector2();
  renderer.domElement.addEventListener("pointermove", (ev) => {
    const r = renderer.domElement.getBoundingClientRect();
    ndc.set(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(ndc, camera);
    const hits = ray.intersectObjects([fileMesh, plateMesh].filter(Boolean) as THREE.Object3D[], false);
    const h = hits[0];
    const pos = { x: ev.clientX - r.left, y: ev.clientY - r.top };
    if (!h || h.instanceId == null) { ctx.tip.hide(); return; }
    if (h.object === fileMesh) {
      const p = files[h.instanceId];
      if (p.f.born > day) { ctx.tip.hide(); return; }
      ctx.tip.show(pos.x, pos.y, `<b>${esc(p.f.name)}</b><div class="tip-row muted">${esc(p.repo)}/${esc(p.f.path)}</div>
        <div class="tip-row"><span class="sw" style="background:${langColor(p.f.lang, ctx.dark())}"></span>${esc(p.f.lang)}</div>
        <div class="tip-grid"><span>Lines</span><b>${compact(p.f.loc)}</b><span>Changed</span><b>${p.f.commits}×</b><span>Added</span><b>${fmtDate(p.f.born)}</b></div>`);
    } else {
      const p = plates[h.instanceId];
      ctx.tip.show(pos.x, pos.y, `<b>${esc(p.path ? p.path + "/" : p.repo)}</b><div class="tip-row muted">${esc(p.repo)}</div><div class="tip-grid"><span>Lines</span><b>${compact(p.loc)}</b></div>`);
    }
  });
  renderer.domElement.addEventListener("pointerleave", () => ctx.tip.hide());
  // click a district or folder to step into it (a drag orbits instead)
  let down = { x: 0, y: 0, t: 0 };
  renderer.domElement.addEventListener("pointerdown", (e) => { down = { x: e.clientX, y: e.clientY, t: performance.now() }; });
  renderer.domElement.addEventListener("pointerup", (ev) => {
    if (Math.hypot(ev.clientX - down.x, ev.clientY - down.y) > 5 || performance.now() - down.t > 400) return;
    const r = renderer.domElement.getBoundingClientRect();
    ndc.set(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(ndc, camera);
    const h = ray.intersectObjects([fileMesh, plateMesh].filter(Boolean) as THREE.Object3D[], false)[0];
    if (!h || h.instanceId == null) return;
    const target = h.object === plateMesh ? plates[h.instanceId]
      : (() => { const f = files[h.instanceId]; const dir = f.f.path.includes("/") ? f.f.path.slice(0, f.f.path.lastIndexOf("/")) : ""; return { repo: f.repo, path: dir }; })();
    const sc = ctx.scope();
    if (target.repo === sc.repo && target.path === sc.path) return;
    ctx.tip.hide();
    ctx.setScope(target.repo, target.path);
  });

  const v3 = new THREE.Vector3();
  let lastT = 0;
  function loop(t: number) {
    if (disposed) return;
    raf = requestAnimationFrame(loop);
    const dt = lastT ? Math.min(0.1, (t - lastT) / 1000) : 0.016; lastT = t;
    // grow newly added files
    let moving = false;
    for (let i = 0; i < files.length; i++) {
      const target = files[i].f.born <= day ? 1 : 0;
      if (growA[i] !== target) {
        growA[i] += (target - growA[i]) * (1 - Math.exp(-dt * 8));
        if (Math.abs(target - growA[i]) < 0.01) growA[i] = target;
        moving = true;
      }
    }
    if (moving) layoutInstances();
    controls.update();
    renderer.render(scene, camera);
    const r = host.getBoundingClientRect();
    const items: { el: HTMLElement; x: number; y: number }[] = [];
    for (const el of labels.children as HTMLCollectionOf<HTMLDivElement & { _p?: Plate }>) {
      const p = el._p!;
      v3.set(p.rect.x + p.rect.w / 2, p.y + PLATE + 0.5, p.rect.y + 0.5).project(camera);
      const vis = v3.z < 1 && Math.abs(v3.x) < 1 && Math.abs(v3.y) < 1;
      el.hidden = !vis;
      if (vis) items.push({ el, x: (v3.x + 1) / 2 * r.width, y: (1 - v3.y) / 2 * r.height });
    }
    declutter(items);
  }
  function theme() {
    const dark = ctx.dark();
    scene.background = new THREE.Color(dark ? 0x0a0c10 : 0xeef1f5);
    hemi.intensity = dark ? 0.8 : 1.15;
    sun.intensity = dark ? 1.1 : 1.6;
  }
  function resize() {
    const w = host.clientWidth, h = host.clientHeight;
    if (!w || !h) return;
    renderer.setSize(w, h, false); camera.aspect = w / h; camera.updateProjectionMatrix();
  }
  const unobserve = observeSize(host, resize);
  resize(); theme(); build();
  raf = requestAnimationFrame(loop);

  return {
    timeAware: true,
    setDay(d) { day = d; },
    update() { theme(); build(); },
    resize,
    destroy() {
      disposed = true; cancelAnimationFrame(raf); unobserve(); clear(); controls.dispose(); renderer.dispose();
      renderer.domElement.remove(); labels.remove(); empty.remove();
    },
    canvas: () => renderer.domElement,
  };
}
