// End-to-end check against a running server:
//   node tools/verify.mjs [port]
// GET / and the client assets, then a real WebSocket on /hirsel with the
// hirsel.4 subprotocol: Hello, Welcome, drop in, drive, and read snapshots.
import * as wire from '../web/wire.js';

const port = Number(process.argv[2] ?? 8097);
const base = `http://127.0.0.1:${port}`;
const fail = (why) => { console.error('FAIL', why); process.exit(1); };

for (const path of ['/', '/app.js', '/wire.js', '/style.css', '/vendor/three.module.min.js', '/vendor/three.core.min.js', '/abi.hirsel', '/src/wedge.hirsel', '/src/plow.hirsel', '/src/axe.hirsel', '/blueprint/axe.json', '/blueprint/drum.json']) {
  const res = await fetch(base + path);
  const body = await res.arrayBuffer();
  console.log(`GET ${path} -> ${res.status} ${res.headers.get('content-type')} ${body.byteLength} B`);
  if (res.status !== 200 || body.byteLength === 0) fail(`GET ${path}`);
}
const missing = await fetch(base + '/nope');
console.log(`GET /nope -> ${missing.status}`);
if (missing.status !== 404) fail('unknown path should be 404');

const ws = new WebSocket(`ws://127.0.0.1:${port}/hirsel`, [wire.SUBPROTOCOL]);
ws.binaryType = 'arraybuffer';
const seen = { welcome: null, snaps: [], owns: [], bytes: 0, first: 0, last: 0 };
let mine = wire.NOBODY;
let start = null;

ws.onopen = () => {
  console.log(`websocket open, subprotocol "${ws.protocol}"`);
  if (ws.protocol !== wire.SUBPROTOCOL) fail('subprotocol not negotiated');
  ws.send(wire.hello());
};
ws.onerror = () => fail('websocket error');
ws.onmessage = (ev) => {
  const k = wire.kind(ev.data);
  seen.bytes += ev.data.byteLength;
  if (k === wire.WELCOME) {
    seen.welcome = wire.welcome(ev.data);
    const w = seen.welcome;
    console.log(`Welcome: client ${w.client}, arena R ${w.arenaR} m, ${w.hazards.length} hazards, ${w.designs.length} designs (${w.designs.slice(0, w.premades).map((d) => `${d.name} ${d.cost}pt ${d.mass}kg`).join(', ')})`);
    const premades = w.designs.slice(0, w.premades).map((design) => design.dir);
    if (premades.join(',') !== 'wedge,flipper,drum,bar,axe,plow') fail('unexpected premade roster ' + premades);
    ws.send(wire.spawn(1));
  } else if (k === wire.SNAPSHOT) {
    const s = wire.snapshot(ev.data);
    const now = performance.now();
    if (!seen.first) seen.first = now;
    seen.last = now;
    seen.snaps.push(s);
  } else if (k === wire.OWN) {
    const o = wire.own(ev.data);
    seen.owns.push(o);
    if (o.bot !== wire.NOBODY && mine === wire.NOBODY) {
      mine = o.bot;
      const me = seen.snaps.at(-1).bots.find((b) => b.slot === mine);
      start = me && { x: me.x, y: me.y };
      console.log(`dropped in as bot ${mine} (${seen.welcome.designs[me.design].name}) at ${me.x.toFixed(1)}, ${me.y.toFixed(1)}; pilot mode ${!o.auto}`);
    }
  }
};

// Drive forward for two seconds, fire, then hand over to the autopilot.
const t0 = Date.now();
const drive = setInterval(() => {
  if (mine === wire.NOBODY) return;
  const t = Date.now() - t0;
  ws.send(wire.input(1, 0.2, t > 1500 && t < 1700 ? 1 : 0));
}, 50);
setTimeout(() => { ws.send(wire.auto(true)); ws.send(wire.select(mine)); }, 2600);

setTimeout(() => {
  clearInterval(drive);
  const n = seen.snaps.length;
  if (!seen.welcome || n < 20) fail(`only ${n} snapshots`);
  const hz = (n - 1) / ((seen.last - seen.first) / 1000);
  const s = seen.snaps.at(-1);
  const me = s.bots.find((b) => b.slot === mine);
  const moved = me && start ? Math.hypot(me.x - start.x, me.y - start.y) : 0;
  const events = seen.snaps.reduce((a, x) => a + x.events.length, 0);
  const kinds = {};
  for (const x of seen.snaps) for (const e of x.events) kinds[e.kind] = (kinds[e.kind] ?? 0) + 1;
  const o = seen.owns.at(-1);
  console.log(`${n} snapshots in ${((seen.last - seen.first) / 1000).toFixed(2)} s = ${hz.toFixed(2)} Hz, ${(seen.bytes / n / 1024).toFixed(1)} KiB per snapshot+own, ticks ${seen.snaps[0].tick}..${s.tick}`);
  console.log(`proof: bots ${s.live}, parts ${s.parts}, ${s.hz} Hz, tick p50 ${s.p50} us, p99 ${s.p99} us, max ${s.max} us, ECU faults ${s.faults}, kills ${s.kills}, debris ${s.debris.length}, events seen ${events} ${JSON.stringify(kinds)}`);
  console.log(`own: bot ${o.bot}, auto ${o.auto}, selected ${o.selected}, ecu ${o.ecu ? `steps ${o.ecu.steps}, faults ${o.ecu.faults}, speed ${o.ecu.speed} m/s, ${o.ecu.parts.length} parts` : 'none'}; moved ${moved.toFixed(1)} m under pilot input`);
  if (hz < 18 || hz > 22) fail(`snapshot rate ${hz}`);
  if (mine === wire.NOBODY) fail('never dropped in');
  if (moved < 3) fail('pilot input did not move the bot');
  if (!o.auto) fail('auto toggle not applied');
  if (!o.ecu || o.selected !== mine) fail('selected-bot telemetry missing');
  if (Math.abs(s.hz - 60) > 2) fail(`server reports ${s.hz} Hz`);
  ws.close();
  console.log('PASS');
  process.exit(0);
}, 4200);
