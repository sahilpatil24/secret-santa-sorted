// The 3D stage: one WebGL canvas that sits behind the whole app and changes scene as you move around.
//   home  - tree, gifts and snow on the right
//   group - the tree wrapped in a ring of baubles, one per person
//   gift  - a big gift box to open; the tree steps back
import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { Tweens, ease, clamp, rand } from './util.js';
import { Sparkles, Confetti, Chime } from './fx.js';
import { createSky } from './sky.js';
import { createTree } from './tree.js';
import { createRevealGift } from './gift.js';
import { createMembers } from './members.js';

const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
const coarse = matchMedia('(pointer: coarse)').matches;
const FOV = 38;

export function createStage(canvas) {
  let renderer;
  try { renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' }); } catch { return null; }
  const params = new URLSearchParams(location.search);
  const quality = { px: Math.min(window.devicePixelRatio || 1, coarse ? 1.5 : 2), bloom: params.get('q') !== 'low', govern: params.get('q') !== 'high' };
  renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 0.95;
  renderer.setPixelRatio(quality.px);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(FOV, 1, 0.1, 300);
  const camBase = new THREE.Vector3(0, 2.7, 12.5); const lookAt = new THREE.Vector3(0, 2.3, 0);
  camera.position.copy(camBase);

  scene.add(new THREE.HemisphereLight(0x9fc6ff, 0x0b1f18, 0.38));
  const moon = new THREE.DirectionalLight(0xbfd8ff, 0.9); moon.position.set(-5, 9, 7); scene.add(moon);

  const tweens = new Tweens();
  const sky = createSky({ snowCount: coarse ? 1300 : 2200, starCount: coarse ? 420 : 700 }); scene.add(sky.group);
  const world = new THREE.Group(); scene.add(world);
  const tree = createTree(); world.add(tree.group);
  const members = createMembers(tweens, null); members.group.visible = false; tree.group.add(members.group);
  const gift = createRevealGift(tweens); const giftWorld = new THREE.Group(); giftWorld.add(gift.group); giftWorld.visible = false; scene.add(giftWorld);
  const sparkles = new Sparkles(); scene.add(sparkles.points);
  const confetti = new Confetti(); scene.add(confetti.mesh);
  const chime = new Chime();

  // post-processing: bloom makes the lights, star and snow glow
  const composer = new EffectComposer(renderer);
  composer.addPass(new RenderPass(scene, camera));
  const bloom = new UnrealBloomPass(new THREE.Vector2(512, 512), 0.5, 0.5, 0.86); composer.addPass(bloom);
  composer.addPass(new OutputPass());
  const bloomBase = { v: 0.62 };

  // ---- state ----
  let mode = 'home'; let listeners = {};
  const pointer = { x: 0, y: 0, sx: 0, sy: 0 }; const raycaster = new THREE.Raycaster(); const plane = new THREE.Plane(new THREE.Vector3(0, 0, 1), 0);
  let hovered = null; let hoverMemberId = null;
  const layoutNow = { wx: 0, wy: 0, wz: 0, ws: 1, gx: 0, gy: 0, gs: 1, tree: 1, ring: 0, gift: 0 };
  const layoutGoal = { ...layoutNow };
  const shake = { a: 0 }; const fovKick = { v: 0 };
  const tmpV = new THREE.Vector3(); const tmpV2 = new THREE.Vector2();

  function computeLayout() {
    const aspect = innerWidth / innerHeight; const wide = aspect > 1.15;
    const visW = 2 * Math.tan((FOV / 2) * Math.PI / 180) * camBase.z * aspect;
    const g = layoutGoal;
    g.tree = 1; g.ring = mode === 'group' ? 1 : 0; g.gift = mode === 'gift' ? 1 : 0;
    if (mode === 'gift') {
      g.wx = wide ? visW * 0.3 : 0; g.wy = wide ? 0 : 2.2; g.wz = -7; g.ws = wide ? 0.8 : 0.5;
      g.gx = 0; g.gy = wide ? 0.1 : 0.85; g.gs = wide ? 1 : 0.82;
    } else if (wide) {
      g.wx = visW * (mode === 'group' ? 0.2 : 0.27); g.wy = mode === 'group' ? -0.3 : -0.15; g.wz = 0; g.ws = mode === 'group' ? 0.8 : 0.92;
    } else {
      g.wx = 0; g.wy = mode === 'group' ? 1.0 : 1.5; g.wz = -2; g.ws = mode === 'group' ? 0.66 : 0.6;
    }
  }

  function resize() {
    const w = innerWidth; const h = innerHeight;
    renderer.setSize(w, h, false); composer.setPixelRatio(quality.px); composer.setSize(w, h);
    camera.aspect = w / h; camera.updateProjectionMatrix();
    for (const o of [sky, tree, sparkles]) o.setPixelRatio?.(quality.px);
    sparkles.mat.uniforms.uPx.value = quality.px;
    computeLayout();
  }
  addEventListener('resize', resize);

  // ---- picking ----
  const pickList = () => (mode === 'gift' ? gift.pickables : [...tree.pickables, ...(mode === 'group' ? members.pickables : [])]);
  function ndc(e) { return tmpV2.set((e.clientX / innerWidth) * 2 - 1, -(e.clientY / innerHeight) * 2 + 1); }
  function pickAt(e) {
    raycaster.setFromCamera(ndc(e), camera);
    const hit = raycaster.intersectObjects(pickList(), false)[0];
    return hit ? { obj: hit.object, point: hit.point } : null;
  }
  function setHover(h) {
    if (hovered?.obj === h?.obj) return;
    if (hovered?.obj.userData.kind === 'ornament') hovered.obj.userData.target = hovered.obj.userData.rad;
    hoverMemberId = null; gift.setHover(false);
    hovered = h;
    const k = h?.obj.userData.kind;
    if (k === 'ornament') h.obj.userData.target = h.obj.userData.rad * 1.7;
    if (k === 'member') hoverMemberId = h.obj.userData.id;
    if (k === 'reveal') gift.setHover(true);
    canvas.style.cursor = h ? 'pointer' : '';
  }

  addEventListener('pointermove', (e) => {
    pointer.x = (e.clientX / innerWidth) * 2 - 1; pointer.y = -((e.clientY / innerHeight) * 2 - 1);
    if (e.target === canvas && e.pointerType !== 'touch') setHover(pickAt(e)); else if (hovered) setHover(null);
  }, { passive: true });

  canvas.addEventListener('click', (e) => {
    const hit = pickAt(e); if (!hit) return;
    const { obj, point } = hit; const u = obj.userData;
    if (u.kind === 'ornament') {
      obj.scale.setScalar(u.rad * 2.6);
      sparkles.burst(point, 36, { colors: [u.color, 0xffffff], speed: 2.4, size: 0.2 }); chime.play(u.step);
    } else if (u.kind === 'star') {
      sparkles.burst(point, 90, { colors: [0xffd166, 0xfff1c9, 0xffffff], speed: 4.2, size: 0.26, life: 1.5 }); chime.play(5, { big: true });
      fovKick.v = 3.5; tweens.to(fovKick, { v: 0 }, 0.9, ease.outCubic); flashBloom(0.95);
    } else if (u.kind === 'gift') {
      u.owner.userData.hop = 1; sparkles.burst(point, 40, { colors: [0xff4d6d, 0xffd166, 0x7ee0b0, 0x6fb8ff], speed: 3 }); chime.play(2);
    } else if (u.kind === 'member') {
      sparkles.burst(point, 30, { colors: [0xffd166, 0xffffff], speed: 2.2 }); chime.play(3 + (u.id.length % 4));
    } else if (u.kind === 'reveal') {
      listeners.giftClick?.();
    }
  });

  function flashBloom(peak = 1.0) {
    bloomBase.v = bloom.strength; bloom.strength = peak;
    tweens.to(bloom, { strength: 0.5 }, 1.2, ease.outCubic);
  }

  // ---- adaptive quality ----
  let frames = 0; let acc = 0;
  function govern(dt) {
    if (!quality.govern || frames > 150) return;
    frames++; if (frames > 30) acc += dt;
    if (frames === 150) {
      const avg = acc / 120;
      if (avg > 1 / 26) { quality.px = 1; quality.bloom = false; bloom.enabled = false; resize(); }
    }
  }

  // ---- loop ----
  const clock = new THREE.Clock(); let t = 0; const motion = !reduced; sky.setMotion(reduced ? 0.15 : 1);
  function frame() {
    requestAnimationFrame(frame);
    const dt = Math.min(0.05, clock.getDelta()); t += dt;
    govern(dt);
    tweens.update(dt);

    pointer.sx += (pointer.x - pointer.sx) * Math.min(1, dt * 3); pointer.sy += (pointer.y - pointer.sy) * Math.min(1, dt * 3);
    const k = Math.min(1, dt * 3.2);
    for (const key of Object.keys(layoutNow)) layoutNow[key] += (layoutGoal[key] - layoutNow[key]) * k;
    world.position.set(layoutNow.wx, layoutNow.wy, layoutNow.wz); world.scale.setScalar(layoutNow.ws);
    giftWorld.position.set(layoutNow.gx, layoutNow.gy, 0); giftWorld.scale.setScalar(layoutNow.gs);
    giftWorld.visible = layoutNow.gift > 0.02; members.group.visible = layoutNow.ring > 0.02;
    tree.gifts.visible = layoutNow.gift < 0.5 && layoutNow.ring < 0.5;

    const par = motion ? 1 : 0;
    camera.position.set(camBase.x + pointer.sx * 0.9 * par + (rand(-1, 1) * shake.a), camBase.y + pointer.sy * 0.45 * par + (rand(-1, 1) * shake.a), camBase.z);
    camera.fov = FOV - fovKick.v; camera.updateProjectionMatrix();
    camera.lookAt(lookAt.x + pointer.sx * 0.25 * par, lookAt.y + pointer.sy * 0.15 * par, 0);

    raycaster.setFromCamera(tmpV2.set(pointer.sx, pointer.sy), camera);
    if (raycaster.ray.intersectPlane(plane, tmpV)) sky.setMouse(tmpV.x, tmpV.y);

    sky.update(t); tree.update(t, dt, motion);
    if (layoutNow.ring > 0.02) members.update(t, dt, motion, hoverMemberId, camera);
    if (giftWorld.visible) gift.update(t, dt, { x: pointer.sx, y: pointer.sy }, motion);
    sparkles.update(dt); confetti.update(dt);
    composer.render(dt);
  }

  // ---- public api ----
  const api = {
    setScene(name) { if (mode === name) return; mode = name; setHover(null); computeLayout(); },
    setMembers(list, opts) {
      const initial = members.items.size === 0;
      const fresh = members.set(list, opts);
      fresh.slice(0, initial ? 8 : 4).forEach((it, n) => setTimeout(() => {
        members.popPosition(it, tmpV);
        sparkles.burst(tmpV, 28, { colors: [0xffd166, 0xffffff, 0x7ee0b0], speed: 2.2 });
        if (!initial) chime.play(n + 1); // a new person arriving gets a chime; the first render stays quiet
      }, 250 + n * 140));
      return fresh.length;
    },
    openGift(name) {
      if (gift.isOpen()) return;
      gift.open(name);
      setTimeout(() => {
        const p = gift.topWorld(new THREE.Vector3());
        sparkles.burst(p, 110, { colors: [0xffd166, 0xfff1c9, 0xff6b81, 0x7ee0b0], speed: 4.6, size: 0.28, life: 1.6, up: 0.6 });
        confetti.burst(p, 150, { spread: 4.2, up: 6.5, area: 0.4 });
        flashBloom(1.05); chime.play(0, { big: true }); shake.a = 0.07; tweens.to(shake, { a: 0 }, 0.6, ease.outCubic);
      }, 280);
    },
    closeGift() { gift.close(); },
    isGiftOpen: () => gift.isOpen(),
    onGiftClick(fn) { listeners.giftClick = fn; },
    celebrate() {
      const top = new THREE.Vector3(0, 7, 1); const at = world.localToWorld(top.clone());
      confetti.burst(at, 160, { spread: 6, up: 2, area: 3.5 });
      sparkles.burst(world.localToWorld(new THREE.Vector3(0, 5.4, 0)), 100, { colors: [0xffd166, 0xffffff, 0xff6b81], speed: 4.5, life: 1.6 });
      flashBloom(1.0); chime.play(4, { big: true });
    },
    pulse() { sparkles.burst(world.localToWorld(new THREE.Vector3(0, 5.4, 0)), 50, { colors: [0xffd166, 0xffffff], speed: 3 }); chime.play(6); },
    setSound(on) { chime.enabled = !!on; },
    get sound() { return chime.enabled; },
    debug: { renderer, quality },
  };

  resize(); frame();
  return api;
}
