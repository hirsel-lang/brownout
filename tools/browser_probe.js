// The WebDriver runner imports this module on the local Brownout lobby origin.
const sdk = (path) => import(new URL(path, location.origin).href);
const { signals } = await sdk('/sdk/client/signals.js');
const { RoomMember } = await sdk('/sdk/client/room.js');
const { openArena, openLobby, watchSnapshots } = await sdk('/app.js');

function fail(message, detail) {
  throw new Error(detail === undefined ? message : `${message}\n${typeof detail === 'string' ? detail : JSON.stringify(detail, (_, v) => (typeof v === 'bigint' ? `${v}n` : v), 2)}`);
}

function ok(condition, message, detail) {
  if (!condition) fail(message, detail);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function checkAssets(log) {
  const paths = [
    '/', '/app.js', '/style.css', '/vendor/three.module.min.js',
    '/vendor/three.core.min.js', '/abi.hirsel', '/src/wedge.hirsel',
    '/src/plow.hirsel', '/src/axe.hirsel', '/blueprint/axe.json', '/blueprint/drum.json',
    ...Object.values(MUSIC),
  ];
  for (const name of ['lobby', 'arena', 'client']) {
    const base = '/sdk/' + name + '/';
    const manifest = await fetch(base + 'modules.json');
    ok(manifest.ok, 'GET ' + base + 'modules.json');
    paths.push(...(await manifest.json()).map((file) => base + file));
  }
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

// ---------------------------------------------------------------- arenas

// One player identity for the whole probe, as the page keeps one in localStorage.
const token = Uint8Array.from(localStorage.getItem('brownout_token').match(/../g), (h) => parseInt(h, 16));
const credential = async () => token;

function settled(outcome, what) {
  ok(outcome.tag === 'Returned', `${what}: ${outcome.tag}`, outcome);
  ok(outcome.value.tag === 'Ok', `${what}: refused`, outcome.value);
  return outcome.value.value;
}

async function checkRoomGap(log) {
  const images = [];
  let member;
  watchSnapshots((_args, handlers) => {
    member = new RoomMember({}, handlers, {}, { handle: 0, active: true });
    return member;
  }, (image) => images.push(image));

  const part = (gap, ...pages) => member.apply({
    kind: { tag: 'Delta', value: false }, incarnation: [1n, 0n],
    joined: [], left: [], snapshot: true, revision: 1n, gap, lost: 0,
  }, [[], pages.map((page) => [1, page, false])]);
  const head = { tag: 'Some', value: {} };
  const tail = { tag: 'None' };
  part(0, { tick: 1n, head, offset: 0, bots: [1], end: false });
  part(1, { tick: 1n, head: tail, offset: 1, bots: [2], end: true },
    { tick: 2n, head, offset: 0, bots: [3], end: false });
  part(0, { tick: 2n, head: tail, offset: 1, bots: [4], end: true });
  await Promise.resolve();
  ok(images.length === 1 && images[0].tick === 2n && images[0].bots.join(',') === '3,4',
    'Room gap must discard the interrupted image and accept the next head in the same Part', images);
  log('Room gap: discarded the interrupted image and assembled the next complete image');
}

// Admit through the lobby, open the arena's session, read its layout and
// watch its Room. Returns what was seen after `drive` finishes.
async function watchArena({ log, lobby, sessions, label, join, drive }) {
  const seat = settled(await lobby.call.arenas.lookup(join), `${label}: lookup`);
  const arena = await openArena(seat.arena.port, credential);
  sessions.push(arena);
  log(`${label}: lobby admitted arena ${seat.arena.id} "${seat.arena.name}" on port ${seat.arena.port}, owner ${seat.owner}`);
  const layout = await new Promise((resolve, reject) => {
    const handle = arena.subscribeDecoded.session.layout(undefined);
    signals(arena, reject).track(handle, (sub) => {
      const v = sub.value();
      if (v.tag === 'Ready') resolve(v.value);
    });
    setTimeout(() => reject(new Error(`${label}: no layout after 10 s`)), 10000);
  });
  const premades = layout.designs.slice(0, Number(layout.premades)).map((d) => d.dir);
  ok(premades.join(',') === 'wedge,flipper,drum,bar,axe,plow', `${label}: unexpected premade roster`, premades);
  ok((layout.hazards.length > 0) === seat.arena.hazards, `${label}: hazard pits disagree with the lobby`, layout.hazards);
  const snaps = [];
  watchSnapshots(arena.room.session.admission, (m) => snaps.push({ at: performance.now(), m }));
  const result = await drive({ arena, snaps, seat });
  return { seat, layout, snaps, ...result };
}

async function checkPublic({ log, lobby, sessions }) {
  const seen = await watchArena({
    log, lobby, sessions, label: 'public', join: { code: '', passcode: '' },
    drive: async ({ arena, snaps, seat }) => {
      const input = async (action) => settled(await arena.call.main.input({ arena_id: seat.arena.id, action }), `input ${action.tag}`);
      const pilot = settled(await arena.call.session.spawn({
        arena_id: seat.arena.id, premade: { tag: 'Some', value: 1 },
      }), 'public: spawn premade');
      const driveUntil = performance.now() + 3000;
      while (performance.now() < driveUntil) {
        await input({ tag: 'Steer', values: [127, 25, false, false] });
        await sleep(100);
      }
      const start = snaps.filter((s) => s.at < driveUntil)
        .map((s) => s.m.bots.find((b) => b.pilot === pilot)).find(Boolean);
      await input({ tag: 'Auto', value: true });
      await sleep(1200);
      return { pilot, start };
    },
  });
  const { snaps, pilot, start } = seen;
  const n = snaps.length;
  ok(n >= 20, `public: only ${n} snapshots`);
  const span = (snaps.at(-1).at - snaps[0].at) / 1000;
  const hz = (n - 1) / span;
  const last = snaps.at(-1).m;
  const mine = last.bots.find((b) => b.pilot === pilot);
  ok(start && mine, `public: no pose carries pilot ${pilot}`, last.bots.map((b) => b.pilot));
  const moved = Math.hypot(mine.x - start.x, mine.y - start.y) / 100;
  log(`public: ${n} snapshots in ${span.toFixed(2)} s = ${hz.toFixed(2)} Hz, ticks ${snaps[0].m.tick}..${last.tick}, ${last.bots.length} bots, ${last.debris.length} fragments`);
  log(`public: pilot ${pilot} drives slot ${mine.slot}, moved ${moved.toFixed(1)} m`);
  ok(hz >= 15 && hz <= 25, `public: snapshot rate ${hz}`);
  ok(moved >= 3, 'public: steering did not move the bot');

  const page = await waitFor(() => window.brownout?.live.buf.length && window.brownout,
    'game page did not receive live snapshots');
  const lat = () => document.querySelector('#p-lat').textContent.split(' / ').map(Number);
  const hud = await waitFor(() => {
    const counts = lat();
    const faults = document.querySelector('#p-faults').textContent;
    return counts.length === 3 && counts[0] > 0 && counts[0] <= counts[1] &&
      counts[1] <= counts[2] && /^\d[\d,]*$/.test(faults) && { counts, faults };
  }, 'HUD did not show measured latency and an ECU fault count');
  log(`HUD: p50/p99/max ${hud.counts.join('/')} µs, ${hud.faults} faults`);

  window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyR' }));
  const custom = await waitFor(() => {
    const slot = page.me.slot;
    if (slot === 0xffff) return null;
    const snapshot = page.live.buf.at(-1);
    const bot = snapshot?.bots.find((b) => b.slot === slot);
    return bot && page.W.designs[bot.design]?.name === 'Browser Probe' && bot;
  }, 'published custom design did not spawn through the game page');
  await waitFor(() => page.live.buf.some((s) => s.events.some((e) => e.kind === 8 &&
    e.a === custom.slot)), 'the game page received no custom spawn event');
  document.querySelector('#drawer-toggle').click();
  await waitFor(() => document.querySelector('#ins-title').textContent === 'Browser Probe' &&
    /^\d[\d,]* \/ \d[\d,]* steps$/.test(document.querySelector('#ins-steps').textContent),
  'inspector did not show the custom bot ECU');
  log(`public: custom chassis "${page.W.designs[custom.design].name}" at slot ${custom.slot}, with spawn event and live ECU inspector`);
}

async function checkPrivate({ log, lobby, sessions, code, passcode }) {
  const wrong = await lobby.call.arenas.lookup({ code, passcode: `${passcode}x` });
  ok(wrong.tag === 'Returned' && wrong.value.tag === 'Error' && wrong.value.value.tag === 'Denied', 'private: a wrong passcode must be Denied', wrong);
  log(`private: wrong passcode -> ${wrong.value.value.tag}`);
  const seen = await watchArena({
    log, lobby, sessions, label: 'private', join: { code, passcode },
    drive: async ({ arena, snaps, seat }) => {
      ok(seat.arena.id !== 1n, 'private: the lobby admitted the public arena', seat);
      const refused = await arena.call.main.input({ arena_id: 1n, action: { tag: 'Withdraw' } });
      ok(refused.tag === 'Returned' && refused.value.tag === 'Error' && refused.value.value.tag === 'WrongArena', 'private: input for another arena must be refused', refused);
      await sleep(2500);
      return {};
    },
  });
  const n = seen.snaps.length;
  ok(n >= 20, `private: only ${n} snapshots`);
  const last = seen.snaps.at(-1).m;
  log(`private: ${n} snapshots, ticks ${seen.snaps[0].m.tick}..${last.tick}, ${last.bots.length} bots (floor ${seen.seat.arena.floor})`);
}

async function waitFor(check, message) {
  const deadline = performance.now() + 10000;
  do {
    const value = check();
    if (value) return value;
    await sleep(50);
  } while (performance.now() < deadline);
  fail(message);
}

export async function runProbe(privateArena) {
  const messages = [];
  const log = (message) => messages.push(message);
  const sessions = [];
  try {
    await checkAssets(log);
    await checkMusic(log);
    await checkRoomGap(log);
    const lobby = await openLobby(credential);
    sessions.push(lobby);
    await checkPublic({ log, lobby, sessions });
    if (privateArena) await checkPrivate({ log, lobby, sessions, ...privateArena });
    return { passed: true, messages };
  } catch (error) {
    return { passed: false, messages, error: String(error) };
  } finally {
    await Promise.all(sessions.map((session) => session.close()));
  }
}
