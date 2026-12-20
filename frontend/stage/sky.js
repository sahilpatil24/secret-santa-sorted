// Night sky with a slow aurora, twinkling stars and interactive snowfall.
import * as THREE from 'three';
import { rand } from './util.js';

export function createSky({ snowCount = 2200, starCount = 700 } = {}) {
  const group = new THREE.Group();

  const skyMat = new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false,
    uniforms: { uTime: { value: 0 } },
    vertexShader: 'varying vec3 vP; void main(){ vP = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
    fragmentShader: `uniform float uTime; varying vec3 vP;
      void main(){
        vec3 d = normalize(vP);
        float h = clamp(d.y * 0.5 + 0.5, 0.0, 1.0);
        vec3 low = vec3(0.020, 0.075, 0.085);
        vec3 mid = vec3(0.010, 0.040, 0.075);
        vec3 top = vec3(0.012, 0.016, 0.045);
        vec3 col = mix(low, mid, smoothstep(0.35, 0.62, h));
        col = mix(col, top, smoothstep(0.55, 0.95, h));
        float wave = sin(d.x * 3.2 + uTime * 0.18 + sin(d.z * 2.1 + uTime * 0.11) * 1.6) * 0.5 + 0.5;
        float wave2 = sin(d.x * 5.1 - uTime * 0.13 + d.y * 4.0) * 0.5 + 0.5;
        float mask = smoothstep(0.08, 0.30, d.y) * (1.0 - smoothstep(0.34, 0.80, d.y));
        col += vec3(0.04, 0.60, 0.42) * pow(wave, 3.0) * mask * 0.34;
        col += vec3(0.42, 0.14, 0.62) * pow(wave2, 5.0) * mask * 0.16;
        gl_FragColor = vec4(col, 1.0);
      }`,
  });
  const sky = new THREE.Mesh(new THREE.SphereGeometry(90, 32, 20), skyMat);
  sky.renderOrder = -10;
  group.add(sky);

  // stars
  const sp = new Float32Array(starCount * 3); const sd = new Float32Array(starCount * 2);
  for (let i = 0; i < starCount; i++) {
    const th = rand(0, Math.PI * 2); const y = rand(-0.05, 1); const r = Math.sqrt(1 - y * y) * 80;
    sp.set([Math.cos(th) * r, y * 80, Math.sin(th) * r - 5], i * 3);
    sd.set([rand(0, 100), rand(0.6, 2.2)], i * 2);
  }
  const sg = new THREE.BufferGeometry();
  sg.setAttribute('position', new THREE.BufferAttribute(sp, 3));
  sg.setAttribute('seed', new THREE.BufferAttribute(sd, 2));
  const starMat = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    uniforms: { uTime: { value: 0 }, uPx: { value: 1 } },
    vertexShader: `attribute vec2 seed; uniform float uTime; uniform float uPx; varying float vA;
      void main(){ vA = 0.45 + 0.55 * sin(uTime * (0.6 + seed.y) + seed.x); gl_PointSize = seed.y * 2.2 * uPx; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
    fragmentShader: 'varying float vA; void main(){ float d = length(gl_PointCoord - 0.5); float a = smoothstep(0.5, 0.0, d) * vA; gl_FragColor = vec4(vec3(0.85,0.93,1.0) * 1.4, a); }',
  });
  const stars = new THREE.Points(sg, starMat); stars.frustumCulled = false; stars.renderOrder = -9;
  group.add(stars);

  // snow: all motion is in the vertex shader, and the pointer pushes flakes aside
  const base = new Float32Array(snowCount * 3); const seed = new Float32Array(snowCount * 4); const sz = new Float32Array(snowCount);
  for (let i = 0; i < snowCount; i++) {
    base.set([rand(-15, 15), rand(0, 16), rand(-11, 7)], i * 3);
    seed.set([Math.random(), Math.random(), Math.random(), rand(0.25, 0.9)], i * 4);
    sz[i] = rand(0.5, 2.1);
  }
  const ng = new THREE.BufferGeometry();
  ng.setAttribute('position', new THREE.BufferAttribute(base, 3));
  ng.setAttribute('seed', new THREE.BufferAttribute(seed, 4));
  ng.setAttribute('sz', new THREE.BufferAttribute(sz, 1));
  const snowMat = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    uniforms: { uTime: { value: 0 }, uMouse: { value: new THREE.Vector3(999, 999, 0) }, uPx: { value: 1 }, uMotion: { value: 1 } },
    vertexShader: `attribute vec4 seed; attribute float sz; uniform float uTime; uniform vec3 uMouse; uniform float uPx; uniform float uMotion; varying float vA;
      void main(){
        vec3 p = position;
        float t = uTime * uMotion;
        p.y = mod(p.y - t * seed.w, 16.0) - 3.0;
        p.x += sin(t * 0.45 + seed.x * 6.283) * 0.55;
        p.z += cos(t * 0.35 + seed.y * 6.283) * 0.45;
        vec2 d = p.xy - uMouse.xy; float dist = length(d);
        p.xy += normalize(d + vec2(1e-4)) * exp(-dist * dist * 0.30) * 1.5;
        vec4 mv = modelViewMatrix * vec4(p, 1.0);
        gl_Position = projectionMatrix * mv;
        gl_PointSize = sz * uPx * (42.0 / -mv.z);
        vA = smoothstep(-3.0, -1.2, p.y) * clamp(sz * 0.55, 0.3, 1.0);
      }`,
    fragmentShader: 'varying float vA; void main(){ float d = length(gl_PointCoord - 0.5); float a = smoothstep(0.5, 0.08, d) * vA; if (a < 0.01) discard; gl_FragColor = vec4(0.92, 0.97, 1.0, a * 0.8); }',
  });
  const snow = new THREE.Points(ng, snowMat); snow.frustumCulled = false; snow.renderOrder = 5;
  group.add(snow);

  return {
    group,
    snowMat,
    update(t) { skyMat.uniforms.uTime.value = t; starMat.uniforms.uTime.value = t; snowMat.uniforms.uTime.value = t; },
    setPixelRatio(px) { starMat.uniforms.uPx.value = px; snowMat.uniforms.uPx.value = px; },
    setMouse(x, y) { snowMat.uniforms.uMouse.value.set(x, y, 0); },
    setMotion(v) { snowMat.uniforms.uMotion.value = v; },
  };
}
