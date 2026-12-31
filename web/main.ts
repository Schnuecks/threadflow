import ForceGraph3D from "3d-force-graph";
import * as THREE from "three";
import { forceX, forceY, forceZ } from "d3-force-3d";
import { renderSVG } from "uqr";
import { adviceFor } from "./doctor-texts.ts";
import { criticalRouters, simulateOutage, type Outage } from "../src/shared/whatif.ts";
import { lineChart, sparkline, spectrumChart } from "./charts.ts";
import type { SpectrumInfo } from "../src/shared/graph.ts";
import type { ActionRecord, CommissionAttempt, CommissionCheck, CommissioningWindow, Comparison, DeviceHistory, Finding, HealthReport, Marker, FabricInfo, NetworkInfo, ParsedCode, Graph, GraphLink, GraphNode, Role, SourceStatus } from "../src/shared/graph.ts";
import "@fontsource-variable/inter";
import "@fontsource-variable/space-grotesk";
import "@fontsource-variable/jetbrains-mono";
import { lang, t } from "./i18n.ts";
import { bars, icons } from "./icons.ts";
import { holdRedraw, isTyping, keepState } from "./keep.ts";
import { nameLayer } from "./labels.ts";
import { listen } from "./live.ts";
import { animate, calm, flash, halo, idleRotation, layerRings, setBloom, setupBloom, shockwave, starfield } from "./effects.ts";

// ---------- Look ----------

const css = getComputedStyle(document.documentElement);
const color = (name: string) => css.getPropertyValue(name).trim();
const C = {
  border_router: color("--border-router"),
  router: color("--router"),
  device: color("--device"),
  sleepy: color("--sleepy"),
  other: color("--other"),
  good: color("--good"),
  fair: color("--fair"),
  poor: color("--poor"),
  child: color("--child"),
  bg: color("--bg"),
  known: color("--faint"),
};

const SIZE: Record<Role, number> = { leader: 6, router: 5, reed: 3.6, end_device: 3.2, sleepy_end_device: 2.8, unknown: 3.2 };
// Height of each layer: border routers on top, the router backbone in the middle, end devices below
const LAYER: Record<Role, number> = { leader: 30, router: 30, reed: -40, end_device: -70, sleepy_end_device: -100, unknown: -55 };

type N = GraphNode & {
  x?: number;
  y?: number;
  z?: number;
  __obj?: THREE.Group;
  /** Parts of the node object that move on their own */
  __fx?: { spin?: THREE.Object3D; pulse?: THREE.Sprite; pulseBase?: number; crown?: THREE.Object3D };
  /** 1, or less while it is faded back behind what is selected or searched */
  __fade?: number;
};
type L = Omit<GraphLink, "source" | "target"> & {
  source: string | N;
  target: string | N;
  /** Estimated packets per minute on this link */
  traffic?: number;
  __lineObj?: THREE.Object3D;
  __photonsObj?: THREE.Object3D;
};

const linkQuality = (l: GraphLink | L) => {
  const q = [l.lqIn, l.lqOut].filter((x): x is number => x != null && x > 0);
  return q.length ? Math.min(...q) : undefined;
};
const qualityColor = (q?: number) => (q == null ? C.child : q >= 3 ? C.good : q === 2 ? C.fair : C.poor);
const endId = (e: string | N) => (typeof e === "string" ? e : e.id);
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const writable = () => status?.actions !== false;
const isRouter = (n: GraphNode) => n.role === "router" || n.role === "leader";

/** What a device does in the mesh shows in its colour. Those the Matter server does not know are grey. */
const nodeColor = (n: N) =>
  !n.available
    ? C.poor
    : n.kind === "border_router"
      ? C.border_router
      : n.kind === "thread"
        ? C.other
        : isRouter(n)
          ? C.router
          : n.role === "sleepy_end_device"
            ? C.sleepy
            : C.device;
const nodeSize = (n: N) => SIZE[n.role] * (n.kind === "border_router" ? 1.35 : 1);

function nodeObject(n: N): THREE.Group {
  const group = new THREE.Group();
  const base = nodeColor(n);
  const br = n.kind === "border_router";
  const size = nodeSize(n);
  const fx: NonNullable<N["__fx"]> = {};
  // Glowing core: bright emissive so the bloom pass makes it shine
  const core = new THREE.Mesh(
    new THREE.SphereGeometry(size, 24, 16),
    new THREE.MeshStandardMaterial({
      color: base,
      emissive: base,
      // more on the small ones would burn their colour out to white
      emissiveIntensity: isRouter(n) || br ? 0.45 : 0.15,
      roughness: 0.3,
      metalness: 0.2,
      transparent: true,
      opacity: n.available ? 1 : 0.6,
    }),
  );
  group.add(core);
  // White hot centre
  group.add(
    new THREE.Mesh(
      new THREE.SphereGeometry(size * 0.45, 12, 8),
      new THREE.MeshBasicMaterial({ color: "#ffffff", transparent: true, opacity: n.available ? 0.85 : 0.2 }),
    ),
  );
  // Halo; offline devices pulse in red
  const glow = halo(base, size * 5, n.available && !isRouter(n) ? 0.15 : 0.25);
  group.add(glow);
  if (!n.available) Object.assign(fx, { pulse: glow, pulseBase: size * 5 });
  // Border routers: a tilted orbit ring that keeps turning
  if (br) {
    const orbit = new THREE.Group();
    const ring = new THREE.Mesh(
      new THREE.TorusGeometry(size * 2.1, 0.22, 6, 64),
      new THREE.MeshBasicMaterial({ color: base, transparent: true, opacity: 0.85, blending: THREE.AdditiveBlending, depthWrite: false }),
    );
    const moon = new THREE.Mesh(new THREE.SphereGeometry(0.9, 10, 8), new THREE.MeshBasicMaterial({ color: "#ffffff" }));
    moon.position.x = size * 2.1;
    orbit.add(ring, moon);
    orbit.rotation.x = Math.PI / 2.6;
    group.add(orbit);
    fx.spin = orbit;
  }
  // The leader wears a pulsing crown
  if (n.role === "leader") {
    const crown = new THREE.Group();
    for (const r of [2.4, 3.1])
      crown.add(
        new THREE.Mesh(
          new THREE.TorusGeometry(size * r, 0.3, 6, 64),
          new THREE.MeshBasicMaterial({ color: "#ffffff", transparent: true, opacity: 0.5, blending: THREE.AdditiveBlending, depthWrite: false }),
        ),
      );
    crown.rotation.x = Math.PI / 2;
    group.add(crown);
    fx.crown = crown;
  }
  n.__obj = group;
  n.__fx = fx;
  return group;
}

// ---------- Graph ----------

const el = document.getElementById("graph")!;
const bar = document.querySelector<HTMLElement>(".bar")!;
const fg = new ForceGraph3D(el, { controlType: "orbit" })
  .backgroundColor(C.bg)
  .showNavInfo(false)
  .nodeId("id")
  .nodeThreeObject((n: object) => nodeObject(n as N))
  .nodeLabel(() => "")
  // One material per link: highlighting only changes its opacity. Changing a link accessor instead
  // makes the library rebuild every link and particle, which froze the view on hover and zoom.
  .linkMaterial((l: object) => linkMaterial(l as L))
  .linkWidth((l: object) => ((l as L).type === "child" ? 0.35 : 0.9))
  // Data flow: busier links carry more, faster and bigger particles
  .linkDirectionalParticles((l: object) => (calm ? 0 : flowLevel(l as L) + 1))
  .linkDirectionalParticleWidth((l: object) => ((l as L).type === "child" ? 1.1 : 1.4) + flowLevel(l as L) * 0.35)
  .linkDirectionalParticleSpeed((l: object) => 0.0018 + flowLevel(l as L) * 0.0028)
  .linkDirectionalParticleColor((l: object) => baseColor(l as L))
  .onNodeClick((n: object) => clickNode(n as N))
  // A device dragged somewhere stays there (also after reloading), until released in the panel
  .onNodeDragEnd((n: object) => {
    pin(n as N);
    releaseControls();
  })
  .onNodeHover((n: object | null) => hover(n && inFocus((n as N).id) ? (n as N) : null))
  .onBackgroundClick(() => select(undefined));

// Two layouts: compact, and exploded where everything flies apart so every link can be seen
const EXPLODE = 2.6;
let exploded = false;
// A border router on standby (REED) sits with the other standby devices: nothing would hold it up there
const isActiveBr = (n: N) => n.kind === "border_router" && (n.role === "router" || n.role === "leader");
const layerForce = forceY((n: N) => (isActiveBr(n) ? 85 : LAYER[n.role]) * (exploded ? EXPLODE : 1));
/** Links per device: devices with hardly any are held closer to the mesh */
const linkCount = new Map<string, number>();
const gatherStrength = (base: number) => (n: N) => ((linkCount.get(n.id) ?? 0) <= 1 ? base * 3 : base);
const gatherX = forceX(0);
const gatherZ = forceZ(0);
fg.d3Force("layer", layerForce);
// Keep devices without links close to the rest instead of drifting off
fg.d3Force("gatherX", gatherX);
fg.d3Force("gatherZ", gatherZ);
// Stop by simulation steps, not time: slow devices would otherwise freeze a half-finished layout
fg.cooldownTicks(320).cooldownTime(20000);

// d3's default link strength depends on how many links a node has; remembered to restore it
const defaultLinkStrength = (fg.d3Force("link") as any).strength();

function applyLayout() {
  const e = exploded;
  layerForce.strength(e ? 0.05 : 0.12);
  // Exploded: strong repulsion between neighbours only, so the core spreads out while loosely
  // connected devices do not fly off into space
  (gatherX as any).strength(gatherStrength(e ? 0.025 : 0.05));
  (gatherZ as any).strength(gatherStrength(e ? 0.025 : 0.05));
  (fg.d3Force("charge") as any).strength(e ? -650 : -140).distanceMax(e ? 420 : 220);
  (fg.d3Force("link") as any).distance((l: L) => (l.type === "child" ? 28 : 55) * (e ? EXPLODE : 1)).strength(e ? 0.15 : defaultLinkStrength);
}
applyLayout();

/** Move the camera so that the whole mesh is in view, clear of the bar */
const frameMesh = (ms: number) => fg.zoomToFit(calm ? 0 : ms, Math.max(60, bar.getBoundingClientRect().bottom + 16));

// Frame the mesh whenever a new layout has settled
let framed = false;
let firstFrame = true;
fg.onEngineStop(() => {
  if (framed || !graph.nodes.length) return;
  frameMesh(firstFrame ? 2600 : 1200);
  framed = true;
  firstFrame = false;
});

function setExploded(on: boolean) {
  if (on === exploded) return;
  exploded = on;
  const k = on ? EXPLODE : 1 / EXPLODE;
  for (const n of nodesById.values()) {
    const p = n as any;
    // Pinned devices move out and come back with the rest
    if (p.fx != null) Object.assign(p, { fx: p.fx * k, fy: p.fy * k, fz: p.fz * k });
    // A kick away from the centre: the explosion
    if (on && !calm) {
      const len = Math.hypot(n.x ?? 0, n.y ?? 0, n.z ?? 0) || 1;
      const kick = 18 + Math.random() * 10;
      p.vx = ((n.x ?? Math.random() - 0.5) / len) * kick;
      p.vy = ((n.y ?? Math.random() - 0.5) / len) * kick;
      p.vz = ((n.z ?? Math.random() - 0.5) / len) * kick;
    }
  }
  applyLayout();
  framed = false;
  fg.d3ReheatSimulation();
  rings.setScale(on ? EXPLODE : 1);
  if (on && effects && !calm) {
    shockwave(scene, C.router);
    flash();
  }
  // follow the cloud while it expands, then frame it exactly once it settles
  if (on) setTimeout(() => frameMesh(1500), 500);
  renderExplode();
}

function renderExplode() {
  const btn = document.getElementById("explode") as HTMLButtonElement;
  btn.innerHTML = exploded ? `${icons.implode}<span>${t.implode}</span>` : `${icons.burst}<span>${t.explode}</span>`;
  btn.title = `${exploded ? t.implode : t.explode} (E)`;
  btn.setAttribute("aria-pressed", String(exploded));
}

// Full device pixel ratio on 2x/3x screens multiplies the pixels to draw; 1.5 still looks sharp
fg.renderer().setPixelRatio(Math.min(devicePixelRatio, 1.5));

/**
 * After dragging a node, 3d-force-graph sends a fake pointerup (pointer id 0) to the orbit controls.
 * They still hold the real mouse pointer from the press, crash on the fake event and stay in
 * "button pressed" state, so the mouse wheel and rotating stop working. Swallow the fake event and
 * put the controls back to rest ourselves.
 */
function releaseControls() {
  const doc = el.ownerDocument;
  doc.addEventListener("pointerup", (e) => !e.isTrusted && e.stopImmediatePropagation(), { capture: true, once: true });
  const c = fg.controls() as any;
  if (!Array.isArray(c._pointers)) return;
  c._pointers.length = 0;
  for (const id of Object.keys(c._pointerPositions ?? {})) delete c._pointerPositions[id];
  c.state = -1; // NONE
  doc.removeEventListener("pointermove", c._onPointerMove);
  doc.removeEventListener("pointerup", c._onPointerUp);
}

// ---------- Pinned positions ----------

const PIN_KEY = "threadflow.pins";
type Pin = { x: number; y: number; z: number };
const pins: Record<string, Pin> = (() => {
  try {
    return JSON.parse(localStorage.getItem(PIN_KEY) ?? "{}");
  } catch {
    return {};
  }
})();
const savePins = () => {
  try {
    localStorage.setItem(PIN_KEY, JSON.stringify(pins));
  } catch {
    // private mode: pins last until the page is reloaded
  }
};

function applyPin(n: N) {
  const p = pins[n.id];
  if (!p) return;
  const k = exploded ? EXPLODE : 1;
  Object.assign(n, { x: p.x * k, y: p.y * k, z: p.z * k, fx: p.x * k, fy: p.y * k, fz: p.z * k });
}

function pin(n: N) {
  const x = n.x ?? 0, y = n.y ?? 0, z = n.z ?? 0;
  Object.assign(n, { fx: x, fy: y, fz: z });
  // stored in the compact layout's scale
  const k = exploded ? 1 / EXPLODE : 1;
  pins[n.id] = { x: x * k, y: y * k, z: z * k };
  savePins();
  if (selected === n.id) renderPanel();
}

function unpin(n: N) {
  delete (n as any).fx;
  delete (n as any).fy;
  delete (n as any).fz;
  delete pins[n.id];
  savePins();
  fg.d3ReheatSimulation();
  renderPanel();
}

const scene = fg.scene();
scene.add(new THREE.AmbientLight(0xffffff, 0.6));
const sun = new THREE.DirectionalLight(0xffffff, 1.2);
sun.position.set(80, 160, 120);
scene.add(sun);
// Fog gives depth: what lies behind the middle of the picture is darker than what lies in front. It
// thins out as the camera moves away, or a mesh seen from afar (exploded, on a phone) would vanish
const fog = new THREE.FogExp2(C.bg);
scene.fog = fog;
animate(() => {
  const away = fg.camera().position.distanceTo((fg.controls() as { target: THREE.Vector3 }).target);
  fog.density = Math.min(0.0009, 0.5 / Math.max(away, 1));
});

// ---------- Effects ----------

setupBloom(fg);
const stars = starfield(scene);
const rings = layerRings(scene, [
  { y: 85, color: C.border_router, radius: 150 },
  { y: 30, color: C.router, radius: 165 },
  { y: -75, color: C.device, radius: 140 },
]);
idleRotation(fg, el, () => effects);

// Moving parts of the nodes: one loop for all, nothing is rebuilt
animate((t) => {
  if (calm) return false;
  for (const n of nodesById.values()) {
    const fx = n.__fx;
    if (!fx) continue;
    if (fx.spin) fx.spin.rotation.z = t * 0.9;
    if (fx.crown) {
      const s = 1 + Math.sin(t * 2.2) * 0.08;
      fx.crown.scale.setScalar(s);
      fx.crown.rotation.z = -t * 0.4;
    }
    if (fx.pulse && fx.pulseBase) fx.pulse.scale.setScalar(fx.pulseBase * (1 + 0.35 * Math.sin(t * 4)));
  }
});

// Names: whatever is looked at comes first, then the backbone and devices with problems
const drawNames = nameLayer(document.getElementById("names")!, () => fg.camera() as THREE.PerspectiveCamera);
animate(() => {
  const names = [];
  const focus = hovered ?? selected;
  for (const n of nodesById.values()) {
    if (n.x == null || !inFocus(n.id)) continue;
    const looked = n.id === focus ? 100 : searchHits?.has(n.id) ? 80 : focus && focusSet.has(n.id) ? 60 : 0;
    const strong = isRouter(n) || n.kind === "border_router";
    const rank = looked || (n.role === "leader" ? 45 : isActiveBr(n) ? 40 : strong ? 30 : 10) + (n.available ? 0 : 25) + (problemMarkers.has(n.id) ? 15 : 0);
    names.push({ id: n.id, text: n.name, x: n.x, y: n.y ?? 0, z: n.z ?? 0, radius: nodeSize(n), rank, opacity: (n.__fade ?? 1) < 1 ? 0 : 1, strong });
  }
  drawNames(names);
});

// The middle of the picture is the middle of what the cards leave free, so nothing hides behind them
const center = { x: 0, y: 0 };
animate((_t, dt) => {
  const [W, H] = [innerWidth, innerHeight];
  const area = { left: 0, right: W, top: bar.getBoundingClientRect().bottom, bottom: H };
  for (const id of ["summary", "panel"]) {
    const r = document.getElementById(id)!.getBoundingClientRect();
    if (!r.width) continue;
    // a sheet over the full width on small screens, a column at the side otherwise
    if (r.width > W * 0.7) area.bottom = Math.min(area.bottom, r.top);
    else if (r.left < W - r.right) area.left = r.right;
    else area.right = r.left;
  }
  const to = { x: (area.left + area.right - W) / 2, y: (area.top + area.bottom - H) / 2 };
  if (Math.abs(to.x - center.x) + Math.abs(to.y - center.y) < 0.5) return;
  const k = calm ? 1 : Math.min(1, dt * 5);
  center.x += (to.x - center.x) * k;
  center.y += (to.y - center.y) * k;
  (fg.camera() as THREE.PerspectiveCamera).setViewOffset(W, H, -center.x, -center.y, W, H);
});

const EFFECTS_KEY = "threadflow.effects";
let effects = (() => {
  try {
    return localStorage.getItem(EFFECTS_KEY) !== "off";
  } catch {
    return true;
  }
})();
function applyEffects() {
  setBloom(effects);
  stars.visible = effects;
  rings.group.visible = effects;
  const btn = document.getElementById("effects") as HTMLButtonElement;
  btn.innerHTML = `${icons.sparkles}<span>${t.effects}</span>`;
  btn.title = t.effects;
  btn.setAttribute("aria-pressed", String(effects));
}
document.getElementById("effects")!.addEventListener("click", () => {
  effects = !effects;
  try {
    localStorage.setItem(EFFECTS_KEY, effects ? "on" : "off");
  } catch {
    // only for this visit
  }
  applyEffects();
});
applyEffects();

// Start far out in space and fly in as soon as the first layout takes shape; the final framing
// follows when it has settled
fg.cameraPosition({ x: 0, y: 600, z: 3200 });
let introDone = false;
function intro() {
  if (introDone || !graph.nodes.length) return;
  introDone = true;
  setTimeout(() => frameMesh(2600), calm ? 0 : 900);
}

addEventListener("resize", () => fg.width(innerWidth).height(innerHeight));

// ---------- Data flow ----------

/**
 * Thread only counts packets per device, not per link. A link gets the rate of its quieter end,
 * which bounds what can have gone over it; links to end devices have no counters and stay calm.
 */
function linkTraffic(l: GraphLink): number | undefined {
  const rates = [nodesById.get(String(l.source))?.traffic, nodesById.get(String(l.target))?.traffic];
  if (l.type === "child" || rates.some((r) => r == null)) return undefined;
  return Math.min(...(rates as number[]));
}

/** Busiest link of the mesh; levels are relative to it, so quiet and busy networks both show contrast */
let maxTraffic = 0;

/** 0 quiet … 3 busy */
function flowLevel(l: L) {
  const t = l.traffic;
  if (t == null || t < 1 || !maxTraffic) return 0;
  const r = t / maxTraffic;
  return r > 0.66 ? 3 : r > 0.33 ? 2 : r > 0.1 ? 1 : 0;
}

function updateMaxTraffic(links: GraphLink[]) {
  maxTraffic = Math.max(0, ...links.map((l) => linkTraffic(l) ?? 0));
}

const flowSignature = () =>
  (fg.graphData().links as L[]).map((l) => flowLevel(l)).join("");

// ---------- Focus ----------

/** Double-clicking a device shows only what is within a few hops of it */
/** Devices assumed to have failed in the simulation; nothing is sent to them */
const whatIf = new Set<string>();
let focusRoot: string | undefined;
/** Devices matching the search while something is typed */
let searchHits: Set<string> | undefined;
let focusHops = 2;
let focusIds: Set<string> | undefined;
let lastClick = { id: "", at: 0 };

const inFocus = (id: string) => (!focusIds || focusIds.has(id)) && !whatIf.has(id);

function clickNode(n: N) {
  if (!inFocus(n.id)) return;
  const now = performance.now();
  const double = lastClick.id === n.id && now - lastClick.at < 400;
  lastClick = { id: n.id, at: now };
  if (double) setFocus(n.id);
  else select(n.id, true);
}

function hopsFrom(root: string, hops: number) {
  const adj = new Map<string, string[]>();
  for (const l of graph.links) {
    adj.set(l.source, [...(adj.get(l.source) ?? []), l.target]);
    adj.set(l.target, [...(adj.get(l.target) ?? []), l.source]);
  }
  const seen = new Set([root]);
  let frontier = [root];
  for (let i = 0; i < hops; i++) {
    const next: string[] = [];
    for (const id of frontier) for (const m of adj.get(id) ?? []) if (!seen.has(m)) (seen.add(m), next.push(m));
    frontier = next;
  }
  return seen;
}

/** selectRoot false: only fly there and keep whatever the side panel shows */
function setFocus(id: string | undefined, hops = focusHops, selectRoot = true) {
  focusRoot = id && nodesById.has(id) ? id : undefined;
  focusHops = hops;
  focusIds = focusRoot ? hopsFrom(focusRoot, focusHops) : undefined;
  applyFocus();
  renderFocusChip();
  if (!focusRoot) return;
  if (selectRoot) select(focusRoot, true);
  else flyTo(nodesById.get(focusRoot)!);
}

/** Hide everything outside the focus directly on the objects; nothing gets rebuilt */
function applyFocus() {
  for (const n of nodesById.values()) if (n.__obj) n.__obj.visible = inFocus(n.id);
  showLinks();
}

/** Lines within the focus; particles only on those that are not faded back. The library shares one
 *  material among all particles of a colour, so they cannot fade one by one. */
function showLinks() {
  for (const l of fg.graphData().links as L[]) {
    const show = inFocus(endId(l.source)) && inFocus(endId(l.target));
    if (l.__lineObj) l.__lineObj.visible = show;
    if (l.__photonsObj) l.__photonsObj.visible = show && linkMaterial(l).opacity === LINK_OPACITY;
  }
}

function renderFocusChip() {
  const chip = document.getElementById("focus")!;
  chip.hidden = !focusRoot;
  if (!focusRoot) return;
  chip.innerHTML = `${icons.radar}<span>${t.focus} <b>${esc(nodesById.get(focusRoot)?.name ?? "")}</b></span>
    <span class="hops">${[1, 2, 3].map((h) => `<button type="button" data-hops="${h}" aria-pressed="${h === focusHops}">${h}</button>`).join("")}</span>
    <span class="muted">${t.hops}</span>
    <button type="button" class="end" title="${t.close}" aria-label="${t.close}">${icons.close}</button>`;
  chip.querySelectorAll<HTMLButtonElement>("button[data-hops]").forEach((b) => b.addEventListener("click", () => setFocus(focusRoot, Number(b.dataset.hops))));
  chip.querySelector(".end")!.addEventListener("click", () => setFocus(undefined));
}

// ---------- What if: simulate devices failing ----------

function outage(): Outage | undefined {
  return whatIf.size ? simulateOutage(graph, whatIf) : undefined;
}

function toggleOutage(id: string) {
  if (whatIf.has(id)) whatIf.delete(id);
  else whatIf.add(id);
  whatIfChanged();
}

function endWhatIf() {
  whatIf.clear();
  whatIfChanged();
}

function whatIfChanged() {
  applyFocus();
  updateMarkers();
  renderWhatIf();
  renderPanel();
}

function renderWhatIf() {
  const chip = document.getElementById("whatif")!;
  const o = outage();
  chip.hidden = !o;
  if (!o) return;
  const names = (ids: string[]) => ids.map((id) => esc(nodesById.get(id)?.name ?? id)).join(", ");
  const stranded = [...o.cutOff, ...o.strandedChildren];
  chip.innerHTML = `
    <header>${icons.alert}<b>${t.whatIfTitle}</b><span class="muted small">${t.whatIfNote}</span>
      <button type="button" class="end" title="${t.whatIfEnd}" aria-label="${t.whatIfEnd}">${icons.close}</button></header>
    <div class="chips">${o.failed.map((id) => `<button type="button" class="chip-node" data-restore="${esc(id)}">${esc(nodesById.get(id)?.name ?? id)} ${icons.close}</button>`).join("")}</div>
    ${o.noBorderRouter ? `<p class="bad">${t.whatIfNoBr}</p>` : ""}
    ${o.leaderLost ? `<p>${t.whatIfLeader}</p>` : ""}
    ${stranded.length ? `<p class="bad"><b>${t.whatIfCutOff(stranded.length)}</b> ${names(stranded)}</p>` : ""}
    ${o.orphans.length ? `<p class="warn"><b>${t.whatIfOrphans(o.orphans.length)}</b> ${names(o.orphans)}</p>` : ""}
    ${!stranded.length && !o.orphans.length && !o.noBorderRouter ? `<p class="good">${t.whatIfFine}</p>` : ""}`;
  chip.querySelector(".end")!.addEventListener("click", endWhatIf);
  chip.querySelectorAll<HTMLButtonElement>("[data-restore]").forEach((b) => b.addEventListener("click", () => toggleOutage(b.dataset.restore!)));
}

// ---------- State ----------

let graph: Graph = { networks: [], nodes: [], links: [], builtAt: 0 };
let status: SourceStatus | undefined;
/** Whether the server's events come in; everything shown is old otherwise */
let online = true;
/** The server does not answer under this address, see ALLOWED_HOSTS */
let refused = false;
const nodesById = new Map<string, N>();
let selected: string | undefined;
let hovered: string | undefined;
let focusSet = new Set<string>();
let actionLog: ActionRecord[] = [];
/** The network overview is open in the side panel instead of a device */
let networkView: { loading?: boolean; error?: string; info?: NetworkInfo } | undefined;
let spectrum: (SpectrumInfo & { available?: boolean }) | undefined;
/** The diagnosis is open in the side panel */
let healthView = false;
let health: HealthReport | undefined;
let markers: Marker[] = [];
/** Device histories, fetched when a device panel opens */
const historyCache = new Map<string, { at: number; data: DeviceHistory }>();
/** Comparisons opened in the diagnosis, per marker id */
const comparisons = new Map<number, Comparison | "loading" | { error: string }>();
/** Fabric lists loaded on request, per Matter node id */
const fabricsByNode = new Map<number, { loading?: boolean; error?: string; list?: FabricInfo[] }>();

const baseColor = (l: GraphLink | L) => (l.type === "child" ? C.child : qualityColor(linkQuality(l)));
const linkKey = (l: GraphLink | L) => `${endId(l.source)}|${endId(l.target)}`;
const LINK_OPACITY = 0.55;
const linkMaterials = new Map<string, THREE.MeshLambertMaterial>();

function linkMaterial(l: L): THREE.MeshLambertMaterial {
  const key = linkKey(l);
  let m = linkMaterials.get(key);
  if (!m) {
    m = new THREE.MeshLambertMaterial({ transparent: true, opacity: LINK_OPACITY, depthWrite: false });
    linkMaterials.set(key, m);
  }
  m.color.set(baseColor(l));
  return m;
}

/** Colors after new link values, and materials of links that are gone */
function syncLinkMaterials(links: GraphLink[]) {
  const keys = new Set(links.map(linkKey));
  for (const [key, m] of linkMaterials)
    if (!keys.has(key)) {
      m.dispose();
      linkMaterials.delete(key);
    }
  for (const l of links) linkMaterials.get(linkKey(l))?.color.set(baseColor(l));
}

function refreshStyles() {
  const focus = hovered ?? selected;
  // while searching, the hits stand out and everything else fades far back
  const hits = searchHits && focus === undefined ? searchHits : undefined;
  for (const n of nodesById.values()) {
    const dim = hits ? !hits.has(n.id) : focus !== undefined && !focusSet.has(n.id);
    n.__fade = !dim ? 1 : hits ? 0.06 : 0.18;
    n.__obj?.traverse((o) => {
      const m = (o as THREE.Mesh).material as THREE.Material | undefined;
      if (!m) return;
      m.userData.baseOpacity ??= m.opacity;
      m.opacity = m.userData.baseOpacity * n.__fade!;
      m.transparent = true;
    });
    n.__obj?.scale.setScalar(hits?.has(n.id) ? 1.6 : 1);
  }
  for (const l of graph.links) {
    const m = linkMaterials.get(linkKey(l));
    if (!m) continue;
    if (hits) m.opacity = hits.has(l.source) && hits.has(l.target) ? LINK_OPACITY : 0.02;
    else m.opacity = focus && l.source !== focus && l.target !== focus ? 0.06 : LINK_OPACITY;
  }
  showLinks();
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
  setOverview(false);
  selected = id;
  networkView = undefined;
  healthView = false;
  focusSet = id ? neighborsOf(id) : new Set();
  refreshStyles();
  renderPanel();
  const n = id && nodesById.get(id);
  if (n && fly) flyTo(n);
}

function flyTo(n: N) {
  if (n.x == null) return;
  const dist = 140;
  const r = 1 + dist / (Math.hypot(n.x, n.y ?? 0, n.z ?? 0) || 1);
  fg.cameraPosition({ x: n.x * r, y: (n.y ?? 0) * r + 20, z: (n.z ?? 0) * r }, n as { x: number; y: number; z: number }, calm ? 0 : 900);
}

/** Take a new graph from the server; existing nodes keep their position */
function update(next: Graph) {
  const oldKeys = new Set([...nodesById.keys(), ...graph.links.map((l) => `${l.source}|${l.target}`)]);
  graph = next;
  linkCount.clear();
  for (const l of next.links) for (const id of [l.source, l.target]) linkCount.set(id, (linkCount.get(id) ?? 0) + 1);
  const ids = new Set(next.nodes.map((n) => n.id));
  for (const id of nodesById.keys()) if (!ids.has(id)) nodesById.delete(id);
  for (const id of whatIf) if (!ids.has(id)) whatIf.delete(id);
  const looksChanged: N[] = [];
  for (const n of next.nodes) {
    const cur = nodesById.get(n.id);
    if (!cur) {
      const fresh: N = { ...n };
      applyPin(fresh);
      nodesById.set(n.id, fresh);
      continue;
    }
    const before = `${cur.name}|${cur.role}|${cur.kind}|${cur.available}`;
    // drop fields that disappeared, keep simulation state (x, y, z, vx, …)
    for (const k of Object.keys(cur) as (keyof N)[]) if (!(k in n) && !/^(x|y|z|vx|vy|vz|fx|fy|fz|index|__)/.test(k)) delete cur[k];
    Object.assign(cur, n);
    if (before !== `${cur.name}|${cur.role}|${cur.kind}|${cur.available}`) {
      // A new object identity makes the library draw the node again (color, size, label)
      const { __obj, ...rest } = cur;
      const fresh = rest as N;
      nodesById.set(n.id, fresh);
      looksChanged.push(fresh);
    }
  }
  const newKeys = new Set([...nodesById.keys(), ...next.links.map((l) => `${l.source}|${l.target}`)]);
  const structural = oldKeys.size !== newKeys.size || [...newKeys].some((k) => !oldKeys.has(k));
  const flowBefore = flowSignature();
  updateMaxTraffic(next.links);
  if (structural || looksChanged.length) {
    fg.graphData({ nodes: [...nodesById.values()], links: next.links.map((l) => ({ ...l, traffic: linkTraffic(l) })) });
  } else {
    // Same structure: only link values changed, keep the simulation at rest
    const current = fg.graphData().links as L[];
    const byKey = new Map(next.links.map((l) => [`${l.source}|${l.target}`, l]));
    for (const l of current) {
      const v = byKey.get(`${endId(l.source)}|${endId(l.target)}`);
      // only the measurements: source and target are resolved node objects in the simulation and
      // must not be replaced by the ids from the server
      if (v) Object.assign(l, { lqIn: v.lqIn, lqOut: v.lqOut, rssi: v.rssi, frameErrorRate: v.frameErrorRate, traffic: linkTraffic(v) });
    }
    // Particles only get rebuilt when the flow of some link changes its level (every few minutes)
    if (flowSignature() !== flowBefore) fg.linkDirectionalParticles(fg.linkDirectionalParticles());
  }
  if (focusRoot) {
    focusIds = nodesById.has(focusRoot) ? hopsFrom(focusRoot, focusHops) : undefined;
    if (!focusIds) setFocus(undefined);
    // new objects are created on the next frame
    requestAnimationFrame(applyFocus);
  }
  syncLinkMaterials(next.links);
  // node objects may be new after an update: re-attach markers on the next frame
  requestAnimationFrame(() => {
    updateMarkers();
    showLinks();
  });
  intro();
  if (selected && !nodesById.has(selected)) selected = undefined;
  focusSet = neighborsOf(hovered ?? selected ?? "");
  refreshStyles();
  renderSummary();
  renderLegend();
  renderWhatIf();
  renderPanel();
  renderEmpty();
}

// ---------- Overlays ----------

const fmtTime = (ms?: number) => (ms ? new Date(ms).toLocaleTimeString(lang, { hour: "2-digit", minute: "2-digit" }) : "–");

function renderStatus() {
  const s = status;
  const add = document.getElementById("add") as HTMLButtonElement;
  add.innerHTML = `${icons.plus}<span>${t.addDevice}</span>`;
  add.hidden = !s?.actions || !s.matterServer.connected;
  const mark = document.getElementById("mark") as HTMLButtonElement;
  mark.hidden = s?.actions === false;
  document.getElementById("sources")!.innerHTML = sourceChips();
  renderSummary();
  renderEmpty();
  renderPanel();
}

function sourceChips(): string {
  if (!status) return "";
  const { matterServer: m, borderRouter: b } = status;
  const chip = (label: string, ok: boolean, title: string) => {
    const state = online ? (ok ? "ok" : "") : "unknown";
    return `<span class="chip ${state}" title="${esc(`${label}: ${title}`)}"><span>${esc(label)}</span></span>`;
  };
  return (
    chip(t.matterServer, m.connected, m.connected ? `${m.url} · ${m.version ?? ""}` : (m.error ?? t.notConnected)) +
    chip(t.borderRouter, b.connected, b.connected ? (b.url ?? "") : (b.error ?? t.notConnected))
  );
}

function renderEmpty() {
  const box = document.getElementById("empty")!;
  const msg = refused ? "" : !status?.matterServer.connected && !graph.nodes.length ? t.waiting : !graph.nodes.length ? t.noThread : "";
  box.hidden = !msg;
  box.textContent = msg;
}

function renderSummary() {
  const net = graph.networks[0];
  document.getElementById("network")!.innerHTML = net
    ? `<span class="live"></span><span class="text"><b>${esc(net.name)}</b>${net.channel != null ? ` · ${t.channel} <b>${net.channel}</b>` : ""}${graph.networks.length > 1 ? ` · +${graph.networks.length - 1}` : ""}<span class="when"> · ${t.updated} ${fmtTime(net.collectedAt)}</span></span>`
    : "";
  const routers = graph.nodes.filter(isRouter).length;
  const devices = graph.nodes.length - routers;
  const offline = graph.nodes.filter((n) => !n.available).length;
  const name = (id: string) => nodesById.get(id)?.name ?? id;
  // what makes it a weak link: the signal, lost frames, or a link quality that is low in spite of both
  const reason = (l: GraphLink) => {
    const q = linkQuality(l);
    const lost = l.frameErrorRate ?? 0;
    if (l.rssi != null && l.rssi <= -80) return `${bars(l.rssi, q)}${l.rssi} dBm`;
    if (lost >= 0.1) return `<span class="${lost >= 0.25 ? "q1" : "q2"}">${esc(t.framesLost(Math.round(lost * 100)))}</span>`;
    return `<span class="${q === 1 ? "q1" : "q2"}">LQ ${q ?? "?"}</span>`;
  };
  const values = (l: GraphLink) =>
    [l.rssi != null ? `${l.rssi} dBm` : "", `LQ ${linkQuality(l) ?? "?"}`, l.frameErrorRate ? t.framesLost(Math.round(l.frameErrorRate * 100)) : ""].filter(Boolean).join(" · ");
  const weak = graph.links
    .map((l) => ({ l, q: linkQuality(l) ?? 9, rssi: l.rssi ?? 0 }))
    .filter((x) => x.q <= 2 || x.rssi <= -85 || (x.l.frameErrorRate ?? 0) >= 0.1)
    .sort((a, b) => a.q - b.q || a.rssi - b.rssi)
    .slice(0, 5);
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
                `<li ${pick(l.target)} title="${esc(values(l))}"><span class="pair"><span class="name">${esc(name(l.source))}</span><span class="name">↔ ${esc(name(l.target))}</span></span><span class="val">${reason(l)}</span></li>`,
            )
            .join("")}</ul>`
        : `<div class="muted small">${t.noWeakLinks}</div>`
    }
    <div class="small-only"><h3>${t.legend}</h3><div class="legend-items">${legendItems()}</div></div>
    <div class="sources">${sourceChips()}</div>`;
}

/** A list row that opens a device: reachable and usable with the keyboard, too */
const pick = (id: string) => `data-id="${esc(id)}" role="button" tabindex="0"`;
addEventListener("keydown", (e) => {
  const row = (e.target as HTMLElement).closest?.<HTMLElement>('li[role="button"]');
  if (!row || (e.key !== "Enter" && e.key !== " ")) return;
  e.preventDefault();
  row.click();
});

// On small screens the overview shares the space with the side panel and is opened with a button
const overviewBtn = document.getElementById("overview")!;
overviewBtn.innerHTML = icons.list;
overviewBtn.title = t.overview;
overviewBtn.setAttribute("aria-label", t.overview);
function setOverview(on: boolean) {
  document.body.classList.toggle("overview", on);
  overviewBtn.setAttribute("aria-pressed", String(on));
}
setOverview(false);
overviewBtn.addEventListener("click", () => {
  const on = !document.body.classList.contains("overview");
  select(undefined);
  setOverview(on);
});

const panelBox = document.getElementById("panel")!;
const panelHold = holdRedraw(panelBox, () => renderPanel());
/** What the panel shows; a redraw of the same view keeps what the user opened or typed in it */
let panelView = "";

function renderPanel() {
  const view = selected ? `device ${selected}` : healthView ? "health" : networkView ? "network" : "";
  const same = view === panelView && !panelBox.hidden;
  if (same && panelHold.hold()) return;
  const restore = same ? keepState(panelBox) : () => (panelBox.scrollTop = 0);
  panelView = view;
  drawPanel(panelBox);
  restore();
}

function drawPanel(panel: HTMLElement) {
  if (healthView && !selected) return renderHealth(panel);
  if (networkView && !selected) return renderNetwork(panel);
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
        <div class="sub"><span class="dot" style="background:${nodeColor(n)};box-shadow:0 0 10px ${nodeColor(n)}"></span>${t.kinds[n.kind]} · ${t.roles[n.role]}</div>
      </div>
      <button class="close" title="${t.close}" aria-label="${t.close}">${icons.close}</button>
    </header>
    <dl>
      ${row(t.status, n.available ? t.available : t.unavailable)}
      ${row(t.diagnosticsRow, n.silent ? (n.role === "router" || n.role === "leader" ? t.silentNote : t.silentChildNote) : "")}
      ${row(t.area, n.area)}
      ${row(t.deviceLabel, n.device?.label && n.device.label !== n.name ? n.device.label : "")}
      ${row(t.matterNode, n.matterNodeId)}
      ${row(t.vendor, n.vendor)}
      ${row(t.model, n.model)}
      ${row(t.threadStack, n.threadStack)}
      ${row(t.extAddress, n.extAddress, "mono")}
      ${row(t.rloc16, n.rloc16 != null ? `0x${n.rloc16.toString(16).padStart(4, "0")}` : "", "mono")}
      ${row(t.traffic, n.traffic != null ? t.perMinute(n.traffic) : "")}
      ${row(t.hiddenChildren, n.hiddenChildren || "")}
    </dl>
    <div class="actions">
      <button class="btn" id="focus-btn">${icons.radar}${t.focus}</button>
      ${(n as any).fx != null ? `<button class="btn" id="unpin">${icons.pin}${t.unpin}</button>` : ""}
      ${n.known || !writable() ? "" : `<button class="btn" id="known-btn">${icons.flag}${t.knownMark}</button>`}
      <button class="btn" id="whatif-btn" aria-pressed="${whatIf.has(n.id)}">${icons.alert}${whatIf.has(n.id) ? t.whatIfRestore : t.whatIfSimulate}</button>
    </div>
    ${replacesSection(n)}
    ${knownSection(n)}
    ${radioSection(n)}
    ${deviceSection(n)}
    <h3>${t.history24}</h3>
    <div class="charts" id="charts"></div>
    <h3>${t.links} (${links.length})</h3>
    <ul class="rows">${links
      .map(({ other, l, qin, qout }) => {
        const q = linkQuality(l);
        const parts = [
          qin != null || qout != null ? `${t.in} ${qin ?? "–"} / ${t.out} ${qout ?? "–"}` : "",
          l.rssi != null ? `${l.rssi} dBm` : "",
          l.frameErrorRate ? `${Math.round(l.frameErrorRate * 100)} % ${t.fer}` : "",
        ].filter(Boolean);
        return `<li class="link" ${pick(other)}><span class="name"><span class="dot" style="background:${l.type === "child" ? C.child : qualityColor(q)}"></span>${esc(nodesById.get(other)?.name ?? other)}</span><span class="val small">${bars(l.rssi, q)}${esc(parts.join(" · "))}${linkSpark(n.id, other)}</span></li>`;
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
  panel.querySelector("#unpin")?.addEventListener("click", () => unpin(n));
  void fillCharts(n);
  panel.querySelector("#focus-btn")?.addEventListener("click", () => setFocus(n.id));
  bindKnown(panel, n);
  bindReplaces(panel);
  panel.querySelector("#whatif-btn")?.addEventListener("click", () => toggleOutage(n.id));
  panel.querySelectorAll<HTMLButtonElement>("button[data-action]").forEach((b) =>
    b.addEventListener("click", () => askAction(n, b.dataset.action as ActionName)),
  );
  panel.querySelector("button[data-load-fabrics]")?.addEventListener("click", () => void loadFabrics(n.matterNodeId!));
  panel.querySelectorAll<HTMLButtonElement>("button[data-remove-fabric]").forEach((b) =>
    b.addEventListener("click", () => {
      const f = fabricsByNode.get(n.matterNodeId!)?.list?.find((x) => x.index === Number(b.dataset.removeFabric));
      if (f) askRemoveFabric(n, f);
    }),
  );
}

// ---------- Device details and actions ----------

type ActionName = "identify" | "rename" | "interview" | "ping" | "remove_fabric" | "remove_node" | "open_window" | "commission";

function deviceSection(n: N): string {
  if (n.matterNodeId == null) return "";
  const d = n.device ?? {};
  const row = (k: string, v: unknown) => (v == null || v === "" ? "" : `<dt>${k}</dt><dd>${esc(v)}</dd>`);
  const allowed = status?.actions !== false;
  const busy = actionLog.some((a) => a.pending && a.matterNodeId === n.matterNodeId);
  const btn = (action: ActionName, label: string, enabled = true, title = "") =>
    `<button class="btn" data-action="${action}" ${!allowed || busy || !enabled ? "disabled" : ""} title="${esc(allowed ? title : t.readOnly)}">${label}</button>`;
  const history = actionLog.filter((a) => a.matterNodeId === n.matterNodeId).slice(0, 5);
  return `
    ${firmwareSection(d)}
    <h3>${t.device}</h3>
    <dl>
      ${d.firmwareListed ? "" : row(t.software, d.softwareVersion)}

      ${row(t.hardware, d.hardwareVersion)}
      ${row(t.channel, d.channel)}
      ${row(t.rebootCount, d.rebootCount)}
      ${d.restartsSeen ? row(t.restartsSeen(new Date(d.restartsSeen.since).toLocaleDateString(lang, { day: "2-digit", month: "2-digit" })), d.restartsSeen.count) : ""}
      ${row(t.bootReason, d.bootReason ? (t.bootReasons[d.bootReason] ?? d.bootReason) : undefined)}
      ${row(t.networkFaults, d.networkFaults?.map((f) => t.faults[f] ?? f).join(", "))}
    </dl>
    <h3>${t.actions}</h3>
    <div class="actions">
      ${btn("identify", t.identify, d.identifyEndpoint != null && n.available, d.identifyEndpoint == null ? t.noIdentify : "")}
      ${btn("rename", t.rename, n.available)}
      ${btn("interview", t.interview)}
      ${btn("ping", t.ping)}
    </div>
    ${fabricSection(n, allowed && !busy)}
    ${
      history.length
        ? `<h3>${t.history}</h3><ul class="rows history" style="margin-bottom:18px">${history
            .map(
              (a) =>
                `<li><span class="name">${actionLabel(a.action)}${a.detail ? ` · <span class="muted">${esc(a.detail)}</span>` : ""}</span><span class="val small ${a.pending ? "" : a.ok ? "q3" : "q1"}" title="${esc(a.error ?? "")}">${a.pending ? t.running : a.ok ? t.done : t.failed} · ${fmtTime(a.at)}</span></li>`,
            )
            .join("")}</ul>`
        : ""
    }`;
}

const actionLabel = (a: string) =>
  ({
    identify: t.identify,
    rename: t.rename,
    interview: t.interview,
    ping: t.ping,
    remove_fabric: t.removeFabricTitle,
    remove_node: t.removeNode,
    open_window: t.openWindow,
    commission: t.addDevice,
  })[a] ?? a;

const fabricName = (f: FabricInfo) =>
  f.own ? (f.label ? `„${f.label}“` : t.matterServer) : [f.vendorName ?? `Vendor 0x${f.vendorId.toString(16).padStart(4, "0")}`, f.label ? `„${f.label}“` : ""].filter(Boolean).join(" ");

function fabricSection(n: N, enabled: boolean): string {
  const d = n.device ?? {};
  const state = fabricsByNode.get(n.matterNodeId!);
  const header = `<h3>${t.fabrics}${d.fabrics != null ? ` · ${t.fabricsOf(d.fabrics, d.supportedFabrics)}` : ""}</h3>`;
  const share = `<button class="btn" data-action="open_window" ${!enabled || !n.available ? "disabled" : ""}>${t.openWindow}</button>`;
  if (!state?.list)
    return `${header}<div class="actions">
      <button class="btn" data-load-fabrics ${!n.available || state?.loading ? "disabled" : ""}>${state?.loading ? t.running : t.loadFabrics}</button>${share}</div>
      ${state?.error ? `<div class="small q1" style="margin:-8px 0 18px">${esc(state.error)}</div>` : ""}`;
  return `${header}<ul class="rows" style="margin-bottom:12px">${state.list
    .map(
      (f) => `<li class="fabric"><span class="name">${esc(fabricName(f))}</span><span class="val small">${t.fabricIndex} ${f.index}
        ${f.own ? `<span class="badge">${t.ownFabric}</span>` : `<button class="btn small" data-remove-fabric="${f.index}" ${!enabled || !n.available ? "disabled" : ""}>${t.removeFabric}</button>`}</span></li>`,
    )
    .join("")}</ul><div class="actions">${share}</div>`;
}

async function loadFabrics(nodeId: number) {
  fabricsByNode.set(nodeId, { loading: true });
  renderPanel();
  try {
    const res = await fetch(`api/nodes/${nodeId}/fabrics`);
    const body = await res.json();
    fabricsByNode.set(nodeId, res.ok ? { list: body } : { error: body.error ?? t.failed });
  } catch (e) {
    fabricsByNode.set(nodeId, { error: (e as Error).message });
  }
  renderPanel();
}

/** Removing a fabric: explain, then require the device name before the button works */
function askRemoveFabric(n: N, f: FabricInfo) {
  dialog.innerHTML = `
    <form method="dialog">
      <h2>${t.removeFabricTitle} – ${esc(n.name)}</h2>
      <p>${esc(t.removeFabricText(n.name, `${fabricName(f)} (${t.fabricIndex} ${f.index})`))}</p>
      <input name="confirm" autocomplete="off" placeholder="${esc(t.typeName(n.name))}" />
      <div class="buttons">
        <button class="btn" value="cancel" formnovalidate>${t.cancel}</button>
        <button class="btn danger" value="ok" disabled>${t.removeFabric}</button>
      </div>
    </form>`;
  const input = dialog.querySelector("input")!;
  const ok = dialog.querySelector<HTMLButtonElement>('button[value="ok"]')!;
  input.addEventListener("input", () => (ok.disabled = input.value.trim() !== n.name));
  dialog.onclose = async () => {
    if (dialog.returnValue !== "ok" || input.value.trim() !== n.name) return;
    await runAction({ action: "remove_fabric", nodeId: n.matterNodeId!, fabricIndex: f.index, confirm: input.value.trim() });
    void loadFabrics(n.matterNodeId!);
  };
  dialog.returnValue = "";
  dialog.showModal();
  input.focus();
}

/** Removing an old device from the Matter server: explain, then require its name */
function askConfirm(title: string, text: string, then: () => void) {
  dialog.innerHTML = `
    <form method="dialog">
      <h2>${esc(title)}</h2>
      <p>${esc(text)}</p>
      <div class="buttons">
        <button class="btn" value="cancel">${t.cancel}</button>
        <button class="btn primary" value="ok">${esc(title)}</button>
      </div>
    </form>`;
  dialog.onclose = () => dialog.returnValue === "ok" && then();
  dialog.returnValue = "";
  dialog.showModal();
}

function askRemoveNode(nodeId: number, name: string, newName: string) {
  dialog.innerHTML = `
    <form method="dialog">
      <h2>${t.removeNode} – ${esc(name)}</h2>
      <p>${esc(t.removeNodeText(name, newName))}</p>
      <input name="confirm" autocomplete="off" placeholder="${esc(t.typeName(name))}" />
      <div class="buttons">
        <button class="btn" value="cancel" formnovalidate>${t.cancel}</button>
        <button class="btn danger" value="ok" disabled>${t.removeNode}</button>
      </div>
    </form>`;
  const input = dialog.querySelector("input")!;
  const ok = dialog.querySelector<HTMLButtonElement>('button[value="ok"]')!;
  input.addEventListener("input", () => (ok.disabled = input.value.trim() !== name));
  dialog.onclose = () => {
    if (dialog.returnValue !== "ok" || input.value.trim() !== name) return;
    void runAction({ action: "remove_node", nodeId, confirm: input.value.trim() });
  };
  dialog.returnValue = "";
  dialog.showModal();
  input.focus();
}

/** Show the setup code of an opened window with a countdown */
function showWindow(n: N, w: CommissioningWindow) {
  dialog.innerHTML = `
    <form method="dialog">
      <h2>${t.windowTitle} – ${esc(n.name)}</h2>
      <p>${t.windowText} <b id="countdown"></b>.</p>
      ${w.manualCode ? `<div class="code">${esc(w.manualCode.replace(/^(\d{4})(\d{3})(\d{4})$/, "$1-$2-$3"))}</div>` : ""}
      ${w.qrCode ? `<div class="qr">${renderSVG(w.qrCode, { border: 0 })}</div>` : ""}
      <div class="buttons"><button class="btn primary" value="ok">OK</button></div>
    </form>`;
  const out = dialog.querySelector("#countdown")!;
  const tick = () => {
    const left = Math.max(0, Math.round((w.until - Date.now()) / 1000));
    out.textContent = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}`;
    if (!left) {
      clearInterval(timer);
      dialog.querySelector(".qr")?.remove();
      dialog.querySelector(".code")?.remove();
      dialog.querySelector("p")!.textContent = t.windowClosed;
    }
  };
  const timer = setInterval(tick, 1000);
  tick();
  dialog.onclose = () => clearInterval(timer);
  dialog.returnValue = "";
  dialog.showModal();
}

const dialog = document.getElementById("dialog") as HTMLDialogElement;

/** Explain what an action does and run it once confirmed */
function askAction(n: N, action: ActionName) {
  const text = {
    identify: t.identifyText(n.name),
    rename: t.renameText,
    interview: t.interviewText(n.name),
    ping: t.pingText(n.name),
    open_window: t.openWindowText(n.name),
    remove_fabric: "",
    remove_node: "",
    commission: "",
  }[action];
  dialog.innerHTML = `
    <form method="dialog">
      <h2>${actionLabel(action)} – ${esc(n.name)}</h2>
      <p>${esc(text)}</p>
      ${action === "rename" ? `<input name="label" maxlength="32" required value="${esc(n.device?.label || n.name)}" />` : ""}
      <div class="buttons">
        <button class="btn" value="cancel" formnovalidate>${t.cancel}</button>
        <button class="btn primary" value="ok">${t.confirm}</button>
      </div>
    </form>`;
  const input = dialog.querySelector("input");
  dialog.onclose = () => {
    if (dialog.returnValue !== "ok") return;
    void runAction({
      action,
      nodeId: n.matterNodeId!,
      label: input?.value,
      seconds: action === "identify" ? 10 : action === "open_window" ? 300 : undefined,
    }).then((r) => r?.window && showWindow(n, r.window));
  };
  dialog.returnValue = "";
  dialog.showModal();
  input?.select();
}

async function runAction(body: {
  action: ActionName;
  nodeId: number;
  label?: string;
  seconds?: number;
  fabricIndex?: number;
  confirm?: string;
}): Promise<(ActionRecord & { window?: CommissioningWindow }) | undefined> {
  const r = await request("POST", "api/actions", body);
  if (r.ok) toast(`${actionLabel(body.action)}: ${t.done}${r.body.detail && body.action === "ping" ? ` (${r.body.detail})` : ""}`, true);
  else toast(`${actionLabel(body.action)}: ${r.error}`, false);
  return r.ok ? r.body : undefined;
}

/** Ask the server for a change. Never throws: without an answer there is a text saying so. */
async function request(method: "POST" | "DELETE", url: string, body: object = {}): Promise<{ ok: true; body: any } | { ok: false; error: string }> {
  try {
    const res = await fetch(url, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const answer = await res.json().catch(() => undefined);
    if (res.ok) return { ok: true, body: answer ?? {} };
    return { ok: false, error: t.reasons[answer?.reason] ?? answer?.error ?? `${t.failed} (HTTP ${res.status})` };
  } catch {
    return { ok: false, error: t.noAnswer };
  }
}

/** A change made with a button: it is off meanwhile and comes back if the change failed, with a message */
async function change(button: HTMLButtonElement | null, method: "POST" | "DELETE", url: string, body?: object): Promise<boolean> {
  if (button) button.disabled = true;
  const r = await request(method, url, body);
  if (!r.ok) {
    if (button) button.disabled = false;
    toast(r.error, false);
  }
  return r.ok;
}

function toast(text: string, ok: boolean) {
  const el = document.createElement("div");
  el.className = `toast ${ok ? "ok" : "err"}`;
  el.textContent = text;
  document.getElementById("toasts")!.append(el);
  setTimeout(() => el.remove(), 6000);
}

function onAction(record: ActionRecord) {
  const i = actionLog.findIndex((a) => a.id === record.id);
  if (i >= 0) actionLog[i] = record;
  else actionLog.unshift(record);
  // the diagnosis has buttons for actions, too
  if (selected ? nodesById.get(selected)?.matterNodeId === record.matterNodeId : healthView) renderPanel();
}

// Clicking a device in a list selects it
for (const id of ["panel", "summary"])
  document.getElementById(id)!.addEventListener("click", (e) => {
    const li = (e.target as HTMLElement).closest("li[data-id]") as HTMLElement | null;
    if (li) select(li.dataset.id, true);
  });

// Whatever hangs below the bar follows its height
new ResizeObserver(() => document.documentElement.style.setProperty("--bar", `${Math.round(bar.getBoundingClientRect().bottom)}px`)).observe(bar);

/** Only what is on the screen gets explained */
function legendItems(): string {
  const item = (cls: string, c: string, label: string) => `<span><i class="${cls}" style="color:${c}"></i>${label}</span>`;
  const colors = new Set([...nodesById.values()].map(nodeColor));
  const dots: [string, string][] = [
    [C.border_router, t.kinds.border_router],
    [C.router, t.roles.router],
    [C.device, t.roles.end_device],
    [C.sleepy, t.roles.sleepy_end_device],
    [C.other, t.legendOther],
    [C.poor, t.unavailable],
  ];
  return [
    ...dots.filter(([c]) => colors.has(c)).map(([c, label]) => item("dot", c, label)),
    [...nodesById.values()].some((n) => n.role === "leader") ? item("ring", "#ffffff", t.roles.leader) : "",
    problemMarkers.size ? item("ring", C.fair, t.legendProblem) : "",
    item("", C.good, t.legendGood),
    item("", C.fair, t.legendFair),
    item("", C.poor, t.legendPoor),
    item("", C.child, t.legendChild),
  ].join("");
}

function renderLegend() {
  const html = `${legendItems()}<span class="hint">${t.focusHint}</span>`;
  const box = document.getElementById("legend")!;
  if (box.dataset.html !== html) box.innerHTML = box.dataset.html = html;
}

// Search: hits stand out in the mesh while typing and are listed below the field
const search = document.getElementById("search") as HTMLInputElement;
const results = document.getElementById("search-results")!;
document.querySelector(".search-icon")!.innerHTML = icons.search;
search.placeholder = t.search;
let searchList: N[] = [];
let searchIndex = 0;

function findDevices(query: string): N[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const score = (n: N) => {
    const name = n.name.toLowerCase();
    if (name === q) return 0;
    if (name.startsWith(q)) return 1;
    if (name.includes(q)) return 2;
    if (n.area?.toLowerCase().includes(q)) return 3;
    if ([n.vendor, n.model, t.roles[n.role], n.extAddress].some((x) => x?.toLowerCase().includes(q))) return 4;
    if (n.matterNodeId != null && String(n.matterNodeId) === q) return 4;
    return -1;
  };
  return [...nodesById.values()]
    .map((n) => [n, score(n)] as const)
    .filter(([, s]) => s >= 0)
    .sort((a, b) => a[1] - b[1] || a[0].name.localeCompare(b[0].name, lang))
    .map(([n]) => n);
}

function runSearch() {
  searchList = findDevices(search.value);
  searchIndex = 0;
  searchHits = search.value.trim() ? new Set(searchList.map((n) => n.id)) : undefined;
  refreshStyles();
  renderResults();
}

function renderResults() {
  if (!searchHits) {
    results.hidden = true;
    return;
  }
  results.hidden = false;
  results.innerHTML = searchList.length
    ? `<div class="count">${esc(t.searchHits(searchList.length))}</div>` +
      searchList
        .map(
          (n, i) => `<button type="button" class="hit${i === searchIndex ? " active" : ""}" data-id="${esc(n.id)}">
            <span class="dot" style="background:${nodeColor(n)}"></span>
            <span class="name">${esc(n.name)}</span>
            <span class="meta">${esc([n.area, t.roles[n.role], n.available ? "" : t.offline].filter(Boolean).join(" · "))}</span>
          </button>`,
        )
        .join("")
    : `<div class="count">${t.searchNone}</div>`;
  results.querySelector(".hit.active")?.scrollIntoView({ block: "nearest" });
}

function pickResult(n: N | undefined) {
  if (!n) return;
  clearSearch();
  search.blur();
  select(n.id, true);
}

function clearSearch() {
  search.value = "";
  searchHits = undefined;
  searchList = [];
  results.hidden = true;
  refreshStyles();
}

search.addEventListener("input", runSearch);
search.addEventListener("blur", () => (results.hidden = true));
search.addEventListener("focus", () => search.value.trim() && runSearch());
search.addEventListener("keydown", (e) => {
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    if (!searchList.length) return;
    searchIndex = (searchIndex + (e.key === "ArrowDown" ? 1 : searchList.length - 1)) % searchList.length;
    renderResults();
  } else if (e.key === "Enter") pickResult(searchList[searchIndex]);
  else if (e.key === "Escape") {
    e.stopPropagation();
    clearSearch();
    search.blur();
  }
});
// mousedown, so the pick happens before the field loses focus
results.addEventListener("mousedown", (e) => {
  const b = (e.target as HTMLElement).closest<HTMLButtonElement>(".hit");
  if (!b) return;
  e.preventDefault();
  pickResult(nodesById.get(b.dataset.id!));
});
addEventListener("keydown", (e) => {
  // shortcuts of the browser, and keys that belong to whatever is being typed into
  if (dialog.open || e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
  if (isTyping(document.activeElement)) {
    if (e.key === "Escape") (document.activeElement as HTMLElement).blur();
    return;
  }
  if (e.key === "Escape") {
    if (focusRoot) setFocus(undefined);
    else select(undefined);
  }
  if (e.key.toLowerCase() === "e") setExploded(!exploded);
  if (e.key === "/") {
    e.preventDefault();
    search.focus();
  }
});

// ---------- History and comparisons ----------

const markerLabel = (m: Marker) => {
  if (!m.auto) return m.label;
  const [type, detail = ""] = m.label.split(":");
  return t.autoMarker(type, detail.replaceAll(">", " → "));
};

/** Frame error trend of one link, from the device history if it is loaded */
function linkSpark(id: string, other: string) {
  const h = historyCache.get(id)?.data.links[other];
  return h ? sparkline(h.slice(-48).map((p) => p.fer), C.device) : "";
}

async function fillCharts(n: N) {
  const box = document.getElementById("charts");
  if (!box) return;
  const cached = historyCache.get(n.id);
  const draw = (data: DeviceHistory) => {
    const el = document.getElementById("charts");
    if (!el || selected !== n.id) return;
    const to = Date.now();
    // the axis starts with the first value when there is less than a day of history
    const first = data.series[0]?.at ?? to;
    const from = Math.max(to - 24 * 3600_000, first - 5 * 60_000);
    const ms = [...markers.map((m) => ({ at: m.at, label: markerLabel(m) })), ...(data.replaced ?? []).map((r) => ({ at: r.at, label: t.replacedMarker(r.name) }))];
    const opts = { from, to, markers: ms, locale: lang };
    const series = data.series;
    if (series.filter((p) => p.fer != null || p.traffic != null).length < 2) {
      el.innerHTML = `<div class="muted small" style="margin-bottom:18px">${t.noHistory}</div>`;
      return;
    }
    const pct = (v: number) => `${(v * 100).toFixed(v < 0.1 ? 1 : 0)} %`;
    el.replaceChildren(
      lineChart(series.map((p) => ({ at: p.at, v: p.fer })), { ...opts, title: t.chartFer, format: pct, color: C.router, min: 0, minSpan: 0.1 }),
      lineChart(series.map((p) => ({ at: p.at, v: p.rssi })), { ...opts, title: t.chartRssi, format: (v) => `${Math.round(v)} dBm`, color: C.device, minSpan: 10 }),
      ...(series.some((p) => p.traffic != null)
        ? [lineChart(series.map((p) => ({ at: p.at, v: p.traffic })), { ...opts, title: t.chartTraffic, format: (v) => t.perMinute(v), color: C.border_router, min: 0, minSpan: 5 })]
        : []),
    );
  };
  if (cached) draw(cached.data);
  else box.innerHTML = `<div class="spinner small-spinner"></div>`;
  if (cached && Date.now() - cached.at < 60_000) return;
  try {
    const res = await fetch(`api/history/device/${encodeURIComponent(n.id)}?hours=24`);
    if (!res.ok) return;
    const data = (await res.json()) as DeviceHistory;
    historyCache.set(n.id, { at: Date.now(), data });
    // link sparklines need the history too: redraw the panel once
    if (!cached && selected === n.id) renderPanel();
    else draw(data);
  } catch {
    // keep what is shown
  }
}

function askMarker() {
  dialog.innerHTML = `
    <form method="dialog">
      <h2>${t.markTitle}</h2>
      <p>${t.markText}</p>
      <input name="label" maxlength="80" required autocomplete="off" placeholder="${esc(t.markPlaceholder)}" />
      <div class="buttons">
        <button class="btn" value="cancel" formnovalidate>${t.cancel}</button>
        <button class="btn primary" value="ok">${icons.flag}${t.markSave}</button>
      </div>
    </form>`;
  const input = dialog.querySelector("input")!;
  dialog.onclose = async () => {
    if (dialog.returnValue !== "ok" || !input.value.trim()) return;
    const label = input.value.trim();
    if (await change(null, "POST", "api/markers", { label })) toast(`${t.markSave}: ${label}`, true);
  };
  dialog.returnValue = "";
  dialog.showModal();
  input.focus();
}

const markBtn = document.getElementById("mark") as HTMLButtonElement;
markBtn.innerHTML = `${icons.flag}<span>${t.mark}</span>`;
markBtn.title = t.mark;
markBtn.addEventListener("click", askMarker);

/** The "Changes" section of the diagnosis: markers with their before/after comparison */
function changesSection() {
  if (!markers.length) return `<h3 style="margin-top:20px">${t.changesTitle}</h3><div class="muted small" style="margin-bottom:18px">${t.noChanges}</div>`;
  return `<h3 style="margin-top:20px">${t.changesTitle}</h3><ul class="changes">${markers
    .slice(0, 12)
    .map((m) => {
      const c = comparisons.get(m.id);
      return `<li>
        <div class="change-head"><time>${esc(new Date(m.at).toLocaleString(lang, { weekday: "short", hour: "2-digit", minute: "2-digit" }))}</time>
          <span class="${m.auto ? "muted" : ""}">${esc(markerLabel(m))}</span>
          <span class="change-actions">
            <button class="btn small" data-compare="${m.id}">${t.compareBtn}</button>
            ${m.auto || !writable() ? "" : `<button class="close" data-unmark="${m.id}" title="${t.remove}" aria-label="${t.remove}">${icons.close}</button>`}
          </span></div>
        ${c ? comparisonView(c) : ""}
      </li>`;
    })
    .join("")}</ul>`;
}

function comparisonView(c: Comparison | "loading" | { error: string }) {
  if (c === "loading") return `<div class="spinner small-spinner"></div>`;
  if ("error" in c) return `<div class="note err small">${esc(c.error)}</div>`;
  const h = Math.round(c.windowMs / 3600_000);
  const m = c.mesh;
  if (!m.samplesBefore) return `<div class="note small">${t.noBefore}</div>`;
  if (m.samplesAfter < 2) return `<div class="note small">${t.tooEarly}</div>`;
  const pct = (v?: number) => (v == null ? "–" : `${(v * 100).toFixed(1)} %`);
  // lower is better for all three measures
  const delta = (b: number | undefined, a: number | undefined, isPct: boolean) => {
    if (b == null || a == null) return "";
    const d = a - b;
    if (Math.abs(d) < (isPct ? 0.002 : 0.5)) return `<span class="delta same">±0</span>`;
    const txt = isPct ? `${d > 0 ? "+" : "−"}${Math.abs(d * 100).toFixed(1)} pp` : `${d > 0 ? "+" : "−"}${Math.abs(d)}`;
    return `<span class="delta ${d < 0 ? "better" : "worse"}">${d < 0 ? "▼" : "▲"} ${txt}</span>`;
  };
  const tile = (label: string, b: string, a: string, d: string) => `<div class="cmp-tile"><span>${label}</span><b>${b} → ${a}</b>${d}</div>`;
  const name = (id: string) => esc(nodesById.get(id)?.name ?? id);
  const better = c.devices.filter((x) => x.after < x.before - 0.02).slice(0, 4);
  const worse = c.devices.filter((x) => x.after > x.before + 0.02).slice(-3).reverse();
  const row = (x: { id: string; before: number; after: number }) =>
    `<li ${pick(x.id)}><span class="name">${name(x.id)}</span><span class="val">${pct(x.before)} → ${pct(x.after)}</span></li>`;
  return `<div class="comparison">
    <div class="muted small">${t.compareWindow(h)}</div>
    <div class="cmp-tiles">
      ${tile(t.meshFer, pct(m.ferBefore), pct(m.ferAfter), delta(m.ferBefore, m.ferAfter, true))}
      ${tile(t.outages, String(m.offlineBefore), String(m.offlineAfter), delta(m.offlineBefore, m.offlineAfter, false))}
      ${tile(t.restartsW, String(m.restartsBefore), String(m.restartsAfter), delta(m.restartsBefore, m.restartsAfter, false))}
    </div>
    ${better.length ? `<div class="small muted">${t.improved}</div><ul class="rows">${better.map(row).join("")}</ul>` : ""}
    ${worse.length ? `<div class="small muted">${t.worsened}</div><ul class="rows">${worse.map(row).join("")}</ul>` : ""}
  </div>`;
}

async function loadComparison(id: number) {
  comparisons.set(id, "loading");
  renderPanel();
  try {
    const res = await fetch(`api/compare/${id}?hours=3`);
    const body = await res.json();
    comparisons.set(id, res.ok ? body : { error: body.error ?? t.failed });
  } catch (e) {
    comparisons.set(id, { error: (e as Error).message });
  }
  renderPanel();
}

// ---------- Announced changes ----------

const pendingChip = document.getElementById("pending")!;
animate(() => {
  const p = health?.pending;
  pendingChip.hidden = !p;
  if (!p) return;
  const left = Math.round((p.at - Date.now()) / 1000);
  const text =
    left > 0 ? t.switchIn(String(p.channel ?? "?"), `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}`) : t.switchNow(String(p.channel ?? "?"));
  if (pendingChip.dataset.text !== text) {
    pendingChip.dataset.text = text;
    pendingChip.innerHTML = `${icons.refresh}<span>${esc(text)}</span>`;
  }
});

// ---------- About ----------

async function openAbout() {
  let a: { version: string; repository: string; license: string } | undefined;
  try {
    a = await (await fetch("api/about")).json();
  } catch {
    // shown without links
  }
  const repo = a?.repository ?? "";
  const ms = status?.matterServer;
  const br = status?.borderRouter;
  const link = (href: string, text: string) => (href ? `<a href="${esc(href)}" target="_blank" rel="noopener">${esc(text)}</a>` : esc(text));
  dialog.innerHTML = `
    <form method="dialog" class="about">
      <div class="about-logo">${document.querySelector(".brand svg")!.outerHTML}</div>
      <h2>Thread<b>Flow</b></h2>
      <p class="tagline">${t.tagline}</p>
      <dl>
        <dt>${t.version}</dt><dd>${a ? link(repo ? `${repo}/releases` : "", `v${a.version}`) : "–"}</dd>
        <dt>${t.source}</dt><dd>${repo ? link(repo, repo.replace(/^https:\/\//, "")) : "–"}</dd>
        <dt>${t.license}</dt><dd>${a ? link(repo ? `${repo}/blob/main/LICENSE` : "", a.license) : "–"}</dd>
        <dt>${t.matterServer}</dt><dd class="small">${esc(ms?.connected ? (ms.version ?? t.connected) : t.notConnected)}</dd>
        <dt>${t.borderRouter}</dt><dd class="small">${esc(br?.connected ? (br.url ?? t.connected) : t.notConnected)}</dd>
      </dl>
      <div class="buttons"><button class="btn primary" value="ok">OK</button></div>
    </form>`;
  dialog.onclose = null;
  dialog.returnValue = "";
  dialog.showModal();
}

document.getElementById("brand")!.addEventListener("click", () => void openAbout());

// ---------- Diagnosis ----------

const scoreColor = (s: number) => (s >= 85 ? C.good : s >= 60 ? C.fair : C.poor);
const scoreWord = (s: number) => t.scoreWords[s >= 95 ? 3 : s >= 85 ? 2 : s >= 60 ? 1 : 0];

/** A ring that fills with the score */
function ring(score: number, size: number, stroke: number) {
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const col = scoreColor(score);
  return `<svg class="ring" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" style="filter:drop-shadow(0 0 4px ${col})" aria-hidden="true">
    <circle cx="${size / 2}" cy="${size / 2}" r="${r}" fill="none" stroke="rgba(255,255,255,.08)" stroke-width="${stroke}"/>
    <circle cx="${size / 2}" cy="${size / 2}" r="${r}" fill="none" stroke="${col}" stroke-width="${stroke}" stroke-linecap="round"
      stroke-dasharray="${(c * score) / 100} ${c}" transform="rotate(-90 ${size / 2} ${size / 2})"/>
  </svg>`;
}

// ---------- Known problems: a device that is already dealt with (e.g. will be replaced) ----------

/** Release notes link, naming the site it leads to */
const notesLink = (u: { notes?: string }) => {
  if (!u.notes || !/^https:\/\//.test(u.notes)) return "";
  let host: string;
  try {
    host = new URL(u.notes).host;
  } catch {
    return "";
  }
  return ` · <a href="${esc(u.notes)}" target="_blank" rel="noopener noreferrer">${t.releaseNotes}</a> <span class="muted">(${esc(host)})</span>`;
};

/**
 * Firmware: installed version, then each channel on its own line, official and beta (test net), with
 * where the information comes from. "Current" is only claimed when the product is listed at all.
 */
function firmwareSection(d: NonNullable<GraphNode["device"]>) {
  const listed = d.firmwareListed;
  if (!listed) return "";
  const channel = (label: string, isListed: boolean | undefined, u: { version: string; notes?: string } | undefined, beta: boolean) => {
    const state =
      isListed === undefined
        ? `<span class="muted">${t.fwChecking}</span>`
        : !isListed
          ? `<span class="muted">${beta ? t.fwNoBeta : listed.registered ? t.fwOwnChannel : t.fwNotListed}</span>`
          : u
            ? `<span class="fw-new${beta ? " beta" : ""}">${esc(u.version)} ${beta ? t.fwBetaAvailable : t.fwAvailable}</span>${notesLink(u)}`
            : beta
              ? `<span class="muted">${t.fwNoBeta}</span>`
              : `<span class="fw-ok">✓ ${t.fwCurrent}</span>`;
    return `<dt>${label}</dt><dd>${state}</dd>`;
  };
  return `
    <h3>${t.firmware}</h3>
    <dl>
      <dt>${t.fwInstalled}</dt><dd>${esc(d.softwareVersion ?? "–")}</dd>
      ${channel(t.fwOfficial, listed.main, d.update, false)}
      ${listed.test !== undefined || d.betaUpdate ? channel(t.fwBeta, listed.test, d.betaUpdate, true) : ""}
    </dl>
    <p class="muted small fw-source">${t.fwSource}</p>`;
}

/** The own border router: its software and the radio's firmware against the vendor's releases */
function radioSection(n: N) {
  const r = n.radio;
  if (!r) return "";
  const installed = r.rcp?.match(/\/(\d+(?:\.\d+)+)/)?.[1];
  const badge =
    r.channel === "stable"
      ? `<span class="fw-ok">✓ ${t.radioStable}</span>`
      : r.channel === "beta"
        ? `<span class="fw-new beta">${t.radioBeta}</span>`
        : r.channel === "older"
          ? `<span class="fw-new">${t.radioOlder}</span>`
          : "";
  const release = (v?: { version: string; url: string }) =>
    v
      ? `${esc(v.version)}${installed === v.version ? ` <span class="muted">(${t.fwInstalled.toLowerCase()})</span>` : ""}${
          /^https:\/\//.test(v.url) ? ` · <a href="${esc(v.url)}" target="_blank" rel="noopener noreferrer">GitHub</a>` : ""
        }`
      : "";
  return `
    <h3>${t.borderRouterSoftware}</h3>
    <dl>
      <dt>OpenThread</dt><dd>${esc(r.otbr)}</dd>
      ${r.rcp ? `<dt>${t.radioChip}${r.stick ? ` (${esc(r.stick)})` : ""}</dt><dd>${esc(installed ?? r.rcp)} ${badge}</dd>` : ""}
      ${r.stable ? `<dt>${t.radioStableRelease}</dt><dd>${release(r.stable)}</dd>` : ""}
      ${r.beta ? `<dt>${t.fwBeta.replace(/ \(.*\)/, "")}</dt><dd>${release(r.beta)}</dd>` : ""}
    </dl>
    <p class="muted small fw-source">${esc(t.radioSource(new Date(r.at).toLocaleString(lang, { dateStyle: "medium", timeStyle: "short" }), r.stick ? "Nabu Casa" : ""))}</p>`;
}

/** The devices this one took the place of; a wrong guess can be undone */
function replacesSection(n: N) {
  if (!n.replaces?.length) return "";
  const date = (at: number) => new Date(at).toLocaleDateString(lang, { dateStyle: "medium" });
  return n.replaces
    .map(
      (r, i) => `<div class="note small"><b>${t.replacesTitle}:</b> ${esc(r.name)} · ${esc(date(r.at))}<br><span class="muted">${esc(t.replacesHow(r.how))}</span>${
        i === 0 && writable() ? `<button class="btn small" data-undo-replacement="${esc(r.id)}">${t.replacesUndo}</button>` : ""
      }</div>`,
    )
    .join("");
}

function bindReplaces(panel: HTMLElement) {
  panel.querySelectorAll<HTMLButtonElement>("[data-undo-replacement]").forEach((b) =>
    b.addEventListener("click", async () => {
      if (await change(b, "DELETE", `api/replacements/${encodeURIComponent(b.dataset.undoReplacement!)}`)) toast(t.replacesUndo, true);
    }),
  );
}

function knownSection(n: N) {
  if (n.known)
    return `<div class="note known small"><b>${t.knownTitle}:</b> ${esc(n.known.reason)}${
      n.known.until ? ` · ${esc(t.knownUntil(new Date(n.known.until).toLocaleDateString(lang, { dateStyle: "medium" })))}` : ""
    }${writable() ? `<button class="btn small" id="known-clear">${t.knownClear}</button>` : ""}</div>`;
  return `<form class="known-form" id="known-form" hidden>
    <p class="muted small">${t.knownHint}</p>
    <input name="reason" maxlength="80" value="${esc(t.knownDefault)}" aria-label="${t.knownReason}">
    <select name="days" aria-label="${t.knownFor}">
      ${[0, 7, 30, 90].map((d) => `<option value="${d}" ${d === 30 ? "selected" : ""}>${esc(t.knownDays(d))}</option>`).join("")}
    </select>
    <button class="btn small primary">${t.save}</button>
  </form>`;
}

function bindKnown(panel: HTMLElement, n: N) {
  const url = `api/known/${encodeURIComponent(n.id)}`;
  const form = panel.querySelector<HTMLFormElement>("#known-form");
  panel.querySelector("#known-btn")?.addEventListener("click", () => {
    if (!form) return;
    form.hidden = !form.hidden;
    if (!form.hidden) form.querySelector("input")?.select();
  });
  form?.addEventListener("submit", (e) => {
    e.preventDefault();
    const data = new FormData(form);
    const reason = String(data.get("reason") ?? "").trim();
    if (!reason) return;
    // done typing: the panel may be drawn again
    (document.activeElement as HTMLElement | null)?.blur();
    void change(form.querySelector("button"), "POST", url, { reason, days: Number(data.get("days")) });
  });
  panel.querySelector<HTMLButtonElement>("#known-clear")?.addEventListener("click", (e) => void change(e.currentTarget as HTMLButtonElement, "DELETE", url));
}

function renderHealthButton() {
  const btn = document.getElementById("health") as HTMLButtonElement;
  btn.hidden = !health;
  if (!health) return;
  const counts = { critical: 0, warning: 0, info: 0 };
  for (const f of health.findings) if (!f.known) counts[f.severity]++;
  btn.innerHTML = `${ring(health.score, 30, 3.5)}<b style="color:${scoreColor(health.score)}">${health.score}</b>
    <span>${t.diagnosis}</span>${counts.critical + counts.warning ? `<i class="count ${counts.critical ? "crit" : "warn"}">${counts.critical + counts.warning}</i>` : ""}`;
  btn.title = `${t.healthScore}: ${health.score} – ${scoreWord(health.score)}`;
}

function openHealth() {
  setOverview(false);
  selected = undefined;
  networkView = undefined;
  healthView = true;
  focusSet = new Set();
  refreshStyles();
  renderPanel();
}

const nodeChip = (id: string) => {
  const n = nodesById.get(id);
  return n ? `<button class="chip-node" data-id="${esc(id)}"><span class="dot" style="background:${nodeColor(n)}"></span>${esc(n.name)}</button>` : "";
};

function findingCard(f: Finding, i: number) {
  const a = adviceFor(f.code);
  const p = f.params ?? {};
  const chips = f.nodes.slice(0, 12).map(nodeChip).join("");
  const reviving = actionLog.some((r) => r.pending && r.matterNodeId === f.action?.matterNodeId);
  return `<article class="finding ${f.severity}${f.known ? " known" : ""}">
    <header><span class="sev">${t.severity[f.severity]}</span><h4>${esc(a.title(p))}</h4></header>
    <p>${esc(a.why(p))}</p>
    ${chips ? `<div class="chips">${chips}${f.nodes.length > 12 ? `<span class="muted small">+${f.nodes.length - 12}</span>` : ""}</div>` : ""}
    <details data-key="${esc(`${f.code}|${f.nodes[0] ?? ""}`)}" ${f.severity === "critical" && !f.known ? "open" : ""}><summary>${t.whatToDo}</summary><ol>${a.steps(p).map((s) => `<li>${esc(s)}</li>`).join("")}</ol></details>
    <div class="actions" style="margin:0">
      ${f.action?.type === "interview" && writable() ? `<button class="btn small primary" data-revive="${f.action.matterNodeId}" ${reviving ? "disabled" : ""}>${reviving ? t.running : `${icons.refresh}${t.reconnect}`}</button>` : ""}
      ${f.action?.type === "remove_node" && writable() ? `<button class="btn small danger" data-remove-node="${i}">${t.removeNode}</button>` : ""}
      ${f.nodes.length ? `<button class="btn small" data-show="${i}">${icons.radar}${t.showInMesh}</button>` : ""}
      ${f.key && writable() ? `<button class="btn small" data-dismiss="${i}">${f.dismissed ? t.noteRestore : t.noteDone}</button>` : ""}
      ${f.code === "single_point" || f.code === "single_border_router" ? `<button class="btn small" data-simulate="${esc(f.nodes[0] ?? "")}">${icons.alert}${t.whatIfSimulate}</button>` : ""}
    </div>
  </article>`;
}

function renderHealth(panel: HTMLElement) {
  panel.hidden = false;
  const h = health;
  const when = (at: number) => new Date(at).toLocaleString(lang, { dateStyle: "medium", timeStyle: "short" });
  const head = `<header><div><h2>${t.diagnosis}</h2><div class="sub">${h?.observedSince ? esc(t.observedSince(when(h.observedSince))) : ""}</div></div>
    <button class="close" title="${t.close}" aria-label="${t.close}">${icons.close}</button></header>`;
  if (!h) {
    panel.innerHTML = head + `<div class="spinner"></div>`;
  } else {
    const ev = h.events.slice(0, 40);
    // events of a device that was swapped out are about the old hardware, not the device there now
    const replacedIds = new Set([...nodesById.values()].flatMap((n) => (n.replaces ?? []).map((r) => r.id)));
    // keep the index into h.findings: the buttons refer to it
    const indexed = h.findings.map((f, i) => [f, i] as const);
    const active = indexed.filter(([f]) => !f.known);
    const known = indexed.filter(([f]) => f.known);
    panel.innerHTML = `${head}
      <div class="score-hero">
        ${ring(h.score, 96, 8)}
        <div><b style="color:${scoreColor(h.score)}">${h.score}</b><span>${esc(scoreWord(h.score))}</span></div>
      </div>
      ${h.persistent ? "" : `<div class="note warn small">${t.notPersistent}</div>`}
      ${h.incomplete ? `<div class="note small">${t.healthIncomplete}</div>` : ""}
      ${
        writable() || h.acknowledgedAt
          ? `<div class="ack">
        ${h.acknowledgedAt ? `<span class="muted small">${esc(t.acknowledgedSince(when(h.acknowledgedAt)))}</span>${writable() ? `<button class="btn small" id="unack">${t.unacknowledge}</button>` : ""}` : `<span class="muted small">${t.acknowledgeHint}</span>`}
        ${writable() ? `<button class="btn small primary" id="ack">${icons.flag}${t.acknowledge}</button>` : ""}
      </div>`
          : ""
      }
      <h3>${t.findings_} (${active.length})</h3>
      ${active.length ? active.map(([f, i]) => findingCard(f, i)).join("") : `<div class="note ok">${t.allGood}</div>`}
      ${known.length ? `<h3 style="margin-top:20px">${t.knownOrDone} (${known.length})</h3>${known.map(([f, i]) => findingCard(f, i)).join("")}` : ""}
      ${changesSection()}
      <h3 style="margin-top:20px">${t.eventsTitle}</h3>
      ${
        ev.length
          ? `<ul class="timeline">${ev
              .map(
                (e) =>
                  `<li ${nodesById.has(e.id) ? pick(e.id) : ""}><time>${fmtTime(e.at)}</time><span>${e.id === "network" ? "" : `<b>${esc(nodesById.get(e.id)?.name ?? (replacedIds.has(e.id) ? t.oldDevice(e.name) : e.name))}</b> `}${esc(e.type === "replaced" && e.detail ? t.replacedEvent(e.detail) : (t.eventTypes[e.type] ?? e.type))}${
                    e.id === "network" && e.detail ? ` <span class="mono small">${esc(e.detail.replaceAll(">", " → "))}</span>` : ""
                  }</span></li>`,
              )
              .join("")}</ul>`
          : `<div class="muted small" style="margin-bottom:18px">${t.noEvents}</div>`
      }
      <h3 style="margin-top:20px">${t.passedTitle} (${h.passed.length})</h3>
      <div class="passed">${h.passed.map((c) => `<span>✓ ${esc(adviceFor(c).ok)}</span>`).join("")}</div>`;
  }
  panel.querySelector(".close")!.addEventListener("click", () => {
    healthView = false;
    panel.hidden = true;
  });
  panel.querySelectorAll<HTMLElement>(".chip-node, .timeline li[data-id]").forEach((el) =>
    el.addEventListener("click", () => {
      const id = el.dataset.id!;
      if (nodesById.has(id)) select(id, true);
    }),
  );
  panel.querySelector<HTMLButtonElement>("#ack")?.addEventListener("click", (e) => {
    const btn = e.currentTarget as HTMLButtonElement;
    askConfirm(t.acknowledge, t.acknowledgeConfirm, () => void change(btn, "POST", "api/health/acknowledge"));
  });
  panel.querySelector("#unack")?.addEventListener("click", (e) => void change(e.currentTarget as HTMLButtonElement, "DELETE", "api/health/acknowledge"));
  panel.querySelectorAll<HTMLButtonElement>("button[data-dismiss]").forEach((b) =>
    b.addEventListener("click", () => {
      const f = h!.findings[Number(b.dataset.dismiss)];
      void change(b, f.dismissed ? "DELETE" : "POST", "api/dismiss", { key: f.key });
    }),
  );
  panel.querySelectorAll<HTMLButtonElement>("button[data-simulate]").forEach((b) => b.addEventListener("click", () => toggleOutage(b.dataset.simulate!)));
  panel.querySelectorAll<HTMLButtonElement>("button[data-remove-node]").forEach((b) =>
    b.addEventListener("click", () => {
      const f = h!.findings[Number(b.dataset.removeNode)];
      askRemoveNode(f.action!.matterNodeId, String(f.params?.name ?? ""), String(f.params?.newName ?? ""));
    }),
  );
  panel.querySelectorAll<HTMLButtonElement>("button[data-revive]").forEach((b) =>
    b.addEventListener("click", () => {
      b.disabled = true;
      b.textContent = t.running;
      void runAction({ action: "interview", nodeId: Number(b.dataset.revive) });
    }),
  );
  panel.querySelectorAll<HTMLButtonElement>("button[data-compare]").forEach((b) =>
    b.addEventListener("click", () => {
      const id = Number(b.dataset.compare);
      if (comparisons.has(id)) {
        comparisons.delete(id);
        renderPanel();
      } else void loadComparison(id);
    }),
  );
  panel.querySelectorAll<HTMLButtonElement>("button[data-unmark]").forEach((b) =>
    b.addEventListener("click", () => void change(b, "DELETE", `api/markers/${b.dataset.unmark}`)),
  );
  panel.querySelectorAll<HTMLElement>(".comparison li[data-id]").forEach((el) =>
    el.addEventListener("click", () => nodesById.has(el.dataset.id!) && select(el.dataset.id!, true)),
  );
  panel.querySelectorAll<HTMLButtonElement>("button[data-show]").forEach((b) =>
    b.addEventListener("click", () => {
      const f = h!.findings[Number(b.dataset.show)];
      const first = f.nodes.find((id) => nodesById.has(id));
      if (!first) return;
      // focus on the affected device and its neighbours, keep the diagnosis open
      setFocus(first, 1, false);
    }),
  );
}

// Problem markers in the mesh: warning rings around affected devices, flickering links
const markerGeo = new THREE.TorusGeometry(1, 0.06, 6, 48);
const problemMarkers = new Map<string, THREE.Mesh>();
const problemLinks = new Map<string, THREE.Color>();

function updateMarkers() {
  const sev = new Map<string, "critical" | "warning" | "known">();
  const rank = { known: 0, warning: 1, critical: 2 };
  // links that are no longer affected get their own colour back
  for (const l of graph.links) if (problemLinks.has(`${l.source}|${l.target}`)) linkMaterials.get(linkKey(l))?.color.set(baseColor(l));
  problemLinks.clear();
  const sim = outage();
  if (sim) {
    for (const id of [...sim.cutOff, ...sim.strandedChildren]) sev.set(id, "critical");
    for (const id of sim.orphans) sev.set(id, "warning");
  }
  for (const f of sim ? [] : (health?.findings ?? [])) {
    if (f.severity === "info") continue;
    // known problems get a grey ring and leave their links alone
    const s = f.known ? "known" : f.severity;
    for (const id of f.nodes) if (rank[s] > rank[sev.get(id) ?? "known"] || !sev.has(id)) sev.set(id, s);
    if (!f.known) for (const [a, b] of f.links ?? []) problemLinks.set(`${a}|${b}`, new THREE.Color(f.severity === "critical" ? C.poor : C.fair));
  }
  for (const [id, m] of problemMarkers)
    if (sev.get(id) !== m.userData.sev || m.parent !== nodesById.get(id)?.__obj) {
      m.parent?.remove(m);
      (m.material as THREE.Material).dispose();
      problemMarkers.delete(id);
    }
  for (const [id, s] of sev) {
    const n = nodesById.get(id);
    if (!n?.__obj || problemMarkers.has(id)) continue;
    const m = new THREE.Mesh(
      markerGeo,
      new THREE.MeshBasicMaterial({ color: s === "critical" ? C.poor : s === "known" ? C.known : C.fair, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }),
    );
    m.userData = { base: nodeSize(n) * 2.6, sev: s };
    m.rotation.x = Math.PI / 2;
    n.__obj.add(m);
    problemMarkers.set(id, m);
  }
  renderLegend();
}

animate((t) => {
  for (const [id, m] of problemMarkers) {
    const p = calm ? 0.3 : (t * 0.8) % 1;
    m.scale.setScalar(m.userData.base * (1 + p * 0.9));
    (m.material as THREE.MeshBasicMaterial).opacity = 0.9 * (1 - p) * (nodesById.get(id)?.__fade ?? 1);
  }
  // flicker the affected links between their own colour and the warning colour
  const k = calm ? 1 : (Math.sin(t * 9) + 1) / 2;
  for (const l of graph.links) {
    const warn = problemLinks.get(`${l.source}|${l.target}`);
    const mat = linkMaterials.get(linkKey(l));
    if (warn && mat) mat.color.set(baseColor(l)).lerp(warn, k);
  }
});

document.getElementById("health")!.addEventListener("click", () => (healthView && !selected ? ((healthView = false), renderPanel(), (document.getElementById("panel")!.hidden = true)) : openHealth()));

// ---------- Network overview ----------

async function openNetwork() {
  setOverview(false);
  selected = undefined;
  focusSet = new Set();
  refreshStyles();
  healthView = false;
  networkView = { loading: true, info: networkView?.info };
  renderPanel();
  let view: typeof networkView;
  try {
    const [res, sp] = await Promise.all([fetch("api/network"), fetch("api/spectrum?hours=24").catch(() => undefined)]);
    view = res.ok ? { info: await res.json() } : { error: (await res.json()).error ?? t.failed };
    spectrum = sp?.ok ? await sp.json() : undefined;
  } catch {
    view = { error: t.noAnswer };
  }
  // closed or replaced by another view in the meantime
  if (!networkView) return;
  networkView = view;
  renderPanel();
}

/** Which routers the mesh would miss most; a click simulates the failure */
function criticalSection() {
  const list = criticalRouters(graph);
  if (!list.length) return "";
  return `<h3>${t.criticalRouters}</h3>
    <p class="muted small">${t.criticalHint}</p>
    <ul class="rows" style="margin-bottom:18px">${list
      .map(
        (r) => `<li class="link" data-simulate-row="${esc(r.id)}" role="button" tabindex="0"><span class="name">${esc(nodesById.get(r.id)?.name ?? r.id)}</span>
          <span class="val small">${[r.cutOff ? t.criticalCut(r.cutOff) : "", r.orphans ? t.criticalOrphans(r.orphans) : ""].filter(Boolean).join(" · ")}</span></li>`,
      )
      .join("")}</ul>`;
}

function renderNetwork(panel: HTMLElement) {
  panel.hidden = false;
  const v = networkView!;
  const n = v.info;
  const row = (k: string, val: unknown, cls = "") => (val == null || val === "" ? "" : `<dt>${k}</dt><dd class="${cls}">${esc(val)}</dd>`);
  const head = `<header><div><h2>${t.network}</h2><div class="sub">${esc(n?.dataset?.networkName ?? graph.networks[0]?.name ?? "")}</div></div>
    <button class="close" title="${t.close}" aria-label="${t.close}">${icons.close}</button></header>`;
  if (!n) {
    panel.innerHTML = head + (v.error ? `<div class="note err">${esc(v.error)}</div>` : `<div class="spinner"></div>`);
  } else {
    const main = n.partitions[0]?.id;
    const findings = [
      n.partitions.length > 1 ? t.split(n.partitions.length) : "",
      n.routers >= 28 ? t.nearLimit(n.routers) : "",
      n.omrPrefixes.length > 1 ? t.severalOmr(n.omrPrefixes.length) : "",
      n.omrPrefixes.length === 0 && n.routers ? t.noOmr : "",
    ].filter(Boolean);
    // everything else that stands out is in the diagnosis
    const open = health?.findings.filter((f) => !f.known && f.severity !== "info").length ?? 0;
    const d = n.dataset ?? {};
    panel.innerHTML = `${head}
      <dl>
        ${row(t.channel, d.channel)}
        ${row(t.panId, d.panId, "mono")}
        ${row(t.extPanId, d.extPanId, "mono")}
        ${row(t.meshLocal, d.meshLocalPrefix, "mono")}
        ${row(t.routers, t.routersOf(n.routers, n.maxRouters))}
        ${row(t.updated, fmtTime(graph.networks[0]?.collectedAt))}
      </dl>
      <div class="actions"><button class="btn" id="refresh" ${status?.actions === false ? "disabled" : ""}>${t.refresh}</button></div>
      <h3>${t.spectrumTitle}</h3>
      <div id="spectrum"></div>
      <h3>${t.findings}</h3>
      ${findings.length || !open ? `<div class="note ${findings.length ? "warn" : "ok"}">${findings.length ? findings.map(esc).join("<br>") : t.noFindings}</div>` : ""}
      ${open ? `<div class="actions"><button class="btn" id="to-health">${icons.alert}${t.toHealth(open)}</button></div>` : ""}
      ${
        n.partitions.length > 1
          ? `<h3>${t.partitions}</h3><ul class="rows" style="margin-bottom:18px">${n.partitions
              .map((p) => `<li><span class="name mono">${esc(p.id)}</span><span class="val">${t.routersIn(p.routers)}</span></li>`)
              .join("")}</ul>`
          : ""
      }
      <h3>${t.omr}</h3>
      <ul class="rows" style="margin-bottom:18px">${n.omrPrefixes
        .map((p) => `<li><span class="name mono">${esc(p.prefix)}</span><span class="val">${t.devicesIn(p.devices)}</span></li>`)
        .join("")}</ul>
      ${criticalSection()}
      <h3>${t.borderRouters} (${n.borderRouters.length})</h3>
      <ul class="rows" style="margin-bottom:18px">${n.borderRouters
        .map(
          (b) => `<li class="link"><span class="name">${esc(b.name)}${b.own ? ` <span class="badge">${t.thisOne}</span>` : ""}</span>
          <span class="val small">${esc([b.vendor && b.model ? `${b.vendor} ${b.model}` : b.vendor, b.threadVersion ? `Thread ${b.threadVersion}` : "", (b.sources ?? []).join("+")].filter(Boolean).join(" · "))}${
            b.partitionId && main && b.partitionId !== main ? ` · <span class="q2">${esc(t.otherPartition(b.partitionId))}</span>` : ""
          }</span></li>`,
        )
        .join("")}</ul>
      ${
        n.otherNetworks.length
          ? `<h3>${t.otherNetworks}</h3><ul class="rows">${n.otherNetworks
              .map((o) => `<li class="link"><span class="name">${esc(o.name || t.unknownNetwork)}</span><span class="val small">${esc(o.borderRouters.join(", "))}</span></li>`)
              .join("")}</ul>`
          : ""
      }`;
  }
  panel.querySelector(".close")!.addEventListener("click", () => {
    networkView = undefined;
    renderPanel();
    panel.hidden = true;
  });
  const spBox = panel.querySelector("#spectrum");
  if (spBox) {
    if (!spectrum?.scans) spBox.innerHTML = `<div class="muted small" style="margin-bottom:18px">${t.spectrumMissing}</div>`;
    else {
      const help = document.createElement("div");
      help.className = "muted small";
      help.style.margin = "-4px 0 8px";
      help.textContent = t.spectrumHelp(spectrum.scans);
      spBox.replaceChildren(
        help,
        spectrumChart(spectrum.channels, {
          current: spectrum.current,
          allowed: spectrum.allowed,
          wifi: [1, 6, 11],
          color: C.device,
          currentColor: C.router,
          mutedColor: C.child,
          labels: t.spectrumLabels,
        }),
      );
    }
  }
  panel.querySelectorAll<HTMLElement>("[data-simulate-row]").forEach((el) => el.addEventListener("click", () => toggleOutage(el.dataset.simulateRow!)));
  panel.querySelector("#to-health")?.addEventListener("click", openHealth);
  panel.querySelector("#refresh")?.addEventListener("click", async (e) => {
    const btn = e.currentTarget as HTMLButtonElement;
    btn.disabled = true;
    btn.textContent = t.running;
    if (await change(btn, "POST", "api/refresh")) toast(t.refreshed, true);
    await openNetwork();
  });
}

document.getElementById("network")!.addEventListener("click", () => void openNetwork());

// ---------- Adding devices ----------

const vendorNames: Record<number, string> = { 0x117c: "IKEA", 0x115f: "Aqara", 0x100b: "Philips Hue", 0x1349: "Apple", 0x1217: "Amazon", 0x6006: "Google" };
let scanStop: (() => void) | undefined;

function checkHtml(c: CommissionCheck) {
  if (c.code === "no_bluetooth")
    return `<div class="note warn"><details><summary>${t.bluetoothOff} ${t.sharedOk}</summary><p style="margin:8px 0 0">${t.bluetoothHelp}</p></details></div>`;
  return `<div class="note ${c.level === "warn" ? "warn" : ""} small">${t.commissionChecks[c.code]}</div>`;
}

/** Failed tries per code while the page is open; the code itself is not kept anywhere else */
const commissionFailures = new Map<string, number>();

/** Recent attempts, for telling a bad moment from a bad device */
async function attemptsHtml() {
  const list: CommissionAttempt[] = await fetch("api/commission/attempts")
    .then((r) => r.json())
    .catch(() => []);
  if (!list.length) return "";
  return `<details class="small"><summary>${t.attemptsTitle}</summary><ul class="rows">${list
    .slice(0, 8)
    .map(
      (a) => `<li><span class="name">${esc(new Date(a.at).toLocaleString(lang, { dateStyle: "short", timeStyle: "short" }))} · ${a.ok ? "✓" : "✗"} ${esc(a.name ?? "")}</span>
        <span class="val small">${Math.round(a.ms / 1000)} s${a.reason ? ` · ${esc(a.reason)}` : ""}${a.mesh.unsettled ? ` · ${t.attemptUnsettled}` : ""}</span></li>`,
    )
    .join("")}</ul></details>`;
}

function askCommission() {
  const bluetooth = status?.matterServer.bluetooth;
  const camera = window.isSecureContext && !!navigator.mediaDevices?.getUserMedia;
  dialog.innerHTML = `
    <form method="dialog" id="add-form">
      <h2>${t.addTitle}</h2>
      <p>${t.addText}</p>
      <input name="code" autocomplete="off" spellcheck="false" placeholder="${esc(t.codePlaceholder)}" />
      ${camera ? `<div class="actions" style="margin-top:-6px"><button type="button" class="btn" id="scan">${t.scan}</button></div>` : ""}
      <video class="scanner" playsinline muted hidden></video>
      <div id="code-info"></div>
      <div id="commission-checks"></div>
      <input name="name" maxlength="32" autocomplete="off" placeholder="${esc(t.namePlaceholder)}" />
      <div class="buttons">
        <button class="btn" value="cancel" formnovalidate>${t.cancel}</button>
        <button class="btn primary" value="ok" disabled>${t.start}</button>
      </div>
    </form>`;
  const code = dialog.querySelector<HTMLInputElement>('input[name="code"]')!;
  const name = dialog.querySelector<HTMLInputElement>('input[name="name"]')!;
  const ok = dialog.querySelector<HTMLButtonElement>('button[value="ok"]')!;
  const info = dialog.querySelector<HTMLElement>("#code-info")!;
  let parsed: ParsedCode | undefined;
  let seq = 0;
  void fetch("api/commission/check")
    .then((r) => r.json())
    .then((checks: CommissionCheck[]) => {
      const out = dialog.querySelector("#commission-checks");
      if (out) out.innerHTML = checks.map(checkHtml).join("");
    })
    .catch(() => {});

  const check = async () => {
    const mine = ++seq;
    parsed = undefined;
    ok.disabled = true;
    const value = code.value.trim();
    if (!value) return (info.innerHTML = "");
    // only ask the server once the code looks complete
    if (!/^MT:[0-9A-Z.\-]{19,}$/i.test(value) && !/^\d{11}$|^\d{21}$/.test(value.replace(/[\s-]/g, ""))) return (info.innerHTML = "");
    let res: Response;
    let body: any;
    try {
      res = await fetch("api/parse-code", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code: value }) });
      body = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
    } catch (e) {
      if (mine !== seq) return;
      return (info.innerHTML = `<div class="note err">${esc((e as Error).message)}</div>`);
    }
    if (mine !== seq) return;
    if (!res.ok) return (info.innerHTML = `<div class="note err">${esc(t.reasons[body.reason] ?? body.error)}</div>`);
    parsed = body as ParsedCode;
    const lines = [
      `<b>${t.recognized}</b>${parsed.vendorId ? ` · ${t.vendor} ${esc(vendorNames[parsed.vendorId] ?? `0x${parsed.vendorId.toString(16).padStart(4, "0")}`)}` : ""}`,
      parsed.count > 1 ? t.severalDevices(parsed.count) : "",
      parsed.type === "manual" ? t.manualCodeHint : "",
      parsed.flowType === 1 ? t.flowUserIntent : "",
      parsed.flowType === 2 ? t.flowCustom : "",
      parsed.bluetoothOnly ? (bluetooth ? t.needsBluetooth : t.reasons["bluetooth-needed"]) : "",
    ].filter(Boolean);
    const blocked = parsed.flowType === 2 || (parsed.bluetoothOnly && !bluetooth);
    info.innerHTML = `<div class="note ${blocked ? "warn" : "ok"}">${lines.join("<br>")}</div>`;
    ok.disabled = Boolean(blocked);
  };
  code.addEventListener("input", () => void check());

  dialog.querySelector("#scan")?.addEventListener("click", async (e) => {
    const btn = e.currentTarget as HTMLButtonElement;
    if (scanStop) return scanStop();
    try {
      const video = dialog.querySelector<HTMLVideoElement>("video")!;
      scanStop = await scanQr(video, (text) => {
        code.value = text;
        scanStop?.();
        void check();
      });
      btn.textContent = t.stopScan;
      const stop = scanStop;
      scanStop = () => {
        stop();
        scanStop = undefined;
        btn.textContent = t.scan;
      };
    } catch {
      info.innerHTML = `<div class="note err">${t.cameraFailed}</div>`;
    }
  });

  dialog.onclose = () => {
    scanStop?.();
    if (dialog.returnValue !== "ok" || !parsed) return;
    void commission(code.value.trim(), name.value.trim());
  };
  dialog.returnValue = "";
  dialog.showModal();
  code.focus();
}

/** Read QR codes from the camera: the browser's BarcodeDetector where there is one, jsQR otherwise */
async function scanQr(video: HTMLVideoElement, found: (text: string) => void): Promise<() => void> {
  const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
  video.srcObject = stream;
  video.hidden = false;
  await video.play();
  const Detector = (window as any).BarcodeDetector;
  const detector = Detector ? new Detector({ formats: ["qr_code"] }) : undefined;
  // jsQR is CommonJS: depending on the bundler the function sits on default or default.default
  type JsQr = (data: Uint8ClampedArray, width: number, height: number) => { data: string } | null;
  const mod: any = detector ? undefined : await import("jsqr");
  const jsQR: JsQr | undefined = mod && (typeof mod.default === "function" ? mod.default : mod.default?.default);
  const canvas = document.createElement("canvas");
  let running = true;
  const loop = async () => {
    if (!running) return;
    try {
      let text: string | undefined;
      if (detector) text = (await detector.detect(video))[0]?.rawValue;
      else if (video.videoWidth) {
        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;
        const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
        ctx.drawImage(video, 0, 0);
        text = jsQR!(ctx.getImageData(0, 0, canvas.width, canvas.height).data, canvas.width, canvas.height)?.data;
      }
      if (text?.startsWith("MT:")) return found(text);
    } catch {
      // next frame
    }
    setTimeout(loop, 200);
  };
  void loop();
  return () => {
    running = false;
    stream.getTracks().forEach((track) => track.stop());
    video.hidden = true;
  };
}

async function commission(code: string, name: string) {
  dialog.innerHTML = `
    <form method="dialog">
      <h2>${t.commissioning}</h2>
      <div class="spinner"></div>
      <p>${t.commissioningText} <b id="elapsed">0:00</b></p>
    </form>`;
  const started = Date.now();
  const out = dialog.querySelector("#elapsed")!;
  const timer = setInterval(() => {
    const s = Math.round((Date.now() - started) / 1000);
    out.textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
  }, 1000);
  dialog.onclose = null;
  dialog.oncancel = (e) => e.preventDefault(); // stays open until the result is in
  dialog.showModal();
  let body: any;
  try {
    const res = await fetch("api/actions", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "commission", code, label: name }) });
    body = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
  } catch (e) {
    body = { ok: false, error: (e as Error).message };
  }
  clearInterval(timer);
  dialog.oncancel = null;
  const success = body.ok === true;
  const message = success ? t.added(name || body.nodeName) : (t.reasons[body.reason] ?? body.error ?? t.failed);
  const failures = success ? 0 : (commissionFailures.get(code) ?? 0) + 1;
  if (success) commissionFailures.delete(code);
  else commissionFailures.set(code, failures);
  const attempts = success ? "" : await attemptsHtml();
  dialog.innerHTML = `
    <form method="dialog">
      <h2>${success ? t.done : t.failed}</h2>
      <div class="note ${success ? "ok" : "err"}">${esc(message)}${body.detail ? `<br><span class="muted">${esc(body.detail)}</span>` : ""}</div>
      ${!success && body.reason === "not-discovered" && !status?.matterServer.bluetooth ? `<p class="small">${t.bluetoothHelp}</p>` : ""}
      ${success ? "" : `<p class="small muted">${t.resetOrShare}</p>`}
      ${failures >= 2 ? `<div class="note small"><b>${t.otherWayTitle(failures)}</b><br>${t.otherWayText}</div>` : ""}
      ${attempts}
      <div class="buttons">${success ? "" : `<button class="btn" value="retry" id="retry">${icons.refresh}${t.retry}</button>`}<button class="btn primary" value="ok">OK</button></div>
    </form>`;
  // same code and name again, e.g. after resetting the device
  dialog.querySelector("#retry")?.addEventListener("click", (e) => {
    e.preventDefault();
    void commission(code, name);
  });
  if (success) {
    // jump to the new device as soon as it shows up in the graph
    const nodeId = body.matterNodeId;
    const waitFor = Date.now() + 120_000;
    const poll = setInterval(() => {
      const n = graph.nodes.find((x) => x.matterNodeId === nodeId);
      if (n || Date.now() > waitFor) clearInterval(poll);
      if (n) select(n.id, true);
    }, 1000);
  }
}

document.getElementById("add")!.addEventListener("click", askCommission);
document.getElementById("explode")!.addEventListener("click", () => setExploded(!exploded));
renderExplode();

// ---------- Live data ----------

/** Whether the server does not answer under this address (ALLOWED_HOSTS); the event stream does not tell why it failed */
async function refusedHere(): Promise<boolean> {
  try {
    const res = await fetch("api/status");
    return res.status === 403 && (await res.json()).reason === "host-not-allowed";
  } catch {
    return false;
  }
}

renderLegend();
renderEmpty();
listen(
  "api/events",
  {
    graph: update,
    status: (s: SourceStatus) => {
      status = s;
      renderStatus();
    },
    actions: (list: ActionRecord[]) => {
      actionLog = list;
      renderPanel();
    },
    action: onAction,
    markers: (list: Marker[]) => {
      markers = list;
      for (const id of comparisons.keys()) if (!markers.some((m) => m.id === id)) comparisons.delete(id);
      renderPanel();
    },
    health: (h: HealthReport) => {
      health = h;
      renderHealthButton();
      updateMarkers();
      if (healthView && !selected) renderPanel();
    },
  },
  (now) => {
    if (now === online) return;
    online = now;
    document.body.classList.toggle("offline", !online);
    const chip = document.getElementById("lost")!;
    chip.hidden = online;
    if (!online) {
      const say = (text: string) => {
        chip.innerHTML = `${icons.alert}<span>${esc(text)}</span><button type="button" class="btn small">${t.reload}</button>`;
        chip.querySelector("button")!.addEventListener("click", () => location.reload());
      };
      say(t.lost(fmtTime(Date.now())));
      void refusedHere().then((yes) => {
        if (!yes || online) return;
        refused = true;
        say(t.reasons["host-not-allowed"]);
        renderEmpty();
      });
    } else refused = false;
    renderStatus();
  },
);
