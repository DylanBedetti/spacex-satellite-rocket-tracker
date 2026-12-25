/* Propagates every object with SGP4, and answers orbit-path and pass questions.
   Runs inside worker.js; if a browser refuses the worker, the page calls Engine.handle itself. */
(function (root) {
  'use strict';
  const A = root.Astro, D = A.D;
  let recs = [];

  function load(csv) {
    const S = root.satellite, L = csv.split('\n'); recs = [];
    for (let k = 1; k < L.length; k++) {
      const f = L[k].split(','); if (f.length < 12) continue;
      recs.push(S.json2satrec({ OBJECT_NAME: f[2], OBJECT_ID: f[3], EPOCH: f[4], MEAN_MOTION: f[5], ECCENTRICITY: f[6], INCLINATION: f[7], RA_OF_ASC_NODE: f[8],
        ARG_OF_PERICENTER: f[9], MEAN_ANOMALY: f[10], NORAD_CAT_ID: f[0], BSTAR: f[11], MEAN_MOTION_DOT: 0, MEAN_MOTION_DDOT: 0, EPHEMERIS_TYPE: 0, CLASSIFICATION_TYPE: 'U', ELEMENT_SET_NO: 999, REV_AT_EPOCH: 0 }));
    }
    return recs.length;
  }
  function at(i, ms) {
    const r = recs[i], o = root.satellite.sgp4(r, (A.jd(ms) - r.jdsatepoch) * 1440);
    return o && o.position && isFinite(o.position.x) ? o : null;
  }
  function pos(i, ms) { const o = at(i, ms); return o && [o.position.x, o.position.y, o.position.z]; }

  function tick(ms, buf) {
    const n = recs.length, out = buf && buf.length === n * 6 ? buf : new Float32Array(n * 6);
    for (let i = 0, k = 0; i < n; i++, k += 6) {
      const o = at(i, ms);
      if (o) { out[k] = o.position.x; out[k + 1] = o.position.y; out[k + 2] = o.position.z; out[k + 3] = o.velocity.x; out[k + 4] = o.velocity.y; out[k + 5] = o.velocity.z; }
      else out[k] = out[k + 1] = out[k + 2] = out[k + 3] = out[k + 4] = out[k + 5] = 0;
    }
    return out;
  }

  function orbit(i, ms, n = 360) { // one revolution centred on now, evenly spaced around the ellipse
    const r = recs[i], no = r.no, e = r.ecco, T = 2 * Math.PI / no * 6e4;
    let M0 = (r.mo + no * (A.jd(ms) - r.jdsatepoch) * 1440) % (2 * Math.PI); if (M0 < 0) M0 += 2 * Math.PI;
    let E0 = M0; for (let k = 0; k < 9; k++) E0 -= (E0 - e * Math.sin(E0) - M0) / (1 - e * Math.cos(E0));
    const p = new Float32Array((n + 1) * 3), g = new Float32Array((n + 1) * 2);
    for (let k = 0; k <= n; k++) {
      const E = E0 + (k / n - 0.5) * 2 * Math.PI, t = ms + (E - e * Math.sin(E) - M0) / (2 * Math.PI) * T, q = pos(i, t) || [0, 0, 0];
      p.set(q, k * 3); const s = A.ground(q, t); g[k * 2] = s.lat; g[k * 2 + 1] = s.lon;
    }
    return { path: p, track: g, period: T };
  }

  function passes({ list, lat, lon, from, hours = 24, minEl = 10, max = 99, maxRange = 1e9 }) {
    const out = [], end = from + hours * 36e5;
    for (const i of list) {
      const el = t => { const p = pos(i, t); return p ? A.look(A.site(lat, lon, t), p).el : -90; };
      const step = recs[i].no > 0.05 ? 40e3 : 150e3; let up = el(from) > minEl, rise = up ? from : 0, count = 0;
      for (let t = from + step; t <= end + 36e5 && count < max; t += step) {
        const now = el(t) > minEl;
        if (now === up) { if (!up && t > end) break; if (up && t - rise > 2 * 864e5) break; continue; }
        let a = t - step, b = t; for (let k = 0; k < 9; k++) { const m = (a + b) / 2; (el(m) > minEl) === up ? a = m : b = m; }
        up = now;
        if (now) { rise = b; continue; }
        const P = { i, rise, set: b, peakEl: -90, sky: [], seen: 0 }, dt = Math.max(1e4, (b - rise) / 40);
        for (let q = rise; q <= b; q += dt) {
          const p = pos(i, q); if (!p) continue;
          const o = A.site(lat, lon, q), L = A.look(o, p), s = A.sun(q), dark = Math.asin(A.dot(s, o.u)) / D < -6, vis = dark && A.lit(p, s) && L.r < maxRange;
          if (L.el > P.peakEl) { P.peakEl = L.el; P.peak = q; P.peakAz = L.az; P.range = L.r; }
          if (vis) { P.seen += dt; P.visFrom = P.visFrom || q; P.visTo = q; if (!P.visEl || L.el > P.visEl) { P.visEl = L.el; P.visAz = L.az; P.visAt = q; P.visRange = L.r; } }
          P.sky.push([Math.round(L.az * 10) / 10, Math.round(L.el * 10) / 10, vis ? 1 : 0]);
        }
        if (P.sky.length > 1) { P.riseAz = P.sky[0][0]; P.setAz = P.sky[P.sky.length - 1][0]; out.push(P); count++; }
      }
    }
    return out.sort((a, b) => a.rise - b.rise);
  }

  root.Engine = {
    handle(m, reply) {
      if (m.type === 'load') reply({ type: 'loaded', n: load(m.csv) });
      else if (m.type === 'tick') { const buf = tick(m.t, m.buf); reply({ type: 'tick', t: m.t, buf }, [buf.buffer]); }
      else if (m.type === 'orbit') { const o = orbit(m.i, m.t); reply({ type: 'reply', id: m.id, data: o }, [o.path.buffer, o.track.buffer]); }
      else if (m.type === 'passes') reply({ type: 'reply', id: m.id, data: passes(m.q) });
    }, pos, load
  };
})(typeof self !== 'undefined' ? self : globalThis);
