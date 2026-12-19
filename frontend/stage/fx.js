// Sparkle bursts, confetti and a tiny synthesised chime. All pooled, nothing allocated per frame.
import * as THREE from 'three';
import { rand, pick, glowTexture } from './util.js';

export class Sparkles {
  constructor(max = 600) {
    this.max = max; this.i = 0;
    this.pos = new Float32Array(max * 3); this.col = new Float32Array(max * 3);
    this.size = new Float32Array(max); this.alpha = new Float32Array(max);
    this.vel = new Float32Array(max * 3); this.life = new Float32Array(max); this.ttl = new Float32Array(max);
    this.grav = new Float32Array(max); this.base = new Float32Array(max);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(this.col, 3));
    geo.setAttribute('size', new THREE.BufferAttribute(this.size, 1));
    geo.setAttribute('alpha', new THREE.BufferAttribute(this.alpha, 1));
    this.mat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      uniforms: { uPx: { value: 1 }, uMap: { value: glowTexture() } },
      vertexShader: `attribute float size; attribute float alpha; attribute vec3 color; uniform float uPx; varying float vA; varying vec3 vC;
        void main(){ vA = alpha; vC = color; vec4 mv = modelViewMatrix * vec4(position,1.0); gl_Position = projectionMatrix * mv; gl_PointSize = size * uPx * (300.0 / -mv.z); }`,
      fragmentShader: `uniform sampler2D uMap; varying float vA; varying vec3 vC;
        void main(){ vec4 t = texture2D(uMap, gl_PointCoord); gl_FragColor = vec4(vC * 1.6, t.a * vA); if (gl_FragColor.a < 0.01) discard; }`,
    });
    this.points = new THREE.Points(geo, this.mat);
    this.points.frustumCulled = false;
    this.points.renderOrder = 10;
  }
  burst(origin, count = 40, { colors = [0xffd166, 0xffffff], speed = 3, up = 0.5, gravity = 2.2, size = 0.22, life = 1.1 } = {}) {
    const c = new THREE.Color();
    for (let n = 0; n < count; n++) {
      const i = this.i; this.i = (this.i + 1) % this.max;
      const th = Math.random() * Math.PI * 2; const ph = Math.acos(rand(-1, 1)); const sp = speed * rand(0.35, 1);
      this.pos.set([origin.x, origin.y, origin.z], i * 3);
      this.vel.set([Math.sin(ph) * Math.cos(th) * sp, Math.cos(ph) * sp + up * speed, Math.sin(ph) * Math.sin(th) * sp], i * 3);
      c.set(pick(colors)); this.col.set([c.r, c.g, c.b], i * 3);
      this.base[i] = size * rand(0.6, 1.3); this.ttl[i] = life * rand(0.6, 1.2); this.life[i] = this.ttl[i]; this.grav[i] = gravity;
    }
  }
  update(dt) {
    let live = false;
    for (let i = 0; i < this.max; i++) {
      if (this.life[i] <= 0) { this.alpha[i] = 0; continue; }
      live = true; this.life[i] -= dt;
      const k = Math.max(0, this.life[i] / this.ttl[i]);
      this.vel[i * 3 + 1] -= this.grav[i] * dt;
      this.vel[i * 3] *= 0.985; this.vel[i * 3 + 2] *= 0.985;
      for (let a = 0; a < 3; a++) this.pos[i * 3 + a] += this.vel[i * 3 + a] * dt;
      this.alpha[i] = k * k; this.size[i] = this.base[i] * (0.4 + k);
    }
    if (live || this.dirty) {
      const g = this.points.geometry;
      g.attributes.position.needsUpdate = g.attributes.alpha.needsUpdate = g.attributes.size.needsUpdate = g.attributes.color.needsUpdate = true;
    }
    this.dirty = live;
  }
}

const CONFETTI = [0xff4d6d, 0xffd166, 0x7ee0b0, 0x6fb8ff, 0xffffff, 0xc77dff];
export class Confetti {
  constructor(max = 220) {
    this.max = max;
    this.mesh = new THREE.InstancedMesh(new THREE.PlaneGeometry(0.13, 0.07), new THREE.MeshBasicMaterial({ side: THREE.DoubleSide, toneMapped: false }), max);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.p = Array.from({ length: max }, () => ({ pos: new THREE.Vector3(), vel: new THREE.Vector3(), rot: new THREE.Euler(), spin: new THREE.Vector3(), life: 0 }));
    this.dummy = new THREE.Object3D();
    const c = new THREE.Color();
    for (let i = 0; i < max; i++) { c.set(pick(CONFETTI)); this.mesh.setColorAt(i, c); this.dummy.scale.setScalar(0); this.dummy.updateMatrix(); this.mesh.setMatrixAt(i, this.dummy.matrix); }
    this.cursor = 0;
  }
  burst(origin, count = 120, { spread = 4.5, up = 5.5, area = 0 } = {}) {
    for (let n = 0; n < count; n++) {
      const p = this.p[this.cursor]; this.cursor = (this.cursor + 1) % this.max;
      p.pos.set(origin.x + rand(-area, area), origin.y, origin.z + rand(-area, area));
      p.vel.set(rand(-spread, spread), rand(up * 0.5, up), rand(-spread, spread) * 0.6);
      p.rot.set(rand(0, 6), rand(0, 6), rand(0, 6)); p.spin.set(rand(-9, 9), rand(-9, 9), rand(-9, 9));
      p.life = rand(2.2, 3.6);
    }
  }
  update(dt) {
    let live = false;
    for (let i = 0; i < this.max; i++) {
      const p = this.p[i];
      if (p.life <= 0) continue;
      live = true; p.life -= dt;
      p.vel.y -= 7 * dt; p.vel.multiplyScalar(1 - 0.9 * dt);
      p.pos.addScaledVector(p.vel, dt);
      p.rot.x += p.spin.x * dt; p.rot.y += p.spin.y * dt; p.rot.z += p.spin.z * dt;
      this.dummy.position.copy(p.pos); this.dummy.rotation.copy(p.rot);
      this.dummy.scale.setScalar(p.life > 0.4 ? 1 : Math.max(0, p.life / 0.4));
      this.dummy.updateMatrix(); this.mesh.setMatrixAt(i, this.dummy.matrix);
    }
    if (live || this.dirty) this.mesh.instanceMatrix.needsUpdate = true;
    this.dirty = live;
  }
}

/** A soft bell made from three sine partials. Created lazily on the first click so autoplay rules are respected. */
export class Chime {
  constructor() { this.enabled = true; this.ctx = null; }
  play(step = 0, { big = false } = {}) {
    if (!this.enabled) return;
    try {
      this.ctx ??= new (window.AudioContext || window.webkitAudioContext)();
      if (this.ctx.state === 'suspended') this.ctx.resume();
      const scale = [0, 2, 4, 7, 9, 12, 14, 16];
      const f0 = 523.25 * Math.pow(2, scale[((step % 8) + 8) % 8] / 12);
      const t0 = this.ctx.currentTime;
      const notes = big ? [0, 4, 7, 12] : [0];
      notes.forEach((semi, n) => {
        for (const [mult, vol] of [[1, 0.12], [2.76, 0.04], [5.4, 0.015]]) {
          const o = this.ctx.createOscillator(); const g = this.ctx.createGain();
          o.type = 'sine'; o.frequency.value = f0 * Math.pow(2, semi / 12) * mult;
          const t = t0 + n * 0.07;
          g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(vol, t + 0.01); g.gain.exponentialRampToValueAtTime(0.0001, t + (big ? 1.6 : 1.1));
          o.connect(g).connect(this.ctx.destination); o.start(t); o.stop(t + 1.7);
        }
      });
    } catch { /* audio is a nicety; ignore failures */ }
  }
}
