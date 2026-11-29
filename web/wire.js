// The client half of the Brownout binary protocol (see src/wire.hirsel).
// No DOM: the browser client and tools/browser_probe.js both import this file.

export const HELLO = 1, INPUT = 2, SPAWN = 3, AUTO = 4, SELECT = 5, PING = 6, DESPAWN = 7, TOKEN = 8, FLOOR = 9;
export const WELCOME = 0x10, SNAPSHOT = 0x11, OWN = 0x12, DESIGN = 0x13, READY = 0x14, ARENA_INFO = 0x15, ARENA_ERR = 0x16;
export const ERR = { NOT_FOUND: 1, NEED_PASS: 2, BAD_PASS: 3, FULL: 4 };
export const NOBODY = 0xffff;
export const SUBPROTOCOL = 'hirsel.4';

export const EV = { HIT: 1, SHEAR: 2, FAULT: 3, KILL: 4, FIRE: 5, EMP: 6, HAZARD: 7, SPAWN: 8, PICKUP: 9, UNTANGLE: 10 };
export const WHY = ['destroyed', 'ring-out', 'turtled', 'glitch', 'withdrawn'];
export const FAULTS = ['ok', 'OutOfTime', 'Capacity', 'Division', 'Overflow', 'Bounds', 'Unwrap', 'Fail', 'Cancelled', 'Stack'];
export const KIND = { CORE: 0, LIGHT: 1, WEDGE: 2, HEAVY: 3, WHEEL: 4, RAM: 5, FLIPPER: 6, EMP: 7, DRUM: 8, BAR: 9, RADAR: 10, AXE: 11, SCRAP: 255 };
export const KIND_NAMES = ['Core', 'LightFrame', 'Wedge', 'HeavySteel', 'GripWheel', 'Ram', 'Flipper', 'EmpPulse', 'VerticalDrum', 'HorizontalBar', 'Radar', 'Axe'];
export const FLAG = { HUMAN: 1, AUTO: 2, STALLED: 4, BROWNED: 8, ON_PAD: 16, EMP: 32, ZAP: 64, TURTLE: 128 };

export function hello(code = '', passcode = '') {
  const c = String(code ?? '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 16);
  const p = String(passcode ?? '').slice(0, 64);
  if (!c) return new Uint8Array([HELLO, 66, 82, 1]);
  const enc = new TextEncoder();
  const cb = enc.encode(c), pb = enc.encode(p);
  const out = new Uint8Array(6 + cb.length + pb.length);
  out[0] = HELLO; out[1] = 66; out[2] = 82; out[3] = 1;
  out[4] = cb.length; out.set(cb, 5);
  out[5 + cb.length] = pb.length; out.set(pb, 6 + cb.length);
  return out;
}
const clamp8 = (x) => Math.max(-127, Math.min(127, Math.round(x * 127))) & 0xff;
export const input = (throttle, steer, buttons) => new Uint8Array([INPUT, clamp8(throttle), clamp8(steer), buttons & 0xff]);
export const spawn = (design) => new Uint8Array([SPAWN, design]);
export const auto = (on) => new Uint8Array([AUTO, on ? 1 : 0]);
export const select = (slot) => new Uint8Array([SELECT, slot & 0xff, (slot >> 8) & 0xff]);
export const ping = () => new Uint8Array([PING]);
export const despawn = () => new Uint8Array([DESPAWN]);
export const floor = (count) => new Uint8Array([FLOOR, Math.max(0, Math.min(255, Math.round(Number(count) || 0)))]);

// A player token is 8..64 ASCII letters, digits, dashes and underscores. Any
// other character is dropped and the rest cut to 64; null if under 8 remain.
export function cleanToken(str) {
  const t = String(str ?? '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64);
  return t.length >= 8 ? t : null;
}
export function token(str) {
  const t = cleanToken(str);
  if (t === null) throw new RangeError('token: needs 8 to 64 characters of A-Z a-z 0-9 - _');
  const out = new Uint8Array(2 + t.length);
  out[0] = TOKEN; out[1] = t.length;
  for (let i = 0; i < t.length; i++) out[2 + i] = t.charCodeAt(i);
  return out;
}

class Reader {
  constructor(buf) {
    this.v = buf instanceof DataView ? buf : new DataView(buf.buffer ?? buf, buf.byteOffset ?? 0, buf.byteLength);
    this.at = 0;
  }
  u8() { return this.v.getUint8(this.at++); }
  u16() { const x = this.v.getUint16(this.at, true); this.at += 2; return x; }
  i16() { const x = this.v.getInt16(this.at, true); this.at += 2; return x; }
  u32() { const x = this.v.getUint32(this.at, true); this.at += 4; return x; }
  text() {
    const n = this.u8();
    const bytes = new Uint8Array(this.v.buffer, this.v.byteOffset + this.at, n);
    this.at += n;
    return new TextDecoder().decode(bytes);
  }
  get done() { return this.at === this.v.byteLength; }
}

export function kind(buf) { return new Uint8Array(buf.buffer ?? buf, buf.byteOffset ?? 0, 1)[0]; }

// One design, as it sits in a Welcome and after the [DESIGN, id] prefix.
function readDesign(r, id) {
  const d = { id, name: r.text(), dir: r.text(), chip: r.u8(), hue: r.u8(), cost: r.u8(), mass: r.u16() / 10, steps: r.u16(), parts: [] };
  const np = r.u8();
  for (let k = 0; k < np; k++) d.parts.push({ kind: r.u8(), gx: r.u8(), gy: r.u8(), gz: r.u8(), face: r.u8() });
  return d;
}

export function welcome(buf) {
  const r = new Reader(buf);
  r.u8();
  const w = { client: r.u32(), arenaR: r.u16() / 100, padR: r.u16() / 100, padH: r.u16() / 100, rampEnd: r.u16() / 100, rampHalf: r.u16() / 100, moatShrink: r.u16() / 100, hazards: [], designs: [] };
  const nh = r.u8();
  for (let i = 0; i < nh; i++) w.hazards.push({ kind: r.u8(), x: r.i16() / 100, y: r.i16() / 100, r: r.u16() / 100 });
  w.premades = r.u8();
  const nd = r.u8();
  for (let i = 0; i < nd; i++) w.designs.push(readDesign(r, i));
  if (!r.done) throw new Error('welcome: trailing bytes');
  return w;
}

// A custom design deployed or updated after the Welcome: it replaces
// designs[id], or appends when id is designs.length.
export function design(buf) {
  const r = new Reader(buf);
  r.u8();
  const d = readDesign(r, r.u8());
  if (!r.done) throw new Error('design: trailing bytes');
  return d;
}

// This player's MCP deploy succeeded: design `id` is theirs to spawn.
export function ready(buf) {
  const r = new Reader(buf);
  r.u8();
  const o = { id: r.u8(), name: r.text() };
  if (!r.done) throw new Error('ready: trailing bytes');
  return o;
}

// The arena's identity, flags, AI bot target and cap.
export function arenaInfo(buf) {
  const r = new Reader(buf);
  r.u8();
  const floor = r.u8(), max = r.u8(), flags = r.u8();
  const code = r.text(), name = r.text();
  if (!r.done) throw new Error('arenaInfo: trailing bytes');
  return {
    floor, max,
    isPrivate: (flags & 1) !== 0,
    locked: (flags & 2) !== 0,
    canSetFloor: (flags & 4) !== 0,
    hazards: (flags & 8) !== 0,
    code, name,
  };
}

// Rejected join to a private arena.
export function arenaErr(buf) {
  const r = new Reader(buf);
  r.u8();
  const o = { reason: r.u8(), message: r.text() };
  if (!r.done) throw new Error('arenaErr: trailing bytes');
  return o;
}

export function snapshot(buf) {
  const r = new Reader(buf);
  r.u8();
  const s = {
    tick: r.u32(), moatR: r.u16() / 100, phases: [r.u8(), r.u8(), r.u8(), r.u8()],
    live: r.u16(), parts: r.u16(), hz: r.u16() / 10, p50: r.u32(), p99: r.u32(), max: r.u32(),
    faults: r.u32(), kills: r.u32(), hottest: r.u16(), bots: [], debris: [], events: [],
  };
  const nb = r.u16();
  for (let i = 0; i < nb; i++) {
    s.bots.push({
      slot: r.u8(), design: r.u8(), serial: r.u16(), flags: r.u8(),
      x: r.i16() / 100, y: r.i16() / 100, z: r.i16() / 100,
      qw: r.i16() / 30000, qx: r.i16() / 30000, qy: r.i16() / 30000, qz: r.i16() / 30000,
      mask: r.u32(), spin: r.u8() / 255, act: r.u8(), hp: r.u8() / 255, fault: r.u8(), score: r.u16(), kills: r.u8(),
    });
  }
  const nd = r.u16();
  for (let i = 0; i < nd; i++) s.debris.push({ kind: r.u8(), hue: r.u8(), x: r.i16() / 100, y: r.i16() / 100, z: r.i16() / 100, turn: r.u8() / 255 * Math.PI * 2 });
  const ne = r.u16();
  for (let i = 0; i < ne; i++) s.events.push({ kind: r.u8(), v: r.u8(), a: r.u16(), b: r.u16(), x: r.i16() / 100, y: r.i16() / 100, z: r.i16() / 100, extra: r.u32() });
  if (!r.done) throw new Error('snapshot: trailing bytes');
  return s;
}

export function own(buf) {
  const r = new Reader(buf);
  r.u8();
  const o = { bot: r.u16(), auto: r.u8() === 1, selected: r.u16(), ecu: null };
  if (r.u8() === 1) {
    const e = { design: r.u8(), chip: r.u8(), steps: r.u16(), fault: r.u8(), site: r.u32(), faults: r.u32(), faultAge: r.u16(), score: r.u32(), kills: r.u16(), stall: r.u8(), speed: r.i16() / 100, parts: [] };
    const n = r.u8();
    for (let i = 0; i < n; i++) e.parts.push(r.u8() / 255);
    o.ecu = e;
  }
  if (!r.done) throw new Error('own: trailing bytes');
  return o;
}
