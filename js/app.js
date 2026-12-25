/* Boot, data, clock, input and the frame loop. */
(function () {
  'use strict';
  const T = window.T, W = T.world, K = T.sky, U = T.ui, A = Astro, { D, RE } = A, $ = id => document.getElementById(id);
  T.web = !window.claude && !/claude/.test(location.hostname); // on its own website the page may ask for your location and load outside maps; on claude.ai it may not
  T.save = (k, v) => { try { localStorage.setItem('orbit.' + k, JSON.stringify(v)); } catch { } };
  T.load = (k, d = null) => { try { const v = localStorage.getItem('orbit.' + k); return v == null ? d : JSON.parse(v); } catch { return d; } };
  T.opt = Object.assign({ mode: 'type', hide: {}, pads: true, borders: true, names: true, clouds: true, constellations: true, units: 'km' }, T.load('opt', {})); T.opt.hide = T.opt.hide || {};
  T.view = 'globe'; T.target = null; T.passList = []; T.special = []; T.meta = { docked: [], built: 0 }; T.obs = null; let picking = false;

  // ---------------------------------------------------------------- clock
  const C = T.clock = { rate: 1, base: Date.now(), at: performance.now(), now: () => C.base + (performance.now() - C.at) * C.rate, set(ms, rate = C.rate) { C.base = ms; C.at = performance.now(); C.rate = rate; pump(true); }, live: () => C.rate === 1 && Math.abs(C.now() - Date.now()) < 1500, reset() { C.set(Date.now(), 1); } };

  // ---------------------------------------------------------------- engine
  let worker = null, waiting = {}, rid = 0, onLoaded = null, busy = false, pending = 0;
  function receive(m) {
    if (m.type === 'tick') { busy = false; if (m.buf.length === W.n * 6) W.setTick(m.t, m.buf); spare = m.buf; }
    else if (m.type === 'reply') { const f = waiting[m.id]; delete waiting[m.id]; if (f) f(m.data); } else if (m.type === 'loaded' && onLoaded) onLoaded(m.n);
  }
  let spare = null, send = () => { };
  T.ask = m => new Promise(r => { m.id = ++rid; waiting[m.id] = r; send(m); });
  T.passes = (list, q = {}) => T.ask({ type: 'passes', q: { list, lat: T.obs.lat, lon: T.obs.lon, from: C.now(), ...q } });
  const script = s => new Promise((ok, no) => { const e = document.createElement('script'); e.src = s; e.onload = ok; e.onerror = no; document.body.append(e); });
  async function engine(csv) {
    const load = () => new Promise((ok, no) => { onLoaded = ok; setTimeout(() => no(new Error('slow')), 9000); send({ type: 'load', csv }); });
    if (worker) return load();
    try { worker = new Worker('js/worker.js'); await new Promise((ok, no) => { worker.onerror = no; worker.onmessage = e => { receive(e.data); if (e.data.type === 'loaded') ok(); }; send = m => worker.postMessage(m, m.buf ? [m.buf.buffer] : []); worker.postMessage({ type: 'load', csv }); setTimeout(() => no(new Error('slow')), 9000); }); }
    catch { if (worker) worker.terminate(); worker = null; if (!window.Engine) { await script('lib/satellite.min.js'); await script('js/engine.js'); } send = m => setTimeout(() => Engine.handle(m, receive), 0); await load(); }
  }
  function pump(now) { // keep the last exact solution within a few seconds of display time
    if (busy || !W.n) { if (now) pending = 1; if (busy) return; } const t = C.now(), w = Math.max(16e3, Math.min(9e4, C.rate * 700)); if (!now && !pending && W.tick && Math.abs(t - W.tick.t) < w / 2) return;
    pending = 0; busy = true; send({ type: 'tick', t: t + (C.rate > 1 || !now ? w * 0.4 : 0), buf: spare }); spare = null;
  }

  // ---------------------------------------------------------------- data
  const GENS = ['v1', 'v15', 'v2m', 'v2o', 'v2d', 'v3'], RAMP = ['#24507f', '#3d7cbc', '#7db2e6', '#c4def6', '#ffffff'];
  T.COL = { S: '#d5e4f0', R: '#ff6d3d', I: '#25c9b4', B: '#a98bff', ramp: RAMP, gen: { v1: '#2f6296', v15: '#4b8dcf', v2m: '#86b9ea', v2o: '#c4def6', v2d: '#9d7bf0', v3: '#ffffff' } };
  const rgb = h => [1, 3, 5].map(k => parseInt(h.slice(k, k + 2), 16) / 255), ramp = t => { t = Math.max(0, Math.min(0.9999, t)) * (RAMP.length - 1); const i = t | 0, a = rgb(RAMP[i]), b = rgb(RAMP[i + 1]); return a.map((v, k) => v + (b[k] - v) * (t - i)); };
  function parse(csv) {
    const L = csv.split('\n'), S = { n: 0, id: [], kind: [], name: [], intl: [], gen: [], batch: [], mm: [], ecc: [], inc: [], ep: [], el: [] };
    for (let k = 1; k < L.length; k++) { const f = L[k].split(','); if (f.length < 12) continue; S.id.push(f[0]); S.kind.push(f[1]); S.name.push(f[2]); S.intl.push(f[3]); S.batch.push(f[3].slice(0, 8)); S.ep.push(Date.parse(f[4] + 'Z')); S.mm.push(+f[5]); S.ecc.push(+f[6]); S.inc.push(+f[7]); S.gen.push((f[12] || '').trim()); S.n++; }
    T.sats = S; T.byBatch = {}; for (let i = 0; i < S.n; i++) (T.byBatch[S.batch[i]] ||= []).push(i); T.special = S.kind.map((k, i) => k === 'I' || k === 'C' ? i : -1).filter(i => i >= 0); T.csv = csv;
  }
  const S = () => T.sats;
  T.launchOf = i => T.byDes[S().batch[i]] || null; T.batch = i => T.byBatch[S().batch[i]] || [];
  T.name = i => S().kind[i] === 'S' ? `Starlink ${S().name[i]}` : S().name[i]; T.short = i => S().kind[i] === 'I' ? 'Space station' : T.name(i);
  T.tint = i => ({ S: '#ffffff', R: T.COL.R, D: T.COL.R, I: T.COL.I, C: T.COL.I }[S().kind[i]]);
  function restyle() {
    const s = S(), o = T.opt, c = { S: rgb(T.COL.S), R: rgb(T.COL.R), I: rgb(T.COL.I), B: rgb(T.COL.B) }, g = {}; for (const k of GENS) g[k] = rgb(T.COL.gen[k]); const first = Date.UTC(2019, 10, 1), spanT = Date.now() - first, b = W.batch;
    W.setStyle(i => {
      const k = s.kind[i], hide = o.hide[k === 'S' ? s.gen[i] : k === 'I' || k === 'C' ? 'X' : k]; const mine = b && s.batch[i] === b; if (hide && !mine && i !== W.sel && i !== T.target) return [0, 0, 0, 0, 0];
      if (i === W.sel || i === T.target) return [1, 1, 1, 2.6, 1]; if (mine) return [...c.B, 3, 0.25]; const f = b ? 0.34 : 1;
      if (k === 'S') { let q = c.S; if (o.mode === 'gen') q = g[s.gen[i]] || c.S; else if (o.mode === 'alt') q = ramp((Math.cbrt(A.MU / Math.pow(s.mm[i] * 2 * Math.PI / 86400, 2)) - RE - 250) / 350); else if (o.mode === 'age') { const L = T.launchOf(i); q = ramp(L ? (Date.parse(L.t) - first) / spanT : 0); } return [q[0] * f, q[1] * f, q[2] * f, 1, 0]; }
      if (k === 'R') return [...c.R.map(v => v * f), 2, 0]; if (k === 'D') return [...c.R.map(v => v * f * 0.8), 1.3, 0]; return [...c.I, 2.8, 1];
    });
  } T.restyle = restyle;
  T.trains = () => { // batches from the last weeks that still fly bunched together
    const out = [], q = [0, 0, 0]; for (const [d, m] of Object.entries(T.byBatch)) { const L = T.byDes[d]; if (!L || m.length < 10 || S().kind[m[0]] !== 'S' || Date.now() - Date.parse(L.t) > 35 * 864e5) continue; const c = [0, 0, 0], u = []; for (const i of m) { const p = W.pos(i, q); if (!p) continue; const v = A.norm(p); u.push([i, v]); for (let k = 0; k < 3; k++) c[k] += v[k]; } if (Math.hypot(...c) / u.length < 0.55) continue; const n = A.norm(c); u.sort((a, b) => A.dot(b[1], n) - A.dot(a[1], n)); out.push({ d, i: u[0][0], n: m.length, L }); }
    if (!out.length) { const d = Object.keys(T.byBatch).filter(d => S().kind[T.byBatch[d][0]] === 'S').sort().pop(); if (d) return [{ d, i: T.byBatch[d][0], n: T.byBatch[d].length, L: T.byDes[d] }]; } return out.sort((a, b) => a.d < b.d ? 1 : -1);
  };
  T.lowStarlinks = n => { const s = S(), a = []; for (let i = 0; i < s.n; i++) if (s.kind[i] === 'S' && s.mm[i] > 15.6 && s.inc[i] + 4 > Math.abs(T.obs.lat)) a.push(i); const k = Math.max(1, a.length / n); return Array.from({ length: Math.min(n, a.length) }, (_, j) => a[j * k | 0]); };
  T.lowStages = () => { const s = S(), o = []; for (let i = 0; i < s.n; i++) if (s.kind[i] === 'R') { const a = Math.cbrt(A.MU / Math.pow(s.mm[i] * 2 * Math.PI / 86400, 2)); if (a * (1 - s.ecc[i]) - RE < 1200) o.push(i); } return o; };

  T.loadFile = async function (text, quiet) { // a newer CelesTrak CSV for the Starlinks, keeping everything else
    const R = text.trim().split(/\r?\n/).map(l => l.split(',')), h = R.shift() || [], c = n => h.indexOf(n); if (c('NORAD_CAT_ID') < 0 || c('MEAN_MOTION') < 0 || R.length < 100) return quiet ? 0 : T.toast('That isn’t CelesTrak’s Starlink CSV file.');
    const s = S(), gen = {}; s.intl.forEach((d, i) => { if (s.gen[i]) gen[d] = s.gen[i]; }); const rest = T.csv.split('\n').filter((l, k) => k === 0 || (l && l.split(',')[1] !== 'S')), rows = [];
    for (const f of R) { const n = (f[c('OBJECT_NAME')] || '').match(/^STARLINK-(\d+)/), d = f[c('OBJECT_ID')]; if (!n) continue; rows.push([f[c('NORAD_CAT_ID')], 'S', n[1], d, f[c('EPOCH')].slice(0, 23), f[c('MEAN_MOTION')], f[c('ECCENTRICITY')], f[c('INCLINATION')], f[c('RA_OF_ASC_NODE')], f[c('ARG_OF_PERICENTER')], f[c('MEAN_ANOMALY')], f[c('BSTAR')], gen[d] || (/DTC/.test(f[c('OBJECT_NAME')]) ? 'v2d' : 'v2o')].join(',')); }
    if (rows.length < 100) return quiet ? 0 : T.toast('No Starlinks found in that file.'); const was = W.sel >= 0 ? S().id[W.sel] : null; if (quiet) while (T.passBusy || W.mode === 'ride') await new Promise(r => setTimeout(r, 800)); await install([rest[0], ...rows, ...rest.slice(1)].join('\n')); T.fresh = Date.now(); if (!quiet) { T.toast(`Loaded ${rows.length.toLocaleString('en-US')} newer orbits`); U.about(); } else if (was) { const i = S().id.indexOf(was); if (i >= 0) W.select(i); }
  };
  async function install(csv) { W.select(-1); T.target = null; W.batch = null; W.n = 0; parse(csv); await engine(csv); busy = false; spare = null; W.setSats(T.sats.n); restyle(); C.set(C.now()); count(); }
  function count() { const k = S().kind, n = x => k.filter(v => v === x).length; $('count').textContent = `${n('S').toLocaleString('en-US')} Starlinks, ${n('R')} rocket stages, ${n('C') === 1 ? 'a Crew Dragon' : `${n('C')} Dragons`}`; }

  async function text(url, on) { const r = await fetch(url); if (!r.ok) throw new Error(url + ' ' + r.status); if (!r.body || !on) return r.text(); const rd = r.body.getReader(), dec = new TextDecoder(); let s = '', got = 0; for (; ;) { const { done, value } = await rd.read(); if (done) return s + dec.decode(); got += value.length; s += dec.decode(value, { stream: true }); on(got); } }
  const json = async u => JSON.parse(await text(u));

  // ---------------------------------------------------------------- place
  function setPlace(o, quiet) { T.obs = o; if (!o.guess) T.save('place', o); if (!quiet) { T.toast(`Your place: ${o.name}`); } }
  function guess() { let z = 'America/Los_Angeles'; try { z = Intl.DateTimeFormat().resolvedOptions().timeZone || z; } catch { } const n = z.split('/').pop().replace(/_/g, ' '), c = T.cities.find(c => c.tz === z && c.name === n) || T.cities.find(c => c.tz === z) || T.cities.find(c => c.name === 'Los Angeles'); return { lat: c.lat, lon: c.lon, name: c.name, tz: c.tz, guess: true }; }
  function placeAt(lat, lon) { let b = null, bd = 1e9; for (const c of T.cities) { const d = A.arc(lat, lon, c.lat, c.lon).km; if (d < bd) { bd = d; b = c; } } return { lat, lon, name: bd < 60 ? b.name : `${Math.abs(lat).toFixed(1)}° ${lat < 0 ? 'S' : 'N'}, ${Math.abs(lon).toFixed(1)}° ${lon < 0 ? 'W' : 'E'}`, tz: b.tz }; }
  // Ask the browser where we are. Quiet: no message if it fails, for the automatic request on opening.
  T.canLocate = () => T.web && !!navigator.geolocation && window.isSecureContext;
  function locate(quiet) {
    if (!T.canLocate()) return Promise.resolve(false); T.locating = true; if (U.is('place')) U.locating();
    return new Promise(done => navigator.geolocation.getCurrentPosition(g => {
      T.locating = false; const near = placeAt(g.coords.latitude, g.coords.longitude), first = !T.obs || T.obs.guess; setPlace({ ...near, lat: +near.lat.toFixed(4), lon: +near.lon.toFixed(4), own: true }, quiet && !first);
      if (U.is('place')) placed(); else { T.passList = []; if (U.is('passes')) U.passes(); U.sky(); if (first && T.view === 'globe' && W.sel < 0 && !W.cam.anchor && W.cam.td > 2) home(); } done(true);
    }, e => { T.locating = false; if (U.is('place')) U.locating(e.code === 1 ? 'Your browser is blocking location for this site. Allow it in the browser’s site settings, or choose a place below.' : 'Your device couldn’t work out where it is. Try again, or choose a place below.'); else if (!quiet) T.toast('Couldn’t get your location'); done(false); }, { timeout: 15e3, maximumAge: 6e5 }));
  }
  function placed() { T.passList = []; if (T.back === 'sky') go('sky'); else if (T.back === 'passes') { U.passes(); home(); } else { U.close(); home(); } T.back = null; U.sky(); }
  const home = () => W.flyTo(T.obs.lat, T.obs.lon, W.home() * 0.72);

  // ---------------------------------------------------------------- actions
  function select(i, o = {}) { if (i == null || i < 0 || i >= S().n) return; if (T.view === 'sky' && !o.stay) leaveSky(); T.view = 'globe'; W.select(i); restyle(); U.info(i); if (!o.stay || W.mode === 'ride') { const p = W.pos(i); if (p && W.mode !== 'ride') { const g = A.ground(p, W.t || C.now()); W.flyTo(g.lat, g.lon, Math.max(innerWidth < innerHeight ? 2.5 : 2.1, Math.min(14, 1 + (g.alt / RE) * 1.35 + 0.95))); } } }
  function deselect() { W.select(-1); restyle(); }
  function leaveSky() { K.disable(); K.skip = false; T.target = null; W.setMode('globe'); $('skyui').hidden = true; document.body.dataset.view = 'globe'; }
  function ride(on) { document.body.classList.toggle('riding', on); $('unride').hidden = !on; if (on && W.sel >= 0) { W.setMode('ride', 2600); U.info(W.sel); size('peek'); } else if (W.mode === 'ride') { W.setMode('globe'); if (U.is('info')) size('half'); } }
  const size = k => { if (innerWidth < 900 && !$('panel').hidden) U.size(k); };
  function go(v, o = {}) {
    if (v !== 'sky' && T.view === 'sky') leaveSky(); if (v !== 'globe' && W.mode === 'ride') ride(false); if (history.replaceState && !o.quiet) try { history.replaceState(null, '', '#' + v); } catch { }
    if (v === 'sky') { deselect(); U.close(); T.view = 'sky'; document.body.dataset.view = 'sky'; W.offset(0, 0); W.batch = o.keep ? W.batch : null; restyle(); if (T.target == null) { W.sky.az = o.az ?? (T.obs.lat >= 0 ? 180 : 0); W.sky.el = 26; } W.setMode('sky', 2600); U.tabs(); U.sky(); return; }
    if (v === 'globe') { T.view = 'globe'; U.close(); U.tabs(); if (o.tab) { ride(false); deselect(); W.batch = null; restyle(); } } else if (v === 'passes') U.passes(); else if (v === 'launches') U.launches(); U.sky();
  }
  function aimAt(t) { const o = A.site(T.obs.lat, T.obs.lon, C.now()), L = t === 'roadster' ? A.aim(o, A.roadster(C.now()).dir) : W.pos(t) && A.look(o, W.pos(t)); return L; }
  async function find(t) {
    t = t === 'roadster' ? t : +t; let L = aimAt(t);
    if (L && L.el < 0) { if (t === 'roadster') { T.toast('The Roadster is below your horizon right now. Try again later.'); return; } const [p] = await T.passes([t], { hours: 72, max: 1 }); if (!p) { T.toast(`${T.short(t)} doesn’t rise over ${T.obs.name} in the next three days.`); return; } T.toast('It’s below your horizon now, so this is its next pass.'); C.set(p.rise + 20e3, 1); await new Promise(r => setTimeout(r, 350)); L = aimAt(t); }
    T.target = t; go('sky', { keep: true }); if (L) { W.sky.az = L.az - 14; W.sky.el = Math.max(18, Math.min(75, L.el + 6)); } U.sky();
  }
  const ACT = {
    view: v => go(v, { tab: true }), open: p => { T.back = T.view; if (p === 'launches') return go('launches'); if (T.view === 'sky' && p !== 'place') { leaveSky(); T.view = 'globe'; } U.sky(); $('skyui').hidden = true; U[p](); },
    close: () => { if (U.is('place') && T.back === 'sky') { go('sky', { keep: true }); return; } ride(false); deselect(); U.close(); U.sky(); }, home: () => { deselect(); U.close(); home(); W.cam.fly && (W.cam.fly.b[2] = W.home()); }, time: () => { const b = $('timebox'); b.hidden = !b.hidden; $('time').setAttribute('aria-expanded', !b.hidden); U.dock(); },
    live: () => C.reset(), rate: r => C.set(C.now(), +r), ride: () => ride(true), unride: () => ride(false), sat: i => { W.batch = W.batch && S().batch[+i] === W.batch ? W.batch : null; select(+i); }, find, roadster: () => { deselect(); U.roadster(); }, random: () => select(Math.random() * S().n | 0),
    oldest: () => { let b = -1; for (let i = 0; i < S().n; i++) if (S().kind[i] === 'S' && (b < 0 || S().intl[i] < S().intl[b])) b = i; select(b); },
    batch: d => { deselect(); if (T.view === 'sky') leaveSky(); W.batch = d; T.view = 'globe'; restyle(); U.batchCard(d); const p = W.pos((T.byBatch[d] || [0])[0]); if (p) { const g = A.ground(p, C.now()); W.flyTo(g.lat, g.lon, Math.max(W.home() * 0.62, 2.6)); } }, unbatch: () => { W.batch = null; restyle(); U.close(); },
    pad: id => { const l = T.launches.find(l => l.id === id); if (!l) return; T.view = 'globe'; deselect(); U.pad(l); W.flyTo(l.la, l.lo, W.closest < 1.1 ? 1.0022 : 1.55, W.closest < 1.1 ? 3200 : 1400); }, launch: id => U.launchCard(id), more: () => U.more(), moreup: () => U.more('up'),
    mode: m => { T.opt.mode = m; T.save('opt', T.opt); restyle(); U.layers(); }, hide: k => { T.opt.hide[k] = !T.opt.hide[k]; T.save('opt', T.opt); restyle(); U.layers(); }, opt: k => { T.opt[k] = !T.opt[k]; T.save('opt', T.opt); pads(); U.layers(); }, units: () => { T.opt.units = T.opt.units === 'mi' ? 'km' : 'mi'; T.save('opt', T.opt); U.layers(); },
    city: k => { const c = T.cities[+k]; setPlace({ lat: c.lat, lon: c.lon, name: c.name, tz: c.tz }); placed(); }, ll: (a, b) => { setPlace(placeAt(+a, +b)); placed(); }, locate: () => locate(), tapmap: () => { picking = true; T.toast('Tap your place on the globe'); if (T.back === 'sky') { leaveSky(); } T.view = 'globe'; U.close(); W.flyTo(T.obs.lat, T.obs.lon, 2.2); }, file: () => $('file').click(),
    pass: (i, rise) => { i = +i; const p = T.passList.find(p => p.i === i && Math.round(p.rise) === +rise); C.set((p && p.seen > 30e3 ? p.visFrom : +rise) + 15e3, 1); const m = T.trains().find(t => t.i === i); setTimeout(() => { W.batch = m ? m.d : null; T.target = i; const L = aimAt(i); go('sky', { keep: true }); W.sky.az = L ? L.az + 6 : p ? p.riseAz : 180; W.sky.el = L ? Math.max(20, L.el + 4) : 25; T.toast('Previewing this pass. Tap the clock to come back to now.'); U.sky(); }, 380); },
    sensors: () => K.enable(), skip: () => { K.skip = true; U.sky(); }, eyes: () => { W.eyes = !W.eyes; U.sky(); }, camera: async () => { if (K.camera) K.cameraOff(); else await K.cameraOn(); U.sky(); }, untarget: () => { T.target = null; W.batch = null; restyle(); U.sky(); }, aligning: () => { K.aligning = true; T.toast('Centre the real Moon, Sun or planet in the ring, then tap its name. Or drag sideways to nudge.'); U.sky(); }, align: n => { K.alignTo(n); K.aligning = false; U.sky(); }
  };
  document.addEventListener('click', e => { const b = e.target.closest('[data-act]'); if (!b || !T.sats) return; const [a, ...r] = b.dataset.act.split(':'); if (ACT[a]) ACT[a](...r); });
  $('t-slide').addEventListener('input', e => C.set(Date.now() + e.target.value * 6e4, 1));

  // ---------------------------------------------------------------- touch, mouse, keys
  const gl = $('gl'), P = new Map(); let start = null, pinch = null, moved = 0, lastTap = 0, vel = [0, 0, 0];
  const perPx = () => { const h = W.cam.d - 1; return Math.min(0.32, h * 2 * Math.tan(W.fov / 2 * D) / W.size[1] / D); };
  gl.addEventListener('pointerdown', e => { gl.setPointerCapture(e.pointerId); P.set(e.pointerId, [e.clientX, e.clientY]); W.cam.drift = false; W.cam.fly = W.cam.anchor = null; W.drag = true; if (P.size === 1) { start = [e.clientX, e.clientY, performance.now()]; moved = 0; W.cam.vlat = W.cam.vlon = 0; W.sky.vaz = W.sky.vel = 0; vel = [0, 0, 0]; } else { moved = 99; pinch = null; } });
  gl.addEventListener('pointermove', e => {
    const p = P.get(e.pointerId); if (!p) return; const dx = e.clientX - p[0], dy = e.clientY - p[1]; p[0] = e.clientX; p[1] = e.clientY; if (start) moved = Math.max(moved, Math.hypot(e.clientX - start[0], e.clientY - start[1])); const now = performance.now();
    if (P.size === 1) {
      if (moved < 5) return; const dt = Math.max(8, now - (vel[2] || now - 16)) / 1e3; vel[2] = now; const G = W.cam;
      if (W.mode === 'sky') { const k = W.fov / W.size[1]; if (K.sensor) { K.yaw -= dx * k; return; } const ax = -dx * k / Math.max(0.25, Math.cos(W.sky.el * D)), ay = dy * k; W.sky.az += ax; W.sky.el = Math.max(-30, Math.min(90, W.sky.el + ay)); W.sky.vaz = ax / dt; W.sky.vel = ay / dt; }
      else if (W.mode === 'ride') { W.ride.yaw -= dx * 0.006; W.ride.pitch = Math.max(-0.5, Math.min(1.45, W.ride.pitch + dy * 0.005)); }
      else { const k = perPx(), a = -dx * k / Math.max(0.3, Math.cos(G.lat * D)), b = dy * k; G.lon += a; G.lat = Math.max(-84, Math.min(84, G.lat + b)); G.vlon = G.vlon * 0.4 + a / dt * 0.6; G.vlat = G.vlat * 0.4 + b / dt * 0.6; }
    } else if (P.size === 2) {
      const [a, b] = [...P.values()], d = Math.hypot(a[0] - b[0], a[1] - b[1]), y = (a[1] + b[1]) / 2; if (W.mode === 'globe') { const x = (a[0] + b[0]) / 2; if (!W.cam.anchor) hold(x, y, true); else W.cam.anchor.x = x; } if (pinch) { zoom(pinch[0] / d); if (W.mode === 'globe') W.cam.tilt = Math.max(0, Math.min(1.1, W.cam.tilt - (y - pinch[1]) * 0.004)); } pinch = [d, y];
    }
  });
  function up(e) {
    if (!P.delete(e.pointerId)) return; if (W.cam.anchor) W.cam.anchor.hold = false; if (P.size) { pinch = null; return; } W.drag = false; if (performance.now() - vel[2] > 110) { W.cam.vlat = W.cam.vlon = 0; W.sky.vaz = W.sky.vel = 0; }
    if (e.type === 'pointerup' && moved < 8 && start && T.sats) { const now = performance.now(); if (now - start[2] < 600) { if (now - lastTap < 320 && W.mode === 'globe') { hold(e.clientX, e.clientY); W.cam.td = Math.max(W.closest, 1 + (W.cam.td - 1) * (W.closest < 1.1 ? 0.35 : 0.5)); lastTap = 0; } else { lastTap = now; tap(e.clientX, e.clientY, e.pointerType === 'touch' ? 26 : 15); } } } start = null;
  }
  gl.addEventListener('pointerup', up); gl.addEventListener('pointercancel', up);
  function hold(x, y, held) { const g = W.mode === 'globe' && W.cam.d < 3.2 && W.groundAt(x, y); W.cam.anchor = g ? { x, y, lat: g.lat, lon: g.lon, hold: !!held } : null; } // zoom towards this spot
  function zoom(f) { if (W.mode === 'sky') { if (K.camera) K.zoom = Math.max(1, Math.min(6, K.zoom / f)); else W.sky.fov = Math.max(16, Math.min(88, W.sky.fov * f)); } else if (W.mode === 'ride') W.ride.td = Math.max(0.03, Math.min(1.2, W.ride.td * f)); else W.cam.td = Math.max(W.closest, Math.min(30, 1 + (W.cam.td - 1) * f)); }
  gl.addEventListener('wheel', e => { e.preventDefault(); W.cam.drift = false; W.cam.vlat = W.cam.vlon = 0; const an = W.cam.anchor; if (!an || Math.hypot(an.x - e.clientX, an.y - e.clientY) > 3) hold(e.clientX, e.clientY); zoom(Math.exp(Math.max(-60, Math.min(60, e.deltaY)) * 0.0042)); }, { passive: false });
  function tap(x, y, r) {
    if (picking) { const g = W.groundAt(x, y); if (g) { picking = false; setPlace(placeAt(+g.lat.toFixed(2), +g.lon.toFixed(2))); placed(); } return; }
    for (const p of T.opt.pads && W.mode === 'globe' ? W.pads || [] : []) { const w = W.ecefWorld(p.lat, p.lon, 1.003), s = W.project(w); if (s.on && !W.hidden(w) && Math.hypot(s.x - x, s.y - y) < r * 0.8) return ACT.pad(p.id); }
    const i = W.pick(x, y, r); if (i >= 0) { if (W.mode === 'sky') { select(i); } else select(i, { stay: true }); } else if (W.mode === 'globe' && W.sel >= 0) { deselect(); U.close(); }
  }
  addEventListener('keydown', e => { if (/INPUT/.test(e.target.tagName) && e.key !== 'Escape') return; const k = e.key, s = 26; if (k === 'Escape') { if (W.mode === 'ride') ride(false); else ACT.close(); } else if (k === '/') { e.preventDefault(); ACT.open('search'); } else if (k === '+' || k === '=') zoom(0.8); else if (k === '-') zoom(1.25);
    else if (/^Arrow/.test(k) && e.target === gl || (/^Arrow/.test(k) && e.target === document.body)) { const x = k === 'ArrowLeft' ? -1 : k === 'ArrowRight' ? 1 : 0, y = k === 'ArrowUp' ? 1 : k === 'ArrowDown' ? -1 : 0; W.cam.drift = false; if (W.mode === 'sky') { W.sky.vaz = x * 60; W.sky.vel = y * 45; } else if (W.mode === 'ride') { W.ride.yaw += x * 0.1; W.ride.pitch += y * 0.08; } else { W.cam.vlon = x * s * Math.min(3, W.cam.d - 1); W.cam.vlat = y * s * Math.min(3, W.cam.d - 1); } } });
  addEventListener('hashchange', () => { const h = location.hash.slice(1); if (/^(globe|sky|passes|launches)$/.test(h) && h !== T.view && T.sats) go(h, { quiet: true }); });

  // ---------------------------------------------------------------- pads
  function pads() {
    if (!T.opt.pads) { W.setPads([]); return; } const n = U.nextLaunch(), m = {}; for (const l of T.launches) { if (/Unknown/.test(l.pad)) continue; const k = l.la.toFixed(1) + l.lo.toFixed(1) + l.pad; if (!m[k] && (!l.past || Date.now() - Date.parse(l.t) < 200 * 864e5)) m[k] = { id: l.id, lat: l.la, lon: l.lo, name: l.pad, short: l.pad.replace('Space Launch Complex ', 'SLC-').replace('Launch Complex ', 'LC-').replace('Orbital Launch Pad', 'Starbase pad') }; }
    if (n) for (const p of Object.values(m)) if (p.name === n.pad) { p.next = true; p.id = n.id; } W.setPads(Object.values(m));
  }

  // ---------------------------------------------------------------- loop
  let prev = performance.now(), slowT = 0, secT = 0;
  function loop(now) {
    const dt = Math.min(0.1, (now - prev) / 1e3); prev = now; pump(); K.step(dt); W.frame(C.now(), dt, now); K.draw($('hud'), now);
    if (now - slowT > 230) { slowT = now; U.live(); U.lockLive(); if (T.web) $('credit').hidden = T.view === 'sky' || T.map.fade() < 0.25; } if (now - secT > 490) { secT = now; U.dock(); }
    requestAnimationFrame(loop);
  }

  // ---------------------------------------------------------------- boot
  const bar = (f, s) => { $('b-bar').style.width = Math.round(f * 100) + '%'; if (s) $('b-text').textContent = s; };
  async function boot(saved) {
    try { W.init($('gl')); } catch { $('b-text').textContent = 'This browser can’t draw 3D graphics (WebGL is off), so the globe can’t load.'; return; }
    const earth = W.texture('day', 'img/earth-day-1k.jpg').then(() => W.texture('aux', 'img/earth-aux-1k.jpg')).catch(() => { });
    const [csv, launches, meta, cities] = await Promise.all([text('data/satellites.csv', n => bar(0.05 + 0.7 * Math.min(1, n / 1313008))), json('data/launches.json'), json('data/meta.json'), text('data/cities.csv')]);
    bar(0.8, 'Working out where they are'); T.launches = launches; T.meta = meta; T.byDes = {}; for (const l of launches) if (l.d) T.byDes[l.d] = l;
    T.cities = cities.trim().split(/\r?\n/).slice(1).map(l => { const m = l.match(/^("(?:[^"]|"")*"|[^,]*),([^,]*),([^,]*),([^,]*),([^,]*),([^,]*),(.*)$/); return { name: m[1].replace(/^"|"$/g, ''), country: m[2], region: m[3], lat: +m[4], lon: +m[5], tz: m[7].trim() }; });
    const p = T.load('place'); setPlace(p && isFinite(p.lat) && isFinite(p.lon) ? p : guess(), true); W.cam.lat = Math.max(-50, Math.min(50, T.obs.lat * 0.75)); { const s = A.ground(A.sun(Date.now()).map(v => v * 1e5), Date.now()), d = ((s.lon - T.obs.lon + 540) % 360 + 360) % 360 - 180; W.cam.lon = T.obs.lon + Math.max(-26, Math.min(26, d * 0.6)); } // your place, turned a little toward daylight
    parse(csv); await engine(csv); await earth; W.setSats(T.sats.n); restyle(); C.set(Date.now(), 1); pads(); count(); bar(1); U.shift(); U.tabs(); U.dock(); prev = performance.now(); requestAnimationFrame(loop); $('boot').classList.add('done'); setTimeout(() => $('boot').remove(), 800);
    T.resumed = T.load('resume', 0) > Date.now() - 12e4; T.save('resume', 0); const h = T.resumed ? 'sky' : location.hash.slice(1), v = saved && saved.view || (/^(sky|passes|launches)$/.test(h) ? h : null); if (saved && saved.sel) { const i = T.sats.id.indexOf(saved.sel); if (i >= 0) select(i); } else if (v) { go(v, { quiet: true }); if (T.resumed && v === 'sky' && !K.needsTap) K.enable(true); } else if (innerWidth >= 900) U.launches();
    const [st, cl, cn, bo, dg] = await Promise.all(['stars', 'constellations', 'constellation-names', 'borders', 'declination'].map(n => json(`data/${n}.json`).catch(() => null)));
    if (st && cl) { T.stars = st; T.conNames = cn; W.setStars(st, cl); } if (bo) W.setBorders(bo); if (dg) K.setGrid(dg);
    if (W.maxTex >= 4096) { await W.texture('day', 'img/earth-day-4k.jpg').catch(() => { }); await W.texture('aux', 'img/earth-aux-4k.jpg').catch(() => { }); }
    json('data/tiles.json').then(W.initTiles).catch(() => { }); // without it, the whole-Earth map still shows
    if (T.web) { if (T.obs.guess || T.obs.own) setTimeout(() => locate(true), 900); fresher().catch(() => { }); }
  }
  async function fresher() { // website only: CelesTrak's current Starlink orbits, at most one download every six hours
    const url = 'https://celestrak.org/NORAD/elements/supplemental/sup-gp.php?FILE=starlink&FORMAT=csv', age = Date.now() - Date.parse(T.meta.built); if (age < 216e5) return;
    const box = await caches.open('orbits'), kept = await box.match(url), at = kept ? +kept.headers.get('x-at') : 0; let csv = null;
    if (Date.now() - at < 216e5) csv = await kept.text(); else { const r = await fetch(url).catch(() => null); if (r && r.ok) { csv = await r.text(); await box.put(url, new Response(csv, { headers: { 'x-at': String(Date.now()) } })); } else if (at > Date.parse(T.meta.built)) csv = await kept.text(); }
    if (csv) await T.loadFile(csv, true);
  }
  const fail = e => { console.error(e); const t = $('b-text'); if (t) t.textContent = 'The orbit data didn’t load. Check your connection and reload the page.'; };
  const hot = window.claude && claude.hot; if (hot && hot.snapshot) hot.snapshot(() => ({ view: T.view, sel: W.sel >= 0 ? T.sats.id[W.sel] : null }));
  const run = d => boot(d && (d.view || d.sel) ? d : null).catch(fail); if (hot && hot.ready) hot.ready(run); else run(hot && hot.data);
})();
