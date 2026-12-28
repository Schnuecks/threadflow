// Device names over the 3D view. They are HTML and not part of the scene: sharp on every screen, not
// touched by the glow, and where names would cover each other only the more important one is shown.

import * as THREE from "three";

export interface Box {
  /** Centre and size in pixels */
  x: number;
  y: number;
  w: number;
  h: number;
  rank: number;
}

/** Which of the boxes can be shown without covering each other, the highest rank first (as indexes) */
export function place(boxes: Box[]): Set<number> {
  const shown: number[] = [];
  for (const i of boxes.map((_, i) => i).sort((a, b) => boxes[b].rank - boxes[a].rank)) {
    const a = boxes[i];
    const free = shown.every((j) => {
      const b = boxes[j];
      return Math.abs(a.x - b.x) * 2 >= a.w + b.w || Math.abs(a.y - b.y) * 2 >= a.h + b.h;
    });
    if (free) shown.push(i);
  }
  return new Set(shown);
}

export interface Name {
  id: string;
  text: string;
  x: number;
  y: number;
  z: number;
  /** Size of the device in the scene; the name goes below it */
  radius: number;
  rank: number;
  opacity: number;
  strong: boolean;
}

const GAP = 7;
/** How often to decide anew which names fit; in between they only move along */
const PLACE_MS = 200;
/** A name that is there keeps its place against one of the same rank, so nothing flickers while turning */
const STAY = 3;

/** Returns the function that draws the names; call it on every frame */
export function nameLayer(box: HTMLElement, camera: () => THREE.PerspectiveCamera): (names: Name[]) => void {
  const els = new Map<string, { el: HTMLElement; look: string; w: number; h: number; shown: boolean; opacity: string }>();
  const v = new THREE.Vector3();
  let placedAt = 0;
  return (names) => {
    const cam = camera();
    const [W, H] = [innerWidth, innerHeight];
    // pixels per unit of length, one unit away from the camera
    const zoom = H / 2 / Math.tan((cam.fov * Math.PI) / 360);
    const redo = performance.now() - placedAt > PLACE_MS;
    const boxes: (Box & { id: string })[] = [];
    const seen = new Set<string>();
    for (const n of names) {
      v.set(n.x, n.y, n.z).applyMatrix4(cam.matrixWorldInverse);
      const depth = -v.z;
      if (depth <= cam.near) continue;
      v.applyMatrix4(cam.projectionMatrix);
      if (Math.abs(v.x) > 1.1 || Math.abs(v.y) > 1.1) continue;
      seen.add(n.id);
      let e = els.get(n.id);
      if (!e) {
        const el = document.createElement("span");
        box.append(el);
        els.set(n.id, (e = { el, look: "", w: 0, h: 0, shown: false, opacity: "" }));
      }
      const look = `${n.strong}|${n.text}`;
      if (e.look !== look) {
        e.look = look;
        e.el.textContent = n.text;
        e.el.classList.toggle("strong", n.strong);
        e.w = e.el.offsetWidth + 6;
        e.h = e.el.offsetHeight;
      }
      const x = ((v.x + 1) / 2) * W;
      const y = ((1 - v.y) / 2) * H + (n.radius * zoom) / depth + GAP;
      e.el.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) translateX(-50%)`;
      // nearer ones win among equals
      if (redo && n.opacity > 0) boxes.push({ id: n.id, x, y: y + e.h / 2, w: e.w, h: e.h, rank: n.rank + (e.shown ? STAY : 0) + 1 / (1 + depth) });
      const opacity = e.shown ? n.opacity.toFixed(2) : "0";
      if (opacity !== e.opacity) e.el.style.opacity = e.opacity = opacity;
    }
    for (const [id, e] of els)
      if (!seen.has(id)) {
        e.el.remove();
        els.delete(id);
      }
    if (!redo) return;
    placedAt = performance.now();
    const fits = place(boxes);
    const ids = new Set(boxes.filter((_, i) => fits.has(i)).map((b) => b.id));
    for (const [id, e] of els) e.shown = ids.has(id);
  };
}
