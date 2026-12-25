/* The 3D scene: Earth, 11,000 satellites on the GPU, orbit lines, models, and three camera modes
   (globe, ride-along, sky). One scene unit is one Earth radius; the scene is inertial and the Earth turns in it. */
(function () {
  'use strict';
  const T = window.T = window.T || {}, A = Astro, { RE, D, MU } = A, { sin, cos, tan, atan, max, min, abs, exp, PI, hypot } = Math;
  const clamp = (v, a, b) => max(a, min(b, v)), mix = (a, b, t) => a + (b - a) * t, smooth = (a, b, v) => { v = clamp((v - a) / (b - a), 0, 1); return v * v * (3 - 2 * v); };
  const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const w3 = (v, s = 1 / RE) => new THREE.Vector3(v[0] * s, v[2] * s, -v[1] * s);
  const FLAT = 1 - 1 / 298.257, E2 = 1 - FLAT * FLAT; // the Earth is squashed at the poles, and everything drawn on it has to follow
  const squash = v => { const n = 1 / Math.sqrt(1 - E2 * v.y * v.y); return v.set(v.x * n, v.y * n * (1 - E2), v.z * n); }; // straight-up direction to surface point
  const squashAll = (g, k = 1) => { const p = g.attributes.position, v = new THREE.Vector3(); for (let i = 0; i < p.count; i++) { squash(v.fromBufferAttribute(p, i).normalize()).multiplyScalar(k); p.setXYZ(i, v.x, v.y, v.z); } return g; };
  const surface = (la, lo) => squash(new THREE.Vector3(cos(la) * cos(lo), sin(la), -cos(la) * sin(lo))); // radians
  const ecef = (lat, lon, r = 1) => surface(lat * D, lon * D).multiplyScalar(r);
  const W = T.world = { squashAll, surface, calm, ready: false, mode: 'globe', sel: -1, batch: null, eyes: false, video: false };
  let R, S, cam, earth, spin, clouds, atmo, dome, stars, consts, pts, geo, sunSprite, moonSprite, orbitLine, trackLine, foot, you, pads, padGroup, model, light, amb, borders;
  let VW = 1, VH = 1, dpr = 1, tick = { t: 0, buf: null };
  W.nearest = { own: 1.19, map: 1.0011 }; // closest zoom: 1,200 km up with the built-in 2 km map, 7 km up with the streamed one
  W.closest = W.nearest.own; const lampU = { value: 0 }; // lamp: how far the ground is lit whatever the hour, so a close-up map is readable at night
  const G = W.cam = { lat: 18, lon: -60, d: 6, td: 6, vlat: 0, vlon: 0, tilt: 0, fly: null, drift: !calm };
  const ride = W.ride = { yaw: 0.35, pitch: 0.2, d: 0.055, td: 0.055 };
  const sky = W.sky = { az: 180, el: 35, vaz: 0, vel: 0, fov: 62, q: null, up: null, fwd: null };
  const off = { x: 0, y: 0, tx: 0, ty: 0 };
  const sunU = { value: new THREE.Vector3(1, 0, 0) };

  // ---------------------------------------------------------------- shaders
  const GLSL_SIMPLE = 'varying vec2 vUv;varying vec3 vN,vW;void main(){vUv=uv;vN=normalize(mat3(modelMatrix)*normal);vec4 w=modelMatrix*vec4(position,1.);vW=w.xyz;gl_Position=projectionMatrix*viewMatrix*w;}';
  // With TILE defined this draws one close-up tile: the sharp image where it has loaded, the whole-Earth one until then.
  const EARTH_FS = `uniform sampler2D day,aux;uniform vec3 sun;uniform float cloudOn,lamp;varying vec2 vUv;varying vec3 vN,vW;
  #ifdef TILE
  uniform sampler2D tDay,tNight;uniform vec4 box;uniform vec2 edge,on;
  vec2 inTile(float e){vec2 t=(vUv-box.xy)/box.zw;t.y=1.-t.y;return mix(vec2(e),vec2(1.-e),t);}
  #endif
  vec3 grade(vec3 c,float m){float k=dot(c,vec3(.25,.45,.30));vec3 w=(c*.62+k*.38)*vec3(.50,.78,.92)/(1.+.55*k)+vec3(0.,.010,.024);return mix(c,w,m);}
  void main(){
    vec3 n=normalize(vN),v=cameraPosition-vW;float z=length(v),s=dot(n,sun),d=smoothstep(-.1,.22,s);v/=z;
    vec3 x=texture2D(aux,vUv).rgb,c=grade(texture2D(day,vUv).rgb,x.b);
    x.r=max(x.r-.06,0.)*1.06; // compression noise
    #ifdef TILE
    if(on.x>0.)c=mix(c,texture2D(tDay,inTile(edge.x)).rgb,on.x);
    if(on.y>0.)x.r=mix(x.r,texture2D(tNight,inTile(edge.y)).r,on.y);
    #endif
    float near=1.-smoothstep(.12,.95,z),cl=x.g*cloudOn*(1.-near); // clouds thin out as you come down through them
    c=pow(c,vec3(.86))*1.12;
    d=max(d,lamp);float lum=mix(max(s,0.),.85,lamp);
    vec3 lit=c*(.10+1.12*pow(lum,.62));
    lit+=x.b*(1.-cl)*pow(max(dot(reflect(-sun,n),v),0.),38.)*vec3(1.,.9,.72)*.4*d;
    lit=mix(lit,vec3(.93,.95,.98)*(.08+.98*pow(lum,.6)),cl*.86);
    vec3 dark=c*mix(vec3(.030,.040,.070),vec3(.075,.095,.150),near)+vec3(.004,.007,.014)+cl*vec3(.016,.021,.032);
    float g=pow(-log(1.-min(x.r,.985))*.60,1.3)*(1.-.72*cl)*mix(1.45,1.1,near);
    dark+=mix(vec3(1.,.60,.25),vec3(1.,.90,.72),smoothstep(.3,.92,x.r))*(1.-exp(-g*1.7));
    vec3 o=mix(dark,lit,d);
    o+=(c*.9+cl*.5+.012)*vec3(1.,.42,.16)*exp(-pow((s-.02)*8.,2.))*.42;
    float f=1.-max(dot(n,v),0.);
    o+=mix(vec3(.02,.05,.12),vec3(.24,.50,.95),smoothstep(-.2,.35,s))*pow(f,2.6)*mix(.85,.6,near);
    gl_FragColor=vec4(o,1.);}`;
  const ATMO_FS = `uniform vec3 sun;varying vec3 vW;void main(){
    vec3 r=normalize(vW-cameraPosition);float t=-dot(cameraPosition,r);if(t<0.)discard;
    vec3 p=cameraPosition+r*t;float b=length(p),h=max(b-1.,0.);vec3 n=p/b;float s=dot(n,sun);
    float a=exp(-h/.011)*.95+exp(-h/.035)*.22;float day=smoothstep(-.28,.22,s);
    vec3 c=mix(vec3(.95,.38,.12),vec3(.30,.58,1.),smoothstep(-.12,.16,s));
    vec3 o=c*a*(day+.035)*smoothstep(1.19,1.08,b);gl_FragColor=vec4(o,max(o.r,max(o.g,o.b)));}`;
  const PTS_VS = `attribute vec3 aP,aV;attribute vec4 aS;attribute float aK;uniform float dt,px,rise,skyMode,eyes,dark;uniform vec3 sun,obs,up;varying vec3 vC;varying float vL,vK;
  void main(){
    vec3 p=aP;float r=length(p);if(r<100.||aS.a<=0.){gl_Position=vec4(2.,2.,2.,1.);gl_PointSize=0.;return;}
    p+=aV*dt-.5*${MU}*p/(r*r*r)*dt*dt;p/=${RE};
    p=vec3(p.x,p.z,-p.y);p*=mix(1./length(p),1.,rise);
    float d=dot(p,sun),h=length(p-d*sun);vL=d>0.?1.:smoothstep(.985,1.01,h);vK=aK;
    vec3 q=p-obs;float el=dot(normalize(q),up);
    if(skyMode>.5&&(el<.0||(eyes>.5&&(vL<.5||dark<.5)))){gl_Position=vec4(2.,2.,2.,1.);gl_PointSize=0.;return;}
    vC=aS.rgb;vec4 m=viewMatrix*vec4(p,1.);gl_Position=projectionMatrix*m;
    float z=length(m.xyz);
    float g=skyMode>.5?clamp(1.05/pow(z,.62),2.4,6.):clamp(5.2/pow(z,.9),1.15,5.);
    gl_PointSize=aS.a*g*px*(skyMode>.5?mix(.8,1.2,vL):1.);}`;
  const PTS_FS = `uniform float skyMode;varying vec3 vC;varying float vL,vK;void main(){
    float r=length(gl_PointCoord-.5)*2.;if(r>1.)discard;
    float core=smoothstep(.62,.38,r),halo=pow(1.-r,2.)*.55;
    float lo=vK>.1?.95:.42;float a=(core+halo)*mix(lo,1.,vL);
    vec3 c=mix(vC*mix(.75,1.,step(.1,vK)),mix(vC,vec3(1.),core*.35),vL);
    if(vK>.5){float ring=smoothstep(.16,.06,abs(r-.82));a=max(a*step(r,.62),ring);}
    gl_FragColor=vec4(c,min(a,1.));}`;
  const DOME_FS = `uniform vec3 sun,up,n,e;varying vec3 vW;void main(){
    vec3 r=normalize(vW-cameraPosition);float h=dot(r,up),sa=dot(sun,up);
    float day=smoothstep(-.12,.10,sa),tw=exp(-pow((sa+.03)*7.,2.));
    vec3 zen=mix(vec3(.010,.016,.032),vec3(.10,.30,.62),day),hor=mix(vec3(.030,.048,.080),vec3(.56,.74,.90),day);
    vec3 c=mix(hor,zen,pow(clamp(h,0.,1.),.45));
    float az=dot(normalize(r-up*h),normalize(sun-up*sa+1e-4));
    c+=vec3(.95,.42,.16)*tw*pow(max(az,0.),3.)*exp(-max(h,0.)*5.)*.7;
    vec3 g=mix(vec3(.016,.021,.027),vec3(.10,.115,.12),day)*(1.-.5*clamp(-h*1.6,0.,1.));
    float A=atan(dot(r,e),dot(r,n))*57.29578,E=asin(clamp(h,-1.,1.))*57.29578;
    float fa=fwidth(A),fe=fwidth(E);if(fa>5.)fa=1e3;
    float la=1.-smoothstep(0.,1.3,abs(fract(A/30.+.5)-.5)*30./fa),le=1.-smoothstep(0.,1.3,abs(fract(E/30.+.5)-.5)*30./fe);
    c=mix(g,c,smoothstep(-.004,.004,h));
    c+=vec3(.55,.68,.8)*(la*smoothstep(1.45,1.2,abs(E)*.01745)+le)*.085;
    c+=vec3(.75,.85,.95)*(1.-smoothstep(0.,1.6,abs(E)/fe))*.3;
    gl_FragColor=vec4(c,1.);}`;

  // ---------------------------------------------------------------- set-up
  W.init = function (canvas) {
    R = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'high-performance' });
    R.outputColorSpace = THREE.LinearSRGBColorSpace; THREE.ColorManagement.enabled = false;
    R.setClearColor(0, 0); W.maxTex = R.capabilities.maxTextureSize;
    S = new THREE.Scene(); cam = W.camera = new THREE.PerspectiveCamera(42, 1, 0.01, 220);
    const blank = c => { const t = new THREE.DataTexture(new Uint8Array(c), 1, 1); t.needsUpdate = true; return t; };
    spin = new THREE.Group(); S.add(spin); W.spin = spin; if (T.web) { W.closest = W.nearest.map; T.map.init({ renderer: R, parent: spin, sun: sunU, lamp: lampU }); }
    earth = new THREE.Mesh(squashAll(new THREE.SphereGeometry(1, 240, 160)), new THREE.ShaderMaterial({ vertexShader: GLSL_SIMPLE, fragmentShader: EARTH_FS,
      uniforms: { day: { value: blank([12, 28, 52, 255]) }, aux: { value: blank([0, 0, 255, 255]) }, sun: sunU, cloudOn: { value: 1 }, lamp: lampU } }));
    spin.add(earth);
    atmo = new THREE.Mesh(new THREE.SphereGeometry(1.2, 64, 48), new THREE.ShaderMaterial({ vertexShader: GLSL_SIMPLE, fragmentShader: ATMO_FS, uniforms: { sun: sunU },
      side: THREE.BackSide, blending: THREE.AdditiveBlending, premultipliedAlpha: true, transparent: true, depthWrite: false })); S.add(atmo); atmo.renderOrder = 2;
    dome = new THREE.Mesh(new THREE.SphereGeometry(90, 48, 32), new THREE.ShaderMaterial({ vertexShader: GLSL_SIMPLE, fragmentShader: DOME_FS, side: THREE.BackSide, depthTest: false, depthWrite: false,
      uniforms: { sun: sunU, up: { value: new THREE.Vector3() }, n: { value: new THREE.Vector3() }, e: { value: new THREE.Vector3() } } })); dome.renderOrder = -10; dome.visible = false; dome.frustumCulled = false; S.add(dome);
    light = new THREE.DirectionalLight(0xffffff, 3); amb = new THREE.AmbientLight(0x8fb4e0, 0.7); S.add(light, light.target, amb);
    sunSprite = glow([255, 244, 220], 9); moonSprite = moonDisc(); S.add(sunSprite, moonSprite);
    const lm = (c, o) => new THREE.LineBasicMaterial({ color: c, transparent: true, opacity: o, depthWrite: false });
    orbitLine = new THREE.Line(new THREE.BufferGeometry(), new THREE.ShaderMaterial({ transparent: true, depthWrite: false, uniforms: { c: { value: new THREE.Color('#fff') }, head: { value: 0.5 }, o: { value: 1 } },
      vertexShader: 'attribute float k;varying float vK;void main(){vK=k;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',
      fragmentShader: 'uniform vec3 c;uniform float head,o;varying float vK;void main(){float b=fract(head-vK);gl_FragColor=vec4(c,o*(.14+.8*pow(1.-b,3.)));}' }));
    trackLine = new THREE.LineSegments(new THREE.BufferGeometry(), lm(0xffffff, 0.3)); foot = new THREE.LineLoop(new THREE.BufferGeometry(), lm(0xffffff, 0.55));
    for (const o of [orbitLine, trackLine, foot]) { o.visible = false; o.frustumCulled = false; } S.add(orbitLine); spin.add(trackLine, foot);
    you = new THREE.Group(); you.add(ring(0.010, 0.0125, 0xffffff, 1), ring(0, 0.0052, 0xffffff, 1)); spin.add(you); padGroup = new THREE.Group(); spin.add(padGroup);
    addEventListener('resize', resize); resize(); G.d = G.td = W.home(); W.ready = true;
  };
  function resize() {
    VW = innerWidth; VH = innerHeight; dpr = min(devicePixelRatio || 1, W.cap || 2); R.setPixelRatio(dpr); R.setSize(VW, VH, false); cam.aspect = VW / VH; W.size = [VW, VH]; W.dpr = dpr;
  }
  W.quality = c => { W.cap = c; resize(); };
  W.home = () => { const a = min(1, (VW - (VW > 900 ? 380 : 0)) / VH), h = atan(tan(21 * D) * a); return clamp((a < 0.8 ? 1.04 : 1.3) / sin(h), 3, 9); };
  function glow(c, size) {
    const k = document.createElement('canvas'); k.width = k.height = 128; const x = k.getContext('2d'), g = x.createRadialGradient(64, 64, 0, 64, 64, 64), q = a => `rgba(${c},${a})`;
    g.addColorStop(0, q(1)); g.addColorStop(0.09, q(1)); g.addColorStop(0.16, q(0.42)); g.addColorStop(0.4, q(0.1)); g.addColorStop(1, q(0)); x.fillStyle = g; x.fillRect(0, 0, 128, 128);
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(k), blending: THREE.AdditiveBlending, depthWrite: false, transparent: true })); s.scale.setScalar(size); return s;
  }
  function moonDisc() {
    const k = document.createElement('canvas'); k.width = k.height = 64; const x = k.getContext('2d'); x.fillStyle = '#d9d7d0'; x.beginPath(); x.arc(32, 32, 29, 0, 7); x.fill();
    x.fillStyle = 'rgba(120,120,125,.45)'; for (const [a, b, r] of [[24, 22, 8], [38, 20, 6], [30, 36, 5], [43, 34, 5], [20, 36, 4]]) { x.beginPath(); x.arc(a, b, r, 0, 7); x.fill(); }
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(k), depthWrite: false, transparent: true })); s.scale.setScalar(1.1); return s;
  }
  const ring = (a, b, c, o) => new THREE.Mesh(new THREE.RingGeometry(a, b, 40), new THREE.MeshBasicMaterial({ color: c, transparent: true, opacity: o, side: THREE.DoubleSide, depthWrite: false }));
  const plant = (o, lat, lon, r = 1.002) => { o.position.copy(ecef(lat, lon, r)); o.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), o.position.clone().normalize()); };

  W.texture = async function (name, url) { // through fetch, so the image is never cross-origin tainted
    const b = await (await fetch(url)).blob(), im = new Image(), u = URL.createObjectURL(b);
    await new Promise((ok, no) => { im.onload = ok; im.onerror = no; im.src = u; });
    const t = new THREE.Texture(im); t.anisotropy = min(8, R.capabilities.getMaxAnisotropy()); t.wrapS = THREE.RepeatWrapping; t.needsUpdate = true;
    const old = earth.material.uniforms[name].value; earth.material.uniforms[name].value = t; old.dispose(); setTimeout(() => URL.revokeObjectURL(u), 5e3);
  };
  W.initTiles = m => T.tiles.init({ manifest: m, parent: spin, renderer: R, base: earth.material.uniforms, vertexShader: GLSL_SIMPLE, fragmentShader: EARTH_FS });
  W.setBorders = function (arcs) { // each arc: a first point, then steps, in 1/200 degree
    const p = []; for (const a of arcs) { let x = a[0], y = a[1], u = ecef(y / 200, x / 200, 1.0004); for (let i = 2; i < a.length; i += 2) { x += a[i]; y += a[i + 1]; const v = ecef(y / 200, x / 200, 1.0004); p.push(u.x, u.y, u.z, v.x, v.y, v.z); u = v; } }
    borders = new THREE.LineSegments(new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(p, 3)), new THREE.LineBasicMaterial({ color: 0xbfd6ea, transparent: true, opacity: 0.2, depthWrite: false }));
    borders.visible = T.opt.borders; spin.add(borders);
  };
  W.setStars = function (list, lines) {
    const p = [], c = [], s = [];
    for (const [ra, dec, m, bv] of list) {
      const v = w3(A.radec(ra, dec), 80); p.push(v.x, v.y, v.z); s.push(clamp(6.2 - m * 0.85, 1.7, 8));
      const h = clamp(bv, -0.2, 1.7), b = clamp(1.2 - m * 0.11, 0.55, 1); c.push(b * (h < 0.4 ? 0.8 + h * 0.4 : 1), b * (0.92 - abs(h - 0.4) * 0.12), b * (h < 0.4 ? 1 : 1.1 - h * 0.32));
    }
    const g = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(p, 3)).setAttribute('c', new THREE.Float32BufferAttribute(c, 3)).setAttribute('s', new THREE.Float32BufferAttribute(s, 1));
    const u = { px: { value: 1 }, o: { value: 1 }, up: { value: new THREE.Vector3() }, clip: { value: 0 } };
    const vs = b => `uniform vec3 up;uniform float clip,px;varying float vH;${b ? 'attribute vec3 c;attribute float s;varying vec3 vC;' : ''}void main(){vH=clip>.5?dot(normalize(position),up):1.;${b ? 'vC=c;gl_PointSize=s*px;' : ''}gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`;
    stars = new THREE.Points(g, new THREE.ShaderMaterial({ uniforms: u, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, vertexShader: vs(1),
      fragmentShader: 'uniform float o;varying vec3 vC;varying float vH;void main(){float r=length(gl_PointCoord-.5)*2.;gl_FragColor=vec4(vC,o*pow(max(1.-r,0.),1.4)*1.5*smoothstep(0.,.05,vH));}' }));
    const q = []; for (const l of lines) for (let i = 0; i + 3 < l.length; i += 2) for (const k of [i, i + 2]) { const v = w3(A.radec(l[k], l[k + 1]), 80); q.push(v.x, v.y, v.z); }
    consts = new THREE.LineSegments(new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(q, 3)), new THREE.ShaderMaterial({ uniforms: u, transparent: true, depthWrite: false, vertexShader: vs(0),
      fragmentShader: 'uniform float o;varying float vH;void main(){gl_FragColor=vec4(.55,.68,.85,o*.26*smoothstep(0.,.05,vH));}' }));
    for (const o of [stars, consts]) { o.frustumCulled = false; o.renderOrder = -5; S.add(o); } consts.visible = false;
  };
  W.setPads = function (list) {
    pads = W.pads = list; padGroup.clear();
    const g = new THREE.CylinderGeometry(0.0011, 0.0011, 1, 6, 1, true).translate(0, 0.5, 0).rotateX(PI / 2);
    for (const p of list) {
      const o = new THREE.Group(), next = p.next, c = next ? 0xe8582a : 0xc9d6e2, beam = new THREE.Mesh(g, new THREE.ShaderMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, uniforms: { c: { value: new THREE.Color(c) }, a: { value: next ? 0.95 : 0.5 } },
        vertexShader: 'varying float h;void main(){h=position.z;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}', fragmentShader: 'uniform vec3 c;uniform float a;varying float h;void main(){gl_FragColor=vec4(c,a*pow(1.-h,1.6));}' }));
      beam.scale.z = next ? 0.16 : 0.07; o.add(beam, ring(0.0042, 0.0066, c, 0.95)); if (next) { p.pulse = ring(0.9, 1, c, 0.8); o.add(p.pulse); } plant(o, p.lat, p.lon); padGroup.add(o); p.obj = o; p.at = ecef(p.lat, p.lon);
    }
  };
  W.setSats = function (n) {
    if (pts) { S.remove(pts); geo.dispose(); pts.material.dispose(); tick = W.tick = { t: 0, buf: null }; }
    geo = new THREE.BufferGeometry(); const ib = W.ib = new THREE.InterleavedBuffer(new Float32Array(n * 6), 6).setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 3), 3)); geo.setAttribute('aP', new THREE.InterleavedBufferAttribute(ib, 3, 0)); geo.setAttribute('aV', new THREE.InterleavedBufferAttribute(ib, 3, 3));
    geo.setAttribute('aS', new THREE.BufferAttribute(new Float32Array(n * 4), 4)); geo.setAttribute('aK', new THREE.BufferAttribute(new Float32Array(n), 1));
    pts = new THREE.Points(geo, new THREE.ShaderMaterial({ transparent: true, depthWrite: false, vertexShader: PTS_VS, fragmentShader: PTS_FS,
      uniforms: { dt: { value: 0 }, px: { value: 1 }, rise: { value: calm ? 1 : 0 }, skyMode: { value: 0 }, eyes: { value: 0 }, dark: { value: 0 }, sun: sunU, obs: { value: new THREE.Vector3() }, up: { value: new THREE.Vector3(0, 1, 0) } } }));
    pts.frustumCulled = false; pts.renderOrder = 5; S.add(pts); W.riseAt = performance.now(); W.n = n; W.style = geo.attributes.aS; W.special = geo.attributes.aK;
  };
  W.setTick = function (t, buf) { W.ib.array.set(buf); W.ib.needsUpdate = true; tick = W.tick = { t, buf: W.ib.array }; };
  W.setStyle = function (fn) { // fn(i) -> [r,g,b,size]; size 0 hides
    const a = W.style.array, k = W.special.array; for (let i = 0; i < W.n; i++) { const s = fn(i); const j = i * 4; a[j] = s[0]; a[j + 1] = s[1]; a[j + 2] = s[2]; a[j + 3] = s[3]; k[i] = s[4]; } W.style.needsUpdate = W.special.needsUpdate = true;
  };
  const shown = i => W.style.array[i * 4 + 3] > 0;

  // ---------------------------------------------------------------- positions
  let frameT = 0;
  W.pos = function (i, out = [0, 0, 0]) { // km now, using the same formula as the shader
    const b = tick.buf; if (!b) return null; const k = i * 6, x = b[k], y = b[k + 1], z = b[k + 2], r = hypot(x, y, z); if (r < 100) return null;
    const dt = clamp((frameT - tick.t) / 1e3, -240, 240), g = -0.5 * MU / (r * r * r) * dt * dt; out[0] = x + b[k + 3] * dt + g * x; out[1] = y + b[k + 4] * dt + g * y; out[2] = z + b[k + 5] * dt + g * z; return out;
  };
  W.vel = i => { const b = tick.buf, k = i * 6; return b ? [b[k + 3], b[k + 4], b[k + 5]] : [0, 0, 0]; };
  W.shown = shown;

  // ---------------------------------------------------------------- selection visuals
  W.select = function (i) {
    W.sel = i; if (model) { S.remove(model); model = null; }
    const on = i >= 0; orbitLine.visible = trackLine.visible = foot.visible = false; W.path = null; if (!on) return;
    model = buildModel(T.sats.kind[i], T.sats.gen[i]); S.add(model); W.refreshPath();
  };
  W.refreshPath = async function () {
    const i = W.sel; if (i < 0) return; const t = frameT || T.clock.now(), o = await T.ask({ type: 'orbit', i, t }); if (W.sel !== i) return;
    const n = o.path.length / 3, p = new Float32Array(n * 3), k = new Float32Array(n); for (let j = 0; j < n; j++) { p[j * 3] = o.path[j * 3] / RE; p[j * 3 + 1] = o.path[j * 3 + 2] / RE; p[j * 3 + 2] = -o.path[j * 3 + 1] / RE; k[j] = j / (n - 1); }
    orbitLine.geometry.dispose(); orbitLine.geometry = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(p, 3)).setAttribute('k', new THREE.BufferAttribute(k, 1)); orbitLine.visible = true; orbitLine.material.uniforms.c.value.set(T.tint(i));
    const q = []; for (let j = 0; j + 1 < n; j += 2) { const a = ecef(o.track[j * 2], o.track[j * 2 + 1], 1.0025), b = ecef(o.track[j * 2 + 2], o.track[j * 2 + 3], 1.0025); if (a.distanceTo(b) < 0.4) q.push(a.x, a.y, a.z, b.x, b.y, b.z); }
    trackLine.geometry.dispose(); trackLine.geometry = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(q, 3)); trackLine.visible = true; W.path = { t, period: o.period };
  };
  function updateFoot(p) { // where the satellite stands at least 25 degrees above the horizon
    const g = A.ground(p, frameT), r = RE + g.alt, e = 25 * D, rho = PI / 2 - e - Math.asin(RE * cos(e) / r); if (!(rho > 0)) { foot.visible = false; return; }
    const q = [], c = ecef(g.lat, g.lon), n = Math.abs(c.y) > 0.99 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0), e1 = n.cross(c).normalize(), e2 = c.clone().cross(e1);
    for (let k = 0; k < 96; k++) { const a = k / 96 * 2 * PI, v = c.clone().multiplyScalar(cos(rho)).addScaledVector(e1, sin(rho) * cos(a)).addScaledVector(e2, sin(rho) * sin(a)).multiplyScalar(1.0025); q.push(v.x, v.y, v.z); }
    foot.geometry.setAttribute('position', new THREE.Float32BufferAttribute(q, 3)); foot.visible = true;
  }
  function panelTex(c, l) { const k = document.createElement('canvas'); k.width = 128; k.height = 64; const x = k.getContext('2d'); x.fillStyle = c; x.fillRect(0, 0, 128, 64); x.strokeStyle = l; x.lineWidth = 2; for (let i = 0; i <= 128; i += 16) { x.moveTo(i, 0); x.lineTo(i, 64); } for (let i = 0; i <= 64; i += 32) { x.moveTo(0, i); x.lineTo(128, i); } x.stroke(); return new THREE.CanvasTexture(k); }
  function buildModel(kind, gen) { // simplified shapes in metres: x = forward, y = up, z = sideways
    const g = new THREE.Group(), M = (c, o = {}) => new THREE.MeshPhongMaterial({ color: c, shininess: 60, side: THREE.DoubleSide, ...o }), add = (geo, mat, x = 0, y = 0, z = 0) => { const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); g.add(m); return m; };
    const box = (a, b, c) => new THREE.BoxGeometry(a, b, c), cyl = (a, b, h, n = 28, open) => new THREE.CylinderGeometry(a, b, h, n, 1, open).rotateZ(-PI / 2); let span = 30;
    const solar = M(0xffffff, { map: panelTex('#16264a', '#5b7bb4'), shininess: 110, emissive: 0x070d1c }), gold = M(0xffffff, { map: panelTex('#7a4a1c', '#d79a4c'), emissive: 0x140a03 }), white = M(0xe9edf0), grey = M(0x9aa3ab), black = M(0x20242a);
    if (kind === 'S') {
      const old = gen === 'v1' || gen === 'v15'; span = old ? 11 : gen === 'v3' ? 38 : 30; const w = old ? 2.8 : gen === 'v3' ? 6.4 : 4.1, l = old ? 1.6 : gen === 'v3' ? 3.2 : 2.7;
      add(box(w, 0.26, l), white); add(box(w * 0.96, 0.05, l * 0.94), grey, 0, -0.17); for (const s of [-1, 1]) add(box(w * 0.3, 0.05, l * 0.36), black, s * w * 0.24, -0.21, 0); // phased-array faces
      if (gen === 'v2d') add(box(2.7, 0.08, 2.3), M(0xc9d2da), 0, -1.1, 0);
      if (old) { add(box(2.8, 0.05, 8.1), solar, 0, 0.35, l / 2 + 4.5); add(box(0.12, 0.12, 0.9), grey, 0, 0.25, l / 2 + 0.3); }
      else for (const s of [-1, 1]) { const L = (span - l) / 2 - 1; add(box(w, 0.05, L), solar, 0, 0.1, s * (l / 2 + 0.9 + L / 2)); add(box(0.16, 0.16, 1), grey, 0, 0.1, s * (l / 2 + 0.45)); }
    } else if (kind === 'R' || kind === 'D') {
      if (kind === 'D') { span = 6; add(cyl(1.8, 1.8, 2, 18, true), white).scale.z = 0.4; }
      else { span = 16; add(cyl(1.83, 1.83, 9.2), white); add(cyl(0.6, 1.83, 1.4), grey, 5.2); add(cyl(1.83, 1.5, 0.7), black, -4.9); add(cyl(0.35, 1.5, 3, 28, true), M(0x4a4038, { emissive: 0x120a05 }), -6.6); }
      g.children.forEach(m => m.position.x += 0);
    } else if (kind === 'C') {
      span = 9; add(cyl(0.95, 1.95, 3.1), white, 2.1); add(new THREE.SphereGeometry(0.95, 24, 12, 0, 2 * PI, 0, PI / 2).rotateZ(-PI / 2), white, 3.65); add(cyl(1.95, 2, 0.35), black, 0.4); add(cyl(1.85, 1.85, 3.6), white, -1.6);
      add(new THREE.CylinderGeometry(1.88, 1.88, 3.5, 24, 1, true, 0, PI).rotateZ(PI / 2), solar, -1.6); for (const a of [0.8, 2.4, 3.9, 5.5]) add(box(2.6, 0.06, 0.9), black, -1.9, cos(a) * 2.2, sin(a) * 2.2).rotation.x = -a + PI / 2; for (const a of [0.7, 2.44]) add(new THREE.CircleGeometry(0.24, 16).rotateY(PI / 2), black, 3.2, sin(a) * 1.1, cos(a) * 1.1);
    } else {
      span = 95; add(box(2, 2, 92), grey, 0, 5, 0); for (const z of [-44, -31, 31, 44]) for (const s of [-1, 1]) add(box(34, 0.2, 11), gold, s * 20, 5, z); for (const z of [-11, 11]) add(box(0.3, 9, 14), white, -5, 0, z);
      add(cyl(2.1, 2.1, 44), white, 0, 0, 0); add(cyl(1.9, 1.9, 16), white, 12, -4, 0).rotation.y = PI / 2; add(cyl(2.1, 2.1, 12), grey, -20, 0, 0); add(cyl(1.95, 1.95, 7), white, 22, 0, 0); add(new THREE.CylinderGeometry(1, 1.9, 3.6, 28), white, 16, 5, 0); add(new THREE.CylinderGeometry(1.85, 1.85, 3.4, 28), M(0xbfc7cf), 16, 2.6, 0);
    }
    const k = (kind === 'C' || kind === 'R' || kind === 'D' ? 0.0125 : 0.021) / span; g.children.forEach(m => { m.position.multiplyScalar(1); }); g.scale.setScalar(k); g.renderOrder = 2; g.visible = false; g.userData.white = white; return g;
  }

  // ---------------------------------------------------------------- camera poses
  const v = () => new THREE.Vector3(), mtx = new THREE.Matrix4();
  const lookQ = (fwd, up) => { const z = fwd.clone().negate(), x = up.clone().cross(z).normalize(), y = z.clone().cross(x); return new THREE.Quaternion().setFromRotationMatrix(mtx.makeBasis(x, y, z)); };
  function frameAt(lat, lon) { const o = A.site(lat, lon, frameT); return { p: w3(o.p), u: w3(o.u, 1), n: w3(o.n, 1), e: w3(o.e, 1), o }; }
  function poseGlobe() { // looks at a point on the ground; leans over on the way down, then straightens up to read the map
    const f = frameAt(G.lat, G.lon), h = G.d - 1, lean = smooth(1.3, 0.16, h) * mix(0.18, 0.82, smooth(0.008, 0.13, h)), t = clamp(lean + G.tilt * smooth(6, 1.5, h), 0, 1.36), dir = f.u.clone().multiplyScalar(cos(t)).addScaledVector(f.n, -sin(t));
    return { p: f.p.clone().addScaledVector(dir, h), q: lookQ(dir.clone().negate(), f.n.clone().multiplyScalar(cos(t)).addScaledVector(f.u, sin(t))), fov: 42, near: clamp(h * 0.12, 6e-5, 1) };
  }
  function satFrame(i) { const p = W.pos(i); if (!p) return null; const u = w3(p).normalize(), vel = w3(W.vel(i), 1), f = vel.addScaledVector(u, -vel.dot(u)).normalize(); return { p: w3(p), u, f, w: f.clone().cross(u) }; }
  function poseRide() {
    const s = satFrame(W.sel); if (!s) return poseGlobe(); const { yaw, pitch, d } = ride;
    const o = s.f.clone().multiplyScalar(-cos(pitch) * cos(yaw)).addScaledVector(s.w, cos(pitch) * sin(yaw)).addScaledVector(s.u, sin(pitch)), p = s.p.clone().addScaledVector(o, d);
    const r = p.length(); if (r < 1.004) p.multiplyScalar(1.004 / r); return { p, q: lookQ(s.p.clone().sub(p).normalize(), s.u), fov: 46, near: 0.0015 };
  }
  W.skyDir = (az, el, f) => f.u.clone().multiplyScalar(sin(el * D)).addScaledVector(f.n, cos(el * D) * cos(az * D)).addScaledVector(f.e, cos(el * D) * sin(az * D));
  function poseSky() {
    const o = T.obs, f = frameAt(o.lat, o.lon); W.here = f; let fwd, up;
    if (sky.fwd) { const m = a => f.e.clone().multiplyScalar(a[0]).addScaledVector(f.n, a[1]).addScaledVector(f.u, a[2]); fwd = m(sky.fwd); up = m(sky.up); }
    else { fwd = W.skyDir(sky.az, sky.el, f); up = W.skyDir(sky.az, sky.el + 90, f); }
    return { p: f.u.clone().multiplyScalar(1.0004), q: lookQ(fwd, up), fov: sky.fov, near: 0.002 };
  }
  const pose = m => m === 'ride' ? poseRide() : m === 'sky' ? poseSky() : poseGlobe();
  let blend = null, last = null;
  W.setMode = function (m, ms = 1900) {
    if (m === W.mode && !blend) return; if (m === 'globe' && W.mode !== 'globe') { // come back out above where we were
      const p = W.mode === 'sky' ? T.obs : (() => { const q = W.sel >= 0 && W.pos(W.sel); return q ? A.ground(q, frameT) : G; })(); G.lat = clamp(p.lat, -80, 80); G.lon = p.lon; G.vlat = G.vlon = 0; G.fly = null; G.d = G.td = min(W.home(), W.mode === 'ride' ? 2.8 : 3.4); }
    blend = last && !calm ? { from: last, k: 0, ms, prev: W.mode } : null; W.mode = m; if (m === 'ride') { const k = T.sats.kind[W.sel]; ride.td = (k === 'I' ? 0.05 : 0.042) * (VW < VH ? 1.35 : 1); ride.d = calm ? ride.td : 0.4; ride.yaw = { S: 0.55, C: 2.25, R: 0.7, D: 0.7, I: 0.75 }[k]; ride.pitch = k === 'S' ? 0.3 : 0.2; }
  };
  W.flyTo = function (lat, lon, d, ms = 1400) { G.drift = false; G.vlat = G.vlon = 0; const dl = ((lon - G.lon + 540) % 360 + 360) % 360 - 180; if (calm) { G.lat = clamp(lat, -82, 82); G.lon = lon; G.d = G.td = d || G.d; return; } G.fly = { a: [G.lat, G.lon, G.d], b: [clamp(lat, -82, 82), G.lon + dl, d || G.d], k: 0, ms }; };
  const ease = t => t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;

  function stepCamera(dt) {
    if (G.fly) { const f = G.fly; f.k = min(1, f.k + dt * 1e3 / f.ms); const e = ease(f.k), far = abs(f.b[1] - f.a[1]) + abs(f.b[0] - f.a[0]), hop = sin(e * PI) * clamp(far / 90, 0, 1) * 0.9; G.lat = mix(f.a[0], f.b[0], e); G.lon = mix(f.a[1], f.b[1], e); G.d = G.td = 1 + exp(mix(Math.log(f.a[2] - 1), Math.log(f.b[2] - 1), e)) + hop; if (f.k >= 1) { G.fly = null; G.td = G.d; } }
    else { G.d += (G.td - G.d) * (1 - exp(-dt * 9)); if (!W.drag) { G.lat += G.vlat * dt; G.lon += G.vlon * dt; const k = exp(-dt * 2.6); G.vlat *= k; G.vlon *= k; } if (G.drift && W.mode === 'globe') G.lon += dt * 1.6; G.lat = clamp(G.lat, -84, 84); }
    ride.d += (ride.td - ride.d) * (1 - exp(-dt * 3.2));
    if (!W.drag) { sky.az += sky.vaz * dt; sky.el = clamp(sky.el + sky.vel * dt, -30, 90); const k = exp(-dt * 4); sky.vaz *= k; sky.vel *= k; }
    const an = G.anchor; if (an && W.mode === 'globe' && !G.fly && !blend) { // keep the spot under the fingers or pointer in place while zooming
      const g = W.groundAt(an.x, an.y), m = clamp(G.d - 1, 0, 1) * 9; if (g) { G.lat = clamp(G.lat + clamp(an.lat - g.lat, -m, m), -84, 84); G.lon += clamp(((an.lon - g.lon + 540) % 360 + 360) % 360 - 180, -m * 2, m * 2); } if (!an.hold && abs(G.td - G.d) < (G.d - 1) * 0.004) G.anchor = null;
    }
    let p = pose(W.mode); if (blend) {
      blend.k = min(1, blend.k + dt * 1e3 / blend.ms); const e = ease(blend.k), a = blend.from.p, ra = a.length(), rb = p.p.length(), da = a.clone().normalize(), db = p.p.clone().normalize(), an = da.angleTo(db);
      const dir = an < 1e-4 ? db : da.multiplyScalar(sin((1 - e) * an) / sin(an)).addScaledVector(db, sin(e * an) / sin(an)); p = { p: dir.multiplyScalar(Math.exp(mix(Math.log(ra - 0.999), Math.log(rb - 0.999), e)) + 0.999), q: blend.from.q.clone().slerp(p.q, smooth(0.1, 1, blend.k)), fov: mix(blend.from.fov, p.fov, e), near: min(p.near, blend.from.near) }; if (blend.k >= 1) blend = null;
    }
    if (!blend || !last) last = { ...p, p: p.p.clone(), q: p.q.clone() }; else if (blend.k > 0) W.live = p;
    if (!blend) last = { p: p.p.clone(), q: p.q.clone(), fov: p.fov, near: p.near };
    cam.position.copy(p.p); cam.quaternion.copy(p.q); cam.fov = p.fov; cam.near = p.near; W.fov = p.fov;
    const ky = 1 - exp(-dt * 7); off.x += (off.tx - off.x) * ky; off.y += (off.ty - off.y) * ky;
    if (abs(off.x) + abs(off.y) > 0.5) cam.setViewOffset(VW, VH, off.x, off.y, VW, VH); else cam.clearViewOffset();
    cam.updateProjectionMatrix(); cam.updateMatrixWorld();
  }
  W.offset = (x, y) => { off.tx = x; off.ty = y; };
  W.blending = () => blend ? blend.k : 1;

  // ---------------------------------------------------------------- frame
  let slow = 0, fast = 0;
  W.frame = function (t, dt, real) {
    frameT = W.t = t; const s = A.sun(t); W.sunV = s; sunU.value.copy(w3(s, 1)); spin.rotation.y = A.gmst(t); spin.updateMatrixWorld();
    stepCamera(dt); const H = G.d - 1, lift = clamp(H * 0.012, 1e-6, 0.002); W.lift = 1 + lift; lampU.value = W.mode === 'globe' && T.map && T.map.on() ? 1 - smooth(0.05, 0.2, H) : 0; const skyish = W.mode === 'sky' && W.blending() > 0.82, inSky = W.inSky = skyish;
    if (pts) { const u = pts.material.uniforms; u.dt.value = clamp((t - tick.t) / 1e3, -240, 240); u.px.value = dpr; u.skyMode.value = inSky ? 1 : 0; u.eyes.value = W.eyes ? 1 : 0; u.rise.value = calm ? 1 : ease(clamp((real - W.riseAt) / 2600, 0, 1)); if (W.here) { u.obs.value.copy(W.here.p); u.up.value.copy(W.here.u); u.dark.value = A.dot(s, W.here.o.u) < sin(-6 * D) ? 1 : 0; } pts.visible = !!tick.buf; }
    earth.visible = !inSky; atmo.visible = !inSky; spin.visible = !inSky; dome.visible = inSky && !W.video; dome.position.copy(cam.position);
    if (W.here) { const u = dome.material.uniforms; u.up.value.copy(W.here.u); u.n.value.copy(W.here.n); u.e.value.copy(W.here.e); }
    earth.material.uniforms.cloudOn.value = T.opt.clouds ? 1 : 0; if (borders) { borders.visible = T.opt.borders && (W.mode !== 'globe' || H > 0.05); borders.material.opacity = 0.2 * smooth(0.05, 0.12, W.mode === 'globe' ? H : 1); }
    if (stars) { const u = stars.material.uniforms; stars.position.copy(cam.position); consts.position.copy(cam.position); u.px.value = dpr * (inSky ? 1.15 : 0.85); u.clip.value = inSky ? 1 : 0; let o = 1; if (inSky) { u.up.value.copy(W.here.u); const sa = A.dot(s, W.here.o.u); o = W.video ? 0.35 : mix(1, 0.12, smooth(-0.14, 0.02, sa)); } u.o.value = o; consts.visible = inSky && T.opt.constellations; }
    const m = A.moon(t), md = w3(A.norm(m), 85), sd = w3(s, 85); sunSprite.position.copy(cam.position).add(sd); if (W.here && inSky) { const q = [m[0] - W.here.o.p[0], m[1] - W.here.o.p[1], m[2] - W.here.o.p[2]]; md.copy(w3(A.norm(q), 85)); } moonSprite.position.copy(cam.position).add(md);
    sunSprite.scale.setScalar(inSky ? 22 : 26); sunSprite.visible = !inSky || A.dot(s, W.here.o.u) > -0.02; moonSprite.visible = !inSky || md.dot(W.here.u) > 0; W.moonDir = md.clone().normalize();
    light.position.copy(cam.position).addScaledVector(sunU.value, 5); light.target.position.copy(cam.position);
    const px = W.mode === 'globe' ? H : max(H, 0.2); you.visible = !!T.obs; if (T.obs) { plant(you, T.obs.lat, T.obs.lon, W.lift); you.scale.setScalar(clamp(px * 0.55, 0.0003, 2.6)); }
    if (pads) for (const p of pads) { p.obj.scale.set(clamp(px * 0.6, 0.0003, 2.4), clamp(px * 0.6, 0.0003, 2.4), 1); p.obj.position.copy(p.at).multiplyScalar(W.lift); if (p.pulse) { const k = calm ? 0.6 : (real / 1800) % 1; p.pulse.scale.setScalar(0.004 + k * 0.03); p.pulse.material.opacity = (1 - k) * 0.9; } }
    if (W.sel >= 0) {
      const f = satFrame(W.sel); if (f) {
        const p = W.pos(W.sel); if (!inSky && (real - (W.footAt || 0) > 180)) { W.footAt = real; updateFoot(p); }
        const near = cam.position.distanceTo(f.p); model.visible = near < 0.9 && !inSky; if (model.visible) { model.position.copy(f.p); model.quaternion.setFromRotationMatrix(mtx.makeBasis(f.f, f.u, f.f.clone().cross(f.u))); const l = A.lit(p, s); light.intensity = l ? 3 : 0.1; amb.intensity = l ? 0.7 : 1.1; }
        if (W.path) { orbitLine.visible = !inSky; orbitLine.material.uniforms.head.value = (0.5 + (t - W.path.t) / W.path.period) % 1; orbitLine.material.uniforms.o.value = W.mode === 'ride' ? 0.45 : 1; if (abs(t - W.path.t) > W.path.period * 0.45) { W.path.t = t; W.refreshPath(); } }
      }
    }
    if (!inSky && T.tiles) T.tiles.update(cam, sunU.value, spin.rotation.y, VW, VH, real);
    if (T.web) T.map.update(cam, spin.rotation.y, VH, real);
    R.render(S, cam);
    if (dt > 0.034) slow++; else if (dt < 0.022) fast++; if (slow + fast > 150) { if (slow > fast * 1.5 && dpr > 1.25) W.quality(dpr > 1.6 ? 1.5 : 1.25); slow = fast = 0; }
  };

  // ---------------------------------------------------------------- picking and projecting
  const pv = new THREE.Vector3();
  W.project = function (p) { pv.copy(p).project(cam); return { x: (pv.x + 1) / 2 * VW, y: (1 - pv.y) / 2 * VH, on: pv.z < 1 && pv.z > -1 }; };
  W.hidden = p => { const d = p.clone().sub(cam.position), l = d.length(); d.divideScalar(l); const b = -cam.position.dot(d); if (b < 0 || b > l) return false; return cam.position.lengthSq() - b * b < 0.994; };
  W.pick = function (x, y, rad) {
    let best = -1, bd = rad; const q = [0, 0, 0], M = new THREE.Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse).elements;
    for (let i = 0; i < W.n; i++) {
      if (!shown(i) || !W.pos(i, q)) continue; const a = q[0] / RE, b = q[2] / RE, c = -q[1] / RE, w = M[3] * a + M[7] * b + M[11] * c + M[15]; if (w <= 0) continue;
      const sx = ((M[0] * a + M[4] * b + M[8] * c + M[12]) / w + 1) / 2 * VW, sy = (1 - (M[1] * a + M[5] * b + M[9] * c + M[13]) / w) / 2 * VH, dd = hypot(sx - x, sy - y) * (T.sats.kind[i] === 'S' ? 1 : 0.55); if (dd >= bd) continue;
      if (W.inSky ? A.look(W.here.o, q).el < 0 || (W.eyes && !A.lit(q, W.sunV)) : W.hidden(new THREE.Vector3(a, b, c))) continue; bd = dd; best = i;
    } return best;
  };
  W.groundAt = function (x, y) { // lat/lon under a screen point
    const o = cam.position.clone(), n = new THREE.Vector3(x / VW * 2 - 1, 1 - y / VH * 2, 0.5).unproject(cam).sub(o).normalize(); o.y /= FLAT; n.y /= FLAT; const l = n.length(); n.divideScalar(l);
    const b = o.dot(n), k = b * b - o.lengthSq() + 1; if (k < 0 || b > 0) return null; const p = o.addScaledVector(n, -b - Math.sqrt(k)), lon = (Math.atan2(-p.z, p.x) - spin.rotation.y) / D;
    return { lat: atan(p.y / hypot(p.x, p.z) / FLAT) / D, lon: ((lon + 540) % 360 + 360) % 360 - 180 };
  };
  W.height = () => W.mode === 'globe' && !blend ? G.d - 1 : max(cam.position.length() - 1, 1e-4);
  W.toWorld = w3; W.ecefWorld = (lat, lon, r) => ecef(lat, lon, r).applyAxisAngle(new THREE.Vector3(0, 1, 0), spin.rotation.y); W.util = { clamp, mix, smooth, lookQ, frameAt };
})();
