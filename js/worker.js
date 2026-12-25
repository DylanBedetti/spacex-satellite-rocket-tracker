importScripts('../lib/satellite.min.js', 'astro.js', 'engine.js');
onmessage = e => Engine.handle(e.data, (m, t) => postMessage(m, t || []));
