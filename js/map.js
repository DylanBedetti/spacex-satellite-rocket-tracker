/* Street-level map for the website version: free satellite images and place names from EOX, streamed as you zoom in.
   Standard web-map squares (level z, column x, row y) are bent onto the globe and picked so the picture stays about one
   image pixel per screen pixel. claude.ai blocks images from other sites, so there this file stays idle. */
(function () {
  'use strict';
  const T = window.T = window.T || {}, { PI, min, max, sin, cos, acos, atan, sinh, sqrt, tan } = Math;
  const HOST = 'https://tiles.maps.eox.at/wmts/1.0.0/', LAYER = { sat: (z, x, y) => `${HOST}s2cloudless-2024_3857/default/g/${z}/${y}/${x}.jpg`, names: (z, x, y) => `${HOST}overlay_bright_3857/default/g/${z}/${y}/${x}.png` };
  const MINZ = 4, MAXZ = 14, NAMES = 8, START = 0.32, FULL = 0.12; // the map fades in between these heights, in Earth radii
  let group = null, gl, sunU, lampU, dead = false, good = 0, bad = 0, busy = 0, lastPick = 0, draw = [], fade = 0;
  const nodes = new Map(), fru = new THREE.Frustum(), M4 = new THREE.Matrix4(), ball = new THREE.Sphere(), eye = new THREE.Vector3();

  const VS = `varying vec2 vUv;varying vec3 vN,vW;void main(){vUv=uv;vN=mat3(modelMatrix)*normal;vW=(modelMatrix*vec4(position,1.)).xyz;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`;
  const FS = `uniform sampler2D sat,names;uniform vec3 sun;uniform float lamp,o,named;varying vec2 vUv;varying vec3 vN,vW;
  void main(){
    vec3 n=normalize(vN),v=normalize(cameraPosition-vW);float s=dot(n,sun),d=smoothstep(-.1,.22,s);
    vec3 c=pow(texture2D(sat,vUv).rgb,vec3(.88))*1.1;
    vec3 col=mix(c*vec3(.075,.095,.150),c*(.12+1.05*pow(max(s,0.),.55)),d);col=mix(col,c,lamp);
    float f=1.-max(dot(n,v),0.);col+=mix(vec3(.02,.05,.12),vec3(.24,.50,.95),max(smoothstep(-.2,.35,s),lamp))*pow(f,3.)*.6;
    // the overlay draws sea boundaries in orange: leave those out, keep land borders
    if(named>0.){vec4 t=texture2D(names,vUv);t*=1.-smoothstep(.06,.16,(t.r-t.b)/max(t.a,.02))*step(c.r*1.05,c.b);col=col*(1.-t.a*named)+t.rgb*named;}
    gl_FragColor=vec4(col,o*max(smoothstep(-.02,.2,s),lamp));}`; // at night the city lights stay until the map is lit

  const latOf = (y, n) => atan(sinh(PI * (1 - 2 * y / n)));
  function node(z, x, y) {
    const key = z + '/' + x + '/' + y; let t = nodes.get(key); if (t) return t;
    const n = 2 ** z, la = latOf(y + 0.5, n), lo = ((x + 0.5) / n * 2 - 1) * PI, c = T.world.surface(la, lo), w = 2 * PI / n * max(cos(la), cos(latOf(y, n)), cos(latOf(y + 1, n)));
    t = { key, z, x, y, c, dir: c.clone().normalize(), r: w * 0.78, texel: 2 * PI * cos(la) / n / 256, state: 0, seen: 0, at: 0, mesh: null }; nodes.set(key, t); return t;
  }
  function build(t) {
    const n = 2 ** t.z, k = t.z < 7 ? 14 : t.z < 10 ? 8 : 4, p = [], nn = [], uv = [], ix = [];
    for (let j = 0; j <= k; j++) for (let i = 0; i <= k; i++) {
      const la = latOf(t.y + j / k, n), lo = ((t.x + i / k) / n * 2 - 1) * PI, q = T.world.surface(la, lo).sub(t.c); p.push(q.x, q.y, q.z); nn.push(cos(la) * cos(lo), sin(la), -cos(la) * sin(lo)); uv.push(i / k, j / k);
      if (i < k && j < k) { const a = j * (k + 1) + i, b = a + 1, c = a + k + 1, d = c + 1; ix.push(a, c, b, b, c, d); }
    }
    const g = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(p, 3)).setAttribute('normal', new THREE.Float32BufferAttribute(nn, 3)).setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); g.setIndex(ix);
    const m = new THREE.ShaderMaterial({ vertexShader: VS, fragmentShader: FS, uniforms: { sat: { value: null }, names: { value: null }, named: { value: 0 }, sun: sunU, lamp: lampU, o: { value: 0 } }, depthTest: false, depthWrite: false, blending: THREE.CustomBlending, blendSrc: THREE.SrcAlphaFactor, blendDst: THREE.OneMinusSrcAlphaFactor, blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneMinusSrcAlphaFactor });
    t.mesh = new THREE.Mesh(g, m); t.mesh.position.copy(t.c); t.mesh.frustumCulled = false; t.mesh.renderOrder = t.z; t.mesh.visible = false; group.add(t.mesh); // coarse squares first, finer ones over them
  }
  async function picture(url, signal) {
    const r = await fetch(url, { signal }); if (r.status === 404) return null; if (!r.ok) throw new Error(r.status);
    const im = await createImageBitmap(await r.blob()), x = new THREE.Texture(im); x.flipY = false; x.anisotropy = min(8, gl.capabilities.getMaxAnisotropy()); x.needsUpdate = true; x.onUpdate = () => im.close && im.close(); return x;
  }
  async function load(t) {
    t.state = 1; busy++; t.stop = new AbortController();
    try {
      const [a, b] = await Promise.all([picture(LAYER.sat(t.z, t.x, t.y), t.stop.signal), t.z >= NAMES ? picture(LAYER.names(t.z, t.x, t.y), t.stop.signal).catch(() => null) : null]);
      if (!a) throw new Error('empty'); build(t); t.mesh.material.uniforms.sat.value = a; if (b) t.mesh.material.uniforms.names.value = b; t.names = !!b; t.state = 2; t.at = 0; good++;
    } catch (e) { if (e.name === 'AbortError') t.state = 0; else { t.state = 3; t.at = performance.now(); if (++bad > 7 && !good) { dead = true; T.world.closest = T.world.nearest.own; } } } // blocked or offline: go back to the built-in map
    busy--;
  }
  function drop(t) { if (t.mesh) { const u = t.mesh.material.uniforms; u.sat.value.dispose(); if (u.names.value) u.names.value.dispose(); t.mesh.geometry.dispose(); t.mesh.material.dispose(); group.remove(t.mesh); } if (t.state === 1) t.stop.abort(); nodes.delete(t.key); }

  function pick(cam, r, vh, now) { // the squares to show for this view, nearest first
    const far = acos(min(1, 1 / r)), k = 2 * tan(cam.fov * PI / 360) / vh, want = (window.devicePixelRatio || 1) > 1.5 ? 0.85 : 1.2, leaves = [];
    fru.setFromProjectionMatrix(M4.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse).multiply(group.matrixWorld));
    const walk = (z, x, y) => {
      const t = node(z, x, y), a = eye.angleTo(t.dir); if (a - t.r * 1.05 > far) return; ball.center.copy(t.c); ball.radius = t.r; if (!fru.intersectsSphere(ball)) return;
      t.d = max(eye.distanceTo(t.c) - t.r * 0.9, r - 1, 1e-4); t.seen = now;
      if (z < MAXZ && t.texel / (t.d * k) > want) { for (let i = 0; i < 4; i++) walk(z + 1, x * 2 + (i & 1), y * 2 + (i >> 1)); return; } if (z >= MINZ) leaves.push(t);
    };
    for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) walk(3, x, y);
    leaves.sort((a, b) => a.d - b.d); return leaves;
  }
  const parent = t => t.z > MINZ ? nodes.get(`${t.z - 1}/${t.x >> 1}/${t.y >> 1}`) : null;
  function finer(t, out, depth) { for (let i = 0; i < 4; i++) { const c = nodes.get(`${t.z + 1}/${t.x * 2 + (i & 1)}/${t.y * 2 + (i >> 1)}`); if (!c) continue; if (c.state === 2) { c.seen = t.seen; out.add(c); } else if (depth) { c.seen = t.seen; finer(c, out, depth - 1); } } }

  function update(cam, turn, vh, now) {
    if (!group || dead) return 0; const r = cam.position.length(), h = T.world.height(); fade = 1 - T.world.util.smooth(FULL, START, h); group.visible = fade > 0; if (!group.visible) return 0;
    eye.copy(cam.position).applyAxisAngle(new THREE.Vector3(0, 1, 0), -turn);
    if (now - lastPick > 110) {
      lastPick = now; group.updateWorldMatrix(true, false); const leaves = pick(cam, max(r, 1.0001), vh, now), show = new Set(), queue = [];
      for (const t of leaves) {
        if (t.state === 3 && now - t.at > 15e3) t.state = 0; if (t.state === 2) { show.add(t); let p = t; if (t.at && now - t.at < 400) while ((p = parent(p))) if (p.state === 2) { p.seen = now; show.add(p); break; } continue; }
        if (t.state === 0) queue.push(t); let p = t, up = 0; while ((p = parent(p))) { up++; if (p.state === 2) { p.seen = now; show.add(p); break; } if (up === 3 && p.state === 0) { p.seen = now; p.d = t.d; if (!queue.includes(p)) queue.unshift(p); } } finer(t, show, 1);
      }
      for (const t of nodes.values()) if (t.state === 1 && now - t.seen > 700) t.stop.abort();
      for (const t of queue) { if (busy >= 12) break; load(t); }
      for (const t of draw) if (!show.has(t)) t.mesh && (t.mesh.visible = false); draw = [...show];
      const cap = vh * innerWidth > 6e5 ? 300 : 170, held = [...nodes.values()].filter(t => t.state === 2 && !show.has(t)); if (held.length + show.size > cap) { held.sort((a, b) => a.seen - b.seen); for (const t of held.slice(0, held.length + show.size - cap)) drop(t); }
      if (nodes.size > 4000) for (const t of nodes.values()) if (!t.state && now - t.seen > 5e3) nodes.delete(t.key);
    }
    let fresh = 0; for (const t of draw) { if (!t.mesh) continue; if (!t.at) { if (fresh++ > 1) continue; t.at = now; } const u = t.mesh.material.uniforms; t.mesh.visible = true; u.o.value = fade * min(1, (now - t.at) / 260 + 0.02); u.named.value = t.names && T.opt.names ? T.world.util.smooth(0.10, 0.05, h) : 0; }
    return fade;
  }
  T.map = {
    init: o => { group = new THREE.Group(); group.renderOrder = 1; gl = o.renderer; sunU = o.sun; lampU = o.lamp; o.parent.add(group); }, update, on: () => !!group && !dead, fade: () => group && !dead ? fade : 0,
    stats: () => { const a = [...nodes.values()]; return { held: a.filter(t => t.state === 2).length, busy, failed: a.filter(t => t.state === 3).length, shown: draw.length, top: draw.reduce((m, t) => max(m, t.z), 0), good, bad, dead, fade: +fade.toFixed(2) }; }
  };
})();
