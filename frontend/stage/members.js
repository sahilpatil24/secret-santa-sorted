// A ring of glowing baubles around the tree: one per person in the exchange.
// It shows who has joined and who has added a wishlist. It never shows who drew whom.
import * as THREE from 'three';
import { ease, clamp, glowTexture, labelSprite, disposeTree } from './util.js';

const PER_RING = 8;

export function createMembers(tweens, sparkles) {
  const group = new THREE.Group();
  const items = new Map();
  const pickables = [];
  const baubleGeo = new THREE.SphereGeometry(1, 24, 18);
  const capGeo = new THREE.CylinderGeometry(0.28, 0.34, 0.3, 10);
  const capMat = new THREE.MeshStandardMaterial({ color: 0xffd166, metalness: 0.9, roughness: 0.25 });
  const wrapGeo = new THREE.TorusGeometry(1.02, 0.07, 8, 28);
  const wrapMat = new THREE.MeshStandardMaterial({ color: 0xf4c95d, metalness: 0.8, roughness: 0.25, emissive: 0x6a4300, emissiveIntensity: 0.4 });
  const tmp = new THREE.Vector3();
  let wrapped = false;

  function styleFor(item) {
    const warm = item.hasWishlist;
    const color = warm ? 0xffc34d : 0x8ec9e8;
    item.mat.color.setHex(color); item.mat.emissive.setHex(warm ? 0xff9d1c : 0x2b7fa8);
    item.baseGlow = warm ? 0.95 : 0.35;
    item.halo.material.color.setHex(warm ? 0xffc34d : 0x6fb8ff);
    item.halo.material.opacity = warm ? 0.55 : 0.18;
    item.wrap.visible = wrapped;
  }

  function create(m, meId) {
    const root = new THREE.Group();
    const me = m.id === meId; const radius = me ? 0.34 : 0.27;
    const mat = new THREE.MeshStandardMaterial({ roughness: 0.12, metalness: 0.75 });
    const bauble = new THREE.Mesh(baubleGeo, mat); bauble.scale.setScalar(radius);
    bauble.userData = { kind: 'member', id: m.id };
    const cap = new THREE.Mesh(capGeo, capMat); cap.scale.setScalar(radius * 0.7); cap.position.y = radius * 1.05;
    const halo = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }));
    halo.scale.setScalar(radius * 6);
    const wrap = new THREE.Mesh(wrapGeo, wrapMat); wrap.scale.setScalar(radius); wrap.rotation.x = Math.PI / 2; wrap.visible = false;
    const wrap2 = wrap.clone(); wrap2.rotation.set(0, 0, 0); root.add(wrap2);
    wrap2.visible = false;
    const label = labelSprite(me ? `${m.displayName} (you)` : m.displayName, { me, scale: me ? 1.1 : 1 });
    label.position.y = radius + 0.62;
    root.add(bauble, cap, halo, wrap, label);
    const item = { id: m.id, root, bauble, mat, halo, wrap, wrap2, label, me, radius, hasWishlist: !!m.hasWishlist, birth: { s: 0 }, ang: 0, y: 1, r: 3.2, tAng: 0, tY: 1, tR: 3.2, phase: Math.random() * 6, hover: 0, wantHover: 0, baseGlow: 0.5, leaving: false, name: m.displayName };
    root.scale.setScalar(0.0001);
    group.add(root); pickables.push(bauble); items.set(m.id, item);
    styleFor(item);
    return item;
  }

  function layout() {
    const live = [...items.values()].filter((i) => !i.leaving);
    const n = live.length; const rings = Math.max(1, Math.ceil(n / PER_RING)); const per = Math.ceil(n / rings);
    live.forEach((it, idx) => {
      const ring = Math.floor(idx / per); const j = idx % per; const inRing = Math.min(per, n - ring * per);
      it.tAng = (j / inRing) * Math.PI * 2 + ring * 0.5; it.tY = 1.05 + ring * 0.95; it.tR = 3.35 - ring * 0.4;
      if (it.birth.s === 0 && !it.born) { it.ang = it.tAng; it.y = it.tY + 1.5; it.r = it.tR; }
    });
  }

  return {
    group, pickables, items,
    set(list, { meId, status }) {
      wrapped = status === 'drawn' || status === 'repairing';
      const ids = new Set(list.map((m) => m.id));
      const fresh = [];
      for (const m of list) {
        let it = items.get(m.id);
        if (!it) { it = create(m, meId); fresh.push(it); }
        else { it.hasWishlist = !!m.hasWishlist; }
        styleFor(it);
      }
      for (const it of items.values()) {
        if (!ids.has(it.id) && !it.leaving) {
          it.leaving = true;
          tweens.to(it.birth, { s: 0 }, 0.45, ease.inOutCubic).then(() => {
            group.remove(it.root); disposeTree(it.root); pickables.splice(pickables.indexOf(it.bauble), 1); items.delete(it.id); layout();
          });
        }
      }
      layout();
      fresh.forEach((it, n) => {
        it.born = true;
        tweens.to(it.birth, { s: 1 }, 1.0, ease.outElastic, n * 0.12);
      });
      return fresh;
    },
    popPosition(it, v) { return it.bauble.getWorldPosition(v); },
    update(t, dt, motion, hoverId, camera) {
      let slow = 1;
      if (hoverId) slow = 0.1;
      this.spin = (this.spin ?? 0) + (motion ? dt * 0.11 * slow : 0);
      group.rotation.y = this.spin;
      group.getWorldPosition(tmp); const cz = tmp.z;
      for (const it of items.values()) {
        const dAng = ((it.tAng - it.ang + Math.PI * 3) % (Math.PI * 2)) - Math.PI;
        it.ang += dAng * Math.min(1, dt * 3); it.y += (it.tY - it.y) * Math.min(1, dt * 3); it.r += (it.tR - it.r) * Math.min(1, dt * 3);
        const bob = Math.sin(t * 1.4 + it.phase) * 0.09;
        it.root.position.set(Math.cos(it.ang) * it.r, it.y + bob, Math.sin(it.ang) * it.r);
        it.wantHover = hoverId === it.id ? 1 : 0; it.hover += (it.wantHover - it.hover) * Math.min(1, dt * 10);
        it.root.scale.setScalar(Math.max(0.0001, it.birth.s) * (1 + it.hover * 0.22));
        const pulse = it.me ? 0.25 + Math.sin(t * 3) * 0.2 : 0;
        it.mat.emissiveIntensity = it.baseGlow + pulse + it.hover * 0.7;
        it.halo.scale.setScalar(it.radius * (it.hasWishlist ? 6.5 : 5) * (1 + (it.me ? Math.sin(t * 3) * 0.12 : 0)));
        it.wrap.visible = it.wrap2.visible = wrapped; it.wrap.rotation.z = it.wrap2.rotation.y = t * 0.6;
        it.root.getWorldPosition(tmp);
        const front = clamp((tmp.z - cz) / it.r * 0.5 + 0.5, 0, 1);
        it.label.material.opacity = (0.28 + 0.72 * front) * clamp(it.birth.s, 0, 1) * (1 + it.hover * 0.3);
      }
    },
  };
}
