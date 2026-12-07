// Rust+ client: the WebSocket protocol of Facepunch's official Rust+ companion app (protobuf messages).
// It talks to the game server's app port (or Facepunch's proxy), never to the game client, so anti-cheat
// is not involved. Only what the clan dashboard needs: server info, team, team chat, smart devices
// (switch, alarm, storage monitor). Needs Node 22+ (global WebSocket). No npm dependencies.
'use strict';
const { EventEmitter } = require('node:events');

// ---------- protobuf, just enough for Rust+ ----------
function varint(n) {
  let v = BigInt.asUintN(64, BigInt(n)); // negative int32 -> 10-byte two's complement, as protobuf wants
  const out = [];
  do { let b = Number(v & 0x7fn); v >>= 7n; if (v) b |= 0x80; out.push(b); } while (v);
  return Buffer.from(out);
}
const key = (field, wire) => varint((field << 3) | wire);
const pb = {
  uint: (f, v) => Buffer.concat([key(f, 0), varint(v)]), // uint32, uint64, int32
  bool: (f, v) => Buffer.concat([key(f, 0), varint(v ? 1 : 0)]),
  bytes: (f, buf) => Buffer.concat([key(f, 2), varint(buf.length), buf]),
  str: (f, s) => pb.bytes(f, Buffer.from(String(s), 'utf8')),
  float: (f, v) => { const b = Buffer.alloc(4); b.writeFloatLE(v); return Buffer.concat([key(f, 5), b]); },
  msg: (f, ...parts) => pb.bytes(f, Buffer.concat(parts)),
};

// -> { field: [value, ...] } with BigInt for varints and Buffer for everything else
function decode(buf) {
  const out = {};
  let i = 0;
  const vint = () => {
    let r = 0n, s = 0n, b;
    do { if (i >= buf.length) throw new Error('protobuf: truncated'); b = buf[i++]; r |= BigInt(b & 0x7f) << s; s += 7n; } while (b & 0x80);
    return r;
  };
  while (i < buf.length) {
    const k = Number(vint()), f = k >> 3, w = k & 7;
    let v;
    if (w === 0) v = vint();
    else if (w === 1) { v = buf.subarray(i, i + 8); i += 8; }
    else if (w === 2) { const n = Number(vint()); v = buf.subarray(i, i + n); i += n; }
    else if (w === 5) { v = buf.subarray(i, i + 4); i += 4; }
    else throw new Error(`protobuf: wire type ${w}`);
    if (i > buf.length) throw new Error('protobuf: truncated');
    (out[f] ||= []).push(v);
  }
  return out;
}
const get = (m, f) => m?.[f]?.[0];
const uint = (m, f) => { const v = get(m, f); return typeof v === 'bigint' ? Number(v) : 0; };
const int32 = (m, f) => { const v = get(m, f); return typeof v === 'bigint' ? Number(BigInt.asIntN(32, v)) : 0; };
const u64 = (m, f) => { const v = get(m, f); return typeof v === 'bigint' ? BigInt.asUintN(64, v).toString() : null; };
const bool = (m, f) => get(m, f) === 1n;
const str = (m, f) => { const v = get(m, f); return Buffer.isBuffer(v) ? v.toString('utf8') : ''; };
const f32 = (m, f) => { const v = get(m, f); return Buffer.isBuffer(v) && v.length === 4 ? v.readFloatLE(0) : 0; };
const sub = (m, f) => { const v = get(m, f); return Buffer.isBuffer(v) ? decode(v) : null; };
const subs = (m, f) => (m?.[f] || []).filter(Buffer.isBuffer).map(decode);

// ---------- Rust+ messages (field numbers from rustplus.proto) ----------
const readPayload = p => p && {
  value: bool(p, 1),
  items: subs(p, 2).map(it => ({ itemId: int32(it, 1), quantity: int32(it, 2), blueprint: bool(it, 3) })),
  capacity: int32(p, 3), hasProtection: bool(p, 4), protectionExpiry: uint(p, 5),
  has: { value: !!p[1], items: !!p[2] || !!p[3], protection: !!p[4] || !!p[5] }, // which parts an update carries
};
const readMember = m => ({ steamId: u64(m, 1), name: str(m, 2), x: f32(m, 3), y: f32(m, 4), isOnline: bool(m, 5), spawnTime: uint(m, 6), isAlive: bool(m, 7), deathTime: uint(m, 8) });
const readTeam = t => t && { leader: u64(t, 1), members: subs(t, 2).map(readMember) };
const readChat = c => c && { steamId: u64(c, 1), name: str(c, 2), message: str(c, 3), color: str(c, 4), time: uint(c, 5) };
const readInfo = i => i && { name: str(i, 1), url: str(i, 3), map: str(i, 4), mapSize: uint(i, 5), wipeTime: uint(i, 6), players: uint(i, 7), maxPlayers: uint(i, 8), queuedPlayers: uint(i, 9) };

// AppMessage -> { response } or { broadcast }
function readMessage(buf) {
  const m = decode(buf);
  const r = sub(m, 1), b = sub(m, 2);
  if (r) {
    const e = sub(r, 11);
    return { response: {
      seq: uint(r, 1), success: !!r[4], error: r[5] ? str(sub(r, 5), 1) || 'error' : null,
      info: readInfo(sub(r, 6)), teamInfo: readTeam(sub(r, 9)),
      teamChat: r[10] ? subs(sub(r, 10), 1).map(readChat) : null,
      entityInfo: e && { type: uint(e, 1), payload: readPayload(sub(e, 3)) },
    } };
  }
  if (b) {
    const tc = sub(b, 4), tm = sub(b, 5), ec = sub(b, 6);
    return { broadcast: {
      teamChanged: tc && { playerId: u64(tc, 1), teamInfo: readTeam(sub(tc, 2)) },
      teamMessage: tm && readChat(sub(tm, 1)),
      entityChanged: ec && { entityId: uint(ec, 1), payload: readPayload(sub(ec, 2)) },
    } };
  }
  return {};
}

const REQ = { getInfo: 8, getTime: 9, getTeamInfo: 11, getTeamChat: 12, sendTeamMessage: 13, getEntityInfo: 14, setEntityValue: 15 };
function encodeRequest({ seq, playerId, playerToken, entityId, field, body = Buffer.alloc(0) }) {
  return Buffer.concat([
    pb.uint(1, seq), pb.uint(2, BigInt(playerId)), pb.uint(3, BigInt(playerToken)),
    entityId != null ? pb.uint(4, entityId) : Buffer.alloc(0), pb.bytes(field, body),
  ]);
}

const ERRORS = {
  not_found: 'nicht gefunden (Gerät zerstört oder nicht mit diesem Spieler gekoppelt)', rate_limit: 'zu viele Anfragen (Rate-Limit), gleich nochmal',
  no_team: 'Spieler ist in keinem Team', access_denied: 'kein Zugriff', invalid_playertoken: 'Player-Token ungültig, bitte neu koppeln',
  no_player: 'Spieler unbekannt, bitte neu koppeln', banned: 'gesperrt', server_error: 'Fehler auf dem Rust-Server', message_not_sent: 'Nachricht nicht gesendet',
};

// One connection per player and server; reconnects with backoff (5 s up to 60 s) until close().
class RustPlus extends EventEmitter {
  constructor({ ip, port, playerId, playerToken, proxy = false }) {
    super();
    Object.assign(this, { ip, port: Number(port), playerId: String(playerId), playerToken: String(playerToken), proxy: !!proxy });
    this.seq = 0;
    this.pending = new Map();
    this.ws = null;
    this.connected = false;
    this.stopped = false;
    this.retry = 0;
  }
  get url() { return this.proxy ? `wss://companion-rust.facepunch.com/game/${this.ip}/${this.port}` : `ws://${this.ip}:${this.port}`; }

  connect() {
    if (this.stopped) return;
    let ws;
    try { ws = new WebSocket(this.url); } catch (e) { this.emit('disconnected', e.message); return this.retryLater(); }
    ws.binaryType = 'arraybuffer';
    this.ws = ws;
    ws.addEventListener('open', () => { this.retry = 0; this.connected = true; this.emit('connected'); });
    ws.addEventListener('message', ev => {
      let m;
      try { m = readMessage(Buffer.from(ev.data)); } catch (e) { return this.emit('warn', `Rust+: ${e.message}`); }
      if (m.response) {
        const p = this.pending.get(m.response.seq);
        if (!p) return;
        this.pending.delete(m.response.seq);
        clearTimeout(p.timer);
        if (m.response.error) p.reject(new Error(ERRORS[m.response.error] || m.response.error)); else p.resolve(m.response);
      } else if (m.broadcast) this.emit('broadcast', m.broadcast);
    });
    ws.addEventListener('close', ev => {
      if (this.ws !== ws) return;
      const was = this.connected;
      this.connected = false;
      for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(new Error('Verbindung getrennt')); }
      this.pending.clear();
      this.emit('disconnected', ev.reason || (was ? 'Verbindung getrennt' : 'Rust-Server nicht erreichbar (IP/Port, App-Port offen?)'));
      this.retryLater();
    });
    ws.addEventListener('error', () => { /* a close event follows */ });
  }
  retryLater() {
    if (this.stopped) return;
    const delay = Math.min(60, 5 * 2 ** Math.min(this.retry++, 4)) * 1000;
    this.timer = setTimeout(() => this.connect(), delay);
  }
  request(field, body, entityId, timeout = 10000) {
    if (!this.connected) return Promise.reject(new Error('Rust+ nicht verbunden'));
    const seq = this.seq = (this.seq % 0xfffffff0) + 1;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(seq); reject(new Error('Rust-Server antwortet nicht')); }, timeout);
      this.pending.set(seq, { resolve, reject, timer });
      this.ws.send(encodeRequest({ seq, playerId: this.playerId, playerToken: this.playerToken, entityId, field, body }));
    });
  }
  async getInfo() { return (await this.request(REQ.getInfo)).info; }
  async getTeamInfo() { return (await this.request(REQ.getTeamInfo)).teamInfo; }
  async getTeamChat() { return (await this.request(REQ.getTeamChat)).teamChat || []; }
  sendTeamMessage(text) { return this.request(REQ.sendTeamMessage, pb.str(1, text)); }
  // also subscribes this connection to the device's changes (entityChanged broadcasts)
  async getEntityInfo(entityId) { return (await this.request(REQ.getEntityInfo, undefined, entityId)).entityInfo; }
  setEntityValue(entityId, value) { return this.request(REQ.setEntityValue, pb.bool(1, value), entityId); }
  close() {
    this.stopped = true;
    clearTimeout(this.timer);
    try { this.ws?.close(); } catch { /* already closed */ }
  }
}

// Pairing notifications, e.g. pasted from `npx @liamcottle/rustplus.js fcm-listen`: JSON, JS-object style or with
// escaped quotes. A "}" between two keys ends a notification, and so does a repeated key. Quoted values may
// contain commas and braces (server names like "[EU] Rust }{ Main, 2x").
// -> { server: { ip, port, playerId, playerToken, name } | null, entities: [{ entityId, entityType, entityName }] }
function parsePairing(text) {
  const t = String(text || '').replace(/\\+"/g, '"');
  const re = /["']?\b(ip|port|playerId|playerToken|entityId|entityType|entityName|name)\b["']?\s*[:=]\s*(?:"([^"\r\n]*)"|'([^'\r\n]*)'|([^\s"',}]*))/g;
  const records = [];
  let cur = {}, m, last = 0;
  while ((m = re.exec(t))) {
    if (Object.keys(cur).length && (m[1] in cur || t.slice(last, m.index).includes('}'))) { records.push(cur); cur = {}; }
    cur[m[1]] = (m[2] ?? m[3] ?? m[4] ?? '').trim();
    last = re.lastIndex;
  }
  if (Object.keys(cur).length) records.push(cur);
  const creds = r => r.ip && /^\d+$/.test(r.port) && /^\d{17}$/.test(r.playerId) && /^-?\d+$/.test(r.playerToken);
  const s = records.find(r => creds(r) && !r.entityId) || records.find(creds);
  return {
    server: s ? { ip: s.ip, port: Number(s.port), playerId: s.playerId, playerToken: s.playerToken, name: s.entityId ? '' : s.name || '' } : null,
    entities: records.filter(r => /^\d+$/.test(r.entityId || ''))
      .map(r => ({ entityId: Number(r.entityId), entityType: Number(r.entityType) || 0, entityName: r.entityName || '' })),
  };
}

module.exports = { RustPlus, parsePairing, readMessage, encodeRequest, decode, pb, REQ };
