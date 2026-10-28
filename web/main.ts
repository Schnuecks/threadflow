import ForceGraph3D from "3d-force-graph";
import * as THREE from "three";
import SpriteText from "three-spritetext";
import { forceX, forceY, forceZ } from "d3-force-3d";
import type { Graph, GraphLink, GraphNode, Role, SourceStatus } from "../src/shared/graph.ts";
import { lang, t } from "./i18n.ts";

// ---------- Look ----------

const css = getComputedStyle(document.documentElement);
const color = (name: string) => css.getPropertyValue(name).trim();
const C = {
  border_router: color("--border-router"),
  matter: color("--matter"),
  thread: color("--thread"),
  good: color("--good"),
  fair: color("--fair"),
  poor: color("--poor"),
  child: color("--child"),
  bg: color("--bg"),
};

const SIZE: Record<Role, number> = { leader: 6, router: 5, reed: 3.6, end_device: 3.2, sleepy_end_device: 2.8, unknown: 3.2 };
// Height of each layer: border routers on top, the router backbone in the middle, end devices below
const LAYER: Record<Role, number> = { leader: 30, router: 30, reed: -40, end_device: -70, sleepy_end_device: -100, unknown: -55 };

type N = GraphNode & { x?: number; y?: number; z?: number; __obj?: THREE.Group };
type L = Omit<GraphLink, "source" | "target"> & { source: string | N; target: string | N };

const linkQuality = (l: GraphLink | L) => {
  const q = [l.lqIn, l.lqOut].filter((x): x is number => x != null && x > 0);
  return q.length ? Math.min(...q) : undefined;
};
const qualityColor = (q?: number) => (q == null ? C.child : q >= 3 ? C.good : q === 2 ? C.fair : C.poor);
const endId = (e: string | N) => (typeof e === "string" ? e : e.id);
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
const isRouter = (n: GraphNode) => n.role === "router" || n.role === "leader";

function nodeObject(n: N): THREE.Group {
  const group = new THREE.Group();
  const base = n.available ? C[n.kind] : C.poor;
  const size = SIZE[n.role] * (n.kind === "border_router" ? 1.35 : 1);
  const sphere = new THREE.Mesh(
    new THREE.SphereGeometry(size, 32, 16),
    new THREE.MeshStandardMaterial({
      color: base,
      emissive: base,
      emissiveIntensity: n.available ? 0.55 : 0.25,
      roughness: 0.35,
      metalness: 0.1,
      transparent: true,
      opacity: n.available ? 1 : 0.55,
    }),
  );
  group.add(sphere);
  // Glow
  const glow = new THREE.Mesh(
    new THREE.SphereGeometry(size * 1.9, 24, 12),
    new THREE.MeshBasicMaterial({ color: base, transparent: true, opacity: 0.08, depthWrite: false }),
  );
  group.add(glow);
  // The leader wears a ring
  if (n.role === "leader") {
    const ring = new THREE.Mesh(
      new THREE.TorusGeometry(size * 1.7, 0.35, 8, 48),
      new THREE.MeshBasicMaterial({ color: base, transparent: true, opacity: 0.8 }),
    );
    ring.rotation.x = Math.PI / 2;
    group.add(ring);
  }
  const label = new SpriteText(n.name, isRouter(n) || n.kind === "border_router" ? 3.6 : 2.8, "rgba(231,236,247,0.92)");
  label.fontFace = "Inter, system-ui, sans-serif";
  label.fontWeight = "500";
  label.position.y = -(size + 5);
  group.add(label);
  n.__obj = group;
  return group;
}

// ---------- Graph ----------

const el = document.getElementById("graph")!;
const fg = new ForceGraph3D(el, { controlType: "orbit" })
  .backgroundColor(C.bg)
  .showNavInfo(false)
  .nodeId("id")
  .nodeThreeObject((n: object) => nodeObject(n as N))
  .nodeLabel(() => "")
  .linkColor((l: object) => linkColor(l as L))
  .linkOpacity(0.75)
  .linkWidth((l: object) => ((l as L).type === "child" ? 0.35 : 0.9))
  .linkDirectionalParticles((l: object) => ((l as L).type === "child" ? 1 : 2))
  .linkDirectionalParticleWidth((l: object) => ((l as L).type === "child" ? 0.9 : 1.4))
  .linkDirectionalParticleSpeed((l: object) => 0.002 + 0.0015 * (linkQuality(l as L) ?? 1))
  .linkDirectionalParticleColor((l: object) => linkColor(l as L))
  .onNodeClick((n: object) => select((n as N).id, true))
  .onNodeHover((n: object | null) => hover(n as N | null))
  .onBackgroundClick(() => select(undefined));

fg.d3Force("layer", forceY((n: N) => (n.kind === "border_router" ? 85 : LAYER[n.role])).strength(0.12));
// Keep devices without links close to the rest instead of drifting off
fg.d3Force("gatherX", forceX(0).strength(0.05));
fg.d3Force("gatherZ", forceZ(0).strength(0.05));
// Frame the mesh once the first layout has settled
let framed = false;
fg.onEngineStop(() => {
  if (framed || !graph.nodes.length) return;
  framed = true;
  fg.zoomToFit(800, 60);
});
(fg.d3Force("charge") as any).strength(-140).distanceMax(220);
fg.cooldownTime(6000);
(fg.d3Force("link") as any).distance((l: L) => (l.type === "child" ? 28 : 55));

const scene = fg.scene();
scene.add(new THREE.AmbientLight(0xffffff, 0.6));
const sun = new THREE.DirectionalLight(0xffffff, 1.2);
sun.position.set(80, 160, 120);
scene.add(sun);
scene.fog = new THREE.FogExp2(C.bg, 0.0011);

addEventListener("resize", () => fg.width(innerWidth).height(innerHeight));

// ---------- State ----------

let graph: Graph = { networks: [], nodes: [], links: [], builtAt: 0 };
let status: SourceStatus | undefined;
const nodesById = new Map<string, N>();
let selected: string | undefined;
let hovered: string | undefined;
let focusSet = new Set<string>();

function linkColor(l: L) {
  const c = l.type === "child" ? C.child : qualityColor(linkQuality(l));
  const a = endId(l.source);
  const b = endId(l.target);
  const focus = hovered ?? selected;
  if (focus && a !== focus && b !== focus) return "rgba(120,130,160,0.12)";
  return c;
}

function refreshStyles() {
  const focus = hovered ?? selected;
  for (const n of nodesById.values()) {
    const dim = focus !== undefined && !focusSet.has(n.id);
    n.__obj?.traverse((o) => {
      const m = (o as THREE.Mesh).material as THREE.Material | undefined;
      if (!m) return;
      m.userData.baseOpacity ??= m.opacity;
      m.opacity = dim ? m.userData.baseOpacity * 0.18 : m.userData.baseOpacity;
      m.transparent = true;
    });
  }
  fg.linkColor(fg.linkColor());
  fg.linkDirectionalParticleColor(fg.linkDirectionalParticleColor());
}

function neighborsOf(id: string) {
  const set = new Set([id]);
  for (const l of graph.links) {
    if (l.source === id) set.add(l.target);
    if (l.target === id) set.add(l.source);
  }
  return set;
}

function hover(n: N | null) {
  hovered = n?.id;
  el.style.cursor = n ? "pointer" : "";
  focusSet = neighborsOf(hovered ?? selected ?? "");
  refreshStyles();
}

function select(id: string | undefined, fly = false) {
  selected = id;
  focusSet = id ? neighborsOf(id) : new Set();
  refreshStyles();
  renderPanel();
  const n = id && nodesById.get(id);
  if (n && fly && n.x != null) {
    const dist = 140;
    const r = 1 + dist / Math.hypot(n.x, n.y ?? 0, n.z ?? 0);
    fg.cameraPosition({ x: n.x * r, y: (n.y ?? 0) * r + 20, z: (n.z ?? 0) * r }, n as { x: number; y: number; z: number }, 900);
  }
}

/** Take a new graph from the server; existing nodes keep their position */
function update(next: Graph) {
  const oldKeys = new Set([...nodesById.keys(), ...graph.links.map((l) => `${l.source}|${l.target}`)]);
  graph = next;
  const ids = new Set(next.nodes.map((n) => n.id));
  for (const id of nodesById.keys()) if (!ids.has(id)) nodesById.delete(id);
  const looksChanged: N[] = [];
  for (const n of next.nodes) {
    const cur = nodesById.get(n.id);
    if (!cur) {
      nodesById.set(n.id, { ...n });
      continue;
    }
    const before = `${cur.name}|${cur.role}|${cur.kind}|${cur.available}`;
    // drop fields that disappeared, keep simulation state (x, y, z, vx, …)
    for (const k of Object.keys(cur) as (keyof N)[]) if (!(k in n) && !/^(x|y|z|vx|vy|vz|fx|fy|fz|index|__)/.test(k)) delete cur[k];
    Object.assign(cur, n);
    if (before !== `${cur.name}|${cur.role}|${cur.kind}|${cur.available}`) looksChanged.push(cur);
  }
  const newKeys = new Set([...nodesById.keys(), ...next.links.map((l) => `${l.source}|${l.target}`)]);
  const structural = oldKeys.size !== newKeys.size || [...newKeys].some((k) => !oldKeys.has(k));
  if (structural || looksChanged.length) {
    fg.graphData({ nodes: [...nodesById.values()], links: next.links.map((l) => ({ ...l })) });
  } else {
    // Same structure: only link values changed, keep the simulation at rest
    const current = fg.graphData().links as L[];
    const byKey = new Map(next.links.map((l) => [`${l.source}|${l.target}`, l]));
    for (const l of current) Object.assign(l, byKey.get(`${endId(l.source)}|${endId(l.target)}`));
  }
  if (selected && !nodesById.has(selected)) selected = undefined;
  focusSet = neighborsOf(hovered ?? selected ?? "");
  refreshStyles();
  renderSummary();
  renderPanel();
  renderEmpty();
}

// ---------- Overlays ----------

const fmtTime = (ms?: number) => (ms ? new Date(ms).toLocaleTimeString(lang, { hour: "2-digit", minute: "2-digit" }) : "–");

function renderStatus() {
  const s = status;
  const chip = (label: string, ok: boolean, title: string) =>
    `<span class="chip ${ok ? "ok" : ""}" title="${esc(title)}">${esc(label)}</span>`;
  document.getElementById("sources")!.innerHTML = s
    ? chip(t.matterServer, s.matterServer.connected, s.matterServer.connected ? `${s.matterServer.url} · ${s.matterServer.version ?? ""}` : (s.matterServer.error ?? t.notConnected)) +
      chip(t.borderRouter, s.borderRouter.connected, s.borderRouter.connected ? (s.borderRouter.url ?? "") : (s.borderRouter.error ?? t.notConnected))
    : "";
  renderEmpty();
}

function renderEmpty() {
  const box = document.getElementById("empty")!;
  const msg = !status?.matterServer.connected && !graph.nodes.length ? t.waiting : !graph.nodes.length ? t.noThread : "";
  box.hidden = !msg;
  box.textContent = msg;
}

function renderSummary() {
  const net = graph.networks[0];
  document.getElementById("network")!.innerHTML = net
    ? `<b>${esc(net.name)}</b> · ${t.updated} ${fmtTime(net.collectedAt)}${graph.networks.length > 1 ? ` · +${graph.networks.length - 1}` : ""}`
    : "";
  const routers = graph.nodes.filter(isRouter).length;
  const devices = graph.nodes.length - routers;
  const offline = graph.nodes.filter((n) => !n.available).length;
  const name = (id: string) => nodesById.get(id)?.name ?? id;
  const weak = graph.links
    .map((l) => ({ l, q: linkQuality(l) ?? 9, rssi: l.rssi ?? 0 }))
    .filter((x) => x.q <= 2 || x.rssi <= -85 || (x.l.frameErrorRate ?? 0) >= 0.1)
    .sort((a, b) => a.q - b.q || a.rssi - b.rssi)
    .slice(0, 6);
  document.getElementById("summary")!.innerHTML = `
    <div class="stats">
      <div class="stat"><b>${routers}</b><span>${t.routers}</span></div>
      <div class="stat"><b>${devices}</b><span>${t.endDevices}</span></div>
      <div class="stat ${offline ? "bad" : ""}"><b>${offline}</b><span>${t.offline}</span></div>
    </div>
    <h3>${t.weakLinks}</h3>
    ${
      weak.length
        ? `<ul class="rows">${weak
            .map(
              ({ l }) =>
                `<li data-id="${esc(l.target)}"><span class="name">${esc(name(l.source))} ↔ ${esc(name(l.target))}</span><span class="val q${linkQuality(l) ?? 1}">${l.rssi != null ? `${l.rssi} dBm` : `LQ ${linkQuality(l) ?? "?"}`}</span></li>`,
            )
            .join("")}</ul>`
        : `<div class="muted small">${t.noWeakLinks}</div>`
    }`;
}

function renderPanel() {
  const panel = document.getElementById("panel")!;
  const n = selected ? nodesById.get(selected) : undefined;
  panel.hidden = !n;
  if (!n) return;
  const links = graph.links
    .filter((l) => l.source === n.id || l.target === n.id)
    .map((l) => {
      const other = l.source === n.id ? l.target : l.source;
      // lqIn/lqOut are from the source's point of view
      const [qin, qout] = l.source === n.id ? [l.lqIn, l.lqOut] : [l.lqOut, l.lqIn];
      return { other, l, qin, qout };
    })
    .sort((a, b) => (linkQuality(b.l) ?? 0) - (linkQuality(a.l) ?? 0) || (b.l.rssi ?? -200) - (a.l.rssi ?? -200));
  const c = n.counters ?? {};
  const row = (k: string, v: unknown, cls = "") => (v == null || v === "" ? "" : `<dt>${k}</dt><dd class="${cls}">${esc(v)}</dd>`);
  panel.innerHTML = `
    <header>
      <div>
        <h2>${esc(n.name)}</h2>
        <div class="sub"><span class="dot" style="background:${n.available ? C[n.kind] : C.poor}"></span>${t.kinds[n.kind]} · ${t.roles[n.role]}</div>
      </div>
      <button class="close" title="${t.close}" aria-label="${t.close}">×</button>
    </header>
    <dl>
      ${row(t.status, n.available ? t.available : t.unavailable)}
      ${row(t.matterNode, n.matterNodeId)}
      ${row(t.vendor, n.vendor)}
      ${row(t.model, n.model)}
      ${row(t.extAddress, n.extAddress, "mono")}
      ${row(t.rloc16, n.rloc16 != null ? `0x${n.rloc16.toString(16).padStart(4, "0")}` : "", "mono")}
      ${row(t.hiddenChildren, n.hiddenChildren || "")}
    </dl>
    <h3>${t.links} (${links.length})</h3>
    <ul class="rows">${links
      .map(({ other, l, qin, qout }) => {
        const q = linkQuality(l);
        const parts = [
          qin != null || qout != null ? `${t.in} ${qin ?? "–"} / ${t.out} ${qout ?? "–"}` : "",
          l.rssi != null ? `${l.rssi} dBm` : "",
          l.frameErrorRate ? `${Math.round(l.frameErrorRate * 100)} % ${t.fer}` : "",
        ].filter(Boolean);
        return `<li class="link" data-id="${esc(other)}"><span class="name"><span class="dot" style="background:${l.type === "child" ? C.child : qualityColor(q)}"></span>${esc(nodesById.get(other)?.name ?? other)}</span><span class="val small">${esc(parts.join(" · "))}</span></li>`;
      })
      .join("")}</ul>
    ${
      Object.values(c).some((v) => v != null)
        ? `<h3 style="margin-top:18px">${t.counters}</h3><dl>
      ${row(t.rxErrors, c.rxErrors)}${row(t.txErrors, c.txErrors)}${row(t.parentChanges, c.parentChanges)}
      ${row(t.partitionChanges, c.partitionChanges)}${row(t.attachAttempts, c.attachAttempts)}</dl>`
        : ""
    }`;
  panel.querySelector(".close")!.addEventListener("click", () => select(undefined));
}

// Clicking a device in a list selects it
for (const id of ["panel", "summary"])
  document.getElementById(id)!.addEventListener("click", (e) => {
    const li = (e.target as HTMLElement).closest("li[data-id]") as HTMLElement | null;
    if (li) select(li.dataset.id, true);
  });

function renderLegend() {
  const item = (c: string, label: string, round = false) =>
    `<span><i style="background:${c};${round ? "width:9px;height:9px;border-radius:50%" : ""}"></i>${label}</span>`;
  document.getElementById("legend")!.innerHTML = [
    item(C.border_router, t.kinds.border_router, true),
    item(C.matter, t.kinds.matter, true),
    item(C.thread, t.kinds.thread, true),
    item(C.good, t.legendGood),
    item(C.fair, t.legendFair),
    item(C.poor, t.legendPoor),
    item(C.child, t.legendChild),
  ].join("");
}

// Search: jump to the first device whose name matches
const search = document.getElementById("search") as HTMLInputElement;
search.placeholder = t.search;
search.addEventListener("keydown", (e) => {
  if (e.key !== "Enter") return;
  const q = search.value.trim().toLowerCase();
  const hit = graph.nodes.find((n) => n.name.toLowerCase().includes(q) || n.extAddress?.toLowerCase() === q);
  if (hit) select(hit.id, true);
});
addEventListener("keydown", (e) => {
  if (e.key === "Escape") select(undefined);
  if (e.key === "/" && document.activeElement !== search) {
    e.preventDefault();
    search.focus();
  }
});

// ---------- Live data ----------

renderLegend();
renderEmpty();
const events = new EventSource("api/events");
events.addEventListener("graph", (e) => update(JSON.parse((e as MessageEvent).data)));
events.addEventListener("status", (e) => {
  status = JSON.parse((e as MessageEvent).data);
  renderStatus();
});
