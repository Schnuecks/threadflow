// Small SVG line charts for the device panel: one measure per chart (never two scales), a 2px line
// with a soft area, markers as dashed verticals, and a crosshair that snaps to the nearest point.

export interface Point {
  at: number;
  v: number | undefined;
}

export interface ChartMarker {
  at: number;
  label: string;
}

export interface ChartOptions {
  title: string;
  /** Formats a value for the axis, summary and tooltip */
  format: (v: number) => string;
  color: string;
  from: number;
  to: number;
  markers?: ChartMarker[];
  /** Lower bound of the value axis; undefined = from the data */
  min?: number;
  /** Smallest span of the value axis, so flat lines do not look dramatic */
  minSpan?: number;
  locale: string;
}

const W = 334;
const H = 78;
const PAD = { top: 10, right: 6, bottom: 16, left: 40 };
let gradientSeq = 0;

const svgEl = <K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number>) => {
  const e = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  return e;
};

/** A complete chart block: title with current value and average, the plot, hover readout */
export function lineChart(points: Point[], o: ChartOptions): HTMLElement {
  const box = document.createElement("figure");
  box.className = "chart";
  const data = points.filter((p): p is { at: number; v: number } => p.v != null && Number.isFinite(p.v));
  const head = document.createElement("figcaption");
  const title = document.createElement("span");
  title.textContent = o.title;
  const now = document.createElement("b");
  head.append(title, now);
  box.append(head);
  if (data.length < 2) {
    const empty = document.createElement("div");
    empty.className = "chart-empty";
    empty.textContent = "–";
    box.append(empty);
    return box;
  }
  const avg = data.reduce((a, p) => a + p.v, 0) / data.length;
  now.textContent = o.format(data.at(-1)!.v);
  now.title = `Ø ${o.format(avg)}`;

  let lo = o.min ?? Math.min(...data.map((p) => p.v));
  let hi = Math.max(...data.map((p) => p.v));
  if (hi - lo < (o.minSpan ?? 0)) {
    const mid = (hi + lo) / 2;
    lo = o.min ?? mid - (o.minSpan ?? 0) / 2;
    hi = lo + (o.minSpan ?? 0);
  }
  if (hi === lo) hi = lo + 1;
  const x = (at: number) => PAD.left + ((at - o.from) / (o.to - o.from)) * (W - PAD.left - PAD.right);
  const y = (v: number) => PAD.top + (1 - (v - lo) / (hi - lo)) * (H - PAD.top - PAD.bottom);

  const svg = svgEl("svg", { viewBox: `0 0 ${W} ${H}`, width: "100%", role: "img", "aria-label": `${o.title}: ${o.format(data.at(-1)!.v)}` });
  const gid = `g${++gradientSeq}`;
  const defs = svgEl("defs", {});
  const grad = svgEl("linearGradient", { id: gid, x1: 0, y1: 0, x2: 0, y2: 1 });
  grad.append(svgEl("stop", { offset: "0", "stop-color": o.color, "stop-opacity": 0.28 }), svgEl("stop", { offset: "1", "stop-color": o.color, "stop-opacity": 0 }));
  defs.append(grad);
  svg.append(defs);

  // recessive grid: top and bottom value, faint lines
  for (const v of [hi, lo]) {
    svg.append(svgEl("line", { x1: PAD.left, x2: W - PAD.right, y1: y(v), y2: y(v), class: "grid" }));
    const t = svgEl("text", { x: PAD.left - 6, y: y(v) + 3, "text-anchor": "end", class: "axis" });
    t.textContent = o.format(v);
    svg.append(t);
  }
  // time axis: start and end
  for (const [at, anchor] of [
    [o.from, "start"],
    [o.to, "end"],
  ] as const) {
    const t = svgEl("text", { x: anchor === "start" ? PAD.left : W - PAD.right, y: H - 3, "text-anchor": anchor, class: "axis" });
    t.textContent = new Date(at).toLocaleTimeString(o.locale, { hour: "2-digit", minute: "2-digit" });
    svg.append(t);
  }
  // markers
  for (const m of o.markers ?? []) {
    if (m.at < o.from || m.at > o.to) continue;
    svg.append(svgEl("line", { x1: x(m.at), x2: x(m.at), y1: PAD.top - 4, y2: H - PAD.bottom, class: "marker" }));
    const t = svgEl("title", {});
    t.textContent = m.label;
    const hit = svgEl("rect", { x: x(m.at) - 4, y: 0, width: 8, height: H - PAD.bottom, fill: "transparent" });
    hit.append(t);
    svg.append(hit);
  }

  // line and area; gaps (missing values) split the line
  const segments: { at: number; v: number }[][] = [];
  let cur: { at: number; v: number }[] = [];
  const step = Math.max(...data.slice(1).map((p, i) => p.at - data[i].at).sort((a, b) => a - b).slice(0, 1), 60_000);
  for (const p of data) {
    if (cur.length && p.at - cur.at(-1)!.at > step * 3) (segments.push(cur), (cur = []));
    cur.push(p);
  }
  segments.push(cur);
  for (const seg of segments) {
    if (seg.length < 2) continue;
    const d = seg.map((p, i) => `${i ? "L" : "M"}${x(p.at).toFixed(1)},${y(p.v).toFixed(1)}`).join("");
    svg.append(svgEl("path", { d: `${d}L${x(seg.at(-1)!.at).toFixed(1)},${H - PAD.bottom}L${x(seg[0].at).toFixed(1)},${H - PAD.bottom}Z`, fill: `url(#${gid})` }));
    svg.append(svgEl("path", { d, fill: "none", stroke: o.color, "stroke-width": 2, "stroke-linejoin": "round", "stroke-linecap": "round" }));
  }

  // crosshair + readout
  const hair = svgEl("line", { y1: PAD.top - 4, y2: H - PAD.bottom, class: "hair", visibility: "hidden" });
  const dot = svgEl("circle", { r: 4, fill: o.color, stroke: "var(--bg)", "stroke-width": 2, visibility: "hidden" });
  svg.append(hair, dot);
  const tip = document.createElement("div");
  tip.className = "chart-tip";
  tip.hidden = true;
  box.append(svg, tip);
  const hide = () => {
    hair.setAttribute("visibility", "hidden");
    dot.setAttribute("visibility", "hidden");
    tip.hidden = true;
  };
  svg.addEventListener("pointerleave", hide);
  svg.addEventListener("pointermove", (e) => {
    const r = svg.getBoundingClientRect();
    const px = ((e.clientX - r.left) / r.width) * W;
    let best = data[0];
    for (const p of data) if (Math.abs(x(p.at) - px) < Math.abs(x(best.at) - px)) best = p;
    hair.setAttribute("x1", String(x(best.at)));
    hair.setAttribute("x2", String(x(best.at)));
    dot.setAttribute("cx", String(x(best.at)));
    dot.setAttribute("cy", String(y(best.v)));
    hair.setAttribute("visibility", "visible");
    dot.setAttribute("visibility", "visible");
    tip.textContent = `${new Date(best.at).toLocaleString(o.locale, { weekday: "short", hour: "2-digit", minute: "2-digit" })} · ${o.format(best.v)}`;
    tip.hidden = false;
    tip.style.left = `${Math.min(Math.max((x(best.at) / W) * r.width, 60), r.width - 60)}px`;
  });
  return box;
}

/** Tiny inline trend without axes, for list rows */
export function sparkline(values: (number | undefined)[], color: string): string {
  const v = values.filter((x): x is number => x != null);
  if (v.length < 2) return "";
  const w = 54;
  const h = 14;
  const lo = Math.min(...v);
  const hi = Math.max(...v, lo + 1e-9);
  const pts = v.map((val, i) => `${((i / (v.length - 1)) * w).toFixed(1)},${(h - 1 - ((val - lo) / (hi - lo)) * (h - 2)).toFixed(1)}`).join(" ");
  return `<svg class="spark" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" aria-hidden="true"><polyline points="${pts}" fill="none" stroke="${color}" stroke-width="1.5" stroke-linejoin="round" stroke-linecap="round"/></svg>`;
}

export interface SpectrumBar {
  channel: number;
  median?: number;
  p90?: number;
  max?: number;
  samples: number;
}

export interface SpectrumOptions {
  current?: number;
  allowed?: number[];
  /** Wi-Fi channels to draw as bands above the bars */
  wifi: number[];
  color: string;
  currentColor: string;
  mutedColor: string;
  labels: { wifi: string; median: string; p90: string; max: string; samples: string; notAllowed: string };
}

/**
 * Noise per Thread channel: the bar reaches the usual level (median), a tick marks how loud it often
 * gets (90th percentile), a dot the loudest scan. Higher means louder; the axis runs from −100 dBm.
 */
export function spectrumChart(bars: SpectrumBar[], o: SpectrumOptions): HTMLElement {
  const box = document.createElement("figure");
  box.className = "chart spectrum";
  const W2 = 334;
  const H2 = 150;
  const P = { top: 26, right: 4, bottom: 18, left: 30 };
  const lo = -100;
  const hi = -30;
  const n = bars.length;
  const slot = (W2 - P.left - P.right) / n;
  const x = (i: number) => P.left + i * slot;
  const y = (v: number) => P.top + (1 - (Math.min(hi, Math.max(lo, v)) - lo) / (hi - lo)) * (H2 - P.top - P.bottom);
  const svg = svgEl("svg", { viewBox: `0 0 ${W2} ${H2}`, width: "100%", role: "img", "aria-label": "Thread channel noise" });

  for (const v of [-90, -70, -50]) {
    svg.append(svgEl("line", { x1: P.left, x2: W2 - P.right, y1: y(v), y2: y(v), class: "grid" }));
    const t = svgEl("text", { x: P.left - 4, y: y(v) + 3, "text-anchor": "end", class: "axis" });
    t.textContent = String(v);
    svg.append(t);
  }
  // Wi-Fi bands: a 20 MHz Wi-Fi channel covers about ±11 MHz around its centre
  const freqX = (f: number) => P.left + ((f - (2405 - 2.5)) / 5) * slot;
  for (const w of o.wifi) {
    const fc = 2412 + 5 * (w - 1);
    const x1 = Math.max(P.left, freqX(fc - 11));
    const x2 = Math.min(W2 - P.right, freqX(fc + 11));
    svg.append(svgEl("rect", { x: x1, y: 4, width: Math.max(0, x2 - x1), height: 12, rx: 6, class: "wifi-band" }));
    const t = svgEl("text", { x: (x1 + x2) / 2, y: 13, "text-anchor": "middle", class: "wifi-label" });
    t.textContent = `${o.labels.wifi} ${w}`;
    svg.append(t);
  }

  bars.forEach((b, i) => {
    const allowed = !o.allowed || o.allowed.includes(b.channel);
    const col = b.channel === o.current ? o.currentColor : allowed ? o.color : o.mutedColor;
    const cx = x(i) + slot / 2;
    const bw = Math.max(4, slot - 6);
    if (b.median != null) {
      const top = y(b.median);
      svg.append(svgEl("rect", { x: cx - bw / 2, y: top, width: bw, height: Math.max(2, y(lo) - top), rx: 3, fill: col, opacity: allowed ? (b.channel === o.current ? 0.95 : 0.6) : 0.25 }));
    }
    if (b.p90 != null) svg.append(svgEl("line", { x1: cx - bw / 2, x2: cx + bw / 2, y1: y(b.p90), y2: y(b.p90), stroke: col, "stroke-width": 2, "stroke-linecap": "round", opacity: allowed ? 1 : 0.4 }));
    if (b.max != null) svg.append(svgEl("circle", { cx, cy: y(b.max), r: 2.5, fill: col, opacity: allowed ? 0.9 : 0.4 }));
    const t = svgEl("text", { x: cx, y: H2 - 4, "text-anchor": "middle", class: b.channel === o.current ? "axis current" : "axis" });
    t.textContent = String(b.channel);
    svg.append(t);
  });

  // hover: the whole column is the hit target
  const tip = document.createElement("div");
  tip.className = "chart-tip";
  tip.hidden = true;
  const hl = svgEl("rect", { y: P.top - 4, height: H2 - P.top - P.bottom + 4, width: slot, class: "column-hl", visibility: "hidden" });
  svg.insertBefore(hl, svg.firstChild);
  svg.addEventListener("pointerleave", () => ((tip.hidden = true), hl.setAttribute("visibility", "hidden")));
  svg.addEventListener("pointermove", (e) => {
    const r = svg.getBoundingClientRect();
    const px = ((e.clientX - r.left) / r.width) * W2;
    const i = Math.min(n - 1, Math.max(0, Math.floor((px - P.left) / slot)));
    const b = bars[i];
    hl.setAttribute("x", String(x(i)));
    hl.setAttribute("visibility", "visible");
    const allowed = !o.allowed || o.allowed.includes(b.channel);
    tip.textContent = b.samples
      ? `${b.channel}: ${o.labels.median} ${b.median} · ${o.labels.p90} ${b.p90} · ${o.labels.max} ${b.max} dBm${allowed ? "" : ` · ${o.labels.notAllowed}`}`
      : `${b.channel}: –`;
    tip.hidden = false;
    tip.style.left = `${Math.min(Math.max(((x(i) + slot / 2) / W2) * r.width, 110), r.width - 110)}px`;
  });
  box.append(svg, tip);
  return box;
}
