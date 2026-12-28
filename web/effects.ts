// Visual effects around the graph: bloom, starfield, layer rings, halos, explosion shockwave, idle
// rotation. Everything here only touches its own objects and materials; nothing forces the graph
// library to rebuild links or nodes.

import * as THREE from "three";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";
import type { ForceGraph3DInstance } from "3d-force-graph";

/** The system asks for less motion: nothing turns, pulses or flies on its own */
export const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;

type Animated = (t: number, dt: number) => void;
const animations = new Set<Animated>();
let last = performance.now();
function loop(now: number) {
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  for (const a of animations) a(now / 1000, dt);
  requestAnimationFrame(loop);
}
requestAnimationFrame(loop);

/** Run a function on every frame until it returns false */
export function animate(fn: (t: number, dt: number) => boolean | void) {
  const a: Animated = (t, dt) => {
    if (fn(t, dt) === false) animations.delete(a);
  };
  animations.add(a);
  return () => animations.delete(a);
}

// ---------- Halo texture ----------

let haloTex: THREE.Texture | undefined;
/** Soft round glow, white; tinted by the sprite material */
export function haloTexture() {
  if (haloTex) return haloTex;
  const size = 128;
  const c = document.createElement("canvas");
  c.width = c.height = size;
  const g = c.getContext("2d")!;
  const grd = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  grd.addColorStop(0, "rgba(255,255,255,0.9)");
  grd.addColorStop(0.25, "rgba(255,255,255,0.35)");
  grd.addColorStop(0.6, "rgba(255,255,255,0.08)");
  grd.addColorStop(1, "rgba(255,255,255,0)");
  g.fillStyle = grd;
  g.fillRect(0, 0, size, size);
  haloTex = new THREE.CanvasTexture(c);
  haloTex.colorSpace = THREE.SRGBColorSpace;
  return haloTex;
}

export function halo(color: string, scale: number, opacity = 0.55) {
  const s = new THREE.Sprite(
    new THREE.SpriteMaterial({
      map: haloTexture(),
      color,
      transparent: true,
      opacity,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      fog: false,
    }),
  );
  s.scale.setScalar(scale);
  s.renderOrder = -1;
  return s;
}

// ---------- Bloom ----------

let bloom: UnrealBloomPass | undefined;
const BLOOM_STRENGTH = 0.4;

export function setupBloom(fg: ForceGraph3DInstance) {
  bloom = new UnrealBloomPass(new THREE.Vector2(innerWidth, innerHeight), BLOOM_STRENGTH, 0.35, 0.5);
  const composer = fg.postProcessingComposer();
  composer.addPass(bloom);
}

export function setBloom(on: boolean) {
  if (bloom) bloom.enabled = on;
}

/** Brief flash of extra glow, e.g. for the explosion */
export function flash(peak = 2.6, seconds = 1.2) {
  if (!bloom) return;
  const start = performance.now() / 1000;
  animate((t) => {
    const p = Math.min(1, (t - start) / seconds);
    bloom!.strength = BLOOM_STRENGTH + (peak - BLOOM_STRENGTH) * (1 - p) ** 2;
    return p < 1;
  });
}

// ---------- Starfield ----------

export function starfield(scene: THREE.Scene) {
  const count = 2200;
  const pos = new Float32Array(count * 3);
  const col = new Float32Array(count * 3);
  const tint = [new THREE.Color("#9fb7ff"), new THREE.Color("#ffffff"), new THREE.Color("#7ff5e0"), new THREE.Color("#ffd9a0")];
  for (let i = 0; i < count; i++) {
    // points on a thick shell far behind the graph
    const r = 1800 + Math.random() * 1400;
    const u = Math.random() * 2 - 1;
    const a = Math.random() * Math.PI * 2;
    const s = Math.sqrt(1 - u * u);
    pos.set([r * s * Math.cos(a), r * u, r * s * Math.sin(a)], i * 3);
    // below the bloom threshold: thousands of glowing stars would add up to a grey haze
    const c = tint[Math.floor(Math.random() * tint.length)].clone().multiplyScalar(0.1 + Math.random() * 0.17);
    col.set([c.r, c.g, c.b], i * 3);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  geo.setAttribute("color", new THREE.BufferAttribute(col, 3));
  const stars = new THREE.Points(
    geo,
    new THREE.PointsMaterial({ size: 2, sizeAttenuation: false, vertexColors: true, fog: false, depthWrite: false }),
  );
  scene.add(stars);
  if (!calm)
    animate((_t, dt) => {
      stars.rotation.y += dt * 0.004;
    });
  return stars;
}

// ---------- Layer rings ----------

/** Faint holographic rings at the height of each layer, scaled with the layout */
export function layerRings(scene: THREE.Scene, layers: { y: number; color: string; radius: number }[]) {
  const group = new THREE.Group();
  const rings: { obj: THREE.Group; y: number }[] = [];
  for (const l of layers) {
    const ring = new THREE.Group();
    for (const [r, o] of [
      [1, 0.22],
      [0.72, 0.1],
      [1.18, 0.06],
    ] as const) {
      const pts = Array.from({ length: 129 }, (_, i) => {
        const a = (i / 128) * Math.PI * 2;
        return new THREE.Vector3(Math.cos(a) * l.radius * r, 0, Math.sin(a) * l.radius * r);
      });
      const line = new THREE.Line(
        new THREE.BufferGeometry().setFromPoints(pts),
        new THREE.LineBasicMaterial({ color: l.color, transparent: true, opacity: o, blending: THREE.AdditiveBlending, depthWrite: false }),
      );
      ring.add(line);
    }
    // tick marks around the main ring
    const ticks: THREE.Vector3[] = [];
    for (let i = 0; i < 72; i++) {
      const a = (i / 72) * Math.PI * 2;
      const r1 = l.radius * (i % 6 === 0 ? 0.93 : 0.97);
      ticks.push(new THREE.Vector3(Math.cos(a) * r1, 0, Math.sin(a) * r1), new THREE.Vector3(Math.cos(a) * l.radius, 0, Math.sin(a) * l.radius));
    }
    ring.add(
      new THREE.LineSegments(
        new THREE.BufferGeometry().setFromPoints(ticks),
        new THREE.LineBasicMaterial({ color: l.color, transparent: true, opacity: 0.18, blending: THREE.AdditiveBlending, depthWrite: false }),
      ),
    );
    ring.position.y = l.y;
    group.add(ring);
    rings.push({ obj: ring, y: l.y });
  }
  scene.add(group);
  let target = 1;
  let scale = 1;
  animate((_t, dt) => {
    if (!calm) rings.forEach((r, i) => (r.obj.rotation.y += dt * (i % 2 ? -0.05 : 0.04)));
    if (Math.abs(target - scale) > 0.001) {
      scale = calm ? target : scale + (target - scale) * Math.min(1, dt * 2.5);
      group.scale.setScalar(scale);
    }
  });
  return {
    group,
    setScale: (s: number) => (target = s),
  };
}

// ---------- Explosion ----------

export function shockwave(scene: THREE.Scene, color: string) {
  const sphere = new THREE.Mesh(
    new THREE.SphereGeometry(1, 48, 24),
    new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.35, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.BackSide, wireframe: true }),
  );
  const ring = new THREE.Mesh(
    new THREE.RingGeometry(0.96, 1, 96),
    new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.8, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }),
  );
  ring.rotation.x = Math.PI / 2;
  const core = halo(color, 1, 1);
  scene.add(sphere, ring, core);
  const start = performance.now() / 1000;
  animate((t) => {
    const p = Math.min(1, (t - start) / 1.6);
    const e = 1 - (1 - p) ** 3;
    sphere.scale.setScalar(20 + e * 650);
    ring.scale.setScalar(20 + e * 800);
    core.scale.setScalar(260 * (1 - p) + 10);
    (sphere.material as THREE.Material).opacity = 0.35 * (1 - p);
    (ring.material as THREE.Material).opacity = 0.8 * (1 - p);
    core.material.opacity = (1 - p) ** 2;
    if (p >= 1) {
      scene.remove(sphere, ring, core);
      sphere.geometry.dispose();
      ring.geometry.dispose();
      (sphere.material as THREE.Material).dispose();
      (ring.material as THREE.Material).dispose();
      core.material.dispose();
      return false;
    }
  });
}

// ---------- Idle rotation ----------

/** Turn the camera slowly around the mesh after a while without input, as long as `wanted` */
export function idleRotation(fg: ForceGraph3DInstance, el: HTMLElement, wanted: () => boolean, afterSeconds = 25) {
  if (calm) return;
  const controls = fg.controls() as { autoRotate?: boolean; autoRotateSpeed?: number };
  let lastInput = performance.now();
  const wake = () => {
    lastInput = performance.now();
    controls.autoRotate = false;
  };
  for (const ev of ["pointerdown", "wheel", "keydown", "touchstart"]) el.addEventListener(ev, wake, { passive: true });
  addEventListener("keydown", wake);
  controls.autoRotateSpeed = 0.35;
  animate(() => {
    controls.autoRotate = wanted() && performance.now() - lastInput > afterSeconds * 1000;
  });
}
