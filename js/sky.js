/* Sky view: phone orientation, camera, compass correction, and the 2D overlay (labels, reticle, guide arrow)
   that is also used by the globe. */
(function () {
  'use strict';
  const T = window.T, W = T.world, A = Astro, { RE, D } = A, { sin, cos, max, min, abs, hypot, atan2, PI } = Math, clamp = W.util.clamp;
  const K = T.sky = { sensor: false, camera: false, lock: -1, target: null, yaw: 0, state: 'idle', msg: '' };
  const ORI = window.DeviceOrientationEvent, MOT = window.DeviceMotionEvent;
  K.phone = matchMedia('(pointer: coarse)').matches && !!ORI;
  let raw = null, seen = 0, absolute = false, iosOff = null, grid = null, ctx, video;
  const wrap = a => ((a + 540) % 360 + 360) % 360 - 180;

  // ---------------------------------------------------------------- permission and sensors
  const permsReady = (async () => { try { return window.claude && claude.use ? await claude.use('permissions') : null; } catch { return null; } })();
  let perms = null; permsReady.then(async p => { perms = p; if (p && await state('motion') === 'unavailable' && !K.sensor) { K.state = 'off'; K.msg = 'motion'; if (T.view === 'sky') T.ui.sky(); } });
  const state = async n => { try { return perms ? await perms.state(n) : null; } catch { return null; } };

  function onOri(e) {
    if (e.alpha == null && e.webkitCompassHeading == null) return;
    if (e.type === 'deviceorientationabsolute') absolute = true; else if (absolute) return;
    seen = performance.now(); raw = { a: e.alpha || 0, b: e.beta || 0, g: e.gamma || 0 };
    if (e.webkitCompassHeading >= 0 && !(e.webkitCompassAccuracy < 0)) {
      // iOS: alpha starts anywhere; the compass reading refers to the top edge, which only means something while the phone is part-way up
      const o = wrap(e.webkitCompassHeading - (360 - raw.a)), ok = raw.b > 15 && raw.b < 75 && abs(raw.g) < 50;
      if (iosOff == null) iosOff = o; else if (ok) iosOff += wrap(o - iosOff) * 0.06; K.compass = true;
    } else K.compass = absolute || e.absolute;
  }
  function listen() { addEventListener('deviceorientationabsolute', onOri); addEventListener('deviceorientation', onOri); }
  function unlisten() { removeEventListener('deviceorientationabsolute', onOri); removeEventListener('deviceorientation', onOri); }

  K.needsTap = !!((ORI && ORI.requestPermission) || (MOT && MOT.requestPermission));
  K.enable = async function (resumed) { // must run straight from a tap where the browser asks (iPhone)
    const ask = ORI && ORI.requestPermission ? ORI : MOT && MOT.requestPermission ? MOT : null, native = ask ? ask.requestPermission().catch(() => 'denied') : Promise.resolve('granted');
    K.state = 'asking'; K.msg = ''; T.ui.sky(); let n = await native;
    if (perms && resumed !== true) {
      const need = []; for (const c of ['motion', 'camera']) { const s = await state(c); if (s !== 'granted' && s !== 'unavailable' && s !== 'denied') need.push(c); }
      if (need.length) { T.save('resume', Date.now()); history.replaceState(null, '', '#sky'); try { await perms.request(need); } catch { } } // allowing reloads the page
    }
    if (n !== 'granted' && ask) n = await ask.requestPermission().catch(() => 'denied');
    listen(); const t0 = performance.now(); while (performance.now() - t0 < 1600 && !seen) await new Promise(r => setTimeout(r, 60));
    if (seen) { K.sensor = true; K.state = 'on'; K.yaw = 0; } else { unlisten(); K.state = 'off'; const s = await state('motion'); K.msg = s === 'denied' ? 'Motion access is turned off for this page. Turn it on in the page’s Permissions menu, then try again.' : 'motion'; }
    await K.cameraOn(true); T.ui.sky();
  };
  K.disable = function () { unlisten(); seen = 0; raw = null; iosOff = null; absolute = false; K.sensor = false; K.state = 'idle'; W.sky.fwd = W.sky.up = null; K.cameraOff(); };
  K.cameraOn = async function (quiet) {
    video = video || document.getElementById('cam');
    try {
      const s = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } } });
      if (W.mode !== 'sky') { s.getTracks().forEach(t => t.stop()); return; }
      video.srcObject = s; await video.play(); K.camera = W.video = true; video.hidden = false; K.camMsg = '';
    } catch (e) { K.camera = W.video = false; K.camMsg = e && e.name === 'NotFoundError' ? 'No camera found here.' : 'The camera isn’t available to this page here.'; if (!quiet) T.toast(K.camMsg); }
  };
  K.cameraOff = function () { if (video && video.srcObject) { video.srcObject.getTracks().forEach(t => t.stop()); video.srcObject = null; } if (video) video.hidden = true; K.camera = W.video = false; W.sky.fov = 62; K.zoom = 1; };
  K.zoom = 1;
  function matchCamera() { // field of view of the visible crop, taking a typical phone main camera (63 degrees on its long side in video)
    const w = video.videoWidth, h = video.videoHeight; if (!w) return; const [X, Y] = W.size, s = max(X / w, Y / h), f = max(w, h) / 2 / Math.tan(31.5 * D) * s * K.zoom;
    W.sky.fov = 2 * Math.atan(Y / 2 / f) / D; video.style.transform = K.zoom > 1 ? `scale(${K.zoom})` : '';
  }
  K.declination = (lat, lon) => { if (!grid) return 0; const y = clamp((lat + 80) / 10, 0, 15.999), x = clamp((lon + 180) / 10, 0, 35.999), i = y | 0, j = x | 0, u = y - i, v = x - j, l = (a, b, t) => a + wrap(b - a) * t; return l(l(grid[i][j], grid[i][j + 1], v), l(grid[i + 1][j], grid[i + 1][j + 1], v), u); };
  K.setGrid = g => { grid = g; };

  function pointing() { // phone attitude to forward/up in east-north-up axes
    const a = raw.a * D, b = raw.b * D, g = raw.g * D, cA = cos(a), sA = sin(a), cB = cos(b), sB = sin(b), cG = cos(g), sG = sin(g);
    const X = [cA * cG - sA * sB * sG, cG * sA + cA * sB * sG, -cB * sG], Y = [-sA * cB, cA * cB, sB], Z = [cA * sG + cG * sA * sB, sA * sG - cA * cG * sB, cB * cG];
    const so = (screen.orientation && screen.orientation.angle != null ? screen.orientation.angle : window.orientation || 0) * D, up = X.map((x, i) => x * sin(so) + Y[i] * cos(so)), fw = Z.map(z => -z);
    const y = ((iosOff || 0) + (T.obs ? K.declination(T.obs.lat, T.obs.lon) : 0) + K.yaw) * D, c = cos(y), s = sin(y), turn = v => [v[0] * c + v[1] * s, -v[0] * s + v[1] * c, v[2]];
    return [turn(fw), turn(up)];
  }
  K.step = function (dt) {
    if (K.camera) matchCamera(); if (!K.sensor || !raw) return; const s = W.sky, [f, u] = pointing();
    if (!s.fwd) { s.fwd = f; s.up = u; } else {
      const gap = Math.acos(clamp(A.dot(s.fwd, f), -1, 1)), k = 1 - Math.exp(-dt * (6 + min(gap * 90, 22)));
      s.fwd = A.norm(s.fwd.map((v, i) => v + (f[i] - v) * k)); let q = s.up.map((v, i) => v + (u[i] - v) * k); const d = A.dot(q, s.fwd); s.up = A.norm(q.map((v, i) => v - d * s.fwd[i]));
    }
    s.az = (atan2(s.fwd[0], s.fwd[1]) / D + 360) % 360; s.el = Math.asin(clamp(s.fwd[2], -1, 1)) / D;
  };
  K.alignTo = function (name) { const b = bodies().find(b => b.name === name); if (b) { K.yaw = wrap(K.yaw + wrap(b.az - W.sky.az)); T.toast(`Lined up with ${name === 'Sun' || name === 'Moon' ? 'the ' : ''}${name}`); } };

  // ---------------------------------------------------------------- what is in the sky
  function bodies() {
    const o = W.here.o, t = W.t, m = A.moon(t), out = [{ name: 'Sun', ...A.aim(o, W.sunV) }, { name: 'Moon', ...A.look(o, m) }];
    for (const p of A.planets(t)) out.push({ name: p.name, ...A.aim(o, p.dir) }); const r = A.roadster(t); out.push({ name: 'Tesla Roadster', far: true, ...A.aim(o, r.dir) }); return out;
  }
  K.bodies = () => W.here ? bodies() : [];
  let over = { all: 0, lit: 0, at: 0 };
  K.overhead = function () { // everything above 10 degrees, twice a second
    const now = performance.now(); if (now - over.at < 500 || !T.obs || !W.tick) return over; const o = A.site(T.obs.lat, T.obs.lon, W.t), q = [0, 0, 0]; let all = 0, lit = 0;
    for (let i = 0; i < W.n; i++) { if (T.sats.kind[i] !== 'S' || !W.pos(i, q)) continue; const x = q[0] - o.p[0], y = q[1] - o.p[1], z = q[2] - o.p[2], u = x * o.u[0] + y * o.u[1] + z * o.u[2]; if (u > 0.1736 * hypot(x, y, z)) { all++; if (A.lit(q, W.sunV)) lit++; } }
    return over = { all, lit, at: now, dark: Math.asin(A.dot(W.sunV, o.u)) / D < -6, sun: Math.asin(A.dot(W.sunV, o.u)) / D };
  };
  function findLock() { // nearest satellite to the middle of the view, preferring rockets and crewed craft
    const o = W.here.o, d = new THREE.Vector3(0, 0, -1).applyQuaternion(W.camera.quaternion), f = [d.x, -d.z, d.y], q = [0, 0, 0], lim = min(9, W.fov * 0.13) * D; let best = -1, bs = lim, bestAng = 0;
    for (let i = 0; i < W.n; i++) {
      if (!W.shown(i) || !W.pos(i, q)) continue; const x = q[0] - o.p[0], y = q[1] - o.p[1], z = q[2] - o.p[2], r = hypot(x, y, z), c = (x * f[0] + y * f[1] + z * f[2]) / r; if (c < 0.95) continue;
      if (x * o.u[0] + y * o.u[1] + z * o.u[2] < 0 || (W.eyes && !(over.dark && A.lit(q, W.sunV)))) continue;
      let a = Math.acos(min(1, c)); const kd = T.sats.kind[i]; if (kd === 'I' || kd === 'C') a *= 0.5; else if (kd === 'R' && r < 4000) a *= 0.75; if (i === K.lock) a *= 0.72; if (T.target === i) a *= 0.4; if (a < bs) { bs = a; best = i; bestAng = a; }
    } return best;
  }

  // ---------------------------------------------------------------- overlay
  let boxes = [];
  const fits = (x, y, w, h) => { for (const b of boxes) if (x < b[0] + b[2] && x + w > b[0] && y < b[1] + b[3] && y + h > b[1]) return false; boxes.push([x, y, w, h]); return true; };
  function text(s, x, y, o = {}) {
    if (y < 66 && !o.force) return false;
    ctx.font = `${o.w || 500} ${o.s || 14}px Barlow, "Helvetica Neue", Arial, sans-serif`; const w = ctx.measureText(s).width, h = (o.s || 14) + 5, X = o.c ? x - w / 2 : x + w > W.size[0] - 6 && x - w > 40 ? x - w - 30 : x; if (!o.force && !fits(X - 4, y - h + 3, w + 8, h + 2)) return false; if (o.force) boxes.push([X - 4, y - h + 3, w + 8, h + 2]);
    ctx.lineWidth = 3.5; ctx.strokeStyle = `rgba(2,5,10,${o.k || 0.72})`; ctx.lineJoin = 'round'; ctx.strokeText(s, X, y); ctx.fillStyle = o.f || '#eef3f7'; ctx.fillText(s, X, y); return true;
  }
  function corners(x, y, r, c, g = 0.45) { ctx.strokeStyle = c; ctx.lineWidth = 1.8; ctx.beginPath(); for (const [a, b] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) { ctx.moveTo(x + a * r, y + b * r * (1 - g)); ctx.lineTo(x + a * r, y + b * r); ctx.lineTo(x + a * r * (1 - g), y + b * r); } ctx.stroke(); }
  const dirPt = (az, el) => W.project(W.camera.position.clone().add(W.skyDir(az, el, W.here).multiplyScalar(50)));
  let lockT = 0;

  K.draw = function (canvas, real) {
    ctx = ctx || canvas.getContext('2d'); const [X, Y] = W.size, k = W.dpr; if (canvas.width !== Math.round(X * k) || canvas.height !== Math.round(Y * k)) { canvas.width = Math.round(X * k); canvas.height = Math.round(Y * k); }
    ctx.setTransform(k, 0, 0, k, 0, 0); ctx.clearRect(0, 0, X, Y); boxes = []; if (!T.sats) return;
    const M = document.documentElement.clientWidth > 900 ? 0 : 1, safeB = T.ui ? T.ui.bottom() : 0;
    if (W.inSky) return drawSky(X, Y, real); if (W.mode === 'sky') return;
    const sel = W.sel;
    if (sel >= 0) { const p = W.pos(sel); if (p) { const w = W.toWorld(p), s = W.project(w); if (s.on && !W.hidden(w) && W.mode === 'globe') { corners(s.x, s.y, 13, '#fff'); text(T.name(sel), s.x + 20, s.y + 5, { w: 600, s: 15, force: 1 }); } } }
    if (W.mode !== 'globe') return;
    for (const i of T.special) { if (i === sel || !W.shown(i)) continue; const p = W.pos(i); if (!p) continue; const w = W.toWorld(p), s = W.project(w); if (s.on && s.x > -20 && s.x < X && !W.hidden(w)) text(T.short(i), s.x + 9, s.y + 5, { f: '#8fe0d3', w: 600 }); }
    if (T.opt.pads) for (const p of W.pads || []) { const w = W.ecefWorld(p.lat, p.lon, W.lift || 1.003), s = W.project(w); if (s.on && !W.hidden(w) && (p.next || W.cam.d < 2.6)) text(p.next ? `Next launch: ${p.short}` : p.short, s.x + (p.next ? 16 : 10), s.y + (p.next ? -8 : 5), p.next ? { f: '#ffb39b', w: 600 } : {}); }
    if (T.obs) { const w = W.ecefWorld(T.obs.lat, T.obs.lon, W.lift || 1.003), s = W.project(w); if (s.on && !W.hidden(w)) text(T.obs.guess ? T.obs.name : 'You', s.x + 12, s.y + 7, { w: 600 }) || text(T.obs.guess ? T.obs.name : 'You', s.x + 12, s.y + 24, { w: 600 }); }
  };

  function drawSky(X, Y, real) {
    const c = [X / 2, Y / 2], here = W.here, q = [0, 0, 0], o = here.o; K.overhead();
    if (real - lockT > 90) { lockT = real; const l = findLock(); if (l !== K.lock) { K.lock = l; if (l >= 0 && navigator.vibrate && K.sensor) try { navigator.vibrate(12); } catch { } T.ui.lock(); } }
    // horizon names and heights
    const names = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
    names.forEach((n, i) => { const p = dirPt(i * 45, 0); if (p.on) text(n, p.x, p.y + 24, { c: 1, w: 600, s: n.length > 1 ? 15 : 20, f: n === 'N' ? '#ff9d80' : '#eef3f7' }); });
    const az0 = Math.round(W.sky.az / 30) * 30; for (const e of [30, 60]) { const p = dirPt(az0, e); if (p.on) text(e + '°', p.x + 6, p.y - 6, { s: 13, f: '#a9b8c6' }); }
    trails(o);
    // reticle
    const lk = K.lock; ctx.strokeStyle = 'rgba(255,255,255,.55)'; ctx.lineWidth = 1.5; const rr = min(X, Y) * 0.17; ctx.beginPath(); ctx.arc(c[0], c[1], rr, 0, 7); ctx.stroke(); ctx.beginPath(); for (const a of [0, 90, 180, 270]) { ctx.moveTo(c[0] + cos(a * D) * (rr - 6), c[1] + sin(a * D) * (rr - 6)); ctx.lineTo(c[0] + cos(a * D) * (rr + 6), c[1] + sin(a * D) * (rr + 6)); } ctx.stroke();
    if (lk >= 0 && W.pos(lk, q)) { const s = W.project(W.toWorld(q)), t = T.tint(lk); corners(s.x, s.y, 15 + (W.calm ? 0 : sin(real / 180) * 1.5), '#fff'); ctx.strokeStyle = 'rgba(255,255,255,.5)'; ctx.lineWidth = 1; const a = atan2(s.y - c[1], s.x - c[0]), d = hypot(s.x - c[0], s.y - c[1]); if (d > 26) { ctx.beginPath(); ctx.moveTo(c[0], c[1]); ctx.lineTo(s.x - cos(a) * 20, s.y - sin(a) * 20); ctx.stroke(); } text(T.name(lk), s.x + 22, s.y + 5, { w: 600, s: 16, force: 1 }); }
    // Sun, Moon, planets, the Roadster
    for (const b of bodies()) {
      if (b.el < 0) continue; const s = dirPt(b.az, b.el); if (!s.on || s.x < -40 || s.x > X + 40 || s.y < -40 || s.y > Y + 40) continue;
      if (b.far) { ctx.strokeStyle = '#ff8f8f'; ctx.lineWidth = 1.6; ctx.beginPath(); ctx.arc(s.x, s.y, 6, 0, 7); ctx.moveTo(s.x - 10, s.y); ctx.lineTo(s.x + 10, s.y); ctx.stroke(); }
      else if (b.name !== 'Sun' && b.name !== 'Moon') { ctx.fillStyle = b.name === 'Mars' ? '#ffb08a' : '#fff3d6'; ctx.beginPath(); ctx.arc(s.x, s.y, b.name === 'Venus' || b.name === 'Jupiter' ? 4 : 3, 0, 7); ctx.fill(); }
      const h = b.name === 'Moon' || b.name === 'Sun' ? 24 : 12; text(b.name, s.x + h, s.y + 5, { f: b.far ? '#ffb3b3' : '#ffe9bd' });
    }
    for (const i of T.special) { if (i === lk || !W.shown(i) || !W.pos(i, q) || A.look(o, q).el < 0) continue; const s = W.project(W.toWorld(q)); if (s.on && s.x > 0 && s.x < X) text(T.short(i), s.x + 12, s.y + 5, { f: '#8fe0d3', w: 600 }); }
    if (T.stars && (over.dark || K.camera)) for (const s of T.stars) { if (!s[4] || s[2] > (W.fov < 45 ? 2.6 : 1.5)) continue; const v = A.radec(s[0], s[1]); if (A.dot(v, o.u) < 0.02) continue; const p = W.project(W.camera.position.clone().add(W.toWorld(v, 50))); if (p.on && p.x > 0 && p.x < X && p.y > 60 && p.y < Y) text(s[4], p.x + 8, p.y + 4, { s: 13, f: 'rgba(200,214,230,.8)', k: 0.5 }); }
    if (T.conNames && T.opt.constellations && over.dark && !K.camera) for (const n of T.conNames) { const v = A.radec(n[1], n[2]); if (n[3] > 2 || A.dot(v, o.u) < 0.05) continue; const p = W.project(W.camera.position.clone().add(W.toWorld(v, 50))); if (p.on && p.x > 0 && p.x < X && p.y > 60 && p.y < Y) text(n[0], p.x, p.y, { c: 1, s: 13, f: 'rgba(150,176,208,.62)', k: 0.3 }); }
    // guide to the chosen target
    const g = T.target != null ? guide() : null; K.guide = g; if (g && g.el > -1 && g.ang > 7) {
      const a = atan2(g.sy, g.sx), R = rr + 26, x = c[0] + cos(a) * R, y = c[1] + sin(a) * R; ctx.save(); ctx.translate(x, y); ctx.rotate(a); ctx.fillStyle = '#e8582a'; ctx.strokeStyle = 'rgba(2,5,10,.7)'; ctx.lineWidth = 3; ctx.beginPath(); ctx.moveTo(18, 0); ctx.lineTo(-9, -12); ctx.lineTo(-3, 0); ctx.lineTo(-9, 12); ctx.closePath(); ctx.stroke(); ctx.fill(); ctx.restore();
      text(`${Math.round(g.ang)}° to ${g.name}`, c[0], c[1] + rr + (sin(a) > 0.5 ? 72 : 30), { c: 1, w: 600, s: 16, force: 1 });
    }
  }
  function trails(o) { // the last seconds of each satellite's motion, so they read as movers and not as stars
    const q = [0, 0, 0], e = W.camera.matrixWorldInverse, pm = W.camera.projectionMatrix, M = new THREE.Matrix4().multiplyMatrices(pm, e).elements, [X, Y] = W.size, sec = clamp(9 * T.clock.rate, 9, 40);
    const at = (x, y, z) => { const a = x / RE, b = z / RE, c = -y / RE, w = M[3] * a + M[7] * b + M[11] * c + M[15]; return w > 0 ? [((M[0] * a + M[4] * b + M[8] * c + M[12]) / w + 1) / 2 * X, (1 - (M[1] * a + M[5] * b + M[9] * c + M[13]) / w) / 2 * Y] : null; };
    const lit = new Path2D(), dim = new Path2D(); for (let i = 0; i < W.n; i++) {
      if (!W.shown(i) || !W.pos(i, q)) continue; const x = q[0] - o.p[0], y = q[1] - o.p[1], z = q[2] - o.p[2]; if (x * o.u[0] + y * o.u[1] + z * o.u[2] < 0) continue; const s = at(q[0], q[1], q[2]); if (!s || s[0] < -30 || s[0] > X + 30 || s[1] < -30 || s[1] > Y + 30) continue;
      const on = A.lit(q, W.sunV); if (W.eyes && (!on || !over.dark)) continue; const v = W.vel(i), b = at(q[0] - v[0] * sec, q[1] - v[1] * sec, q[2] - v[2] * sec); if (!b) continue; const L = Math.hypot(b[0] - s[0], b[1] - s[1]) || 1, k = L < 9 ? 9 / L : 1, p = on ? lit : dim; p.moveTo(s[0], s[1]); p.lineTo(s[0] + (b[0] - s[0]) * k, s[1] + (b[1] - s[1]) * k);
    } ctx.lineCap = 'round'; ctx.lineWidth = 2; ctx.strokeStyle = 'rgba(150,185,215,.30)'; ctx.stroke(dim); ctx.strokeStyle = 'rgba(214,234,250,.72)'; ctx.stroke(lit); ctx.lineCap = 'butt';
  }
  function guide() {
    let L, name; const t = T.target; if (t === 'roadster') { L = A.aim(W.here.o, A.roadster(W.t).dir); name = 'the Roadster'; } else { const p = W.pos(t); if (!p) return null; L = A.look(W.here.o, p); name = T.short(t); }
    const d = W.skyDir(L.az, L.el, W.here), v = d.clone().applyQuaternion(W.camera.quaternion.clone().invert()), ang = Math.acos(clamp(-v.z, -1, 1)) / D; return { ...L, name, ang, sx: v.x, sy: -v.y };
  }
})();
