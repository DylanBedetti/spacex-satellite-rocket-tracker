/* Time, sky positions and frames. Vectors are km in the inertial frame SGP4 uses (TEME, z = north pole).
   Shared by the page and the worker, so nothing here touches the DOM. */
(function (root) {
  'use strict';
  const D = Math.PI / 180, RE = 6378.137, MU = 398600.4418, AU = 149597870.7;
  const { sin, cos, sqrt, atan2, asin, acos, PI } = Math;
  const jd = ms => ms / 864e5 + 2440587.5;
  const cent = ms => (jd(ms) - 2451545) / 36525;
  const norm = v => { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

  function gmst(ms) {
    const t = cent(ms);
    const s = -6.2e-6 * t * t * t + 0.093104 * t * t + (876600 * 3600 + 8640184.812866) * t + 67310.54841;
    const r = (s * D / 240) % (2 * PI);
    return r < 0 ? r + 2 * PI : r;
  }
  const obliquity = ms => (23.4393 - 0.013004 * cent(ms)) * D;
  // ecliptic of date (radians) to an equatorial unit vector
  function ecl(lon, lat, ms) {
    const e = obliquity(ms), cb = cos(lat), x = cb * cos(lon), y = cb * sin(lon), z = sin(lat);
    return [x, y * cos(e) - z * sin(e), y * sin(e) + z * cos(e)];
  }
  const radec = (ra, dec) => [cos(dec * D) * cos(ra * D), cos(dec * D) * sin(ra * D), sin(dec * D)];

  function sun(ms) {
    const n = jd(ms) - 2451545, g = (357.528 + 0.9856003 * n) * D, L = 280.46 + 0.9856474 * n;
    return ecl((L + 1.915 * sin(g) + 0.02 * sin(2 * g)) * D, 0, ms);
  }
  function moon(ms) { // geocentric km
    const T = cent(ms), s = (a, b) => sin((a + b * T) * D), c = (a, b) => cos((a + b * T) * D);
    const lon = 218.32 + 481267.881 * T + 6.29 * s(135, 477198.87) - 1.27 * s(259.3, -413335.36) + 0.66 * s(235.7, 890534.22)
      + 0.21 * s(269.9, 954397.74) - 0.19 * s(357.5, 35999.05) - 0.11 * s(186.5, 966404.03);
    const lat = 5.13 * s(93.3, 483202.02) + 0.28 * s(228.2, 960400.89) - 0.28 * s(318.3, 6003.15) - 0.17 * s(217.6, -407332.21);
    const par = 0.9508 + 0.0518 * c(135, 477198.87) + 0.0095 * c(259.3, -413335.36) + 0.0078 * c(235.7, 890534.22) + 0.0028 * c(269.9, 954397.74);
    const r = RE / sin(par * D);
    return ecl(lon * D, lat * D, ms).map(v => v * r);
  }

  function kepler(M, e) { let E = M + e * sin(M); for (let i = 0; i < 8; i++) E -= (E - e * sin(E) - M) / (1 - e * cos(E)); return E; }
  // heliocentric ecliptic position, au; angles in degrees
  function helio(a, e, I, L, peri, node) {
    const M = (((L - peri) % 360 + 540) % 360 - 180) * D, E = kepler(M, e), w = (peri - node) * D, O = node * D, i = I * D;
    const x = a * (cos(E) - e), y = a * sqrt(1 - e * e) * sin(E);
    return [(cos(w) * cos(O) - sin(w) * sin(O) * cos(i)) * x + (-sin(w) * cos(O) - cos(w) * sin(O) * cos(i)) * y,
      (cos(w) * sin(O) + sin(w) * cos(O) * cos(i)) * x + (-sin(w) * sin(O) + cos(w) * cos(O) * cos(i)) * y,
      sin(w) * sin(i) * x + cos(w) * sin(i) * y];
  }
  // a, e, I, L, perihelion, node and their change per century (JPL approximate elements)
  const PL = {
    Earth: [1.00000261, 0.01671123, -0.00001531, 100.46457166, 102.93768193, 0, 0.00000562, -0.00004392, -0.01294668, 35999.37244981, 0.32327364, 0],
    Venus: [0.72333566, 0.00677672, 3.39467605, 181.9790995, 131.60246718, 76.67984255, 0.0000039, -0.00004107, -0.0007889, 58517.81538729, 0.00268329, -0.27769418],
    Mars: [1.52371034, 0.0933941, 1.84969142, -4.55343205, -23.94362959, 49.55953891, 0.00001847, 0.00007882, -0.00813131, 19140.30268499, 0.44441088, -0.29257343],
    Jupiter: [5.202887, 0.04838624, 1.30439695, 34.39644051, 14.72847983, 100.47390909, -0.00011607, -0.00013253, -0.00183714, 3034.74612775, 0.21252668, 0.20469106],
    Saturn: [9.53667594, 0.05386179, 2.48599187, 49.95424423, 92.59887831, 113.66242448, -0.0012506, -0.00050991, 0.00193609, 1222.49362201, -0.41897216, -0.28867794]
  };
  function helioOf(name, ms) {
    const p = PL[name], T = cent(ms);
    return helio(...[0, 1, 2, 3, 4, 5].map(i => p[i] + p[i + 6] * T));
  }
  function geo(h, ms) { // heliocentric J2000 ecliptic (au) to a direction of date + distance (au) from Earth
    const E = helioOf('Earth', ms), d = [h[0] - E[0], h[1] - E[1], h[2] - E[2]], r = Math.hypot(...d);
    return { dir: ecl(atan2(d[1], d[0]) + 1.396971 * cent(ms) * D, asin(d[2] / r), ms), au: r };
  }
  const planets = ms => ['Venus', 'Mars', 'Jupiter', 'Saturn'].map(name => ({ name, ...geo(helioOf(name, ms), ms) }));

  // Tesla Roadster + Falcon Heavy upper stage, launched 2018-02-06 (JPL Horizons -143205, epoch 2026-12-25 TDB)
  const RD = { a: 1.325243936159469, e: 0.255965534570021, i: 1.074775178265605, node: 316.8715794050854, w: 177.7933225505495, M: 297.2214968289088, n: 0.646041378738721, t: 2461399.5 };
  function roadster(ms) {
    const peri = RD.w + RD.node, h = helio(RD.a, RD.e, RD.i, RD.M + RD.n * (jd(ms) - RD.t) + peri, peri, RD.node);
    const g = geo(h, ms), m = helioOf('Mars', ms), r = Math.hypot(...h);
    return { dir: g.dir, earth: g.au * AU, sun: r * AU, mars: Math.hypot(h[0] - m[0], h[1] - m[1], h[2] - m[2]) * AU, speed: sqrt(1.32712440018e11 * (2 / (r * AU) - 1 / (RD.a * AU))) };
  }

  // ---- places on Earth ------------------------------------------------------
  const F = 1 / 298.257223563, E2 = F * (2 - F);
  function site(lat, lon, ms, alt = 0) { // observer position and local axes in the inertial frame
    const th = gmst(ms) + lon * D, sl = sin(lat * D), cl = cos(lat * D), N = RE / sqrt(1 - E2 * sl * sl), ct = cos(th), st = sin(th);
    return { p: [(N + alt) * cl * ct, (N + alt) * cl * st, (N * (1 - E2) + alt) * sl], e: [-st, ct, 0], n: [-sl * ct, -sl * st, cl], u: [cl * ct, cl * st, sl] };
  }
  function look(o, p) { // o from site(); p in km. Degrees and km.
    const d = [p[0] - o.p[0], p[1] - o.p[1], p[2] - o.p[2]], r = Math.hypot(...d);
    return aim(o, [d[0] / r, d[1] / r, d[2] / r], r);
  }
  function aim(o, d, r) { const az = atan2(dot(d, o.e), dot(d, o.n)) / D; return { az: (az + 360) % 360, el: asin(Math.max(-1, Math.min(1, dot(d, o.u)))) / D, r }; }
  function ground(p, ms) { // sub-satellite point, geodetic
    const r = Math.hypot(p[0], p[1]); let lat = atan2(p[2], r), c = 1;
    for (let i = 0; i < 5; i++) { const s = sin(lat); c = 1 / sqrt(1 - E2 * s * s); lat = atan2(p[2] + RE * c * E2 * s, r); }
    let lon = (atan2(p[1], p[0]) - gmst(ms)) / D; lon = ((lon + 540) % 360 + 360) % 360 - 180;
    const cl = cos(lat); return { lat: lat / D, lon, alt: cl > 0.01 ? r / cl - RE * c : Math.abs(p[2]) - RE * (1 - F) };
  }
  const lit = (p, s) => { const d = dot(p, s); return d > 0 || Math.hypot(p[0] - d * s[0], p[1] - d * s[1], p[2] - d * s[2]) > RE; };
  function arc(la1, lo1, la2, lo2) { // great-circle km and initial bearing
    const a = la1 * D, b = la2 * D, d = (lo2 - lo1) * D;
    return { km: acos(Math.max(-1, Math.min(1, sin(a) * sin(b) + cos(a) * cos(b) * cos(d)))) * 6371, brg: (atan2(sin(d) * cos(b), cos(a) * sin(b) - sin(a) * cos(b) * cos(d)) / D + 360) % 360 };
  }
  const WIND = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
  const compass = az => WIND[Math.round(az / 22.5) % 16];
  root.Astro = { D, RE, MU, AU, jd, gmst, sun, moon, planets, roadster, radec, site, look, aim, ground, lit, arc, compass, norm, dot, cross };
})(typeof self !== 'undefined' ? self : globalThis);
