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
