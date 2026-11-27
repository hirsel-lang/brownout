const port = process.argv[2] || 8097;
const hold = Number(process.argv[3] || 3) * 1000;
for (const p of ['/', '/app.js', '/vendor/three.core.min.js', '/vendor/three.module.min.js', '/nope']) {
  const r = await fetch(`http://127.0.0.1:${port}${p}`);
  const b = await r.arrayBuffer();
  console.log(p, r.status, r.headers.get('content-type'), b.byteLength);
}
const ws = new WebSocket(`ws://127.0.0.1:${port}/hirsel`, ['hirsel.4']);
ws.binaryType = 'arraybuffer';
let n = 0, first = 0, last = 0;
ws.onopen = () => { console.log('open protocol=', ws.protocol); ws.send(new Uint8Array([1, 66, 82, 1])); };
ws.onmessage = (e) => { const v = new DataView(e.data); n++; last = performance.now(); if (!first) first = last; if (n < 3) console.log('msg', v.getUint8(0).toString(16), e.data.byteLength); };
ws.onclose = (e) => console.log('close', e.code, 'msgs', n);
ws.onerror = (e) => console.log('error', e.message);
setTimeout(() => { console.log('msgs', n, 'hz', ((n - 1) / ((last - first) / 1000)).toFixed(2), 'state', ws.readyState); ws.close(); }, hold);
