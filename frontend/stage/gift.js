// The big gift box for the reveal screen. Click it (or press the button) and the lid flies off,
// light pours out and a name tag rises. The tag texture is only created at the moment of opening.
import * as THREE from 'three';
import { ease, clamp, lerp, glowTexture, tagTexture } from './util.js';

export function createRevealGift(tweens) {
  const group = new THREE.Group();
  const S = 1.9; const H = S * 0.76;
  const bodyMat = new THREE.MeshStandardMaterial({ color: 0xc81e3f, roughness: 0.3, metalness: 0.12, emissive: 0x5a0818, emissiveIntensity: 0.25 });
  const ribMat = new THREE.MeshStandardMaterial({ color: 0xf4c95d, roughness: 0.22, metalness: 0.75, emissive: 0x6a4300, emissiveIntensity: 0.4 });

  const body = new THREE.Group(); group.add(body);
  const box = new THREE.Mesh(new THREE.BoxGeometry(S, H, S), bodyMat); box.position.y = H / 2;
  const r1 = new THREE.Mesh(new THREE.BoxGeometry(S * 0.2, H * 1.002, S * 1.02), ribMat); r1.position.y = H / 2;
  const r2 = new THREE.Mesh(new THREE.BoxGeometry(S * 1.02, H * 1.002, S * 0.2), ribMat); r2.position.y = H / 2;
  body.add(box, r1, r2);

  const lid = new THREE.Group(); lid.position.y = H; group.add(lid);
  const lidBox = new THREE.Mesh(new THREE.BoxGeometry(S * 1.08, S * 0.22, S * 1.08), bodyMat); lidBox.position.y = S * 0.11;
  const l1 = new THREE.Mesh(new THREE.BoxGeometry(S * 0.2, S * 0.225, S * 1.1), ribMat); l1.position.y = S * 0.11;
  const l2 = new THREE.Mesh(new THREE.BoxGeometry(S * 1.1, S * 0.225, S * 0.2), ribMat); l2.position.y = S * 0.11;
  const bowA = new THREE.Mesh(new THREE.TorusGeometry(S * 0.2, S * 0.05, 12, 28), ribMat); bowA.position.set(S * 0.17, S * 0.34, 0); bowA.rotation.z = 0.7;
  const bowB = bowA.clone(); bowB.position.x = -S * 0.17; bowB.rotation.z = -0.7;
  const knot = new THREE.Mesh(new THREE.SphereGeometry(S * 0.075, 14, 12), ribMat); knot.position.y = S * 0.28;
  lid.add(lidBox, l1, l2, bowA, bowB, knot);

  // light from inside the box
  const beam = new THREE.Mesh(
    new THREE.CylinderGeometry(S * 0.5, S * 0.85, 4.5, 32, 1, true),
    new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending,
      uniforms: { uOpen: { value: 0 } },
      vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
      fragmentShader: 'uniform float uOpen; varying vec2 vUv; void main(){ float a = pow(vUv.y, 1.4) * 0.5 * uOpen; gl_FragColor = vec4(1.0, 0.82, 0.45, a); }',
    }),
  );
  beam.position.y = H + 2.25; group.add(beam);
  const glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), color: 0xffc766, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, opacity: 0 }));
  glow.scale.set(6, 6, 1); glow.position.y = H + 0.6; group.add(glow);
  const inner = new THREE.PointLight(0xffc766, 0, 9, 1.4); inner.position.y = H + 0.4; group.add(inner);
  const rim = new THREE.PointLight(0xff6b81, 10, 9, 1.8); rim.position.set(-2.5, 2.5, 2); group.add(rim);

  // the tag
  const tagMat = new THREE.MeshBasicMaterial({ transparent: true, side: THREE.DoubleSide, toneMapped: false });
  const tag = new THREE.Mesh(new THREE.PlaneGeometry(2.3, 1.32), tagMat); tag.visible = false; group.add(tag);

  const pickables = [box, r1, r2, lidBox, l1, l2, bowA, bowB, knot];
  for (const p of pickables) p.userData = { kind: 'reveal' };

  const state = { open: 0, hover: 0, wantHover: 0, shake: 0 };
  let isOpen = false; let nameShown = null;

  async function open(name) {
    if (isOpen) return;
    isOpen = true;
    try { await Promise.race([document.fonts.load('60px "Young Serif"'), new Promise((r) => setTimeout(r, 600))]); } catch { /* fall back to Georgia */ }
    if (!isOpen) return;
    tagMat.map?.dispose(); tagMat.map = tagTexture(name); tagMat.needsUpdate = true; nameShown = name;
    tag.visible = true;
    tweens.to(state, { open: 1 }, 1.15, ease.outBack);
  }
  function close() {
    if (!isOpen) return;
    isOpen = false;
    tweens.to(state, { open: 0 }, 0.55, ease.inOutCubic).then(() => { if (!isOpen) { tag.visible = false; tagMat.map?.dispose(); tagMat.map = null; nameShown = null; } });
  }

  return {
    group, pickables, isOpen: () => isOpen, open, close,
    topWorld(v) { return group.localToWorld(v.set(0, H + 0.5, 0)); },
    setHover(on) { state.wantHover = on && !isOpen ? 1 : 0; },
    update(t, dt, pointer, motion) {
      state.hover += (state.wantHover - state.hover) * Math.min(1, dt * 10);
      const k = state.open; const kc = clamp(k, 0, 1.2);
      const idle = !isOpen && motion ? Math.max(0, Math.sin(t * 1.1 - 1.2)) ** 14 : 0; // a little shake every few seconds
      body.rotation.z = Math.sin(t * 38) * 0.035 * idle; lid.rotation.z = Math.sin(t * 38 + 1) * 0.05 * idle + 0.85 * kc;
      body.position.y = Math.sin(t * 1.4) * 0.05 * (motion ? 1 : 0);
      const s = 1 + state.hover * 0.05; group.scale.setScalar(s);
      lid.position.set(1.75 * kc, H + 3.0 * kc + body.position.y, -0.5 * kc);
      lid.rotation.x = -0.55 * kc; lid.rotation.y = 0.6 * kc;
      bodyMat.emissiveIntensity = 0.25 + state.hover * 0.5 + (1 - clamp(k, 0, 1)) * Math.sin(t * 2) * 0.05;
      beam.material.uniforms.uOpen.value = clamp(k, 0, 1) * (0.85 + Math.sin(t * 3) * 0.15);
      glow.material.opacity = clamp(k, 0, 1) * (0.7 + Math.sin(t * 2.5) * 0.1);
      inner.intensity = 50 * clamp(k, 0, 1);
      if (tag.visible) {
        const e = clamp(k, 0, 1);
        tag.position.set(0, lerp(H * 0.4, H + 2.35, e) + Math.sin(t * 1.6) * 0.07 * e, lerp(0, 1.0, e));
        tag.scale.setScalar(Math.max(0.001, e * 1.3));
        tag.rotation.set(-0.06 + pointer.y * 0.1, pointer.x * 0.35 + Math.sin(t * 0.9) * 0.05, Math.sin(t * 1.2) * 0.03);
      }
    },
    nameShown: () => nameShown,
  };
}
