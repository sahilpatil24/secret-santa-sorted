// Small shared helpers for the 3D stage: tweening, easing and canvas-generated textures.
import * as THREE from 'three';

export const rand = (a, b) => a + Math.random() * (b - a);
export const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
export const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
export const lerp = (a, b, t) => a + (b - a) * t;

export const ease = {
  outCubic: (t) => 1 - Math.pow(1 - t, 3),
  inOutCubic: (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2),
  outBack: (t) => { const c1 = 1.70158; const c3 = c1 + 1; return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2); },
  outElastic: (t) => (t === 0 || t === 1 ? t : Math.pow(2, -10 * t) * Math.sin((t * 10 - 0.75) * ((2 * Math.PI) / 3)) + 1),
};

/** A tiny tween runner. tween(obj, {x: 1}, 0.6, ease.outBack) */
export class Tweens {
  constructor() { this.list = []; }
  to(target, props, duration = 0.6, fn = ease.outCubic, delay = 0) {
    return new Promise((resolve) => {
      const from = {};
      for (const k of Object.keys(props)) from[k] = target[k];
      this.list = this.list.filter((t) => !(t.target === target && Object.keys(props).some((k) => k in t.props)));
      this.list.push({ target, props, from, duration, fn, delay, time: 0, resolve });
    });
  }
  update(dt) {
    for (const t of this.list) {
      t.time += dt;
      if (t.time < t.delay) continue;
      const k = clamp((t.time - t.delay) / t.duration, 0, 1);
      const e = t.fn(k);
      for (const key of Object.keys(t.props)) t.target[key] = lerp(t.from[key], t.props[key], e);
      if (k >= 1) { t.done = true; t.resolve(); }
    }
    this.list = this.list.filter((t) => !t.done);
  }
}

const cache = new Map();
/** Soft round glow, used for sparkles, halos and the ground fade. */
export function glowTexture(stops = [[0, 'rgba(255,255,255,1)'], [0.25, 'rgba(255,255,255,.55)'], [1, 'rgba(255,255,255,0)']]) {
  const key = JSON.stringify(stops);
  if (cache.has(key)) return cache.get(key);
  const c = document.createElement('canvas'); c.width = c.height = 128;
  const g = c.getContext('2d');
  const grad = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  for (const [o, col] of stops) grad.addColorStop(o, col);
  g.fillStyle = grad; g.fillRect(0, 0, 128, 128);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  cache.set(key, tex);
  return tex;
}

function roundRect(g, x, y, w, h, r) {
  g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath();
}

const fit = (text, max) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

/** A name pill drawn on a canvas and shown as a sprite. Text is drawn with fillText, never as markup. */
export function labelSprite(text, { me = false, scale = 1 } = {}) {
  const c = document.createElement('canvas'); c.width = 512; c.height = 128;
  const g = c.getContext('2d');
  roundRect(g, 8, 20, 496, 88, 44);
  g.fillStyle = 'rgba(7,18,28,.72)'; g.fill();
  g.lineWidth = 4; g.strokeStyle = me ? 'rgba(255,209,102,.95)' : 'rgba(255,255,255,.28)'; g.stroke();
  g.fillStyle = me ? '#ffe3a0' : '#f2f7f4';
  g.font = '600 44px "Public Sans", system-ui, sans-serif';
  g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText(fit(text, 20), 256, 66);
  const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
  const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false, depthWrite: false });
  const s = new THREE.Sprite(mat);
  s.scale.set(1.9 * scale, 0.475 * scale, 1);
  s.renderOrder = 20;
  return s;
}

/** The kraft gift tag that rises out of the box. Only built at the moment of reveal. */
export function tagTexture(name) {
  const c = document.createElement('canvas'); c.width = 768; c.height = 440;
  const g = c.getContext('2d');
  const bg = g.createLinearGradient(0, 0, 768, 440);
  bg.addColorStop(0, '#e6c797'); bg.addColorStop(1, '#c9a26d');
  roundRect(g, 10, 10, 748, 420, 36); g.fillStyle = bg; g.fill();
  g.lineWidth = 6; g.setLineDash([16, 12]); g.strokeStyle = 'rgba(80,50,20,.45)';
  roundRect(g, 34, 34, 700, 372, 24); g.stroke(); g.setLineDash([]);
  g.beginPath(); g.arc(384, 76, 15, 0, Math.PI * 2); g.fillStyle = '#1b2f27'; g.fill();
  g.fillStyle = '#3b2a17'; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.font = '600 30px "Public Sans", system-ui, sans-serif';
  g.fillText('YOU ARE BUYING FOR', 384, 150);
  let size = 112;
  const face = (s) => `${s}px "Young Serif", Georgia, serif`;
  g.font = face(size);
  while (g.measureText(name).width > 620 && size > 40) { size -= 4; g.font = face(size); }
  g.fillStyle = '#7a1428';
  g.fillText(name, 384, 270);
  g.fillStyle = 'rgba(59,42,23,.7)'; g.font = '600 26px "Public Sans", system-ui, sans-serif';
  g.fillText('Shhh. Keep it secret.', 384, 360);
  const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4;
  return tex;
}

export function disposeTree(obj) {
  obj.traverse((o) => {
    o.geometry?.dispose?.();
    const m = o.material;
    if (m) { for (const mm of Array.isArray(m) ? m : [m]) { mm.map?.dispose?.(); mm.dispose?.(); } }
  });
}
