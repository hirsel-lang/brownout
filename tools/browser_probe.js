// The WebDriver runner imports this module on the local Brownout origin.
const wire = await import(new URL('/wire.js', location.origin).href);

function fail(message, detail) {
  throw new Error(detail === undefined ? message : `${message}\n${typeof detail === 'string' ? detail : JSON.stringify(detail, null, 2)}`);
}

function ok(condition, message, detail) {
  if (!condition) fail(message, detail);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// ---------------------------------------------------------------- the bots

const frame = [
  { part: 'Core', at: [3, 2, 0] },
  { part: 'Radar', at: [3, 2, 1] },
  { part: 'Wedge', at: [5, 2, 0], face: '+x' },
  { part: 'LightFrame', at: [4, 2, 0] },
  { part: 'LightFrame', at: [2, 2, 0] },
  { part: 'HeavySteel', at: [3, 1, 0] },
  { part: 'HeavySteel', at: [3, 3, 0] },
  { part: 'GripWheel', at: [4, 1, 0] },
  { part: 'GripWheel', at: [4, 3, 0] },
  { part: 'GripWheel', at: [2, 1, 0] },
  { part: 'GripWheel', at: [2, 3, 0] },
];
const blueprint = (name, hue) => JSON.stringify({ name, chip: 1, hue, parts: frame });

// Honours the pilot. Alone, it turns on the spot and reverses the turn every
// 30 brain ticks (1 s) by a counter kept in Memory: no premade does that, and
// it cannot happen unless Memory survives from tick to tick. The beat is the
// brain's clock: a pack that drops ticks stretches it.
const spinBrain = `// browser probe: turns on the spot, reversing every second.
pub type Memory { n: u64 }

pub fn boot() -> Memory { Memory(n: 0) }

pub fn tick(pilot: botapi.abi.Pilot, s: botapi.abi.Sense, m: Memory) -> (botapi.abi.Cmd, Memory) {
    let mut cmd = botapi.abi.idle()
    if pilot.linked {
        cmd.left = botapi.abi.clamp(pilot.throttle + pilot.steer, -1.0, 1.0)
        cmd.right = botapi.abi.clamp(pilot.throttle - pilot.steer, -1.0, 1.0)
        (cmd, m)
    } else {
        let turn: f64 = if (m.n / 30) % 2 == 0 { 0.8 } else { -0.8 }
        cmd.left = turn
        cmd.right = 0.0 - turn
        (cmd, Memory(n: m.n + 1))
    }
}
`;

// Compiles and passes every static check, then divides by zero on its own
// after 20 brain ticks: the arena must name that fault in fight_report.
const faultBrain = `// browser probe: runs for 20 ticks, then divides by zero.
pub type Memory { n: u64 }

pub fn boot() -> Memory { Memory(n: 0) }

pub fn tick(pilot: botapi.abi.Pilot, s: botapi.abi.Sense, m: Memory) -> (botapi.abi.Cmd, Memory) {
    let mut cmd = botapi.abi.idle()
    let zero = if m.n >= 20 { 0u64 } else { 1u64 }
    let q = 100u64 / zero
    cmd.left = if q > 0 { 0.5 } else { 0.0 }
    cmd.right = cmd.left
    (cmd, Memory(n: m.n + 1))
}
`;

// ---------------------------------------------------------------- MCP client

function session(auth) {
  const headers = { 'content-type': 'application/json', accept: 'application/json, text/event-stream' };
  if (auth?.bearer) headers.authorization = `Bearer ${auth.bearer}`;
  const url = `/mcp${auth?.query ? `?token=${auth.query}` : ''}`;
  let next = 1;
  const self = {
    sid: null,
    async post(body) {
      const h = { ...headers };
      if (self.sid) { h['mcp-session-id'] = self.sid; h['mcp-protocol-version'] = '2025-06-18'; }
      const res = await fetch(url, { method: 'POST', headers: h, body: JSON.stringify(body) });
      const text = await res.text();
      let json = null;
      if (text.length > 0) {
        const type = res.headers.get('content-type') ?? '';
        const payload = type.includes('text/event-stream') ? text.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim()).at(-1) : text;
        try { json = JSON.parse(payload); } catch { fail(`${body.method}: the reply is not JSON`, text.slice(0, 400)); }
      }
      return { res, json };
    },
    async open() {
      const { res, json } = await self.post({ jsonrpc: '2.0', id: next++, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'brownout-browser-probe', version: '1' } } });
      ok(res.status === 200 && json?.result?.serverInfo, `initialize -> ${res.status}`, json);
      self.sid = res.headers.get('mcp-session-id');
      ok(self.sid, 'initialize returned no Mcp-Session-Id');
      const done = await self.post({ jsonrpc: '2.0', method: 'notifications/initialized' });
      ok(done.res.status === 202 || done.res.status === 200, `notifications/initialized -> ${done.res.status}`);
      return json.result;
    },
    async rpc(method, params) {
      const { res, json } = await self.post({ jsonrpc: '2.0', id: next++, method, params });
      ok(res.status === 200 && json && !json.error, `${method} -> ${res.status}`, json);
      return json.result;
    },
    // A tool result: `error` is the tool's own refusal; `data` its JSON when it is JSON.
    async call(name, args) {
      const t0 = performance.now();
      const r = await self.rpc('tools/call', { name, arguments: args });
      const text = (r.content ?? []).filter((c) => c.type === 'text').map((c) => c.text).join('');
      let data = null;
      try { data = JSON.parse(text); } catch { /* prose */ }
      return { error: r.isError === true, text, data, ms: Math.round(performance.now() - t0) };
    },
    async close() {
      const res = await fetch(url, { method: 'DELETE', headers: { ...headers, 'mcp-session-id': self.sid, 'mcp-protocol-version': '2025-06-18' } });
      return res.status;
    },
  };
  return self;
}

async function checkWorkshop({ log, openSocket, closeSocket }) {
  const tag = Array.from(crypto.getRandomValues(new Uint8Array(4)), (byte) =>
    byte.toString(16).padStart(2, '0')).join('');
  const tokenA = `verify-a-${tag}`;
  const tokenB = `verify-b-${tag}`;

  const mcp = session({ bearer: tokenA });
  const info = await mcp.open();
  log(`initialize -> ${info.serverInfo.name} ${info.serverInfo.version}, protocol ${info.protocolVersion}, session ${mcp.sid.slice(0, 8)}...`);

  const listed = await mcp.rpc('tools/list', {});
  const names = listed.tools.map((t) => t.name);
  log(`tools/list -> ${names.join(', ')}`);
  for (const want of ['rules', 'check', 'drill', 'spar', 'deploy', 'fight_report']) {
    const t = listed.tools.find((x) => x.name === want);
    ok(t && t.inputSchema?.type === 'object' && t.description.length > 20, `tools/list lacks ${want}`, listed.tools);
  }
  ok(names.length === 6, 'tools/list should hold exactly the six tools', names);
  const deploySchema = listed.tools.find((t) => t.name === 'deploy').inputSchema;
  ok(deploySchema.required.includes('blueprint_json') && deploySchema.required.includes('brain_hirsel') && !deploySchema.required.includes('token'), 'deploy schema: blueprint_json and brain_hirsel required, token optional', deploySchema);

  const rules = await mcp.call('rules', {});
  ok(!rules.error, 'rules', rules.text);
  for (const want of ['botapi.abi', 'pub type Sense', 'VerticalDrum', 'HorizontalBar', '| Axe | 18 | 15 | 75 |', '100 points', 'pub fn tick', '### Example: wedge', '### Example: flipper', '### Example: drum']) {
    ok(rules.text.includes(want), `rules does not mention ${want}`);
  }
  log(`rules -> ${rules.text.length} bytes of catalog, ABI, primer and three example bots`);

  // The primer's own example must be a bot the server accepts.
  const primer = rules.text.split('### Hirsel in two minutes')[1].split('```hirsel\n')[1].split('```')[0];
  const nameA = `spinlock-${tag}`;
  const nameB = `divzero-${tag}`;
  const bpA = blueprint(nameA, 137);
  const bpB = blueprint(nameB, 201);

  const good = await mcp.call('check', { blueprint_json: bpA, brain_hirsel: spinBrain });
  ok(!good.error && good.data?.pass === true, 'check refused a valid bot', good.text);
  ok(good.data.mode === 'compiled' && good.data.compiler.ran && good.data.compiler.accepted, 'check did not run the real compiler (is the server running with Exec and --work-dir?)', good.data);
  ok(good.data.blueprint.cost === 45 && good.data.blueprint.layers.includes('\n'), 'check: blueprint cost and layer map', good.data.blueprint);
  log(`check (valid bot) -> pass, cost ${good.data.blueprint.cost}/${good.data.blueprint.budget}, ${good.data.blueprint.mass_kg} kg, compiled in ${good.data.compiler.ms} ms (call ${good.ms} ms)`);
  log(good.data.blueprint.layers.replace(/\n+$/, '').split('\n').map((l) => `    ${l}`).join('\n'));

  const primed = await mcp.call('check', { blueprint_json: bpA, brain_hirsel: primer });
  ok(!primed.error && primed.data?.pass === true, 'the example brain in `rules` does not pass check', primed.text);
  log('check (the primer example from rules) -> pass');

  // Every premade brain goes through the same path a custom bot does.
  for (const dir of ['wedge', 'flipper', 'drum', 'bar', 'axe', 'plow']) {
    const src = await (await fetch(`/src/${dir}.hirsel`)).text();
    const bp = await (await fetch(`/blueprint/${dir}.json`)).text();
    const r = await mcp.call('check', { blueprint_json: bp, brain_hirsel: src });
    ok(!r.error && r.data?.pass === true && r.data.compiler.accepted, `check refused the premade ${dir}`, r.text);
  }
  log('check (wedge, flipper, drum, bar, axe, plow as custom bots) -> all pass');

  const heavy = JSON.stringify({ name: 'too much', chip: 2, hue: 1, parts: [...frame, { part: 'VerticalDrum', at: [5, 1, 0] }, { part: 'HorizontalBar', at: [5, 3, 0] }, { part: 'EmpPulse', at: [4, 2, 1] }] });
  const overBudget = await mcp.call('check', { blueprint_json: heavy, brain_hirsel: spinBrain });
  ok(overBudget.data?.pass === false && overBudget.data.blueprint.ok === false && overBudget.data.blueprint.errors.length > 0, 'check accepted a blueprint over budget', overBudget.text);
  log(`check (over budget) -> refused: ${overBudget.data.blueprint.errors[0]}`);

  const escaping = spinBrain.replace('pub fn boot() -> Memory {', 'pub fn leak(out: Stdout) waits { let _ = stdout.write(out, "hi") }\n\npub fn boot() -> Memory {');
  const profile = await mcp.call('check', { blueprint_json: bpA, brain_hirsel: escaping });
  ok(profile.data?.pass === false && profile.data.ecu.ok === false && profile.data.ecu.errors.length > 0, 'check accepted a brain that reaches for Stdout', profile.text);
  log(`check (brain reaching for a capability) -> refused: ${profile.data.ecu.errors[0]}`);

  const mistyped = spinBrain.replace('let turn: f64 = if', 'let turn: f64 = nope + if');
  const typed = await mcp.call('check', { blueprint_json: bpA, brain_hirsel: mistyped });
  ok(typed.data?.pass === false && typed.data.ecu.ok === true && typed.data.compiler.ran && !typed.data.compiler.accepted, 'check: only the compiler can refuse this brain', typed.text);
  const diag = typed.data.compiler.diagnostics[0];
  ok(diag && diag.file === 'brain.hirsel' && diag.line === 13 && diag.message.includes('nope'), 'check: the compiler diagnostic should point at brain.hirsel line 13', typed.data.compiler);
  log(`check (compile error) -> refused: ${diag.rule} ${diag.file}:${diag.line}:${diag.column} ${diag.message}`);

  const hoarder = spinBrain.replace('pub type Memory { n: u64 }', 'pub type Memory { n: u64, a: (u64, u64, u64, u64, u64, u64, u64, u64), b: Row, c: Row, d: Row, e: Row }\npub type Row { a: (u64, u64, u64, u64, u64, u64, u64, u64), b: (u64, u64, u64, u64, u64, u64, u64, u64), c: (u64, u64, u64, u64, u64, u64, u64, u64), d: (u64, u64, u64, u64, u64, u64, u64, u64) }')
    .replaceAll('Memory(n: m.n + 1)', 'Memory(n: m.n + 1, a: m.a, b: m.b, c: m.c, d: m.d, e: m.e)')
    .replace('Memory(n: 0)', 'Memory(n: 0, a: (0, 0, 0, 0, 0, 0, 0, 0), b: row(), c: row(), d: row(), e: row())')
    .replace('pub fn boot()', 'fn row() -> Row { Row(a: (0, 0, 0, 0, 0, 0, 0, 0), b: (0, 0, 0, 0, 0, 0, 0, 0), c: (0, 0, 0, 0, 0, 0, 0, 0), d: (0, 0, 0, 0, 0, 0, 0, 0)) }\n\npub fn boot()');
  const big = await mcp.call('check', { blueprint_json: bpA, brain_hirsel: hoarder });
  ok(big.data?.pass === false, 'check accepted a 1096-byte Memory', big.text);
  log(`check (Memory of 1096 bytes) -> refused: ${big.data.ecu.errors[0] ?? big.data.compiler.diagnostics?.[0]?.message ?? big.data.compiler.error}`);

  // ---------------------------------------------------------------- drill and spar

  const drill = await mcp.call('drill', { blueprint_json: bpA, brain_hirsel: spinBrain });
  ok(!drill.error && Array.isArray(drill.data?.drills) && drill.data.drills.length === 5, 'drill all', drill.text);
  for (const d of drill.data.drills) {
    const { name, status, needs, note, ecu, ...telemetry } = d;
    log(`drill ${name} -> ${status}${note ? ` (${note})` : ''} ${JSON.stringify(telemetry)}${ecu ? ` ecu ${JSON.stringify(ecu)}` : ''}`);
  }
  const byName = Object.fromEntries(drill.data.drills.map((d) => [d.name, d]));
  ok(byName.drive_straight.status === 'pass' && byName.drive_straight.ahead_m > 8, 'drill drive_straight: the pilot-honouring bot should drive straight', byName.drive_straight);
  ok(byName.shove_dummy.status === 'pass', 'drill shove_dummy', byName.shove_dummy);
  ok(byName.self_right.status === 'fail' && byName.self_right.on_its_back_at_tick > 0, 'drill self_right: a bot with no flipper stays on its back', byName.self_right);
  ok(byName.spinner_hit.status === 'skipped', 'drill spinner_hit: no spinner on this bot', byName.spinner_hit);
  ok(byName.load.status === 'pass' && byName.load.ecu.faults === 0, 'drill load', byName.load);
  log(`drill all -> ${drill.ms} ms`);

  const oneDrill = await mcp.call('drill', { blueprint_json: bpA, brain_hirsel: faultBrain, drill_name: 'load' });
  ok(!oneDrill.error && oneDrill.data.drills.length === 1 && oneDrill.data.drills[0].status === 'fail' && oneDrill.data.drills[0].ecu.last_fault === 'Division', 'drill load should catch the divide-by-zero brain', oneDrill.text);
  log(`drill load (divide-by-zero brain) -> fail, ${oneDrill.data.drills[0].ecu.faults} faults, last ${oneDrill.data.drills[0].ecu.last_fault} at site ${oneDrill.data.drills[0].ecu.last_fault_site}`);

  const noDrill = await mcp.call('drill', { blueprint_json: bpA, brain_hirsel: spinBrain, drill_name: 'moonwalk' });
  ok(noDrill.error && noDrill.text.includes('drive_straight'), 'drill should refuse an unknown name', noDrill.text);

  const spar = await mcp.call('spar', { blueprint_json: bpA, brain_hirsel: spinBrain, opponent: 'drum' });
  ok(!spar.error && spar.data?.opponent === 'drum' && spar.data.ticks > 0 && spar.data.ticks <= 1800 && spar.data.you && spar.data.them, 'spar', spar.text);
  ok(spar.data.you.name === nameA && spar.data.them.name === 'drum' && spar.data.you.ecu.faults === 0, 'spar: sides', spar.data);
  log(`spar vs drum -> ${spar.data.result} after ${spar.data.ticks} ticks; you: score ${spar.data.you.score}, ${spar.data.you.parts_sheared}/${spar.data.you.parts_total} parts sheared, ${spar.data.you.hits_started} hits started, alive ${spar.data.you.alive}${spar.data.you.death_cause ? ` (${spar.data.you.death_cause})` : ''}, ECU faults ${spar.data.you.ecu.faults}; them: score ${spar.data.them.score}, kills ${spar.data.them.kills} (${spar.ms} ms)`);
  const again = await mcp.call('spar', { blueprint_json: bpA, brain_hirsel: spinBrain, opponent: 'drum' });
  const same = (s) => JSON.stringify({ ...s, ms: 0 });
  ok(same(again.data) === same(spar.data), 'spar is not deterministic', [spar.data, again.data]);
  log('spar vs drum again -> identical result (deterministic)');

  const refused = await mcp.call('spar', { blueprint_json: heavy, brain_hirsel: spinBrain });
  ok(refused.error && refused.data?.check?.pass === false, 'spar ran a bot that does not pass check', refused.text);

  // ---------------------------------------------------------------- two browsers

  function browser(label, token) {
    const b = { welcome: null, designs: [], readies: [], snaps: [], owns: [], mine: wire.NOBODY };
    b.ws = openSocket(label, (data) => {
      const k = wire.kind(data);
      if (k === wire.WELCOME) {
        b.welcome = wire.welcome(data);
        b.ws.send(wire.token(token));
      } else if (k === wire.DESIGN) {
        b.designs.push(wire.design(data));
      } else if (k === wire.READY) {
        b.readies.push(wire.ready(data));
      } else if (k === wire.SNAPSHOT) {
        b.snaps.push({ at: performance.now(), s: wire.snapshot(data) });
      } else if (k === wire.OWN) {
        const own = wire.own(data);
        b.owns.push(own);
        b.mine = own.bot;
      }
    });
    return b;
  }
  async function until(what, cond, ms = 5000) {
    const t0 = performance.now();
    while (!cond()) {
      if (performance.now() - t0 > ms) fail(`timed out waiting for ${what}`);
      await sleep(20);
    }
  }
  const yawOf = (b) => Math.atan2(2 * (b.qw * b.qz + b.qx * b.qy), 1 - 2 * (b.qy * b.qy + b.qz * b.qz));
  const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));

  const A = browser('browser A', tokenA);
  const B = browser('browser B', tokenB);
  await until('both Welcomes', () => A.welcome && B.welcome);
  ok(A.welcome.premades === 6, 'Welcome: expected six premades', A.welcome.premades);
  const before = A.welcome.designs.length;
  log(`two browsers on /hirsel: Welcome with ${before} designs (${A.welcome.premades} premade), TOKEN sent`);
  await sleep(150);

  // ---------------------------------------------------------------- deploy

  const anon = session(null);
  await anon.open();
  const unsigned = await anon.call('deploy', { blueprint_json: bpA, brain_hirsel: spinBrain });
  ok(unsigned.error && unsigned.text.includes('token'), 'deploy without any token should be refused', unsigned.text);

  const dep = await mcp.call('deploy', { blueprint_json: bpA, brain_hirsel: spinBrain });
  ok(!dep.error && dep.data?.deployed === true && dep.data.live === true, 'deploy', dep.text);
  const id = dep.data.design_id;
  ok(id >= A.welcome.premades && dep.data.dir === `custom_${id}` && dep.data.name === nameA, 'deploy: design_id, dir and name', dep.data);
  log(`deploy -> design ${id} (${dep.data.dir}), pack ${dep.data.pack} slot ${dep.data.pack_slot} with ${dep.data.pack_bots} bot(s): pack build + start ${dep.data.pack_build_ms} ms (process ready in ${dep.data.pack_ready_ms} ms), whole call ${dep.ms} ms`);

  await until('DESIGN on both browsers and READY on A', () => A.designs.length > 0 && B.designs.length > 0 && A.readies.length > 0);
  const dA = A.designs[0];
  ok(dA.id === id && dA.name === nameA && dA.dir === `custom_${id}` && dA.hue === 137 && dA.chip === 1 && dA.cost === 45 && dA.parts.length === frame.length, '0x13 DESIGN does not describe the deployed bot', dA);
  ok(JSON.stringify(B.designs[0]) === JSON.stringify(dA), 'browser B got a different DESIGN', B.designs[0]);
  ok(A.readies[0].id === id && A.readies[0].name === nameA, '0x14 READY', A.readies[0]);
  await sleep(300);
  ok(B.readies.length === 0, 'READY reached a browser with another token', B.readies);
  log(`0x13 DESIGN on both browsers: id ${dA.id} "${dA.name}" dir ${dA.dir}, chip ${dA.chip}, hue ${dA.hue}, ${dA.cost} pt, ${dA.mass} kg, ${dA.steps} steps, ${dA.parts.length} parts; 0x14 READY only on the deployer's`);

  const hurried = await mcp.call('deploy', { blueprint_json: bpA, brain_hirsel: spinBrain });
  ok(hurried.error && hurried.text.includes('rate limit'), 'a second deploy inside 10 s should be rate-limited', hurried.text);
  log(`deploy again at once -> refused: ${hurried.text}`);

  for (const [ext, type, want] of [['hirsel', 'text/plain; charset=utf-8', spinBrain], ['json', 'application/json', bpA]]) {
    const res = await fetch(`/custom/${dA.dir}.${ext}`);
    const body = await res.text();
    log(`GET /custom/${dA.dir}.${ext} -> ${res.status} ${res.headers.get('content-type')} ${body.length} B`);
    ok(res.status === 200 && res.headers.get('content-type') === type && body === want, `GET /custom/${dA.dir}.${ext}`, body.slice(0, 200));
  }
  ok((await fetch(`/custom/custom_250.hirsel`)).status === 404, 'an undeployed custom design should be 404');

  // ---------------------------------------------------------------- the custom bot, live

  // What the snapshots after `mark` say about bot `slot`: how far it turned, and
  // the arena ticks at which its turn reversed. 30 brain ticks are 60 arena
  // ticks and a snapshot is every 3, so a brain ticking at 30 Hz on a Memory that
  // survives puts its reversals 60 apart; `steady` is two such beats in a row.
  function watch(mark, slot) {
    const track = A.snaps.slice(mark).map((x) => ({ at: x.at, tick: x.s.tick, b: x.s.bots.find((b) => b.slot === slot && b.design === id) }));
    const alive = track.every((t) => t.b);
    const flipTicks = [];
    let turned = 0;
    let sign = 0;
    let run = 0;
    for (let i = 1; alive && i < track.length; i++) {
      const d = wrap(yawOf(track[i].b) - yawOf(track[i - 1].b));
      turned += Math.abs(d);
      if (Math.abs(d) < 0.02) continue;
      const s = Math.sign(d);
      if (s === sign) { run += 1; continue; }
      if (sign !== 0 && run >= 4) flipTicks.push(track[i].tick);
      sign = s;
      run = 1;
    }
    const beats = flipTicks.slice(1).map((t, i) => t - flipTicks[i]);
    const on = (n) => n >= 54 && n <= 66;
    const steady = beats.some((n, i) => i > 0 && on(n) && on(beats[i - 1]));
    const span = track.length > 1 ? (track.at(-1).at - track[0].at) / 1000 : 0;
    return { track, alive, turned, beats, steady, span, hz: span > 0 ? (track.length - 1) / span : 0 };
  }

  // The live arena is a brawl: sixty premades and four hazards shove the bot,
  // EMP it and turn it over, and each of those bends the beat. So the bot gets
  // up to five lives; the law is that one of them shows the steady beat, which
  // no knock produces and no brain at another rate can. The second deploy lands
  // in the first life that drives, so an undisturbed one also spans the pack swap.
  let life = 0;
  let slotA = wire.NOBODY;
  let seen = null;
  let depB = null;
  let idB = 0;
  for (;;) {
    life += 1;
    ok(life <= 5, seen ? 'five lives in the arena and none showed the one-second beat: the brain is not ticking at 30 Hz on its own Memory' : 'the custom brain did not pass the pilot through', seen?.beats);
    A.mine = wire.NOBODY;
    A.ws.send(wire.spawn(id));
    await until('browser A to drop in as its custom bot', () => A.mine !== wire.NOBODY && A.snaps.at(-1)?.s.bots.some((b) => b.slot === A.mine && b.design === id));
    const me = () => A.snaps.at(-1).s.bots.find((b) => b.slot === A.mine);
    slotA = A.mine;
    const start = { x: me().x, y: me().y };
    A.ws.send(wire.select(slotA));
    log(`dropped in: bot ${slotA}, design ${me().design}, at ${start.x.toFixed(1)}, ${start.y.toFixed(1)}`);

    // Under the pilot: the brain passes the stick through.
    const stick = setInterval(() => A.ws.send(wire.input(1, 0, 0)), 50);
    try {
      await sleep(1500);
    } finally {
      clearInterval(stick);
    }
    const driven = me() ? Math.hypot(me().x - start.x, me().y - start.y) : 0;
    log(`pilot holds throttle for 1.5 s -> moved ${driven.toFixed(1)} m`);
    if (driven <= 3) {
      seen = null;
      log('  something stood in its way; dropping in again');
      A.ws.send(wire.despawn());
      await sleep(400);
      continue;
    }

    // On its own: the turn must reverse, on the one-second beat kept in Memory.
    A.ws.send(wire.auto(true));
    await sleep(300);
    const mark = A.snaps.length;
    const t0 = performance.now();

    if (depB === null) {
      // The hot swap under it.
      await sleep(1200);
      const mcpB = session({ query: tokenB });
      await mcpB.open();
      depB = await mcpB.call('deploy', { blueprint_json: bpB, brain_hirsel: faultBrain });
      ok(!depB.error && depB.data?.deployed === true, 'second deploy', depB.text);
      idB = depB.data.design_id;
      ok(idB !== id && depB.data.pack === dep.data.pack && depB.data.pack_bots === dep.data.pack_bots + 1,
        'the second deploy must grow the pack of the running bot (start a fresh server)', depB.data);
      log(`deploy (second token, ?token=) -> design ${idB}, replaced pack ${depB.data.pack} with ${depB.data.pack_bots} bots in ${depB.ms} ms`);
      await until('READY on browser B and the new DESIGN on browser A', () => B.readies.length > 0 && A.designs.at(-1).id === depB.data.design_id);
      ok(B.readies[0].id === idB && A.readies.length === 1 && A.designs.at(-1).id === idB, 'READY for the second deploy goes to browser B only', [A.readies, B.readies]);

      B.ws.send(wire.spawn(idB));
      await until('browser B to drop in', () => B.mine !== wire.NOBODY);
      B.ws.send(wire.select(B.mine));
      B.ws.send(wire.auto(true));
    }

    for (;;) {
      await sleep(250);
      seen = watch(mark, slotA);
      const waited = performance.now() - t0;
      if (!seen.alive || waited > 9000 || (seen.steady && waited > 6000)) break;
    }
    const ownA = A.owns.at(-1);
    log(`life ${life}, on its own brain for ${seen.span.toFixed(1)} s (${seen.track.length} snapshots, ${seen.hz.toFixed(1)} Hz): ${seen.alive ? `turned ${seen.turned.toFixed(1)} rad on the spot, reversals ${seen.beats.join(', ')} arena ticks apart (60 is a 30 Hz brain)` : 'killed by the arena'}; OWN: design ${ownA.ecu?.design}, ${ownA.ecu?.steps} steps, fault ${wire.FAULTS[ownA.ecu?.fault ?? 0]}, faults ${ownA.ecu?.faults}`);
    if (seen.alive) {
      ok(seen.hz > 18 && seen.hz < 22, `snapshot rate ${seen.hz}`);
      ok(ownA.bot === slotA && ownA.auto && ownA.ecu.design === id && ownA.ecu.faults === 0 && ownA.ecu.fault === 0, 'OWN for the custom bot', ownA);
    }
    if (seen.alive && seen.steady) break;
    log(`  the arena knocked it off its beat${seen.alive ? '' : ' and killed it'}; dropping in again`);
    A.ws.send(wire.despawn());
    await sleep(400);
  }
  ok(seen.turned > 3, 'the custom bot is not turning: its compiled brain is not driving it');

  // ---------------------------------------------------------------- fight_report

  const fr = await mcp.call('fight_report', {});
  ok(!fr.error && fr.data?.deployed === true, 'fight_report', fr.text);
  log(`fight_report (bearer) -> ${JSON.stringify(fr.data)}`);
  ok(fr.data.design_id === id && fr.data.name === nameA && fr.data.status === 'live' && fr.data.slot === slotA && fr.data.ecu_faults === 0 && fr.data.last_fault === 'ok' && fr.data.deaths === life - 1 && (fr.data.death_cause !== null) === (life > 1), 'fight_report for the live bot', fr.data);

  const frB = await anon.call('fight_report', { token: tokenB });
  ok(!frB.error && frB.data?.deployed === true, 'fight_report by token argument', frB.text);
  log(`fight_report (token argument) -> ${JSON.stringify(frB.data)}`);
  ok(frB.data.design_id === idB && frB.data.ecu_faults >= 1 && frB.data.last_fault === 'Division' && frB.data.last_fault_code === 3 && frB.data.last_fault_site > 0, 'fight_report should name the divide-by-zero fault and its site', frB.data);
  // The arena may have killed this bot by now; its last OWN with the fault still names the site.
  const ownB = B.owns.findLast((o) => o.ecu && o.ecu.fault === 3);
  ok(ownB && ownB.ecu.site === frB.data.last_fault_site, 'OWN and fight_report disagree on the fault site', [ownB?.ecu, frB.data]);

  // Withdrawn bots are remembered.
  A.ws.send(wire.despawn());
  await sleep(300);
  const gone = await mcp.call('fight_report', {});
  ok(gone.data.status === 'withdrawn' && gone.data.death_cause === 'withdrawn' && gone.data.deaths === life && gone.data.live_bots === 0, 'fight_report after despawn', gone.data);
  log(`fight_report after despawn -> status ${gone.data.status}, deaths ${gone.data.deaths}, death_cause ${gone.data.death_cause}`);

  const stranger = await anon.call('fight_report', { token: `nobody-${tag}` });
  ok(!stranger.error && stranger.data.deployed === false, 'fight_report for an unknown token', stranger.text);

  const closed = await mcp.close();
  ok(closed === 200 || closed === 204, `DELETE /mcp -> ${closed}`);
  const after = await mcp.post({ jsonrpc: '2.0', id: 99, method: 'tools/list', params: {} });
  ok(after.res.status === 404, `a deleted session should be gone, got ${after.res.status}`);
  log(`DELETE /mcp -> ${closed}; the session then answers ${after.res.status}`);
  closeSocket(A.ws);
  closeSocket(B.ws);
}

async function checkAssets(log) {
  const paths = [
    '/', '/app.js', '/wire.js', '/style.css', '/vendor/three.module.min.js',
    '/vendor/three.core.min.js', '/abi.hirsel', '/src/wedge.hirsel',
    '/src/plow.hirsel', '/src/axe.hirsel', '/blueprint/axe.json', '/blueprint/drum.json',
    ...Object.values(MUSIC),
  ];
  for (const path of paths) {
    const res = await fetch(path);
    const body = await res.arrayBuffer();
    log(`GET ${path} -> ${res.status} ${res.headers.get('content-type')} ${body.byteLength} B`);
    ok(res.status === 200 && body.byteLength > 0, `GET ${path}`);
  }
  const missing = await fetch('/nope');
  ok(missing.status === 404, `GET /nope should be 404, got ${missing.status}`);
  log('GET /nope -> 404');
}

// ---------------------------------------------------------------- music

// The two loops app.js plays. Anything else that looks like an audio file in
// app.js is a leftover.
const MUSIC = { arena: '/music/arena.ogg', workshop: '/music/workshop.ogg' };

async function checkMusic(log) {
  const app = await (await fetch('/app.js')).text();
  const named = [...new Set(app.match(/['"`][^'"`\s]*\.(?:ogg|oga|opus|mp3|wav|m4a|aac|flac)['"`]/g) ?? [])]
    .map((s) => s.slice(1, -1)).sort();
  ok(JSON.stringify(named) === JSON.stringify(Object.values(MUSIC).sort()),
    'app.js must name exactly the two music loops', named);
  log(`app.js audio paths: ${named.join(', ')}`);

  const ctx = new OfflineAudioContext(2, 48000, 48000);
  for (const [name, path] of Object.entries(MUSIC)) {
    const res = await fetch(path);
    ok(res.status === 200, `GET ${path} -> ${res.status}`);
    const buffer = await ctx.decodeAudioData(await res.arrayBuffer());
    ok(buffer.duration > 60 && buffer.numberOfChannels === 2, `${path} decoded to ${buffer.duration} s`);

    const audio = new Audio(path);
    audio.loop = true;
    audio.volume = 0.01;
    await new Promise((resolve, reject) => {
      audio.oncanplaythrough = resolve;
      audio.onerror = () => reject(new Error(`${path}: media error ${audio.error?.code}`));
      setTimeout(() => reject(new Error(`${path}: readyState ${audio.readyState} after 10 s`)), 10000);
    });
    await audio.play();
    const t0 = audio.currentTime;
    await sleep(1500);
    const t1 = audio.currentTime;
    audio.pause();
    log(`${name}: ${path} decoded ${buffer.duration.toFixed(2)} s, ${buffer.sampleRate} Hz; readyState ${audio.readyState}, currentTime ${t0.toFixed(2)} -> ${t1.toFixed(2)}`);
    ok(audio.readyState >= HTMLMediaElement.HAVE_ENOUGH_DATA, `${path}: readyState ${audio.readyState}`);
    ok(t1 - t0 > 1, `${path}: playback did not advance (${t0} -> ${t1})`);
  }
}

async function checkArena({ log, openSocket, closeSocket }) {
  const seen = { welcome: null, snaps: [], own: null, bytes: 0, first: 0, last: 0 };
  let mine = wire.NOBODY;
  let start = null;
  const ws = openSocket('premade pilot', (data) => {
    const kind = wire.kind(data);
    seen.bytes += data.byteLength;
    if (kind === wire.WELCOME) {
      seen.welcome = wire.welcome(data);
      const premades = seen.welcome.designs.slice(0, seen.welcome.premades).map((design) => design.dir);
      ok(premades.join(',') === 'wedge,flipper,drum,bar,axe,plow', 'unexpected premade roster', premades);
      ws.send(wire.spawn(1));
    } else if (kind === wire.SNAPSHOT) {
      const now = performance.now();
      if (seen.snaps.length === 0) seen.first = now;
      seen.last = now;
      seen.snaps.push(wire.snapshot(data));
    } else if (kind === wire.OWN) {
      seen.own = wire.own(data);
      if (seen.own.bot !== wire.NOBODY && mine === wire.NOBODY) {
        mine = seen.own.bot;
        const me = seen.snaps.at(-1)?.bots.find((bot) => bot.slot === mine);
        ok(me, 'the spawned bot is missing from the snapshot', mine);
        start = { x: me.x, y: me.y };
      }
    }
  });

  const t0 = performance.now();
  const drive = setInterval(() => {
    if (mine === wire.NOBODY || ws.readyState !== WebSocket.OPEN) return;
    const elapsed = performance.now() - t0;
    ws.send(wire.input(1, 0.2, elapsed > 1500 && elapsed < 1700 ? 1 : 0));
  }, 50);
  const handOff = setTimeout(() => {
    if (ws.readyState !== WebSocket.OPEN) return;
    ws.send(wire.auto(true));
    ws.send(wire.select(mine));
  }, 2600);

  try {
    await sleep(4200);
    const n = seen.snaps.length;
    ok(seen.welcome && n >= 20, `only ${n} snapshots`);
    const span = (seen.last - seen.first) / 1000;
    const hz = (n - 1) / span;
    const snap = seen.snaps.at(-1);
    const own = seen.own;
    const me = snap.bots.find((bot) => bot.slot === mine);
    const moved = me && start ? Math.hypot(me.x - start.x, me.y - start.y) : 0;
    log(`${n} snapshots in ${span.toFixed(2)} s = ${hz.toFixed(2)} Hz, ${(seen.bytes / n / 1024).toFixed(1)} KiB per snapshot+own, ticks ${seen.snaps[0].tick}..${snap.tick}`);
    log(`server reports ${snap.hz} Hz, pilot moved ${moved.toFixed(1)} m, selected bot ${own?.selected}, autopilot ${own?.auto}`);
    ok(hz >= 18 && hz <= 22, `snapshot rate ${hz}`);
    ok(mine !== wire.NOBODY, 'never dropped in');
    ok(moved >= 3, 'pilot input did not move the bot');
    ok(own?.auto, 'auto toggle not applied');
    ok(own?.ecu && own.selected === mine, 'selected-bot telemetry missing');
    ok(Math.abs(snap.hz - 60) <= 2, `server reports ${snap.hz} Hz`);
  } finally {
    clearTimeout(handOff);
    clearInterval(drive);
    closeSocket(ws);
  }
}

export async function runProbe(only) {
  const messages = [];
  const log = (message) => messages.push(message);
  const sockets = new Map();
  let rejectSocket;
  const socketFailure = new Promise((_, reject) => { rejectSocket = reject; });

  function closeSocket(ws) {
    clearInterval(sockets.get(ws));
    sockets.delete(ws);
    ws.onopen = ws.onmessage = ws.onerror = ws.onclose = null;
    ws.close();
  }

  function openSocket(label, onMessage) {
    const url = new URL('/hirsel', location.origin);
    url.protocol = 'ws:';
    const ws = new WebSocket(url, [wire.SUBPROTOCOL]);
    ws.binaryType = 'arraybuffer';
    const ping = setInterval(() => {
      if (ws.readyState === WebSocket.OPEN) ws.send(wire.ping());
    }, 5000);
    sockets.set(ws, ping);

    function handle(callback) {
      return (event) => {
        try {
          callback(event);
        } catch (error) {
          rejectSocket(error);
        }
      };
    }

    ws.onopen = handle(() => {
      ok(ws.protocol === wire.SUBPROTOCOL, `${label}: subprotocol not negotiated`);
      log(`${label}: opened with ${ws.protocol}`);
      ws.send(wire.hello());
    });
    ws.onmessage = handle((event) => onMessage(event.data));
    ws.onerror = () => rejectSocket(new Error(`${label}: WebSocket error`));
    ws.onclose = (event) => rejectSocket(new Error(`${label}: WebSocket closed (${event.code})`));
    return ws;
  }

  async function checks() {
    if (only === 'music') { await checkMusic(log); return; }
    await checkAssets(log);
    await checkMusic(log);
    await checkWorkshop({ log, openSocket, closeSocket });
    await checkArena({ log, openSocket, closeSocket });
  }

  try {
    await Promise.race([checks(), socketFailure]);
    return { passed: true, messages };
  } catch (error) {
    return { passed: false, messages, error: String(error) };
  } finally {
    for (const ws of sockets.keys()) closeSocket(ws);
  }
}
