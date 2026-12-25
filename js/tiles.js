/* Close-up Earth: sharp map tiles that load for the part of the globe you are near, laid just over the whole-Earth map. */
(function () {
  'use strict';
  const T = window.T = window.T || {}, { PI, min, max, sin, cos, acos, sqrt } = Math;
  const LIFT = 1.0002, REACH = 1.35; // earth radii: the lift hides the globe beneath, the reach is where its map starts to blur
  let M = null, group, gl, tiles = [], busy = 0, uploaded = false;
  const fru = new THREE.Frustum(), mat = new THREE.Matrix4(), ball = new THREE.Sphere(), eye = new THREE.Vector3(), light = new THREE.Vector3(), Y = new THREE.Vector3(0, 1, 0);

  function patch(m, x, y) { // same layout as THREE.SphereGeometry, for one tile
    const g = new THREE.SphereGeometry(1, 16, 16, x / m.nx * 2 * PI, 2 * PI / m.nx, y / m.ny * PI, PI / m.ny), uv = g.attributes.uv;
    for (let i = 0; i < uv.count; i++) uv.setXY(i, (x + uv.getX(i)) / m.nx, 1 - (y + 1 - uv.getY(i)) / m.ny); return T.world.squashAll(g, LIFT);
  }
  function init(o) {
    M = o.manifest; gl = o.renderer; group = new THREE.Group(); o.parent.add(group); const lit = new Set(M.lit), b = o.base, q = n => (M.border / (n + 2 * M.border));
    const span = acos(cos(PI / M.nx) * cos(PI / M.ny / 2));
    for (let y = 0; y < M.ny; y++) for (let x = 0; x < M.nx; x++) {
      const th = (y + 0.5) / M.ny * PI, ph = (x + 0.5) / M.nx * 2 * PI;
      tiles.push({ x, y, c: new THREE.Vector3(-cos(ph) * sin(th), cos(th), sin(ph) * sin(th)), span, city: lit.has(x + y * M.nx), mesh: null, day: null, night: null, seen: 0, z: 9,
        make() {
          const u = { day: b.day, aux: b.aux, sun: b.sun, cloudOn: b.cloudOn, lamp: b.lamp, tDay: { value: null }, tNight: { value: null }, on: { value: new THREE.Vector2() }, box: { value: new THREE.Vector4(x / M.nx, 1 - (y + 1) / M.ny, 1 / M.nx, 1 / M.ny) }, edge: { value: new THREE.Vector2(q(M.day), q(M.night)) } };
          this.mesh = new THREE.Mesh(patch(M, x, y), new THREE.ShaderMaterial({ defines: { TILE: 1 }, uniforms: u, vertexShader: o.vertexShader, fragmentShader: o.fragmentShader, depthWrite: false })); this.mesh.renderOrder = 1; this.mesh.visible = false; group.add(this.mesh);
        } });
    }
  }
  // Each image holds 2 by 2 tiles. The download is kept, so coming back to a place needs no network; the decoded image is kept only briefly.
  const files = new Map(), open = new Map();
  const keep = (m, n, make) => { if (!m.has(n)) { const p = make(); m.set(n, p); p.catch(() => m.delete(n)); } return m.get(n); };
  const file = n => keep(files, n, async () => { const r = await fetch(`img/tiles/${n}.webp`); if (!r.ok) throw new Error(r.status); return r.blob(); });
  const sheet = n => keep(open, n, async () => { const b = await createImageBitmap(await file(n)); setTimeout(() => { open.delete(n); b.close(); }, 5e3); return b; });
  async function load(t, k) { // k: 'day' or 'night'
    t[k] = { state: 'loading', at: 0 }; busy++;
    try {
      const n = M[k] + 2 * M.border, im = await createImageBitmap(await sheet(`${k[0]}${t.x >> 1}-${t.y >> 1}`), (t.x & 1) * n, (t.y & 1) * n, n, n), x = new THREE.Texture(im);
      x.flipY = false; x.anisotropy = min(8, gl.capabilities.getMaxAnisotropy()); if (k === 'night') x.format = THREE.RedFormat; x.unpackAlignment = 1; x.needsUpdate = true; x.onUpdate = () => im.close && im.close();
      if (t[k]) t[k] = { state: 'ready', tex: x, at: 0 };
    } catch (e) { t[k] = { state: 'failed', at: performance.now() }; } busy--;
  }
  function drop(t) { for (const k of ['day', 'night']) { if (t[k] && t[k].tex) t[k].tex.dispose(); if (t[k] && t[k].state !== 'loading') t[k] = null; } if (t.mesh) { t.mesh.visible = false; t.mesh.material.uniforms.on.value.set(0, 0); } }

  function update(cam, sun, turn, vw, vh, now) {
    if (!M) return; eye.copy(cam.position).applyAxisAngle(Y, -turn); light.copy(sun).applyAxisAngle(Y, -turn);
    const r = eye.length(), far = acos(min(1, 1 / r)), cap = vw * vh > 6e5 ? 34 : 16; if (r - 1 > REACH) { group.visible = false; return; } group.visible = true;
    fru.setFromProjectionMatrix(mat.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse)); const want = [];
    for (const t of tiles) {
      const a = max(0, eye.angleTo(t.c) - t.span); ball.center.copy(t.c).applyAxisAngle(Y, turn); ball.radius = 2 * sin(t.span / 2);
      t.z = sqrt(max(0, r * r + 1 - 2 * r * cos(a))); if (a < far && t.z < REACH && fru.intersectsSphere(ball)) want.push(t);
    }
    want.sort((a, b) => a.z - b.z); want.length = min(want.length, cap); uploaded = false;
    for (const t of want) {
      t.seen = now; if (!t.mesh) t.make(); const s = light.dot(t.c), need = { day: s > -0.36, night: t.city && s < 0.48 }, u = t.mesh.material.uniforms;
      for (const k of ['day', 'night']) {
        let q = t[k]; if (q && q.state === 'failed' && now - q.at > 2e4) q = t[k] = null; if (need[k] && !q && busy < 4) load(t, k);
        if (q && q.state === 'ready') { if (!q.at) { if (uploaded) continue; uploaded = true; q.at = now; u[k === 'day' ? 'tDay' : 'tNight'].value = q.tex; } u.on.value[k === 'day' ? 'x' : 'y'] = min(1, (now - q.at) / 350 + 0.01); }
      }
      t.mesh.visible = u.on.value.x + u.on.value.y > 0;
    }
    const held = tiles.filter(t => t.day || t.night); for (const t of held) if (t.seen !== now && t.mesh) t.mesh.visible = t.z < REACH * 1.2 && now - t.seen < 4000 && t.mesh.material.uniforms.on.value.x + t.mesh.material.uniforms.on.value.y > 0;
    if (held.length > cap * 1.4) { held.sort((a, b) => a.seen - b.seen || b.z - a.z); for (const t of held.slice(0, held.length - cap)) if (t.seen !== now) drop(t); }
  }
  T.tiles = { init, update, stats: () => ({ ready: tiles.filter(t => t.day && t.day.state === 'ready').length, night: tiles.filter(t => t.night && t.night.state === 'ready').length, shown: tiles.filter(t => t.mesh && t.mesh.visible).length, busy, failed: tiles.filter(t => (t.day && t.day.state === 'failed') || (t.night && t.night.state === 'failed')).length }) };
})();
