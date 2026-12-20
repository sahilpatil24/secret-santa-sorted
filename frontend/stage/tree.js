// The centrepiece: a low-poly tree with clickable ornaments, a twinkling garland, a glowing star and gift boxes.
import * as THREE from 'three';
import { rand, pick, glowTexture } from './util.js';

const BAUBLE_COLORS = [0xff4d6d, 0xffd166, 0x6fb8ff, 0xc77dff, 0x7ee0b0, 0xff9f68, 0xffffff];
const GIFT_COLORS = [[0xc81e3f, 0xf4c95d], [0x2a9d8f, 0xfff1c9], [0xf2f2f2, 0xc81e3f], [0x6c4bd1, 0xffd166], [0xe8b04a, 0x1f6b45], [0x2f6fed, 0xffffff]];
const TIERS = [{ y: 0.55, r: 2.0, h: 2.1 }, { y: 1.65, r: 1.58, h: 1.9 }, { y: 2.75, r: 1.17, h: 1.7 }, { y: 3.8, r: 0.78, h: 1.4 }];

export function makeGiftBox(w, h, d, bodyColor, ribbonColor) {
  const g = new THREE.Group();
  const body = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), new THREE.MeshStandardMaterial({ color: bodyColor, roughness: 0.38, metalness: 0.08 }));
  body.position.y = h / 2;
  const rm = new THREE.MeshStandardMaterial({ color: ribbonColor, roughness: 0.28, metalness: 0.55, emissive: ribbonColor, emissiveIntensity: 0.12 });
  const r1 = new THREE.Mesh(new THREE.BoxGeometry(w * 0.2, h * 1.01, d * 1.02), rm); r1.position.y = h / 2;
  const r2 = new THREE.Mesh(new THREE.BoxGeometry(w * 1.02, h * 1.01, d * 0.2), rm); r2.position.y = h / 2;
  const bowA = new THREE.Mesh(new THREE.TorusGeometry(w * 0.17, w * 0.045, 10, 22), rm); bowA.position.set(w * 0.12, h + w * 0.1, 0); bowA.rotation.set(0, 0, 0.6);
  const bowB = bowA.clone(); bowB.position.x = -w * 0.12; bowB.rotation.z = -0.6;
  const knot = new THREE.Mesh(new THREE.SphereGeometry(w * 0.06, 12, 10), rm); knot.position.y = h + w * 0.06;
  g.add(body, r1, r2, bowA, bowB, knot);
  g.userData.parts = [body, r1, r2, bowA, bowB, knot];
  return g;
}

export function createTree() {
  const group = new THREE.Group();
  const spin = new THREE.Group(); group.add(spin);
  const pickables = [];

  // ground disc that fades into the night, plus a soft contact shadow
  const ground = new THREE.Mesh(
    new THREE.CircleGeometry(15, 64),
    new THREE.MeshStandardMaterial({ color: 0x7f93a6, roughness: 1, transparent: true, alphaMap: glowTexture([[0, '#fff'], [0.45, '#bbb'], [1, '#000']]), depthWrite: false }),
  );
  ground.rotation.x = -Math.PI / 2; ground.position.y = -0.01;
  const shadow = new THREE.Mesh(new THREE.CircleGeometry(3.2, 48), new THREE.MeshBasicMaterial({ color: 0x000a14, transparent: true, opacity: 0.55, alphaMap: glowTexture([[0, '#fff'], [0.6, '#888'], [1, '#000']]), depthWrite: false }));
  shadow.rotation.x = -Math.PI / 2; shadow.position.y = 0.01;
  group.add(ground, shadow);

  // trunk and tiers
  const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.34, 0.44, 0.8, 10), new THREE.MeshStandardMaterial({ color: 0x4a2f1b, roughness: 0.9 }));
  trunk.position.y = 0.4; spin.add(trunk);
  const needle = new THREE.MeshStandardMaterial({ color: 0x1f7a4d, roughness: 0.75, flatShading: true, emissive: 0x04281a, emissiveIntensity: 0.6 });
  const snowMat = new THREE.MeshStandardMaterial({ color: 0xf4f9ff, roughness: 0.9, flatShading: true, emissive: 0x20323f, emissiveIntensity: 0.35 });
  for (const t of TIERS) {
    const cone = new THREE.Mesh(new THREE.ConeGeometry(t.r, t.h, 9, 1), needle); cone.position.y = t.y + t.h / 2; cone.rotation.y = rand(0, 1);
    const hc = t.h * 0.46; const cap = new THREE.Mesh(new THREE.ConeGeometry(t.r * 0.46 * 1.04, hc * 1.04, 9, 1), snowMat);
    cap.position.y = t.y + t.h - hc / 2 + 0.02; cap.rotation.y = cone.rotation.y;
    spin.add(cone, cap);
  }

  // star
  const pts = []; for (let i = 0; i < 10; i++) { const a = (i / 10) * Math.PI * 2 + Math.PI / 2; const r = i % 2 ? 0.17 : 0.4; pts.push(new THREE.Vector2(Math.cos(a) * r, Math.sin(a) * r)); }
  const starGeo = new THREE.ExtrudeGeometry(new THREE.Shape(pts), { depth: 0.12, bevelEnabled: true, bevelSize: 0.04, bevelThickness: 0.04, bevelSegments: 2 }); starGeo.translate(0, 0, -0.06);
  const star = new THREE.Mesh(starGeo, new THREE.MeshStandardMaterial({ color: 0xffd166, emissive: 0xffb300, emissiveIntensity: 2.2, roughness: 0.3, metalness: 0.4 }));
  star.position.y = 5.42; star.userData = { kind: 'star' }; spin.add(star); pickables.push(star);
  const halo = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), color: 0xffc34d, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, opacity: 0.5 }));
  halo.scale.set(1.3, 1.3, 1); halo.position.y = 5.42; spin.add(halo);
  const starLight = new THREE.PointLight(0xffc766, 26, 12, 1.6); starLight.position.set(0, 5.2, 0.6); spin.add(starLight);

  // ornaments
  const ornaments = [];
  const orbGeo = new THREE.SphereGeometry(1, 18, 14);
  for (let i = 0; i < 34; i++) {
    const t = TIERS[Math.min(TIERS.length - 1, Math.floor(Math.pow(Math.random(), 0.8) * TIERS.length))];
    const f = rand(0.12, 0.8); const th = rand(0, Math.PI * 2); const rr = t.r * (1 - f) * 1.03;
    const color = pick(BAUBLE_COLORS); const rad = rand(0.1, 0.17);
    const m = new THREE.Mesh(orbGeo, new THREE.MeshStandardMaterial({ color, emissive: color, emissiveIntensity: 0.55, roughness: 0.18, metalness: 0.7 }));
    m.position.set(Math.cos(th) * rr, t.y + f * t.h, Math.sin(th) * rr);
    m.scale.setScalar(rad);
    m.userData = { kind: 'ornament', rad, target: rad, color, step: i, phase: rand(0, 6) };
    spin.add(m); ornaments.push(m); pickables.push(m);
  }

  // garland lights
  const N = 150; const gp = new Float32Array(N * 3); const gc = new Float32Array(N * 3); const gph = new Float32Array(N); const c = new THREE.Color();
  for (let i = 0; i < N; i++) {
    const k = i / N; const y = 0.95 + k * 4.2; const rr = 2.05 * (1 - (y - 0.55) / 4.95) + 0.1; const a = k * Math.PI * 2 * 7.5;
    gp.set([Math.cos(a) * rr, y, Math.sin(a) * rr], i * 3);
    c.set(pick([0xfff1c9, 0xff6b81, 0xffd166, 0x8fd3ff, 0xfff1c9])); gc.set([c.r, c.g, c.b], i * 3); gph[i] = rand(0, 20);
  }
  const gg = new THREE.BufferGeometry();
  gg.setAttribute('position', new THREE.BufferAttribute(gp, 3)); gg.setAttribute('color', new THREE.BufferAttribute(gc, 3)); gg.setAttribute('phase', new THREE.BufferAttribute(gph, 1));
  const garlandMat = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    uniforms: { uTime: { value: 0 }, uPx: { value: 1 } },
    vertexShader: `attribute vec3 color; attribute float phase; uniform float uTime; uniform float uPx; varying vec3 vC; varying float vA;
      void main(){ vC = color; vA = 0.55 + 0.45 * sin(uTime * 2.2 + phase); vec4 mv = modelViewMatrix * vec4(position,1.0); gl_Position = projectionMatrix * mv; gl_PointSize = 0.34 * uPx * (300.0 / -mv.z); }`,
    fragmentShader: 'varying vec3 vC; varying float vA; void main(){ float d = length(gl_PointCoord - 0.5); float a = smoothstep(0.5, 0.0, d) * vA; gl_FragColor = vec4(vC * 1.8, a); }',
  });
  const garland = new THREE.Points(gg, garlandMat); garland.frustumCulled = false; spin.add(garland);

  // decorative gifts at the foot of the tree
  const gifts = new THREE.Group(); group.add(gifts);
  const layout = [[-2.7, 1.6, 1.0, 0.8, 1.0, 0.3], [2.5, 1.9, 0.85, 1.05, 0.85, -0.4], [0.4, 3.0, 1.1, 0.7, 0.9, 0.1], [-1.2, 2.9, 0.7, 0.6, 0.7, 0.7], [1.9, 3.1, 0.75, 0.9, 0.75, 0.2], [-3.3, 0.2, 0.7, 0.7, 0.7, 0.5]];
  layout.forEach(([x, z, w, h, d, rot], i) => {
    const [b, r] = GIFT_COLORS[i % GIFT_COLORS.length];
    const gift = makeGiftBox(w, h, d, b, r); gift.position.set(x, 0, z); gift.rotation.y = rot;
    const parts = gift.userData.parts;
    gift.userData = { kind: 'gift', baseY: 0, hop: 0, phase: i };
    for (const part of parts) { part.userData = { kind: 'gift', owner: gift }; pickables.push(part); }
    gifts.add(gift);
  });

  const lightsFar = new THREE.PointLight(0x7ee0b0, 6, 9, 1.8); lightsFar.position.set(-3.5, 2.5, 2.5); group.add(lightsFar);
  const warm = new THREE.PointLight(0xff6b81, 5, 9, 1.8); warm.position.set(3.5, 1.5, 3); group.add(warm);

  return {
    group, spin, ornaments, gifts, pickables, star, halo, starLight, garlandMat,
    update(t, dt, motion) {
      if (motion) spin.rotation.y += dt * 0.12;
      star.rotation.y = t * 0.9; halo.material.opacity = 0.3 + Math.sin(t * 2.4) * 0.08; starLight.intensity = 24 + Math.sin(t * 3.1) * 3;
      garlandMat.uniforms.uTime.value = t;
      for (const o of ornaments) {
        const u = o.userData; const s = o.scale.x; o.scale.setScalar(s + (u.target - s) * Math.min(1, dt * 12));
        o.material.emissiveIntensity = 0.5 + Math.sin(t * 2 + u.phase) * 0.2 + (u.target > u.rad * 1.05 ? 0.6 : 0);
      }
      for (const g of gifts.children) {
        const u = g.userData; u.hop = Math.max(0, u.hop - dt * 2.2);
        g.position.y = Math.sin(u.hop * Math.PI) * 0.9 * Math.min(1, u.hop * 2 + 0.2) * (u.hop > 0 ? 1 : 0);
        g.rotation.z = Math.sin(t * 1.3 + u.phase) * 0.012;
      }
    },
    setPixelRatio(px) { garlandMat.uniforms.uPx.value = px; },
  };
}
