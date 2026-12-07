// Self-check for the clan dashboard: log parser, clan API on its own port, live events (SSE), password,
// agent download, new wipe; on Windows also the real PowerShell agent against a fake output_log.txt.
// Rust+, the raid alarm channels and the Steam Web API run against local fakes: nothing leaves this PC.
// Run: node clan-check.js   (uses ports 8811-8814 and a temp folder, cleans up after itself)
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const http = require('node:http');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert');
const { spawn } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const { createLogParser, combatSummary } = require('./rustlog');
const { TEMPLATE } = require('./wipe-plan');
const { decode, pb, parsePairing } = require('./rustplus');

const TRACKER = 'http://127.0.0.1:8811', CLAN = 'http://127.0.0.1:8812';
const SINKS = 'http://127.0.0.1:8813', RP_PORT = 8814; // fake alarm channels + Steam API, fake Rust+ server
const PLAYER = '76561198000000010', TIM_STEAM = '76561198000000011', TOKEN = '-1234567890', STEAM_KEY = 'TESTKEY0123456789';
const wait = ms => new Promise(r => setTimeout(r, ms));
// polls until fn returns something truthy (things that happen in the background: Rust+ events, pushes)
async function until(what, fn, ms = 8000) {
  for (const end = Date.now() + ms; ;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for: ${what}`);
    await wait(100);
  }
}
let cookie = '';

async function req(base, method, url, body, headers = {}) {
  const r = await fetch(base + url, {
    method, body: body === undefined ? undefined : JSON.stringify(body),
    headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}), ...headers },
  });
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: r.status, json, text, headers: r.headers };
}
async function ok(base, method, url, body, headers) {
  const r = await req(base, method, url, body, headers);
  if (r.status !== 200) throw new Error(`${method} ${url}: ${r.status} ${r.text}`);
  return r.json;
}
const as = id => ({ 'X-Clan-Member': String(id) });

// a combatlog table the way Rust writes it: header line with the log prefix, rows without, columns by position
function combatLines(iso, rows) {
  const cols = ['time', 'attacker', 'id', 'target', 'id', 'weapon', 'ammo', 'area', 'distance', 'old_hp', 'new_hp', 'info'];
  const w = [9, 14, 8, 14, 8, 20, 14, 8, 10, 8, 8, 8];
  const line = vals => vals.map((v, i) => String(v).padEnd(w[i])).join('').trimEnd();
  return [`${iso}|Info|${line(cols)}`, ...rows.map(line), ''];
}
const LOG = [
  '2026-12-06T18:00:00.000Z|Info|Connecting: 1.2.3.4:28015',
  '2026-12-06T18:05:10.123Z|Info|You died: killed by EnemyGuy (76561198000000001)',
  ...combatLines('2026-12-06T18:05:20.000Z', [
    ['12.3s', 'player_123', '11', 'you', '22', 'ak47u.entity', 'riflebullet', 'chest', '45.2m', '100.0', '62.0', ''],
    ['11.8s', 'player_123', '11', 'you', '22', 'ak47u.entity', 'riflebullet', 'head', '45.1m', '62.0', '0.0', 'killed'],
    ['13.0s', 'you', '22', 'player_123', '11', 'lr300.entity', 'riflebullet', 'chest', '44.9m', '100.0', '70.0', ''],
  ]),
];

function parserCheck() {
  const p = createLogParser();
  const ev = p.feed(LOG);
  assert.equal(ev.length, 2);
  assert.deepEqual(ev[0], { type: 'death', ts: Math.floor(Date.parse('2026-12-06T18:05:10.123Z') / 1000), cause: 'player', killer: 'EnemyGuy', killer_steam: '76561198000000001', server: '1.2.3.4:28015' });
  assert.equal(ev[1].type, 'combat');
  assert.equal(ev[1].rows.length, 3);
  assert.deepEqual(combatSummary(ev[1].rows), { hits: 2, weapon: 'ak47u', area: 'head', distance: 45.1, killer_pid: 'player_123' });
  // the server is remembered between batches; deaths without a player killer keep their cause
  assert.deepEqual(p.feed(['2026-12-06T19:00:00.000Z|Info|You died: Cold'])[0],
    { type: 'death', ts: Math.floor(Date.parse('2026-12-06T19:00:00Z') / 1000), cause: 'Cold', killer: null, killer_steam: null, server: '1.2.3.4:28015' });
  console.log('ok  log parser (death, server, combatlog table, summary)');
}

// Rust+ pairing notifications as `rustplus.js fcm-listen` prints them: one object per notification
function pairingCheck() {
  const j = o => JSON.stringify(o), name = '[EU] Rust }{ Main, 2x';
  const p = parsePairing(['[6.12.2026, 18:00:00] Notification Received',
    j({ img: '', port: '28082', ip: '1.2.3.4', name, logo: '', id: 'a', type: 'server', url: '', desc: '', playerId: PLAYER, playerToken: TOKEN }),
    j({ img: '', entityType: '2', ip: '1.2.3.4', entityId: '111', type: 'entity', playerToken: TOKEN, port: '28082', entityName: 'Smart Alarm', name, playerId: PLAYER }),
    j({ img: '', entityType: '3', ip: '1.2.3.4', entityId: '222', type: 'entity', playerToken: TOKEN, port: '28082', entityName: 'Storage Monitor', name, playerId: PLAYER }),
  ].join('\n'));
  assert.deepEqual(p.server, { ip: '1.2.3.4', port: 28082, playerId: PLAYER, playerToken: TOKEN, name });
  assert.deepEqual(p.entities, [{ entityId: 111, entityType: 2, entityName: 'Smart Alarm' }, { entityId: 222, entityType: 3, entityName: 'Storage Monitor' }]);
  // JS-object style (console.log) and JSON with escaped quotes
  const js = parsePairing(`{\n  entityType: '1',\n  ip: '1.2.3.4',\n  entityId: '333',\n  playerToken: '-5',\n  port: '28082',\n  entityName: "Basti's Licht",\n  playerId: '${PLAYER}'\n}`);
  assert.deepEqual([js.server.playerToken, js.entities], ['-5', [{ entityId: 333, entityType: 1, entityName: "Basti's Licht" }]]);
  const esc = parsePairing(`body: "{\\"ip\\":\\"5.6.7.8\\",\\"port\\":\\"28083\\",\\"playerId\\":\\"${PLAYER}\\",\\"playerToken\\":\\"99\\"}"`);
  assert.deepEqual([esc.server.ip, esc.server.port, esc.entities.length], ['5.6.7.8', 28083, 0]);
  assert.deepEqual(parsePairing('nichts'), { server: null, entities: [] });
  console.log('ok  Rust+ pairing text: JSON, JS-object style, escaped quotes, server names with braces');
}

// minimal Server-Sent Events reader; next() only sees events that arrive after it was called
function sse(url) {
  const ctrl = new AbortController(), events = [];
  let waiters = [];
  (async () => {
    const r = await fetch(url, { headers: cookie ? { Cookie: cookie } : {}, signal: ctrl.signal });
    const dec = new TextDecoder();
    let buf = '';
    for await (const chunk of r.body) {
      buf += dec.decode(chunk, { stream: true });
      let i;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const block = buf.slice(0, i);
        buf = buf.slice(i + 2);
        const ev = { event: 'message', data: '' };
        for (const l of block.split('\n')) {
          if (l.startsWith('event: ')) ev.event = l.slice(7);
          else if (l.startsWith('data: ')) ev.data += l.slice(6);
        }
        if (!ev.data) continue;
        ev.json = JSON.parse(ev.data);
        events.push(ev);
        waiters = waiters.filter(w => !w(ev));
      }
    }
  })().catch(() => {});
  const next = (pred, ms = 4000) => new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('expected live event did not arrive')), ms);
    waiters.push(ev => { if (!pred(ev)) return false; clearTimeout(t); resolve(ev); return true; });
  });
  return { next, close: () => ctrl.abort() };
}

const listen = (server, port) => new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', resolve); });

// ntfy (POST to the server root), Discord webhook, CallMeBot, Twilio and the Steam Web API, recording what they get
function fakeSinks() {
  const got = { ntfy: [], discord: [], twilio: [], callmebot: [] };
  const stats = new Map(); // steam id -> { stat: value }; missing: profile not public
  const server = http.createServer(async (req, res) => {
    let body = '';
    for await (const c of req) body += c;
    const u = new URL(req.url, SINKS);
    const json = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
    const tw = /^\/twilio\/2010-04-01\/Accounts\/([^/]+)\/Calls\.json$/.exec(u.pathname);
    if (req.method === 'POST' && u.pathname === '/') { got.ntfy.push({ ...JSON.parse(body), auth: req.headers.authorization || null }); return json(200, { id: 'n1' }); }
    if (req.method === 'POST' && u.pathname === '/discord/hook') { got.discord.push(JSON.parse(body)); res.writeHead(204); return res.end(); }
    if (req.method === 'GET' && u.pathname === '/callmebot/start.php') {
      got.callmebot.push(Object.fromEntries(u.searchParams));
      // like the real page: a script first, then the text; problems come as "Error: ..."
      const user = u.searchParams.get('user');
      const msg = !user ? 'Error: No User specified. How to use CallMeBot API: ...'
        : user === '@kein_anruf' ? 'Error: Calls disabled in the Telegram Security Settings. You might get some errors on the screen.'
        : `Call to ${user} queued. You will receive the call in a few seconds.`;
      res.writeHead(200, { 'Content-Type': 'text/html' });
      return res.end(`<html><head><script>window.dataLayer = window.dataLayer || []; function gtag(){dataLayer.push(arguments);} gtag("config", "UA-1");</script></head><body><p>${msg}</p></body></html>`);
    }
    if (req.method === 'POST' && tw) { got.twilio.push({ sid: tw[1], auth: req.headers.authorization, ...Object.fromEntries(new URLSearchParams(body)) }); return json(201, { sid: 'CA1' }); }
    if (u.pathname === '/steam/ISteamUserStats/GetUserStatsForGame/v2/') {
      if (u.searchParams.get('key') !== STEAM_KEY) {
        res.writeHead(403, { 'Content-Type': 'text/html' });
        return res.end('<html><body><h1>Forbidden</h1>Access is denied. Retrying will not help. Please verify your <pre>key=</pre> parameter.</body></html>');
      }
      const s = stats.get(u.searchParams.get('steamid'));
      if (!s) return json(403, { playerstats: { error: 'Profile is not public', success: false } });
      return json(200, { playerstats: { steamID: u.searchParams.get('steamid'), gameName: 'Rust', stats: Object.entries(s).map(([name, value]) => ({ name, value })) } });
    }
    if (u.pathname.startsWith('/steam/')) return json(200, { response: { players: [] } }); // the tracker's own lookups
    json(404, { error: 'unknown' });
  });
  return { got, stats, server, sent: () => got.ntfy.length + got.discord.length + got.twilio.length + got.callmebot.length };
}

// A Rust server's app port: WebSocket with protobuf messages, answering like the real one and sending broadcasts
function fakeRustPlus() {
  const sockets = new Set(), got = { messages: [], set: [] }, none = Buffer.alloc(0);
  const t = Math.floor(Date.now() / 1000);
  const team = [
    { steamId: PLAYER, name: 'Basti', online: true, alive: true, spawnTime: t - 600, deathTime: 0 },
    { steamId: TIM_STEAM, name: 'Tim', online: true, alive: false, spawnTime: t - 3000, deathTime: t - 30 },
  ];
  const chat = [{ steamId: TIM_STEAM, name: 'Tim', message: 'Bin online', time: t - 120 }];
  const entities = new Map([
    [111, { type: 2, value: false }],
    [222, { type: 3, value: false, capacity: 24, hasProtection: true, protectionExpiry: t + 3600, // upkeep for one more hour
      items: [{ itemId: -151838493, quantity: 5000 }, { itemId: -2099697608, quantity: 3000 }, { itemId: 9999, quantity: 1 }] }],
    [333, { type: 1, value: false }],
  ]);
  const frame = (op, data) => {
    let head;
    if (data.length < 126) head = Buffer.from([0x80 | op, data.length]);
    else if (data.length < 65536) { head = Buffer.from([0x80 | op, 126, 0, 0]); head.writeUInt16BE(data.length, 2); }
    else { head = Buffer.alloc(10); head[0] = 0x80 | op; head[1] = 127; head.writeBigUInt64BE(BigInt(data.length), 2); }
    return Buffer.concat([head, data]);
  };
  const chatMsg = c => Buffer.concat([pb.uint(1, BigInt(c.steamId)), pb.str(2, c.name), pb.str(3, c.message), pb.str(4, '#aaee32'), pb.uint(5, c.time)]);
  const teamInfo = () => Buffer.concat([pb.uint(1, BigInt(PLAYER)), ...team.map(m => pb.msg(2, pb.uint(1, BigInt(m.steamId)), pb.str(2, m.name),
    pb.float(3, 1200.5), pb.float(4, 800.25), pb.bool(5, m.online), pb.uint(6, m.spawnTime), pb.bool(7, m.alive), pb.uint(8, m.deathTime)))]);
  const payload = e => Buffer.concat([
    e.value !== undefined ? pb.bool(1, e.value) : none,
    ...(e.items || []).map(it => pb.msg(2, pb.uint(1, it.itemId), pb.uint(2, it.quantity), pb.bool(3, false))),
    e.capacity !== undefined ? pb.uint(3, e.capacity) : none,
    e.hasProtection !== undefined ? pb.bool(4, e.hasProtection) : none,
    e.protectionExpiry !== undefined ? pb.uint(5, e.protectionExpiry) : none,
  ]);
  const broadcast = part => { for (const s of sockets) s.write(frame(2, pb.msg(2, part))); };
  const say = (steamId, name, message) => {
    const c = { steamId, name, message, time: Math.floor(Date.now() / 1000) };
    chat.push(c);
    broadcast(pb.msg(5, pb.msg(1, chatMsg(c))));
  };
  function handle(socket, data) {
    const m = decode(data), seq = Number(m[1]?.[0] ?? 0n);
    const reply = part => socket.write(frame(2, pb.msg(1, pb.uint(1, seq), part)));
    const fail = code => reply(pb.msg(5, pb.str(1, code)));
    const id = m[4] ? Number(m[4][0]) : null, e = entities.get(id);
    if (BigInt.asUintN(64, m[2]?.[0] ?? 0n).toString() !== PLAYER || BigInt.asIntN(32, m[3]?.[0] ?? 0n).toString() !== TOKEN) return fail('invalid_playertoken');
    if (m[8]) return reply(pb.msg(6, pb.str(1, 'Testserver | Clan-Check'), pb.str(3, 'example.com'), pb.str(4, 'Procedure Map'), pb.uint(5, 4250),
      pb.uint(6, t - 86400), pb.uint(7, 87), pb.uint(8, 200), pb.uint(9, 3)));
    if (m[11]) return reply(pb.msg(9, teamInfo()));
    if (m[12]) return reply(pb.msg(10, ...chat.map(c => pb.msg(1, chatMsg(c)))));
    if (m[13]) {
      const text = decode(m[13][0])[1][0].toString('utf8');
      got.messages.push(text);
      reply(pb.msg(4));
      return say(PLAYER, 'Basti', text); // the server sends every team message to all team members, the sender included
    }
    if (m[14]) return e ? reply(pb.msg(11, pb.uint(1, e.type), pb.msg(3, payload(e)))) : fail('not_found');
    if (m[15]) {
      if (!e || e.type !== 1) return fail('not_found');
      e.value = decode(m[15][0])[1]?.[0] === 1n;
      got.set.push([id, e.value]);
      reply(pb.msg(4));
      return broadcast(pb.msg(6, pb.uint(1, id), pb.msg(2, payload({ value: e.value }))));
    }
    fail('unknown_request');
  }
  const server = http.createServer((req, res) => { res.writeHead(426); res.end(); });
  server.on('upgrade', (req, socket) => {
    const accept = crypto.createHash('sha1').update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => {});
    let buf = Buffer.alloc(0);
    socket.on('data', chunk => {
      buf = Buffer.concat([buf, chunk]);
      while (buf.length >= 2) {
        const op = buf[0] & 0x0f, masked = (buf[1] & 0x80) !== 0;
        let len = buf[1] & 0x7f, off = 2;
        if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); off = 4; }
        else if (len === 127) { if (buf.length < 10) return; len = Number(buf.readBigUInt64BE(2)); off = 10; }
        if (buf.length < off + (masked ? 4 : 0) + len) return;
        const mask = masked ? buf.subarray(off, off + 4) : null;
        if (masked) off += 4;
        const data = Buffer.from(buf.subarray(off, off + len));
        if (mask) for (let i = 0; i < data.length; i++) data[i] ^= mask[i & 3];
        buf = buf.subarray(off + len);
        if (op === 8) return socket.end(frame(8, none));
        if (op === 9) socket.write(frame(10, data));
        else if (op === 2) { try { handle(socket, data); } catch (err) { console.error('fake Rust+:', err.message); } }
      }
    });
  });
  return {
    server, got, say,
    // a device changes in the game; `part` is what the broadcast carries (the server may leave out parts)
    change: (id, patch, part = patch) => { Object.assign(entities.get(id), patch); broadcast(pb.msg(6, pb.uint(1, id), pb.msg(2, payload(part)))); },
    drop: () => { for (const s of sockets) s.destroy(); }, // server restart
    connections: () => sockets.size,
    close: () => { for (const s of sockets) s.destroy(); server.close(); },
  };
}

let proc = null, serverOut = '';
let dir = ''; // temp folder, made when the check runs
async function startServer() {
  // settings before the first start: no Rust log of this PC, no auto-tracking of killers, a Steam key for the fake
  // Steam API (keeps the check offline: with a key the tracker asks the Steam API instead of steamcommunity.com)
  const pre = new DatabaseSync(path.join(dir, 'tracker.db'));
  pre.exec(`CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT);
    INSERT INTO settings VALUES ('rust_log', ''), ('auto_track_killers', '0'), ('steam_key', '${STEAM_KEY}');`);
  pre.close();
  proc = spawn(process.execPath, ['--no-warnings', path.join(__dirname, 'server.js')], {
    env: {
      ...process.env, PORT: '8811', HOST: '127.0.0.1', CLAN_PORT: '8812', CLAN_HOST: '127.0.0.1', CLAN_PASSWORD: '', DATA_DIR: dir,
      STEAM_API: `${SINKS}/steam`, TWILIO_API: `${SINKS}/twilio`, CALLMEBOT_API: `${SINKS}/callmebot`,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  proc.stdout.on('data', c => { serverOut += c; });
  proc.stderr.on('data', c => { serverOut += c; });
  for (let i = 0; i < 60; i++) {
    try { if ((await req(CLAN, 'GET', '/api/clan/auth')).status === 200) return; } catch { /* not up yet */ }
    await wait(200);
  }
  throw new Error('server did not start');
}

async function apiCheck() {
  // the clan port serves the dashboard only, never the tracker's admin page or API
  assert.equal((await req(CLAN, 'GET', '/')).status, 200);
  for (const u of ['/index.html', '/api/state', '/api/settings', '/clan-agent.ps1', '/../server.js']) assert.equal((await req(CLAN, 'GET', u)).status, 404, u);
  assert.equal((await req(TRACKER, 'GET', '/clan.html')).status, 200);
  let st = await ok(CLAN, 'GET', '/api/clan/state');
  assert.equal(st.tasks.length, TEMPLATE.length);
  assert.equal(st.meta.phases.length, 7);

  const basti = (await ok(CLAN, 'POST', '/api/clan/members', { name: 'Basti' })).id;
  const tim = (await ok(CLAN, 'POST', '/api/clan/members', { name: 'Tim' })).id;
  assert.equal((await req(CLAN, 'POST', '/api/clan/members', { name: 'basti' })).status, 400); // names are unique
  await ok(CLAN, 'PATCH', `/api/clan/members/${tim}`, { tags: ['Farmer', 'Comps', 'PvP'], focus: 'Sulfur farmen' }, as(basti));

  // live: Tim checks a task off, Basti's open dashboard hears it with who did it
  const s = sse(`${CLAN}/api/clan/events?member=${basti}`);
  await wait(300);
  const [t0, t1] = st.tasks;
  let ev = s.next(e => e.event === 'change' && e.json.what.includes('tasks'));
  await ok(CLAN, 'PATCH', `/api/clan/tasks/${t0.id}`, { status: 'done' }, as(tim));
  ev = await ev;
  assert.match(ev.json.activity.text, /Tim hat „.+“ erledigt/);
  // "Übernehmen": doing and assigned to whoever clicked
  await ok(CLAN, 'PATCH', `/api/clan/tasks/${t1.id}`, { status: 'doing' }, as(basti));
  await ok(CLAN, 'PATCH', `/api/clan/tasks/${t1.id}`, { priority: 1, phase: 'late' }, as(basti));
  st = await ok(CLAN, 'GET', '/api/clan/state?only=tasks');
  assert.equal(st.meta, undefined); // only the sections asked for
  const a = st.tasks.find(t => t.id === t0.id), b = st.tasks.find(t => t.id === t1.id);
  assert.equal(a.status_by, tim);
  assert.deepEqual([b.status, b.assignees, b.priority, b.phase], ['doing', [basti], 1, 'late']);
  await ok(CLAN, 'POST', '/api/clan/tasks', { title: 'Sulfur-Quarry bewachen', phase: 'mid', priority: 1, roles: ['Defender'], assignees: [tim] }, as(basti));
  console.log('ok  members, tasks, live check-off seen by others');

  // agent: death in one batch, combatlog in the next; a restarted agent sending everything again adds nothing
  ev = s.next(e => e.event === 'change' && e.json.what.includes('deaths'));
  let r = await ok(CLAN, 'POST', '/api/clan/ingest', { member: 'Basti', agent: 'test', lines: LOG.slice(0, 2) });
  assert.equal(r.deaths, 1);
  assert.match((await ev).json.activity.text, /Basti wurde von EnemyGuy getötet/);
  r = await ok(CLAN, 'POST', '/api/clan/ingest', { member: 'basti', lines: LOG.slice(2) });
  assert.equal(r.combat, 1);
  r = await ok(CLAN, 'POST', '/api/clan/ingest', { member: 'Basti', lines: LOG });
  assert.deepEqual([r.deaths, r.combat], [0, 0]);
  assert.equal((await req(CLAN, 'POST', '/api/clan/ingest', { member: 'Niemand', lines: [] })).status, 404);
  st = await ok(CLAN, 'GET', '/api/clan/state?only=deaths,members');
  assert.equal(st.deaths.length, 1);
  const d = st.deaths[0];
  assert.deepEqual([d.killer, d.weapon, d.area, d.hits, d.has_combat, d.killer_pid], ['EnemyGuy', 'ak47u', 'head', 2, 1, 'player_123']);
  assert.ok(st.members.find(m => m.id === basti).agent_seen);
  assert.equal((await ok(CLAN, 'GET', `/api/clan/deaths/${d.id}`)).combat.length, 3);
  console.log('ok  agent ingest: death + combatlog, no duplicates, unknown member refused');

  // 10 minutes ago: deaths are unique per member and second, and the agent check below reports a death of Tim for "now"
  await ok(CLAN, 'POST', '/api/clan/deaths', { member_id: tim, killer: 'Roamer', weapon: 'Bogen', note: 'am Outpost', ts: Math.floor(Date.now() / 1000) - 600 }, as(tim));
  await ok(CLAN, 'POST', '/api/clan/farm', { items: [{ resource: 'sulfur', amount: 5000 }, { resource: 'wood', amount: 12000 }] }, as(tim));
  assert.equal((await req(CLAN, 'POST', '/api/clan/farm', { resource: 'wood', amount: 5 })).status, 400); // nobody chosen
  assert.equal((await req(CLAN, 'POST', '/api/clan/farm', { resource: 'wood', amount: -5 }, as(tim))).status, 400);
  await ok(CLAN, 'POST', '/api/clan/timers', { title: 'Upkeep', minutes: 90 }, as(basti));
  await ok(CLAN, 'POST', '/api/clan/track', { steam: '76561198000000001', name: 'EnemyGuy', group_name: 'Feinde' }, as(basti));
  st = await ok(CLAN, 'GET', '/api/clan/state');
  assert.deepEqual([st.deaths.length, st.farm.length, st.timers.length], [2, 2, 1]);
  const g = st.enemies.find(x => x.name === 'Feinde');
  assert.deepEqual([g.players[0].steam_id, g.players[0].kills], ['76561198000000001', 1]);
  assert.ok(st.deaths.find(x => x.killer === 'EnemyGuy').killer_player);
  assert.ok(!st.enemies.some(x => x.id === st.meta.clan_group_id)); // own clan is not an enemy
  assert.ok(st.activity.length >= 8);
  // only JSON requests can change anything (a form on another site cannot send JSON)
  assert.equal((await fetch(`${CLAN}/api/clan/timers`, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: '{}' })).status, 415);
  s.close();
  console.log('ok  manual death, farm run, timer, track killer into enemy radar, JSON-only writes');
  return { basti, tim };
}

async function passwordCheck({ basti }) {
  await ok(TRACKER, 'POST', '/api/settings', { clan_password: 'geheim' });
  assert.equal((await req(CLAN, 'GET', '/api/clan/state')).status, 401);
  assert.equal((await req(CLAN, 'GET', '/api/clan/auth')).json.required, true);
  assert.equal((await req(CLAN, 'GET', '/')).status, 200); // login page itself is public
  assert.equal((await req(TRACKER, 'GET', '/api/clan/state?only=members')).status, 200); // tracker port is trusted
  assert.equal((await req(CLAN, 'POST', '/api/clan/login', { password: 'falsch' })).status, 401);
  const r = await req(CLAN, 'POST', '/api/clan/login', { password: 'geheim' });
  assert.equal(r.status, 200);
  cookie = r.headers.get('set-cookie').split(';')[0];
  assert.equal((await req(CLAN, 'GET', '/api/clan/state?only=meta')).status, 200);
  const saved = cookie;
  cookie = '';
  assert.equal((await req(CLAN, 'POST', '/api/clan/ingest', { member: 'Basti', lines: [] })).status, 401);
  assert.equal((await req(CLAN, 'POST', '/api/clan/ingest', { member: 'Basti', key: 'geheim', lines: [] })).status, 200);
  cookie = saved;
  // personal agent download: BOM for Windows PowerShell, settings baked in
  const dl = await fetch(`${CLAN}/api/clan/agent.ps1?member=${basti}&server=${encodeURIComponent('http://pi.local:8790')}`, { headers: { Cookie: cookie } });
  const bytes = Buffer.from(await dl.arrayBuffer());
  assert.equal(dl.status, 200);
  assert.deepEqual([...bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
  const preset = JSON.parse(Buffer.from(bytes.toString().match(/\$Preset = '([A-Za-z0-9+/=]+)'/)[1], 'base64').toString());
  assert.deepEqual(preset, { server: 'http://pi.local:8790', member: 'Basti', key: 'geheim' });
  assert.equal((await req(CLAN, 'GET', `/api/clan/agent.ps1?member=${basti}&server=${encodeURIComponent("x' ; evil")}`)).status, 400);
  console.log('ok  clan password, login cookie, agent key, personal agent download');
}

// the real agent in Windows PowerShell 5.1 against a log file that stays open for writing, like Rust keeps it
async function agentCheck({ tim }) {
  if (process.platform !== 'win32') return console.log('--  PowerShell agent check skipped (not Windows)');
  const log = path.join(dir, 'output_log.txt'), script = path.join(dir, 'clan-agent.ps1');
  const iso = s => new Date((Math.floor(Date.now() / 1000) + s) * 1000).toISOString();
  const writer = fs.openSync(log, 'a');
  fs.writeSync(writer, `${iso(-60)}|Info|Connecting: 5.6.7.8:28015\n`);
  const dl = await fetch(`${CLAN}/api/clan/agent.ps1?member=${tim}&server=${encodeURIComponent(CLAN)}`, { headers: { Cookie: cookie } });
  fs.writeFileSync(script, Buffer.from(await dl.arrayBuffer()));
  const ps = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, '-LogPath', log, '-Interval', '1'], { stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  ps.stdout.on('data', c => { out += c; });
  ps.stderr.on('data', c => { out += c; });
  try {
    for (let i = 0; i < 80 && !/Verbunden/.test(out); i++) await wait(250);
    assert.match(out, /Verbunden als Tim/, out);
    fs.writeSync(writer, `${[`${iso(0)}|Info|You died: killed by Ðrachen Ünïcode (76561198000000003)`,
      ...combatLines(iso(4), [['3.0s', 'player_77', '1', 'you', '2', 'bolt_rifle.entity', 'riflebullet', 'head', '120.5m', '100.0', '0.0', 'killed']])].join('\n')}\n`);
    let d = null, all = [];
    for (let i = 0; i < 60 && !d?.has_combat; i++) {
      await wait(250);
      all = (await ok(CLAN, 'GET', '/api/clan/state?only=deaths')).deaths;
      d = all.find(x => x.killer_steam === '76561198000000003');
    }
    const tims = all.filter(x => x.member_id === tim).map(x => `${x.ts} ${x.killer} ${x.source} combat=${x.has_combat}`).join('\n');
    assert.ok(d?.has_combat, `agent did not report death + combatlog\n${out}\nTim's deaths:\n${tims}`);
    assert.deepEqual([d.killer, d.weapon, d.distance, d.member_id, d.server], ['Ðrachen Ünïcode', 'bolt_rifle', 120.5, tim, '5.6.7.8:28015']);
    console.log('ok  PowerShell agent: personal download runs, reads the open log, sends death + combatlog (UTF-8)');
  } finally {
    ps.kill();
    fs.closeSync(writer);
  }
}

// automatic farm log: the first look at a member sets the starting point, later increases become farm entries
async function steamCheck({ basti, tim }, sinks) {
  sinks.stats.set(PLAYER, { 'harvest.wood': 1000, 'harvest.stones': 400, acquired_scrap: 90, kill_player: 10, deaths: 20, headshot: 3, bullet_fired: 5000, arrow_fired: 7 });
  await ok(CLAN, 'PATCH', `/api/clan/members/${basti}`, { steam: PLAYER }, as(basti));
  await ok(CLAN, 'PATCH', `/api/clan/members/${tim}`, { steam: TIM_STEAM }, as(tim)); // profile not public
  await ok(CLAN, 'POST', '/api/clan/steam/poll', {}, as(basti));
  let st = await ok(CLAN, 'GET', '/api/clan/state?only=steam,farm');
  const status = id => st.steam.status.find(s => s.member_id === id);
  assert.deepEqual([st.steam.key_set, st.steam.enabled, status(basti).ok, status(tim).ok, status(tim).error],
    [true, true, true, false, 'Spieldetails im Steam-Profil nicht öffentlich']);
  assert.ok(!st.farm.some(f => f[6] === 'steam')); // only the starting point so far

  // played a while: +2500 wood, +75 scrap, 2 kills, 1 death; stones unchanged
  Object.assign(sinks.stats.get(PLAYER), { 'harvest.wood': 3500, acquired_scrap: 165, kill_player: 12, deaths: 21, bullet_fired: 5600 });
  await ok(CLAN, 'POST', '/api/clan/steam/poll', {}, as(basti));
  await ok(CLAN, 'POST', '/api/clan/steam/poll', {}, as(basti)); // nothing new: no double entries
  st = await ok(CLAN, 'GET', '/api/clan/state?only=steam,farm,activity');
  assert.deepEqual(st.farm.filter(f => f[6] === 'steam').map(f => [f[2], f[3], f[4], f[5]]).sort(), [[basti, 'scrap', 75, 'Steam'], [basti, 'wood', 2500, 'Steam']]);
  assert.deepEqual(Object.fromEntries(st.steam.wipe.filter(w => w.member_id === basti).map(w => [w.name, w.value])),
    { 'harvest.wood': 2500, acquired_scrap: 75, kill_player: 2, deaths: 1, bullet_fired: 600 });
  assert.match(st.activity.find(a => a.kind === 'farm-steam').text, /^⛏️ Basti \(Steam\): \+2\.500 Holz, \+75 Scrap$/);

  // switched off: no polling; a wrong key is reported as such, not as a private profile
  await ok(CLAN, 'PATCH', '/api/clan/steam', { enabled: false }, as(basti));
  sinks.stats.get(PLAYER)['harvest.wood'] = 9000;
  await ok(CLAN, 'POST', '/api/clan/steam/poll', {}, as(basti));
  assert.equal((await ok(CLAN, 'GET', '/api/clan/state?only=farm')).farm.filter(f => f[6] === 'steam').length, 2);
  sinks.stats.get(PLAYER)['harvest.wood'] = 3500;
  await ok(CLAN, 'PATCH', '/api/clan/steam', { enabled: true }, as(basti));
  await ok(TRACKER, 'POST', '/api/settings', { steam_key: 'falsch' });
  await ok(CLAN, 'POST', '/api/clan/steam/poll', {}, as(basti));
  st = await ok(CLAN, 'GET', '/api/clan/state?only=steam');
  assert.equal(status(basti).error, 'Steam-API-Key ungültig');
  await ok(TRACKER, 'POST', '/api/settings', { steam_key: STEAM_KEY });
  console.log('ok  Steam stats: starting point, farm entries from increases, wipe K/D, private profile, wrong key, off switch');
}

async function rustplusCheck({ basti, tim }, sinks, rp) {
  const state = only => ok(CLAN, 'GET', `/api/clan/state?only=${only}`);
  const lastAlarm = async () => (await state('alarm')).alarm.last[0];

  // alarm channels and who gets called; tokens, webhook and phone numbers never go back to the browser
  await ok(CLAN, 'PATCH', '/api/clan/alarm', { ntfy_url: `${SINKS}/raid-test`, ntfy_token: 'tk_secret', discord: `${SINKS}/discord/hook`, callmebot: true,
    twilio_sid: 'AC123', twilio_token: 'twilio_secret', twilio_from: '+49 30 123456', cooldown_min: 5 }, as(basti));
  await ok(CLAN, 'PATCH', `/api/clan/members/${basti}`, { phone: '+49 151 12345678', telegram: '@basti_rust' }, as(basti));
  await ok(CLAN, 'PATCH', `/api/clan/members/${tim}`, { phone: '0049 151 9999999', alarm: false }, as(tim));
  assert.equal((await req(CLAN, 'PATCH', `/api/clan/members/${tim}`, { phone: '0151 kaputt' }, as(tim))).status, 400);
  assert.equal((await req(CLAN, 'PATCH', '/api/clan/alarm', { discord: 'javascript:alert(1)' }, as(basti))).status, 400);
  let st = await state('alarm,members');
  const raw = JSON.stringify(st);
  for (const secret of ['tk_secret', 'twilio_secret', 'AC123', '15112345678', '1519999999', 'discord/hook', 'basti_rust']) assert.ok(!raw.includes(secret), `state shows ${secret}`);
  assert.deepEqual([st.alarm.ntfy_url, st.alarm.ntfy_token_set, st.alarm.discord_set, st.alarm.callmebot, st.alarm.twilio_set, st.alarm.twilio_from],
    [`${SINKS}/raid-test`, true, true, true, true, '+4930123456']);
  assert.deepEqual([st.members.find(m => m.id === basti).phone, st.members.find(m => m.id === tim).alarm], ['+49 … 78', 0]);

  // test alarm: every channel, calls only for members who want them, no cooldown, nothing in the game chat
  let r = await ok(CLAN, 'POST', '/api/clan/alarm/test', {}, as(basti));
  assert.deepEqual(r.results.map(x => `${x.channel}:${x.ok}`).sort(), ['Anruf Basti:true', 'Discord:true', 'Telegram-Anruf Basti:true', 'ntfy-Push:true']);
  const [push] = sinks.got.ntfy, [call] = sinks.got.twilio, [tg] = sinks.got.callmebot, [dc] = sinks.got.discord;
  assert.deepEqual([push.topic, push.title, push.message, push.priority, push.auth], ['raid-test', 'Test-Alarm', 'ausgelöst von Basti im Dashboard', 5, 'Bearer tk_secret']);
  assert.deepEqual([call.sid, call.To, call.From, call.auth], ['AC123', '+4915112345678', '+4930123456', `Basic ${Buffer.from('AC123:twilio_secret').toString('base64')}`]);
  assert.match(call.Twiml, /^<Response><Say language="de-DE">Test-Alarm\. ausgelöst von Basti im Dashboard<\/Say>/);
  assert.deepEqual([tg.user, tg.lang, tg.rpt, tg.cc], ['@basti_rust', 'de-DE-Standard-A', '2', 'yes']);
  assert.match(r.results.find(x => x.channel === 'Telegram-Anruf Basti').info, /^Call to @basti_rust queued/);
  assert.match(dc.content, /^@everyone \*\*Test-Alarm\*\*/);
  console.log('ok  alarm channels: push, Discord, Telegram call, phone call; secrets and numbers stay on the server');

  // pairing text from the console: the dashboard connects and reads server, team, chat and devices
  const j = o => JSON.stringify(o), port = String(RP_PORT);
  const text = ['[6.12.2026, 18:00:00] Notification Received',
    j({ img: '', port, ip: '127.0.0.1', name: 'Testserver', logo: '', id: 'a', type: 'server', url: '', desc: '', playerId: PLAYER, playerToken: TOKEN }),
    j({ img: '', entityType: '2', ip: '127.0.0.1', entityId: '111', type: 'entity', playerToken: TOKEN, port, entityName: 'Smart Alarm', name: 'Testserver', playerId: PLAYER }),
    j({ img: '', entityType: '3', ip: '127.0.0.1', entityId: '222', type: 'entity', playerToken: TOKEN, port, entityName: 'Storage Monitor', name: 'Testserver', playerId: PLAYER }),
  ].join('\n');
  assert.deepEqual(await ok(CLAN, 'POST', '/api/clan/rustplus/pairing', { text }, as(basti)), { server: true, devices: 2 });
  assert.equal((await req(CLAN, 'POST', '/api/clan/rustplus/pairing', { text: 'hallo' }, as(basti))).status, 400);
  const connected = () => until('Rust+ connected', async () => {
    const s = await state('rustplus,members,activity');
    return s.rustplus.connected && s.activity.find(a => a.kind === 'rustplus')?.text.startsWith('🔌 Rust+ verbunden') && s;
  });
  st = await connected();
  const dev = (s, id) => s.rustplus.devices.find(d => d.entity_id === id);
  assert.deepEqual([st.rustplus.info.name, st.rustplus.info.players, st.rustplus.info.maxPlayers, st.rustplus.server.player, st.rustplus.server.proxy],
    ['Testserver | Clan-Check', 87, 200, 'Basti', false]);
  assert.deepEqual([dev(st, 111).type, dev(st, 111).role, dev(st, 111).value, dev(st, 111).name], [2, 'raid', 0, 'Smart Alarm']);
  assert.deepEqual([dev(st, 222).type, dev(st, 222).role, dev(st, 222).has_protection, dev(st, 222).capacity], [3, 'tc', 1, 24]);
  assert.deepEqual(dev(st, 222).items.map(i => [i.name, i.quantity, i.resource]), [['Holz', 5000, 'wood'], ['Stein', 3000, 'stone'], ['Item 9999', 1, null]]);
  assert.deepEqual(st.rustplus.team.map(m => [m.name, m.steamId, m.isOnline, m.isAlive]), [['Basti', PLAYER, true, true], ['Tim', TIM_STEAM, true, false]]);
  assert.deepEqual(st.members.find(m => m.id === tim).ingame.alive, false);
  assert.ok(st.rustplus.chat.some(c => c.name === 'Tim' && c.message === 'Bin online'));
  assert.ok(!JSON.stringify(st).includes(TOKEN.slice(1))); // the player token stays on the server
  // the TC's upkeep runs out within 2 hours: one push warning, no calls, no @everyone
  const upkeep = await until('upkeep push', () => sinks.got.ntfy.find(n => n.title === 'Upkeep'));
  assert.deepEqual([upkeep.priority, upkeep.tags], [3, ['warning']]);
  assert.match(upkeep.message, /^Storage Monitor: Upkeep reicht nur noch/);
  await until('upkeep in Discord', () => sinks.got.discord.find(d => d.content.startsWith('**Upkeep**')));
  assert.equal(sinks.got.twilio.length, 1);
  console.log('ok  Rust+ pairing paste, connection, server info, team (alive/dead), chat, devices, storage monitor, upkeep warning');

  // smart switch from the dashboard, team chat in both directions
  await ok(CLAN, 'POST', '/api/clan/devices', { entity_id: 333, type: 1, name: 'Licht' }, as(basti));
  await ok(CLAN, 'POST', '/api/clan/devices/333/switch', { value: true }, as(tim));
  assert.deepEqual(rp.got.set, [[333, true]]);
  st = await until('switch on', async () => { const s = await state('rustplus,activity'); return dev(s, 333)?.value === 1 && s; });
  assert.ok(st.activity.some(a => a.text === '💡 Tim hat Licht eingeschaltet'));
  assert.equal((await req(CLAN, 'POST', '/api/clan/devices/111/switch', { value: true }, as(tim))).status, 404); // an alarm is no switch
  await ok(CLAN, 'POST', '/api/clan/rustplus/chat', { message: 'Bin gleich da' }, as(basti));
  assert.equal(rp.got.messages.at(-1), 'Basti: Bin gleich da');
  await until('own chat message', async () => (await state('rustplus')).rustplus.chat.some(c => c.message === 'Basti: Bin gleich da'));

  // raid: the Smart Alarm goes off -> every dashboard (overlay), push, Discord, calls and a line in the team chat
  const s = sse(`${CLAN}/api/clan/events?member=${basti}`);
  await wait(300);
  let n = sinks.sent();
  let ev = s.next(e => e.event === 'alarm');
  rp.change(111, { value: true });
  ev = await ev;
  assert.deepEqual([ev.json.title, ev.json.text, ev.json.source, ev.json.test], ['RAID-ALARM', 'Smart Alarm hat ausgelöst', 'rustplus', false]);
  await until('raid alarm sent', () => sinks.sent() >= n + 4);
  assert.match(sinks.got.twilio.at(-1).Twiml, /RAID-ALARM\. Smart Alarm hat ausgelöst/);
  assert.deepEqual([sinks.got.ntfy.at(-1).title, sinks.got.ntfy.at(-1).priority, sinks.got.callmebot.at(-1).user], ['RAID-ALARM', 5, '@basti_rust']);
  assert.match(sinks.got.discord.at(-1).content, /^@everyone \*\*RAID-ALARM\*\*\nSmart Alarm hat ausgelöst$/);
  await until('warning in the team chat', () => rp.got.messages.includes('[Clan-Dashboard] RAID-ALARM: Smart Alarm hat ausgelöst'));
  let a = await until('raid logged', async () => { const x = await lastAlarm(); return x?.source === 'rustplus' && x; });
  assert.ok(a.results.length === 4 && a.results.every(x => x.ok), JSON.stringify(a.results));

  // the alarm goes off again during the same raid: dashboards see it, nobody is called twice within the cooldown
  rp.change(111, { value: false }, {}); // the reset can come without a value
  await until('alarm reset', async () => dev(await state('rustplus'), 111).value === 0);
  n = sinks.sent();
  ev = s.next(e => e.event === 'alarm');
  rp.change(111, { value: true });
  await ev;
  await until('cooldown logged', async () => /^Sperrzeit/.test((await lastAlarm()).results[0]?.error || ''));
  assert.equal(sinks.sent(), n);

  // "!raid" in the team chat raises the alarm (cooldown off now); the chat command can be switched off
  await ok(CLAN, 'PATCH', '/api/clan/alarm', { cooldown_min: 0 }, as(basti));
  ev = s.next(e => e.event === 'alarm');
  rp.say(TIM_STEAM, 'Tim', '!raid Ostseite');
  ev = await ev;
  assert.deepEqual([ev.json.source, ev.json.text], ['chat', 'Tim im Team-Chat: !raid Ostseite']);
  await until('chat alarm logged', async () => (await lastAlarm()).source === 'chat');
  await ok(CLAN, 'PATCH', '/api/clan/alarm', { chat_command: false }, as(basti));
  const count = async () => (await state('alarm')).alarm.last.length;
  let before = await count();
  rp.say(TIM_STEAM, 'Tim', '!raid nochmal');
  await until('chat stored', async () => (await state('rustplus')).rustplus.chat.some(c => c.message === '!raid nochmal'));
  await wait(300);
  assert.equal(await count(), before);

  // a disarmed alarm stays quiet and stays disarmed after a reconnect
  await ok(CLAN, 'PATCH', '/api/clan/devices/111', { role: 'off' }, as(basti));
  rp.change(111, { value: false }, {});
  rp.change(111, { value: true });
  await until('disarmed alarm stored', async () => dev(await state('rustplus'), 111).value === 1);
  await wait(300);
  assert.equal(await count(), before);

  // manual alarm from the dashboard and "I'm on it"
  n = sinks.sent();
  r = await ok(CLAN, 'POST', '/api/clan/alarm/trigger', { text: 'Heli über der Base' }, as(tim));
  assert.ok(r.results.every(x => x.ok));
  assert.equal(sinks.sent(), n + 4);
  assert.match(sinks.got.twilio.at(-1).Twiml, /RAID-ALARM\. Tim meldet einen Raid: Heli über der Base/);
  await ok(CLAN, 'POST', '/api/clan/alarm/ack', {}, as(basti));
  assert.ok((await state('activity')).activity.some(x => x.kind === 'alarm-ack' && x.text === '🛡️ Basti kümmert sich um den Raid'));
  s.close();
  console.log('ok  raid alarm: Smart Alarm -> overlay event, push, Discord, calls, team chat; cooldown; !raid chat command; disarm; manual alarm');

  // test call for one person: only their Telegram / phone, no push, no Discord; CallMeBot's own errors are reported
  const pushes = () => sinks.got.ntfy.length + sinks.got.discord.length;
  const [p0, c0, t0] = [pushes(), sinks.got.callmebot.length, sinks.got.twilio.length];
  r = await ok(CLAN, 'POST', '/api/clan/alarm/test-call', { member_id: basti }, as(tim));
  assert.deepEqual(r.results.map(x => `${x.channel}:${x.ok}`).sort(), ['Anruf Basti:true', 'Telegram-Anruf Basti:true']);
  assert.deepEqual([pushes(), sinks.got.callmebot.length, sinks.got.twilio.length], [p0, c0 + 1, t0 + 1]);
  assert.match(sinks.got.callmebot.at(-1).text, /^Test-Anruf\. Testanruf vom Clan-Dashboard für Basti\./);
  await ok(CLAN, 'PATCH', `/api/clan/members/${tim}`, { telegram: '@kein_anruf' }, as(tim));
  r = await ok(CLAN, 'POST', '/api/clan/alarm/test-call', { member_id: tim }, as(tim)); // works even with his alarm off
  const tgTim = r.results.find(x => x.channel === 'Telegram-Anruf Tim');
  assert.deepEqual([tgTim.ok, tgTim.error], [false, 'CallMeBot: Calls disabled in the Telegram Security Settings']);
  a = await lastAlarm();
  assert.deepEqual([a.source, a.test, a.text], ['test-call', 1, 'Testanruf an Tim']);
  assert.ok((await state('activity')).activity.some(x => x.text === '📞 Testanruf an Tim'));
  await ok(CLAN, 'PATCH', `/api/clan/members/${tim}`, { telegram: '', phone: '' }, as(tim));
  r = await req(CLAN, 'POST', '/api/clan/alarm/test-call', { member_id: tim }, as(tim));
  assert.deepEqual([r.status, r.json.error], [400, 'Für Tim ist weder Telegram-Name noch Handynummer eingetragen (unter Team bearbeiten).']);
  console.log('ok  test call for one person: only their calls, CallMeBot errors shown, nothing to call refused');

  // the Rust server restarts: the dashboard notices and reconnects by itself (first retry after 5 s)
  rp.drop();
  await until('disconnect noticed', async () => !(await state('rustplus')).rustplus.connected);
  st = await until('reconnected', async () => { const x = await state('rustplus'); return x.rustplus.connected && x.rustplus.info && x; }, 15000);
  st = await until('devices read again', async () => { const x = await state('rustplus'); return dev(x, 111).updated >= x.rustplus.since && x; });
  assert.equal(dev(st, 111).role, 'off');
  await ok(CLAN, 'PATCH', '/api/clan/devices/111', { role: 'raid' }, as(basti));

  // a wrong player token: not "connected", and the dashboard says why
  await ok(CLAN, 'PUT', '/api/clan/rustplus', { ip: '127.0.0.1', port: RP_PORT, playerId: PLAYER, playerToken: '42' }, as(basti));
  st = await until('token refused', async () => { const x = await state('rustplus'); return x.rustplus.error && x; });
  assert.deepEqual([st.rustplus.connected, st.rustplus.error], [false, 'Player-Token ungültig, bitte neu koppeln']);
  assert.equal((await req(CLAN, 'POST', '/api/clan/rustplus/chat', { message: 'x' }, as(basti))).status, 400);
  await ok(CLAN, 'DELETE', '/api/clan/rustplus', undefined, as(basti));
  st = await state('rustplus');
  assert.deepEqual([st.rustplus.configured, st.rustplus.connected, st.rustplus.devices.length], [false, false, 3]);
  await until('socket closed', () => rp.connections() === 0);
  console.log('ok  Rust+ reconnect after a server restart, wrong token reported, disconnect');
}

async function wipeCheck() {
  let st = await ok(CLAN, 'GET', '/api/clan/state?only=meta,tasks');
  const old = st.meta.wipe.id, n = st.tasks.length;
  const w = await ok(CLAN, 'POST', '/api/clan/wipes', { name: 'Wipe 2', from: 'last' });
  st = await ok(CLAN, 'GET', '/api/clan/state');
  assert.deepEqual([st.meta.wipe.id, st.tasks.length, st.farm.length, st.deaths.length, st.timers.length], [w.id, n, 0, 0, 0]);
  assert.ok(st.tasks.every(t => t.status === 'open'));
  assert.ok(st.tasks.some(t => t.title === 'Sulfur-Quarry bewachen' && t.assignees.length === 1));
  assert.ok(st.meta.wipes.find(x => x.id === old).ended);
  assert.equal((await ok(CLAN, 'GET', `/api/clan/state?wipe=${old}&only=farm`)).farm.length, 4); // 2 typed in, 2 from Steam
  const fresh = await ok(CLAN, 'POST', '/api/clan/wipes', { name: 'Wipe 3' });
  st = await ok(CLAN, 'GET', '/api/clan/state?only=tasks,meta');
  assert.deepEqual([st.meta.wipe.id, st.tasks.length], [fresh.id, TEMPLATE.length]);
  console.log('ok  new wipe (from last wipe and from template), old wipe stays readable');
}

// the fakes can be reused, e.g. for a demo instance of the dashboard
module.exports = { fakeSinks, fakeRustPlus, listen, PLAYER, TIM_STEAM, TOKEN, STEAM_KEY };

if (require.main === module) (async () => {
  let failed = false;
  const sinks = fakeSinks(), rp = fakeRustPlus();
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clan-check-'));
  try {
    parserCheck();
    pairingCheck();
    await listen(sinks.server, Number(new URL(SINKS).port));
    await listen(rp.server, RP_PORT);
    await startServer();
    const ids = await apiCheck();
    await passwordCheck(ids);
    await agentCheck(ids);
    await steamCheck(ids, sinks);
    await rustplusCheck(ids, sinks, rp);
    await wipeCheck();
    console.log('all clan checks passed');
  } catch (e) {
    failed = true;
    console.error('FAILED:', e.stack || e.message);
    if (serverOut) console.error(`--- server output ---\n${serverOut.slice(-3000)}`);
  } finally {
    proc?.kill();
    rp.close();
    sinks.server.close();
    await wait(500);
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    process.exit(failed ? 1 : 0);
  }
})();
